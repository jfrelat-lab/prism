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
import { xMul, xDiv, xOf, xExp, borlandPow10 } from './format.js';

const SUPPRESS = 1, SHORT = 2, CHAR = 4, LONG = 8, LONGDBL = 16, MALLOC = 32, SIGNED = 64, POINTER = 128, HEX = 256;
const isSpace = (ch) => ch === 32 || (ch >= 9 && ch <= 13);
const isDigit = (ch) => ch >= 48 && ch <= 57;
const isXDigit = (ch) => isDigit(ch) || (ch >= 65 && ch <= 70) || (ch >= 97 && ch <= 102);
const lower = (ch) => (ch >= 65 && ch <= 90 ? ch + 32 : ch);

/**
 * `sizes`: the library's { int, long, llong, size, ptrdiff, intmax, pointer } in bits (glibc's i386 by default).
 * glibc reads %p as a long; `pointer` is what it stores, the same on every glibc and narrower in DOS's small model.
 * `strto`: scan.js's dialect for the numbers. `dialect`: whose scanf ('glibc', 'watcom', 'djgpp', 'borland').
 */
export function cscanf(src, fmt, { sizes = {}, strto = 'glibc', dialect = 'glibc' } = {}) {
  if (dialect === 'watcom') return watcomScanf(src, fmt, sizes);
  if (dialect === 'djgpp') return djgppScanf(src, fmt, sizes);
  if (dialect === 'borland') return borlandScanf(src, fmt, sizes);
  if (dialect === 'msvcrt') return msvcScanf(src, fmt, sizes);
  if (dialect === 'ucrt') return ucrtScanf(src, fmt);
  if (dialect === 'apple') return appleScanf(src, fmt, sizes);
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

/*
 * Borland C++ 3.1's scanf, disassembled from CL.LIB's SCANNER (__scanner), SCANTOL (__scantol) and MATHL.LIB's
 * SCANTOD (__scantod, __scanrslt) and LDTRUNC (__LDTRUNC). sscanf's source moves its pointer on every read, the
 * end included, and back on every push-back, EOF included; `past` keeps that count beyond the end.
 *   - The conversion letters come from a 128-entry class table: %D %U %I %O are longs, %F and %N far and near
 *     modifiers, %E %G floats; no hh, ll, j, z, t, a; an unknown letter ends the scan with the count so far.
 *   - Integers: __scantol accumulates an unsigned 32-bit value and saturates to 0x7fffffff or 0x80000000 on
 *     overflow (the digit that overflowed is consumed); "0x" with nothing after is a 0; a sign then the end
 *     of input is an end-of-input failure. They are stored as 16 bits, 32 with l.
 *   - Floats: up to 18 significant digits in a 64-bit integer, the decimal exponent applied by one x87 multiply or
 *     divide by __POW10's 10^n, then __LDTRUNC: a double beyond DBL_MAX is DBL_MAX, a float inf; at the top
 *     exponent rounded toward zero; below the smallest subnormal 0. "+INF", "-NAN" only, upper case, after a sign.
 *   - %c that meets the end returns EOF (what it read stays stored); %[ matching nothing stores "" and goes on;
 *     %p reads at most four hex digits, seg:off, the segment otherwise DS (`sizes.ds`).
 *   CM.LIB's SCANNER (the medium model, `sizes.pointer` 16) differs only in starting with near pointers.
 */
const BORLAND_CLASS = [
  0, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
  1, 2, 2, 2, 2, 3, 2, 2, 2, 2, 4, 2, 2, 2, 2, 2, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 2, 2, 2, 2, 2, 2,
  2, 2, 2, 2, 7, 10, 21, 10, 12, 9, 2, 2, 11, 2, 20, 14, 2, 2, 2, 2, 2, 8, 2, 2, 18, 2, 2, 16, 2, 16, 2, 2,
  2, 2, 2, 6, 7, 10, 10, 10, 12, 9, 2, 2, 13, 2, 17, 14, 19, 2, 2, 15, 2, 8, 2, 2, 18, 2, 2, 2, 2, 2, 2, 2,
];
const bSpace = (c) => c >= 0 && c < 0x80 && BORLAND_CLASS[c] === 1;      // _ctype's _IS_SP: the same six
const s16 = (v) => ((v & 0xffff) ^ 0x8000) - 0x8000;

function borlandScanf(src, fmt, sizes) {
  const Z = { int: 16, long: 32, pointer: 32, ds: 0, ...sizes };
  const stores = [];
  let past = 0, count = 0, nchars = 0, f = 0;
  const get = () => { if (past) { past++; return -1; } const c = src.get(); if (c === -1) past++; return c; };
  const unget = () => { if (past) past--; else src.unget(); };
  const at = (k) => (k < fmt.length ? fmt.charCodeAt(k) : 0);
  const eofExit = () => ({ ret: count === 0 ? -1 : count, stores });
  const done = () => ({ ret: count, stores });
  const int = (bits, v) => stores.push({ int: bits, value: BigInt.asUintN(bits, BigInt(v)) });

  // __scantol: { value (32 bits), status: -1 end of input, 0 no number, 1, 2 overflow }
  const scantol = (base, width) => {
    let c, neg = false;
    const fail = (status) => { unget(c); nchars--; return { value: 0, status }; };
    for (;;) { nchars++; c = get(); if (c < 0) return fail(-1); if (!bSpace(c)) break; }
    if (--width < 0) return fail(0);
    if (c === 43 || c === 45) {
      neg = c === 45;
      if (--width < 0) return fail(0);
      nchars++; c = get();
      if (c < 0) return fail(-1);
    }
    const digit = (ch) => {
      let b = (ch & 0xff) - 0x30;
      if (b < 0) return -1;
      if (b > 9) { b = b <= 0x2a ? b - 7 : b - 0x27; if (b <= 9) return -1; }
      return b < base ? b : -1;
    };
    let v = 0;
    const finish = () => ({ value: neg ? -v | 0 : v | 0, status: 1 });
    let next;                                                         // 'read' a new character, or 'have' one
    if (base === 0) {
      base = 10;
      if ((c & 0xff) !== 48) next = 'first';
      else {
        if (--width < 0) return finish();
        nchars++; c = get(); base = 8;
        if ((c & 0xff) === 120 || (c & 0xff) === 88) { base = 16; next = 'read'; } else next = 'have';
      }
    } else {
      if (base > 36 || base < 2) return fail(0);
      if ((c & 0xff) !== 48) next = 'first';
      else if (base !== 16) next = 'read';
      else {
        if (--width < 0) return finish();
        nchars++; c = get();
        next = (c & 0xff) === 120 || (c & 0xff) === 88 ? 'read' : 'have';
      }
    }
    if (next === 'first') { const d = digit(c); if (d < 0) return fail(0); v = d; next = 'read'; }
    for (;;) {
      if (next === 'read') { if (--width < 0) return finish(); nchars++; c = get(); }
      next = 'read';
      const d = digit(c);
      if (d < 0) { unget(c); nchars--; return finish(); }
      const w = v * base + d;
      if (w > 0xffffffff) return { value: neg ? 0x80000000 | 0 : 0x7fffffff, status: 2 };
      v = w >>> 0;
    }
  };

  // __scantod: { x (an 80-bit {m, e}, 'inf' or 'nan', null for zero), neg, status }
  const scantod = (width) => {
    let c, neg = false, first = true, signseen = false, expneg = false, expover = 0, status = 1;
    let mant = 0n, si = null, di = -2;
    const fail = (st) => { if (width >= 0) { unget(c); nchars--; } return { x: null, neg, status: st }; };
    for (;;) { nchars++; c = get(); if (c < 0) return fail(-1); if (!bSpace(c)) break; }
    // the mantissa, as SCANTOD jumps: 'start' (the first character), 'read' (one more), 'digit' (look at it)
    let al = c & 0xff, fakeE = false, step = 'start';
    const word = (letters, value) => {
      for (const L of letters) {
        nchars++; c = get();
        if (--width < 0 || (c & 0xff) !== L) return fail(0);
      }
      return { x: value, neg, status: 1 };
    };
    for (;;) {
      if (step === 'start' || step === 'read') {
        if (--width < 0) { fakeE = true; break; }              // as if an 'e': nothing is pushed back
        if (step === 'read') {
          nchars++; c = get(); al = c & 0xff;
          if (first && signseen) { if (al === 73) return word([78, 70], 'inf'); if (al === 78) return word([65, 78], 'nan'); }
        } else if (al === 43 || al === 45) { neg = al === 45; signseen = true; step = 'read'; continue; }
        step = 'digit';
        continue;
      }
      first = false;
      step = 'read';
      if (al === 46) { if (si !== null) break; si = di > 0 ? di : 0; continue; }
      if (al < 48 || al > 57) break;
      const d = al - 48;
      if (++di > 0) { if (di <= 18) mant = mant * 10n + BigInt(d); continue; }
      mant = BigInt(d); di = 1;
      if (d === 0) { di = -1; if (si !== null) si--; }
    }
    if (di === -2) return fail(0);
    if (si === null) si = di;
    const ndig = di, point = si;
    let e10 = 0;
    if (fakeE || al === 101 || al === 69) {
      exp: {
        if (--width < 0) break exp;
        nchars++; c = get();
        let ch = c & 0xff;
        if (ch === 43 || ch === 45) {
          if (ch === 45) expneg = true;
          if (--width < 0) break exp;
          nchars++; c = get(); ch = c & 0xff;
        }
        for (;;) {
          if (ch > 57 || ch < 48) { unget(c); nchars--; break exp; }
          e10 = (e10 * 10 + ch - 48) & 0xffff;
          if (s16(e10) > 0x1344) { e10 = 0; expover = 1; }
          if (--width < 0) break exp;
          nchars++; c = get(); ch = c & 0xff;
        }
      }
    } else { unget(c); nchars--; }
    if (expneg) { e10 = -e10; expover = -expover; }
    if (ndig < 0) return { x: null, neg, status };
    if (expover === 1) return { x: 'max', neg, status: 2 };
    if (expover === -1) return { x: null, neg, status: 2 };
    const bx = Math.min(ndig, 18);
    const k = s16(s16(e10) + s16(point - bx));
    let x = xOf(mant);
    if (k !== 0) {
      const n = Math.abs(k);
      if (n > 4932) x = k < 0 ? null : 'inf';
      else { const p = borlandPow10(n); x = k < 0 ? xDiv(x, p) : xMul(x, p); if (xExp(x) > 0x7ffe) x = 'inf'; }
    }
    return { x, neg, status };
  };
  // __scanrslt through __LDTRUNC, into a float or a double
  const scanrslt = (r, kind) => {
    const F = kind === 'double' ? { p: 53, bias: 1023, top: 0x43fe, low: 0x3bcd, max: 0x7fefffffffffffffn, inf: 0x7ff0000000000000n, nan: 0x7ff8000000000000n, w: 64n }
      : { p: 24, bias: 127, top: 0x407e, low: 0x3f6a, max: 0x7f800000n, inf: 0x7f800000n, nan: 0x7fc00000n, w: 32n };
    const sign = r.neg ? 1n << (F.w - 1n) : 0n;
    let bits;
    if (r.x === null) bits = 0n;
    else if (r.x === 'inf') bits = F.inf;
    else if (r.x === 'nan') bits = F.nan;
    else {
      const x = r.x === 'max' ? { m: (1n << 64n) - 1n, e: 0x7ffe - 0x3fff - 63 } : r.x, dx = xExp(x);
      if (dx > F.top) bits = F.max;
      else if (dx < F.low) bits = 0n;
      else bits = x87Store(x, F, dx === F.top);
    }
    stores.push({ float: kind, bits: bits | sign });
  };
  const hex4 = (width) => {
    let dx = 0, cl = 4, c;
    for (;;) {
      width.w = s16(width.w - 1);
      if (width.w < 0) { c = 0; break; }
      nchars++; c = get();
      if (c <= 0) break;
      if (--cl < 0) break;
      let ch = (c & 0xff) - 0x30;
      if (ch < 0) break;
      if (ch >= 10) { ch -= 0x11; if (ch < 0) break; if (ch >= 6) { ch -= 0x20; if (ch < 0 || ch >= 6) break; } ch += 10; }
      dx = ((dx << 4) + ch) & 0xffff;
    }
    return { dx, c, none: cl === 4 };
  };
  const skipws = () => {
    for (;;) { nchars++; const c = get(); if (c <= 0) return c; if (!bSpace(c)) return c; }
  };

  for (;;) {
    let ch = at(f++);
    if (f > fmt.length || ch === 0) return done();
    if (ch !== 37) {
      nchars++;
      let c = get();
      if (c < 0) return eofExit();
      if (bSpace(ch)) {
        while (bSpace(c)) { nchars++; c = get(); if (c <= 0) return eofExit(); }
        unget(c); nchars--;
        continue;
      }
      if ((c & 0xff) === ch) continue;
      unget(c); nchars--;
      return done();
    }
    let width = 0xffff, flags = Z.pointer === 16 ? 0 : 0x20, fin = false;   // CL.LIB's far, CM.LIB's near
    const SUP = 1, SHORT = 2, LONG = 4, LDBL = 8, NEG = 0x10, FAR = 0x20;
    const sup = () => flags & SUP;
    while (!fin) {
      ch = at(f++);
      if (ch >= 0x80) return done();
      const cls = BORLAND_CLASS[ch];
      switch (cls) {
        case 0: case 1: case 2: return done();
        case 3: {
          nchars++; const c = get();
          if (c < 0) return eofExit();
          if ((c & 0xff) !== 37) { unget(c); nchars--; return done(); }
          fin = true; break;
        }
        case 4: flags |= SUP; break;
        case 5: width = width & 0x8000 ? ch - 48 : (width * 10 + ch - 48) & 0xffff; break;
        case 11: flags |= LDBL; break;
        case 12: flags |= SHORT; break;
        case 13: flags |= LONG; break;
        case 20: flags &= ~FAR; break;
        case 21: flags |= FAR; break;
        case 17:
          if (sup()) break;
          int(flags & LONG ? 32 : 16, nchars);
          fin = true; break;
        case 7: case 8: case 9: case 14: case 18: {
          const base = { 7: 10, 8: 10, 9: 0, 14: 8, 18: 16 }[cls];
          if (!(ch & 0x20) && ch !== 88) flags |= LONG;
          const r = scantol(base, width & 0x7fff);
          if (r.status > 0) { if (!sup()) { count++; int(flags & LONG ? 32 : 16, r.value); } fin = true; break; }
          return r.status < 0 ? eofExit() : done();
        }
        case 19: {
          let c = skipws();
          if (c < 0) return eofExit();
          unget(c); nchars--;
          const w = { w: width & 0x7fff };
          const a = hex4(w);
          if (a.none) return eofExit();
          let off = a.dx, seg = Z.ds;
          if ((a.c & 0xff) === 0x3a && a.c > 0) {
            const b = hex4(w);
            if (b.none) return eofExit();
            seg = a.dx; off = b.dx;
            if (b.c > 0) { unget(b.c); nchars--; }
          } else if (a.c > 0) { unget(a.c); nchars--; }
          if (!sup()) { count++; int(flags & FAR ? 32 : 16, flags & FAR ? (seg << 16 | off) >>> 0 : off); }
          fin = true; break;
        }
        case 10: {
          const r = scantod(width & 0x7fff);
          if (r.status > 0) {
            if (!sup()) {
              count++;
              if (flags & LONG) scanrslt(r, 'double');
              else if (flags & LDBL) throw new Error('scanf: %Lf (long double) is not supported');
              else scanrslt(r, 'float');
            }
            fin = true; break;
          }
          return r.status < 0 ? eofExit() : done();
        }
        case 6: {
          let n = s16(width) < 0 ? 1 : s16(width), out = '';
          const put = () => { if (!sup()) stores.push({ bytes: out, nul: false }); };
          while (n > 0) {
            nchars++; const c = get();
            if (c < 0) { put(); return eofExit(); }
            out += String.fromCharCode(c); n--;
          }
          put();
          if (!sup()) count++;
          fin = true; break;
        }
        case 15: {
          let c = skipws();
          if (c < 0) return eofExit();
          if (!sup()) count++;
          let w = width & 0x7fff, out = '';
          if (w) {
            for (;;) {
              out += String.fromCharCode(c);
              nchars++; c = get();
              if (c <= 0) break;
              if (!(c & 0x80) && BORLAND_CLASS[c] <= 1) break;
              if (--w <= 0) break;
            }
          }
          unget(c); nchars--;
          if (!sup()) stores.push({ bytes: out, nul: true });
          fin = true; break;
        }
        case 16: {
          const set = new Uint8Array(256);
          flags &= ~NEG;
          let al = at(f++);
          if (al === 94) { flags |= NEG; al = at(f++); }
          let dl = al; set[al] = 1;
          for (;;) {
            al = at(f++);
            if (al === 0) return done();
            if (al === 93) break;
            if (al === 45 && !(dl > at(f)) && at(f) !== 93) {
              const n = (at(f++) - dl) & 0xff;
              for (let k = 1; k <= n; k++) set[(dl + k) & 0xff] = 1;
              dl = (dl + n) & 0xff;
              continue;
            }
            dl = al; set[al] = 1;
          }
          const width0 = width & 0x7fff;
          let si = width0, out = '';
          const put = () => { if (!sup()) stores.push({ bytes: out, nul: true }); };
          for (;;) {
            if (--si < 0) { if (!sup()) count++; put(); break; }
            nchars++; const c = get();
            if (c < 0) {
              if (si + 1 >= width0) return eofExit();
              if (!sup()) { put(); count++; }
              return eofExit();
            }
            if (Boolean(set[c & 0xff]) !== Boolean(flags & NEG)) { out += String.fromCharCode(c); continue; }
            unget(c); nchars--;
            if (si + 1 >= width0) { put(); break; }
            if (!sup()) count++;
            put(); break;
          }
          fin = true; break;
        }
        default: return done();
      }
    }
  }
}

/** An 80-bit value into a float or a double: to nearest, ties to even, or toward zero (__LDTRUNC at the top). */
function x87Store(x, F, chop) {
  // x = m * 2^e with m's top bit set; its unbiased exponent is e + 63
  const E = x.e + 63, top = 1n << BigInt(F.p - 1);
  const minE = 1 - F.bias;
  let shift = 64 - F.p + Math.max(0, minE - E);                       // subnormals keep fewer bits
  if (shift > 64) return 0n;
  const S = BigInt(shift), keep = x.m >> S, rem = x.m & ((1n << S) - 1n), half = 1n << (S - 1n);
  let q = keep;
  if (!chop && (rem > half || (rem === half && (q & 1n)))) q++;
  let field = E < minE ? 0 : E + F.bias;
  if (E < minE) { if (q >= top) field = 1, q -= top; return (BigInt(field) << BigInt(F.p - 1)) | q; }
  if (q >= top << 1n) { q >>= 1n; field++; }
  if (field >= 2 * F.bias + 1) return BigInt(2 * F.bias + 1) << BigInt(F.p - 1);
  return (BigInt(field) << BigInt(F.p - 1)) | (q - top);
}

/*
 * Visual C++ 7.1's scanf (libc.lib, the msvcrt.dll family), transcribed from input.obj's _input, _inc, _whiteout
 * and _hextodec, and sscanf.obj (a string FILE: _cnt = strlen, every read past it EOF). Its ways:
 *   - the prefixes are a loop: digits, '*', h l L w N F I64 I32 (I alone before d i o x X), anything else ends
 *     it -- so "%ll" is long twice (still 32 bits), "hh" lands on 32 bits, "%Iu" is %i then the literal 'u';
 *   - the conversion letter is lowered: %D %X %E %G %S %C are d x e g s c (S and C wide); one it does not know,
 *     after white space is skipped, is a literal: "%%" and "%a" alike;
 *   - integers wrap in 32 bits (64 with I64); %i's and %x's "0x" with no digit after is a failure; %p is
 *     hexadecimal with a sign and no "0x";
 *   - floats: [sign] digits [. digits] [e [sign] digits], at most 349 characters, no inf, nan or hex; h stores
 *     a double (_fassign's flag is longone - 1). The characters are converted correctly rounded: _atodbl's
 *     __strgtold12 and _ld12tod are not transcribed, and no case of the gate's tells them apart;
 *   - %c that meets the end succeeds with what it read; %n stores without being counted;
 *   - a directive done, scanning goes on only while the last character read was not EOF, but for a %n;
 *   - -1 only when EOF was read and neither an assignment nor a directive (even a suppressed one) was done.
 */
function msvcScanf(src, fmt, sizes) {
  const Z = { int: 32, long: 32, ...sizes };
  const stores = [];
  const at = (k) => (k < fmt.length ? fmt.charCodeAt(k) : 0);
  const space = (c) => c === 32 || (c >= 9 && c <= 13);            // _pctype's _SPACE in the C locale
  const digit = (c) => c >= 48 && c <= 57;
  const xdigit = (c) => c >= 0 && isXDigit(c);
  const inc = () => src.get();
  const unInc = (c) => { if (c !== -1) src.unget(c); };
  const s8 = (v) => (v << 24) >> 24;
  let charcount = 0, ch = 0, match = 0, count = 0, f = 0, num64 = 0n;
  const end = () => ({ ret: ch === -1 && count === 0 && match === 0 ? -1 : count, stores });
  for (;;) {
    if (!at(f)) return end();
    if (space(at(f))) {                                              // UN_INC(EAT_WHITE()): its own ch, not `ch`
      charcount--;
      let w;
      do { charcount++; w = inc(); } while (space(w));
      unInc(w);
      do f++; while (space(at(f)));
      continue;
    }
    if (at(f) !== 37) {
      charcount++; ch = inc();
      if (at(f++) !== ch) { unInc(ch); return end(); }
    } else {
      let number = 0, started = 0, widthset = 0, width = 0, reject = 0, negative = 0, suppress = 0, done = 0;
      let widechar = 0, longone = 1, i64 = 0, w = 0;
      for (;;) {
        const b = at(++f);
        if (digit(b)) { widthset++; w = (Math.imul(w, 10) + b - 48) | 0; }
        else if (b === 78 || b === 70) { /* N, F */ }
        else if (b === 42) suppress = s8(suppress + 1);
        else if (b === 73) {
          const c1 = at(f + 1);
          if (c1 === 54 && at(f + 2) === 52) { f += 2; i64++; num64 = 0n; }
          else if (c1 === 51 && at(f + 2) === 50) f += 2;
          else if (![100, 105, 111, 120, 88].includes(c1)) done++;
        } else if (b === 76) longone = s8(longone + 1);
        else if (b === 104) { longone = s8(longone - 1); widechar = s8(widechar - 1); }
        else if (b === 108) { longone = s8(longone + 1); widechar = s8(widechar + 1); }
        else if (b === 119) widechar = s8(widechar + 1);
        else done++;
        if (done) break;
      }
      width = w;
      done = 0;
      if (widechar === 0) widechar = at(f) === 83 || at(f) === 67 ? 1 : -1;
      let kind = at(f) | 0x20;
      const wide = () => { throw new Error(`scanf: %${String.fromCharCode(at(f))} with a wide store is not supported`); };
      if (kind !== 110) {
        if (kind === 99 || kind === 123) { charcount++; ch = inc(); }
        else do { charcount++; ch = inc(); } while (space(ch));
      }
      if (widthset && width === 0) { unInc(ch); return end(); }
      const assign = (v) => {
        if (i64) stores.push({ int: 64, value: BigInt.asUintN(64, num64) });
        else if (longone) stores.push({ int: 32, value: BigInt.asUintN(32, BigInt(v)) });
        else stores.push({ int: 16, value: BigInt.asUintN(16, BigInt(v)) });
      };
      const getnum = () => {
        if (!done) {
          do {
            if (kind === 120 || kind === 112) {
              if (xdigit(ch)) { number <<= 4; num64 = BigInt.asIntN(64, num64 << 4n); ch = digit(ch) ? ch : (ch & ~0x20) - 7; }
              else done++;
            } else if (digit(ch)) {
              if (kind === 111) { if (ch >= 56) done++; else { number <<= 3; num64 = BigInt.asIntN(64, num64 << 3n); } }
              else { number = Math.imul(number, 10); num64 = BigInt.asIntN(64, num64 * 10n); }
            } else done++;
            if (!done) {
              started++;
              number = (number + ch - 48) | 0; num64 = BigInt.asIntN(64, num64 + BigInt(ch - 48));
              if (widthset && --width === 0) done = 1;
              else { charcount++; ch = inc(); }
            } else { charcount--; unInc(ch); }
          } while (!done);
        }
        if (negative) { number = -number | 0; num64 = BigInt.asIntN(64, -num64); }
        if (!started) return false;
        if (!suppress) { count++; assign(number); }
        return true;
      };
      const signInc = () => { if (--width === 0 && widthset) done = 1; else { charcount++; ch = inc(); } };
      let ok = true;
      if (kind === 110) { if (!suppress) assign(charcount); }
      else if (kind === 105 || kind === 120) {                        // %i and %x: a sign, then 0 or 0x
        if (kind === 105) kind = 100;
        if (ch === 45) { negative = 1; signInc(); } else if (ch === 43) signInc();
        if (ch === 48) {
          charcount++; ch = inc();
          if ((ch & 0xff) === 120 || (ch & 0xff) === 88) {
            charcount++; ch = inc();
            if (widthset) { width -= 2; if (width < 1) done++; }
            kind = 120;
          } else {
            started = 1;
            if (kind !== 120) { if (widthset && --width === 0) done++; kind = 111; }
            else { charcount--; unInc(ch); ch = 48; }
          }
        }
        ok = getnum();
      } else if (kind === 100 || kind === 111 || kind === 117 || kind === 112) {
        if (kind === 112) longone = 1;
        if (ch === 45) { negative = 1; signInc(); } else if (ch === 43) signInc();
        ok = getnum();
      } else if (kind >= 101 && kind <= 103) {
        let buf = '';
        const take = () => { buf += String.fromCharCode(ch); charcount++; ch = inc(); };
        if (ch === 45 || ch === 43) { if (ch === 45) buf += '-'; width--; charcount++; ch = inc(); }
        if (!widthset || width > 349) width = 349;
        while (digit(ch) && width-- !== 0) { started++; take(); }
        if (ch === 46 && width-- !== 0) {
          charcount++; ch = inc(); buf += '.';
          while (digit(ch) && width-- !== 0) { started++; take(); }
        }
        if (started && (ch === 101 || ch === 69) && width-- !== 0) {
          buf += 'e'; charcount++; ch = inc();
          if (ch === 45 || ch === 43) {
            if (ch === 45) buf += '-';
            if (width-- === 0) width = 0; else { charcount++; ch = inc(); }
          }
          while (digit(ch) && width-- !== 0) { started++; take(); }
        }
        charcount--; unInc(ch);
        if (!started) return end();
        if (!suppress) {
          count++;
          const kindF = longone - 1 ? 'double' : 'float';
          stores.push({ float: kindF, bits: strtoFloat(buf, 0, kindF).bits });   // not _atodbl's own rounding
        }
      } else if (kind === 99 || kind === 115 || kind === 123) {
        const table = new Uint8Array(32);
        if (kind === 99 && !widthset) { widthset = 1; width++; }
        if (widechar > 0) wide();
        if (kind === 123) {
          let sp = f + 1;
          if (at(sp) === 94) { sp++; reject = 0xff; }
          const set = (c) => { table[c >> 3] |= 1 << (c & 7); };
          let prev = 0, dl;
          if (at(sp) === 93) { dl = 93; sp++; set(93); } else dl = prev;
          let al;
          while ((al = at(sp)) !== 93) {
            if (sp >= fmt.length) throw new Error('scanf: an unterminated %[ reads past the format');
            sp++;
            const cl = at(sp);
            if (al === 45 && dl !== 0 && cl !== 93) {
              sp++;
              const lo = Math.min(dl, cl), hi = Math.max(dl, cl);
              for (let c = lo; c <= hi; c++) set(c);
              dl = 0;
            } else { prev = al; set(al); dl = prev; }
          }
          f = sp;
        }
        let n = 0, out = '';
        charcount--; unInc(ch);
        for (;;) {
          if (widthset && width-- === 0) break;
          charcount++; ch = inc();
          const take = ch !== -1 && (kind === 99 || (kind === 115 ? !space(ch) : ((table[ch >> 3] ^ reject) & (1 << (ch & 7))) !== 0));
          if (!take) { charcount--; unInc(ch); break; }
          n++;
          if (!suppress) out += String.fromCharCode(ch);
        }
        if (!n) return end();
        if (!suppress) { count++; stores.push({ bytes: out, nul: kind !== 99 }); }
      } else {                                                         // a letter it does not know: a literal
        if (at(f) === ch) match = s8(match - 1);
        else { unInc(ch); return end(); }
      }
      if (!ok) return end();
      match = s8(match + 1);
      f++;
    }
    if (ch === -1 && !(at(f) === 37 && at(f + 1) === 110)) return end();
  }
}

/*
 * The UCRT's scanf (ucrtbase.dll 10.0.26624, __stdio_common_vsscanf with no option bits), transcribed from its
 * source (Windows SDK "Universal CRT Headers Libraries and Sources": corecrt_internal_stdio_input.h's
 * format_string_parser and input_processor, corecrt_internal_strtox.h's parse_integer,
 * parse_floating_point_from_source and input_adapter_character_source). Its ways:
 *   - a format it rejects (an unknown letter, a width of 0, a length the conversion does not take, %[ without
 *     its ']') ends the scan there, the directives before it done;
 *   - "%%" is a literal '%' with no white space skipped; %c and %[ skip none either;
 *   - numbers are read through a source bounded by the width that cannot step back more than one character: a
 *     parse that must give back what it read fails instead ("0x", "1e", "-", "infin", "nan(" unclosed);
 *   - integers are parsed in 64 bits (saturating there, signed ones at INT64_MIN/MAX) and the low bits stored;
 *   - floats: inf, infinity, nan, nan(...), nan(snan), nan(ind), hex with p; 768 significant digits kept;
 *   - %c short of its width fails, what it read stored; %n stores, uncounted but a conversion done;
 *   - -1 when no conversion was done and the next character is the end.
 */
const UCRT_LENGTHS = ['', 'hh', 'h', 'l', 'll', 'j', 'z', 't', 'L', 'I32', 'I64', 'T'];
const UCRT_VALID = {                                  // is_length_valid's table, by mode, in UCRT_LENGTHS' order
  character: '101110001001', string: '101110001001', integer: '111111110110', float: '100100001000',
  scanset: '100100000001', count: '111111110110',
};
const UCRT_INT_BYTES = { '': 4, hh: 1, h: 2, l: 4, ll: 8, j: 8, z: 4, t: 4, I32: 4, I64: 8 };

function ucrtScanf(src, fmt) {                         // ILP32: x86's ucrtbase
  const stores = [];
  const at = (k) => (k < fmt.length ? fmt.charCodeAt(k) : 0);
  const space = (c) => c === 32 || (c >= 9 && c <= 13);
  const digitOf = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 122 ? c - 87 : c >= 65 && c <= 90 ? c - 55 : -1);
  // string_input_adapter: _it runs from _first to _last (the NUL)
  let pos = 0, len = Infinity;
  const aget = () => { if (pos >= len) return -1; const c = src.get(); if (c === -1) { len = pos; return -1; } pos++; return c; };
  const aunget = (c) => { if (pos === 0) return; if (pos === len && c === -1) return; pos--; src.unget(c); };
  const skipWhite = () => { let c; do { c = aget(); if (c === -1) break; } while (space(c)); aunget(c); };
  // input_adapter_character_source: get() is '\0' at the end and past the width; a char of 0xFF ungets as EOF
  const source = (width) => {
    let count = 0, ok = true;
    return {
      get() { count++; if (width !== 0 && count > width) return 0; const c = aget(); return c === -1 ? 0 : c; },
      unget(c) { count--; if (width !== 0 && count > width) return; if (c === 0 || c === 0xff) return; aunget(c); },
      save: () => count,
      restore(n) { if (n !== count) { ok = false; return false; } return true; },
      succeeded: () => ok && count !== 0,
    };
  };
  const parseInteger = (s, base, signed) => {
    const initial = s.save();
    let c = s.get();
    while (space(c)) c = s.get();
    let neg = false, readDigit = false, over = false, number = 0n;
    if (c === 45) neg = true;
    if (c === 45 || c === 43) c = s.get();
    if (base === 0 || base === 16) {
      if (digitOf(c) !== 0) { if (base === 0) base = 10; }
      else {
        const next = s.get();
        if (next === 120 || next === 88) { if (base === 0) base = 16; c = s.get(); }
        else { if (base === 0) base = 8; s.unget(next); }
      }
    }
    const B = BigInt(base), M = (1n << 64n) - 1n, maxMul = M / B, maxAdd = M % B;
    for (;;) {
      const d = digitOf(c);
      if (d === -1 || d >= base) break;
      readDigit = true;
      const D = BigInt(d);
      if (number < maxMul || (number === maxMul && D <= maxAdd)) number = number * B + D; else over = true;
      c = s.get();
    }
    s.unget(c);
    if (!readDigit) { s.restore(initial); return 0n; }
    if (over || (signed && (neg ? number > 1n << 63n : number > (1n << 63n) - 1n))) {
      if (!signed) return M;
      return neg ? 1n << 63n : (1n << 63n) - 1n;
    }
    return neg ? BigInt.asUintN(64, -number) : number;
  };
  // parse_floating_point_from_source: { kind, neg, digits, exponent, hex }
  const parseFloat_ = (s) => {
    let stored = s.save();
    let c = s.get();
    const restore = () => { s.unget(c); c = 0; return s.restore(stored); };
    const nextChars = (word) => {
      for (const w of word) { if (c !== w.charCodeAt(0) && c !== w.toLowerCase().charCodeAt(0)) return false; c = s.get(); }
      return true;
    };
    while (space(c)) c = s.get();
    const neg = c === 45;
    if (c === 45 || c === 43) c = s.get();
    if (c === 73 || c === 105) {
      if (!nextChars('INF')) return (restore(), { kind: 'none' });
      s.unget(c); stored = s.save(); c = s.get();
      if (!nextChars('INITY')) return { kind: restore() ? 'inf' : 'none', neg };
      s.unget(c); return { kind: 'inf', neg };
    }
    if (c === 78 || c === 110) {
      if (!nextChars('NAN')) return (restore(), { kind: 'none' });
      s.unget(c); stored = s.save(); c = s.get();
      if (c !== 40) return { kind: restore() ? 'qnan' : 'none', neg };
      c = s.get();
      if (nextChars('SNAN)')) { s.unget(c); return { kind: 'snan', neg }; }
      if (nextChars('IND)')) { s.unget(c); return { kind: 'ind', neg }; }
      while (c !== 41 && c !== 0) {
        if (!(digitOf(c) >= 0 || c === 95)) return { kind: restore() ? 'qnan' : 'none', neg };
        c = s.get();
      }
      if (c !== 41) return { kind: restore() ? 'qnan' : 'none', neg };
      return { kind: 'qnan', neg };
    }
    let hex = false;
    if (c === 48) {
      const nextStored = s.save(), next = s.get();
      if (next === 120 || next === 88) { hex = true; c = s.get(); stored = nextStored; }
      else s.unget(next);
    }
    const max = hex ? 15 : 9;
    let digits = '', adjust = 0, found = false;
    const dig = (c1) => { const d = digitOf(c1); return d >= 0 && d <= max ? d : -1; };
    while (c === 48) { found = true; c = s.get(); }
    for (; ; c = s.get()) { const d = dig(c); if (d < 0) break; found = true; if (digits.length < 768) digits += d.toString(16); adjust++; }
    if (c === 46) {
      c = s.get();
      if (!digits.length) while (c === 48) { found = true; adjust--; c = s.get(); }
      for (; ; c = s.get()) { const d = dig(c); if (d < 0) break; found = true; if (digits.length < 768) digits += d.toString(16); }
    }
    if (!found) { if (!restore()) return { kind: 'none' }; return { kind: hex ? 'zero' : 'none', neg }; }
    s.unget(c); stored = s.save(); c = s.get();
    const hasExp = (c === 101 || c === 69) ? !hex : (c === 112 || c === 80) ? hex : false;
    let exponent = 0;
    if (hasExp) {
      c = s.get();
      const eneg = c === 45;
      if (c === 43 || c === 45) c = s.get();
      let expDigits = false;
      while (c === 48) { expDigits = true; c = s.get(); }
      for (; ; c = s.get()) {
        const d = digitOf(c);
        if (d < 0 || d >= 10) break;
        expDigits = true;
        exponent = exponent * 10 + d;
        if (exponent > 5200) { exponent = 5201; break; }
      }
      while (digitOf(c) >= 0 && digitOf(c) < 10) c = s.get();
      if (eneg) exponent = -exponent;
      if (!expDigits) { if (restore()) c = s.get(); else return { kind: 'none' }; }
    }
    s.unget(c);
    digits = digits.replace(/0+$/, '');
    if (!digits.length) return { kind: 'zero', neg };
    if (exponent > 5200) return { kind: 'inf', neg };
    if (exponent < -5200) return { kind: 'zero', neg };
    exponent += adjust * (hex ? 4 : 1);
    if (exponent > 5200) return { kind: 'inf', neg };
    if (exponent < -5200) return { kind: 'zero', neg };
    return { kind: hex ? 'hex' : 'dec', neg, digits, exponent };
  };
  const floatBits = (r, kind) => {
    const F = kind === 'float' ? { e: 8, m: 23 } : { e: 11, m: 52 };
    const sign = 1n << BigInt(F.e + F.m), expMask = ((1n << BigInt(F.e)) - 1n) << BigInt(F.m), mMask = (1n << BigInt(F.m)) - 1n;
    const sg = r.neg ? sign : 0n;
    switch (r.kind) {
      case 'zero': return sg;
      case 'inf': return sg | expMask;
      case 'qnan': return sg | expMask | mMask;
      case 'snan': return sg | expMask | 1n;
      case 'ind': return sign | expMask | (1n << BigInt(F.m - 1));
    }
    const text = r.kind === 'hex' ? `0x0.${r.digits}p${r.exponent}` : `0.${r.digits}e${r.exponent}`;
    return sg | strtoFloat(text, 0, kind, 'ucrt').bits;
  };

  let assignments = 0, conversions = 0, f = 0;
  const finish = () => {
    let ret = assignments;
    if (conversions === 0) { const c = aget(); if (c === -1) ret = -1; aunget(c); }
    return { ret, stores };
  };
  for (;;) {
    // format_string_parser::advance
    if (!at(f)) return finish();
    if (space(at(f))) { while (space(at(f))) f++; skipWhite(); continue; }
    if (at(f) !== 37 || at(f + 1) === 37) {
      const lead = at(f);
      f += lead !== 37 ? 1 : 2;
      const c = aget();
      if (c === -1) return finish();
      if (c !== lead) { aunget(c); return finish(); }
      continue;
    }
    f++;
    let suppress = false, width = 0, length = '', wide = false, mode;
    if (at(f) === 42) { suppress = true; f++; }
    if (digitOf(at(f)) >= 0 && digitOf(at(f)) <= 9) {
      let w = 0n;
      while (at(f) >= 48 && at(f) <= 57) { w = w * 10n + BigInt(at(f) - 48); f++; }
      if (w === 0n) return finish();
      width = w > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(w);
    }
    const c0 = at(f), c1 = at(f + 1), c2 = at(f + 2);
    if (c0 === 104) { if (c1 === 104) { f += 2; length = 'hh'; } else { f++; length = 'h'; } }
    else if (c0 === 73) {
      if (c1 === 51 && c2 === 50) { f += 3; length = 'I32'; }
      else if (c1 === 54 && c2 === 52) { f += 3; length = 'I64'; }
      else if ([100, 105, 111, 117, 120, 88].includes(c1)) { f++; length = 'I32'; }
    } else if (c0 === 108) { if (c1 === 108) { f += 2; length = 'll'; } else { f++; length = 'l'; } }
    else if (c0 === 76 || c0 === 106 || c0 === 116 || c0 === 122 || c0 === 84) { f++; length = String.fromCharCode(c0); }
    if (at(f) === 119) { f++; wide = true; } else if (at(f) === 67 || at(f) === 83) wide = true;
    const wideFor = () => { if (length === 'h') wide = false; if (length === 'l' || length === 'll' || length === 'L') wide = true; };
    const conv = at(f);
    let base = 0, signed = false, table = null;
    switch (String.fromCharCode(conv)) {
      case 'C': case 'c': if (width === 0) width = 1; wideFor(); mode = 'character'; break;
      case 'S': case 's': wideFor(); mode = 'string'; break;
      case 'i': case 'I': mode = 'integer'; base = 0; signed = true; break;
      case 'd': mode = 'integer'; base = 10; signed = true; break;
      case 'u': mode = 'integer'; base = 10; break;
      case 'X': case 'x': mode = 'integer'; base = 16; break;
      case 'p': length = 'I32'; mode = 'integer'; base = 16; break;
      case 'o': mode = 'integer'; base = 8; break;
      case 'A': case 'a': case 'E': case 'e': case 'F': case 'f': case 'G': case 'g': mode = 'float'; break;
      case '[': {
        wideFor(); mode = 'scanset';
        table = new Uint8Array(256);
        let k = f + 1;
        const reject = at(k) === 94;
        if (reject) k++;
        if (at(k) === 93) { k++; table[93] = 1; }
        const first = k;
        for (; at(k) !== 93 && at(k) !== 0; k++) {
          if (at(k) !== 45 || k === first || at(k + 1) === 93) table[at(k)] = 1;
          else {
            let lo = at(k - 1), hi = at(k + 1);
            if (lo > hi) [lo, hi] = [hi, lo];
            hi = (hi + 1) & 0xff;
            for (let c = lo; c !== hi; c = (c + 1) & 0xff) table[c] = 1;
          }
        }
        if (at(k) === 0) return finish();
        if (reject) for (let c = 0; c < 256; c++) table[c] ^= 1;
        f = k;
        break;
      }
      case 'n': mode = 'count'; break;
      default: return finish();
    }
    f++;
    if (UCRT_VALID[mode][UCRT_LENGTHS.indexOf(length)] !== '1') return finish();
    // input_processor::process_conversion_specifier
    let ok = true;
    if (mode === 'character' || mode === 'string' || mode === 'scanset') {
      if (mode === 'string') skipWhite();
      if (wide) throw new Error(`scanf: %${String.fromCharCode(conv)} with a wide store is not supported`);
      let consumed = 0, out = '';
      for (; width === 0 || consumed !== width; consumed++) {
        const c = aget();
        const allowed = c !== -1 && (mode === 'character' || (mode === 'string' ? !(space(c)) : table[c] === 1));
        if (!allowed) { aunget(c); break; }
        if (!suppress) out += String.fromCharCode(c);
      }
      if (consumed === 0) ok = false;
      else if (mode === 'character' && consumed !== width) { if (!suppress) stores.push({ bytes: out, nul: false }); ok = false; }
      else if (!suppress) { stores.push({ bytes: out, nul: mode !== 'character' }); assignments++; }
    } else if (mode === 'integer') {
      skipWhite();
      const s = source(width);
      const v = parseInteger(s, base, signed);
      if (!s.succeeded()) ok = false;
      else if (!suppress) { const n = UCRT_INT_BYTES[length] * 8; stores.push({ int: n, value: BigInt.asUintN(n, v) }); assignments++; }
    } else if (mode === 'float') {
      skipWhite();
      const kind = length === '' ? 'float' : 'double';
      const s = source(width);
      const r = parseFloat_(s);
      if (!s.succeeded() || r.kind === 'none') ok = false;
      else if (!suppress) { stores.push({ float: kind, bits: floatBits(r, kind) }); assignments++; }
    } else if (!suppress) {
      const n = UCRT_INT_BYTES[length] * 8;
      stores.push({ int: n, value: BigInt.asUintN(n, BigInt(pos)) });
    }
    if (!ok) return finish();
    conversions++;
  }
}

/*
 * Apple's scanf (Libc-1698.140.3, macOS 15's libsystem_c: stdio/FreeBSD/vfscanf.c's __svfscanf_l and
 * parsefloat, over vsscanf.c's string FILE, refill.c's __srefill, ungetc.c's __ungetc, fread.c's __fread),
 * transcribed from its source. The FILE is modelled as it is: _p and _r over the string, __srefill at its end
 * setting __SEOF and moving _p back to the start, so a character pushed back there goes to the ungetc buffer.
 * It models sscanf: the whole input is read first. Its ways, against glibc's:
 *   - integers are collected like FreeBSD's (one sign, 0x only as the second character, a trailing x given
 *     back), so "0xg" leaves "xg" and "%p" takes no "(nil)"; strtoimax/strtoumax convert them;
 *   - parsefloat commits the longest prefix that is a number and gives the rest back: "infinit" is inf,
 *     "1e+x" leaves "e+x", "0x" is 0 leaving "x", "nan(123)" keeps its payload (strtod's);
 *   - a format ending in '%' returns EOF; input failure returns EOF only with nothing assigned.
 */
function appleScanf(src, fmt, sizes) {
  const Z = { int: 32, long: 64, llong: 64, size: 64, ptrdiff: 64, intmax: 64, pointer: 64, ...sizes };
  const stores = [];
  const m = [];
  for (let c; (c = src.get()) !== -1;) m.push(c);
  // the string FILE: _p in the string (or in the ungetc buffer `ub`), _r what is left there
  let p = 0, r = m.length, seof = false, ub = null, ur = 0, up = 0;
  const cur = () => (ub ? ub[p] : (m[p] ?? 0));
  const refill = () => {                                             // __srefill: 0, or -1 (EOF)
    r = 0;
    if (seof) return -1;
    if (ub) { ub = null; r = ur; if (r !== 0) { p = up; return 0; } }
    p = 0; r = 0; seof = true;                                       // __srefill1: _p = _bf._base, eofread
    return -1;
  };
  const ungetc = (c) => {
    if (c === -1) return;
    if (ub) { if (p === 0) ub.unshift(c); else ub[--p] = c; r++; return; }
    seof = false;
    if (p > 0 && m[p - 1] === c) { p--; r++; return; }
    ur = r; up = p; ub = [c]; p = 0; r = 1;
  };
  const step = () => { if (--r > 0) { p++; return true; } return !refill(); };   // false at EOF
  const space = (c) => c === 32 || (c >= 9 && c <= 13);
  const digit = (c) => c >= 48 && c <= 57;
  const xdigit = (c) => digit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
  const alnum = (c) => digit(c) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  const at = (k) => (k < fmt.length ? fmt.charCodeAt(k) : 0);
  const LONG = 1, LONGDBL = 2, SHORT = 4, SUPPRESS = 8, POINTER = 0x10, NOSKIP = 0x20, LONGLONG = 0x400,
    INTMAXT = 0x800, PTRDIFFT = 0x1000, SIZET = 0x2000, SHORTSHORT = 0x4000, UNSIGNED = 0x8000;
  const SIGNOK = 0x40, NDIGITS = 0x80, PFXOK = 0x100, NZDIGITS = 0x200, HAVESIGN = 0x10000;
  const basefix = [10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
  let nassigned = 0, nread = 0, f = 0;
  const inputFailure = () => ({ ret: nassigned ? nassigned : -1, stores });
  const matchFailure = () => ({ ret: nassigned, stores });
  const intBits = (flags) => (flags & SHORTSHORT ? 8 : flags & SHORT ? 16 : flags & LONG ? Z.long : flags & LONGLONG ? Z.llong
    : flags & INTMAXT ? Z.intmax : flags & SIZET ? Z.size : flags & PTRDIFFT ? Z.ptrdiff : Z.int);
  const parsefloat = (width) => {
    const b = [];
    let commit = -1, state = 'start', infnanpos = 0, decptpos = 0, gotmantdig = false, ishex = false;
    let q = 0;
    parse: for (; width === 0 || q < width;) {
      const c = cur();
      for (;;) {                                                     // reswitch
        if (state === 'start') { state = 'gotsign'; if (c === 45 || c === 43) break; continue; }
        if (state === 'gotsign') {
          if (c === 48) { state = 'maybehex'; commit = q; }
          else if (c === 73 || c === 105) state = 'inf';
          else if (c === 78 || c === 110) state = 'nan';
          else { state = 'digits'; continue; }
          break;
        }
        if (state === 'inf') {
          if (infnanpos > 6 || (c !== 'nfinity'.charCodeAt(infnanpos) && c !== 'NFINITY'.charCodeAt(infnanpos))) break parse;
          if (infnanpos === 1 || infnanpos === 6) commit = q;
          infnanpos++; break;
        }
        if (state === 'nan') {
          if (infnanpos === 0) { if (c !== 65 && c !== 97) break parse; }
          else if (infnanpos === 1) { if (c !== 78 && c !== 110) break parse; commit = q; }
          else if (infnanpos === 2) { if (c !== 40) break parse; }
          else if (c === 41) { commit = q; state = 'done'; }
          else if (!alnum(c) && c !== 95) break parse;
          infnanpos++; break;
        }
        if (state === 'done') break parse;
        if (state === 'maybehex') {
          state = 'digits';
          if (c === 88 || c === 120) { ishex = true; break; }
          gotmantdig = true; continue;
        }
        if (state === 'digits') {
          if ((ishex && xdigit(c)) || digit(c)) { gotmantdig = true; commit = q; break; }
          state = 'decpt'; continue;
        }
        if (state === 'decpt') {
          if (c === 46 && decptpos === 0) { decptpos = 1; state = 'frac'; if (gotmantdig) commit = q; break; }
          if (!decptpos) { state = 'frac'; continue; }
          break parse;
        }
        if (state === 'frac') {
          if (((c === 69 || c === 101) && !ishex) || ((c === 80 || c === 112) && ishex)) {
            if (!gotmantdig) break parse;
            state = 'exp';
          } else if ((ishex && xdigit(c)) || digit(c)) { commit = q; gotmantdig = true; }
          else break parse;
          break;
        }
        if (state === 'exp') { state = 'expdigits'; if (c === 45 || c === 43) break; continue; }
        if (digit(c)) { commit = q; break; }                         // expdigits
        break parse;
      }
      b[q++] = c;
      if (!step()) break;
    }
    while (commit < --q) ungetc(b[q]);
    return String.fromCharCode(...b.slice(0, commit + 1));
  };
  for (;;) {
    let c = at(f++);
    if (c === 0) return { ret: nassigned, stores };
    if (space(c)) {
      while ((r > 0 || refill() === 0) && space(cur())) { nread++; r--; p++; }
      continue;
    }
    let flags = 0, width = 0, base = 0, ct;
    if (c !== 37) {
      if (r <= 0 && refill()) return inputFailure();
    } else {
      for (;;) {
        c = at(f++);
        if (c === 37) {
          for (;;) {
            if (r <= 0 && refill()) return inputFailure();
            if (!space(cur())) break;
            nread++; r--; p++;
          }
          break;
        }
        if (c === 42) { flags |= SUPPRESS; continue; }
        if (c === 106) { flags |= INTMAXT; continue; }
        if (c === 108) { if (flags & LONG) { flags &= ~LONG; flags |= LONGLONG; } else flags |= LONG; continue; }
        if (c === 113) { flags |= LONGLONG; continue; }
        if (c === 116) { flags |= PTRDIFFT; continue; }
        if (c === 122) { flags |= SIZET; continue; }
        if (c === 76) { flags |= LONGDBL; continue; }
        if (c === 104) { if (flags & SHORT) { flags &= ~SHORT; flags |= SHORTSHORT; } else flags |= SHORT; continue; }
        if (digit(c)) { width = width * 10 + c - 48; continue; }
        if (c === 36) throw new Error('scanf: %n$ is not supported');
        break;
      }
      if (c !== 37) {
        const ch = String.fromCharCode(c);
        if (ch === 'd') { ct = 'int'; base = 10; }
        else if (ch === 'i') { ct = 'int'; base = 0; }
        else if (ch === 'o') { ct = 'int'; flags |= UNSIGNED; base = 8; }
        else if (ch === 'u') { ct = 'int'; flags |= UNSIGNED; base = 10; }
        else if (ch === 'x' || ch === 'X') { flags |= PFXOK | UNSIGNED; ct = 'int'; base = 16; }
        else if ('AEFGaefg'.includes(ch) && c) ct = 'float';
        else if (ch === 's' || ch === 'S') { if (ch === 'S') flags |= LONG; ct = 'string'; }
        else if (ch === 'c' || ch === 'C') { if (ch === 'C') flags |= LONG; flags |= NOSKIP; ct = 'char'; }
        else if (ch === 'p') { flags |= POINTER | PFXOK | UNSIGNED; ct = 'int'; base = 16; }
        else if (ch === '[') {
          // __sccl, the C locale's collation (byte order)
          ct = 'ccl'; flags |= NOSKIP;
          var tab = new Uint8Array(256);
          let cc = at(f++), v = 0;
          if (cc === 94) { v = 1; cc = at(f++); }
          tab.fill(v);
          if (cc === 0) f--;
          else {
            v = 1 - v;
            sccl: for (;;) {
              tab[cc] = v;
              for (;;) {                                             // doswitch
                const n = at(f++);
                if (n === 0) { f--; break sccl; }
                if (n === 93) break sccl;
                if (n === 45) {
                  const n2 = at(f);
                  if (n2 === 93 || n2 < cc) { cc = 45; break; }
                  f++;
                  do tab[++cc] = v; while (cc < n2);
                  cc = n2; continue;
                }
                cc = n; break;
              }
            }
          }
        } else if (ch === 'n') {
          if (flags & SUPPRESS) continue;
          const bits = flags & SHORTSHORT ? 8 : flags & SHORT ? 16 : flags & LONG ? Z.long : flags & LONGLONG ? Z.llong
            : flags & INTMAXT ? Z.intmax : flags & SIZET ? Z.size : flags & PTRDIFFT ? Z.ptrdiff : Z.int;
          stores.push({ int: bits, value: BigInt.asUintN(bits, BigInt(nread)) });
          continue;
        } else if (c === 0) return { ret: -1, stores };              // "Disgusting backwards compatibility hack"
        else return matchFailure();
      }
    }
    if (c === 37 || !ct) {                                           // literal
      if (cur() !== c) return matchFailure();
      r--; p++; nread++;
      continue;
    }
    if (flags & LONG && (ct === 'char' || ct === 'string' || ct === 'ccl')) throw new Error('scanf: wide %c %s %[ are not supported');
    if (r <= 0 && refill()) return inputFailure();
    if (!(flags & NOSKIP)) {
      while (space(cur())) { nread++; if (--r > 0) p++; else if (refill()) return inputFailure(); }
    }
    const rd = (k) => (ub ? ub[k] : m[k]);
    if (ct === 'char') {
      if (width === 0) width = 1;
      let resid = width, out = '';
      for (;;) {                                                     // __fread, and the suppressed copy
        const take = Math.min(resid, r);
        for (let k = 0; k < take; k++) out += String.fromCharCode(rd(p + k));
        p += take; r -= take; resid -= take;
        if (resid === 0 || refill()) break;
      }
      if (!out.length) return inputFailure();
      nread += out.length;
      if (!(flags & SUPPRESS)) { stores.push({ bytes: out, nul: false }); nassigned++; }
    } else if (ct === 'ccl') {
      if (width === 0) width = Infinity;
      let out = '';
      while (tab[cur()]) {
        out += String.fromCharCode(cur()); r--; p++;
        if (--width === 0) break;
        if (r <= 0 && refill()) { if (!out.length) return inputFailure(); break; }
      }
      if (!out.length) return matchFailure();
      if (!(flags & SUPPRESS)) { stores.push({ bytes: out, nul: true }); nassigned++; }
      nread += out.length;
    } else if (ct === 'string') {
      if (width === 0) width = Infinity;
      let out = '';
      while (!space(cur())) {
        out += String.fromCharCode(cur()); r--; p++;
        if (--width === 0) break;
        if (r <= 0 && refill()) break;
      }
      nread += out.length;
      if (!(flags & SUPPRESS)) { stores.push({ bytes: out, nul: true }); nassigned++; }
    } else if (ct === 'int') {
      width = width === 0 || width > 512 ? 512 : width;               // --width > sizeof(buf) - 2, in size_t
      flags |= SIGNOK | NDIGITS | NZDIGITS;
      let buf = '';
      for (; width; width--) {
        const ch = cur();
        let ok = false;
        if (ch === 48) {
          if (base === 0) { base = 8; flags |= PFXOK; }
          if (flags & NZDIGITS) flags &= ~(SIGNOK | NZDIGITS | NDIGITS); else flags &= ~(SIGNOK | PFXOK | NDIGITS);
          ok = true;
        } else if (ch >= 49 && ch <= 55) { base = basefix[base]; flags &= ~(SIGNOK | PFXOK | NDIGITS); ok = true; }
        else if (ch === 56 || ch === 57) { base = basefix[base]; if (base > 8) { flags &= ~(SIGNOK | PFXOK | NDIGITS); ok = true; } }
        else if ((ch >= 65 && ch <= 70) || (ch >= 97 && ch <= 102)) { if (base > 10) { flags &= ~(SIGNOK | PFXOK | NDIGITS); ok = true; } }
        else if (ch === 43 || ch === 45) { if (flags & SIGNOK) { flags &= ~SIGNOK; flags |= HAVESIGN; ok = true; } }
        else if (ch === 120 || ch === 88) {
          if (flags & PFXOK && buf.length === 1 + (flags & HAVESIGN ? 1 : 0)) { base = 16; flags &= ~PFXOK; ok = true; }
        }
        if (!ok) break;
        buf += String.fromCharCode(ch);
        if (!step()) break;
      }
      if (flags & NDIGITS) {
        if (buf.length) ungetc(buf.charCodeAt(buf.length - 1));
        return matchFailure();
      }
      const last = buf.charCodeAt(buf.length - 1);
      if (last === 120 || last === 88) { buf = buf.slice(0, -1); ungetc(last); }
      if (!(flags & SUPPRESS)) {
        const res = strtoInt(buf, 0, base, 64, !(flags & UNSIGNED), 'apple').value;
        const bits = flags & POINTER ? Z.pointer : intBits(flags);
        stores.push({ int: bits, value: BigInt.asUintN(bits, BigInt(res)) });
        nassigned++;
      }
      nread += buf.length;
    } else {
      const text = parsefloat(width);
      if (!text.length) return matchFailure();
      if (!(flags & SUPPRESS)) {
        const kind = flags & (LONGDBL | LONG) ? 'double' : 'float';      // arm64: long double is double
        stores.push({ float: kind, bits: strtoFloat(text, 0, kind, 'apple').bits });
        nassigned++;
      }
      nread += text.length;
    }
  }
}
