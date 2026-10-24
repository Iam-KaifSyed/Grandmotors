/**
 * Early, non-blocking pre-compile of the PMREM programs (Step 4b-A).
 *
 * Why: three r186 builds the image-based-lighting map lazily. When a
 * MeshStandardMaterial is prepared with `scene.environment` set,
 * WebGLEnvironments.getPMREM() (WebGLEnvironments.js ~55-100) creates a
 * PMREMGenerator and runs `fromEquirectangular` synchronously. That renders with
 * two ShaderMaterials that have never been linked: the equirect->cubeUV
 * material and the GGX filter material (PMREMGenerator.js _textureToCubeUV and
 * _applyGGXFilter). `render()` needs the program right away, so the main thread
 * waits for the driver to link (about 300 ms in the desktop simulation), and that
 * wait lands inside the intro's title reveal.
 *
 * What: as soon as the renderer exists (well before the HDR arrives and while the
 * intro overlay is opaque) build the very same two ShaderMaterials with three's
 * own factories and issue their compile through `compileAsync`. With
 * KHR_parallel_shader_compile this never blocks: the link runs on a driver
 * thread. The renderer's program cache is keyed by shader code, defines and
 * render-state parameters (WebGLPrograms.getProgramCacheKey), not by material
 * instance, so when WebGLEnvironments later builds its own materials they find
 * the programs already linked (`acquireProgram` returns the cached program).
 * Nothing about the environment changes: same HDR, same PMREM sizes, same
 * samples, same shaders, same render targets. Only the link moment moves.
 *
 * Program-key match (same reasoning as shaderWarmup.ts): a non-XR render target
 * is bound during the compile (NoToneMapping, working color space), and three's
 * own PCFSoft -> PCF substitution is applied first because `shadowMapType` is
 * part of every key. The GGX defines depend on the cube size, which is
 * `texture.image.width / 4` (PMREMGenerator._fromTexture): 256 for the 1k
 * equirect HDR this site uses (empty_warehouse_01_1k.hdr, 1024 px wide). A
 * different size would only miss the cache (no visual effect, current behaviour).
 *
 * Reliance on three internals (pinned three 0.186.1): `_setSize`,
 * `_allocateTargets`, `_ggxMaterial`, `_equirectMaterial` on PMREMGenerator.
 * They are not exported anywhere else, and the shader sources/defines must be
 * byte-identical to the real run, so they cannot be copied. If any is missing
 * (a three upgrade) the function resolves with 'no-internals' and the app
 * behaves exactly as before.
 *
 * Lifetime: the materials stay alive until `dispose()` so their program
 * references keep the linked programs in the cache until the real PMREM run has
 * acquired them (the caller disposes after the scene warm-up). Fail-safe: this
 * never throws, never rejects, never blocks the intro or SceneWarmup.
 */
import * as THREE from 'three';
import {
  createWarmupTarget,
  normalizeRemovedShadowType,
  warmUpScene,
  type WarmupOutcome,
  type WarmupReason,
  type WarmupRenderer,
  type WarmupTarget,
} from './shaderWarmup';

/** PMREM cube size for a 1024 px wide equirect: 1024 / 4 (PMREMGenerator._fromTexture). */
export const ENV_PMREM_CUBE_SIZE = 256;
/** Link normally takes a few hundred ms in the background; this only bounds the readiness wait. */
export const ENV_PRECOMPILE_TIMEOUT_MS = 8000;

export type EnvPrecompileReason = WarmupReason | 'no-parallel-compile' | 'no-internals';

export interface EnvPrecompileOutcome {
  reason: EnvPrecompileReason;
  error?: unknown;
}

/** PMREMGenerator members used here (three r186, all but the two public methods are underscore-private). */
export interface PmremLike {
  compileEquirectangularShader(): void;
  dispose(): void;
  _setSize?: (size: number) => void;
  _allocateTargets?: () => { dispose(): void };
  _ggxMaterial?: THREE.Material | null;
  _equirectMaterial?: THREE.Material | null;
}

export interface EnvPrecompileOptions {
  cubeSize?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Factories injected by tests. */
  createGenerator?: (renderer: WarmupRenderer) => PmremLike;
  createTarget?: () => WarmupTarget;
  warm?: typeof warmUpScene;
}

export interface EnvPrecompileHandle {
  /** Settles once the programs are ready (or the attempt was abandoned). Never rejects. */
  done: Promise<EnvPrecompileOutcome>;
  /** Releases the temporary generator, materials and geometries. Idempotent, never throws. */
  dispose(): void;
}

function defaultCreateGenerator(renderer: WarmupRenderer): PmremLike {
  return new THREE.PMREMGenerator(renderer as unknown as THREE.WebGLRenderer) as unknown as PmremLike;
}

const quiet = (fn: () => void) => {
  try {
    fn();
  } catch {
    /* ignore: cleanup must never throw */
  }
};

export function startEnvPrecompile(renderer: WarmupRenderer, options: EnvPrecompileOptions = {}): EnvPrecompileHandle {
  const {
    cubeSize = ENV_PMREM_CUBE_SIZE,
    timeoutMs = ENV_PRECOMPILE_TIMEOUT_MS,
    signal,
    createGenerator = defaultCreateGenerator,
    createTarget = createWarmupTarget,
    warm = warmUpScene,
  } = options;

  let generator: PmremLike | null = null;
  let cubeUV: { dispose(): void } | null = null;
  const geometries: THREE.BufferGeometry[] = [];
  let disposed = false;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    const g = generator;
    const t = cubeUV;
    generator = null;
    cubeUV = null;
    if (g) quiet(() => g.dispose());
    if (t) quiet(() => t.dispose());
    geometries.splice(0).forEach((geo) => quiet(() => geo.dispose()));
  };

  const abandon = (reason: EnvPrecompileReason, error?: unknown): Promise<EnvPrecompileOutcome> => {
    dispose();
    return Promise.resolve({ reason, ...(error !== undefined ? { error } : {}) });
  };

  const run = (): Promise<EnvPrecompileOutcome> => {
    if (signal?.aborted) return abandon('aborted');
    // Without KHR_parallel_shader_compile the link would run inside linkProgram / the first
    // readiness check and block the main thread. Keep today's behaviour instead.
    let parallel = false;
    try {
      parallel = renderer.extensions?.has('KHR_parallel_shader_compile') === true;
    } catch {
      parallel = false;
    }
    if (!parallel) return abandon('no-parallel-compile');
    if (typeof renderer.compileAsync !== 'function') return abandon('unsupported');

    let target: WarmupTarget | null = null;
    let saved: { target: THREE.WebGLRenderTarget | null; face: number; level: number } | null = null;
    const group = new THREE.Group();
    try {
      const gen = createGenerator(renderer);
      generator = gen;

      // Same sequence PMREMGenerator._allocateTargets runs for the real texture:
      // creates the GGX (and blur) materials with the real defines for this cube size.
      if (typeof gen._setSize !== 'function' || typeof gen._allocateTargets !== 'function') {
        return abandon('no-internals');
      }
      gen._setSize(cubeSize);
      cubeUV = gen._allocateTargets();

      // Public API: creates the equirect material and issues its compile. Needs the same
      // render-target state as the real run, so it is bound only around this synchronous call.
      saved = {
        target: renderer.getRenderTarget(),
        face: renderer.getActiveCubeFace(),
        level: renderer.getActiveMipmapLevel(),
      };
      normalizeRemovedShadowType(renderer);
      target = createTarget();
      renderer.setRenderTarget(target as unknown as THREE.WebGLRenderTarget);
      gen.compileEquirectangularShader();
    } catch (error) {
      return abandon('error', error);
    } finally {
      if (saved) quiet(() => renderer.setRenderTarget(saved!.target, saved!.face, saved!.level));
      const t = target as WarmupTarget | null;
      if (t) quiet(() => t.dispose());
    }

    const gen = generator as PmremLike | null;
    const ggx = gen?._ggxMaterial;
    const equirect = gen?._equirectMaterial;
    if (!gen || !ggx || !equirect) return abandon('no-internals');

    // One group holding one mesh per material: warmUpScene binds a render target, issues
    // compileAsync (this also covers the GGX program) and resolves when all are ready.
    for (const material of [equirect, ggx]) {
      const geometry = new THREE.BufferGeometry();
      geometries.push(geometry);
      group.add(new THREE.Mesh(geometry, material));
    }

    return warm(renderer, group, new THREE.OrthographicCamera(), { timeoutMs, signal }).then(
      (outcome: WarmupOutcome): EnvPrecompileOutcome => {
        if (outcome.reason === 'error' || outcome.reason === 'aborted' || outcome.reason === 'unsupported') {
          dispose();
        }
        return { reason: outcome.reason, ...(outcome.error !== undefined ? { error: outcome.error } : {}) };
      },
      (error: unknown) => {
        dispose();
        return { reason: 'error' as const, error };
      },
    );
  };

  let done: Promise<EnvPrecompileOutcome>;
  try {
    done = run();
  } catch (error) {
    done = abandon('error', error);
  }
  return { done, dispose };
}
