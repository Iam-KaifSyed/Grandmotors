import { useEffect, useLayoutEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  ShadowInputTracker,
  ShadowRefreshController,
  registerShadowRefreshController,
} from './shadowSignature';

export { requestShadowRefresh } from './shadowSignature';

/**
 * Freeze shadow maps: render them only when an input can have changed.
 *
 * Shadows stay enabled with the same type, lights, map sizes, biases and
 * receivers. Only the redundant re-render of unchanged maps is removed
 * (`gl.shadowMap.autoUpdate = false`), and `gl.shadowMap.needsUpdate` is set:
 *   - on mount (the scene graph is complete: this runs inside the same
 *     <Suspense> as Environment and HeroVehicle, after them)
 *   - whenever the per-frame shadow-input signature changes (light world
 *     matrices, spot target, distance/angle, shadow params, light/caster
 *     visibility and set, caster transforms/materials)
 *   - on `webglcontextrestored` (own listener; GPU maps come back empty)
 *   - on R3F size or DPR change
 *   - on `requestShadowRefresh()`
 *
 * Ordering: this component must be the LAST child inside the scene's
 * <Suspense>. Its priority-0 useFrame then runs after the floor reflector's
 * useFrame (which renders the scene with shadowMap.autoUpdate temporarily
 * false) and after HeroVehicle/Environment updates, and before the composer
 * (priority 1). A re-arm is therefore consumed by the composer's main scene
 * render, which is exactly where F (autoUpdate = true) renders shadow maps;
 * the reflector keeps using the maps from the latest main pass, as in F.
 *
 * gl.shadowMap is read on every use: three replaces the WebGLShadowMap
 * instance on context restore (copying enabled/autoUpdate/needsUpdate/type).
 */
export function useShadowFreeze(): void {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const width = useThree((s) => s.size.width);
  const height = useThree((s) => s.size.height);
  const dpr = useThree((s) => s.viewport.dpr);

  const controller = useMemo(() => new ShadowRefreshController(), []);
  const tracker = useMemo(() => new ShadowInputTracker(), []);

  // Layout effect so no frame can run between commit and the freeze.
  useLayoutEffect(() => {
    gl.shadowMap.autoUpdate = false;
    controller.request();
    const unregister = registerShadowRefreshController(controller);
    const canvas = gl.domElement;
    const onRestored = () => controller.request();
    canvas.addEventListener('webglcontextrestored', onRestored);
    return () => {
      canvas.removeEventListener('webglcontextrestored', onRestored);
      unregister();
      gl.shadowMap.autoUpdate = true;
    };
  }, [gl, controller]);

  // Size / DPR change (R3F has already resized renderer + composer).
  useEffect(() => {
    controller.request();
  }, [controller, width, height, dpr]);

  useFrame(() => {
    const changed = tracker.update(scene, gl.shadowMap, camera);
    if (controller.consume(changed)) gl.shadowMap.needsUpdate = true;
  });
}

export function ShadowFreeze() {
  useShadowFreeze();
  return null;
}
