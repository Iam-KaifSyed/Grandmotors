# Visual-regression gate: revision and sensitivity proof

All figures are **DESKTOP SIMULATION** screenshots (headless Chrome, RTX 4070 Ti SUPER, CDP device emulation). Scripts: `gatelib.mjs` (metrics + thresholds), `gate.mjs` (per-file gate CLI), `sensitivity.mjs` (synthetic perturbations). Raw sensitivity output: `out/gate-sensitivity-notile.json`, `out/gate-sensitivity-tile.json`.

## 1. Why "luminance equal to 2 decimals" is unreliable

Second baseline run: `noise/baseline2-screens/{mobile,desktop}` (same commit `d7e2df2`, same harness). No second landscape baseline exists. I did not capture one, because that would need the app reverted. Landscape therefore uses the mobile floor (same DSF 2.75, Redmi UA, DPR 1, same render path).

Baseline vs baseline2, per viewport (max over 11 files; desktop masked bottom 90 px):

| Viewport | meanAbs | % px >8 | max \|Δlum\| (4 dp) | max 32×32 tile meanAbs | Files failing the strict 2-dp rule |
|---|---|---|---|---|---|
| mobile | 0.004 | 0.002 | 0.0022 (ch7) | 1.30 | 2: ch7 43.5870→43.5848 (43.59 vs 43.58); ch8 27.5747→27.5752 (27.57 vs 27.58) |
| desktop | 0.751 (ch9-late) | 1.276 | **0.0039** (ch5) | 16.78 (ch9-late sparks) | 0 |
| landscape | (mobile floor used) | | | | |

- The unmodified app fails the strict rule on 2 of 22 re-runs. A shift of 0.0005 (mobile ch8) "fails", while desktop ch5 shifts 0.0039 and passes, only because 50.9993 and 50.9954 both round to 51.00. The rule tests which side of an x.xx5 boundary the mean lands on, not how far it moved.
- Step 1 (side-split, `after-c3a`) Δlum is ≤ 0.0030 on every file, which is inside the measured noise (0.0039). The 4 files that "failed" the strict rule:
  - mobile ch1-mid: 14.7678→14.7649 (Δ −0.0029)
  - mobile ch8-mid: 27.5747→27.5766 (Δ +0.0019)
  - landscape ch1-early: 12.4163→12.4148 (Δ −0.0015)
  - desktop ch8-mid: 33.2453→33.2423 (Δ −0.0030)

## 2. Revised gate (per file, vs `baseline-screens`)

| Check | Rule | mobile / landscape limit | desktop limit (mask 90 px) | Justification |
|---|---|---|---|---|
| meanAbs | ≤ noise floor + 0.05 (unchanged) | 0.054 | 0.801 | Original rule. On mobile it sits below the smallest brightness ±2% effect (0.069). On desktop it is weak because of HUD and progress-bar sparks, so desktop relies on Δlum and tile. |
| % px with any channel diff > 8 | ≤ noise floor % + 0.5 pp | 0.502 % (≈12.6k of 2.53 Mpx) | 1.776 % (≈5.8k of 1.17 Mpx) | Covers measured noise (0.002 % / 1.276 %) and the step-1 maximum (0.010 % / 1.215 %). Blur and 1-px shifts produce ≥ 1.305 % on mobile and ≥ 1.699 % on desktop. |
| \|Δluminance\| (4 dp, `pngdiff --lumExact`) | ≤ 0.01 | 0.01 | 0.01 | 2.5× the max measured noise (0.0039) and 3.3× the max step-1 shift (0.0030). The smallest required perturbation shifts it by 0.0349, 3.5× above the limit. |
| max 32×32 tile meanAbs | ≤ fixed limit | 8 | 25 | **Added after §3.** Mobile noise is 1.30, and the highest value in any accepted capture is 2.73 (landscape c3a), so the limit has about 2.9× headroom. Desktop noise is 16.78 (sparks), so 25 gives 1.5×. Local changes measure ≥ 27 on mobile/landscape and ≥ 31 on desktop. |

A file passes only if all four checks pass. Run: `node gate.mjs baseline-screens\<vp> <cand>\<vp> --vp=<vp>`; desktop masking is applied automatically.

## 3. Sensitivity proof

Each perturbation was applied in memory to an independent capture of the unmodified look: `noise/baseline2-screens` for mobile and desktop, and `after-c3a-screens` for landscape. Each perturbed image was gated against `baseline-screens`. The table shows files caught out of 11.

| Perturbation | mobile | landscape | desktop | Smallest effect (mobile / landscape / desktop) |
|---|---|---|---|---|
| none (control, must pass) | 0 | 0 | 0 | — |
| brightness ×1.02 | 11 | 11 | 11 | \|Δlum\| 0.0685 / 0.0992 / 0.0583 |
| brightness ×0.98 | 11 | 11 | 11 | \|Δlum\| 0.1067 / 0.1879 / 0.1190 |
| gamma +2 levels (128→130) | 11 | 11 | 11 | \|Δlum\| 0.160 / 0.174 / 0.140 |
| gamma −2 levels (128→126) | 11 | 11 | 11 | \|Δlum\| 0.143 / 0.171 / 0.123 |
| 1-px shift x | 11 | 11 | 11 | meanAbs 0.955 / 1.067 / 1.165 |
| 1-px shift y | 11 | 11 | 11 | meanAbs 0.921 / 1.047 / 1.255 |
| box blur r=1 (3×3, sharpness/DPR loss) | 11 | 11 | 11 | %>8 1.956 / 2.188 / 2.821 |
| brightest 40×40 in centre darkened 30 % (missing highlight) | 11 | 11 | 11 | \|Δlum\| 0.0372 / 0.0349 / 0.0646; tile ≥ 27 |
| brightest 40×40 moved 12 px, mean-preserving: **without tile check** | 9 | 4 | **1** | Δlum ≈ noise; tile 46–148 on the missed files |
| same, **with tile check (final gate)** | 10 | 10 | 11 | The one miss per mobile viewport is ch5-mid, where that block is uniform: meanAbs 0.000, tile 0.01 / 0.78, so the image is effectively unchanged |
| geometric-centre 40×40 −30 % (info only; mostly near-black area) | 7 | 7 | 7 | The misses change a block of dark pixels by tile 1–7 |

The three original-style global checks already caught every required perturbation (brightness ±2 %, gamma ±2, 1-px shift, blur, local darkening) on all 33 files. They missed a mean-preserving local change: a highlight moving 12 px was caught on only 1/11 desktop files. I added the 32×32 tile check for that case, and it is now caught everywhere the image actually changed.

## 4. Step 1 (`after-c3a`) under the final gate

All 33 files PASS.

| Shot | mobile meanAbs / %>8 / Δlum / tile | landscape meanAbs / %>8 / Δlum / tile | desktop meanAbs / %>8 / Δlum / tile |
|---|---|---|---|
| ch1-early | 0.001 / 0.001 / −0.0011 / 1.51 | 0.001 / 0.003 / −0.0015 / 2.73 | 0.104 / 0.487 / +0.0003 / 5.40 |
| ch1-mid | 0.004 / 0.000 / −0.0029 / 0.78 | 0.001 / 0.000 / +0.0006 / 0.88 | 0.000 / 0.000 / 0.0000 / 0.00 |
| ch2-mid | 0.002 / 0.005 / +0.0016 / 1.61 | 0.001 / 0.003 / +0.0012 / 1.06 | 0.201 / 0.963 / +0.0017 / 5.26 |
| ch3-mid | 0.001 / 0.003 / +0.0013 / 0.96 | 0.000 / 0.001 / −0.0001 / 0.34 | 0.001 / 0.000 / −0.0011 / 0.05 |
| ch4-mid | 0.000 / 0.001 / +0.0001 / 0.24 | 0.002 / 0.003 / −0.0017 / 1.93 | 0.643 / 1.215 / −0.0004 / 15.94 |
| ch5-mid | 0.001 / 0.001 / −0.0009 / 1.12 | 0.001 / 0.000 / −0.0008 / 0.78 | 0.000 / 0.000 / 0.0000 / 0.01 |
| ch6-mid | 0.002 / 0.005 / −0.0008 / 1.73 | 0.001 / 0.001 / +0.0009 / 1.80 | 0.000 / 0.000 / 0.0000 / 0.01 |
| ch7-mid | 0.001 / 0.001 / −0.0002 / 0.59 | 0.001 / 0.001 / +0.0008 / 1.77 | 0.000 / 0.000 / 0.0000 / 0.00 |
| ch8-mid | 0.002 / 0.010 / +0.0019 / 1.50 | 0.000 / 0.000 / −0.0001 / 0.44 | 0.100 / 0.524 / −0.0030 / 2.82 |
| ch9-mid | 0.000 / 0.000 / 0.0000 / 0.00 | 0.000 / 0.000 / 0.0000 / 0.00 | 0.000 / 0.000 / 0.0000 / 0.00 |
| ch9-late | 0.000 / 0.000 / 0.0000 / 0.00 | 0.000 / 0.000 / 0.0000 / 0.01 | 0.751 / 1.276 / +0.0023 / 16.78 |
