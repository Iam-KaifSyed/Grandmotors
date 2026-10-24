// Read-only GLB inspector: prints node/mesh/primitive/material/texture stats.
import { readFileSync } from 'node:fs';

function parse(path) {
  const buf = readFileSync(path);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binStart = 20 + jsonLen + 8;
  return { json, buf, binStart };
}

function imgDims(bytes) {
  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return { fmt: 'png', w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) };
  // JPEG: scan SOF markers
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const m = bytes[i + 1];
      const len = bytes.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { fmt: 'jpg', h: bytes.readUInt16BE(i + 5), w: bytes.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  if (bytes.subarray(0, 4).toString() === 'RIFF') return { fmt: 'webp', w: 0, h: 0 };
  return { fmt: 'unknown', w: 0, h: 0 };
}

for (const path of process.argv.slice(2)) {
  const { json, buf, binStart } = parse(path);
  const prims = (json.meshes ?? []).reduce((n, m) => n + m.primitives.length, 0);
  let tris = 0;
  for (const m of json.meshes ?? []) for (const p of m.primitives) {
    const acc = p.indices != null ? json.accessors[p.indices] : json.accessors[p.attributes.POSITION];
    tris += Math.floor(acc.count / 3);
  }
  const blend = (json.materials ?? []).filter((m) => m.alphaMode === 'BLEND').length;
  const dbl = (json.materials ?? []).filter((m) => m.doubleSided).length;
  console.log(`\n== ${path}`);
  console.log({
    extensionsUsed: json.extensionsUsed, nodes: json.nodes?.length, meshes: json.meshes?.length,
    primitives: prims, approxTriangles: tris, materials: json.materials?.length,
    blendMaterials: blend, doubleSidedMaterials: dbl, textures: json.textures?.length, images: json.images?.length,
  });
  // primitives per material (draw-call estimate for transparent vs opaque)
  const perMat = {};
  for (const m of json.meshes ?? []) for (const p of m.primitives) {
    const mat = json.materials?.[p.material];
    const k = `${mat?.name ?? 'none'} [${mat?.alphaMode ?? 'OPAQUE'}${mat?.doubleSided ? ',DS' : ''}]`;
    perMat[k] = (perMat[k] ?? 0) + 1;
  }
  console.log('primitives per material:', perMat);
  let gpuBytes = 0;
  for (const [i, img] of (json.images ?? []).entries()) {
    const bv = json.bufferViews[img.bufferView];
    const bytes = buf.subarray(binStart + (bv.byteOffset ?? 0), binStart + (bv.byteOffset ?? 0) + bv.byteLength);
    const d = imgDims(bytes);
    const mip = d.w * d.h * 4 * 1.333;
    gpuBytes += mip;
    console.log(`  img${i} ${img.name ?? ''} ${img.mimeType} ${d.w}x${d.h} file=${(bv.byteLength / 1024).toFixed(0)}KB gpu~${(mip / 1048576).toFixed(1)}MB`);
  }
  console.log(`  est. GPU texture memory (RGBA8 + mips, uncompressed): ${(gpuBytes / 1048576).toFixed(1)} MB`);
  const maxDepth = (() => {
    const depth = (n, d) => Math.max(d, ...(json.nodes[n].children ?? []).map((c) => depth(c, d + 1)));
    return Math.max(...(json.scenes[0].nodes.map((n) => depth(n, 1))));
  })();
  console.log('  scene graph max depth:', maxDepth);
}
