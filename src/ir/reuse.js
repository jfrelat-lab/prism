// reuse.js — a pass: a value just read from memory, or just stored there, is not read back.
//
// `s->l += f * s->b` reads s->b, then stores s->l, and the next line reads both again: each read is a call on the
// DataView, with its bounds check. Within a run of code with one way in, the first read (or the store) keeps its value
// in a variable and the later reads name it.
//
// WHAT IS KNOWN is a set of facts, "the T at this address is the value #n", walked in the order the printed
// JavaScript is evaluated. A fact is lost
//   - to a store that may touch its bytes: any store whose address is not the same base at a distance that misses it.
//     Types are not used to tell addresses apart: the programs PRISM compiles pun freely. Nor are objects' bounds, which
//     only C has: an address made from one global reaches another as soon as its distance leaves the first or is not
//     known (g1 + (g2 - g1), g1[i] past g1's end; tests/ub/, tools/gate-ub-faithful.mjs). Two places are told apart by
//     their distances from one base, or as a global's and the frame's, whose bytes the machine keeps apart;
//   - to a call, an assembler statement, a block copy, a bit-field written: all facts;
//   - to a label, a case, a loop's head: all facts, whatever jumps there knows others.
// WHERE TWO WAYS MEET with the same address and type known but not the same value, one variable set at the end of each way
// holds it, if it is asked for.
// AN INNERMOST LOOP keeps, at its head, the facts that hold both on entry and at the end of every turn. Where the value
// is another at each turn (`a[i] += x` with i fixed: stored, then read by the next turn) one variable carries it, set before the
// loop and at the end of each turn. The store stays, so nobody else can tell. Which facts those are is found by walking a
// copy of the loop as if all of them held, and again without those that did not, until none is lost.
// WHERE THE ADDRESS IS NOT KNOWN AT THE HEAD (`out[i] += x` where `out` is a field: the store might move `out` itself), the
// loop remembers the address it last stored at and the value, and asks at run time: a read of that same address is that
// value. Nothing is assumed, so it needs a loop that writes memory in one place only. The compare is lost where the
// address moves at every turn: only an address made of what the loop does not set is worth it.
// A volatile access neither makes nor uses a fact; a record's qualifier is not on its members' types, so a unit that
// has a volatile record is left alone. 64-bit values are left alone: the printer writes their halves
// where it wants them (pair64.js), which is not where this walk saw them.

import { knowing, fits } from './conversions.js';

const SIZE = { i8: 1, u8: 1, bool: 1, i16: 2, u16: 2, p16: 2, seg: 2, i32: 4, u32: 4, p32: 4, fn: 4, far: 4, huge: 4, f32: 4, f64: 8 };
const WORD = new Set(['i32', 'u32', 'p32', 'fn']);
const INT = new Set([...WORD, 'i8', 'u8', 'bool', 'i16', 'u16']);
const ARITH = new Set(['+', '-', '*', '&', '|', '^']);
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
/** What evaluating `n` does, without its value: the steps, in order. */
const effects = (n) => {
  if (n === null || typeof n !== 'object' || !acts(n)) return [];
  if (n.op === 'seq') return [...n.s, ...effects(n.v)];
  if (n.op === 'tee') return [{ s: 'set', v: n.v, x: n.x }];
  if (n.op === 'load' || n.op === 'off' || n.op === 'index' || ONE.has(n.op) || TWO.has(n.op)) return ['addr', 'base', 'i', 'x', 'a', 'b'].flatMap((k) => (n[k]?.op ? effects(n[k]) : []));
  return [{ s: 'drop', x: n }];
};
/** Statements whose ways in and out this walk does not follow. */
const TANGLED = new Set(['labelled', 'jump', 'dispatch', 'goto', 'try', 'asm', 'outcall', 'leave', 'vla', 'precharge', 'while', 'dowhile', 'for']);
/** Whether evaluating `n` may write memory. */
const touches = (n) => n !== null && typeof n === 'object' && (n.s === 'store' || n.s === 'copy' || n.s === 'zero' || n.op === 'call' || n.op === 'stmtexpr' || n.op === 'copyv' || Object.values(n).some(touches));
/** How many places of `n` may write memory. */
const writers = (n) => (n === null || typeof n !== 'object' ? 0
  : (n.s === 'store' || n.s === 'copy' || n.s === 'zero' || n.s === 'bfstore' || n.op === 'copyv' || n.op === 'stmtexpr' || (n.op === 'call' && n.k !== 'math' && n.k !== 'mathf') ? 1 : 0)
    + Object.values(n).reduce((sum, c) => sum + writers(c), 0));
/** The variables a loop sets, or null when it holds something not followed, another loop included. */
function setIn(loop) {
  const vars = new Set();
  const look = (n) => {
    if (n === null || typeof n !== 'object') return true;
    if (n !== loop && n.k && !n.op && TANGLED.has(n.k)) return false;
    if (n.op === 'stmtexpr' || n.s === 'bfstore' || n.op === 'copyv' || ((n.k === 'break' || n.k === 'continue') && !n.op && n.label)) return false;
    if (n.s === 'set' || n.op === 'tee' || (n.k === 'let' && !n.op)) vars.add(n.v);
    if (n.op === 'bfload' && n.at) vars.add(n.at);
    for (const k in n) if (!look(n[k])) return false;
    return true;
  };
  return look(loop) ? vars : null;
}
const acts = (n) => {
  if (n === null || typeof n !== 'object') return false;
  if (n.s || n.op === 'call' || n.op === 'tee' || n.op === 'copyv' || n.op === 'stmtexpr') return true;
  for (const k in n) if (acts(n[k])) return true;
  return false;
};

/** `check`: a read is made all the same, and held against the value that would have replaced it. */
export function reuse(f, { paged = false, window = false, volatileRecord = false, objectFrom = null } = {}, check = false) {
  // A page may fault and a window's byte is a device's register: a read there is not only a value.
  if (f.regs || volatileRecord || paged || window) return 0;
  unshare(f.body, new Set());
  const kind = knowing(f).kind;
  let ids = 0, reused = 0;
  const valueOf = new Map();                    // a load, or a variable this pass made -> the value it holds
  let facts = new Map(), alias = new Map();     // address and type -> fact; variable -> the address it holds

  // `gone`: control does not reach this point. `writes` and `epoch` say whether an address worked out earlier still stands.
  let gone = false, epoch = 0, turn = null;
  let walk = null;                              // the innermost loop being walked for good: { pair }
  const readAt = new Map();                     // a value read -> the address it was read at
  const writes = new Map();
  const forget = () => { facts = new Map(); alias = new Map(); gone = false; epoch++; };
  /** A call: it may write any memory, and a static kept in a variable of the module, but no variable of this function. */
  const called = () => {
    facts = new Map(); epoch++;
    for (const [k, x] of alias) if (k[0] !== '_' || x.vars.some((v) => v[0] !== '_')) alias.delete(k);
  };
  const leaves = () => { facts = new Map(); alias = new Map(); gone = true; };
  const now = () => ({ facts: new Map(facts), alias: new Map(alias), gone });
  const be = (s) => { facts = s.facts; alias = s.alias; gone = s.gone; };
  const stamp = (at) => at && { at, epoch, w: at.vars.map((v) => writes.get(v)) };
  const stands = (t) => t.at.vars.every((v, i) => writes.get(v) === t.w[i] && (v[0] === '_' || t.epoch === epoch));
  /** After two ways that meet: what both know. `ends`: the statements of each way, where a step may be put after the last. */
  const meet = (a, b, ends = null) => {
    if (a.gone || b.gone) { be(a.gone ? b : a); return; }
    for (const [k, x] of a.facts) {
      const y = b.facts.get(k);
      if (y === x) continue;
      if (ends && y && y.ty === x.ty) a.facts.set(k, { at: x.at, ty: x.ty, size: x.size, value: { b: `#${ids++}`, n: 0, vars: [] }, within: walk, ways: [[ends[0], x], [ends[1], y]] });
      else a.facts.delete(k);
    }
    for (const [k, x] of a.alias) if (b.alias.get(k) !== x) a.alias.delete(k);
    be(a);
  };
  const changed = (v) => {
    writes.set(v, (writes.get(v) ?? 0) + 1);
    for (const [k, x] of facts) if (x.at.vars.includes(v)) facts.delete(k);
    for (const [k, x] of alias) if (k === v || x.vars.includes(v)) alias.delete(k);
  };

  const slot = (n) => { const s = objectFrom && f.slots?.find((s) => n >= s.off && n < s.off + s.size); return s ? { fp: true, from: s.off, to: s.off + s.size } : undefined; };
  const global = (a) => { const s = objectFrom?.(a); return s ? { fp: false, from: a, to: a + s.size } : undefined; };
  /*
   * The object an access's bytes are in: only where its distance is known and lands inside the object it was made
   * from. g1 + (g2 - g1), or g1[i] with i past g1's end, is g2 on the machine (tests/ub/provenance.c). Two such
   * places with different bases are then a global's and the frame's (the same base compares distances).
   */
  const own = (at, size) => (at.o && (at.b === '' || at.b === '_fp') && at.n >= at.o.from && at.n + size <= at.o.to ? at.o : undefined);
  const apart = (a, b) => !!a && !!b && a.fp !== b.fp;
  /** An address, as a base and a distance: { b, n, vars, o }, vars being what the base's text depends on, o the object it was made from. */
  const made = (o, ...of) => {                  // a number worked out from others: the same text, the same number
    const p = of.map(place);
    if (!p.every(Boolean)) return null;
    const b = `(${o} ${p.map((x) => `${x.b}+${x.n}`).join(' ')})`;
    // A hash's rounds name their last two results in each new one: the text would double at every step.
    return b.length > 200 ? null : { b, n: 0, vars: p.flatMap((x) => x.vars) };
  };
  const place = (n) => {
    switch (n.op) {
      case 'gaddr': return { b: '', n: n.a, vars: [], o: global(n.a) };
      case 'fp': return { b: '_fp', n: 0, vars: [], o: slot(0) };
      case 'const': return WORD.has(n.ty) ? { b: '', n: Number(n.v) | 0, vars: [] } : null;
      case 'get': return !INT.has(n.ty) ? null : valueOf.get(n.v) ?? alias.get(n.v) ?? { b: n.v, n: 0, vars: [n.v] };
      case 'load': return INT.has(n.ty) ? valueOf.get(n) ?? null : null;
      case 'tee': case 'held': return WORD.has(n.ty) ? place({ op: 'get', ty: n.ty, v: n.v }) : null;
      case 'seq': return place(n.v);
      case 'paren': case 'same': return place(n.x);
      case 'conv': return WORD.has(n.ty) && WORD.has(n.from) ? place(n.x) : INT.has(n.ty) && INT.has(n.from) ? made(`${n.ty}<${n.from}`, n.x) : null;
      case 'neg': case 'com': return WORD.has(n.ty) ? made(n.op, n.x) : null;
      case 'shl': case 'shr': return WORD.has(n.ty) ? made(`${n.op} ${n.ty}`, n.a, n.b) : null;
      case 'bin': {
        if (!WORD.has(n.ty) || !ARITH.has(n.o)) return null;
        const c = n.o === '+' || n.o === '-' ? place(n.b) : null;
        if (c && c.b === '' && !c.o) { const a = place(n.a); return a && { ...a, n: (n.o === '+' ? a.n + c.n : a.n - c.n) | 0 }; }
        return made(n.o, n.a, n.b);
      }
      case 'ea': return n.pk === 'lin' || n.pk === 'raw' ? place(n.x) : null;
      case 'off': { const p = place(n.base); return p && { ...p, n: (p.n + n.n) | 0, ...(n.base.op === 'fp' ? { o: slot(n.n) } : {}) }; }
      case 'index': {
        const p = n.pk === 'lin' || n.pk === 'raw' ? place(n.base) : null, i = p && place(n.i), by = n.neg ? -n.scale : n.scale;
        if (!i) return p?.o ? { b: `?${ids++}`, n: 0, vars: [], o: p.o } : null;   // somewhere in that object
        return { b: i.b === '' ? p.b : `${p.b}+${by}*(${i.b})`, n: (p.n + Math.imul(by, i.n)) | 0, vars: [...p.vars, ...i.vars], o: i.o ? undefined : p.o };
      }
      default: return null;
    }
  };
  /** The variable that holds a fact's value, made where the value is when it is first asked for. */
  const holder = (x) => {
    x.asked = true;
    if (!x.v) {
      x.v = `_h${f.holders = (f.holders ?? 0) + 1}`;
      f.vars.push({ v: x.v, ty: x.ty });
      valueOf.set(x.v, valueOf.get(x.node) ?? x.value);
      if (x.ways) for (const [end, y] of x.ways) end.push({ k: 'do', s: [{ s: 'set', v: x.v, x: { op: 'get', ty: x.ty, v: holder(y) } }] });
      else if (x.store) x.store.x = { op: 'tee', ty: x.ty, v: x.v, x: x.store.x };
      else { const load = { ...x.node }; for (const k in x.node) delete x.node[k]; Object.assign(x.node, { op: 'tee', ty: x.ty, v: x.v, x: load }); }
    }
    return x.v;
  };
  const know = (at, ty, how) => {
    const value = { b: `#${ids++}`, n: 0, vars: [] };
    if (how.node) readAt.set(value.b, at);
    if (how.node) valueOf.set(how.node, value);
    facts.set(key(at, ty), { at, ty, size: SIZE[ty], value, within: walk, ...how });
  };
  const stored = (at, size) => {
    for (const [k, x] of facts) if (!at || (x.at.b !== at.b ? !apart(own(x.at, x.size), own(at, size)) : x.at.n < at.n + size && at.n < x.at.n + x.size)) facts.delete(k);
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
        if (x) {
          reused++;
          const s = check ? [] : effects(n.addr), v = { op: check ? 'held' : 'get', ty: n.ty, v: holder(x), ...(check ? { x: n } : {}) };
          return s.length ? { op: 'seq', ty: n.ty, s, v } : v;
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
        if (n.k !== 'math' && n.k !== 'mathf') called();
        return n;
      default: forget(); return n;
    }
  };
  const assigned = (v, x) => {
    const at = WORD.has(x.ty) ? place(x) : null;
    changed(v);
    if (at && !at.vars.includes(v)) alias.set(v, at);
  };
  const undone = [];                            // ifs that had no second way before this pass
  const steps = (list) => { for (const s of list) step(s); };
  const step = (s) => {
    switch (s.s) {
      case 'set': s.x = ex(s.x); assigned(s.v, s.x); return;
      case 'drop': s.x = ex(s.x); return;
      case 'store': {
        s.addr = ex(s.addr);
        // Before the value is worked out, which may change what the address was made of.
        const was = stamp(place(s.addr));
        s.x = ex(s.x);
        const at = was && stands(was) ? was.at : null;
        const read = walk && at && !s.vol && facts.get(key(at, s.ty));
        if (read && read.within === walk && read.node && read.ty === s.ty && fits(kind(s.x), s.ty)) walk.pair = { read, s };
        stored(at, SIZE[s.ty] ?? 8);
        if (at && !s.vol && SIZE[s.ty] && fits(kind(s.x), s.ty)) know(at, s.ty, { store: s });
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
  const stmts = (list) => {
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.k === 'while' || s.k === 'dowhile' || s.k === 'for') {
        const before = carry(s);
        if (before.length) list.splice(i++, 0, { k: 'do', s: before });
      } else if (s.k === 'continue' && turn) {
        const n = turn();
        if (n.length) list.splice(i++, 0, { k: 'do', s: n });
        leaves();
      } else stmt(s);
    }
  };

  /** One walk of a loop, whose head knows `facts`. `end()` is called where a turn ends, and gives the steps to put there. */
  const walkLoop = (s, end) => {
    const was = turn; turn = end;
    if (s.c && s.k !== 'dowhile') s.c = ex(s.c);
    stmts(s.body);
    const last = end();
    if (last.length) s.body.push({ k: 'do', s: last });
    forget();
    if (s.k === 'dowhile') s.c = ex(s.c);
    if (s.step) s.step = ex(s.step);
    turn = was;
    forget();
  };
  /** The one place of a loop that writes memory, when it stores back at an address the loop keeps to: see the top. */
  const remember = (s, sets, pair) => {
    const fixed = (at) => at.vars.every((v) => !sets.has(v)) && (at.b.match(/#\d+/g) ?? []).every((v) => readAt.has(v) && fixed(readAt.get(v)));
    if (!pair || !fixed(pair.read.at)) return [];
    const { ty } = pair.read, made = (t) => { const v = `_h${f.holders = (f.holders ?? 0) + 1}`; f.vars.push({ v, ty: t }); return v; };
    const here = made('p32'), last = made('p32'), value = made(ty), get = (v, t) => ({ op: 'get', ty: t, v });
    const node = pair.read.node.op === 'tee' ? pair.read.node.x : pair.read.node, load = { ...node, addr: get(here, 'p32') };
    const c = { op: 'cmp', ty: 'i1', o: '==', of: 'i32', a: { op: 'tee', ty: 'p32', v: here, x: node.addr }, b: get(last, 'p32') };
    for (const k in node) delete node[k];
    Object.assign(node, { op: 'cond', ty, c, a: check ? { op: 'held', ty, v: value, x: load } : get(value, ty), b: check ? structuredClone(load) : load });
    pair.s.x = { op: 'seq', ty, s: [{ s: 'set', v: value, x: pair.s.x }, { s: 'set', v: last, x: get(here, 'p32') }], v: get(value, ty) };
    reused++;
    return [{ s: 'set', v: last, x: { op: 'const', ty: 'i32', v: '-1' } }];   // no object is there
  };
  /** A loop; what to do before it is returned. */
  const carry = (s) => {
    const none = () => [], sets = setIn(s), entry = gone ? new Map() : new Map(facts);
    // A fact speaks of what its variables hold now, so `*p` read again after `p++` and a store there is carried like any other.
    // What ends a turn, after the last statement, may not touch memory; an interrupt taken at a safepoint may.
    const single = writers(s) === 1;
    const quiet = (s.sp ?? null) === null && !(s.step && touches(s.step)) && !(s.k === 'dowhile' && touches(s.c));
    const addresses = sets && new Map([...alias].filter(([k, x]) => !sets.has(k) && k[0] === '_' && x.vars.every((v) => v[0] === '_' && !sets.has(v))));
    const final = (end) => {
      const outer = walk; walk = sets && quiet && single ? { pair: null } : null;
      walkLoop(s, end);
      const { pair } = walk ?? {}; walk = outer;
      return remember(s, sets, pair);
    };
    let live = sets && quiet ? [...entry].map(([k, x]) => ({ k, x, moves: false })) : [];
    const enter = (heads) => { forget(); for (const h of heads) facts.set(h.k, h.head); if (addresses) alias = new Map(addresses); };
    for (let round = 0; live.length; round++) {
      if (round === 8) { live = []; break; }
      const copy = structuredClone(s), vars = f.vars.length, holders = f.holders, count = reused;
      const heads = live.map((h, i) => ({ ...h, head: h.moves ? { at: h.x.at, ty: h.x.ty, size: h.x.size, value: { b: `#${ids++}`, n: 0, vars: [] }, v: `_hd${i}` } : { ...h.x, v: `_hd${i}` } }));
      for (const h of heads) valueOf.set(h.head.v, h.head.value);
      enter(heads);
      let lost = false;
      walkLoop(copy, () => {
        if (!gone) for (const [i, h] of heads.entries()) {
          const x = facts.get(h.k);
          if (!x) live[i].dead = lost = true;
          else if (x !== h.head && !h.moves) live[i].moves = lost = true;
        }
        return [];
      });
      f.vars.length = vars; f.holders = holders; reused = count;
      for (const [i, h] of heads.entries()) live[i].asked = !!h.head.asked;
      live = live.filter((h) => !h.dead);
      if (!lost) { live = live.filter((h) => h.asked); break; }
    }
    if (!live.length) { forget(); if (addresses) alias = addresses; return final(none); }
    const before = [];
    for (const h of live) {
      const v = holder(h.x);
      if (!h.moves) { h.head = h.x; continue; }
      const mine = `_h${f.holders = f.holders + 1}`;
      f.vars.push({ v: mine, ty: h.x.ty });
      h.head = { at: h.x.at, ty: h.x.ty, size: h.x.size, value: { b: `#${ids++}`, n: 0, vars: [] }, v: mine };
      valueOf.set(mine, h.head.value);
      before.push({ s: 'set', v: mine, x: { op: 'get', ty: h.x.ty, v } });
    }
    enter(live);
    return [...before, ...final(() => {
      if (gone) return [];
      if (live.some((h) => !facts.has(h.k) || (!h.moves && facts.get(h.k) !== h.head))) throw new Error(`IR reuse: ${f.name}: a loop's fact was lost on the second walk`);
      // Every source is read before any is set: one carried value may be another's next.
      const moves = live.filter((h) => h.moves).map((h) => ({ h, x: facts.get(h.k) })).filter(({ h, x }) => x !== h.head).map(({ h, x }) => ({ to: h.head.v, from: holder(x), ty: h.x.ty }));
      const clash = moves.some((m, i) => moves.some((o, j) => j > i && o.from === m.to));
      if (!clash) return moves.map((m) => ({ s: 'set', v: m.to, x: { op: 'get', ty: m.ty, v: m.from } }));
      const tmp = moves.map((m) => { const v = `_h${f.holders = f.holders + 1}`; f.vars.push({ v, ty: m.ty }); return v; });
      return [...moves.map((m, i) => ({ s: 'set', v: tmp[i], x: { op: 'get', ty: m.ty, v: m.from } })), ...moves.map((m, i) => ({ s: 'set', v: m.to, x: { op: 'get', ty: m.ty, v: tmp[i] } }))];
    })];
  };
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
        const none = !s.els;
        stmts(s.els ??= []);
        const b = now();
        if (Array.isArray(s.then)) meet(a, b, [s.then, s.els]); else meet(a, b);
        if (none) undone.push(s);
        return;
      }
      case 'block': if (s.mark) forget(); stmts(s.items); if (s.mark) forget(); return;
      case 'break': case 'jump': case 'leave': case 'continue': leaves(); return;
      case 'switch': s.d = ex(s.d); fresh(s.items); return;
      case 'labelled': if (s.loop) forget(); stmts(s.items); forget(); return;
      case 'try': fresh(s.body); fresh(s.handler); return;
      case 'dispatch': for (const g of s.segs) fresh(g.items); return;
      case 'ret': if (s.x) s.x = ex(s.x); leaves(); return;
      default: forget();
    }
  };
  stmts(f.body);
  for (const s of undone) if (!s.els.length) s.els = null;
  return reused;
}
