# Step 4 (6a) Phase C: fault injection on the AFTER build

DESKTOP SIMULATION. Headless Chrome (D3D11/ANGLE), mobile emulation 393x851 @2.75, Redmi UA, CPU 1x, one fresh page load per case.
Build: `gm-after\dist\client` (Steps 1-4) on :4399. Times are ms from navigation start unless "rel. mount" (seconds after intro mount).
Raw data: `out/faults-run1.json` (cases control, a-g3), `out/faults-run1-g4.json` (g4), screenshots `out/faults-run1/<case>/ch7-mid.png`.
Summary view: `node summarize-faults.mjs out/faults-run1.json`. These results are NOT part of any performance table.
Single run per case (no repeats); timings vary by tens of ms.

## Injection (harness only, nothing under src/ touched; src hashes re-checked: 17/17 unchanged)

- a/b/c/d/f/g1/g2: the harness's `__THREE_DEVTOOLS__` 'observe' hook (fires when the WebGLRenderer is constructed, before SceneWarmup's `setTimeout(0)`) replaces `renderer.compileAsync` on the instance. So the timing hook for (a) exists and works:
  a = throws synchronously, b = returns `Promise.reject`, c = returns a never-settling promise, d = `compileAsync = undefined`,
  g1/g2 = real compile, then the promise is delayed 3 s / 9 s.
- e: init script patches `getExtension` and `getSupportedExtensions` on WebGL/WebGL2 prototypes to hide `KHR_parallel_shader_compile` (confirmed: ctx and renderer both report false; three logs "extension not supported").
- f: `WEBGL_lose_context.loseContext()` called either inside the patched `compileAsync` before the real call (f1, f3: "as early as possible") or right after its synchronous part (f2, f4); `restoreContext()` 1.5 s after the loss in f1/f2, never in f3/f4.
- g3/g4 (extra, not requested): the environment HDR request (`empty_warehouse_01_1k.hdr`, fetched from a third-party URL at runtime) is blocked (g3: fetch fails) or paused forever with the CDP Fetch domain (g4: fetch hangs). g4 is the only way to reach CinematicIntro's own 7 s hard timer, because SceneWarmup never mounts.

Measurements: overlay removal time from a MutationObserver (`#cinematic-intro` gone), scroll test = 5 wheel events (Lenis) after the overlay is gone, 3D-resumed = scene renders (`renderer.render` with `scene.environment`) counted over a 1 s window ~13 s after load, rAF ticks over the same window.
R3F's `frameloop` itself is not readable from the harness hook (no store access), so "frameloop back to always" is inferred from the render counter advancing. This does not prove GL draws succeeded (see f3/f4).

## Results

Control (no fault): warm 1407 compiled, overlay gone 3.01 s rel. mount, scroll OK, 362 scene renders/s, ch7 gate PASS.

| case | overlay removed (ms / rel. mount) | scroll unlocked | 3D resumed | gm:scene-warm (ms, reason) | errors / warnings | ch7 gate | verdict |
|---|---|---|---|---|---|---|---|
| a compileAsync throws sync | 3337 / 3.01 s | yes (0 to 218) | yes, 362 renders/s | 774, error | one `[SceneWarmup] warm-up failed, rendering normally` warn; no uncaught | PASS (info) | PASS |
| b compileAsync rejects | 3331 / 3.01 s | yes | yes | 741, error | same single warn; no unhandled rejection | PASS (info) | PASS |
| c compileAsync hangs | 8184 / **7.86 s** | yes | yes | 5765, timeout (start 762 + 5 s) | none | PASS (info) | PASS on resume/scroll, **FAIL on the 7.5 s overlay criterion** (see note 1) |
| d compileAsync undefined | 3388 / 3.01 s | yes | yes | 825, unsupported | none from app (three's own PCFSoft notice only) | PASS (info) | PASS |
| e no KHR_parallel_shader_compile | 3299 / 3.01 s | yes | yes | 1098, compiled (14 programs) | three warn "KHR_parallel_shader_compile not supported" only; sync part 330 ms, plus a 538 ms task right after warm | PASS (info) | PASS |
| f1 ctx lost before compile, restored +1.5 s | 4758 / 4.45 s | yes | yes (after restore, 362 renders/s) | 788, compiled (resolved before the lost event fired) | 226x `GL_INVALID_OPERATION ... texture format and sampler type` (Chrome log, during the restore, stopped by itself); no uncaught | **PASS** (meanAbs 0.011, %>8 0.000, dLum -0.0078, maxTile 0.55) | PASS |
| f2 ctx lost after compile start, restored +1.5 s | 3718 / 3.38 s | yes | yes | 1375, contextLost | none | **PASS** (0.011, 0.000, -0.0086, 0.48) | PASS |
| f3 ctx lost before compile, never restored | 3356 / 3.00 s | yes | **no**: canvas dead (render calls continue, GL is lost at end) | 807, compiled | none | FAIL as expected (meanAbs 29.1; canvas empty, HTML intact) | PASS for safety (intro ends, HTML scrolls); 3D stays dead (limitation) |
| f4 ctx lost after compile start, never restored | 3340 / 3.01 s | yes | **no**, same | 1373, contextLost | none | FAIL as expected (meanAbs 29.1) | PASS for safety; 3D dead |
| g1 slow warm 3 s | 5347 / 5.02 s | yes | yes | 4544, compiled | none | PASS (info) | PASS |
| g2 slow warm 9 s | 6913 / 6.63 s | yes | yes | 6110, timeout (SceneWarmup's own 5 s) | none | PASS (info) | PASS |
| g3 HDR fetch fails (extra) | 752 / 0.43 s | yes (static page) | n/a, experience unmounted | none (SceneWarmup never mounts) | 2x uncaught `Could not load empty_warehouse_01_1k.hdr` | n/a | see note 3 |
| g4 HDR request hangs (extra) | 8216 / 7.82 s | yes | n/a, scene never loads (no 3D by construction) | none | none | n/a | by design 7.0 s hard timeout + 0.8 s fade; exceeds the "~7.5 s" figure by 0.3 s (note 2) |

"3D resumed" for a-e, g1, g2: scene renders per second at the end equal the control (360-364 vs 362); rAF 180-182/s in all.
Console noise present in every case including control (not faults): `THREE.Clock deprecated`, one `net::ERR_ABORTED`, an HLSL X4122 shader warning.
No `Runtime.exceptionThrown` and no `unhandledrejection` in cases a-f1, g1, g2, g4; rAF kept ticking in all cases (no case froze the page beyond the long tasks listed).

## Notes and findings

1. Case c (hang): overlay removed at 7.86 s rel. mount (> 7.5 s). Nothing is stuck: SceneWarmup's own 5 s timer fired on time (warm at 5765 ms, intro fade released at ~5.4 s rel. mount). The overlay then stayed because a 2403 ms long task started at 5770 ms: since the compile never ran (injected), the first real frame had to link every program synchronously, i.e. today's pre-Step-4 freeze, now after the 5 s wait. Overlay removed at 8184 ms, 11 ms after the task ended (the backup timer fired as soon as the thread was free). Worst case for a warm-up that does no useful work is therefore 5 s timeout + the first-frame link. In g2 (real compile finished, only the promise delayed) the same timeout path ends at 6.63 s. On a real phone the link task would be longer than 2.4 s, so case c's number would grow. This is a design property of the timeout, not a defect in the release logic. If 7.5 s is a hard requirement, the options are a shorter own timeout or releasing the intro without waiting for the freeze, but I changed nothing.
2. Case g4: the intro hard timer is `INTRO_TIMING.hardTimeout` = 7 s for the fade START; the fade lasts 0.8 s, so the overlay is gone at 7.8 s by design, matching the "backup = fade end + 0.2 s" description (backup at 8.0 s was not needed). Against a literal "~7.5 s" criterion it is 0.3 s over, so I report it as such.
3. Case g3 (not requested, not caused by Step 4 as far as I can tell from the diff, but I did not run it on the BEFORE build): when the HDR fetch fails, the Suspense loader throws, the whole R3F experience unmounts (canvas gone, no `#scroll-container`) and the overlay disappears at 0.43 s. The static HTML sections stay readable and scrollable (screenshot checked, content intact, no blank page). It is graceful degradation by accident, with two uncaught errors in the console. Worth a decision in a later step; no change made.
4. f1 shows 226 Chrome `GL_INVALID_OPERATION` warnings during the context restore; the ch7 screenshot after restore is within the gate (the warnings were transient). f1/f2 intro ends later (4.45 s / 3.38 s) because the restore re-uploads everything in a 2.4 s / 0.8 s long task under the overlay, not because of a hold.
5. f1: warm was marked `compiled` (788 ms) 12 ms before the `webglcontextlost` event, since the event is delivered asynchronously after `loseContext()`. With f2/f4 the event arrives while the promise is pending, so the reason is `contextLost`. Both release correctly.
6. f3/f4: after a loss that is never restored, the render loop keeps calling `renderer.render` (counted as renders), but the canvas stays blank. This is the pre-existing behavior; recovery beyond Step 4 belongs to Step 8. The intro ends at ~3 s and HTML scrolls, which is what Step 4 must guarantee.

## ch7 recovery gate (targeted, mobile, `gate.mjs` semantics, baseline-screens/mobile/ch7-mid.png, scrollY 2900)

Limits: meanAbs <= 0.054, %>8 <= 0.502, |dLum| <= 0.01, maxTile <= 8.

| case | meanAbs | %>8 | dLum | maxTile | result |
|---|---|---|---|---|---|
| f1 restored | 0.011 | 0.000 | -0.0078 | 0.55 | PASS |
| f2 restored | 0.011 | 0.000 | -0.0086 | 0.48 | PASS |
| control | 0.014 | 0.008 | -0.0083 | 2.31 | PASS |
| a, b, c, d, e, g1, g2 (informational) | 0.011-0.012 | 0.000-0.001 | -0.0075..-0.0086 | 0.43-0.79 | PASS |
| f3, f4 (never restored) | 29.15 | 69.6 | -28.66 | 243.7 | FAIL, expected (dead canvas) |

## Skipped cases

None skipped. (a) was injectable because the existing harness 'observe' hook runs before SceneWarmup's timer.

## Harness changes (all under `.agents/tasks/perf-3d-intro/`, temporary and test-only)

- `cdp.mjs`: the `faults` mode and the `TRACE2` instrumentation already existed (written earlier, never run before this phase). I made small additions: uncapped scene-render and rAF counters, `nRealAtWarm`, max rAF gap, overlay-at-mount+7.5 s sample, long tasks > 100 ms, canvas presence, tolerant ch7 scroll (g3), incremental partial-result file, `Fetch`-based request hang (`hang` param of `openT2`) and cases g3/g4.
- `summarize-faults.mjs`: prints the compact per-case summary.
- Outputs: `out/faults-run1.json`, `out/faults-run1-g4.json`, `out/faults-run1/<case>/ch7-mid.png`, this file. (The g3 entry in `faults-run1.json` is named `g3-HDR-blocked-suspense-never-resolves` because it was run before I renamed the case in the source.)

## Limitations

- Desktop GPU, headless Chrome; CPU 1x only; one run per case. Phone timings (especially the first-frame link in c) would be longer.
- `frameloop === 'always'` is inferred from the render counter, not read from R3F state.
- Wheel input for the scroll test (synthesized touch swipes do not scroll in this emulation).
- g3 not compared against the BEFORE build.
- Servers stopped, harness Chrome closed, temp profile removed; `gm-before` / `gm-after` kept; :4321 untouched.
