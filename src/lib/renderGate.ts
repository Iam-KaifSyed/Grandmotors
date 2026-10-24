/**
 * Demand-based rendering gate for the 3D experience.
 *
 * Coordinates pausing and resuming React Three Fiber rendering based on:
 * 1. 'covered': The 3D canvas is completely obscured by normal HTML content.
 * 2. 'settled': Scroll-driven camera and vehicle damping have genuinely converged.
 *
 * Safe to import anywhere, pure TypeScript, no Three.js or DOM coupling.
 */

export type PauseReason = 'covered' | 'settled';

export interface RenderGate {
  /** Add a pause reason. If this pauses rendering, subscribers are notified. */
  pause(reason: PauseReason): void;
  /** Remove a pause reason. If all reasons are cleared, wake listeners are notified. */
  resume(reason: PauseReason): void;
  /** Whether rendering is currently paused. */
  isPaused(): boolean;
  /** Returns list of currently active pause reasons. */
  getReasons(): PauseReason[];
  /**
   * Request a fresh frame render.
   * Clears 'settled' status. If not 'covered', wakes rendering immediately.
   */
  requestRender(): void;
  /** Subscribe to paused / unpaused state transitions. */
  subscribe(cb: (isPaused: boolean) => void): () => void;
  /** Subscribe to wake events (called when unpausing or when requestRender is invoked). */
  onWake(cb: () => void): () => void;
  /** Reset internal state and active reasons (primarily for testing). */
  reset(): void;
}

export function createRenderGate(): RenderGate {
  const activeReasons = new Set<PauseReason>();
  const stateSubscribers = new Set<(isPaused: boolean) => void>();
  const wakeSubscribers = new Set<() => void>();

  const notifyState = (paused: boolean) => {
    const list = [...stateSubscribers];
    list.forEach((cb) => {
      try {
        cb(paused);
      } catch (err) {
        console.error('[renderGate] subscriber error', err);
      }
    });
  };

  const notifyWake = () => {
    const list = [...wakeSubscribers];
    list.forEach((cb) => {
      try {
        cb();
      } catch (err) {
        console.error('[renderGate] wake subscriber error', err);
      }
    });
  };

  return {
    pause(reason: PauseReason) {
      const wasPaused = activeReasons.size > 0;
      activeReasons.add(reason);
      if (!wasPaused) {
        notifyState(true);
      }
    },

    resume(reason: PauseReason) {
      const wasPaused = activeReasons.size > 0;
      activeReasons.delete(reason);
      const isNowPaused = activeReasons.size > 0;
      if (wasPaused && !isNowPaused) {
        notifyState(false);
        notifyWake();
      }
    },

    isPaused() {
      return activeReasons.size > 0;
    },

    getReasons() {
      return Array.from(activeReasons);
    },

    requestRender() {
      // Clear settled state
      activeReasons.delete('settled');
      // Only wake if not blocked by another reason (e.g. 'covered')
      if (activeReasons.size === 0) {
        notifyWake();
      }
    },

    subscribe(cb: (isPaused: boolean) => void) {
      stateSubscribers.add(cb);
      return () => {
        stateSubscribers.delete(cb);
      };
    },

    onWake(cb: () => void) {
      wakeSubscribers.add(cb);
      return () => {
        wakeSubscribers.delete(cb);
      };
    },

    reset() {
      activeReasons.clear();
      stateSubscribers.clear();
      wakeSubscribers.clear();
    },
  };
}

/** App-wide singleton instance. */
export const renderGate: RenderGate = createRenderGate();
