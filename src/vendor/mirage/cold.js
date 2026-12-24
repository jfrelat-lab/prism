// cold.js — an interpreter for 32-bit flat code the recompiler has not compiled yet.
//
// Most of a program's start runs a few times: of the 25,000 blocks of CRuby's or CPython's, half run fewer than ten.
// Compiling one (the translation, then V8's parse and first run) costs what interpreting it some thousand
// instructions does. So a block of a flat 32-bit program (MIRAGE-LINUX, MIRAGE-WIN32: user mode, 4 GiB segments)
// starts as a list of decoded instructions, each { f, ... } with f its function, and is compiled once it has run
// COLD_HOT instructions (recompiler.js, _cold), as src/cpu64 does.
//
// Each function does what the code translate() emits does, through the same flag helpers of cpu.js, the flags the
// architecture leaves undefined included; tools/fuzz-cold.js holds the two together. What is not here (segment loads,
// system instructions, MMX, the rarer SSE) ends the list before it, and the recompiler compiles from there at once.
//
// A function returns true when it left the block (a fault raised: EIP is the handler's), else nothing. A page fault is
// thrown out of it with the registers as they were before the instruction, or, in a repeated string instruction, as the
// iterations done left them.

import { SS, DS, FS } from './cpu.js';
import { SSE, SSE_TABLE, XMM_SCRATCH } from './sse.js';

/** The instructions of a list, at most. */
const MAXCOLD = 64;
/** What ends a list: a jump, a call, a return, an interrupt. */
class Op {
  constructor(ip) {
    this.f = null; this.ip = ip; this.next = 0; this.sz = 32; this.r = 0; this.rm = -1;   // rm: the register operand, or -1: memory
    this.base = -1; this.idx = -1; this.mul = 1; this.disp = 0; this.seg = -1;               // [base + idx * mul + disp], seg: FS or GS
    this.imm = 0; this.k = 0; this.end = false;
  }
}

// ---- operands ----
/** The segment FS or GS names, whose limit is not the flat one: a #GP, as translate()'s limit check raises. */
const LIMIT = { segment: true };
function ea(cpu, op) {
  const r = cpu.reg;
  let a = op.disp;
  if (op.base >= 0) a += r[op.base];
  if (op.idx >= 0) a += r[op.idx] * op.mul;
  if (op.seg < 0) return a >>> 0;
  a >>>= 0;
  if (cpu.limit[op.seg] !== 0xffffffff && a + (op.sz >> 3) - 1 > cpu.limit[op.seg] || a < cpu.limLo[op.seg]) throw LIMIT;
  return (cpu.base[op.seg] + a) >>> 0;
}
function ld32(cpu, a) {
  const m = cpu.mem;
  if ((a & 4095) < 4093) { const o = m.rdOfs[a >>> 12]; if (o !== -1) return m.dv.getUint32((o + a) >>> 0, true); }
  return m.r32(a) >>> 0;
}
function st32(cpu, a, v) {
  const m = cpu.mem;
  if ((a & 4095) < 4093) { const o = m.wrOfs[a >>> 12]; if (o !== -1) { m.dv.setUint32((o + a) >>> 0, v, true); return; } }
  m.w32(a, v);
}
const load = (cpu, a, sz) => (sz === 32 ? ld32(cpu, a) : sz === 8 ? cpu.mem.r8(a) : cpu.mem.r16(a));
const store = (cpu, a, sz, v) => { if (sz === 32) st32(cpu, a, v); else if (sz === 8) cpu.mem.w8(a, v & 0xff); else cpu.mem.w16(a, v & 0xffff); };
const getR = (cpu, i, sz) => (sz === 32 ? cpu.reg[i] : sz === 16 ? cpu.reg[i] & 0xffff : i < 4 ? cpu.reg[i] & 0xff : (cpu.reg[i - 4] >>> 8) & 0xff);
const setR = (cpu, i, sz, v) => {
  const r = cpu.reg;
  if (sz === 32) r[i] = v;
  else if (sz === 16) r[i] = (r[i] & ~0xffff) | (v & 0xffff);
  else if (i < 4) r[i] = (r[i] & ~0xff) | (v & 0xff);
  else r[i - 4] = (r[i - 4] & ~0xff00) | ((v & 0xff) << 8);
};
/** The r/m operand read; `at` is where a memory one is, for the write that follows (setE). */
let at = 0;
const getE = (cpu, op) => (op.rm >= 0 ? getR(cpu, op.rm, op.sz) : load(cpu, at = ea(cpu, op), op.sz));
const setE = (cpu, op, v) => { if (op.rm >= 0) setR(cpu, op.rm, op.sz, v); else store(cpu, at, op.sz, v); };
const cut = (v, sz) => (sz === 32 ? v >>> 0 : sz === 16 ? v & 0xffff : v & 0xff);

function push(cpu, v) { const a = (cpu.reg[4] - 4) >>> 0; st32(cpu, a, v); cpu.reg[4] = a; }
function pop(cpu) { const a = cpu.reg[4], v = ld32(cpu, a); cpu.reg[4] = a + 4; return v; }

/** The condition codes of Jcc, SETcc and CMOVcc, from the flags. */
function cond(f, cc) {
  let c;
  switch (cc >> 1) {
    case 0: c = f & 0x800; break;
    case 1: c = f & 1; break;
    case 2: c = f & 0x40; break;
    case 3: c = f & 0x41; break;
    case 4: c = f & 0x80; break;
    case 5: c = f & 4; break;
    case 6: c = ((f >>> 7) ^ (f >>> 11)) & 1; break;
    default: c = (f & 0x40) | (((f >>> 7) ^ (f >>> 11)) & 1);
  }
  return (c !== 0) !== ((cc & 1) === 1);
}

// ---- the ALU group ----
const calc = (k, a, b, c) => { switch (k) { case 0: return a + b; case 1: return a | b; case 2: return a + b + c; case 3: return a - b - c; case 4: case 8: return a & b; case 6: return a ^ b; default: return a - b; } };
function flags(cpu, k, sz, a, b, c, r) {
  switch (k) {
    case 0: if (sz === 32) cpu.setAdd32(a, b, r); else if (sz === 8) cpu.setAdd8(a, b, r); else cpu.setAdd16(a, b, r); return;
    case 2: cpu.setAdc(a, b, c, r, sz); return;
    case 3: cpu.setSbb(a, b, c, r, sz); return;
    case 5: case 7: if (sz === 32) cpu.setSub32(a, b, r); else if (sz === 8) cpu.setSub8(a, b, r); else cpu.setSub16(a, b, r); return;
    default: if (sz === 32) cpu.setLogic32(r); else if (sz === 8) cpu.setLogic8(r); else cpu.setLogic16(r);
  }
}
/** k: 0-7 as the opcodes number them, 8 TEST. E op= G; G op= E; E op= imm. */
function aluEG(cpu, op) { const { k, sz } = op, c = cpu.flags & 1, a = getE(cpu, op), b = getR(cpu, op.r, sz), r = cut(calc(k, a, b, c), sz); if (k < 7) setE(cpu, op, r); flags(cpu, k, sz, a, b, c, r); }
function aluGE(cpu, op) { const { k, sz } = op, c = cpu.flags & 1, b = getE(cpu, op), a = getR(cpu, op.r, sz), r = cut(calc(k, a, b, c), sz); if (k < 7) setR(cpu, op.r, sz, r); flags(cpu, k, sz, a, b, c, r); }
function aluEI(cpu, op) { const { k, sz } = op, c = cpu.flags & 1, a = getE(cpu, op), b = op.imm, r = cut(calc(k, a, b, c), sz); if (k < 7) setE(cpu, op, r); flags(cpu, k, sz, a, b, c, r); }
// The commonest, alone: 32-bit registers.
const addRR = (cpu, op) => { const g = cpu.reg, a = g[op.rm], b = g[op.r], r = (a + b) >>> 0; g[op.rm] = r; cpu.setAdd32(a, b, r); };
const subRR = (cpu, op) => { const g = cpu.reg, a = g[op.rm], b = g[op.r], r = (a - b) >>> 0; g[op.rm] = r; cpu.setSub32(a, b, r); };
const cmpRR = (cpu, op) => { const g = cpu.reg, a = g[op.rm], b = g[op.r]; cpu.setSub32(a, b, (a - b) >>> 0); };
const xorRR = (cpu, op) => { const g = cpu.reg, r = (g[op.rm] ^ g[op.r]) >>> 0; g[op.rm] = r; cpu.setLogic32(r); };
const testRR = (cpu, op) => { const g = cpu.reg; cpu.setLogic32((g[op.rm] & g[op.r]) >>> 0); };
const addRI = (cpu, op) => { const g = cpu.reg, a = g[op.rm], b = op.imm, r = (a + b) >>> 0; g[op.rm] = r; cpu.setAdd32(a, b, r); };
const subRI = (cpu, op) => { const g = cpu.reg, a = g[op.rm], b = op.imm, r = (a - b) >>> 0; g[op.rm] = r; cpu.setSub32(a, b, r); };
const cmpRI = (cpu, op) => { const a = cpu.reg[op.rm], b = op.imm; cpu.setSub32(a, b, (a - b) >>> 0); };
const andRI = (cpu, op) => { const g = cpu.reg, r = (g[op.rm] & op.imm) >>> 0; g[op.rm] = r; cpu.setLogic32(r); };
const RR = [addRR, null, null, null, null, subRR, xorRR, cmpRR, testRR], RI = [addRI, null, null, null, andRI, subRI, null, cmpRI];

const incdec = (cpu, op) => {
  const { sz } = op, a = getE(cpu, op), up = op.k === 0, r = cut(up ? a + 1 : a - 1, sz);
  setE(cpu, op, r);
  if (sz === 32) { if (up) cpu.setInc32(a, r); else cpu.setDec32(a, r); } else if (up) cpu.setAdd(a, 1, r, sz, false); else cpu.setSub(a, 1, r, sz, false);
};
const notE = (cpu, op) => setE(cpu, op, cut(~getE(cpu, op), op.sz));
const negE = (cpu, op) => { const a = getE(cpu, op), r = cut(-a, op.sz); setE(cpu, op, r); cpu.setSub(0, a, r, op.sz); };
const mulE = (cpu, op) => { const v = getE(cpu, op); if (op.sz === 32) cpu.mul32(v); else if (op.sz === 16) cpu.mul16(v); else cpu.mul8(v); };
const imulE = (cpu, op) => { const v = getE(cpu, op); if (op.sz === 32) cpu.imul32(v); else if (op.sz === 16) cpu.imul16(v); else cpu.imul8(v); };
const divE = (cpu, op) => { const v = getE(cpu, op); cpu.eip = op.ip; return (op.sz === 32 ? cpu.div32(v) : op.sz === 16 ? cpu.div16(v) : cpu.div8(v)) === true; };
const idivE = (cpu, op) => { const v = getE(cpu, op); cpu.eip = op.ip; return (op.sz === 32 ? cpu.idiv32(v) : op.sz === 16 ? cpu.idiv16(v) : cpu.idiv8(v)) === true; };
const imulX = (cpu, op, a, b) => { cpu.imul16x(a, b, op.sz); setR(cpu, op.r, op.sz, cpu._mr); };
const imulGE = (cpu, op) => imulX(cpu, op, getR(cpu, op.r, op.sz), getE(cpu, op));
const imulGEI = (cpu, op) => imulX(cpu, op, getE(cpu, op), op.imm);

function shift(cpu, op) {
  const { sz } = op, v = getE(cpu, op), c = op.imm < 0 ? cpu.reg[1] & 0xff : op.imm;
  let r;
  switch (op.k) {
    case 0: r = cpu.rol(v, c, sz); break;
    case 1: r = cpu.ror(v, c, sz); break;
    case 2: r = cpu.rcl(v, c, sz); break;
    case 3: r = cpu.rcr(v, c, sz); break;
    case 5: r = cpu.shr(v, c, sz); break;
    case 7: r = cpu.sar(v, c, sz); break;
    default: r = cpu.shl(v, c, sz);
  }
  setE(cpu, op, r);
}
const shiftD = (cpu, op) => { const v = getE(cpu, op), s = getR(cpu, op.r, op.sz), c = op.imm < 0 ? cpu.reg[1] & 0xff : op.imm; setE(cpu, op, op.k === 0 ? cpu.shld(v, s, c, op.sz) : cpu.shrd(v, s, c, op.sz)); };

// ---- moves ----
const movRR = (cpu, op) => { cpu.reg[op.r] = cpu.reg[op.rm]; };
const movRM = (cpu, op) => { cpu.reg[op.r] = ld32(cpu, op.base >= 0 && op.idx < 0 && op.seg < 0 ? (cpu.reg[op.base] + op.disp) >>> 0 : ea(cpu, op)); };
const movMR = (cpu, op) => { st32(cpu, op.base >= 0 && op.idx < 0 && op.seg < 0 ? (cpu.reg[op.base] + op.disp) >>> 0 : ea(cpu, op), cpu.reg[op.r]); };
const movRI = (cpu, op) => { cpu.reg[op.rm] = op.imm; };
const movEG = (cpu, op) => { const v = getR(cpu, op.r, op.sz); if (op.rm >= 0) setR(cpu, op.rm, op.sz, v); else store(cpu, ea(cpu, op), op.sz, v); };
const movGE = (cpu, op) => setR(cpu, op.r, op.sz, getE(cpu, op));
const movEI = (cpu, op) => { if (op.rm >= 0) setR(cpu, op.rm, op.sz, op.imm); else store(cpu, ea(cpu, op), op.sz, op.imm); };
/** MOVZX, MOVSX: `sz` the source's size (ea's), k 1 when signed, imm the destination's size. */
const movx = (cpu, op) => { const v = getE(cpu, op); setR(cpu, op.r, op.imm, op.k === 0 ? v : op.sz === 8 ? (v << 24) >> 24 : (v << 16) >> 16); };
const lea = (cpu, op) => { const r = cpu.reg; let a = op.disp; if (op.base >= 0) a += r[op.base]; if (op.idx >= 0) a += r[op.idx] * op.mul; setR(cpu, op.r, op.sz, a >>> 0); };
const xchg = (cpu, op) => { const v = getE(cpu, op), g = getR(cpu, op.r, op.sz); setE(cpu, op, g); setR(cpu, op.r, op.sz, v); };
const cmov = (cpu, op) => { const v = getE(cpu, op); if (cond(cpu.flags, op.k)) setR(cpu, op.r, op.sz, v); };
const setcc = (cpu, op) => { const v = cond(cpu.flags, op.k) ? 1 : 0; if (op.rm >= 0) setR(cpu, op.rm, 8, v); else store(cpu, ea(cpu, op), 8, v); };
const nop = () => {};
const cbw = (cpu, op) => { const r = cpu.reg; if (op.sz === 32) r[0] = (r[0] << 16) >> 16; else setR(cpu, 0, 16, (r[0] << 24) >> 24); };
const cwd = (cpu, op) => { const r = cpu.reg; if (op.sz === 32) r[2] = r[0] & 0x80000000 ? 0xffffffff : 0; else setR(cpu, 2, 16, r[0] & 0x8000 ? 0xffff : 0); };
const bswap = (cpu, op) => { const b = cpu.reg[op.r]; cpu.reg[op.r] = (b << 24) | ((b & 0xff00) << 8) | ((b >>> 8) & 0xff00) | (b >>> 24); };
const cmpxchg = (cpu, op) => { const { sz } = op, d = getE(cpu, op), a = getR(cpu, 0, sz); cpu.setSub(a, d, cut(a - d, sz), sz); if (a === d) setE(cpu, op, getR(cpu, op.r, sz)); else setR(cpu, 0, sz, d); };
const xadd = (cpu, op) => {
  const { sz } = op, d = getE(cpu, op), s = getR(cpu, op.r, sz), r = cut(d + s, sz);
  if (op.rm >= 0) { setR(cpu, op.r, sz, d); setR(cpu, op.rm, sz, r); } else { store(cpu, at, sz, r); setR(cpu, op.r, sz, d); }
  cpu.setAdd(d, s, r, sz);
};
/** BSF, BSR: ZF alone, and the register left as it was for a source of 0. */
const bscan = (cpu, op) => {
  const s = getE(cpu, op);
  if (s === 0) { cpu.flags |= 0x40; return; }
  cpu.flags &= ~0x40; setR(cpu, op.r, op.sz, 31 - Math.clz32(op.k === 0 ? s & -s : s));
};
/** BT, BTS, BTR, BTC (k 0-3): imm >= 0 the bit, else register r's; in memory the byte that holds it. */
const btest = (cpu, op) => {
  const { k, sz } = op, bits = op.imm >= 0 ? op.imm : getR(cpu, op.r, sz);
  const change = (v, b) => (k === 1 ? v | (1 << b) : k === 2 ? v & ~(1 << b) : v ^ (1 << b));
  if (op.rm >= 0) {
    const b = bits & (sz - 1), v = getR(cpu, op.rm, sz);
    cpu.flags = (cpu.flags & ~1) | ((v >>> b) & 1);
    if (k !== 0) setR(cpu, op.rm, sz, change(v, b));
    return;
  }
  const ofs = sz === 16 ? (bits << 16) >> 16 : bits | 0, a = (ea(cpu, op) + (ofs >> 3)) >>> 0, b = ofs & 7, v = cpu.mem.r8(a);
  cpu.flags = (cpu.flags & ~1) | ((v >>> b) & 1);
  if (k !== 0) cpu.mem.w8(a, change(v, b) & 0xff);
};
const flag1 = (cpu, op) => { cpu.flags = ((cpu.flags & op.imm) | op.disp) ^ op.k; };          // CLC STC CMC CLD STD
const sahf = (cpu) => { cpu.flags = (cpu.flags & ~0xff) | ((cpu.reg[0] >>> 8) & 0xd5) | 2; };
const lahf = (cpu) => { cpu.reg[0] = (cpu.reg[0] & ~0xff00) | (((cpu.flags & 0xd5) | 2) << 8); };

// ---- the stack ----
const pushR = (cpu, op) => push(cpu, cpu.reg[op.rm]);
const pushE = (cpu, op) => push(cpu, getE(cpu, op));
const pushI = (cpu, op) => push(cpu, op.imm);
const popR = (cpu, op) => { const v = pop(cpu); cpu.reg[op.rm] = v; };
const leave = (cpu) => { const r = cpu.reg, a = r[5], v = ld32(cpu, a); r[4] = a + 4; r[5] = v; };

// ---- what ends a list ----
const jcc = (cpu, op) => { cpu.eip = cond(cpu.flags, op.k) ? op.imm : op.next; };
const jmp = (cpu, op) => { cpu.eip = op.imm; };
const jmpE = (cpu, op) => { cpu.eip = getE(cpu, op); };
const call = (cpu, op) => { push(cpu, op.next); cpu.eip = op.imm; };
const callE = (cpu, op) => { const t = getE(cpu, op); push(cpu, op.next); cpu.eip = t; };
const ret = (cpu, op) => { const v = pop(cpu); cpu.reg[4] += op.imm; cpu.eip = v; };
const jecxz = (cpu, op) => { cpu.eip = cpu.reg[1] === 0 ? op.imm : op.next; };
/** LOOP, LOOPE, LOOPNE (k 0xe2, 0xe1, 0xe0). */
const loop = (cpu, op) => { const c = cpu.reg[1] - 1; cpu.reg[1] = c; const z = (cpu.flags & 0x40) !== 0; cpu.eip = c !== 0 && (op.k === 0xe2 || z === (op.k === 0xe1)) ? op.imm : op.next; };
const softInt = (cpu, op) => { cpu.eip = op.ip; cpu.softInt(op.imm, op.next, op.ip); };

// ---- strings ----
/** REP MOVS and REP STOS forwards, a page at a time, as translate() has them; k 0 MOVS, 1 STOS. */
function repBlock(cpu, op) {
  const r = cpu.reg, m = cpu.mem, n = op.sz >> 3, movs = op.k === 0;
  while (r[1] !== 0) {
    const d = r[7], s = r[6], o = m.wrOfs[d >>> 12], q = movs ? m.rdOfs[s >>> 12] : 0;
    let c = Math.min(r[1], Math.floor((4096 - (d & 4095)) / n));
    if (movs) c = Math.min(c, Math.floor((4096 - (s & 4095)) / n));
    if (cpu.flags & 0x400) c = 0;
    const p = (o + d) >>> 0, e = (q + s) >>> 0, len = c * n;
    if (o === -1 || q === -1 || c === 0 || (movs && p > e && p < e + len)) { element(cpu, op); r[1]--; continue; }
    if (movs) { m.u8.copyWithin(p, e, e + len); r[6] = s + len; }
    else {
      const v = getR(cpu, 0, op.sz);
      for (let i = 0; i < n; i++) m.u8[p + i] = v >>> (8 * i);
      for (let done = n; done < len;) { const l = Math.min(done, len - done); m.u8.copyWithin(p + done, p, p + l); done += l; }
    }
    r[7] = d + len; r[1] -= c;
  }
}
/** One element of a string instruction: k 0 MOVS, 1 STOS, 2 LODS, 3 SCAS, 4 CMPS. */
function element(cpu, op) {
  const r = cpu.reg, { sz, k } = op, n = cpu.flags & 0x400 ? -(sz >> 3) : sz >> 3;
  if (k === 0) store(cpu, r[7], sz, load(cpu, r[6], sz));
  else if (k === 1) store(cpu, r[7], sz, getR(cpu, 0, sz));
  else if (k === 2) setR(cpu, 0, sz, load(cpu, r[6], sz));
  else { const x = k === 3 ? getR(cpu, 0, sz) : load(cpu, r[6], sz), y = load(cpu, r[7], sz); cpu.setSub(x, y, cut(x - y, sz), sz); }
  if (k === 0 || k === 2 || k === 4) r[6] += n;
  if (k !== 2) r[7] += n;
}
/** A repeated one: imm the prefix, which SCAS and CMPS test ZF by. */
const repEach = (cpu, op) => { const r = cpu.reg; while (r[1] !== 0) { element(cpu, op); r[1]--; if (op.k > 2 && ((cpu.flags & 0x40) !== 0) !== (op.imm === 0xf3)) break; } };

// ---- x87 and SSE: the functions the blocks call for the rarer of them ----
const x87R = (cpu, op) => { cpu.fpuReg(op.k, op.r, op.imm); };
const x87M = (cpu, op) => { cpu.fpuMem(op.k, op.r, ea(cpu, op), op.imm); };
const sseRun = (cpu, code, d, s, imm) => { if (code >= SSE.ADDSS) cpu.xmm.op(code, d, s, imm); else cpu.sse(code, d, s, imm); };
/** mul: the bytes a memory source has (an SSE operand has its own size, not sz). */
const sseOp = (cpu, op) => { let s = op.rm; if (s < 0) { cpu.xmmLoad(ea(cpu, op.mem), op.mem.len); s = XMM_SCRATCH; } sseRun(cpu, op.k, op.r, s, op.imm); };
const sseStore = (cpu, op) => { const a = ea(cpu, op.mem), n = op.mem.len; cpu.xmmStore(a, op.r, n); const m = cpu.mem; if (m.codePage[a >>> 12] | m.codePage[((a + n - 1) >>> 0) >>> 12]) m._dirty(a, n); };
const movdIn = (cpu, op) => { const v = getE(cpu, op), x = cpu.xmm.i32, i = op.r * 4; x[i] = v; x[i + 1] = 0; x[i + 2] = 0; x[i + 3] = 0; };
const movdOut = (cpu, op) => { const v = cpu.xmm.i32[op.r * 4]; if (op.rm >= 0) cpu.reg[op.rm] = v; else st32(cpu, ea(cpu, op), v); };

// ---- decoding ----
/** The instructions from linear address (= EIP: the segments are flat) `lin` on; null when the first is not one of these. */
export function decodeCold(mem, lin, max = MAXCOLD) {
  const list = [];
  let p = lin;
  const f8 = () => { const b = mem.r8(p); p = (p + 1) >>> 0; return b; };
  const s8 = () => (f8() << 24) >> 24;
  const f16 = () => { const b = f8(); return b | (f8() << 8); };
  const f32 = () => { const b = f16(); return (b | (f16() << 16)) >>> 0; };
  const immOf = (sz) => (sz === 8 ? f8() : sz === 16 ? f16() : f32());
  let seg = -1;
  const modrm = (op) => {
    const b = f8(), mod = b >> 6, rm = b & 7;
    op.r = (b >> 3) & 7;
    if (mod === 3) { op.rm = rm; return; }
    op.rm = -1; op.seg = seg;
    if (rm === 4) {
      const s = f8(), i = (s >> 3) & 7, base = s & 7;
      if (i !== 4) { op.idx = i; op.mul = 1 << (s >> 6); }
      if (base === 5 && mod === 0) op.disp = f32() | 0;
      else if (i === 4 && s >> 6) { op.idx = base; op.mul = 1 << (s >> 6); }      // no index: the scale is the base's (recompiler.js)
      else op.base = base;
    } else if (rm === 5 && mod === 0) op.disp = f32() | 0;
    else op.base = rm;
    if (mod === 1) op.disp += s8(); else if (mod === 2) op.disp += f32() | 0;
  };
  /** Decode one into op; false when it is not one of these. */
  const one = (op) => {
    let sz = 32, rep = 0, lock = false, cs = false, b;
    seg = -1;
    for (let n = 0; ; n++) {
      b = f8();
      if (n > 4) return false;
      if (b === 0x66) sz = 16; else if (b === 0xf3 || b === 0xf2) rep = b; else if (b === 0x64 || b === 0x65) seg = b - 0x64 + FS;
      else if (b === 0xf0) lock = true; else if (b === 0x2e || b === 0x3e || b === 0x26 || b === 0x36) { seg = -1; cs = b === 0x2e; } else break;
    }
    if (lock && !(b === 0x0f || b === 0x83 || b === 0x81 || b === 0x87 || b === 0xff || (b < 0x34 && (b & 7) < 2))) return false;   // the rest: recompiler.js knows which are #UD
    if (cs && b !== 0x0f && b >> 4 !== 7) return false;            // a write through CS faults; the padding NOPs and branch hints do not
    const w = b & 1 ? sz : 8;
    op.sz = sz;
    if (b < 0x40 && (b & 7) < 6) {
      const form = b & 7;
      op.k = b >> 3; op.sz = w;
      if (form < 4) { modrm(op); const plain = w === 32 && op.rm >= 0 && form === 1 ? RR[op.k] : null; op.f = plain ?? (form < 2 ? aluEG : aluGE); } else { op.rm = 0; op.imm = immOf(w); op.f = (w === 32 && RI[op.k]) || aluEI; }
      return true;
    }
    if (b >= 0x40 && b < 0x50) { op.rm = b & 7; op.k = b < 0x48 ? 0 : 1; op.f = incdec; return true; }
    if (b >= 0x50 && b < 0x60) { if (sz !== 32) return false; op.rm = b & 7; op.f = b < 0x58 ? pushR : popR; return true; }
    if (b >= 0x70 && b < 0x80) { const d = s8(); op.imm = (p + d) >>> 0; op.k = b & 15; op.f = jcc; return op.end = true; }
    if (b >= 0x91 && b < 0x98) { op.r = 0; op.rm = b & 7; op.f = xchg; return true; }
    if (b >= 0xb0 && b < 0xb8) { op.sz = 8; op.rm = b & 7; op.imm = f8(); op.f = movEI; return true; }
    if (b >= 0xb8 && b < 0xc0) { op.rm = b & 7; op.imm = immOf(sz); op.f = sz === 32 ? movRI : movEI; return true; }
    if (b >= 0xd8 && b < 0xe0) { modrm(op); op.sz = 8; op.k = b; if (op.rm >= 0) { op.imm = op.rm; op.f = x87R; } else { op.imm = sz === 32 && (b === 0xd9 || b === 0xdd) && (op.r === 4 || op.r === 6) ? 1 : 0; op.f = x87M; } return true; }   // imm: the environment's 32-bit layout
    switch (b) {
      case 0x68: if (sz !== 32) return false; op.imm = f32(); op.f = pushI; return true;
      case 0x6a: if (sz !== 32) return false; op.imm = s8() >>> 0; op.f = pushI; return true;
      case 0x69: modrm(op); op.imm = immOf(sz); op.f = imulGEI; return true;
      case 0x6b: modrm(op); op.imm = s8(); op.f = imulGEI; return true;
      case 0x80: case 0x81: case 0x83: modrm(op); op.k = op.r; op.sz = w; op.imm = cut(b === 0x81 ? immOf(sz) : s8(), w); op.f = (w === 32 && op.rm >= 0 && RI[op.k]) || aluEI; return true;
      case 0x84: case 0x85: modrm(op); op.sz = w; op.k = 8; op.f = w === 32 && op.rm >= 0 ? testRR : aluEG; return true;
      case 0x86: case 0x87: modrm(op); op.sz = w; op.f = xchg; return true;
      case 0x88: case 0x89: modrm(op); op.sz = w; if (w === 32 && op.rm >= 0) { const r = op.r; op.r = op.rm; op.rm = r; op.f = movRR; } else op.f = w === 32 ? movMR : movEG; return true;
      case 0x8a: case 0x8b: modrm(op); op.sz = w; op.f = w !== 32 ? movGE : op.rm >= 0 ? movRR : movRM; return true;
      case 0x8d: modrm(op); if (op.rm >= 0) return false; op.f = lea; return true;
      case 0x90: op.f = nop; return true;
      case 0x98: op.f = cbw; return true;
      case 0x99: op.f = cwd; return true;
      case 0x9e: op.f = sahf; return true;
      case 0x9f: op.f = lahf; return true;
      case 0xa0: case 0xa1: op.disp = f32(); op.seg = seg; op.r = 0; op.sz = w; op.f = w === 32 ? movRM : movGE; return true;
      case 0xa2: case 0xa3: op.disp = f32(); op.seg = seg; op.r = 0; op.sz = w; op.f = w === 32 ? movMR : movEG; return true;
      case 0xa4: case 0xa5: case 0xa6: case 0xa7: case 0xaa: case 0xab: case 0xac: case 0xad: case 0xae: case 0xaf:
        if (seg >= 0) return false;
        op.sz = w; op.k = { 0xa4: 0, 0xa6: 4, 0xaa: 1, 0xac: 2, 0xae: 3 }[b & 0xfe]; op.imm = rep; op.f = rep === 0 ? element : op.k < 2 ? repBlock : repEach; return true;
      case 0xa8: case 0xa9: op.sz = w; op.rm = 0; op.imm = immOf(w); op.k = 8; op.f = aluEI; return true;
      case 0xc0: case 0xc1: modrm(op); op.sz = w; op.k = op.r; op.imm = f8(); op.f = op.imm & 31 || op.r >> 1 === 1 ? shift : nop; return true;
      case 0xd0: case 0xd1: modrm(op); op.sz = w; op.k = op.r; op.imm = 1; op.f = shift; return true;
      case 0xd2: case 0xd3: modrm(op); op.sz = w; op.k = op.r; op.imm = -1; op.f = shift; return true;
      case 0xc2: case 0xc3: if (sz !== 32) return false; op.imm = b === 0xc2 ? f16() : 0; op.f = ret; return op.end = true;
      case 0xc6: case 0xc7: modrm(op); op.sz = w; op.imm = immOf(w); op.f = op.rm >= 0 && w === 32 ? movRI : movEI; return true;
      case 0xc9: if (sz !== 32) return false; op.f = leave; return true;
      case 0xcd: op.imm = f8(); op.f = softInt; return op.end = true;
      case 0xe0: case 0xe1: case 0xe2: { const d = s8(); op.imm = (p + d) >>> 0; op.k = b; op.f = loop; return op.end = true; }
      case 0xe3: { const d = s8(); op.imm = (p + d) >>> 0; op.f = jecxz; return op.end = true; }
      case 0xe8: { if (sz !== 32) return false; const d = f32(); op.imm = (p + d) >>> 0; op.f = call; return op.end = true; }
      case 0xe9: { if (sz !== 32) return false; const d = f32(); op.imm = (p + d) >>> 0; op.f = jmp; return op.end = true; }
      case 0xeb: { if (sz !== 32) return false; const d = s8(); op.imm = (p + d) >>> 0; op.f = jmp; return op.end = true; }
      case 0xf5: op.imm = -1; op.k = 1; op.f = flag1; return true;
      case 0xf8: op.imm = ~1; op.f = flag1; return true;
      case 0xf9: op.imm = -1; op.disp = 1; op.f = flag1; return true;
      case 0xfc: op.imm = ~0x400; op.f = flag1; return true;
      case 0xfd: op.imm = -1; op.disp = 0x400; op.f = flag1; return true;
      case 0xf6: case 0xf7:
        modrm(op); op.sz = w;
        if (op.r < 2) { op.imm = immOf(w); op.k = 8; op.f = aluEI; } else op.f = [notE, negE, mulE, imulE, divE, idivE][op.r - 2];
        return true;
      case 0xfe: modrm(op); if (op.r > 1) return false; op.sz = 8; op.k = op.r; op.f = incdec; return true;
      case 0xff:
        modrm(op);
        if (op.r < 2) { op.k = op.r; op.f = incdec; return true; }
        if (sz !== 32 || op.r === 3 || op.r === 5 || op.r === 7) return false;
        op.f = op.r === 6 ? pushE : op.r === 2 ? callE : jmpE;
        if (op.r !== 6) op.end = true;
        return true;
      case 0x0f: return two(op, sz, rep, cs);
      default: return false;
    }
  };
  const two = (op, sz, rep, cs) => {
    const b = f8();
    if (cs && b !== 0x1f && b >> 4 !== 8) return false;
    if (b >= 0x80 && b < 0x90) { if (sz !== 32) return false; const d = f32(); op.imm = (p + d) >>> 0; op.k = b & 15; op.f = jcc; return op.end = true; }
    if (b >= 0x40 && b < 0x50) { modrm(op); op.k = b & 15; op.f = cmov; return true; }
    if (b >= 0x90 && b < 0xa0) { modrm(op); op.sz = 8; op.k = b & 15; op.f = setcc; return true; }
    if (b >= 0xc8 && b < 0xd0) { op.r = b & 7; op.f = bswap; return true; }
    switch (b) {
      case 0x18: case 0x1e: case 0x1f: modrm(op); op.f = nop; return true;                 // PREFETCH, ENDBR32, the long NOP
      case 0xa3: case 0xab: case 0xb3: case 0xbb: modrm(op); op.k = (b >> 3) & 3; op.imm = -1; op.f = btest; if (op.seg >= 0) return false; return true;
      case 0xba: modrm(op); if (op.r < 4 || op.seg >= 0) return false; op.k = op.r & 3; op.imm = f8() & (sz - 1); op.f = btest; return true;
      case 0xa4: case 0xac: modrm(op); op.k = b === 0xa4 ? 0 : 1; op.imm = f8(); op.f = shiftD; return true;
      case 0xa5: case 0xad: modrm(op); op.k = b === 0xa5 ? 0 : 1; op.imm = -1; op.f = shiftD; return true;
      case 0xaf: modrm(op); op.f = imulGE; return true;
      case 0xb0: case 0xb1: modrm(op); if (b === 0xb0) op.sz = 8; op.f = cmpxchg; return true;
      case 0xc0: case 0xc1: modrm(op); if (b === 0xc0) op.sz = 8; op.f = xadd; return true;
      case 0xb6: case 0xb7: case 0xbe: case 0xbf: modrm(op); op.sz = b & 1 ? 16 : 8; op.imm = sz; op.k = b < 0xb8 ? 0 : 1; op.f = movx; return true;
      case 0xbc: case 0xbd: modrm(op); op.k = b & 1; op.f = bscan; return true;
      default: return sse(op, b, sz, rep);
    }
  };
  const sse = (op, b, sz, rep) => {
    const pfx = sz === 16 ? '66' : rep === 0xf3 ? 'F3' : rep === 0xf2 ? 'F2' : '', key = pfx + b.toString(16).padStart(2, '0');
    const operand = (len) => { modrm(op); if (op.rm < 0) { const m = new Op(0); m.base = op.base; m.idx = op.idx; m.mul = op.mul; m.disp = op.disp; m.seg = op.seg; m.sz = 8; m.len = len; op.mem = m; } };
    if (sz === 16 && rep !== 0) return false;
    if (key === '666e' || key === '667e') { modrm(op); op.sz = 32; op.f = b === 0x6e ? movdIn : movdOut; return true; }
    const T = pfx === '' && b === 0xae ? undefined : SSE_TABLE[key];
    if (T !== undefined && !(pfx === '' && b >= 0x60 && b !== 0xc6)) { operand(T[1]); op.k = T[0]; if (T[2]) op.imm = f8(); op.f = sseOp; return true; }
    switch (key) {
      case '10': case '6610': case '6628': case '666f': case 'F36f': case '28': operand(16); op.k = SSE.MOVAPS_LD; op.f = sseOp; return true;
      case '11': case '6611': case '6629': case '667f': case 'F37f': case '66e7': case '29':
        operand(16); if (op.rm >= 0) { const r = op.r; op.r = op.rm; op.rm = r; op.k = SSE.MOVAPS_ST; op.f = sseOp; } else op.f = sseStore; return true;
      case 'F37e': operand(8); op.k = SSE.MOVQ_LD; op.f = sseOp; return true;
      case '66d6': operand(8); if (op.rm >= 0) { const r = op.r; op.r = op.rm; op.rm = r; op.k = SSE.MOVQ_LD; op.f = sseOp; } else op.f = sseStore; return true;
      default: return false;
    }
  };
  while (list.length < max) {
    const op = new Op(p);
    let ok; const from = p;
    try { ok = one(op); } catch { ok = false; }                    // a page not there: decoded when it is reached
    if (!ok) { p = from; break; }
    op.next = p; list.push(op);
    if (op.end) break;
  }
  return list.length ? list : null;
}

// ---- the flags code reads ----
// The six arithmetic flags as recompiler.js's dead-flag pass numbers them: C 1, P 2, A 4, Z 8, S 16, O 32.
const ALLF = 63, READS = [32, 1, 8, 9, 16, 2, 48, 56];             // by condition code >> 1
/** The flags condition code cc reads. */
export const condReads = (cc) => READS[cc >> 1];
const FULL = new Set([aluEG, aluGE, aluEI, addRR, subRR, cmpRR, xorRR, testRR, addRI, subRI, cmpRI, andRI, negE, mulE, imulE, imulGE, imulGEI, cmpxchg, xadd]);
const NONE = new Set([movRR, movRM, movMR, movRI, movEG, movGE, movEI, movx, lea, xchg, nop, cbw, cwd, bswap, pushR, pushE, pushI, popR, leave, notE, x87M, sseStore, movdIn, movdOut, shiftD, repBlock]);
/** What op reads and what it always sets, of those: reads | sets << 8. What is not known here reads them all. */
function flagsOf(op) {
  const { f } = op;
  if (NONE.has(f)) return 0;
  if (FULL.has(f)) return ALLF << 8 | (f === aluEG || f === aluGE || f === aluEI ? (op.k === 2 || op.k === 3 ? 1 : 0) : 0);
  if (f === incdec) return (ALLF & ~1) << 8;
  if (f === cmov || f === setcc) return condReads(op.k);
  if (f === shift) return op.k === 2 || op.k === 3 ? 1 : 0;       // a count of 0 sets nothing
  if (f === bscan) return 8 << 8;
  if (f === btest) return 1 << 8;
  if (f === element) return op.k > 2 ? ALLF << 8 : 0;
  return ALLF;
}
const LOADS = new Set([movRR, movRM, movRI, movGE, movx, lea, nop, cbw, cwd, bswap, popR, leave, cmpRR, cmpRI, testRR, imulGE, imulGEI, mulE, imulE, cmov, bscan, movdIn, x87R]);
/** May op write memory? */
const writes = (op) => op.rm < 0 && !LOADS.has(op.f) && op.f !== aluGE && !(op.k >= 7 && (op.f === aluEG || op.f === aluEI));
/**
 * The flags the code at `ip` may read before it sets them: all, unless a few instructions on the same page say
 * otherwise. The answer holds while those bytes do: `deps` gets their ranges.
 */
export function flagsLive(mem, ip, deps, depth = 2) {
  const ops = decodeCold(mem, ip, 10), page = ip >>> 12;
  if (ops === null) return ALLF;
  let used = 0, open = ALLF, to = ip;
  for (const op of ops) {
    if ((op.next - 1) >>> 12 !== page) break;
    to = op.next;
    if (op.f === jcc || op.f === jmp) {
      const near = (a) => (depth > 0 && a >>> 12 === page ? flagsLive(mem, a, deps, depth - 1) : ALLF);
      if (op.f === jcc) used |= open & condReads(op.k);
      if ((used | open) !== used) { let l = near(op.imm); if (op.f === jcc && (l & open) !== open) l |= near(op.next); used |= open & l; }
      open = 0;
      break;
    }
    const u = flagsOf(op);
    used |= open & u; open &= ~(u >> 8);
    if (open === 0 || writes(op)) break;                         // a store may rewrite what follows it
  }
  used |= open;
  if (used !== ALLF) deps.push([ip, to]);
  return used;
}

/** The segments as these functions take them: user mode, CS DS ES SS from 0 to 4 GiB and writable, a 32-bit stack. */
export function flatUser(cpu) {
  const { limit, limLo, base, segRO } = cpu;
  return cpu.cpl === 3 && (cpu.flags & 0x20000) === 0 && cpu.ssB && (limit[0] & limit[1] & limit[2] & limit[3]) === -1
    && (limLo[0] | limLo[1] | limLo[2] | limLo[3]) === 0 && (base[0] | base[1] | base[2] | base[3]) === 0 && !segRO[0] && !segRO[SS] && !segRO[DS];
}

/**
 * The function of an interpreted block (its instructions: blk.bodyOut), called as a compiled one is: the dispatcher adds blk.count to the
 * cycles after it, so an early way out gives back what did not run.
 */
export function runCold(cpu, blk) {
  const ops = blk.bodyOut, n = ops.length, rec = cpu.mach.rec;
  if (blk.hot >= rec.coldHot || !flatUser(cpu)) {
    const b = rec.warm(blk);
    b.fn(cpu, b); cpu.cycles += b.count - n;                       // the dispatcher adds n
    return;
  }
  blk.hot += n;
  let k = 0;
  try {
    for (; k < n; k++) {
      const op = ops[k];
      if (op.f(cpu, op) === true) { cpu.cycles -= n - 1 - k; return; }
      if (cpu.smcSelf) {                                           // it wrote into this block: decoded again from the next one
        cpu.smcSelf = 0; cpu.cycles -= n - 1 - k;
        if (!op.end) cpu.eip = op.next;
        return;
      }
    }
  } catch (e) {
    cpu.eip = ops[k].ip;
    if (e !== LIMIT) { cpu.cycles += k; throw e; }                // the dispatcher does not see the block end
    cpu.cycles -= n - 1 - k; cpu.raise(13, 0); return;
  }
  const last = ops[n - 1];
  if (!last.end) cpu.eip = last.next;
}
