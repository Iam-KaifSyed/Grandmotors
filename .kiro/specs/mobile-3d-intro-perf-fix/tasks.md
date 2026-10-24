# Implementation Plan

## Overview

This plan follows the bug condition methodology: exploration tests (task 1) and preservation tests (task 2) run on unfixed code first. Then each design change lands as its own reversible step with a verification gate, in the design's order: 1, 2+4, 3a–3e, 5, 6a–6c, 7, 10 and the 8 evaluation. A final harness run and report close the plan.

Conventions for every task below:

- Tests use vitest (node environment, no config file) and `fast-check` (already a devDependency, `^4.10.2`; no install task needed). Test files sit next to their modules in the existing `describe` / `it` / `expect` style. Property tests use `fc.assert(fc.property(...))` with at least 200 runs (1000 for the timeline).
- All perf figures are **desktop simulation** (CDP CPU throttling). No phone FPS claims anywhere.
- **Verification gate** (referenced as "run the verification gate"):
  1. `npm test`, `npm run check` (0 errors, 0 warnings), `npm run build`
  2. Start `node .agents/tasks/perf-3d-intro/serve.mjs <abs>\dist\client 4399` as a background process. Do not touch any `astro dev` already on :4321.
  3. `node .agents/tasks/perf-3d-intro/cdp.mjs screens --vps=desktop,mobile,landscape --out=.agents/tasks/perf-3d-intro --tag=after-<change>`
  4. `node .agents/tasks/perf-3d-intro/pngdiff.mjs baseline-screens\<vp> after-<change>-screens\<vp>` per viewport, with `--maskBottomPx=90` for desktop
  5. Stop the background server.
  6. Every one of the 33 files must be within the diagnosis §5 noise floor + 0.05 meanAbs, with luminance equal to 2 decimals. **If any file exceeds the bound, STOP and report the file, the numbers and the change to the user. Do not adjust any visual setting to make a diff pass.**
- Each change stays a focused, independently revertible unit (local only; no push, no deployment). Revert order follows the design's Change Dependencies table.
- Out of scope: deployment, remote commits, other pages, bookings, admin, databases, Cloudflare config, and trade-offs T1–T7.

## Tasks

- [ ] 1. Write bug condition exploration tests
  - **Property 1: Bug Condition** - Avoidable render work is eliminated
  - **CRITICAL**: These tests MUST FAIL on unfixed code (F, commit `d7e2df2`). Failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: The tests encode the expected behavior and will validate the fix when they pass after implementation
  - **GOAL**: Surface counterexamples for sub-conditions C1–C12 of `isBugCondition(X)` from the design
  - **Scoped PBT Approach**: The bugs are deterministic, so scope each property to the concrete failing cases
  - Node part: create `src/lib/bugCondition.exploration.test.ts` (vitest + fast-check)
    - C2 convergence: for `fc.double({ min: -1, max: 1 })` target jumps from `current = 0`, step at 60 Hz (`dt = 1/60`) for 3 s with `progress.stepScroll ?? progress.damp` and λ = 5. Assert `current === target` exactly and no overshoot (expectedBehavior: snap at EPS_SNAP). On F, `damp` never reaches the target in 3 s
    - C5 sync tier: stub a Redmi Note 9 Pro UA on `globalThis.navigator` and import `DeviceTier` fresh (`vi.resetModules`). Assert `(getSyncTier?.() ?? getTier()) === 'low'` and that the resolved mount DPR for devicePixelRatio 2.75 is 1. On F, `getTier()` is `'mid'` before `detectTier()` resolves, giving DPR 2
  - Harness part: add a `probe` mode to `.agents/tasks/perf-3d-intro/cdp.mjs` (harness-only; no app code). Run it on the F build (`npm run build`, then serve on 4399 and stop the server afterwards). Record:
    - C1: `material.version` increments per frame on transparent car materials, via a wrapped `renderer.renderBufferDirect`. Expected 0; F ≈ 270
    - C2/C3: `renderer.info.render.frame` delta over 5 s idle at ch1, and over 5 s scrolled fully into the site content. Expected ≈ 0; F ≈ 300 each
    - C6: per-frame `bindFramebuffer` / `clear` counts. Expected 30 / 21 outside refresh events; F 44 / 34
    - C9: the `getFrame()` reference read by the HUD tick vs the Frame rendered in the same rAF. Expected equal; F mismatches
    - C10: requests to `raw.githack.com` in the startup trace. Expected none
  - Re-run existing modes on F to confirm the stored baselines: `startup --vps=mobile,desktop --cpu=1,4` (C4 task of 2.1–2.4 s in 0.5–3.0 s; C5 two `dprTimeline` entries) and `ctxloss` (C11 frame counter +48 during loss)
  - C12 has no app handler on F. Document this by grep (`visibilitychange`, `orientationchange`, `webglcontextlost` in `src/`)
  - **EXPECTED OUTCOME**: The tests FAIL and the probes show the counterexamples. This is correct; it proves the bugs exist
  - Document each counterexample in `.agents/tasks/perf-3d-intro/exploration.md`. If a predicted counterexample does not appear, re-hypothesize before changing code (re-profile, grep `useFrame`/`clock` for hidden time-based work, diff idle screenshots taken 1 s apart)
  - Mark complete when the tests are written and run and the failures are documented
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10, 1.11, 1.12_

- [ ] 2. Write preservation property tests (BEFORE implementing fix)
  - **Property 2: Preservation** - Visual output, motion and UI are unchanged
  - **IMPORTANT**: Follow observation-first methodology. Observe F's behavior for non-bug-condition inputs, then encode it
  - **Property 5: Preservation** - Timeline sampling is unchanged: in `src/experience/core/timeline.test.ts` (extend), add `referenceSample`, a verbatim copy of the current `sample` from `timeline.ts`
    - Property: for `fc.double({ min: -0.5, max: 1.5, noNaN: true })` combined with `fc.constantFrom(...keyTimes, ...chapterBoundaries ± 1e-7)`, and p ∈ {−5, 0, 1, 9}: `sample(p)` deep-equals `referenceSample(p)` with exact numbers, and `Object.keys(values)` order is equal. 1000 runs
    - Run on the real `CHAPTERS` and on generated valid chapter sets: monotonic keys, continuous camera boundaries, random eases, and random channels from the `Channel` union
  - Motion: in `src/lib/progress.test.ts`, for random target and dt ∈ (0, 0.25] sequences, record the `damp` trajectory with λ = 5. Assert the trajectory values that F produces (later compared against `stepScroll` above EPS_SNAP)
  - Tier rules: a mobile UA gives `detectTier()` → `'low'` without importing `detect-gpu`, and the desktop path keeps the 1 s timeout
  - HUD formatting: observe `getChapterAnimationState` output and the written style strings (`toFixed(3)`, `translate(...)`) on F for random progress values. Snapshot them as a property in `src/lib/chapterTransitions.test.ts`
  - FOV math: copy the current inline CameraManager FOV-for-aspect math into the test as the reference, and record its outputs for random (baseFov, aspect) pairs
  - Anchor no-op: build a fixture of the GLB's node names (from `glb-stats.mjs`, suffixed like `_28`). Assert that the real `nodeMapping` names match zero nodes, so the anchor loop is a no-op on F
  - Harness baseline sanity: on the F build, run `cdp.mjs screens` with `--tag=f-recheck` and diff against `baseline-screens` with the gate rules. All 33 files must be within the noise floor, which confirms the harness is reproducible before any change
  - Run the tests on UNFIXED code
  - **EXPECTED OUTCOME**: The tests PASS, confirming the baseline behavior to preserve
  - Mark complete when the tests are written, run and passing on unfixed code
  - _Requirements: 3.1, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.15_

- [x] 3. Change 1: Fix tier/DPR race (diagnosis step 1)

  - [x] 3.1 Add synchronous mobile tier and pure canvas config
    - In `src/lib/DeviceTier.ts`, add `getSyncTier(): Tier | null`, using the existing UA regex. A mobile UA sets module `tier = 'low'` and `isMobile = true`. `detectTier()` rules and timeout are unchanged; it returns the cached tier if already set
    - Add `resolveCanvasConfig(tier, devicePixelRatio)`, returning `{ dpr: tier === 'low' ? 1 : Math.min(devicePixelRatio || 1, 2), antialias: true }`
    - In `ExperienceRoot.tsx`, replace `useState(true)` for `ready` with lazy `canvasConfig` state (sync on mobile; on desktop, await `detectTier()` and then set it). Render `<Canvas>` only when `canvasConfig !== null`. Read `dpr` and `gl.antialias` only from `canvasConfig`. On `resize`, update only if the DPR value differs
    - Optional, neutral: module-level `useEnvironment.preload` next to the `useGLTF.preload` calls (only once Change 6b provides the local URL)
    - _Bug_Condition: C5(X): X.kind = 'load' AND count(distinct dpr IN dprTimeline(X)) > 1_
    - _Expected_Behavior: |distinct(result.dprTimeline)| = 1 (mobile DPR 1; desktop min(dpr, 2), or 1 when tier resolves 'low')_
    - _Preservation: settled DPR and antialias = true unchanged (3.8); tier rules unchanged (3.15)_
    - _Requirements: 2.6, 3.8, 3.15_

  - [x] 3.2 Unit tests for DeviceTier
    - In `src/lib/DeviceTier.test.ts`:
      - `getSyncTier`: Redmi UA → `'low'`; desktop UA → `null`
      - `resolveCanvasConfig` with DPR 1, 1.5, 2.75 and 3 for every tier
      - `antialias` is always `true`
    - _Requirements: 2.6, 3.8, 3.15_

  - [x] 3.3 Verify Change 1
    - Re-run the C5 case of the task 1 exploration test. It must now PASS
    - Run `cdp.mjs startup --vps=mobile,desktop --cpu=1 --tag=after-c1`. `dprTimeline` must have a single entry
    - Run the verification gate (tag `after-c1`). Stop and report if any diff exceeds the bound
    - _Requirements: 2.6, 3.12, 3.13, 3.17_

- [ ] 4. Change 2+4: Single deterministic ticker, ref-guarded setState, cached scroll height (diagnosis steps 2 and 4)

  - [ ] 4.1 Implement the frame scheduler
    - New `src/lib/frameScheduler.ts`: `createFrameScheduler(ticker)` with `subscribe(phase, cb) → unsubscribe` and phases `scroll → derive → render → ui`
      - Fixed phase order, stable within a phase
      - One `gsap.ticker` callback, added on the first subscribe and removed on the last unsubscribe
      - `dt = deltaTime / 1000`
      - Export the default `frameScheduler`; the ticker is injectable for tests
    - Keep `gsap.ticker.lagSmoothing(0)`
    - _Bug_Condition: C9(X): rafLoops(X) > 1 OR NOT orderIs(scroll, derive, render, ui)_
    - _Expected_Behavior: result.rafLoops = 1 AND result.order = [scroll, derive, render, ui]_
    - _Requirements: 2.10, 3.10_

  - [ ] 4.2 Move Director to derive phase and drive R3F from the render phase
    - New `src/lib/directorState.ts` with `stepDirector(dt)`:
      - `scrollState.current = stepScroll(current, target, 5.0, dt)`. In this commit `stepScroll` is plain `damp`; the EPS_SNAP snap comes in Change 5
      - `setFrame(timeline.sample(current))` only when `current` changed
    - `Director.tsx` becomes a thin subscriber to `'derive'`, keeping its place in the tree
    - `<Canvas frameloop="never">`. New `src/components/3d/FrameDriver.tsx`, mounted first inside `<Canvas>`, calls `advance(virtualTime += dt)` every tick in `'render'`
    - Keep R3F `useFrame` order: CameraManager → Suspense children → composer at priority 1
    - `ExperienceRoot` subscribes `lenis.raf(time * 1000)` to `'scroll'`. Keep `lenis.on('scroll', ScrollTrigger.update)` and the Lenis options unchanged
    - HUD, Navbar and CinematicProgressBar switch `gsap.ticker.add` to `frameScheduler.subscribe('ui', tick)` with unchanged tick bodies. The progress bar keeps its `performance.now()` sparkle timing
    - _Bug_Condition: C9(X)_
    - _Expected_Behavior: the HUD reads the Frame that was just rendered_
    - _Preservation: same damping (λ = 5, real frame interval), Lenis config, HUD/Navbar/progress-bar behavior (3.10, 3.11)_
    - _Requirements: 2.10, 3.10, 3.11_

  - [ ] 4.3 Ref-guarded setState and cached scroll height
    - Add `createChangeGuard<T>(initial)`, returning `(next) => boolean` that is true only when `next !== last`
    - Wrap `setHeroTransitioning`, `setHeroComplete`, `setIsScrolled` and `setIsCompletelyCovered`, seeded with the initial `useState` values. Thresholds are unchanged
    - Measure `#scroll-container` with a `ResizeObserver` (plus `orientationchange`) into `triggerHeightRef`. `handleScroll` reads only `window.scrollY` and the ref, and sets `coveredRef.current` synchronously before the guarded setState
    - _Bug_Condition: C8(X): setStateScheduled AND trackedValue unchanged OR layoutRead(X, 'offsetHeight')_
    - _Expected_Behavior: setStateWithoutChange = 0 AND offsetHeightReadsOnScroll = 0_
    - _Preservation: the same CSS visibility toggling and Navbar thresholds (40 px, 0.90 / 0.98 / 0.95 / 0.88)_
    - _Requirements: 2.9, 3.11_

  - [ ] 4.4 Write property tests for scheduler order and change guards
    - **Property 6: Preservation** - Change-guarded writes produce the same final state
    - `src/lib/frameScheduler.test.ts`, using a fake ticker:
      - For random registration permutations across phases, the call order is sorted by phase and stable within a phase
      - Single ticker callback add/remove
      - `dt` is in seconds
    - Change guard property: for random boolean sequences, the final value equals the always-write version, and the setState count equals the number of value changes
    - _Requirements: 2.9, 2.10, 3.11_

  - [ ] 4.5 Verify Change 2+4
    - Re-run the task 2 preservation tests (motion trajectory). They must still PASS
    - Re-run the C9 probe. The HUD and the render must see the same Frame reference
    - Run the verification gate (tag `after-c2`). Stop and report if any diff exceeds the bound
    - _Requirements: 2.10, 3.10, 3.12, 3.13, 3.17_

- [ ] 5. Change 3: Remove per-frame renderer churn and allocations (diagnosis step 3)

  - [x] 5.1 Implement side-split materials (3a)
    - New `src/components/3d/materialSplit.ts`:
      - `tuneTransparent(m)`: today's tune exactly (`side = DoubleSide`, `depthWrite = false`, `depthTest = true`, for `transparent` materials only)
      - `createSideSplitPair(m)`: `[clone with side = BackSide, clone with side = FrontSide]`
      - `createGroupedView(g)`: shares index, attributes and morph attributes by reference; copies drawRange, bounds, name and userData; adds groups `(0, N, 0)` and `(0, N, 1)`
      - `applySideSplit(root)`, with per-material and per-geometry caches. It converts a mesh only when its material is a single material with `transparent && side === DoubleSide && !forceSinglePass` and its geometry has no groups
    - `HeroVehicle.tsx`: in the clone `useMemo`, set `renderOrder = 1`, apply `tuneTransparent` to clones of transparent materials (never mutate the `useGLTF` cache), then `applySideSplit(clone)`, all before the first commit
    - On unmount, dispose the pair materials and grouped views only. Never dispose textures
    - _Bug_Condition: C1(X): rendered3D AND count(transparent DoubleSide meshes) > 0 AND programReevaluationsPerFrame > 0_
    - _Expected_Behavior: programReevaluationsPerFrame = 0, with back-then-front draw order preserved (stable sort, same id/z/renderOrder)_
    - _Preservation: same GLB, same material properties, renderOrder = 1, double-sided appearance (3.1)_
    - _Requirements: 2.1, 3.1_

  - [x] 5.2 Write property test for side-split
    - **Property 3: Bug Condition** - Side-split preserves material state and draw order
    - `src/components/3d/materialSplit.test.ts`:
      - Arbitrary `MeshStandardMaterial` / `MeshPhysicalMaterial` (color, opacity, roughness, metalness, emissive, emissiveIntensity, alphaTest, blending, name, userData, optional placeholder textures), tuned with `tuneTransparent`
      - Assert same class; `toJSON()` equal with `side` and `uuid` removed; texture identity; `back.side = BackSide` and `front.side = FrontSide`
      - Arbitrary indexed and non-indexed geometries: shared index and attributes by reference; exactly the groups `[0, N, 0]` and `[0, N, 1]`; source `groups` unmodified
      - Skip cases: opaque, single-sided, `forceSinglePass` and pre-grouped meshes are untouched. A material shared by two meshes yields one cached pair. Dispose releases clones only
    - _Requirements: 2.1, 3.1_

  - [x] 5.3 Verify 3a
    - Re-run the C1 probe. Expect 0 `material.version` increments per frame
    - Run `cdp.mjs perf --vps=mobile --cpu=4,6 --tag=after-c3a`. Frame mean and long tasks must be below `out/baseline-perf-*.json` (desktop simulation)
    - Run the verification gate (tag `after-c3a`) without harness `split`/`freeze` flags. Stop and report if any diff exceeds the bound
    - _Requirements: 2.1, 3.12, 3.13, 3.17_

  - [ ] 5.4 Precompute anchor bindings (3b), which must stay a no-op
    - New `src/experience/rig/anchorBindings.ts`: `buildAnchorBindings(clonedScene, nodeMapping)`, returning `{ id, keys[7], nodes: [{ node, rest }] }[]`. It uses the same `getObjectByName` lookup and rest-pose capture as today
    - `HeroVehicle` `useFrame` iterates `bindings` with the same "all seven zero → continue" rule and the same transform math. Leave the `rig.*` block unchanged
    - **Do NOT change the `nodeMapping` names.** Matching them to the GLB would start animating parts and change the visuals
    - Tests in `src/experience/rig/anchorBindings.test.ts`:
      - The real `nodeMapping` against the suffixed-name fixture → empty bindings
      - Matching names → the same transforms as the original per-frame algorithm for random Frames
    - _Bug_Condition: C7(X): stringsBuiltForStaticAnchors(X) > 0_
    - _Expected_Behavior: 0 strings built per frame, with node transforms unchanged_
    - _Preservation: vehicle choreography unchanged (3.9)_
    - _Requirements: 2.8, 3.9_

  - [ ] 5.5 Remove timeline sampling allocations (3c)
    - In `src/experience/core/timeline.ts`, build `trackList: { channel, keys, times }[]` at compile time in `tracks` Map insertion order. Use the precomputed `times` instead of `keys.map((k) => k.t)`
    - Reuse one compile-scoped `Float64Array(CAM_DIM)` scratch buffer for the Hermite output
    - `sample()` still returns a fresh `Frame`, with fresh `camera.pos`/`look`, `values` and `overlays`. No arithmetic change
    - Re-run **Property 5: Preservation** - Timeline sampling is unchanged (task 2). It must PASS
    - _Bug_Condition: C7(X): arraysAllocatedInChannelSampling(X) > 0_
    - _Expected_Behavior: no per-channel array allocation; output deep-equal to the reference_
    - _Preservation: camera spline, FOV and chapter timing unchanged (3.9)_
    - _Requirements: 2.8, 3.9_

  - [ ] 5.6 Conditional projection update (3d)
    - In `src/components/3d/CameraManager.tsx`, extract and export `adjustFovForAspect(baseFov, aspect)` with identical math
    - Call `updateProjectionMatrix()` only when `targetFov !== lastFov || camera.aspect !== lastAspect`. Keep `position.set` and `lookAt` unconditional
    - **Property 6: Preservation** - Change-guarded writes produce the same final state (projection)
      - `adjustFovForAspect` equals the task 2 reference math
      - For random (fov, aspect) sequences, the projection matrix after each step equals the always-update version
      - The update count equals the number of changes
    - _Bug_Condition: C7(X): projectionMatrixUpdated AND fov/aspect unchanged_
    - _Expected_Behavior: projection updated only on fov/aspect change, with an identical matrix_
    - _Requirements: 2.8, 3.9_

  - [ ] 5.7 HUD write-on-change (3e)
    - In `src/lib/chapterTransitions.ts`, add `styleForChapterState` and `diffStyle`, keeping the `toFixed(3)` and `translate(...)` formatting
    - In `HUD.tsx`, return early when `getFrame()` is the same reference as on the previous tick. Per chapter, write only the changed `opacity`, `transform`, `visibility` and `pointerEvents`. `last` starts as all `undefined`, so the first tick writes all four properties
    - **Property 6: Preservation** - Change-guarded writes produce the same final state (HUD)
      - For random sequences of chapter states, the final element styles equal the always-write version
      - The write count equals the number of value changes
      - The first call writes all four properties
    - _Bug_Condition: C7(X): hudStyleWrites > 0 AND values unchanged_
    - _Expected_Behavior: 0 HUD writes for unchanged values, with the same final styles_
    - _Preservation: HUD chapter transitions and typography unchanged (3.11)_
    - _Requirements: 2.8, 3.11_

  - [ ] 5.8 Verify 3b–3e
    - Re-run the task 2 preservation tests. They must PASS
    - Run the verification gate (tag `after-c3e`). Stop and report if any diff exceeds the bound
    - _Requirements: 2.8, 3.9, 3.11, 3.12, 3.13, 3.17_

- [ ] 6. Change 5: Demand rendering with explicit invalidation (diagnosis step 5)

  - [ ] 6.1 Add stepScroll and the render gate
    - In `src/lib/progress.ts`, add `EPS_SNAP = 1e-6` and `stepScroll(current, target, lambda, dt)`: `damp`, then snap to `target` when `|n − target| <= EPS_SNAP`. `damp` itself is unchanged
    - New `src/lib/renderGate.ts`, `createRenderGate()` (pure, no DOM):
      - `invalidate(reason)` sets `dirty`
      - `pause(reason)` / `resume(reason)` maintain a set; the last `resume` invalidates
      - `shouldRender(currentChanged) = paused.size === 0 && (dirty || currentChanged)`
      - `markRendered()` clears `dirty`
    - _Requirements: 2.2, 2.3, 2.4, 3.10_

  - [ ] 6.2 Wire the gate into FrameDriver, Director and ExperienceRoot
    - `directorState` uses `stepScroll` and reports `currentChanged`
    - `FrameDriver` calls `advance(virtualTime += dt)` and `markRendered()` only when `shouldRender(currentChanged)`. It performs one `advance` on mount (the pre-asset black canvas, as in F)
    - Initial pause reasons: `{ 'notWarm' }`. Until Change 6a lands, resume `notWarm` right after the Suspense content commits
    - Invalidate on R3F `size` and `viewport.dpr` changes (in a `useEffect`, after R3F's resize) and on `orientationchange` / `screen.orientation.change`
    - `handleScroll` covered transitions → synchronous `gate.pause('covered')` / `gate.resume('covered')`
    - The HUD, Navbar and ProgressBar `'ui'` phase stays ungated, so the sparkle keeps ticking
    - _Bug_Condition: C2(X) converged AND unchanged AND rendered3D; C3(X) (covered OR pageHidden) AND rendered3D_
    - _Expected_Behavior: no 3D frame when converged/covered/paused; a render on the next tick after any image input change (2.3)_
    - _Preservation: reflector still renders on every rendered frame (3.5); same motion feel (3.10)_
    - _Requirements: 2.2, 2.3, 2.4, 3.5, 3.10_

  - [ ] 6.3 Write property test for the render gate and convergence
    - **Property 4: Bug Condition** - Render gate renders exactly when the image can change
    - In `src/lib/renderGate.test.ts` and `src/lib/progress.test.ts`, use random command sequences (`tick(dt ∈ (0, 0.25])`, `setTarget`, `invalidate`, `pause`, `resume`) checked model-based against the oracle "render iff no pause AND (dirty OR changed)":
      - dirty cleared after a render
      - a render on the first tick after the last resume
      - overlapping pauses need all resumes
      - `notWarm` renders nothing until resumed
    - `stepScroll` equals `damp` when `|damp − target| > EPS_SNAP` and equals `target` otherwise, never overshoots, and converges within a finite bound under ≥ 30 Hz ticks. Once converged with no input, the render count stays constant
    - _Requirements: 2.2, 2.3, 2.4, 2.12, 2.13, 3.10_

  - [ ] 6.4 Verify Change 5
    - Re-run the C2 case of the task 1 exploration test. It must now PASS
    - Re-run the C2/C3 probes: about 0 frames idle at ch1 and fully covered; > 0 while scrolling and partially covered
    - Re-run the task 2 motion preservation test. It must PASS
    - Run the lifecycle/invalidation probes:
      - scroll into the site and back: the re-entry frame matches ch9-late
      - idle screenshots taken 1 s apart are identical
      - resize 393×851 → 851×393 → back matches the landscape/mobile baselines
    - Run the verification gate (tag `after-c5`). Stop and report if any diff exceeds the bound
    - _Requirements: 2.2, 2.3, 2.4, 3.12, 3.13, 3.17_

- [ ] 7. Change 6: Asset loading and shader warm-up (diagnosis step 6)

  - [x] 7.1 Shader precompile bound to a render target (6a)
    - New `src/components/3d/SceneWarmup.tsx`, the last child inside `<Suspense>`. In its `useEffect`:
      1. Create a 1×1 `WebGLRenderTarget` with `HalfFloatType`
      2. `prev = gl.getRenderTarget()`, then `gl.setRenderTarget(rt)`
      3. `await gl.compileAsync(scene, camera)`
      4. Restore `prev` and dispose `rt`
    - On completion, or on rejection, set `gl.shadowMap.needsUpdate = true` and call `gate.resume('notWarm')`. Remove the interim resume added in 6.2
    - Only if the startup harness still shows a task above 250 ms in 0.5–3.0 s: pre-upload unique textures with `gl.initTexture`, yielding with `setTimeout(0)` between textures
    - _Bug_Condition: C4(X): phase = 'intro' AND maxMainThreadTask(0.5s, 3.0s) > 250ms_
    - _Expected_Behavior: maxTask(0.5–3.0 s) <= 250 ms; programs ready before the first visible 3D frame_
    - _Preservation: same intro timeline and first-frame look (3.11)_
    - _Requirements: 2.5, 3.11_

  - [x] 7.2 Verify 6a
    - Run `cdp.mjs startup --vps=mobile,desktop --cpu=1,4 --tag=after-c6a`. Expect no task above 250 ms in 0.5–3.0 s
    - `renderer.info.programs.length` must not grow at the first post-warm-up frame (scene programs only)
    - Record whether `KHR_parallel_shader_compile` is present in the harness. Note that it must be confirmed on the Redmi (manual step)
    - Run the verification gate (tag `after-c6a`). Stop and report if any diff exceeds the bound
    - _Requirements: 2.5, 3.12, 3.13, 3.17_

  - [ ] 7.3 Self-hosted byte-identical HDR (6b)
    - Confirm on polyhaven.com that "Empty Warehouse 01" is CC0. **If it cannot be confirmed, stop and ask the user**
    - Download the HDR from the exact pinned drei URL (`https://raw.githack.com/pmndrs/drei-assets/456060a26bbeb8fdf79326f224b6d99b8bcce736/hdri/empty_warehouse_01_1k.hdr`) to `public/hdri/empty_warehouse_01_1k.hdr`. Record the SHA-256 of the CDN response and of the local file; they must be equal
    - In `Environment.tsx`, change `<DreiEnvironment preset="warehouse" />` to `<DreiEnvironment files="/hdri/empty_warehouse_01_1k.hdr" />`, inside the same `<Suspense>`
    - Optional: module-level `useEnvironment.preload({ files })`
    - Verify:
      - the startup trace has no `raw.githack.com` request (C10 probe)
      - `/hdri/` is served with the immutable cache header from `public/_headers`
      - run the verification gate (tag `after-c6b`). Stop and report if any diff exceeds the bound
    - _Bug_Condition: C10(X): criticalPathOrigins ⊄ {sameOrigin}_
    - _Expected_Behavior: criticalPathOrigins = {self} AND sha256(hdr) = sha256(cdnHdr)_
    - _Preservation: same RGBELoader, mapping and color space (3.16)_
    - _Requirements: 2.11, 3.12, 3.14, 3.16, 3.17_

  - [ ] 7.4 Bay texture GPU sharing (6c), only if measured necessary
    - In the harness, measure `renderer.info.memory.textures` and the per-`Source` upload count
    - If there are no duplicate uploads, record the result and make no code change
    - If duplicates exist, align the clone parameters (`wrapS/T`, `colorSpace`, filters) in `Environment.tsx` so that only `repeat` differs. Make no resolution or repeat change. Then run the verification gate (tag `after-c6c`) and stop and report if any diff exceeds the bound
    - _Preservation: same bay textures, resolutions and per-surface repeats (3.2)_
    - _Requirements: 3.2, 3.12, 3.17_

  - [x] 7.5 Step 4b-A: Start HDR environment-map processing before the title tween (investigate, then implement only if safe)
    - Investigate Option 1 from step4-startup.md: begin the existing HDR environment-map processing (PMREM) before the title reveal, while the intro overlay is fully opaque, without arbitrary delays or hiding the title longer
    - Preserve the exact HDR asset, environment quality, lighting, reflections, bloom, materials, camera choreography and all 9 chapters
    - Isolated and reversible; report alternatives instead of changing assets or rendering quality if unsafe or ineffective
    - _Requirements: 2.5, 3.1, 3.3, 3.11_

  - [ ] 7.6 Step 4b-B: Investigate timeout behavior (investigation only)
    - Explain why the overlay stays past the warm-up and hard timeouts and whether it can safely exit sooner without revealing a broken scene or causing another freeze
    - Keep timeouts bounded; do not claim a timer can interrupt synchronous JavaScript or shader-link work
    - _Requirements: 2.5, 3.11_

  - [ ] 7.7 Step 4b-C: Verify 4b (33-shot suite, npm checks, fault retests)
    - Full 33-shot visual regression, npm test, npm run check, npm run build
    - Retest compile failure, compile hang, HDR request hang, HDR request failure, and context loss/restoration
    - _Requirements: 2.5, 3.12, 3.13, 3.17_

  - [x] 7.8 Prepare isolated production build for physical-phone testing (no source changes)
    - Build the current working tree into an isolated copy and output directory, with a build-id file and a LAN static server script kept under .agents/
    - Do not modify src/, do not touch the dev server on port 4321, do not start the LAN server
    - _Requirements: 3.13, 3.17_

  - [x] 7.9 Step 4c: Bounded mobile intro hold and quiet-wait before late warm-up (implement)
    - Change 1: mobile intro timing profile with hard timeout 3.0 s via a pure selector; desktop INTRO_TIMING unchanged; every timer, pause and completion path uses the selected timing
    - Change 2: intro-done flag in sceneReady plus a pure quiet-wait helper used by SceneWarmup only when the scene mounts after the intro finished (about 250 ms of no wheel/touch/scroll, max 2.5 s)
    - Do not modify DeviceTier, add a loading cue, or touch the envPrecompile prototype or the nine chapters
    - _Requirements: 2.5, 3.11_

  - [ ] 7.10 Verify Step 4c (unit tests, npm checks, 33-shot suite, scenarios, desktop timing)
    - Run the unit tests, npm test, npm run check, npm run build and the 33-shot visual regression suite
    - Test early-ready, late-ready, never-ready, compile failure and hang, and continued scrolling through the quiet-wait timeout; compare desktop overlay timing with the current version
    - _Requirements: 2.5, 3.12, 3.13, 3.17_

- [x] 8. Change 7: Freeze shadow maps (diagnosis step 7)

  - [x] 8.1 Implement the shadow freeze with its own re-arm
    - Add a `useShadowFreeze` hook in `src/components/3d/` (or put the logic in `FrameDriver`). On mount: `gl.shadowMap.autoUpdate = false; gl.shadowMap.needsUpdate = true`. Leave `enabled`, the PCF type, `castShadow`, `shadow-mapSize` and `shadow-bias` untouched
    - Re-arm (`needsUpdate = true`, then `gate.invalidate('shadow')`) on:
      - warm-up completion
      - its **own** `webglcontextrestored` listener
      - R3F size or DPR change
      - an exported `requestShadowRefresh()`
    - _Bug_Condition: C6(X): rendered3D AND shadowPassesRendered > 0 AND NOT shadowInputsChanged_
    - _Expected_Behavior: shadowPasses = 0 unless refreshEvent; shadows enabled_
    - _Preservation: same shadow type, casting lights, map sizes, biases and receivers (3.6)_
    - _Requirements: 2.7, 2.12, 3.6_

  - [x] 8.2 Verify Change 7
    - Re-run the C6 probe: `bindFramebuffer` / `clear` = 30 / 21 per frame outside refresh events; `gl.shadowMap.enabled === true` and the type is PCF
    - Run `cdp.mjs ctxloss`. The after-restore image must match baseline ch7 within the noise floor (shadows re-armed)
    - Run the verification gate (tag `after-c7`). Stop and report if any diff exceeds the bound
    - _Requirements: 2.7, 2.12, 3.6, 3.12, 3.13, 3.17_

- [ ] 9. Change 10: Lifecycle handlers (diagnosis step 10)

  - [ ] 9.1 Implement context-loss, visibility and orientation handling
    - In `FrameDriver.tsx`:
      - `gl.domElement` `webglcontextlost` → `gate.pause('contextLost')`
      - `webglcontextrestored` → re-run the 6a warm-up, re-arm shadows, then `gate.resume('contextLost')`
      - `document` `visibilitychange`: hidden → `gate.pause('hidden')`; visible → `gate.resume('hidden')`
      - `resize`, `orientationchange` and `screen.orientation` `change` → `gate.invalidate('resize')`
      - remove all listeners on unmount
    - _Bug_Condition: C11(X) renderCallsWhileLost > 0 OR restore without re-arm/fresh frame; C12(X) lifecycle event NOT handledByApp_
    - _Expected_Behavior: 0 renders while lost/hidden; on restore, shadows re-armed and a fresh frame matching ch7; on visible/resize/orientation, a fresh frame_
    - _Preservation: no visible jump beyond the existing damping on return (3.10)_
    - _Requirements: 2.12, 2.13, 3.10_

  - [ ] 9.2 Verify Change 10
    - Run `cdp.mjs ctxloss`: frame counter delta 0 during the loss, and the after-restore image matches ch7 within the noise floor
    - Run the hidden/visible probe (`Page.setWebLifecycleState` or an emulated `visibilitychange`): no renders while hidden, and a fresh frame on return
    - Run the orientation probe: matches the landscape/mobile baselines
    - Run the verification gate (tag `after-c10`). Stop and report if any diff exceeds the bound
    - _Requirements: 2.12, 2.13, 3.12, 3.13, 3.17_

- [ ] 10. Change 8: Evaluate canvas antialias (evaluation only, not in default plan)
  - Keep `antialias: true` in the shipped code
  - Optionally build a temporary variant with `antialias: false`, then run `cdp.mjs screens` (tag `eval-aa-off`) and the diff
  - Adopt it only if all 33 files are within the noise floor and the user approves. Otherwise discard the variant and restore `true`
  - Record the result for the final report
  - _Requirements: 3.8, 3.12_

- [ ] 11. Verify fix and preservation across all changes

  - [ ] 11.1 Verify bug condition exploration tests now pass
    - **Property 1: Expected Behavior** - Avoidable render work is eliminated
    - **IMPORTANT**: Re-run the SAME tests and probes from task 1. Do NOT write new tests
    - Re-run `bugCondition.exploration.test.ts` and the C1, C2/C3, C6, C9 and C10 probes, plus `startup` and `ctxloss`
    - **EXPECTED OUTCOME**: All PASS, confirming every sub-condition C1–C12 is fixed
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 2.13_

  - [ ] 11.2 Verify preservation tests still pass
    - **Property 2: Preservation** - Visual output, motion and UI are unchanged
    - **IMPORTANT**: Re-run the SAME tests from task 2 and the Property 3–6 tests. Do NOT write new tests
    - Run the full verification gate (tag `after-final`) for all 33 screenshots
    - **EXPECTED OUTCOME**: All PASS and all diffs are within the noise floor + 0.05 meanAbs, confirming no regressions
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14, 3.15, 3.16, 3.17_

- [ ] 12. Checkpoint - Final harness run and report
  - Ensure `npm test` (count > 239), `npm run check` (0 errors, 0 warnings) and `npm run build` pass
  - Start `serve.mjs` on 4399 in the background and stop it after the runs. Run:
    - `cdp.mjs perf --vps=mobile --cpu=1,4,6 --tag=after` and `--vps=desktop --cpu=1,4 --tag=after`, with the scenarios idle ch1, slow scroll at 400 px/s, fast scroll at 3000 px/s, 3× full down/up, idle ch7 and idle at the hero/site transition
    - `cdp.mjs startup --vps=mobile,desktop --cpu=1,4 --tag=after`. Expect no task above 250 ms in 0.5–3.0 s and a single `dprTimeline` value
    - `cdp.mjs ctxloss`. Expect delta 0 during the loss, and the restore image matches ch7
  - Compare against `out/baseline-*.json`: frame mean, p95, counts above 33 ms and above 50 ms, long tasks, LoAF blocking and script time
  - Write `.agents/tasks/perf-3d-intro/report.md` containing:
    - the root cause (C1–C12)
    - each optimization and why it is visually neutral
    - before/after tables labeled **desktop simulation**
    - confirmation that the visual settings are unchanged: assets, materials, 12 lights, tone mapping/exposure, reflector props, shadows, post-processing, DPR/antialias, choreography and motion
    - the Change 8 antialias evaluation result
    - remaining bottlenecks
    - trade-offs T1–T7, which need explicit user approval
  - State that measurement on the Redmi Note 9 Pro and a mid-range Android device (adb `forward tcp:9222 localabstract:chrome_devtools_remote`, then `cdp.mjs` pointed at that port, portrait and landscape, before and after, plus a `KHR_parallel_shader_compile` check) is a **manual user step**. Make no phone FPS claim without it
  - No deployment and no remote push
  - Ensure all tests pass, ask the user if questions arise

## Notes

- `fast-check` is already in `devDependencies` (`^4.10.2`), so no install task is needed.
- Probes added to `cdp.mjs` are harness-only and live under `.agents/tasks/perf-3d-intro/`. They are not app code.
- Revert order: revert 10 before 5, and 5 before 2+4. Changes 1, 3a–3e, 6b, 6c and 7 revert on their own.
- Real-device numbers (Redmi Note 9 Pro, mid-range Android) are a manual user step and are reported separately from desktop simulation.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1", "2"] },
    { "id": 1, "tasks": ["3.1", "3.2"] },
    { "id": 2, "tasks": ["3.3"] },
    { "id": 3, "tasks": ["4.1", "4.2", "4.3", "4.4"] },
    { "id": 4, "tasks": ["4.5"] },
    { "id": 5, "tasks": ["5.1", "5.2"] },
    { "id": 6, "tasks": ["5.3"] },
    { "id": 7, "tasks": ["5.4", "5.5", "5.6", "5.7"] },
    { "id": 8, "tasks": ["5.8"] },
    { "id": 9, "tasks": ["6.1", "6.2", "6.3"] },
    { "id": 10, "tasks": ["6.4"] },
    { "id": 11, "tasks": ["7.1"] },
    { "id": 12, "tasks": ["7.2"] },
    { "id": 13, "tasks": ["7.3"] },
    { "id": 14, "tasks": ["7.4"] },
    { "id": 15, "tasks": ["8.1"] },
    { "id": 16, "tasks": ["8.2"] },
    { "id": 17, "tasks": ["9.1"] },
    { "id": 18, "tasks": ["9.2"] },
    { "id": 19, "tasks": ["10"] },
    { "id": 20, "tasks": ["11.1", "11.2"] },
    { "id": 21, "tasks": ["12"] }
  ]
}
```
