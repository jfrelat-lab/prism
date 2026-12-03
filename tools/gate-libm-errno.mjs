// gate-libm-errno.mjs — errno and results of PRISM's libm against glibc's, call for call.
//
// 31 functions on 18 argument classes (zeros, +-1, a subnormal, 710, -746, +-1e308, the infinities,
// NaN; every pair for the two-argument ones; ldexp over five exponents), run by the same C program
// under the oracle's i386 gcc/glibc and under PRISM -- once calling each function directly (the
// emitter inlines most of them) and once through a function pointer (the runtime's entry, which is
// how CPython's math module calls them). Every errno must be glibc's.
//
// The results must be glibc's too, with two tolerances that are not errors of this code: the sign
// of a NaN (x86's default NaN is negative and prints "-nan"; a JavaScript NaN has no sign to keep),
// and at most 2 units in the last place for the transcendental functions (V8's fdlibm against
// glibc's correctly rounded libm). The exact operations -- sqrt, fmod, remainder, ldexp and the
// rounding functions -- get no tolerance at all.
//
// Control: with the errno rule taken out (M.rt.__mathErrno, the one seam both paths go through),
// errno must differ, so a table that cannot see errno is caught.
//
//   node tools/gate-libm-errno.mjs
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { envHeaders, envBuiltins, buildEnv } from '../src/env/registry.js';
import { put, sh, del } from './oracle.mjs';

const ARGS = '0.0, -0.0, 1.0, -1.0, 2.0, 0.5, -0.5, 1e-310, 710.0, -746.0, 1e308, -1e308, 1e300, 1.5, -1.5, 1.0/0.0, -1.0/0.0, 0.0/0.0';
const UNARY = ['sqrt', 'log', 'log10', 'log2', 'log1p', 'exp', 'expm1', 'exp2', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan',
  'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh', 'cbrt', 'floor', 'ceil', 'fabs', 'trunc', 'round'];
const BINARY = ['pow', 'atan2', 'fmod', 'hypot', 'remainder'];
const EXACT = new Set(['sqrt', 'fmod', 'remainder', 'ldexp', 'floor', 'ceil', 'fabs', 'trunc', 'round']);

const program = (indirect) => {
  const call1 = indirect ? 'fp(A[i])' : 'f(A[i])', call2 = indirect ? 'fp(A[i], A[j])' : 'f(A[i], A[j])';
  return `#include <stdio.h>
#include <math.h>
#include <errno.h>
static const double A[] = { ${ARGS} };
#define NA (int)(sizeof A / sizeof A[0])
#define F1(f) { double (*volatile fp)(double) = f; (void)fp; for (i = 0; i < NA; i++) { errno = 0; r = ${call1}; printf(#f " %d %d %a\\n", i, errno, r); } }
#define F2(f) { double (*volatile fp)(double, double) = f; (void)fp; for (i = 0; i < NA; i++) for (j = 0; j < NA; j++) { errno = 0; r = ${call2}; printf(#f " %d %d %d %a\\n", i, j, errno, r); } }
int main(void) {
  int i, j; double r;
  ${UNARY.map((f) => `F1(${f})`).join(' ')}
  ${BINARY.map((f) => `F2(${f})`).join(' ')}
  for (i = 0; i < NA; i++) for (j = -1100; j <= 1100; j += 550) { errno = 0; r = ldexp(A[i], j); printf("ldexp %d %d %d %a\\n", i, j, errno, r); }
  return 0;
}
`;
};

put('gate-libm-errno.c', program(false));
const o = sh('gcc -O0 -fno-builtin -o gate-libm-errno gate-libm-errno.c -lm && ./gate-libm-errno');
del('gate-libm-errno.c', 'gate-libm-errno');
if (o.code) { console.error(o.stderr); process.exit(2); }
const want = o.stdout.trim().split('\n');

// A %a value as [sign, leading digit, 52-bit fraction, exponent], or null for nan/inf.
const parts = (s) => {
  const m = /^(-?)0x([01])\.?([0-9a-f]*)p([-+]\d+)$/.exec(s);
  return m && [m[1], m[2], BigInt('0x' + (m[3] || '0').padEnd(13, '0')), m[4]];
};
function verdict(w, g) {
  if (w === g) return 'same';
  if (!g) return 'missing';
  const a = w.split(' '), b = g.split(' ');
  if (a.length !== b.length || a.slice(0, -2).join() !== b.slice(0, -2).join()) return 'misaligned';
  if (a.at(-2) !== b.at(-2)) return 'errno';
  const x = a.at(-1), y = b.at(-1);
  if (/nan/.test(x) && /nan/.test(y)) return 'same';
  if (EXACT.has(a[0])) return 'value';
  const p = parts(x), q = parts(y);
  if (p && q && p[0] === q[0] && p[1] === q[1] && p[3] === q[3]) {
    const d = p[2] > q[2] ? p[2] - q[2] : q[2] - p[2];
    if (d <= 2n) return 'same';
  }
  return 'value';
}

function run(indirect, mutate) {
  const p = compileProgram([{ file: 'm.c', source: program(indirect) }],
    { resolve: builtinHeaderResolver(envHeaders(['stdio'])), memory: 8 << 20, extraBuiltins: envBuiltins(['stdio']) });
  buildEnv(p.M, ['stdio']);
  if (mutate) p.M.rt.__mathErrno = (r) => r;
  const got = p.run(['x']).stdout.trim().split('\n');
  const bad = { errno: [], value: [], misaligned: [], missing: [] };
  want.forEach((w, i) => { const v = verdict(w, got[i]); if (v !== 'same') bad[v].push([w, got[i]]); });
  return bad;
}

let failed = false;
for (const indirect of [false, true]) {
  const bad = run(indirect, false);
  const n = Object.values(bad).reduce((s, l) => s + l.length, 0);
  for (const [w, g] of Object.values(bad).flat().slice(0, 12)) console.log(`  want ${w}\n  got  ${g}`);
  const errnoSet = want.filter((w) => w.split(' ').at(-2) !== '0').length;
  console.log(`${n ? ' BAD' : '  ok'}  ${indirect ? 'through a pointer' : 'direct calls     '}: ${want.length - n} of ${want.length} calls agree with glibc` +
    ` (${errnoSet} set errno)${n ? ` -- errno ${bad.errno.length}, value ${bad.value.length}, other ${bad.misaligned.length + bad.missing.length}` : ''}`);
  failed ||= n > 0;
}
const caught = run(false, true).errno.length + run(true, true).errno.length;
console.log(`${caught ? '  ok' : ' BAD'}  control: without the errno rule, ${caught} errno values differ`);
process.exit(failed || !caught ? 1 : 0);
