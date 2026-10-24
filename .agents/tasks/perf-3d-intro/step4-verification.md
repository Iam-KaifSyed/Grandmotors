# Step 4 (6a) verification: consolidated summary (Phases B, C, D)

DESKTOP SIMULATION throughout. Headless Chrome on a desktop GPU (D3D11 via ANGLE), mobile = emulated 393x851 @2.75 with a Redmi UA, CPU throttling is a CDP multiplier on the main thread only. Nothing here was measured on a phone.
Scope: Steps 1-4 of `mobile-3d-intro-perf-fix`, uncommitted. No commit, no deploy, no Step 5, nothing under `src/` modified by verification.

Detail files:
- Phase B (startup, before vs after): `step4-startup.md` (tables in `out/c6a-tables.md`)
- Phase C (fault injection): `faults.md`
- Phase D (this file): gate log `gate-after-c6a.log`, screenshot run log `screens-after-c6a.log`, npm logs `out/d-npm-{test,check,build}.log`

## Verdict at a glance

| item | result |
|---|---|
| 33-shot visual regression vs original baseline (revised gate) | 33/33 PASS |
| `npm test` | PASS, 29 files, 331 tests |
| `npm run check` | PASS, 174 files, 0 errors, 0 warnings, 16 hints |
| `npm run build` | PASS (one chunk-size advisory, see below) |
| src integrity (17 hashed files) | 17/17 match |
| git state | nothing staged, no commits beyond d7e2df2 |
| open issues | 3 (listed below), none changed or fixed here |

## Phase B summary (startup, 3 interleaved trials per condition)

Key numbers (median, BEFORE = Steps 1-3, AFTER = Steps 1-4):

| metric | mobile 1x | mobile 4x | desktop 1x | desktop 4x |
|---|---|---|---|---|
| max long task in nav 0.5-3.0 s, before to after (ms) | 2428 to 333 | 2419 to 483 | 2254 to 335 | 2250 to 492 |
| first real 3D frame complete, before to after (ms) | 2961 to 1515 | 4657 to 3228 | 3026 to 1690 | 4697 to 3430 |
| overlay removed relative to intro mount (ms) | 3006 to 3008 | 3566 to 3058 | 2987 to 2985 | 3538 to 3072 |

- The 2.0-2.4 s first-frame program-link wait is gone. The freeze is reduced 4.6x to 7x, not removed.
- The intro is not delayed: after-minus-before overlay time relative to mount is about 0 at 1x and negative at 4x. Warm-up finished (1.4-3.3 s) before the 3.0 s timeline ended in every AFTER run, so the intro was never held.
- Residual task: a 330-490 ms main-thread task remains inside the title reveal window. Profile attributes about 300 ms to a synchronous program link for the PMREM GGX filter (`fromEquirectangular`, triggered by `compileAsync` on `scene.environment` once the HDR arrives). At mobile 1x it causes a measured title pop (opacity jumps 0.71 after a 341 ms rAF gap, desktop 1x 0.5-0.55).

## Phase C summary (fault injection, mobile 1x, one run per case)

- Control and cases a, b, d, e, g1, g2: PASS. Overlay gone at about 3.0 s rel. mount (g1 5.0 s, g2 6.6 s through SceneWarmup's own 5 s timeout), scroll unlocked, 3D resumed (about 362 renders/s, same as control), no uncaught errors. a/b log one `[SceneWarmup] warm-up failed, rendering normally` warning.
- f1/f2 (context lost, restored after 1.5 s): PASS. Scroll OK, 3D resumed, ch7 recovery gate PASS (meanAbs 0.011, %>8 0.000, dLum -0.0078 / -0.0086, maxTile 0.55 / 0.48).
- f3/f4 (context lost, never restored): intro ends at about 3.0 s and HTML scrolls, but the canvas stays dead (pre-existing, belongs to Step 8).
- c (compileAsync hangs): overlay removed at 7.86 s rel. mount, over the 7.5 s criterion (5 s own timeout plus the first-frame link, 2.4 s on this desktop). Nothing is stuck.
- g4 (HDR request hangs, extra): overlay at 7.82 s, by design (7.0 s hard timeout plus 0.8 s fade), 0.3 s over a literal 7.5 s.
- g3 (HDR fetch fails, extra): the whole R3F experience unmounts with 2 uncaught errors; static HTML stays readable. Not run on BEFORE, so not attributed to Step 4.

## Phase D results

### D1. 33-shot visual regression, AFTER build (Steps 1-4), DESKTOP SIMULATION

Build served: copy of the AFTER build (`gm-after\dist\client`) via `serve.mjs` on :4399, then stopped. Command: `node cdp.mjs screens --vps=desktop,mobile,landscape --out=<task dir> --tag=after-c6a`. Output: `after-c6a-screens/{desktop,mobile,landscape}/*.png` (33 PNGs) plus `positions.json`; run log `screens-after-c6a.log`.

Overlay check: in all three viewports the overlay was already gone before the shots began (`overlayGoneAtStart` true, extra overlay wait 0 ms; intro ready at 1475 / 1266 / 1089 ms). `overlayPresent` was false for all 33 shots, and every actual scrollY equals the requested scrollY. No shot shows the overlay or an unfinished intro, and the intro was not held in any of these runs.

Gate: `node gate.mjs baseline-screens\<vp> after-c6a-screens\<vp> --vp=<vp>`. Thresholds from `gatelib.mjs`: meanAbs <= floor+0.05 (desktop 0.801, mobile/landscape 0.054), %>8 <= floor+0.5pp (desktop 1.776, mobile/landscape 0.502), |dLum| <= 0.01, maxTile <= 25 desktop / 8 mobile and landscape, desktop bottom 90 px masked. Reference is the ORIGINAL `baseline-screens`.

Desktop (1440x900), limits 0.801 / 1.776 / 0.01 / 25:

| shot | meanAbs | %>8 | dLum | maxTile | result |
|---|---|---|---|---|---|
| ch1-early | 0.000 | 0.000 | 0.0000 | 0.01 | PASS |
| ch1-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch2-mid | 0.162 | 0.762 | 0.0014 | 4.23 | PASS |
| ch3-mid | 0.083 | 0.414 | -0.0016 | 2.59 | PASS |
| ch4-mid | 0.000 | 0.000 | 0.0000 | 0.01 | PASS |
| ch5-mid | 0.000 | 0.000 | 0.0000 | 0.01 | PASS |
| ch6-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch7-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch8-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch9-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch9-late | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |

Mobile (393x851 @2.75), limits 0.054 / 0.502 / 0.01 / 8:

| shot | meanAbs | %>8 | dLum | maxTile | result |
|---|---|---|---|---|---|
| ch1-early | 0.002 | 0.012 | -0.0021 | 2.74 | PASS |
| ch1-mid | 0.004 | 0.000 | -0.0015 | 0.90 | PASS |
| ch2-mid | 0.002 | 0.012 | 0.0025 | 2.53 | PASS |
| ch3-mid | 0.001 | 0.000 | 0.0008 | 0.63 | PASS |
| ch4-mid | 0.002 | 0.006 | -0.0016 | 1.62 | PASS |
| ch5-mid | 0.002 | 0.008 | -0.0016 | 1.98 | PASS |
| ch6-mid | 0.001 | 0.000 | -0.0001 | 0.82 | PASS |
| ch7-mid | 0.001 | 0.002 | 0.0014 | 2.67 | PASS |
| ch8-mid | 0.002 | 0.011 | 0.0023 | 2.39 | PASS |
| ch9-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch9-late | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |

Landscape (851x393 @2.75), limits 0.054 / 0.502 / 0.01 / 8:

| shot | meanAbs | %>8 | dLum | maxTile | result |
|---|---|---|---|---|---|
| ch1-early | 0.001 | 0.001 | 0.0009 | 1.95 | PASS |
| ch1-mid | 0.003 | 0.013 | 0.0031 | 3.79 | PASS |
| ch2-mid | 0.000 | 0.000 | -0.0004 | 0.43 | PASS |
| ch3-mid | 0.002 | 0.011 | -0.0015 | 3.71 | PASS |
| ch4-mid | 0.002 | 0.001 | -0.0016 | 1.69 | PASS |
| ch5-mid | 0.002 | 0.004 | 0.0007 | 2.24 | PASS |
| ch6-mid | 0.002 | 0.010 | 0.0019 | 3.64 | PASS |
| ch7-mid | 0.000 | 0.001 | 0.0003 | 0.63 | PASS |
| ch8-mid | 0.002 | 0.008 | -0.0012 | 3.58 | PASS |
| ch9-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch9-late | 0.000 | 0.000 | 0.0000 | 0.01 | PASS |

Result: 33/33 PASS (desktop 11/11, mobile 11/11, landscape 11/11). Every metric is far below its limit; the worst margins are desktop ch2-mid %>8 0.762 of 1.776, and landscape ch1-mid maxTile 3.79 of 8.

Informational: after-c6a vs after-c7 (Step 3 only screenshots), same gate settings, to isolate Step 4's own effect:
- Mobile and landscape: all 22 PASS, max meanAbs 0.006 (mobile ch7-mid), max maxTile 4.62 (mobile ch7-mid), max |dLum| 0.0041. This is the same size as the c6a-vs-baseline differences, so Step 4 adds no visible change on those viewports.
- Desktop: all 11 PASS. Differences concentrate in ch1-early (0.104, tile 5.40), ch2-mid (0.205), ch5-mid (0.147, dLum 0.0039) and ch9-late (meanAbs 0.674, %>8 1.256, maxTile 14.96, still inside the desktop limits). The ch9-late difference is not Step 4 drift away from the baseline: c6a vs baseline is 0.000 on that shot, so the c7 desktop ch9-late shot is the one that differs from both. Desktop ch9-late is an animated end-of-page frame; I did not investigate further.
- Full output: `gate-after-c6a.log`.

### D2. Real tree: tests, type check, build

Run in `C:\Users\Syedk\omni\Grandmotors`. Nothing was serving the real `dist` (only the astro dev server on :4321, untouched; :4399 server already stopped).

| command | result |
|---|---|
| `npm test` (vitest 5.0.3) | 29 test files passed, 331 tests passed, 0 failed, 3.5 s |
| `npm run check` (astro check) | 174 files, 0 errors, 0 warnings, 16 hints. The hints are pre-existing deprecation notes (for example `React.FormEvent`, `document.execCommand`) |
| `npm run build` | exit 0, server built, 7 static routes prerendered including `/index.html`. Output contains one vite advisory: "Some chunks are larger than 500 kB after minification". Not an error; I did not check whether it predates Steps 1-4 |

### D3. Integrity

- `out/step4-src-hashes.json`: 17 files re-hashed (SHA-256), 17 match, 0 mismatches. This was done after the screenshot run, `npm test`, `npm run check` and `npm run build`.
- `git log -1 --oneline`: `d7e2df2 My watermark added`. `git rev-list --count d7e2df2..HEAD` = 0. No stash entries.
- `git diff --cached` is empty: nothing staged.
- `git status --porcelain`: 4 modified (`HeroVehicle.tsx`, `CinematicIntro.tsx`, `ExperienceRoot.tsx`, `DeviceTier.ts`), untracked: `SceneWarmup.tsx`, `ShadowFreeze.tsx`, `materialSplit.ts` and test, `shaderWarmup.ts` and test, `shadowSignature.ts` and test, `DeviceTier.test.ts`, `introGate.ts` and test, `sceneReady.ts` and test, plus `.agents/` and `.kiro/specs/mobile-3d-intro-perf-fix/`. This is exactly Steps 1-4 as uncommitted work. `dist` is ignored, so the real build did not add status entries.

### D4. Cleanup

- Servers: the :4399 static server is stopped. :4321 (astro dev) was not touched and is still listening. Nothing on :4398 or :4399.
- Headless Chrome: none of the harness Chrome instances remain, and no `chrome-profile-*` directories exist under `.agents/`. I did not kill any other chrome.exe (these belong to your own browsing). The older `Temp\HeadlessChrome*` and `HeadlessEdge*` directories date from Oct 11 and Oct 19, before this work, so I left them.
- `gm-after`: deleted. Its `node_modules` junction was removed first with `cmd /c rmdir`.
- `gm-before`: its `node_modules` junction was removed first and all contents were deleted, but the empty root folder `C:\Users\Syedk\AppData\Local\Temp\gm-before` could not be removed ("being used by another process"). It is empty. I could not identify the holder (probably an open terminal or indexer with it as current directory); closing that terminal and running `rmdir C:\Users\Syedk\AppData\Local\Temp\gm-before` will finish it.
- Real `node_modules`: still present, 317 top-level entries before and after the junction removal.

## Open issues (nothing changed for any of them)

1. Residual PMREM task (330-490 ms, inside the title reveal window) and a measured title pop at 1x. Options are in `step4-startup.md`. Needs a user decision.
2. Warm-up worst cases against the "~7.5 s" overlay criterion: case c 7.86 s (5 s warm-up timeout plus the first-frame link) and g4 7.82 s (by design 7.0 s plus 0.8 s fade). On a real phone case c would be longer.
3. HDR fetch failure (g3) unmounts the whole experience with uncaught errors; context loss that is never restored leaves a dead canvas (f3/f4, Step 8). Neither was compared against BEFORE.

## Limitations

- DESKTOP SIMULATION only: desktop GPU, CDP CPU multiplier, no phone, no real thermal or memory pressure.
- Screenshot gate: one capture per shot per viewport, compared with the baseline using the revised noise floors; 3.5 s settle per shot.
- Phase B used 3 trials per condition; Phase C used one run per case.
- No harness code was changed in Phase D. The `screens` mode, `serve.mjs` and `gate.mjs` were reused as they were.
