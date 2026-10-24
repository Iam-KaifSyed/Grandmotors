/**
 * Side-split for transparent DoubleSide materials.
 *
 * three.js renders a `transparent && side === DoubleSide && !forceSinglePass`
 * material in two passes inside `renderObject`: it sets `side = BackSide`,
 * `needsUpdate = true`, draws, then `side = FrontSide`, `needsUpdate = true`
 * and draws again. Each `needsUpdate` bumps `material.version`, which makes
 * the renderer re-run `getProgram` (full `getParameters` + cache-key string)
 * on every draw of every such mesh, in every scene render.
 *
 * The side-split reproduces the exact same two draws without mutating any
 * material at render time:
 *   - the material is replaced by a fixed pair `[BackSide clone, FrontSide clone]`
 *   - the geometry is replaced by a "grouped view" that shares the same index
 *     and attribute objects (same GPU buffers) and carries two full-range
 *     groups: group 0 -> material 0 (back), group 1 -> material 1 (front).
 *
 * Draw order is preserved: WebGLRenderLists pushes one render item per group
 * with the same object id, z and renderOrder, so the stable transparent sort
 * keeps them adjacent in push order (back, then front) — the same sequence
 * three's internal two-pass path produces.
 *
 * Semantics match the harness experiment `P.applySplit` in
 * `.agents/tasks/perf-3d-intro/cdp.mjs`, which was verified pixel-identical,
 * except that source geometries are never mutated (a view is created instead).
 */
import * as THREE from 'three';

/**
 * Today's HeroVehicle tune, unchanged: only materials the GLB authored as
 * blended (`transparent`) are touched. Mutates `material` in place.
 */
export function tuneTransparent(material: THREE.Material): void {
  if (!material.transparent) return;
  // Show interior-facing geometry through the panels.
  material.side = THREE.DoubleSide;
  // Transparent panels must not write depth, otherwise they hide the
  // chassis/engine/cockpit sitting behind them. depthTest stays on so
  // opaque internals still occlude each other correctly.
  material.depthWrite = false;
  material.depthTest = true;
  material.needsUpdate = true;
}

/** True when three would use its per-draw two-pass path for this material. */
export function isSplittableMaterial(material: THREE.Material): boolean {
  return material.transparent && material.side === THREE.DoubleSide && !material.forceSinglePass;
}

/**
 * Returns `[back, front]`: two property-identical clones of `material`
 * (same class, textures shared by reference) with fixed sides.
 */
export function createSideSplitPair<M extends THREE.Material>(material: M): [M, M] {
  const back = material.clone() as M;
  back.side = THREE.BackSide;
  const front = material.clone() as M;
  front.side = THREE.FrontSide;
  return [back, front];
}

/**
 * A new BufferGeometry that shares `source`'s index, attributes and morph
 * attributes by reference and owns only two full-range groups
 * `(0, N, 0)` and `(0, N, 1)`. `source` is not modified.
 */
export function createGroupedView(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const view = new THREE.BufferGeometry();
  view.name = source.name;
  view.userData = source.userData;

  if (source.index) view.setIndex(source.index);
  for (const name of Object.keys(source.attributes)) {
    view.setAttribute(name, source.attributes[name]);
  }
  // Same morph attribute arrays (and BufferAttributes) by reference.
  Object.assign(view.morphAttributes, source.morphAttributes);
  view.morphTargetsRelative = source.morphTargetsRelative;

  view.drawRange.start = source.drawRange.start;
  view.drawRange.count = source.drawRange.count;
  view.boundingBox = source.boundingBox ? source.boundingBox.clone() : null;
  view.boundingSphere = source.boundingSphere ? source.boundingSphere.clone() : null;

  const count = source.index ? source.index.count : source.attributes.position.count;
  view.addGroup(0, count, 0);
  view.addGroup(0, count, 1);
  return view;
}

export interface SideSplitResult {
  /** Meshes whose material/geometry were replaced. */
  meshes: THREE.Mesh[];
  /** Source material -> created [back, front] pair. */
  materials: Map<THREE.Material, [THREE.Material, THREE.Material]>;
  /** Source geometry -> created grouped view. */
  geometries: Map<THREE.BufferGeometry, THREE.BufferGeometry>;
}

/**
 * Converts every eligible mesh under `root`: a single (non-array) material
 * that is `transparent && side === DoubleSide && !forceSinglePass`, on a
 * geometry without existing groups. Everything else is left untouched and
 * still goes through three's own two-pass path.
 *
 * Pairs are cached per source material and views per source geometry, so
 * sharing in the source graph is preserved.
 */
export function applySideSplit(root: THREE.Object3D): SideSplitResult {
  const result: SideSplitResult = { meshes: [], materials: new Map(), geometries: new Map() };

  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    const material = mesh.material;
    if (!material || Array.isArray(material)) return;
    if (!isSplittableMaterial(material)) return;
    const geometry = mesh.geometry;
    if (!geometry || geometry.groups.length > 0) return;

    let pair = result.materials.get(material);
    if (!pair) {
      pair = createSideSplitPair(material);
      result.materials.set(material, pair);
    }
    let view = result.geometries.get(geometry);
    if (!view) {
      view = createGroupedView(geometry);
      result.geometries.set(geometry, view);
    }

    mesh.geometry = view;
    mesh.material = pair;
    result.meshes.push(mesh);
  });

  return result;
}

/**
 * Releases a grouped view's renderer state (VAOs, geometry bookkeeping)
 * WITHOUT deleting the GPU buffers of the shared source index/attributes.
 *
 * three's dispose handler removes the buffers of whatever index/attributes
 * the geometry holds at dispatch time, so they are detached for the
 * synchronous dispatch and restored afterwards (the view stays reusable).
 */
export function disposeGroupedView(view: THREE.BufferGeometry): void {
  const index = view.index;
  const attributes = view.attributes;
  const morphAttributes = view.morphAttributes;
  view.index = null;
  view.attributes = {};
  view.morphAttributes = {};
  try {
    view.dispose();
  } finally {
    view.index = index;
    view.attributes = attributes;
    view.morphAttributes = morphAttributes;
  }
}

/**
 * Disposes only what `applySideSplit` created: the pair materials and the
 * grouped views. Textures and source geometries/buffers are never disposed.
 */
export function disposeSideSplit(result: SideSplitResult): void {
  for (const [back, front] of result.materials.values()) {
    back.dispose();
    front.dispose();
  }
  for (const view of result.geometries.values()) {
    disposeGroupedView(view);
  }
}
