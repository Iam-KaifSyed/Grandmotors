import { useLayoutEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { sceneReady, type WarmReason } from '../../lib/sceneReady';
import { shouldQuietWait, waitForQuiet } from '../../lib/quietWait';
import { requestShadowRefresh } from './shadowSignature';
import { DEFAULT_WARMUP_TIMEOUT_MS, warmUpScene, type WarmupOutcome } from './shaderWarmup';

/**
 * Precompile all scene programs before the first 3D frame (design Change 6a).
 *
 * Placement: inside the scene's <Suspense>, after <Environment/> and
 * <HeroVehicle/>, so it mounts in the same commit as the complete scene graph
 * (R3F uses a concurrent root, so a suspended boundary never commits partial
 * children). Earlier siblings' layout effects (drei Environment attaching
 * `scene.environment`) have already run when this layout effect runs.
 *
 * Render hold (until the task 6 render gate exists): in the same commit, the
 * R3F frameloop is switched to 'never' and any already-queued frame is
 * dropped. That stops every render path at once: R3F's default render, the
 * floor reflector's own useFrame `gl.render(scene, virtualCamera)` + blur,
 * and the postprocessing composer (priority-1 useFrame). No other useFrame
 * runs either, which is harmless here: the scene is a pure function of scroll,
 * scroll is locked during the intro, and the next frame recomputes everything.
 * R3F only re-applies the Canvas `frameloop` prop when that prop changes
 * (applyRootConfiguration `changed('frameloop')`), and it is constant, so
 * re-renders of ExperienceRoot cannot undo the hold.
 *
 * Before the hold, frames render exactly as today (empty scene behind the
 * intro overlay). While held, the canvas keeps its last presented frame.
 *
 * Release (always, exactly once): warm-up compiled / errored / unsupported /
 * timed out, webglcontextlost, or unmount. Then the previous frameloop is
 * restored (R3F's store subscription invalidates and restarts its rAF loop),
 * a shadow refresh is requested, and `sceneReady.markWarm()` is called.
 *
 * Program-key match: a render target is bound during compile and three's own
 * PCFSoft -> PCF substitution is applied first (see shaderWarmup.ts). Smoke
 * check (desktop simulation, mobile emulation): programs 14 after warm-up, 20
 * after the first frame; the 6 added are exactly the ones listed below.
 *
 * Late arrival: if the scene arrives after the intro has already ended
 * (`sceneReady.isIntroDone()` at mount), the compile waits for a quiet moment
 * first (250 ms without wheel/touch/scroll, capped at 2.5 s, see quietWait.ts)
 * so it is less likely to start mid-gesture. The frameloop hold stays in place
 * during the wait, so the HUD and Director are paused meanwhile. This does not
 * remove the blocking: after the 2.5 s cap the compile starts even if the user
 * is still interacting, and its synchronous link work can still stall that
 * gesture. The warm-up timeout starts when the compile starts.
 *
 * Not precompiled (not in the scene graph; link on the first real frame):
 * postprocessing's fullscreen pass materials (RenderPass/EffectPass/Bloom
 * mipmap blur and luminance), drei's reflector BlurPass convolution material,
 * and shadow depth materials (none: no mesh casts shadows).
 */
export function SceneWarmup({ timeoutMs = DEFAULT_WARMUP_TIMEOUT_MS }: { timeoutMs?: number }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const get = useThree((s) => s.get);

  useLayoutEffect(() => {
    // --- Hold rendering (synchronous, in the commit: no rAF can run before this) ---
    const state = get();
    const previousLoop = state.frameloop;
    const held = previousLoop !== 'never';
    if (held) {
      state.setFrameloop('never');
      // invalidate() may have queued a frame during this commit; the loop would
      // still run it (frameloop === 'always' || internal.frames > 0).
      get().internal.frames = 0;
    }

    const abort = new AbortController();
    const canvas = gl.domElement;
    let released = false;

    const release = (reason: WarmReason, outcome?: WarmupOutcome) => {
      if (released) return;
      released = true;
      canvas.removeEventListener('webglcontextlost', onContextLost);
      try {
        if (held && get().frameloop === 'never') get().setFrameloop(previousLoop);
      } catch (err) {
        console.error('[SceneWarmup] failed to resume rendering', err);
      }
      // Step 3's mount re-arm is still pending (its useFrame did not run while
      // held); request again anyway so the first real frame renders the maps.
      requestShadowRefresh();
      if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
        try {
          performance.mark('gm:scene-warm', { detail: { reason } });
        } catch {
          /* ignore */
        }
      }
      if (outcome?.error !== undefined) console.warn('[SceneWarmup] warm-up failed, rendering normally', outcome.error);
      sceneReady.markWarm(reason, {
        parallelCompile: outcome?.parallelCompile ?? null,
        programs: outcome?.programs ?? null,
      });
    };

    const onContextLost = () => {
      abort.abort();
      release('contextLost');
    };
    canvas.addEventListener('webglcontextlost', onContextLost);

    // Start after the commit's remaining effects (EffectComposer creation etc.)
    // and give the intro animation a tick between the commit and the compile.
    const compile = () => {
      warmUpScene(gl, scene, camera, { timeoutMs, signal: abort.signal }).then((outcome) => {
        if (outcome.reason === 'aborted') return; // released by the abort source
        release(outcome.reason, outcome);
      });
    };
    // Intro still running (the normal case): compile on the next tick, as before.
    // Scene arrived after the intro ended: wait for a quiet moment first. The
    // render hold stays in place meanwhile; abort/unmount/context loss end the
    // wait without compiling (the abort source releases and marks warm).
    const lateArrival = shouldQuietWait(sceneReady.isIntroDone());
    const startTimer = setTimeout(() => {
      if (!lateArrival) {
        compile();
        return;
      }
      waitForQuiet({ target: window, signal: abort.signal }).then((outcome) => {
        if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
          try {
            performance.mark('gm:warm-quiet-wait', { detail: outcome });
          } catch {
            /* ignore */
          }
        }
        if (outcome.reason === 'aborted') return; // released by the abort source
        compile();
      });
    }, 0);

    return () => {
      clearTimeout(startTimer);
      abort.abort();
      release('unmounted');
    };
  }, [gl, scene, camera, get, timeoutMs]);

  return null;
}
