// scanf.js — scanf's engine, written once for the C libraries PRISM and MIRAGE stand in for.
//
// cscanf(src, fmt, options) reads from `src` ({ get() -> a byte or -1, unget(byte) }) as `fmt` says and returns
// { ret, stores }: what scanf returns, and one entry an argument that receives something, in argument order:
//   { int: bits, value }        an integer object of `bits` (value: its bit pattern, a BigInt)
//   { float: 'float'|'double', bits }   the IEEE encoding, a BigInt
//   { bytes, nul }              characters (a string, one char a byte), NUL-terminated or not (%c)
//   { alloc: bytes }            %ms / %m[ / %mc: a string the caller allocates, NUL included, and stores the pointer of
// It knows nothing of guest memory. The numbers go through scan.js (strtol & co. on the characters collected).
//
// Transcribed from glibc 2.36's __vfscanf_internal (stdio-common/vfscanf-internal.c, the narrow-character build, the
// C locale, ISO C99 %a): its `inchar` that keeps answering EOF once it has seen it, its one character pushed back,
// %i's 0x consumed even when no hex digit follows, the floating-point collector (inf, infinity, nan, hex, one
// decimal point, a sign only after the exponent letter), and %n uncounted. Held by tools/gate-libc-scanf.mjs.

import { strtoFloat, strtoInt } from './scan.js';

const SUPPRESS = 1, SHORT = 2, CHAR = 4, LONG = 8, LONGDBL = 16, MALLOC = 32, SIGNED = 64, POINTER = 128, HEX = 256;
const isSpace = (ch) => ch === 32 || (ch >= 9 && ch <= 13);
const isDigit = (ch) => ch >= 48 && ch <= 57;
const isXDigit = (ch) => isDigit(ch) || (ch >= 65 && ch <= 70) || (ch >= 97 && ch <= 102);
const lower = (ch) => (ch >= 65 && ch <= 90 ? ch + 32 : ch);

/**
 * `sizes`: the library's { int, long, llong, size, ptrdiff, intmax, pointer } in bits (glibc's i386 by default).
 * glibc reads %p as a long; `pointer` is what it stores, the same on every glibc and narrower in DOS's small model.
 * `strto`: scan.js's dialect for the numbers. `dialect`: whose scanf ('glibc', 'watcom', 'djgpp').
 */
export function cscanf(src, fmt, { sizes = {}, strto = 'glibc', dialect = 'glibc' } = {}) {
  if (dialect === 'watcom') return watcomScanf(src, fmt, sizes);
  if (dialect === 'djgpp') return djgppScanf(src, fmt, sizes);
  const Z = { int: 32, long: 32, llong: 64, size: 32, ptrdiff: 32, intmax: 64, pointer: 32, ...sizes };
  const needLong = Z.long !== Z.int, needLonglong = Z.llong !== Z.long;
  const stores = [];
  let done = 0, readIn = 0, c = 0, skipSpace = false, f = 0;
  const inchar = () => { if (c === -1) return -1; c = src.get(); if (c !== -1) readIn++; return c; };
  const ungetc = (ch) => { if (ch === -1) return; readIn--; src.unget(ch); };
  const at = (k) => (k < fmt.length ? fmt.charCodeAt(k) : 0);
  const inputError = () => ({ ret: done === 0 ? -1 : done, stores });
  const convError = () => ({ ret: done, stores });
  /** The bits an integer conversion stores into, from its flags. */
  const intBits = (flags) => (flags & LONGDBL ? (needLonglong ? Z.llong : Z.long) : flags & LONG ? (needLong ? Z.long : Z.int)
    : flags & SHORT ? 16 : flags & CHAR ? 8 : Z.int);

  while (f < fmt.length) {
    let fc = at(f++);
    if (fc !== 37) {                                                   // not '%'
      if (isSpace(fc)) { skipSpace = true; continue; }
      inchar();
      if (c === -1) return inputError();
      if (skipSpace) {
        while (isSpace(c)) if (inchar() === -1) return inputError();
        skipSpace = false;
      }
      if (c !== fc) { ungetc(c); return convError(); }
      continue;
    }
    let flags = 0, width = 0;
    const readInt = () => { let n = 0; while (isDigit(at(f))) n = n * 10 + at(f++) - 48; return n; };
    if (isDigit(at(f))) {
      width = readInt();
      if (at(f) === 36) throw new Error('scanf: positional arguments (%n$) are not supported');
    } else {
      for (;;) {
        const ch = at(f);
        if (ch === 42) flags |= SUPPRESS; else if (ch === 39 || ch === 73) { /* ' and I: no grouping, no i18n in C */ } else break;
        f++;
      }
      if (isDigit(at(f))) width = readInt();
    }
    if (width === 0) width = -1;
    switch (String.fromCharCode(at(f++))) {
      case 'h': if (at(f) === 104) { f++; flags |= CHAR; } else flags |= SHORT; break;
      case 'l': if (at(f) === 108) { f++; flags |= LONGDBL | LONG; } else flags |= LONG; break;
      case 'q': case 'L': flags |= LONGDBL | LONG; break;
      case 'm': flags |= MALLOC; if (at(f) === 108) { f++; flags |= LONG; } break;
      case 'z': if (needLonglong && Z.size > Z.long) flags |= LONGDBL; else if (Z.size > Z.int) flags |= LONG; break;
      case 'j': if (needLonglong && Z.intmax > Z.long) flags |= LONGDBL; else if (Z.intmax > Z.int) flags |= LONG; break;
      case 't': if (needLonglong && Z.ptrdiff > Z.long) flags |= LONGDBL; else if (Z.ptrdiff > Z.int) flags |= LONG; break;
      default: f--;                                                    // ('a' is a conversion: ISO C99's scanf)
    }
    if (f >= fmt.length) return convError();
    fc = String.fromCharCode(at(f++));
    if (skipSpace || !'[cCn'.includes(fc)) {
      do { if (c !== -1) inchar(); } while (isSpace(c));
      ungetc(c);
      skipSpace = false;
    }
    const wide = () => { throw new Error(`scanf: %l${fc} (wide characters) is not supported`); };
    const put = (bytes, nul) => stores.push(flags & MALLOC ? { alloc: bytes + (nul ? '\0' : '') } : { bytes, nul });
    let base = 10;
    switch (fc) {
      case '%':
        if (inchar() === -1) return inputError();
        if (c !== 37) { ungetc(c); return convError(); }
        continue;
      case 'n':
        if (!(flags & SUPPRESS)) stores.push({ int: intBits(flags), value: BigInt(readIn) });
        continue;
      case 'c': case 'C': {
        if (fc === 'C' || flags & LONG) wide();
        if (width === -1) width = 1;
        if (inchar() === -1) return inputError();
        let s = '';
        do s += String.fromCharCode(c); while (--width > 0 && inchar() !== -1);
        if (!(flags & SUPPRESS)) { put(s, false); done++; }
        continue;
      }
      case 's': case 'S': {
        if (fc === 'S' || flags & LONG) wide();
        if (inchar() === -1) return inputError();
        let s = '';
        do {
          if (isSpace(c)) { ungetc(c); break; }
          s += String.fromCharCode(c);
        } while ((width <= 0 || --width > 0) && inchar() !== -1);
        if (!(flags & SUPPRESS)) { put(s, true); done++; }
        continue;
      }
      case '[': {
        if (flags & LONG) wide();
        let notIn = 0;
        if (at(f) === 94) { f++; notIn = 1; }
        const set = new Uint8Array(256);
        let ch = at(f);
        if (ch === 93 || ch === 45) { set[ch] = 1; f++; }
        for (;;) {
          ch = at(f++);
          if (ch === 0 || ch === 93) break;
          if (ch === 45 && at(f) !== 0 && at(f) !== 93 && at(f - 2) <= at(f)) { for (let k = at(f - 2); k < at(f); k++) set[k] = 1; }
          else set[ch] = 1;
        }
        if (ch === 0) return convError();
        const now = readIn;
        if (inchar() === -1) return inputError();
        let s = '';
        do {
          if (set[c] === notIn) { ungetc(c); break; }
          s += String.fromCharCode(c);
        } while ((width <= 0 || --width > 0) && inchar() !== -1);
        if (now === readIn) return convError();
        if (!(flags & SUPPRESS)) { put(s, true); done++; }
        continue;
      }
      case 'p':
        base = 16; flags &= ~(SHORT | LONGDBL); if (needLong) flags |= LONG; flags |= POINTER;
        break;
      case 'x': case 'X': base = 16; break;
      case 'o': base = 8; break;
      case 'u': base = 10; break;
      case 'd': base = 10; flags |= SIGNED; break;
      case 'i': base = 0; flags |= SIGNED; break;
      case 'e': case 'E': case 'f': case 'F': case 'g': case 'G': case 'a': case 'A': {
        let buf = '', gotDigit = false, gotDot = false, gotE = false, gotSign = false, exp = 101;   // 'e'
        const add = (ch) => { buf += String.fromCharCode(ch); };
        inchar();
        if (width > 0) --width;
        if (c === -1) return inputError();
        if (c === 45 || c === 43) {
          gotSign = true; add(c);
          if (width === 0 || inchar() === -1) return convError();
          if (width > 0) --width;
        }
        // the letters of nan, inf and infinity, each one read only while the width lasts
        const expect = (ch) => { if (width === 0 || inchar() === -1 || lower(c) !== ch) return false; if (width > 0) --width; add(c); return true; };
        let special = false;
        if (lower(c) === 110) {                                           // n
          add(c);
          if (!expect(97) || !expect(110)) return convError();
          special = true;
        } else if (lower(c) === 105) {                                    // i
          add(c);
          if (!expect(110) || !expect(102)) return convError();
          if (width !== 0 && inchar() !== -1) {
            if (lower(c) === 105) {
              if (width > 0) --width;
              add(c);
              if (!expect(110) || !expect(105) || !expect(116) || !expect(121)) return convError();
            } else ungetc(c);
          }
          special = true;
        }
        if (!special) {
          if (width !== 0 && c === 48) {
            add(c); inchar();
            if (width > 0) --width;
            if (width !== 0 && lower(c) === 120) {
              add(c); flags |= HEX; exp = 112;                           // 'p'
              inchar();
              if (width > 0) --width;
            } else gotDigit = true;
          }
          for (;;) {
            if (isDigit(c)) { add(c); gotDigit = true; }
            else if (!gotE && flags & HEX && isXDigit(c)) { add(c); gotDigit = true; }
            else if (gotE && buf.charCodeAt(buf.length - 1) === exp && (c === 45 || c === 43)) add(c);
            else if (gotDigit && !gotE && lower(c) === exp) { add(exp); gotE = gotDot = true; }
            else if (!gotDot && c === 46) { add(c); gotDot = true; }     // the C locale's decimal point, one character
            else { ungetc(c); break; }
            if (width === 0 || inchar() === -1) break;
            if (width > 0) --width;
          }
          if (buf.length === +gotSign || (flags & HEX && buf.length === 2 + gotSign)) return convError();
        }
        const kind = flags & LONGDBL ? 'long double' : flags & LONG ? 'double' : 'float';
        if (kind === 'long double') throw new Error(`scanf: %L${fc} (long double) is not supported`);
        const r = strtoFloat(buf, 0, kind, strto);
        if (r.end === 0) return convError();
        if (!(flags & SUPPRESS)) { stores.push({ float: kind, bits: r.bits }); done++; }
        continue;
      }
      default:
        return convError();
    }

    // number:
    if (inchar() === -1) return inputError();
    let buf = '';
    const add = (ch) => { buf += String.fromCharCode(ch); };
    if (c === 45 || c === 43) { add(c); if (width > 0) --width; inchar(); }
    if (width !== 0 && c === 48) {
      if (width > 0) --width;
      add(c); inchar();
      if (width !== 0 && lower(c) === 120) {
        if (base === 0) base = 16;
        if (base === 16) { if (width > 0) --width; inchar(); }
      } else if (base === 0) base = 8;
    }
    if (base === 0) base = 10;
    while (c !== -1 && width !== 0) {
      if (base === 16 ? !isXDigit(c) : !isDigit(c) || c - 48 >= base) break;
      add(c);
      if (width > 0) --width;
      inchar();
    }
    if (buf.length === 0 || (buf.length === 1 && (buf === '+' || buf === '-'))) {
      // %p reads "(nil)" as a null pointer
      if (buf.length === 0 && flags & POINTER && (width < 0 || width >= 5) && c === 40
        && lower(inchar()) === 110 && lower(inchar()) === 105 && lower(inchar()) === 108 && inchar() === 41) add(48);
      else { ungetc(c); return convError(); }
    } else ungetc(c);
    const wideN = flags & LONGDBL ? (needLonglong ? Z.llong : Z.long) : Z.long;
    const r = strtoInt(buf, 0, base, wideN, Boolean(flags & SIGNED), strto);
    if (r.end === 0) return convError();
    if (!(flags & SUPPRESS)) {
      const bits = flags & POINTER ? Z.pointer : intBits(flags);
      stores.push({ int: bits, value: BigInt.asUintN(bits, r.value) });
      done++;
    }
  }
  if (skipSpace) { do inchar(); while (isSpace(c)); ungetc(c); }
  return { ret: done, stores };
}

/*
 * Open Watcom 2.0's __scnf (bld/clib/streamio/c/scnf.c, the narrow flat build) over its sscanf's source, which
 * marks the end of input once and for all (eoinp) and never pushes back past it. Not glibc's in many ways, all
 * kept: integers are accumulated digit by digit in a long (wrapping) or an unsigned long long, never through
 * strtol, and %u and %x take a sign; a lone "0x" converts nothing; floats are only [sign] digits [. digits]
 * [e [sign] digits] (no inf, nan or hex) handed to strtod, an "e" without digits failing the conversion; %[ has
 * no ranges and ends at its first ']'; an unknown conversion (%a among them) is skipped and takes no argument;
 * the directive that meets the end of input is the last, bar the %n right after it.
 */
function watcomScanf(src, fmt, sizes) {
  const Z = { int: 32, long: 32, ...sizes };
  const stores = [];
  let eoinp = false, f = 0, charMatch = 0, converted = 0, assigned = 0;
  const cget = () => { if (eoinp) return -1; const c = src.get(); if (c === -1) eoinp = true; return c; };
  const uncget = (c) => src.unget(c);
  const at = (k) => (k < fmt.length ? fmt.charCodeAt(k) : 0);
  let o;                                                              // the current directive's options
  const cgetw = () => { if (o.width-- === 0) return -1; const c = cget(); return eoinp ? -1 : c; };
  const getOpt = () => {
    o = { assign: true, char: false, short: false, long: false, llong: false, width: -1 };
    if (at(f) === 42) { o.assign = false; f++; }
    if (isDigit(at(f))) { let w = 0; while (isDigit(at(f))) w = w * 10 + at(f++) - 48; o.width = w; }
    if (at(f) === 78 || at(f) === 87) f++;                            // N, W: near and far pointers
    switch (String.fromCharCode(at(f))) {
      case 'h': if (at(f + 1) === 104) { o.char = true; f += 2; } else { o.short = true; f++; } break;
      case 'j': o.llong = true; f++; break;
      case 'l': if (at(f + 1) === 108) { o.llong = true; f += 2; break; } o.long = true; f++; break;
      case 'w': o.long = true; f++; break;
      case 'L': o.ldouble = true; f++; break;
      case 'I': if (at(f + 1) === 54 && at(f + 2) === 52) { o.llong = true; f += 3; } break;
      case 'z': case 't': f++; break;                                 // size_t and ptrdiff_t are ints
    }
  };
  const intStore = (bits, v) => stores.push({ int: bits, value: BigInt.asUintN(bits, BigInt(v)) });
  const reportScan = () => {
    if (!o.assign) return;
    intStore(o.char ? 8 : o.short ? 16 : o.long ? Z.long : o.llong ? 64 : Z.int, charMatch);
  };
  const scanWhite = () => {
    let len = 0, c;
    for (;;) { c = cget(); if (!isSpace(c)) break; len++; }
    if (!eoinp) uncget(c);
    return len;
  };
  const scanChar = () => {
    let len = 0, width = o.width === -1 ? 1 : o.width, s = '';
    while (width > 0) { const c = cget(); if (eoinp) break; len++; width--; s += String.fromCharCode(c); }
    if (o.assign) stores.push({ bytes: s, nul: false });
    return len;
  };
  const scanString = () => {
    if (o.long) throw new Error('scanf: %ls (wide characters) is not supported');
    let len = 0, c, s = '';
    for (;;) { c = cget(); if (!isSpace(c)) break; len++; }
    if (eoinp) len = 0;
    else if (o.width-- === 0) uncget(c);
    else {
      let more = true;
      do {
        len++; s += String.fromCharCode(c);
        if ((c = cgetw()) === -1) { more = false; break; }
      } while (!isSpace(c));
      if (more) uncget(c);
    }
    if (o.assign) stores.push(len > 0 ? { bytes: s, nul: true } : { bytes: '', nul: false, untouched: true });
    return len;
  };
  const scanArb = () => {
    const not = at(f) === 94;
    if (not) f++;
    const set = new Uint8Array(256);
    for (let c; (c = at(f)) !== 0;) { f++; if (c === 93) break; set[c] = 1; }
    let len = 0, s = '';
    for (let width = o.width >>> 0; width > 0; --width) {
      const c = cget();
      if (eoinp) break;
      if ((set[c] === 0) !== not) { uncget(c); break; }
      s += String.fromCharCode(c); len++;
    }
    if (o.assign) stores.push(len > 0 ? { bytes: s, nul: true } : { bytes: '', nul: false, untouched: true });
    return len;
  };
  const scanFloat = () => {
    if (o.short) throw new Error('scanf: %hf (Watcom fixed point) is not supported');
    let buf = '', len = 0, pref = 0, c, digit = false;
    const add = (ch) => { buf += String.fromCharCode(ch); };
    body: {
      for (;;) { c = cget(); if (!isSpace(c)) break; pref++; }
      if (eoinp) break body;
      if (o.width-- === 0) { uncget(c); break body; }
      if (c === 43 || c === 45) { add(c); pref++; if ((c = cgetw()) === -1) break body; }
      if (!isDigit(c) && c !== 46) { uncget(c); break body; }
      if (isDigit(c)) {
        digit = true;
        do { add(c); len++; if ((c = cgetw()) === -1) break body; } while (isDigit(c));
      }
      if (c === 46) {
        add(c); len++;
        if ((c = cgetw()) === -1) break body;
        if (!digit && !isDigit(c)) { uncget(c); break body; }
        while (isDigit(c)) { add(c); len++; if ((c = cgetw()) === -1) break; }
        if (c === -1) break body;
      }
      if (c === 101 || c === 69) {
        add(c); len++;
        if ((c = cgetw()) === -1) break body;
        if (c === 43 || c === 45) { add(c); len++; if ((c = cgetw()) === -1) break body; }
        if (!isDigit(c)) len = 0;
        else do { add(c); len++; if ((c = cgetw()) === -1) break body; } while (isDigit(c));
      }
      uncget(c);
    }
    if (len > 0) {
      len += pref;
      if (o.assign) {
        const kind = o.long || o.ldouble ? 'double' : 'float';         // long double is a double
        stores.push({ float: kind, bits: strtoFloat(buf, 0, kind, 'watcom').bits });
      }
    }
    return len;
  };
  const scanInt = (base, signed) => {
    let len = 0, pref = 0, c, minus = false, value = 0, big = 0n;
    body: {
      for (;;) { c = cget(); if (!isSpace(c)) break; pref++; }
      if (eoinp) break body;
      if (o.width-- === 0) { uncget(c); break body; }
      if (signed && (c === 45 || c === 43)) { minus = c === 45; pref++; if ((c = cgetw()) === -1) break body; }
      if ((base === 0 || base === 16) && c === 48) {
        len = 1;
        if ((c = cgetw()) === -1) break body;
        if (c === 120 || c === 88) { len = 0; pref += 2; base = 16; if ((c = cgetw()) === -1) break body; }
        else if (base === 0) base = 8;
      } else if (base === 0) base = 10;
      const radix = (ch) => (isDigit(ch) ? ch - 48 : lower(ch) >= 97 && lower(ch) <= 102 ? lower(ch) - 87 : 16);
      for (;;) {
        const d = radix(c);
        if (d >= base) break;
        if (o.llong) big = BigInt.asUintN(64, big * BigInt(base) + BigInt(d)); else value = (Math.imul(value, base) + d) | 0;
        len++;
        if ((c = cgetw()) === -1) break body;
      }
      uncget(c);
    }
    if (len > 0) {
      len += pref;
      if (o.assign) {
        if (o.llong) stores.push({ int: 64, value: BigInt.asUintN(64, minus ? -big : big) });
        else intStore(o.char ? 8 : o.short ? 16 : o.long ? Z.long : Z.int, minus ? -value | 0 : value);
      }
    }
    return len;
  };

  while (f < fmt.length) {
    const fc = at(f++);
    if (isSpace(fc)) charMatch += scanWhite();
    else if (fc !== 37) {
      const c = cget();
      if (c !== fc) { if (!eoinp) uncget(c); break; }
      charMatch++;
    } else {
      getOpt();
      const conv = f < fmt.length ? String.fromCharCode(at(f++)) : '';
      const scan = { d: () => scanInt(10, true), i: () => scanInt(0, true), o: () => scanInt(8, true), u: () => scanInt(10, true),
        p: () => scanInt(16, true), x: () => scanInt(16, true), X: () => scanInt(16, true), s: scanString, S: () => { o.long = true; return scanString(); },
        '[': scanArb, c: scanChar, C: scanChar }[conv] ?? ('eEfFgG'.includes(conv) && conv ? scanFloat : null);
      if (scan) {
        const n = scan();
        if (n > 0) { charMatch += n; converted++; if (o.assign) assigned++; } else break;
      } else if (conv === 'n') reportScan();
      else if (conv === '%') {
        const c = cget();
        if (c !== 37) { if (!eoinp) uncget(c); break; }
        charMatch++;
      }
    }
    if (eoinp) {
      while (at(f) === 37) {
        f++; getOpt();
        if (at(f) === 110) { f++; reportScan(); } else break;
      }
      break;
    }
  }
  for (let k = stores.length - 1; k >= 0; k--) if (stores[k].untouched) stores.splice(k, 1);
  return { ret: converted === 0 && eoinp ? -1 : assigned, stores };
}

/*
 * DJGPP 2.05's _doscan (src/libc/ansi/stdio/doscan.c). One loop reads every number: a sign, then digits of the
 * conversion's base, '.' (any number of them) and one e[sign] for the floating ones, a 0x prefix for %i %x %a at
 * the second position; whatever it gathered is stored, so "0x" is a 0 and "1e" a 1. %a is read in base 16 and
 * handed to atof, so "1e5" is 100000. Floats go through atof, a double, then to float. The width counts the
 * sign. %[ ranges run from the character before the '-' to the one after it, both kept; upper-case conversions
 * are lower-case ones (%D %U %I %O a long). The character count is kept as doscan.c keeps it.
 */
function djgppScanf(src, fmt, sizes) {
  const Z = { int: 32, long: 32, ...sizes };
  const stores = [];
  const getc = () => src.get(), ungetc = (c) => src.unget(c);
  const at = (k) => (k < fmt.length ? fmt.charCodeAt(k) : 0);
  const DEFAULT_WIDTH = 30000, CHAR = 0, SHORT = 1, REGULAR = 2, LONG = 4, LONGDOUBLE = 8;
  const isFmtSpace = (c) => c === 32 || (c >= 9 && c <= 13);
  const stop = new Uint8Array(256);                                   // _sctab's STP bits; static in doscan.c
  let nchars = 0, nmatch = 0, fileended = 0, suppressed = 0, f = 0;
  const bitsOf = (size) => (size === CHAR ? 8 : size === SHORT ? 16 : size === LONG ? Z.long : size === LONGDOUBLE ? 64 : Z.int);
  const getccl = () => {
    let t = 0;
    if (at(f) === 94) { t = 1; f++; }
    stop.fill(t ? 0 : 1);
    let c = at(f);
    if (c === 93 || c === 45) { stop[c] = t; f++; }
    for (;;) {
      c = at(f++);
      if (c === 93) return;
      if (c === 0) { f--; return; }
      if (c === 45 && at(f) !== 93 && at(f - 2) < at(f)) { for (let k = at(f - 2) + 1; k < at(f); k++) stop[k & 0xff] = t; }
      else stop[c & 0xff] = t;
    }
  };
  const instr = (assign, type, len) => {
    fileended = 0;
    if (type === 'c' && len === DEFAULT_WIDTH) len = 1;
    let ch, start, matched = false, out = '';
    do { start = nchars++; ch = getc(); } while (ch !== -1 && type === 's' && isSpace(ch));
    const stops = (c) => (type === 'c' ? false : type === '[' ? stop[c & 0xff] === 1 : isSpace(c));
    while (ch !== -1 && !stops(ch)) {
      matched = true;
      out += String.fromCharCode(ch);
      if (--len < 1) break;
      ch = getc(); nchars++;
    }
    if (ch !== -1) { if (len > 0) { ungetc(ch); nchars--; } } else { nchars--; fileended = 1; }
    if (!matched) return false;
    if (assign) stores.push({ bytes: out, nul: type !== 'c' });
    return true;
  };
  const innum = (assign, type, len, size) => {
    if (type === 'c' || type === 's' || type === '[') return instr(assign, type, len);
    const float = 'aefg'.includes(type);
    let base = type === 'o' ? 8 : type === 'x' || type === 'p' || type === 'a' ? 16 : 10;
    let np = '', lcval = 0n, ndigit = 0, expseen = false, neg = false, c, cpos = 0;
    do { nchars++; c = getc(); } while (c !== -1 && isSpace(c));
    if (c === -1) nchars--;
    if (c === 45) { neg = true; np += '-'; c = getc(); nchars++; len--; }
    else if (c === 43) { len--; c = getc(); nchars++; }
    const isHex = (ch) => (ch >= 97 && ch <= 102) || (ch >= 65 && ch <= 70);
    for (;;) {
      if (--len < 0) break;
      cpos++;
      if (c === 48 && cpos === 1 && type === 'i') base = 8;
      if ((c === 120 || c === 88) && 'aix'.includes(type) && cpos === 2 && lcval === 0n) base = 16;
      else if ((c !== -1 && isDigit(c) && c - 48 < base) || (base === 16 && isHex(c))) {
        ndigit++;
        lcval = BigInt.asIntN(64, lcval * BigInt(base) + BigInt(isDigit(c) ? c - 48 : lower(c) - 87));
      } else if (c === 46) {
        if (!float || base === 8) break;
        ndigit++;
      } else if ((c === 101 || c === 69) && !expseen) {
        if (!float || base === 8 || ndigit === 0) break;
        expseen = true;
        np += String.fromCharCode(c);
        c = getc(); nchars++;
        if (c !== 43 && c !== 45 && !isDigit(c)) break;
      } else break;
      np += String.fromCharCode(c & 0xff);
      c = getc(); nchars++;
    }
    if (neg) lcval = BigInt.asIntN(64, -lcval);
    if (c !== -1) { ungetc(c); fileended = 0; } else fileended = 1;
    nchars--;
    if (np === '' || (neg && np === '-')) return false;
    if (!assign) return true;
    if (float) {
      if (size === LONGDOUBLE) throw new Error('scanf: %Lf (long double) is not supported');
      const d = strtoFloat(np, 0, 'double', 'djgpp').bits;
      if (size === LONG) stores.push({ float: 'double', bits: d });
      else {
        const v = new DataView(new ArrayBuffer(8));
        v.setBigUint64(0, d); v.setFloat32(0, v.getFloat64(0));
        stores.push({ float: 'float', bits: BigInt(v.getUint32(0)) });
      }
    } else {
      const bits = bitsOf(size);
      stores.push({ int: bits, value: BigInt.asUintN(bits, lcval) });
    }
    return true;
  };
  for (;;) {
    let ch = at(f++);
    if (f > fmt.length) return { ret: nmatch, stores };
    if (ch === 37 && at(f) !== 37) {
      ch = at(f++);
      const assign = ch !== 42;
      if (!assign) ch = at(f++);
      let n = 0;
      while (isDigit(ch)) { n = n * 10 + ch - 48; ch = at(f++); }
      if (ch === 36) throw new Error('scanf: positional arguments (%n$) are not supported');
      const len = n === 0 ? DEFAULT_WIDTH : n;
      let size = REGULAR;
      const next = () => { ch = at(f++); };
      if (ch === 108) { size = LONG; next(); if (ch === 108) { size = LONGDOUBLE; next(); } }
      else if (ch === 104) { size = SHORT; next(); if (ch === 104) { size = CHAR; next(); } }
      else if (ch === 76 || ch === 106) { size = LONGDOUBLE; next(); }
      else if (ch === 122) { size = LONG; next(); }
      else if (ch === 116) { size = REGULAR; next(); }
      else if (ch === 109) throw new Error('scanf: %m (allocation) is not supported in the DJGPP dialect');
      else if (ch === 91) getccl();
      if (ch >= 65 && ch <= 90) {
        ch += 32;
        if ('diou'.includes(String.fromCharCode(ch))) size = size === LONG ? LONGDOUBLE : size !== LONGDOUBLE ? LONG : size;
      }
      if (ch === 0) return { ret: -1, stores };
      const type = String.fromCharCode(ch);
      if (type === 'n') { if (assign) stores.push({ int: bitsOf(size), value: BigInt.asUintN(bitsOf(size), BigInt(nchars)) }); continue; }
      if (innum(assign, type, len, size)) { if (assign) nmatch++; else suppressed = 1; continue; }
      return { ret: fileended && !nmatch && !suppressed ? -1 : nmatch, stores };
    }
    if (ch === 37) f++;                                               // %%: a literal '%'
    else if (isFmtSpace(ch)) {
      let c1;
      while ((nchars++, c1 = getc()) !== -1 && isSpace(c1));
      if (c1 !== -1) ungetc(c1);
      nchars--;
      continue;
    }
    const c1 = getc();
    if (c1 !== -1) nchars++;
    if (c1 !== ch) {
      if (c1 === -1) return { ret: nmatch || suppressed ? nmatch : -1, stores };
      ungetc(c1); nchars--;
      return { ret: nmatch, stores };
    }
  }
}
