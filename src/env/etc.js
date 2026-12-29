// etc.js — ETC1, ETC2 and EAC texture blocks decoded to RGBA bytes, for glCompressedTexImage2D.
//
// The formats of OpenGL ES 3.0's Appendix C (and OES_compressed_ETC1_RGB8_texture before it): 4x4 texels a block,
// 64 bits big-endian, its texel indices column by column (texel x, y is index 4x + y). ETC2's RGB8 block is ETC1's
// with three more modes, taken where ETC1's differential mode would carry a channel out of 0..31 -- so an ETC1
// image decodes the same as ETC2 RGB8. WebGL may not have the formats (WEBGL_compressed_texture_etc is mobile
// only): the texels are worked out here, whichever rasteriser draws them.

/** The internal formats taken, each with what it is stored as and the bytes of a block. */
export const ETC_FORMATS = {
  0x8d64: { name: 'ETC1_RGB8_OES', stored: 0x8051, block: 8, alpha: false },
  0x9274: { name: 'COMPRESSED_RGB8_ETC2', stored: 0x8051, block: 8, alpha: false },
  0x9278: { name: 'COMPRESSED_RGBA8_ETC2_EAC', stored: 0x8058, block: 16, alpha: true },
};

// The modifiers of ETC1's eight tables, as [small, large]: an index 0 adds small, 1 large, 2 takes small, 3 large.
const TABLES = [[2, 8], [5, 17], [9, 29], [13, 42], [18, 60], [24, 80], [33, 106], [47, 183]];
// The distances of ETC2's T and H modes.
const DISTANCES = [3, 6, 11, 16, 23, 32, 41, 64];
// EAC's sixteen alpha modifier tables, by index 0..7.
const EAC = [[-3, -6, -9, -15, 2, 5, 8, 14], [-3, -7, -10, -13, 2, 6, 9, 12], [-2, -5, -8, -13, 1, 4, 7, 12], [-2, -4, -6, -13, 1, 3, 5, 12],
  [-3, -6, -8, -12, 2, 5, 7, 11], [-3, -7, -9, -11, 2, 6, 8, 10], [-4, -7, -8, -11, 3, 6, 7, 10], [-3, -5, -8, -11, 2, 4, 7, 10],
  [-2, -6, -8, -10, 1, 5, 7, 9], [-2, -5, -8, -10, 1, 4, 7, 9], [-2, -4, -8, -10, 1, 3, 7, 9], [-2, -5, -7, -10, 1, 4, 6, 9],
  [-3, -4, -7, -10, 2, 3, 6, 9], [-1, -2, -3, -10, 0, 1, 2, 9], [-4, -6, -8, -9, 3, 5, 7, 8], [-3, -5, -7, -9, 2, 4, 6, 8]];

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
const x4 = (v) => v * 17;                          // 4 bits to 8
const x5 = (v) => (v << 3) | (v >> 2);             // 5 bits to 8
const x6 = (v) => (v << 2) | (v >> 4);
const x7 = (v) => (v << 1) | (v >> 6);

/**
 * One RGB block (`hi`, `lo` its two big-endian words) into `out` (RGBA, `stride` bytes a row) at texel `at`,
 * the texels that fall inside `w` x `h` from block column `bx`, row `by`.
 */
function colourBlock(hi, lo, out, at, stride, cols, rows) {
  const bit = (k) => (k >= 32 ? (hi >>> (k - 32)) & 1 : (lo >>> k) & 1);
  const bits = (k, n) => { let v = 0; for (let i = n - 1; i >= 0; i--) v = (v << 1) | bit(k + i); return v; };
  const index = (x, y) => { const i = 4 * x + y; return (((lo >>> (16 + i)) & 1) << 1) | ((lo >>> i) & 1); };
  const put = (x, y, r, g, b) => { if (x < cols && y < rows) { const o = at + y * stride + 4 * x; out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255; } };
  const diff = bit(33), flip = bit(32);
  let c1, c2;
  if (!diff) {
    c1 = [x4(bits(60, 4)), x4(bits(52, 4)), x4(bits(44, 4))];
    c2 = [x4(bits(56, 4)), x4(bits(48, 4)), x4(bits(40, 4))];
  } else {
    const r = bits(59, 5), g = bits(51, 5), b = bits(43, 5);
    const sx = (v) => (v & 4 ? v - 8 : v), dr = r + sx(bits(56, 3)), dg = g + sx(bits(48, 3)), db = b + sx(bits(40, 3));
    if (dr < 0 || dr > 31) {                       // T mode
      const p1 = [x4((bits(59, 2) << 2) | bits(56, 2)), x4(bits(52, 4)), x4(bits(48, 4))];
      const p2 = [x4(bits(44, 4)), x4(bits(40, 4)), x4(bits(36, 4))], d = DISTANCES[(bits(34, 2) << 1) | bit(32)];
      const paint = [p1, p2.map((v) => clamp(v + d)), p2, p2.map((v) => clamp(v - d))];
      for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) put(x, y, ...paint[index(x, y)]);
      return;
    }
    if (dg < 0 || dg > 31) {                       // H mode
      const r1 = bits(59, 4), g1 = (bits(56, 3) << 1) | bit(52), b1 = (bit(51) << 3) | bits(47, 3);
      const r2 = bits(43, 4), g2 = bits(39, 4), b2 = bits(35, 4);
      const d = DISTANCES[(bit(34) << 2) | (bit(32) << 1) | (((r1 << 8) | (g1 << 4) | b1) >= ((r2 << 8) | (g2 << 4) | b2) ? 1 : 0)];
      const p1 = [x4(r1), x4(g1), x4(b1)], p2 = [x4(r2), x4(g2), x4(b2)];
      const paint = [p1.map((v) => clamp(v + d)), p1.map((v) => clamp(v - d)), p2.map((v) => clamp(v + d)), p2.map((v) => clamp(v - d))];
      for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) put(x, y, ...paint[index(x, y)]);
      return;
    }
    if (db < 0 || db > 31) {                       // planar mode
      const o = [x6(bits(57, 6)), x7((bit(56) << 6) | bits(49, 6)), x6((bit(48) << 5) | (bits(43, 2) << 3) | bits(39, 3))];
      const h = [x6((bits(34, 5) << 1) | bit(32)), x7(bits(25, 7)), x6(bits(19, 6))];
      const v = [x6(bits(13, 6)), x7(bits(6, 7)), x6(bits(0, 6))];
      for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) {
        const c = [0, 1, 2].map((k) => clamp((x * (h[k] - o[k]) + y * (v[k] - o[k]) + 4 * o[k] + 2) >> 2));
        put(x, y, ...c);
      }
      return;
    }
    c1 = [x5(r), x5(g), x5(b)];
    c2 = [x5(dr), x5(dg), x5(db)];
  }
  const t1 = TABLES[bits(37, 3)], t2 = TABLES[bits(34, 3)];
  for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) {
    const second = flip ? y >= 2 : x >= 2, c = second ? c2 : c1, t = second ? t2 : t1, i = index(x, y);
    const m = i & 1 ? t[1] : t[0], d = i & 2 ? -m : m;
    put(x, y, clamp(c[0] + d), clamp(c[1] + d), clamp(c[2] + d));
  }
}

/** One EAC alpha block (8 bytes at `p` of `src`) into the alpha bytes of `out`. */
function alphaBlock(src, p, out, at, stride, cols, rows) {
  const base = src[p], mult = src[p + 1] >> 4, table = EAC[src[p + 1] & 15];
  // 48 bits of 3-bit indices, texel 0 first from the top: as two parts, 16 and 32 bits.
  const top = (src[p + 2] << 8) | src[p + 3], rest = ((src[p + 4] << 24) | (src[p + 5] << 16) | (src[p + 6] << 8) | src[p + 7]) >>> 0;
  for (let i = 0; i < 16; i++) {
    const shift = 45 - 3 * i;                     // the index's lowest bit, in the 48-bit word
    const v = shift >= 32 ? (top >>> (shift - 32)) & 7 : shift > 29 ? ((top << (32 - shift)) | (rest >>> shift)) & 7 : (rest >>> shift) & 7;
    const x = i >> 2, y = i & 3;
    if (x < cols && y < rows) out[at + y * stride + 4 * x + 3] = clamp(base + table[v] * mult);
  }
}

/** The texels of a `w` x `h` image in `format` from its blocks `src` (a Uint8Array), as RGBA bytes. */
export function decodeEtc(format, w, h, src) {
  const f = ETC_FORMATS[format], out = new Uint8Array(w * h * 4), bw = (w + 3) >> 2, bh = (h + 3) >> 2;
  if (src.length < bw * bh * f.block) throw new Error(`gl: ${f.name}: ${src.length} bytes for a ${w}x${h} image (${bw * bh * f.block} needed)`);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const p = (by * bw + bx) * f.block, c = p + (f.alpha ? 8 : 0), at = (4 * by * w + 4 * bx) * 4;
    const cols = Math.min(4, w - 4 * bx), rows = Math.min(4, h - 4 * by);
    const hi = ((src[c] << 24) | (src[c + 1] << 16) | (src[c + 2] << 8) | src[c + 3]) >>> 0;
    const lo = ((src[c + 4] << 24) | (src[c + 5] << 16) | (src[c + 6] << 8) | src[c + 7]) >>> 0;
    colourBlock(hi, lo, out, at, 4 * w, cols, rows);
    if (f.alpha) alphaBlock(src, p, out, at, 4 * w, cols, rows);
  }
  return out;
}

/** The bytes a `w` x `h` image of `format` takes. */
export const etcSize = (format, w, h) => ((w + 3) >> 2) * ((h + 3) >> 2) * ETC_FORMATS[format].block;
