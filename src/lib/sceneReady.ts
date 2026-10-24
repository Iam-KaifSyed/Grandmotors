/**
 * One-shot "3D scene is warm" signal.
 *
 * `SceneWarmup` (inside the R3F canvas) calls `markWarm()` once every scene
 * program has been precompiled, or as soon as warm-up is abandoned (error,
 * unsupported renderer, context loss, unmount, own timeout). `CinematicIntro`
 * subscribes with `onWarm()` so it can hold its overlay until the first real
 * 3D frame can render without a synchronous shader link, without coupling the
 * intro to React Three Fiber.
 *
 * No DOM, no three.js: safe to import anywhere and to test in node.
 */

export type WarmReason =
  | 'compiled' // compileAsync resolved: all scene programs ready
  | 'timeout' // warm-up took longer than its own safety timeout
  | 'error' // compileAsync threw or rejected
  | 'unsupported' // renderer has no compileAsync
  | 'contextLost' // webglcontextlost during warm-up
  | 'unmounted'; // SceneWarmup unmounted before finishing

export interface WarmInfo {
  reason: WarmReason;
  /** Timestamp (ms, same clock as `performance.now()`) when warm was marked. */
  at: number;
  /** Whether KHR_parallel_shader_compile was available (null = unknown). */
  parallelCompile?: boolean | null;
  /** `renderer.info.programs.length` right after warm-up (null = unknown). */
  programs?: number | null;
}

export type WarmDetail = Omit<WarmInfo, 'reason' | 'at'>;

export interface SceneReady {
  isWarm(): boolean;
  info(): WarmInfo | null;
  /** Marks the scene warm. Idempotent: only the first call counts; returns true for it. */
  markWarm(reason: WarmReason, detail?: WarmDetail): boolean;
  /**
   * Calls `cb` once when the scene becomes warm. A subscriber that arrives
   * after `markWarm()` is called synchronously. Returns an unsubscribe function.
   */
  onWarm(cb: (info: WarmInfo) => void): () => void;
  /** Resolves with the warm info, or with `null` if `timeoutMs` elapses first. */
  whenWarm(timeoutMs?: number): Promise<WarmInfo | null>;
  /** Marks the intro overlay as finished. Idempotent: returns true for the first call only. */
  markIntroDone(): boolean;
  isIntroDone(): boolean;
  /**
   * Calls `cb` once when the intro is done. A subscriber that arrives after
   * `markIntroDone()` is called synchronously. Returns an unsubscribe function.
   */
  onIntroDone(cb: () => void): () => void;
}

const defaultNow = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

export function createSceneReady(now: () => number = defaultNow): SceneReady {
  let warm: WarmInfo | null = null;
  const subscribers = new Set<(info: WarmInfo) => void>();

  const safeCall = (cb: (info: WarmInfo) => void, info: WarmInfo) => {
    // A throwing subscriber must never stop the others (the intro must not get stuck).
    try {
      cb(info);
    } catch (err) {
      console.error('[sceneReady] subscriber failed', err);
    }
  };

  let introDone = false;
  const introSubscribers = new Set<() => void>();

  const safeCallIntro = (cb: () => void) => {
    try {
      cb();
    } catch (err) {
      console.error('[sceneReady] intro subscriber failed', err);
    }
  };

  const api: SceneReady = {
    isIntroDone: () => introDone,
    markIntroDone() {
      if (introDone) return false;
      introDone = true;
      const pending = [...introSubscribers];
      introSubscribers.clear();
      pending.forEach(safeCallIntro);
      return true;
    },
    onIntroDone(cb) {
      if (introDone) {
        safeCallIntro(cb);
        return () => {};
      }
      introSubscribers.add(cb);
      return () => {
        introSubscribers.delete(cb);
      };
    },
    isWarm: () => warm !== null,
    info: () => warm,
    markWarm(reason, detail) {
      if (warm) return false;
      warm = { ...detail, reason, at: now() };
      const info = warm;
      const pending = [...subscribers];
      subscribers.clear();
      pending.forEach((cb) => safeCall(cb, info));
      return true;
    },
    onWarm(cb) {
      if (warm) {
        safeCall(cb, warm);
        return () => {};
      }
      subscribers.add(cb);
      return () => {
        subscribers.delete(cb);
      };
    },
    whenWarm(timeoutMs) {
      return new Promise<WarmInfo | null>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const unsubscribe = api.onWarm((info) => {
          if (timer !== undefined) clearTimeout(timer);
          resolve(info);
        });
        if (warm || timeoutMs === undefined) return;
        timer = setTimeout(() => {
          unsubscribe();
          resolve(null);
        }, Math.max(0, timeoutMs));
      });
    },
  };
  return api;
}

/** App-wide instance (one 3D experience per page load). */
export const sceneReady: SceneReady = createSceneReady();
