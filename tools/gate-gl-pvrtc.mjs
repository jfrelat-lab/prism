// gate-gl-pvrtc.mjs — PVRTC1 images through glCompressedTexImage2D, texel for texel against Imagination's decoder.
//
// src/env/pvrtc.js decodes IMG_texture_compression_pvrtc's four formats to RGBA bytes. The reference is
// PVRTDecompress.cpp, the software decoder of Imagination's PowerVR SDK (github.com/powervr-graphics/Native_SDK,
// framework/PVRCore/texture/, MIT licence), kept in .oracle/pvrtc and built with g++ in the i386 oracle container:
// the same words given to its PVRTDecompressPVRTC and to gl.js's glCompressedTexImage2D, read back by
// glGetTexImage, must give the same bytes (an RGB format's alpha aside: GL keeps none). The words are pseudo-random,
// so every mode comes up -- 4 bpp's punch-through, 2 bpp's direct, H+V, H-only and V-only -- counted, and each must
// be there (the probe); the sizes include images below 2x2 words and sides that differ.
// Also: gles2 advertises the extension and lists the formats; a wrong size is GL_INVALID_VALUE, a part of a level
// GL_INVALID_OPERATION.
//
// RED CONTROLS (tools/mutate.mjs): the Morton order's axes, colour A's translucent blue, 2 bpp's H-only average,
// punch-through's alpha, the 4 bpp widening, a small image's copy.
//
//   node tools/gate-gl-pvrtc.mjs        (the reference's answer is kept in .oracle/ref-cache)
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutating, redAll } from './mutate.mjs';
const red = await mutating();
const { installGL } = await import('../src/env/gl.js');
const { gles2 } = await import('../src/env/gles.js');
const { pvrtcSize } = await import('../src/env/pvrtc.js');
const { up, sh, SCRATCH } = await import('./oracle.mjs');
const { refCached } = await import('./ref-cache.mjs');

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const REF = join(ROOT, '.oracle', 'pvrtc', 'PVRTDecompress.cpp');
let seed = 7;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed >>> 24; };
const FORMATS = [0x8c00, 0x8c01, 0x8c02, 0x8c03];
const SIZES = [[8, 8], [16, 16], [64, 64], [32, 128], [128, 32], [4, 4], [1, 1], [16, 8], [8, 32]];
const IMAGES = FORMATS.flatMap((fmt) => SIZES.map(([w, h]) => [fmt, w, h]));
const data = IMAGES.map(([fmt, w, h]) => Uint8Array.from({ length: pvrtcSize(fmt, w, h) }, rnd));

// The modes the words are in, as the extension reads them.
const modes = { 'punch-through': 0, direct2: 0, 'H+V': 0, 'H-only': 0, 'V-only': 0 };
IMAGES.forEach(([fmt], i) => {
  const d = new DataView(data[i].buffer), two = fmt === 0x8c01 || fmt === 0x8c03;
  for (let p = 0; p < d.byteLength; p += 8) {
    const m = d.getUint32(p, true), c = d.getUint32(p + 4, true);
    if (!two) { if (c & 1) modes['punch-through']++; continue; }
    if (!(c & 1)) modes.direct2++;
    else if (!(m & 1)) modes['H+V']++;
    else if (m & (1 << 20)) modes['V-only']++;
    else modes['H-only']++;
  }
});

/** A gl.js context over a small heap. */
function context() {
  const u8 = new Uint8Array(1 << 22), dv = new DataView(u8.buffer);
  let heap = 4096;
  const alloc = (n) => { const p = heap; heap = (heap + n + 7) & ~7; return p; };
  const cstr = (p) => { let s = ''; while (u8[p]) s += String.fromCharCode(u8[p++]); return s; };
  const M = { u8, rt: { calloc: (n, z) => alloc(n * z), malloc: alloc, free: () => {} }, cstr, mod: { dv, cstr, intern: (b) => { const p = alloc(b.length); u8.set(b, p); return p; } } };
  installGL(M);
  return { M, G: M.rt, u8, dv, alloc };
}
/** gl.js's texels of each image, read back by glGetTexImage. */
function prism() {
  const { G, u8, dv, alloc } = context();
  return IMAGES.map(([fmt, w, h], i) => {
    const id = alloc(4), src = alloc(data[i].length), px = alloc(w * h * 4);
    u8.set(data[i], src);
    G.glGenTextures(1, id); G.glBindTexture(0x0de1, dv.getUint32(id, true));
    G.glCompressedTexImage2D(0x0de1, 0, fmt, w, h, 0, data[i].length, src);
    G.glGetTexImage(0x0de1, 0, 0x1908, 0x1401, px);
    return { texels: u8.slice(px, px + w * h * 4), error: G.glGetError() };
  });
}
const got = prism();

// What gl.js refuses, and what gles2 says it takes.
const { G: E, u8: eu8, alloc: ealloc } = context();
const src = ealloc(4096);
E.glBindTexture(0x0de1, 0);
E.glCompressedTexImage2D(0x0de1, 0, 0x8c02, 16, 16, 0, 127, src);
const sizeError = E.glGetError();
E.glCompressedTexImage2D(0x0de1, 0, 0x8c02, 16, 16, 0, 128, src);
const wholeError = E.glGetError();
E.glCompressedTexSubImage2D(0x0de1, 0, 8, 0, 8, 8, 0x8c02, 32, src);
const partError = E.glGetError();
const gl = {};
for (const [k, f] of Object.entries(E)) if (k.startsWith('gl') && typeof f === 'function') gl[k] = ['', f];
const guest = { set32: (p, v) => new DataView(eu8.buffer).setInt32(p, v, true), setf32: () => {}, set8: (p, v) => { eu8[p] = v; }, copyOut: (p, b) => eu8.set(b, p) };
const es = gles2(gl, guest);
const at = ealloc(64), dv = new DataView(eu8.buffer);
es.glGetIntegerv[1](0x86a2, at);
const count = dv.getInt32(at, true);
es.glGetIntegerv[1](0x86a3, at);
const listed = Array.from({ length: count }, (_, k) => dv.getInt32(at + 4 * k, true));

// The reference: PVRTDecompress.cpp, the same words.
if (!existsSync(REF)) {
  console.log(` BAD  ${REF} is missing: it is Imagination's framework/PVRCore/texture/PVRTDecompress.cpp (github.com/powervr-graphics/Native_SDK)`);
  process.exit(1);
}
const HEADER = `#pragma once
#include <cstdint>
namespace pvr { uint32_t PVRTDecompressPVRTC(const void*, uint32_t, uint32_t, uint32_t, uint8_t*); uint32_t PVRTDecompressETC(const void*, uint32_t, uint32_t, void*, uint32_t); }
`;
const MAIN = `#include <cstdio>
#include <cstdint>
#include <vector>
#include "PVRTDecompress.h"
// stdin: [u32 two_bit, u32 w, u32 h, u32 bytes, the words] again and again; stdout: each image's RGBA
int main() {
  uint32_t hdr[4];
  while (fread(hdr, 4, 4, stdin) == 4) {
    std::vector<uint8_t> in(hdr[3]), out(hdr[1] * hdr[2] * 4);
    if (fread(in.data(), 1, in.size(), stdin) != in.size()) return 1;
    pvr::PVRTDecompressPVRTC(in.data(), hdr[0], hdr[1], hdr[2], out.data());
    fwrite(out.data(), 1, out.size(), stdout);
  }
  return 0;
}
`;
const two = (f) => (f === 0x8c01 || f === 0x8c03 ? 1 : 0);
const input = Buffer.concat(IMAGES.flatMap(([fmt, w, h], i) => [Buffer.from(new Uint32Array([two(fmt), w, h, data[i].length]).buffer), Buffer.from(data[i])]));
up();
const ref = await refCached(['gate-gl-pvrtc', readFileSync(REF), HEADER, MAIN, input], () => {
  const work = join(SCRATCH, 'gl-pvrtc');
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, 'PVRTDecompress.cpp'), readFileSync(REF));
  writeFileSync(join(work, 'PVRTDecompress.h'), HEADER);
  writeFileSync(join(work, 'main.cpp'), MAIN);
  writeFileSync(join(work, 'in.bin'), input);
  const r = sh('cd /work/gl-pvrtc && g++ -std=c++11 -O1 -w -o ref main.cpp PVRTDecompress.cpp && ./ref < in.bin > out.bin');
  if (r.code !== 0) return { error: r.stderr || r.stdout };
  const out = readFileSync(join(work, 'out.bin'));
  let p = 0;
  return { images: IMAGES.map(([, w, h]) => { const b = new Uint8Array(out.subarray(p, p + w * h * 4)); p += w * h * 4; return b; }) };
});
if (ref.error) { console.log(` BAD  PVRTDecompress decodes the words: ${ref.error}`); process.exit(1); }

const wrong = [];
const results = IMAGES.map(([fmt, w, h], i) => {
  const a = got[i].texels, b = ref.images[i], rgb = fmt === 0x8c00 || fmt === 0x8c01;
  let off = 0, first = '';
  for (let k = 0; k < a.length; k++) {
    if (rgb && (k & 3) === 3) continue;
    if (a[k] !== b[k]) { if (!off) first = `texel (${(k >> 2) % w},${Math.floor((k >> 2) / w)}) byte ${k & 3}: gl.js ${a[k]} PVRTDecompress ${b[k]}`; off++; }
  }
  if (off || got[i].error) wrong.push(`0x${fmt.toString(16)}:${w}x${h}`);
  return { fmt, w, h, off, first, error: got[i].error };
});

if (red) { console.log(`wrong: ${wrong.join(' ')}`); process.exit(0); }
let bad = 0;
const check = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : 'FAIL '} ${what}${ok || !detail ? '' : `\n        ${detail}`}`); };
check(Object.values(modes).every((n) => n > 0), `the words cover every mode: ${Object.entries(modes).map(([k, n]) => `${k} ${n}`).join(', ')}`);
const equal = results.filter((r) => !r.off && !r.error).length;
check(equal === results.length, `${equal} of ${results.length} images: gl.js's texels are PVRTDecompress's`,
  results.filter((r) => r.off || r.error).slice(0, 4).map((r) => `0x${r.fmt.toString(16)} ${r.w}x${r.h}: ${r.error ? `GL error 0x${r.error.toString(16)}` : `${r.off} bytes, ${r.first}`}`).join('\n        '));
check(sizeError === 0x0501 && wholeError === 0, 'a size that is not the image\'s: GL_INVALID_VALUE (the right one: no error)', `0x${sizeError.toString(16)}, 0x${wholeError.toString(16)}`);
check(partError === 0x0502, 'glCompressedTexSubImage2D of part of a level: GL_INVALID_OPERATION', `0x${partError.toString(16)}`);
check(count === listed.length && [0x8c00, 0x8c01, 0x8c02, 0x8c03].every((f) => listed.includes(f)), `gles2 lists the four formats among its ${count} compressed ones`, listed.map((f) => f.toString(16)).join(' '));
const file = '/src/env/pvrtc.js';
for (const { title, seen, why } of await redAll(fileURLToPath(import.meta.url), [
  { title: 'the Morton order\'s axes', file, change: ['twiddle(ny, nx, wrapY(y), wrapX(x))', 'twiddle(nx, ny, wrapX(x), wrapY(y))'] },
  { title: 'colour A\'s translucent blue', file, change: ['((c & 0xe) << 1) | ((c & 0xe) >> 2)', '((c & 0xe) << 1)'] },
  { title: '2 bpp\'s H-only average', file, change: ['(REP[val[i - 1]] + REP[val[i + 1]] + 1) >> 1', '(REP[val[i - 1]] + REP[val[i + 1]]) >> 1'] },
  { title: 'punch-through\'s alpha', file, change: ['if (punch) full[o + 3] = 0;', ''] },
  { title: 'the 4 bpp widening', file, change: ['s2 = W === 8 ? 2 : 1', 's2 = W === 8 ? 2 : 2'] },
  { title: 'a small image\'s copy', file, change: ['out.set(full.subarray(y * tw * 4, (y * tw + w) * 4), y * w * 4)', 'out.set(full.subarray(y * w * 4, (y * w + w) * 4), y * w * 4)'] },
])) check(!!seen?.[0], `red with ${title}: ${why.slice(0, 160)}`);
console.log(`gate-gl-pvrtc: ${bad ? `${bad} FAILED` : 'ok'}`);
process.exit(bad ? 1 : 0);
