import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { sceneReady } from '../../lib/sceneReady';
import { startEnvPrecompile } from './envPrecompile';

/**
 * Starts the PMREM program pre-compile (see envPrecompile.ts) as soon as the
 * R3F renderer exists. Mount it OUTSIDE the scene's <Suspense> so it runs while
 * the assets are still loading. Renders nothing and affects nothing else.
 *
 * The temporary materials are released once the scene warm-up has finished (by
 * then the real PMREM run has acquired the cached programs), on context loss,
 * or on unmount.
 */
export function EnvPrecompileRunner() {
  const gl = useThree((s) => s.gl);

  useEffect(() => {
    const abort = new AbortController();
    const handle = startEnvPrecompile(gl, { signal: abort.signal });
    const canvas = gl.domElement;
    const release = () => {
      abort.abort();
      handle.dispose();
    };
    canvas.addEventListener('webglcontextlost', release);
    const unsubscribe = sceneReady.onWarm(release);
    handle.done.then((outcome) => {
      if (outcome.error !== undefined) console.warn('[EnvPrecompile] skipped, environment builds as before', outcome.error);
    });
    return () => {
      canvas.removeEventListener('webglcontextlost', release);
      unsubscribe();
      release();
    };
  }, [gl]);

  return null;
}
