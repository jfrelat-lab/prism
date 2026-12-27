// ranges.js — a pass: a value held against both ends of a range is compared once.
//
// `c >= '0' && c <= '9'` is `(unsigned)(c - '0') <= 9`: a value under the range wraps to a large number. gcc and clang
// do it; V8 does not, and makes two branches, or two comparisons and an `and` of their bits. Whoever reads text, digits or
// opcodes does little else. The same for `c < 'a' || c > 'z'`, and for `&` and `|` between the two bits.
//
// It takes nothing for granted: the ends are constants, and the second comparison reads the variable the first one read, or
// has just set. It runs after `reuse`, which makes a variable of a value read twice from memory.

const WORD = new Set(['i32', 'u32', 'p32']);
export const bare = (n) => (n.op === 'ea' || n.op === 'paren' || (n.op === 'conv' && WORD.has(n.ty) && WORD.has(n.from)) ? bare(n.x) : n);
const FLIP = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' };

/** A variable, narrowed or not, as a text: what the same read later returns. A `tee` returns what it sets. */
export const value = (n) => (n.op === 'conv' ? ((x) => x && `${n.ty}<${n.from} ${x}`)(value(n.x)) : n.op === 'get' || n.op === 'tee' ? n.v : null);
export const read = (n) => (n.op === 'conv' ? read(n.x) : n.op === 'get');

/** A comparison of a value with a constant: { x, key, lo } when it bounds the range from under, `hi` from above. */
const bound = (n, outside) => {
  if (n.op !== 'cmp' || (n.of !== 'i32' && n.of !== 'u32') || !FLIP[n.o]) return null;
  let { a, b, o } = n;
  if (bare(a).op === 'const') [a, b, o] = [b, a, FLIP[o]];
  const c = bare(b), key = value(a);
  if (c.op !== 'const' || key === null) return null;
  const v = n.of === 'u32' ? Number(c.v) >>> 0 : Number(c.v) | 0, from = o[0] === '>', strict = o.length === 1;
  // The range is what `and` keeps and what `or` leaves out.
  return outside ? { x: a, key, of: n.of, ...(from ? { hi: strict ? v : v - 1 } : { lo: strict ? v : v + 1 }) }
    : { x: a, key, of: n.of, ...(from ? { lo: strict ? v + 1 : v } : { hi: strict ? v - 1 : v }) };
};
export const num = (v) => ({ op: 'const', ty: 'i32', v: String(v) });

/** Both comparisons as one, or null. */
function merged(a, b, outside) {
  const p = bound(a, outside), q = p && bound(b, outside);
  if (!q || p.key !== q.key || p.of !== q.of || !read(q.x)) return null;
  const lo = p.lo ?? q.lo, hi = p.hi ?? q.hi;
  if (lo === undefined || hi === undefined || lo > hi) return null;
  const x = lo ? { op: 'bin', ty: 'i32', o: '-', a: p.x, b: num(lo | 0) } : p.x;
  return { op: 'cmp', ty: 'i1', o: outside ? '>' : '<=', of: 'u32', a: x, b: num(hi - lo) };
}

export function ranges(f) {
  let taken = 0;
  const walk = (n) => {
    if (n === null || typeof n !== 'object') return n;
    for (const k in n) if (typeof n[k] === 'object') n[k] = walk(n[k]);
    if (n.op === 'and' || n.op === 'or') {
      // `p && x >= A && x <= B` is `(p && x >= A) && x <= B`.
      const far = n.a.op === n.op, m = merged(far ? n.a.b : n.a, n.b, n.op === 'or');
      if (m) { taken++; return far ? { ...n, a: n.a.a, b: m } : m; }
    } else if (n.op === 'bin' && (n.o === '&' || n.o === '|')) {
      const a = bare(n.a), b = bare(n.b), m = a.op === 'b2i' && b.op === 'b2i' ? merged(a.x, b.x, n.o === '|') : null;
      if (m) { taken++; return { op: 'b2i', ty: n.ty, x: m }; }
    } else if (n.op === 'nez' && bare(n.x).op === 'b2i') return bare(n.x).x;
    return n;
  };
  walk(f.spills); walk(f.body);
  return taken;
}
