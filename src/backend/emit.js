// emit.js — the JavaScript emitter ("tier-0" in these comments, for history).
//
// Compact, generic, LITERAL, no optimisation. Memory goes through a DataView so unaligned access is
// correct without proof, and every integer op is written in its canonical 32-bit form. Optimisation,
// when it comes, is a static pass over an IR of the whole program (roadmap P13.2) whose output must
// produce the same state as this one -- which is why this one stays literal.
//
// Value representation, chosen once and relied on everywhere:
//   * every integer type ≤ 32 bits is a JS int32 holding the two's-complement BIT PATTERN.
//     Signedness is applied at the operations where it is observable — /, %, >>, and comparisons —
//     not carried around as a tag. `unsigned` is therefore free on +, -, *, &, |, ^ and <<.
//   * a pointer is that same int32: an offset into the module's one ArrayBuffer.
//   * `float` is a JS number kept exact with Math.fround at every store and every operation;
//     `double` is a JS number unchanged.
//
// The one local-variable decision that matters for speed is made even in tier-0: a scalar whose
// address is never taken lives in a JS `var` and never touches memory. Everything else — arrays,
// structs, unions, anything with `&` applied to it — gets a shadow-stack slot.

import * as T from '../sema/types.js';
import { findField, constEval } from '../parse/parser.js';
import { FUNC_TAG } from '../link/module.js';
import { argShape } from '../sema/abi.js';
import { isWideLiteral, literalBytes, literalUnits } from '../util/charset.js';
import { needsFlattening, flattenGotos } from './flatten.js';
import { structureGotos, caseKey } from './structure.js';
import { switchComputedGotos } from './cgoto.js';
import * as P64 from './pair64.js';
import { outlineSwitches, outlineRegions, countNodes } from './outline.js';
import { lowerBorlandAsm, emitInstruction, registerDecls, BorlandAsmError, PSEUDO, PSEUDO_REFUSED,
  firstUndefinedRead, interruptJs } from '../asm/borland.js';
import { lowerMsvcAsm, emitInstruction as emitMsvcInstruction, sseParts, MSVC_REGISTER_DECLS, MsvcAsmError } from '../asm/msvc.js';

/*
 * The frame epilogue, emitted as a MARKER and resolved once the function's final frame size is known.
 *
 * It used to be written inline with `this.frameSize` as it stood at that moment — but slots are
 * allocated as emission proceeds, so an early `return` followed by any later allocation restored the
 * stack pointer to the wrong place. W_GetLumpinfo returned inside its loop with the frame at 16
 * bytes and then grew to 20 for a varargs buffer, leaking 4 bytes per call.
 *
 * Silent, cumulative, and fatal at a distance: Quake's own R_RenderView checks that the stack has not
 * drifted more than 10000 bytes, and died after 1238 frames of leaking 8 bytes each. A program
 * without that check would simply have run out of stack.
 */
const FRAME_RESTORE = '\u0000FRAME_RESTORE\u0000';
/** A frame that called fork is left: a child still on its way to an exec cannot go further (src/env/kernel.js). */
const FORK_LEFT = 'M.rt.__prism_fork_left(_fp);';

/*
 * Temporaries share variables. Every `_tN` the emitter asks for is a `var` of its own, and V8 gives
 * each one a register in the function's interpreter (and baseline) frame -- which is not shrunk by
 * the variable being dead: QuickJS's JS_CallInternal declared 786 of them, ~9 KB of V8 stack per
 * JavaScript call level, so a recursion of 100 needed the whole of Node's default stack.
 *
 * A temporary that appears in ONE emitted line, and is written there before it is read, is live
 * only while that line runs, so the temporaries of different lines can be the same variable. Kept
 * out: a line that is a loop header (`for(` `while(` `do{`: its parts run at different times, with
 * the body in between, and the body's lines reuse the pool), a line with a closure (`=>`: it may run
 * later), and every temporary that spans lines (a return value carried past the frame restore, a
 * re-dispatch value): those keep their own names.
 */
const TMP_RE = /\b_t\d+\b/g, POOL_MIN_TEMPS = +(globalThis.process?.env?.PRISM_POOL_MIN ?? 256);
function poolTemps(out) {
  const lines = new Map();   // temporary -> the index of the one line it appears in, or -1
  const decl = new Set();
  for (const [i, line] of out.entries()) {
    const s = String(line);
    const dm = /^var (_t\d+)=0;$/.exec(s);
    if (dm) { decl.add(dm[1]); continue; }
    for (const m of s.matchAll(TMP_RE)) {
      const was = lines.get(m[0]);
      lines.set(m[0], was === undefined || was === i ? i : -1);
    }
  }
  // Only where the frame is the problem: a function with many registers, which is also one V8 will
  // not optimise anyway (TurboFan sizes its own frame from live values, whatever the variables).
  if (decl.size < POOL_MIN_TEMPS) return out;
  const pooled = new Map();   // line index -> Map(temporary -> pool name)
  let poolSize = 0;
  for (const [i, line] of out.entries()) {
    const s = String(line);
    if (/^var _t\d+=0;$/.test(s) || /\b(for|while)\s*\(|\bdo\s*\{|=>/.test(s)) continue;
    let map = null;
    const seen = new Set();
    for (const m of s.matchAll(TMP_RE)) {
      const t = m[0];
      if (seen.has(t)) continue;
      seen.add(t);
      if (lines.get(t) !== i || !decl.has(t)) continue;
      // first appearance must be a plain assignment
      const after = s.slice(m.index + t.length);
      if (!after.startsWith('=') || after.startsWith('==')) continue;
      map ??= new Map();
      map.set(t, `_q${map.size}`);
    }
    if (map) { pooled.set(i, map); poolSize = Math.max(poolSize, map.size); }
  }
  if (!pooled.size) return out;
  const gone = new Set();
  for (const m of pooled.values()) for (const t of m.keys()) gone.add(t);
  const res = [];
  if (poolSize) res.push(`var ${Array.from({ length: poolSize }, (_, k) => `_q${k}=0`).join(',')};`);
  for (const [i, line] of out.entries()) {
    const s = String(line);
    const dm = /^var (_t\d+)=0;$/.exec(s);
    if (dm && gone.has(dm[1])) continue;
    const map = pooled.get(i);
    res.push(map ? s.replace(TMP_RE, (t) => map.get(t) ?? t) : line);
  }
  return res;
}

/**
 * The temporaries renumbered in the order a function's text first names them, and the unused ones dropped: the
 * text then says nothing of the order the emitter asked for them in, which the IR (src/ir/) does not share.
 */
const DECLS = /(?:\bvar _t\d+=0; ?)+/g, DECL_LINE = /^var (_t\d+)=0;$/;
export function numberTemps(out) {
  const declared = new Set(), kept = [], names = new Map();
  for (const line of out) {
    const d = DECL_LINE.exec(line);
    if (d) { declared.add(d[1]); continue; }
    kept.push(line);
    if (line.includes('var _t')) for (const m of line.matchAll(/\bvar (_t\d+)=0;/g)) declared.add(m[1]);
  }
  if (!declared.size) return out;
  const taken = new Set(), inner = new Set();   // a name of the program's own; one a statement expression declares
  const uses = kept.map((line) => (line.includes('_t') ? line.replace(DECLS, (run) => { for (const m of run.match(TMP_RE)) inner.add(m); return ''; }) : ''));
  for (const u of uses) for (const m of u.match(TMP_RE) ?? []) if (!declared.has(m)) taken.add(m);
  let n = 0;
  for (const u of uses) for (const m of u.match(TMP_RE) ?? []) {
    if (names.has(m) || !declared.has(m)) continue;
    while (taken.has(`_t${n}`)) n++;
    names.set(m, `_t${n++}`);
  }
  const at = (t) => +names.get(t).slice(2), sorted = (l) => l.filter((t) => names.has(t)).sort((a, b) => at(a) - at(b)).map((t) => `var ${t}=0;`);
  const lines = kept.map((line) => (line.includes('_t')
    ? line.replace(DECLS, (run) => sorted(run.match(TMP_RE)).map((d) => `${d} `).join('')).replace(TMP_RE, (t) => names.get(t) ?? t) : line));
  return [...sorted([...declared].filter((t) => !inner.has(t))).map((d) => d.replace(TMP_RE, (t) => names.get(t))), ...lines];
}

/*
 * C identifiers that JavaScript reserves. A C program is entitled to a variable called `in`, `new` or
 * `class`, and Quake has one: the emitted module died with "Unexpected token 'in'".
 *
 * Locals are already safe because they go out as `_v_name`, but PARAMETERS and function names keep
 * their own names, which is worth preserving — readable emitted code is this project's primary
 * debugging lever. So only the collisions are renamed, with a `$`: legal in a JS identifier, and not
 * something a C identifier produces.
 *
 * C's own keywords are absent from the list: a C program cannot use `if`, `for`, `void`, `const`,
 * `switch`, `enum` or `static` as a name in the first place. What is left is the JavaScript-only half.
 */
const JS_RESERVED = new Set([
  'in', 'new', 'class', 'delete', 'this', 'null', 'true', 'false', 'typeof', 'instanceof',
  'var', 'let', 'with', 'throw', 'try', 'catch', 'finally', 'super', 'import', 'export',
  'function', 'yield', 'await', 'async', 'debugger', 'arguments', 'eval',
  'package', 'private', 'protected', 'public', 'interface', 'implements',
  'undefined', 'NaN', 'Infinity',
  // The globals emitted code itself uses: Rise of the Triad has a function named Error.
  'Error', 'Math', 'Number', 'BigInt', 'Object', 'Array', 'String', 'DataView', 'Map', 'Set', 'JSON',
]);

export const jsIdent = (n) => (JS_RESERVED.has(n) ? n + '$' : n);

/*
 * A PARAMETER's JavaScript name, prefixed.
 *
 * Locals already are (`_v_status`); parameters were not, and a parameter named M, F or D shadowed
 * the three the emitted module runs on -- the memory, the function table and the DataView. Lua's
 * ldump.c writes `static void dumpBlock (DumpState *D, ...)`, so every memory access inside it
 * became a method call on a guest pointer: "D.getInt32 is not a function", from a function whose C
 * mentions nothing of the sort.
 *
 * Prefixing is the whole fix, and it is the same one locals already had. Renaming the module's own
 * three to something C cannot spell would work too, but it would touch every emitted access instead
 * of one declaration.
 */
export const paramIdent = (n) => `_p_${jsIdent(n)}`;

/*
 * An index into a pointer, narrowed to the pointer's width.
 *
 * `p + n` is legal C when n is a `long long`, and the index has to come down to 32 bits before it can
 * be scaled. Tier-0 keeps a 64-bit integer as a BigInt, so the usual `x|0` threw "Cannot mix BigInt
 * and other types" — loudly, which is the point of the BigInt choice, and it surfaced only when
 * SQLite indexed a buffer with an i64 length.
 */
function indexJs(ty, v) {
  return is64(ty.decay(v.type ?? ty.INT)) ? coerce(ty, v.js, ty.decay(v.type), ty.INT) : `${v.js}|0`;
}


/** Enough of an expression to find it in the source. A node kind alone is not a search term. */
function describeExpr(e) {
  if (!e || typeof e !== 'object') return String(e);
  switch (e.n) {
    case 'ident': return `identifier '${e.name}'`;
    case 'call': return `a call to '${e.fn?.name ?? '?'}'`;
    case 'bin': return `${describeExpr(e.a)} ${e.op} ${describeExpr(e.b)}`;
    case 'unary': return `${e.op}${describeExpr(e.expr)}`;
    case 'cast': return `a cast of ${describeExpr(e.expr)}`;
    case 'member': return `${describeExpr(e.obj ?? e.base)}.${e.name ?? e.field}`;
    case 'index': return `${describeExpr(e.base)}[${describeExpr(e.index)}]`;
    case 'num': return String(e.value);
    case 'cond': return 'a ?: expression';
    default: return `'${e.n}'`;
  }
}

/** An operator whose value is 0 or 1. */
const CONDITIONS = new Set(['&&', '||', '==', '!=', '<', '>', '<=', '>=']);
const isCondition = (e) => (e?.n === 'bin' && CONDITIONS.has(e.op)) || (e?.n === 'unary' && e.op === '!');

/** Whether evaluating an expression can change state or observe a change: a call, an assignment, ++/--. */
function sideEffects(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.n === 'call' || node.n === 'assign' || node.n === 'preinc' || node.n === 'postinc') return true;
  for (const k of Object.keys(node)) {
    if (k === 'type') continue;
    const v = node[k];
    if (Array.isArray(v) ? v.some(sideEffects) : (v && typeof v === 'object' && v.n && sideEffects(v))) return true;
  }
  return false;
}

export class EmitError extends Error {}

const unsup = (what) => { throw new EmitError(`tier-0 does not support ${what} yet`); };
/*
 * The step of pointer arithmetic: the pointee's size, or 1 for a pointer to void (GNU). A pointer to
 * a variable-length array -- `double (*)[n]` -- steps by a size known only at run time, which PRISM
 * does not carry; falling back to 1 compiled such code to WRONG ADDRESSES (Rosetta Code's LU
 * decomposition read rows 1 and 2 from inside row 0). Refused, as a VLA of VLAs is.
 */
function stride(t) {
  // a level of a variable-length array this function declared: the variable holding its size (emit's VLA declaration)
  if (t.k === 'array' && t.vlaSize) return t.vlaSize;
  if (t.k === 'array' && (t.vla || t.size == null)) unsup('arithmetic through a pointer to a variable-length array');
  // gcc refuses this too: a step of 1 would be a wrong address, not an approximation.
  if ((t.k === 'struct' || t.k === 'union') && t.size == null) throw new EmitError(`arithmetic on a pointer to incomplete ${t.k} ${t.tag ?? ''}`.trimEnd());
  return t.size ?? 1;
}
/** Whether some level of an array type has a run-time extent. */
const hasVla = (t) => { for (; t?.k === 'array'; t = t.of) if (t.vla) return true; return false; };

// ---------------------------------------------------------------- load / store

/** The DataView accessor for a scalar type, and whether the loaded value needs no fixup. */
/*
 * Which DataView call reaches a value of this type, chosen by its WIDTH.
 *
 * It used to switch on the type's NAME, which fixed i386 into the one place every load and store
 * passes through: a pointer was getInt32, and so were `int`, `long` and an enum. Under a model
 * where an int is 2 bytes and an enum is 1, that reads and writes the wrong number of bytes -- the
 * deepest place the ABI was baked in, and the reason the backend looked like more work than it is.
 *
 * TWO CHOICES HERE ARE CONVENTIONS RATHER THAN CONSEQUENCES, and both are kept exactly as they were:
 *
 *   A 4-byte integer is getInt32 whether or not it is signed, because JavaScript's bitwise operators
 *   produce signed 32-bit values and the rest of the emitter is written to that. Narrower integers
 *   follow their own signedness, which is why `unsigned short` is getUint16.
 *
 *   `char` reads through its own signedness but always writes with setInt8. Writing is the same byte
 *   either way; the asymmetry is preserved because the emitted text is hashed by gates that compare
 *   whole programs, and a cosmetic difference there is noise nobody wants to re-verify.
 *
 * A 2-byte pointer is getUint16, not getInt16: an address is unsigned, and an offset at or above
 * 0x8000 read as a negative number would be a wrong answer rather than a narrower one.
 */
function accessor(t) {
  if (t.k === 'ptr' || t.k === 'func' || t.k === 'enum') {
    const size = t.k === 'func' ? 4 : t.size;
    const signed = t.k === 'enum' && t.signed;
    if (size === 4) return { get: 'getInt32', set: 'setInt32', endian: true };
    if (size === 2) return { get: signed ? 'getInt16' : 'getUint16', set: signed ? 'setInt16' : 'setUint16', endian: true };
    if (size === 1) return { get: signed ? 'getInt8' : 'getUint8', set: signed ? 'setInt8' : 'setUint8', endian: false };
    return null;
  }
  if (t.k !== 'scalar') return null;
  switch (t.name) {
    case 'float': return { get: 'getFloat32', set: 'setFloat32', endian: true };
    case 'double': return { get: 'getFloat64', set: 'setFloat64', endian: true };
    // An 8-byte long double (compile.longDouble 64, or Watcom's) IS a double; the 12-byte x87 one is not representable.
    case 'long double': return t.size === 8 ? { get: 'getFloat64', set: 'setFloat64', endian: true } : unsup('long double');
    // char's write side is setInt8 whatever its signedness; see above.
    case 'char': return { get: t.signed ? 'getInt8' : 'getUint8', set: 'setInt8', endian: false };
  }
  switch (t.size) {
    case 1: return { get: t.signed ? 'getInt8' : 'getUint8', set: t.signed ? 'setInt8' : 'setUint8', endian: false };
    case 2: return { get: t.signed ? 'getInt16' : 'getUint16', set: t.signed ? 'setInt16' : 'setUint16', endian: true };
    case 4: return { get: 'getInt32', set: 'setInt32', endian: true };
    case 8: return { get: t.signed ? 'getBigInt64' : 'getBigUint64', set: t.signed ? 'setBigInt64' : 'setBigUint64', endian: true };
  }
  return null;
}

/** Exported for tools/gate-accessor.mjs, which freezes the i386 answers and checks the dos16 ones. */
export { accessor as accessorFor };

/*
 * PAGED MEMORY, off by default and off for every target that does not ask.
 *
 * When a platform declares a memory map (src/env/memmap.js), every access goes through a one-line
 * translation instead of straight to the DataView: `D.setUint8(xw(a), v)` rather than
 * `D.setUint8(a, v)`. That is what lets a DOS program's 0xA0000 window mean something other than
 * plain memory -- a planar VGA's four planes, a VESA bank -- without the game being touched.
 *
 * A MODULE-LEVEL FLAG rather than a parameter, because loadExpr and storeExpr have 26 call sites
 * between them and threading an argument through all of them would be a large diff for a setting
 * that is constant for a whole compilation. compile.js sets it in a try/finally around emission.
 *
 * With it off, these emit exactly the string they emitted before -- which is checked rather than
 * asserted: the emitted JavaScript for MAME, Quake II and Jump 'n Bump hashes identically with the
 * feature present and unused.
 */
let PAGED = false;
export function setPaged(on) { PAGED = !!on; }

/*
 * A DEVICE WINDOW, for a real-mode program whose video memory is a device rather than memory: the
 * EGA's A000h window, where a read loads four latches and a write lands on up to four planes through
 * the bit mask and the logical function -- nothing an address translation (PAGED) can say. With the
 * window on, every integer load and store is a call to _r8u/_r16s/_w16... (defined in the module's
 * preamble, compile.js), which costs one comparison outside the window and hands the access to
 * M.win inside it. Floating point and 64-bit values stay direct: nothing reads video memory as those.
 * Off, the emitted text is exactly what it was.
 */
let WINDOW = false;
export function setWindow(on) { WINDOW = !!on; }
const WIN_GET = { getUint8: '_r8u', getInt8: '_r8s', getUint16: '_r16u', getInt16: '_r16s', getInt32: '_r32' };
const WIN_SET = { setUint8: '_w8', setInt8: '_w8', setUint16: '_w16', setInt16: '_w16', setInt32: '_w32' };

export const loadExpr = (addr, t) => {
  const a = accessor(t);
  if (!a) unsup(`loading a ${T.typeName(t)}`);
  if (P64.pairsOn() && is64(t)) return P64.spell(P64.load(addr, (at) => `D.getInt32(${at},1)`), t.signed);
  if (WINDOW && WIN_GET[a.get]) return `${WIN_GET[a.get]}(${addr})`;
  return `D.${a.get}(${PAGED ? `xr(${addr})` : addr}${a.endian ? ',1' : ''})`;
};
const storeExpr = (addr, t, val) => {
  const a = accessor(t);
  if (!a) unsup(`storing a ${T.typeName(t)}`);
  if (is64(t) && P64.isPair(val)) return P64.store(addr, P64.pairOf(val), (at, half) => `D.setInt32(${at},${half},1)`);
  if (WINDOW && WIN_SET[a.set]) return `${WIN_SET[a.set]}(${addr},${val})`;
  return `D.${a.set}(${PAGED ? `xw(${addr})` : addr},${val}${a.endian ? ',1' : ''})`;
};

/*
 * A copy or a zeroing of 1, 2 or 4 bytes whose RESULT nobody reads, as one load and one store instead of a
 * call to M.copy/M.zero, whose fill/copyWithin builtins TurboFan cannot inline: CPython 3.15 copies its
 * one-word _PyStackRef by value on every push. `D.set(dst, D.get(src))` evaluates dst, then src, then
 * reads before it writes: M.copy's order, and still a memmove. Not under a memory map or a device window,
 * where M.copy stays the plain block move it is today.
 */
const SMALL_MOVE = { 1: ['getUint8', 'setUint8', ''], 2: ['getUint16', 'setUint16', ',1'], 4: ['getInt32', 'setInt32', ',1'] };
const copyDone = (dst, src, n) => {
  const m = !PAGED && !WINDOW && SMALL_MOVE[n];
  return m ? `D.${m[1]}(${dst},D.${m[0]}(${src}${m[2]})${m[2]})` : `M.copy(${dst},${src},${n})`;
};
const zeroDone = (addr, n) => {
  const m = !PAGED && !WINDOW && SMALL_MOVE[n];
  return m ? `D.${m[1]}(${addr},0${m[2]})` : `M.zero(${addr},${n})`;
};

/** Types tier-0 cannot represent at all. Checked on every conversion, which is the one place every
 *  value must pass through — a check only on load/store misses a local kept in a JS var. */
const WIDE = new Set(['long double']);

/**
 * A 64-bit integer is a BigInt at a call and two 32-bit halves between calls (pair64.js); a BigInt everywhere under a
 * 16-bit int, a memory map or a device window.
 *
 * The hazard is that JS throws on mixing BigInt with Number, so EVERY conversion in or out has to be
 * explicit — which is why `coerce` handles i64 before anything else.
 */
export const is64 = (t) => t && t.k === 'scalar' && (t.name === 'long long' || t.name === 'unsigned long long');
const mask64 = (js, t) => `BigInt.as${t.signed ? 'Int' : 'Uint'}N(64,${js})`;
const checkWide = (t) => { if (t && t.k === 'scalar' && WIDE.has(t.name) && t.size !== 8) unsup(t.name); };

/** Truncate/extend a 32-bit value to a narrower type, as an assignment or cast must. */
/** A `_seg` pointer with a real meaning: its value is a paragraph, and seg*16 is the address. */
const isSeg = (t) => t?.k === 'ptr' && t.model === 'seg' && t.real === true;
/**
 * A FAR pointer of a 16-bit model whose data pointers are near: Borland's segment:offset, segment
 * in the high word (src/sema/types.js). Its arithmetic moves the offset alone, wrapping at 64K, and
 * a huge pointer's moves the address and normalises; FP_SEG and FP_OFF are its two words. It became
 * this when Wolf3D's BuildCompScale wrote FP_OFF(code) -- the offset in the segment `work` came from
 * -- into each compiled scaler, and a linear far pointer could only answer (address & 15).
 */
// The pointee is checked HERE, not only where the type was made: a declarator such as
// `void interrupt (far *v)(void)` builds its pointer before it knows the pointee is a function.
const isSegOff = (t) => t?.k === 'ptr' && t.segoff === true && t.to?.k !== 'func';
/** The byte address a pointer VALUE names: itself, seg*16 for a _seg pointer, seg*16+off for a far one. */
const addrOfPtr = (js, t) => (isSeg(t) ? `((${js})<<4)` : isSegOff(t) ? `M.lin(${js})` : `(${js})`);
/** A _seg pointer as the far pointer seg:0 -- the address seg*16 for a linear far pointer. */
const segAsFar = (js, far) => (isSegOff(far) ? `((${js})<<16)` : `((${js})<<4)`);
/**
 * A pointer value as a segment:offset far pointer, when the model has them and the value carries a
 * segment of its own: a far pointer is one, a _seg pointer is seg:0. Null otherwise -- a near
 * pointer's segment is DGROUP's, which far() supplies when one is converted.
 */
const farOf = (js, t, segoffModel) => (!segoffModel ? null : isSegOff(t) ? `(${js})` : isSeg(t) ? `((${js})<<16)` : null);
/** p + delta bytes, for a pointer of type t. */
const ptrAdd = (js, delta, t) => (isSegOff(t)
  ? `M.${t.qual === 'huge' ? 'hugeAdd' : 'farAdd'}(${js},${delta})`
  : `((${js})+${delta}|0)`);

function coerce(ty, js, from, to) {
  checkWide(from); checkWide(to);

  // 64-bit conversions come first: nothing below may see a BigInt on one side and a Number on the
  // other, because JS throws rather than converting.
  if (is64(to) && P64.pairsOn() && !(is64(from) && !P64.isPair(js))) {
    return P64.spell(is64(from) ? P64.pairOf(js) : T.isFloat(from) ? P64.fromDouble(js) : P64.widen(js, T.isUnsigned(from)), to.signed);
  }
  if (is64(to)) {
    if (is64(from)) return mask64(js, to);
    // Truncated in every mode (/QIfist leaves 64 bits to _ftol), through a helper: BigInt() throws on
    // an infinity or a NaN, where C has no answer and the x87 stores the integer indefinite.
    if (T.isFloat(from)) return mask64(`M.ftol64(${js})`, to);
    return mask64(`BigInt(${T.isUnsigned(from) ? `(${js})>>>0` : `(${js})|0`})`, to);
  }
  if (is64(from)) {
    const p = P64.isPair(js) ? P64.pairOf(js) : null;
    if (to.name === '_Bool') return `(${p ? P64.truth(p) : `(${js})!==0n`}?1:0)`;
    if (p && T.isFloat(to)) return to.name === 'float' ? `Math.fround(${P64.toDouble(p, from.signed)})` : P64.toDouble(p, from.signed);
    if (p) return coerce(ty, P64.read(p, p.lo), ty.INT, to);
    if (T.isFloat(to)) return to.name === 'float' ? `Math.fround(Number(${js}))` : `Number(${js})`;
    // Narrowing to 32 bits or less: truncate in BigInt, then leave the BigInt world exactly once.
    return coerce(ty, `Number(BigInt.asIntN(32,${js}))`, ty.INT, to);
  }
  if (T.isFloat(to)) {
    const v = T.isFloat(from) ? js : (T.isUnsigned(from) ? `(${js}>>>0)` : `(${js}|0)`);
    return to.name === 'float' ? `Math.fround(${v})` : `+(${v})`;
  }
  // C99 6.3.1.2: a _Bool is a comparison with zero, not a truncation; 0.5 is true, and so is a NaN.
  if (T.isFloat(from) && to.name === '_Bool') return `((${js})!==0?1:0)`;
  if (T.isFloat(from)) {
    // C truncates toward zero. `|0` does exactly that for the in-range case, which is all C defines.
    // /QIfist: fistp, then the low dword, narrowed to the target as any int is.
    if (ty.fist) return to.size < 4 ? coerce(ty, `M.fist(${js})`, ty.INT, to) : T.isUnsigned(to) ? `(M.fist(${js})>>>0)` : `M.fist(${js})`;
    return T.isUnsigned(to) ? `((${js})>>>0)` : `((${js})|0)`;
  }
  /*
   * Between a _seg pointer and any other pointer, the number changes: a paragraph becomes an address
   * by *16, and an address becomes a paragraph by /16 (exact for the paragraph-aligned blocks a
   * memory manager hands out, which is where _seg values come from). To and from an INTEGER nothing
   * changes -- `(memptr)segstart` stores a paragraph number and `(unsigned)grsegs[i]` reads one.
   */
  const fromPtr = from.k === 'ptr' || from.k === 'array' || from.k === 'func';
  if (isSeg(to) && fromPtr && !isSeg(from)) return isSegOff(from) ? `(M.lin(${js})>>>4)` : `((${js})>>>4)`;
  if (isSeg(from) && (to.k === 'ptr' || to.k === 'func') && !isSeg(to)) return segAsFar(js, to);
  /*
   * Into a segment:offset far pointer from any other pointer -- a near one, an array, an object's
   * address -- the number is an ADDRESS: below 64K it is DGROUP's offset with segment 0, the same
   * number; a far object's is its normalised paragraph. Out of one into a near pointer, Borland keeps
   * the offset. Between two far pointers, and to and from an integer, the bits stay.
   */
  if (isSegOff(to) && fromPtr && !isSegOff(from) && from.k !== 'func' && !(from.k === 'ptr' && from.to?.k === 'func')) return `M.far(${js})`;
  if (isSegOff(from) && to.k === 'ptr' && !isSegOff(to) && to.to?.k !== 'func' && to.size === 2) return `((${js})&65535)`;
  if (to.k === 'ptr' || to.k === 'func') return `(${js}|0)`;
  /*
   * A TWO-BYTE integer is truncated to two bytes whatever it is called. The cases below used to be
   * keyed on the type's NAME, which was the same thing while only `short` had two bytes; under a
   * 16-bit model `int`, `unsigned` and an enum have two as well, fell through to `|0`, and
   * `(int)0xBEEF` came out as 48879 (tools/gate-int16.mjs, against Watcom).
   */
  if (to.k === 'enum') {
    // An enum is as wide as its model makes it: 16-bit Watcom sizes it by its values, one byte for
    // `enum { red = 1 }`, and a conversion into it truncates to that.
    if (to.size === 1) return to.signed === false ? `((${js})&255)` : `((${js})<<24>>24)`;
    if (to.size === 2) return to.signed === false ? `((${js})&65535)` : `((${js})<<16>>16)`;
    return `(${js}|0)`;
  }
  if (to.k === 'void') return `(${js})`;
  switch (to.name) {
    case '_Bool': return `((${js})!==0?1:0)`;
    case 'char': return ty.CHAR.signed ? `((${js})<<24>>24)` : `((${js})&255)`;
    case 'signed char': return `((${js})<<24>>24)`;
    case 'unsigned char': return `((${js})&255)`;
    default:
      if (to.size === 2) return to.signed ? `((${js})<<16>>16)` : `((${js})&65535)`;
      return `((${js})|0)`;
  }
}

/**
 * An integer result, wrapped to its type's width. Only a two-byte type needs it: an i386 int wraps
 * by `|0` already and a smaller type never survives promotion, so i386 emits what it always did.
 *
 * Applied to every result that could otherwise leave its width: a truth test reads it unconverted
 * (`(u + 1) ?` with u = 65535 is false, and 65536 is not), and so does a WIDENING, whose conversion
 * assumes its source is already in range -- `(long)-us` with an unsigned short of 1 is 65535, and an
 * unfitted -1 widened to 0xFFFFFFFF (Borland, executed: gate-borland-int16). Only the
 * compound-assignment arithmetic needs nothing: it is always converted back to the lvalue's type.
 */
// compile.x87Precision: a double operation as the x87 does it (runtime.js M.pcAdd and the rest).
const X87_OP = { '+': 'Add', '-': 'Sub', '*': 'Mul', '/': 'Div' };
/*
 * The libm functions whose runtime entry IS the Math function (runtime.js, "math"): called as
 * `Math.x(...)` V8 inlines the intrinsic, called as `M.rt.x(...)` it cannot. The float form is the
 * runtime's own Math.fround around it. pow is not here: cPow answers C's corner cases, not Math.pow's.
 */
const MATH_DIRECT = {
  sqrt: 'sqrt', sin: 'sin', cos: 'cos', tan: 'tan', atan: 'atan', asin: 'asin', acos: 'acos',
  atan2: 'atan2', exp: 'exp', log: 'log', log10: 'log10', log2: 'log2', floor: 'floor', ceil: 'ceil',
  fabs: 'abs', trunc: 'trunc', cbrt: 'cbrt',
};
const MATH_DIRECT_F = {
  sqrtf: 'sqrt', sinf: 'sin', cosf: 'cos', tanf: 'tan', atanf: 'atan', asinf: 'asin', acosf: 'acos',
  atan2f: 'atan2', expf: 'exp', logf: 'log', log10f: 'log10', log2f: 'log2', floorf: 'floor',
  ceilf: 'ceil', fabsf: 'abs', truncf: 'trunc', cbrtf: 'cbrt',
};
/*
 * The direct calls that can set errno (runtime.js mathErrno has the rule) go through one small
 * `const` helper each, defined once at the head of the emitted module: TurboFan inlines a constant
 * closure where it cannot inline `M.rt.x`, so the common case stays the bare Math intrinsic plus one
 * finiteness test, and only a NaN, an infinity or (for the functions that underflow) a zero takes
 * the slow path. floor, ceil, fabs, trunc and cbrt never set errno and stay bare.
 */
const NO_ERRNO = new Set(['floor', 'ceil', 'abs', 'trunc', 'cbrt']);
const UNDERFLOWS = new Set(['exp', 'atan2']);
const mathHelper = (name, call, arity, under) => {
  const ps = arity === 2 ? 'a,b' : 'a';
  const ok = under ? 'r-r===0&&r!==0' : 'r-r===0';
  return `const $m_${name}=(${ps})=>{const r=${call};return ${ok}?r:M.rt.__mathErrno(r,a,${arity === 2 ? 'b' : 'undefined'},${under ? 1 : 0});};`;
};
export const MATH_HEAD = [
  ...Object.entries(MATH_DIRECT).filter(([, m]) => !NO_ERRNO.has(m))
    .map(([c, m]) => mathHelper(c, `Math.${m}(${m === 'atan2' ? 'a,b' : 'a'})`, m === 'atan2' ? 2 : 1, UNDERFLOWS.has(m))),
  ...Object.entries(MATH_DIRECT_F).filter(([, m]) => !NO_ERRNO.has(m))
    .map(([c, m]) => mathHelper(c, `Math.fround(Math.${m}(${m === 'atan2' ? 'a,b' : 'a'}))`, m === 'atan2' ? 2 : 1, UNDERFLOWS.has(m))),
  // JavaScript's % on numbers IS C's fmod (truncated, the dividend's sign, NaN and infinity alike).
  mathHelper('fmod', 'a%b', 2, false), mathHelper('fmodf', 'Math.fround(a%b)', 2, false),
].join('\n') + '\n';
const fitInt = (ty, js, t) => (T.isInteger(t) && !is64(t) && t.size === 2 ? coerce(ty, js, t, t) : js);

// ---------------------------------------------------------------- the function emitter

export class FunctionEmitter {
  /** @param mod the Module @param decl the `func` AST node @param globals name -> {addr,type} */
  constructor(mod, decl, ctx) {
    this.mod = mod;
    this.decl = decl;
    this.ctx = ctx;                 // {globals: Map, funcs: Map, builtins: Set}
    /*
     * The ABI this function is emitted for. Only i386 reaches emission today -- compile.js refuses
     * anything else by name -- but the sizes and the integer promotions come from the table rather
     * than from constants baked in here, which is what makes the refusal the only thing left to
     * lift when the rest of P11.1 lands.
     */
    this.ty = T.makeTypes(ctx.model ?? 'i386', { signedChar: ctx.signedChar });
    if (ctx.floatToInt === 'fist') this.ty = { ...this.ty, fist: true };
    if (ctx.x87Precision) this.ty = { ...this.ty, x87pc: true };
    // Far data pointers are segment:offset in this model (src/sema/types.js segoff).
    this.segoffModel = this.ty.ptr(this.ty.CHAR, 'far').segoff === true;
    /*
     * Which model each emitted function was actually emitted for. A set that holds anything but the
     * one the program was compiled for means some path built an emitter without the model -- which
     * is not hypothetical: compileProgram's ctx carried none, so under dos16l the parser typed for
     * 16 bits while this emitter quietly typed for i386. tools/gate-signedchar.mjs reads it.
     */
    (mod.emitModels ??= new Set()).add(`${this.ty.model}/${this.ty.CHAR.signed ? 'signed' : 'unsigned'}`);
    this.locals = new Map();        // name -> {kind:'var'|'slot', js?, off?, type}
    this.nameSeq = new Map();       // how many times a name has been declared in this function
    this.frameSize = 0;
    this.frameAlign = 4;        // the strictest alignment any slot in this frame asked for
    this.tmp = 0; this.marks = 0;
    this.out = [];
    this.loopDepth = 0;
    /*
     * A NESTED function is emitted as a top-level one taking the enclosing frame as a hidden first
     * parameter -- the "static link" a C compiler would put in a register. `parent` is the emitter
     * that owns that frame, and is consulted for any name this function does not declare itself.
     */
    this.parent = ctx.parentEmitter ?? null;
    this.nested = new Map();        // name -> { jsName, decl }
    this.extra = [];                // the nested functions' own emitted text
  }

  newTmp() { return `_t${this.tmp++}`; }

  /**
   * A local that must live in memory gets a frame slot, and the returned offset is its START.
   * Returning the post-bump frame size instead placed every aggregate one object too high — which
   * showed up as `*p` reading a[2] and as a DataView range error once the frame reached the top of
   * the buffer. Two symptoms, one off-by-its-own-size.
   */
  slot(size, align) {
    const off = Math.ceil(this.frameSize / align) * align;
    this.frameSize = off + size;
    (this.slots ??= []).push({ off, size });   // the frame's objects, for src/ir/scalars.js
    /*
     * A slot's alignment is only as good as the FRAME's. Offsets inside the frame are aligned here,
     * but `_fp` is wherever the stack pointer happened to be -- so `__attribute__((aligned))`, which
     * means the target's maximum and is 16 on i386, was landing on a 4-byte boundary. gcc's
     * nest-align-1.c checks the address itself, and it was a wrong answer rather than a refusal.
     */
    if (align > this.frameAlign) this.frameAlign = align;
    return off;
  }

  emit() {
    const pairs = this.ty.INT.size === 4 && !PAGED && !WINDOW && !globalThis.process?.env?.PRISM_NO_PAIR64;
    const was = P64.openPairs(pairs ? () => { const t = this.newTmp(); this.#declareTmp(t); return t; } : null);
    try { return this.#emit(); } finally { P64.closePairs(was); }
  }

  #emit() {
    let d = this.decl;

    /*
     * Borland inline assembly is lowered FIRST, into instructions and `if (flag) goto label`, so
     * that everything after this -- the escape analysis, flatten.js, the goto state machine -- sees
     * ordinary statements. Only in a model whose DGROUP sits at linear 0: there DS = SS = 0 and a near
     * address is its own linear address, which is what src/asm/borland.js is built on.
     */
    if (hasNode(d.body, 'asmborland')) {
      const model = this.ctx.model ?? 'i386';
      if (model !== 'dos16' && model !== 'dos16m') {
        unsup('Borland inline assembly outside a model with DGROUP at linear 0 (dos16, dos16m)');
      }
      let low;
      try { low = lowerBorlandAsm(d.body, { INT: this.ty.INT }); } catch (e) {
        if (e instanceof BorlandAsmError) unsup(`Borland inline assembly: ${e.message}`);
        throw e;
      }
      d = { ...d, body: low.body };
      this.decl = d;
      this.asm = low;
    }
    /*
     * Visual C++ inline assembly (src/asm/msvc.js): lowered the same way, in a flat 32-bit model only,
     * where a pointer is its linear address. Its register file is declared beside the frame.
     */
    if (hasNode(d.body, 'asmmsvc')) {
      if ((this.ctx.model ?? 'i386') !== 'i386') unsup('Visual C++ inline assembly outside the flat 32-bit model');
      let low;
      try { low = lowerMsvcAsm(d.body, { INT: this.ty.INT }); } catch (e) {
        if (e instanceof MsvcAsmError) unsup(`Visual C++ inline assembly: ${e.message}`);
        throw e;
      }
      d = { ...d, body: low.body };
      this.decl = d;
      this.asm = low;
      this.usesMsvcRegs = true;
    }

    /*
     * THE REGISTER FILE -- one per invocation, shared by the asm, Borland's pseudo-registers (_AX,
     * _AL, _ES...) and geninterrupt -- exists in a real-mode model only, and only in a function that
     * touches it. Whoever touches it is held to one rule first: a register is read only after this
     * function wrote it, and not across a C call (src/asm/borland.js firstUndefinedRead).
     */
    const realMode = ['dos16', 'dos16m', 'dos16l'].includes(this.ctx.model ?? 'i386');
    const declared = new Set();
    collectDeclNames(d.body, declared);
    for (const p of d.type.params) if (p.name) declared.add(p.name);
    this.isPseudo = (name) => realMode && PSEUDO.has(name) && !declared.has(name) && !this.ctx.globals.has(name);
    /*
     * A Borland `interrupt` function begins with the registers of the code it interrupted: its
     * prologue pushes them all and reloads DS. So in one, a register holds a value on entry -- the
     * interrupted code's -- and reading it first is not the undefined read it is elsewhere
     * (SDL_TimingService's `TimerVal = _CX`). src/env/pcirq.js hands those registers over.
     */
    this.isInterrupt = realMode && !!d.type.ret?.cv?.interrupt;
    // Registers the target states for this function on entry, from the shipped binary (compile.asmEntry).
    this.asmEntry = realMode ? this.ctx.asmEntry?.[d.name] ?? null : null;
    if (realMode && (this.asm || mentionsPseudo(d.body, this.isPseudo) || callsName(d.body, 'geninterrupt'))) {
      this.usesRegs = true;
      /*
       * Borland's harderr() documents one register its handler finds set: DI, the critical error's code
       * (id's USL_HardError reads _DI). No critical error is raised here, so there is no value to hand
       * over yet: entering such a handler any other way throws.
       */
      this.isHardErr = !this.ctx.asmEntry?.[d.name] && this.ctx.hardErrHandlers?.has(d.name);
      const entryRegs = this.isHardErr ? ['di'] : Object.keys(this.asmEntry ?? {}).filter((k) => !k.startsWith('_'));
      const why = firstUndefinedRead(d.body, { isPseudo: this.isPseudo, entryDefined: this.isInterrupt, entryRegs, keeps: this.ctx.asmKeeps });
      if (why) unsup(`a register value only Borland's code could supply: ${why}`);
    }

    /*
     * A label below the top level means the state machine cannot see it, so lower the whole body to
     * labels and gotos first — see flatten.js. Only functions that need it pay: everything else keeps
     * its structured emission, which is both faster and readable.
     *
     * Quake needs this for nine functions, six of them in the span renderer, where a label sits
     * inside a `do` loop the gotos jump around.
     */
    /*
     * ...and so does a `setjmp` below the top level. The state machine resumes a longjmp at a
     * numbered point between TOP-LEVEL statements, so a call nested in a branch used to be lifted
     * out in front of the statement that held it -- registered whether or not the branch ran, and
     * resumed at a point from which the branch's own condition was evaluated again. SDLPoP's
     * start_game is `if (first_start) { first_start = 0; setjmp(buf); } else { ...; longjmp(buf, -1); }`:
     * the longjmp came back to the `if`, found first_start clear, and took the longjmp again, for
     * ever. Flattened, the call is a top-level statement and the resume point is just after it.
     */
    /*
     * First, gotos as labelled blocks and loops (structure.js) -- forward, backward and into a switch,
     * the shapes structured code has -- so a function keeps its loops and V8 can optimise it. Only
     * where that does not apply is the body flattened into the state machine below, or its top-level
     * labels made the arms of one (planLabels). Not with setjmp: its resume points need the machine.
     */
    // Why this function ends up a state machine, if it does: the size report says it (PRISM_BIG_FUNCTIONS).
    this.machineWhy = null;
    if (findGoto(d.body)) {
      if (findSetjmpCall(d.body, this.ctx.builtins) !== null) this.machineWhy = 'setjmp';
      else {
        const why = {};
        // A threaded interpreter's `goto *table[op]` is a switch first (cgoto.js), when its labels allow it.
        const cg = globalThis.process?.env?.PRISM_NO_CGOTO ? null : switchComputedGotos(d.body, { intType: this.ty.INT });
        const st = structureGotos(cg ?? d.body, { intType: this.ty.INT, why });
        if (st && !needsFlattening(st) && !findGoto(st)) { d = { ...d, body: st }; this.decl = d; }
        else this.machineWhy = st ? 'gotos left after structuring' : `structure.js gave up: ${why.reason ?? 'no reason recorded'}`;
      }
    }
    if (needsFlattening(d.body) || nestedSetjmp(d.body, this.ctx.builtins)) {
      this.machineWhy ??= needsFlattening(d.body) ? 'a label below the top level' : 'setjmp below the top level';
      let sw = 0;
      const newTemp = (disc) => {
        // The discriminant is evaluated ONCE, into a real local, because the dispatch chain that
        // replaces the switch would otherwise re-evaluate it per comparison.
        const name = `_sw${sw++}$${d.name}`;
        // The temp keeps the discriminant's OWN type. Forcing it to int truncated a `switch` on a
        // long long to 32 bits -- silently, because the case values were being truncated to match.
        const dt = disc?.type ? this.ty.promote(this.ty.decay(disc.type)) : this.ty.INT;
        const type = T.isInteger(dt) ? dt : this.ty.INT;
        return {
          decl: { n: 'decls', decls: [{ n: 'vardecl', name, type, storage: null, init: { expr: disc } }] },
          ref: { n: 'ident', name, type },
        };
      };
      d = { ...d, body: flattenGotos(d.body, { unsup, newTemp }) };
      this.decl = d;
    }
    // A struct RETURN uses the sret convention: the caller supplies the buffer, because the callee's
    // own frame is released before the value could be read out of it.
    this.sret = T.isRecord(d.type.ret);
    const params = d.type.params.map((p, i) => (p.name ? paramIdent(p.name) : `_unused${i}`));
    if (this.sret) params.unshift('_sret');
    /* The static link comes FIRST, before even the sret buffer: it is the frame, not an argument. */
    if (this.parent) params.unshift('_up');
    // A variadic function takes the caller-packed argument buffer as a hidden last parameter, which
    // is what `va_start` resolves to.
    this.variadic = !!d.type.variadic;
    if (this.variadic) params.push('_va');

    // A 16-bit segmented pointer anywhere in the signature or the body: no answer this emitter could
    // give would be right, because there is no segmented model to give it in. Refused whole, by name.
    const seg = T.segModel(d.type) ?? segModelIn(d.body);
    if (seg) unsup(`a 16-bit ${seg} pointer (Borland segmented model)`);
    // Every Borland asm statement was lowered at the top of emit(); one left here is a lowering bug.
    if (hasNode(d.body, 'asmborland')) unsup('Borland inline assembly');
    if (hasNode(d.body, 'asmmsvc')) unsup('Visual C++ inline assembly');

    // Which locals escape? A scalar that is never `&`-taken can live in a JS var. Everything with
    // an address, and every aggregate, needs a slot. This single decision is the difference between
    // "a few times slower than native" and "tens of times".
    const escaped = new Set();
    collectAddressTaken(d.body, escaped);
    // A local the asm names is addressed, SS-relative, exactly as Borland addressed it.
    if (this.asm) for (const n of this.asm.names) escaped.add(n);
    this.escaped = escaped;
    /*
     * A function too big for TurboFan has its big switches' arms moved out (outline.js): V8 skips a
     * function above --max-optimized-bytecode-size without a word, and an interpreter's dispatch switch
     * is that function. Not with a static link, varargs, asm, goto machinery or setjmp: the arm's frame
     * would not be the one they need. The thresholds are AST nodes (outline.js countNodes).
     * If what is left is still that big, runs of its statements are moved out as REGIONS (outline.js
     * outlineRegions), whose locals are copied in and out rather than pinned -- not across a C++ try,
     * whose catch would see the copies a throw left behind, nor with Borland's register file.
     */
    this.outlineWhy = null;
    const bigBody = d.body?.n === 'block' && countNodes(d.body) >= OUTLINE.fn;
    if (bigBody && !this.parent) {
      this.outlineWhy = d.type.variadic ? 'variadic' : this.asm ? 'inline assembly' : this.ctx.outline === false ? 'outlining off'
        : findGoto(d.body) ? 'goto state machine' : findSetjmpCall(d.body, this.ctx.builtins) !== null ? 'setjmp' : null;
    }
    if (bigBody && !this.parent && !this.outlineWhy) {
      const localNames = new Set(d.type.params.map((p) => p.name).filter(Boolean));
      collectDeclNames(d.body, localNames);
      let oret = false;
      const o = outlineSwitches(d.body, { minSwitch: OUTLINE.sw, minArm: OUTLINE.arm, localNames, retType: d.type.ret,
        intType: this.ty.INT, fnType: d.type, name: (k) => `__prism_arm${k}` });
      if (o) {
        for (const a of o.arms) for (const r of a.refs) escaped.add(r);
        oret = o.oret;
        d = { ...d, body: o.body }; this.decl = d;
        if (globalThis.process?.env?.PRISM_OUTLINE_DEBUG) console.error(`outline: ${d.name}: ${o.arms.length} arms, ${countNodes(o.body)} nodes left`);
      }
      const why = callsName(d.body, '__prism_try_setjmp') || callsName(d.body, '__prism_seh_setjmp') ? 'a C++ try' : this.usesRegs ? 'the register file' : null;
      if (why) this.outlineWhy = `regions: ${why}`;
      else {
        // what cannot be copied as one value: a structure parameter, a variable-length array
        const noTransfer = new Set(d.type.params.filter((p) => p.name && T.isRecord(p.type)).map((p) => p.name));
        walkDecls(d.body, (v) => { if (hasVla(v.type)) noTransfer.add(v.name); });
        const r = outlineRegions(d.body, { target: OUTLINE.rgn, min: OUTLINE.rmin, localNames, noTransfer, retType: d.type.ret,
          intType: this.ty.INT, fnType: d.type, name: (k) => `__prism_rgn${k}` });
        if (r) {
          oret ||= r.oret;
          d = { ...d, body: r.body }; this.decl = d;
          if (globalThis.process?.env?.PRISM_OUTLINE_DEBUG) console.error(`outline: ${d.name}: ${r.regions.length} regions, ${r.left} nodes left`);
        }
      }
      if (oret) {
        escaped.add('__prism_oret');
        d = { ...d, body: { ...d.body, items: [{ n: 'decls', decls: [{ n: 'vardecl', name: '__prism_oret', type: d.type.ret, storage: null, init: null }] }, ...d.body.items] } };
        this.decl = d;
      }
    }
    /*
     * A nested function reaches the enclosing frame through MEMORY and nothing else, so every name
     * it mentions has to be in a slot rather than a JS variable. Collected before the body is
     * walked, because the decision is made when each declaration is emitted.
     */
    for (const it of nestedDefs(d.body)) collectNestedRefs(it.body, escaped);

    const pre = [], preCopy = [];
    /*
     * Once one parameter of a fixed-argument function has its address taken, ALL of them live in memory,
     * laid out as i386 cdecl and stdcall pass them: in order, each in its own 4-byte-aligned slot (2 on a
     * 16-bit target), a structure in place. .kkrieger's Mesh_Cube walks tx, ty, tz as (&tx)[j] -- undefined in C, and the
     * stack layout of the compilers it was written for; with only tx in memory, (&tx)[1] read 0.
     */
    const block = !this.variadic && d.type.params.some((p) => p.name && escaped.has(p.name)) ? new Map() : null;
    if (block) {
      // the stack's unit: 4 bytes on i386, 2 for a 16-bit target's pushes
      const u = this.ty.INT.size, round = (n) => Math.ceil(n / u) * u;
      const total = d.type.params.reduce((s, p) => s + round(p.type.size), 0);
      let at = this.slot(total, u);
      for (const p of d.type.params) { block.set(p, at); at += round(p.type.size); }
    }
    for (const p of d.type.params) {
      if (!p.name) continue;
      if (block) {
        if (p.type.k === 'array') unsup('an array parameter by value');
        const off = block.get(p);
        this.locals.set(p.name, { kind: 'slot', off, type: p.type });
        if (T.isRecord(p.type)) preCopy.push({ off, size: p.type.size, from: paramIdent(p.name) });
        // a narrow integer is in its slot as the caller pushed it, widened to a whole int
        else if (T.isInteger(p.type) && p.type.size < this.ty.INT.size) pre.push({ off, type: this.ty.INT, from: coerce(this.ty, paramIdent(p.name), p.type, this.ty.INT), p });
        else pre.push({ off, type: p.type, from: paramIdent(p.name), p });
        continue;
      }
      if (T.isRecord(p.type)) {
        // The caller already made a fresh copy, so the callee may modify it in place — no second
        // copy is needed, and `&param` is simply that address.
        this.locals.set(p.name, { kind: 'aggparam', js: paramIdent(p.name), type: p.type });
        continue;
      }
      if (p.type.k === 'array') unsup('an array parameter by value');
      /*
       * A VARIADIC function's named parameter whose address is taken lives where i386 cdecl puts
       * it: in the caller's argument block, just below the variadic ones (#packVarargs reserves the
       * room). Quake III's VM_Call hands &callnum to its bytecode interpreter, which reads the
       * arguments that follow callnum straight out of memory -- undefined in C, and exactly the
       * stack layout of the i386 compilers it was written for.
       */
      if (this.variadic && escaped.has(p.name)) {
        const at = this.#namedArgLayout(d.type).find((x) => x.p === p);
        const js = `((_va-${at.below})|0)`;
        this.locals.set(p.name, { kind: 'aggparam', js, type: p.type, below: at.below });
        this.vaNamed = (this.vaNamed ?? []).concat({ js, type: p.type, from: paramIdent(p.name), below: at.below });
        continue;
      }
      if (escaped.has(p.name)) {
        const off = this.slot(p.type.size, p.type.align);
        this.locals.set(p.name, { kind: 'slot', off, type: p.type });
        pre.push({ off, type: p.type, from: paramIdent(p.name), p });
      } else if (is64(p.type) && P64.pairsOn()) {
        const js = `_v_${this.#uniq(p.name)}`, from = paramIdent(p.name);
        this.out.push(`var ${js}=Number(BigInt.asIntN(32,${from})),${js}$h=Number(BigInt.asIntN(32,${from}>>32n));`);
        (this.halved ??= []).push({ v: js, from });
        this.locals.set(p.name, { kind: 'var', js: P64.variable(js, p.type.signed), type: p.type });
      } else {
        this.locals.set(p.name, { kind: 'var', js: paramIdent(p.name), type: p.type });
      }
    }

    // compile.ir: the same function by way of the IR (src/ir/), or null where the IR does not reach yet.
    if (this.ctx.ir) {
      const self = this.ctx.ir(this, this.#irServices(), { decl: d, params, pre, preCopy });
      if (self !== null) return this.#withNested(d, self);
    }

    // A region's copies of the enclosing function's variables, loaded from the cells the caller filled.
    // Every way out of a region is a `return` of its exit code; each leaves through one labelled block,
    // after which the ones the region may assign are stored back, once.
    if (this.parent && this.ctx.transfer) {
      const back = [];
      for (const x of this.ctx.transfer) {
        const js = `_v_${this.#uniq(x.name)}`;
        this.locals.set(x.name, { kind: 'var', js: x.cells.length > 1 ? P64.variable(js, x.type.signed) : js, type: x.type });
        const names = [js, `${js}$h`];
        for (const [k, c] of x.cells.entries()) this.out.push(`var ${names[k]}=${c};`);
        if (x.write) back.push(...x.cells.map((c, k) => `${c}=${names[k]};`));
      }
      this.xferOut = back.join('');
    }

    // `goto` is emitted as a state machine over the function's TOP-LEVEL statements: a labelled
    // `for(;;) switch(_pc)`, where a jump sets _pc and `continue`s. JS switch fallthrough reproduces
    // C label fallthrough exactly, and `continue _top` from inside a nested loop unwinds it — which
    // is what a goto out of a loop must do. A label nested inside a block or loop would need real
    // control-flow flattening and is still refused.
    this.labels = this.#planLabels(d.body);
    if (this.labels) {
      this.out.push('var _pc=0;');
      if (this.hasSetjmp) this.out.push('var _sjv=0;');
      this.out.push(this.hasSetjmp ? '_top: for(;;){ try{ switch(_pc){' : '_top: for(;;){ switch(_pc){');
      for (const [k, seg] of this.labels.segments.entries()) {
        // The registration runs at the END of the previous segment, which is where a fall-through
        // arrives from — so a setjmp is recorded before its own case is ever entered.
        if (seg.pre && this.ctx.builtins.get(seg.pre.fn.name)?.fork) {
          // fork as vfork (src/env/kernel.js): the runtime gives its first return -- 0, the child's way,
          // with the resume point recorded -- and the exec that ends the child resumes here with the pid.
          this.out.push(`_sjv=M.rt.__prism_fork(_fp,${k});`);
        } else if (seg.pre) {
          const env = this.#rvalForCall(seg.pre.args[0], this.ty.ptr(this.ty.INT));
          this.out.push(`_sjv=0; M.rt.__prism_setjmp(${env},_fp,${k});`);
        }
        this.out.push(`case ${k}:`);
        this.curSegment = k;
        for (const item of seg.items) this.#item(item, escaped);
      }
      if (this.hasFork) this.out.push(FORK_LEFT);
      if (this.hasSetjmp) {
        // A longjmp aimed at THIS frame resumes; anything else keeps unwinding. The stack pointer is
        // put back to this frame's base, because everything the abandoned path pushed is gone.
        this.out.push(`} }catch(_e){${this.hasFork ? ' _e=M.rt.__prism_fork_lost(_fp,_e);' : ''} if(_e&&_e.__prismJmp===_fp){ _sjv=_e.val; _pc=_e.pc; M.sp=_e.sp; continue _top; } throw _e; } break _top; }`);
      } else {
        this.out.push('} break _top; }');
      }
    } else {
      if (this.xferOut != null) {
        this.out.push('var _xr=0;_xo:{');
        this.#block(d.body, escaped);
        this.out.push(`}${this.xferOut}`, FRAME_RESTORE, 'return _xr;');
      } else this.#block(d.body, escaped);
    }
    this.out = numberTemps(this.out);
    if (this.ctx.poolTemps !== false && !globalThis.process?.env?.PRISM_NO_POOL_TEMPS) this.out = poolTemps(this.out);

    const body = [];
    // Aligning DOWN is always safe: it only moves the frame further from the stack pointer. But then
    // _fp+frameSize is NOT the caller's stack pointer, and the epilogue must give back exactly that one:
    // two callees of different sizes called in turn would otherwise each round it down a little more,
    // and a loop of such calls walks the stack pointer down without bound (QuickJS: 7 bytes per
    // charCodeAt, its stack guard firing after ~150000 calls with no recursion at all).
    const aligned = this.frameAlign > 4;
    body.push(aligned
      ? `var _sp=M.sp|0,_fp=(_sp-${this.frameSize})&${~(this.frameAlign - 1)}|0;`
      : `var _fp=M.sp-${this.frameSize}|0;`);
    if (this.frameSize) body.push(`M.sp=_fp;`);
    // Under a 16-bit model the stack is a few kilobytes of DGROUP with the near heap right below it:
    // running past its floor would write the heap, silently. i386's megabyte is left unchecked.
    if (this.frameSize && this.ty.INT.size === 2) body.push(`if(_fp<${this.mod.stackLimit})M.stackOverflow(_fp);`);
    body.push(...this.#registerPrelude(this.out));
    for (const p of pre) body.push('  ' + storeExpr(`(_fp+${p.off}|0)`, p.type, coerce(this.ty, p.from, p.type, p.type)) + ';');
    for (const p of preCopy) body.push(`  ${copyDone(`(_fp+${p.off}|0)`, p.from, p.size)};`);
    for (const p of this.vaNamed ?? []) body.push('  ' + storeExpr(p.js, p.type, coerce(this.ty, p.from, p.type, p.type)) + ';');
    body.push(...this.out.map(l => '  ' + l));
    body.push('  ' + FRAME_RESTORE);
    body.push(`  return ${this.#registerReturn() ??
      (d.type.ret.k === 'void' ? '' : (is64(d.type.ret) ? '0n' : '0'))};`);

    // Now the frame's final size is known, so every epilogue marker becomes the one right value.
    // With no frame at all the restore is a no-op assignment and is dropped rather than emitted.
    // alloca (and a VLA, which is alloca'd) moves M.sp below the frame, so a function that calls it
    // must restore M.sp at exit even when it has no frame of its own -- otherwise every call leaks
    // its allocation (QuickJS's js_call_bound_function, which copies its arguments with alloca).
    const usesAlloca = this.out.some(l => String(l).includes('M.rt.alloca('));
    const restore = !this.frameSize && !usesAlloca ? '' : aligned ? 'M.sp=_sp;' : `M.sp=_fp+${this.frameSize}|0;`;
    // With no frame, `var _fp=M.sp-0|0` is dropped too when nothing else reads _fp (a setjmp, an alloca,
    // a nested function or an asm block still does): one load and one variable fewer on every call.
    const rest = body.slice(1).join('\n').split(FRAME_RESTORE).join(restore);
    const text = !this.frameSize && !/\b_[fs]p\b/.test(rest) ? rest : `${body[0]}\n${rest}`;
    const self = `function ${jsIdent(d.name)}(${params.join(',')}){\n${text}\n}`;
    this.irShadow?.(self);
    return this.#withNested(d, self);
  }

  /** What emission and the IR's lowering (src/ir/lower.js) both decide through this function's state. */
  #irServices() {
    return {
      uniq: (n) => this.#uniq(n), planLabels: (b) => this.#planLabels(b), xferCells: (l) => this.#xferCells(l),
      promotedAt: (a, t) => this.#promotedAt(a, t), objectAt: (a, t) => this.#objectAt(a, t),
      noteBuiltinRef: (n, f) => this.#noteBuiltinRef(n, f), builtinAddr: (n) => this.#builtinAddr(n),
      stringAddr: (e) => this.#stringAddr(e), elidable: (t, it) => this.#elidable(t, it), expected: (e) => this.#expected(e),
      reversedShift: (op, n) => this.#reversedShift(op, n), namedArgLayout: (ft) => this.#namedArgLayout(ft),
      asmIns: (ins) => this.#asmIns(ins), sseParts: (ins) => (ins.isa === 'msvc' ? sseParts(ins, this.#msvcEnv()) : null), gnuAsm: (st) => this.#gnuAsmLines(st), registerPrelude: (out) => this.#registerPrelude(out), registerReturn: () => this.#registerReturn(),
    };
  }

  /** A function's text with those of the functions nested in it or moved out of it. */
  #withNested(d, self) {
    /*
     * The nested functions, now that every slot offset this frame will ever hand out is settled.
     * They are siblings in the emitted JavaScript, not closures: a closure would capture the JS
     * variables, and what a nested C function needs is the FRAME.
     */
    for (const { jsName, decl, scope, transfer } of this.nested.values()) {
      if (this.parent && !transfer) unsup('a nested function inside a nested function');
      const child = new FunctionEmitter(this.mod, { ...decl, name: jsName },
        { ...this.ctx, parentEmitter: this, parentScope: scope, transfer: transfer ?? null });
      this.extra.push(child.emit());
      for (const x of child.extra) this.extra.push(x);
    }
    if (!this.parent) this.#sizeReport(d.name, self);
    if (this.xferCells) {
      const A = { i: 'Int32Array', f: 'Float64Array', b: 'BigInt64Array', u: 'BigUint64Array' };
      const decls = Object.entries(this.xferCells.n).filter(([, n]) => n).map(([k, n]) => `$x${k}$${jsIdent(d.name)}=new ${A[k]}(${n})`);
      this.extra.push(`var ${decls.join(',')};`);
    }
    // a nested function's own nested ones go up through `extra`, which its parent collects
    if (this.parent) return self;
    return this.extra.length ? [self, ...this.extra].join('\n') : self;
  }

  /**
   * Split a function body at its top-level labels. Returns null when the function has no labels, and
   * throws when a label sits inside a nested block — that case needs control-flow flattening.
   */
  /**
   * Where a region's copy of local `l` passes: a cell (two for a 64-bit one's halves) of a typed array of this function's, at module
   * level -- one per worker, so per thread. A cell is live only from its store to the load that
   * immediately follows it (the region's entry, or the caller right after the call returns), so a
   * recursive call through the region cannot disturb one in use. A value of a local's type is the
   * same number after the round trip: ints are int32 (unsigned too), floats are doubles.
   */
  #xferCells(l) {
    const cells = (this.xferCells ??= { map: new Map(), n: { i: 0, f: 0, b: 0, u: 0 } });
    let c = cells.map.get(l);
    if (!c) {
      const t = l.type, halves = P64.halves(l.js);
      const kind = halves ? 'i' : is64(t) ? (t.signed ? 'b' : 'u') : T.isFloat(t) ? 'f' : 'i';
      c = (halves ?? [l.js]).map(() => `$x${kind}$${jsIdent(this.decl.name)}[${cells.n[kind]++}]`);
      cells.map.set(l, c);
    }
    return c;
  }

  /**
   * The size report: V8 never optimises a function whose bytecode is above --max-optimized-bytecode-size
   * (60 KB), and says nothing. Emitted JavaScript is about one byte of bytecode a character (MIRAGE's
   * recompiled Lode Runner: 0.95, from --print-bytecode), so the JS size is the estimate. Every piece
   * of at least 60 KB -- the function and each arm or region moved out of it -- goes to mod.bigFunctions;
   * PRISM_BIG_FUNCTIONS=<KB> also prints a line for each piece of at least that many KB to stderr.
   */
  #sizeReport(name, self) {
    const env = globalThis.process?.env?.PRISM_BIG_FUNCTIONS;
    const print = env ? (Number(env) || 60) : Infinity;
    const pieces = [[name, self], ...this.extra.map((x) => [/^function ([^(]+)\(/.exec(x)?.[1] ?? '?', x])];
    const arms = this.extra.filter((x) => /^function \S*__prism_arm\d+\(/.test(x)).length;
    const regions = this.extra.filter((x) => /^function \S*__prism_rgn\d+\(/.test(x)).length;
    for (const [n, text] of pieces) {
      const kb = text.length / 1024;
      if (kb < Math.min(60, print)) continue;
      const row = { name: n, of: name, kb: +kb.toFixed(1), machine: n === name ? this.machineWhy ?? (this.labels ? 'labels' : null) : null,
        arms: n === name ? arms : 0, regions: n === name ? regions : 0, why: n === name ? this.outlineWhy ?? null : null };
      if (kb >= 60) (this.mod.bigFunctions ??= []).push(row);
      if (kb >= print) {
        globalThis.process?.stderr?.write(`prism-size: ${n} ${row.kb} KB${row.machine ? `, state machine (${row.machine})` : ''}` +
          `${row.arms ? `, ${row.arms} switch arms outlined` : ''}${row.regions ? `, ${row.regions} regions outlined` : ''}` +
          `${row.why ? `, not split: ${row.why}` : ''}${n !== name ? ` (moved out of ${name})` : ''}\n`);
      }
    }
  }

  #planLabels(body) {
    // A `label` node wraps the statement that follows it, so flatten it back into a marker plus
    // that statement before splitting.
    //
    // A statement containing a `setjmp` call also becomes a boundary: longjmp must resume just after
    // the call, and a numbered dispatch point is exactly what the goto machinery already provides.
    // The call itself is lifted out and replaced by `_sjv`, so `if (setjmp(e)) return;` becomes
    // "register, then fall into a case whose first act is to test _sjv".
    const flat = [];
    const walk = (items) => {
      for (const it of items) {
        if (it.n === 'label') { flat.push({ mark: it.name }); walk([it.body]); continue; }
        const sj = findSetjmpCall(it, this.ctx.builtins);
        if (sj) flat.push({ sj });
        flat.push(it);
      }
    };
    walk(body.items);
    const names = flat.filter(x => x.mark).map(x => x.mark);
    this.hasSetjmp = flat.some(x => x.sj);
    this.hasFork = flat.some((x) => x.sj && this.ctx.builtins.get(x.sj.fn.name)?.fork);
    if (!names.length && !this.hasSetjmp) {
      // A goto with no TOP-LEVEL label means the label is nested inside a block or loop, which needs
      // real control-flow flattening. Say that, rather than the misleading "no label in this
      // function" this used to report.
      if (findGoto(body)) unsup('a label nested inside a block');
      return null;
    }

    // Every goto in the function must target one of these top-level labels.
    for (const target of collectGotoTargets(body)) {
      if (!names.includes(target)) unsup(`goto into a nested block ('${target}')`);
    }

    const segments = [{ pre: null, items: [] }];
    const index = new Map();
    for (const x of flat) {
      if (x.mark) { index.set(x.mark, segments.length); segments.push({ pre: null, items: [] }); continue; }
      if (x.sj) { segments.push({ pre: x.sj, items: [] }); continue; }
      segments[segments.length - 1].items.push(x);
    }
    return { segments, index };
  }

  // ------------------------------------------------------------- statements

  #block(node, escaped) {
    for (const item of node.items) this.#item(item, escaped);
  }

  #item(item, escaped) {
    switch (item.n) {
      case 'vardecl': return this.#localDecl(item, escaped);
      case 'typedef': case 'tagdecl': return;
      case 'func': {
        /*
         * A GNU nested function. It becomes a top-level JS function whose first parameter is this
         * frame, and every reference it makes to an enclosing local goes through that -- which is
         * why those locals were forced into slots before the body was walked.
         *
         * Emitted AFTER this function's body, because the slot offsets it will refer to are only
         * final once every declaration has been seen.
         */
        if (!item.body) return;
        const jsName = `${this.decl.name}$${item.name}`;
        /*
         * The visible locals are captured HERE, at the point of declaration, because that is C's
         * scope and not the one that will exist later: a nested function declared inside a block is
         * emitted after the whole body, by which time #scoped has unwound that block and the names
         * it could see are gone from the map.
         */
        this.nested.set(item.name, { jsName, decl: item, scope: new Map(this.locals) });
        return;
      }
      default: return this.#stmt(item, escaped);
    }
  }

  #localDecl(d, escaped) {
    /*
     * A FUNCTION declared at block scope declares the external function — it never creates an object,
     * and it needs no `extern` keyword to do so, because a function declaration is extern by default.
     * Requiring the keyword turned Doom's
     *
     *     void V_MarkRect(int, int, int, int);      // inside wipe_ScreenWipe's body
     *
     * into a local variable holding zero, and the next line called through it. The symptom was
     * "call through a non-function pointer 0x0" inside the melt effect, which pointed at the dispatch
     * table three lines below — the table was perfectly correct.
     *
     * Declaring nothing here is the fix: the name then resolves through the ordinary function lookup.
     */
    if (d.type.k === 'func') return;

    if (d.storage === 'extern') {
      // `extern` inside a block REFERS to the file-scope object; it does not create one. Giving it
      // a private global shadowed the real `v` and gcc's scope-1.c exists to catch exactly that.
      const g = this.ctx.globals.get(d.name);
      if (g) { this.locals.set(d.name, { kind: 'global', addr: g.addr, type: g.type }); return; }
      const f = this.ctx.funcs.get(d.name);
      if (f) { this.locals.set(d.name, { kind: 'global', addr: f.addr, type: f.type }); return; }
      // ...or to an object another OBJECT FILE defines -- an assembly module's public, a MakeOBJ
      // resource -- which no C unit declares at file scope: Keen Dreams' USL_CtlHButtonCustom
      // declares `extern char far gametext` inside the block that uses it.
      const linked = this.mod.symbols.get(d.name);
      if (linked?.kind === 'var') { this.locals.set(d.name, { kind: 'global', addr: linked.addr, type: d.type }); return; }
      // Nothing to bind to: leave the name unresolved so a use reports it rather than reading a
      // silently invented object.
      return;
    }
    if (d.storage === 'static') {
      // A static local is a global with a private name; its address must survive the call. The name
      // has to be unique within the FUNCTION, not just the block: two `static int i;` in sibling
      // blocks are two objects, and one symbol for both would silently share their storage.
      const sym = this.mod.defineGlobal(`${this.decl.name}.${this.#uniq(d.name)}`, d.type, undefined, { far: !!d.far });
      this.locals.set(d.name, { kind: 'global', addr: sym.addr, type: d.type });
      if (d.init) this.initStatic(sym.addr, d.type, d.init);
      return;
    }
    checkWide(d.type);
    /*
     * A VARIABLE-LENGTH ARRAY: the extent is not known until the declaration runs, so the storage
     * cannot be a frame slot. It is alloca'd, which puts it on the same shadow stack the frame is on
     * and therefore releases it when the function returns -- which is exactly a VLA's lifetime.
     *
     * The local is then recorded as an ADDRESS IN A VARIABLE, which is the shape a by-value struct
     * parameter already uses, so indexing, decay and `&x` all work without another case.
     *
     * ANY extent may vary (`int a[n][m]`, `T a[2][n]`): each is evaluated once, here, and the size in
     * bytes of every level whose size is not a constant goes into a variable named on that level's
     * type (vlaSize) -- the row stride indexing and pointer arithmetic step by (stride), and what
     * `sizeof` reports. The type is this declaration's own (the parser makes one per declarator).
     */
    if (d.type.k === 'array' && hasVla(d.type)) {
      if (d.init) unsup('an initialiser on a variable-length array');
      const js = `_vla${this.marks++}`;
      const levels = [];
      for (let t = d.type; t.k === 'array'; t = t.of) levels.push(t);
      const elem = levels[levels.length - 1].of;
      if (elem.size == null) unsup('a variable-length array of an element with no size');
      let size = String(elem.size);
      for (let k = levels.length - 1; k >= 0; k--) {
        const lv = levels[k];
        if (lv.vla) {
          const c = this.#rval(lv.vla);
          this.out.push(`var ${js}_c${k}=(${c.js})|0;`);
          size = `Math.imul(${js}_c${k},${size})`;
        } else size = `Math.imul(${lv.n},${size})`;
        if (lv.size == null) {
          this.out.push(`var ${js}_s${k}=${size}|0;`);
          size = lv.vlaSize = `${js}_s${k}`;
          if (lv.origin) lv.origin.vlaSize = size;   // flatten.js renamed the variable and copied its type
        } else size = String(lv.size);
      }
      /*
       * Re-executing the declaration ends the PREVIOUS object's lifetime -- that is what a loop or
       * a backward `goto` does -- so the previous instance is popped, but only when it is still the
       * topmost thing on the shadow stack. Then nothing else can be living below it, and the pop
       * cannot free storage some other declaration is still using.
       *
       * Without it a VLA in a `goto` loop allocates a million times and overflows the shadow stack
       * (gcc's 20040811-1.c). The two variables are function-scoped, so a recursive call gets its
       * own pair and sees no previous instance of its own.
       */
      this.out.unshift(`var ${js}_a=0,${js}_e=0;`);
      this.out.push(`if(${js}_a===M.sp)M.sp=${js}_e;`);
      this.out.push(`${js}_e=M.sp;`);
      this.out.push(`var ${js}=${js}_a=M.rt.alloca(${d.type.vlaSize});`);
      this.locals.set(d.name, { kind: 'aggparam', js, type: d.type });
      return;
    }
    const isAggregate = d.type.k === 'array' || T.isRecord(d.type);
    if (isAggregate || escaped.has(d.name)) {
      if (d.type.size == null) unsup('a local of incomplete type');
      const off = this.slot(d.type.size, d.type.align);
      this.locals.set(d.name, { kind: 'slot', off, type: d.type });
      if (d.init) this.#initDynamic(`(_fp+${off}|0)`, d.type, d.init);
      return;
    }
    /*
     * A JS `var` is FUNCTION-scoped, so two C locals of the same name in different blocks cannot
     * share one. `$` is the separator because no C identifier can contain it.
     */
    const js = `_v_${this.#uniq(d.name)}`;
    const pair = is64(d.type) && P64.pairsOn();
    this.locals.set(d.name, { kind: 'var', js: pair ? P64.variable(js, d.type.signed) : js, type: d.type });
    /*
     * A scalar's initialiser may be "optionally enclosed in braces" (C89 3.5.7), as the slot path
     * (#initDynamic) already allowed: Blender writes `PyGILState_STATE gilstate = {0};`. `{}` is zero.
     */
    let e = d.init?.expr;
    if (d.init?.items) {
      const v = d.init.items[0]?.value;
      if (d.init.items.length > 1 || v?.items) unsup('a scalar initialised by more than one braced value');
      e = v?.expr;
    }
    const init = e ? this.#rvalCoerced(e, d.type) : (is64(d.type) ? '0n' : '0');
    if (pair) {
      const p = P64.pairOf(init);
      this.out.push(`${p.seq.length ? `${p.seq.join(',')};` : ''}var ${js}=${p.lo},${js}$h=${p.hi};`);
      return;
    }
    this.out.push(`var ${js}=${init};`);
  }

  /** An assignment to a JS variable, as an expression whose value is the variable's. */
  #setVar(varJs, v, type) {
    const names = P64.halves(varJs);
    return names ? P64.spell(P64.into(names, P64.pairOf(v)), type.signed) : `(${varJs}=${v})`;
  }

  /**
   * A name unique within this function: `w`, then `w$1`, `w$2`.
   *
   * C lets a block redeclare a name it shadows, and the emitter's `locals` map and JS variable names
   * are both flat over the function. PuTTY's terminal.c has a `char buf[2]` inside a block of a
   * function whose outer `buf` is a struct, and every use of the outer one after that point resolved
   * to the inner type.
   */
  #uniq(name) {
    const n = this.nameSeq.get(name) ?? 0;
    this.nameSeq.set(name, n + 1);
    return n ? `${name}$${n}` : name;
  }

  /**
   * Run `fn` with a nested declaration scope: whatever it declares is forgotten on the way out, and
   * whatever it shadowed comes back. Costs one Map copy per block, which is compile time and small
   * beside the source this emitter writes.
   */
  #scoped(fn) {
    const outer = this.locals;
    this.locals = new Map(outer);
    try { fn(); } finally { this.locals = outer; }
  }

  #initDynamic(addr, type, init, zeroed = false) {
    if (init.n === 'init') {
      const isAggregate = type.k === 'array' || T.isRecord(type);
      if (isAggregate) {
        // `struct box c = b;` and `char s[8] = "abc";` are copies, not stores.
        let str = init.expr;
        while (type.k === 'array' && str.n === 'cast') str = str.expr;      // a member's string comes converted to its type
        if (str.n === 'str') {
          const src = this.#stringAddr(str);
          const wideAll = str.parts.some(pp => isWideLiteral(pp.v));
          const elem = wideAll ? 4 : 1;
          let n = 0;
          for (const part of str.parts) n += literalBytes(part.v, wideAll).bytes.length;
          const len = Math.min(n + elem, type.size);
          // What the string leaves of the array is zero, as a brace leaves it (C99 6.7.8p21).
          if (len < type.size && !zeroed) this.out.push(`${zeroDone(`(${addr}+${len}|0)`, type.size - len)};`);
          this.out.push(`M.copy(${addr},${src},${len});`);
          return;
        }
        // A COMPLEX initialiser is an expression, not a place: `_Complex double z = 3.0 + 4.0i;`
        // computes a value whose address is the result, and a real one converts.
        if (T.isComplex(type)) {
          const v = this.#cxConvert(this.#rval(init.expr), type);
          this.out.push(`${copyDone(addr, v.js, type.size)};`);
          return;
        }
        const r = this.#lval(init.expr);
        this.out.push(`${copyDone(addr, r.addr, type.size)};`);
        return;
      }
      this.out.push(storeExpr(addr, type, this.#rvalCoerced(init.expr, type)) + ';');
      return;
    }
    // A brace initializer: zero the object, then write the listed members.
    this.out.push(`${zeroDone(addr, type.size)};`);
    this.#initList(addr, type, init);
  }

  /**
   * Fill one elided aggregate from `items` starting at `i`, and return the index of the first item
   * it did not take. The dynamic twin of #staticElided, and it exists for the same reason: `struct s
   * s = { 1, 2, 3, 4 };` where the member is `int f[4]` hands the four scalars to the ARRAY, and
   * before this the member was handed the first one and storeExpr was asked for an int[4] accessor.
   */
  #initElided(addr, type, items, i) {
    if (type.k === 'array') {
      const n = type.n ?? 0;
      for (let idx = 0; idx < n && i < items.length; idx++) {
        const it = items[i];
        if (it.designators) return i;                 // a designator belongs to the outer object
        const off = `(${addr}+${idx * type.of.size}|0)`;
        if (it.value.n === 'initlist') { this.#initList(off, type.of, it.value); i++; }
        else if (this.#elidable(type.of, it)) i = this.#initElided(off, type.of, items, i);
        else { this.out.push(storeExpr(off, type.of, this.#rvalCoerced(it.value.expr, type.of)) + ';'); i++; }
      }
      return i;
    }
    const named = type.fields.filter(f => f.width !== 0
      && (f.name || (f.bits === undefined && T.isRecord(f.type))));
    const upto = type.k === 'union' ? Math.min(1, named.length) : named.length;
    for (let k = 0; k < upto && i < items.length; k++) {
      const it = items[i];
      if (it.designators) return i;
      const f = named[k];
      if (f.flexible) unsup('initialising a flexible array member in a local');
      if (f.bits !== undefined) {
        this.#initBitfield(addr, f, this.#rvalCoerced(it.value.expr, f.type));
        i++;
      } else {
        const off = `(${addr}+${f.offset}|0)`;
        if (it.value.n === 'initlist') { this.#initList(off, f.type, it.value); i++; }
        else if (this.#elidable(f.type, it)) i = this.#initElided(off, f.type, items, i);
        else if (T.isRecord(f.type) || f.type.k === 'array') { this.#initDynamic(off, f.type, it.value); i++; }
        else { this.out.push(storeExpr(off, f.type, this.#rvalCoerced(it.value.expr, f.type)) + ';'); i++; }
      }
    }
    return i;
  }

  #initList(addr, type, init) {
    // `{ "Hi!" }` fills a character array as "Hi!" does (C11 6.7.9p14): #staticList's rule, for a
    // local. Without it the string decayed to its address and a byte of that landed in element 0.
    if (type.k === 'array' && type.of.k === 'scalar' && (type.of.size === 1 || type.of.size === 4)
        && init.items.length === 1 && !init.items[0].designators) {
      let e = init.items[0].value?.expr;
      while (e && e.n === 'cast') e = e.expr;
      if (e && e.n === 'str') { this.#initDynamic(addr, type, { n: 'init', expr: e }, true); return; }
    }
    if (type.k === 'array') {
      let idx = 0;
      for (let i = 0; i < init.items.length; i++) {
        const it = init.items[i];
        if (it.designators) idx = it.designators[0].index ?? idx;
        /*
         * A GNU RANGE designator, `[1 ... 5] = v`. The initialiser is evaluated ONCE -- gcc's
         * `[0 ... 3] = next()` calls next once and stores its result four times -- so the first
         * element is written the ordinary way and the rest are COPIES of it. That is also what makes
         * a braced list in a range cost one initialisation instead of one per element.
         */
        const hi = it.designators?.[0]?.indexHi;
        if (hi !== undefined) {
          if (hi - idx > 65536) unsup('an array range designator wider than 65536 elements');
          const first = `(${addr}+${idx * type.of.size}|0)`;
          if (it.value.n === 'initlist') this.#initList(first, type.of, it.value);
          else if (type.of.k === 'array' || T.isRecord(type.of)) this.#initDynamic(first, type.of, it.value);
          else this.out.push(storeExpr(first, type.of, this.#rvalCoerced(it.value.expr, type.of)) + ';');
          for (let k = idx + 1; k <= hi; k++) {
            this.out.push(`M.copy((${addr}+${k * type.of.size}|0),${first},${type.of.size});`);
          }
          idx = hi + 1;
          continue;
        }
        const off = `(${addr}+${idx * type.of.size}|0)`;
        if (it.value.n === 'initlist') this.#initList(off, type.of, it.value);
        // An element that takes items from THIS list with no braces of its own: `struct pt a[2] =
        // {1,2,3,4}` gives the first two to a[0]. Brace elision, C89 6.7.8p17.
        else if (this.#elidable(type.of, it)) i = this.#initElided(off, type.of, init.items, i) - 1;
        // An AGGREGATE element is a copy, not a store: `char name[23][8] = {"e2m1", ...}` gives each
        // row a string literal, and storeExpr has no accessor for a char[8]. Doom's D_DoomMain has
        // exactly that table, and it is the function that starts the game.
        else if (type.of.k === 'array' || T.isRecord(type.of)) this.#initDynamic(off, type.of, it.value);
        else this.out.push(storeExpr(off, type.of, this.#rvalCoerced(it.value.expr, type.of)) + ';');
        idx++;
      }
      return;
    }
    if (T.isRecord(type)) {
      // Bitfields ARE initialisable members and must not be filtered out: skipping them left
      // `struct { signed s:3; unsigned u:3; } x = {-1,-1}` completely unwritten.
      /*
       * The members an initialiser list walks, one per OFFSET.
       *
       * An anonymous union is flattened into its parent's field list by the parser, which is what
       * makes `v.c` resolve without a path -- but it also loses the grouping, and positional
       * initialisation needs it:
       *
       *     struct { int a, b; union { int c, d; }; struct S1 s; } v = {1, 2, 3, {4, 5}};
       *
       * Here `c` and `d` share an offset and between them take ONE item; the braced pair belongs to
       * `s`. Without the grouping the pair went to `d`, which overwrote `c` -- a silently wrong
       * object where the previous code had at least refused. Two members at one offset inside a
       * struct can only have come from a union.
       */
      /*
       * Two fields of a STRUCT at one offset can only have come from an anonymous union, which the
       * parser folds into the parent's field list -- so the second is dropped rather than given the
       * next item.
       *
       * BITFIELDS ARE THE EXCEPTION AND THEY ARE NOT RARE. `struct { unsigned a:1, b:2, c:3; }`
       * packs all three into one storage unit, so all three report offset 0, and deduplicating by
       * offset alone silently dropped every bitfield after the first: `{1, 2, 3}` initialised to
       * 1, 0, 0. Two of gcc's torture programs are exactly that (bf-sign-1.c, 20000113-1.c) and it
       * is a WRONG ANSWER rather than a refusal, which is the worst kind.
       */
      const seen = new Set();
      const named = type.fields.filter((f) => {
        if (f.width === 0) return false;
        // An ANONYMOUS struct or union member takes its item positionally, as #staticList has it: it
        // has no name to be designated by, that is all. Dropping it left D3DMATRIX's `{{{ ... }}}`
        // (a union of an anonymous struct and float m[4][4]) all zeros in a local.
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
        const t = it.designators && it.designators.length > 1
          ? descendDesignators(f, it.designators.slice(1))
          : { off: f.offset, type: f.type, field: f };
        // An object with automatic storage has no room past its own size, so a flexible array
        // member cannot be filled in one -- gcc rejects it too.
        if (t.field.flexible) unsup('initialising a flexible array member in a local');
        if (t.field.bits !== undefined) {
          this.#initBitfield(addr, { ...t.field, offset: t.off }, this.#rvalCoerced(it.value.expr, t.type));
        } else {
          const off = `(${addr}+${t.off}|0)`;
          if (it.value.n === 'initlist') this.#initList(off, t.type, it.value);
          else if (this.#elidable(t.type, it)) i = this.#initElided(off, t.type, init.items, i) - 1;
          /*
           * An AGGREGATE member given a single expression is a COPY, not a store -- `.magic =
           * (jint16_t){0x1985}` and `.pos = other.pos` alike. A record rvalue is its address in
           * tier-0, so both are the same M.copy; going through storeExpr asked for a DataView
           * accessor for a struct and refused (gcc's 20030224-2.c).
           */
          else if (T.isRecord(t.type) || t.type.k === 'array') {
            const vt = it.value.expr?.type;
            if (vt && (T.isRecord(vt) || vt.k === 'array')) {
              // a copy, or the member's string, shorter than the member
              this.#initDynamic(off, t.type, it.value);
            } else {
              /*
               * A DESIGNATED aggregate given a bare scalar: `struct { int c; pthread_mutex_t m; } r
               * = { .m = 0 };`. #elidable says no because of the designator -- rightly, since a
               * designator names the outer object -- so the one item is elided into the member on
               * its own (gcc's pr33631.c).
               */
              this.#initElided(off, t.type, [{ ...it, designators: null }], 0);
            }
          } else this.out.push(storeExpr(off, t.type, this.#rvalCoerced(it.value.expr, t.type)) + ';');
        }
        k = named.indexOf(f) + 1;
      }
      return;
    }
    // A scalar in braces: `int x = { 1 };`
    if (init.items.length) {
      this.out.push(storeExpr(addr, type, this.#rvalCoerced(init.items[0].value.expr, type)) + ';');
    }
  }

  /**
   * Run the ordinary initialiser walk, but collect its statements instead of emitting them.
   *
   * This reuses every case #initDynamic already handles -- designators, brace elision, bitfields,
   * nested aggregates -- rather than growing a second, thinner implementation that would drift from
   * it. What it cannot reuse is a statement that is not a single expression: a loop or a block does
   * not fit inside a comma. That is refused BY NAME rather than hoisted, because hoisting would
   * silently move when the initialisers run.
   */
  #captureInit(at, type, init) {
    const saved = this.out;
    this.out = [];
    let captured;
    try {
      this.#initDynamic(at, type, init);
      captured = this.out;
    } finally { this.out = saved; }
    const steps = [];
    for (const line of captured) {
      const t = String(line).trim();
      if (!t) continue;
      /*
       * A temporary DECLARES itself at the top of whatever buffer was current when it was asked
       * for, and here that buffer is this capture -- so `var _t0=0;` would land inside the comma
       * expression, where JavaScript does not allow a declaration. It belongs to the function, so
       * it is put back at the top of the function, which is where #declareTmp meant to put it.
       */
      if (/^var \w+=0;$/.test(t)) { this.out.unshift(t); continue; }
      if (t.includes('\n') || /^(if|for|while|do|switch|\{)/.test(t) || t.endsWith('{')) {
        throw new EmitError('a compound literal whose initialiser needs a statement, not an expression');
      }
      steps.push(...topLevelStatements(t));
    }
    return steps;
  }

  /** Public: the driver uses this for file-scope initialisers too. */
  initStatic(addr, type, init) {
    // Static initialisers are written into the image at link time where they are constant, and
    // otherwise deferred to a start-up thunk. Tier-0 only handles the constant case.
    if (init.n === 'init') {
      if (this.#staticScalar(addr, type, init.expr)) return;
    }
    if (init.n === 'initlist') { this.#staticList(addr, type, init); return; }
    unsup(`a non-constant static initialiser (${describeExpr(init.expr ?? init)}) [type ${T.typeName(type)}]`);
  }

  /** One constant scalar, pointer or string into the image. Returns false if not constant. */
  #staticScalar(addr, type, expr) {
    // A COMPLEX object at file scope: both halves are constants, folded here because the ordinary
    // folder answers with one number and a complex constant is two.
    if (T.isComplex(type)) {
      const v = foldComplexConst(expr);
      if (!v) return false;
      const of = type.complexOf;
      writeConst(this.mod, addr, of, v.re);
      writeConst(this.mod, addr + of.size, of, v.im);
      return true;
    }
    // `(unsigned char *)"..."` is still a string literal. Peeling casts first costs nothing and is
    // what a program writes when it stores a literal into a typed pointer.
    while (expr.n === 'cast' && expr.expr?.n === 'str') expr = expr.expr;
    if (expr.n === 'str') {
      const wideAll = expr.parts.some(pp => isWideLiteral(pp.v));
      const elem = wideAll ? 4 : 1;
      const bytes = [];
      for (const part of expr.parts) bytes.push(...literalBytes(part.v, wideAll).bytes);
      if (type.k === 'array') {
        // The array holds the literal's bytes, plus a full-width terminator only if it fits.
        const n = Math.min(bytes.length, type.size);
        this.mod.u8.set(bytes.slice(0, n), addr);
        for (let k = 0; k < elem && bytes.length + k < type.size; k++) this.mod.u8[addr + bytes.length + k] = 0;
        return true;
      }
      writeConst(this.mod, addr, type, this.#stringAddr(expr));
      return true;
    }
    // `c ? a : b` with an integer constant c is the branch it picks: an address constant when that branch is
    // one (C11 6.6p9), as CPython's _Py_LATIN1_CHR('n') is in the keyword tuples Argument Clinic writes.
    if (expr.n === 'cond') {
      let c;
      try { c = constEval(expr.cond); } catch { c = null; }
      if (c !== null) return this.#staticScalar(addr, type, c !== 0n && c !== 0 ? expr.then : expr.els);
    }
    if (expr.n === 'labeladdr') {
      const k = expr.k ?? this.labels?.index.get(expr.name);
      if (k === undefined) unsup(`the address of label '${expr.name}' in a static initialiser`);
      writeConst(this.mod, addr, type, k);
      return true;
    }

    // A 64-bit initialiser must be folded in BigInt: going through Number would silently lose the
    // low bits of anything past 2^53.
    if (is64(type)) {
      try { writeConst(this.mod, addr, type, constEval(expr)); return true; } catch { /* fall through */ }
    }

    // An ADDRESS CONSTANT is a legal static initialiser and c-testsuite leans on it heavily:
    // `int *p = &x;`, `.p = &x`, `&arr[2]`, `&s.field`, `name + 1`. It is constant because every
    // global already has its address by the time any initialiser is written.
    const a = this.#addrConst(expr);
    if (a !== null) { writeConst(this.mod, addr, type, isSegOff(type) && a >= 0x10000 ? (((a >>> 4) << 16) | (a & 15)) >>> 0 : a); return true; }

    try {
      writeConst(this.mod, addr, type, evalConstNumber(this.ty, expr));
      return true;
    } catch { return false; }
  }

  /** Fold a constant address expression, or return null if it is not one. */
  #addrConst(e) {
    switch (e.n) {
      case 'cast': return this.#addrConst(e.expr);
      case 'unary':
        if (e.op === '&') return this.#lvalAddrConst(e.expr);
        return null;
      case 'ident': {
        // An array or function name decays to its own address without needing `&`.
        const l = this.locals?.get(e.name);
        if (l) return l.kind === 'global' && l.type.k === 'array' ? l.addr : null;
        const g = this.ctx.globals?.get(e.name);
        if (g && g.type.k === 'array') return g.addr;
        const f = this.ctx.funcs?.get(e.name);
        if (f) { this.#noteBuiltinRef(e.name, f); return f.addr; }
        /*
         * The address of a LIBRARY function. PRISM's builtins are JavaScript in M.rt and have no
         * address of their own, but a program is entitled to take one: SQLite's unix layer builds a
         * table of syscall pointers — `{ "access", (sqlite3_syscall_ptr)access, 0 }` — so it can
         * swap them out under test.
         *
         * Giving the builtin a function-table slot is all it takes; an indirect call then finds the
         * runtime implementation the same way it finds a compiled one. Recorded here and bound after
         * emission, when M.rt exists.
         */
        return this.#builtinAddr(e.name);
      }
      /*
       * An indexed or selected ARRAY decays to its own address, and that is a constant when the
       * index is. Doom writes `cheat_powerup_seq[0]` — a row of a 2-D array — in a static
       * initialiser, which is ordinary C and was refused only because this case was missing.
       */
      case 'index': case 'member': {
        const t = e.type;
        if (t && (t.k === 'array' || t.k === 'func')) return this.#lvalAddrConst(e);
        return null;
      }
      // An ARRAY compound literal decays to its own address, with no `&` written.
      case 'compound':
        return e.type?.k === 'array' ? this.#lvalAddrConst(e) : null;
      case 'bin': {
        if (e.op !== '+' && e.op !== '-') return null;
        const base = this.#addrConst(e.a);
        if (base === null) return null;
        // The offset scales by the pointee, exactly as at run time.
        const elem = this.ty.decay(e.a.type ?? this.ty.INT);
        const step = elem.k === 'ptr' ? (elem.to.size ?? 1) : 1;
        let n;
        try { n = evalConstNumber(this.ty, e.b); } catch { return null; }
        return e.op === '+' ? base + n * step : base - n * step;
      }
    }
    return null;
  }

  /** The constant address of a static lvalue: a global, a member of one, an element of one. */
  /**
   * The address of a LIBRARY function. PRISM's builtins are JavaScript in M.rt and have no address
   * of their own, but a program is entitled to take one -- SQLite's unix layer builds a table of
   * syscall pointers so it can swap them out under test. A function-table slot is all it takes;
   * it is recorded here and bound after emission, when M.rt exists.
   */
  #builtinAddr(name) {
    if (!this.#noteBuiltinRef(name, null)) return null;
    return this.mod.defineFunc(name, null).addr;
  }

  /**
   * Record that a library function's ADDRESS is wanted, so its table slot is filled after emission.
   *
   * It has to happen even when the name ALREADY has a table entry, which is the case that was
   * missing: a prototype in <stdio.h> gives `puts` a slot the moment the header is parsed, so the
   * lookup succeeded and handed back an address nothing had bound. `sp = &puts; sp("hi")` then
   * reported an unbound slot, naming an index rather than the function.
   *
   * Returns whether the name is a builtin at all.
   */
  #noteBuiltinRef(name, f) {
    if (f?.defined) return false;                     // the program's own definition wins
    const b = this.ctx.builtins?.get(name);
    if (!b) return false;
    (this.ctx.builtinRefs ??= new Set()).add(name);
    return true;
  }

  #lvalAddrConst(e) {
    switch (e.n) {
      /*
       * `&(struct S){ 1, 2 }` at file scope. A compound literal outside a function has STATIC
       * storage duration (C99 6.5.2.5p5), so its address is an address constant -- it gets a real
       * object in the image, initialised the same way a named one would be.
       */
      case 'compound': {
        if (!e.type || e.type.size == null) return null;
        if (e.staticAddr !== undefined) return e.staticAddr;
        const addr = this.mod.alloc(e.type.size, e.type.align ?? 4);
        this.mod.zero?.(addr, e.type.size);
        try { this.initStatic(addr, e.type, e.init); } catch { return null; }
        e.staticAddr = addr;                    // one object per literal, however often it is named
        return addr;
      }
      case 'ident': {
        // A name in scope here first: a block-scope static is an object with a fixed address
        // (saga's `static const char *hintPtr = hintBuf;`), an automatic one is no constant at all.
        const l = this.locals?.get(e.name);
        if (l) return l.kind === 'global' ? l.addr : null;
        const g = this.ctx.globals?.get(e.name);
        if (g) return g.addr;
        const f = this.ctx.funcs?.get(e.name);
        if (f) { this.#noteBuiltinRef(e.name, f); return f.addr; }
        // `&puts` -- the same rule as the bare name in #addrConst, which is reached when the array
        // or function decays on its own.
        return this.#builtinAddr(e.name);
      }
      case 'member': {
        /*
         * Through a POINTER, which is constant whenever the pointer is -- and that is the offsetof
         * idiom, written by hand because C89 had no offsetof worth using:
         *
         *     #define offset(c, m) (((size_t)&((c *)8)->m) - 8)      // OpenDUNE, saveload.h:29
         *
         * The base is 8 rather than 0 to keep a null-dereference warning quiet; the subtraction
         * takes it back out. Refusing this refused every save/load table in the program.
         */
        if (e.arrow) {
          let base = this.#addrConst(e.base);
          if (base === null) { try { base = evalConstNumber(this.ty, e.base); } catch { return null; } }
          const pt = this.ty.decay(e.base.type ?? this.ty.INT);
          const rec = pt.k === 'ptr' ? pt.to : null;
          if (!rec || !T.isRecord(rec)) return null;
          const f = findField(rec, e.field);
          return f && f.bits === undefined ? base + f.offset : null;
        }
        const base = this.#lvalAddrConst(e.base);
        if (base === null) return null;
        const rec = e.base.type;
        if (!rec || !T.isRecord(rec)) return null;
        const f = findField(rec, e.field);
        return f && f.bits === undefined ? base + f.offset : null;
      }
      case 'index': {
        const base = this.#lvalAddrConst(e.base) ?? this.#addrConst(e.base);
        if (base === null) return null;
        /*
         * The element size, and it cannot always come from the expression's own type: nothing
         * annotates an `ident` node inside a file-scope initialiser, so `&S_sfx[69]` -- Heretic's
         * sound table pointing at its own entries -- arrived here with no type and was refused.
         * The declaration knows, so ask it.
         */
        let bt = this.ty.decay(e.base.type ?? this.ty.INT);
        if (bt.k !== 'ptr' && e.base.n === 'ident') {
          const g = this.ctx.globals?.get(e.base.name) ?? this.locals?.get(e.base.name);
          if (g?.type) bt = this.ty.decay(g.type);
        }
        if (bt.k !== 'ptr') return null;
        let n;
        try { n = evalConstNumber(this.ty, e.index); } catch { return null; }
        const s = stride(bt.to);
        return typeof s === 'number' ? base + n * s : null;   // a run-time row size is no constant
      }
      case 'str': return this.#stringAddr(e);
    }
    return null;
  }

  /**
   * A file-scope brace initialiser, written straight into the image.
   *
   * Members are matched one-to-one against items, EXCEPT that an aggregate member handed a
   * non-braced item consumes as many following items as it needs. That is brace elision (C89
   * 6.7.8p17), and it is how most tables of structs are actually written:
   *
   *     struct { mobjtype_t type; int speed[2]; } MonsterMissileInfo[] = {
   *         { MT_IMPBALL, 10, 20 },        // speed[] takes the 10 and the 20, with no braces
   *
   * It is grafted onto the one-to-one walk rather than replacing it. Rewriting this as a pure stream
   * looked cleaner and broke three things the one-to-one version had right -- designators that go
   * backwards, flattened anonymous unions, and array designators with holes -- so the elision is
   * confined to the one branch that needs it.
   */
  #staticList(addr, type, init) {
    /*
     * `{ "ARTIBOX" }` -- a string literal in braces, initialising a whole character array.
     *
     * The braces belong to the ARRAY, not to its first element, so the string fills the object the
     * way it would without them. Heretic's status bar is a table of these:
     *
     *     char patcharti[][10] = { {"ARTIBOX"}, {"ARTIINVU"}, ... };
     *
     * Read element by element instead, the string decayed to its ADDRESS and the low byte of that
     * address landed in patcharti[i][0] -- so the game asked its WAD for a lump called "K" and died.
     * The unbraced form was already handled in #elidable; this is the same rule one level in.
     */
    if (type.k === 'array' && type.of.k === 'scalar' && (type.of.size === 1 || type.of.size === 4)
        && init.items.length === 1 && !init.items[0].designators) {
      let e = init.items[0].value?.expr;
      while (e && e.n === 'cast') e = e.expr;
      if (e && e.n === 'str') { this.#staticScalar(addr, type, e); return; }
    }
    if (type.k === 'array') {
      let idx = 0;
      for (let i = 0; i < init.items.length; i++) {
        const it = init.items[i];
        if (it.designators) idx = it.designators[0].index ?? idx;
        const hi = it.designators?.[0]?.indexHi;
        if (hi !== undefined) {                                   // `[1 ... 5] = v`
          if (hi - idx > 65536) unsup('an array range designator wider than 65536 elements');
          for (let k = idx; k <= hi; k++) {
            const at = addr + k * type.of.size;
            if (it.value.n === 'initlist') this.#staticList(at, type.of, it.value);
            else if (!this.#staticScalar(at, type.of, it.value.expr)) {
              unsup(`a non-constant static initialiser (${describeExpr(it.value.expr)}) ` +
                `into element ${k} of type ${T.typeName(type.of)}`);
            }
          }
          idx = hi + 1;
          continue;
        }
        if (it.value.n === 'initlist') {
          this.#staticList(addr + idx * type.of.size, type.of, it.value);
        } else if (this.#elidable(type.of, it)) {
          i = this.#staticElided(addr + idx * type.of.size, type.of, init.items, i) - 1;
        } else if (!this.#staticScalar(addr + idx * type.of.size, type.of, it.value.expr)) {
          unsup(`a non-constant static initialiser (${describeExpr(it.value.expr)}) ` +
            `into element ${idx} of type ${T.typeName(type.of)}`);
        }
        idx++;
      }
      return;
    }
    if (T.isRecord(type)) {
      // Bitfields are initialisable here too. The dynamic path was fixed first and this one was
      // not, so `struct s x = { -123, -456 };` at file scope still wrote nothing (gcc's bitfld-4.c).
      const named = type.fields.filter(f => f.width !== 0
        // An ANONYMOUS struct or union member is initialised positionally like any other; it just
        // has no name to be designated by. Dropping it gave its item to the NEXT member and left the
        // union unwritten (c-testsuite 00050).
        && (f.name || (f.bits === undefined && T.isRecord(f.type))));
      let k = 0;
      for (let i = 0; i < init.items.length; i++) {
        const it = init.items[i];
        let f = named[k];
        if (it.designators?.[0]?.field) f = findField(type, it.designators[0].field);
        if (!f) break;
        const t = it.designators && it.designators.length > 1
          ? descendDesignators(f, it.designators.slice(1))
          : { off: f.offset, type: f.type, field: f };
        /*
         * A FLEXIBLE array member writes past the struct's nominal size, which is exactly what the
         * extension is for. It has no length of its own, so it is given the one its initialiser
         * implies -- and the object was allocated that much larger, by flexibleExtra(), before any
         * of this ran.
         */
        const ft = t.field.flexible ? flexibleArrayType(t.type, it.value) : t.type;
        if (t.field.bits !== undefined) {
          let v;
          try { v = evalConstNumber(this.ty, it.value.expr); } catch { unsup('a non-constant bitfield initialiser'); }
          writeStaticBitfield(this.mod, addr, { ...t.field, offset: t.off }, v);
        } else if (it.value.n === 'initlist') {
          this.#staticList(addr + t.off, ft, it.value);
        } else if (this.#elidable(ft, it)) {
          i = this.#staticElided(addr + t.off, ft, init.items, i) - 1;
        } else if (!this.#staticScalar(addr + t.off, ft, it.value.expr)) {
          unsup(`a non-constant static initialiser (${describeExpr(it.value.expr)}) ` +
            `into field '${t.field.name}' of type ${T.typeName(t.type)}`);
        }
        k = named.indexOf(f) + 1;
      }
      return;
    }
    if (init.items.length) this.#staticScalar(addr, type, init.items[0].value.expr);
  }

  /**
   * Would this member take its initialiser from the enclosing list, with no braces of its own?
   *
   * Only for an aggregate given a bare expression — and NOT for a character array given a string
   * literal, which is a complete initialiser for the whole array rather than one element of it:
   * `{ "-phopow", &S_sfx[9], 32 }` fills `char name[8]` from the string and moves on.
   */
  #elidable(type, it) {
    // A complex object is a record here and a scalar to C: one item initialises it.
    if ((type.k !== 'array' && !T.isRecord(type)) || T.isComplex(type)) return false;
    if (it.designators) return false;
    /*
     * REFUSE a struct that contains a flattened anonymous union.
     *
     * The parser folds an anonymous union's members into the parent's field list, which is what
     * makes `v.c` resolve without a path -- and it destroys the grouping that positional
     * initialisation needs: `{1, 2, 3, {4, 5}}` must give the 3 to the union and the pair to the
     * next member, but a flat list of a, b, c, d, s gives the pair to `d` and overwrites `c`.
     *
     * Two named fields at one offset inside a struct can only have come from a union. Refusing keeps
     * the failure LOUD, which is the whole point: before elision existed this shape was refused, and
     * making it compile-but-wrong would have been a strictly worse outcome.
     */
    if (type.k === 'struct') {
      const at = new Set();
      for (const f of type.fields) {
        if (!f.name || f.width === 0) continue;
        if (at.has(f.offset)) return false;
        at.add(f.offset);
      }
    }
    let e = it.value.expr;
    while (e && e.n === 'cast') e = e.expr;
    if (!e) return false;
    if (e.n === 'str' && type.k === 'array' && type.of.k === 'scalar'
        && (type.of.size === 1 || type.of.size === 4)) return false;
    /*
     * A value that is ALREADY an aggregate is a copy, never a source of items to spread across the
     * member: `struct A a = { 2, b };` gives `b` to the whole struct-typed member, not its first
     * field. Missing this turned two of gcc's programs into WRONG ANSWERS the moment the dynamic
     * path learned elision -- the static path had never reached them, because a struct variable is
     * not a constant initialiser.
     */
    // A string literal is an array too, but it is a copy only into a character array (above):
    // anywhere else it decays to a pointer and is the first ITEM -- `child c = { "Lisa", 18 };`
    // gives it to c.p.name. Taken as a copy of the whole member, Lisa's name came out empty.
    if (e.n === 'str') return true;
    const et = e.type;
    if (et && (T.isRecord(et) || et.k === 'array')) return false;
    return true;
  }

  /**
   * Fill one elided aggregate from `items` starting at `i`, and return the index of the first item
   * it did not take. Recurses, because elision nests: a struct of arrays takes scalars all the way
   * down.
   */
  #staticElided(addr, type, items, i) {
    if (type.k === 'array') {
      const n = type.n ?? 0;
      for (let idx = 0; idx < n && i < items.length; idx++) {
        const it = items[i];
        if (it.designators) return i;                 // a designator belongs to the outer object
        if (it.value.n === 'initlist') { this.#staticList(addr + idx * type.of.size, type.of, it.value); i++; }
        else if (this.#elidable(type.of, it)) i = this.#staticElided(addr + idx * type.of.size, type.of, items, i);
        else if (this.#staticScalar(addr + idx * type.of.size, type.of, it.value.expr)) i++;
        else unsup(`a non-constant static initialiser (${describeExpr(it.value.expr)}) ` +
          `into element ${idx} of type ${T.typeName(type.of)}`);
      }
      return i;
    }
    // A union takes exactly one item, into its first member.
    const named = type.fields.filter(f => f.width !== 0
        // An ANONYMOUS struct or union member is initialised positionally like any other; it just
        // has no name to be designated by. Dropping it gave its item to the NEXT member and left the
        // union unwritten (c-testsuite 00050).
        && (f.name || (f.bits === undefined && T.isRecord(f.type))));
    const upto = type.k === 'union' ? Math.min(1, named.length) : named.length;
    for (let k = 0; k < upto && i < items.length; k++) {
      const it = items[i];
      if (it.designators) return i;
      const f = named[k];
      const ft = f.flexible ? flexibleArrayType(f.type, it.value) : f.type;
      if (f.bits !== undefined) {
        let v;
        try { v = evalConstNumber(this.ty, it.value.expr); } catch { unsup('a non-constant bitfield initialiser'); }
        writeStaticBitfield(this.mod, addr, f, v);
        i++;
      } else if (it.value.n === 'initlist') { this.#staticList(addr + f.offset, ft, it.value); i++; }
      else if (this.#elidable(ft, it)) i = this.#staticElided(addr + f.offset, ft, items, i);
      else if (this.#staticScalar(addr + f.offset, ft, it.value.expr)) i++;
      else unsup(`a non-constant static initialiser (${describeExpr(it.value.expr)}) ` +
        `into field '${f.name}' of type ${T.typeName(f.type)}`);
    }
    return i;
  }

  #stmt(s, escaped) {
    switch (s.n) {
      case 'empty': return;
      case 'block': {
        /*
         * A block that declares a VLA gives its storage back when it ENDS -- C's rule, and the one
         * that keeps two sibling VLA blocks inside a `goto` loop from allocating for ever (gcc's
         * pr43220.c). Only the fall-through exit restores; a `break` or `goto` out of the block
         * leaves the storage until the function returns, which leaks but never frees too early.
         */
        const vla = s.items.some(it => it.n === 'vardecl' && hasVla(it.type))
          || s.items.some(it => it.n === 'decls' && it.decls?.some(d => hasVla(d.type)));
        const mark = vla ? `_bsp${this.marks++}` : null;
        this.out.push(mark ? `{var ${mark}=M.sp;` : '{');
        this.#scoped(() => this.#block(s, escaped));
        this.out.push(mark ? `M.sp=${mark};}` : '}');
        return;
      }
      case 'exprstmt': { const r = this.#rval(s.expr); this.out.push(`${r.done ?? P64.effects(r.js)};`); return; }
      case 'outlined': {
        // An arm outline.js moved into a nested function: call it with this frame, then take the
        // way out its code names, as the arm itself would have.
        const jsName = `${this.decl.name}${s.name}`;
        /*
         * A region (outline.js outlineRegions) names this function's JS variables, which it cannot
         * reach: each is stored in a slot of this frame for the call, loaded into the region's own
         * variable, and the ones the region may assign are stored back by it and reloaded here.
         */
        const transfer = [];
        if (s.transfer) {
          for (const name of s.transfer.refs) {
            const l = this.locals.get(name);
            if (!l || l.kind !== 'var') continue;     // a slot or a global: reached through _up
            transfer.push({ name, type: l.type, cells: this.#xferCells(l), names: P64.halves(l.js) ?? [l.js], write: s.transfer.writes.includes(name) });
          }
          this.out.push(transfer.map((x) => x.cells.map((c, k) => `${c}=${x.names[k]};`).join('')).join(''));
        }
        // A region inside a region: the frame it reaches is still the function's (_up here), and the
        // names it resolves are the function's scope with this region's own on top.
        const scope = this.parent ? new Map([...(this.ctx.parentScope ?? []), ...this.locals]) : new Map(this.locals);
        if (!this.nested.has(s.name)) this.nested.set(s.name, { jsName, decl: { ...s.decl, cname: this.decl.cname ?? this.decl.name }, scope, transfer: s.transfer ? transfer : null });
        const call = `${jsIdent(jsName)}(${this.parent ? '_up' : '_fp'})`;
        const back = transfer.filter((x) => x.write).map((x) => x.cells.map((c, k) => `${x.names[k]}=${c};`).join('')).join('');
        if (!s.exits.length) { this.out.push(call + ';' + back); return; }
        const t = this.newTmp(); this.#declareTmp(t);
        this.out.push(`${t}=${call};${back}`);
        const ret = this.decl.type.ret;
        s.exits.forEach((x, i) => {
          this.out.push(`if(${t}===${i + 1}){`);
          this.#stmt(!x.fromC ? x : ret.k === 'void' ? { n: 'return' } : { n: 'return', expr: { n: 'ident', name: '__prism_oret', type: ret } }, escaped);
          this.out.push('}');
        });
        return;
      }
      case 'decls': for (const d of s.decls) this.#item(d, escaped); return;
      case 'if': {
        /*
         * A C++ try (sema-stmt.js): `if (__prism_try_setjmp(b) == 0) A else B`. The buffer is pushed
         * before and popped at the end of A (and on every way out of it), so a longjmp to it -- a throw --
         * can only come from inside A: a JS try/catch is exact, and unlike setjmp it needs no state
         * machine, so the function keeps its loops and V8 can optimise it. The catch takes only the
         * longjmp aimed at this frame and this try; anything else keeps unwinding.
         */
        const tj = s.cond.n === 'bin' && s.cond.op === '==' && s.cond.b.n === 'num' && Number(s.cond.b.value) === 0 &&
          s.cond.a.n === 'call' && s.cond.a.fn?.n === 'ident' && /^__prism_(try|seh)_setjmp$/.test(s.cond.a.fn.name) ? s.cond.a.args[0] : null;
        if (tj) {
          const k = -(this.tryIds = (this.tryIds ?? 0) + 1);
          const env = this.#rvalForCall(tj, this.ty.ptr(this.ty.INT));
          this.out.push(`M.rt.__prism_setjmp(${env},_fp,${k});try{`);
          this.#stmt(s.then, escaped);
          this.out.push(`}catch(_e){${s.cond.a.fn.name === '__prism_seh_setjmp' ? `_e=M.rt.__prism_seh_fault(_e,${env});` : ''}if(!_e||_e.__prismJmp!==_fp||_e.pc!==${k})throw _e;M.sp=_e.sp;`);
          if (s.els) this.#stmt(s.els, escaped);
          this.out.push('}');
          return;
        }
        this.out.push(`if(${this.#truth(s.cond)}){`);
        this.#stmt(s.then, escaped);
        if (s.els) { this.out.push('}else{'); this.#stmt(s.els, escaped); }
        this.out.push('}');
        return;
      }
      case 'lwrap': {
        // structure.js: a labelled block a forward goto breaks out of, or a loop that runs once and that
        // a backward goto continues.
        this.out.push(s.kind === 'loop' ? `${s.label}:for(;;){` : `${s.label}:{`);
        for (const it of s.items) this.#item(it, escaped);
        this.out.push(s.kind === 'loop' ? 'break;}' : '}');
        return;
      }
      case 'jump': {
        // A backward jump is a loop's back edge, and carries the safepoint a loop does.
        const sp = s.back && this.ctx.safepoints ? this.#safepoint() : '';
        if (s.kind === 'break') this.out.push(`break ${s.label};`);
        else if (s.kind === 'continue') this.out.push(`{${sp}continue ${s.label};}`);
        else this.out.push(`{${sp}${s.rdVar}=${JSON.stringify(s.value)};continue ${s.label};}`);
        return;
      }
      case 'while': {
        // `while (i < n) { ...; i++; }` is the counted `for` written out (lean mode, countedFor).
        const counted = this.ctx.safepoints === 'lean' && !this.hasSetjmp &&
          countedWhile(s, (n) => this.locals.get(n)?.kind === 'var', this.ty.INT.size);
        if (counted) this.out.push(this.#precharge(counted));
        this.out.push(`${s.jsLabel ? `${s.jsLabel}:` : ''}while(${this.#truth(s.cond)}){`);
        this.loopDepth++; this.#stmt(s.body, escaped); this.loopDepth--;
        if (this.ctx.safepoints && !counted) this.out.push(this.#safepoint());
        this.out.push('}');
        return;
      }
      case 'do': {
        this.out.push(`${s.jsLabel ? `${s.jsLabel}:` : ''}do{`);
        this.loopDepth++; this.#stmt(s.body, escaped); this.loopDepth--;
        if (this.ctx.safepoints) this.out.push(this.#safepoint());
        this.out.push(`}while(${this.#truth(s.cond)});`);
        return;
      }
      case 'for': {
        // The init clause may declare, so it is emitted BEFORE the loop and the JS `for` gets an
        // empty init. `for (int i = ...)` opens a scope of its own, which is why the whole statement
        // is wrapped: the `i` it declares must not outlive the loop.
        this.#scoped(() => {
          if (s.init) this.#item(s.init.n === 'decls' ? s.init : s.init, escaped);
          const cond = s.cond ? this.#truth(s.cond) : 'true';
          const step = s.step ? P64.effects(this.#rval(s.step).js) : '';
          // Lean safepoints: a loop that provably ends carries none, and its trip count is charged
          // to the budget once, on entry -- so a handler that refills N edges still sees about N
          // iterations of work between two calls, and a long loop yields BEFORE it starts.
          const counted = this.ctx.safepoints === 'lean' && !this.hasSetjmp &&
            countedFor(s, (n) => this.locals.get(n)?.kind === 'var', this.ty.INT.size);
          if (counted) this.out.push(this.#precharge(counted));
          this.out.push(`${s.jsLabel ? `${s.jsLabel}:` : ''}for(;${cond};${step}){`);
          this.loopDepth++; this.#stmt(s.body, escaped); this.loopDepth--;
          if (this.ctx.safepoints && !counted) this.out.push(this.#safepoint());
          this.out.push('}');
        });
        return;
      }
      case 'switch': {
        const d = this.#rval(s.disc);
        const lab = s.jsLabel ? `${s.jsLabel}:` : '';
        /*
         * Re-enterable (structure.js): a goto to a label among the cases sets the sentinel the
         * label's own case matches and continues the loop round the switch; the discriminant is
         * evaluated only on the way in, as C evaluates it once.
         */
        const rd = s.redispatch;
        const head = () => {
          if (rd) {
            if (!this._tmps) this._tmps = new Set();
            if (!this._tmps.has(rd.var)) { this._tmps.add(rd.var); this.out.unshift(`var ${rd.var}=null;`); }
            const t = this.newTmp(); this.#declareTmp(t);
            this.out.push(`${rd.loop}:for(;;){${lab}switch(${rd.var}!==null?(${t}=${rd.var},${rd.var}=null,${t}):(${d.js}|0)){`);
          } else this.out.push(`${lab}switch(${d.js}|0){`);
        };
        // The braces of the body are dropped on purpose: `switch(x){{case 0:...}}` is a syntax
        // error in JavaScript, where a switch's cases must be direct children.
        if (s.body.n === 'block') {
          this.#scoped(() => {
            /*
             * What comes before the first case is never executed -- the switch jumps over it -- but a
             * declaration there is in scope for every case (ScummVM's `switch (*s++) { int i; case 'v':`).
             * JavaScript allows nothing before the first case, so the declarations go in front of the
             * switch, without the initialiser C never runs, and the rest is dropped as unreachable.
             */
            const items = s.body.items;
            let first = items.findIndex((it) => it.n === 'case' || it.n === 'default');
            if (first < 0) first = items.length;
            const strip = (v) => ({ ...v, init: null });
            for (const it of items.slice(0, first)) {
              if (it.n === 'vardecl') this.#item(strip(it), escaped);
              else if (it.n === 'decls') this.#item({ ...it, decls: it.decls.map((v) => (v.n === 'vardecl' ? strip(v) : v)) }, escaped);
              else if (it.n === 'typedef' || it.n === 'tagdecl') this.#item(it, escaped);
            }
            head();
            for (const it of items.slice(first)) this.#item(it, escaped);
          });
        } else { head(); this.#stmt(s.body, escaped); }
        this.out.push(rd ? '}break;}' : '}');
        return;
      }
      case 'case': {
        if (s.sentinel) { this.out.push(`case ${JSON.stringify(s.sentinel)}:`); this.#stmt(s.body, escaped); return; }
        if (s.hi !== null && s.hi !== undefined) {
          // GNU case ranges: expand, which is what gcc does too.
          for (let v = s.lo; v <= s.hi; v++) this.out.push(`case ${caseKey(v)}:`);
        } else this.out.push(`case ${caseKey(s.lo)}:`);
        this.#stmt(s.body, escaped);
        return;
      }
      case 'default': this.out.push('default:'); this.#stmt(s.body, escaped); return;
      case 'break': this.out.push(s.label ? `break ${s.label};` : 'break;'); return;
      case 'continue': this.out.push(s.label ? `continue ${s.label};` : 'continue;'); return;
      case 'return': {
        const ret = this.decl.type.ret;
        if (!s.expr || ret.k === 'void') {
          // `return g(x);` in a void function -- a void call, which gcc accepts as C++ does: the
          // call still happens. Dropped with the value, Rosetta Code's Named parameters printed
          // nothing for its wrapper.
          if (s.expr) this.out.push(`${P64.effects(this.#rval(s.expr).js)};`);
          if (this.hasFork) this.out.push(FORK_LEFT);
          this.out.push(FRAME_RESTORE);
          this.out.push('return;');
          return;
        }
        // The value is computed FIRST, into a temp, and only then is the frame released. Releasing
        // it first lets `return foo(x)` run foo on a frame that overlaps this one — foo's own locals
        // then overwrite the array whose address was just passed to it. Found by c-testsuite 00077,
        // never by a hand-written case, because it needs an aggregate local AND a call in a return.
        if (T.isRecord(ret)) {
          const src = T.isComplex(ret) ? this.#cxConvert(this.#rval(s.expr), ret).js : this.#lval(s.expr).addr;
          this.out.push(`${copyDone('_sret', src, ret.size)};`);
          this.out.push(FRAME_RESTORE);
          this.out.push('return _sret;');
          return;
        }
        const v = this.#rvalCoerced(s.expr, ret);
        const t = this.newTmp(); this.#declareTmp(t);
        if (this.xferOut != null) { this.out.push(`_xr=${v};break _xo;`); return; }
        this.out.push(`${t}=${v};`);
        if (this.hasFork) this.out.push(FORK_LEFT);
        this.out.push(FRAME_RESTORE);
        this.out.push(`return ${t};`);
        return;
      }
      case 'label': {
        // Reached only when a label is nested; the planner rejects that, so this is the top-level
        // case where the marker has already opened a new switch arm.
        this.#stmt(s.body, escaped);
        return;
      }
      case 'asmins': {
        const js = this.#asmIns(s.ins);
        if (js) this.out.push(js);
        return;
      }
      case 'goto': {
        const k = this.labels?.index.get(s.label);
        if (k === undefined) unsup(`goto '${s.label}'`);
        // A BACKWARD goto is a loop's back edge -- in Borland inline assembly, every `jnz` and `loop`
        // that closes a loop is one -- so it carries the safepoint a `while` does.
        const back = this.ctx.safepoints && k <= (this.curSegment ?? -1) ? this.#safepoint() : '';
        this.out.push(`{${back}_pc=${k}; continue _top;}`);
        return;
      }
      case 'gotoexpr': {
        // A computed goto is the state machine's natural form: the "address" of a label IS its _pc
        // value, so `goto *p` is simply a dispatch on p.
        if (!this.labels) unsup('a computed goto with no labels in this function');
        const v = this.#rval(s.expr);
        // It may go backward, so it carries the safepoint: an interpreter's loop has no other (Lua's `while true do end`).
        this.out.push(`{${this.#safepoint()}_pc=(${v.js})|0; continue _top;}`);
        return;
      }
      case 'asm': {
        // An asm whose template is empty emits no instructions — it exists only as a barrier — so
        // with no output operands the faithful translation is nothing at all. Its INPUTS are still
        // evaluated, because they are ordinary C expressions and may have side effects.
        const text = (s.template ?? []).map(t => t.replace(/^L?"|"$/g, '')).join('').trim();
        // An empty template emits no instructions, so with NO OUTPUT OPERANDS it is faithfully a
        // no-op — its inputs are still evaluated, being ordinary C expressions with possible side
        // effects.
        //
        // With an output operand it is NOT a no-op, and generalising to "empty template = nothing"
        // was wrong: a tied constraint carries a value through the shared register even with an
        // empty template, so `asm ("" : "=r" (i) : "0" (x))` copies x into i (gcc's 20030222-1.c).
        // Refusing is the honest answer until constraints are modelled.
        const outputs = (s.outputs ?? []).filter(o => o.expr);
        const inputs = (s.inputs ?? []).filter(o => o.expr);
        if (text === '') {
          /*
           * An empty template emits no instructions, so what it does is entirely in its CONSTRAINTS.
           *
           * A digit constraint on an input names the output it shares a register with, and with no
           * instructions in between the output simply ends up holding the input: `asm ("" : "=r"(i)
           * : "0"(x))` copies x into i. gcc's own 20030222-1.c and 990130-1.c are that and nothing
           * else -- they exist to stop the optimiser, and the value carried through the tie is the
           * whole observable effect.
           *
           * An output with no tie is left ALONE. gcc leaves whatever the register held, which is
           * undefined; keeping the variable's own value is the deterministic reading of that, and
           * inventing a number would be worse than either.
           *
           * Inputs are evaluated in order whether or not they are tied, being ordinary C expressions
           * that may have side effects -- 990130-1.c calls a function inside one.
           */
          /*
           * The OUTPUT lvalues are evaluated first, and exactly once. That is not tidiness: gcc's
           * 990130-1.c writes `asm("" : "+r"(*bar()))` and counts the calls to bar(), so an
           * implementation that only looks at inputs never calls it at all.
           */
          /* A constraint arrives as a STRING TOKEN, quotes and all -- `"0"`, not `0`. */
          const bare = (c) => String(c ?? '').replace(/^L?"|"$/g, '');
          const dests = outputs.map(op => ({
            place: this.#lvalPlace(op.expr),
            constraint: bare(op.constraint),
          }));
          const values = inputs.map(op => {
            const v = this.#rval(op.expr);
            const h = this.#hold(v.js, v.type, true);
            if (h.first) this.out.push(`${h.first};`);
            return { tmp: h.js, type: v.type, constraint: bare(op.constraint) };
          });
          for (let i = 0; i < values.length; i++) {
            const m = /^[%&]*(\d+)$/.exec(values[i].constraint);
            if (!m) continue;
            const d = dests[+m[1]];
            if (d) this.#storeAt(d.place, values[i].tmp, values[i].type);
          }
          return;
        }
        return this.#gccAsm(text, outputs, inputs);
      }
    }
    unsup(`statement '${s.n}'`);
  }

  #gccAsm(text, outputs, inputs) {
    if (this.#gccAsmEqual(text, outputs, inputs)) return;
    if (this.#gccAsmMoves(text, [...outputs, ...inputs])) return;
    if (this.#gccAsmX87Control(text, outputs, inputs)) return;
    unsup('inline assembly');
  }
  /** The lines of a GNU asm with a template, for the IR, which holds them as text; their temporaries' declarations first. */
  #gnuAsmLines(s) {
    const text = s.template.map((t) => t.replace(/^L?"|"$/g, '')).join('').trim(), outer = this.out;
    this.out = [];
    try { this.#gccAsm(text, (s.outputs ?? []).filter((o) => o.expr), (s.inputs ?? []).filter((o) => o.expr)); return this.out; } finally { this.out = outer; }
  }

  /**
   * Evaluate an lvalue ONCE and keep where it lands, so a later store does not re-run the address.
   * `*bar()` must call bar exactly once however many times the place is written.
   */
  /**
   * GCC inline assembly, its smallest honest subset: AT&T `rdtsc` and `movl` from %eax or %edx into a
   * MEMORY operand ("m"). That is ET's unix_shared.c GetClockTicks -- rdtsc, then edx:eax stored into
   * two locals, both passed as "m" inputs and written anyway, as gcc lets them be. Any other template
   * is refused as before. Returns false, emitting nothing, when the template is outside the subset.
   */
  /*
   * Widened for MAME 0.34's two uses, still over EAX and EDX only:
   *
   *  - src/msdos/profiler.c: `pushl`/`popl` around rdtsc, and `movl %eax, _curr_cycles` -- a store
   *    to a C global by its ASSEMBLER name (DJGPP is COFF: a leading underscore), in a template
   *    with no operands, hence the single `%`.
   *  - src/msdos/osinline.h's vec_mult: `movl %1,%0 ; imull %2 ; movl %%edx,%%eax` with output
   *    "=&a" -- the high half of a signed 32x32 multiply. An operand whose constraint names a
   *    register class of one (a, d) IS that register; any other operand is read as a value, and a
   *    store to one needs "m".
   *
   * The registers are JavaScript temporaries, so a push/pop pair of the same register around the
   * code is the identity and emits nothing; an unbalanced one is refused.
   *
   * Widened again for Doom 3's two, over EAX to EDX:
   *
   *  - sys/linux/main.cpp's Sys_GetClockTicks: `push %%ebx ; xor %%eax,%%eax ; cpuid ; rdtsc ;
   *    mov %%eax,%0 ; mov %%edx,%1 ; pop %%ebx`, outputs "=r". The size suffix is optional, xor of a
   *    register with itself zeroes it, cpuid with EAX = 0 answers its basic leaf (the highest leaf, then
   *    the vendor in EBX, EDX, ECX: "GenuineIntel", as the oracle's i386 reports), and an output in a
   *    register ("=r") receives what is moved to it, as one in memory does.
   *  - idlib/Lib.cpp's AssertFailed: `int $0x03`, the breakpoint. With no debugger attached, SIGTRAP's
   *    default action ends the process: abort. (Dear ImGui's IM_DEBUG_BREAK: `int3;nop`.)
   */
  #gccAsmEqual(text, outputs, inputs) {
    if (text.replace(/\\[nt]/g, ' ').replace(/\s+/g, ' ').trim() !== GCC_ASM_EQUAL || outputs.length !== 3 || inputs.length !== 1) return false;
    const [ret, len, ptr] = outputs.map((o) => this.#lvalPlace(o.expr));
    const n = this.#rval(outputs[1].expr).js, p = this.#rval(outputs[2].expr).js, delta = this.#rval(inputs[0].expr).js;
    void len; void ptr;                                    // clobbered: their values after it are not specified
    const t = this.newTmp();
    this.#declareTmp(t);
    this.out.push(`${t}=1;for(let _a=${p},_b=_a+${delta}>>>0,_e=_a+${n};_a<_e;_a++,_b++)if(M.u8[_a]!==M.u8[_b]){${t}=0;break;}`);
    this.#storeAt(ret, t, this.ty.INT);
    return true;
  }

  /*
   * The x87 control word, as Wine's d3d9 tests set and read it: `fnclex`, `fldcw %0` with an "m" input, `fnstcw %0`
   * with an "=m" output. The word is the one Visual C++'s inline assembly uses (M.x86.f.cw, src/asm/msvc-rt.js):
   * its precision field rounds double arithmetic only under compile.x87Precision. fnclex clears the status word's
   * exception flags. A template with anything else is not this.
   */
  #gccAsmX87Control(text, outputs, inputs) {
    const lines = text.replace(/\\[nt]/g, '\n').split(/[;\n]/).map((x) => x.trim()).filter(Boolean);
    const bare = (c) => String(c ?? '').replace(/^L?"|"$/g, '');
    const ops = [...outputs, ...inputs], plan = [];
    for (const l of lines) {
      if (l === 'fnclex') { plan.push({ op: 'clex' }); continue; }
      const m = /^(fldcw|fnstcw)\s+%(\d+)$/.exec(l), op = m && ops[+m[2]];
      if (!op || !/m/.test(bare(op.constraint))) return false;
      const isOut = +m[2] < outputs.length;
      if ((m[1] === 'fnstcw') !== isOut) return false;
      plan.push({ op: m[1], operand: op });
    }
    if (!plan.length) return false;
    for (const p of plan) {
      if (p.op === 'clex') this.out.push('M.x86.f.sw&=0x7f00;');
      else if (p.op === 'fldcw') { const v = this.#rval(p.operand.expr); this.out.push(`M.x86.f.cw=(${coerce(this.ty, v.js, v.type, this.ty.INT)})&0xffff;`); }
      else this.#storeAt(this.#lvalPlace(p.operand.expr), 'M.x86.f.cw', this.ty.INT);
    }
    return true;
  }

  #gccAsmMoves(text, operands) {
    const bare = (c) => String(c ?? '').replace(/^L?"|"$/g, '');
    const pinned = (n) => {
      const c = operands[n] ? bare(operands[n].constraint).replace(/[=+&%]/g, '') : null;
      return c === 'a' ? 'eax' : c === 'd' ? 'edx' : c === 'b' ? 'ebx' : c === 'c' ? 'ecx' : null;
    };
    // An operand as written: {reg}, {n} (a C operand), or {sym} (a global by assembler name).
    const operand = (s) => {
      let m = /^%%?(e[abcd]x)$/.exec(s);
      if (m) return { reg: m[1] };
      m = /^%(\d+)$/.exec(s);
      if (m && operands[+m[1]]) return pinned(+m[1]) ? { reg: pinned(+m[1]) } : { n: +m[1] };
      m = /^_([A-Za-z_]\w*)$/.exec(s);
      if (m && !operands.length && this.#knowsGlobal(m[1])) return { sym: m[1] };
      return null;
    };
    const plan = [], stack = [];
    // The template is the string token as written: its line breaks are still a backslash and an n.
    for (const l of text.replace(/\\[nt]/g, '\n').split(/[;\n]/).map((x) => x.trim()).filter(Boolean)) {
      if (l === 'rdtsc') { plan.push({ op: 'rdtsc' }); continue; }
      if (l === 'cpuid') { plan.push({ op: 'cpuid' }); continue; }
      if (/^int\s+\$(0x0*3|3)$/.test(l) || l === 'int3') { plan.push({ op: 'trap' }); continue; }
      // Dear ImGui's IM_DEBUG_BREAK is `int3;nop`: the nop is nothing.
      if (l === 'nop') continue;
      let m = /^(push|pop)l?\s+%%?(e[abcd]x)$/.exec(l);
      if (m) {
        if (m[1] === 'push') stack.push({ reg: m[2], at: plan.length });
        else {
          const top = stack.pop();
          if (!top || top.reg !== m[2]) return false;
          plan.push({ op: 'restore', reg: m[2], from: top });
        }
        continue;
      }
      m = /^xorl?\s+%%?(e[abcd]x)\s*,\s*%%?(e[abcd]x)$/.exec(l);
      if (m) { plan.push({ op: 'xor', src: m[1], dst: m[2] }); continue; }
      m = /^imull\s+(\S+)$/.exec(l);
      if (m) {
        const by = operand(m[1]);
        if (!by || by.sym) return false;
        plan.push({ op: 'imul', by });
        continue;
      }
      // zend_safe_address (PHP): `mull %3 ; addl %4,%0 ; adcl $0,%1`, the product's high half taking the sum's carry.
      m = /^mull\s+(\S+)$/.exec(l);
      if (m) {
        const by = operand(m[1]);
        if (!by || by.sym) return false;
        plan.push({ op: 'mul', by });
        continue;
      }
      m = /^(add|adc)l?\s+(\$\d+|\S+?)\s*,\s*(\S+)$/.exec(l);
      if (m) {
        const imm = /^\$(\d+)$/.exec(m[2]), by = imm ? { imm: +imm[1] } : operand(m[2]), dst = operand(m[3]);
        if (!by || by.sym || !dst?.reg) return false;
        plan.push({ op: m[1], by, dst: dst.reg });
        continue;
      }
      m = /^movl?\s+(\S+?)\s*,\s*(\S+)$/.exec(l);
      const src = m && operand(m[1]), dst = m && operand(m[2]);
      if (!src || !dst) return false;
      // a C operand written to: one in memory ("m"), or an output in a register ("=r")
      if (dst.n !== undefined && !/m/.test(bare(operands[dst.n].constraint)) && !/^[=+].*r/.test(bare(operands[dst.n].constraint))) return false;
      if (!src.reg && !dst.reg) return false;                 // memory to memory is not an instruction
      plan.push({ op: 'mov', src, dst });
    }
    if (!plan.length || stack.length) return false;
    const reg = { eax: this.newTmp(), ebx: this.newTmp(), ecx: this.newTmp(), edx: this.newTmp() };
    for (const r of Object.values(reg)) this.#declareTmp(r);
    this.out.push(`${reg.eax}=0;${reg.ebx}=0;${reg.ecx}=0;${reg.edx}=0;`);
    // What a register held when it was pushed, for the pop that brings it back.
    for (const p of plan) if (p.op === 'restore') { p.from.t = this.newTmp(); this.#declareTmp(p.from.t); }
    const saves = plan.filter((p) => p.op === 'restore').map((p) => p.from);
    // Operands read as values are evaluated once, up front, as gcc loads them before the template.
    const value = new Map();
    const read = (o) => {
      if (o.imm !== undefined) return String(o.imm);
      if (o.reg) return reg[o.reg];
      if (o.sym) return this.#rval({ n: 'ident', name: o.sym }).js;
      if (!value.has(o.n)) {
        const v = this.#rval(operands[o.n].expr);
        const t = this.newTmp();
        this.#declareTmp(t);
        this.out.push(`${t}=${coerce(this.ty, v.js, v.type, this.ty.INT)};`);
        value.set(o.n, t);
      }
      return value.get(o.n);
    };
    for (const p of plan) for (const o of [p.src, p.by]) if (o && o.n !== undefined) read(o);
    // An input that names an output's register by its number ("0", or "%0": the pair commutes) starts in it.
    operands.forEach((op, n) => {
      const tie = /^%?(\d+)$/.exec(bare(op.constraint));
      if (tie && pinned(+tie[1])) this.out.push(`${reg[pinned(+tie[1])]}=${read({ n })}>>>0;`);
    });
    const carry = plan.some((p) => p.op === 'adc') ? this.newTmp() : null;
    if (carry) { this.#declareTmp(carry); this.out.push(`${carry}=0;`); }
    plan.forEach((p, i) => {
      for (const s of saves) if (s.at === i) this.out.push(`${s.t}=${reg[s.reg]};`);
      if (p.op === 'cpuid') {
        // the basic leaf (EAX = 0): the highest leaf, then "Genu" "ineI" "ntel" in EBX, EDX, ECX; any other leaf zeroes
        this.out.push(`if(${reg.eax}===0){${reg.eax}=1;${reg.ebx}=0x756e6547;${reg.edx}=0x49656e69;${reg.ecx}=0x6c65746e;}else{${reg.eax}=0;${reg.ebx}=0;${reg.ecx}=0;${reg.edx}=0;}`);
      } else if (p.op === 'trap') {
        this.out.push('M.rt.abort();');
      } else if (p.op === 'xor') {
        this.out.push(`${reg[p.dst]}=(${reg[p.dst]}^${reg[p.src]})>>>0;`);
      } else if (p.op === 'rdtsc') {
        this.out.push(`{const _t=M.rt.__prism_rdtsc();${reg.eax}=Number(_t&0xffffffffn)>>>0;${reg.edx}=Number(_t>>32n&0xffffffffn)>>>0;}`);
      } else if (p.op === 'restore') {
        this.out.push(`${reg[p.reg]}=${p.from.t};`);
      } else if (p.op === 'imul') {
        this.out.push(`{const _p=BigInt(${reg.eax}|0)*BigInt(${read(p.by)}|0);${reg.eax}=Number(BigInt.asUintN(32,_p));${reg.edx}=Number(BigInt.asUintN(32,_p>>32n));}`);
      } else if (p.op === 'mul') {
        const by = `(${read(p.by)}>>>0)`;
        // exact in a double below 2^53
        this.out.push(`{const _p=${reg.eax}*${by};if(_p<9007199254740992){${reg.edx}=Math.floor(_p/4294967296);${reg.eax}=_p>>>0;}else{const _q=BigInt(${reg.eax})*BigInt(${by});${reg.edx}=Number(_q>>32n);${reg.eax}=Number(_q&0xffffffffn);}${carry ? `${carry}=${reg.edx}?1:0;` : ''}}`);
      } else if (p.op === 'add' || p.op === 'adc') {
        const d = reg[p.dst];
        this.out.push(`{const _s=${d}+(${read(p.by)}>>>0)${p.op === 'adc' ? `+${carry}` : ''};${d}=_s>>>0;${carry ? `${carry}=_s>4294967295?1:0;` : ''}}`);
      } else if (p.dst.reg) {
        this.out.push(`${reg[p.dst.reg]}=${read(p.src)}>>>0;`);
      } else {
        const e = p.dst.sym ? { n: 'ident', name: p.dst.sym } : operands[p.dst.n].expr;
        this.#storeAt(this.#lvalPlace(e), reg[p.src.reg], this.ty.UINT);
      }
    });
    // An OUTPUT pinned to a register receives what the register holds when the template ends.
    operands.forEach((op, n) => {
      if (/^[=+]/.test(bare(op.constraint)) && pinned(n)) {
        this.#storeAt(this.#lvalPlace(op.expr), reg[pinned(n)], this.ty.UINT);
      }
    });
    return true;
  }

  /** Whether `name` is an object the function can see: a local pinned as a global, or a global. */
  #knowsGlobal(name) {
    const l = this.locals.get(name);
    return (l && l.kind === 'global') || this.ctx.globals.has(name);
  }

  #lvalPlace(e) {
    const l = this.#lval(e);
    if (l.varJs) return { varJs: l.varJs, type: l.type };
    const t = this.newTmp();
    this.#declareTmp(t);
    this.out.push(`${t}=${l.addr};`);
    return { addr: t, type: l.type, bitfield: l.bitfield };
  }

  /** Store an already-computed JS value into a place from #lvalPlace. */
  #storeAt(place, js, fromType) {
    if (!place) return;
    if (place.bitfield) { this.#initBitfield(place.addr, place.bitfield, js); return; }
    const v = coerce(this.ty, js, fromType ?? place.type, place.type);
    if (place.varJs) { this.out.push(`${P64.halves(place.varJs) ? P64.effects(this.#setVar(place.varJs, v, place.type)) : `${place.varJs}=${v}`};`); return; }
    this.out.push(storeExpr(place.addr, place.type, v) + ';');
  }

  #truth(e) {
    // A condition made of conditions stays one: `a < b && !c`, not `((a<b?1:0)!==0&&...`. Half the size, and
    // V8 reaches the branch at once in the code it has not optimised yet.
    const hint = this.#expected(e);
    if (hint) return this.#truth(hint);
    if (e.n === 'unary' && e.op === '!') return `(!${this.#truth(e.expr)})`;
    if (e.n === 'cast' && T.isInteger(e.type) && isCondition(e.expr)) return this.#truth(e.expr);
    const v = this.#rval(e);
    if (isCondition(e) && v.js.startsWith('(') && v.js.endsWith('?1:0)')) return `(${v.js.slice(1, -5)})`;
    if (T.isComplex(this.ty.decay(v.type ?? this.ty.INT))) return this.#cxTruth(v);
    if (P64.isPair(v.js) && is64(this.ty.decay(v.type))) return P64.truth(P64.pairOf(v.js));
    // A BigInt is never `!== 0` in the Number sense — the comparison has to use 0n.
    return is64(this.ty.decay(v.type ?? this.ty.INT)) ? `((${v.js})!==0n)` : `((${v.js})!==0)`;
  }

  /** The value in __builtin_expect(value, constant): the rest is advice. As the long it is declared to take. */
  #expected(e) {
    if (e.n !== 'call' || e.fn?.n !== 'ident' || e.fn.name !== '__builtin_expect' || e.args?.length !== 2) return null;
    return sideEffects(e.args[1]) ? null : { n: 'cast', type: this.ty.LONG, expr: e.args[0] };
  }

  // ------------------------------------------------------------- expressions

  /** An lvalue: an address expression plus its type. */
  /** What src/asm/borland.js needs from this function: its names, and its memory. */
  #asmEnv() {
    const U = { 1: this.ty.UCHAR, 2: this.ty.USHORT, 4: this.ty.ULONG };
    const nearOf = (a) => (a >= 0 && a < 0x10000 ? a : null);
    return this._asmEnv ??= {
      symbol: (name) => {
        const l = this.locals.get(name);
        if (l) {
          if (l.kind === 'slot') return { addr: `(_fp+${l.off}|0)`, type: l.type, local: true, near: 0 };
          if (l.kind === 'global') return { addr: String(l.addr), type: l.type, local: false, near: nearOf(l.addr) };
          throw new BorlandAsmError(`the local '${name}', which has no stack slot`);
        }
        const g = this.ctx.globals.get(name);
        if (g) return { addr: String(g.addr), type: g.type, local: false, near: nearOf(g.addr) };
        if (this.ctx.funcs.get(name)) return { isFunc: true };
        throw new BorlandAsmError(`'${name}', which is not a variable in scope`);
      },
      load: (addr, size) => loadExpr(addr, U[size]),
      // A function that patches code an x86 executor translated (Wolf3D's ScaleLine plants a RETF in a
      // compiled scaler and lifts it after the call) reports each store, so the executor drops what
      // the bytes no longer say (compile.codeWriters, tools/mirage-x86.mjs). Addresses are pure.
      store: this.ctx.codeWriters?.includes(this.decl.name)
        ? (addr, size, v) => `(${storeExpr(addr, U[size], v)},M.codeWritten&&M.codeWritten(${addr},${size}))`
        : (addr, size, v) => storeExpr(addr, U[size], v),
      /*
       * `OFFSET local` in Borland inline assembly is the local's displacement from BP in BORLAND's
       * frame -- measured: `char emmname[9]` alone in its function gives DX = -10, not the address
       * (goldens/borland-offset.json). PRISM's frame is its own, so the displacement is answered only
       * where Borland's layout is known from measurement: the function's ONLY automatic, an array, a
       * struct or a four-byte scalar at -(size rounded to a word), a char at -1. Anything else --
       * a second local, an int that Borland may keep in SI -- returns null and stays refused.
       */
      borlandFrameOffset: (name) => {
        const autos = [];
        collectAutos(this.decl.body, autos);
        if (autos.length !== 1 || autos[0].name !== name) return null;
        const t = autos[0].type;
        if (t.k === 'array' || T.isRecord(t) || t.size === 4) return -(Math.ceil(t.size / 2) * 2);
        if (t.size === 1 && T.isInteger(t)) return -1;
        return null;
      },
    };
  }

  /** What src/asm/msvc.js needs from this function: its names, its memory and its labels. */
  #msvcEnv() {
    const U = { 1: this.ty.UCHAR, 2: this.ty.USHORT, 4: this.ty.UINT };
    return this._msvcEnv ??= {
      symbol: (name) => {
        const l = this.locals.get(name);
        if (l) {
          if (l.kind === 'slot') return { addr: `(_fp+${l.off}|0)`, type: l.type };
          if (l.kind === 'global') return { addr: String(l.addr), type: l.type };
          throw new MsvcAsmError(`the local '${name}', which has no stack slot`);
        }
        const g = this.ctx.globals.get(name);
        if (g) return { addr: String(g.addr), type: g.type };
        if (this.ctx.funcs.get(name)) return { isFunc: true };
        throw new MsvcAsmError(`'${name}', which is not a variable in scope`);
      },
      load: (addr, size) => loadExpr(addr, U[size]),
      store: (addr, size, v) => storeExpr(addr, U[size], v),
      labelIndex: (name) => {
        const k = this.labels?.index.get(name);
        if (k === undefined) throw new MsvcAsmError(`the label '${name}', which has no state`);
        return k;
      },
    };
  }

  /** One instruction of a lowered __asm block, as JavaScript: '' when it does nothing. */
  #asmIns(ins) {
    const msvc = ins.isa === 'msvc';
    try { return msvc ? emitMsvcInstruction(ins, this.#msvcEnv()) : emitInstruction(ins, this.#asmEnv()); } catch (e) {
      if (e instanceof (msvc ? MsvcAsmError : BorlandAsmError)) unsup(`${msvc ? 'Visual C++' : 'Borland'} inline assembly: ${e.message}`);
      throw e;
    }
  }

  /** The register file's declaration and what is in it on entry; `out` is the function's lines. */
  #registerPrelude(out) {
    const body = [], d = this.decl;
    if (this.usesRegs) body.push(registerDecls(out));
    if (this.usesRegs && this.asmEntry) for (const [k, v] of Object.entries(this.asmEntry)) if (!k.startsWith('_')) body.push(`$r.${k}=${v & 0xffff};`);
    if (this.usesRegs && this.isHardErr) body.push(`if(!M.criticalError)throw new Error(${JSON.stringify(`${d.name}: a critical-error handler entered with no critical error`)});$r.di=M.criticalError.di&65535;`);
    if (this.usesMsvcRegs) body.push(MSVC_REGISTER_DECLS);
    if (this.usesRegs && this.isInterrupt) body.push('if(M.isrRegs)for(const _k of ["ax","bx","cx","dx","si","di","bp","es"])$r[_k]=M.isrRegs[_k]&65535;');
    return body;
  }

  /** What falling off the end returns when the last statement was assembler; null otherwise. */
  #registerReturn() {
    const t = this.decl.type.ret;
    if (!this.asm?.endsInAsm || t.k === 'void') return null;
    return this.usesMsvcRegs ? this.#eaxReturn(t) : this.#axReturn(t);
  }

  /** Falling off the end after an MSVC __asm block returns EAX -- EDX:EAX for eight bytes. */
  #eaxReturn(t) {
    if (T.isInteger(t) && !is64(t) && t.size <= 4) {
      const sh = 32 - t.size * 8;
      return t.size === 4 ? (t.signed ? '($e.eax|0)' : '($e.eax>>>0)') : t.signed ? `(($e.eax<<${sh})>>${sh})` : `($e.eax&${t.size === 1 ? 255 : 65535})`;
    }
    if (t.k === 'ptr') return '($e.eax|0)';
    // A float or a double comes back in ST(0), popped, as the x87 calling convention returns it.
    if (T.isFloat(t)) return t.size === 4 ? 'Math.fround($f.pop())' : '$f.pop()';
    if (T.isInteger(t) && is64(t)) return `(BigInt.${t.signed ? 'asIntN' : 'asUintN'}(64,(BigInt($e.edx>>>0)<<32n)|BigInt($e.eax>>>0)))`;
    return unsup(`Visual C++ inline assembly returning a ${T.typeName(t)} in registers`);
  }

  /** Falling off the end after an asm statement returns AX -- DX:AX for four bytes -- as Borland does. */
  #axReturn(t) {
    if (T.isInteger(t) && !is64(t) && t.size <= 2) {
      const sh = 32 - t.size * 8;
      return t.signed ? `(($r.ax<<${sh})>>${sh})` : `($r.ax&${t.size === 1 ? 255 : 65535})`;
    }
    if (T.isInteger(t) && !is64(t) && t.size === 4) return t.signed ? '(($r.dx<<16)|$r.ax)' : '((($r.dx<<16)|$r.ax)>>>0)';
    if (t.k === 'ptr' && t.size === 2) return '$r.ax';
    return unsup(`Borland inline assembly returning a ${T.typeName(t)} in registers`);
  }

  /** A static kept in a JS variable instead of memory (promote.js), as an lvalue; or null. A struct's
   *  first field is at the struct's own address: only a scalar name is the field's variable. */
  #promotedAt(addr, type) {
    const v = !T.isRecord(type) && type.k !== 'array' ? this.ctx.promoted?.get(addr) : null;
    // `addr` for `&` on a promoted const, whose bytes in memory stay equal to the variable
    return v ? { varJs: v.js, type, addr: String(addr) } : null;
  }

  /** An object at a fixed address: above DGROUP it is far, so its name and its address are segment:offset. */
  #objectAt(addr, type) {
    const l = { addr: String(addr), type };
    if (this.segoffModel && addr >= 65536 && type.k !== 'func') l.farJs = String(((addr >>> 4) << 16) | (addr & 15));
    return l;
  }

  #lval(e) {
    switch (e.n) {
      case 'ident': {
        const l = this.locals.get(e.name);
        if (l) {
          if (l.kind === 'slot') return { addr: `(_fp+${l.off}|0)`, type: l.type };
          if (l.kind === 'global') return this.#promotedAt(l.addr, l.type) ?? this.#objectAt(l.addr, l.type);
          if (l.kind === 'aggparam') return { addr: `(${l.js}|0)`, type: l.type };
          return { varJs: l.js, type: l.type };
        }
        /*
         * Not ours: it may be the ENCLOSING function's, reached through the static link. A slot
         * there is at the same offset in the frame `_up` points at; a JS variable there is
         * unreachable, which is why every name a nested function mentions was pinned to a slot.
         */
        if (this.parent) {
          const up = (this.ctx.parentScope ?? this.parent.locals).get(e.name);
          if (up) {
            if (up.kind === 'slot') return { addr: `(_up+${up.off}|0)`, type: up.type };
            if (up.kind === 'global') return this.#promotedAt(up.addr, up.type) ?? this.#objectAt(up.addr, up.type);
            if (up.kind === 'aggparam') unsup(`the enclosing function's '${e.name}'`);
          }
        }
        const g = this.ctx.globals.get(e.name);
        if (g) return this.#promotedAt(g.addr, g.type) ?? this.#objectAt(g.addr, g.type);
        const f = this.ctx.funcs.get(e.name);
        if (f) { this.#noteBuiltinRef(e.name, f); return { addr: String(f.addr), type: f.type, isFunc: true }; }
        // A library function named as a VALUE rather than called: `fp = puts`, `&puts`.
        const b = this.ctx.builtins?.get(e.name);
        if (b) {
          const addr = this.#builtinAddr(e.name);
          if (addr !== null) return { addr: String(addr), type: T.func(b.ret ?? this.ty.INT, []), isFunc: true };
        }
        /*
         * `__func__` is not a variable a program declares -- C99 6.4.2.2 says the compiler provides
         * it, as a static array holding the function's name. gcc's `__FUNCTION__` is the same thing
         * spelled older, and `__PRETTY_FUNCTION__` is too in C.
         */
        /*
         * Borland's pseudo-registers: `_AX = 3; geninterrupt(0x10);`. A name of the register file,
         * unsigned int for a word and unsigned char for a byte, as Borland types them. Only where the
         * program has not declared the name itself.
         */
        if (this.isPseudo?.(e.name)) {
          const r = PSEUDO.get(e.name);
          return { varJs: `$r.${r.acc}`, type: r.size === 2 ? this.ty.UINT : this.ty.UCHAR };
        }
        if (PSEUDO_REFUSED.has(e.name) && ['dos16', 'dos16m', 'dos16l'].includes(this.ctx.model ?? 'i386')) {
          unsup(`the pseudo-register ${e.name}, ${PSEUDO_REFUSED.get(e.name)}`);
        }
        if (/^(__func__|__FUNCTION__|__PRETTY_FUNCTION__)$/.test(e.name)) {
          // an arm or region moved out (outline.js) answers with the name of the function it came from
          const bytes = [...(this.decl.cname ?? this.decl.name)].map(c => c.charCodeAt(0) & 0xff);
          return { addr: String(this.mod.intern(bytes)), type: T.array(this.ty.CHAR, bytes.length + 1) };
        }
        throw new EmitError(`undeclared identifier '${e.name}'`);
      }
      /* `__real__ x = 5;` -- half of a complex object is an ordinary place. */
      case 'cxpart': {
        const base = this.#lval(e.expr);
        if (!T.isComplex(base.type)) unsup(`__real__/__imag__ of a ${T.typeName(base.type)}`);
        const of = base.type.complexOf;
        return { addr: e.part ? `(${base.addr}+${of.size}|0)` : base.addr, type: of };
      }
      case 'unary':
        if (e.op === '*') {
          const p = this.#rval(e.expr);
          const to = p.type.k === 'ptr' ? p.type.to : (p.type.k === 'array' ? p.type.of : null);
          if (!to) throw new EmitError('dereferencing a non-pointer');
          return { addr: `(${addrOfPtr(p.js, p.type)}|0)`, type: to, farJs: farOf(p.js, p.type, this.segoffModel) };
        }
        break;
      case 'index': {
        const b = this.#rval(e.base);
        const i = this.#rval(e.index);
        const bt = this.ty.decay(b.type);
        if (bt.k !== 'ptr') throw new EmitError('subscripting a non-pointer');
        const es = stride(bt.to);
        const bf = b.farJs ?? farOf(b.js, bt, this.segoffModel);
        return { addr: `(${b.lin ?? addrOfPtr(b.js, bt)}+Math.imul(${indexJs(this.ty, i)},${es})|0)`, type: bt.to,
          farJs: bf && `M.farAdd(${bf},Math.imul(${indexJs(this.ty, i)},${es}))` };
      }
      case 'member': {
        let recAddr, rec, recFar = null;
        if (e.arrow) {
          const p = this.#rval(e.base);
          rec = p.type.k === 'ptr' ? p.type.to : p.type;
          recAddr = `(${addrOfPtr(p.js, p.type)}|0)`;
          recFar = farOf(p.js, p.type, this.segoffModel);
        } else {
          const l = this.#lval(e.base);
          if (l.varJs) throw new EmitError('member access on a value with no address');
          rec = l.type;
          recAddr = l.addr;
          recFar = l.farJs ?? null;
        }
        const f = findField(rec, e.field);
        if (!f) {
          /*
           * What it DOES have, because the interesting case is never a typo -- it is a tag that
           * resolved to a different or an unfinished type, and the member list says which at a
           * glance instead of after an hour of reading headers.
           */
          const have = rec.complete === false ? '(incomplete)'
            : (rec.fields ?? []).map(x => x.name ?? '<anon>').join(' ') || '(no members)';
          throw new EmitError(`'${T.typeName(rec)}' has no member '${e.field}' -- it has: ${have}`);
        }
        if (f.bits !== undefined) return { addr: recAddr, type: f.type, bitfield: f };
        // a field of a static struct kept as one variable per field (promote.js)
        const kept = !e.arrow && /^\d+$/.test(recAddr) ? this.#promotedAt(+recAddr + f.offset, f.type) : null;
        if (kept) return kept;
        return { addr: `(${recAddr}+${f.offset}|0)`, type: f.type, farJs: recFar && `M.farAdd(${recFar},${f.offset})` };
      }
      case 'str': {
        const addr = this.#stringAddr(e);
        return { addr: String(addr), type: e.type ?? T.array(this.ty.CHAR, null), isString: true };
      }
      case 'call': {
        // The call evaluates to the address of the sret buffer, so `f().field` and `x = f()` both
        // work — and it is evaluated exactly once, which is why the caller must not use this twice.
        const c = this.#rval(e);
        if (!T.isRecord(c.type)) throw new EmitError('a call returning a scalar is not an lvalue');
        return { addr: `(${c.js}|0)`, type: c.type };
      }
      /*
       * A struct-valued `?:` is not an lvalue in C, but tier-0 still needs an ADDRESS for it: struct
       * assignment copies from one. So materialise it — a slot in this frame, filled by whichever
       * branch runs, and the slot's address is the result.
       *
       * SQLite's generated parser writes exactly this shape, and refusing it left the entire SQL
       * parser unimplemented.
       */
      /*
       * A record-valued comma or assignment: `(a, s).f` and `(s = t).f` are both ordinary C, and
       * neither result is an lvalue -- but tier-0 needs an ADDRESS for a record all the same, for
       * exactly the reason the `cond` case below explains.
       *
       * Deliberately NOT the GNU lvalue extensions. `(a, b) = x` and `(a = b) = c` on scalars were
       * removed from gcc years ago and gcc 12 rejects them, so accepting them here would make PRISM
       * compile programs the reference will not -- a divergence in the direction no gate looks.
       * Restricting to records keeps this a tier-0 implementation detail rather than a dialect.
       */
      case 'comma': {
        // The parser leaves a comma's own type null, so the type is the RIGHT operand's.
        if (!T.isRecord(e.type ?? e.b?.type ?? this.ty.INT)) break;
        const left = this.#rval(e.a);
        const l = this.#lval(e.b);
        return { ...l, addr: `(${left.js},${l.addr})` };
      }
      case 'assign': {
        if (!T.isRecord(e.type ?? this.ty.INT)) break;
        const done = this.#rval(e);          // performs the assignment
        const l = this.#lval(e.lhs);         // then the object it wrote to
        return { ...l, addr: `(${done.js},${l.addr})` };
      }
      /*
       * A COMPOUND LITERAL, `(T){ ... }`. C99 6.5.2.5 makes it an lvalue with automatic storage and
       * the lifetime of the enclosing block, so a frame slot is not an implementation convenience --
       * it is the storage the standard describes.
       *
       * The initialisation is emitted IN PLACE, as a comma expression, rather than hoisted ahead of
       * the statement. That matters when the literal sits inside a branch or a `?:`: hoisting would
       * run its initialisers whether or not the branch is taken, and initialisers can have side
       * effects. OpenTyrian's file.c returns `(File){ f, errno, f == NULL }`, which reads errno.
       */
      case 'compound': {
        const t = e.type;
        if (!t || t.size == null) throw new EmitError('a compound literal of incomplete type');
        const off = this.slot(t.size, t.align);
        const at = `(_fp+${off}|0)`;
        const steps = this.#captureInit(at, t, e.init);
        return { addr: steps.length ? `(${steps.join(',')},${at})` : at, type: t };
      }
      /*
       * A record-valued statement expression. Same rule as the comma and the conditional above: the
       * result is not an lvalue, but a record travels as its address in tier-0, and `({...}).x` is
       * ordinary GNU C.
       */
      case 'stmtexpr': {
        if (!T.isRecord(e.type ?? this.ty.INT)) break;
        const v = this.#stmtExpr(e);
        return { addr: v.js, type: v.type };
      }
      case 'cond': {
        if (!T.isRecord(e.type ?? this.ty.INT)) break;
        const off = this.slot(e.type.size, e.type.align);
        const at = `(_fp+${off}|0)`;
        const a2 = this.#lval(e.then ?? e.cond);
        const b2 = this.#lval(e.els);
        return {
          addr: `(${this.#truth(e.cond)}?M.copy(${at},${a2.addr},${e.type.size}):` +
            `M.copy(${at},${b2.addr},${e.type.size}),${at})`,
          type: e.type,
        };
      }
    }
    /*
     * A CAST AS AN LVALUE, Borland's extension (and gcc's before 4.0): `(long)pcSound = 0;`
     * (id_sd.c), `*((char far *)*(char far **)outfile)++ = data;` (jam_io.c). It means
     * `*(T *)&obj` -- the object's own bytes, read and written as T -- so it is allowed only where
     * that says something: an integer, enum or pointer of the SAME size, and refused by name
     * otherwise. A local under such a cast is pinned to memory (collectAddressTaken), so the bytes
     * exist. Under PRISM's linear far pointers, `(long)farptr` read this way is the same number the
     * rvalue cast gives, which keeps the two consistent.
     */
    if (e.n === 'cast') {
      const inner = this.#lval(e.expr);
      const to = e.type, from = inner.type;
      const scalar = (t) => t && (T.isInteger(t) || t.k === 'enum' || t.k === 'ptr');
      if (inner.bitfield || !scalar(to) || !scalar(from)) {
        unsup(`a cast as an lvalue from ${T.typeName(from)} to ${T.typeName(to)}`);
      }
      // A NARROWER integer over an integer is its low part, at the same address on a little-endian
      // machine: `(unsigned)postsource = texture` with `long postsource` (WL_DRAW.C), whose two words
      // the program writes one by one and its asm loads with LDS. Not over a pointer: a PRISM far
      // pointer is linear, and its low word is not the offset Borland's would hold.
      // ...and over a segment:offset far pointer, whose low word IS its offset: Wolf3D's ScaleShape
      // sets linecmds' offset with `(unsigned)linecmds = *cmdptr--`, as Borland's word store does.
      const narrower = to.size < from.size && (T.isInteger(to) || to.k === 'enum') && (T.isInteger(from) || from.k === 'enum' || isSegOff(from));
      // `&(memptr)temp` over `byte far *temp` (Blake Stone's BuildTables): the pointer's SEGMENT word, as
      // Borland C++ 3.1 compiles it -- it passes the address of temp + 2.
      if (isSeg(to) && isSegOff(from) && !inner.varJs) return { ...inner, addr: `(${inner.addr}+2|0)`, type: to };
      if (to.size !== from.size && !narrower) {
        unsup(`a cast as an lvalue from ${T.typeName(from)} to ${T.typeName(to)}, which differ in size`);
      }
      if (inner.varJs) throw new EmitError('internal: a cast lvalue on a variable that was not given a slot');
      return { ...inner, type: to };
    }
    /*
     * A COMPLEX value that is not a place -- `f(z * w)`, `return z + 1.0`, `(_Complex double)1` --
     * still has an address, because that is how a complex value travels here. Every caller that
     * asks for an lvalue wants somewhere to copy FROM, and this is it.
     */
    if (T.isComplex(e.type ?? this.ty.INT)) {
      const v = this.#rval(e);
      return { addr: v.js, type: v.type };
    }
    /*
     * An AST node name and nothing else is not a diagnostic. `'bin' is not an lvalue` sent me
     * reading a whole file for a variable called bin; the loc every node already carries says which
     * line, and the operator says which expression.
     */
    const where = e.loc ? ` at ${e.loc.file}:${e.loc.line}` : '';
    throw new EmitError(`'${e.n}'${e.op ? ` (${e.op})` : ''} is not an lvalue${where}`);
  }

  /*
   * A safepoint on a loop's back edge.
   *
   * This is the one thing that makes a loop in pure guest C observable. Neither profiler can see one:
   * a program spinning in its own code calls no runtime service and crosses no unit boundary, so
   * there is nothing to count. A check here is the only place the host can regain control.
   *
   * It is off by default and it is not free — a decrement and a compare on every iteration of every
   * loop, which is exactly the cost measured when an x86 recompiler studied this. Emitting it as a budget
   * rather than a call keeps the common case to two operations and never leaves the loop.
   *
   * The general form of this is what would let Stop interrupt a `while (1);` — the same mechanism,
   * a different handler.
   *
   * Two modes. `true` puts one on EVERY back edge, and the count is part of the program's clock:
   * src/env/pcirq.js turns edges into PIT time and tools/raven.mjs counts them for a deterministic
   * tic, so changing which edges count would change the frames those gates pin. `'lean'` skips
   * the loops countedFor proves end on their own and charges their trip count on entry instead.
   *
   * What lean does NOT do is skip loops that make calls. A call is not a yield: most library
   * services and every compiled callee return without passing anything the page can act at (spin
   * damping wraps only the services a descriptor names). Jump 'n Bump's
   * `while (key_pressed(1) == 1) dj_mix();` calls two functions and still needs its back edge.
   * Measured too: with M a fast object, the budget as a module variable or a typed-array cell is
   * SLOWER than M.spBudget (spectralnorm 583 -> 1009 ms), so it stays a property of M.
   */
  #safepoint() {
    if (!this.ctx.safepoints) return '';
    const id = this.mod.safepoints.length;
    this.mod.safepoints.push(`${this.decl.name}#${this.mod.safepoints.length}`);
    // A function with a register file hands it over: an interrupt delivered here gives its handler
    // the registers this code holds (src/env/pcirq.js).
    return `if(--M.spBudget<0)M.sp_(${id}${this.usesRegs ? ',$r' : ''});`;
  }

  /*
   * The entry charge of a loop countedFor exempts. The count is computed on the JS numbers the
   * operands hold, which a mixed-sign comparison can make wrong in either direction: harmless, since
   * lean mode promises the handler a rate, not an exact count (exact mode never gets here).
   */
  #precharge(counted) {
    const cond = counted.test;
    const id = this.mod.safepoints.length;
    this.mod.safepoints.push(`${this.decl.name}#${id}`);
    const iv = this.#rval(cond.a.n === 'ident' && cond.a.name === counted.i ? cond.a : cond.b).js;
    const bv = this.#rval(counted.bound).js;
    const trip = counted.dir > 0 ? `(${bv})-(${iv})` : `(${iv})-(${bv})`;
    return `{const $spT=${trip}${counted.incl ? '+1' : ''};if($spT>0&&(M.spBudget-=$spT)<0)M.sp_(${id}${this.usesRegs ? ',$r' : ''});}`;
  }

  #stringAddr(e) {
    // `L"a" "b"` is ONE wide string: the wideness of the concatenation is decided first, and every
    // part is then encoded at that width. Encoding each part at its own width put a 1-byte 'b' after
    // a 4-byte 'a' (20010325-1.c).
    const wide = e.parts.some(p => isWideLiteral(p.v));
    const bytes = [];
    for (const part of e.parts) bytes.push(...literalBytes(part.v, wide).bytes);
    // Module.intern appends ONE NUL byte; a wide string needs a full 4-byte terminator.
    for (let k = 1; k < (wide ? 4 : 1); k++) bytes.push(0);
    return this.mod.intern(bytes);
  }

  /** An rvalue: a JS expression plus its C type. */
  #rval(e) {
    switch (e.n) {
      // The mask must follow the literal's SIGNEDNESS: asIntN on `18446744073709551615ULL` gives
      // -1n, and `(double)` of that is -1 (gcc's 920710-1.c).
      case 'num': return is64(e.type)
        ? { js: `${e.type.signed ? BigInt.asIntN(64, e.value) : BigInt.asUintN(64, e.value)}n`, type: e.type }
        : { js: String(BigInt.asIntN(32, e.value)), type: e.type };
      case 'char': return { js: String(Number(e.value)), type: this.ty.INT };
      /*
       * offsetof is a constant, and constEval already knows how to walk the member path — including
       * through arrays and nested structs. It reached the emitter unhandled only because nothing had
       * used it in an ordinary expression before; SQLite uses it in 38 functions.
       */
      case 'offsetof': return { js: String(constEval(e)), type: this.ty.UINT };
      case 'float': return { js: e.type.name === 'float' ? `Math.fround(${e.value})` : String(e.value), type: e.type };
      // The element type comes from the literal, not from `char`: indexing `L"ab"` must read a
      // wchar_t. Hardcoding char here made `L"a" "b"[1]` read one byte (20010325-1.c).
      case 'str': return { js: String(this.#stringAddr(e)), type: this.ty.ptr(e.type?.of ?? this.ty.CHAR) };

      case 'ident': {
        const l = this.#lval(e);
        if (l.isFunc) return { js: l.addr, type: this.ty.ptr(l.type) };
        if (l.varJs) return { js: l.varJs, type: l.type };
        if (l.type.k === 'array') return l.farJs ? { js: l.farJs, type: this.ty.ptr(l.type.of, 'far'), lin: l.addr } : { js: l.addr, type: this.ty.ptr(l.type.of) };
        if (l.type.k === 'func') return { js: l.addr, type: this.ty.ptr(l.type) };
        // A struct's "value" in tier-0 IS its address, exactly as an array's is: every legal
        // consumer of a struct rvalue -- assignment, an argument, a return, a member access,
        // sizeof -- wants the address and copies from it. Refusing here made `(void)tok;` fail,
        // which SQLite's generated parser writes to silence an unused-parameter warning.
        if (T.isRecord(l.type)) return { js: l.addr, type: l.type };
      return { js: loadExpr(l.addr, l.type), type: l.type };
      }

      case 'index': case 'member': {
        const l = this.#lval(e);
        // A bitfield read undergoes the INTEGER PROMOTIONS, and the promoted type is not the
        // declared one: `unsigned int u:7` becomes `int`, because an int represents every value a
        // 7-bit unsigned field can hold. Returning the declared type made `bit.u % 61` unsigned and
        // gcc's bitfld-1.c exists precisely to catch that.
        if (l.bitfield) return { js: this.#loadBitfield(l), type: bitfieldPromoted(this.ty, l.bitfield) };
        if (l.varJs) return { js: l.varJs, type: l.type };     // a static struct's field kept in a variable (promote.js)
        if (l.type.k === 'array') return l.farJs ? { js: l.farJs, type: this.ty.ptr(l.type.of, 'far'), lin: l.addr } : { js: l.addr, type: this.ty.ptr(l.type.of) };
        if (T.isRecord(l.type)) return { js: l.addr, type: l.type };
        return { js: loadExpr(l.addr, l.type), type: l.type };
      }

      case 'unary': return this.#unary(e);
      case 'bin': return this.#binary(e);
      case 'assign': return this.#assign(e);
      case 'cast': {
        const v = this.#rval(e.expr);
        if (e.type.k === 'void') return { js: P64.inTurn(P64.doing(v.js), '0'), type: T.VOID };
        if (T.isComplex(e.type) || T.isComplex(v.type)) return this.#cxConvert(v, e.type);
        return { js: coerce(this.ty, v.js, this.ty.decay(v.type), e.type), type: e.type };
      }
      case 'cond': {
        if (!e.then) return this.#elvis(e);
        const c = this.#truth(e.cond);
        const a = this.#rval(e.then);
        const b = this.#rval(e.els);
        const type = unifyCond(this.ty, a.type, b.type);
        if (is64(type) && P64.pairsOn()) {
          const B = P64.pairOf(coerceTo(this.ty, b, type));
          return { js: P64.spell(P64.choose(c, P64.pairOf(coerceTo(this.ty, a, type)), B), type.signed), type };
        }
        return { js: `(${c}?${coerceTo(this.ty, a, type)}:${coerceTo(this.ty, b, type)})`, type };
      }
      case 'comma': {
        const a = this.#rval(e.a), b = this.#rval(e.b);
        const first = P64.doing(a.js);
        if (is64(b.type) && P64.isPair(b.js)) return { js: P64.spell(P64.after(first, P64.pairOf(b.js)), b.type.signed), type: b.type };
        return { js: P64.inTurn(first, b.js), type: b.type };
      }
      case 'call': return this.#call(e);
      case 'preinc': case 'postinc': return this.#incdec(e);
      case 'labeladdr': {
        const k = e.k ?? this.labels?.index.get(e.name);
        if (k === undefined) unsup(`the address of label '${e.name}'`);
        return { js: String(k), type: this.ty.ptr(T.VOID) };
      }
      // `2.0i`: the constant IS the imaginary half.
      case 'imaginary':
        return this.#cxMake(e.type, this.#cxNum(0, e.type.complexOf), this.#cxNum(e.value, e.type.complexOf));
      case 'cxpart': {
        const v = this.#rval(e.expr);
        if (!T.isComplex(v.type)) {
          // On a real operand: __real__ is the value, __imag__ is a zero of the same type.
          return e.part === 0 ? v : { js: P64.inTurn(P64.doing(v.js), this.#cxNum(0, this.ty.decay(v.type))), type: this.ty.decay(v.type) };
        }
        const of = v.type.complexOf;
        const t = this.newTmp(); this.#declareTmp(t);
        return { js: this.#cxAfter(`${t}=${v.js}`, loadExpr(e.part ? `(${t}+${of.size}|0)` : t, of), of), type: of };
      }
      case 'asmcc': return { js: `(${e.js}?1:0)`, type: this.ty.INT };
      case 'asmval': return { js: `(${e.js}|0)`, type: this.ty.INT };
      case 'sizeoftype':
        if (e.target.vlaSize) return { js: `(${e.target.vlaSize}>>>0)`, type: this.ty.UINT };
        if (e.size) return this.#rval(e.size);
        return { js: String(e.target.size), type: this.ty.UINT };
      case 'sizeofexpr': {
        const t = e.expr.type;
        // A variable-length array, or a row of one: the size its declaration computed (C99 6.5.3.4)
        if (t?.vlaSize) return { js: `(${t.vlaSize}>>>0)`, type: this.ty.UINT };
        if (!t || t.size == null) throw new EmitError('sizeof an expression of unknown type');
        return { js: String(t.size), type: this.ty.UINT };
      }
      case 'alignoftype': return { js: String(e.target.align), type: this.ty.UINT };
      // `__alignof__ x` -- the alignment of the EXPRESSION's type, and like sizeof it does not
      // evaluate x.
      case 'alignofexpr': {
        const t = e.expr?.type;
        // A FUNCTION has no alignment here: its address is a table index, so `__alignof__(func)`
        // could only ever be a plausible-looking wrong number (gcc's align-3.c asks for 256).
        if (t?.k === 'func') unsup('__alignof__ of a function');
        if (!t || t.align == null) throw new EmitError('__alignof__ of an expression of unknown type');
        return { js: String(t.align), type: this.ty.UINT };
      }
      /*
       * As an rvalue. A record IS its address here -- that is how every record-valued expression
       * travels in tier-0, and it is what lets `return (File){...}` reach the sret buffer. A scalar
       * compound literal, `(int){3}`, is read back out of its slot.
       */
      case 'compound': {
        const l = this.#lval(e);
        if (T.isRecord(l.type) || l.type.k === 'array') return { js: l.addr, type: l.type };
        return { js: loadExpr(l.addr, l.type), type: l.type };
      }
      case 'stmtexpr': return this.#stmtExpr(e);
      case 'offsetof':
        return unsup(`'${e.n}'`);
    }
    throw new EmitError(`cannot emit expression '${e.n}'`);
  }

  #unary(e) {
    if (e.op === '&') {
      const l = this.#lval(e.expr);
      if (l.varJs && l.addr === undefined) throw new EmitError(`internal: '&' on a variable that was not given a slot`);
      if (l.varJs) return { js: l.addr, type: this.ty.ptr(l.type) };
      if (l.farJs) return { js: l.farJs, type: this.ty.ptr(l.type, 'far') };
      return { js: l.addr, type: this.ty.ptr(l.type) };
    }
    if (e.op === '*') {
      const l = this.#lval(e);
      if (l.type.k === 'array') return { js: l.addr, type: this.ty.ptr(l.type.of) };
      if (l.type.k === 'func') return { js: l.addr, type: this.ty.ptr(l.type) };
      // A record rvalue IS its address in tier-0, the same rule as an array's -- and `*p` on a
      // struct or union pointer is a place that rule was missing. csmith reaches it constantly
      // because it passes unions by value through pointers; the two sibling sites above already
      // had the guard.
      if (T.isRecord(l.type)) return { js: l.addr, type: l.type };
      return { js: loadExpr(l.addr, l.type), type: l.type };
    }
    const v = this.#rval(e.expr);
    if (T.isComplex(this.ty.decay(v.type))) {
      // `-z` negates both halves; `~z` is the CONJUGATE, which is what gcc makes it mean on a
      // complex value rather than a bitwise complement.
      const of = v.type.complexOf;
      if (e.op === '!') return { js: `(!${this.#cxTruth(v)}?1:0)`, type: this.ty.INT };
      const p = this.#cxParts(v, of);
      if (e.op === '+') return { js: `(${p.pin},${this.#cxMake(v.type, p.re, p.im).js})`, type: v.type };
      if (e.op === '-') return { js: `(${p.pin},${this.#cxMake(v.type, this.#cxNegate(p.re, of), this.#cxNegate(p.im, of)).js})`, type: v.type };
      if (e.op === '~') return { js: `(${p.pin},${this.#cxMake(v.type, p.re, this.#cxNegate(p.im, of)).js})`, type: v.type };
      unsup(`unary '${e.op}' on a complex value`);
    }
    const t = this.ty.promote(this.ty.decay(v.type));
    const V = coerce(this.ty, v.js, this.ty.decay(v.type), t);
    if (is64(t) && P64.pairsOn()) {
      if (e.op === '+') return { js: V, type: t };
      const p = P64.pairOf(V);
      return e.op === '!' ? { js: `(!${P64.truth(p)}?1:0)`, type: this.ty.INT } : { js: P64.spell(P64.unary(e.op, p), t.signed), type: t };
    }
    if (is64(t)) {
      switch (e.op) {
        case '+': return { js: V, type: t };
        case '-': return { js: mask64(`-(${V})`, t), type: t };
        case '~': return { js: mask64(`~(${V})`, t), type: t };
        case '!': return { js: `((${V})===0n?1:0)`, type: this.ty.INT };
      }
    }
    switch (e.op) {
      case '+': return { js: V, type: t };
      case '-': return T.isFloat(t) ? { js: `(-(${v.js}))`, type: t } : { js: fitInt(this.ty, `((0-(${v.js}))|0)`, t), type: t };
      case '~': return { js: fitInt(this.ty, `(~(${v.js}))`, t), type: t };
      case '!': return { js: `((${v.js})===0?1:0)`, type: this.ty.INT };
    }
    throw new EmitError(`unary '${e.op}'`);
  }

  /**
   * A shift by a constant negative count, which C leaves undefined, under compile.negativeShift 'reverse': the shift
   * the other way, as Watcom C 10 compiled Rise of the Triad's `height << (10-6-8)` to `sar eax,4`. Open Watcom
   * and gcc leave the count to the processor, which masks it (the default).
   */
  #reversedShift(op, count) {
    if (this.ctx.negativeShift !== 'reverse' || !/^(<<|>>)=?$/.test(op)) return null;
    let n;
    try { n = Number(evalConstNumber(this.ty, count)); } catch { return null; }
    if (!(n < 0)) return null;
    return { op: (op[0] === '<' ? '>>' : '<<') + op.slice(2), count: { n: 'num', value: BigInt(-n), type: this.ty.INT } };
  }

  #binary(e) {
    const rev = this.#reversedShift(e.op, e.b);
    if (rev) return this.#binary({ ...e, op: rev.op, b: rev.count });
    const op = e.op;
    /*
     * && and || FIRST, before either operand is emitted as a value. They used to come after
     * `#rval(e.a), #rval(e.b)`, whose results they never used: every operand was emitted twice,
     * once to be thrown away and once through #truth, so a chain of n of them cost 2^n. MAME
     * 0.37b5's fronthlp.c tests its command line with one `||` of several dozen strcmp's, and the
     * build did not end. Emitted once now -- which is also the only number of times an operand
     * that hoists a statement may be emitted.
     */
    if (op === '&&') return { js: `((${this.#truth(e.a)}&&${this.#truth(e.b)})?1:0)`, type: this.ty.INT };
    if (op === '||') return { js: `((${this.#truth(e.a)}||${this.#truth(e.b)})?1:0)`, type: this.ty.INT };
    let a = this.#rval(e.a), b = this.#rval(e.b);
    let at = this.ty.decay(a.type), bt = this.ty.decay(b.type);

    // Complex arithmetic works on the halves, so it cannot share the scalar paths below.
    if (T.isComplex(at) || T.isComplex(bt)) {
      if (op === '==' || op === '!=') return this.#cxCompare(a, b, op);
      return this.#cxBinary(a, b, op);
    }

    /*
     * A _seg pointer plus or minus an integer is Borland's one arithmetic on it, and its result is a
     * FAR pointer, seg:n*sizeof -- `map = mapsegs[0]+offset` is how Keen Dreams reaches a map cell.
     * So the paragraph becomes its address and the rest is ordinary far arithmetic. The difference of
     * two _seg pointers is not given a meaning here, and nothing in the corpus takes one.
     */
    if (isSeg(at) && isSeg(bt) && op === '-') unsup('arithmetic on a _seg pointer');
    if (isSeg(at) && T.isInteger(bt) && (op === '+' || op === '-')) {
      const far = this.ty.ptr(at.to, 'far');
      a = { js: segAsFar(a.js, far), type: at = far };
    } else if (isSeg(bt) && T.isInteger(at) && op === '+') {
      const far = this.ty.ptr(bt.to, 'far');
      b = { js: segAsFar(b.js, far), type: bt = far };
    }
    // Pointer arithmetic scales by the pointee, and p - q divides by it.
    if (at.k === 'ptr' && T.isInteger(bt) && (op === '+' || op === '-')) {
      const s = stride(at.to);
      return { js: ptrAdd(a.js, `${op === '-' ? '-' : ''}Math.imul(${indexJs(this.ty, b)},${s})`, at), type: at };
    }
    if (bt.k === 'ptr' && T.isInteger(at) && op === '+') {
      const s = stride(bt.to);
      return { js: ptrAdd(b.js, `Math.imul(${indexJs(this.ty, a)},${s})`, bt), type: bt };
    }
    if (at.k === 'ptr' && bt.k === 'ptr' && op === '-') {
      const s = stride(at.to);
      // ptrdiff_t: a LONG between huge pointers, whose distance can pass 64K; an int otherwise --
      // two bytes under a 16-bit model (Watcom -mm: sizeof(hp - hp) 4, fp - fp and np - np 2).
      const d = (at.qual === 'huge' || bt.qual === 'huge') ? this.ty.LONG : this.ty.INT;
      // Two far pointers differ by their offsets (Borland's far subtraction); huge ones by address.
      const side = (p, t) => (!isSegOff(t) ? `(${p})` : t.qual === 'huge' ? `M.lin(${p})` : `((${p})&65535)`);
      return { js: fitInt(this.ty, `(((${side(a.js, at)}-${side(b.js, bt)})|0)/${s}|0)`, d), type: d };
    }

    const CMP = { '==': '===', '!=': '!==', '<': '<', '>': '>', '<=': '<=', '>=': '>=' };
    if (op in CMP) {
      // A _seg pointer against another KIND of pointer compares addresses, so the paragraph is scaled;
      // against a _seg pointer or against 0 both sides are already paragraphs.
      // Against a segment:offset far pointer a _seg pointer is seg:0, the same representation.
      if (isSeg(at) && bt.k === 'ptr' && !isSeg(bt)) a = { js: isSegOff(bt) ? segAsFar(a.js, bt) : addrOfPtr(a.js, at), type: at };
      if (isSeg(bt) && at.k === 'ptr' && !isSeg(at)) b = { js: isSegOff(at) ? segAsFar(b.js, at) : addrOfPtr(b.js, bt), type: bt };
      if (at.k === 'ptr' || bt.k === 'ptr') {
        // Far pointers are ORDERED by their offsets (Borland compares only those for < > <= >=) and
        // equal when both words are; huge ones are ordered by address.
        if ((isSegOff(at) || isSegOff(bt)) && op !== '==' && op !== '!=') {
          const huge = at.qual === 'huge' || bt.qual === 'huge';
          const side = (p, t) => (!isSegOff(t) ? `((${p})>>>0)` : huge ? `M.lin(${p})` : `((${p})&65535)`);
          return { js: `(${side(a.js, at)}${CMP[op]}${side(b.js, bt)}?1:0)`, type: this.ty.INT };
        }
        return { js: `(((${a.js})>>>0)${CMP[op]}((${b.js})>>>0)?1:0)`, type: this.ty.INT };
      }
      const c = this.ty.usualArith(at, bt);
      const A = coerce(this.ty, a.js, at, c), B = coerce(this.ty, b.js, bt, c);
      if (T.isFloat(c)) return { js: `((${A})${CMP[op]}(${B})?1:0)`, type: this.ty.INT };
      // Both sides are already masked to the same 64-bit signedness, so a plain BigInt comparison
      // is correct — `>>>0` would throw on a BigInt.
      if (is64(c)) return { js: `(${P64.pairsOn() ? P64.compare(op, P64.pairOf(A), P64.pairOf(B), c.signed) : `(${A})${CMP[op]}(${B})`}?1:0)`, type: this.ty.INT };
      if (T.isUnsigned(c)) return { js: `(((${A})>>>0)${CMP[op]}((${B})>>>0)?1:0)`, type: this.ty.INT };
      return { js: `((${A})${CMP[op]}(${B})?1:0)`, type: this.ty.INT };
    }

    if (op === '<<' || op === '>>') {
      const t = this.ty.promote(at);
      const A = coerce(this.ty, a.js, at, t);
      if (is64(t)) {
        // The count is an ordinary integer and must be converted; the result is masked back to 64.
        return { js: shift64(op, A, coerce(this.ty, b.js, bt, this.ty.INT), t), type: t };
      }
      // The COUNT is converted on its own -- a shift has no common type, C99 6.5.7p3 -- so a 64-bit
      // count on a 32-bit value becomes an ordinary number. Left as a BigInt, `&31` threw
      // "Cannot mix BigInt and other types" out of `(unsigned)a >> 3ULL` (gcc's pr82192.c).
      const sh = `((${coerce(this.ty, b.js, bt, this.ty.INT)})&31)`;
      if (op === '<<') return { js: fitInt(this.ty, `((${A})<<${sh})`, t), type: t };
      return { js: fitInt(this.ty, T.isUnsigned(t) ? `((${A})>>>${sh})` : `((${A})>>${sh})`, t), type: t };
    }

    const c = this.ty.usualArith(at, bt);
    const A = coerce(this.ty, a.js, at, c), B = coerce(this.ty, b.js, bt, c);
    if (T.isFloat(c)) {
      const raw = `((${A})${op}(${B}))`;
      if (c.name !== 'float' && this.ty.x87pc && '+-*/'.includes(op)) return { js: `M.pc${X87_OP[op]}(${A},${B})`, type: c };
      return { js: c.name === 'float' ? `Math.fround(${raw})` : raw, type: c };
    }
    if (is64(c)) return { js: bin64(op, A, B, c), type: c };
    const u = T.isUnsigned(c);
    const fit = (js) => ({ js: fitInt(this.ty, js, c), type: c });
    switch (op) {
      case '+': return fit(`((${A})+(${B})|0)`);
      case '-': return fit(`((${A})-(${B})|0)`);
      case '*': return fit(`Math.imul(${A},${B})`);
      case '/': return fit(u ? `((((${A})>>>0)/((${B})>>>0))|0)` : `(((${A})/(${B}))|0)`);
      case '%': return fit(u ? `((((${A})>>>0)%((${B})>>>0))|0)` : `(((${A})%(${B}))|0)`);
      case '&': return fit(`((${A})&(${B}))`);
      case '|': return fit(`((${A})|(${B}))`);
      case '^': return fit(`((${A})^(${B}))`);
    }
    throw new EmitError(`binary '${op}'`);
  }

  /*
   * Which side of an assignment is designated first is unspecified, and the compiler a program was
   * built with decided it. tools/gate-evalorder.mjs measured every Debian i386 gcc (C), and
   * src/toolchain.js turns a target's compile.gcc into these two options:
   *
   *                    `p->x = f()`   `p->s = g()` (struct)   `p->x += f()`
   *   gcc 2.7, 2.95     right first    right first             right first     rhs / rhs
   *   gcc 4.1 .. 4.7    left first     left first              left first      lhs / lhs
   *   gcc 4.9 .. 12     left first     left first              right first     lhs / rhs
   *   absent            right first    left first              left first      (PRISM's own, older)
   *                                                                            assignOrder / compoundOrder
   *
   * Abuse sees it: lisp.c's `cur->car = compile(s)` collects garbage inside compile(), which moves
   * `cur`. Built by gcc 2.7.2.3, as Debian shipped it, the store follows the cell; built by gcc 12
   * it lands in the old one and the Lisp silently loses forms. In every order a compound
   * assignment still READS its lvalue after the right side; that part is not negotiable (below).
   */
  #assign(e) {
    const rev = this.#reversedShift(e.op, e.rhs);
    if (rev) return this.#assign({ ...e, op: rev.op, rhs: rev.count });
    const l = this.#lval(e.lhs);
    if (l.bitfield) return this.#assignBitfield(l, e);
    const rhsType = l.type;
    const name = e.op === '=' ? 'assignOrder' : 'compoundOrder';
    const order = this.ctx[name];
    if (order !== undefined && order !== 'rhs' && order !== 'lhs') throw new EmitError(`${name} must be 'rhs' or 'lhs', not ${JSON.stringify(order)}`);
    // Whether this assignment takes the left side's address before running the right side; absent,
    // a compound assignment does and a plain one leaves it to the shape (struct first, scalar after).
    const leftFirst = order === undefined ? e.op !== '=' || null : order === 'lhs';

    if (e.op === '=') {
      if (T.isComplex(rhsType) || T.isRecord(rhsType) || rhsType.k === 'array') {
        // Struct assignment is a byte copy; C allows it and game code uses it constantly.
        const src = T.isComplex(rhsType) ? this.#cxConvert(this.#rval(e.rhs), rhsType).js : this.#lval(e.rhs).addr;
        // `done`: the same copy for a statement, which does not read its value (copyDone).
        if (order === undefined) return { js: `M.copy(${l.addr},${src},${rhsType.size})`, done: copyDone(l.addr, src, rhsType.size), type: rhsType };
        const at = this.newTmp(); this.#declareTmp(at);
        const st = this.newTmp(); this.#declareTmp(st);
        const first = leftFirst ? `${at}=${l.addr},${st}=${src}` : `${st}=${src},${at}=${l.addr}`;
        return { js: `(${first},M.copy(${at},${st},${rhsType.size}))`, type: rhsType };
      }
      const v = this.#rvalCoerced(e.rhs, rhsType);
      if (l.varJs) return { js: this.#setVar(l.varJs, v, rhsType), type: rhsType };
      if (is64(rhsType) && P64.isPair(v)) {
        const p = P64.pairOf(v);
        if (!leftFirst) return { js: this.#stored(p.seq, l.addr, p, rhsType), type: rhsType };
        const at = this.newTmp(); this.#declareTmp(at);
        return { js: this.#stored([`${at}=${l.addr}`, ...p.seq], at, p, rhsType), type: rhsType };
      }
      const t = this.newTmp();
      this.#declareTmp(t);
      if (leftFirst) {
        const at = this.newTmp(); this.#declareTmp(at);
        return { js: `(${at}=${l.addr},${t}=${v},${storeExpr(at, rhsType, t)},${t})`, type: rhsType };
      }
      return { js: `(${t}=${v},${storeExpr(l.addr, rhsType, t)},${t})`, type: rhsType };
    }

    /*
     * Compound assignment. The right-hand side is evaluated BEFORE the lvalue is read, which is what
     * gcc does and what real code depends on: MAME's Z80 core writes
     *
     *     R.PC.W.l += (offset)M_RDMEM_OPCODE();
     *
     * where the callee increments PC. Reading the lvalue first makes every relative jump one byte
     * short — DJNZ landed at 0x2310 instead of 0x2311, which is how Pac-Man never got past its
     * init. C leaves the order unspecified, so both are conforming; only one of them runs the code
     * this project exists to run.
     */
    const op = e.op.slice(0, -1);
    const rv = this.#rval(e.rhs);
    const { first: held, js: rt } = this.#hold(rv.js, rv.type);
    const rhsVal = { js: rt, type: rv.type };

    /*
     * `z += w` on a complex object. The result is a fresh complex value, so the assignment is the
     * COPY back into the object -- not a store, which is what the scalar path below would emit.
     */
    if (T.isComplex(rhsType)) {
      const at = this.newTmp(); this.#declareTmp(at);
      const combined = this.#cxBinary({ js: at, type: l.type }, rhsVal, op);
      const back = this.#cxConvert(combined, rhsType);
      return {
        js: P64.inTurn(...(leftFirst ? [`${at}=${l.addr}`, held] : [held, `${at}=${l.addr}`]), `M.copy(${at},${back.js},${rhsType.size})`, at),
        type: rhsType,
      };
    }

    if (l.varJs) {
      const combined = this.#binaryWithValue({ js: l.varJs, type: l.type }, rhsVal, op);
      const v = coerce(this.ty, combined.js, combined.type, rhsType), names = P64.halves(l.varJs);
      if (names) return { js: P64.spell(P64.after(held, P64.into(names, P64.pairOf(v))), rhsType.signed), type: rhsType };
      return { js: P64.inTurn(held, `${l.varJs}=${v}`), type: rhsType };
    }
    const at = this.newTmp(); this.#declareTmp(at);
    const t = this.newTmp(); this.#declareTmp(t);
    const combined = this.#binaryWithValue({ js: loadExpr(at, l.type), type: l.type }, rhsVal, op);
    const v = coerce(this.ty, combined.js, combined.type, rhsType);
    if (is64(rhsType) && P64.isPair(v)) {
      const p = P64.pairOf(v), first = `${at}=${l.addr}`;
      return { js: this.#stored([...(leftFirst ? [first, held] : [held, first]).filter(Boolean), ...p.seq], at, p, rhsType), type: rhsType };
    }
    // The address is computed once, so the lvalue is designated once; before the right-hand side
    // unless the program's compiler took it after (assignOrder above).
    return {
      js: P64.inTurn(...(leftFirst ? [`${at}=${l.addr}`, held] : [held, `${at}=${l.addr}`]), `${t}=${v}`, storeExpr(at, rhsType, t), t),
      type: rhsType,
    };
  }

  /**
   * A value to be read more than once: `first` evaluates it ('' when that takes nothing), `js` then reads it.
   * `keep`: the variables it is made of may be assigned before that, so it is copied.
   */
  #hold(js, type, keep) {
    if (is64(this.ty.decay(type)) && P64.isPair(js)) {
      const p = keep ? P64.snapshot(P64.pairOf(js)) : P64.pairOf(js);
      return { first: p.seq.join(','), js: P64.spell(P64.made(p), type.signed) };
    }
    const t = this.newTmp(); this.#declareTmp(t);
    return { first: `${t}=${js}`, js: t };
  }

  /** A 64-bit store at `at` after `seq`, as an expression whose value is what was stored. */
  #stored(seq, at, p, type, value = p) {
    return P64.spell({ ...value, seq: [...seq, storeExpr(at, type, P64.spell(P64.made(p), type.signed))] }, type.signed);
  }

  /** Like #binary but with the left side already evaluated. */
  #binaryWith(a, rhsNode, op) {
    return this.#binaryWithValue(a, this.#rval(rhsNode), op);
  }

  /** Like #binaryWith but with BOTH sides already evaluated, so the caller controls the order. */
  #binaryWithValue(a, b, op) {
    const at = this.ty.decay(a.type), bt = this.ty.decay(b.type);
    if (T.isComplex(at) || T.isComplex(bt)) {
      if (op === '==' || op === '!=') return this.#cxCompare(a, b, op);
      return this.#cxBinary(a, b, op);
    }
    // ++, -- and += come through here, and their result would have to go back INTO the _seg pointer:
    // a far pointer at seg:n*sizeof is a paragraph again only when n*sizeof is a multiple of 16.
    if (isSeg(at) && (op === '+' || op === '-')) unsup('arithmetic on a _seg pointer');
    if (at.k === 'ptr' && T.isInteger(bt) && (op === '+' || op === '-')) {
      const s = stride(at.to);
      return { js: ptrAdd(a.js, `${op === '-' ? '-' : ''}Math.imul(${indexJs(this.ty, b)},${s})`, at), type: at };
    }
    if (op === '<<' || op === '>>') {
      const t = this.ty.promote(at);
      const A = coerce(this.ty, a.js, at, t);
      if (is64(t)) {
        return { js: shift64(op, A, coerce(this.ty, b.js, bt, this.ty.INT), t), type: t };
      }
      const sh = `((${coerce(this.ty, b.js, bt, this.ty.INT)})&31)`;
      return { js: fitInt(this.ty, op === '<<' ? `((${A})<<${sh})` : (T.isUnsigned(t) ? `((${A})>>>${sh})` : `((${A})>>${sh})`), t), type: t };
    }
    const c = this.ty.usualArith(at, bt);
    const A = coerce(this.ty, a.js, at, c), B = coerce(this.ty, b.js, bt, c);
    if (T.isFloat(c)) {
      const raw = `((${A})${op}(${B}))`;
      if (c.name !== 'float' && this.ty.x87pc && '+-*/'.includes(op)) return { js: `M.pc${X87_OP[op]}(${A},${B})`, type: c };
      return { js: c.name === 'float' ? `Math.fround(${raw})` : raw, type: c };
    }
    if (is64(c)) return { js: bin64(op, A, B, c), type: c };
    const u = T.isUnsigned(c);
    const table = {
      '+': `((${A})+(${B})|0)`, '-': `((${A})-(${B})|0)`, '*': `Math.imul(${A},${B})`,
      '/': u ? `((((${A})>>>0)/((${B})>>>0))|0)` : `(((${A})/(${B}))|0)`,
      '%': u ? `((((${A})>>>0)%((${B})>>>0))|0)` : `(((${A})%(${B}))|0)`,
      '&': `((${A})&(${B}))`, '|': `((${A})|(${B}))`, '^': `((${A})^(${B}))`,
    };
    if (!(op in table)) throw new EmitError(`compound operator '${op}='`);
    // Not fitted here: every caller converts the result to the lvalue's type, which truncates it.
    return { js: table[op], type: c };
  }

  /** GNU's `a ?: b`: a, evaluated once, where it is not zero, and otherwise b, in the type both take. */
  #elvis(e) {
    const a = this.#rval(e.cond), from = this.ty.decay(a.type);
    if (T.isComplex(from)) unsup('a complex `a ?: b`');
    const { first, js: held } = this.#hold(a.js, from);
    const b = this.#rval(e.els), type = unifyCond(this.ty, a.type, b.type);
    const c = P64.isPair(held) ? P64.truth(P64.pairOf(held)) : `((${held})!==0${is64(from) ? 'n' : ''})`;
    const A = coerce(this.ty, held, from, type), B = coerceTo(this.ty, b, type);
    if (is64(type) && P64.pairsOn()) return { js: P64.spell(P64.after(first, P64.choose(c, P64.pairOf(A), P64.pairOf(B))), type.signed), type };
    return { js: P64.inTurn(first, `(${c}?${A}:${B})`), type };
  }

  /**
   * A bit-field's address, for an expression that uses it more than once (the store, and the value read
   * back): `first` computes it, unless it is a constant or a place in the frame. `next()->b = 7` calls once.
   */
  #heldField(l) {
    if (/^[\d\s+|()]*(_fp)?[\d\s+|()]*$/.test(l.addr)) return { first: '', l };
    const t = this.newTmp(); this.#declareTmp(t);
    return { first: `${t}=${l.addr}`, l: { ...l, addr: t } };
  }

  #incdec(e) {
    let l = this.#lval(e.expr);
    if (T.isComplex(l.type)) unsup(`'${e.op}' on a complex value`);
    if (l.bitfield) {
      // Read, adjust in the promoted type, store truncated, and yield the value that was STORED —
      // the same rule as a bitfield assignment, so `++m` on a `signed int m:11` wraps.
      const f = l.bitfield, held = this.#heldField(l);
      l = held.l;
      const at = this.newTmp(); this.#declareTmp(at);
      const cur = this.#loadBitfield({ addr: l.addr, bitfield: f });
      const old = this.newTmp(); this.#declareTmp(old);
      const one = { n: 'num', value: 1n, type: this.ty.INT };
      const nv = coerce(this.ty, this.#binaryWith({ js: old, type: bitfieldPromoted(this.ty, f) }, one,
        e.op === '++' ? '+' : '-').js, bitfieldPromoted(this.ty, f), f.type);
      const v = this.#hold(nv, f.type), { unitOff, poke } = bitfieldPoke(f, at, v.js);
      const readBack = this.#loadBitfield({ addr: l.addr, bitfield: f });
      return {
        js: P64.inTurn(held.first, `${at}=(${l.addr}+${unitOff}|0)`, `${old}=${cur}`, v.first, poke, e.n === 'preinc' ? readBack : old),
        type: bitfieldPromoted(this.ty, f),
      };
    }
    const one = { n: 'num', value: 1n, type: this.ty.INT };
    const op = e.op === '++' ? '+' : '-';
    const cur = l.varJs ? { js: l.varJs, type: l.type } : null;

    if (l.varJs) {
      const nv = coerce(this.ty, this.#binaryWith(cur, one, op).js, l.type, l.type);
      if (e.n === 'preinc') return { js: this.#setVar(l.varJs, nv, l.type), type: l.type };
      const names = P64.halves(l.varJs);
      if (names) {
        const was = P64.snapshot(P64.pairOf(l.varJs)), now = P64.into(names, P64.pairOf(nv));
        return { js: P64.spell({ ...was, seq: [...was.seq, ...now.seq] }, l.type.signed), type: l.type };
      }
      const t = this.newTmp(); this.#declareTmp(t);
      return { js: `(${t}=${l.varJs},${l.varJs}=${nv},${t})`, type: l.type };
    }
    const at = this.newTmp(); this.#declareTmp(at);
    if (is64(l.type) && P64.pairsOn()) {
      const was = P64.pairOf(loadExpr(at, l.type)), held = P64.spell({ ...was, seq: [] }, l.type.signed);
      const now = P64.pairOf(coerce(this.ty, this.#binaryWith({ js: held, type: l.type }, one, op).js, l.type, l.type));
      return { js: this.#stored([`${at}=${l.addr}`, ...was.seq, ...now.seq], at, now, l.type, e.n === 'preinc' ? now : was), type: l.type };
    }
    const old = this.newTmp(); this.#declareTmp(old);
    const loaded = loadExpr(at, l.type);
    const nv = coerce(this.ty, this.#binaryWith({ js: old, type: l.type }, one, op).js, l.type, l.type);
    if (e.n === 'preinc') {
      const nt = this.newTmp(); this.#declareTmp(nt);
      return { js: `(${at}=${l.addr},${old}=${loaded},${nt}=${nv},${storeExpr(at, l.type, nt)},${nt})`, type: l.type };
    }
    return { js: `(${at}=${l.addr},${old}=${loaded},${storeExpr(at, l.type, nv)},${old})`, type: l.type };
  }

  /*
   * A GNU statement expression, `({ ... })`. Its value is the last statement, and the last statement
   * is a STATEMENT -- so the thing JavaScript has no syntax for is exactly the thing this needs.
   *
   * It becomes an arrow function called on the spot. The obvious alternative, hoisting the body
   * ahead of the enclosing statement and leaving a temporary behind, is wrong wherever the
   * expression is not evaluated unconditionally: gcc's 950906-1.c puts one in a `while` condition,
   * where hoisting would run the body once instead of once per iteration, and `a ? ({...}) : b`
   * would run it even when the branch is not taken. An arrow evaluates where it is written.
   *
   * The body's locals are ordinary emitted `var`s, scoped to the arrow, and its frame slots are
   * this function's -- which is what 20020320-1.c checks by returning a struct from one statement
   * expression and reading it after a second one has run: slot offsets only grow, so the storage a
   * statement expression used is still there afterwards.
   *
   * A jump that LEAVES the body cannot be an arrow's: `return` would return from the arrow, and
   * `break`/`continue`/`goto` have no target across a function boundary. Each is refused by name.
   */
  #stmtExpr(e) {
    escapingJump(e.body);
    const outer = this.out;
    this.out = [];
    let value = null;
    try {
      this.#scoped(() => {
        const items = e.body.items;
        for (let i = 0; i < items.length; i++) {
          const tail = i === items.length - 1;
          if (tail && items[i].n === 'exprstmt') {
            value = this.#rval(items[i].expr);
            this.out.push(`return ${value.js};`);
          } else this.#item(items[i], this.escaped);
        }
      });
    } finally {
      var lines = this.out;
      this.out = outer;
    }
    // Joined onto ONE line, not for compactness: an emitted line that contains a newline is how
    // #captureInit tells a statement from an expression, and this is an expression whichever way it
    // is spelled. Every line the emitter produces already ends in `;` or a brace, and none of them
    // carry a `//` comment, so a space is a safe join.
    return { js: `(()=>{${lines.join(' ')}})()`, type: value ? value.type : T.VOID };
  }

  #declareTmp(name) {
    if (!this._tmps) this._tmps = new Set();
    // Initialised to 0, and reassigned before any use; a BigInt temp is written before it is read.
    if (!this._tmps.has(name)) { this._tmps.add(name); this.out.unshift(`var ${name}=0;`); }
  }

  #call(e) {
    const hint = this.#expected(e);
    if (hint) return this.#rval(hint);
    /*
     * Borland's geninterrupt(n): `int n` with the registers the program loaded through _AX and
     * friends, answered by whatever the environment installed for that vector (interruptJs).
     */
    if (e.fn.n === 'ident' && e.fn.name === 'geninterrupt' && this.usesRegs && !this.locals.has('geninterrupt')) {
      const n = e.args?.length === 1 ? evalConstNumber(this.ty, e.args[0]) : null;
      if (n === null) unsup('geninterrupt with a vector that is not a constant');
      return { js: `(${interruptJs(Number(n) & 255)},0)`, type: T.VOID };
    }
    // A direct call by name; anything else goes through the function table.
    //
    // A global VARIABLE of function-pointer type is not a direct call: Quake's byte-order helpers are
    // `int (*LittleLong)(int)` assigned at start-up, and treating the name as a function made it an
    // undeclared-function error. In C a name is either a function or an object, so a hit in `globals`
    // settles it in favour of the indirect path.
    // The same holds for the ENCLOSING function's object, seen from a piece moved out of it (a switch
    // arm, a nested function): ImGui's InputTextEx calls its `callback` parameter inside an arm.
    const upHasObject = !!this.parent && (this.ctx.parentScope ?? this.parent.locals).has(e.fn.name);
    const calleeIsObject = !this.locals.has(e.fn.name) && (this.ctx.globals.has(e.fn.name) || upHasObject);
    if (e.fn.n === 'ident' && !this.locals.has(e.fn.name) && !calleeIsObject) {
      const name = e.fn.name;
      /*
       * A NESTED function of this one, or -- when this IS a nested function -- one of its siblings,
       * itself included. The frame it needs is `_fp` when the caller owns it and `_up` when the
       * caller is another nested function of the same parent.
       */
      const nest = this.nested.get(name) ?? this.parent?.nested.get(name);
      if (nest) {
        const frame = this.nested.has(name) ? '_fp' : '_up';
        const args = this.#callArgs(e, nest.decl.type);
        return { js: `${jsIdent(nest.jsName)}(${[frame, ...args].join(',')})`, type: nest.decl.type.ret };
      }
      const f = this.ctx.funcs.get(name);
      // The pruning pass's walk missed this reference: falling through to a builtin would be silent.
      if (this.ctx.pruned?.has(name)) throw new Error(`internal: '${name}' was pruned as unreferenced but is referenced`);
      /*
       * A function the PROGRAM DEFINES wins over a runtime builtin of the same name. Checking the
       * builtin table first meant a program's own `osd_key_pressed` — or its own memcpy, or printf —
       * was silently replaced by PRISM's: that is how MAME's headless backend lost its "stop after N
       * frames" and ran for twelve hours. A mere PROTOTYPE does not win, so `int printf();` still
       * reaches the runtime.
       */
      const rt = (f && f.defined) ? null : this.ctx.builtins.get(name);
      if (rt?.setjmp) {
        // The registration was emitted by the planner; here the call is just its return value.
        if (!this.hasSetjmp) unsup('setjmp outside a statement the planner could lift');
        return { js: '_sjv', type: this.ty.INT };
      }
      if (rt?.vaStart) {
        if (!this.variadic) throw new EmitError('va_start outside a variadic function');
        return { js: '_va', type: this.ty.ptr(this.ty.CHAR) };
      }
      /*
       * `__builtin_classify_type(x)` is a constant naming the CLASS of x's type, and gcc does not
       * evaluate x -- so neither does this. The codes are gcc's own, confirmed against the reference
       * build rather than read off its header: every integer type is 1 (char, _Bool and an enum
       * included, where the header still lists separate classes), every floating type is 8, and an
       * array or a function is 5 because it has already decayed to a pointer.
       */
      /*
       * The complex builtins. `__builtin_conj(z)` is `~z`, and creal/cimag are the two halves --
       * the same three operations the operators already have, reached by name.
       */
      if (rt?.cx) {
        if (e.args.length !== 1) throw new EmitError(`${name} takes one argument`);
        const v = this.#rval(e.args[0]);
        if (!T.isComplex(this.ty.decay(v.type))) unsup(`${name} of a ${T.typeName(v.type)}`);
        const of = v.type.complexOf;
        if (rt.cx === 'conj') {
          const p = this.#cxParts(v, of);
          return { js: `(${p.pin},${this.#cxMake(v.type, p.re, this.#cxNegate(p.im, of)).js})`, type: v.type };
        }
        const t = this.newTmp(); this.#declareTmp(t);
        return {
          js: this.#cxAfter(`${t}=${v.js}`, loadExpr(rt.cx === 'imag' ? `(${t}+${of.size}|0)` : t, of), of),
          type: of,
        };
      }
      if (rt?.classify) {
        if (e.args.length !== 1) throw new EmitError(`${name} takes one argument`);
        const t = this.ty.decay(e.args[0].type ?? this.ty.INT);
        const code = t.k === 'ptr' ? 5
          : t.k === 'struct' ? 12
          : t.k === 'union' ? 13
          : t.k === 'void' ? 0
          : (t.k === 'scalar' && /float|double/.test(t.name ?? '')) ? 8
          : 1;
        return { js: String(code), type: this.ty.INT };
      }
      /*
       * The overflow builtins are TYPE-GENERIC, which is why they cannot be an ordinary table entry:
       * `__builtin_add_overflow(a, b, &r)` computes in infinite precision and reports whether the
       * result fits in whatever `r` is. So the width and signedness come from the third argument's
       * POINTEE, which only the emitter knows, and the arithmetic happens in BigInt because that is
       * the only thing here with the range to notice an overflow of a 64-bit type.
       */
      if (rt?.overflow) {
        if (e.args.length !== 3) throw new EmitError(`${name} takes three arguments`);
        const a = this.#rval(e.args[0]), b = this.#rval(e.args[1]), dst = this.#rval(e.args[2]);
        const to = dst.type?.k === 'ptr' ? dst.type.to : null;   /* a pointer's target is `to`; `of` is an array's */
        if (!to || to.k !== 'scalar') unsup(`${name} into a ${T.typeName(dst.type ?? this.ty.INT)}`);
        const isUnsigned = (t) => !!t && /^unsigned|^_Bool/.test(t.name ?? '');
        /*
         * Each operand carries ITS OWN type into the infinite-precision arithmetic -- there is no
         * common type here, which is the whole point of these builtins. A 32-bit value comes out of
         * the emitter as a signed i32, so an unsigned one has to be put back: 0xffffffffu read as -1
         * turns `0xffffffffu + 1u` into 0 and reports NO overflow, which is how gcc's pr85095.c
         * caught this.
         */
        const operand = (v) => (v.type?.k === 'scalar' && v.type.size <= 4 && isUnsigned(v.type)
          ? `((${v.js})>>>0)` : v.js);
        return {
          js: `M.rt.__prism_overflow(${JSON.stringify(rt.overflow)},${operand(a)},${operand(b)},` +
              `${dst.js},${to.size},${isUnsigned(to) ? 0 : 1})`,
          type: this.ty.INT,
        };
      }
      if (rt?.proto) {
        /*
         * A builtin whose types are the PROTOTYPE's: an environment for a 16-bit model cannot write
         * its signatures in the shared i386 types, where an int is four bytes, so it declares the
         * functions in its own header and lets the model the program was compiled for type them.
         */
        // Called undeclared, as C89 allows (Catacomb 3-D's bioskey(0), bios.h not included): the arguments go as they
        // are and the result is an int. Only integers: a pointer's width is the prototype's to say.
        const undeclared = !f?.type?.params;
        if (undeclared && !e.args.every((a) => a.type && T.isInteger(this.ty.decay(a.type)))) unsup(`calling ${name} with no prototype in scope`);
        const proto = undeclared ? { params: [], ret: this.ty.INT } : f.type;
        // A far pointer crosses into the environment as the ADDRESS it names, and a far pointer the
        // environment returns (farmalloc's block) comes back as segment:offset.
        const args = e.args.map((a, i) => {
          const t = proto.params[i]?.type, v = this.#rvalForCall(a, t);
          // ...and an integer at its parameter's width, as a callee's own parameter would read it.
          return isSegOff(t) ? `M.lin(${v})` : t && T.isInteger(t) ? fitToWidth(t, v) : v;
        });
        const call = `M.rt.${rt.impl ?? name}(${args.join(',')})`;
        // The runtime returns a plain number, fitted here to the prototype's width: the 16-bit
        // conversions are not yet truncated anywhere else, and an int that reads 0xBEEF must be -16657.
        return { js: isSegOff(proto.ret) ? `M.far(${call})` : fitToWidth(proto.ret, call), type: proto.ret };
      }
      if (rt) {
        // The table types in i386; the program's prototype types in its model. Under a 16-bit model an
        // integer argument is fitted to the PROTOTYPE's parameter, as a callee reading it would: the
        // conversion is not truncated where it happens, and abs(5u - 18u) handed the runtime 65523
        // where Borland's abs sees -13 (Wolf3D's T_Chase put a guard 3 tiles off instead of 13).
        const fit = (i, js) => { const t = f?.type?.params?.[i]?.type; return t && T.isInteger(t) && t.size < 4 ? fitToWidth(t, js) : js; };
        const args = e.args.map((a, i) => fit(i, this.#rvalForCall(a, rt.params?.[i])));
        // A variadic runtime function takes its extras as one JS array, which is enough for
        // printf-family calls and is all tier-0 promises.
        const impl = rt.impl ?? name;
        if (rt.variadic) {
          const fixed = args.slice(0, rt.params.length);
          /*
           * Under a 16-bit model the tail is packed as Borland's caller pushes it and read back at the
           * widths the format asks for -- a JS array cannot say that a %d given a long reads its low
           * word. i386 keeps the array: there every width it reads is the same four bytes.
           */
          if (this.ty.INT.size === 2) {
            const packed = this.#packVarargs(e, { params: rt.params.map((t) => ({ type: t })) });
            return { js: `M.rt.${impl}(${[...fixed, `M.va(${packed})`].join(',')})`, type: rt.ret };
          }
          const rest = args.slice(rt.params.length);
          return { js: `M.rt.${impl}(${[...fixed, `[${rest.join(',')}]`].join(',')})`, type: rt.ret };
        }
        /*
         * The PROGRAM's prototype governs the result type when both say pointer.
         *
         * A builtin table cannot name `struct tm *` -- the struct belongs to whichever program
         * declared it -- so localtime is listed as returning a generic pointer, and that was
         * overruling `struct tm *localtime(const time_t *)` from PRISM's own time.h. The member
         * access then failed with "'char' has no member 'tm_mon'".
         *
         * Restricted to pointer-for-pointer on purpose. The float family declares sqrtf as taking
         * and returning FLOAT precisely so a store rounds, and that must keep winning over a
         * program that prototypes it in double.
         */
        const declared = f?.type?.ret;
        const ret = (declared && declared.k === 'ptr' && rt.ret?.k === 'ptr') ? declared : rt.ret;
        // fsqrt is rounded by the precision control as fadd is (SDM 8.1.5.2); fsin and the rest are not.
        if (this.ty.x87pc && impl === 'sqrt') return { js: `M.pcSqrt(${args.join(',')})`, type: ret };
        if (Object.hasOwn(MATH_DIRECT, impl)) {
          const m = MATH_DIRECT[impl];
          return { js: NO_ERRNO.has(m) ? `Math.${m}(${args.join(',')})` : `$m_${impl}(${args.join(',')})`, type: ret };
        }
        if (Object.hasOwn(MATH_DIRECT_F, impl)) {
          const m = MATH_DIRECT_F[impl];
          return { js: NO_ERRNO.has(m) ? `Math.fround(Math.${m}(${args.join(',')}))` : `$m_${impl}(${args.join(',')})`, type: ret };
        }
        if ((impl === 'fmod' || impl === 'fmodf') && args.length === 2) return { js: `$m_${impl}(${args.join(',')})`, type: ret };
        return { js: `M.rt.${impl}(${args.join(',')})`, type: ret };
      }
      if (f) {
        const ft = f.type;
        const args = this.#callArgs(e, ft);
        /*
         * A call to a name that is DECLARED and never DEFINED, and is not a runtime builtin either.
         * It compiles -- the call goes through F, which is exactly what a real linker's undefined
         * symbol would not do -- and then fails at run time as `F.name is not a function`.
         *
         * OpenDUNE is why this is recorded. `get_bios_keyboard_status` has its body in a Watcom
         * `#pragma aux`, which PRISM ignores, so the build reported "nothing unemitted" and the gap
         * appeared only when Video_Tick called it. A linker names its undefined symbols; so should
         * this. It is also the on-ramp to compiling the assembly: cross this list with the .asm
         * objects a makefile lists and you have exactly what the assembler was providing.
         */
        if (!f.defined) {
          const where = this.ctx.undefinedCalls;
          if (where) (where.get(f.name) ?? where.set(f.name, new Set()).get(f.name)).add(this.ctx.unit ?? '?');
        }
        /*
         * directCalls: an experiment, off by default, measuring one thing only.
         *
         * Every cross-function call normally goes through `F["name"]` on an object with as many
         * properties as the program has functions, which V8 keeps in dictionary mode -- and
         * `Builtin: LoadIC` is the largest accounted entry in the profile of the Z80 core. This
         * emits a direct call to the emitted function's own identifier instead, which is only
         * possible when the callee is DEFINED here: a declaration with no body resolves through F to
         * a runtime binding or a throwing stub.
         *
         * The cost of turning it on is not speed, it is observability: every harness in tools/
         * instruments a program by rebinding prog.F, and a direct call cannot see that.
         */
        if (this.ctx.directCalls && f.defined) {
          return { js: `${jsIdent(f.name)}(${args.join(',')})`, type: ft?.ret ?? this.ty.INT };
        }
        // The LINKAGE name, not the source name: a file-scope `static` is mangled per translation
        // unit, and using the source name here called a function that was never bound.
        return { js: `F[${JSON.stringify(f.name)}](${args.join(',')})`, type: ft?.ret ?? this.ty.INT };
      }
      /*
       * C89's implicit declaration: a call to a name nothing declares declares `int name()`, and its
       * arguments go with the default promotions. Borland accepts it with a warning, and Wolf3D's
       * VW_UpdateScreen calls VH_UpdateScreen (ID_VH_A.ASM) so. Listed with the undefined calls, as
       * a declared-but-undefined function is; under C99 and later it stays an error.
       */
      if (this.ctx.c89) {
        const where = this.ctx.undefinedCalls;
        if (where) (where.get(name) ?? where.set(name, new Set()).get(name)).add(this.ctx.unit ?? '?');
        // The types that leaves on the stack, for a binding that lays them out (tasm-link). Two calls that
        // disagree leave none: null.
        const passed = [], args = this.#callArgs(e, null, passed), seen = this.ctx.implicitTypes;
        if (seen) {
          const was = seen.get(name), same = !was || (was.params.length === passed.length && was.params.every((p, i) => p.type.size === passed[i].type.size && p.type.k === passed[i].type.k));
          if (was !== null) seen.set(name, same && !passed.some((p) => T.isRecord(p.type)) ? { ret: this.ty.INT, params: passed } : null);
        }
        return { js: `F[${JSON.stringify(name)}](${args.join(',')})`, type: this.ty.INT };
      }
      throw new EmitError(`call to undeclared function '${name}'`);
    }
    const p = this.#rval(e.fn);
    let ft = this.ty.decay(p.type);
    if (ft.k === 'ptr' && ft.to.k === 'func') ft = ft.to;
    const args = this.#callArgs(e, ft);
    // Through a VARIADIC pointer type the last argument is the packed tail, which the runtime unpacks
    // when the function actually called is not variadic (M.icall). Any other call is direct (M.fp).
    if (ft?.variadic) return { js: `M.icall(${p.js},[${args.join(',')}],1)`, type: ft?.ret ?? this.ty.INT };
    /*
     * Through a pointer CAST at the call, the function called may take other types than the cast says,
     * and i386 code relies on what cdecl then does: Doom 3's CPU_EASYARGS calls every script event's
     * handler as `void (idClass::*)(int, ...)` with the floats' bits in the ints. M.fpa compares the two
     * parameter shapes and, when they differ, reads the arguments back as the callee's own stack would.
     */
    if (e.fn.n === 'cast' && ft?.params?.length) {
      const shape = argShape(ft.params);
      if (shape > 0) return { js: `M.fpa(${p.js},${shape})(${args.join(',')})`, type: ft?.ret ?? this.ty.INT };
    }
    return { js: `M.fp(${p.js})(${args.join(',')})`, type: ft?.ret ?? this.ty.INT };
  }

  /**
   * The argument list for one call, including the hidden sret buffer when the callee returns a
   * struct. Both the buffer and every by-value struct argument are allocated in the CALLER's frame:
   * the callee's frame is gone by the time the result is read, and C promises the callee its own
   * copy of each argument.
   */
  #callArgs(e, ft, passed = null) {
    const args = [];
    // A variadic callee receives ONLY its fixed parameters positionally; the tail travels in the
    // packed buffer. Passing both made the buffer land in the wrong JS parameter.
    const positional = ft?.variadic ? Math.min(ft.params.length, e.args.length) : e.args.length;
    for (let i = 0; i < positional; i++) {
      const want = ft?.params?.[i]?.type;
      const node = e.args[i];
      const asRecord = want && T.isRecord(want) ? want
        : (!want && node.type && T.isRecord(node.type) ? node.type : null);
      args.push(asRecord ? this.#structArg(node, asRecord) : this.#rvalForCall(node, want, passed));
    }
    /*
     * RIGHT TO LEFT when the target's compiler did so and it can be seen: C leaves the order
     * unspecified, and a demo replays only if the random numbers land where the original build put
     * them. Heretic's `P_SpawnMobj(x + ((P_Random()-P_Random())<<11), y + (...), ...)` gives the
     * FIRST pair to y in HERETIC.EXE (Watcom 10: y's calls, then x's, then the call). Only when two
     * or more arguments have side effects -- otherwise the order cannot be observed and the plain
     * form is kept. A variadic tail is the last element here and is packed last-first itself. The later arguments go to temporaries, evaluated inside the first argument's
     * slot, since JavaScript itself evaluates left to right.
     */
    if (this.ctx.argOrder === 'rtl' && args.length > 1
      && e.args.filter((n) => sideEffects(n)).length > 1) {
      const tmps = args.map(() => { const t = this.newTmp(); this.#declareTmp(t); return t; });
      const order = [];
      for (let i = args.length - 1; i >= 1; i--) order.push(`${tmps[i]}=${args[i]}`);
      args[0] = `(${order.join(',')},${args[0]})`;
      for (let i = 1; i < args.length; i++) args[i] = tmps[i];
    }
    // The variadic tail is to the right of every named argument, so it goes before them.
    let packed = null;
    if (ft?.variadic && this.ctx.argOrder === 'rtl' && args.length
      && e.args.slice(0, ft.params.length).some(sideEffects) && e.args.slice(ft.params.length).some(sideEffects)) {
      packed = this.newTmp(); this.#declareTmp(packed);
      args[0] = `(${packed}=${this.#packVarargs(e, ft)},${args[0]})`;
    }
    if (ft && T.isRecord(ft.ret)) {
      const off = this.slot(ft.ret.size, ft.ret.align);
      args.unshift(`(_fp+${off}|0)`);
    }
    if (ft?.variadic) args.push(packed ?? this.#packVarargs(e, ft));
    return args;
  }

  /**
   * Pack the variadic tail of a call into a caller-owned buffer and return its address. Each value
   * takes a whole number of int-sized slots after the DEFAULT ARGUMENT PROMOTIONS — a float is passed
   * as a double, anything narrower than int as an int — because that is what the callee's `va_arg`
   * will assume when it is handed a type to read. The slot is the model's int: four bytes on i386,
   * one 8086 stack word under a 16-bit model, where a long takes two and a near pointer one.
   */
  /**
   * Where each named parameter of a variadic function sits relative to its variadic block, in cdecl's
   * layout: in order, each in a whole number of int-sized slots (a struct by its size), the last
   * one ending where the variadic arguments begin. `below` is the distance down from that point.
   */
  #namedArgLayout(ft) {
    const unit = this.ty.INT.size;
    const sizes = ft.params.map((p) => Math.ceil((p.type.size ?? unit) / unit) * unit);
    const total = sizes.reduce((a, b) => a + b, 0);
    let off = 0;
    return ft.params.map((p, i) => { const below = total - off; off += sizes[i]; return { p, below, total }; });
  }

  #packVarargs(e, ft) {
    const fixed = ft.params.length;
    const tail = e.args.slice(fixed);
    const items = [];
    let total = 0;
    for (const node of tail) {
      // The TYPE comes from the parser's annotation, not from emitting the expression: calling
      // #rval here and again below would evaluate each argument twice, so `f(2, i++, i++)` would
      // increment four times.
      let t = this.ty.decay(node.type ?? this.ty.INT), value = null;
      // Whether an array, or an object whose address is taken, is far is known to the expression and not to
      // its type: that one is emitted here, once, and its result kept.
      if (this.segoffModel && t.k === 'ptr' && (node.type.k === 'array' || (node.n === 'unary' && node.op === '&'))) {
        value = this.#rval(node);
        t = this.ty.decay(value.type);
      }
      if (T.isFloat(t) && t.name === 'float') t = this.ty.DOUBLE;          // default promotion
      else if (T.isInteger(t) && T.rank(t) < 3) t = this.ty.promote(t);
      const size = T.isRecord(t) ? t.size : (t.size ?? 4);
      const unit = this.ty.INT.size;
      items.push({ node, type: t, off: total, value });
      total += Math.ceil(size / unit) * unit;
    }
    // The named arguments' room in front (see #namedArgLayout), which the callee fills if it takes an
    // address -- so the block exists even when there is no variadic argument at all.
    const named = ft.params.length ? this.#namedArgLayout(ft)[0].total : 0;
    if (!total && !named) return '0';
    const base = this.slot(named + total, 8) + named;
    const parts = [];
    for (const it of items) {
      const addr = `(_fp+${base + it.off}|0)`;
      if (T.isRecord(it.type)) {
        const src = this.#lval(it.node);
        parts.push(copyDone(addr, src.addr, it.type.size));
      } else {
        parts.push(storeExpr(addr, it.type, it.value?.js ?? this.#rvalCoerced(it.node, it.type)));
      }
    }
    // Right to left too when the target's compiler did so (see #callArgs).
    if (this.ctx.argOrder === 'rtl') parts.reverse();
    const t = this.newTmp(); this.#declareTmp(t);
    return `(${parts.map((p) => `${p},`).join('')}${t}=(_fp+${base}|0),${t})`;
  }

  /** Copy a struct argument into a caller-owned temporary and pass its address. */
  #structArg(node, type) {
    if (type.size == null) unsup('passing an incomplete struct by value');
    const off = this.slot(type.size, type.align);
    // An argument for a complex parameter converts first: `foo(2)` where foo takes a `_Complex unsigned` has no
    // object to copy from until one is made.
    const src = T.isComplex(type)
      ? { addr: this.#cxConvert(this.#rval(node), type).js }
      : this.#lval(node);
    const t = this.newTmp(); this.#declareTmp(t);
    return `(${t}=(_fp+${off}|0),${copyDone(t, src.addr, type.size)},${t})`;
  }

  #rvalForCall(node, want, passed = null) {
    const v = this.#rval(node);
    const from = this.ty.decay(v.type);
    passed?.push({ type: T.isInteger(from) && T.rank(from) < 3 ? this.ty.INT : from });
    if (!want) {
      // No prototype for this parameter: the default argument promotions apply.
      if (T.isFloat(from) && from.name === 'float') return `+(${v.js})`;
      if (T.isInteger(from) && T.rank(from) < 3) return coerce(this.ty, v.js, from, this.ty.INT);
      return v.js;
    }
    if (T.isComplex(from)) return this.#cxConvert(v, this.ty.decay(want)).js;
    return coerce(this.ty, v.js, from, this.ty.decay(want));
  }

  // ------------------------------------------------------------- complex
  /*
   * A complex value is a two-member record -- `{ __real, __imag }` -- so it travels as its ADDRESS,
   * exactly like a struct, and copies, arguments, returns and initialisers need nothing new. What
   * follows is only the arithmetic, which a struct does not have.
   */

  /** A fresh complex object in this frame, given its two halves. */
  #cxMake(cx, reJs, imJs) {
    const of = cx.complexOf;
    const off = this.slot(cx.size, cx.align);
    const at = `(_fp+${off}|0)`;
    return {
      js: `(${storeExpr(at, of, reJs)},${storeExpr(`(${at}+${of.size}|0)`, of, imJs)},${at})`,
      type: cx,
    };
  }

  /** A value read after `first`: a 64-bit one's halves are read then too. */
  #cxAfter(first, js, type) {
    return P64.isPair(js) ? P64.spell(P64.after(first, P64.pairOf(js)), type.signed) : `(${first},${js})`;
  }

  /** A number of a half's type, spelled as a constant of that type. */
  #cxNum(v, of) { return of.name === 'float' ? `Math.fround(${v})` : String(v); }

  /**
   * The two halves of a value converted to `of`, as expressions that may be used more than once. `pin` has to run
   * first: it holds a complex operand's address, or a real one's value, so that its side effects run once.
   */
  #cxParts(v, of) {
    const t = this.newTmp();
    this.#declareTmp(t);
    if (T.isComplex(v.type)) {
      const src = v.type.complexOf;
      const re = coerce(this.ty, loadExpr(t, src), src, of);
      const im = coerce(this.ty, loadExpr(`(${t}+${src.size}|0)`, src), src, of);
      return { pin: `${t}=${v.js}`, re, im };
    }
    return { pin: `${t}=${coerce(this.ty, v.js, this.ty.decay(v.type), of)}`, re: t, im: this.#cxNum(0, of) };
  }

  /** The arithmetic type the two halves are computed in. */
  #cxCommon(a, b) {
    const ab = T.isComplex(a) ? a.complexOf : a;
    const bb = T.isComplex(b) ? b.complexOf : b;
    const of = this.ty.usualArith(this.ty.promote(ab), this.ty.promote(bb));
    if (is64(of)) unsup('a complex type as wide as long long');
    return of;
  }

  /*
   * The arithmetic is the scalar operators' on the halves (#binaryWithValue), so a float complex is rounded and an
   * integer one wraps as those do; src/ir/lower.js says the same.
   */
  #cxBinary(a, b, op) {
    const of = this.#cxCommon(this.ty.decay(a.type), this.ty.decay(b.type));
    const cx = T.complex(of);
    if (!'+-*/'.includes(op)) unsup(`'${op}' on a complex value`);
    if (op === '/') return this.#cxDivide(a, b, cx);
    const A = this.#cxParts(a, of), B = this.#cxParts(b, of);
    const on = (o, x, y) => this.#binaryWithValue({ js: x, type: of }, { js: y, type: of }, o).js;
    const re = op === '*' ? on('-', on('*', A.re, B.re), on('*', A.im, B.im)) : on(op, A.re, B.re);
    const im = op === '*' ? on('+', on('*', A.re, B.im), on('*', A.im, B.re)) : on(op, A.im, B.im);
    return { js: `(${A.pin},${B.pin},${this.#cxMake(cx, re, im).js})`, type: cx };
  }

  /*
   * Smith's method, as libgcc's __divdc3: dividing by the LARGER of the two denominator halves keeps the
   * intermediate products in range, where the naive formula overflows for ordinary values. A float's is computed in
   * double, as libgcc does; an integer's in its own type, ratio included, as gcc expands it: (7-3i)/(1+2i) is -1-3i.
   */
  #cxDivide(a, b, cx) {
    const of = cx.complexOf, dbl = T.isFloat(of) ? this.ty.DOUBLE : of;
    const A = this.#cxParts(a, dbl), B = this.#cxParts(b, dbl);
    const on = (o, x, y) => this.#binaryWithValue({ js: x, type: dbl }, { js: y, type: dbl }, o).js;
    const t = this.newTmp(); this.#declareTmp(t);
    const d = this.newTmp(); this.#declareTmp(d);
    const big = T.isUnsigned(of) ? `(((${B.re})>>>0)>=((${B.im})>>>0))` : `((Math.abs(${B.re}))>=(Math.abs(${B.im})))`;
    const to = (x) => coerce(this.ty, x, dbl, of);
    const re = `(${big}?(${t}=${on('/', B.im, B.re)},${d}=${on('+', B.re, on('*', B.im, t))},${to(on('/', on('+', A.re, on('*', A.im, t)), d))})`
      + `:(${t}=${on('/', B.re, B.im)},${d}=${on('+', on('*', B.re, t), B.im)},${to(on('/', on('+', on('*', A.re, t), A.im), d))}))`;
    // The second half reads the t and d the first left.
    const im = `(${big}?${to(on('/', on('-', A.im, on('*', A.re, t)), d))}:${to(on('/', on('-', on('*', A.im, t), A.re), d))})`;
    return { js: `(${A.pin},${B.pin},${this.#cxMake(cx, re, im).js})`, type: cx };
  }

  #cxNegate(js, of) {
    if (T.isFloat(of)) return `(-(${js}))`;
    const n = this.#binaryWithValue({ js: '0', type: this.ty.INT }, { js, type: of }, '-');
    return coerce(this.ty, n.js, n.type, of);
  }

  /** `==` and `!=`: both halves, and nothing else compares. */
  #cxCompare(a, b, op) {
    const of = this.#cxCommon(this.ty.decay(a.type), this.ty.decay(b.type));
    const A = this.#cxParts(a, of), B = this.#cxParts(b, of);
    const same = (x, y) => (T.isUnsigned(of) ? `(((${x})>>>0)===((${y})>>>0))` : `((${x})===(${y}))`);
    const eq = `(${same(`(${A.pin},${B.pin},${A.re})`, B.re)}&&${same(A.im, B.im)})`;
    return { js: `(${op === '==' ? eq : `!(${eq})`}?1:0)`, type: this.ty.INT };
  }

  /** True when EITHER half is non-zero. */
  #cxTruth(v) {
    const p = this.#cxParts(v, v.type.complexOf);
    return `(((((${p.pin},${p.re}))!==0)||((${p.im})!==0)))`;
  }

  /** A conversion INTO a complex type, and out of one. */
  #cxConvert(v, want) {
    if (T.isComplex(want)) {
      const of = want.complexOf;
      if (T.isComplex(v.type)) {
        if (v.type.complexOf.name === of.name) return v;
        const p = this.#cxParts(v, of);
        return { js: `(${p.pin},${this.#cxMake(want, p.re, p.im).js})`, type: want };
      }
      return this.#cxMake(want, coerce(this.ty, v.js, this.ty.decay(v.type), of), this.#cxNum(0, of));
    }
    // Out of a complex: the REAL part, which is what a cast to a real type takes.
    const of = v.type.complexOf;
    const t = this.newTmp(); this.#declareTmp(t);
    return { js: this.#cxAfter(`${t}=${v.js}`, coerce(this.ty, loadExpr(t, of), of, want), want), type: want };
  }

  #rvalCoerced(node, want) {
    const v = this.#rval(node);
    if (T.isComplex(want) || T.isComplex(v.type)) return this.#cxConvert(v, want).js;
    return coerce(this.ty, v.js, this.ty.decay(v.type), want);
  }

  // ------------------------------------------------------------- bitfields

  /*
   * A bitfield read.
   *
   * The fast path is a single 32-bit unit, which is what the layout produces for every ordinary
   * struct. It is NOT what `#pragma pack(1)` produces: packing removes the alignment that kept a
   * field inside one unit, so `int f:26` can start at bit 23 and run past the word boundary. That
   * used to be refused outright, which csmith hit in one program in six.
   *
   * The general path works in BYTES, because bytes are the only unit that always contains the field
   * -- at most five of them for a 32-bit-wide field -- and assembles them with multiplication rather
   * than shifts: JS shifts are 32-bit, and five bytes is 40.
   */
  #loadBitfield(l) {
    const f = l.bitfield;
    /*
     * A bitfield whose DECLARED TYPE is 64-bit goes through the runtime, whatever its width.
     *
     * Two reasons, and the first is not about width at all: `unsigned long long a:8` is eight bits
     * wide but its type is 64-bit, so the value has to arrive as a BigInt or the first arithmetic on
     * it throws "Cannot mix BigInt and other types" -- which is what six of gcc's torture programs
     * did. The second is that a field wider than 32 bits cannot be assembled in a Number at all
     * beyond 53 bits, and the byte path below multiplies rather than shifts precisely because JS
     * shifts are 32-bit.
     *
     * A bitfield is not a hot path, so a call is cheaper than emitting the BigInt arithmetic inline
     * and getting the sign extension wrong in two places instead of one.
     */
    if (is64(f.type)) {
      /*
       * WIDER THAN 32 BITS IS STILL REFUSED, and the reason is not the storage -- it is the
       * ARITHMETIC. C 6.7.2.1p9 makes a bitfield "an integer type consisting of the specified number
       * of bits", and gcc takes that literally: `unsigned long long b:40` shifted left by 32 is
       * computed in FORTY-bit precision, so 0x100 << 32 is 0, not 0x10000000000. Doing that needs a
       * width-parameterised integer type, which this type system does not have -- and pretending the
       * type is 64-bit produces a plausible wrong answer instead of a refusal (bitfld-5.c,
       * pr32244-1.c, pr34971.c). See docs/ROADMAP.md.
       */
      if (f.width > 32) unsup('a bitfield wider than 32 bits');
      const get = `M.rt.__prism_bf_get64((${l.addr}|0),${f.bitOffset},${f.width},${f.type.signed ? 1 : 0})`;
      // Narrow fields promote to int or unsigned int, so their value must arrive as a Number.
      return is64(bitfieldPromoted(this.ty, f)) ? get : `Number(${get})`;
    }
    const shift = f.bitOffset & 31;
    if (shift + f.width <= 32) {
      const unitOff = (f.bitOffset >> 5) * 4;
      const raw = `D.getUint32((${l.addr}+${unitOff}|0),1)`;
      if (f.type.signed) return `((${raw})<<${32 - shift - f.width}>>${32 - f.width})`;
      return `(((${raw})>>>${shift})&${(2 ** f.width - 1) >>> 0})`;
    }
    if (f.width > 32) unsup('a bitfield wider than 32 bits');
    const byteOff = f.bitOffset >> 3;
    const bit = f.bitOffset & 7;
    const nbytes = Math.ceil((bit + f.width) / 8);
    const at = this.newTmp(); this.#declareTmp(at);
    const parts = [];
    for (let i = 0; i < nbytes; i++) parts.push(`M.u8[${at}+${i}]*${2 ** (8 * i)}`);
    const raw = `(${parts.join('+')})`;
    // Math.floor, not >>>: the assembled value can exceed 32 bits.
    const field = `(Math.floor(${raw}/${2 ** bit})%${2 ** f.width})`;
    const body = f.type.signed
      // Sign-extend by hand; the value is a plain Number, so the <<>> trick is unavailable.
      ? `(${field}>=${2 ** (f.width - 1)}?${field}-${2 ** f.width}:${field})`
      : field;
    return `(${at}=(${l.addr}+${byteOff}|0),${body})`;
  }

  #assignBitfield(place, e) {
    const { first, l } = this.#heldField(place), f = l.bitfield;
    const at = this.newTmp(); this.#declareTmp(at);
    /*
     * `b.f += x` is a read, an operation in the PROMOTED type, and a store back -- and the promotion
     * is where a bitfield differs from anything else: `unsigned f:3` promotes to `int`, so
     * `f -= 1` on a zero field is -1 in int and then truncates to 7, not to some 3-bit borrow.
     * bitfieldPromoted already knows that rule, so the arithmetic simply happens there.
     *
     * The order is #assign's: a right side with effects runs before the field is read, and before a
     * plain assignment's address is taken, unless assignOrder or compoundOrder says otherwise.
     */
    const plain = e.op === '=', order = plain ? this.ctx.assignOrder : this.ctx.compoundOrder;
    let r = plain ? null : this.#rval(e.rhs), early = '';
    if (!plain && sideEffects(e.rhs)) {
      const h = this.#hold(r.js, r.type);
      early = h.first; r = { js: h.js, type: r.type };
    }
    const rhs = plain
      ? this.#rvalCoerced(e.rhs, f.type)
      : coerce(this.ty,
          this.#binaryWithValue({ js: this.#loadBitfield(l), type: bitfieldPromoted(this.ty, f) }, r, e.op.slice(0, -1)).js,
          bitfieldPromoted(this.ty, f), f.type);
    const v = this.#hold(rhs, f.type), { unitOff, poke } = bitfieldPoke(f, at, v.js);
    // The result is the field READ BACK, not `v`: assigning 1081 to a `signed int m:11` yields -967,
    // and `(l.m = j) == j` must therefore be false (gcc's 921016-1.c).
    const readBack = this.#loadBitfield({ addr: l.addr, bitfield: f });
    const where = [first, `${at}=(${l.addr}+${unitOff}|0)`];
    const steps = plain ? (order === 'lhs' ? [...where, v.first] : [v.first, ...where])
      : [...(order === 'rhs' ? [early, ...where] : [...where, early]), v.first];
    return {
      js: P64.inTurn(...steps, poke, readBack),
      type: bitfieldPromoted(this.ty, f),
    };
  }

  /** Write a constant-position bitfield at a known address; used by brace initialisers. */
  #initBitfield(addrJs, f, valueJs) {
    const at = this.newTmp(); this.#declareTmp(at);
    const v = this.#hold(valueJs, f.type), { unitOff, poke } = bitfieldPoke(f, at, v.js);
    this.out.push(`${at}=(${addrJs}+${unitOff}|0);${v.first ? `${v.first};` : ''}${poke};`);
  }
}

// ---------------------------------------------------------------- helpers

const coerceTo = (ty, v, t) => coerce(ty, v.js, ty.decay(v.type), t);

/** Write one bitfield straight into the image, for a file-scope initialiser. */
function writeStaticBitfield(mod, base, f, value) {
  if (f.type.name === '_Bool') value = value ? 1 : 0;
  const shift = f.bitOffset & 31;
  if (shift + f.width <= 32) {
    const mask = (((2 ** f.width - 1) >>> 0) << shift) >>> 0;
    const at = base + (f.bitOffset >> 5) * 4;
    const cur = mod.dv.getUint32(at, true);
    mod.dv.setUint32(at, (((cur & ~mask) | ((value << shift) & mask)) >>> 0), true);
    return;
  }
  if (f.width > 32) unsup('a static bitfield wider than 32 bits');
  // Byte-wise, the same arithmetic as bitfieldPoke but executed here instead of emitted.
  const bit = f.bitOffset & 7;
  const nbytes = Math.ceil((bit + f.width) / 8);
  const at = base + (f.bitOffset >> 3);
  const v = Number(value) >>> 0;
  for (let i = 0; i < nbytes; i++) {
    const lo = Math.max(0, bit - 8 * i);
    const hi = Math.min(8, bit + f.width - 8 * i);
    const keep = (~(((1 << hi) - (1 << lo)) & 0xff)) & 0xff;
    const from = 8 * i - bit + lo;
    mod.u8[at + i] = (mod.u8[at + i] & keep) | (((Math.floor(v / 2 ** from) << lo) & (~keep & 0xff)));
  }
}

/** The type a bitfield read has after the integer promotions. */
/*
 * C99 6.3.1.1: a bitfield promotes to int if int can hold every value it has, otherwise to unsigned
 * int -- and otherwise to its own type, which is the case a 64-bit bitfield reaches. `long long
 * a:40` cannot fit in an int, so it stays 64-bit and its arithmetic stays BigInt; saying INT here
 * made every read mix a BigInt with a Number on the next operation.
 */
function bitfieldPromoted(ty, f) {
  if (f.type.k !== 'scalar') return ty.INT;
  /*
   * The rule is about VALUES, not about the declared type: int if int can represent every value the
   * field can hold, otherwise unsigned int, otherwise the field's own type. So a `long long a:8`
   * promotes to int like any other narrow field, and only a field wider than 32 bits stays 64-bit.
   *
   * Claiming the 64-bit type for narrow fields instead was tempting -- the read returns a BigInt
   * whatever the width -- and gcc has four programs that fail on it (bf-sign-2.c, bitfld-5.c,
   * pr32244-1.c, pr34971.c). #loadBitfield converts the BigInt down when the promotion says 32-bit;
   * the representation follows the type rather than deciding it.
   */
  if (is64(f.type)) {
    if (f.width < 32) return ty.INT;
    if (f.width === 32) return f.type.signed ? ty.INT : ty.UINT;
    return f.type;
  }
  if (f.type.signed) return ty.INT;
  return f.width < 32 ? ty.INT : ty.UINT;
}

/**
 * The read-modify-write for one bitfield, shared by assignment and initialisation.
 *
 * `unitOff` is what the caller adds to the object's address before poking, so the two paths below
 * differ in their unit as well as in their arithmetic: a 32-bit word for the aligned case, the
 * containing byte for the packed one.
 */
function bitfieldPoke(f, atVar, valVar) {
  /* The 64-bit twin of the read above: the value is a BigInt, so the store has to be too. */
  if (is64(f.type)) {
    if (f.width > 32) unsup('a bitfield wider than 32 bits');
    return { unitOff: 0, poke: `M.rt.__prism_bf_set64(${atVar},${f.bitOffset},${f.width},${valVar})` };
  }
  const shift = f.bitOffset & 31;
  if (shift + f.width <= 32) {
    const mask = (((2 ** f.width - 1) >>> 0) << shift) >>> 0;
    return {
      unitOff: (f.bitOffset >> 5) * 4,
      poke: `D.setUint32(${atVar},((D.getUint32(${atVar},1)&${(~mask) >>> 0})|((${valVar}<<${shift})&${mask}))>>>0,1)`,
    };
  }
  if (f.width > 32) unsup('a bitfield wider than 32 bits');
  // Byte-wise, for a field `#pragma pack` left straddling a word: only the bytes the field actually
  // covers are touched, and only the bits inside them.
  const bit = f.bitOffset & 7;
  const nbytes = Math.ceil((bit + f.width) / 8);
  const steps = [];
  for (let i = 0; i < nbytes; i++) {
    const lo = Math.max(0, bit - 8 * i);                       // first bit of this byte in the field
    const hi = Math.min(8, bit + f.width - 8 * i);             // one past the last
    const keep = (~(((1 << hi) - (1 << lo)) & 0xff)) & 0xff;   // bits of this byte NOT in the field
    const from = 8 * i - bit + lo;                             // bit of the value that lands at `lo`
    steps.push(`M.u8[${atVar}+${i}]=(M.u8[${atVar}+${i}]&${keep})|` +
      `((Math.floor(${valVar}/${2 ** from})<<${lo})&${(~keep) & 0xff})`);
  }
  return { unitOff: f.bitOffset >> 3, poke: `(${steps.join(',')})` };
}

function unifyCond(ty, a, b) {
  const at = ty.decay(a), bt = ty.decay(b);
  if (at.k === 'ptr') return at;
  if (bt.k === 'ptr') return bt;
  if (T.isArith(at) && T.isArith(bt)) return ty.usualArith(at, bt);
  return at;
}

/** The first `setjmp` call in this statement, if any. */
/**
 * Is there a setjmp call that a top-level statement does not evaluate first and unconditionally --
 * one inside a branch, a loop, a switch body or a nested block?
 */
function nestedSetjmp(body, builtins) {
  const has = (node) => findSetjmpCall(node, builtins) !== null;
  const top = (st) => {
    if (!st || typeof st !== 'object') return false;
    switch (st.n) {
      case 'label': return top(st.body);
      case 'if': return has(st.then) || has(st.els);
      case 'while': case 'do': case 'for': case 'block': return has(st);
      case 'switch': return has(st.body);
      default: return false;
    }
  };
  return body.items.some(top);
}

function findSetjmpCall(node, builtins) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const x of node) { const r = findSetjmpCall(x, builtins); if (r) return r; }
    return null;
  }
  if (node.n === 'call' && node.fn?.n === 'ident' && builtins?.get(node.fn.name)?.setjmp) return node;
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'sym' || k === 'loc') continue;
    const r = findSetjmpCall(node[k], builtins);
    if (r) return r;
  }
  return null;
}

/** A runtime's number, as a value of type t: truncated and sign-extended to t's own width. */
function fitToWidth(t, js) {
  if (!t || t.k === 'void') return js;
  const size = t.size ?? 4;
  const signed = t.k !== 'ptr' && t.signed;
  if (size === 4) return signed ? `((${js})|0)` : `((${js})>>>0)`;
  if (size === 1 || size === 2) {
    const sh = 32 - size * 8;
    return signed ? `(((${js})<<${sh})>>${sh})` : `((${js})&${size === 1 ? 255 : 65535})`;
  }
  return js;
}

/** Every name a declaration in this subtree introduces. */
/** The automatic variables a function body declares, in any block: not static, extern or typedef. */
function collectAutos(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const x of node) collectAutos(x, out); return; }
  if (node.n === 'vardecl' && node.name && !['static', 'extern', 'typedef'].includes(node.storage)) out.push(node);
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'loc' || k === 'sym') continue;
    const v = node[k];
    if (v && typeof v === 'object') collectAutos(v, out);
  }
}

function collectDeclNames(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const x of node) collectDeclNames(x, out); return; }
  if (node.n === 'vardecl' && node.name) out.add(node.name);
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'loc' || k === 'sym') continue;
    const v = node[k];
    if (v && typeof v === 'object') collectDeclNames(v, out);
  }
}

/** Does this subtree name a pseudo-register? */
function mentionsPseudo(node, isPseudo) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some((x) => mentionsPseudo(x, isPseudo));
  if (node.n === 'ident' && isPseudo(node.name)) return true;
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'loc' || k === 'sym') continue;
    const v = node[k];
    if (v && typeof v === 'object' && mentionsPseudo(v, isPseudo)) return true;
  }
  return false;
}

/** Does this subtree call a function by this name? */
function callsName(node, name) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some((x) => callsName(x, name));
  if (node.n === 'call' && node.fn?.n === 'ident' && node.fn.name === name) return true;
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'loc' || k === 'sym') continue;
    const v = node[k];
    if (v && typeof v === 'object' && callsName(v, name)) return true;
  }
  return false;
}

/** The functions a unit hands to Borland's harderr(), and those that end as only such a handler may: by hardresume() or hardretn(). */
export function hardErrHandlers(decls) {
  const out = harderrArgs(decls.map((d) => d.body));
  for (const d of decls) if (d.body && (callsName(d.body, 'hardresume') || callsName(d.body, 'hardretn'))) out.add(d.name);
  return out;
}
function harderrArgs(node, out = new Set()) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const x of node) harderrArgs(x, out); return out; }
  if (node.n === 'call' && node.fn?.n === 'ident' && node.fn.name === 'harderr' && node.args[0]?.n === 'ident') out.add(node.args[0].name);
  for (const k of Object.keys(node)) if (k !== 'type' && k !== 'loc' && k !== 'sym') harderrArgs(node[k], out);
  return out;
}

/** Does this subtree contain a goto? */
function findGoto(node) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(findGoto);
  if (node.n === 'goto' || node.n === 'gotoexpr') return true;
  return Object.keys(node).some(k => k !== 'type' && k !== 'sym' && k !== 'loc' && findGoto(node[k]));
}

/** Every label a goto in this subtree targets. */
function collectGotoTargets(node, out = new Set()) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const x of node) collectGotoTargets(x, out); return out; }
  if (node.n === 'goto') out.add(node.label);
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'sym' || k === 'loc') continue;
    collectGotoTargets(node[k], out);
  }
  return out;
}

/** Walk a function body and collect every name that has `&` applied to it. */
/**
 * Every identifier a NESTED FUNCTION mentions, because it can only reach the enclosing frame through
 * memory. A JS `var` in one function is invisible to another; a frame slot is not, since the nested
 * function is handed the frame pointer.
 *
 * Deliberately blunt: it marks names the nested function declares for itself too. Those are its own
 * locals and pinning the outer one of the same name costs a slot and nothing else, where being wrong
 * the other way costs a wrong answer.
 */
/*
 * When switch arms are outlined (outline.js), in AST nodes: a function of at least `fn`, a switch of at
 * least `sw`, an arm of at least `arm`; then regions of at most `rgn` nodes, each of at least `rmin`.
 * PRISM_OUTLINE=fn,sw,arm,rgn,rmin overrides them, for measuring.
 * Emitted JavaScript runs about 15 bytes a node, and V8's limit falls between 85 KB (DOSBox's core
 * once outlined: TurboFan) and 128 KB (CPython's PyEval_EvalFrameEx: Sparkplug): 6000 nodes is ~88 KB.
 */
const OUTLINE = (() => {
  const [fn, sw, arm, rgn, rmin] = (globalThis.process?.env?.PRISM_OUTLINE ?? '').split(',').map(Number);
  return { fn: fn || 6000, sw: sw || 3000, arm: arm || 24, rgn: rgn || 3000, rmin: rmin || 200 };
})();

/** Each local declaration in a body, at whatever depth. */
function walkDecls(node, fn) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const x of node) walkDecls(x, fn); return; }
  if (node.n === 'vardecl' && node.name) fn(node);
  for (const k of Object.keys(node)) if (k !== 'type' && k !== 'loc' && k !== 'sym') walkDecls(node[k], fn);
}

/** Every nested function definition in a body, at whatever block depth it sits. */
function nestedDefs(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  // an arm outline.js moved out: its references were pinned precisely (outline.js refs), not bluntly
  if (node.n === 'outlined') return out;
  if (Array.isArray(node)) { for (const x of node) nestedDefs(x, out); return out; }
  if (node.n === 'func' && node.body) out.push(node);
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'sym' || k === 'loc') continue;
    nestedDefs(node[k], out);
  }
  return out;
}

export function collectNestedRefs(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const x of node) collectNestedRefs(x, out); return; }
  if (node.n === 'ident' && node.name) out.add(node.name);
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'sym' || k === 'loc') continue;
    collectNestedRefs(node[k], out);
  }
}

/**
 * Fold a constant expression whose value is COMPLEX, into its two halves.
 *
 * `_Complex double x = 1.0 + 2.0i;` is one initialiser and two numbers, which is why the ordinary
 * constant folder cannot answer it: it returns a number. Real constants come back as `{re, im: 0}`,
 * so a real sub-expression needs no special case anywhere below.
 *
 * Returns null for anything it cannot fold, which the caller reports as a refusal by name.
 */
function foldComplexConst(e) {
  if (!e) return null;
  switch (e.n) {
    case 'imaginary': return { re: 0, im: Number(e.value) };
    case 'float': return { re: Number(e.value), im: 0 };
    case 'num': return { re: Number(e.value), im: 0 };
    case 'cast': {
      const v = foldComplexConst(e.expr);
      if (!v) return null;
      // A cast to a REAL type drops the imaginary half; to a complex one it keeps both.
      return T.isComplex(e.type) ? v : { re: v.re, im: 0 };
    }
    case 'unary': {
      const v = foldComplexConst(e.expr);
      if (!v) return null;
      if (e.op === '+') return v;
      if (e.op === '-') return { re: -v.re, im: -v.im };
      if (e.op === '~') return { re: v.re, im: -v.im };      // conjugate, on a complex value
      return null;
    }
    case 'cxpart': {
      const v = foldComplexConst(e.expr);
      if (!v) return null;
      return { re: e.part ? v.im : v.re, im: 0 };
    }
    case 'bin': {
      const a = foldComplexConst(e.a), b = foldComplexConst(e.b);
      if (!a || !b) return null;
      switch (e.op) {
        case '+': return { re: a.re + b.re, im: a.im + b.im };
        case '-': return { re: a.re - b.re, im: a.im - b.im };
        case '*': return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
        case '/': {
          const d = b.re * b.re + b.im * b.im;
          return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
        }
        default: return null;
      }
    }
    default: return null;
  }
}

/**
 * The length a flexible array member takes from its own initialiser: the items it is given, or the
 * bytes of the string literal that fills it. `struct { int n; char s[]; } x = { 1, "abc" };` makes
 * `s` four bytes long, terminator included, exactly as if the `[]` had said 4.
 */
export function flexibleArrayType(at, value) {
  if (at?.k !== 'array') return at;
  const of = at.of;
  if (value?.n === 'initlist') return T.array(of, value.items.length);
  let e = value?.expr;
  while (e && e.n === 'cast') e = e.expr;
  if (e?.n === 'str' && e.type?.size) return T.array(of, Math.ceil(e.type.size / (of.size || 1)));
  return at;
}

/**
 * How many bytes BEYOND `sizeof(type)` an initialiser writes, because it fills a flexible array
 * member. The object needs that storage reserved before anything is written into it -- a linker
 * sizes such an object from its initialiser, and without this the next global sits on top of it.
 *
 * Zero for everything else, which is every object in every target: this is walked once per
 * file-scope definition and stops at the first member that cannot contain one.
 */
export function flexibleExtra(type, init) {
  let end = 0;
  const walk = (type, init, base) => {
    if (!init || init.n !== 'initlist' || !T.isRecord(type)) return;
    const named = type.fields.filter(f => f.width !== 0
      && (f.name || (f.bits === undefined && T.isRecord(f.type))));
    let k = 0;
    for (const it of init.items) {
      let f = named[k];
      if (it.designators?.[0]?.field) f = findField(type, it.designators[0].field);
      if (!f) break;
      k = named.indexOf(f) + 1;
      if (f.flexible) end = Math.max(end, base + f.offset + (flexibleArrayType(f.type, it.value).size ?? 0));
      else if (T.isRecord(f.type)) walk(f.type, it.value, base + f.offset);
      if (type.k === 'union') break;       // a union takes one item, into its first member
    }
  };
  walk(type, init, 0);
  return Math.max(0, end - (type.size ?? 0));
}

/**
 * Split one emitted line into the statements it holds, at its TOP-LEVEL semicolons.
 *
 * A single push is not always a single statement -- a bitfield store emits `_t0=addr; _t1=value;
 * D.setUint32(...)` as one line -- and a comma expression cannot hold a semicolon. Depth is tracked
 * because a semicolon inside an arrow function's body (a statement expression) belongs to that body,
 * not to this line.
 */
function topLevelStatements(line) {
  const out = [];
  let depth = 0, start = 0, quote = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = 0; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ';' && depth === 0) { out.push(line.slice(start, i)); start = i + 1; }
  }
  const last = line.slice(start).trim();
  if (last) out.push(last);
  return out.map(x => x.trim()).filter(Boolean);
}

/**
 * Refuse a statement expression whose body jumps OUT of itself, naming the jump. Depth counts the
 * loops and switches the body opens for itself: a `break` inside one of those is the body's own.
 */
function escapingJump(body) {
  const walk = (node, depth, sw) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) walk(x, depth, sw); return; }
    switch (node.n) {
      case 'return': unsup('a `return` inside a statement expression');
      case 'goto': case 'gotoexpr': unsup('a `goto` out of a statement expression');
      case 'label': unsup('a label inside a statement expression');
      case 'case': case 'default':
        if (!sw) unsup('a case label inside a statement expression');
        walk(node.body, depth, sw);
        return;
      case 'break': if (!depth && !sw) unsup('a `break` out of a statement expression'); return;
      case 'continue': if (!depth) unsup('a `continue` out of a statement expression'); return;
      case 'while': case 'do': case 'for':
        walk(node.cond, depth, sw); walk(node.init, depth, sw); walk(node.step, depth, sw);
        walk(node.body, depth + 1, sw);
        return;
      case 'switch': walk(node.disc, depth, sw); walk(node.body, depth, true); return;
      // A nested statement expression checks itself when it is emitted.
      case 'stmtexpr': return;
      case 'func': return;
    }
    for (const k of Object.keys(node)) {
      if (k === 'type' || k === 'sym' || k === 'loc') continue;
      walk(node[k], depth, sw);
    }
  };
  walk(body, 0, false);
}

/**
 * The first 16-bit segmented pointer model any node in a function body mentions, or null.
 *
 * Types are checked wherever a node carries one -- a declaration, an expression's type, a cast's
 * or a sizeof's target -- because a use can reach the pointer without declaring it: a call through
 * a function whose parameter is a `memptr`, a member of a struct that holds one.
 */
function segModelIn(root) {
  const seen = new Set();
  const walk = (n) => {
    if (!n || typeof n !== 'object' || seen.has(n)) return null;
    seen.add(n);
    if (Array.isArray(n)) { for (const x of n) { const m = walk(x); if (m) return m; } return null; }
    for (const k of ['type', 'target']) {
      if (n[k] && typeof n[k] === 'object' && typeof n[k].k === 'string') {
        const m = T.segModel(n[k]);
        if (m) return m;
      }
    }
    for (const k of Object.keys(n)) {
      if (k === 'type' || k === 'target' || k === 'sym' || k === 'loc') continue;
      const m = walk(n[k]);
      if (m) return m;
    }
    return null;
  };
  return walk(root);
}

/*
 * Does this `for` end on its own -- whatever memory, a callee or an interrupt does meanwhile? Then
 * its back edge needs no safepoint (lean mode, see #safepoint): the loop that encloses it, or the
 * caller's, carries one, and a loop with nothing outside it runs once.
 *
 * Proved only for the plainest shape, `i < B; i++` (or `i > B; i--`, or `<=`/`>=` against a constant
 * short of the type's end), where i and B are register locals -- never address-taken, so no store,
 * callee or ISR can reach them -- that the loop never assigns or redeclares. With i no narrower than
 * the comparison, i walks by one modulo 2^w in the comparison's own type, so it reaches B: an
 * `unsigned char i; i < 300` (promoted, wraps first) and an `int i; i < (long long)B` are refused.
 * The test may be one conjunct of an `&&` chain. A bound in a frame slot is refused too, even one
 * never address-taken: a stray store may reach it, and PRISM never assumes objects stay in bounds.
 * Returns {i, bound, dir, incl, test} or null. `isReg(name)` says a name is a register local in scope.
 */
export function countedFor(s, isReg, intSize) {
  const st = s.step;
  if (!s.cond || !st) return null;
  // `i < n && more`: the loop ends no later than its counted conjunct says.
  const conj = [];
  const flat = (e) => { if (e.n === 'bin' && e.op === '&&') { flat(e.a); flat(e.b); } else conj.push(e); };
  flat(s.cond);
  const isId = (e) => e?.n === 'ident';
  const ctr = (st.n === 'postinc' || st.n === 'preinc') ? st.expr : st.n === 'assign' ? st.lhs : null;
  const c = conj.find((e) => e.n === 'bin' && ['<', '>', '<=', '>='].includes(e.op) &&
    isId(ctr) && ((isId(e.a) && e.a.name === ctr.name) || (isId(e.b) && e.b.name === ctr.name)));
  if (!c) return null;
  const isNum = (e) => e?.n === 'num' || e?.n === 'char';
  // The step names the counter and its direction.
  let i = null, dir = 0;
  if ((st.n === 'postinc' || st.n === 'preinc') && isId(st.expr)) { i = st.expr; dir = st.op === '++' ? 1 : -1; }
  else if (st.n === 'assign' && (st.op === '+=' || st.op === '-=') && isId(st.lhs) && isNum(st.rhs) && Number(st.rhs.value) === 1) {
    i = st.lhs; dir = st.op === '+=' ? 1 : -1;
  }
  if (!i) return null;
  // `i < B` and `B > i` are the same test; normalise to the counter on the left.
  let op = c.op, bound;
  if (isId(c.a) && c.a.name === i.name) bound = c.b;
  else if (isId(c.b) && c.b.name === i.name) { bound = c.a; op = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' }[op]; }
  else return null;
  if ((dir > 0) !== (op === '<' || op === '<=')) return null;
  const it = i.type, bt = bound.type;
  if (!it || !bt || !T.isInteger(it) || !T.isInteger(bt) || is64(it) || is64(bt)) return null;
  if (it.size < intSize || bt.size > it.size) return null;
  if (!isReg(i.name)) return null;
  const incl = op.length === 2;
  if (isNum(bound)) {
    // `i <= MAX` never fails: only a constant strictly inside the range of the COMPARISON's type ends
    // an inclusive test -- `int i; i >= 0u` compares unsigned, and is always true.
    if (incl) {
      const w = it.size * 8, signed = it.signed && (bt.size < it.size || bt.signed);
      const v = signed ? BigInt.asIntN(w, BigInt(bound.value)) : BigInt.asUintN(w, BigInt(bound.value));
      const W = BigInt(w), lo = signed ? -(1n << (W - 1n)) : 0n, hi = signed ? (1n << (W - 1n)) - 1n : (1n << W) - 1n;
      if (dir > 0 ? v >= hi : v <= lo) return null;
    }
  } else if (!isId(bound) || incl || bound.name === i.name || !isReg(bound.name)) return null;
  // Nothing in the body (or the condition) may assign either name, nor declare one that shadows it.
  const names = new Set(bound.n === 'ident' ? [i.name, bound.name] : [i.name]);
  const lhsName = (e) => { while (e?.n === 'cast') e = e.expr; return e?.n === 'ident' ? e.name : null; };
  const seen = new Set();
  const clean = (x) => {
    if (!x || typeof x !== 'object' || seen.has(x)) return true;
    seen.add(x);
    if (Array.isArray(x)) return x.every(clean);
    if (x.n === 'assign' && names.has(lhsName(x.lhs))) return false;
    if ((x.n === 'preinc' || x.n === 'postinc') && names.has(lhsName(x.expr))) return false;
    if ((x.n === 'vardecl' || x.n === 'funcdef' || x.n === 'func') && names.has(x.name)) return false;
    for (const k of Object.keys(x)) {
      if (k === 'type' || k === 'sym' || k === 'loc' || k === 'target') continue;
      if (!clean(x[k])) return false;
    }
    return true;
  };
  if (!clean(s.body) || !clean(s.cond)) return null;
  return { i: i.name, bound, dir, incl, test: c };
}

/*
 * A `while` whose body ENDS with the step, unconditionally: `while (i < n) { ...; i++; }`. Read as
 * `for (; i < n; i++) { ... }`, which it is only if every iteration that goes round reaches that last
 * statement -- so no `continue` anywhere in the body (one in a nested loop is refused too: cheaper
 * than telling them apart), and no goto or label, which could jump past it.
 */
export function countedWhile(s, isReg, intSize) {
  const items = s.body?.n === 'block' ? s.body.items : null;
  const last = items?.[items.length - 1];
  if (!last || last.n !== 'exprstmt') return null;
  const rest = items.slice(0, -1);
  if (hasNode(rest, 'continue') || hasNode(rest, 'goto') || hasNode(rest, 'label') ||
    hasNode(rest, 'gotoexpr') || hasNode(rest, 'jump') || hasNode(rest, 'lwrap')) return null;
  return countedFor({ cond: s.cond, step: last.expr, body: { n: 'block', items: rest } }, isReg, intSize);
}

/** Does any node under `root` have kind `n`? Types are not walked: they hold no statements. */
function hasNode(root, n) {
  const seen = new Set();
  const walk = (x) => {
    if (!x || typeof x !== 'object' || seen.has(x)) return false;
    seen.add(x);
    if (Array.isArray(x)) return x.some(walk);
    if (x.n === n) return true;
    for (const k of Object.keys(x)) {
      if (k === 'type' || k === 'target' || k === 'sym' || k === 'loc') continue;
      if (walk(x[k])) return true;
    }
    return false;
  };
  return walk(root);
}

export function collectAddressTaken(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const x of node) collectAddressTaken(x, out); return; }
  if (node.n === 'unary' && node.op === '&') {
    let e = node.expr;
    // `&a`, `&a.b`, `&a[i]` all pin `a` in memory -- and so does `&(memptr)a`, the address of a cast
    // lvalue (Wolf3D's MM_GetPtr (&(memptr)temp,size) on a local).
    // But through a POINTER the walk stops: `&p[i]` and `&p->f` use p's value, not p's address, and
    // pinning p put it -- and, by the cdecl rule below, every parameter beside it -- in memory
    // (nbody's advance() spilled all three for `&(bodies[i])`).
    while (e && (e.n === 'member' || e.n === 'index' || e.n === 'cast')) {
      if ((e.n === 'member' && e.arrow) || (e.n === 'index' && e.base?.type?.k === 'ptr')) { e = null; break; }
      e = e.n === 'cast' ? e.expr : e.base;
    }
    if (e?.n === 'ident') out.add(e.name);
  }
  // A cast ASSIGNED THROUGH -- `(unsigned)i = x`, `((int)u)++` -- reinterprets the object's bytes,
  // so the object must have bytes: pinned like `&i`.
  const target = node.n === 'assign' ? node.lhs : (node.n === 'preinc' || node.n === 'postinc') ? node.expr : null;
  if (target?.n === 'cast') {
    let e = target;
    while (e?.n === 'cast') e = e.expr;
    if (e?.n === 'ident') out.add(e.name);
  }
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'sym' || k === 'loc') continue;
    collectAddressTaken(node[k], out);
  }
}

/** The address `p->a.b` names when p is a constant (the offsetof idiom), or null. */
function constMemberAddress(ty, e) {
  if (e?.n !== 'member') return null;
  let base, rec;
  if (e.arrow) {
    try { base = evalConstNumber(ty, e.base); } catch { return null; }
    const pt = ty.decay(e.base.type ?? ty.INT);
    rec = pt.k === 'ptr' ? pt.to : null;
  } else {
    base = constMemberAddress(ty, e.base);
    rec = e.base.type;
  }
  if (base === null || !rec || !T.isRecord(rec)) return null;
  const f = findField(rec, e.field);
  return f && f.bits === undefined ? base + f.offset : null;
}

function evalConstNumber(ty, e) {
  switch (e.n) {
    case 'num': return Number(BigInt.asIntN(64, e.value));
    case 'char': return Number(e.value);
    case 'float': return e.value;
    // offsetof is an integer constant expression and may initialise a static: MAME 0.37b5's
    // ADSP-2100 core keeps a table of them (`offsetof(adsp2100_Regs, ax0.s)`) to find a register.
    case 'offsetof': return Number(constEval(e));
    case 'unary':
      if (e.op === '-') return -evalConstNumber(ty, e.expr);
      if (e.op === '+') return evalConstNumber(ty, e.expr);
      // `&((struct S *)0)->a.b`, offsetof written by hand, as a NUMBER -- so that it folds under an
      // operator too: `-(int)&((S *)0)->b` is how a C++ table records its offset to the whole object.
      if (e.op === '&') { const v = constMemberAddress(ty, e.expr); if (v !== null) return v; }
      if (e.op === '~') return ~evalConstNumber(ty, e.expr);
      if (e.op === '!') return evalConstNumber(ty, e.expr) === 0 ? 1 : 0;
      break;
    case 'cast': {
      // The cast's TYPE is the whole point: `(unsigned short) -4` is 65532, not -4. Dropping it made
      // `volatile unsigned long l2 = (unsigned short int) -4;` hold 0xFFFFFFFC (gcc's pr39240.c).
      const v = evalConstNumber(ty, e.expr);
      return castConst(ty, v, e.type);
    }
    case 'bin': {
      const a = evalConstNumber(ty, e.a);
      // `b` is deliberately not evaluated for && and || — see below.
      const b = (e.op === '&&' || e.op === '||') ? 0 : evalConstNumber(ty, e.b);
      // `1.0 / 32768.0` is NOT integer division. Folding it with `|0` made
      // `double d = 1024.0 - 1.0/32768.0;` equal 1024.0 exactly, which is what gcc's float-floor.c
      // catches. The node's own type decides, not the shape of the operands.
      const isFP = T.isFloat(e.type ?? ty.INT) || T.isFloat(e.a.type ?? ty.INT) || T.isFloat(e.b.type ?? ty.INT);
      /*
       * A 32-bit UNSIGNED operation is its own arithmetic, and JavaScript's operators are the
       * signed one: `(UINT32)0xff800000 >> 3` folded with `>>` is 0xfff00000, where C says
       * 0x1ff00000. MAME 0.34's TMS34010 memory maps are written exactly so -- TOBYTE(bitaddr) is
       * `((UINT32)(bitaddr) >> 3)` in a static table -- and Smash TV's reset vector was read from
       * outside its ROM. A shift takes its left operand's type; the others, either operand's.
       */
      const u32 = (t) => t?.k === 'scalar' && t.size === 4 && (t.name === 'unsigned int' || t.name === 'unsigned long');
      if (!isFP && (e.op === '<<' || e.op === '>>' ? u32(e.a.type) : u32(e.a.type) || u32(e.b.type))) {
        const A = a >>> 0, B = b >>> 0;
        switch (e.op) {
          case '+': return (A + B) >>> 0; case '-': return (A - B) >>> 0; case '*': return Math.imul(A, B) >>> 0;
          case '/': return B ? Math.floor(A / B) : 0; case '%': return B ? A % B : 0;
          case '<<': return (A << b) >>> 0; case '>>': return A >>> b;
          case '&': return (A & B) >>> 0; case '|': return (A | B) >>> 0; case '^': return (A ^ B) >>> 0;
          case '==': return A === B ? 1 : 0; case '!=': return A !== B ? 1 : 0;
          case '<': return A < B ? 1 : 0; case '>': return A > B ? 1 : 0;
          case '<=': return A <= B ? 1 : 0; case '>=': return A >= B ? 1 : 0;
        }
      }
      switch (e.op) {
        case '+': return a + b; case '-': return a - b; case '*': return a * b;
        case '/': return isFP ? a / b : (a / b) | 0;
        case '%': return a % b;
        case '<<': return a << b; case '>>': return a >> b;
        case '&': return a & b; case '|': return a | b; case '^': return a ^ b;
        /*
         * Comparisons and the logical operators are constant expressions in C, and leaving them out
         * meant a static initialised with something as ordinary as `0 == 1` was refused. SQLite's
         * amalgamation has one; so, it turns out, do a number of the torture programs.
         */
        case '==': return a === b ? 1 : 0;
        case '!=': return a !== b ? 1 : 0;
        case '<': return a < b ? 1 : 0;
        case '>': return a > b ? 1 : 0;
        case '<=': return a <= b ? 1 : 0;
        case '>=': return a >= b ? 1 : 0;
        // Short-circuit for real: the unevaluated side may not be constant at all, and C does not
        // require it to be.
        case '&&': return a !== 0 && evalConstNumber(ty, e.b) !== 0 ? 1 : 0;
        case '||': return a !== 0 || evalConstNumber(ty, e.b) !== 0 ? 1 : 0;
      }
      break;
    }
    // Also short-circuiting: only the taken branch has to be a constant.
    case 'cond':
      return evalConstNumber(ty, e.cond) !== 0
        ? evalConstNumber(ty, e.then ?? e.cond)
        : evalConstNumber(ty, e.els);
    case 'alignoftype': return e.target.align;
    case 'sizeoftype': return e.target.size;
    case 'sizeofexpr': return e.expr.type?.size ?? 0;
  }
  throw new EmitError('not a constant initialiser');
}

function shift64(op, A, count, t) {
  if (P64.pairsOn()) return P64.spell(P64.shift(op === '<<', P64.pairOf(A), count, t.signed), t.signed);
  return mask64(`((${A})${op}BigInt(${count}&63))`, t);
}

/** The 64-bit operators: on halves, or in BigInt, each masked back to the type's width. */
function bin64(op, A, B, t) {
  if (P64.pairsOn()) return P64.spell(P64.binary(op, P64.pairOf(A), P64.pairOf(B), t.signed), t.signed);
  const m = (x) => mask64(x, t);
  switch (op) {
    case '+': return m(`(${A})+(${B})`);
    case '-': return m(`(${A})-(${B})`);
    case '*': return m(`(${A})*(${B})`);
    // BigInt `/` truncates toward zero and `%` takes the dividend's sign — the same as C99.
    case '/': return m(`(${A})/(${B})`);
    case '%': return m(`(${A})%(${B})`);
    case '&': return m(`(${A})&(${B})`);
    case '|': return m(`(${A})|(${B})`);
    case '^': return m(`(${A})^(${B})`);
  }
  throw new EmitError(`64-bit operator '${op}'`);
}

/** Apply a cast's truncation to a folded constant, matching `coerce`'s run-time behaviour. */
function castConst(ty, v, t) {
  if (!t) return v;
  if (T.isFloat(t)) return t.name === 'float' ? Math.fround(v) : v;
  if (t.k === 'ptr' || t.k === 'func' || t.k === 'enum') return v | 0;
  if (t.k !== 'scalar') return v;
  switch (t.name) {
    case '_Bool': return v !== 0 ? 1 : 0;
    case 'char': return ty.CHAR.signed ? (v << 24 >> 24) : (v & 255);
    case 'signed char': return v << 24 >> 24;
    case 'unsigned char': return v & 255;
    case 'short': return v << 16 >> 16;
    case 'unsigned short': return v & 65535;
    case 'unsigned int': case 'unsigned long': return v >>> 0;
    default: return v | 0;
  }
}

/**
 * Walk a designator chain PAST its first element.
 *
 * `.default_value.ival = 1` names a field of a field, and only the first designator was ever read --
 * so the value was written at the right offset with the OUTER member's type, which for PuTTY's
 * `ConfKeyInfo` is a union and stopped the build. C99 6.7.8p6 makes the chain arbitrarily long and
 * lets it mix the two forms, `.a[2].b`, so this walks whatever is there and returns where it lands.
 *
 * The caller keeps the FIRST-level field for its own bookkeeping: an item after a designated one
 * continues from the member following that outermost one, not from wherever the chain ended.
 */
function descendDesignators(field, rest) {
  let off = field.offset, type = field.type, f = field;
  for (const d of rest) {
    if (d.field !== undefined && d.field !== null) {
      if (!T.isRecord(type)) unsup(`a field designator '.${d.field}' on ${T.typeName(type)}`);
      const g = findField(type, d.field);
      if (!g) unsup(`no field '${d.field}' in ${T.typeName(type)}`);
      off += g.offset; type = g.type; f = g;
    } else if (d.index !== undefined && d.index !== null) {
      if (type.k !== 'array') unsup(`an array designator on ${T.typeName(type)}`);
      off += d.index * type.of.size; type = type.of; f = { ...type, bits: undefined, name: f.name };
    }
  }
  /*
   * The FIELD comes back, not a summary of it. Returning {off, type, bits, name} instead dropped
   * bitOffset, width and signedness, so every designated bitfield initialiser wrote zero -- and the
   * c-testsuite does not cover that shape, so only PuTTY's conf table noticed.
   */
  return { off, type, field: f };
}

function writeConst(mod, addr, type, v) {
  const a = accessor(type);
  if (!a) unsup(`a static ${T.typeName(type)}`);
  if (type.name === '_Bool') v = v ? 1 : 0;
  // The Big* setters demand a BigInt and the others demand a Number; neither converts.
  const val = a.set.startsWith('setBig') ? BigInt(v) : (typeof v === 'bigint' ? Number(v) : v);
  if (a.endian) mod.dv[a.set](addr, val, true); else mod.dv[a.set](addr, val);
}

// What src/ir/ shares with this emitter: decisions on types and AST shapes, none of them on text.
export { poolTemps, sideEffects, isCondition, stride, hasVla, isSeg, isSegOff, MATH_DIRECT, MATH_DIRECT_F, NO_ERRNO,
  bitfieldPromoted, bitfieldPoke, unifyCond, evalConstNumber, escapingJump, descendDesignators, accessor };

// Literal decoding lives in src/util/charset.js — one place, because the parser (to size an
// array), the #if evaluator (for a character constant) and this emitter all need it, and three
// copies disagreed about wide literals.
export { isWideLiteral, literalBytes, literalUnits } from '../util/charset.js';

/*
 * PHP's zend_string_equal_val for gcc on the i386, whole: whether two zend_strings of one length hold the same
 * bytes, compared by words from the length field's successor on (%2 the first's bytes, %3 the distance to the second's).
 */
const GCC_ASM_EQUAL = '0: movl (%2,%3), %0 xorl (%2), %0 jne 1f addl $0x4, %2 subl $0x4, %1 ja 0b movl $0x1, %0 jmp 3f 1: cmpl $0x4,%1 jb 2f '
  + 'xorl %0, %0 jmp 3f 2: negl %1 lea 0x20(,%1,8), %1 shll %b1, %0 sete %b0 movzbl %b0, %0 3:';
