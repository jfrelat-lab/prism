// print-js.js — the IR as JavaScript, spelled exactly as backend/emit.js spells it.
//
// Reads nothing but the IR (plain JSON data) and the module's two memory modes. A decision about meaning
// found here is a bug: it belongs in lower.js. What IS here and should not outlive the byte-identical
// stage is marked `iso:` -- a distinction that exists only to reproduce emit.js's text (docs/IR.md §9).

import { tableFor } from './tables.js';
import { interruptJs } from '../asm/borland.js';
import { jsIdent, bitfieldPoke, poolTemps, numberTemps } from '../backend/emit.js';
import * as P64 from '../backend/pair64.js';
import { byAddress, entry, high, outside, split } from './halves.js';

const LOAD = {
  i8: 'getInt8', u8: 'getUint8', bool: 'getUint8', i16: 'getInt16', u16: 'getUint16', p16: 'getUint16', seg: 'getUint16',
  i32: 'getInt32', u32: 'getInt32', p32: 'getInt32', fn: 'getInt32', far: 'getInt32', huge: 'getInt32',
  f32: 'getFloat32', f64: 'getFloat64', i64: 'getBigInt64', u64: 'getBigUint64',
};
const BYTE = new Set(['i8', 'u8', 'bool']);
const WIN_GET = { getUint8: '_r8u', getInt8: '_r8s', getUint16: '_r16u', getInt16: '_r16s', getInt32: '_r32' };
const WIN_SET = { setUint8: '_w8', setInt8: '_w8', setUint16: '_w16', setInt16: '_w16', setInt32: '_w32' };
const SMALL_MOVE = { 1: ['getUint8', 'setUint8', ''], 2: ['getUint16', 'setUint16', ',1'], 4: ['getInt32', 'setInt32', ',1'] };
const UNSIGNED = new Set(['u8', 'u16', 'u32', 'bool']);
const is64 = (ty) => ty === 'i64' || ty === 'u64';
const isF = (ty) => ty === 'f32' || ty === 'f64';
const mask64 = (js, ty) => `BigInt.as${ty === 'i64' ? 'Int' : 'Uint'}N(64,${js})`;
const CMP = { '==': '===', '!=': '!==', '<': '<', '>': '>', '<=': '<=', '>=': '>=' };
const LOCAL = /^_v_/;
const PC = { '+': 'Add', '-': 'Sub', '*': 'Mul', '/': 'Div' };
const FRAME_RESTORE = '\u0000FRAME_RESTORE\u0000';
const FORK_LEFT = 'M.rt.__prism_fork_left(_fp);';

/** A value of type `from`, converted to `to`. */
function convJs(js, from, to, e) {
  if (is64(to) && P64.pairsOn() && !(is64(from) && !P64.isPair(js))) {
    return P64.spell(is64(from) ? P64.pairOf(js) : isF(from) ? P64.fromDouble(js) : P64.widen(js, UNSIGNED.has(from) && e !== 1), to === 'i64');
  }
  if (is64(to)) {
    if (is64(from)) return mask64(js, to);
    if (isF(from)) return mask64(`M.ftol64(${js})`, to);
    return mask64(`BigInt(${UNSIGNED.has(from) && e !== 1 ? `(${js})>>>0` : `(${js})|0`})`, to);
  }
  if (is64(from)) {
    const p = P64.isPair(js) ? P64.pairOf(js) : null;
    if (to === 'bool') return `(${p ? P64.truth(p) : `(${js})!==0n`}?1:0)`;
    if (p && isF(to)) return to === 'f32' ? `Math.fround(${P64.toDouble(p, from === 'i64')})` : P64.toDouble(p, from === 'i64');
    if (p) return convJs(P64.read(p, p.lo), 'i32', to, e);
    if (isF(to)) return to === 'f32' ? `Math.fround(Number(${js}))` : `Number(${js})`;
    return convJs(`Number(BigInt.asIntN(32,${js}))`, 'i32', to, e);
  }
  if (isF(to)) {
    const v = isF(from) ? js : UNSIGNED.has(from) && e !== 1 ? `(${js}>>>0)` : `(${js}|0)`;
    return to === 'f32' ? `Math.fround(${v})` : `+(${v})`;
  }
  if (isF(from) && to === 'bool') return `((${js})!==0?1:0)`;
  // iso: emit.js does not narrow a float converted to a type below 32 bits.
  if (isF(from)) return UNSIGNED.has(to) && e !== 2 ? `((${js})>>>0)` : `((${js})|0)`;
  switch (to) {
    case 'p32': case 'p16': case 'fn': case 'far': case 'huge': case 'seg': return `(${js}|0)`;
    case 'void': return `(${js})`;
    case 'bool': return `((${js})!==0?1:0)`;
    case 'i8': return `((${js})<<24>>24)`;
    case 'u8': return `((${js})&255)`;
    case 'i16': return `((${js})<<16>>16)`;
    case 'u16': return `((${js})&65535)`;
    default: return e === 2 ? `(${js}|0)` : `((${js})|0)`;     // iso: an enum's parentheses
  }
}

const UN = {
  'seg.lin': (x) => `((${x})<<4)`, 'seg.far': (x) => `((${x})<<16)`, 'far.lin': (x) => `M.lin(${x})`,
  'lin.far': (x) => `M.far(${x})`, 'far.seg': (x) => `(M.lin(${x})>>>4)`, 'lin.seg': (x) => `((${x})>>>4)`,
  'far.near': (x) => `((${x})&65535)`,
  paren: (x) => `(${x})`,                                       // iso: parentheses and nothing else
  fist: (x) => `M.fist(${x})`, 'fist.u': (x) => `(M.fist(${x})>>>0)`,
  u32: (x) => `(${x}>>>0)`, 'num.u32': (x) => `((${x})>>>0)`,
  vanamed: (x) => `((_va-${x})|0)`, 'va.view': (x) => `M.va(${x})`,
};

export class JsPrinter {
  constructor({ paged = false, window = false } = {}) { this.paged = paged; this.window = window; this.tables = new Map(); this.blocks = new Set(); this.entries = { defined: new Map(), used: new Map(), found: new Set() }; }

  // ------------------------------------------------------------- memory

  load(ty, addr) {
    const g = LOAD[ty];
    if (is64(ty) && P64.pairsOn()) return P64.spell(P64.load(addr, (at) => `D.getInt32(${at},1)`), ty === 'i64');
    if (this.window && WIN_GET[g]) return `${WIN_GET[g]}(${addr})`;
    return `D.${g}(${this.paged ? `xr(${addr})` : addr}${BYTE.has(ty) ? '' : ',1'})`;
  }
  store(ty, addr, v, chr) {
    if (is64(ty) && P64.isPair(v)) return P64.store(addr, P64.pairOf(v), (at, half) => `D.setInt32(${at},${half},1)`);
    const s = chr ? 'setInt8' : LOAD[ty].replace('get', 'set');  // iso: plain unsigned char's setInt8
    if (this.window && WIN_SET[s]) return `${WIN_SET[s]}(${addr},${v})`;
    return `D.${s}(${this.paged ? `xw(${addr})` : addr},${v}${BYTE.has(ty) ? '' : ',1'})`;
  }

  // ------------------------------------------------------------- 64-bit values as two halves (backend/pair64.js)

  /** A value held in a temporary: a pair's temporary is its halves' names, and holding it is computing them. */
  hold(v, ty, js, keep) {
    if (!is64(ty) || !P64.isPair(js)) { this.held.delete(v); return `${v}=${js}`; }
    let p = P64.pairOf(js);
    if (keep) p = P64.snapshot(p);
    this.held.set(v, P64.spell(P64.made(p), ty === 'i64'));
    return p.seq.join(',');
  }
  /** Whether a name of a 64-bit type is a C variable kept as two, not a temporary nor the parameter it came in. */
  halved(v, ty) { return is64(ty) && P64.pairsOn() && LOCAL.test(v); }
  /** An assignment to a variable, as an expression whose value is the variable's. */
  setVar(v, ty, js) { return P64.spell(P64.into([v, `${v}$h`], P64.pairOf(js)), ty === 'i64'); }
  /** The steps of a sequence. A variable a later step changes is copied when an earlier one holds it. */
  steps(list) { return list.map((s, i) => this.step(s, s.s === 'set' && s.x.op === 'get' && list.slice(i + 1).some((l) => l.s === 'set' && l.v === s.x.v))); }

  // ------------------------------------------------------------- expressions

  /** The text of an i1 without its parentheses. */
  cond(x) {
    switch (x.op) {
      case 'cmp': {
        const a = this.x(x.a), b = this.x(x.b), o = CMP[x.o];
        if (is64(x.of) && P64.pairsOn()) return P64.compare(x.o, P64.pairOf(a), P64.pairOf(b), x.of === 'i64');
        if (x.of === 'addr') return `${a}${o}${b}`;
        return UNSIGNED.has(x.of) || x.of === 'p32' ? `((${a})>>>0)${o}((${b})>>>0)` : `(${a})${o}(${b})`;
      }
      case 'eqz': {
        const js = this.x(x.x);
        return is64(x.x.ty) && P64.pairsOn() ? `!${P64.truth(P64.pairOf(js))}` : `(${js})===0${is64(x.x.ty) ? 'n' : ''}`;
      }
      case 'nez': { const js = this.x(x.x); return `(${js})!==0${is64(x.x.ty) ? 'n' : ''}`; }
      case 'not': return `!${this.c(x.x)}`;
      case 'and': return `(${this.c(x.a)}&&${this.c(x.b)})`;
      case 'or': return `(${this.c(x.a)}||${this.c(x.b)})`;
    }
    throw new Error(`IR: '${x.op}' is not an i1`);
  }
  c(x) {
    if (x.op === 'nez' && is64(x.x.ty)) {
      const js = this.x(x.x);
      return P64.isPair(js) ? P64.truth(P64.pairOf(js)) : `((${js})!==0n)`;
    }
    return `(${this.cond(x)})`;
  }

  /** The product a subscript adds: `Math.imul(i|0,scale)`. */
  scaled(n) {
    const i = this.x(n.i);
    return `${n.neg ? '-' : ''}Math.imul(${n.w ? convJs(i, n.i.ty, 'i32') : `${i}|0`},${n.scale})`;
  }
  linear(pk, js) { return pk === 'raw' ? js : pk === 'seg' ? `((${js})<<4)` : pk === 'far' ? `M.lin(${js})` : `(${js})`; }
  /** iso: every operator result fits its width here, a two-byte one by a conversion to itself. */
  fit(n, js) { return !n.raw && (n.ty === 'i16' || n.ty === 'u16') ? convJs(js, n.ty, n.ty) : js; }

  x(n) {
    const u = UN[n.op];
    if (u) return u(this.x(n.x));
    switch (n.op) {
      case 'const': return is64(n.ty) ? `${n.v}n` : n.ty === 'f32' ? `Math.fround(${n.v})` : n.v;
      case 'gaddr': return String(n.a);
      case 'get': return this.halved(n.v, n.ty) ? P64.variable(n.v, n.ty === 'i64') : this.held.get(n.v) ?? n.v;
      case 'fp': return '_fp';
      case 'up': return '_up';
      case 'asmflag': return `(${n.js}?1:0)`;
      case 'asmreg': return `(${n.js}|0)`;
      case 'text': return JSON.stringify(n.v);
      case 'list': return `[${n.a.map((a) => this.x(a)).join(',')}]`;
      case 'off': return `(${this.x(n.base)}+${n.n}|0)`;
      case 'ea': return `(${this.linear(n.pk, this.x(n.x))}|0)`;
      case 'index': return `(${this.linear(n.pk, this.x(n.base))}+${this.scaled(n)}|0)`;
      case 'farindex': return `M.${n.huge ? 'hugeAdd' : 'farAdd'}(${this.x(n.base)},${this.scaled(n)})`;
      case 'faroff': return `M.farAdd(${this.x(n.base)},${n.n})`;
      case 'load': return this.load(n.ty, this.x(n.addr));
      case 'conv': return convJs(this.x(n.x), n.from, n.ty, n.e);
      case 'same': return `(($c)=>{if(!Object.is($c,${convJs('$c', n.from, n.ty, n.e)}))throw new Error('IR: a '+${JSON.stringify(n.x.op)}+' taken for a ${n.ty} is '+$c);return $c;})(${this.x(n.x)})`;
      case 'held': return `(($c)=>{if(!Object.is($c,${n.v}))throw new Error('IR: ${n.v} is '+${n.v}+', the memory holds '+$c);return $c;})(${this.x(n.x)})`;
      case 'fit': {
        const js = this.x(n.x), sh = 32 - n.size * 8;
        if (n.size === 4) return n.sg ? `((${js})|0)` : `((${js})>>>0)`;
        return n.sg ? `(((${js})<<${sh})>>${sh})` : `((${js})&${n.size === 1 ? 255 : 65535})`;
      }
      case 'b2i': return `(${this.cond(n.x)}?1:0)`;
      case 'neg': {
        const js = this.x(n.x);
        if (is64(n.ty) && P64.pairsOn()) return P64.spell(P64.unary('-', P64.pairOf(js)), n.ty === 'i64');
        return is64(n.ty) ? mask64(`-(${js})`, n.ty) : isF(n.ty) ? `(-(${js}))` : this.fit(n, `((0-(${js}))|0)`);
      }
      case 'com': { const js = this.x(n.x); if (is64(n.ty) && P64.pairsOn()) return P64.spell(P64.unary('~', P64.pairOf(js)), n.ty === 'i64'); return is64(n.ty) ? mask64(`~(${js})`, n.ty) : this.fit(n, `(~(${js}))`); }
      case 'shl': case 'shr': {
        const a = this.x(n.a), b = this.x(n.b);
        if (is64(n.ty) && P64.pairsOn()) return P64.spell(P64.shift(n.op === 'shl', P64.pairOf(a), b, n.ty === 'i64'), n.ty === 'i64');
        if (is64(n.ty)) return mask64(`((${a})${n.op === 'shl' ? '<<' : '>>'}BigInt(${b}&63))`, n.ty);
        return this.fit(n, `((${a})${n.op === 'shl' ? '<<' : UNSIGNED.has(n.ty) ? '>>>' : '>>'}((${b})&31))`);
      }
      case 'bin': return this.bin(n);
      case 'ptrdiff': return this.fit(n, `(((${this.x(n.a)}-${this.x(n.b)})|0)/${n.scale}|0)`);
      case 'cond': {
        const c = this.c(n.c), a = this.x(n.a), b = this.x(n.b);
        return is64(n.ty) && P64.pairsOn() ? P64.spell(P64.choose(c, P64.pairOf(a), P64.pairOf(b)), n.ty === 'i64') : `(${c}?${a}:${b})`;
      }
      case 'seq': {
        const first = this.steps(n.s).filter(Boolean), v = this.x(n.v);
        if (is64(n.ty) && P64.isPair(v)) { const p = P64.pairOf(v); return P64.spell({ ...p, seq: [...first, ...p.seq] }, n.ty === 'i64'); }
        return P64.inTurn(...first, v);
      }
      // iso: a tee ending a sequence goes without its parentheses
      case 'tee': if (this.halved(n.v, n.ty)) return this.setVar(n.v, n.ty, this.x(n.x)); return n.bare ? `${n.v}=${this.x(n.x)}` : `(${n.v}=${this.x(n.x)})`;
      case 'lookup': return `${tableFor(this.tables, n.vals)}[${this.x(n.x)}]`;
      case 'copyv': return this.moved(this.x(n.dst), this.x(n.src), n.n);
      case 'bfload': return this.bfload(n);
      case 'stmtexpr': {
        const lines = this.scope(n.vars, (out) => { this.stmts(n.body, out); if (n.v) out.push(`return ${this.x(n.v)};`); });
        return `(()=>{${lines.join(' ')}})()`;
      }
      case 'call': return this.call(n);
    }
    throw new Error(`IR: no expression '${n.op}'`);
  }

  bin(n) {
    const a = this.x(n.a), b = this.x(n.b), o = n.o;
    if (n.pc) return `M.pc${PC[o]}(${a},${b})`;
    if (isF(n.ty)) return n.ty === 'f32' ? `Math.fround(((${a})${o}(${b})))` : `((${a})${o}(${b}))`;
    if (is64(n.ty) && P64.pairsOn()) return P64.spell(P64.binary(o, P64.pairOf(a), P64.pairOf(b), n.ty === 'i64'), n.ty === 'i64');
    if (is64(n.ty)) return mask64(`(${a})${o}(${b})`, n.ty);
    const uns = UNSIGNED.has(n.ty);
    switch (o) {
      case '+': case '-': return this.fit(n, `((${a})${o}(${b})|0)`);
      case '*': return this.fit(n, `Math.imul(${a},${b})`);
      case '/': case '%': return this.fit(n, uns ? `((((${a})>>>0)${o}((${b})>>>0))|0)` : `(((${a})${o}(${b}))|0)`);
      default: return this.fit(n, `((${a})${o}(${b}))`);
    }
  }

  call(n) {
    if (n.halves) return this.callHalves(n);
    const a = n.a.map((x) => this.x(x)).join(',');
    switch (n.k) {
      case 'direct': return `${jsIdent(n.f)}(${a})`;
      case 'table': return `F[${JSON.stringify(n.f)}](${a})`;
      case 'rt': if (n.f === 'alloca') this.alloca = true; return `M.rt.${n.f}(${a})`;
      case 'math': return `Math.${n.f}(${a})`;
      case 'mathf': return `Math.fround(Math.${n.f}(${a}))`;
      case 'mathe': return `$m_${n.f}(${a})`;
      case 'pcsqrt': return `M.pcSqrt(${a})`;
      case 'int': return `(${interruptJs(n.f)},0)`;
      case 'ptrva': return `M.icall(${this.x(n.f)},[${a}],1)`;
      case 'ptr': return n.shape ? `M.fpa(${this.x(n.f)},${n.shape})(${a})` : `M.fp(${this.x(n.f)})(${a})`;
    }
    throw new Error(`IR: no call '${n.k}'`);
  }

  /** A direct call whose 64-bit values are halves (halves.js): each argument's are worked out where the argument is. */
  callHalves(n) {
    const ptr = n.k === 'ptr', js = ptr ? `${byAddress(n.halves)}(M.fp(${this.x(n.f)}))` : entry(n.f, n.halves), args = n.a.flatMap((a) => {
      const v = this.x(a);
      if (!is64(a.ty)) return [v];
      const p = P64.pairOf(v);
      return [P64.read(p, p.lo), p.hi];
    });
    if (ptr) this.entries.found.add(n.halves); else this.entries.used.set(js, { name: n.f, sig: n.halves });
    const call = `${js}(${args.join(',')})`;
    return is64(n.ty) ? P64.spell(P64.returned(call, '$h64'), n.ty === 'i64') : call;
  }

  bfload(n) {
    const f = n.f, addr = this.x(n.addr);
    if (f.w64) return `Number(M.rt.__prism_bf_get64((${addr}|0),${f.bit},${f.w},${f.sg}))`;
    const shift = f.bit & 31;
    if (!n.at) {
      const raw = `D.getUint32((${addr}+${(f.bit >> 5) * 4}|0),1)`;
      return f.sg ? `((${raw})<<${32 - shift - f.w}>>${32 - f.w})` : `(((${raw})>>>${shift})&${(2 ** f.w - 1) >>> 0})`;
    }
    const bit = f.bit & 7, parts = [];
    for (let i = 0; i < Math.ceil((bit + f.w) / 8); i++) parts.push(`M.u8[${n.at}+${i}]*${2 ** (8 * i)}`);
    const field = `(Math.floor((${parts.join('+')})/${2 ** bit})%${2 ** f.w})`;
    return `(${n.at}=(${addr}+${f.bit >> 3}|0),${f.sg ? `(${field}>=${2 ** (f.w - 1)}?${field}-${2 ** f.w}:${field})` : field})`;
  }

  /** A copy, by a function of its size (blocks.js) where the pass ran. */
  moved(d, src, n) { return this.f.blocks && n > 0 && n <= 64 ? this.block(`c${n}`, `${d},${src}`) : `M.copy(${d},${src},${n})`; }
  block(name, args) { this.blocks.add(name); return `$${name}(${args})`; }

  // ------------------------------------------------------------- steps: effects without a value

  /** '' when there is nothing to do: a pair's temporary whose halves are there already. `keep`: see steps(). */
  step(s, keep) {
    switch (s.s) {
      case 'set': return this.halved(s.v, s.x.ty) ? P64.doing(this.setVar(s.v, s.x.ty, this.x(s.x))) : this.hold(s.v, s.x.ty, this.x(s.x), keep || s.keep);
      case 'drop': return P64.doing(this.x(s.x));
      case 'store': { const a = this.x(s.addr); return this.store(s.ty, a, this.x(s.x), s.chr); }
      case 'copy': {
        const d = this.x(s.dst), src = this.x(s.src), m = !s.call && !this.paged && !this.window && SMALL_MOVE[s.n];
        return m ? `D.${m[1]}(${d},D.${m[0]}(${src}${m[2]})${m[2]})` : this.moved(d, src, s.n);
      }
      case 'zero': {
        const d = this.x(s.dst), m = !this.paged && !this.window && SMALL_MOVE[s.n];
        return m ? `D.${m[1]}(${d},0${m[2]})` : this.f.blocks && s.n > 0 && s.n <= 64 ? this.block(`z${s.n}`, d) : `M.zero(${d},${s.n})`;
      }
      case 'if': return `${this.c(s.c)}?${this.step(s.a)}:${this.step(s.b)}`;
      case 'bfstore': {
        const f = { type: { k: 'scalar', name: s.f.w64 ? 'long long' : 'int', signed: !!s.f.sg }, bitOffset: s.f.bit, width: s.f.w };
        return bitfieldPoke(f, s.at, this.held.get(s.v) ?? s.v).poke;
      }
    }
    throw new Error(`IR: no step '${s.s}'`);
  }

  // ------------------------------------------------------------- statements, one emitted line at a time

  sp(id) { return id === null || id === undefined ? '' : `if(--M.spBudget<0)M.sp_(${id}${this.spRegs});`; }
  decls(vars) {
    return vars.map((t) => (t.vla ? `var ${t.vla}_a=0,${t.vla}_e=0;` : `var ${t.v}=${t.init ?? '0'};`)).reverse();
  }
  /** The lines `body` writes, after the declarations of its temporaries: the lowering's and the halves'. */
  scope(vars, body) {
    const outer = this.own, out = [];
    this.own = [];
    try { body(out); return [...this.decls([...vars, ...this.own]), ...out]; } finally { this.own = outer; }
  }
  stmts(list, out) { for (const s of list) this.stmt(s, out); }
  loop(s, out) { this.stmts(s.body, out); if (s.sp !== null) out.push(this.sp(s.sp)); }

  stmt(s, out) {
    const label = s.label ? `${s.label}:` : '';
    switch (s.k) {
      case 'do': out.push(`${this.steps(s.s).filter(Boolean).join(';') || '0'};`); return;
      case 'asm': out.push(s.js); return;
      case 'let': {
        const js = this.x(s.x);
        if (!this.halved(s.v, s.x.ty)) { out.push(`var ${s.v}=${js};`); return; }
        const p = P64.pairOf(js);
        out.push(`${p.seq.length ? `${p.seq.join(',')};` : ''}var ${s.v}=${p.lo},${s.v}$h=${p.hi};`);
        return;
      }
      case 'vla':
        for (const l of s.levels) {
          if (l.count) out.push(`var ${l.cv}=(${this.x(l.count)})|0;`);
          if (l.sv) out.push(`var ${l.sv}=Math.imul(${l.count ? l.cv : l.n},${l.of})|0;`);
        }
        out.push(`if(${s.v}_a===M.sp)M.sp=${s.v}_e;`, `${s.v}_e=M.sp;`, `var ${s.v}=${s.v}_a=M.rt.alloca(${s.size});`);
        this.alloca = true;
        return;
      case 'block':
        out.push(s.mark ? `{var ${s.mark}=M.sp;` : '{');
        this.stmts(s.items, out);
        out.push(s.mark ? `M.sp=${s.mark};}` : '}');
        return;
      case 'if':
        out.push(`if(${this.c(s.c)}){`);
        this.stmts(s.then, out);
        if (s.els) { out.push('}else{'); this.stmts(s.els, out); }
        out.push('}');
        return;
      case 'while': out.push(`${label}while(${this.c(s.c)}){`); this.loop(s, out); out.push('}'); return;
      case 'dowhile': out.push(`${label}do{`); this.loop(s, out); out.push(`}while(${this.c(s.c)});`); return;
      case 'for':
        out.push(`${label}for(;${s.c ? this.c(s.c) : 'true'};${s.step ? P64.effects(this.x(s.step)) : ''}){`);
        this.loop(s, out);
        out.push('}');
        return;
      case 'precharge': {
        const i = this.x(s.i), b = this.x(s.bound);
        out.push(`{const $spT=${s.dir > 0 ? `(${b})-(${i})` : `(${i})-(${b})`}${s.incl ? '+1' : ''};if($spT>0&&(M.spBudget-=$spT)<0)M.sp_(${s.id}${this.spRegs});}`);
        return;
      }
      case 'labelled': out.push(s.loop ? `${label}for(;;){` : `${label}{`); this.stmts(s.items, out); out.push(s.loop ? 'break;}' : '}'); return;
      case 'jump': out.push(`{${this.sp(s.sp)}${s.set ? `${s.set}=${JSON.stringify(s.value)};` : ''}continue ${s.label};}`); return;
      case 'switch': {
        const d = this.x(s.d), r = s.rd;
        out.push(r ? `${r.loop}:for(;;){${label}switch(${r.v}!==null?(${r.t}=${r.v},${r.v}=null,${r.t}):(${d}|0)){` : `${label}switch(${d}|0){`);
        this.stmts(s.items, out);
        out.push(r ? '}break;}' : '}');
        return;
      }
      case 'case': out.push(`case ${s.v}:`); return;
      case 'default': out.push('default:'); return;
      case 'break': case 'continue': out.push(`${s.k}${s.label ? ` ${s.label}` : ''};`); return;
      case 'ret':
        if (this.wideRet && s.x) {
          const p = P64.pairOf(this.x(s.x));
          if (p.seq.length) out.push(`${p.seq.join(',')};`);
          if (s.fork) out.push(FORK_LEFT);
          out.push(FRAME_RESTORE, `$h64=${p.hi};return ${p.lo};`);
          return;
        }
        if (s.x) out.push(`${s.t}=${this.x(s.x)};`);
        if (s.fork) out.push(FORK_LEFT);
        out.push(FRAME_RESTORE, s.sret ? 'return _sret;' : s.x ? `return ${s.t};` : 'return;');
        return;
      case 'leave': out.push(`_xr=${this.x(s.x)};break _xo;`); return;
      case 'try':
        out.push(`M.rt.__prism_setjmp(${this.x(s.env)},_fp,${s.id});try{`);
        this.stmts(s.body, out);
        out.push(`}catch(_e){${s.seh ? `_e=M.rt.__prism_seh_fault(_e,${this.x(s.env)});` : ''}if(!_e||_e.__prismJmp!==_fp||_e.pc!==${s.id})throw _e;M.sp=_e.sp;`);
        this.stmts(s.handler, out);
        out.push('}');
        return;
      case 'goto': out.push(`{${this.sp(s.sp)}_pc=${s.x ? `(${this.x(s.x)})|0` : s.to}; continue _top;}`); return;
      case 'dispatch': this.dispatch(s, out); return;
      case 'outcall': {
        const back = s.back.map((x) => `${x.v}=${x.cell};`).join(''), call = `${jsIdent(s.f)}(${this.x(s.frame)})`;
        if (s.region) out.push(s.in.map((x) => `${x.cell}=${x.v};`).join(''));
        if (!s.exits.length) { out.push(`${call};${back}`); return; }
        out.push(`${s.t}=${call};${back}`);
        s.exits.forEach((x, i) => { out.push(`if(${s.t}===${i + 1}){`); this.stmts(x, out); out.push('}'); });
        return;
      }
    }
    throw new Error(`IR: no statement '${s.k}'`);
  }

  dispatch(s, out) {
    out.push('var _pc=0;');
    if (s.setjmp) out.push('var _sjv=0;');
    out.push(s.setjmp ? '_top: for(;;){ try{ switch(_pc){' : '_top: for(;;){ switch(_pc){');
    s.segs.forEach((g, k) => {
      if (g.pre?.fork) out.push(`_sjv=M.rt.__prism_fork(_fp,${k});`);
      else if (g.pre) out.push(`_sjv=0; M.rt.__prism_setjmp(${this.x(g.pre.env)},_fp,${k});`);
      out.push(`case ${k}:`);
      this.stmts(g.items, out);
    });
    if (s.fork) out.push(FORK_LEFT);
    out.push(s.setjmp
      ? `} }catch(_e){${s.fork ? ' _e=M.rt.__prism_fork_lost(_fp,_e);' : ''} if(_e&&_e.__prismJmp===_fp){ _sjv=_e.val; _pc=_e.pc; M.sp=_e.sp; continue _top; } throw _e; } break _top; }`
      : '} break _top; }');
  }

  // ------------------------------------------------------------- the function

  function_(f, { pool = true } = {}) {
    this.f = f;
    this.alloca = false;
    // A safepoint may run an interrupt handler, which sees the registers.
    this.spRegs = f.regs?.isa === '8086' ? ',$r' : '';
    this.held = new Map();
    this.wideRet = !!f.halves && is64(f.ret);
    let n = f.tmps;
    const was = P64.openPairs(f.pairs ? () => { const v = `_t${n++}`; this.own.push({ v }); return v; } : null);
    try { return this.text(f, pool); } finally { P64.closePairs(was); }
  }
  text(f, pool) {
    if (f.halves) f.params.forEach((p, i) => { if (is64(f.ptys[i])) this.held.set(p, P64.spell({ seq: [], lo: p, hi: high(p) }, f.ptys[i] === 'i64')); });
    let out = this.scope(f.vars, (out) => {
      // Storing a pair takes temporaries, which are the body's.
      if (f.halves) for (const s of f.spills) out.push(`${this.step(s)};`);
      for (const { v, from } of f.halved ?? []) out.push(f.halves ? `var ${v}=${from},${v}$h=${high(from)};` : `var ${v}=Number(BigInt.asIntN(32,${from})),${v}$h=Number(BigInt.asIntN(32,${from}>>32n));`);
      if (f.region) {
        for (const x of f.region.in) out.push(`var ${x.v}=${x.cell};`);
        out.push('var _xr=0;_xo:{');
        this.stmts(f.body, out);
        out.push(`}${f.region.back.map((x) => `${x.cell}=${x.v};`).join('')}`, FRAME_RESTORE, 'return _xr;');
      } else this.stmts(f.body, out);
    });
    out = numberTemps(out);
    if (pool) out = poolTemps(out);
    const { size, align, limit } = f.frame, aligned = align > 4, body = [];
    if (size) body.push('M.sp=_fp;');
    if (size && limit !== undefined) body.push(`if(_fp<${limit})M.stackOverflow(_fp);`);
    if (f.regs) body.push(...f.regs.decls);
    if (!f.halves) for (const s of f.spills) body.push(`  ${this.step(s)};`);
    for (const l of out) body.push(`  ${l}`);
    body.push(`  ${FRAME_RESTORE}`, this.wideRet ? '  $h64=0;return 0;' : `  return ${f.regs?.ret ?? (f.ret === 'void' ? '' : is64(f.ret) ? '0n' : '0')};`);
    const restore = !size && !this.alloca ? '' : aligned ? 'M.sp=_sp;' : `M.sp=_fp+${size}|0;`;
    const rest = body.join('\n').split(FRAME_RESTORE).join(restore);
    const head = aligned ? `var _sp=M.sp|0,_fp=(_sp-${size})&${~(align - 1)}|0;` : `var _fp=M.sp-${size}|0;`;
    const js = f.halves ? entry(f.name, f.halves) : jsIdent(f.name), params = f.halves ? split(f.params, f.halves) : f.params;
    if (f.halves) this.entries.defined.set(js, { name: f.name, sig: f.halves });
    return `function ${js}(${params.join(',')}){\n${!size && !/\b_[fs]p\b/.test(rest) ? rest : `${head}\n${rest}`}\n}${f.halves ? `\n${outside(f.name, f.params, f.halves)}` : ''}`;
  }
}
