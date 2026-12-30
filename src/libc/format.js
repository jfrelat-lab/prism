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
//   WATCOM  Open Watcom 2.0's C library for DOS/4GW (WATCOM_LINUX: built for Linux, where %F is C99's), ILP32
//   BORLAND Borland C++ 3.1's large-model library, 16-bit
//   DJGPP   DJGPP 2.05's libc, ILP32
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

/*
 * Open Watcom's (bld/clib/streamio/c/prtf.c, bld/mathlib/c/efgfmt.c and ldcvt.c, transcribed): a double's digits
 * worked out in the x87's 80-bit arithmetic, at most 20 and rounded half up on their own string (watcomFloat), zero
 * and -0 unsigned, inf and nan never zero-padded, %a with every fraction digit and no precision, a null %s as nothing,
 * %p as 8 hex digits.
 */
export const WATCOM = {
  name: 'watcom', sizes: ILP32,
  nil: null, pointer: (v, bits) => v.toString(16).padStart(bits / 4, '0'),
  nullString: () => '',
  nanSign: true, float: 'watcom', hex: 'watcom', gCarry: false, lengths: 'watcom', unknownAlone: true, farF: true,
};
/** The same library built for Linux, where F is the conversion C99 names. */
export const WATCOM_LINUX = { ...WATCOM, name: 'watcom-linux', farF: false };

/*
 * Borland C++ 3.1's library, large model (CL.LIB, MATHL.LIB): a 16-bit int and size_t, a 32-bit long and far
 * pointer, no 64-bit type. Its printf is its own machine (borlandFormat, transcribed): it shares nothing with C's.
 */
/** DJGPP 2.05's libc (djdev205), its printf transcribed from djlsr205's doprnt.c. */
export const DJGPP = { name: 'djgpp', sizes: ILP32, engine: 'djgpp' };

export const BORLAND = {
  name: 'borland', sizes: { int: 16, long: 32, llong: 32, size: 16, ptrdiff: 16, intmax: 32, ptr: 32 },
  engine: 'borland',
};

const SIZE_OF_LEN = { hh: 'int', h: 'int', l: 'long', ll: 'llong', q: 'llong', j: 'intmax', z: 'size', t: 'ptrdiff', I64: 'llong', I32: 'int', L: 'llong' };

export function cformat(fmt, arg, d = GLIBC) {
  if (d.engine === 'borland') return borlandFormat(fmt, arg, d);
  if (d.engine === 'djgpp') return djgppFormat(fmt, arg, d);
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
    if (d.lengths === 'watcom') {
      // getprintspecs: one modifier, read by a switch -- ll, l, w, hh, h, I64 (an I without 64 is not one), L
      // (long double, nothing for an integer), j, z, t, and W and N (far and near); F is far too where the library
      // has far pointers (DOS, DOS/4GW: __FAR_SUPPORT__), and %F is then no conversion
      const m = (d.farF ? /^(ll|hh|I64|[lwhLjztWNF])/ : /^(ll|hh|I64|[lwhLjztWN])/).exec(fmt.slice(i, i + 3));
      if (m) {
        if ('WNF'.includes(m[1]) && fmt[i + 1] && 'snp'.includes(fmt[i + 1])) throw new Error(`printf %${m[1]}${fmt[i + 1]}: Watcom's far and near pointers are not modelled`);
        len = m[1] === 'w' ? 'l' : 'LWNF'.includes(m[1]) ? '' : m[1]; i += m[1].length;
      }
    } else if (fmt[i] === 'I' && d.msLengths) {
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
        const r = d.float === 'msvcrt' ? msvcrtFloat(v, conv.toLowerCase(), prec, alt, d) : d.float === 'watcom' ? watcomFloat(v, conv.toLowerCase(), prec, alt)
          : exactFloat(v, conv.toLowerCase(), prec, alt, d);
        body = r.text; zeroOK = !r.special || !!d.padSpecial;
        if (r.neg) sign = '-';
        else if (!(r.nan && !d.nanSign)) sign = flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
        if (upper) body = body.toUpperCase();
        // (Watcom's 0x is a part of the digits: the 0 flag pads before it)
        if (body[0] === '0' && (body[1] === 'x' || body[1] === 'X') && d.float !== 'watcom') { prefix = body.slice(0, 2); body = body.slice(2); }
        break;
      }
      default:
        // Watcom's formstring writes the character alone, none of the specification before it 
        out += d.unknownAlone ? (fmt[i] ?? '') : fmt.slice(start, i + 1);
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

// ---------------------------------------------------------------- Open Watcom's conversions

/*
 * The x87's extended format, as ldcvt.c computes in it (its precision control set to 64 bits, rounding to nearest):
 * { m, e } is m * 2^e, m a 64-bit BigInt with its top bit set, or m = 0n for zero. Each operation is exact, then
 * rounded to 64 bits to nearest, ties to even; `sticky` says a part below what is given was dropped (a quotient's).
 */
const X64 = 1n << 64n, X63 = 1n << 63n;
function xRound(m, e, sticky = false) {
  if (m === 0n) return { m: 0n, e: 0 };
  let bits = m.toString(2).length, shift = bits - 64;
  if (shift <= 0) return { m: m << BigInt(-shift), e: e + shift };
  const S = BigInt(shift), keep = m >> S, rem = m & ((1n << S) - 1n), half = 1n << (S - 1n);
  let k = keep;
  if (rem > half || (rem === half && (sticky || (keep & 1n)))) k++;
  if (k === X64) return { m: X63, e: e + shift + 1 };
  return { m: k, e: e + shift };
}
const xMul = (a, b) => xRound(a.m * b.m, a.e + b.e);
function xDiv(a, b) {
  if (a.m === 0n) return a;
  const n = a.m << 67n, q = n / b.m;
  return xRound(q, a.e - 67 - b.e, n % b.m !== 0n);
}
/** a - b, a >= b >= 0. */
function xSub(a, b) {
  if (b.m === 0n) return a;
  const e = Math.min(a.e, b.e);
  return xRound((a.m << BigInt(a.e - e)) - (b.m << BigInt(b.e - e)), e);
}
/** __LDI4 on a value under 2^31: chopped toward zero. */
const xInt = (a) => (a.m === 0n ? 0 : Number(a.e >= 0 ? a.m << BigInt(a.e) : a.m >> BigInt(-a.e)));
const xOf = (n) => xRound(BigInt(n), 0);
/** The biased exponent field (0 for zero), as ld.exponent. */
const xExp = (a) => (a.m === 0n ? 0 : a.e + 63 + 0x3fff);
/** An LDPowTable entry: { low_word, high_word, exponent }. */
const xConst = (low, high, exp) => ({ m: (BigInt(high) << 32n) | BigInt(low), e: exp - 0x3fff - 63 });
const LD_POW = [[0x00000000, 0xA0000000, 0x4002], [0x00000000, 0xC8000000, 0x4005], [0x00000000, 0x9C400000, 0x400C], [0x00000000, 0xBEBC2000, 0x4019],
  [0x04000000, 0x8E1BC9BF, 0x4034], [0x2B70B59E, 0x9DC5ADA8, 0x4069], [0xFFCFA6D5, 0xC2781F49, 0x40D3], [0x80E98CE0, 0x93BA47C9, 0x41A8],
  [0x9DF9DE8E, 0xAA7EEBFB, 0x4351], [0xA60E91C7, 0xE319A0AE, 0x46A3],
  [0x81750C17, 0xC9767586, 0x4D48], [0xC53D5DE5, 0x9E8B3B5D, 0x5A92], [0x8A20979B, 0xC4605202, 0x7525]].map((t) => xConst(...t));
const X_E8 = xConst(0, 0xBEBC2000, 0x4019), X_E16 = xConst(0x04000000, 0x8E1BC9BF, 0x4034), X_ONE = xConst(0, 0x80000000, 0x3fff);
const xLess = (a, b) => xExp(a) < xExp(b) || (xExp(a) === xExp(b) && a.m < b.m);
/** _LDScale10x: times 10^scale, the factor a product of the table's powers, low ones first (CalcScaleFactor). */
function xScale10(a, scale) {
  if (scale === 0) return a;
  let n = Math.abs(scale), f = X_ONE;
  if (n >= 8192) return scale < 0 ? { m: 0n, e: 0 } : { m: X63, e: 0x7fff - 0x3fff - 63 };   // CalcScaleFactor's infinity
  for (let k = 0; n > 0; n >>= 1, k++) if (n & 1) f = xMul(f, LD_POW[k]);
  return scale < 0 ? xDiv(a, f) : xMul(a, f);
}

/*
 * __cvtld for a double, then DoFFormat or DoEFormat: the text between the sign and the padding, `neg` the sign
 * cvt.sign carries (none for zero, nor for a value that rounds to no digits).
 */
function watcomFloat(v, c, prec, alt) {
  if (Number.isNaN(v) || !Number.isFinite(v)) {
    f64.setFloat64(0, v);
    return { text: Number.isNaN(v) ? 'nan' : 'inf', neg: f64.getUint8(0) >= 0x80, special: true, nan: Number.isNaN(v) };
  }
  f64.setFloat64(0, v);
  let neg = f64.getUint8(0) >= 0x80;
  const a = Math.abs(v);
  if (c === 'a') return { text: hexWatcom(a), neg: a === 0 ? false : neg };
  // efgfmt.c: the precision (6 if none; 0 is 1 for g), scale 1 but 0 for f, F_DOT for #
  let ndigits = prec ?? 6;
  if (c === 'g' && ndigits === 0) ndigits = 1;
  const F = c === 'f', E = c === 'e', G = c === 'g', scale = F ? 0 : 1;
  let ld = a === 0 ? { m: 0n, e: 0 } : (() => { const { m, e } = bitsOf(a); return xRound(m, e); })();
  let xexp = 0, value = 0;
  if (a === 0) neg = false;
  else {
    xexp = Math.trunc(((xExp(ld) - 0x3ffe) * 30103) / 100000) - 4;
    if (xexp < 0) { xexp = -((-xexp + 3) & ~3); ld = xScale10(ld, -xexp); }
    else if (xexp > 0) {
      if (xLess(ld, X_E8)) xexp = 0;
      else if (xLess(ld, X_E16)) {
        value = xInt(xDiv(ld, X_E8));
        ld = xSub(ld, xMul(xOf(value), X_E8));
        xexp = 8;
      } else { xexp &= ~3; ld = xScale10(ld, -xexp); }
    }
  }
  let n = F ? ndigits + xexp + 2 + 8 + (scale > 0 ? scale : 0) : ndigits + 4 + 4;
  if (n > 24) n = 24;
  // the digits, eight at a time, after a leading '0' for a carry out of 99...9
  let digits = '';
  while (n > 0) {
    n -= 8;
    if (value === 0) {
      if (xExp(ld) === 0) break;
      value = xInt(ld);
      if (n > 0) ld = xMul(xSub(ld, xOf(value)), X_E8);
    }
    digits += String(value).padStart(8, '0');
    value = 0;
  }
  let buf = '0' + digits, p = 1;
  n = digits.length;
  xexp += 7;
  while (buf[p] === '0') { n--; xexp--; p++; }
  let nsig = ndigits;
  if (F) { xexp += scale; nsig += xexp + 1; }
  else if (E) { if (scale > 0) nsig++; else nsig += scale; xexp = xexp + 1 - scale; }
  if (nsig >= 0) {
    if (nsig > n) nsig = n;
    if (nsig > 20) nsig = 20;
    const drop = n > nsig && buf[p + nsig] >= '5' ? '9' : '0';
    let i = nsig;
    // (reading below the digits, as the C does past stkbuf, stops at the leading '0' or before the string)
    while (--i >= -p && (buf[p + i] ?? '') === drop) nsig--;
    if (drop === '9') buf = buf.slice(0, p + i) + String.fromCharCode(buf.charCodeAt(p + i) + 1) + buf.slice(p + i + 1);
    if (i < 0) { p--; nsig++; xexp++; }
  }
  if (nsig <= 0) { nsig = 1; xexp = 0; buf = '0' + buf.slice(1); p = 0; neg = false; }
  const digs = buf.slice(p);
  const cvt = { ndigits, scale, dot: alt, g: G };
  const r = F || (G && xexp >= -4 && xexp < ndigits) ? watcomF(cvt, digs, nsig, xexp) : watcomE(cvt, digs, nsig, xexp);
  return { text: r, neg };
}

/** DoFFormat: the text it writes with its zeros (nz1, nz2) put where __prtf puts them. */
function watcomF(cvt, p, nsig, xexp) {
  let ndigits = cvt.ndigits, buf = '';
  const z = (k) => '0'.repeat(Math.max(0, k));
  ++xexp;
  if (cvt.g) { if (nsig < ndigits && !cvt.dot) ndigits = nsig; ndigits -= xexp; if (ndigits < 0) ndigits = 0; }
  if (xexp <= 0) {
    buf = '0' + (ndigits > 0 || cvt.dot ? '.' : '');
    if (ndigits < -xexp) xexp = -ndigits;
    const nz1 = -xexp;
    ndigits += xexp;
    if (ndigits < nsig) nsig = ndigits;
    return buf + z(nz1) + p.slice(0, nsig) + z(ndigits - nsig);
  }
  if (nsig < xexp) return p.slice(0, nsig) + z(xexp - nsig) + (ndigits > 0 || cvt.dot ? '.' : '') + z(ndigits);
  buf = p.slice(0, xexp) + (ndigits > 0 || cvt.dot ? '.' : '');
  nsig -= xexp;
  if (ndigits < nsig) nsig = ndigits;
  return buf + p.slice(xexp, xexp + nsig) + z(ndigits - nsig);
}

/** DoEFormat, with efgfmt.c's exponent of at least two digits. */
function watcomE(cvt, p, nsig, xexp) {
  let ndigits = cvt.ndigits, buf = '', nz1 = 0;
  if (cvt.scale <= 0) ndigits += cvt.scale; else { ndigits -= cvt.scale; ndigits++; }
  if (cvt.g) { if (nsig < ndigits && !cvt.dot) ndigits = nsig; --ndigits; if (ndigits < 0) ndigits = 0; }
  let q = 0;
  if (cvt.scale <= 0) buf += '0';
  else {
    let n = Math.min(cvt.scale, nsig);
    buf += p.slice(0, n); q = n; nsig -= n;
    if (n < cvt.scale) buf += '0'.repeat(cvt.scale - n);
  }
  if (ndigits > 0 || cvt.dot) buf += '.';
  if (cvt.scale < 0) buf += '0'.repeat(-cvt.scale);
  if (ndigits > 0) { if (ndigits < nsig) nsig = ndigits; buf += p.slice(q, q + nsig); nz1 = ndigits - nsig; }
  let x = xexp, sign = '+';
  if (x < 0) { sign = '-'; x = -x; }
  const width = x >= 1000 ? 4 : x >= 100 ? 3 : 2;
  return buf + '0'.repeat(nz1) + 'e' + sign + String(x).padStart(width, '0');
}

/*
 * The A format: every fraction digit, no precision; zero as 0x0p+0. A subnormal is a normal number once widened to
 * 80 bits, so its digit before the point is 1 (__LDClass), with the exponent read off the double: 0x1.<fraction>p-1023.
 */
function hexWatcom(a) {
  if (a === 0) return '0x0p+0';
  f64.setFloat64(0, a);
  const hi = f64.getUint32(0), lo = f64.getUint32(4), e = (hi >>> 20) & 0x7ff;
  let frac = ((BigInt(hi & 0xfffff) << 32n) | BigInt(lo)).toString(16).padStart(13, '0').replace(/0+$/, '');
  const x = e - 0x3ff;
  return `0x1${frac ? '.' + frac : ''}p${x >= 0 ? '+' : ''}${x}`;
}

// ---------------------------------------------------------------- Borland C++ 3.1's printf

/*
 * Transcribed from the library's own code (CL.LIB's __VPRINTER and __LONGTOA, MATHL.LIB's __turboCvt, __XCVT
 * and __POW10, disassembled), step for step: the quirks are the code's, not choices. %p, and L before a double,
 * are not modelled. The x87 runs with Borland's control word on a 387: 64-bit precision, rounding to nearest.
 */
// __VPRINTER's class of each character from ' ' to DEL (its _DATA from offset 7, as the library holds it)
const B_CLASS = '00 14 14 01 14 15 14 14 14 14 02 00 14 03 04 14 09 05 05 05 05 05 05 05 05 05 14 14 14 14 14 14 14 14 14 14 14 0f 17 0f 08 14 14 14 07 14 16 14 14 14 14 14 14 14 14 14 0d 14 14 14 14 14 14 14 14 14 14 10 0a 0f 0f 0f 08 0a 14 14 06 14 12 0b 0e 14 14 11 14 0c 14 14 0d 14 14 14 14 14 14 14'.split(' ').map((h) => parseInt(h, 16));

function borlandFormat(fmt, arg, d) {
  const farDefault = d.sizes.ptr === 32;
  let out = '';
  for (let i = 0; i < fmt.length; i++) {
    if (fmt[i] !== '%') { out += fmt[i]; continue; }
    const after = i + 1;                                     // [bp-10h]: where an unknown conversion prints from
    if (fmt[after] === '%') { out += '%'; i = after; continue; }
    let flags = farDefault ? 0x20 : 0, stage = 0, width = -1, prec = -1, signCh = '', zeros = 0;
    let j = after, body = null, conv = '';
    const unknown = () => { out += '%' + fmt.slice(after); return true; };
    let stop = false;
    for (;; j++) {
      const c = fmt[j] ?? '\0', code = c.charCodeAt(0) - 0x20;
      const cls = code >= 0 && code < 0x60 ? B_CLASS[code] : 20;
      if (cls >= 19 && cls <= 21) { stop = unknown(); break; }
      if (cls === 0) { if (stage) { stop = unknown(); break; } if (signCh !== '+') signCh = c; continue; }
      if (cls === 1) { if (stage) { stop = unknown(); break; } flags |= 1; continue; }
      if (cls === 3) { if (stage) { stop = unknown(); break; } flags |= 2; continue; }
      if (cls === 22) { flags &= ~0x20; stage = 5; continue; }
      if (cls === 23) { flags |= 0x20; stage = 5; continue; }
      if (cls === 6) { flags |= 0x10; stage = 5; continue; }
      if (cls === 7) { flags = (flags | 0x100) & ~0x10; stage = 5; continue; }
      if (cls === 8) { flags &= ~0x10; stage = 5; continue; }
      if (cls === 9 && stage === 0) { if (!(flags & 2)) { flags |= 8; stage = 1; } continue; }
      if (cls === 2) {
        const v = (Number(arg.next('int')) << 16) >> 16;
        if (stage < 2) { width = v < 0 ? -v : v; if (v < 0) flags |= 2; stage = 3; continue; }
        if (stage === 4) { prec = v; stage = 5; continue; }
        stop = unknown(); break;
      }
      if (cls === 4) { if (stage >= 4) { stop = unknown(); break; } stage = 4; prec++; continue; }
      if (cls === 5 || cls === 9) {
        const v = c.charCodeAt(0) - 48;
        if (stage <= 2) { stage = 2; width = width < 0 ? v : (width * 10 + v) & 0xffff; continue; }
        if (stage === 4) { prec = prec === 0 ? v : (prec * 10 + v) & 0xffff; continue; }
        stop = unknown(); break;
      }
      conv = c;
      break;
    }
    if (stop) return out;
    i = j;
    let str;
    if (cls(conv) >= 10 && cls(conv) <= 13) {                 // d i o u x X, through __LONGTOA
      const base = conv === 'o' ? 8 : 'xX'.includes(conv) ? 16 : 10, signed = conv === 'd' || conv === 'i';
      if (base !== 10) signCh = '';
      let v;
      if (flags & 0x10) v = Number(arg.next('long')) | 0;
      else { const w = Number(arg.next('int')) & 0xffff; v = signed ? (w << 16) >> 16 : w; }
      if (v === 0 && prec === 0) str = '';
      else {
        if (v !== 0) flags |= 4;
        let n = v, s = '';
        if (n < 0 && signed) { s = '-'; n = -n; }
        n >>>= 0;
        const digits = n.toString(base);
        str = s + (conv === 'X' ? digits.toUpperCase() : digits);
      }
      ({ str, zeros } = borlandWidths(str, flags, width, prec, signCh, prec >= 0));
    } else if ('eEfgG'.includes(conv)) {
      if (flags & 0x100) throw new Error('printf %L before a double: Borland\'s long double is not modelled');
      str = borlandCvt(Number(arg.next('double')), flags & 1, conv, prec < 0 ? 6 : prec, d);
      ({ str, zeros } = borlandWidths(str, flags, width, prec, signCh, false));
    } else if (conv === 'c') { str = String.fromCharCode(Number(arg.next('int')) & 0xff); }
    else if (conv === 's') {
      const p = Number(arg.next(flags & 0x20 ? (farDefault ? 'ptr' : 'farptr') : (farDefault ? 'nearptr' : 'ptr')));
      str = p === 0 ? '(null)' : arg.str(p);
      if (prec >= 0 && str.length > prec) str = str.slice(0, prec);
    } else if (conv === 'n') {
      const p = Number(arg.next(flags & 0x20 ? (farDefault ? 'ptr' : 'farptr') : (farDefault ? 'nearptr' : 'ptr')));
      arg.store(p, flags & 0x10 ? 'long' : 'int', out.length);
      continue;
    } else throw new Error(`printf %${conv}: Borland's is not modelled`);
    // 37Eh: the field
    let bx = width, cx = str.length, k = 0, prefix = false;
    if ((flags & 5) === 5) {
      if (conv === 'o') { if (zeros <= 0) zeros = 1; }
      else if (conv === 'x' || conv === 'X') { prefix = true; bx -= 2; zeros -= 2; if (zeros < 0) zeros = 0; }
    }
    cx += zeros;
    if (!(flags & 2)) while (bx > cx) { out += ' '; bx--; }
    if (prefix) out += '0' + conv;
    if (zeros > 0) {
      cx -= zeros; bx -= zeros;
      if ('- +'.includes(str[0] ?? '\0')) { out += str[k++]; cx--; bx--; }
      out += '0'.repeat(zeros);
    }
    if (cx) { bx -= cx; out += str.slice(k, k + cx); }
    if (bx > 0) out += ' '.repeat(bx);
  }
  return out;
  function cls(c) { const code = c.charCodeAt(0) - 0x20; return code >= 0 && code < 0x60 ? B_CLASS[code] : 20; }
}

/** 23Bh to 37Bh: the zeros a precision or the 0 flag asks for, and the sign character put before the digits. */
function borlandWidths(str, flags, width, prec, signCh, byPrecision) {
  let zeros = 0;
  const len = () => str.length - (str[0] === '-' ? 1 : 0);
  if (byPrecision) { const z = prec - len(); if (z > 0) zeros = z; }
  else if ((flags & 8) && width > 0) { const z = width - len(); if (z > 0) zeros = z; }
  let signed = str[0] === '-';
  if (!signed && signCh) { str = signCh + str; signed = true; }
  if (signed && zeros > 0 && prec < 0) zeros--;
  return { str, zeros };
}

/** __turboCvt: the digits of __XCVT laid out as %e, %f or %g. */
function borlandCvt(v, alt, conv, prec, d) {
  if (prec > 40) prec = 40;
  const p4 = prec, up = conv.toUpperCase();
  let nd;
  if (up === 'F') nd = -prec;
  else if (prec > 0) nd = prec;
  else nd = 1;
  if (up === 'E' && (up === 'F' || prec > 0)) { nd++; prec++; }
  const { digits, dx: bx0, sign } = borlandXcvt(v, nd, d);
  if (bx0 === 0x7fff) return (sign ? '-' : '+') + 'INF';
  if (bx0 === 0x7ffe) return (sign ? '-' : '+') + 'NAN';
  let out = sign ? '-' : '';
  const start = 0;                          // the buffer's start, before the sign
  let bx = bx0;
  const trim = () => {
    let end = out.length;
    if (up === 'G') { while (out[end - 1] === '0') { end--; if (!(end > start)) { out = out.slice(0, end); return; } } }
    if (out[end - 1] === '.') end--;
    out = out.slice(0, end);
  };
  const fixed = up === 'F' ? bx <= 40 : up === 'E' ? false : !(bx < -3 || bx > (prec || 1)) && bx <= 40;
  if (fixed) {
    let cx = 0;
    if (bx <= 0) { out += '0.'; cx = 1; if (bx < 0) { out += '0'.repeat(-bx); bx = 0; cx = 0; } }
    for (const ch of digits) { out += ch; bx--; if (bx === 0) { out += '.'; cx++; } }
    cx += p4;
    let skip = false;
    if (prec > cx) { const n = prec - cx; bx += n; out += '0'.repeat(n); bx--; if (bx === 0) skip = true; }
    if (!skip) { bx--; if (bx === 0) skip = true; }
    if (!skip && !alt) trim();
    if (out.length === start) out += '0';
    return out;
  }
  out += digits[0];
  if (digits.length < 2) { if (alt) out += '.'; }
  else { out += '.' + digits.slice(1); if (!alt) trim(); }
  out += conv === conv.toLowerCase() ? 'e' : 'E';
  let x = bx - 1;
  out += x < 0 ? '-' : '+';
  if (x < 0) x = -x;
  return out + (x > 999 ? String(x) : x > 99 ? String(x) : String(x).padStart(2, '0'));
}

/*
 * __XCVT: ndigits significant digits (ndigits > 0) or -ndigits after the point, at most 18 of them computed (the
 * rest zeros, up to 40), and dx with the value 0.<digits> * 10^dx. 0x7fff for infinity, 0x7ffe for a NaN.
 */
function borlandXcvt(v, ndigits, d = {}) {
  f64.setFloat64(0, v);
  const sign = f64.getUint8(0) >= 0x80 ? 1 : 0;
  const a = Math.abs(v);
  if (Number.isNaN(v)) return { digits: '', dx: 0x7ffe, sign };
  if (a === Infinity) return { digits: '', dx: 0x7fff, sign };
  const zeroPath = () => {
    let cx = ndigits > 0 ? ndigits : -ndigits + 1;
    if (cx > 40) cx = 40;
    return { digits: '0'.repeat(cx), dx: 1, sign };
  };
  if (a === 0) return zeroPath();
  const { m, e } = bitsOf(a);
  let y = xRound(m, e);
  const E = xExp(y), top = Number(y.m >> 56n) & 0xff;
  const sum = (((E - 0x3fff) * 0x4d10) | 0) + ((top << 1) & 0xff) * 0x4d;
  let dx = (sum >> 16) + ((sum & 0xffff) ? 1 : 0);
  let ax = ndigits > 0 ? ndigits : -ndigits + dx;
  if (ndigits <= 0 && ax < 0) return zeroPath();
  if (ax > 18) ax = 18;
  let bx = ax;
  for (let s = bx - dx; s !== 0;) {
    const n = Math.min(Math.abs(s), 0x1344), p = borlandPow10(n);
    if (s < 0) { y = xDiv(y, p); s += n; } else { y = xMul(y, p); s -= n; }
  }
  const TEN = xOf(10);
  if (!xLess(y, borlandPow10(bx))) {
    dx++; bx++;
    if (bx > 18 || ndigits > 0) { y = xDiv(y, TEN); bx--; }
  } else if (xLess(y, borlandPow10(bx - 1))) {
    dx--; bx--;
    if (ndigits > 0) { y = xMul(y, TEN); bx++; }
  }
  if (bx < 0) return zeroPath();
  // FRNDINT, to nearest, ties to even; FBSTP: 18 BCD digits, or the packed indefinite past 10^18 - 1
  // (fbstpDouble: the integer through the nearest double, as an x87 kept in doubles stores it -- a gate's control)
  const r = d.fbstpDouble ? BigInt(Number(xRoundInt(y))) : xRoundInt(y);
  const bcd = r > 999999999999999999n ? [0, 0, 0, 0, 0, 0, 0, 0xc0, 0xff, 0xff]
    : [...r.toString().padStart(18, '0')].reverse().reduce((t, ch, k) => { t[k >> 1] |= (ch.charCodeAt(0) - 48) << ((k & 1) * 4); return t; }, new Array(10).fill(0));
  let digits = '', ch = 0;
  if (bx === 0) { if ((bcd[0] ^ 1) !== 0) return zeroPath(); }
  else {
    const out = [];
    for (let k = 0; k < bx; k++) { const c = 0x30 + ((bcd[k >> 1] >> ((k & 1) * 4)) & 0xf); out.unshift(String.fromCharCode(c)); ch |= c; }
    digits = out.join('');
  }
  if ((ch & 0xf) === 0) {
    dx++;
    if (ndigits <= 0) digits += '0';
    if (digits.length) digits = '1' + digits.slice(1);
  }
  let cx = ndigits > 0 ? ndigits : -ndigits + dx;
  if (cx < 0 || cx > 40) cx = 40;
  if (cx > digits.length) digits += '0'.repeat(cx - digits.length);
  return { digits, dx, sign };
}

/** __POW10: 10^n for |n| <= 4932, as an 80-bit value: 10^(n&7), then the table's powers, the reciprocal for n < 0. */
const B_POW = [[0, 0xBEBC2000, 0x4019], [0x04000000, 0x8E1BC9BF, 0x4034], [0x2B70B59E, 0x9DC5ADA8, 0x4069], [0xFFCFA6D5, 0xC2781F49, 0x40D3],
  [0x80E98CE0, 0x93BA47C9, 0x41A8], [0x9DF9DE8E, 0xAA7EEBFB, 0x4351], [0xA60E91C7, 0xE319A0AE, 0x46A3], [0x81750C17, 0xC9767586, 0x4D48],
  [0xC53D5DE5, 0x9E8B3B5D, 0x5A92], [0x8A20979B, 0xC4605202, 0x7525]].map((t) => xConst(...t));
function borlandPow10(n) {
  if (n === 0) return X_ONE;
  let k = Math.abs(n), p = xOf(10 ** (k & 7));
  k >>= 3;
  for (let b = 0; k; b++, k >>= 1) if (k & 1) p = xMul(p, B_POW[b]);
  return n < 0 ? xDiv(X_ONE, p) : p;
}
/** FRNDINT to nearest, ties to even, of a positive extended value: the integer. */
function xRoundInt(a) {
  if (a.m === 0n) return 0n;
  if (a.e >= 0) return a.m << BigInt(a.e);
  const S = BigInt(-a.e);
  if (S > 65n) return 0n;
  const q = a.m >> S, rem = a.m & ((1n << S) - 1n), half = 1n << (S - 1n);
  return rem > half || (rem === half && (q & 1n)) ? q + 1n : q;
}

// ---------------------------------------------------------------- DJGPP 2.05's printf

/*
 * src/libc/ansi/stdio/doprnt.c of djlsr205, transcribed: _doprnt's switch, then doprnt_cvtl, which makes its
 * digits by long double arithmetic -- each operation one x87 rounding at 64 bits, as libc.a computes them.
 * The buffer is modelled as doprnt.c's char array, its pointers as indices, so the rounding carry and the
 * "negative zero" walk read and write exactly the cells the C does.
 */
const DJ_BUF = 4952 + 39 + 1, DJ_MAXFRACT = 39;
const DJ_LONGINT = 1, DJ_LONGDBL = 2, DJ_SHORTINT = 4, DJ_CHARINT = 8, DJ_FLOAT = 0x10, DJ_FINITE = 0x20, DJ_ALT = 0x40,
  DJ_LADJUST = 0x80, DJ_ZEROPAD = 0x100, DJ_HEXPREFIX = 0x200, DJ_UPPER = 0x800;
const xTen = xOf(10);
const xPow2 = (k) => ({ m: X63, e: k - 63 });
const DJ_PREC = xPow2(-65), DJ_INVPREC = xPow2(65);
const bitLen = (n) => n.toString(2).length;
/** 10^n as gcc reads the literal 1eNL: rounded once to 64 bits. */
function xPow10Literal(n) {
  if (n >= 0) return xRound(10n ** BigInt(n), 0);
  const den = 10n ** BigInt(-n), K = bitLen(den) + 70, num = 1n << BigInt(K);
  return xRound(num / den, -K, num % den !== 0n);
}
const DJ_POWTEN = [], DJ_POWTENNEG = [];
for (let k = 0; k <= 12; k++) { DJ_POWTEN.push(xPow10Literal(2 ** k)); DJ_POWTENNEG.push(xPow10Literal(-(2 ** k))); }
const xZero = { m: 0n, e: 0 };
const xIsZero = (a) => a.m === 0n;
const xEq = (a, b) => a.m === b.m && (a.m === 0n || a.e === b.e);
const xLe = (a, b) => xEq(a, b) || (a.m === 0n ? b.m !== 0n : b.m !== 0n && xLess(a, b));
const xLt = (a, b) => !xLe(b, a);
const xOfDouble = (v) => (v === 0 ? xZero : (() => { const { m, e } = bitsOf(v); return xRound(m, e); })());
/** modfl: the integer part (chopped) and the fraction, both exact. */
function xModf(a) {
  if (a.m === 0n || a.e >= 0) return [a, xZero];
  if (a.e <= -64) return [xZero, a];
  const S = BigInt(-a.e), ip = (a.m >> S) << S;
  return [ip === 0n ? xZero : xRound(ip, a.e), a.m === ip ? xZero : xRound(a.m - ip, a.e)];
}
/** (int)(a - b), a and b integral: the difference may be negative, which tochar makes '0'. */
function xIntDiff(a, b) {
  const e = Math.min(a.e, b.e);
  const d = (a.m << BigInt(a.e - e)) - (b.m << BigInt(b.e - e));
  if (d === 0n) return 0;
  const r = xRound(d < 0n ? -d : d, e), n = xInt(r);
  return d < 0n ? -n : n;
}
const djToChar = (n) => (n > 9 ? '9' : n < 0 ? '0' : String.fromCharCode(48 + n));
const djToDigit = (c) => (c < '0' ? 0 : c > '9' ? 9 : c.charCodeAt(0) - 48);

function djgppFormat(fmt, arg, d) {
  let out = '', cnt = 0;
  for (let i = 0; ; i++) {
    while (i < fmt.length && fmt[i] !== '%') { out += fmt[i++]; cnt++; }
    if (i >= fmt.length) return out;
    let flags = 0, dprec = 0, fpprec = 0, width = 0, prec = -1, sign = '', size = 0, text = '', base = 0, value = 0n, conv = '';
    const at = () => fmt[i] ?? '\0';
    rflag: for (;;) {
      const c = fmt[++i] ?? '\0';
      switch (c) {
        case "'": continue rflag;                       // "C" locale: no separator, a no-op
        case ' ': if (!sign) sign = ' '; continue rflag;
        case '#': flags |= DJ_ALT; continue rflag;
        case '*':
          if ((width = Number(arg.next('int')) | 0) >= 0) continue rflag;
          width = -width;
          flags |= DJ_LADJUST; continue rflag;
        case '-': flags |= DJ_LADJUST; continue rflag;
        case '+': sign = '+'; continue rflag;
        case '.': {
          let n = 0;
          if (fmt[++i] === '*') n = Number(arg.next('int')) | 0;
          else { while (at() >= '0' && at() <= '9') n = 10 * n + djToDigit(fmt[i++]); --i; }
          prec = n < 0 ? -1 : n;
          continue rflag;
        }
        case '0': flags |= DJ_ZEROPAD; continue rflag;
        case '1': case '2': case '3': case '4': case '5': case '6': case '7': case '8': case '9': {
          let n = 0;
          do n = 10 * n + djToDigit(fmt[i]); while (fmt[++i] >= '0' && fmt[i] <= '9');
          if (fmt[i] === '$') throw new Error('format.js: DJGPP numbered arguments are not modelled');
          width = n; --i;
          continue rflag;
        }
        case 'L': flags |= DJ_LONGDBL; continue rflag;
        case 'h': if (flags & DJ_SHORTINT) { flags |= DJ_CHARINT; flags &= ~DJ_SHORTINT; } else flags |= DJ_SHORTINT; continue rflag;
        case 'l': flags |= flags & DJ_LONGINT ? DJ_LONGDBL : DJ_LONGINT; continue rflag;
        case 'j': flags |= DJ_LONGDBL; continue rflag;
        case 'z': flags |= DJ_LONGINT; continue rflag;
        case 't': continue rflag;
        default: conv = c; break rflag;
      }
    }
    // ARG(basetype): long long, long, (short), or int -- hh reads an int and keeps it whole
    const argInt = (signed) => {
      if (flags & DJ_LONGDBL) return BigInt.asUintN(64, BigInt(arg.next('llong')));
      const v = Number(arg.next(flags & DJ_LONGINT ? 'long' : 'int'));
      const w = flags & DJ_SHORTINT && !(flags & DJ_LONGINT) ? (signed ? (v << 16) >> 16 : v & 0xffff) : signed ? v | 0 : v >>> 0;
      return BigInt.asUintN(64, BigInt(w));
    };
    let kind = 'number', upper = false;
    switch (conv) {
      case 'c': text = String.fromCharCode(Number(arg.next('int')) & 0xff); size = 1; sign = ''; kind = 'forw'; break;
      case 'D': flags |= DJ_LONGINT; // fallthrough
      case 'd': case 'i':
        value = argInt(true);
        if (BigInt.asIntN(64, value) < 0n) { value = BigInt.asUintN(64, -value); sign = '-'; }
        base = 10; flags |= DJ_FINITE; kind = 'signed'; break;
      case 'A': case 'E': case 'F': case 'G': flags |= DJ_UPPER; // fallthrough
      case 'a': case 'e': case 'f': case 'g': {
        flags |= DJ_FLOAT;
        if (conv === 'A' || conv === 'a') { flags |= DJ_HEXPREFIX; flags &= ~DJ_LONGINT; }
        if (flags & DJ_LONGDBL) throw new Error('format.js: DJGPP long double arguments are not modelled');
        let v = Number(arg.next('double'));
        f64.setFloat64(0, v);
        const signBit = f64.getUint8(0) >= 0x80;
        if (Number.isFinite(v)) flags |= DJ_FINITE;
        else if (flags & DJ_ZEROPAD) flags &= ~DJ_ZEROPAD;
        if (prec > DJ_MAXFRACT) {
          if (conv !== 'g' && (conv !== 'G' || flags & DJ_ALT)) fpprec = prec - DJ_MAXFRACT;
          prec = DJ_MAXFRACT;
        } else if (prec === -1) prec = flags & DJ_LONGINT ? 6 : flags & DJ_HEXPREFIX ? -1 : 6;
        const soft = { sign: '' };
        let neg;
        if (v < 0 || (Number.isNaN(v) && signBit)) { soft.sign = '-'; v = -v; neg = true; }
        else { neg = signBit; if (signBit && v === 0) soft.sign = '-'; }
        text = djgppCvtl(Math.abs(v), prec === -1 ? -1 : prec + fpprec, flags, soft, conv);
        size = text.length; fpprec = 0;
        if (soft.sign || (sign === '+' && neg)) sign = '-';
        base = flags & DJ_HEXPREFIX ? 16 : 10;
        kind = 'forw'; break;
      }
      case 'n': {
        const p = arg.next('ptr');
        arg.store(p, flags & DJ_LONGDBL ? 'llong' : flags & DJ_LONGINT ? 'long' : flags & DJ_SHORTINT ? 'short' : flags & DJ_CHARINT ? 'char' : 'int', cnt);
        kind = 'none'; break;
      }
      case 'O': flags |= DJ_LONGINT; // fallthrough
      case 'o': value = argInt(false); base = 8; flags |= DJ_FINITE; kind = 'nosign'; break;
      case 'p': value = BigInt(Number(arg.next('ptr')) >>> 0); base = 16; kind = 'nosign'; break;
      case 's': {
        const p = Number(arg.next('ptr'));
        text = p === 0 ? '(null)' : arg.str(p, prec >= 0 ? prec : undefined);
        if (prec >= 0 && text.length > prec) text = text.slice(0, prec);
        size = text.length; sign = ''; kind = 'forw'; break;
      }
      case 'U': flags |= DJ_LONGINT; // fallthrough
      case 'u': value = argInt(false); base = 10; flags |= DJ_FINITE; kind = 'nosign'; break;
      case 'X': flags |= DJ_UPPER; // fallthrough
      case 'x':
        value = argInt(false); base = 16; flags |= DJ_FINITE;
        if (flags & DJ_ALT && value !== 0n) flags |= DJ_HEXPREFIX;
        kind = 'nosign'; break;
      case '\0': return out;
      default: out += conv; cnt++; kind = 'none';
    }
    if (kind === 'none') continue;
    if (kind === 'nosign' || kind === 'signed') {
      if (kind === 'nosign') sign = '';
      if ((dprec = prec) >= 0) flags &= ~DJ_ZEROPAD;
      text = '';
      if (value !== 0n || prec !== 0) {
        // CONVERT: unsigned long unless long long
        const v = flags & DJ_LONGDBL ? value : value & 0xffffffffn;
        text = v.toString(base);
        if (flags & DJ_UPPER) text = text.toUpperCase();
        if (flags & DJ_ALT && base === 8 && text[0] !== '0') text = '0' + text;
      }
      size = text.length;
    }
    upper = conv;
    const fieldsz = size + fpprec;
    let realsz = dprec > fieldsz ? dprec : fieldsz;
    if (sign) realsz++;
    const hexPrefix = flags & DJ_HEXPREFIX && flags & DJ_FINITE;
    if (hexPrefix) realsz += 2;
    if ((flags & (DJ_LADJUST | DJ_ZEROPAD)) === 0 && width) out += ' '.repeat(Math.max(0, width - realsz));
    if (sign) out += sign;
    if (hexPrefix) out += '0' + (upper === 'A' ? 'X' : upper === 'a' ? 'x' : upper);
    if ((flags & (DJ_LADJUST | DJ_ZEROPAD)) === DJ_ZEROPAD) out += '0'.repeat(Math.max(0, width - realsz));
    out += '0'.repeat(Math.max(0, dprec - fieldsz));
    out += text;
    out += '0'.repeat(Math.max(0, fpprec));
    if (flags & DJ_LADJUST) out += ' '.repeat(Math.max(0, width - realsz));
    cnt += width > realsz ? width : realsz;
  }
}

/** doprnt_cvtl for a double's magnitude: the text it leaves between doprnt's sign and padding. */
function djgppCvtl(v, prec, flags, soft, fmtch) {
  const upper = flags & DJ_UPPER ? 1 : 0;
  if (Number.isNaN(v)) return ['nan', 'NAN'][upper];
  if (v === Infinity) return ['inf', 'INF'][upper];
  let number = xOfDouble(v);
  if (fmtch === 'a' || fmtch === 'A') return djgppHex(number, prec, flags, fmtch);

  const b = new Array(DJ_BUF).fill('\0'), endp = DJ_BUF;
  let dotrim = false, expcnt = 0, gformat = false, doextradps = false, doingzero = false;
  let integer = number, fract = xZero, tmp;
  let startp = 1, t = startp, p = endp - 1;
  if (!xIsZero(integer)) {
    let lp = 12, pt = 4096;
    const oint = integer;
    let dd = X_ONE;
    if (xLt(DJ_INVPREC, integer)) {
      integer = xMul(integer, DJ_PREC);
      while (lp >= 0) {
        if (xLe(DJ_POWTEN[lp], integer)) { expcnt += pt; integer = xMul(integer, DJ_POWTENNEG[lp]); dd = xMul(dd, DJ_POWTEN[lp]); }
        pt >>= 1; lp--;
      }
      integer = xDiv(oint, dd);
    }
    for (let k = 0; k < expcnt; k++) b[p--] = '0';
  }
  number = integer;
  [integer, fract] = xModf(number);
  if (xIsZero(integer)) { if (xIsZero(fract)) doingzero = true; else doextradps = true; }
  for (; !xIsZero(integer) && p >= startp; ++expcnt) {
    let q;
    [tmp, q] = xModf(xDiv(integer, xTen));
    b[p--] = xIsZero(q) ? '0' : djToChar(xIntDiff(integer, xMul(tmp, xTen)));
    integer = tmp;
  }
  const exp = { v: expcnt };
  const round = (f, ev, ch) => { startp = djgppRoundl(b, f, ev, startp, t - 1, ch, soft); };
  const fractDigit = () => { [tmp, fract] = (() => { const [ip, fp] = xModf(xMul(fract, xTen)); return [ip, fp]; })(); return djToChar(xInt(tmp)); };
  let c = fmtch;
  const eformat = () => {
    if (exp.v) {
      b[t++] = b[++p];
      if (prec || flags & DJ_ALT) b[t++] = '.';
      for (; prec && ++p < endp; --prec) b[t++] = b[p];
      if (!prec && ++p < endp) { fract = xZero; round(xZero, exp, b[p]); }
      --exp.v;
    } else if (!xIsZero(fract)) {
      let lp = 12, pt = 4096;
      const ofract = fract;
      let dd = X_ONE;
      exp.v = -1;
      if (xLt(fract, DJ_PREC)) {
        fract = xMul(fract, DJ_INVPREC);
        while (lp >= 0) {
          if (xLe(fract, DJ_POWTENNEG[lp])) { exp.v -= pt; fract = xMul(fract, DJ_POWTEN[lp]); dd = xMul(dd, DJ_POWTEN[lp]); }
          pt >>= 1; lp--;
        }
        fract = xMul(ofract, dd);
      }
      for (;; --exp.v) { const ch = fractDigit(); if (!xIsZero(tmp)) { b[t++] = ch; break; } }
      if (prec || flags & DJ_ALT) b[t++] = '.';
    } else {
      b[t++] = '0';
      if (prec || flags & DJ_ALT) b[t++] = '.';
    }
    if (!xIsZero(fract)) {
      if (prec) do b[t++] = fractDigit(); while (--prec && !xIsZero(fract));
      if (!xIsZero(fract)) round(fract, exp, '\0');
    }
    for (; prec-- > 0;) b[t++] = '0';
    if (gformat && !(flags & DJ_ALT)) {
      while (t > startp && b[--t] === '0');
      if (b[t] === '.') --t;
      ++t;
    }
    // doprnt_exponentl
    let e = exp.v, s = c;
    if (e < 0) { e = -e; s += '-'; } else s += '+';
    s += e > 9 ? String(e) : '0' + e;
    for (const ch of s) b[t++] = ch;
  };
  switch (c) {
    case 'f': case 'F':
      if (expcnt) for (; ++p < endp;) b[t++] = b[p];
      else b[t++] = '0';
      if (prec || flags & DJ_ALT) b[t++] = '.';
      if (!xIsZero(fract)) {
        if (prec) do b[t++] = fractDigit(); while (--prec && !xIsZero(fract));
        if (!xIsZero(fract)) round(fract, null, '\0');
      }
      for (; prec-- > 0;) b[t++] = '0';
      break;
    case 'e': case 'E':
      eformat(); break;
    case 'g': case 'G': {
      if (prec) { if (doingzero) --prec; } else if (!doingzero) ++prec;
      if (expcnt > prec || (!expcnt && !xIsZero(fract) && xLt(fract, DJ_TEN_THOUSANDTH))) {
        --prec; c = String.fromCharCode(c.charCodeAt(0) - 2); gformat = true;
        eformat(); break;
      }
      if (expcnt) for (; ++p < endp; --prec) b[t++] = b[p];
      else b[t++] = '0';
      if (prec || flags & DJ_ALT) { dotrim = true; b[t++] = '.'; } else dotrim = false;
      while (prec && !xIsZero(fract)) {
        const ch = fractDigit();
        b[t++] = ch;
        if (doextradps !== true || xInt(tmp) !== 0) { doextradps = false; prec--; }
      }
      if (!xIsZero(fract)) round(fract, null, '\0');
      if (flags & DJ_ALT) for (; prec-- > 0;) b[t++] = '0';
      else if (dotrim) {
        while (t > startp && b[--t] === '0');
        if (b[t] !== '.') ++t;
      }
    }
  }
  return b.slice(startp, t).join('');
}
const DJ_HALF = xOfDouble(0.5), DJ_TEN_THOUSANDTH = xOfDouble(0.0001);

/** doprnt_roundl: returns the new start; `exp` is { v } for e (null for f), soft.sign the softsign. */
function djgppRoundl(b, fract, exp, start, end, ch, soft) {
  let tmp;
  let skip = false;
  if (!xIsZero(fract)) {
    if (xEq(fract, DJ_HALF)) {
      let e = end;
      if (b[e] === '.') e--;
      if ('02468'.includes(b[e]) && b[e] !== '') { tmp = 3; skip = true; }
    }
    if (!skip) tmp = xInt(xModf(xMul(fract, xTen))[0]);
  } else tmp = djToDigit(ch);
  if (tmp > 4) {
    for (;; --end) {
      if (b[end] === '.') --end;
      const nc = b[end].charCodeAt(0) + 1;
      if (nc <= 57) { b[end] = String.fromCharCode(nc); break; }
      b[end] = '0';
      if (end === start) {
        if (exp) { b[end] = '1'; ++exp.v; }
        else { b[--end] = '1'; --start; }
        break;
      }
    }
  } else if (soft.sign === '-') {
    for (;; --end) {
      if (b[end] === '.') --end;
      if (b[end] !== '0') break;
      if (end === start) soft.sign = '';
    }
  }
  return start;
}

/** doprnt_cvtl's %a: the 64-bit mantissa in nibbles, its first one before the point. */
function djgppHex(x, prec, flags, fmtch) {
  const biased = xExp(x);
  let mantissa = x.m, leftShifts = 0;
  const given = prec !== -1;
  if (mantissa) leftShifts = 3;           // a double is never an 80-bit denormal
  if (given && prec < 15) {
    let n = 15 - prec - 1;
    mantissa >>= BigInt(n * 4);
    if ((mantissa & 0xfn) > 8n || ((mantissa & 0xfn) === 8n && ((mantissa & 0xf0n) >> 4n) % 2n)) mantissa += 0x10n;
    mantissa >>= 4n;
    n = 15 - n;
    if ((mantissa >> BigInt(n * 4)) & 1n) { mantissa >>= 4n; leftShifts -= 4; }
  }
  let digits = mantissa.toString(16);
  if (fmtch === 'A') digits = digits.toUpperCase();
  let s = digits[0] + '.', frac = digits.slice(1);
  if (!given) frac = frac.replace(/0+$/, '');
  else while (frac.length < prec) frac += '0';
  s += frac;
  if (s.endsWith('.') && !(flags & DJ_ALT)) s = s.slice(0, -1);
  let exponent = biased === 0 ? 0 : biased - 0x3fff;
  exponent -= leftShifts;
  return s + (flags & DJ_UPPER ? 'P' : 'p') + (exponent < 0 ? '-' : '+') + Math.abs(exponent);
}

// The x87 extended arithmetic of Watcom's ldcvt.c, for scan.js's Watcom strtod.
export { xRound, xScale10, xMul, xDiv, xOf, xExp, borlandPow10 };
