// Revised visual-regression gate (harness-only). Usage:
//   node gate.mjs <refDir> <candDir> --vp=mobile|landscape|desktop [--noTile]
// Prints per-file meanAbs, %>8, Δlum (4 dp), max 32x32 tile meanAbs and PASS/FAIL. Exit code 1 if any file fails.
// Desktop uses maskBottomPx=90 automatically. Thresholds: gatelib.mjs (documented in visual-gate.md).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { decode, metrics, check, GATE, NOISE, MASK } from './gatelib.mjs';

const [A, B] = process.argv.slice(2);
const vp = (process.argv.find((a) => a.startsWith('--vp=')) ?? '').split('=')[1];
if (!A || !B || !NOISE[vp]) { console.error('usage: node gate.mjs <refDir> <candDir> --vp=mobile|landscape|desktop'); process.exit(2); }
const gate = process.argv.includes('--noTile') ? { ...GATE, maxTile: { mobile: null, landscape: null, desktop: null } } : GATE;
const f = NOISE[vp];
console.log(`vp=${vp} mask=${MASK[vp]} limits: meanAbs<=${(f.meanAbs + gate.meanAbsMargin).toFixed(3)} %>8<=${(f.pct8 + gate.pct8MarginPP).toFixed(3)} |dLum|<=${gate.dLumAbs} maxTile<=${gate.maxTile[vp] ?? 'n/a'}`);
let bad = 0;
for (const file of readdirSync(A).filter((x) => x.endsWith('.png')).sort()) {
  const m = metrics(decode(join(A, file)), decode(join(B, file)), MASK[vp]);
  const r = check(vp, m, gate); if (!r.pass) bad++;
  console.log(`${file.padEnd(14)} meanAbs=${m.meanAbs.toFixed(3)} %>8=${m.pct8.toFixed(3)} dLum=${m.dLum.toFixed(4)} maxTile=${m.maxTile.toFixed(2)} ${r.pass ? 'PASS' : 'FAIL(' + r.fails.join(',') + ')'}`);
}
console.log(bad ? `RESULT FAIL (${bad} files)` : 'RESULT PASS');
process.exit(bad ? 1 : 0);
