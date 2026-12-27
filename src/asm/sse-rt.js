// sse-rt.js — the SSE registers of the machine (M.x86.s), for Visual C++ inline assembly (src/asm/msvc.js): the
// single-precision instructions of a Pentium III, as the Intel SDM (vol. 2) states them.
//
// Register 8 is a scratch a memory operand is loaded into. MXCSR is the one a program starts with -- round to
// nearest, every exception masked, no flush to zero -- and nothing here changes it. The approximations RCPPS and
// RSQRTPS are not here: their low bits are each processor's own.
import { MM_SCRATCH } from './msvc-rt.js';

/** The two-operand instructions, each a method of makeSSE() on (d, s): the packed form, and the scalar `ss` one. */
const ARITH = ['add', 'sub', 'mul', 'div', 'min', 'max', 'sqrt'];
const CMP = ['eq', 'lt', 'le', 'unord', 'neq', 'nlt', 'nle', 'ord'];
export const SSE_PACKED = new Set([...ARITH.map((o) => `${o}ps`), ...CMP.map((o) => `cmp${o}ps`), 'andps', 'andnps', 'orps', 'xorps', 'unpcklps', 'unpckhps']);
export const SSE_SCALAR = new Set([...ARITH.map((o) => `${o}ss`), ...CMP.map((o) => `cmp${o}ss`)]);
export const SSE_CMP = CMP;

export function makeSSE() {
  const buf = new ArrayBuffer(16 * 9), f = new Float32Array(buf), u = new Uint32Array(buf);
  const isNaNBits = (b) => (b & 0x7fffffff) > 0x7f800000;
  /** One lane of an arithmetic result: a NaN is the first operand that is one, made quiet, else the NEGATIVE default. */
  const put = (d, v, a, b) => { if (v === v) f[d] = v; else u[d] = isNaNBits(a) ? (isNaNBits(b) ? X.twoNaNs(a, b) : a) | 0x400000 : isNaNBits(b) ? b | 0x400000 : 0xffc00000; };
  const X = {
    buf, f, u,
    /** Which of two NaNs an operation gives: the first operand's (SDM vol. 1, table 4-7), not the x87's rule. */
    twoNaNs: (a) => a,
    ld: (a, b, c, e) => { const o = MM_SCRATCH * 4; u[o] = a; u[o + 1] = b; u[o + 2] = c; u[o + 3] = e; },
    movaps: (d, s) => { d *= 4; s *= 4; u[d] = u[s]; u[d + 1] = u[s + 1]; u[d + 2] = u[s + 2]; u[d + 3] = u[s + 3]; },
    movss: (d, s) => { u[d * 4] = u[s * 4]; },
    get: (r, k) => u[r * 4 + k],
    set: (r, k, v) => { u[r * 4 + k] = v; },
    shufps: (d, s, i) => {
      d *= 4; s *= 4;
      const a = u[d + (i & 3)], b = u[d + ((i >> 2) & 3)], c = u[s + ((i >> 4) & 3)], e = u[s + ((i >> 6) & 3)];
      u[d] = a; u[d + 1] = b; u[d + 2] = c; u[d + 3] = e;
    },
    unpcklps: (d, s) => { d *= 4; s *= 4; const a = u[d + 1], b = u[s], c = u[s + 1]; u[d + 1] = b; u[d + 2] = a; u[d + 3] = c; },
    unpckhps: (d, s) => { d *= 4; s *= 4; const a = u[d + 2], b = u[s + 2], c = u[d + 3], e = u[s + 3]; u[d] = a; u[d + 1] = b; u[d + 2] = c; u[d + 3] = e; },
    movmskps: (s) => { s *= 4; return (u[s] >>> 31) | ((u[s + 1] >>> 31) << 1) | ((u[s + 2] >>> 31) << 2) | ((u[s + 3] >>> 31) << 3); },
    cvtsi2ss: (d, v) => { f[d * 4] = v | 0; },
    /** To an integer: truncated, or rounded to nearest even; the integer indefinite when it does not fit. */
    toInt: (s, trunc) => {
      const v = f[s * 4];
      let r = Math.trunc(v);
      if (!trunc) { const x = Math.abs(v - r); if (x > 0.5 || (x === 0.5 && r % 2 !== 0)) r += v < 0 ? -1 : 1; }
      return r >= -2147483648 && r < 2147483648 ? r | 0 : -2147483648;
    },
    /** What `src/ir/sse.js` asks: the bits of a NaN result, from the operands and, for one that is a NaN, its bits. */
    nan: (a, an, b, bn) => (a !== a ? (b !== b ? X.twoNaNs(an >>> 0, bn >>> 0) : an) | 0x400000 : b !== b ? bn | 0x400000 : 0xffc00000 | 0),
    int: (v, trunc) => { f[MM_SCRATCH * 4] = v; return X.toInt(MM_SCRATCH, trunc); },
    must: (a, b) => { if ((a | 0) !== (b | 0)) throw new Error(`sse: ${(a >>> 0).toString(16)} on one side, ${(b >>> 0).toString(16)} on the other`); },
    /** COMISS: 0 greater, 1 less, 2 equal, 3 unordered. */
    com: (a, b) => { const x = f[a * 4], y = f[b * 4]; return x > y ? 0 : x < y ? 1 : x === y ? 2 : 3; },
  };
  const both = (name, ps, lane) => {
    X[`${name}ps`] = ps;
    X[`${name}ss`] = (d, s) => lane(d * 4, s * 4);
  };
  const arith = (name, op) => {
    const lane = (d, s) => put(d, op(f[d], f[s]), u[d], u[s]);
    both(name, (d, s) => { d *= 4; s *= 4; lane(d, s); lane(d + 1, s + 1); lane(d + 2, s + 2); lane(d + 3, s + 3); }, lane);
  };
  // The commonest, written out: a lane at a time with no call in between.
  const hot = (name, line) => {
    const scalar = line(''), packed = ['', '+1', '+2', '+3'].map(line).join('');
    both(name, new Function('f', 'u', 'put', `return (d,s)=>{d*=4;s*=4;let v;${packed}}`)(f, u, put), new Function('f', 'u', 'put', `return (d,s)=>{let v;${scalar}}`)(f, u, put));
  };
  for (const [name, op] of [['add', '+'], ['sub', '-'], ['mul', '*']]) hot(name, (k) => `v=f[d${k}]${op}f[s${k}];if(v===v)f[d${k}]=v;else put(d${k},v,u[d${k}],u[s${k}]);`);
  arith('div', (a, b) => a / b);
  // The source alone: its own NaN, or the default for a negative number.
  const root = (d, s) => put(d, Math.sqrt(f[s]), u[s], 0);
  both('sqrt', (d, s) => { d *= 4; s *= 4; for (let k = 0; k < 4; k++) root(d + k, s + k); }, root);
  // MINPS and MAXPS give the SOURCE for a NaN on either side and for two zeros, bits as they are.
  const min = (d, s) => { if (!(f[d] < f[s])) u[d] = u[s]; }, max = (d, s) => { if (!(f[d] > f[s])) u[d] = u[s]; };
  both('min', (d, s) => { d *= 4; s *= 4; for (let k = 0; k < 4; k++) min(d + k, s + k); }, min);
  both('max', (d, s) => { d *= 4; s *= 4; for (let k = 0; k < 4; k++) max(d + k, s + k); }, max);
  for (const [name, op] of [['and', (a, b) => a & b], ['andn', (a, b) => ~a & b], ['or', (a, b) => a | b], ['xor', (a, b) => a ^ b]]) {
    X[`${name}ps`] = (d, s) => { d *= 4; s *= 4; for (let k = 0; k < 4; k++) u[d + k] = op(u[d + k], u[s + k]); };
  }
  const unord = (a, b) => a !== a || b !== b;
  const T = { eq: (a, b) => a === b, lt: (a, b) => a < b, le: (a, b) => a <= b, unord, neq: (a, b) => a !== b, nlt: (a, b) => !(a < b), nle: (a, b) => !(a <= b), ord: (a, b) => !unord(a, b) };
  for (const name of CMP) {
    const t = T[name], lane = (d, s) => { u[d] = t(f[d], f[s]) ? 0xffffffff : 0; };
    both(`cmp${name}`, (d, s) => { d *= 4; s *= 4; for (let k = 0; k < 4; k++) lane(d + k, s + k); }, lane);
  }
  return X;
}
