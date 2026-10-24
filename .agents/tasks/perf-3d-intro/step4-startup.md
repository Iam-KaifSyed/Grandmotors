# Step 4 (6a) startup verification, Phase B: before vs after

DESKTOP SIMULATION. Headless Chrome on a desktop GPU, GPU not throttled, no phone. All times are ms from navigation start unless noted.
BEFORE = Steps 1-3 (`gm-before`, :4398). AFTER = Steps 1-4 (`gm-after`, :4399).
3 interleaved trials per version per condition (before, after, before, after, ...), median [min..max].
Mobile = 393x851 @2.75, Redmi UA, wheel input (see limitations). Desktop = 1440x900.
Raw JSON: `out/{before,after}-c6a-runN-{mobile,desktop}-cpu{1,4}.json`. Full per-metric tables: `out/c6a-tables.md` (via `node summarize-c6a.mjs`).
CPU profile: `out/after-c6a-startattr-mobile-cpu1.json`.

## Key table (median [min..max])

| metric | mobile 1x B | mobile 1x A | mobile 4x B | mobile 4x A | desktop 1x B | desktop 1x A | desktop 4x B | desktop 4x A |
|---|---|---|---|---|---|---|---|---|
| (a) first visible title (opacity>0.05) | 3200 [3037..3224] | **1183** [1107..1186] | 2215 [1942..2362] | 1942 [1847..2047] | 889 [877..895] | 848 [845..923] | 2017 [1927..2265] | 2004 [1947..2308] |
| (a') same, relative to intro mount | 2894 | **776** | 655 | 558 | 508 | 514 | 564 | 568 |
| intro mount (first GSAP write) | 306 | 395 | 1428 | 1378 | 372 | 338 | 1468 | 1436 |
| (b) first real 3D frame, start | 767 | 1444 | 2260 | 2984 | 991 | 1618 | 2467 | 3229 |
| (b') first real 3D frame, end (start+dur) | 2961 | **1515** | 4657 | **3228** | 3026 | **1690** | 4697 | **3430** |
| (c) longest rAF gap 0-3.5 s | 2429 | **341** | 210 | 487 | 2255 | **343** | 251 | 495 |
| (c) frames in reveal (nav 0.5-1.3 s) | 40 | 54 | 8 | 11 | 72 | 69 | 9 | 7 |
| (c) frames in reveal (mount+0.5..+1.3 s) | 0 | 59 | 32 | 39 | 21 | 64 | 53 | 58 |
| (d) max long task nav 0.5-3.0 s | 2428 | **333** | 2419 | **483** | 2254 | **335** | 2250 | **492** |
| (e) warm-up: AFTER warm start to scene-warm mark | n/a | 621 [587..621] | n/a | 716 [634..720] | n/a | 617 [599..644] | n/a | 735 [720..753] |
| (e) BEFORE: first-frame link task | 2194 [2188..2210] | n/a | 2397 [2378..3330] | n/a | 2023 [2013..2035] | n/a | 2230 [2204..2236] | n/a |
| (e) AFTER sync part of compileAsync | n/a | 332 | n/a | 459 | n/a | 334 | n/a | 467 |
| (e) warm reason / KHR_parallel_shader_compile | | compiled / true | | compiled / true | | compiled / true | | compiled / true |
| (f) overlay removed (DOM) | 3312 [3298..3338] | 3403 [3339..3420] | 4994 [4934..6449] | 4460 [4437..4532] | 3359 | 3327 | 5043 [4896..5090] | 4493 [4455..4805] |
| (f) overlay removed, relative to mount | 3006 | 3008 | 3566 | 3058 | 2987 | 2985 | 3538 | 3072 |
| (f) intro hold beyond the 3.0 s timeline | +6 | +8 | +566 [535..1742] | +58 [44..166] | -13 | -15 | +538 [389..575] | +72 [58..158] |
| (g) wheel to scrollY change | 5.4 | 5.4 | 18.6 | 18.6 [17..73] | 5.4 | 5.4 | 19.9 | 23.5 |
| (g) wheel to next rendered 3D frame | 5.8 | 5.8 | 20.2 | 20.1 | 5.8 | 5.8 | 21.9 | 25.2 |
| (h) dprTimeline entries | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| (h) programs after warm / first real frame / final | n/a / 19 / 19 | 14 / 20 / 20 | n/a / 19 / 19 | 14 / 20 / 20 | n/a / 18 / 19 | 14 / 20 / 20 | n/a / 18 / 19 | 14 / 20 / 20 |

Fade timing for (f): the title fade is part of the same 3.0 s GSAP timeline, so "removed" equals mount + 3.0 s on a free main thread. A hold would show up as removed minus mount well above 3000. None of the AFTER runs was held by warm-up: warm finished at 1.4-3.3 s, before the timeline ended in every run.

### Per-run values for the headline metrics

| condition | max task 0.5-3.0 s, BEFORE runs | AFTER runs | overlay removed rel. mount, BEFORE | AFTER |
|---|---|---|---|---|
| mobile 1x | 2456 / 2199 / 2428 | 333 / 330 / 334 | 3007 / 3005 / 3006 | 3005 / 3008 / 3008 |
| mobile 4x | 3360 / 2419 / 2400 | 635 / 483 / 483 | 4742 / 3566 / 3535 | 3166 / 3058 / 3044 |
| desktop 1x | 2025 / 2263 / 2254 | 335 / 346 / 334 | 2987 / 2990 / 2986 | 2985 / 2989 / 2985 |
| desktop 4x | 2258 / 2250 / 2225 | 502 / 484 / 492 | 3389 / 3575 / 3538 | 3158 / 3072 / 3058 |

Long tasks 0-6 s above 60 ms, per run, are in `out/c6a-tables.md`. Typical AFTER pattern at 1x: `[~850, 333]` then `[~1440-1530, 131-137]`. At 4x there is also a ~300 ms task at ~3.2 s (first real frame, still under the overlay).

## Verdicts

Compile freeze (max task in nav 0.5-3.0 s, which is also the max task inside the reveal window in every run):

| condition | before | after | verdict |
|---|---|---|---|
| mobile 1x | 2428 | 333 (+131 at ~1.45 s) | STILL PRESENT, reduced about 7x. The link wait is gone; a 333 ms task remains in the reveal window. |
| mobile 4x | 2419 | 483 (+~300 ms at ~3.0 s) | STILL PRESENT, reduced about 5x |
| desktop 1x | 2254 | 335 (+135) | STILL PRESENT, reduced about 6.7x |
| desktop 4x | 2250 | 492 (+~320) | STILL PRESENT, reduced about 4.6x |

It is not "moved earlier": the 2.0-2.4 s first-frame link wait is no longer in any task. What is left is a different, shorter task (see the profile below) that was also inside the old 2 s task.

Intro delay: no.
- Overlay removed relative to mount: +1.3 ms (mobile 1x), -1.9 ms (desktop 1x), -508 ms (mobile 4x), -466 ms (desktop 4x). AFTER is never held, and at 4x it is earlier because the BEFORE timeline was stretched by the freeze.
- Absolute overlay removal (nav): +91 ms median at mobile 1x. That is entirely intro mount time (306 vs 395 ms, page-load jitter; desktop 1x went the other way, -32 ms), not a hold. It is under the ~150 ms threshold.
- First 3D frame completes much earlier AFTER: mobile 1x 2961 to 1515, desktop 1x 3026 to 1690, mobile 4x 4657 to 3228, desktop 4x 4697 to 3430.

## Targeted profile: the remaining ~330 ms task (AFTER, mobile 1x, production build, 1 profile)

Task `[918, 336]` in the profiled run (the unprofiled runs show it at ~770-850). Profile `out/after-c6a-startattr-mobile-cpu1.json`, busy run 882-1253 ms, 371 ms.

- Inclusive: `compileAsync` 330 ms, containing `fromEquirectangular` 313 ms, containing `_applyPMREM` / `_applyGGXFilter` 300 ms.
- Self time: `Dh.getUniforms` / `C` (WebGLUniforms constructor, reads active uniforms and so waits for the program link) 304 ms. Everything else is under 10 ms: `RGBELoader.parse` 21 ms inclusive, `_textureToCubeUV` 12 ms, texture upload and shader preprocessing a few ms.
- So the 300 ms is a synchronous link wait for the PMREM GGX filter shader, triggered when `compileAsync` prepares `scene.environment` right after the HDR arrives. It is PMREM generation, not scene material compile and not RGBELoader decode. Most likely the same work sat inside the old 2 s task (same call path, not verified because BEFORE was not profiled).
- Second busy run 1525-1683 ms (158 ms): first real scene frame, 61 ms `getUniforms` for the 6 programs not covered by warm-up (14 programs after warm, 20 after the first frame) and 46 ms texture upload.

Overlap with the title reveal: yes. Mobile 1x mount is ~395 ms, so the reveal window (mount+0.5..+1.3 s) is 895-1695 ms and the task (~850-1183 ms) covers its first ~290 ms.

Visible hitch: yes, measured. Example (AFTER mobile 1x run1): title opacity is 0 until 842 ms, there is a 341 ms gap with no rAF frame, and the first frame after it already shows opacity 0.708 (the GSAP tween is time-based, so the first ~70% of the fade is skipped and the title pops in). Then 6 ms frame steps resume. All three AFTER runs show the same pop (max opacity step 0.708 / 0.730 / 0.711; BEFORE shows no step only because the title is not visible at all until ~3.2 s). A second gap of 132 ms at ~1.47-1.61 s lands when the title is at 0.97, which is barely perceptible. Desktop 1x shows the same pattern with a 0.5-0.55 opacity pop; at 4x the AFTER opacity steps (0.16-0.19) match BEFORE (0.14-0.25), so the 4x runs are dominated by general load jitter rather than this task.

Options only (nothing changed):
1. Start the PMREM generation before the title tween (for example right after the HDR response, before the intro mounts), or move it off the reveal window by holding the title reveal until the env map is processed.
2. Pre-compile the PMREM GGX program earlier, in an idle callback, or use the pre-filtered cube texture (a build-time asset).
3. Accept it: the residual is 333 ms against 2.4 s, and only the first ~300 ms of the title fade is affected.
These are user decisions; env-map quality and visual settings are untouched.

## Stop-rule assessment

- Intro delay > ~150 ms median when warm-up finishes in time: NOT triggered (relative-to-mount delta is about 0 at 1x and negative at 4x).
- Freeze "merely moved earlier into the reveal window with a measured visible hitch": partly. The freeze is not merely moved (it is 4.6-7x smaller and the link wait is gone), but a 330-490 ms task remains inside the reveal window and produces a measured title pop at 1x (opacity step 0.5-0.7). I stopped here and made no code change. Your call whether the residual PMREM task is acceptable.

## Limitations and notes

- DESKTOP SIMULATION: desktop GPU (D3D11 via ANGLE), CPU throttling is a CDP multiplier on main thread only. Not a phone.
- Interaction input: wheel events for mobile too. Synthesized touch swipes do not scroll in this emulation right after the intro on either build (checked earlier with `gesturedbg`), so (g) on mobile is wheel, not touch.
- One failed trial replaced: BEFORE desktop 4x run 3 returned a 404 from the static server on `/` (no page, all metrics empty). I re-ran run 3 for both versions (before and after, to keep interleaving). The originals are in `out/superseded/` (`before-c6a-run3-desktop-cpu4.FAILED-404.json`, `after-c6a-run3-desktop-cpu4.first.json`). The tables use the re-run.
- Mobile 4x AFTER run 1 has 39 long tasks (60-120 ms each from 3.5 to 5.9 s) and a 635 ms task at 2.8 s: noisy trial, kept in the medians. 3 trials is small, so the min/max are shown.
- Only one CPU profile was taken (mobile 1x, AFTER, the profiled run's task started later, 918 vs ~770-850 ms, probably run-to-run variation plus profiler overhead). The BEFORE build was not profiled in this phase.
- 6x CPU was not run. Fault injection, screenshots and npm checks were out of scope for this phase.
- Servers on :4398/:4399 stopped; no harness Chrome or temp profiles left; `gm-before` / `gm-after` kept; :4321 untouched; nothing under `src/` modified.

## Harness changes (all under `.agents/tasks/perf-3d-intro/`)

- `summarize-c6a.mjs`: added `firstRealEnd` and `introHeldMs`, and fixed colliding keys in the verdict-input JSON (`after_med` was overwritten). No other new infrastructure; `cdp.mjs startrun` and `startattr` were reused unchanged.
