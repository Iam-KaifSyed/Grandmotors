import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { timeline } from '../../experience/chapters';
import { setFrame } from '../../lib/directorState';
import { stepScroll, scrollState } from '../../lib/progress';
import { renderGate } from '../../lib/renderGate';
import { sceneReady } from '../../lib/sceneReady';

export function Director() {
  const setFrameloop = useThree((s) => s.setFrameloop);
  const invalidate = useThree((s) => s.invalidate);
  const settleRef = useRef(0);

  useEffect(() => {
    // Synchronize R3F frameloop with renderGate state
    const updateFrameloop = (isPaused: boolean) => {
      if (isPaused) {
        setFrameloop('never');
      } else {
        setFrameloop('always');
        invalidate();
      }
    };

    // Initialize with current gate state
    updateFrameloop(renderGate.isPaused());

    const unsubscribeState = renderGate.subscribe(updateFrameloop);
    const unsubscribeWake = renderGate.onWake(() => {
      setFrameloop('always');
      invalidate();
    });

    // When the scene becomes warm, ensure a render is requested so the initial
    // frames render and settle cleanly.
    const unsubscribeWarm = sceneReady.onWarm(() => {
      renderGate.requestRender();
    });

    return () => {
      unsubscribeState();
      unsubscribeWake();
      unsubscribeWarm();
      try {
        setFrameloop('always');
      } catch {
        /* ignore */
      }
    };
  }, [setFrameloop, invalidate]);

  useFrame((_, delta) => {
    // 1. Smooth scroll with finite convergence snapping
    const { next, changed } = stepScroll(scrollState.current, scrollState.target, 5.0, delta);
    scrollState.current = next;

    // 2. Evaluate chapter timeframe
    const frame = timeline.sample(scrollState.current);
    setFrame(frame);

    // 3. Settle logic: require 4 frames at target before pausing, only when warm
    if (changed) {
      settleRef.current = 0;
    } else {
      settleRef.current++;
      if (settleRef.current >= 4 && sceneReady.isWarm()) {
        renderGate.pause('settled');
      }
    }
  });

  return null;
}
