// pvrtc.js — PVRTC1 texture words decoded to RGBA bytes, for glCompressedTexImage2D (IMG_texture_compression_pvrtc).
//
// The structure of Imagination's reference decoder (PVRTDecompress): an image is words of 64 bits, little-endian,
// the modulation bits first and the colour bits second, laid out in Morton order (texel-word y in the even bits).
// Checked texel for texel against Unity 5.2's own decoder (tools/gate-gl-pvrtc.mjs), which differs in one place:
// when colour B is translucent it leaves B's 4-bit blue unreplicated and ORs colour A's blue with its own top bit.
// Each word carries two low-resolution colours A and B; a texel's A and B are the bilinear blend of the four words
// around it, whose centres are half a word away -- so every output texel is decoded from a 2x2 window of words,
// wrapping at the image's edges. A word is 4x4 texels at 4 bpp, 8x4 at 2 bpp. WebGL may not have the formats
// (WEBGL_compressed_texture_pvrtc is Apple/PowerVR only): the texels are worked out here.

/** The internal formats taken, with their bits per texel and what they are stored as. */
export const PVRTC_FORMATS = {
  0x8c00: { name: 'COMPRESSED_RGB_PVRTC_4BPPV1_IMG', bpp: 4, stored: 0x8051, alpha: false },
  0x8c01: { name: 'COMPRESSED_RGB_PVRTC_2BPPV1_IMG', bpp: 2, stored: 0x8051, alpha: false },
  0x8c02: { name: 'COMPRESSED_RGBA_PVRTC_4BPPV1_IMG', bpp: 4, stored: 0x8058, alpha: true },
  0x8c03: { name: 'COMPRESSED_RGBA_PVRTC_2BPPV1_IMG', bpp: 2, stored: 0x8058, alpha: true },
};

/** The bytes a `w` x `h` image of `format` takes: the extension's sizes, at least 2x2 words. */
export const pvrtcSize = (format, w, h) => {
  const { bpp } = PVRTC_FORMATS[format];
  return (Math.max(w, bpp === 2 ? 16 : 8) * Math.max(h, 8) * bpp + 7) >> 3;
};

// Colour A (the low half of the colour word; its bit 0 is the word's modulation mode) and colour B (the high
// half), as [r, g, b, a] with 5-bit channels and a 4-bit alpha. An opaque colour is RGB 554 / 555; a
// translucent one ARGB 3443 / 3444, its alpha's low bit 0.
function colourA(c, out, o) {
  if (c & 0x8000) {
    out[o] = (c >> 10) & 0x1f; out[o + 1] = (c >> 5) & 0x1f; out[o + 2] = (c & 0x1e) | ((c & 0x1e) >> 4); out[o + 3] = 0xf;
  } else {
    out[o] = ((c & 0xf00) >> 7) | ((c & 0xf00) >> 11); out[o + 1] = ((c & 0xf0) >> 3) | ((c & 0xf0) >> 7);
    out[o + 2] = ((c & 0xe) << 1) | ((c & 0xe) >> 2); out[o + 3] = (c & 0x7000) >> 11;
  }
}
function colourB(c, out, o) {
  if (c & 0x80000000) {
    out[o] = (c >>> 26) & 0x1f; out[o + 1] = (c >>> 21) & 0x1f; out[o + 2] = (c >>> 16) & 0x1f; out[o + 3] = 0xf;
  } else {
    out[o] = ((c & 0xf000000) >>> 23) | ((c & 0xf000000) >>> 27); out[o + 1] = ((c & 0xf00000) >>> 19) | ((c & 0xf00000) >>> 23);
    out[o + 2] = ((c & 0xf0000) >>> 15) | ((c & 0xf0000) >>> 19); out[o + 3] = (c & 0x70000000) >>> 27;
  }
}
/** Both colours of colour word c into out[o..o+3] (A) and out2[o..o+3] (B): the extension's unpacking. */
export function unpackColours(c, a, b, o) { colourA(c, a, o); colourB(c, b, o); }

/*
 * The four words' colours P, Q, R, S (top-left, top-right, bottom-left, bottom-right; `c` holds them at 0, 4, 8, 12)
 * blended over a word's W x H texels, into `out` (W*H x 4) as 8-bit channels. The sums are 16 (4 bpp) or 32
 * (2 bpp) times a 5-bit channel; the shifts widen it to 8 bits as the reference does (c*8 + c/4, a*17).
 */
function upscale(c, W, H, out) {
  const s1 = W === 8 ? 7 : 6, s2 = W === 8 ? 2 : 1, t1 = W === 8 ? 5 : 4, t2 = W === 8 ? 1 : 0;
  for (let k = 0; k < 4; k++) {
    let p = c[k] * W, r = c[8 + k] * W;
    const qp = c[4 + k] - c[k], sr = c[12 + k] - c[8 + k];
    for (let x = 0; x < W; x++) {
      let v = 4 * p;
      const dy = r - p;
      for (let y = 0; y < H; y++) {
        out[(y * W + x) * 4 + k] = k === 3 ? (v >> t1) + (v >> t2) : (v >> s1) + (v >> s2);
        v += dy;
      }
      p += qp; r += sr;
    }
  }
}

/*
 * A word's modulation into the window's 2W x 2H grid at (ox, oy): `val` the stored value, `mode` the word's mode.
 * At 4 bpp the values become eighths directly: 0 3 5 8, or in punch-through mode 0 4 (4, alpha 0 -- kept as 14) 8.
 * At 2 bpp mode 0 is one bit a texel (0 or 3); mode 1 stores every other texel in a checkerboard, the rest averaged
 * from both neighbours (1), the horizontal ones (2) or the vertical ones (3), bit 0 choosing whether the centre
 * texel's spare bit picks 2 or 3.
 */
function modulation(word, color, ox, oy, bpp, val, mode, G) {
  let m = word >>> 0, wm = color & 1;
  if (bpp === 4) {
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      const v = m & 3, i = (oy + y) * G + ox + x;
      val[i] = wm ? [0, 4, 14, 8][v] : [0, 3, 5, 8][v];
      m >>>= 2;
    }
    return;
  }
  if (!wm) {
    for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++) {
      const i = (oy + y) * G + ox + x;
      mode[i] = 0; val[i] = m & 1 ? 3 : 0;
      m >>>= 1;
    }
    return;
  }
  if (m & 1) {
    wm = m & (1 << 20) ? 3 : 2;
    m = m & (1 << 21) ? m | (1 << 20) : m & ~(1 << 20);
  }
  m = m & 2 ? m | 1 : m & ~1;
  m >>>= 0;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++) {
    const i = (oy + y) * G + ox + x;
    mode[i] = wm;
    if (((x ^ y) & 1) === 0) { val[i] = m & 3; m >>>= 2; }
  }
}

const REP = [0, 3, 5, 8];

/** The window's eighth of B at (x, y) of its 2W x 2H grid (2 bpp's interpolated texels), or 4 bpp's value. */
function eighths(val, mode, x, y, G, bpp) {
  const i = y * G + x;
  if (bpp === 4) return val[i];
  if (mode[i] === 0 || ((x ^ y) & 1) === 0) return REP[val[i]];
  if (mode[i] === 1) return (REP[val[i - G]] + REP[val[i + G]] + REP[val[i - 1]] + REP[val[i + 1]] + 2) >> 2;
  if (mode[i] === 2) return (REP[val[i - 1]] + REP[val[i + 1]] + 1) >> 1;
  return (REP[val[i - G]] + REP[val[i + G]] + 1) >> 1;
}

/** A word's index in the Morton layout of an `nx` x `ny` word image (the smaller side's bits interleaved, the first argument's lowest). */
function twiddle(nx, ny, x, y) {
  const min = Math.min(nx, ny);
  let out = 0, bit = 1, dst = 1, shift = 0;
  while (bit < min) {
    if (x & bit) out |= dst;
    if (y & bit) out |= dst << 1;
    bit <<= 1; dst <<= 2; shift++;
  }
  return out | (((ny < nx ? x : y) >> shift) << (2 * shift));
}

/**
 * The texels of a `w` x `h` image in `format` from its words `src` (a Uint8Array), as RGBA bytes. `unpack` reads a
 * colour word's two colours (unpackColours's form): another decoder's, for comparing with it.
 */
export function decodePvrtc(format, w, h, src, unpack = unpackColours) {
  const f = PVRTC_FORMATS[format], bpp = f.bpp, W = bpp === 2 ? 8 : 4, H = 4;
  const need = pvrtcSize(format, w, h);
  if (src.length < need) throw new Error(`gl: ${f.name}: ${src.length} bytes for a ${w}x${h} image (${need} needed)`);
  // An image smaller than 2x2 words is decoded at that size and its top-left corner kept, as the reference does.
  const tw = Math.max(w, 2 * W), th = Math.max(h, 2 * H), nx = tw / W, ny = th / H;
  const words = new Uint32Array(nx * ny * 2);
  for (let i = 0; i < words.length; i++) words[i] = src[4 * i] | (src[4 * i + 1] << 8) | (src[4 * i + 2] << 16) | (src[4 * i + 3] << 24);
  const full = new Uint8Array(tw * th * 4), G = 2 * W;
  const val = new Int32Array(G * 2 * H), mode = new Int32Array(G * 2 * H);
  const ca = new Int32Array(16), cb = new Int32Array(16), A = new Int32Array(W * H * 4), B = new Int32Array(W * H * 4);
  const wrapX = (x) => (x + nx) % nx, wrapY = (y) => (y + ny) % ny;
  for (let wy = -1; wy < ny - 1; wy++) for (let wx = -1; wx < nx - 1; wx++) {
    // P Q / R S: the window's words, their colours and modulations
    const at = [[wx, wy, 0, 0], [wx + 1, wy, W, 0], [wx, wy + 1, 0, H], [wx + 1, wy + 1, W, H]];
    at.forEach(([x, y, ox, oy], k) => {
      const o = 2 * twiddle(ny, nx, wrapY(y), wrapX(x)), m = words[o], c = words[o + 1];
      unpack(c, ca, cb, 4 * k);
      modulation(m, c, ox, oy, bpp, val, mode, G);
    });
    upscale(ca, W, H, A); upscale(cb, W, H, B);
    // the window's texel (x, y) is the image's (wx*W + W/2 + x, wy*H + H/2 + y)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let mod = eighths(val, mode, x + W / 2, y + H / 2, G, bpp), punch = false;
      if (mod > 10) { punch = true; mod -= 10; }
      const px = (wx * W + W / 2 + x + tw) % tw, py = (wy * H + H / 2 + y + th) % th, o = (py * tw + px) * 4, i = (y * W + x) * 4;
      for (let k = 0; k < 4; k++) full[o + k] = (A[i + k] * (8 - mod) + B[i + k] * mod) >> 3;
      if (punch) full[o + 3] = 0;
      if (!f.alpha) full[o + 3] = 255;
    }
  }
  if (tw === w && th === h) return full;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) out.set(full.subarray(y * tw * 4, (y * tw + w) * 4), y * w * 4);
  return out;
}
