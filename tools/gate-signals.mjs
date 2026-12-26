// gate-signals.mjs — a process's signals (src/env/signals.js) against i386 Linux.
//
// tests/kernel/ksig.c: a handler that ends a loop calling nothing (one of computed gotos too), one that
// interrupts a computation without changing its result, a read made again under SA_RESTART and EINTR without, two signals at once with and
// without one masking the other, nesting, sigpending, sigsuspend, pause, nanosleep, sleep and alarm, handlers
// that leave by longjmp and siglongjmp, SA_SIGINFO, SA_RESETHAND, and two ends by a signal, one of them of a
// process that only computes. Built by gcc and run in the oracle container; built by tools/hle.mjs and run on
// tests/kernel/sigkernel.mjs, whose timer is another thread's. Same output, same status.
//
// It cannot say that MIRAGE-LINUX keeps the same contract (docs/ARCHITECTURE.md, "Signals"): that kernel is a
// test's, written from the same text.
//
// Red controls, each a copy of this PRISM with one change, must break the agreement: no safepoints, none
// at a computed goto, no call
// made again, no mask around a handler, handlers in the order of their numbers, siglongjmp keeping the mask.
//
//   node tools/gate-signals.mjs
import { readFileSync, writeFileSync, rmSync, mkdirSync, cpSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { sh, put, SCRATCH } from './oracle.mjs';
import { skip } from './gate-skip.mjs';
import { runSignals } from '../tests/kernel/sigkernel.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const KSIG = join(ROOT, 'tests', 'kernel', 'ksig.c'), WORK = join(SCRATCH, 'signals'), CASES = ['all', 'die', 'twice'];
rmSync(WORK, { recursive: true, force: true }); mkdirSync(WORK, { recursive: true });

const native = {};
try {
  put('ksig.c', readFileSync(KSIG));
  const r = sh(`cd /work && gcc -w -O1 -o /tmp/ksig ksig.c && for a in ${CASES.join(' ')}; do /tmp/ksig $a; echo "@@$?"; done; rm -f /tmp/ksig`);
  const parts = r.stdout.split(/@@(\d+)\n/);
  if (parts.length !== 2 * CASES.length + 1) throw new Error(`native build: ${r.stderr.slice(-400)}`);
  CASES.forEach((c, i) => { native[c] = `${parts[2 * i]}status ${parts[2 * i + 1]}`; });
} catch (e) { if (e?.code === 'PRISM_MISSING') skip(e.message); throw e; }
rmSync(join(SCRATCH, 'ksig.c'), { force: true });

const build = (tree, out) => new Promise((done) => {
  const p = spawn(process.execPath, ['--stack-size=7000', join(tree, 'tools', 'hle.mjs'), 'build', KSIG, '-o', out], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; p.stderr.on('data', (d) => { err += d; });
  p.on('close', () => done(existsSync(out) ? null : err.slice(-300)));
});
/** The first line that differs from i386 Linux, or null. */
async function differs(tree, name, seconds) {
  const out = join(WORK, `${name}.hle`), failed = await build(tree, out);
  if (failed) return `it does not build: ${failed}`;
  const got = await Promise.all(CASES.map(async (c) => { const r = await runSignals(tree, out, ['ksig', c], seconds); return `${r.out}status ${r.status}`; }));
  for (const [k, c] of CASES.entries()) {
    const a = native[c].split('\n'), b = got[k].split('\n'), i = a.findIndex((l, j) => l !== b[j]);
    if (i >= 0) return `${c}, line ${i + 1}: native ${JSON.stringify(a[i])}, PRISM ${JSON.stringify(b[i] ?? '(end)')}`;
    if (a.length !== b.length) return `${c}: ${b.length} lines, native ${a.length}`;
  }
  return null;
}

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `  ${detail}` : ''}`); };
const SIG = 'src/env/signals.js';
const MUTANTS = {
  'no safepoint at a computed goto': ['src/ir/lower.js', "{ k: 'goto', x, sp: this.safepoint() }", "{ k: 'goto', x, sp: null }"],
  'no safepoints': [SIG, 'M.sp_ = () => { M.spBudget = EDGES; if (due() !== 0) deliver(); };', 'M.sp_ = () => { M.spBudget = EDGES; };'],
  'an interrupted call not made again': [SIG, 'if (r !== RESTARTSYS) return r;', 'return r === RESTARTSYS ? -4 : r;'],
  'no mask around a handler': [SIG, 'blocked = during; setMask(during);', ''],
  'handlers in the order of their numbers': [SIG, 'const after = rest & during, above = rest & ~during;', 'const after = rest, above = 0n;'],
  'siglongjmp keeping the mask': [SIG, 'blocked = dv().getBigUint64(env + 24, true); setMask(blocked);', ''],
};
const mutants = Object.entries(MUTANTS).map(async ([name, [file, from, to]], i) => {
  const tree = join(WORK, `m${i}`);
  for (const d of ['src', 'tools', 'package.json']) cpSync(join(ROOT, d), join(tree, d), { recursive: true });
  const src = readFileSync(join(tree, file), 'utf8');
  if (src.split(from).length !== 2) return [name, null, 'could not place the mutation (the source changed?)'];
  writeFileSync(join(tree, file), src.replace(from, to));
  return [name, await differs(tree, `m${i}`, 8)];
});
const green = await differs(ROOT, 'prism', 20);
report(!green, `ksig.c does what it does on i386 Linux (${Object.values(native).join('\n').split('\n').length} lines)`, green ?? '');
for (const m of mutants) { const [name, d, why] = await m; report(!!d && !/does not build/.test(d), `control: ${name}`, (d ?? why ?? 'NOT SEEN').slice(0, 170)); }
rmSync(WORK, { recursive: true, force: true });
console.log(bad ? `\ngate-signals: ${bad} FAILED` : "\ngate-signals: signals reach a compiled process as they reach one on i386 Linux, and the controls turn red.");
process.exit(bad ? 1 : 0);
