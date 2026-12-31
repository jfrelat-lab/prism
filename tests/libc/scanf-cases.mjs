// scanf-cases.mjs — the sscanf table src/libc/scanf.js is held to (tools/gate-libc-scanf.mjs).
//
// Each case is an input string and a format. The program gives every conversion that stores a 24-byte object
// filled with 0xAA first, calls sscanf, and prints the return value and each object's bytes: what was stored, how
// wide, and what was left alone, whatever the library's sizes.

/** [input, format] pairs. */
export function scanfCases() {
  const C = [];
  const each = (fmts, ins) => { for (const f of fmts) for (const s of ins) C.push([s, f]); };
  // integers, every conversion on the same inputs
  each(['%d', '%i', '%u', '%o', '%x', '%X'], ['', ' ', '42', '-42', '+42', ' \t\n42', '4 2', '0x1f', '0X1F', '0x', '0xg', '08', '0',
    '-', '+', '- 1', '+-1', '2147483647', '2147483648', '4294967295', '4294967296', '-2147483649', '99999999999999999999', '1a', 'abc',
    '017', '-0x10', '1e5', 'ff', '0x7fffffff']);
  each(['%2d', '%1d', '%3x', '%2i', '%3i', '%1i', '%2x', '%4o'], ['12345', '-5', '0x1f', '0x10', '+12', '-0x8', '0777']);
  // the length modifiers
  each(['%hhd', '%hd', '%ld', '%lld', '%hhu', '%hu', '%lu', '%llu', '%llx', '%lli', '%jd', '%zd', '%td', '%zu', '%hhx'],
    ['300', '-1', '70000', '-70000', '4294967296', '9223372036854775807', '9223372036854775808', '-9223372036854775809',
      '18446744073709551616', '0xffffffffffffffff', '255', '-129']);
  // floating point
  each(['%f', '%lf', '%e', '%g', '%E', '%a', '%la'], ['1.5', '-.5', '.', '-', '1e5', '1e', '1e+', '1ex', '1.5E-3', 'inf', 'INFINITY',
    'infx', 'infinit', 'nan', 'NAN(123)', 'nan(', 'nan()x', '0x1p3', '0x', '0x.8', '0x1.8p-1', '1.5e-400', '1e400', '3.4028236e38',
    '0.1', '123456789012345678901234567890', '1.00000000000000011102230246251565404236316680908203125', '  +7.25', '.e1', '0e',
    '1.2.3', '5,5', '0x1.fffffffffffffp1023', '4.9e-324', '1e-46', '+.', '00012.500', '-inf', '-x']);
  each(['%3f', '%4lf', '%2lf', '%5le', '%1f'], ['1.2345', '-1e5', '1e-5', 'inf', 'nan', '0x1p4', '-.5']);
  // strings, characters, scansets
  each(['%s', '%5s', '%1s', '%c', '%3c', '%[a-z]', '%[^,]', '%[]abc]', '%[a-]', '%[^]]', '%2[0-9]', '%[-a]', '%[z-a]', '%[^\n]',
    '%[ ]', '%[0-9a-f]'], ['', ' ', 'hello world', '  ab,cd', 'a]b', ']]x', 'z-a', '123abc', '\nline', 'a-b', 'x']);
  // several conversions, literals, white space, %n, %%, suppression
  for (const c of [
    ['1,2', '%d,%d'], ['1 ,2', '%d,%d'], ['1, 2', '%d,%d'], ['1 ,2', '%d ,%d'], ['a5', 'a%d'], ['b5', 'a%d'], ['', 'a%d'], [' a5', 'a%d'],
    [' a5', ' a%d'], ['12abc 3.5', '%d%3s%f'], ['12', '%d%n'], ['12 ', '%d%n'], ['12 ', '%d %n'], ['', '%n'], ['   ', ' %n'], ['x', '%n%c'],
    ['%5', '%%%d'], ['5', '%%%d'], [' %5', '%%%d'], ['1 2', '%*d%d'], ['1 2 3', '%d%*d%d'], ['abc', '%*s%n'], ['', '%*d'], ['7', '%*d'],
    ['1', '%d%d'], ['1 x', '%d%d'], ['', '%c'], ['', 'x'], ['', ' '], ['', '%[a]'], ['b', '%[a]'], ['', '%s'], [' ', '%s'], ['ab', '%c%c%c'],
    ['abc', '%2s%2c'], ['10:20:30', '%d:%d:%d'], ['10:20', '%d:%d:%d'], ['0x10', '%p'], ['10', '%p'], ['(nil)', '%p'], ['1 2', '%d\n%d'],
    ['12\n34', '%d%d'], ['v=3;', 'v=%d;'], ['v = 3', 'v=%d'], ['3.5x', '%f%c'], ['-x', '%d%c'], ['0xg', '%x%c'], ['0xg', '%i%c'],
    ['1e+x', '%f%c'], ['infx', '%f%c'], ['nan(x', '%f%c'], ['1ex', '%lf%c'], ['.x', '%f%c'], ['--1', '%d%c'], ['08', '%i%c'],
    ['123', '%2d%d'], ['-123', '%2d%d'], ['0x1f', '%2x%x'], ['abc', '%1c%1c%1c'], ['a b', '%c%c%c'], ['a b', '%c %c'],
    ['  x', '%c'], ['  x', ' %c'], ['1.5e3', '%d%f'], ['1.5e3', '%d%c'], ['12345678901', '%5d%d'], ['  42  ', ' %d '], ['42z', '%dz'],
    // subnormals whose first rounding carries: Visual C++ 7.1's _ld12cvt then shifts the unrounded mantissa
    ['1.401298464324817e-45', '%f'], ['7.1e-46', '%f'], ['4.9406564584124654e-324', '%lf'], ['2.4703282292062328e-324', '%lf'],
    // exact halves of a float and a negative underflow: Watcom's __FDFS rounds halves away and drops the sign,
    // Visual C++ 7.1 cuts halves (16777219 is the one taken up to even), glibc 2.7 negates its unsigned zero
    ['16777217', '%f'], ['16777219', '%f'], ['-1e-46', '%f'],
  ]) C.push(c);
  return C;
}

/** The conversions of `fmt` that store, in order: { conv, len, width, set } (suppressed ones and %% left out). */
export function conversions(fmt) {
  const out = [];
  for (let i = 0; i < fmt.length; i++) {
    if (fmt[i] !== '%') continue;
    i++;
    if (fmt[i] === '%') continue;
    const star = fmt[i] === '*'; if (star) i++;
    let w = ''; while (/[0-9]/.test(fmt[i])) w += fmt[i++];
    let len = ''; while ('hlLjztq'.includes(fmt[i])) len += fmt[i++];
    const conv = fmt[i];
    if (conv === '[') { i++; if (fmt[i] === '^') i++; if (fmt[i] === ']') i++; while (i < fmt.length && fmt[i] !== ']') i++; }
    if (!star) out.push({ conv, len, width: w ? +w : null });
  }
  return out;
}

/** What a case needs of a library: 'c99' (hh j z t ll %a), 'p'. */
export const needs = ([, fmt]) => ({
  c99: conversions(fmt).some((c) => /hh|j|z|t|ll/.test(c.len) || c.conv === 'a'),
});

import { cbytes } from './scan-cases.mjs';
export const SLOT = 24;

/*
 * The program: one line a case, `i|ret|bytes|bytes...`, each object's 24 bytes in hex. Options: `c99` false leaves
 * out what C89 libraries lack; `ll` 'i64' writes %ll as %I64 (Visual C++); `ucrt` a ucrtbase.dll to call
 * __stdio_common_vsscanf from instead of the program's own sscanf; `sep` the field separator; `chunk` n puts the
 * cases n to a function (a 16-bit stack holds no frame for 700 calls).
 */
export function scanfProgram({ sep = '|', c99 = true, ll = 'll', ucrt = null, chunk = 0 } = {}) {
  const cases = scanfCases().map((c, i) => [i, ...c]).filter(([, s, f]) => c99 || !needs([s, f]).c99);
  const fix = (f) => (ll === 'i64' ? f.replace(/ll/g, 'I64') : f);
  const lines = cases.map(([i, s, f]) => {
    const n = conversions(f).length;
    const args = Array.from({ length: n }, (_, k) => `o[${k}].b`).join(', ');
    return `  fill(); r = SSCANF(${cbytes(s)}, ${cbytes(fix(f))}${n ? ', ' + args : ''}); show(${i}, r, ${n});`;
  });
  const parts = [];
  if (chunk) for (let k = 0; k < lines.length; k += chunk) parts.push(lines.slice(k, k + chunk).join('\n'));
  const body = lines.join('\n');
  const pre = ucrt ? `#include <windows.h>
#include <stdarg.h>
static int (__cdecl *u_vsscanf)(unsigned __int64, const char *, size_t, const char *, void *, va_list);
static int SSCANF(const char *s, const char *f, ...) { va_list a; int r; va_start(a, f); r = u_vsscanf(0, s, (size_t)-1, f, 0, a); va_end(a); return r; }
static void ucrt(void) {
  HMODULE m = LoadLibraryA("${ucrt}");
  if (!m || !(u_vsscanf = (void *)GetProcAddress(m, "__stdio_common_vsscanf"))) { printf("no ${ucrt}\\n"); exit(2); }
}
` : '#define SSCANF sscanf\n';
  return `#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef __TURBOC__
extern unsigned _floatconvert;
#pragma extref _floatconvert
#endif
${pre}static union { unsigned char b[${SLOT}]; double d; long l; } o[4];
static void fill(void) { memset(o, 0xAA, sizeof o); }
static void show(int i, int r, int n) {
  int k, j;
  printf("%d${sep}%d", i, r);
  for (k = 0; k < n; k++) { printf("${sep}"); for (j = 0; j < ${SLOT}; j++) printf("%02x", o[k].b[j]); }
  printf("\\n");
}
${parts.map((p, k) => `static void part${k}(void) {\n  int r;\n${p}\n}\n`).join('')}int main(void) {
  int r;
  volatile double used = 0.5;      /* Watcom and Borland link scanf's floating point only for a program */
  if (used > 3) printf("%g\\n", used);   /* that prints some */
${ucrt ? '  ucrt();\n' : ''}${chunk ? parts.map((_, k) => `  part${k}();`).join('\n') : body}
  return 0;
}
`;
}
