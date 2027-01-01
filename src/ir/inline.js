// inline.js — a pass: a call of a small straight-line function becomes the function's own expressions.
//
// `out[i] += weight(i, j) * u[j]`, or C++'s v[i] and v.size(): V8 inlines the call by itself, but only after the text
// is fixed, so the passes here see a call, which may have written anything. In place of it the arguments are set to
// fresh variables, in order, the function's steps follow, and its result is the value.
//
// WHAT IS TAKEN: a function of the same unit called by name, with no loop, no jump, no 64-bit value, no record parameter,
// nothing after a return (which leaves a return inside a branch only where it ends the function, and changes nothing),
// no variable arguments, no assembler. Its frame, if it has one, becomes a part of the caller's. Its IR is made on demand
// (index.js template), its own calls inlined first; a function met while its own copy is being made stays a call,
// so a recursive one is copied once. LIMIT is on the size of the copy, with RECORD more for
// each record passed or returned, which a call has to put in memory; GROWTH on what one caller may reach: V8 does not optimise a function
// whose bytecode is above 60 KB, and a node is about five bytes of it.
//
// A function that was inlined can no longer be replaced from outside (program.F[name] = ...): the names are kept, and
// doing so is an error (compile.js wireRebind). `compile.keep: [names]` says which must stay calls.
//
// IN A LOOP a call may take more: a function with `if`s (each a step that picks one of two runs of steps) and up to
// LOOP_LIMIT in size. A raycaster's per-pixel function is the shape: V8 will not inline it by itself, being past its
// 460-byte limit, and a call per pixel cost Anarch RE's walls a quarter of their time.

import { tidy } from './tidy.js';

const LIMIT = 90, RECORD = 60, GROWTH = 6000, FRAME = 256, LOOP_LIMIT = 600, LOOP_SCAN = 900;
const OPS = new Set(['const', 'gaddr', 'get', 'conv', 'neg', 'com', 'b2i', 'eqz', 'nez', 'not', 'ea', 'paren', 'fit', 'num.u32',
  'fp', 'bin', 'shl', 'shr', 'cmp', 'ptrdiff', 'and', 'or', 'cond', 'off', 'index', 'load', 'seq', 'tee', 'call']);
const CALLS = new Set(['direct', 'math', 'mathf', 'mathe', 'ptr', 'table', 'rt']);
const FRAMED = new Set(['alloca', '__prism_setjmp', '__prism_fork']);
const INT = new Set(['i8', 'u8', 'bool', 'i16', 'u16', 'i32', 'u32', 'p32', 'fn', 'agg']);
const cls = (ty) => (INT.has(ty) ? 'i' : ty === 'f32' || ty === 'f64' ? 'f' : null);

const NEVER = new Set(['str', 'stmtexpr', 'while', 'do', 'switch', 'goto', 'gotoexpr', 'label', 'func', 'asm', 'asmmsvc', 'asmborland']);
/** Whether declaration `d` is worth lowering to find out. A string would be given its address out of turn. */
export function candidate(d) {
  if (d.n !== 'func' || d.weak || (d.weakDuplicate && !d.comdat?.weakDef) || d.type.variadic || d.body?.n !== 'block' || d.body.items.length > 16) return false;
  let left = LOOP_SCAN;
  const look = (n) => {
    if (n === null || typeof n !== 'object') return true;
    if (Array.isArray(n)) return n.every(look);
    if (n.n && (NEVER.has(n.n) || --left < 0 || (n.n === 'vardecl' && n.storage))) return false;
    for (const k in n) if (k !== 'type' && k !== 'loc' && k !== 'sym' && !look(n[k])) return false;
    return true;
  };
  return look(d.body);
}

/** Nodes that will be some code: a conversion from a type to itself is none (conversions.js takes it away). */
export const size = (n) => {
  if (n === null || typeof n !== 'object') return 0;
  let k = (n.op || n.s || n.k) && !(n.op === 'conv' && n.ty === n.from) && n.op !== 'paren' && n.op !== 'ea' ? 1 : 0;
  for (const x in n) k += size(n[x]);
  return k;
};

/** The type a variable is read or set as. */
function usedAs(n, v) {
  if (n === null || typeof n !== 'object') return null;
  if ((n.op === 'get' || n.op === 'tee') && n.v === v) return n.ty;
  if (n.s === 'set' && n.v === v) return n.x.ty;
  for (const k in n) { const ty = usedAs(n[k], v); if (ty) return ty; }
  return null;
}

/** What a call of `f` is replaced with: { params: [{ v, ty }], vars, steps, x }, or null if it has to stay a call. */
export function template(f, types) {
  if (f.params[0] === '_sret') types = ['agg', ...types];
  if (f.regs || f.region || f.shared || f.frame.size > FRAME || f.frame.limit !== undefined || f.halved?.length || f.params.length !== types.length) return null;
  if (types.some((ty) => !cls(ty)) || (f.ret !== 'void' && !cls(f.ret))) return null;
  const steps = [...f.spills], own = new Map(f.params.map((v, i) => [v, types[i]]));
  for (const x of f.vars) { if (!x.ty || !cls(x.ty) || x.init !== undefined || x.vla) return null; own.set(x.v, x.ty); }
  let x = null, left = false, branchy = false;
  /** Several steps as one: a sequence whose value is dropped. */
  const one = (list) => (list.length === 1 ? list[0] : { s: 'drop', x: list.length ? { op: 'seq', ty: 'i32', s: list, v: { op: 'const', ty: 'i32', v: 0 } } : { op: 'const', ty: 'i32', v: 0 } });
  const flat = (list, out) => list.every((s) => {
    if (left) return false;
    switch (s.k) {
      case 'do': out.push(...s.s); return true;
      case 'let': {
        // A local declared without a value starts from an int's 0, whatever its type.
        const ty = s.x?.op === 'const' ? usedAs(f.body, s.v) ?? s.x.ty : s.x?.ty;
        if (own.has(s.v) || !cls(ty)) return false;
        own.set(s.v, ty);
        out.push({ s: 'set', v: s.v, x: cls(ty) === cls(s.x.ty) ? s.x : { ...s.x, ty } });
        return true;
      }
      case 'block': return !s.mark && flat(s.items, out);
      case 'if': {
        const a = [], b = [];
        if (!flat(s.then, a) || (s.els && !flat(s.els, b))) return false;
        branchy = true;
        out.push({ s: 'if', c: s.c, a: one(a), b: one(b) });
        return true;
      }
      case 'ret': x = s.sret ? { op: 'get', ty: 'agg', v: '_sret' } : s.x ?? null; left = true; return !s.fork;
      default: return false;
    }
  });
  if (!flat(f.body, steps) || (f.ret !== 'void' && !x)) return null;
  // A conversion names the record or array it takes an address from.
  const plain = (n) => {
    if (n === null || typeof n !== 'object') return true;
    if (Array.isArray(n)) return n.every(plain);
    if (n.k && !n.op) return false;
    if (n.op && (!OPS.has(n.op) || (!cls(n.ty) && n.ty !== 'i1' && n.ty !== 'void'))) return false;
    if (n.op === 'conv' && !cls(n.from) && n.from !== 'i1') return false;
    if (n.op === 'call' && (!CALLS.has(n.k) || FRAMED.has(n.f))) return false;
    if (typeof n.s === 'string' && !['set', 'drop', 'store', 'if', 'copy', 'zero'].includes(n.s)) return false;
    if (n.s === 'store' && !cls(n.ty)) return false;
    return Object.values(n).every(plain);
  };
  if (!plain(steps) || !plain(x)) return null;
  const n = size(steps) + size(x), small = !branchy && n <= LIMIT + RECORD * types.filter((ty) => ty === 'agg').length;
  if (!small && n > LOOP_LIMIT) return null;
  // `loopOnly`: too big, or branching, to be worth it where the call is not repeated.
  return { params: types.map((ty, i) => ({ v: f.params[i], ty })), own: [...own], steps, x, frame: f.frame, slots: f.slots, loopOnly: !small };
}

/** `templateOf(name)`: the function's template or null. `taken`: the set of names this pass put in place of a call. */
export function inline(f, { templateOf, taken }) {
  // Visual C++'s assembler names its operands by their distance in the frame, which a longer frame leaves alone.
  if (f.regs?.isa === '8086' || f.shared || !templateOf) return 0;
  let total = size(f.body), calls = 0;
  const put = (n, inLoop) => {
    if (n.op !== 'call' || n.k !== 'direct' || total > GROWTH) return n;
    const t = templateOf(n.f);
    if (!t || (t.loopOnly && !inLoop) || n.a.length !== t.params.length || n.a.some((a, i) => cls(a.ty) !== cls(t.params[i].ty))) return n;
    const name = new Map();
    for (const [v, ty] of t.own) { const to = `_t${f.tmps++}`; name.set(v, to); f.vars.push({ v: to, ty }); }
    // Two calls in one expression may be under way at once: each has its own room.
    const { align } = t.frame, base = Math.ceil(f.frame.size / align) * align;
    if (t.frame.size) {
      f.frame = { ...f.frame, size: base + t.frame.size, align: Math.max(f.frame.align, align) };
      for (const s of t.slots) f.slots.push({ off: base + s.off, size: s.size });
    }
    const mine = (x) => {
      if (x === null || typeof x !== 'object') return x;
      // One distance from the frame, not two: it names the object (scalars.js).
      if (x.op === 'off' && x.base.op === 'fp') return { ...x, n: x.n + base };
      if (x.op === 'fp') return base ? { op: 'off', ty: 'p32', base: x, n: base } : x;
      if (Array.isArray(x)) return x.map(mine);
      const o = {};
      for (const k in x) o[k] = k === 'v' && typeof x.v === 'string' && x.op !== 'const' && name.has(x.v) ? name.get(x.v) : mine(x[k]);
      return o;
    };
    const s = [...n.a.map((x, i) => ({ s: 'set', v: name.get(t.params[i].v), x })), ...mine(t.steps)];
    total += size(t.steps) + size(t.x); calls++;
    taken.add(n.f);
    const v = t.x ? mine(t.x) : { op: 'const', ty: 'i32', v: 0 };
    return s.length ? { op: 'seq', ty: v.ty, s, v } : v;
  };
  const LOOPS = new Set(['for', 'while', 'dowhile']);
  const walk = (n, inLoop) => {
    if (n === null || typeof n !== 'object') return n;
    const deeper = inLoop || LOOPS.has(n.k);
    for (const k in n) n[k] = walk(n[k], deeper);
    return put(n, inLoop);
  };
  walk(f.body, false);
  if (calls) tidy(f);
  return calls;
}
