// toolchain.js — compile options a program's ORIGINAL toolchain implies, before its target says more.
//
// Some behaviour C leaves unspecified is a property of the compiler a program was built with, not of
// the program: a target naming the Watcom environment was built by Watcom, and its code evaluated a
// call's arguments right to left. A demo recorded by that build replays only if the random numbers
// land where Watcom's code put them (tools/gate-watcom-argorder.mjs holds this to wcc386).
//
// A target built by gcc says which one with `compile.gcc` ("2.7.2.3", "4.9", "12"...), and GCC_ORDERS
// below turns that into the options. A target may also give the options themselves; an option it
// gives wins over the one its gcc implies.
//
// Browser-safe on purpose: src/target.js (Node) and web/worker.js (the page) both read it, so a
// program compiles the same way in either.

const BY_ENV = {
  watcom: { argOrder: 'rtl' },
};

/*
 * What each gcc did, transcribed from goldens/evalorder-gcc.json: tools/oracle/evalorder.c compiled
 * by the gcc of every Debian i386 release, C and C++, -O0 and -O2 (which never differed).
 * tools/gate-evalorder.mjs runs PRISM with each row and requires the gcc's own line.
 *
 *   argOrder       a call's arguments: 'rtl' in every gcc measured
 *   assignOrder    `p->x = f()`, scalar or struct: 'rhs' runs f() before taking p->x's address
 *   compoundOrder  `p->x += f()`: the same question for a compound assignment
 *
 * Keyed by the series a version names: major.minor up to 4.x, the major from 5 on (gcc's own
 * numbering changed there). Only measured series are here, so a version between two of them is
 * refused rather than guessed. `inexact` names what PRISM cannot reproduce for that gcc, per
 * language; the gate holds it to differing from the gcc's line, so a fixed gap cannot stay listed.
 */
const RTL_RHS = { argOrder: 'rtl', assignOrder: 'rhs', compoundOrder: 'rhs' };
const RTL_LHS = { argOrder: 'rtl', assignOrder: 'lhs', compoundOrder: 'lhs' };
const RTL_MODERN = { argOrder: 'rtl', assignOrder: 'lhs', compoundOrder: 'rhs' };
export const GCC_ORDERS = {
  '2.7': { measured: '2.7.2.3 (hamm)', c: RTL_RHS, 'c++': RTL_RHS },
  '2.95': {
    measured: '2.95.2 (potato), 2.95.4 (woody)', c: RTL_RHS, 'c++': RTL_RHS,
    inexact: { 'c++': "g++ 2.95 evaluates a struct argument passed by value before the others, and takes a struct assignment's left side first" },
  },
  '3.3': {
    measured: '3.3.5 (sarge)', c: RTL_LHS, 'c++': RTL_LHS,
    inexact: { c: '`*pp = f()` runs f() first while every other assignment takes its left side first', 'c++': 'as in C' },
  },
  '4.1': { measured: '4.1.2 (etch)', c: RTL_LHS, 'c++': RTL_LHS },
  '4.3': { measured: '4.3.2 (lenny)', c: RTL_LHS, 'c++': RTL_LHS },
  '4.4': { measured: '4.4.5 (squeeze)', c: RTL_LHS, 'c++': RTL_LHS },
  '4.7': { measured: '4.7 (wheezy)', c: RTL_LHS, 'c++': RTL_MODERN },
  '4.9': { measured: '4.9.2 (jessie)', c: RTL_MODERN, 'c++': RTL_MODERN },
  '6': { measured: '6.3.0 (stretch)', c: RTL_MODERN, 'c++': RTL_MODERN },
  '8': { measured: '8 (buster)', c: RTL_MODERN, 'c++': RTL_MODERN },
  '10': { measured: '10 (bullseye)', c: RTL_MODERN, 'c++': RTL_MODERN },
  '12': { measured: '12 (bookworm)', c: RTL_MODERN, 'c++': RTL_MODERN },
};

/*
 * The C standard each gcc compiles by default, transcribed from goldens/stdc-gcc.json: tools/oracle/stdc.sh's
 * __STDC_VERSION__ in every prism-gcc image (tools/oracle/gcc-images.sh). gnu89 up to 4.9 (no __STDC_VERSION__),
 * gnu11 in 6, gnu17 from 8. tools/gate-stdc.mjs holds each row to its gcc's line. A target's own compile.std
 * (its build's -std, as CPython's c11) wins over it.
 */
export const GCC_STD = {
  '2.7': 'gnu89', '2.95': 'gnu89', '3.3': 'gnu89', '4.1': 'gnu89', '4.3': 'gnu89', '4.4': 'gnu89', '4.7': 'gnu89',
  '4.9': 'gnu89', '6': 'gnu11', '8': 'gnu17', '10': 'gnu17', '12': 'gnu17',
};

/*
 * What __has_attribute answers under each gcc, transcribed from goldens/has-attribute-gcc.json
 * (tools/oracle/has-attribute.sh in every prism-gcc image, for the names the corpus asks about and those PRISM
 * treats specially): absent up to 4.9, present from 6. A name not listed answers 0. tools/gate-has-attribute.mjs
 * holds this table to the golden.
 */
const ATTR_COMMON = ['aligned', 'alias', 'alloc_size', 'always_inline', 'cleanup', 'cold', 'const', 'constructor',
  'destructor', 'force_align_arg_pointer', 'format', 'malloc', 'mode', 'ms_abi', 'ms_hook_prologue', 'no_sanitize_address',
  'noinline', 'nonnull', 'optimize', 'packed', 'section', 'tls_model', 'transparent_union', 'unused', 'vector_size',
  'visibility', 'warn_unused_result', 'weak'];
const attrs = (extra) => ({ ...Object.fromEntries(ATTR_COMMON.map((n) => [n, '1'])), ...extra });
export const GCC_ATTRIBUTES = {
  '6': attrs({ deprecated: '201309', noreturn: '200809' }),
  '8': attrs({ deprecated: '1', noreturn: '1', fallthrough: '1', noipa: '1', nonstring: '1' }),
  '10': attrs({ deprecated: '1', noreturn: '1', fallthrough: '1', noipa: '1', nonstring: '1', indirect_return: '1' }),
  '12': attrs({ deprecated: '201904', noreturn: '1', fallthrough: '201904', noipa: '1', nonstring: '1', indirect_return: '1' }),
};
/*
 * ...and what PRISM answers instead where it does not do what the attribute asks: a program that asks is told
 * no, and takes the path it has for a compiler without it. vector_size and transparent_union are refused by
 * the parser; constructor, destructor, cleanup and section are not carried out.
 */
export const PRISM_LACKS_ATTRIBUTES = ['vector_size', 'transparent_union', 'constructor', 'destructor', 'cleanup', 'section'];
/** __has_attribute's table for gcc `version`, or null where that gcc had no __has_attribute (or nobody measured). */
export function gccHasAttribute(version) {
  const series = gccSeries(version);
  if (Number(series.split('.')[0]) < 5) return null;
  const row = GCC_ATTRIBUTES[series];
  if (!row) throw new Error(`compile.gcc ${JSON.stringify(version)}: __has_attribute not measured for gcc ${series} (measured: ${Object.keys(GCC_ATTRIBUTES).join(', ')})`);
  const out = { ...row };
  for (const n of PRISM_LACKS_ATTRIBUTES) delete out[n];
  return out;
}

/** The GCC_ORDERS key for a version string: "2.7.2.3" -> "2.7", "4.9.2" -> "4.9", "12.2" -> "12". */
export function gccSeries(version) {
  const m = /^(\d+)(?:\.(\d+))?/.exec(String(version));
  if (!m) throw new Error(`compile.gcc must be a version like "2.7.2.3" or "12", not ${JSON.stringify(version)}`);
  return Number(m[1]) >= 5 ? m[1] : `${m[1]}.${m[2] ?? '0'}`;
}

/** The options gcc `version` implies for `lang` ('c' or 'c++'); throws for a series nobody measured. */
export function gccOrders(version, lang = 'c') {
  const row = GCC_ORDERS[gccSeries(version)];
  if (!row) {
    throw new Error(`compile.gcc ${JSON.stringify(version)}: no measurement for gcc ${gccSeries(version)} ` +
      `(measured: ${Object.keys(GCC_ORDERS).join(', ')}); give argOrder/assignOrder/compoundOrder instead, ` +
      "or add the series to tools/gate-evalorder.mjs's matrix");
  }
  // The C standard is a C unit's: a C++ unit's own (compile.cxx.std) is not this.
  const hasAttribute = gccHasAttribute(version);
  return { ...row[lang], ...(lang === 'c' ? { std: GCC_STD[gccSeries(version)] } : {}), ...(hasAttribute ? { hasAttribute } : {}) };
}

/**
 * The compile options a target ends with: its environments' toolchain, then its gcc's orders, then
 * what it says itself. A target that compiles C++ (compile.cxx) takes the gcc's C++ row.
 */
export function toolchainCompile(env = [], compile = {}) {
  const fromEnv = Object.assign({}, ...(Array.isArray(env) ? env : Object.keys(env ?? {})).filter((e) => BY_ENV[e]).map((e) => BY_ENV[e]));
  const fromGcc = compile.gcc !== undefined ? gccOrders(compile.gcc, compile.cxx ? 'c++' : 'c') : {};
  return { ...fromEnv, ...fromGcc, ...compile };
}
