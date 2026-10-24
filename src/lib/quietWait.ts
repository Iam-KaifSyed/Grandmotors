/**
 * Quiet-wait: resolves once the user has stopped interacting for `quietMs`,
 * or after `maxWaitMs` at the latest (even if interaction continues, so a
 * deferred job can still start; `lastActivityAgoMs` tells the caller whether
 * it did). Used by SceneWarmup when the scene arrives after the intro ended,
 * to avoid starting the shader compile in the middle of a scroll or touch.
 *
 * - Passive, capture listeners only; registered only while waiting and removed
 *   on every exit path (quiet, max-wait, abort).
 * - If no activity ever occurs, resolves after `quietMs` (not `maxWaitMs`).
 * - Never rejects. Timers, clock and event target are injectable for tests.
 *
 * No DOM types are required: any target with add/removeEventListener works.
 */

export interface QuietWaitTarget {
  addEventListener(type: string, listener: () => void, options?: { passive?: boolean; capture?: boolean }): void;
  removeEventListener(type: string, listener: () => void, options?: { capture?: boolean }): void;
}

export interface QuietWaitOptions {
  /** Required gap without activity. Default 250 ms. */
  quietMs?: number;
  /** Hard cap on the wait. Default 2500 ms. */
  maxWaitMs?: number;
  /** Where to listen for activity. Default: `globalThis` when it supports events. */
  target?: QuietWaitTarget;
  events?: string[];
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  signal?: AbortSignal;
}

export interface QuietWaitOutcome {
  reason: 'quiet' | 'max-wait' | 'aborted';
  waitedMs: number;
  /** Number of activity events seen while waiting. */
  activityDuringWait: number;
  /** Time from the last activity event to resolution (= waitedMs if there was none). */
  lastActivityAgoMs: number;
}

export const DEFAULT_QUIET_MS = 250;
export const DEFAULT_MAX_WAIT_MS = 2500;
export const DEFAULT_ACTIVITY_EVENTS: readonly string[] = ['wheel', 'touchstart', 'touchmove', 'scroll'];

/** Whether the warm-up should wait for a quiet moment: only when the intro has already ended. */
export function shouldQuietWait(introDone: boolean): boolean {
  return introDone;
}

const defaultNow = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

export function waitForQuiet(opts: QuietWaitOptions = {}): Promise<QuietWaitOutcome> {
  const quietMs = Math.max(0, opts.quietMs ?? DEFAULT_QUIET_MS);
  const maxWaitMs = Math.max(0, opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS);
  const events = opts.events ?? [...DEFAULT_ACTIVITY_EVENTS];
  const now = opts.now ?? defaultNow;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const signal = opts.signal;
  const target =
    opts.target ??
    (typeof globalThis.addEventListener === 'function' ? (globalThis as unknown as QuietWaitTarget) : undefined);

  return new Promise<QuietWaitOutcome>((resolve) => {
    const start = now();
    let lastActivityAt: number | null = null;
    let count = 0;
    let done = false;
    let quietTimer: unknown;
    let maxTimer: unknown;
    let listening = false;

    const cleanup = () => {
      if (quietTimer !== undefined) clearTimer(quietTimer);
      if (maxTimer !== undefined) clearTimer(maxTimer);
      quietTimer = maxTimer = undefined;
      signal?.removeEventListener('abort', onAbort);
      if (listening && target) {
        listening = false;
        for (const type of events) {
          try {
            target.removeEventListener(type, onActivity, { capture: true });
          } catch {
            /* ignore */
          }
        }
      }
    };

    const finish = (reason: QuietWaitOutcome['reason']) => {
      if (done) return;
      done = true;
      const t = now();
      cleanup();
      resolve({
        reason,
        waitedMs: t - start,
        activityDuringWait: count,
        lastActivityAgoMs: t - (lastActivityAt ?? start),
      });
    };

    function onAbort() {
      finish('aborted');
    }

    function onActivity() {
      if (done) return;
      count += 1;
      lastActivityAt = now();
      if (quietTimer !== undefined) clearTimer(quietTimer);
      quietTimer = setTimer(() => finish('quiet'), quietMs);
    }

    const onMax = () => {
      // A quiet gap that ends exactly at the cap still counts as quiet.
      finish(now() - (lastActivityAt ?? start) >= quietMs ? 'quiet' : 'max-wait');
    };

    try {
      if (signal?.aborted) {
        finish('aborted');
        return;
      }
      signal?.addEventListener('abort', onAbort);
      if (target) {
        // Mark first so a partial registration failure is still fully removed.
        listening = true;
        for (const type of events) target.addEventListener(type, onActivity, { passive: true, capture: true });
      }
      quietTimer = setTimer(() => finish('quiet'), quietMs);
      maxTimer = setTimer(onMax, maxWaitMs);
    } catch {
      // Never reject: if setup fails, do not delay the caller.
      finish('quiet');
    }
  });
}
