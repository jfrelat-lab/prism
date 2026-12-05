// opt-census.mjs — which of a program's hottest functions V8 optimised, and how big each one is.
//
//   node tools/opt-census.mjs [--top=20] [--max-bytecode=<KB>] -- <tools/build.mjs arguments>
//   node tools/opt-census.mjs -- targets/dosbox.json --run --realclock --seconds=45 --data=<dir> '--args=-conf t.conf'
//
// One run of tools/build.mjs under --cpu-prof and --allow-natives-syntax, with a --hook that records,
// as the process exits, %GetOptimizationStatus of every emitted function and the length of its
// JavaScript. The profile's self time names the hot ones; the table says which of those TurboFan
// compiled and which it left in the interpreter. V8 gives up on a function above
// --max-optimized-bytecode-size (60 KB of bytecode by default) WITHOUT a trace line, so a hot
// function never optimised is the signature of that limit: DOSBox's CPU core, CPython's eval loop.
//
// --max-bytecode=<KB> passes V8 a different limit, to see what a function would gain if it fit.
// --json prints the rows as JSON. Exit status 1 when a top function is not TurboFan-compiled.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const sep = process.argv.indexOf('--');
const own = sep < 0 ? process.argv.slice(2) : process.argv.slice(2, sep);
const buildArgs = sep < 0 ? [] : process.argv.slice(sep + 1);
const val = (k) => own.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const TOP = +(val('top') ?? 20);
const maxKB = val('max-bytecode');
if (!buildArgs.length) { console.error('usage: node tools/opt-census.mjs [--top=N] [--max-bytecode=KB] [--json] -- <build.mjs arguments>'); process.exit(2); }

// V8's OptimizationStatus bits (src/runtime/runtime-test.cc), as node 22 reports them.
const ST = { optimized: 1 << 4, turbofan: 1 << 6, interpreted: 1 << 7, baseline: 1 << 15 };
const tier = (s) => (s & ST.turbofan ? 'TurboFan' : s & ST.baseline ? 'Sparkplug' : s & ST.interpreted ? 'interpreter' : s & 1 ? 'not compiled' : '?');

const dir = mkdtempSync(join(tmpdir(), 'opt-census-'));
const dump = join(dir, 'status.json'), hook = join(dir, 'hook.mjs');
writeFileSync(hook, `
import { writeFileSync } from 'node:fs';
const status = new Function('f', 'return %GetOptimizationStatus(f)');
export default function (program) {
  process.on('exit', () => {
    const out = {};
    for (const [name, f] of Object.entries(program.F)) if (typeof f === 'function') out[f.name || name] = [status(f), Function.prototype.toString.call(f).length];
    writeFileSync(${JSON.stringify(dump)}, JSON.stringify(out));
  });
}
`);
const r = spawnSync(process.execPath, ['--allow-natives-syntax', '--stack-size=7000', '--cpu-prof', `--cpu-prof-dir=${dir}`,
  ...(maxKB ? [`--max-optimized-bytecode-size=${maxKB * 1024}`] : []),
  join(ROOT, 'tools', 'build.mjs'), ...buildArgs, `--hook=${hook}`], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
const tail = (r.stdout + r.stderr).trim().split('\n').filter((l) => /frames|exit|STOPPED|error/i.test(l)).slice(-2);

let status, prof;
try { status = JSON.parse(readFileSync(dump, 'utf8')); } catch { console.error(`no status dump: the run did not reach exit\n${(r.stderr || r.stdout).slice(-1500)}`); process.exit(2); }
try { prof = JSON.parse(readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith('.cpuprofile'))), 'utf8')); } catch { console.error('no CPU profile'); process.exit(2); }
rmSync(dir, { recursive: true, force: true });

// Self time per function name, over the emitted functions only (the compiler's own work is not the program's).
const byId = new Map(prof.nodes.map((n) => [n.id, n.callFrame.functionName]));
const self = new Map();
let total = 0;
prof.samples.forEach((id, i) => { const us = prof.timeDeltas[i] ?? 0; total += us; const k = byId.get(id); if (k in status) self.set(k, (self.get(k) ?? 0) + us); });
const emitted = [...self.values()].reduce((a, b) => a + b, 0);
const rows = [...self].sort((a, b) => b[1] - a[1]).slice(0, TOP).map(([name, us]) => ({
  name, pct: +(100 * us / total).toFixed(1), tier: tier(status[name][0]), jsKB: +(status[name][1] / 1024).toFixed(1),
}));

if (own.includes('--json')) console.log(JSON.stringify({ run: tail, totalS: total / 1e6, emittedPct: 100 * emitted / total, rows }));
else {
  for (const l of tail) console.log(l);
  console.log(`profile ${(total / 1e6).toFixed(1)} s, ${(100 * emitted / total).toFixed(0)}% in emitted code${maxKB ? `; --max-optimized-bytecode-size=${maxKB} KB` : ''}\n`);
  console.log(`${'self'.padStart(6)}  ${'tier'.padEnd(12)} ${'JS KB'.padStart(7)}  function`);
  for (const x of rows) console.log(`${(x.pct.toFixed(1) + '%').padStart(6)}  ${x.tier.padEnd(12)} ${x.jsKB.toFixed(1).padStart(7)}  ${x.name}`);
}
const cold = rows.filter((x) => x.pct >= 1 && x.tier !== 'TurboFan');
if (!own.includes('--json')) console.log(cold.length ? `\n${cold.length} function(s) with >= 1% self time not compiled by TurboFan` : '\nevery function with >= 1% self time is TurboFan-compiled');
process.exit(cold.length ? 1 : 0);
