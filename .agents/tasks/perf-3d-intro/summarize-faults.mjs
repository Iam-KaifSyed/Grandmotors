// Harness-only: compact per-case summary of out/faults-*.json (fault-injection results, never mixed with perf tables).
import { readFileSync } from 'node:fs';
const file = process.argv[2];
const j = JSON.parse(readFileSync(file, 'utf8'));
for (const r of j) {
  console.log(`=== ${r.case}`);
  console.log(`mount=${r.mount} gone=${r.overlayRemovedMs} rel=${r.overlayRemovedRelMountS}s warm=${r.warm && r.warm.t}/${r.warm && r.warm.reason}/progs=${r.warm && r.warm.programs} rendersBeforeWarm=${r.sceneRendersBeforeWarm} compile=${JSON.stringify(r.compile)} lenisStart=${r.lenisStart}`);
  console.log(`scroll=${r.scroll.before}->${r.scroll.afterGesture} ctxLostEnd=${r.ctxLostAtEnd} lose=${JSON.stringify(r.lose)} lostEv=${r.lostEvent} restored=${r.restoredAt} rendersWhileLost=${r.rendersWhileLost} afterRestore=${r.rendersAfterRestore} canvas=${r.canvasPresent} lastRender=${r.lastSceneRenderAtMs} rafGap=${r.maxRafGapMs}@${r.maxRafGapAtMs} khrCtx=${r.khrSupportedByCtx} khrRend=${r.khrRenderer} progsFinal=${r.programsFinal}`);
  console.log(`lt>100=${JSON.stringify(r.longTasksOver100ms)} pageErrs=${JSON.stringify(r.errorsInPage)} ch7Err=${r.ch7ScrollError}`);
  const g = new Map();
  for (const m of r.console) { const k = `${m.kind}: ${m.text.slice(0, 110).replace(/\s+/g, ' ')}`; g.set(k, (g.get(k) || 0) + 1); }
  for (const [k, n] of g) console.log(`   [${n}] ${k}`);
}
