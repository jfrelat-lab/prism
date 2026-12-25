// gate-int64.mjs — 64-bit integers are two 32-bit halves: gcc's answers, and no BigInt where the arithmetic is.
//
// V8's Turbolev, which Chrome is turning on, does not turn BigInt arithmetic into machine words: a 64-bit product
// that took 7 ns took 85, and Debris' synthesiser twice its time. So the count is the check, not a clock: a function
// that computes in 64 bits emits no BigInt at all. One that passes or returns a 64-bit value still does, at the call.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { reference } from './ref-cache.mjs';

if (process.argv[2] === '--mutate') {
  // The module's text changed as it is loaded: nothing is written beside the sources.
  const { register } = await import('node:module');
  const [file, from, to] = JSON.parse(process.argv[3]);
  register(`data:text/javascript,${encodeURIComponent(`export async function load(u, c, n) { const r = await n(u, c); if (!u.endsWith(${JSON.stringify(file)})) return r;
    const s = String(r.source); if (s.split(${JSON.stringify(from)}).length !== 2) throw new Error('the text to change is not there once'); return { ...r, source: s.replace(${JSON.stringify(from)}, () => ${JSON.stringify(to)}) }; }`)}`);
}

const { compileProgram, snapshotProgram, builtinHeaderResolver } = await import('../src/compile.js');
const source = readFileSync(fileURLToPath(new URL('../tests/int64/ops.c', import.meta.url)), 'utf8');
// -fwrapv: the signed edge values overflow, and PRISM wraps.
const want = String(reference({ 'ops.c': Buffer.from(source) }, 'gcc -w -O0 -fwrapv -msse2 -mfpmath=sse -o ops ops.c && ./ops').stdout).trim().split('\n');

let bad = 0;
if (process.argv[2] === '--mutate') { console.log = () => {}; }
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
const program = compileProgram([{ file: 'ops.c', source }], { resolve: builtinHeaderResolver({}), memory: 16 * 1024 * 1024 });
const text = program.run().stdout;
const got = text.trim().split('\n'), wrong = want.filter((l, k) => got[k] !== l);
if (process.argv[2] === '--mutate') { process.stdout.write(`wrong: ${wrong.map((l) => l.split(' ')[0]).join(' ')}\n`); process.exit(0); }
check(want.length === 29 && !wrong.length && got.length === want.length, `${want.length} lines are gcc's${wrong.length ? `; not ${wrong.map((l) => l.split(' ')[0]).join(', ')}` : ''}`);

// The functions of the emitted module, by their C names.
const bodies = new Map(snapshotProgram(program).src.split(/^(?=function )/m).map((t) => [/^function (?:ops\$|\w*\$)?(\w+)\(/.exec(t)?.[1], t.split(/^}/m)[0]]));
const COMPUTE = [...source.matchAll(/OP\((\w+)\)/g)].map((m) => m[1]).filter((n) => n !== 'f').concat('compare', 'convert', 'fixmul', 'high_u', 'phase', 'muldiv', 'fnv', 'sum');
const missing = COMPUTE.filter((n) => !bodies.has(n)), uses = COMPUTE.map((n) => [n, (bodies.get(n)?.match(/BigInt|\b\d+n\b/g) ?? []).length]).filter(([, n]) => n);
check(!missing.length && COMPUTE.length === 32, `${COMPUTE.length} functions that compute in 64 bits found${missing.length ? `; missing ${missing.join(', ')}` : ''}`);
check(!uses.length, `no BigInt in them${uses.length ? `: ${uses.map(([n, k]) => `${n} ${k}`).join(', ')}` : ''}`);
// The count can see one: a value that crosses a call is a BigInt.
check(/BigInt/.test(bodies.get('through_calls') ?? ''), 'a 64-bit parameter and result are still one, at the call');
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
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--mutate', JSON.stringify([file, from, to])], { encoding: 'utf8' });
  const seen = /^wrong: (.*)$/m.exec(r.stdout)?.[1];
  check(seen?.split(' ').includes(at), `red with ${what}: ${seen ?? `did not run: ${r.stderr.slice(0, 200)}`}`);
}
console.log(bad ? `gate-int64: ${bad} BAD` : 'gate-int64: ok');
process.exit(bad ? 1 : 0);
