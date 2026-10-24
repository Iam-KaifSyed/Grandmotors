// Static server for phone testing of an isolated build. Node built-ins only.
// Usage: node serve-lan.mjs <root> <port> [--bind <address>]
// Default bind is 127.0.0.1 (use USB port forwarding). Non-loopback needs --bind.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const argv = process.argv.slice(2);
const bi = argv.indexOf('--bind');
let bind = '127.0.0.1';
if (bi !== -1) { bind = argv[bi + 1]; argv.splice(bi, 2); }
const [rootArg, portArg] = argv;
if (!rootArg || !portArg || !bind) { console.error('usage: node serve-lan.mjs <root> <port> [--bind <address>]'); process.exit(1); }
const root = path.resolve(rootArg);
const port = Number(portArg);
if (!fs.existsSync(root) || !Number.isInteger(port)) { console.error('bad root or port'); process.exit(1); }
const loopback = bind === '127.0.0.1' || bind === '::1' || bind === 'localhost';
if (!loopback) {
  console.warn(`WARNING: binding to ${bind}. The site is now reachable from the network (no auth, plain HTTP). Use only on a trusted network.`);
}
const startedAtIso = new Date().toISOString();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.hdr': 'application/octet-stream', '.wasm': 'application/wasm',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml', '.webmanifest': 'application/manifest+json', '.ktx2': 'image/ktx2', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.bin': 'application/octet-stream', '.map': 'application/json',
};
const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.html', '.json', '.svg']);
const IMMUTABLE = ['/_astro/', '/models/', '/hdri/', '/textures/', '/decoders/', '/sequences/'];
const zcache = new Map(); // key: file|mtime|size|enc -> Buffer

function cacheControl(urlPath, ext) {
  if (ext === '.html' || urlPath === '/build-id.json') return 'no-store';
  if (IMMUTABLE.some((p) => urlPath.startsWith(p))) return 'public, max-age=31536000, immutable';
  return 'public, max-age=0, must-revalidate';
}
function readBuildId() {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'build-id.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}
function resolveFile(urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath); } catch { return { status: 400 }; }
  if (p.includes('\0')) return { status: 400 };
  const abs = path.resolve(root, '.' + path.posix.normalize('/' + p.replace(/\\/g, '/')));
  if (abs !== root && !abs.startsWith(root + path.sep)) return { status: 403 };
  const rel = path.relative(root, abs);
  if (rel.split(path.sep).includes('..')) return { status: 403 };
  let st;
  try { st = fs.statSync(abs); } catch { return { status: 404 }; }
  if (st.isDirectory()) {
    const idx = path.join(abs, 'index.html');
    try { st = fs.statSync(idx); return { file: idx, st }; } catch { return { status: 404 }; }
  }
  return { file: abs, st };
}

const server = http.createServer((req, res) => {
  const t0 = process.hrtime.bigint();
  let bytes = 0;
  const done = () => {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    console.log(`${req.method} ${req.url} ${res.statusCode} ${bytes}B ${ms.toFixed(1)}ms`);
  };
  res.on('finish', done);
  const send = (status, headers, body) => {
    const buf = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(body);
    res.writeHead(status, { ...headers, ...(buf ? { 'Content-Length': buf.length } : {}) });
    if (req.method === 'HEAD' || !buf) { res.end(); return; }
    bytes = buf.length; res.end(buf);
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain' }, 'Method Not Allowed');

  const urlPath = (req.url || '/').split('?')[0].split('#')[0];
  if (urlPath === '/__whoami') {
    return send(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      JSON.stringify({ startedAtIso, root, port, bind, buildId: readBuildId() }));
  }
  const r = resolveFile(urlPath);
  if (!r.file) return send(r.status, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }, r.status === 404 ? 'Not Found' : r.status === 403 ? 'Forbidden' : 'Bad Request');

  const ext = path.extname(r.file).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const base = {
    'Content-Type': type, 'Cache-Control': cacheControl(urlPath, ext), 'Last-Modified': r.st.mtime.toUTCString(),
    'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
  };
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    const size = r.st.size;
    let start, end;
    if (m && (m[1] || m[2])) {
      if (m[1] === '') { const n = Number(m[2]); start = Math.max(0, size - n); end = size - 1; }
      else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
    }
    if (start === undefined || start > end || start >= size) return send(416, { ...base, 'Content-Range': `bytes */${size}` }, null);
    base['Content-Range'] = `bytes ${start}-${end}/${size}`;
    base['Content-Length'] = end - start + 1;
    res.writeHead(206, base);
    if (req.method === 'HEAD') return res.end();
    bytes = end - start + 1;
    return fs.createReadStream(r.file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }

  const ae = String(req.headers['accept-encoding'] || '');
  const enc = COMPRESSIBLE.has(ext) ? (/\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : null) : null;
  if (COMPRESSIBLE.has(ext)) base['Vary'] = 'Accept-Encoding';
  if (enc) {
    const key = `${r.file}|${r.st.mtimeMs}|${r.st.size}|${enc}`;
    let buf = zcache.get(key);
    if (!buf) {
      const raw = fs.readFileSync(r.file);
      buf = enc === 'br'
        ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
        : zlib.gzipSync(raw, { level: 6 });
      zcache.set(key, buf);
    }
    return send(200, { ...base, 'Content-Encoding': enc }, buf);
  }
  base['Content-Length'] = r.st.size;
  res.writeHead(200, base);
  if (req.method === 'HEAD') return res.end();
  bytes = r.st.size;
  fs.createReadStream(r.file).on('error', () => res.destroy()).pipe(res);
});

server.listen(port, bind, () => {
  console.log(`serving ${root} on http://${bind}:${port}/ (started ${startedAtIso})`);
});
