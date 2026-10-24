// Compare two perf JSON files (DESKTOP SIMULATION). Usage: node compare-perf.mjs <base.json> <after.json>
import { readFileSync } from 'node:fs';
const [A, B] = process.argv.slice(2).map((p) => JSON.parse(readFileSync(p, 'utf8')));
const short = (l) => l.split(' ')[0];
console.log('| vp | cpu | scenario | mean base→after (ms) | p95 base→after | >33ms base→after | >50ms base→after | long tasks base→after | LoAF blocking ms base→after | mean ↓ | LT ↓ |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const b of B) {
  const a = A.find((x) => x.vp === b.vp && x.cpu === b.cpu);
  if (!a) { console.log(`| ${b.vp} | ${b.cpu} | (no baseline) |`); continue; }
  for (const sb of b.scenarios) {
    const sa = a.scenarios.find((s) => s.label === sb.label); if (!sa) continue;
    const fa = sa.frameMs, fb = sb.frameMs;
    const meanOk = fb.mean < fa.mean ? 'yes' : 'NO';
    const ltOk = sb.longTasks.n < sa.longTasks.n || (sa.longTasks.n === 0 && sb.longTasks.n === 0) ? (sa.longTasks.n === 0 ? '0=0' : 'yes') : 'NO';
    console.log(`| ${b.vp} | ${b.cpu}× | ${short(sb.label)} | ${fa.mean} → ${fb.mean} | ${fa.p95} → ${fb.p95} | ${fa.over33} → ${fb.over33} | ${fa.over50} → ${fb.over50} | ${sa.longTasks.n} → ${sb.longTasks.n} | ${sa.loaf.blockingMs} → ${sb.loaf.blockingMs} | ${meanOk} | ${ltOk} |`);
  }
}
