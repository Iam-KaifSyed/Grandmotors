// Profiling harness (read-only w.r.t. the app): drives headless Chrome over CDP.
// Usage: node cdp.mjs <mode> [--url=http://127.0.0.1:4399/] [--out=dir]
// Modes: probe | screens | perf | exp | cpuprofile
import { spawn, execSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = Object.fromEntries(process.argv.slice(3).map((a) => a.replace(/^--/, '').split('=')));
const MODE = process.argv[2];
const URL_ = args.url ?? 'http://127.0.0.1:4399/';
const OUT = args.out ?? join(import.meta.dirname, 'out');
const TAG = args.tag ?? 'baseline';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9333 + Math.floor(Math.random() * 500);
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- viewports ----------
const UA_REDMI = 'Mozilla/5.0 (Linux; Android 12; Redmi Note 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const VIEWPORTS = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
  mobile: { width: 393, height: 851, deviceScaleFactor: 2.75, mobile: true, ua: UA_REDMI, orient: { type: 'portraitPrimary', angle: 0 } },
  landscape: { width: 851, height: 393, deviceScaleFactor: 2.75, mobile: true, ua: UA_REDMI, orient: { type: 'landscapePrimary', angle: 90 } },
};

// Chapter ranges in global progress, from src/experience/chapters (beats 1,2,1,1,1,1,3.5,3,3 = 16.5)
const BEATS = [1, 2, 1, 1, 1, 1, 3.5, 3, 3];
const TOTAL = BEATS.reduce((a, b) => a + b, 0);
const RANGES = []; { let acc = 0; for (const b of BEATS) { RANGES.push([acc / TOTAL, (acc + b) / TOTAL]); acc += b; } }
const SHOTS = [
  ...RANGES.map(([s, e], i) => ({ name: `ch${i + 1}-mid`, p: s + 0.5 * (e - s) })),
  { name: 'ch1-early', p: RANGES[0][0] + 0.15 * (RANGES[0][1] - RANGES[0][0]) },
  { name: 'ch9-late', p: RANGES[8][0] + 0.9 * (RANGES[8][1] - RANGES[8][0]) },
];

// ---------- injected page instrumentation ----------
const INIT = (cfg) => `(() => {
  const CFG = ${JSON.stringify(cfg)};
  const P = window.__perf = { cfg: CFG, renderers: [], scenes: [], frames: [], gpu: [], loaf: [], longtasks: [], recording: false, info: null, glCounts: {}, glFrame: null, exp: {} };
  window.__THREE_DEVTOOLS__ = new EventTarget();
  __THREE_DEVTOOLS__.addEventListener('observe', (e) => {
    const d = e.detail;
    if (d && d.isWebGLRenderer) { P.renderers.push(d); d.info.autoReset = false; patchRenderer(d); }
    else if (d && d.isScene) P.scenes.push(d);
  });
  function patchRenderer(r) {
    const orig = r.render;
    r.render = function (scene, cam) {
      const rt = this.getRenderTarget();
      if (P.exp.skipReflector && rt && rt.width === 2048 && rt.height === 2048) { return; }
      if (CFG.probeC1) P.c1.cur.sceneRenders++;
      if (CFG.shadowAudit) {
        // shadowMap is re-created on context restore, so (re)wrap lazily.
        if (this.shadowMap.__sa !== true) P.sa.wrapShadowMap(this, this.shadowMap);
        const refl = !!(rt && rt.width === 2048 && rt.height === 2048);
        P.sa.inRefl = refl;
        const ret = orig.call(this, scene, cam);
        P.sa.inRefl = false;
        // Main scene pass = scene with IBL rendered into a non-reflector target (composer input).
        if (!refl && scene.environment) P.sa.sample(this, scene, cam);
        return ret;
      }
      return orig.call(this, scene, cam);
    };
    if (CFG.probeC1) {
      // C1 probe (harness-only): count material.version increments observed between
      // consecutive draws of the same material. three's transparent DoubleSide two-pass
      // sets needsUpdate (version++) around each of its two renderBufferDirect calls.
      // renderObject calls _this.renderBufferDirect, so an instance patch sees every draw.
      const rbd = r.renderBufferDirect;
      const lastV = new WeakMap();
      r.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
        const f = P.c1.cur; f.draws++;
        const prev = lastV.get(material);
        if (prev !== undefined && material.version !== prev) {
          const d = material.version - prev; f.versionIncrements += d;
          if (material.transparent) { f.transparentVersionIncrements += d; f.mats.add(material.name || material.uuid); }
        }
        if (Array.isArray(object.material)) f.splitDraws++;
        const ret = rbd.call(this, camera, scene, geometry, material, object, group);
        lastV.set(material, material.version);
        return ret;
      };
    }
  }
  if (CFG.probeC1) {
    const blank = () => ({ draws: 0, splitDraws: 0, sceneRenders: 0, versionIncrements: 0, transparentVersionIncrements: 0, mats: new Set() });
    P.c1 = { cur: blank(), frames: [], recording: false };
    const tick = () => { requestAnimationFrame(tick); const f = P.c1.cur; if (P.c1.recording) P.c1.frames.push({ ...f, mats: f.mats.size }); P.c1.cur = blank(); };
    requestAnimationFrame(tick);
  }
  if (CFG.shadowAudit) {
    // Shadow-input audit (harness-only, read-only). Per rAF frame:
    //  - effective shadow-map passes (enabled && (autoUpdate || needsUpdate) && lights > 0), split by
    //    reflector vs other scene renders, and the number of depth draws issued inside them
    //  - after the main scene render: every shadow-casting light's depth-map inputs + the caster set
    //    (key = everything except intensity; ikey = intensities only, as a sensitivity control)
    const blank = () => ({ passes: 0, passesRefl: 0, passesMain: 0, depthDraws: 0, smCalls: 0, main: 0, key: -1, ikey: -1, casters: 0, castersAll: 0, lights: 0, nodes: 0, autoUpdate: null });
    const A = P.sa = { cur: blank(), frames: [], label: 'load', keys: new Map(), keyDetail: [], ikeys: new Map(), inRefl: false };
    A.wrapShadowMap = (r, sm) => {
      const o = sm.render; sm.__sa = true;
      sm.render = function (lights, scene, camera) {
        const f = A.cur; f.smCalls++;
        const eff = this.enabled && (this.autoUpdate || this.needsUpdate) && lights.length > 0;
        const c0 = r.info.render.calls;
        const ret = o.call(this, lights, scene, camera);
        if (eff) { f.passes++; if (A.inRefl) f.passesRefl++; else f.passesMain++; f.depthDraws += r.info.render.calls - c0; }
        return ret;
      };
    };
    const m16 = (m) => Array.from(m.elements);
    A.sample = (r, scene, cam) => {
      const f = A.cur; if (f.main++ > 0) return; // first main pass of the frame only
      let casters = 0, castersAll = 0, nodes = 0; const lights = []; const casterRecs = [];
      const walk = (o, vis) => { nodes++; const v = vis && o.visible;
        if ((o.isMesh || o.isLine || o.isPoints) && o.castShadow) { castersAll++; if (v) { casters++; casterRecs.push({ id: o.id, name: o.name, mw: m16(o.matrixWorld) }); } }
        if (o.isLight && o.castShadow) lights.push({ o, v });
        for (const c of o.children) walk(c, v); };
      walk(scene, true);
      const L = lights.map(({ o, v }) => { const s = o.shadow, sc = s.camera; return {
        name: o.name, type: o.type, id: o.id, visibleChain: v, visible: o.visible, castShadow: o.castShadow, layers: o.layers.mask, mw: m16(o.matrixWorld),
        target: o.target ? m16(o.target.matrixWorld) : null, targetInScene: !!(o.target && o.target.parent),
        angle: o.angle ?? null, penumbra: o.penumbra ?? null, distance: o.distance ?? null, decay: o.decay ?? null,
        mapSize: [s.mapSize.x, s.mapSize.y], bias: s.bias, normalBias: s.normalBias, radius: s.radius, focus: s.focus ?? null,
        cam: { type: sc.type, near: sc.near, far: sc.far, fov: sc.fov ?? null, aspect: sc.aspect ?? null, proj: m16(sc.projectionMatrix) },
        mapAlloc: s.map ? [s.map.width, s.map.height, !!s.map.isWebGLCubeRenderTarget] : null }; });
      const sm = r.shadowMap;
      const rec = { shadowMap: { enabled: sm.enabled, type: sm.type }, camLayers: cam.layers.mask, lights: L, casters: casterRecs };
      const key = JSON.stringify(rec);
      let k = A.keys.get(key); if (k === undefined) { k = A.keys.size; A.keys.set(key, k); A.keyDetail.push({ firstFrame: A.frames.length, label: A.label, rec }); }
      const ik = JSON.stringify(lights.map(({ o }) => o.intensity));
      let ki = A.ikeys.get(ik); if (ki === undefined) { ki = A.ikeys.size; A.ikeys.set(ik, ki); }
      Object.assign(f, { key: k, ikey: ki, casters, castersAll, lights: L.length, nodes, autoUpdate: sm.autoUpdate });
    };
    const tick = () => { requestAnimationFrame(tick); const f = A.cur; if (f.smCalls || f.main) A.frames.push({ ...f, label: A.label }); A.cur = blank(); };
    requestAnimationFrame(tick);
  }
  if (CFG.countGL) {
    const proto = WebGL2RenderingContext.prototype;
    for (const n of ['drawElements', 'drawArrays', 'bindFramebuffer', 'clear', 'texImage2D', 'texSubImage2D', 'texStorage2D', 'linkProgram', 'blitFramebuffer', 'useProgram', 'uniform1f', 'uniformMatrix4fv']) {
      const o = proto[n]; if (!o) continue;
      proto[n] = function (...a) { P.glCounts[n] = (P.glCounts[n] || 0) + 1; return o.apply(this, a); };
    }
  }
  let last = 0, q = null, pending = [], ext = null, gl = null;
  function loop(t) {
    requestAnimationFrame(loop);
    if (P.recording && last) P.frames.push(t - last);
    last = t;
    const r = P.renderers[0];
    if (r) {
      P.info = { calls: r.info.render.calls, triangles: r.info.render.triangles, lines: r.info.render.lines, points: r.info.render.points,
        geometries: r.info.memory.geometries, textures: r.info.memory.textures, programs: (r.info.programs || []).length, frame: r.info.render.frame };
      r.info.reset();
      if (CFG.countGL) { P.glFrame = P.glCounts; P.glCounts = {}; }
      if (CFG.gpuTimer) {
        if (!gl) { gl = r.getContext(); ext = gl.getExtension('EXT_disjoint_timer_query_webgl2'); P.timerAvailable = !!ext; }
        if (ext) {
          if (q) { gl.endQuery(ext.TIME_ELAPSED_EXT); pending.push({ q, rec: P.recording }); q = null; }
          for (let i = pending.length - 1; i >= 0; i--) {
            const it = pending[i];
            if (gl.getQueryParameter(it.q, gl.QUERY_RESULT_AVAILABLE)) {
              const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
              if (!disjoint && it.rec) P.gpu.push(gl.getQueryParameter(it.q, gl.QUERY_RESULT) / 1e6);
              gl.deleteQuery(it.q); pending.splice(i, 1);
            }
          }
          if (pending.length < 8) { q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q); }
        }
      }
    }
  }
  requestAnimationFrame(loop);
  try {
    new PerformanceObserver((l) => { if (P.recording) for (const e of l.getEntries()) P.loaf.push({ d: e.duration, b: e.blockingDuration, render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0,
      scripts: (e.scripts || []).map((s) => ({ d: s.duration, inv: s.invoker, fn: s.sourceFunctionName, url: (s.sourceURL || '').split('/').pop(), ch: s.sourceCharPosition, fsl: s.forcedStyleAndLayoutDuration })) }); })
      .observe({ type: 'long-animation-frame', buffered: false });
  } catch {}
  try { new PerformanceObserver((l) => { if (P.recording) for (const e of l.getEntries()) P.longtasks.push(e.duration); }).observe({ type: 'longtask' }); } catch {}
  P.mainScene = () => P.scenes.reduce((best, s) => { let n = 0; s.traverse(() => n++); return !best || n > best.n ? { s, n } : best; }, null)?.s;
  P.sceneStats = () => {
    const s = P.mainScene(); if (!s) return null;
    let nodes = 0, meshes = 0, transparentMeshes = 0, castShadow = 0, receiveShadow = 0, lights = 0, shadowLights = [], mats = new Set();
    s.traverse((o) => { nodes++; if (o.isMesh) { meshes++; const m = Array.isArray(o.material) ? o.material : [o.material]; m.forEach((x) => mats.add(x)); if (m.some((x) => x.transparent)) transparentMeshes++; if (o.castShadow) castShadow++; if (o.receiveShadow) receiveShadow++; }
      if (o.isLight) { lights++; if (o.castShadow) shadowLights.push({ type: o.type, mapSize: o.shadow.mapSize.toArray(), map: o.shadow.map ? [o.shadow.map.width, o.shadow.map.height, !!o.shadow.map.isWebGLCubeRenderTarget] : null }); } });
    const r = P.renderers[0];
    return { nodes, meshes, transparentMeshes, castShadowMeshes: castShadow, receiveShadowMeshes: receiveShadow, lights, shadowLights, materials: mats.size,
      shadowMapType: r?.shadowMap.type, shadowAutoUpdate: r?.shadowMap.autoUpdate, pixelRatio: r?.getPixelRatio(), drawingBuffer: r ? [r.domElement.width, r.domElement.height] : null,
      antialias: r?.getContextAttributes().antialias, toneMapping: r?.toneMapping, exposure: r?.toneMappingExposure, outputColorSpace: r?.outputColorSpace,
      environment: !!s.environment, envIntensity: s.environmentIntensity, maxSamples: r?.getContext().getParameter(r.getContext().MAX_SAMPLES) };
  };
  P.applySplit = () => {
    // Experiment only: emulate three's transparent DoubleSide two-pass (BackSide then FrontSide) with
    // two fixed-side material clones + duplicated geometry groups, so no per-draw material.needsUpdate.
    const s = P.mainScene(); let n = 0; const done = new Map();
    s.traverse((o) => { if (!o.isMesh || Array.isArray(o.material)) return; const m = o.material;
      if (!(m.transparent && m.side === 2 && !m.forceSinglePass)) return;
      let pair = done.get(m); if (!pair) { const b = m.clone(); b.side = 1; const f = m.clone(); f.side = 0; pair = [b, f]; done.set(m, pair); }
      const g = o.geometry; if (g.groups.length === 0) { const cnt = g.index ? g.index.count : g.attributes.position.count; g.addGroup(0, cnt, 0); g.addGroup(0, cnt, 1); }
      o.material = pair; n++; });
    return n;
  };
  P.splitStats = () => {
    // Classify every mesh that renders a transparent material: app-split (fixed [BackSide, FrontSide]
    // pair on a 2-group full-range geometry) vs. not split (with the reason).
    const s = P.mainScene(); if (!s) return null;
    let transparentMeshes = 0, split = 0, twoPassLeft = 0; const notSplit = []; const pairMats = new Set(); const views = new Set();
    s.traverse((o) => {
      if (!o.isMesh) return; const ms = Array.isArray(o.material) ? o.material : [o.material];
      if (!ms.some((m) => m && m.transparent)) return; transparentMeshes++;
      const g = o.geometry; const cnt = g.index ? g.index.count : g.attributes.position.count;
      const isPair = Array.isArray(o.material) && ms.length === 2 && ms[0].side === 1 && ms[1].side === 0 && ms.every((m) => m.transparent)
        && g.groups.length === 2 && g.groups[0].start === 0 && g.groups[0].count === cnt && g.groups[0].materialIndex === 0
        && g.groups[1].start === 0 && g.groups[1].count === cnt && g.groups[1].materialIndex === 1;
      if (isPair) { split++; ms.forEach((m) => pairMats.add(m)); views.add(g); return; }
      const twoPass = ms.some((m) => m.transparent && m.side === 2 && !m.forceSinglePass); if (twoPass) twoPassLeft++;
      const reason = Array.isArray(o.material) ? 'array material' : o.material.side !== 2 ? 'side=' + o.material.side : o.material.forceSinglePass ? 'forceSinglePass' : g.groups.length ? 'geometry has groups' : 'unknown';
      notSplit.push({ name: o.name, material: ms.map((m) => m.name).join(','), reason, twoPass });
    });
    return { transparentMeshes, split, notSplitCount: notSplit.length, twoPassMeshesRemaining: twoPassLeft, pairMaterials: pairMats.size, groupedViews: views.size, notSplit };
  };
  P.freezeShadows = () => { const r = P.renderers[0]; r.shadowMap.autoUpdate = false; return true; };
  P.applyAll = (list) => list.map((k) => k === 'split' ? P.applySplit() : k === 'freeze' ? P.freezeShadows() : null);
  P.ready = () => { const s = P.mainScene(); if (!s || !s.environment || !P.info) return false; let m = 0; s.traverse((o) => { if (o.isMesh) m++; }); return m > 150; };
})();`;

// ---------- CDP plumbing ----------
async function launch() {
  const port = 9333 + Math.floor(Math.random() * 500);
  const profile = mkdtempSync(join(tmpdir(), 'chrome-prof-'));
  const flags = [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--enable-precise-memory-info', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--hide-scrollbars', 'about:blank',
  ];
  let errOutput = '';
  const proc = spawn(CHROME, flags, { stdio: ['ignore', 'ignore', 'pipe'] });
  proc.stderr.on('data', (d) => { errOutput += d.toString(); });
  let connected = false;
  for (let i = 0; i < 150; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) { connected = true; break; } } catch {}
    await sleep(200);
  }
  if (!connected) throw new Error(`Chrome failed to connect on port ${port}: ${errOutput.slice(-300)}`);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const waiters = new Map(); const listeners = [];
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && waiters.has(d.id)) { const w = waiters.get(d.id); waiters.delete(d.id); d.error ? w.j(new Error(JSON.stringify(d.error))) : w.r(d.result); } else listeners.forEach((f) => f(d)); };
  const send = (method, params = {}) => new Promise((r, j) => { const i = ++id; waiters.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method, params })); });
  const close = async () => {
    try { await send('Browser.close'); } catch {}
    ws.close();
    await sleep(500);
    try {
      if (process.platform === 'win32' && proc.pid) {
        execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: 'ignore' });
      } else {
        proc.kill();
      }
    } catch {}
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  };
  return { send, close, on: (f) => listeners.push(f) };
}

async function evaluate(c, expr) {
  const r = await c.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}

async function openPage(c, vpName, cfg = {}) {
  const vp = VIEWPORTS[vpName];
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable');
  await c.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor, mobile: vp.mobile, ...(vp.orient ? { screenOrientation: vp.orient } : {}) });
  if (vp.mobile) { await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await c.send('Emulation.setUserAgentOverride', { userAgent: vp.ua, platform: 'Linux armv8l' }); }
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT(cfg) });
  if (cfg.cpu) await c.send('Emulation.setCPUThrottlingRate', { rate: cfg.cpu });
  const t0 = Date.now();
  await c.send('Page.navigate', { url: URL_ });
  let readyAt = null;
  for (let i = 0; i < 600; i++) { await sleep(100); if (await evaluate(c, 'window.__perf && window.__perf.ready()').catch(() => false)) { readyAt = Date.now() - t0; break; } }
  const nav = await evaluate(c, `(() => { const n = performance.getEntriesByType('navigation')[0]; const res = performance.getEntriesByType('resource').filter(r => /glb|hdr|ExperienceRoot|benchmarks/.test(r.name)).map(r => ({ n: r.name.split('/').pop().slice(0,60), start: Math.round(r.startTime), end: Math.round(r.responseEnd), kb: Math.round(r.transferSize/1024) })); return { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), res }; })()`);
  return { vp, readyAt, nav };
}

async function scrollToProgress(c, p) {
  return evaluate(c, `(() => { const el = document.getElementById('scroll-container'); const max = el.offsetHeight - innerHeight; const y = Math.round(${p} * max); window.scrollTo(0, y); return { y, max }; })()`);
}

const stats = (a) => {
  if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const q = (f) => s[Math.min(s.length - 1, Math.floor(f * s.length))];
  const mean = a.reduce((x, y) => x + y, 0) / a.length;
  return { n: a.length, mean: +mean.toFixed(2), p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), p99: +q(0.99).toFixed(2), max: +s[s.length - 1].toFixed(2),
    over16_7: a.filter((x) => x > 16.7 * 1.5).length, over33: a.filter((x) => x > 33.4).length, over50: a.filter((x) => x > 50).length };
};

async function record(c, label, fn) {
  const m0 = Object.fromEntries((await c.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  await evaluate(c, '(() => { const P = __perf; P.frames = []; P.gpu = []; P.loaf = []; P.longtasks = []; P.recording = true; })()');
  const t0 = Date.now(); await fn(); const wall = Date.now() - t0;
  const d = await evaluate(c, '(() => { const P = __perf; P.recording = false; return { frames: P.frames, gpu: P.gpu, loaf: P.loaf, longtasks: P.longtasks, heap: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null, info: P.info }; })()');
  const m1 = Object.fromEntries((await c.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const dm = (k) => +(m1[k] - m0[k]).toFixed(3);
  // aggregate LoAF script attribution
  const scripts = {};
  for (const l of d.loaf) for (const s of l.scripts) { const k = `${s.inv} ${s.fn || ''} ${s.url}:${s.ch}`; scripts[k] = (scripts[k] || 0) + s.d; }
  const topScripts = Object.entries(scripts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${v.toFixed(0)}ms ${k}`);
  return {
    label, wallMs: wall, frameMs: stats(d.frames), gpuMs: stats(d.gpu), longTasks: { n: d.longtasks.length, totalMs: Math.round(d.longtasks.reduce((a, b) => a + b, 0)), max: Math.round(Math.max(0, ...d.longtasks)) },
    loaf: { n: d.loaf.length, blockingMs: Math.round(d.loaf.reduce((a, l) => a + l.b, 0)), maxMs: Math.round(Math.max(0, ...d.loaf.map((l) => l.d))), topScripts },
    heapMB: d.heap, cdp: { ScriptDuration: dm('ScriptDuration'), TaskDuration: dm('TaskDuration'), LayoutCount: dm('LayoutCount'), RecalcStyleCount: dm('RecalcStyleCount'), LayoutDuration: dm('LayoutDuration'), RecalcStyleDuration: dm('RecalcStyleDuration'), JSHeapUsedMB: +(m1.JSHeapUsedSize / 1048576).toFixed(1) },
    info: d.info,
  };
}

async function gesture(c, vpName, dy, speed) {
  const vp = VIEWPORTS[vpName];
  await c.send('Input.synthesizeScrollGesture', { x: Math.round(vp.width / 2), y: Math.round(vp.height / 2), yDistance: -dy, speed, gestureSourceType: vp.mobile ? 'touch' : 'mouse', preventFling: true });
}

// ---------- modes ----------
async function probe() {
  const c = await launch();
  const o = await openPage(c, args.vp ?? 'mobile', { gpuTimer: true });
  await sleep(1500);
  const info = await evaluate(c, `(() => { const r = __perf.renderers[0]; const gl = r.getContext(); const dbg = gl.getExtension('WEBGL_debug_renderer_info'); return { renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), timer: !!gl.getExtension('EXT_disjoint_timer_query_webgl2'), renderers: __perf.renderers.length, scenes: __perf.scenes.length, stats: __perf.sceneStats(), dpr: devicePixelRatio, ua: navigator.userAgent }; })()`);
  console.log(JSON.stringify({ ...o, ...info }, null, 1));
  await c.close();
}

// C1 probe: per-frame material.version increments on drawn materials (idle ch1, scroll, idle ch7).
async function c1probe() {
  const vpName = args.vp ?? 'mobile';
  const c = await launch();
  await openPage(c, vpName, { probeC1: true });
  await sleep(5500);
  const win = async (label, fn) => {
    await evaluate(c, '(() => { __perf.c1.frames = []; __perf.c1.recording = true; })()');
    await fn();
    const fr = await evaluate(c, '(() => { __perf.c1.recording = false; return __perf.c1.frames; })()');
    const sum = (k) => fr.reduce((a, f) => a + f[k], 0); const mx = (k) => Math.max(0, ...fr.map((f) => f[k]));
    const rendered = fr.filter((f) => f.draws > 0);
    return { label, frames: fr.length, renderedFrames: rendered.length,
      transparentVersionIncPerFrame: { mean: rendered.length ? +(sum('transparentVersionIncrements') / rendered.length).toFixed(2) : 0, max: mx('transparentVersionIncrements'), total: sum('transparentVersionIncrements') },
      allVersionIncTotal: sum('versionIncrements'), maxDistinctTransparentMatsBumpedPerFrame: mx('mats'),
      drawsPerFrame: rendered.length ? +(sum('draws') / rendered.length).toFixed(1) : 0, splitDrawsPerFrame: rendered.length ? +(sum('splitDraws') / rendered.length).toFixed(1) : 0,
      sceneRendersPerFrame: rendered.length ? +(sum('sceneRenders') / rendered.length).toFixed(2) : 0 };
  };
  const max = (await scrollToProgress(c, 0)).max; await sleep(1500);
  const res = { vp: vpName, splitStats: await evaluate(c, '__perf.splitStats()'), windows: [] };
  res.windows.push(await win('idle-ch1-3s', () => sleep(3000)));
  res.windows.push(await win('scroll-full (800px/s)', () => gesture(c, vpName, max, 800)));
  await scrollToProgress(c, RANGES[6][0] + 0.5 * (RANGES[6][1] - RANGES[6][0])); await sleep(2500);
  res.windows.push(await win('idle-ch7-3s', () => sleep(3000)));
  res.splitStatsEnd = await evaluate(c, '__perf.splitStats()');
  if (args.control) {
    // Positive control (harness-only, runtime): put the un-split DoubleSide material back on every split mesh
    // (single material, as on F) and confirm the probe sees three's two-pass version bumps.
    res.controlReverted = await evaluate(c, `(() => { const s = __perf.mainScene(); const ds = new Map(); let n = 0;
      s.traverse((o) => { if (!o.isMesh || !Array.isArray(o.material) || o.material.length !== 2 || o.material[0].side !== 1) return;
        const f = o.material[1]; let m = ds.get(f); if (!m) { m = f.clone(); m.side = 2; ds.set(f, m); } o.material = m; n++; }); return n; })()`);
    await sleep(1000);
    res.windows.push(await win('CONTROL idle-ch7-3s, split undone at runtime', () => sleep(3000)));
  }
  console.log(JSON.stringify(res, null, 1));
  writeFileSync(join(OUT, `${TAG}-c1probe-${vpName}.json`), JSON.stringify(res, null, 1));
  await c.close();
}

async function screens() {
  const res = {};
  for (const vpName of (args.vps ?? 'desktop,mobile,landscape').split(',')) {
    const c = await launch();
    const o = await openPage(c, vpName, {});
    await sleep(5000); // intro (3.0s) + Lenis start
    // Step 4 (6a): the intro may now be held until the scene is warm. Wait (bounded) until the overlay is gone and
    // report it, so a screenshot taken under the overlay can never pass unnoticed.
    let overlayWaitMs = 0;
    for (; overlayWaitMs < 25000; overlayWaitMs += 100) { if (!(await evaluate(c, '!!document.getElementById("cinematic-intro")'))) break; await sleep(100); }
    const overlayGoneAtStart = !(await evaluate(c, '!!document.getElementById("cinematic-intro")'));
    if (overlayWaitMs > 0) await sleep(1500);
    if (args.apply) console.error('applied', await evaluate(c, `__perf.applyAll(${JSON.stringify(args.apply.split(','))})`));
    const stat0 = await evaluate(c, '__perf.sceneStats()');
    const dir = join(OUT, `${TAG}-screens`, vpName); mkdirSync(dir, { recursive: true });
    const shots = [];
    for (const s of SHOTS) {
      const pos = await scrollToProgress(c, s.p);
      await sleep(3500); // damp(lambda=5) converges in ~1s; HUD + bloom settle
      const actual = await evaluate(c, 'window.scrollY');
      const img = await c.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(dir, `${s.name}.png`), Buffer.from(img.data, 'base64'));
      const info = await evaluate(c, '__perf.info');
      const overlayPresent = await evaluate(c, '!!document.getElementById("cinematic-intro")');
      shots.push({ ...s, scrollY: actual, requestedY: pos.y, maxScroll: pos.max, info, overlayPresent });
    }
    res[vpName] = { overlayGoneAtStart, extraOverlayWaitMs: overlayWaitMs, readyAt: o.readyAt, nav: o.nav, sceneStats: await evaluate(c, '__perf.sceneStats()'), sceneStatsAtStart: stat0, shots };
    await c.close();
  }
  writeFileSync(join(OUT, `${TAG}-screens`, 'positions.json'), JSON.stringify(res, null, 1));
  console.log(JSON.stringify(res, null, 1));
}

async function perf() {
  const out = [];
  for (const vpName of (args.vps ?? 'mobile').split(',')) for (const cpu of (args.cpu ?? '1,4,6').split(',').map(Number)) {
    const c = await launch();
    const o = await openPage(c, vpName, { gpuTimer: true, cpu });
    await sleep(5500);
    if (args.apply) console.error('applied', await evaluate(c, `__perf.applyAll(${JSON.stringify(args.apply.split(','))})`));
    const r = { vp: vpName, cpu, readyAtMs: o.readyAt, nav: o.nav, scenarios: [] };
    const max = (await scrollToProgress(c, 0)).max; await sleep(1500);
    r.scenarios.push(await record(c, 'idle-ch1-5s', () => sleep(5000)));
    r.scenarios.push(await record(c, 'slow-scroll-full (400px/s)', () => gesture(c, vpName, max, 400)));
    await scrollToProgress(c, 0); await sleep(2000);
    r.scenarios.push(await record(c, 'fast-scroll-full (3000px/s)', () => gesture(c, vpName, max, 3000)));
    await sleep(1000);
    r.scenarios.push(await record(c, 'repeat-full-scroll x3 (down/up 2500px/s)', async () => { for (let i = 0; i < 3; i++) { await gesture(c, vpName, -max, 2500); await gesture(c, vpName, max, 2500); } }));
    await scrollToProgress(c, RANGES[6][0] + 0.5 * (RANGES[6][1] - RANGES[6][0])); await sleep(2500);
    r.scenarios.push(await record(c, 'idle-ch7-5s', () => sleep(5000)));
    await scrollToProgress(c, 1.05); await sleep(2500);
    r.scenarios.push(await record(c, 'idle-site-content-below-hero-5s', () => sleep(5000)));
    r.sceneStats = await evaluate(c, '__perf.sceneStats()');
    out.push(r); console.log(JSON.stringify(r, null, 1));
    await c.close();
  }
  writeFileSync(join(OUT, `${TAG}-perf-${args.vps ?? 'mobile'}.json`), JSON.stringify(out, null, 1));
}

// Runtime A/B cost attribution inside the harness only (no source edits).
async function exp() {
  const vpName = args.vp ?? 'mobile';
  const cpu = Number(args.cpu ?? 1);
  const c = await launch();
  await openPage(c, vpName, { gpuTimer: true, cpu, countGL: true });
  await sleep(5500);
  const point = RANGES[6][0] + 0.5 * (RANGES[6][1] - RANGES[6][0]);
  await scrollToProgress(c, point); await sleep(3000);
  const glFrame = await evaluate(c, '({ gl: __perf.glFrame, info: __perf.info })');
  const res = { vp: vpName, cpu, glCallsPerFrameAtCh7: glFrame, runs: [] };
  const runs = [
    ['baseline', ''],
    ['shadowMap.autoUpdate=false (frozen, maps already rendered)', '__perf.renderers[0].shadowMap.autoUpdate = false;'],
    ['skip reflector FBO render + blur (2048^2)', '__perf.renderers[0].shadowMap.autoUpdate = true; __perf.exp.skipReflector = true;'],
    ['frozen shadows + skip reflector', '__perf.renderers[0].shadowMap.autoUpdate = false; __perf.exp.skipReflector = true;'],
    ['baseline again', '__perf.renderers[0].shadowMap.autoUpdate = true; __perf.exp.skipReflector = false;'],
  ];
  for (const [label, js] of runs) {
    await evaluate(c, `(() => { ${js} })()`); await sleep(800);
    const idle = await record(c, `${label} | idle@ch7`, () => sleep(4000));
    const gl = await evaluate(c, '__perf.glFrame');
    await scrollToProgress(c, RANGES[1][0]); await sleep(1500);
    const max = (await scrollToProgress(c, RANGES[1][0])).max;
    const scroll = await record(c, `${label} | scroll ch2->ch7`, () => gesture(c, vpName, Math.round((point - RANGES[1][0]) * max), 800));
    res.runs.push({ label, idle: { frameMs: idle.frameMs, gpuMs: idle.gpuMs, glPerFrame: gl, info: idle.info }, scroll: { frameMs: scroll.frameMs, gpuMs: scroll.gpuMs, loaf: scroll.loaf, cdp: scroll.cdp } });
    await scrollToProgress(c, point); await sleep(1500);
  }
  console.log(JSON.stringify(res, null, 1));
  writeFileSync(join(OUT, `${TAG}-exp-${vpName}-cpu${cpu}.json`), JSON.stringify(res, null, 1));
  await c.close();
}

async function cpuprofile() {
  const vpName = args.vp ?? 'mobile'; const cpu = Number(args.cpu ?? 4);
  const c = await launch();
  await openPage(c, vpName, { cpu });
  await sleep(6000);
  const max = (await scrollToProgress(c, 0)).max; await sleep(1500);
  await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 250 }); await c.send('Profiler.start');
  await gesture(c, vpName, max, 600);
  await sleep(2000);
  const { profile } = await c.send('Profiler.stop');
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map(); const total = profile.timeDeltas.reduce((a, b) => a + b, 0);
  profile.samples.forEach((id, i) => { const n = byId.get(id); const cf = n.callFrame; const k = `${cf.functionName || '(anon)'} ${cf.url.split('/').pop().split('?')[0]}:${cf.lineNumber + 1}`; self.set(k, (self.get(k) || 0) + (profile.timeDeltas[i] || 0)); });
  const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 45).map(([k, v]) => `${(v / 1000).toFixed(1)}ms ${(100 * v / total).toFixed(1)}% ${k}`);
  // by file
  const byFile = new Map(); for (const [k, v] of self) { const f = k.split(' ').pop().split(':')[0]; byFile.set(f, (byFile.get(f) || 0) + v); }
  const files = [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k, v]) => `${(v / 1000).toFixed(1)}ms ${(100 * v / total).toFixed(1)}% ${k}`);
  const res = { vp: vpName, cpu, url: URL_, totalMs: Math.round(total / 1000), topSelf: top, byFile: files };
  console.log(JSON.stringify(res, null, 1));
  writeFileSync(join(OUT, `${TAG}-cpuprofile-${vpName}-cpu${cpu}.json`), JSON.stringify(res, null, 1));
  await c.close();
}

// Startup: long tasks + DPR/drawing-buffer timeline + program count from navigation to ~9 s.
async function startup() {
  const out = [];
  for (const vpName of (args.vps ?? 'mobile').split(',')) for (const cpu of (args.cpu ?? '4').split(',').map(Number)) {
    const c = await launch();
    await c.send('Page.enable'); await c.send('Runtime.enable');
    const vp = VIEWPORTS[vpName];
    await c.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor, mobile: vp.mobile, ...(vp.orient ? { screenOrientation: vp.orient } : {}) });
    if (vp.mobile) { await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await c.send('Emulation.setUserAgentOverride', { userAgent: vp.ua, platform: 'Linux armv8l' }); }
    const tl = `(() => { const T = window.__tl = []; const lt = window.__lt = []; let last = '';
      new PerformanceObserver((l) => { for (const e of l.getEntries()) lt.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask', buffered: true });
      setInterval(() => { const r = window.__perf && __perf.renderers[0]; if (!r) return; const s = r.getPixelRatio() + ' ' + r.domElement.width + 'x' + r.domElement.height + ' aa=' + r.getContextAttributes().antialias + ' programs=' + (r.info.programs||[]).length + ' tex=' + r.info.memory.textures;
        if (s !== last) { last = s; T.push([Math.round(performance.now()), s]); } }, 50); })();`;
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT({}) + tl });
    await c.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    await c.send('Page.navigate', { url: URL_ });
    await sleep(10000);
    const d = await evaluate(c, '({ tl: window.__tl, lt: window.__lt, res: performance.getEntriesByType("resource").filter(r => /glb|hdr|ExperienceRoot|benchmarks|detect-gpu/.test(r.name)).map(r => [r.name.split("/").pop().slice(0,50), Math.round(r.startTime), Math.round(r.responseEnd)]) })');
    const r = { vp: vpName, cpu, dprTimeline: d.tl, longTasks: d.lt, totalLongTaskMs: d.lt.reduce((a, x) => a + x[1], 0), resources: d.res };
    out.push(r); console.log(JSON.stringify(r));
    await c.close();
  }
  writeFileSync(join(OUT, `${TAG}-startup.json`), JSON.stringify(out, null, 1));
}

async function startprofile() {
  const vpName = args.vp ?? 'mobile'; const cpu = Number(args.cpu ?? 1);
  const c = await launch();
  await c.send('Page.enable'); await c.send('Runtime.enable');
  const vp = VIEWPORTS[vpName];
  await c.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor, mobile: vp.mobile });
  if (vp.mobile) { await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await c.send('Emulation.setUserAgentOverride', { userAgent: vp.ua, platform: 'Linux armv8l' }); }
  await c.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 500 }); await c.send('Profiler.start');
  await c.send('Page.navigate', { url: URL_ });
  await sleep(9000);
  const { profile } = await c.send('Profiler.stop');
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map(); for (const n of profile.nodes) for (const ch of n.children || []) parent.set(ch, n.id);
  const self = new Map(); const incl = new Map();
  profile.samples.forEach((id, i) => {
    const dt = profile.timeDeltas[i] || 0; const n = byId.get(id); const cf = n.callFrame;
    const k = `${cf.functionName || '(anon)'} ${cf.url.split('/').pop().split('?')[0]}`; self.set(k, (self.get(k) || 0) + dt);
    const seen = new Set(); let cur = id; while (cur) { const m = byId.get(cur).callFrame; const kk = `${m.functionName || '(anon)'} ${m.url.split('/').pop().split('?')[0]}`; if (!seen.has(kk)) { seen.add(kk); incl.set(kk, (incl.get(kk) || 0) + dt); } cur = parent.get(cur); }
  });
  const fmt = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => `${(v / 1000).toFixed(0)}ms ${k}`);
  const res = { vp: vpName, cpu, url: URL_, topSelf: fmt(self), topInclusive: fmt(incl) };
  console.log(JSON.stringify(res, null, 1));
  writeFileSync(join(OUT, `${TAG}-startprofile-${vpName}-cpu${cpu}.json`), JSON.stringify(res, null, 1));
  await c.close();
}

async function ctxloss() {
  const c = await launch(); await openPage(c, 'mobile', {}); await sleep(5000);
  await scrollToProgress(c, 0.5303); await sleep(3000);
  const before = await evaluate(c, '__perf.info.frame');
  await evaluate(c, `(() => { const r = __perf.renderers[0]; window.__lc = r.getContext().getExtension('WEBGL_lose_context'); window.__ev = []; const cv = r.domElement; cv.addEventListener('webglcontextlost', () => __ev.push('lost')); cv.addEventListener('webglcontextrestored', () => __ev.push('restored')); __lc.loseContext(); return true; })()`);
  await sleep(1500);
  const mid = await evaluate(c, '({ ev: __ev, lost: __perf.renderers[0].getContext().isContextLost(), frame: __perf.info.frame })');
  await evaluate(c, '__lc.restoreContext()'); await sleep(5000);
  const after = await evaluate(c, '({ ev: __ev, lost: __perf.renderers[0].getContext().isContextLost(), renderers: __perf.renderers.length, frame: __perf.info.frame, calls: __perf.info.calls, programs: __perf.info.programs, tex: __perf.info.textures })');
  const img = await c.send('Page.captureScreenshot', { format: 'png' }); mkdirSync(join(OUT, 'ctxloss', 'b'), { recursive: true }); writeFileSync(join(OUT, 'ctxloss', 'b', 'ch7-mid.png'), Buffer.from(img.data, 'base64'));
  console.log(JSON.stringify({ before, mid, after })); await c.close();
}

// Intro sanity: sample the CinematicIntro title/overlay opacity over time and take screenshots near
// t=1.0 s and t=2.0 s after navigation (actual capture times are recorded; the shader-compile long
// task can delay them). Harness-only; reads DOM state.
async function intro() {
  const vpName = args.vp ?? 'mobile'; const cpu = Number(args.cpu ?? 1);
  const c = await launch();
  await c.send('Page.enable'); await c.send('Runtime.enable');
  const vp = VIEWPORTS[vpName];
  await c.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor, mobile: vp.mobile, ...(vp.orient ? { screenOrientation: vp.orient } : {}) });
  if (vp.mobile) { await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await c.send('Emulation.setUserAgentOverride', { userAgent: vp.ua, platform: 'Linux armv8l' }); }
  const sampler = `(() => { const S = window.__intro = []; let last = '';
    const tick = () => { const ov = document.getElementById('cinematic-intro'); const t = ov && ov.firstElementChild;
      const s = ov ? (+getComputedStyle(t).opacity).toFixed(2) + ' ov=' + (+getComputedStyle(ov).opacity).toFixed(2) : 'gone';
      const cv = !!document.querySelector('canvas'); const k = s + ' canvas=' + cv;
      if (k !== last) { last = k; S.push([Math.round(performance.now()), k]); } requestAnimationFrame(tick); };
    requestAnimationFrame(tick); })();`;
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT({}) + sampler });
  await c.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  const dir = join(OUT, `${TAG}-intro`, vpName); mkdirSync(dir, { recursive: true });
  const t0 = Date.now(); await c.send('Page.navigate', { url: URL_ });
  const shots = [];
  for (const at of [1000, 2000]) {
    while (Date.now() - t0 < at) await sleep(10);
    const req = Date.now() - t0; const img = await c.send('Page.captureScreenshot', { format: 'png' }); const got = Date.now() - t0;
    writeFileSync(join(dir, `t${at}.png`), Buffer.from(img.data, 'base64')); shots.push({ at, requestedMs: req, returnedMs: got });
  }
  await sleep(6000);
  const tl = await evaluate(c, 'window.__intro');
  const res = { vp: vpName, cpu, shots, introTimeline: tl };
  console.log(JSON.stringify(res, null, 1));
  writeFileSync(join(OUT, 'out', `${TAG}-intro-${vpName}-cpu${cpu}.json`).replace(/out[\\/]out/, 'out'), JSON.stringify(res, null, 1));
  await c.close();
}

// Shadow-input audit: do any shadow-map inputs change across the 9 chapters / a slow full scroll?
// Records per-frame effective shadow passes and a key of every shadow-casting light's depth inputs plus
// the visible caster set (see INIT shadowAudit). --ctx also loses/restores the context at the end.
async function shadowaudit() {
  const out = {};
  for (const vpName of (args.vps ?? 'mobile,desktop').split(',')) {
    const c = await launch();
    await openPage(c, vpName, { shadowAudit: true });
    const setLabel = (l) => evaluate(c, `(() => { __perf.sa.label = ${JSON.stringify(l)}; return true; })()`);
    await sleep(5500);
    for (const s of SHOTS) { await setLabel('settle:' + s.name); await scrollToProgress(c, s.p); await sleep(1500); await setLabel('idle:' + s.name); await sleep(1500); }
    await setLabel('settle:top'); const max = (await scrollToProgress(c, 0)).max; await sleep(2000);
    await setLabel('slowScrollDown400'); await gesture(c, vpName, max, 400); await sleep(1500);
    await setLabel('fastScrollUp3000'); await gesture(c, vpName, -max, 3000); await sleep(1500);
    await setLabel('resize');
    const vp = VIEWPORTS[vpName];
    await c.send('Emulation.setDeviceMetricsOverride', { width: vp.height, height: vp.width, deviceScaleFactor: vp.deviceScaleFactor, mobile: vp.mobile });
    await sleep(1500);
    await c.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor, mobile: vp.mobile, ...(vp.orient ? { screenOrientation: vp.orient } : {}) });
    await sleep(1500);
    if (args.ctx) {
      await setLabel('ctxLost');
      await evaluate(c, `(() => { const r = __perf.renderers[0]; window.__lc = r.getContext().getExtension('WEBGL_lose_context'); __lc.loseContext(); return true; })()`);
      await sleep(1500); await setLabel('ctxRestored'); await evaluate(c, '__lc.restoreContext()'); await sleep(4000);
    }
    await setLabel('end'); await sleep(300);
    const d = await evaluate(c, `(() => { const A = __perf.sa; return { frames: A.frames, keyDetail: A.keyDetail, ikeys: A.ikeys.size }; })()`);
    // aggregate per label
    const seg = {};
    for (const f of d.frames) {
      const s = (seg[f.label] ??= { frames: 0, mainFrames: 0, passes: 0, passesRefl: 0, passesMain: 0, framesWithPass: 0, depthDraws: 0, keys: new Set(), ikeys: new Set(), castersMax: 0, castersAllMax: 0, lights: new Set(), nodes: new Set(), autoUpdate: new Set() });
      s.frames++; if (f.main) s.mainFrames++; s.passes += f.passes; s.passesRefl += f.passesRefl; s.passesMain += f.passesMain; if (f.passes) s.framesWithPass++;
      s.depthDraws += f.depthDraws; if (f.key >= 0) s.keys.add(f.key); if (f.ikey >= 0) s.ikeys.add(f.ikey);
      s.castersMax = Math.max(s.castersMax, f.casters); s.castersAllMax = Math.max(s.castersAllMax, f.castersAll); s.lights.add(f.lights); s.nodes.add(f.nodes); s.autoUpdate.add(f.autoUpdate);
    }
    const segments = Object.fromEntries(Object.entries(seg).map(([k, s]) => [k, { ...s, keys: [...s.keys], ikeys: s.ikeys.size, lights: [...s.lights], nodes: [...s.nodes], autoUpdate: [...s.autoUpdate] }]));
    // field-level diff between distinct keys (what changed, if anything)
    const flat = (o, p = '', acc = {}) => { if (o && typeof o === 'object') { for (const [k, v] of Object.entries(o)) flat(v, p ? p + '.' + k : k, acc); } else acc[p] = o; return acc; };
    const base = d.keyDetail[0] ? flat(d.keyDetail[0].rec) : {};
    const diffs = d.keyDetail.slice(1).map((k, i) => { const f = flat(k.rec); const ch = [...new Set([...Object.keys(base), ...Object.keys(f)])].filter((x) => base[x] !== f[x]);
      return { key: i + 1, firstFrame: k.firstFrame, label: k.label, changedFields: ch.slice(0, 40), nChanged: ch.length }; });
    const keyFrames = d.frames.filter((f) => f.key >= 0);
    let keyChanges = 0; for (let i = 1; i < keyFrames.length; i++) if (keyFrames[i].key !== keyFrames[i - 1].key) keyChanges++;
    const totals = d.frames.reduce((a, f) => ({ frames: a.frames + 1, passes: a.passes + f.passes, framesWithPass: a.framesWithPass + (f.passes ? 1 : 0), depthDraws: a.depthDraws + f.depthDraws }), { frames: 0, passes: 0, framesWithPass: 0, depthDraws: 0 });
    // every frame that rendered a shadow pass, plus its neighbours, for ordering analysis
    const passFrames = [];
    d.frames.forEach((f, i) => { if (f.passes) for (let j = Math.max(0, i - 1); j <= Math.min(d.frames.length - 1, i + 1); j++) passFrames.push({ i: j, ...d.frames[j] }); });
    out[vpName] = { totals, passFrames, distinctKeys: d.keyDetail.length, keyChangesBetweenConsecutiveMainFrames: keyChanges, distinctIntensityKeys: d.ikeys, diffs,
      firstKey: d.keyDetail[0] ?? null, segments };
    await c.close();
  }
  const file = join(OUT, 'out', `${TAG}-shadowaudit.json`).replace(/out[\\/]out/, 'out');
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(out, null, 1));
  // compact console summary
  for (const [vp, r] of Object.entries(out)) {
    console.log(`== ${vp}: frames=${r.totals.frames} effectiveShadowPasses=${r.totals.passes} framesWithPass=${r.totals.framesWithPass} depthDraws=${r.totals.depthDraws} distinctKeys=${r.distinctKeys} keyChanges=${r.keyChangesBetweenConsecutiveMainFrames} distinctIntensityKeys=${r.distinctIntensityKeys}`);
    for (const df of r.diffs) console.log('  diff', JSON.stringify(df));
    for (const [k, s] of Object.entries(r.segments)) console.log(`  ${k.padEnd(22)} frames=${s.frames} passes=${s.passes} (refl ${s.passesRefl}, main ${s.passesMain}) depthDraws=${s.depthDraws} keys=${s.keys.join('|')} ikeys=${s.ikeys} casters=${s.castersMax}/${s.castersAllMax} lights=${s.lights} nodes=${s.nodes} autoUpdate=${s.autoUpdate}`);
  }
  console.log('written', file);
}

// C6 probe (harness-only, read-only): per-frame bindFramebuffer / clear counts paired with the number of
// effective shadow passes in the same frame, plus shadow state + allocated map sizes per segment.
// Segments: idle ch1, slow scroll, idle ch7, resize (refresh event), context loss + restore (refresh event).
async function c6probe() {
  const out = {};
  for (const vpName of (args.vps ?? 'mobile').split(',')) {
    const c = await launch();
    await openPage(c, vpName, { shadowAudit: true, countGL: true, cpu: args.cpu ? Number(args.cpu) : undefined });
    await sleep(5500);
    // Paired recorder: runs after the INIT ticks in the same rAF, so P.glFrame and the last A.frames entry both
    // describe the previous rendered frame.
    await evaluate(c, `(() => { const P = __perf, A = P.sa; P.c6 = []; let seen = A.frames.length;
      const t = () => { requestAnimationFrame(t); if (A.frames.length === seen) return; const f = A.frames[A.frames.length - 1]; seen = A.frames.length;
        const g = P.glFrame || {}; P.c6.push({ label: A.label, bind: g.bindFramebuffer || 0, clear: g.clear || 0, draws: (g.drawElements || 0) + (g.drawArrays || 0), passes: f.passes, passesMain: f.passesMain, passesRefl: f.passesRefl, main: f.main }); };
      requestAnimationFrame(t); return true; })()`);
    const setLabel = (l) => evaluate(c, `(() => { __perf.sa.label = ${JSON.stringify(l)}; return true; })()`);
    const state = (tag) => evaluate(c, `(() => { const r = __perf.renderers[0]; const sm = r.shadowMap; const st = __perf.sceneStats();
      return { enabled: sm.enabled, type: sm.type, autoUpdate: sm.autoUpdate, needsUpdate: sm.needsUpdate, lost: r.getContext().isContextLost(), shadowLights: st.shadowLights, castShadowMeshes: st.castShadowMeshes, receiveShadowMeshes: st.receiveShadowMeshes }; })()`).then((s) => ({ ...s, tag }));
    const states = [];
    const max = (await scrollToProgress(c, 0)).max; await setLabel('settle-ch1'); await sleep(1500);
    states.push(await state('ch1'));
    await setLabel('idle-ch1-3s'); await sleep(3000);
    await setLabel('slow-scroll-400'); await gesture(c, vpName, max, 400);
    await setLabel('settle-ch7'); await scrollToProgress(c, RANGES[6][0] + 0.5 * (RANGES[6][1] - RANGES[6][0])); await sleep(2500);
    await setLabel('idle-ch7-3s'); await sleep(3000);
    states.push(await state('ch7'));
    const vp = VIEWPORTS[vpName];
    await setLabel('resize-swap'); await c.send('Emulation.setDeviceMetricsOverride', { width: vp.height, height: vp.width, deviceScaleFactor: vp.deviceScaleFactor, mobile: vp.mobile }); await sleep(1500);
    await setLabel('resize-back'); await c.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor, mobile: vp.mobile, ...(vp.orient ? { screenOrientation: vp.orient } : {}) }); await sleep(1500);
    await setLabel('idle-after-resize-2s'); await sleep(2000);
    states.push(await state('after-resize'));
    await setLabel('ctx-lost');
    await evaluate(c, `(() => { const r = __perf.renderers[0]; window.__lc = r.getContext().getExtension('WEBGL_lose_context'); __lc.loseContext(); return true; })()`);
    await sleep(1500);
    await setLabel('ctx-restored'); await evaluate(c, '__lc.restoreContext()'); await sleep(4000);
    await setLabel('idle-after-restore-2s'); await sleep(2000);
    states.push(await state('after-restore'));
    await setLabel('end'); await sleep(200);
    const fr = await evaluate(c, '__perf.c6');
    const seg = {};
    for (const f of fr) {
      const s = (seg[f.label] ??= { frames: 0, framesWithPass: 0, passesMain: 0, passesRefl: 0, quiet: {}, withPass: {} });
      s.frames++; s.passesMain += f.passesMain; s.passesRefl += f.passesRefl;
      const k = `${f.bind}/${f.clear}`;
      if (f.passes) { s.framesWithPass++; s.withPass[k] = (s.withPass[k] || 0) + 1; } else s.quiet[k] = (s.quiet[k] || 0) + 1;
    }
    out[vpName] = { segments: seg, states };
    await c.close();
  }
  const file = join(OUT, 'out', `${TAG}-c6probe.json`).replace(/out[\\/]out/, 'out');
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(out, null, 1));
  for (const [vp, r] of Object.entries(out)) {
    console.log(`== ${vp}`);
    for (const [k, s] of Object.entries(r.segments)) console.log(`  ${k.padEnd(22)} frames=${s.frames} framesWithPass=${s.framesWithPass} (main ${s.passesMain}, refl ${s.passesRefl}) bind/clear quiet=${JSON.stringify(s.quiet)} withPass=${JSON.stringify(s.withPass)}`);
    for (const s of r.states) console.log('  state', JSON.stringify(s));
  }
  console.log('written', file);
}

// Signature-overhead profile (harness-only). Inclusive CPU time of samples whose stack contains a frame inside
// [--sigLine, --sigCol0..--sigCol1) of the ExperienceRoot chunk (the shadowSignature + ShadowFreeze code).
// The freeze saving is measured by an in-session A/B instead: frozen (as shipped) vs autoUpdate=true set at
// runtime (per-frame shadow passes back, signature still running), same position.
async function sigprofile() {
  const vpName = args.vp ?? 'mobile'; const cpu = Number(args.cpu ?? 4);
  const L = Number(args.sigLine), C0 = Number(args.sigCol0), C1 = Number(args.sigCol1);
  const c = await launch();
  await openPage(c, vpName, { cpu, gpuTimer: true });
  await sleep(5500);
  const max = (await scrollToProgress(c, 0)).max; await sleep(1500);
  const prof = async (label, fn) => {
    await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 100 }); await c.send('Profiler.start');
    await fn();
    const { profile } = await c.send('Profiler.stop');
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const parent = new Map(); for (const n of profile.nodes) for (const ch of n.children || []) parent.set(ch, n.id);
    const inSig = (cf) => /ExperienceRoot/.test(cf.url) && cf.lineNumber === L && cf.columnNumber >= C0 && cf.columnNumber < C1;
    let total = 0, busy = 0, sig = 0; const sigSelf = new Map();
    profile.samples.forEach((id, i) => {
      const dt = profile.timeDeltas[i] || 0; total += dt; const n = byId.get(id);
      if (!['(idle)', '(program)', '(garbage collector)'].includes(n.callFrame.functionName)) busy += dt;
      let cur = id, hit = false; while (cur) { if (inSig(byId.get(cur).callFrame)) { hit = true; break; } cur = parent.get(cur); }
      if (hit) { sig += dt; const k = `${n.callFrame.functionName || '(anon)'}:${n.callFrame.columnNumber}`; sigSelf.set(k, (sigSelf.get(k) || 0) + dt); }
    });
    const frames = await evaluate(c, '__perf.info.frame');
    return { label, totalMs: +(total / 1000).toFixed(1), busyMs: +(busy / 1000).toFixed(1), sigInclusiveMs: +(sig / 1000).toFixed(2), sigShareOfBusyPct: +(100 * sig / busy).toFixed(2),
      sigTop: [...sigSelf.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${(v / 1000).toFixed(2)}ms ${k}`), frameCounter: frames };
  };
  const res = { vp: vpName, cpu, range: { L, C0, C1 }, profiles: [], ab: [] };
  res.profiles.push(await prof('slow-scroll-full (400px/s)', () => gesture(c, vpName, max, 400)));
  const ch7 = RANGES[6][0] + 0.5 * (RANGES[6][1] - RANGES[6][0]);
  await scrollToProgress(c, ch7); await sleep(2500);
  const f0 = await evaluate(c, '__perf.info.frame');
  res.profiles.push(await prof('idle-ch7-5s', () => sleep(5000)));
  res.profiles[1].framesInWindow = (await evaluate(c, '__perf.info.frame')) - f0;
  // A/B in the same session: alternate frozen / unfrozen 3x each, 4 s per window, idle at ch7.
  for (let i = 0; i < 3; i++) for (const [label, js] of [['frozen (as shipped)', 'false'], ['autoUpdate=true (runtime unfreeze)', 'true']]) {
    await evaluate(c, `(() => { __perf.renderers[0].shadowMap.autoUpdate = ${js}; return true; })()`); await sleep(800);
    const r = await record(c, label, () => sleep(4000));
    res.ab.push({ label, frameMs: r.frameMs.mean, p95: r.frameMs.p95, scriptMsPerFrame: +(1000 * r.cdp.ScriptDuration / r.frameMs.n).toFixed(2), gpuMs: r.gpuMs?.mean ?? null });
  }
  await evaluate(c, '(() => { __perf.renderers[0].shadowMap.autoUpdate = false; return true; })()');
  console.log(JSON.stringify(res, null, 1));
  writeFileSync(join(OUT, 'out', `${TAG}-sigprofile-${vpName}-cpu${cpu}.json`).replace(/out[\\/]out/, 'out'), JSON.stringify(res, null, 1));
  await c.close();
}

// ---------- Step 4 (6a) verification: intro trace (harness-only, read-only w.r.t. the app) ----------
// Per rAF: title + overlay opacity; intro mount time (first GSAP write to the title style, MutationObserver);
// long tasks (buffered); gm:scene-warm mark (performance.mark wrapped: time, reason, programs at that instant);
// first real 3D render (renderer.render with scene.environment set); programs after the first real frame and at
// the end (ids + names, so additions after warm-up can be listed); KHR_parallel_shader_compile support;
// DPR/drawing-buffer timeline. Optional CFG.lose = 'pre' | 'post': lose the WebGL context right before / right
// after the app's renderer.compileAsync call (i.e. after the Suspense commit, during warm-up).
const TRACE = (cfg) => `(() => {
  const CFG = ${JSON.stringify(cfg)};
  const X = window.__trace = { mount: null, samples: [], gone: null, lt: [], warm: null, firstReal: null, progAfterFirst: null, progTimeline: [], dpr: [], khr: null, lose: null, compileCalls: 0, rendersWhileLost: 0, rendersAfterRestore: 0, restoredAt: null };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) X.lt.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask', buffered: true });
  const progs = (r) => (r.info.programs || []).map((p) => [p.id, p.name]);
  const R = () => window.__perf && __perf.renderers[0];
  const om = performance.mark.bind(performance);
  performance.mark = function (name, opts) {
    const m = om(name, opts);
    if (name === 'gm:scene-warm' && !X.warm) { const r = R(); X.warm = { t: Math.round(performance.now()), reason: opts && opts.detail && opts.detail.reason, programs: r ? progs(r) : null }; }
    return m;
  };
  __THREE_DEVTOOLS__.addEventListener('observe', (e) => {
    const r = e.detail; if (!r || !r.isWebGLRenderer) return;
    const gl = r.getContext(); X.khr = (gl.getSupportedExtensions() || []).includes('KHR_parallel_shader_compile');
    const orender = r.render;
    r.render = function (scene, cam) {
      if (gl.isContextLost()) X.rendersWhileLost++; else if (X.restoredAt) X.rendersAfterRestore++;
      if (!X.firstReal && scene && scene.environment) { const t0 = performance.now(); const ret = orender.call(this, scene, cam); X.firstReal = { t: Math.round(t0), dur: Math.round(performance.now() - t0), programsBefore: (r.info.programs || []).length }; return ret; }
      return orender.call(this, scene, cam);
    };
    if (CFG.lose) {
      const oc = r.compileAsync;
      r.compileAsync = function (...a) {
        X.compileCalls++;
        const lc = gl.getExtension('WEBGL_lose_context'); window.__lc = lc;
        if (CFG.lose === 'pre' && !X.lose) { X.lose = { t: Math.round(performance.now()), when: 'before compileAsync' }; lc.loseContext(); }
        const p = oc.apply(this, a);
        if (CFG.lose === 'post' && !X.lose) { X.lose = { t: Math.round(performance.now()), when: 'after compileAsync' }; lc.loseContext(); }
        return p;
      };
      r.domElement.addEventListener('webglcontextlost', () => { X.lostEv = Math.round(performance.now()); });
      r.domElement.addEventListener('webglcontextrestored', () => { X.restoredAt = Math.round(performance.now()); });
    }
  });
  let lastDpr = '', lastP = -1, framesAfterFirst = 0;
  const tick = () => {
    requestAnimationFrame(tick);
    const t = performance.now();
    const ov = document.getElementById('cinematic-intro');
    if (ov) { const ti = ov.firstElementChild; X.samples.push([+t.toFixed(1), +(+getComputedStyle(ti).opacity).toFixed(3), +(+getComputedStyle(ov).opacity).toFixed(3)]); }
    else if (X.mount && X.gone === null) X.gone = Math.round(t);
    const r = R();
    if (r) {
      const s = r.getPixelRatio() + ' ' + r.domElement.width + 'x' + r.domElement.height + ' aa=' + r.getContextAttributes()?.antialias;
      if (s !== lastDpr) { lastDpr = s; X.dpr.push([Math.round(t), s]); }
      const n = (r.info.programs || []).length; if (n !== lastP) { lastP = n; X.progTimeline.push([Math.round(t), n]); }
      if (X.firstReal && framesAfterFirst < 2 && ++framesAfterFirst === 2) X.progAfterFirst = { t: Math.round(t), programs: progs(r) };
    }
  };
  requestAnimationFrame(tick);
  new MutationObserver(() => { if (X.mount) return; const ov = document.getElementById('cinematic-intro'); const ti = ov && ov.firstElementChild;
    if (ti && /translate/.test(ti.style.transform)) X.mount = Math.round(performance.now()); })
    .observe(document, { subtree: true, attributes: true, attributeFilter: ['style'], childList: true });
  X.final = () => { const r = R(); return r ? progs(r) : null; };
})();`;

function analyzeTrace(d) {
  const lt = d.lt.filter(([s]) => s < 6000);
  const overlap = (a, b) => lt.filter(([s, du]) => s < b && s + du > a);
  const maxOf = (arr) => arr.reduce((m, x) => (x[1] > m[1] ? x : m), [null, 0]);
  const m = d.mount ?? NaN; // NaN => mount not detected; reveal-relative fields become null/0
  const S = d.samples;
  const inWin = (a, b) => S.filter(([t]) => t >= a && t <= b);
  const gaps = (arr) => { let g = 0; for (let i = 1; i < arr.length; i++) g = Math.max(g, arr[i][0] - arr[i - 1][0]); return +g.toFixed(1); };
  const introEnd = d.gone ?? (S.length ? S[S.length - 1][0] : null);
  const revealA = m + 500, revealB = m + 1300;
  // reveal frames with an intermediate title opacity (0 < o < 1): a smooth reveal shows many distinct values
  const reveal = inWin(revealA, revealB + 50);
  const distinct = new Set(reveal.map((x) => x[1]).filter((o) => o > 0 && o < 1)).size;
  const firstVis = S.find((x) => x[1] > 0); const full = S.find((x) => x[1] >= 0.999);
  const fadeStart = S.find((x) => x[2] < 0.995); const fadeEnd = S.find((x) => x[2] <= 0.001);
  const ids = (p) => new Set((p || []).map((x) => x[0]));
  const warmIds = ids(d.warm && d.warm.programs);
  const fin = d.finalPrograms || [];
  const addedAfterWarm = d.warm ? fin.filter((x) => !warmIds.has(x[0])).map((x) => x[1]) : null;
  const firstIds = ids(d.progAfterFirst && d.progAfterFirst.programs);
  const addedAfterFirstFrame = d.progAfterFirst ? fin.filter((x) => !firstIds.has(x[0])).map((x) => x[1]) : null;
  return {
    longTasks0to6s: lt,
    maxTaskOverlapping_nav0_5to3_0s: maxOf(overlap(500, 3000)),
    tasksOver250_nav0_5to3_0s: overlap(500, 3000).filter((x) => x[1] > 250),
    introMountMs: m,
    maxTaskOverlapping_reveal: maxOf(overlap(revealA, revealB)),
    maxTaskOverlapping_mountTo_end: maxOf(overlap(m, introEnd ?? m + 3000)),
    revealWindow: [revealA, revealB],
    framesInReveal: inWin(revealA, revealB).length,
    maxGapInRevealMs: gaps(inWin(revealA - 20, revealB + 20)),
    distinctIntermediateTitleOpacitiesInReveal: distinct,
    framesInNav0_5to1_3: inWin(500, 1300).length,
    maxGapNav0_5to1_3: gaps(inWin(480, 1320)),
    maxGapWholeIntroMs: gaps(inWin(m, introEnd ?? Infinity)),
    titleFirstVisibleMs: firstVis ? Math.round(firstVis[0]) : null, titleFullMs: full ? Math.round(full[0]) : null,
    fadeStartMs: fadeStart ? Math.round(fadeStart[0]) : null, fadeEndMs: fadeEnd ? Math.round(fadeEnd[0]) : null, overlayRemovedMs: d.gone,
    fadeStartRelMountS: fadeStart ? +((fadeStart[0] - m) / 1000).toFixed(3) : null, overlayRemovedRelMountS: d.gone ? +((d.gone - m) / 1000).toFixed(3) : null,
    warm: d.warm ? { t: d.warm.t, relMountS: +((d.warm.t - m) / 1000).toFixed(3), reason: d.warm.reason, programs: d.warm.programs.length } : null,
    firstReal3DFrame: d.firstReal, programsAfterFirstRealFrame: d.progAfterFirst ? d.progAfterFirst.programs.length : null, programsFinal: fin.length,
    addedAfterWarm, addedAfterFirstFrame, progTimeline: d.progTimeline, dprTimeline: d.dpr, khrParallelShaderCompile: d.khr,
  };
}

async function openTrace(c, vpName, cpu, cfg = {}) {
  await c.send('Page.enable'); await c.send('Runtime.enable');
  const vp = VIEWPORTS[vpName];
  await c.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor, mobile: vp.mobile, ...(vp.orient ? { screenOrientation: vp.orient } : {}) });
  if (vp.mobile) { await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await c.send('Emulation.setUserAgentOverride', { userAgent: vp.ua, platform: 'Linux armv8l' }); }
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT({}) + TRACE(cfg) });
  await c.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await c.send('Page.navigate', { url: URL_ });
}
const readTrace = (c) => evaluate(c, '(() => { const X = __trace; return { ...X, final: undefined, finalPrograms: X.final() }; })()');

async function introtrace() {
  const out = [];
  const reps = Number(args.reps ?? 1);
  for (const vpName of (args.vps ?? 'mobile').split(',')) for (const cpu of (args.cpu ?? '1').split(',').map(Number)) for (let rep = 0; rep < reps; rep++) {
    const c = await launch();
    await openTrace(c, vpName, cpu);
    await sleep(Number(args.waitMs ?? 11000));
    const d = await readTrace(c);
    const a = analyzeTrace(d);
    const r = { vp: vpName, cpu, rep, ...a };
    out.push(r);
    console.log(JSON.stringify({ vp: vpName, cpu, rep, mount: a.introMountMs, maxTask05_30: a.maxTaskOverlapping_nav0_5to3_0s, maxTaskReveal: a.maxTaskOverlapping_reveal, framesInReveal: a.framesInReveal, maxGapReveal: a.maxGapInRevealMs, maxGapIntro: a.maxGapWholeIntroMs, warm: a.warm, firstReal: a.firstReal3DFrame, fadeStartRel: a.fadeStartRelMountS, goneRel: a.overlayRemovedRelMountS, progs: [a.programsAfterFirstRealFrame, a.programsFinal], addedAfterWarm: a.addedAfterWarm, dpr: a.dprTimeline.length, khr: a.khrParallelShaderCompile }));
    await c.close();
  }
  writeFileSync(join(OUT, 'out', `${TAG}-introtrace.json`).replace(/out[\\/]out/, 'out'), JSON.stringify(out, null, 1));
}

// Long-task attribution: CPU profile from navigation, split into busy runs (contiguous non-idle samples), top self
// and inclusive frames per run >= minMs. Profile times are aligned to the page clock via the document request
// (Network.requestWillBeSent timestamp ~ navigation start; same monotonic clock as the profiler, +-10 ms).
async function startattr() {
  const vpName = args.vp ?? 'mobile'; const cpu = Number(args.cpu ?? 1); const minMs = Number(args.minMs ?? 100);
  const c = await launch();
  let navTs = null; c.on((m) => { if (m.method === 'Network.requestWillBeSent' && m.params.type === 'Document' && navTs === null) navTs = m.params.timestamp * 1e6; });
  await c.send('Network.enable');
  await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 200 }); await c.send('Profiler.start');
  await openTrace(c, vpName, cpu);
  await sleep(9000);
  const { profile } = await c.send('Profiler.stop');
  const d = await readTrace(c);
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map(); for (const n of profile.nodes) for (const ch of n.children || []) parent.set(ch, n.id);
  const IDLE = new Set(['(idle)', '(program)', '(garbage collector)', '(root)']);
  let t = profile.startTime; const smp = [];
  profile.samples.forEach((id, i) => { t += profile.timeDeltas[i] || 0; smp.push({ id, t, dt: profile.timeDeltas[i + 1] || 0 }); });
  const runs = []; let cur = null;
  for (const s of smp) {
    const busy = !IDLE.has(byId.get(s.id).callFrame.functionName) || byId.get(s.id).callFrame.functionName === '(garbage collector)';
    if (busy) { if (cur && s.t - cur.end <= 2000) { cur.end = s.t; cur.s.push(s); } else { cur = { start: s.t, end: s.t, s: [s] }; runs.push(cur); } }
  }
  const key = (cf) => `${cf.functionName || '(anon)'} ${cf.url.split('/').pop().split('?')[0]}:${cf.lineNumber + 1}:${cf.columnNumber + 1}`;
  const res = { vp: vpName, cpu, longTasks: d.lt.filter(([s]) => s < 9000), warm: d.warm && { t: d.warm.t, reason: d.warm.reason }, firstReal: d.firstReal, runs: [] };
  for (const r of runs) {
    const dur = (r.end - r.start) / 1000; if (dur < minMs) continue;
    const self = new Map(), incl = new Map();
    for (const s of r.s) {
      const n = byId.get(s.id); self.set(key(n.callFrame), (self.get(key(n.callFrame)) || 0) + s.dt);
      const seen = new Set(); let x = s.id; while (x) { const cf = byId.get(x).callFrame; const k = key(cf); if (!seen.has(k) && cf.functionName) { seen.add(k); incl.set(k, (incl.get(k) || 0) + s.dt); } x = parent.get(x); }
    }
    const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${(v / 1000).toFixed(0)}ms ${k}`);
    res.runs.push({ startMs: navTs ? Math.round((r.start - navTs) / 1000) : null, durMs: Math.round(dur), topSelf: top(self, 12), topInclusive: top(incl, 30) });
  }
  console.log(JSON.stringify(res, null, 1));
  writeFileSync(join(OUT, 'out', `${TAG}-startattr-${vpName}-cpu${cpu}.json`).replace(/out[\\/]out/, 'out'), JSON.stringify(res, null, 1));
  await c.close();
}

// Context loss during warm-up (mobile): lose right before/after the app's compileAsync, restore after --lostMs,
// check the overlay finishes, rendering resumes, then screenshot ch7-mid (same position as the ctxloss mode).
async function ctxwarm() {
  const vpName = 'mobile'; const cpu = Number(args.cpu ?? 1); const lose = args.lose ?? 'post';
  const c = await launch();
  await openTrace(c, vpName, cpu, { lose });
  // wait for the loss, then restore after lostMs
  for (let i = 0; i < 200; i++) { await sleep(50); const l = await evaluate(c, 'window.__trace && __trace.lose').catch(() => null); if (l) break; }
  await sleep(Number(args.lostMs ?? 1500));
  const midLost = await evaluate(c, '({ lost: __perf.renderers[0].getContext().isContextLost(), lostEv: __trace.lostEv, warm: __trace.warm && { t: __trace.warm.t, reason: __trace.warm.reason }, rendersWhileLost: __trace.rendersWhileLost, frame: __perf.info && __perf.info.frame })');
  await evaluate(c, '__lc.restoreContext()');
  await sleep(9000);
  const d = await readTrace(c);
  const a = analyzeTrace(d);
  const f0 = await evaluate(c, '__perf.info.frame'); await sleep(1000); const f1 = await evaluate(c, '__perf.info.frame');
  await scrollToProgress(c, 0.5303); await sleep(3500);
  const dir = join(OUT, `ctxwarm-${lose}-${TAG}`, vpName); mkdirSync(dir, { recursive: true });
  const img = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(dir, 'ch7-mid.png'), Buffer.from(img.data, 'base64'));
  const after = await evaluate(c, '({ lost: __perf.renderers[0].getContext().isContextLost(), renderers: __perf.renderers.length, programs: __perf.info.programs, tex: __perf.info.textures, calls: __perf.info.calls, scrollY: window.scrollY })');
  const res = { lose, cpu, loseAt: d.lose, lostEvent: d.lostEv, restoredAt: d.restoredAt, midLost, warm: a.warm, overlay: { mount: a.introMountMs, fadeStartRelMountS: a.fadeStartRelMountS, removedRelMountS: a.overlayRemovedRelMountS, removedMs: a.overlayRemovedMs }, rendersWhileLost: d.rendersWhileLost, rendersAfterRestore: d.rendersAfterRestore, frameCounterAdvancesPerSecondAfter: f1 - f0, compileCalls: d.compileCalls, after };
  console.log(JSON.stringify(res, null, 1));
  writeFileSync(join(OUT, 'out', `${TAG}-ctxwarm-${lose}.json`).replace(/out[\\/]out/, 'out'), JSON.stringify(res, null, 1));
  await c.close();
}

// ====================================================================================================
// Step 4 (6a) verification, round 2 (harness-only; reads page state, injects faults only in `faults` mode).
// startrun : interleaved before/after production builds, one fresh Chrome per run, raw JSON per run.
// faults   : fault injection on the AFTER build; separate output files, never mixed into perf tables.
// ====================================================================================================
function TRACE2_FN(CFG) {
  const now = () => +performance.now().toFixed(1);
  const X = window.__t2 = { cfg: CFG, raf: [], samples: [], mount: null, gone: null, lenisStopped0: null, lenisStart: null, lt: [], warm: null, compile: null,
    renders: [], firstReal: null, prog18: null, progTL: [], dpr: [], khr: null, khrRenderer: null, input: null, scrollResp: null, ffas: null, envAt: null,
    lose: null, lostEv: null, restoredAt: null, rendersWhileLost: 0, rendersAfterRestore: 0, errors: [] };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) X.lt.push([+e.startTime.toFixed(1), +e.duration.toFixed(1)]); }).observe({ type: 'longtask', buffered: true });
  window.addEventListener('error', (e) => X.errors.push('error: ' + e.message));
  window.addEventListener('unhandledrejection', (e) => X.errors.push('unhandledrejection: ' + String(e.reason)));
  const om = performance.mark.bind(performance);
  performance.mark = function (name, opts) {
    const m = om(name, opts);
    if (name === 'gm:scene-warm' && !X.warm) { const r = window.__perf.renderers[0]; X.warm = { t: now(), reason: opts && opts.detail && opts.detail.reason, programs: r ? (r.info.programs || []).length : null, nRealAtWarm: X.nReal || 0 }; }
    return m;
  };
  window.__THREE_DEVTOOLS__.addEventListener('observe', (ev) => {
    const r = ev.detail; if (!r || !r.isWebGLRenderer) return;
    const gl = r.getContext();
    X.khr = (gl.getSupportedExtensions() || []).includes('KHR_parallel_shader_compile');
    try { X.khrRenderer = r.extensions.has('KHR_parallel_shader_compile'); } catch (e) { X.khrRenderer = 'err'; }
    const oc = r.compileAsync; const F = CFG.fault || 'none';
    if (F === 'undef') r.compileAsync = undefined;
    else r.compileAsync = function (...a) {
      // Step 4b-A: the early PMREM pre-compile passes a Group (not the R3F Scene); record it separately.
      if (a[0] && a[0].isGroup && !a[0].isScene) {
        const p0 = X.pre = { start: now(), progsBefore: (r.info.programs || []).length };
        const pp = oc.apply(this, a); p0.syncEnd = now(); p0.progsAfterSync = (r.info.programs || []).length;
        pp.then(() => { p0.resolved = now(); p0.progsResolved = (r.info.programs || []).length; });
        return pp;
      }
      const c = X.compile = { start: now(), progsBefore: (r.info.programs || []).length, fault: F };
      if (F === 'syncThrow') { c.syncEnd = now(); throw new Error('injected: compileAsync sync throw'); }
      if (F === 'hang') { c.syncEnd = now(); return new Promise(() => {}); }
      if (F === 'reject') { c.syncEnd = now(); return Promise.reject(new Error('injected: compileAsync rejected')); }
      if (CFG.lose === 'pre' && !X.lose) { X.lose = { t: now(), when: 'before compileAsync' }; const lc = gl.getExtension('WEBGL_lose_context'); window.__lc = lc; lc.loseContext(); }
      let p;
      try { p = oc.apply(this, a); } catch (e) { c.syncThrow = String(e); c.syncEnd = now(); throw e; }
      c.syncEnd = now();
      if (CFG.lose === 'post' && !X.lose) { X.lose = { t: now(), when: 'after compileAsync sync part' }; const lc = gl.getExtension('WEBGL_lose_context'); window.__lc = lc; lc.loseContext(); }
      if (F === 'slow3' || F === 'slow9') { const ms = F === 'slow3' ? 3000 : 9000; p = p.then((v) => new Promise((res) => setTimeout(() => res(v), ms))); }
      p.then(() => { c.resolved = now(); }, () => { c.rejected = now(); });
      return p;
    };
    r.domElement.addEventListener('webglcontextlost', () => { X.lostEv = now(); });
    r.domElement.addEventListener('webglcontextrestored', () => { X.restoredAt = now(); });
    const orender = r.render;
    r.render = function (scene, cam) {
      if (gl.isContextLost()) X.rendersWhileLost++; else if (X.restoredAt) X.rendersAfterRestore++;
      const t0 = performance.now();
      const real = !!(scene && scene.environment);
      const ret = orender.call(this, scene, cam);
      if (real) {
        X.nReal = (X.nReal || 0) + 1; X.lastReal = +t0.toFixed(1);
        const dur = performance.now() - t0;
        if (!X.firstReal) X.firstReal = { t: +t0.toFixed(1), dur: +dur.toFixed(1), programsBefore: null, frame: r.info.render.frame };
        if (X.renders.length < 3000) X.renders.push([+t0.toFixed(1), +dur.toFixed(1)]);
        if (X.scrollResp !== null && X.ffas === null) X.ffas = +t0.toFixed(1);
      }
      return ret;
    };
  });
  let lastDpr = '', lastP = -1;
  const tick = () => {
    requestAnimationFrame(tick);
    const t = performance.now();
    X.nRaf = (X.nRaf || 0) + 1;
    if (t < 16000) X.raf.push(+t.toFixed(1));
    const ov = document.getElementById('cinematic-intro');
    if (ov) { const ti = ov.firstElementChild; X.samples.push([+t.toFixed(1), +(+getComputedStyle(ti).opacity).toFixed(3), +(+getComputedStyle(ov).opacity).toFixed(3)]); }
    const P = window.__perf; const r = P && P.renderers[0];
    if (r) {
      const s = r.getPixelRatio() + ' ' + r.domElement.width + 'x' + r.domElement.height + ' aa=' + (r.getContextAttributes() && r.getContextAttributes().antialias);
      if (s !== lastDpr) { lastDpr = s; X.dpr.push([Math.round(t), s]); }
      const n = (r.info.programs || []).length; if (n !== lastP) { lastP = n; X.progTL.push([+t.toFixed(1), n]); }
      if (n >= 18 && X.prog18 === null) X.prog18 = +t.toFixed(1);
      if (X.envAt === null && P.scenes.some((sc) => sc.environment)) X.envAt = +t.toFixed(1);
    }
  };
  requestAnimationFrame(tick);
  new MutationObserver(() => {
    const ov = document.getElementById('cinematic-intro'); const ti = ov && ov.firstElementChild;
    if (!X.mount && ti && /translate/.test(ti.style.transform)) X.mount = now();
    if (X.mount && !ov && X.gone === null) X.gone = now();
    const stopped = document.documentElement.classList.contains('lenis-stopped');
    if (stopped && X.lenisStopped0 === null) X.lenisStopped0 = now();
    if (!stopped && X.lenisStopped0 !== null && X.lenisStart === null) X.lenisStart = now();
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style', 'class'], childList: true });
  const inp = () => { if (X.input === null) X.input = now(); };
  window.addEventListener('wheel', inp, { capture: true, passive: true });
  window.addEventListener('touchstart', inp, { capture: true, passive: true });
  window.addEventListener('scroll', () => { if (X.input !== null && X.scrollResp === null && window.scrollY > 0) X.scrollResp = now(); }, true);
  X.final = () => { const r = window.__perf.renderers[0]; return r ? (r.info.programs || []).map((p) => p.name) : null; };
}
const TRACE2 = (cfg) => '(' + TRACE2_FN.toString() + ')(' + JSON.stringify(cfg) + ');';
const NOKHR_INIT = `(() => { for (const C of [WebGLRenderingContext, WebGL2RenderingContext]) { const ge = C.prototype.getExtension, gs = C.prototype.getSupportedExtensions;
  C.prototype.getExtension = function (n) { return n === 'KHR_parallel_shader_compile' ? null : ge.call(this, n); };
  C.prototype.getSupportedExtensions = function () { const l = gs.call(this); return l && l.filter((x) => x !== 'KHR_parallel_shader_compile'); }; } })();`;

async function openT2(c, url, vpName, cpu, cfg, extraInit = '', block = null, hang = null) {
  await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Network.enable'); await c.send('Log.enable');
  const vp = VIEWPORTS[vpName];
  await c.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.deviceScaleFactor, mobile: vp.mobile, ...(vp.orient ? { screenOrientation: vp.orient } : {}) });
  if (vp.mobile) { await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await c.send('Emulation.setUserAgentOverride', { userAgent: vp.ua, platform: 'Linux armv8l' }); }
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: extraInit + INIT({}) + TRACE2(cfg) });
  if (block) await c.send('Network.setBlockedURLs', { urls: block });
  // hang: requests matching these patterns are paused by the Fetch domain and never continued (fetch stays pending forever)
  if (hang) await c.send('Fetch.enable', { patterns: hang.map((urlPattern) => ({ urlPattern })) });
  await c.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await c.send('Page.navigate', { url });
}
const collectConsole = (c) => {
  const msgs = [];
  c.on((m) => {
    if (m.method === 'Runtime.consoleAPICalled' && ['warning', 'error', 'assert'].includes(m.params.type)) msgs.push({ kind: 'console.' + m.params.type, text: m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' ').slice(0, 300) });
    else if (m.method === 'Runtime.exceptionThrown') msgs.push({ kind: 'exception', text: (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300) });
    else if (m.method === 'Log.entryAdded' && ['warning', 'error'].includes(m.params.entry.level)) msgs.push({ kind: 'log.' + m.params.entry.level, text: (m.params.entry.text + ' ' + (m.params.entry.url ?? '')).slice(0, 300) });
    else if (m.method === 'Network.loadingFailed') msgs.push({ kind: 'network.failed', text: (m.params.errorText + ' blocked=' + m.params.blockedReason).slice(0, 200) });
  });
  return msgs;
};
const readT2 = (c) => evaluate(c, `(() => { const X = window.__t2; const o = { ...X, final: undefined, finalPrograms: X.final(), marks: performance.getEntriesByName('gm:scene-warm').map((e) => ({ t: +e.startTime.toFixed(1), reason: e.detail && e.detail.reason })),
  res: performance.getEntriesByType('resource').filter((r) => /glb|hdr|ExperienceRoot|benchmarks|detect-gpu/.test(r.name)).map((r) => [r.name.split('/').pop().slice(0, 50), Math.round(r.startTime), Math.round(r.responseEnd)]),
  nowT: performance.now(), scrollY: window.scrollY }; return o; })()`);

// Wheel input (Lenis smooth wheel). Synthesized touch swipes do not scroll in this emulation right after the intro on
// EITHER build (checked with gesturedbg on before and after), so the interaction test uses wheel events on all viewports.
async function wheelScroll(c, vpName) { const vp = VIEWPORTS[vpName]; for (let k = 0; k < 5; k++) { await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(vp.width / 2), y: Math.round(vp.height / 2), deltaX: 0, deltaY: 120 }); await sleep(30); } }
async function startrunOnce(url, vpName, cpu) {
  const c = await launch(); const logs = collectConsole(c);
  await openT2(c, url, vpName, cpu, {});
  for (let i = 0; i < 600; i++) { await sleep(100); if ((await evaluate(c, 'window.__t2 ? window.__t2.gone : null').catch(() => null)) !== null) break; }
  await sleep(300);
  const pre = await evaluate(c, 'window.scrollY');
  await wheelScroll(c, vpName);
  await sleep(1800);
  while ((await evaluate(c, 'performance.now()')) < 7000) await sleep(100);
  const d = await readT2(c);
  d.scrollYBeforeInput = pre; d.console = logs;
  await c.close();
  return d;
}

async function startrun() {
  const urlB = args.urlB ?? 'http://127.0.0.1:4398/', urlA = args.urlA ?? 'http://127.0.0.1:4399/';
  const reps = Number(args.reps ?? 3); const start = Number(args.startRep ?? 1);
  mkdirSync(OUT, { recursive: true });
  for (const vpName of (args.vps ?? 'mobile,desktop').split(',')) for (const cpu of (args.cpu ?? '1,4').split(',').map(Number)) for (let rep = start; rep < start + reps; rep++) for (const [ver, url] of [['before', urlB], ['after', urlA]]) {
    const d = await startrunOnce(url, vpName, cpu);
    const file = join(OUT, `${ver}-${TAG}-run${rep}-${vpName}-cpu${cpu}.json`);
    writeFileSync(file, JSON.stringify({ ver, rep, vp: vpName, cpu, url, ...d }));
    console.log(`${ver} run${rep} ${vpName} cpu${cpu}: mount=${d.mount} gone=${d.gone} firstReal=${d.firstReal && d.firstReal.t}(${d.firstReal && d.firstReal.dur}ms) warm=${d.warm && d.warm.t} lt=${JSON.stringify(d.lt.filter(([s, du]) => du > 120))} scrollResp=${d.scrollResp}`);
  }
}

const FAULT_CASES = [
  ['control-none', { fault: 'none' }],
  ['a-compileAsync-sync-throw', { fault: 'syncThrow' }],
  ['b-compileAsync-rejected', { fault: 'reject' }],
  ['c-compileAsync-hang', { fault: 'hang' }],
  ['d-compileAsync-undefined', { fault: 'undef' }],
  ['e-no-KHR_parallel_shader_compile', { fault: 'noKHR', init: NOKHR_INIT }],
  ['f1-ctx-lost-before-compile-restored-1.5s', { lose: 'pre', restoreMs: 1500 }],
  ['f2-ctx-lost-after-compile-start-restored-1.5s', { lose: 'post', restoreMs: 1500 }],
  ['f3-ctx-lost-before-compile-never-restored', { lose: 'pre', restoreMs: null }],
  ['f4-ctx-lost-after-compile-start-never-restored', { lose: 'post', restoreMs: null }],
  ['g1-slow-warm-3s', { fault: 'slow3' }],
  ['g2-slow-warm-9s', { fault: 'slow9' }],
  ['g3-HDR-fetch-fails', { block: ['*empty_warehouse*'] }],
  ['g4-HDR-request-hangs-suspense-never-resolves', { hang: ['*empty_warehouse*'] }],
];
async function faults() {
  const url = args.url ?? 'http://127.0.0.1:4399/'; const vpName = args.vp ?? 'mobile'; const cpu = Number(args.cpu ?? 1);
  const only = args.only ? args.only.split(',') : null;
  const dir = join(OUT, `faults-${TAG}`); mkdirSync(dir, { recursive: true });
  const results = [];
  const ch7 = SHOTS.find((s) => s.name === 'ch7-mid').p;
  for (const [name, f] of FAULT_CASES) {
    if (only && !only.some((o) => name.startsWith(o))) continue;
    const c = await launch(); const logs = collectConsole(c);
    await openT2(c, url, vpName, cpu, { fault: f.fault ?? 'none', lose: f.lose ?? null }, f.init ?? '', f.block ?? null, f.hang ?? null);
    let restoreAt = null;
    if (f.lose) {
      for (let i = 0; i < 200; i++) { await sleep(50); if (await evaluate(c, 'window.__t2 && window.__t2.lose').catch(() => null)) break; }
      if (f.restoreMs != null) { await sleep(f.restoreMs); await evaluate(c, '__lc.restoreContext()'); restoreAt = await evaluate(c, 'performance.now()'); }
    }
    let goneAt = null;
    for (let i = 0; i < 300; i++) { await sleep(100); goneAt = await evaluate(c, 'window.__t2.gone').catch(() => null); if (goneAt !== null) break; }
    const overlayStuck = goneAt === null;
    const nowAtGone = await evaluate(c, 'performance.now()');
    await sleep(500);
    const y0 = await evaluate(c, 'window.scrollY');
    await wheelScroll(c, vpName); await sleep(1800);
    const y1 = await evaluate(c, 'window.scrollY');
    // let every pending timer (slow warm-ups: up to 9 s) fire before judging, then check the render loop
    while ((await evaluate(c, 'performance.now()')) < 13000) await sleep(100);
    const lostNow = await evaluate(c, '__perf.renderers[0] ? __perf.renderers[0].getContext().isContextLost() : null');
    // 3D-resumed probe (page counters, not r.info.render.frame): real scene renders (scene.environment set) and rAF ticks over a 1 s window
    const n0 = await evaluate(c, '({ real: window.__t2.nReal || 0, raf: window.__t2.nRaf || 0, t: performance.now() })'); await sleep(1000);
    const n1 = await evaluate(c, '({ real: window.__t2.nReal || 0, raf: window.__t2.nRaf || 0, t: performance.now(), lastReal: window.__t2.lastReal })');
    const f0 = 0, f1 = n1.real - n0.real; const rafPerSec = n1.raf - n0.raf;
    let ch7Err = null; try { await scrollToProgress(c, ch7); } catch (e) { ch7Err = String(e.message).slice(0, 120); } await sleep(3500);
    const shotDir = join(dir, name); mkdirSync(shotDir, { recursive: true });
    const img = await c.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(shotDir, 'ch7-mid.png'), Buffer.from(img.data, 'base64'));
    const d = await readT2(c);
    const reconstruct = d.renders.filter(([t]) => d.warm && t >= d.warm.t).length;
    // stuck/blank indicators (harness-only): longest rAF gap in the first 16 s (excluding the first 0.3 s) and sampled overlay opacity at mount+7.5 s
    let maxRafGap = 0, gapAt = null; for (let i = 1; i < d.raf.length; i++) { const g = d.raf[i] - d.raf[i - 1]; if (d.raf[i] > 300 && g > maxRafGap) { maxRafGap = g; gapAt = d.raf[i - 1]; } }
    const ovAt75 = d.mount ? d.samples.filter(([t]) => t >= d.mount + 7500)[0] ?? null : null;
    const r = { case: name, vp: vpName, cpu, injected: { ...f, init: f.init ? 'noKHR' : undefined }, overlayStuck, mount: d.mount, overlayRemovedMs: d.gone, overlayRemovedRelMountS: d.gone && d.mount ? +((d.gone - d.mount) / 1000).toFixed(2) : null,
      lenisStart: d.lenisStart, warm: d.warm, marks: d.marks, compile: d.compile, khrSupportedByCtx: d.khr, khrRenderer: d.khrRenderer,
      scroll: { before: y0, afterGesture: y1, unlocked: y1 > y0 }, sceneRendersPerSecAtEnd: f1 - f0, rafPerSecAtEnd: rafPerSec, lastSceneRenderAtMs: n1.lastReal ?? null, sceneRendersBeforeWarm: d.warm ? d.warm.nRealAtWarm : null, sceneRendersTotal: d.nReal ?? 0, ctxLostAtEnd: lostNow,
      lose: d.lose, lostEvent: d.lostEv, restoredAt: d.restoredAt, harnessRestoreAt: restoreAt, rendersWhileLost: d.rendersWhileLost, rendersAfterRestore: d.rendersAfterRestore,
      maxRafGapMs: +maxRafGap.toFixed(0), maxRafGapAtMs: gapAt, overlayStillPresentAtMountPlus7_5s: ovAt75, sceneRendersAfterWarm: (d.nReal ?? 0) - (d.warm ? d.warm.nRealAtWarm : 0), firstReal: d.firstReal, programsFinal: d.finalPrograms && d.finalPrograms.length, errorsInPage: d.errors, ch7ScrollError: ch7Err, longTasksOver100ms: d.lt.filter(([s, du]) => du > 100), scrollYAtEnd: d.scrollY, canvasPresent: await evaluate(c, '!!document.querySelector("canvas")'), console: logs, shot: `faults-${TAG}/${name}/ch7-mid.png` };
    results.push(r); writeFileSync(join(OUT, `${TAG}-faults-partial.json`), JSON.stringify(results, null, 1));
    console.log(JSON.stringify({ case: name, stuck: overlayStuck, goneRelMount: r.overlayRemovedRelMountS, warm: d.warm && [d.warm.t, d.warm.reason], scrollOK: r.scroll.unlocked, rendersPerSec: r.sceneRendersPerSecAtEnd, rafPerSec: r.rafPerSecAtEnd, rendersAfterWarm: r.sceneRendersAfterWarm, maxRafGap: r.maxRafGapMs, ov75: !!r.overlayStillPresentAtMountPlus7_5s, msgs: logs.length }));
    await c.close();
  }
  writeFileSync(join(OUT, `${TAG}-faults${only ? '-' + only.join('+') : ''}.json`), JSON.stringify(results, null, 1));
}

async function gesturedbg() {
  const vpName = args.vp ?? 'mobile';
  const c = await launch();
  await openT2(c, args.url ?? 'http://127.0.0.1:4399/', vpName, 1, {});
  for (let i = 0; i < 300; i++) { await sleep(100); if ((await evaluate(c, '__t2.gone').catch(() => null)) !== null) break; }
  const log = [];
  for (const [label, fn] of [
    ['gesture 500@1500', () => gesture(c, vpName, 500, 1500)],
    ['gesture 800@800', () => gesture(c, vpName, 800, 800)],
    ['wheel x5', async () => { for (let k = 0; k < 5; k++) { await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 200, y: 400, deltaX: 0, deltaY: 120 }); await sleep(30); } }],
  ]) {
    const y0 = await evaluate(c, 'window.scrollY'); await fn(); await sleep(1200);
    log.push({ label, y0, y1: await evaluate(c, 'window.scrollY'), lenisClass: await evaluate(c, 'document.documentElement.className'), overflow: await evaluate(c, 'getComputedStyle(document.documentElement).overflow + "/" + getComputedStyle(document.body).overflow'), h: await evaluate(c, 'document.documentElement.scrollHeight') });
  }
  console.log(JSON.stringify(log, null, 1));
  await c.close();
}

// Step 4b-A: read back the PMREM (cubeUV) texture of the scene environment and hash it (FNV-1a over the float bits).
async function envdump() {
  const url = args.url ?? 'http://127.0.0.1:4399/'; const vpName = args.vp ?? 'mobile'; const cpu = Number(args.cpu ?? 1);
  const c = await launch(); const logs = collectConsole(c);
  await openT2(c, url, vpName, cpu, {});
  for (let i = 0; i < 300; i++) { await sleep(100); if ((await evaluate(c, 'window.__t2 ? window.__t2.gone : null').catch(() => null)) !== null) break; }
  await sleep(1500);
  const res = await evaluate(c, `(() => {
    const P = window.__perf, r = P.renderers[0], gl = r.getContext(); const sc = P.scenes.find((s) => s.environment); let tex = null, mat = null;
    sc.traverse((o) => { if (!tex && o.isMesh && o.material && !Array.isArray(o.material) && o.material.isMeshStandardMaterial) { const e = r.properties.get(o.material).envMap; if (e) { tex = e; mat = o.material; } } });
    if (!tex) return { err: 'no env texture' };
    const w = tex.image.width, h = tex.image.height; const wt = r.properties.get(tex).__webglTexture;
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, wt, 0);
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER); const buf = new Float32Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
    const u = new Uint32Array(buf.buffer); let hsh = 0x811c9dc5; let sum = 0, nz = 0;
    for (let i = 0; i < u.length; i++) { hsh ^= u[i]; hsh = Math.imul(hsh, 0x01000193) >>> 0; sum += buf[i]; if (buf[i] !== 0) nz++; }
    return { w, h, fbStatus: st, glErr: gl.getError(), hash: hsh.toString(16), sum, nonZero: nz, len: buf.length, programs: (r.info.programs || []).length, progNames: (r.info.programs || []).map((p) => p.name + '#' + p.cacheKey.length), pre: window.__t2.pre || null, compile: window.__t2.compile || null };
  })()`);
  console.log(JSON.stringify({ url, vpName, cpu, ...res, console: logs.slice(0, 5) }));
  await c.close();
}
const modes = { envdump, gesturedbg, probe, c1probe, screens, perf, exp, cpuprofile, startup, startprofile, ctxloss, intro, shadowaudit, c6probe, sigprofile, introtrace, startattr, ctxwarm, startrun, faults };
// Phase 2 (4c): helpers exported for scenarios-4c.mjs; main only runs when argv[2] is a known mode.
export { launch, evaluate, sleep, openT2, collectConsole, readT2, wheelScroll, scrollToProgress, VIEWPORTS, SHOTS, RANGES };
if (modes[MODE]) { await modes[MODE](); process.exit(0); }

