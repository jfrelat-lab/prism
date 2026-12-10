// png-encode.mjs — a PNG ENCODER for gates: the forward row filters and zlib's deflate.
//
// It exists so that a gate can hand src/env/png.js a file whose pixels it already knows, of any
// colour type and depth, with any filter on any row. It is deliberately not the decoder run
// backwards: the filters are written out here on their own, and the compression is zlib's.
import zlib from 'node:zlib';

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (id, body) => {
  const out = new Uint8Array(12 + body.length), dv = new DataView(out.buffer);
  dv.setUint32(0, body.length);
  out.set(new TextEncoder().encode(id), 4); out.set(body, 8);
  dv.setUint32(8 + body.length, crc(out.subarray(4, 8 + body.length)));
  return out;
};
const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
export const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
// One image's rows, filtered: a filter byte and the filtered bytes per row.
function filterRows(rows, rowBytes, height, bpp, filterOf) {
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const f = filterOf(y);
    raw[y * (rowBytes + 1)] = f;
    for (let x = 0; x < rowBytes; x++) {
      const v = rows[y * rowBytes + x], a = x >= bpp ? rows[y * rowBytes + x - bpp] : 0, b = y ? rows[(y - 1) * rowBytes + x] : 0, c = x >= bpp && y ? rows[(y - 1) * rowBytes + x - bpp] : 0;
      raw[y * (rowBytes + 1) + 1 + x] = (v - (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? paeth(a, b, c) : 0)) & 255;
    }
  }
  return raw;
}
// The pixel at (x, y) of packed rows, as its bits: bytes for 8 bits and more, a value below that.
const pixelBits = (rows, rowBytes, bits, x, y) => {
  if (bits >= 8) return rows.subarray(y * rowBytes + x * (bits >> 3), y * rowBytes + (x + 1) * (bits >> 3));
  const at = x * bits;
  return (rows[y * rowBytes + (at >> 3)] >> (8 - bits - (at & 7))) & ((1 << bits) - 1);
};
/* Adam7's seven passes: [first column, first row, column step, row step] (PNG spec 8.2). */
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
export function encode({ width, height, depth, colorType, rows, palette = null, trns = null, filterOf = (y) => y % 5, interlace = false }) {
  const channels = CHANNELS[colorType], rowBytes = (width * channels * depth + 7) >> 3, bpp = Math.max(1, (channels * depth) >> 3);
  const bits = channels * depth;
  let raw;
  if (!interlace) raw = filterRows(rows, rowBytes, height, bpp, filterOf);
  else {
    // Each pass a small image of its own: its pixels gathered off the grid, then filtered by itself.
    const parts = [];
    for (const [x0, y0, dx, dy] of ADAM7) {
      const w = width > x0 ? Math.floor((width - x0 + dx - 1) / dx) : 0, h = height > y0 ? Math.floor((height - y0 + dy - 1) / dy) : 0;
      if (!w || !h) continue;
      const rb = (w * bits + 7) >> 3, sub = new Uint8Array(rb * h);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const v = pixelBits(rows, rowBytes, bits, x0 + i * dx, y0 + j * dy);
        if (bits >= 8) sub.set(v, j * rb + i * (bits >> 3));
        else sub[j * rb + ((i * bits) >> 3)] |= v << (8 - bits - ((i * bits) & 7));
      }
      parts.push(filterRows(sub, rb, h, bpp, filterOf));
    }
    raw = new Uint8Array(parts.reduce((n, q) => n + q.length, 0));
    let at = 0;
    for (const q of parts) { raw.set(q, at); at += q.length; }
  }
  const z = new Uint8Array(zlib.deflateSync(raw)), cut = z.length >> 1;
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width); dv.setUint32(4, height); ihdr[8] = depth; ihdr[9] = colorType; ihdr[12] = interlace ? 1 : 0;
  const parts = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (palette) parts.push(chunk('PLTE', palette));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('tEXt', new TextEncoder().encode('Comment\0made by gate-png')), chunk('IDAT', z.subarray(0, cut)), chunk('IDAT', z.subarray(cut)), chunk('IEND', new Uint8Array(0)));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
