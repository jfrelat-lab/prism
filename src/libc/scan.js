// scan.js — C's text-to-number conversions, written once for the C libraries PRISM and MIRAGE stand in for:
// strtod, strtof and the strtol family (scanf's numeric conversions are built on the same automata).
//
// Each function reads a byte string (one char a byte) from an index and returns what C returns plus where
// it stopped, so it knows nothing of guest memory:
//   strtoFloat(s, i, 'double' | 'float') -> { value, bits, end, erange }   bits: the IEEE encoding, a BigInt
//   strtoInt(s, i, base, size, signed)    -> { value, end, errno }          value: the result's size-bit
//                                                                             pattern as a BigInt
// `end` is an index into s: where *endptr would point (i itself when nothing converts; null: not written). Held to glibc 2.36
// by tools/gate-libc-scan.mjs on tests/libc/scan-cases.mjs.

import { xRound, xScale10, xMul } from './format.js';

const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\v' || c === '\f' || c === '\r';
const lower = (c) => (c >= 'A' && c <= 'Z' ? String.fromCharCode(c.charCodeAt(0) + 32) : c);
const digitOf = (c) => {
  if (c === undefined) return 99;
  const n = c.charCodeAt(0);
  return n >= 48 && n <= 57 ? n - 48 : n >= 97 && n <= 122 ? n - 87 : n >= 65 && n <= 90 ? n - 55 : 99;
};
const ERANGE = 34, EINVAL = 22;

/** The formats: precision p (with the hidden bit), the smallest quantum's exponent, the exponent bias. */
const FORMATS = {
  double: { p: 53, qmin: -1074, bias: 1023, ebits: 11 },
  float: { p: 24, qmin: -149, bias: 127, ebits: 8 },
};
const bitLen = (n) => (n === 0n ? 0 : n.toString(2).length);

/*
 * num / den (both > 0) rounded to the format, to nearest, ties to even: the encoding without its sign and
 * whether the rounding lost anything. One rounding, from the exact value -- strtof must not go through a double.
 */
function roundRational(num, den, F) {
  const { p, qmin, bias, ebits } = F;
  let e = bitLen(num) - bitLen(den) - p;
  const scaled = (k) => (k >= 0 ? [num, den << BigInt(k)] : [num << BigInt(-k), den]);
  let [n, d] = scaled(e);
  if (n / d >= 1n << BigInt(p)) { e++; [n, d] = scaled(e); }
  else if (n / d < 1n << BigInt(p - 1)) { e--; [n, d] = scaled(e); }
  if (e < qmin) { e = qmin; [n, d] = scaled(e); }
  let q = n / d;
  const r = n - q * d, inexact = r !== 0n;
  if (2n * r > d || (2n * r === d && (q & 1n))) q++;
  if (q === 1n << BigInt(p)) { q >>= 1n; e++; }
  const emaxField = (1 << ebits) - 1;
  const top = 1n << BigInt(p - 1);
  if (q < top) return { bits: q, inexact, tiny: true };               // subnormal (or zero after rounding)
  const field = e + p - 1 + bias;
  if (field >= emaxField) return { bits: BigInt(emaxField) << BigInt(p - 1), inexact: true, overflow: true };
  return { bits: (BigInt(field) << BigInt(p - 1)) | (q - top), inexact, tiny: false };
}

const toNumber = (bits, kind) => {
  const v = new DataView(new ArrayBuffer(8));
  if (kind === 'float') { v.setUint32(0, Number(bits)); return v.getFloat32(0); }
  v.setBigUint64(0, bits); return v.getFloat64(0);
};

export function strtoFloat(s, i0, kind = 'double', dialect = 'glibc') {
  if (dialect === 'watcom') return watcomStrtod(s, i0, kind);
  if (dialect === 'djgpp') return djgppStrtod(s, i0, kind);
  if (dialect === 'ucrt') return ucrtStrtod(s, i0, kind);
  const F = FORMATS[kind], total = 1 + F.ebits + F.p - 1, signBit = 1n << BigInt(total - 1);
  let i = i0;
  while (isSpace(s[i])) i++;
  let neg = false;
  if (s[i] === '+' || s[i] === '-') { neg = s[i] === '-'; i++; }
  const done = (mag, end, erange = false) => {
    const bits = neg ? mag | signBit : mag;
    return { bits, value: toNumber(bits, kind), end, erange };
  };
  const word = (w) => [...w].every((c, k) => lower(s[i + k]) === c);
  if (word('inf')) {
    const inf = BigInt((1 << F.ebits) - 1) << BigInt(F.p - 1);
    return done(inf, word('infinity') ? i + 8 : i + 3);
  }
  if (word('nan')) {
    // nan(n-char-sequence): glibc reads the sequence as strtoull(.., 0) and keeps it when it is all a number;
    // strtoull's ERANGE stays in errno (strtod_nan_main.c)
    const quiet = (BigInt((1 << F.ebits) - 1) << BigInt(F.p - 1)) | (1n << BigInt(F.p - 2));
    let end = i + 3, payload = 0n, erange = false;
    if (dialect === 'apple') ({ payload, end } = appleNan(s, end));
    else if (s[end] === '(') {
      let j = end + 1;
      while (/[0-9A-Za-z_]/.test(s[j] ?? '')) j++;
      if (s[j] === ')') {
        const seq = s.slice(end + 1, j), r = strtoInt(seq, 0, 0, 64, false);
        if (r.end === seq.length && seq.length) payload = BigInt.asUintN(64, r.value) & ((1n << BigInt(F.p - 2)) - 1n);
        erange = r.errno === ERANGE;
        end = j + 1;
      }
    }
    if (dialect === 'glibc-2.24') neg = false;                        // "-nan" is a positive NaN before 2.25
    return done(quiet | (payload & ((1n << BigInt(F.p - 2)) - 1n)), end, erange);
  }
  let num = 0n, exp = 0, any = false, end = i0;
  const hex = s[i] === '0' && lower(s[i + 1]) === 'x' && (digitOf(s[i + 2]) < 16 || (s[i + 2] === '.' && digitOf(s[i + 3]) < 16));
  const radix = hex ? 16 : 10, R = BigInt(radix);
  if (hex) i += 2;
  const take = (c, frac) => { num = num * R + BigInt(digitOf(c)); if (frac) exp--; };
  for (; digitOf(s[i]) < radix; i++) { take(s[i], false); any = true; }
  if (s[i] === '.') {
    let j = i + 1;
    for (; digitOf(s[j]) < radix; j++) { take(s[j], true); any = true; }
    if (any) i = j;
  }
  if (!any) { neg = false; return done(0n, i0); }
  end = i;
  // The exponent, only when digits follow the e or p (and its sign)
  if (lower(s[i]) === (hex ? 'p' : 'e')) {
    let j = i + 1, eneg = false;
    if (s[j] === '+' || s[j] === '-') { eneg = s[j] === '-'; j++; }
    if (digitOf(s[j]) < 10) {
      let x = 0;
      for (; digitOf(s[j]) < 10; j++) if (x < 1e9) x = x * 10 + digitOf(s[j]);
      exp = hex ? exp * 4 + (eneg ? -x : x) : exp + (eneg ? -x : x);
      end = j;
    } else if (hex) exp *= 4;
  } else if (hex) exp *= 4;
  if (num === 0n) return done(0n, end);
  // magnitude: num * radix^exp, with radix 2 for hex once the exponent is in bits
  const mag = bitLen(num) * (hex ? 1 : Math.log2(10)) + exp * (hex ? 1 : Math.log2(10));
  if (mag > 20000) return done(BigInt((1 << F.ebits) - 1) << BigInt(F.p - 1), end, true);
  if (mag < -20000) return done(0n, end, true);
  const base = hex ? 2n : 10n;
  const r = exp >= 0 ? roundRational(num * base ** BigInt(exp), 1n, F) : roundRational(num, base ** BigInt(-exp), F);
  let over = Boolean(r.overflow);
  if (over && dialect === 'glibc-2.24') {                             // before 2.25, only a value past the range is ERANGE,
    const lim = 1n << BigInt(F.bias + 1);                             // not one that rounds up to infinity
    over = exp >= 0 ? num * base ** BigInt(exp) >= lim : num >= lim * base ** BigInt(-exp);
  }
  // Apple's flags any subnormal a decimal string gives, exact or not (a hex one only when inexact, as glibc)
  const tiny = Boolean(r.tiny && (r.inexact || (dialect === 'apple' && !hex && r.bits !== 0n)));
  return done(r.bits, end, over || tiny);
}

/*
 * Apple's parseNan (Libc's stdlib/strtofp.c, which replaced gdtoa's strtod): the payload is octal after "(0",
 * hex after "(0x" (a small x only), decimal otherwise, kept modulo 2^128; anything else before a ')' is skipped
 * with the payload 0, and with no ')' at all only "nan" is read.
 */
function appleNan(s, p) {
  const endNan = p;
  if (s[p] !== '(') return { payload: 0n, end: p };
  let base = 10;
  if (s[++p] === '0') { p++; if (s[p] === 'x') { base = 16; p++; } else base = 8; }
  let v = 0n;
  for (; digitOf(s[p]) < base; p++) v = BigInt.asUintN(128, v * BigInt(base) + BigInt(digitOf(s[p])));
  if (s[p] === ')') return { payload: v, end: p + 1 };
  while (p < s.length && s[p] !== ')' && s[p] !== '\0') p++;
  return { payload: 0n, end: s[p] === ')' ? p + 1 : endNan };
}

/** strtol, strtoul, strtoll, strtoull: `size` 32 or 64 bits. */
export function strtoInt(s, i0, base, size, signed, dialect = 'glibc') {
  if (dialect === 'watcom') return watcomStol(s, i0, base, size, signed);
  if (dialect === 'djgpp') return djgppStol(s, i0, base, size, signed);
  if (dialect === 'ucrt') return ucrtStol(s, i0, base, size, signed);
  if (base < 0 || base === 1 || base > 36) return { value: 0n, end: dialect === 'apple' ? i0 : null, errno: EINVAL };   // glibc: *endptr untouched
  let i = i0;
  while (isSpace(s[i])) i++;
  let neg = false;
  if (s[i] === '+' || s[i] === '-') { neg = s[i] === '-'; i++; }
  if ((base === 0 || base === 16) && s[i] === '0' && lower(s[i + 1]) === 'x' && digitOf(s[i + 2]) < 16) { i += 2; base = 16; }
  else if (base === 0) base = s[i] === '0' ? 8 : 10;
  const start = i, B = BigInt(base);
  let mag = 0n;
  for (; digitOf(s[i]) < base; i++) mag = mag * B + BigInt(digitOf(s[i]));
  if (i === start) return { value: 0n, end: i0, errno: dialect === 'apple' ? EINVAL : 0 };    // Apple's (FreeBSD's): EINVAL
  const N = BigInt(size);
  if (signed) {
    const max = (1n << (N - 1n)) - 1n;
    if (!neg && mag > max) return { value: max, end: i, errno: ERANGE };
    if (neg && mag > max + 1n) return { value: BigInt.asUintN(size, -(max + 1n)), end: i, errno: ERANGE };
    return { value: BigInt.asUintN(size, neg ? -mag : mag), end: i, errno: 0 };
  }
  const umax = (1n << N) - 1n;
  if (mag > umax) return { value: umax, end: i, errno: ERANGE };
  return { value: BigInt.asUintN(size, neg ? -mag : mag), end: i, errno: 0 };
}

/*
 * Open Watcom's (bld/mathlib/c/strtod.c with _LONG_DOUBLE_, bld/clib/convert/c/strtol.c, strtoll.c), as written.
 * strtod: at most 19 significant digits, the rest dropped; the integer they make exact in the x87's 80 bits
 * (__ZBuf2LD), scaled by _LDScale10x in that format, then stored as a double by the x87 (__iLDFD), one rounding.
 * Hex digits past 16 move the exponent by their count less 64, a slip fixed after 2.0. strtof is strtod's
 * double made a float. "nan(" with no ")" stops after the "(", and a sign or "0x" alone is consumed.
 */
const EDOM = 33;
const WATCOM_NAN = 0x7ff8000000000000n, WATCOM_INF = 0x7ff0000000000000n, D_SIGN = 1n << 63n;

function watcomSubject(s, i) {
  while (isSpace(s[i])) i++;
  let neg = false;
  if (s[i] === '+') i++; else if (s[i] === '-') { neg = true; i++; }
  const is = (k, c) => lower(s[k]) === c;
  if (is(i, 'n')) {
    if (is(++i, 'a') && is(++i, 'n')) {
      if (s[++i] === '(') {
        let p = ++i;
        while (/[0-9A-Za-z_]/.test(s[p] ?? '')) p++;
        if (s[p] === ')') i = p + 1;
      }
      return { neg, nan: true, i };
    }
    return { neg, invalid: true, i };            // flags = INVALID_SEQ drops the sign
  }
  if (is(i, 'i')) {
    if (is(++i, 'n') && is(++i, 'f')) {
      let p = i;
      if (is(++p, 'i') && is(++p, 'n') && is(++p, 'i') && is(++p, 't') && is(++p, 'y')) i = p;
      return { neg, inf: true, i: i + 1 };
    }
    return { neg, invalid: true, i };
  }
  if (s[i] === '0' && is(i + 1, 'x')) return { neg, hex: true, i: i + 2 };
  return { neg, i };
}

/** parse_float: { digits (significant, at most MAX), exponent, end }; digits '' when there are none. */
function watcomParse(hex, s, input) {
  let i = input, dot = false, present = false, sig = '', nsig = 0, fdigits = 0, exponent = 0, flag = 0x30, chr;
  for (;;) {
    chr = s[i++];
    if (chr === '.') { if (dot) break; dot = true; continue; }
    if (digitOf(chr) >= (hex ? 16 : 10)) break;
    if (dot) fdigits++;
    flag |= chr.charCodeAt(0);
    if (flag !== 0x30) { if (nsig < 32) sig += chr; nsig++; }
    present = true;
  }
  if (!present) return { digits: '', exponent: 0, end: input };
  if (lower(chr) === (hex ? 'p' : 'e')) {
    const p = i - 1;
    let eneg = false, any = false;
    if (s[i] === '+') i++; else if (s[i] === '-') { eneg = true; i++; }
    const max = hex ? 10000 : 2000;
    for (; digitOf(s[i]) < 10; i++) { if (exponent < max) exponent = exponent * 10 + digitOf(s[i]); any = true; }
    if (eneg) exponent = -exponent;
    if (!any) { i = p; exponent = 0; }
    // (a sign with no digits leaves -0: the same)
  } else i--;
  const max = hex ? 16 : 19, size = hex ? 4 : 1;
  exponent -= fdigits * size;
  if (nsig > max) { exponent += nsig - max * size; nsig = max; }     // sic: fixed after 2.0 (3172f940a7, 2026-12-24)
  while (nsig > 0 && sig[nsig - 1] === '0') { exponent += size; nsig--; }
  return { digits: sig.slice(0, nsig), exponent, end: i };
}

/** __iLDFD, with the x87 (xfloat.h: fld tbyte, fstp qword): m * 2^(E - 0x3fff - 63) rounded once to a double. */
function watcomLdfd(m, E, neg) {
  const k = E - 0x3fff - 63, r = k >= 0 ? roundRational(m << BigInt(k), 1n, FORMATS.double) : roundRational(m, 1n << BigInt(-k), FORMATS.double);
  return (neg ? D_SIGN : 0n) | r.bits;
}

function watcomStrtod(s, i0, kind) {
  const sub = watcomSubject(s, i0);
  let bits, end, erange = false;
  if (sub.nan || sub.inf) { bits = (sub.nan ? WATCOM_NAN : WATCOM_INF) | (sub.neg ? D_SIGN : 0n); end = sub.i; }
  else {
    const neg = sub.invalid ? false : sub.neg;
    const r = watcomParse(sub.hex, s, sub.i);
    end = r.end;
    if (!r.digits) bits = neg ? D_SIGN : 0n;
    else {
      let m, E, exponent = r.exponent;
      if (sub.hex) {
        let v = BigInt('0x' + r.digits.padEnd(16, '0'));
        exponent += 4 * r.digits.length;
        while (!(v & (1n << 63n))) { v <<= 1n; exponent--; }
        exponent--;
        m = v; E = 0x3fff + exponent;
      } else {
        let x = xRound(BigInt(r.digits), 0);
        if (exponent) {
          let sc = exponent;
          if (sc > 4932) { x = xScale10(x, 4932); sc -= 4932; } else if (sc < -4932) { x = xScale10(x, -4932); sc += 4932; }
          x = xScale10(x, sc);
        }
        m = x.m; E = x.e + 63 + 0x3fff;
        if (E >= 0x7fff) { m = 1n << 63n; E = 0x7fff; } else if (E <= 0) { m = 0n; E = 0; }
      }
      const mag = exponent + r.digits.length - 1, type = mag > 4932 ? 'over' : mag < -4932 ? 'under' : 'nonzero';
      const rcNeg = type !== 'nonzero' && neg;
      if (E >= 0x3fff + 0x400) { erange = true; bits = WATCOM_INF | (rcNeg ? D_SIGN : 0n); }
      else {
        bits = watcomLdfd(m, E, neg);
        const ef = (bits >> 52n) & 0x7ffn;
        if (E < 0x3fff - 0x3ff - 51) erange = (bits & ~D_SIGN) === 0n || ef === 0n;
        else erange = type === 'over' || ef === 0n || ef === 0x7ffn;
      }
    }
  }
  if (kind === 'float') bits = doubleToFloat(bits);
  return { bits, value: toNumber(bits, kind), end, erange };
}
/** A double's bits as the float the x87 stores (to nearest, ties to even; a NaN keeps its sign and top bits). */
function doubleToFloat(b) {
  const sign = (b >> 63n) << 31n, ef = (b >> 52n) & 0x7ffn;
  if (ef === 0x7ffn) return sign | 0x7f800000n | ((b >> 29n) & 0x7fffffn) | ((b & 0xfffffffffffffn) ? 0x400000n : 0n);
  const v = new DataView(new ArrayBuffer(8)); v.setBigUint64(0, b); v.setFloat32(0, v.getFloat64(0));
  return BigInt(v.getUint32(0));
}

function watcomStol(s, i0, base, size, signed) {
  let i = i0;
  while (isSpace(s[i])) i++;
  let neg = false;
  if (s[i] === '-') { neg = true; i++; } else if (s[i] === '+') i++;
  const hexstr = s[i] === '0' && lower(s[i + 1]) === 'x';
  if (base === 0) base = hexstr ? 16 : s[i] === '0' ? 8 : 10;
  if (base < 2 || base > 36) return { value: 0n, end: i0, errno: EDOM };
  if (base === 16 && hexstr) i += 2;
  const start = i, N = BigInt(size), umax = (1n << N) - 1n, B = BigInt(base);
  let v = 0n, over = false;
  for (; digitOf(s[i]) < base; i++) { v = v * B + BigInt(digitOf(s[i])); if (v > umax) { over = true; v &= umax; } }
  const end = i === start ? i0 : i, top = 1n << (N - 1n);
  if (signed && (v & top) && !(v === top && neg)) over = true;
  if (over) return { value: !signed ? umax : neg ? top : top - 1n, end, errno: ERANGE };
  return { value: BigInt.asUintN(size, neg ? -v : v), end, errno: 0 };
}

/*
 * DJGPP 2.05's (src/libc/ansi/stdlib/strtod.c, c99/stdlib/strtof.c, strtol.c and its three siblings), as written,
 * its long double the x87's 80 bits (precision control 64 bits). strtod: r = r*10 + digit, then for the fraction
 * r += d*digit with d stepping by *= 0.1L, then one *10 or *0.1L an exponent unit, stopping at DBL_MAX or below
 * 2^-1075; the result rounded once when stored. Hex: at most 15 (float 7) significant digits, the last rounded half
 * up. NaN payloads are read by strtoull(.., 16) (strtof: strtoul(.., 0)) and stored where the quiet bit was, which
 * the x87 then sets again. No conversion: errno EINVAL and *endptr where it was, before any blank.
 */
const xAdd = (a, b) => {
  if (a.m === 0n) return b; if (b.m === 0n) return a;
  const e = Math.min(a.e, b.e);
  return xRound((a.m << BigInt(a.e - e)) + (b.m << BigInt(b.e - e)), e);
};
/** The 80-bit value nearest num/den (> 0), as gcc reads a long double literal. */
function xRational(num, den) {
  const k = Math.max(0, 66 + bitLen(den) - bitLen(num)), n = num << BigInt(k), q = n / den;
  return xRound(q, -k, n % den !== 0n);
}
const xDecimal = (str) => {
  const [mant, ex = '0'] = str.split('e'), [ip, fp = ''] = mant.split('.'), e = +ex - fp.length, n = BigInt(ip + fp);
  return e >= 0 ? xRational(n * 10n ** BigInt(e), 1n) : xRational(n, 10n ** BigInt(-e));
};
const xCmp = (a, b) => (a.m === 0n || b.m === 0n ? (a.m > b.m ? 1 : a.m < b.m ? -1 : 0) : a.e !== b.e ? (a.e < b.e ? -1 : 1) : a.m < b.m ? -1 : a.m > b.m ? 1 : 0);
const xStore = (x, F) => (x.m === 0n ? 0n : x.e >= 0 ? roundRational(x.m << BigInt(x.e), 1n, F).bits : roundRational(x.m, 1n << BigInt(-x.e), F).bits);
const DJ = {
  double: { F: FORMATS.double, maxDigits: 15, top: 63, keep: 11, emax: 1023, emin: -1022, under: xDecimal('2.47032822920623272088e-324'),
    max: xRational((2n ** 53n - 1n) * 2n ** 971n, 1n), width: 64 },
  float: { F: FORMATS.float, maxDigits: 7, top: 31, keep: 8, emax: 127, emin: -126, under: xDecimal('7.00649232162408535461e-46'),
    max: xRational((2n ** 24n - 1n) * 2n ** 104n, 1n), width: 32 },
};
const X_TENTH = xDecimal('0.1'), X_TEN = xRound(10n, 0);

function djgppStrtod(s, i0, kind) {
  const K = DJ[kind], { F } = K, W = BigInt(K.width), WM = (1n << W) - 1n, total = BigInt(1 + F.ebits + F.p - 1);
  const signBit = 1n << (total - 1n), infBits = BigInt((1 << F.ebits) - 1) << BigInt(F.p - 1);
  const out = (bits, end, erange = false) => ({ bits, value: toNumber(bits, kind), end, erange });
  let i = i0;
  while (isSpace(s[i])) i++;
  if (s[i] === undefined) return out(0n, i0);
  let neg = false;
  if (s[i] === '+') i++; else if (s[i] === '-') { neg = true; i++; }
  const sgn = neg ? signBit : 0n;
  const word = (w, at = i) => [...w].every((c, k) => lower(s[at + k]) === c);
  if (word('inf')) return out(sgn | infBits, word('inity', i + 3) ? i + 8 : i + 3);
  if (word('nan')) {
    // NAN is the float 0x7fffffff, made a double 0x7fffffffe0000000; a payload replaces its whole significand
    const quiet = 1n << BigInt(F.p - 2), mask = (1n << BigInt(F.p - 1)) - 1n, NAN = kind === 'float' ? 0x7fffffn : 0xfffffe0000000n;
    if (s[i + 3] === '(') {
      const r = djgppStol(s, i + 4, kind === 'float' ? 0 : 16, K.width, false);
      const at = r.end === i + 4 ? i + 4 : r.end;
      if (s[at] === ')') {
        const bits = r.value & mask;
        return out(sgn | infBits | (bits ? bits | quiet : NAN), at + 1, r.errno === ERANGE);   // the x87 quiets it
      }
    }
    return out(sgn | infBits | NAN, i + 3);
  }
  if (word('0x') && (s[i + 2] === '.' || digitOf(s[i + 2]) < 16)) {
    const md = K.maxDigits, shl = (v, n) => (v << BigInt(((n % K.width) + K.width) % K.width)) & WM;   // x86 masks the count
    let binExp = 0, intDigits = 0, digits = 0, mant = 0n, msb = 0n, flags = 0;
    i += 2;
    while (intDigits < md && digitOf(s[i]) < 16) { flags = 1; mant = ((mant << 4n) | BigInt(digitOf(s[i]))) & WM; if (mant) intDigits++; i++; }
    if (intDigits) {
      for (digits = 0; digitOf(s[i]) < 16; i++) digits++;
      binExp = intDigits * 4 - 1;
      for (msb = shl(1n, binExp); !(mant & msb); msb >>= 1n) binExp--;
      binExp += digits * 4; intDigits += digits;
    }
    digits = intDigits;
    if (s[i] === '.') {
      let zeros = 0;
      i++;
      while (digits - zeros < md && digitOf(s[i]) < 16) { flags = 1; digits++; mant = ((mant << 4n) | BigInt(digitOf(s[i]))) & WM; if (mant === 0n) zeros++; i++; }
      if (!intDigits && mant) {
        binExp = -zeros * 4;
        for (msb = shl(1n, digits * 4 + binExp); !(mant & msb); msb >>= 1n) binExp--;
      } else if (digits - intDigits > 0) msb = shl(msb, (digits - intDigits) * 4);
    }
    if (!flags) return out(0n, i0);
    if (digits >= md && (mant & 0xfn) > 7n) {
      mant = (mant + 0x10n) & WM;
      if (!(mant & msb)) { mant >>= 1n; binExp++; }
    }
    if (mant) { while (!(mant & (1n << BigInt(K.top)))) mant = (mant << 1n) & WM; mant >>= BigInt(K.keep); }
    while (digitOf(s[i]) < 16) i++;
    if (lower(s[i]) === 'p' && (digitOf(s[i + 1]) < 10 || ((s[i + 1] === '+' || s[i + 1] === '-') && digitOf(s[i + 2]) < 10))) {
      let x = 0, es = 1;
      i++;
      if (s[i] === '+') i++; else if (s[i] === '-') { es = -1; i++; }
      while ((Math.imul(es, x) + binExp | 0) < K.emax + 1 && digitOf(s[i]) < 10) { x = (Math.imul(x, 10) + digitOf(s[i])) | 0; i++; }
      binExp = (binExp + Math.imul(es, x)) | 0;
      while (digitOf(s[i]) < 10) i++;
    }
    if (!mant) return out(sgn, i);
    if (binExp > K.emax) return out(sgn | infBits, i, true);
    if (binExp < K.emin) return out(0n, i, true);
    const field = BigInt((binExp + F.bias) & ((1 << F.ebits) - 1));
    return out(sgn | (field << BigInt(F.p - 1)) | (mant & ((1n << BigInt(F.p - 1)) - 1n)), i);
  }
  let r = { m: 0n, e: 0 }, any = false;
  for (; digitOf(s[i]) < 10; i++) { any = true; r = xAdd(xMul(r, X_TEN), xRound(BigInt(digitOf(s[i])), 0)); }
  if (s[i] === '.') {
    let d = X_TENTH;
    for (i++; digitOf(s[i]) < 10; i++) { any = true; r = xAdd(r, xMul(d, xRound(BigInt(digitOf(s[i])), 0))); d = xMul(d, X_TENTH); }
  }
  if (!any) return out(0n, i0);
  const end0 = i;
  let e = 0, esign = 1, end = end0;
  if (lower(s[i]) === 'e' && (digitOf(s[i + 1]) < 10 || ((s[i + 1] === '+' || s[i + 1] === '-') && digitOf(s[i + 2]) < 10))) {
    i++;
    if (s[i] === '+') i++; else if (s[i] === '-') { esign = -1; i++; }
    for (; digitOf(s[i]) < 10; i++) e = (Math.imul(e, 10) + digitOf(s[i])) | 0;
    end = i;
  }
  let erange = false, inf = false;
  // (its `if (e < 0)` overflow test is gone from the library: e is int, and gcc took its overflow for impossible)
  const n = (e + 1) | 0;
  if (esign < 0) {
    for (let k = 1; k < n; k++) { r = xMul(r, X_TENTH); if (xCmp(r, K.under) < 0) { erange = true; r = { m: 0n, e: 0 }; break; } }
  } else if (r.m !== 0n) {
    for (let k = 1; k < n; k++) { r = xMul(r, X_TEN); if (xCmp(r, K.max) > 0) { erange = true; inf = true; break; } }
  }
  return out(sgn | (inf ? infBits : xStore(r, F)), end, erange);
}

function djgppStol(s, i0, base, size, signed) {
  let i = i0;
  while (isSpace(s[i])) i++;
  let neg = false;
  if (s[i] === '-') { neg = true; i++; } else if (s[i] === '+') i++;
  if ((base === 0 || base === 16) && s[i] === '0' && lower(s[i + 1]) === 'x') { i += 2; base = 16; }
  if (base === 0) base = s[i] === '0' ? 8 : 10;
  const N = BigInt(size), umax = (1n << N) - 1n, lim = signed ? (neg ? 1n << (N - 1n) : (1n << (N - 1n)) - 1n) : umax, B = BigInt(base);
  let v = 0n, any = 0;
  for (; ; i++) {
    const c = digitOf(s[i]);
    if (c >= base || c >= 36) break;
    if (any < 0 || v * B + BigInt(c) > lim) any = -1; else { any = 1; v = v * B + BigInt(c); }
  }
  const end = any ? i : i0;
  if (any < 0) return { value: !signed ? umax : neg ? 1n << (N - 1n) : lim, end, errno: ERANGE };
  return { value: BigInt.asUintN(size, neg ? -v : v), end, errno: 0 };
}

/*
 * The UCRT's (ucrtbase.dll 10.0.26624), transcribed from the Windows SDK's sources: corecrt_internal_strtox.h's
 * parse_floating_point_from_source, convert_decimal_string_to_floating_type_common and
 * assemble_floating_point_value, over corecrt_internal_big_integer.h's fixed-size big_integer; strtod.cpp,
 * strtox.cpp. ucrtParseFloat and ucrtFloatBits are scanf.js's too, over its width-bounded source.
 *   - 768 significant digits are kept and the rest only counted; zeros after the last kept digit are dropped;
 *   - the integer part and the fraction are converted apart, the fraction by one long division to the bits
 *     still wanted, then rounded once with a "tail" flag; a big_integer that would pass 115 32-bit elements
 *     is overflow (integer part) or underflow (fraction's denominator), and an exponent past +-5200 too;
 *   - ERANGE only when the result is infinity or zero from a non-zero string: a subnormal is no error;
 *   - nan(snan) has mantissa 1, nan(ind) is the negative quiet NaN, any other NaN every mantissa bit;
 *   - strtol: a "0x" with no digit after it still sets base 16, and converts nothing.
 */
const U_ELEMENTS = 115;                                   // big_integer::element_count: (1074 + 2552 + 32) / 32
const uLimbs = (v) => (v === 0n ? 0 : Math.ceil(bitLen(v) / 32));
const uBig = (v) => ({ v, used: uLimbs(v) });
const uFail = (x) => { x.v = 0n; x.used = 0; return false; };
const uSet = (x, v, cap) => (uLimbs(v) > cap ? uFail(x) : ((x.v = v), (x.used = uLimbs(v)), true));
const uMulSmall = (x, m) => uSet(x, x.v * BigInt(m), U_ELEMENTS);
// multiply(big_integer&, big_integer const&): the product may not reach element_count elements
const uMulBig = (x, y) => {
  if (y.used <= 1) return uMulSmall(x, y.v);
  if (x.used <= 1) { const k = x.v; x.v = y.v; x.used = y.used; return uMulSmall(x, k); }
  return uSet(x, x.v * y.v, U_ELEMENTS - 1);
};
// multiply_by_power_of_ten: by 10^(10k) from its table, at most 10^380 at a time, then by 10^(power % 10)
const uMulPow10 = (x, power) => {
  for (let large = Math.floor(power / 10); large !== 0;) {
    const cur = Math.min(large, 38);
    if (!uMulBig(x, uBig(10n ** BigInt(10 * cur)))) return uFail(x);
    large -= cur;
  }
  return power % 10 === 0 || uMulSmall(x, 10 ** (power % 10));
};
const uAdd = (x, a) => a === 0 || uSet(x, x.v + BigInt(a), U_ELEMENTS);
const uBsr = (x) => bitLen(x.v);
// shift_left: at element_count it drops the top element rather than fail when no bit spills past it
const uShiftLeft = (x, n) => {
  if (x.used === 0) return true;
  const unit = Math.floor(n / 32), bit = n % 32;
  const top = Number(x.v >> BigInt((x.used - 1) * 32));
  const spills = bit > Math.clz32(top);
  if (x.used + unit > U_ELEMENTS || (x.used + unit === U_ELEMENTS && spills)) return uFail(x);
  const maxDest = Math.min(x.used + unit, U_ELEMENTS - 1), used = spills ? maxDest + 1 : maxDest;
  x.v = BigInt.asUintN(32 * used, x.v << BigInt(n));
  x.used = uLimbs(x.v);
  return true;
};
// accumulate_decimal_digits_into_big_integer: nine digits at a time
const uAccumulate = (digits, x) => {
  let acc = 0, n = 0;
  for (const d of digits) {
    if (n === 9) { uMulSmall(x, 1e9); uAdd(x, acc); acc = 0; n = 0; }
    acc = acc * 10 + d; n++;
  }
  if (n) { uMulPow10(x, n); uAdd(x, acc); }
};
const UFT = {
  double: { mbits: 53, maxE: 1023, minE: -1022, bias: 1023, ebits: 11 },
  float: { mbits: 24, maxE: 127, minE: -126, bias: 127, ebits: 8 },
};
const uSign = (F, neg) => (neg ? 1n << BigInt(F.ebits + F.mbits - 1) : 0n);
const uExpMask = (F) => ((1n << BigInt(F.ebits)) - 1n) << BigInt(F.mbits - 1);
const U_INF = (F, neg) => ({ bits: uSign(F, neg) | uExpMask(F), erange: true });
const U_ZERO = (F, neg) => ({ bits: uSign(F, neg), erange: true });
// right_shift_with_rounding, to nearest
const uShiftRound = (value, shift, zeroTail) => {
  if (shift >= 64) return 0n;
  const S = BigInt(shift), lsb = (value >> S) & 1n, round = (value >> (S - 1n)) & 1n;
  const tail = !zeroTail || (value & ((1n << (S - 1n)) - 1n)) !== 0n;
  return (value >> S) + (round && (tail || lsb) ? 1n : 0n);
};
// assemble_floating_point_value: [sign] mantissa * 2^(exponent - its bit count + 1)
function uAssemble(F, m0, e0, neg, zeroTail) {
  const shift = F.mbits - bitLen(m0), ne = e0 - shift;
  let m = m0, e = ne;
  if (ne > F.maxE) return U_INF(F, neg);
  if (ne < F.minE) {
    const dshift = shift + ne + F.bias - 1;
    e = -F.bias;
    if (dshift < 0) {
      m = uShiftRound(m, -dshift, zeroTail);
      if (m === 0n) return U_ZERO(F, neg);
      if (m > (1n << BigInt(F.mbits - 1)) - 1n) e = e0 - (dshift + 1) - shift;
    } else m = BigInt.asUintN(64, m << BigInt(dshift));
  } else if (shift < 0) {
    m = uShiftRound(m, -shift, zeroTail);
    if (m > (1n << BigInt(F.mbits)) - 1n) { m >>= 1n; e++; if (e > F.maxE) return U_INF(F, neg); }
  } else if (shift > 0) m = BigInt.asUintN(64, m << BigInt(shift));
  const field = BigInt.asUintN(F.ebits, BigInt(e + F.bias)) << BigInt(F.mbits - 1);
  return { bits: uSign(F, neg) | field | (m & ((1n << BigInt(F.mbits - 1)) - 1n)), erange: false };
}
// assemble_floating_point_value_from_big_integer: its top 64 bits, the rest folded into the tail flag
function uFromBig(F, iv, ibits, neg, frac) {
  const base = F.mbits - 1, limb = (k) => (iv.v >> BigInt(32 * k)) & 0xffffffffn;
  if (ibits <= 64) return uAssemble(F, BigInt.asUintN(64, iv.v), base, neg, !frac);
  const topBits = ibits % 32, topIdx = Math.floor(ibits / 32), bottom = topIdx - 2;
  let zeroTail = !frac, m;
  if (topBits === 0) m = limb(bottom) + (limb(bottom + 1) << 32n);
  else {
    const tmask = (1n << BigInt(topBits)) - 1n;
    m = ((limb(topIdx) & tmask) << BigInt(64 - topBits)) + (limb(topIdx - 1) << BigInt(32 - topBits))
      + ((limb(bottom) & (0xffffffffn & ~tmask)) >> BigInt(topBits));
    zeroTail = zeroTail && (limb(bottom) & tmask) === 0n;
  }
  for (let i = 0; i !== bottom; i++) zeroTail = zeroTail && limb(i) === 0n;
  return uAssemble(F, BigInt.asUintN(64, m), base + bottom * 32 + topBits, neg, zeroTail);
}
function uDecimal(F, digits, exponent, neg) {
  const req = F.mbits + 1;
  const pos = Math.max(0, exponent), present = Math.min(pos, digits.length), missing = pos - present;
  const intD = digits.slice(0, present), fracD = digits.slice(present);
  const iv = uBig(0n);
  uAccumulate(intD, iv);
  if (missing > 0 && !uMulPow10(iv, missing)) return U_INF(F, neg);
  const ibits = uBsr(iv);
  if (ibits >= req || fracD.length === 0) return uFromBig(F, iv, ibits, neg, fracD.length !== 0);
  const num = uBig(0n), den = uBig(1n);
  uAccumulate(fracD, num);
  if (!uMulPow10(den, fracD.length + (exponent < 0 ? -exponent : 0))) return U_ZERO(F, neg);
  const nb = uBsr(num), db = uBsr(den), fshift = db > nb ? db - nb : 0;
  if (fshift > 0) uShiftLeft(num, fshift);
  const reqFrac = req - ibits;
  let remaining = reqFrac;
  if (ibits > 0) {
    if (fshift > remaining) return uFromBig(F, iv, ibits, neg, true);
    remaining -= fshift;
  }
  const fexp = num.v < den.v ? fshift + 1 : fshift;
  uShiftLeft(num, remaining);
  let fm = BigInt.asUintN(64, den.v ? num.v / den.v : 0n), zeroTail = den.v ? num.v % den.v === 0n : true;
  const fmb = bitLen(fm);
  if (fmb > reqFrac) {
    const sh = BigInt(fmb - reqFrac);
    zeroTail = zeroTail && (fm & ((1n << sh) - 1n)) === 0n;
    fm >>= sh;
  }
  const complete = BigInt.asUintN(64, (BigInt.asUintN(64, iv.v) << BigInt(reqFrac)) + fm);
  return uAssemble(F, complete, ibits > 0 ? ibits - 2 : -fexp - 1, neg, zeroTail);
}
function uHex(F, digits, exponent, neg) {
  let m = 0n, e = exponent + F.mbits - 1, k = 0;
  const nmask = (1n << BigInt(F.mbits)) - 1n;
  while (k < digits.length && m <= nmask) { m = m * 16n + BigInt(digits[k++]); e -= 4; }
  let zeroTail = true;
  while (k < digits.length && zeroTail) zeroTail = digits[k++] === 0;
  return uAssemble(F, m, e, neg, zeroTail);
}

const uSpace = (c) => c === 32 || (c >= 9 && c <= 13);
const uDigit = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 122 ? c - 87 : c >= 65 && c <= 90 ? c - 55 : -1);

/**
 * parse_floating_point_from_source over `src` { get() -> char code (0 at the end), unget(c), save(), restore(state)
 * -> false when it cannot step back }: { kind: dec|hex|zero|inf|qnan|snan|ind|none|overflow|underflow, neg,
 * digits (values, 768 at most, trailing zeros dropped), exponent }.
 */
export function ucrtParseFloat(src) {
  let stored = src.save(), c = src.get();
  const restore = () => { src.unget(c); c = 0; return src.restore(stored); };
  const nextChars = (word) => {
    for (const w of word) { if (c !== w.charCodeAt(0) && c !== w.toLowerCase().charCodeAt(0)) return false; c = src.get(); }
    return true;
  };
  while (uSpace(c)) c = src.get();
  const neg = c === 45;
  if (c === 45 || c === 43) c = src.get();
  if (c === 73 || c === 105) {
    if (!nextChars('INF')) return (restore(), { kind: 'none' });
    src.unget(c); stored = src.save(); c = src.get();
    if (!nextChars('INITY')) return { kind: restore() ? 'inf' : 'none', neg };
    src.unget(c); return { kind: 'inf', neg };
  }
  if (c === 78 || c === 110) {
    if (!nextChars('NAN')) return (restore(), { kind: 'none' });
    src.unget(c); stored = src.save(); c = src.get();
    if (c !== 40) return { kind: restore() ? 'qnan' : 'none', neg };
    c = src.get();
    if (nextChars('SNAN)')) { src.unget(c); return { kind: 'snan', neg }; }
    if (nextChars('IND)')) { src.unget(c); return { kind: 'ind', neg }; }
    while (c !== 41 && c !== 0) {
      if (!(uDigit(c) >= 0 || c === 95)) return { kind: restore() ? 'qnan' : 'none', neg };
      c = src.get();
    }
    if (c !== 41) return { kind: restore() ? 'qnan' : 'none', neg };
    return { kind: 'qnan', neg };
  }
  let hex = false;
  if (c === 48) {
    const nextStored = src.save(), next = src.get();
    if (next === 120 || next === 88) { hex = true; c = src.get(); stored = nextStored; } else src.unget(next);
  }
  const max = hex ? 15 : 9, digits = [];
  const dig = (c1) => { const d = uDigit(c1); return d >= 0 && d <= max ? d : -1; };
  let adjust = 0, found = false;
  while (c === 48) { found = true; c = src.get(); }
  for (; ; c = src.get()) { const d = dig(c); if (d < 0) break; found = true; if (digits.length < 768) digits.push(d); adjust++; }
  if (c === 46) {
    c = src.get();
    if (!digits.length) while (c === 48) { found = true; adjust--; c = src.get(); }
    for (; ; c = src.get()) { const d = dig(c); if (d < 0) break; found = true; if (digits.length < 768) digits.push(d); }
  }
  if (!found) { if (!restore()) return { kind: 'none' }; return { kind: hex ? 'zero' : 'none', neg }; }
  src.unget(c); stored = src.save(); c = src.get();
  let exponent = 0;
  if ((c === 101 || c === 69) ? !hex : (c === 112 || c === 80) ? hex : false) {
    c = src.get();
    const eneg = c === 45;
    if (c === 43 || c === 45) c = src.get();
    let expDigits = false;
    while (c === 48) { expDigits = true; c = src.get(); }
    for (; ; c = src.get()) {
      const d = uDigit(c);
      if (d < 0 || d >= 10) break;
      expDigits = true;
      exponent = exponent * 10 + d;
      if (exponent > 5200) { exponent = 5201; break; }
    }
    while (uDigit(c) >= 0 && uDigit(c) < 10) c = src.get();
    if (eneg) exponent = -exponent;
    if (!expDigits) { if (restore()) c = src.get(); else return { kind: 'none' }; }
  }
  src.unget(c);
  while (digits.length && digits[digits.length - 1] === 0) digits.pop();
  if (!digits.length) return { kind: 'zero', neg };
  exponent += exponent > 5200 || exponent < -5200 ? 0 : adjust * (hex ? 4 : 1);
  if (exponent > 5200) return { kind: 'overflow', neg };
  if (exponent < -5200) return { kind: 'underflow', neg };
  return { kind: hex ? 'hex' : 'dec', neg, digits, exponent };
}

/** parse_floating_point's result made a float or double: { bits, erange }. */
export function ucrtFloatBits(r, kind) {
  const F = UFT[kind], sg = uSign(F, r.neg), inf = uExpMask(F), mAll = (1n << BigInt(F.mbits - 1)) - 1n;
  switch (r.kind) {
    case 'dec': return uDecimal(F, r.digits, r.exponent, r.neg);
    case 'hex': return uHex(F, r.digits, r.exponent, r.neg);
    case 'inf': return { bits: sg | inf, erange: false };
    case 'qnan': return { bits: sg | inf | mAll, erange: false };
    case 'snan': return { bits: sg | inf | 1n, erange: false };
    case 'ind': return { bits: uSign(F, true) | inf | (1n << BigInt(F.mbits - 2)), erange: false };
    case 'overflow': return U_INF(F, r.neg);
    case 'underflow': return U_ZERO(F, r.neg);
    default: return { bits: r.kind === 'zero' ? sg : 0n, erange: false };
  }
}

/** c_string_character_source: *end follows the reads; it can always step back. */
const uString = (s, i0) => {
  let p = i0;
  return { get: () => (p++ < s.length ? s.charCodeAt(p - 1) : 0), unget: () => { p--; }, save: () => p, restore: (n) => { p = n; return true; }, end: () => p };
};

function ucrtStrtod(s, i0, kind) {
  const src = uString(s, i0), r = ucrtFloatBits(ucrtParseFloat(src), kind);
  return { bits: r.bits, value: toNumber(r.bits, kind), end: src.end(), erange: r.erange };
}

/** parse_integer<unsigned long or unsigned __int64>: an invalid base is EINVAL with *end at the start. */
function ucrtStol(s, i0, base, size, signed) {
  if (!(base === 0 || (base >= 2 && base <= 36))) return { value: 0n, end: i0, errno: EINVAL };
  const src = uString(s, i0);
  let c = src.get();
  while (uSpace(c)) c = src.get();
  const neg = c === 45;
  if (c === 45 || c === 43) c = src.get();
  if (base === 0 || base === 16) {
    if (uDigit(c) !== 0) { if (base === 0) base = 10; }
    else {
      const next = src.get();
      if (next === 120 || next === 88) { if (base === 0) base = 16; c = src.get(); }
      else { if (base === 0) base = 8; src.unget(next); }
    }
  }
  const N = BigInt(size), M = (1n << N) - 1n, B = BigInt(base), maxMul = M / B, maxAdd = M % B;
  let number = 0n, read = false, over = false;
  for (let d = uDigit(c); d !== -1 && d < base; c = src.get(), d = uDigit(c)) {
    read = true;
    const D = BigInt(d);
    if (number < maxMul || (number === maxMul && D <= maxAdd)) number = number * B + D; else over = true;
  }
  src.unget(c);
  if (!read) return { value: 0n, end: i0, errno: 0 };
  const min = 1n << (N - 1n);
  if (over || (signed && (neg ? number > min : number > min - 1n))) {
    return { value: !signed ? M : neg ? min : min - 1n, end: src.end(), errno: ERANGE };
  }
  return { value: neg ? BigInt.asUintN(size, -number) : number, end: src.end(), errno: 0 };
}
