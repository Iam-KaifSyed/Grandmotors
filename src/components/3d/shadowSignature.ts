/**
 * Shadow-map freeze: pure logic (no React, no WebGL).
 *
 * With `renderer.shadowMap.autoUpdate = false`, three.js renders shadow maps
 * only when `renderer.shadowMap.needsUpdate` is true, and clears that flag
 * after the next effective shadow pass (WebGLShadowMap.render). The maps
 * depend only on the shadow-casting lights' depth-map inputs and on the set of
 * visible shadow casters, so they can be kept as long as none of those change.
 *
 * `ShadowInputTracker` computes a numeric signature of every input three's
 * WebGLShadowMap reads, once per frame, into a reusable buffer (no per-frame
 * allocation), and reports whether it differs from the previous frame.
 * `ShadowRefreshController` folds that with explicit refresh requests
 * (mount, context restore, resize/DPR, `requestShadowRefresh()`).
 *
 * Intensity and color are deliberately NOT part of the signature: they are
 * applied when receivers are shaded, not when depth maps are rendered.
 */
import type * as THREE from 'three';

const EMPTY_SENTINEL = -1;

/** Version of a plain or interleaved attribute (interleaved ones version their shared buffer). */
function attributeVersion(a: unknown): number {
  if (!a) return EMPTY_SENTINEL;
  const attr = a as { version?: number; data?: { version?: number } };
  return attr.version ?? attr.data?.version ?? EMPTY_SENTINEL;
}

/**
 * Append-only numeric signature that compares against the previous frame's
 * values in place. `begin()` / `push()`* / `end()` per frame. The backing
 * Float64Array is reused and only grows (doubling) when a frame needs more
 * slots than any frame before it, so steady-state frames allocate nothing.
 */
export class SignatureBuffer {
  private buf: Float64Array;
  private len = 0;
  private prevLen = -1; // -1: nothing recorded yet, so the first end() reports a change
  private changed = false;

  constructor(initialCapacity = 256) {
    this.buf = new Float64Array(Math.max(1, initialCapacity));
  }

  begin(): void {
    this.len = 0;
    this.changed = false;
  }

  push(v: number): void {
    const i = this.len++;
    if (i >= this.buf.length) this.grow(i + 1);
    const old = this.buf[i]!;
    // NaN is treated as equal to NaN so a NaN input does not re-arm every frame.
    if (old !== v && !(old !== old && v !== v)) {
      this.changed = true;
      this.buf[i] = v;
    }
  }

  pushBool(v: boolean): void {
    this.push(v ? 1 : 0);
  }

  pushArray(a: ArrayLike<number>): void {
    for (let i = 0; i < a.length; i++) this.push(a[i]!);
  }

  /** Force the current frame to report a change (e.g. skinned casters). */
  markChanged(): void {
    this.changed = true;
  }

  /** Returns true when this frame's values differ from the previous frame's. */
  end(): boolean {
    const c = this.changed || this.len !== this.prevLen;
    this.prevLen = this.len;
    return c;
  }

  get length(): number {
    return this.len;
  }

  /** Backing store, exposed for allocation tests. */
  get storage(): Float64Array {
    return this.buf;
  }

  private grow(min: number): void {
    const next = new Float64Array(Math.max(min, this.buf.length * 2));
    next.set(this.buf);
    this.buf = next;
  }
}

/** Minimal shape of a shadow-capable light, as read by WebGLShadowMap. */
interface ShadowLightLike {
  id: number;
  isPointLight?: boolean;
  isSpotLight?: boolean;
  isDirectionalLight?: boolean;
  layers: THREE.Layers;
  matrixWorld: THREE.Matrix4;
  distance?: number;
  angle?: number;
  target?: THREE.Object3D;
  shadow?: {
    mapSize: THREE.Vector2;
    bias: number;
    normalBias: number;
    radius: number;
    blurSamples: number;
    focus?: number;
    aspect?: number;
    camera: {
      near: number;
      far: number;
      zoom?: number;
      left?: number;
      right?: number;
      top?: number;
      bottom?: number;
      isOrthographicCamera?: boolean;
    };
  };
  updateWorldMatrix(updateParents: boolean, updateChildren: boolean): void;
}

/** Minimal shape of a renderable that may cast shadows. */
interface CasterLike {
  id: number;
  layers: THREE.Layers;
  matrixWorld: THREE.Matrix4;
  frustumCulled: boolean;
  geometry?: THREE.BufferGeometry;
  material?: THREE.Material | THREE.Material[];
  isInstancedMesh?: boolean;
  isSkinnedMesh?: boolean;
  isBatchedMesh?: boolean;
  count?: number;
  instanceMatrix?: { version: number };
  morphTargetInfluences?: number[];
  updateWorldMatrix(updateParents: boolean, updateChildren: boolean): void;
}

export interface ShadowMapLike {
  enabled: boolean;
  type: number;
}

export interface SignatureStats {
  nodes: number;
  shadowLights: number;
  casters: number;
}

/**
 * Per-frame shadow-input signature over a scene graph.
 *
 * Traversal mirrors what WebGLRenderer/WebGLShadowMap use: invisible subtrees
 * are skipped (neither lights nor casters under them take part), lights count
 * only with `castShadow`, renderables (Mesh / Line / Points) only with
 * `castShadow`. Layer masks are recorded rather than filtered, which is
 * conservative (any layer change re-arms).
 *
 * World matrices of lights and casters are brought up to date with
 * `updateWorldMatrix(true, false)` first. This computes exactly what the next
 * `renderer.render()` computes in `scene.updateMatrixWorld()`, so it cannot
 * change output; it only lets the check see transforms set earlier in the same
 * frame. A spot/directional `target` that is not in the scene is read as is,
 * because three never updates it either.
 */
export class ShadowInputTracker {
  readonly signature: SignatureBuffer;
  private stack: THREE.Object3D[] = [];
  private stackLen = 0;
  readonly stats: SignatureStats = { nodes: 0, shadowLights: 0, casters: 0 };

  constructor(initialCapacity = 256) {
    this.signature = new SignatureBuffer(initialCapacity);
  }

  /** Stack used for traversal, exposed for allocation tests. */
  get traversalStack(): readonly THREE.Object3D[] {
    return this.stack;
  }

  /**
   * Record this frame's signature. Returns true when any shadow-map input
   * differs from the previous call (always true on the first call).
   */
  update(root: THREE.Object3D, shadowMap: ShadowMapLike, camera: THREE.Camera): boolean {
    const s = this.signature;
    s.begin();
    s.pushBool(shadowMap.enabled);
    s.push(shadowMap.type);
    s.push(camera.layers.mask);

    let nodes = 0;
    let lights = 0;
    let casters = 0;

    this.stackLen = 0;
    this.pushNode(root);
    while (this.stackLen > 0) {
      const o = this.stack[--this.stackLen]!;
      this.stack[this.stackLen] = undefined as unknown as THREE.Object3D; // drop the reference, keep the slot
      if (!o.visible) continue;
      nodes++;

      const anyO = o as unknown as {
        isLight?: boolean;
        isMesh?: boolean;
        isLine?: boolean;
        isPoints?: boolean;
        castShadow: boolean;
      };
      if (anyO.castShadow) {
        if (anyO.isLight) {
          lights++;
          this.pushLight(o as unknown as ShadowLightLike);
        } else if (anyO.isMesh || anyO.isLine || anyO.isPoints) {
          casters++;
          this.pushCaster(o as unknown as CasterLike);
        }
      }

      // Push children in reverse so they are visited in scene order.
      const ch = o.children;
      for (let i = ch.length - 1; i >= 0; i--) this.pushNode(ch[i]!);
    }

    // Structure markers: any visible node added/removed (e.g. Suspense content
    // resolving) re-arms conservatively, as do changes in the light/caster sets.
    s.push(nodes);
    s.push(lights);
    s.push(casters);

    this.stats.nodes = nodes;
    this.stats.shadowLights = lights;
    this.stats.casters = casters;
    return s.end();
  }

  private pushNode(o: THREE.Object3D): void {
    if (this.stackLen < this.stack.length) this.stack[this.stackLen] = o;
    else this.stack.push(o);
    this.stackLen++;
  }

  private pushLight(l: ShadowLightLike): void {
    const s = this.signature;
    s.push(l.id);
    s.push(l.isPointLight ? 1 : l.isSpotLight ? 2 : l.isDirectionalLight ? 3 : 4);
    s.push(l.layers.mask);
    l.updateWorldMatrix(true, false);
    s.pushArray(l.matrixWorld.elements);

    const distance = l.distance ?? 0;
    s.push(distance);
    s.push(l.angle ?? EMPTY_SENTINEL);

    const t = l.target;
    if (t) {
      if (t.parent) t.updateWorldMatrix(true, false);
      s.pushArray(t.matrixWorld.elements);
    } else {
      s.push(EMPTY_SENTINEL);
    }

    const sh = l.shadow;
    if (!sh) {
      s.push(EMPTY_SENTINEL);
      return;
    }
    s.push(sh.mapSize.x);
    s.push(sh.mapSize.y);
    s.push(sh.bias);
    s.push(sh.normalBias);
    s.push(sh.radius);
    s.push(sh.blurSamples);
    s.push(sh.focus ?? EMPTY_SENTINEL);
    s.push(sh.aspect ?? EMPTY_SENTINEL);
    const cam = sh.camera;
    s.push(cam.near);
    // Effective far as used by WebGLShadowMap / SpotLightShadow: light.distance
    // wins when non-zero. Using the effective value (not camera.far, which three
    // overwrites during the pass) keeps the signature stable after a refresh.
    s.push(distance || cam.far);
    s.push(cam.zoom ?? 1);
    if (cam.isOrthographicCamera) {
      s.push(cam.left ?? 0);
      s.push(cam.right ?? 0);
      s.push(cam.top ?? 0);
      s.push(cam.bottom ?? 0);
    }
  }

  private pushCaster(o: CasterLike): void {
    const s = this.signature;
    s.push(o.id);
    s.push(o.layers.mask);
    s.pushBool(o.frustumCulled);
    o.updateWorldMatrix(true, false);
    s.pushArray(o.matrixWorld.elements);

    const g = o.geometry;
    if (g) {
      s.push(g.id);
      s.push(attributeVersion(g.attributes.position));
      s.push(g.index ? g.index.version : EMPTY_SENTINEL);
      s.push(g.drawRange.start);
      s.push(g.drawRange.count);
      s.push(g.groups.length);
    } else {
      s.push(EMPTY_SENTINEL);
    }

    const m = o.material;
    if (Array.isArray(m)) {
      s.push(m.length);
      for (let i = 0; i < m.length; i++) this.pushMaterial(m[i]!);
    } else if (m) {
      s.push(1);
      this.pushMaterial(m);
    } else {
      s.push(0);
    }

    if (o.isInstancedMesh) {
      s.push(o.count ?? 0);
      s.push(o.instanceMatrix ? o.instanceMatrix.version : EMPTY_SENTINEL);
    }
    const mti = o.morphTargetInfluences;
    if (mti && mti.length > 0) s.pushArray(mti);
    // Bone/batch state is not cheaply observable; refresh every frame while
    // such a caster is visible (correct, not optimized).
    if (o.isSkinnedMesh || o.isBatchedMesh) s.markChanged();
  }

  private pushMaterial(m: THREE.Material): void {
    const s = this.signature;
    // Material#id exists at runtime (defineProperty in the constructor) but is untyped in @types/three.
    s.push((m as unknown as { id: number }).id);
    s.push(m.version);
    s.pushBool(m.visible);
    s.push(m.side);
    s.push(m.shadowSide ?? EMPTY_SENTINEL);
    s.push(m.alphaTest);
  }
}

/**
 * Folds explicit refresh requests with the per-frame signature result.
 * Starts pending so the first frame after mount always refreshes.
 */
export class ShadowRefreshController {
  private pending = true;
  /** Number of frames on which a refresh was armed (diagnostics). */
  refreshes = 0;

  request(): void {
    this.pending = true;
  }

  get isPending(): boolean {
    return this.pending;
  }

  /** Returns true when `shadowMap.needsUpdate` must be set this frame. */
  consume(signatureChanged: boolean): boolean {
    const arm = this.pending || signatureChanged;
    this.pending = false;
    if (arm) this.refreshes++;
    return arm;
  }
}

const activeControllers = new Set<ShadowRefreshController>();

/** Register a controller so `requestShadowRefresh()` reaches it. Returns the unregister function. */
export function registerShadowRefreshController(c: ShadowRefreshController): () => void {
  activeControllers.add(c);
  return () => {
    activeControllers.delete(c);
  };
}

/**
 * Ask every mounted shadow freeze to re-render its shadow maps on the next
 * frame. For future code that changes shadow inputs in a way the per-frame
 * signature cannot see (e.g. editing geometry attributes in place without
 * bumping their version).
 */
export function requestShadowRefresh(): void {
  activeControllers.forEach((c) => c.request());
}
