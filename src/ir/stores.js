// stores.js — a pass: a store that a later store covers, with no read of its bytes between, is not made.
//
// `s->x = 0; ...; s->x = v;` or a record filled field by field and then again: the first store is a DataView call, with
// its bounds check, that nothing can see. Within statements that run one after another (`do` steps, nothing that jumps),
// a store is dead when a later store's bytes cover all of its own and nothing between may read them.
//
// WHAT MAY READ is taken widely, as the machine allows: a load whose address is not known here reads anything; one whose
// address is known reads its bytes, and a place known from another base may be any (an address made from one global may
// be another's: tests/ub/provenance.c), but for a global's place and the frame's. A call, an assembler statement, a block
// copy, a volatile access, a bit-field and anything this pass does not follow read everything, and so does every
// statement that is not a run of steps: a label, a loop's head and its safepoint, a jump, a return. A store under a
// condition (`a ? (p->x = 1) : 0`) neither covers nor is covered.
//
// A dead store is replaced by what its address and value do besides (a call, an assignment): only the store goes.
// Under `stores-check` it is made all the same, of its value's bits turned (^ 0x5a5a5a5a, 32-bit stores only): a read
// this pass did not see would print another number.
// Not where an address may be a device's (a memory map, the EGA's window), nor in real mode, whose pointers are not
// addresses; 64-bit stores are not removed (the printer writes their halves), only taken to cover.

const SIZE = { i8: 1, u8: 1, bool: 1, i16: 2, u16: 2, p16: 2, seg: 2, i32: 4, u32: 4, p32: 4, fn: 4, far: 4, huge: 4, f32: 4, f64: 8, i64: 8, u64: 8 };
const WORD = new Set(['i32', 'u32', 'p32', 'fn']);
const INT = new Set([...WORD, 'i8', 'u8', 'bool', 'i16', 'u16']);
/** Operations that read no memory and change nothing, whose operands are walked. */
const PURE = new Set(['const', 'gaddr', 'get', 'fp', 'up', 'text', 'conv', 'same', 'neg', 'com', 'fit', 'b2i', 'eqz', 'nez', 'not', 'ea',
  'paren', 'u32', 'num.u32', 'bin', 'shl', 'shr', 'cmp', 'ptrdiff', 'off', 'index', 'fist', 'fist.u']);
const KIDS = ['addr', 'base', 'i', 'x', 'a', 'b', 'c', 'v'];

const acts = (n) => {
  if (n === null || typeof n !== 'object') return false;
  if (n.s || n.op === 'call' || n.op === 'tee' || n.op === 'copyv' || n.op === 'stmtexpr') return true;
  for (const k in n) if (acts(n[k])) return true;
  return false;
};

/** A place: { b, n, vars }: the same `b` is the same base, `n` bytes on; `b` '' is an absolute address, '_fp' the frame's. */
function place(n) {
  switch (n.op) {
    case 'gaddr': return { b: '', n: n.a, vars: [] };
    case 'fp': return { b: '_fp', n: 0, vars: [] };
    case 'const': return WORD.has(n.ty) ? { b: '', n: Number(n.v) | 0, vars: [] } : null;
    case 'get': return WORD.has(n.ty) ? { b: `$${n.v}`, n: 0, vars: [n.v] } : null;
    case 'paren': case 'same': return place(n.x);
    case 'conv': return WORD.has(n.ty) && WORD.has(n.from) ? place(n.x) : null;
    case 'ea': return n.pk === 'lin' || n.pk === 'raw' ? place(n.x) : null;
    case 'off': { const p = place(n.base); return p && { ...p, n: (p.n + n.n) | 0 }; }
    case 'bin': {
      if (!WORD.has(n.ty) || (n.o !== '+' && n.o !== '-')) return null;
      const a = place(n.a), c = n.b.op === 'const' && WORD.has(n.b.ty) ? Number(n.b.v) | 0 : null;
      if (a && c !== null) return { ...a, n: (n.o === '+' ? a.n + c : a.n - c) | 0 };
      const b = n.o === '+' && n.b.op === 'get' && INT.has(n.b.ty) ? n.b.v : null;
      return a && b ? { b: `${a.b}+$${b}`, n: a.n, vars: [...a.vars, b] } : null;
    }
    case 'index': {
      if (n.pk !== 'lin' && n.pk !== 'raw') return null;
      const p = place(n.base), by = n.neg ? -n.scale : n.scale;
      if (!p) return null;
      if (n.i.op === 'const') return { ...p, n: (p.n + Math.imul(by, Number(n.i.v) | 0)) | 0 };
      return n.i.op === 'get' && INT.has(n.i.ty) ? { b: `${p.b}+${by}*$${n.i.v}`, n: p.n, vars: [...p.vars, n.i.v] } : null;
    }
    default: return null;
  }
}
const covers = (w, size, p) => w.b === p.at.b && w.n <= p.at.n && p.at.n + p.size <= w.n + size;
/** Whether a read of `size` bytes at `at` (null: anywhere) may see the pending store `p`. */
const sees = (at, size, p) => !at || (at.b === p.at.b ? at.n < p.at.n + p.size && p.at.n < at.n + size
  : !((at.b === '' && p.at.b === '_fp') || (at.b === '_fp' && p.at.b === '')));

export function stores(f, { paged = false, window = false, dos16 = false } = {}, check = false) {
  if (paged || window || dos16) return 0;
  let removed = 0, pending = [];
  const all = () => { pending = []; };
  const changed = (v) => { pending = pending.filter((p) => !p.at.vars.includes(v)); };
  const read = (at, size) => { pending = pending.filter((p) => !sees(at, size, p)); };
  /** What evaluating `n` may read or change; false when it does what this pass does not follow. */
  const scan = (n) => {
    if (n === null || typeof n !== 'object') return;
    if (n.op === 'load') {
      scan(n.addr);
      const at = !n.vol && SIZE[n.ty] ? place(n.addr) : null;
      read(at, SIZE[n.ty] ?? 8);
      if (n.vol) all();
      return;
    }
    if (n.op === 'tee') { scan(n.x); changed(n.v); return; }
    if (n.op === 'call' && (n.k === 'math' || n.k === 'mathf')) { for (const a of n.a) scan(a); return; }
    if (n.op === 'seq') { for (const s of n.s) if (s.s === 'set') { scan(s.x); changed(s.v); } else if (s.s === 'drop') scan(s.x); else all(); scan(n.v); return; }
    if (n.op === 'cond' || n.op === 'and' || n.op === 'or') { for (const k of ['c', 'a', 'b']) scan(n[k]); return; }
    if (!PURE.has(n.op)) { all(); return; }
    for (const k of KIDS) if (n[k] && typeof n[k] === 'object') scan(n[k]);
  };
  /** The steps of one `do`; the dead stores among them are replaced. */
  const lists = [];
  /** A value a step sets or drops: a seq there runs its steps first, in order, whatever the value is used for. */
  const value = (x) => { if (x?.op === 'seq') { steps(x.s); value(x.v); } else scan(x); };
  const steps = (list) => {
    lists.push(list);
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.s === 'set') { value(s.x); changed(s.v); continue; }
      if (s.s === 'drop') { value(s.x); continue; }
      if (s.s !== 'store' || s.vol || !SIZE[s.ty]) { all(); continue; }
      scan(s.addr);
      scan(s.x);
      const at = place(s.addr), size = SIZE[s.ty];
      if (!at) continue;
      for (const p of pending.filter((q) => covers(at, size, q))) {
        p.dead = p.step.dead = true;
        removed++;
      }
      pending = pending.filter((p) => !p.dead);
      if (s.ty !== 'i64' && s.ty !== 'u64') pending.push({ at, size, step: s });
    }
  };
  const poison = (s) => (WORD.has(s.ty) ? [{ ...s, x: { op: 'bin', ty: 'i32', o: '^', a: s.x, b: { op: 'const', ty: 'i32', v: '1515870810' } } }] : [s]);
  const replace = (list) => list.splice(0, list.length, ...list.flatMap((s) => (s.s === 'store' && s.dead
    ? (check ? poison(s) : [s.addr, s.x].filter(acts).map((x) => ({ s: 'drop', x }))) : [s])));
  const isStmt = (x) => x !== null && typeof x === 'object' && !Array.isArray(x) && typeof x.k === 'string' && !x.op;
  /** The statements a statement holds, wherever it keeps them (body, items, handler, a dispatch's segments...); not into expressions. */
  const inner = (s) => {
    for (const k in s) {
      const v = s[k];
      if (Array.isArray(v)) { if (v.length && v.every(isStmt)) stmts(v); else for (const x of v) if (x && typeof x === 'object' && !x.op && !x.s) inner(x); }
      else if (isStmt(v)) stmts([v]);
    }
  };
  const stmts = (list) => {
    all();
    for (const s of list) {
      if (s.k === 'do') { steps(s.s); continue; }
      if (s.k === 'let' && !s.op) { if (s.x) scan(s.x); changed(s.v); continue; }
      all();
      inner(s);
      all();
    }
    all();
  };
  stmts(f.body);
  for (const l of lists) replace(l);
  return removed;
}
