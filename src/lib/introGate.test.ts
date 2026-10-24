/**
 * Intro gating decision (Change 6a).
 *
 * **Validates: Requirements 2.5, 3.11**
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { INTRO_TIMING, MOBILE_INTRO_TIMING, planIntro, selectIntroTiming } from './introGate';

const RUNS = 200;

describe('planIntro', () => {
  it('matches the original CinematicIntro timeline constants', () => {
    expect(INTRO_TIMING.fadeAt).toBe(2.2);
    expect(INTRO_TIMING.fadeDuration).toBe(0.8);
    expect(INTRO_TIMING.fadeAt + INTRO_TIMING.fadeDuration + INTRO_TIMING.backupSlack).toBeCloseTo(3.2, 12);
    expect(INTRO_TIMING.hardTimeout).toBeGreaterThanOrEqual(6);
    expect(INTRO_TIMING.hardTimeout).toBeLessThanOrEqual(8);
  });

  it('warm before the fade point: timing exactly unchanged', () => {
    for (const warmAt of [0, 0.8, 1.3, 2.2]) {
      const p = planIntro(warmAt);
      expect(p.held).toBe(false);
      expect(p.releasedBy).toBe('warm');
      expect(p.fadeStart).toBe(2.2);
      expect(p.complete).toBeCloseTo(3.0, 12);
      expect(Math.round(p.backup * 1000)).toBe(3200);
    }
  });

  it('warm late: held until warm, then the normal fade', () => {
    const p = planIntro(4.1);
    expect(p.held).toBe(true);
    expect(p.releasedBy).toBe('warm');
    expect(p.fadeStart).toBe(4.1);
    expect(p.complete).toBeCloseTo(4.9, 12);
    expect(p.backup).toBeCloseTo(5.1, 12);
  });

  it('never warm (or warm after the hard timeout): fade at the hard timeout', () => {
    for (const warmAt of [null, 7.5, 60, Number.NaN, Number.POSITIVE_INFINITY]) {
      const p = planIntro(warmAt);
      expect(p.held).toBe(true);
      expect(p.releasedBy).toBe('timeout');
      expect(p.fadeStart).toBe(INTRO_TIMING.hardTimeout);
      expect(p.backup).toBeCloseTo(INTRO_TIMING.hardTimeout + 1.0, 12);
    }
  });

  it('warm before mount counts as warm at 0', () => {
    expect(planIntro(-3)).toEqual(planIntro(0));
  });

  it('property: fade never earlier than normal, never later than the hard timeout, backup after completion', () => {
    fc.assert(
      fc.property(fc.option(fc.double({ min: -5, max: 20, noNaN: true }), { nil: null }), (warmAt) => {
        const p = planIntro(warmAt);
        expect(p.fadeStart).toBeGreaterThanOrEqual(INTRO_TIMING.fadeAt);
        expect(p.fadeStart).toBeLessThanOrEqual(INTRO_TIMING.hardTimeout);
        expect(p.complete).toBeCloseTo(p.fadeStart + INTRO_TIMING.fadeDuration, 12);
        expect(p.backup).toBeGreaterThan(p.complete);
        if (warmAt !== null && warmAt <= INTRO_TIMING.fadeAt) {
          expect(p.fadeStart).toBe(INTRO_TIMING.fadeAt);
          expect(p.held).toBe(false);
        }
        if (warmAt !== null && warmAt > INTRO_TIMING.fadeAt && warmAt <= INTRO_TIMING.hardTimeout) {
          // Fade starts the moment the scene is warm: no extra delay.
          expect(p.fadeStart).toBe(warmAt);
        }
      }),
      { numRuns: RUNS },
    );
  });
});

/** Verbatim copy of the pre-Step-4c planIntro, to prove desktop output is unchanged. */
function referencePlanIntro(warmAt: number | null) {
  const timing = { fadeAt: 2.2, fadeDuration: 0.8, backupSlack: 0.2, hardTimeout: 7 };
  const warmInTime = warmAt !== null && Number.isFinite(warmAt) && warmAt <= timing.hardTimeout;
  const releaseAt = warmInTime ? Math.max(0, warmAt as number) : timing.hardTimeout;
  const held = releaseAt > timing.fadeAt;
  const fadeStart = held ? releaseAt : timing.fadeAt;
  const complete = fadeStart + timing.fadeDuration;
  return {
    fadeStart,
    complete,
    backup: complete + timing.backupSlack,
    held,
    releasedBy: warmInTime ? 'warm' : 'timeout',
  };
}

describe('selectIntroTiming / MOBILE_INTRO_TIMING', () => {
  it('selects mobile timing only for mobile', () => {
    expect(selectIntroTiming(true)).toBe(MOBILE_INTRO_TIMING);
    expect(selectIntroTiming(false)).toBe(INTRO_TIMING);
  });

  it('INTRO_TIMING is unchanged and both timings are frozen', () => {
    expect(INTRO_TIMING).toEqual({ fadeAt: 2.2, fadeDuration: 0.8, backupSlack: 0.2, hardTimeout: 7 });
    expect(MOBILE_INTRO_TIMING).toEqual({ fadeAt: 2.2, fadeDuration: 0.8, backupSlack: 0.2, hardTimeout: 3.0 });
    expect(Object.isFrozen(INTRO_TIMING)).toBe(true);
    expect(Object.isFrozen(MOBILE_INTRO_TIMING)).toBe(true);
  });

  it('mobile: warm by the fade point is identical to desktop', () => {
    for (const warmAt of [-1, 0, 1.3, 2.2]) {
      const p = planIntro(warmAt, MOBILE_INTRO_TIMING);
      expect(p).toEqual(planIntro(warmAt, INTRO_TIMING));
      expect(p.fadeStart).toBe(2.2);
      expect(p.complete).toBeCloseTo(3.0, 12);
      expect(p.backup).toBeCloseTo(3.2, 12);
    }
  });

  it('mobile: warm at 2.6 s holds to 2.6 s', () => {
    const p = planIntro(2.6, MOBILE_INTRO_TIMING);
    expect(p.held).toBe(true);
    expect(p.releasedBy).toBe('warm');
    expect(p.fadeStart).toBe(2.6);
    expect(p.complete).toBeCloseTo(3.4, 12);
  });

  it('mobile: warm after 3.0 s or never fades at 3.0 s', () => {
    for (const warmAt of [3.01, 5, 60, null, Number.NaN]) {
      const p = planIntro(warmAt, MOBILE_INTRO_TIMING);
      expect(p.releasedBy).toBe('timeout');
      expect(p.fadeStart).toBe(3.0);
      expect(p.complete).toBeCloseTo(3.8, 12);
      expect(p.backup).toBeCloseTo(4.0, 12);
    }
  });

  it('property: mobile completes by 3.8 s / backup by 4.0 s; desktop by 7.8 s / 8.0 s and unchanged', () => {
    fc.assert(
      fc.property(fc.option(fc.double({ min: -1, max: 20, noNaN: true }), { nil: null }), (warmAt) => {
        const m = planIntro(warmAt, MOBILE_INTRO_TIMING);
        expect(m.complete).toBeLessThanOrEqual(3.8 + 1e-9);
        expect(m.backup).toBeLessThanOrEqual(4.0 + 1e-9);
        expect(m.fadeStart).toBeGreaterThanOrEqual(2.2);
        expect(m.fadeStart).toBeLessThanOrEqual(3.0);

        const d = planIntro(warmAt, selectIntroTiming(false));
        expect(d.complete).toBeLessThanOrEqual(7.8 + 1e-9);
        expect(d.backup).toBeLessThanOrEqual(8.0 + 1e-9);
        expect(d).toEqual(referencePlanIntro(warmAt));
        expect(planIntro(warmAt)).toEqual(referencePlanIntro(warmAt));
      }),
      { numRuns: RUNS },
    );
  });
});
