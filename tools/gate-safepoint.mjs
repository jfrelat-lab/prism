// gate-safepoint.mjs — lean safepoints keep every loop that must yield, and cost little where none must.
//
// `safepoints: 'lean'` (src/backend/emit.js countedFor/countedWhile) drops the per-iteration check
// from loops PROVED to end on their own and charges their trip count once on entry. It is the mode
// meant to be on by default in the page. Held, in three parts:
//
//   (a) Liveness. Loops that wait for the outside world -- `while (!flag);`, `while (key[k]);`, a loop
//       that calls functions and waits on a key, a counted loop inside a wait -- end when the safepoint
//       handler changes memory, and a 2e9-trip counted loop is stopped by a handler that throws before
//       it has run (its entry charge). That is the price of lean, stated: the handler is offered the
//       moment BEFORE a counted loop, not a moment inside it, so a handler that declines then waits
//       for the whole loop (a Stop that arrives mid-loop is seen when it ends). Each case runs in a
//       child process with a hard timeout, so a
//       loop that never yields is a FAIL, not a hang. Both modes, lean and every-edge (true).
//   (b) The rule, shape by shape: what must be exempt is, and what countedFor must refuse (a narrow
//       counter, a bound in memory, `<=` a variable, an `int i; i >= 0u`, a `continue` before a
//       while's step...) keeps its per-iteration check.
//   (c) Cost: best-of-3 run time with lean safepoints over the time without, on fannkuch-redux 10
//       (corpus/bench, SKIP without it) and on an embedded integer kernel.
//
// Red controls: four mutated copies of emit.js (with a compile.js that imports each) must each turn
// one part red: lean instruments nothing (a: hangs), no entry charge (a: the long loop runs), no width
// check (b: `unsigned char` exempted), lean treated as every-edge (c: fannkuch back to ~1.5x).
//
//   node tools/gate-safepoint.mjs [--no-controls]
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);
const FANNKUCH = join(ROOT, 'corpus/bench/benchmarksgame/src/fannkuchredux/fannkuchredux.gcc');
const SPEED_LIMIT = { fannkuch: 1.25, kernel: 1.10 };   // lean / off, best of 3; measured 1.10-1.15 and ~1.0
const STOP_MS = 300;                                      // the 2e9 loop takes seconds when it is not stopped

// ---------------------------------------------------------------- the programs

/* (a) Each sets `done` and returns 0 when its wait ended. The handler's action is named by `act`. */
const LIVE = {
  'flag spin': { act: 'flag', src: 'volatile int flag; int main(void) { while (!flag); return 0; }' },
  'key[] spin': { act: 'key', src: 'volatile unsigned char key[128]; int main(void) { key[1] = 1; while (key[1]); return 0; }' },
  'calls and waits': { act: 'key', src: 'volatile unsigned char key[128]; int mixed;\n' +
    'int key_pressed(int k) { return key[k]; }\nvoid dj_mix(void) { mixed++; }\n' +
    'int main(void) { key[1] = 1; while (key_pressed(1) == 1) dj_mix(); return 0; }' },
  'counted inside a wait': { act: 'flag', src: 'volatile int flag; int s;\n' +
    'int main(void) { int i, n = 50; while (!flag) for (i = 0; i < n; i++) s += i; return 0; }' },
  'long counted loop': { act: 'throw', src: 'int s;\n' +
    'int main(void) { int i, n = 2000000000; for (i = 0; i < n; i++) s += i ^ (s >> 3); return s & 1; }' },
};

/* (b) f() holds one loop. `exempt` says what lean must do with it. */
const SHAPES = [
  ['for i < n (param)', true, 'int f(int n) { int i, s = 0; for (i = 0; i < n; i++) s += i; return s; }'],
  ['for i-- > 0', true, 'int f(int n) { int i, s = 0; for (i = n; i > 0; i--) s += i; return s; }'],
  ['for i < constant, stores through an index', true, 'int a[100]; int f(int n) { int i; for (i = 0; i < 100; i++) a[i] = i + n; return a[n]; }'],
  ['for i <= constant', true, 'int f(int n) { int i, s = 0; for (i = 0; i <= 100; i++) s += i * n; return s; }'],
  ['for i < n && test', true, 'int a[9]; int f(int n) { int i; for (i = 0; i < n && a[i]; ++i); return i; }'],
  ['for unsigned, declared', true, 'int f(unsigned n) { int s = 0; for (unsigned u = 0; u < n; u += 1) s += u; return s; }'],
  ['while (i < n) { ...; i++; }', true, 'int f(int n) { int i = 0, s = 0; while (i < n) { s += i; i++; } return s; }'],
  ['unsigned char i < int', false, 'int f(int n) { unsigned char c; int s = 0; for (c = 0; c < n; c++) s += c; return s; }'],
  ['i <= variable', false, 'int f(int n) { int i, s = 0; for (i = 0; i <= n; i++) s += i; return s; }'],
  ['i <= INT_MAX', false, 'int f(int n) { int i, s = 0; for (i = 0; i <= 0x7fffffff; i++) { s += i; if (s == n) break; } return s; }'],
  ['int i >= 0u', false, 'int f(int n) { int i, s = 0; for (i = n; i >= 0u; i--) { s += i; if (s > 99) break; } return s; }'],
  ['global bound', false, 'int g; int f(int n) { int i, s = 0; for (i = 0; i < g; i++) s += n; return s; }'],
  ['bound in a frame slot', false, 'int h(int *p) { return *p; }\nint f(int n) { int i, s = 0; h(&n); for (i = 0; i < n; i++) s += i; return s; }'],
  ['bound assigned in body', false, 'int f(int n) { int i, s = 0; for (i = 0; i < n; i++) { s += i; if (s > 50) n--; } return s; }'],
  ['counter assigned in body', false, 'int f(int n) { int i, s = 0; for (i = 0; i < n; i++) { s += i; if (s & 1) i--; } return s; }'],
  ['counter address-taken', false, 'int h(int *p) { return *p; }\nint f(int n) { int i, s = 0; for (i = 0; i < n; i++) s += h(&i); return s; }'],
  ['step of two', false, 'int f(int n) { int i, s = 0; for (i = 0; i < n; i += 2) s += i; return s; }'],
  ['i != n', false, 'int f(int n) { int i, s = 0; for (i = 0; i != n; i++) s += i; return s; }'],
  ['64-bit bound', false, 'int f(long long n) { int i, s = 0; for (i = 0; i < n; i++) s += i; return s; }'],
  ['counter shadowed in body', false, 'int f(int n) { int i, s = 0; for (i = 0; i < n; i++) { int i = 2; s += i; } return s; }'],
  ['while with continue', false, 'int f(int n) { int i = 0, s = 0; while (i < n) { s++; if (s & 1) continue; i++; } return s; }'],
  ['while (!flag)', false, 'volatile int flag; int f(int n) { while (!flag) n++; return n; }'],
];

const KERNEL = 'int a[256], b[256], c[256];\nint main(void) { int r, i, j; unsigned s = 0;\n' +
  'for (i = 0; i < 256; i++) { a[i] = i * 7; b[i] = i ^ 91; }\n' +
  'for (r = 0; r < 300000; r++) { for (i = 0; i < 256; i++) c[i] = a[i] * b[(i + r) & 255]; for (j = 0; j < 256; j++) s += c[j] >> (j & 7); }\n' +
  'return (int)(s & 127); }';

// ---------------------------------------------------------------- child: one case, one compiler

if (process.argv[2] === '--child') {
  const [, , , compilePath, part, name, modeArg] = process.argv;
  const mode = modeArg === 'lean' ? 'lean' : modeArg === 'true';
  const { compile, compileProgram } = await import(pathToFileURL(compilePath).href);
  const out = (o) => { process.stdout.write(JSON.stringify(o)); process.exit(0); };
  if (part === 'live') {
    const c = LIVE[name];
    const p = compile(c.src, { safepoints: mode });
    const { M, mod } = p;
    let calls = 0;
    M.spBudget = 1000;
    M.sp_ = () => {
      M.spBudget = 1000;
      if (++calls < 3 && c.act !== "throw") return;  // a wait runs a while before the world changes
      if (c.act === 'flag') mod.dv.setInt32(mod.symbols.get('flag').addr, 1, true);
      if (c.act === 'key') mod.dv.setUint8(mod.symbols.get('key').addr + 1, 0);
      if (c.act === 'throw') throw new Error('__stopped');
    };
    const t = performance.now();
    try { const r = p.run(); out({ ended: true, code: r.code, calls, ms: performance.now() - t }); }
    catch (e) { out({ ended: e.message === '__stopped', stopped: e.message === '__stopped', calls, ms: performance.now() - t }); }
  }
  if (part === 'shape') {
    const [, , src] = SHAPES.find(s => s[0] === name);
    const p = compile(`${src}\nint main(void) { return f(5) & 1; }`, { safepoints: mode });
    out({ edges: (p.src.match(/--M\.spBudget/g) ?? []).length, charges: (p.src.match(/\$spT=/g) ?? []).length });
  }
  if (part === 'speed') {
    const { installStdio } = await import('../src/env/stdio.js');
    const { HEADERS } = await import('../src/env/headers.js');
    const resolve = (n) => { const s = HEADERS[n] ?? HEADERS[n.replace(/^.*\//, '')]; return s === undefined ? null : { path: `<${n}>`, text: s }; };
    const source = name === 'fannkuch' ? readFileSync(FANNKUCH, 'latin1') : KERNEL;
    const p = compileProgram([{ file: `/gate/${name}.c`, source }], { resolve, memory: 16 << 20, safepoints: modeArg === 'off' ? false : mode });
    installStdio(p.M, {});
    const t = performance.now();
    const r = p.run(['bench', '10']);
    out({ ms: performance.now() - t, result: `${r.code}:${String(r.stdout).trim()}` });
  }
}

// ---------------------------------------------------------------- parent

const child = (compilePath, part, name, mode, timeout = 15000) => {
  const r = spawnSync(process.execPath, ['--stack-size=7000', SELF, '--child', compilePath, part, name, mode], { encoding: 'utf8', timeout });
  if (r.error?.code === 'ETIMEDOUT' || r.signal) return { timeout: true };
  try { return JSON.parse(r.stdout); } catch { return { error: (r.stderr || r.stdout).split('\n').slice(0, 3).join(' | ') }; }
};

/** Runs the three parts against one compile.js; returns the number of failed checks per part. */
function suite(compilePath, { quiet = false, parts = ['live', 'shape', 'speed'] } = {}) {
  const fails = { live: 0, shape: 0, speed: 0 };
  const say = (ok, part, what) => { if (!ok) fails[part]++; if (!quiet) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
  if (parts.includes('live')) {
    for (const mode of ['lean', 'true']) {
      for (const name of Object.keys(LIVE)) {
        const r = child(compilePath, 'live', name, mode, name === 'long counted loop' ? 20000 : 10000);
        const long = name === 'long counted loop';
        const ok = !r.timeout && !r.error && r.ended && (!long || (r.stopped && r.ms < STOP_MS));
        say(ok, 'live', `(a) ${mode.padEnd(4)} ${name}: ${r.timeout ? 'never yielded (timeout)' : r.error ?? `${long ? `stopped after ${r.ms?.toFixed(0)} ms` : 'ended'}, ${r.calls} handler calls`}`);
      }
    }
  }
  if (parts.includes('shape')) {
    for (const [name, exempt] of SHAPES) {
      const r = child(compilePath, 'shape', name, 'lean');
      const got = r.error ? null : r.edges === 0 && r.charges === 1;
      say(got === exempt, 'shape', `(b) ${name}: ${r.error ?? (got ? 'exempt (entry charge)' : `${r.edges} per-iteration check(s)`)}${got === exempt ? '' : ` -- expected ${exempt ? 'exempt' : 'checked'}`}`);
      if (!exempt || r.error) continue;
      const t = child(compilePath, 'shape', name, 'true');
      say(t.edges >= 1 && t.charges === 0, 'shape', `    and with safepoints=true it keeps its check (${t.edges})`);
    }
  }
  if (parts.includes('speed')) {
    for (const name of ['fannkuch', 'kernel']) {
      if (name === 'fannkuch' && !existsSync(FANNKUCH)) { if (!quiet) console.log(`SKIP (c) fannkuch: no ${FANNKUCH}`); continue; }
      const best = (mode) => {
        let b = null;
        for (let k = 0; k < 3; k++) { const r = child(compilePath, 'speed', name, mode, 60000); if (r.error || r.timeout) return r; if (!b || r.ms < b.ms) b = r; }
        return b;
      };
      const off = best('off'), lean = best('lean');
      if (off.error || lean.error || off.timeout || lean.timeout) { say(false, 'speed', `(c) ${name}: ${off.error ?? lean.error ?? 'timeout'}`); continue; }
      const ratio = lean.ms / off.ms;
      say(off.result === lean.result, 'speed', `(c) ${name}: the same result with and without safepoints (${lean.result.slice(0, 20)})`);
      say(ratio <= SPEED_LIMIT[name], 'speed', `(c) ${name}: lean ${lean.ms.toFixed(0)} ms / off ${off.ms.toFixed(0)} ms = ${ratio.toFixed(2)}x (limit ${SPEED_LIMIT[name]})`);
    }
  }
  return fails;
}

const real = join(ROOT, 'src', 'compile.js');
const fails = suite(real);
let bad = fails.live + fails.shape + fails.speed;

if (!process.argv.includes('--no-controls')) {
  console.log('\nred controls (mutated emit.js):');
  const emitPath = join(ROOT, 'src', 'backend', 'emit.js');
  const emitSrc = readFileSync(emitPath, 'utf8'), compileSrc = readFileSync(real, 'utf8');
  const MUTANTS = [
    { name: 'lean instruments nothing', part: 'live',
      from: "    if (!this.ctx.safepoints) return '';\n", to: "    if (!this.ctx.safepoints || this.ctx.safepoints === 'lean') return '';\n" },
    { name: 'no entry charge', part: 'live',
      from: '  #precharge(counted) {\n', to: "  #precharge(counted) {\n    if (counted) return '';\n" },
    { name: 'no width check', part: 'shape',
      from: '  if (it.size < intSize || bt.size > it.size) return null;\n', to: '' },
    { name: 'lean treated as every edge', part: 'speed',
      from: '  const st = s.step;\n  if (!s.cond || !st) return null;\n', to: '  return null;\n' },
  ];
  const mEmit = join(ROOT, 'src', 'backend', '.gate-safepoint-mutant-emit.js');
  const mCompile = join(ROOT, 'src', '.gate-safepoint-mutant-compile.js');
  try {
    for (const m of MUTANTS) {
      const e = emitSrc.replace(m.from, m.to);
      const c = compileSrc.replace("from './backend/emit.js'", "from './backend/.gate-safepoint-mutant-emit.js'");
      if (e === emitSrc || c === compileSrc) { console.log(`FAIL control "${m.name}": could not place the mutation (the source changed?)`); bad++; continue; }
      writeFileSync(mEmit, e);
      writeFileSync(mCompile, c);
      if (m.part === 'speed' && !existsSync(FANNKUCH)) { console.log(`SKIP control "${m.name}": no fannkuch`); continue; }
      const f = suite(mCompile, { quiet: true, parts: [m.part] });
      const red = f[m.part] > 0;
      console.log(`${red ? 'ok  ' : 'FAIL'} control "${m.name}" turns part (${m.part === 'live' ? 'a' : m.part === 'shape' ? 'b' : 'c'}) red (${f[m.part]} failure(s))`);
      if (!red) bad++;
    }
  } finally { rmSync(mEmit, { force: true }); rmSync(mCompile, { force: true }); }
}

console.log(bad ? `\n${bad} check(s) failed` : '\nlean safepoints: every waiting loop yields, proved-finite loops pay once, and each control turns red');
process.exit(bad ? 1 : 0);
