// gate-int64.mjs — 64-bit integers are two 32-bit halves: gcc's answers, and no BigInt where the arithmetic is.
//
// V8's Turbolev, which Chrome is turning on, does not turn BigInt arithmetic into machine words: a 64-bit product
// that took 7 ns took 85, and Debris' synthesiser twice its time. So the count is the check, not a clock: a function
// that computes in 64 bits emits no BigInt at all, nor does one that is handed 64-bit values by a direct call (src/ir/halves.js).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mutating, redWith } from './mutate.mjs';
import { reference } from './ref-cache.mjs';

const control = await mutating();
const { compileProgram, snapshotProgram, builtinHeaderResolver } = await import('../src/compile.js');
const source = readFileSync(fileURLToPath(new URL('../tests/int64/ops.c', import.meta.url)), 'utf8');
// -fwrapv: the signed edge values overflow, and PRISM wraps.
const want = String(reference({ 'ops.c': Buffer.from(source) }, 'gcc -w -O0 -fwrapv -msse2 -mfpmath=sse -o ops ops.c && ./ops').stdout).trim().split('\n');

let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
const program = compileProgram([{ file: 'ops.c', source }], { resolve: builtinHeaderResolver({}), memory: 16 * 1024 * 1024 });
const text = program.run().stdout;
const got = text.trim().split('\n'), wrong = want.filter((l, k) => got[k] !== l);
if (control) { process.stdout.write(`wrong: ${wrong.map((l) => l.split(' ')[0]).join(' ')}\n`); process.exit(0); }
check(want.length === 29 && !wrong.length && got.length === want.length, `${want.length} lines are gcc's${wrong.length ? `; not ${wrong.map((l) => l.split(' ')[0]).join(', ')}` : ''}`);

// The functions of the emitted module, by their C names.
const bodies = new Map(snapshotProgram(program).src.split(/^(?=function )/m).map((t) => [/^function (?:ops\$|\w*\$)?(\w+)\(/.exec(t)?.[1], t.split(/^}/m)[0]]));
const COMPUTE = [...source.matchAll(/OP\((\w+)\)/g)].map((m) => m[1]).filter((n) => n !== 'f').concat('compare', 'convert', 'fixmul', 'high_u', 'phase', 'muldiv', 'fnv', 'sum');
const missing = COMPUTE.filter((n) => !bodies.has(n)), uses = COMPUTE.map((n) => [n, (bodies.get(n)?.match(/BigInt|\b\d+n\b/g) ?? []).length]).filter(([, n]) => n);
check(!missing.length && COMPUTE.length === 32, `${COMPUTE.length} functions that compute in 64 bits found${missing.length ? `; missing ${missing.join(', ')}` : ''}`);
check(!uses.length, `no BigInt in them${uses.length ? `: ${uses.map(([n, k]) => `${n} ${k}`).join(', ')}` : ''}`);
// The count can see one: what the runtime is handed is a BigInt.
check(/BigInt/.test(bodies.get('main') ?? ''), 'a 64-bit value given to printf is still one');
const entry = snapshotProgram(program).src.split(/^(?=function )/m).find((t) => t.startsWith('function ops$through_calls$$')) ?? '';
check(entry && !/BigInt|64\w?\(/.test(entry), 'a 64-bit parameter and result cross a direct call as halves');
// Red controls: one rule of the arithmetic changed at a time.
for (const [what, file, from, to, at] of [
  ['a sum without its carry', '/backend/pair64.js', '${a.hi}+${b.hi}+${below(lo, b.lo)}|0', '${a.hi}+${b.hi}|0', 'add_u'],
  ['a difference without its borrow', '/backend/pair64.js', '-(${b.hi})-${below(a.lo, b.lo)}|0', '-(${b.hi})|0', 'sub_u'],
  ["a product of signed ints taken as unsigned", '/backend/pair64.js', "x.ext === 's' ? `-(${x.hi}&${y.lo})`", "x.ext === 's' ? ''", 'shapes'],
  ['a variable shift that forgets 32 and over', '/backend/pair64.js', '(${n}>31?0:${a.lo}<<${n})', '(${a.lo}<<${n})', 'shl_v'],
  ['the high halves compared as signed', '/backend/pair64.js', 'signed ? x : `(${x}>>>0)`', 'x', 'compare'],
  ['a quotient of doubles past 2^53', '/runtime/runtime.js', 'Math.abs(a) < 9007199254740992 && Math.abs(b) < 9007199254740992 && b !== 0', 'b !== 0', 'div_u'],
  ['_Bool from the low half alone', '/backend/emit.js', '`(${p ? P64.truth(p)', '`(${p ? P64.read(p, `(${p.lo}!==0)`)', 'compare'],
]) {
  const r = redWith(fileURLToPath(import.meta.url), file, from, to);
  check(r.seen?.includes(at), `red with ${what}: ${r.why}`);
}
console.log(bad ? `gate-int64: ${bad} BAD` : 'gate-int64: ok');
process.exit(bad ? 1 : 0);
