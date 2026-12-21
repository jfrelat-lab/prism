/*
 * D3D9's formats stored in blocks -- DXT1..5 (BC1..3), ATI1/ATI2 (BC4/BC5), YUY2/UYVY (two pixels a block) --
 * and their decoding to RGBA8 texels, which is how the model holds them: one path for textures, cube maps and
 * volumes alike (WebGL2 takes no S3TC volume).
 *
 * What a sampler returns, from Wine's visual tests (Windows' colours): ATI1 is (x, 0, 0, 1) as current Nvidia
 * drivers give it, ATI2 is (second channel, first channel, 1, 1) (test_3dc_formats); YUV is full-range BT.601
 * (yuv_color_test: Y 0 U V 128 is black, Y 255 is white). DXT2/DXT4 hold premultiplied colours and sample
 * exactly as DXT3/DXT5.
 */
export const fourcc = (s) => (s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24)) >>> 0;

// D3DFORMAT -> [decoder, block width, block height, bytes a block, broken pitch]. ATI1/ATI2 are locked as one byte a
// texel -- Pitch the width, a level as many rows as texels -- and their blocks lie in that memory a row of blocks
// every four rows (test_miptree_layout, test_volume_blocks; wined3d's BROKEN_PITCH).
export const BLOCK_FORMATS = {
  [fourcc('DXT1')]: ['bc1', 4, 4, 8], [fourcc('DXT2')]: ['bc2', 4, 4, 16], [fourcc('DXT3')]: ['bc2', 4, 4, 16],
  [fourcc('DXT4')]: ['bc3', 4, 4, 16], [fourcc('DXT5')]: ['bc3', 4, 4, 16],
  [fourcc('ATI1')]: ['bc4', 4, 4, 8, true], [fourcc('ATI2')]: ['bc5', 4, 4, 16, true],
  [fourcc('YUY2')]: ['yuy2', 2, 1, 4], [fourcc('UYVY')]: ['uyvy', 2, 1, 4],
};
export const blockOf = (format) => BLOCK_FORMATS[format >>> 0] ?? null;
// DXT1..5 are refused at creation unless the top level is whole blocks; ATI1/2 and YUV are not checked
export const sizeChecked = (format) => /^bc[123]$/.test(blockOf(format)?.[0] ?? '');

const expand = (v, bits) => (v << (8 - bits)) | (v >> (2 * bits - 8));
// a BC1 colour block's four RGBA entries; `four` forces four colours (BC2/BC3 never use the 3-colour mode)
function palette(src, s, four, pal) {
  const c0 = src[s] | (src[s + 1] << 8), c1 = src[s + 2] | (src[s + 3] << 8);
  for (const [c, o] of [[c0, 0], [c1, 4]]) { pal[o] = expand(c >> 11, 5); pal[o + 1] = expand((c >> 5) & 63, 6); pal[o + 2] = expand(c & 31, 5); pal[o + 3] = 255; }
  if (four || c0 > c1) {
    for (let k = 0; k < 3; k++) { pal[8 + k] = ((2 * pal[k] + pal[4 + k]) / 3 + 0.5) | 0; pal[12 + k] = ((pal[k] + 2 * pal[4 + k]) / 3 + 0.5) | 0; }
    pal[11] = pal[15] = 255;
  } else {
    for (let k = 0; k < 3; k++) { pal[8 + k] = (pal[k] + pal[4 + k] + 1) >> 1; pal[12 + k] = 0; }
    pal[11] = 255; pal[15] = 0;                                    // index 3: transparent black
  }
}
// a BC3/BC4 8-byte channel block's 16 values
function channel(src, s, out) {
  const a0 = src[s], a1 = src[s + 1], v = [a0, a1];
  if (a0 > a1) for (let i = 1; i < 7; i++) v.push((((7 - i) * a0 + i * a1) / 7 + 0.5) | 0);
  else { for (let i = 1; i < 5; i++) v.push((((5 - i) * a0 + i * a1) / 5 + 0.5) | 0); v.push(0, 255); }
  let bits = 0, n = 0, k = 0;
  for (let b = 2; b < 8; b++) { bits |= src[s + b] << n; n += 8; while (n >= 3 && k < 16) { out[k++] = v[bits & 7]; bits >>= 3; n -= 3; } }
}

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : (v + 0.5) | 0);
function yuv(Y, U, V, out, o) {
  out[o] = clamp(Y + 1.402 * (V - 128));
  out[o + 1] = clamp(Y - 0.344136 * (U - 128) - 0.714136 * (V - 128));
  out[o + 2] = clamp(Y + 1.772 * (U - 128));
  out[o + 3] = 255;
}

/** RGBA8 texels of a w x h region whose first block is at bytes[0], rows of blocks `pitch` bytes apart. */
export function decodeBlocks(kind, bytes, w, h, pitch) {
  const out = new Uint8Array(w * h * 4);
  if (kind === 'yuy2' || kind === 'uyvy') {
    const [y0, u, y1, v] = kind === 'yuy2' ? [0, 1, 2, 3] : [1, 0, 3, 2];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x += 2) {
      const s = y * pitch + x * 2, o = (y * w + x) * 4;
      yuv(bytes[s + y0], bytes[s + u], bytes[s + v], out, o);
      if (x + 1 < w) yuv(bytes[s + y1], bytes[s + u], bytes[s + v], out, o + 4);
    }
    return out;
  }
  const size = kind === 'bc1' || kind === 'bc4' ? 8 : 16, pal = new Uint8Array(16), a = new Uint8Array(16), b = new Uint8Array(16);
  for (let by = 0; by < h; by += 4) for (let bx = 0; bx < w; bx += 4) {
    const s = (by >> 2) * pitch + (bx >> 2) * size;
    let colour = -1;
    if (kind === 'bc1') { palette(bytes, s, false, pal); colour = s + 4; }
    else if (kind === 'bc2') { palette(bytes, s + 8, true, pal); colour = s + 12; for (let i = 0; i < 16; i++) a[i] = ((bytes[s + (i >> 1)] >> ((i & 1) * 4)) & 15) * 17; }
    else if (kind === 'bc3') { palette(bytes, s + 8, true, pal); colour = s + 12; channel(bytes, s, a); }
    else if (kind === 'bc4') channel(bytes, s, a);
    else { channel(bytes, s, a); channel(bytes, s + 8, b); }
    for (let i = 0; i < 16; i++) {
      const x = bx + (i & 3), y = by + (i >> 2);
      if (x >= w || y >= h) continue;
      const o = (y * w + x) * 4;
      if (colour >= 0) {
        const e = ((bytes[colour + (i >> 2)] >> ((i & 3) * 2)) & 3) * 4;
        out[o] = pal[e]; out[o + 1] = pal[e + 1]; out[o + 2] = pal[e + 2];
        out[o + 3] = kind === 'bc1' ? pal[e + 3] : a[i];
      } else if (kind === 'bc4') { out[o] = a[i]; out[o + 3] = 255; }
      else { out[o] = b[i]; out[o + 1] = a[i]; out[o + 2] = 255; out[o + 3] = 255; }
    }
  }
  return out;
}
