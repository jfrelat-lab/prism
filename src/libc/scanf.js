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
 * `strto`: scan.js's dialect for the numbers.
 */
export function cscanf(src, fmt, { sizes = {}, strto = 'glibc' } = {}) {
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
