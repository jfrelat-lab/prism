// gate-escape.mjs — which locals and parameters live in memory, function by function.
//
// A C local or parameter is a JavaScript variable unless its address is taken; then it gets a slot
// in the function's frame below M.sp (emit.js collectAddressTaken), and once ONE parameter has a slot
// all of them do (the cdecl block .kkrieger's (&tx)[j] needs). A false "address taken" costs a frame,
// a store per parameter on every call and a memory load per use -- nbody's advance() spilled all three
// parameters for `&(bodies[i])`, which takes the address of an ELEMENT, through a pointer.
//
// Held, on small functions, by the frame size each one is emitted with (`var _fp=M.sp-N`) and by the
// value each one returns:
//   - through a pointer nothing is pinned: `&p[i]`, `&p->f`, `&((char *)p)[i]`, `&p->a[i]`
//   - what IS addressed keeps its slot: `&x`, `&a[i]` of an array, `&s.f` and `&s.v[i]` of a struct,
//     `(&tx)[j]` (every parameter in memory, in order), and a cast assigned through
// Red control: emit.js with the walk that went through pointers must give advance-like functions a frame.
//
//   node tools/gate-escape.mjs
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const SRC = `
struct P { int a; int v[3]; };
int through_index(int *p, int i) { int *q = &p[i]; return *q; }
int through_arrow(struct P *s) { int *q = &s->a; return *q + 1; }
int through_cast(int *p) { char *q = &((char *)p)[1]; return *q; }
int through_arrow_index(struct P *s, int i) { int *q = &s->v[i]; return *q; }
int advance_like(int n, struct P *b, int k) { int t = 0, i; for (i = 0; i < n; i++) { struct P *e = &(b[i]); t += e->a * k; } return t; }
int own_address(int x) { int *q = &x; *q += 2; return x; }
int array_element(void) { int a[4] = { 1, 2, 3, 4 }; int *q = &a[2]; return *q; }
int struct_field(void) { struct P s = { 7, { 1, 2, 3 } }; int *q = &s.a; return *q; }
int struct_array(void) { struct P s = { 7, { 1, 2, 3 } }; int *q = &s.v[1]; return *q; }
int param_block(int tx, int ty, int tz) { return (&tx)[2]; }
int cast_assigned(int u) { (unsigned)u = 5; return u; }
int main(void) {
  int arr[3] = { 10, 20, 30 };
  struct P ps[2] = { { 3, { 0 } }, { 4, { 5, 6, 7 } } };
  return 0;
}
`;
// name -> [in memory?, value of a call]
const CASES = {
  through_index: [false, (F, M, a) => F.through_index(a.arr, 2), 30],
  through_arrow: [false, (F, M, a) => F.through_arrow(a.ps), 4],
  through_cast: [false, (F, M, a) => F.through_cast(a.arr), 0],
  through_arrow_index: [false, (F, M, a) => F.through_arrow_index(a.ps + 16, 2), 7],
  advance_like: [false, (F, M, a) => F.advance_like(2, a.ps, 3), 21],
  own_address: [true, (F) => F.own_address(40), 42],
  array_element: [true, (F) => F.array_element(), 3],
  struct_field: [true, (F) => F.struct_field(), 7],
  struct_array: [true, (F) => F.struct_array(), 2],
  param_block: [true, (F) => F.param_block(1, 2, 3), 3],
  cast_assigned: [true, (F) => F.cast_assigned(9), 5],
};

/** Each function's frame size, and the value of each call, under one compile.js. */
async function measure(compilePath) {
  const { compileProgram } = await import(pathToFileURL(compilePath).href);
  const p = compileProgram([{ file: 'escape.c', source: SRC }], { memory: 4 << 20, ir: { passes: [] } });   // the emitter's own frames: src/ir/scalars.js empties them
  // Fixtures in memory: three ints and two struct P (16 bytes each).
  const arr = p.M.mod.alloc(12, 4), ps = p.M.mod.alloc(32, 4), dv = p.M.mod.dv;
  [10, 20, 30].forEach((v, i) => dv.setInt32(arr + 4 * i, v, true));
  [3, 0, 0, 0, 4, 5, 6, 7].forEach((v, i) => dv.setInt32(ps + 4 * i, v, true));
  const out = {};
  for (const [name, [, call]] of Object.entries(CASES)) {
    // A function with no frame and nothing reading _fp is emitted without the `var _fp` line at all.
    const head = p.src.match(new RegExp(`function ${name}\\([^)]*\\)\\{\\n(.*)`));
    const m = head?.[1].match(/^var _fp=\(?M\.sp-(\d+)/);
    out[name] = { frame: head ? (m ? +m[1] : 0) : null, declared: !!m, value: call(p.F, p.M, { arr, ps }) };
  }
  return out;
}

let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const real = await measure(join(ROOT, 'src', 'compile.js'));
for (const [name, [pinned, , want]] of Object.entries(CASES)) {
  const r = real[name];
  check(r.frame !== null && (r.frame > 0) === pinned && (pinned || !r.declared) && r.value === want,
    `${name}: ${r.frame === null ? 'no frame line found' : r.frame ? `frame of ${r.frame} bytes` : r.declared ? 'an empty frame still declared' : 'no frame'}${pinned ? ' (addressed)' : ' (nothing addressed)'}, returns ${r.value}${r.value === want ? '' : ` -- expected ${want}`}`);
}

// Control: the walk through pointers, put back.
{
  const emitPath = join(ROOT, 'src', 'backend', 'emit.js');
  const s = readFileSync(emitPath, 'utf8');
  const from = "      if ((e.n === 'member' && e.arrow) || (e.n === 'index' && e.base?.type?.k === 'ptr')) { e = null; break; }\n";
  const mEmit = join(ROOT, 'src', 'backend', '.gate-escape-mutant-emit.js');
  const mCompile = join(ROOT, 'src', '.gate-escape-mutant-compile.js');
  if (!s.includes(from)) check(false, 'control: could not place the mutation (the source changed?)');
  else {
    writeFileSync(mEmit, s.replace(from, ''));
    writeFileSync(mCompile, readFileSync(join(ROOT, 'src', 'compile.js'), 'utf8').replace("from './backend/emit.js'", "from './backend/.gate-escape-mutant-emit.js'"));
    try {
      const m = await measure(mCompile);
      check(m.advance_like.frame > 0 && m.through_index.frame > 0, `control: walking through pointers gives advance_like a frame of ${m.advance_like.frame} bytes, and this gate sees it`);
    } finally { rmSync(mEmit, { force: true }); rmSync(mCompile, { force: true }); }
  }
}

console.log(bad ? `\n${bad} check(s) failed` : '\nonly what is addressed lives in memory, and the control turns red');
process.exit(bad ? 1 : 0);
