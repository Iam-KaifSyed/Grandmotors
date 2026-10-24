// Harness-only visual-regression gate library (not app code).
// decode(): same minimal PNG decoder as pngdiff.mjs (8-bit RGB/RGBA, non-interlaced).
// metrics(): meanAbs, % pixels with any channel |diff| > 8, Δluminance (4 dp), max 32x32 tile meanAbs.
// GATE / check(): the revised per-file gate documented in visual-gate.md.
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

export function decode(path) {
  const b = readFileSync(path); let o = 8; let w, h, ct; const idat = [];
  while (o < b.length) {
    const len = b.readUInt32BE(o); const type = b.toString('ascii', o + 4, o + 8); const d = b.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; if (d[8] !== 8 || d[12] !== 0) throw new Error('unsupported png'); }
    else if (type === 'IDAT') idat.push(d); else if (type === 'IEND') break;
    o += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : (() => { throw new Error('ct ' + ct); })();
  const raw = inflateSync(Buffer.concat(idat)); const stride = w * bpp; const out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]; const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0; const up = y > 0 ? out[(y - 1) * stride + x] : 0; const c = y > 0 && x >= bpp ? out[(y - 1) * stride + x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) { const p = a + up - c; const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
      out[y * stride + x] = v & 255;
    }
  }
  return { w, h, bpp, px: out };
}

export const TILE = 32;

// Same arithmetic as pngdiff.mjs for meanAbs / changed>8 / luminance; plus max tile meanAbs.
export function metrics(a, b, maskBottomPx = 0) {
  if (a.w !== b.w || a.h !== b.h) return { sizeMismatch: true };
  const H = a.h - maskBottomPx; const tw = Math.ceil(a.w / TILE), th = Math.ceil(H / TILE);
  const tSum = new Float64Array(tw * th), tN = new Uint32Array(tw * th);
  let sum = 0, n = 0, changed = 0, la = 0, lb = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < a.w; x++) {
    const i = (y * a.w + x) * a.bpp, j = (y * b.w + x) * b.bpp; let any = false, ps = 0;
    for (let k = 0; k < 3; k++) { const d = Math.abs(a.px[i + k] - b.px[j + k]); ps += d; if (d > 8) any = true; }
    sum += ps; const t = ((y / TILE) | 0) * tw + ((x / TILE) | 0); tSum[t] += ps; tN[t]++;
    la += 0.2126 * a.px[i] + 0.7152 * a.px[i + 1] + 0.0722 * a.px[i + 2]; lb += 0.2126 * b.px[j] + 0.7152 * b.px[j + 1] + 0.0722 * b.px[j + 2];
    if (any) changed++; n++;
  }
  let maxTile = 0; for (let t = 0; t < tSum.length; t++) if (tN[t]) maxTile = Math.max(maxTile, tSum[t] / (3 * tN[t]));
  return { meanAbs: sum / (n * 3), pct8: (100 * changed) / n, lumA: la / n, lumB: lb / n, dLum: (lb - la) / n, maxTile };
}

// Measured baseline-vs-baseline noise floor per viewport (baseline-screens vs noise/baseline2-screens,
// desktop with maskBottomPx=90). Landscape has no second baseline run; it uses the mobile floor
// (same DSF 2.75, UA, renderer path and DPR 1). See visual-gate.md §1.
export const NOISE = {
  mobile: { meanAbs: 0.004, pct8: 0.002, dLum: 0.0022, maxTile: 1.30 },
  landscape: { meanAbs: 0.004, pct8: 0.002, dLum: 0.0022, maxTile: 1.30 },
  desktop: { meanAbs: 0.751, pct8: 1.276, dLum: 0.0039, maxTile: 16.78 },
};

export const MASK = { mobile: 0, landscape: 0, desktop: 90 };

// Revised gate. maxTile (max 32x32 tile meanAbs) was added after the sensitivity run showed a
// mean-preserving local change (moved highlight) slipping past the three global checks.
export const GATE = {
  meanAbsMargin: 0.05, // + noise floor
  pct8MarginPP: 0.5, // + noise floor %, percentage points
  dLumAbs: 0.01, // |Δluminance| absolute, 4 dp
  maxTile: { mobile: 8, landscape: 8, desktop: 25 }, // absolute, 0-255 scale
};

export function check(vp, m, gate = GATE) {
  const f = NOISE[vp]; const fails = [];
  if (m.sizeMismatch) return { pass: false, fails: ['size'] };
  if (m.meanAbs > f.meanAbs + gate.meanAbsMargin) fails.push('meanAbs');
  if (m.pct8 > f.pct8 + gate.pct8MarginPP) fails.push('%>8');
  if (Math.abs(m.dLum) > gate.dLumAbs) fails.push('Δlum');
  const tl = gate.maxTile[vp]; if (tl != null && m.maxTile > tl) fails.push('tile');
  return { pass: fails.length === 0, fails };
}

export const fmt = (m) => `meanAbs=${m.meanAbs.toFixed(3)} %>8=${m.pct8.toFixed(3)} dLum=${m.dLum.toFixed(4)} maxTile=${m.maxTile.toFixed(2)}`;
