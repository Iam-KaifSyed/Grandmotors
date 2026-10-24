// Harness-only: per-run metrics + median/min/max tables (before vs after) from out/{before,after}-c6a-runN-{vp}-cpuX.json
// Usage: node summarize-c6a.mjs [--tag=c6a] > tables.md
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const tag = (process.argv.find((a) => a.startsWith('--tag=')) ?? '--tag=c6a').split('=')[1];
const dir = join(import.meta.dirname, 'out');
const re = new RegExp(`^(before|after)-${tag}-run(\\d+)-(\\w+)-cpu(\\d+)\\.json$`);
const runs = readdirSync(dir).map((f) => ({ f, m: f.match(re) })).filter((x) => x.m).map((x) => ({ ver: x.m[1], rep: +x.m[2], vp: x.m[3], cpu: +x.m[4], d: JSON.parse(readFileSync(join(dir, x.f), 'utf8')) }));

const r1 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : +x.toFixed(1));
const maxGap = (raf, a, b) => { let g = 0, at = null; for (let i = 1; i < raf.length; i++) if (raf[i] >= a && raf[i] <= b && raf[i - 1] >= a) { const d = raf[i] - raf[i - 1]; if (d > g) { g = d; at = raf[i - 1]; } } return [r1(g), r1(at)]; };
const overlap = (lt, a, b) => lt.filter(([s, d]) => s < b && s + d > a);
const maxOf = (arr) => arr.reduce((m, x) => (x[1] > m[1] ? x : m), [null, 0]);

export function metrics(d) {
  const S = d.samples; const m = d.mount; const lt = d.lt.filter(([s]) => s < 6000);
  const ttfa = S.find((x) => x[1] > 0.05);
  const skipped = (a, b) => { let n = 0; for (let i = 1; i < d.raf.length; i++) if (d.raf[i] >= a && d.raf[i] <= b && d.raf[i - 1] >= a) { const g = d.raf[i] - d.raf[i - 1]; if (g > 25) n += Math.round(g / 16.67) - 1; } return n; };
  const inW = (arr, a, b) => arr.filter((t) => t >= a && t <= b).length;
  const w = d.warm, c = d.compile;
  const afterProg = d.progTL.filter(([t]) => d.prog18 !== null && t >= d.prog18).map((x) => x[1]);
  const [gapNav, gapNavAt] = maxGap(d.raf, 0, 3500);
  const [gapMnt, gapMntAt] = maxGap(d.raf, m, m + 3500);
  const [gapRev, gapRevAt] = maxGap(d.raf, m + 500, m + 1300);
  const revealTask = maxOf(overlap(lt, m + 500, m + 1300));
  // title opacity continuity across the largest gap inside the reveal: step between the samples around it
  let opStep = 0; for (let i = 1; i < S.length; i++) if (S[i][0] >= m + 480 && S[i][0] <= m + 1320) opStep = Math.max(opStep, Math.abs(S[i][1] - S[i - 1][1]));
  return {
    mount: r1(m), ttfa: r1(ttfa && ttfa[0]), ttfaRelMount: ttfa ? r1(ttfa[0] - m) : null,
    firstReal3D: r1(d.firstReal && d.firstReal.t), firstRealEnd: d.firstReal ? r1(d.firstReal.t + d.firstReal.dur) : null, introHeldMs: d.gone ? r1(d.gone - m - 3000) : null, firstRealDur: r1(d.firstReal && d.firstReal.dur), firstProg18: d.prog18,
    envSetAt: d.envAt, hdrResponseEnd: (d.res.find((x) => /hdr/.test(x[0])) || [])[2] ?? null,
    maxRafGap_nav0_3500: gapNav, atNav: gapNavAt, maxRafGap_mount0_3500: gapMnt, atMount: gapMntAt,
    framesReveal_nav500_1300: inW(d.raf, 500, 1300), framesReveal_mount500_1300: inW(d.raf, m + 500, m + 1300), maxGapInReveal: gapRev, skippedFramesInReveal: skipped(m + 500, m + 1300),
    maxTitleOpacityStepInReveal: +opStep.toFixed(3),
    ltCount: lt.length, ltList: lt, ltTotalMs: Math.round(lt.reduce((a, x) => a + x[1], 0)),
    maxTask_0_5_3_0: maxOf(overlap(lt, 500, 3000))[1], maxTask_0_5_3_0_start: maxOf(overlap(lt, 500, 3000))[0],
    maxTaskInReveal_mount500_1300: revealTask[1], maxTaskInReveal_start: revealTask[0],
    tasksOver250_0_5_3_0: overlap(lt, 500, 3000).filter((x) => x[1] > 250).length,
    warmAt: w ? w.t : null, warmReason: w ? w.reason : null, warmPrograms: w ? w.programs : null,
    compileStart: c ? c.start : null, compileSyncMs: c && c.syncEnd ? r1(c.syncEnd - c.start) : null, compileResolvedMs: c && c.resolved ? r1(c.resolved - c.start) : null,
    warmupDuration: w && c ? r1(w.t - c.start) : null,
    linkTaskBefore: !w && d.firstReal ? d.firstReal.dur : null,
    khr: d.khr, khrRenderer: d.khrRenderer,
    overlayRemoved: r1(d.gone), overlayRemovedRelMount: d.gone ? r1(d.gone - m) : null, lenisStart: d.lenisStart, input: d.input, scrollResp: d.scrollResp, scrollRespLatency: d.scrollResp && d.input ? r1(d.scrollResp - d.input) : null,
    firstFrameAfterScroll: d.ffas, ffasLatency: d.ffas && d.input ? r1(d.ffas - d.input) : null,
    dprEntries: d.dpr.length, dpr: d.dpr.map((x) => x[1]).join(' | '), programsAfterWarm: w ? w.programs : null, programsAfterFirstRealFrame: afterProg.length ? afterProg[0] : null, programsFinal: d.progTL.length ? d.progTL[d.progTL.length - 1][1] : null,
  };
}
const med = (a) => { const s = a.filter((x) => x !== null && x !== undefined).sort((x, y) => x - y); if (!s.length) return null; const h = s.length >> 1; return +(s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2).toFixed(1); };
const mm = (a) => { const s = a.filter((x) => typeof x === 'number'); return s.length ? [Math.min(...s), Math.max(...s)] : [null, null]; };

const NUM = ['mount', 'ttfa', 'ttfaRelMount', 'firstReal3D', 'firstRealEnd', 'introHeldMs', 'firstRealDur', 'firstProg18', 'envSetAt', 'hdrResponseEnd', 'maxRafGap_nav0_3500', 'maxRafGap_mount0_3500', 'framesReveal_nav500_1300', 'framesReveal_mount500_1300', 'maxGapInReveal', 'skippedFramesInReveal',
  'maxTitleOpacityStepInReveal', 'ltCount', 'ltTotalMs', 'maxTask_0_5_3_0', 'maxTaskInReveal_mount500_1300', 'tasksOver250_0_5_3_0', 'warmAt', 'compileSyncMs', 'warmupDuration', 'linkTaskBefore', 'overlayRemoved', 'overlayRemovedRelMount', 'lenisStart', 'scrollRespLatency', 'ffasLatency', 'firstFrameAfterScroll', 'scrollResp', 'programsAfterWarm', 'programsAfterFirstRealFrame', 'programsFinal', 'dprEntries'];
const out = [];
const conds = [...new Set(runs.map((r) => `${r.vp}|${r.cpu}`))];
const verdicts = [];
for (const cond of conds) {
  const [vp, cpu] = cond.split('|');
  const get = (ver) => runs.filter((r) => r.ver === ver && r.vp === vp && r.cpu === +cpu).sort((a, b) => a.rep - b.rep).map((r) => ({ rep: r.rep, ...metrics(r.d) }));
  const B = get('before'), A = get('after');
  out.push(`\n### ${vp} ${cpu}x CPU  (DESKTOP SIMULATION; ${B.length} before runs, ${A.length} after runs, interleaved)\n`);
  out.push('| metric | before runs | before med [min..max] | after runs | after med [min..max] |', '|---|---|---|---|---|');
  for (const k of NUM) {
    const b = B.map((x) => x[k]), a = A.map((x) => x[k]);
    const f = (arr) => { const [lo, hi] = mm(arr); return `${med(arr)} [${lo}..${hi}]`; };
    out.push(`| ${k} | ${b.join(' / ')} | ${f(b)} | ${a.join(' / ')} | ${f(a)} |`);
  }
  const txt = (k) => [B.map((x) => x[k]).join(' / '), A.map((x) => x[k]).join(' / ')];
  for (const k of ['warmReason', 'khr', 'dpr']) { const [b, a] = txt(k); out.push(`| ${k} | ${b} | | ${a} | |`); }
  out.push(`| long tasks 0-6 s [start,dur] | ${B.map((x) => JSON.stringify(x.ltList.filter((t) => t[1] > 60))).join('<br>')} | | ${A.map((x) => JSON.stringify(x.ltList.filter((t) => t[1] > 60))).join('<br>')} | |`);
  const mb = med(B.map((x) => x.maxTask_0_5_3_0)), ma = med(A.map((x) => x.maxTask_0_5_3_0));
  const ob = med(B.map((x) => x.overlayRemoved)), oa = med(A.map((x) => x.overlayRemoved));
  const orb = med(B.map((x) => x.overlayRemovedRelMount)), ora = med(A.map((x) => x.overlayRemovedRelMount));
  verdicts.push({ cond: `${vp} ${cpu}x`, maxTask_0_5_3_0_before_med: mb, maxTask_0_5_3_0_after_med: ma, maxTaskInReveal_before_med: med(B.map((x) => x.maxTaskInReveal_mount500_1300)), maxTaskInReveal_after_med: med(A.map((x) => x.maxTaskInReveal_mount500_1300)),
    overlayRemoved_nav_before_med: ob, overlayRemoved_nav_after_med: oa, delta_nav: r1(oa - ob), overlayRemovedRelMount_before_med: orb, overlayRemovedRelMount_after_med: ora, delta_rel: r1(ora - orb),
    ttfa_before_med: med(B.map((x) => x.ttfa)), ttfa_after_med: med(A.map((x) => x.ttfa)), ttfaRelMount_before: med(B.map((x) => x.ttfaRelMount)), ttfaRelMount_after: med(A.map((x) => x.ttfaRelMount)) });
}
console.log(out.join('\n'));
console.log('\n### verdict inputs (medians)\n');
console.log('```json\n' + JSON.stringify(verdicts, null, 1) + '\n```');
