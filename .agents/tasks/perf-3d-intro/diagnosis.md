# GrandMotors 3D intro: performance diagnosis (read-only)

All numbers below are **DESKTOP SIMULATION**. The test machine was headless Chrome with an NVIDIA RTX 4070 Ti SUPER (ANGLE/D3D11), using CDP device emulation and CPU throttling. CDP throttles the CPU only; the GPU is never throttled. No Redmi Note 9 Pro or other Adreno 618 device was available, so nothing here is a phone measurement. Anything marked *inferred* comes from reading code or doing arithmetic, not from a timer.

## Summary

Ranked by measured impact, the stutter comes from:

1. **CPU: three.js recompiles program state on every draw of the transparent car panels.** The AMG ONE has 67 meshes whose BLEND material is `DoubleSide`. For each one, three.js draws BackSide and then FrontSide, and sets `material.needsUpdate = true` around both draws (`node_modules/three/src/renderers/WebGLRenderer.js:2165-2175`). That bumps `material.version`, so every one of those draws goes through `getProgram` → `getParameters` → `getProgramCacheKey`. This happens on every frame, and again inside the floor reflector's second scene render. In a 4×-throttled scroll profile, `getParameters` takes 16.7% of the main thread and `getProgram` another 11.6%. Three.js internals take 76.6% in total, while the app's own JS is under 2%.
   - Experiment: I swapped in pre-split fixed-side material pairs (same draw order). The screenshots matched baseline within the noise floor on all 11 shots × 2 viewports.
   - At 6× CPU, mean frame time dropped from **59 ms to about 26–31 ms**, and long tasks during a slow full scroll went from **240 to 0–10**.
2. **Idle and off-screen rendering never stops.** R3F runs its default `frameloop="always"`. Nothing in the scene animates on its own: every `useFrame` reads only the scroll-derived `Frame`. Even so, an idle frame at 6× CPU costs **60 ms, and every idle frame is a long task** (84 in 5 s at chapter 1). The canvas keeps rendering after it is hidden with `visibility:hidden` (`ExperienceRoot.tsx:136`). That last point is code evidence: I did not measure the fully covered state.
3. **Shader compilation blocks the intro.** One synchronous long task of **2.1–2.4 s** (1× CPU) runs from about 0.8 s to 3.0 s. That is exactly the window of the GSAP title reveal (0.5–1.3 s) and its hold, so the intro animation freezes. The profile attributes it to `WebGLProgram` link-status checks (2.39 s self) plus `getParameters`. A second 240–260 ms task follows at about 3.0 s.
4. **Init race on mobile forces a framebuffer reallocation when the intro ends.** `useState(true)` (`ExperienceRoot.tsx:25`) mounts the Canvas before the tier is known, at DPR 2 (786×1702). When the intro finishes and the component re-renders, `getTier()` returns `'low'` and the canvas drops to DPR 1 (393×851) at about 3.4 s. Measured timeline: `2 786x1702 → 1 393x851`. All composer and canvas buffers are reallocated just as scrolling unlocks. The first 3 s were also rendered at 4× the final pixel count for nothing.
5. **GPU: the floor reflector does a second full scene render at a fixed 2048².** On mobile that is about 12× the pixel count of the 393×851 main view, plus 5 HalfFloat blur passes. On the desktop GPU, skipping it cut GPU time per frame from 4.48 ms to 2.83 ms (−37%), draw calls from 238 to 132, and triangles from 862k to 435k. Its cost on Adreno 618 is *inferred* to be the dominant GPU cost. Any change to it alters the visuals, so it is listed only as a trade-off.
6. **Shadows cost every frame but have nothing to draw.** 3 shadow-casting lights render every frame: a 2048 point light (6 cube faces), a 1024 point light (6 faces) and a 1024 spot. **No mesh in the scene has `castShadow`** (measured: `castShadowMeshes: 0`), so the maps are always empty. Freezing them (`shadowMap.autoUpdate=false`) gave pixel-identical output and cut 6× CPU frame time from 59 ms to 44 ms on its own. Estimated GPU memory for those maps is about 260 MB (*inferred*), which adds memory pressure and context-loss risk on a phone.
7. Smaller items (measured as small, mostly code evidence):
   - two parallel rAF loops (R3F plus the `gsap.ticker` used by Lenis, HUD, Navbar and ProgressBar);
   - per-frame string and array allocations in `HeroVehicle` and `timeline.sample`;
   - 36 HUD style writes per frame;
   - `setState` calls on every ScrollTrigger update;
   - the canvas `antialias` MSAA backbuffer, which is redundant behind the 8× MSAA composer;
   - the HDR environment loaded from a third-party CDN inside the scene's Suspense.

Items 1, 2, 4 and 6 (freeze), plus the compile fix for item 3, change no visual setting. Together they should remove most of the measured CPU stall. Real GPU headroom on Adreno 618 is still unknown until someone tests on the device.

---

## 1. Baseline

**Repository state**
- Commit `d7e2df2` on `master`. The working tree was clean at the start. The only untracked path now is `.agents/`, which holds these artifacts.
- `npm test`: **20 files, 239 tests passed**.
- `npm run check`: **0 errors, 0 warnings, 16 hints**.
- `npm run build`: **passes**.
  - My first attempt failed with `EPERM` renaming `node_modules/.vite/deps`. That was a transient clash: `npm test`/`check` were running at the same time and a pre-existing dev server was on :4321 (PID 27428; I left it alone). The re-run succeeded.
  - The build warns about a chunk over 500 kB: `ExperienceRoot.*.js` is 1428 KB.

**Relevant config**

| Item | Value | Ref |
|---|---|---|
| Canvas mount | `ready` starts `true`, so Canvas mounts before tier detection; `setReady(true)` is a no-op | `src/components/ExperienceRoot.tsx:25, 48` |
| Tier | UA regex says mobile → `'low'`; otherwise `detect-gpu` (fetches a benchmark JSON from a CDN, 1 s timeout) | `src/lib/DeviceTier.ts:13-47` |
| DPR | `low` → 1; else `min(devicePixelRatio, 2)`. Measured: mobile 2 → 1 at intro end; desktop 1 | `ExperienceRoot.tsx:126` |
| antialias | `isHighTier` at creation time. Measured `true` on mobile too, because of the race | `ExperienceRoot.tsx:150` |
| frameloop | default `always` | `ExperienceRoot.tsx:144` |
| Tone mapping / exposure / color space | ACESFilmic / 1.0 / sRGB (measured) | `ExperienceRoot.tsx:152-153` |
| Shadows | `shadows` → PCF (type 1, measured), `autoUpdate=true` | `ExperienceRoot.tsx:156` |
| Shadow lights | key point 2048² (cube), centre strip point 1024² (cube), front spot 1024²; 0 casters | `src/components/3d/Environment.tsx:207, 265, 288` |
| Reflector | `MeshReflectorMaterial resolution={2048} blur={[300,100]} mixBlur=2 depthScale=0.5` | `Environment.tsx:140-161` |
| Lights | 12 total (ambient, 4 rig lights, 7 strip point lights) | `Environment.tsx:196-210, 256-300` |
| IBL | drei `<Environment preset="warehouse">` loads `empty_warehouse_01_1k.hdr` from raw.githack.com | `Environment.tsx:253`; `drei/core/useEnvironment.js:8` |
| Post-processing | `EffectComposer` defaults: `multisampling=8`, `HalfFloatType`; Bloom (mipmapBlur, height 300) and Vignette, already merged into one `EffectPass` | `src/components/3d/Effects.tsx`; `@react-three/postprocessing/dist/index.js:325, 332` |
| Car materials | every BLEND material set to `DoubleSide`, `depthWrite=false`, `renderOrder=1` | `src/components/3d/HeroVehicle.tsx:66-91` |
| Scroll | Lenis on `gsap.ticker`, `lagSmoothing(0)`, ScrollTrigger feeds `scrollState.target`, `Director` damps it (λ=5) inside R3F `useFrame` | `ExperienceRoot.tsx:51-91`; `src/components/3d/Director.tsx` |
| Loops | R3F rAF; `gsap.ticker` running Lenis, HUD, Navbar and CinematicProgressBar | `HUD.tsx:46`, `Navbar.tsx:61`, `CinematicProgressBar.tsx:237` |
| Lifecycle | No app-level handlers for context loss, visibility or orientation | grep: none in `src/` |

**Assets (measured with `glb-stats.mjs`)**
- `transparency_mercedes_amg_one.glb` (18.0 MB):
  - 617 nodes, 152 primitives, about 388k triangles, 32 materials (15 BLEND, **all 32 doubleSided**);
  - 22 textures, ≤1024², about 35 MB GPU memory with mips;
  - no Draco, meshopt or KTX2.
- `bay-environment.glb` (9.7 MB): 1 plane plus 4 textures at **2048²**, about 85 MB GPU memory with mips. The textures are cloned 4 times in `BayShell` (`Environment.tsx:36-58, 85-101`).

**Scene at runtime (measured)**
- 654 nodes, 165 meshes (67 transparent), 43 materials, 18–19 programs, 55 textures.
- Draw calls per frame by chapter: 223–476. Triangles per frame: 0.82–1.07 M. The mobile ch1-early shot is the heaviest at 476 calls and 1.07 M triangles.

## 2. Ranked bottlenecks

### B1. Program re-evaluation on every transparent DoubleSide draw (CPU) — **measured, highest impact**

**Evidence: render path and per-frame calls**
- Three.js two-pass path: `WebGLRenderer.js:2165-2175` sets `side=BackSide; needsUpdate=true`, draws, then sets `side=FrontSide; needsUpdate=true` and draws again.
- `needsUpdate` bumps `material.version`. `setProgram` then takes the `material.version !== __version` branch (`WebGLRenderer.js:2426-2535`) and calls `getProgram`, which does a full `getParameters` plus a string cache key (`WebGLRenderer.js:2187-2198`).
- 67 meshes × 2 passes × 2 scene renders (main view and reflector) ≈ 270 program re-evaluations per frame.
- Measured GL calls per frame at ch7: `useProgram` 146, `uniformMatrix4fv` 512, `drawElements` 216.

**Evidence: CPU profile** (dev build, mobile emulation, 4× CPU, slow scroll; `out/baseline-dev-cpuprofile-mobile-cpu4.json`)

| Function | Share of main thread |
|---|---|
| `getParameters` | 16.7% |
| `getProgram` | 11.6% |
| `setValue` | 3.8% |
| `updateMatrixWorld` | 3.1% |
| `renderBufferDirect` | 3.0% |
| `setProgram` | 2.5% |
| `getProgramCacheKey*` | ~1% |
| All of `three.module` | 76.6% |
| `HeroVehicle.tsx` | 0.4% |
| `HUD.tsx` | 0.2% |
| `timeline.ts` | 0.04% |

**Experiment** (harness-only runtime patch, `cdp.mjs` `P.applySplit`)
- Each transparent DoubleSide material was replaced by a `[BackSide clone, FrontSide clone]` pair, with two geometry groups covering the full index range. The renderer then draws back faces and then front faces of the same object, as before, but with fixed-side materials and no `needsUpdate`.
- Visual result: pixel-identical within the noise floor (table in §5), across all 11 shots on mobile and desktop.

**Perf result** (mobile, frame-interval mean / p95 in ms)

| Scenario | 4× base | 4× split+freeze | 6× base | 6× split only | 6× split+freeze |
|---|---|---|---|---|---|
| idle ch1 | 28.9 / 33.4 | 13.0 / 16.7 | 60.0 / 72.2 | 26.0 / 33.4 | 31.4 / 38.9 |
| slow full scroll | 27.7 / 33.4 | 13.4 / 16.7 | 59.3 / 72.2 | 26.3 / 33.3 | 32.7 / 44.4 |
| fast full scroll | 26.8 / 33.3 | 12.9 / 16.7 | 59.2 / 66.8 | 25.4 / 33.2 | 31.2 / 33.5 |
| repeat full scroll ×3 | 27.6 / 33.4 | 12.8 / 16.7 | 58.6 / 66.7 | 25.9 / 33.2 | 30.7 / 33.5 |
| long tasks, slow scroll | 0 | 0 | **240** (13.9 s) | 0 | 10 |

At 6×, "split only" came out faster than "split+freeze". That points to run-to-run variance of about ±20% under CPU throttling; the direction is consistent across all scenarios.

### B2. Continuous rendering while idle or covered — **measured (idle), code (covered)**
- Nothing time-based exists in the 3D scene. Every `useFrame` (`Director`, `CameraManager`, `HeroVehicle`, `Environment`×2) is a pure function of `scrollState.current`. Bloom and Vignette are static.
- Once `scrollState.current` has converged on `target`, every further frame is identical.
- Baseline idle cost at 6×:
  - ch1: 60 ms per frame, 84 long tasks in 5 s;
  - ch7: 37.6 ms;
  - partially covered by site content: 49.9 ms with 26 long tasks.
- At 1× the desktop GPU still spends 3–5 ms per idle frame (`out/baseline-perf-mobile.json`).
- When fully covered, only CSS `visibility` changes (`ExperienceRoot.tsx:136`); the frameloop keeps running. This is code evidence; I did not measure the fully covered case.
- On a phone this keeps the GPU at full load. *Inferred:* that leads to thermal throttling, which makes later scrolling worse.

### B3. Synchronous shader compile during the intro — **measured**

Long tasks in the startup trace (`out/baseline-startup.json`):

| Viewport / CPU | Big task | Follow-up task |
|---|---|---|
| mobile 1× | 2183 ms at t=802 | 240 ms at t=3038 |
| mobile 4× | 2443 ms at t=2263 | 262 ms |
| desktop 1× | 2087 ms | 256 ms |

- Production-build profile: 2.39 s self time in the program `LINK_STATUS` check (`ExperienceRoot.*.js:4161:291`, the `WebGLProgram` getter), 644 ms in `getParameters`, and 619 ms in VAO attribute checks.
- The program count goes 0 → 14 → 19 within the same window.
- The intro timeline (`CinematicIntro.tsx:36-68`) cannot tick during that task, so the title reveal freezes or jumps.
- *Inferred:* on Adreno 618, compile and link time is typically several times longer.

### B4. Mobile tier/DPR race → framebuffer reallocation at intro end — **measured**
- DPR timeline (mobile 1×): `t=537 DPR 2 786x1702` → `t=3406 DPR 1 393x851`, which is when `setIntroFinished` causes the re-render.
- Cause:
  - `ready` starts `true` and `setReady(true)` never changes it;
  - the first render calls `getTier()` before `detectTier()` resolves, gets `'mid'`, and so sets DPR 2 with antialias on;
  - antialias is a context-creation attribute, so it stays `true` permanently.
- The settled mobile look, which is the current visual reference, is DPR 1 + antialias true + composer MSAA 8.

### B5. Floor reflector (GPU) — **measured on desktop GPU; Adreno cost inferred**

drei `MeshReflectorMaterial` (`drei/core/MeshReflectorMaterial.js` `useFrame`) does all of this every frame:
- renders the whole scene from the mirrored camera into a 2048² HalfFloat target with a depth texture;
- runs a 5-pass blur at 2048².

Measured cost by switching that render off at runtime (the skip run is not visually valid; it was for cost only):

| | Baseline | Reflector skipped |
|---|---|---|
| Draw calls | 238 | 132 |
| Triangles | 862k | 435k |
| `useProgram` per frame | 146 | 79 |
| GPU ms per frame (desktop, idle) | 4.48 | 2.83 |
| Script time, scroll | 2.29 s | 1.29 s |

The 2048² resolution does not depend on the canvas size. On a 393×851 canvas, the reflector shades 4.19 Mpx plus blur passes, against 0.33 Mpx for the main view.

### B6. Shadow maps re-rendered every frame with zero casters — **measured**
- `castShadowMeshes: 0`. Neither the car nor the bay sets `castShadow`. Only the 6 shell planes have `receiveShadow`.
- Per frame: 2 cube maps × 6 faces plus 1 spot = 13 shadow render-target binds and clears (measured `bindFramebuffer` 44 → 30, `clear` 34 → 21), and a full shadow traversal (`renderObject` in `WebGLShadowMap`, 2.4% of profile).
- Freezing gives identical pixels, because the maps stay cleared to far depth (verified by the split+freeze screenshot diff).
- 6× CPU frame time: 59 ms → 44 ms.
- *Inferred* memory: the 2048 cube is about 200 MB (RGBA8 color plus 32-bit depth, 6 faces), the 1024 cube about 50 MB, the spot about 8 MB.

### B7. GPU memory pressure — **inferred (arithmetic)**

| Item | Estimate |
|---|---|
| Shadow maps | ~260 MB |
| Reflector (fbo1 32 MB + depth 8 MB, fbo2 32 MB, blur A/B 64 MB) | ~136 MB |
| Car textures | ~35 MB |
| Bay textures (if the 4 clones share uploads via the same Source and params; up to 4× if not) | ~85 MB |
| Composer targets (small at DPR 1) | — |
| **Total** | **~520 MB+** |

On a 6 GB phone with a shared-memory Adreno 618, that is a plausible cause of freezes and context loss. I could not verify this on the device.

### B8. Smaller main-thread items — **code evidence; measured share < 2% each**
- `HeroVehicle.tsx:130-136`:
  - builds 7 template-string keys × 17 anchors = 119 strings per frame;
  - the anchor loop is effectively dead code: every chapter track for these anchors is 0, and the node names in `nodeMapping` (e.g. `amgprojone_door_L`) don't exist in the GLB, whose nodes are suffixed (`amgprojone_door_L_28`), so `restPoses` is empty.
- `timeline.ts:157`: `keys.map(k => k.t)` runs per channel per frame. `sample()` allocates a new Frame, camera arrays and a values object every call.
- `CameraManager.tsx:37`: `updateProjectionMatrix()` runs every frame even when fov and aspect haven't changed.
- `HUD.tsx:27-44`: 9 chapters × 4 style writes per gsap tick, even when nothing changed. Measured: one style recalc per frame, totalling 0.03 s over 10 s at 1×, so cheap here; the cost on a phone is unknown.
- `ExperienceRoot.tsx:74-77, 96-102`: 2–4 `setState` calls per scroll event (bail-outs, but scheduled), plus an `offsetHeight` read on every scroll.
- Two rAF loops: R3F and `gsap.ticker`. The order of the two callbacks decides whether HUD/ProgressBar read a `Frame` that is one frame stale. This causes latency, not dropped frames.
- GC: 43 ms over 12 s at 4× (measured). JS heap 17–43 MB. GC is not a factor.

### B9. Network and lifecycle — **measured / code**
- The HDR comes from `raw.githack.com`. It sits inside the same `<Suspense>` as the car (`ExperienceRoot.tsx:160-163`), so a slow CDN delays the whole scene.
- `detect-gpu` fetches benchmark data from a CDN (desktop only).
- Context loss (measured, `ctxloss` mode):
  - `loseContext()` fires `lost`, but R3F keeps calling render (frame counter +48 during 1.5 s of loss);
  - `restoreContext()` fires `restored` and three.js rebuilds everything. The image after restore matches baseline ch7 (meanAbs 0.006, i.e. noise).
  - So recovery works now. It will **break if shadows are frozen** unless the app sets `shadowMap.needsUpdate` again on restore.
- No `visibilitychange` handling. rAF pauses on its own, and `lagSmoothing(0)` produces one large delta on return. `damp` absorbs it, so the effect is benign.

## 3. Proposed optimization plan (ordered, all intended to be visually neutral)

Each step must pass `npm test`, `npm run check` and `npm run build`. Each step must also pass a matched screenshot diff against `baseline-screens/` that stays within the noise floor (§5).

**1. Fix the tier and DPR race.**
- Files: `src/lib/DeviceTier.ts`, `src/components/ExperienceRoot.tsx`.
- Change: resolve the UA-based mobile check synchronously before the first Canvas render, and compute `dpr` once from that result. On desktop, keep waiting for `detect-gpu` up to the existing 1 s timeout before mounting, or mount at the same value the current code ends up with.
- Why it helps: removes the DPR 2→1 reallocation at intro end, and 3 s of 4×-pixel rendering during the intro.
- Visual: the final values stay the same (mobile DPR 1, desktop `min(dpr,2)`).
- Keep `antialias` at its current effective value (`true`) here. Step 8 handles it.
- Risk: low.

**2. Remove duplicate loops and redundant React work.**
- Files: `ExperienceRoot.tsx`, `HUD.tsx`, `Navbar.tsx`, `CinematicProgressBar.tsx`, `Director.tsx`.
- Change: drive R3F from `gsap.ticker` (`frameloop="never"` plus `advance()`, or `invalidate` in step 5), so each frame runs in a fixed order: Lenis → ScrollTrigger → Director → render → HUD.
- Guard the `setState` calls in ScrollTrigger and scroll handlers with refs so they fire only on change. Cache `scroll-container` height on resize.
- Why it helps: one loop, deterministic ordering, no stale-frame HUD.
- Visual: neutral. Smoothing constants (Lenis lerp, damp λ=5) are untouched.
- Risk: low to medium (loop ordering).

**3. Remove per-frame renderer state churn and allocations. Highest-impact item.**
- 3a, `HeroVehicle.tsx` in the `tune` step:
  - for every `transparent && DoubleSide` material, build cached `[BackSide clone, FrontSide clone]` pairs once;
  - give each affected geometry two full-range groups (indices 0 and 1) and set `mesh.material = pair`. Same order and pixels as three.js's internal two-pass, verified in the experiment, with no per-draw `needsUpdate`.
  - Keep `depthWrite=false`, `renderOrder=1` and all material properties exactly as cloned.
  - Caveat: `scene.clone()` shares geometry with the `useGLTF` cache, which is acceptable because only the clone is rendered. If that is ever a problem, clone geometry instead.
- 3b, `HeroVehicle.tsx`: precompute the anchor channel keys and node refs once in the effect, and skip the loop when no anchor tracks exist. Behavior stays the same: no anchors animate today.
- 3c, `src/experience/core/timeline.ts`: precompute per-channel `times` arrays. Optionally reuse an output Frame. Existing `timeline.test.ts` and `chapters.test.ts` must still pass.
- 3d, `CameraManager.tsx`: call `updateProjectionMatrix` only when fov or aspect changed.
- 3e, `HUD.tsx`: write styles only when the values change.
- Expected (measured for 3a): about 2× lower CPU frame time at 4–6× throttle.
- Risk: medium for 3a (material arrays), low for the rest.

**4. Single ticker (finishes step 2).**
- Change: register Lenis with `autoRaf:false` (already effectively the case), call `ScrollTrigger.update` from Lenis scroll (already done), and drive the R3F advance from the same `gsap.ticker` callback. Leave `lagSmoothing(0)` as is.
- Visual: neutral.

**5. Demand rendering with correct invalidation.**
- Files: `ExperienceRoot.tsx` (`frameloop="demand"` or ticker-driven), `Director.tsx`.
- Render only when one of these holds:
  - `|scrollState.target − current| > ε`; snap to target when below ε = 1e-6, which is sub-pixel;
  - `Frame` values changed;
  - resize or orientation change;
  - Suspense or assets resolved;
  - context restored;
  - the DPR effect ran.
- Stop rendering while `isCompletelyCovered`, and invalidate on re-entry.
- `CinematicProgressBar` (2D canvas, HUD) keeps its idle sparkle on `gsap.ticker` unchanged.
- Expected: idle 3D cost drops to about 0. Measured baseline idle at 6× was 60 ms per frame.
- Visual: neutral, because the scene is a pure function of scroll (verified by code read of every `useFrame`).
- Risk: medium. A missed invalidation shows up as a frozen frame. Verify with screenshots after idle, after resize, and after context restore.

**6. Asset loading and GPU memory (no quality change).**
- Precompile with `gl.compileAsync(scene, camera)`, which uses `KHR_parallel_shader_compile` where available. Do this after Suspense resolves and while the intro overlay is still showing, then render the first frame. Target: removing the 2.1–2.4 s long task from the intro window (B3).
- Self-host `empty_warehouse_01_1k.hdr` byte-for-byte under `public/` and use `files=` instead of `preset=`. The pixels are the same, and the 3rd-party CDN leaves the critical path. Check its licence (Poly Haven CC0) before copying.
- Make sure the 4 concrete-material clones share GPU uploads: same `Source` and same sampler params, so only `repeat` differs. Check `renderer.info.memory.textures` before and after.
- Optional and lossless only: vertex-cache reordering of the GLBs (no quantization). This needs a screenshot diff; quantization or Draco goes to §4.

**7. Merge redundant GPU passes, only where output is identical.**
- Bloom and Vignette are already one `EffectPass`, so nothing to merge there.
- Freeze shadow maps:
  - set `gl.shadowMap.autoUpdate = false` and `needsUpdate = true` once after first render, and again on context restore, resize and any light-position change. Light positions are constants today.
  - Measured: pixel-identical, −13 render-target passes per frame, 6× frame time 59 → 44 ms alone.
- Note: shadows stay enabled and still render. This removes redundant re-rendering of an unchanged map, so it is not the same as disabling shadows.

**8. Canvas antialias.**
- `EffectComposer` renders with 8× MSAA into its own target (`multisampling=8` default), and the final output to the canvas is a fullscreen pass. *Inferred:* the canvas MSAA backbuffer therefore adds nothing visible but costs memory and a resolve.
- Change: set `antialias: false`. Accept the change only if the screenshot diff is within noise. Otherwise keep `true`.

**9. DPR.** Not proposed.
- Mobile already settles at DPR 1. That is the current reference look, and step 1 only makes it happen from the start.
- Any lower cap would reduce sharpness, so it belongs in §4 and needs your approval.

**10. Lifecycle.**
- Files: `ExperienceRoot.tsx`, or a small hook in `src/components/3d/`.
- On `webglcontextlost`: pause the ticker-driven render.
- On `webglcontextrestored`: re-arm shadow `needsUpdate` and invalidate.
- On `visibilitychange`: pause and resume, and invalidate on resume.
- On resize or orientation change: invalidate. R3F already resizes the composer.
- Visual: neutral. Risk: low.

## 4. Possible visual trade-offs requiring user approval (NOT to be applied)

| # | Effect | Measured cost | Alternatives | Visual impact |
|---|---|---|---|---|
| T1 | Floor reflector at 2048² + 5-pass blur, every frame | Desktop GPU: 37% of GPU frame (4.48 → 2.83 ms), 45% of draws (238 → 132), 50% of triangles. On mobile, 12× the main view's pixel count. Adreno cost *unmeasured*. | (a) Size the reflector to the drawing buffer on mobile (e.g. 1024); (b) update the reflection every 2nd frame while scrolling and every frame when settled; (c) keep as is | (a) A slightly softer reflection, partly hidden by the existing blur (`mixBlur 2`, `blur [300,100]`), but not pixel-identical. (b) Reflection lags the camera by one frame while moving. |
| T2 | Shadow map size and count with zero casters | ~260 MB GPU memory *(inferred)*; per-frame cost is removed by step 7 anyway | Lower `mapSize` on the 3 lights, or set `castShadow=false` on them | *Expected* pixel-identical because nothing casts. It is still a shadow-config change, so it needs your OK and a diff. Letting the car cast shadows would be a visible change and is **not** proposed. |
| T3 | GLB size (28 MB, uncompressed) and textures (~120 MB GPU) | Network: 18.5 MB + 9.9 MB transfer; decode is mostly off-thread | meshopt or Draco geometry, KTX2/Basis textures | Quantization and KTX2 are lossy, with fine banding or detail differences possible. |
| T4 | Composer `multisampling=8` | Not isolated | 4× on mobile | Slightly more aliased edges. |
| T5 | Double smoothing (Lenis lerp + damp λ=5) | Perceived as scroll lag, not FPS | Remove one stage | Changes motion feel and timing of the choreography. |
| T6 | UA-only mobile → `'low'` tier | — | Measurement-based tier | Could change mobile DPR, so it changes sharpness. |
| T7 | DPR cap below 1 or adaptive DPR | — | Only if the device still can't hold frame rate after §3 | Visibly less sharp. Never identical. |

## 5. Validation plan for the after-state

**Artifacts in `c:\Users\Syedk\omni\Grandmotors\.agents\tasks\perf-3d-intro\`**
- `cdp.mjs` (harness), `serve.mjs` (static server for `dist/client`), `pngdiff.mjs`, `glb-stats.mjs`.
- `baseline-screens/{desktop,mobile,landscape}/*.png`, with exact scroll positions in `baseline-screens/positions.json`.
- `out/*.json`: perf, startup, profiles.

**Screenshot setup**
- 11 shots per viewport: the mid-point of each of the 9 chapters, plus `ch1-early` (p=0.0091) and `ch9-late` (p=0.9818). Each is taken 3.5 s after `scrollTo`.
- Viewports:
  - desktop 1440×900 at DSF 1;
  - mobile 393×851 at DSF 2.75 (Redmi UA, touch);
  - landscape 851×393 at DSF 2.75.
- Scroll y per shot is recorded. Example: mobile ch1-mid y=166, ch9-mid y=4971, max 5468.

**Noise floor (baseline vs a second baseline run)**
- Mobile: meanAbs ≤ 0.004/255 and ≤ 0.002% of pixels changed by more than 8.
- Desktop: up to 0.75 and 1.3% on `ch9-late`. That comes from random sparks in the ProgressBar and HUD, not the 3D, and holds even with the bottom 90 px masked.
- Acceptance rule: each after-shot must sit within the noise floor + 0.05 meanAbs, with luminance equal to 2 decimals, per file.

**Commands to rerun after implementation**

1. `npm run build`
2. `node .agents/tasks/perf-3d-intro/serve.mjs <abs>\dist\client 4399` in the background. Stop it afterwards.
3. `node cdp.mjs screens --vps=desktop,mobile,landscape --out=<task dir> --tag=after`
4. `node pngdiff.mjs baseline-screens\<vp> after-screens\<vp>`, adding `--maskBottomPx=90` for desktop.
5. `node cdp.mjs perf --vps=mobile --cpu=1,4,6 --tag=after` and `--vps=desktop --cpu=1,4`.
   - Compare with `out/baseline-perf-*.json`: frame mean, p95, >33 ms and >50 ms counts, long tasks, LoAF blocking, script time.
   - Scenarios: idle ch1, slow full scroll at 400 px/s, fast full scroll at 3000 px/s, 3× repeated full down/up scroll, idle ch7, idle at the hero/site transition.
6. `node cdp.mjs startup --vps=mobile,desktop --cpu=1,4 --tag=after`. Expect no task above 250 ms during 0.5–3.0 s, and no DPR change in `dprTimeline`.
7. `node cdp.mjs ctxloss`. Expect the image after restore to match baseline ch7.

**Limits of the harness**
- The GPU timer (`gpuMs`) is only meaningful at 1× CPU. Under throttling it includes the CPU's submit gaps.
- No GPU throttling is possible, so GPU-bound behavior on Adreno 618 cannot be simulated here.

**Real-device step (required for any FPS claim)**
- Connect a Redmi Note 9 Pro over USB.
- Run `adb forward tcp:9222 localabstract:chrome_devtools_remote` and point the harness at that port instead of launching Chrome (a small change to `launch()`).
- Collect the same frame-interval, long-task and LoAF stats and the same 11 screenshots, portrait and landscape, before and after.
- Repeat on a mid-range Android device.
- Label those numbers as device measurements, separately from these desktop simulations.

---

**Environment notes**
- I started and stopped my own static server on :4399 and temporary headless Chrome instances, and deleted their profiles.
- The pre-existing `astro dev` on :4321 (PID 27428, not started by me) was used read-only for one unminified profile and left running.
- No tracked files were modified. `dist/` was rebuilt by `npm run build`.
