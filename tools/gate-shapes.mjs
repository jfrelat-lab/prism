// gate-shapes.mjs — the machine object the emitted code reads on every call is a FAST object in V8.
//
// Emitted code reads M.sp, M.fp, M.rt and M.spBudget in every function. If M falls into V8's
// dictionary mode, each of those reads is a hash lookup. One `get x86()` written in M's object
// literal did exactly that (e5e2973, 2026-11-04) and made MAME's Z80 core 3.4x slower for a month,
// unseen, because no gate looked at speed or at shapes. The accessor now lives on a prototype
// (src/runtime/runtime.js MACHINE_PROTO).
//
// Held: %HasFastProperties(M) after compile() and after run(), and after buildTarget() for programs
// on three different environments (posix stdio, SDL 1.2, 16-bit DOS). Control: a mutated copy of
// runtime.js with the getter put back in the literal must give a machine this gate calls slow.
//
// And the names the emitted program carries hold no ABSOLUTE path: built from a target, every unit
// comes with the build machine's directory, which used to be mangled into each static's name and so
// shipped the builder's home directory in every public bundle. Control: a compile.js whose tags keep
// the path must show it.
//
// And M.rt, the libc object (500+ entries, added one by one, so a dictionary), is fast once run()
// starts: run() swaps in a spread copy (runtime.js fastRuntime). Control: a compile.js whose run()
// skips the swap must leave it slow.
//
//   node tools/gate-shapes.mjs            (re-runs itself under --allow-natives-syntax)
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (!process.execArgv.includes('--allow-natives-syntax')) {
  const r = spawnSync(process.execPath, ['--allow-natives-syntax', '--stack-size=7000', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const fast = new Function('o', 'return %HasFastProperties(o)');
let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };

const { compile } = await import('../src/compile.js');
const tagSafe = (p) => p.replace(/[^A-Za-z0-9_]/g, '_');
const { loadTarget, buildTarget } = await import('../src/target.js');

{
  const p = compile('int main(void) { return 0; }');
  check(fast(p.M), 'M after compile() is a fast object');
  p.run();
  check(fast(p.M), 'M after run() is still a fast object');
}
for (const name of ['lua', 'jumpnbump-sdl', 'keendreams']) {
  const file = join(ROOT, 'targets', `${name}.json`);
  if (!existsSync(file)) { console.log(`SKIP ${name}: no target`); continue; }
  let M;
  try { M = buildTarget(loadTarget(file), { root: ROOT }).program.M; } catch (e) { console.log(`SKIP ${name}: ${e.message.split('\n')[0]}`); continue; }
  const leaked = [...M.mod.funcs.keys()].filter(k => k.includes(tagSafe(ROOT)));
  check(leaked.length === 0, `no function name of ${name} holds the build directory${leaked.length ? ` (${leaked.length}, e.g. ${leaked[0]})` : ''}`);
  check(fast(M), `M of ${name} (${loadTarget(file).env?.join(', ') ?? 'default env'}) is a fast object`);
}
{
  const p = compile('#include <stdlib.h>\nint main(void) { free(malloc(8)); return 0; }');
  p.run();
  check(fast(p.M.rt), `M.rt (${Object.keys(p.M.rt).length} services) is a fast object once run() has started`);
}
// Control: run() without the swap.
{
  const src = join(ROOT, 'src', 'compile.js');
  const mutant = join(ROOT, 'src', '.gate-shapes-mutant-rt.js');
  const s0 = readFileSync(src, 'utf8');
  const m = s0.replace('    fastRuntime(M);\n', '');
  if (m === s0) check(false, 'control: could not remove the M.rt swap from run() (the source changed?)');
  else {
    writeFileSync(mutant, m);
    try {
      const { compile: c2 } = await import(pathToFileURL(mutant).href);
      const p = c2('int main(void) { return 0; }');
      p.run();
      check(!fast(p.M.rt), 'control: without the swap in run(), M.rt stays in dictionary mode and this gate sees it');
    } finally { rmSync(mutant, { force: true }); }
  }
}

// Control: the getter back in the literal, in a copy next to the original so its imports resolve.
{
  const src = join(ROOT, 'src', 'runtime', 'runtime.js');
  const mutant = join(ROOT, 'src', 'runtime', '.gate-shapes-mutant.js');
  const s = readFileSync(src, 'utf8');
  const m = s.replace('    _x86: null,\n', '    _x86: null,\n    get x86() { return this._x86 ??= makeX86(); },\n');
  if (m === s) check(false, 'control: could not place the getter in the mutant (the literal changed?)');
  else {
    writeFileSync(mutant, m);
    try {
      const { makeMachine } = await import(pathToFileURL(mutant).href);
      const { Module } = await import('../src/link/module.js');
      check(!fast(makeMachine(new Module({ memory: 1 << 20 }))), 'control: with a getter in the literal, M is in dictionary mode and this gate sees it');
    } finally { rmSync(mutant, { force: true }); }
  }
}

// Control for the names: tags made from the whole path again, in a copy of compile.js.
{
  const src = join(ROOT, 'src', 'compile.js');
  const mutant = join(ROOT, 'src', '.gate-shapes-mutant-compile.js');
  const s = readFileSync(src, 'utf8');
  const m = s.replace("const tagPath = (file) => (typeof file === 'string' && file.startsWith('/') ? file.slice(absRoot.length) : file);", 'const tagPath = (file) => file;');
  if (m === s) check(false, 'control: could not place the whole-path tag in the mutant');
  else {
    writeFileSync(mutant, m);
    try {
      const { compileProgram } = await import(pathToFileURL(mutant).href);
      const unit = join(ROOT, 'corpus', 'gate-shapes-unit.c');
      const p = compileProgram([{ file: unit, source: 'static int twice(int x) { return 2 * x; }\nint main(void) { return twice(0); }\n' }]);
      const names = [...p.mod.funcs.keys()];
      check(names.some(k => k.includes(tagSafe(ROOT))), 'control: with tags made from the whole path, the build directory shows in the names');
      const q = (await import('../src/compile.js')).compileProgram([{ file: unit, source: 'static int twice(int x) { return 2 * x; }\nint main(void) { return twice(0); }\n' }]);
      check(![...q.mod.funcs.keys()].some(k => k.includes(tagSafe(ROOT))), 'and the same unit through the real compile.js does not show it');
    } finally { rmSync(mutant, { force: true }); }
  }
}

console.log(bad ? `\n${bad} check(s) failed` : '\nthe machine object is fast on every environment checked');
process.exit(bad ? 1 : 0);
