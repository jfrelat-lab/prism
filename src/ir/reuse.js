// reuse.js — a pass: a value just read from memory, or just stored there, is not read back.
//
// `s->l += f * s->b` reads s->b, then stores s->l, and the next line reads both again: each read is a call on the
// DataView, with its bounds check. Within a run of code with one way in, the first read (or the store) keeps its value
// in a variable and the later reads name it.
//
// WHAT IS KNOWN is a set of facts, "the T at this address is the value #n", walked in the order the printed
// JavaScript is evaluated. A fact is lost
//   - to a store that may touch its bytes: any store whose address is not the same base at a distance that misses it.
//     Types are not used to tell addresses apart: the programs PRISM compiles pun freely;
//   - to a call, an assembler statement, a block copy, a bit-field written: all facts;
//   - to a label, a case, a loop's head: all facts, whatever jumps there knows others.
// A volatile access neither makes nor uses a fact; a record's qualifier is not on its members' types, so a unit that
// has a volatile record is left alone. 64-bit values are left alone: the printer writes their halves
// where it wants them (pair64.js), which is not where this walk saw them.

import { knowing, fits } from './conversions.js';

const SIZE = { i8: 1, u8: 1, bool: 1, i16: 2, u16: 2, p16: 2, seg: 2, i32: 4, u32: 4, p32: 4, fn: 4, far: 4, huge: 4, f32: 4, f64: 8 };
const WORD = new Set(['i32', 'u32', 'p32', 'fn']);
/** Types read with one accessor share a fact. */
const READ = { bool: 'u8', p16: 'u16', seg: 'u16', u32: 'i32', p32: 'i32', fn: 'i32', far: 'i32', huge: 'i32' };
const key = (at, ty) => `${at.b}|${at.n}|${READ[ty] ?? ty}`;
const is64 = (ty) => ty === 'i64' || ty === 'u64';
const ONE = new Set(['conv', 'same', 'neg', 'com', 'fit', 'b2i', 'eqz', 'nez', 'not', 'ea', 'paren', 'fist', 'fist.u', 'u32', 'num.u32',
  'seg.lin', 'seg.far', 'far.lin', 'lin.far', 'far.seg', 'lin.seg', 'far.near']);
const LEAF = new Set(['const', 'gaddr', 'get', 'fp', 'up', 'text']);
const TWO = new Set(['bin', 'shl', 'shr', 'cmp', 'ptrdiff']);

/** Each node once: lowering names one address in a load and in the store after it. */
function unshare(n, seen) {
  for (const k in n) {
    const c = n[k];
    if (c === null || typeof c !== 'object') continue;
    if (seen.has(c)) n[k] = structuredClone(c); else { seen.add(c); unshare(c, seen); }
  }
}
const acts = (n) => {
  if (n === null || typeof n !== 'object') return false;
  if (n.s || n.op === 'call' || n.op === 'tee' || n.op === 'copyv' || n.op === 'stmtexpr') return true;
  for (const k in n) if (acts(n[k])) return true;
  return false;
};

/** `check`: a read is made all the same, and held against the value that would have replaced it. */
export function reuse(f, { paged = false, window = false, volatileRecord = false } = {}, check = false) {
  // A page may fault and a window's byte is a device's register: a read there is not only a value.
  if (f.regs || volatileRecord || paged || window) return 0;
  unshare(f.body, new Set());
  const kind = knowing(f).kind;
  let ids = 0, reused = 0;
  const valueOf = new Map();                    // a load, or a variable this pass made -> the value it holds
  let facts = new Map(), alias = new Map();     // address and type -> fact; variable -> the address it holds

  const forget = () => { facts = new Map(); alias = new Map(); };
  const now = () => ({ facts: new Map(facts), alias: new Map(alias) });
  const be = (s) => { facts = s.facts; alias = s.alias; };
  /** After two ways that meet: what both know. */
  const meet = (a, b) => {
    for (const [k, x] of a.facts) if (b.facts.get(k) !== x) a.facts.delete(k);
    for (const [k, x] of a.alias) if (b.alias.get(k) !== x) a.alias.delete(k);
    be(a);
  };
  const changed = (v) => {
    for (const [k, x] of facts) if (x.at.vars.includes(v)) facts.delete(k);
    for (const [k, x] of alias) if (k === v || x.vars.includes(v)) alias.delete(k);
  };

  /** An address, as a base and a distance: { b, n, vars }, vars being what the base's text depends on. */
  const place = (n) => {
    switch (n.op) {
      case 'gaddr': return { b: '', n: n.a, vars: [] };
      case 'fp': return { b: '_fp', n: 0, vars: [] };
      case 'const': return WORD.has(n.ty) ? { b: '', n: Number(n.v) | 0, vars: [] } : null;
      case 'get': return !WORD.has(n.ty) ? null : valueOf.get(n.v) ?? alias.get(n.v) ?? { b: n.v, n: 0, vars: [n.v] };
      case 'load': return WORD.has(n.ty) ? valueOf.get(n) ?? null : null;
      case 'tee': case 'held': return WORD.has(n.ty) ? place({ op: 'get', ty: n.ty, v: n.v }) : null;
      case 'seq': return place(n.v);
      case 'paren': case 'same': return place(n.x);
      case 'conv': return WORD.has(n.ty) && WORD.has(n.from) ? place(n.x) : null;
      case 'ea': return n.pk === 'lin' || n.pk === 'raw' ? place(n.x) : null;
      case 'off': { const p = place(n.base); return p && { ...p, n: (p.n + n.n) | 0 }; }
      case 'index': {
        const p = n.pk === 'lin' || n.pk === 'raw' ? place(n.base) : null, i = p && place(n.i), by = n.neg ? -n.scale : n.scale;
        return i && { b: i.b === '' ? p.b : `${p.b}+${by}*(${i.b})`, n: (p.n + Math.imul(by, i.n)) | 0, vars: [...p.vars, ...i.vars] };
      }
      default: return null;
    }
  };
  /** The variable that holds a fact's value, made where the value is when it is first asked for. */
  const holder = (x) => {
    if (!x.v) {
      x.v = `_h${f.holders = (f.holders ?? 0) + 1}`;
      f.vars.push({ v: x.v, ty: x.ty });
      valueOf.set(x.v, valueOf.get(x.node) ?? x.value);
      if (x.store) x.store.x = { op: 'tee', ty: x.ty, v: x.v, x: x.store.x };
      else { const load = { ...x.node }; for (const k in x.node) delete x.node[k]; Object.assign(x.node, { op: 'tee', ty: x.ty, v: x.v, x: load }); }
    }
    return x.v;
  };
  const know = (at, ty, how) => {
    const value = { b: `#${ids++}`, n: 0, vars: [] };
    if (how.node) valueOf.set(how.node, value);
    facts.set(key(at, ty), { at, ty, size: SIZE[ty], value, ...how });
  };
  const stored = (at, size) => {
    for (const [k, x] of facts) if (!at || x.at.b !== at.b || (x.at.n < at.n + size && at.n < x.at.n + x.size)) facts.delete(k);
  };

  /** An expression, in the order it is evaluated; what stands in its place. */
  const ex = (n) => {
    if (LEAF.has(n.op)) return n;
    if (is64(n.ty)) { if (acts(n)) forget(); return n; }
    if (ONE.has(n.op)) { n.x = ex(n.x); return n; }
    if (TWO.has(n.op)) { n.a = ex(n.a); n.b = ex(n.b); return n; }
    switch (n.op) {
      case 'off': n.base = ex(n.base); return n;
      case 'index': case 'farindex': n.base = ex(n.base); n.i = ex(n.i); return n;
      case 'load': {
        n.addr = ex(n.addr);
        const at = !n.vol && SIZE[n.ty] ? place(n.addr) : null;
        if (!at) return n;
        const x = facts.get(key(at, n.ty));
        if (x && !acts(n.addr)) {
          reused++;
          return check ? { op: 'held', ty: n.ty, v: holder(x), x: n } : { op: 'get', ty: n.ty, v: holder(x) };
        }
        know(at, n.ty, { node: n });
        return n;
      }
      case 'and': case 'or': {
        n.a = ex(n.a);
        const short = now();
        n.b = ex(n.b);
        meet(short, now());
        return n;
      }
      case 'cond': {
        n.c = ex(n.c);
        const other = now();
        n.a = ex(n.a);
        const a = now();
        be(other);
        n.b = ex(n.b);
        meet(a, now());
        return n;
      }
      case 'seq': steps(n.s); n.v = ex(n.v); return n;
      case 'tee': n.x = ex(n.x); assigned(n.v, n.x); return n;
      case 'call':
        if (n.f && typeof n.f === 'object') n.f = ex(n.f);
        n.a = n.a.map(ex);
        if (n.k !== 'math' && n.k !== 'mathf') forget();
        return n;
      default: forget(); return n;
    }
  };
  const assigned = (v, x) => {
    const at = WORD.has(x.ty) ? place(x) : null;
    changed(v);
    if (at && !at.vars.includes(v)) alias.set(v, at);
  };
  const steps = (list) => { for (const s of list) step(s); };
  const step = (s) => {
    switch (s.s) {
      case 'set': s.x = ex(s.x); assigned(s.v, s.x); return;
      case 'drop': s.x = ex(s.x); return;
      case 'store': {
        s.addr = ex(s.addr);
        // Before the value is worked out, which may change what the address was made of.
        const at = place(s.addr);
        s.x = ex(s.x);
        stored(at?.vars.length && acts(s.x) ? null : at, SIZE[s.ty] ?? 8);
        if (at && !s.vol && SIZE[s.ty] && !acts(s.x) && fits(kind(s.x), s.ty)) know(at, s.ty, { store: s });
        return;
      }
      case 'if': {
        s.c = ex(s.c);
        const other = now();
        step(s.a);
        const a = now();
        be(other);
        step(s.b);
        meet(a, now());
        return;
      }
      default: forget();
    }
  };
  const fresh = (list) => { forget(); stmts(list); forget(); };
  const stmts = (list) => { for (const s of list) stmt(s); };
  const stmt = (s) => {
    switch (s.k) {
      case 'do': steps(s.s); return;
      case 'let': s.x = ex(s.x); assigned(s.v, s.x); return;
      case 'if': {
        s.c = ex(s.c);
        const other = now();
        stmts(s.then);
        const a = now();
        be(other);
        if (s.els) stmts(s.els);
        meet(a, now());
        return;
      }
      case 'while': forget(); s.c = ex(s.c); stmts(s.body); forget(); return;
      case 'dowhile': fresh(s.body); s.c = ex(s.c); forget(); return;
      case 'for':
        forget();
        if (s.c) s.c = ex(s.c);
        fresh(s.body);
        if (s.step) s.step = ex(s.step);
        forget();
        return;
      case 'switch': s.d = ex(s.d); fresh(s.items); return;
      case 'labelled': if (s.loop) forget(); stmts(s.items); forget(); return;
      case 'try': fresh(s.body); fresh(s.handler); return;
      case 'dispatch': for (const g of s.segs) fresh(g.items); return;
      case 'ret': if (s.x) s.x = ex(s.x); forget(); return;
      default: forget();
    }
  };
  stmts(f.body);
  return reused;
}
