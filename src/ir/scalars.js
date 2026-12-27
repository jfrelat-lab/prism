// scalars.js — a pass: a local object whose address goes nowhere is kept in JavaScript variables, a part each.
//
// C++ passes its small objects by reference: std::complex's `z = z*z + c` makes three temporaries in the frame and
// writes and reads each field through a pointer. Once the calls are gone (inline.js) nothing outside the function
// can name those bytes, and a field is a variable like any other. LLVM calls this scalar replacement of aggregates.
//
// AN OBJECT is a slot of the frame, as lowering handed it out. It qualifies when every use of its address is a load, a
// store, a copy or a clearing at a distance known here, and the accesses cut it into parts that never overlap: one that
// is written as a float and read as an int stays in memory. A variable set once, to such an address,
// stands for it. Integers of two sizes over the same bytes, as in a union of __m64's lanes, make one part of the 32-bit
// word they are in, and the smaller is cut from it and put back. What a copy moves must be whole on both sides, so an object read by a copy has a part for every byte of
// it, the ones nobody names included.
//
// Visual C++'s `__asm` reaches the objects it names, by their distance in its text: those stay in memory.
//
// A read of a part nothing has written gives 0, or what the last turn of a loop left there, where memory held whatever the
// stack did. C defines neither.

import { tidy } from './tidy.js';

const WORD = new Set(['i32', 'u32', 'p32', 'fn', 'agg']);
const SIZE = { i8: 1, u8: 1, bool: 1, i16: 2, u16: 2, i32: 4, u32: 4, p32: 4, fn: 4, f32: 4, f64: 8 };
const isF = (ty) => ty === 'f32' || ty === 'f64';
const MAX_PARTS = 24;
const same = new Set(['conv', 'ea', 'paren', 'same']);

/** `check`: the object stays in memory as well, and every read of it is held against the variable. */
export function scalars(f, { paged = false, window = false } = {}, check = false) {
  if (!f.slots?.length || f.regs?.isa === '8086' || f.region || f.shared || paged || window) return 0;

  // ---- variables that stand for one frame address
  const defs = new Map(), define = (v, x) => defs.set(v, defs.has(v) ? null : x);
  const read = new Set(), unread = (v) => !read.has(v);   // `*(t = &r.x) = 1` in C++, and `t` is not used again
  let refuse = false;
  const named = [];   // the distances Visual C++'s assembler writes in its text
  const collect = (n) => {
    if (n === null || typeof n !== 'object') return;
    if (n.k === 'asm' && n.isa === 'msvc') { for (const [v] of n.js.matchAll(/_\w+/g)) read.add(v); for (const [, d, more] of n.js.matchAll(/_fp\b(?:\+(\d+))?(.?)/g)) named.push(d === undefined && more !== ')' ? null : Number(d ?? 0)); return; }
    if (n.k === 'outcall' || n.k === 'asm' || n.op === 'up') refuse = true;
    for (const k in n) if (typeof n[k] === 'string' && !((n.s === 'set' || n.op === 'tee' || n.k === 'let') && k === 'v')) read.add(n[k]);
    // A pointer declared without a value starts from an int's 0 (lower.js): not a value it is given.
    if (n.s === 'set' || n.op === 'tee' || (n.k === 'let' && !n.op && !(n.x?.op === 'const' && n.x.ty === 'i32' && n.x.v === '0'))) define(n.v, n.x);
    if (n.k === 'vla' && n.v) define(n.v, null);
    if (n.op === 'bfload' && n.at) define(n.at, null);
    if (n.k === 'ret' && n.t) define(n.t, null);
    for (const k in n) collect(n[k]);
  };
  collect(f.spills); collect(f.body);
  if (refuse) return 0;
  for (const v of f.params) defs.set(v, null);
  for (const x of f.vars) if (x.init !== undefined || x.vla) defs.set(x.v, null);
  const objects = f.slots.map((s) => ({ ...s, parts: new Map(), bad: false }));
  const inside = (k) => objects.find((o) => k >= o.off && k < o.off + o.size);
  const known = new Map();
  const integer = (n) => (n.op === 'const' && WORD.has(n.ty) ? Number(n.v) : n.op === 'conv' && WORD.has(n.ty) && WORD.has(n.from) ? integer(n.x) : null);
  /**
   * An address in the frame, whatever working it out also does: { k: its distance from the frame's base, o: the object it was
   * made from }; null if not known. Lowering writes an object's address as one distance from `fp`, and a step from there as
   * another, so the end of one object is not taken for the start of the next.
   */
  const at = (n) => {
    if (n.op === 'fp') return { k: 0, o: inside(0) };
    if (n.op === 'off' && n.base.op === 'fp') return { k: n.n, o: inside(n.n) };
    if (n.op === 'off') { const p = at(n.base); return p && { k: p.k + n.n, o: p.o }; }
    if (n.op === 'index') { const p = n.pk === 'lin' || n.pk === 'raw' ? at(n.base) : null, i = p && integer(n.i); return i === null ? null : { k: p.k + (n.neg ? -i : i) * n.scale, o: p.o }; }
    if (same.has(n.op)) return (n.op === 'conv' || n.op === 'same') && !(WORD.has(n.ty) && WORD.has(n.from)) ? null : n.op === 'ea' && n.pk !== 'lin' && n.pk !== 'raw' ? null : at(n.x);
    if (n.op === 'seq') return at(n.v);
    if (n.op === 'tee') return at(n.x);
    if (n.op === 'get') {
      if (known.has(n.v)) return known.get(n.v);
      const x = WORD.has(n.ty) ? defs.get(n.v) : null;
      known.set(n.v, null);
      const k = x ? at(x) : null;
      known.set(n.v, k);
      return k;
    }
    return null;
  };

  // ---- what is done with each object
  const spoil = (o) => { if (o && !o.bad) { o.bad = true; moving = true; } };
  let moving = false;
  /** An address used as a value: its object, and the one it has strayed into. An address made from none could be of any. */
  const escapes = ({ k, o }) => { if (o) { spoil(o); spoil(inside(k)); } else objects.forEach(spoil); };
  const part = (o, k, size, ty) => {
    if (o.bad) return;
    if (k < o.off || k + size > o.off + o.size || !SIZE[ty]) { spoil(o); return; }
    const was = o.parts.get(k);
    if (was?.size === size) {
      if (isF(was.ty) !== isF(ty)) spoil(o);
      else if (was.ty !== ty && !isF(ty)) was.ty = ['', 'i8', 'i16', '', 'i32'][size];
      return;
    }
    const over = [...o.parts].filter(([j, p]) => j < k + size && k < j + p.size);
    if (over.length) {
      // The word may reach past the object: a variable has the room, and a copy that takes less than all of it spoils it.
      const w = k - (k & 3), [[j, p]] = over;
      if (over.some(([, p]) => isF(p.ty)) || isF(ty) || k + size > w + 4) { spoil(o); return; }
      if (j === w && p.size === 4) return;
      for (const [j, p] of [...o.parts]) if (j < w + 4 && w < j + p.size) { if (isF(p.ty) || j < w || j + p.size > w + 4) { spoil(o); return; } o.parts.delete(j); }
      o.parts.set(w, { size: 4, ty: 'i32' });
      moving = true;
      return;
    }
    if (o.parts.size === MAX_PARTS) { spoil(o); return; }
    o.parts.set(k, { size, ty });
    moving = true;
  };
  const access = (p, ty, vol) => { const { k, o } = p; if (!o || o !== inside(k)) escapes(p); else if (vol || !SIZE[ty]) spoil(o); else part(o, k, SIZE[ty], ty); };
  const copies = [];
  const range = (p, n) => { const { k, o } = p; if (!o || k < o.off || k + n > o.off + o.size) { escapes(p); return null; } return o; };
  /** What an address does besides being one. */
  const beside = (n) => {
    if (n.op === 'seq') { n.s.forEach(see); beside(n.v); } else if (n.op === 'off' || n.op === 'index') beside(n.base); else if (n.op === 'tee' && !defs.get(n.v) && !unread(n.v)) see(n.x); else if (n.op === 'tee' || same.has(n.op)) beside(n.x);
  };
  const see = (n) => {
    if (n === null || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(see); return; }
    if (n.op === 'load' || n.s === 'store') {
      const k = at(n.addr);
      if (k === null) see(n.addr); else { access(k, n.ty, n.vol); beside(n.addr); }
      if (n.s) see(n.x);
      return;
    }
    if (n.s === 'copy' || n.s === 'zero') {
      const c = { n: n.n, zero: n.s === 'zero' };
      for (const side of n.s === 'copy' ? ['dst', 'src'] : ['dst']) {
        const k = at(n[side]);
        if (k === null) see(n[side]); else { c[side] = range(k, n.n); c[`${side}At`] = k.k; beside(n[side]); }
      }
      if (c.dst && c.dst === c.src) spoil(c.dst);
      copies.push(c);
      return;
    }
    if ((n.s === 'set' || n.op === 'tee' || (n.k === 'let' && !n.op)) && n.x && (defs.get(n.v) || unread(n.v)) && at(n.x) !== null) { beside(n.x); return; }
    // A bit-field's store names the variable its address is in.
    if (n.s === 'bfstore') { const j = at({ op: 'get', ty: 'p32', v: n.at }); if (j !== null) escapes(j); return; }
    const k = n.op ? at(n) : null;
    if (k !== null) { escapes(k); beside(n); return; }
    for (const x in n) see(n[x]);
  };
  for (const d of named) if (d === null) objects.forEach(spoil); else spoil(inside(d));
  see(f.spills); see(f.body);
  // Copies: a part of one side is a part of the other; what is read by a copy has no holes.
  do {
    moving = false;
    for (const c of copies) {
      for (const [a, k, b, j] of [[c.dst, c.dstAt, c.src, c.srcAt], [c.src, c.srcAt, c.dst, c.dstAt]]) {
        if (!a || a.bad) continue;
        for (const [p, { size, ty }] of [...a.parts]) {
          if (p >= k + c.n || p + size <= k) continue;
          if (p < k || p + size > k + c.n) { spoil(a); break; }
          if (b && !b.bad) part(b, p - k + j, size, ty);
        }
      }
      const o = c.src;
      if (o && !o.bad) for (let k = c.srcAt; k < c.srcAt + c.n && !o.bad;) {
        const p = o.parts.get(k);
        if (p) { k += p.size; continue; }
        const next = Math.min(c.srcAt + c.n, ...[...o.parts.keys()].filter((j) => j > k));
        const size = k % 4 === 0 && next - k >= 4 ? 4 : k % 2 === 0 && next - k >= 2 ? 2 : 1;
        part(o, k, size, `i${size * 8}`);
        k += size;
      }
    }
  } while (moving);
  const kept = objects.filter((o) => !o.bad);
  if (!kept.length) return 0;

  // ---- the function without them
  for (const o of kept) for (const p of o.parts.values()) { p.v = `_t${f.tmps++}`; f.vars.push({ v: p.v, ty: p.ty }); }
  const gone = new Set();   // the variables that stood for an address of theirs
  const mine = (p) => (p?.o && !p.o.bad ? p.o : null);
  const conv = (ty, from, x) => ({ op: 'conv', ty, from, x });
  const get = (v, ty) => ({ op: 'get', ty, v });
  const off = (base, n) => (n ? { op: 'off', ty: 'p32', base, n } : base);
  const fp = { op: 'fp', ty: 'p32' };
  const temp = (ty) => { const v = `_t${f.tmps++}`; f.vars.push({ v, ty }); return v; };
  const effects = (n) => (n.op === 'seq' ? [...steps(n.s), ...effects(n.v)] : n.op === 'off' || n.op === 'index' ? effects(n.base) : n.op === 'tee' || same.has(n.op) ? effects(n.x) : []);
  /** The part the `size` bytes at `k` are in, and how many bits up. */
  const within = (o, k) => { const p = o.parts.get(k); return p ? { p, up: 0 } : { p: o.parts.get(k - (k & 3)), up: (k & 3) * 8 }; };
  const num = (v) => ({ op: 'const', ty: 'i32', v: String(v) });
  /** `size` bytes of a word, `up` bits up it, as a `ty`. */
  const cutOut = (p, up, ty) => conv(ty, 'i32', up ? { op: 'shr', ty: 'i32', a: get(p.v, 'i32'), b: num(up) } : get(p.v, 'i32'));
  /** The word with `x`, a `ty`, put there. `x` is worked out first: it may set the word. */
  const putIn = (p, up, ty, x) => {
    const mask = SIZE[ty] === 1 ? 255 : 65535, low = { op: 'bin', ty: 'i32', o: '&', a: conv('i32', ty, x), b: num(mask) };
    return { op: 'bin', ty: 'i32', o: '|', a: up ? { op: 'shl', ty: 'i32', a: low, b: num(up) } : low, b: { op: 'bin', ty: 'i32', o: '&', a: get(p.v, 'i32'), b: num(~(mask << up)) } };
  };
  const inRange = (o, k, n) => [...o.parts].filter(([p]) => p >= k && p < k + n).sort((a, b) => a[0] - b[0]);
  const steps = (list) => list.flatMap(step);
  const one = (list) => (list.length === 1 ? list[0] : { s: 'drop', x: { op: 'seq', ty: 'i32', s: list, v: { op: 'const', ty: 'i32', v: '0' } } });
  const step = (s) => {
    if (s.s === 'store') {
      const o = mine(at(s.addr));
      if (!o) return [ex(s)];
      const { p, up } = within(o, at(s.addr).k), x = ex(s.x);
      if (p.size !== SIZE[s.ty]) {
        if (!check) return [...effects(s.addr), { s: 'set', v: p.v, x: putIn(p, up, s.ty, x) }];
        const v = temp(s.ty);
        return [{ ...s, addr: ex(s.addr), x: { op: 'tee', ty: s.ty, v, x: conv(s.ty, s.ty, x) } }, { s: 'set', v: p.v, x: putIn(p, up, s.ty, get(v, s.ty)) }];
      }
      if (check) return [{ ...s, addr: ex(s.addr), x: { op: 'tee', ty: p.ty, v: p.v, x: conv(p.ty, s.ty, x) } }];
      return [...effects(s.addr), { s: 'set', v: p.v, x: conv(p.ty, s.ty, x) }];
    }
    if (s.s === 'zero' || s.s === 'copy') {
      const target = at(s.dst), from = s.src ? at(s.src) : null, d = mine(target), o = mine(from), k = target && target.k, j = from && from.k;
      if (!d && !o) return [ex(s)];
      const to = d && inRange(d, k, s.n);
      if (check) return [ex(s), ...(to ?? []).map(([p, x]) => ({ s: 'set', v: x.v, x: { op: 'load', ty: x.ty, addr: off(fp, p) } }))];
      if (s.s === 'zero') return [...effects(s.dst), ...to.map(([, p]) => ({ s: 'set', v: p.v, x: { op: 'const', ty: p.ty, v: '0' } }))];
      const out = [];
      /** The side that is in memory: its address, worked out once. */
      const base = (n, i) => {
        if (i !== null) { out.push(...effects(n)); return off(fp, i); }
        const v = temp('p32');
        out.push({ s: 'set', v, x: ex(n) });
        return get(v, 'p32');
      };
      if (d && o) {
        out.push(...effects(s.dst), ...effects(s.src));
        for (const [p, x] of to) { const y = o.parts.get(p - k + j); out.push({ s: 'set', v: x.v, x: x.ty === y.ty ? get(y.v, y.ty) : conv(x.ty, y.ty, get(y.v, y.ty)) }); }
      } else if (d) {
        out.push(...effects(s.dst));
        const b = base(s.src, j);
        for (const [p, x] of to) out.push({ s: 'set', v: x.v, x: { op: 'load', ty: x.ty, addr: off(b, p - k) } });
      } else {
        const b = base(s.dst, k);
        out.push(...effects(s.src));
        for (const [p, x] of inRange(o, j, s.n)) out.push({ s: 'store', ty: x.ty, addr: off(b, p - j), x: get(x.v, x.ty) });
      }
      return out;
    }
    if (s.s === 'set' && !check && (defs.get(s.v) || unread(s.v)) && mine(at(s.x))) { if (!unread(s.v)) gone.add(s.v); return effects(s.x); }
    if (s.s === 'if') return [{ ...s, c: ex(s.c), a: one(step(s.a)), b: one(step(s.b)) }];
    return [ex(s)];
  };
  const ex = (n) => {
    if (n === null || typeof n !== 'object') return n;
    if (n.op === 'load') {
      const p0 = at(n.addr), o = mine(p0);
      if (o) {
        const { p, up } = within(o, p0.k);
        if (p.size !== SIZE[n.ty]) {
          const v = cutOut(p, up, n.ty), s = check ? [] : effects(n.addr);
          if (check) { const t = temp(n.ty); return { op: 'seq', ty: n.ty, s: [{ s: 'set', v: t, x: v }], v: { op: 'held', ty: n.ty, v: t, x: { ...n, addr: ex(n.addr) } } }; }
          return s.length ? { op: 'seq', ty: n.ty, s, v } : v;
        }
        if (check) return p.ty === n.ty ? { op: 'held', ty: n.ty, v: p.v, x: { ...n, addr: ex(n.addr) } } : { ...n, addr: ex(n.addr) };
        const s = effects(n.addr), v = p.ty === n.ty ? get(p.v, p.ty) : conv(n.ty, p.ty, get(p.v, p.ty));
        return s.length ? { op: 'seq', ty: n.ty, s, v } : v;
      }
    }
    const o = Array.isArray(n) ? [] : { ...n };
    for (const k in n) o[k] = (k === 's' && Array.isArray(n[k])) ? steps(n[k]) : ex(n[k]);
    if (o.op === 'seq' && !o.s.length) return o.v;
    return o;
  };
  const stmts = (list) => list.map((s) => {
    if (s.k === 'let' && !check && (defs.get(s.v) || unread(s.v)) && mine(at(s.x))) { if (!unread(s.v)) gone.add(s.v); return { k: 'do', s: effects(s.x) }; }
    const o = { ...s };
    for (const k in s) o[k] = k === 's' && Array.isArray(s[k]) ? steps(s[k]) : LISTS.has(k) && Array.isArray(s[k]) ? stmts(s[k])
      : k === 'segs' ? s.segs.map((g) => ({ ...g, pre: ex(g.pre), items: stmts(g.items) })) : ex(s[k]);
    return o;
  });
  // The entry steps are printed above the variables' declarations: they set some now, so they join the body.
  f.body = [{ k: 'do', s: steps(f.spills) }, ...stmts(f.body)];
  f.spills = [];
  tidy(f);
  let framed = false;
  const look = (n) => {
    if (typeof n === 'string' && gone.has(n)) throw new Error(`IR scalars: ${f.name}: ${n} is still used, and the object it pointed to is gone`);
    if (n === null || typeof n !== 'object') return;
    // Declared without a value, and set to the address later: the 0 lowering starts it from is no use of it.
    if (n.k === 'let' && !n.op && n.x?.op === 'const' && gone.has(n.v)) return;
    if (n.op === 'fp' || (n.k === 'dispatch' && (n.setjmp || n.fork)) || n.k === 'try' || n.op === 'text' || n.k === 'asm') framed = true;
    for (const k in n) if (k !== 'vars') look(n[k]);   // a statement expression declares its variables there
  };
  look(f.spills); look(f.body);
  if (!framed) f.frame = { ...f.frame, size: 0 };
  return kept.length;
}
const LISTS = new Set(['items', 'then', 'els', 'body', 'handler']);
