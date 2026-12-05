// gate-stop.mjs — Stop ends a running program at its next safepoint, and says where (P2b.4).
//
// The page builds every program that names no safepoint mode with 'lean' (src/env/webhost.js
// pageSafepoints) and installs installStopSafepoint: when SLOT.STOP is set, the next safepoint throws
// out of whatever loop is running. The page gives a program 100 ms to answer before it terminates the
// worker (web/live/live.js stop()), so that is the bound held here.
//
// Each case is a loop that nothing else would end, run on this thread while a second thread sets
// SLOT.STOP 200 ms in -- the page's arrangement, Stop arriving from another thread:
//   - a loop that calls nothing (`for (;;) spin++;`)
//   - a wait on memory, in a callee (`while (!flag);`)
//   - a loop that calls (`while (poll()) ;`): a call is not a yield
//   - a counted loop lean exempts, inside a loop that is not
// Checked: it throws the Stop error, within 100 ms of the flag, naming the function it was in, after the
// output the program printed first.
// Red controls: the default handler's refill (1<<30 back edges, uncapped) misses the 100 ms; a build
// without safepoints is never stopped (run in a child, killed after 5 s).
//
//   node tools/gate-stop.mjs
import { spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const { compileProgram } = await import('../src/compile.js');
const { installStdio } = await import('../src/env/stdio.js');
const { installStopSafepoint, STOPPED, SLOT, pageSafepoints } = await import('../src/env/webhost.js');

const CASES = {
  spin: ['main', `static volatile int spin;
int main(void) { printf("spin\\n"); for (;;) spin++; return 0; }`],
  wait: ['wait_flag', `static volatile int flag;
static void wait_flag(void) { while (!flag); }
int main(void) { printf("wait\\n"); wait_flag(); return 0; }`],
  calls: ['main', `static int n;
static int poll(void) { n++; return 1; }
int main(void) { printf("calls\\n"); while (poll()) ; return 0; }`],
  counted: ['main', `static volatile int s;
int main(void) { int i; printf("counted\\n"); for (;;) for (i = 0; i < 1000; i++) s += i; return 0; }`],
};

function build(src, safepoints) {
  const p = compileProgram([{ file: 'stop.c', source: `#include <stdio.h>\n${src}` }], { memory: 4 << 20, safepoints });
  let out = '';
  installStdio(p.M, {});
  const write = p.M.write; p.M.write = (t) => { out += t; return write(t); };
  return { p, output: () => out };
}

/** Run with STOP raised by another thread `afterMs` in; how long after the flag the program left. */
function runStopped(p, refill, afterMs = 200) {
  const ctrl = new Int32Array(new SharedArrayBuffer(4096));
  const state = installStopSafepoint(p, ctrl, refill);
  const raiser = new Worker(`
    const { workerData: { ctrl, slot, ms } } = require('node:worker_threads');
    const t = Date.now(); while (Date.now() - t < ms);
    Atomics.store(ctrl, 64, Math.round(performance.timeOrigin + performance.now()) % 1e9);
    Atomics.store(ctrl, slot, 1);`, { eval: true, workerData: { ctrl, slot: SLOT.STOP, ms: afterMs } });
  let err = null;
  try { p.run(['stop']); } catch (e) { err = e; }
  const leftAt = Math.round(performance.timeOrigin + performance.now()) % 1e9;
  raiser.terminate();
  return { err, site: state.site, latency: leftAt - Atomics.load(ctrl, 64) };
}

// The child of the red control: a build without safepoints, stopped the same way. It never returns.
if (process.argv[2] === '--unstoppable') {
  const { p } = build(CASES.spin[1], false);
  console.log(`sites ${p.mod.safepoints.length}`);
  runStopped(p);
  console.log('returned');
  process.exit(0);
}

let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const mode = pageSafepoints();
check(mode === 'lean', `the page builds a program that names no mode with safepoints '${mode}'`);

for (const [name, [fn, src]] of Object.entries(CASES)) {
  const { p, output } = build(src, mode);
  const r = runStopped(p);
  check(r.err?.message === STOPPED && r.site === fn && r.latency < 100 && output() === `${name}\n`,
    `${name}: ${r.err?.message === STOPPED ? `stopped in ${r.site}() ${r.latency} ms after the flag` : `ended with ${r.err ? r.err.message : 'a return'}`}` +
    `${r.site === fn ? '' : ` -- expected ${fn}()`}${output() === `${name}\n` ? '' : ` -- output ${JSON.stringify(output())}`}`);
}

// Control 1: the default handler's own refill, uncapped.
{
  const { p } = build(CASES.spin[1], mode);
  const r = runStopped(p, 1 << 30);
  check(r.err?.message === STOPPED && r.latency >= 100, `control: with the default refill of 1<<30 back edges, Stop takes ${r.latency} ms, and this gate sees it`);
}
// Control 2: no safepoints, no Stop.
{
  const r = spawnSync(process.execPath, [SELF, '--unstoppable'], { encoding: 'utf8', timeout: 5000 });
  check(r.signal === 'SIGTERM' && /sites 0/.test(r.stdout) && !/returned/.test(r.stdout),
    `control: built without safepoints, the spin is ${r.signal ? `still running after 5 s (killed)` : `ended (${r.stdout.trim()})`}, and this gate sees it`);
}

console.log(bad ? `\n${bad} check(s) failed` : '\nStop ends every loop within 100 ms and names it; the controls turn red');
process.exit(bad ? 1 : 0);
