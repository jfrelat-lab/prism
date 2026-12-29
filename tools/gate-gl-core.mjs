// gate-gl-core.mjs — what gl.js has of an OpenGL 3.3 CORE profile program, and an LP64 caller's pointers.
//
// Three parts:
//   - POINTER WIDTH, in Node. installGL's `ptrSize` is the width of a pointer in the program's memory:
//     4 for PRISM's own ILP32 programs (the default), 8 for an LP64 guest (MIRAGE's x86-64 Linux 4K
//     intros). glShaderSource and glCreateShaderProgramv read an array of pointers at that width; the
//     source given must be the source gl.js holds (glGetShaderSource), and a vertex attribute declared
//     in it must be the one glGetAttribLocation finds.
//     CONTROLS: the same 8-byte array read at width 4 does not give the source back, and a pointer with
//     a non-zero high half is refused rather than truncated.
//   - A MIPMAP FILTER AS THE MAG FILTER, in Node: refused as GL refuses it (CONTROL: GL_NEAREST is taken).
//   - THE CORE PROFILE, in a headless Chrome (WebGL2 on SwiftShader) against Mesa (llvmpipe, a 3.3 core
//     context on tools/oracle/core-egl.c). One scene, written once below as a list of GL calls, is run
//     through gl.js's entry points on a flat memory (pointer width 8) and generated as C for Mesa:
//     #version 330 core shaders given as two strings with a lengths array, vertex array objects, an
//     interleaved buffer object read by glVertexAttribPointer at byte offsets, an element buffer that
//     belongs to its VAO, glDrawArrays and glDrawElements from them, uniforms (vec2, float, sampler2D),
//     a framebuffer object rendering to a texture that the second pass samples, a program with no
//     attributes at all (gl_VertexID, an empty VAO, a layout-located output), and an array of samplers
//     given its units by one glUniform1iv (each element reads its own unit), and an attribute whose array
//     is off read from its current value (glVertexAttrib3f). The two pictures
//     must agree within TOL on all but MAX_OFF of the pixels (two rasterisers may own an edge
//     differently). CONTROLS: the scene with one call changed -- an attribute's offset, the FBO's bind,
//     a uniform, a VAO bind, the first vertex, the sampler array's units, the constant attribute -- run through gl.js, must NOT agree with Mesa's picture of the scene.
//
//   node tools/gate-gl-core.mjs [--png=<dir>]     the Chrome part SKIPs without a Chrome (PRISM_CHROME=<path>)
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { installGL } from '../src/env/gl.js';
import { up, sh, SCRATCH } from './oracle.mjs';
import { writeRgbPng } from './png.mjs';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const pngDir = process.argv.find((a) => a.startsWith('--png='))?.slice(6);
let bad = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}${ok ? '' : `\n        ${detail}`}`); if (!ok) bad++; };

// ---- pointer width ------------------------------------------------------------------------------
/** A flat memory as PRISM's runtime gives gl.js one, with a bump allocator. */
function flat() {
  const u8 = new Uint8Array(1 << 20), dv = new DataView(u8.buffer);
  let heap = 4096;
  const alloc = (n) => { const p = heap; heap = (heap + n + 7) & ~7; return p; };
  const put = (s) => { const p = alloc(s.length + 1); for (let k = 0; k < s.length; k++) u8[p + k] = s.charCodeAt(k); u8[p + s.length] = 0; return p; };
  const cstr = (p) => { let s = ''; while (u8[p]) s += String.fromCharCode(u8[p++]); return s; };
  const M = { u8, rt: { calloc: (n, z) => alloc(n * z), malloc: alloc, free: () => {} }, cstr, mod: { dv, cstr, intern: (b) => { const p = alloc(b.length); u8.set(b, p); return p; } } };
  // An array of pointers, each `width` bytes, little-endian; `high` the upper half of the first one.
  const ptrs = (list, width, high = 0) => { const a = alloc(width * list.length); list.forEach((p, i) => { dv.setUint32(a + width * i, p, true); if (width === 8) dv.setUint32(a + 8 * i + 4, i ? 0 : high, true); }); return a; };
  return { M, u8, dv, alloc, put, cstr, ptrs };
}
// The attribute is in the SECOND string, which a misread array does not reach.
const PARTS = ['#version 330 core\n', 'layout(location = 3) in vec2 q;\nvoid main() { gl_Position = vec4(q, 0.0, 1.0); }\n// tail not taken'];
const KEEP = PARTS[1].indexOf('//');                       // the second string's length: the comment is not taken
const WANT = PARTS[0] + PARTS[1].slice(0, KEEP);
function sourceAt(width, { readAs = width, high = 0 } = {}) {
  const m = flat(), gl = installGL(m.M, readAs === 4 ? {} : { ptrSize: readAs }), G = m.M.rt;
  void gl;
  const strs = m.ptrs(PARTS.map(m.put), width, high), lens = m.alloc(8);
  m.dv.setInt32(lens, -1, true); m.dv.setInt32(lens + 4, KEEP, true);
  const sh = G.glCreateShader(0x8b31);
  G.glShaderSource(sh, 2, strs, lens);
  const out = m.alloc(512), len = m.alloc(4);
  G.glGetShaderSource(sh, 512, len, out);
  return { text: m.cstr(out), len: m.dv.getInt32(len, true) };
}
function attribAt(width, readAs = width) {
  const m = flat(), G = (installGL(m.M, { ptrSize: readAs }), m.M.rt);
  const p = G.glCreateShaderProgramv(0x8b31, 2, m.ptrs(PARTS.map(m.put), width));
  return G.glGetAttribLocation(p, m.put('q'));
}
{
  const d = sourceAt(4);
  check(d.text === WANT && d.len === WANT.length, 'pointer width 4 (the default): glShaderSource\'s strings and lengths are the source glGetShaderSource gives back', JSON.stringify(d));
  const q = sourceAt(8);
  check(q.text === WANT && q.len === WANT.length, 'pointer width 8: the same source from an array of 8-byte pointers', JSON.stringify(q));
  check(attribAt(4) === 3, 'pointer width 4: glCreateShaderProgramv\'s program has the attribute its source declares');
  check(attribAt(8) === 3, 'pointer width 8: glCreateShaderProgramv reads its 8-byte pointers too');
  let wrong;
  try { wrong = sourceAt(8, { readAs: 4 }).text; } catch (e) { wrong = `threw ${e.message}`; }
  check(wrong !== WANT, 'control: the 8-byte array read at width 4 does not give the source back', 'it did: the check cannot tell the widths apart');
  let attr;
  try { attr = attribAt(8, 4); } catch (e) { attr = `threw ${e.message}`; }
  check(attr !== 3, 'control: glCreateShaderProgramv reading the 8-byte array at width 4 does not find the attribute', `got ${attr}`);
  let refused = false;
  try { sourceAt(8, { high: 1 }); } catch (e) { refused = /above 4 GiB/.test(e.message); }
  check(refused, 'control: an 8-byte pointer with a non-zero high half is refused, not truncated');
}
// A mipmap filter as GL_TEXTURE_MAG_FILTER (libGDX passes its atlases' MipMapLinearLinear there): GL refuses it
// with GL_INVALID_ENUM and the filter stays what it was. CONTROL: GL_NEAREST is taken.
{
  const magAfter = (v) => {
    const m = flat(), G = (installGL(m.M), m.M.rt), id = m.alloc(4), out = m.alloc(4);
    G.glGenTextures(1, id); G.glBindTexture(0x0de1, m.dv.getUint32(id, true));
    G.glTexParameteri(0x0de1, 0x2800, v);
    const err = G.glGetError();
    G.glGetTexParameteriv(0x0de1, 0x2800, out);
    return { err, mag: m.dv.getInt32(out, true) };
  };
  const r = magAfter(0x2703), n = magAfter(0x2600);
  check(r.err === 0x0500 && r.mag === 0x2601, 'GL_LINEAR_MIPMAP_LINEAR as the MAG filter: GL_INVALID_ENUM, and the filter stays GL_LINEAR', JSON.stringify(r));
  check(n.err === 0 && n.mag === 0x2600, 'control: GL_NEAREST as the MAG filter is taken', JSON.stringify(n));
}

// ---- the core profile scene ---------------------------------------------------------------------
const CHROME = process.env.PRISM_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!CHROME) { if (bad) process.exit(1); skip('no Chrome for the core-profile part', 'install Google Chrome, or PRISM_CHROME=<path to a Chrome or Chromium>'); }

const W = 64, H = 48, TOL = 8, MAX_OFF = 0.005;
const VS_A = ['#version 330 core\nlayout(location = 0) in vec2 p;\nlayout(location = 1) in vec3 c;\n',
  'out vec3 v;\nuniform vec2 off;\nvoid main() { v = c; gl_Position = vec4(p + off, 0.0, 1.0); }\n'];
const FS_A = '#version 330 core\nin vec3 v;\nout vec4 o;\nuniform float k;\nvoid main() { o = vec4(v * k, 1.0); }\n';
// 48 rows sample 32 texels: one row in three would fall exactly on a texel boundary, where two
// conforming GPUs may take either texel; a quarter of a texel (1/128) moves every sample off it.
const VS_B = '#version 330 core\nlayout(location = 0) in vec2 p;\nout vec2 uv;\nvoid main() { uv = vec2(p.x + 1.0, p.y * 0.5 + 0.5078125); gl_Position = vec4(p, 0.0, 1.0); }\n';
const FS_B = '#version 330 core\nin vec2 uv;\nout vec4 o;\nuniform sampler2D t;\nvoid main() { o = texture(t, uv); }\n';
/*
 * The scene: [entry point, ...arguments], or { ret, call } for one whose result is kept. An argument is
 * a number, { v } a kept name, { gen } a GLuint the call writes (and keeps), { f32 | u16 | i32 } an
 * array, { strs } an array of string pointers, { off } a byte offset passed as a pointer, { nul } NULL,
 * { loc: [program, name] } glGetUniformLocation's answer.
 */
const shader = (name, type, parts) => [{ ret: name, call: ['glCreateShader', type] },
  ['glShaderSource', { v: name }, parts.length, { strs: parts }, parts.length > 1 ? { i32: parts.map((s, i) => (i ? s.length : -1)) } : { nul: 1 }],
  ['glCompileShader', { v: name }]];
const program = (name, vs, fs) => [{ ret: name, call: ['glCreateProgram'] }, ['glAttachShader', { v: name }, { v: vs }], ['glAttachShader', { v: name }, { v: fs }], ['glLinkProgram', { v: name }]];
// A program with no attributes: the vertex from gl_VertexID, the output with a layout location.
const VS_C = '#version 330 core\nconst vec2 P[4] = vec2[4](vec2(9.0), vec2(0.25, 0.25), vec2(0.75, 0.25), vec2(0.5, 0.75));\nvoid main() { gl_Position = vec4(P[gl_VertexID], 0.0, 1.0); }\n';
const FS_C = '#version 330 core\nlayout(location = 0) out vec4 o;\nvoid main() { o = vec4(1.0, 1.0, 0.0, 1.0); }\n';
// An array of samplers, its units given at once by glUniform1iv (libGDX's TextureArraySpriteBatch): each
// element reads its own unit -- red from unit 0, green from unit 1, so the quad is yellow.
const VS_D = '#version 330 core\nlayout(location = 0) in vec2 p;\nvoid main() { gl_Position = vec4(p, 0.0, 1.0); }\n';
const FS_D = '#version 330 core\nout vec4 o;\nuniform sampler2D ts[2];\nvoid main() { o = vec4(texture(ts[0], vec2(0.5)).r, texture(ts[1], vec2(0.5)).g, 0.0, 1.0); }\n';
// One RGBA texel as a GLint: its bytes are R, G, B, A in memory.
const texel = (r, g, b) => (255 << 24 | b << 16 | g << 8 | r) | 0;
const SCENE = [
  // pass 1: into a 32x32 texture through a framebuffer object
  ['glGenTextures', 1, { gen: 'tex' }], ['glBindTexture', 0x0de1, { v: 'tex' }],
  ['glTexImage2D', 0x0de1, 0, 0x8058, 32, 32, 0, 0x1908, 0x1401, { nul: 1 }],
  ['glTexParameteri', 0x0de1, 0x2801, 0x2600], ['glTexParameteri', 0x0de1, 0x2800, 0x2600],
  ['glGenFramebuffers', 1, { gen: 'fbo' }], ['glBindFramebuffer', 0x8d40, { v: 'fbo' }],
  ['glFramebufferTexture2D', 0x8d40, 0x8ce0, 0x0de1, { v: 'tex' }, 0],
  ['glViewport', 0, 0, 32, 32], ['glClearColor', 0, 0, 0.5, 1], ['glClear', 0x4000],
  ...shader('vsA', 0x8b31, VS_A), ...shader('fsA', 0x8b30, [FS_A]), ...program('progA', 'vsA', 'fsA'),
  ['glGenVertexArrays', 1, { gen: 'vaoA' }], ['glBindVertexArray', { v: 'vaoA' }],
  ['glGenBuffers', 1, { gen: 'vboA' }], ['glBindBuffer', 0x8892, { v: 'vboA' }],
  ['glBufferData', 0x8892, 60, { f32: [-0.75, -0.75, 1, 0, 0, 0.75, -0.75, 0, 1, 0, 0, 0.75, 0, 0, 1] }, 0x88e4],
  ['glVertexAttribPointer', 0, 2, 0x1406, 0, 20, { off: 0 }], ['glVertexAttribPointer', 1, 3, 0x1406, 0, 20, { off: 8 }],
  ['glEnableVertexAttribArray', 0], ['glEnableVertexAttribArray', 1],
  ['glUseProgram', { v: 'progA' }], ['glUniform2f', { loc: ['progA', 'off'] }, 0, 0], ['glUniform1f', { loc: ['progA', 'k'] }, 1],
  ['glDrawArrays', 4, 0, 3],
  // pass 2: the window -- the texture on a quad over the left half, from an element buffer
  ['glBindFramebuffer', 0x8d40, 0], ['glViewport', 0, 0, W, H], ['glClearColor', 0.25, 0, 0, 1], ['glClear', 0x4000],
  ...shader('vsB', 0x8b31, [VS_B]), ...shader('fsB', 0x8b30, [FS_B]), ...program('progB', 'vsB', 'fsB'),
  ['glGenVertexArrays', 1, { gen: 'vaoB' }], ['glBindVertexArray', { v: 'vaoB' }],
  ['glGenBuffers', 1, { gen: 'vboB' }], ['glBindBuffer', 0x8892, { v: 'vboB' }],
  ['glBufferData', 0x8892, 32, { f32: [-1, -1, 0, -1, 0, 1, -1, 1] }, 0x88e4],
  ['glVertexAttribPointer', 0, 2, 0x1406, 0, 8, { off: 0 }], ['glEnableVertexAttribArray', 0],
  ['glGenBuffers', 1, { gen: 'eboB' }], ['glBindBuffer', 0x8893, { v: 'eboB' }],
  ['glBufferData', 0x8893, 12, { u16: [0, 1, 2, 0, 2, 3] }, 0x88e4],
  ['glBindVertexArray', 0],                          // the element buffer must come back with vaoB
  ['glUseProgram', { v: 'progB' }], ['glActiveTexture', 0x84c0], ['glBindTexture', 0x0de1, { v: 'tex' }],
  ['glUniform1i', { loc: ['progB', 't'] }, 0],
  ['glBindVertexArray', { v: 'vaoB' }], ['glDrawElements', 4, 6, 0x1403, { off: 0 }],
  // program A again, its other uniforms, its own VAO: a smaller, darker triangle to the right
  ['glBindVertexArray', { v: 'vaoA' }], ['glUseProgram', { v: 'progA' }],
  ['glUniform2f', { loc: ['progA', 'off'] }, 0.5, 0.125], ['glUniform1f', { loc: ['progA', 'k'] }, 0.5],
  ['glDrawArrays', 4, 0, 3],
  // no attributes at all: an empty VAO, the vertices gl_VertexID 1, 2, 3 of a strip (P[0] is far outside)
  ...shader('vsC', 0x8b31, [VS_C]), ...shader('fsC', 0x8b30, [FS_C]), ...program('progC', 'vsC', 'fsC'),
  ['glGenVertexArrays', 1, { gen: 'vaoC' }], ['glBindVertexArray', { v: 'vaoC' }], ['glUseProgram', { v: 'progC' }],
  ['glDrawArrays', 5, 1, 3],
  // a sampler array, over the bottom right corner; GL_LINEAR_MIPMAP_LINEAR as a MAG filter is refused (left LINEAR)
  ['glGenTextures', 1, { gen: 'texR' }], ['glActiveTexture', 0x84c0], ['glBindTexture', 0x0de1, { v: 'texR' }],
  ['glTexImage2D', 0x0de1, 0, 0x8058, 1, 1, 0, 0x1908, 0x1401, { i32: [texel(255, 0, 0)] }],
  ['glTexParameteri', 0x0de1, 0x2801, 0x2600], ['glTexParameteri', 0x0de1, 0x2800, 0x2703], ['glGetError'],
  ['glGenTextures', 1, { gen: 'texG' }], ['glActiveTexture', 0x84c1], ['glBindTexture', 0x0de1, { v: 'texG' }],
  ['glTexImage2D', 0x0de1, 0, 0x8058, 1, 1, 0, 0x1908, 0x1401, { i32: [texel(0, 255, 0)] }],
  ['glTexParameteri', 0x0de1, 0x2801, 0x2600], ['glActiveTexture', 0x84c0],
  ...shader('vsD', 0x8b31, [VS_D]), ...shader('fsD', 0x8b30, [FS_D]), ...program('progD', 'vsD', 'fsD'),
  ['glGenVertexArrays', 1, { gen: 'vaoD' }], ['glBindVertexArray', { v: 'vaoD' }],
  ['glGenBuffers', 1, { gen: 'vboD' }], ['glBindBuffer', 0x8892, { v: 'vboD' }],
  ['glBufferData', 0x8892, 48, { f32: [0.5, -1, 1, -1, 1, -0.75, 0.5, -1, 1, -0.75, 0.5, -0.75] }, 0x88e4],
  ['glVertexAttribPointer', 0, 2, 0x1406, 0, 8, { off: 0 }], ['glEnableVertexAttribArray', 0],
  ['glUseProgram', { v: 'progD' }], ['glUniform1iv', { loc: ['progD', 'ts'] }, 2, { i32: [0, 1] }],
  ['glDrawArrays', 4, 0, 6],
  // program A on vaoD, whose attribute 1 is off: its colour is the current value glVertexAttrib3f gives (w 1)
  ['glUseProgram', { v: 'progA' }], ['glUniform2f', { loc: ['progA', 'off'] }, -0.5, 1.75], ['glUniform1f', { loc: ['progA', 'k'] }, 1],
  ['glDisableVertexAttribArray', 1], ['glVertexAttrib3f', 1, 0, 0.75, 1],
  ['glDrawArrays', 4, 0, 6],
];
const at = (pred) => { const i = SCENE.findLastIndex(pred); if (i < 0) throw new Error('control: no such call'); return i; };
const swap = (i, cmd) => SCENE.map((c, k) => (k === i ? cmd : c));
const drop = (i) => SCENE.filter((_, k) => k !== i);
const CONTROLS = {
  'attribute 1 at offset 0, not 8': swap(at((c) => c[0] === 'glVertexAttribPointer' && c[1] === 1), ['glVertexAttribPointer', 1, 3, 0x1406, 0, 20, { off: 0 }]),
  'pass 2 left drawing into the framebuffer object': drop(at((c) => c[0] === 'glBindFramebuffer' && c[2] === 0)),
  'the last k 1 instead of 0.5': swap(at((c) => c[0] === 'glUniform1f' && c[2] === 0.5), ['glUniform1f', { loc: ['progA', 'k'] }, 1]),
  'program A\'s second draw without its VAO bound': drop(at((c) => c[0] === 'glBindVertexArray' && c[1]?.v === 'vaoA')),
  'the strip from vertex 0, not 1': swap(at((c) => c[0] === 'glDrawArrays' && c[1] === 5), ['glDrawArrays', 5, 0, 3]),
  'the constant attribute 1, 0.75, 1':
    swap(at((c) => c[0] === 'glVertexAttrib3f'), ['glVertexAttrib3f', 1, 1, 0.75, 1]),
  'the sampler array\'s units 0, 0': swap(at((c) => c[0] === 'glUniform1iv'), ['glUniform1iv', { loc: ['progD', 'ts'] }, 2, { i32: [0, 0] }]),
};

// Mesa: the scene as C.
const cArg = (a) => {
  if (typeof a === 'number') return Number.isInteger(a) ? String(a) : `${a}f`;
  if ('v' in a) return a.v;
  if ('gen' in a) return `&${a.gen}`;
  if ('f32' in a) return `(const GLfloat[]){${a.f32.map((x) => `${x}.0f`.replace(/\.(\d+)\.0f$/, ".$1f")).join(', ')}}`;
  if ('u16' in a) return `(const GLushort[]){${a.u16.join(', ')}}`;
  if ('i32' in a) return `(const GLint[]){${a.i32.join(', ')}}`;
  if ('strs' in a) return `(const GLchar *const[]){${a.strs.map((s) => JSON.stringify(s)).join(', ')}}`;
  if ('off' in a) return `(const void *)${a.off}`;
  if ('nul' in a) return 'NULL';
  if ('loc' in a) return `glGetUniformLocation(${a.loc[0]}, ${JSON.stringify(a.loc[1])})`;
  throw new Error(`scene argument ${JSON.stringify(a)}`);
};
const names = [...new Set(SCENE.flatMap((c) => (c.ret ? [c.ret] : c.filter((a) => a?.gen).map((a) => a.gen))))];
const cCall = ([fn, ...args]) => `${fn === 'glBindFramebuffer' ? 'prism_bindFramebuffer' : fn}(${args.map(cArg).join(', ')})`;
const sceneC = `#define GL_GLEXT_PROTOTYPES\n#include <GL/gl.h>\n#include <GL/glext.h>\n#include <stddef.h>\nvoid prism_bindFramebuffer(GLenum, GLuint);\n`
  + `void scene(void) {\n  GLuint ${names.join(', ')};\n${SCENE.map((c) => `  ${c.ret ? `${c.ret} = ${cCall(c.call)}` : cCall(c)};`).join('\n')}\n}\n`;
up();
const work = join(SCRATCH, 'gl-core');
mkdirSync(work, { recursive: true });
copyFileSync(join(ROOT, 'tools', 'oracle', 'core-egl.c'), join(work, 'core-egl.c'));
writeFileSync(join(work, 'scene.c'), sceneC);
const ref = sh(`cd /work/gl-core && rm -f core.rgba && gcc -O0 -std=gnu99 -o core core-egl.c scene.c -lEGL -lOpenGL && ./core ${W} ${H}`);
if (ref.code !== 0) { check(false, 'Mesa draws the scene in a 3.3 core context', ref.stderr || ref.stdout); process.exit(1); }
const mesa = readFileSync(join(work, 'core.rgba'));

// gl.js: the same calls in the page.
const page = `<!doctype html><pre id=o>running</pre><script type=module>
import { installGL } from '/src/env/gl.js';
const RUNS = ${JSON.stringify({ scene: SCENE, ...CONTROLS })};
const out = {};
for (const [name, scene] of Object.entries(RUNS)) {
  try {
    const u8 = new Uint8Array(1 << 20), dv = new DataView(u8.buffer);
    let heap = 4096;
    const alloc = (n) => { const p = heap; heap = (heap + n + 7) & ~7; return p; };
    const put = (s) => { const p = alloc(s.length + 1); for (let k = 0; k < s.length; k++) u8[p + k] = s.charCodeAt(k); u8[p + s.length] = 0; return p; };
    const cstr = (p) => { let s = ''; while (u8[p]) s += String.fromCharCode(u8[p++]); return s; };
    const M = { u8, rt: { calloc: (n, z) => alloc(n * z), malloc: alloc, free: () => {} }, cstr, mod: { dv, cstr, intern: (b) => { const p = alloc(b.length); u8.set(b, p); return p; } } };
    const gl = installGL(M, { backend: 'webgl', ptrSize: 8 }), G = M.rt;
    gl.resize(${W}, ${H});
    G.glViewport(0, 0, ${W}, ${H});
    const vars = {};
    const call = ([fn, ...args]) => {
      if (!G[fn]) throw new Error(fn + ' is not an entry point of gl.js');
      const after = [];
      const conv = (a) => {
        if (typeof a === 'number') return a;
        if ('v' in a) return vars[a.v];
        if ('gen' in a) { const p = alloc(4); after.push(() => { vars[a.gen] = dv.getUint32(p, true); }); return p; }
        if ('f32' in a) { const p = alloc(4 * a.f32.length); a.f32.forEach((x, i) => dv.setFloat32(p + 4 * i, x, true)); return p; }
        if ('u16' in a) { const p = alloc(2 * a.u16.length); a.u16.forEach((x, i) => dv.setUint16(p + 2 * i, x, true)); return p; }
        if ('i32' in a) { const p = alloc(4 * a.i32.length); a.i32.forEach((x, i) => dv.setInt32(p + 4 * i, x, true)); return p; }
        if ('strs' in a) { const p = alloc(8 * a.strs.length); a.strs.forEach((s, i) => { dv.setUint32(p + 8 * i, put(s), true); dv.setUint32(p + 8 * i + 4, 0, true); }); return p; }
        if ('off' in a) return a.off;
        if ('nul' in a) return 0;
        if ('loc' in a) return G.glGetUniformLocation(vars[a.loc[0]], put(a.loc[1]));
        throw new Error('argument ' + JSON.stringify(a));
      };
      const r = G[fn](...args.map(conv));
      after.forEach((f) => f());
      return r;
    };
    for (const c of scene) { if (c.ret) vars[c.ret] = call(c.call); else call(c); }
    out[name] = { pixels: Array.from(gl.readPixels()) };
  } catch (e) { out[name] = { error: String(e.stack || e.message || e) }; }
}
document.getElementById('o').textContent = JSON.stringify(out);
</script>`;
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); return; }
  const file = join(ROOT, path);
  if (!file.startsWith(join(ROOT, 'src')) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const dom = await new Promise((resolve, reject) => {
  const p = spawn(CHROME, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--virtual-time-budget=20000', '--dump-dom', url], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000, killSignal: 'SIGKILL' });
  let s = ''; p.stdout.on('data', (d) => { s += d; }); p.on('close', () => resolve(s)); p.on('error', reject);
});
server.close();
const m = dom.match(/<pre id="o">([\s\S]*?)<\/pre>/);
let res = null;
try { res = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')); } catch { /* reported below */ }
if (!res) { check(false, 'the WebGL2 page ran', m ? m[1].slice(0, 300) : 'no output from Chrome'); process.exit(1); }

// gl.js's readPixels is top row first, Mesa's file bottom row first.
const compare = (px) => {
  let off = 0, worst = 0, first = '';
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = ((H - 1 - y) * W + x) * 4, r = (y * W + x) * 4;
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(px[o + c] - mesa[r + c]));
    if (d > TOL) { if (!off) first = `(${x},${y}) gl.js ${px.slice(o, o + 4)} Mesa ${[...mesa.subarray(r, r + 4)]}`; off++; }
    worst = Math.max(worst, d);
  }
  return { off, worst, first, ok: off <= MAX_OFF * W * H };
};
// For a PNG, top row first and R, G, B as B, G, R (writeRgbPng takes SDL's byte order).
const forPng = (px, bottomFirst) => {
  const o = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W * 4; x += 4) { const a = (bottomFirst ? H - 1 - y : y) * W * 4 + x, b = y * W * 4 + x; o[b] = px[a + 2]; o[b + 1] = px[a + 1]; o[b + 2] = px[a]; }
  return o;
};
if (pngDir) mkdirSync(pngDir, { recursive: true });
for (const [name, r] of Object.entries(res)) {
  const control = name !== 'scene';
  if (r.error) { check(false, control ? `control: ${name}` : 'the core-profile scene through gl.js', r.error); continue; }
  const c = compare(r.pixels);
  if (pngDir) writeRgbPng(join(pngDir, `${name.replace(/\W+/g, '-')}.png`), { bytes: forPng(r.pixels, false), width: W, height: H });
  if (!control) check(c.ok, `the core-profile scene: gl.js on WebGL2 equals Mesa's 3.3 core context (${c.off} of ${W * H} pixels off by more than ${TOL}, worst ${c.worst})`, c.first);
  else check(!c.ok, `control: ${name} -- gl.js's picture no longer equals Mesa's (${c.off} pixels off)`, 'the comparison did not see the change');
}
if (pngDir) writeRgbPng(join(pngDir, 'mesa.png'), { bytes: forPng(mesa, true), width: W, height: H });
process.exit(bad ? 1 : 0);
