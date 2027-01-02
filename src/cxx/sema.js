// sema.js — C++ resolved and lowered to C text (the cfront way).
//
// parse.js gives a tree of unresolved names. This file gives every name a meaning and every
// expression a type, picks the function each call means, and writes C that the existing compiler
// takes as it takes any other unit:
//
//   a class            a struct: its bases first (each a member), a vptr if it has virtual functions
//                      and no base brought one, then its fields
//   a member function  a function taking `this` first
//   a reference        a pointer, dereferenced where it is used
//   a virtual call     a call through the object's table of function pointers
//   a constructor      a function run where the object is defined; its destructor where it dies --
//                      at the end of the block, before every return/break/continue out of it, and for
//                      a temporary at the end of the full expression
//   a class template   one struct and one set of functions per set of arguments, made when used
//   a function template one static function per set of arguments, deduced at the call
//   a namespace        a prefix of the C names declared in it (N_x for a class, _ZN1N1fE... for a
//                      function or a variable); an anonymous one's names are its unit's alone
//   a second polymorphic base  its own table, whose overridden slots are thunks that move `this`
//                      from that base back to the class; every table also carries its offset to the
//                      whole object and a type descriptor, which is what dynamic_cast reads
//   a pointer to member function  a C function pointer taking the object first; for a virtual
//                      function, a thunk that calls through the object's table
//
// Layout is the C compiler's (types.js); names are mangled in the Itanium manner so that a C++
// function never collides with a C one (ET has a Q_fabs on each side).
//
// The file is one class in three parts: declarations here, expressions in sema-expr.js, statements
// and function bodies in sema-stmt.js.

import * as T from './types.js';
import { CxxError } from './parse.js';
import { charConstValue } from '../util/charset.js';
import { SCALARS, layoutStruct, layoutUnion } from '../sema/abi.js';
import { exprMethods } from './sema-expr.js';
import { stmtMethods } from './sema-stmt.js';

/**
 * A scope. `ns` marks a namespace's (its name as a C prefix, and whether it is anonymous);
 * `usings` are the namespaces a using-directive here makes visible.
 */
export class Scope {
  constructor(parent = null, { cls = null, ns = null } = {}) { this.parent = parent; this.map = new Map(); this.cls = cls; this.ns = ns; this.usings = []; this.blockUsings = []; }
  get(name) { return this.map.get(name); }
  set(name, ent) { this.map.set(name, ent); return ent; }
  /** This scope's own entity for name, or one a using-directive here brings in. */
  find(name, seen = new Set()) {
    const e = this.map.get(name);
    if (e) return e;
    seen.add(this);
    for (const u of this.usings) { if (seen.has(u)) continue; const r = u.find(name, seen); if (r) return r; }
    return undefined;
  }
}
/**
 * An unqualified name through the scopes outward from `scope`: `probe(s)` is what scope s holds (null if nothing).
 * A block's using-directive makes its namespace's names visible as if declared in the nearest enclosing namespace
 * (7.3.4/2), so they are looked at there -- after the classes between: STK's `using namespace GUIEngine;` in a
 * member function, then Screen::getWidget<T>, beside the plain GUIEngine::getWidget.
 */
export function outward(scope, probe) {
  const pending = [];
  const late = () => { for (const u of pending.splice(0)) { const r = probe(u); if (r) return r; } return null; };
  for (let s = scope; s; s = s.parent) {
    if ((s.ns || !s.parent) && pending.length) { const r = late(); if (r) return r; }
    const r = probe(s);
    if (r) return r;
    pending.push(...s.blockUsings);
  }
  return late();
}
/** The namespace a scope is in (null at file scope): the C prefix of the names declared there. */
export function nsOf(scope) {
  for (let s = scope; s; s = s.parent) if (s.ns) return s.ns;
  return null;
}

const OP_CODE = { '+': 'pl', '-': 'mi', '*': 'ml', '/': 'dv', '%': 'rm', '^': 'eo', '&': 'an', '|': 'or', '~': 'co',
  '!': 'nt', '=': 'aS', '<': 'lt', '>': 'gt', '+=': 'pL', '-=': 'mI', '*=': 'mL', '/=': 'dV', '%=': 'rM', '^=': 'eO',
  '&=': 'aN', '|=': 'oR', '<<': 'ls', '>>': 'rs', '<<=': 'lS', '>>=': 'rS', '==': 'eq', '!=': 'ne', '<=': 'le',
  '>=': 'ge', '&&': 'aa', '||': 'oo', '++': 'pp', '--': 'mm', ',': 'cm', '->': 'pt', '()': 'cl', '[]': 'ix',
  new: 'nw', delete: 'dl', 'new[]': 'na', 'delete[]': 'da' };

/** Lower a parsed C++ unit to C text. `tag` names the unit, for its static-initialiser function. */
/** An integer type's width in bits on i386 (bool counted as a byte holding 0 or 1). */
function intBits(t) {
  if (t.k === 'enum') return t.en.base ? intBits(t.en.base) : 32;
  switch (t.name) {
    case 'bool': case 'char': case 'signed char': case 'unsigned char': return 8;
    case 'short': case 'unsigned short': return 16;
    case 'long long': case 'unsigned long long': return 64;
    default: return 32;
  }
}
/** v as a value of integer type t: its width, its signedness. */
/**
 * A template value argument that a JavaScript number does not hold exactly: its value a BigInt wrapped to its type t,
 * named by that value (`#` marks a value T.mangle names by a digest), read in C as a literal of t.
 */
function bigValue(v, t) {
  const big = wrapInt(v, t);
  const n = Number(big);
  if (Number.isSafeInteger(n)) return { k: 'tvalue', value: n, vtype: t };
  const lit = big < 0n ? `(-${-big - 1n}LL - 1)` : `${big}ULL`;
  return { k: 'tvalue', value: `#${T.mangle(t)}:${big}`, big, vtype: t, ctext: t.k === 'prim' ? `((${t.name})${lit})` : `(${lit})` };
}
function wrapInt(v, t) {
  if (t.k === 'prim' && t.name === 'bool') return v ? 1n : 0n;
  const bits = intBits(t);
  const unsigned = t.k === 'enum' ? (t.en.base ? T.isUnsigned(t.en.base) : t.en.fitsInt === false) : T.isUnsigned(t);
  return unsigned ? BigInt.asUintN(bits, v) : BigInt.asIntN(bits, v);
}

export function lowerCxx(unit, { tag = 'unit', builtins = null, msvc = false, gcc2 = false, std11 = false } = {}) {
  const sema = new Sema(tag);
  sema.builtins = builtins;
  // What Visual C++ 7.1 accepts that g++ refuses (src/cxx/index.js, MSVC rules).
  sema.msvc = msvc;
  sema.gcc2 = gcc2;
  // The C++11 subset (src/cxx/parse.js): what changes meaning, not only syntax, under it.
  sema.std11 = std11;
  return sema.run(unit);
}

export class Sema {
  constructor(tag) {
    this.tag = tag.replace(/[^A-Za-z0-9_]/g, '_');
    this.global = new Scope();
    this.out = { fwd: [], types: [], protos: [], vars: [], vtables: [], bodies: [] };
    this.structsDone = new Set();
    this.fwdDone = new Set();
    this.queue = [];                      // functions whose bodies are still to be written
    this.templates = new Map();           // name -> { ast, params, env, outOfLine: [] }
    this.instances = new Map();
    this.templateUid = 0;
    this.inits = [];                      // dynamic initialisation of this unit's globals, in order
    this.finis = [];                      // their destruction, to run in reverse at exit
    this.anon = 0;
    this.classes = [];
  }

  fail(msg, node) {
    const loc = node?.loc;
    throw new CxxError(loc ? `${loc.file}:${loc.line}: ${msg}` : msg);
  }

  run(unit) {
    const env = { scope: this.global, cls: null, bind: null };
    for (const it of unit.items) this.item(it, env);
    // Every function with external linkage that this unit defines is written, used here or not.
    for (const f of this.defined ?? []) this.use(f);
    while (this.queue.length) this.writeFunction(this.queue.shift());
    return this.assemble();
  }

  assemble() {
    const o = this.out;
    const init = [];
    if (this.inits.length || this.finis.length) {
      const fini = `__prism_cxx_fini_${this.tag}`;
      if (this.finis.length) {
        init.push(`static void ${fini}(void) {\n${[...this.finis].reverse().join('\n')}\n}`);
        this.needAtexit = true;
      }
      init.push(`void __prism_cxx_init_${this.tag}(void) {\n${(this.initFn?.temps ?? []).map((t) => `  ${t}`).join('\n')}\n${this.inits.join('\n')}\n${this.finis.length ? `  atexit(${fini});\n` : ''}}`);
    }
    return [
      '/* generated by PRISM from C++ */',
      this.needAtexit && !this.global.get('atexit') ? 'int atexit(void (*)(void));' : '',
      ...o.fwd, ...o.types, ...o.protos, ...o.vars, ...o.vtables, ...o.bodies, ...init, '',
    ].filter((s) => s !== '').join('\n');
  }

  // ---------------------------------------------------------------- top-level items
  item(it, env) {
    switch (it.k) {
      case 'class':
        if (it.specArgs) return this.declareSpecialisation(it, env);
        // `struct ScummNESFile::Resource { ... }`: completes the class its owner declared.
        if (it.owner) {
          // `template<...> class basic_ostream<_CharT, _Traits>::sentry { ... }`: kept on the class template, and
          // defined in each instance when that instance's sentry is first needed complete (complete()).
          const last = it.owner.parts[it.owner.parts.length - 1];
          if (it.template?.length && last.targs) {
            const owner = this.qualified({ parts: [...it.owner.parts.slice(0, -1), { name: last.name }], global: it.owner.global }, env, it);
            if (owner?.k === 'template') {
              (owner.tmpl.nestedClassDefs ??= new Map()).set(it.name, { ...it, owner: null, defEnv: env });
              return null;
            }
          }
          const ot = this.namedType(it.owner, env, it);
          if (ot.k !== 'class') this.fail(`a class defined in ${it.owner.parts.map((p) => p.name).join('::')}, which is not a class`, it);
          return this.declareClass(it, this.complete(ot.cls, it).env);
        }
        return it.template ? this.declareTemplate(it, env) : this.declareClass(it, env);
      case 'enum': return this.declareEnum(it, env);
      case 'static_assert': { const c = this.staticAssert(it, env); if (c) this.out.vars.push(c); return null; }
      case 'fwdclass': {
        // `template <typename T> struct Hash;`: a class template whose specialisations come first.
        if (it.template) { if (env.scope.get(it.name)?.k !== 'template') this.declareTemplate(it, env); return null; }
        const held = env.scope.get(it.name)?.k;
        const key = held === 'funcs' || held === 'var' ? `struct ${it.name}` : it.name;
        if (!env.scope.get(key)) env.scope.set(key, { k: 'type', type: { k: 'class', cls: this.newClass(it.name, it.key, it, env) } });
        return null;
      }
      case 'typedef': {
        if (it.template) { this.declareTemplate({ ...it, name: this.lastName(it.decl.name) }, env); return null; }
        const type = this.declType(it.specs, it.decl.derivs, env, it);
        const name = this.lastName(it.decl.name);
        /*
         * An unnamed class or enumeration given a name by its typedef has that name for linkage (C++ 7.1.3/8): what
         * mangles a function taking it, the same in every unit. Its counter name (__anonN, __enumN) is the unit's own,
         * so Doom 3's netadr_t was _Z16Sys_IsLANAddress8__anon11 in one unit and __anon13 in another.
         */
        if (!it.decl.derivs.length && type.k === 'class' && type.cls.name === '<anonymous>' && !type.cls.typedefName) {
          type.cls.typedefName = name; type.cls.name = name; type.cls.cname = this.scopedName(name, env);
        }
        if (!it.decl.derivs.length && type.k === 'enum' && !type.en.name && !type.en.typedefName) {
          type.en.typedefName = name; type.en.name = name; type.en.cname = this.scopedName(name, env);
        }
        env.scope.set(name, { k: 'type', type });
        return null;
      }
      case 'decl': case 'func':
        // A function template: `template<typename T> T MIN(T a, T b)`, not a member of a class template.
        if (it.template?.length && it.decl.name.parts.length === 1) return this.declareFunctionTemplate(it, env);
        if (it.template && !it.template.length && it.decl.name.parts.length === 1) {
          const r = it.k === 'decl' ? this.declaration(it, env) : this.functionDefinition(it, env);
          this.explicitSpecialisation(it, env);
          return r;
        }
        return it.k === 'decl' ? this.declaration(it, env) : this.functionDefinition(it, env);
      case 'namespace': {
        const ns = this.namespace(it.name, env, !!it.inline);
        const inner = { scope: ns.scope, cls: null, bind: env.bind };
        for (const x of it.items) this.item(x, inner);
        return null;
      }
      case 'nsalias': {
        const target = this.qualified(it.target, env, it);
        if (target?.k !== 'namespace') this.fail(`'${this.qualText(it.target)}' is not a namespace`, it);
        env.scope.set(it.name, target);
        return null;
      }
      case 'usingns': case 'usingdecl': return this.using(it, env.scope, env);
      /*
       * An explicit instantiation of a class: every member it can define is made here, functions and
       * static data alike -- the reason for writing one. STLport's dll_main.cpp instantiates
       * __node_alloc<true,0>, whose _M_allocate is defined only where _alloc.c is included; a user's
       * unit calls it and this unit's definition answers.
       */
      case 'instantiate': {
        // A function: the template whose arguments its declared parameter types deduce (14.7.2/6), made here.
        if (!it.qname) {
          const fd = it.decl.derivs[it.decl.derivs.length - 1];
          if (fd?.k !== 'func') this.fail('an explicit instantiation of something other than a class or a function', it);
          const found = this.lookupName(it.decl.name, env);
          const set = found?.ent;
          if (set?.k !== 'funcs' || !set.templates?.length) this.fail(`explicit instantiation of '${this.qualText(it.decl.name)}', which is not a function template`, it);
          const want = this.declType(it.specs, it.decl.derivs, env, it);
          const pseudo = want.params.map((t) => ({ c: '', t: this.stripRef(t), lv: true }));
          const targs = it.decl.name.parts[it.decl.name.parts.length - 1].targs ?? [];
          const insts = set.templates.map((ft) => this.deduce(ft, targs, pseudo, env, it)).filter((f) => f && this.sameSignature(f.type, want));
          if (!insts.length) this.fail(`no template of '${this.qualText(it.decl.name)}' is instantiated by this declaration`, it);
          for (const f of insts) this.use(f);
          return null;
        }
        const t = this.namedType(it.qname, env);
        if (t?.k !== 'class') this.fail(`explicit instantiation of '${this.qualText(it.qname)}', which is not a class`, it);
        const cls = this.complete(t.cls, it);
        for (const f of cls.methods) if (!f.pure && (f.body || this.findTemplateBody(f))) this.use(f);
        this.instantiating = true;
        try { for (const ent of cls.scope.map.values()) if (ent?.staticMember && !ent.definedHere) { ent.declared = false; this.useGlobal(ent); } } finally { this.instantiating = false; }
        return null;
      }
      default: this.fail(`unexpected ${it.k} at file scope`, it);
    }
  }
  lastName(q) { return q.parts[q.parts.length - 1].name; }

  // ---------------------------------------------------------------- namespaces
  /**
   * The namespace `name` declared in env's scope, made the first time it is opened. An anonymous
   * one is its unit's own -- named after the unit, its names internal -- and visible around it.
   */
  namespace(name, env, inline = false) {
    const key = name ?? '<anonymous>';
    const prior = env.scope.get(key);
    if (prior?.k === 'namespace') return prior.ns;
    const outer = nsOf(env.scope);
    const own = name ?? `_GLOBAL__N_${this.tag}`;
    const ns = { name: key, cname: outer ? `${outer.cname}_${own}` : own, internal: !name || !!outer?.internal };
    ns.scope = new Scope(env.scope, { ns });
    env.scope.set(key, { k: 'namespace', ns });
    if (!name || inline) env.scope.usings.push(ns.scope);
    return ns;
  }
  /** `using namespace N;` adds N to the scope's directives; `using N::x;` declares x here as N's x. */
  using(it, scope, env) {
    if (it.k === 'usingns') {
      const target = this.qualified(it.qname, env, it);
      if (target?.k !== 'namespace') this.fail(`'${this.qualText(it.qname)}' is not a namespace`, it);
      (scope.ns || !scope.parent ? scope.usings : scope.blockUsings).push(target.ns.scope);
      return null;
    }
    const r = this.lookupName(it.qname, env) ?? this.fail(`'${this.qualText(it.qname)}' is not declared`, it);
    const name = this.lastName(it.qname), mine = scope.get(name);
    /*
     * Functions join the overload set this scope has under the name (7.3.3/13), in a set of its own: <cmath>'s
     * std::abs(float) and abs(double) stay beside <cstdlib>'s `using ::abs;`, whichever came first -- and an abs
     * std declares later is not added to ::abs.
     */
    if (r.ent.k === 'funcs') {
      const own = mine?.k === 'funcs' ? mine : null;
      const list = [...(own?.list ?? [])], templates = [...(own?.templates ?? [])];
      for (const f of r.ent.list) if (!list.includes(f)) list.push(f);
      for (const ft of r.ent.templates ?? []) if (!templates.includes(ft)) templates.push(ft);
      scope.set(name, { ...(own ?? r.ent), list, ...(templates.length ? { templates } : {}) });
      return null;
    }
    scope.set(name, r.ent);
    return null;
  }
  /**
   * `using Base::name;` in a class (7.3.3): the base's member, by that name, in this class's scope. A base's
   * functions join the overload set this class declares under the name (as a copy: the base's stays its own).
   */
  usingMember(m, cls, cenv) {
    const q = m.qname;
    const name = this.lastName(q);
    const owner = this.namedType({ parts: q.parts.slice(0, -1), global: q.global }, cenv, m);
    if (owner.k !== 'class') this.fail(`using ${this.qualText(q)}: not a member of a class`, m);
    this.complete(owner.cls, m);
    if (name === owner.cls.name || name === owner.cls.template?.name) this.fail(`using ${this.qualText(q)}: inheriting constructors is not supported`, m);
    // `using __base_type::operator __integral_type;` (<atomic>): a base's conversion functions are this class's
    // candidates already (allConversions), and one of its own to the same type would hide the base's either way.
    if (q.parts[q.parts.length - 1].conv) return;
    const ent = this.memberEntity(owner.cls, name)?.ent ?? this.fail(`'${name}' is not a member of ${owner.cls.name}`, m);
    // A data member stays where it is, reached through its base (what `using` changes of it is access alone):
    // copied here it would lose the path to it, `this->__b0._M_impl`.
    if (ent.k === 'var' && ent.field) return;
    const mine = cls.scope.get(name);
    if (ent.k === 'funcs') {
      for (const f of ent.list) (f.usingIn ??= new Set()).add(cls);
      cls.scope.set(name, { ...ent, list: [...(mine?.k === 'funcs' ? mine.list : []), ...ent.list] });
    }
    else cls.scope.set(name, ent);
  }
  /**
   * What a qualified name's qualifier and name denote, without instantiating its last part: an
   * entity ({ k: 'namespace' | 'type' | 'template' | 'funcs' | 'var' ... }) or null. Used where the
   * name may be a namespace, which no type or value lookup returns.
   */
  qualified(q, env, node) {
    let ent = null;
    for (let i = 0; i < q.parts.length; i++) {
      const p = q.parts[i];
      if (i === 0) ent = q.global ? this.global.find(p.name) : this.lookupAny(p.name, env);
      else if (ent.k === 'namespace') ent = ent.ns.scope.find(p.name);
      else if (ent.k === 'type' && ent.type.k === 'enum') ent = ent.type.en.scope?.get(p.name);
      // A class being defined is looked into for what it has declared so far (3.4.3.1): <chrono>'s system_clock
      // names system_clock::duration in its own body.
      else if (ent.k === 'type' && ent.type.k === 'class') { if (!ent.type.cls.defining) this.complete(ent.type.cls, node); ent = this.memberEntity(ent.type.cls, p.name)?.ent; }
      else return null;
      if (!ent) return null;
      if (i + 1 < q.parts.length && ent.k === 'template' && p.targs) {
        ent = { k: 'type', type: this.instantiate(ent.tmpl, this.templateArgList(p.targs, env, node), node) };
      }
    }
    return ent;
  }
  /** An unqualified name's entity, whatever it is, through the scopes outward. */
  lookupAny(name, env) {
    return outward(env.scope, (s) => (s.cls ? this.memberEntity(s.cls, name)?.ent : s.find(name)) ?? null);
  }

  // ---------------------------------------------------------------- types
  /** The type a declaration's specifiers and declarator derivations name. */
  declType(specs, derivs, env, node) {
    let t = this.specType(specs, env, node);
    for (const d of derivs) t = this.derive(t, d, env, node);
    // A constexpr object is const (7.1.5/9); a constexpr function is not made so.
    return specs.constexpr && t.k !== 'func' ? T.cst(t) : t;
  }
  specType(specs, env, node) {
    const s = specs.type;
    let t;
    // Before the standard, a declaration with no type was an int (GCC2_RULES, src/cxx/index.js).
    if (!s && this.gcc2) return T.INT;
    if (!s) this.fail('a declaration with no type', node);
    if (s.k === 'builtin') t = this.builtin(s.words, node);
    else if (s.k === 'named') t = s.defined?.info ? this.typeOfInfo(s.defined.info) : this.namedType(s.qname, env, node, s.elaborated);
    else if (s.k === 'decltype') t = this.decltypeOf(s.e, env, node);
    else if (s.k === 'auto') t = { k: 'auto' };          // a placeholder: a trailing return type or an initialiser replaces it
    else if (s.k === 'underlying') {
      const e = T.uncst(this.declType(s.type.specs, s.type.derivs, env, node));
      if (e.k !== 'enum') this.fail(`__underlying_type of ${T.show(e)}, not an enumeration`, node);
      // Without a fixed base, g++ stores an enumeration in unsigned int unless an enumerator is negative.
      t = e.en.base ?? (e.en.unsigned === false ? T.INT : T.UINT);
    }
    else if (s.k === 'typeof') {
      t = s.type ? this.declType(s.type.specs, s.type.derivs, env, node)
        : this.expr(s.e, { env, fn: null, pending: [], constOnly: true, sizeofOnly: true, node }).t;
      if (t.k === 'ref') t = t.to;
    }
    else this.fail(`type specifier ${s.k}`, node);
    return specs.cv?.const ? T.cst(t) : t;
  }
  /*
   * decltype(e), 7.1.6.2/4: an unparenthesised name or member access is the type it was declared with;
   * any other expression that is an lvalue is a reference to its type, and a prvalue is its type. The
   * operand is never evaluated, as sizeof's is not.
   */
  decltypeOf(e, env, node) {
    const r = this.expr(e, { env, fn: null, pending: [], constOnly: true, sizeofOnly: true, node });
    const named = e.k === 'id' || e.k === 'member';   // `(x)` is a 'paren' node, so an lvalue: a reference
    if (named) return r.declT ?? r.t;
    return r.lv && r.t.k !== 'ref' ? T.ref(r.t) : r.t;
  }
  typeOfInfo(info) { return info.k === 'enuminfo' ? { k: 'enum', en: info } : { k: 'class', cls: info }; }
  builtin(words, node) {
    const n = (w) => words.filter((x) => x === w).length;
    const uns = n('unsigned') > 0, sig = n('signed') + n('__signed') + n('__signed__') > 0;
    if (n('void')) return T.VOID;
    if (n('bool') || n('_Bool')) return T.BOOL;
    if (n('float')) return T.FLOAT;
    if (n('double')) return n('long') ? T.prim('long double') : T.DOUBLE;
    if (n('char')) return T.prim(uns ? 'unsigned char' : sig ? 'signed char' : 'char');
    if (n('wchar_t')) return T.WCHAR;
    if (n('char16_t')) return T.CHAR16;
    if (n('__float128')) return T.prim('__float128');
    if (n('char32_t')) return T.CHAR32;
    if (n('short')) return T.prim(uns ? 'unsigned short' : 'short');
    if (n('long') >= 2) return T.prim(uns ? 'unsigned long long' : 'long long');
    if (n('long') === 1) return T.prim(uns ? 'unsigned long' : 'long');
    if (n('int') || uns || sig) return T.prim(uns ? 'unsigned int' : 'int');
    this.fail(`type '${words.join(' ')}'`, node);
  }
  namedType(qname, env, node, elaborated) {
    let scope = null, found = null, ns = null;
    for (let i = 0; i < qname.parts.length; i++) {
      const p = qname.parts[i];
      const more = i + 1 < qname.parts.length;
      let ent;
      if (i === 0) {
        const b = env.bind?.get(p.name);
        if (b?.k === 'ttemplate') {
          if (!p.targs) this.fail(`template ${p.name} needs arguments`, node);
          found = this.instantiate(b.tmpl, this.templateArgList(p.targs, env, node), node);
        } else if (b && !p.targs) {
          if (b.k === 'tvalue') this.fail(`'${p.name}' is a value, not a type`, node);
          if (b.k === 'pack') this.fail(`parameter pack '${p.name}' used without '...'`, node);
          found = b;
        } else {
          ent = qname.global ? this.global.find(p.name) : this.lookupType(p.name, env, more);
          if (elaborated && !more) ent = this.lookupType(`struct ${p.name}`, env) ?? ent;
          if (!ent) {
            // `struct X *p` names a class not yet declared: an incomplete one, completed if defined.
            if (elaborated && qname.parts.length === 1) return this.forwardClass(p.name, elaborated, env, node);
            this.fail(`'${p.name}' does not name a type`, node);
          }
        }
      } else if (ns) {
        ent = ns.scope.find(p.name);
        if (!ent || (ent.k !== 'type' && ent.k !== 'template' && ent.k !== 'namespace')) this.fail(`'${p.name}' is not a type in ${ns.name}`, node);
      } else {
        ent = scope.get(p.name) ?? (scope.cls ? this.memberEntity(scope.cls, p.name)?.ent : null);
        if (!ent || (ent.k !== 'type' && ent.k !== 'template')) this.fail(`'${p.name}' is not a type in ${qname.parts[i - 1].name}`, node);
      }
      if (ent) {
        if (ent.k === 'namespace') {
          if (!more) this.fail(`namespace '${p.name}' used as a type`, node);
          ns = ent.ns; scope = null;
          continue;
        }
        // A class template's instance named by its injected name and given arguments is the template again: inside
        // a class derived from idList<idStr>, `idList<int> m_ids` is idList<int> (Doom 3's idListGUILocal).
        const tmpl = ent.k === 'template' ? ent.tmpl : p.targs && ent.k === 'type' && ent.type.k === 'class' && ent.type.cls.template ? ent.type.cls.template : null;
        found = tmpl ? this.instantiate(tmpl, this.templateArgList(p.targs ?? this.fail(`template ${p.name} needs arguments`, node), env, node), node) : ent.type;
      }
      ns = null;
      if (more) {
        if (found.k !== 'class') this.fail(`'${p.name}' is not a class`, node);
        // A class may qualify a name with itself while it is still being defined.
        if (!found.cls.defining) this.complete(found.cls, node);
        scope = found.cls.scope;
      }
    }
    return found;
  }
  /**
   * Template arguments as written, where a pack expansion (`_Bn...`, `const Ts&...`, 14.5.3/5) is one argument
   * per element of the packs it names, each read with those packs bound to that element.
   */
  templateArgList(list, env, node) {
    const out = [];
    for (const a of list) {
      if (!a.expand) { out.push(this.templateArg(a, env, node)); continue; }
      const packs = packsIn(a, env);
      if (!packs.length) this.fail('a pack expansion that names no parameter pack', node);
      const n = packs[0][1].items.length;
      if (packs.some(([, p]) => p.items.length !== n)) this.fail('parameter packs of different lengths expanded together', node);
      for (let k = 0; k < n; k++) {
        const bind = new Map(env.bind);
        for (const [name, p] of packs) bind.set(name, p.items[k]);
        out.push(this.templateArg(a, { ...env, bind }, node));
      }
    }
    return out;
  }
  /**
   * A template argument: a type, or (for a parameter that is a value) an integer constant -- or the address of a
   * variable with linkage, for a pointer parameter: `name` (an array, decaying) or `&name`, kept as the variable's
   * entity, which a use of the parameter in the instance then names.
   */
  templateArg(a, env, node) {
    // A class template named alone: the argument of a template template parameter (14.3.3).
    const st = a.specs?.type;
    if (st?.k === 'named' && !a.derivs.length && !st.qname.parts.at(-1).targs) {
      const tmpl = this.templateNamed(st.qname, env);
      if (tmpl) return { k: 'ttemplate', tmpl };
    }
    if (a.expr) {
      // A value parameter bound to a name (definitionSpec's `__synth1`) stands for itself, so the partial
      // specialisation whose member an out-of-line definition defines is matched by its patterns.
      const p0 = a.expr.k === 'id' && a.expr.name.parts.length === 1 && !a.expr.name.global ? env.bind?.get(a.expr.name.parts[0].name) : null;
      if (p0?.k === 'tvalue' && typeof p0.value === 'string' && p0.value.startsWith('__synth')) return p0;
      const v = this.constInt(a.expr, env);
      if (v !== null) return { k: 'tvalue', value: v };
      // A constant past 2^53 (<random>'s mt19937_64, 0xb5026f5aa96619e9ULL): kept exact, as a BigInt with its type.
      let r = null;
      try { r = this.constTyped(a.expr, env); } catch (e) { if (!(e instanceof CxxError)) throw e; }
      if (r && T.isInteger(r.t)) return bigValue(r.v, T.uncst(r.t));
      const e = a.expr.k === 'unary' && a.expr.op === '&' ? a.expr.e : a.expr;
      const ent = e.k === 'id' ? this.lookupName(e.name, env) : null;
      // a constant C folds and this front end does not: offsetof (Doom 3's idQueueTemplate< pathNode_t, offsetof( pathNode_t, next ) >)
      if (a.expr.k === 'offsetof') { const e = this.expr(a.expr, { env, fn: null, pending: [], constOnly: true, node }); return { k: 'tvalue', value: `#${e.ctext}`, ctext: e.ctext }; }
      if (ent?.ent?.k === 'var' && ent.ent.global) return { k: 'tvalue', value: `&${ent.ent.cname ?? e.name.parts.map((x) => x.name).join('::')}`, sym: ent.ent, decays: e === a.expr };
      // A function, for a parameter that points to one (14.3.2/1): `Wrapper<...>::f<&hello>`. Of several overloads,
      // the one whose type the parameter's is -- when the caller says it (a.want); otherwise none is guessed.
      // `&C::f`, for a parameter that points to a member function (AngelScript's `template <void (T::*fp)(void)>`):
      // of several overloads, the one whose type the parameter's is.
      if (ent?.ent?.k === 'funcs' && ent.owner && a.expr.k === 'unary' && a.expr.op === '&' && e.name.parts.length > 1) {
        const fs = ent.ent.list.filter((f) => !f.isStatic);
        const want = a.want ? T.uncst(a.want) : null;
        const f = fs.length === 1 ? fs[0] : want?.k === 'memptr' ? fs.find((x) => T.same(this.memberPointerType(x), want)) : null;
        if (f) return { k: 'tvalue', value: `&${f.cname}`, mfunc: f };
      }
      if (ent?.ent?.k === 'funcs' && !ent.owner) {
        const want = a.want ? T.uncst(a.want) : null;
        const f = ent.ent.list.length === 1 ? ent.ent.list[0] : want?.k === 'ptr' ? ent.ent.list.find((x) => this.sameSignature(x.type, want.to)) : null;
        if (f) { this.use(f); return { k: 'tvalue', value: `&${f.cname}`, func: f }; }
      }
      this.fail('a template argument that is not a constant', node);
    }
    return this.declType(a.specs, a.derivs, env, node);
  }
  /** The class template a name names, if it names one (a template template parameter's binding too), else null. */
  templateNamed(qname, env) {
    if (qname.parts.length === 1 && !qname.global) {
      const b = env.bind?.get(qname.parts[0].name);
      if (b) return b.k === 'ttemplate' ? b.tmpl : null;
    }
    let ent = null;
    try {
      if (qname.parts.length === 1) ent = qname.global ? this.global.find(qname.parts[0].name) : this.lookupType(qname.parts[0].name, env);
      else {
        const owner = this.namedType({ ...qname, parts: qname.parts.slice(0, -1) }, env, null);
        ent = owner.k === 'class' ? owner.cls.scope.get(qname.parts.at(-1).name) : null;
      }
    } catch (e) { if (e instanceof CxxError) return null; throw e; }
    return ent?.k === 'template' && ent.tmpl.ast.k !== 'typedef' && !ent.tmpl.ast.decl ? this.cprefixed(ent.tmpl) : null;
  }
  cprefixed(tmpl) { tmpl.cprefix ??= this.scopedName(tmpl.name, tmpl.env); return tmpl; }
  /**
   * A type by unqualified name: the scopes outward, each class scope including its bases. With
   * `qualifier`, a namespace too -- the name is the first part of `N::T`.
   */
  lookupType(name, env, qualifier = false) {
    return outward(env.scope, (s) => {
      const e = s.cls ? this.memberEntity(s.cls, name)?.ent : s.find(name);
      return e && (e.k === 'type' || e.k === 'template' || (qualifier && e.k === 'namespace')) ? e : null;
    });
  }
  forwardClass(name, key, env, node) {
    // Declared in the nearest non-class scope, as C++ does for an elaborated name seen first here
    // ([basic.scope.pdecl]/7) -- and MADE there too, so its C name is that scope's: genoverlay.hpp's
    // `class GenMaterial *DefaultMat;` inside a class is ::GenMaterial, whose constructor is defined.
    let s = env.scope;
    while (s.cls && s.parent) s = s.parent;
    const cls = this.newClass(name, key, node, { ...env, scope: s, cls: null });
    const held = s.get(name)?.k;
    s.set(held === 'funcs' || held === 'var' ? `struct ${name}` : name, { k: 'type', type: { k: 'class', cls } });
    return { k: 'class', cls };
  }

  derive(t, d, env, node) {
    switch (d.k) {
      case 'ptr': { const p = T.ptr(t); return d.cv?.const ? T.cst(p) : p; }
      // Reference collapsing (8.3.2/6): a reference to a reference is an lvalue one unless both are rvalue ones.
      case 'ref': return t.k === 'ref' ? (t.rv && d.rv ? t : T.ref(t.to)) : d.rv ? T.rref(t) : T.ref(t);
      case 'memptr': {
        const ct = this.namedType(d.qname, env, node);
        if (ct.k !== 'class') this.fail('a pointer to member of something that is not a class', node);
        if (t.k !== 'func') this.fail('a pointer to a data member is not supported', node);
        const p = { k: 'memptr', cls: ct.cls, to: t };
        return d.cv?.const ? T.cst(p) : p;
      }
      case 'array': {
        let n = null;
        if (d.size) {
          n = this.constInt(d.size, env);
          /*
           * A size this front end cannot fold -- `sizeof(channel_data)/2` in ScummVM's player_v2.h,
           * whose answer is the C compiler's layout, not this file's -- is written in C for the C
           * compiler to fold: the length becomes C text. Every use of it is C text too.
           */
          if (n === null) {
            const cx = { env, fn: null, pending: [], constOnly: true, node };
            const e = this.expr(d.size, cx);
            if (cx.dynamic || !T.isInteger(e.t)) this.fail('an array size that is not a constant', node);
            n = `(${e.c})`;
          }
        }
        return T.array(t, n);
      }
      case 'func': {
        const expanded = this.expandParams(d.params, env, node);
        let params = expanded.map(({ p, env: penv }) => T.paramType(this.declType(p.specs, p.decl.derivs, penv, node)));
        if (d.trailing) {
          if (t.k !== 'auto') this.fail('a trailing return type after a return type that is not auto', node);
          // Read where the parameters are declared: `-> decltype(__y.base() - __x.base())`.
          const scope = new Scope(env.scope);
          const bind = new Map(env.bind ?? []);
          expanded.forEach(({ p, index }, i) => {
            if (!p.decl.name) return;
            const n = this.lastName(p.decl.name), c = index === undefined ? n : `__${n}${index}`;
            scope.set(c, { k: 'var', name: c, type: params[i], cname: T.cIdent(c) });
            if (index !== undefined) { if (bind.get(n)?.k !== 'pack' || index === 0) bind.set(n, { k: 'pack', items: [] }); bind.get(n).items.push({ k: 'fparam', name: c }); }
          });
          t = this.declType(d.trailing.specs, d.trailing.derivs, { ...env, scope, bind }, node);
        }
        // `( ALvoid )`, a typedef of void alone and unnamed, is an empty list as `( void )` is (OpenAL's al.h, Doom 3's idal.h)
        if (params.length === 1 && T.uncst(params[0]).k === 'void' && !d.params[0].decl.name && !d.variadic) params = [];
        const ft = T.func(t, params, d.variadic, !!d.cv?.const);
        return d.refq ? { ...ft, refq: d.refq } : ft;
      }
      default: this.fail(`declarator ${d.k}`, node);
    }
  }

  /**
   * A parameter list with its packs expanded: each parameter once, and a pack (`Args&&... args`) once per element of
   * the template packs its type names, with those bound to that element. { p, env, index } -- index the element's,
   * for a pack, so paramInfo can name it.
   */
  expandParams(params, env, node) {
    const out = [];
    for (const p of params) {
      // Outside an instance (a pack not yet bound to anything): the declaration as written, one parameter.
      if (!p.decl.pack || !packsIn({ specs: p.specs, derivs: p.decl.derivs }, env).length) { out.push({ p, env }); continue; }
      this.packEnvs({ specs: p.specs, derivs: p.decl.derivs }, env, node).forEach((penv, index) => out.push({ p, env: penv, index }));
    }
    return out;
  }
  /**
   * The environments a pack expansion's pattern is read in, one per element: each pack the pattern names bound to
   * that element (14.5.3/6). The packs it names must all have the same length.
   */
  packEnvs(ast, env, node) {
    const packs = packsIn(ast, env);
    if (!packs.length) this.fail('a pack expansion that names no parameter pack', node);
    const n = packs[0][1].items.length;
    if (packs.some(([, pk]) => pk.items.length !== n)) this.fail(`packs of different lengths expanded together (${packs.map(([name]) => name).join(', ')})`, node);
    return Array.from({ length: n }, (_, k) => {
      const bind = new Map(env.bind);
      for (const [name, pk] of packs) bind.set(name, pk.items[k]);
      return { ...env, bind };
    });
  }
  /** Lowered call arguments, a pack expansion among them giving one argument per element. */
  exprArgs(list, cx) {
    return list.flatMap((a) => (a.k === 'expand' ? this.packEnvs(a.e, cx.env, a).map((env) => this.expr(a.e, { ...cx, env })) : [this.expr(a, cx)]));
  }

  /**
   * noexcept(e), 5.3.7: false when e, unevaluated, calls a function that is not declared not to throw, or throws.
   * The calls are the ones lowering e makes (callResult, construct), each checked by isNoexcept.
   */
  noexceptOf(e, env, node) {
    const throwProbe = { may: false };
    this.expr(e, { env, fn: null, pending: [], constOnly: true, sizeofOnly: true, node, throwProbe });
    return !throwProbe.may && !mentionsThrow(e);
  }
  /**
   * Is f declared not to throw: `noexcept`, `noexcept(true)`, `throw()` -- or a destructor without a specification,
   * which C++11 makes noexcept (12.4/3), or a member this front end made implicitly (it has no declaration).
   */
  isNoexcept(f) {
    const spec = f.node?.decl?.derivs?.at(-1)?.noexcept;
    if (spec === true) return true;
    if (spec?.e) return this.constInt(spec.e, f.bodyEnv ?? f.cls?.env ?? { scope: this.global, cls: null, bind: null }) === 1;
    if (f.isDtor) return true;
    return !f.node?.decl;
  }

  // ---------------------------------------------------------------- type traits
  /*
   * g++'s trait intrinsics (<type_traits>: is_enum, is_empty, is_trivial, is_base_of ...), answered from what this
   * front end knows of a class once complete. "User-provided" here is "declared in the class": the implicit members
   * this front end makes are not in cls.ctors, cls.dtor or the operator= set.
   */
  trait(e, env) {
    const ts = e.types.map((x) => T.uncst(this.declType(x.specs, x.derivs, env, e)));
    const [t] = ts;
    const cls = t.k === 'class' ? t.cls : null;
    if (cls && !cls.complete) this.complete(cls, e);
    switch (e.name) {
      case '__is_enum': return t.k === 'enum';
      case '__is_union': return cls?.key === 'union';
      case '__is_class': return !!cls && cls.key !== 'union';
      case '__is_polymorphic': return !!cls?.hasVptr;
      case '__is_abstract': return !!cls && this.allVirtuals(cls).some((f) => f.pure && !cls.vtable.some((v) => v !== f && this.overrides(v, f) && !v.pure));
      case '__has_virtual_destructor': return !!cls && this.allVirtuals(cls).some((f) => f.isDtor);
      case '__is_final': return !!cls?.final;
      case '__is_empty': return !!cls && this.emptyClass(cls);
      case '__is_base_of': { const d = ts[1].k === 'class' ? ts[1].cls : null; if (d && !d.complete) this.complete(d, e); return !!cls && !!d && (cls === d || this.allBases(d).includes(cls)); }
      case '__has_trivial_destructor': return this.trivially(t, 'dtor');
      case '__has_trivial_constructor': case '__has_nothrow_constructor': return this.trivially(t, 'default');
      case '__has_trivial_copy': case '__has_nothrow_copy': return this.trivially(t, 'copy');
      case '__has_trivial_assign': case '__has_nothrow_assign': return this.trivially(t, 'assign');
      case '__is_trivial': return ['default', 'copy', 'assign', 'dtor'].every((w) => this.trivially(t, w));
      case '__is_standard_layout': return this.standardLayout(t);
      case '__is_pod': return this.standardLayout(t) && ['default', 'copy', 'assign', 'dtor'].every((w) => this.trivially(t, w));
      case '__is_literal_type': return t.k === 'ref' || this.trivially(t, 'dtor');
      default: this.fail(`${e.name} is not implemented`, e);
    }
  }
  /** Is a special member of type t trivial (12.1/5, 12.8/12, 12.8/25, 12.4/5): none declared, none virtual, and so for every base and member. */
  trivially(t, which) {
    if (t.k === 'array') return this.trivially(T.uncst(t.of), which);
    if (t.k !== 'class') return true;
    const cls = t.cls;
    if (cls.hasVptr || cls.vbases.length) return false;
    const self = (p) => p.k === 'ref' && T.uncst(p.to).k === 'class' && T.uncst(p.to).cls === cls;
    if (which === 'dtor' && cls.dtor) return false;
    if (which === 'default' && (cls.ctors.length || cls.fields.some((f) => f.def))) return false;
    if (which === 'copy' && cls.ctors.some((c) => c.type.params.length >= 1 && self(c.type.params[0]) && !c.type.params[0].rv)) return false;
    if (which === 'assign' && (cls.scope.get('operator=')?.list ?? []).some((f) => f.type.params.length === 1)) return false;
    return cls.bases.every((b) => this.trivially({ k: 'class', cls: b }, which)) && cls.fields.every((f) => this.trivially(T.uncst(f.type), which));
  }
  emptyClass(cls) {
    return !cls.hasVptr && !cls.vbases.length && !cls.fields.some((f) => !f.bits || f.bits > 0) && cls.bases.every((b) => this.emptyClass(b));
  }
  standardLayout(t) {
    if (t.k === 'array') return this.standardLayout(T.uncst(t.of));
    if (t.k !== 'class') return t.k !== 'ref';
    const cls = t.cls;
    return !cls.hasVptr && !cls.vbases.length && cls.bases.every((b) => this.standardLayout({ k: 'class', cls: b })) && cls.fields.every((f) => this.standardLayout(T.uncst(f.type)));
  }

  // ---------------------------------------------------------------- constants
  /**
   * A const integer's value -- or, when this front end cannot fold it, its expression in C, which the
   * C compiler can: .kkrieger's _viruz2.cpp has `static const int v2nparms = sizeof(v2parms) /
   * sizeof(V2PARAM);`, then `v2soundsize = v2nparms+1+255*3` and `unsigned char
   * v2initsnd[v2soundsize] = { ... }`. A const variable is no constant in C, so every use of one is
   * its expression (varExpr).
   */
  recordConst(ent, init, env) {
    const v = this.constInt(init, env, ent.type);
    if (v !== null) { ent.constValue = v; return; }
    if (this.readsVariable(init, env)) return;
    const cx = { env, fn: null, pending: [], constOnly: true, node: init };
    let e;
    try { e = this.expr(init, cx); } catch { return; }
    if (!cx.dynamic && T.isInteger(e.t)) ent.constText = `(${e.c})`;
  }
  /** An integer constant expression's value, or null if it is not one this front end can fold. */
  /**
   * An integral constant expression's value, as the C++ compiler folds it: each operand of its type,
   * the usual arithmetic conversions, the result wrapped to its type's width (i386: int and long 32,
   * long long 64) -- in BigInt, because a JavaScript number has 53 bits: Dear ImGui's
   * `IM_S64_MIN / 2` came out positive and `IM_U64_MAX / 2` as 192, and SliderBehavior's assertion
   * on them failed. null when it is no constant here; a value beyond a safe JavaScript integer is
   * null too, and the C compiler, which folds 64 bits, is handed the expression instead.
   */
  constInt(e, env, as = null) {
    let r;
    try { r = this.constTyped(e, env); } catch { r = null; }
    if (!r) return null;
    let v = r.v;
    if (as && T.isInteger(as)) v = wrapInt(v, T.uncst(as));
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : null;
  }
  /**
   * { size, align } of t as the C compiler will lay it out -- i386 SysV's table and abi.js's own layoutStruct over
   * the very members needStruct writes (the table pointer, the bases as __bN, the fields, `char __empty`) -- or
   * null where that is not settled here: a virtual base, a bitfield, #pragma pack, long double (its size is
   * compile.longDouble's), the MSVC and Watcom dialects (other tables), a class not yet complete.
   */
  layoutOf(t) {
    if (this.gcc2 || this.msvc) return null;
    switch (t.k) {
      case 'ref': case 'ptr': case 'memptr': return SCALARS.pointer;
      case 'enum': return t.en.base ? this.layoutOf(t.en.base) : SCALARS.enum;
      case 'array': {
        const one = t.n == null ? null : this.layoutOf(t.of);
        return one && { size: one.size * t.n, align: one.align };
      }
      case 'prim': {
        const c = { bool: '_Bool', wchar_t: 'int', char16_t: 'unsigned short', char32_t: 'unsigned int' }[t.name] ?? t.name;
        return c === 'long double' ? null : SCALARS[c] ?? null;
      }
      case 'class': return this.classLayout(t.cls);
      default: return null;
    }
  }
  classLayout(cls) {
    if (cls.layout !== undefined) return cls.layout;
    try { this.complete(cls, cls.node); } catch (e) { if (e instanceof CxxError) return null; throw e; }
    // Bit-fields are laid out as the C compiler lays out the struct (abi.js, gcc's rule): Irrlicht's SMaterial, whose
    // sizeof <ext/aligned_buffer.h> takes. An unnamed one (`int :3;`) is not among the fields, so no size is claimed.
    if (!cls.complete || cls.vbases.length || cls.node?.pack || cls.node?.members?.some((m) => m.bits && !m.decl?.name)) return (cls.layout = null);
    cls.layout = null;                       // a class reached again while being laid out has no layout yet
    const members = [];
    if (cls.ownVptr) members.push(SCALARS.pointer);
    const order = cls.bases.map((_, i) => i);
    if (cls.primaryBase > 0) order.splice(order.indexOf(cls.primaryBase), 1), order.unshift(cls.primaryBase);
    for (const i of order) members.push(cls.virt[i] ? SCALARS.pointer : this.classLayout(cls.bases[i]));
    const bits = members.map(() => undefined);
    for (const f of cls.fields) { members.push(this.layoutOf(f.type)); bits.push(f.bits ?? undefined); }
    if (members.some((m) => !m)) return null;
    if (!members.length) members.push(SCALARS.char);
    const fields = members.map((m, i) => ({ name: `m${i}`, type: { size: m.size, align: m.align }, ...(bits[i] !== undefined ? { bits: bits[i] } : {}) }));
    const l = cls.key === 'union' ? layoutUnion(fields) : layoutStruct(fields);
    return (cls.layout = { size: l.size, align: l.align });
  }
  /** { v: BigInt, t } for an integral constant expression, or null. */
  constTyped(e, env) {
    const I = (v, t) => ({ v: wrapInt(v, t), t });
    switch (e.k) {
      case 'num': {
        const p = this.parseNumber(e.v);
        return T.isFloat(p.type) ? null : I(p.big, p.type);
      }
      // One character is a char; several (SCUMM's MKID('SMAP')) an int, as gcc makes it.
      case 'chr': { const c = this.charValue(e.v); return I(BigInt(c), /^L/.test(e.v) ? T.WCHAR : c > 255 || c < -128 ? T.INT : T.CHAR); }
      case 'bool': return { v: e.v ? 1n : 0n, t: T.BOOL };
      case 'paren': return this.constTyped(e.e, env);
      case 'trait': return { v: this.trait(e, env) ? 1n : 0n, t: T.BOOL };
      case 'noexceptop': return { v: this.noexceptOf(e.e, env, e) ? 1n : 0n, t: T.BOOL };
      // A size known without a class's layout, which stays the C compiler's: `bool = __w < sizeof(int) * 8`.
      case 'sizeof': {
        let t = null;
        if (e.type) t = this.declType(e.type.specs, e.type.derivs, env, e);
        else {
          let inner = e.e;
          while (inner.k === 'paren') inner = inner.e;
          if (inner.k === 'id' && this.lookupName(inner.name, env)?.ent?.k === 'type') t = this.namedType(inner.name, env, e);
        }
        const n = t ? this.layoutOf(t)?.size ?? null : null;
        return n === null ? null : I(BigInt(n), T.UINT);
      }
      // g++'s __alignof__ is the PREFERRED alignment: 8 for a double or a long long on i386, whose
      // alignment inside a struct is 4 (abi.js). std::alignment_of<T> is made of it.
      case 'alignof': {
        let t = e.type ? this.declType(e.type.specs, e.type.derivs, env, e) : null;
        if (!t) return null;
        if (t.k === 'ref') t = t.to;
        while (t.k === 'array') t = t.of;
        const pref = t.k === 'prim' && ['double', 'long long', 'unsigned long long'].includes(t.name) ? 8 : null;
        const a = pref ?? this.layoutOf(t)?.align ?? null;
        return a === null ? null : I(BigInt(a), T.UINT);
      }
      case 'sizeofpack': {
        const b = env.bind?.get(e.name);
        if (b?.k !== 'pack') this.fail(`sizeof...(${e.name}): not a parameter pack`, e);
        return I(BigInt(b.items.length), T.UINT);
      }
      case 'id': {
        const ent = this.lookupName(e.name, env)?.ent;
        if (ent?.k === 'enumerator' && ent.big !== undefined) return I(ent.big, ent.type);
        // A value parameter bound to a name (definitionSpec's `__synth1`) is no constant.
        if (ent?.k === 'enumerator' && typeof ent.value === 'string' && !/^-?\d+$/.test(ent.value)) return null;
        if (ent?.k === 'enumerator' && ent.value !== null) return I(BigInt(ent.value), ent.type);
        if (ent?.k === 'var' && ent.constValue !== undefined) return I(BigInt(ent.constValue), T.uncst(ent.type));
        return null;
      }
      case 'cast': {
        const x = this.constTyped(e.e, env);
        if (!x) return null;
        const t = T.uncst(this.declType(e.type.specs, e.type.derivs, env, e));
        return T.isInteger(t) ? I(t.name === 'bool' ? (x.v ? 1n : 0n) : x.v, t) : null;
      }
      // `bool(_Sp::__value)`, a functional cast to an integer type (<bits/cpp_type_traits.h>'s __traitor): the cast.
      case 'fcast': {
        if (e.args.length !== 1) return null;
        const x = this.constTyped(e.args[0], env);
        if (!x) return null;
        const t = T.uncst(this.declType(e.type.specs, e.type.derivs, env, e));
        return T.isInteger(t) ? I(t.name === 'bool' ? (x.v ? 1n : 0n) : x.v, t) : null;
      }
      case 'unary': {
        const x = this.constTyped(e.e, env);
        if (!x) return null;
        const t = T.promote(x.t);
        switch (e.op) {
          case '+': return I(x.v, t);
          case '-': return I(-wrapInt(x.v, t), t);
          case '~': return I(~wrapInt(x.v, t), t);
          case '!': return { v: x.v ? 0n : 1n, t: T.BOOL };
          default: return null;
        }
      }
      case 'bin': {
        const x = this.constTyped(e.a, env), y = this.constTyped(e.b, env);
        if (!x || !y) return null;
        if (e.op === '&&') return { v: x.v && y.v ? 1n : 0n, t: T.BOOL };
        if (e.op === '||') return { v: x.v || y.v ? 1n : 0n, t: T.BOOL };
        if (e.op === '<<' || e.op === '>>') {
          const t = T.promote(x.t), n = Number(y.v);
          if (n < 0 || n >= intBits(t)) return null;
          return I(e.op === '<<' ? wrapInt(x.v, t) << BigInt(n) : wrapInt(x.v, t) >> BigInt(n), t);
        }
        const t = T.usual(x.t, y.t), p = wrapInt(x.v, t), q = wrapInt(y.v, t);
        switch (e.op) {
          case '+': return I(p + q, t); case '-': return I(p - q, t); case '*': return I(p * q, t);
          case '/': return q ? I(p / q, t) : null; case '%': return q ? I(p % q, t) : null;
          case '&': return I(p & q, t); case '|': return I(p | q, t); case '^': return I(p ^ q, t);
          case '==': return { v: p === q ? 1n : 0n, t: T.BOOL }; case '!=': return { v: p !== q ? 1n : 0n, t: T.BOOL };
          case '<': return { v: p < q ? 1n : 0n, t: T.BOOL }; case '>': return { v: p > q ? 1n : 0n, t: T.BOOL };
          case '<=': return { v: p <= q ? 1n : 0n, t: T.BOOL }; case '>=': return { v: p >= q ? 1n : 0n, t: T.BOOL };
          default: return null;
        }
      }
      case 'cond': { const c = this.constTyped(e.c, env); if (!c) return null; return this.constTyped(c.v ? e.a : e.b, env); }
      case 'call': return this.constCall(e, env);
      default: return null;
    }
  }
  /**
   * A call of a C++11 constexpr function with constant arguments: its body is one return statement (7.1.5/3), read
   * with the parameters bound to the arguments' values -- stl_vector.h's `constexpr bool __move_storage =
   * _Alloc_traits::_S_propagate_on_move_assign() || ...`, then a template argument. Only a name that leaves one
   * non-template candidate of that arity is evaluated; anything else is not folded here.
   */
  constCall(e, env) {
    if (e.fn.k !== 'id' || (this.constDepth ?? 0) > 256) return null;
    const set = this.lookupName(e.fn.name, env)?.ent;
    if (set?.k !== 'funcs') return null;
    const cands = set.list.filter((f) => f.node?.specs?.constexpr && !f.type.variadic && f.type.params.length === e.args.length);
    if (cands.length !== 1) return null;
    const f = cands[0];
    const stmts = f.body?.stmts ?? (Array.isArray(f.body) ? f.body : null);
    const ret = stmts?.filter((x) => x.k === 'return');
    if (ret?.length !== 1 || !ret[0].e || !f.bodyEnv || !T.isInteger(T.uncst(f.type.ret))) return null;
    const args = e.args.map((a) => this.constTyped(a, env));
    if (args.some((a) => !a || !f.type.params[args.indexOf(a)] || !T.isInteger(T.uncst(f.type.params[args.indexOf(a)])))) return null;
    const scope = new Scope(f.bodyEnv.scope);
    f.params.forEach((q, i) => { if (q.name) scope.set(q.name, { k: 'var', type: T.cst(T.uncst(f.type.params[i])), constValue: Number(wrapInt(args[i].v, T.uncst(f.type.params[i]))) }); });
    this.constDepth = (this.constDepth ?? 0) + 1;
    try {
      const r = this.constTyped(ret[0].e, { ...f.bodyEnv, scope });
      if (!r) return null;
      const rt = T.uncst(f.type.ret);
      return { v: rt.name === 'bool' ? (r.v ? 1n : 0n) : wrapInt(r.v, rt), t: rt };
    } finally { this.constDepth--; }
  }
  parseNumber(text) {
    const s = text.toLowerCase();
    if (/^0x/.test(s) ? false : /[.e]/.test(s) || /^\d+f$/.test(s)) {
      const fl = s.endsWith('f'), ld = s.endsWith('l');
      return { type: fl ? T.FLOAT : ld ? T.prim('long double') : T.DOUBLE, value: parseFloat(s) };
    }
    const m = /^(0x[0-9a-f]+|0[0-7]*|[1-9][0-9]*)([ul]*)$/.exec(s);
    if (!m) return { type: T.INT, value: 0 };
    const big = BigInt.asUintN(64, BigInt(m[1].startsWith('0x') ? m[1] : /^0[0-7]+$/.test(m[1]) ? `0o${m[1].slice(1)}` : m[1]));
    const value = Number(BigInt.asIntN(64, big));
    const u = m[2].includes('u'), l = (m[2].match(/l/g) ?? []).length;
    let type;
    if (l >= 2) type = T.prim(u ? 'unsigned long long' : 'long long');
    else if (l === 1) type = u ? T.ULONG : T.LONG;
    else if (u) type = T.UINT;
    else if (value > 0x7fffffff) type = /^0/.test(m[1]) && value <= 0xffffffff ? T.UINT : T.prim('long long');
    else type = T.INT;
    return { type, value, big };
  }
  /*
   * A character constant's value. With several characters -- SCUMM's MKID('SMAP'), a resource tag --
   * it is gcc's: each character shifts the value left by eight, in an int. Taking the first character
   * alone made `case MKID('SMAP')` never match, and Monkey Island's rooms had no z-buffers.
   */
  charValue(lit) {
    // u'x', U'x': the code point, as the C front end reads it.
    if (/^[uU]'/.test(lit)) return Number(charConstValue(lit));
    const body = lit.replace(/^L?'|'$/g, '');
    const esc = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '\\': 92, "'": 39, '"': 34, '?': 63 };
    const units = [];
    for (let i = 0; i < body.length;) {
      if (body[i] !== '\\') { units.push(body.charCodeAt(i++)); continue; }
      const m = /^\\(x[0-9a-fA-F]+|[0-7]{1,3}|.)/.exec(body.slice(i));
      const e = m[1];
      units.push(e[0] === 'x' ? parseInt(e.slice(1), 16) : /^[0-7]/.test(e) ? parseInt(e, 8) : (esc[e] ?? e.charCodeAt(0)));
      i += m[0].length;
    }
    if (units.length === 1) return units[0];
    return units.reduce((v, u) => ((v << 8) | (u & 0xff)) | 0, 0);
  }

  // ---------------------------------------------------------------- enums
  declareEnum(it, env) {
    /*
     * C++11: `enum E : int;` declares E opaque -- complete, of its underlying type, with no
     * enumerators yet -- and `enum E : int { ... }` later defines that same type (7.2/3).
     */
    const prior = it.name && (it.base || it.scoped) ? env.scope.get(it.name) : null;
    // ...and `enum E : int;` after that definition redeclares it (SuperTuxKart's ProcessType, defined in
    // stk_process.hpp and declared again in world_status.hpp).
    const reuse = prior?.k === 'type' && prior.type.k === 'enum' && (prior.type.en.opaque || !it.values) ? prior.type.en : null;
    const cname = reuse?.cname ?? this.scopedName(it.name ?? `__enum${++this.anon}`, env);
    const en = reuse ?? { k: 'enuminfo', name: it.name, cname, unsigned: true, values: new Map() };
    // Its enumerators are in its own scope as well -- `E::x` names one of either kind in C++11 (7.2/10) -- and a scoped
    // enumeration's in that scope alone; it is an int unless it says otherwise (7.2/5).
    en.scope ??= new Scope(env.scope);
    if (it.scoped) { en.scoped = true; if (!it.base && !en.base) en.base = T.INT; }
    if (it.base && !en.base) {
      const bt = T.uncst(this.declType(it.base.specs, it.base.derivs, env, it));
      if (!T.isInteger(bt) || bt.k === 'enum') this.fail(`an enumeration's underlying type must be an integer type, not ${T.show(bt)}`, it);
      en.base = bt;
    }
    it.info = en;
    const type = { k: 'enum', en };
    if (it.name) env.scope.set(it.name, { k: 'type', type });
    if (!it.values) { en.opaque ??= true; return en; }
    en.opaque = false;
    let next = 0;
    for (const v of it.values) {
      if (v.e) {
        const x = this.constInt(v.e, env);
        if (x !== null) next = x;
        else {
          /*
           * A value this front end cannot fold -- `sizeof(SubRoom) - sizeof(uint16)` in agos's
           * intern.h, whose answer is the C compiler's layout -- is C text, as an array size may be
           * (derive): every use writes it, and the C compiler folds it.
           */
          const cx = { env, fn: null, pending: [], constOnly: true, node: it };
          const e = this.expr(v.e, cx);
          if (cx.dynamic || !T.isInteger(e.t)) this.fail(`enumerator ${v.name} is not a constant`, it);
          next = { text: `(${e.c})` };
        }
      }
      if (typeof next === 'number') {
        if (next < 0) en.unsigned = false;
        if (next > 0x7fffffff) en.fitsInt = false;
      }
      const ent = typeof next === 'number' ? { k: 'enumerator', type, value: next } : { k: 'enumerator', type, value: null, ctext: next.text };
      en.scope.set(v.name, ent);
      if (!en.scoped) env.scope.set(v.name, ent);
      next = typeof next === 'number' ? next + 1 : { text: `(${next.text} + 1)` };
    }
    return en;
  }
  /**
   * C++11 static_assert: decided here when this front end can fold the condition; otherwise --
   * `offsetof(ImDrawCmd, TexRef) == sizeof(ImVec4)`, whose answer is the C compiler's layout -- a C
   * declaration that the C compiler refuses when the condition is false (an array of size -1).
   */
  staticAssert(n, env) {
    const v = this.constInt(n.e, env);
    if (v === 0) this.fail(`static assertion failed${n.msg && n.msg !== '""' ? `: ${n.msg}` : ''}`, n);
    if (v !== null) return '';
    const cx = { env, fn: null, pending: [], constOnly: true, node: n };
    const e = this.expr(n.e, cx);
    // A call of a constexpr function, which this front end does not evaluate (<chrono>'s
    // `system_clock::duration::min() < system_clock::duration::zero()`), leaves nothing for the C compiler to
    // check either. An assertion changes nothing at run time, so it goes unchecked.
    if (cx.dynamic) return '';
    // Whether it is a constant at all is the C compiler's to say: an array size must be one.
    return `typedef char __prism_static_assert_${++this.anon}[(${e.c}) ? 1 : -1];`;
  }
  scopedName(name, env) {
    if (env.cls) return `${env.cls.cname}_${name}`;
    const ns = nsOf(env.scope);
    return ns ? `${ns.cname}_${name}` : name;
  }

  // ---------------------------------------------------------------- classes
  newClass(name, key, node, env) {
    const cls = {
      k: 'classinfo', name: name ?? `<anonymous>`, cname: name ? this.scopedName(name, env) : `__anon${++this.anon}`,
      key, complete: false, bases: [], fields: [], scope: null, ctors: [], dtor: null, convs: [], methods: [],
      hasVptr: false, ownVptr: false, vtable: [], cLink: false, node, virt: [], vbases: [], outer: env.cls ?? null,
    };
    cls.scope = new Scope(env.scope, { cls });
    this.classes.push(cls);
    return cls;
  }

  declareClass(it, env, { cls = null, bind = env.bind } = {}) {
    if (!cls) {
      /*
       * A class whose name a function or a variable already has (`struct stat` and `stat()`,
       * <time.h>'s `struct timezone` and `long timezone`) is named by its tag only.
       */
      const held = it.name ? env.scope.get(it.name)?.k : null;
      const hidden = held === 'funcs' || held === 'var';
      const key = hidden ? `struct ${it.name}` : it.name;
      const prior = key ? env.scope.get(key) : null;
      cls = prior?.k === 'type' && prior.type.k === 'class' && !prior.type.cls.complete ? prior.type.cls : this.newClass(it.name, it.key, it, env);
      if (key) env.scope.set(key, { k: 'type', type: { k: 'class', cls } });
    }
    it.info = cls;
    cls.defining = true;
    cls.key = it.key;
    cls.cLink = !!it.cLinkage;
    cls.node = it;
    if (it.final) cls.final = true;
    const cenv = { scope: cls.scope, cls, bind };
    cls.env = cenv;
    cls.virt = [];
    for (const b of it.bases) {
      const bt = this.namedType(b.qname, env.bind === bind ? env : { ...env, bind }, it);
      if (bt.k !== 'class') this.fail('a base that is not a class', it);
      this.complete(bt.cls, it);
      cls.bases.push(bt.cls);
      cls.virt.push(!!b.virt);
    }
    /*
     * A VIRTUAL base is one subobject however many paths lead to it. It is not in the class's own
     * struct but after it, in the complete object's (`struct X`, against the part `struct X__p` a
     * derived class embeds), reached through a pointer each class that names it virtual keeps
     * (`__vpI`), which the complete object's constructor sets. The order is the one C++ constructs
     * them in: depth first, left to right, a base before the class that names it.
     */
    cls.vbases = [];
    const visit = (c) => c.bases.forEach((b, i) => { visit(b); if (c.virt[i] && !cls.vbases.includes(b)) cls.vbases.push(b); });
    visit(cls);
    // The PRIMARY base is the first polymorphic one that is not virtual: it shares the class's
    // address and its table (it is laid out first, as the Itanium ABI lays it). Every other
    // polymorphic base keeps a table of its own -- see secondaryGroups and vbaseGroups.
    cls.primaryBase = cls.bases.findIndex((b, i) => b.hasVptr && !cls.virt[i]);
    cls.hasVptr = cls.primaryBase >= 0;
    cls.vtable = cls.hasVptr ? [...cls.bases[cls.primaryBase].vtable] : [];
    // The class's own name names it inside itself (the injected class name).
    if (it.name) cls.scope.set(it.name, { k: 'type', type: { k: 'class', cls } });

    for (const m of it.members) {
      if (m.template) { this.declareMemberTemplate(m, cls, cenv); continue; }
      if (m.k === 'class') { this.declareClass(m, cenv); continue; }
      // `struct Resource;` inside a class: a nested class named now, defined later (kyra's FilenameTable).
      if (m.k === 'fwdclass') { if (!cls.scope.get(m.name)) cls.scope.set(m.name, { k: 'type', type: { k: 'class', cls: this.newClass(m.name, m.key, m, cenv) } }); continue; }
      if (m.k === 'enum') { this.declareEnum(m, cenv); continue; }
      if (m.k === 'static_assert') { const c = this.staticAssert(m, cenv); if (c) this.out.vars.push(c); continue; }
      if (m.k === 'typedef') { cls.scope.set(this.lastName(m.decl.name), { k: 'type', type: this.declType(m.specs, m.decl.derivs, cenv, m) }); continue; }
      if (m.k === 'usingdecl') { this.usingMember(m, cls, cenv); continue; }
      if (m.k === 'func') { this.memberFunction(m, cls, cenv, m); continue; }
      if (m.k === 'decl') {
        const isFunc = m.decl.derivs.length && m.decl.derivs[m.decl.derivs.length - 1].k === 'func';
        if (isFunc) { this.memberFunction(m, cls, cenv, null); continue; }
        if (m.specs.friend) continue;
        if (!m.decl.name) { this.anonymousMember(m, cls, cenv); continue; }
        const type = this.declType(m.specs, m.decl.derivs, cenv, m);
        const name = this.lastName(m.decl.name);
        if (m.specs.storage === 'static') {
          const ent = { k: 'var', name, type, cname: `${cls.cname}_${name}`, global: true, storage: 'extern', staticMember: true, ownerCls: cls };
          if (type.c && T.isInteger(type) && m.init) { const v = this.constInt(m.init, cenv, type); if (v !== null) ent.constValue = v; }
          cls.scope.set(name, ent);
          continue;
        }
        const bits = m.bits ? this.constInt(m.bits, cenv) : null;
        // C++11's default member initialiser, `int ChannelsCount = 0;` (9.2/4): what a constructor that does not
        // name the member initialises it with -- the implicit default constructor among them (sema-stmt.js ctorPrologue).
        const field = { k: 'var', name, type, cname: T.cIdent(name), field: cls, bits, mutable: !!m.specs.mutable, def: m.init ?? null };
        cls.fields.push(field);
        cls.scope.set(name, field);
      }
    }
    cls.complete = true;
    cls.defining = false;
    // The table: an overrider takes its base's slot; a new virtual function takes the next one.
    for (const f of cls.methods) {
      if (f.isCtor) continue;
      const slot = cls.vtable.findIndex((b) => this.overrides(f, b));
      if (slot >= 0) { f.isVirtual = true; f.vindex = slot; cls.vtable[slot] = f; }
      // An overrider of a secondary base's function is virtual too, with a slot of its own here.
      // (Through the primary base too: what it inherits from a virtual base has no slot in its table.)
      else if (f.isVirtual || cls.bases.some((b) => b.hasVptr && this.allVirtuals(b).some((v) => this.overrides(f, v)))) {
        f.isVirtual = true; f.vindex = cls.vtable.length; cls.vtable.push(f);
      }
    }
    if (cls.vtable.length && !cls.hasVptr) { cls.hasVptr = true; cls.ownVptr = true; }
    return cls;
  }
  overrides(f, b) {
    if (f.isDtor || b.isDtor) return f.isDtor && b.isDtor;
    return f.name === b.name && !f.isStatic && f.type.params.length === b.type.params.length
      && f.type.params.every((p, i) => T.same(p, b.type.params[i], { top: false })) && !!f.type.thisConst === !!b.type.thisConst;
  }
  anonymousMember(m, cls, cenv) {
    // `union { ... };` inside a struct: its members are the struct's own, reached through it.
    const type = this.specType(m.specs, cenv, m);
    if (type.k !== 'class') return;
    const field = { k: 'var', name: null, type, cname: `__anon_m${++this.anon}`, field: cls };
    cls.fields.push(field);
    for (const [name, ent] of type.cls.scope.map) {
      if (ent.k === 'var' && ent.field) cls.scope.set(name, { ...ent, via: [field.cname, ...(ent.via ?? [])], field: cls });
    }
  }

  /** A class used where it must be complete: an instance of a template is made now. */
  complete(cls, node) {
    if (cls.complete) return cls;
    if (cls.pending) { const p = cls.pending; cls.pending = null; try { p(); } catch (e) { cls.brokenBy ??= e; throw e; } }
    // A nested class its class template defines outside itself, made for this instance now.
    const def = !cls.complete && !cls.defining && cls.outer?.template ? cls.outer.template.nestedClassDefs?.get(cls.name) : null;
    if (def && !cls.outer.specialised) {
      const denv = this.definitionEnv(def.template, cls.outer);
      this.declareClass(def, denv, { cls, bind: denv.bind });
    }
    // An instance whose making failed once (inside a substitution, where the error was taken for SFINAE) says why.
    if (!cls.complete) this.fail(cls.brokenBy ? `'${cls.name}' could not be made: ${cls.brokenBy.message.split('\n')[0]}` : `'${cls.name}' is incomplete here`, node);
    return cls;
  }

  /** The member `name` of cls or of a base: { ent, path } where path is the base members to go through. */
  memberEntity(cls, name, path = []) {
    const ent = cls.scope.get(name);
    if (ent && !(ent.k === 'type' && ent.type.k === 'class' && ent.type.cls === cls && false)) return { ent, path, cls };
    for (let i = 0; i < cls.bases.length; i++) {
      const r = this.memberEntity(cls.bases[i], name, [...path, this.baseStep(cls, i)]);
      if (r) return r;
    }
    return null;
  }
  /**
   * The step from a class to its base i in a path of members: the embedded base, or for a virtual
   * one the object its pointer points at -- `__vp1[0]`, so that a path still joins with '.' into C.
   */
  baseStep(cls, i) { return cls.virt?.[i] ? `__vp${i}[0]` : `__b${i}`; }
  /** Is `d` the class `b` or derived from it? The path of base members from d to b, or null. */
  basePath(d, b) {
    const p = this.basePathFrom(d, b, []);
    // A path that is not only first bases reads members of d's struct: a class handled by pointer
    // alone (Common::InSaveFile in thumbnail.cpp, reaching ReadStream through __b0.__vp0[0]) must
    // still have its struct written.
    if (p && !p.every((s) => s === '__b0')) this.needStruct(d);
    return p;
  }
  basePathFrom(d, b, path) {
    if (d === b) return path;
    for (let i = 0; i < d.bases.length; i++) {
      const r = this.basePathFrom(d.bases[i], b, [...path, this.baseStep(d, i)]);
      if (r) return r;
    }
    return null;
  }
  /** Does a path go through a virtual base (so that it has no constant offset)? */
  isVirtualPath(path) { return path.some((p) => p.startsWith('__vp')); }
  /** The struct a class is embedded as when it is a base: its part, without its virtual bases. */
  partName(cls) { return cls.vbases?.length ? `${cls.cname}__p` : cls.cname; }
  /** Are this class's constructors and destructor two functions each: the complete object's and a base's? */
  splits(f) { return !!f.cls && (f.isCtor || f.isDtor) && f.cls.vbases?.length > 0; }
  /** The base members from cls to the subobject holding the vptr. */
  vptrPath(cls) {
    if (cls.ownVptr || !(cls.primaryBase >= 0)) return [];
    return [`__b${cls.primaryBase}`, ...this.vptrPath(cls.bases[cls.primaryBase])];
  }
  /** Every virtual function of a class, its secondary bases' included. */
  allVirtuals(cls) {
    return [...cls.vtable, ...cls.bases.flatMap((b, i) => (i !== cls.primaryBase && b.hasVptr ? this.allVirtuals(b) : []))];
  }
  /**
   * The polymorphic subobjects of cls that do not share its table: { xpath, cls } for each, xpath
   * the base members from cls to it. A secondary base's own secondaries are listed too; the primary
   * base's are, under its path.
   */
  secondaryGroups(cls, path = [], out = []) {
    cls.bases.forEach((b, i) => {
      if (!b.hasVptr || cls.virt?.[i]) return;
      const p = [...path, `__b${i}`];
      if (i !== cls.primaryBase) out.push({ xpath: p, cls: b });
      this.secondaryGroups(b, p, out);
    });
    return out;
  }
  /**
   * The polymorphic subobjects of the complete object that lie in its virtual bases: each virtual
   * base at `__vbK`, and that base's own secondaries under it. Only the complete object has them,
   * so only its constructor sets their tables.
   */
  vbaseGroups(cls) {
    const out = [];
    cls.vbases.forEach((v, k) => {
      if (!v.hasVptr) return;
      out.push({ xpath: [`__vb${k}`], cls: v, virtual: true });
      for (const g of this.secondaryGroups(v, [`__vb${k}`])) out.push({ ...g, virtual: true });
    });
    return out;
  }

  // ---------------------------------------------------------------- templates
  declareTemplate(it, env) {
    // The definition of a template declared earlier: the same template, its specialisations kept.
    const prior = env.scope.get(it.name);
    // Its parameters are the definition's names with the declaration's defaults: STLport's <iosfwd> declares
    // basic_stringbuf<_CharT, _Traits = ..., _Allocator = ...> and _sstream.h defines it over _Alloc.
    if (prior?.k === 'template' && prior.tmpl.ast.k === 'fwdclass') {
      const params = it.template.map((p, i) => (p.def || !prior.tmpl.params[i]?.def ? p : { ...p, def: prior.tmpl.params[i].def, defEnv: prior.tmpl.env }));
      return Object.assign(prior.tmpl, { ast: it, params, env });
    }
    const tmpl = { name: it.name, ast: it, params: it.template, env, outOfLine: [], specs: new Map() };
    this.templates.set(it.name, tmpl);
    env.scope.set(it.name, { k: 'template', tmpl });
    return tmpl;
  }
  /** `template<> struct ColorMasks<565> { ... }`: the class used for those arguments instead of the template's. */
  declareSpecialisation(it, env) {
    const ent = this.lookupType(it.name, env);
    if (ent?.k !== 'template') this.fail(`'${it.name}' is not a class template`, it);
    /*
     * A PARTIAL specialisation (14.5.4): `template <class _Tp> struct _IsPtr<_Tp*>`. Its arguments are
     * patterns over its own parameters, matched when an instance is asked for (partialFor) -- STLport's
     * type_traits.h and _iterator_base.h (iterator_traits<_Tp*>) are made of them.
     */
    if (it.template?.length) {
      (ent.tmpl.partials ??= []).push({ params: it.template, patterns: it.specArgs, ast: it, env });
      return null;
    }
    const args = this.withDefaults(ent.tmpl, this.templateArgList(it.specArgs, env, it), it);
    ent.tmpl.specs.set(args.map(T.mangle).join(','), { ast: it, env });
    return null;
  }
  /** The arguments of a template, its parameters' defaults filling those not given. */
  withDefaults(tmpl, args, node) {
    const pack = tmpl.params.at(-1)?.pack;
    if (args.length > tmpl.params.length && !pack) this.fail(`template ${tmpl.name} takes ${tmpl.params.length} argument(s)`, node);
    const out = [...args];
    for (let i = out.length; i < tmpl.params.length; i++) {
      const p = tmpl.params[i];
      if (p.pack) break;                  // a pack given nothing is empty
      if (!p.def) this.fail(`template ${tmpl.name} takes ${tmpl.params.length} argument(s)`, node);
      // A default is read where the template was declared, the parameters before it bound.
      const denv = { scope: tmpl.env.scope, cls: tmpl.env.cls ?? null, bind: new Map([...(tmpl.env.bind ?? []), ...bindParams(tmpl.params.slice(0, i), out)]) };
      out.push(p.value ? this.templateArg({ expr: p.def }, denv, node) : this.templateArg(p.def, denv, node));
    }
    out.forEach((a, i) => {
      const p = tmpl.params[Math.min(i, tmpl.params.length - 1)];
      if (p.value !== (a.k === 'tvalue') || !!p.tt !== (a.k === 'ttemplate')) this.fail(`template ${tmpl.name}: argument ${i + 1} must be a ${p.value ? 'value' : p.tt ? 'class template' : 'type'}`, node);
    });
    return this.typedValues(tmpl.params, out, tmpl.env, node);
  }
  /**
   * Value arguments given their parameter's type where it is an enumeration (`template<class type, etype_t etype>`):
   * a use of the parameter in the instance is then of that type, not int, which converts to no enumeration --
   * Doom 3's obj.GetVariable( name, etype ), GetVariable taking an etype_t.
   */
  typedValues(params, args, env, node) {
    return args.map((a, i) => {
      const p = params[i];
      if (!p?.value || p.ptr || a.k !== 'tvalue' || a.vtype) return a;
      let t = null;
      try { t = this.declType(p.specs, [], env, node); } catch { return a; }
      // Converted to the parameter's type (14.3.2/5): `template<bool> struct __truth_type` given an enumerator 2 is __truth_type<true>.
      if (t.k === 'enum') return { ...a, vtype: T.uncst(t) };
      if (T.isInteger(t) && a.big !== undefined) return bigValue(a.big, T.uncst(t));
      if (T.isInteger(t) && typeof a.value === 'number') {
        const u = T.uncst(t);
        const v = u.name === 'bool' ? (a.value ? 1 : 0) : Number(wrapInt(BigInt(a.value), u));
        return v === a.value ? a : { ...a, value: v };
      }
      return t.k === 'enum' ? { ...a, vtype: T.uncst(t) } : a;
    });
  }
  instantiate(tmpl, args, node) {
    args = this.withDefaults(tmpl, args, node);
    // An alias template names its type-id with the arguments bound (14.5.7/2): no class of its own.
    if (tmpl.ast.k === 'typedef') {
      const env = { ...tmpl.env, bind: new Map([...(tmpl.env.bind ?? []), ...bindParams(tmpl.params, args)]) };
      return this.declType(tmpl.ast.specs, tmpl.ast.decl.derivs, env, node);
    }
    // Keyed by the template itself, not its name: allocator<int>::rebind<int> and __alloc_traits<...>::rebind<int>
    // are instances of two member templates that share a name.
    const key = `${tmpl.uid ??= ++this.templateUid}:${tmpl.name}<${args.map(T.mangle).join(',')}>`;
    let cls = this.instances.get(key);
    if (cls) return { k: 'class', cls };
    let exact = tmpl.specs?.get(args.map(T.mangle).join(','));
    let partial = exact ? null : this.partialFor(tmpl, args, node);
    let spec = exact ?? partial;
    const bind = new Map([...(tmpl.env.bind ?? []), ...(partial ? partial.bind : spec ? [] : bindParams(tmpl.params, args))]);
    cls = this.newClass(tmpl.name, tmpl.ast.key, tmpl.ast, tmpl.env);
    cls.name = `${tmpl.name}<${args.map(T.show).join(', ')}>`;
    cls.cname = `${this.scopedName(tmpl.name, tmpl.env)}I${args.map(T.mangle).join('')}E`;
    cls.template = tmpl;
    cls.targs = args;
    cls.bind = bind;
    this.instances.set(key, cls);
    // Made complete when first needed so: `idList<idCameraEvent*>` may be named before its argument is.
    cls.pending = () => {
      /*
       * Which class it is, decided now: naming an instance does not instantiate it (14.7.1), so a
       * specialisation declared since still applies -- STLport's <iosfwd> typedefs streambuf as
       * basic_streambuf<char, char_traits<char> > before _streambuf.h specialises exactly that.
       */
      if (!spec) {
        exact = tmpl.specs?.get(args.map(T.mangle).join(','));
        partial = exact ? null : this.partialFor(tmpl, args, node);
        spec = exact ?? partial;
        if (spec) { bind.clear(); for (const [k, v] of [...(tmpl.env.bind ?? []), ...(partial ? partial.bind : [])]) bind.set(k, v); }
      }
      // A specialisation's members are its own: the primary template's out-of-line definitions are not theirs.
      cls.specialised = !!spec;
      cls.partialAst = partial?.ast ?? null;
      const ast = spec ? spec.ast : tmpl.ast;
      if (ast.k === 'fwdclass') this.fail(`${cls.name}: the template is declared and never defined`, node);
      const info = ast.info;
      // An instance named before the definition was seen binds the definition's parameter names too.
      if (!spec && !partial) for (const [k, v] of bindParams(tmpl.params, args)) if (!bind.has(k)) bind.set(k, v);
      this.declareClass(ast, spec ? spec.env : tmpl.env, { cls, bind });
      ast.info = info;
      // The template's own name inside an instance is that instance.
      cls.scope.set(tmpl.name, { k: 'type', type: { k: 'class', cls } });
    };
    return { k: 'class', cls };
  }

  // ---------------------------------------------------------------- function templates
  /**
   * A function template joins its name's overload set as a template: a call deduces its arguments,
   * makes the instance and lets it compete with the plain functions of the same name.
   */
  declareFunctionTemplate(it, env) {
    const name = this.lastName(it.decl.name);
    // A definition after a declaration completes it; the instances are made from the definition.
    return this.functionTemplateIn(this.funcSet(env.scope, name).templates, it, env, name);
  }
  /**
   * A MEMBER template: a class template inside a class (List<T>::Node<T2>), or a function template
   * that is a member -- a method, a static function or a constructor (List<T>::insert<iterator2>,
   * Screen::decode<noXor>, Instruments(T)). Either is made per set of arguments as its namespace-scope
   * counterpart is, with the enclosing class's own arguments still bound.
   */
  declareMemberTemplate(m, cls, cenv) {
    if (m.k === 'typedef') {
      const name = this.lastName(m.decl.name);
      cls.scope.set(name, { k: 'template', tmpl: { name, ast: m, params: m.template, env: cenv, outOfLine: [], specs: new Map() } });
      return;
    }
    if (m.k === 'class' || m.k === 'fwdclass') {
      const prior = cls.scope.get(m.name);
      // A partial specialisation of a member class template (<functional>'s _Mu<_Arg, false, false>::result<_CVMu(_CVArg, _Tuple)>),
      // matched as a namespace-scope one is, the enclosing class's arguments still bound.
      if (m.specArgs && m.template?.length && prior?.k === 'template') { (prior.tmpl.partials ??= []).push({ params: m.template, patterns: m.specArgs, ast: m, env: cenv }); return; }
      if (m.specArgs) this.fail(`${cls.name}::${m.name}: an explicit specialisation of a member template`, m);
      if (prior?.k === 'template') { if (m.k === 'class') Object.assign(prior.tmpl, { ast: m, params: m.template, env: cenv }); return; }
      cls.scope.set(m.name, { k: 'template', tmpl: { name: m.name, ast: m, params: m.template, env: cenv, outOfLine: [], specs: new Map() } });
      return;
    }
    const isFunc = m.decl?.derivs.length && m.decl.derivs[m.decl.derivs.length - 1].k === 'func';
    if (!isFunc) this.fail(`${cls.name}: a member template that is neither a class nor a function`, m);
    // A conversion function template, `template <class _Tp1> operator auto_ptr<_Tp1>()`: its
    // arguments are deduced from the type converted to (14.8.2.3), in sema-expr.js userConv.
    const last = m.decl.name.parts[m.decl.name.parts.length - 1];
    if (last.conv) {
      const list = (cls.convTemplates ??= []);
      if (!list.some((t) => t.ast === m)) list.push({ name: '<conv>', params: m.template, conv: last.conv, ast: m, env: cenv, instances: new Map(), member: { cls, isStatic: false, isCtor: false } });
      return;
    }
    const raw = this.lastName(m.decl.name);
    const isCtor = raw === cls.node.name || raw === cls.template?.name;
    const name = isCtor ? '<ctor>' : raw;
    const ft = this.functionTemplateIn(isCtor ? (cls.ctorTemplates ??= []) : this.funcSet(cls.scope, raw).templates, m, cenv, name);
    ft.member = { cls, isStatic: m.specs.storage === 'static' || !!ft.member?.isStatic, isCtor };
  }
  /** The overload set of `name` in a scope, made if there is none. */
  funcSet(scope, name) {
    let set = scope.get(name);
    if (!set || set.k !== 'funcs') set = scope.set(name, { k: 'funcs', name, list: [] });
    set.templates ??= [];
    return set;
  }
  /** The function template in `list` declared as `it` declares it -- a definition completes a declaration. */
  functionTemplateIn(list, it, env, name) {
    const fd = it.decl.derivs[it.decl.derivs.length - 1];
    // Two templates are the same one only if their parameters are written alike, template parameters
    // counted by position: func.h's two mem_fun differ by a `const` on the member function alone.
    const pos = new Map(it.template.map((p, i) => [p.name, `#${i}`]));
    // A parameter's own top-level const is no part of the signature (8.3.5/3): imgui_internal.h declares
    // DragBehaviorT(..., T v_min, ...) and imgui_widgets.cpp defines it with const TYPE v_min.
    // The return type too (14.5.6.1/4): libstdc++'s SFINAE overloads differ in nothing else, `_Require<A> f(...)`
    // beside `_Require<__not_<A>> f(...)`.
    const sig = JSON.stringify([it.template.length, fd.params.map((p) => [p.specs.type, p.decl.derivs.length ? p.specs.cv : {}, p.decl.derivs, !!p.decl.pack]), fd.cv,
      it.specs.type, it.decl.derivs.slice(0, -1), fd.trailing ?? null],
      (k, v) => (k === 'loc' ? undefined : k === 'name' && pos.has(v) ? pos.get(v) : v));
    let ft = list.find((t) => t.sig === sig);
    if (!ft) { ft = { name, params: it.template, nparams: fd.params.length, sig, ast: it, env, instances: new Map() }; list.push(ft); }
    if (it.k === 'func') {
      Object.assign(ft, { ast: it, params: it.template });
      // Instances made before the body was seen get it now.
      for (const f of ft.instances.values()) if (!f.body) { this.attachBody(f, it, this.instanceEnv(ft, f.targs)); if (f.used) this.use(f); }
    }
    return ft;
  }
  /** Where an instance of ft is read: its scope (the class's, for a member), its arguments bound by name. */
  instanceEnv(ft, args) {
    const cls = ft.member?.cls ?? ft.env.cls ?? null;
    const typed = this.typedValues(ft.params, args, ft.env, null);
    return { scope: ft.member ? cls.scope : ft.env.scope, cls, bind: new Map([...(ft.env.bind ?? []), ...bindParams(ft.params, typed)]) };
  }
  /** The instance of ft a call with these explicit template arguments and argument expressions makes, or null. */
  deduce(ft, explicit, args, env, node) {
    // A const integer folded to its value is still the variable, an lvalue (5.1.1/8): `const int n = 6;` given to a
    // forwarding reference makes it const int &, as g++ deduces -- then pair's (const T1 &, U2 &&) ties and wins.
    const lvOf = (a) => (a.constAddr && !a.lv ? { t: a.declT ?? T.cst(a.t), lv: true } : a);
    const names = ft.params.map((p) => p.name);
    const bind = new Map();
    const given = this.templateArgList(explicit, env, node);
    // A pack given nothing explicitly is left to deduction (14.8.1/8), not bound empty.
    for (const [k, v] of bindParams(ft.params, given)) if (v.k !== 'pack' || v.items.length) bind.set(k, v);
    if (given.length > names.length && !ft.params.at(-1)?.pack) return null;
    explicit = given;
    const fd = ft.ast.decl.derivs[ft.ast.decl.derivs.length - 1];
    if (args.length > fd.params.length && !fd.variadic && !fd.params.at(-1)?.decl.pack) return null;
    let ok = true;
    // A parameter given explicitly is not deduced: its arguments are converted to it.
    const open = names.slice(explicit.length);
    const packNames = new Set(ft.params.filter((p) => p.pack).map((p) => p.name));
    open.packs = packNames;
    fd.params.forEach((p, i) => {
      // A parameter naming no template parameter left to deduce takes no part (14.8.2.1/4): its argument is only
      // converted -- `0` to `_Wrap_type<typename _Up::iterator_category>*`, _Up given explicitly.
      if (!p.decl.pack && !open.some((n) => mentions({ specs: p.specs, derivs: p.decl.derivs }, n))) return;
      if (!p.decl.pack) { if (i < args.length && !this.deduceOne(p.specs, p.decl.derivs, lvOf(args[i]).t, bind, open, lvOf(args[i]).lv)) ok = false; return; }
      /*
       * A function parameter pack, `_Args&&... __args` (14.8.2.1/1): the pattern deduced from each argument left,
       * alone, and each template pack it names bound to the list. Only a last parameter pack is deduced here.
       */
      if (i !== fd.params.length - 1) { ok = false; return; }
      const mine = [...packNames].filter((n) => open.includes(n) && mentions({ specs: p.specs, derivs: p.decl.derivs }, n));
      const items = new Map(mine.map((n) => [n, []]));
      for (const a of args.slice(i)) {
        const one = new Map([...bind].filter(([n]) => !items.has(n)));
        if (!this.deduceOne(p.specs, p.decl.derivs, lvOf(a).t, one, open, lvOf(a).lv)) { ok = false; return; }
        for (const n of mine) { if (!one.has(n)) { ok = false; return; } items.get(n).push(one.get(n)); }
        for (const [n, v] of one) if (!items.has(n)) { if (bind.has(n) && !this.bindOne(bind, n, v)) { ok = false; return; } bind.set(n, v); }
      }
      for (const [n, list] of items) if (!this.bindOne(bind, n, { k: 'pack', items: list })) ok = false;
    });
    if (!ok) return null;
    const out = [];
    for (const [pi, p] of ft.params.entries()) {
      const b = bind.get(p.name);
      // A pack before the last parameter stays one argument (bindParams takes it back whole): pair's
      // piecewise constructor, template<typename... _Args1, typename... _Args2>.
      if (b?.k === 'pack') { if (pi < ft.params.length - 1) out.push(b); else out.push(...b.items); continue; }
      if (p.pack && pi < ft.params.length - 1) { out.push({ k: 'pack', items: [] }); continue; }
      if (b) { out.push(b); continue; }
      if (p.pack) continue;               // deduced from nothing: empty
      /*
       * Defaults merge across declarations (14.1/10): a member template defined out of line keeps the ones
       * its class declared -- <functional>'s `template<typename _Functor, typename> function(_Functor)` has
       * its `typename = _Requires<...>` in the class only. Such a default reads the declaration's names.
       */
      const dp = p.def ? null : ft.declParams?.[pi];
      const q = dp?.def ? dp : p;
      if (!q.def) return null;
      // Read where the template was declared: a member template's enclosing class arguments still bound.
      const denv = { scope: ft.env.scope, cls: null, bind: new Map([...(ft.env.bind ?? []), ...bindParams(ft.params.slice(0, out.length), out),
        ...(dp ? bindParams(ft.declParams.slice(0, out.length), out) : [])]) };
      // A default that fails to substitute is a deduction failure too (14.8.2/5): `typename = decltype(...)`.
      try { out.push(q.value ? this.templateArg({ expr: q.def }, denv, node) : this.templateArg(q.def, denv, node)); } catch (e) { if (e instanceof CxxError) return null; throw e; }
    }
    // A substitution that fails -- `typename enable_if<false>::type`, a member the type has not -- makes no
    // candidate rather than an error (14.8.2/8: SFINAE); libstdc++'s <type_traits> tests types by it.
    try { return this.instantiateFunction(ft, out, node); } catch (e) { if (e instanceof CxxError) return null; throw e; }
  }
  /**
   * Deduce from one parameter written `specs derivs` and the type of its argument: T, T*, T&, const T&, T (&)[N].
   * False when the argument cannot match or contradicts an earlier deduction.
   */
  deduceOne(specs, derivs, argT, bind, names, lv = false) {
    const ds = [...derivs];
    let a = argT;
    if (ds.length && ds[ds.length - 1].k === 'ref') {
      const r = ds.pop();
      // A forwarding reference, `T&&` of a parameter T itself (14.8.2.1/3): from an lvalue, T is a reference to it.
      const st = specs.type, q = st?.k === 'named' && !st.qname.global && st.qname.parts.length === 1 ? st.qname.parts[0] : null;
      if (r.rv && lv && !ds.length && !specs.cv?.const && !specs.cv?.volatile && q && !q.targs && names.includes(q.name)) return this.bindOne(bind, q.name, T.ref(a.k === 'ref' ? a.to : a));
    }
    else { if (a.k === 'array') a = T.ptr(T.elemOf(a)); else if (a.k === 'func') a = T.ptr(a); a = T.uncst(a); }
    while (ds.length) {
      const d = ds.pop();
      if (d.k === 'memptr') {
        // `Result (T::*f)()`: T from the class, then the member function's own type (func.h's mem_fun).
        a = T.uncst(a);
        if (a.k !== 'memptr') return false;
        const q = d.qname.parts;
        if (q.length === 1 && !q[0].targs && names.includes(q[0].name) && !this.bindOne(bind, q[0].name, { k: 'class', cls: a.cls })) return false;
        a = a.to;
        continue;
      }
      if (d.k === 'func') {
        if (a.k !== 'func' || d.params.length !== a.params.length) return false;
        if (!d.params.every((p, i) => this.deduceOne(p.specs, p.decl.derivs, a.params[i], bind, names))) return false;
        a = a.ret;
        continue;
      }
      if (d.k === 'array') {
        // T (&)[N]: the elements' type and the number of them.
        if (a.k !== 'array') return false;
        const e = d.size, n = e?.k === 'id' && e.name.parts.length === 1 && !e.name.global ? e.name.parts[0].name : null;
        if (n && names.includes(n) && !this.bindOne(bind, n, { k: 'tvalue', value: a.n })) return false;
        a = T.elemOf(a);
        continue;
      }
      if (d.k !== 'ptr') return true;          // not a form deduced from: left to the instance's conversions
      if (a.k !== 'ptr' || a.nullptrT) return false;
      a = a.to;
    }
    const st = specs.type;
    /*
     * A template-id, `const reverse_iterator<_Iter>&`: the argument is an instance of that template
     * -- or derived from one (14.8.2.1/3) -- and its arguments are matched against the pattern's.
     */
    const lastPart = st?.k === 'named' ? st.qname.parts[st.qname.parts.length - 1] : null;
    if (lastPart?.targs && st.qname.parts.slice(0, -1).every((p) => !p.targs)) {
      const u = T.uncst(a);
      if (u.k !== 'class') return true;
      // Each base that is an instance is tried in turn, a pack expansion last among the pattern's arguments taking
      // the rest: std::get<1> deduces __get_helper's _Tuple_impl<__i, _Head, _Tail...> from tuple's second base.
      // Its bases are known once it is instantiated (14.7.1/6): a tuple named only through a reference so far --
      // `std::get<2>(deque.back())` before anything built one -- has none yet.
      if (!u.cls.complete && u.cls.targs) { try { this.complete(u.cls, u.cls.node); } catch (e) { if (!(e instanceof CxxError)) throw e; } }
      const insts = [u.cls, ...this.allBases(u.cls)].filter((c) => c.targs && c.template?.name === lastPart.name);
      if (!insts.length) return true;
      const expand = !!lastPart.targs.at(-1)?.expand;
      // what is bound already (given explicitly: get<1>'s __i) is checked against each base, not taken as a constant
      const known = Object.assign([...names, ...[...bind.keys()].filter((k) => !names.includes(k))], { packs: names.packs });
      let viable = false;
      for (const inst of insts) {
        if (!expand && lastPart.targs.length > inst.targs.length) continue;
        viable = true;
        const trial = new Map(bind);
        if (this.matchArgList(lastPart.targs, expand ? inst.targs : inst.targs.slice(0, lastPart.targs.length), trial, known)) {
          for (const [k, v] of trial) bind.set(k, v);
          return true;
        }
      }
      return !viable;
    }
    if (st?.k !== 'named' || st.qname.parts.length !== 1 || st.qname.parts[0].targs) return true;
    const n = st.qname.parts[0].name;
    if (!names.includes(n)) return true;
    if (specs.cv?.const) a = T.uncst(a);
    return this.bindOne(bind, n, a);
  }
  /**
   * The partial specialisation of tmpl these arguments select, with its parameters bound, or null.
   * Each candidate's patterns are matched against the arguments (matchArg fixes its parameters from
   * their structure), then checked by substitution: the patterns, its parameters bound, must give
   * the arguments exactly. Of several that match, the most specialised is taken -- the one whose
   * patterns say the most beyond a bare parameter (`const _Tp*` over `_Tp*`), which is what 14.5.4.2's
   * partial ordering decides for the forms the STL uses; two equally specific ones are an ambiguity.
   */
  partialFor(tmpl, args, node) {
    let best = null, bestScore = -Infinity, tie = false;
    for (const p of tmpl.partials ?? []) {
      const names = paramNames(p.params);
      const bind = new Map();
      if (!this.matchArgList(p.patterns, args, bind, names)) continue;
      if (!names.every((n) => bind.has(n))) continue;
      const penv = { scope: p.env.scope, cls: p.env.cls ?? null, bind: new Map([...(p.env.bind ?? []), ...bind]) };
      let same = false;
      try { same = this.templateArgList(p.patterns, penv, node).map(T.mangle).join(',') === args.map(T.mangle).join(','); } catch { same = false; }
      if (!same) continue;
      // A parameter given twice says the two arguments are equal: <tuple>'s __tuple_compare<0, __i, __i, _Tp, _Up>
      // over __tuple_compare<0, __i, __j, _Tp, _Up>.
      const seen = new Map();
      for (const pat of p.patterns) {
        const st = pat.specs?.type;
        const n = pat.expr ? (pat.expr.k === 'id' ? pat.expr.name.parts.at(-1)?.name : null)
          : !pat.expand && !pat.derivs?.length && !pat.specs?.cv?.const && st?.k === 'named' && st.qname.parts.length === 1 && !st.qname.parts[0].targs ? st.qname.parts[0].name : null;
        if (n && names.includes(n)) seen.set(n, (seen.get(n) ?? 0) + 1);
      }
      const score = p.patterns.reduce((s, pat) => s + this.patternScore(pat, names), 0) + [...seen.values()].reduce((s, k) => s + k - 1, 0);
      if (score > bestScore) { best = { ...p, bind }; bestScore = score; tie = false; } else if (score === bestScore) tie = true;
    }
    if (best && tie) this.fail(`${tmpl.name}<${args.map(T.show).join(', ')}>: two partial specialisations match equally`, node);
    return best;
  }
  /**
   * Match a list of template-argument patterns against arguments. A last pattern that is a pack expansion
   * (`_Bn...`, `pair<K, Ts>...`) takes every argument left, each matched alone, and binds each pack it names to
   * the list of what its element matched -- empty when no argument is left.
   */
  matchArgList(pats, args, bind, names) {
    const last = pats.at(-1), fixed = last?.expand ? pats.slice(0, -1) : pats;
    if (last?.expand ? args.length < fixed.length : args.length !== pats.length) return false;
    if (!fixed.every((pat, i) => this.matchArg(pat, args[i], bind, names))) return false;
    if (!last?.expand) return true;
    const packs = [...names.packs ?? []].filter((n) => mentions(last, n));
    const items = new Map(packs.map((n) => [n, []]));
    for (const a of args.slice(fixed.length)) {
      const one = new Map([...bind].filter(([k]) => !items.has(k)));
      if (!this.matchArg(last, a, one, names)) return false;
      for (const [k, v] of one) {
        if (items.has(k)) items.get(k).push(v);
        else if (!this.bindOne(bind, k, v)) return false;
      }
    }
    for (const [k, list] of items) bind.set(k, { k: 'pack', items: list });
    return true;
  }
  /** Match one template-argument pattern (a type-id or an expression) against an argument, binding parameters. */
  matchArg(pat, a, bind, names) {
    if (pat.expr) {
      const e = pat.expr;
      if (e.k === 'id' && e.name.parts.length === 1 && !e.name.global && names.includes(e.name.parts[0].name)) return a.k === 'tvalue' && this.bindOne(bind, e.name.parts[0].name, a);
      return true;                        // a constant: checked by substitution
    }
    if (a.k === 'tvalue') return false;
    return this.matchType(pat.specs, pat.derivs, a, bind, names);
  }
  /** Match a type pattern written `specs derivs` against type a, outermost declarator first. */
  matchType(specs, derivs, a, bind, names) {
    const ds = [...derivs];
    while (ds.length) {
      const d = ds.pop();
      if (d.k === 'ref') { if (a.k !== 'ref' || !!d.rv !== !!a.rv) return false; a = a.to; continue; }
      // T * deduces nothing from a nullptr_t (14.8.2.1): it is no pointer to anything.
      if (d.k === 'ptr') { if (a.k !== 'ptr' || a.nullptrT || !!d.cv?.const !== !!a.c) return false; a = a.to; continue; }
      // An array's bound binds a parameter that names it: <type_traits>' is_array<_Tp[_Size]> (and so std::decay,
      // make_tuple("...")); `_Tp[]` is an array of unknown bound only.
      if (d.k === 'array') {
        if (a.k !== 'array') return false;
        const sz = d.size, q = sz?.k === 'id' && sz.name?.parts?.length === 1 ? sz.name.parts[0].name : null;
        if (!sz) { if (a.n != null) return false; }
        else if (q && names.includes(q)) { if (typeof a.n !== 'number' || !this.bindOne(bind, q, { k: 'tvalue', value: a.n, vtype: T.UINT })) return false; }
        a = a.of; continue;
      }
      // `_Tp _Class::*` (<functional>'s _Maybe_wrap_member_pointer): the class, then the member's type -- a function
      // type for a pointer to a member function, the only kind there is here.
      if (d.k === 'memptr') {
        if (a.k !== 'memptr' || !!d.cv?.const !== !!a.c) return false;
        const q = d.qname.parts;
        if (q.length === 1 && !q[0].targs && names.includes(q[0].name) && !this.bindOne(bind, q[0].name, { k: 'class', cls: a.cls })) return false;
        a = a.to;
        continue;
      }
      if (d.k === 'func') {
        // No function type here is volatile-qualified: `_Mem_fn<_Res (_Class::*)(_ArgTypes...) volatile>` matches none,
        // rather than tying with the unqualified one.
        if (d.cv?.volatile) return false;
        if (a.k !== 'func' || !!d.variadic !== !!a.variadic || !!d.cv?.const !== !!a.thisConst || (d.refq ?? null) !== (a.refq ?? null)) return false;
        const pats = d.params.map((q) => ({ specs: q.specs, derivs: q.decl.derivs, ...(q.decl.pack ? { expand: true } : {}) }));
        if (!this.matchArgList(pats, a.params, bind, names)) return false;
        a = a.ret;
        continue;
      }
      return true;                        // another form: checked by substitution
    }
    // The types here carry no volatile: a pattern that asks for it matches none, rather than every type
    // (<tuple>'s tuple_element<__i, volatile _Tp> tied with tuple_element<__i, tuple<_Head, _Tail...>>).
    if (specs.cv?.volatile) return false;
    if (specs.cv?.const) { if (!a.c) return false; a = T.uncst(a); }
    const st = specs.type;
    if (st?.k !== 'named') return true;
    // `std::pair<_Tp1, _Tp2>` (<utility>'s tuple_element) is matched as `pair<...>` is; a qualifier that depends
    // on a parameter (`_Tp::template rebind<_Up>`) is a non-deduced context, left to substitution.
    const quals = st.qname.parts.slice(0, -1);
    if (quals.length && (quals.some((q) => q.targs || names.includes(q.name)) || !st.qname.parts.at(-1).targs)) return true;
    const part = st.qname.parts.at(-1);
    if (!part.targs) return names.includes(part.name) ? this.bindOne(bind, part.name, a) : true;
    // `pair<_T1, _T2>`, `reverse_iterator<_It>`: an instance of that template, its arguments matched in turn --
    // `_SomePtr<_Tp, _Args...>`, _SomePtr a template template parameter, an instance of any template.
    if (a.k !== 'class' || !a.cls.targs) return false;
    if (names.includes(part.name)) { if (!this.bindOne(bind, part.name, { k: 'ttemplate', tmpl: this.cprefixed(a.cls.template) })) return false; }
    else if (a.cls.template?.name !== part.name) return false;
    if (part.targs.at(-1)?.expand) return this.matchArgList(part.targs, a.cls.targs, bind, names);
    if (part.targs.length > a.cls.targs.length) return false;
    return part.targs.every((q, i) => this.matchArg(q, a.cls.targs[i], bind, names));
  }
  /** How much a pattern says beyond a bare parameter: the measure partialFor orders candidates by. */
  patternScore(pat, names) {
    // An expansion matches any number of arguments: less specialised than any fixed list (14.5.6.2/8).
    if (pat.expand) return -1;
    if (pat.expr) return pat.expr.k === 'id' && names.includes(pat.expr.name.parts.at(-1)?.name) ? 0 : 1;
    let n = pat.derivs.length + (pat.specs.cv?.const ? 1 : 0);
    const st = pat.specs.type;
    if (st?.k === 'named' && st.qname.parts.length === 1) {
      const part = st.qname.parts[0];
      if (part.targs) n += 1 + part.targs.reduce((s, q) => s + this.patternScore(q, names), 0);
      else if (!names.includes(part.name)) n += 1;
    } else n += 1;
    return n;
  }
  /** Bind template parameter n to type a, or check a against what an earlier argument bound. */
  bindOne(bind, n, a) {
    const prior = bind.get(n);
    if (prior?.k === 'pack') return a.k === 'pack' && prior.items.length === a.items.length && prior.items.every((x, i) => T.mangle(x) === T.mangle(a.items[i]));
    if (prior) return prior.k === 'tvalue' ? a.k === 'tvalue' && prior.value === a.value : a.k !== 'tvalue' && T.same(prior, a);
    bind.set(n, a);
    return true;
  }
  /**
   * `template<> const char *name<const char *>() { ... }` (14.7.3): the function this declares stands for the template's
   * instance with those arguments -- found for `name<const char *>()`, which names the template, not the overload
   * it is otherwise. Its arguments given in full, or deduced from its parameters (`template<> int kind(double)`).
   */
  explicitSpecialisation(it, env) {
    const part = it.decl.name.parts[0];
    const set = env.scope.get(part.name);
    if (set?.k !== 'funcs') return;
    // Deduced: matched when an instance is asked for (instantiateFunction), by its type -- deducing here would
    // instantiate the template's declaration too early (<basic_string.h>'s getline<char> before basic_istream exists).
    if (!part.targs) {
      const f = set.list.find((x) => !x.specKey && (x.node === it || x.defNode === it));
      if (!f) return;
      for (const ft of set.templates ?? []) if (!ft.member && (ft.deducedSpecs ??= []).indexOf(f) < 0) ft.deducedSpecs.push(f);
      return;
    }
    let args;
    try { args = this.templateArgList(part.targs, env, it); } catch (e) { if (e instanceof CxxError) return; throw e; }
    const key = args.map(T.mangle).join(',');
    const f = set.list.find((x) => x.specKey === key && (x.node === it || x.defNode === it));
    if (!f) return;
    for (const ft of set.templates ?? []) {
      if (args.length !== ft.params.length || ft.params.some((q) => q.pack)) continue;
      let type;
      try { type = this.declType(ft.ast.specs, ft.ast.decl.derivs, this.instanceEnv(ft, args), ft.ast); } catch (e) { if (e instanceof CxxError) continue; throw e; }
      if (T.same(T.uncst(type.ret), T.uncst(f.type.ret)) && this.sameSignature(type, f.type)) (ft.explicitSpecs ??= new Map()).set(key, f);
    }
  }
  instantiateFunction(ft, args, node) {
    const key = args.map(T.mangle).join(',');
    let f = ft.explicitSpecs?.get(key) ?? ft.instances.get(key);
    if (f) return f;
    const it = ft.ast;
    const env = this.instanceEnv(ft, args);
    const fd = it.decl.derivs[it.decl.derivs.length - 1];
    if (ft.member) {
      // A method, a static function or a constructor of the class, one per set of arguments; static
      // in C as every instance is (each unit makes the ones it uses).
      const { cls, isStatic, isCtor } = ft.member;
      const conv = ft.conv ? this.declType(ft.conv.specs, ft.conv.derivs, env, it) : null;
      const type = isCtor ? this.derive(T.VOID, fd, env, it) : conv ? T.func(conv, [], false, !!fd.cv?.const) : this.declType(it.specs, it.decl.derivs, env, it);
      // Default arguments are the declaration's, which an out-of-line definition does not repeat.
      const dd = (ft.declAst ?? it).decl.derivs;
      const shown = conv ? `operator ${T.show(conv)}` : isCtor ? cls.name : ft.name;
      f = {
        k: 'func', name: ft.name, display: `${cls.name}::${shown}<${args.map(T.show).join(', ')}>`, cls, type, isStatic,
        isCtor, isDtor: false, conv, node: it, params: this.paramInfo(dd[dd.length - 1], env), inline: true, fileStatic: false, fromTemplate: true, targs: args, ft,
      };
      f.cname = `${this.mangleName(ft.name, cls, type, conv)}_I${args.map(T.mangle).join('')}E`;
      ft.instances.set(key, f);
      if (it.k === 'func') this.attachBody(f, it, env);
      return f;
    }
    const type = this.declType(it.specs, it.decl.derivs, env, it);
    const sp = ft.deducedSpecs?.find((g) => T.same(T.uncst(g.type.ret), T.uncst(type.ret)) && this.sameSignature(g.type, type));
    if (sp) { ft.instances.set(key, sp); return sp; }
    const ns = nsOf(ft.env.scope);
    f = {
      k: 'func', name: ft.name, display: `${ft.name}<${args.map(T.show).join(', ')}>`, cls: null, type, isStatic: true, cLink: false,
      node: it, params: this.paramInfo(fd, env), inline: true, fileStatic: it.specs?.storage === 'static' || !!ns?.internal, fromTemplate: true, targs: args, ft,
    };
    // Every unit that uses an instance makes its own; as g++ makes it, a weak external one (isWeak),
    // which another unit may call without the body -- static only if the template itself is.
    f.cname = `${this.mangleName(ft.name, null, type, null, ns)}_I${args.map(T.mangle).join('')}E`;
    ft.instances.set(key, f);
    if (it.k === 'func') this.attachBody(f, it, env);
    return f;
  }

  // ---------------------------------------------------------------- functions
  mangleName(name, cls, type, conv, ns = null) {
    let n;
    if (conv) n = `cv${T.mangle(conv)}`;
    // An operator's name is `operator` and a symbol, or new/delete -- not DOSBox's operator_advance.
    else if (name.startsWith('operator') && (Object.hasOwn(OP_CODE, name.slice(8)) || !/^[A-Za-z0-9_]/.test(name.slice(8)))) n = OP_CODE[name.slice(8)] ?? this.fail(`operator ${name.slice(8)}`);
    else if (cls && name === '<ctor>') n = 'C1';
    else if (cls && name === '<dtor>') n = 'D1';
    else n = `${name.length}${name}`;
    // A parameter's own const is not part of the function's type: f(int) and f(const int) are one.
    const sig = type.params.length ? type.params.map((p) => T.mangle(T.uncst(p))).join('') : 'v';
    return cls ? `_ZN${type.thisConst ? 'K' : ''}${cls.cname.length}${cls.cname}${n}E${sig}${type.variadic ? 'z' : ''}`
      : ns ? `_ZN${ns.cname.length}${ns.cname}${n}E${sig}${type.variadic ? 'z' : ''}`
      : `_Z${n}${sig}${type.variadic ? 'z' : ''}`;
  }

  /** A function declared or defined inside its class. `def` is the definition node, if it has a body. */
  memberFunction(m, cls, cenv, def) {
    const raw = this.lastName(m.decl.name);
    const part = m.decl.name.parts[m.decl.name.parts.length - 1];
    if (m.specs.friend) {
      // A friend is a function of the enclosing namespace, declared (or defined) from in here. Its
      // NAMES are looked up from in here too ([basic.lookup.unqual]/9): SuperTuxKart's RaceManager
      // declares `friend bool operator<(const KartStatus&, const KartStatus&)` on a nested class.
      // That scope gives no `this`, so it is the class's scope with no class.
      let home = cls.scope.parent;
      while (home.cls && home.parent) home = home.parent;
      const outer = { scope: home, cls: null, bind: cenv.bind };
      const lexical = { scope: cenv.scope, cls: null, bind: cenv.bind };
      const f = this.declareFunction(m, outer, { name: raw, typeEnv: lexical });
      if (def) this.attachBody(f, def, lexical);
      return f;
    }
    const isCtor = raw === cls.node.name || raw === cls.template?.name;
    const isDtor = raw.startsWith('~');
    const derivs = m.decl.derivs;
    let type, conv = null;
    if (isCtor || isDtor) type = this.derive(T.VOID, derivs[derivs.length - 1], cenv, m);
    else if (part.conv) {
      conv = this.declType(part.conv.specs, part.conv.derivs, cenv, m);
      type = T.func(conv, [], false, !!derivs[derivs.length - 1].cv?.const);
    } else type = this.declType(m.specs, derivs, cenv, m);
    const name = isCtor ? '<ctor>' : isDtor ? '<dtor>' : raw;
    const isStatic = m.specs.storage === 'static';
    /*
     * `= default` (8.4.2): the member the class would have had implicitly, so the implicit one. A defaulted
     * default constructor is declared, as one the class gets only while it declares no other constructor.
     */
    if (m.defaulted) {
      if (isDtor) return this.implicit(cls, 'dtor');
      if (name === 'operator=') return this.implicit(cls, 'assign');
      if (isCtor && !type.params.length) { const f = this.implicit(cls, 'ctor'); if (!cls.ctors.includes(f)) cls.ctors.push(f); return f; }
      // A defaulted move constructor moves what can be moved (12.8/15): pair(pair&&) = default, a unique_ptr second.
      // It is a constructor overload resolution sees (the implicit copy is a candidate there already).
      if (isCtor && type.params.length === 1 && type.params[0].rv) { const f = this.implicit(cls, 'move'); if (!cls.ctors.includes(f)) cls.ctors.push(f); return f; }
      if (isCtor && type.params.length === 1) return this.implicit(cls, 'copy');
      this.fail(`${cls.name}::${raw}: only a special member function can be defaulted`, m);
    }
    // A redeclaration (a template's members are declared once per instance, never twice).
    let f = cls.methods.find((x) => x.name === name && !!x.conv === !!conv && this.sameSignature(x.type, type) && (!conv || T.same(x.conv, conv)));
    if (!f) {
      f = {
        k: 'func', name, display: `${cls.name}::${raw}`, cls, type, isStatic, isVirtual: !!m.specs.virtual, isCtor, isDtor, conv,
        explicit: !!m.specs.explicit, pure: !!m.pure, cLink: false, inline: true, node: m, deleted: !!m.deleted,
        params: this.paramInfo(derivs[derivs.length - 1], cenv),
      };
      f.cname = this.mangleName(name, cls, type, conv);
      cls.methods.push(f);
      if (isCtor) cls.ctors.push(f);
      else if (isDtor) cls.dtor = f;
      else if (conv) cls.convs.push(f);
      else {
        const set = cls.scope.get(name);
        if (set?.k === 'funcs') set.list.push(f); else cls.scope.set(name, { k: 'funcs', name, list: [f] });
      }
    }
    if (def) this.attachBody(f, def, cenv);
    return f;
  }
  sameSignature(a, b) {
    return a.params.length === b.params.length && a.variadic === b.variadic && !!a.thisConst === !!b.thisConst
      && a.params.every((p, i) => T.same(p, b.params[i], { top: false }));
  }
  paramInfo(fd, env) {
    // A pack's elements are parameters __args0, __args1 ... of the C function; `args...` names them (exprArgs).
    return this.expandParams(fd.params, env, fd).map(({ p, index }) => ({
      name: p.decl.name ? `${index === undefined ? '' : '__'}${this.lastName(p.decl.name)}${index ?? ''}` : null, def: p.def, env, pack: index !== undefined && p.decl.name ? this.lastName(p.decl.name) : undefined,
    }));
  }
  attachBody(f, def, env) {
    f.body = def.body;
    f.inits = def.inits ?? [];
    f.bodyEnv = env;
    f.defNode = def;
    // The definition's parameter names are the ones its body uses.
    const fd = def.decl.derivs[def.decl.derivs.length - 1];
    this.paramInfo(fd, env).forEach((p, i) => {
      const q = f.params[i];
      if (!q) return;
      q.name = p.name ?? q.name;
      q.pack = p.pack;
      if (p.def && !q.def) { q.def = p.def; q.env = env; }
    });
  }

  /** A function declared at namespace scope (or a friend): added to its overload set. */
  declareFunction(it, env, { name = null, typeEnv = env } = {}) {
    name = name ?? this.lastName(it.decl.name);
    const part = it.decl.name.parts[it.decl.name.parts.length - 1];
    if (part.conv) this.fail('a conversion function outside a class', it);
    const type = this.declType(it.specs, it.decl.derivs, typeEnv, it);
    const cLink = !!it.cLink || name === 'main';
    let set = env.scope.get(name);
    // A function named as a class is: the class stays reachable by its tag.
    if (set?.k === 'type' && set.type.k === 'class') env.scope.set(`struct ${name}`, set);
    if (set && set.k !== 'funcs') set = null;
    // An explicit specialisation, `template<> const char *name<const char *>()`, is its own function: two of them may
    // have one type. Its C name is the instance's (instantiateFunction), so a unit declaring it links to the one
    // that defines it.
    let spec = null;
    if (it.template && !it.template.length && part.targs) {
      try { spec = this.templateArgList(part.targs, typeEnv, it); } catch (e) { if (!(e instanceof CxxError)) throw e; }
    }
    const specKey = spec ? spec.map(T.mangle).join(',') : null;
    let f = set?.list.find((x) => this.sameSignature(x.type, type) && (x.specKey ?? null) === specKey);
    if (!f) {
      const fd = it.decl.derivs[it.decl.derivs.length - 1];
      f = {
        k: 'func', name, display: name, cls: null, type, isStatic: true, cLink, node: it, params: this.paramInfo(fd, typeEnv), deleted: !!it.deleted,
        inline: !!it.specs.inline, fileStatic: it.specs.storage === 'static' || !!nsOf(env.scope)?.internal,
      };
      f.cname = cLink ? name : this.mangleName(name, null, type, null, nsOf(env.scope)) + (spec ? `_I${spec.map(T.mangle).join('')}E` : '');
      if (spec) { f.specKey = specKey; f.display = `${name}<${spec.map(T.show).join(', ')}>`; }
      if (set) set.list.push(f); else env.scope.set(name, { k: 'funcs', name, list: [f] });
    } else {
      const fd = it.decl.derivs[it.decl.derivs.length - 1];
      fd.params.forEach((p, i) => { if (p.def && !f.params[i].def) { f.params[i].def = p.def; f.params[i].env = typeEnv; } });
      if (it.specs.inline) f.inline = true;
    }
    return f;
  }

  /**
   * `template<> numpunct<char>::~numpunct();` (14.7.3): the member of that instance is defined apart -- later in the
   * unit, or in another (libstdc++'s numpunct.cc) -- and the class template's own definition of it is not used for
   * it. True when `it` declares such a member of a class template's instance.
   */
  explicitMember(it, env) {
    const q = it.decl.name.parts;
    const ownerName = { parts: q.slice(0, -1), global: it.decl.name.global };
    let owner = null;
    try { owner = this.qualified(ownerName, env, it); } catch (e) { if (!(e instanceof CxxError)) throw e; }
    if (!owner || owner.k === 'namespace') return false;
    const ot = this.namedType(ownerName, env, it);
    if (ot.k !== 'class' || !ot.cls.template) return false;
    this.complete(ot.cls, it);
    const f = this.memberFunction({ ...it, decl: { ...it.decl, name: { parts: [q[q.length - 1]], global: false } }, specs: { ...it.specs, storage: null } }, ot.cls, this.definitionEnv(it.template, ot.cls), null);
    f.explicitSpec = true;
    // A body the class template's definition gave it already is not this member's.
    if (f.body && f.defNode?.template?.length) { f.body = null; f.defNode = null; }
    return true;
  }

  functionDefinition(it, env) {
    const q = it.decl.name.parts;
    // A member function of a class nested in a class template, `basic_string<...>::_Rep::_M_destroy`: kept on the
    // class template with the path to the nested class, for each instance's nested class to find (findTemplateBody).
    if (q.length > 2 && it.template?.length) {
      for (let i = q.length - 3; i >= 0; i--) {
        let owner = null;
        try { owner = this.qualified({ parts: q.slice(0, i + 1).map((p) => ({ name: p.name })), global: it.decl.name.global }, env, it); } catch (e) { if (!(e instanceof CxxError)) throw e; }
        if (owner?.k !== 'template') { if (owner) break; continue; }
        const nestPath = q.slice(i + 1, -1).map((p) => p.name);
        const def = { ...it, nestPath };
        (owner.tmpl.nestedOutOfLine ??= []).push(def);
        for (const cls of this.instances.values()) {
          if (cls.template !== owner.tmpl || !cls.complete || cls.specialised) continue;
          const inner = this.nestedClassAt(cls, nestPath);
          if (inner?.complete) this.outOfLine(def, inner);
        }
        return null;
      }
    }
    if (q.length > 1) {
      // A member defined outside its class: A::f, or a class template's A<T>::f -- or a function of
      // a namespace defined from outside it, N::f.
      const ownerName = q[q.length - 2].name;
      const owner = this.qualified({ parts: q.slice(0, -1).map((p) => ({ name: p.name })), global: it.decl.name.global }, env, it);
      if (owner?.k === 'namespace') {
        const nenv = { scope: owner.ns.scope, cls: null, bind: env.bind };
        const local = { ...it, decl: { ...it.decl, name: { parts: [q[q.length - 1]], global: false } } };
        // A function template of the namespace, defined from outside it: `template<typename T> bool ImGui::CheckboxFlagsT(...)`.
        if (it.template?.length) return this.declareFunctionTemplate(local, nenv);
        return this.functionDefinition(local, nenv);
      }
      const tmpl = owner?.k === 'template' ? owner.tmpl : null;
      if (it.template && tmpl) {
        it.defEnv = env;
        tmpl.outOfLine.push(it);
        for (const cls of this.instances.values()) if (cls.template === tmpl && cls.complete && this.ownsDefinition(cls, it)) this.outOfLine(it, cls);
        return null;
      }
      const ot = this.namedType({ parts: q.slice(0, -1), global: it.decl.name.global }, env, it);
      if (ot.k !== 'class') this.fail(`'${ownerName}' is not a class`, it);
      this.complete(ot.cls, it);
      // A member template's definition: `template<bool noXor> void Screen::decode(...) { ... }`.
      if (it.template?.length) return this.memberTemplateDefinition(it, ot.cls);
      const f = this.outOfLine(it, ot.cls);
      // Not inline: this unit defines it for the whole program.
      if (!it.specs.inline) { f.inline = false; (this.defined ??= []).push(f); }
      return f;
    }
    const f = this.declareFunction(it, env);
    this.attachBody(f, it, env);
    if (!f.inline && !f.fileStatic) (this.defined ??= []).push(f);
    else if (f.fileStatic && !f.inline) (this.defined ??= []).push(f);
    return f;
  }
  /** Give the member of `cls` that this out-of-line definition defines its body. */
  memberTemplateDefinition(it, cls) {
    const raw = this.lastName(it.decl.name);
    const isCtor = raw === cls.node.name || raw === cls.template?.name;
    const list = isCtor ? cls.ctorTemplates : cls.scope.get(raw)?.templates;
    if (!list?.length) this.fail(`${cls.name} declares no member template ${raw}`, it);
    // findTemplateBody replays the out-of-line definitions each time it looks for a body: one seen already is done.
    if (list.some((t) => t.ast === it)) return null;
    const n = it.decl.derivs[it.decl.derivs.length - 1].params.length;
    const cands = list.filter((t) => t.nparams === n && t.params.length === it.template.length);
    // Overloads alike in their counts (basic_string's two _S_construct, input_iterator_tag and
    // forward_iterator_tag) are told apart by their parameter types, template parameters matched by place.
    const ft = cands.length > 1 ? (cands.find((t) => this.sameTemplateSignature(t, it, cls)) ?? cands[0]) : cands[0];
    if (!ft) this.fail(`${cls.name}::${raw}: no member template declared as this one is defined`, it);
    // The definition's parameter names are the ones its body uses; instances made before it get it now.
    // declParams: the names the declaration's parameter types use (_FwdIterator), which a definition may rename
    // (_InIterator in basic_string.tcc); a second definition pass compares against the declaration with them.
    Object.assign(ft, { declAst: ft.declAst ?? ft.ast, declParams: ft.declParams ?? ft.params, ast: it, params: it.template });
    if (it.outerTemplate) ft.env = this.definitionEnv(it.outerTemplate, cls);
    for (const f of ft.instances.values()) if (!f.body) { this.attachBody(f, it, this.instanceEnv(ft, f.targs)); if (f.used) this.use(f); }
    return null;
  }
  /** Whether member template ft, as declared, has the parameter types definition `it` gives, its template parameters by place. */
  sameTemplateSignature(ft, it, cls) {
    const decl = ft.declAst ?? ft.ast;
    const types = (ast, params, scope, bind) => {
      const synth = params.map((p, i) => [p.name, p.value ? { k: 'tvalue', value: `__synth${i}` } : { k: 'prim', name: `__synth${i}` }]);
      const env = { scope, cls, bind: new Map([...(bind ?? []), ...synth]) };
      return ast.decl.derivs[ast.decl.derivs.length - 1].params.map((p) => this.declType(p.specs, p.decl.derivs, env, ast));
    };
    try {
      const a = types(decl, ft.declParams ?? ft.params, ft.env.scope, ft.env.bind), b = types(it, it.template, cls.scope, cls.env?.bind ?? cls.bind);
      return a.length === b.length && a.every((t, i) => T.same(t, b[i]));
    } catch (e) { if (e instanceof CxxError) return false; throw e; }
  }
  /**
   * The partial specialisation (its AST) whose member the out-of-line definition `it` defines, or null for the
   * primary template's: the qualifier's arguments over the definition's own parameters are a partial's patterns
   * over its parameters, the two matched by place -- `template<typename _Res, typename... _ArgTypes>
   * _Res function<_Res(_ArgTypes...)>::operator()(...)` is <functional>'s partial specialisation's.
   */
  definitionSpec(it, tmpl) {
    if (it.ownerSpec !== undefined) return it.ownerSpec;
    const q = it.decl.name.parts, targs = q[q.length - 2]?.targs, header = it.outerTemplate ?? it.template ?? [];
    const key = (pats, params, env) => {
      const synth = params.map((p, i) => {
        const t = p.value ? { k: 'tvalue', value: `__synth${i}` } : { k: 'prim', name: `__synth${i}` };
        return [p.name, p.pack ? { k: 'pack', items: [t] } : t];
      });
      try { return this.templateArgList(pats, { ...env, bind: new Map([...(env.bind ?? []), ...synth]) }, it).map(T.mangle).join(','); }
      catch (e) { if (e instanceof CxxError) return null; throw e; }
    };
    let spec = null;
    if (targs && tmpl.partials?.length && it.defEnv) {
      const mine = key(targs, header, it.defEnv);
      spec = (mine !== null && tmpl.partials.find((p) => key(p.patterns, p.params, p.env) === mine)?.ast) || null;
    }
    return (it.ownerSpec = spec);
  }
  /** Whether instance cls is the class whose member out-of-line definition `it` defines (definitionSpec). */
  ownsDefinition(cls, it) {
    const spec = this.definitionSpec(it, cls.template);
    return spec ? cls.partialAst === spec : !cls.specialised;
  }
  /** The class `path` names inside cls (`['_Rep']`), or null. */
  nestedClassAt(cls, path) {
    for (const name of path) {
      const ent = cls?.scope.get(name);
      cls = ent?.k === 'type' && ent.type.k === 'class' ? ent.type.cls : null;
    }
    return cls;
  }
  /** A nested class's way up to the class template instance it is in, and the names on the way (`['_Rep']`). */
  templateHome(cls) {
    const path = [];
    while (cls && !cls.template && cls.outer) { path.unshift(cls.name); cls = cls.outer; }
    return cls?.template ? { home: cls, path } : null;
  }
  /**
   * The environment a definition outside the class reads its names in: the class's, with the definition's own
   * names for the class template's parameters bound as the instance binds them, by place -- stl_tree.h declares
   * `_Rb_tree<..., _KeyOfValue, ...>` and defines its members under `template<..., typename _KoV, ...>`.
   */
  definitionEnv(header, cls) {
    const up = cls.template ? { home: cls } : this.templateHome(cls);
    // a partial specialisation's instance binds the partial's own parameters
    const own = up?.home.partialAst?.template ?? up?.home.template?.params, hb = up?.home.env?.bind, env = cls.env;
    if (!header?.length || !own || header.every((p, i) => p.name === own[i]?.name)) return env;
    // a partial specialisation's instance binds ITS parameters, which are not the primary's: left as it was
    if (!own.every((o) => !o.name || hb?.has(o.name))) return env;
    const bind = new Map(env.bind ?? []);
    header.forEach((p, i) => { const o = own[i]; if (o?.name && p.name && p.name !== o.name) bind.set(p.name, hb.get(o.name)); });
    return { ...env, bind };
  }
  outOfLine(it, cls) {
    // A member template of a class template, defined outside both: the member template of this instance.
    if (it.outerTemplate) return this.memberTemplateDefinition(it, cls);
    const cenv = this.definitionEnv(it.template, cls);
    const f = this.memberFunction({ ...it, decl: { ...it.decl, name: { parts: [it.decl.name.parts[it.decl.name.parts.length - 1]], global: false } }, specs: { ...it.specs, storage: null } }, cls, cenv, null);
    // An explicit specialisation declared for this instance's member is its definition, not the template's.
    if (f.explicitSpec && it.template?.length) return f;
    // Declared static in the class, it stays static however it is defined.
    this.attachBody(f, it, cenv);
    return f;
  }

  // ---------------------------------------------------------------- variables at file scope
  declaration(it, env) {
    const d = it.decl;
    if (!d.name) return null;                             // `struct X;` and the like
    const isFunc = d.derivs.length && d.derivs[d.derivs.length - 1].k === 'func';
    if (isFunc && it.template && !it.template.length && d.name.parts.length > 1 && this.explicitMember(it, env)) return null;
    if (isFunc) return this.declareFunction(it, env);
    const q = d.name.parts;
    const name = this.lastName(d.name);
    // `template <class T> T *Singleton<T>::_singleton = 0;`: defined for each instance that uses it --
    // and its type means something only in one.
    // (`template<> T *Singleton<T>::_singleton = 0;` -- DECLARE_SINGLETON -- is not that: an explicit
    // specialisation names one instance and is that instance's definition, in this unit alone, used
    // here or not. It is defined below as any static member is.)
    // A member of a class nested in one, `template<...> const T basic_string<...>::_Rep::_S_max_size = ...`: kept
    // on the class template with the path to the nested class, for each instance's nested class to find.
    if (q.length > 1 && it.template?.length) {
      for (let i = q.length - 2; i >= 0; i--) {
        let owner = null;
        try { owner = this.qualified({ parts: q.slice(0, i + 1).map((p) => ({ name: p.name })), global: d.name.global }, env, it); } catch (e) { if (!(e instanceof CxxError)) throw e; }
        if (owner?.k === 'template') { (owner.tmpl.staticDefs ??= []).push({ ...it, defEnv: env, nestPath: q.slice(i + 1, -1).map((p) => p.name) }); return null; }
        if (owner) break;
      }
    }
    if (q.length > 1) {
      // (Its type is the class's declaration's: what follows A::x is read in A's scope, and
      // `const char *Input::_commandKeys[LANGUAGE_COUNT]` names one of Input's enumerators.)
      const owner = this.qualified({ parts: q.slice(0, -1).map((p) => ({ name: p.name })), global: d.name.global }, env, it);
      if (owner?.k === 'namespace') return this.declaration({ ...it, decl: { ...d, name: { parts: [q[q.length - 1]], global: false } } }, { scope: owner.ns.scope, cls: null, bind: env.bind });
      // The definition of a static data member: `int A::count = 0;`
      const ot = this.namedType({ parts: q.slice(0, -1), global: d.name.global }, env, it);
      if (ot.k === 'class') this.complete(ot.cls, it);       // an instance named first here is made now
      const ent = ot.cls.scope.get(name);
      if (!ent || !ent.staticMember) this.fail(`'${name}' is not a static member of ${ot.cls.name}`, it);
      // `static const char *files[];` is completed by its definition, as an extern array is: sizeof
      // reads the completed type from here on (Kyra's ARRAYSIZE(_soundFiles) was 0).
      if (ent.type.k === 'array' && ent.type.n == null) {
        let type = this.declType(it.specs, d.derivs, ot.cls.env, it);
        if (type.k === 'array' && type.n == null && it.init?.k === 'braces') type = T.array(type.of, this.nestBraces(it.init, type).items.length);
        if (type.k === 'array' && type.n == null && it.init?.k === 'str') type = T.array(type.of, this.stringLength(it.init) + 1);
        if (type.k === 'array' && type.n != null) ent.type = type;
      }
      this.defineGlobal(ent, it, ot.cls.env);
      return ent;
    }
    let type = this.declType(it.specs, d.derivs, env, it);
    if (type.k === 'array' && type.n == null && it.init?.k === 'braces') type = T.array(type.of, this.nestBraces(it.init, type).items.length);
    if (type.k === 'array' && type.n == null && it.init?.k === 'str') type = T.array(type.of, this.stringLength(it.init) + 1);
    const cLink = !!it.cLink;
    const prior = env.scope.get(name);
    // A namespace's variable is named after it in C, as its functions are (Itanium's _ZN...E).
    const ns = nsOf(env.scope);
    const cname = ns && !cLink ? `_ZN${ns.cname.length}${ns.cname}${name.length}${name}E` : name;
    // A variable named as a class is: the class stays reachable by its tag, as beside a function.
    if (prior?.k === 'type' && prior.type.k === 'class') env.scope.set(`struct ${name}`, prior);
    const ent = prior?.k === 'var' ? prior : env.scope.set(name, { k: 'var', name, type, cname, global: true, cLink });
    if (prior?.k === 'var' && prior.type.k === 'array' && prior.type.n == null) prior.type = type;
    ent.storage = ns?.internal && it.specs.storage !== 'extern' ? 'static' : it.specs.storage;
    if (type.c && T.isInteger(type) && it.init) this.recordConst(ent, it.init, env);
    if (it.specs.storage === 'extern' && !it.init && !it.ctorArgs) { ent.externOnly = !ent.definedHere; return ent; }
    ent.definedHere = true; ent.externOnly = false;
    this.defineGlobal(ent, it, env);
    return ent;
  }
}

Object.assign(Sema.prototype, exprMethods, stmtMethods);

/** A template's parameters bound to its arguments: a pack takes every argument from its position on. */
function bindParams(params, args) {
  return params.map((p, i) => [p.name, p.pack ? (args[i]?.k === 'pack' ? args[i] : { k: 'pack', items: args.slice(i) }) : args[i]]).filter(([, v]) => v !== undefined);
}
/** A template's parameter names, with the packs among them as `.packs`, for matching (matchArgList). */
function paramNames(params) {
  const names = params.map((q) => q.name);
  names.packs = new Set(params.filter((q) => q.pack).map((q) => q.name));
  return names;
}
/** Does a pattern's tree name `name` anywhere? */
function mentions(ast, name) {
  if (!ast || typeof ast !== 'object') return false;
  if (ast.name === name) return true;
  return Object.entries(ast).some(([k, v]) => k !== 'loc' && mentions(v, name));
}
/**
 * Does a pack expansion's pattern name `name` outside the expansions nested in it? A pack is expanded by the
 * innermost expansion around it (14.5.3/5): in <functional>'s `_Mu<_Bound_args>()(..., declval<tuple<_Args...>&>())...`
 * the outer `...` expands _Bound_args only.
 */
function mentionsUnexpanded(ast, name, root = true) {
  if (!ast || typeof ast !== 'object') return false;
  if (!root && (ast.k === 'expand' || ast.expand === true)) return false;
  if (ast.name === name) return true;
  return Object.entries(ast).some(([k, v]) => k !== 'loc' && mentionsUnexpanded(v, name, false));
}
/** The parameter packs bound in env that a pattern names: [name, { k: 'pack', items }]. */
function packsIn(ast, env) {
  return [...(env.bind ?? [])].filter(([name, v]) => v?.k === 'pack' && mentionsUnexpanded(ast, name));
}
/** Does an expression tree contain a throw-expression? */
function mentionsThrow(ast) {
  if (!ast || typeof ast !== 'object') return false;
  if (ast.k === 'throw') return true;
  return Object.entries(ast).some(([k, v]) => k !== 'loc' && mentionsThrow(v));
}
