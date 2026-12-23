// gate-lua.mjs — Lua's own test suite, as an oracle.
//
//   node tools/gate-lua.mjs [--only=strings,math] [--verbose] [--jobs=4]
//
// Lua ships thirty-three test files built on `assert()`, and every one of them prints "OK" when it
// reaches the end. That makes them a gate of exactly the kind c-testsuite and Csmith already are,
// with one difference worth the trip: they exercise semantics no game in the corpus touches --
// coroutines, garbage collection, metatables, integer/float coercion, the C API's own limits.
//
// A FRESH program per file, deliberately. Lua's tests leave globals, open files and a loaded package
// table behind, and several assert on a clean state; reusing one interpreter would make the result
// depend on the order they ran in. Compiling costs about a second, which is the price of a result
// that means something.
//
// Every file runs on two builds: Lua as its Linux build makes it, and Lua with its own ltests.h, which
// brings the C test library the suite calls `T` (the C API, opcodes, userdata, table sizes, allocation
// failures) and an allocator that checks every block. The files skip those parts without it.
//
// `all.lua` is excluded: it drives the others itself, and running it here would report one verdict
// where thirty-three are available.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTarget, buildTarget } from '../src/target.js';
import { spawn, spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { skip } from './gate-skip.mjs';

/*
 * A BIGGER JAVASCRIPT STACK, and the gate asks for it itself rather than expecting to be run with a
 * flag.
 *
 * PRISM emits a JS function per C function, so a C call is a JS call and C recursion depth is JS
 * recursion depth -- with a frame that carries the emitter's temporaries as well as the program's.
 * Node's default stack is about a megabyte, which is far less than the stack a C program of this era
 * assumes, and three of Lua's files (calls, coroutine, errors) simply ran out of it. That is the
 * HOST failing to provide a stack, not the language failing a test, and reporting it as the second
 * would have been measuring the harness.
 */
if (!process.env.PRISM_LUA_STACK) {
  const r = spawnSync(process.execPath,
    ['--stack-size=30000', fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    { stdio: 'inherit', env: { ...process.env, PRISM_LUA_STACK: '30000' } });
  process.exit(r.status ?? 1);
}

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TESTES = join(ROOT, 'corpus/lua/testes');
const argv = process.argv.slice(2);
const opt = (n) => argv.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? null;
const verbose = argv.includes('--verbose');

/*
 * Files this gate does not run, each for a stated reason rather than because it failed.
 *
 * They are the ones whose subject is the HOST rather than the language: how much C stack there is,
 * how a real filesystem behaves, how much memory can be exhausted. A gate that reported those as
 * language failures would be measuring the harness.
 */
const SKIP = {
  'all.lua': 'drives the others; running it hides thirty-three verdicts behind one',
  'heavy.lua': 'deliberately exhausts memory; the point is the limit, not the semantics',
  'main.lua': 'drives the INTERPRETER as an external process -- it takes arg[-1] as a program name\n               and shells out to it, so what it measures is the host shell, not the language',
};

if (!statSync(TESTES, { throwIfNoEntry: false })) {
  skip(`corpus missing: ${TESTES}`, 'fetch it: git clone --depth 1 -b v5.4.7 https://github.com/lua/lua.git corpus/lua');
}

const only = opt('only')?.split(',').map(s => s.trim()).filter(Boolean) ?? null;
const files = readdirSync(TESTES).filter(f => f.endsWith('.lua')).sort()
  .filter(f => !(f in SKIP))
  .filter(f => !only || only.some(o => f === o || f === `${o}.lua`));

/*
 * The whole directory TREE is visible to each run: several tests read and write files beside
 * themselves, and attrib.lua writes into `libs/`, which the flat listing never saw. That went
 * unnoticed for as long as the in-memory store accepted any path at all; once it grew directories,
 * a write to a directory nobody had loaded was correctly refused and the test failed.
 */
const data = {};
(function walk(dir, prefix = '') {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { walk(p, `${prefix}${f}/`); continue; }
    data[prefix + f] = new Uint8Array(readFileSync(p));
  }
})(TESTES);

/*
 * Failures that are the TARGET'S CHOICE, pinned to the exact place they stop. Each is known, not
 * forgiven: it must fail HERE -- anywhere else is red -- and one that starts passing is red too, so
 * the entry gets deleted rather than left to excuse a regression later.
 *
 * files.lua's `if not _port` blocks assume a Linux host (all.lua: "defaults are for Linux").
 * The first to fail is at line 717: popen and os.execute of `cat`, `ls`, `kill` and the
 * interpreter itself through `sh -c` -- a shell and other processes, which is why main.lua is
 * skipped by name above. targets/lua.json builds Lua for POSIX, so popen is compiled and called;
 * it answers NULL because PRISM has no process to run the command in yet.
 */
const KNOWN = {
  'files.lua': { at: 'files.lua:732', why: 'io.popen("cat ..."): popen needs sh -c, and PRISM has no shell process yet' },
};
/*
 * ...and what the known stop hides is still run: files.lua again with `_port = true`, the suite's
 * own switch for a non-Linux host, which steps over the non-portable blocks and reaches the hundred
 * lines after them.
 */
const runs = files.flatMap((f) => [false, true].map((testC) => ({ name: f, testC, argv: ['lua', f] })));
if (files.includes('files.lua')) runs.push({ name: 'files.lua _port', argv: ['lua', '-e', '_port=true', 'files.lua'] });
// big.lua yields from its main chunk, so it runs inside a coroutine, as all.lua runs it.
for (const run of runs) if (run.name === 'big.lua') {
  run.argv = ['lua', '-e', "local f = coroutine.wrap(assert(loadfile('big.lua'))); assert(f() == 'b'); assert(f() == 'a')"];
}
// THE CONTROLS: a failed assertion and an exit code of its own must both come out as failures.
const CONTROLS = [
  { name: 'control: a failed assertion', argv: ['lua', '-e', 'assert(1 == 2)'] },
  { name: 'control: a silent exit code', argv: ['lua', '-e', 'os.exit(3)'] },
];
runs.push(...CONTROLS);

/** One run, in this process: its verdict and what it says for itself. */
function judge({ name: f, argv: args, testC }) {
  const target = loadTarget(join(ROOT, 'targets/lua.json'));
  if (testC) target.defines = { ...target.defines, LUA_USER_H: '"ltests.h"' };
  const out = [];
  let verdict, detail = '';
  try {
    const { program } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files: { ...data } } } });
    program.M.write = (s) => out.push(s);
    const { code } = program.run(args);
    const text = out.join('');
    /*
     * These tests are built on `assert`, so REACHING THE END is what passing means -- the "OK" some
     * of them print is a courtesy, and several print nothing at all (bwcoercion.lua ends on a
     * function definition; utf8.lua says "ok" in lower case).
     *
     * A Lua traceback in the output is a failure, even when the process then exits cleanly; so are an
     * exit code and an exception out of run(). A test that says it is skipping a part (pt_BR's
     * decimal point; the C test library, on the build without it) reached its end without that part.
     */
    if (/stack traceback:/.test(text) || code) {
      verdict = 'failed';
      const at = text.trimEnd().split('\n').filter(l => /\.lua:\d+/.test(l)).pop();
      detail = (at ?? `exit code ${code}`).trim().slice(0, 110);
    } else if (testC && /testC not active/.test(text)) {
      verdict = 'failed'; detail = 'built with ltests.h, and the C test library is not there';
    } else if (/skipping .*tests/i.test(text)) {
      verdict = 'partial';
      detail = (text.match(/>>>[^<]*<<</) ?? [''])[0].slice(0, 80);
    } else {
      verdict = 'ok';
    }
  } catch (e) {
    verdict = 'failed';
    // The last thing it printed says more than the JavaScript exception: Lua's own traceback names
    // the file and line its assert was on.
    const at = out.join('').trimEnd().split('\n').filter(Boolean).reverse().find(l => /\.lua:\d+/.test(l));
    detail = (at ?? String(e.message)).trim().slice(0, 110);
  }
  const known = KNOWN[f];
  if (known && verdict === 'failed' && detail.includes(known.at)) { verdict = 'known'; detail = `${known.at}: ${known.why}`; }
  else if (known && verdict !== 'failed') { verdict = 'failed'; detail = `expected to stop at ${known.at} and did not: delete its KNOWN entry`; }
  return { verdict, detail };
}

const child = opt('child');
if (child !== null) {
  process.stdout.write(`\n@@${JSON.stringify(judge(runs[Number(child)]))}\n`);
  process.exit(0);
}

/** One run in a process of its own, a few at a time: each has a 512 MB memory. */
const inChild = (i) => new Promise((resolve) => {
  const p = spawn(process.execPath, ['--stack-size=30000', fileURLToPath(import.meta.url), ...argv, `--child=${i}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '', err = '';
  p.stdout.on('data', (d) => { text += d; });
  p.stderr.on('data', (d) => { err += d; });
  p.on('close', (code, signal) => {
    const line = text.split('\n').find(l => l.startsWith('@@'));
    resolve(line ? JSON.parse(line.slice(2)) : { verdict: 'failed', detail: `no verdict (${signal ?? code}): ${err.trim().split('\n').pop()}`.slice(0, 160) });
  });
});
const all = new Array(runs.length);
let next = 0;
const jobs = Math.max(1, Number(opt('jobs')) || Math.min(4, availableParallelism() >> 1));
await Promise.all(Array.from({ length: jobs }, async () => {
  while (next < runs.length) {
    const i = next++;
    all[i] = { ...await inChild(i), f: `${runs[i].name}${runs[i].testC ? ' +testC' : ''}` };
    if (verbose) console.log(`${all[i].verdict.padEnd(7)} ${all[i].f}${all[i].detail ? '  ' + all[i].detail : ''}`);
  }
}));
const results = all.filter((_, i) => !CONTROLS.includes(runs[i]));
const missed = all.filter((r, i) => CONTROLS.includes(runs[i]) && (r.verdict !== 'failed' || /no verdict/.test(r.detail)));

const count = (v) => results.filter(r => r.verdict === v).length;
console.log(`\nLua ${results.length} runs: ${count('ok')} pass, ${count('failed')} fail, ` +
  `${count('known')} known and pinned, ${count('partial')} that skip a part themselves`);

for (const r of results.filter(x => x.verdict !== 'ok')) {
  console.log(`  ${r.f.padEnd(22)} ${r.verdict.padEnd(7)} ${r.detail}`);
}
console.log(`\nskipped by name: ${Object.keys(SKIP).join(' ')}`);
if (Object.keys(SKIP).length && verbose) {
  for (const [f, why] of Object.entries(SKIP)) console.log(`  ${f.padEnd(16)} ${why}`);
}

for (const r of missed) console.log(`FAIL ${r.f}: went UNNOTICED (${r.verdict} ${r.detail})`);
if (!missed.length) console.log(`${CONTROLS.length} controls red`);

// A gate is red when something that used to pass stops, or a known failure moves or goes away.
process.exit(count('failed') === 0 && !missed.length ? 0 : 1);
