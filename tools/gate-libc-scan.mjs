// gate-libc-scan.mjs — src/libc/scan.js's strtod, strtof and strtol family against glibc's.
//
// tests/libc/scan-cases.mjs's strings go through a C program built in the oracle container (i386 Debian, glibc
// 2.36): for each one the result's bits, how far *endptr got, and errno. scan.js must give the same three.
//
// Then the same program compiled by PRISM: runtime.js's strtod... must answer as glibc does.
//
// Then the other C libraries (tools/libc-oracles.mjs), each against its own dialect of scan.js: glibc 2.28 to
// 2.36 as glibc, 2.24 as 'glibc-2.24', Debian's 2.19, eglibc 2.13 and 2.7 in theirs (scan-glibc-old.js),
// Apple's libSystem, the UCRT, Open Watcom 2.0, DJGPP 2.05, Visual C++ 7.1's libc.lib and Borland C++ 3.1. A
// library this machine cannot run is skipped and said so. Not modelled yet, so only counted: glibc 2.1.3.
//
// An i386 library's strtod value is read after its return through the x87's st(0), which quiets a signaling NaN
// (the UCRT's nan(snan)); scan.js gives the library's own bits.
//
// CONTROLS, red: strtof as a double rounded to float (twice rounded), strtod as JavaScript's parseFloat
// on the longest decimal prefix (what runtime.js did before scan.js), each library above read in glibc's
// dialect, and the UCRT's without the st(0) return.
//
//   node tools/gate-libc-scan.mjs [--show N] [--glibc-only]
import { strtodCases, strtolCases, scanProgram } from '../tests/libc/scan-cases.mjs';
import { strtoFloat, strtoInt } from '../src/libc/scan.js';
import { libcRun, UCRT_NAME } from './libc-oracles.mjs';
import { compile } from '../src/compile.js';
import { buildTarget } from '../src/target.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const argv = process.argv.slice(2), SHOW = +(argv[argv.indexOf('--show') + 1] || 6);
let bad = 0;
const report = (ok, what, detail) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(52)} ${detail}`); };

const src = scanProgram();
const got = await libcRun('glibc', src, { dir: '.oracle/libc-scan', name: 'scan', tag: 'gate-libc-scan' });
const rowsOf = (text) => text.split('\n').filter((l) => /^[a-z]+\|\d+\|/.test(l)).map((l) => l.split('|'));
const theirs = rowsOf(got);

const D = strtodCases(), L = strtolCases();
const ERR = (n) => (n === 34 ? 1 : n === 22 ? 2 : n ? 3 : 0);       // the program's own code for errno
const hex = (v, w) => BigInt.asUintN(w * 4, v).toString(16).padStart(w, '0');
// An i386 program gets strtod's value through the x87's st(0), whose load quiets a signaling NaN
const viaSt0 = (bits, k) => {
  const [m, q] = k === 'd' ? [52n, 0x7ffn] : [23n, 0xffn];
  return ((bits >> m) & q) === q && (bits & ((1n << m) - 1n)) !== 0n ? bits | (1n << (m - 1n)) : bits;
};
/** scan.js's answer to row (k, i) in `dialect`, `long` the width of the library's long; `x87`: an i386 library. */
const answer = (k, i, dialect = 'glibc', long = 32, x87 = true) => {
  const int = (size, signed) => { const [s, b] = L[i], r = strtoInt(s, 0, b, size, signed, dialect); return [hex(r.value, size / 4), r.end, ERR(r.errno)]; };
  if (k === 'd' || k === 'f') {
    const r = strtoFloat(D[i], 0, k === 'd' ? 'double' : 'float', dialect);
    return [hex(x87 ? viaSt0(r.bits, k) : r.bits, k === 'd' ? 16 : 8), r.end, +r.erange];
  }
  return k === 'l' ? int(long, true) : k === 'ul' ? int(long, false) : int(64, k === 'll');
};
const KINDS = {
  d: (i, f = strtoFloat) => { const r = f(D[i], 0, 'double'); return [hex(r.bits, 16), r.end, +r.erange]; },
  f: (i, f = strtoFloat) => { const r = f(D[i], 0, 'float'); return [hex(r.bits, 8), r.end, +r.erange]; },
  l: (i) => answer('l', i), ul: (i) => answer('ul', i), ll: (i) => answer('ll', i), ull: (i) => answer('ull', i),
};
const show = (k, i) => JSON.stringify(k.startsWith('d') || k === 'f' ? D[i] : L[i]).slice(0, 60);
const wrongs = (kinds, mine) => theirs.filter(([k]) => kinds.includes(k)).flatMap(([k, i, v, e, r]) => {
  const m = mine(k, +i);
  return m[0] === v && (m[1] ?? -1) === +e && m[2] === +r ? [] : [`${k} ${show(k, +i)}: glibc [${v} ${e} ${r}] mine [${m.join(' ')}]`];
});
for (const [what, kinds] of [['strtod', ['d']], ['strtof', ['f']], ['strtol, strtoul', ['l', 'ul']], ['strtoll, strtoull', ['ll', 'ull']]]) {
  const n = theirs.filter(([k]) => kinds.includes(k)).length, w = wrongs(kinds, (k, i) => KINDS[k](i));
  report(!w.length, `${what}: ${n} cases`, w.length ? `${w.length} differ\n       ${w.slice(0, SHOW).join('\n       ')}` : "every one glibc's");
}

// The same program compiled by PRISM (Linux target): its strtod, strtof, strtol... are runtime.js's over scan.js
try {
  const mine = rowsOf(compile(src, { file: 'cases.c' }).run().stdout).map((a) => a.join('|'));
  const w = theirs.flatMap((t, k) => (mine[k] === t.join('|') ? [] : [`${t[0]} ${show(t[0], +t[1])}: glibc [${t.slice(2).join(' ')}] PRISM [${(mine[k] ?? '').split('|').slice(2).join(' ')}]`]));
  report(!w.length, `PRISM's strto*: ${theirs.length} answers`, w.length ? `${w.length} differ\n       ${w.slice(0, SHOW).join('\n       ')}` : "every one glibc's");
} catch (e) { report(false, 'PRISM: the program compiles and runs', e.message.split('\n')[0]); }

// The other libraries, each in its dialect; the row's own text, its value's leading zeros aside (%08lx of a 64-bit long)
const LIBS = [
  ['glibc-buster', 'glibc'], ['glibc-bullseye', 'glibc'], ['glibc-bookworm', 'glibc'], ['glibc-stretch', 'glibc-2.24'],
  ['apple', 'apple', {}, 64], ['ucrt', 'ucrt', { ucrt: UCRT_NAME, ll: 'i64' }], ['watcom', 'watcom'], ['djgpp', 'djgpp'],
  ['glibc-jessie', 'glibc-2.19'], ['glibc-wheezy', 'glibc-2.13'], ['glibc-lenny', 'glibc-2.7'], ['glibc-potato', null],
  ['msvcrt', 'msvcrt', { float: false, ll: 'i64' }], ['borland', 'borland', { noLL: true, float: false, ll: null }],
];
const z = (v) => v.replace(/^0+(?=.)/, '');
// every library with a 32-bit long here is an i386 one; Apple's (arm64) returns in a register
const differing = (rows, dialect, long, x87 = long === 32) => rows.filter(([k, i, ...t]) => {
  const m = answer(k, +i, dialect, long, x87);
  return z(m[0]) !== z(t[0]) || String(m[1] ?? -1) !== t[1] || String(m[2]) !== t[2];
});
if (!argv.includes('--glibc-only')) for (const [lib, dialect, opts = {}, long = 32] of LIBS) {
  let text;
  try { text = await libcRun(lib, scanProgram(opts), { dir: '.oracle/libc-scan', name: 'scan', tag: 'gate-libc-scan' }); }
  catch (e) { report(false, `${lib}: the program runs`, e.message.split('\n')[0].slice(0, 200)); continue; }
  if (text.missing) { console.log(`  --  ${lib.padEnd(52)} skipped: ${text.missing}`); continue; }
  const rows = rowsOf(text);
  if (!dialect) { console.log(`  --  ${`${lib}: ${rows.length} answers`.padEnd(52)} not modelled: ${differing(rows, 'glibc', long).length} differ from glibc's dialect`); continue; }
  const w = differing(rows, dialect, long);
  report(!w.length, `${lib}: ${rows.length} answers, dialect '${dialect}'`, w.length ? `${w.length} differ\n       ${w.slice(0, SHOW).map(([k, i, ...t]) => `${k} ${show(k, +i)}: ${lib} [${t.join(' ')}] mine [${answer(k, +i, dialect, long, long === 32).join(' ')}]`).join('\n       ')}` : 'every one');
  if (dialect !== 'glibc') { const n = differing(rows, 'glibc', long).length; report(n > 0, `control: ${lib} read in glibc's dialect`, `${n} differ`); }
  if (lib === 'ucrt') { const n = differing(rows, dialect, long, false).length; report(n > 0, 'control: ucrt without the return through st(0)', `${n} differ`); }
  // the glibc versions before 2.24, each read as its neighbour computes
  const near = { 'glibc-2.19': 'glibc-2.13', 'glibc-2.13': 'glibc-2.19', 'glibc-2.7': 'glibc-2.13' }[dialect];
  if (near) { const n = differing(rows, near, long).length; report(n > 0, `control: ${lib} read in dialect '${near}'`, `${n} differ`); }
  // and the program compiled by PRISM in the environment that stands in for that library
  const env = { watcom: ['stdio', 'watcom'], djgpp: ['stdio', 'go32'] }[lib];
  if (env) {
    const under = (e) => {
      const root = join(ROOT, '.oracle/libc-scan', `env-${lib}`);
      mkdirSync(root, { recursive: true }); writeFileSync(join(root, 'cases.c'), scanProgram(opts));
      const { program } = buildTarget({ name: `libc-scan-${lib}`, dir: '.', units: { list: ['cases.c'] }, env: e }, { root });
      const mine = rowsOf(program.run(['CASES.EXE']).stdout).map((a) => a.join('|'));
      return rows.filter((t, k) => mine[k] !== t.join('|'));
    };
    try {
      const w = under(env);
      report(!w.length, `PRISM's strto*, env ${env[1]}`, w.length ? `${w.length} differ from ${lib}\n       ${w.slice(0, SHOW).map(([k, i, ...t]) => `${k} ${show(k, +i)}: ${lib} [${t.join(' ')}]`).join('\n       ')}` : `every one ${lib}'s`);
      const n = under(['stdio']).length;
      report(n > 0, `control: the same program without env ${env[1]}`, `${n} differ`);
    } catch (e) { report(false, `PRISM's strto*, env ${env[1]}: the program compiles and runs`, e.message.split('\n')[0]); }
  }
}

// Red controls
const viaDouble = (s, i, kind) => {
  const r = strtoFloat(s, i, 'double');
  const v = new DataView(new ArrayBuffer(4)); v.setFloat32(0, r.value);
  return { ...r, bits: BigInt(v.getUint32(0)) };
};
const nf = wrongs(['f'], (k, i) => KINDS.f(i, viaDouble)).length;
report(nf > 0, 'control: strtof through a double', `${nf} cases differ`);
const parseFloatStrtod = (s, i) => {
  const m = /^[ \t\n\v\f\r]*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(s.slice(i));
  const v = m ? parseFloat(m[0]) : 0, dv = new DataView(new ArrayBuffer(8)); dv.setFloat64(0, v);
  return { bits: dv.getBigUint64(0), end: m ? i + m[0].length : i, erange: false };
};
const np = wrongs(['d'], (k, i) => KINDS.d(i, parseFloatStrtod)).length;
report(np > 0, "control: strtod as parseFloat (runtime.js's before)", `${np} cases differ`);

console.log(bad ? `\ngate-libc-scan: ${bad} BAD` : "\ngate-libc-scan: strtod, strtof and the strtol family read what glibc, Apple, the UCRT, Watcom, DJGPP, Visual C++ 7.1, Borland C++ 3.1 and glibc 2.7 to 2.36 read.");
process.exit(bad ? 1 : 0);
