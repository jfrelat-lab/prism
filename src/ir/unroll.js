// unroll.js — a pass: a short loop that always runs the same few turns is written out, a copy of the body for each.
//
// `for (k = 0; k < 4; k++) r.lane[k] = a.lane[k] + b.lane[k]`, or a vector's `for (i = 0; i < 3; i++)`. A turn by turn
// subscript is one no pass can follow; written out it is a number, the object it is in can be kept in variables
// (scalars.js), and a function made of such a loop is one inline.js can take.
//
// WHAT IS TAKEN: `for`, its counter a JavaScript variable set to a number just before, compared with a number, moved by
// a number, and set nowhere else in it; TURNS at most, SIZE at most once written out; a body of plain steps and ifs, with
// no way out of the loop. The counter keeps the value it ends with. A name the body alone uses is another one in each
// copy, so that a variable set once is still set once. The loop's safepoint goes with it: it ends by itself.

import { size } from './inline.js';
import { tidy } from './tidy.js';

const TURNS = 8, SIZE = 480;
const WORD = new Set(['i32', 'u32', 'p32']);
const PLAIN = new Set(['do', 'let', 'if', 'block']);
const wrap = (ty, v) => (ty === 'i32' ? v | 0 : v >>> 0);
const FOLD = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => Math.imul(a, b), '&': (a, b) => a & b, '|': (a, b) => a | b, '^': (a, b) => a ^ b, '/': (a, b) => (b ? Math.trunc(a / b) : null), '%': (a, b) => (b ? a % b : null) };
const HOLDS = { '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b, '==': (a, b) => a === b, '!=': (a, b) => a !== b };
const NONE = () => null;
// An unsigned number too is held as an int32.
const num = (ty, v) => ({ op: 'const', ty, v: String(v | 0) });

/** The number `n` is, `of(v)` being the one the variable `v` holds; null if it is not one. */
export function value(n, of = NONE) {
  if (!WORD.has(n.ty) && n.ty !== 'i1') return null;
  switch (n.op) {
    case 'const': return wrap(n.ty, Number(n.v));
    case 'get': return of(n.v);
    case 'conv': { const v = WORD.has(n.from) && WORD.has(n.x.ty) ? value(n.x, of) : null; return v === null ? null : wrap(n.ty, v); }
    case 'neg': { const v = value(n.x, of); return v === null ? null : wrap(n.ty, -v); }
    case 'bin': { const f = FOLD[n.o], a = f ? value(n.a, of) : null, b = a === null ? null : value(n.b, of), v = b === null ? null : f(a, b); return v === null ? null : wrap(n.ty, v); }
    case 'cmp': {
      if (!WORD.has(n.of) || !HOLDS[n.o]) return null;
      const a = value(n.a, of), b = a === null ? null : value(n.b, of);
      return b === null ? null : HOLDS[n.o](wrap(n.of, a), wrap(n.of, b));
    }
    default: return null;
  }
}

/** What the counter is after `step`, whose temporaries are its own; null if it does anything else. */
function moved(step, k, at) {
  const own = new Map();
  let now = at;
  const val = (n) => value(n, (v) => (v === k ? now : own.get(v) ?? null));
  const go = (n) => {
    if (n.op === 'seq') { for (const s of n.s) if (s.s === 'drop' ? go(s.x) === null : s.s !== 'set' || !set(s.v, s.x)) return null; return go(n.v); }
    if (n.op === 'tee') return set(n.v, n.x) ? val({ op: 'get', ty: n.ty, v: n.v }) : null;
    return val(n);
  };
  const set = (v, x) => { const r = go(x); if (r === null) return false; if (v === k) now = r; else if (/^_t\d+$/.test(v)) own.set(v, r); else return false; return true; };
  return go(step) === null ? null : now;
}

/** The number the statement leaves in `k`, when that is the last thing it does. */
function leaves(s, k) {
  if (s?.k === 'let') return s.v === k ? value(s.x) : null;
  let n = s?.k === 'do' ? s.s.at(-1) : null;
  if (n?.s === 'drop' && n.x.op === 'tee') n = n.x;
  return n && (n.s === 'set' || n.op === 'tee') && n.v === k ? value(n.x) : null;
}

/** The names set in `body` before anything reads them, or null if it holds something a copy cannot be made of. */
function names(body, k) {
  const first = new Map();
  let ok = true;
  const look = (n) => {
    if (!ok || n === null || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(look); return; }
    if (n.k && !n.op && (!PLAIN.has(n.k) || n.mark)) { ok = false; return; }
    if (n.ty === 'i64' || n.ty === 'u64' || n.op === 'text' || n.op === 'up' || n.op === 'stmtexpr' || n.op === 'bfload' || n.s === 'bfstore') { ok = false; return; }
    const sets = n.s === 'set' || n.op === 'tee' || (n.k === 'let' && !n.op);
    if (sets) { look(n.x); if (n.v === k) ok = false; if (!first.has(n.v)) first.set(n.v, n.k === 'let' ? 'let' : 'set'); return; }
    if (n.op === 'get') { if (!first.has(n.v)) first.set(n.v, 'get'); return; }
    for (const x in n) look(n[x]);
  };
  look(body);
  return ok ? first : null;
}

export function unroll(f) {
  if (f.regs?.isa === '8086' || f.region || f.shared) return 0;
  let done = 0;
  const reads = (n, v) => (n === null || typeof n !== 'object' ? 0 : (n.v === v && n.op !== 'const' ? 1 : 0) + Object.values(n).reduce((a, x) => a + reads(x, v), 0));
  /** The turns of loop `s` that starts from the number `k0`: the counter's value in each, and after them. */
  const turns = (s, k, k0) => {
    const at = [];
    for (let v = k0; ; ) {
      const on = value(s.c, () => v);
      if (on === null) return null;
      if (!on) return { at, end: v };
      if (at.length === TURNS) return null;
      at.push(v);
      if ((v = moved(s.step, k, v)) === null) return null;
    }
  };
  const written = (s, before) => {
    if (s.k !== 'for' || s.label || !s.c || !s.step) return null;
    const c = s.c, seen = [];
    const find = (n) => { if (n && typeof n === 'object') { if (n.op === 'get') seen.push(n.v); Object.values(n).forEach(find); } };
    find(c);
    const k = seen[0], k0 = k && seen.every((v) => v === k) ? leaves(before, k) : null;
    const t = k0 === null || k0 === undefined ? null : turns(s, k, k0);
    if (!t || !t.at.length || t.at.length * size(s.body) > SIZE) return null;
    const first = names(s.body, k);
    if (!first) return null;
    // A temporary read before it is set here has a value from the turn before, or from outside.
    const own = [...first].filter(([v, how]) => how === 'let' || (how === 'set' && /^_t\d+$/.test(v) && reads(f.body, v) === reads(s.body, v)));
    const types = new Map(f.vars.map((x) => [x.v, x]));
    const copy = (at, i) => {
      const to = new Map(i ? own.map(([v, how]) => {
        const w = how === 'let' ? `${v}$${i}` : `_t${f.tmps++}`;
        if (how === 'set') f.vars.push({ ...types.get(v), v: w });
        return [v, w];
      }) : []);
      const mine = (n) => {
        if (n === null || typeof n !== 'object') return n;
        if (Array.isArray(n)) return n.map(mine);
        if (n.op && n.op !== 'const') { const v = value(n, (v) => (v === k ? at : null)); if (typeof v === 'number') return num(n.ty, v); }
        const o = {};
        for (const x in n) o[x] = x === 'v' && n.op !== 'const' && to.has(n.v) ? to.get(n.v) : mine(n[x]);
        if (o.op === 'index' && (o.pk === 'lin' || o.pk === 'raw') && o.i.op === 'const' && !o.w) return { op: 'off', ty: o.ty, base: o.base, n: (o.neg ? -1 : 1) * Number(o.i.v) * o.scale };
        return o;
      };
      return mine(s.body);
    };
    done++;
    const all = t.at.flatMap(copy);
    all.push({ k: 'do', s: [{ s: 'set', v: k, x: num('i32', t.end) }] });
    return all;
  };
  const LISTS = ['items', 'then', 'els', 'body', 'handler'];
  /** `before`: what was done just before the first of them. C++ declares the counter outside the block it puts the loop in. */
  const list = (items, before) => {
    const out = [], last = (i) => (i < 0 && -i > out.length ? (-i === out.length + 1 ? before : undefined) : out.at(i));
    for (const s of items) {
      for (const n of LISTS) if (Array.isArray(s[n])) s[n] = list(s[n], s.k === 'block' ? last(-1) : undefined);
      if (s.segs) for (const g of s.segs) g.items = list(g.items);
      const paid = s.k === 'for' && last(-1)?.k === 'precharge' ? 1 : 0, w = written(s, last(-1 - paid));
      if (!w) { out.push(s); continue; }
      if (paid) out.pop();
      out.push(...w);
    }
    return out;
  };
  f.body = list(f.body);
  if (done) tidy(f);
  return done;
}
