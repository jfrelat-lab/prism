// runtime.js — the machine the emitted code runs on, plus the libc subset it links against.
//
// This is the layer that buys "no source modification": the game's own code is compiled untouched
// and everything it CALLS lives here. Only what a program actually references gets implemented —
// the unresolved-symbol list is the worklist, never anticipation.

import { Module, isFuncPtr, funcIndex } from '../link/module.js';
import { MODELS, argShape, ARG_FLOAT, ARG_DOUBLE, ARG_LONG, ARG_OTHER } from '../sema/abi.js';
import { makeX86, sig24 } from '../asm/msvc-rt.js';
import * as T from '../sema/types.js';
import { erf, erfc } from './erf.js';
import { zoneAt, tzName } from './posix-tz.js';

/*
 * The x87 at single precision (M.pcAdd and the rest): `s` is a double result and `e` the sign-bearing
 * rest of the exact one (exact = s + e). Rounding s to float is right unless s sits exactly between two
 * floats and e is not 0 -- then the exact value is past the midpoint, on e's side.
 */
function toF32(s, e) {
  const r = sig24(s);
  if (e === 0 || r === s || !Number.isFinite(s)) return r;
  const o = 2 * s - r;                                              // the other 24-bit value, if s is a midpoint
  if (sig24(o) !== o) return r;
  return e > 0 ? Math.max(r, o) : Math.min(r, o);
}
// a*b - p exactly, for p = a*b rounded (Dekker's product: Veltkamp's split into 26-bit halves).
function twoProdErr(a, b, p) {
  if (!Number.isFinite(p)) return 0;
  const split = (x) => { const c = 134217729 * x, h = c - (c - x); return [h, x - h]; };
  const [ah, al] = split(a), [bh, bl] = split(b);
  return ((ah * bh - p) + ah * bl + al * bh) + al * bl;
}

/*
 * A C99 hexadecimal floating constant ("0x1.921fb54442d18p+1", 7.20.1.3), correctly rounded. JS has
 * no parser for it: Number() refuses the '.' and the 'p', and parseInt stops at the point -- which
 * read every %a that printf writes back as its integer part. The significand is exact as a BigInt;
 * it is rounded once, to nearest-even, at the precision the result has (fewer bits when subnormal).
 */
function parseHexFloat(text) {
  const m = /^([+-]?)0[xX]([0-9a-fA-F]*)(?:\.([0-9a-fA-F]*))?(?:[pP]([+-]?\d+))?/.exec(text);
  const neg = m[1] === '-';
  const digits = (m[2] + (m[3] ?? '')).replace(/^0+/, '');
  let e2 = (m[4] ? parseInt(m[4], 10) : 0) - 4 * (m[3] ?? '').length;
  if (!digits) return neg ? -0 : 0;
  let mant = BigInt('0x' + digits);
  const bits = mant.toString(2).length;
  const msb = bits - 1 + e2;                          // the exponent of the leading 1
  if (msb > 1023) return neg ? -Infinity : Infinity;
  const prec = msb >= -1022 ? 53 : 53 - (-1022 - msb);
  if (prec < 0) return neg ? -0 : 0;                  // below half the smallest subnormal
  const drop = bits - Math.max(prec, 0);
  if (drop > 0) {
    const d = BigInt(drop);
    const kept = mant >> d, rest = mant & ((1n << d) - 1n), half = 1n << (d - 1n);
    mant = (rest > half || (rest === half && (kept & 1n))) ? kept + 1n : kept;
    e2 += drop;
  }
  let x = Number(mant);                               // exact: at most 54 bits, a power of two if 54
  for (; e2 > 1000; e2 -= 1000) x *= 2 ** 1000;
  for (; e2 < -1000; e2 += 1000) x *= 2 ** -1000;
  x *= 2 ** e2;
  return neg ? -x : x;
}

export class Trap extends Error {}
export class ExitCalled extends Error {
  // `quick` is _exit: the program leaves without its atexit handlers and without flushing.
  constructor(code, quick = false) { super(`exit(${code})`); this.code = code; this.quick = quick; }
}

/*
 * The wall-clock origin, and it must NOT be zero.
 *
 * A UNIX `struct timeval` counts from 1970, so tv_sec is a large number on the first call a program
 * ever makes. Programs rely on that without saying so. Doom's I_GetTime keeps its origin in a
 * function-scope static and initialises it with
 *
 *     static int basetime = 0;
 *     if (!basetime) basetime = tp.tv_sec;
 *
 * so a clock starting at zero leaves the guard un-taken for the first 35 calls, and then fires —
 * at which point I_GetTime jumps BACKWARDS by 35 tics. Doom's screen wipe computes
 * `tics = nowtime - wipestart` and passes it to `while (ticks--)`, which on a negative value counts
 * down through the whole int range: four billion iterations, and a game that never draws again.
 *
 * A plausible date rather than 0, deterministic and fixed so every gate still gets the same answer.
 * 1997-02-05, the day MAME 0.1 was released.
 */
const EPOCH_US = 855_100_800_000_000;

/*
 * The guest clock as gettimeofday reports it, in microseconds since 1970: the real clock's when
 * installRealClock has put one in, else the deterministic one. Threads sleep on it (threads.js), and
 * when every thread sleeps the deterministic clock is moved on to the first wake-up.
 */
export const guestMicros = (M) => (M.realClock ? M.realClock.now() + EPOCH_US : (M.wallMicros ?? EPOCH_US));
export const setGuestMicros = (M, us) => { if (!M.realClock) M.wallMicros = us; };

/*
 * THE RUN LEASH. `M.leashDeadline` is a performance.now() value past which the program is stopped.
 *
 * It is checked from the CLOCK, not from a frame boundary, because a frame boundary assumes the
 * program keeps crossing one -- and the failure this exists for is exactly a program that stops
 * drawing while still running (Quake II's Win32 client leaves the BitBlt path the moment it goes
 * fullscreen). A running program still asks what time it is. Hooking a guest function instead would
 * not work at all: a direct call never passes through a wrapper installed on prog.F.
 *
 * Off unless a tool sets the deadline, so nothing that does not ask for a leash ever pays for one.
 */
export function checkLeash(M) {
  if (M.leashDeadline && performance.now() > M.leashDeadline) throw new Error('__leash');
}

/** struct tm is nine ints strided by four: laid out for i386, refused elsewhere (as stdio's localtime is). */
function tmIsI386(M, what) {
  const m = M.mod.model ?? 'i386';
  if (m !== 'i386') throw new Error(`${what}: its fields are laid out for i386 and this is ${m}`);
}

/*
 * ACCESSORS LIVE HERE, NOT IN M's LITERAL: an object literal with a getter is created in V8's
 * dictionary mode, and then every M.sp, M.fp and M.rt the emitted code reads is a hash lookup. One
 * `get x86()` in the literal made MAME's Z80 core 3.4x slower for a month (tools/gate-shapes.mjs).
 */
const MACHINE_PROTO = {
  get x86() { return this._x86 ??= makeX86(); },
};

/*
 * iconv's codecs, by glibc's name or alias (case ignored). decode(u8, at, left) reads one character:
 * { cp, len }, or { err } -- 84 (EILSEQ) for an invalid sequence, 22 (EINVAL) for one cut short by
 * the end of the input. encode(cp) gives its bytes, or null when the encoding cannot hold it.
 */
function utf16(le) {
  const get = (u8, i) => (le ? u8[i] | (u8[i + 1] << 8) : (u8[i] << 8) | u8[i + 1]);
  const put = (u) => (le ? [u & 255, u >> 8] : [u >> 8, u & 255]);
  return {
    decode(u8, at, left) {
      if (left < 2) return { err: 22 };
      const u = get(u8, at);
      if (u >= 0xdc00 && u < 0xe000) return { err: 84 };
      if (u < 0xd800 || u >= 0xe000) return { cp: u, len: 2 };
      if (left < 4) return { err: 22 };
      const v = get(u8, at + 2);
      if (v < 0xdc00 || v >= 0xe000) return { err: 84 };
      return { cp: 0x10000 + ((u - 0xd800) << 10) + (v - 0xdc00), len: 4 };
    },
    encode(cp) {
      if (cp < 0x10000) return Uint8Array.from(put(cp));
      const c = cp - 0x10000;
      return Uint8Array.from([...put(0xd800 + (c >> 10)), ...put(0xdc00 + (c & 0x3ff))]);
    },
  };
}
function utf32(le) {
  return {
    decode(u8, at, left) {
      if (left < 4) return { err: 22 };
      const b = [u8[at], u8[at + 1], u8[at + 2], u8[at + 3]];
      const cp = (le ? (b[3] << 24) | (b[2] << 16) | (b[1] << 8) | b[0] : (b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
      if (cp > 0x10ffff || (cp >= 0xd800 && cp < 0xe000)) return { err: 84 };
      return { cp, len: 4 };
    },
    encode(cp) {
      const b = [cp >>> 24, (cp >> 16) & 255, (cp >> 8) & 255, cp & 255];
      return Uint8Array.from(le ? b.reverse() : b);
    },
  };
}
const ICONV_UTF8 = {
  decode(u8, at, left) {
    const b = u8[at];
    if (b < 0x80) return { cp: b, len: 1 };
    const n = b >= 0xc2 && b < 0xe0 ? 2 : b >= 0xe0 && b < 0xf0 ? 3 : b >= 0xf0 && b < 0xf5 ? 4 : 0;
    if (!n) return { err: 84 };
    let cp = b & (0xff >> (n + 1));
    for (let k = 1; k < n; k++) {
      if (k >= left) return { err: 22 };
      const c = u8[at + k];
      if ((c & 0xc0) !== 0x80) return { err: 84 };
      cp = (cp << 6) | (c & 0x3f);
    }
    // overlong forms, surrogates and past U+10FFFF
    if ((n === 3 && cp < 0x800) || (n === 4 && (cp < 0x10000 || cp > 0x10ffff)) || (cp >= 0xd800 && cp < 0xe000)) return { err: 84 };
    return { cp, len: n };
  },
  encode(cp) {
    if (cp < 0x80) return Uint8Array.of(cp);
    if (cp < 0x800) return Uint8Array.of(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    if (cp < 0x10000) return Uint8Array.of(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    return Uint8Array.of(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  },
};
const byteCodec = (max) => ({
  decode(u8, at) { const b = u8[at]; return b > max ? { err: 84 } : { cp: b, len: 1 }; },
  encode(cp) { return cp > max ? null : Uint8Array.of(cp); },
});
const ICONV_CODECS = new Map([
  [['UTF-8', 'UTF8'], ICONV_UTF8],
  [['ISO-8859-1', 'ISO8859-1', 'ISO_8859-1', 'LATIN1', 'L1', 'CP819', 'IBM819'], byteCodec(0xff)],
  [['ANSI_X3.4-1968', 'ASCII', 'US-ASCII', 'US', 'CP367', 'IBM367', 'ISO646-US'], byteCodec(0x7f)],
  [['UTF-16LE', 'UTF16LE'], utf16(true)], [['UTF-16BE', 'UTF16BE'], utf16(false)],
  [['UTF-32LE', 'UTF32LE', 'UCS-4LE'], utf32(true)], [['UTF-32BE', 'UTF32BE', 'UCS-4BE', 'UCS-4', 'UCS4'], utf32(false)],
].flatMap(([names, codec]) => names.map((n) => [n, codec])));
const iconvCodec = (name) => ICONV_CODECS.get(name.toUpperCase()) ?? null;

export function makeMachine(mod = new Module()) {
  // A function's declared type by its table index, rebuilt when the table grows.
  let typeByIndex = null;
  const funcType = (i) => {
    if (!typeByIndex || typeByIndex.length !== mod.funcTable.length) {
      typeByIndex = new Array(mod.funcTable.length);
      for (const f of mod.funcs.values()) typeByIndex[f.index] = f.type;
    }
    return typeByIndex[i];
  };
  // fpa's: each function's parameter shape by table index, and the adapters made, by index and caller shape
  const shapeByIndex = [], adapters = new Map();
  const cdeclAdapter = (f, from, i) => {
    const digits = (s) => { const d = []; for (; s > 1; s = Math.floor(s / 8)) d.unshift(s % 8); return d; };
    const caller = digits(from), params = funcType(i).params;
    const callee = digits(argShape(params));
    if (caller.includes(ARG_OTHER) || callee.includes(ARG_OTHER)) return f;
    const width = (k) => (k === ARG_DOUBLE || k === ARG_LONG ? 8 : 4);
    const room = Math.max(caller.reduce((n, k) => n + width(k), 0), callee.reduce((n, k) => n + width(k), 0));
    return (...args) => {
      const dv = new DataView(new ArrayBuffer(room));
      let o = 0;
      caller.forEach((k, j) => {
        const v = args[j];
        if (k === ARG_FLOAT) dv.setFloat32(o, v, true);
        else if (k === ARG_DOUBLE) dv.setFloat64(o, v, true);
        else if (k === ARG_LONG) dv.setBigInt64(o, BigInt.asIntN(64, BigInt(v)), true);
        else dv.setInt32(o, v | 0, true);
        o += width(k);
      });
      o = 0;
      const out = callee.map((k, j) => {
        const at = o, t = params[j].type;
        o += width(k);
        if (k === ARG_FLOAT) return dv.getFloat32(at, true);
        if (k === ARG_DOUBLE) return dv.getFloat64(at, true);
        if (k === ARG_LONG) return t.signed ? dv.getBigInt64(at, true) : dv.getBigUint64(at, true);
        if (t.k !== 'scalar') return t.k === 'ptr' ? dv.getUint32(at, true) : dv.getInt32(at, true);   // a pointer as emit.js fits one: >>>0
        // an integer at its own width and signedness, as the callee reads its parameter (abi.js: only signed types say so)
        const b = 32 - 8 * t.size, v = dv.getInt32(at, true);
        return t.signed ? (v << b) >> b : b ? v & (2 ** (32 - b) - 1) : v >>> 0;
      });
      return f(...out);
    };
  };
  const M = {
    __proto__: MACHINE_PROTO,
    mod,
    u8: mod.u8,
    dv: mod.dv,
    sp: mod.stackTop,
    heap: 0,                    // set after linking, when the static area is final
    heapEnd: 0,
    stdout: [],
    randState: 1,            // see rt.rand — deterministic on purpose
    cpu: { if: 1 },          // the interrupt flag, one for the machine (env/pcirq.js delivers against it)
    // The MMX registers Visual C++ inline assembly runs on: the machine's, not a function's (src/asm/msvc-rt.js).
    // Made on first use, by MACHINE_PROTO's getter; null until then, which is what pc24() reads.
    _x86: null,
    // A floating value to an integer of 32 bits or fewer under compile({ floatToInt: 'fist' }) (Visual
    // C++ /QIfist): a fistp of eight bytes by the x87 rounding control, of which the int keeps the low
    // dword -- 0 for the integer indefinite, the 0x8000000000000000 that an out-of-range or NaN value
    // stores. (tools/gate-qifist.mjs, against cl 13.10.)
    fist(v) {
      const r = this.x86.f.rint(v);
      if (!(r >= -(2 ** 63) && r < 2 ** 63)) { this.x86.f.sw |= 1; return 0; }
      return r >= -2147483648 && r < 2147483648 ? r | 0 : (r % 4294967296) | 0;
    },
    /*
     * Double arithmetic under compile({ x87Precision: true }): when the x87 control word's precision
     * field says single, fadd/fsub/fmul/fdiv/fsqrt round the EXACT result once, to 24 bits. Rounding
     * the JS double instead rounds twice, and lands on the wrong side when the first rounding falls on
     * a 24-bit midpoint (1 + 2^-24 + 2^-60, tools/gate-x87pc.mjs part B) -- so each operation also
     * computes its exact error, whose sign settles that one case. At any other precision the double is
     * the answer. The loads are exact, as the SDM has them (QEMU rounds an fld m64 at single precision).
     */
    pc24() { return this._x86 && !(this._x86.f.cw & 0x300); },
    pcAdd(a, b) { const s = a + b; if (!this.pc24()) return s; const bb = s - a; return toF32(s, (a - (s - bb)) + (b - bb)); },
    pcSub(a, b) { return this.pcAdd(a, -b); },
    pcMul(a, b) { const p = a * b; if (!this.pc24()) return p; return toF32(p, twoProdErr(a, b, p)); },
    pcDiv(a, b) {
      const q = a / b; if (!this.pc24()) return q;
      const p = q * b, r = (a - p) - twoProdErr(q, b, p);           // a - q*b, exactly enough for its sign
      return toF32(q, r * Math.sign(b));
    },
    pcSqrt(a) {
      const s = Math.sqrt(a); if (!this.pc24()) return s;
      const p = s * s;
      return toF32(s, (a - p) - twoProdErr(s, s, p));
    },
    // A floating value to a 64-bit integer, in every mode (/QIfist leaves it to the _ftol helper):
    // truncated whatever the control word, signed or not, and the indefinite where it does not fit.
    ftol64(v) {
      const r = Math.trunc(v);
      return r >= -(2 ** 63) && r < 2 ** 63 ? BigInt(r) : -(2n ** 63n);
    },
    // The same as two halves (src/backend/pair64.js): the low one, and the high one in M.hi64.
    hi64: 0,
    ftoi64(v) {
      const r = Math.trunc(v);
      if (!(r >= -(2 ** 63) && r < 2 ** 63)) { M.hi64 = -0x80000000; return 0; }
      const h = Math.floor(r / 4294967296);
      M.hi64 = h | 0;
      return (r - h * 4294967296) | 0;
    },
    // kind: 1 signed, 2 the remainder. A double divides integers below 2^53 exactly once truncated; BigInt beyond.
    div64(al, ah, bl, bh, kind) {
      const signed = kind & 1, a = (signed ? ah : ah >>> 0) * 4294967296 + (al >>> 0), b = (signed ? bh : bh >>> 0) * 4294967296 + (bl >>> 0);
      if (Math.abs(a) < 9007199254740992 && Math.abs(b) < 9007199254740992 && b !== 0) {
        const q = Math.trunc(a / b), r = kind & 2 ? a - q * b : q, h = Math.floor(r / 4294967296);
        M.hi64 = h | 0;
        return (r - h * 4294967296) | 0;
      }
      const as = signed ? BigInt.asIntN : BigInt.asUintN, big = (l, h) => as(64, (BigInt(h) << 32n) | BigInt(l >>> 0));
      const r = kind & 2 ? big(al, ah) % big(bl, bh) : big(al, ah) / big(bl, bh);
      M.hi64 = Number(BigInt.asIntN(32, r >> 32n));
      return Number(BigInt.asIntN(32, r));
    },
    /*
     * The safepoint budget. Emitted loops decrement it and call sp_ when it runs out; the default
     * handler just refills it, so an uninstrumented run pays a decrement and nothing else. A harness
     * replaces sp_ to sample which loop is running — see tools/doom.mjs.
     */
    spBudget: 1 << 30,
    /*
     * The default handler refills the budget AND enforces the run leash, which is the only place
     * some hangs can be caught. A leash checked at the clock, at safepoints in runtime.js and at the
     * port seam still misses a loop that touches none of the three: Jump 'n Bump spins in
     * `while (key_pressed(1) == 1) dj_mix();` -- a memory read and a silent sound shim, no port, no
     * clock -- and a 40 s leash went unenforced for three minutes. A back edge is the one thing
     * every loop has, so this is the general answer and the others are the cheap ones.
     */
    sp_(_id) {
      // The refill decides how PROMPT the leash is, and the two cases want very different numbers.
      // 1<<30 back edges between checks is right for a run nobody is bounding -- it makes the
      // safepoint cost a decrement and nothing else -- and useless for one that is: a 40 s deadline
      // first came due 54 s in, because a billion back edges take that long to spend. 1<<20 brings
      // it to a few milliseconds and is still far too coarse to be felt.
      M.spBudget = M.leashDeadline ? (1 << 20) : (1 << 30);
      checkLeash(M);
    },

    clockTicks: 0,           // the deterministic clock, see rt.clock
    uclockTicks: 0n,         // ~1/60 s per call at the PIT rate
    funcs: mod.funcTable,
    rt: null,                   // the libc surface, installed below

    /*
     * Small sizes first: a structure of one word (CPython 3.15's _PyStackRef, on every value the
     * interpreter pushes) is copied and zeroed through here, and fill/copyWithin cost a builtin call
     * each, which TurboFan cannot inline. A copy reads its whole source before it writes, so an
     * overlap is still a memmove.
     */
    zero(addr, n) {
      if (n === 4) { M.dv.setInt32(addr, 0, true); return; }
      if (n === 8) { M.dv.setInt32(addr, 0, true); M.dv.setInt32(addr + 4, 0, true); return; }
      M.u8.fill(0, addr, addr + n);
    },
    copy(dst, src, n) {
      if (n === 4) { M.dv.setInt32(dst, M.dv.getInt32(src, true), true); return dst; }
      if (n === 8) { const lo = M.dv.getInt32(src, true), hi = M.dv.getInt32(src + 4, true); M.dv.setInt32(dst, lo, true); M.dv.setInt32(dst + 4, hi, true); return dst; }
      if (n <= 64 && (dst <= src || dst >= src + n)) {
        const v = M.dv, m = M.u8;
        let i = 0;
        for (; i + 4 <= n; i += 4) v.setInt32(dst + i, v.getInt32(src + i, true), true);
        for (; i < n; i++) m[dst + i] = m[src + i];
        return dst;
      }
      M.u8.copyWithin(dst, src, src + n);
      return dst;
    },
    /*
     * A 16-bit model's FAR pointer is Borland's: segment in the high word, offset in the low
     * (src/sema/types.js `segoff`). lin() is the address it names; far() makes one from an address,
     * with segment 0 below 64K (DGROUP is at linear 0, so a near pointer converts to the same number)
     * and the normalised paragraph above. farAdd moves the offset alone and wraps it at 64K, as
     * Borland's far arithmetic does; hugeAdd moves the address and normalises, as its huge does.
     */
    lin(p) { return ((p >>> 16) << 4) + (p & 65535); },
    far(a) { return a < 65536 ? a : (((a >>> 4) << 16) | (a & 15)); },
    farAdd(p, d) { return (p & -65536) | ((p + d) & 65535); },
    hugeAdd(p, d) { const a = ((p >>> 16) << 4) + (p & 65535) + d; return ((a >>> 4) << 16) | (a & 15); },

    /**
     * A copy that respects a platform's memory map, for the same reason memset does: the emitted
     * code routes every access through the map, and a runtime block move that did not would walk
     * straight past the device.
     *
     * When BOTH sides are plain memory -- every program without a map, and nearly every range in
     * one that has it -- this is `copy` with one comparison in front. When either side is claimed,
     * it falls to a byte loop through the map's own translations: slow, and only on the ranges a
     * device owns, which is the trade a correct answer is worth here. The destination goes through
     * writeSpans, so a copy into a multi-plane window reaches every masked plane.
     */
    blockCopy(dst, src, n) {
      if (M.winTouches?.(dst, n) || M.winTouches?.(src, n)) return M.winCopy(dst, src, n);
      const map = M.memmap;
      if (!map) return M.copy(dst, src, n);
      const claimed = (a, len) => {
        for (let p = a >>> map.PAGE_SHIFT; p <= (a + len - 1) >>> map.PAGE_SHIFT; p++) {
          if (map.xlatR[p] !== (p << map.PAGE_SHIFT) || map.xlatW[p] !== (p << map.PAGE_SHIFT)) return true;
        }
        return false;
      };
      if (!claimed(dst, n) && !claimed(src, n)) return M.copy(dst, src, n);
      // Read the whole source first, through the READ table: the destination may overlap it once
      // planes are involved, and a copy that read as it wrote would see its own output.
      const bytes = new Uint8Array(n);
      for (let i = 0; i < n; i++) bytes[i] = M.u8[map.xr(src + i)];
      for (const sp of map.writeSpans(dst, n)) {
        M.u8.set(bytes.subarray(sp.from, sp.from + sp.len), sp.to);
      }
      return dst;
    },

    /** An indirect call through a function pointer. */
    /**
     * `call reg` in Visual C++ inline assembly (src/asm/msvc.js): the arguments are on the asm's stack
     * at ESP, laid out as i386 cdecl and stdcall both lay them (a float in four bytes, a double or a
     * long long in eight, a struct in its size rounded to four), read by the callee's DECLARED parameters. The C stack is moved below the
     * asm's for the call, so the callee's frame cannot land on what the asm pushed. The result comes
     * back as the ABI returns it: EAX, EDX:EAX, or ST(0) for a float or a double.
     */
    asmCall(p, esp, regs) {
      if (!isFuncPtr(p)) throw new Trap(`call through a non-function pointer 0x${(p >>> 0).toString(16)}`);
      const f = M.funcs[funcIndex(p)], t = funcType(funcIndex(p));
      if (!f || !t) throw new Trap(`call through an unbound function pointer (index ${funcIndex(p)})`);
      const dv = mod.dv, args = [];
      let at = esp >>> 0;
      for (const { type: pt } of t.params ?? []) {
        if (T.isFloat(pt) && pt.size === 4) { args.push(dv.getFloat32(at, true)); at += 4; }
        else if (T.isFloat(pt)) { args.push(dv.getFloat64(at, true)); at += 8; }
        else if (T.isInteger(pt) && pt.size === 8) { args.push(dv.getBigInt64(at, true)); at += 8; }
        else if (T.isScalarType(pt)) { args.push(dv.getInt32(at, true)); at += 4; }
        // A struct by value is its bytes on the stack, padded to four; PRISM passes a struct as its
        // address, which the callee copies from -- here, the asm's copy (CallCode's sF324 parameters).
        else if (T.isRecord(pt)) { args.push(at | 0); at += (pt.size + 3) & ~3; }
        else throw new Trap('an __asm call passing a parameter of an unknown shape');
      }
      // A variadic callee's tail is PRISM's packed buffer, whose slots are the i386 stack's: what follows
      // the fixed parameters on the asm's stack IS that buffer, passed as the hidden last parameter.
      if (t.variadic) args.push(at | 0);
      const sp = M.sp;
      M.sp = Math.min(sp, (esp & -16) - 16);
      let v;
      try { v = f(...args); } finally { M.sp = sp; }
      const r = t.ret;
      if (r && T.isFloat(r)) M.x86.f.push(v);
      else if (typeof v === 'bigint') { regs.eax = Number(BigInt.asIntN(32, v)); regs.edx = Number(BigInt.asIntN(32, v >> 32n)); }
      else if (r && r.k !== 'void') regs.eax = v | 0;
    },

    /*
     * The function a pointer designates, for a call the emitted code makes directly: `M.fp(p)(a, b)`.
     * Hot (Blender's ray tracer calls through pointers in its innermost loop), so no argument array
     * and no spread; the misses go to fpMiss, which traps or forwards a thread's call home.
     */
    fp(p) {
      return (isFuncPtr(p) && M.funcs[funcIndex(p)]) || M.fpMiss(p);
    },
    /*
     * The function a pointer CAST at the call designates (emit.js), called with arguments of shape
     * `shape` (abi.js argShape). A function whose own parameters have that shape is returned as M.fp
     * would; another gets them as its i386 stack would hold them -- the caller's values laid out
     * slot by slot, read back at the callee's types: a float passed in an int's place arrives as the
     * float those bits are. A struct by value on either side, or a function of unknown type, is called
     * as it is.
     */
    fpa(p, shape) {
      if (!isFuncPtr(p)) return M.fpMiss(p);
      const i = funcIndex(p), f = M.funcs[i];
      if (!f) return M.fpMiss(p);
      let own = shapeByIndex[i];
      if (own === undefined) { const t = funcType(i); own = shapeByIndex[i] = t && !t.variadic ? argShape(t.params) : -1; }
      if (own === shape || own < 0) return f;
      const key = i * 0x40000000 + shape;
      let a = adapters.get(key);
      if (!a) adapters.set(key, a = cdeclAdapter(f, shape, i));
      return a;
    },
    fpMiss(p) {
      if (!isFuncPtr(p)) throw new Trap(`call through a non-function pointer 0x${(p >>> 0).toString(16)}`);
      if (M.icallMissing) return (...args) => M.icallMissing(p, args, 0);
      throw new Trap(`call through an unbound function pointer (index ${funcIndex(p)})`);
    },

    icall(p, args, packedTail = 0) {
      if (!isFuncPtr(p)) throw new Trap(`call through a non-function pointer 0x${(p >>> 0).toString(16)}`);
      const f = M.funcs[funcIndex(p)];
      if (!f) {
        // a thread's machine: bound in the home thread after the program loaded (threads.js)
        if (M.icallMissing) return M.icallMissing(p, args, packedTail);
        throw new Trap(`call through an unbound function pointer (index ${funcIndex(p)})`);
      }
      if (packedTail) {
        /*
         * A call through a pointer of VARIADIC type to a function that is NOT variadic. i386 cdecl lays
         * both out the same on the stack, so C programs rely on it: ET's engine calls each module's
         * `int vmMain(int command, int arg0, ... int arg11)` through `int (*entryPoint)(int, ...)`.
         * PRISM passes a variadic tail as one packed buffer, so here it is read back into the
         * parameters the callee declares, slot by slot as the stack would hold them.
         */
        const t = funcType(funcIndex(p));
        if (t && !t.variadic && t.params) {
          const fixed = args.slice(0, -1), va = vaReader(M, args[args.length - 1]);
          for (let i = fixed.length; i < t.params.length; i++) {
            const pt = t.params[i].type;
            const fp = pt.k === 'scalar' && /double|float/.test(pt.name);
            if (fp && pt.name === 'float') fixed.push(Math.fround(va.f64()));   // promoted to double in the tail
            else if (fp) fixed.push(va.f64());
            else if (pt.k === 'scalar' && pt.size === 8) fixed.push(va.i64());
            else if (pt.k !== 'scalar' && pt.k !== 'ptr' && pt.k !== 'enum') throw new Trap('a struct parameter through a variadic pointer type is not implemented');
            else fixed.push(pt.k === 'ptr' ? va.ptr() : va.int());
          }
          return f(...fixed);
        }
      }
      return f(...args);
    },

    cstr(addr) { return mod.cstr(addr); },
    write(s) { M.stdout.push(s); },
    output() { return M.stdout.join(''); },
  };

  /*
   * THE MODEL'S WIDTHS, for every place the runtime reads or writes a C object the program owns: an
   * `int *` it was handed, a `char **` end pointer, argv, a va_list. Under i386 both are four bytes and
   * nothing changes; under a 16-bit model an int is two bytes and a data pointer two (four in the
   * large model, where it is PRISM's linear far address). Writing four there overwrote the neighbour.
   */
  const table = MODELS[mod.model ?? 'i386'];
  M.abi = { int: table.int.size, ptr: table.pointer.size };
  M.loadPtr = (a) => (M.abi.ptr === 2 ? M.mod.dv.getUint16(a, true) : M.mod.dv.getInt32(a, true));
  M.storePtr = (a, v) => { if (M.abi.ptr === 2) M.mod.dv.setUint16(a, v & 0xffff, true); else M.mod.dv.setInt32(a, v | 0, true); };
  M.loadInt = (a) => (M.abi.int === 2 ? M.mod.dv.getInt16(a, true) : M.mod.dv.getInt32(a, true));
  M.storeInt = (a, v) => { if (M.abi.int === 2) M.mod.dv.setInt16(a, v, true); else M.mod.dv.setInt32(a, v | 0, true); };
  /** A reader over a caller-packed variadic buffer, at the model's widths. */
  M.va = (p) => vaReader(M, p);
  /*
   * A DEVICE WINDOW (the EGA's A000h), when an environment installs M.win: a block copy or fill that
   * touches it goes byte by byte through the device, reading the whole source first as blockCopy does.
   */
  M.winTouches = (a, n) => !!M.win && n > 0 && a < 0xb0000 && a + n > 0xa0000;
  M.winCopy = (d, s, n) => {
    const inW = (a) => a >= 0xa0000 && a < 0xb0000;
    const bytes = new Uint8Array(n);
    for (let i = 0; i < n; i++) bytes[i] = inW(s + i) ? M.win.r8(s + i) : M.u8[s + i];
    for (let i = 0; i < n; i++) { if (inW(d + i)) M.win.w8(d + i, bytes[i]); else M.u8[d + i] = bytes[i]; }
    return d;
  };
  M.winFill = (d, v, n) => {
    for (let i = 0; i < n; i++) { const a = d + i; if (a >= 0xa0000 && a < 0xb0000) M.win.w8(a, v & 255); else M.u8[a] = v & 255; }
  };
  M.stackOverflow = (fp) => {
    throw new Trap(`stack overflow: a frame at ${fp} is below the ${M.mod.model} stack's floor at ${M.mod.stackLimit}`);
  };
  /*
   * WALL TIME, for a host that wants the visitor's: none by default, so time() is a fixed date and
   * local time is UTC, and every run is reproducible. The page sets all three (web/worker.js): the
   * real date, and the browser's time zone with its summer time.
   */
  M.wallClock = null;                       // () => seconds since 1970, or null for the fixed date
  M.utcOffset = () => 0;                    // seconds east of UTC at a given time
  M.isDst = () => false;
  M.tzName = () => 'UTC';                   // strftime's %Z, given tm_isdst
  /** The zone in force at a time: the program's own TZ when its environment has one, else the host's. */
  M.envTZ = () => null;
  M.zoneAt = (secs) => {
    const tz = M.envTZ();
    if (tz !== null) return zoneAt(tz, secs);
    const dst = !!M.isDst(secs);
    return { off: M.utcOffset(secs), dst, name: M.tzName(dst) };
  };
  M.rt = makeLibc(M);
  return M;
}

/**
 * Start the heap above the last static byte, once every global has been placed -- leaving a gap.
 *
 * The gap is what makes lazy interning safe. `getenv`, `strerror`, `setlocale` and `tmpnam` cannot
 * know in advance which strings a program will ask for, so they intern on demand, which bumps the
 * static pointer after this line has already decided where the heap begins. Without the gap those
 * bytes landed inside memory malloc had handed out.
 */
/*
 * M.rt in V8's FAST mode. It is the libc and every environment's services, 500 and more properties
 * added one by one, which V8 keeps as a dictionary -- so each `M.rt.malloc(...)` the emitted code makes
 * was a hash lookup (binarytrees 576 -> 475 ms made fast). A SPREAD copy is fast and stays so when a
 * property is later added or replaced. Measured in node 22: Object.assign({}, rt) is not reliably
 * fast (it depends on what ran before), and the prototype trick (Bluebird's toFastProperties) no
 * longer works. So run() swaps in a copy once every environment has installed. Code that
 * kept the old object (src/env/glu.js's `rt`) only calls through it, and its functions are the same.
 */
export function fastRuntime(M, src = '') {
  // `src`: the emitted JavaScript, or a bundle's list of the names it uses (rtNames).
  const rt = M.rt;
  if (Object.getPrototypeOf(rt) !== Object.prototype || Object.getOwnPropertyNames(rt).length !== Object.keys(rt).length) return rt;
  const names = Object.keys(rt);
  if (names.length <= RT_FAST_LIMIT) return (M.rt = { ...rt });
  /*
   * Past ~1020 properties V8 keeps no object fast (kMaxNumberOfDescriptors): an OpenGL program's
   * runtime has 1050 to 1270 services. Then only what the emitted code NAMES (`M.rt.x` in its source)
   * is copied into a fast object, whose prototype is the whole runtime -- so a service only an
   * environment calls, or one added later, is still found, through the slower lookup.
   */
  const hot = {};
  for (const n of Array.isArray(src) ? src : rtNamesOf(src ?? '')) if (Object.hasOwn(rt, n)) hot[n] = rt[n];
  return (M.rt = Object.setPrototypeOf({ ...hot }, rt));
}
const RT_FAST_LIMIT = 1000;
/** The M.rt services the emitted code names, once each: what a bundle keeps for fastRuntime. */
export function rtNamesOf(src) {
  const names = new Set();
  for (const m of src.matchAll(/M\.rt\.([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  return [...names];
}

export function finalizeHeap(M) {
  // Room for every string a shim may intern while running. From the model, because on a 64K
  // address space a 64K gap would BE the address space.
  const GAP = M.mod.layout?.stringGap ?? 64 * 1024;
  M.heap = Math.ceil((M.mod.brk + GAP) / 16) * 16;
  M.mod.staticLimit = M.heap;               // Module.alloc refuses to cross this
  /*
   * THE FRONTIER NEVER MOVES BACKWARDS, and this is not a refinement -- it is the same defect the
   * comment above sbrk describes, in a second place: handing out bytes that have already been given
   * away. This function is called TWICE, once while compiling and again inside run() before main,
   * and everything an ENVIRONMENT allocated in between was silently given back.
   *
   * Jump 'n Bump is what exposed it. src/env/registry.js asks for 320 kB of VGA planes while
   * installing the device; run() then reset the frontier to exactly that address, and the game's own
   * malloc for its background image came back sixteen bytes inside the planes. The background pass
   * then read its source and wrote plane 0 over the top of it -- a loop overwriting what it was
   * reading. It showed up as a banded picture and cost seven refuted hypotheses to reach, because
   * every symptom pointed at the planar mapping and the mapping was correct throughout.
   */
  M.heapEnd = Math.max(M.heapEnd ?? M.heap, M.heap);
  /*
   * The heap stops short of the stack by a margin the MODEL sets. 64K is i386's; under dos16m the
   * stack's own floor is 0xF000, so 64K below it is below the heap's START -- every near malloc
   * failed and coreleft() had nothing to report. A 16-bit layout says heapMargin: 1K.
   */
  M.heapTop = M.mod.stackLimit - (M.mod.layout?.heapMargin ?? 64 * 1024);
}


function makeLibc(M) {
  const u8 = () => M.mod.u8;
  const dv = () => M.mod.dv;

  // A bump allocator with a free list good enough for programs that malloc and free in patterns.
  // Real code casts pointers to integers and relies on distinct allocations not overlapping, which
  // is the only property promised here.
  /*
   * WHICH BLOCKS ARE OURS is written in the block, not kept in a table: the 8-byte header in front of
   * each one holds its size and, after it, a tag made from its own address. free() trusts a pointer
   * only if the tag is there, and wipes it, so a pointer this allocator never gave out -- or gave out
   * and already took back -- is still left alone.
   *
   * It used to be a Map from address to size, and a Map is what made Lua's test suite slow: a
   * program that allocates and frees millions of small blocks churns a V8 hash table that keeps
   * deleted entries until it rebuilds itself, and in constructs.lua that table took 81% of the
   * time -- on the one line that re-inserted a recycled block. The tag costs one store.
   */
  const TAG = 0x9e3779b9;
  const tagOf = (addr) => (addr ^ TAG) >>> 0;
  const owned = (p) => p >= 8 && p < M.mod.size && dv().getUint32(p - 4, true) === tagOf(p);
  /*
   * AND A REAL FREE LIST, which the comment above used to promise and the code did not have: `free`
   * only forgot the block, so M.heapEnd never came down and nothing was ever reused. That is
   * invisible to a program that allocates once at startup and fatal to one that allocates per frame.
   * Jump 'n Bump's SDL 2 port converts a surface every flip and frees it immediately -- 400 KB a
   * frame, correctly returned -- and still ran the 64 MB heap out in about 150 frames. It showed up
   * in the browser and not in Node only because the Node probe stopped at 120.
   *
   * Buckets keyed by the ROUNDED size, and reuse only on an exact match. That is deliberately the
   * simple half of the problem: it serves the pattern that actually occurs -- the same allocation
   * made and released every frame -- and it cannot hand back a block that overlaps another, which
   * is the one property this allocator promises.
   */
  const freeBySize = new Map();   // rounded size -> [addr, ...]
  // The same pools of the small sizes, by size / 16: a program that allocates small nodes by the million
  // looks a pool up twice for each, and an array element costs less than a hash.
  const SMALL = 1024, smallPools = new Array(SMALL / 16 + 1).fill(undefined);
  const poolOf = (size) => (size <= SMALL ? smallPools[size >> 4] : freeBySize.get(size));
  const giveBack = (addr, size) => {
    let pool = poolOf(size);
    if (pool === undefined) { freeBySize.set(size, pool = []); if (size <= SMALL) smallPools[size >> 4] = pool; }
    pool.push(addr);
  };
  // `n` bytes and the header, in sixteens; past 2^31 the sum is no int
  const rounded = (n) => (n < 0x7fffffe0 ? (n + 23) & ~15 : Math.ceil((n + 8) / 16) * 16);
  // 16-bit layouts only: freed blocks by the address they END at, so a heap giving its top back can
  // keep going down through neighbours freed earlier (see free).
  const freedByEnd = new Map();   // end address -> addr
  /*
   * WHEN THE HEAP IS FULL, and only then, a freed block of another size serves: the smallest that is large enough, its
   * rest freed again; then the freed neighbours joined into one. Two arrays growing in turn (QuickJS's sort_bench)
   * leave every size they had behind them, and 10 MB of live data filled 256.
   */
  const fitFreed = (size) => {
    let best = 0;
    for (const [s, pool] of freeBySize) if (s >= size && pool.length && (!best || s < best)) best = s;
    if (!best) return 0;
    const addr = freeBySize.get(best).pop();
    freedByEnd.delete(addr - 8 + best);
    if (best > size) putFreed(addr + size, best - size);
    return addr;
  };
  const putFreed = (addr, size) => {
    dv().setUint32(addr - 8, size - 8, true); dv().setUint32(addr - 4, 0, true);
    giveBack(addr, size);
    if (M.mod.layout?.heapMargin !== undefined) freedByEnd.set(addr - 8 + size, addr);
  };
  const joinFreed = () => {
    const all = [...freeBySize].flatMap(([s, pool]) => pool.map((addr) => [addr, s])).sort((a, b) => a[0] - b[0]);
    freeBySize.clear(); smallPools.fill(undefined); freedByEnd.clear();
    for (let i = 0; i < all.length;) {
      let [addr, size] = all[i++];
      while (i < all.length && all[i][0] === addr + size) size += all[i++][1];
      if (addr - 8 + size === M.heapEnd) M.heapEnd = addr - 8;
      else putFreed(addr, size);
    }
  };

  const malloc = (n) => {
    // threads truly at once: one heap in shared memory, for every thread (threads.js sharedHeap)
    if (M.sharedHeap) return M.sharedHeap.malloc(n);
    n = (n | 0) >>> 0;
    /*
     * A request larger than the program's WHOLE memory fails as C says it does: NULL. No machine
     * of that size could have granted it, so a program that asks is a program that expects the
     * refusal -- MAME 0.34's readsamples, for a game with no samples, computes
     * `sizeof(header) + (0 - 1) * sizeof(sample)`, asks for the four gigabytes that makes, and
     * takes NULL to mean "no samples". Trapping there stopped Tomahawk 777 where a gcc build ran.
     *
     * Running out of room that DOES fit the image still traps, below: that is a build whose
     * `memory` is set too small, which is PRISM's fault and should be said, not handed to the
     * program as a condition it never met on the machine it was written for.
     */
    if (n > M.mod.size) return 0;
    if (n === 0) n = 1;
    const size = rounded(n), pool = poolOf(size), D = M.mod.dv;
    if (pool !== undefined && pool.length) {
      const addr = pool.pop();
      if (freedByEnd.size) freedByEnd.delete(addr - 8 + size);
      D.setUint32(addr - 8, n, true);
      D.setInt32(addr - 4, addr ^ TAG, true);
      return addr;
    }
    let addr = 0;
    if (M.heapEnd + size > M.heapTop) {
      addr = fitFreed(size) || (joinFreed(), M.heapEnd + size > M.heapTop ? fitFreed(size) : 0);
      if (!addr && M.heapEnd + size > M.heapTop) throw new Trap('out of memory in malloc');
    }
    if (!addr) { addr = M.heapEnd + 8; M.heapEnd += size; }
    dv().setUint32(addr - 8, n, true);
    dv().setUint32(addr - 4, tagOf(addr), true);
    return addr;
  };

  const free = (p) => {
    if (!p) return;
    if (M.sharedHeap) return M.sharedHeap.free(p);
    // Only a block this allocator handed out goes back on the list; anything else is left alone
    // rather than guessed at, because a wrong size here would hand out overlapping memory later.
    if (!owned(p)) return;
    const n = dv().getUint32(p - 8, true);
    dv().setUint32(p - 4, 0, true);
    const size = rounded(n);
    /*
     * Under a 16-bit layout the TOPMOST block goes back to the frontier, as Borland's heap gives it
     * back: coreleft() reports the space between the heap's top and the stack, and a program that
     * frees its last block and asks again must see it. i386 keeps its buckets exactly as before.
     */
    const sixteen = M.mod.layout?.heapMargin !== undefined;
    if (sixteen && p - 8 + size === M.heapEnd) {
      M.heapEnd -= size;
      // ...and every block freed earlier that now ends at the top comes back with it.
      while (freedByEnd.has(M.heapEnd)) {
        const q = freedByEnd.get(M.heapEnd);
        freedByEnd.delete(M.heapEnd);
        const qs = M.heapEnd - (q - 8);
        const qp = freeBySize.get(qs);
        qp.splice(qp.indexOf(q), 1);
        M.heapEnd = q - 8;
      }
      return;
    }
    giveBack(p, size);
    if (sixteen) freedByEnd.set(p - 8 + size, p);
  };

  /*
   * GROWING IN PLACE, as glibc does from its top chunk. Buckets reuse a block only at its exact
   * size, so a realloc that copied every time made a block grown one element at a time cost the SUM
   * of its sizes: Chocolate Doom's midifile.c ReadTrack reallocs per MIDI event, and E1M1's music
   * asked for some 360 MB of a 128 MB heap. A block whose rounding already has the room keeps its
   * address; so does the block at the heap's frontier, which simply moves the frontier.
   */
  const realloc = (p, n) => {
    if (!p) return malloc(n);
    const old = dv().getUint32(p - 8, true);
    if (n <= old) return p;
    if (!M.sharedHeap && owned(p)) {
      n = n >>> 0;
      const size = Math.ceil((old + 8) / 16) * 16, want = Math.ceil((n + 8) / 16) * 16;
      if (want === size || (p - 8 + size === M.heapEnd && p - 8 + want <= M.heapTop)) {
        if (want !== size) M.heapEnd = p - 8 + want;
        dv().setUint32(p - 8, n, true);
        return p;
      }
    }
    const q = malloc(n);
    M.copy(q, p, old);
    free(p);
    return q;
  };

  /*
   * Strings go four bytes at a time while a word holds no end: `ends` is never wrong about there being none, and a word
   * it stops at is read again by bytes. `words` is the last offset a word can be read at from both addresses.
   */
  const ends = (x) => ((x - 0x01010101) & ~x & 0x80808080) !== 0;
  const words = (a, b) => u8().length - 4 - (a > b ? a : b);
  const strlenAt = (p) => {
    const b = u8(), v = M.mod.dv, last = words(p, p);
    let n = 0;
    while (n <= last && !ends(v.getInt32(p + n, true))) n += 4;
    while (b[p + n]) n++;
    return n;
  };
  /** The shift that brings the lowest byte of `x` that is not 0 down. */
  const lowest = (x) => (31 - Math.clz32(x & -x)) & 24;
  /**
   * Two words that differ, in the bits `d`, or hold an end, marked in `e` as `ends` finds it (its lowest mark is never wrong):
   * the order of the first byte that differs, 0 when the end comes before it.
   */
  const order = (x, y, d, e) => {
    if (d === 0) return 0;
    const at = lowest(d);
    return e !== 0 && lowest(e) < at ? 0 : ((x >>> at) & 255) < ((y >>> at) & 255) ? -1 : 1;
  };
  const compare = (a, b, n) => {
    const v = M.mod.dv, last = Math.min(words(a, b), n - 4);
    let i = 0;
    for (; i <= last; i += 4) {
      const x = v.getInt32(a + i, true), y = v.getInt32(b + i, true), d = x ^ y, e = (x - 0x01010101) & ~x & 0x80808080;
      if ((d | e) !== 0) return order(x, y, d, e);
    }
    for (const m = u8(); i < n; i++) {
      const x = m[a + i], y = m[b + i];
      if (x !== y) return x < y ? -1 : 1;
      if (!x) return 0;
    }
    return 0;
  };
  // basename's and dirname's ".": rewritten at each answer, since the caller may write into it.
  let dotBuf = 0;
  const pathDot = () => { dotBuf ||= lib.malloc(2); u8()[dotBuf] = 46; u8()[dotBuf + 1] = 0; return dotBuf; };

  // strtok's static saved pointer. See strtok below for why it cannot live in a stack frame.
  let strtokSaved = 0;
  const passwdCopy = (p, pw, result) => {                  // the strings stay the runtime's own
    if (p) M.u8.copyWithin(pw, p, p + 28);
    M.mod.dv.setUint32(result, p ? pw : 0, true);
    return 0;
  };
  const allocatedText = (out, s) => {
    const bytes = bytesOf(s), p = M.rt.malloc(bytes.length + 1);
    M.u8.set(bytes, p);
    M.u8[p + bytes.length] = 0;
    M.mod.dv.setUint32(out, p, true);
    return bytes.length;
  };
  const eachIovec = (iov, n, io) => {
    let done = 0;
    for (let i = 0; i < (n | 0); i++) {
      const len = M.mod.dv.getUint32(iov + 8 * i + 4, true), r = len ? io(M.mod.dv.getUint32(iov + 8 * i, true), len) | 0 : 0;
      if (r < 0) return done || -1;
      done += r;
      if (r < len) break;
    }
    return done;
  };

  /*
   * rand() -- GLIBC'S generator, because for this project "deterministic" is not the same
   * requirement as "the same answer as the reference build".
   *
   * WHY IT WAS CHANGED, since the old ANSI sample LCG was perfectly deterministic. `rand()` is
   * implementation-defined, and PRISM's oracle is a native i386 gcc build, so anywhere a program's
   * output can depend on rand() the two builds must agree or the differential is measuring the C
   * library rather than the compiler. MAME 0.4 is where that stopped being theoretical:
   * `Z80_Reset` does `R.R = rand()` -- the Z80's refresh register, deliberately randomised -- and
   * Wizard of Wor reads it (`LD A,R`) to seed its OWN generator. One implementation-defined value
   * therefore reached the guest and decided, 266 frames later, whether a glyph was erased on frame
   * 267 or 269.
   *
   * The algorithm is glibc's TYPE_3 additive-feedback generator, from its specification: a table of
   * 31 int32 words, taps at 3 and 0, output the sum's top 31 bits.
   *
   *   seeding   r[0] = seed (0 becomes 1); r[i] = 16807 * r[i-1] mod 2^31-1, by Schrage's method so
   *             the product never needs more than 31 bits of precision
   *   warm-up   310 outputs discarded, which is 10 x the degree
   *   output    r[f] += r[r]; return (uint32)r[f] >> 1, then advance both taps cyclically
   *
   * The unseeded default is seed 1, so `rand()` with no `srand()` gives glibc's familiar first
   * value, 1804289383 -- and that number is how this was confirmed rather than assumed: MAME's
   * reported fetch count at frame 1 was 1804294666, i.e. that value plus the 5,283 instructions
   * since reset.
   */
  const RAND_DEG = 31, RAND_SEP = 3;
  let randTable = new Int32Array(RAND_DEG);
  let randF = RAND_SEP, randR = 0;

  function randAdvance() {
    randTable[randF] = (randTable[randF] + randTable[randR]) | 0;
    // The shift is on the UNSIGNED reinterpretation: `>>>` on a negative int32 is what glibc's
    // `(unsigned int)*fptr >> 1` does, and `>>` would sign-extend and halve the range.
    const out = randTable[randF] >>> 1;
    if (++randF >= RAND_DEG) randF = 0;
    if (++randR >= RAND_DEG) randR = 0;
    return out;
  }

  /*
   * DJGPP's libc keeps the 4.3BSD seeding, and a DJGPP environment (src/env/go32.js) says so through
   * M.randSeeding = 'bsd43': r[0] = seed as given, r[i] = 1103515245 * r[i-1] + 12345 wrapping at 32
   * bits, then the same 310 discarded outputs. The generator after that is glibc's word for word.
   * Transcribed from the libc linked into Jump 'n Bump's own jumpbump.exe (srandom at 0x139dc,
   * random at 0x13d04 once its DJP/LZO packing is undone), not from a manual.
   */
  function randSeed(seed) {
    let v = seed | 0;
    const bsd = M.randSeeding === 'bsd43';
    if (v === 0 && !bsd) v = 1;               // glibc maps a zero seed to 1
    randTable = new Int32Array(RAND_DEG);
    randTable[0] = v;
    for (let i = 1; i < RAND_DEG; i++) {
      if (bsd) { randTable[i] = (Math.imul(randTable[i - 1], 1103515245) + 12345) | 0; continue; }
      /*
       * r[i] = 16807 * r[i-1] mod 2147483647, by Schrage: the product is split so that neither half
       * exceeds 31 bits. Written with plain division rather than Math.imul because the intermediate
       * 16807 * lo reaches ~2.1e9, which is exact in a double and would wrap in an int32.
       */
      const prev = randTable[i - 1];
      const hi = Math.trunc(prev / 127773);
      const lo = prev % 127773;
      let word = 16807 * lo - 2836 * hi;
      if (word < 0) word += 2147483647;
      randTable[i] = word;
    }
    randF = RAND_SEP; randR = 0;
    for (let i = 0; i < 10 * RAND_DEG; i++) randAdvance();
  }

  randSeed(1);                                // the unseeded default, as glibc's is

  /*
   * The drand48 family, POSIX's 48-bit linear congruential generator: X = (0x5DEECE66D X + 0xB) mod
   * 2^48. glibc starts it at X = 0 when unseeded, srand48 sets X = seed << 16 | 0x330E, and drand48's
   * double is exactly X / 2^48 (it fills the mantissa with X's bits).
   */
  let rand48 = 0n;
  const rand48Next = () => (rand48 = (0x5DEECE66Dn * rand48 + 0xBn) & 0xFFFFFFFFFFFFn);

  /*
   * Does a handler of type `h` take an exception of type `e`? (15.3/3, by their mangled names:
   * PRISM throws no class objects.) The same type; or both pointers, the handler's to the same type
   * or to void, adding a const and never dropping one.
   */
  function ehMatches(h, e) {
    if (h === e) return true;
    // a class object: its class and its first bases, any of which a handler may name
    if (e.includes('|')) return e.split('|').includes(h);
    const hp = /^P(K?)(.+)$/.exec(h), ep = /^P(K?)(.+)$/.exec(e);
    if (!hp || !ep || (ep[1] && !hp[1])) return false;
    return hp[2] === ep[2] || (hp[2] === 'v' && !ep[2].startsWith('F'));
  }
  function ehTerminate(message) {
    if (M.rt.write) {
      const p = M.rt.malloc(message.length + 1);
      for (let i = 0; i < message.length; i++) M.u8[p + i] = message.charCodeAt(i);
      M.rt.write(2, p, message.length);
    } else console.error(message.trimEnd());
    M.rt.abort();
  }
  /** The Windows code of a fault JavaScript reports, or 0 for anything else. */
  function sehFault(e) {
    if (e instanceof RangeError) return /call stack/i.test(e.message) ? 0xc00000fd : /outside the bounds|out of bounds/i.test(e.message) ? 0xc0000005 : 0;
    return /^call through a non-function pointer/.test(e?.message ?? '') ? 0xc0000005 : 0;
  }
  function ehThrow(e) {
    const stack = M.ehStack ?? [];
    if (!stack.length) ehTerminate(`terminate called after throwing an instance of '${e.name}'\n`);
    const buf = stack.pop();
    (M.ehCaught ??= new Map()).set(buf, e);
    M.ehCurrent = e;
    M.rt.longjmp(buf, 1);
  }

  /*
   * The host's cryptographic bytes into guest memory. Filled in a private buffer and copied in: with a
   * display the guest memory is a SharedArrayBuffer, and browsers refuse getRandomValues on a view of
   * one ("must not be shared"); Node accepts it, so only a page saw the failure. 65536 bytes is the
   * most one call may ask for.
   */
  const entropyScratch = new Uint8Array(65536);
  const entropy = (buf, n) => {
    for (let o = 0; o < n; o += 65536) {
      const k = Math.min(65536, n - o), part = entropyScratch.subarray(0, k);
      globalThis.crypto.getRandomValues(part);
      M.u8.set(part, buf + o);
    }
  };
  const lib = {
    // --- stdio
    printf: (fmt, args) => { const s = format(M, fmt, args ?? []); M.write(s); return s.length; },
    puts: (p) => { M.write(M.cstr(p) + '\n'); return 1; },
    putchar: (c) => { M.write(String.fromCharCode(c & 0xff)); return c & 0xff; },
    fputs: (p, _stream) => { M.write(M.cstr(p)); return 1; },
    fputc: (c, _stream) => { M.write(String.fromCharCode(c & 0xff)); return c & 0xff; },
    /*
     * fprintf and vfprintf, for a program with no file layer at all.
     *
     * There is no FILE* to honour here -- nothing has defined one -- so everything goes to the
     * console, which is the only sink that exists. installStdio REPLACES both with versions that
     * route through its own writeByte, and it has to: this pair used to be the only implementation,
     * it discarded its stream argument (the parameter was named `_stream`), and Doom's
     * `fprintf(sndserver, "p%2.2x%2.2x%2.2x%2.2x\n", ...)` therefore printed its sound commands on
     * the console instead of sending them down the pipe. The sound server received nothing and mixed
     * silence, and the log LOOKED right because the commands were visible in it.
     */
    fprintf: (_stream, fmt, args) => { const s = format(M, fmt, args ?? []); M.write(s); return s.length; },

    /*
     * The `v` family: same formatter, arguments read from a va_list instead of a packed array. Quake
     * needs these badly — `Con_Printf`, `Sys_Error`, `Sys_Printf` and `va()` are all built on
     * vsprintf, and eleven of its functions failed to emit without them.
     */
    vprintf: (fmt, ap) => { const s = format(M, fmt, vaReader(M, ap)); M.write(s); return s.length; },
    vfprintf: (_stream, fmt, ap) => { const s = format(M, fmt, vaReader(M, ap)); M.write(s); return s.length; },
    vsprintf: (dst, fmt, ap) => {
      const s = format(M, fmt, vaReader(M, ap));
      const bytes = bytesOf(s);
      u8().set(bytes, dst); u8()[dst + bytes.length] = 0;
      return bytes.length;
    },
    vsnprintf: (dst, n, fmt, ap) => {
      const s = format(M, fmt, vaReader(M, ap));
      const bytes = bytesOf(s);
      const take = Math.max(0, Math.min(bytes.length, (n | 0) - 1));
      if (n | 0) { u8().set(bytes.subarray(0, take), dst); u8()[dst + take] = 0; }
      return bytes.length;
    },
    sprintf: (dst, fmt, args) => {
      const s = format(M, fmt, args ?? []);
      const bytes = bytesOf(s);
      u8().set(bytes, dst); u8()[dst + bytes.length] = 0;
      return bytes.length;
    },
    snprintf: (dst, n, fmt, args) => {
      const s = format(M, fmt, args ?? []);
      const bytes = bytesOf(s).subarray(0, Math.max(0, n - 1));
      u8().set(bytes, dst); u8()[dst + bytes.length] = 0;
      return s.length;
    },

    // --- stdlib
    malloc, free, realloc,
    calloc: (n, sz) => { const p = malloc(Math.imul(n, sz)); M.zero(p, Math.imul(n, sz)); return p; },
    exit: (code) => { throw new ExitCalled(code | 0); },
    // _exit skips the atexit handlers and stdio's flush, which exit and a return from main run
    // (M.leave). Quake II's signal handler calls _exit rather than exit, deliberately.
    _exit: (code) => { throw new ExitCalled(code | 0, true); },
    abort: () => { throw new Trap('abort() called'); },
    /*
     * The DOS string family. Not any one library's -- Watcom, Borland and DJGPP all ship them, and
     * MAME, Heretic and Hexen all call them -- so they belong in the runtime rather than beside the
     * shim that happened to need them first. They lived in src/env/allegro.js until Heretic, which
     * installs no Allegro, died on `stricmp is not a function` while opening its WAD.
     */
    stricmp: (a, b) => {
      const x = M.cstr(a).toLowerCase(), y = M.cstr(b).toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    },
    strnicmp: (a, b, n) => {
      const x = M.cstr(a).slice(0, n | 0).toLowerCase(), y = M.cstr(b).slice(0, n | 0).toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    },
    // In place, over the bytes already there, returning their own argument.
    strupr: (p) => { const s = M.cstr(p).toUpperCase(); for (let i = 0; i < s.length; i++) M.u8[p + i] = s.charCodeAt(i) & 0xff; return p; },
    strlwr: (p) => { const s = M.cstr(p).toLowerCase(); for (let i = 0; i < s.length; i++) M.u8[p + i] = s.charCodeAt(i) & 0xff; return p; },

    /*
     * Watcom `#pragma aux` intrinsics, DERIVED from the instruction sequences Heretic and Hexen
     * declare in DOOMDEF.H rather than guessed at from the names:
     *
     *   FixedMul   imul ebx ; shrd eax,edx,16          edx:eax = a*b signed, then the 64-bit pair
     *                                                  shifted right 16 into eax  ->  (a*b) >> 16
     *   FixedDiv2  cdq ; shld edx,eax,16 ; sal eax,16  edx:eax = a << 16 sign-extended,
     *              ; idiv ebx                          then divided by b  ->  (a << 16) / b
     *
     * These games DECLARE the two functions and never define them in C, so they resolve here. A
     * program that defines its own wins, because a definition beats a builtin -- which is what keeps
     * Doom on its own m_fixed.c versions.
     *
     * BigInt because both intermediates are genuinely 64-bit: `a*b` overflows int32 for any pair
     * whose product exceeds 2^31, which is most of them in a renderer.
     */
    FixedMul: (a, b) => Number(BigInt.asIntN(32, (BigInt(a | 0) * BigInt(b | 0)) >> 16n)),
    FixedDiv2: (a, b) => {
      if ((b | 0) === 0) return (a | 0) < 0 ? -2147483648 : 2147483647;   // idiv would trap; saturate
      return Number(BigInt.asIntN(32, (BigInt(a | 0) << 16n) / BigInt(b | 0)));
    },

    /*
     * atexit RECORDS rather than ignores, and leaving the program runs the list (compile.js leave):
     * a program that cleans up on the way out is entitled to have that happen. Quake's Sys_Shutdown
     * is registered this way.
     */
    atexit: (fn) => { (M.atexitList ??= []).push(fn >>> 0); return 0; },
    // C11's quick_exit: its own handlers, last registered first, then _exit -- no atexit list, no flush.
    at_quick_exit: (fn) => { (M.quickExitList ??= []).push(fn >>> 0); return 0; },
    quick_exit: (code) => {
      const list = M.quickExitList ?? [];
      while (list.length) M.icall(list.pop(), []);
      throw new ExitCalled(code | 0, true);
    },
    /*
     * iconv (<iconv.h>, POSIX) between the encodings this host knows: UTF-8, ISO-8859-1, ASCII and
     * UTF-16/UTF-32 of a stated byte order -- glibc's names and aliases for them. Any other name, and
     * a //TRANSLIT or //IGNORE suffix, is EINVAL at iconv_open: refused, not approximated. A character
     * the target cannot hold is EILSEQ, as glibc without //TRANSLIT answers; a truncated one at the end
     * of the input is EINVAL; no room is E2BIG. The pointers and counts advance past each whole
     * character converted, so a caller can resume where it stopped.
     */
    iconv_open: (to, from) => {
      const t = iconvCodec(M.cstr(to)), f = iconvCodec(M.cstr(from));
      if (!t || !f) { lib.__setErrno(22); return -1 >>> 0; }
      const h = (M.iconvNext = (M.iconvNext ?? 0) + 1) * 16;
      (M.iconvOpen ??= new Map()).set(h, { t, f });
      return h;
    },
    iconv_close: (cd) => {
      if (!M.iconvOpen?.delete(cd >>> 0)) { lib.__setErrno(9); return -1; }
      return 0;
    },
    iconv: (cd, inbuf, inleft, outbuf, outleft) => {
      const c = M.iconvOpen?.get(cd >>> 0);
      if (!c) { lib.__setErrno(9); return -1 >>> 0; }
      const dv = M.mod.dv;
      // A null input is a reset; these codecs keep no shift state, so there is nothing to emit.
      if (!inbuf || !dv.getUint32(inbuf, true)) return 0;
      let ip = dv.getUint32(inbuf, true), il = dv.getUint32(inleft, true);
      let op = dv.getUint32(outbuf, true), ol = dv.getUint32(outleft, true);
      let err = 0;
      while (il > 0) {
        const d = c.f.decode(M.u8, ip, il);
        if (d.err) { err = d.err; break; }
        const bytes = c.t.encode(d.cp);
        if (!bytes) { err = 84; break; }
        if (bytes.length > ol) { err = 7; break; }
        M.u8.set(bytes, op);
        ip += d.len; il -= d.len; op += bytes.length; ol -= bytes.length;
      }
      dv.setUint32(inbuf, ip, true); dv.setUint32(inleft, il, true);
      dv.setUint32(outbuf, op, true); dv.setUint32(outleft, ol, true);
      if (err) { lib.__setErrno(err); return -1 >>> 0; }
      return 0;
    },
    /*
     * getentropy (glibc 2.25, <unistd.h> and <sys/random.h>): at most 256 bytes, from the host's
     * cryptographic source; more is EINVAL -- what Debian 12's glibc 2.36 answers (gate-run), not the EIO its manual names.
     */
    getentropy: (buf, len) => {
      if ((len >>> 0) > 256) { lib.__setErrno(22); return -1; }
      entropy(buf, len >>> 0);
      return 0;
    },
    // getrandom (<sys/random.h>): the same source; it never blocks here, so the flags change nothing.
    getrandom: (buf, len, _flags) => { entropy(buf, len >>> 0); return len | 0; },
    /*
     * sbrk, over the same brk the guest malloc uses -- so a program that mixes them (Quake asks
     * sbrk(0) to find the heap top) sees one consistent heap rather than two.
     */
    /*
     * ONE frontier, shared with malloc.
     *
     * There were two: malloc bumped `heapEnd` and this bumped `heap`, both starting at the same
     * address -- so a working sbrk would have handed out bytes malloc had already given away. What
     * hid that was the limit check, which compared against `heapEnd` (malloc's frontier) instead of
     * `heapTop` (the ceiling), so sbrk could only ever extend into ground malloc had ALREADY taken
     * and refused everything else.
     *
     * Quake's DOS build is what exposed it. `dos_getmaxlockedmem` asks DPMI for the free memory, gets
     * 32 MB, and then walks DOWN in 64K steps until sbrk succeeds:
     *
     *     do { working_size -= 0x10000; working_memory = sbrk(working_size); }
     *     while (working_memory == (void *)-1);
     *
     * With sbrk failing at every size the loop ran the value negative, `malloc'd: -95124`, and the
     * game refused to start with "Only -0.1 megs of memory available" -- on a target with 509 MB
     * free. `-mem 16` made it start by skipping the question, which is why this looked like a
     * program option rather than a bug here.
     */
    sbrk: (delta) => {
      const prev = M.heapEnd;
      const d = delta | 0;
      if (d === 0) return prev;
      if (d > 0 && M.heapEnd + d > M.heapTop) return -1;
      M.heapEnd += d;
      if (M.heapEnd < M.heap) M.heapEnd = M.heap;     // never below the heap's base
      return prev;
    },

    atoi: (p) => (parseInt(M.cstr(p), 10) | 0) || 0,

    /*
     * itoa, which is not ISO C but is what DJGPP and MSVC both give a program -- Jump n Bump
     * formats its scores with it.
     *
     * The sign rule is the one that is easy to get wrong: it applies to base 10 ONLY. In every
     * other radix the value is treated as UNSIGNED, so itoa(-1, b, 16) is "ffffffff" and not
     * "-1". Returns the buffer, as the callers expect.
     */
    itoa: (value, buf, radix) => {
      const r = radix | 0;
      const v = r === 10 ? (value | 0) : (value >>> 0);
      const s = v.toString(r >= 2 && r <= 36 ? r : 10);
      for (let i = 0; i < s.length; i++) M.u8[buf + i] = s.charCodeAt(i);
      M.u8[buf + s.length] = 0;
      return buf;
    },

    /*
     * strtol / strtoul, and the part that is not optional is `endptr`: a program parses a list by
     * calling strtol in a loop and advancing over what it consumed, so a version that returns the
     * right number and the wrong end pointer loops for ever.
     *
     * base 0 means "guess from the prefix" -- 0x hex, leading 0 octal, otherwise decimal -- which is
     * why this cannot just be parseInt with a radix.
     */
    strtol: (p, endp, base) => {
      const r = M.rt.__strtoNum(p, endp, base | 0, true);
      return Math.max(-2147483648, Math.min(2147483647, r)) | 0;
    },
    strtoul: (p, endp, base) => M.rt.__strtoNum(p, endp, base | 0, false) >>> 0,
    // 64 bits need every digit: parsed as integers, not through a double (exact only to 2^53). Out of
    // range clamps to the limit and sets ERANGE, as C says.
    strtoll: (p, endp, base) => {
      const r = M.rt.__strtoBig(p, endp, base | 0);
      const lim = r.neg ? 1n << 63n : (1n << 63n) - 1n;
      if (r.mag > lim) { M.rt.__setErrno?.(34); return r.neg ? -(1n << 63n) : lim; }
      return r.neg ? -r.mag : r.mag;
    },
    strtoimax: (p, endp, base) => M.rt.strtoll(p, endp, base),
    strtoumax: (p, endp, base) => M.rt.strtoull(p, endp, base),
    strtoull: (p, endp, base) => {
      const r = M.rt.__strtoBig(p, endp, base | 0);
      if (r.mag > (1n << 64n) - 1n) { M.rt.__setErrno?.(34); return (1n << 64n) - 1n; }
      return BigInt.asUintN(64, r.neg ? -r.mag : r.mag);
    },
    __setErrno: (v) => { const e = M.mod.symbols?.get('errno'); if (e) M.mod.dv.setInt32(e.addr, v, true); },
    __strtoBig(p, endp, base) {
      const s = M.cstr(p);
      let i = 0;
      while (i < s.length && /\s/.test(s[i])) i++;
      let neg = false;
      if (s[i] === '+' || s[i] === '-') { neg = s[i] === '-'; i++; }
      if ((base === 0 || base === 16) && s[i] === '0' && /[xX]/.test(s[i + 1] ?? '') && /[0-9a-fA-F]/.test(s[i + 2] ?? '')) { i += 2; base = 16; }
      else if (base === 0) base = s[i] === '0' ? 8 : 10;
      const start = i;
      let mag = 0n;
      for (; i < s.length; i++) {
        const c = s[i].toLowerCase(), d = c >= '0' && c <= '9' ? c.charCodeAt(0) - 48 : c >= 'a' && c <= 'z' ? c.charCodeAt(0) - 87 : 99;
        if (d >= base) break;
        mag = mag * BigInt(base) + BigInt(d);
      }
      if (endp) M.mod.dv.setInt32(endp, i === start ? p : p + i, true);
      return { neg, mag };
    },
 finite: (x) => +Number.isFinite(x), isnan: (x) => +Number.isNaN(x), isinf: (x) => (x === Infinity ? 1 : x === -Infinity ? -1 : 0),
    cosh: Math.cosh, modf: (x, ip) => { const i = Number.isFinite(x) ? Math.trunc(x) : x; M.mod.dv.setFloat64(ip, i, true); return Number.isFinite(x) ? x - i : (Number.isNaN(x) ? x : 0 * x); },
    sinh: Math.sinh, tanh: Math.tanh, hypot: (x, y) => Math.hypot(x, y),
    __strtoNum(p, endp, base, signed) {
      const s = M.cstr(p);
      let i = 0;
      while (i < s.length && /\s/.test(s[i])) i++;
      let sign = 1;
      if (s[i] === '+' || s[i] === '-') { if (s[i] === '-') sign = -1; i++; }
      /*
       * The base prefix, and the trap is that a lone "0" is a COMPLETE octal constant.
       *
       * Consuming the leading zero as a prefix and then looking for digits made strtol("0", &end, 0)
       * report no conversion at all, leaving `end` at the start -- which is exactly the check every
       * caller makes. Hexen's SC_GetNumber does `strtol(s, &stopper, 0); if (*stopper != 0) error`
       * and refused its own SNDINFO script at the first zero.
       *
       * So the zero is never consumed as a prefix: base 8 is selected and the digit loop takes it.
       * "0x" not followed by a hex digit is likewise the number 0 with `end` at the 'x'.
       */
      const isHexDigit = (c) => c !== undefined && /[0-9a-fA-F]/.test(c);
      let b = base;
      if ((b === 0 || b === 16) && s[i] === '0' && (s[i + 1] === 'x' || s[i + 1] === 'X')
          && isHexDigit(s[i + 2])) { b = 16; i += 2; }
      else if (b === 0 && s[i] === '0') b = 8;
      else if (b === 0) b = 10;
      const digits = '0123456789abcdefghijklmnopqrstuvwxyz'.slice(0, b);
      const start = i;
      let v = 0;
      while (i < s.length) {
        const d = digits.indexOf(s[i].toLowerCase());
        if (d < 0) break;
        v = v * b + d;
        i++;
      }
      // No digits at all: the end pointer goes back to the ORIGINAL string, not past the sign.
      if (endp) M.storePtr(endp, p + (i === start ? 0 : i));
      return i === start ? 0 : sign * v;
    },
    atol: (p) => (parseInt(M.cstr(p), 10) | 0) || 0,
    labs: (v) => Math.abs(v | 0) | 0,
    /*
     * qsort, and the reason it is not two lines: the comparator is the GUEST's, so every comparison
     * is an indirect call back into compiled code, and the elements are bytes in the heap rather than
     * JS values.
     *
     * Sorting an index array and then permuting is what keeps this honest -- swapping through a
     * scratch buffer as the C would means moving `size` bytes per swap, and JS's own sort gives no
     * access to the swap. The comparator sees the real addresses either way, which is what a caller
     * that compares pointers-into-the-struct depends on.
     */
    qsort: (base, n, size, cmp) => {
      n = n >>> 0; size = size >>> 0;
      if (n < 2 || size === 0) return;
      const idx = Array.from({ length: n }, (_, i) => i);
      idx.sort((a, b) => M.icall(cmp, [base + a * size, base + b * size]) | 0);
      const tmp = M.u8.slice(base, base + n * size);
      for (let i = 0; i < n; i++) M.u8.set(tmp.subarray(idx[i] * size, (idx[i] + 1) * size), base + i * size);
    },
    /** bsearch: the comparator is called as C's is, (key, element), and the first match found returned. */
    bsearch: (key, base, n, size, cmp) => {
      let lo = 0, hi = (n >>> 0) - 1;
      size >>>= 0;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const at = base + mid * size;
        const c = M.icall(cmp, [key, at]) | 0;
        if (c === 0) return at;
        if (c < 0) hi = mid - 1; else lo = mid + 1;
      }
      return 0;
    },
    abs: (v) => Math.abs(v | 0) | 0,

    // --- string
    strlen: (p) => strlenAt(p) | 0,
    strnlen: (p, max) => { max >>>= 0; let n = 0; while (n < max && M.u8[p + n]) n++; return n; },
    strcpy: (d, s) => {
      const b = u8(), v = M.mod.dv, last = d > s && d - s < 4 ? -1 : words(d, s);
      let i = 0, c;
      for (; i <= last; i += 4) { const x = v.getInt32(s + i, true); if (ends(x)) break; v.setInt32(d + i, x, true); }
      while ((c = b[s + i])) b[d + i++] = c;
      b[d + i] = 0;
      return d;
    },
    strncpy: (d, s, n) => {
      let i = 0;
      for (; i < n && u8()[s + i]; i++) u8()[d + i] = u8()[s + i];
      for (; i < n; i++) u8()[d + i] = 0;
      return d;
    },
    strcat: (d, s) => { const e = d + strlenAt(d); lib.strcpy(e, s); return d; },
    strcmp: (a, b) => compare(a, b, Infinity),
    strncmp: (a, b, n) => compare(a, b, n >>> 0),   // a size_t: -1 is no limit
    strchr: (p, c) => {
      c &= 0xff;
      const m = u8(), v = M.mod.dv, last = words(p, p), all = Math.imul(c, 0x01010101);
      for (; p <= last; p += 4) { const x = v.getInt32(p, true); if (ends(x) || ends(x ^ all)) break; }
      for (; ; p++) { const x = m[p]; if (x === c) return p; if (!x) return 0; }   // past the end of memory there is none
    },

    /*
     * <wchar.h>, for i386 SysV's 4-byte wchar_t (Linux, DJGPP), in glibc's C locale: its charset is
     * ASCII, so a byte from 0x80 up is no character (btowc WEOF, mbrtowc -1 with EILSEQ) and the
     * conversion state never holds anything. Measured against glibc in the i386 oracle.
     */
    /*
     * glibc's reentrant ecvt/fcvt (STLport's num_put_float.cpp formats every float through them).
     * fcvt_r is %.*f -- at most 17 places -- with the point taken out and, below 1, the leading
     * zeros, which *decpt counts instead; ecvt_r first brings the value into [1, 10) by multiplying
     * or dividing by powers of ten IN DOUBLE, which is why ecvt_r(1/3, 17) gives ...330 and not the
     * exact ...331. Both measured against glibc in the i386 oracle (0, -0, ties, tiny, inf): equal,
     * except from about 1e23 up, where i386 glibc's scaling loop runs in x87 extended precision and
     * stops one power of ten apart (1e300: decpt 301 there, digits 99999999999999982 here at 17).
     */
    fcvt_r: (v, nd, decpt, sign, buf, len) => {
      const dv = M.mod.dv;
      nd |= 0; len >>>= 0;
      if (!buf) { lib.__setErrno(22); return -1; }
      let left = 0;
      if (Number.isFinite(v)) {
        dv.setInt32(sign, (v < 0 || Object.is(v, -0)) ? 1 : 0, true);
        v = Math.abs(v);
        while (nd < 0) { const nv = v * 0.1; if (nv < 1) { nd = 0; break; } v = nv; left++; nd++; }
      } else dv.setInt32(sign, 0, true);
      const s = fixed(v, Math.min(nd, 17));
      const put = (t) => { for (let k = 0; k < t.length; k++) u8()[buf + k] = t.charCodeAt(k); u8()[buf + t.length] = 0; };
      if (s.length >= len) { if (len) put(s.slice(0, len - 1)); return -1; }
      let i = 0;
      while (i < s.length && s[i] >= '0' && s[i] <= '9') i++;
      let pt = i, out = s;
      if (i > 0 && i < s.length) {
        let j = i + 1;
        while (j < s.length && !(s[j] >= '0' && s[j] <= '9')) j++;
        if (pt === 1 && s[0] === '0' && v !== 0) { pt--; while (j < s.length && s[j] === '0') { pt--; j++; } }
        out = s.slice(0, Math.max(pt, 0)) + s.slice(j);
      }
      if (i > 0 && left) { pt += left; while (left-- > 0 && out.length < len - 1) out += '0'; }
      dv.setInt32(decpt, pt, true);
      put(out);
      return 0;
    },
    ecvt_r: (v, nd, decpt, sign, buf, len) => {
      nd |= 0;
      let exponent = 0;
      if (Number.isFinite(v) && v !== 0) {
        let d = Math.abs(v), f = 1;
        if (d < 1e-307) { v /= 1e-307; d = Math.abs(v); exponent = -307; }
        if (d < 1) { do { f *= 10; exponent--; } while (d * f < 1); v *= f; }
        else if (d >= 10) { do { f *= 10; exponent++; } while (d >= f * 10); v /= f; }
      }
      if (nd <= 0 && (len >>> 0) > 0) {
        u8()[buf] = 0;
        M.mod.dv.setInt32(decpt, 1, true);
        M.mod.dv.setInt32(sign, Number.isFinite(v) && (v < 0 || Object.is(v, -0)) ? 1 : 0, true);
      } else if (lib.fcvt_r(v, Math.min(nd, 17) - 1, decpt, sign, buf, len)) return -1;
      M.mod.dv.setInt32(decpt, M.mod.dv.getInt32(decpt, true) + exponent, true);
      return 0;
    },
    // long double is a double wherever PRISM compiles one (compile.longDouble 64).
    qfcvt_r: (v, nd, decpt, sign, buf, len) => lib.fcvt_r(v, nd, decpt, sign, buf, len),
    qecvt_r: (v, nd, decpt, sign, buf, len) => lib.ecvt_r(v, nd, decpt, sign, buf, len),
    wcslen: (p) => { let n = 0; while (M.mod.dv.getInt32(p + 4 * n, true) !== 0) n++; return n; },
    wcscmp: (a, b) => lib.wcsncmp(a, b, 0x7fffffff),
    wcsncmp: (a, b, n) => {
      const dv = M.mod.dv;
      for (let i = 0; i < n; i++) {
        const x = dv.getInt32(a + 4 * i, true), y = dv.getInt32(b + 4 * i, true);
        if (x !== y) return x < y ? -1 : 1;
        if (x === 0) return 0;
      }
      return 0;
    },
    wcscpy: (d, s) => { const n = lib.wcslen(s); M.blockCopy(d, s, 4 * (n + 1)); return d; },
    wcsncpy: (d, s, n) => {
      const dv = M.mod.dv;
      let i = 0;
      for (; i < n; i++) { const c = dv.getInt32(s + 4 * i, true); dv.setInt32(d + 4 * i, c, true); if (c === 0) break; }
      for (; i < n; i++) dv.setInt32(d + 4 * i, 0, true);
      return d;
    },
    // The C locale collates by code: the transformed string is the string.
    wcsxfrm: (d, s, n) => { const len = lib.wcslen(s); if (len < n) M.blockCopy(d, s, 4 * (len + 1)); return len; },
    wmemcpy: (d, s, n) => { M.blockCopy(d, s, 4 * n); return d; },
    wmemmove: (d, s, n) => { M.blockCopy(d, s, 4 * n); return d; },
    wmemset: (d, c, n) => { for (let i = 0; i < n; i++) M.mod.dv.setInt32(d + 4 * i, c, true); return d; },
    wmemcmp: (a, b, n) => {
      const dv = M.mod.dv;
      for (let i = 0; i < n; i++) { const x = dv.getInt32(a + 4 * i, true), y = dv.getInt32(b + 4 * i, true); if (x !== y) return x < y ? -1 : 1; }
      return 0;
    },
    wmemchr: (p, c, n) => { for (let i = 0; i < n; i++) if (M.mod.dv.getInt32(p + 4 * i, true) === (c | 0)) return p + 4 * i; return 0; },
    wcschr: (p, c) => {
      for (let i = 0; ; i++) { const x = M.mod.dv.getInt32(p + 4 * i, true); if (x === (c | 0)) return p + 4 * i; if (x === 0) return 0; }
    },
    btowc: (c) => ((c | 0) >= 0 && (c | 0) < 0x80 ? c | 0 : -1),
    wctob: (c) => ((c | 0) >= 0 && (c | 0) < 0x80 ? c | 0 : -1),
    mbsinit: () => 1,
    mbrtowc: (pwc, s, n) => {
      if (!s) return 0;
      if ((n >>> 0) === 0) return -2 >>> 0;
      const b = u8()[s];
      if (b >= 0x80) { lib.__setErrno(84); return -1 >>> 0; }
      if (pwc) M.mod.dv.setInt32(pwc, b, true);
      return b === 0 ? 0 : 1;
    },
    mbrlen: (s, n, ps) => lib.mbrtowc(0, s, n, ps),
    wcrtomb: (s, wc) => {
      if (!s) return 1;
      if ((wc | 0) < 0 || (wc | 0) >= 0x80) { lib.__setErrno(84); return -1 >>> 0; }
      u8()[s] = wc;
      return 1;
    },

    // The single-threaded program's mutexes (see compile.js): glibc's libc stubs, which succeed and do nothing.
    pthread_mutex_init: () => 0, pthread_mutex_destroy: () => 0, pthread_mutex_lock: () => 0,
    pthread_mutex_trylock: () => 0, pthread_mutex_unlock: () => 0,
    // One process: its priority is whatever it asks (0 to start), and no limit applies (RLIM_INFINITY).
    getpriority: () => (M.__nice ?? 0),
    setpriority: (_w, _who, p) => { M.__nice = p | 0; return 0; },
    getrlimit: (_r, p) => { M.mod.dv.setUint32(p, 0xffffffff, true); M.mod.dv.setUint32(p + 4, 0xffffffff, true); return 0; },
    setrlimit: () => 0,
    strcoll: (a, b) => lib.strcmp(a, b),
    strxfrm: (d, s, n) => { const len = lib.strlen(s); if (n >>> 0) { const k = Math.min(len, (n >>> 0) - 1); u8().copyWithin(d, s, s + k); u8()[d + k] = 0; } return len; },
    towupper: (c) => (c >= 97 && c <= 122 ? c - 32 : c), towlower: (c) => (c >= 65 && c <= 90 ? c + 32 : c),
    strncat: (d, s, n) => {
      const e = d + strlenAt(d);
      let i = 0;
      for (; i < n && u8()[s + i]; i++) u8()[e + i] = u8()[s + i];
      u8()[e + i] = 0;                        // ALWAYS terminated -- unlike strncpy, which is not
      return d;
    },
    /** The first character of `s` that appears in `accept`, or NULL -- not the first `accept`. */
    /*
     * strtod, with a working endptr -- which is the whole point of it. Lua's number parser calls it
     * and then checks how far it got, so a version that consumed the string silently would turn
     * "10 apples" into the number ten instead of a syntax error.
     *
     * JavaScript's own parseFloat accepts exactly C's decimal syntax minus the hexadecimal form,
     * which C99 added and Lua does use ("0x10" is 16). So the hex case is matched first.
     */
    strtod: (p, endp) => {
      let i = 0;
      // Leading whitespace, which strtod skips: space, \t, \n, \v, \f, \r.
      while ([32, 9, 10, 11, 12, 13].includes(u8()[p + i])) i++;
      const text = M.cstr(p + i);
      let m = /^[+-]?0[xX][0-9a-fA-F]*(\.[0-9a-fA-F]*)?([pP][+-]?\d+)?/.exec(text);
      let value, used;
      if (m && /[0-9a-fA-F]/.test(m[0].replace(/^[+-]?0[xX]/, ''))) {
        value = parseHexFloat(m[0]);
        used = m[0].length;
      } else {
        m = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(text);
        if (!m) { if (endp) M.storePtr(endp, p); return 0; }
        value = parseFloat(m[0]);
        used = m[0].length;
      }
      if (endp) M.storePtr(endp, p + i + used);
      return value;
    },
    strtof: (p, endp) => Math.fround(lib.strtod(p, endp)),

    /** The C locale's own lconv, in guest memory, filled once. */
    localeconv: () => {
      if (!M.__lconv) {
        const SIZE = 10 * M.abi.ptr + 14;
        M.__lconv = M.rt.malloc(SIZE);
        M.u8.fill(127, M.__lconv, M.__lconv + SIZE);     // the numeric members: CHAR_MAX, "not available"
        const dot = M.mod.intern([0x2e, 0]);          // "."
        const empty = M.mod.intern([0]);
        M.storePtr(M.__lconv, dot);                   // decimal_point
        for (let f = 1; f < 10; f++) M.storePtr(M.__lconv + f * M.abi.ptr, empty);
      }
      return M.__lconv;
    },
    /*
     * setlocale, answering only for the locales that exist here.
     *
     * It used to return "C" whatever it was asked for, which is not a simplification but a false
     * claim: a program that asks for pt_BR and is told yes then expects a comma for its decimal
     * point. Lua's literals.lua does exactly that -- `if os.setlocale("pt_BR") then` guards a block
     * asserting `tonumber("3,4") == 3.4` -- and the block ran. A real libc returns NULL for a locale
     * that is not installed, which is both the truth and what makes the guard work.
     *
     * NULL for the query form is deliberate too: a caller asking "what locale am I in" gets "C".
     */
    setlocale: (_cat, namePtr) => {
      const name = namePtr === 0 ? null : M.cstr(namePtr);
      if (name === null || name === '' || name === 'C' || name === 'POSIX') {
        return M.mod.intern([0x43, 0]);                // "C"
      }
      return 0;
    },

    /*
     * mktime and difftime over the same epoch the rest of the clock uses. strftime handles the
     * conversions Lua's os.date asks for and REFUSES the rest by name rather than dropping them,
     * because a silently missing field in a formatted date is the kind of wrong that travels.
     */
    mktime: (tmPtr) => {
      tmIsI386(M, 'mktime');
      const d = M.mod.dv, g = (o) => d.getInt32(tmPtr + o * 4, true);
      // The fields are LOCAL time (localtime's inverse): their UTC reading, less the offset in force then.
      const ms = Date.UTC(g(5) + 1900, g(4), g(3), g(2), g(1), g(0));
      const at = Math.floor(ms / 1000), off = M.zoneAt(at - M.zoneAt(at).off).off;
      /*
       * mktime WRITES the struct as well as reading it (C99 7.23.2.3): out-of-range fields are
       * normalised and tm_wday/tm_yday are filled in, whatever they held. Lua's os.time relies on
       * it -- it copies the normalised struct back into the table it was given -- so returning the
       * time alone left the caller's wday and yday as whatever the stack held before.
       */
      const t = new Date(ms);
      const y = t.getUTCFullYear();
      const yday = (Date.UTC(y, t.getUTCMonth(), t.getUTCDate()) - Date.UTC(y, 0, 1)) / 86400000;
      const f = [t.getUTCSeconds(), t.getUTCMinutes(), t.getUTCHours(), t.getUTCDate(), t.getUTCMonth(),
        y - 1900, t.getUTCDay(), yday, M.zoneAt(at - off).dst ? 1 : 0];
      for (let i = 0; i < 9; i++) d.setInt32(tmPtr + i * 4, f[i] | 0, true);
      return (at - off) | 0;
    },
    difftime: (a, b) => (a | 0) - (b | 0),
    /*
     * asctime, in the exact form the C standard writes it out as code (7.23.3.1):
     * "%.3s %.3s%3d %.2d:%.2d:%.2d %d\n", into one static buffer that the next call overwrites.
     */
    asctime: (tmPtr) => {
      const dv = M.mod.dv, g = (k) => dv.getInt32(tmPtr + 4 * k, true);
      const DAY = 'SunMonTueWedThuFriSat', MON = 'JanFebMarAprMayJunJulAugSepOctNovDec';
      const two = (n) => String(n).padStart(2, '0');
      const text = `${DAY.substr(3 * g(6), 3)} ${MON.substr(3 * g(4), 3)}${String(g(3)).padStart(3)} ${two(g(2))}:${two(g(1))}:${two(g(0))} ${1900 + g(5)}\n`;
      M.asctimeBuf ??= M.rt.malloc(64);
      for (let i = 0; i < text.length; i++) M.u8[M.asctimeBuf + i] = text.charCodeAt(i);
      M.u8[M.asctimeBuf + text.length] = 0;
      return M.asctimeBuf;
    },
    strftime: (dst, max, fmt, tmPtr) => {
      tmIsI386(M, 'strftime');
      const d = M.mod.dv, g = (o) => d.getInt32(tmPtr + o * 4, true), tz = M.envTZ();
      const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const MONS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
                    'September', 'October', 'November', 'December'];
      const day = DAYS[g(6)] ?? '?', month = MONS[g(4)] ?? '?', year = g(5) + 1900, hour12 = g(2) % 12 || 12;
      /** The ISO 8601 year and week: a week belongs to the year its Thursday is in. */
      const iso = () => {
        const wday = (g(6) + 6) % 7;                                     // Monday is 0
        const length = (y) => (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / 864e5;
        let y = year, thursday = g(7) - wday + 3;
        if (thursday < 0) thursday += length(--y); else if (thursday >= length(y)) thursday -= length(y++);
        return { y, week: Math.floor(thursday / 7) + 1 };
      };
      // Each conversion is [value, width] for a number (and ' ' when padded with spaces), or text.
      const conv = (c) => {
        switch (c) {
          case 'Y': return [year, 1];
          case 'C': return [Math.floor(year / 100), 2];
          case 'y': return [((year % 100) + 100) % 100, 2];
          case 'm': return [g(4) + 1, 2];
          case 'd': return [g(3), 2];
          case 'e': return [g(3), 2, ' '];
          case 'H': return [g(2), 2];
          case 'k': return [g(2), 2, ' '];
          case 'I': return [hour12, 2];
          case 'l': return [hour12, 2, ' '];
          case 'M': return [g(1), 2];
          case 'S': return [g(0), 2];
          case 'j': return [g(7) + 1, 3];
          case 'u': return [g(6) || 7, 1];
          case 'w': return [g(6), 1];
          case 'U': return [Math.floor((g(7) - g(6) + 7) / 7), 2];
          case 'W': return [Math.floor((g(7) - (g(6) + 6) % 7 + 7) / 7), 2];
          case 'V': return [iso().week, 2];
          case 'G': return [iso().y, 1];
          case 'g': return [((iso().y % 100) + 100) % 100, 2];
          case 's': { M.__tmCopy ??= M.rt.malloc(44); M.u8.copyWithin(M.__tmCopy, tmPtr, tmPtr + 44); return String(M.rt.mktime(M.__tmCopy)); }      // text, as glibc pads it: %012s of -86400 is 000000-86400
          case 'a': return day.slice(0, 3);
          case 'A': return day;
          case 'b': case 'h': return month.slice(0, 3);
          case 'B': return month;
          case 'p': return g(2) < 12 ? 'AM' : 'PM';
          case 'P': return g(2) < 12 ? 'am' : 'pm';
          case 'c': return expand('%a %b %e %H:%M:%S %Y');
          case 'D': case 'x': return expand('%m/%d/%y');
          case 'F': return expand('%Y-%m-%d');
          case 'R': return expand('%H:%M');
          case 'T': case 'X': return expand('%H:%M:%S');
          case 'r': return expand('%I:%M:%S %p');
          case 'n': return '\n';
          case 't': return '\t';
          case 'Z': return tz !== null ? tzName(tz, g(8) > 0) : M.tzName(g(8) > 0);     // tm_isdst, the struct's ninth int
          case 'z': {                                                    // tm_gmtoff, its tenth, or nothing when the time's zone is unknown
            if (g(8) < 0) return '';
            const min = Math.trunc(Math.abs(g(9)) / 60);
            return `${g(9) < 0 ? '-' : '+'}${String(Math.floor(min / 60) * 100 + (min % 60)).padStart(4, '0')}`;
          }
          case '%': return '%';
          default: return null;
        }
      };
      // glibc's flags (_ spaces, 0 zeros, - no padding, ^ capitals, # the other case), a width, and the E and O of other locales.
      const expand = (text) => text.replace(/%([_0^#-]*)(\d*)([EO]?)([^])/g, (all, flags, width, _mod, c) => {
        const v = conv(c);
        if (v === null) return all;
        const pad = /[_0-]/.exec(flags.replace(/[\^#]/g, '').slice(-1))?.[0];
        let s;
        if (Array.isArray(v)) {
          const fill = pad === '_' ? ' ' : pad === '0' ? '0' : v[2] ?? '0', want = pad === '-' ? 0 : Math.max(v[1], +width || 0);
          const digits = String(Math.abs(v[0])), sign = v[0] < 0 ? '-' : '';
          s = fill === ' ' ? (sign + digits).padStart(want) : sign + digits.padStart(want - sign.length, '0');
        } else s = pad === '-' ? v : v.padStart(+width || 0, pad === '0' ? '0' : ' ');
        if (flags.includes('#')) return c === 'Z' || c === 'p' ? s.toLowerCase() : s.toUpperCase();
        return flags.includes('^') ? s.toUpperCase() : s;
      });
      const out = expand(M.cstr(fmt));
      const bytes = [...new TextEncoder().encode(out)];
      if (bytes.length + 1 > (max >>> 0)) return 0;   // strftime's own failure answer
      M.u8.set(bytes, dst);
      M.u8[dst + bytes.length] = 0;
      return bytes.length;
    },

    strpbrk: (s, accept) => {
      for (let i = 0; u8()[s + i]; i++) {
        for (let j = 0; u8()[accept + j]; j++) if (u8()[s + i] === u8()[accept + j]) return s + i;
      }
      return 0;
    },
    strdup: (s) => {
      const n = strlenAt(s) + 1;
      const p = lib.malloc(n);
      if (p) M.u8.copyWithin(p, s, s + n);
      return p;
    },
    strndup: (s, max) => {
      let n = 0;
      while (n < (max >>> 0) && u8()[s + n]) n++;
      const p = lib.malloc(n + 1);
      if (p) { M.u8.copyWithin(p, s, s + n); u8()[p + n] = 0; }
      return p;
    },
    /*
     * POSIX basename and dirname (XPG, as <libgen.h> declares them): trailing slashes are cut in the
     * caller's string, and an empty or NULL path, or one with no slash for dirname, answers "." --
     * from a buffer of the runtime's, which POSIX allows to be overwritten by the next call.
     */
    basename: (p) => {
      if (!p || !u8()[p]) return pathDot();
      let end = p + strlenAt(p);
      while (end > p + 1 && u8()[end - 1] === 47) u8()[--end] = 0;
      let b = end;
      while (b > p && u8()[b - 1] !== 47) b--;
      return b;
    },
    dirname: (p) => {
      if (!p || !u8()[p]) return pathDot();
      let end = p + strlenAt(p);
      while (end > p + 1 && u8()[end - 1] === 47) end--;
      while (end > p && u8()[end - 1] !== 47) end--;
      if (end === p) return pathDot();
      while (end > p + 1 && u8()[end - 1] === 47) end--;
      u8()[end] = 0;
      return p;
    },
    /*
     * strtok, with its state: the standard says the saved pointer is static, and a caller relies on
     * it -- `strtok(s, d)` then `strtok(NULL, d)` until it returns NULL. Quake II's Cmd_TokenizeString
     * and its config parsing both walk a buffer that way, so the state has to persist across calls
     * and cannot live on a JS stack frame.
     */
    strtok_r: (s, delim, save) => {
      const sv = strtokSaved;
      strtokSaved = dv().getUint32(save, true);
      const r = M.rt.strtok(s, delim);
      dv().setUint32(save, strtokSaved, true);
      strtokSaved = sv;
      return r;
    },
    llabs: (v) => BigInt.asIntN(64, v < 0n ? -v : v),
    nextafter: (x, y) => {
      if (x !== x || y !== y) return NaN;
      if (x === y) return y;
      if (x === 0) return y > 0 ? 5e-324 : -5e-324;
      nextBits.setFloat64(0, x);
      nextBits.setBigInt64(0, nextBits.getBigInt64(0) + (y > x === x > 0 ? 1n : -1n));
      return nextBits.getFloat64(0);
    },
    getdtablesize: () => 1024,
    gettid: () => M.rt.getpid(),                           // a process's first thread has its process's number
    reallocarray: (p, n, size) => {
      if ((n >>> 0) * (size >>> 0) > 0xffffffff) { M.rt.__setErrno(12); return 0; }
      return M.rt.realloc(p, (n >>> 0) * (size >>> 0));
    },
    getpwuid_r: (uid, pw, _buf, _size, result) => passwdCopy(M.rt.getpwuid(uid), pw, result),
    getpwnam_r: (name, pw, _buf, _size, result) => passwdCopy(M.rt.getpwnam(name), pw, result),
    initgroups: () => 0,
    isascii: (c) => ((c & ~127) === 0 ? 1 : 0),
    asctime_r: (tm, buf) => M.rt.strcpy(buf, M.rt.asctime(tm)),
    ctime_r: (tp, buf) => M.rt.strcpy(buf, M.rt.ctime(tp)),
    // The effective user is the real one here.
    eaccess: (path, mode) => M.rt.access(path, mode),
    strerror_r: (e) => M.rt.strerror(e),
    vasprintf: (out, fmt, ap) => allocatedText(out, format(M, fmt, vaReader(M, ap))),
    asprintf: (out, fmt, args) => allocatedText(out, format(M, fmt, args ?? [])),
    creat: (name, mode) => M.rt.open(name, 0o1101, [mode]),  // O_WRONLY | O_CREAT | O_TRUNC
    // One transfer a piece: a pipe or a file takes them all, and a short one ends it, as the kernel's does.
    writev: (fd, iov, n) => eachIovec(iov, n, (p, len) => M.rt.write(fd, p, len)),
    readv: (fd, iov, n) => eachIovec(iov, n, (p, len) => M.rt.read(fd, p, len)),
    scandir: (path, list, filter, compar) => {
      const d = M.rt.opendir(path);
      if (!d) return -1;
      const size = DIRENT_BYTES, out = [];
      for (let e; (e = M.rt.readdir(d));) {
        if (filter && !M.icall(filter, [e])) continue;
        const p = M.rt.malloc(size);
        M.u8.copyWithin(p, e, e + size);
        out.push(p);
      }
      M.rt.closedir(d);
      const arr = M.rt.malloc(Math.max(4, 4 * out.length));
      out.forEach((p, i) => M.mod.dv.setUint32(arr + 4 * i, p, true));
      if (compar) M.rt.qsort(arr, out.length, 4, compar);
      M.mod.dv.setUint32(list, arr, true);
      return out.length;
    },
    alphasort: (a, b) => M.rt.strcmp(M.mod.dv.getUint32(a, true), M.mod.dv.getUint32(b, true)),   // d_name is first
    explicit_bzero: (p, n) => { M.rt.memset(p, 0, n); },
    bzero: (p, n) => { M.rt.memset(p, 0, n); },
    mblen: (s, n) => (!s ? 0 : !n ? -1 : u8()[s] ? 1 : 0),                  // the C locale: a byte a character
    openlog: () => {}, closelog: () => {}, syslog: () => {}, setlogmask: () => 0xff,
    inet_ntop: (family, addr, buf, size) => {
      const b = M.u8.slice(addr, addr + (family === 10 ? 16 : 4));
      const s = family === 2 ? b.join('.') : family === 10 ? in6Text(b) : null;
      if (s === null || s.length >= size >>> 0) return 0;
      for (let i = 0; i < s.length; i++) M.u8[buf + i] = s.charCodeAt(i);
      M.u8[buf + s.length] = 0;
      return buf;
    },
    inet_pton: (family, s, addr) => {
      if (family !== 2 && family !== 10) return -1;
      const b = (family === 2 ? in4Bytes : in6Bytes)(M.mod.cstr(s));
      if (!b) return 0;
      M.u8.set(b, addr);
      return 1;
    },
    strtok: (s, delim) => {
      const isDelim = (ch) => {
        for (let i = 0; u8()[delim + i]; i++) if (u8()[delim + i] === ch) return true;
        return false;
      };
      let p = s ? s : strtokSaved;
      if (!p) return 0;
      while (u8()[p] && isDelim(u8()[p])) p++;   // leading delimiters are not a token
      if (!u8()[p]) { strtokSaved = 0; return 0; }
      const start = p;
      while (u8()[p] && !isDelim(u8()[p])) p++;
      // The separator is OVERWRITTEN with a NUL: strtok modifies its input, which is why a caller
      // must never hand it a string literal.
      if (u8()[p]) { u8()[p] = 0; strtokSaved = p + 1; } else strtokSaved = 0;
      return start;
    },
    /*
     * BLOCK MOVES GO THROUGH THE MAP when a platform has one, and this is not an optimisation
     * detail -- it is the hole a compiler-side translation cannot close. The emitted code routes
     * every load and store through xr/xw, but memcpy and memset are RUNTIME functions: without this
     * they write straight into the flat image and walk past the device entirely. Jump 'n Bump
     * clears its screen with `memset(ptr1, 0, 65535)` right after setting Map Mask to all four
     * planes, which is exactly the case.
     *
     * A block write can also have SEVERAL destinations -- four planes at once -- which no single
     * translated address can express. `writeSpans` is the map's answer, and for a program with no
     * map, or a range nothing claims, it is the range itself and this costs one comparison.
     */
    memcpy: (d, s, n) => { M.blockCopy(d, s, n); return d; },
    memmove: (d, s, n) => { M.blockCopy(d, s, n); return d; },
    memset: (d, v, n) => {
      if (M.winTouches?.(d, n)) { M.winFill(d, v, n); return d; }
      const map = M.memmap;
      if (!map) { u8().fill(v & 0xff, d, d + n); return d; }
      for (const sp of map.writeSpans(d, n)) u8().fill(v & 0xff, sp.to, sp.to + sp.len);
      return d;
    },
    memcmp: (a, b, n) => {
      const m = u8(), v = M.mod.dv, last = Math.min(words(a, b), n - 4);
      let i = 0;
      for (; i <= last; i += 4) { const x = v.getInt32(a + i, true), y = v.getInt32(b + i, true); if (x !== y) return order(x, y, x ^ y, 0); }
      for (; i < n; i++) { const x = m[a + i], y = m[b + i]; if (x !== y) return x < y ? -1 : 1; }
      return 0;
    },

    strrchr: (p, c) => { c &= 0xff; let last = 0; for (let i = 0; ; i++) { const b = u8()[p + i]; if (b === c) last = p + i; if (b === 0) return last; } },
    strstr: (h, n) => {
      const hs = M.cstr(h), ns = M.cstr(n);
      const i = hs.indexOf(ns);
      return i < 0 ? 0 : h + i;
    },
    // glibc's GNU extension; case folded as the C locale folds it, ASCII letters only
    strcasestr: (h, n) => {
      const fold = (s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) | 32));
      const i = fold(M.cstr(h)).indexOf(fold(M.cstr(n)));
      return i < 0 ? 0 : h + i;
    },
    /*
     * A DETERMINISTIC PRNG, and it is GLIBC'S, not the ANSI sample LCG that used to be here.
     *
     * It must not read host entropy -- the same run has to produce the same frames, which is what
     * makes a golden fingerprint possible -- but "deterministic" was never enough on its own, and
     * MAME 0.4 is what proved it. `rand()` is implementation-defined, PRISM's oracle is a native
     * i386 gcc build, and glibc's answer is therefore the right one wherever a program's output can
     * depend on it. See randSeed/randAdvance above for the algorithm and for the measurement.
     */
    rand: () => randAdvance(),
    /*
     * random/srandom are the SAME generator here, and now that is the truth rather than an
     * approximation: glibc implements rand() by calling random(), so a program that reaches for the
     * longer period gets it.
     */
    random: () => randAdvance(),
    srand: (seed) => randSeed(seed),
    srandom: (seed) => randSeed(seed),
    drand48: () => Number(rand48Next()) / 2 ** 48,
    lrand48: () => Number(rand48Next() >> 17n),
    mrand48: () => Number(BigInt.asIntN(32, rand48Next() >> 16n)),
    srand48: (seed) => { rand48 = (BigInt(seed >>> 0) << 16n) | 0x330En; },

    // ctype, C locale. EOF (-1) must answer false everywhere except tolower/toupper, which pass it
    // through -- a program looping on getchar() relies on exactly that.
    isalnum: (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ? 1 : 0,
    isalpha: (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ? 1 : 0,
    iscntrl: (c) => (c >= 0 && c < 32) || c === 127 ? 1 : 0,
    isdigit: (c) => (c >= 48 && c <= 57) ? 1 : 0,
    isblank: (c) => (c === 32 || c === 9 ? 1 : 0),
    isgraph: (c) => (c > 32 && c < 127) ? 1 : 0,
    islower: (c) => (c >= 97 && c <= 122) ? 1 : 0,
    isprint: (c) => (c >= 32 && c < 127) ? 1 : 0,
    ispunct: (c) => (c > 32 && c < 127 &&
      !((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122))) ? 1 : 0,
    isspace: (c) => c === 32 || (c >= 9 && c <= 13) ? 1 : 0,
    isupper: (c) => (c >= 65 && c <= 90) ? 1 : 0,
    isxdigit: (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102) ? 1 : 0,
    tolower: (c) => (c >= 65 && c <= 90) ? c + 32 : c,
    toupper: (c) => (c >= 97 && c <= 122) ? c - 32 : c,

    /*
     * gcc's byte-swap builtins. Real code reaches for them instead of writing the shifts, and SQLite
     * does it in the hot path of every page read.
     */
    // Count leading zeros of a 64-bit value. Undefined for zero in C, and SQLite never passes zero.
    __builtin_clzll: (v) => {
      let x = BigInt.asUintN(64, typeof v === 'bigint' ? v : BigInt(v | 0));
      if (x === 0n) return 64;
      let n = 0;
      while (x < 0x8000000000000000n) { x <<= 1n; n++; }
      return n;
    },
    __builtin_clz: (v) => (v >>> 0) === 0 ? 32 : Math.clz32(v >>> 0),
    __builtin_ctz: (v) => { const u = v >>> 0; if (!u) return 32; let n = 0; let x = u; while (!(x & 1)) { x >>>= 1; n++; } return n; },
    __builtin_ctzll: (v) => {
      let x = BigInt.asUintN(64, typeof v === 'bigint' ? v : BigInt(v | 0));
      if (x === 0n) return 64;
      let n = 0;
      while (!(x & 1n)) { x >>= 1n; n++; }
      return n;
    },
    // What the block holds: the size asked for, which is within what it has (see malloc's header).
    malloc_usable_size: (p) => (p ? M.mod.dv.getUint32(p - 8, true) : 0),
    /*
     * Every clock is the one gettimeofday reads -- looked up at the call, so a host that installs a
     * real clock (installRealClock) is followed. struct timespec has timeval's shape on i386: fill it
     * as one, then make the microseconds nanoseconds.
     */
    clock_gettime: (_clk, tp) => {
      if (!tp) return 0;
      M.rt.gettimeofday(tp, 0);
      M.mod.dv.setInt32(tp + 4, M.mod.dv.getInt32(tp + 4, true) * 1000, true);
      return 0;
    },
    // Linux's answer for its high-resolution clocks: one nanosecond
    clock_getres: (_clk, res) => { if (res) { M.mod.dv.setInt32(res, 0, true); M.mod.dv.setInt32(res + 4, 1, true); } return 0; },
    utimes: () => 0,
    gmtime: () => 0,
    // Waits only on the page's real clock (M.realSleep, as usleep in src/env/stdio.js).
    nanosleep: (req) => {
      if (M.realSleep && req) M.realSleep(M.mod.dv.getInt32(req, true) * 1e6 + M.mod.dv.getInt32(req + 4, true) / 1000);
      return 0;
    },

    __builtin_bswap16: (v) => ((v & 0xff) << 8 | (v >>> 8) & 0xff) & 0xffff,
    __builtin_bswap32: (v) => (((v & 0xff) << 24) | ((v & 0xff00) << 8) |
                               ((v >>> 8) & 0xff00) | ((v >>> 24) & 0xff)) | 0,

    /*
     * The atomics are PLAIN loads and stores here, and that is not a shortcut: the guest is one
     * thread on one core, so there is nothing to order against. If PRISM ever runs guest code on
     * more than one thread, these become wrong and must be revisited — recorded here rather than
     * discovered then.
     */
    __atomic_load_n: (p, _order) => M.mod.dv.getInt32(p, true),
    __atomic_store_n: (p, v, _order) => { M.mod.dv.setInt32(p, v | 0, true); },
    __atomic_fetch_add: (p, v) => {
      const old = M.mod.dv.getInt32(p, true);
      M.mod.dv.setInt32(p, (old + (v | 0)) | 0, true);
      return old;
    },

    strcasecmp: (a, b) => {
      const x = M.mod.cstr(a).toLowerCase(), y = M.mod.cstr(b).toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    },
    strncasecmp: (a, b, n) => {
      const x = M.mod.cstr(a).toLowerCase().slice(0, n | 0);
      const y = M.mod.cstr(b).toLowerCase().slice(0, n | 0);
      return x < y ? -1 : x > y ? 1 : 0;
    },
    /*
     * MSVC's spellings, aliased to the twins above rather than reimplemented. They live HERE, in the
     * general runtime, for the same reason their declarations live in headers.js: a program built
     * for Windows uses them in files that include no Windows header -- Quake II's q_shared.c is one
     * -- so an implementation in src/env/win32.c would be out of reach of the very callers that ask.
     * That mistake was made in both directions before it was made in neither.
     */
    _stricmp: (a, b) => lib.strcasecmp(a, b),
    _strnicmp: (a, b, n) => lib.strncasecmp(a, b, n),

    perror: (p) => { M.write(`${M.mod.cstr(p)}: No such file or directory\n`); },
    setbuf: () => {},
    setvbuf: () => 0,
    popen: () => 0,          // no subprocesses; Doom's sound server simply never starts
    pclose: () => -1,
    gethostname: (buf, n) => {
      const name = 'prism';
      for (let i = 0; i < Math.min(name.length, (n | 0) - 1); i++) M.u8[buf + i] = name.charCodeAt(i);
      M.u8[buf + Math.min(name.length, (n | 0) - 1)] = 0;
      return 0;
    },
    strspn: (sPtr, acceptPtr) => {
      const accept = new Set([...M.mod.cstr(acceptPtr)].map(c => c.charCodeAt(0)));
      let n = 0;
      while (M.u8[sPtr + n] && accept.has(M.u8[sPtr + n])) n++;
      return n;
    },
    strcspn: (sPtr, rejectPtr) => {
      const reject = new Set([...M.mod.cstr(rejectPtr)].map(c => c.charCodeAt(0)));
      let n = 0;
      while (M.u8[sPtr + n] && !reject.has(M.u8[sPtr + n])) n++;
      return n;
    },

    /*
     * gettimeofday, deterministic by default like clock() and for the same reason. It advances one
     * Doom tic (1/35 s) per call, which is enough for a program that polls it to make progress —
     * Doom's D_DoomLoop spins until I_GetTime reports a new tic, so a frozen clock is an infinite
     * loop. installRealClock replaces it where real time is wanted.
     */
    /*
     * The time-stamp counter, for the rdtsc of GCC inline assembly (emit.js #gccAsmMoves): a nominal
     * 3 GHz over the guest clock plus every second the program spent in sleep()/usleep(), which return
     * at once here. ET reads it around sleep(1) to measure the CPU and pick its graphics preset, so a
     * counter blind to the sleep would measure 0 MHz. Reading it advances nothing.
     */
    __prism_rdtsc: () => BigInt(Math.round((M.realClock ? M.realClock.micros() : (M.wallMicros ?? 0)) + (M.sleptMicros ?? 0))) * 3000n,

    gettimeofday: (tv, _tz) => {
      checkLeash(M);
      M.pollThreads?.();
      M.wallMicros = (M.wallMicros ?? EPOCH_US) + 28571;
      if (tv) {
        M.mod.dv.setInt32(tv, Math.floor(M.wallMicros / 1e6), true);
        M.mod.dv.setInt32(tv + 4, M.wallMicros % 1e6, true);
      }
      return 0;
    },

    atof: (p) => { const v = parseFloat(M.mod.cstr(p)); return Number.isNaN(v) ? 0 : v; },
    atol: (p) => { const v = parseInt(M.mod.cstr(p), 10); return Number.isNaN(v) ? 0 : v | 0; },

    /*
     * POSIX file descriptors, the three calls Quake's Con_DebugLog uses and nothing more. They ride
     * on the same store as stdio (see src/env/stdio.js), so a file written through a descriptor is
     * readable through `fopen` — which is what a program that mixes the two expects.
     */
    memrchr: (p, c, n) => { c &= 0xff; for (let i = (n >>> 0) - 1; i >= 0; i--) if (u8()[p + i] === c) return p + i; return 0; },
    memmem: (h, hn, p, n) => {
      hn >>>= 0; n >>>= 0;
      if (!n) return h;
      if (hn < n) return 0;
      // The first byte is looked for where a match may start, not to the end of the memory: Perl searches a few bytes at a time.
      const b = u8(), first = b[p], starts = b.subarray(h, h + hn - n + 1);
      for (let i = h; ; i++) {
        i = starts.indexOf(first, i - h) + h;
        if (i < h) return 0;
        let k = 1; while (k < n && b[i + k] === b[p + k]) k++;
        if (k === n) return i;
      }
      return 0;
    },
    memchr: (p, c, n) => {
      c &= 0xff;
      const m = u8(), v = M.mod.dv, last = Math.min(words(p, p) - p, n - 4), all = Math.imul(c, 0x01010101);
      let i = 0;
      while (i <= last && !ends(v.getInt32(p + i, true) ^ all)) i += 4;
      for (; i < n; i++) if (m[p + i] === c) return p + i;
      return 0;
    },

    /**
     * Walk a va_list. Each argument occupies a whole number of 4-byte slots, which is how i386
     * lays varargs on the stack; the OLD position is returned so `*(type *)` reads this argument
     * and the list already points at the next one.
     */
    __prism_va_next: (pp, size) => {
      const cur = M.loadPtr(pp);
      // A zero-sized argument advances by ZERO, not by one slot: the `|| 1` fallback here disagreed
      // with the caller's packing, which desynchronised every argument after a `struct { char x[0]; }`
      // (gcc's va-arg-22.c passes 21 structs by value, the first of them empty). The slot is the
      // model's int: four bytes on i386, one 8086 stack word under a 16-bit model.
      const unit = M.abi.int;
      const step = Math.ceil((size | 0) / unit) * unit;
      M.storePtr(pp, cur + step);
      return cur;
    },

    /**
     * A DETERMINISTIC clock — the default, and what every gate runs against. Reading the host's real
     * time would destroy the property the whole test strategy rests on: the same input must yield
     * byte-identical state, which is what makes a golden fingerprint possible at all (an emulator
     * built on the same rule reads no Date and no Math.random).
     *
     * The increments are one frame's worth per call — 16667 µs and 19886 PIT ticks are 1/60 s — which
     * has a consequence worth stating out loud rather than leaving as a happy accident. MAME 0.1
     * throttles itself with
     *
     *     do { curr = uclock(); } while ((curr - prev) < UCLOCKS_PER_SEC/drv->frames_per_second);
     *
     * and against this clock that loop exits after exactly ONE call. The program believes it waited;
     * it did not. Determinism is bought by neutralising the program's own timing, and something else
     * then has to do the pacing. See `installRealClock` for the interactive answer.
     */
    // The time source is microseconds; M.clockOf, when a toolchain's libc counts otherwise (Watcom's
    // does, src/env/watcom.js), turns it into that libc's clock_t.
    clock: () => { M.pollThreads?.(); M.clockTicks = (M.clockTicks + 16667) >>> 0; return M.clockOf ? M.clockOf(M.clockTicks) >>> 0 : M.clockTicks; },
    // uclock returns a 64-bit count, so a BigInt — see the i64 note in emit.js.
    uclock: () => { M.uclockTicks += 19886n; return M.uclockTicks; },
    // A fixed date, so a run is reproducible -- moving on with the program's clock where it has one
    // (M.timeSeconds, src/env/sdl12.js): Simon the Sorcerer starts its scenes when time()'s second
    // changes, and on a frozen date it waited forever on a black screen.
    time: (p) => {
      const t = M.wallClock ? Math.floor(M.wallClock()) : 852076800 + (M.timeSeconds ? M.timeSeconds() : 0);
      if (p) dv().setInt32(p, t, true);
      return t;
    },

    /**
     * setjmp/longjmp. The buffer records the shadow-stack frame that called setjmp and the resume
     * point inside that function; longjmp throws, and the frame's own dispatch loop recognises its
     * own fp and resumes. A longjmp into a frame that has already returned is undefined in C, and
     * here it simply finds no catcher and surfaces as an error rather than corrupting anything.
     */
    __prism_setjmp: (env, fp, pc) => {
      dv().setInt32(env, fp | 0, true);
      dv().setInt32(env + 4, pc | 0, true);
      // The stack pointer AS IT IS HERE, which is not the frame base: anything alloca'd before the
      // setjmp is still alive after the longjmp, and gcc's built-in-setjmp.c reads exactly that.
      dv().setInt32(env + 8, M.sp | 0, true);
      return 0;
    },
    // sigsetjmp's mask: one to keep only where signals are delivered (src/env/signals.js).
    __prism_sigsave: (env) => env,
    __prism_sigrestore: (env) => env,
    longjmp: (env, val) => {
      const fp = dv().getInt32(env, true);
      const pc = dv().getInt32(env + 4, true);
      const sp = dv().getInt32(env + 8, true);
      // C says longjmp(env, 0) makes setjmp return 1.
      throw { __prismJmp: fp, pc, sp, val: (val | 0) === 0 ? 1 : (val | 0) };
    },

    /*
     * C++ exceptions, on the setjmp/longjmp above. A try's jmp_buf is pushed while its block runs;
     * a throw copies the object, takes the innermost buffer off and longjmps there, leaving the
     * exception with it for the handlers to ask about. With no try left it is g++'s terminate: its
     * message, then abort.
     */
    __prism_eh_push: (buf) => { (M.ehStack ??= []).push(buf); },
    __prism_eh_pop: (buf) => { const s = M.ehStack; if (s?.length && s[s.length - 1] === buf) s.pop(); },
    __prism_eh_obj: (buf) => M.ehCaught?.get(buf)?.obj ?? 0,
    __prism_eh_is: (buf, keyPtr) => { const e = M.ehCaught?.get(buf); return e && ehMatches(M.mod.cstr(keyPtr), e.key) ? 1 : 0; },
    __prism_cxx_throw: (keyPtr, namePtr, src, size) => {
      const obj = M.rt.malloc(Math.max(1, size >>> 0));
      M.u8.copyWithin(obj, src, src + (size >>> 0));
      ehThrow({ key: M.mod.cstr(keyPtr), name: M.mod.cstr(namePtr), obj });
    },
    // a class object, already built on the heap by its constructor: thrown where it is
    __prism_cxx_throw_obj: (keyPtr, namePtr, obj) => ehThrow({ key: M.mod.cstr(keyPtr), name: M.mod.cstr(namePtr), obj }),
    __prism_cxx_rethrow: () => {
      if (!M.ehCurrent) ehTerminate('terminate called without an active exception\n');
      ehThrow(M.ehCurrent);
    },
    __prism_cxx_rethrow_from: (buf) => {
      const e = M.ehCaught.get(buf);
      if (e.fault && !M.ehStack.length) throw e.fault;      // nobody took it: the JavaScript error, as without a __try
      ehThrow(e);
    },
    /*
     * Visual C++'s structured exceptions (src/cxx/sema-stmt.js sehTry): an exception with a code and no object. A
     * fault JavaScript reports, passing through a __try's frame, becomes the exception Windows would raise there;
     * the C++ tries pushed inside it are gone with their frames.
     */
    __prism_seh_raise: (code) => ehThrow({ key: '!seh', name: `a structured exception 0x${(code >>> 0).toString(16)}`, obj: 0, code: code >>> 0 }),
    __prism_seh_code: (buf) => M.ehCaught?.get(buf)?.code ?? 0xe06d7363,
    __prism_seh_continue: () => { throw new Error('EXCEPTION_CONTINUE_EXECUTION: PRISM cannot resume where an exception was raised'); },
    __prism_seh_fault: (e, buf) => {
      const code = sehFault(e), at = code ? M.ehStack.lastIndexOf(buf) : -1;
      if (at < 0) return e;
      M.ehStack.length = at;
      (M.ehCaught ??= new Map()).set(buf, { key: '!seh', name: e.message, obj: 0, code, fault: e });
      try { M.rt.longjmp(buf, 1); } catch (jump) { return jump; }
    },

    // --- gcc builtins that are not library calls
    __builtin_expect: (v, _expected) => v,

    /*
     * The host's millisecond clock, for a platform layer that has to schedule -- Win32 timers are
     * the first caller. It belongs here rather than in a device: a clock is not a socket, and a
     * target that has one and not the other should not have to choose.
     */
    prism_now_ms: () => { checkLeash(M); return M.realClock ? Math.floor(guestMicros(M) / 1000) : Date.now(); },   // the same clock as timeGetTime, paused with it

    /*
     * Bitfields of a 64-bit type, byte-wise in BigInt.
     *
     * Bytes are the only unit that always contains the field -- a 64-bit-wide field starting at bit
     * 7 spans nine of them -- and BigInt is the only arithmetic here that holds the result. The
     * width and the DECLARED signedness decide the value that comes back; asIntN is the sign
     * extension, done once rather than in each caller.
     */
    __prism_bf_get64: (addr, bitOffset, width, signed) => {
      const byte = addr + (bitOffset >> 3), bit = BigInt(bitOffset & 7);
      const n = Math.ceil(((bitOffset & 7) + width) / 8);
      let raw = 0n;
      for (let i = n - 1; i >= 0; i--) raw = (raw << 8n) | BigInt(M.u8[byte + i]);
      const v = (raw >> bit) & ((1n << BigInt(width)) - 1n);
      return signed ? BigInt.asIntN(width, v) : BigInt.asUintN(width, v);
    },
    __prism_bf_set64: (addr, bitOffset, width, value) => {
      const byte = addr + (bitOffset >> 3), bit = bitOffset & 7;
      const n = Math.ceil((bit + width) / 8);
      const v = BigInt.asUintN(width, BigInt(value));
      for (let i = 0; i < n; i++) {
        const lo = Math.max(0, bit - 8 * i);              // first bit of this byte inside the field
        const hi = Math.min(8, bit + width - 8 * i);      // one past the last
        const keep = (~(((1 << hi) - (1 << lo)) & 0xff)) & 0xff;
        const from = BigInt(8 * i - bit + lo);
        const bits = Number((v >> from) & 0xffn) << lo;
        M.u8[byte + i] = (M.u8[byte + i] & keep) | (bits & ~keep & 0xff);
      }
    },

    /*
     * The overflow builtins, in BigInt because that is what can tell 2^63 from -2^63.
     *
     * Both halves are required and the second is the one that is easy to get wrong: the result is
     * stored WRAPPED to the destination type whether or not it overflowed, and only the return value
     * says which happened. gcc documents that, and its tests check the stored value in the overflow
     * case.
     */
    __prism_overflow: (op, a, b, dst, size, signed) => {
      const A = BigInt(a), B = BigInt(b);
      const exact = op === 'add' ? A + B : op === 'sub' ? A - B : A * B;
      const bits = BigInt(size * 8);
      const wrapped = signed ? BigInt.asIntN(size * 8, exact) : BigInt.asUintN(size * 8, exact);
      const dv = M.mod.dv;
      if (dst) {
        if (size === 1) dv.setUint8(dst, Number(BigInt.asUintN(8, exact)));
        else if (size === 2) dv.setUint16(dst, Number(BigInt.asUintN(16, exact)), true);
        else if (size === 4) dv.setUint32(dst, Number(BigInt.asUintN(32, exact)), true);
        else if (size === 8) dv.setBigUint64(dst, BigInt.asUintN(64, exact), true);
        else return 1;
      }
      void bits;
      return exact === wrapped ? 0 : 1;
    },

    /*
     * The bit-counting builtins. gcc leaves ffs/clz/ctz UNDEFINED at zero and its own tests never
     * ask, so zero answers zero rather than inventing something a program might come to rely on.
     * Math.clz32 does the work for the 32-bit cases; the 64-bit ones arrive as BigInt.
     */
    __builtin_ffs: (v) => { v |= 0; return v === 0 ? 0 : 32 - Math.clz32(v & -v); },
    __builtin_clz: (v) => Math.clz32(v >>> 0),
    __builtin_ctz: (v) => { v >>>= 0; return v === 0 ? 0 : 31 - Math.clz32(v & -v); },
    __builtin_popcount: (v) => {
      v = (v >>> 0) - ((v >>> 1) & 0x55555555);
      v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
      return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
    },
    __builtin_parity: (v) => lib.__builtin_popcount(v) & 1,
    __builtin_bswap16: (v) => ((v & 0xff) << 8) | ((v >>> 8) & 0xff),
    __builtin_bswap32: (v) => (((v & 0xff) << 24) | ((v & 0xff00) << 8) |
                               ((v >>> 8) & 0xff00) | ((v >>> 24) & 0xff)) >>> 0,
    __builtin_bswap64: (v) => {
      let r = 0n, x = BigInt.asUintN(64, v);
      for (let i = 0; i < 8; i++) { r = (r << 8n) | (x & 0xffn); x >>= 8n; }
      return BigInt.asUintN(64, r);
    },

    /* Classification. signbit is about the SIGN BIT, so it must answer 1 for -0.0. */
    __builtin_signbit: (v) => (v < 0 || Object.is(v, -0) ? 1 : 0),
    __builtin_isinf: (v) => (v === Infinity ? 1 : v === -Infinity ? -1 : 0),
    __builtin_isnan: (v) => (Number.isNaN(v) ? 1 : 0),
    copysign: (x, y) => (lib.__builtin_signbit(y) ? -Math.abs(x) : Math.abs(x)),
    copysignf: (x, y) => Math.fround(lib.copysign(x, y)),

    /* mempcpy and stpcpy return the END rather than the start: the GNU point of both. */
    mempcpy: (d, s, n) => { lib.memcpy(d, s, n); return (d + n) | 0; },
    stpcpy: (d, s) => { const n = strlenAt(s); lib.memcpy(d, s, n + 1); return (d + n) | 0; },
    __builtin_prefetch: () => {},
    // A stub that returns 0 here does not "not support" the builtin, it LIES: the caller compares
    // the result and its own check fails, turning a clean refusal into a miscompile
    // (frame-address.c). Refusing is the honest answer until there is a real call stack to report.
    __builtin_return_address: () => { throw new Trap('__builtin_return_address is not supported'); },
    /*
     * The CURRENT frame does have an address: the shadow stack's pointer, below every object of the
     * callers that lives in memory and above every one a callee will put there -- the ordering
     * frame-address.c checks, and what QuickJS's stack guard measures depth by. An outer frame's
     * would need the call stack itself, so level 1 and up still refuse.
     */
    __builtin_frame_address: (level) => {
      if ((level | 0) !== 0) throw new Trap('__builtin_frame_address above level 0 is not supported');
      return M.sp | 0;
    },
    // A compiler is always allowed to answer 0 here; PRISM has not folded the argument, so it must.
    __builtin_constant_p: () => 0,
    /**
     * alloca: bump the shadow stack DOWN. The caller's epilogue restores M.sp to its frame top,
     * which frees it at function exit — exactly alloca's contract.
     */
    alloca: (n) => {
      const size = Math.ceil(((n | 0) + 15) / 16) * 16;
      M.sp = (M.sp - size) | 0;
      if (M.sp < M.mod.stackLimit) throw new Trap('shadow stack overflow in alloca');
      return M.sp;
    },

    // --- math (double in, double out; the emitter has already coerced)
    sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: Math.tan, atan: Math.atan,
    asin: Math.asin, acos: Math.acos,
    /*
     * round() goes AWAY FROM ZERO on a tie, which Math.round does not: Math.round(-0.5) is -0 and
     * round(-0.5) is -1. OpenTyrian calls roundf 25 times, in its scaler.
     */
    round: (x) => Math.sign(x) * Math.round(Math.abs(x)),
    trunc: Math.trunc,
    lround: (x) => (Math.sign(x) * Math.round(Math.abs(x))) | 0,
    atan2: Math.atan2, exp: Math.exp, log: Math.log, log10: Math.log10, pow: cPow,
    floor: Math.floor, ceil: Math.ceil, fabs: Math.abs,
    /*
     * The float family. Math.fround on the way out is not a nicety: the C library computes in the
     * float type, and keeping double precision through fabsf would make PRISM's answer differ from
     * gcc's in the last bits -- the exact class of bug the csmith differential is for.
     */
    sqrtf: (x) => Math.fround(Math.sqrt(x)), sinf: (x) => Math.fround(Math.sin(x)),
    log2f: (x) => Math.fround(Math.log2(x)), log2: (x) => Math.log2(x),
    cosf: (x) => Math.fround(Math.cos(x)), tanf: (x) => Math.fround(Math.tan(x)),
    roundf: (x) => Math.fround(Math.sign(x) * Math.round(Math.abs(x))),
    truncf: (x) => Math.fround(Math.trunc(x)),
    atanf: (x) => Math.fround(Math.atan(x)),
    acosf: (x) => Math.fround(Math.acos(x)), asinf: (x) => Math.fround(Math.asin(x)),
    sinhf: (x) => Math.fround(Math.sinh(x)), coshf: (x) => Math.fround(Math.cosh(x)), tanhf: (x) => Math.fround(Math.tanh(x)),
    atan2f: (y, x) => Math.fround(Math.atan2(y, x)),
    expf: (x) => Math.fround(Math.exp(x)), logf: (x) => Math.fround(Math.log(x)),
    log10f: (x) => Math.fround(Math.log10(x)),
    powf: (x, y) => Math.fround(cPow(x, y)),
    // C99's additions, double and float. cbrt is not pow(x, 1/3): that is NaN below zero and off in
    // the last bit for perfect cubes; Math.cbrt is neither.
    erf, erfc, erff: (x) => Math.fround(erf(x)), erfcf: (x) => Math.fround(erfc(x)),
    cbrt: Math.cbrt, cbrtf: (x) => Math.fround(Math.cbrt(x)),
    // fmin/fmax ignore a NaN argument (the other one is the answer), which Math.min/max do not.
    fmin: (x, y) => (Number.isNaN(x) ? y : Number.isNaN(y) ? x : Math.min(x, y)),
    fmax: (x, y) => (Number.isNaN(x) ? y : Number.isNaN(y) ? x : Math.max(x, y)),
    fminf: (x, y) => Math.fround(Number.isNaN(x) ? y : Number.isNaN(y) ? x : Math.min(x, y)),
    fmaxf: (x, y) => Math.fround(Number.isNaN(x) ? y : Number.isNaN(y) ? x : Math.max(x, y)),
    fdim: (x, y) => (Number.isNaN(x) || Number.isNaN(y) ? NaN : x > y ? x - y : 0),
    nan: () => NaN, nanf: () => NaN,
    exp2: (x) => Math.pow(2, x), log1p: Math.log1p, expm1: Math.expm1,
    asinh: Math.asinh, acosh: Math.acosh, atanh: Math.atanh,
    // To nearest, ties to even: the default rounding mode, and the only one (PRISM has no fesetround).
    rint: (x) => roundTiesEven(x), nearbyint: (x) => roundTiesEven(x),
    remainder,
    scalbn: (x, n) => scalbn(x, n), scalbln: (x, n) => scalbn(x, n),
    logb: (x) => (x === 0 ? -Infinity : x - x !== 0 ? x * x : exponentOf(x)),
    ilogb: (x) => { if (x === 0 || x !== x) { lib.__setErrno(33); return -0x80000000; } if (x - x !== 0) { lib.__setErrno(33); return 0x7fffffff; } return exponentOf(x); },
    // The quotient's sign and low three bits: C99 asks for three at least, and x87's fprem1 gives three.
    remquo: (x, y, q) => {
      const r = remainder(x, y);
      let n = 0;
      if (r - r === 0 && y - y === 0) {
        // the quotient rounded to even, modulo 8, from the exact remainder by 8y
        const ax = Math.abs(x), ay = Math.abs(y), m = ay * 8 < Infinity ? ax % (ay * 8) : ax;
        let rest = m;
        for (const k of [4, 2, 1]) if (ay * k <= rest) { rest -= ay * k; n += k; }
        if (rest * 2 > ay || (rest * 2 === ay && (n & 1))) n++;
        n &= 7;
        if ((x < 0) !== (y < 0)) n = -n;
      }
      M.storeInt(q, n);
      return r;
    },
    nexttoward: (x, y) => lib.nextafter(x, y),
    llrint: (x) => toLlong(roundTiesEven(x)), llround: (x) => toLlong(Math.sign(x) * (Math.floor(Math.abs(x)) + (Math.abs(x) % 1 >= 0.5 ? 1 : 0))),
    __fpclassify: (x) => (x !== x ? 0 : x - x !== 0 ? 1 : x === 0 ? 2 : Math.abs(x) < 2.2250738585072014e-308 ? 3 : 4),
    __fpclassifyf: (x) => (x !== x ? 0 : x - x !== 0 ? 1 : x === 0 ? 2 : Math.abs(x) < 1.1754943508222875e-38 ? 3 : 4),
    __signbit: (x) => (Object.is(x, -0) || x < 0 ? 1 : 0),          // a NaN's sign is not kept in a JavaScript number
    fegetround: () => 0, fesetround: (mode) => (mode === 0 ? 0 : 1),
    fma: (x, y, z) => x * y + z,
    floorf: (x) => Math.fround(Math.floor(x)), ceilf: (x) => Math.fround(Math.ceil(x)),
    // Ties to even; out of range or NaN is the x86 "integer indefinite" 0x80000000, as cvtss2si gives.
    lrintf: (x) => lrintTiesEven(x), lrint: (x) => lrintTiesEven(x),
    fabsf: (x) => Math.fround(Math.abs(x)),
    fmodf: (x, y) => Math.fround(x % y),
    modff: (x, ip) => { const i = Number.isFinite(x) ? Math.trunc(x) : x; M.mod.dv.setFloat32(ip, i, true); return Math.fround(Number.isFinite(x) ? x - i : (Number.isNaN(x) ? x : 0 * x)); },
    ldexp: (x, e) => scalbn(x, e), ldexpf: (x, e) => Math.fround(scalbn(x, e)),
    frexp: (x, ep) => {
      if (x === 0 || !Number.isFinite(x)) { if (ep) M.storeInt(ep, 0); return x; }
      const e = Math.ceil(Math.log2(Math.abs(x)));
      let m = x / Math.pow(2, e), exp = e;
      // log2 can land a bit off at the boundary; normalise into [0.5, 1).
      while (Math.abs(m) >= 1) { m /= 2; exp++; }
      while (Math.abs(m) < 0.5) { m *= 2; exp--; }
      if (ep) M.storeInt(ep, exp);
      return m;
    },
    fmod: (a, b) => a % b,
    __mathErrno: (r, a, b, under) => mathErrno(lib, r, a, b, under),
  };
  // Every libm entry that can set errno, wrapped once here: this is what a call through a function
  // pointer reaches (CPython's math module passes sqrt and the rest to one math_1), and the only
  // path for the functions the emitter does not inline. Both paths reach the rule through
  // lib.__mathErrno, the one seam (tools/gate-libm-errno.mjs takes it out as its control).
  for (const name of MATH_ERRNO) {
    const f = lib[name];
    if (!f) continue;
    const under = MATH_UNDERFLOWS.has(name) ? 1 : 0;
    lib[name] = under
      ? (a, b) => { const r = f(a, b); return r - r === 0 && r !== 0 ? r : lib.__mathErrno(r, a, b, 1); }
      : (a, b) => { const r = f(a, b); return r - r === 0 ? r : lib.__mathErrno(r, a, b, 0); };
  }
  return lib;
}

/*
 * errno after a libm call, as glibc sets it. Measured, not read from a manual: a probe called each
 * of these functions on 18 argument classes (zeros, +-1, subnormal, 710, -746, +-1e308, the
 * infinities, NaN; every pair for the two-argument ones) in the i386 oracle, and this rule
 * reproduces glibc's errno on all 2178 calls:
 *  - a NaN out of non-NaN arguments is a domain error, EDOM (sqrt(-1), log(-1), sin(inf), fmod(x, 0));
 *  - an infinity out of finite arguments is a pole or an overflow, ERANGE (log(0), exp(710));
 *  - for the functions that can underflow, a ZERO out of a finite nonzero first argument is ERANGE
 *    (exp(-746), pow(2, -1e308)). A subnormal result is not: glibc reports only the total loss.
 * CPython's math module depends on it -- sqrt(-1) raises ValueError because errno is EDOM.
 */
const MATH_ERRNO = [
  'sqrt', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'exp', 'exp2', 'expm1', 'log', 'log10',
  'log2', 'log1p', 'pow', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh', 'hypot', 'fmod',
  'remainder', 'ldexp',
  'sqrtf', 'sinf', 'cosf', 'tanf', 'asinf', 'acosf', 'atanf', 'atan2f', 'expf', 'logf', 'log10f',
  'log2f', 'powf', 'sinhf', 'coshf', 'tanhf', 'fmodf', 'ldexpf',
];
const MATH_UNDERFLOWS = new Set(['exp', 'exp2', 'pow', 'atan2', 'ldexp', 'expf', 'powf', 'atan2f', 'ldexpf']);
function mathErrno(lib, r, a, b, under) {
  const finite = (x) => x - x === 0;
  if (r !== r) { if (a === a && b === b) lib.__setErrno(33); }
  else if (!finite(r)) { if (finite(a) && (b === undefined || finite(b))) lib.__setErrno(34); }
  else if (under && r === 0 && a !== 0 && finite(a) && (b === undefined || finite(b))) lib.__setErrno(34);
  return r;
}

/*
 * ldexp, as musl's scalbn: scaling in at most three steps of 2^+-1023, so neither an intermediate
 * power of two (2^1100 is infinity, and 0 * infinity NaN) nor an intermediate product can overflow
 * or underflow on the way. The last multiply is the only one that rounds.
 */
/** A finite nonzero double's binary exponent, a subnormal's true one included. */
function exponentOf(x) {
  X64[0] = Math.abs(x) < 2.2250738585072014e-308 ? x * 2 ** 54 : x;
  return Number((X64B[0] >> 52n) & 0x7ffn) - 1023 - (X64[0] === x ? 0 : 54);
}
const X64 = new Float64Array(1), X64B = new BigInt64Array(X64.buffer);
/** A rounded double as a long long: x86's "integer indefinite" when it holds none. */
const toLlong = (x) => (x >= -(2 ** 63) && x < 2 ** 63 ? BigInt(x) : -(2n ** 63n));

function scalbn(x, n) {
  n |= 0;
  let y = x;
  if (n > 1023) {
    y *= 2 ** 1023; n -= 1023;
    if (n > 1023) { y *= 2 ** 1023; n -= 1023; if (n > 1023) n = 1023; }
  } else if (n < -1022) {
    // 2^-1022 * 2^53: not straight to 2^-1022, which would round twice in the subnormal range.
    y *= 2 ** -969; n += 969;
    if (n < -1022) { y *= 2 ** -969; n += 969; if (n < -1022) n = -1022; }
  }
  return y * 2 ** n;
}

/*
 * remainder, as fdlibm's e_remainder.c: reduce with fmod by 2|y| (exact), then step down by |y| at
 * most twice. x - rint(x / y) * y is wrong twice over: x / y overflows for a tiny y, and for an
 * infinite y it is x - 0 * inf, NaN, where the answer is x.
 */
function remainder(x, y) {
  if (y === 0 || !Number.isFinite(x) || Number.isNaN(y)) return NaN;
  if (!Number.isFinite(y)) return x;
  const sx = x < 0 || Object.is(x, -0);
  let p = Math.abs(y);
  if (p <= 2 ** 1023) x %= p + p;
  x = Math.abs(x);
  if (x === p) return sx ? -0 : 0;
  if (p < 2 ** -1021) {
    if (x + x > p) { x -= p; if (x + x >= p) x -= p; }
  } else {
    const half = 0.5 * p;
    if (x > half) { x -= p; if (x >= half) x -= p; }
  }
  return sx ? -x : x;
}

/**
 * printf. Written out rather than delegated because the format quirks are observable and the gate
 * compares stdout byte for byte against glibc's.
 */
/**
 * Where a formatting call's arguments come from. Two sources, one interface.
 *
 * `printf` is emitted with its extras packed into a JS array, one slot per argument. `vsprintf` is
 * handed a `va_list`, which on i386 is a plain pointer into the caller's packed buffer — so the
 * arguments have to be read out of GUEST MEMORY at their real widths: 4 bytes for an int or a
 * pointer, 8 for a double (varargs promote float) or a `long long`.
 *
 * Splitting the reader is what lets one formatter serve both. The conversion tells us the width, so
 * the reader never has to guess.
 */
/*
 * The readers `format` takes its arguments from. `int`, `long` and `ptr` are the three widths a
 * conversion can ask for; on i386 all three are the same four bytes, which is why a JS array of
 * values (what the emitter passes the printf family there) is enough. Under a 16-bit model the
 * arguments arrive packed as Borland's caller pushes them -- int 2, long 4, near pointer 2, double 8
 * -- and a `%d` given a long reads its low word, as the real machine does.
 */
function arrayReader(args) {
  let i = 0;
  const next = () => args[i++];
  return { i32: next, f64: next, i64: next, int: next, long: next, ptr: next, intBits: 32 };
}

export function vaReader(M, ap) {
  let p = ap | 0;
  const dv = M.mod.dv;
  const { int, ptr } = M.abi ?? { int: 4, ptr: 4 };
  const i32 = () => { const v = dv.getInt32(p, true); p += 4; return v; };
  return {
    // where it started reading: what a thread forwards in its place (threads.js)
    __va: ap | 0,
    i32,
    long: i32,
    int: int === 2 ? () => { const v = dv.getInt16(p, true); p += 2; return v; } : i32,
    ptr: ptr === 2 ? () => { const v = dv.getUint16(p, true); p += 2; return v; } : i32,
    f64: () => { const v = dv.getFloat64(p, true); p += 8; return v; },
    i64: () => { const v = dv.getBigInt64(p, true); p += 8; return v; },
    intBits: int * 8,
  };
}

/**
 * A formatted result, as BYTES.
 *
 * `format` builds a string in which every character is one byte -- that is what %c produces and what
 * cstr returns -- so the encoding back is charCode & 0xFF, not UTF-8. Using TextEncoder here turned
 * every byte above 0x7F into two, which is how `sprintf("%c", 0xE4)` came out five bytes long
 * instead of four.
 */
export const bytesOf = (s) => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
};

export function format(M, fmtPtr, args) {
  const fmt = M.cstr(fmtPtr);
  const src = Array.isArray(args) ? arrayReader(args) : args;
  let out = '';
  // `*` and %c take an int; %s a data pointer. Array readers (i386) have no widths to choose between.
  const nextArg = () => (src.int ?? src.i32)();
  const nextPtr = () => (src.ptr ?? src.i32)();
  const intBits = src.intBits ?? 32;

  for (let i = 0; i < fmt.length; i++) {
    const c = fmt[i];
    if (c !== '%') { out += c; continue; }
    i++;
    if (fmt[i] === '%') { out += '%'; continue; }

    let flags = '';
    /*
     * `'` (thousands grouping, POSIX) is read and has no effect: grouping comes from the locale's
     * LC_NUMERIC, and PRISM's only locale is "C", whose thousands separator is empty -- glibc and the
     * BSD libc both print %'d there as %d. Not reading it printed the conversion back verbatim.
     */
    while ("-+ #0'".includes(fmt[i])) flags += fmt[i++];
    let width = '';
    if (fmt[i] === '*') { width = String(nextArg() | 0); i++; }
    else while (/[0-9]/.test(fmt[i])) width += fmt[i++];
    let prec = null;
    if (fmt[i] === '.') {
      i++; prec = '';
      if (fmt[i] === '*') { prec = String(nextArg() | 0); i++; }
      else while (/[0-9]/.test(fmt[i])) prec += fmt[i++];
      /*
       * C99 7.19.6.1p4: a '.' with no digits after it means a precision of ZERO. Every call site
       * below used to read the empty string as "no precision given" and substitute its own default,
       * so `printf("%.u", 0)` printed "0" where C prints nothing, and `printf("%.f", 1.5)` printed
       * six decimals instead of none. Settled here so no call site has to remember.
       */
      if (prec === '') prec = '0';
    }
    /*
     * The length modifier does two different jobs and only one of them was being done.
     *
     * WIDENING: `ll` (and q, j) is 64 bits on i386, and the emitter hands a BigInt for those.
     * Everything else is 32 bits, `l` included.
     *
     * NARROWING: `h` and `hh` do not change how the argument ARRIVES -- default promotion has
     * already made it an int -- they change what the conversion prints. C99 7.19.6.1p7 says the
     * value is converted to short or signed char first, so `%hhd` of 4104 is 8, not 4104. gcc's
     * pr78622.c checks exactly that and it was passing only because __builtin_snprintf was missing:
     * a refusal was hiding a wrong answer.
     */
    let len = '';
    // Borland's F and N, before a pointer conversion: the argument is a far or a near pointer whatever the model.
    const reach = intBits === 16 && (fmt[i] === 'F' || fmt[i] === 'N') && 'sn'.includes(fmt[i + 1]) ? fmt[i++] : '';
    while ('hlLqjzt'.includes(fmt[i])) len += fmt[i++];
    const wide64 = len.includes('ll') || len === 'q' || len === 'j';
    // An integer conversion reads an int, or a long with `l` -- which differ under a 16-bit model --
    // and its value is taken at that width.
    const isLong = !wide64 && len.includes('l');
    const intIn = () => (wide64 ? src.i64() : isLong ? (src.long ?? src.i32)() : nextArg());
    const bits = wide64 ? 64 : isLong ? 32 : intBits;
    const narrowBits = len === 'hh' ? 8 : len === 'h' ? 16 : 0;
    const narrow = (v, signed) => {
      if (!narrowBits || typeof v === 'bigint') return v;
      const sh = 32 - narrowBits;
      return signed ? (v << sh) >> sh : (v << sh) >>> sh;
    };

    const conv = fmt[i];
    let body;
    switch (conv) {
      case 'd': case 'i': body = String(intArg(narrow(intIn(), true), bits, true)); break;
      case 'u': body = String(intArg(narrow(intIn(), false), bits, false)); break;
      case 'x': body = intArg(narrow(intIn(), false), bits, false).toString(16); break;
      case 'X': body = intArg(narrow(intIn(), false), bits, false).toString(16).toUpperCase(); break;
      case 'o': body = intArg(narrow(intIn(), false), bits, false).toString(8); break;
      case 'c': body = String.fromCharCode(nextArg() & 0xff); break;
      case 's': {
        const p = (reach === 'F' ? M.lin(src.long()) : reach === 'N' ? nextArg() & 0xffff : nextPtr()) | 0;
        body = p === 0 ? '(null)' : M.cstr(p);
        if (prec !== null) body = body.slice(0, +prec);
        break;
      }
      case 'p': {
        // Borland prints a pointer as its segment and offset, which no PRISM address reproduces.
        if (intBits !== 32) throw new Error('printf %p under a 16-bit model: Borland prints SSSS:OOOO, which PRISM does not model');
        const v = (nextPtr() | 0) >>> 0;
        body = v === 0 ? '(nil)' : '0x' + v.toString(16);
        break;
      }
      case 'f': case 'F': body = fixed(src.f64(), prec === null ? 6 : +prec); break;
      case 'e': case 'E': {
        const p = prec === null ? 6 : +prec;
        const v = src.f64();
        const nf = nonFinite(v);
        if (nf !== null) { body = nf; if (conv === 'E') body = body.toUpperCase(); break; }
        body = signOfZero(v) + expo(v, p);
        // C writes at least two exponent digits; JS writes one.
        body = body.replace(/e([-+])(\d)$/, 'e$10$2');
        if (conv === 'E') body = body.toUpperCase();
        break;
      }
      case 'g': case 'G': {
        const p = prec === null ? 6 : Math.max(1, +prec);
        const v = src.f64();
        const nf = nonFinite(v);
        if (nf !== null) { body = nf; if (conv === 'G') body = body.toUpperCase(); break; }
        body = gStyle(v, p, flags.includes('#'));
        if (conv === 'G') body = body.toUpperCase();
        break;
      }
      case 'a': case 'A': {
        const v = src.f64();
        const nf = nonFinite(v);
        if (nf !== null) { body = nf; if (conv === 'A') body = body.toUpperCase(); break; }
        body = hexFloat(v, prec === null ? null : +prec);
        if (conv === 'A') body = body.toUpperCase();
        break;
      }
      default:
        out += '%' + flags + width + (prec !== null ? '.' + prec : '') + (conv ?? '');
        continue;
    }

    /*
     * Flags, precision and width -- for every numeric conversion, which is the part that was wrong.
     *
     * This block used to run only for `diuxXo`, so a float received width padding and NOTHING else:
     * no `+`, no leading space, no zero fill, no `#`. `printf("%+#014.0f", 100)` produced "          100"
     * where C produces "+000000000100.", and Lua's strings.lua:351 asserts exactly that.
     *
     * Integers and floats differ in two specific ways, and both are in C99 7.19.6.1p6-8 rather than
     * in anybody's intuition:
     *
     *   - the `0` flag is IGNORED for d,i,o,u,x,X when a precision is given, and honoured for the
     *     float conversions regardless;
     *   - `#` means a base prefix for o,x,X and a forced decimal point for e,E,f,F,g,G.
     */
    const isInt = 'diuxXo'.includes(conv);
    const isFloat = 'eEfFgGaA'.includes(conv);
    if (isInt || isFloat) {
      let neg = body.startsWith('-');
      if (neg) body = body.slice(1);
      /*
       * inf and nan take no padding, no point and no prefix -- and ONLY a float conversion can
       * produce them. Testing every conversion for a letter made `%04X` of 0x6C print "  6C": the
       * hex digits ARE letters, so every value with an a-f digit silently lost its zero fill.
       */
      const special = isFloat && /^-?(inf|nan)$/i.test(body);
      if (isInt) {
        // Precision 0 with a value of 0 converts to NO characters at all (C99 7.19.6.1p8) -- which is
        // why the precision has to be distinguishable from absent, and why `%.u` of 0 is "".
        if (prec !== null && +prec === 0 && body === '0') body = '';
        else if (prec !== null && body.length < +prec) body = '0'.repeat(+prec - body.length) + body;
        if (flags.includes('#') && (conv === 'x' || conv === 'X') && body !== '0') body = (conv === 'x' ? '0x' : '0X') + body;
        // `#` on octal prefixes a 0, and only if there is not one already: `%#o` of 8 is "010", of 0 is
        // "0" and not "00". It was implemented for x and X alone, so `%#12o` of 10 gave "10" not "012".
        if (flags.includes('#') && conv === 'o' && !body.startsWith('0')) body = '0' + body;
      } else if (flags.includes('#') && !special && !body.includes('.')) {
        // The point goes before the exponent, not at the end: `%#.0e` of 1 is "1.e+00".
        const e = body.search(/[eEpP]/);
        body = e < 0 ? body + '.' : body.slice(0, e) + '.' + body.slice(e);
      }
      if (neg) body = '-' + body;
      else if (flags.includes('+')) body = '+' + body;
      else if (flags.includes(' ')) body = ' ' + body;
      if (width && body.length < +width) {
        if (flags.includes('-')) body = body.padEnd(+width);
        else if (flags.includes('0') && !special && (isFloat || prec === null)) {
          /*
           * The zeros go after ANYTHING that has to stay leftmost -- the sign, and also the `0x`
           * that `#` prefixes. Treating only the sign that way printed `%#010x` of 255 as
           * "0000000xff" where C gives "0x000000ff". Octal's `#` needs no such care: the 0 it
           * prepends is an ordinary digit and belongs with the rest.
           */
          const head = (/^([-+ ]?)(0[xX])?/.exec(body) ?? ['', '', ''])[0];
          const rest = body.slice(head.length);
          body = head + '0'.repeat(+width - body.length) + rest;
        } else body = body.padStart(+width);
      }
    } else if (width) {
      body = flags.includes('-') ? body.padEnd(+width) : body.padStart(+width);
    }
    out += body;
  }
  return out;
}

/**
 * One integer argument, at the width the conversion asks for. Returns a Number for 32-bit and a
 * BigInt for 64-bit, because neither JS type converts to the other implicitly — `nextArg() | 0` on a
 * BigInt throws outright, which is how `%lld` announced itself.
 */
function intArg(v, bits, signed) {
  if (bits === 64) {
    const b = typeof v === 'bigint' ? v : BigInt(Math.trunc(Number(v) || 0));
    return signed ? BigInt.asIntN(64, b) : BigInt.asUintN(64, b);
  }
  const n = typeof v === 'bigint' ? Number(BigInt.asIntN(32, v)) : (v | 0);
  if (bits === 16) return signed ? (n << 16) >> 16 : n & 0xffff;
  return signed ? (n | 0) : (n >>> 0);
}

/**
 * `%.*f`, expanded EXACTLY.
 *
 * Two things this has to get right, and the arithmetic of doubles gives neither for free.
 *
 * The tie. C rounds a tie to EVEN (IEEE round-to-nearest-even) and `toFixed` rounds away from zero,
 * so `printf("%.0f", 2.5)` is "2" in C and "3" from toFixed -- measured against glibc, not assumed.
 *
 * The magnitude. `printf("%.99f", -1e308)` prints all 309 integer digits, and no amount of care with
 * doubles will produce them: `1e308 * 1e99` is Infinity, and `String` of anything past 1e21 comes
 * back in exponential notation. Lua's own strings.lua:272 asserts on the length of exactly that.
 *
 * So the expansion runs in BigInt. A double IS an exact binary rational -- m * 2^e for integers m
 * and e -- so `value * 10^p` is an exact ratio, and rounding it is a comparison of two integers
 * rather than a floating-point guess. There is no double rounding left to worry about, which the
 * scaled-multiply version had by construction.
 */
/**
 * The minus sign of a negative zero, which JavaScript drops on the way to text.
 *
 * `String(-0)` is "0" and `(-0).toExponential(2)` is "0.00e+0"; C prints "-0" and "-0.00e+00". The
 * value itself survives -- `1/-0` is -Infinity here as everywhere -- so this is purely a formatting
 * loss, and the only place it can be repaired is at the point of formatting. `fixed()` already had
 * to handle it separately, which is what made it worth naming.
 *
 * Lua found it through `%a`. Its hex-float writer special-cases zero as `l_sprintf(buff, sz,
 * LUA_NUMBER_FMT "x0p+0", x)` -- so the sign of `string.format("%a", -0.0)` comes out of OUR `%g`,
 * three layers away from anything that mentions hexadecimal. The same bug made `tostring(-0.0)`
 * print "0.0" instead of "-0.0", since that is `%.14g` too.
 */
const signOfZero = (v) => (Object.is(v, -0) ? '-' : '');

/**
 * `%a`, as glibc prints it: 0x1.6p-1 -- a leading 1 (0 for zero and for subnormals, which keep the
 * exponent -1022), the fraction in hex without its trailing zeros, the exponent in decimal with its
 * sign. With a precision, the fraction is rounded to that many digits, half to even, and a carry
 * reaches the leading digit (`%.0a` of 1.5 is 0x2p+0).
 */
const hexFloat = (v, prec) => {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, v);
  const hi = dv.getUint32(0), lo = dv.getUint32(4);
  const sign = hi >>> 31 ? '-' : '';
  const bexp = (hi >>> 20) & 0x7ff;
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let lead = bexp === 0 ? 0n : 1n;
  const exp = bexp === 0 ? (mant === 0n ? 0 : -1022) : bexp - 1023;
  let digits;
  if (prec === null) digits = mant.toString(16).padStart(13, '0').replace(/0+$/, '');
  else {
    if (prec < 13) {
      const shift = BigInt(4 * (13 - prec)), half = 1n << (shift - 1n);
      let q = mant >> shift;
      const rem = mant & ((1n << shift) - 1n);
      // Half to even, and with no fraction digit left the digit to make even is the leading one.
      if (rem > half || (rem === half && ((prec ? q : lead) & 1n))) q++;
      if (q >> BigInt(4 * prec)) { lead += 1n; q &= (1n << BigInt(4 * prec)) - 1n; }
      mant = q;
    } else mant <<= BigInt(4 * (prec - 13));
    digits = prec ? mant.toString(16).padStart(prec, '0') : '';
  }
  return `${sign}0x${lead}${digits ? '.' + digits : ''}p${exp < 0 ? '-' : '+'}${Math.abs(exp)}`;
};

/**
 * What C prints for a value that is not a number: "nan", "inf", "-inf" -- and the uppercase
 * conversions get "NAN"/"INF" for free, because they upper-case the whole body afterwards.
 *
 * `fixed()` had this right and `%e`/`%g` did not, so `printf("%g", 1.0/0.0)` produced the JavaScript
 * spelling "Infinity". Lua's strings.lua:329 asserts `string.format("%a", 1/0)` starts with "inf",
 * and its hex-float writer delegates the non-finite case to `%g` -- the same three-layer path that
 * exposed the negative zero above. Returning null means "an ordinary number, carry on".
 */
const nonFinite = (v) => (Number.isNaN(v) ? 'nan' : Number.isFinite(v) ? null : (v > 0 ? 'inf' : '-inf'));

/**
 * `%g` / `%G`, by the rule C states rather than by whatever `toPrecision` happens to do.
 *
 * C99 7.19.6.1p8: with precision P (a P of 0 counts as 1) and X the decimal exponent the value would
 * have in style e -- style f is used with precision P-1-X when P > X >= -4, and style e with
 * precision P-1 otherwise. Trailing zeros are then removed from the fractional part unless `#`.
 *
 * The old one-liner, `String(Number(v.toPrecision(P)))`, agrees with that surprisingly often, which
 * is why it survived: it is right for 0.1, for 100, for 1e30. It is wrong exactly where the two
 * disagree about the crossover, and `printf("%.1g", 1024)` is such a place -- X is 3 and P is 1, so
 * C picks style e and prints "1e+03" while `String(1000)` prints "1000". Lua's strings.lua:361
 * asserts that one. It also wrote one-digit exponents, where C writes at least two.
 */
function gStyle(v, P, alt) {
  const p = P < 1 ? 1 : P;
  const style = expo(v, p - 1), X = Number(style.split('e')[1]);
  // Only one of these two branches loses the sign of a negative zero: `fixed` carries it, and
  // `toExponential` does not. Adding it at the call site instead gave `%g` of -0.0 as "--0".
  let body = (p > X && X >= -4)
    ? fixed(v, Math.max(0, p - 1 - X))
    : signOfZero(v) + style;
  if (!alt) {
    // Only the mantissa's fractional zeros go, and the point with them if nothing is left after it.
    const e = body.search(/[eE]/);
    let mant = e < 0 ? body : body.slice(0, e);
    const exp = e < 0 ? '' : body.slice(e);
    if (mant.includes('.')) mant = mant.replace(/0+$/, '').replace(/\.$/, '');
    body = mant + exp;
  }
  return body.replace(/e([-+])(\d)$/, 'e$10$2');
}

/**
 * toExponential as C rounds it: half to even where JavaScript rounds half up (`%.0e` of 2.5 is 2e+00), and with
 * any number of digits where JavaScript stops at 100.
 */
function expo(v, p) {
  if (p < 100) {
    // Only a value exactly half way differs, and one digit more then writes it exactly, ending in 5.
    const next = p < 99 ? v.toExponential(p + 1) : null;
    if (next !== null && !(/5e/.test(next) && Number(next) === v)) return v.toExponential(p);
  }
  if (v === 0) return `0${p ? `.${'0'.repeat(p)}` : ''}e+0`;
  const { m, e } = bitsOf(Math.abs(v));
  let X = Number(v.toExponential(20).split('e')[1]);
  for (;;) {
    const shift = p - X;
    let num = m * (e > 0 ? 1n << BigInt(e) : 1n), den = e < 0 ? 1n << BigInt(-e) : 1n;
    if (shift > 0) num *= 10n ** BigInt(shift); else den *= 10n ** BigInt(-shift);
    let q = num / den;
    const r2 = (num % den) * 2n;
    if (r2 > den || (r2 === den && (q & 1n) === 1n)) q += 1n;
    const digits = q.toString();
    if (digits.length > p + 1) { X++; continue; }
    if (digits.length < p + 1) { X--; continue; }
    return `${v < 0 ? '-' : ''}${digits[0]}${p ? `.${digits.slice(1)}` : ''}e${X < 0 ? '-' : '+'}${Math.abs(X)}`;
  }
}

/** m * 2^e, read straight out of a positive double's bits: 1 sign, 11 exponent, 52 mantissa. */
function bitsOf(a) {
  const buf = new DataView(new ArrayBuffer(8));
  buf.setFloat64(0, a);
  const bits = buf.getBigUint64(0);
  const rawExp = Number((bits >> 52n) & 0x7ffn);
  const frac52 = bits & 0xfffffffffffffn;
  // A subnormal has no implicit leading 1, and its exponent is fixed at the smallest one.
  return { m: rawExp === 0 ? frac52 : (frac52 | 0x10000000000000n), e: rawExp === 0 ? -1074 : rawExp - 1075 };
}

function fixed(v, p) {
  const nf = nonFinite(v);
  if (nf !== null) return nf;
  const neg = v < 0 || Object.is(v, -0);
  const a = Math.abs(v);

  const { m, e } = bitsOf(a);
  const pow10 = 10n ** BigInt(p);
  let q;
  if (e >= 0) {
    q = m * (1n << BigInt(e)) * pow10;          // exact; nothing to round
  } else {
    const den = 1n << BigInt(-e);
    const num = m * pow10;
    q = num / den;
    const r2 = (num % den) * 2n;
    // Half to even, which is what C does and what a comparison of integers can decide exactly.
    if (r2 > den || (r2 === den && (q & 1n) === 1n)) q += 1n;
  }

  const digits = q.toString().padStart(p + 1, '0');
  const int = p ? digits.slice(0, -p) : digits;
  const frac = p ? digits.slice(-p) : '';
  return (neg ? '-' : '') + int + (p ? '.' + frac : '');
}

/**
 * Replace the deterministic clock with a real, scalable one that does not spin.
 *
 * A DOS program of this era paces itself by busy-waiting on a clock, and MAME 0.1 does exactly that
 * (machine.c, `Z80_Interrupt`). Two ways to host that, both wrong on their own:
 *
 *   * a deterministic per-call counter — the wait exits immediately, the program's own timing is
 *     neutralised, and the host has to impose a frame rate from outside. Reproducible, unfaithful.
 *   * a real clock — the wait becomes a genuine spin loop that burns a whole core for the rest of
 *     every frame. Faithful, and exactly what the program did on real hardware, which is precisely
 *     why it is wasteful here.
 *
 * This is the third option: the clock returns real elapsed time, and when it is being polled in a
 * tight loop it SLEEPS before answering. The program sees monotonic real time and its own throttle
 * does the pacing, at the rate the program itself chose; nothing spins. The trick is only possible
 * because the clock is a function call into the runtime — there is no instruction stream to watch.
 *
 * `speed` scales it, which is how a speed control should work: lie about time, the way DOSBox does,
 * rather than fight the program's throttle from outside. At 200% the program's wait is satisfied
 * twice as fast. At 0 (unlimited) time races ahead so no wait is ever satisfied slowly.
 *
 * NOT the default, and never in the gates: this is where reproducibility is traded for faithfulness,
 * and that trade belongs to an interactive host only.
 */
/*
 * C's pow, where it differs from Math.pow: pow(1, y) is 1 for every y, NaN included, and pow(-1, +-inf)
 * is 1 (C99 F.9.4.4); JavaScript answers NaN for both. pow(1, 1.0/0) -- a geometric mean over no
 * numbers -- printed nan.
 */
function cPow(x, y) {
  if (x === 1 || y === 0) return 1;
  if (x === -1 && (y === Infinity || y === -Infinity)) return 1;
  return Math.pow(x, y);
}
/** To nearest, ties to even, as a double. */
function roundTiesEven(x) {
  if (!Number.isFinite(x)) return x;
  const r = Math.round(x);
  return (Math.abs(x % 1) === 0.5 && r % 2 !== 0) ? r - 1 : (r === 0 ? 0 * x : r);
}

function lrintTiesEven(x) {
  const r = Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x);
  return Number.isFinite(r) && r >= -2147483648 && r <= 2147483647 ? r | 0 : -2147483648;
}

export function installRealClock(M, { now, speed = () => 100, paused = () => false } = {}) {
  const clockNow = now || (() => performance.now());
  let wall = clockNow();          // host time at the last advance
  let micros = 0;                 // guest time elapsed, in microseconds

  function advance() {
    const t = clockNow();
    const pct = speed();
    if (paused()) { wall = t; return micros; }        // a paused program's clock must not run on
    if (pct <= 0) {
      // Unlimited: hand out a large jump, so any "has enough time passed" test says yes at once and
      // the program's own throttle never waits.
      micros += 1e6;
    } else {
      micros += (t - wall) * 1000 * pct / 100;
    }
    wall = t;
    return micros;
  }

  // A virtual PC (src/env/pcirq.js) has one time, its interrupts': its host holds that to the wall.
  if (!M.vclock) M.rt.clock = () => { M.pollThreads?.(); const us = advance(); return (M.clockOf ? M.clockOf(us) : us) >>> 0; };
  /*
   * gettimeofday too, from the same scaled clock. Doom times itself with it rather than with clock(),
   * so leaving it on the deterministic counter meant Doom ran as fast as the host could go — the same
   * "not a game, a blur" that the pacer exists to prevent.
   */
  M.rt.gettimeofday = (tv, _tz) => {
    checkLeash(M);
    // the program asks the time: the threads due by now run first (threads.js)
    M.pollThreads?.();
    // EPOCH_US for the same reason as the deterministic one: tv_sec must never be zero.
    const us = advance() + EPOCH_US;
    if (tv) {
      M.mod.dv.setInt32(tv, Math.floor(us / 1e6), true);
      M.mod.dv.setInt32(tv + 4, Math.floor(us % 1e6), true);
    }
    return 0;
  };
  M.rt.uclock = () => BigInt(Math.round(advance() * 1.19318));   // µs -> PIT ticks at 1193180 Hz
  /*
   * `micros` is the guest time as last handed out; `now` advances it to the present first. A device
   * that keeps real time on its own (src/env/allegro.js's DAC) must read `now`: msdos.c's stream wait
   * polls the play cursor and never asks the time, so a cursor driven by `micros` stood still and the
   * loop never ended -- a freeze that came or not with when the loop happened to be entered.
   */
  M.realClock = { micros: () => micros, now: advance };
}

/**
 * Turn the guest's spin-wait loops into sleeping waits, without knowing anything about the loops.
 *
 * A DOS program of this era waits by polling. MAME 0.1 alone has
 *
 *     do { curr = uclock(); } while ((curr - prev) < UCLOCKS_PER_SEC/drv->frames_per_second);
 *     while (osd_key_pressed(OSD_KEY_P));            // wait for key release, three times over
 *
 * The runtime cannot see a loop — but it does see every call into a service, and that is enough. A
 * service called over and over with NO FRAME PRESENTED in between is a program that is waiting, not
 * a program making progress: in normal play `osd_key_pressed` is asked a dozen times per frame and
 * the frame counter moves; inside a release-wait it is asked thousands of times and nothing moves.
 *
 * Past the threshold each call parks for a millisecond, so the loop runs about a thousand times a
 * second instead of millions, and the core goes idle. The program's own logic is untouched — it is
 * still polling, it still decides when to stop.
 *
 * The threshold has to be MEASURED, not chosen. Too low and a timer-calibration loop — the kind that
 * counts iterations per tick — concludes the machine is a thousand times slower than it is, which is
 * the trap an x86 emulator hit with Wolf3D. Too high and the core burns for longer than it needs to.
 *
 * What this deliberately does NOT catch: a loop that never calls the runtime at all, `while (1);`
 * being the honest example. Nothing here can see it, because nothing here is called. The only recourse
 * is terminating the worker, and the general fix would be a safepoint on loop back-edges in the
 * emitted code — measured elsewhere as a real cost on emitted-code speed, so it waits until
 * something needs it.
 */
export function installSpinDamping(M, {
  park = () => {}, frame, now = () => performance.now(),
  threshold = 256, sleepMs = 1, landingMs = 1.2, services,
} = {}) {
  /*
   * `services` may be a list (all sharing `threshold`) or a map of name -> threshold. Per-service is
   * not fussiness: the thresholds differ by two orders of magnitude for a measured reason. A frame's
   * legitimate polling of `osd_key_pressed` peaked at 21 over 400 frames of Pac-Man, but a program
   * asks the clock once or twice a frame — so a threshold high enough for the keyboard left 4096
   * clock calls spinning before every single frame's wait, which measured as ~0.6 ms of pure
   * overhead per frame and held the rate to 58 fps.
   */
  const limit = Array.isArray(services)
    ? Object.fromEntries(services.map(n => [n, threshold]))
    : services;
  let lastName = '', run = 0, lastFrame = -1, runStart = 0, lastAt = 0;
  // maxRun per service CALIBRATES the threshold: the longest run of consecutive calls seen inside one
  // frame, so the threshold has to sit above the largest legitimate one.
  const stats = { parks: 0, spins: 0, calls: 0, maxRun: Object.create(null), learned: Object.create(null) };

  for (const name of Object.keys(limit)) {
    const inner = M.rt[name];
    if (typeof inner !== 'function') continue;
    // On a virtual PC (src/env/pcirq.js) the loop's own iterations are what moves its clock.
    if (name === 'clock' && M.vclock) continue;
    stats.maxRun[name] = 0;
    stats.learned[name] = 0;

    M.rt[name] = function (...args) {
      const f = frame();
      if (name !== lastName || f !== lastFrame) {
        // A run just ended: remember how long it took, because that is the program's own deadline,
        // observed rather than declared. This is the only source for it — the loop's exit condition
        // is invisible from here.
        // `lastAt`, not `now()`: the run ended at its LAST CALL, and we only notice here — which can
        // be a whole frame of emulation later. Measuring to this moment learned the frame PERIOD
        // (~17.5 ms) instead of the wait (~16 ms), so the landing window sat past the deadline and
        // the rate stayed stuck at 57 fps.
        // `>=`, not `>`: the run counter is CLAMPED to the limit once damping starts, so a strict
        // comparison was never true and this never recorded anything. The landing window silently did
        // nothing for three measurements — `spins` stayed at 0 and every `learned` at 0, which is how
        // it was caught.
        if (lastName && run >= limit[lastName]) stats.learned[lastName] = lastAt - runStart;
        lastName = name; lastFrame = f; run = 0; runStart = now();
      }
      run++;
      if (run > stats.maxRun[name]) stats.maxRun[name] = run;

      if (run > limit[name]) {
        run = limit[name];                          // stay damped for as long as it keeps asking
        const elapsed = now() - runStart;
        const target = stats.learned[name];
        /*
         * Park, except in a narrow window around the moment this wait ended LAST time, where we let
         * the calls through and let the loop spin.
         *
         * The reason is measured: Atomics.wait does not honour a sub-millisecond timeout — asking for
         * 0.25 ms still costs about one — so parking right up to the deadline overshoots it and the
         * frame rate came out at 55-59 instead of 60. Sleeping through the bulk of the wait and
         * spinning only the last millisecond lands on it, and costs about 6% of one core rather than
         * a whole one.
         *
         * Outside that window it parks, which is what keeps an UNPREDICTABLE wait — a key release,
         * which lasts as long as a finger does — from spinning at all.
         */
        const landing = target > landingMs && elapsed > target - landingMs && elapsed < target + landingMs;
        if (landing) stats.spins++;
        else { stats.parks++; park(sleepMs); }
      }
      stats.calls++;
      lastAt = now();
      return inner.apply(this, args);
    };
  }

  M.spinDamping = stats;
}

const nextBits = new DataView(new ArrayBuffer(8));
const DIRENT_BYTES = 257;                                // struct dirent (headers.js): d_name[256], d_type

/** inet_pton's and inet_ntop's texts, as glibc reads and writes them: a dotted quad is decimal, without leading zeros. */
function in4Bytes(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  return m && m.slice(1).every((p) => +p < 256 && (p === '0' || p[0] !== '0')) ? m.slice(1).map(Number) : null;
}
function in6Bytes(s) {
  const half = (t) => {
    if (t === '') return [];
    const out = [], parts = t.split(':');
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].includes('.') && i === parts.length - 1) { const v4 = in4Bytes(parts[i]); if (!v4) return null; out.push(...v4); continue; }
      if (!/^[0-9a-fA-F]{1,4}$/.test(parts[i])) return null;
      const v = parseInt(parts[i], 16);
      out.push(v >> 8, v & 255);
    }
    return out;
  };
  const sides = s.split('::');
  if (sides.length > 2 || (sides.length === 2 && sides[0].includes('.'))) return null;
  const a = half(sides[0]), b = sides.length === 2 ? half(sides[1]) : [];
  if (!a || !b) return null;
  const n = a.length + b.length;
  return sides.length === 1 ? (n === 16 ? a : null) : n <= 14 ? [...a, ...new Array(16 - n).fill(0), ...b] : null;
}
function in6Text(b) {
  const w = Array.from({ length: 8 }, (_v, i) => (b[2 * i] << 8) | b[2 * i + 1]);
  let at = -1, len = 1;                                    // the first longest run of two zeros or more
  for (let i = 0; i < 8; i++) { let n = 0; while (i + n < 8 && !w[i + n]) n++; if (n > len) { at = i; len = n; } }
  const v4 = at === 0 && (len === 6 || (len === 7 && w[7] !== 1) || (len === 5 && w[5] === 0xffff));
  const words = v4 ? [...w.slice(0, 6).map((v) => v.toString(16)), `${b[12]}.${b[13]}.${b[14]}.${b[15]}`] : w.map((v) => v.toString(16));
  if (at < 0) return words.join(':');
  const end = Math.min(at + len, v4 ? 6 : 8);
  return `${words.slice(0, at).join(':')}::${words.slice(end).join(':')}`;
}
