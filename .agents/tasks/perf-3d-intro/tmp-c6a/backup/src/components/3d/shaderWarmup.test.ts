/**
 * Shader warm-up (Change 6a): render-target binding and error paths.
 *
 * **Validates: Requirements 2.5, 3.11**
 *
 * The renderer is a small fake with the WebGLRenderer render-target API; the
 * scene/camera are real three objects (no WebGL needed).
 */
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWarmupTarget, normalizeRemovedShadowType, REMOVED_PCF_SOFT_SHADOW_MAP, warmUpScene, type WarmupRenderer, type WarmupTarget } from './shaderWarmup';

afterEach(() => {
  vi.useRealTimers();
});

const PREV = { isPrev: true } as unknown as THREE.WebGLRenderTarget;

function fakeRenderer(compileAsync?: WarmupRenderer['compileAsync'], opts: { parallel?: boolean; programs?: number } = {}) {
  const calls: Array<{ target: unknown; face?: number; level?: number }> = [];
  let current: unknown = PREV;
  const r: WarmupRenderer & { calls: typeof calls; current: () => unknown } = {
    compileAsync,
    getRenderTarget: () => current as THREE.WebGLRenderTarget | null,
    getActiveCubeFace: () => 2,
    getActiveMipmapLevel: () => 1,
    setRenderTarget: (target, face, level) => {
      calls.push({ target, face, level });
      current = target;
    },
    extensions: { has: (name: string) => name === 'KHR_parallel_shader_compile' && opts.parallel !== false },
    info: { programs: new Array(opts.programs ?? 0).fill({}) },
    calls,
    current: () => current,
  };
  return r;
}

function fakeTarget() {
  const t: WarmupTarget & { disposed: number } = {
    disposed: 0,
    dispose() {
      this.disposed++;
    },
  };
  return t;
}

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera();

describe('warmUpScene', () => {
  it('compiles with a temporary render target bound, then restores and disposes it', async () => {
    const target = fakeTarget();
    let boundDuringCompile: unknown = null;
    const r = fakeRenderer(
      vi.fn((s, c) => {
        expect(s).toBe(scene);
        expect(c).toBe(camera);
        boundDuringCompile = r.getRenderTarget();
        return Promise.resolve(s);
      }),
      { programs: 19 },
    );

    const out = await warmUpScene(r, scene, camera, { createTarget: () => target });

    expect(out).toEqual({ reason: 'compiled', parallelCompile: true, programs: 19 });
    expect(boundDuringCompile).toBe(target);
    expect(r.current()).toBe(PREV);
    expect(r.calls.at(-1)).toEqual({ target: PREV, face: 2, level: 1 });
    expect(target.disposed).toBe(1);
  });

  it('restores and disposes before yielding (nothing can render into the temp target)', async () => {
    const target = fakeTarget();
    let resolveCompile!: () => void;
    const r = fakeRenderer(() => new Promise<void>((res) => (resolveCompile = res)));
    const p = warmUpScene(r, scene, camera, { createTarget: () => target });

    expect(r.current()).toBe(PREV);
    expect(target.disposed).toBe(1);

    resolveCompile();
    await expect(p).resolves.toMatchObject({ reason: 'compiled' });
  });

  it('compileAsync missing -> unsupported, renderer untouched', async () => {
    const target = fakeTarget();
    const r = fakeRenderer(undefined);
    const out = await warmUpScene(r, scene, camera, { createTarget: () => target });
    expect(out.reason).toBe('unsupported');
    expect(r.calls).toHaveLength(0);
    expect(target.disposed).toBe(0);
  });

  it('compileAsync throws synchronously -> error, target restored and disposed', async () => {
    const target = fakeTarget();
    const boom = new Error('link failed');
    const r = fakeRenderer(() => {
      throw boom;
    });
    const out = await warmUpScene(r, scene, camera, { createTarget: () => target });
    expect(out.reason).toBe('error');
    expect(out.error).toBe(boom);
    expect(r.current()).toBe(PREV);
    expect(target.disposed).toBe(1);
  });

  it('compileAsync rejects -> error, target restored and disposed', async () => {
    const target = fakeTarget();
    const r = fakeRenderer(() => Promise.reject(new Error('nope')));
    const out = await warmUpScene(r, scene, camera, { createTarget: () => target });
    expect(out.reason).toBe('error');
    expect(r.current()).toBe(PREV);
    expect(target.disposed).toBe(1);
  });

  it('setRenderTarget throws -> error, still disposes, never rejects', async () => {
    const target = fakeTarget();
    const r = fakeRenderer(() => Promise.resolve());
    r.setRenderTarget = () => {
      throw new Error('context lost');
    };
    const out = await warmUpScene(r, scene, camera, { createTarget: () => target });
    expect(out.reason).toBe('error');
    expect(target.disposed).toBe(1);
  });

  it('readiness never arrives -> timeout', async () => {
    vi.useFakeTimers();
    const target = fakeTarget();
    const r = fakeRenderer(() => new Promise(() => {}));
    const p = warmUpScene(r, scene, camera, { timeoutMs: 5000, createTarget: () => target });
    let result: unknown = 'pending';
    p.then((o) => (result = o.reason));
    await vi.advanceTimersByTimeAsync(4999);
    expect(result).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe('timeout');
    expect(r.current()).toBe(PREV);
    expect(target.disposed).toBe(1);
  });

  it('abort (context loss / unmount) resolves immediately; pre-aborted skips compile', async () => {
    const r = fakeRenderer(() => new Promise(() => {}));
    const ac = new AbortController();
    const p = warmUpScene(r, scene, camera, { signal: ac.signal, createTarget: fakeTarget });
    ac.abort();
    await expect(p).resolves.toMatchObject({ reason: 'aborted' });

    const compile = vi.fn();
    const r2 = fakeRenderer(compile);
    const out = await warmUpScene(r2, scene, camera, { signal: ac.signal, createTarget: fakeTarget });
    expect(out.reason).toBe('aborted');
    expect(compile).not.toHaveBeenCalled();
    expect(r2.calls).toHaveLength(0);
  });

  it('reports a missing KHR_parallel_shader_compile', async () => {
    const r = fakeRenderer(() => Promise.resolve(), { parallel: false });
    const out = await warmUpScene(r, scene, camera, { createTarget: fakeTarget });
    expect(out.parallelCompile).toBe(false);
    expect(out.reason).toBe('compiled');
  });

  it("applies three's removed-PCFSoft substitution before compiling (program keys match the real frames)", async () => {
    const shadowMap = { type: REMOVED_PCF_SOFT_SHADOW_MAP };
    let typeDuringCompile: number | null = null;
    const r = fakeRenderer(() => {
      typeDuringCompile = shadowMap.type;
      return Promise.resolve();
    });
    r.shadowMap = shadowMap;
    await warmUpScene(r, scene, camera, { createTarget: fakeTarget });
    expect(typeDuringCompile).toBe(THREE.PCFShadowMap);
    expect(shadowMap.type).toBe(THREE.PCFShadowMap);
  });

  it('normalizeRemovedShadowType leaves every other type alone', () => {
    expect(REMOVED_PCF_SOFT_SHADOW_MAP).toBe((THREE as unknown as Record<string, unknown>)['PCFSoftShadowMap']);
    for (const type of [THREE.BasicShadowMap, THREE.PCFShadowMap, THREE.VSMShadowMap]) {
      const sm = { type: type as THREE.ShadowMapType };
      expect(normalizeRemovedShadowType({ shadowMap: sm })).toBe(false);
      expect(sm.type).toBe(type);
    }
    const soft = { type: REMOVED_PCF_SOFT_SHADOW_MAP };
    expect(normalizeRemovedShadowType({ shadowMap: soft })).toBe(true);
    expect(soft.type).toBe(THREE.PCFShadowMap);
    expect(normalizeRemovedShadowType({})).toBe(false);
  });

  it('default target is a 1x1 non-XR HalfFloat render target (same program variant as the composer/reflector)', () => {
    const t = createWarmupTarget();
    expect(t.width).toBe(1);
    expect(t.height).toBe(1);
    expect(t.texture.type).toBe(THREE.HalfFloatType);
    expect((t as unknown as { isXRRenderTarget?: boolean }).isXRRenderTarget).not.toBe(true);
    t.dispose();
  });
});
