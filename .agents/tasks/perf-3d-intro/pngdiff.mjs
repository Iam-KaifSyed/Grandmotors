// Minimal PNG (8-bit RGB/RGBA, non-interlaced) diff. Usage: node pngdiff.mjs <dirA> <dirB> [--maskBottomPx=N]
// Reports per-file: mean abs diff (0-255), % pixels with any channel diff > 8, mean luminance A/B.
import { readFileSync, readdirSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';

function decode(path) {
  const b = readFileSync(path); let o = 8; let w, h, ct, idat = [];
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

const [A, B] = process.argv.slice(2);
const mask = Number((process.argv.find((a) => a.startsWith('--maskBottomPx=')) ?? '=0').split('=')[1]);
for (const f of readdirSync(A).filter((x) => x.endsWith('.png'))) {
  const a = decode(join(A, f)); const b = decode(join(B, f));
  if (a.w !== b.w || a.h !== b.h) { console.log(f, 'SIZE MISMATCH'); continue; }
  let sum = 0, n = 0, changed = 0, la = 0, lb = 0; const H = a.h - mask;
  for (let y = 0; y < H; y++) for (let x = 0; x < a.w; x++) {
    const i = (y * a.w + x) * a.bpp, j = (y * b.w + x) * b.bpp; let any = false;
    for (let k = 0; k < 3; k++) { const d = Math.abs(a.px[i + k] - b.px[j + k]); sum += d; if (d > 8) any = true; }
    la += 0.2126 * a.px[i] + 0.7152 * a.px[i + 1] + 0.0722 * a.px[i + 2]; lb += 0.2126 * b.px[j] + 0.7152 * b.px[j + 1] + 0.0722 * b.px[j + 2];
    if (any) changed++; n++;
  }
  const extra = process.argv.includes('--lumExact') ? ` lumA4=${(la / n).toFixed(4)} lumB4=${(lb / n).toFixed(4)} dLum=${((lb - la) / n).toFixed(4)}` : '';
  console.log(`${f.padEnd(14)} meanAbs=${(sum / (n * 3)).toFixed(3)} changed>8=${(100 * changed / n).toFixed(3)}% lumA=${(la / n).toFixed(2)} lumB=${(lb / n).toFixed(2)}${extra}`);
}
