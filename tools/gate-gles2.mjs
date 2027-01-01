// gate-gles2.mjs — OpenGL ES 2.0 on PRISM (src/env/gles.js's gles2 over gl.js) answers what an ES 2.0 program asks
// before it draws, and reads back of what it set, as Mesa's OpenGL ES 2.0 does.
//
// tests/gles2/queries.c asks the strings, the limits, the state ES 2.0 starts in, the float forms, each stage's
// precisions, the errors of a name no glGet knows and of a binary shader, the rest of gl2.h's entries (blend colour, sample
// coverage, attached shaders, buffer and renderbuffer parameters), and the 16-bit packed texels (each type's
// 2 x 2 image read back through a framebuffer, and the format it does not pack refused), and the state read back (each
// face's stencil state, a uniform, a generic attribute, a framebuffer's attachments): in Mesa's ES 2.0 context in the oracle
// container (tests/gles2/oracle.c, EGL with no window) and in a PRISM GLUT window (tests/gles2/main.c). Each answer
// is held one of four ways:
//   same    Mesa's, to the character (limits glsl.js does not have, state, errors);
//   form    the strings: Mesa says ES 3.2 for an ES 2.0 context; PRISM must say "OpenGL ES 2.0" and "GLSL ES 1.00";
//   own     what PRISM itself does, at least ES 2.0's minimum (Table 6.18): its texture units, its compressed formats
//           (each one etc.js or pvrtc.js decodes), the read type glReadPixels gives, and the precisions -- glsl.js and WebGL compute
//           every kind in 32 bits, so lowp and mediump answer highp's (Mesa's own are half floats).
//   es2     the blend colour: Mesa's ES 3.2 keeps it as given, ES 2.0 clamps it (4.1.6), so Mesa's clamped.
//
// CONTROLS, red: a name no glGet knows thrown as gl.js does on the desktop (unknown), the ints' precision answered as
// the floats' (precision), GL_VERSION answering ES 1.1's text (version), 4_4_4_4 texels read as 5_5_5_1 (packed), the back
// faces' glStencilFuncSeparate setting the front's too (faces), an attribute's pointer 4 bytes off (offset), the blend colour
// left unclamped (clamp), glGetAttachedShaders one name short (attached), glBufferData's usage dropped (usage), and an RGB565
// renderbuffer stored as RGBA4 (rbformat).
//
//   node tools/gate-gles2.mjs
import { readFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { ETC_FORMATS } from '../src/env/etc.js';
import { PVRTC_FORMATS } from '../src/env/pvrtc.js';
import { up, sh } from './oracle.mjs';
import { refCached } from './ref-cache.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), DIR = join(ROOT, 'tests/gles2');
const queriesC = readFileSync(join(DIR, 'queries.c'), 'utf8'), oracleC = readFileSync(join(DIR, 'oracle.c'), 'utf8');

up();
const mesa = await refCached(['gate-gles2', queriesC, oracleC], () => {
  const work = join(ROOT, '.oracle/gles2');
  mkdirSync(work, { recursive: true });
  for (const f of ['queries.c', 'oracle.c']) copyFileSync(join(DIR, f), join(work, f));
  const r = sh('cd /work/gles2 && gcc -O1 -o oracle oracle.c queries.c -lEGL -lGLESv2 && EGL_PLATFORM=surfaceless LIBGL_ALWAYS_SOFTWARE=1 ./oracle');
  return r.code === 0 ? { text: r.stdout } : { error: r.stderr || r.stdout };
});
if (mesa.error) { console.log(` BAD  Mesa answers the queries: ${mesa.error}`); process.exit(1); }

const target = { name: 'gles2', dir: 'tests/gles2', units: { list: ['queries.c', 'main.c'] }, compile: { memory: 16 }, env: ['stdio', 'gl', 'glut', 'gles2'] };
/** PRISM's answers, or { error }; `mutate(M)` breaks something first, for a control. */
function answers(mutate = null) {
  const { program: p } = buildTarget(target, { root: ROOT, envExtra: { glut: { frames: [0], onFrame: () => {} } } });
  mutate?.(p.M);
  try { return { text: p.run(['gles2']).stdout }; } catch (e) { return { error: e.message.split('\n')[0] }; }
}
/** "key rest..." lines as a map; precision lines keyed by stage and kind. */
const lines = (text) => new Map(text.trim().split('\n').map((l) => { const w = l.split(' '); return w[0] === 'precision' ? [`precision ${w[1]} ${w[2]}`, w.slice(3).join(' ')] : [w[0], w.slice(1).join(' ')]; }));
const num = (v) => Number(v.split(' ')[0]);
const ok0 = (v) => v.endsWith('err=0x0');
const OWN = {
  max_combined_texture_image_units: (v) => ok0(v) && num(v) >= 8,
  max_vertex_texture_image_units: (v) => ok0(v) && num(v) >= 0,
  max_texture_image_units: (v) => ok0(v) && num(v) >= 8,
  implementation_color_read_type: (v) => v === `${0x1401} err=0x0`,
};
/*
 * Mesa's ES context is 3.2's, which keeps the blend colour as given; ES 2.0 clamps it to [0, 1] (4.1.6). PRISM's must
 * be Mesa's clamped, and as integers that colour by Mesa's FLOAT_TO_INT, trunc(2147483647 x) (Mesa's own wraps 1.5).
 */
const clamped = (want) => want.split(' ').slice(0, -1).map((x) => Math.min(1, Math.max(0, Number(x))));
const AS_ES2 = {
  blend_color: (got, want) => got === `${clamped(want).join(' ')} err=0x0`,
  blend_color_int: (got, want, m) => got === `${clamped(m.get('blend_color')).map((x) => Math.trunc(2147483647 * x)).join(' ')} err=0x0`,
};

/** What differs from what ES 2.0 asks of PRISM's answers `text`, as a list of lines. */
function wrong(text) {
  const m = lines(mesa.text), g = lines(text), bad = [];
  for (const [k, want] of m) {
    const got = g.get(k);
    if (got === undefined) { bad.push(`${k}: no answer`); continue; }
    let good;
    if (k === 'version') good = /^OpenGL ES 2\.0( |$)/.test(got) && /^OpenGL ES \d\.\d/.test(want);
    else if (k === 'glsl') good = /^OpenGL ES GLSL ES 1\.00( |$)/.test(got) && /^OpenGL ES GLSL ES \d\.\d\d/.test(want);
    else if (k === 'num_compressed_texture_formats') good = ok0(got) && num(got) >= 0;
    else if (k === 'compressed_texture_formats') {
      const list = got.split(' ').slice(0, -1).map(Number);
      good = ok0(got) && list.length === num(g.get('num_compressed_texture_formats')) && list.every((f) => ETC_FORMATS[f] || PVRTC_FORMATS[f]);
    } else if (k.startsWith('precision ')) {
      // highp as Mesa's; lowp and mediump as highp of the same stage and type
      const [stage, kind] = k.split(' ').slice(1).map(Number), high = `precision ${stage} ${kind < 3 ? 2 : 5}`;
      good = kind === 2 || kind === 5 ? got === want : got === g.get(high);
    } else if (AS_ES2[k]) good = AS_ES2[k](got, want, m);
    else if (OWN[k]) good = OWN[k](got);
    else good = got === want;
    if (!good) bad.push(`${k}: "${got}", Mesa "${want}"`);
  }
  return bad;
}

let failed = 0;
const report = (ok, what, detail) => { if (!ok) failed++; console.log(` ${ok ? 'ok ' : 'BAD'}  ${what.padEnd(52)} ${detail}`); };
const mine = answers();
if (mine.error) report(false, 'PRISM answers the queries', mine.error);
else { const bad = wrong(mine.text); report(!bad.length, `PRISM's ${lines(mine.text).size} answers`, bad.length ? bad.join('; ') : 'each as ES 2.0 asks'); }

const wrap = (M, name, f) => { const g = M.rt[name]; M.rt[name] = (...a) => f(g, ...a); };
const CONTROLS = {
  unknown: (M) => wrap(M, 'glGetIntegerv', (g, p, o) => { if (p === 0x1234) throw new Error('gl: glGetIntegerv 0x1234'); return g(p, o); }),
  precision: (M) => wrap(M, 'glGetShaderPrecisionFormat', (g, stage, kind, r, b) => g(stage, kind >= 0x8df3 ? kind - 3 : kind, r, b)),
  version: (M) => wrap(M, 'glGetString', (g, n) => g(n === 0x1f02 ? 0x8b8c : n)),
  packed: (M) => { for (const n of ['glTexImage2D', 'glTexSubImage2D']) wrap(M, n, (g, ...a) => g(...a.map((v, i) => (i === 7 && v === 0x8033 ? 0x8034 : v)))); },
  faces: (M) => wrap(M, 'glStencilFuncSeparate', (g, face, ...a) => g(face === 0x405 ? 0x408 : face, ...a)),
  offset: (M) => wrap(M, 'glVertexAttribPointer', (g, i, size, type, norm, stride, ptr) => g(i, size, type, norm, stride, ptr + 4)),
  clamp: (M) => wrap(M, 'glBlendColor', (g, ...c) => g(...c.map(Math.abs))),
  attached: (M) => wrap(M, 'glGetAttachedShaders', (g, p, max, n, out) => g(p, Math.min(max, 1), n, out)),
  usage: (M) => wrap(M, 'glBufferData', (g, target, size, data) => g(target, size, data, 0x88e4)),
  rbformat: (M) => wrap(M, 'glRenderbufferStorage', (g, target, format, w, h) => g(target, format === 0x8d62 ? 0x8056 : format, w, h)),
};
for (const [name, mutate] of Object.entries(CONTROLS)) {
  const r = answers(mutate), bad = r.error ? [r.error] : wrong(r.text);
  report(bad.length > 0, `control: ${name}`, bad.length ? `red (${bad[0].slice(0, 70)})` : 'STILL GREEN');
}
console.log(failed ? `\ngate-gles2: ${failed} BAD` : "\ngate-gles2: PRISM's OpenGL ES 2.0 answers what an ES 2.0 program asks, as Mesa's does.");
process.exit(failed ? 1 : 0);
