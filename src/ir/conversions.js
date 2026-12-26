// conversions.js — a pass: a conversion of a value that is already what the conversion makes is dropped.
//
// Lowering converts at every use, as C defines it: Math.fround(Math.fround(D.getFloat32(p,1))), ((x)|0) of a sum
// that ends in |0. Each costs bytecode, which V8 counts when it decides what to inline, and Turbolev keeps the
// double roundings that TurboFan removes. A conversion goes only when the JavaScript number under it is proved to be
// one the conversion returns unchanged, so the program computes the same numbers. The proof is about what the printer
// writes, not about C types: an unsigned int may be held as either of two numbers.

/** What a value is known to be: { lo, hi } an integer in that range, 'f32' a float's value, 'num' a number, null unknown. */
const int = (lo, hi) => ({ lo, hi });
const INT32 = int(-0x80000000, 0x7fffffff), UINT32 = int(0, 0xffffffff), BIT = int(0, 1);
const RANGE = {
  i8: int(-128, 127), u8: int(0, 255), bool: int(0, 255), i16: int(-32768, 32767), u16: int(0, 65535), p16: int(0, 65535), seg: int(0, 65535),
  i32: INT32, u32: INT32, p32: INT32, fn: INT32, far: INT32, huge: INT32,
};
const within = (k, r) => !!k && typeof k === 'object' && k.lo >= r.lo && k.hi <= r.hi;
const UNSIGNED = new Set(['u8', 'u16', 'u32']);
const isF = (ty) => ty === 'f32' || ty === 'f64';
// A variable that starts at 0 and is then given floats holds floats: small integers are floats too.
const single = (k) => k === 'f32' || within(k, int(-0x1000000, 0x1000000));
const join = (a, b) => {
  if (!a || !b) return null;
  if (typeof a === 'object' && typeof b === 'object') return int(Math.min(a.lo, b.lo), Math.max(a.hi, b.hi));
  return single(a) && single(b) ? 'f32' : 'num';
};
/** The numbers a conversion returns (print-js.js convJs); null for one this pass leaves alone. */
const made = (ty, from) => (isF(from) && !isF(ty) && RANGE[ty] && ty !== 'bool' ? (UNSIGNED.has(ty) ? UINT32 : INT32) : ty === 'f32' ? 'f32' : ty === 'f64' ? 'num' : ty === 'bool' ? BIT : ty === 'i64' || ty === 'u64' || ty === 'agg' ? null : ty === 'i8' || ty === 'u8' || ty === 'i16' || ty === 'u16' ? RANGE[ty] : RANGE[ty] ? INT32 : null);

/** What a load of `ty` returns; the 64-bit types are not followed. */
const loaded = (ty) => (ty === 'f32' ? 'f32' : ty === 'f64' ? 'num' : RANGE[ty] ?? null);
/** Whether a value stored as `ty` is read back as itself. */
export const fits = (k, ty) => !!k && (ty === 'f64' || (ty === 'f32' ? single(k) : !!RANGE[ty] && within(k, RANGE[ty])));

/** What a function's values are known to be: { kind(node), round(v, x), opaque }. */
export function knowing(f) {
  const defs = new Map(), known = new Map(), busy = new Set();
  const define = (v, x) => { if (!defs.has(v)) defs.set(v, []); defs.get(v).push(x); };
  // Every way a variable is written. A name missing here (a parameter, a register, an array's address) is unknown.
  const collect = (n) => {
    if (n === null || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const x of n) collect(x); return; }
    if (n.v && (n.init !== undefined || n.vla)) define(n.v, null);
    if (n.s === 'set' || n.op === 'tee' || n.k === 'let') define(n.v, n.x);
    if (n.op === 'bfload' && n.at) define(n.at, null);
    if (n.k === 'outcall') for (const b of n.back) define(b.v, null);
    if (n.k === 'ret' && n.t) define(n.t, null);
    for (const k in n) collect(n[k]);
  };
  collect(f.body); collect(f.spills); collect(f.vars);
  for (const x of f.region?.in ?? []) define(x.v, null);
  // Assembler is text here: it may write any variable of the function.
  let opaque = !!f.regs;
  const look = (n) => { if (n && typeof n === 'object') { if (n.k === 'asm') opaque = true; else for (const k in n) look(n[k]); } };
  look(f.body);

  const variable = (v) => {
    // Only the function's own: a static variable kept in the module is written by others.
    if (opaque || !(/^_[tv]/.test(v) || rounded.has(v))) return null;
    if (known.has(v)) return known.get(v);
    if (busy.has(v) || !defs.has(v)) return null;
    busy.add(v);
    // A declared variable is 0 until it is set.
    let k = int(0, 0);
    let first = true;
    for (const x of defs.get(v)) { const e = x && kind(x); k = first ? e : join(k, e); first = false; if (!k) break; }
    busy.delete(v);
    // Found while another variable was being worked out, the answer may be short of what is true, never beyond it.
    if (!busy.size || k) known.set(v, k);
    return k;
  };
  const kind = (n) => {
    switch (n.op) {
      case 'const': {
        if (n.ty === 'f32') return 'f32';
        if (n.ty === 'f64') return 'num';
        const v = Number(n.v);
        return n.ty !== 'i64' && n.ty !== 'u64' && Number.isInteger(v) && !Object.is(v, -0) ? int(v, v) : null;
      }
      case 'gaddr': return within(int(n.a, n.a), INT32) ? INT32 : null;
      case 'off': case 'ea': case 'index': case 'ptrdiff': return INT32;
      // reuse.js's variables hold what a load returned.
      case 'get': return n.ty === 'i64' || n.ty === 'u64' ? null : /^_h\d/.test(n.v) ? loaded(n.ty) : variable(n.v);
      case 'load': case 'held': return loaded(n.ty);
      case 'conv': return made(n.ty, n.from);
      case 'b2i': return BIT;
      case 'neg': return n.ty === 'f32' ? single(kind(n.x)) ? 'f32' : null : n.ty === 'f64' ? 'num' : n.ty === 'i32' || n.ty === 'u32' ? INT32 : null;
      case 'com': return n.ty === 'i32' || n.ty === 'u32' ? INT32 : null;
      case 'shl': return n.ty === 'i32' || n.ty === 'u32' ? INT32 : null;
      case 'shr': return n.ty === 'i32' ? INT32 : n.ty === 'u32' ? UINT32 : null;
      case 'bin': {
        if (n.pc) return 'num';
        if (isF(n.ty)) return n.ty === 'f32' ? 'f32' : 'num';
        if (n.ty !== 'i32' && n.ty !== 'u32') return null;
        if (n.o === '&') for (const m of [n.a, n.b]) { const c = kind(m); if (c && typeof c === 'object' && c.lo >= 0 && c.hi <= 0x7fffffff) return int(0, c.hi); }
        return INT32;
      }
      case 'cond': return join(kind(n.a), kind(n.b));
      case 'seq': return kind(n.v);
      case 'tee': return kind(n.x);
      case 'call': return n.k === 'mathf' ? 'f32' : null;
      default: return null;
    }
  };
  /** The parameters rounded on entry. */
  const rounded = new Set(), round = (v, x) => { define(v, x); rounded.add(v); };
  for (const s of f.spills) if (s.s === 'set' && f.params.includes(s.v)) rounded.add(s.v);
  return { kind, round, opaque };
}

/** `check`: what would be dropped is kept as an assertion, which the program makes as it runs. */
export function conversions(f, check = false) {
  const { kind, round, opaque } = knowing(f);
  const same = (n) => {
    const to = made(n.ty, n.from);
    // A negative constant leans on the conversion's parentheses.
    if (!to || (n.x.op === 'const' && !(Number(n.x.v) >= 0))) return false;
    const k = kind(n.x);
    // An integer to a floating type, or back, is another matter: signedness decides, and a float rounds.
    if (isF(n.ty)) return isF(n.from) && !!k && (to !== 'f32' || single(k));
    return !isF(n.from) && within(k, to);
  };

  /*
   * A float parameter arrives from whoever calls: another unit without a prototype, or the host. It is rounded on
   * entry, once, when the body rounds it more than once.
   */
  const reads = new Map();
  const count = (n) => {
    if (n === null || typeof n !== 'object') return;
    if (n.op === 'conv' && n.ty === 'f32' && n.from === 'f32' && n.x.op === 'get' && n.x.v.startsWith('_p_')) reads.set(n.x.v, (reads.get(n.x.v) ?? 0) + 1);
    for (const k in n) count(n[k]);
  };
  count(f.body);
  const entry = [];
  if (!opaque) for (const v of f.params) if (reads.get(v) > 1) {
    const x = { op: 'conv', ty: 'f32', from: 'f32', x: { op: 'get', ty: 'f32', v } };
    entry.push({ s: 'set', v, x });
    round(v, x);
  }

  let dropped = 0;
  const walk = (n) => {
    if (n === null || typeof n !== 'object') return n;
    for (const k in n) n[k] = walk(n[k]);
    if (n.op === 'conv' && same(n)) {
      dropped++;
      if (check) return { ...n, op: 'same' };
      for (let x = n.x; x; x = x.op === 'seq' ? x.v : null) if (x.op === 'tee' && x.bare) x.bare = 0;
      return n.x;
    }
    return n;
  };
  walk(f.body); walk(f.spills);
  f.spills = [...entry, ...f.spills];
  return dropped;
}
