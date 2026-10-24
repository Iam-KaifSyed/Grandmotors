# GrandMotors 3D intro performance fix: progress note (handoff)

Written at the end of the session. All performance numbers below are DESKTOP SIMULATION (headless Chrome on a desktop GPU, CPU slowed by a multiplier, GPU not throttled). Nothing has been measured on the Redmi Note 9 Pro.

## 1. Completed and verified (all uncommitted, base commit d7e2df2)

| Step | Change | Verification |
|---|---|---|
| 1 | Transparent-panel side-split (HeroVehicle.tsx, materialSplit.ts) | 33 shots pass; probe: 0 material re-evaluations per frame (was ~268); mobile 6x slow-scroll mean frame 59.3 -> 28.7 ms |
| 2 | Mobile DPR startup race (DeviceTier.ts, ExperienceRoot.tsx) | dprTimeline single entry (mobile DPR 1 from the start); 33 shots pass |
| 3 | Shadow-map freeze (ShadowFreeze.tsx, shadowSignature.ts) | 33 shots pass; 0 shadow passes while idle/scrolling; re-armed on resize/context restore; mobile 6x slow-scroll 28.7 -> 26.7 ms |
| 4 | Async shader precompile behind the intro (SceneWarmup.tsx, shaderWarmup.ts, sceneReady.ts, introGate.ts, CinematicIntro.tsx gating) | 33 shots pass; npm test 331 tests; check 0 errors/0 warnings; build ok; fault cases a-f pass (faults.md) |

Revised visual gate: `visual-gate.md` (meanAbs, %>8, |dLum|<=0.01 at 4 dp, 32x32 maxTile). Full Step 4 evidence: `step4-startup.md`, `faults.md`, `step4-verification.md`.

## 2. Open findings (decisions pending, nothing changed for them)

- Step 4 does NOT fully remove the freeze. The 2.0-2.4 s link wait is gone, but a 330-490 ms task remains inside the title reveal. About 300 ms of it is the synchronous link of the PMREM GGX filter shader for the HDR environment map, triggered when the assets resolve. Measured title pop on mobile 1x: opacity jumps to ~0.71 after a 341 ms frame gap.
- Timeout cases: compileAsync hang -> overlay gone at 7.86 s after intro mount (5 s warm-up timeout + the 2.4 s first-frame synchronous link that blocks the main thread). HDR request hang -> 7.82 s (7.0 s hard timeout + 0.8 s fade). Accepted temporarily, not approved as final. Timers cannot interrupt synchronous JS or shader-link work.
- HDR fetch failure unmounts the whole 3D experience (2 uncaught errors; page text stays usable). Not compared with the pre-Step-4 build.
- Context loss that is never restored leaves a dead canvas (belongs to Step 8).
- The Redmi Note 9 Pro shows no noticeable scrolling improvement (tested against the Astro dev server on 4321).

## 3. Working-tree state (nothing committed, nothing staged, HEAD = d7e2df2)

Modified: `src/components/3d/HeroVehicle.tsx`, `src/components/CinematicIntro.tsx`, `src/components/ExperienceRoot.tsx`, `src/lib/DeviceTier.ts`.

Untracked, Steps 1-4: `3d/SceneWarmup.tsx`, `3d/ShadowFreeze.tsx`, `3d/materialSplit.ts` (+test), `3d/shaderWarmup.ts` (+test), `3d/shadowSignature.ts` (+test), `lib/DeviceTier.test.ts`, `lib/introGate.ts` (+test), `lib/sceneReady.ts` (+test).

The 17 Step 1-4 files match `.agents/tasks/perf-3d-intro/out/step4-src-hashes.json` (checked at the end of this session: 0 changed).

**Two extra untracked files from an interrupted task (4b-A), NOT part of the verified work:**
- `src/components/3d/envPrecompile.ts` (9 KB) and `src/components/3d/EnvPrecompileRunner.tsx` (1.4 KB).
- Nothing imports them (ExperienceRoot.tsx hash unchanged), so they are inert: not served, not bundled. No tests, never reviewed or measured. Decide tomorrow whether to keep, finish or delete them (deleting needs your OK).

Other untracked: `.agents/`, `.kiro/specs/mobile-3d-intro-perf-fix/`.

Spec: `.kiro/specs/mobile-3d-intro-perf-fix/tasks.md`. Done: 3.x, 5.1-5.3, 7.1, 7.2, 8.x. I added 7.5 (title hitch, Option 1), 7.6 (timeout investigation), 7.7 (verify 4b) and 7.8 (isolated phone build); all four are `not_started`. Not started: tasks 1 and 2 (exploration and preservation tests), 4, 5.4+, 6, 7.3 (HDR), 7.4, 9, 10, 11, 12.
## 4. What we were investigating when we stopped

Why the Redmi shows no scrolling improvement. Findings so far:

1. Steps 1-4 ARE in the source the Astro dev server (4321) was serving. I fetched the served files and found the markers: ExperienceRoot (`getSyncTier`, `resolveCanvasConfig`, `ShadowFreeze`, `SceneWarmup`), HeroVehicle (`applySideSplit`, `disposeSideSplit`, `tuneTransparent`), CinematicIntro (`sceneReady`, `planIntro`, `INTRO_TIMING`), DeviceTier, ShadowFreeze, SceneWarmup (`warmUpScene`, `setFrameloop`; `compileAsync` correctly lives in shaderWarmup.ts). So the code was present; this is not a missing-change problem. Not yet checked: whether the phone's browser used a stale cached page.
2. The dev server ran with the network-visible option on, so it listened on all interfaces. Machine LAN IPs: Ethernet 192.168.1.3, Wi-Fi 192.168.1.8.
3. Likely (UNVERIFIED) reasons the desktop gains do not show on the phone:
   - The dev server is not representative: unminified modules, development code paths in React and three, on-demand transforms, the HMR client, and no long-lived cache for the 28 MB of GLBs. A production build is needed before judging.
   - My simulations throttle only the CPU; the GPU was a fast desktop GPU. Steps 1-3 mostly cut CPU/driver work and empty shadow passes. If the phone is GPU-bound, those gains would not show. GPU cost items untouched by design: the floor reflector (second full scene render at 2048^2 plus blur), the 8x MSAA + bloom composer, ~240-480 draw calls and 0.8-1.07 M triangles per frame. On the desktop GPU the reflector was ~37% of GPU frame time. Adreno 618 cost is unmeasured.
   - Estimated GPU memory (arithmetic, not measured) was ~520 MB+ before the shadow-map change; memory pressure or thermal throttling are possible.
   - Step 5/6 work (duplicate animation loops, demand rendering) has not been done yet.
4. Tools on this PC: adb not found on PATH or at %LOCALAPPDATA%\Android\Sdk\platform-tools. Desktop Chrome is at C:\Program Files\Google\Chrome\Application\chrome.exe (version not read). chrome://inspect ships its own adb, so a separate adb install is not required for USB debugging.

## 5. Commands, builds and tests at stop time

- Everything is stopped. At the end of the session nothing was listening on 4321, 4397, 4398, 4399 or 4400; no node/vitest/astro/cdp/serve processes; no harness Chrome.
- I stopped your Astro dev server (process tree 16732 -> 16508) because your message said "Do stop my existing Astro Dev Server". It was started from a PowerShell terminal with the npm dev script plus the network-visible flag. If "stop" was a typo for "do not stop", just restart it; nothing is lost.
- I also stopped two temporary static servers left by an interrupted task (4397, 4398).
- Interrupted tasks: 4b-A (envPrecompile prototype) and 7.8 (phone build). The 7.8 run finished the build but was cancelled before verification, the manifest or the LAN server script.

## 6. Temporary files and directories that still need attention

| Path | What | Action |
|---|---|---|
| `C:\Users\Syedk\gm-phone-build\repo` | Isolated copy of the working tree, production build done at 02:34 (`repo\dist\client`). NOT verified: markers, manifest, source-identity check and LAN server script were not done. `analysis.json`, `analyze.mjs`, `build.log` were left by the cancelled run and not reviewed. It contains the two unwired 4b-A files (unreferenced). | Verify or rebuild tomorrow. Its `node_modules` is a JUNCTION to the real node_modules: delete with `cmd /c rmdir` on the junction FIRST, never recursively through it |
| `%LOCALAPPDATA%\Temp\gm-4b`, `gm-4b-base` | Prototype copies from 4b-A (may hold node_modules junctions) | Remove junctions with `cmd /c rmdir` first, then delete |
| `%LOCALAPPDATA%\Temp\gm-before` | Empty folder, locked by something | `rmdir` once the lock is gone |
| `.agents/tasks/perf-3d-intro/` | All harness, screenshots, outputs and notes (kept on purpose) | Keep |
| `dist/` in the real repo | Last real build (Phase D), ignored by git | Fine |
## 7. Exact next steps for tomorrow

0. Optional first: tell me whether stopping the dev server was intended, and whether to keep or delete the two unwired 4b-A files.
1. READ-ONLY investigation: no code changes, no commits, no deploys.
2. Re-verify what the phone was served: restart the dev server only if you want to repeat the check; compare the served source against the Step 1-4 markers above, and check the phone did not use a cached page.
3. Verify the isolated production build at `C:\Users\Syedk\gm-phone-build\repo\dist\client` (or rebuild it in a fresh isolated copy): source identical to the working tree, Step 1-4 markers present in the built chunks, minified production bundle, a `build-id.json` manifest in the isolated output only, and a LAN-capable static server script under `.agents/` (loopback by default; bound to all interfaces only when you start it). Do not start it on the LAN without your say-so.
4. Phone test procedure (USB remote debugging, preferred): enable Developer options and USB debugging on the Redmi, connect by USB, open desktop Chrome at chrome://inspect#devices, add a forwarding rule for TCP 4400 to the PC (localhost:4400), open that address in Chrome on the phone, and confirm the version by opening `/build-id.json`. Record Performance traces from the inspect window while scrolling the same 9 chapters (slow, fast, idle, repeat). Fallback without USB: open the PC's LAN address (Wi-Fi 192.168.1.8) on the phone, after the Windows firewall allows the chosen TCP port on a Private network.
5. Decide what is measurable on the phone and what is not (table below), then capture evidence BEFORE proposing any change.
6. Only after reviewing the evidence together: agree on the next change (4b-A title hitch, Step 5, Step 6, or something GPU-related). Do not reduce reflections, bloom, resolution, textures or model quality without evidence and your approval.

### What can and cannot be measured on the phone (to confirm tomorrow)

| Question | Measurable? | How |
|---|---|---|
| Dropped frames / frame times | Yes | DevTools Performance trace: Frames track, rAF interval; or an in-page rAF recorder |
| Main-thread (CPU/JS) cost per frame | Yes | Trace main thread, long tasks, script time in the rAF callback |
| GPU-process busy time, compositor | Partly | Trace GPU track shows GPU-process task time, but not true shader execution time |
| True GPU time per frame | Only if the phone exposes `EXT_disjoint_timer_query_webgl2` (to be tested, not assumed) | In-page query |
| CPU-bound vs GPU-bound | Inferable | Frame interval long while the main thread is mostly idle = GPU/compositor-bound; main thread busy near the frame interval = CPU-bound |
| Draw calls, triangles, programs, textures, geometries | Yes (page-side) | `renderer.info` read via a harness hook or the console |
| Memory pressure | Indirect | JS heap via the trace Memory option; context-loss/reload events; process memory only via `adb shell dumpsys meminfo` (needs adb); GPU memory is not directly visible, only estimated from texture and render-target sizes |
| Thermal throttling | Indirect | Repeat runs, compare first versus later runs |

## 8. Pending user decisions

- 4b-A: pursue Option 1 (start the PMREM/program link before the title tween, measure at least 3 trials) or alternatives.
- Whether the ~7.8 s timeout fallback is acceptable as final.
- Keep or delete the two unwired 4b-A source files.
- Then: Step 5 (redundant per-frame work, one animation loop), Step 6 (demand rendering), Step 7 (self-host HDR after licence/hash check), Step 8 (context loss, visibility, orientation).
