/**
 * Shared scroll state. Mutated outside React on purpose: the render loop reads it
 * every frame and nothing re-renders when it changes.
 */
export const scrollState = {
  /** Raw 0..1 scroll position. */
  target: 0,
  /** Damped value the camera actually follows. */
  current: 0,
};

/** Frame-rate independent exponential smoothing. */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

/** Threshold below which damped scroll progress snaps directly to target (approx 0.04px across 40,000px). */
export const EPS_SNAP = 1e-6;

export interface StepScrollResult {
  next: number;
  changed: boolean;
}

/**
 * Step damped scroll progress towards target.
 * Snaps to target once within `eps` or upon crossing target, guaranteeing finite convergence.
 */
export function stepScroll(
  current: number,
  target: number,
  lambda: number,
  dt: number,
  eps: number = EPS_SNAP
): StepScrollResult {
  if (current === target || dt <= 0) {
    return { next: current, changed: false };
  }

  // Clamp dt to (0, 0.1] to prevent instability after background tab throttling
  const safeDt = Math.min(dt, 0.1);
  const rawNext = current + (target - current) * (1 - Math.exp(-lambda * safeDt));

  // Snap to target if within epsilon or if overshoot occurred
  if (
    Math.abs(target - rawNext) <= eps ||
    (current < target && rawNext >= target) ||
    (current > target && rawNext <= target)
  ) {
    return { next: target, changed: target !== current };
  }

  return { next: rawNext, changed: true };
}
