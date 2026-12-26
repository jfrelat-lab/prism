// tidy.js — what the passes leave behind: a value worked out for nothing, a sequence in a sequence.
//
// The printer writes `(a,b)` for a sequence and has no form for an empty one, so this is also what makes
// a function printable after its steps have gone.

const LEAF = new Set(['const', 'gaddr', 'get', 'fp']);
const PURE = new Set(['conv', 'same', 'ea', 'paren', 'neg', 'com', 'b2i', 'eqz', 'nez', 'not', 'num.u32', 'fit']);

/** The steps that stand for `x` evaluated and not used. A load is dropped: nothing is lost with it but a fault. */
const unused = (x) => {
  if (LEAF.has(x.op)) return [];
  if (x.op === 'seq') return [...x.s, ...unused(x.v)];
  if (x.op === 'tee') return [{ s: 'set', v: x.v, x: x.x }];
  if (PURE.has(x.op)) return unused(x.x);
  if (x.op === 'off') return unused(x.base);
  return [{ s: 'drop', x: x.ty === 'i1' ? { op: 'b2i', ty: 'i32', x } : x }];
};
const steps = (list) => list.flatMap((s) => {
  tidy(s);
  if (s.s === 'drop') return unused(s.x);
  // Lowering marks a copy whose address is its value, as an argument's is: as a step, only the copy counts.
  if (s.s === 'copy' && s.call) { const { call, ...rest } = s; return [rest]; }
  if (s.s === 'set' && s.x.op === 'seq') return [...s.x.s, ...steps([{ ...s, x: s.x.v }])];
  return [s];
});

export function tidy(n) {
  if (n === null || typeof n !== 'object') return n;
  if (Array.isArray(n)) { for (let i = 0; i < n.length; i++) n[i] = tidy(n[i]); return n; }
  for (const k in n) n[k] = k === 's' && Array.isArray(n[k]) ? steps(n[k]) : tidy(n[k]);
  for (const k of ['items', 'then', 'els', 'body', 'handler']) if (Array.isArray(n[k])) n[k] = n[k].filter((s) => s.k !== 'do' || s.s.length);
  if (n.op === 'seq') {
    if (n.v.op === 'seq') { n.s.push(...n.v.s); n.v = n.v.v; }
    if (!n.s.length) return n.v;
  }
  return n;
}
