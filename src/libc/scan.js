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

export function strtoFloat(s, i0, kind = 'double') {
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
    // nan(n-char-sequence): glibc reads the sequence as strtoull(.., 0) and keeps it when it is all a number
    const quiet = (BigInt((1 << F.ebits) - 1) << BigInt(F.p - 1)) | (1n << BigInt(F.p - 2));
    let end = i + 3, payload = 0n;
    if (s[end] === '(') {
      let j = end + 1;
      while (/[0-9A-Za-z_]/.test(s[j] ?? '')) j++;
      if (s[j] === ')') {
        const seq = s.slice(end + 1, j), r = strtoInt(seq, 0, 0, 64, false);
        if (r.end === seq.length && seq.length) payload = BigInt.asUintN(64, r.value) & ((1n << BigInt(F.p - 2)) - 1n);
        end = j + 1;
      }
    }
    return done(quiet | payload, end);
  }
  let num = 0n, exp = 0, any = false, end = i0;
  const hex = s[i] === '0' && lower(s[i + 1]) === 'x' && (digitOf(s[i + 2]) < 16 || (s[i + 2] === '.' && digitOf(s[i + 3]) < 16));
  const radix = hex ? 16 : 10, R = BigInt(radix);
  if (hex) i += 2;
  for (; digitOf(s[i]) < radix; i++) { num = num * R + BigInt(digitOf(s[i])); any = true; }
  if (s[i] === '.') {
    let j = i + 1;
    for (; digitOf(s[j]) < radix; j++) { num = num * R + BigInt(digitOf(s[j])); exp--; any = true; }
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
  return done(r.bits, end, Boolean(r.overflow || (r.tiny && r.inexact)));
}

/** strtol, strtoul, strtoll, strtoull: `size` 32 or 64 bits. */
export function strtoInt(s, i0, base, size, signed) {
  if (base < 0 || base === 1 || base > 36) return { value: 0n, end: null, errno: EINVAL };   // *endptr untouched
  let i = i0;
  while (isSpace(s[i])) i++;
  let neg = false;
  if (s[i] === '+' || s[i] === '-') { neg = s[i] === '-'; i++; }
  if ((base === 0 || base === 16) && s[i] === '0' && lower(s[i + 1]) === 'x' && digitOf(s[i + 2]) < 16) { i += 2; base = 16; }
  else if (base === 0) base = s[i] === '0' ? 8 : 10;
  const start = i, B = BigInt(base);
  let mag = 0n;
  for (; digitOf(s[i]) < base; i++) mag = mag * B + BigInt(digitOf(s[i]));
  if (i === start) return { value: 0n, end: i0, errno: 0 };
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
