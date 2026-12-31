// gate-gl-scenes.mjs — the parts of the fixed-function pipeline GLQuake uses, one scene each, held to Mesa.
//
// tests/gl/scenes.c draws one scene per argument (textures and the mipmap filters, a Quake-style
// lightmap blend, the alpha test, blending, fog, near-plane clipping, depth range). Mesa 22
// (llvmpipe) draws it in the oracle container on tools/oracle/glut-egl.c; PRISM draws it through
// src/env/gl.js's software rasteriser. Two conforming implementations differ in the last bit of a
// filtered texel and in which triangle owns a shared edge, so the claim is per scene: at most
// MAX_OFF of the pixels differ by more than TOL in any channel.
//
// 'gets' is not a picture: tests/gl/gets.c prints GL 1.1's state queries (and what the setters only they
// see did), and PRISM must print Mesa's lines; its "bits" lines (the framebuffer's sizes through glGetIntegerv,
// Floatv, Doublev and Booleanv) describe each side's own window and are held to gl.js's framebuffer instead.
// CONTROLS, red: the same run with glLightiv taking its integers unconverted, with
// glInterleavedArrays' packed elements 8 bytes apart, with 16-bit
// texels read as bytes, and with the stencil
// bits gl.js answers made 1 -- each must be seen; and stencil-separate drawn with GL_FRONT and GL_BACK swapped in
// its glStencil*Separate calls must not be Mesa's picture.
//
//   node tools/gate-gl-scenes.mjs [scene ...] [--png=<dir>]   # dir: <scene>.png, PRISM | Mesa | diff
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { mesaScenes } from './gl-scenes-ref.mjs';
import { writeRgbPng } from './png.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ALL = ['tex-nearest', 'tex-linear', 'mip-nn', 'mip-ln', 'mip-ll', 'lightmap', 'alpha', 'blend', 'fog', 'clip', 'depth',
  'texgen-object', 'texgen-sphere', 'arrays-normal', 'colour-material', 'matrix-rect',
  'vbo', 'vbo-roads', 'quad-cut', 'depth-texture', 'tex-generic', 'points', 'point-sprite', 'array-types', 'copytex', 'copy-readback', 'far', 'generate-mipmap', 'level-range', 'rect-forms', 'multitex-shadow', 'multitex-four', 'env-add-blend', 'large-primitive', 'combine', 'lights', 'fbo', 'polygon-mode', 'push-attrib', 'stencil-separate', 'immediate-forms', 'glut-shapes', 'raster-text', 'evaluators', 'gl11-gaps', 'accum', 'float-texture', 'local-viewer', 'spotlight', 'dot3', 'unpack-rows', 'client-state', 'list-arrays', 'lists-kept', 'plib-track', 'wrap-blend-eq', 'blend-constant', 'gets'];
const args = process.argv.slice(2);
const pngDir = args.find((a) => a.startsWith('--png='))?.slice(6);
const SCENES = args.filter((a) => !a.startsWith('--')).length ? args.filter((a) => !a.startsWith('--')) : ALL;
const TOL = 8, MAX_OFF = 0.005;

const ref = mesaScenes(SCENES);
const target = { name: 'gl-scenes', dir: 'tests/gl', units: { list: ['scenes.c'] }, compile: { memory: 16, collect: true }, env: ['stdio', 'gl', 'glut'] };

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(34)} ${detail}`); };
if (pngDir) mkdirSync(pngDir, { recursive: true });
/** gets.c on PRISM, its lines; `mutate(M)` breaks something first, for a control. */
const prismGets = (mutate = null) => {
  const { program } = buildTarget({ ...target, name: 'gl-gets', units: { list: ['gets.c'] } }, { root: ROOT });
  mutate?.(program.M);
  return program.run(['gets']).stdout.trim().split('\n');
};
/** The lines that differ from Mesa's, and the "bits" lines that are not gl.js's framebuffer, through every glGet form. */
const getsWrong = (mine, mesa, M) => {
  const theirs = mesa.filter((l) => !l.startsWith('bits ')), ours = mine.filter((l) => !l.startsWith('bits '));
  const diff = theirs.flatMap((l, i) => (ours[i] === l ? [] : [`line ${i + 1}: PRISM "${ours[i]}", Mesa "${l}"`]));
  if (ours.length !== theirs.length) diff.push(`${ours.length} lines, Mesa ${theirs.length}`);
  const st = M.gl.state, accum = st.win?.accum ? 16 : 0;
  const fb = { 0xd52: 8, 0xd53: 8, 0xd54: 8, 0xd55: 0, 0xd56: 24, 0xd57: st.stencilBits, 0xd51: 0, 0xd58: accum, 0xd59: accum, 0xd5a: accum, 0xd5b: accum };
  const bits = mine.filter((l) => l.startsWith('bits '));
  for (const l of bits) {
    const [, name, i, f, d, b] = l.split(' '), v = fb[parseInt(name, 16)];
    if (![+i, +f, +d].every((x) => x === v) || +b !== (v ? 1 : 0)) diff.push(`"${l}": gl.js's framebuffer has ${v}`);
  }
  if (bits.length !== Object.keys(fb).length) diff.push(`${bits.length} bits lines of ${Object.keys(fb).length}`);
  return diff;
};
for (const scene of SCENES.filter((s) => s === 'gets')) {
  const mesa = ref.gets;
  let M = null;
  const mine = prismGets((m) => { M = m; });
  const wrong = getsWrong(mine, mesa, M);
  report(!wrong.length, scene, wrong.length ? `${wrong.length} wrong\n       ${wrong.slice(0, 12).join('\n       ')}` : `${mine.length} lines, Mesa's (bits: gl.js's framebuffer)`);
  // (the framebuffer each control is held to is the unbroken run's)
  const unconverted = getsWrong(prismGets((m) => { const f = m.rt.glLightfv; m.rt.glLightiv = (l, p, v) => f(l, p, v); }), mesa, M);
  report(unconverted.length > 0, 'control: glLightiv unconverted', `${unconverted.length} lines seen`);
  // (the same call given the stride it reads as 0: a packed element is then found at the wrong place)
  const packed = getsWrong(prismGets((m) => { const f = m.rt.glInterleavedArrays; m.rt.glInterleavedArrays = (x, stride, p) => f(x, stride || 8, p); }), mesa, M);
  report(packed.length > 0, 'control: glInterleavedArrays stride', `${packed.length} lines seen`);
  const halves = getsWrong(prismGets((m) => { const f = m.rt.glTexImage2D; m.rt.glTexImage2D = (...a) => f(...a.slice(0, 7), a[7] === 0x1403 ? 0x1401 : a[7], a[8]); }), mesa, M);
  report(halves.length > 0, 'control: 16-bit texels read as bytes', `${halves.length} lines seen`);
  const stencil = getsWrong(prismGets((m) => { Object.defineProperty(m.gl.state, 'stencilBits', { get: () => 1, set() {} }); }), mesa, M);
  report(stencil.length > 0, 'control: stencil bits 1', `${stencil.length} lines seen`);
}
/** PRISM's picture of `scene` against Mesa's; `mutate(M)` breaks something first, for a control. */
function drawn(scene, mutate = null) {
  const mesa = ref[scene];
  let mine = null;
  const { program } = buildTarget(target, { root: ROOT, envExtra: { glut: { frames: [0], onFrame: (_n, rgba, w, h) => { mine = { rgba, w, h }; } } } });
  mutate?.(program.M);
  program.run(['scenes', scene]);
  let off = 0, max = 0;
  const N = mesa.w * mesa.h, diff = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    let d = 0;
    for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(mine.rgba[4 * i + k] - mesa.rgb[3 * i + k]));
    if (d > TOL) { off++; diff[i] = 1; }
    if (d > max) max = d;
  }
  return { mesa, mine, off, max, N, diff };
}
const SWAP_FACES = (M) => { for (const n of ['glStencilFuncSeparate', 'glStencilOpSeparate', 'glStencilMaskSeparate']) { const f = M.rt[n]; M.rt[n] = (face, ...a) => f(face === 0x404 ? 0x405 : face === 0x405 ? 0x404 : face, ...a); } };
for (const scene of SCENES.filter((s) => s !== 'gets')) {
  const { mesa, mine, off, max, N, diff } = drawn(scene);
  report(off / N <= MAX_OFF, scene, `${off} of ${N} pixels off by more than ${TOL} (max ${max})`);
  if (scene === 'stencil-separate') { const c = drawn(scene, SWAP_FACES); report(c.off / c.N > MAX_OFF, 'control: front and back swapped', `${c.off} pixels off`); }
  if (pngDir) {
    const W = mesa.w, H = mesa.h, out = new Uint8Array(W * 3 * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, a = [mine.rgba[4 * i], mine.rgba[4 * i + 1], mine.rgba[4 * i + 2]], b = [mesa.rgb[3 * i], mesa.rgb[3 * i + 1], mesa.rgb[3 * i + 2]];
      const d = diff[i] ? [255, 0, 255] : a.map((v) => v >> 2);
      [a, b, d].forEach((c, col) => { const o = (y * W * 3 + col * W + x) * 4; out[o] = c[2]; out[o + 1] = c[1]; out[o + 2] = c[0]; out[o + 3] = 255; });
    }
    writeRgbPng(join(pngDir, `${scene}.png`), { bytes: out, width: W * 3, height: H });
  }
}
console.log(bad ? `\n${bad} WRONG` : "\nevery scene draws on PRISM what it draws on Mesa.");
process.exit(bad ? 1 : 0);
