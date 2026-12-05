// gate-cxx-try.mjs — a C++ try is a JavaScript try/catch (src/backend/emit.js 'if'), not setjmp, and
// its catch takes exactly what it must.
//
//   node --stack-size=7000 tools/gate-cxx-try.mjs
//
// THE CLAIMS
//   1. A function with a try inside a loop is emitted without setjmp's state machine (no `_top` loop,
//      no `_pc`): the loop stays a loop, which V8 optimises. Its output is still right.
//   2. gate-cxx's exceptions and exceptions-nested cases match native g++ (run as a child).
// RED CONTROLS, each a mutated emit.js loaded through a resolve hook, each must turn exceptions-nested
// red: the catch no longer restoring the stack pointer (a frame thrown through 4000 times drifts); the
// catch taking any longjmp, not only one aimed at this frame and this try (a C longjmp through a try is
// caught by its catch (...)). The two halves of that filter cover for each other, so they go together:
// the runtime's handler stack and the tries' lexical nesting agree, and only a jump that is not a
// throw tells them apart.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };

// Claim 1.
{
  const { compileProgram, builtinHeaderResolver } = await import('../src/compile.js');
  const src = `#include <cstdio>
static int loopTry(int n) {
  int s = 0;
  for (int i = 0; i < n; i++) {
    try { if (i % 5 == 4) throw i; s += i; }
    catch (int e) { s -= e; }
  }
  return s;
}
int main() { printf("%d\\n", loopTry(100)); return 0; }
`;
  const p = compileProgram([{ file: 'loop.cpp', source: src }], { resolve: builtinHeaderResolver({}), memory: 8 << 20 });
  const at = p.src.search(/^function \S*loopTry\S*\(/m);
  const end = p.src.indexOf('\nfunction ', at + 10);
  const fn = at < 0 ? '' : p.src.slice(at, end < 0 ? undefined : end);
  let want = 0; for (let i = 0; i < 100; i++) want += i % 5 === 4 ? -i : i;
  const out = p.run(['x']).stdout.trim();
  check(fn && !/_top|_pc\b/.test(fn) && /try\{/.test(fn), `loopTry has ${!fn ? 'NOT BEEN FOUND' : /_top|_pc\b/.test(fn) ? 'setjmp\'s state machine' : 'a JS try/catch and no state machine'}`);
  check(out === String(want), `loopTry(100) = ${out} (${want} expected)`);
}

// Claim 2 and the controls: gate-cxx on its exception cases, with emit.js as it is or mutated.
const gate = (hook = null) => {
  const r = spawnSync(process.execPath, ['--stack-size=7000', ...(hook ? ['--import', pathToFileURL(hook).href] : []),
    join(ROOT, 'tools', 'gate-cxx.mjs'), 'exceptions'], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const m = /(\d+)\/(\d+) C\+\+ programs behave identically/.exec(r.stdout);
  return m ? { pass: +m[1], of: +m[2] } : { error: (r.stderr || r.stdout).split('\n').find(Boolean) };
};
const plain = gate();
if (plain.error && /SKIP|oracle/i.test(plain.error)) { console.log(`SKIP: ${plain.error}`); process.exit(77); }
check(plain.of === 2 && plain.pass === 2, `gate-cxx exceptions, exceptions-nested: ${plain.error ?? `${plain.pass}/${plain.of}`} match g++`);

const EMIT = join(ROOT, 'src', 'backend', 'emit.js');
const text = readFileSync(EMIT, 'utf8');
const MUTATIONS = {
  'the catch leaves the stack pointer where the throw left it': ['throw _e;M.sp=_e.sp;`', 'throw _e;`'],
  'the catch takes any longjmp': ['if(!_e||_e.__prismJmp!==_fp||_e.pc!==${k})throw _e;', 'if(!_e||!_e.__prismJmp)throw _e;'],
};
const mutant = join(ROOT, 'src', 'backend', '.gate-cxx-try-mutant.js');
const hook = join(ROOT, 'src', '.gate-cxx-try-hook.mjs'), loader = join(ROOT, 'src', '.gate-cxx-try-loader.mjs');
writeFileSync(hook, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(loader).href)});\n`);
writeFileSync(loader, [
  `const FROM = ${JSON.stringify(pathToFileURL(EMIT).href)}, TO = ${JSON.stringify(pathToFileURL(mutant).href)};`,
  'export async function resolve(spec, ctx, next) { const r = await next(spec, ctx); return r.url === FROM ? { ...r, url: TO } : r; }',
].join('\n'));
try {
  for (const [name, [from, to]] of Object.entries(MUTATIONS)) {
    if (!text.includes(from)) { check(false, `control ${name}: could not place the mutation (the source changed?)`); continue; }
    writeFileSync(mutant, text.replace(from, to));
    const m = gate(hook);
    const red = m.error || m.pass < m.of;
    check(red, `control: ${name} -- ${m.error ? `fails (${m.error.slice(0, 60)})` : `${m.pass}/${m.of} match`}${red ? ', and this gate sees it' : ', went UNNOTICED'}`);
  }
} finally { for (const f of [mutant, hook, loader]) rmSync(f, { force: true }); }

console.log(bad ? `\n${bad} check(s) failed` : '\na C++ try is a JS try/catch that takes exactly its own throws');
process.exit(bad ? 1 : 0);
