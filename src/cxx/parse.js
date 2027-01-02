// parse.js — C++ (the C++03 subset real game code of the late 1990s uses) into an unresolved tree.
//
// The tree is resolved and lowered to C by sema.js. This file decides only SHAPE, and the one thing
// shape cannot be decided without is whether a name is a TYPE: `T(x)` is a construction or a call,
// `A<B>` a template-id or two comparisons, `T * x;` a declaration or a product. So the parser keeps a
// small scope chain of what names a type -- classes, typedefs, enums, template parameters -- and
// nothing else; every other question is sema's.
//
// What is parsed (and what is refused, loudly, rather than half-read):
//   classes and structs with access specifiers, bases (single, multiple or virtual),
//   member functions inline or out of line, constructors with initialiser lists, destructors,
//   virtual functions, static members, friends, nested typedefs and enums, operator overloading
//   including conversion functions, references, default arguments, class templates with their
//   out-of-line members, new/delete (and their [] forms), `this`, C-style and functional casts,
//   `extern "C"` blocks, bool/true/false.
//   namespaces (nested, reopened, anonymous) with using-directives and using-declarations; function
//   templates; template parameters that are values, with defaults; explicit specialisations of class
//   templates; pointers to member functions and .* / ->*; dynamic_cast; declarations as conditions.
//   try/catch/throw and exception specifications (the latter read and dropped); typeid.
//
// Under std c++11 (parseCxx's std11), the part of C++11 Dear ImGui is written in: nullptr; constexpr
// on functions (read as inline); an enumeration's underlying type, and its opaque declaration
// `enum E : int;`; static_assert; the range-based for; lambdas that capture nothing, which are
// functions (sema-expr.js lambda); a braced list as an operand, `push_back({ a, b })` (sema-expr.js
// braceConv); and attributes `[[gnu::artificial]]`, read and dropped as
// __attribute__ is (none of them changes what a program means).
// Toward libstdc++ 4.9 (SuperTuxKart 1.4): decltype (sema.js decltypeOf) and noexcept specifications, kept on the
// function type's suffix. In every mode, g++'s __typeof__ of a type or an expression, attributes after a namespace's
// name, and template parameters with no name.

import { ID, NUM, STR, CHR, PUNCT, EOF } from '../cpp/token.js';

export class CxxError extends Error {
  constructor(msg, tok) {
    super(tok?.loc ? `${tok.loc.file}:${tok.loc.line}: ${msg}` : msg);
    this.tok = tok;
  }
}

const BUILTIN = new Set(['void', 'bool', 'char', 'short', 'int', 'long', 'float', 'double', 'signed',
  'unsigned', '__signed', '__signed__', '_Bool', 'wchar_t', 'char16_t', 'char32_t', '__float128']);
// `restrict` is C99's and no C++ keyword (g++ knows __restrict): Doom 3 names a variable so (RenderSystem_init.cpp)
const CV = new Set(['const', 'volatile', '__const', '__const__', '__volatile', '__volatile__', '__restrict', '__restrict__',
  /*
   * Watcom's memory-model and interrupt qualifiers, accepted and ignored as the C front end does
   * (src/parse/parser.js QUALS): with one flat segment __far and __near describe nothing. __interrupt
   * changes a calling convention that nothing here can invoke a handler through. Abuse's DOS
   * event.c keeps `void (__interrupt __far *old)()`.
   */
  '__far', '_far', '__near', '_near', '__interrupt', '_interrupt', '__loadds', '_loadds', '__saveregs', '_saveregs']);
/* The Watcom ones alone: they may also stand INSIDE a declarator's parentheses, before its `*`. */
const MODEL_QUALS = new Set(['__far', '_far', '__near', '_near', '__interrupt', '_interrupt', '__loadds', '_loadds', '__saveregs', '_saveregs']);
const STORAGE = new Set(['static', 'extern', 'typedef', 'register', 'auto', 'mutable']);
const FUNCSPEC = new Set(['inline', '__inline', '__inline__', 'virtual', 'explicit', 'friend']);
export const KEYWORDS = new Set([...BUILTIN, ...CV, ...STORAGE, ...FUNCSPEC, 'class', 'struct', 'union', 'enum',
  'public', 'private', 'protected', 'operator', 'template', 'typename', 'this', 'new', 'delete',
  'true', 'false', 'sizeof', 'return', 'if', 'else', 'while', 'do', 'for', 'switch', 'case', 'default',
  'break', 'continue', 'goto', 'namespace', 'using', 'try', 'catch', 'throw', 'static_cast',
  'dynamic_cast', 'const_cast', 'reinterpret_cast', 'typeid', '__attribute__', '__extension__', '__thread',
  '__asm__', 'asm', '__typeof__', '__typeof', 'typeof']);
// What C++11 makes a keyword: only under std11, so a C++98 program may still name a variable so.
const KEYWORDS11 = new Set([...KEYWORDS, 'nullptr', 'constexpr', 'static_assert', 'decltype', 'noexcept', 'alignof', 'thread_local']);
const REFUSED = new Set();
/* g++'s type-trait intrinsics, which libstdc++'s <type_traits> is built on: each a compile-time bool over types. */
export const TRAITS = new Set(['__is_trivial', '__is_empty', '__is_pod', '__is_final', '__is_union', '__is_class', '__is_enum',
  '__is_standard_layout', '__is_polymorphic', '__is_literal_type', '__is_abstract', '__is_base_of', '__has_virtual_destructor',
  '__has_trivial_destructor', '__has_trivial_constructor', '__has_trivial_copy', '__has_trivial_assign',
  '__has_nothrow_constructor', '__has_nothrow_copy', '__has_nothrow_assign', '__is_convertible_to']);
const NAMED_CASTS = new Set(['static_cast', 'const_cast', 'reinterpret_cast', 'dynamic_cast']);
const ALT_TOKENS = { and: '&&', or: '||', not: '!', bitand: '&', bitor: '|', xor: '^', compl: '~',
  and_eq: '&=', or_eq: '|=', xor_eq: '^=', not_eq: '!=' };

// Binary operators by precedence, loosest first (assignment, ?: and comma are handled apart).
const BINARY = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'],
  ['+', '-'], ['*', '/', '%']];
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);
// What may follow `operator` as an overloadable operator, longest first.
const OPERATORS = ['new[]', 'delete[]', '->*', '<<=', '>>=', '()', '[]', '->', '++', '--', '<<', '>>', '<=',
  '>=', '==', '!=', '&&', '||', '*=', '/=', '%=', '+=', '-=', '&=', '^=', '|=', '+', '-', '*', '/', '%',
  '^', '&', '|', '~', '!', '=', '<', '>', ',', 'new', 'delete'];

/**
 * A scope of what names are types to the PARSER. `inner` holds the scopes a class or a namespace
 * declared here opens, so that `A::B::c` can be followed; `usings` are the scopes a
 * using-directive (or a namespace's anonymous member) makes visible from here.
 */
class PScope {
  constructor(parent = null, cls = null) { this.parent = parent; this.names = new Map(); this.cls = cls; this.inner = new Map(); this.usings = []; }
  set(name, kind) { this.names.set(name, kind); }
  /** This scope's own entry for name (its using-directives included), or null. */
  own(name, field = 'names', seen = new Set(), viaBase = false, skipBlock = false) {
    let k = this[field].get(name);
    // A typedef's scope found when it is asked for: the class it names may be defined after it.
    if (k?.lazy) { k = k.lazy(); if (k) this[field].set(name, k); else return null; }
    if (k) return k;
    seen.add(this);
    for (const u of this.usings) {
      if (seen.has(u.scope) || (skipBlock && u.block)) continue;
      // Looked up in a base, a class is its members and its bases' (10.2), never the scope it was declared in:
      // locale::facet, defined out of locale, is a base of __numpunct_cache, where `ctype` is still the template
      // and not locale's category constant.
      if (viaBase && u.enclosing) continue;
      // A member function's body sees its class AND what encloses the class: a deep using.
      for (let s = u.scope; s; s = u.deep ? s.parent : null) { const r = s.own(name, field, seen, viaBase || !!u.base); if (r) return r; }
    }
    return null;
  }
  /**
   * A block's using-directive makes its namespace's names visible as if declared in the nearest enclosing
   * namespace (7.3.4/2), so the class of a member function body hides them: STK's `using namespace GUIEngine;`
   * then Screen::getWidget<T>, beside the plain GUIEngine::getWidget.
   */
  find(name, field = 'names') {
    const pending = [];
    const late = () => { for (const u of pending.splice(0)) { const r = u.scope.own(name, field); if (r) return r; } return null; };
    for (let s = this; s; s = s.parent) {
      if (s.isNs && pending.length) { const r = late(); if (r) return r; }
      const k = s.own(name, field, new Set(), false, true);
      if (k) return k;
      for (const u of s.usings) if (u.block) pending.push(u);
    }
    return late();
  }
}

/**
 * Parse a preprocessed token stream. `cLinkage(tok)` says whether a token comes from a header PRISM
 * supplies -- C headers, whose declarations have C linkage as if wrapped in extern "C".
 */
export function parseCxx(tokens, { cLinkage = () => false, gcc3 = false, altTokens = true, std11 = false, msvc = false } = {}) {
  const p = new CxxParser(tokens, cLinkage, altTokens);
  p.gcc3 = gcc3;
  p.std11 = std11;
  p.msvc = msvc;
  p.keywords = std11 ? KEYWORDS11 : KEYWORDS;
  return p.unit();
}

class CxxParser {
  constructor(tokens, cLinkage, altTokens = true) {
    // `::` is not a C punctuator; two adjacent colons with nothing between are one here.
    const ts = [];
    for (const t of tokens) {
      if (t.k === 'pm') continue;
      const last = ts[ts.length - 1];
      if (t.k === PUNCT && t.v === ':' && last && last.k === PUNCT && last.v === ':' && !last.merged && !t.ws) {
        ts[ts.length - 1] = { ...last, v: '::', merged: true };
        continue;
      }
      // C++'s alternative tokens (2.5) are tokens, not <iso646.h>'s macros: `i<iter and z <= lim`
      // (the Benchmarks Game's mandelbrot.gpp-3).
      // Visual C++ reads them so only under /Za, which the programs it built did not use.
      if (altTokens && t.k === ID && Object.hasOwn(ALT_TOKENS, t.v)) { ts.push({ ...t, k: PUNCT, v: ALT_TOKENS[t.v] }); continue; }
      // GNU's other spelling, `__attribute ((__abi_tag__ ("cxx11")))` (libstdc++'s _GLIBCXX_ABI_TAG_CXX11).
      if (t.k === ID && t.v === '__attribute') { ts.push({ ...t, v: '__attribute__' }); continue; }
      ts.push(t);
    }
    this.ts = ts;
    this.i = 0;
    this.cLinkage = cLinkage;
    this.scope = new PScope();
    this.scope.isNs = true;
    this.root = this.scope;
    this.linkage = null;                   // 'C' inside extern "C" { }, 'C++' inside extern "C++" { }, in a C header too
    this.keywords = KEYWORDS;
    this.std11 = false;
  }

  // ---------------------------------------------------------------- tokens
  peek(k = 0) { return this.ts[this.i + k] ?? this.ts[this.ts.length - 1]; }
  next() { return this.ts[this.i++]; }
  get done() { return this.peek().k === EOF; }
  isP(v, k = 0) { const t = this.peek(k); return t.k === PUNCT && t.v === v; }
  isKw(v, k = 0) { const t = this.peek(k); return t.k === ID && t.v === v; }
  eatP(v) { if (this.isP(v)) { this.i++; return true; } return false; }
  eatKw(v) { if (this.isKw(v)) { this.i++; return true; } return false; }
  expectP(v) { if (!this.eatP(v)) this.fail(`expected '${v}' but found '${this.peek().v || 'end of file'}'`); }
  fail(msg, t = this.peek()) { throw new CxxError(msg, t); }
  isIdent(k = 0) { const t = this.peek(k); return t.k === ID && !this.keywords.has(t.v); }
  ident() { if (!this.isIdent()) this.fail(`expected an identifier, found '${this.peek().v}'`); return this.next().v; }
  loc() { return this.peek().loc; }

  /** Is the name at position k a type (class, typedef, enum, template parameter)? */
  typeKind(name) { return this.scope.find(name); }
  isTypeName(k = 0) {
    const r = this.resolvePath(k);
    // `A::~A` and `A::operator=` go on past a type: they name a member of it, not it.
    return !!r && (r.kind === 'type' || r.kind === 'template') && !this.isP('::', r.end);
  }
  /**
   * The (possibly qualified) name starting at token k, followed through the scopes it names:
   * `Common::List<T>::iterator`. { kind, scope, end, names } -- kind of its last name ('type',
   * 'template', 'namespace' or null), the scope that name opens, the index past it, and the names --
   * or null when no name starts there. A name whose qualifier is not a class or namespace this
   * parser knows ends the path.
   */
  resolvePath(k = 0) {
    let j = k, sc = null;
    if (this.isP('::', j) && this.peek(j + 1).k === ID) { sc = this.root; j++; }
    const names = [];
    for (;;) {
      const t = this.peek(j);
      if (t.k !== ID || this.keywords.has(t.v)) return names.length ? null : null;
      names.push(t.v);
      const kind = sc ? sc.own(t.v) : this.scope.find(t.v);
      let inner = sc ? sc.own(t.v, 'inner') : this.scope.find(t.v, 'inner');
      j++;
      if ((kind === 'template' || kind === 'ftemplate') && this.isP('<', j)) {
        const from = j;
        j = this.skipAngles(j);
        // `collate_byname<char>::string_type`: the explicit specialisation's own scope, when there is one.
        inner = this.specScope([t.v, ...this.ts.slice(this.i + from, this.i + j).map((x) => x.v)].join(' ')) ?? inner;
      }
      if (inner && this.isP('::', j) && this.peek(j + 1).k === ID && !this.keywords.has(this.peek(j + 1).v)) { sc = inner; j++; continue; }
      return { kind, scope: inner, end: j, names };
    }
  }
  /** The scope of the explicit specialisation spelt `key` (its tokens, space-separated), or null. */
  specScope(key) {
    for (let s = this.scope; s; s = s.parent) { const sc = s.specScopes?.get(key); if (sc) return sc; }
    return null;
  }
  /** The scope a qualifier (all parts of a qualName but the last) names, or null. */
  scopeOfParts(parts, global = false) {
    let sc = global ? this.root : null;
    for (const p of parts) {
      const inner = (p.specKey && this.specScope(p.specKey)) || (sc ? sc.own(p.name, 'inner') : this.scope.find(p.name, 'inner'));
      if (!inner) return null;
      sc = inner;
    }
    return sc;
  }
  /** Does a type specifier start here? (a declaration, a cast, a sizeof(type)) */
  startsType(k = 0) {
    const t = this.peek(k);
    if (t.k === PUNCT && t.v === '::') return this.isTypeName(k);
    if (t.k !== ID) return false;
    if (BUILTIN.has(t.v) || CV.has(t.v) || ['class', 'struct', 'union', 'enum', 'typename'].includes(t.v)) return true;
    if ((t.v === 'decltype' && this.std11) || t.v === '__decltype') return true;
    if (t.v === '__typeof__' || t.v === '__typeof' || t.v === 'typeof' || t.v === '__underlying_type') return true;
    // A qualified type: A::B where A is a class or a namespace and B a type inside it.
    return this.isTypeName(k);
  }
  /** Index just past a balanced <...> starting at k (which is '<'). */
  skipAngles(k) {
    let depth = 0, j = k;
    for (;;) {
      const t = this.peek(j);
      if (t.k === EOF) return j;
      if (t.k === PUNCT && t.v === '<') depth++;
      else if (t.k === PUNCT && t.v === '>') { depth--; if (depth === 0) return j + 1; }
      // `A<B<T>>`: a `>>` that closes this list and an outer one ends this one AT the token, as closeAngle leaves
      // it -- past it, `isptr<T>>::value` would read as isptr<T>::value.
      else if (t.k === PUNCT && t.v === '>>') { depth -= 2; if (depth === 0) return j + 1; if (depth < 0) return j; }
      else if (t.k === PUNCT && (t.v === ';' || t.v === '{')) return j;
      j++;
    }
  }

  // ---------------------------------------------------------------- translation unit
  unit() {
    const items = [];
    while (!this.done) {
      const it = this.topItem();
      if (it) items.push(...[].concat(it));
    }
    return { k: 'unit', items, auxLines: this.auxLines ?? [] };
  }

  topItem() {
    if (this.eatP(';')) return null;
    if (this.eatKw('__extension__')) return null;
    const t = this.peek();
    if (t.k === PUNCT && t.v === '#') { this.skipPragma(); return null; }
    if (this.isKw('extern') && this.peek(1).k === STR) {
      this.next();
      const lang = this.next().v.replace(/^"|"$/g, '');
      const saved = this.linkage;
      this.linkage = lang === 'C' ? 'C' : 'C++';
      try {
        if (this.eatP('{')) {
          const items = [];
          while (!this.isP('}') && !this.done) { const it = this.topItem(); if (it) items.push(...[].concat(it)); }
          this.expectP('}');
          return items;
        }
        return this.topItem();
      } finally { this.linkage = saved; }
    }
    // C++11 `extern template class allocator<char>;` (14.7.2/2): an instance defined in another unit -- libstdc++'s
    // own, which is not linked here. Read and dropped: the instance is made where it is used, as any other is.
    if (this.std11 && this.isKw('extern') && this.isKw('template', 1)) { this.next(); this.explicitInstantiation(); return []; }
    if (this.isKw('template') && !this.isP('<', 1)) return this.explicitInstantiation();
    if (this.isKw('template')) return this.templateDecl();
    if (this.isKw('namespace')) return this.namespaceDecl();
    // C++11 `inline namespace _V2 { ... }` (7.3.1/8): its members are members of the enclosing namespace too.
    if (this.std11 && this.isKw('inline') && this.isKw('namespace', 1)) { this.next(); return this.namespaceDecl({ inline: true }); }
    if (this.isKw('using')) return this.usingDecl();
    if (this.std11 && this.isKw('static_assert')) return this.staticAssert();
    if (t.k === ID && REFUSED.has(t.v)) this.fail(`C++ '${t.v}' is not supported`);
    return this.declaration({ top: true });
  }

  /**
   * `namespace N { ... }`, reopened as often as a program likes (each opening adds to one scope);
   * `namespace { ... }`, whose names are its unit's alone and visible around it; `namespace A = B;`.
   */
  namespaceDecl({ inline = false } = {}) {
    const loc = this.loc();
    this.next();
    const name = this.isIdent() ? this.ident() : null;
    if (name && this.eatP('=')) {
      const target = this.qualName({ allowOperator: false });
      this.expectP(';');
      const sc = this.scopeOfParts(target.parts, target.global);
      if (sc) { this.scope.inner.set(name, sc); this.scope.set(name, 'namespace'); }
      return { k: 'nsalias', name, target, loc };
    }
    // g++'s `namespace std __attribute__ ((__visibility__ ("default")))` (libstdc++'s _GLIBCXX_VISIBILITY): read and dropped.
    while (this.isKw('__attribute__')) this.skipAttribute();
    const key = name ?? '<anonymous>';
    let ns = this.scope.inner.get(key);
    if (!ns) {
      ns = new PScope(this.scope);
      ns.isNs = true;
      this.scope.inner.set(key, ns);
      if (name) this.scope.set(name, 'namespace');
      if (!name || inline) this.scope.usings.push({ scope: ns, deep: false });
    }
    this.expectP('{');
    const saved = this.scope;
    this.scope = ns;
    const items = [];
    try {
      while (!this.isP('}') && !this.done) { const it = this.topItem(); if (it) items.push(...[].concat(it)); }
    } finally { this.scope = saved; }
    this.expectP('}');
    return { k: 'namespace', name, items, loc, ...(inline ? { inline } : {}) };
  }
  /** C++11 `using X = type-id;` (7.1.3/2), an alias template's too: at `using`. */
  isAliasAhead() { return this.std11 && this.isKw('using') && this.isIdent(1) && this.isP('=', 2); }
  /**
   * `using X = T;`: the same as `typedef T X;`, and made so. Under `template<...>` it is an alias template (14.5.7),
   * which templateDecl enters as a template.
   */
  aliasDecl({ template = null } = {}) {
    const loc = this.loc();
    this.next();
    const name = this.ident();
    this.expectP('=');
    const ty = this.typeId();
    this.expectP(';');
    if (!template) this.scope.set(name, 'type');
    return { k: 'typedef', alias: true, specs: ty.specs, decl: { name: { parts: [{ name }], global: false }, derivs: ty.derivs }, loc };
  }
  /** `using namespace N;` or `using N::name;`, at file, namespace or block scope. */
  usingDecl() {
    if (this.isAliasAhead()) return this.aliasDecl();
    const loc = this.loc();
    this.next();
    if (this.eatKw('namespace')) {
      const q = this.qualName({ allowOperator: false });
      this.expectP(';');
      const sc = this.scopeOfParts(q.parts, q.global);
      if (sc) this.scope.usings.push({ scope: sc, deep: false, ...(this.scope.isNs ? {} : { block: true }) });
      return { k: 'usingns', qname: q, loc };
    }
    this.eatKw('typename');
    const q = this.qualName();
    this.expectP(';');
    // The name is declared here as what it is there: a type stays a type to the parser.
    const sc = this.scopeOfParts(q.parts.slice(0, -1), q.global);
    const last = q.parts[q.parts.length - 1].name;
    if (sc) {
      const kind = sc.own(last), inner = sc.own(last, 'inner');
      if (kind) this.scope.set(last, kind);
      if (inner) this.scope.inner.set(last, inner);
    }
    return { k: 'usingdecl', qname: q, loc };
  }

  // To the end of the line, found by `bol`: the '#' the preprocessor passes on has no location, so
  // comparing line numbers stopped at once and `#pragma mark -` left `mark -` to be parsed.
  skipPragma() {
    this.next();
    const words = [];
    while (!this.done && !this.peek().bol) words.push(this.next().v);
    /*
     * `#pragma aux NAME = "insn" ...`: Watcom's assembly routines are the C front end's to compile
     * (src/asm/pragma-aux.js), so the line is kept and handed on with the lowered C (index.js cxxToC).
     * Abuse's DOS timing.c defines cli() and sti() so, in a unit compiled as C++.
     */
    if (words[0] === 'pragma' && words[1] === 'aux') (this.auxLines ??= []).push(words.join(' '));
    /*
     * `#pragma pack` is acted on, as the C parser acts on it: it is struct layout. ScummVM 0.10.0
     * packs its file structures between common/pack-start.h and pack-end.h with `#pragma pack(1)`
     * and `#pragma pack()`. Each class records the value in force where it is defined, and the
     * lowering writes it around that class's struct -- the structs come out in another order.
     */
    const m = /^pragmapack\((.*)\)$/.exec(words.join(''));
    if (!m) return;
    const arg = m[1];
    this.packStack ??= [];
    const push = /^push(?:,(\d+))?$/.exec(arg);
    if (arg === '') this.pack = null;
    else if (arg === 'pop') { if (this.packStack.length) this.pack = this.packStack.pop(); }
    else if (push) { this.packStack.push(this.pack ?? null); if (push[1]) this.pack = +push[1] || null; }
    else if (/^\d+$/.test(arg)) this.pack = +arg || null;
    else this.fail(`#pragma pack(${arg}) is not understood`);
  }

  // ---------------------------------------------------------------- templates
  /**
   * `template<...>` and what it introduces. A parameter is { name, value, def }: a type (`class T`,
   * `typename T = X`) or a value of an integer type (`int bitFormat`); `template<>` (no parameters)
   * opens an explicit specialisation.
   */
  /**
   * An explicit instantiation (14.7.2): `template class __node_alloc<true,0>;` -- the class's
   * members all made in this unit -- or `template void f<int>(int);`, one function.
   */
  explicitInstantiation() {
    const loc = this.loc();
    this.next();
    if (this.isKw('class') || this.isKw('struct') || this.isKw('union')) {
      this.next();
      while (this.isKw('__attribute__')) this.skipAttribute();
      const qname = this.qualName({ allowOperator: false });
      this.expectP(';');
      return { k: 'instantiate', qname, loc };
    }
    const specs = this.declSpecifiers({ allowNone: true });
    const decl = this.declarator({});
    this.expectP(';');
    return { k: 'instantiate', specs, decl, loc };
  }
  templateDecl(ctx = { top: true }) {
    this.next();
    this.expectP('<');
    const params = [];
    // The parameters' scope is open while they are read: a default may name the ones before it.
    const scope = new PScope(this.scope, this.scope.cls); // in a class, still that class: `template<class T> Instruments(T)` is its constructor
    scope.tparams = true;
    const outer = this.scope;
    this.scope = scope;
    try {
    // A parameter may have no name (`template<bool> struct __truth_type`, 14.1): it still takes an argument.
    const paramName = () => (this.isIdent() ? this.ident() : `__prism_tparam${params.length}`);
    while (!this.isP('>')) {
      // `template<typename, typename...> class _SomePtr`: a template template parameter (14.1), whose argument is a
      // class template. Its own parameter list is not kept: an argument is checked by the instances it makes.
      if (this.isKw('template')) {
        this.next(); this.expectP('<');
        for (let depth = 1; depth;) { const t = this.next(); if (t.k === PUNCT && t.v === '<') depth++; else if (t.k === PUNCT && t.v === '>') depth--; else if (t.k === PUNCT && t.v === '>>') depth -= 2; }
        if (!this.eatKw('class') && !this.eatKw('typename')) this.fail('expected class after a template template parameter\'s list');
        const pack = this.std11 && this.eatP('...');
        const p = { name: paramName(), value: false, tt: true, def: null, ...(pack ? { pack } : {}) };
        scope.set(p.name, 'template');
        if (this.eatP('=')) p.def = { specs: { type: { k: 'named', qname: this.qualName({ allowOperator: false }) } }, derivs: [] };
        params.push(p);
        if (!this.eatP(',')) break;
        continue;
      }
      if (this.eatKw('class') || this.eatKw('typename')) {
        // C++11 `typename... Ts`: a parameter pack, which takes every argument left (14.5.3).
        const pack = this.std11 && this.eatP('...');
        const p = { name: paramName(), value: false, def: null, ...(pack ? { pack } : {}) };
        scope.set(p.name, 'type');
        if (this.eatP('=')) p.def = this.typeId();
        params.push(p);
      } else {
        const specs = this.declSpecifiers({ allowNone: false, inExpr: true });
        // A pointer to a function, `template <void (*fp)(void)>` (AngelScript's aswrappedcall.hpp): its argument a function;
        // or to a member function, `template <void (T::*fp)(void)>`, beside it.
        if (this.isP('(') && (this.isP('*', 1) || this.isMemberPointerAhead(1))) {
          const d = this.declarator({});
          const p = { name: d.name?.parts[0]?.name ?? `__prism_tparam${params.length}`, value: true, specs, ptr: 1, derivs: d.derivs, def: null };
          if (this.eatP('=')) p.def = this.templateValue();
          params.push(p);
          if (!this.eatP(',')) break;
          continue;
        }
        // a pointer (`template<const char **strings>`: Doom 3's argument completion), its argument a global's address
        let ptr = 0;
        while (this.eatP('*')) { ptr++; this.eatKw('const'); }
        // an integer, an enumeration (`template< declType_t type >`, by its name) or a pointer
        if (!ptr && specs.type?.k !== 'builtin' && specs.type?.k !== 'name' && specs.type?.k !== 'named') this.fail(`a template parameter that is a value must be of an integer, enumeration or pointer type (${specs.type?.k})`);
        const pack = this.std11 && this.eatP('...');
        const p = { name: paramName(), value: true, specs, ptr, def: null, ...(pack ? { pack } : {}) };
        if (this.eatP('=')) p.def = this.templateValue();
        params.push(p);
      }
      if (!this.eatP(',')) break;
    }
    } finally { this.scope = outer; }
    this.closeAngle();
    // `template<bool B> template<class I> bool X<B>::f(I)`: a member template of a class template, defined outside
    // both (14.5.2/1). The inner header is the member's; the outer one, kept as outerTemplate, is the class's.
    if (this.isKw('template') && this.isP('<', 1)) {
      const saved = this.scope;
      this.scope = scope;
      try { return this.templateDecl(ctx).map((d) => ({ ...d, outerTemplate: params })); } finally { this.scope = saved; }
    }
    // A class template is a template inside its own body too: `~idList<type>()`.
    if ((this.isKw('class') || this.isKw('struct')) && this.isIdent(1) && (this.isP('{', 2) || this.isP(':', 2) || this.isP(';', 2))) this.scope.set(this.peek(1).v, 'template');
    const saved = this.scope;
    this.scope = scope;
    let decl;
    try { decl = this.declaration({ ...ctx, template: params }); } finally { this.scope = saved; }
    // The class template's name is a template to everyone after it; a function template's, a
    // function that may be called with arguments: `INTERPOLATE<bitFormat>(a, b)`.
    for (const d of [].concat(decl)) {
      if (d.k === 'class' && d.name && !d.specArgs) this.scope.set(d.name, 'template');
      if (d.k === 'typedef' && d.alias) this.scope.set(d.decl.name.parts[0].name, 'template');
      const isFunc = d.decl && d.decl.derivs.length && d.decl.derivs[d.decl.derivs.length - 1].k === 'func';
      // Not a constructor template's: `template <class _Facet> locale(const locale&, _Facet*)` leaves
      // locale the class it is, which the declarations after it still name.
      const ctor = ctx.member && d.decl?.name?.parts[0]?.name === ctx.cls;
      if (params.length && isFunc && !ctor && d.decl.name?.parts.length === 1 && this.scope.names.get(d.decl.name.parts[0].name) !== 'template') this.scope.set(d.decl.name.parts[0].name, 'ftemplate');
      if (ctx.member && isFunc && d.decl.name?.parts.length === 1) (this.memberTemplates ??= new Set()).add(d.decl.name.parts[0].name);
    }
    return [].concat(decl).map((d) => ({ ...d, template: params }));
  }

  /**
   * `<args>` after a template name: each a type-id, or { expr } -- a value, read without the
   * relational operators, so that the '>' closing the list is not taken for one.
   */
  templateArgs() {
    this.expectP('<');
    const args = [];
    while (!this.isP('>') && !this.isP('>>')) {
      const a = this.templateArg();
      // `_Bn...`, `const Ts&...`: a pack expansion, one argument per element of the packs it names (sema.js templateArgList).
      if (this.std11 && this.eatP('...')) a.expand = true;
      args.push(a);
      if (!this.eatP(',')) break;
    }
    this.closeAngle();
    return args;
  }
  /**
   * One template argument. A type-id when it reads as one up to the ',' or '>' that ends it (14.3/2); else an
   * expression, in which every operator but '>' may stand (`_Tp(-1) < _Tp(0)`, `A && !B`): the first '>' outside
   * parentheses closes the list. Before C++11 only what binds tighter than '<' is read, as before.
   */
  templateArg() {
    const ends = () => this.isP(',') || this.isP('>') || this.isP('>>') || this.isP('...');
    if (this.startsType()) {
      const at = this.i, saved = this.scope;
      try { const t = this.typeId(); if (ends() || !this.std11) return t; } catch (e) { if (!(e instanceof CxxError) || !this.std11) throw e; }
      this.i = at; this.scope = saved;
    }
    return { expr: this.templateValue() };
  }
  /**
   * A value inside a template's angle brackets -- an argument, or a parameter's default: any conditional
   * expression but for an unparenthesised `>` (14.2/3), so `_From::value == _To::value` and `__w < N` are
   * read whole. Before C++11 the shift level and above, as it always was here.
   */
  templateValue() {
    if (!this.std11) return this.binary(7);
    const outer = this.noGreater;
    this.noGreater = true;
    try { return this.conditional(); } finally { this.noGreater = outer; }
  }
  /** The '>' closing a template's list; `>>` closes two, so it leaves one behind. */
  closeAngle() {
    if (this.isP('>>')) { this.ts[this.i] = { ...this.ts[this.i], v: '>' }; return; }
    this.expectP('>');
  }

  // ---------------------------------------------------------------- names
  /**
   * A possibly qualified name: `x`, `A::x`, `A<T>::x`, `::x`, `~A`, `A::~A`, `operator+`,
   * `A::operator float *`. Each part is { name, targs }; a conversion function's part has `conv`.
   */
  qualName({ allowOperator = true, member = false } = {}) {
    const parts = [];
    const global = this.eatP('::');
    // The scope each part is looked up in: the one the part before it opened.
    let sc = global ? this.root : null;
    let opaque = false;    // the qualifier before this part opened no scope this parser knows
    const kindOf = (n) => { const k = sc ? sc.own(n) : this.scope.find(n); return k === 'ftemplate' ? 'template' : k; };
    for (;;) {
      const part = {};
      if (this.eatP('~')) { part.name = `~${this.ident()}`; if (this.isP('<') && (kindOf(part.name.slice(1)) === 'template' || this.isTemplate(part.name.slice(1)))) this.templateArgs(); }
      else if (allowOperator && this.isKw('operator')) {
        this.next();
        const op = this.operatorName();
        if (typeof op === 'string') part.name = `operator${op}`;
        else { part.name = 'operator conv'; part.conv = op; }
      } else {
        // `_Alloc::template rebind<_Tp>` (14.2p4): after `::` of a dependent qualifier, the keyword says
        // the name is a template, so the `<` that follows opens its arguments. STLport's _alloc.h.
        // ...and after `.` or `->`: `this->template _M_are_all<_Nb>()` in <bitset>.
        const forced = (parts.length > 0 || member) && this.eatKw('template');
        // g++ before 3.4 needed no keyword: a member of a qualifier whose members it could not see (a
        // template parameter's) followed by `<` was a template-id. STLport 4.6.2 writes for those
        // compilers (config/stl_gcc.h defines _STLP_NO_MEMBER_TEMPLATE_KEYWORD): `_Alloc:: rebind<_Tp>`.
        const guessed = this.gcc3 && opaque && this.isIdent() && this.isP('<', 1);
        part.name = this.ident();
        // After `.` or `->` the object's class is not known here: a member function template seen in
        // some class, then `<...>(`, is read as its arguments (`sc.pixel<2>(6)`).
        if (this.isP('<') && (forced || guessed || kindOf(part.name) === 'template' || (member && this.memberTemplates?.has(part.name) && this.isP('(', this.skipAngles(0))))) {
          const at = this.i;
          part.targs = this.templateArgs();
          // Its spelling, the key an explicit specialisation's scope is kept under (specScope).
          part.specKey = [part.name, ...this.ts.slice(at, this.i).map((t) => t.v)].join(' ');
        }
      }
      parts.push(part);
      if (this.isP('::') && (this.peek(1).k === ID || this.isP('~', 1))) {
        this.next();
        const inner = (part.specKey && this.specScope(part.specKey)) || (sc ? sc.own(part.name, 'inner') : this.scope.find(part.name, 'inner'));
        opaque = !inner;
        sc = inner ?? sc;
        continue;
      }
      break;
    }
    return { parts, global };
  }
  isTemplate(name) { const k = this.typeKind(name); return k === 'template' || k === 'ftemplate'; }

  operatorName() {
    for (const op of OPERATORS) {
      if (op === 'new[]' || op === 'delete[]') {
        if (this.isKw(op.slice(0, -2)) && this.isP('[', 1) && this.isP(']', 2)) { this.i += 3; return op; }
        continue;
      }
      if (op === 'new' || op === 'delete') { if (this.eatKw(op)) return op; continue; }
      if (op === '()') { if (this.isP('(') && this.isP(')', 1)) { this.i += 2; return op; } continue; }
      if (op === '[]') { if (this.isP('[') && this.isP(']', 1)) { this.i += 2; return op; } continue; }
      if (this.isP(op)) { this.next(); return op; }
    }
    // A conversion function: operator <type-specifiers> <ptr-operators>. Its type is never a
    // constructor's declarator, though `operator auto_ptr<_Tp1>()` in auto_ptr has that shape.
    const specs = this.declSpecifiers({ allowNone: false, inExpr: true });
    const derivs = [];
    for (;;) {
      if (this.eatP('*')) { derivs.push({ k: 'ptr', cv: this.cvList() }); continue; }
      if (this.eatP('&')) { derivs.push({ k: 'ref' }); continue; }
      break;
    }
    return { specs, derivs };
  }

  skipRefRestrict() {
    while (this.peek().k === ID && (this.peek().v === '__restrict' || this.peek().v === '__restrict__')) this.next();
  }

  cvList() {
    const cv = {};
    while (this.peek().k === ID && CV.has(this.peek().v)) {
      const v = this.next().v.replace(/^__|__$/g, '');
      if (v === 'const' || v === 'volatile') cv[v] = true;
    }
    return cv;
  }

  // ---------------------------------------------------------------- declaration specifiers
  /**
   * { storage, inline, virtual, friend, explicit, cv, type } where type is one of
   *   { k:'builtin', words:[...] }  { k:'named', qname }  { k:'class', ... }  { k:'enum', ... }
   */
  declSpecifiers({ allowNone = true, inExpr = false } = {}) {
    const s = { storage: null, inline: false, virtual: false, friend: false, explicit: false, cv: {}, type: null };
    const words = [];
    for (;;) {
      if (this.skipAttributes11()) continue;
      const t = this.peek();
      // `::ns::box<char> c;`: a type named from the global namespace (startsType reads the leading ::).
      if (t.k !== ID && !(t.k === PUNCT && t.v === '::' && !s.type && !words.length && this.isTypeName())) break;
      const v = t.v;
      // C++11 `auto`: a type deduced from the initialiser, or given after the parameters (-> T). No storage class.
      if (v === 'auto' && this.std11) { this.next(); s.type = { k: 'auto', loc: t.loc }; continue; }
      if (STORAGE.has(v)) { this.next(); if (v === 'mutable') s.mutable = true; else if (v !== 'register' && v !== 'auto') s.storage = v; continue; }
      // Thread-local storage, as the C parser reads it (src/parse/parser.js): PRISM's target has one thread, where
      // such an object is an ordinary static one. <mutex> declares `extern __thread void* __once_callable;`.
      if (v === '__thread' || (this.std11 && v === 'thread_local')) { this.next(); continue; }
      if (CV.has(v)) { this.next(); const c = v.replace(/^__|__$/g, ''); if (c === 'const' || c === 'volatile') s.cv[c] = true; continue; }
      if (v === 'inline' || v === '__inline' || v === '__inline__') { this.next(); s.inline = true; continue; }
      // C++11 constexpr: a constexpr function is inline (7.1.5/2), and what it promises a constant
      // expression asks nothing more of this front end. On an object it also means const.
      if (v === 'constexpr' && this.std11) { this.next(); s.inline = true; s.constexpr = true; continue; }
      if (v === 'virtual') { this.next(); s.virtual = true; continue; }
      if (v === 'friend') { this.next(); s.friend = true; continue; }
      if (v === 'explicit') { this.next(); s.explicit = true; continue; }
      if (v === '__extension__') { this.next(); continue; }
      if (v === '__attribute__') { this.skipAttribute(); continue; }
      if (BUILTIN.has(v) && !s.type) { this.next(); words.push(v); continue; }
      if (words.length) break;
      if (s.type) break;
      if (v === 'class' || v === 'struct' || v === 'union') { s.type = this.classSpecifier(); continue; }
      if (v === 'enum') { s.type = this.enumSpecifier(); continue; }
      if (v === 'typename') { this.next(); s.type = { k: 'named', qname: this.qualName({ allowOperator: false }) }; continue; }
      // C++11 decltype(e): the type of an unevaluated expression, which sema decides (7.1.6.2/4).
      if ((v === 'decltype' && this.std11) || v === '__decltype') { const loc = this.loc(); this.next(); this.expectP('('); const e = this.expression(); this.expectP(')'); s.type = { k: 'decltype', e, loc }; continue; }
      // g++'s __underlying_type(E): the integer type an enumeration is stored in (<type_traits> underlying_type).
      if (v === '__underlying_type') { const loc = this.loc(); this.next(); this.expectP('('); s.type = { k: 'underlying', type: this.typeId(), loc }; this.expectP(')'); continue; }
      // g++'s __typeof__(e) or __typeof__(type): the type, never a reference to it.
      if (v === '__typeof__' || v === '__typeof' || v === 'typeof') {
        const loc = this.loc(); this.next(); this.expectP('(');
        // A type-id when the whole operand reads as one, else an expression: `__typeof__(_Tp2() + _Up2())`.
        const at = this.i;
        let type = null;
        if (this.startsType()) { try { type = this.typeId(); } catch (e) { if (!(e instanceof CxxError)) throw e; } if (!this.isP(')')) { type = null; this.i = at; } }
        s.type = type ? { k: 'typeof', type, loc } : { k: 'typeof', e: this.expression(), loc };
        this.expectP(')'); continue;
      }
      if (this.startsType()) {
        // A constructor declaration `A(` / `A::A(` inside its own class is not a type specifier.
        if (!inExpr && this.isConstructorAhead()) break;
        s.type = { k: 'named', qname: this.qualName({ allowOperator: false }) };
        continue;
      }
      break;
    }
    if (words.length) s.type = { k: 'builtin', words };
    if (!s.type && !allowNone) this.fail(`expected a type, found '${this.peek().v}'`);
    return s;
  }

  /** At a type name, is this a constructor's declarator rather than a type? (`A(`, `A::A(`) */
  isConstructorAhead() {
    const t = this.peek();
    const cls = this.scope.cls;
    if (cls && t.v === cls && this.isP('(', 1)) return true;
    // A class template's constructor may be written with its arguments: `List<T>()`.
    if (cls && t.v === cls && this.isP('<', 1) && this.isTemplate(t.v) && this.isP('(', this.skipAngles(1))) return true;
    // Out of line: A::A( or A<T>::A( or N::A::A( -- the last two names equal, then a parameter list.
    const r = this.resolvePath(0);
    if (!r || r.names.length < 2 || !this.isP('(', r.end)) return false;
    return r.names[r.names.length - 1] === r.names[r.names.length - 2];
  }

  /** Past a C++11 attribute-specifier `[[ ... ]]`, if one is here (std11 only); whether one was. */
  skipAttributes11() {
    if (!this.std11 || !this.isP('[') || !this.isP('[', 1)) return false;
    this.next(); this.next();
    let depth = 2;
    while (depth && !this.done) {
      const t = this.next();
      if (t.k === PUNCT && t.v === '[') depth++;
      if (t.k === PUNCT && t.v === ']') depth--;
    }
    return true;
  }
  /** Past `__attribute__((...))`; the names written in it (`packed`, `__packed__` as `packed`). */
  skipAttribute() {
    this.next();
    this.expectP('(');
    let depth = 1;
    const names = [];
    while (depth && !this.done) {
      const t = this.next();
      if (t.k === PUNCT && t.v === '(') depth++;
      if (t.k === PUNCT && t.v === ')') depth--;
      if (t.k === ID && depth === 2) names.push(t.v.replace(/^__(.*)__$/, '$1'));
    }
    return names;
  }

  enumSpecifier() {
    this.next();
    const loc = this.loc();
    // C++11 `enum class errc { ... }` (7.2/2): its enumerators are in its own scope, `errc::address_in_use`.
    const scoped = this.std11 && (this.eatKw('class') || this.eatKw('struct'));
    // An elaborated name may be qualified: `enum video::E_VERTEX_TYPE tp` (Irrlicht's types in SuperTuxKart's glwrap.hpp).
    if (!scoped && ((this.isIdent() && this.isP('::', 1)) || this.isP('::'))) return { k: 'named', qname: this.qualName({ allowOperator: false }), enumRef: true };
    let name = null;
    if (this.isIdent()) name = this.ident();
    if (name) this.scope.set(name, 'type');
    let own = null;
    if (scoped && name) { own = this.scope.inner.get(name) ?? new PScope(this.scope); this.scope.inner.set(name, own); }
    // C++11: `enum E : ImU8 { ... }` lays E out as its underlying type; `enum E : int;` declares it
    // opaque, to be defined later (Dear ImGui forward-declares its key and direction enums so).
    let base = null;
    if (this.std11 && this.isP(':')) { this.next(); base = this.typeId(); }
    if (!this.eatP('{')) {
      if (base || scoped) return { k: 'enum', name, values: null, base, loc, ...(scoped ? { scoped } : {}) };
      return { k: 'named', qname: { parts: [{ name }], global: false }, enumRef: true };
    }
    const values = [];
    while (!this.isP('}')) {
      const n = this.ident();
      // An enumerator hides a type of its name from an enclosing scope: idRegister's FLOAT over windows.h's typedef
      // float FLOAT, so `case FLOAT:` in its member functions is the value.
      if (own) own.set(n, 'var');
      else if (this.scope.find(n) === 'type' && !this.scope.names.has(n)) this.scope.set(n, 'var');
      let e = null;
      if (this.eatP('=')) e = this.assignment();
      values.push({ name: n, e });
      if (!this.eatP(',')) break;
    }
    this.expectP('}');
    return { k: 'enum', name, values, base, loc, ...(scoped ? { scoped } : {}) };
  }

  classSpecifier() {
    const key = this.next().v;
    const loc = this.loc();
    // gcc's packed, before the name or after the body (`struct sPSP { ... } GCC_ATTRIBUTE(packed);`, all
    // of DOSBox's DOS structures): laid out as #pragma pack(1) lays it out.
    let packed = false;
    while (this.isKw('__attribute__')) packed = this.skipAttribute().includes('packed') || packed;
    let name = null, owner = null, ownerScope = null;
    // An elaborated name may be qualified: `friend class Common::Singleton<NewGui>;` -- and so may a
    // nested class defined outside its class: `struct ScummNESFile::Resource { ... };`.
    // ...and a nested class of a class template, `template<...> class basic_ostream<_CharT, _Traits>::sentry { ... }`.
    const templateOwner = () => this.isIdent() && this.isP('<', 1) && this.isTemplate(this.peek().v) && this.isP('::', this.skipAngles(1));
    if ((this.isIdent() && this.isP('::', 1)) || this.isP('::') || templateOwner()) {
      const q = this.qualName({ allowOperator: false });
      if (!this.isP('{') && !this.isP(':')) return { k: 'named', qname: q, elaborated: key };
      owner = { parts: q.parts.slice(0, -1), global: q.global };
      ownerScope = this.scopeOfParts(owner.parts, owner.global);
      if (!ownerScope) this.fail(`a class defined in ${owner.parts.map((p) => p.name).join('::')}, which is not a class`);
      name = q.parts[q.parts.length - 1].name;
    }
    if (!owner && this.isIdent()) name = this.ident();
    // A class named as a function or a variable already is (`struct stat` after `stat()`) is reached by its tag only.
    // `struct X x;` naming a class already known declares nothing: only a definition, a first mention, or
    // `class X;` alone, which declares X here even past an outer X (Queen's `class Graphics;`).
    // C++11's class-virt-specifier, `struct F final { ... }` (9/1): an identifier with a meaning only here.
    const finalAhead = () => this.std11 && this.isIdent() && this.peek().v === 'final' && (this.isP('{', 1) || this.isP(':', 1));
    const defines = this.isP('{') || this.isP(':') || finalAhead() || (this.isP('<') && this.isTemplate(name));
    // A class defined here hides a template of the name from an enclosing scope: std::__detail::_Select1st, a
    // struct, beside the template std::_Select1st.
    const hides = defines && !this.isP('<') && !this.scope.tparams && this.scope.names.get(name) !== 'template';
    if (name && !owner && (!this.isTemplate(name) || hides) && this.scope.names.get(name) !== 'func' && this.scope.names.get(name) !== 'var' && (defines || this.isP(';') || !this.scope.find(name))) {
      // A first mention anywhere else -- `class GenMaterial *Material;` as a member, which .kkrieger's
      // geneffect.hpp relies on for genoverlay.hpp -- declares the class in the nearest enclosing
      // namespace or block, not in the class it is mentioned in ([basic.scope.pdecl]).
      let at = this.scope;
      if (!defines && !this.isP(';')) while (at.cls && at.parent) at = at.parent;
      at.set(name, 'type');
    }
    // An explicit specialisation names its arguments: `template<> struct ColorMasks<565> { ... }`.
    const specAt = this.i;
    const specArgs = name && this.isP('<') && this.isTemplate(name) ? this.templateArgs() : null;
    const specKey = specArgs ? [name, ...this.ts.slice(specAt, this.i).map((t) => t.v)].join(' ') : null;
    const final = finalAhead();
    if (final) this.next();
    if (!this.isP('{') && !this.isP(':')) {
      return { k: 'named', qname: { parts: [{ name }], global: false }, elaborated: key };
    }
    const bases = [];
    let baseScopes = null;
    if (this.eatP(':')) {
      for (;;) {
        let access = key === 'class' ? 'private' : 'public', virt = false;
        for (;;) {
          if (this.eatKw('public')) { access = 'public'; continue; }
          if (this.eatKw('protected')) { access = 'protected'; continue; }
          if (this.eatKw('private')) { access = 'private'; continue; }
          if (this.eatKw('virtual')) { virt = true; continue; }
          break;
        }
        const at = this.i;
        const r = this.resolvePath(0);
        bases.push({ qname: this.qualName({ allowOperator: false }), access, virt });
        // What the base declares is in scope in the derived class: its typedefs name types here too.
        // An explicit specialisation's own scope when the base names one by its arguments: ctype_byname<char>
        // derives from ctype<char>, whose members (ctype_base's mask) the primary template does not have.
        if (r?.scope && this.i - at === r.end) (baseScopes ??= []).push(this.specScope(this.ts.slice(at, this.i).map((t) => t.v).join(' ')) ?? r.scope);
        if (!this.eatP(',')) break;
      }
    }
    this.expectP('{');
    const scope = new PScope(this.scope, name);
    for (const b of baseScopes ?? []) scope.usings.push({ scope: b, deep: false, base: true });
    // Defined outside its class, a nested class still sees that class's names.
    if (ownerScope) { scope.usings.push({ scope: ownerScope, deep: true, enclosing: true }); ownerScope.inner.set(name, scope); }
    else if (name) {
      scope.set(name, this.typeKind(name) === 'template' ? 'template' : 'type');
      // Opened from the scope the class is declared in -- not from a template's parameter list.
      let home = this.scope;
      while (home.tparams && home.parent) home = home.parent;
      // `X<args>::name` read through the template's scope, when no specialisation is spelt as those arguments, sees
      // what the primary AND every specialisation declare: the parser cannot tell which one the arguments pick
      // (<tuple>'s tuple_element<__i, tuple<...>> declares no `type`; only its tuple_element<0, ...> does).
      const held = home.inner.get(name);
      const before = held instanceof PScope ? held : null;   // not a typedef's lazy scope
      if (!specArgs || !held) {
        if (before && before !== scope) scope.usings.push({ scope: before, deep: false });
        home.inner.set(name, scope);
      } else before?.usings.push({ scope, deep: false });
      if (specKey) (home.specScopes ??= new Map()).set(specKey, scope);
    }
    this.declareMemberTypesAhead(scope);
    const saved = this.scope;
    this.scope = scope;
    const members = [];
    let access = key === 'class' ? 'private' : 'public';
    try {
      while (!this.isP('}') && !this.done) {
        if (this.eatP(';')) continue;
        if (this.isP('#')) { this.skipPragma(); continue; }
        if ((this.isKw('public') || this.isKw('private') || this.isKw('protected')) && this.isP(':', 1)) {
          access = this.next().v; this.next(); continue;
        }
        // A member template: a class template inside the class, or a function template member.
        if (this.isKw('template')) { for (const m of this.templateDecl({ member: true, cls: name })) { m.access = access; members.push(m); } continue; }
        if (this.std11 && this.isKw('static_assert')) { members.push(this.staticAssert()); continue; }
        // `using _Base_type::allocate;` (7.3.3): a base's member named in this class; `using X = T;` an alias.
        if (this.isKw('using')) { const m = this.usingDecl(); m.access = access; members.push(m); continue; }
        // The same object, not a copy: a member declared with a class defined in place points at that definition.
        for (const m of [].concat(this.declaration({ member: true, cls: name }))) { m.access = access; members.push(m); }
      }
    } finally { this.scope = saved; }
    this.expectP('}');
    const cLinkage = this.cLinkage(this.ts[this.i - 1]);
    while (this.isKw('__attribute__')) packed = this.skipAttribute().includes('packed') || packed;
    return { k: 'class', key, name, bases, members, loc, cLinkage, pack: packed ? 1 : this.pack ?? null, ...(owner ? { owner } : {}), ...(specArgs ? { specArgs } : {}), ...(final ? { final } : {}) };
  }

  /**
   * A member function's body sees the whole class (9.2/2), the types declared below it too: FTGL's
   * FTList does `head = new Node;` in its constructor and declares `struct Node` at the end. The
   * parser has to know such a name is a type when it reaches it, so the class body is looked over
   * first, at its own level: the names of the classes, unions and enums it declares, and of its
   * typedefs, are entered as types before any member is parsed.
   */
  declareMemberTypesAhead(scope) {
    const ts = this.ts;
    let depth = 0, i = this.i, stmt = [];
    // The class a member declaration defines, when its declarator then takes the same name -- `struct
    // ansi { ... } ansi;` in DOSBox's device_CON: in the class the name is the member, in bodies above it too.
    let defined = null;
    for (; i < ts.length; i++) {
      const t = ts[i];
      if (t.k === PUNCT && t.v === '{') {
        if (depth === 0 && stmt.length) {
          this.typeNameIn(stmt, scope, true);
          const k = stmt.findIndex((x) => x.k === ID && ['struct', 'class', 'union'].includes(x.v));
          // Only a brace that opens the CLASS's body: right after its name, or after a base list. The
          // brace of `class linked_node *first() {...}` (Abuse's linked.hpp) opens a function body, and
          // taking it for a definition made the next `int unlink(linked_node *p);` hide the class.
          const opensClass = k >= 0 && stmt[k + 1]?.k === ID && (stmt.length === k + 2 || (stmt[k + 2]?.k === PUNCT && stmt[k + 2].v === ':'));
          defined = opensClass ? stmt[k + 1].v : null;
        }
        depth++;
        continue;
      }
      if (t.k === PUNCT && t.v === '}') { if (depth === 0) break; depth--; if (depth === 0) stmt = []; continue; }
      if (depth > 0) continue;
      if (t.k === PUNCT && t.v === ';') {
        if (defined && stmt.some((x) => x.k === ID && x.v === defined)) scope.set(defined, 'var');
        defined = null;
        this.typeNameIn(stmt, scope, false); stmt = []; continue;
      }
      stmt.push(t);
    }
  }
  /** The type a member declaration's leading tokens name, if it names one: `struct Node`, `typedef ... X`. */
  typeNameIn(toks, scope, opening) {
    const first = toks.findIndex((t) => t.k === ID && !['public', 'private', 'protected', 'friend', 'static', 'mutable', 'virtual', 'inline'].includes(t.v));
    if (first < 0) return;
    const t0 = toks[first];
    // A member function template, `template <typename T> static void populate(std::vector<T> &v)`: a template to the
    // bodies of the members before it too (SuperTuxKart's Util::createVector calls populate<T>(v, args...)).
    if (t0.v === 'template' && toks[first + 1]?.v === '<') {
      let depth = 0, k = first + 1;
      for (; k < toks.length; k++) {
        const v = toks[k].k === PUNCT ? toks[k].v : null;
        if (v === '<') depth++;
        else if (v === '>') { if (--depth === 0) break; }
        else if (v === '>>') { depth -= 2; if (depth <= 0) break; }
      }
      const rest = toks.slice(k + 1);
      if (rest.some((t) => t.k === ID && ['struct', 'class', 'union', 'typedef', 'using', 'operator'].includes(t.v) && t === rest[0])) return;
      let angles = 0;
      const open = rest.findIndex((t) => {
        if (t.k !== PUNCT) return false;
        if (t.v === '<') angles++; else if (t.v === '>') angles--; else if (t.v === '>>') angles -= 2;
        return t.v === '(' && angles <= 0;
      });
      const n = open > 0 ? rest[open - 1] : null;
      if (n?.k === ID && rest[open - 2]?.v !== '::' && rest[open - 2]?.v !== '~' && n.v !== scope.cls && !scope.names.has(n.v)) scope.set(n.v, 'ftemplate');
      return;
    }
    // A data member over a type of an enclosing scope, for the bodies above it too: Irrlicht's CDynamicMeshBuffer
    // returns `Material` from getMaterial() and declares `video::SMaterial Material;` below it, beside
    // SuperTuxKart's class Material. What the declaration then reads is settled in order, as before.
    if (!opening && !['typedef', 'using', 'friend', 'template', 'operator', 'struct', 'class', 'union', 'enum', 'static_assert'].includes(t0.v)
      && !toks.some((t) => t.k === PUNCT && (t.v === '(' || t.v === '{'))) {
      const end = toks.findIndex((t, k) => k > first && t.k === PUNCT && (t.v === '=' || t.v === '[' || t.v === ':'));
      const upto = end >= 0 ? end : toks.length;
      const n = toks[upto - 1];
      // ...or over a template: Irrlicht's string<T, TAlloc> has `TAlloc allocator;` at its end, std::allocator in sight.
      const k = upto - 1 > first && n?.k === ID && toks[upto - 2]?.v !== '::' ? scope.find(n.v) : null;
      if ((k === 'type' || k === 'template' || k === 'ftemplate') && !scope.names.has(n.v)) scope.set(n.v, 'var');
      return;
    }
    if (['struct', 'class', 'union', 'enum'].includes(t0.v)) {
      const n = toks[first + 1];
      // A definition, a declaration on its own, or a base list: `struct Node {`, `class X;`, `struct Y : Z {`.
      if (n?.k === ID && (opening || toks.length === first + 2 || (toks[first + 2]?.k === PUNCT && toks[first + 2].v === ':'))) {
        if (!scope.names.has(n.v)) scope.set(n.v, 'type');
      }
      return;
    }
    if (t0.v === 'typedef' && !opening) {
      // The declarator's name. A pointer to function or member: the last identifier of the first
      // parenthesised group, `(*X)`, `(T::*X)`. A function type: the identifier before its '('.
      // Otherwise the last identifier before any '[' -- never a parameter's name.
      // ...outside template angle brackets: `typedef ratio<__safe_multiply<(_R1::num / __gcd1), ...>::value, ...> type;`
      // has a group in its arguments, which is an expression.
      let angles = 0;
      const open = toks.findIndex((t, k) => {
        if (k <= first || t.k !== PUNCT) return false;
        if (t.v === '<') angles++;
        else if (t.v === '>') angles = Math.max(0, angles - 1);
        else if (t.v === '>>') angles = Math.max(0, angles - 2);
        return t.v === '(' && angles === 0;
      });
      let n = null;
      if (open >= 0) {
        let depth = 0, close = open;
        for (let k = open; k < toks.length; k++) {
          if (toks[k].k === PUNCT && toks[k].v === '(') depth++;
          else if (toks[k].k === PUNCT && toks[k].v === ')' && --depth === 0) { close = k; break; }
        }
        const group = toks.slice(open + 1, close);
        // A declarator group starts with * or &, or names a class first (`T::*`); a parameter list does not.
        const starts = group[0]?.k === PUNCT ? group[0].v === '*' || group[0].v === '&'
          : group[0]?.k === ID && group[1]?.v === '::' && group.some((t, k) => t.v === '*' && group[k - 1]?.v === '::');
        if (starts) n = [...group].reverse().find((t) => t.k === ID) ?? null;
        else if (toks[open - 1]?.k === ID) n = toks[open - 1];
      } else {
        const bracket = toks.findIndex((t, k) => k > first && t.k === PUNCT && t.v === '[');
        n = [...toks.slice(first + 1, bracket >= 0 ? bracket : toks.length)].reverse().find((t) => t.k === ID) ?? null;
      }
      if (n && !scope.names.has(n.v)) scope.set(n.v, 'type');
    }
  }

  // ---------------------------------------------------------------- declarations
  /**
   * One declaration: a function definition, or specifiers and a comma list of declarators. Returns
   * an array of items; a class or enum defined in the specifiers comes first, as its own item.
   */
  /**
   * A function's name, in the scope it is declared in. A template's stays one after a plain function of its name:
   * <bitset>'s `to_string() const` calls its overload `to_string<char, ...>()`.
   */
  hideAsFunction(name, template) {
    if (template?.length) this.scope.set(name, 'ftemplate');
    else if (this.scope.names.get(name) !== 'ftemplate') this.scope.set(name, 'func');
  }
  declaration({ top = false, member = false, cls = null, template = null } = {}) {
    if (this.isAliasAhead()) return this.aliasDecl({ template });
    const loc = this.loc();
    const cLink = this.linkage ? this.linkage === 'C' : this.cLinkage(this.peek());
    const specs = this.declSpecifiers();
    const out = [];
    if (specs.type && (specs.type.k === 'class' || specs.type.k === 'enum')) {
      out.push(specs.type);
      specs.type = { k: 'named', qname: { parts: [{ name: specs.type.name }], global: false }, defined: specs.type };
    }
    if (this.eatP(';')) {
      // `union { ... };` in a class: an anonymous member, whose members are the class's own.
      if (member && specs.type?.defined && !specs.type.defined.name) out.push({ k: 'decl', specs, decl: { name: null, derivs: [] }, loc, cLink });
      // A bare `class X;` declares the class, to be completed later; `friend class X;` nothing here.
      if (specs.type?.elaborated && !specs.friend) out.push({ k: 'fwdclass', name: specs.type.qname.parts[0].name, key: specs.type.elaborated, loc });
      return out;
    }
    for (;;) {
      const d = this.declarator();
      while (this.isKw('__attribute__')) this.skipAttribute();
      if (this.isKw('__asm__') || this.isKw('asm')) { this.next(); this.expectP('('); while (!this.eatP(')')) this.next(); }
      const isFunc = d.derivs.length && d.derivs[d.derivs.length - 1].k === 'func';
      // A constructor's member initialisers, then a body.
      if (isFunc && (this.isP('{') || this.isP(':'))) {
        // Hiding a type of its name, as a declaration does below -- before the body, which may call it.
        // A function template's name stays one in its own body: populate<T>(v, args...) recurses.
        if (member && specs.storage !== 'typedef' && d.name?.parts.length === 1 && d.name.parts[0].name !== cls) this.hideAsFunction(d.name.parts[0].name, template);
        out.push(this.functionDefinition(specs, d, { loc, cLink, cls, member }));
        return out;
      }
      const item = { k: specs.storage === 'typedef' ? 'typedef' : 'decl', specs, decl: d, loc, cLink };
      // A function hides a class of its name in its scope: `stat(path, &st)` is a call, not a cast. A
      // member function in its class too -- Cube's pool::string(s, l) beside `typedef char string[260]`
      // -- but not a constructor, whose name is the class's.
      if (isFunc && specs.storage !== 'typedef' && d.name?.parts.length === 1 && (!member || d.name.parts[0].name !== cls)) this.hideAsFunction(d.name.parts[0].name, template);
      // So does a variable, in its scope: after Cube's `mitem &mitem = ...;`, `mitem.text` is the variable's.
      // A data member too, over a type of an enclosing scope: in .kkrieger's EngMesh::Job, the member
      // `EngMesh::SVCache SVCache[MAXSVCACHE];` makes `SVCache[i].Init()` in Job's constructor an
      // expression. A type of the class's own scope keeps its name.
      if (!isFunc && specs.storage !== 'typedef' && d.name?.parts.length === 1) {
        const k = this.scope.find(d.name.parts[0].name);
        // A data member is a name of its class's scope whatever the name means NOW: Abuse's dev.c
        // includes dev.hpp, whose dev_controll has a member `pmenu`, before pmenu.hpp declares class
        // pmenu -- and `if (pmenu)` in a member function defined after both is the member.
        // ...and over the class its own declaration defines: DOSBox's device_CON has `struct ansi { ... } ansi;`.
        const ownName = specs.type?.k === 'class' ? specs.type.name : specs.type?.k === 'named' && specs.type.qname.parts.length === 1 ? specs.type.qname.parts[0].name : null;
        const ownClass = ownName === d.name.parts[0].name;
        // A variable first named here is recorded as one: a class of its name defined after it (<time.h>'s
        // `long timezone`, then <sys/time.h>'s `struct timezone`) is reached by its tag only.
        if (member ? (ownClass || !this.scope.names.has(d.name.parts[0].name)) : (k === 'type' || k === 'template' || !k)) this.scope.set(d.name.parts[0].name, 'var');
      }
      if (specs.storage === 'typedef' && d.name) {
        const tname = d.name.parts[d.name.parts.length - 1].name;
        this.scope.set(tname, 'type');
        // A typedef of a class opens its scope too: `typedef List<Plugin *> PluginList;` and then
        // `PluginList::iterator`.
        // STLport's `typedef basic_string<char, ...> string;` comes before basic_string is defined: the
        // scope is then looked for from here when string:: is first read.
        if (specs.type?.k === 'named' && !d.derivs.length) {
          const { parts, global } = specs.type.qname;
          const named = this.scopeOfParts(parts, global);
          if (named) this.scope.inner.set(tname, named);
          else {
            const at = this.scope;
            // (busy: `typedef X X;` finds itself while it resolves -- no scope from there)
            let busy = false;
            this.scope.inner.set(tname, { lazy: () => {
              if (busy) return null;
              busy = true;
              const saved = this.scope; this.scope = at;
              try { return this.scopeOfParts(parts, global); } finally { this.scope = saved; busy = false; }
            } });
          }
        }
      }
      if (isFunc && this.eatP('=')) {
        // `= 0`: a pure virtual function. C++11's `= default` and `= delete` (8.4.2, 8.4.3).
        const z = this.next();
        if (this.std11 && z.v === 'default') item.defaulted = true;
        else if (this.std11 && z.v === 'delete') item.deleted = true;
        else if (z.v !== '0') this.fail('expected 0 after = in a function declaration');
        else item.pure = true;
      } else if (this.eatP('=')) {
        item.init = this.isP('{') ? this.braceInit() : this.assignment();
      } else if (this.std11 && this.isP('{') && !isFunc) {
        // C++11 direct-list-initialisation: `const char *args[] { "xdg-open", path, NULL };` (imgui.cpp).
        item.init = this.braceInit();
        item.listInit = true;
} else if (this.isP('(') && !isFunc) {
        // Direct initialisation: `T x(a, b);`
        this.next();
        item.ctorArgs = this.isP(')') ? [] : this.exprList();
        this.expectP(')');
      }
      if (member && this.eatP(':')) item.bits = this.conditional();
      /*
       * `inline thread::_Impl_base::~_Impl_base() = default;` (<thread>): a member defaulted outside its class is
       * defined there, as the implicit one would be -- for a destructor or a default constructor, an empty body,
       * the bases and members being the prologue's and the epilogue's.
       */
      if (item.defaulted && !member && d.name?.parts.length > 1) {
        const last = d.name.parts[d.name.parts.length - 1].name, owner = d.name.parts[d.name.parts.length - 2].name;
        const params = d.derivs[d.derivs.length - 1].params ?? [];
        if (!last.startsWith('~') && !(last === owner && !params.length)) this.fail(`${owner}::${last} defaulted outside its class: only a destructor or a default constructor is`);
        out.push({ k: 'func', specs, decl: d, inits: [], body: { k: 'block', stmts: [], loc }, loc, cLink, inClass: null });
        this.expectP(';');
        return out;
      }
      out.push(item);
      if (this.eatP(',')) continue;
      this.expectP(';');
      return out;
    }
  }

  braceInit() {
    this.expectP('{');
    const items = [];
    while (!this.isP('}')) {
      // GNU C++: `{ .sun_family = AF_UNIX }` (SuperTuxKart's rich_presence.cpp), the members named in their order.
      if (this.isP('.') && this.peek(1).k === ID && this.isP('=', 2)) {
        const loc = this.loc();
        this.next();
        const name = this.next().v;
        this.next();
        items.push({ k: 'designated', name, value: this.isP('{') ? this.braceInit() : this.assignment(), loc });
      } else items.push(this.isP('{') ? this.braceInit() : this.assignment());
      if (!this.eatP(',')) break;
    }
    this.expectP('}');
    return { k: 'braces', items };
  }

  functionDefinition(specs, d, { loc, cLink, cls, member }) {
    // Members of the class named by the qualifier are in scope in the body (A::f's body sees A's
    // nested types); a member defined inside its class already has that scope.
    const q = d.name.parts;
    const owner = q.length > 1 ? q[q.length - 2].name : null;
    const ownerScope = owner ? this.scopeOfParts(q.slice(0, -1), d.name.global) : null;
    const saved = this.scope;
    if (ownerScope) {
      // The body sees the class (or namespace) the name is qualified by, and everything enclosing it.
      const sc = new PScope(this.scope, owner);
      sc.usings.push({ scope: ownerScope, deep: true });
      this.scope = sc;
    }
    // The parameters are names of the body's scope: one named as a type hides it there (Doom 3's
    // NET_IPSocket( const char *net_interface, ... ) beside its typedef struct { ... } net_interface) -- or as a
    // template (STK's `int rect` beside Irrlicht's core::rect, under `using namespace core`).
    const fd = [...d.derivs].reverse().find((x) => x.k === 'func');
    if (fd?.params?.length) {
      const ps = new PScope(this.scope, this.scope.cls);
      for (const p of fd.params) {
        const n = p.decl?.name?.parts?.length === 1 ? p.decl.name.parts[0].name : null;
        const k = n && this.scope.find(n);
        if (k === 'type' || k === 'template' || k === 'ftemplate') ps.set(n, 'var');
      }
      this.scope = ps;
    }
    try {
      const inits = [];
      if (this.eatP(':')) {
        for (;;) {
          const name = this.qualName({ allowOperator: false });
          // C++11 `: __atomic_flag_base{ _S_init(__i) }` (12.6.2/3): the member or base list-initialised.
          if (this.std11 && this.isP('{')) { inits.push({ name, args: [{ ...this.braceInit(), listInit: true }] }); if (!this.eatP(',')) break; continue; }
          this.expectP('(');
          const args = this.isP(')') ? [] : this.exprList();
          this.expectP(')');
          inits.push({ name, args });
          if (!this.eatP(',')) break;
        }
      }
      const body = this.compound();
      return { k: 'func', specs, decl: d, inits, body, loc, cLink, inClass: member ? cls : null };
    } finally { this.scope = saved; }
  }

  /**
   * A declarator: { name (qualName or null), derivs } where derivs apply to the specifiers' type in
   * order -- `int *a[3]` is [ptr, array 3]: the pointer first, then the array of them.
   */
  declarator({ abstract = false } = {}) {
    const ptrs = [];
    let pack = false;
    for (;;) {
      // C++11 `Args&&... args`, `_ArgTypes...`: a function parameter pack (8.3.5/14). One `...` only: in
      // `_ArgTypes......` the second is C's variadic part, which paramList reads.
      if (this.std11 && !pack && this.isP('...')) { this.next(); pack = true; continue; }
      if (this.isMemberPointerAhead(0)) {
        // `Logic::*`: a pointer to a member of the class the qualified name names.
        const q = this.qualName({ allowOperator: false });
        this.expectP('::'); this.expectP('*');
        ptrs.push({ k: 'memptr', qname: q, cv: this.cvList() });
        continue;
      }
      if (this.eatP('*')) { ptrs.push({ k: 'ptr', cv: this.cvList() }); continue; }
      // g++ takes `T & __restrict r` (cxxabi.h's __do_upcast) and drops the qualifier.
      if (this.eatP('&')) { ptrs.push({ k: 'ref' }); this.skipRefRestrict(); continue; }
      if (this.std11 && this.eatP('&&')) { ptrs.push({ k: 'ref', rv: true }); this.skipRefRestrict(); continue; }
      if (this.isKw('__attribute__')) { this.skipAttribute(); continue; }
      if (this.peek().k === ID && MODEL_QUALS.has(this.peek().v)) { this.next(); continue; }   // `(__interrupt __far *f)()`
      break;
    }
    let name = null, inner = null;
    if (this.isP('(') && this.parenIsDeclarator()) {
      this.next();
      inner = this.declarator({ abstract });
      this.expectP(')');
    } else if (this.isIdent() || this.isP('::') || this.isP('~') || this.isKw('operator')) {
      if (!abstract || this.isIdent() || this.isKw('operator')) name = this.qualName();
    }
    // After `A::f` the rest of the declarator is read in A's scope: `idList<type>::Sort( cmp_t * )`.
    const q = name?.parts;
    const ownerScope = q && q.length > 1 ? this.scopeOfParts(q.slice(0, -1), name.global) : null;
    const savedScope = this.scope;
    if (ownerScope) { const sc = new PScope(this.scope, q[q.length - 2].name); sc.usings.push({ scope: ownerScope, deep: true }); this.scope = sc; }
    const suffixes = [];
    try {
    for (;;) {
      if (this.isP('[')) {
        this.next();
        const size = this.isP(']') ? null : this.assignment();
        this.expectP(']');
        suffixes.push({ k: 'array', size });
        continue;
      }
      if (this.isP('(') && (name || inner || abstract) && this.parenIsParams()) {
        const f = this.paramList();
        f.cv = this.cvList();
        // C++11's ref-qualifier, `R(A...) &` / `void f() &&;` (8.3.5): after a parameter list nothing else starts with & or &&.
        if (this.std11 && (this.isP('&') || this.isP('&&'))) f.refq = this.next().v;
        // `throw()` promises nothing is thrown, as `noexcept` and `noexcept(true)` do; `throw(X)` and
        // `noexcept(e)` are kept as what they are -- the noexcept operator (sema-expr.js) reads them.
        if (this.isKw('throw')) { this.next(); this.expectP('('); f.noexcept = this.isP(')'); while (!this.eatP(')')) this.next(); }
        else if (this.std11 && this.isKw('noexcept')) {
          this.next();
          if (this.eatP('(')) { f.noexcept = { e: this.conditional() }; this.expectP(')'); } else f.noexcept = true;
        }
        // C++11 `auto f(A a) -> decltype(a.x)`: the return type after the parameters, which it may name (8.3.5/2).
        if (this.std11 && this.isP('->')) { this.next(); f.trailing = this.typeId(); }
        // C++11's virt-specifiers, `override` and `final` (10.3): identifiers with a meaning only here.
        while (this.std11 && this.isIdent() && (this.peek().v === 'override' || this.peek().v === 'final')) f[this.next().v] = true;
        suffixes.push(f);
        continue;
      }
      // GNU's attribute after the declarator's name: `const __c_locale& __cloc __attribute__ ((__unused__))`.
      if (this.isKw('__attribute__')) { this.skipAttribute(); continue; }
      break;
    }
    } finally { this.scope = savedScope; }
    const derivs = [...ptrs, ...suffixes.reverse(), ...(inner ? inner.derivs : [])];
    return { name: inner ? inner.name : name, derivs, ...(pack ? { pack } : {}) };
  }

  /** At k, `C::*` (or `N::C::*`): the start of a pointer to member. */
  isMemberPointerAhead(k) {
    if (!(this.isIdent(k) || this.isP('::', k))) return false;
    const r = this.resolvePath(k);
    return !!r && (r.kind === 'type' || r.kind === 'template') && this.isP('::', r.end) && this.isP('*', r.end + 1);
  }
  /** `(` opening a nested declarator (`(*fp)(int)`), not a parameter list. */
  parenIsDeclarator() {
    if (this.isMemberPointerAhead(1)) return true;
    // `(__interrupt __far *f)`: Watcom's qualifiers before the `*` still make it a declarator.
    let k = 1;
    while (this.peek(k).k === ID && MODEL_QUALS.has(this.peek(k).v)) k++;
    if (k > 1) return this.isP('*', k) || this.isP('&', k);
    return this.isP('*', 1) || this.isP('&', 1) || (this.isP('(', 1)) || (this.isIdent(1) && !this.isTypeName(1) && this.isP(')', 2) && this.isP('(', 3));
  }
  /** At `(` after a declarator name: a parameter list rather than a direct initialiser `T x(a)`. */
  parenIsParams() {
    if (this.isP(')', 1)) return true;
    if (this.isKw('void', 1) && this.isP(')', 2)) return true;
    if (this.isP('...', 1)) return true;
    if (!this.startsType(1)) return false;
    // A type, then what can open a parameter's declarator. `idVec3( 1, 0, 0 )` as an argument is a
    // temporary, so `mat3_t m( idVec3( 1, 0, 0 ) )` is an object, not a function declaration.
    const j = this.skipTypeSpec(1);
    const t = this.peek(j);
    if (t.k === PUNCT) {
      if ([',', ')', '*', '&', '[', '=', '&&', '...'].includes(t.v)) return true;
      if (t.v === '(') return this.isP('*', j + 1) || this.isP('&', j + 1) || this.isMemberPointerAhead(j + 1);
      return false;
    }
    return t.k === ID;
  }
  /** Index past the type specifier starting at k: cv words, builtin words or one qualified name. */
  skipTypeSpec(k) {
    let j = k, sawType = false;
    for (;;) {
      const t = this.peek(j);
      if (t.k === PUNCT && t.v === '::' && !sawType && this.isTypeName(j)) { j = this.resolvePath(j).end; sawType = true; continue; }
      if (t.k !== ID) return j;
      if (CV.has(t.v) || t.v === 'typename') { j++; continue; }
      if (BUILTIN.has(t.v)) { j++; sawType = true; continue; }
      if (['class', 'struct', 'union', 'enum'].includes(t.v)) {
        // ...and its name, qualified or not: `enum video::E_VERTEX_TYPE tp`.
        j++;
        if (this.isP('::', j)) j++;
        while (this.peek(j).k === ID && this.isP('::', j + 1)) j += 2;
        if (this.peek(j).k === ID) j++;
        sawType = true; continue;
      }
      if (sawType) return j;
      if (this.isTypeName(j)) { j = this.resolvePath(j).end; sawType = true; continue; }
      return j;
    }
  }

  paramList() {
    this.expectP('(');
    const params = [];
    let variadic = false;
    if (this.isKw('void') && this.isP(')', 1)) { this.next(); }
    while (!this.isP(')')) {
      if (this.eatP('...')) { variadic = true; break; }
      const specs = this.declSpecifiers({ allowNone: false });
      const d = this.declarator({ abstract: true });
      let def = null;
      if (this.eatP('=')) def = this.assignment();
      params.push({ specs, decl: d, def });
      if (this.std11 && this.eatP('...')) { variadic = true; break; }    // `_ArgTypes......`: a pack, then C's `...`
      if (!this.eatP(',')) break;
    }
    this.expectP(')');
    return { k: 'func', params, variadic };
  }

  typeId() {
    // A type named where no declaration can be: `A(` here is never A's constructor being declared.
    const specs = this.declSpecifiers({ allowNone: false, inExpr: true });
    const d = this.declarator({ abstract: true });
    // `Args...` in a template argument list: the declarator took the `...`, which makes it a pack expansion.
    return { specs, derivs: d.derivs, ...(d.pack ? { expand: true } : {}) };
  }

  // ---------------------------------------------------------------- statements
  compound() {
    const loc = this.loc();
    this.expectP('{');
    const saved = this.scope;
    this.scope = new PScope(this.scope, saved.cls);
    const stmts = [];
    try {
      while (!this.isP('}') && !this.done) { if (this.isP('#')) { this.skipPragma(); continue; } stmts.push(this.statement()); }
    } finally { this.scope = saved; }
    this.expectP('}');
    return { k: 'block', stmts, loc };
  }

  /**
   * Visual C++'s `__asm { ... }` or `__asm instruction` (src/asm/msvc.js), kept as token lines, one per
   * source line, a `;` and what follows it on its line dropped (MASM's comment). sema.js rewrites the
   * names in it to their C names and hands it to the C front end, which reads it.
   */
  msvcAsm(loc) {
    const kw = this.next();
    const toks = [];
    if (this.eatP('{')) {
      for (let depth = 1; ;) {
        const t = this.next();
        if (t.k === EOF) this.fail('unterminated __asm { block');
        if (t.k === PUNCT && t.v === '{') depth++;
        if (t.k === PUNCT && t.v === '}' && --depth === 0) break;
        toks.push(t);
      }
    } else {
      const line = kw.loc?.line, file = kw.loc?.file;
      while (this.peek().k !== EOF) {
        const t = this.peek();
        if (t.loc?.line !== line || t.loc?.file !== file) break;
        if ((t.k === PUNCT && t.v === '}') || (t.k === ID && t.v === '__asm')) break;
        toks.push(this.next());
      }
    }
    const lines = [];
    let last = null, comment = false;
    for (const t of toks) {
      const at = t.loc ? `${t.loc.file}:${t.loc.line}` : null;
      if (at !== last || !lines.length) { lines.push([]); last = at; comment = false; }
      if (comment) continue;
      if (t.k === PUNCT && t.v === ';') { comment = true; continue; }
      lines.at(-1).push(t);
    }
    return { k: 'msasm', lines: lines.filter((l) => l.length), loc };
  }

  statement() {
    while (this.skipAttributes11()) { /* [[fallthrough]] and the like describe, and change nothing */ }
    const loc = this.loc();
    const t = this.peek();
    if (t.k === PUNCT && t.v === '{') return this.compound();
    if (this.eatP(';')) return { k: 'null', loc };
    if (t.k === ID) {
      switch (t.v) {
        case 'if': {
          this.next(); this.expectP('('); const c = this.condition(); this.expectP(')');
          const a = this.statement(); const b = this.eatKw('else') ? this.statement() : null;
          return { k: 'if', c, a, b, loc };
        }
        case 'while': { this.next(); this.expectP('('); const c = this.condition(); this.expectP(')'); return { k: 'while', c, body: this.statement(), loc }; }
        case 'do': {
          this.next(); const body = this.statement();
          if (!this.eatKw('while')) this.fail('expected while');
          this.expectP('('); const c = this.expression(); this.expectP(')'); this.expectP(';');
          return { k: 'do', c, body, loc };
        }
        case 'for': {
          this.next(); this.expectP('(');
          const saved = this.scope;
          this.scope = new PScope(this.scope, saved.cls);
          try {
            // C++11's range-based for: `for (T &x : range) body` (sema-stmt.js rangefor).
            if (this.std11 && this.startsDeclaration()) {
              const at = this.i;
              const specs = this.declSpecifiers();
              const decl = this.declarator();
              if (this.eatP(':')) {
                const range = this.expression();
                this.expectP(')');
                return { k: 'rangefor', specs, decl, range, body: this.statement(), loc };
              }
              this.i = at;
            }
            let init = null;
            if (!this.isP(';')) {
              if (this.startsDeclaration()) init = { k: 'decl', items: this.declaration(), loc };
              else { init = { k: 'expr', e: this.expression(), loc }; this.expectP(';'); }
            } else this.next();
            const c = this.isP(';') ? null : this.condition(); this.expectP(';');
            const step = this.isP(')') ? null : this.expression(); this.expectP(')');
            return { k: 'for', init, c, step, body: this.statement(), loc };
          } finally { this.scope = saved; }
        }
        case 'switch': { this.next(); this.expectP('('); const c = this.condition(); this.expectP(')'); return { k: 'switch', c, body: this.statement(), loc }; }
        case 'case': { this.next(); const e = this.conditional(); this.expectP(':'); return { k: 'case', e, loc }; }
        case 'default': if (this.isP(':', 1)) { this.next(); this.next(); return { k: 'default', loc }; } break;
        case 'break': this.next(); this.expectP(';'); return { k: 'break', loc };
        case 'continue': this.next(); this.expectP(';'); return { k: 'continue', loc };
        case 'return': { this.next(); const e = this.isP(';') ? null : this.expression(); this.expectP(';'); return { k: 'return', e, loc }; }
        case 'goto': { this.next(); const name = this.ident(); this.expectP(';'); return { k: 'goto', name, loc }; }
        case 'using': return { k: 'using', item: this.usingDecl(), loc };
        case 'static_assert': if (this.std11) return this.staticAssert(); break;
        // try { ... } catch (T x) { ... } catch (...) { ... }  -- lowered in sema-stmt.js.
        case 'try': {
          this.next();
          const body = this.compound(), handlers = [];
          while (this.eatKw('catch')) {
            this.expectP('(');
            let param = null;
            if (!this.eatP('...')) { const specs = this.declSpecifiers({ allowNone: false }); param = { specs, decl: this.declarator({ abstract: true }) }; }
            this.expectP(')');
            handlers.push({ param, body: this.compound(), loc: this.loc() });
          }
          if (!handlers.length) this.fail('a try block with no handler');
          return { k: 'try', body, handlers, loc };
        }
        // Visual C++'s structured exceptions: __try { } __except (filter) { }, or __try { } __finally { }.
        case '__try': {
          if (!this.msvc) break;
          this.next();
          const body = this.compound();
          if (this.eatKw('__finally')) return { k: 'seh', body, fin: this.compound(), loc };
          if (!this.eatKw('__except')) this.fail('a __try with neither __except nor __finally');
          this.expectP('('); const filter = this.expression(); this.expectP(')');
          return { k: 'seh', body, filter, handler: this.compound(), loc };
        }
        case '__leave': if (!this.msvc) break; this.next(); this.expectP(';'); return { k: 'leave', loc };
        // GNU inline assembly, `__asm__ volatile ("tmpl" : "=r"(x) : "r"(y) : "cc");` -- kept for the C
        // front end, which reads it: the template and constraints as written, the operands as C++
        // expressions to lower. FreeType's ftconfig.h has one in a static inline function.
        case '__asm__': case '__asm': case 'asm': {
          if (t.v === '__asm' && !this.isP('(', 1) && !/^_*(volatile|inline|goto)_*$/.test(this.peek(1).v)) return this.msvcAsm(loc);
          this.next();
          const quals = [];
          while (this.peek().k === ID && /^_*(volatile|inline|goto)_*$/.test(this.peek().v)) quals.push(this.next().v);
          this.expectP('(');
          const template = [];
          while (this.peek().k === STR) template.push(this.next().v);
          const sections = [];
          // `"" ::: "memory"` lexes as `::` then `:`: a `::` is two separators, the section between them empty.
          for (;;) {
            if (this.eatP('::')) sections.push([]);
            else if (!this.eatP(':')) break;
            const ops = [];
            sections.push(ops);
            if (this.isP(':') || this.isP('::') || this.isP(')')) continue;
            for (;;) {
              if (sections.length >= 3 || (this.peek().k === STR && !this.isP('(', 1))) ops.push({ clobber: this.next().v });
              else {
                const constraint = this.peek().k === STR ? this.next().v : '""';
                this.expectP('('); const e = this.expression(); this.expectP(')');
                ops.push({ constraint, e });
              }
              if (!this.eatP(',')) break;
            }
          }
          this.expectP(')'); this.expectP(';');
          return { k: 'asm', quals, template, sections, loc };
        }
        default:
          if (REFUSED.has(t.v)) this.fail(`C++ '${t.v}' is not supported`);
      }
      if (this.isIdent() && this.isP(':', 1) && !this.isTypeName()) {
        const name = this.next().v; this.next();
        return { k: 'label', name, s: this.statement(), loc };
      }
    }
    if (this.startsDeclaration()) return { k: 'decl', items: this.declaration(), loc };
    const e = this.expression();
    this.expectP(';');
    return { k: 'expr', e, loc };
  }

  /** A condition: an expression, or a declaration with an initialiser -- `while (uint16 id = *list++)`. */
  condition() {
    if (!this.startsDeclaration()) return this.expression();
    const loc = this.loc();
    const specs = this.declSpecifiers();
    const decl = this.declarator();
    this.expectP('=');
    return { k: 'condDecl', specs, decl, init: this.assignment(), loc };
  }
  /** A declaration statement, as opposed to an expression that starts with a type's name. */
  startsDeclaration() {
    const t = this.peek();
    if (t.k === PUNCT && t.v === '::' && this.isTypeName()) { const j = this.resolvePath(0).end; return !this.isP('(', j) && !this.isP('.', j) && !this.isP('->', j); }
    if (t.k !== ID) return false;
    if (STORAGE.has(t.v) || (CV.has(t.v)) || t.v === 'class' || t.v === 'struct' || t.v === 'union' || t.v === 'enum') return true;
    if (t.v === '__thread' || (this.std11 && t.v === 'thread_local')) return true;
    // `typename iterator_traits<_I>::difference_type __n = 0;` (STLport's _iterator_base.h): a statement that
    // starts with `typename` names a dependent type, and 6.8 settles what follows as a declaration.
    if (t.v === 'typename') return true;
    if (this.std11 && (t.v === 'constexpr' || t.v === 'auto' || t.v === 'static_assert')) return true;
    // `decltype(e) x`: only a declaration starts so (`decltype(e)(x)` would be a cast, which no code here writes).
    if ((t.v === 'decltype' && this.std11) || t.v === '__decltype') return true;
    if (t.v === '__typeof__' || t.v === '__typeof' || t.v === 'typeof') return true;
    // `int(x)` is a cast; `void (*proc)(void)` declares (Doom 3's GLimp_ExtensionPointer)
    if (BUILTIN.has(t.v)) return !this.isP('(', 1) || this.isP('*', 2) || this.isP('&', 2);
    if (!this.startsType()) return false;
    // `T(args).m()` and `T(args);` are expressions; `T x`, `T *x`, `T &x`, `T<U> x`, `A::B x` declare.
    const j = this.resolvePath(0).end;
    // `T (*p)[N]` and `T (&r)` declare: C++ settles that ambiguity for the declaration (6.8).
    if (this.isP('(', j) && (this.isP('*', j + 1) || this.isP('&', j + 1))) return true;
    return !this.isP('(', j) && !this.isP('.', j) && !this.isP('->', j);
  }

  // ---------------------------------------------------------------- expressions
  expression() {
    let e = this.assignment();
    while (this.isP(',')) { this.next(); e = { k: 'comma', a: e, b: this.assignment(), loc: e.loc }; }
    return e;
  }
  exprList() {
    // C++11 `f(args...)`, `T(declval<_Args>()...)`: an argument that is a pack expansion (14.5.3/4).
    const one = () => { const loc = this.loc(), e = this.assignment(); return this.std11 && this.eatP('...') ? { k: 'expand', e, loc } : e; };
    const out = [one()];
    while (this.eatP(',')) out.push(one());
    return out;
  }
  assignment() {
    // `throw e` and the bare `throw` that rethrows are assignment-expressions.
    if (this.isKw('throw')) {
      const loc = this.loc();
      this.next();
      const e = this.isP(';') || this.isP(')') || this.isP(',') || this.isP(':') || this.isP(']') ? null : this.assignment();
      return { k: 'throw', e, loc };
    }
    const a = this.conditional();
    const t = this.peek();
    if (t.k === PUNCT && ASSIGN.has(t.v)) { this.next(); return { k: 'assign', op: t.v, a, b: this.assignment(), loc: t.loc }; }
    return a;
  }
  conditional() {
    const c = this.binary(0);
    if (this.isP('?')) {
      const loc = this.loc(); this.next();
      const a = this.expression(); this.expectP(':');
      return { k: 'cond', c, a, b: this.assignment(), loc };
    }
    return c;
  }
  binary(level) {
    if (level === BINARY.length) return this.pmExpr();
    let a = this.binary(level + 1);
    for (;;) {
      const t = this.peek();
      if (t.k !== PUNCT || !BINARY[level].includes(t.v)) return a;
      if (this.noGreater && (t.v === '>' || t.v === '>>')) return a;
      this.next();
      a = { k: 'bin', op: t.v, a, b: this.binary(level + 1), loc: t.loc };
    }
  }
  /** `obj.*pm` and `ptr->*pm`, which bind tighter than * and looser than a cast. */
  pmExpr() {
    let a = this.unary();
    for (;;) {
      const loc = this.loc();
      if (this.isP('->*')) { this.next(); a = { k: 'pm', obj: a, arrow: true, mp: this.unary(), loc }; continue; }
      if ((this.isP('.') || this.isP('->')) && this.isP('*', 1)) {
        const arrow = this.next().v === '->';
        this.next();
        a = { k: 'pm', obj: a, arrow, mp: this.unary(), loc };
        continue;
      }
      return a;
    }
  }
  unary() {
    const t = this.peek();
    const loc = t.loc;
    if (t.k === PUNCT) {
      if (t.v === '++' || t.v === '--') { this.next(); return { k: 'pre', op: t.v, e: this.unary(), loc }; }
      if (['-', '+', '!', '~', '*', '&'].includes(t.v)) { this.next(); return { k: 'unary', op: t.v, e: this.castExpr(), loc }; }
    }
    // `::new T(...)` and `::delete p`: the global operators, named from the global scope (the '::' is punctuation).
    if (t.k === PUNCT && t.v === '::' && this.isKw('new', 1)) return this.newExpr();
    if (t.k === PUNCT && t.v === '::' && this.isKw('delete', 1)) { this.next(); return this.unary(); }
    if (t.k === ID) {
      if (t.v === 'sizeof') {
        this.next();
        // C++11 sizeof...(Ts): how many elements a parameter pack has.
        if (this.std11 && this.eatP('...')) { this.expectP('('); const name = this.ident(); this.expectP(')'); return { k: 'sizeofpack', name, loc }; }
        // A type-id when it can be one (8.2/2), else an expression: `sizeof(ImDrawList(NULL))` is the size of a
        // temporary, as Dear ImGui's IM_NEW(ImDrawList(NULL)) writes it.
        if (this.isP('(') && this.startsType(1)) {
          const at = this.i, saved = this.scope;
          try { this.next(); const ty = this.typeId(); this.expectP(')'); return { k: 'sizeof', type: ty, loc }; } catch (e) { if (!(e instanceof CxxError)) throw e; this.i = at; this.scope = saved; }
        }
        return { k: 'sizeof', e: this.unary(), loc };
      }
      // g++'s __alignof__ (and C++11's alignof): as sizeof, the C compiler's answer.
      if (t.v === '__alignof__' || t.v === '__alignof' || (t.v === 'alignof' && this.std11)) {
        this.next();
        if (this.isP('(') && this.startsType(1)) {
          const at = this.i, saved = this.scope;
          try { this.next(); const ty = this.typeId(); this.expectP(')'); return { k: 'alignof', type: ty, loc }; } catch (e) { if (!(e instanceof CxxError)) throw e; this.i = at; this.scope = saved; }
        }
        return { k: 'alignof', e: this.unary(), loc };
      }
      if (t.v === 'new' || (t.v === '::' && this.isKw('new', 1))) return this.newExpr();
      if (t.v === 'delete') {
        this.next();
        let array = false;
        if (this.isP('[') && this.isP(']', 1)) { this.i += 2; array = true; }
        return { k: 'delete', array, e: this.castExpr(), loc };
      }
      if (t.v === '__extension__') { this.next(); return this.castExpr(); }
    }
    return this.castExpr();
  }
  castExpr() {
    // An operand that is itself a unary expression: `**p`, `!*p`, `!--n`, `-sizeof x`.
    const t = this.peek();
    if ((t.k === PUNCT && ['++', '--', '-', '+', '!', '~', '*', '&'].includes(t.v)) || (t.k === ID && ['sizeof', 'new', 'delete', '__alignof__', '__alignof', 'alignof'].includes(t.v))) return this.unary();
    if (t.k === PUNCT && t.v === '::' && (this.isKw('new', 1) || this.isKw('delete', 1))) return this.unary();
    if (this.isP('(') && this.startsType(1)) {
      // `(T)e`, unless it is `(T)` followed by nothing castable -- C++ has no compound literals here.
      const save = this.i;
      this.next();
      const ty = this.typeId();
      if (this.eatP(')')) {
        const loc = this.peek().loc;
        return { k: 'cast', type: ty, e: this.unary(), loc };
      }
      this.i = save;
    }
    return this.postfix(this.primary());
  }
  newExpr() {
    const loc = this.loc();
    this.eatP('::');
    this.next();
    let type, place = null;
    // `new (where) T(x)`, placement new: a parenthesised expression list followed by a type. Otherwise
    // the parentheses hold the type itself, `new (T)`.
    if (this.isP('(')) {
      const save = this.i;
      try {
        this.next();
        const where = this.exprList();
        this.expectP(')');
        const t = this.peek();
        // ...or by a parenthesised type-id: `new (memory)(SimpleVec3)(SimpleVec3(a, b, c))` (STK's scriptvec3.cpp).
        if ((t.k === ID && !this.isP('(')) || (this.isP('(') && this.startsType(1))) place = where; else this.i = save;
      } catch { this.i = save; }
    }
    if (this.isP('(')) { this.next(); type = this.typeId(); this.expectP(')'); }
    else {
      const specs = this.declSpecifiers({ allowNone: false, inExpr: true });
      const derivs = [];
      while (this.eatP('*')) derivs.push({ k: 'ptr', cv: this.cvList() });
      type = { specs, derivs };
    }
    let count = null, args = null;
    if (this.eatP('[')) {
      count = this.expression(); this.expectP(']');
      // `new Area[n][MAX_AREAS_NUMBER]`: the other dimensions are the element type's, constants.
      const dims = [];
      while (this.eatP('[')) { dims.push({ k: 'array', size: this.conditional() }); this.expectP(']'); }
      if (dims.length) type = { ...type, derivs: [...type.derivs, ...dims.reverse()] };
    }
    if (this.eatP('(')) { args = this.isP(')') ? [] : this.exprList(); this.expectP(')'); }
    // C++11 `new Info{7}`: the object list-initialised (5.3.4/17), as a declarator's braces are.
    // ...and `new double[1] { x }` (SuperTuxKart's script_track.cpp) the array, its elements from the braces.
    else if (this.std11 && this.isP('{')) args = [{ ...this.braceInit(), listInit: true }];
    return { k: 'new', type, count, args, place, loc };
  }
  postfix(e) {
    for (;;) {
      const t = this.peek();
      if (t.k !== PUNCT) return e;
      const loc = t.loc;
      // Brackets open a place where '>' compares again, as parentheses do (primary).
      const inside = (read) => { const outer = this.noGreater; this.noGreater = false; try { return read(); } finally { this.noGreater = outer; } };
      if (t.v === '(') { this.next(); const args = inside(() => (this.isP(')') ? [] : this.exprList())); this.expectP(')'); e = { k: 'call', fn: e, args, loc }; continue; }
      if (t.v === '[') { this.next(); const idx = inside(() => this.expression()); this.expectP(']'); e = { k: 'index', obj: e, idx, loc }; continue; }
      // `.*` and `->*` are not member accesses: binary() reads them, a level above.
      if ((t.v === '.' || t.v === '->') && this.isP('*', 1)) return e;
      if (t.v === '->*') return e;
      if (t.v === '.' || t.v === '->') {
        this.next();
        e = { k: 'member', obj: e, arrow: t.v === '->', name: this.qualName({ member: true }), loc };
        continue;
      }
      if (t.v === '++' || t.v === '--') { this.next(); e = { k: 'post', op: t.v, e, loc }; continue; }
      return e;
    }
  }
  /**
   * A lambda: `[](int a, int b) { return a < b; }`, `[]() -> int { ... }`, and one that captures
   * variables by name, `[&i]`, `[p]`, or `[this]`, or by a capture-default, `[&]`, `[=, &x]` (sema-expr.js closure).
   */
  lambda() {
    const loc = this.loc();
    this.expectP('[');
    const captures = [];
    let captureDefault = null;
    while (!this.isP(']')) {
      if (!captures.length && !captureDefault && (this.isP('&') || this.isP('=')) && (this.isP(',', 1) || this.isP(']', 1))) {
        captureDefault = this.next().v;
        if (!this.eatP(',')) break;
        continue;
      }
      if (this.isKw('this')) { this.next(); captures.push({ name: 'this', self: true }); if (!this.eatP(',')) break; continue; }
      const byRef = this.eatP('&');
      if (!this.isIdent()) this.fail(`expected a captured variable's name, found '${this.peek().v}'`);
      captures.push({ name: this.next().v, byRef });
      if (!this.eatP(',')) break;
    }
    this.expectP(']');
    const fn = this.isP('(') ? this.paramList() : { k: 'func', params: [], variadic: false };
    const mutable = this.eatKw('mutable');
    let ret = null;
    if (this.eatP('->')) ret = this.typeId();
    const body = this.compound();
    return { k: 'lambda', params: fn.params, variadic: fn.variadic, ret, body, captures, mutable, loc, ...(captureDefault ? { captureDefault } : {}) };
  }
  /** C++11 static_assert( constant-expression , string-literal ) ; -- at namespace, class or block scope. */
  staticAssert() {
    const loc = this.loc();
    this.next();
    this.expectP('(');
    const e = this.conditional();
    const parts = [];
    if (this.eatP(',')) while (this.peek().k === STR) parts.push(this.next().v);
    this.expectP(')');
    this.expectP(';');
    return { k: 'static_assert', e, msg: parts.join(' '), loc };
  }

  primary() {
    const t = this.peek();
    const loc = t.loc;
    if (t.k === NUM) { this.next(); return { k: 'num', v: t.v, loc }; }
    if (t.k === CHR) { this.next(); return { k: 'chr', v: t.v, loc }; }
    if (t.k === STR) {
      const parts = [];
      while (this.peek().k === STR) parts.push(this.next().v);
      return { k: 'str', parts, loc };
    }
    // GNU `({ stmts; e; })`, a statement expression: what gcc's __atomic builtins expand to here (src/compile.js).
    if (t.k === PUNCT && t.v === '(' && this.isP('{', 1)) {
      this.next();
      const outer = this.noGreater; this.noGreater = false;
      let block;
      try { block = this.compound(); } finally { this.noGreater = outer; }
      this.expectP(')');
      return { k: 'stmtexpr', block, loc };
    }
    if (t.k === PUNCT && t.v === '(') {
      // Inside parentheses a '>' is a comparison again, in a template argument too: `(extent<_Tp>::value > 0)`.
      const outer = this.noGreater; this.noGreater = false;
      let e;
      try { this.next(); e = this.expression(); this.expectP(')'); } finally { this.noGreater = outer; }
      return { k: 'paren', e, loc };
    }
    if (t.k === PUNCT && t.v === '[' && this.std11) return this.lambda();
    // C++11 list-initialisation where an operand is: its type is the parameter's, or the assignment's.
    if (t.k === PUNCT && t.v === '{' && this.std11) return { ...this.braceInit(), loc };
    if (t.k === ID) {
      if (t.v === 'this') { this.next(); return { k: 'this', loc }; }
      if (t.v === 'true' || t.v === 'false') { this.next(); return { k: 'bool', v: t.v === 'true', loc }; }
      if (t.v === 'nullptr' && this.std11) { this.next(); return { k: 'nullptr', loc }; }
      // C++11 noexcept(e): whether e can throw, a constant (5.3.7); its operand is not evaluated.
      if (t.v === 'noexcept' && this.std11) {
        this.next(); this.expectP('(');
        const outer = this.noGreater; this.noGreater = false;
        let e;
        try { e = this.expression(); } finally { this.noGreater = outer; }
        this.expectP(')');
        return { k: 'noexceptop', e, loc };
      }
      if (TRAITS.has(t.v) && this.isP('(', 1)) {
        this.next(); this.next();
        const types = [this.typeId()];
        while (this.eatP(',')) types.push(this.typeId());
        this.expectP(')');
        return { k: 'trait', name: t.v, types, loc };
      }
      if (NAMED_CASTS.has(t.v)) {
        this.next(); this.expectP('<'); const type = this.typeId(); this.expectP('>');
        this.expectP('('); const e = this.expression(); this.expectP(')');
        return { k: 'cast', type, e, named: t.v, loc };
      }
      // typeid(type-id) or typeid(expression), told apart as sizeof's operand is.
      if (t.v === 'typeid') {
        this.next(); this.expectP('(');
        if (this.startsType()) { const type = this.typeId(); this.expectP(')'); return { k: 'typeid', type, loc }; }
        const e = this.expression(); this.expectP(')');
        return { k: 'typeid', e, loc };
      }
      if (REFUSED.has(t.v)) this.fail(`C++ '${t.v}' is not supported`);
      // A functional cast or a temporary: `int(x)`, `T(a, b)`, `T()`.
      // In an expression `A(...)` is a temporary even inside A, where a declaration would read a constructor.
      if (BUILTIN.has(t.v) || this.startsType()) {
        const specs = this.declSpecifiers({ allowNone: false, inExpr: true });
        // C++11 `T{a, b}` (5.2.3/3): a temporary list-initialised from the braces.
        if (this.std11 && this.isP('{')) return { k: 'fcast', type: { specs, derivs: [] }, args: [], braces: this.braceInit(), loc };
        if (!this.isP('(')) this.fail('expected ( after a type in an expression');
        this.next();
        const args = this.isP(')') ? [] : this.exprList();
        this.expectP(')');
        return { k: 'fcast', type: { specs, derivs: [] }, args, loc };
      }
      // offsetof( type, member ), through <stddef.h>'s __builtin_offsetof: the member a name, or names joined by '.'
      if (t.v === '__builtin_offsetof') {
        this.next(); this.expectP('(');
        const type = this.typeId();
        this.expectP(',');
        const member = [this.ident()];
        while (this.eatP('.')) member.push(this.ident());
        this.expectP(')');
        return { k: 'offsetof', type, member, loc };
      }
      if (this.isIdent() || this.isP('::') || this.isP('~') || this.isKw('operator')) return { k: 'id', name: this.qualName(), loc };
    }
    if (t.k === PUNCT && t.v === '::') return { k: 'id', name: this.qualName(), loc };
    this.fail(`unexpected '${t.v || 'end of file'}' in an expression`);
  }
}
