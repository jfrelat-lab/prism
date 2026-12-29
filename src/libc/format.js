// format.js — C's printf conversions, written once for every C library PRISM and MIRAGE stand in for.
//
// `cformat(fmt, arg, dialect)` formats the byte string `fmt` (one character a byte) and returns a byte string.
// It reads its arguments through `arg`, so it knows nothing of where they are (an array a compiled call passed,
// a va_list in guest memory, the slots of a 64-bit ABI):
//   arg.next(type) -> Number, or BigInt for a 64-bit type; type: int long llong size ptrdiff intmax double ptr
//                     (and, for Borland's F and N before s or n, farptr and nearptr, each a linear address)
//   arg.str(p, max) -> the byte string at p, at most `max` bytes (max: undefined for all of it)
//   arg.store(p, type, n) for %n (type: int, char, short, long, llong, size, ptrdiff, intmax)
//
// A dialect is what one C library prints where libraries differ, and the sizes of its C types. Each is held to
// that library by tools/gate-libc-format.mjs, on tests/libc/format-cases.mjs:
//   GLIBC   glibc 2.36, i386 (PRISM's Linux targets)
//   APPLE   macOS's libSystem (arm64 and x86_64 print alike), LP64
//   MSVCRT  Visual C++ 7.1's C library (its static libc.lib, the msvcrt.dll family), ILP32
//   UCRT    Microsoft's Universal CRT, ucrtbase.dll 10.0.26624 (Visual C++ 2015 and later, Windows 10 and 11), ILP32
// Conversions a library does not know (%a in MSVCRT, I64 in glibc) are not held, nor are wide strings.

/** Sizes in bits, i386's by default. */
const ILP32 = { int: 32, long: 32, llong: 64, size: 32, ptrdiff: 32, intmax: 64, ptr: 32 };
const LP64 = { int: 32, long: 64, llong: 64, size: 64, ptrdiff: 64, intmax: 64, ptr: 64 };

export const GLIBC = {
  name: 'glibc', sizes: ILP32,
  nil: '(nil)', pointer: (v) => `0x${v.toString(16)}`,
  nullString: (prec) => (prec !== null && prec < 6 ? '' : '(null)'),   // glibc prints none of "(null)" rather than part of it
  nanSign: true, float: 'exact', hex: 'glibc',
  // glibc 2.36 printf_fp: a %#g whose rounding carries past the precision (999999.5 at 6) keeps the
  // f-style's zero decimals in the e-style it switches to: "1.e+06", where C asks for "1.00000e+06".
  gCarry: true,
};
export const APPLE = {
  name: 'apple', sizes: LP64,
  nil: '0x0', pointer: (v) => `0x${v.toString(16)}`,
  nullString: () => '(null)',
  nanSign: false, float: 'exact', hex: 'apple', gCarry: false,
};
export const MSVCRT = {
  name: 'msvcrt', sizes: ILP32,
  nil: null, pointer: (v, bits) => v.toString(16).toUpperCase().padStart(bits / 4, '0'),
  nullString: () => '(null)',
  nanSign: true, float: 'msvcrt', hex: null, gCarry: false, tieDown: true, msLengths: true,
};
/*
 * Microsoft's Universal CRT (ucrtbase.dll 10.0.26624, called as its headers' sprintf calls it): exact digits with an
 * exact tie away from zero (%.0f of 2.5 is 3, %.1f of 0.25 is 0.3), the 0 flag padding inf and nan too, the x87's
 * default NaN as -nan(ind), %a with all 13 digits, %#g of 0 with a digit more than C's, Visual C++'s %p.
 */
export const UCRT = {
  name: 'ucrt', sizes: ILP32,
  nil: null, pointer: MSVCRT.pointer,
  nullString: () => '(null)',
  nanSign: true, float: 'exact', away: true, hex: 'ucrt', gCarry: false, msLengths: true, padSpecial: true, gZeroWide: true,
  nanText: (ind) => (ind ? 'nan(ind)' : 'nan'),
};

const SIZE_OF_LEN = { hh: 'int', h: 'int', l: 'long', ll: 'llong', q: 'llong', j: 'intmax', z: 'size', t: 'ptrdiff', I64: 'llong', I32: 'int', L: 'llong' };

export function cformat(fmt, arg, d = GLIBC) {
  const S = d.sizes;
  let out = '';
  for (let i = 0; i < fmt.length; i++) {
    const c0 = fmt[i];
    if (c0 !== '%') { out += c0; continue; }
    const start = i;
    i++;
    if (fmt[i] === '%') { out += '%'; continue; }

    // `'` (thousands grouping, POSIX) is read and has no effect: in the "C" locale the separator is empty.
    let flags = '';
    while ("-+ #0'".includes(fmt[i]) && i < fmt.length) flags += fmt[i++];
    let width = 0;
    if (fmt[i] === '*') { width = Number(arg.next('int')) | 0; i++; if (width < 0) { flags += '-'; width = -width; } }
    else while (fmt[i] >= '0' && fmt[i] <= '9') width = width * 10 + (fmt.charCodeAt(i++) - 48);
    // A '.' with no digits is a precision of zero (C99 7.19.6.1p4); a negative `*` is none at all.
    let prec = null;
    if (fmt[i] === '.') {
      i++; prec = 0;
      if (fmt[i] === '*') { prec = Number(arg.next('int')) | 0; i++; if (prec < 0) prec = null; }
      else while (fmt[i] >= '0' && fmt[i] <= '9') prec = prec * 10 + (fmt.charCodeAt(i++) - 48);
    }
    // Borland's F and N before s or n: a far or a near pointer whatever the memory model.
    const reach = S.int === 16 && (fmt[i] === 'F' || fmt[i] === 'N') && 'sn'.includes(fmt[i + 1]) ? fmt[i++] : '';
    let len = '';
    if (fmt[i] === 'I' && d.msLengths) {
      if (fmt.startsWith('I64', i)) { len = 'I64'; i += 3; } else if (fmt.startsWith('I32', i)) { len = 'I32'; i += 3; } else { len = 'z'; i++; }
    } else while ('hlLqjzt'.includes(fmt[i]) && i < fmt.length) len += fmt[i++];
    const conv = fmt[i];

    let body, sign = '', prefix = '', num = false, zeroOK = true;
    switch (conv) {
      case 'd': case 'i': case 'u': case 'x': case 'X': case 'o': {
        const type = SIZE_OF_LEN[len] ?? 'int';
        const bits = len === 'hh' ? 8 : len === 'h' ? 16 : S[type];
        let v = arg.next(type);
        const signed = conv === 'd' || conv === 'i';
        num = true;
        if (bits > 32 || typeof v === 'bigint') {
          let b = typeof v === 'bigint' ? v : BigInt(v);
          b = signed ? BigInt.asIntN(bits, b) : BigInt.asUintN(bits, b);
          if (b < 0n) { sign = '-'; b = -b; }
          v = b;
        } else {
          const sh = 32 - bits;
          v = signed ? (v << sh) >> sh : bits === 32 ? v >>> 0 : (v << sh) >>> sh;
          if (v < 0) { sign = '-'; v = -v; }
        }
        if (signed && !sign) sign = flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
        body = conv === 'o' ? v.toString(8) : conv === 'x' ? v.toString(16) : conv === 'X' ? v.toString(16).toUpperCase() : v.toString();
        const zero = body === '0';
        // Precision 0 and a value of 0: no digits at all (C99 7.19.6.1p8); with a precision the 0 flag is ignored.
        if (prec !== null) { body = prec === 0 && zero ? '' : body.padStart(prec, '0'); zeroOK = false; }
        if (flags.includes('#')) {
          if (conv === 'o' && body[0] !== '0') body = '0' + body;
          else if ((conv === 'x' || conv === 'X') && !zero) prefix = conv === 'x' ? '0x' : '0X';
        }
        break;
      }
      case 'c': body = String.fromCharCode(Number(arg.next('int')) & 0xff); break;
      case 's': {
        const p = reach === 'F' ? arg.next('farptr') : reach === 'N' ? arg.next('nearptr') : arg.next('ptr');
        body = Number(p) === 0 ? d.nullString(prec).slice(0, prec ?? undefined) : arg.str(Number(p), prec ?? undefined);
        break;
      }
      case 'p': {
        if (S.int === 16) throw new Error('printf %p under a 16-bit model: Borland prints SSSS:OOOO, which PRISM does not model');
        const v = arg.next('ptr');
        const n = typeof v === 'bigint' ? BigInt.asUintN(S.ptr, v) : Number(v) >>> 0;
        body = n == 0 && d.nil !== null ? d.nil : d.pointer(n, S.ptr);
        break;
      }
      case 'n': {
        const p = reach === 'F' ? arg.next('farptr') : reach === 'N' ? arg.next('nearptr') : arg.next('ptr');
        arg.store(Number(p), len === 'hh' ? 'char' : len === 'h' ? 'short' : SIZE_OF_LEN[len] ?? 'int', out.length);
        continue;
      }
      case 'f': case 'F': case 'e': case 'E': case 'g': case 'G': case 'a': case 'A': {
        if (conv === 'a' || conv === 'A' ? !d.hex : conv === 'F' && d.float === 'msvcrt') { out += fmt.slice(start, i + 1); continue; }
        const v = Number(arg.next('double'));
        const alt = flags.includes('#'), upper = conv < 'a';
        num = true;
        const r = d.float === 'msvcrt' ? msvcrtFloat(v, conv.toLowerCase(), prec, alt, d) : exactFloat(v, conv.toLowerCase(), prec, alt, d);
        body = r.text; zeroOK = !r.special || !!d.padSpecial;
        if (r.neg) sign = '-';
        else if (!(r.nan && !d.nanSign)) sign = flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
        if (upper) body = body.toUpperCase();
        if (body[0] === '0' && (body[1] === 'x' || body[1] === 'X')) { prefix = body.slice(0, 2); body = body.slice(2); }
        break;
      }
      default:
        out += fmt.slice(start, i + 1);
        continue;
    }

    let s = sign + prefix + body;
    if (s.length < width) {
      if (flags.includes('-')) s = s.padEnd(width);
      else if (flags.includes('0') && num && zeroOK) s = sign + prefix + body.padStart(width - sign.length - prefix.length, '0');
      else s = s.padStart(width);
    }
    out += s;
  }
  return out;
}

// ---------------------------------------------------------------- exact conversions (glibc, Apple)

const f64 = new DataView(new ArrayBuffer(8));

/** |d| as m * 2^e, m and e integers (m a BigInt), for a finite d. */
function bitsOf(d) {
  f64.setFloat64(0, d);
  const bits = f64.getBigUint64(0), raw = Number((bits >> 52n) & 0x7ffn), frac = bits & 0xfffffffffffffn;
  return raw === 0 ? { m: frac, e: -1074 } : { m: frac | 0x10000000000000n, e: raw - 1075 };
}

/** round(m * 2^e * 10^p), ties to even (away from zero with `away`). */
function scaled(m, e, p, away = false) {
  let num = m, den = 1n;
  if (e >= 0) num <<= BigInt(e); else den <<= BigInt(-e);
  if (p >= 0) num *= 10n ** BigInt(p); else den *= 10n ** BigInt(-p);
  let q = num / den;
  const r2 = (num - q * den) * 2n;
  if (r2 > den || (r2 === den && (away || (q & 1n)))) q++;
  return q;
}

/** %f's text of |v| (finite) with p decimals, exact; the point forced by `alt`. */
function fixedAbs(a, p, alt, away = false) {
  let digits;
  if (p <= 20 && a < 1e21) {
    // toFixed is exact but rounds a tie away from zero; only an exact tie, written in one more digit ending in 5, can differ.
    const t = a.toFixed(p), more = p < 100 && !away ? a.toFixed(p + 1) : null;
    if (more === null || !(more.endsWith('5') && Number(more) === a)) return p === 0 && alt ? t + '.' : t;
  }
  const { m, e } = bitsOf(a);
  digits = scaled(m, e, p, away).toString().padStart(p + 1, '0');
  const int = digits.slice(0, digits.length - p), frac = digits.slice(digits.length - p);
  return p || alt ? `${int}.${frac}` : int;
}

/** The P+1 significant digits of |v| (finite, nonzero), rounded to even, and its decimal exponent. */
function expDigits(a, P, away = false) {
  if (P < 100) {
    const t = a.toExponential(P), more = P < 99 && !away ? a.toExponential(P + 1) : null;
    if (more === null || !(/5e/.test(more) && Number(more) === a)) {
      const at = t.indexOf('e');
      return [t.slice(0, at).replace('.', ''), Number(t.slice(at + 1))];
    }
  }
  const { m, e } = bitsOf(a);
  let x = Math.floor(Math.log10(a));
  for (;;) {
    const s = scaled(m, e, P - x, away).toString();
    if (s.length > P + 1) { x++; continue; }
    if (s.length < P + 1) { x--; continue; }
    return [s, x];
  }
}

const expText = (digits, x, P, alt, n = 2) => `${digits[0]}${P || alt ? '.' : ''}${digits.slice(1)}e${x < 0 ? '-' : '+'}${String(Math.abs(x)).padStart(n, '0')}`;

function exactFloat(v, c, prec, alt, d) {
  if (Number.isNaN(v)) {
    f64.setFloat64(0, v);
    const neg = f64.getUint8(0) >= 0x80, ind = neg && f64.getUint32(0) === 0xfff80000 && f64.getUint32(4) === 0;
    return { text: d.nanText ? d.nanText(ind) : 'nan', neg: d.nanSign && neg, special: true, nan: true };
  }
  const neg = v < 0 || Object.is(v, -0), a = Math.abs(v), away = !!d.away;
  if (a === Infinity) return { text: 'inf', neg, special: true };
  if (c === 'a') return { text: d.hex === 'apple' ? hexApple(a, prec, alt) : d.hex === 'ucrt' ? hexUcrt(a, prec, alt) : hexGlibc(a, prec, alt), neg };
  if (c === 'f') return { text: fixedAbs(a, prec ?? 6, alt, away), neg };
  if (c === 'e') {
    const P = prec ?? 6;
    if (a === 0) return { text: expText('0'.repeat(P + 1), 0, P, alt), neg };
    const [s, x] = expDigits(a, P, away);
    return { text: expText(s, x, P, alt), neg };
  }
  // %g (C99 7.19.6.1p8): X the exponent style e would have; style f with P-1-X decimals when P > X >= -4.
  const P = prec === 0 ? 1 : prec ?? 6;
  let x = 0, s = null;
  if (a !== 0) [s, x] = expDigits(a, P - 1, away);
  let t;
  if (a === 0 && d.gZeroWide) t = fixedAbs(0, P, alt);
  else if (P > x && x >= -4) t = fixedAbs(a, P - 1 - x, alt, away);
  else if (d.gCarry && alt && x === P && a < 10 ** x) t = expText('1', x, 0, true);
  else t = a === 0 ? expText('0'.repeat(P), 0, P - 1, alt) : expText(s, x, P - 1, alt);
  if (!alt) t = cropZeros(t);
  return { text: t, neg };
}

/** %g's trailing zeros of the fraction, and the point if nothing is left after it. */
function cropZeros(t) {
  const at = t.search(/[eE]/), mant = at < 0 ? t : t.slice(0, at), tail = at < 0 ? '' : t.slice(at);
  return (mant.includes('.') ? mant.replace(/0+$/, '').replace(/\.$/, '') : mant) + tail;
}

/**
 * %a as glibc writes it: a leading 1 (0 for zero and for subnormals, which keep the exponent -1022), the fraction
 * without trailing zeros; with a precision, rounded half to even, a carry reaching the leading digit (0x2p+0).
 */
function hexGlibc(a, prec, alt) {
  f64.setFloat64(0, a);
  const hi = f64.getUint32(0), bexp = (hi >>> 20) & 0x7ff;
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(f64.getUint32(4));
  let lead = bexp === 0 ? 0n : 1n;
  const exp = bexp === 0 ? (mant === 0n ? 0 : -1022) : bexp - 1023;
  let digits;
  if (prec === null) digits = mant.toString(16).padStart(13, '0').replace(/0+$/, '');
  else if (prec < 13) {
    const shift = BigInt(4 * (13 - prec)), half = 1n << (shift - 1n);
    let q = mant >> shift;
    const rem = mant & ((1n << shift) - 1n);
    if (rem > half || (rem === half && ((prec ? q : lead) & 1n))) q++;
    if (q >> BigInt(4 * prec)) { lead += 1n; q &= (1n << BigInt(4 * prec)) - 1n; }
    digits = prec ? q.toString(16).padStart(prec, '0') : '';
  } else digits = mant.toString(16).padStart(13, '0') + '0'.repeat(prec - 13);
  return `0x${lead}${digits || alt ? '.' : ''}${digits}p${exp < 0 ? '-' : '+'}${Math.abs(exp)}`;
}

/**
 * %a as Apple's libc writes it: subnormals normalised (0x1p-1074), and with a precision the digits cut where only
 * the first one dropped decides, up from 9: 0x1.18 at one digit is 0x1.1, 0x1.e847f is 0x1.e, 0x1.f9 is 0x2.0.
 */
function hexApple(a, prec, alt) {
  if (a === 0) return `0x0${prec || alt ? '.' : ''}${'0'.repeat(prec ?? 0)}p+0`;
  let { m, e } = bitsOf(a);
  const shift = 52 - (m.toString(2).length - 1);
  m <<= BigInt(shift); e -= shift;
  const x = e + 52;
  let lead = 1n, frac = m & ((1n << 52n) - 1n), digits;
  if (prec === null) digits = frac.toString(16).padStart(13, '0').replace(/0+$/, '');
  else if (prec < 13) {
    const all = frac.toString(16).padStart(13, '0');
    let q = prec ? BigInt('0x' + all.slice(0, prec)) : 0n;
    if (parseInt(all[prec], 16) >= 9) q++;
    if (q >> BigInt(4 * prec)) { lead++; q &= (1n << BigInt(4 * prec)) - 1n; }
    digits = prec ? q.toString(16).padStart(prec, '0') : '';
  } else digits = frac.toString(16).padStart(13, '0') + '0'.repeat(prec - 13);
  return `0x${lead}${digits || alt ? '.' : ''}${digits}p${x < 0 ? '-' : '+'}${Math.abs(x)}`;
}

/**
 * %a as the Universal CRT writes it: all 13 fraction digits when no precision is given, subnormals as glibc (0x0.,
 * -1022); with a precision, cut where Apple's is (the first digit dropped decides, up from 9).
 */
function hexUcrt(a, prec, alt) {
  if (prec !== null) {
    if (a !== 0 && a < 2.2250738585072014e-308) return hexGlibc(a, prec, alt);
    return a === 0 ? `0x0${prec || alt ? '.' : ''}${'0'.repeat(prec)}p+0` : hexApple(a, prec, alt);
  }
  return hexGlibc(a, 13, alt);
}

// ---------------------------------------------------------------- Visual C++'s conversions

/*
 * Visual C++ 7.1's C library first turns the double into 17 significant digits and a decimal point position
 * (_fltout); infinity and NaN become the "digits" 1#INF, 1#QNAN, 1#SNAN or 1#IND (the x87's default NaN), point
 * after the 1. Each conversion then cuts that string where it needs it and rounds it on its own: up when the
 * first character dropped is '5' or more, carrying through 9s, adding one to whatever character is last -- so
 * %.0f of 2.5 is 3, %.25f of 0.1 is 0.1000000000000000100000000, and %.1f of infinity is 1.$ ('#' plus one).
 * -0 is printed without its sign. Exponents have three digits.
 */
function msvcrtDigits(v, d) {
  f64.setFloat64(0, v);
  const neg = f64.getUint8(0) >= 0x80;
  if (Number.isNaN(v)) {
    const hi = f64.getUint32(0), lo = f64.getUint32(4);
    const quiet = (hi & 0x80000) !== 0, ind = neg && quiet && (hi & 0x7ffff) === 0 && lo === 0;
    return { mant: ind ? '1#IND' : quiet ? '1#QNAN' : '1#SNAN', point: 1, neg };
  }
  if (!Number.isFinite(v)) return { mant: '1#INF', point: 1, neg };
  if (v === 0) return { mant: '0', point: 0, neg: false };
  // To nearest, but an exact tie at the 17th digit goes down (372138850302007.875 is ...787). Only a value whose
  // 18th digit is a 5 can be one, and then the exact quotient decides.
  const a = Math.abs(v), t = a.toExponential(17), at = t.indexOf('e');
  let [s, x] = expDigits(a, 16);
  if (d.tieDown && t[at - 1] === '5') {
    const { m, e } = bitsOf(a), p = 16 - Number(t.slice(at + 1));
    let num = m, den = 1n;
    if (e >= 0) num <<= BigInt(e); else den <<= BigInt(-e);
    if (p >= 0) num *= 10n ** BigInt(p); else den *= 10n ** BigInt(-p);
    const q = num / den;
    if ((num - q * den) * 2n === den) { s = q.toString(); x = Number(t.slice(at + 1)); }
  }
  return { mant: s.replace(/0+$/, '') || '0', point: x + 1, neg };
}

/** The first n characters of the mantissa (zeros past its end), rounded on the next one: [digits, point]. */
function msvcrtCut({ mant, point }, n) {
  if (n < 0) return ['', point];
  const chars = (mant.slice(0, n) + '0'.repeat(Math.max(0, n - mant.length))).split('');
  if (n < mant.length && mant[n] >= '5') {
    let k = n - 1;
    while (k >= 0 && chars[k] === '9') chars[k--] = '0';
    if (k >= 0) chars[k] = String.fromCharCode(chars[k].charCodeAt(0) + 1);
    else { chars.unshift('1'); point++; chars.length = Math.max(n, 1); }
  }
  return [chars.join(''), point];
}

function msvcrtFixed(f, p, alt) {
  const [digs, point] = msvcrtCut(f, p + f.point);
  const at = (k) => (k >= 0 && k < digs.length ? digs[k] : '0');
  let int = '';
  if (point <= 0) int = '0';
  else for (let k = 0; k < point; k++) int += at(k);
  let frac = '';
  for (let k = 0; k < p; k++) frac += at(point + k);
  return p || alt ? `${int}.${frac}` : int;
}

function msvcrtExp(f, p, alt) {
  const [digs, point] = msvcrtCut(f, p + 1);
  const x = f.mant === '0' ? 0 : point - 1;
  return `${digs[0]}${p || alt ? '.' : ''}${digs.slice(1)}e${x < 0 ? '-' : '+'}${String(Math.abs(x)).padStart(3, '0')}`;
}

function msvcrtFloat(v, c, prec, alt, d) {
  const f = msvcrtDigits(v, d), special = !Number.isFinite(v);
  let text;
  if (c === 'f') text = msvcrtFixed(f, prec ?? 6, alt);
  else if (c === 'e') text = msvcrtExp(f, prec ?? 6, alt);
  else {
    const P = prec === 0 ? 1 : prec ?? 6;
    const [digs, point] = msvcrtCut(f, P), r = { mant: digs, point };
    const mag = point - 1;
    text = mag < -4 || mag >= P ? msvcrtExp({ ...r, mant: f.mant === '0' ? '0' : digs }, P - 1, alt) : msvcrtFixed(r, P - point, alt);
    if (!alt) text = cropZeros(text);
  }
  return { text, neg: f.neg, special: false, nan: special && Number.isNaN(v) };
}
