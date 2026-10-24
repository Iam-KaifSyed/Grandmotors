export type Tier = 'low' | 'mid' | 'high';

let tier: Tier | null = null;
let isMobile = false;

const MOBILE_UA_RE = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i;

/**
 * Synchronous part of tier detection: the existing mobile UA rule only.
 * A mobile UA resolves to 'low' immediately (same result `detectTier()` gives),
 * so the Canvas can mount with its final DPR. Desktop returns null and must
 * await `detectTier()` (detect-gpu with the 1 s timeout).
 */
export function getSyncTier(): Tier | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  if (MOBILE_UA_RE.test(navigator.userAgent)) {
    isMobile = true;
    tier = 'low';
    return tier;
  }
  return null;
}

export interface CanvasConfig {
  dpr: number;
  antialias: true;
}

/**
 * Canvas config derived from the resolved tier. `antialias` is always true:
 * that is its effective value on every device in the original code (the
 * context was always created before the tier resolved).
 */
export function resolveCanvasConfig(t: Tier, devicePixelRatio: number): CanvasConfig {
  return {
    dpr: t === 'low' ? 1 : Math.min(devicePixelRatio || 1, 2),
    antialias: true,
  };
}

export async function detectTier(): Promise<Tier> {
  if (tier) return tier;

  if (typeof window === 'undefined') return 'high'; // SSR fallback

  try {
    isMobile = MOBILE_UA_RE.test(navigator.userAgent);

    if (isMobile) {
      tier = 'low';
      return tier;
    }

    // Dynamic import with timeout fallback (max 1000ms) to ensure Canvas is never blocked
    const detectPromise = (async () => {
      const detectGpuPkg = await import('detect-gpu');
      const getFn = detectGpuPkg.getGPUTier || (detectGpuPkg as any).default?.getGPUTier;
      if (getFn) {
        const gpu = await getFn();
        return gpu?.tier ?? 1;
      }
      return 1;
    })();

    const timeoutPromise = new Promise<number>((resolve) => {
      setTimeout(() => resolve(2), 1000);
    });

    const gpuTier = await Promise.race([detectPromise, timeoutPromise]);

    if (gpuTier <= 1) {
      tier = 'low';
    } else if (gpuTier === 2) {
      tier = 'mid';
    } else {
      tier = 'high';
    }
  } catch {
    tier = isMobile ? 'low' : 'mid';
  }

  return tier;
}

export function getTier(): Tier {
  return tier ?? 'mid';
}

export function getIsMobile(): boolean {
  return isMobile;
}
