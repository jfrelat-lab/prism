// bench-compare.mjs — where PRISM stands: the same C and C++ programs, built and run several ways.
//
//   node tools/bench-compare.mjs [--only=nbody,fasta] [--runs=3] [--docker-runs=1] [--skip=docker-i386,mirage]
//
// The programs are The Computer Language Benchmarks Game's (benchmarksgame-team.pages.debian.net,
// revised BSD), in corpus/bench/benchmarksgame/src -- one C and one C++ variant of each, the plainest
// that is single-threaded and uses no SIMD intrinsics, so every solution compiles the same source.
// The arguments are smaller than the Game's own, so the slow solutions finish: what is compared is
// each solution against the others on the same work, not against the Game's published figures.
//
// With them, the three programs old machines were measured with, when corpus/bench has them: Dhrystone 2.1 and
// Whetstone (netlib) and CoreMark 1.01 (EEMBC). Each does a fixed number of rounds and only the lines that check its
// results are compared, not the speed it prints.
//
// The solutions, each measured on what it is for:
//   native      clang / clang++ -O2 on this host (arm64): the reference.
//   docker-i386 gcc / g++ -O2 in the oracle container, a linux/386 image -- EMULATED on an arm64 host,
//               so it is what running an old x86 binary costs here, not native x86 speed.
//   prism       PRISM in Node: the compile is PRISM's own front end to JavaScript; the run is the
//               emitted JavaScript under V8. Its size is what a static bundle ships (JS + memory image).
//   emscripten  emcc / em++ -O2, run in Node, when emsdk is installed (~/Projects/emsdk).
//   mirage      the i386 executable of gcc / g++ -O2 -static, recompiled to JavaScript by MIRAGE in Node, when it is
//               there (~/Projects/mirage): what having no source costs.
//
// Every run's stdout is hashed: a solution whose output differs from the native one is reported, and
// its time is not a comparison. Times are wall-clock, best of --runs. Results go to
// dist/bench-compare/results.json, with the machine and every toolchain's version.
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname, basename, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { cpus, totalmem } from 'node:os';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SELF = fileURLToPath(import.meta.url);
const SRC = join(ROOT, 'corpus/bench/benchmarksgame/src');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** The programs: the Game's name, the argument used here, and the C and C++ variant files. */
export const PROGRAMS = [
  { id: 'nbody', what: 'double-precision N-body simulation', arg: '5000000', c: 'nbody/nbody.gcc', cpp: 'nbody/nbody.gpp' },
  { id: 'spectralnorm', what: 'eigenvalue by the power method', arg: '2000', c: 'spectralnorm/spectralnorm.gcc-8.gcc', cpp: 'spectralnorm/spectralnorm.gpp' },
  { id: 'fannkuchredux', what: 'indexed access to a tiny integer sequence', arg: '10', c: 'fannkuchredux/fannkuchredux.gcc', cpp: 'fannkuchredux/fannkuchredux.gpp-3.gpp' },
  { id: 'mandelbrot', what: 'Mandelbrot set, a 1-bit bitmap', arg: '2000', c: 'mandelbrot/mandelbrot.gcc-8.gcc', cpp: 'mandelbrot/mandelbrot.gpp-3.gpp' },
  { id: 'binarytrees', what: 'allocate and free many binary trees', arg: '16', c: 'binarytrees/binarytrees.gcc', cpp: 'binarytrees/binarytrees.gpp-2.gpp' },
  { id: 'fasta', what: 'generate and write random DNA sequences', arg: '2500000', c: 'fasta/fasta.gcc', cpp: 'fasta/fasta.gpp' },
  { id: 'dhrystone', what: 'Dhrystone 2.1: records, strings, calls', arg: '', stdin: '5000000\n', c: 'dhry_1.c', dir: 'dhrystone', units: ['dhry_1.c', 'dhry_2.c'],
    defines: { TIME: '1' }, em: { TIMES: '1', HZ: '100' }, std: 'gnu89', keep: /^(Int_|Bool_|Ch_|Arr_|  (Discr|Enum|Int|Str)_|Str_)/, anyStatus: true },
  { id: 'whetstone', what: 'Whetstone: floating point, scalars and calls', arg: '100000', c: 'whetstone.c', dir: 'whetstone', units: ['whetstone.c'],
    // Without PRINTOUT nothing reads the results and clang deletes five of the eight loops. With it, ten lines a run: they are
    // compared, and clang still computes modules 4, 6 and 8 ahead of time, since their inputs are constants.
    defines: { PRINTOUT: '1' },
    keep: /^ *\d+ +\d+ +\d+ /, anyStatus: true },
  { id: 'coremark', what: 'CoreMark 1.01: lists, a matrix, a state machine', arg: '0x0 0x0 0x66 40000 7 1 2000', c: 'core_main.c', dir: 'coremark/coremark-1.01',
    units: ['core_list_join.c', 'core_main.c', 'core_matrix.c', 'core_state.c', 'core_util.c', 'linux/core_portme.c'], include: ['', 'linux'], native: { linux: 'linux64' },
    defines: { FLAGS_STR: '"-O2"', PERFORMANCE_RUN: '1', ITERATIONS: '0' }, keep: /^(seedcrc|\[0\]crc)/ },
];
const BENCH = join(ROOT, 'corpus/bench');
/** The output that is compared: all of it, or the lines that hold a program's results. */
const kept = (p, out) => (p.keep ? String(out).split('\n').filter((l) => p.keep.test(l)).join('\n') : out);
const unitsOf = (p, lang) => (p.units ? p.units.map((u) => join(BENCH, p.dir, u)) : [join(SRC, p[lang])]);
/**
 * What a C compiler's command line says of a program beyond its files. `em`: Dhrystone declares time() as int, which
 * WebAssembly's 64-bit time_t refuses, so Emscripten's build takes its other clock. `native`: CoreMark's port for 64 bits.
 */
const flagsOf = (p, inc = (d) => join(BENCH, p.dir, d)) => [p.std ? `-std=${p.std}` : '', ...(p.include ?? []).map((d) => `-I${inc(d)}`),
  ...Object.entries(p.defines ?? {}).map(([k, v]) => `'-D${k}=${v}'`)].filter(Boolean).join(' ');

// ---- one PRISM build and run, in a process of its own so each starts with a cold JIT
if (process.argv[2] === '--prism-one') {
  const [, , , file, lang, a] = process.argv;
  const p = PROGRAMS.find((x) => x.id === file);         // a program of several files goes by its name
  const { compileProgram, snapshotProgram } = await import('../src/compile.js');
  const { installStdio } = await import('../src/env/stdio.js');
  const { HEADERS } = await import('../src/env/headers.js');
  const resolve = (name) => {
    const own = p && ['', ...(p.include ?? [])].map((d) => join(BENCH, p.dir, d, name)).find((f) => existsSync(f));
    if (own) return { path: own, text: readFileSync(own, 'latin1') };
    const std = HEADERS[name] ?? HEADERS[name.replace(/^.*\//, '')]; return std === undefined ? null : { path: `<${name}>`, text: std };
  };
  const unit = `/bench/${basename(file).replace(/\.(gcc|gpp)$/, lang === 'cpp' ? '.cpp' : '.c')}`;
  const safepoints = process.env.PRISM_SAFEPOINTS === 'true' ? true : process.env.PRISM_SAFEPOINTS || false;
  let out;
  try {
    const t0 = performance.now();
    let snap = null, prog;
    if (lang === 'cpp') {
      /*
       * C++ links a C++ library, and PRISM's is STLport 4.6.2 (corpus/stlport, unmodified) built from
       * its sources with the program, as DOSBox's target links it -- the same src/ units, read from
       * targets/dosbox.json so the list lives in one place. The dialect is PRISM's C++11 subset (the
       * solutions are C++11; native builds them -std=c++17). Its compile time therefore includes
       * STLport's ~35 units, where clang++ links a prebuilt libc++.
       */
      const { buildTarget, loadTarget } = await import('../src/target.js');
      const stl = loadTarget(join(ROOT, 'targets/dosbox.json')).units.list.filter((u) => u.includes('/stlport/'))
        .map((u) => join('corpus', u.replace(/^(\.\.\/)+/, '')));
      const target = {
        name: `bench/${basename(file)}`,
        dir: dirname(file),
        units: { list: [basename(file)] },
        include: [relative(dirname(file), join(ROOT, 'corpus/stlport/STLport-4.6.2/stlport'))],
        generated: stl,
        defines: { _GNU_SOURCE: '1', __linux__: '1' },
        compile: { cxx: { std: 'c++11', compiler: 'gcc3', language: { '*.gpp': 'c++' } }, memory: 512, longDouble: 64, collect: true, safepoints },
        env: ['stdio'],
      };
      prog = buildTarget(target, { root: ROOT }).program;
    } else {
      const units = p ? unitsOf(p, lang).map((f) => ({ file: f, source: readFileSync(f, 'latin1') })) : [{ file: unit, source: readFileSync(file, 'latin1') }];
      prog = compileProgram(units, { resolve, defines: p?.defines ?? {}, memory: 512 * 1024 * 1024, safepoints });
      let at = 0;
      installStdio(prog.M, p?.stdin ? { readChar: () => (at < p.stdin.length ? p.stdin.charCodeAt(at++) : -1) } : {});
    }
    const compileMs = performance.now() - t0;
    try { snap = snapshotProgram(prog); } catch { /* sizes unknown */ }
    const t1 = performance.now();
    const r = prog.run(['bench', ...a.split(' ')]);
    const runMs = performance.now() - t1;
    const js = snap ? Buffer.from(snap.src) : null, img = snap ? Buffer.from(snap.image) : null;
    out = { ok: true, compileMs, runMs, stdout: sha(Buffer.from(String(p ? kept(p, r.stdout) : r.stdout), 'latin1')),
      bytes: js ? js.length + img.length : null, gz: js ? gzipSync(js).length + gzipSync(img).length : null };
  // Relative to the repository: the results are published, and an absolute path names the builder's home.
  } catch (e) { out = { ok: false, error: String(e.message).split('\n')[0].split(`${ROOT}/`).join('').slice(0, 200) }; }
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

const only = arg('only')?.split(',');
const skip = new Set(arg('skip')?.split(',') ?? []);
const RUNS = +(arg('runs') ?? 3);
// The emulated x86 column is ~100x native: one run decides it, and three cost the better part of an hour.
const DOCKER_RUNS = +(arg('docker-runs') ?? 1), MIRAGE_RUNS = Math.min(RUNS, 2);
if (!existsSync(SRC)) { console.error(`no ${SRC}: the Benchmarks Game sources (benchmarksgame-sourcecode.zip) unpacked there`); process.exit(77); }
const WORK = join(ROOT, '.oracle', 'bench-compare');
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
// The Game's C is written for Linux: <malloc.h> is glibc's, and macOS keeps it as <malloc/malloc.h>. A
// header of that name for the native build only -- a platform's missing header, not an edit to a program.
mkdirSync(join(WORK, 'compat'), { recursive: true });
writeFileSync(join(WORK, 'compat', 'malloc.h'), '#include <stdlib.h>\n#include <malloc/malloc.h>\n');
// Emscripten writes CommonJS, and the repository's package.json says ES modules: this directory says otherwise.
writeFileSync(join(WORK, 'package.json'), '{ "type": "commonjs" }\n');

const run = (cmd, opts = {}) => spawnSync('sh', ['-c', cmd], { encoding: 'buffer', maxBuffer: 1 << 28, ...opts });
const input = (p) => { if (!p.stdin) return ''; const f = join(WORK, `${p.id}.in`); writeFileSync(f, p.stdin); return ` < ${f}`; };
const fine = (p, status) => status === 0 || !!p.anyStatus;
const best = (fn, runs = RUNS) => { let b = null; for (let k = 0; k < runs; k++) { const r = fn(); if (!r.ok) return r; if (!b || r.runMs < b.runMs) b = r; } return b; };
const timed = (cmd) => { const t0 = performance.now(); const r = run(cmd); return { r, ms: performance.now() - t0 }; };

/** One native-style solution: a compile command and a run command, timed from here. */
function solutionNative(p, lang, file) {
  const exe = join(WORK, `${p.id}-${lang}-native`);
  for (const [a, b] of Object.entries(p.native ?? {})) {
    file = file.replace(`/${a}/`, `/${b}/`);
    p = { ...p, include: p.include.map((d) => (d === a ? b : d)) };
  }
  const cc = lang === 'cpp' ? `clang++ -O2 -std=c++17 -w -x c++` : `clang -O2 -w -x c`, stdin = input(p);
  const c = timed(`${cc} -I${join(WORK, 'compat')} ${flagsOf(p)} -o ${exe} ${file} -lm 2>&1`);
  if (c.r.status !== 0) return { ok: false, error: String(c.r.stdout).split('\n')[0] };
  const size = statSync(exe).size, gz = gzipSync(readFileSync(exe)).length;
  return best(() => {
    const t = timed(`${exe} ${p.arg}${stdin}`);
    return fine(p, t.r.status) ? { ok: true, compileMs: c.ms, runMs: t.ms, bytes: size, gz, stdout: sha(kept(p, t.r.stdout)) } : { ok: false, error: `exit ${t.r.status}` };
  });
}

const ms = (cmd) => `s=$(date +%s%N); ${cmd}; e=$?; t=$(date +%s%N); echo "@@ $e $(( (t - s) / 1000 ))" >&2`;
/** gcc -O2 in the linux/386 container, timed there: { exe, compileMs, bytes, gz } or { error }. The sources go in a directory of their own. */
function build386(p, lang, name, extra) {
  const dir = join(WORK, name), units = unitsOf(p, lang);
  mkdirSync(dir, { recursive: true });
  if (p.units) for (const d of ['', ...(p.include ?? [])]) {
    mkdirSync(join(dir, d), { recursive: true });
    for (const f of readdirSync(join(BENCH, p.dir, d))) if (/\.[ch]$/.test(f)) writeFileSync(join(dir, d, f), readFileSync(join(BENCH, p.dir, d, f)));
  } else writeFileSync(join(dir, `bench.${lang === 'cpp' ? 'cpp' : 'c'}`), readFileSync(units[0]));
  const files = p.units ? p.units.join(' ') : `bench.${lang === 'cpp' ? 'cpp' : 'c'}`;
  const cc = lang === 'cpp' ? 'g++ -O2 -std=gnu++17 -w' : 'gcc -O2 -w';
  const c = DOCKER.sh(`cd bench-compare/${name} && ${ms(`${cc} ${extra} ${flagsOf(p, (d) => `./${d}`)} -o ../${name}.i386 ${files} -lm`)}`, { timeout: 600000 });
  const m = c.stderr.match(/@@ (\d+) (\d+)/);
  if (!m || m[1] !== '0') return { error: (c.stdout + c.stderr).split('\n')[0] };
  const exe = join(WORK, `${name}.i386`);
  return { exe, compileMs: +m[2] / 1000, bytes: statSync(exe).size, gz: gzipSync(readFileSync(exe)).length };
}

/** gcc in the linux/386 container: compile and run timed INSIDE it, so docker exec's own cost is left out. */
function solutionDocker(p, lang) {
  const name = `${p.id}-${lang}`, { error, exe, ...built } = build386(p, lang, name, '');
  if (error) return { ok: false, error };
  const stdin = input(p) && ` < ${p.id}.in`;
  return best(() => {
    const r = DOCKER.sh(`cd bench-compare && ${ms(`./${name}.i386 ${p.arg}${stdin} > ${name}.out`)}`, { timeout: 1800000 });
    const m = r.stderr.match(/@@ (\d+) (\d+)/);
    if (!m || !fine(p, +m[1])) return { ok: false, error: `exit ${m?.[1] ?? '?'}` };
    return { ok: true, ...built, runMs: +m[2] / 1000, stdout: sha(kept(p, readFileSync(join(WORK, `${name}.out`)))) };
  }, DOCKER_RUNS);
}

/** The same compiler's static executable under MIRAGE, timed inside the process: Node's start and MIRAGE's own load are left out. */
const MIRAGE = join(process.env.HOME, 'Projects/mirage');
function solutionMirage(p, lang) {
  const name = `${p.id}-${lang}-static`, { error, exe, ...built } = build386(p, lang, name, '-static');
  if (error) return { ok: false, error };
  const stdin = input(p) || ' < /dev/null', out = join(WORK, `${name}.mirage`);
  return best(() => {
    const r = run(`node ${join(ROOT, 'tools/bench/mirage-run.mjs')} ${exe} ${out} ${p.arg}${stdin}`);
    const m = String(r.stderr).match(/@@ (\d+) (\d+)$/m);
    if (!m || !fine(p, +m[1])) return { ok: false, error: String(r.stderr).trim().split('\n').at(-1).slice(0, 200) };
    return { ok: true, ...built, runMs: +m[2] / 1000, stdout: sha(kept(p, readFileSync(out))) };
  }, MIRAGE_RUNS);
}

function solutionPrism(p, lang, file) {
  if (p.units) file = p.id;
  return best(() => {
    // The build cache off: a cached C++ build would time loading a snapshot, not compiling.
    const r = spawnSync('node', ['--stack-size=7000', SELF, '--prism-one', file, lang, p.arg], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 1800000, env: { ...process.env, PRISM_BUILD_CACHE: '0' } });
    try { return JSON.parse(r.stdout); } catch { return { ok: false, error: (r.stderr || r.stdout || `exit ${r.status}`).split('\n')[0] }; }
  });
}

const EMSDK = join(process.env.HOME, 'Projects/emsdk');
const EMCC = join(EMSDK, 'upstream/emscripten/emcc');
// emsdk wants Python 3.10 or later, which macOS does not ship: Homebrew's, when it is there.
if (!process.env.EMSDK_PYTHON && existsSync('/opt/homebrew/opt/python@3.12/bin/python3.12')) process.env.EMSDK_PYTHON = '/opt/homebrew/opt/python@3.12/bin/python3.12';
function solutionEmscripten(p, lang, file) {
  const js = join(WORK, `${p.id}-${lang}-em.js`), wasm = js.replace(/\.js$/, '.wasm'), stdin = input(p);
  const cc = lang === 'cpp' ? `${EMCC.replace(/emcc$/, 'em++')} -std=c++17 -x c++` : `${EMCC} -x c`;
  const c = timed(`${cc} -O2 -w -sALLOW_MEMORY_GROWTH -sENVIRONMENT=node -sEXIT_RUNTIME=1 --pre-js ${join(ROOT, 'tools/bench/em-stdout.js')} ${flagsOf({ ...p, defines: p.em ?? p.defines })} -o ${js} ${file} 2>&1`);
  if (c.r.status !== 0) return { ok: false, error: String(c.r.stdout).split('\n').find((l) => /error/.test(l)) ?? 'compile failed' };
  const size = statSync(js).size + (existsSync(wasm) ? statSync(wasm).size : 0);
  const gz = gzipSync(readFileSync(js)).length + (existsSync(wasm) ? gzipSync(readFileSync(wasm)).length : 0);
  return best(() => {
    const t = timed(`node ${js} ${p.arg}${stdin}`);
    return fine(p, t.r.status) ? { ok: true, compileMs: c.ms, runMs: t.ms, bytes: size, gz, stdout: sha(kept(p, t.r.stdout)) } : { ok: false, error: `exit ${t.r.status}` };
  });
}

let DOCKER = null;
const SOLUTIONS = [
  ['native', solutionNative],
  ['docker-i386', solutionDocker],
  ['prism', solutionPrism],
  ['emscripten', solutionEmscripten],
  ['mirage', solutionMirage],
].filter(([n]) => !skip.has(n))
  .filter(([n]) => (n !== 'emscripten' || existsSync(EMCC)) && (n !== 'mirage' || existsSync(MIRAGE)));
if (SOLUTIONS.some(([n]) => n === 'docker-i386' || n === 'mirage')) DOCKER = await import('./oracle.mjs');

const version = (cmd) => String(run(cmd).stdout).split('\n')[0].trim();
const env = {
  date: new Date().toISOString(),
  host: `${String(run('sysctl -n machdep.cpu.brand_string').stdout).trim() || cpus()[0]?.model}, ${cpus().length} cores, ${Math.round(totalmem() / 2 ** 30)} GiB`,
  node: process.version,
  native: version('clang --version'),
  'docker-i386': DOCKER ? DOCKER.sh('gcc --version | head -1').stdout.trim() + ' (linux/386, emulated)' : null,
  prism: version(`git -C ${ROOT} log -1 --format='%h %ad' --date=short`),
  emscripten: existsSync(EMCC) ? version(`${EMCC} --version`) : null,
  mirage: existsSync(MIRAGE) ? version(`git -C ${MIRAGE} log -1 --format='%h %ad' --date=short`) : null,
};
/*
 * PRISM's RUNTIME, which its bundles do not include: the page loads it once for every program, where
 * an Emscripten .js carries its own. Measured as all of src/ and the worker, each file gzipped as a
 * server would send it -- an upper bound, since a page loads the environments its program names.
 */
{
  let bytes = 0, gz = 0, files = 0;
  const walkGz = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) { const q = join(d, f.name); if (f.isDirectory()) walkGz(q); else if (/\.(js|c|h)$/.test(f.name)) { const b = readFileSync(q); bytes += b.length; gz += gzipSync(b).length; files++; } } };
  walkGz(join(ROOT, 'src'));
  for (const f of ['web/worker.js', 'web/endpoints.js']) { const b = readFileSync(join(ROOT, f)); bytes += b.length; gz += gzipSync(b).length; files++; }
  env.prismRuntime = { files, bytes, gz };
}
console.log(Object.entries(env).filter(([, v]) => v && typeof v === 'string').map(([k, v]) => `${k}: ${v}`).join('\n'), '\n');

const results = [];
for (const p of PROGRAMS.filter((x) => !only || only.includes(x.id))) {
  for (const lang of ['c', 'cpp']) {
    if (!p[lang] || !unitsOf(p, lang).every((f) => existsSync(f))) continue;
    const file = unitsOf(p, lang).join(' ');              // every path here is the repository's own: no spaces
    const row = { program: p.id, what: p.what, lang, source: p[lang], arg: p.arg, solutions: {} };
    for (const [name, fn] of SOLUTIONS) {
      const r = fn(p, lang, file);
      row.solutions[name] = r;
      process.stdout.write(`${p.id.padEnd(14)} ${lang.padEnd(4)} ${name.padEnd(12)} ${r.ok ? `compile ${r.compileMs.toFixed(0).padStart(6)} ms  run ${r.runMs.toFixed(0).padStart(7)} ms  ${r.bytes ? `${(r.bytes / 1024).toFixed(0)} KiB` : ''}` : `-- ${r.error}`}\n`);
    }
    results.push(row);
  }
}
const OUT = join(ROOT, 'dist/bench-compare');
mkdirSync(OUT, { recursive: true });
// --only and --skip re-measure part of the table: what this run measured replaces the same program,
// language and solution in the results already there, and the rest is kept.
let all = results;
if ((only || arg('skip')) && existsSync(join(OUT, 'results.json'))) {
  const prev = JSON.parse(readFileSync(join(OUT, 'results.json'), 'utf8')), before = prev.results ?? [];
  // A skipped solution's version line stays the one it was measured with.
  for (const [k, v] of Object.entries(prev.env ?? {})) if (env[k] == null || skip.has(k)) env[k] = v;
  const key = (r) => `${r.program}/${r.lang}`, fresh = new Map(results.map((r) => [key(r), r]));
  all = [...before.filter((r) => !fresh.has(key(r))), ...before.filter((r) => fresh.has(key(r))).map((r) => {
    const n = fresh.get(key(r)); fresh.delete(key(r)); return { ...n, solutions: { ...r.solutions, ...n.solutions } };
  }), ...fresh.values()]
    .sort((a, b) => PROGRAMS.findIndex((p) => p.id === a.program) - PROGRAMS.findIndex((p) => p.id === b.program) || a.lang.localeCompare(b.lang));
}
// Compared with native's output once the table is whole: a solution kept from an earlier run is checked too.
for (const row of all) {
  const ref = row.solutions.native?.stdout;
  for (const [name, r] of Object.entries(row.solutions)) {
    delete r.sameOutput;
    if (r.ok && ref && r.stdout !== ref) { r.sameOutput = false; console.log(`   ⚠ ${row.program} ${row.lang} ${name}'s output differs from native: its time is not a comparison`); }
  }
}
writeFileSync(join(OUT, 'results.json'), JSON.stringify({ env, runs: RUNS, dockerRuns: DOCKER_RUNS, results: all }, null, 1));
console.log(`\n${join(OUT, 'results.json')}`);
