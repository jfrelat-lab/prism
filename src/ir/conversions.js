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
/** The smallest range from 0 to 2^n - 1 that holds `hi`. */
const bits = (hi) => (hi ? 2 ** (32 - Math.clz32(hi)) - 1 : 0);
const NARROW = new Set(['i8', 'u8', 'i16', 'u16']);
/**
 * What an operator makes of two ranges, in 32 bits. Whatever may wrap, or is not followed, is any int32: the printer ends each of
 * these by an operation that makes one.
 */
function combined(o, a, b, signed) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return INT32;
  const whole = (lo, hi) => (lo >= INT32.lo && hi <= INT32.hi ? int(lo, hi) : INT32), plain = within(a, int(0, INT32.hi)) && within(b, int(0, INT32.hi));
  switch (o) {
    case '+': return whole(a.lo + b.lo, a.hi + b.hi);
    case '-': return whole(a.lo - b.hi, a.hi - b.lo);
    case '|': case '^': return plain ? int(0, bits(Math.max(a.hi, b.hi))) : INT32;
    case '%': return b.lo > 0 && within(a, signed ? INT32 : int(0, INT32.hi)) ? int(a.lo < 0 ? 1 - b.hi : 0, a.hi > 0 ? b.hi - 1 : 0) : INT32;
    default: return INT32;
  }
}
/** A shift by a constant. */
function shifted(left, a, b) {
  if (!a || !b || typeof a !== 'object' || b.lo !== b.hi || b.lo < 0 || b.lo > 31) return null;
  if (left) return a.lo * 2 ** b.lo >= INT32.lo && a.hi * 2 ** b.lo <= INT32.hi ? int(a.lo * 2 ** b.lo, a.hi * 2 ** b.lo) : null;
  return int(Math.floor(a.lo / 2 ** b.lo), Math.floor(a.hi / 2 ** b.lo));
}

/** The numbers a conversion returns (print-js.js convJs); null for one this pass leaves alone. */
const made = (ty, from) => (isF(from) && !isF(ty) && RANGE[ty] && ty !== 'bool' ? (UNSIGNED.has(ty) ? UINT32 : INT32) : ty === 'f32' ? 'f32' : ty === 'f64' ? 'num' : ty === 'bool' ? BIT : ty === 'i64' || ty === 'u64' || ty === 'agg' ? null : ty === 'i8' || ty === 'u8' || ty === 'i16' || ty === 'u16' ? RANGE[ty] : RANGE[ty] ? INT32 : null);

/** What a load of `ty` returns; the 64-bit types are not followed. */
const loaded = (ty) => (ty === 'f32' ? 'f32' : ty === 'f64' ? 'num' : RANGE[ty] ?? null);
/** Whether a value stored as `ty` is read back as itself. */
export const fits = (k, ty) => !!k && (ty === 'f64' || (ty === 'f32' ? single(k) : !!RANGE[ty] && within(k, RANGE[ty])));

/** What a function's values are known to be: { kind(node), round(v, x), opaque, given(v) whether the body sets v }. */
export function knowing(f) {
  const defs = new Map(), known = new Map(), busy = new Set(), unsure = new Set();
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
    if (busy.has(v) || unsure.has(v) || !defs.has(v)) return null;
    busy.add(v);
    // A declared variable is 0 until it is set.
    let k = int(0, 0);
    let first = true;
    for (const x of defs.get(v)) { const e = x && kind(x); k = first ? e : join(k, e); first = false; if (!k) break; }
    busy.delete(v);
    // Found while another variable was being worked out, the answer may be short of what is true, never beyond it.
    // It stands until that variable is known: working it out at every mention takes for ever where many depend on each other.
    if (!busy.size) unsure.clear();
    if (!busy.size || k) known.set(v, k); else unsure.add(v);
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
      case 'conv': {
        const to = made(n.ty, n.from), x = to && typeof to === 'object' && !isF(n.from) ? kind(n.x) : null;
        return x && typeof x === 'object' && within(x, to) ? x : to;
      }
      case 'b2i': return BIT;
      case 'neg': return n.ty === 'f32' ? single(kind(n.x)) ? 'f32' : null : n.ty === 'f64' ? 'num' : n.ty === 'i32' || n.ty === 'u32' ? INT32 : null;
      case 'com': return n.ty === 'i32' || n.ty === 'u32' ? INT32 : null;
      case 'shl': return n.ty === 'i32' || n.ty === 'u32' ? shifted(true, kind(n.a), kind(n.b)) ?? INT32 : null;
      case 'shr': {
        if (n.ty !== 'i32' && n.ty !== 'u32') return null;
        const a = kind(n.a);
        return (within(a, n.ty === 'i32' ? INT32 : UINT32) ? shifted(false, a, kind(n.b)) : null) ?? (n.ty === 'i32' ? INT32 : UINT32);
      }
      case 'bin': {
        if (n.pc) return 'num';
        if (isF(n.ty)) return n.ty === 'f32' ? 'f32' : 'num';
        if (n.ty !== 'i32' && n.ty !== 'u32') return null;
        const a = kind(n.a);
        if (n.o === '&' && within(a, int(0, INT32.hi))) return int(0, a.hi);
        const b = kind(n.b);                    // each operand once: a hash nests them by the hundred
        if (n.o === '&' && within(b, int(0, INT32.hi))) return int(0, b.hi);
        return combined(n.o, a, b, n.ty === 'i32');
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
  return { kind, round, opaque, given: (v) => defs.has(v) };
}

/** `check`: what would be dropped is kept as an assertion, which the program makes as it runs. */
export function conversions(f, check = false) {
  const { kind, round, opaque, given } = knowing(f);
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
   * entry, once, when the body rounds it more than once. A char or a short is cut on entry the same way, once, when the
   * body reads it so more than once, or gives it other values: what they are is then known, and what is made of them.
   */
  const reads = new Map();
  const count = (n) => {
    if (n === null || typeof n !== 'object') return;
    if (n.op === 'conv' && (n.from === 'f32' ? n.ty === 'f32' : NARROW.has(n.from)) && n.x.op === 'get' && n.x.v.startsWith('_p_')) reads.set(n.x.v, { ty: n.from, n: (reads.get(n.x.v)?.n ?? 0) + (n.ty === n.from) });
    for (const k in n) count(n[k]);
  };
  count(f.body);
  const entry = [];
  if (!opaque) for (const v of f.params) {
    const { ty, n } = reads.get(v) ?? { n: 0 };
    if (n < 2 && !(NARROW.has(ty) && given(v))) continue;
    const x = { op: 'conv', ty, from: ty, x: { op: 'get', ty, v } };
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
