// Gate sensitivity proof (harness-only, in-memory image manipulation; no app code, no files written
// except the JSON summary). For each viewport, take an independent second capture of the unmodified
// look (mobile/desktop: noise/baseline2-screens; landscape: after-c3a-screens, the step-1 capture that
// passed review, since no second landscape baseline exists), apply synthetic perturbations, and run the
// revised gate against baseline-screens. A "caught" file is one the gate FAILS.
// Usage: node sensitivity.mjs [--tile=mobile:5,landscape:5,desktop:25] [--noTile]
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decode, metrics, check, GATE, MASK } from './gatelib.mjs';

const D = import.meta.dirname;
const SRC = { mobile: 'noise/baseline2-screens/mobile', desktop: 'noise/baseline2-screens/desktop', landscape: 'after-c3a-screens/landscape' };
const tileArg = (process.argv.find((a) => a.startsWith('--tile=')) ?? '').split('=')[1];
const gate = { ...GATE, maxTile: { ...GATE.maxTile } };
if (tileArg) for (const kv of tileArg.split(',')) { const [k, v] = kv.split(':'); gate.maxTile[k] = Number(v); }
if (process.argv.includes('--noTile')) gate.maxTile = { mobile: null, landscape: null, desktop: null };

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
const copy = (img) => ({ ...img, px: Buffer.from(img.px) });
const mapPx = (img, f) => { const o = copy(img); for (let i = 0; i < o.px.length; i++) { if (img.bpp === 4 && i % 4 === 3) continue; o.px[i] = f(img.px[i]); } return o; };
const gammaFor = (to) => Math.log(to / 255) / Math.log(128 / 255); // mid-grey 128 -> `to`
const shift = (img, dx, dy) => {
  const o = copy(img);
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const sx = Math.min(img.w - 1, Math.max(0, x - dx)), sy = Math.min(img.h - 1, Math.max(0, y - dy));
    for (let k = 0; k < 3; k++) o.px[(y * img.w + x) * img.bpp + k] = img.px[(sy * img.w + sx) * img.bpp + k];
  }
  return o;
};
const boxBlur1 = (img) => {
  const o = copy(img);
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let k = 0; k < 3; k++) {
    let s = 0, n = 0;
    for (let yy = y - 1; yy <= y + 1; yy++) for (let xx = x - 1; xx <= x + 1; xx++) {
      if (xx < 0 || yy < 0 || xx >= img.w || yy >= img.h) continue; s += img.px[(yy * img.w + xx) * img.bpp + k]; n++;
    }
    o.px[(y * img.w + x) * img.bpp + k] = Math.round(s / n);
  }
  return o;
};
const lumAt = (img, x, y) => { const i = (y * img.w + x) * img.bpp; return 0.2126 * img.px[i] + 0.7152 * img.px[i + 1] + 0.0722 * img.px[i + 2]; };
// Brightest 40x40 block (step 4 px) inside the central 50% x 50% of the evaluated area (where the car is).
const brightestBlock = (img, H, S = 40) => {
  let best = { m: -1, x: 0, y: 0 };
  const x0 = Math.floor(img.w * 0.25), x1 = Math.floor(img.w * 0.75) - S, y0 = Math.floor(H * 0.25), y1 = Math.floor(H * 0.75) - S;
  for (let y = y0; y <= y1; y += 4) for (let x = x0; x <= x1; x += 4) {
    let s = 0; for (let yy = y; yy < y + S; yy += 2) for (let xx = x; xx < x + S; xx += 2) s += lumAt(img, xx, yy);
    if (s > best.m) best = { m: s, x, y };
  }
  best.meanLum = best.m / ((S / 2) * (S / 2)); return best;
};
const darken = (img, bx, by, S = 40, f = 0.7) => {
  const o = copy(img);
  for (let y = by; y < by + S; y++) for (let x = bx; x < bx + S; x++) for (let k = 0; k < 3; k++) { const i = (y * img.w + x) * img.bpp + k; o.px[i] = clamp(img.px[i] * f); }
  return o;
};

const gUp = gammaFor(130), gDn = gammaFor(126);
const PERTURB = [
  ['none (control)', (img) => img, false],
  ['brightness x1.02', (img) => mapPx(img, (v) => clamp(v * 1.02)), true],
  ['brightness x0.98', (img) => mapPx(img, (v) => clamp(v * 0.98)), true],
  ['gamma +2 levels (128->130)', (img) => mapPx(img, (v) => clamp(255 * Math.pow(v / 255, gUp))), true],
  ['gamma -2 levels (128->126)', (img) => mapPx(img, (v) => clamp(255 * Math.pow(v / 255, gDn))), true],
  ['1-px shift x', (img) => shift(img, 1, 0), true],
  ['1-px shift y', (img) => shift(img, 0, 1), true],
  ['box blur r=1 (3x3)', boxBlur1, true],
  ['local: brightest 40x40 in centre, -30%', (img, H) => { const b = brightestBlock(img, H); return darken(img, b.x, b.y); }, true],
  // Mean-preserving local change: the brightest centre block is moved 12 px right (a highlight/reflection
  // that lands in a different place). Global meanAbs/Δlum barely move; only a local check can see it.
  ['local: brightest 40x40 moved 12 px (mean-preserving)', (img, H) => {
    const b = brightestBlock(img, H); const o = copy(img); const S = 40, dx = 12;
    for (let y = b.y; y < b.y + S; y++) for (let x = b.x; x < b.x + S + dx; x++) for (let k = 0; k < 3; k++) {
      const sx = x - dx >= b.x ? x - dx : x + S; // swap: block content shifts right, uncovered strip gets what was to its right
      o.px[(y * img.w + x) * img.bpp + k] = img.px[(y * img.w + sx) * img.bpp + k];
    }
    return o;
  }, true],
  ['local: geometric centre 40x40, -30% (info)', (img, H) => darken(img, Math.floor(img.w / 2) - 20, Math.floor(H / 2) - 20), false],
];

const out = { gate, results: [] };
for (const vp of ['mobile', 'landscape', 'desktop']) {
  const files = readdirSync(join(D, 'baseline-screens', vp)).filter((x) => x.endsWith('.png')).sort();
  const ref = Object.fromEntries(files.map((f) => [f, decode(join(D, 'baseline-screens', vp, f))]));
  const src = Object.fromEntries(files.map((f) => [f, decode(join(D, SRC[vp], f))]));
  for (const [name, fn, mustCatch] of PERTURB) {
    const per = [];
    for (const f of files) {
      const H = ref[f].h - MASK[vp];
      const m = metrics(ref[f], fn(src[f], H), MASK[vp]); const r = check(vp, m, gate);
      per.push({ file: f, caught: !r.pass, fails: r.fails, meanAbs: +m.meanAbs.toFixed(3), pct8: +m.pct8.toFixed(3), dLum: +m.dLum.toFixed(4), maxTile: +m.maxTile.toFixed(2) });
    }
    const caught = per.filter((p) => p.caught).length;
    const row = { vp, perturbation: name, mustCatch, caught, of: files.length, missed: per.filter((p) => !p.caught).map((p) => `${p.file} ${p.meanAbs}/${p.pct8}%/${p.dLum}/${p.maxTile}`),
      byCheck: ['meanAbs', '%>8', 'Δlum', 'tile'].map((k) => `${k}:${per.filter((p) => p.fails.includes(k)).length}`).join(' '),
      range: { meanAbs: [Math.min(...per.map((p) => p.meanAbs)), Math.max(...per.map((p) => p.meanAbs))], pct8: [Math.min(...per.map((p) => p.pct8)), Math.max(...per.map((p) => p.pct8))],
        absDLum: [Math.min(...per.map((p) => Math.abs(p.dLum))), Math.max(...per.map((p) => Math.abs(p.dLum)))], maxTile: [Math.min(...per.map((p) => p.maxTile)), Math.max(...per.map((p) => p.maxTile))] } };
    out.results.push(row);
    console.log(`${vp.padEnd(9)} ${name.padEnd(44)} caught ${String(caught).padStart(2)}/${files.length} ${mustCatch ? '' : '(not required)'} [${row.byCheck}] meanAbs ${row.range.meanAbs.join('..')} %>8 ${row.range.pct8.join('..')} |dLum| ${row.range.absDLum.join('..')} tile ${row.range.maxTile.join('..')}${row.missed.length && row.missed.length < files.length ? '\n          missed: ' + row.missed.join('; ') : ''}`);
  }
}
const tag = (process.argv.find((a) => a.startsWith('--tag=')) ?? '=run').split('=')[1];
writeFileSync(join(D, 'out', `gate-sensitivity-${tag}.json`), JSON.stringify(out, null, 1));
