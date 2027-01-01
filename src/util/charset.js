// charset.js — the ONE place that knows how a C literal's text becomes values.
//
// It exists because the same logic was needed in three unrelated files — the `#if` evaluator (for a
// character constant), the parser (to size `char s[] = "…"`), and the emitter (to lay the bytes into
// memory) — and three copies disagreed about wide literals, which is exactly how `sizeof(L"Ä")`
// came out as 12 instead of 8.
//
// Source text is handled as BYTES. gcc's default input charset is UTF-8, but a narrow literal copies
// the bytes through untouched and a real source file need not even be valid UTF-8 (gcc's
// 20000227-1.c embeds a raw 0xFF). Callers therefore read files as 'latin1', one char per byte.

/** Is this literal token wide (`L"…"` / `L'x'`)? */
export const isWideLiteral = (text) => text[0] === 'L';
/** The encoding prefix of a literal token: '', 'L', or C11's and C++11's 'u8', 'u', 'U'. */
export const literalPrefix = (text) => /^(u8|u|U|L)?/.exec(text)[0];
/**
 * The width in bytes of one element of a literal with this prefix: u8 and none are bytes, u is UTF-16 (char16_t),
 * U and L four (char32_t, and wchar_t on i386).
 */
export const prefixWidth = (prefix) => (prefix === 'u' ? 2 : prefix === 'U' || prefix === 'L' ? 4 : 1);
/**
 * The element width of adjacent literals concatenated: the widest of their prefixes, which every part is then
 * encoded at -- `L"a" "b"` is one wide string (C99 6.4.5p4).
 */
export const stringWidth = (parts) => Math.max(1, ...parts.map((p) => prefixWidth(literalPrefix(p.v ?? p))));

const SIMPLE = {
  n: 10, t: 9, r: 13, f: 12, v: 11, b: 8, a: 7,
  '\\': 92, "'": 39, '"': 34, '?': 63, e: 27,
};

/**
 * The units a literal's contents denote, escapes resolved. For a narrow literal these are BYTES; for
 * a wide one they are wchar_t values, which means the UTF-8 the source carries has to be decoded.
 */
export function literalUnits(text, forceWide = false) {
  // forceWide: the width the literal is encoded at, or true for four (a wide concatenation).
  const width = forceWide === true ? 4 : Math.max(Number(forceWide) || 1, prefixWidth(literalPrefix(text)));
  const wide = width > 1;
  let s = text.slice(literalPrefix(text).length);      // the prefix goes BEFORE the quotes are stripped
  s = s.slice(1, -1);

  const out = [];
  for (let i = 0; i < s.length;) {
    if (s[i] !== '\\') {
      const cp = s.codePointAt(i);
      // A char below 256 is already one source byte and passes through; only a caller that handed
      // us decoded Unicode (above 255) needs encoding.
      if (cp < 256) { out.push(cp); i += 1; continue; }
      for (const b of new TextEncoder().encode(String.fromCodePoint(cp))) out.push(b);
      i += String.fromCodePoint(cp).length;
      continue;
    }
    i++;
    const c = s[i];
    if (c >= '0' && c <= '7') {
      let o = '';
      while (i < s.length && o.length < 3 && s[i] >= '0' && s[i] <= '7') o += s[i++];
      out.push(parseInt(o, 8) & 0xff);
      continue;
    }
    if (c === 'x') {
      i++;
      let h = '';
      while (i < s.length && /[0-9a-fA-F]/.test(s[i])) h += s[i++];
      out.push(parseInt(h, 16) & 0xff);
      continue;
    }
    // A universal character name, \u and four hex digits or \U and eight (C99 6.4.3): the character, in UTF-8 --
    // gcc's execution character set -- which a wide literal then decodes to its code point.
    if ((c === 'u' || c === 'U') && /^[0-9a-fA-F]+$/.test(s.slice(i + 1, i + (c === 'u' ? 5 : 9))) && s.length >= i + (c === 'u' ? 5 : 9)) {
      const n = c === 'u' ? 4 : 8;
      for (const byte of new TextEncoder().encode(String.fromCodePoint(parseInt(s.slice(i + 1, i + 1 + n), 16)))) out.push(byte);
      i += 1 + n;
      continue;
    }
    if (c in SIMPLE) { out.push(SIMPLE[c]); i++; continue; }
    out.push(s.charCodeAt(i)); i++;             // an unknown escape denotes the character itself
  }

  if (!wide) return out;
  const points = widenUtf8(out);
  // char16_t: a code point past the BMP is a surrogate pair (C11 7.28, C++11 2.14.5/9).
  return width === 2 ? points.flatMap((c) => (c > 0xffff ? [0xd800 + ((c - 0x10000) >> 10), 0xdc00 + ((c - 0x10000) & 0x3ff)] : [c])) : points;
}

/**
 * Decode bytes to code points when they form valid UTF-8, and leave them alone otherwise. The
 * fallback matters: a caller that already supplied code points has nothing to decode, and an
 * invalid sequence must pass through rather than become U+FFFD.
 */
export function widenUtf8(units) {
  if (units.every(u => u < 0x80)) return units;
  try {
    const text = new TextDecoder('utf-8', { fatal: true })
      .decode(Uint8Array.from(units.map(u => u & 0xff)));
    return [...text].map(c => c.codePointAt(0));
  } catch {
    return units;
  }
}

/** The byte image of a literal, with wchar_t widened to four little-endian bytes. */
export function literalBytes(text, forceWide = false) {
  const elem = forceWide === true ? 4 : Math.max(Number(forceWide) || 1, prefixWidth(literalPrefix(text)));
  const wide = elem > 1;
  const units = literalUnits(text, elem);
  if (!wide) return { bytes: units, wide, elem: 1, count: units.length };
  const bytes = [];
  for (const u of units) { bytes.push(u & 0xff, (u >>> 8) & 0xff); if (elem === 4) bytes.push((u >>> 16) & 0xff, (u >>> 24) & 0xff); }
  return { bytes, wide, elem, count: units.length };
}

/** The value of a character constant. Narrow chars are signed on i386. */
export function charConstValue(text) {
  const wide = prefixWidth(literalPrefix(text)) > 1;
  const units = literalUnits(text);
  if (units.length === 0) throw new Error('empty character constant');
  if (wide) return BigInt(units[units.length - 1]);
  if (units.length === 1) {
    const b = units[0] & 0xff;
    return BigInt(b >= 0x80 ? b - 0x100 : b);
  }
  // A multi-character constant packs big-endian into an int, which is what gcc does.
  let v = 0n;
  for (const c of units.slice(-4)) v = (v << 8n) | BigInt(c & 0xff);
  return BigInt.asIntN(32, v);
}
