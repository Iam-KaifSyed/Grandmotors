/**
 * Intro gating decision (Change 6a).
 *
 * **Validates: Requirements 2.5, 3.11**
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { INTRO_TIMING, planIntro } from './introGate';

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
