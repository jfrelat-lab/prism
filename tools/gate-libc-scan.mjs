// gate-libc-scan.mjs — src/libc/scan.js's strtod, strtof and strtol family against glibc's.
//
// tests/libc/scan-cases.mjs's strings go through a C program built in the oracle container (i386 Debian, glibc
// 2.36): for each one the result's bits, how far *endptr got, and errno. scan.js must give the same three.
//
// Then the same program compiled by PRISM: runtime.js's strtod... must answer as glibc does.
//
// CONTROLS, red: strtof as a double rounded to float (twice rounded), and strtod as JavaScript's parseFloat
// on the longest decimal prefix (what runtime.js did before scan.js).
//
//   node tools/gate-libc-scan.mjs [--show N]
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strtodCases, strtolCases, scanProgram } from '../tests/libc/scan-cases.mjs';
import { strtoFloat, strtoInt } from '../src/libc/scan.js';
import { up, sh } from './oracle.mjs';
import { refCached } from './ref-cache.mjs';
import { compile } from '../src/compile.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), W = join(ROOT, '.oracle/libc-scan');
const argv = process.argv.slice(2), SHOW = +(argv[argv.indexOf('--show') + 1] || 6);
let bad = 0;
const report = (ok, what, detail) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(52)} ${detail}`); };

const src = scanProgram();
const got = await refCached(['gate-libc-scan', 'glibc', src], () => {
  mkdirSync(W, { recursive: true });
  writeFileSync(join(W, 'glibc.c'), src);
  up();
  const r = sh('cd /work/libc-scan && gcc -O0 -w -o glibc glibc.c && ./glibc > glibc.txt && cat glibc.txt');
  return r.code ? { error: r.stderr || r.stdout } : { text: r.stdout };
});
if (got.error) throw new Error(got.error);
const theirs = got.text.split('\n').filter(Boolean).map((l) => l.split('\t'));

const D = strtodCases(), L = strtolCases();
const hex = (v, w) => BigInt.asUintN(w * 4, v).toString(16).padStart(w, '0');
const KINDS = {
  d: (i, f = strtoFloat) => { const r = f(D[i], 0, 'double'); return [hex(r.bits, 16), r.end, +r.erange]; },
  f: (i, f = strtoFloat) => { const r = f(D[i], 0, 'float'); return [hex(r.bits, 8), r.end, +r.erange]; },
  l: (i) => { const [s, b] = L[i], r = strtoInt(s, 0, b, 32, true); return [hex(r.value, 8), r.end, r.errno]; },
  ul: (i) => { const [s, b] = L[i], r = strtoInt(s, 0, b, 32, false); return [hex(r.value, 8), r.end, r.errno]; },
  ll: (i) => { const [s, b] = L[i], r = strtoInt(s, 0, b, 64, true); return [hex(r.value, 16), r.end, r.errno]; },
  ull: (i) => { const [s, b] = L[i], r = strtoInt(s, 0, b, 64, false); return [hex(r.value, 16), r.end, r.errno]; },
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
  const mine = compile(src, { file: 'cases.c' }).run().stdout.split('\n').filter(Boolean);
  const w = theirs.flatMap((t, k) => (mine[k] === t.join('\t') ? [] : [`${t[0]} ${show(t[0], +t[1])}: glibc [${t.slice(2).join(' ')}] PRISM [${(mine[k] ?? '').split('\t').slice(2).join(' ')}]`]));
  report(!w.length, `PRISM's strto*: ${theirs.length} answers`, w.length ? `${w.length} differ\n       ${w.slice(0, SHOW).join('\n       ')}` : "every one glibc's");
} catch (e) { report(false, 'PRISM: the program compiles and runs', e.message.split('\n')[0]); }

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

console.log(bad ? `\ngate-libc-scan: ${bad} BAD` : "\ngate-libc-scan: strtod, strtof and the strtol family read what glibc reads.");
process.exit(bad ? 1 : 0);
