// scan-glibc-old.js -- strtod and strtof as glibc's stdlib/strtod_l.c computed them before 2.24, on i386:
// Debian potato's glibc 2.1.3 (2.1.3-20; stdlib/strtod.c then, which no Debian patch touches), lenny's glibc
// 2.7 (2.7-18lenny7), wheezy's eglibc 2.13 (2.13-38+deb7u12) and jessie's glibc 2.19 (2.19-18+deb8u10), each
// with its Debian patches. Transcribed from those sources, the multi-precision
// arithmetic on 32-bit limbs (BigInt here) step for step, because their answers depend on it:
//   - 2.7 and 2.13 keep only (MANT_DIG - bits + 2) / 3 + 2 fraction digits, the rest a sticky bit;
//   - 2.7 and 2.13's long division leaves the remainder's low limb in num[0] when it shifts (2.19 clears it;
//     a perturbation near 2^-64 of the quotient, which only an exact half could show, and those need more
//     fraction digits than 2.7 and 2.13 keep);
//   - round_and_return's subnormal shift: with the mantissa shifted out whole, 2.7 and 2.13 count the
//     implicit bit as a following bit (any such value rounds up), 2.19 forgets the top limb's low bits;
//     2.7 sets no ERANGE there, 2.13 always does, 2.19 when tiny after rounding and inexact (x86);
//   - 2.7 and 2.13's hex reader calls every digit read past the mantissa a following non-zero bit;
//   - rounding up to 2^MAX_EXP is infinity without ERANGE in all three (the test is exponent > MAX_EXP).
// A shift past MANT_DIG in 2.1.3 and 2.7 is EDOM and +0. 2.1.3 rounds as 2.7 does, with one fraction digit
// fewer kept, and reads differently: at most NDIG (HEXNDIG) integer digits, then infinity; the exponent's limit
// tested before each digit is added; a hex mantissa placed without its exponent; its "no digits" test can never
// be true (it asks for base 16 and not 16 at once), so "0x" is read whole; "infinity" stops after "inf";
// nan(...) leaves its ')' unread.

const B = 32n, M32 = (1n << 32n) - 1n;
const FMT = {
  double: { MANT_DIG: 53, MIN_EXP: -1021, MAX_EXP: 1024, MIN_10_EXP: -307, MAX_10_EXP: 308, DIG: 15, RLS: 2, bias: 1023, frac: 52, w: 64 },
  float: { MANT_DIG: 24, MIN_EXP: -125, MAX_EXP: 128, MIN_10_EXP: -37, MAX_10_EXP: 38, DIG: 6, RLS: 1, bias: 127, frac: 23, w: 32 },
};
const bitLen = (n) => (n === 0n ? 0 : n.toString(2).length);
const clz = (x) => 32 - bitLen(x);
const limbsOf = (v) => { const a = []; do { a.push(v & M32); v >>= B; } while (v); return a; };
const valueOf = (a, n = a.length) => { let v = 0n; for (let i = n - 1; i >= 0; i--) v = (v << B) | a[i]; return v; };
const isDigit = (c) => c >= '0' && c <= '9';
const isXDigit = (c) => isDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
const lowerOf = (c) => (c >= 'A' && c <= 'Z' ? String.fromCharCode(c.charCodeAt(0) + 32) : c);
const hexVal = (c) => (isDigit(c) ? c.charCodeAt(0) - 48 : lowerOf(c).charCodeAt(0) - 87);

/** The outcome: IEEE bits, and errno (ERANGE, EDOM or none). */
const out = (F, neg, mag, errno = 0) => ({ bits: (neg ? 1n << BigInt(F.w - 1) : 0n) | mag, errno });
const INF = (F) => ((1n << BigInt(F.w - 1 - F.frac)) - 1n) << BigInt(F.frac);
const ERANGE = 34, EDOM = 33;

/* round_and_return: R the RETURN_LIMB_SIZE limbs as one BigInt, MANT_DIG bits with the top one at MANT_DIG - 1. */
function roundAndReturn(ver, F, R, exponent, negative, roundLimb, roundBit, moreBits) {
  const L = F.RLS, W = BigInt(32 * L), WM = (1n << W) - 1n;
  const limb = (i) => (R >> (B * BigInt(i))) & M32;
  const bit = (x, b) => (x >> BigInt(b)) & 1n;
  const below = (x, b) => (x & ((1n << BigInt(b)) - 1n)) !== 0n;
  const topMask = 1n << BigInt(32 * (L - 1) + ((F.MANT_DIG - 1) % 32));
  let errno = 0;
  if (exponent < F.MIN_EXP - 1) {
    if (ver === '2.7' || ver === '2.1.3') {
      if (F.MIN_EXP - 1 - exponent > F.MANT_DIG) return out(F, false, 0n, EDOM);
    } else if (exponent < F.MIN_EXP - 1 - F.MANT_DIG) return out(F, negative, 0n, ERANGE);
    const shift = F.MIN_EXP - 1 - exponent;
    let isTiny = true;
    moreBits = moreBits || below(roundLimb, roundBit);
    if (shift === F.MANT_DIG) {
      roundLimb = limb(L - 1);
      roundBit = (F.MANT_DIG - 1) % 32;
      for (let i = 0; i < (ver === '2.19' ? L - 1 : L); i++) moreBits = moreBits || limb(i) !== 0n;
      R = 0n;
    } else if (shift >= 32) {
      roundLimb = limb(Math.floor((shift - 1) / 32));
      roundBit = (shift - 1) % 32;
      for (let i = 0; i < Math.floor((shift - 1) / 32); i++) moreBits = moreBits || limb(i) !== 0n;
      moreBits = moreBits || below(roundLimb, roundBit);
      R >>= BigInt(shift);
    } else if (shift > 0) {
      if (ver === '2.19' && shift === 1) {                            // TININESS_AFTER_ROUNDING (x86)
        if (bit(roundLimb, roundBit) && ((R & 1n) || moreBits || below(roundLimb, roundBit))) {
          const n = R + 1n, cy = n >> W;
          if ((F.MANT_DIG % 32 === 0 && cy) || (F.MANT_DIG % 32 !== 0 && ((n & WM) >> BigInt(32 * (L - 1) + (F.MANT_DIG % 32))) & 1n)) isTiny = false;
        }
      }
      roundLimb = limb(0);
      roundBit = shift - 1;
      R >>= BigInt(shift);
    }
    exponent = F.MIN_EXP - 2;                                          // DENORM_EXP
    if (ver === '2.13') errno = ERANGE;
    if (ver === '2.19' && isTiny && (bit(roundLimb, roundBit) || moreBits || below(roundLimb, roundBit))) errno = ERANGE;
  }
  if (ver !== '2.7' && ver !== '2.1.3' && exponent > F.MAX_EXP) return out(F, negative, INF(F), ver === '2.19' ? ERANGE : errno);
  if (bit(roundLimb, roundBit) && (moreBits || (R & 1n) || below(roundLimb, roundBit))) {
    let n = R + 1n;
    const cy = n >> W;
    n &= WM;
    R = n;
    if ((F.MANT_DIG % 32 === 0 && cy) || (F.MANT_DIG % 32 !== 0 && (R >> BigInt(32 * (L - 1) + (F.MANT_DIG % 32))) & 1n)) {
      exponent++;
      R = (R >> 1n) | topMask;
    } else if (exponent === F.MIN_EXP - 2 && (R & topMask)) exponent = F.MIN_EXP - 1;
  }
  if (exponent > F.MAX_EXP) return out(F, negative, INF(F), ver === '2.19' ? ERANGE : errno);
  // MPN2FLOAT: the biased exponent into its bit-field, the fraction bits below the implicit one
  const field = BigInt((exponent + F.bias) & ((1 << (F.w - 1 - F.frac)) - 1));
  return out(F, negative, (field << BigInt(F.frac)) | (R & ((1n << BigInt(F.frac)) - 1n)), errno);
}

/* __mpn_lshift_1 on the RETURN_LIMB_SIZE limbs: shift left by count, the top bits of `limb` coming in below. */
const lshift1 = (F, R, count, limb) => (((R << BigInt(count)) | (limb >> BigInt(32 - count))) & ((1n << BigInt(32 * F.RLS)) - 1n));

/**
 * ____STRTOF_INTERNAL for one of '2.1.3', '2.7', '2.13', '2.19', from s[i0]; the C locale, no grouping. Infinity
 * and NaN are left to the caller (`special` true, `at` where they start): read as 2.24 does, but for their end.
 */
export function oldGlibcStrtod(s, i0, kind, ver) {
  const F = FMT[kind];
  const at = (k) => s[k] ?? '\0';
  let cp = i0;
  while (' \t\n\v\f\r'.includes(at(cp)) && at(cp) !== '\0') cp++;
  let negative = false;
  if (at(cp) === '-') { negative = true; cp++; } else if (at(cp) === '+') cp++;
  let c = at(cp);
  const done = (r, end) => ({ ...r, end });
  if (!(c === '.' && isDigit(at(cp + 1))) && !isDigit(c)) {
    const lw = lowerOf(c);
    if (lw === 'i' || lw === 'n') return { special: true, at: cp };
    return done(out(F, false, 0n), i0);
  }
  let base = 10;
  if (c === '0' && lowerOf(at(cp + 1)) === 'x') { base = 16; cp += 2; c = at(cp); }
  const hexd = (ch) => (base === 16 ? isXDigit(ch) : isDigit(ch));
  const startOfDigits = cp;
  while (c === '0') c = at(++cp);
  let lowc = lowerOf(c);
  if (ver !== '2.1.3' && !(hexd(c)
    || (c === '.' && (base !== 16 || cp !== startOfDigits || isXDigit(at(cp + 1))))
    || (base === 16 && cp !== startOfDigits && lowc === 'p')
    || (base !== 16 && lowc === 'e'))) {
    return done(out(F, negative, 0n), cp === startOfDigits ? (base === 16 ? cp - 1 : i0) : cp);
  }
  // the significant digits: those of the integer part, then those after the point
  const digits = [];
  let digNo = 0, exponent = 0;
  const cap = ver !== '2.1.3' ? Infinity
    : base === 16 ? Math.trunc((F.MAX_EXP - F.MIN_EXP + 7) / 8) + 2 * F.MANT_DIG : F.MAX_10_EXP - F.MIN_10_EXP + 2 * F.MANT_DIG;
  while (digNo < cap && hexd(c)) { digits.push(c); digNo++; c = at(++cp); }
  if (digNo >= cap) exponent = F.MAX_10_EXP;                           // 2.1.3: too many digits, infinity later
  let intNo = digNo, leadZero = intNo === 0 ? -1 : 0;
  const parsedInt = digNo, point = c === '.';
  if (c === '.') {
    c = at(++cp);
    while (hexd(c)) {
      if (c !== '0' && leadZero === -1) leadZero = digNo - intNo;
      digits.push(c); digNo++; c = at(++cp);
    }
  }
  let expp = cp;
  lowc = lowerOf(c);
  if ((base === 16 && lowc === 'p') || (base !== 16 && lowc === 'e')) {
    let expNeg = false;
    c = at(++cp);
    if (c === '-') { expNeg = true; c = at(++cp); } else if (c === '+') c = at(++cp);
    if (isDigit(c)) {
      let limit;
      const [MIN, MAX, unit] = base === 16 ? [F.MIN_EXP, F.MAX_EXP, 4] : [F.MIN_10_EXP, F.MAX_10_EXP, 1];
      const slack = base === 16 ? 3 : 1;
      if (ver === '2.1.3') limit = expNeg ? -MIN + F.MANT_DIG - unit * intNo : MAX - unit * intNo + leadZero;
      else if (expNeg) limit = -MIN + F.MANT_DIG + unit * intNo;
      else if (ver === '2.7') limit = MAX - unit * intNo + unit * leadZero + slack;
      else limit = intNo ? MAX - unit * intNo + slack : leadZero === -1 ? MAX + slack : MAX + unit * leadZero + slack;
      if (ver !== '2.7' && ver !== '2.1.3' && limit < 0) limit = 0;
      for (;;) {
        const d = c.charCodeAt(0) - 48;
        const over = ver === '2.1.3' ? exponent * 10 > limit : ver === '2.7' ? exponent * 10 + d > limit : exponent > Math.floor(limit / 10) || (exponent === Math.floor(limit / 10) && d > limit % 10);
        if (over) {
          let r;
          if (leadZero === -1) r = out(F, negative, 0n);
          else r = expNeg ? out(F, ver === '2.1.3' ? false : negative, 0n, ERANGE) : out(F, negative, INF(F), ERANGE);
          do cp++; while (isDigit(at(cp)));
          return done(r, cp);
        }
        exponent = exponent * 10 + d;
        c = at(++cp);
        if (!isDigit(c)) break;
      }
      if (expNeg) exponent = -exponent;
    } else cp = expp;
  }
  // trailing zeros of the fraction, then of an integer with a negative exponent
  if (digNo > intNo) while (digits[digNo - 1] === '0') { digits.pop(); digNo--; }
  if (ver !== '2.1.3' && digNo === intNo && digNo > 0 && exponent < 0) {
    do {
      if (digits[digNo - 1] !== '0') break;
      digits.pop(); digNo--; intNo--; exponent += base === 16 ? 4 : 1;
    } while (digNo > 0 && exponent < 0);
  }
  const end = cp;
  if (digNo === 0) return done(out(F, negative, 0n), end);
  let sig = digits;
  if (leadZero > 0) { sig = digits.slice(0, intNo).concat(digits.slice(intNo + leadZero)); exponent -= base === 16 ? 4 * leadZero : leadZero; digNo -= leadZero; }

  // the hex reader walks the characters themselves: past the integer digits, the point is still there
  const raw = point && parsedInt > 0 ? [...sig.slice(0, parsedInt), '.', ...sig.slice(parsedInt)] : sig;
  if (base === 16) return done(hexMantissa(ver, F, raw, digNo, intNo, exponent, negative), end);
  return done(decimal(ver, F, sig, digNo, intNo, exponent, negative), end);
}

/* The hex digits into the RETURN_LIMB_SIZE limbs, as strtod_l.c places them (a 4-bit digit may straddle two limbs). */
function hexMantissa(ver, F, raw, digNo, intNo, exponent, negative) {
  const NBITS = [0, 1, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4];
  const retval = new Array(F.RLS).fill(0n);
  let idx = Math.floor((F.MANT_DIG - 1) / 32), pos = (F.MANT_DIG - 1) % 32, k = 0;
  const next = () => { if (!isXDigit(raw[k])) k++; return BigInt(hexVal(raw[k++])); };
  let val = next();
  const bits = NBITS[Number(val)];
  if (pos + 1 >= 4 || pos + 1 >= bits) { retval[idx] = (val << BigInt(pos - bits + 1)) & M32; pos -= bits; }
  else {
    retval[idx--] = val >> BigInt(bits - pos - 1);
    retval[idx] = (val << BigInt(32 - (bits - pos - 1))) & M32;
    pos = 31 - (bits - pos - 1);
  }
  if (ver !== '2.1.3') exponent += bits - 1 + (intNo - 1) * 4;     // 2.1.3 places the mantissa without it
  while (--digNo > 0 && idx >= 0) {
    val = next();
    if (pos + 1 >= 4) { retval[idx] |= (val << BigInt(pos - 4 + 1)) & M32; pos -= 4; }
    else {
      retval[idx--] |= val >> BigInt(4 - pos - 1);
      val = (val << BigInt(32 - (4 - pos - 1))) & M32;
      if (idx < 0) {
        let more = digNo > 0;                                          // 2.7, 2.13: the digit just read included
        if (ver === '2.19') { more = false; while (--digNo > 0) if (raw[k++] !== '0') { more = true; break; } }
        return roundAndReturn(ver, F, valueOf(retval), exponent, negative, val, 31, more);
      }
      retval[idx] = val;
      pos = 31 - (4 - pos - 1);
    }
  }
  for (let i = 0; i < idx; i++) retval[i] = 0n;                        // MPN_ZERO (retval, idx)
  return roundAndReturn(ver, F, valueOf(retval), exponent, negative, 0n, 0, false);
}

const tenPow = new Map();
const pow10 = (n) => { if (!tenPow.has(n)) tenPow.set(n, 10n ** BigInt(n)); return tenPow.get(n); };

function decimal(ver, F, sig, digNo, intNo, exponent, negative) {
  const ovf = () => out(F, negative, INF(F), ERANGE);
  const incr = exponent < 0 ? Math.max(-intNo, exponent) : Math.min(digNo - intNo, exponent);
  intNo += incr;
  exponent -= incr;
  if (intNo + exponent > F.MAX_10_EXP + 1) return ovf();
  if (exponent < F.MIN_10_EXP - (F.DIG + 1)) return out(F, ver === '2.7' || ver === '2.1.3' ? false : negative, 0n, ERANGE);
  const value = (from, n) => { let v = 0n; for (let k = from; k < from + n; k++) v = v * 10n + BigInt(sig[k].charCodeAt(0) - 48); return v; };
  let bits = 0, R = 0n;
  if (intNo > 0) {
    // str_to_mpn then the powers of ten: exact, and normalised as mpn keeps its sizes
    let num = value(0, intNo);
    if (exponent > 0) { num *= pow10(exponent); exponent = 0; }
    bits = bitLen(num);
    if (bits > F.MAX_EXP) return ovf();
    if (bits > F.MANT_DIG) {
      const leastIdx = Math.floor((bits - F.MANT_DIG) / 32), leastBit = (bits - F.MANT_DIG) % 32;
      const roundIdx = leastBit === 0 ? leastIdx - 1 : leastIdx, roundBit = leastBit === 0 ? 31 : leastBit - 1;
      const limbs = limbsOf(num);
      let i = 0;
      while (limbs[i] === 0n) i++;
      return roundAndReturn(ver, F, num >> BigInt(bits - F.MANT_DIG), bits - 1, negative, limbs[roundIdx], roundBit, intNo < digNo || i < roundIdx);
    }
    if (digNo === intNo) return roundAndReturn(ver, F, num << BigInt(F.MANT_DIG - bits), bits - 1, negative, 0n, 0, false);
    R = num;
  }
  // the fraction: how many of its digits are read
  let moreBits;
  if (ver === '2.19') {
    let need;
    if (bits > 0) need = 1 + F.MANT_DIG - bits;
    else {
      const negExp2 = Math.trunc(((1 - exponent) * 10) / 3) + 1;
      need = negExp2 + F.MANT_DIG;
      if (need > F.MANT_DIG - F.MIN_EXP + 2) need = F.MANT_DIG - F.MIN_EXP + 2;
      need += exponent;
    }
    if (need > digNo - intNo) need = digNo - intNo;
    moreBits = digNo > intNo + need;
    if (moreBits) digNo = intNo + need;
  } else {
    const keep = Math.trunc((F.MANT_DIG - bits + 2) / 3) + (ver === '2.1.3' ? 1 : 2);
    moreBits = digNo - intNo > keep;
    if (moreBits) digNo = intNo + keep;
  }
  const negExp = digNo - intNo - exponent;
  let den = limbsOf(pow10(negExp));
  let numV = value(intNo, digNo - intNo);
  let num = limbsOf(numV);
  const densize = den.length;
  let numsize = num.length;
  const cnt = clz(den[densize - 1]);
  if (cnt > 0) {
    den = limbsOf(valueOf(den) << BigInt(cnt));
    const shifted = numV << BigInt(cnt), n = limbsOf(shifted);
    num = n.length > numsize ? n : n.concat(new Array(numsize - n.length).fill(0n));
    numsize = num.length;
  }
  return divide(ver, F, R, bits, num, numsize, den, densize, moreBits, negative);
}

/* The division by hand, one 32-bit quotient limb at a time, until the mantissa and its rounding bit are there. */
function divide(ver, F, R, bits, num0, numsize, den, densize, moreBits, negative) {
  const MANT = F.MANT_DIG;
  let exponent = bits, used = 0, quot = 0n;
  const gotLimb = () => {
    if (bits === 0) {
      const cnt = quot === 0n ? 32 : clz(quot);
      exponent -= cnt;
      if (32 - cnt > MANT) { used = MANT + cnt; R = quot >> BigInt(32 - used); bits = MANT + 1; }
      else { R = quot; bits = -cnt; }
    } else if (bits + 32 <= MANT) R = lshift1(F, R, 32, quot);
    else { used = MANT - bits; if (used > 0) R = lshift1(F, R, used, quot); }
    bits += 32;
  };
  const udiv = (n1, n0, d) => { const n = (n1 << B) | n0; return [n / d, n % d]; };
  const umul = (a, b) => { const p = a * b; return [p >> B, p & M32]; };
  const sub64 = (ah, al, bh, bl) => { const v = BigInt.asUintN(64, ((ah << B) | al) - ((bh << B) | bl)); return [v >> B, v & M32]; };
  const finish = (rest) => roundAndReturn(ver, F, R, exponent - 1, negative, quot, 31 - used, moreBits || rest);

  if (densize === 1) {
    let n = num0[0];
    const d = den[0];
    do { [quot, n] = udiv(n, 0n, d); gotLimb(); } while (bits <= MANT);
    return finish(n !== 0n);
  }
  if (densize === 2) {
    const d0 = den[0], d1 = den[1];
    let n0, n1;
    if (numsize < densize) {
      if (num0[0] >= d1) { n1 = 0n; n0 = num0[0]; }
      else {
        if (bits <= 0) exponent -= 32;
        else {
          if (bits + 32 <= MANT) R = lshift1(F, R, 32, 0n);
          else { used = MANT - bits; if (used > 0) R = lshift1(F, R, used, 0n); }
          bits += 32;
        }
        n1 = num0[0]; n0 = 0n;
      }
    } else { n1 = num0[1]; n0 = num0[0]; }
    while (bits <= MANT) {
      let r, have = false;
      if (n1 === d1) {
        quot = M32;
        r = (n0 + d1) & M32;
        if (r < d1) { n1 = (r - d0) & M32; n0 = d0; have = true; }      // add_ssaaaa (n1, n0, r - d0, 0, 0, d0)
        else { n1 = (d0 - (d0 !== 0n ? 1n : 0n)) & M32; n0 = (-d0) & M32; }
      } else { [quot, r] = udiv(n1, n0, d1); [n1, n0] = umul(d0, quot); }
      if (!have) {
        for (;;) {                                                       // q_test
          if (n1 > r || (n1 === r && n0 > 0n)) {
            quot = (quot - 1n) & M32;
            [n1, n0] = sub64(n1, n0, 0n, d0);
            r = (r + d1) & M32;
            if (r >= d1) continue;
          }
          break;
        }
        [n1, n0] = sub64(r, 0n, n1, n0);
      }
      gotLimb();
    }
    return finish(n1 !== 0n || n0 !== 0n);
  }
  // three limbs or more
  const num = num0.concat(new Array(densize + 2).fill(0n));
  den = den.concat([0n]);
  const dX = den[densize - 1], d1 = den[densize - 2];
  const cmp = () => { for (let i = numsize - 1; i >= 0; i--) { const a = num[i], b = den[densize - numsize + i]; if (a !== b) return a > b ? 1 : -1; } return 0; };
  if (cmp() > 0) num[numsize++] = 0n;
  if (numsize < densize) {
    const empty = densize - numsize;
    // 2.1.3 neither shifts num there nor keeps retval[1]; with an integer part it keeps at most 19 fraction
    // digits, so the denominator never has three limbs and this is never reached
    if (ver === '2.1.3' && bits > 0) throw new Error('scan-glibc-old: 2.1.3 three-limb division after an integer part');
    if (bits <= 0) exponent -= empty * 32;
    else {
      if (bits + empty * 32 <= MANT) R = lshift1(F, R, 32, 0n);
      else {
        used = MANT - bits;
        if (used >= 32) R = (R << BigInt(used)) & ((1n << BigInt(32 * F.RLS)) - 1n);
        else if (used > 0) R = lshift1(F, R, used, 0n);
      }
      bits += empty * 32;
    }
    for (let i = numsize; i > 0; --i) num[i + empty] = num[i - 1];
    for (let i = 0; i < empty + 1; i++) num[i] = 0n;
  } else {
    for (let i = numsize; i > 0; --i) num[i] = num[i - 1];
    if (ver === '2.19') num[0] = 0n;
  }
  den[densize] = 0n;
  let n0 = num[densize], n1;
  while (bits <= MANT) {
    if (n0 === dX) quot = M32;
    else {
      let r;
      [quot, r] = udiv(n0, num[densize - 1], dX);
      [n1, n0] = umul(d1, quot);
      while (n1 > r || (n1 === r && n0 > num[densize - 2])) {
        quot = (quot - 1n) & M32;
        r = (r + dX) & M32;
        if (r < dX) break;
        n1 = (n1 - (n0 < d1 ? 1n : 0n)) & M32;
        n0 = (n0 - d1) & M32;
      }
    }
    // __mpn_submul_1 (num, den, densize + 1, quot), then the add-back if it borrowed
    let carry = 0n;
    for (let i = 0; i <= densize; i++) {
      const p = den[i] * quot + carry, lo = p & M32;
      carry = p >> B;
      const x = num[i] - lo;
      if (x < 0n) { num[i] = x + (1n << B); carry++; } else num[i] = x;
    }
    if (num[densize] !== (carry & M32)) {
      let cy = 0n;
      for (let i = 0; i < densize; i++) { const x = num[i] + den[i] + cy; num[i] = x & M32; cy = x >> B; }
      quot = (quot - 1n) & M32;
    }
    n0 = num[densize] = num[densize - 1];
    for (let i = densize - 1; i > 0; --i) num[i] = num[i - 1];
    if (ver === '2.19') num[0] = 0n;
    gotLimb();
  }
  let i = densize;
  while (i >= 0 && num[i] === 0n) --i;
  return finish(i >= 0);
}
