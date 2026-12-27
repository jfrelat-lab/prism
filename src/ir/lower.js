// lower.js — one C function, from its typed AST to the IR (docs/IR.md).
//
// Every decision about MEANING is taken here: conversions, promotions, strides, the order in which an
// assignment designates its two sides, which temporaries exist, where each object lives in the frame.
// The printer (print-js.js) decides nothing but spelling. The result is plain JSON data.
//
// While the output must be byte-identical to backend/emit.js, the ORDER of the calls below matters as
// much as their results: temporaries are numbered, frame slots placed, string literals interned and
// safepoints numbered as a side effect of lowering, so each method visits its operands in the order
// emit.js does, including the few places where that order is not the order of evaluation.

import * as T from '../sema/types.js';
import { findField, constEval } from '../parse/parser.js';
import { argShape } from '../sema/abi.js';
import { isWideLiteral, literalBytes } from '../util/charset.js';
import { caseKey } from '../backend/structure.js';
import * as P64 from '../backend/pair64.js';
import { PSEUDO, PSEUDO_REFUSED } from '../asm/borland.js';
import { EmitError, is64, accessor, stride, hasVla, isSeg, isSegOff, sideEffects, isCondition, paramIdent,
  MATH_DIRECT, MATH_DIRECT_F, NO_ERRNO, bitfieldPromoted, bitfieldPoke, unifyCond, evalConstNumber, escapingJump,
  descendDesignators, countedFor, countedWhile } from '../backend/emit.js';

/** A construct the IR does not represent yet: the function goes through emit.js instead, and is counted. */
export class NotInIr extends Error {}
const notYet = (what) => { throw new NotInIr(what); };
/** A construct NEITHER path compiles: emit.js will raise the same refusal, with its own message. */
const refuse = (what) => { throw new EmitError(what); };

/** The DataView getter each memory type loads with; print-js.js spells it, lower.js checks it against accessor(). */
export const LOAD = {
  i8: 'getInt8', u8: 'getUint8', bool: 'getUint8', i16: 'getInt16', u16: 'getUint16', p16: 'getUint16', seg: 'getUint16',
  i32: 'getInt32', u32: 'getInt32', p32: 'getInt32', fn: 'getInt32', far: 'getInt32', huge: 'getInt32',
  f32: 'getFloat32', f64: 'getFloat64', i64: 'getBigInt64', u64: 'getBigUint64',
};

/** The IR type of a C type's VALUE. A record's or an array's value is its address: `agg`. */
export function valTy(t) {
  switch (t?.k) {
    case 'void': return 'void';
    case 'ptr': return isSeg(t) ? 'seg' : isSegOff(t) ? (t.qual === 'huge' ? 'huge' : 'far') : t.size === 2 ? 'p16' : 'p32';
    case 'func': return 'fn';
    case 'struct': case 'union': case 'array': return 'agg';
    case 'enum': return `${t.signed || t.size === 4 ? 'i' : 'u'}${t.size * 8}`;
    case 'scalar':
      if (t.name === 'float') return 'f32';
      if (T.isFloat(t)) { if (t.name === 'long double' && t.size !== 8) refuse('long double'); return 'f64'; }
      if (t.name === '_Bool') return 'bool';
      return `${t.signed ? 'i' : 'u'}${t.size * 8}`;
  }
  return notYet(`a value of type ${T.typeName(t)}`);
}

const checkWide = (t) => { if (t?.k === 'scalar' && t.name === 'long double' && t.size !== 8) refuse('long double'); };
const K = (ty, v) => ({ op: 'const', ty, v: String(v) });
const get = (v, ty) => ({ op: 'get', ty, v });
const un = (op, ty, x) => ({ op, ty, x });
const off = (base, n) => ({ op: 'off', ty: 'p32', base, n });
const FP = { op: 'fp', ty: 'p32' }, UP = { op: 'up', ty: 'p32' };
const seq = (s, v) => (s.length ? { op: 'seq', ty: v.ty, s, v } : v);
const set = (v, x) => ({ s: 'set', v, x });
const drop = (x) => ({ s: 'drop', x });
const copy = (dst, src, n) => ({ s: 'copy', dst, src, n });
/** A copy printed as M.copy whatever its size: where emit.js does not take the one-load-one-store form. */
const copyCall = (dst, src, n) => ({ s: 'copy', dst, src, n, call: 1 });
const zero = (dst, n) => ({ s: 'zero', dst, n });
const ptrKind = (t) => (isSeg(t) ? 'seg' : isSegOff(t) ? 'far' : 'lin');

export class Lower {
  constructor(fe, svc, { decl, params, pre, preCopy }) {
    this.fe = fe; this.svc = svc; this.decl = decl; this.params = params; this.pre = pre; this.preCopy = preCopy;
    this.ty = fe.ty; this.ctx = fe.ctx; this.mod = fe.mod;
    this.items = [];       // the statement list being built
    this.opaque = [];      // the JavaScript of the assembler instructions, as emitted
    this.vars = [];        // the temporaries of the scope being built, in creation order
  }

  // ------------------------------------------------------------- the function

  function_() {
    const fe = this.fe, d = this.decl;
    const spills = [];
    for (const p of this.pre) spills.push(this.store(off(FP, p.off), p.type, this.conv(this.spillValue(p), p.type, p.type)));
    for (const p of this.preCopy) spills.push(copy(off(FP, p.off), get(p.from, 'agg'), p.size));
    for (const p of fe.vaNamed ?? []) {
      spills.push(this.store(un('vanamed', 'p32', K('i32', p.below)), p.type, this.conv(get(p.from, valTy(p.type)), p.type, p.type)));
    }
    let region = null;
    if (fe.parent && this.ctx.transfer) {
      region = { in: [], back: [] };
      for (const x of this.ctx.transfer) {
        const js = `_v_${this.svc.uniq(x.name)}`, names = [js, `${js}$h`];
        fe.locals.set(x.name, this.variable(js, x.type));
        for (const [k, cell] of x.cells.entries()) {
          region.in.push({ v: names[k], cell });
          if (x.write) region.back.push({ cell, v: names[k] });
        }
      }
      this.region = region;
    }
    const labels = fe.labels = this.svc.planLabels(d.body);
    if (labels) {
      const segs = [];
      for (const [k, seg] of labels.segments.entries()) {
        const s = { pre: null, items: [] };
        if (seg.pre && this.ctx.builtins.get(seg.pre.fn.name)?.fork) s.pre = { fork: 1 };
        else if (seg.pre) s.pre = { env: this.rvalForCall(seg.pre.args[0], this.ty.ptr(this.ty.INT)) };
        fe.curSegment = k;
        s.items = this.list(() => { for (const item of seg.items) this.item(item); });
        segs.push(s);
      }
      this.push({ k: 'dispatch', setjmp: !!fe.hasSetjmp, fork: !!fe.hasFork, segs });
    } else for (const item of d.body.items) this.item(item);
    // The registers of a function with assembler in it: declared as JavaScript text, opaque like the instructions.
    const regs = fe.usesRegs || fe.usesMsvcRegs
      ? { isa: fe.usesRegs ? '8086' : '386', decls: this.svc.registerPrelude(this.opaque), ret: this.svc.registerReturn() } : null;
    return {
      name: d.name, params: this.params, ptys: this.paramTypes(), ...(regs ? { regs } : {}), ret: T.isRecord(d.type.ret) ? 'agg' : valTy(d.type.ret),
      frame: { size: fe.frameSize, align: fe.frameAlign, ...(this.ty.INT.size === 2 ? { limit: this.mod.stackLimit } : {}) },
      slots: fe.slots ?? [], ...(fe.parent || fe.nested.size ? { shared: 1 } : {}),
      spills, region, vars: this.vars, body: this.items,
      // Whether a 64-bit value is two halves between calls (backend/pair64.js), which the printer makes of it;
      // the parameters it takes apart; and how many temporaries there are, for it to number its own after them.
      ...(P64.pairsOn() ? { pairs: 1, halved: fe.halved ?? [] } : {}), tmps: fe.tmp,
    };
  }
  /** The type of each of `params`: the declared ones after the frame and the result's address, before the variable arguments. */
  paramTypes() {
    const own = this.decl.type.params.map((p) => valTy(p.type)), first = this.params.findIndex((p) => p !== '_up' && p !== '_sret');
    return this.params.map((p, i) => (p === '_up' || p === '_va' ? 'p32' : p === '_sret' ? 'agg' : own[i - first]));
  }
  /** A local that is a JavaScript variable, as emit.js knows it: a 64-bit one is known by its two halves. */
  variable(js, type) { return { kind: 'var', js: is64(type) && P64.pairsOn() ? P64.variable(js, type.signed) : js, type }; }

  /** The parameter a spill stores, widened to an int where the caller pushed a narrower one. */
  spillValue({ type, p }) {
    const v = get(paramIdent(p.name), valTy(p.type));
    return type === p.type ? v : this.conv(v, p.type, this.ty.INT);
  }

  // ------------------------------------------------------------- building blocks

  push(st) { this.items.push(st); }
  do(...steps) { this.items.push({ k: 'do', s: steps }); }
  list(fn) {
    const outer = this.items;
    this.items = [];
    try { fn(); return this.items; } finally { this.items = outer; }
  }
  scoped(fn) {
    const outer = this.fe.locals;
    this.fe.locals = new Map(outer);
    try { return fn(); } finally { this.fe.locals = outer; }
  }
  /** A temporary's name, taken from the function's one sequence. */
  newTmp() { return this.fe.newTmp(); }
  /** ...and declared in the scope being built. */
  tmp(ty) { const v = this.newTmp(); this.vars.push({ v, ty }); return v; }

  load(addr, t) { return { op: 'load', ty: this.memTy(t, 'loading'), addr, ...(t.cv?.volatile ? { vol: 1 } : {}) }; }
  store(addr, t, x) {
    const s = { s: 'store', ty: this.memTy(t, 'storing'), addr, x };
    // plain char writes with setInt8 whatever its signedness (emit.js accessor)
    if (t.k === 'scalar' && t.name === 'char' && !t.signed) s.chr = 1;
    if (t.cv?.volatile) s.vol = 1;
    return s;
  }
  memTy(t, what) {
    const a = accessor(t);
    if (!a) refuse(`${what} a ${T.typeName(t)}`);
    const ty = valTy(t);
    if (LOAD[ty] !== a.get) throw new Error(`internal: ${ty} loads with ${LOAD[ty]}, emit.js with ${a.get}`);
    return ty;
  }

  /** emit.js coerce(): the value `x` of C type `from`, as a value of type `to`. */
  conv(x, from, to) {
    checkWide(from); checkWide(to);
    const fromPtr = from.k === 'ptr' || from.k === 'array' || from.k === 'func';
    const wide = is64(to) || is64(from);
    if (!wide && T.isFloat(from) && !T.isFloat(to) && to.name !== '_Bool' && this.ty.fist) {
      const f = un('fist', 'i32', x);
      if (to.size < 4) return this.conv(f, this.ty.INT, to);
      return T.isUnsigned(to) ? un('fist.u', 'u32', x) : f;
    }
    if (!wide && !T.isFloat(from) && !T.isFloat(to)) {
      if (isSeg(to) && fromPtr && !isSeg(from)) return un(isSegOff(from) ? 'far.seg' : 'lin.seg', 'seg', x);
      if (isSeg(from) && (to.k === 'ptr' || to.k === 'func') && !isSeg(to)) return this.segAsFar(x, to);
      if (isSegOff(to) && fromPtr && !isSegOff(from) && from.k !== 'func' && !(from.k === 'ptr' && from.to?.k === 'func')) return un('lin.far', valTy(to), x);
      if (isSegOff(from) && to.k === 'ptr' && !isSegOff(to) && to.to?.k !== 'func' && to.size === 2) return un('far.near', 'p16', x);
    }
    const n = { op: 'conv', ty: to.k === 'scalar' && to.name === 'char' ? (this.ty.CHAR.signed ? 'i8' : 'u8') : valTy(to), from: valTy(from), x };
    // An enum is spelled differently from the integer it is: see `enumish` in print-js.js.
    if (from.k === 'enum' && !from.signed && (T.isFloat(to) || is64(to))) n.e = 1;
    if (to.k === 'enum' && (to.size === 4 || T.isFloat(from))) n.e = 2;
    return n;
  }
  segAsFar(x, far) { return isSegOff(far) ? un('seg.far', valTy(far), x) : un('seg.lin', 'p32', x); }
  farOf(x, t) { return !this.fe.segoffModel ? null : isSegOff(t) ? un('paren', valTy(t), x) : isSeg(t) ? un('seg.far', 'far', x) : null; }

  /** A subscript, narrowed to 32 bits: {i, w} -- w when it comes down from 64. */
  index(v) { return { i: v.x, ...(is64(this.ty.decay(v.type ?? this.ty.INT)) ? { w: 1 } : {}) }; }
  ptrAdd(x, t, v, scale, neg) {
    const n = isSegOff(t) ? { op: 'farindex', ty: valTy(t), huge: t.qual === 'huge' ? 1 : 0, base: x } : { op: 'index', ty: valTy(t), pk: 'lin', base: x };
    return { ...n, ...this.index(v), scale, ...(neg ? { neg: 1 } : {}) };
  }

  gaddr(a, sym) { return { op: 'gaddr', ty: 'p32', a, ...(sym ? { sym } : {}) }; }
  objectAt(addr, type, sym) {
    const l = this.svc.objectAt(addr, type);
    return { addr: this.gaddr(addr, sym), type, ...(l.farJs ? { far: K('far', l.farJs) } : {}) };
  }
  promotedAt(addr, type, sym) {
    const l = this.svc.promotedAt(addr, type);
    return l && { v: l.varJs, type, addr: this.gaddr(addr, sym) };
  }
  str(e) { return this.gaddr(this.svc.stringAddr(e), 'str'); }

  // ------------------------------------------------------------- lvalues: {v, type} or {addr, type, far, bf}

  lval(e) {
    const fe = this.fe;
    switch (e.n) {
      case 'ident': {
        const l = fe.locals.get(e.name);
        if (l) {
          if (l.kind === 'slot') return { addr: off(FP, l.off), type: l.type };
          if (l.kind === 'global') return this.promotedAt(l.addr, l.type, e.name) ?? this.objectAt(l.addr, l.type, e.name);
          if (l.kind === 'aggparam') return { addr: { op: 'conv', ty: 'p32', from: 'p32', x: l.below !== undefined ? un('vanamed', 'p32', K('i32', l.below)) : get(l.js, 'p32') }, type: l.type };
          return { v: P64.halves(l.js)?.[0] ?? l.js, type: l.type };
        }
        if (fe.parent) {
          const up = (this.ctx.parentScope ?? fe.parent.locals).get(e.name);
          if (up) {
            if (up.kind === 'slot') return { addr: off(UP, up.off), type: up.type };
            if (up.kind === 'global') return this.promotedAt(up.addr, up.type, e.name) ?? this.objectAt(up.addr, up.type, e.name);
            if (up.kind === 'aggparam') refuse(`the enclosing function's '${e.name}'`);
          }
        }
        const g = this.ctx.globals.get(e.name);
        if (g) return this.promotedAt(g.addr, g.type, e.name) ?? this.objectAt(g.addr, g.type, e.name);
        const f = this.ctx.funcs.get(e.name);
        if (f) { this.svc.noteBuiltinRef(e.name, f); return { addr: this.gaddr(f.addr, e.name), type: f.type, isFunc: true }; }
        const b = this.ctx.builtins?.get(e.name);
        if (b) {
          const addr = this.svc.builtinAddr(e.name);
          if (addr !== null) return { addr: this.gaddr(addr, e.name), type: T.func(b.ret ?? this.ty.INT, []), isFunc: true };
        }
        if (fe.isPseudo?.(e.name)) {
          const r = PSEUDO.get(e.name);
          return { v: `$r.${r.acc}`, type: r.size === 2 ? this.ty.UINT : this.ty.UCHAR };
        }
        if (PSEUDO_REFUSED.has(e.name) && ['dos16', 'dos16m', 'dos16l'].includes(this.ctx.model ?? 'i386')) refuse(`the pseudo-register ${e.name}`);
        if (/^(__func__|__FUNCTION__|__PRETTY_FUNCTION__)$/.test(e.name)) {
          const bytes = [...(this.decl.cname ?? this.decl.name)].map((c) => c.charCodeAt(0) & 0xff);
          return { addr: this.gaddr(this.mod.intern(bytes), 'str'), type: T.array(this.ty.CHAR, bytes.length + 1) };
        }
        return refuse(`undeclared identifier '${e.name}'`);
      }
      case 'unary':
        if (e.op === '*') {
          const p = this.rval(e.expr);
          const to = p.type.k === 'ptr' ? p.type.to : (p.type.k === 'array' ? p.type.of : null);
          if (!to) refuse('dereferencing a non-pointer');
          return { addr: { op: 'ea', ty: 'p32', pk: ptrKind(p.type), x: p.x }, type: to, far: this.farOf(p.x, p.type) };
        }
        break;
      case 'index': {
        const b = this.rval(e.base), i = this.rval(e.index);
        const bt = this.ty.decay(b.type);
        if (bt.k !== 'ptr') refuse('subscripting a non-pointer');
        const scale = stride(bt.to), bf = this.farOf(b.x, bt);
        return {
          addr: { op: 'index', ty: 'p32', pk: b.lin ? 'raw' : ptrKind(bt), base: b.lin ?? b.x, ...this.index(i), scale }, type: bt.to,
          far: bf && { op: 'farindex', ty: 'far', huge: 0, base: bf, ...this.index(i), scale },
        };
      }
      case 'member': {
        let rec, recAddr, recFar = null;
        if (e.arrow) {
          const p = this.rval(e.base);
          rec = p.type.k === 'ptr' ? p.type.to : p.type;
          recAddr = { op: 'ea', ty: 'p32', pk: ptrKind(p.type), x: p.x };
          recFar = this.farOf(p.x, p.type);
        } else {
          const l = this.lval(e.base);
          if (l.v) refuse('member access on a value with no address');
          rec = l.type; recAddr = l.addr; recFar = l.far ?? null;
        }
        const f = findField(rec, e.field);
        if (!f) refuse(`no member '${e.field}'`);
        if (f.bits !== undefined) return { addr: recAddr, type: f.type, bf: f };
        const kept = !e.arrow && recAddr.op === 'gaddr' ? this.promotedAt(recAddr.a + f.offset, f.type, recAddr.sym) : null;
        if (kept) return kept;
        return { addr: off(recAddr, f.offset), type: f.type, far: recFar && { op: 'faroff', ty: 'far', base: recFar, n: f.offset } };
      }
      case 'cxpart': {
        const l = this.lval(e.expr);
        if (!T.isComplex(l.type)) refuse(`__real__/__imag__ of a ${T.typeName(l.type)}`);
        return { addr: e.part ? off(l.addr, l.type.complexOf.size) : l.addr, type: l.type.complexOf };
      }
      case 'str': return { addr: this.str(e), type: e.type ?? T.array(this.ty.CHAR, null) };
      case 'call': {
        const c = this.rval(e);
        if (!T.isRecord(c.type)) refuse('a call returning a scalar is not an lvalue');
        return { addr: { op: 'conv', ty: 'p32', from: 'p32', x: c.x }, type: c.type };
      }
      case 'comma': {
        if (!T.isRecord(e.type ?? e.b?.type ?? this.ty.INT)) break;
        const left = this.rval(e.a), l = this.lval(e.b);
        return { ...l, addr: seq([drop(left.x)], l.addr) };
      }
      case 'assign': {
        if (!T.isRecord(e.type ?? this.ty.INT)) break;
        const done = this.rval(e), l = this.lval(e.lhs);
        return { ...l, addr: seq([drop(done.x)], l.addr) };
      }
      case 'compound': {
        const t = e.type;
        if (!t || t.size == null) refuse('a compound literal of incomplete type');
        const at = off(FP, this.fe.slot(t.size, t.align));
        return { addr: seq(this.captureInit(at, t, e.init), at), type: t };
      }
      case 'stmtexpr': {
        if (!T.isRecord(e.type ?? this.ty.INT)) break;
        const v = this.stmtExpr(e);
        return { addr: v.x, type: v.type };
      }
      case 'cond': {
        if (!T.isRecord(e.type ?? this.ty.INT)) break;
        const at = off(FP, this.fe.slot(e.type.size, e.type.align));
        const a = this.lval(e.then ?? e.cond), b = this.lval(e.els);
        const c = this.truth(e.cond);
        return { addr: seq([{ s: 'if', c, a: copyCall(at, a.addr, e.type.size), b: copyCall(at, b.addr, e.type.size) }], at), type: e.type };
      }
      case 'cast': {
        const inner = this.lval(e.expr), to = e.type, from = inner.type;
        const scalar = (t) => t && (T.isInteger(t) || t.k === 'enum' || t.k === 'ptr');
        if (inner.bf || !scalar(to) || !scalar(from)) refuse('a cast as an lvalue');
        const narrower = to.size < from.size && (T.isInteger(to) || to.k === 'enum') && (T.isInteger(from) || from.k === 'enum' || isSegOff(from));
        if (isSeg(to) && isSegOff(from) && !inner.v) return { ...inner, addr: off(inner.addr, 2), type: to };
        if ((to.size !== from.size && !narrower) || inner.v) refuse('a cast as an lvalue');
        return { ...inner, type: to };
      }
    }
    if (T.isComplex(e.type ?? this.ty.INT)) { const v = this.rval(e); return { addr: v.x, type: v.type }; }
    return refuse(`'${e.n}' is not an lvalue`);
  }

  // ------------------------------------------------------------- rvalues: {x, type}, `lin` a far array's linear address

  /** The value at an lvalue: an aggregate's is its address, an array decays. */
  read(l) {
    if (l.bf) return { x: this.bfload(l), type: bitfieldPromoted(this.ty, l.bf) };
    if (l.v) return { x: get(l.v, valTy(l.type)), type: l.type };
    if (l.type.k === 'array') return l.far ? { x: l.far, type: this.ty.ptr(l.type.of, 'far'), lin: l.addr } : { x: l.addr, type: this.ty.ptr(l.type.of) };
    if (T.isRecord(l.type)) return { x: l.addr, type: l.type };
    return { x: this.load(l.addr, l.type), type: l.type };
  }

  rval(e) {
    switch (e.n) {
      case 'num': return is64(e.type)
        ? { x: K(valTy(e.type), e.type.signed ? BigInt.asIntN(64, e.value) : BigInt.asUintN(64, e.value)), type: e.type }
        : { x: K(valTy(e.type), BigInt.asIntN(32, e.value)), type: e.type };
      case 'char': return { x: K('i32', Number(e.value)), type: this.ty.INT };
      case 'offsetof': return { x: K('u32', constEval(e)), type: this.ty.UINT };
      case 'float': return { x: K(valTy(e.type), e.value), type: e.type };
      case 'str': return { x: this.str(e), type: this.ty.ptr(e.type?.of ?? this.ty.CHAR) };
      case 'ident': {
        const l = this.lval(e);
        if (l.isFunc || (!l.v && l.type.k === 'func')) return { x: l.addr, type: this.ty.ptr(l.type) };
        return this.read(l);
      }
      case 'index': case 'member': return this.read(this.lval(e));
      case 'unary': return this.unary(e);
      case 'bin': return this.binary(e);
      case 'assign': return this.assign(e);
      case 'cast': {
        const v = this.rval(e.expr);
        if (e.type.k === 'void') return { x: { op: 'seq', ty: 'void', s: [drop(v.x)], v: K('i32', 0) }, type: T.VOID };
        if (T.isComplex(e.type) || T.isComplex(v.type)) return this.cxConvert(v, e.type);
        return { x: this.conv(v.x, this.ty.decay(v.type), e.type), type: e.type };
      }
      case 'cond': {
        // GNU `a ?: b`: a is evaluated once, into a temporary the test and the value both read.
        const once = e.then ? null : this.rval(e.cond);
        if (once && T.isComplex(this.ty.decay(once.type))) refuse('a complex `a ?: b`');
        const t = once && this.tmp(once.x.ty), held = once && { x: get(t, once.x.ty), type: once.type };
        const c = once ? un('nez', 'i1', held.x) : this.truth(e.cond);
        const a = held ?? this.rval(e.then), b = this.rval(e.els);
        const type = unifyCond(this.ty, a.type, b.type);
        const to = (v) => this.conv(v.x, this.ty.decay(v.type), type);
        const x = to(a), y = to(b), v = { op: 'cond', ty: x.ty, c, a: x, b: y };
        return { x: once ? seq([set(t, once.x)], v) : v, type };
      }
      case 'comma': {
        const a = this.rval(e.a), b = this.rval(e.b);
        return { x: seq([drop(a.x)], b.x), type: b.type };
      }
      case 'call': return this.call(e);
      case 'preinc': case 'postinc': return this.incdec(e);
      case 'labeladdr': {
        const k = e.k ?? this.fe.labels?.index.get(e.name);
        if (k === undefined) refuse(`the address of label '${e.name}'`);
        return { x: K('p32', k), type: this.ty.ptr(T.VOID) };
      }
      case 'imaginary': { const of = e.type.complexOf; return this.cxMake(e.type, K(valTy(of), 0), K(valTy(of), e.value)); }
      case 'cxpart': {
        const v = this.rval(e.expr);
        if (T.isComplex(v.type)) return this.cxHalf(v, e.part);
        return e.part === 0 ? v : { x: seq([drop(v.x)], K(valTy(this.ty.decay(v.type)), 0)), type: this.ty.decay(v.type) };
      }
      case 'sizeoftype':
        if (e.target.vlaSize) return { x: un('u32', 'u32', get(e.target.vlaSize, 'i32')), type: this.ty.UINT };
        if (e.size) return this.rval(e.size);
        return { x: K('u32', e.target.size), type: this.ty.UINT };
      case 'sizeofexpr': {
        const t = e.expr.type;
        if (t?.vlaSize) return { x: un('u32', 'u32', get(t.vlaSize, 'i32')), type: this.ty.UINT };
        if (!t || t.size == null) refuse('sizeof an expression of unknown type');
        return { x: K('u32', t.size), type: this.ty.UINT };
      }
      case 'alignoftype': return { x: K('u32', e.target.align), type: this.ty.UINT };
      case 'alignofexpr': {
        const t = e.expr?.type;
        if (t?.k === 'func' || !t || t.align == null) refuse('__alignof__');
        return { x: K('u32', t.align), type: this.ty.UINT };
      }
      case 'compound': {
        const l = this.lval(e);
        if (T.isRecord(l.type) || l.type.k === 'array') return { x: l.addr, type: l.type };
        return { x: this.load(l.addr, l.type), type: l.type };
      }
      case 'stmtexpr': return this.stmtExpr(e);
      // A flag or a register read by a jump of an __asm block.
      case 'asmcc': return { x: { op: 'asmflag', ty: 'i32', js: e.js }, type: this.ty.INT };
      case 'asmval': return { x: { op: 'asmreg', ty: 'i32', js: e.js }, type: this.ty.INT };
    }
    return notYet(`expression '${e.n}'`);
  }

  rvalCoerced(node, want) {
    const v = this.rval(node);
    if (T.isComplex(want) || T.isComplex(v.type)) return this.cxConvert(v, want).x;
    return this.conv(v.x, this.ty.decay(v.type), want);
  }

  // ------------------------------------------------------------- complex: a record of two halves, by address, as emit.js has it

  cxMake(cx, re, im) {
    const at = off(FP, this.fe.slot(cx.size, cx.align)), of = cx.complexOf;
    return { x: seq([this.store(at, of, re), this.store(off(at, of.size), of, im)], at), type: cx };
  }
  /** One half of a complex value, read once. */
  cxHalf(v, part) {
    const of = v.type.complexOf, t = this.tmp('p32'), at = get(t, 'p32');
    return { x: seq([set(t, v.x)], this.load(part ? off(at, of.size) : at, of)), type: of };
  }
  cxParts(v, of) {
    if (T.isComplex(v.type)) {
      const t = this.tmp('p32'), at = get(t, 'p32'), src = v.type.complexOf;
      return { pin: set(t, v.x), re: this.conv(this.load(at, src), src, of), im: this.conv(this.load(off(at, src.size), src), src, of) };
    }
    const t = this.tmp(valTy(of));
    return { pin: set(t, this.conv(v.x, this.ty.decay(v.type), of)), re: get(t, valTy(of)), im: K(valTy(of), 0) };
  }
  cxCommon(a, b) {
    const half = (t) => this.ty.promote(T.isComplex(t) ? t.complexOf : t), of = this.ty.usualArith(half(this.ty.decay(a.type)), half(this.ty.decay(b.type)));
    if (is64(of)) refuse('a complex type as wide as long long');
    return of;
  }
  cxBinary(a, b, op) {
    const of = this.cxCommon(a, b), cx = T.complex(of);
    if (!'+-*/'.includes(op)) refuse(`'${op}' on a complex value`);
    if (op === '/') return this.cxDivide(a, b, cx);
    const A = this.cxParts(a, of), B = this.cxParts(b, of);
    const on = (o, x, y) => this.arith({ x, type: of }, { x: y, type: of }, o, true).x;
    const re = op === '*' ? on('-', on('*', A.re, B.re), on('*', A.im, B.im)) : on(op, A.re, B.re);
    const im = op === '*' ? on('+', on('*', A.re, B.im), on('*', A.im, B.re)) : on(op, A.im, B.im);
    return { x: seq([A.pin, B.pin], this.cxMake(cx, re, im).x), type: cx };
  }
  /** Smith's method, in double: see emit.js. */
  cxDivide(a, b, cx) {
    const of = cx.complexOf, dbl = T.isFloat(of) ? this.ty.DOUBLE : of, ty = valTy(dbl);
    const A = this.cxParts(a, dbl), B = this.cxParts(b, dbl);
    const on = (o, x, y) => this.arith({ x, type: dbl }, { x: y, type: dbl }, o, true).x;
    const tv = this.tmp(ty), dv = this.tmp(ty), t = get(tv, ty), d = get(dv, ty);
    const abs = (x) => (T.isUnsigned(of) ? x : { op: 'call', ty, k: 'math', f: 'abs', a: [x] });
    const big = { op: 'cmp', ty: 'i1', o: '>=', of: ty, a: abs(B.re), b: abs(B.im) }, to = (x) => this.conv(x, dbl, of);
    const pick = (x, y) => ({ op: 'cond', ty: valTy(of), c: big, a: x, b: y });
    const re = pick(
      seq([set(tv, on('/', B.im, B.re)), set(dv, on('+', B.re, on('*', B.im, t)))], to(on('/', on('+', A.re, on('*', A.im, t)), d))),
      seq([set(tv, on('/', B.re, B.im)), set(dv, on('+', on('*', B.re, t), B.im))], to(on('/', on('+', on('*', A.re, t), A.im), d))));
    const im = pick(to(on('/', on('-', A.im, on('*', A.re, t)), d)), to(on('/', on('-', on('*', A.im, t), A.re), d)));
    return { x: seq([A.pin, B.pin], this.cxMake(cx, re, im).x), type: cx };
  }
  cxNegate(x, of) {
    if (T.isFloat(of)) return un('neg', valTy(of), x);
    const n = this.arith({ x: K('i32', 0), type: this.ty.INT }, { x, type: of }, '-', true);
    return this.conv(n.x, n.type, of);
  }
  cxCompare(a, b, op) {
    const of = this.cxCommon(a, b), A = this.cxParts(a, of), B = this.cxParts(b, of);
    const same = (x, y) => ({ op: 'cmp', ty: 'i1', o: '==', of: valTy(of), a: x, b: y });
    const eq = { op: 'and', ty: 'i1', a: same(seq([A.pin, B.pin], A.re), B.re), b: same(A.im, B.im) };
    return this.b2i(op === '==' ? eq : un('not', 'i1', eq));
  }
  cxTruth(v) {
    const p = this.cxParts(v, v.type.complexOf);
    return { op: 'or', ty: 'i1', a: un('nez', 'i1', seq([p.pin], p.re)), b: un('nez', 'i1', p.im) };
  }
  cxConvert(v, want) {
    if (!T.isComplex(want)) {
      const h = this.cxHalf(v, 0);
      return { x: { ...h.x, ty: valTy(want), v: this.conv(h.x.v, h.type, want) }, type: want };
    }
    const of = want.complexOf;
    if (!T.isComplex(v.type)) return this.cxMake(want, this.conv(v.x, this.ty.decay(v.type), of), K(valTy(of), 0));
    if (v.type.complexOf.name === of.name) return v;
    const p = this.cxParts(v, of);
    return { x: seq([p.pin], this.cxMake(want, p.re, p.im).x), type: want };
  }
  cxUnary(v, op) {
    if (op === '!') return this.b2i(un('not', 'i1', this.cxTruth(v)));
    const of = v.type.complexOf, p = this.cxParts(v, of), no = (x) => this.cxNegate(x, of);
    if (!'+-~'.includes(op)) refuse(`unary '${op}' on a complex value`);
    return { x: seq([p.pin], this.cxMake(v.type, op === '-' ? no(p.re) : p.re, op === '+' ? p.im : no(p.im)).x), type: v.type };
  }

  /** An i1: whether an expression is non-zero. */
  truth(e) {
    const hint = this.svc.expected(e);
    if (hint) return this.truth(hint);
    if (e.n === 'unary' && e.op === '!') return un('not', 'i1', this.truth(e.expr));
    if (e.n === 'cast' && T.isInteger(e.type) && isCondition(e.expr)) return this.truth(e.expr);
    const v = this.rval(e);
    if (isCondition(e) && v.x.op === 'b2i') return v.x.x;
    if (T.isComplex(this.ty.decay(v.type ?? this.ty.INT))) return this.cxTruth(v);
    return un('nez', 'i1', v.x);
  }
  b2i(x) { return { x: un('b2i', 'i32', x), type: this.ty.INT }; }

  unary(e) {
    if (e.op === '&') {
      const l = this.lval(e.expr);
      if (l.v && !l.addr) refuse(`'&' on a variable that was not given a slot`);
      if (l.v) return { x: l.addr, type: this.ty.ptr(l.type) };
      return l.far ? { x: l.far, type: this.ty.ptr(l.type, 'far') } : { x: l.addr, type: this.ty.ptr(l.type) };
    }
    if (e.op === '*') {
      const l = this.lval(e);
      if (l.type.k === 'array') return { x: l.addr, type: this.ty.ptr(l.type.of) };
      if (l.type.k === 'func') return { x: l.addr, type: this.ty.ptr(l.type) };
      if (T.isRecord(l.type)) return { x: l.addr, type: l.type };
      return { x: this.load(l.addr, l.type), type: l.type };
    }
    const v = this.rval(e.expr);
    if (T.isComplex(this.ty.decay(v.type))) return this.cxUnary(v, e.op);
    const t = this.ty.promote(this.ty.decay(v.type)), ty = valTy(t);
    const V = this.conv(v.x, this.ty.decay(v.type), t);
    // A 32-bit operand goes in unconverted: a narrow integer is held sign- or zero-extended already.
    const x = is64(t) ? V : v.x;
    switch (e.op) {
      case '+': return { x: V, type: t };
      case '-': return { x: un('neg', ty, x), type: t };
      case '~': return { x: un('com', ty, x), type: t };
      case '!': return this.b2i(un('eqz', 'i1', x));
    }
    return refuse(`unary '${e.op}'`);
  }

  binary(e) {
    const rev = this.svc.reversedShift(e.op, e.b);
    if (rev) return this.binary({ ...e, op: rev.op, b: rev.count });
    const op = e.op;
    if (op === '&&' || op === '||') { const a = this.truth(e.a), b = this.truth(e.b); return this.b2i({ op: op === '&&' ? 'and' : 'or', ty: 'i1', a, b }); }
    let a = this.rval(e.a), b = this.rval(e.b);
    let at = this.ty.decay(a.type), bt = this.ty.decay(b.type);
    if (T.isComplex(at) || T.isComplex(bt)) return op === '==' || op === '!=' ? this.cxCompare(a, b, op) : this.cxBinary(a, b, op);
    if (isSeg(at) && isSeg(bt) && op === '-') refuse('arithmetic on a _seg pointer');
    if (isSeg(at) && T.isInteger(bt) && (op === '+' || op === '-')) {
      const far = this.ty.ptr(at.to, 'far');
      a = { x: this.segAsFar(a.x, far), type: at = far };
    } else if (isSeg(bt) && T.isInteger(at) && op === '+') {
      const far = this.ty.ptr(bt.to, 'far');
      b = { x: this.segAsFar(b.x, far), type: bt = far };
    }
    if (bt.k === 'ptr' && T.isInteger(at) && op === '+' && at.k !== 'ptr') return { x: this.ptrAdd(b.x, bt, a, stride(bt.to)), type: bt };
    if (at.k === 'ptr' && bt.k === 'ptr' && op === '-') {
      const scale = stride(at.to), huge = at.qual === 'huge' || bt.qual === 'huge';
      const d = huge ? this.ty.LONG : this.ty.INT;
      const side = (x, t) => un(!isSegOff(t) ? 'paren' : t.qual === 'huge' ? 'far.lin' : 'far.near', 'p32', x);
      return { x: { op: 'ptrdiff', ty: valTy(d), a: side(a.x, at), b: side(b.x, bt), scale }, type: d };
    }
    if (['==', '!=', '<', '>', '<=', '>='].includes(op)) {
      if (isSeg(at) && bt.k === 'ptr' && !isSeg(bt)) a = { x: isSegOff(bt) ? this.segAsFar(a.x, bt) : un('seg.lin', 'p32', a.x), type: at };
      if (isSeg(bt) && at.k === 'ptr' && !isSeg(at)) b = { x: isSegOff(at) ? this.segAsFar(b.x, at) : un('seg.lin', 'p32', b.x), type: bt };
      if (at.k === 'ptr' || bt.k === 'ptr') {
        if ((isSegOff(at) || isSegOff(bt)) && op !== '==' && op !== '!=') {
          const huge = at.qual === 'huge' || bt.qual === 'huge';
          const side = (x, t) => un(!isSegOff(t) ? 'num.u32' : huge ? 'far.lin' : 'far.near', 'u32', x);
          return this.b2i({ op: 'cmp', ty: 'i1', o: op, of: 'addr', a: side(a.x, at), b: side(b.x, bt) });
        }
        return this.b2i({ op: 'cmp', ty: 'i1', o: op, of: 'p32', a: a.x, b: b.x });
      }
      const c = this.ty.usualArith(at, bt);
      return this.b2i({ op: 'cmp', ty: 'i1', o: op, of: valTy(c), a: this.conv(a.x, at, c), b: this.conv(b.x, bt, c) });
    }
    return this.arith({ x: a.x, type: at }, { x: b.x, type: bt }, op, false);
  }

  /**
   * An arithmetic operator on two values. `raw`: a two-byte result is left unwrapped, for a caller that
   * converts it at once (a compound assignment); shifts are always wrapped.
   */
  arith(a, b, op, raw) {
    const at = this.ty.decay(a.type), bt = this.ty.decay(b.type);
    if (T.isComplex(at) || T.isComplex(bt)) return op === '==' || op === '!=' ? this.cxCompare(a, b, op) : this.cxBinary(a, b, op);
    if (raw && isSeg(at) && (op === '+' || op === '-')) refuse('arithmetic on a _seg pointer');
    if (at.k === 'ptr' && T.isInteger(bt) && (op === '+' || op === '-')) return { x: this.ptrAdd(a.x, at, b, stride(at.to), op === '-'), type: at };
    if (op === '<<' || op === '>>') {
      const t = this.ty.promote(at);
      const A = this.conv(a.x, at, t);
      return { x: { op: op === '<<' ? 'shl' : 'shr', ty: valTy(t), a: A, b: this.conv(b.x, bt, this.ty.INT) }, type: t };
    }
    const c = this.ty.usualArith(at, bt);
    const A = this.conv(a.x, at, c), B = this.conv(b.x, bt, c);
    if (!'+-*/%&|^'.includes(op)) refuse(`binary '${op}'`);
    const n = { op: 'bin', ty: valTy(c), o: op, a: A, b: B };
    if (T.isFloat(c) && c.name !== 'float' && this.ty.x87pc && '+-*/'.includes(op)) n.pc = 1;
    if (raw && T.isInteger(c) && c.size === 2) n.raw = 1;
    return { x: n, type: c };
  }

  assign(e) {
    const rev = this.svc.reversedShift(e.op, e.rhs);
    if (rev) return this.assign({ ...e, op: rev.op, rhs: rev.count });
    const l = this.lval(e.lhs);
    if (l.bf) return this.assignBitfield(l, e);
    const t = l.type, order = this.ctx[e.op === '=' ? 'assignOrder' : 'compoundOrder'];
    if (order !== undefined && order !== 'rhs' && order !== 'lhs') refuse('assignOrder');
    const leftFirst = order === undefined ? e.op !== '=' || null : order === 'lhs';
    if (e.op === '=') {
      if (T.isRecord(t) || t.k === 'array') {
        const src = T.isComplex(t) ? this.cxConvert(this.rval(e.rhs), t).x : this.lval(e.rhs).addr;
        if (order === undefined) return { x: { op: 'copyv', ty: 'agg', dst: l.addr, src, n: t.size }, done: copy(l.addr, src, t.size), type: t };
        const at = this.tmp('p32'), st = this.tmp('p32');
        const s = [set(at, l.addr), set(st, src)];
        return { x: seq(leftFirst ? s : s.reverse(), { op: 'copyv', ty: 'agg', dst: get(at, 'p32'), src: get(st, 'p32'), n: t.size }), type: t };
      }
      const v = this.rvalCoerced(e.rhs, t), ty = valTy(t);
      if (l.v) return { x: { op: 'tee', ty, v: l.v, x: v }, type: t };
      const tv = this.tmp(ty);
      if (leftFirst) {
        const at = this.tmp('p32');
        return { x: seq([set(at, l.addr), set(tv, v), this.store(get(at, 'p32'), t, get(tv, ty))], get(tv, ty)), type: t };
      }
      return { x: seq([set(tv, v), this.store(l.addr, t, get(tv, ty))], get(tv, ty)), type: t };
    }
    // The right side is evaluated before the lvalue is READ, in every order: emit.js says which programs need it.
    const op = e.op.slice(0, -1), rv = this.rval(e.rhs), rty = rv.x.ty, ty = valTy(t);
    const rt = this.tmp(rty), rhs = { x: get(rt, rty), type: rv.type };
    if (T.isComplex(t)) {
      const at = this.tmp('p32'), A = get(at, 'p32'), s = [set(at, l.addr), set(rt, rv.x)];
      const back = this.cxConvert(this.cxBinary({ x: A, type: t }, rhs, op), t);
      return { x: seq([...(leftFirst ? s : s.reverse()), copyCall(A, back.x, t.size)], A), type: t };
    }
    if (l.v) {
      const c = this.arith({ x: get(l.v, ty), type: t }, rhs, op, true);
      return { x: seq([set(rt, rv.x)], { op: 'tee', ty, v: l.v, x: this.conv(c.x, c.type, t), bare: 1 }), type: t };
    }
    const at = this.tmp('p32'), tv = this.tmp(ty);
    const c = this.arith({ x: this.load(get(at, 'p32'), t), type: t }, rhs, op, true);
    const s = [set(at, l.addr), set(rt, rv.x)];
    return { x: seq([...(leftFirst ? s : s.reverse()), set(tv, this.conv(c.x, c.type, t)), this.store(get(at, 'p32'), t, get(tv, ty))], get(tv, ty)), type: t };
  }

  incdec(e) {
    const l = this.lval(e.expr), t = l.type, op = e.op === '++' ? '+' : '-', pre = e.n === 'preinc';
    const plusOne = (x, type) => this.arith({ x, type }, { x: K(valTy(this.ty.INT), 1), type: this.ty.INT }, op, true).x;
    if (l.bf) {
      const first = this.holdField(l);
      const f = l.bf, pt = bitfieldPromoted(this.ty, f);
      const at = this.tmp('p32'), v = this.tmp(valTy(f.type));
      const unit = bitfieldPoke(f, at, v).unitOff;
      const cur = this.bfload(l), old = this.tmp(valTy(pt));
      const nv = this.conv(plusOne(get(old, valTy(pt)), pt), pt, f.type);
      const back = this.bfload(l);
      return { x: seq([...first, set(at, off(l.addr, unit)), set(old, cur), set(v, nv), this.bfstore(f, at, v)], pre ? back : get(old, valTy(pt))), type: pt };
    }
    if (T.isComplex(t)) refuse(`'${e.op}' on a complex value`);
    const ty = valTy(t);
    if (l.v) {
      const nv = this.conv(plusOne(get(l.v, ty), t), t, t);
      if (pre) return { x: { op: 'tee', ty, v: l.v, x: nv }, type: t };
      const old = this.tmp(ty);
      return { x: seq([set(old, get(l.v, ty)), set(l.v, nv)], get(old, ty)), type: t };
    }
    const at = this.tmp('p32'), old = this.tmp(ty), A = get(at, 'p32');
    const loaded = this.load(A, t), nv = this.conv(plusOne(get(old, ty), t), t, t);
    // A half is stored after both are computed, so the new value is held then too.
    if (pre || (is64(t) && P64.pairsOn())) {
      const nt = this.tmp(ty);
      return { x: seq([set(at, l.addr), set(old, loaded), set(nt, nv), this.store(A, t, get(nt, ty))], get(pre ? nt : old, ty)), type: t };
    }
    return { x: seq([set(at, l.addr), set(old, loaded), this.store(A, t, nv)], get(old, ty)), type: t };
  }

  stmtExpr(e) {
    escapingJump(e.body);
    const outer = [this.items, this.vars];
    this.items = []; this.vars = [];
    let value = null;
    try {
      this.scoped(() => {
        const items = e.body.items;
        items.forEach((it, i) => {
          if (i === items.length - 1 && it.n === 'exprstmt') value = this.rval(it.expr);
          else this.item(it);
        });
      });
      return { x: { op: 'stmtexpr', ty: value ? value.x.ty : 'void', vars: this.vars, body: this.items, v: value?.x ?? null }, type: value ? value.type : T.VOID };
    } finally { [this.items, this.vars] = outer; }
  }

  // ------------------------------------------------------------- calls

  call(e) {
    const hint = this.svc.expected(e);
    if (hint) return this.rval(hint);
    const fe = this.fe, ctx = this.ctx;
    const mk = (k, f, a, type) => ({ x: { op: 'call', ty: type ? valTy(type) : 'i32', k, f, a }, type });
    if (e.fn.n === 'ident' && e.fn.name === 'geninterrupt' && fe.usesRegs && !fe.locals.has('geninterrupt')) {
      const n = e.args?.length === 1 ? evalConstNumber(this.ty, e.args[0]) : null;
      if (n === null) refuse('geninterrupt with a vector that is not a constant');
      return mk('int', Number(n) & 255, [], T.VOID);
    }
    const upHasObject = !!fe.parent && (ctx.parentScope ?? fe.parent.locals).has(e.fn.name);
    const calleeIsObject = !fe.locals.has(e.fn.name) && (ctx.globals.has(e.fn.name) || upHasObject);
    if (e.fn.n === 'ident' && !fe.locals.has(e.fn.name) && !calleeIsObject) {
      const name = e.fn.name;
      const nest = fe.nested.get(name) ?? fe.parent?.nested.get(name);
      if (nest) {
        const frame = fe.nested.has(name) ? FP : UP;
        const c = mk('direct', nest.jsName, [frame, ...this.callArgs(e, nest.decl.type)], nest.decl.type.ret);
        c.x.nest = 1;
        return c;
      }
      const f = ctx.funcs.get(name);
      if (ctx.pruned?.has(name)) throw new Error(`internal: '${name}' was pruned as unreferenced but is referenced`);
      const rt = f && f.defined ? null : ctx.builtins.get(name);
      if (rt?.setjmp) {
        if (!fe.hasSetjmp) refuse('setjmp outside a statement the planner could lift');
        return { x: get('_sjv', 'i32'), type: this.ty.INT };
      }
      if (rt?.vaStart) {
        if (!fe.variadic) refuse('va_start outside a variadic function');
        return { x: get('_va', 'p32'), type: this.ty.ptr(this.ty.CHAR) };
      }
      if (rt?.cx) {
        if (e.args.length !== 1) refuse(`${name} takes one argument`);
        const v = this.rval(e.args[0]);
        if (!T.isComplex(this.ty.decay(v.type))) refuse(`${name} of a ${T.typeName(v.type)}`);
        return rt.cx === 'conj' ? this.cxUnary(v, '~') : this.cxHalf(v, rt.cx === 'imag');
      }
      if (rt?.classify) {
        const t = this.ty.decay(e.args[0].type ?? this.ty.INT);
        const code = { ptr: 5, struct: 12, union: 13, void: 0 }[t.k] ?? (t.k === 'scalar' && /float|double/.test(t.name ?? '') ? 8 : 1);
        return { x: K('i32', code), type: this.ty.INT };
      }
      if (rt?.overflow) {
        if (e.args.length !== 3) refuse(`${name} takes three arguments`);
        const a = this.rval(e.args[0]), b = this.rval(e.args[1]), dst = this.rval(e.args[2]);
        const to = dst.type?.k === 'ptr' ? dst.type.to : null;
        if (!to || to.k !== 'scalar') refuse(`${name} into something else`);
        const uns = (t) => !!t && /^unsigned|^_Bool/.test(t.name ?? '');
        const arg = (v) => (v.type?.k === 'scalar' && v.type.size <= 4 && uns(v.type) ? un('num.u32', 'u32', v.x) : v.x);
        return mk('rt', '__prism_overflow', [{ op: 'text', ty: 'text', v: rt.overflow }, arg(a), arg(b), dst.x, K('i32', to.size), K('i32', uns(to) ? 0 : 1)], this.ty.INT);
      }
      if (rt?.proto) {
        const undeclared = !f?.type?.params;
        if (undeclared && !e.args.every((a) => a.type && T.isInteger(this.ty.decay(a.type)))) refuse(`calling ${name} with no prototype in scope`);
        const proto = undeclared ? { params: [], ret: this.ty.INT } : f.type;
        const args = e.args.map((a, i) => {
          const t = proto.params[i]?.type, v = this.rvalForCall(a, t);
          return isSegOff(t) ? un('far.lin', 'p32', v) : t && T.isInteger(t) ? this.fit(t, v) : v;
        });
        const c = mk('rt', rt.impl ?? name, args, proto.ret);
        return { x: isSegOff(proto.ret) ? un('lin.far', valTy(proto.ret), c.x) : this.fit(proto.ret, c.x), type: proto.ret };
      }
      if (rt) {
        const fit = (i, x) => { const t = f?.type?.params?.[i]?.type; return t && T.isInteger(t) && t.size < 4 ? this.fit(t, x) : x; };
        const args = e.args.map((a, i) => fit(i, this.rvalForCall(a, rt.params?.[i])));
        const impl = rt.impl ?? name;
        if (rt.variadic) {
          const fixed = args.slice(0, rt.params.length);
          if (this.ty.INT.size === 2) {
            const packed = this.packVarargs(e, { params: rt.params.map((t) => ({ type: t })) });
            return mk('rt', impl, [...fixed, un('va.view', 'text', packed)], rt.ret);
          }
          return mk('rt', impl, [...fixed, { op: 'list', ty: 'text', a: args.slice(rt.params.length) }], rt.ret);
        }
        const declared = f?.type?.ret;
        const ret = declared && declared.k === 'ptr' && rt.ret?.k === 'ptr' ? declared : rt.ret;
        if (this.ty.x87pc && impl === 'sqrt') return mk('pcsqrt', impl, args, ret);
        if (Object.hasOwn(MATH_DIRECT, impl)) return NO_ERRNO.has(MATH_DIRECT[impl]) ? mk('math', MATH_DIRECT[impl], args, ret) : mk('mathe', impl, args, ret);
        if (Object.hasOwn(MATH_DIRECT_F, impl)) return NO_ERRNO.has(MATH_DIRECT_F[impl]) ? mk('mathf', MATH_DIRECT_F[impl], args, ret) : mk('mathe', impl, args, ret);
        if ((impl === 'fmod' || impl === 'fmodf') && args.length === 2) return mk('mathe', impl, args, ret);
        return mk('rt', impl, args, ret);
      }
      const undefinedCall = (n) => { const w = ctx.undefinedCalls; if (w) (w.get(n) ?? w.set(n, new Set()).get(n)).add(ctx.unit ?? '?'); };
      if (f) {
        const ft = f.type, args = this.callArgs(e, ft);
        if (!f.defined) undefinedCall(f.name);
        return mk(ctx.directCalls && f.defined ? 'direct' : 'table', f.name, args, ft?.ret ?? this.ty.INT);
      }
      if (ctx.c89) {
        undefinedCall(name);
        const passed = [], args = this.callArgs(e, null, passed), seen = ctx.implicitTypes;
        if (seen) {
          const was = seen.get(name), same = !was || (was.params.length === passed.length && was.params.every((p, i) => p.type.size === passed[i].type.size && p.type.k === passed[i].type.k));
          if (was !== null) seen.set(name, same && !passed.some((p) => T.isRecord(p.type)) ? { ret: this.ty.INT, params: passed } : null);
        }
        return mk('table', name, args, this.ty.INT);
      }
      return refuse(`call to undeclared function '${name}'`);
    }
    const p = this.rval(e.fn);
    let ft = this.ty.decay(p.type);
    if (ft.k === 'ptr' && ft.to.k === 'func') ft = ft.to;
    const args = this.callArgs(e, ft), ret = ft?.ret ?? this.ty.INT;
    if (ft?.variadic) return mk('ptrva', p.x, args, ret);
    if (e.fn.n === 'cast' && ft?.params?.length) {
      const shape = argShape(ft.params);
      if (shape > 0) { const c = mk('ptr', p.x, args, ret); c.x.shape = shape; return c; }
    }
    return mk('ptr', p.x, args, ret);
  }

  /** A number the runtime returned or takes, at the width of C type `t` (emit.js fitToWidth). */
  fit(t, x) {
    if (!t || t.k === 'void') return x;
    const size = t.size ?? 4;
    if (![1, 2, 4].includes(size)) return x;
    return { op: 'fit', ty: valTy(t), size, sg: t.k !== 'ptr' && t.signed ? 1 : 0, x };
  }

  callArgs(e, ft, passed = null) {
    const args = [];
    const positional = ft?.variadic ? Math.min(ft.params.length, e.args.length) : e.args.length;
    for (let i = 0; i < positional; i++) {
      const want = ft?.params?.[i]?.type, node = e.args[i];
      const rec = want && T.isRecord(want) ? want : (!want && node.type && T.isRecord(node.type) ? node.type : null);
      args.push(rec ? this.structArg(node, rec) : this.rvalForCall(node, want, passed));
    }
    if (this.ctx.argOrder === 'rtl' && args.length > 1 && e.args.filter((n) => sideEffects(n)).length > 1) {
      const tmps = args.map((a) => this.tmp(a.ty)), s = [];
      for (let i = args.length - 1; i >= 1; i--) s.push(set(tmps[i], args[i]));
      args[0] = seq(s, args[0]);
      for (let i = 1; i < args.length; i++) args[i] = get(tmps[i], args[i].ty);
    }
    let packed = null;
    if (ft?.variadic && this.ctx.argOrder === 'rtl' && args.length
      && e.args.slice(0, ft.params.length).some(sideEffects) && e.args.slice(ft.params.length).some(sideEffects)) {
      packed = this.tmp('p32');
      args[0] = seq([set(packed, this.packVarargs(e, ft))], args[0]);
    }
    if (ft && T.isRecord(ft.ret)) args.unshift(off(FP, this.fe.slot(ft.ret.size, ft.ret.align)));
    if (ft?.variadic) args.push(packed ? get(packed, 'p32') : this.packVarargs(e, ft));
    return args;
  }

  packVarargs(e, ft) {
    const items = [], unit = this.ty.INT.size;
    let total = 0;
    for (const node of e.args.slice(ft.params.length)) {
      let t = this.ty.decay(node.type ?? this.ty.INT), value = null;
      if (this.fe.segoffModel && t.k === 'ptr' && (node.type.k === 'array' || (node.n === 'unary' && node.op === '&'))) {
        value = this.rval(node);
        t = this.ty.decay(value.type);
      }
      if (T.isFloat(t) && t.name === 'float') t = this.ty.DOUBLE;
      else if (T.isInteger(t) && T.rank(t) < 3) t = this.ty.promote(t);
      items.push({ node, type: t, off: total, value });
      total += Math.ceil((T.isRecord(t) ? t.size : (t.size ?? 4)) / unit) * unit;
    }
    const named = ft.params.length ? this.svc.namedArgLayout(ft)[0].total : 0;
    if (!total && !named) return K('p32', 0);
    const base = this.fe.slot(named + total, 8) + named;
    const s = [];
    for (const it of items) {
      const addr = off(FP, base + it.off);
      if (T.isRecord(it.type)) s.push(copy(addr, this.lval(it.node).addr, it.type.size));
      // a far array or object's address was lowered above, already of the type it is stored as
      else s.push(this.store(addr, it.type, it.value?.x ?? this.rvalCoerced(it.node, it.type)));
    }
    if (this.ctx.argOrder === 'rtl') s.reverse();
    const t = this.tmp('p32');
    return seq([...s, set(t, off(FP, base))], get(t, 'p32'));
  }

  structArg(node, type) {
    if (type.size == null) refuse('passing an incomplete struct by value');
    const o = this.fe.slot(type.size, type.align), src = { addr: T.isComplex(type) ? this.cxConvert(this.rval(node), type).x : this.lval(node).addr }, t = this.tmp('p32');
    return seq([set(t, off(FP, o)), copy(get(t, 'p32'), src.addr, type.size)], get(t, 'p32'));
  }

  rvalForCall(node, want, passed = null) {
    const v = this.rval(node), from = this.ty.decay(v.type);
    passed?.push({ type: T.isInteger(from) && T.rank(from) < 3 ? this.ty.INT : from });
    if (!want) {
      if (T.isFloat(from) && from.name === 'float') return this.conv(v.x, from, this.ty.DOUBLE);
      if (T.isInteger(from) && T.rank(from) < 3) return this.conv(v.x, from, this.ty.INT);
      return v.x;
    }
    if (T.isComplex(from)) return this.cxConvert(v, this.ty.decay(want)).x;
    return this.conv(v.x, from, this.ty.decay(want));
  }

  // ------------------------------------------------------------- bitfields

  bfDesc(f) { return { bit: f.bitOffset, w: f.width, sg: f.type.signed ? 1 : 0, ...(is64(f.type) ? { w64: 1 } : {}) }; }
  bfload(l) {
    const f = l.bf;
    if (f.width > 32) refuse('a bitfield wider than 32 bits');
    const n = { op: 'bfload', ty: valTy(bitfieldPromoted(this.ty, f)), addr: l.addr, f: this.bfDesc(f) };
    // A field that straddles a 32-bit word is read by bytes, off an address held in a temporary.
    if (!is64(f.type) && (f.bitOffset & 31) + f.width > 32) n.at = this.tmp('p32');
    return n;
  }
  bfstore(f, at, v) { return { s: 'bfstore', at, v, f: this.bfDesc(f) }; }
  /** The address of a field that is used more than once, held in a temporary unless it is a constant or a place in the frame. */
  holdField(l) {
    const plain = (a) => a.op === 'fp' || a.op === 'gaddr' || a.op === 'const' || (a.op === 'off' && plain(a.base))
      || ((a.op === 'conv' || a.op === 'paren') && plain(a.x)) || (a.op === 'ea' && a.pk === 'lin' && plain(a.x));
    if (plain(l.addr)) return [];
    const t = this.tmp('p32'), first = [set(t, l.addr)];
    l.addr = get(t, 'p32');
    return first;
  }
  assignBitfield(l, e) {
    const first = this.holdField(l);
    const f = l.bf, pt = bitfieldPromoted(this.ty, f), v = this.tmp(valTy(f.type)), at = this.tmp('p32');
    const plain = e.op === '=', order = this.ctx[plain ? 'assignOrder' : 'compoundOrder'];
    let rhs, early = [];
    if (plain) rhs = this.rvalCoerced(e.rhs, f.type);
    else {
      let r = this.rval(e.rhs);
      // A right side with effects runs before the field is read.
      if (sideEffects(e.rhs)) { const t = this.tmp(r.x.ty); early = [set(t, r.x)]; r = { x: get(t, r.x.ty), type: r.type }; }
      const cur = { x: this.bfload(l), type: pt };
      rhs = this.conv(this.arith(cur, r, e.op.slice(0, -1), true).x, pt, f.type);
    }
    const where = [...first, set(at, off(l.addr, bitfieldPoke(f, at, v).unitOff))], value = set(v, rhs);
    const steps = plain ? (order === 'lhs' ? [...where, value] : [value, ...where])
      : [...(order === 'rhs' ? [...early, ...where] : [...where, ...early]), value];
    return { x: seq([...steps, this.bfstore(f, at, v)], this.bfload(l)), type: pt };
  }
  initBitfield(addr, f, x) {
    const at = this.tmp('p32'), v = this.tmp(valTy(f.type)), unit = bitfieldPoke(f, at, v).unitOff;
    this.do(set(at, off(addr, unit)), set(v, x), this.bfstore(f, at, v));
  }

  // ------------------------------------------------------------- declarations and initialisers

  item(item) {
    const fe = this.fe;
    switch (item.n) {
      case 'vardecl': return this.localDecl(item);
      case 'typedef': case 'tagdecl': return;
      case 'func':
        if (item.body) fe.nested.set(item.name, { jsName: `${this.decl.name}$${item.name}`, decl: item, scope: new Map(fe.locals) });
        return;
      default: this.stmt(item);
    }
  }

  localDecl(d) {
    const fe = this.fe, ctx = this.ctx;
    if (d.type.k === 'func') return;
    if (d.storage === 'extern') {
      const g = ctx.globals.get(d.name) ?? ctx.funcs.get(d.name);
      const linked = g ? null : this.mod.symbols.get(d.name);
      if (g) fe.locals.set(d.name, { kind: 'global', addr: g.addr, type: g.type });
      else if (linked?.kind === 'var') fe.locals.set(d.name, { kind: 'global', addr: linked.addr, type: d.type });
      return;
    }
    if (d.storage === 'static') {
      const sym = this.mod.defineGlobal(`${this.decl.name}.${this.svc.uniq(d.name)}`, d.type, undefined, { far: !!d.far });
      fe.locals.set(d.name, { kind: 'global', addr: sym.addr, type: d.type });
      if (d.init) fe.initStatic(sym.addr, d.type, d.init);
      return;
    }
    checkWide(d.type);
    if (d.type.k === 'array' && hasVla(d.type)) return this.vlaDecl(d);
    if (d.type.k === 'array' || T.isRecord(d.type) || fe.escaped.has(d.name)) {
      if (d.type.size == null) refuse('a local of incomplete type');
      const o = fe.slot(d.type.size, d.type.align);
      fe.locals.set(d.name, { kind: 'slot', off: o, type: d.type });
      if (d.init) this.initDynamic(off(FP, o), d.type, d.init);
      return;
    }
    const js = `_v_${this.svc.uniq(d.name)}`;
    fe.locals.set(d.name, this.variable(js, d.type));
    let e = d.init?.expr;
    if (d.init?.items) {
      const v = d.init.items[0]?.value;
      if (d.init.items.length > 1 || v?.items) refuse('a scalar initialised by more than one braced value');
      e = v?.expr;
    }
    this.push({ k: 'let', v: js, x: e ? this.rvalCoerced(e, d.type) : K(is64(d.type) ? valTy(d.type) : 'i32', 0) });
  }

  vlaDecl(d) {
    if (d.init) refuse('an initialiser on a variable-length array');
    const v = `_vla${this.fe.marks++}`, levels = [], out = [];
    for (let t = d.type; t.k === 'array'; t = t.of) levels.push(t);
    const elem = levels[levels.length - 1].of;
    if (elem.size == null) refuse('a variable-length array of an element with no size');
    let size = elem.size;
    for (let k = levels.length - 1; k >= 0; k--) {
      const lv = levels[k], row = { of: size };
      if (lv.vla) { row.count = this.rval(lv.vla).x; row.cv = `${v}_c${k}`; } else row.n = lv.n;
      if (lv.size == null) {
        row.sv = size = lv.vlaSize = `${v}_s${k}`;
        if (lv.origin) lv.origin.vlaSize = size;
      } else size = lv.size;
      out.push(row);
    }
    this.vars.push({ vla: v });
    this.push({ k: 'vla', v, levels: out, size: d.type.vlaSize });
    this.fe.locals.set(d.name, { kind: 'aggparam', js: v, type: d.type });
  }

  initDynamic(addr, type, init, zeroed = false) {
    if (init.n !== 'init') {
      this.do(zero(addr, type.size));
      this.initList(addr, type, init);
      return;
    }
    if (type.k !== 'array' && !T.isRecord(type)) { this.do(this.store(addr, type, this.rvalCoerced(init.expr, type))); return; }
    let str = init.expr;
    while (type.k === 'array' && str.n === 'cast') str = str.expr;
    if (str.n === 'str') {
      const src = this.str(str), wide = str.parts.some((p) => isWideLiteral(p.v));
      let n = 0;
      for (const part of str.parts) n += literalBytes(part.v, wide).bytes.length;
      const len = Math.min(n + (wide ? 4 : 1), type.size);
      if (len < type.size && !zeroed) this.do(zero(off(addr, len), type.size - len));
      this.do(copyCall(addr, src, len));
      return;
    }
    this.do(copy(addr, T.isComplex(type) ? this.cxConvert(this.rval(init.expr), type).x : this.lval(init.expr).addr, type.size));
  }

  initScalar(addr, type, expr) { this.do(this.store(addr, type, this.rvalCoerced(expr, type))); }

  initElided(addr, type, items, i) {
    if (type.k === 'array') {
      const n = type.n ?? 0;
      for (let idx = 0; idx < n && i < items.length; idx++) {
        const it = items[i];
        if (it.designators) return i;
        const at = off(addr, idx * type.of.size);
        if (it.value.n === 'initlist') { this.initList(at, type.of, it.value); i++; }
        else if (this.svc.elidable(type.of, it)) i = this.initElided(at, type.of, items, i);
        else { this.initScalar(at, type.of, it.value.expr); i++; }
      }
      return i;
    }
    const named = type.fields.filter((f) => f.width !== 0 && (f.name || (f.bits === undefined && T.isRecord(f.type))));
    const upto = type.k === 'union' ? Math.min(1, named.length) : named.length;
    for (let k = 0; k < upto && i < items.length; k++) {
      const it = items[i], f = named[k];
      if (it.designators) return i;
      if (f.flexible) refuse('initialising a flexible array member in a local');
      if (f.bits !== undefined) { this.initBitfield(addr, f, this.rvalCoerced(it.value.expr, f.type)); i++; continue; }
      const at = off(addr, f.offset);
      if (it.value.n === 'initlist') { this.initList(at, f.type, it.value); i++; }
      else if (this.svc.elidable(f.type, it)) i = this.initElided(at, f.type, items, i);
      else if (T.isRecord(f.type) || f.type.k === 'array') { this.initDynamic(at, f.type, it.value); i++; }
      else { this.initScalar(at, f.type, it.value.expr); i++; }
    }
    return i;
  }

  initList(addr, type, init) {
    if (type.k === 'array' && type.of.k === 'scalar' && (type.of.size === 1 || type.of.size === 4)
        && init.items.length === 1 && !init.items[0].designators) {
      let e = init.items[0].value?.expr;
      while (e && e.n === 'cast') e = e.expr;
      if (e && e.n === 'str') { this.initDynamic(addr, type, { n: 'init', expr: e }, true); return; }
    }
    const agg = (t) => t.k === 'array' || T.isRecord(t);
    if (type.k === 'array') {
      let idx = 0;
      for (let i = 0; i < init.items.length; i++) {
        const it = init.items[i], of = type.of;
        if (it.designators) idx = it.designators[0].index ?? idx;
        const hi = it.designators?.[0]?.indexHi, at = off(addr, idx * of.size);
        if (hi !== undefined) {
          if (hi - idx > 65536) refuse('an array range designator wider than 65536 elements');
          if (it.value.n === 'initlist') this.initList(at, of, it.value);
          else if (agg(of)) this.initDynamic(at, of, it.value);
          else this.initScalar(at, of, it.value.expr);
          for (let k = idx + 1; k <= hi; k++) this.do(copyCall(off(addr, k * of.size), at, of.size));
          idx = hi + 1;
          continue;
        }
        if (it.value.n === 'initlist') this.initList(at, of, it.value);
        else if (this.svc.elidable(of, it)) i = this.initElided(at, of, init.items, i) - 1;
        else if (agg(of)) this.initDynamic(at, of, it.value);
        else this.initScalar(at, of, it.value.expr);
        idx++;
      }
      return;
    }
    if (T.isRecord(type)) {
      const seen = new Set();
      const named = type.fields.filter((f) => {
        if (f.width === 0) return false;
        if (!f.name && !(f.bits === undefined && T.isRecord(f.type))) return false;
        if (type.k === 'struct' && f.bits === undefined) {
          if (seen.has(f.offset)) return false;
          seen.add(f.offset);
        }
        return true;
      });
      let k = 0;
      for (let i = 0; i < init.items.length; i++) {
        const it = init.items[i];
        let f = named[k];
        if (it.designators?.[0]?.field) f = findField(type, it.designators[0].field);
        if (!f) break;
        const t = it.designators && it.designators.length > 1 ? descendDesignators(f, it.designators.slice(1)) : { off: f.offset, type: f.type, field: f };
        if (t.field.flexible) refuse('initialising a flexible array member in a local');
        if (t.field.bits !== undefined) this.initBitfield(addr, { ...t.field, offset: t.off }, this.rvalCoerced(it.value.expr, t.type));
        else {
          const at = off(addr, t.off);
          if (it.value.n === 'initlist') this.initList(at, t.type, it.value);
          else if (this.svc.elidable(t.type, it)) i = this.initElided(at, t.type, init.items, i) - 1;
          else if (agg(t.type)) {
            const vt = it.value.expr?.type;
            if (vt && agg(vt)) this.initDynamic(at, t.type, it.value);
            else this.initElided(at, t.type, [{ ...it, designators: null }], 0);
          } else this.initScalar(at, t.type, it.value.expr);
        }
        k = named.indexOf(f) + 1;
      }
      return;
    }
    if (init.items.length) this.initScalar(addr, type, init.items[0].value.expr);
  }

  /** A compound literal's initialiser as the steps of an expression: it runs where the literal is written. */
  captureInit(at, type, init) {
    const outer = this.vars;
    this.vars = [];
    let items, vars;
    try { items = this.list(() => this.initDynamic(at, type, init)); vars = this.vars; } finally { this.vars = outer; }
    // emit.js moves the declarations out one by one from the newest: their order is reversed.
    this.vars.push(...vars.reverse());
    return items.flatMap((st) => (st.k === 'do' ? st.s : notYet('a compound literal initialised by a statement')));
  }

  // ------------------------------------------------------------- statements

  safepointId() {
    const id = this.mod.safepoints.length;
    this.mod.safepoints.push(`${this.decl.name}#${id}`);
    return id;
  }
  /** The safepoint of a back edge, or null when the build has none. */
  safepoint() { return this.ctx.safepoints ? this.safepointId() : null; }
  precharge(c) {
    const id = this.safepointId(), t = c.test;
    const iv = this.rval(t.a.n === 'ident' && t.a.name === c.i ? t.a : t.b).x, bv = this.rval(c.bound).x;
    this.push({ k: 'precharge', id, i: iv, bound: bv, dir: c.dir, incl: !!c.incl });
  }
  isReg() { return (n) => this.fe.locals.get(n)?.kind === 'var'; }
  body(s) { return this.list(() => { this.fe.loopDepth++; this.stmt(s); this.fe.loopDepth--; }); }

  stmt(s) {
    const fe = this.fe, ctx = this.ctx, lab = s.jsLabel ? { label: s.jsLabel } : {};
    switch (s.n) {
      case 'empty': return;
      case 'block': {
        const vla = s.items.some((it) => it.n === 'vardecl' && hasVla(it.type)) || s.items.some((it) => it.n === 'decls' && it.decls?.some((d) => hasVla(d.type)));
        const mark = vla ? { mark: `_bsp${fe.marks++}` } : {};
        this.push({ k: 'block', ...mark, items: this.list(() => this.scoped(() => { for (const it of s.items) this.item(it); })) });
        return;
      }
      case 'exprstmt': { const r = this.rval(s.expr); this.do(r.done ?? drop(r.x)); return; }
      case 'outlined': return this.outlined(s);
      case 'decls': for (const d of s.decls) this.item(d); return;
      case 'if': {
        const c = s.cond, tj = c.n === 'bin' && c.op === '==' && c.b.n === 'num' && Number(c.b.value) === 0 &&
          c.a.n === 'call' && c.a.fn?.n === 'ident' && /^__prism_(try|seh)_setjmp$/.test(c.a.fn.name) ? c.a : null;
        if (tj) {
          const id = -(fe.tryIds = (fe.tryIds ?? 0) + 1), env = this.rvalForCall(tj.args[0], this.ty.ptr(this.ty.INT));
          const body = this.list(() => this.stmt(s.then)), handler = this.list(() => { if (s.els) this.stmt(s.els); });
          this.push({ k: 'try', id, env, seh: tj.fn.name === '__prism_seh_setjmp', body, handler });
          return;
        }
        const x = this.truth(c), then = this.list(() => this.stmt(s.then));
        this.push({ k: 'if', c: x, then, els: s.els ? this.list(() => this.stmt(s.els)) : null });
        return;
      }
      case 'lwrap': this.push({ k: 'labelled', label: s.label, loop: s.kind === 'loop', items: this.list(() => { for (const it of s.items) this.item(it); }) }); return;
      case 'jump': {
        const sp = s.back ? this.safepoint() : null;
        if (s.kind === 'break') this.push({ k: 'break', label: s.label });
        else this.push({ k: 'jump', label: s.label, sp, ...(s.kind === 'continue' ? {} : { set: s.rdVar, value: s.value }) });
        return;
      }
      case 'while': {
        const counted = ctx.safepoints === 'lean' && !fe.hasSetjmp && countedWhile(s, this.isReg(), this.ty.INT.size);
        if (counted) this.precharge(counted);
        const c = this.truth(s.cond), body = this.body(s.body);
        this.push({ k: 'while', ...lab, c, body, sp: counted ? null : this.safepoint() });
        return;
      }
      case 'do': {
        const body = this.body(s.body), sp = this.safepoint();
        this.push({ k: 'dowhile', ...lab, body, sp, c: this.truth(s.cond) });
        return;
      }
      case 'for':
        this.scoped(() => {
          if (s.init) this.item(s.init);
          const c = s.cond ? this.truth(s.cond) : null, step = s.step ? this.rval(s.step).x : null;
          const counted = ctx.safepoints === 'lean' && !fe.hasSetjmp && countedFor(s, this.isReg(), this.ty.INT.size);
          if (counted) this.precharge(counted);
          const body = this.body(s.body);
          this.push({ k: 'for', ...lab, c, step, body, sp: counted ? null : this.safepoint() });
        });
        return;
      case 'switch': return this.switch_(s, lab);
      case 'case':
        if (s.sentinel) this.push({ k: 'case', v: JSON.stringify(s.sentinel) });
        else if (s.hi !== null && s.hi !== undefined) for (let v = s.lo; v <= s.hi; v++) this.push({ k: 'case', v: caseKey(v) });
        else this.push({ k: 'case', v: caseKey(s.lo) });
        this.stmt(s.body);
        return;
      case 'default': this.push({ k: 'default' }); this.stmt(s.body); return;
      case 'break': this.push({ k: 'break', ...(s.label ? { label: s.label } : {}) }); return;
      case 'continue': this.push({ k: 'continue', ...(s.label ? { label: s.label } : {}) }); return;
      case 'return': return this.return_(s);
      case 'label': this.stmt(s.body); return;
      case 'goto': {
        const k = fe.labels?.index.get(s.label);
        if (k === undefined) refuse(`goto '${s.label}'`);
        this.push({ k: 'goto', to: k, sp: k <= (fe.curSegment ?? -1) ? this.safepoint() : null });
        return;
      }
      case 'gotoexpr': {
        if (!fe.labels) refuse('a computed goto with no labels in this function');
        const x = this.rval(s.expr).x;
        this.push({ k: 'goto', x, sp: this.safepoint() });
        return;
      }
      case 'asmins': {
        const js = this.svc.asmIns(s.ins);
        if (js) { const sse = this.svc.sseParts(s.ins); this.push({ k: 'asm', isa: s.ins.isa ?? 'borland', src: s.ins.text ?? s.ins.op, js, ...(sse ? { sse } : {}), ...(s.ins.isa === 'msvc' && s.ins.op === 'call' ? { calls: true } : {}) }); this.opaque.push(js); }
        return;
      }
      case 'asm': return this.gnuAsm(s);
    }
    notYet(`statement '${s.n}'`);
  }

  /** GNU asm. An empty template moves its tied inputs and is otherwise a barrier; another is text, like Borland's. */
  gnuAsm(s) {
    const bare = (c) => String(c ?? '').replace(/^L?"|"$/g, '');
    const text = (s.template ?? []).map(bare).join('').trim();
    if (text !== '') { for (const js of this.svc.gnuAsm(s)) { this.push({ k: 'asm', isa: 'gnu', src: text, js }); this.opaque.push(js); } return; }
    const dests = (s.outputs ?? []).filter((o) => o.expr).map((o) => {
      const l = this.lval(o.expr);
      if (l.v) return l;
      const t = this.tmp('p32');
      this.do(set(t, l.addr));
      return { ...l, addr: get(t, 'p32') };
    });
    const values = (s.inputs ?? []).filter((o) => o.expr).map((o) => {
      const v = this.rval(o.expr), t = this.tmp(v.x.ty);
      this.do({ ...set(t, v.x), keep: 1 });   // read after the outputs are assigned: `"0"(b), "1"(a)` swaps them
      return { x: get(t, v.x.ty), type: v.type, tie: /^[%&]*(\d+)$/.exec(bare(o.constraint))?.[1] };
    });
    for (const v of values) {
      const d = v.tie === undefined ? null : dests[+v.tie];
      if (!d) continue;
      if (d.bf) { this.initBitfield(d.addr, d.bf, v.x); continue; }
      const x = this.conv(v.x, v.type ?? d.type, d.type);
      this.do(d.v ? set(d.v, x) : this.store(d.addr, d.type, x));
    }
  }

  switch_(s, lab) {
    const d = this.rval(s.disc), rd = s.redispatch;
    const st = { k: 'switch', ...lab, d: d.x, items: null };
    // The place of the redispatch variable's temporary in the sequence is just before the switch itself.
    const head = () => {
      if (!rd) return;
      const seen = (this.fe.irRd ??= new Set());
      if (!seen.has(rd.var)) { seen.add(rd.var); this.vars.push({ v: rd.var, init: 'null' }); }
      st.rd = { v: rd.var, loop: rd.loop, t: this.tmp('i32') };
    };
    if (s.body.n === 'block') {
      this.scoped(() => {
        const items = s.body.items;
        let first = items.findIndex((it) => it.n === 'case' || it.n === 'default');
        if (first < 0) first = items.length;
        const strip = (v) => ({ ...v, init: null });
        for (const it of items.slice(0, first)) {
          if (it.n === 'vardecl') this.item(strip(it));
          else if (it.n === 'decls') this.item({ ...it, decls: it.decls.map((v) => (v.n === 'vardecl' ? strip(v) : v)) });
        }
        head();
        st.items = this.list(() => { for (const it of items.slice(first)) this.item(it); });
      });
    } else { head(); st.items = this.list(() => this.stmt(s.body)); }
    this.push(st);
  }

  return_(s) {
    const ret = this.decl.type.ret, fork = this.fe.hasFork ? { fork: 1 } : {};
    if (!s.expr || ret.k === 'void') {
      if (s.expr) this.do(drop(this.rval(s.expr).x));
      this.push({ k: 'ret', ...fork });
      return;
    }
    if (T.isRecord(ret)) {
      this.do(copy(get('_sret', 'agg'), T.isComplex(ret) ? this.cxConvert(this.rval(s.expr), ret).x : this.lval(s.expr).addr, ret.size));
      this.push({ k: 'ret', sret: 1 });
      return;
    }
    const x = this.rvalCoerced(s.expr, ret), t = this.tmp(valTy(ret));
    if (this.region) this.push({ k: 'leave', x });
    else this.push({ k: 'ret', x, t, ...fork });
  }

  /** A switch arm or a region outline.js moved into a function of its own. */
  outlined(s) {
    const fe = this.fe, jsName = `${this.decl.name}${s.name}`, transfer = [];
    for (const name of s.transfer?.refs ?? []) {
      const l = fe.locals.get(name);
      if (!l || l.kind !== 'var') continue;
      transfer.push({ name, type: l.type, cells: this.svc.xferCells(l), names: P64.halves(l.js) ?? [l.js], write: s.transfer.writes.includes(name) });
    }
    const scope = fe.parent ? new Map([...(this.ctx.parentScope ?? []), ...fe.locals]) : new Map(fe.locals);
    if (!fe.nested.has(s.name)) fe.nested.set(s.name, { jsName, decl: { ...s.decl, cname: this.decl.cname ?? this.decl.name }, scope, transfer: s.transfer ? transfer : null });
    const cells = (x) => x.cells.map((cell, k) => ({ v: x.names[k], cell }));
    const st = { k: 'outcall', f: jsName, frame: fe.parent ? UP : FP, region: !!s.transfer,
      in: transfer.flatMap(cells), back: transfer.filter((x) => x.write).flatMap(cells), exits: [] };
    this.push(st);
    if (!s.exits.length) return;
    st.t = this.tmp('i32');
    const ret = this.decl.type.ret;
    st.exits = s.exits.map((x) => this.list(() => this.stmt(!x.fromC ? x : ret.k === 'void' ? { n: 'return' } : { n: 'return', expr: { n: 'ident', name: '__prism_oret', type: ret } })));
  }
}
