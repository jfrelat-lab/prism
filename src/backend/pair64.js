/*
 * 64-BIT INTEGERS AS TWO 32-BIT HALVES.
 *
 * A 64-bit value is a BigInt where it crosses a call (the runtime's functions, and the program's own unless
 * src/ir/halves.js hands it over in halves). Between two calls it is a pair: { seq, lo, hi } -- the assignments that compute it, in order, then its halves, each an int32
 * that is a variable or a constant, so it can be read any number of times. V8's older optimiser turns BigInt.asUintN
 * arithmetic into machine words at 2 to 8 times the cost of the pair; Turbolev does not, at 5 to 100 times.
 *
 * The emitter's values are strings, so a pair is found by the string that spells it as a BigInt: `known` maps one to
 * the other for the function being emitted. Code that knows nothing of pairs uses the string, and is right; code that
 * does asks pairOf. Off (no function open, a 16-bit int, a memory map or a device window) everything stays a BigInt.
 */
let cur = null;

/** Open a function: tmp() declares a fresh temporary. Returns what to give close(). */
export function openPairs(tmp) { const was = cur; cur = tmp ? { tmp, known: new Map(), vars: new Map() } : null; return was; }
export const closePairs = (was) => { cur = was; };
export const pairsOn = () => cur !== null;
/** Whether a string is a pair's: known as one, or a constant. */
export const isPair = (js) => cur !== null && (cur.known.has(js) || /^-?\d+n$/.test(js));

const CONST = /^-?\d+$/, S32 = 4294967296;
const num = (h) => (CONST.test(h) ? Number(h) : null);
/** The int an expression spells once its parentheses and `|0`s are gone -- `((32)|0)` -- or null. */
const literal = (js) => { const m = /^(-?\d+)(?:\|0)*$/.exec(js.replace(/[()]/g, '')); return m ? Number(m[1]) | 0 : null; };
const joined = (seq, js) => (seq.length ? `(${seq.join(',')},${js})` : js);
const wrap = (js, signed) => `BigInt.as${signed ? 'Int' : 'Uint'}N(64,${js})`;

/** The BigInt spelling of a pair, remembered as that pair's. */
export function spell(p, signed) {
  const lo = num(p.lo), hi = num(p.hi);
  const js = lo !== null && hi !== null && !p.seq.length
    ? `${signed ? BigInt.asIntN(64, (BigInt(hi) << 32n) | BigInt(lo >>> 0)) : BigInt.asUintN(64, (BigInt(hi) << 32n) | BigInt(lo >>> 0))}n`
    : joined(p.seq, p.ext === 'u' ? `BigInt(${p.lo}>>>0)` : p.ext === 's' && signed ? `BigInt(${p.lo})` : wrap(`(BigInt(${p.hi})<<32n)|BigInt(${p.lo}>>>0)`, signed));
  cur.known.set(js, p);
  return js;
}

const constant = (v) => { const u = BigInt.asIntN(64, v); return { seq: [], lo: String(Number(BigInt.asIntN(32, u))), hi: String(Number(u >> 32n)) }; };

/** The pair a 64-bit value's string stands for, taking a BigInt nobody knows apart. */
export function pairOf(js) {
  const known = cur.known.get(js);
  if (known) return known;
  const c = /^(-?\d+)n$/.exec(js);
  if (c) return constant(BigInt(c[1]));
  const b = cur.tmp(), lo = cur.tmp(), hi = cur.tmp();
  return { seq: [`${b}=${js}`, `${lo}=Number(BigInt.asIntN(32,${b}))`, `${hi}=Number(BigInt.asIntN(32,${b}>>32n))`], lo, hi };
}

/** What an expression whose value nobody reads leaves to do: a pair's assignments alone, '' when it has none. */
export const doing = (js) => { const p = isPair(js) ? pairOf(js) : null; return p ? p.seq.join(',') : js; };
/** The same as a statement, which cannot be empty. */
export const effects = (js) => doing(js) || '0';
/** Expressions one after the other, those with nothing to do ('') left out. */
export const inTurn = (...js) => `(${js.filter(Boolean).join(',')})`;
/** A pair as names and constants, for a second reading: its assignments have been made. */
export const made = (p) => ({ ...p, seq: [] });

/** An expression in the halves' names, each side effect once: the pair's assignments, then the expression. */
export const read = (p, js) => joined(p.seq, js);

/** A half that is a variable or a constant, whatever expression it is. */
function hold(seq, js) {
  if (CONST.test(js) || /^[\w$]+$/.test(js)) return js;
  const t = cur.tmp(); seq.push(`${t}=${js}`); return t;
}
const pair = (seq, lo, hi, ext) => { const l = hold(seq, lo), h = hold(seq, hi); return { seq, lo: l, hi: h, ext }; };

/** From an int32 or a uint32 expression. `ext` remembers that the high half says nothing the low one does not. */
export function widen(js, unsigned) {
  const c = literal(js);
  if (c !== null) return constant(BigInt(unsigned ? c >>> 0 : c));
  const seq = [], lo = cur.tmp(); seq.push(`${lo}=(${js})|0`);
  if (unsigned) return { seq, lo, hi: '0', ext: 'u' };
  return { ...pair(seq, lo, `${lo}>>31`), ext: 's' };
}

/** The high half of the product of two halves taken as unsigned: the double product less its exact low half. */
const high = (a, b, lo) => `(((${a}>>>0)*(${b}>>>0)-(${lo}>>>0))/${S32}+0.5|0)`;
const below = (a, b) => `((${a}>>>0)<(${b}>>>0)?1:0)`;
const bits = (op, a, b) => {
  const x = num(a), y = num(b);
  if (x !== null && y !== null) return String(op === '&' ? x & y : op === '|' ? x | y : x ^ y);
  for (const [k, v] of [[x, b], [y, a]]) { if (k === 0) return op === '&' ? '0' : v; if (k === -1 && op !== '^') return op === '&' ? v : '-1'; }
  return `(${a}${op}${b})`;
};

export function binary(op, a, b, signed) {
  const seq = [...a.seq, ...b.seq];
  switch (op) {
    case '&': case '|': case '^': return pair(seq, bits(op, a.lo, b.lo), bits(op, a.hi, b.hi));
    case '+': { const lo = cur.tmp(); seq.push(`${lo}=(${a.lo}+${b.lo}|0)`); return pair(seq, lo, `(${a.hi}+${b.hi}+${below(lo, b.lo)}|0)`); }
    case '-': { const lo = cur.tmp(); seq.push(`${lo}=(${a.lo}-(${b.lo})|0)`); return pair(seq, lo, `(${a.hi}-(${b.hi})-${below(a.lo, b.lo)}|0)`); }
    case '*': {
      const lo = cur.tmp(); seq.push(`${lo}=Math.imul(${a.lo},${b.lo})`);
      // imul(hi, other) where hi is all sign: minus the other half, when negative
      const cross = (x, y) => (x.hi === '0' ? '' : x.ext === 's' ? `-(${x.hi}&${y.lo})` : `+Math.imul(${x.hi},${y.lo})`);
      return pair(seq, lo, `(${high(a.lo, b.lo, lo)}${cross(a, b)}${cross(b, a)}|0)`);
    }
    case '/': case '%': {
      const lo = cur.tmp(); seq.push(`${lo}=M.div64(${a.lo},${a.hi},${b.lo},${b.hi},${(signed ? 1 : 0) + (op === '%' ? 2 : 0)})`);
      return pair(seq, lo, 'M.hi64|0');
    }
  }
  throw new Error(`64-bit operator '${op}'`);
}

/** A shift by an int expression, taken modulo 64 as BigInt's was. */
export function shift(left, a, countJs, signed) {
  const seq = [...a.seq], c = literal(countJs), fill = signed ? `(${a.hi}>>31)` : '0', right = signed ? '>>' : '>>>';
  if (c !== null) {
    const n = c & 63;
    if (n === 0) return a;
    if (n === 32) return left ? pair(seq, '0', a.lo) : pair(seq, a.hi, fill);
    if (left) return n > 32 ? pair(seq, '0', `(${a.lo}<<${n - 32})`) : pair(seq, `(${a.lo}<<${n})`, `((${a.hi}<<${n})|(${a.lo}>>>${32 - n}))`);
    return n > 32 ? pair(seq, `(${a.hi}${right}${n - 32})`, fill) : pair(seq, `((${a.lo}>>>${n})|(${a.hi}<<${32 - n}))`, `(${a.hi}${right}${n})`);
  }
  // JavaScript takes a count modulo 32, which is right for both sides of the test; `<<1<<31-n` is 32-n without its zero.
  const n = cur.tmp(); seq.push(`${n}=(${countJs})&63`);
  if (left) return pair(seq, `(${n}>31?0:${a.lo}<<${n})`, `(${n}>31?${a.lo}<<${n}:(${a.hi}<<${n})|(${a.lo}>>>1>>>31-${n}))`);
  return pair(seq, `(${n}>31?${a.hi}${right}${n}|0:(${a.lo}>>>${n})|(${a.hi}<<1<<31-${n}))`, `(${n}>31?${fill}:${a.hi}${right}${n}|0)`);
}

export function unary(op, a) {
  if (op === '-') return binary('-', constant(0n), a);
  return pair([...a.seq], `(~${a.lo})`, `(~${a.hi})`);
}

/** A comparison, as a JavaScript condition. */
export function compare(op, a, b, signed) {
  const seq = [...a.seq, ...b.seq];
  if (op === '==' || op === '!=') return joined(seq, `((${bits('^', a.lo, b.lo)}|${bits('^', a.hi, b.hi)})${op}=0)`);
  const h = (x) => (signed ? x : `(${x}>>>0)`), strict = op[0];
  return joined(seq, `(${h(a.hi)}${strict}${h(b.hi)}||(${a.hi}===${b.hi}&&(${a.lo}>>>0)${op}(${b.lo}>>>0)))`);
}

export const truth = (p) => read(p, `((${p.lo}|${p.hi})!==0)`);
/** Rounded once: each half is exact in a double, and so is the high one times 2^32. */
export const toDouble = (p, signed) => read(p, p.ext === 's' && signed ? `(${p.lo})` : p.ext === 'u' ? `(${p.lo}>>>0)` : `(${signed ? p.hi : `(${p.hi}>>>0)`}*${S32}+(${p.lo}>>>0))`);
export function fromDouble(js) { const seq = [], lo = cur.tmp(); seq.push(`${lo}=M.ftoi64(${js})`); return pair(seq, lo, 'M.hi64|0'); }

/** `c ? a : b`, only the side taken being evaluated. */
export function choose(cond, a, b) {
  const lo = cur.tmp(), hi = cur.tmp(), side = (p) => `(${[...p.seq, `${lo}=${p.lo}`, `${hi}=${p.hi}`].join(',')})`;
  return { seq: [`(${cond}?${side(a)}:${side(b)})`], lo, hi };
}

/** What a call returned: its value the low half, the high one in `from` until something else is called. */
export function returned(call, from) { const lo = cur.tmp(), hi = cur.tmp(); return { seq: [`${lo}=${call}`, `${hi}=${from}`], lo, hi }; }

/** `first`, evaluated before a pair. */
export const after = (first, p) => (first ? { ...p, seq: [first, ...p.seq] } : p);

/** A variable kept as two, `js` and `js$h`: its BigInt spelling, which every read of it is. */
export function variable(js, signed) {
  const s = spell({ seq: [], lo: js, hi: `${js}$h` }, signed);
  cur.vars.set(s, js);
  return s;
}
/** The halves' names when `js` is such a variable, or null. */
export const halves = (js) => { const v = cur?.vars.get(js); return v ? [v, `${v}$h`] : null; };

/** Copy a pair into two names; both halves are read before either is written (`a = b` where b is made of a's). */
export function into(names, p) {
  const [l, h] = names, seq = [...p.seq];
  if (p.lo === l && p.hi === h) return { seq, lo: l, hi: h };
  if (p.hi === l) { const t = cur.tmp(); seq.push(`${t}=${p.hi}`, `${l}=${p.lo}`, `${h}=${t}`); } else seq.push(`${l}=${p.lo}`, `${h}=${p.hi}`);
  return { seq, lo: l, hi: h };
}
/** The value held in temporaries: what a variable was before it changes. */
export const snapshot = (p) => into([cur.tmp(), cur.tmp()], p);

export function load(addr, get) {
  const a = cur.tmp(), lo = cur.tmp(), hi = cur.tmp();
  return { seq: [`${a}=${addr}`, `${lo}=${get(a)}`, `${hi}=${get(`(${a}+4|0)`)}`], lo, hi };
}
/** A store, as an expression; the address first, as D.setBigInt64(addr, value) evaluated them. */
export function store(addr, p, set) {
  const seq = []; let a = addr;
  if (!/^[\w$]+$/.test(addr)) { a = cur.tmp(); seq.push(`${a}=${addr}`); }
  seq.push(...p.seq, set(a, p.lo), set(`(${a}+4|0)`, p.hi));
  return seq.length === 1 ? seq[0] : `(${seq.join(',')})`;
}
