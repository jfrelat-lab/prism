// gate-prune.mjs — the internal functions a unit never references are not emitted (src/link/prune.js),
// and every way a unit can reference one keeps it.
//
//   node tools/gate-prune.mjs
//
// THE CLAIMS
//   1. tests/link/prune.c prints what i386 gcc's build prints, pruned and unpruned.
//   2. Pruned, exactly its keep_* functions, counter and the div it calls are emitted; its drop_*
//      functions (a leaf, a cycle nothing enters, one internal only by a prior static declaration)
//      and the ldiv of stdlib.h are not. Unpruned, all of them are.
// RED CONTROLS, each a mutated prune.js loaded through a resolve hook: file-scope initialisers not
// taken as roots, the bodies of reached internal functions not walked, a block-scope static's
// initialiser skipped by the walk, a variable-length array's size not walked, nothing pruned at all. Each must fail the build (emit.js refuses a
// reference to a pruned name) or change what claim 2 sees.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SELF = fileURLToPath(import.meta.url);
const TEST = join(ROOT, 'tests', 'link', 'prune.c');
const KEEP = ['counter', 'div', 'keep_extent', 'keep_inner', 'keep_late', 'keep_local', 'keep_outer', 'keep_ptr', 'keep_table'];
const DROP = ['drop_late', 'drop_leaf', 'drop_ping', 'drop_pong', 'ldiv'];

if (process.argv[2] === '--child') {
  const { compileProgram } = await import('../src/compile.js');
  const { installStdio } = await import('../src/env/stdio.js');
  let out;
  try {
    const p = compileProgram([{ file: 'prune.c', source: readFileSync(TEST, 'utf8') }], { memory: 4 << 20, prune: process.argv[3] !== 'off' });
    installStdio(p.M, {});
    out = { stdout: p.run(['prune']).stdout, funcs: [...p.mod.funcs.keys()].filter((n) => n.startsWith('prune$')).map((n) => n.slice(6)).sort() };
  } catch (e) { out = { error: String(e.message).split('\n')[0] }; }
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

const child = (mode = 'on', hook = null) => {
  const r = spawnSync(process.execPath, [...(hook ? ['--import', pathToFileURL(hook).href] : []), SELF, '--child', mode], { encoding: 'utf8', maxBuffer: 1 << 24 });
  try { return JSON.parse(r.stdout); } catch { return { error: (r.stderr || `exit ${r.status}`).split('\n').find(Boolean) }; }
};
let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const { compileRun } = await import('./oracle.mjs');
const native = compileRun(readFileSync(TEST, 'utf8'));
if (native.code !== 0) { console.log(`SKIP: the oracle could not run prune.c: ${(native.stderr || native.stdout).split('\n')[0]}`); process.exit(77); }
const on = child('on'), off = child('off');
check(on.stdout === native.stdout, `pruned, prune.c prints what gcc's build prints${on.stdout === native.stdout ? '' : `: ${JSON.stringify(on.error ?? on.stdout)} against ${JSON.stringify(native.stdout)}`}`);
check(off.stdout === native.stdout, `unpruned, the same${off.stdout === native.stdout ? '' : `: ${JSON.stringify(off.error ?? off.stdout)}`}`);
check(same(on.funcs, KEEP), `pruned, emitted: ${(on.funcs ?? []).join(' ')}`);
check(same(off.funcs, [...KEEP, ...DROP].sort()), `unpruned, emitted: ${(off.funcs ?? []).length} of ${KEEP.length + DROP.length}`);

const PRUNE = join(ROOT, 'src', 'link', 'prune.js');
const src = readFileSync(PRUNE, 'utf8');
const MUTATIONS = {
  'file-scope initialisers not taken as roots': ['      collectRefs(d.init, roots);\n', '\n'],
  'the bodies of reached internal functions not walked': ['      collectRefs(d.body, refs);\n', '\n'],
  "a block-scope static's initialiser skipped by the walk": ["const SKIP = new Set(['type', 'sym', 'loc', 'scope']);", "const SKIP = new Set(['type', 'sym', 'loc', 'scope', 'init']);"],
  "a variable-length array's size not walked": ['    if (t.vla) collectRefs(t.vla, out, seen);\n', '\n'],
  'nothing pruned at all': ['  if (!pruned.size) return { decls, pruned };', '  return { decls, pruned: new Set() };'],
};
const mutant = join(ROOT, 'src', 'link', '.gate-prune-mutant.js');
const hook = join(ROOT, 'src', '.gate-prune-hook.mjs'), loader = join(ROOT, 'src', '.gate-prune-loader.mjs');
writeFileSync(hook, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(loader).href)});\n`);
writeFileSync(loader, [
  `const FROM = ${JSON.stringify(pathToFileURL(PRUNE).href)}, TO = ${JSON.stringify(pathToFileURL(mutant).href)};`,
  'export async function resolve(spec, ctx, next) { const r = await next(spec, ctx); return r.url === FROM ? { ...r, url: TO } : r; }',
].join('\n'));
try {
  for (const [name, [from, to]] of Object.entries(MUTATIONS)) {
    if (!src.includes(from)) { check(false, `control ${name}: could not place the mutation (the source changed?)`); continue; }
    writeFileSync(mutant, src.replace(from, to));
    const m = child('on', hook);
    const red = !!m.error || m.stdout !== native.stdout || !same(m.funcs, KEEP);
    check(red, `control: ${name} -- ${m.error ? `the build fails (${m.error.slice(0, 70)})` : red ? 'what is emitted differs' : 'went UNNOTICED'}`);
  }
} finally { for (const f of [mutant, hook, loader]) rmSync(f, { force: true }); }

console.log(bad ? `\n${bad} check(s) failed` : '\nunreferenced internal functions are dropped, referenced ones kept, and the controls turn red');
process.exit(bad ? 1 : 0);
