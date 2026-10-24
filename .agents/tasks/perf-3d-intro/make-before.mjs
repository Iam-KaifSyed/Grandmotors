// Harness-only: turn a temp copy of the repo (gm-before) into "Steps 1-3 only" by removing Step 4,
// then print a file-level diff of real tree vs gm-before (must be Step 4 only).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';

const REAL = 'c:\\Users\\Syedk\\omni\\Grandmotors';
const B = process.argv[2];
const rm = ['src/components/3d/SceneWarmup.tsx', 'src/components/3d/shaderWarmup.ts', 'src/components/3d/shaderWarmup.test.ts',
  'src/lib/sceneReady.ts', 'src/lib/sceneReady.test.ts', 'src/lib/introGate.ts', 'src/lib/introGate.test.ts'];
for (const f of rm) rmSync(join(B, f), { force: true });
writeFileSync(join(B, 'src/components/CinematicIntro.tsx'), execFileSync('git', ['show', 'd7e2df2:src/components/CinematicIntro.tsx'], { cwd: REAL, maxBuffer: 1 << 26 }));
const p = join(B, 'src/components/ExperienceRoot.tsx');
let c = readFileSync(p, 'utf8');
const n0 = c.length;
c = c.replace(/import \{ SceneWarmup \} from '\.\/3d\/SceneWarmup';\r?\n/, '')
  .replace(/[ \t]*\{\/\* After the scene content: holds rendering and precompiles every scene program\. \*\/\}\r?\n[ \t]*<SceneWarmup \/>\r?\n/, '');
writeFileSync(p, c);
console.log('ExperienceRoot bytes removed:', n0 - c.length, 'SceneWarmup refs left:', (c.match(/SceneWarmup/g) || []).length);

const walk = (d, out = []) => { for (const e of readdirSync(d)) { const f = join(d, e); statSync(f).isDirectory() ? walk(f, out) : out.push(f); } return out; };
const h = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const A = new Map(walk(join(REAL, 'src')).map((f) => [relative(REAL, f), f]));
const Bm = new Map(walk(join(B, 'src')).map((f) => [relative(B, f), f]));
const onlyReal = [...A.keys()].filter((k) => !Bm.has(k)); const onlyB = [...Bm.keys()].filter((k) => !A.has(k));
const differ = [...A.keys()].filter((k) => Bm.has(k) && h(A.get(k)) !== h(Bm.get(k)));
console.log(JSON.stringify({ onlyInRealTree: onlyReal, onlyInBefore: onlyB, contentDiffers: differ }, null, 1));
