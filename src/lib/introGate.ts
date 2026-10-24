/**
 * Intro gating: when the CinematicIntro overlay may fade out, given when the
 * 3D scene became warm (see `sceneReady.ts`). Pure, time in seconds from the
 * intro's mount.
 *
 * - Warm at or before the normal fade point (2.2 s): the intro is EXACTLY as
 *   before (fade 2.2-3.0 s, onComplete at 3.0 s, backup timeout at 3.2 s).
 * - Warm later: the timeline holds at the end of the hold phase (title fully
 *   visible, overlay opaque) and fades as soon as the scene is warm.
 * - Never warm (or warm only after `hardTimeout`): the fade starts at
 *   `hardTimeout` regardless, so the overlay can never get stuck.
 *
 * `backup` is the safety completion (no fade) used when the GSAP ticker does
 * not advance, e.g. a background tab. It keeps today's 0.2 s slack after the
 * fade's planned end, so it never cuts a running fade short.
 *
 * Hard timeout choice (7 s): the measured worst desktop-simulation case is a
 * 2.4 s synchronous compile at 4x CPU ending around 4.7 s after load; a phone
 * GPU links several times slower and the 28 MB of GLBs may still be arriving.
 * 7 s covers that with margin while capping the added splash time at ~4 s over
 * the normal 3 s intro. Past that, showing the page beats a stuck splash.
 */

export interface IntroTiming {
  /** Normal start of the overlay fade (end of the hold phase). */
  fadeAt: number;
  /** Duration of the overlay fade. */
  fadeDuration: number;
  /** Slack between the planned end of the fade and the backup completion. */
  backupSlack: number;
  /** Latest fade start, from mount, whatever the warm-up state. */
  hardTimeout: number;
}

/** Matches CinematicIntro: reveal 0.5-1.3 s, hold to 2.2 s, fade 0.8 s, backup 3.2 s. */
export const INTRO_TIMING: Readonly<IntroTiming> = Object.freeze({
  fadeAt: 2.2,
  fadeDuration: 0.8,
  backupSlack: 0.2,
  hardTimeout: 7,
});

/**
 * Mobile timing: same visible timeline, but the hold is bounded at 3.0 s
 * (at most 0.8 s past the normal fade point). The fade therefore starts at
 * <= 3.0 s, the overlay is gone by <= 3.8 s, and the backup timer fires at 4.0 s.
 */
export const MOBILE_INTRO_TIMING: Readonly<IntroTiming> = Object.freeze({
  fadeAt: INTRO_TIMING.fadeAt,
  fadeDuration: INTRO_TIMING.fadeDuration,
  backupSlack: INTRO_TIMING.backupSlack,
  hardTimeout: 3.0,
});

/** Pure selector: the mobile timing for mobile devices, the desktop timing otherwise. */
export function selectIntroTiming(isMobile: boolean): Readonly<IntroTiming> {
  return isMobile ? MOBILE_INTRO_TIMING : INTRO_TIMING;
}

export interface IntroPlan {
  /** When the overlay fade starts. */
  fadeStart: number;
  /** When the fade ends and onComplete runs (timeline completion). */
  complete: number;
  /** When the backup timer completes the intro if the timeline has not. */
  backup: number;
  /** True when the fade starts later than `fadeAt`. */
  held: boolean;
  /** What released the fade: the warm signal, or the hard timeout. */
  releasedBy: 'warm' | 'timeout';
}

/**
 * @param warmAt seconds from intro mount when the scene became warm, or `null`
 *   if it has not (yet) become warm. Negative values (warm before mount) count as 0.
 */
export function planIntro(warmAt: number | null, timing: IntroTiming = INTRO_TIMING): IntroPlan {
  const warmInTime = warmAt !== null && Number.isFinite(warmAt) && warmAt <= timing.hardTimeout;
  const releaseAt = warmInTime ? Math.max(0, warmAt as number) : timing.hardTimeout;
  const held = releaseAt > timing.fadeAt;
  const fadeStart = held ? releaseAt : timing.fadeAt;
  const complete = fadeStart + timing.fadeDuration;
  return {
    fadeStart,
    complete,
    backup: complete + timing.backupSlack,
    held,
    releasedBy: warmInTime ? 'warm' : 'timeout',
  };
}
