// types.js — the C++ front end's types, their identity, their mangling, and their spelling in C.
//
// Layout is NOT computed here. The front end lowers C++ to C text and lets the C compiler lay the
// structs out, so a size is always written `sizeof(struct X)` and never a number: one layout engine,
// the one every C gate already holds to gcc.
//
//   { k:'void' }  { k:'prim', name }  { k:'ptr', to }  { k:'ref', to }  { k:'array', of, n }
//   { k:'func', ret, params:[type], variadic, thisConst }  { k:'class', cls }  { k:'enum', en }
//   { k:'memptr', cls, to }  a pointer to a member function of cls: in C, a pointer to a function
//                         that takes the object first (a virtual one is reached through a thunk)
// Any of them may carry `c: true` (const). A reference never does; its referent may.

/** A C++ name as a C identifier: C99's restrict is a keyword there and none in C++ (Doom 3's bool restrict). */
export const cIdent = (name) => (name === 'restrict' ? 'restrict__' : name);

export const VOID = { k: 'void' };
const prims = new Map();
export const prim = (name) => { let t = prims.get(name); if (!t) prims.set(name, t = { k: 'prim', name }); return t; };
export const INT = prim('int'), UINT = prim('unsigned int'), CHAR = prim('char'), BOOL = prim('bool');
// wchar_t is a type of its own in C++ (3.9.1/5) -- char_traits<wchar_t> is not char_traits<int> -- and
// i386 SysV's signed 32-bit int underneath, which is how C spells it (the MSVC dialect makes it
// unsigned short before the parser sees it).
export const WCHAR = prim('wchar_t');
// C++11's char16_t and char32_t are types of their own too (3.9.1/5), unsigned as uint_least16_t/32_t are.
export const CHAR16 = prim('char16_t'), CHAR32 = prim('char32_t');
export const LONG = prim('long'), ULONG = prim('unsigned long'), FLOAT = prim('float'), DOUBLE = prim('double');
export const ptr = (to) => ({ k: 'ptr', to });
/*
 * std::nullptr_t, nullptr's type (2.14.7): laid out and lowered as a void *, and a type of its own -- to any
 * pointer it converts (4.10), so make_tuple(0u, 0u, nullptr) becomes a tuple<unsigned, unsigned, Material *>,
 * which a tuple<..., void *> cannot.
 */
export const NULLPTR = { k: 'ptr', to: VOID, nullptrT: true };
export const ref = (to) => ({ k: 'ref', to });
/** C++11 `T&&`: a reference that binds rvalues. In C it is a pointer, as every reference is. */
export const rref = (to) => ({ k: 'ref', to, rv: true });
export const array = (of, n) => ({ k: 'array', of, n });
export const func = (ret, params, variadic = false, thisConst = false) => ({ k: 'func', ret, params, variadic, thisConst });
export const cst = (t) => (t.c || t.k === 'ref' ? t : { ...t, c: true });
export const uncst = (t) => (t.c ? (({ c, ...rest }) => rest)(t) : t);

const RANK = { bool: 0, char: 1, 'signed char': 1, 'unsigned char': 1, short: 2, 'unsigned short': 2, int: 3,
  'unsigned int': 3, wchar_t: 3, char16_t: 2, char32_t: 3, long: 4, 'unsigned long': 4, 'long long': 5, 'unsigned long long': 5 };
// g++'s __float128, named by libstdc++'s trait specialisations. C here has no such type: a value of it is never lowered.
const FLOATS = new Set(['float', 'double', 'long double', '__float128']);
export const isFloat = (t) => t.k === 'prim' && FLOATS.has(t.name);
export const isInteger = (t) => (t.k === 'prim' && !FLOATS.has(t.name)) || t.k === 'enum';
export const isArith = (t) => t.k === 'prim' || t.k === 'enum';
export const isClass = (t) => t.k === 'class';
export const isPtr = (t) => t.k === 'ptr';
export const isScalar = (t) => isArith(t) || isPtr(t);
export const isUnsigned = (t) => t.k === 'prim' && (t.name.startsWith('unsigned') || t.name === 'bool' || t.name === 'char16_t' || t.name === 'char32_t');
export const intRank = (t) => (t.k === 'enum' ? 3 : RANK[t.name] ?? 3);

/** Identity, const included at every level unless `top` is false for the outermost. */
export function same(a, b, { top = true } = {}) {
  if (a === b) return true;
  if (a.k !== b.k) return false;
  if (top && !!a.c !== !!b.c) return false;
  switch (a.k) {
    case 'void': return true;
    case 'prim': return a.name === b.name;
    case 'ptr': return !!a.nullptrT === !!b.nullptrT && same(a.to, b.to);
    case 'ref': return !!a.rv === !!b.rv && same(a.to, b.to);
    case 'array': return same(a.of, b.of) && (a.n === b.n || a.n == null || b.n == null);
    case 'class': return a.cls === b.cls;
    case 'enum': return a.en === b.en;
    case 'tvalue': return a.value === b.value;
    case 'pack': return a.items.length === b.items.length && a.items.every((x, i) => same(x, b.items[i]));
    case 'ttemplate': return a.tmpl === b.tmpl;
    case 'memptr': return a.cls === b.cls && same(a.to, b.to);
    case 'func':
      return same(a.ret, b.ret) && a.variadic === b.variadic && !!a.thisConst === !!b.thisConst && (a.refq ?? null) === (b.refq ?? null) && a.params.length === b.params.length
        && a.params.every((p, i) => same(p, b.params[i], { top: false }));
    default: return false;
  }
}

/** The integral promotion of an arithmetic type, and the usual arithmetic conversions of two. */
export function promote(t) {
  // An enumeration whose values all fit in an int promotes to int (C++03 4.5/2), whatever unsigned
  // type gcc lays it out in: registerDefault(key, Logic::DEFAULT_TALK_SPEED) is the int overload.
  // C++11: one with a fixed underlying type promotes as that type does (4.5/4): an ImU8 to int.
  if (t.k === 'enum') return t.en.base ? promote(t.en.base) : t.en.fitsInt === false ? UINT : INT;
  if (isFloat(t)) return uncst(t);
  if (t.name === 'char32_t') return UINT;         // 4.5/2: the first type holding every value
  return intRank(t) < 3 || t.name === 'wchar_t' ? INT : uncst(t);
}
export function usual(a, b) {
  a = promote(a); b = promote(b);
  for (const f of ['long double', 'double', 'float']) if (a.name === f || b.name === f) return prim(f);
  const ra = intRank(a), rb = intRank(b);
  if (ra !== rb) return ra > rb ? a : b;
  return isUnsigned(a) ? a : b;
}

/** A readable name, for messages. */
export function show(t) {
  const c = t.c ? 'const ' : '';
  switch (t.k) {
    case 'void': return `${c}void`;
    case 'prim': return c + t.name;
    case 'ptr': return t.nullptrT ? `${c}nullptr_t` : `${show(t.to)} *${t.c ? ' const' : ''}`;
    case 'ref': return `${show(t.to)} ${t.rv ? '&&' : '&'}`;
    case 'array': return `${show(t.of)} [${t.n ?? ''}]`;
    case 'class': return c + t.cls.name;
    case 'enum': return c + (t.en.name ?? 'enum');
    case 'func': return `${show(t.ret)} (${t.params.map(show).join(', ')}${t.variadic ? ', ...' : ''})${t.thisConst ? ' const' : ''}${t.refq ? ` ${t.refq}` : ''}`;
    case 'tvalue': return String(t.value);
    case 'pack': return `{${t.items.map(show).join(', ')}}`;
    case 'ttemplate': return t.tmpl.name;
    case 'overload': return `&${t.display} (overloaded)`;
    case 'memptr': return `${show(t.to.ret)} (${t.cls.name}::*)(${t.to.params.map(show).join(', ')})`;
    default: return '?';
  }
}

const PRIM_CODE = { bool: 'b', char: 'c', 'signed char': 'a', 'unsigned char': 'h', short: 's', 'unsigned short': 't',
  int: 'i', 'unsigned int': 'j', long: 'l', 'unsigned long': 'm', 'long long': 'x', 'unsigned long long': 'y',
  float: 'f', double: 'd', 'long double': 'e', wchar_t: 'w', char16_t: 'Ds', char32_t: 'Di', __float128: 'g' };
/** A type as part of a C identifier (the Itanium letters, which need no escaping). */
export function mangle(t) {
  const c = t.c ? 'K' : '';
  switch (t.k) {
    case 'void': return `${c}v`;
    // A name with no letter of its own (partial ordering's synthesised __synthN): Itanium's vendor form, u<len><name>.
    case 'prim': return c + (PRIM_CODE[t.name] ?? `u${t.name.length}${t.name}`);
    case 'ptr': return t.nullptrT ? `${c}Dn` : `${c}P${mangle(t.to)}`;
    case 'ref': return `${t.rv ? 'O' : 'R'}${mangle(t.to)}`;
    // A length that is C text (see derive) is named by a digest of it: an identifier has no room for an expression.
    case 'array': return `A${typeof t.n === 'string' ? `x${[...t.n].reduce((h, ch) => (Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0), 0x811c9dc5).toString(36)}` : t.n ?? ''}_${mangle(t.of)}`;
    case 'class': return `${c}${t.cls.cname.length}${t.cls.cname}`;
    case 'enum': return `${c}${t.en.cname.length}${t.en.cname}`;
    // Itanium: a const member function type is KF...E, a ref-qualified one ends R or O before the E.
    case 'func': return `${t.thisConst ? 'K' : ''}F${mangle(t.ret)}${t.params.map(mangle).join('')}${t.variadic ? 'z' : ''}${t.refq === '&&' ? 'O' : t.refq === '&' ? 'R' : ''}E`;
    // A template's value argument: Itanium's L<value>E, a minus sign spelt n.
    // ...and an address argument L_Z<name>E, its name as C has it.
    // a C constant expression's (#text): named by a digest of it, as an array's length in C text is
    case 'tvalue': return typeof t.value === 'string' && t.value[0] === '#' ? `Lx${[...t.value].reduce((h, ch) => (Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0), 0x811c9dc5).toString(36)}E`
      : typeof t.value === 'string' ? `L_Z${t.value.length - 1}${t.value.slice(1).replace(/\W/g, '_')}E` : `Li${t.value < 0 ? `n${-t.value}` : t.value}E`;
    case 'memptr': return `${c}M${t.cls.cname.length}${t.cls.cname}${mangle(t.to)}`;
    // A pack that is not a template's last parameter, kept whole among its arguments: Itanium's J...E.
    case 'pack': return `J${t.items.map(mangle).join('')}E`;
    // A class template as a template template parameter's argument: named by its C prefix, as its instances are.
    case 'ttemplate': return `${t.tmpl.cprefix.length}${t.tmpl.cprefix}`;
    default: throw new Error(`mangle: ${t.k}`);
  }
}

const C_PRIM = { bool: '_Bool', wchar_t: 'int', char16_t: 'unsigned short', char32_t: 'unsigned int' };
/**
 * A C declaration of `name` with this type: `int *a[3]`, `void (*f)(int)`. A reference is a pointer;
 * a class is `struct <cname>`; an enum is the integer type gcc gives it.
 */
export function cDecl(t, name = '') {
  const q = t.c && t.k !== 'ref' && t.k !== 'array' && t.k !== 'func' ? 'const ' : '';
  switch (t.k) {
    case 'void': return `${q}void${name ? ` ${name}` : ''}`;
    case 'prim': return `${q}${C_PRIM[t.name] ?? t.name}${name ? ` ${name}` : ''}`;
    // A fixed underlying type (C++11 `enum E : ImU8`) is the layout; otherwise the integer gcc picks.
    case 'enum': return t.en.base ? cDecl(t.c ? { ...t.en.base, c: true } : t.en.base, name) : `${q}${t.en.unsigned ? 'unsigned int' : 'int'}${name ? ` ${name}` : ''}`;
    case 'class': return `${q}${t.cls.key === 'union' ? 'union' : 'struct'} ${t.cls.cname}${name ? ` ${name}` : ''}`;
    case 'ptr': case 'ref': {
      const inner = `*${t.c && t.k === 'ptr' ? 'const ' : ''}${name}`;
      return cDecl(t.to, t.to.k === 'array' || t.to.k === 'func' ? `(${inner})` : inner);
    }
    case 'array': return cDecl(t.of, `${name}[${t.n ?? ''}]`);
    case 'memptr': {
      const fn = { k: 'func', ret: t.to.ret, params: [ptr({ k: 'class', cls: t.cls }), ...t.to.params], variadic: t.to.variadic };
      return cDecl(fn, `(*${t.c ? 'const ' : ''}${name})`);
    }
    case 'func': {
      const ps = t.params.map((p) => cDecl(paramType(p)));
      if (t.variadic) ps.push('...');
      return cDecl(t.ret.k === 'ref' ? ptr(t.ret.to) : t.ret, `${name}(${ps.length ? ps.join(', ') : 'void'})`);
    }
    default: throw new Error(`cDecl: ${t.k}`);
  }
}
/** A parameter as C passes it: an array decays, a function becomes a pointer to it. */
/*
 * An array's element as the array's cv sees it: a const typedef'd array (PLIB's `const sgVec3`) is
 * an array of const elements ([dcl.array]), so it decays, and adjusts as a parameter, to a pointer
 * to const.
 */
export const elemOf = (a) => (a.c ? cst(a.of) : a.of);
export function paramType(p) {
  if (p.k === 'array') return ptr(elemOf(p));
  if (p.k === 'func') return ptr(p);
  return p;
}
