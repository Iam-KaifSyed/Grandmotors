/**
 * Quiet-wait before late warm-up (Step 4c).
 *
 * **Validates: Requirements 2.5, 3.11**
 */
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shouldQuietWait, waitForQuiet, type QuietWaitOutcome, type QuietWaitTarget } from './quietWait';

const RUNS = 100;

/** Fake event target that records listener balance and options. */
function makeTarget() {
  const listeners = new Map<string, Set<() => void>>();
  const added: Array<{ type: string; options: unknown }> = [];
  const removed: Array<{ type: string; options: unknown }> = [];
  const target: QuietWaitTarget = {
    addEventListener(type, listener, options) {
      added.push({ type, options });
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type, listener, options) {
      removed.push({ type, options });
      listeners.get(type)?.delete(listener);
    },
  };
  const active = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
  const fire = (type = 'wheel') => listeners.get(type)?.forEach((l) => l());
  return { target, added, removed, active, fire };
}

const clock = () => Date.now();

function run(opts: Parameters<typeof waitForQuiet>[0] = {}) {
  const t = makeTarget();
  let outcome: QuietWaitOutcome | undefined;
  const p = waitForQuiet({ target: t.target, now: clock, ...opts }).then((o) => (outcome = o));
  return { ...t, p, outcome: () => outcome };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('shouldQuietWait', () => {
  it('waits only when the intro is already done', () => {
    expect(shouldQuietWait(true)).toBe(true);
    expect(shouldQuietWait(false)).toBe(false);
  });
});

describe('waitForQuiet', () => {
  it('no activity: resolves quiet at quietMs, not maxWait', async () => {
    const r = run();
    await vi.advanceTimersByTimeAsync(249);
    expect(r.outcome()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.outcome()).toEqual({ reason: 'quiet', waitedMs: 250, activityDuringWait: 0, lastActivityAgoMs: 250 });
    expect(r.active()).toBe(0);
  });

  it('one event restarts the quiet timer', async () => {
    const r = run();
    await vi.advanceTimersByTimeAsync(200);
    r.fire('touchmove');
    await vi.advanceTimersByTimeAsync(249);
    expect(r.outcome()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(r.outcome()).toEqual({ reason: 'quiet', waitedMs: 450, activityDuringWait: 1, lastActivityAgoMs: 250 });
  });

  it('continuous activity: resolves max-wait at 2500 ms, reporting recent activity', async () => {
    const r = run();
    for (let t = 100; t <= 2500; t += 100) {
      await vi.advanceTimersByTimeAsync(100);
      if (t < 2500) r.fire('scroll');
    }
    const o = r.outcome()!;
    expect(o.reason).toBe('max-wait');
    expect(o.waitedMs).toBe(2500);
    expect(o.activityDuringWait).toBeGreaterThan(0);
    expect(o.lastActivityAgoMs).toBeLessThan(250);
    expect(r.active()).toBe(0);
  });

  it('activity then silence: quiet 250 ms after the last event', async () => {
    const r = run();
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(100);
      r.fire('wheel');
    }
    await vi.advanceTimersByTimeAsync(250);
    expect(r.outcome()).toMatchObject({ reason: 'quiet', waitedMs: 750, activityDuringWait: 5, lastActivityAgoMs: 250 });
  });

  it('abort: resolves aborted immediately and removes listeners', async () => {
    const ac = new AbortController();
    const r = run({ signal: ac.signal });
    await vi.advanceTimersByTimeAsync(100);
    r.fire();
    expect(r.active()).toBeGreaterThan(0);
    ac.abort();
    await r.p;
    expect(r.outcome()).toMatchObject({ reason: 'aborted', waitedMs: 100, activityDuringWait: 1 });
    expect(r.active()).toBe(0);
    // No timer left that could resolve or throw later.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('already-aborted signal: aborted without registering anything', async () => {
    const ac = new AbortController();
    ac.abort();
    const r = run({ signal: ac.signal });
    await r.p;
    expect(r.outcome()!.reason).toBe('aborted');
    expect(r.added).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('listeners are added once per event type and removed on every exit path', async () => {
    const ac = new AbortController();
    const cases: Array<() => Promise<ReturnType<typeof run>>> = [
      async () => {
        const r = run();
        await vi.advanceTimersByTimeAsync(250);
        return r;
      },
      async () => {
        const r = run();
        for (let t = 0; t < 2500; t += 100) {
          r.fire();
          await vi.advanceTimersByTimeAsync(100);
        }
        return r;
      },
      async () => {
        const r = run({ signal: ac.signal });
        ac.abort();
        return r;
      },
    ];
    for (const c of cases) {
      const r = await c();
      await r.p;
      expect(r.added.length).toBe(4);
      expect(r.removed.length).toBe(r.added.length);
      expect(r.active()).toBe(0);
    }
  });

  it('uses passive, capture listeners', async () => {
    const r = run();
    expect(r.added.map((a) => a.type).sort()).toEqual(['scroll', 'touchmove', 'touchstart', 'wheel']);
    for (const a of r.added) expect(a.options).toEqual({ passive: true, capture: true });
    await vi.advanceTimersByTimeAsync(250);
    await r.p;
    for (const x of r.removed) expect(x.options).toEqual({ capture: true });
  });

  it('events after resolution are ignored', async () => {
    const r = run();
    await vi.advanceTimersByTimeAsync(250);
    r.fire();
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.outcome()!.activityDuringWait).toBe(0);
  });

  it('property: quiet iff a 250 ms gap fits before 2500 ms; never earlier than 250 or later than 2500', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 3000 }), { maxLength: 40 }), async (raw) => {
        const times = [...raw].sort((a, b) => a - b);

        // Model: first gap start s (0 or an event time) whose gap reaches 250 ms, ending by 2500.
        let expected: { reason: 'quiet' | 'max-wait'; at: number } = { reason: 'max-wait', at: 2500 };
        const starts = [0, ...times.filter((t) => t < 2500)];
        for (let i = 0; i < starts.length; i++) {
          const s = starts[i]!;
          const next = times.find((t) => t > s) ?? Infinity; // events at the same instant as s share its gap start
          if (next - s >= 250 && s + 250 <= 2500) {
            expected = { reason: 'quiet', at: s + 250 };
            break;
          }
        }

        vi.setSystemTime(0);
        const r = run();
        let now = 0;
        for (const t of times) {
          if (r.outcome()) break;
          if (t > now) {
            await vi.advanceTimersByTimeAsync(t - now);
            now = t;
          }
          if (r.outcome()) break;
          r.fire();
        }
        await vi.advanceTimersByTimeAsync(3000);
        const o = r.outcome()!;
        expect(o.reason).toBe(expected.reason);
        expect(o.waitedMs).toBe(expected.at);
        expect(o.waitedMs).toBeGreaterThanOrEqual(250);
        expect(o.waitedMs).toBeLessThanOrEqual(2500);
        expect(r.active()).toBe(0);
        expect(r.removed.length).toBe(r.added.length);
      }),
      { numRuns: RUNS },
    );
  });
});
