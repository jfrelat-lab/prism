// gate-ir-work.mjs — what the IR's passes know of a number is found in few steps, however the numbers are nested.
//
// Perl's hash function nests its operators by the dozen, and its largest functions have variables that all depend on each other:
// working an operand out twice at each level, or such a variable out at every mention, doubled the work each time and the
// compiler never ended. THE WORK IS COUNTED, not timed: how many nodes `knowing` (src/ir/conversions.js) looks at.
//
// RED CONTROLS: an operand worked out twice, a variable of a cycle worked out at every mention.
import { fileURLToPath } from 'node:url';
import { mutating, redAll } from './mutate.mjs';
const red = await mutating();
const { knowing } = await import('../src/ir/conversions.js');

let looks = 0;
const node = (op, rest) => Object.defineProperty({ ty: 'i32', ...rest }, 'op', { enumerable: true, get() { looks++; return op; } });
const get = (v) => node('get', { v }), num = (v) => node('const', { v: String(v) });
const work = (defs, x) => {
  const { kind } = knowing({ body: defs.map(([v, d]) => ({ k: 'do', s: [{ s: 'set', v, x: d }] })), spills: [], vars: [], params: [] });
  looks = 0; kind(x); return looks;
};
const DEEP = 6, MANY = 8;
let nested = get('_p_x');
for (let i = 0; i < DEEP; i++) nested = node('bin', { o: '&', a: node('bin', { o: '^', a: nested, b: num(-1 - i) }), b: get('_p_y') });
const names = Array.from({ length: MANY }, (_, i) => `_v_${i}`);
const either = () => names.map(get).reduce((a, b) => node('cond', { c: num(1), a, b }));
const got = { nested: work([], nested), cycle: work(names.map((v) => [v, either()]), either()) };
// Each node of the nest once or twice; each variable's choices once for the question and once for each other variable.
const most = { nested: DEEP * 12, cycle: MANY * MANY * 40 };
const over = Object.keys(got).filter((k) => got[k] > most[k]);
if (red) { console.log(`wrong: ${over.map((k) => `${k}:${got[k]}`).join(' ')}`); process.exit(0); }
let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : 'FAIL '} ${what}`); };
for (const k in got) check(got[k] <= most[k] && got[k] > 0, `${k}: ${got[k]} nodes looked at (${most[k]} at most)`);
const file = '/src/ir/conversions.js';
for (const { title, seen, why } of await redAll(fileURLToPath(import.meta.url), [
  { title: 'an operand worked out twice', file, change: ['return combined(n.o, a, b,', 'return combined(n.o, kind(n.a), b,'] },
  { title: 'a variable of a cycle worked out at every mention', file, change: ['unsure.has(v) || ', ''] },
])) check(!!seen?.[0], `red with ${title}: ${why.slice(0, 160)}`);
console.log(`gate-ir-work: ${bad ? `${bad} FAILED` : 'ok'}`);
process.exit(bad ? 1 : 0);
