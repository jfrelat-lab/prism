// scan-cases.mjs — the inputs tools/gate-libc-scan.mjs asks C libraries to read, and the C program that asks.
//
// strtod and strtof on the same strings (strtof must round once, from the decimal, not through a double),
// and strtol, strtoul, strtoll, strtoull on strings with bases. The strings are byte strings, one char a byte.

const bits = (d) => { const v = new DataView(new ArrayBuffer(8)); v.setFloat64(0, d); return v.getBigUint64(0); };
const fromBits = (b) => { const v = new DataView(new ArrayBuffer(8)); v.setBigUint64(0, b); return v.getFloat64(0); };

/** The exact decimal expansion of a finite double (every double is a finite binary, so a finite decimal). */
function exactDecimal(d) {
  const b = bits(Math.abs(d)), e = Number((b >> 52n) & 0x7ffn), f = b & ((1n << 52n) - 1n);
  const m = e ? f | (1n << 52n) : f, p = (e || 1) - 1075;
  if (p >= 0) return (m << BigInt(p)).toString();
  const digits = (m * 5n ** BigInt(-p)).toString().padStart(-p + 1, '0');
  return `${digits.slice(0, p)}.${digits.slice(p)}`.replace(/0+$/, '').replace(/\.$/, '');
}
/** The decimal exactly halfway between two neighbouring doubles d and its successor. */
function halfway(d) {
  const a = exactDecimal(d), b = exactDecimal(fromBits(bits(d) + 1n));
  const scale = (s) => { const [i, f = ''] = s.split('.'); return [BigInt(i + f), f.length]; };
  let [x, fx] = scale(a), [y, fy] = scale(b);
  const n = Math.max(fx, fy) + 1;
  x *= 10n ** BigInt(n - fx); y *= 10n ** BigInt(n - fy);
  const s = ((x + y) / 2n).toString().padStart(n + 1, '0');
  return `${s.slice(0, -n)}.${s.slice(-n)}`.replace(/0+$/, '');
}

export function strtodCases() {
  const hand = [
    '0', '-0', '+0', '1', '-1', '  42', '\t\n\v\f\r 7', '1.5', '.5', '5.', '.', '-.', '+', '', ' ', 'x', '1e', '1e+', '1e-', '1e5', '1E5',
    '1e+05', '1e-5', '-1.25e-3x', '12abc', '1.2.3', '1e2e3', '00012', '0.000', '1_000', '1,5', '+-1', '-+1', '1 2',
    'inf', 'INF', 'Inf', '-inf', '+inf', 'infinity', 'INFINITY', 'infinit', 'infinityx', 'in', 'i', '-infinity',
    'nan', 'NAN', 'NaN', '-nan', '+nan', 'nanx', 'nan(', 'nan()', 'nan(abc)', 'nan(123)', 'nan(0x7)', 'nan(_a1)', 'nan(a b)', 'na',
    'nan(snan)', 'NAN(SNAN)', '-nan(snan)', 'nan(ind)', '-nan(IND)', 'nan(snan', 'nan(indx)', 'nan(sna)',
    'nan(1.5)', 'nan(0X10)', '-nan(-123)', 'nan(99999999999999999999999)', 'nan(0xffffffffffffffffffffffffffffffffff)', 'nan(12',
    'nan(0x1f)', 'nan(017)', 'nan(08)', 'nan(+)', 'nan(())', 'nan(0x)',
    '0x', '0X', '0x1', '0x1p0', '0x1P0', '0x1p', '0x1p+', '0x.8', '0x.', '0x.p1', '0xg', '-0x1.8p1', '0x1.fffffffffffffp1023',
    '0x1.fffffffffffff8p1023', '0x1p1024', '0x1p-1022', '0x1p-1074', '0x1p-1075', '0x1.8p-1075', '0x1p-1076', '0x0.0000000000001p-1022',
    '0x1.0000000000000800000000000000p0', '0x1.0000000000000800000000000001p0', '0x1.0000000000001800p0', '0x123456789abcdef0123p0',
    '0xAbCdEf', '0x1.ffffffp127', '0x1.fffffep127', '0x1.fffffefp127', '0x1p-149', '0x1p-150', '0x1.8p-150', '0x1p128',
    '1e308', '1.7976931348623157e308', '1.7976931348623158e308', '1.7976931348623159e308', '1e309', '-1e400', '1e-400', '-1e-400',
    '2.2250738585072014e-308', '2.2250738585072011e-308', '4.9e-324', '5e-324', '2.4703282292062327e-324', '2.4703282292062328e-324',
    '2.47032822920623272e-324', '1e-320', '3.4028234663852886e38', '3.4028235e38', '3.40282357e38', '3.4028236e38', '1.17549435e-38',
    '1.4e-45', '7e-46', '7.1e-46', '0.1', '0.2', '0.3', '3.14159265358979323846', '123456789012345678901234567890',
    '9007199254740993', '9007199254740993.0000000001', '1e23', '8.589973e9', '0.' + '0'.repeat(400) + '1', '1' + '0'.repeat(320),
    '0.' + '9'.repeat(30), '1.' + '0'.repeat(50) + '1', '00000000000000000000000000000000000001e-37', '1e-2147483649', '1e2147483648',
    '1e00000000000000000000000000000000000000000000001', '-0e5', '-0x0p0', '1e+-1',
    // Visual C++ 7.1: 'd' as an exponent, a half cut rather than taken to even, its 24th digit raised when it is 5 or more,
    // a product that underflows on the way giving 0 without ERANGE, and exponents past its 5200
    '1d5', '1D-2', '-1d', '9007199254740995', '755e19', '9126082166954167', '1733259107980126871925229590e172',
    '12862035678084492279687345e-287', '1133367955888714767400960e-1', '1e-310', '1e-4000', '1e-5000', '1e5200', '1e5201', '-1e5201',
    // glibc before 2.7: a tie whose zeros the exponent moves into the fraction, an underflow the exponent limit lets through
    '90071992547409930e-1', '167772170e-1', '-1e-330', '-1e-50',
  ];
  // Halfway points and their neighbours, where a library rounding through too few digits shows
  const near = [1, 0.1, 1 / 3, 2 / 3, 1e22, 1e23, 5e-324, 2.2250738585072014e-308, 1.7976931348623157e308, 123.456, 8.5, 3e-310, 1e-100,
    Math.PI, Math.E, 0.30000000000000004, 9007199254740992, 4503599627370497, 1e15 + 0.5];
  const gen = [];
  for (const d of near) {
    const h = halfway(d);
    gen.push(h, h + '1', h.replace(/(\d)$/, (c) => String(+c - 1)) + '9', exactDecimal(d));
  }
  return [...hand, ...gen];
}

export function strtolCases() {
  const strs = ['0', '-0', '1', '-1', '  +17', '\t-17', '007', '08', '0x1f', '0X1F', '0x', '0xg', '-0x10', '0b101', 'z', 'Z', '1z',
    '2147483647', '2147483648', '-2147483648', '-2147483649', '4294967295', '4294967296', '-4294967295', '-4294967296',
    '9223372036854775807', '9223372036854775808', '-9223372036854775808', '-9223372036854775809', '18446744073709551615',
    '18446744073709551616', '-18446744073709551615', '-18446744073709551616', '99999999999999999999999999', '-', '+', '', ' ', '- 1',
    '0777', '0778', '1e5', '12abc', 'ffffffff', 'FFFFFFFF', '7fffffff', '80000000', '-80000000', 'zzzzzzz', '1y2'];
  const out = [];
  for (const s of strs) for (const b of [0, 10, 16, 8, 2, 36, 1, 37]) out.push([s, b]);
  return out;
}

/** A C string literal for a byte string: octal escapes for everything outside printable ASCII. */
export const cbytes = (s) => '"' + [...s].map((c) => {
  const n = c.charCodeAt(0);
  return c === '"' || c === '\\' || c === '?' || n < 32 || n > 126 ? `\\${n.toString(8).padStart(3, '0')}` : c;
}).join('') + '"';

/*
 * The program: one line per answer, `kind|i|value|end|err` (end -1: *endptr untouched; err 1 ERANGE, 2 EINVAL, 3
 * another errno, 0 none: each library numbers them its own way). Options for
 * the libraries that lack a part: `float` false without strtof; `ll` 'll', 'i64' (Visual C++'s _strtoi64 and
 * _strtoui64, or the UCRT's strtoll through __int64 and %I64x) or null; `noLL` a 16-bit library with no 64-bit type (a double's bits as two unsigned longs);
 * `ucrt` the file name of a ucrtbase.dll whose functions (and errno) to call instead of the program's own.
 */
export function scanProgram({ sep = '|', float = true, ll = 'll', noLL = false, ucrt = null } = {}) {
  const D = strtodCases(), L = strtolCases();
  const dbits = noLL
    ? `union { double d; unsigned long w[2]; } x; e = (char *)ds[i] - 1; errno = 0; x.d = strtod(ds[i], &e);
    printf("d${sep}%d${sep}%08lx%08lx${sep}%d${sep}%d\\n", i, x.w[1], x.w[0], (int)(e - ds[i]), errno == ERANGE);`
    : `union { double d; ${ll === 'i64' ? 'unsigned __int64' : 'unsigned long long'} u; } x; e = (char *)ds[i] - 1; errno = 0; x.d = strtod(ds[i], &e);
    printf("d${sep}%d${sep}%016${ll === 'i64' ? 'I64x' : 'llx'}${sep}%d${sep}%d\\n", i, x.u, (int)(e - ds[i]), errno == ERANGE);`;
  const fbits = float ? `{ union { float f; unsigned int u; } y; e = (char *)ds[i] - 1; errno = 0; y.f = strtof(ds[i], &e);
    printf("f${sep}%d${sep}%08lx${sep}%d${sep}%d\\n", i, (unsigned long)y.u, (int)(e - ds[i]), errno == ERANGE); }` : '';
  const LL = ll === 'i64' ? ['__int64', 'unsigned __int64', ucrt ? 'strtoll' : '_strtoi64', ucrt ? 'strtoull' : '_strtoui64', 'I64x']
    : ['long long', 'unsigned long long', 'strtoll', 'strtoull', 'llx'];
  const lls = ll ? `e = (char *)s - 1; errno = 0; { ${LL[0]} v = ${LL[2]}(s, &e, b); printf("ll${sep}%d${sep}%016${LL[4]}${sep}%d${sep}%d\\n", i, (${LL[1]})v, (int)(e - s), ERR); }
    e = (char *)s - 1; errno = 0; { ${LL[1]} v = ${LL[3]}(s, &e, b); printf("ull${sep}%d${sep}%016${LL[4]}${sep}%d${sep}%d\\n", i, v, (int)(e - s), ERR); }` : '';
  const pre = ucrt ? `#include <windows.h>
static double (__cdecl *u_strtod)(const char *, char **); static float (__cdecl *u_strtof)(const char *, char **);
static long (__cdecl *u_strtol)(const char *, char **, int); static unsigned long (__cdecl *u_strtoul)(const char *, char **, int);
static __int64 (__cdecl *u_strtoll)(const char *, char **, int); static unsigned __int64 (__cdecl *u_strtoull)(const char *, char **, int);
static int *(__cdecl *u_errno)(void);
static void __cdecl quiet(const void *e, const void *f, const void *g, unsigned l, unsigned p) { }
static FARPROC need(HMODULE m, const char *n) { FARPROC p = GetProcAddress(m, n); if (!p) { printf("%s lacks %s\\n", "${ucrt}", n); exit(2); } return p; }
static void ucrt(void) {
  HMODULE m = LoadLibraryA("${ucrt}");
  if (!m) { printf("no ${ucrt}\\n"); exit(2); }
  u_strtod = (void *)need(m, "strtod"); u_strtof = (void *)need(m, "strtof"); u_strtol = (void *)need(m, "strtol");
  u_strtoul = (void *)need(m, "strtoul"); u_strtoll = (void *)need(m, "strtoll"); u_strtoull = (void *)need(m, "strtoull");
  u_errno = (void *)need(m, "_errno");
  /* a bad base calls the invalid-parameter handler, whose default ends the program: one that returns lets strtol answer */
  ((void *(__cdecl *)(void *))need(m, "_set_invalid_parameter_handler"))((void *)quiet);
}
#undef errno
#define errno (*u_errno())
#define strtod u_strtod
#define strtof u_strtof
#define strtol u_strtol
#define strtoul u_strtoul
#define strtoll u_strtoll
#define strtoull u_strtoull
` : '';
  return `#define _GNU_SOURCE 1
#include <stdio.h>
#include <stdlib.h>
#include <errno.h>
${pre}#define ERR (errno == ERANGE ? 1 : errno == EINVAL ? 2 : errno ? 3 : 0)
static const char *ds[] = { ${D.map(cbytes).join(',\n  ')} };
static const struct { const char *s; int b; } ls[] = { ${L.map(([s, b]) => `{ ${cbytes(s)}, ${b} }`).join(',\n  ')} };
int main(void) {
  int i;
${ucrt ? '  ucrt();\n  setvbuf(stdout, 0, _IONBF, 0);\n' : ''}  for (i = 0; i < (int)(sizeof ds / sizeof *ds); i++) {
    char *e;
    { ${dbits} }
    ${fbits}
  }
  for (i = 0; i < (int)(sizeof ls / sizeof *ls); i++) {
    char *e; const char *s = ls[i].s; int b = ls[i].b;
    e = (char *)s - 1; errno = 0; { long v = strtol(s, &e, b); printf("l${sep}%d${sep}%08lx${sep}%d${sep}%d\\n", i, (unsigned long)v, (int)(e - s), ERR); }
    e = (char *)s - 1; errno = 0; { unsigned long v = strtoul(s, &e, b); printf("ul${sep}%d${sep}%08lx${sep}%d${sep}%d\\n", i, v, (int)(e - s), ERR); }
    ${lls}
  }
  return 0;
}
`;
}
