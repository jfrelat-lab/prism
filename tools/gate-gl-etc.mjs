// gate-gl-etc.mjs — ETC1, ETC2 and EAC images through glCompressedTexImage2D, texel for texel against Mesa.
//
// src/env/etc.js decodes the blocks of OpenGL ES 3.0's Appendix C to RGBA bytes. The reference is Mesa (llvmpipe, a 3.3
// core context on tools/oracle/core-egl.c with ARB_ES3_compatibility), which decodes them in software too: the same
// blocks given to it as GL_COMPRESSED_RGB8_ETC2 and GL_COMPRESSED_RGBA8_ETC2_EAC, read back by glGetTexImage, must be
// the bytes gl.js's glGetTexImage gives, every one. The blocks are pseudo-random, so every mode comes up: ETC1's
// individual and differential (both flips) and ETC2's T, H and planar -- counted, and each must be there (the probe);
// the images are not multiples of 4 on a side, so the blocks at the edge are cut.
// Also, in gl.js alone: an ETC1 image (OES_compressed_ETC1_RGB8_texture) is the ETC2 RGB8 image of the same blocks
// when none of them is in an ETC2 mode; another format is GL_INVALID_ENUM, a wrong size GL_INVALID_VALUE.
//
// RED CONTROLS (tools/mutate.mjs): T mode's distances, H mode's third distance bit, planar mode's rounding, a flipped
// block's halves, EAC's multiplier, a cut block's columns.
//
//   node tools/gate-gl-etc.mjs        (Mesa's answer is kept in .oracle/ref-cache)
import { mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutating, redAll } from './mutate.mjs';
const red = await mutating();
const { installGL } = await import('../src/env/gl.js');
const { up, sh, SCRATCH } = await import('./oracle.mjs');
const { refCached } = await import('./ref-cache.mjs');

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
let seed = 12345;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed >>> 24; };
const bytes = (n) => Uint8Array.from({ length: n }, rnd);
// [internal format, width, height, block bytes]
const IMAGES = [[0x9274, 38, 22, 8], [0x9278, 18, 14, 16], [0x9274, 32, 12, 8]];
const blocksOf = (w, h) => ((w + 3) >> 2) * ((h + 3) >> 2);
const data = IMAGES.map(([, w, h, b]) => bytes(blocksOf(w, h) * b));
// The third image is ETC2's own modes, a row of eight blocks each: random blocks, differential, with red (T), green
// (H) or blue (planar) carried out of 0..31 and the channels before it not.
for (let p = 0; p < data[2].length; p += 8) {
  const row = Math.floor(p / 64), d = data[2];
  d[p + 3] |= 2;
  const over = (b) => (31 << 3) | (1 + (b & 3) % 3), within = (b) => ((4 + (b >> 3) % 24) << 3) | (b & 3);
  if (row === 0) d[p] = over(d[p]);
  else { d[p] = within(d[p]); if (row === 1) d[p + 1] = over(d[p + 1]); else { d[p + 1] = within(d[p + 1]); d[p + 2] = over(d[p + 2]); } }
}

// The mode of each colour block, as etc.js reads it.
const modes = { individual: 0, differential: 0, flipped: 0, T: 0, H: 0, planar: 0 };
IMAGES.forEach(([, , , b], i) => {
  for (let p = b - 8; p < data[i].length; p += b) {
    const d = data[i], diff = d[p + 3] & 2, sx = (v) => (v & 4 ? v - 8 : v);
    if (d[p + 3] & 1) modes.flipped++;
    if (!diff) { modes.individual++; continue; }
    if ((d[p] >> 3) + sx(d[p] & 7) < 0 || (d[p] >> 3) + sx(d[p] & 7) > 31) modes.T++;
    else if ((d[p + 1] >> 3) + sx(d[p + 1] & 7) < 0 || (d[p + 1] >> 3) + sx(d[p + 1] & 7) > 31) modes.H++;
    else if ((d[p + 2] >> 3) + sx(d[p + 2] & 7) < 0 || (d[p + 2] >> 3) + sx(d[p + 2] & 7) > 31) modes.planar++;
    else modes.differential++;
  }
});

/** gl.js's texels of each image, read back by glGetTexImage; and the errors of the calls it refuses. */
function prism(images, datas) {
  const u8 = new Uint8Array(1 << 22), dv = new DataView(u8.buffer);
  let heap = 4096;
  const alloc = (n) => { const p = heap; heap = (heap + n + 7) & ~7; return p; };
  const cstr = (p) => { let s = ''; while (u8[p]) s += String.fromCharCode(u8[p++]); return s; };
  const M = { u8, rt: { calloc: (n, z) => alloc(n * z), malloc: alloc, free: () => {} }, cstr, mod: { dv, cstr, intern: (b) => { const p = alloc(b.length); u8.set(b, p); return p; } } };
  installGL(M);
  const G = M.rt, out = [];
  images.forEach(([fmt, w, h], i) => {
    const id = alloc(4), src = alloc(datas[i].length), px = alloc(w * h * 4);
    u8.set(datas[i], src);
    G.glGenTextures(1, id); G.glBindTexture(0x0de1, dv.getUint32(id, true));
    G.glCompressedTexImage2D(0x0de1, 0, fmt, w, h, 0, datas[i].length, src);
    G.glGetTexImage(0x0de1, 0, 0x1908, 0x1401, px);
    out.push({ texels: u8.slice(px, px + w * h * 4), error: G.glGetError() });
  });
  return out;
}

const got = prism(IMAGES, data);
const wrong = [];
// gl.js alone: ETC1 is ETC2 RGB8 for blocks in no ETC2 mode; refusals.
const etc1Blocks = bytes(8 * 64).filter(() => true);
for (let p = 0; p < etc1Blocks.length; p += 8) etc1Blocks[p + 3] &= ~2;     // individual mode: no ETC2 mode can arise
const [e1, e2] = [prism([[0x8d64, 32, 32]], [etc1Blocks])[0], prism([[0x9274, 32, 32]], [etc1Blocks])[0]];
const sameEtc1 = !e1.error && Buffer.compare(Buffer.from(e1.texels), Buffer.from(e2.texels)) === 0;
const errorOf = (fmt, size) => {
  const u8 = new Uint8Array(1 << 16), dv = new DataView(u8.buffer);
  const M = { u8, rt: { calloc: () => 1024, malloc: () => 1024, free: () => {} }, cstr: () => '', mod: { dv, cstr: () => '', intern: () => 2048 } };
  installGL(M);
  M.rt.glBindTexture(0x0de1, 0);
  M.rt.glCompressedTexImage2D(0x0de1, 0, fmt, 8, 8, 0, size, 4096);
  return M.rt.glGetError();
};

// Mesa: the same blocks.
const cArray = (b) => `(const unsigned char[]){${[...b].join(',')}}`;
const sceneC = `#define GL_GLEXT_PROTOTYPES
#include <GL/gl.h>
#include <GL/glext.h>
#include <stdio.h>
#include <stdlib.h>
void scene(void) {
  GLuint t;
${IMAGES.map(([fmt, w, h], i) => `  { unsigned char *px = malloc(${w * h * 4}); FILE *f;
    glGenTextures(1, &t); glBindTexture(GL_TEXTURE_2D, t);
    glCompressedTexImage2D(GL_TEXTURE_2D, 0, 0x${fmt.toString(16)}, ${w}, ${h}, 0, ${data[i].length}, ${cArray(data[i])});
    glGetTexImage(GL_TEXTURE_2D, 0, GL_RGBA, GL_UNSIGNED_BYTE, px);
    f = fopen("etc-${i}.rgba", "wb"); fwrite(px, 1, ${w * h * 4}, f); fclose(f); free(px); }`).join('\n')}
}
`;
up();
const mesa = await refCached(['gate-gl-etc', sceneC, readFileSync(join(ROOT, 'tools/oracle/core-egl.c'))], () => {
  const work = join(SCRATCH, 'gl-etc');
  mkdirSync(work, { recursive: true });
  copyFileSync(join(ROOT, 'tools/oracle/core-egl.c'), join(work, 'core-egl.c'));
  writeFileSync(join(work, 'scene.c'), sceneC);
  const r = sh('cd /work/gl-etc && rm -f etc-*.rgba && gcc -O0 -std=gnu99 -o etc core-egl.c scene.c -lEGL -lOpenGL && ./etc 4 4');
  if (r.code !== 0) return { error: r.stderr || r.stdout };
  return { images: IMAGES.map((_, i) => new Uint8Array(readFileSync(join(work, `etc-${i}.rgba`)))) };
});
if (mesa.error) { console.log(` BAD  Mesa decodes the blocks: ${mesa.error}`); process.exit(1); }

const results = IMAGES.map(([fmt, w, h], i) => {
  const a = got[i].texels, b = mesa.images[i];
  let off = 0, first = '';
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) { if (!off) first = `texel (${(k >> 2) % w},${Math.floor((k >> 2) / w)}) byte ${k & 3}: gl.js ${a[k]} Mesa ${b[k]}`; off++; }
  if (off || got[i].error) wrong.push(`0x${fmt.toString(16)}`);
  return { fmt, w, h, off, first, error: got[i].error };
});
if (!sameEtc1) wrong.push('etc1');

if (red) { console.log(`wrong: ${wrong.join(' ')}`); process.exit(0); }
let bad = 0;
const check = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : 'FAIL '} ${what}${ok || !detail ? '' : `\n        ${detail}`}`); };
check(Object.values(modes).every((n) => n > 0), `the blocks cover every mode: ${Object.entries(modes).map(([k, n]) => `${k} ${n}`).join(', ')}`);
for (const r of results) check(!r.off && !r.error, `0x${r.fmt.toString(16)} ${r.w}x${r.h}: gl.js's texels are Mesa's, ${r.w * r.h * 4 - r.off} of ${r.w * r.h * 4} bytes`, r.error ? `GL error 0x${r.error.toString(16)}` : r.first);
check(sameEtc1, 'an ETC1 image is the ETC2 RGB8 image of the same blocks', e1.error ? `GL error 0x${e1.error.toString(16)}` : 'the texels differ');
check(errorOf(0x83f0, 32) === 0x0500, 'another compressed format (S3TC DXT1): GL_INVALID_ENUM');
check(errorOf(0x9274, 31) === 0x0501, 'ETC2 RGB8 with a size that is not the image\'s: GL_INVALID_VALUE');
const file = '/src/env/etc.js';
for (const { title, seen, why } of await redAll(fileURLToPath(import.meta.url), [
  { title: 'T mode\'s distances', file, change: ['const DISTANCES = [3, 6, 11, 16, 23, 32, 41, 64];', 'const DISTANCES = [4, 7, 12, 17, 24, 33, 42, 65];'] },
  { title: 'H mode\'s third distance bit', file, change: ['((r1 << 8) | (g1 << 4) | b1) >= ((r2 << 8) | (g2 << 4) | b2) ? 1 : 0', '0'] },
  { title: 'planar mode\'s rounding', file, change: ['+ 4 * o[k] + 2) >> 2', '+ 4 * o[k]) >> 2'] },
  { title: 'a flipped block\'s halves', file, change: ['const second = flip ? y >= 2 : x >= 2', 'const second = x >= 2'] },
  { title: 'EAC\'s multiplier', file, change: ['clamp(base + table[v] * mult)', 'clamp(base + table[v])'] },
  { title: 'a cut block\'s columns', file, change: ['if (x < cols && y < rows) { const o', 'if (x < 4 && y < rows) { const o'] },
])) check(!!seen?.[0], `red with ${title}: ${why.slice(0, 160)}`);
console.log(`gate-gl-etc: ${bad ? `${bad} FAILED` : 'ok'}`);
process.exit(bad ? 1 : 0);
