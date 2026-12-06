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
const { fastRuntime } = await import('../src/runtime/runtime.js');
// A target lists its environments, or maps each one to its options.
const envLabel = (env) => (Array.isArray(env) ? env : Object.keys(env ?? {})).join(', ') || 'default env';

{
  const p = compile('int main(void) { return 0; }');
  check(fast(p.M), 'M after compile() is a fast object');
  p.run();
  check(fast(p.M), 'M after run() is still a fast object');
}
// lua (posix), jumpnbump-sdl (SDL 1.2), keendreams (16-bit DOS, EGA window), jumpnbump (DOS, PAGED memory),
// quake2:win32 (Win32), and two runtimes past V8's 1020-property limit: quake2:win32gl and neverball (SDL 2, GL).
for (const spec of ['lua', 'jumpnbump-sdl', 'keendreams', 'jumpnbump', 'quake2:win32', 'quake2:win32gl', 'neverball']) {
  const [name, variant] = spec.split(':');
  const file = join(ROOT, 'targets', `${name}.json`);
  if (!existsSync(file)) { console.log(`SKIP ${spec}: no target`); continue; }
  let M, src;
  try { ({ M, src } = buildTarget(loadTarget(file, variant ?? null), { root: ROOT }).program); } catch (e) { console.log(`SKIP ${spec}: ${e.message.split('\n')[0]}`); continue; }
  // The objects the emitted code reads on hot paths besides M: the EGA window, the memory map.
  if (M.win) check(fast(M.win), `M.win of ${spec} (its device window) is a fast object`);
  if (M.memmap) check(fast(M.memmap), `M.memmap of ${spec} (paged memory) is a fast object`);
  // M.rt as run() leaves it (runtime.js fastRuntime), however many services the environments bring.
  const services = Object.keys(M.rt).length;
  fastRuntime(M, src);
  check(fast(M.rt), `M.rt of ${spec} (${services} services${services > 1000 ? `, ${Object.keys(M.rt).length} named by its code copied over the rest` : ''}) is fast once run() starts`);
  // Control for the split: past the descriptor limit, copying every service gives a dictionary again.
  if (services > 1000) check(!fast({ ...Object.getPrototypeOf(M.rt) }), `control: copying all ${services} services of ${spec} as own properties gives a dictionary object, and this gate sees it`);
  const leaked = [...M.mod.funcs.keys()].filter(k => k.includes(tagSafe(ROOT)));
  check(leaked.length === 0, `no function name of ${spec} holds the build directory${leaked.length ? ` (${leaked.length}, e.g. ${leaked[0]})` : ''}`);
  check(fast(M), `M of ${spec} (${envLabel(loadTarget(file, variant ?? null).env)}) is a fast object`);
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
  const m = s0.replace('    fastRuntime(M, src);\n', '');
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

// A unit whose file name starts with a digit (MIRAGE's recompiled 256bytef.c): its statics' names are
// tag$name, and a JS identifier cannot start with a digit. Control: tagOf without its leading `_`.
{
  const unitSrc = 'static int twice(int x) { return 2 * x; }\nint main(void) { return twice(21) - 42; }\n';
  const builds = (compileProgram) => { try { return compileProgram([{ file: '256bytef.c', source: unitSrc }]).run(['x'])?.code === 0; } catch { return false; } };
  check(builds((await import('../src/compile.js')).compileProgram), 'a unit named 256bytef.c compiles and runs (its statics get a valid name)');
  const src = join(ROOT, 'src', 'compile.js');
  const mutant = join(ROOT, 'src', '.gate-shapes-mutant-compile.js');
  const s = readFileSync(src, 'utf8');
  const m = s.replace(".replace(/^(?=[0-9])/, '_');", ';');
  if (m === s) check(false, 'control: could not remove the leading _ from tagOf in the mutant');
  else {
    writeFileSync(mutant, m);
    try {
      const { compileProgram } = await import(pathToFileURL(mutant).href + '?digit');
      check(!builds(compileProgram), 'control: without the leading _, 256bytef.c does not compile');
    } finally { rmSync(mutant, { force: true }); }
  }
}

console.log(bad ? `\n${bad} check(s) failed` : '\nthe machine object is fast on every environment checked');
process.exit(bad ? 1 : 0);
