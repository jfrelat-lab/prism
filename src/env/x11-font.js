// x11-font.js — core X fonts: PCF files read as the X server reads them, found by XLFD name as its
// font path finds them.
//
// A period X program asks for its fonts by name -- "fixed", "9x15", "-*-helvetica-bold-r-*-*-12-*" --
// and lays its text out from the XFontStruct it gets back. The server half lives here: the fonts are
// the real bitmap fonts (XFree86's misc/75dpi PCF files, or X.org's xfonts-base), handed over by the
// host as a font path; nothing is shipped with PRISM.
//
//   fontPath([{ dir, alias, read }])
//     dir    the directory's fonts.dir text ("count", then "file  XLFD" a line)
//     alias  its fonts.alias text, or null
//     read   (file) => the file's bytes (PCF, gzipped or not), or null
//
// Names are looked up as libXfont's fontdir.c does: lower-cased, the fonts and the aliases of one
// directory in a single table sorted by strcmpn (runs of digits compared as numbers), a pattern with
// `*`/`?` taking the FIRST name of that order it matches; an alias is opened again by what it names,
// across the whole path. The XFontStruct contents follow dix's QueryFont (dixfonts.c): the INK
// metrics where the file has them (glyph.ink, inkMin/inkMax), per_char only when they are not all the
// same, a missing character's all zero; the glyphs are drawn by their bitmap metrics.
import { inflateRaw } from './png.js';

/* PCF (pcf.h): table types and format bits. */
const PCF = { PROPERTIES: 1, ACCELERATORS: 2, METRICS: 4, BITMAPS: 8, INK_METRICS: 16, BDF_ENCODINGS: 32, SWIDTHS: 64,
  GLYPH_NAMES: 128, BDF_ACCELERATORS: 256 };
const COMPRESSED_METRICS = 0x100, ACCEL_W_INKBOUNDS = 0x100, BYTE_MSB = 4, BIT_MSB = 8;

/** A gzip member's contents (RFC 1952), or the bytes themselves when they are not gzipped. */
export function gunzip(bytes) {
  if (bytes.length < 18 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const flags = bytes[3];
  let p = 10;
  if (flags & 4) p += 2 + (bytes[p] | (bytes[p + 1] << 8));
  if (flags & 8) { while (bytes[p]) p++; p++; }
  if (flags & 16) { while (bytes[p]) p++; p++; }
  if (flags & 2) p += 2;
  return inflateRaw(bytes.subarray(p));
}

/**
 * A PCF font: its metrics, encodings, accelerators and properties, glyph bitmaps decoded on demand.
 * glyph(code) -> { lb, rb, w, asc, desc, attr, bits() } or null, code = byte1 << 8 | byte2.
 */
export function parsePCF(input) {
  const b = gunzip(input);
  const le32 = (p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24));
  if (le32(0) !== 0x70636601) throw new Error('not a PCF font');
  const tables = new Map();
  for (let i = 0, n = le32(4); i < n; i++) {
    const at = 8 + i * 16;
    tables.set(le32(at), { format: le32(at + 4), size: le32(at + 8), offset: le32(at + 12) });
  }
  // A table's integers are in the byte order its own format word gives (the word itself is LSB first).
  const open = (type) => {
    const t = tables.get(type);
    if (!t) return null;
    const format = le32(t.offset), msb = !!(format & BYTE_MSB);
    let p = t.offset + 4;
    const r = {
      format,
      i8: () => (b[p++] << 24) >> 24,
      u8: () => b[p++],
      i16: () => { const v = msb ? (b[p] << 8) | b[p + 1] : b[p] | (b[p + 1] << 8); p += 2; return (v << 16) >> 16; },
      i32: () => { const v = msb ? (b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3] : le32(p); p += 4; return v; },
      at: () => p, seek: (q) => { p = q; },
    };
    return r;
  };
  const metric = (r, compressed) => compressed
    ? { lb: r.u8() - 0x80, rb: r.u8() - 0x80, w: r.u8() - 0x80, asc: r.u8() - 0x80, desc: r.u8() - 0x80, attr: 0 }
    : { lb: r.i16(), rb: r.i16(), w: r.i16(), asc: r.i16(), desc: r.i16(), attr: r.i16() & 0xffff };

  const m = open(PCF.METRICS);
  if (!m) throw new Error('PCF: no metrics');
  const compressed = !!(m.format & COMPRESSED_METRICS);
  const metrics = [];
  for (let i = 0, n = compressed ? m.i16() : m.i32(); i < n; i++) metrics.push(metric(m, compressed));
  // The ink metrics, where the file has them: what the server reports (QueryFont), the drawing uses the others.
  const im = open(PCF.INK_METRICS), ink = [];
  if (im) { const c = !!(im.format & COMPRESSED_METRICS); for (let i = 0, n = c ? im.i16() : im.i32(); i < n; i++) ink.push(metric(im, c)); }

  const bm = open(PCF.BITMAPS);
  const bmFormat = bm.format, nb = bm.i32(), offsets = [];
  for (let i = 0; i < nb; i++) offsets.push(bm.i32());
  for (let i = 0; i < 4; i++) bm.i32();
  const bitsAt = bm.at();
  const pad = 1 << (bmFormat & 3), unit = 1 << ((bmFormat >> 4) & 3);
  const bitMsb = !!(bmFormat & BIT_MSB), swap = bitMsb !== !!(bmFormat & BYTE_MSB) ? unit - 1 : 0;

  const e = open(PCF.BDF_ENCODINGS);
  const min2 = e.i16(), max2 = e.i16(), min1 = e.i16(), max1 = e.i16(), defaultChar = e.i16() & 0xffff;
  const cols = max2 - min2 + 1, index = new Int32Array((max1 - min1 + 1) * cols);
  let allExist = true;
  for (let i = 0; i < index.length; i++) {
    const v = e.i16() & 0xffff;
    index[i] = v === 0xffff ? -1 : v;
    if (v === 0xffff) allExist = false;
  }

  // The BDF accelerators when the file has them (their bounds are the glyphs' own metrics), as libXfont.
  const a = open(PCF.BDF_ACCELERATORS) ?? open(PCF.ACCELERATORS);
  const accel = {};
  for (const k of ['noOverlap', 'constantMetrics', 'terminalFont', 'constantWidth', 'inkInside', 'inkMetrics', 'drawDirection', 'padding']) accel[k] = a.u8();
  accel.ascent = a.i32(); accel.descent = a.i32(); accel.maxOverlap = a.i32();
  accel.minBounds = metric(a, false); accel.maxBounds = metric(a, false);
  if (a.format & ACCEL_W_INKBOUNDS) { accel.inkMin = metric(a, false); accel.inkMax = metric(a, false); }

  const props = [];
  const pr = open(PCF.PROPERTIES);
  if (pr) {
    const n = pr.i32(), raw = [];
    for (let i = 0; i < n; i++) raw.push({ name: pr.i32(), isString: pr.u8(), value: pr.i32() });
    if (n & 3) pr.seek(pr.at() + 4 - (n & 3));
    pr.i32();
    const strings = pr.at(), str = (o) => { let s = ''; for (let q = strings + o; b[q]; q++) s += String.fromCharCode(b[q]); return s; };
    for (const p of raw) props.push({ name: str(p.name), value: p.isString ? str(p.value) : p.value });
  }

  const cache = new Map();
  function glyph(code) {
    const b1 = code >> 8, b2 = code & 255;
    if (b1 < min1 || b1 > max1 || b2 < min2 || b2 > max2) return null;
    const gi = index[(b1 - min1) * cols + (b2 - min2)];
    if (gi < 0 || gi >= metrics.length) return null;
    let g = cache.get(gi);
    if (g) return g;
    const mt = metrics[gi];
    g = { ...mt, ink: ink[gi] ?? mt, bits: null };
    // The glyph's ink box, rb - lb wide and asc + desc high, one byte a pixel (1 = ink).
    g.bits = () => {
      if (g.cached) return g.cached;
      const gw = Math.max(0, mt.rb - mt.lb), gh = Math.max(0, mt.asc + mt.desc);
      const bpr = ((((gw + 7) >> 3) + pad - 1) & -pad), out = new Uint8Array(gw * gh), base = bitsAt + offsets[gi];
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
        const byte = b[base + y * bpr + ((x >> 3) ^ swap)];
        out[y * gw + x] = (bitMsb ? byte >> (7 - (x & 7)) : byte >> (x & 7)) & 1;
      }
      return (g.cached = out);
    };
    cache.set(gi, g);
    return g;
  }
  return { min2, max2, min1, max1, defaultChar, allExist, ascent: accel.ascent, descent: accel.descent,
    direction: accel.drawDirection, minBounds: accel.minBounds, maxBounds: accel.maxBounds,
    inkMin: (ink.length && accel.inkMin) || accel.minBounds, inkMax: (ink.length && accel.inkMax) || accel.maxBounds, props, glyph };
}

/* libXfont's strcmpn: a run of digits in both names compares by its length first, i.e. as a number. */
const isDigit = (c) => c >= 48 && c <= 57;
export function strcmpn(s1, s2) {
  let predigits = false;
  for (let i = 0; ; i++) {
    const c1 = i < s1.length ? s1.charCodeAt(i) : 0, c2 = i < s2.length ? s2.charCodeAt(i) : 0;
    if (!c1 && !c2) return 0;
    const digits = isDigit(c1) && isDigit(c2);
    if (digits && !predigits) {
      let j = i;
      while (isDigit(s1.charCodeAt(j)) && isDigit(s2.charCodeAt(j))) j++;
      const d1 = isDigit(s1.charCodeAt(j)), d2 = isDigit(s2.charCodeAt(j));
      if (!d1 && d2) return -1;
      if (d1 && !d2) return 1;
    }
    if (c1 < c2) return -1;
    if (c1 > c2) return 1;
    predigits = digits;
  }
}

/* An XLFD pattern: `*` any run, `?` any one character, compared lower-cased. */
function matcher(pattern) {
  const re = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 's');
  return (s) => re.test(s);
}

/* fonts.alias: `alias name`, either side possibly quoted; `!` starts a comment. */
function parseAliases(text) {
  const out = [];
  let fileNames = false;
  for (const raw of (text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || line[0] === '!') continue;
    const words = [...line.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((w) => (w[1] ?? w[2]).replace(/\\(.)/g, '$1'));
    if (words.length === 1 && words[0] === 'FILE_NAMES_ALIASES') { fileNames = true; continue; }
    if (words.length >= 2) out.push([words[0].toLowerCase(), words[1].toLowerCase()]);
  }
  return { aliases: out, fileNames };
}

/**
 * A font path: open(name) -> a parsed font (with .name, the name it was found by) or null;
 * list(pattern, max) -> the names a pattern matches, in the path's order.
 */
export function fontPath(dirs) {
  const tables = dirs.map((d) => {
    const entries = [];
    const lines = (d.dir ?? '').split('\n').slice(1);
    for (const raw of lines) {
      const m = /^\s*(\S+)\s+(.*\S)\s*$/.exec(raw);
      if (m) entries.push({ name: m[2].toLowerCase(), file: m[1] });
    }
    const { aliases, fileNames } = parseAliases(d.alias);
    for (const [a, target] of aliases) entries.push({ name: a, alias: target });
    if (fileNames) for (const f of entries.filter((x) => x.file)) entries.push({ name: f.file.replace(/\.pcf(\.gz)?$/i, '').toLowerCase(), alias: f.name });
    entries.sort((x, y) => strcmpn(x.name, y.name));
    return { entries, read: d.read };
  });
  const loaded = new Map();
  function find(name) {
    const lower = name.toLowerCase(), wild = /[*?]/.test(lower), match = wild ? matcher(lower) : null;
    for (const t of tables) {
      const e = wild ? t.entries.find((x) => match(x.name)) : t.entries.find((x) => x.name === lower);
      if (e) return { e, t };
    }
    return null;
  }
  function open(name, depth = 0) {
    const hit = find(name);
    if (!hit) return null;
    const { e, t } = hit;
    if (e.alias) return depth < 20 ? open(e.alias, depth + 1) : null;
    const key = `${tables.indexOf(t)}:${e.file}`;
    if (!loaded.has(key)) {
      const bytes = t.read(e.file);
      let font = null;
      try { font = bytes ? parsePCF(bytes) : null; } catch { font = null; }
      if (font) font.name = e.name;
      loaded.set(key, font);
    }
    return loaded.get(key);
  }
  function list(pattern, max = Infinity) {
    const match = matcher(pattern.toLowerCase()), out = [];
    for (const t of tables) for (const e of t.entries) if (out.length < max && match(e.name) && !out.includes(e.name)) out.push(e.name);
    return out;
  }
  return { open, list };
}
