/**
 * Shader warm-up: precompile every scene program before the first 3D frame.
 *
 * Uses three's supported async path, `renderer.compileAsync(scene, camera)`
 * (three r186, WebGLRenderer.js ~1515): it runs `compile()` synchronously,
 * which issues the compile/link calls for every material in the scene, then
 * polls `program.isReady()` every 10 ms. With KHR_parallel_shader_compile the
 * poll reads COMPLETION_STATUS_KHR and never blocks; without it, the first
 * readiness check blocks once (one task), which is still no worse than today's
 * first-frame link.
 *
 * Program variants: WebGLPrograms.getParameters derives `toneMapping`
 * (NoToneMapping for any non-XR render target) and `outputColorSpace`
 * (working color space for any non-XR render target) from
 * `renderer.getRenderTarget()`. The scene is only ever drawn into render
 * targets (postprocessing's HalfFloat input buffer via RenderPass, and the
 * floor reflector's HalfFloat fbo1), so a render target must be bound while
 * compiling or the canvas variants (ACES + sRGB) would be built instead and
 * the real ones would link synchronously at first render. The target's type,
 * size and sample count are not part of the program key; a 1x1 HalfFloat
 * target matches the real ones anyway.
 *
 * The target is bound only around the synchronous `compile()` part and is
 * restored and disposed before this function first yields, so no frame or
 * other code can ever observe it.
 *
 * This function never rejects: every failure path resolves with an outcome so
 * the caller can always fall back to rendering normally.
 */
import * as THREE from 'three';

export const DEFAULT_WARMUP_TIMEOUT_MS = 5000;

export type WarmupReason = 'compiled' | 'unsupported' | 'error' | 'timeout' | 'aborted';

export interface WarmupOutcome {
  reason: WarmupReason;
  error?: unknown;
  /** KHR_parallel_shader_compile availability (null = could not be determined). */
  parallelCompile: boolean | null;
  /** renderer.info.programs.length after warm-up (null = unknown). */
  programs: number | null;
}

/** The subset of THREE.WebGLRenderer used here (mockable in tests). */
export interface WarmupRenderer {
  compileAsync?: (scene: THREE.Object3D, camera: THREE.Camera) => Promise<unknown> | unknown;
  getRenderTarget(): THREE.WebGLRenderTarget | null;
  getActiveCubeFace(): number;
  getActiveMipmapLevel(): number;
  setRenderTarget(target: THREE.WebGLRenderTarget | null, activeCubeFace?: number, activeMipmapLevel?: number): void;
  extensions?: { has(name: string): boolean };
  info?: { programs?: readonly unknown[] | null };
  shadowMap?: { type: THREE.ShadowMapType };
}

/**
 * three r186 removed PCFSoftShadowMap: WebGLShadowMap.render replaces it with
 * PCFShadowMap the first time it renders with shadow-casting lights
 * (WebGLShadowMap.js ~99-103). R3F's `shadows` prop sets PCFSoftShadowMap, so
 * `shadowMap.type` reads 2 until the first post-asset frame and 1 forever after;
 * every rendered frame uses PCF. `shadowMapType` is part of the program cache
 * key, so compiling before that first shadow render would build every lit
 * program for the wrong value and they would all relink at the first frame.
 * Applying three's own substitution a few hundred ms earlier changes nothing
 * that is ever rendered. Returns true when the type was changed.
 */
/** Value of three's deprecated `PCFSoftShadowMap` constant (referenced by value to avoid the deprecation hint). */
export const REMOVED_PCF_SOFT_SHADOW_MAP = 2 as THREE.ShadowMapType;

export function normalizeRemovedShadowType(renderer: Pick<WarmupRenderer, 'shadowMap'>): boolean {
  const sm = renderer.shadowMap;
  if (sm && sm.type === REMOVED_PCF_SOFT_SHADOW_MAP) {
    sm.type = THREE.PCFShadowMap;
    return true;
  }
  return false;
}

export interface WarmupTarget {
  dispose(): void;
}

export interface WarmupOptions {
  timeoutMs?: number;
  /** Abort (context loss, unmount): resolves immediately with reason 'aborted'. */
  signal?: AbortSignal;
  /** Factory for the temporary render target (tests inject a mock). */
  createTarget?: () => WarmupTarget;
}

/** Matches the composer input buffer / reflector fbo kind (non-XR, HalfFloat). */
export function createWarmupTarget(): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
}

function readParallel(renderer: WarmupRenderer): boolean | null {
  try {
    return renderer.extensions ? renderer.extensions.has('KHR_parallel_shader_compile') : null;
  } catch {
    return null;
  }
}

function readPrograms(renderer: WarmupRenderer): number | null {
  try {
    const p = renderer.info?.programs;
    return Array.isArray(p) ? p.length : null;
  } catch {
    return null;
  }
}

export async function warmUpScene(
  renderer: WarmupRenderer,
  scene: THREE.Object3D,
  camera: THREE.Camera,
  options: WarmupOptions = {},
): Promise<WarmupOutcome> {
  const { timeoutMs = DEFAULT_WARMUP_TIMEOUT_MS, signal, createTarget = createWarmupTarget } = options;
  const parallelCompile = readParallel(renderer);
  const outcome = (reason: WarmupReason, error?: unknown): WarmupOutcome => ({
    reason,
    ...(error !== undefined ? { error } : {}),
    parallelCompile,
    programs: readPrograms(renderer),
  });

  if (signal?.aborted) return outcome('aborted');
  if (typeof renderer.compileAsync !== 'function') return outcome('unsupported');

  // Synchronous part: bind a render target, issue all compiles, restore.
  let pending: Promise<unknown>;
  let target: WarmupTarget | null = null;
  let saved: { target: THREE.WebGLRenderTarget | null; face: number; level: number } | null = null;
  try {
    saved = {
      target: renderer.getRenderTarget(),
      face: renderer.getActiveCubeFace(),
      level: renderer.getActiveMipmapLevel(),
    };
    normalizeRemovedShadowType(renderer);
    target = createTarget();
    renderer.setRenderTarget(target as unknown as THREE.WebGLRenderTarget);
    pending = Promise.resolve(renderer.compileAsync(scene, camera));
  } catch (error) {
    return outcome('error', error);
  } finally {
    if (saved) {
      try {
        renderer.setRenderTarget(saved.target, saved.face, saved.level);
      } catch {
        /* context may be lost; nothing else to restore */
      }
    }
    try {
      target?.dispose();
    } catch {
      /* ignore */
    }
  }

  // Asynchronous part: wait for readiness, bounded by timeout and abort.
  return new Promise<WarmupOutcome>((resolve) => {
    let done = false;
    const finish = (o: WarmupOutcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(o);
    };
    const onAbort = () => finish(outcome('aborted'));
    const timer = setTimeout(() => finish(outcome('timeout')), Math.max(0, timeoutMs));
    signal?.addEventListener('abort', onAbort);
    pending.then(
      () => finish(outcome('compiled')),
      (error: unknown) => finish(outcome('error', error)),
    );
  });
}
