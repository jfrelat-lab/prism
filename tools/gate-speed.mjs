// gate-speed.mjs — PRISM's run time against native clang, kernel by kernel, held to a ratchet.
//
// A month-long 3x regression (M in V8's dictionary mode, e5e2973 to fa70b81) went unseen because
// nothing measured speed. This measures it in the one unit that travels between machines: PRISM's
// run time OVER clang -O2's on the same host, same source, same argument, both best of --runs. Run time only:
// PRISM's compile is not in the number.
//
// The kernels are The Computer Language Benchmarks Game's C programs (corpus/bench, as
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
// regression itself), loaded through a module hook, must fail the gate on a loop kernel.
//
//   node tools/gate-speed.mjs [--only=nbody,fasta] [--runs=3] [--write[=reset]] [--no-controls]
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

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
  { id: 'nbody', arg: '5000000', c: 'nbody/nbody.gcc' },
  { id: 'spectralnorm', arg: '2000', c: 'spectralnorm/spectralnorm.gcc-8.gcc' },
  { id: 'fannkuchredux', arg: '10', c: 'fannkuchredux/fannkuchredux.gcc' },
  { id: 'mandelbrot', arg: '2000', c: 'mandelbrot/mandelbrot.gcc-8.gcc' },
  { id: 'binarytrees', arg: '16', c: 'binarytrees/binarytrees.gcc' },
  { id: 'fasta', arg: '2500000', c: 'fasta/fasta.gcc' },
];
const KERNELS = ['fannkuchredux', 'nbody', 'spectralnorm', 'mandelbrot', 'binarytrees', 'fasta'];

if (!existsSync(SRC)) { console.log(`SKIP: no ${SRC} (the Benchmarks Game sources)`); process.exit(77); }
mkdirSync(join(WORK, 'compat'), { recursive: true });
writeFileSync(join(WORK, 'compat', 'malloc.h'), '#include <stdlib.h>\n#include <malloc/malloc.h>\n');

const sha = (b) => createHash('sha256').update(b).digest('hex').slice(0, 16);
const sh = (cmd) => spawnSync('sh', ['-c', cmd], { encoding: 'buffer', maxBuffer: 1 << 28 });
const bestOf = (fn) => { let b = null; for (let k = 0; k < RUNS; k++) { const r = fn(); if (!r.ok) return r; if (!b || r.ms < b.ms) b = r; } return b; };

function native(p) {
  const exe = join(WORK, `${p.id}-native`);
  const c = sh(`clang -O2 -w -x c -I${join(WORK, 'compat')} -o ${exe} ${join(SRC, p.c)} -lm 2>&1`);
  if (c.status !== 0) return { ok: false, error: String(c.stdout).split('\n')[0] };
  return bestOf(() => {
    const t0 = performance.now(), r = sh(`${exe} ${p.arg}`), ms = performance.now() - t0;
    return r.status === 0 ? { ok: true, ms, out: sha(r.stdout) } : { ok: false, error: `exit ${r.status}` };
  });
}

/** bench-compare's own child (--prism-one): one compile and one run in a fresh process. */
function prism(p, hook = null) {
  return bestOf(() => {
    const r = spawnSync(process.execPath, [...(hook ? ['--import', pathToFileURL(hook).href] : []), BENCH, '--prism-one', join(SRC, p.c), 'c', p.arg],
      { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 600000 });
    try { const j = JSON.parse(r.stdout); return j.ok ? { ok: true, ms: j.runMs, out: j.stdout } : j; } catch { return { ok: false, error: (r.stderr || `exit ${r.status}`).split('\n')[0] }; }
  });
}

const only = val('only')?.split(',');
const kernels = KERNELS.filter((k) => !only || only.includes(k)).map((k) => PROGRAMS.find((p) => p.id === k));
const golden = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : { ratios: {} };
const measured = {};
let bad = 0;

console.log(`PRISM run time over clang -O2, best of ${RUNS}, tolerance ${TOLERANCE * 100}%\n`);
for (const p of kernels) {
  const n = native(p), j = prism(p);
  if (!n.ok || !j.ok) { console.log(`FAIL ${p.id}: ${n.error ?? j.error}`); bad++; continue; }
  // Native prints its stdout through a pipe as bytes; the --prism-one child hashes the same bytes.
  if (n.out !== j.out) { console.log(`FAIL ${p.id}: PRISM's output differs from native's -- its time is not a comparison`); bad++; continue; }
  const ratio = j.ms / n.ms;
  measured[p.id] = { ratio: +ratio.toFixed(2), prismMs: Math.round(j.ms), nativeMs: Math.round(n.ms) };
  const g = golden.ratios[p.id]?.ratio;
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
  const p = PROGRAMS.find((x) => x.id === 'spectralnorm');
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
      const n = native(p), j = prism(p, hook);
      const g = golden.ratios[p.id]?.ratio ?? measured[p.id]?.ratio;
      const ratio = j.ok && n.ok ? j.ms / n.ms : null;
      const red = ratio === null || !g || ratio > g * (1 + TOLERANCE);
      console.log(`${red ? 'ok  ' : 'FAIL'} control "M in dictionary mode" makes ${p.id} fail (${ratio ? `${ratio.toFixed(2)}x against ${g}x` : j.error ?? n.error})`);
      if (!red) bad++;
    } finally { for (const f of [mutant, loader, hook]) rmSync(f, { force: true }); }
  }
}

console.log(bad ? `\n${bad} check(s) failed` : `\nspeed: ${Object.keys(measured).length} kernels within ${TOLERANCE * 100}% of their pinned ratio${arg('no-controls') ? '' : ', and the control turns red'}`);
process.exit(bad ? 1 : 0);
