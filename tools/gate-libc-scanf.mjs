// gate-libc-scanf.mjs — src/libc/scanf.js's sscanf against glibc's.
//
// tests/libc/scanf-cases.mjs's [input, format] pairs go through a C program built in the oracle container (i386
// Debian, glibc 2.36): for each one sscanf's return value and the bytes of every object it was given (24 of them,
// 0xAA before the call). scanf.js must store the same bytes and return the same value.
//
// Then the same program compiled by PRISM: stdio.js's sscanf, over scanf.js, must answer as glibc does.
//
// Then the other C libraries (tools/libc-oracles.mjs). glibc 2.7 (lenny) to 2.36 must be glibc 2.36's scanf (these
// cases do not reach where their strtod differ); the others are not modelled yet, only counted against glibc's.
//
// CONTROL, red: glibc's answers read with scanf.js under Apple's sizes (a 64-bit long).
//
//   node tools/gate-libc-scanf.mjs [--show N] [--glibc-only]
import { scanfCases, scanfProgram, SLOT } from '../tests/libc/scanf-cases.mjs';
import { cscanf } from '../src/libc/scanf.js';
import { libcRun, UCRT_NAME } from './libc-oracles.mjs';
import { compile } from '../src/compile.js';

const argv = process.argv.slice(2), SHOW = +(argv[argv.indexOf('--show') + 1] || 6);
let bad = 0;
const report = (ok, what, detail) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(52)} ${detail}`); };
const run = (lib, opts = {}) => libcRun(lib, scanfProgram(opts), { dir: '.oracle/libc-scanf', name: 'scanf', tag: 'gate-libc-scanf' });
const rowsOf = (text) => text.split('\n').filter((l) => /^\d+\|/.test(l)).map((l) => l.split('|'));

const C = scanfCases();
const byte2 = (n) => n.toString(16).padStart(2, '0');
/** scanf.js's row for case i: [ret, slot...], the slots as the program prints them. */
const answer = (i, nSlots, opts = {}) => {
  const [s, f] = C[i];
  let p = 0;
  const { ret, stores } = cscanf({ get: () => (p < s.length ? s.charCodeAt(p++) : -1), unget: () => { p--; } }, f, opts);
  const slots = Array.from({ length: nSlots }, (_, k) => {
    const b = new Uint8Array(SLOT).fill(0xaa), st = stores[k];
    if (st?.int) for (let j = 0; j < st.int / 8; j++) b[j] = Number((st.value >> BigInt(8 * j)) & 0xffn);
    else if (st?.float) for (let j = 0; j < (st.float === 'float' ? 4 : 8); j++) b[j] = Number((st.bits >> BigInt(8 * j)) & 0xffn);
    else if (st) { for (let j = 0; j < st.bytes.length; j++) b[j] = st.bytes.charCodeAt(j); if (st.nul) b[st.bytes.length] = 0; }
    return [...b].map(byte2).join('');
  });
  return [String(ret), ...slots];
};
const show = (i) => `${JSON.stringify(C[i][0]).slice(0, 30)} ${JSON.stringify(C[i][1])}`;
const brief = (row) => row.map((x, k) => (k ? x.replace(/(aa)+$/, '') || '-' : x)).join(' ');
const differing = (rows, opts) => rows.filter(([i, ...t]) => answer(+i, t.length - 1, opts).join('|') !== t.join('|'));
const detail = (w, lib, opts) => w.slice(0, SHOW).map(([i, ...t]) => `${show(+i)}: ${lib} [${brief(t)}] mine [${brief(answer(+i, t.length - 1, opts))}]`).join('\n       ');

const glibc = await run('glibc');
const theirs = rowsOf(glibc);
const w0 = differing(theirs);
report(theirs.length === C.length && !w0.length, `sscanf: ${theirs.length} of ${C.length} cases`, w0.length ? `${w0.length} differ\n       ${detail(w0, 'glibc')}` : "every one glibc's");

// The same program compiled by PRISM (Linux target): its sscanf is stdio.js's over scanf.js
try {
  const mine = rowsOf(compile(scanfProgram(), { file: 'cases.c' }).run().stdout).map((a) => a.join('|'));
  const w = theirs.filter((t, k) => mine[k] !== t.join('|'));
  report(!w.length, `PRISM's sscanf: ${theirs.length} answers`, w.length ? `${w.length} differ\n       ${w.slice(0, SHOW).map(([i, ...t]) => `${show(+i)}: glibc [${brief(t)}] PRISM [${brief((mine[theirs.indexOf(w[0])] ?? '').split('|').slice(1))}]`).join('\n       ')}` : "every one glibc's");
} catch (e) { report(false, 'PRISM: the program compiles and runs', e.message.split('\n')[0]); }

const APPLE = { sizes: { long: 64, size: 64, ptrdiff: 64, pointer: 64 }, strto: 'apple' };
const n0 = differing(theirs, APPLE).length;
report(n0 > 0, "control: glibc's answers under Apple's sizes", `${n0} differ`);

// The other libraries: [name, scanf.js's options if modelled (null: counted only), the program's options]
const LIBS = [
  ['glibc-buster', { strto: 'glibc' }], ['glibc-bullseye', { strto: 'glibc' }], ['glibc-bookworm', { strto: 'glibc' }],
  ['glibc-stretch', { strto: 'glibc-2.24' }], ['glibc-jessie', { strto: 'glibc' }], ['glibc-wheezy', { strto: 'glibc' }],
  ['glibc-lenny', { strto: 'glibc' }], ['glibc-potato', null],
  ['apple', null], ['ucrt', null, { ucrt: UCRT_NAME }], ['msvcrt', null, { c99: false, ll: 'i64' }],
  ['watcom', null], ['djgpp', null], ['borland', null, { c99: false, ll: null }],
];
if (!argv.includes('--glibc-only')) for (const [lib, model, opts = {}] of LIBS) {
  let text;
  try { text = await run(lib, opts); }
  catch (e) { report(false, `${lib}: the program runs`, e.message.split('\n')[0].slice(0, 200)); continue; }
  if (text.missing) { console.log(`  --  ${lib.padEnd(52)} skipped: ${text.missing}`); continue; }
  const rows = rowsOf(text);
  if (!model) {
    const n = differing(rows, lib === 'apple' ? APPLE : {}).length;
    console.log(`  --  ${`${lib}: ${rows.length} answers`.padEnd(52)} not modelled: ${n} differ from glibc 2.36's`);
    continue;
  }
  const w = differing(rows, model);
  report(!w.length, `${lib}: ${rows.length} answers, as glibc 2.36's`, w.length ? `${w.length} differ\n       ${detail(w, lib, model)}` : 'every one');
}

console.log(bad ? `\ngate-libc-scanf: ${bad} BAD` : "\ngate-libc-scanf: sscanf reads, stores and returns what glibc's does.");
process.exit(bad ? 1 : 0);
