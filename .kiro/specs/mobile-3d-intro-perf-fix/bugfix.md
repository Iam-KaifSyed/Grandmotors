# Bugfix Requirements Document

## Introduction

The GrandMotors 3D cinematic intro and its scroll-driven nine-chapter experience stutter, freeze and scroll poorly on low-end Android phones, most notably the Redmi Note 9 Pro (Snapdragon 720G / Adreno 618). A previous optimization attempt was reverted because it degraded the cinematic look, so this fix must remove the performance defects with zero loss of visual quality.

The diagnosis (desktop simulation with CDP CPU throttling; no phone measurements yet) found that the stall is dominated by avoidable CPU and GPU work, not by the visual features themselves:

- per-draw shader program re-evaluation for transparent double-sided car parts
- continuous rendering while the scene is idle or hidden
- a synchronous 2.1–2.4 s shader compile during the title reveal
- a device-pixel-ratio race that reallocates all framebuffers when the intro ends
- shadow maps re-rendered every frame although nothing casts shadows
- several smaller per-frame allocation, style-write and loop-ordering costs
- a third-party CDN dependency in the scene's loading path, plus no handling of context loss, page visibility or orientation changes

All figures in this document are desktop-simulation measurements unless labeled otherwise. Real-device numbers on the Redmi Note 9 Pro are a separate, manual step, and no FPS figure may be claimed for a phone without a device measurement.

Out of scope, documented only as trade-offs that need explicit user approval: floor reflector resolution or update rate, shadow map sizes or count, GLB or texture compression, composer MSAA count, scroll smoothing changes, tier-detection changes, and any DPR reduction.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN a frame is rendered that includes any of the 67 transparent double-sided car meshes (in the main view and again in the floor reflection render) THEN the system re-evaluates the shader program state for every back-face and front-face draw of those meshes, about 270 program re-evaluations per frame. This consumes about 28% of main-thread time and produces mean frame times of about 59 ms with 240 long tasks during a slow full scroll at 6× CPU throttle.

1.2 WHEN the scroll position is not changing and the scene output is therefore unchanged THEN the system still renders the full 3D scene every animation frame, costing about 60 ms per idle frame at 6× CPU with every idle frame a long task (84 in 5 s at chapter 1).

1.3 WHEN the 3D experience is fully covered by site content or hidden THEN the system keeps rendering the 3D scene every animation frame.

1.4 WHEN the intro starts and the scene's shaders are first used THEN the system compiles and links them synchronously in one main-thread task of 2.1–2.4 s at about 0.8–3.0 s, followed by a second task of 240–260 ms. This freezes or jumps the GSAP title reveal (0.5–1.3 s) and its hold.

1.5 WHEN the page loads on a mobile device THEN the system mounts the 3D canvas before the device tier is known and renders the intro at DPR 2 (786×1702 on a 393×851 viewport). It then switches to DPR 1 (393×851) when the intro finishes (about 3.4 s), reallocating all canvas and post-processing buffers just as scrolling unlocks.

1.6 WHEN any frame is rendered THEN the system re-renders all three shadow maps (a 2048 point-light cube, a 1024 point-light cube and a 1024 spot light: 13 shadow render-target passes) although no mesh casts a shadow, so the maps are always empty.

1.7 WHEN a frame is rendered THEN the system performs avoidable per-frame work:
- builds about 119 strings for vehicle anchor channels that never animate
- allocates new arrays and objects inside timeline sampling
- recomputes the camera projection matrix even when field of view and aspect are unchanged
- writes 36 HUD styles per tick even when values are unchanged

1.8 WHEN a scroll or ScrollTrigger update occurs THEN the system schedules 2–4 React state updates and reads layout (`offsetHeight`) even when the resulting values have not changed.

1.9 WHEN a frame is produced THEN the system runs two independent animation loops (the React Three Fiber render loop and the GSAP ticker that drives Lenis, HUD, Navbar and the progress bar) in a nondeterministic order, so HUD and progress bar may read 3D frame state that is one frame stale.

1.10 WHEN the scene loads THEN the system fetches the warehouse HDR environment from a third-party CDN inside the same loading boundary as the vehicle, so a slow or unavailable CDN delays or blocks the entire 3D scene.

1.11 WHEN the WebGL context is lost THEN the system keeps issuing render calls during the loss and has no app-level handling to pause rendering or re-arm state on restore.

1.12 WHEN the page becomes hidden and visible again, or the device orientation changes THEN the system has no app-level handling to pause and resume or to explicitly refresh the 3D frame.

### Expected Behavior (Correct)

2.1 WHEN a frame is rendered that includes transparent double-sided car meshes THEN the system SHALL draw their back faces and then front faces in the same order and with the same material properties as today, without re-evaluating shader program state per draw. Mean frame time and long-task count during scroll at 4× and 6× CPU throttle SHALL be measurably lower than the baseline in `out/baseline-perf-*.json`.

2.2 WHEN the scroll position has converged on its target and no other input that affects the image has changed THEN the system SHALL stop rendering new 3D frames. The last rendered frame SHALL be identical to the frame continuous rendering would have produced. Idle 3D render cost SHALL approach zero.

2.3 WHEN any input that affects the 3D image changes THEN the system SHALL render a new frame on the next animation frame, so no frozen or stale 3D frame is ever visible. Such inputs include:
- scroll target or smoothed scroll value
- viewport resize or orientation change
- asset or loading resolution
- DPR application
- context restore
- re-entry from a covered or hidden state

2.4 WHEN the 3D experience is fully covered by site content or the page is hidden THEN the system SHALL NOT render 3D frames. It SHALL render an up-to-date frame on re-entry or when the page becomes visible.

2.5 WHEN the intro plays THEN the system SHALL complete shader compilation without any single main-thread task above 250 ms during the 0.5–3.0 s intro window, measured by the startup harness at 1× and 4× CPU on mobile and desktop emulation. Shaders SHALL be ready before the first visible 3D frame so that frame is not degraded.

2.6 WHEN the page loads on any device THEN the system SHALL mount the 3D canvas with its final DPR (mobile DPR 1, desktop min(devicePixelRatio, 2)) and SHALL NOT change DPR or reallocate canvas or post-processing buffers when the intro ends. The startup harness `dprTimeline` SHALL show a single DPR value.

2.7 WHEN frames are rendered and the shadow-casting lights, shadow receivers and shadow casters are unchanged THEN the system SHALL NOT re-render shadow maps every frame. Shadows SHALL remain enabled. The system SHALL refresh the shadow maps on first render and whenever their inputs could change, including WebGL context restore and resize.

2.8 WHEN a frame is rendered THEN the system SHALL avoid the per-frame work listed in 1.7: no rebuilding of strings for non-animating anchors, no avoidable allocations in timeline sampling, no projection-matrix recomputation without a field-of-view or aspect change, and no HUD style writes when values are unchanged. Outputs SHALL stay identical.

2.9 WHEN a scroll or ScrollTrigger update occurs THEN the system SHALL schedule React state updates only when the tracked value actually changes and SHALL NOT read layout on every scroll event. Scroll container height SHALL be measured on resize.

2.10 WHEN a frame is produced THEN the system SHALL run scroll smoothing, scroll trigger updates, 3D frame derivation, 3D rendering and HUD/progress-bar updates in one deterministic order per frame, so the HUD and progress bar read the same frame state that was rendered.

2.11 WHEN the scene loads THEN the system SHALL load the byte-identical warehouse HDR environment from a self-hosted same-origin location, subject to licence confirmation (Poly Haven CC0), so no third-party CDN sits on the scene's critical loading path.

2.12 WHEN the WebGL context is lost THEN the system SHALL pause 3D rendering. WHEN the context is restored THEN the system SHALL re-arm shadow map refresh and render an up-to-date frame matching the pre-loss image (the ctxloss harness after-restore image matches baseline ch7 within the noise floor).

2.13 WHEN the page becomes hidden THEN the system SHALL pause 3D rendering. WHEN the page becomes visible again or the orientation or viewport changes THEN the system SHALL render an up-to-date frame without a visible jump beyond the existing damping behavior.

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the 3D scene is rendered THEN the system SHALL CONTINUE TO use the same vehicle GLB (`transparency_mercedes_amg_one.glb`) with the same geometry, node hierarchy, materials, textures and texture resolutions. Material properties SHALL stay the same, including transparency, `depthWrite=false`, `renderOrder=1` and double-sided appearance. There SHALL be no material replacement, texture downscaling or model simplification.

3.2 WHEN the 3D scene is rendered THEN the system SHALL CONTINUE TO use the same garage/bay environment GLB and textures at their current resolutions, with the same per-surface texture repeats.

3.3 WHEN the 3D scene is rendered THEN the system SHALL CONTINUE TO use the same 12 lights with the same positions, intensities, colors and color temperatures, and the same headlight and emissive appearance.

3.4 WHEN the 3D scene is rendered THEN the system SHALL CONTINUE TO use exposure 1.0, ACESFilmic tone mapping and sRGB output color space.

3.5 WHEN the 3D scene is rendered THEN the system SHALL CONTINUE TO render the floor reflection with the same reflector settings and update cadence: resolution 2048, blur [300,100], mixBlur 2, depthScale 0.5, every frame that is rendered.

3.6 WHEN the 3D scene is rendered THEN the system SHALL CONTINUE TO have shadows enabled with the same shadow type (PCF), the same shadow-casting lights and the same shadow map sizes, and the same receive-shadow configuration.

3.7 WHEN the 3D scene is rendered THEN the system SHALL CONTINUE TO apply the same post-processing (Bloom with mipmapBlur and height 300, plus Vignette) with the same composer settings (multisampling 8, HalfFloat).

3.8 WHEN the page loads THEN the system SHALL CONTINUE TO settle at the same effective DPR: mobile DPR 1, desktop min(devicePixelRatio, 2). The canvas antialias attribute SHALL keep its current effective value (`true`) unless a screenshot diff proves a change is within the noise floor.

3.9 WHEN the user scrolls THEN the system SHALL CONTINUE TO show the same nine chapters with the same camera spline, camera positions, field of view, vehicle choreography, chapter transitions and timing for every scroll position.

3.10 WHEN the user scrolls THEN the system SHALL CONTINUE TO use the same scroll smoothing feel: the same Lenis configuration and lerp, the same damping with lambda 5, and GSAP `lagSmoothing(0)`.

3.11 WHEN the intro plays THEN the system SHALL CONTINUE TO show the same cinematic intro (title reveal, hold and timing), HUD, Navbar, progress bar (including its idle sparkle), typography and scroll narrative.

3.12 WHEN the 11 matched screenshots are taken in desktop 1440×900, mobile 393×851 @2.75 and landscape 851×393 @2.75, using the scroll positions in `baseline-screens/positions.json`, THEN each SHALL CONTINUE TO match `.agents/tasks/perf-3d-intro/baseline-screens` within the measured noise floor plus 0.05 meanAbs, with luminance equal to 2 decimals. The 11 shots are the 9 chapter mid-points, ch1-early and ch9-late. Desktop shots use the bottom 90 px mask.

3.13 WHEN the project's checks are run THEN `npm test` (currently 239 tests in 20 files), `npm run check` (0 errors, 0 warnings) and `npm run build` SHALL CONTINUE TO pass.

3.14 WHEN unrelated parts of the site are used THEN the system SHALL CONTINUE TO behave exactly as before. This covers other pages, bookings, admin authentication, databases and Cloudflare configuration, none of which are modified. No deployment is performed.

3.15 WHEN the device tier is determined THEN the system SHALL CONTINUE TO use the existing tier rules (UA-based mobile check, `detect-gpu` with a 1 s timeout on desktop). No new GPU-name or UA-only detection SHALL be added.

3.16 WHEN the 3D experience is shown THEN the system SHALL CONTINUE TO render real-time 3D. There SHALL be no video or static image replacement and no global disabling of shadows, reflections, bloom or post-processing.

3.17 WHEN the fix is reviewed THEN each change SHALL CONTINUE TO be focused and independently reversible.
