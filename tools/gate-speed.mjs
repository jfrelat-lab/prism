// gate-speed.mjs — PRISM's run time against native clang, kernel by kernel, held to a ratchet.
//
// A month-long 3x regression (M in V8's dictionary mode, e5e2973 to fa70b81) went unseen because
// nothing measured speed. This measures it in the one unit that travels between machines: PRISM's
// run time OVER clang -O2's on the same host, same source, same argument, both best of --runs. Run time only:
// PRISM's compile is not in the number.
//
// The kernels: MAME 0.5's Z80 core on tools/bench.mjs's synthetic program (20 M instructions; bench.mjs
// times both sides itself), and The Computer Language Benchmarks Game's C programs (corpus/bench, as
// tools/bench-compare.mjs uses them): four that are the program's own code (fannkuch, nbody,
// spectralnorm, mandelbrot), binarytrees for malloc/free through the runtime object, fasta for stdio.
// Each PRISM run is a process of its own (a cold JIT), and its output must hash as native's.
//
// The golden (goldens/speed.json) holds each kernel's ratio. A ratio above golden x (1 + TOLERANCE)
// fails; one below golden x (1 - TOLERANCE) is reported as a gain to pin with --write, which only ever
// LOWERS a ratio (a ratchet) unless --write=reset. The tolerance is for timing noise on a laptop and is
// deliberately loose: what this exists to catch is 1.5x and worse, not 5%.
//
// Red control: src/runtime/runtime.js with its `get x86()` put back in makeMachine's literal (the
// regression itself), loaded through a module hook, must fail the gate on the Z80 kernel.
//
//   node tools/gate-speed.mjs [--only=nbody,fasta] [--runs=3] [--write[=reset]] [--no-controls]
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { loadavg, cpus } from 'node:os';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BENCH = join(ROOT, 'tools', 'bench-compare.mjs');
const SRC = join(ROOT, 'corpus', 'bench', 'benchmarksgame', 'src');
const GOLDEN = join(ROOT, 'goldens', 'speed.json');
const WORK = join(ROOT, '.oracle', 'gate-speed');
const TOLERANCE = 0.25;
const arg = (k) => process.argv.find((a) => a === `--${k}` || a.startsWith(`--${k}=`));
const val = (k) => arg(k)?.split('=')[1];
const RUNS = +(val('runs') ?? 3);
// bench-compare.mjs runs its whole comparison when imported, so its table is not imported: these rows
// are its own (same files, same arguments).
const PROGRAMS = [
  { id: 'z80' },   // tools/bench.mjs --synthetic: MAME 0.5's Z80 core, 20 M instructions
  { id: 'nbody', arg: '5000000', c: 'nbody/nbody.gcc' },
  { id: 'spectralnorm', arg: '2000', c: 'spectralnorm/spectralnorm.gcc-8.gcc' },
  { id: 'fannkuchredux', arg: '10', c: 'fannkuchredux/fannkuchredux.gcc' },
  { id: 'mandelbrot', arg: '2000', c: 'mandelbrot/mandelbrot.gcc-8.gcc' },
  { id: 'binarytrees', arg: '16', c: 'binarytrees/binarytrees.gcc' },
  { id: 'fasta', arg: '2500000', c: 'fasta/fasta.gcc' },
];
const KERNELS = ['z80', 'fannkuchredux', 'nbody', 'spectralnorm', 'mandelbrot', 'binarytrees', 'fasta'];

if (!existsSync(SRC)) { console.log(`SKIP: no ${SRC} (the Benchmarks Game sources)`); process.exit(77); }
mkdirSync(join(WORK, 'compat'), { recursive: true });
writeFileSync(join(WORK, 'compat', 'malloc.h'), '#include <stdlib.h>\n#include <malloc/malloc.h>\n');

const sha = (b) => createHash('sha256').update(b).digest('hex').slice(0, 16);
const sh = (cmd) => spawnSync('sh', ['-c', cmd], { encoding: 'buffer', maxBuffer: 1 << 28 });
/*
 * Native and PRISM runs are INTERLEAVED, round by round, and each side keeps its best: a burst of load
 * from another process then hits both sides alike instead of one. A kernel over its limit is measured
 * again, with twice the rounds, before it fails -- a laptop shared with other work is the normal case.
 */
function nativeBuild(p) {
  const exe = join(WORK, `${p.id}-native`);
  const c = sh(`clang -O2 -w -x c -I${join(WORK, 'compat')} -o ${exe} ${join(SRC, p.c)} -lm 2>&1`);
  return c.status === 0 ? { ok: true, exe } : { ok: false, error: String(c.stdout).split('\n')[0] };
}
function nativeOnce(p, exe) {
  const t0 = performance.now(), r = sh(`${exe} ${p.arg}`), ms = performance.now() - t0;
  return r.status === 0 ? { ok: true, ms, out: sha(r.stdout) } : { ok: false, error: `exit ${r.status}` };
}
/** bench-compare's own child (--prism-one): one compile and one run in a fresh process. */
function prismOnce(p, hook = null) {
  const r = spawnSync(process.execPath, [...(hook ? ['--import', pathToFileURL(hook).href] : []), BENCH, '--prism-one', join(SRC, p.c), 'c', p.arg],
    { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000 });
  try { const j = JSON.parse(r.stdout); return j.ok ? { ok: true, ms: j.runMs, out: j.stdout } : j; } catch { return { ok: false, error: (r.stderr || `exit ${r.status}`).split('\n')[0] }; }
}
/** tools/bench.mjs's synthetic Z80 workload: one run times both sides (native best of 3, self-timed). */
function z80Once(hook = null) {
  const r = spawnSync(process.execPath, ['--stack-size=7000', ...(hook ? ['--import', pathToFileURL(hook).href] : []), join(ROOT, 'tools', 'bench.mjs'),
    '--synthetic', '--skip-gcc', '--json', '--steps=20000000'], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000 });
  try {
    const j = JSON.parse(r.stdout);
    if (!j.native) return { ok: false, error: 'no native leg (clang)' };
    return { ok: true, prism: { ok: true, ms: j.prism.runMs, out: j.prism.out }, native: { ok: true, ms: j.native.runMs, out: j.native.out } };
  } catch { return { ok: false, error: (r.stderr || `exit ${r.status}`).split('\n')[0] }; }
}
/** Best native and best PRISM time over `rounds` interleaved rounds. */
function measure(p, rounds, hook = null) {
  let n = null, j = null;
  const keep = (best, r) => (!best || r.ms < best.ms ? r : best);
  const built = p.id === 'z80' ? { ok: true } : nativeBuild(p);
  if (!built.ok) return { error: built.error };
  for (let k = 0; k < rounds; k++) {
    if (p.id === 'z80') {
      const z = z80Once(hook);
      if (!z.ok) return { error: z.error };
      n = keep(n, z.native); j = keep(j, z.prism);
    } else {
      const a = nativeOnce(p, built.exe); if (!a.ok) return { error: a.error };
      const b = prismOnce(p, hook); if (!b.ok) return { error: b.error };
      n = keep(n, a); j = keep(j, b);
    }
  }
  return { n, j };
}

const only = val('only')?.split(',');
const kernels = KERNELS.filter((k) => !only || only.includes(k)).map((k) => PROGRAMS.find((p) => p.id === k));
const golden = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : { ratios: {} };
const measured = {};
let bad = 0;

const load = loadavg()[0], cores = cpus().length;
console.log(`PRISM run time over clang -O2, best of ${RUNS} interleaved rounds, tolerance ${TOLERANCE * 100}%`);
console.log(`load average ${load.toFixed(1)} on ${cores} cores${load > cores / 2 ? ' -- a loaded machine: ratios are noisier, and a failure is re-measured once' : ''}\n`);
for (const p of kernels) {
  const g = golden.ratios[p.id]?.ratio;
  let m = measure(p, RUNS);
  if (!m.error && g !== undefined && m.j.ms / m.n.ms > g * (1 + TOLERANCE)) {
    console.log(`  ${p.id}: ${(m.j.ms / m.n.ms).toFixed(2)}x, over its limit -- measured again with ${2 * RUNS} rounds`);
    m = measure(p, 2 * RUNS);
  }
  if (m.error) { console.log(`FAIL ${p.id}: ${m.error}`); bad++; continue; }
  const { n, j } = m;
  // Native prints its stdout through a pipe as bytes; the --prism-one child hashes the same bytes.
  if (n.out !== j.out) { console.log(`FAIL ${p.id}: PRISM's output differs from native's -- its time is not a comparison`); bad++; continue; }
  const ratio = j.ms / n.ms;
  measured[p.id] = { ratio: +ratio.toFixed(2), prismMs: Math.round(j.ms), nativeMs: Math.round(n.ms) };
  const line = `${p.id.padEnd(14)} ${String(Math.round(j.ms)).padStart(5)} ms / ${String(Math.round(n.ms)).padStart(4)} ms = ${ratio.toFixed(2)}x${g ? ` (pinned ${g}x)` : ''}`;
  if (g === undefined) { console.log(`${arg('write') ? 'new ' : 'FAIL'} ${line} -- not in the golden`); if (!arg('write')) bad++; }
  else if (ratio > g * (1 + TOLERANCE)) { console.log(`FAIL ${line} -- slower than ${(g * (1 + TOLERANCE)).toFixed(2)}x`); bad++; }
  else if (ratio < g * (1 - TOLERANCE)) console.log(`ok   ${line} -- faster: --write pins it`);
  else console.log(`ok   ${line}`);
}

if (arg('write')) {
  const reset = val('write') === 'reset';
  const ratios = { ...golden.ratios };
  for (const [k, m] of Object.entries(measured)) if (reset || !ratios[k] || m.ratio < ratios[k].ratio) ratios[k] = m;
  writeFileSync(GOLDEN, `${JSON.stringify({ _about: 'tools/gate-speed.mjs: PRISM run time over clang -O2 on the same host, best of 3; a ratchet (only lowered without --write=reset).', host: process.arch, node: process.version, ratios }, null, 1)}\n`);
  console.log(`\nwrote ${GOLDEN}`);
}

if (!arg('no-controls')) {
  console.log('\nred control:');
  // The Z80 core: its opcode handlers are reached through M.fp on every instruction. spectralnorm was the
  // control until c26a48a, when its hot functions stopped declaring a frame and so stopped reading M.
  const p = PROGRAMS.find((x) => x.id === 'z80');
  const real = join(ROOT, 'src', 'runtime', 'runtime.js');
  const mutant = join(ROOT, 'src', 'runtime', '.gate-speed-mutant-runtime.js');
  const loader = join(ROOT, 'src', '.gate-speed-loader.mjs'), hook = join(ROOT, 'src', '.gate-speed-hook.mjs');
  const s = readFileSync(real, 'utf8');
  const m = s.replace('    _x86: null,\n', '    _x86: null,\n    get x86() { return this._x86 ??= makeX86(); },\n');
  if (m === s) { console.log('FAIL control: could not place the getter (the literal changed?)'); bad++; }
  else {
    writeFileSync(mutant, m);
    writeFileSync(loader, `const REAL = ${JSON.stringify(pathToFileURL(real).href)}, MUT = ${JSON.stringify(pathToFileURL(mutant).href)};\nexport async function resolve(s, c, next) { const r = await next(s, c); return r.url === REAL ? { ...r, url: MUT } : r; }\n`);
    writeFileSync(hook, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(loader).href)});\n`);
    try {
      const m = measure(p, RUNS, hook), n = m.n ?? { ok: false, error: m.error }, j = m.j ?? { ok: false, error: m.error };
      const g = golden.ratios[p.id]?.ratio ?? measured[p.id]?.ratio;
      const ratio = m.error ? null : j.ms / n.ms;
      const red = ratio === null || !g || ratio > g * (1 + TOLERANCE);
      console.log(`${red ? 'ok  ' : 'FAIL'} control "M in dictionary mode" makes ${p.id} fail (${ratio ? `${ratio.toFixed(2)}x against ${g}x` : j.error ?? n.error})`);
      if (!red) bad++;
    } finally { for (const f of [mutant, loader, hook]) rmSync(f, { force: true }); }
  }
}

console.log(bad ? `\n${bad} check(s) failed` : `\nspeed: ${Object.keys(measured).length} kernels within ${TOLERANCE * 100}% of their pinned ratio${arg('no-controls') ? '' : ', and the control turns red'}`);
process.exit(bad ? 1 : 0);
