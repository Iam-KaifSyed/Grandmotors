# Step 4c verification

All numbers are DESKTOP SIMULATION (headless Chrome over CDP). No phone was measured.

## Phase 1

### 1. Real tree (d7e2df2 + uncommitted Steps 1-4 + 4c)
- `npm test`: 30 files, 352 tests, all passed.
- `npm run check`: 0 errors, 0 warnings, 16 hints (178 files).
- `npm run build`: exit 0 on first try (no EPERM). A dev server on 4321 (pid 17048) was left alone.
- Note: the build refreshed the (untracked/ignored) real `dist/`.

### 2. Isolation
- Copies: `C:\Users\Syedk\gm-4c\before` and `\after` (node_modules junctioned). `before` has the 7 changed files restored from `backup/perf-steps-1-4-checkpoint-2026-10-23` and quietWait.ts / quietWait.test.ts removed.
- src diff before vs after: exactly the 9 4c files (7 changed + 2 new). `after/src` vs real `src`: 0 differences (SHA256 per file).
- Both builds exit 0. Main chunks: BEFORE `ExperienceRoot.DSPrvavH.js` (1471770 B); AFTER `ExperienceRoot.BCyQxMWE.js` (1473608 B). `client.Dm6W1rWB.js` identical in both.
- AFTER contains `gm:warm-quiet-wait` and a second `hardTimeout:3` (mobile) next to `hardTimeout:7`; BEFORE has neither (only `hardTimeout:7`).
- Served on loopback only: 4401 before, 4402 after (serve-lan.mjs). 4400 untouched.

### 3. 33-shot visual regression (after-4c vs ORIGINAL baseline-screens)
`after-4c-screens/` (cdp.mjs screens, tag after-4c, url http://127.0.0.1:4402/). Overlay gone before the first shot in all 3 viewports (extra wait 0 ms); `overlayPresent` false in all 33 shots.

Gate results: desktop 11/11 PASS, mobile 11/11 PASS, landscape 11/11 PASS. Full per-file output: `gate-after-4c.log`.

Desktop (limits meanAbs<=0.801, %>8<=1.776, |dLum|<=0.01, maxTile<=25, bottom 90px masked):

| shot | meanAbs | %>8 | dLum | maxTile | |
|---|---|---|---|---|---|
| ch1-early | 0.000 | 0.000 | 0.0001 | 0.36 | PASS |
| ch1-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch2-mid | 0.162 | 0.762 | 0.0014 | 4.23 | PASS |
| ch3-mid | 0.001 | 0.000 | -0.0011 | 0.05 | PASS |
| ch4-mid | 0.000 | 0.000 | -0.0000 | 0.00 | PASS |
| ch5-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch6-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch7-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch8-mid | 0.000 | 0.000 | -0.0000 | 0.00 | PASS |
| ch9-late | 0.751 | 1.276 | 0.0023 | 16.78 | PASS |
| ch9-mid | 0.000 | 0.000 | -0.0000 | 0.00 | PASS |

Mobile (limits meanAbs<=0.054, %>8<=0.502, maxTile<=8):

| shot | meanAbs | %>8 | dLum | maxTile | |
|---|---|---|---|---|---|
| ch1-early | 0.003 | 0.010 | -0.0012 | 2.38 | PASS |
| ch1-mid | 0.007 | 0.013 | -0.0005 | 2.38 | PASS |
| ch2-mid | 0.005 | 0.017 | 0.0018 | 4.50 | PASS |
| ch3-mid | 0.002 | 0.007 | -0.0001 | 2.59 | PASS |
| ch4-mid | 0.004 | 0.016 | -0.0017 | 2.01 | PASS |
| ch5-mid | 0.004 | 0.010 | -0.0009 | 4.50 | PASS |
| ch6-mid | 0.004 | 0.009 | 0.0009 | 4.50 | PASS |
| ch7-mid | 0.003 | 0.009 | 0.0008 | 2.31 | PASS |
| ch8-mid | 0.004 | 0.009 | 0.0007 | 4.50 | PASS |
| ch9-late | 0.003 | 0.009 | 0.0000 | 4.50 | PASS |
| ch9-mid | 0.003 | 0.009 | 0.0000 | 4.50 | PASS |

Landscape (same limits as mobile):

| shot | meanAbs | %>8 | dLum | maxTile | |
|---|---|---|---|---|---|
| ch1-early | 0.000 | 0.001 | -0.0005 | 0.89 | PASS |
| ch1-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |
| ch2-mid | 0.000 | 0.000 | 0.0004 | 0.49 | PASS |
| ch3-mid | 0.000 | 0.000 | 0.0003 | 0.42 | PASS |
| ch4-mid | 0.001 | 0.000 | -0.0009 | 0.69 | PASS |
| ch5-mid | 0.000 | 0.000 | -0.0004 | 0.80 | PASS |
| ch6-mid | 0.000 | 0.000 | 0.0002 | 0.50 | PASS |
| ch7-mid | 0.000 | 0.001 | 0.0002 | 0.35 | PASS |
| ch8-mid | 0.000 | 0.001 | 0.0001 | 0.26 | PASS |
| ch9-late | 0.000 | 0.000 | -0.0000 | 0.01 | PASS |
| ch9-mid | 0.000 | 0.000 | 0.0000 | 0.00 | PASS |

Informational, after-4c vs after-c6a: all three viewports RESULT PASS (`gate-4c-vs-c6a.log`). Desktop: only ch3-mid (0.082) and ch9-late (0.751, same value as vs baseline) are non-zero.

### 4. Overlay-removal timing (startrun, 3 interleaved trials, tag `4c`)
Raw JSON: `out/{before,after}-4c-runN-{vp}-cpuX.json`; full metric tables `summary-4c.md`; compact tables `timing-4c-tables.txt`. before = pre-4c (4401), after = 4c (4402). Times in ms. rel = overlay removed minus intro mount. All warm reasons: `compiled`.

Desktop 1440x900:

| cpu | ver | run | mount | removed (nav) | rel mount | warm (nav) | warm rel mount |
|---|---|---|---|---|---|---|---|
| 1x | before | 1/2/3 | 306 / 295 / 328 | 3285 / 3276 / 3310 | 2979 / 2981 / 2982 | 1807 / 1544 / 1582 | 1501 / 1249 / 1254 |
| 1x | after | 1/2/3 | 331 / 317 / 340 | 3313 / 3302 / 3321 | 2982 / 2985 / 2981 | 1592 / 1517 / 1583 | 1261 / 1200 / 1244 |
| 4x | before | 1/2/3 | 1703 / 1405 / 1748 | 4775 / 4480 / 4809 | 3072 / 3075 / 3061 | 3342 / 3144 / 3326 | 1639 / 1739 / 1577 |
| 4x | after | 1/2/3 | 1565 / 1437 / 1432 | 4717 / 4518 / 4496 | 3152 / 3080 / 3064 | 3237 / 3370 / 3250 | 1672 / 1933 / 1818 |

Median rel mount: 1x before 2981, after 2982 (+1); 4x before 3072, after 3080 (+8). Desktop timing unchanged (well within 50 ms).

Mobile 393x851 @2.75, Redmi UA:

| cpu | ver | run | mount | removed (nav) | rel mount | warm (nav) | warm rel mount |
|---|---|---|---|---|---|---|---|
| 1x | before | 1/2/3 | 371 / 310 / 306 | 3380 / 3314 / 3316 | 3009 / 3004 / 3010 | 1462 / 1458 / 1398 | 1091 / 1148 / 1092 |
| 1x | after | 1/2/3 | 381 / 347 / 337 | 3392 / 3354 / 3341 | 3012 / 3007 / 3005 | 1539 / 1435 / 1446 | 1158 / 1088 / 1110 |
| 4x | before | 1/2/3 | 1550 / 1621 / 1477 | 4744 / 4709 / 4549 | 3194 / 3088 / 3072 | 3087 / 2936 / 2926 | 1537 / 1315 / 1449 |
| 4x | after | 1/2/3 | 1343 / 1420 / 1417 | 4382 / 4478 / 4479 | 3039 / 3058 / 3062 | 2911 / 2987 / 2966 | 1568 / 1567 / 1548 |

Median rel mount: 1x before 3009, after 3007; 4x before 3088, after 3058. Max over all mobile runs: 3194 ms (<= 3.8 s). Mobile unchanged.

Hold: in every run (both builds, all conditions) the scene was warm 1.1-1.9 s after intro mount, before the 3.0 s fade start, so the hold logic was NOT exercised; no run was held. Rel values slightly above 3000 at 4x are main-thread delay of the fade timer, not a hold (same in before and after). The mobile 3.0 s hard timeout and quiet-wait path are therefore untested by these runs (Phase 2).

Side note: this also means the 4c mobile hard-timeout cap (7 s -> 3 s) has no observable effect here; the "before" mobile build is equally fast when warm is early.

### 5. Harness changes
None to existing scripts. Added artifacts only: `4c-hashes-before.txt`, `srv-pids.txt`, `srv4401/4402.log/.err`, `screens-after-4c.log/.err`, `gate-after-4c.log`, `gate-4c-vs-c6a.log`, `startrun-4c.log/.err`, `summary-4c.md`, `timing-4c-tables.txt`, `after-4c-screens/`, `out/*-4c-run*.json`.

### 6. Cleanup / leftovers
- Servers on 4401 and 4402 stopped; 4400 and 4321 untouched. No harness Chrome left (user Chrome untouched).
- Kept: `C:\Users\Syedk\gm-4c\before` and `\after` (with dist builds and node_modules junctions) for Phase 2.
- Real-tree hashes of the 9 4c files unchanged vs recorded (0 diffs); HEAD d7e2df2; nothing staged; checkpoint branch still d10919bb80c611d8d9a1446b0739fa7f47c1fcaf.
- The real `dist/` was rebuilt by step 1.
- The `before` copy files restored via `git show` may differ from git blobs only in line endings/trailing newline (lengths differ by 1 byte; content equivalent).
