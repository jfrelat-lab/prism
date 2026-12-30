// borland-scan.js -- Borland C++ 3.1's number scanners, shared by its scanf (scanf.js) and its strto* (scan.js):
// CL.LIB's __scantol and MATHL.LIB's __scantod, disassembled, over a source that moves on every read, the end
// included, and back on every push-back, EOF included (sscanf's string and strtod's pointer both do).

import { xMul, xDiv, xOf, xExp, borlandPow10 } from './format.js';

export const BORLAND_CLASS = [
  0, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
  1, 2, 2, 2, 2, 3, 2, 2, 2, 2, 4, 2, 2, 2, 2, 2, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 2, 2, 2, 2, 2, 2,
  2, 2, 2, 2, 7, 10, 21, 10, 12, 9, 2, 2, 11, 2, 20, 14, 2, 2, 2, 2, 2, 8, 2, 2, 18, 2, 2, 16, 2, 16, 2, 2,
  2, 2, 2, 6, 7, 10, 10, 10, 12, 9, 2, 2, 13, 2, 17, 14, 19, 2, 2, 15, 2, 8, 2, 2, 18, 2, 2, 2, 2, 2, 2, 2,
];
export const bSpace = (c) => c >= 0 && c < 0x80 && BORLAND_CLASS[c] === 1;      // _ctype's _IS_SP: the same six
export const s16 = (v) => ((v & 0xffff) ^ 0x8000) - 0x8000;


/**
 * A reader over `src` ({ get() -> byte or -1, unget() }): `nchars` counts reads less push-backs, as the
 * scanners' count argument does, and `pos()` how far past the source's own position the reads went.
 */
export function borlandReader(src) {
  let past = 0;
  const R = { nchars: 0 };
  const get = () => { if (past) { past++; return -1; } const c = src.get(); if (c === -1) past++; return c; };
  const unget = () => { if (past) past--; else src.unget(); };
  // __scantol: { value (32 bits), status: -1 end of input, 0 no number, 1, 2 overflow }
  const scantol = (base, width) => {
    let c, neg = false;
    const fail = (status) => { unget(c); R.nchars--; return { value: 0, status }; };
    for (;;) { R.nchars++; c = get(); if (c < 0) return fail(-1); if (!bSpace(c)) break; }
    if (--width < 0) return fail(0);
    if (c === 43 || c === 45) {
      neg = c === 45;
      if (--width < 0) return fail(0);
      R.nchars++; c = get();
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
        R.nchars++; c = get(); base = 8;
        if ((c & 0xff) === 120 || (c & 0xff) === 88) { base = 16; next = 'read'; } else next = 'have';
      }
    } else {
      if (base > 36 || base < 2) return fail(0);
      if ((c & 0xff) !== 48) next = 'first';
      else if (base !== 16) next = 'read';
      else {
        if (--width < 0) return finish();
        R.nchars++; c = get();
        next = (c & 0xff) === 120 || (c & 0xff) === 88 ? 'read' : 'have';
      }
    }
    if (next === 'first') { const d = digit(c); if (d < 0) return fail(0); v = d; next = 'read'; }
    for (;;) {
      if (next === 'read') { if (--width < 0) return finish(); R.nchars++; c = get(); }
      next = 'read';
      const d = digit(c);
      if (d < 0) { unget(c); R.nchars--; return finish(); }
      const w = v * base + d;
      if (w > 0xffffffff) return { value: neg ? 0x80000000 | 0 : 0x7fffffff, status: 2 };
      v = w >>> 0;
    }
  };

  // __scantod: { x (an 80-bit {m, e}, 'inf' or 'nan', null for zero), neg, status }
  const scantod = (width) => {
    let c, neg = false, first = true, signseen = false, expneg = false, expover = 0, status = 1;
    let mant = 0n, si = null, di = -2;
    const fail = (st) => { if (width >= 0) { unget(c); R.nchars--; } return { x: null, neg, status: st }; };
    for (;;) { R.nchars++; c = get(); if (c < 0) return fail(-1); if (!bSpace(c)) break; }
    // the mantissa, as SCANTOD jumps: 'start' (the first character), 'read' (one more), 'digit' (look at it)
    let al = c & 0xff, fakeE = false, step = 'start';
    const word = (letters, value) => {
      for (const L of letters) {
        R.nchars++; c = get();
        if (--width < 0 || (c & 0xff) !== L) return fail(0);
      }
      return { x: value, neg, status: 1 };
    };
    for (;;) {
      if (step === 'start' || step === 'read') {
        if (--width < 0) { fakeE = true; break; }              // as if an 'e': nothing is pushed back
        if (step === 'read') {
          R.nchars++; c = get(); al = c & 0xff;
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
        R.nchars++; c = get();
        let ch = c & 0xff;
        if (ch === 43 || ch === 45) {
          if (ch === 45) expneg = true;
          if (--width < 0) break exp;
          R.nchars++; c = get(); ch = c & 0xff;
        }
        for (;;) {
          if (ch > 57 || ch < 48) { unget(c); R.nchars--; break exp; }
          e10 = (e10 * 10 + ch - 48) & 0xffff;
          if (s16(e10) > 0x1344) { e10 = 0; expover = 1; }
          if (--width < 0) break exp;
          R.nchars++; c = get(); ch = c & 0xff;
        }
      }
    } else { unget(c); R.nchars--; }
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
  Object.assign(R, { get, unget, scantol, scantod, past: () => past });
  return R;
}

/**
 * __scanrslt through __LDTRUNC(_huge_dble, x, double?): beyond the format's top exponent DBL_MAX (_huge_dble is
 * DBL_MAX here) or a float inf, and ERANGE; at the top rounded toward zero; a value below the bottom 0 and
 * ERANGE; infinities and NaNs as they are. `erange` is __LDTRUNC's alone.
 */
export function borlandFloatBits(r, kind) {
  const F = kind === 'double' ? { p: 53, bias: 1023, top: 0x43fe, low: 0x3bcd, max: 0x7fefffffffffffffn, inf: 0x7ff0000000000000n, nan: 0x7ff8000000000000n, w: 64n }
    : { p: 24, bias: 127, top: 0x407e, low: 0x3f6a, max: 0x7f800000n, inf: 0x7f800000n, nan: 0x7fc00000n, w: 32n };
  const sign = r.neg ? 1n << (F.w - 1n) : 0n;
  let bits, erange = false;
  if (r.x === null) bits = 0n;
  else if (r.x === 'inf') bits = F.inf;
  else if (r.x === 'nan') bits = F.nan;
  else {
    const x = r.x === 'max' ? { m: (1n << 64n) - 1n, e: 0x7ffe - 0x3fff - 63 } : r.x, dx = xExp(x);
    if (dx > F.top) { bits = F.max; erange = true; }
    else if (dx < F.low) { bits = 0n; erange = true; }
    else bits = x87Store(x, F, dx === F.top);
  }
  return { bits: bits | sign, erange };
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
