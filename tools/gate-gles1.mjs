// gate-gles1.mjs — OpenGL ES 1.1 on PRISM (src/env/gles.js over gl.js) draws what Mesa's OpenGL ES 1.1 draws.
//
// tests/gles1/scenes.c is MIRAGE's (its tools/android/gles1), as is: 28 small pictures, each about one thing a phone's
// game does -- fixed-point arrays and matrices, the 16-bit and paletted and ETC1 textures, glDrawTex, point sizes and
// sprites, OES framebuffers, mirrored repeat, the blend equations, the errors a wrong name sets -- and what each says
// in `said` (state it reads back). Mesa draws them in the oracle container (tests/gles1/oracle.c, EGL with no window,
// a fresh context a scene); PRISM draws each in a GLUT window of the same size (tests/gles1/main.c). A scene passes
// when its words are Mesa's and at most EDGE of its pixels differ by more than NEAR: two rasterisers do not cut an
// edge or round a point size alike (MIRAGE's own thresholds, tools/test-gles1.mjs).
//
// CONTROLS, red: GL_FIXED arrays read as floats (fixed), GL_POLYGON accepted as ES never does (errors), and the
// paletted texture's palette read one entry late (paletted).
//
//   node tools/gate-gles1.mjs [scene ...]
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { up, sh } from './oracle.mjs';
import { refCached } from './ref-cache.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), DIR = join(ROOT, 'tests/gles1'), W = 96, EDGE = 0.012, NEAR = 10;
const scenesC = readFileSync(join(DIR, 'scenes.c'), 'utf8'), oracleC = readFileSync(join(DIR, 'oracle.c'), 'utf8');
const NAMES = /names\[\] = "([^"]*)"/.exec(scenesC)[1].split(' ');
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));

up();
const mesa = await refCached(['gate-gles1', scenesC, oracleC], () => {
  const work = join(ROOT, '.oracle/gles1');
  mkdirSync(work, { recursive: true });
  copyFileSync(join(DIR, 'scenes.c'), join(work, 'scenes.c')); copyFileSync(join(DIR, 'oracle.c'), join(work, 'oracle.c'));
  const r = sh('cd /work/gles1 && gcc -O1 -rdynamic -o oracle oracle.c scenes.c -lEGL -lGLESv1_CM && EGL_PLATFORM=surfaceless LIBGL_ALWAYS_SOFTWARE=1 ./oracle > mesa.bin');
  if (r.code !== 0) return { error: r.stderr || r.stdout };
  const b = readFileSync(join(work, 'mesa.bin')), out = [];
  for (let i = 0; i < b.length;) { const j = b.indexOf(0, i); out.push({ said: b.toString('latin1', i, j), rgb: new Uint8Array(b.subarray(j + 1, j + 1 + W * W * 3)) }); i = j + 1 + W * W * 3; }
  return { scenes: out };
});
if (mesa.error) { console.log(` BAD  Mesa draws the scenes: ${mesa.error}`); process.exit(1); }

const target = { name: 'gles1', dir: 'tests/gles1', units: { list: ['scenes.c', 'main.c'] }, compile: { memory: 16 }, env: ['stdio', 'gl', 'glut', 'gles1'] };
/** Scene `i` on PRISM: { said, rgb (bottom row first) } or { error }; `mutate(M)` breaks something first, for a control. */
function draw(i, mutate = null) {
  let pic = null;
  const { program: p } = buildTarget(target, { root: ROOT, envExtra: { glut: { frames: [0], onFrame: (_n, rgba) => { pic = rgba; } } } });
  mutate?.(p.M);
  let out;
  try { out = p.run(['gles1', String(i)]); } catch (e) { return { error: e.message.split('\n')[0] }; }
  if (!pic) return { error: 'no frame' };
  const rgb = new Uint8Array(W * W * 3);                                  // onFrame's rows are top first, Mesa's bottom first
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) rgb[(y * W + x) * 3 + c] = pic[((W - 1 - y) * W + x) * 4 + c];
  return { said: out.stdout.replace(/\n$/, ''), rgb };
}
/** What differs from Mesa in scene `name`, or ''. */
function wrongIn(name, mutate) {
  const i = NAMES.indexOf(name), g = draw(i, mutate), w = mesa.scenes[i];
  if (g.error) return g.error;
  let over = 0;
  for (let k = 0; k < W * W; k++) if (Math.max(...[0, 1, 2].map((c) => Math.abs(g.rgb[3 * k + c] - w.rgb[3 * k + c]))) > NEAR) over++;
  const bad = [];
  if (g.said !== w.said) bad.push(`said "${g.said}", Mesa "${w.said}"`);
  if (over / (W * W) > EDGE) bad.push(`${over} pixels differ`);
  return bad.join('; ') || (wrongIn.ok = `${over} pixels off, ${w.said.split(' ').length} words`, '');
}

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(44)} ${detail}`); };
for (const name of NAMES) {
  if (only.length && !only.includes(name)) continue;
  const w = wrongIn(name);
  report(!w, name, w || wrongIn.ok);
}
if (!only.length) {
  report(!!wrongIn('fixed', (M) => { const f = M.rt.glVertexPointer; M.rt.glVertexPointer = (size, type, stride, p) => f(size, type === 0x140c ? 0x1406 : type, stride, p); }), 'control: GL_FIXED arrays read as floats', '');
  report(!!wrongIn('errors', (M) => { M.gl.setError = () => {}; }), 'control: GL_POLYGON accepted as ES never does', '');
  report(!!wrongIn('paletted', (M) => { const f = M.rt.glCompressedTexImage2D; M.rt.glCompressedTexImage2D = (t, l, fmt, w, h, b, size, p) => f(t, l, fmt, w, h, b, size, p + 3); }), 'control: the palette read one entry late', '');
}
console.log(bad ? `\ngate-gles1: ${bad} BAD` : `\ngate-gles1: OpenGL ES 1.1 on PRISM draws and says what Mesa's does, ${only.length || NAMES.length} scenes.`);
process.exit(bad ? 1 : 0);
