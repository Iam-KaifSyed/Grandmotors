/**
 * Unit + property tests for DeviceTier (Change 1: tier/DPR race fix).
 *
 * **Validates: Requirements 2.6, 3.8, 3.15**
 *
 * Node environment. `window` / `navigator` are stubbed per test and every test
 * imports a fresh copy of the module (`vi.resetModules`) so the module-level
 * tier cache never leaks between cases. `detect-gpu` is mocked so the desktop
 * path is deterministic and the mobile path can assert it is never consulted.
 */
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tier } from './DeviceTier';

const { getGPUTier } = vi.hoisted(() => ({ getGPUTier: vi.fn() }));

vi.mock('detect-gpu', () => ({ getGPUTier }));

const REDMI_NOTE_9_PRO_UA =
  'Mozilla/5.0 (Linux; Android 10; Redmi Note 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const TIERS: Tier[] = ['low', 'mid', 'high'];

function stubBrowser(userAgent: string) {
  vi.stubGlobal('window', {});
  vi.stubGlobal('navigator', { userAgent });
}

async function freshDeviceTier() {
  vi.resetModules();
  return import('./DeviceTier');
}

beforeEach(() => {
  getGPUTier.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('getSyncTier', () => {
  it('resolves a Redmi Note 9 Pro UA to low synchronously', async () => {
    stubBrowser(REDMI_NOTE_9_PRO_UA);
    const dt = await freshDeviceTier();

    expect(dt.getSyncTier()).toBe('low');
    expect(dt.getTier()).toBe('low');
    expect(dt.getIsMobile()).toBe(true);
  });

  it('keeps detectTier at low on mobile without consulting detect-gpu', async () => {
    stubBrowser(REDMI_NOTE_9_PRO_UA);
    const dt = await freshDeviceTier();

    dt.getSyncTier();
    await expect(dt.detectTier()).resolves.toBe('low');
    expect(getGPUTier).not.toHaveBeenCalled();
  });

  it('returns null for a desktop UA and leaves the default tier untouched', async () => {
    stubBrowser(DESKTOP_UA);
    const dt = await freshDeviceTier();

    expect(dt.getSyncTier()).toBeNull();
    expect(dt.getTier()).toBe('mid');
    expect(dt.getIsMobile()).toBe(false);
  });

  it('returns null during SSR (no window)', async () => {
    vi.stubGlobal('window', undefined);
    const dt = await freshDeviceTier();

    expect(dt.getSyncTier()).toBeNull();
    expect(dt.getTier()).toBe('mid');
  });
});

describe('resolveCanvasConfig', () => {
  // Imported once: the function is pure and does not touch module state.
  let resolveCanvasConfig: typeof import('./DeviceTier').resolveCanvasConfig;

  beforeEach(async () => {
    ({ resolveCanvasConfig } = await freshDeviceTier());
  });

  const cases: Array<[Tier, number, number]> = [
    ['low', 1, 1],
    ['low', 1.5, 1],
    ['low', 2.75, 1],
    ['low', 3, 1],
    ['mid', 1, 1],
    ['mid', 1.5, 1.5],
    ['mid', 2.75, 2],
    ['mid', 3, 2],
    ['high', 1, 1],
    ['high', 1.5, 1.5],
    ['high', 2.75, 2],
    ['high', 3, 2],
  ];

  it.each(cases)('tier %s at devicePixelRatio %s gives dpr %s', (tier, dpr, expected) => {
    expect(resolveCanvasConfig(tier, dpr)).toEqual({ dpr: expected, antialias: true });
  });

  it.each(TIERS)('falls back to dpr 1 for a missing devicePixelRatio (tier %s)', (tier) => {
    expect(resolveCanvasConfig(tier, 0).dpr).toBe(1);
    expect(resolveCanvasConfig(tier, undefined as unknown as number).dpr).toBe(1);
    expect(resolveCanvasConfig(tier, Number.NaN).dpr).toBe(1);
  });

  it('property: low gives 1, others min(dpr, 2), antialias always true', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TIERS),
        fc.double({ min: 0, max: 5, minExcluded: true, noNaN: true }),
        (tier, dpr) => {
          const config = resolveCanvasConfig(tier, dpr);
          expect(config.antialias).toBe(true);
          expect(config.dpr).toBe(tier === 'low' ? 1 : Math.min(dpr, 2));
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('detectTier preservation (desktop path)', () => {
  it('keeps the 1 s timeout and resolves mid when detect-gpu never answers', async () => {
    vi.useFakeTimers();
    getGPUTier.mockReturnValue(new Promise(() => {}));
    stubBrowser(DESKTOP_UA);
    const dt = await freshDeviceTier();

    let result: Tier | undefined;
    const pending = dt.detectTier().then((t) => {
      result = t;
      return t;
    });

    await vi.advanceTimersByTimeAsync(999);
    expect(result).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBe('mid');
    expect(dt.getTier()).toBe('mid');
    expect(dt.getIsMobile()).toBe(false);
  });

  it.each([
    [1, 'low'],
    [2, 'mid'],
    [3, 'high'],
  ] as const)('maps detect-gpu tier %s to %s', async (gpuTier, expected) => {
    getGPUTier.mockResolvedValue({ tier: gpuTier });
    stubBrowser(DESKTOP_UA);
    const dt = await freshDeviceTier();

    await expect(dt.detectTier()).resolves.toBe(expected);
    expect(dt.getTier()).toBe(expected);
    expect(getGPUTier).toHaveBeenCalledTimes(1);
  });
});
