import { describe, it, expect } from 'vitest';
import { damp, stepScroll, EPS_SNAP } from './progress';

describe('progress / stepScroll', () => {
  it('preserves existing damp function behavior', () => {
    const res = damp(0, 1, 5.0, 0.016);
    expect(res).toBeGreaterThan(0);
    expect(res).toBeLessThan(1);
    expect(res).toBeCloseTo(0.07688, 3);
  });

  it('returns changed: false when current equals target', () => {
    const result = stepScroll(0.5, 0.5, 5.0, 0.016);
    expect(result.next).toBe(0.5);
    expect(result.changed).toBe(false);
  });

  it('advances towards target and reports changed: true', () => {
    const result = stepScroll(0, 1, 5.0, 0.016);
    expect(result.next).toBeGreaterThan(0);
    expect(result.next).toBeLessThan(1);
    expect(result.changed).toBe(true);
  });

  it('converges to target within finite iterations (60fps simulation)', () => {
    let current = 0;
    const target = 0.85;
    const dt = 1 / 60;
    let frames = 0;
    const MAX_FRAMES = 300; // 5 seconds max

    while (frames < MAX_FRAMES) {
      const step = stepScroll(current, target, 5.0, dt);
      current = step.next;
      frames++;
      if (!step.changed) break;
    }

    expect(current).toBe(target);
    expect(frames).toBeLessThan(200); // Should converge in under ~3.5 seconds
  });

  it('snaps to target when within EPS_SNAP', () => {
    const target = 0.5;
    const current = target - EPS_SNAP / 2;
    const step = stepScroll(current, target, 5.0, 0.016);
    expect(step.next).toBe(target);
    expect(step.changed).toBe(true); // Changed from current to target

    // Next step should report changed: false
    const nextStep = stepScroll(step.next, target, 5.0, 0.016);
    expect(nextStep.next).toBe(target);
    expect(nextStep.changed).toBe(false);
  });

  it('works in reverse scrolling (target < current)', () => {
    let current = 1.0;
    const target = 0.2;
    const dt = 1 / 60;
    let frames = 0;

    while (frames < 300) {
      const step = stepScroll(current, target, 5.0, dt);
      current = step.next;
      frames++;
      if (!step.changed) break;
    }

    expect(current).toBe(target);
    expect(frames).toBeLessThan(200);
  });

  it('handles negative or zero dt safely without jumping', () => {
    const stepZero = stepScroll(0.2, 0.8, 5.0, 0);
    expect(stepZero.next).toBe(0.2);
    expect(stepZero.changed).toBe(false);

    const stepNeg = stepScroll(0.2, 0.8, 5.0, -0.01);
    expect(stepNeg.next).toBe(0.2);
    expect(stepNeg.changed).toBe(false);
  });

  it('clamps large dt to prevent unbounded jumps', () => {
    const step = stepScroll(0, 1, 5.0, 10.0); // 10 second lag spike clamped to 0.1s
    expect(step.next).toBeLessThan(1.0);
    expect(step.next).toBeCloseTo(1 - Math.exp(-0.5), 3); // 1 - e^-0.5 ≈ 0.393
  });
});
