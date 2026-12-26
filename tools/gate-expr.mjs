// gate-expr.mjs — what an expression evaluates once, converts to _Bool, and yields from a ?: b: gcc's answers.
//
// Until 2026-12-26 `next()->b = 7` on a bit-field called next twice, (_Bool)0.5f was 0 and (_Bool)2.0f was 2, and
// a ?: b named a temporary nothing declared.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mutating, redWith } from './mutate.mjs';
import { reference } from './ref-cache.mjs';

const control = await mutating();
const { compileProgram, builtinHeaderResolver } = await import('../src/compile.js');
const source = readFileSync(fileURLToPath(new URL('../tests/expr/once.c', import.meta.url)), 'utf8');
const want = String(reference({ 'once.c': Buffer.from(source) }, 'gcc -w -O0 -msse2 -mfpmath=sse -o once once.c && ./once').stdout).trim().split('\n');
/** The lines that are not gcc's, by name. */
function wrong() {
  const got = compileProgram([{ file: 'once.c', source }], { resolve: builtinHeaderResolver({}), memory: 8 * 1024 * 1024 }).run().stdout.trim().split('\n');
  return want.filter((l, k) => got[k] !== l).map((l) => l.split(' ')[0]);
}
if (control) { console.log(`wrong: ${wrong().join(' ')}`); process.exit(0); }

let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
for (const [how, env] of [['64-bit values as halves', ''], ['as BigInt', '1']]) {
  if (env) process.env.PRISM_NO_PAIR64 = env;
  const w = wrong();
  check(want.length === 19 && !w.length, `${want.length} lines are gcc's, ${how}${w.length ? `; not ${w.join(', ')}` : ''}`);
}
delete process.env.PRISM_NO_PAIR64;
const EMIT = '/backend/emit.js';
for (const [what, from, to, at] of [
  ["a bit-field's address written out twice", 'if (/^[\\d\\s+|()]*(_fp)?[\\d\\s+|()]*$/.test(l.addr)) return', 'return', 'bf_store_call'],
  ['a bit-field read before the right side runs', 'if (!plain && sideEffects(e.rhs))', 'if (false)', 'bf_compound_call'],
  ['a float truncated into a _Bool', "if (T.isFloat(from) && to.name === '_Bool')", 'if (false)', 'bool_float'],
  ["a file-scope _Bool stored as it is written", "if (type.name === '_Bool') v = v ? 1 : 0;", '', 'bool_ops'],
  ['an asm input read after the outputs are assigned', 'this.#hold(v.js, v.type, true)', '{ first: \'\', js: v.js }', 'asm_tie'],
  ["a variable-length type's size taken as a constant", 'if (e.size) return this.#rval(e.size);', '', 'sizeof_vla'],
  ['a ?: b always b', 'const c = P64.isPair(held) ? P64', "const c = true ? '(0)' : P64.isPair(held) ? P64", 'elvis_types'],
]) {
  const r = redWith(fileURLToPath(import.meta.url), EMIT, from, to);
  check(r.seen?.includes(at), `red with ${what}: ${r.why}`);
}
console.log(bad ? `gate-expr: ${bad} BAD` : 'gate-expr: ok');
process.exit(bad ? 1 : 0);
