/**
 * Shadow freeze: signature and re-arm logic (Change 7).
 *
 * **Validates: Requirements 2.7, 2.12, 3.6**
 *
 * Node-only (no WebGL context): real three scene graphs, no mocks.
 * - same inputs -> no re-arm
 * - any change to a depth-map input (light transform/params, spot target,
 *   light/caster visibility or set, caster transform/material, shadow map
 *   type/enabled, layers) -> re-arm exactly once, then quiet again
 * - intensity / color / decay / penumbra and non-caster motion -> no re-arm
 * - steady-state frames reuse the same buffers (no per-frame allocation)
 */
import * as fc from 'fast-check';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  ShadowInputTracker,
  ShadowRefreshController,
  SignatureBuffer,
  registerShadowRefreshController,
  requestShadowRefresh,
} from './shadowSignature';

const RUNS = 200;

// ---------------------------------------------------------------------------
// Fixture: a miniature of the bay (same light kinds and shadow settings)
// ---------------------------------------------------------------------------

interface Fixture {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  shadowMap: { enabled: boolean; type: THREE.ShadowMapType };
  key: THREE.PointLight;
  spot: THREE.SpotLight;
  strip: THREE.PointLight;
  stripGroup: THREE.Group;
  rim: THREE.PointLight; // no castShadow
  rig: THREE.Group;
  carPanel: THREE.Mesh; // castShadow false (like the AMG ONE)
  floor: THREE.Mesh; // receiveShadow only
}

function makeFixture(): Fixture {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 393 / 851, 0.1, 100);

  const key = new THREE.PointLight('#cfe0f2', 1, 18, 1.6);
  key.position.set(0.5, 4.2, 1.2);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0004;

  const spot = new THREE.SpotLight('#c3d2e4', 1, 12, Math.PI / 3.8, 1, 2);
  spot.position.set(-0.8, 1.6, 4.2);
  spot.castShadow = true;
  spot.shadow.mapSize.set(1024, 1024);
  spot.shadow.bias = -0.0001;

  const stripGroup = new THREE.Group();
  stripGroup.position.set(0, 8.98, 0);
  const strip = new THREE.PointLight('#dde9ff', 0, 22, 1.4);
  strip.position.set(0, -0.3, 0);
  strip.castShadow = true;
  strip.shadow.mapSize.set(1024, 1024);
  strip.shadow.bias = -0.0005;
  stripGroup.add(strip);

  const rim = new THREE.PointLight('#798ba0', 1, 14, 1.8);
  rim.position.set(-2.8, 1.8, -3.5);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(26, 34), new THREE.MeshStandardMaterial());
  floor.receiveShadow = true;

  const rig = new THREE.Group();
  const carPanel = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.1 }),
  );
  rig.add(carPanel);

  scene.add(key, spot, stripGroup, rim, floor, rig);
  return { scene, camera, shadowMap: { enabled: true, type: THREE.PCFShadowMap }, key, spot, strip, stripGroup, rim, rig, carPanel, floor };
}

function newCaster(): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial());
  m.castShadow = true;
  return m;
}

/** Fresh fixture + tracker, already past its first (always-changed) frame. */
function warm() {
  const f = makeFixture();
  const t = new ShadowInputTracker();
  expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(true);
  expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(false);
  return { f, t };
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

type Mutation = { name: string; apply: (f: Fixture, d: number) => void };

/** Each changes something WebGLShadowMap reads when rendering depth maps. */
const SHADOW_MUTATIONS: Mutation[] = [
  { name: 'key light position', apply: (f, d) => f.key.position.x += d },
  { name: 'spot light position', apply: (f, d) => f.spot.position.z += d },
  { name: 'strip parent group moves', apply: (f, d) => f.stripGroup.position.y += d },
  { name: 'spot light rotation (conservative)', apply: (f, d) => f.spot.rotation.y += d },
  { name: 'spot target in scene moves', apply: (f, d) => { f.scene.add(f.spot.target); f.spot.target.position.x += d; } },
  { name: 'spot angle', apply: (f, d) => f.spot.angle += d * 0.01 },
  { name: 'key distance', apply: (f, d) => f.key.distance += d },
  { name: 'spot distance', apply: (f, d) => f.spot.distance += d },
  { name: 'key mapSize', apply: (f) => f.key.shadow.mapSize.set(1024, 1024) },
  { name: 'spot shadow bias', apply: (f, d) => f.spot.shadow.bias += d * 1e-4 },
  { name: 'strip shadow normalBias', apply: (f, d) => f.strip.shadow.normalBias += d * 1e-3 },
  { name: 'key shadow radius', apply: (f, d) => f.key.shadow.radius += d },
  { name: 'spot shadow focus', apply: (f, d) => f.spot.shadow.focus = Math.max(0.01, f.spot.shadow.focus - d * 0.01) },
  { name: 'key shadow camera near', apply: (f, d) => f.key.shadow.camera.near += d * 0.01 },
  { name: 'key light hidden', apply: (f) => f.key.visible = false },
  { name: 'strip parent hidden', apply: (f) => f.stripGroup.visible = false },
  { name: 'spot castShadow off', apply: (f) => f.spot.castShadow = false },
  { name: 'rim castShadow on', apply: (f) => f.rim.castShadow = true },
  { name: 'key light removed', apply: (f) => f.scene.remove(f.key) },
  { name: 'key light layers', apply: (f) => f.key.layers.set(2) },
  { name: 'car panel starts casting', apply: (f) => f.carPanel.castShadow = true },
  { name: 'caster added', apply: (f) => f.rig.add(newCaster()) },
  { name: 'shadow map type', apply: (f) => f.shadowMap.type = THREE.VSMShadowMap },
  { name: 'shadow map disabled', apply: (f) => f.shadowMap.enabled = false },
  { name: 'camera layers', apply: (f) => f.camera.layers.enable(3) },
  { name: 'node added (asset resolved)', apply: (f) => f.scene.add(new THREE.Group()) },
];

/** Each changes something that does NOT enter the depth maps. */
const NEUTRAL_MUTATIONS: Mutation[] = [
  { name: 'key intensity', apply: (f, d) => f.key.intensity += d },
  { name: 'spot intensity', apply: (f, d) => f.spot.intensity += d },
  { name: 'strip intensity', apply: (f, d) => f.strip.intensity += d },
  { name: 'key color', apply: (f, d) => f.key.color.setHSL((d % 1 + 1) % 1, 0.5, 0.5) },
  { name: 'key decay', apply: (f, d) => f.key.decay += d },
  { name: 'spot penumbra', apply: (f, d) => f.spot.penumbra = Math.abs(d) % 1 },
  { name: 'car rig moves (no casters)', apply: (f, d) => { f.rig.position.x += d; f.rig.rotation.y += d; } },
  { name: 'car panel material changes (not a caster)', apply: (f, d) => { const m = f.carPanel.material as THREE.MeshStandardMaterial; m.opacity = Math.abs(d) % 1; m.needsUpdate = true; } },
  { name: 'non-casting light moves', apply: (f, d) => f.rim.position.y += d },
  { name: 'viewer camera moves', apply: (f, d) => { f.camera.position.set(d, 1, 5); f.camera.lookAt(0, 0, 0); } },
  { name: 'floor material changes', apply: (f, d) => (f.floor.material as THREE.MeshStandardMaterial).roughness = Math.abs(d) % 1 },
];

const delta = fc.double({ min: 0.001, max: 5, noNaN: true }).chain((v) => fc.constantFrom(v, -v));

// ---------------------------------------------------------------------------
// SignatureBuffer
// ---------------------------------------------------------------------------

describe('SignatureBuffer', () => {
  const frame = (b: SignatureBuffer, vals: readonly number[]) => {
    b.begin();
    for (const v of vals) b.push(v);
    return b.end();
  };

  it('reports a change on the first frame, then only when values differ', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ noNaN: false }), { minLength: 0, maxLength: 64 }),
        fc.nat(),
        fc.double({ noNaN: true }),
        (vals, idx, repl) => {
          const b = new SignatureBuffer(4);
          expect(frame(b, vals)).toBe(true);
          expect(frame(b, vals)).toBe(false); // same inputs (NaN == NaN) -> quiet
          expect(frame(b, vals)).toBe(false);
          if (vals.length > 0) {
            const i = idx % vals.length;
            const next = [...vals];
            next[i] = repl;
            const differs = !Object.is(vals[i], repl) && !(vals[i] === 0 && repl === 0);
            expect(frame(b, next)).toBe(differs);
            expect(frame(b, next)).toBe(false);
          }
          // length change alone is a change
          expect(frame(b, [...vals, 1])).toBe(true);
          expect(frame(b, vals)).toBe(true);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('markChanged forces a change for the current frame only', () => {
    const b = new SignatureBuffer();
    frame(b, [1, 2, 3]);
    b.begin();
    [1, 2, 3].forEach((v) => b.push(v));
    b.markChanged();
    expect(b.end()).toBe(true);
    expect(frame(b, [1, 2, 3])).toBe(false);
  });

  it('reuses its storage once capacity is reached (no per-frame allocation)', () => {
    const b = new SignatureBuffer(8);
    const vals = Array.from({ length: 100 }, (_, i) => i * 0.5);
    frame(b, vals); // grows once
    const storage = b.storage;
    for (let n = 0; n < 1000; n++) {
      b.begin();
      for (const v of vals) b.push(v + (n % 3));
      b.end();
    }
    expect(b.storage).toBe(storage);
  });
});

// ---------------------------------------------------------------------------
// ShadowInputTracker
// ---------------------------------------------------------------------------

describe('ShadowInputTracker', () => {
  it('sees the bay fixture: 3 shadow lights, 0 casters', () => {
    const { f, t } = warm();
    expect(t.stats.shadowLights).toBe(3);
    expect(t.stats.casters).toBe(0);
    // many identical frames -> never re-arms
    for (let i = 0; i < 100; i++) expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(false);
  });

  it('re-arms exactly once for any change to a shadow-map input', () => {
    fc.assert(
      fc.property(fc.constantFrom(...SHADOW_MUTATIONS), delta, (m, d) => {
        const { f, t } = warm();
        m.apply(f, d);
        expect(t.update(f.scene, f.shadowMap, f.camera), m.name).toBe(true);
        expect(t.update(f.scene, f.shadowMap, f.camera), `${m.name} (settled)`).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });

  it('does not re-arm for intensity/color/decay/penumbra or non-caster motion', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom(...NEUTRAL_MUTATIONS), delta), { minLength: 1, maxLength: 20 }), (steps) => {
        const { f, t } = warm();
        for (const [m, d] of steps) {
          m.apply(f, d);
          expect(t.update(f.scene, f.shadowMap, f.camera), m.name).toBe(false);
        }
      }),
      { numRuns: RUNS },
    );
  });

  it('tracks caster transforms and materials once casters exist', () => {
    const { f, t } = warm();
    const c = newCaster();
    f.rig.add(c);
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(true);
    expect(t.stats.casters).toBe(1);
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(false);

    f.rig.position.x += 0.25; // ancestor move, matrixWorld not yet updated by a render
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(true);
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(false);

    (c.material as THREE.Material).needsUpdate = true;
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(true);
    (c.material as THREE.Material).alphaTest = 0.5;
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(true);

    c.geometry.attributes.position!.needsUpdate = true;
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(true);

    c.visible = false;
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(true);
    expect(t.stats.casters).toBe(0);
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(false);
  });

  it('ignores an un-parented spot target moved without a world update (three ignores it too)', () => {
    const { f, t } = warm();
    f.spot.target.position.set(3, 0, 0); // not in scene: three never updates its matrixWorld
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(false);
    f.spot.target.updateMatrixWorld();
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(true);
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(false);

    // Once the target is in the scene, moving it re-arms without any manual world update.
    f.scene.add(f.spot.target);
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(true);
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(false);
    f.spot.target.position.x += 1;
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(true);
    expect(t.update(f.scene, f.shadowMap, f.camera)).toBe(false);
  });

  it('reuses its buffers across steady-state frames (no per-frame allocation)', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom(...NEUTRAL_MUTATIONS), delta), { minLength: 1, maxLength: 30 }), (steps) => {
        const { f, t } = warm();
        const storage = t.signature.storage;
        const stack = t.traversalStack;
        const len = t.signature.length;
        for (const [m, d] of steps) {
          m.apply(f, d);
          t.update(f.scene, f.shadowMap, f.camera);
          expect(t.signature.storage).toBe(storage);
          expect(t.traversalStack).toBe(stack);
          expect(t.signature.length).toBe(len);
        }
      }),
      { numRuns: RUNS },
    );
  });
});

// ---------------------------------------------------------------------------
// ShadowRefreshController
// ---------------------------------------------------------------------------

describe('ShadowRefreshController', () => {
  type Cmd = { kind: 'request' } | { kind: 'frame'; changed: boolean };
  const cmd: fc.Arbitrary<Cmd> = fc.oneof(
    fc.constant<Cmd>({ kind: 'request' }),
    fc.boolean().map<Cmd>((changed) => ({ kind: 'frame', changed })),
  );

  it('arms on the first frame, on any frame after a request, and on signature changes only', () => {
    fc.assert(
      fc.property(fc.array(cmd, { maxLength: 60 }), (cmds) => {
        const c = new ShadowRefreshController();
        let pending = true; // oracle
        let arms = 0;
        for (const k of cmds) {
          if (k.kind === 'request') {
            c.request();
            pending = true;
          } else {
            const expected = pending || k.changed;
            expect(c.consume(k.changed)).toBe(expected);
            if (expected) arms++;
            pending = false;
          }
        }
        expect(c.refreshes).toBe(arms);
      }),
      { numRuns: RUNS },
    );
  });

  it('requestShadowRefresh reaches registered controllers only', () => {
    const a = new ShadowRefreshController();
    const b = new ShadowRefreshController();
    a.consume(false);
    b.consume(false);
    const unA = registerShadowRefreshController(a);
    const unB = registerShadowRefreshController(b);
    unB();
    requestShadowRefresh();
    expect(a.consume(false)).toBe(true);
    expect(b.consume(false)).toBe(false);
    expect(a.consume(false)).toBe(false);
    unA();
  });
});
