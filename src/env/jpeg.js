// jpeg.js — a JPEG image decoded to 0x00RRGGBB pixels, at once: a Windows call answers before it returns, where a
// page's own decoder answers later. Shared with MIRAGE, whose src/win32/picture.js is OleLoadPicture.
//
// The pixels are those of the IJG's libjpeg 6b with its defaults, to the bit (tools/gate-jpeg.mjs): its "islow"
// integer inverse DCT, its triangle filter for chroma at half the width, or half of both, and its 16-bit fixed-point
// colours. Sequential and progressive Huffman images of 8 bits a sample, grey or three components, restart intervals. As there, what
// a cut file lacks is grey, and an arithmetic-coded, a lossless or a CMYK image is refused (null). Not done: libjpeg's
// smoothing of a progressive image whose last scans are missing.

const ZIGZAG = Uint8Array.of(0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15,
  23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63);

/** libjpeg's range limit after the DCT: a value modulo 1024, 128 added, clamped (the upper half is negative). */
const RANGE = Uint8Array.from({ length: 1024 }, (_, i) => Math.max(0, Math.min(255, (i < 512 ? i : i - 1024) + 128)));

/** A code's table: for each length, its first code, its last one (-1: none) and where its values begin. */
function huffman(counts, values) {
  const min = new Int32Array(17), max = new Int32Array(17).fill(-1), at = new Int32Array(17);
  for (let l = 1, code = 0, k = 0; l <= 16; l++, code <<= 1) { const n = counts[l - 1]; min[l] = code; at[l] = k; k += n; code += n; if (n) max[l] = code - 1; }
  return { min, max, at, values };
}

const T = new Int32Array(64);
/** jidctint.c's jpeg_idct_islow: 13 bits of fraction in the constants, 2 more kept between the passes. */
function idct(c, from, q, out, at, stride) {
  for (let pass = 0; pass < 2; pass++) {
    const step = pass ? 1 : 8, round = pass ? 1 << 17 : 1 << 10, shift = pass ? 18 : 11;
    for (let i = 0; i < 8; i++) {
      const b = pass ? 8 * i : i, v = pass ? (k) => T[b + k] : (k) => c[from + b + k * step] * q[b + k * step];
      const z2 = v(2), z3 = v(6), e = (z2 + z3) * 4433, t2 = e - z3 * 15137, t3 = e + z2 * 6270;
      const s0 = (v(0) + v(4)) * 8192, s1 = (v(0) - v(4)) * 8192;
      const a0 = s0 + t3, a3 = s0 - t3, a1 = s1 + t2, a2 = s1 - t2;
      const o0 = v(7), o1 = v(5), o2 = v(3), o3 = v(1), z5 = (o0 + o2 + o1 + o3) * 9633;
      const y1 = (o0 + o3) * -7373, y2 = (o1 + o2) * -20995, y3 = (o0 + o2) * -16069 + z5, y4 = (o1 + o3) * -3196 + z5;
      const b0 = o0 * 2446 + y1 + y3, b1 = o1 * 16819 + y2 + y4, b2 = o2 * 25172 + y2 + y3, b3 = o3 * 12299 + y1 + y4;
      const r = [a0 + b3, a1 + b2, a2 + b1, a3 + b0, a3 - b0, a2 - b1, a1 - b2, a0 - b3];
      if (pass) for (let k = 0; k < 8; k++) out[at + stride * i + k] = RANGE[(r[k] + round >> shift) & 1023];
      else for (let k = 0; k < 8; k++) T[8 * k + i] = r[k] + round >> shift;
    }
  }
}

/** The image in `b`: { w, h, px }, or null. */
export function decodeJPEG(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const quant = [], dc = [], ac = [], u16 = (p) => b[p] << 8 | b[p + 1];
  let frame = null, restart = 0, p = 2, scanned = false, jfif = false, adobe = -1;
  for (;;) {
    while (p < b.length && b[p] !== 0xff) p++;
    while (p < b.length && b[p] === 0xff) p++;
    if (p >= b.length) break;                                                 // cut: what is there is the image
    const m = b[p++];
    if (m === 0xd9) break;
    if (m <= 1 || (m >= 0xd0 && m <= 0xd7)) continue;
    let q = p + 2;
    const end = p + u16(p);
    if (!(end <= b.length)) break;
    if (m === 0xdb) {
      while (q < end) { const t = b[q++], wide = t >> 4, table = new Int32Array(64); for (let k = 0; k < 64; k++) { table[ZIGZAG[k]] = wide ? u16(q) : b[q]; q += wide ? 2 : 1; } quant[t & 15] = table; }
    } else if (m === 0xc4) {
      while (q < end) {
        const t = b[q++], counts = b.subarray(q, q + 16), n = counts.reduce((s, c) => s + c, 0);
        (t >> 4 ? ac : dc)[t & 15] = huffman(counts, b.slice(q + 16, q + 16 + n)); q += 16 + n;
      }
    } else if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
      if (frame || !(frame = frameOf(b, q, m === 0xc2))) return null;
    } else if (m >= 0xc3 && m <= 0xcf) return null;
    else if (m === 0xdd) restart = u16(q);
    else if (m === 0xe0 && b[q] === 0x4a && b[q + 1] === 0x46 && b[q + 2] === 0x49 && b[q + 3] === 0x46) jfif = true;
    else if (m === 0xee && end - q >= 12 && b[q] === 0x41 && b[q + 1] === 0x64 && b[q + 2] === 0x6f && b[q + 3] === 0x62 && b[q + 4] === 0x65) adobe = b[q + 11];
    else if (m === 0xda) {
      if (!frame) return null;
      const n = b[q++], comps = [];
      for (let i = 0; i < n; i++, q += 2) {
        const c = frame.comps.find((k) => k.id === b[q]); if (!c) return null;
        c.dc = dc[b[q + 1] >> 4]; c.ac = ac[b[q + 1] & 15]; c.quant ??= quant[c.tq]; comps.push(c);
        if (!c.quant) return null;
      }
      const s = { ss: b[q], se: b[q + 1], ah: b[q + 2] >> 4, al: b[q + 2] & 15 };
      if (!frame.progressive) Object.assign(s, { ss: 0, se: 63, ah: 0, al: 0 });
      if (comps.some((c) => (s.ss === 0 && !s.ah && !c.dc) || (s.se > 0 && !c.ac)) || s.se > 63 || s.ss > s.se) return null;
      p = scan(b, end, frame, comps, s, restart); scanned = true;
      continue;
    }
    p = end;
  }
  if (!scanned) return null;
  const ids = frame.comps.map((c) => c.id).join();
  return pixels(frame, !jfif && (adobe >= 0 ? adobe === 0 : ids === '82,71,66'));
}

function frameOf(b, q, progressive) {
  const h = b[q + 1] << 8 | b[q + 2], w = b[q + 3] << 8 | b[q + 4], n = b[q + 5];
  if (b[q] !== 8 || !w || !h || (n !== 1 && n !== 3)) return null;
  const comps = Array.from({ length: n }, (_, i) => { const k = q + 6 + 3 * i; return { id: b[k], H: b[k + 1] >> 4, V: b[k + 1] & 15, tq: b[k + 2], quant: null, pred: 0 }; });
  const H = Math.max(...comps.map((c) => c.H)), V = Math.max(...comps.map((c) => c.V));
  // libjpeg refuses a ratio of samples that is not whole.
  if (H > 4 || V > 4 || comps.some((c) => !c.H || !c.V || H % c.H || V % c.V)) return null;
  const across = Math.ceil(w / (8 * H)), down = Math.ceil(h / (8 * V));
  for (const c of comps) {
    c.w = Math.ceil(w * c.H / H); c.h = Math.ceil(h * c.V / V);               // in samples
    c.bw = across * c.H; c.bh = down * c.V;                                   // in blocks, whole units
    c.coef = new Int16Array(64 * c.bw * c.bh);
  }
  return { w, h, comps, H, V, across, down, progressive };
}

/** One scan's coefficients, from `p` on; where the next marker is. */
function scan(b, p, frame, comps, { ss, se, ah, al }, restart) {
  let bits = 0, n = 0, ended = false, starved = false, eobrun = 0;
  const bit = () => {
    if (!n) {
      bits = 0; n = 8;
      if (!ended) {
        if (p >= b.length) ended = true;
        else if (b[p] !== 0xff) bits = b[p++];
        else { let k = p + 1; while (b[k] === 0xff) k++; if (b[k] === 0) { bits = 0xff; p = k + 1; } else ended = true; }
      }
      if (ended) starved = true;                                              // zeros to the end of this block
    }
    return bits >> --n & 1;
  };
  const get = (k) => { let v = 0; while (k--) v = v << 1 | bit(); return v; };
  const code = (t) => { for (let l = 1, c = 0; l <= 16; l++) { c = c << 1 | bit(); if (c <= t.max[l]) return t.values[t.at[l] + c - t.min[l]]; } return 0; };
  const signed = (s) => { const v = get(s); return s && v < 1 << (s - 1) ? v - (1 << s) + 1 : v; };
  const sequential = (c, z) => {
    c.pred += signed(code(c.dc)); z[0] = c.pred;
    for (let k = 1; k < 64; k++) { const rs = code(c.ac), r = rs >> 4, s = rs & 15; if (s) { k += r; const v = signed(s); if (k < 64) z[ZIGZAG[k]] = v; } else if (r === 15) k += 15; else break; }
  };
  const dcFirst = (c, z) => { c.pred += signed(code(c.dc)); z[0] = c.pred << al; };
  const dcMore = (_c, z) => { if (bit()) z[0] |= 1 << al; };
  const acFirst = (c, z) => {
    if (eobrun) { eobrun--; return; }
    for (let k = ss; k <= se; k++) {
      const rs = code(c.ac), r = rs >> 4, s = rs & 15;
      if (s) { k += r; const v = signed(s) << al; if (k < 64) z[ZIGZAG[k]] = v; } else if (r === 15) k += 15; else { eobrun = (1 << r) + get(r) - 1; break; }
    }
  };
  // The bits that refine what earlier scans found; a new coefficient is plus or minus one unit of this scan's.
  const acMore = (c, z) => {
    const one = 1 << al; let k = ss;
    const refine = (i) => { if (bit() && !(z[i] & one)) z[i] += z[i] >= 0 ? one : -one; };
    if (!eobrun) for (; k <= se; k++) {
      const rs = code(c.ac); let r = rs >> 4, v = 0;
      if (rs & 15) v = bit() ? one : -one; else if (r !== 15) { eobrun = (1 << r) + get(r); break; }
      for (; k <= se; k++) { const i = ZIGZAG[k]; if (z[i]) refine(i); else if (--r < 0) break; }
      if (v && k < 64) z[ZIGZAG[k]] = v;
    }
    if (eobrun) { for (; k <= se; k++) { const i = ZIGZAG[k]; if (z[i]) refine(i); } eobrun--; }
  };
  const block = !frame.progressive ? sequential : ss === 0 ? (ah ? dcMore : dcFirst) : ah ? acMore : acFirst;
  const at = (c, x, y) => block(c, c.coef.subarray(64 * (y * c.bw + x), 64 * (y * c.bw + x) + 64));

  // One component alone: the blocks that hold a pixel; several: units of all of theirs.
  const one = comps.length === 1 ? comps[0] : null, across = one ? Math.ceil(one.w / 8) : frame.across, down = one ? Math.ceil(one.h / 8) : frame.down;
  for (const c of comps) c.pred = 0;
  for (let i = 0, next = 0; i < across * down; i++) {
    if (restart && i && i % restart === 0) {
      n = 0; eobrun = 0; for (const c of comps) c.pred = 0;
      if (resync(next)) { ended = starved = false; }
      next = next + 1 & 7;
    }
    if (starved) continue;                                                    // the rest stays as it was: grey
    const x = i % across, y = Math.floor(i / across);
    if (one) at(one, x, y); else for (const c of comps) for (let v = 0; v < c.V; v++) for (let h = 0; h < c.H; h++) at(c, x * c.H + h, y * c.V + v);
  }
  return p;

  /* jdmarker.c's jpeg_resync_to_restart: go to restart marker `want`, or stay at one that is ahead of it. */
  function resync(want) {
    for (;;) {
      while (p < b.length && !(b[p] === 0xff && b[p + 1] !== 0 && b[p + 1] !== 0xff)) p++;
      if (p >= b.length) return false;
      const m = b[p + 1], d = m - 0xd0 - want & 7;
      if (m >= 0xc0 && (m < 0xd0 || m > 0xd7 || d === 1 || d === 2)) return false;
      p += 2;
      if (m >= 0xc0 && d !== 6 && d !== 7) return true;
    }
  }
}

/** A component's samples at the image's size: a function of the row, giving `w` of them or a few more. */
function upsampled(c, frame) {
  const stride = 8 * c.bw, s = new Uint8Array(stride * 8 * c.bh), across = frame.H / c.H, down = frame.V / c.V, last = c.w - 1;
  for (let y = 0; y < c.bh; y++) for (let x = 0; x < c.bw; x++) idct(c.coef, 64 * (y * c.bw + x), c.quant, s, 8 * y * stride + 8 * x, stride);
  if (across === 1 && down === 1) return (y) => s.subarray(y * stride, y * stride + stride);
  const out = new Uint8Array(across * c.w), sum = new Int32Array(c.w);
  if (across !== 2 || down > 2 || c.w <= 2) {
    return (y) => { const r = Math.floor(y / down) * stride; for (let x = 0; x < out.length; x++) out[x] = s[r + Math.floor(x / across)]; return out; };
  }
  // Three parts of the nearer sample, one of the farther, in each direction; the rounding alternates.
  const [bias0, bias1, shift] = down === 2 ? [8, 7, 4] : [1, 2, 2];
  return (y) => {
    const near = Math.floor(y / down), far = Math.max(0, Math.min(c.h - 1, near + (y & 1 ? 1 : -1)));
    for (let x = 0; x <= last; x++) sum[x] = down === 2 ? 3 * s[near * stride + x] + s[far * stride + x] : s[near * stride + x];
    for (let x = 0; x <= last; x++) {
      const v = 3 * sum[x];
      out[2 * x] = v + sum[x ? x - 1 : 0] + bias0 >> shift; out[2 * x + 1] = v + sum[x < last ? x + 1 : last] + bias1 >> shift;
    }
    return out;
  };
}

function pixels(frame, rgb) {
  const { w, h } = frame, px = new Uint32Array(w * h), rows = frame.comps.map((c) => (c.quant ? upsampled(c, frame) : null));
  if (rows.includes(null)) return null;
  const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  for (let y = 0, at = 0; y < h; y++) {
    const [Y, U, V] = rows.map((f) => f(y));
    if (!U) for (let x = 0; x < w; x++) px[at++] = Y[x] * 0x10101;
    else if (rgb) for (let x = 0; x < w; x++) px[at++] = Y[x] << 16 | U[x] << 8 | V[x];
    else for (let x = 0; x < w; x++) {
      const l = Y[x], cb = U[x] - 128, cr = V[x] - 128;
      px[at++] = clamp(l + (91881 * cr + 32768 >> 16)) << 16 | clamp(l + (-22554 * cb - 46802 * cr + 32768 >> 16)) << 8 | clamp(l + (116130 * cb + 32768 >> 16));
    }
  }
  return { w, h, px };
}
