// tables.js — a pass: a choice between constants is looked up, not walked through.
//
// `switch (x) { case 1: return 5; case 2: return 7; ... }`, or each case setting one variable, is a load from a table; and
// `c == ' ' || c == '\t' || c == '\n'` is one bit of a 32-bit mask. gcc and clang do both. What it saves is the branch: 7 to 8 ns
// for a switch on values that follow no pattern, 1 to 2 with the table; next to nothing where the processor guesses right.
//
// A table is a typed array of the module, not a piece of the program's memory: no store of the program can reach it, no
// address moves, and it holds in every memory model. Two alike are one.
//
// It takes nothing for granted. A switch is taken whole or not at all: every arm a constant of one kind, and an answer
// for each number in the range that has no case. It runs after `ranges`, which tidies the conditions.

import { bare, num, read, value } from './ranges.js';

const FEWEST = 4, SPARSEST = 8, LONGEST = 1024;
const INT = new Set(['i8', 'u8', 'bool', 'i16', 'u16', 'i32', 'u32', 'p32']);
const WRAP = { i8: (v) => v << 24 >> 24, u8: (v) => v & 255, i16: (v) => v << 16 >> 16, u16: (v) => v & 65535, i32: (v) => v | 0, bool: (v) => +(v !== 0) };
const kindOf = (ty) => (INT.has(ty) ? 'int' : ty === 'f32' || ty === 'f64' ? ty : null);

/** The JavaScript number the printer's text for `n` is, null when that is not plain. */
function constant(n) {
  if (n.op === 'const') return !kindOf(n.ty) ? null : n.ty === 'f32' ? Math.fround(Number(n.v)) : Number(n.v);
  if (n.op === 'gaddr') return n.a;
  if (n.op === 'paren') return constant(n.x);
  if (n.op !== 'neg' && n.op !== 'conv') return null;
  const v = constant(n.x);
  if (v === null) return null;
  if (n.op === 'neg') return n.ty === 'i32' ? (0 - v) | 0 : n.ty === 'f64' ? -v : null;
  // An unsigned number may be held as either of two: only where they are one.
  if (INT.has(n.from) && v >= 0 && v <= 0x7fffffff) return n.ty === 'u32' || n.ty === 'p32' || n.ty === 'f64' ? v : n.ty === 'f32' ? Math.fround(v) : WRAP[n.ty]?.(v) ?? null;
  return n.from === 'i32' && WRAP[n.ty] ? WRAP[n.ty](v) : n.from === 'i32' && n.ty === 'f64' ? v : n.from === 'f64' && n.ty === 'f32' ? Math.fround(v) : n.from === n.ty && kindOf(n.ty) === n.ty ? v : null;
}
const flat = (items) => items.flatMap((s) => (s.k === 'block' && !s.mark ? flat(s.items) : [s]));
/** `v = constant`, as a statement. */
const given = (s) => {
  if (s.k !== 'do' || s.s.length !== 1) return null;
  const [d] = s.s, t = d.s === 'set' ? d : d.s === 'drop' && d.x.op === 'tee' ? d.x : null;
  return t && constant(t.x) !== null ? { v: t.v, x: t.x } : null;
};
const returned = (s) => (s?.k === 'ret' && s.x && !s.sret && constant(s.x) !== null ? { ret: s, x: s.x } : null);

/** The arms of a switch: Map(number or 'default' -> { ret } or { v }, with x, or 'none'); null when it is not one of these. */
function arms(s) {
  const items = flat(s.items), out = new Map();
  let labels = [], first = null;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.k === 'case' && typeof it.v === 'number') { labels.push(it.v); continue; }
    if (it.k === 'default') { labels.push('default'); continue; }
    if (!labels.length) { if (it.k === 'break' && !it.label && returned(items[i - 1])) continue; return null; }
    const leaves = it.k === 'break' && !it.label, a = leaves ? 'none' : returned(it) ?? given(it);
    if (!a) return null;
    if (a.v && i + 1 < items.length) { const next = items[++i]; if (next.k !== 'break' || next.label) return null; }
    if (a !== 'none') {
      first ??= a;
      if (a.v !== first.v || kindOf(a.x.ty) !== kindOf(first.x.ty) || !a.ret !== !first.ret || (a.ret && (a.ret.fork !== first.ret.fork))) return null;
    }
    for (const l of labels) out.set(l, a);
    labels = [];
  }
  for (const l of labels) out.set(l, 'none');
  return first ? { of: out, first } : null;
}

export function tables(f) {
  let taken = 0;
  const temp = () => { const v = `_t${f.tmps++}`; f.vars.push({ v, ty: 'i32' }); return v; };
  const get = (v) => ({ op: 'get', ty: 'i32', v });
  const from = (x, lo) => (lo ? { op: 'bin', ty: 'i32', o: '-', a: x, b: num(lo | 0) } : x);
  const atMost = (x, n, o = '<=') => ({ op: 'cmp', ty: 'i1', o, of: 'u32', a: x, b: num(n) });

  /** What stands for a switch and, when it is `next`, the return after it: { list, next }, or null. */
  const looked = (s, after) => {
    if (s.rd || !INT.has(s.d.ty)) return null;
    const a = arms(s);
    if (!a) return null;
    const { of, first } = a, keys = [...of.keys()].filter((k) => k !== 'default'), known = keys.filter((k) => of.get(k) !== 'none');
    if (known.length < FEWEST) return null;
    const lo = Math.min(...known), hi = Math.max(...known), n = hi - lo + 1;
    if (n > SPARSEST * known.length || n > LONGEST) return null;
    // What a number without a case gives: the default's constant, or the one returned just after.
    let other = of.get('default') ?? 'none', next = false;
    const holes = n > known.length;
    if (other === 'none' && first.ret) { const r = returned(after); if (r && kindOf(r.x.ty) === kindOf(first.x.ty) && r.ret.fork === first.ret.fork) { other = r; next = true; } }
    if (other === 'none' ? holes : keys.length > known.length && !next) return null;
    const vals = [];
    for (let k = lo; k <= hi; k++) { const e = of.get(k), v = constant((e && e !== 'none' ? e : other).x); vals.push(Object.is(v, -0) ? '-0' : String(v)); }
    taken++;
    const t = temp(), ty = first.x.ty, c = atMost({ op: 'tee', ty: 'i32', v: t, x: from({ op: 'conv', ty: 'i32', from: s.d.ty, x: s.d }, lo) }, n - 1), found = { op: 'lookup', ty, x: get(t), vals };
    const put = (x) => (first.ret ? { ...first.ret, x } : { k: 'do', s: [{ s: 'set', v: first.v, x }] });
    return { next, list: [other === 'none' ? { k: 'if', c, then: [put(found)], els: null } : put({ op: 'cond', ty, c, a: found, b: other.x })] };
  };

  /** Three equalities or more of one value, in a row in an `||` (or of `!=` in an `&&`), as bits of masks. */
  const equal = (n, o) => {
    if (n.op !== 'cmp' || n.o !== o || (n.of !== 'i32' && n.of !== 'u32')) return null;
    const [a, b] = bare(n.a).op === 'const' ? [n.b, n.a] : [n.a, n.b], c = bare(b), key = value(a);
    return c.op === 'const' && key !== null ? { x: a, of: n.of, key: `${n.of} ${key}`, c: n.of === 'u32' ? Number(c.v) >>> 0 : Number(c.v) | 0 } : null;
  };
  const again = (n) => (n.op === 'conv' ? { ...n, x: again(n.x) } : { op: 'get', ty: n.ty, v: n.v });
  const masks = (run, any) => {
    const out = [];
    let left = [...new Set(run.map((e) => e.c))].sort((a, b) => a - b), x = run[0].x;
    for (;;) {
      let best = [];
      for (const lo of left) { const w = left.filter((c) => c >= lo && c - lo < 32); if (w.length > best.length) best = w; }
      if (best.length < 3) break;
      const lo = best[0], span = best.at(-1) - lo, bits = best.reduce((m, c) => m | 1 << c - lo, 0), whole = best.length === span + 1, t = whole ? null : temp();
      const at = from(x, lo), near = atMost(whole ? at : { op: 'tee', ty: 'i32', v: t, x: at.op === 'bin' ? at : { op: 'conv', ty: 'i32', from: at.ty, x: at } }, span, any ? '<=' : '>');
      const bit = whole ? null : { op: any ? 'nez' : 'eqz', ty: 'i1', x: { op: 'bin', ty: 'i32', o: '&', a: { op: 'shr', ty: 'i32', a: num(bits), b: get(t) }, b: num(1) } };
      out.push(whole ? near : { op: any ? 'and' : 'or', ty: 'i1', a: near, b: bit });
      left = left.filter((c) => !best.includes(c));
      x = again(run[0].x);
      taken++;
    }
    if (!out.length) return null;
    for (const c of left) out.push({ op: 'cmp', ty: 'i1', o: any ? '==' : '!=', of: run[0].of, a: x, b: num(c) });
    return out;
  };
  const chain = (n) => {
    const any = n.op === 'or', leaves = [], all = (m) => { if (m.op === n.op) { all(m.a); all(m.b); } else leaves.push(m); };
    all(n);
    if (leaves.length < 3) return n;
    const out = [];
    let run = [], changed = false;
    const end = () => { const m = run.length >= 3 ? masks(run, any) : null; if (m) changed = true; out.push(...(m ?? run.map((e) => e.n))); run = []; };
    for (const l of leaves) {
      const e = equal(l, any ? '==' : '!=');
      if (!e || (run.length && (e.key !== run[0].key || !read(e.x)))) end();
      if (e) run.push({ ...e, n: l }); else out.push(l);
    }
    end();
    return changed ? out.reduce((a, b) => ({ op: n.op, ty: 'i1', a, b })) : n;
  };

  const walk = (n, inside) => {
    if (n === null || typeof n !== 'object') return n;
    for (const k in n) if (typeof n[k] === 'object') n[k] = walk(n[k], n.op);
    if (Array.isArray(n)) for (let i = 0; i < n.length; i++) if (n[i]?.k === 'switch') { const r = looked(n[i], n[i + 1]); if (r) n.splice(i, r.next ? 2 : 1, ...r.list); }
    // A chain is taken from its top, once.
    return (n.op === 'and' || n.op === 'or') && inside !== n.op ? chain(n) : n;
  };
  walk(f.spills); walk(f.body);
  return taken;
}

/** A lookup's table: its name, entered in `used` (Map text -> name). */
export function tableFor(used, vals) {
  const text = vals.join(',');
  if (!used.has(text)) used.set(text, `$k${used.size}`);
  return used.get(text);
}
/** The module's tables: after the functions, which only read them once called. */
export const linkTables = (used) => [...used].map(([text, name]) =>
  `var ${name}=new ${text.split(',').every((v) => String(v | 0) === v) ? 'Int32' : 'Float64'}Array([${text}]);\n`).join('');
