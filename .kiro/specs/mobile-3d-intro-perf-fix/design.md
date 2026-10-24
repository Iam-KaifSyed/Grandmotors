# Mobile 3D Intro Performance Bugfix Design

## Overview

The GrandMotors 3D intro and its nine-chapter scroll experience stall on low-end Android (target: Redmi Note 9 Pro, Adreno 618). The diagnosis (`.agents/tasks/perf-3d-intro/diagnosis.md`, desktop simulation with CDP CPU throttling) shows that the stall comes from avoidable CPU and GPU work, not from the visual features:

- three.js re-evaluates program state for every draw of the 67 transparent `DoubleSide` car meshes
- the scene renders every frame even when idle, covered or hidden
- shaders compile synchronously in one 2.1–2.4 s task during the title reveal
- a tier/DPR race reallocates every framebuffer when the intro ends
- empty shadow maps are re-rendered every frame
- a set of smaller per-frame costs, plus missing lifecycle handling

The fix removes this work without changing a single visual setting. Every change is designed so that the rendered image for each scroll position and viewport is identical to today's, within the measured screenshot noise floor. The changes follow the diagnosis plan order (§3 steps 1, 2+4, 3, 5, 6, 7, 10). Each one lands as its own commit and can be reverted on its own; the few ordering dependencies are listed in [Change Dependencies and Reversibility](#change-dependencies-and-reversibility).

The design rests on one structural fact that every `useFrame` was checked against: the 3D image is a pure function of `(scrollState.current, canvas size, DPR, loaded assets, GL context)`. Nothing in the scene is time-based. That fact is what makes demand rendering, shadow freezing and precompilation visually neutral.

Visual trade-offs (reflector resolution or cadence, shadow map size, GLB/KTX2 compression, MSAA count, smoothing, tier rules, DPR cap) are explicitly **not implemented**. They are listed in [Visual Trade-offs Not Implemented](#visual-trade-offs-not-implemented) and need user approval.

All performance figures in this document are desktop simulation unless labeled otherwise. Phone FPS claims require the separate manual device measurement.

## Glossary

- **Bug_Condition (C)**: The set of runtime situations in which the system does avoidable work or misbehaves, as listed in requirements 1.1–1.12. It is formalized below as `isBugCondition(X)`, the OR of sub-conditions C1–C12.
- **Property (P)**: The required behavior for situations in C, as listed in requirements 2.1–2.13. It is formalized as `expectedBehavior(result)`.
- **Preservation**: Everything in requirements 3.1–3.17 that must not change. The main items are the rendered image at every scroll position, the motion feel, the intro, the HUD and the project checks.
- **F / F'**: The original (current `master`, commit `d7e2df2`) and the fixed implementation.
- **RuntimeSituation (X)**: One observable unit of runtime behavior, such as a tick (animation frame), a scroll event, a lifecycle event or a page load, together with the state it runs in.
- **Image(p, vp)**: The canvas pixels after the scene settles at scroll progress `p` in viewport `vp`. The harness captures this with `cdp.mjs screens`.
- **Noise floor**: The per-file screenshot difference between two baseline runs of F, from diagnosis §5. The acceptance bound is noise floor + 0.05 meanAbs, luminance equal to 2 decimals, and a bottom 90 px mask on desktop.
- **`scrollState`** (`src/lib/progress.ts`): `{ target, current }`. ScrollTrigger writes `target`; the Director damps `current` toward it (λ = 5).
- **Frame** (`src/experience/core/types.ts`): The output of `timeline.sample(current)`, stored by `setFrame` and read by `getFrame()` in every 3D component and the HUD.
- **Two-pass transparent path**: The branch in `renderObject` (`node_modules/three/src/renderers/WebGLRenderer.js` ~2165–2175) and in `prepareMaterial` (~1360) that sets `side = BackSide; needsUpdate = true`, draws, then sets `side = FrontSide; needsUpdate = true` and draws again. Each `needsUpdate` bumps `material.version`, which forces `getProgram → getParameters → getProgramCacheKey` on every draw.
- **Side-split pair**: `[BackSide clone, FrontSide clone]` of one transparent DoubleSide material, combined with a geometry carrying two full-range groups (group 0 → material 0, group 1 → material 1).
- **Grouped view geometry**: A new `BufferGeometry` that shares the source geometry's index and attribute objects (the same GPU buffers) and owns only its `groups`.
- **Frame scheduler**: A new single `gsap.ticker` callback that runs registered work in fixed phases: `scroll → derive → render → ui`.
- **Render gate**: A new pure decision object that says whether the current tick must render a 3D frame. Its inputs are convergence state, a dirty flag set by `invalidate(reason)`, and a set of pause reasons.
- **Warm-up**: Precompiling every scene program with `renderer.compileAsync` (non-blocking when `KHR_parallel_shader_compile` is available) before the first 3D frame is rendered.
- **Shadow freeze**: `gl.shadowMap.autoUpdate = false`, with `gl.shadowMap.needsUpdate = true` set on the specific events that could change the maps.
- **EPS_SNAP**: `1e-6` in progress units. On the mobile scroll length (5468 px) that is about 0.005 px.

## Bug Details

### Bug Condition

The bug is a family of performance defects plus a few missing lifecycle handlers. Each one fires in an identifiable runtime situation. The source read confirmed every location below:

| Sub-condition | Location (current code) | Trigger |
|---|---|---|
| C1 per-draw program re-evaluation | `HeroVehicle.tsx` `tune()` sets `side = DoubleSide` on every `transparent` material. three's two-pass path then sets `needsUpdate` twice per draw | Any rendered frame (main pass and the `MeshReflectorMaterial` `gl.render(scene, virtualCamera)` pass) |
| C2 idle rendering | `<Canvas>` uses the default `frameloop="always"`; `Director` damps forever without snapping | `scrollState.current` has converged |
| C3 covered/hidden rendering | `ExperienceRoot.tsx` only toggles CSS `visibility` from `isCompletelyCovered` | Scrolled past `#scroll-container`, or page hidden |
| C4 sync shader compile | First `gl.render` links about 19 programs synchronously (`LINK_STATUS` getter) | Suspense resolves during the intro (≈0.8 s) |
| C5 DPR race | `useState(true)` for `ready`; `getTier()` returns `'mid'` until `detectTier()` resolves, and no state change re-renders until `setIntroFinished` | Page load on mobile UA (and on desktop GPUs that resolve to `'low'`) |
| C6 shadow re-render | `<Canvas shadows>` keeps `autoUpdate = true`; 3 lights have `castShadow`; 0 meshes cast | Every rendered frame |
| C7 per-frame waste | `HeroVehicle` builds 7 × 17 template keys and does `getObjectByName` per frame; `timeline.sample` runs `keys.map(k => k.t)` per channel; `CameraManager` calls `updateProjectionMatrix()` unconditionally; `HUD` writes 4 styles × 9 chapters per tick | Every tick |
| C8 redundant React/layout work | `ScrollTrigger.onUpdate` calls `setHeroTransitioning` and `setHeroComplete` on every update; `handleScroll` calls `setIsScrolled` and `setIsCompletelyCovered` and reads `offsetHeight` on every scroll | Every scroll event / ScrollTrigger update |
| C9 loop ordering | R3F runs its own rAF loop. Each `gsap.ticker.add` is called in React effect order (Navbar → ProgressBar → HUD → ExperienceRoot/Lenis), so the HUD runs before Lenis | Every frame |
| C10 third-party CDN | `<DreiEnvironment preset="warehouse">` → `raw.githack.com/.../empty_warehouse_01_1k.hdr`, inside the same `<Suspense>` as the car | Scene load |
| C11 context loss | No app handler. R3F keeps calling render while `_isContextLost` | `webglcontextlost` / `webglcontextrestored` |
| C12 visibility / orientation | No app handler | `visibilitychange`, `orientationchange`, viewport resize |

**Formal Specification:**

```
TYPE RuntimeSituation = {
  kind        : 'tick' | 'scrollEvent' | 'stUpdate' | 'load' | 'contextLost'
                | 'contextRestored' | 'visibilityChange' | 'resize' | 'orientationChange',
  scroll      : { target: number, current: number, lastRenderedCurrent: number },
  imageInputsChanged : boolean,   // size, DPR, assets, context, re-entry since last render
  covered     : boolean,          // scrollY >= #scroll-container height
  pageHidden  : boolean,
  contextLost : boolean,
  phase       : 'intro' | 'scroll',
  t           : number,           // seconds since navigation start
  device      : { mobileUA: boolean, devicePixelRatio: number, tier: Tier }
}

FUNCTION isBugCondition(X)
  INPUT:  X of type RuntimeSituation
  OUTPUT: boolean

  RETURN C1(X) OR C2(X) OR C3(X) OR C4(X) OR C5(X) OR C6(X)
      OR C7(X) OR C8(X) OR C9(X) OR C10(X) OR C11(X) OR C12(X)
END FUNCTION

C1(X)  := X.kind = 'tick' AND rendered3D(X)
          AND count(transparentMeshes WHERE material.side = DoubleSide) > 0
          AND programReevaluationsPerFrame(X) > 0                -- ≈270 today
C2(X)  := X.kind = 'tick' AND rendered3D(X)
          AND |X.scroll.target - X.scroll.current| <= EPS_SNAP
          AND X.scroll.current = X.scroll.lastRenderedCurrent
          AND NOT X.imageInputsChanged
C3(X)  := X.kind = 'tick' AND (X.covered OR X.pageHidden) AND rendered3D(X)
C4(X)  := X.phase = 'intro' AND maxMainThreadTask(X, 0.5s, 3.0s) > 250ms
C5(X)  := X.kind = 'load' AND count(distinct dpr IN dprTimeline(X)) > 1
C6(X)  := X.kind = 'tick' AND rendered3D(X) AND shadowPassesRendered(X) > 0
          AND NOT shadowInputsChanged(X)       -- lights, casters, receivers, context, size
C7(X)  := X.kind = 'tick' AND (
             stringsBuiltForStaticAnchors(X) > 0
          OR arraysAllocatedInChannelSampling(X) > 0
          OR (projectionMatrixUpdated(X) AND fov/aspect unchanged)
          OR (hudStyleWrites(X) > 0 AND hudStyleValues unchanged) )
C8(X)  := X.kind IN {'scrollEvent','stUpdate'} AND (
             setStateScheduled(X) AND trackedValue unchanged
          OR layoutRead(X, 'offsetHeight') )
C9(X)  := X.kind = 'tick' AND (rafLoops(X) > 1 OR NOT orderIs(scroll, derive, render, ui))
C10(X) := X.kind = 'load' AND criticalPathOrigins(X) ⊄ {sameOrigin}
C11(X) := (X.kind = 'contextLost' AND renderCallsWhileLost(X) > 0)
       OR (X.kind = 'contextRestored' AND NOT (shadowsRearmed(X) AND freshFrameRendered(X)))
C12(X) := X.kind IN {'visibilityChange','orientationChange','resize'}
          AND NOT handledByApp(X)    -- pause on hidden; fresh frame on visible/resize
```

### Examples

All figures are desktop simulation from the diagnosis.

- **C1**: In a slow full scroll on mobile emulation at 6× CPU, the mean frame interval is 59.3 ms, with 240 long tasks. `getParameters` takes 16.7% and `getProgram` 11.6% of main-thread time at 4×. Expected: the same draws, no per-draw re-evaluation. The `P.applySplit` experiment gave 25–31 ms with 0–10 long tasks.
- **C2**: Idle at chapter 1, 6× CPU, every frame costs 60 ms, with 84 long tasks in 5 s. Expected: after `current` converges, no 3D frames are rendered and idle cost approaches 0.
- **C3**: The user scrolls into the site content until `#experience-canvas-container` gets `visibility: hidden`. The R3F loop keeps rendering both scene passes, the reflector and the composer. Expected: no 3D frames while covered, and a fresh frame on re-entry.
- **C4**: On mobile at 1×, the startup trace shows a 2183 ms task at t = 802 ms and a 240 ms task at t = 3038 ms. The GSAP title reveal (0.5–1.3 s) freezes. Expected: no task above 250 ms between 0.5 and 3.0 s.
- **C5**: Mobile `dprTimeline` is `t=537 DPR 2 786×1702 → t=3406 DPR 1 393×851`. Expected: a single entry, `DPR 1 393×851`.
- **C6**: Each frame does 13 shadow render-target passes (2 cube maps × 6 faces + 1 spot) with `castShadowMeshes: 0`. Freezing alone took the 6× frame time from 59 ms to 44 ms with pixel-identical output.
- **C9 (edge case)**: Today the HUD tick runs before Lenis and before the R3F render. The chapter typography can therefore show the previous frame's `Frame` while the canvas shows the current one. Expected: the HUD reads the Frame that was just rendered.
- **C11 (edge case)**: In the harness, `WEBGL_lose_context.loseContext()` gives frame counter +48 during 1.5 s of loss. Expected: +0, then a restored image matching baseline ch7, which also needs the shadow re-arm once shadows are frozen.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**

- **Assets and materials (3.1, 3.2)**:
  - Same `transparency_mercedes_amg_one.glb` and `bay-environment.glb`, with no geometry, texture or resolution change.
  - Every transparent material keeps every property it has today: type, color, opacity, maps, `transparent`, `depthWrite = false`, `depthTest = true`. Every car mesh keeps `renderOrder = 1`.
  - The side-split clones are property-identical copies of the same material class, not replacements with a different material. The back-then-front draw order is preserved exactly (see Hypothesized Root Cause §1).
- **Lighting and output (3.3, 3.4)**: The same 12 lights, positions, colors, intensities and timeline-driven intensity tracks. Same emissive strips. ACESFilmic, exposure 1.0, sRGB output.
- **Reflector (3.5)**: `MeshReflectorMaterial` keeps all props, including resolution 2048, blur [300, 100], mixBlur 2 and depthScale 0.5. It still renders on every frame that is rendered.
- **Shadows (3.6)**: `shadows` stays on, type PCF, with the same three casting lights, the same map sizes and biases, and the same `receiveShadow` meshes. Only the redundant re-render of unchanged maps is removed.
- **Post-processing (3.7)**: `EffectComposer` defaults (multisampling 8, HalfFloat), Bloom (mipmapBlur, height 300, same thresholds), Vignette.
- **DPR and antialias (3.8)**:
  - Mobile settles at DPR 1; desktop at `min(devicePixelRatio, 2)`, or 1 when `detect-gpu` resolves `'low'`, exactly as F settles today.
  - `antialias` stays `true`. That is its effective value on every device today, because the tier is never resolved at context creation.
- **Choreography (3.9)**: Same camera spline, FOV adjustment curve, rig transforms, chapter transitions and timeline values for every scroll position.
- **Motion feel (3.10)**: Same Lenis options (`smoothWheel: true, anchors: true`), `damp` with λ = 5 driven by the real frame interval, and `gsap.ticker.lagSmoothing(0)`.
- **Intro and UI (3.11)**: Same `CinematicIntro` timeline (0.5 s reveal, 1.3–2.2 s hold, 2.2–3.0 s fade, 3.2 s backup timeout). Same HUD chapter transitions, Navbar chapter indicator and styling thresholds (40 px, 0.90 / 0.98 / 0.95 / 0.88). Same `CinematicProgressBar`, including its idle sparkle, which keeps ticking even while the 3D scene is idle.
- **Screens (3.12)**: The 11 matched screenshots × 3 viewports stay within noise floor + 0.05 meanAbs.
- **Checks (3.13)**: `npm test`, `npm run check` (0 errors, 0 warnings) and `npm run build` pass. The test count grows from the current 239 tests in 20 files.
- **Scope (3.14, 3.15, 3.16)**:
  - No changes outside the 3D experience, its HUD/Navbar loop wiring and `public/hdri/`.
  - Tier rules unchanged: the UA regex marks mobile as `'low'`; `detect-gpu` with a 1 s timeout runs on desktop.
  - Real-time 3D stays; no global disabling of any effect.

**Scope:**

All situations where `isBugCondition` is false must be completely unaffected. This includes:

- the rendered image at any converged scroll position, in any viewport and orientation
- the image sequence during scrolling (camera path, damping response, chapter timings)
- the intro overlay animation and its completion callback
- user input: wheel and touch scrolling through Lenis, anchor links, the progress-bar seek (`window.scrollTo`), the `ScrollExploreButton` (`scrollToSite`), the DebugPanel scrubber (`?debug=true`), mobile menu and Escape key
- the other pages, bookings, admin, databases and Cloudflare configuration, which are untouched

## Hypothesized Root Cause

Each cause below was confirmed by reading the current source and the three/R3F/drei internals in `node_modules`. The diagnosis experiments back C1, C2, C4, C5 and C6 with measurements.

1. **C1: `DoubleSide` + `transparent` forces three's two-pass path with per-draw `needsUpdate`.**
   - `HeroVehicle.tune()` sets `m.side = THREE.DoubleSide` on every transparent material. `forceSinglePass` stays `false`.
   - In `renderObject`, three handles this by mutating `side` and setting `needsUpdate = true` around two `renderBufferDirect` calls. Each mutation bumps `material.version`, so `setProgram` re-runs `getProgram` (full `getParameters` plus a string cache key) on every draw.
   - This happens in both scene renders per frame: the reflector's `gl.render(scene, virtualCamera)` in its `useFrame`, and the composer's `RenderPass`.
   - Why the split is order-preserving:
     - `WebGLRenderLists.push` creates one render item per group, with `id: object.id`, the same `z` and the same `renderOrder`.
     - `reversePainterSortStable` compares `groupOrder → renderOrder → z → id`, so the two items of one mesh compare equal.
     - `Array.prototype.sort` is stable, so they stay adjacent in push order: group 0 (BackSide), then group 1 (FrontSide). That is exactly three's internal back-then-front sequence.
   - Rejected alternative: `forceSinglePass = true` changes the image to a single DoubleSide pass.

2. **C2, C3: An unconditional render loop.**
   - R3F's default `frameloop="always"` calls `update()` every rAF. Every `useFrame` reads only `getFrame()`.
   - `damp` approaches the target asymptotically and never reaches it exactly, so even a "has it changed" check would never go quiet. A snap at EPS_SNAP is needed.
   - Covering the canvas only sets CSS `visibility`, and R3F has no notion of it.

3. **C4: The first render compiles and links synchronously.**
   - The first `gl.render` after Suspense resolves calls `getProgram` for about 19 programs and checks `LINK_STATUS` synchronously (2.39 s self time in the production profile).
   - `renderer.compileAsync(scene, camera)` (WebGLRenderer.js ~1515) calls `compile()`, which issues the compile/link calls, then polls `program.isReady()`. With `KHR_parallel_shader_compile` (available in Chrome's ANGLE and GPU process), polling is non-blocking.
   - Program-key caveat: `getParameters` derives `toneMapping` and `outputColorSpace` from `renderer.getRenderTarget()` (WebGLPrograms.js ~121–213). The scene is always rendered into a render target (the composer input buffer and the reflector `fbo1`). Precompiling with the canvas bound (`null`) would therefore compile the wrong variants, and the real ones would then link synchronously at first render.
   - The remaining first-frame cost is texture uploads (2048² bay maps, 22 car textures) and buffer/VAO setup. This is the likely source of the 240–260 ms follow-up task.

4. **C5: Initial-state race.**
   - `const [ready, setReady] = useState(true)` makes `setReady(true)` a no-op, so the Canvas mounts on the very first render with `getTier()` still `'mid'`, giving DPR `min(dpr, 2)` and `antialias: true`.
   - The DPR expression is only re-evaluated on an incidental re-render, the first being `setIntroFinished` at about 3.4 s.
   - `antialias` is a context-creation attribute, so it stays `true` permanently. That is why the reference look is "DPR 1 + antialias true" on mobile.

5. **C6: Shadow maps auto-update with nothing to draw.**
   - `WebGLShadowMap.render` runs whenever `autoUpdate` is true and returns early only on `autoUpdate === false && needsUpdate === false` (WebGLShadowMap.js ~95).
   - No mesh sets `castShadow`, so every pass clears to far depth. Light positions are constants; the timeline changes only intensities, which do not enter the depth maps.
   - Context restore: `onContextRestore` keeps the `autoUpdate` and `needsUpdate` flags but recreates GPU resources. A frozen map would come back empty unless `needsUpdate` is set again.
   - The reflector temporarily sets `autoUpdate = false` and restores it afterwards. So with `needsUpdate = true`, the refresh happens during whichever scene render comes first in the frame. The result is identical, because shadow maps depend only on lights and casters, and the hidden floor is not a caster.

6. **C7, C8, C9: Incidental per-frame costs and loop topology.**
   - In `HeroVehicle`'s anchor loop, `nodeMapping` names (for example `amgprojone_door_L`) do not exist in the GLB, whose nodes are suffixed (`_28`). So `restPoses` is empty, and the loop's only effect is 119 template strings per frame.
   - **This must stay a no-op.** "Fixing" the names would change the visuals.
   - Each `gsap.ticker.add` is called from a React `useEffect`, and React runs child effects before parent effects. The resulting tick order is Navbar → ProgressBar → HUD → Lenis, with R3F in its own rAF.

7. **C10: The preset path is hard-wired to a CDN.**
   - `useEnvironment` maps `preset: 'warehouse'` to `files = 'empty_warehouse_01_1k.hdr'` and `path = CUBEMAP_ROOT` (raw.githack.com, pinned commit `456060a2…`).
   - Passing `files="/hdri/empty_warehouse_01_1k.hdr"` takes the same `RGBELoader` branch, with the same `EquirectangularReflectionMapping` and `srgb-linear` color space.
   - `public/_headers` already has an immutable cache rule for `/hdri/*`.

8. **C11, C12: No lifecycle wiring.**
   - three calls `preventDefault()` on loss and rebuilds on restore, but nothing stops R3F from issuing `render()` while the context is lost.
   - Nothing pauses rendering on `visibilitychange`; rAF throttling is the only thing that does.

## Correctness Properties

Property 1: Bug Condition - Avoidable render work is eliminated

_For any_ runtime situation X where `isBugCondition(X)` holds, the fixed system SHALL satisfy `expectedBehavior` for that sub-condition:

- **C1**: transparent DoubleSide meshes draw back faces then front faces with zero per-draw `needsUpdate`, and mean frame time and long-task count at 4× and 6× CPU are measurably below `out/baseline-perf-*.json`.
- **C2**: the converged, unchanged state renders no 3D frame.
- **C3**: covered or hidden states render no 3D frame.
- **C4**: there is no main-thread task above 250 ms between 0.5 and 3.0 s, and programs are ready before the first visible 3D frame.
- **C5**: `dprTimeline` has exactly one entry.
- **C6**: shadow maps are rendered only on first render and on refresh events (context restore, resize, light change).
- **C7**: none of the listed per-frame waste occurs, and the outputs are unchanged.
- **C8**: no setState is scheduled for an unchanged value, and no `offsetHeight` is read on scroll.
- **C9**: one loop runs in the order scroll → derive → render → ui.
- **C10**: the HDR is fetched same-origin and is byte-identical.
- **C11**: zero render calls happen while the context is lost, and on restore the shadows are re-armed and a fresh frame matches ch7 baseline.
- **C12**: rendering pauses while hidden and resumes with a fresh frame on visible, resize or orientation change.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 2.13**

Property 2: Preservation - Visual output, motion and UI are unchanged

_For any_ runtime situation X where `isBugCondition(X)` does NOT hold, and in particular for any scroll progress p in [0, 1] and any viewport vp in {desktop 1440×900 @1, mobile 393×851 @2.75, landscape 851×393 @2.75}, the fixed system SHALL produce the same result as the original:

- `Image'(p, vp)` matches `Image(p, vp)` within noise floor + 0.05 meanAbs, with luminance equal to 2 decimals
- the same damped scroll trajectory for the same input and frame-interval sequence
- the same intro, HUD, Navbar and progress-bar behavior
- the same asset, material, light, reflector, shadow, post-processing, DPR and antialias configuration
- `npm test`, `npm run check` and `npm run build` still pass

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14, 3.15, 3.16, 3.17**

Property 3: Bug Condition - Side-split preserves material state and draw order

_For any_ transparent material whose `side` is `DoubleSide` and whose `forceSinglePass` is false, with any combination of material properties, and _for any_ indexed or non-indexed geometry without existing groups, `createSideSplitPair` SHALL return `[back, front]` such that:

- both are the same class as the source
- every property except `side`, `uuid`, `id` and `version` is equal to the source's
- `back.side = BackSide` and `front.side = FrontSide`

`createGroupedView` SHALL return a geometry that:

- shares the source's index and attribute objects by reference
- has exactly two groups, `{start: 0, count: N, materialIndex: 0}` and `{start: 0, count: N, materialIndex: 1}`, where N is the index count or the position count
- leaves the source geometry's `groups` unmodified

**Validates: Requirements 2.1, 3.1**

Property 4: Bug Condition - Render gate renders exactly when the image can change

_For any_ sequence of ticks with arbitrary target changes, frame intervals dt in (0, 0.25] s, `invalidate(reason)` calls, and pause/resume events (`covered`, `hidden`, `contextLost`, `notWarm`), the render gate SHALL:

- request a render on a tick if and only if no pause reason is active AND (the dirty flag is set OR `stepScroll` changed `current`)
- clear the dirty flag after the render
- request a render on the first tick after the last pause reason is removed

In addition, `stepScroll(current, target, 5, dt)` SHALL:

- equal `damp(current, target, 5, dt)` whenever `|damp(...) - target| > EPS_SNAP`
- equal `target` exactly otherwise
- never overshoot the target

**Validates: Requirements 2.2, 2.3, 2.4, 2.12, 2.13, 3.10**

Property 5: Preservation - Timeline sampling is unchanged

_For any_ progress value p (including values outside [0, 1], exact key times and chapter boundaries) and _for any_ valid compiled chapter set (the real `CHAPTERS` and randomly generated valid chapters), the optimized `timeline.sample(p)` SHALL be deep-equal, with exact number equality, to the reference (pre-fix) implementation's output, including the key order of `values`.

**Validates: Requirements 2.8, 3.9**

Property 6: Preservation - Change-guarded writes produce the same final state

_For any_ sequence of HUD chapter states (`opacity`, `transform`, `isVisible` per chapter), React-tracked scroll booleans and FOV/aspect pairs, the change-guarded implementations SHALL produce the same final state as the unguarded originals:

- element styles
- React state values
- `camera.projectionMatrix`

They SHALL also perform a write, `setState` or `updateProjectionMatrix` only when the value differs from the last written one. Anchor bindings built once SHALL produce the same node transforms as the per-frame original for any Frame.

**Validates: Requirements 2.8, 2.9, 3.9, 3.11**

## Fix Implementation

### Changes Required

The changes are listed in diagnosis-plan order. Each heading is one commit. Line numbers refer to the current files.

---

#### Change 1: Tier/DPR race (diagnosis step 1)

**Files**: `src/lib/DeviceTier.ts`, `src/components/ExperienceRoot.tsx`

**Specific Changes**:
1. **Synchronous mobile resolution**: Add `getSyncTier(): Tier | null` to `DeviceTier.ts`.
   - It runs the existing UA regex synchronously. For a mobile UA it sets the module `tier = 'low'` and `isMobile = true` and returns `'low'`; otherwise it returns `null`.
   - `detectTier()` is unchanged in rules and timeout. It returns the cached `tier` when already set.
2. **Pure canvas config**: Add `resolveCanvasConfig(tier: Tier, devicePixelRatio: number): { dpr: number; antialias: true }`.
   - It returns `dpr = tier === 'low' ? 1 : Math.min(devicePixelRatio || 1, 2)` and `antialias: true`.
   - The antialias value is constant on purpose: it equals F's effective value on every device (see root cause 4). It is decoupled from tier so that resolving the race does not silently turn MSAA off.
3. **Mount with the final config**: In `ExperienceRoot`, replace `const [ready, setReady] = useState(true)` with `const [canvasConfig, setCanvasConfig] = useState(() => { const t = getSyncTier(); return t ? resolveCanvasConfig(t, window.devicePixelRatio) : null; })`.
   - On desktop (`null`), the mount effect awaits `detectTier()` (bounded by its existing 1 s timeout) and then calls `setCanvasConfig(resolveCanvasConfig(tier, devicePixelRatio))`.
   - The Canvas renders only when `canvasConfig !== null`. The wait is invisible because the intro overlay covers the screen for 3 s.
4. **Stable DPR**: `dpr` and `gl.antialias` are read from `canvasConfig` and never from `getTier()` during render. Incidental re-renders, including `setIntroFinished`, can no longer change them.
   - On `resize`, the same formula is re-evaluated, and `setCanvasConfig` is called only if the DPR value differs. That happens only on zoom or a monitor change, which F also follows on its next re-render.
5. **Early HDR fetch (optional, neutral)**: Call `useEnvironment.preload({ files: HDR_URL })` at module level, next to the existing `useGLTF.preload` calls. The desktop mount delay then does not delay the IBL download.

---

#### Change 2 (+4): Single deterministic ticker, ref-guarded state, cached scroll height (diagnosis steps 2 and 4)

**Files**: new `src/lib/frameScheduler.ts`; `src/lib/directorState.ts`; `src/components/3d/Director.tsx`; new `src/components/3d/FrameDriver.tsx`; `ExperienceRoot.tsx`; `HUD.tsx`; `Navbar.tsx`; `CinematicProgressBar.tsx`

**Specific Changes**:
1. **Frame scheduler** (`frameScheduler.ts`):
   - `createFrameScheduler(ticker)` exposes `subscribe(phase, cb) → unsubscribe`, with `phase ∈ 'scroll' | 'derive' | 'render' | 'ui'`.
   - `cb(time: number, dtSeconds: number)` is called in fixed phase order, and in subscription order within a phase. Call order is therefore independent of React effect order.
   - The scheduler adds exactly one `gsap.ticker` callback when the first subscriber registers and removes it when the last one leaves. Navbar and HUD keep working if they are ever mounted without `ExperienceRoot`.
   - The default instance is exported as `frameScheduler`. `ticker` is injectable for tests.
   - `dt` is the ticker callback's `deltaTime` argument (ms) divided by 1000, and `lagSmoothing(0)` is kept. That interval is equivalent to R3F's `clock.getDelta()` today: both measure rAF-to-rAF time.
2. **Scroll phase**: `ExperienceRoot` subscribes `(time) => lenis.raf(time * 1000)` to `'scroll'`, replacing its own `gsap.ticker.add`.
   - `lenis.on('scroll', ScrollTrigger.update)` is kept. The `onUpdate` callback that writes `scrollState.target` therefore runs synchronously inside this phase.
3. **Derive phase**: Move the Director logic out of R3F into `directorState.ts` as `stepDirector(dt)`:
   - `scrollState.current = stepScroll(scrollState.current, scrollState.target, 5.0, dt)`, where `stepScroll` is `damp` followed by the EPS_SNAP snap (the snap is part of Change 5; in this commit `stepScroll` is plain `damp`)
   - `setFrame(timeline.sample(scrollState.current))`, only when `current` changed since the last sample, so a converged state keeps the same Frame reference
   - `Director.tsx` becomes a thin component that subscribes `stepDirector` to `'derive'` in an effect, so it keeps its place in the tree. It runs every tick even while the 3D scene is paused, so HUD and progress bar never read a stale Frame and re-entry starts from an up-to-date `current`.
4. **Render phase**:
   - `<Canvas frameloop="never">`.
   - New `FrameDriver.tsx`, mounted first inside `<Canvas>`, reads `advance` via `useThree((s) => s.advance)` and subscribes to `'render'`. Each tick it calls `advance(virtualTime)`, where `virtualTime += dt`, so R3F's `delta` (consumed only by the composer now) equals the frame interval.
   - In this commit it advances every tick, which is behavior-equivalent to `"always"`. Change 5 adds the gate.
   - The R3F `useFrame` subscription order inside the canvas is preserved: CameraManager, then the Suspense children (Environment, reflector, HeroVehicle), then the composer at priority 1. The reflector therefore still reads the camera already updated for this frame.
5. **UI phase**: HUD, Navbar and CinematicProgressBar replace `gsap.ticker.add(tick)` with `frameScheduler.subscribe('ui', tick)`. Their tick bodies are unchanged; the HUD body changes in Change 3e. The progress bar keeps its own `performance.now()` dt, so the sparkle timing is unchanged.
6. **Ref-guarded setState**:
   - A tiny `createChangeGuard<T>(initial)` returns `(next) => boolean`, true only if `next !== last`.
   - It wraps `setHeroTransitioning`, `setHeroComplete`, `setIsScrolled` and `setIsCompletelyCovered`. The guards are seeded with the initial `useState` values, and the thresholds are unchanged.
7. **Cached scroll height**: A `ResizeObserver` on `#scroll-container` (plus `orientationchange`) stores `triggerHeightRef.current = el.offsetHeight`. `handleScroll` reads only `window.scrollY` and the ref.
   - `handleScroll` also sets `coveredRef.current` synchronously, which the render gate reads in Change 5, before it calls the guarded `setIsCompletelyCovered` (which drives the CSS `visibility` exactly as today).

---

#### Change 3: Remove per-frame renderer churn and allocations (diagnosis step 3, highest impact)

**3a. Side-split materials**

**Files**: new `src/components/3d/materialSplit.ts`; `src/components/3d/HeroVehicle.tsx`

**Specific Changes**:
1. **Pure helpers** in `materialSplit.ts`:
   - `tuneTransparent(m)`: applies today's tune exactly: `side = DoubleSide`, `depthWrite = false`, `depthTest = true`, for `m.transparent` only. It is kept as the single definition of "tuned".
   - `createSideSplitPair(m)`: given a tuned `m`, returns `[b, f]` with `b = m.clone(); b.side = BackSide` and `f = m.clone(); f.side = FrontSide`. `Material.clone()` copies every property, and map textures are shared by reference.
   - `createGroupedView(g)`: returns a new `BufferGeometry` with:
     - `setIndex(g.index)` and every `g.attributes[name]` set by reference (same GPU buffers)
     - `morphAttributes` and `morphTargetsRelative` copied by reference
     - the same `drawRange`, `boundingBox`, `boundingSphere`, `name` and `userData`
     - `addGroup(0, N, 0)` and `addGroup(0, N, 1)`, where `N = g.index ? g.index.count : g.attributes.position.count`
   - `applySideSplit(root)`: traverses meshes and caches pairs per source material (`Map<Material, [Material, Material]>`) and views per source geometry (`Map<BufferGeometry, BufferGeometry>`). It returns `{ meshes, materials, geometries }` for disposal and diagnostics.
     - A mesh is converted only when its material is not an array, `transparent && side === DoubleSide && !forceSinglePass`, and the geometry has no groups.
     - Every other mesh is left unchanged and still goes through three's own two-pass path. That fallback is correct, just not optimized.
2. **HeroVehicle integration**: The `useMemo` that clones the scene now also prepares it:
   - `clone = scene.clone()`, then traverse: `renderOrder = 1`, and `tuneTransparent` applied to a clone of each transparent material rather than the cached one, then `applySideSplit(clone)`.
   - This runs before the first commit, so no frame can ever render the un-split state. It no longer mutates materials shared with the `useGLTF` cache. The only consumer of those, `MaterialDiagnostics`, reads `opacity` and `transparent`, which are unchanged.
   - The source geometry from the cache is never mutated.
3. **Disposal**: On unmount (an effect cleanup), dispose the cloned pair materials and the grouped views.
   - `geometry.dispose()` also frees the shared attribute buffers on the GPU. three re-uploads them on demand if the cached scene is used again, so this is correct and leak-free (it releases the VAOs).
   - Shared textures are never disposed.

**3b. HeroVehicle anchor precompute**

**File**: `HeroVehicle.tsx` (pure helper `buildAnchorBindings` in `src/experience/rig/anchorBindings.ts`)

1. Once per `clonedScene`, build `bindings: { id, keys: [7 precomputed channel keys], nodes: [{ node, rest }] }[]`, only for anchors whose mapped nodes exist (same `getObjectByName` lookup and the same rest-pose capture as today).
2. `useFrame` iterates `bindings`, reads the 7 precomputed keys, keeps the identical "all seven zero → continue" rule, and applies the identical transform math.
   - Bindings are empty with today's GLB, so the loop body is skipped entirely. **The `nodeMapping` names are not changed**, because matching them to the GLB would start animating parts and change the visuals.
3. The `rig.*` block is unchanged.

**3c. Timeline sampling allocations**

**File**: `src/experience/core/timeline.ts`

1. At compile time, build `trackList: { channel, keys, times: number[] }[]` in `tracks` Map insertion order, so the key order of `values` is preserved.
2. `sample()` iterates `trackList` and uses the precomputed `times` instead of `keys.map((k) => k.t)`.
3. Reuse one compile-scoped `Float64Array(CAM_DIM)` scratch buffer for the Hermite output (`out`).
4. `sample()` still returns a fresh `Frame` with fresh `camera.pos`/`look` tuples, `values` and `overlays`. Consumers and tests may hold references, and aliasing would be a behavior change. Fresh allocation now happens only when `current` changed (Change 2, derive phase).
5. No arithmetic is changed: the same functions are called with the same operands, in the same order.

**3d. Conditional projection update**

**File**: `src/components/3d/CameraManager.tsx`

1. Extract the FOV adjustment into a pure `adjustFovForAspect(baseFov, aspect)` with the identical math (exported for tests).
2. Keep `lastFov` and `lastAspect` refs, and call `camera.updateProjectionMatrix()` only if `targetFov !== lastFov || camera.aspect !== lastAspect`.
   - R3F updates `camera.aspect` (and the projection) itself on resize, so including `camera.aspect` in the check also covers resize.
3. `position.set` and `lookAt` stay unconditional, because they are cheap.

**3e. HUD write-on-change**

**Files**: `src/components/HUD.tsx`; pure helper in `src/lib/chapterTransitions.ts` (`styleForChapterState` and `diffStyle`)

1. Early return when `getFrame()` returns the same reference as on the previous tick (converged state).
2. Per chapter element, keep `last = { opacity, transform, visibility, pointerEvents }` strings and write only the properties that differ. The computed values come from the unchanged `getChapterAnimationState`, with the same `toFixed(3)` formatting.
3. Initialize `last` from what F writes on its first tick (all `undefined`), so the first tick writes all four properties for every chapter, exactly like F.

---

#### Change 5: Demand rendering with explicit invalidation (diagnosis step 5)

**Files**: new `src/lib/renderGate.ts`; `src/lib/progress.ts` (adds `stepScroll` and `EPS_SNAP`); `FrameDriver.tsx`; `directorState.ts`; `ExperienceRoot.tsx`

**Specific Changes**:
1. **`stepScroll`**: `stepScroll(current, target, lambda, dt) = (n = damp(current, target, lambda, dt), |n − target| <= EPS_SNAP ? target : n)`. `damp` itself is unchanged.
2. **Render gate** (`createRenderGate()`, pure, no DOM):
   - `invalidate(reason)` sets `dirty = true` and records `reason` for diagnostics.
   - `pause(reason)` and `resume(reason)` maintain the set of active pause reasons. `resume` invalidates when the set becomes empty.
   - `shouldRender(currentChanged) = paused.size === 0 && (dirty || currentChanged)`.
   - `markRendered()` clears `dirty`.
3. **Render phase**: `FrameDriver` renders `if (gate.shouldRender(directorChangedThisTick)) { advance(virtualTime += dt); gate.markRendered(); }`. `virtualTime` advances only by the frame dt of rendered ticks, and `delta` is only consumed by the composer, which does nothing time-based.
4. **Invalidation sources** (requirement 2.3), each wired to `gate.invalidate(reason)`:
   - Scroll target or smoothed value: implicit, because the Director reports `currentChanged`. This covers Lenis, the progress-bar seek, `scrollToSite`, anchors and the DebugPanel scrubber, which all go through `scrollState.target`.
   - Viewport resize or orientation change: `FrameDriver` subscribes to `useThree((s) => s.size)` and `useThree((s) => s.viewport.dpr)` in a `useEffect`, after R3F has resized the renderer and composer, and also listens to `orientationchange` / `screen.orientation.change`.
   - Asset or loading resolution: when `SceneWarmup` completes (Change 6), it calls `gate.resume('notWarm')`.
   - DPR application: the same `viewport.dpr` subscription.
   - Context restore: Change 10.
   - Re-entry from covered: `coveredRef` transitions set in `handleScroll` call `gate.pause('covered')` / `gate.resume('covered')` synchronously. The fresh frame is drawn on the next tick, before or at the same time as the React commit that flips `visibility` back to `visible`.
   - Page visible again: Change 10.
5. **Initial state**: `paused = { 'notWarm' }` until the warm-up completes. To match F's pre-asset look (an opaque canvas cleared to black behind the intro overlay), `FrameDriver` performs one `advance` on mount before the gate takes over.
6. **Not gated**: HUD, Navbar and ProgressBar run every tick in `'ui'`, as today. The idle sparkle is unchanged.

---

#### Change 6: Asset loading and shader warm-up (diagnosis step 6)

**6a. Shader precompile behind the intro overlay**

**Files**: new `src/components/3d/SceneWarmup.tsx`; `ExperienceRoot.tsx`

1. `<SceneWarmup />` is the **last child inside `<Suspense>`**, after `<Environment />` and `<HeroVehicle />`.
   - Its `useEffect` runs after the layout effects that attach `scene.environment`, `background` and `fog`, and after HeroVehicle's prepared clone has been committed.
2. **Steps**:
   1. `const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType })`.
   2. `const prev = gl.getRenderTarget(); gl.setRenderTarget(rt)`. This compiles the render-target program variants (`NoToneMapping`, working color space) that the composer `RenderPass` and the reflector actually use.
   3. `await gl.compileAsync(scene, camera)`.
   4. `gl.setRenderTarget(prev)`, then `rt.dispose()`.
3. **Optional texture pre-upload**, only if the startup harness still shows a task above 250 ms in 0.5–3.0 s after 6a: iterate the unique textures in the scene and call `gl.initTexture(tex)` one at a time, yielding between them (`setTimeout(0)`). This spreads the 2048² uploads across tasks. It is visually neutral.
4. **On completion** (or on rejection, so a failure never blocks the scene): `gl.shadowMap.needsUpdate = true` (Change 7), then `gate.resume('notWarm')`. The first 3D frame then renders with every scene program linked.
   - If the intro overlay is still up, which is the normal case, that frame is hidden behind it, as F's frames are today.
   - If assets arrive after the intro, the canvas stays at its pre-asset state slightly longer instead of janking. That matches F's pre-asset look.
5. **Verification hook**: In the harness, `renderer.info.programs.length` must not grow on the first rendered frame after warm-up, except for postprocessing's own fullscreen materials, which are not in the scene graph.
6. **Limitation**: Without `KHR_parallel_shader_compile`, three's readiness check still blocks once, in one task. Chrome exposes the extension on desktop and Android, but this must be confirmed on the Redmi.

**6b. Self-hosted HDR**

**Files**: new `public/hdri/empty_warehouse_01_1k.hdr`; `src/components/3d/Environment.tsx`

1. **Licence check first**: "Empty Warehouse 01" by Poly Haven is CC0. Confirm it on polyhaven.com before copying. If it cannot be confirmed, stop and ask the user.
2. Copy the file byte-for-byte from the exact pinned URL drei uses (`https://raw.githack.com/pmndrs/drei-assets/456060a26bbeb8fdf79326f224b6d99b8bcce736/hdri/empty_warehouse_01_1k.hdr`). Record the SHA-256 of both files and require them to be equal.
3. Change `<DreiEnvironment preset="warehouse" />` to `<DreiEnvironment files="/hdri/empty_warehouse_01_1k.hdr" />`. This uses the same loader, mapping and color space. The file stays inside the same `<Suspense>`, so the first frame still has IBL; splitting the boundary would change the first frames.
4. Optional: `useEnvironment.preload({ files })` at module level (see Change 1.5).

**6c. Bay texture GPU sharing (verify, then fix only if needed)**

**File**: `Environment.tsx` (only if needed)

1. `Texture.clone()` shares `source`. three's `WebGLTextures` keys uploads by source and sampler-param cache key; `repeat` is a uniform and not part of that key. The 4 concrete clones and 3 floor clones therefore *should* share uploads already.
2. Measure `renderer.info.memory.textures` and the per-`Source` upload count in the harness.
3. Only if duplicates are found, make the clone parameters identical across surfaces (`wrapS/T`, `colorSpace`, filters), so that only `repeat` differs. No resolution or repeat changes.

---

#### Change 7: Freeze shadow maps (diagnosis step 7)

**Files**: `FrameDriver.tsx` (or a small `useShadowFreeze` hook in `src/components/3d/`)

1. On mount: `gl.shadowMap.autoUpdate = false; gl.shadowMap.needsUpdate = true`. `gl.shadowMap.enabled` and `type` (PCF) are untouched. The `castShadow`, `shadow-mapSize` and `shadow-bias` props in `Environment.tsx` are untouched.
2. **Re-arm** (`needsUpdate = true`, then `gate.invalidate('shadow')`) on:
   - warm-up completion (scene graph complete)
   - `webglcontextrestored`. This commit registers its own listener, so it does not depend on Change 10.
   - R3F size or DPR change
   - an exported `requestShadowRefresh()`, for any future code that moves a shadow-casting light or adds a caster. Today, light positions are constants and the timeline changes only intensities, which do not affect depth maps.
3. The reflector's temporary `autoUpdate = false` / restore remains compatible. A pending refresh is consumed by the first scene render of the frame and produces identical maps (root cause 5).

---

#### Change 8 (evaluation only): Canvas antialias

`antialias` stays `true` (Change 1). As a separate, optional experiment, `antialias: false` may be evaluated. It is adopted only if all 33 matched screenshots are within the noise floor; otherwise it is dropped. It is **not part of the default plan**.

---

#### Change 10: Lifecycle (diagnosis step 10)

**File**: `FrameDriver.tsx`

1. `gl.domElement` `webglcontextlost` → `gate.pause('contextLost')`. three already calls `preventDefault()`.
2. `webglcontextrestored` → re-run the warm-up (Change 6a) so that the program rebuild after restore is also non-blocking. Then re-arm shadows and call `gate.resume('contextLost')`.
3. `document` `visibilitychange`: when hidden → `gate.pause('hidden')`; when visible → `gate.resume('hidden')`, which invalidates.
   - The first tick after return has a large `dt` because of `lagSmoothing(0)`, exactly as F's R3F clock does. `scrollState.target` cannot change while hidden and `current` was already converged, so there is no visible jump beyond today's damping behavior.
4. `resize`, `orientationchange` and `screen.orientation` `change` → `gate.invalidate('resize')`. R3F's own measure resizes the renderer and composer. Change 2.7 re-measures the scroll container height.
5. All listeners are removed on unmount.

---

### Change Dependencies and Reversibility

| Change | Depends on | Revert note |
|---|---|---|
| 1 Tier/DPR | — | Independent |
| 2+4 Ticker | — | Revert after 5 and 10 (they plug into `FrameDriver`) |
| 3a–3e | — | Each sub-change is independent |
| 5 Demand rendering | 2+4 | Revert before 2+4 |
| 6a Warm-up | 5 (resumes `notWarm`); works without 5 if it only gates the first render | Independent of 6b and 6c |
| 6b HDR | — | Independent |
| 6c Texture sharing | — | Only if needed; independent |
| 7 Shadow freeze | — | Has its own restore listener; independent |
| 10 Lifecycle | 2+4, 5 | Revert before 5 |

Each commit must pass `npm test`, `npm run check`, `npm run build` and the matched screenshot diff before the next one starts (diagnosis §3).

### Visual Trade-offs Not Implemented

None of these is applied. Each needs explicit user approval and its own screenshot review.

| # | Trade-off | Why it is not neutral |
|---|---|---|
| T1 | Floor reflector resolution (2048² → drawing-buffer sized or 1024) or update cadence (every 2nd frame while scrolling) | A softer reflection, or a reflection lagging by one frame. It is the largest *inferred* GPU cost on Adreno 618 (desktop GPU: 37% of GPU frame time). |
| T2 | Shadow map sizes or count (≈260 MB *inferred* GPU memory) | A shadow-config change; *expected* to be pixel-identical with 0 casters, but it still needs approval and a diff |
| T3 | GLB/texture compression (meshopt, Draco, KTX2/Basis) | Quantization and banding or detail loss |
| T4 | Composer MSAA count (8 → 4 on mobile) | More aliased edges |
| T5 | Scroll smoothing (Lenis lerp and damp λ = 5 double smoothing) | Changes motion feel and choreography timing |
| T6 | Tier detection rules (measurement-based tier, GPU-name rules) | May change mobile DPR, and so sharpness |
| T7 | DPR cap below current or adaptive DPR | Visibly less sharp |

## Testing Strategy

### Validation Approach

Validation runs in two phases:

1. On the unfixed code, surface counterexamples for each sub-condition with the existing harness and with new unit tests that encode the expected behavior.
2. After each change, verify the fix (Property 1) and preservation (Property 2) with the same harness against the stored baselines, and with vitest unit and property tests for the pure logic introduced by the fix.

vitest runs in its default node environment (there is no vitest config). `three` materials and geometries work there without WebGL. `fast-check` (^4.10.2) is already a dev dependency. Test files sit next to their modules and follow the existing `describe` / `it` / `expect` style (see `timeline.test.ts`, `chapters.test.ts`).

### Exploratory Bug Condition Checking

**Goal**: Surface counterexamples on F before implementing, and confirm or refute each root cause. If one is refuted, re-hypothesize before changing code.

**Test Plan**: Run the harness on the current build (`npm run build`, then `serve.mjs dist/client 4399`), plus targeted probes in `cdp.mjs`. Most are already captured in `out/baseline-*.json` and only need re-running for confirmation.

**Test Cases**:
1. **C1 per-draw program state**: Count `material.version` increments per frame on transparent car materials (probe: wrap `renderer.renderBufferDirect`). Expect about 270 per frame on F. This fails Property 1.
2. **C2/C3 idle and covered rendering**: Record `renderer.info.render.frame` over 5 s idle at ch1, and over 5 s scrolled fully into the site content. Expect about 300 frames each on F (fails).
3. **C4 compile long task**: `cdp.mjs startup --vps=mobile,desktop --cpu=1,4` shows a task of 2.1–2.4 s inside 0.5–3.0 s (fails).
4. **C5 DPR race**: `dprTimeline` shows two entries on mobile (fails).
5. **C6 shadow passes**: Per frame, `bindFramebuffer` is 44 vs 30 and `clear` 34 vs 21 with `autoUpdate` forced off (fails).
6. **C9 stale HUD**: The probe records the `getFrame()` reference seen by the HUD tick against the Frame used by the render in the same rAF. Expect mismatches on F (fails).
7. **C11 context loss**: `cdp.mjs ctxloss` shows the frame counter rising (+48) during the loss (fails). Also run `ctxloss` with `freezeShadows` applied on F to confirm that an un-re-armed freeze breaks restore. This edge case validates the re-arm requirement.

**Expected Counterexamples**:
- 270 program re-evaluations per frame; render frames > 0 while converged, covered or hidden; a long task > 250 ms in the intro window; two DPR values; 13 shadow passes per frame with 0 casters; the HUD reading the previous Frame; renders during context loss.
- Possible causes if a counterexample does *not* appear as predicted: the profile is attributing cost differently than assumed (re-profile), or a hidden time-based `useFrame` exists. The latter would invalidate the demand-rendering premise: grep `useFrame` and `clock` again and diff idle screenshots taken 1 s apart.

### Fix Checking

**Goal**: Verify that, for all situations where the bug condition holds, F' satisfies the expected behavior.

**Pseudocode:**

```
FOR ALL X WHERE isBugCondition(X) DO
  result := run_F'(X)
  ASSERT expectedBehavior(result)
END FOR

FUNCTION expectedBehavior(result)
  RETURN result.programReevaluationsPerFrame = 0                         -- C1
     AND result.frameMean(4x,6x) < baseline AND result.longTasks(4x,6x) < baseline
     AND (converged AND NOT imageInputsChanged  ⇒ result.rendered3D = false)   -- C2
     AND ((covered OR pageHidden OR contextLost) ⇒ result.rendered3D = false)   -- C3, C11
     AND (imageInputChanged at tick k ⇒ result.rendered3D(k+1) = true)         -- 2.3
     AND result.maxTask(0.5s..3.0s) <= 250ms                                  -- C4
     AND |distinct(result.dprTimeline)| = 1                                   -- C5
     AND result.shadowPasses = 0 unless refreshEvent                          -- C6
     AND result.perFrameWaste = 0 AND outputs unchanged                       -- C7
     AND result.setStateWithoutChange = 0 AND result.offsetHeightReadsOnScroll = 0  -- C8
     AND result.rafLoops = 1 AND result.order = [scroll, derive, render, ui]  -- C9
     AND result.criticalPathOrigins = {self} AND sha256(hdr) = sha256(cdnHdr) -- C10
     AND (restored ⇒ shadowsRearmed AND diff(after, baseline ch7) <= noise)   -- C11
     AND (visible/resize/orientation ⇒ freshFrameRendered)                    -- C12
END FUNCTION
```

### Preservation Checking

**Goal**: Verify that, for all situations where the bug condition does not hold, F' produces the same result as F.

**Pseudocode:**

```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT run_F(X) ≈ run_F'(X)       -- ≈ : identical state, or images within noise floor + 0.05 meanAbs
END FOR
```

**Testing Approach**: Property-based testing is recommended for preservation checking, because:
- it generates many inputs automatically (random progress values, random tick and dt sequences, random material property sets)
- it catches edge cases such as key times, chapter boundaries, values outside [0, 1] and zero-length segments, which hand-picked tests miss
- it gives strong evidence that the refactored pure functions are output-identical to the originals

Image-level preservation cannot be property-tested in node. It is covered by the matched screenshot harness across 11 positions × 3 viewports.

**Test Plan**: First record F's behavior. The reference timeline is a verbatim copy of the current `sample` inside the test file. Baseline screenshots, perf and startup data already exist under `.agents/tasks/perf-3d-intro/`. Then assert F' against them.

**Test Cases**:
1. **Timeline output preservation**: Optimized `sample` vs reference for random p, on the real `CHAPTERS` and on random valid chapters (Property 5).
2. **Material preservation**: The split pair equals the tuned source except for `side` (Property 3). Non-matching meshes are untouched.
3. **Motion preservation**: For random tick and dt sequences, `stepScroll` trajectories equal `damp` trajectories until within EPS_SNAP (Property 4).
4. **UI preservation**: The guarded HUD, `setState` and projection updates reach the same final state as the always-write versions (Property 6).
5. **Visual preservation**: 33 matched screenshots after every change (Integration Tests below).

### Unit Tests

New and extended vitest files:

- `src/lib/DeviceTier.test.ts`
  - `getSyncTier()` with a stubbed Redmi UA returns `'low'`; with a desktop UA it returns `null`.
  - `resolveCanvasConfig` returns `{ dpr: 1, antialias: true }` for `'low'`, and `min(dpr, 2)` for `'mid'`/`'high'` with DPR 1, 1.5, 2.75 and 3.
  - `antialias` is always `true`.
  - `detectTier` rules are unchanged: mobile → `'low'` without importing `detect-gpu`.
- `src/lib/progress.test.ts`
  - `stepScroll` snaps at exactly EPS_SNAP and equals `damp` above it.
  - Convergence happens in a finite number of 60 Hz ticks for target jumps of 1.
- `src/lib/renderGate.test.ts`
  - A converged state with no invalidation → no render.
  - Each listed `invalidate` reason → exactly one render on the next tick, then quiet.
  - Any active pause → no render, even if dirty or changing.
  - The last `resume` → a render.
  - Overlapping pauses (`covered` + `hidden`) need both resumes.
  - The `notWarm` initial state renders nothing until resumed.
- `src/lib/frameScheduler.test.ts`
  - With a fake ticker, the phase order is `scroll → derive → render → ui` regardless of registration order.
  - Order within a phase is stable.
  - The single ticker callback is added on the first subscribe and removed on the last unsubscribe.
  - `dt` is passed in seconds.
- `src/components/3d/materialSplit.test.ts`
  - Pair class, properties and `side`; groups `[0, N, 0]` and `[0, N, 1]` for indexed and non-indexed geometry.
  - Attributes and index are shared by reference; the source `groups` are untouched.
  - Meshes that are opaque, single-sided, have `forceSinglePass` or have existing groups are skipped.
  - A material shared by two meshes yields one cached pair.
  - Dispose releases clones only; textures are untouched.
- `src/experience/core/timeline.test.ts` (extend): exact equality with the reference implementation at every key time, every chapter boundary ± 1e-7, and p ∈ {−5, 0, 1, 9}.
- `src/lib/chapterTransitions.test.ts` (extend)
  - `diffStyle` returns only changed properties.
  - The first call writes all four properties.
  - Formatting is identical to the current `toFixed(3)` and the `translate(...)` strings.
- `src/experience/rig/anchorBindings.test.ts`
  - With the real `nodeMapping` names and a mock scene using GLB-style suffixed names → empty bindings (no-op preserved).
  - With matching names → the same transforms as the original per-frame algorithm.
- `CameraManager` helper test: `adjustFovForAspect` equals the original inline math. The projection update is only requested on an FOV or aspect change.

### Property-Based Tests

All use `fast-check` with `fc.assert(fc.property(...))` and at least 200 runs (1000 for timeline).

- **Timeline equality (Property 5)**:
  - `fc.double({ min: -0.5, max: 1.5, noNaN: true })` combined with `fc.constantFrom(...keyTimes, ...chapterBoundaries)`.
  - `expect(sample(p)).toEqual(referenceSample(p))` with exact numbers, plus `Object.keys(values)` order equality.
  - Run on the real timeline and on generated valid chapter sets: monotonic keys, continuous camera boundaries, random eases, and random channels drawn from the `Channel` union.
- **Side-split preservation (Property 3)**:
  - Arbitrary `MeshStandardMaterial` / `MeshPhysicalMaterial` with random `color`, `opacity`, `roughness`, `metalness`, `emissive`, `emissiveIntensity`, `alphaTest`, `blending`, `name`, `userData` and optional placeholder textures, tuned with `tuneTransparent`.
  - Arbitrary geometry sizes, indexed or not.
  - Assert property equality via `toJSON()` with `side` and `uuid` removed, plus texture identity, the group ranges and the source-geometry immutability.
- **Render gate and convergence (Property 4)**:
  - Random command sequences (`tick(dt)`, `setTarget(x)`, `invalidate(r)`, `pause(r)`, `resume(r)`) using `fc.commands` or arrays of tagged records.
  - Model-based check against a simple oracle: render iff no pause and (dirty or changed).
  - Additional invariants: `stepScroll` never overshoots; under any continuous ≥ 30 Hz tick stream it converges within a finite bound; and once converged with no input, the render count stays constant.
- **Guarded writes (Property 6)**:
  - Random sequences of chapter states and scroll booleans. The final element styles and React-state values equal those of the always-write version, and the write count equals the number of value changes.
  - Random (fov, aspect) sequences: the projection matrix after each step equals the always-update version.
- **Scheduler order**: Random registration permutations across phases → call order sorted by phase, stable within a phase.

### Integration Tests

These are the harness validation from diagnosis §5. All results are **desktop simulation**. Run them after each change, and in full after the last one.

1. `npm test` (all files pass; count > 239), `npm run check` (0 errors, 0 warnings), `npm run build`.
2. Start `node .agents/tasks/perf-3d-intro/serve.mjs <abs>\dist\client 4399` in the background and stop it afterwards. Do not touch the pre-existing `astro dev` on :4321.
3. **Screens**:
   - `node cdp.mjs screens --vps=desktop,mobile,landscape --out=<task dir> --tag=after`
   - `node pngdiff.mjs baseline-screens\<vp> after-screens\<vp>`, with `--maskBottomPx=90` for desktop
   - Every file must be within noise floor + 0.05 meanAbs, with luminance equal to 2 decimals.
   - Run without `split`/`freeze` harness flags. `P.applySplit` becomes a no-op on F' because no transparent DoubleSide material remains.
4. **Perf**:
   - `node cdp.mjs perf --vps=mobile --cpu=1,4,6 --tag=after` and `--vps=desktop --cpu=1,4`
   - Compare against `out/baseline-perf-*.json`: frame mean, p95, >33 ms and >50 ms counts, long tasks, LoAF blocking, script time.
   - Scenarios: idle ch1, slow scroll at 400 px/s, fast scroll at 3000 px/s, 3× full down/up, idle ch7, idle at the hero/site transition.
   - Additionally record `renderer.info.render.frame` deltas: about 0 while idle or fully covered, and > 0 during scroll and partial cover.
5. **Startup**:
   - `node cdp.mjs startup --vps=mobile,desktop --cpu=1,4 --tag=after`
   - Expect no task above 250 ms in 0.5–3.0 s and a single `dprTimeline` value.
   - `info.programs.length` must not grow at the first post-warm-up frame (scene programs).
6. **Context loss**: `node cdp.mjs ctxloss`. Expect a frame counter delta of 0 during the loss, and an after-restore image that matches baseline ch7 within the noise floor (with shadows frozen).
7. **Lifecycle and invalidation probes** (small `cdp.mjs` additions):
   - Resize 393×851 → 851×393 → back: an orientation-change screenshot matches the landscape/mobile baselines.
   - `Page.setWebLifecycleState hidden/active`, or an emulated `visibilitychange`: no renders while hidden, and a fresh frame on return.
   - Scroll into the site and back: the re-entry frame matches the ch9-late baseline.
   - Idle screenshots taken 1 s apart are identical.
8. **Network**: The startup trace shows no request to `raw.githack.com`. The HDR is served from `/hdri/` with the immutable cache header, and its SHA-256 matches the recorded CDN hash.
9. **Shadows**: Per-frame `bindFramebuffer` and `clear` counts equal the "freeze" counts (30 / 21) outside refresh events. `gl.shadowMap.enabled === true` and the type is PCF.

**Real-device measurement (manual user step, labeled separately)**

The harness cannot throttle the GPU, so it cannot show Adreno 618 behavior. The user runs this step:

- Connect a Redmi Note 9 Pro over USB.
- Run `adb forward tcp:9222 localabstract:chrome_devtools_remote` and point `cdp.mjs` at that port (a small change to `launch()`).
- Collect the same frame-interval, long-task and LoAF stats and the same 11 screenshots, in portrait and landscape, before and after.
- Also confirm that `KHR_parallel_shader_compile` is present.
- Repeat on a mid-range Android device.

These numbers must be reported as **device measurements**, kept separate from the desktop-simulation results. No phone FPS figure may be claimed without them.
