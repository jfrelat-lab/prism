// sema-expr.js — expressions: names, conversions, overload resolution, calls, operators, temporaries.
//
// An expression lowers to E = { c, t, lv }: its C text, its type (never a reference: an expression of
// reference type is an lvalue of what it refers to), and whether it is an lvalue. Extra marks:
//   addr   the C text of a pointer to it, when it was made by dereferencing one (so &*p is p)
//   zero   it is a literal 0, a null pointer constant
//   str    it is a string literal (which converts to char * as well as const char *)
//   known  its dynamic type is its static type (a named object, not something reached by pointer)
//
// A conversion is found before it is written: { rank, gen }. Overload resolution compares ranks and
// only the winner's gen() runs, so losing candidates leave no temporaries behind.
//
// Ranks follow the standard's order: 0 exact (a little more for adding const), 1 promotion,
// 2 conversion, 3 user-defined (plus a tenth of its second standard conversion), 4 ellipsis.

import * as T from './types.js';
import { Scope, outward } from './sema.js';
import { literalPrefix, literalUnits, stringWidth, charConstValue } from '../util/charset.js';

/** A type as g++'s terminate message names it: `char const*`, `int`. */
const throwName = (t) => {
  const c = t.c ? ' const' : '';
  if (t.k === 'ptr') return `${throwName(t.to)}*${c}`;
  if (t.k === 'prim' || t.k === 'void') return `${t.k === 'void' ? 'void' : t.name}${c}`;
  if (t.k === 'enum') return `${t.en.name ?? 'enum'}${c}`;
  return T.show(t);
};

const EXACT = 0, QUAL = 0.01, PROMO = 1, CONV = 2, USER = 3, ELLIPSIS = 4;
// What a `const T&` binding an rvalue loses to a `T&&` binding it (13.3.3.2/3): compared between two reference bindings only.
const RVAL = 0.005;
/*
 * Within derived-to-base conversions, the nearer base wins (13.3.3.2/4): random_access_iterator_tag
 * goes to a forward_iterator_tag parameter before an input_iterator_tag one, which is how the STL
 * dispatches on iterator categories. Each base crossed costs HOP, below QUAL.
 */
const HOP = 0.001;
/*
 * A pointer (or member pointer) made bool is a conversion, but the worse one: [over.ics.rank]/4.1,
 * "a conversion that does not convert a pointer to bool is better than one that does". So
 * `cout << p` takes operator<<(const void*), not operator<<(bool) (SuperTuxKart's ssg_help.cpp).
 */
const PTR_BOOL = 0.1;
const CMP = new Set(['==', '!=', '<', '>', '<=', '>=']);

export const exprMethods = {
  // ---------------------------------------------------------------- C spelling of types
  /** The C declaration of `name` with type t, having made sure the structs it needs are declared. */
  /**
   * A C++11 lambda that captures nothing is a function with a closure type that converts to a pointer
   * to it (5.1.2/6) -- and every lambda Dear ImGui writes is used that way: a comparator, a getter,
   * a callback field. So it is written as a static C function, and the expression is its address.
   * Its return type is the declared one, else deduced from its first `return e` (decayed, without
   * const; C++11 asks for a single return statement, g++ for returns of one type), else void.
   */
  lambda(n, cx) {
    if (n.captureDefault) {
      // A capture-default that finds nothing to capture leaves a lambda that captures nothing: a function.
      const implicit = this.implicitCaptures(n, cx);
      if (n.captures.length || implicit.length) return this.closure({ ...n, captures: [...n.captures, ...implicit], captureDefault: null, origin: n }, cx);
    }
    if (n.captures?.length) return this.closure(n, cx);
    const env = { ...cx.env, cls: null };
    const fd = { k: 'func', params: n.params, variadic: n.variadic };
    const retSpecs = n.ret?.specs ?? { storage: null, inline: false, cv: {}, type: { k: 'builtin', words: ['void'] } };
    const type = this.declType(retSpecs, [...(n.ret?.derivs ?? []), fd], env, n);
    const hasValue = (s) => {
      if (!s || typeof s !== 'object') return false;
      if (s.k === 'lambda') return false;
      if (s.k === 'return') return !!s.e;
      return Object.values(s).some((v) => (Array.isArray(v) ? v.some(hasValue) : v && typeof v === 'object' && v.k ? hasValue(v) : false));
    };
    const name = `__prism_lambda${++this.anon}_${T.cIdent(String(this.tag ?? 'unit')).replace(/[^A-Za-z0-9_]/g, '_')}`;
    const f = {
      k: 'func', name, display: 'lambda', cls: null, type, isStatic: true, cLink: false, node: n, params: this.paramInfo(fd, env),
      inline: false, fileStatic: true, cname: name, deduceRet: !n.ret && hasValue(n.body),
    };
    this.attachBody(f, { body: n.body, decl: { derivs: [fd] } }, env);
    f.cStatic = true;
    this.writeFunction(f);
    this.use(f);
    return { c: name, t: T.ptr(f.type), lv: false };
  },
  /*
   * A lambda that CAPTURES is an object (5.1.2/3): a class with one member per captured variable --
   * a reference for `&x`, a copy for `x` -- and a call operator that is const unless the lambda is
   * `mutable`, its body the lambda's. It is declared here as that class, with a constructor taking
   * the captures in order, and the expression is a temporary built from them. The members' types are
   * the variables', reached through the class's template bindings (`__prism_capN`), so no type has
   * to be spelled back as source. The call operator is written at once, as a lambda's function is,
   * so a deduced return type is known before anything calls it.
   */
  closure(n, cx) {
    // One class per lambda in each function written, however often its expression is typed there: `auto f = [x] { ... };`
    // types it to deduce f's type, then to initialise f. (A function template's instances share the lambda's node,
    // each with its own class.) The captured values are this use's.
    const key = n.origin ?? n, home = cx.fn?.f ?? null;
    const made = key.closures?.get(home);
    if (made) return this.classTemp({ k: 'class', cls: made }, this.closureArgs(n, cx), cx, n);
    const name = `__prism_closure${++this.anon}_${T.cIdent(String(this.tag ?? 'unit')).replace(/[^A-Za-z0-9_]/g, '_')}`;
    const bind = new Map(cx.env.bind ?? []);
    const specsOf = (type) => ({ storage: null, inline: false, virtual: false, friend: false, explicit: false, cv: {}, type });
    const named = (id) => ({ parts: [{ name: id }], global: false });
    const args = [], fields = [], params = [], inits = [];
    let self = null;
    n.captures.forEach((c, i) => {
      if (n.captures.findIndex((d) => d.name === c.name) !== i) this.fail(`'${c.name}' is captured twice`, n);
      // [this]: a pointer to the enclosing object, member __prism_self, which the body's `this` and its
      // unqualified members read (thisObject).
      if (c.self) {
        const o = this.thisObject(cx, n);
        self = o.t;
        bind.set(`__prism_cap${i}`, T.ptr(o.t));
        const spec = specsOf({ k: 'named', qname: named(`__prism_cap${i}`) });
        fields.push({ k: 'decl', specs: spec, decl: { name: named('__prism_self'), derivs: [] }, cLink: false, access: 'public' });
        params.push({ specs: spec, decl: { name: named(`__prism_arg${i}`), derivs: [] }, def: null });
        inits.push({ name: named('__prism_self'), args: [{ k: 'id', name: named(`__prism_arg${i}`), loc: n.loc }] });
        args.push({ c: o.addr, t: T.ptr(o.t), lv: false });
        return;
      }
      const x = this.expr({ k: 'id', name: named(c.name), loc: n.loc }, cx);
      if (x.t.k === 'func') this.fail(`'${c.name}' is not a variable`, n);
      const t = x.t.k === 'ref' ? x.t.to : x.t;
      if (t.k === 'array' && !c.byRef) this.fail(`capturing the array '${c.name}' by copy is not supported`, n);
      bind.set(`__prism_cap${i}`, t);
      const derivs = c.byRef ? [{ k: 'ref' }] : [];
      const spec = specsOf({ k: 'named', qname: named(`__prism_cap${i}`) });
      fields.push({ k: 'decl', specs: spec, decl: { name: named(c.name), derivs }, cLink: false, access: 'public' });
      // A copy is made once, into the member: the constructor takes the variable by const reference.
      params.push({ specs: c.byRef ? spec : { ...spec, cv: { const: true } }, decl: { name: named(`__prism_arg${i}`), derivs: [{ k: 'ref' }] }, def: null });
      inits.push({ name: named(c.name), args: [{ k: 'id', name: named(`__prism_arg${i}`), loc: n.loc }] });
      args.push(x);
    });
    const ctor = {
      k: 'func', specs: specsOf(null), decl: { name: named(name), derivs: [{ k: 'func', params, variadic: false, cv: {} }] },
      inits, body: { k: 'block', stmts: [] }, cLink: false, inClass: name, access: 'public', loc: n.loc,
    };
    const call = {
      k: 'func', specs: n.ret?.specs ?? specsOf({ k: 'builtin', words: ['void'] }),
      decl: { name: named('operator()'), derivs: [...(n.ret?.derivs ?? []), { k: 'func', params: n.params, variadic: n.variadic, cv: n.mutable ? {} : { const: true } }] },
      inits: [], body: n.body, cLink: false, inClass: name, access: 'public', loc: n.loc,
    };
    const node = { k: 'class', key: 'struct', name, bases: [], members: [...fields, ctor, call], cLinkage: false, pack: null, loc: n.loc };
    const cls = this.declareClass(node, { scope: cx.env.scope, cls: null, bind }, { bind });
    (key.closures ??= new Map()).set(home, cls);
    if (self) cls.capturedThis = self;
    const op = cls.methods.find((f) => f.name === 'operator()');
    const hasValue = (s) => {
      if (!s || typeof s !== 'object') return false;
      if (s.k === 'lambda') return false;
      if (s.k === 'return') return !!s.e;
      return Object.values(s).some((v) => (Array.isArray(v) ? v.some(hasValue) : v && typeof v === 'object' && v.k ? hasValue(v) : false));
    };
    op.deduceRet = !n.ret && hasValue(n.body);
    this.writeFunction(op);
    this.use(op);
    return this.classTemp({ k: 'class', cls }, args, cx, n);
  },
  /** The values a closure is built from, in its constructor's order: the enclosing object's address, or each variable. */
  closureArgs(n, cx) {
    return n.captures.map((c) => {
      if (c.self) { const o = this.thisObject(cx, n); return { c: o.addr, t: T.ptr(o.t), lv: false }; }
      return this.expr({ k: 'id', name: { parts: [{ name: c.name }], global: false }, loc: n.loc }, cx);
    });
  },
  /**
   * What a capture-default captures (5.1.2/11-12): each variable of automatic storage of the enclosing function that the
   * body names -- by reference for [&], by copy for [=] -- and the enclosing object when the body uses `this` or one of
   * its members. A name the body declares again is captured too, which a reference makes harmless; statics, globals
   * and members are reached as they are, not captured.
   */
  implicitCaptures(n, cx) {
    const named = new Set(n.captures.map((c) => c.name));
    const names = new Set();
    let usesThis = false;
    const walk = (x) => {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (x.k === 'this') usesThis = true;
      if (x.k === 'id' && x.name?.parts?.length === 1 && !x.name.global) names.add(x.name.parts[0].name);
      for (const [key, v] of Object.entries(x)) if (key !== 'loc' && v && typeof v === 'object') walk(v);
    };
    walk(n.body);
    const out = [];
    for (const name of names) {
      if (named.has(name)) continue;
      const r = this.lookupName({ parts: [{ name }], global: false }, cx.env);
      if (!r) continue;
      if (r.owner) { usesThis = true; continue; }
      const e = r.ent;
      if (e.k === 'var' && !e.global && !e.field && !e.isStatic && !e.staticMember) out.push({ name, byRef: n.captureDefault === '&' });
    }
    if (usesThis && !named.has('this') && cx.fn?.f.cls && !cx.fn.f.isStatic) out.push({ name: 'this', self: true });
    return out;
  },
  ct(t, name = '') { this.needType(t, true); return T.cDecl(this.abiType(t), name); },
  /**
   * The type as C has to spell it: a function that returns a pinned class takes the hidden result
   * pointer first (after the object, for a member) and returns nothing; one it takes by value comes
   * by address. A function's own signature is written this way (signature), and so must every
   * pointer to one -- 0.6.1's plugins keep a `List<DetectedGame> (*)(const FSList &)`.
   */
  abiType(t) {
    switch (t.k) {
      case 'ptr': { const to = this.abiType(t.to); return to === t.to ? t : { ...t, to }; }
      case 'ref': { const to = this.abiType(t.to); return to === t.to ? t : { ...t, to }; }
      case 'array': { const of = this.abiType(t.of); return of === t.of ? t : { ...t, of }; }
      case 'memptr': { const to = this.abiType(t.to); return to === t.to ? t : { ...t, to }; }
      case 'func': {
        const sret = this.pinnedType(t.ret);
        if (!sret && !t.params.some((p) => this.pinnedType(p))) return t;
        return { ...t, ret: sret ? T.VOID : t.ret, params: [...(sret ? [T.ptr(T.uncst(t.ret))] : []), ...t.params.map((p) => this.cParamType(p))] };
      }
      default: return t;
    }
  },
  needType(t, byValue) {
    switch (t.k) {
      case 'class': if (byValue) this.needStruct(t.cls); else this.forward(t.cls); break;
      case 'ptr': case 'ref': this.needType(t.to, false); break;
      case 'memptr': this.forward(t.cls); this.needType(t.to, false); break;
      // C has no array of an incomplete type, not even behind a pointer: Area (*)[N] needs Area's
      // definition, or its rows are 0 bytes apart (Queen's Grid::_area).
      case 'array': this.needType(t.of, true); break;
      case 'func': this.needType(t.ret, t.ret.k === 'class'); for (const p of t.params) this.needType(p, p.k === 'class'); break;
      default:
    }
  },
  /** A pointer stepped by `+`, `-`, `[]`, `++` or `+=`: C steps by the pointee's size, so its struct must be defined. */
  stepped(t) {
    if (t.k === 'ptr') this.needType(t.to, true);
  },
  forward(cls) {
    if (this.fwdDone.has(cls)) return;
    this.fwdDone.add(cls);
    this.out.fwd.push(`${cls.key === 'union' ? 'union' : 'struct'} ${cls.cname};`);
  },
  needStruct(cls) {
    if (this.structsDone.has(cls)) return;
    this.complete(cls, cls.node);
    this.structsDone.add(cls);
    this.forward(cls);
    const lines = [];
    // The table pointer first, then the primary base, then the other bases in order: the class and
    // its primary chain share one address, which is what a table's offset to the top relies on.
    if (cls.ownVptr) lines.push('  void **__vptr;');
    const order = cls.bases.map((_, i) => i);
    if (cls.primaryBase > 0) order.splice(order.indexOf(cls.primaryBase), 1), order.unshift(cls.primaryBase);
    for (const i of order) {
      const b = cls.bases[i];
      if (cls.virt[i]) { this.forward(b); lines.push(`  struct ${b.cname} *__vp${i};`); continue; }
      this.needStruct(b);
      lines.push(`  struct ${this.partName(b)} __b${i};`);
    }
    for (const f of cls.fields) lines.push(`  ${this.ct(f.type.k === 'ref' ? T.ptr(f.type.to) : f.type, f.cname)}${f.bits != null ? ` : ${f.bits}` : ''};`);
    // An empty class has size 1 in C++ and no spelling in C.
    if (!lines.length) lines.push('  char __empty;');
    const key = cls.key === 'union' ? 'union' : 'struct';
    // With virtual bases, two structs: the part a derived class embeds, and the complete object --
    // the same members first, so a pointer to either reads them at the same offsets, then each
    // virtual base once.
    // A class defined under `#pragma pack(n)` is laid out under it here too, wherever its struct lands.
    const pk = cls.node?.pack;
    const packed = (text) => (pk ? `#pragma pack(push, ${pk})\n${text}\n#pragma pack(pop)` : text);
    if (cls.vbases.length) {
      this.out.types.push(packed(`${key} ${cls.cname}__p {\n${lines.join('\n')}\n};`));
      cls.vbases.forEach((v, k) => { this.needStruct(v); lines.push(`  struct ${this.partName(v)} __vb${k};`); });
    }
    this.out.types.push(packed(`${key} ${cls.cname} {\n${lines.join('\n')}\n};`));
  },

  // ---------------------------------------------------------------- special members
  isClassy(t) { while (t.k === 'array') t = t.of; return t.k === 'class' ? t.cls : null; },
  needsCtor(cls) {
    this.complete(cls, cls.node);
    return cls.ctors.length > 0 || cls.ctorTemplates?.length > 0 || cls.hasVptr || cls.vbases.length > 0 || cls.bases.some((b) => this.needsCtor(b))
      || cls.fields.some((f) => { const c = this.isClassy(f.type); return (c && this.needsCtor(c)) || !!f.def; });
  },
  needsDtor(cls) {
    this.complete(cls, cls.node);
    return !!cls.dtor || cls.bases.some((b) => this.needsDtor(b))
      || cls.fields.some((f) => { const c = this.isClassy(f.type); return c && this.needsDtor(c); });
  },
  /**
   * A PINNED class may not be moved by copying its bytes: one with a copy constructor of its own,
   * or with a base or member that has one. ScummVM 0.10.0's Common::String points into itself
   * (`_str == _storage`, its small-string storage), and a String moved like a C struct reads
   * garbage. Such a class is treated as the Itanium ABI treats one with a non-trivial copy
   * constructor: constructed where it will live, returned through a hidden pointer (`__sret`),
   * passed by value through an invisible reference that the caller owns and destroys.
   */
  pinned(cls) {
    if (cls.pinnedMemo !== undefined) return cls.pinnedMemo;
    // Not known yet of a class only declared (a function type may name one by value before its definition).
    if (!cls.complete && !cls.pending) return false;
    this.complete(cls, cls.node);
    cls.pinnedMemo = false;               // a class may hold a pointer to itself; never itself
    return (cls.pinnedMemo = !!this.userCopyCtor(cls) || !!this.userMoveCtor(cls) || cls.bases.some((b) => this.pinned(b))
      || cls.fields.some((f) => { const c = this.isClassy(f.type); return !!c && this.pinned(c); }));
  },
  pinnedType(t) { return t?.k === 'class' && this.pinned(t.cls); },
  /** Does f return through a hidden pointer? */
  sret(f) { return !f.isCtor && !f.isDtor && this.pinnedType(f.type.ret); },
  /** A parameter's C type: a pinned class by value is passed by its address. */
  cParamType(p) { return p.k === 'ref' ? T.ptr(p.to) : this.pinnedType(p) ? T.ptr(T.uncst(p)) : p; },
  /*
   * A user copy constructor takes an lvalue reference; a move constructor (T&&) is no copy constructor
   * (12.8/2-3), and taking it for one hid the copy that `shared_ptr(const shared_ptr &) = default` stands for.
   */
  userCopyCtor(cls, rv = false) {
    return cls.ctors.find((f) => f.type.params.length >= 1 && f.type.params[0].k === 'ref' && !!f.type.params[0].rv === rv
      && f.type.params[0].to.k === 'class' && f.type.params[0].to.cls === cls && f.params.slice(1).every((p) => p.def));
  },
  userMoveCtor(cls) { return this.userCopyCtor(cls, true); },
  needsCopy(cls) {
    this.complete(cls, cls.node);
    return !!this.userCopyCtor(cls) || !!this.userMoveCtor(cls) || cls.hasVptr || cls.vbases.length > 0 || cls.bases.some((b) => this.needsCopy(b))
      || cls.fields.some((f) => { const c = this.isClassy(f.type); return c && this.needsCopy(c); });
  },
  /** The user copy assignment (by lvalue reference or by value); with rv, the move assignment (T&&). */
  userAssign(cls, rv = false) {
    const set = cls.scope.get('operator=');
    return set?.list.find((f) => f.type.params.length === 1 && ((f.type.params[0].k === 'ref' && !!f.type.params[0].rv === rv
      && f.type.params[0].to.k === 'class' && f.type.params[0].to.cls === cls) || (!rv && f.type.params[0].k === 'class' && f.type.params[0].cls === cls)));
  },
  needsAssign(cls) {
    this.complete(cls, cls.node);
    return !!this.userAssign(cls) || !!this.userAssign(cls, true) || cls.hasVptr || cls.vbases.length > 0 || cls.bases.some((b) => this.needsAssign(b))
      || cls.fields.some((f) => { const c = this.isClassy(f.type); return c && this.needsAssign(c); });
  },
  /** The implicitly declared member of this kind, made once. */
  implicit(cls, kind) {
    const key = `__implicit_${kind}`;
    if (cls[key]) return cls[key];
    const self = { k: 'class', cls };
    const type = kind === 'copy' ? T.func(T.VOID, [T.ref(T.cst(self))]) : kind === 'move' ? T.func(T.VOID, [T.rref(self)])
      : kind === 'assign' ? T.func(T.ref(self), [T.ref(T.cst(self))]) : T.func(T.VOID, []);
    const name = kind === 'dtor' ? '<dtor>' : kind === 'assign' ? 'operator=' : '<ctor>';
    const f = {
      k: 'func', name, display: `${cls.name}::<implicit ${kind}>`, cls, type, isStatic: false, isCtor: kind === 'ctor' || kind === 'copy' || kind === 'move',
      isDtor: kind === 'dtor', inline: true, implicit: kind, params: type.params.map(() => ({ name: '__o', def: null })),
    };
    f.cname = this.mangleName(name, cls, type, null);
    return (cls[key] = f);
  },
  /** The constructor that makes a cls from no arguments; null if that needs no code at all. */
  defaultCtor(cls, node) {
    if (!this.needsCtor(cls)) return null;
    if (!cls.ctors.length) return this.implicit(cls, 'ctor');
    const f = cls.ctors.find((c) => c.params.every((p) => p.def));
    if (!f) this.fail(`${cls.name} has no default constructor`, node);
    return f;
  },
  dtorOf(cls) { return this.needsDtor(cls) ? (cls.dtor ?? this.implicit(cls, 'dtor')) : null; },
  copyCtorOf(cls) { return this.needsCopy(cls) ? (this.userCopyCtor(cls) ?? this.implicit(cls, 'copy')) : null; },

  /**
   * A call's function, used unless the call is in an unevaluated operand (sizeof, decltype, noexcept: 5/8), which
   * odr-uses nothing -- libstdc++'s declval() has a body that static_asserts if it is ever instantiated. A deleted
   * function is refused there too.
   */
  useEvaluated(f, cx) {
    if (f.deleted) this.fail(`${f.display}: use of a deleted function`, cx.node ?? f.node);
    if (!cx.sizeofOnly) this.use(f);
  },
  // ---------------------------------------------------------------- functions in use
  /** Mark a function used: its prototype is written, and its body queued if this unit has it. */
  use(f) {
    // A deleted function (8.4.3) takes part in overload resolution; choosing it is the error -- in a
    // substitution, a failure that drops the candidate (deduce).
    if (f.deleted) this.fail(`${f.display}: use of a deleted function`, f.node);
    if (f.used) {
      /*
       * Used before its body was seen -- `&Logic::fnKillId` in a table above the definition, a
       * destructor in a vtable above `String::~String() {...}` -- and defined since: the body is
       * written now -- and a static or inline one gets its prototype made static to match.
       */
      if (!f.queued && f.body) {
        f.queued = true;
        if ((f.inline || f.fileStatic) && !f.cStatic && f.protoAt !== undefined && !this.isWeak(f)) {
          f.cStatic = true;
          for (let k = 0; k < (this.splits(f) ? 2 : 1); k++) this.out.protos[f.protoAt + k] = `static ${this.out.protos[f.protoAt + k]}`;
        }
        this.queue.push(f);
      }
      return f;
    }
    f.used = true;
    const hasBody = !!f.body || !!f.implicit || (f.cls && this.findTemplateBody(f));
    const weak = this.isWeak(f);
    const stat = hasBody ? (f.inline || f.fileStatic) && !weak : false;
    f.cStatic = stat;
    f.protoAt = this.out.protos.length;
    this.out.protos.push(`${stat ? 'static ' : ''}${this.signature(f)}${weak ? ' __attribute__((weak))' : ''};`);
    // The base-subobject constructor or destructor beside the complete object's (see writeFunction).
    if (this.splits(f)) this.out.protos.push(`${stat ? 'static ' : ''}${this.signature(f, '__base')}${weak ? ' __attribute__((weak))' : ''};`);
    if (hasBody) { f.queued = true; this.queue.push(f); }
    return f;
  },
  /**
   * A class template's member is defined by every unit that sees its body and needed by units that
   * may not: ScummVM's scummvm.cpp destroys a Common::Debugger<ScummDebugger> whose destructor only
   * scumm/debugger.cpp can see. g++ emits each such copy as a weak (COMDAT) symbol and keeps one;
   * so does this -- external, __attribute__((weak)), and the C linker keeps the first.
   */
  isWeak(f) { return (!!f.cls?.template && !f.implicit) || (!!f.fromTemplate && !f.fileStatic); },
  /** A class template's member defined outside the class: found by name and signature for this instance. */
  findTemplateBody(f) {
    if (f.body) return true;
    const cls = f.cls;
    if (cls && !cls.template) {
      // A member of a class nested in a class template's instance, defined outside both.
      const up = this.templateHome(cls);
      if (!up || up.home.specialised) return false;
      for (const it of up.home.template.nestedOutOfLine ?? []) {
        if (it.nestPath.join('::') !== up.path.join('::')) continue;
        const before = f.body;
        const g = this.outOfLine(it, cls);
        if (g !== f && !before) continue;
        if (f.body) return true;
      }
      return !!f.body;
    }
    if (!cls?.template || (cls.specialised && !cls.partialAst)) return false;
    for (const it of cls.template.outOfLine) {
      if (!this.ownsDefinition(cls, it)) continue;
      const before = f.body;
      const g = this.outOfLine(it, cls);
      if (g !== f && !before) continue;
      if (f.body) return true;
    }
    return !!f.body;
  },
  signature(f, suffix = '') {
    const ps = [];
    if (f.cls && !f.isStatic) ps.push(this.ct(T.ptr(f.type.thisConst ? T.cst({ k: 'class', cls: f.cls }) : { k: 'class', cls: f.cls }), 'this'));
    // A pinned class comes back through a hidden pointer, after `this`; one passed by value comes by its address.
    if (this.sret(f)) ps.push(this.ct(T.ptr(T.uncst(f.type.ret)), '__sret'));
    f.type.params.forEach((p, i) => ps.push(this.ct(this.cParamType(p), this.paramName(f, i))));
    if (f.type.variadic) ps.push('...');
    const ret = this.sret(f) ? T.VOID : f.type.ret.k === 'ref' ? T.ptr(f.type.ret.to) : f.type.ret;
    return this.ct(ret, `${f.cname}${suffix}(${ps.length ? ps.join(', ') : 'void'})`);
  },
  paramName(f, i) { return f.params[i]?.name ? T.cIdent(f.params[i].name) : `__p${i}`; },

  // ---------------------------------------------------------------- temporaries
  /** A new function-level temporary of type t; its C name. */
  temp(cx, t) {
    // In a constant initialiser there is nowhere to put one: the initialiser is dynamic.
    // In sizeof's operand, which is never evaluated, an object of the type is all it needs: a null one.
    if (!cx.fn && cx.sizeofOnly) return `(*(${this.ct(T.ptr(T.uncst(t)))})0)`;
    if (!cx.fn) { cx.dynamic = true; return '__dyn'; }
    const name = `__t${++cx.fn.ntemp}`;
    cx.fn.temps.push(`${this.ct(t, name)};`);
    return name;
  },
  /** A class rvalue, held in a temporary so that it has an address; destroyed at the end of the full expression. */
  materialize(e, cx) {
    if (e.lv || e.addr) return e;
    const name = this.temp(cx, T.uncst(e.t));
    const cls = this.isClassy(e.t);
    if (cls && this.dtorOf(cls)) cx.pending.push({ name, cls });
    return { c: `(*(${name} = ${e.c}, &${name}))`, t: e.t, lv: true, addr: `(${name} = ${e.c}, &${name})`, known: true, temporary: true };
  },
  addrOf(e, cx) {
    if (e.addr) return e.addr;
    if (!e.lv) e = this.materialize(e, cx);
    return e.addr ?? `(&${e.c})`;
  },

  // ---------------------------------------------------------------- names
  /** { ent, path, owner } for a (possibly qualified) name: owner is the class it was found in, if any. */
  lookupName(q, env) {
    const last = q.parts[q.parts.length - 1].name;
    if (q.parts.length > 1) {
      const pre = this.qualified({ parts: q.parts.slice(0, -1), global: q.global }, env);
      if (pre?.k === 'namespace') {
        const ent = pre.ns.scope.find(last);
        return ent ? { ent, path: [], owner: null, qualified: true } : null;
      }
      if (pre?.k === 'type' && pre.type.k === 'enum') {
        const ent = pre.type.en.scope?.get(last);
        return ent ? { ent, path: [], owner: null, qualified: true } : null;
      }
      const ot = this.namedType({ parts: q.parts.slice(0, -1), global: q.global }, env);
      if (ot.k !== 'class') return null;
      if (!ot.cls.defining) this.complete(ot.cls);
      const m = this.memberEntity(ot.cls, last);
      return m ? { ent: m.ent, path: m.path, owner: ot.cls, qualified: true, found: m.cls } : null;
    }
    if (q.global) { const ent = this.global.find(last); return ent ? { ent, path: [], owner: null } : null; }
    // A template's value parameter, bound in an instance: a constant, as an enumerator is.
    const bound = env.bind?.get(last);
    // A pointer parameter's: the array it was given (which decays), or the address `&name` gave, a constant.
    // A function a pointer parameter was given: that function, called or decaying as its name would.
    if (bound?.k === 'tvalue' && bound.func) return { ent: { k: 'funcs', name: last, list: [bound.func] }, path: [], owner: null };
    // A member function a pointer-to-member parameter was given: the value `&C::f` has anywhere else.
    if (bound?.k === 'tvalue' && bound.mfunc) { const m = this.memberPointer({ funcs: [bound.mfunc] }, null); return { ent: { k: 'enumerator', value: 0, ctext: m.c, type: m.t }, path: [], owner: null }; }
    if (bound?.k === 'tvalue' && bound.sym) return bound.decays ? { ent: bound.sym, path: [], owner: null }
      : { ent: { k: 'enumerator', value: 0, ctext: `(&${bound.sym.cname})`, type: T.ptr(bound.sym.type) }, path: [], owner: null };
    if (bound?.k === 'tvalue' && bound.big !== undefined) return { ent: { k: 'enumerator', value: 0, big: bound.big, ctext: bound.ctext, type: bound.vtype }, path: [], owner: null };
    if (bound?.k === 'tvalue' && bound.ctext) return { ent: { k: 'enumerator', value: 0, ctext: `((int)${bound.ctext})`, type: bound.vtype ?? T.INT }, path: [], owner: null };
    if (bound?.k === 'tvalue') return { ent: { k: 'enumerator', value: bound.value, type: bound.vtype ?? T.INT }, path: [], owner: null };
    return outward(env.scope, (s) => {
      if (s.cls) {
        const m = this.memberEntity(s.cls, last);
        return m ? { ent: m.ent, path: m.path, owner: s.cls, found: m.cls } : null;
      }
      const ent = s.find(last);
      return ent ? { ent, path: [], owner: null } : null;
    });
  },
  /** *this -- in a lambda that captures this, the enclosing object's, unless `owner` (a member's class) is the closure. */
  thisObject(cx, node, owner = null) {
    if (!cx.fn?.f.cls || cx.fn.f.isStatic) this.fail('a non-static member used without an object', node);
    const outer = cx.fn.f.cls.capturedThis;
    if (outer && owner !== cx.fn.f.cls) {
      const p = `(this->__prism_self)`;
      return { c: `(*${p})`, t: outer, lv: true, addr: p };
    }
    const t = { k: 'class', cls: cx.fn.f.cls };
    return { c: '(*this)', t: cx.fn.f.type.thisConst ? T.cst(t) : t, lv: true, addr: 'this' };
  },
  /** A data member of obj (found at `path` of base members, then through anonymous members). */
  fieldOf(obj, ent, path, cx) {
    // Reaching into an object needs its struct defined, even when only a pointer to it was ever declared.
    this.needStruct(obj.t.cls);
    const steps = [...path, ...(ent.via ?? []), ent.cname].join('.');
    const c = obj.addr ? `(${obj.addr})->${steps}` : `(${this.materialize(obj, cx).c}).${steps}`;
    let t = ent.type;
    if (t.k === 'ref') return { c: `(*${c})`, t: t.to, lv: true, addr: c };
    // A mutable member is not const through a const object (String's _refCount, in incRefCount() const).
    if (obj.t.c && t.k !== 'array' && !ent.mutable) t = T.cst(t);
    return { c, t, lv: true, bits: ent.bits != null };
  },
  varExpr(ent, cx) {
    // A const integer with a known value is that value, as g++ folds it -- everywhere: C needs a
    // constant in a static initialiser (`1116 + stereospread`, mt32's freeverb.h), and a class's
    // `static const uint32 _builtinCapacity = 32;` is defined by no unit at all (common/str.h; read as
    // a variable, memcpy copied whatever nothing held). Its address is still the variable's:
    // `doOutput(&newline_character, 1)` (agos's charset.cpp).
    if (ent.constValue !== undefined) return { c: String(ent.constValue), t: T.uncst(ent.type), declT: ent.type, lv: false, constAddr: { c: `(&${ent.cname})`, t: T.ptr(ent.type), ent } };
    if (ent.constText !== undefined) return { c: ent.constText, t: T.uncst(ent.type), declT: ent.type, lv: false, constAddr: { c: `(&${ent.cname})`, t: T.ptr(ent.type), ent } };
    if (ent.global) this.useGlobal(ent);
    if (ent.type.k === 'ref') return { c: `(*${ent.cname})`, t: ent.type.to, declT: ent.type, lv: true, addr: ent.cname };
    return { c: ent.cname, t: ent.type, lv: true, known: true, constValue: ent.constValue };
  },

  // ---------------------------------------------------------------- conversions
  decay(e) {
    if (e.t.k === 'array') return { ...e, c: e.c, t: T.ptr(T.elemOf(e.t)), lv: false, addr: undefined };
    if (e.t.k === 'func') return { ...e, t: T.ptr(e.t), lv: false, addr: undefined };
    return e;
  },
  /** A standard conversion of e to the non-class, non-reference type V. */
  scalarConv(e, V) {
    // `&C::f` of an overloaded member: the target type picks one (kyra's FileType table of LoadFunc).
    if (e.memberOverload) {
      const f = V.k === 'memptr' ? e.memberOverload.find((g) => T.same(this.memberPointerType(g).to, V.to)) : null;
      return f ? { rank: EXACT, gen: () => this.memberPointer({ funcs: [f] }, e.node).c } : null;
    }
    // An overloaded function named without being called (`nameofclass::CreateInstance`, idClass having a second,
    // CreateInstance( const char * )): the pointer type it is converted to picks the one of that type.
    if (e.funcs && !e.c && !e.templates && V.k === 'ptr' && V.to.k === 'func') {
      const f = e.funcs.find((g) => (!g.cls || g.isStatic) && T.same(g.type, V.to, { top: false }));
      if (f) return { rank: EXACT, gen: () => { this.use(f); return f.cname; } };
    }
    /*
     * A function template named without arguments to call it with: the pointer type it is converted to
     * deduces them (14.8.2.2) -- `cout << endl`, where basic_ostream's operator<< takes a
     * basic_ostream& (*)(basic_ostream&) -- a plain function of that type first.
     */
    if (e.templates && !e.c && V.k === 'ptr' && V.to.k === 'func') {
      const plain = e.funcs?.find((g) => (!g.cls || g.isStatic) && T.same(g.type, V.to, { top: false }));
      if (plain) return { rank: EXACT, gen: () => { this.use(plain); return plain.cname; } };
      const want = V.to;
      for (const ft of e.templates) {
        const pseudo = want.params.map((t) => ({ c: '', t: this.stripRef(t), lv: true }));
        let f = null;
        try { f = this.deduce(ft, e.targs ?? [], pseudo, e.env ?? ft.env, e.node); } catch { f = null; }
        if (f && (!f.cls || f.isStatic) && T.same(f.type, want, { top: false })) return { rank: EXACT, gen: () => { this.use(f); return f.cname; } };
      }
      return null;
    }
    const from = this.decay(e), F = from.t;
    if (T.same(F, V, { top: false })) return { rank: EXACT, gen: () => from.c };
    if (T.isArith(V) && T.isArith(F)) {
      if (V.k === 'enum') return null;                       // nothing converts implicitly TO an enum
      if (F.k === 'enum' && F.en.scoped) return null;        // ...nor FROM a scoped one (7.2/9)
      const promo = T.same(T.promote(F), V, { top: false }) || (F.k === 'prim' && F.name === 'float' && V.name === 'double');
      return { rank: promo ? PROMO : CONV, gen: () => `((${T.cDecl(T.uncst(V))})${from.c})` };
    }
    if (V.k === 'ptr') {
      if (e.zero) return { rank: CONV, gen: () => `((${this.ct(T.uncst(V))})0)` };
      // To nullptr_t only a null pointer constant converts; from one, any value of it, to any pointer (4.10/1).
      if (V.nullptrT) return null;
      if (F.nullptrT) return { rank: CONV, gen: () => `((${this.ct(T.uncst(V))})(${from.c}))` };
      if (F.k !== 'ptr') return null;
      // g++ 2.x: a string literal is a char[], as before the standard made it const (GCC2_RULES).
      const dropsConst = F.to.c && !V.to.c && !(e.str && this.gcc2);
      if (T.same(F.to, V.to, { top: false })) {
        if (dropsConst && !e.str) return null;
        return { rank: dropsConst ? CONV : F.to.c === V.to.c ? EXACT : QUAL, gen: () => (dropsConst ? `((${this.ct(T.uncst(V))})${from.c})` : from.c) };
      }
      if (dropsConst) return null;
      // Several levels: `byte **` to `const byte *const *`, C++'s qualification conversion.
      if (this.qualifiesTo(F.to, V.to)) return { rank: QUAL, gen: () => `((${this.ct(T.uncst(V))})${from.c})` };
      // A conversion that also adds const is that conversion plus a qualification one, so the worse (13.3.3.2/3):
      // _Rb_tree's _S_right(_Base_ptr) over _S_right(_Const_Base_ptr) for a node pointer.
      const adds = V.to.c && !F.to.c ? QUAL : 0;
      if (V.to.k === 'void' && F.to.k !== 'func') return { rank: CONV + adds, gen: () => `((${this.ct(T.uncst(V))})${from.c})` };
      // Visual C++ converts a function's address to void * as well: kkrieger_oplist.cpp's KHandlers
      // table keeps its handlers in void * fields (src/cxx/index.js).
      // g++ 2.x: int * to unsigned int * and the like, signedness only (GCC2_RULES, src/cxx/index.js).
      if (this.gcc2 && T.isInteger(F.to) && T.isInteger(V.to) && F.to.k === 'prim' && V.to.k === 'prim'
        && F.to.name !== 'bool' && V.to.name !== 'bool' && T.intRank(F.to) === T.intRank(V.to)) {
        return { rank: CONV, gen: () => `((${this.ct(T.uncst(V))})${from.c})` };
      }
      if (V.to.k === 'void' && F.to.k === 'func' && (this.msvc || this.gcc2)) return { rank: CONV, gen: () => `((${this.ct(T.uncst(V))})${from.c})` };
      if (V.to.k === 'class' && F.to.k === 'class') {
        const path = this.derivedPath(F.to.cls, V.to.cls);
        if (path) return { rank: CONV + path.length * HOP + adds, gen: () => this.upcastPtr(from.c, path, V.to.cls) };
      }
      return null;
    }
    if (V.k === 'prim' && V.name === 'bool' && (F.k === 'ptr' || F.k === 'memptr')) return { rank: CONV + PTR_BOOL, gen: () => `(${from.c} != 0)` };
    if (V.k === 'memptr') {
      if (e.zero) return { rank: CONV, gen: () => `((${this.ct(T.uncst(V))})0)` };
      if (F.k !== 'memptr' || !T.same(F.to, V.to)) return null;
      if (F.cls === V.cls) return { rank: EXACT, gen: () => from.c };
      // A base's member as the derived class's, where the base sits at the derived class's address.
      const path = this.derivedPath(V.cls, F.cls);
      if (path && path.every((p) => p === '__b0')) return { rank: CONV, gen: () => `((${this.ct(T.uncst(V))})${from.c})` };
      return null;
    }
    return null;
  },
  /**
   * C++'s rule for pointees through several levels of pointer (4.4): the same types, const never
   * removed, and wherever it is added every level between there and the top const too -- so that
   * `char **` cannot become `const char **`, through which a const char could be stored in a char *.
   */
  qualifiesTo(f, v) {
    let allConst = true;
    for (;;) {
      // an array is no level of its own: its elements are qualified as it is (idDrawVert (*)[3] to const idDrawVert (*)[3])
      if (f.k === 'array' && v.k === 'array') { if (f.n !== v.n) return false; f = f.of; v = v.of; continue; }
      if (f.c && !v.c) return false;
      if (v.c && !f.c && !allConst) return false;
      allConst = allConst && !!v.c;
      if (f.k !== v.k) return false;
      if (f.k !== 'ptr') return T.same(T.uncst(f), T.uncst(v));
      f = f.to; v = v.to;
    }
  },
  /** The path from class d to its base b ([] when they are one class); an incomplete class has no bases. */
  derivedPath(d, b) {
    if (d === b) return [];
    if (!d.complete && !d.pending) return null;
    return this.basePath(this.complete(d), b);
  },
  /** A pointer to a class, as a pointer to the base reached by `path`. */
  upcastPtr(c, path, base) {
    if (!path.length) return c;
    if (path.every((p) => p === '__b0')) return `((struct ${base.cname} *)${c})`;
    // A base that is not first sits at an offset; a null pointer stays null. The pointer is read
    // twice, so anything but a plain name is read once into a local first: `new File` converted to
    // a second or virtual base made two objects when the expression was written out twice.
    if (/^\(*&?\(*[A-Za-z_]\w*\)*((->|\.)[A-Za-z_]\w*(\[0\])?\)*)*$/.test(c)) return `(${c} ? &(${c})->${path.join('.')} : (struct ${base.cname} *)0)`;
    const u = `__up${++this.anon}`;
    return `({ __typeof__(${c}) ${u} = (${c}); ${u} ? &${u}->${path.join('.')} : (struct ${base.cname} *)0; })`;
  },
  /** A copy of the class value e (of class cls or derived from it), as a C rvalue of struct cls. */
  copyOf(e, cls, cx) {
    const self = { k: 'class', cls };
    const path = this.basePath(e.t.cls, cls);
    // An xvalue (std::move(x)) given by value to a class with a constructor from T&& is moved, as overload resolution
    // picks it: libstdc++'s __push_heap takes its _Tp __value so, from _GLIBCXX_MOVE, for a unique_ptr.
    if (this.std11 && !e.lv && e.addr && !e.temporary && cls.ctors.some((f) => f.type.params[0]?.k === 'ref' && f.type.params[0].rv)) {
      const pick = this.pickCtor(cls, [e], cx, cx.node);
      if (pick.f) {
        this.useEvaluated(pick.f, cx);
        const name = this.temp(cx, self);
        if (this.dtorOf(cls)) cx.pending.push({ name, cls });
        return `(*(${pick.f.cname}(${[`&${name}`, ...pick.cArgs].join(', ')}), &${name}))`;
      }
    }
    const cc = this.copyCtorOf(cls);
    if (this.pinned(cls)) {
      // Never moved by its bytes: a temporary of the class is the object itself, left to die at the
      // end of the full expression; anything else is copied into a temporary of the caller's.
      if (e.temporary && e.tempName && !path.length) return e.c;
      this.use(cc);
      const name = this.temp(cx, self);
      if (this.dtorOf(cls)) cx.pending.push({ name, cls });
      return `(*(${cc.cname}(&${name}, ${[this.upcastPtr(this.addrOf(e, cx), path, cls), ...this.defaultArgs(cc, 1, cx)].join(', ')}), &${name}))`;
    }
    if (!e.lv && !e.addr && !path.length) return e.c;                // a temporary is moved, not copied
    if (e.temporary && e.tempName && !path.length) {
      // The temporary a constructor just made IS the object it initialises: handed over, so not
      // destroyed as a temporary.
      const i = cx.pending.findIndex((p) => p.name === e.tempName);
      if (i >= 0) cx.pending.splice(i, 1);
      return e.c;
    }
    if (!cc) return path.length ? `(${this.fieldPath(e, path, cx)})` : e.c;
    this.use(cc);
    const name = this.temp(cx, self);
    const src = this.upcastPtr(this.addrOf(e, cx), path, cls);
    const extra = this.defaultArgs(cc, 1, cx);
    return `(${cc.cname}(&${name}, ${[src, ...extra].join(', ')}), ${name})`;
  },
  fieldPath(e, path, cx) { return e.addr ? `(${e.addr})->${path.join('.')}` : `(${this.materialize(e, cx).c}).${path.join('.')}`; },

  /**
   * The implicit conversion of e to `to`, or null. `user` allows one user-defined conversion (a
   * converting constructor or a conversion function); `explicit` allows explicit constructors too.
   */
  convert(e, to, cx, { user = true, explicit = false } = {}) {
    if (to.k === 'ref' && to.rv) return this.rvalueBinding(e, to.to, cx, { user, explicit });
    if (to.k === 'ref') {
      const U = to.to;
      // An xvalue (a call returning T&&, std::forward's) has an address but is no lvalue: a reference to non-const
      // does not bind to it, one to const does at an rvalue's cost -- which(int&&) over which(const int&), and
      // not which(int&) at all (8.5.3/5).
      const xvalue = !e.lv && !!e.addr && !e.temporary && this.std11;
      if (xvalue && !U.c && !this.msvc) return null;
      const direct = e.lv || e.addr || (e.t.k === 'class' && U.c);
      if (direct && (e.t.k === 'class') === (U.k === 'class')) {
        if (U.k === 'class' && e.t.k === 'class') {
          const path = this.derivedPath(e.t.cls, U.cls);
          if (path && !(e.t.c && !U.c)) {
            // A temporary binds to a reference to const only.
            if ((e.lv || e.addr) || U.c) {
              const q = (U.c && !e.t.c ? QUAL : 0) + (e.lv ? 0 : RVAL);
              return { rank: (path.length ? CONV + path.length * HOP : EXACT) + q, refQual: q, gen: () => this.upcastPtr(this.addrOf(e, cx), path, U.cls) };
            }
          }
        } else if ((e.lv || e.addr) && T.same(e.t, U, { top: false }) && !(e.t.c && !U.c) && e.t.k !== 'array') {
          const q = (U.c && !e.t.c ? QUAL : 0) + (xvalue ? RVAL : 0);
          return { rank: EXACT + q, refQual: q, gen: () => this.addrOf(e, cx) };
        } else if ((e.lv || e.addr) && e.t.k === 'array' && U.k === 'array' && T.same(e.t.of, U.of, { top: false })
          // ...and of its bound: a float[3] does not bind to a float (&)[4] (SuperTuxKart's Lisp::get
          // overloads on sgVec3& and sgVec4&). An unknown bound on either side is not compared.
          && (e.t.n == null || U.n == null || e.t.n === U.n)) {
          return { rank: EXACT, gen: () => `(&${e.c})` };
        }
      }
      // A conversion function returning an lvalue reference the reference can bind to (13.3.1.6, 8.5.3/5): STK's
      // `std::map<...>& addr = m_address_history;` through MapUserConfigParam's operator std::map<T, U>&().
      if (user && e.t.k === 'class' && (e.t.cls.complete || e.t.cls.pending)) {
        this.complete(e.t.cls);
        const viable = [];
        for (const f of [...this.allConversions(e.t.cls), ...this.deducedConversions(e.t.cls, to, cx)]) {
          if ((e.t.c && !f.type.thisConst) || (f.explicit && !explicit) || f.conv.k !== 'ref' || f.conv.rv) continue;
          const R = f.conv.to;
          if (R.c && !U.c) continue;
          const path = U.k === 'class' ? (R.k === 'class' ? this.derivedPath(R.cls, U.cls) : null) : (T.same(R, U, { top: false }) ? [] : null);
          if (path) viable.push({ f, path });
        }
        // The nearest base wins; two as near are left to the other conversions (and fail there if nothing else does).
        const best = viable.filter((v) => !viable.some((w) => w.path.length < v.path.length));
        if (best.length === 1) {
          const { f, path } = best[0];
          return { rank: USER, gen: () => { const r = this.callMember(f, e, [], cx); return U.k === 'class' ? this.upcastPtr(this.addrOf(r, cx), path, U.cls) : this.addrOf(r, cx); } };
        }
      }
      // Visual C++ binds a reference to non-const to a temporary too (C4239, src/cxx/index.js):
      // .kkrieger's mainplayer.cpp hands an sU8 * to KDoc::Init(const sU8 *&). Whatever the callee
      // writes through it is lost, as it is there. Ranked after any binding C++ allows.
      if (!U.c && !this.msvc) return null;
      // A reference to const binds to a temporary made from the converted value.
      const v = this.convert(e, T.uncst(U), cx, { user, explicit });
      if (!v) return null;
      const rank = v.rank + (U.c ? RVAL : USER);
      // A pinned class's conversion already leaves an object in a temporary of its own (construct,
      // copyOf): the reference is to that object, not to a byte copy of it.
      const refQual = U.c ? RVAL : undefined;
      if (this.pinnedType(T.uncst(U))) return { rank, refQual, gen: () => `(&${v.gen()})` };
      return { rank, refQual, gen: () => this.boundTemp(v, U, cx) };
    }
    const V = T.uncst(to);
    if (e.braceList) return this.braceConv(e, V, cx);
    if (V.k === 'class') {
      if (!V.cls.complete && !V.cls.pending) return null;
      this.complete(V.cls);
      if (e.t.k === 'class') {
        const path = this.derivedPath(e.t.cls, V.cls);
        if (path) return { rank: path.length ? CONV + path.length * HOP : EXACT, gen: () => this.copyOf(e, V.cls, cx) };
      }
      if (!user) return null;
      return this.userConv(e, V, cx, explicit);
    }
    if (e.t.k === 'class') return user ? this.userConv(e, V, cx, explicit) : null;
    if (V.k === 'array' || V.k === 'func' || V.k === 'void') return null;
    return this.scalarConv(e, V);
  },
  /** A temporary of type U holding a conversion's value, for a reference to bind: its address. */
  boundTemp(v, U, cx) {
    const name = this.temp(cx, T.uncst(U));
    const cls = this.isClassy(U);
    if (cls && this.dtorOf(cls)) cx.pending.push({ name, cls });
    return `(${name} = ${v.gen()}, &${name})`;
  },
  /**
   * Binding a C++11 `U&&` (8.5.3/5): never to an lvalue; to an xvalue or a temporary with an address, that object;
   * else to a temporary made from the converted value. Against a `const U&` binding of the same rvalue it is the
   * better one (13.3.3.2/3): that one carries RVAL in its refQual.
   */
  rvalueBinding(e, U, cx, opts) {
    if (e.lv) return null;
    const V = T.uncst(U);
    if (e.addr && e.t.k === 'class' && V.k === 'class') {
      const path = this.derivedPath(e.t.cls, V.cls);
      if (path && !(e.t.c && !U.c)) return { rank: path.length ? CONV + path.length * HOP : EXACT, refQual: 0, gen: () => this.upcastPtr(this.addrOf(e, cx), path, V.cls) };
    }
    if (e.addr && e.t.k !== 'class' && T.same(e.t, U, { top: false }) && !(e.t.c && !U.c)) return { rank: EXACT, refQual: 0, gen: () => this.addrOf(e, cx) };
    const v = this.convert(e, V, cx, opts);
    if (!v) return null;
    if (this.pinnedType(V)) return { rank: v.rank, refQual: 0, gen: () => `(&${v.gen()})` };
    return { rank: v.rank, refQual: 0, gen: () => this.boundTemp(v, U, cx) };
  },
  /** One user-defined conversion from e to V: a constructor of V, or a conversion function of e's class. */
  userConv(e, V, cx, explicit) {
    const found = [];
    if (V.k === 'class') {
      // A converting constructor template too, through the instance e deduces: reverse_iterator<const
      // char *> from a reverse_iterator<char *> by `template <class _Iter> reverse_iterator(const
      // reverse_iterator<_Iter>&)`.
      const insts = (V.cls.ctorTemplates ?? []).filter((ft) => !ft.ast.specs?.explicit)
        .map((ft) => this.deduce(ft, [], [e], cx.env, cx.node)).filter(Boolean);
      for (const f of [...V.cls.ctors, ...insts]) {
        if (f.explicit && !explicit) continue;
        if (f.type.params.length < 1 || !f.params.slice(1).every((p) => p.def)) continue;
        // Not the copy constructor: that is not a conversion.
        const p0 = f.type.params[0];
        if ((p0.k === 'ref' ? p0.to : p0).k === 'class' && (p0.k === 'ref' ? p0.to : p0).cls === V.cls) continue;
        const a = this.convert(e, p0, cx, { user: false });
        if (a) found.push({ rank: USER + a.rank / 10, f, gen: () => this.construct(V.cls, f, [a.gen(), ...this.defaultArgs(f, 1, cx)], cx) });
      }
    }
    if (e.t.k === 'class' && (e.t.cls.complete || e.t.cls.pending)) {
      this.complete(e.t.cls);
      for (const f of [...this.allConversions(e.t.cls), ...this.deducedConversions(e.t.cls, V, cx)]) {
        if (e.t.c && !f.type.thisConst) continue;
        // `explicit operator bool` converts only where a condition or a cast asks for it (12.3.2/2).
        if (f.explicit && !explicit) continue;
        const res = f.conv.k === 'ref' ? { t: f.conv.to, lv: true } : { t: f.conv, lv: false };
        const call = () => this.callMember(f, e, [], cx);
        // The second standard conversion is ranked on the function's result type.
        const b = V.k === 'class'
          ? (res.t.k === 'class' && this.basePath(res.t.cls, V.cls) ? { rank: EXACT } : null)
          : this.scalarConv({ c: '', t: res.t, lv: res.lv }, V);
        if (!b) continue;
        found.push({
          rank: USER + b.rank / 10 + (f.type.thisConst && !e.t.c ? QUAL : 0), f,
          gen: () => { const r = call(); return V.k === 'class' ? this.copyOf(r, V.cls, cx) : this.scalarConv(r, V).gen(); },
        });
      }
    }
    if (!found.length) return null;
    found.sort((a, b) => a.rank - b.rank);
    if (found.length > 1 && found[0].rank === found[1].rank && found[0].f !== found[1].f) {
      // An AMBIGUOUS conversion still ranks as a user-defined one (13.3.3.1/10): it is an error only
      // if the candidate needing it wins. `registerDefault("cdrom", 0)` takes the int overload,
      // whatever 0 might become as a String.
      const [a, b] = found;
      return { rank: a.rank, f: a.f, gen: () => this.fail(`ambiguous conversion from ${T.show(e.t)} to ${T.show(V)}: ${a.f.display} or ${b.f.display}`, cx.node) };
    }
    return found[0];
  },
  /** The namespace (or file) scope a class was declared in. */
  homeScope(cls) {
    let s = cls.scope.parent;
    while (s.cls && s.parent) s = s.parent;
    return s;
  },
  /**
   * A class's conversion functions and its bases' -- less those a derived class's hides: one converting to the
   * same type, as any member hides a base's of its name (idWinBackground's operator const char * over idWinStr's).
   */
  /**
   * The instances of a class's conversion function templates (and its bases') that convert to V:
   * the template's arguments deduced by matching its result type against V, as P against A in
   * 14.8.2.3 -- `operator auto_ptr<_Tp1>()` to auto_ptr<int> makes _Tp1 int. A template whose
   * result does not deduce to V offers nothing.
   */
  deducedConversions(cls, V, cx) {
    const out = [];
    for (let c of [cls, ...this.allBases(cls)]) {
      for (const ft of c.convTemplates ?? []) {
        const names = ft.params.map((p) => p.name), bind = new Map();
        if (!this.matchType(ft.conv.specs, ft.conv.derivs, V, bind, names) || !names.every((n) => bind.has(n))) continue;
        const f = this.instantiateFunction(ft, names.map((n) => bind.get(n)), cx.node);
        if (T.same(T.uncst(f.conv.k === 'ref' ? f.conv.to : f.conv), V)) out.push(f);
      }
    }
    return out;
  },
  allBases(cls) { return cls.bases.flatMap((b) => [b, ...this.allBases(b)]); },
  allConversions(cls) {
    const own = cls.convs, key = (f) => T.mangle(f.conv) + (f.type.thisConst ? 'K' : '');
    const mine = new Set(own.map(key));
    return [...own, ...cls.bases.flatMap((b) => this.allConversions(b)).filter((f) => !mine.has(key(f)))];
  },
  /** e converted to `to`, or an error naming both types. */
  coerce(e, to, cx, node, what = 'conversion') {
    const v = this.convert(e, to, cx);
    if (!v) this.fail(`no ${what} from ${T.show(e.t)} to ${T.show(to)}`, node ?? cx.node);
    return v.gen();
  },
  /** e as a condition: a scalar, a class having been converted by its conversion function. */
  condition(e, cx, node) {
    if (e.t.k === 'class') {
      // Contextually converted, as `bool t(e);` is (4/4): an explicit conversion function counts.
      const v = this.userConv(e, T.BOOL, cx, true);
      if (!v) this.fail(`${T.show(e.t)} is not a condition`, node);
      return v.gen();
    }
    return this.decay(e).c;
  },

  // ---------------------------------------------------------------- overload resolution
  /**
   * The best of `cands` for these arguments. obj is the object of a member call (null for a free
   * function); a candidate that is a static member ignores it. Returns { f, convs } or null when
   * none is viable; an ambiguity is an error.
   */
  resolve(cands, args, obj, cx, node, what) {
    const viable = [];
    for (const f of cands) {
      const P = f.type.params;
      if (args.length > P.length && !f.type.variadic) continue;
      if (args.length < P.length && !f.params.slice(args.length).every((p) => p.def)) continue;
      const ranks = [], convs = [], refq = [];
      let ok = true;
      if (obj && f.cls && !f.isStatic && !f.isCtor) {
        if (obj.t.c && !f.type.thisConst) continue;
        // The implicit object is converted as an argument is (13.3.1/4): from a derived class, a
        // derived-to-base conversion -- t << "A" on an ostringstream takes the free operator<<(ostream&,
        // const char*), not basic_ostream's member operator<<(const void *).
        // A function a using-declaration brings into a class counts as that class's member here (13.3.1/4).
        const via = obj.t.k === 'class' && f.usingIn ? [...f.usingIn].find((c) => c === obj.t.cls || this.derivedPath(obj.t.cls, c)) : null;
        const home = via ?? f.cls;
        const hops = obj.t.k === 'class' && obj.t.cls !== home ? (this.derivedPath(obj.t.cls, home)?.length ?? 0) : 0;
        ranks.push((hops ? CONV + hops * HOP : EXACT) + (f.type.thisConst && !obj.t.c ? QUAL : 0));
        refq.push(f.type.thisConst && !obj.t.c ? QUAL : 0);
      } else { ranks.push(EXACT); refq.push(null); }
      for (let i = 0; i < args.length; i++) {
        if (i >= P.length) { ranks.push(ELLIPSIS); refq.push(null); convs.push({ gen: () => this.variadicArg(args[i], cx) }); continue; }
        const v = this.convert(args[i], P[i], cx);
        if (!v) { ok = false; break; }
        ranks.push(v.rank); refq.push(v.refQual ?? null); convs.push(v);
      }
      if (ok) viable.push({ f, ranks, convs, refq });
    }
    if (!viable.length) return null;
    /*
     * The const a reference to const adds decides only between two reference bindings (13.3.3.2/3):
     * f(T &) over f(const T &) for a T lvalue -- but against a parameter taken by value it is identity
     * to identity, a tie, and then the plain function beats a template's instance below (Dear ImGui's
     * ImMin(const ImVec2 &, const ImVec2 &) over its template<T> T ImMin(T, T)).
     */
    // refq: what the binding's const added, for a reference binding (the implicit object is one); null otherwise.
    const rankOf = (a, b, i) => a.ranks[i] - (a.refq[i] != null && b.refq[i] == null ? a.refq[i] : 0);
    const better = (a, b) => a.ranks.every((_r, i) => rankOf(a, b, i) <= rankOf(b, a, i)) && a.ranks.some((_r, i) => rankOf(a, b, i) < rankOf(b, a, i));
    const best = viable.filter((a) => viable.every((b) => b === a || better(a, b) || (!better(b, a) && a === viable.find((x) => !viable.some((y) => better(y, x))))));
    let winners = viable.filter((a) => !viable.some((b) => b !== a && better(b, a)));
    // Between a plain function and a template's instance that convert as well, the plain one.
    if (winners.length > 1 && winners.some((w) => !w.f.fromTemplate)) winners = winners.filter((w) => !w.f.fromTemplate);
    // Between instances of two templates, the more specialised template's (partial ordering):
    // touche's saveOrLoadCommonArray(Common::WriteStream &, A &) over its (S &, A &).
    if (winners.length > 1 && winners.every((w) => w.f.ft)) {
      const less = (w) => winners.some((o) => o !== w && this.atLeastAsSpecialised(o.f.ft, w.f.ft, args.length) && !this.atLeastAsSpecialised(w.f.ft, o.f.ft, args.length));
      const kept = winners.filter((w) => !less(w));
      if (kept.length) winners = kept;
    }
    if (winners.length !== 1) {
      // Two declarations of one function (a member seen through two paths) are not an ambiguity.
      const distinct = [...new Set(winners.map((w) => w.f))];
      if (distinct.length !== 1) this.fail(`ambiguous ${what}: ${distinct.map((f) => `${f.display}(${f.type.params.map(T.show).join(', ')})`).join(' or ')}`, node);
    }
    void best;
    return winners[0];
  },
  /**
   * Is function template a at least as specialised as b (14.5.5.2)? a's parameter types, its own
   * template parameters replaced by types made up for the purpose, are taken as arguments: b's
   * parameters must deduce from them and then be exactly those types.
   */
  atLeastAsSpecialised(a, b, n = null) {
    const fdOf = (ft) => ft.ast.decl.derivs[ft.ast.decl.derivs.length - 1];
    /*
     * Only the parameters the call has arguments for are compared (14.8.2.4/3): for one argument, tuple's
     * _Tuple_impl(_UHead&&, _UTail&&...) is ordered against _Tuple_impl(_Tuple_impl<_Idx, _UHead, _UTails...>&&)
     * on its first parameter. A pack within those stays whole.
     */
    const cut = (ps) => (n != null && ps.length > n && !ps.slice(0, n).some((p) => p.decl?.pack) ? ps.slice(0, n) : ps);
    const fa = { params: cut(fdOf(a).params) }, fb = { params: cut(fdOf(b).params) };
    if (fa.params.length !== fb.params.length) return false;
    const envOf = (ft, bind) => ({ scope: ft.member ? ft.member.cls.scope : ft.env.scope, cls: ft.member?.cls ?? ft.env.cls ?? null, bind: new Map([...(ft.env.bind ?? []), ...bind]) });
    // A template parameter pack is made up as an empty one.
    const synth = a.params.map((p, i) => [p.name, p.pack ? { k: 'pack', items: [] } : p.value ? { k: 'tvalue', value: `__synth${i}` } : { k: 'prim', name: `__synth${i}` }]);
    const strip = (t) => (t.k === 'ref' ? t.to : t);
    try {
      const argTs = fa.params.map((p) => strip(this.declType(p.specs, p.decl.derivs, envOf(a, synth), a.ast)));
      const bind = new Map();
      const names = b.params.map((p) => p.name);
      if (!fb.params.every((p, i) => this.deduceOne(p.specs, p.decl.derivs, argTs[i], bind, names))) return false;
      // b's parameters all deduced -- but a pack left with no argument is an empty one, and one with a default
      // (enable_if's unnamed `typename = ...`) is not deduced at all.
      for (const p of b.params) if (!bind.has(p.name) && p.pack) bind.set(p.name, { k: 'pack', items: [] });
      if (!b.params.every((p) => bind.has(p.name) || p.def)) return false;
      return fb.params.every((p, i) => T.same(T.uncst(strip(this.declType(p.specs, p.decl.derivs, envOf(b, bind), b.ast))), T.uncst(argTs[i])));
    } catch { return false; }
  },
  variadicArg(e, cx) {
    if (e.t.k === 'class') return this.materialize(e, cx).c;
    return this.decay(e).c;
  },
  /** The default arguments of f from parameter `from` on, lowered in the scope they were written in. */
  defaultArgs(f, from, cx) {
    const out = [];
    for (let i = from; i < f.type.params.length; i++) {
      const p = f.params[i];
      if (!p?.def) this.fail(`${f.display}: no default for argument ${i + 1}`, cx.node);
      const dcx = { ...cx, env: p.env ?? f.bodyEnv ?? { scope: this.global, cls: f.cls, bind: f.cls?.bind ?? null } };
      out.push(this.coerce(this.expr(p.def, dcx), f.type.params[i], cx, cx.node, 'default argument'));
    }
    return out;
  },
  /** The result of calling f with these C arguments (and this C `this`), as an expression. */
  callResult(f, thisC, cArgs, cx, { direct = true, objC = null } = {}) {
    if (cx.throwProbe && !this.isNoexcept(f)) cx.throwProbe.may = true;
    this.useEvaluated(f, cx);
    if (cx.constOnly) cx.dynamic = true;
    // A pinned class by value goes by its address: the argument is the caller's own object (a
    // temporary it made, or the one copied for the call), destroyed by the caller at the end of
    // the full expression.
    cArgs = cArgs.map((a, i) => (i < f.type.params.length && this.pinnedType(f.type.params[i]) ? `(&${a})` : a));
    // A pinned result is built in a temporary of the caller's, whose address the callee is given.
    let sretTemp = null;
    if (this.sret(f)) {
      const R = T.uncst(f.type.ret);
      sretTemp = this.temp(cx, R);
      if (this.dtorOf(R.cls)) cx.pending.push({ name: sretTemp, cls: R.cls });
      cArgs = [`&${sretTemp}`, ...cArgs];
    }
    const all = thisC ? [thisC, ...cArgs] : cArgs;
    let call;
    if (!direct && f.isVirtual) {
      // Through the object's table. The object pointer is used twice, so it is held in a temporary
      // unless it is a plain name.
      let p = thisC;
      let pre = '';
      if (!/^[A-Za-z_]\w*$/.test(p)) { const name = this.temp(cx, T.ptr({ k: 'class', cls: f.cls })); pre = `${name} = ${p}, `; p = name; }
      const root = this.vtableOwnerPath(f.cls);
      // Reaching the table needs the struct, even where only a pointer to the class was declared.
      this.needStruct(f.cls);
      const fnType = this.fnPtrType(f);
      call = `(${pre}((${fnType})(${p})->${[...root, '__vptr'].join('.')}[${f.vindex}])(${[p, ...cArgs].join(', ')}))`;
    } else call = `${f.cname}(${all.join(', ')})`;
    const r = f.type.ret;
    // A call returning T&& is an xvalue (3.10/1): an object with an address, which is not an lvalue.
    if (r.k === 'ref') return { c: `(*${call})`, t: r.to, lv: !r.rv, addr: call };
    if (sretTemp) { const addr = `(${call}, &${sretTemp})`; return { c: `(*${addr})`, t: r, lv: false, addr, known: true, temporary: true, tempName: sretTemp }; }
    return { c: call, t: r, lv: false };
  },
  vtableOwnerPath(cls) { return this.vptrPath(cls); },
  fnPtrType(f) {
    const ps = [this.ct(T.ptr({ k: 'class', cls: f.cls }))];
    if (this.sret(f)) ps.push(this.ct(T.ptr(T.uncst(f.type.ret))));
    for (const p of f.type.params) ps.push(this.ct(this.cParamType(p)));
    if (f.type.variadic) ps.push('...');
    const ret = this.sret(f) ? T.VOID : f.type.ret.k === 'ref' ? T.ptr(f.type.ret.to) : f.type.ret;
    return this.ct(ret, `(*)(${ps.join(', ')})`);
  },
  /** Call the member f on obj with already-lowered arguments. */
  callMember(f, obj, args, cx, { qualified = false, node = null } = {}) {
    const r = this.resolve([f], args, obj, cx, node, f.display);
    if (!r) this.fail(`${f.display} cannot be called with (${args.map((a) => T.show(a.t)).join(', ')})`, node ?? cx.node);
    return this.finishMemberCall(r, obj, args, cx, qualified);
  },
  finishMemberCall(r, obj, args, cx, qualified) {
    const f = r.f;
    const cArgs = [...r.convs.map((v) => v.gen()), ...this.defaultArgs(f, args.length, cx).slice(0, Math.max(0, f.type.params.length - args.length))];
    if (f.isStatic) return this.callResult(f, null, cArgs, cx);
    const ocls = obj.t.cls;
    const path = this.basePath(ocls, f.cls);
    const thisC = this.upcastPtr(this.addrOf(obj, cx), path, f.cls);
    return this.callResult(f, thisC, cArgs, cx, { direct: !!(qualified || obj.known) });
  },
  /** A cls made by constructor f from C arguments: an rvalue. */
  construct(cls, f, cArgs, cx) {
    const self = { k: 'class', cls };
    const name = this.temp(cx, self);
    if (!f) return `(${name})`;
    if (cx.throwProbe && !this.isNoexcept(f)) cx.throwProbe.may = true;
    this.useEvaluated(f, cx);
    if (cx.constOnly) cx.dynamic = true;
    // A pinned one stays in its temporary, as an lvalue the caller may take the address of, and dies
    // with the full expression.
    if (this.pinned(cls)) {
      if (this.dtorOf(cls)) cx.pending.push({ name, cls });
      return `(*(${f.cname}(${[`&${name}`, ...cArgs].join(', ')}), &${name}))`;
    }
    return `(${f.cname}(${[`&${name}`, ...cArgs].join(', ')}), ${name})`;
  },
  /**
   * The statement that makes an object of cls at the lvalue `dest` from constructor arguments --
   * the one place a pinned object is built where it will live. An argument that is itself a
   * temporary of cls was built in a temporary of this function: that temporary's name is rewritten
   * to dest, so it is built there instead (the elision C++ does), and it no longer dies with the
   * full expression.
   */
  constructAt(dest, cls, args, cx, node) {
    const a = args.length === 1 ? args[0] : null;
    if (a && this.pinned(cls) && a.temporary && a.tempName && a.t.k === 'class' && a.t.cls === cls) {
      const i = cx.pending.findIndex((p) => p.name === a.tempName);
      if (i >= 0) cx.pending.splice(i, 1);
      return `(void)${a.c.replace(new RegExp(`\\b${a.tempName}\\b`, 'g'), dest)};`;
    }
    const pick = this.pickCtor(cls, args, cx, node);
    if (pick.copy) {
      const cc = this.copyCtorOf(cls);
      if (!cc) return `${dest} = ${this.copyOf(pick.copy, cls, cx)};`;
      this.use(cc);
      const path = this.basePath(pick.copy.t.cls, cls);
      return `${cc.cname}(${[`&${dest}`, this.upcastPtr(this.addrOf(pick.copy, cx), path, cls), ...this.defaultArgs(cc, 1, cx)].join(', ')});`;
    }
    if (!pick.f) return '';
    this.use(pick.f);
    if (cx.constOnly) cx.dynamic = true;
    return `${pick.f.cname}(${[`&${dest}`, ...pick.cArgs].join(', ')});`;
  },
  /** The constructor of cls for these arguments and its converted arguments. */
  pickCtor(cls, args, cx, node, listOne = false) {
    this.complete(cls, node);
    /*
     * The one item of a list-initialisation given to a constructor of cls taking a cls (or a reference to one) is not
     * converted by a user-defined conversion (13.3.3.1/4): `std::map<...> m = {{ {k, v}, ... }}` is the
     * initializer_list constructor's list, not a map copied or moved from a map the inner braces would make. (Braces
     * become a cls, which has constructors, only through one of them: always user-defined.)
     */
    const self = (f) => { const p0 = f.type.params[0]; const u = p0 && (p0.k === 'ref' ? p0.to : p0); return u?.k === 'class' && u.cls === cls; };
    const cands = (list) => (listOne && args.length === 1 ? list.filter((f) => !self(f) || (!args[0].braceList && this.convert(args[0], f.type.params[0], cx, { user: false }))) : list);
    // List-initialisation (8.5.4/3): the initializer-list constructors alone take the braces whole.
    if (args.length === 1 && args[0].braceList?.listInit) {
      const b = args[0].braceList;
      const hasDefault = cls.ctors.some((f) => !f.type.params.length);
      const listCtors = b.items.length || !hasDefault ? this.initListCtors(cls) : [];
      const r = listCtors.length ? this.resolve(listCtors, args, null, cx, node, `constructor of ${cls.name}`) : null;
      if (r) return { f: r.f, cArgs: [...r.convs.map((v) => v.gen()), ...this.defaultArgs(r.f, 1, cx)] };
      // Then the constructors, given the items (8.5.4/3); an aggregate takes them member by member.
      if (cls.ctors.length) return this.pickCtor(cls, b.items.map((x) => this.expr(x, cx)), cx, node, b.items.length === 1);
      const V = { k: 'class', cls };
      const v = this.braceConv({ ...args[0], braceList: { ...b, listInit: false } }, V, cx);
      if (!v) this.fail(`${cls.name}: the braces do not initialise it`, node);
      return { copy: { c: v.gen(), t: V, lv: false } };
    }
    // A constructor template competes through the instance its arguments deduce (infogrames' Instruments(T)).
    if (cls.ctorTemplates?.length) {
      const insts = cls.ctorTemplates.map((ft) => this.deduce(ft, [], args, cx.env, node)).filter(Boolean);
      const r = this.resolve(cands([...cls.ctors, ...insts]), args, null, cx, node, `constructor of ${cls.name}`);
      // The implicit copy (and move) constructor is a candidate here too: <tuple>'s empty _Tuple_impl<_Idx>
      // declares only constructor templates, and its derived class moves it.
      if (args.length === 1 && args[0].t.k === 'class' && this.basePath(args[0].t.cls, cls) && !this.userCopyCtor(cls)
        && (!r || r.ranks.some((x) => x >= USER))) return { copy: args[0] };
      if (!r) this.fail(`${cls.name} has no constructor taking (${args.map((a) => T.show(a.t)).join(', ')})`, node);
      return { f: r.f, cArgs: [...r.convs.map((v) => v.gen()), ...this.defaultArgs(r.f, args.length, cx)] };
    }
    if (!cls.ctors.length) {
      if (!args.length) return { f: this.defaultCtor(cls, node), cArgs: [] };
      if (args.length === 1 && args[0].t.k === 'class' && this.basePath(args[0].t.cls, cls)) return { copy: args[0] };
      this.fail(`${cls.name} has no constructor taking (${args.map((a) => T.show(a.t)).join(', ')})`, node);
    }
    // The implicit copy constructor is a candidate when no user one is declared.
    if (args.length === 1 && args[0].t.k === 'class' && this.basePath(args[0].t.cls, cls) && !this.userCopyCtor(cls)) {
      const viaUser = this.resolve(cls.ctors, args, null, cx, node, `constructor of ${cls.name}`);
      if (!viaUser || viaUser.ranks.some((r) => r >= USER)) return { copy: args[0] };
    }
    const r = this.resolve(cands(cls.ctors), args, null, cx, node, `constructor of ${cls.name}`);
    if (!r) this.fail(`${cls.name} has no constructor taking (${args.map((a) => T.show(a.t)).join(', ')})`, node);
    return { f: r.f, cArgs: [...r.convs.map((v) => v.gen()), ...this.defaultArgs(r.f, args.length, cx)] };
  },

  // ---------------------------------------------------------------- operators
  /** The functions `name` names in the namespaces of the arguments' classes (pointed or referred to too), as a callee; or null. */
  adlLookup(name, args) {
    const list = [];
    const templates = [];
    for (const a of args) {
      let t = a.t;
      while (t.k === 'ptr' || t.k === 'ref') t = t.to;
      // An enumeration's namespace is associated too (3.4.2/2): Irrlicht's getVertexPitchFromType(vType), vType an
      // irr::video::E_VERTEX_TYPE. One a class declares has that class's namespace.
      const home = t.k === 'class' ? this.homeScope(t.cls) : t.k === 'enum' && t.en.scope?.parent
        ? (t.en.scope.parent.cls ? this.homeScope(t.en.scope.parent.cls) : t.en.scope.parent) : null;
      if (!home) continue;
      const e = home.find(name);
      if (e?.k !== 'funcs') continue;
      for (const f of e.list) if (!list.includes(f)) list.push(f);
      for (const ft of e.templates ?? []) if (!templates.includes(ft)) templates.push(ft);
    }
    if (!list.length && !templates.length) return null;
    return { funcs: list, ...(templates.length ? { templates, targs: null } : {}), t: T.VOID, c: '', lv: false };
  },
  /** A user-defined operator for these operands, called; null when there is none. */
  overloaded(op, operands, cx, node, extra = []) {
    if (!operands.some((o) => o.t.k === 'class' || o.t.k === 'enum')) return null;
    const name = `operator${op}`;
    const cands = [];
    const first = operands[0];
    if (first.t.k === 'class') {
      this.complete(first.t.cls);
      const m = this.memberEntity(first.t.cls, name);
      if (m?.ent.k === 'funcs') for (const f of m.ent.list) cands.push({ f, member: true });
      // An operator template competes through the instance the operands deduce (14.8.2.1).
      if (m?.ent.k === 'funcs') for (const ft of m.ent.templates ?? []) { const f = this.deduce(ft, [], [...operands.slice(1), ...extra], cx.env, node); if (f) cands.push({ f, member: true }); }
    }
    // Non-members: by ordinary lookup from here, and in the namespace of each class operand (the
    // argument-dependent lookup that finds Common::operator+ from inside Sky) -- templates as well:
    // STLport's operator!= of two reverse_iterator<_Iterator>.
    const seen = new Set(cands.map((c) => c.f));
    const seenT = new Set();
    const add = (e) => {
      if (e?.k !== 'funcs') return;
      for (const f of e.list) if (!seen.has(f)) { seen.add(f); cands.push({ f, member: false }); }
      for (const ft of e.templates ?? []) {
        if (seenT.has(ft)) continue;
        seenT.add(ft);
        const f = this.deduce(ft, [], [...operands, ...extra], cx.env, node);
        if (f && !seen.has(f)) { seen.add(f); cands.push({ f, member: false }); }
      }
    };
    add(outward(cx.env.scope, (s) => (s.cls ? null : s.find(name) ?? null)));
    for (const o of operands) if (o.t.k === 'class') add(this.homeScope(o.t.cls).find(name));
    // An enumeration's namespace too (3.4.2/2): <bits/ios_base.h>'s std::operator| for std::ios::out | std::ios::binary,
    // written outside std.
    for (const o of operands) {
      const sc = o.t.k === 'enum' ? o.t.en.scope?.parent : null;
      if (sc) add((sc.cls ? this.homeScope(sc.cls) : sc).find(name));
    }
    add(this.global.find(name));
    /*
     * With no operand of class type, a non-member is a candidate only if a parameter is the type of an
     * enumeration operand, or a reference to it (13.3.1.2/3): `ImGuiKey_NamedKey_COUNT == IM_COUNTOF(...)`
     * is the built-in ==, not operator==(const ImTextureRef &, const ImTextureRef &) by two conversions.
     */
    if (!operands.some((o) => o.t.k === 'class')) {
      const enums = operands.filter((o) => o.t.k === 'enum').map((o) => o.t.en);
      const takesEnum = (f) => f.type.params.some((p) => { const q = p.k === 'ref' ? p.to : p; return q.k === 'enum' && enums.includes(q.en); });
      for (let i = cands.length - 1; i >= 0; i--) if (!cands[i].member && !takesEnum(cands[i].f)) cands.splice(i, 1);
    }
    if (!cands.length) return null;
    // Members take the first operand as their object; the others take every operand as an argument.
    const viable = [];
    for (const c of cands) {
      const args = c.member ? [...operands.slice(1), ...extra] : [...operands, ...extra];
      const r = this.resolve([c.f], args, c.member ? first : null, cx, node, name);
      if (r) viable.push({ ...r, member: c.member, args, ranks: c.member ? r.ranks : [r.ranks[1] ?? EXACT, ...r.ranks.slice(2)].concat([]) , full: r.ranks });
    }
    if (!viable.length) return null;
    // Compare on the operands in order: a member's object rank stands for its first operand.
    const key = (v) => (v.member ? v.full : v.full.slice(1));
    const refq = (v) => (v.member ? v.refq : v.refq.slice(1));
    // As in resolve (13.3.3.2/3): the const a reference binding adds -- a const member's object among them --
    // decides only against another reference binding. Against a parameter by value it is a tie, and then the
    // plain member beats a template's instance: Quat::operator*(const V3 &) const over Irrlicht's
    // operator*(const S, const vector3d<T> &).
    const rankOf = (a, b, i) => (key(a)[i] ?? 0) - (refq(a)[i] != null && refq(b)[i] == null ? refq(a)[i] : 0);
    const better = (a, b) => key(a).every((_r, i) => rankOf(a, b, i) <= rankOf(b, a, i)) && key(a).some((_r, i) => rankOf(a, b, i) < rankOf(b, a, i));
    let winners = viable.filter((a) => !viable.some((b) => b !== a && better(b, a)));
    // As in resolve: between a plain function and a template's instance as good, the plain one
    // (reverse_iterator's operator=(const _Self&) over its operator=<_Iter> of the same type).
    if (winners.length > 1 && winners.some((w) => !w.f.fromTemplate)) winners = winners.filter((w) => !w.f.fromTemplate);
    // One template reached by two lookups is one candidate; of two templates, the more specialised
    // (14.5.5.2): STLport's operator<<(basic_ostream<char, _Traits>&, char) over its <_CharT, _Traits> one.
    if (winners.length > 1) winners = winners.filter((w, i) => winners.findIndex((o) => o.f.cname === w.f.cname) === i);
    if (winners.length > 1 && winners.every((w) => w.f.ft)) {
      const less = (w) => winners.some((o) => o !== w && this.atLeastAsSpecialised(o.f.ft, w.f.ft, w.args.length) && !this.atLeastAsSpecialised(w.f.ft, o.f.ft, w.args.length));
      const kept = winners.filter((w) => !less(w));
      if (kept.length) winners = kept;
    }
    if (winners.length !== 1 && new Set(winners.map((w) => w.f)).size !== 1) {
      this.fail(`ambiguous ${name}: ${winners.map((w) => `${w.f.display}(${w.f.type.params.map(T.show).join(', ')})`).join(' or ')}`, node);
    }
    const w = winners[0];
    if (w.member) return this.finishMemberCall(w, first, w.args, cx, false);
    return this.callResult(w.f, null, [...w.convs.map((v) => v.gen()), ...this.defaultArgs(w.f, w.args.length, cx)], cx);
  },
  /** A class operand of a built-in operator, converted by its one conversion function to a scalar. */
  builtinOperand(e, cx, node) {
    if (e.t.k !== 'class') return this.decay(e);
    // A conversion to a class is no operand of a built-in operator: it would need a second user conversion, which
    // C++ never chains (idWinStr's operator const idStr & beside its operator const char *, in `text[i]`).
    const fs = this.allConversions(this.complete(e.t.cls)).filter((f) => !(e.t.c && !f.type.thisConst) && (f.conv.k === 'ref' ? f.conv.to : f.conv).k !== 'class');
    const pick = fs.filter((f) => !!f.type.thisConst === !!e.t.c);
    const use = pick.length ? pick : fs;
    const targets = new Set(use.map((f) => T.mangle(T.uncst(f.conv.k === 'ref' ? f.conv.to : f.conv))));
    if (!use.length) this.fail(`no operator for ${T.show(e.t)} here`, node);
    if (targets.size > 1) this.fail(`ambiguous conversion of ${T.show(e.t)} for a built-in operator`, node);
    return this.decay(this.callMember(use[0], e, [], cx));
  },

  // ---------------------------------------------------------------- expressions
  expr(n, cx) {
    const saved = cx.node;
    cx.node = n;
    try { return this.expr1(n, cx); } finally { cx.node = saved; }
  },
  expr1(n, cx) {
    switch (n.k) {
      case 'num': {
        const v = this.parseNumber(n.v);
        return { c: n.v, t: v.type, lv: false, zero: !T.isFloat(v.type) && v.value === 0 };
      }
      // C++11 nullptr: a null pointer constant that converts to no integer -- C's NULL, ((void *)0), is
      // exactly that here (convert), so an overload taking a pointer wins over one taking an int.
      // an operand already lowered, inside a call the front end makes itself (ownArrayNew)
      case 'lowered': return n.e;
      case 'noexceptop': { const v = this.noexceptOf(n.e, cx.env, n) ? 1 : 0; return { c: String(v), t: T.BOOL, lv: false, ctext: String(v) }; }
      case 'stmtexpr': return this.stmtExpr(n, cx);
      case 'trait': { const v = this.trait(n, cx.env) ? 1 : 0; return { c: String(v), t: T.BOOL, lv: false, ctext: String(v) }; }
      case 'sizeofpack': { const v = this.constInt(n, cx.env); return { c: `${v}u`, t: T.UINT, lv: false, ctext: `${v}u` }; }
      case 'nullptr': return { c: '((void *)0)', t: T.NULLPTR, lv: false, zero: true };
      case 'lambda': return this.lambda(n, cx);
      // A braced list has no type of its own: what it initialises gives it one (convert, braceConv).
      case 'braces': return { c: null, t: { k: 'void', initList: true }, lv: false, braceList: n };
      // '\0' is an integral constant of value 0, so a null pointer constant (C++03 4.10): Doom 3's classname != '\0'
      case 'chr': return { c: n.v, t: this.literalElem([n.v]), lv: false, zero: this.charValue(n.v) === 0 };
      // `false` is an integral constant 0, so a null pointer constant in C++98: `if (_fd == false)` (animation_he.cpp).
      case 'bool': return { c: n.v ? '1' : '0', t: T.BOOL, lv: false, zero: !n.v };
      case 'str': return { c: n.parts.join(' '), t: T.array(T.cst(this.literalElem(n.parts)), this.stringLength(n) + 1), lv: true, str: true };
      /*
       * throw: the exception object's type is the operand's, decayed and without its top-level const
       * (15.1/3): a string literal is thrown as const char *. Copied by the runtime, which longjmps
       * to the innermost try (sema-stmt.js); `throw;` rethrows the exception being handled.
       */
      case 'throw': {
        if (!n.e) return { c: '__prism_cxx_rethrow()', t: T.VOID };
        const x = this.expr(n.e, cx);
        let t = x.t.k === 'ref' ? x.t.to : x.t;
        if (t.k === 'array') t = T.ptr(T.elemOf(t));
        else if (t.k === 'func') t = T.ptr(t);
        t = T.uncst(t);
        /*
         * A class object is built where the exception lives, on the heap (constructAt: the copy, or the temporary
         * elided into it -- `throw idException( msg )`), and thrown with the keys a handler can catch it by:
         * its class, then each first base, which sits at its address. Its destructor is never called.
         */
        if (t.k === 'class') {
          const cls = this.complete(t.cls, n);
          const keys = [];
          for (let c = cls; c; c = c.bases.length && !c.virt[0] ? c.bases[0] : null) keys.push(T.mangle({ k: 'class', cls: c }));
          this.needStruct(cls);
          const p = `__prism_exp${++this.anon}`;
          const ctor = this.constructAt(`(*${p})`, cls, [x], cx, n);
          return { c: `({ ${T.cDecl(T.ptr({ k: 'class', cls }), p)} = (${T.cDecl(T.ptr({ k: 'class', cls }))})malloc(sizeof(struct ${cls.cname})); ${ctor} __prism_cxx_throw_obj("${keys.join('|')}", "${cls.name}", ${p}); })`, t: T.VOID };
        }
        const c = `({ ${T.cDecl(t, '__prism_ex')} = ${x.c}; __prism_cxx_throw("${T.mangle(t)}", "${throwName(t)}", &__prism_ex, sizeof __prism_ex); })`;
        return { c, t: T.VOID };
      }
      case 'paren': { const e = this.expr(n.e, cx); return { ...e, c: `(${e.c})` }; }
      case 'this': { const o = this.thisObject(cx, n); return { c: o.addr, t: T.ptr(o.t), lv: false }; }
      case 'id': return this.idExpr(n, cx);
      case 'member': return this.memberExpr(n, cx);
      case 'call': return this.callExpr(n, cx);
      case 'index': {
        const a = this.expr(n.obj, cx), i = this.expr(n.idx, cx);
        const o = this.overloaded('[]', [a, i], cx, n);
        if (o) return o;
        const p = this.builtinOperand(a, cx, n), ix = this.builtinOperand(i, cx, n);
        if (p.t.k !== 'ptr') this.fail(`subscript of ${T.show(a.t)}`, n);
        this.stepped(p.t);
        return { c: `${p.c}[${ix.c}]`, t: p.t.to, lv: true };
      }
      case 'unary': return this.unaryExpr(n, cx);
      case 'pre': case 'post': {
        const e = this.expr(n.e, cx);
        const o = this.overloaded(n.op, [e], cx, n, n.k === 'post' ? [{ c: '0', t: T.INT, lv: false, zero: true }] : []);
        if (o) return o;
        if (!e.lv) this.fail(`${n.op} needs an lvalue`, n);
        this.stepped(e.t);
        if (n.k === 'post') return { c: `(${e.c}${n.op})`, t: T.uncst(e.t), lv: false };
        // In C++ `++x` is x itself, an lvalue; in C it is a value. Where its address is wanted
        // (resource_he.cpp: `cond ? ++str : str` passed on as an lvalue) it is written as x's,
        // after the increment -- x read once, through a pointer, when it is more than a name.
        let addr;
        if (/^\(*[A-Za-z_]\w*\)*((->|\.)[A-Za-z_]\w*\)*)*$/.test(e.c)) addr = `(${n.op}${e.c}, &${e.c})`;
        else if (cx.fn) { const p = this.temp(cx, T.ptr(e.t)); addr = `(${p} = &${e.c}, ${n.op}*${p}, ${p})`; }
        return { c: `(${n.op}${e.c})`, t: e.t, lv: true, ...(addr ? { addr } : {}) };
      }
      /*
       * offsetof: C's own, on the class's C struct and its members' C names, which the C compiler folds to a constant.
       * `ctext` keeps the text for a template argument (sema.js templateArg).
       */
      case 'offsetof': {
        const t = this.stripRef(this.declType(n.type.specs, n.type.derivs, cx.env, n));
        if (t.k !== 'class') this.fail(`offsetof of ${T.show(t)}`, n);
        let cls = this.complete(t.cls, n);
        const path = [];
        for (const name of n.member) {
          const m = this.memberEntity(cls, name);
          if (!m || m.ent.k !== 'var' || !m.ent.field) this.fail(`offsetof: ${cls.name} has no data member ${name}`, n);
          path.push(...m.path, m.ent.cname);
          const mt = this.stripRef(m.ent.type);
          cls = mt.k === 'class' ? this.complete(mt.cls, n) : null;
        }
        this.needStruct(t.cls);
        const c = `__builtin_offsetof(struct ${t.cls.cname}, ${path.join('.')})`;
        return { c, t: T.UINT, lv: false, ctext: c };
      }
      case 'sizeof': {
        if (n.type) return { c: `sizeof(${this.ct(this.stripRef(this.declType(n.type.specs, n.type.derivs, cx.env, n)))})`, t: T.UINT, lv: false };
        // `sizeof(_Rep_base)` in a definition read at file scope, where the parser could not know the name for the
        // class's type it is: it took it for an expression, and here, in the class's scope, it names a type.
        let inner = n.e;
        while (inner.k === 'paren') inner = inner.e;
        if (inner.k === 'id' && this.lookupName(inner.name, cx.env)?.ent?.k === 'type') {
          return { c: `sizeof(${this.ct(this.stripRef(this.namedType(inner.name, cx.env, n)))})`, t: T.UINT, lv: false };
        }
        const sub = { ...cx, fn: cx.fn ? { ...cx.fn, temps: [], ntemp: cx.fn.ntemp } : null, pending: [], sizeofOnly: true };
        const e = this.expr(n.e, sub);
        return { c: `sizeof(${this.ct(e.t)})`, t: T.UINT, lv: false };
      }
      case 'alignof': {
        if (n.type) return { c: `__alignof__(${this.ct(this.stripRef(this.declType(n.type.specs, n.type.derivs, cx.env, n)))})`, t: T.UINT, lv: false };
        const e = this.expr(n.e, { ...cx, fn: cx.fn ? { ...cx.fn, temps: [], ntemp: cx.fn.ntemp } : null, pending: [], sizeofOnly: true });
        return { c: `__alignof__(${this.ct(e.t)})`, t: T.UINT, lv: false };
      }
      case 'typeid': return this.typeidExpr(n, cx);
      case 'cast':
        if (n.named === 'dynamic_cast') return this.dynamicCast(this.declType(n.type.specs, n.type.derivs, cx.env, n), this.expr(n.e, cx), cx, n);
        return this.castExpr(this.declType(n.type.specs, n.type.derivs, cx.env, n), this.expr(n.e, cx), cx, n);
      case 'fcast': return this.functionalCast(n, cx);
      case 'new': return this.newExpr(n, cx);
      case 'delete': return this.deleteExpr(n, cx);
      case 'bin': return this.binaryExpr(n, cx);
      case 'assign': return this.assignExpr(n, cx);
      case 'cond': return this.condExpr(n, cx);
      case 'comma': {
        const a = this.expr(n.a, cx), b = this.expr(n.b, cx);
        const o = this.overloaded(',', [a, b], cx, n);
        if (o) return o;
        return { ...b, c: `(${a.c}, ${b.c})`, addr: b.addr ? `(${a.c}, ${b.addr})` : undefined, zero: false };
      }
      default: this.fail(`expression ${n.k}`, n);
    }
  },
  stripRef(t) { return t.k === 'ref' ? t.to : t; },
  /*
   * `c ? a : b`. A TEMPORARY MADE IN ONE BRANCH EXISTS ONLY IF THAT BRANCH RAN, and is destroyed only
   * then: the condition is kept in a variable and each branch's temporaries are destroyed under it.
   * Destroying them all, as this did, ran a String destructor on garbage whenever ScummEngine's
   * `ConfMan.hasKey("basename") ? ConfMan.get("basename") : ...` took its second branch -- the first
   * branch's String("basename") had never been built.
   */
  condExpr(n, cx) {
    let c = this.condition(this.expr(n.c, cx), cx, n);
    const cv = cx.fn && !cx.sizeofOnly ? this.temp(cx, T.INT) : null;
    if (cv) c = `(${cv} = (${c}) != 0)`;
    const pa = [], pb = [];
    // A branch's temporaries are back in view while that branch is converted: copyOf hands a
    // temporary over to the object it initialises by finding it there.
    const side = (arr, make) => { const k = cx.pending.length; cx.pending.push(...arr.splice(0)); const r = make(); arr.push(...cx.pending.splice(k)); return r; };
    const done = (r) => {
      const keep = (arr, guard) => { for (const p of arr) cx.pending.push(guard ? { ...p, guard: p.guard ? `(${guard} && ${p.guard})` : guard } : p); };
      keep(pa, cv); keep(pb, cv && `!${cv}`);
      return r;
    };
    let a = side(pa, () => this.expr(n.a, cx)), b = side(pb, () => this.expr(n.b, cx));
    if (a.t.k === 'class' || b.t.k === 'class') {
      if (a.t.k === 'class' && b.t.k === 'class' && a.t.cls === b.t.cls) {
        if (a.lv && b.lv) {
          const ac = side(pa, () => this.addrOf(a, cx)), bc = side(pb, () => this.addrOf(b, cx));
          const p = `(${c} ? ${ac} : ${bc})`;
          return done({ c: `(*${p})`, t: a.t, lv: true, addr: p });
        }
        if (this.pinned(a.t.cls)) {
          // Each branch builds the one object in place, so it may be built in turn where it is going.
          const cls = a.t.cls, name = this.temp(cx, T.uncst(a.t));
          const sa = side(pa, () => this.constructAt(name, cls, [a], cx, n).replace(/;$/, '')), sb = side(pb, () => this.constructAt(name, cls, [b], cx, n).replace(/;$/, ''));
          if (this.dtorOf(cls)) cx.pending.push({ name, cls });
          const p = `(${c} ? (${sa || '0'}, &${name}) : (${sb || '0'}, &${name}))`;
          return done({ c: `(*${p})`, t: T.uncst(a.t), lv: false, addr: p, known: true, temporary: true, tempName: name });
        }
        const va = side(pa, () => this.copyOf(a, a.t.cls, cx)), vb = side(pb, () => this.copyOf(b, b.t.cls, cx));
        return done(this.classChoice(c, va, vb, a.t, cx));
      }
      // Classes one of which derives from the other meet only at the base (5.16/3): a Vec3 and a btVector3 give a
      // btVector3 -- Vec3's constructor from btVector3 is no way to the other side -- an lvalue if both are.
      const rel = a.t.k === 'class' && b.t.k === 'class' ? (this.basePath(a.t.cls, b.t.cls) ? 'b' : this.basePath(b.t.cls, a.t.cls) ? 'a' : null) : null;
      if (rel) {
        const [d, base] = rel === 'b' ? [a, b] : [b, a];
        // The base must be as qualified as the derived side: a const Derived and a Base do not meet.
        if (d.t.c && !base.t.c) this.fail(`?: between ${T.show(a.t)} and ${T.show(b.t)}`, n);
        const t = base.t;
        if (a.lv && b.lv) {
          const up = (e) => { const p = this.addrOf(e, cx); return e === d ? this.scalarConv({ c: p, t: T.ptr(d.t), lv: false }, T.ptr(t)).gen() : p; };
          const ac = side(pa, () => up(a)), bc = side(pb, () => up(b));
          const p = `(${c} ? ${ac} : ${bc})`;
          return done({ c: `(*${p})`, t, lv: true, addr: p });
        }
        const V = T.uncst(base.t);
        const va = side(pa, () => this.coerce(a, V, cx, n)), vb = side(pb, () => this.coerce(b, V, cx, n));
        return done(this.choice(c, va, vb, V, cx));
      }
      // One side converts to the other's type.
      const toA = this.convert(b, T.uncst(a.t), cx), toB = this.convert(a, T.uncst(b.t), cx);
      const pinnedTo = toA && !toB && a.t.k === 'class' && this.pinned(a.t.cls) ? a.t : toB && !toA && b.t.k === 'class' && this.pinned(b.t.cls) ? b.t : null;
      if (pinnedTo) {
        // Each branch builds the one object in place, the converted one through its constructor.
        const cls = pinnedTo.cls, name = this.temp(cx, T.uncst(pinnedTo));
        const sa = side(pa, () => this.constructAt(name, cls, [a], cx, n).replace(/;$/, '')), sb = side(pb, () => this.constructAt(name, cls, [b], cx, n).replace(/;$/, ''));
        if (this.dtorOf(cls)) cx.pending.push({ name, cls });
        const p = `(${c} ? (${sa || '0'}, &${name}) : (${sb || '0'}, &${name}))`;
        return done({ c: `(*${p})`, t: T.uncst(pinnedTo), lv: false, addr: p, known: true, temporary: true, tempName: name });
      }
      if (toA && !toB) { const va = side(pa, () => this.coerce(a, T.uncst(a.t), cx, n)), vb = side(pb, () => toA.gen()); return done(this.choice(c, va, vb, T.uncst(a.t), cx)); }
      if (toB && !toA) { const va = side(pa, () => toB.gen()), vb = side(pb, () => this.coerce(b, T.uncst(b.t), cx, n)); return done(this.choice(c, va, vb, T.uncst(b.t), cx)); }
      this.fail(`?: between ${T.show(a.t)} and ${T.show(b.t)}`, n);
    }
    // Two lvalues of one type give an lvalue: `return i ? y : x;` from a function returning float &.
    if ((a.lv || a.addr) && (b.lv || b.addr) && a.t.k !== 'array' && a.t.k !== 'func' && !a.bits && !b.bits && T.same(a.t, b.t)) {
      const ac = side(pa, () => this.addrOf(a, cx)), bc = side(pb, () => this.addrOf(b, cx));
      const p = `(${c} ? ${ac} : ${bc})`;
      return done({ c: `(*${p})`, t: a.t, lv: true, addr: p });
    }
    // Visual C++: with a string literal on either side, the result converts to char * as the literal does.
    const str = this.msvc && (a.str || b.str) ? { str: true } : null;
    a = this.decay(a); b = this.decay(b);
    let t;
    if (a.t.k === 'void' || b.t.k === 'void') t = T.VOID;
    else if (T.isArith(a.t) && T.isArith(b.t)) t = T.same(a.t, b.t, { top: false }) ? T.uncst(a.t) : T.usual(a.t, b.t);
    else if (a.t.k === 'ptr' && b.zero) t = a.t;
    else if (b.t.k === 'ptr' && a.zero) t = b.t;
    else if (a.t.k === 'ptr' && b.t.k === 'ptr') {
      const ab = this.scalarConv(b, a.t), ba = this.scalarConv(a, b.t);
      if (ab) { b = { ...b, c: ab.gen() }; t = a.t; } else if (ba) { a = { ...a, c: ba.gen() }; t = b.t; } else this.fail(`?: between ${T.show(a.t)} and ${T.show(b.t)}`, n);
    } else this.fail(`?: between ${T.show(a.t)} and ${T.show(b.t)}`, n);
    if (a.t.k === 'ptr' && b.zero) b = { ...b, c: `((${this.ct(a.t)})0)` };
    if (b.t.k === 'ptr' && a.zero) a = { ...a, c: `((${this.ct(b.t)})0)` };
    return done({ c: `(${c} ? ${a.c} : ${b.c})`, t, lv: false, ...str });
  },
  /** `c ? a : b` of two C values of type t: through a temporary when t is a class (see classChoice). */
  choice(c, a, b, t, cx) {
    return t.k === 'class' ? this.classChoice(c, a, b, t, cx) : { c: `(${c} ? ${a} : ${b})`, t, lv: false };
  },
  /*
   * A ?: whose value is an OBJECT is, in C, a struct-valued conditional -- and C will not take its
   * address or copy it into a temporary through one, which is everything the lowering does with a
   * class rvalue next (ScummEngine's `_gameName = ConfMan.hasKey(...) ? ConfMan.get(...) : name`).
   * So each branch fills one temporary and the conditional chooses its address: the same object
   * whichever side ran, destroyed with the full expression unless something takes it over.
   */
  classChoice(c, a, b, t, cx) {
    const name = this.temp(cx, T.uncst(t));
    const cls = this.isClassy(t);
    if (cls && this.dtorOf(cls)) cx.pending.push({ name, cls });
    const p = `(${c} ? (${name} = ${a}, &${name}) : (${name} = ${b}, &${name}))`;
    return { c: `(*${p})`, t: T.uncst(t), lv: false, addr: p, temporary: true, tempName: name };
  },
  /** Elements, as the C front end counts them (src/util/charset.js): bytes, or the wide units a prefix asks for. */
  stringLength(n) {
    const width = stringWidth(n.parts);
    return n.parts.reduce((len, p) => len + literalUnits(p, width).length, 0);
  },
  /** The element type of literals with these prefixes: L wchar_t, u char16_t, U char32_t; u8 and none char. */
  literalElem(parts) {
    const prefixes = parts.map(literalPrefix);
    if (prefixes.includes('U')) return T.CHAR32;
    if (prefixes.includes('L')) return T.WCHAR;
    if (prefixes.includes('u')) return T.CHAR16;
    return T.CHAR;
  },

  idExpr(n, cx) {
    // An element of a function parameter pack, in a pattern being expanded: the C parameter that element is (exprArgs).
    const fp = n.name.parts?.length === 1 && !n.name.global ? cx.env.bind?.get(n.name.parts[0].name) : null;
    if (fp?.k === 'fparam') n = { ...n, name: { parts: [{ name: fp.name }], global: false } };
    else if (fp?.k === 'pack') this.fail(`parameter pack '${n.name.parts[0].name}' used without '...'`, n);
    const r = this.lookupName(n.name, cx.env);
    /*
     * __func__ and gcc's __FUNCTION__: the function's name as the source spells it, unqualified, as
     * g++ gives it -- the C backend would give the C name, which is mangled here.
     */
    if (!r && cx.fn?.f && n.name.parts?.length === 1 && /^(__func__|__FUNCTION__)$/.test(n.name.parts[0].name)) {
      const name = cx.fn.f.name ?? cx.fn.f.cname;
      return this.expr({ k: 'str', parts: [JSON.stringify(name)], loc: n.loc }, cx);
    }
    if (!r) this.fail(`'${this.qualText(n.name)}' is not declared`, n);
    const { ent } = r;
    switch (ent.k) {
      case 'enumerator': return { c: ent.ctext ?? String(ent.value), t: ent.type, lv: false, enumerator: ent.ctext === undefined };
      case 'var':
        if (ent.field) {
          // C++11: an unevaluated operand may name a non-static member by its class (5.1.1/13) -- `sizeof(ImGuiIO::MouseDown)`.
          // The object is a null pointer's: nothing reads it.
          if (cx.sizeofOnly && !(cx.fn?.f.cls && !cx.fn.f.isStatic)) {
            const cls = r.cls ?? ent.field;
            this.needStruct(cls);
            const p = `((${this.ct(T.ptr({ k: 'class', cls }))})0)`;
            return this.fieldOf({ c: `(*${p})`, t: { k: 'class', cls }, lv: true, addr: p }, ent, r.path, cx);
          }
          return this.fieldOf(this.thisObject(cx, n, r.cls ?? ent.field), ent, r.path, cx);
        }
        return this.varExpr(ent, cx);
      case 'funcs': {
        const targs = n.name.parts[n.name.parts.length - 1].targs ?? null;
        // A function template's instance named with all its arguments and not called -- `Complete<renderers>` given
        // as a callback (Doom 3's argument completion) -- is that instance's address. Explicit arguments name only
        // templates, so an ordinary function of that name beside it does not compete (&idListSortCompare<type>).
        if (ent.templates?.length === 1 && targs?.length === ent.templates[0].params.length) {
          const ft = ent.templates[0];
          const f = this.instantiateFunction(ft, targs.map((a) => this.templateArg(a, cx.env, n)), n);
          if (!(f.cls && !f.isStatic)) { this.useEvaluated(f, cx); return { c: f.cname, t: f.type, lv: true, funcs: [f], owner: r.owner, qualified: r.qualified }; }
          // A non-static member's instance: one function, which & makes a pointer to member
          // (DOSBox's dbopl.cpp: &Operator::TemplateVolume< Operator::OFF >) and a call reaches through this.
          return { funcs: [f], owner: r.owner, qualified: r.qualified, t: T.VOID, c: '', lv: false };
        }
        if (ent.templates?.length) return { funcs: ent.list, templates: ent.templates, targs, owner: r.owner, qualified: r.qualified, t: T.VOID, c: '', lv: false, env: cx.env, node: n };
        // A function named without being called: its address, when it is not overloaded.
        if (ent.list.length !== 1) return { funcs: ent.list, owner: r.owner, qualified: r.qualified, t: T.VOID, c: '', lv: false };
        const f = ent.list[0];
        if (f.cls && !f.isStatic) return { funcs: ent.list, owner: r.owner, qualified: r.qualified, t: T.VOID, c: '', lv: false };
        this.useEvaluated(f, cx);
        return { c: f.cname, t: f.type, lv: true, funcs: ent.list, owner: r.owner, qualified: r.qualified };
      }
      case 'type': this.fail(`type '${this.qualText(n.name)}' used as a value`, n); break;
      default: this.fail(`'${this.qualText(n.name)}' is not a value`, n);
    }
  },
  qualText(q) { return q.parts.map((p) => p.name).join('::'); },

  /** The object of `obj.name` / `obj->name` as an lvalue of class type. */
  objectOf(n, cx) {
    let o = this.expr(n.obj, cx);
    if (n.arrow) {
      if (o.t.k === 'class') { const ov = this.overloaded('->', [o], cx, n); if (ov) o = ov; }
      o = this.decay(o);
      if (o.t.k !== 'ptr' || o.t.to.k !== 'class') this.fail(`-> on ${T.show(o.t)}`, n);
      return { c: `(*${o.c})`, t: o.t.to, lv: true, addr: o.c };
    }
    if (o.t.k !== 'class') this.fail(`. on ${T.show(o.t)}`, n);
    return o;
  },
  memberExpr(n, cx) {
    // `x.~T()` / `p->~T()` with T a scalar: a pseudo-destructor call, see callExpr.
    if (this.lastName(n.name).startsWith('~')) {
      let o = this.expr(n.obj, cx);
      if (n.arrow) o = this.decay(o);
      const t = n.arrow ? (o.t.k === 'ptr' ? o.t.to : null) : o.t;
      if (t && t.k !== 'class') return { dtorCall: true, obj: { c: n.arrow ? `(*${o.c})` : o.c, t, lv: true }, t: T.VOID, c: '', lv: false };
    }
    const obj = this.objectOf(n, cx);
    this.complete(obj.t.cls, n);
    const name = this.lastName(n.name);
    // `p->A::f` names A's member; the qualifier chooses the class the lookup starts in.
    let start = obj.t.cls, qualified = false;
    if (n.name.parts.length > 1) {
      const qt = this.namedType({ parts: n.name.parts.slice(0, -1), global: n.name.global }, cx.env, n);
      start = qt.cls; qualified = true;
      if (!this.basePath(obj.t.cls, start)) this.fail(`${start.name} is not a base of ${obj.t.cls.name}`, n);
    }
    if (name.startsWith('~')) return { dtorCall: true, obj, t: T.VOID, c: '', lv: false };
    const m = this.memberEntity(start, name);
    if (!m) this.fail(`${obj.t.cls.name} has no member '${name}'`, n);
    const lead = this.basePath(obj.t.cls, start) ?? [];
    if (m.ent.k === 'var') {
      if (m.ent.staticMember) return this.varExpr(m.ent, cx);
      return this.fieldOf(obj, m.ent, [...lead, ...m.path], cx);
    }
    if (m.ent.k === 'funcs') return { funcs: m.ent.list, ...(m.ent.templates?.length ? { templates: m.ent.templates, targs: n.name.parts[n.name.parts.length - 1].targs ?? null } : {}), obj, qualified, t: T.VOID, c: '', lv: false };
    if (m.ent.k === 'enumerator') return { c: m.ent.ctext ?? String(m.ent.value), t: m.ent.type, lv: false };
    this.fail(`member '${name}' of ${obj.t.cls.name} is not a value`, n);
  },

  callExpr(n, cx) {
    const args = this.exprArgs(n.args, cx);
    let callee = n.fn;
    while (callee.k === 'paren') callee = callee.e;
    if (callee.k === 'pm') return this.memberPointerCall(callee, args, cx, n);
    // A member's conversion-function call spelt out: obj.operator T()
    if (n.fn.k === 'member' && n.fn.name.parts[n.fn.name.parts.length - 1].conv) {
      const obj = this.objectOf(n.fn, cx);
      const want = this.declType(n.fn.name.parts[n.fn.name.parts.length - 1].conv.specs, n.fn.name.parts[n.fn.name.parts.length - 1].conv.derivs, cx.env, n);
      const f = this.allConversions(obj.t.cls).find((x) => T.same(x.conv, want) && !(obj.t.c && !x.type.thisConst));
      if (!f) this.fail(`no conversion of ${obj.t.cls.name} to ${T.show(want)}`, n);
      return this.callMember(f, obj, [], cx, { node: n });
    }
    // Visual C++'s intrinsics of the __try they stand in (sema-stmt.js 'seh').
    if (this.msvc && !args.length && n.fn.k === 'id' && n.fn.name.parts.length === 1 && /^(_exception_code|GetExceptionCode|_abnormal_termination|AbnormalTermination|_exception_info|GetExceptionInformation)$/.test(this.lastName(n.fn.name))) {
      return this.sehIntrinsic(this.lastName(n.fn.name), n, cx);
    }
    // A function of the C library no header declared (rand, strstr): called as C calls it.
    if (n.fn.k === 'id' && n.fn.name.parts.length === 1 && !n.fn.name.global && this.builtins?.has(this.lastName(n.fn.name)) && !this.lookupName(n.fn.name, cx.env)) {
      const name = this.lastName(n.fn.name);
      if (cx.constOnly) cx.dynamic = true;
      return { c: `${name}(${args.map((a) => this.variadicArg(a, cx)).join(', ')})`, t: this.cxxTypeOfC(this.builtins.get(name).ret), lv: false };
    }
    // The global allocation functions are declared in every unit without a header, and called by name
    // too: .kkrieger's geneffect.cpp frees raw storage with `::operator delete(EffectData)`. They are
    // the malloc and free that new and delete use here.
    // <new> declares them and the nothrow forms (`::operator new(n, std::nothrow)`, STLport) without
    // defining them, so a global declaration found is still this malloc; a class's own one is not.
    const alloc = n.fn.k === 'id' && n.fn.name.parts.length === 1 && /^operator(new|delete)(\[\])?$/.exec(this.lastName(n.fn.name));
    const allocFound = alloc ? this.lookupName(n.fn.name, cx.env) : null;
    const nothrow = args.length === 2 && T.uncst(args[1].t.k === 'ref' ? args[1].t.to : args[1].t).cls?.name === 'nothrow_t';
    if (alloc && (!allocFound || (!allocFound.owner && (args.length === 1 || nothrow)))) {
      if (args.length !== 1 && !nothrow) this.fail(`${this.lastName(n.fn.name)} with ${args.length} arguments`, n);
      this.needMalloc();
      if (cx.constOnly) cx.dynamic = true;
      if (alloc[1] === 'new') return { c: `malloc(${this.coerce(args[0], T.UINT, cx, n)})`, t: T.ptr(T.VOID), lv: false };
      return { c: `free((void *)(${this.decay(args[0]).c}))`, t: T.VOID, lv: false };
    }
    // Not found by ordinary lookup, an unqualified name is looked for in the namespaces of its
    // arguments' classes (argument-dependent lookup): Scumm's debugger calls
    // `enableSpecialDebugLevel(option)` with a Common::String, and the function is Common's.
    // `Base::operator=(x)` in a member, Base's assignment being the implicit one: this object's Base part assigned
    // (hashtable.h's `__hashtable_base::operator=(__ht)`).
    if (n.fn.k === 'id' && n.fn.name.parts.length > 1 && this.lastName(n.fn.name) === 'operator=' && args.length === 1 && !this.lookupName(n.fn.name, cx.env)) {
      const pre = this.qualified({ parts: n.fn.name.parts.slice(0, -1), global: n.fn.name.global }, cx.env);
      if (pre?.k === 'type' && pre.type.k === 'class') {
        const self = this.thisObject(cx, n);
        const base = this.convert(self, T.ref(self.t.c ? T.cst(pre.type) : pre.type), cx, { user: false });
        if (!base) this.fail(`${T.show(pre.type)} is not a base of ${T.show(self.t)}`, n);
        const part = base.gen();
        const obj = { c: `(*${part})`, t: self.t.c ? T.cst(pre.type) : pre.type, lv: true, addr: part };
        return this.assignValues(obj, args[0], { ...n, op: '=' }, cx);
      }
    }
    const adl = n.fn.k === 'id' && n.fn.name.parts.length === 1 && !n.fn.name.global && !this.lookupName(n.fn.name, cx.env) ? this.adlLookup(this.lastName(n.fn.name), args) : null;
    let fn = adl ?? (n.fn.k === 'id' && !this.lookupName(n.fn.name, cx.env) ? this.fail(`'${this.qualText(n.fn.name)}' is not declared`, n.fn) : this.expr(n.fn, cx));
    /*
     * ...and beside what ordinary lookup found, when that is a set of namespace-scope functions (3.4.2/3):
     * inside ImGui::LogText, `LogTextV(g, fmt, args)` finds ImGui::LogTextV(const char *, va_list),
     * and the static ::LogTextV(ImGuiContext &, ...) it means comes from g's namespace, the global one.
     */
    if (!adl && n.fn.k === 'id' && n.fn.name.parts.length === 1 && !n.fn.name.global && fn.funcs?.length && fn.funcs.every((x) => !x.cls)) {
      const more = this.adlLookup(this.lastName(n.fn.name), args);
      if (more) {
        const funcs = [...fn.funcs, ...more.funcs.filter((x) => !fn.funcs.includes(x))];
        const templates = [...(fn.templates ?? []), ...(more.templates ?? []).filter((x) => !(fn.templates ?? []).includes(x))];
        fn = { ...fn, funcs, ...(templates.length ? { templates, targs: fn.targs ?? null } : {}) };
      }
    }
    if (fn.dtorCall) {
      // A pseudo-destructor, `x.~T()` with T a scalar (Cube's vector<int>::setsize): the object is
      // evaluated and nothing is destroyed.
      if (fn.obj.t.k !== 'class') return { c: `((void)(${fn.obj.c}))`, t: T.VOID, lv: false };
      const d = this.dtorOf(fn.obj.t.cls);
      if (!d) return { c: '((void)0)', t: T.VOID, lv: false };
      return this.callResult(d, this.addrOf(fn.obj, cx), [], cx, { direct: false });
    }
    if (fn.templates) {
      // The plain functions of the name, and an instance of each template whose arguments deduce.
      const insts = fn.templates.map((ft) => this.deduce(ft, fn.targs ?? [], args, cx.env, n)).filter(Boolean);
      const cands = [...(fn.targs ? [] : fn.funcs), ...insts];
      if (!cands.length) this.fail(`no ${fn.templates[0].name} takes (${args.map((a) => T.show(a.t)).join(', ')})`, n);
      fn = { ...fn, funcs: cands };
    }
    if (fn.funcs) {
      const first = fn.funcs[0];
      const isMember = !!first.cls;
      let obj = fn.obj ?? null;
      if (isMember && !obj && fn.funcs.some((f) => !f.isStatic)) {
        // An unqualified (or A::) call of a member from inside a member: on *this.
        if (cx.fn?.f.cls && !cx.fn.f.isStatic) obj = this.thisObject(cx, n, first.cls);
      }
      const r = this.resolve(fn.funcs, args, obj, cx, n, `call of ${first.display}`);
      if (!r) this.fail(`no ${first.display} takes (${args.map((a) => T.show(a.t)).join(', ')})`, n);
      if (isMember) {
        if (!r.f.isStatic && !obj) this.fail(`${r.f.display} needs an object`, n);
        return this.finishMemberCall(r, obj, args, cx, !!fn.qualified);
      }
      return this.callResult(r.f, null, [...r.convs.map((v) => v.gen()), ...this.defaultArgs(r.f, args.length, cx)], cx);
    }
    // An object with operator(), or a pointer to function.
    if (fn.t.k === 'class') {
      const o = this.overloaded('()', [fn], cx, n, args);
      if (o) return o;
    }
    const p = this.decay(fn);
    const ft = p.t.k === 'ptr' && p.t.to.k === 'func' ? p.t.to : null;
    if (!ft) this.fail(`call of ${T.show(fn.t)}`, n);
    if (args.length < ft.params.length || (args.length > ft.params.length && !ft.variadic)) this.fail('wrong number of arguments', n);
    const cArgs = args.map((a, i) => (i < ft.params.length ? this.coerce(a, ft.params[i], cx, n, 'argument conversion') : this.variadicArg(a, cx)));
    if (cx.constOnly) cx.dynamic = true;
    return this.pointerCall(p.c, null, ft, cArgs, cx);
  },
  /**
   * A call through a pointer -- to a function, or to a member function with the object first: the
   * same convention as a direct call (callResult), a pinned result in a temporary of the caller's
   * whose address goes first, pinned arguments by address.
   */
  pointerCall(callee, objC, ft, cArgs, cx) {
    cArgs = cArgs.map((a, i) => (i < ft.params.length && this.pinnedType(ft.params[i]) ? `(&${a})` : a));
    let sretTemp = null;
    if (this.pinnedType(ft.ret)) {
      const R = T.uncst(ft.ret);
      sretTemp = this.temp(cx, R);
      if (this.dtorOf(R.cls)) cx.pending.push({ name: sretTemp, cls: R.cls });
      cArgs = [`&${sretTemp}`, ...cArgs];
    }
    const call = `${callee}(${[...(objC ? [objC] : []), ...cArgs].join(', ')})`;
    if (ft.ret.k === 'ref') return { c: `(*${call})`, t: ft.ret.to, lv: !ft.ret.rv, addr: call };
    if (sretTemp) { const addr = `(${call}, &${sretTemp})`; return { c: `(*${addr})`, t: ft.ret, lv: false, addr, known: true, temporary: true, tempName: sretTemp }; }
    return { c: call, t: ft.ret, lv: false };
  },

  /**
   * `&C::f` as a value: the C function itself, or for a virtual one a thunk that calls through the
   * object's table -- so that the pointer reaches the overrider of whatever object it is used on.
   */
  memberPointerType(f) { return { k: 'memptr', cls: f.cls, to: T.func(f.type.ret, f.type.params, f.type.variadic, !!f.type.thisConst) }; },
  memberPointer(e, node) {
    const fs = e.funcs.filter((f) => !f.isStatic);
    // Overloaded: which one is meant is the target's to say (scalarConv); until then, no value.
    if (fs.length !== 1) return { memberOverload: fs, node, t: { k: 'overload', display: fs[0].display }, c: '', lv: false };
    const f = fs[0];
    const t = this.memberPointerType(f);
    this.use(f);
    if (!f.isVirtual) return { c: `((${this.ct(t)})${f.cname})`, t, lv: false };
    const name = `__vcall_${f.cname}`;
    if (!f.vcallDone) {
      f.vcallDone = true;
      // The function's own C signature, a pinned result's pointer and pinned arguments' addresses
      // passed on as they came, through the object's table.
      const sret = this.sret(f);
      const ps = [...(sret ? [this.ct(T.ptr(T.uncst(f.type.ret)), '__sret')] : []), ...f.type.params.map((p, i) => this.ct(this.cParamType(p), `__a${i}`))];
      const ret = sret ? T.VOID : f.type.ret.k === 'ref' ? T.ptr(f.type.ret.to) : f.type.ret;
      const sig = this.ct(ret, `${name}(${[this.ct(T.ptr({ k: 'class', cls: f.cls }), '__self'), ...ps].join(', ')})`);
      this.needStruct(f.cls);
      const slot = `((${this.fnPtrType(f)})__self->${[...this.vtableOwnerPath(f.cls), '__vptr'].join('.')}[${f.vindex}])`;
      const call = `${slot}(${['__self', ...(sret ? ['__sret'] : []), ...f.type.params.map((_, i) => `__a${i}`)].join(', ')})`;
      this.out.protos.push(`static ${sig};`);
      this.out.bodies.push(`static ${sig} {\n  ${ret.k === 'void' ? '' : 'return '}${call};\n}`);
    }
    return { c: `((${this.ct(t)})${name})`, t, lv: false };
  },
  /** `(obj.*pm)(args)` and `(p->*pm)(args)`: the function, called with the object first. */
  memberPointerCall(pm, args, cx, node) {
    let o = this.expr(pm.obj, cx);
    if (pm.arrow) {
      o = this.decay(o);
      if (o.t.k !== 'ptr' || o.t.to.k !== 'class') this.fail(`->* on ${T.show(o.t)}`, node);
      o = { c: `(*${o.c})`, t: o.t.to, lv: true, addr: o.c };
    }
    const m = this.expr(pm.mp, cx);
    if (m.t.k !== 'memptr') this.fail(`.* with ${T.show(m.t)}`, node);
    if (o.t.k !== 'class') this.fail(`.* on ${T.show(o.t)}`, node);
    const path = this.basePath(this.complete(o.t.cls, node), m.t.cls);
    if (!path) this.fail(`${m.t.cls.name} is not a base of ${o.t.cls.name}`, node);
    const ft = m.t.to;
    if (args.length < ft.params.length || (args.length > ft.params.length && !ft.variadic)) this.fail('wrong number of arguments', node);
    const cArgs = args.map((a, i) => (i < ft.params.length ? this.coerce(a, ft.params[i], cx, node, 'argument conversion') : this.variadicArg(a, cx)));
    if (cx.constOnly) cx.dynamic = true;
    return this.pointerCall(`(${m.c})`, this.upcastPtr(this.addrOf(o, cx), path, m.t.cls), ft, cArgs, cx);
  },
  /** The C compiler's type (src/sema/types.js) as this front end's. */
  cxxTypeOfC(t) {
    if (t.k === 'void') return T.VOID;
    if (t.k === 'ptr') return T.ptr(this.cxxTypeOfC(t.to));
    return T.prim(t.name ?? 'int');
  },
  unaryExpr(n, cx) {
    const e = this.expr(n.e, cx);
    if (n.op === '&') {
      if (e.funcs && e.t.k === 'func') return { c: e.c, t: T.ptr(e.t), lv: false };
      // `&C::f`: a pointer to member function.
      if (e.funcs && e.funcs[0]?.cls && !e.funcs[0].isStatic && !e.obj) return this.memberPointer(e, n);
      const o = this.overloaded('&', [e], cx, n);
      if (o) return o;
      if (e.constAddr) { if (e.constAddr.ent.global) this.useGlobal(e.constAddr.ent); return { c: e.constAddr.c, t: e.constAddr.t, lv: false }; }
      if (!e.lv && !e.addr) this.fail('& of something that is not an lvalue', n);
      return { c: e.addr ?? `(&${e.c})`, t: T.ptr(e.t), lv: false };
    }
    const o = this.overloaded(n.op, [e], cx, n);
    if (o) return o;
    const v = this.builtinOperand(e, cx, n);
    switch (n.op) {
      case '*':
        if (v.t.k !== 'ptr') this.fail(`* of ${T.show(e.t)}`, n);
        if (v.t.to.k === 'func') return { c: v.c, t: v.t.to, lv: true };
        return { c: `(*${v.c})`, t: v.t.to, lv: true, addr: v.c };
      case '!': return { c: `(!${v.c})`, t: T.BOOL, lv: false };
      case '-': case '+': case '~':
        // Unary + takes a pointer too, an array decayed to one (5.3.1/7): STK's `tab =+ "    ";`.
        if (n.op === '+' && (v.t.k === 'ptr' || v.t.k === 'array')) { const d = this.decay(v); return { c: d.c, t: d.t, lv: false }; }
        if (!T.isArith(v.t)) this.fail(`${n.op} of ${T.show(e.t)}`, n);
        // `-0` is still an integral constant zero, so a null pointer constant (kyra's menu tables).
        return { c: `(${n.op}${v.c})`, t: T.promote(v.t), lv: false, zero: n.op !== '~' && !!v.zero };
      default: this.fail(`unary ${n.op}`, n);
    }
  },

  binaryExpr(n, cx) {
    /*
     * && and ||: the right operand's temporaries exist only if it was evaluated, so they are destroyed
     * under the left operand's value, kept in a variable -- the same rule as condExpr's.
     */
    if ((n.op === '&&' || n.op === '||') && cx.fn && !cx.sizeofOnly) {
      const l = this.expr(n.a, cx);
      if (l.t.k !== 'class') {
        const cv = this.temp(cx, T.INT);
        const ca = `(${cv} = (${this.condition(l, cx, n)}) != 0)`;
        const k = cx.pending.length;
        const cb = this.condition(this.expr(n.b, cx), cx, n);
        const guard = n.op === '&&' ? cv : `!${cv}`;
        for (const p of cx.pending.splice(k)) cx.pending.push({ ...p, guard: p.guard ? `(${guard} && ${p.guard})` : guard });
        return { c: `(${ca} ${n.op} ${cb})`, t: T.BOOL, lv: false };
      }
    }
    const a0 = this.expr(n.a, cx), b0 = this.expr(n.b, cx);
    const o = this.overloaded(n.op, [a0, b0], cx, n);
    if (o) return o;
    if (n.op === '&&' || n.op === '||') return { c: `(${this.condition(a0, cx, n)} ${n.op} ${this.condition(b0, cx, n)})`, t: T.BOOL, lv: false };
    const a = this.builtinOperand(a0, cx, n), b = this.builtinOperand(b0, cx, n);
    const c = `(${a.c} ${n.op} ${b.c})`;
    if (CMP.has(n.op)) {
      const ok = (T.isArith(a.t) && T.isArith(b.t)) || (a.t.k === 'ptr' && (b.t.k === 'ptr' || b.zero)) || (b.t.k === 'ptr' && a.zero)
        || (a.t.k === 'memptr' && (b.t.k === 'memptr' || b.zero)) || (b.t.k === 'memptr' && a.zero);
      if (!ok) this.fail(`${n.op} between ${T.show(a0.t)} and ${T.show(b0.t)}`, n);
      return { c, t: T.BOOL, lv: false };
    }
    if (a.t.k === 'ptr' || b.t.k === 'ptr') {
      this.stepped(a.t); this.stepped(b.t);
      if (n.op === '+' && a.t.k === 'ptr' && T.isInteger(b.t)) return { c, t: a.t, lv: false };
      if (n.op === '+' && b.t.k === 'ptr' && T.isInteger(a.t)) return { c, t: b.t, lv: false };
      if (n.op === '-' && a.t.k === 'ptr' && T.isInteger(b.t)) return { c, t: a.t, lv: false };
      if (n.op === '-' && a.t.k === 'ptr' && b.t.k === 'ptr') return { c, t: T.INT, lv: false };
      this.fail(`${n.op} between ${T.show(a0.t)} and ${T.show(b0.t)}`, n);
    }
    if (!T.isArith(a.t) || !T.isArith(b.t)) this.fail(`${n.op} between ${T.show(a0.t)} and ${T.show(b0.t)}`, n);
    if (n.op === '<<' || n.op === '>>') return { c, t: T.promote(a.t), lv: false };
    return { c, t: T.usual(a.t, b.t), lv: false };
  },

  assignExpr(n, cx) {
    return this.assignValues(this.expr(n.a, cx), this.expr(n.b, cx), n, cx);
  },
  assignValues(a, b, n, cx) {
    if (a.t.k === 'class') {
      /*
       * The IMPLICIT copy assignment is a candidate whenever the class declares none of its own, beside
       * whatever other operator= it has (C++98 12.8/10) -- and from an object of the class itself it wins,
       * an exact match against a derived-to-base conversion. Doom 3's idToken declares operator=(const
       * idStr &) and operator=(const char *) only, so `*token = idLexer::token` copies type, line and the
       * rest memberwise; taking the idStr one dropped them, and every unread token lost its type.
       */
      // A user move assignment takes a non-const rvalue only; an lvalue still gets the implicit (or defaulted) copy.
      const sameClass = n.op === '=' && b.t.k === 'class' && b.t.cls === a.t.cls && !this.userAssign(a.t.cls)
        && !(this.userAssign(a.t.cls, true) && !b.lv && !b.t.c);
      const o = sameClass ? null : this.overloaded(n.op, [a, b], cx, n);
      if (o) return o;
      if (n.op !== '=') this.fail(`no operator${n.op} for ${T.show(a.t)}`, n);
      // No user operator=: memberwise, which is a plain struct assignment unless a member has its own.
      const v = this.convert(b, T.uncst(a.t), cx);
      if (!v) this.fail(`cannot assign ${T.show(b.t)} to ${T.show(a.t)}`, n);
      if (this.needsAssign(a.t.cls)) {
        const f = this.implicit(a.t.cls, 'assign');
        const src = this.convert(b, T.ref(T.cst(T.uncst(a.t))), cx);
        return this.callResult(f, this.addrOf(a, cx), [src.gen()], cx);
      }
      return { c: `(${a.c} = ${v.gen()})`, t: a.t, lv: true };
    }
    const o = b.t.k === 'class' || a.t.k === 'enum' ? this.overloaded(n.op, [a, b], cx, n) : null;
    if (o) return o;
    if (!a.lv) this.fail('assignment to something that is not an lvalue', n);
    if (a.t.c) this.fail('assignment to a const object', n);
    if (cx.constOnly) cx.dynamic = true;
    if (n.op === '=') return this.assigned(a, '=', this.coerce(b, T.uncst(a.t), cx, n, 'assignment'), cx);
    const r = this.builtinOperand(b, cx, n);
    if (a.t.k === 'ptr' ? !(T.isInteger(r.t) && (n.op === '+=' || n.op === '-=')) : !(T.isArith(a.t) && T.isArith(r.t))) {
      this.fail(`${n.op} between ${T.show(a.t)} and ${T.show(b.t)}`, n);
    }
    this.stepped(a.t);
    return this.assigned(a, n.op, r.c, cx);
  },
  /*
   * An assignment is an lvalue in C++ and not in C, so its address cannot be `&(a = b)`. Where the
   * left side has no side effects -- a name, a member reached from one, a pointer read through one --
   * the address is the assignment's, then &a: Cube's `return p ? p : (p = new pool());`. Where it has
   * an address of its own (a reference a call returned: `players[cn] = newdynent()`), that address
   * is taken once into a temporary and the assignment goes through it -- and so is that of an element
   * (`a[i] = x`), whose address C takes as `&a[i]`.
   */
  assigned(a, op, v, cx) {
    const simple = /^\(*\*?\(*[A-Za-z_$][\w$]*\)*((\.|->)[A-Za-z_$][\w$]*\)*)*$/.test(a.c);
    // An element or any other C lvalue but a bit-field has the address C gives it, taken once:
    // STK's `si->push_back(m_stick_infos[i] = new StickInfo(i))` binds a reference to the element.
    if (!simple && !a.addr && !a.bits && cx.fn) a = { ...a, addr: `&(${a.c})` };
    if (simple || !a.addr || !cx.fn) {
      const c = `(${a.c} ${op} ${v})`;
      return simple ? { c, t: a.t, lv: true, addr: `(${c}, &${a.c})` } : { c, t: a.t, lv: true };
    }
    const p = this.temp(cx, T.ptr(a.t));
    const c = `(*(${p} = ${a.addr}) ${op} ${v})`;
    return { c, t: a.t, lv: true, addr: `(${c}, ${p})` };
  },

  /** An explicit conversion of e to `to` (a cast in any spelling). */
  castExpr(to, e, cx, node) {
    // reinterpret_cast<T&>(x) and const_cast<T&>(x) name the object x is, at its address, as a T (5.2.10/11,
    // 5.2.11/4): never a converted copy. std::__addressof is `&const_cast<char&>(reinterpret_cast<const volatile char&>(r))`.
    if (to.k === 'ref' && (node?.named === 'reinterpret_cast' || node?.named === 'const_cast') && (e.lv || e.addr)) {
      const p = `((${this.ct(T.ptr(to.to))})${this.addrOf(e, cx)})`;
      return { c: `(*${p})`, t: to.to, lv: !to.rv, addr: p };
    }
    if (to.k === 'ref') {
      // static_cast<T&&>(x), std::move's: an xvalue of x, even of an lvalue (5.2.9/3).
      const v = this.convert(e, to.rv ? T.ref(to.to) : to, cx) ?? (to.rv ? this.convert(e, to, cx) : null);
      if (v) { const p = v.gen(); return { c: `(*${p})`, t: to.to, lv: !to.rv, addr: p }; }
      if (!e.lv && !e.addr) this.fail('a cast to a reference of something that is not an lvalue', node);
      const p = `((${this.ct(T.ptr(to.to))})${this.addrOf(e, cx)})`;
      return { c: `(*${p})`, t: to.to, lv: !to.rv, addr: p };
    }
    const V = T.uncst(to);
    if (V.k === 'void') return { c: `((void)${e.funcs && !e.c ? '0' : e.c})`, t: T.VOID, lv: false };
    /*
     * To a class from a value that is not one, `(std::string)name` or static_cast<T>(x), is T(x)
     * ([expr.cast]/4, [expr.static.cast]/4): ONE temporary, built by the constructor. Through
     * convert() it was built, then copied bit for bit into a second temporary, and both were
     * destroyed -- STLport's string freed its buffer twice and SuperTuxKart's node allocator handed
     * one block to two strings.
     */
    if (V.k === 'class' && e.t.k !== 'class') return this.classTemp(V, [e], cx, node);
    // From the class itself or one derived from it, T(x) is overload resolution too: an xvalue is moved, and a
    // class whose copy is deleted (unique_ptr, in <type_traits>' `noexcept(static_cast<_Tp>(declval<_Arg>()))`) is
    // never copied.
    if (V.k === 'class' && e.t.k === 'class' && !e.lv && e.addr && (e.t.cls === V.cls || this.basePath(e.t.cls, V.cls))) return this.classTemp(V, [e], cx, node);
    const v = this.convert(e, V, cx, { explicit: true });
    // C's NULL is ((void *)0): still a null pointer constant here, though void * converts to nothing in C++.
    if (v) return { c: v.gen(), t: V, lv: false, zero: !!e.zero && V.k === 'ptr' && V.to.k === 'void' };
    if (V.k === 'class') this.fail(`no conversion from ${T.show(e.t)} to ${T.show(V)}`, node);
    const s = this.builtinOperand(e, cx, node);
    // Down a class hierarchy: back from a base to the class that contains it.
    if (V.k === 'ptr' && s.t.k === 'ptr' && V.to.k === 'class' && s.t.to.k === 'class' && V.to.cls.complete) {
      const path = this.basePath(V.to.cls, s.t.to.cls);
      // C++ forbids it (a virtual base is at no fixed place in what derives from it): dynamic_cast is the way.
      if (path && this.isVirtualPath(path)) this.fail(`a cast from ${T.show(s.t)} down through a virtual base to ${T.show(V)}`, node);
      if (path && path.length && !path.every((p) => p === '__b0')) {
        this.needStruct(V.to.cls);
        return { c: `((${this.ct(V)})((char *)${s.c} - (unsigned int)&((${this.ct(V)})0)->${path.join('.')}))`, t: V, lv: false };
      }
    }
    /*
     * A pointer to a derived class's member function as one of its base's -- static_cast's inverse of the
     * implicit conversion (scalarConv): Doom 3's event tables, `( void ( idClass::* )( void ) )&idAI::Event_X`,
     * called later on an idClass * that is an idAI. With the base at the derived class's address the C function
     * takes the same pointer either way; elsewhere the object would have to be moved, which is refused by name.
     * A cast between member pointers of different signatures is reinterpret_cast's, the same C pointer cast.
     */
    if (V.k === 'memptr' && s.t.k === 'memptr') {
      const down = this.derivedPath(s.t.cls, V.cls), up = this.derivedPath(V.cls, s.t.cls);
      const path = down ?? up;
      if (V.cls !== s.t.cls && !path) this.fail(`cast from ${T.show(e.t)} to ${T.show(V)}: unrelated classes`, node);
      if (path && !path.every((p) => p === '__b0')) this.fail(`cast from ${T.show(e.t)} to ${T.show(V)}: the base is not at the derived class's address`, node);
      return { c: `((${this.ct(V)})${s.c})`, t: V, lv: false };
    }
    if (!T.isScalar(V) || !T.isScalar(s.t)) this.fail(`cast from ${T.show(e.t)} to ${T.show(V)}`, node);
    // An address made an integer is no constant C can fold: at file scope it is computed before main, as C++ does
    // (Doom 3's idMatX::tempPtr = (float *)( ( (int) idMatX::temp + 15 ) & ~15 ))
    if (cx.constOnly && T.isInteger(V) && s.t.k === 'ptr') cx.dynamic = true;
    return { c: `((${this.ct(V)})${s.c})`, t: V, lv: false, zero: e.zero && V.k === 'ptr' && V.to.k === 'void' };
  },

  /**
   * `dynamic_cast<D *>(p)`: up a hierarchy it is an ordinary conversion; down or across one, the
   * object's table says what it is -- its offset to the whole object and the whole object's type
   * descriptor, searched for D by name (src/cxx/sema-stmt.js, vtableName and typeinfo).
   */
  dynamicCast(to, e, cx, node) {
    const V = T.uncst(to);
    if (V.k !== 'ptr' || V.to.k !== 'class') this.fail(`dynamic_cast to ${T.show(to)}: only to a pointer to a class`, node);
    const p = this.builtinOperand(e, cx, node);
    if (p.t.k !== 'ptr' || p.t.to.k !== 'class') this.fail(`dynamic_cast of ${T.show(e.t)}`, node);
    const from = this.complete(p.t.to.cls, node), want = this.complete(V.to.cls, node);
    const up = this.derivedPath(from, want);
    if (up) return { c: this.upcastPtr(p.c, up, want), t: V, lv: false };
    if (!from.hasVptr) this.fail(`dynamic_cast from ${from.name}, which has no virtual function`, node);
    this.needStruct(from);
    this.typeinfo(want);
    this.needDyncast();
    const tmp = this.temp(cx, T.ptr({ k: 'class', cls: from }));
    const vptr = `${tmp}->${[...this.vptrPath(from), '__vptr'].join('.')}`;
    return { c: `((${this.ct(V)})__prism_dyncast((void *)(${tmp} = ${p.c}), ${tmp} ? ${vptr} : (void **)0, "${want.cname}"))`, t: V, lv: false };
  },
  /**
   * typeid (5.2.8): the std::type_info of a type -- the operand's static type, without reference
   * and top-level const. One object per type and unit, named by the type's mangled letters, which
   * is also its name(); <typeinfo>'s == compares names, so two units' objects for a type are equal.
   * An lvalue of a polymorphic class is evaluated and asked for its DYNAMIC type: the descriptor its
   * vtable points at names the complete object's class, and a std::type_info for it is made the first
   * time this unit meets that descriptor (they compare by name, so one per unit is enough).
   * The object is filled by its __name alone, the member both PRISM's <typeinfo> and libstdc++'s keep the
   * name in; libstdc++'s has a table pointer too, left null, as nothing here calls type_info's virtuals.
   */
  typeidExpr(n, cx) {
    let t, dyn = null;
    if (n.type) t = this.declType(n.type.specs, n.type.derivs, cx.env, n);
    else {
      const sub = { ...cx, fn: cx.fn ? { ...cx.fn, temps: [], ntemp: cx.fn.ntemp } : null, pending: [], sizeofOnly: true };
      const e = this.expr(n.e, sub);
      t = e.t;
      const s = T.uncst(this.stripRef(t));
      if (s.k === 'class' && this.complete(s.cls, n).hasVptr && e.lv !== false) dyn = s.cls;
    }
    t = T.uncst(this.stripRef(t));
    if (t.k === 'class') this.complete(t.cls, n);
    let ti;
    try { ti = this.namedType({ parts: [{ name: 'std' }, { name: 'type_info' }], global: true }, cx.env); } catch { ti = null; }
    if (ti?.k !== 'class') this.fail('typeid needs <typeinfo>', n);
    const cls = this.complete(ti.cls, n);
    this.needStruct(cls);
    const field = cls.fields.find((f) => f.name === '__name');
    if (!field) this.fail(`typeid: this <typeinfo>'s type_info keeps its name in no member __name`, n);
    const type = T.cst({ k: 'class', cls });
    if (dyn) {
      this.needStruct(dyn);
      this.typeinfo(dyn);
      const helper = this.needTypeidDyn(cls, field);
      const e = this.expr(n.e, cx);
      const tmp = this.temp(cx, T.ptr({ k: 'class', cls: dyn }));
      return { c: `(*${helper}((${tmp} = ${this.addrOf(e, cx)})->${[...this.vptrPath(dyn), '__vptr'].join('.')}))`, t: type, lv: true };
    }
    const key = T.mangle(t), name = `__prism_typeid_${key}`;
    this.typeidDone ??= new Set();
    if (!this.typeidDone.has(key)) {
      this.typeidDone.add(key);
      this.out.protos.push(`static const struct ${cls.cname} ${name} = { .${field.cname} = "${key}" };`);
    }
    return { c: name, t: type, lv: true };
  },
  /** The unit's function from a vtable to the std::type_info of the class it serves: one object per class met, kept for good. */
  needTypeidDyn(cls, field) {
    const name = '__prism_typeid_dyn';
    if (this.typeidDynDone) return name;
    this.typeidDynDone = true;
    this.needMalloc();
    this.out.protos.push(`static const struct ${cls.cname} *${name}(void **vptr);`);
    this.out.bodies.push(
      `static const struct ${cls.cname} *${name}(void **vptr) {\n`
      + `  static struct __prism_tid { const struct __prism_ti *ti; struct ${cls.cname} obj; struct __prism_tid *next; } *known;\n`
      + `  static const struct ${cls.cname} none;\n`
      + '  const struct __prism_ti *ti = (const struct __prism_ti *)vptr[-1];\n'
      + '  struct __prism_tid *p;\n'
      + '  for (p = known; p; p = p->next) if (p->ti == ti) return &p->obj;\n'
      + '  p = (struct __prism_tid *)malloc(sizeof *p);\n'
      + `  p->ti = ti; p->obj = none; p->obj.${field.cname} = ti->tname; p->next = known; known = p;\n`
      + '  return &p->obj;\n}');
    return name;
  },
  needDyncast() {
    if (this.dyncastDone) return;
    this.dyncastDone = true;
    this.out.protos.push('static void *__prism_dyncast(void *p, void **vptr, const char *name);');
    this.out.bodies.push(
      'static int __prism_ti_find(const struct __prism_ti *ti, const char *name, int off) {\n'
      + '  int i, r; const char *a = ti->name, *b = name;\n'
      + '  while (*a && *a == *b) a++, b++;\n'
      + '  if (*a == *b) return off;\n'
      + '  for (i = 0; i < ti->n; i++) { r = __prism_ti_find(ti->b[i].ti, name, off + ti->b[i].off); if (r >= 0) return r; }\n'
      + '  return -1;\n}',
      'static void *__prism_dyncast(void *p, void **vptr, const char *name) {\n'
      + '  char *top; int r;\n'
      + '  if (!p) return (void *)0;\n'
      + '  top = (char *)p + (int)vptr[-2];\n'
      + '  r = __prism_ti_find((const struct __prism_ti *)vptr[-1], name, 0);\n'
      + '  return r < 0 ? (void *)0 : (void *)(top + r);\n}');
  },
  /** `T(args)`: a conversion for a non-class T, a temporary built by a constructor for a class. */
  /**
   * C++11 list-initialisation of a value of type V from `{ ... }` (8.5.4): a class with constructors
   * by the constructor its elements choose -- `AddRectFilled({ x, y }, ...)` makes an ImVec2(x, y) --
   * an aggregate member by member (a C compound literal), a scalar from its one element or zero.
   * Ranked as the user-defined conversion it is (13.3.3.1.5). The elements are lowered once, however
   * many candidates are tried.
   */
  /** std::initializer_list<E>'s element type E when cls is an instance of it, else null. */
  initListElem(cls) {
    return cls?.template?.name === 'initializer_list' && /^std_/.test(cls.cname ?? '') && cls.targs?.length === 1 ? cls.targs[0] : null;
  },
  /** The constructors of cls whose first parameter is an initializer_list, by value or reference, and the rest defaulted (8.5.4/2). */
  initListCtors(cls) {
    return cls.ctors.filter((f) => {
      const p = f.type.params;
      if (!p.length || f.params?.slice(1).some((q) => !q.def)) return false;
      const t = T.uncst(p[0].k === 'ref' ? p[0].to : p[0]);
      return t.k === 'class' && !!this.initListElem(t.cls);
    });
  },
  /**
   * A braced list as a std::initializer_list<E> (8.5.4/5): an array E[n] in a temporary, each element
   * copy-initialised from its item, and the list object made by the class's (private) constructor
   * from the array and n. The array lives to the end of the full expression, as the temporaries do.
   */
  initListConv(b, V, E, cx) {
    const items = b.items.map((x) => this.expr(x, cx));
    const convs = items.map((x) => this.convert(x, E, cx));
    if (convs.some((v) => !v)) return null;
    const rank = convs.reduce((r, v) => Math.max(r, v.rank), EXACT);
    return {
      rank, gen: () => {
        const n = items.length;
        const elemCls = this.isClassy(E);
        const arr = n ? this.temp(cx, T.array(T.uncst(E), n)) : null;
        // A class element is built in place by the constructor its item picks (copy-initialisation), never copied
        // out of a temporary: each one constructed and destroyed once.
        const sets = convs.map((v, i) => {
          const at = `${arr}[${i}]`;
          if (!elemCls) return `${at} = ${v.gen()}`;
          const x = items[i];
          // An item in braces list-initialises its element (8.5.4/5): {2, 2, 2} is a vector<int> of three, not vector(2, 2, 2).
          const args = x.braceList ? [{ ...x, braceList: { ...x.braceList, listInit: true } }] : [x];
          const pick = this.pickCtor(elemCls, args, cx, cx.node ?? b);
          if (this.dtorOf(elemCls)) cx.pending.push({ name: at, cls: elemCls });
          if (pick.copy) return `${at} = ${this.copyOf(pick.copy, elemCls, cx)}`;
          if (!pick.f) return `${at} = ${v.gen()}`;
          this.use(pick.f);
          return `${pick.f.cname}(${[`&${at}`, ...pick.cArgs].join(', ')})`;
        });
        const ptr = { c: arr ?? '0', t: T.ptr(T.cst(T.uncst(E))), lv: false };
        const len = { c: String(n), t: T.UINT, lv: false };
        const list = this.classTemp(V, [ptr, len], cx, cx.node ?? b);
        return sets.length ? `(${sets.join(', ')}, ${list.c})` : list.c;
      },
    };
  },
  braceConv(e, V, cx) {
    const b = e.braceList;
    if (V.k === 'class') {
      if (!V.cls.complete && !V.cls.pending) return null;
      const cls = this.complete(V.cls, b);
      const E = this.initListElem(cls);
      if (E) return this.initListConv(b, V, E, cx);
      // A class with an initializer-list constructor takes a non-empty list whole, through it, first (8.5.4/3).
      const listCtors = b.items.length || !cls.ctors.some((f) => !f.type.params.length) ? this.initListCtors(cls) : [];
      if (listCtors.length) {
        const r = this.resolve(listCtors, [e], null, cx, cx.node ?? b, `constructor of ${cls.name}`);
        if (r) return {
          rank: USER, gen: () => {
            const name = this.temp(cx, V);
            if (this.dtorOf(cls)) cx.pending.push({ name, cls });
            this.use(r.f);
            return `(*(${r.f.cname}(${[`&${name}`, ...r.convs.map((v) => v.gen()), ...this.defaultArgs(r.f, 1, cx)].join(', ')}), &${name}))`;
          },
        };
      }
      if (cls.ctors.length) {
        if (b.items.some((x) => x.k === 'braces')) return null;
        e.items ??= b.items.map((x) => this.expr(x, cx));
        let pick;
        try { pick = this.pickCtor(cls, e.items, cx, cx.node ?? b); } catch { return null; }
        return {
          rank: USER, gen: () => {
            if (pick.copy) return this.copyOf(pick.copy, cls, cx);
            const name = this.temp(cx, V);
            if (this.dtorOf(cls)) cx.pending.push({ name, cls });
            if (!pick.f) return name;
            this.use(pick.f);
            if (cx.constOnly) cx.dynamic = true;
            return `(*(${pick.f.cname}(${[`&${name}`, ...pick.cArgs].join(', ')}), &${name}))`;
          },
        };
      }
      if (cls.bases.length || cls.hasVptr || b.items.length > cls.fields.length) return null;
      // Braces an aggregate cannot take make no conversion, tried before it is chosen: std::map's
      // initializer_list<pair> is not viable from `{ { {1, "A"} } }`, whose one element is no pair (13.3.3.1.5/4).
      try { this.bracesInit(b, V, { ...cx, pending: [], dynFix: null }); } catch { return null; }
      return { rank: USER, gen: () => `((${this.ct(V)})${this.bracesInit(b, V, cx)})` };
    }
    if (V.k === 'array' || V.k === 'func' || V.k === 'void') return null;
    if (!b.items.length) return { rank: EXACT, gen: () => `((${this.ct(V)})0)` };
    if (b.items.length !== 1 || b.items[0].k === 'braces') return null;
    e.items ??= [this.expr(b.items[0], cx)];
    return this.convert(e.items[0], V, cx);
  },
  /**
   * GNU `({ ... })`: C's own statement expression around the lowered statements, its value the last one's -- which
   * is read in the block's scope, so the statements are lowered here rather than by block().
   */
  stmtExpr(n, cx) {
    if (!cx.fn) this.fail('a statement expression outside a function', n);
    const stmts = n.block.stmts, last = stmts.at(-1);
    const scope = new Scope(cx.env.scope);
    const inner = { ...cx, env: { ...cx.env, scope } };
    const cl = { vars: [], kind: 'block' };
    cx.fn.cleanups.push(cl);
    try {
      const lines = stmts.slice(0, last?.k === 'expr' ? -1 : undefined).map((s) => this.stmt(s, inner));
      let t = T.VOID;
      if (last?.k === 'expr') {
        const x = this.expr(last.e, inner);
        if (x.t.k === 'class' || (x.t.k === 'ref' && x.t.to.k === 'class')) this.fail('a statement expression whose value is a class object', n);
        t = this.stripRef(x.t);
        lines.push(`${x.c};`);
      }
      if (cl.vars.length) this.fail('a statement expression declaring an object with a destructor', n);
      return { c: `({ ${lines.filter(Boolean).join(' ')} })`, t: T.uncst(t), lv: false };
    } finally { cx.fn.cleanups.pop(); }
  },
  functionalCast(n, cx) {
    const t = T.uncst(this.declType(n.type.specs, n.type.derivs, cx.env, n));
    if (n.braces) {
      const v = this.convert({ c: null, t: { k: 'void', initList: true }, lv: false, braceList: n.braces }, t, cx, { explicit: true });
      if (!v) this.fail(`${T.show(t)}{...}: the braces do not initialise a ${T.show(t)}`, n);
      return { c: v.gen(), t, lv: false };
    }
    const args = this.exprArgs(n.args, cx);
    if (t.k !== 'class') {
      if (args.length === 0) return { c: `((${this.ct(t)})0)`, t, lv: false, zero: T.isInteger(t) };
      if (args.length !== 1) this.fail(`${T.show(t)}(...) takes one value`, n);
      return this.castExpr(t, args[0], cx, n);
    }
    return this.classTemp(t, args, cx, n);
  },
  /** `T(args)` of a class: a temporary built by the constructor the arguments pick. */
  classTemp(t, args, cx, n) {
    const pick = this.pickCtor(t.cls, args, cx, n);
    if (pick.copy) return { c: this.copyOf(pick.copy, t.cls, cx), t, lv: false };
    const name = this.temp(cx, t);
    const d = this.dtorOf(t.cls);
    if (d) cx.pending.push({ name, cls: t.cls });
    if (!pick.f) return { c: name, t, lv: true, known: true, temporary: true, moved: name };
    this.use(pick.f);
    if (cx.constOnly) cx.dynamic = true;
    // Held in its temporary: usable as an object (`T(x).m()`) and as a value.
    const p = `(${pick.f.cname}(${[`&${name}`, ...pick.cArgs].join(', ')}), &${name})`;
    return { c: `(*${p})`, t, lv: false, addr: p, known: true, temporary: true, tempName: name };
  },

  newExpr(n, cx) {
    let t = T.uncst(this.declType(n.type.specs, n.type.derivs, cx.env, n));
    /*
     * A typedef'd array named alone, `new sgVec3` (PLIB), is new float[3] (5.3.4/5): an array new
     * whose result points to the element, deleted with delete[].
     */
    let fixed = null;
    if (!n.count && t.k === 'array' && t.n != null) { fixed = t.n; t = T.uncst(t.of); }
    const counted = n.count || fixed != null;
    const countOf = () => (fixed != null ? String(fixed) : this.coerce(this.expr(n.count, cx), T.UINT, cx, n));
    const pt = T.ptr(t);
    this.needMalloc();
    if (cx.constOnly) cx.dynamic = true;
    const cls = t.k === 'class' ? this.complete(t.cls, n) : null;
    const inner = t.k === 'array' ? this.isClassy(t) : null;
    /*
     * `new Area[n][MAX_AREAS_NUMBER]` of a class with a constructor: the n arrays are n * MAX objects in
     * a row, made by the same helper as `new Area[n * MAX]` -- the count kept in front -- and handed
     * back as a pointer to the arrays. delete[] goes back through the helper (deleteExpr).
     */
    /*
     * `new (where) T[n]` (Bullet's btAxisSweep3 handles): the n objects are built at that address. The
     * <new> operator new[](size_t, void *) is the Itanium ABI's reserved placement form, so no count is
     * kept in front and delete[] is never applied to the result.
     */
    if (n.place && n.place.length > 1 && counted && !inner) return this.ownArrayNew(n, t, pt, cls, countOf(), cx);
    if (n.place && counted) {
      if (n.place.length !== 1 || t.k === 'array') this.fail('placement new of an array', n);
      const count = countOf();
      const at = this.coerce(this.expr(n.place[0], cx), T.ptr(T.VOID), cx, n);
      if (!cls || !this.defaultCtor(cls, n)) return { c: `((${this.ct(pt)})(${at}))`, t: pt, lv: false };
      return { c: `${this.arrayHelper(cls, 'place')}(${at}, ${count})`, t: pt, lv: false };
    }
    if (inner && counted && (this.defaultCtor(inner, n) || this.dtorOf(inner))) {
      const count = countOf();
      const per = `(sizeof(${this.ct(t)}) / sizeof(${this.ct({ k: 'class', cls: inner })}))`;
      return { c: `((${this.ct(pt)})${this.arrayHelper(inner, 'new')}((${count}) * ${per}))`, t: pt, lv: false };
    }
    // `new double[1] { x }`: each element from its value, the rest zero (value-initialised, 8.5.4/3).
    if (counted && n.args && !n.place) {
      if (cls || t.k === 'array') this.fail(`new ${T.show(t)}[n] { ... } of objects`, n);
      const k = fixed ?? this.constInt(n.count, cx.env);
      if (typeof k !== 'number') this.fail('new T[n] { ... } whose count is not a constant', n);
      const items = n.args[0]?.k === 'braces' ? n.args[0].items : n.args;
      if (items.length > k) this.fail('too many initialisers', n);
      const p = this.temp(cx, pt);
      const sets = Array.from({ length: k }, (_, i) => `${p}[${i}] = ${i < items.length ? this.coerce(this.expr(items[i], cx), t, cx, n) : '0'}`);
      return { c: `(${[`${p} = (${this.ct(pt)})malloc(${k} * sizeof(${this.ct(t)}))`, ...sets, p].join(', ')})`, t: pt, lv: false };
    }
    if (counted) {
      const count = countOf();
      const ctor = cls ? this.defaultCtor(cls, n) : null, dtor = cls ? this.dtorOf(cls) : null;
      if (!ctor && !dtor) return { c: `((${this.ct(pt)})malloc(${count} * sizeof(${this.ct(t)})))`, t: pt, lv: false };
      return { c: `${this.arrayHelper(cls, 'new')}(${count})`, t: pt, lv: false };
    }
    const p = this.temp(cx, pt);
    // Placement new, `new (where) T(...)`: the object is built at that address, nothing allocated
    // (the <new> operator new(size_t, void *) returns its argument).
    /*
     * With more placement arguments it is an operator new the program declares -- Dear ImGui's
     * operator new(size_t, ImNewWrapper, void *), which IM_NEW goes through -- called as written,
     * with the object's size first (5.3.4/12).
     */
    const own = n.place && n.place.length !== 1
      ? this.expr({ k: 'call', fn: { k: 'id', name: { parts: [{ name: 'operatornew' }], global: false }, loc: n.loc }, args: [{ k: 'sizeof', type: n.type, loc: n.loc }, ...n.place], loc: n.loc }, cx)
      : null;
    const alloc = own ? `${p} = (${this.ct(pt)})(${own.c})` : n.place
      ? `${p} = (${this.ct(pt)})(${this.coerce(this.expr(n.place[0], cx), T.ptr(T.VOID), cx, n)})`
      : `${p} = (${this.ct(pt)})malloc(sizeof(${this.ct(t)}))`;
    if (!cls) {
      // `new (p) int(std::forward<_Args>(__args)...)`: the pack's elements, one value at most.
      const sargs = n.args ? this.exprArgs(n.args, cx) : null;
      if (sargs && sargs.length > 1) this.fail(`new ${T.show(t)} takes one value`, n);
      if (sargs && sargs.length === 1) return { c: `(${alloc}, *${p} = ${this.coerce(sargs[0], t, cx, n)}, ${p})`, t: pt, lv: false };
      if (sargs) return { c: `(${alloc}, *${p} = 0, ${p})`, t: pt, lv: false };
      return { c: `(${alloc}, ${p})`, t: pt, lv: false };
    }
    const args = this.exprArgs(n.args ?? [], cx);
    // A pinned object is built in the memory new got for it: `new S(make())` copies nothing.
    if (this.pinned(cls)) return { c: `(${alloc}, ${this.constructAt(`(*${p})`, cls, args, cx, n).replace(/;$/, '') || '0'}, ${p})`, t: pt, lv: false };
    const pick = this.pickCtor(cls, args, cx, n);
    if (pick.copy) return { c: `(${alloc}, *${p} = ${this.copyOf(pick.copy, cls, cx)}, ${p})`, t: pt, lv: false };
    if (!pick.f) return { c: `(${alloc}, ${p})`, t: pt, lv: false };
    this.use(pick.f);
    return { c: `(${alloc}, ${pick.f.cname}(${[p, ...pick.cArgs].join(', ')}), ${p})`, t: pt, lv: false };
  },
  /*
   * `new (file, line) T[n]`: the memory comes from the program's operator new[](size_t, ...), called with
   * the whole size first (5.3.4/12), and delete[] is applied to the result, so the count goes in front as
   * for a plain new[]. Visual C++ falls back on operator new when no operator new[] takes them (<new>'s do not) -- the
   * debug allocator of farbrausch's werkkzeug3 declares only that one; g++ refuses the program.
   */
  ownArrayNew(n, t, pt, cls, count, cx) {
    const named = (name) => ({ parts: [{ name }], global: false });
    let declared = this.lookupName(named('operatornew[]'), cx.env);
    if (declared?.ent.k === 'funcs' && this.msvc) {
      const args = [{ c: '0', t: T.UINT, lv: false }, ...n.place.map((a) => this.expr(a, cx))];
      if (!this.resolve(declared.ent.list, args, null, cx, n, 'array new')) declared = null;
    }
    if (!declared && !this.msvc) this.fail("no operator new[] takes these placement arguments", n);
    const built = cls && (this.defaultCtor(cls, n) || this.dtorOf(cls));
    const k = this.temp(cx, T.UINT);
    const size = { k: 'lowered', e: { c: `(${built ? '8 + ' : ''}${k} * sizeof(${this.ct(t)}))`, t: T.UINT, lv: false }, loc: n.loc };
    const mem = this.expr({ k: 'call', fn: { k: 'id', name: named(declared ? 'operatornew[]' : 'operatornew'), loc: n.loc }, args: [size, ...n.place], loc: n.loc }, cx).c;
    const c = built ? `${this.arrayHelper(cls, 'at')}(${mem}, ${k})` : `(${this.ct(pt)})(${mem})`;
    return { c: `(${k} = ${count}, ${c})`, t: pt, lv: false };
  },
  deleteExpr(n, cx) {
    const e = this.builtinOperand(this.expr(n.e, cx), cx, n);
    if (e.t.k !== 'ptr') this.fail(`delete of ${T.show(e.t)}`, n);
    this.needMalloc();
    const cls = e.t.to.k === 'class' ? this.complete(e.t.to.cls, n) : null;
    const dtor = cls ? this.dtorOf(cls) : null;
    const inner = e.t.to.k === 'array' ? this.isClassy(e.t.to) : null;
    if (n.array && inner && (this.defaultCtor(inner, n) || this.dtorOf(inner))) {
      return { c: `${this.arrayHelper(inner, 'delete')}((${this.ct(T.ptr({ k: 'class', cls: inner }))})${e.c})`, t: T.VOID, lv: false };
    }
    if (n.array) {
      const ctor = cls ? this.defaultCtor(cls, n) : null;
      if (!ctor && !dtor) return { c: `free((void *)${e.c})`, t: T.VOID, lv: false };
      return { c: `${this.arrayHelper(cls, 'delete')}(${e.c})`, t: T.VOID, lv: false };
    }
    if (!dtor) return { c: `free((void *)${e.c})`, t: T.VOID, lv: false };
    return { c: `${this.deleteHelper(cls)}(${e.c})`, t: T.VOID, lv: false };
  },
  needMalloc() {
    if (this.mallocDone) return;
    this.mallocDone = true;
    // <stdlib.h>'s own declarations when the unit included it; the same ones otherwise.
    for (const name of ['malloc', 'free']) {
      const ent = this.global.get(name);
      if (ent?.k === 'funcs') this.use(ent.list[0]);
      else this.out.protos.push(name === 'malloc' ? 'void *malloc(unsigned int);' : 'void free(void *);');
    }
  },
  /** `delete p` for a class with a destructor: null is left alone, the destructor may be virtual. */
  deleteHelper(cls) {
    const name = `__delete_${cls.cname}`;
    if (cls.deleteHelper) return name;
    cls.deleteHelper = true;
    this.needStruct(cls);
    const d = this.dtorOf(cls);
    this.use(d);
    const self = this.ct(T.ptr({ k: 'class', cls }), 'p');
    const call = d.isVirtual ? `((${this.fnPtrType(d)})p->${[...this.vptrPath(d.cls === cls ? cls : cls), '__vptr'].join('.')}[${d.vindex}])(${this.upcastPtr('p', this.basePath(cls, d.cls), d.cls)})` : `${d.cname}(${this.upcastPtr('p', this.basePath(cls, d.cls), d.cls)})`;
    this.out.protos.push(`static void ${name}(${self});`);
    this.out.bodies.push(`static void ${name}(${self}) {\n  if (p) { ${call}; free((void *)p); }\n}`);
    return name;
  },
  /** new T[n] and delete[] for a class that is constructed or destroyed: the count is kept in front. */
  arrayHelper(cls, which) {
    const nw = `__newarr_${cls.cname}`, dl = `__delarr_${cls.cname}`, pl = `__placearr_${cls.cname}`, al = `__newarrat_${cls.cname}`;
    if (!cls.arrayHelpers) {
      cls.arrayHelpers = true;
      const ctor = this.defaultCtor(cls), dtor = this.dtorOf(cls);
      if (ctor) this.use(ctor);
      if (dtor) this.use(dtor);
      const st = this.ct({ k: 'class', cls });
      /*
       * The default constructor's default arguments, evaluated for each element in a function context
       * of the helper's own: std::list's is `const allocator_type& = allocator_type()`, a temporary that
       * needs a place (DOSBox's sdl_mapper.cpp: new CBindList[_keys]) and is destroyed after its call.
       */
      const fn = { f: { name: '<new[]>', type: T.func(T.VOID, []), display: `new ${cls.name}[]` }, temps: [], ntemp: 0, cleanups: [{ vars: [], kind: 'fn' }] };
      const cx = { env: cls.env ?? { scope: this.global, cls: null, bind: null }, fn, pending: [], node: cls.node };
      const made = ctor ? this.full(null, cx, (_m, c) => this.defaultArgs(ctor, 0, c)) : { e: [], after: [] };
      const extra = made.e;
      const after = [].concat(made.after ?? []).filter(Boolean).join(' ');
      const temps = fn.temps.length ? `  ${fn.temps.join(' ')}\n` : '';
      this.out.protos.push(`static ${st} *${nw}(unsigned int n);`, `static void ${dl}(${st} *p);`, `static ${st} *${pl}(void *at, unsigned int n);`, `static ${st} *${al}(void *mem, unsigned int n);`);
      this.out.bodies.push(
        `static ${st} *${nw}(unsigned int n) { return ${al}(malloc(8 + n * sizeof(${st})), n); }`,
        `static ${st} *${al}(void *mem, unsigned int n) {\n  unsigned int *h = (unsigned int *)mem;\n  ${st} *p = (${st} *)(h + 2);\n  unsigned int i;\n${temps}  h[0] = n;\n`
        + `${ctor ? `  for (i = 0; i < n; i++) { ${ctor.cname}(${['&p[i]', ...extra].join(', ')}); ${after} }\n` : ''}  return p;\n}`,
        `static ${st} *${pl}(void *at, unsigned int n) {\n  ${st} *p = (${st} *)at;\n  unsigned int i;\n${temps}`
        + `${ctor ? `  for (i = 0; i < n; i++) { ${ctor.cname}(${['&p[i]', ...extra].join(', ')}); ${after} }\n` : ''}  return p;\n}`,
        `static void ${dl}(${st} *p) {\n  unsigned int *h, i;\n  if (!p) return;\n  h = (unsigned int *)p - 2;\n`
        + `${dtor ? `  for (i = h[0]; i > 0; i--) ${dtor.cname}(&p[i - 1]);\n` : ''}  free((void *)h);\n}`,
      );
    }
    return { new: nw, place: pl, at: al, delete: dl }[which];
  },

};
