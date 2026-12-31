// gate-libc-scanf.mjs — src/libc/scanf.js's sscanf against glibc's.
//
// tests/libc/scanf-cases.mjs's [input, format] pairs go through a C program built in the oracle container (i386
// Debian, glibc 2.36): for each one sscanf's return value and the bytes of every object it was given (24 of them,
// 0xAA before the call). scanf.js must store the same bytes and return the same value.
//
// Then the same program compiled by PRISM: stdio.js's sscanf, over scanf.js, must answer as glibc does.
//
// Then the other C libraries (tools/libc-oracles.mjs). glibc 2.7 (lenny) to 2.36 must be glibc 2.36's scanf over
// their own strtod (scan.js's dialects), glibc 2.1.3 (potato) its own float collector; Open Watcom 2.0, DJGPP 2.05, Borland C++ 3.1, Visual C++ 7.1, the
// UCRT and Apple's Libc their own dialects of scanf.js, and PRISM must answer as they do under env watcom, env go32 and env borland
// (large and medium models; %p left out there, its segment being the oracle program's DS); no environment stands
// in for VC 7.1's library, the UCRT or Apple's yet.
//
// CONTROLS, red: glibc's answers read with scanf.js under Apple's sizes (a 64-bit long); each modelled dialect read
// as glibc's scanf; each environment taken away.
//
//   node tools/gate-libc-scanf.mjs [--show N] [--glibc-only]
import { scanfCases, scanfProgram, SLOT } from '../tests/libc/scanf-cases.mjs';
import { cscanf } from '../src/libc/scanf.js';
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
const run = (lib, opts = {}) => libcRun(lib, scanfProgram(opts), { dir: '.oracle/libc-scanf', name: 'scanf', tag: 'gate-libc-scanf' });
const rowsOf = (text) => text.split('\n').filter((l) => /^\d+\|/.test(l)).map((l) => l.split('|'));

const C = scanfCases();
const byte2 = (n) => n.toString(16).padStart(2, '0');
/** scanf.js's row for case i: [ret, slot...], the slots as the program prints them. */
const answer = (i, nSlots, opts = {}) => {
  const [s, f0] = C[i], f = opts.ll === 'i64' ? f0.replace(/ll/g, 'I64') : f0;   // as scanfProgram wrote it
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

// The data segment of the Borland program the oracle ran, which %p without a segment stores: it moves whenever the
// cases change the program's size, so it is read off the answer to "0x10" "%p" (its high word), and the other two
// %p cases are held to it.
const P10 = C.findIndex(([s, f]) => s === '0x10' && f === '%p');
const dsOf = (rows) => { const r = rows.find(([i]) => +i === P10); return r ? parseInt(r[2].slice(6, 8) + r[2].slice(4, 6), 16) : 0; };
const APPLE = { sizes: { long: 64, size: 64, ptrdiff: 64, pointer: 64 }, strto: 'apple' };
const n0 = differing(theirs, APPLE).length;
report(n0 > 0, "control: glibc's answers under Apple's sizes", `${n0} differ`);

// The other libraries: [name, scanf.js's options if modelled (null: counted only), the program's options]
const LIBS = [
  ['glibc-buster', { strto: 'glibc' }], ['glibc-bullseye', { strto: 'glibc' }], ['glibc-bookworm', { strto: 'glibc' }],
  ['glibc-stretch', { strto: 'glibc-2.24' }], ['glibc-jessie', { strto: 'glibc-2.19' }], ['glibc-wheezy', { strto: 'glibc-2.13' }],
  ['glibc-lenny', { strto: 'glibc-2.7' }], ['glibc-potato', { dialect: 'glibc-2.1.3', strto: 'glibc-2.1.3' }],
  ['apple', { dialect: 'apple' }], ['ucrt', { dialect: 'ucrt' }, { ucrt: UCRT_NAME }], ['msvcrt', { dialect: 'msvcrt', ll: 'i64' }, { c99: false, ll: 'i64' }],
  ['watcom', { dialect: 'watcom', strto: 'watcom' }], ['djgpp', { dialect: 'djgpp', strto: 'djgpp' }],
  ['borland', { dialect: 'borland', sizes: { ds: 0 } }, { c99: false, ll: null }],
];
if (!argv.includes('--glibc-only')) for (const [lib, model, opts = {}] of LIBS) {
  let text;
  try { text = await run(lib, opts); }
  catch (e) { report(false, `${lib}: the program runs`, e.message.split('\n')[0].slice(0, 200)); continue; }
  if (text.missing) { console.log(`  --  ${lib.padEnd(52)} skipped: ${text.missing}`); continue; }
  const rows = rowsOf(text);
  if (lib === 'borland') model.sizes.ds = dsOf(rows);
  if (!model) {
    const n = differing(rows, lib === 'apple' ? APPLE : {}).length;
    console.log(`  --  ${`${lib}: ${rows.length} answers`.padEnd(52)} not modelled: ${n} differ from glibc 2.36's`);
    continue;
  }
  const w = differing(rows, model);
  const as = model.dialect ? `dialect '${model.dialect}'` : "as glibc 2.36's";
  report(!w.length, `${lib}: ${rows.length} answers, ${as}`, w.length ? `${w.length} differ\n       ${detail(w, lib, model)}` : 'every one');
  if (model.dialect) { const n = differing(rows, lib === 'apple' ? APPLE : {}).length; report(n > 0, `control: ${lib} read as glibc's scanf`, `${n} differ`); }
  // and the program compiled by PRISM in the environment that stands in for that library
  const env = { watcom: ['stdio', 'watcom'], djgpp: ['stdio', 'go32'] }[lib];
  if (lib === 'borland') {
    // PRISM's DS is not the oracle program's, so the %p cases are left out, and said so
    const isP = ([i]) => /%p/.test(C[+i][1]);
    const under = (env, model) => {
      const root = join(ROOT, '.oracle/libc-scanf', 'env-borland');
      mkdirSync(root, { recursive: true }); writeFileSync(join(root, 'cases.c'), scanfProgram({ ...opts, chunk: 50 }));
      const { program } = buildTarget({ name: 'libc-scanf-borland', dir: '.', units: { list: ['cases.c'] }, env,
        compile: { memory: 16, c89: true, model } }, { root });
      const mine = new Map(rowsOf(program.run(['CASES.EXE']).stdout).map((a) => [a[0], a.join('|')]));
      return rows.filter((t) => !isP(t) && mine.get(t[0]) !== t.join('|'));
    };
    const nP = rows.filter(isP).length;
    for (const model of ['dos16l', 'dos16m']) {
      try {
        const w = under({ stdio: {}, borland: {} }, model);
        report(!w.length, `PRISM's sscanf, env borland, ${model}`, w.length ? `${w.length} differ from borland\n       ${w.slice(0, SHOW).map(([i, ...t]) => `${show(+i)}: borland [${brief(t)}]`).join('\n       ')}` : `every one borland's but the ${nP} with %p`);
      } catch (e) { report(false, `PRISM's sscanf, env borland, ${model}: the program compiles and runs`, e.message.split('\n')[0]); }
    }
    try { const n = under({ stdio: {} }, 'dos16l').length; report(n > 0, 'control: the same program without env borland', `${n} differ`); }
    catch (e) { report(false, 'control: without env borland, the program compiles and runs', e.message.split('\n')[0]); }
  }
  if (env) {
    const under = (e) => {
      const root = join(ROOT, '.oracle/libc-scanf', `env-${lib}`);
      mkdirSync(root, { recursive: true }); writeFileSync(join(root, 'cases.c'), scanfProgram(opts));
      const { program } = buildTarget({ name: `libc-scanf-${lib}`, dir: '.', units: { list: ['cases.c'] }, env: e }, { root });
      const mine = rowsOf(program.run(['CASES.EXE']).stdout).map((a) => a.join('|'));
      return rows.filter((t, k) => mine[k] !== t.join('|'));
    };
    try {
      const w = under(env);
      report(!w.length, `PRISM's sscanf, env ${env[1]}`, w.length ? `${w.length} differ from ${lib}\n       ${w.slice(0, SHOW).map(([i, ...t]) => `${show(+i)}: ${lib} [${brief(t)}]`).join('\n       ')}` : `every one ${lib}'s`);
      const n = under(['stdio']).length;
      report(n > 0, `control: the same program without env ${env[1]}`, `${n} differ`);
    } catch (e) { report(false, `PRISM's sscanf, env ${env[1]}: the program compiles and runs`, e.message.split('\n')[0]); }
  }
}

console.log(bad ? `\ngate-libc-scanf: ${bad} BAD` : "\ngate-libc-scanf: sscanf reads, stores and returns what glibc's, Watcom's, DJGPP's, Borland's, VC 7.1's, the UCRT's and Apple's do.");
process.exit(bad ? 1 : 0);
