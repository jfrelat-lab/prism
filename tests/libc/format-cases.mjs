// format-cases.mjs — the printf cases tools/gate-libc-format.mjs holds src/libc/format.js to, and the C table
// that runs the same cases through a real libc's sprintf (glibc, Microsoft's static CRT, Apple's).
//
// A case is { f: format, k: kind, v (BigInt), w, p, only? }. The kind says what arguments follow the format:
//   int  (int)v            uint (unsigned)v        long (long)(int)v      i64 (64-bit)v     dbl  the double of bits v
//   ptr  (void *)v         str  STRS[v] (a null pointer for -1)          chr  (int)v
//   n    &n                in   (int)v, &n         wi   w, (int)v          pd   p, the double v   wpd  w, p, the double v
// `only`: the libcs a case is asked of (C99's hh, ll, z, j, t, %a and %F are not Visual C++ 2003's; I64 is only
// Microsoft's). Microsoft's Universal CRT knows both, and is asked every case.

const bitsOf = (d) => { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, d); return b.getBigUint64(0); };
export const STRS = ['hello', '', 'a much longer string'];
const NEG_NAN = 0xfff8000000000000n;
const C99 = ['glibc', 'apple'];

export function cases() {
  const out = [];
  const add = (f, k, v = 0n, extra = {}) => out.push({ f, k, v: BigInt.asUintN(64, BigInt(v)), w: 0, p: 0, ...extra });

  // Integers: every flag, width and precision with no length modifier; fewer with h, hh and l.
  const ints = [0, 1, -1, 42, -42, 2147483647, -2147483648, 255, 4104, 65535, 123456];
  const flagSets = ['', '-', '+', ' ', '#', '0'];
  for (const v of ints) for (const c of 'diuxXo') {
    for (const fl of flagSets) for (const w of ['', '8']) for (const p of ['', '.0', '.5']) add(`%${fl}${w}${p}${c}`, c === 'u' || c === 'x' || c === 'X' || c === 'o' ? 'uint' : 'int', v);
    for (const [m, only] of [['h'], ['hh', C99], ['l']]) for (const rest of ['', '08', '.0', '#'])
      add(`%${rest}${m}${c}`, m === 'l' ? 'long' : 'int', v, only ? { only } : {});
  }
  // 64-bit integers: ll for C99's libcs, I64 for Microsoft's.
  for (const v of [0n, -1n, (1n << 63n) - 1n, -(1n << 63n), 1n << 32n, 0xdeadbeefcafen])
    for (const c of 'duxo') for (const fl of ['', '#', '+020'])
      for (const [m, only] of [['ll', C99], ['I64', ['msvcrt']]]) add(`%${fl}${m}${c}`, 'i64', v, { only });

  // Doubles: the values where libcs part ways (ties, subnormals, the largest, the non-finite).
  const dbl = [0, -0, 1, -1, 0.5, 1.5, 2.5, 0.1, 1 / 3, 2 / 3, 100, 1e21, 123456789.125, 9.5, 0.00001234, 1e-5, 5e-324,
    2.2250738585072014e-308, 1.7976931348623157e308, 1e100, 0.05, 0.15, 999999.5, Infinity, -Infinity, NaN,
    // %g's carries (99.5 at precision 2, 9.9999995e-5 across -4), and %a's rounding (0x1.18, 0x1.f8, 0x1.fffff)
    99.5, 9.9999995e-5, 0.00009999995, 1.09375, 1.96875, 1.99999904632568359375, 0.3, 1234.5].map(bitsOf);
  dbl.push(NEG_NAN);
  for (const v of dbl) for (const [c, only] of [['f'], ['e'], ['g'], ['E'], ['G'], ['F', C99], ['a', C99], ['A', C99]]) {
    for (const p of ['', '.3']) for (const fl of ['', '#', '+', ' ', '012', '-12', '+#015', ' 8']) add(`%${fl}${p}${c}`, 'dbl', v, only ? { only } : {});
    for (const p of ['.0', '.1', '.17', '.25', '.60']) add(`%${p}${c}`, 'dbl', v, only ? { only } : {});
  }
  for (const c of 'feg') add(`%l${c}`, 'dbl', bitsOf(0.1));
  // Exact ties at the 17th significant digit (18 digits ending in 5), its digit odd and even, and next to them.
  for (const [n, q] of [[372138850302007, 0.875], [123456789012345, 0.125], [123456789012346, 0.125], [987654321098765, 0.375],
    [987654321098764, 0.625], [100000000000000, 0.125], [100000000000001, 0.875], [555555555555555, 0.625], [222222222222222, 0.375],
    [999999999999999, 0.875], [1234567890123456, 0.5], [1234567890123457, 0.5], [4000000000000001, 0.5], [3999999999999998, 0.5]])
    for (const v of [n + q, -(n + q)]) for (const f of ['%.16e', '%.17g', '%.3f', '%.2f']) add(f, 'dbl', bitsOf(v));
  // 400 doubles from every scale (a fixed xorshift, so the table never changes): a conversion's last digit.
  let r = 0x2545f491n;
  const rnd = () => { r ^= r << 13n; r &= 0xffffffffffffffffn; r ^= r >> 7n; r ^= r << 17n; r &= 0xffffffffffffffffn; return r; };
  for (let k = 0; k < 400; k++) {
    let b = rnd() & 0x7fffffffffffffffn;
    if (((b >> 52n) & 0x7ffn) === 0x7ffn) b ^= 1n << 62n;                    // no infinities or NaNs here
    for (const f of ['%.16e', '%.17g', '%.3f', '%g', '%.0e', '%.5g']) add(f, 'dbl', b);
  }

  // Strings, characters, pointers.
  for (const s of [0, 1, 2, -1]) for (const f of ['%s', '%10s', '%-10s', '%.2s', '%10.2s', '%.0s', '[%s]']) add(f, 'str', s);
  for (const f of ['%c', '%5c', '%-5c', '%%c%c']) add(f, 'chr', 65);
  for (const v of [0, 0x1234, 0xdeadbeef]) for (const f of ['%p', '%20p', '%-20p']) add(f, 'ptr', v);
  // %n, %%, and widths and precisions given as arguments.
  add('abc%n', 'n'); add('%5d%n', 'in', 42); add('%%'); add('a%%b');
  for (const w of [8, -8, 0]) add('%*d', 'wi', 42, { w });
  for (const p of [3, 0, -1]) add('%.*f', 'pd', bitsOf(2.5), { p });
  for (const [w, p] of [[12, 2], [-12, 2], [12, -1]]) add('%*.*e', 'wpd', bitsOf(1234.5678), { w, p });
  return out;
}

const KIND = { none: 0, int: 0, uint: 1, long: 2, i64: 3, dbl: 4, ptr: 5, str: 6, chr: 7, n: 8, in: 9, wi: 10, pd: 11, wpd: 12 };
const cstr = (s) => `"${s.replace(/["\\]/g, (c) => `\\${c}`)}"`;

/*
 * Microsoft's Universal CRT (ucrtbase.dll), loaded beside the program and called as its headers' sprintf does:
 * __stdio_common_vsprintf with the "legacy vsprintf termination" option and no locale. %n needs
 * _set_printf_count_output(1); without it the UCRT stops the program. `dll`: the file to load (under Wine another name
 * than ucrtbase.dll, which Wine's own DLLs import).
 */
const UCRT = (dll, options) => `#include <windows.h>
#include <stdarg.h>
#define UCRT_DLL "${dll}"
typedef int (__cdecl *common_t)(unsigned __int64, char *, size_t, const char *, void *, va_list);
static common_t common;
static int usp(char *b, const char *f, ...) { va_list ap; int r; va_start(ap, f); r = common(${options}, b, (size_t)-1, f, 0, ap); va_end(ap); return r; }
static void ucrt(void) {
  HMODULE m = LoadLibraryA(UCRT_DLL);
  int (__cdecl *count)(int);
  if (!m) { printf("no ucrtbase.dll\\n"); exit(2); }
  common = (common_t)GetProcAddress(m, "__stdio_common_vsprintf");
  count = (int (__cdecl *)(int))GetProcAddress(m, "_set_printf_count_output");
  if (!common || !count) { printf("ucrtbase.dll lacks __stdio_common_vsprintf\\n"); exit(2); }
  count(1);
}
#define sprintf usp
`;

/**
 * The C program: each case of `list` through sprintf, one line each: index, the return value, the text, n.
 * `ucrt`: the file name of a ucrtbase.dll whose sprintf to use (UCRT above) rather than the program's own C library's.
 */
/*
 * The table for a 16-bit C library with no 64-bit type (Borland C++ 3.1): a case's bits as two unsigned longs, an
 * int and an unsigned the low 16 of them, a long the low 32. Kinds i64 and ptr cannot be asked; `list` must not hold
 * them. A large-model program keeps each module's string literals in one 64 KB segment, so ask in chunks. `sep`, a
 * C string's text, separates the fields (FreeDOS expands a tab written to COM1).
 */
export function cProgram16(list, { sep = '\\t' } = {}) {
  const bad = list.find((c) => c.k === 'i64' || c.k === 'ptr');
  if (bad) throw new Error(`cProgram16: a ${bad.k} case (${bad.f}) cannot be asked of a 16-bit library`);
  const half = (v, s) => `0x${((v >> s) & 0xffffffffn).toString(16)}UL`;
  return `#include <stdio.h>
#include <stdlib.h>
#include <stddef.h>
typedef struct { const char *f; int k; unsigned long lo, hi; int w, p; } Case;
static const char *strs[] = { ${STRS.map(cstr).join(', ')} };
static const Case cases[] = {
${list.map((c) => `  { ${cstr(c.f)}, ${KIND[c.k] ?? 0}, ${half(c.v, 0n)}, ${half(c.v, 32n)}, ${c.w}, ${c.p} },`).join('\n')}
};
static double dbl_of(const Case *c) { union { unsigned long u[2]; double d; } x; x.u[0] = c->lo; x.u[1] = c->hi; return x.d; }
static char b[2048];
int main(void) {
  int i;
  for (i = 0; i < (int)(sizeof cases / sizeof *cases); i++) {
    const Case *c = &cases[i];
    int n = -1, r = 0, iv = (int)c->lo;
    switch (c->k) {
      case 0: r = sprintf(b, c->f, iv); break;
      case 1: r = sprintf(b, c->f, (unsigned)iv); break;
      case 2: r = sprintf(b, c->f, (long)c->lo); break;
      case 4: r = sprintf(b, c->f, dbl_of(c)); break;
      case 6: r = sprintf(b, c->f, iv < 0 ? (const char *)NULL : strs[iv]); break;
      case 7: r = sprintf(b, c->f, iv); break;
      case 8: r = sprintf(b, c->f, &n); break;
      case 9: r = sprintf(b, c->f, iv, &n); break;
      case 10: r = sprintf(b, c->f, c->w, iv); break;
      case 11: r = sprintf(b, c->f, c->p, dbl_of(c)); break;
      case 12: r = sprintf(b, c->f, c->w, c->p, dbl_of(c)); break;
    }
    printf("%d${sep}%d${sep}%s${sep}%d\\n", i, r, b, n);
  }
  return 0;
}
`;
}

export function cProgram(list, { ucrt = null, ucrtOptions = 1, sep = '\\t' } = {}) {
  return `#include <stdio.h>
#include <stdlib.h>
${ucrt ? UCRT(ucrt, ucrtOptions) : ''}
#include <stddef.h>
#ifdef _MSC_VER
typedef unsigned __int64 U64; typedef __int64 I64;
#define V(x) x##ui64
#else
typedef unsigned long long U64; typedef long long I64;
#define V(x) x##ULL
#endif
typedef struct { const char *f; int k; U64 v; int w, p; } Case;
static const char *strs[] = { ${STRS.map(cstr).join(', ')} };
static const Case cases[] = {
${list.map((c) => `  { ${cstr(c.f)}, ${KIND[c.k] ?? 0}, V(0x${c.v.toString(16)}), ${c.w}, ${c.p} },`).join('\n')}
};
static double dbl_of(U64 b) { union { U64 u; double d; } x; x.u = b; return x.d; }
int main(void) {
  static char b[8192];
  int i;
${ucrt ? '  ucrt();\n' : ''}  for (i = 0; i < (int)(sizeof cases / sizeof *cases); i++) {
    const Case *c = &cases[i];
    int n = -1, r = 0, iv = (int)c->v;
    switch (c->k) {
      case 0: r = sprintf(b, c->f, iv); break;
      case 1: r = sprintf(b, c->f, (unsigned)iv); break;
      case 2: r = sprintf(b, c->f, (long)iv); break;
      case 3: r = sprintf(b, c->f, (I64)c->v); break;
      case 4: r = sprintf(b, c->f, dbl_of(c->v)); break;
      case 5: r = sprintf(b, c->f, (void *)(size_t)c->v); break;
      case 6: r = sprintf(b, c->f, iv < 0 ? (const char *)NULL : strs[iv]); break;
      case 7: r = sprintf(b, c->f, iv); break;
      case 8: r = sprintf(b, c->f, &n); break;
      case 9: r = sprintf(b, c->f, iv, &n); break;
      case 10: r = sprintf(b, c->f, c->w, iv); break;
      case 11: r = sprintf(b, c->f, c->p, dbl_of(c->v)); break;
      case 12: r = sprintf(b, c->f, c->w, c->p, dbl_of(c->v)); break;
    }
    printf("%d${sep}%d${sep}%s${sep}%d\\n", i, r, b, n);
  }
  return 0;
}
`;
}
