// gate-optstatus.mjs — the functions an interpreter spends its life in are compiled by TurboFan.
//
//   node tools/gate-optstatus.mjs [--selftest] [--only=dosbox|blender]
//
// V8 does not optimise a function above --max-optimized-bytecode-size (60 KB of bytecode), and it says
// nothing when it declines: an emulator's or an interpreter's dispatch function is exactly that size,
// and it runs in Sparkplug, many times slower, with every gate still green (tools/opt-census.mjs found
// DOSBox's CPU core there: 30 frames of tube.com in 45 s, 631 once src/backend/outline.js moved its
// switch's arms out). This gate holds the fix.
//
// THE CLAIM: after a run of the workload, each named function has V8's TurboFan bit
// (%GetOptimizationStatus, read by a --hook as the process exits):
//   dosbox   DOSBox's CPU_Core_Normal_Run, on tube.com (a 256-byte intro; ~/Projects/mirage/intros/tube.com
//            or PRISM_TUBE), cycles=max, 20 s on the real clock
//   blender  CPython 2.5's PyEval_EvalFrameEx inside Blender 2.49b (blender -b -P tests/optstatus/loop.py):
//            Python runs on the main thread, where the hook sees it. (Blender's render runs in worker
//            threads, out of this hook's sight; CPython alone has no build in the repository.)
// RED CONTROLS (--selftest): the same runs with --max-optimized-bytecode-size=8 KB, and with
// src/backend/outline.js off (PRISM_OUTLINE out of reach), must leave each named function out of
// TurboFan -- the gate sees a function V8 declined.
//
// Long: DOSBox ~1.5 min (build + 20 s), Blender ~3 min (its build is 90 s and 8 GB); --selftest doubles it.
// SKIPS a workload whose corpus or data is absent.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SELFTEST = process.argv.includes('--selftest');
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const TURBOFAN = 1 << 6;

const dir = mkdtempSync(join(tmpdir(), 'gate-optstatus-'));
const WORKLOADS = [
  {
    name: 'dosbox',
    fns: ['_Z19CPU_Core_Normal_Runv'],
    ready() {
      const tube = process.env.PRISM_TUBE ?? join(homedir(), 'Projects', 'mirage', 'intros', 'tube.com');
      if (!existsSync(join(ROOT, 'corpus', 'dosbox'))) return 'no corpus/dosbox';
      if (!existsSync(tube)) return `no ${tube} (PRISM_TUBE)`;
      copyFileSync(tube, join(dir, 'TUBE.COM'));
      writeFileSync(join(dir, 't.conf'), '[cpu]\ncycles=max\n[autoexec]\nmount c .\nc:\nTUBE.COM\n');
      return null;
    },
    node: ['--stack-size=7000'],
    argv: () => [join(ROOT, 'tools', 'build.mjs'), 'targets/dosbox.json', '--run', '--realclock', '--seconds=20', `--data=${dir}`, '--args=-conf t.conf'],
  },
  {
    name: 'blender',
    fns: ['PyEval_EvalFrameEx'],
    ready: () => (existsSync(join(ROOT, 'corpus', 'blender-2.49b')) ? null : 'no corpus/blender-2.49b'),
    node: ['--stack-size=7000', '--max-old-space-size=8192'],
    argv: () => [join(ROOT, 'tools', 'blender.mjs'), '--run', `--file=${join(ROOT, 'tests', 'optstatus', 'loop.py')}:/root/loop.py`, '-b', '/root/B.blend', '-P', '/root/loop.py'],
    expect: /optstatus loop: 2262 primes/,
  },
];

/** One run with the hook: the status and JavaScript size of each named function, and the run's output. */
function run(w, extra = [], env = {}) {
  const dump = join(dir, `${w.name}-status.json`), hook = join(dir, 'hook.mjs');
  rmSync(dump, { force: true });
  writeFileSync(hook, `
import { writeFileSync } from 'node:fs';
const status = new Function('f', 'return %GetOptimizationStatus(f)');
const WANT = ${JSON.stringify(w.fns)};
export default function (program) {
  process.on('exit', () => {
    const out = {};
    for (const [name, f] of Object.entries(program.F)) {
      if (typeof f !== 'function') continue;
      const n = f.name || name;
      if (WANT.includes(n)) out[n] = { status: status(f), kb: Function.prototype.toString.call(f).length / 1024 };
    }
    writeFileSync(${JSON.stringify(dump)}, JSON.stringify(out));
  });
}
`);
  const r = spawnSync(process.execPath, ['--allow-natives-syntax', ...w.node, ...extra, ...w.argv(), `--hook=${hook}`],
    { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  let status = null;
  try { status = JSON.parse(readFileSync(dump, 'utf8')); } catch { /* reported by the caller */ }
  return { status, out: (r.stdout ?? '') + (r.stderr ?? '') };
}

// The controls: V8's limit lowered; and outline.js off (its thresholds out of reach), the state before it.
const CONTROLS = [
  ["with V8's limit at 8 KB", ["--max-optimized-bytecode-size=8192"], {}],
  ["with switch-arm outlining off", [], { PRISM_OUTLINE: "999999999,999999999,999999999" }],
];
let bad = 0, ran = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
try {
  for (const w of WORKLOADS) {
    if (ONLY && w.name !== ONLY) continue;
    const why = w.ready();
    if (why) { console.log(`skip ${w.name}: ${why}`); continue; }
    ran++;
    const t0 = Date.now();
    const r = run(w);
    const secs = ((Date.now() - t0) / 1000).toFixed(0);
    if (!r.status) { check(false, `${w.name}: no status dump -- the run did not reach exit (${r.out.trim().split('\n').slice(-1)[0]})`); continue; }
    if (w.expect) check(w.expect.test(r.out), `${w.name}: the workload did its work${w.expect.test(r.out) ? '' : ` (no ${w.expect} in its output)`}`);
    for (const fn of w.fns) {
      const s = r.status[fn];
      check(s && (s.status & TURBOFAN), `${w.name}: ${fn} ${!s ? 'NOT FOUND among the emitted functions' : s.status & TURBOFAN ? 'is TurboFan-compiled' : `is NOT TurboFan-compiled (status 0x${s.status.toString(16)})`}${s ? `, ${s.kb.toFixed(0)} KB of JavaScript` : ''} (${secs} s)`);
    }
    if (SELFTEST) for (const [label, extra, env] of CONTROLS) {
      const c = run(w, extra, env);
      for (const fn of w.fns) {
        const s = c.status?.[fn];
        const red = !s || !(s.status & TURBOFAN);
        check(red, `control: ${w.name} ${label} -- ${fn} ${!c.status ? 'run failed' : !s ? 'not found' : red ? 'is left out of TurboFan, and this gate sees it' : 'is STILL TurboFan-compiled: the control went unnoticed'}`);
      }
    }
  }
} finally { rmSync(dir, { recursive: true, force: true }); }

if (!ran) { console.log('SKIP: no workload has its corpus and data'); process.exit(77); }
console.log(bad ? `\n${bad} check(s) failed` : '\nthe named functions are compiled by TurboFan');
process.exit(bad ? 1 : 0);
