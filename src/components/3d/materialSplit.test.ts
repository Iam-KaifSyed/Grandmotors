/**
 * Property 3: Bug Condition - Side-split preserves material state and draw order
 *
 * **Validates: Requirements 2.1, 3.1**
 *
 * Node-only (no WebGL context). Draw order is checked with three's real
 * `WebGLRenderList` (push + stable sort) and a replica of the parts of
 * `WebGLRenderer.projectObject` / `renderObject` / `renderBufferDirect` that
 * decide which items are drawn, with which side and over which index range.
 */
import * as fc from 'fast-check';
import * as THREE from 'three';
import type { RenderItem } from 'three/src/renderers/webgl/WebGLRenderLists.js';
import { WebGLRenderList } from 'three/src/renderers/webgl/WebGLRenderLists.js';
import { describe, expect, it } from 'vitest';
import {
  applySideSplit,
  createGroupedView,
  createSideSplitPair,
  disposeSideSplit,
  isSplittableMaterial,
  tuneTransparent,
} from './materialSplit';

const RUNS = 200;

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const TEXTURE_SLOTS = [
  'map',
  'emissiveMap',
  'roughnessMap',
  'metalnessMap',
  'normalMap',
  'alphaMap',
  'aoMap',
] as const;
type TextureSlot = (typeof TEXTURE_SLOTS)[number];

const unit = fc.double({ min: 0, max: 1, noNaN: true });

const userDataArb = fc.dictionary(
  fc.string({ minLength: 1, maxLength: 8 }).filter((k) => k !== '__proto__'),
  fc.oneof(fc.integer(), fc.boolean(), fc.string({ maxLength: 8 })),
  { maxKeys: 4 },
);

const materialSpecArb = fc.record({
  kind: fc.constantFrom('standard' as const, 'physical' as const),
  color: fc.integer({ min: 0, max: 0xffffff }),
  emissive: fc.integer({ min: 0, max: 0xffffff }),
  opacity: unit,
  roughness: unit,
  metalness: unit,
  emissiveIntensity: fc.double({ min: 0, max: 10, noNaN: true }),
  alphaTest: unit,
  blending: fc.constantFrom(
    THREE.NormalBlending,
    THREE.AdditiveBlending,
    THREE.SubtractiveBlending,
    THREE.MultiplyBlending,
  ),
  name: fc.string({ maxLength: 16 }),
  userData: userDataArb,
  textures: fc.subarray([...TEXTURE_SLOTS]),
  initialSide: fc.constantFrom(THREE.FrontSide, THREE.BackSide, THREE.DoubleSide),
  clearcoat: unit,
  ior: fc.double({ min: 1, max: 2.333, noNaN: true }),
  sheen: unit,
});
type MaterialSpec = typeof materialSpecArb extends fc.Arbitrary<infer T> ? T : never;

function buildMaterial(spec: MaterialSpec): THREE.MeshStandardMaterial {
  const params: THREE.MeshStandardMaterialParameters = {
    color: spec.color,
    emissive: spec.emissive,
    opacity: spec.opacity,
    roughness: spec.roughness,
    metalness: spec.metalness,
    emissiveIntensity: spec.emissiveIntensity,
    alphaTest: spec.alphaTest,
    blending: spec.blending,
    name: spec.name,
    side: spec.initialSide,
    transparent: true,
  };
  const m =
    spec.kind === 'physical'
      ? new THREE.MeshPhysicalMaterial({ ...params, clearcoat: spec.clearcoat, ior: spec.ior, sheen: spec.sheen })
      : new THREE.MeshStandardMaterial(params);
  m.userData = { ...spec.userData };
  for (const slot of spec.textures) {
    (m as unknown as Record<TextureSlot, THREE.Texture>)[slot] = new THREE.Texture();
  }
  return m;
}

/** Small deterministic PRNG so geometry contents derive from one seed. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const geometrySpecArb = fc.record({
  vertexCount: fc.integer({ min: 3, max: 48 }),
  indexed: fc.boolean(),
  triangles: fc.integer({ min: 1, max: 32 }),
  withNormal: fc.boolean(),
  withUv: fc.boolean(),
  withMorph: fc.boolean(),
  morphRelative: fc.boolean(),
  computeBounds: fc.boolean(),
  drawStart: fc.integer({ min: 0, max: 6 }),
  drawCount: fc.option(fc.integer({ min: 0, max: 96 }), { nil: undefined }),
  name: fc.string({ maxLength: 8 }),
  seed: fc.integer(),
});
type GeometrySpec = typeof geometrySpecArb extends fc.Arbitrary<infer T> ? T : never;

function buildGeometry(spec: GeometrySpec): THREE.BufferGeometry {
  const rnd = lcg(spec.seed);
  const g = new THREE.BufferGeometry();
  g.name = spec.name;
  g.userData = { seed: spec.seed };
  const pos = new Float32Array(spec.vertexCount * 3).map(() => rnd() * 4 - 2);
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (spec.withNormal) {
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(spec.vertexCount * 3).map(() => rnd()), 3));
  }
  if (spec.withUv) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(spec.vertexCount * 2).map(() => rnd()), 2));
  }
  if (spec.indexed) {
    const idx = new Uint16Array(spec.triangles * 3).map(() => Math.floor(rnd() * spec.vertexCount));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  if (spec.withMorph) {
    g.morphAttributes.position = [
      new THREE.BufferAttribute(new Float32Array(spec.vertexCount * 3).map(() => rnd()), 3),
    ];
    g.morphTargetsRelative = spec.morphRelative;
  }
  g.setDrawRange(spec.drawStart, spec.drawCount ?? Infinity);
  if (spec.computeBounds) {
    g.computeBoundingBox();
    g.computeBoundingSphere();
  }
  return g;
}

const IGNORED_KEYS = new Set(['uuid', 'side', 'version']);

function jsonWithout(m: THREE.Material): Record<string, unknown> {
  const json = m.toJSON() as unknown as Record<string, unknown>;
  delete json.uuid;
  delete json.side;
  return json;
}

/** Every own property except side/uuid/version equal; textures by identity. */
function expectSameState(clone: THREE.Material, source: THREE.Material): void {
  const src = source as unknown as Record<string, unknown>;
  const cln = clone as unknown as Record<string, unknown>;
  expect(Object.keys(cln).sort()).toEqual(Object.keys(src).sort());
  for (const key of Object.keys(src)) {
    if (IGNORED_KEYS.has(key)) continue;
    const value = src[key];
    if (value instanceof THREE.Texture) {
      expect(cln[key], key).toBe(value);
    } else {
      expect(cln[key], key).toEqual(value);
    }
  }
}

// ---------------------------------------------------------------------------
// createSideSplitPair
// ---------------------------------------------------------------------------

describe('createSideSplitPair (Property 3)', () => {
  it('returns [BackSide, FrontSide] clones of the same class with identical state', () => {
    fc.assert(
      fc.property(materialSpecArb, (spec) => {
        const source = buildMaterial(spec);
        tuneTransparent(source);
        expect(source.side).toBe(THREE.DoubleSide);
        expect(source.depthWrite).toBe(false);
        expect(source.depthTest).toBe(true);
        expect(isSplittableMaterial(source)).toBe(true);

        const sourceJson = jsonWithout(source);
        const [back, front] = createSideSplitPair(source);

        for (const clone of [back, front]) {
          expect(clone).not.toBe(source);
          expect(Object.getPrototypeOf(clone)).toBe(Object.getPrototypeOf(source));
          expect(clone.constructor).toBe(source.constructor);
          expect(clone.uuid).not.toBe(source.uuid);
          expect(jsonWithout(clone)).toEqual(sourceJson);
          expectSameState(clone, source);
          for (const slot of TEXTURE_SLOTS) {
            const tex = (source as unknown as Record<string, THREE.Texture | null>)[slot];
            expect((clone as unknown as Record<string, THREE.Texture | null>)[slot]).toBe(tex);
          }
          // A fixed side never takes three's two-pass branch.
          expect(isSplittableMaterial(clone)).toBe(false);
        }
        expect(back).not.toBe(front);
        expect(back.side).toBe(THREE.BackSide);
        expect(front.side).toBe(THREE.FrontSide);
        // Source left as tuned.
        expect(source.side).toBe(THREE.DoubleSide);
        expect(jsonWithout(source)).toEqual(sourceJson);
      }),
      { numRuns: RUNS },
    );
  });

  it('tuneTransparent leaves opaque materials untouched', () => {
    const m = new THREE.MeshStandardMaterial({ side: THREE.FrontSide });
    const before = m.toJSON();
    tuneTransparent(m);
    expect(m.toJSON()).toEqual(before);
    expect(m.side).toBe(THREE.FrontSide);
    expect(m.depthWrite).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// createGroupedView
// ---------------------------------------------------------------------------

describe('createGroupedView (Property 3)', () => {
  it('shares buffers by reference and owns exactly two full-range groups', () => {
    fc.assert(
      fc.property(geometrySpecArb, (spec) => {
        const source = buildGeometry(spec);
        const sourceGroups = JSON.parse(JSON.stringify(source.groups));
        const sourceAttrNames = Object.keys(source.attributes);
        const view = createGroupedView(source);

        expect(view).not.toBe(source);
        expect(view.index).toBe(source.index);
        expect(Object.keys(view.attributes)).toEqual(sourceAttrNames);
        for (const name of sourceAttrNames) {
          expect(view.attributes[name]).toBe(source.attributes[name]);
        }
        expect(Object.keys(view.morphAttributes)).toEqual(Object.keys(source.morphAttributes));
        const viewMorph = view.morphAttributes as Record<string, unknown>;
        const sourceMorph = source.morphAttributes as Record<string, unknown>;
        for (const name of Object.keys(sourceMorph)) {
          expect(viewMorph[name]).toBe(sourceMorph[name]);
        }
        expect(view.morphTargetsRelative).toBe(source.morphTargetsRelative);

        const n = source.index ? source.index.count : source.attributes.position.count;
        expect(view.groups).toEqual([
          { start: 0, count: n, materialIndex: 0 },
          { start: 0, count: n, materialIndex: 1 },
        ]);

        expect(view.drawRange).toEqual(source.drawRange);
        expect(view.name).toBe(source.name);
        expect(view.userData).toBe(source.userData);
        expect(view.boundingBox).toEqual(source.boundingBox);
        expect(view.boundingSphere).toEqual(source.boundingSphere);
        if (source.boundingBox) expect(view.boundingBox).not.toBe(source.boundingBox);
        if (source.boundingSphere) expect(view.boundingSphere).not.toBe(source.boundingSphere);

        // Source geometry unmodified.
        expect(source.groups).toEqual(sourceGroups);
        expect(source.groups).toHaveLength(0);
        expect(Object.keys(source.attributes)).toEqual(sourceAttrNames);

        // Bounds computed lazily on the view match the source (same data).
        if (!source.boundingSphere) {
          source.computeBoundingSphere();
          view.computeBoundingSphere();
          expect(view.boundingSphere).toEqual(source.boundingSphere);
        }
      }),
      { numRuns: RUNS },
    );
  });
});

// ---------------------------------------------------------------------------
// applySideSplit: eligibility, caching
// ---------------------------------------------------------------------------

const poolMaterialArb = fc.record({
  transparent: fc.boolean(),
  side: fc.constantFrom(THREE.FrontSide, THREE.BackSide, THREE.DoubleSide),
  forceSinglePass: fc.boolean(),
});
const poolGeometryArb = fc.record({ preGrouped: fc.boolean(), indexed: fc.boolean() });

const sceneSpecArb = fc
  .record({
    materials: fc.array(poolMaterialArb, { minLength: 1, maxLength: 6 }),
    geometries: fc.array(poolGeometryArb, { minLength: 1, maxLength: 6 }),
  })
  .chain(({ materials, geometries }) =>
    fc.record({
      materials: fc.constant(materials),
      geometries: fc.constant(geometries),
      meshes: fc.array(
        fc.record({
          material: fc.nat({ max: materials.length - 1 }),
          geometry: fc.nat({ max: geometries.length - 1 }),
          arrayMaterial: fc.boolean(),
          nested: fc.boolean(),
        }),
        { minLength: 1, maxLength: 12 },
      ),
    }),
  );

describe('applySideSplit (Property 3)', () => {
  it('converts exactly the eligible meshes and caches pairs/views per source', () => {
    fc.assert(
      fc.property(sceneSpecArb, (spec) => {
        const mats = spec.materials.map((m, i) => {
          const mat = new THREE.MeshStandardMaterial({
            name: `m${i}`,
            transparent: m.transparent,
            side: m.side,
          });
          mat.forceSinglePass = m.forceSinglePass;
          return mat;
        });
        const geos = spec.geometries.map((g) => {
          const geo = g.indexed ? new THREE.PlaneGeometry(1, 1, 2, 2) : new THREE.PlaneGeometry(1, 1).toNonIndexed();
          if (g.preGrouped) geo.addGroup(0, geo.index ? geo.index.count : geo.attributes.position.count, 0);
          return geo;
        });
        const root = new THREE.Group();
        const parent = new THREE.Group();
        root.add(parent);
        const meshes = spec.meshes.map((ms) => {
          const mat = mats[ms.material];
          const mesh = new THREE.Mesh(geos[ms.geometry], ms.arrayMaterial ? [mat] : mat);
          (ms.nested ? parent : root).add(mesh);
          return mesh;
        });
        const before = meshes.map((m) => ({ material: m.material, geometry: m.geometry }));
        const groupsBefore = geos.map((g) => g.groups.map((x) => ({ ...x })));

        const isEligible = (i: number) => {
          const ms = spec.meshes[i];
          const pm = spec.materials[ms.material];
          return (
            !ms.arrayMaterial &&
            pm.transparent &&
            pm.side === THREE.DoubleSide &&
            !pm.forceSinglePass &&
            !spec.geometries[ms.geometry].preGrouped
          );
        };

        const result = applySideSplit(root);

        const eligibleMats = new Set<THREE.Material>();
        const eligibleGeos = new Set<THREE.BufferGeometry>();
        const expectedConverted: THREE.Mesh[] = [];
        root.traverse((o) => {
          const i = meshes.indexOf(o as (typeof meshes)[number]);
          if (i >= 0 && isEligible(i)) expectedConverted.push(meshes[i]);
        });

        meshes.forEach((mesh, i) => {
          if (isEligible(i)) {
            const srcMat = before[i].material as THREE.Material;
            const srcGeo = before[i].geometry;
            eligibleMats.add(srcMat);
            eligibleGeos.add(srcGeo);
            expect(mesh.material).toBe(result.materials.get(srcMat));
            expect(mesh.geometry).toBe(result.geometries.get(srcGeo));
            const [back, front] = mesh.material as THREE.Material[];
            expect(back.side).toBe(THREE.BackSide);
            expect(front.side).toBe(THREE.FrontSide);
            expect(mesh.geometry.groups.map((g) => g.materialIndex)).toEqual([0, 1]);
          } else {
            expect(mesh.material).toBe(before[i].material);
            expect(mesh.geometry).toBe(before[i].geometry);
          }
        });

        expect(result.meshes).toEqual(expectedConverted);
        expect(new Set(result.materials.keys())).toEqual(eligibleMats);
        expect(new Set(result.geometries.keys())).toEqual(eligibleGeos);

        // Sources never mutated.
        mats.forEach((m, i) => {
          expect(m.side).toBe(spec.materials[i].side);
          expect(m.transparent).toBe(spec.materials[i].transparent);
        });
        geos.forEach((g, i) => expect(g.groups).toEqual(groupsBefore[i]));
      }),
      { numRuns: RUNS },
    );
  });

  it('skips opaque, single-sided, forceSinglePass, pre-grouped and array-material meshes', () => {
    const plane = () => new THREE.PlaneGeometry();
    const opaque = new THREE.Mesh(plane(), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
    const single = new THREE.Mesh(
      plane(),
      new THREE.MeshStandardMaterial({ transparent: true, side: THREE.FrontSide }),
    );
    const forced = new THREE.MeshStandardMaterial({ transparent: true, side: THREE.DoubleSide });
    forced.forceSinglePass = true;
    const forcedMesh = new THREE.Mesh(plane(), forced);
    const groupedGeo = plane();
    groupedGeo.addGroup(0, groupedGeo.index!.count, 0);
    const grouped = new THREE.Mesh(
      groupedGeo,
      new THREE.MeshStandardMaterial({ transparent: true, side: THREE.DoubleSide }),
    );
    const arrayMesh = new THREE.Mesh(plane(), [
      new THREE.MeshStandardMaterial({ transparent: true, side: THREE.DoubleSide }),
    ]);
    const all = [opaque, single, forcedMesh, grouped, arrayMesh];
    const root = new THREE.Group().add(...all);
    const before = all.map((m) => [m.material, m.geometry] as const);

    const result = applySideSplit(root);

    expect(result.meshes).toEqual([]);
    expect(result.materials.size).toBe(0);
    expect(result.geometries.size).toBe(0);
    all.forEach((m, i) => {
      expect(m.material).toBe(before[i][0]);
      expect(m.geometry).toBe(before[i][1]);
    });
    expect(groupedGeo.groups).toHaveLength(1);
  });

  it('a material shared by two meshes yields one cached pair', () => {
    const shared = new THREE.MeshStandardMaterial({ transparent: true, side: THREE.DoubleSide, opacity: 0.4 });
    const a = new THREE.Mesh(new THREE.PlaneGeometry(), shared);
    const b = new THREE.Mesh(new THREE.BufferGeometry().copy(new THREE.PlaneGeometry()), shared);
    const sharedGeo = new THREE.PlaneGeometry();
    const c = new THREE.Mesh(sharedGeo, shared);
    const d = new THREE.Mesh(sharedGeo, shared);
    const root = new THREE.Group().add(a, b, c, d);

    const result = applySideSplit(root);

    expect(result.materials.size).toBe(1);
    expect(a.material).toBe(b.material);
    expect(a.material).toBe(c.material);
    expect(a.material).toBe(result.materials.get(shared));
    // Distinct source geometries -> distinct views; shared geometry -> one view.
    expect(result.geometries.size).toBe(3);
    expect(a.geometry).not.toBe(b.geometry);
    expect(c.geometry).toBe(d.geometry);
    expect(c.geometry).toBe(result.geometries.get(sharedGeo));
  });
});

// ---------------------------------------------------------------------------
// disposeSideSplit
// ---------------------------------------------------------------------------

describe('disposeSideSplit', () => {
  it('disposes only the created clones and views; shared buffers stay attached', () => {
    const map = new THREE.Texture();
    const alphaMap = new THREE.Texture();
    const material = new THREE.MeshStandardMaterial({ transparent: true, side: THREE.DoubleSide, map, alphaMap });
    const geometry = new THREE.PlaneGeometry(1, 1, 3, 3);
    const mesh = new THREE.Mesh(geometry, material);
    const root = new THREE.Group().add(mesh);

    const result = applySideSplit(root);
    const [back, front] = result.materials.get(material)!;
    const view = result.geometries.get(geometry)!;
    const index = view.index;
    const attributes = { ...view.attributes };

    const fired: string[] = [];
    const listen = (target: THREE.EventDispatcher<{ dispose: object }>, label: string) =>
      target.addEventListener('dispose', () => fired.push(label));
    listen(back, 'back');
    listen(front, 'front');
    listen(material, 'sourceMaterial');
    listen(geometry, 'sourceGeometry');
    listen(map, 'map');
    listen(alphaMap, 'alphaMap');

    // At dispatch time the view must not expose the shared buffers, so the
    // renderer's dispose handler cannot delete the source GPU buffers.
    let seenAtDispatch: { index: unknown; attributeCount: number; morphCount: number } | null = null;
    view.addEventListener('dispose', () => {
      fired.push('view');
      seenAtDispatch = {
        index: view.index,
        attributeCount: Object.keys(view.attributes).length,
        morphCount: Object.keys(view.morphAttributes).length,
      };
    });

    disposeSideSplit(result);

    expect(fired.sort()).toEqual(['back', 'front', 'view']);
    expect(seenAtDispatch).toEqual({ index: null, attributeCount: 0, morphCount: 0 });
    expect(view.index).toBe(index);
    expect(view.attributes).toEqual(attributes);
    for (const name of Object.keys(attributes)) {
      expect(view.attributes[name]).toBe(geometry.attributes[name]);
    }
    expect(view.index).toBe(geometry.index);
    expect(material.map).toBe(map);
    expect((back as THREE.MeshStandardMaterial).map).toBe(map);
  });
});

// ---------------------------------------------------------------------------
// Draw order: three's real WebGLRenderList + projectObject/renderObject replica
// ---------------------------------------------------------------------------

interface RenderListLike {
  opaque: RenderItem[];
  transmissive: RenderItem[];
  transparent: RenderItem[];
  init(): void;
  push(
    object: THREE.Object3D,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    groupOrder: number,
    z: number,
    group: THREE.Group | THREE.GeometryGroup | null,
    camera: THREE.Camera,
  ): void;
  sort(opaqueSort?: unknown, transparentSort?: unknown): void;
  finish(): void;
}

interface Draw {
  mesh: string;
  list: 'opaque' | 'transmissive' | 'transparent';
  side: THREE.Side;
  material: string;
  opacity: number;
  start: number;
  count: number;
}

const _proj = new THREE.Matrix4();
const _v = new THREE.Vector3();

/** Replica of WebGLRenderer.projectObject (sortObjects = true, no culling). */
function buildRenderList(scene: THREE.Scene, camera: THREE.PerspectiveCamera): RenderListLike {
  const list = new (WebGLRenderList as unknown as new () => RenderListLike)();
  list.init();
  scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  _proj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  scene.traverseVisible((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry;
    if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
    _v.copy(geometry.boundingSphere!.center).applyMatrix4(mesh.matrixWorld).applyMatrix4(_proj);
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const group of geometry.groups) {
        const gm = material[group.materialIndex!];
        if (gm && gm.visible) list.push(mesh, geometry, gm, 0, _v.z, group, camera);
      }
    } else if (material.visible) {
      list.push(mesh, geometry, material, 0, _v.z, null, camera);
    }
  });
  list.sort();
  list.finish();
  return list;
}

/** Replica of renderObject's two-pass branch + renderBufferDirect's range. */
function drawsFor(item: RenderItem, list: Draw['list']): Draw[] {
  const geometry = item.geometry!;
  const material = item.material;
  const group = item.group as THREE.GeometryGroup | null;
  const dataCount = geometry.index ? geometry.index.count : geometry.attributes.position.count;
  const rangeStart = geometry.drawRange.start;
  const rangeCount = geometry.drawRange.count;
  const groupStart = group ? group.start : 0;
  const groupCount = group ? group.count : Infinity;
  const drawStart = Math.max(rangeStart, groupStart);
  const drawEnd = Math.min(dataCount, rangeStart + rangeCount, groupStart + groupCount) - 1;
  const base = {
    mesh: item.object.name,
    list,
    material: material.name,
    opacity: material.opacity,
    start: drawStart,
    count: Math.max(0, drawEnd - drawStart + 1),
  };
  if (material.transparent && material.side === THREE.DoubleSide && !material.forceSinglePass) {
    return [
      { ...base, side: THREE.BackSide },
      { ...base, side: THREE.FrontSide },
    ];
  }
  return [{ ...base, side: material.side }];
}

function drawSequence(scene: THREE.Scene, camera: THREE.PerspectiveCamera): { draws: Draw[]; twoPass: number } {
  const list = buildRenderList(scene, camera);
  const draws: Draw[] = [];
  let twoPass = 0;
  for (const name of ['opaque', 'transmissive', 'transparent'] as const) {
    for (const item of list[name]) {
      const d = drawsFor(item, name);
      if (d.length === 2) twoPass++;
      draws.push(...d);
    }
  }
  return { draws, twoPass };
}

const meshKindArb = fc.constantFrom(
  'split' as const,
  'splitShared' as const,
  'opaque' as const,
  'frontTransparent' as const,
  'forceSingle' as const,
  'preGrouped' as const,
);
const drawSceneArb = fc.array(
  fc.record({
    kind: meshKindArb,
    // Small value sets force ties on z and renderOrder, where stability matters.
    x: fc.constantFrom(-1, 0, 1),
    z: fc.constantFrom(-2, 0, 2),
    renderOrder: fc.constantFrom(0, 1, 2),
    opacity: unit,
  }),
  { minLength: 1, maxLength: 12 },
);
type DrawSceneSpec = typeof drawSceneArb extends fc.Arbitrary<infer T> ? T : never;

/** Builds F's scene: materials tuned exactly as HeroVehicle does today. */
function buildDrawScene(spec: DrawSceneSpec): THREE.Scene {
  const scene = new THREE.Scene();
  const shared = new THREE.MeshStandardMaterial({ name: 'shared', transparent: true, opacity: 0.5 });
  tuneTransparent(shared);
  spec.forEach((s, i) => {
    let material: THREE.Material;
    let geometry: THREE.BufferGeometry = new THREE.PlaneGeometry(1, 1, 1 + (i % 3), 1);
    switch (s.kind) {
      case 'splitShared':
        material = shared;
        break;
      case 'opaque':
        material = new THREE.MeshStandardMaterial({ name: `m${i}`, side: THREE.DoubleSide });
        break;
      case 'frontTransparent':
        material = new THREE.MeshStandardMaterial({ name: `m${i}`, transparent: true, opacity: s.opacity });
        // Mirrors F for a material that is not tuned (single-sided).
        break;
      case 'forceSingle':
        material = new THREE.MeshStandardMaterial({ name: `m${i}`, transparent: true, opacity: s.opacity });
        tuneTransparent(material);
        material.forceSinglePass = true;
        break;
      case 'preGrouped':
        material = new THREE.MeshStandardMaterial({ name: `m${i}`, transparent: true, opacity: s.opacity });
        tuneTransparent(material);
        geometry = new THREE.BoxGeometry(1, 1, 1); // has 6 groups, single material
        break;
      default:
        material = new THREE.MeshStandardMaterial({ name: `m${i}`, transparent: true, opacity: s.opacity });
        tuneTransparent(material);
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `mesh${i}`;
    mesh.position.set(s.x, 0, s.z);
    mesh.renderOrder = s.renderOrder;
    scene.add(mesh);
  });
  return scene;
}

describe('side-split draw order (Property 3)', () => {
  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 100);
  camera.position.set(3, 2, 8);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();

  it('produces the same draw sequence as three\'s two-pass path, with zero two-pass draws for split meshes', () => {
    fc.assert(
      fc.property(drawSceneArb, (spec) => {
        const original = buildDrawScene(spec);
        const split = buildDrawScene(spec);
        const result = applySideSplit(split);

        const before = drawSequence(original, camera);
        const after = drawSequence(split, camera);

        expect(after.draws).toEqual(before.draws);

        // Split meshes never take the per-draw needsUpdate two-pass path; only
        // the intentionally skipped preGrouped meshes still do.
        const expectedTwoPass = spec.filter((s) => s.kind === 'preGrouped').length;
        expect(after.twoPass).toBe(expectedTwoPass);
        expect(result.meshes.length).toBe(spec.filter((s) => s.kind === 'split' || s.kind === 'splitShared').length);
      }),
      { numRuns: RUNS },
    );
  });

  it('keeps the two items of one split mesh adjacent, back (group 0) then front (group 1), with id/renderOrder preserved', () => {
    const scene = new THREE.Scene();
    const meshes = [0, 1, 2].map((i) => {
      const m = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.3 });
      tuneTransparent(m);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), m);
      mesh.name = `car${i}`;
      mesh.renderOrder = 1;
      mesh.position.set(0, 0, 0); // identical z: order falls back to id
      scene.add(mesh);
      return mesh;
    });
    applySideSplit(scene);

    const list = buildRenderList(scene, camera);
    expect(list.transparent).toHaveLength(6);
    list.transparent.forEach((item, k) => {
      const mesh = meshes[Math.floor(k / 2)];
      expect(item.object).toBe(mesh);
      expect(item.id).toBe(mesh.id);
      expect(item.renderOrder).toBe(1);
      const group = item.group as unknown as THREE.GeometryGroup;
      expect(group.materialIndex).toBe(k % 2);
      expect(item.material.side).toBe(k % 2 === 0 ? THREE.BackSide : THREE.FrontSide);
      expect(item.material).toBe((mesh.material as unknown as THREE.Material[])[k % 2]);
    });
  });
});
