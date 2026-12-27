// gate-msvcasm.mjs — Visual C++ inline assembly (src/asm/msvc.js), in two halves.
//
// A. THE INSTRUCTIONS, against Unicorn. Random 32-bit snippets -- the integer ALU (adc and sbb
//    included) with CF/ZF/SF/OF at the three widths, shifts and rotates by a constant and by cl, bswap, imul in its three forms, lea and scaled
//    addresses, movzx/movsx, push/pop, forward conditional jumps, and every MMX instruction the
//    translator knows, with register and memory sources, shifts past the lane width, and the integer
//    MMX instructions SSE added, and SSE's own on floats -- are rendered twice from one description: as an __asm block inside
//    a C function for PRISM, and as NASM for Unicorn (a Pentium III). Both start from the same buffer
//    (filled from the case's seed by the same generator on both sides), point EBX at it, and store
//    their general and MMX registers into it at the end; the buffers and the four flags must agree.
//    A flag the SDM leaves undefined (OF after a multi-bit shift, SF and ZF after imul) is not
//    compared, and no jump reads one.
//
//    CAPTURE ONCE, REPLAY FOREVER, as gate-borlandasm does: `--capture` needs nasm and a Python with
//    unicorn, and writes goldens/msvc-asm.json, which is committed; a replay needs neither.
//
//      node tools/gate-msvcasm.mjs --capture [--python=/path/to/python3]
//      node tools/gate-msvcasm.mjs
//
//    The replay then MUTATES the MMX runtime -- pmulhw shifting by 15, paddsw wrapping, psrlw keeping
//    a count past the lane width -- and requires each mutation to turn part A red.
//
//    SSE has two forms, a call on the register file and the IR's variables (src/ir/sse.js): the cases run
//    through both and through `sse-check`, and the pass has red controls of its own (PASS_RED). So have the general
//    registers, the flags, the MMX registers and the x87 stack: in the machine's objects, or in variables
//    (src/ir/registers.js), with REG_RED. The products and quotients of 64 bits are held against BigInt.
//
// B. THE C-FACING HALF, which no emulator can speak to: names resolved to a parameter, a local, a
//    static and a global; `[esi]Type.field`; an enum constant; labels on their own line and before an
//    instruction; the computed jump .kkrieger's Bitmap_Inner makes; `;` as a comment; the one-line
//    form; the return in EAX and EDX:EAX; MMX registers surviving from one function to the next; and
//    every refusal by name -- esp, ebp, call, int, the x87, an unknown label, an unsized operand.
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mutating, redAll } from './mutate.mjs';
import { compileRun } from './oracle.mjs';

// A red control of src/ir/sse.js is this gate in a child process, asked for part A's SSE cases alone.
const red = await mutating();
const { compileProgram, builtinHeaderResolver, snapshotProgram, loadSnapshot } = await import('../src/compile.js');
const { makeX86 } = await import('../src/asm/msvc-rt.js');
const { MMX_EMIT, MMX_SHIFT_EMIT } = await import('../src/asm/mmx-emit.js');

const SELF = fileURLToPath(import.meta.url), ROOT = dirname(dirname(SELF));
const GOLDEN = join(ROOT, 'goldens', 'msvc-asm.json');
const CAPTURE = process.argv.includes('--capture');
const PY = process.argv.find((a) => a.startsWith('--python='))?.slice(9) ?? process.env.PRISM_PYTHON ?? 'python3';
const CASES = 600, FPU_CASES = 600, SSE_CASES = 600;

// The buffer: data the snippet reads and writes below DATA_END, edge constants for the MMX
// registers at MMINIT, and the results at OUT (eax ecx edx esi edi, then mm0..mm7).
const LAYOUT = { code: 0x10000, buf: 0x100000, size: 0x1000, out: 0xf00 };
const DATA_END = 0xe00, MMINIT = 0xe80, OUT = LAYOUT.out;

let bad = 0;
const report = (ok, what, detail = '') => {
  if (!ok) bad++;
  console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(58)} ${detail}`);
};

/** The generator both sides share: a 32-bit LCG, one byte from the top of each step. */
function fillBytes(seed, n) {
  let s = seed >>> 0;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; out[i] = s >>> 24; }
  return out;
}
function rng(seed) {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  const next = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s >>> 8; };
  const int = (n) => next() % n;
  const EDGE = [0, 1, 0x7f, 0x80, 0xff, 0x100, 0x7fff, 0x8000, 0xffff, 0x10000, 0x7fffffff, 0x80000000, 0xffffffff, 0xfffffffe];
  const u32 = () => ((next() << 8) ^ next()) >>> 0;
  const val = (mask) => ((int(5) < 2 ? EDGE[int(EDGE.length)] : u32()) & mask) >>> 0;
  return { int, val, u32, pick: (a) => a[next() % a.length] };
}

// ------------------------------------------------------------------------------------------ part A
const hex = (n) => `0x${(n >>> 0).toString(16)}`;
const R = { 4: ['eax', 'ecx', 'edx', 'esi', 'edi'], 2: ['ax', 'cx', 'dx', 'si', 'di'], 1: ['al', 'cl', 'dl', 'ah', 'dh'] };
const MASKW = { 1: 0xff, 2: 0xffff, 4: 0xffffffff };
const SZ = { 1: 'byte', 2: 'word', 4: 'dword', 8: 'qword' };
const MMX_BIN = ['paddb', 'paddw', 'paddd', 'paddsb', 'paddsw', 'paddusb', 'paddusw', 'psubb', 'psubw', 'psubd', 'psubsb',
  'psubsw', 'psubusb', 'psubusw', 'pmullw', 'pmulhw', 'pmulhuw', 'pmaddwd', 'pand', 'por', 'pxor', 'pandn', 'pcmpeqb',
  'pcmpeqw', 'pcmpeqd', 'pcmpgtb', 'pcmpgtw', 'pcmpgtd', 'punpcklbw', 'punpcklwd', 'punpckldq', 'punpckhbw', 'punpckhwd',
  'punpckhdq', 'packsswb', 'packuswb', 'packssdw', 'pminsw', 'pmaxsw', 'pminub', 'pmaxub', 'pavgb', 'pavgw', 'psadbw'];
const MMX_SH = ['psllw', 'pslld', 'psllq', 'psrlw', 'psrld', 'psrlq', 'psraw', 'psrad'];
// Which flags each condition reads.
const JCC = { jz: 'z', jnz: 'z', jc: 'c', jnc: 'c', js: 's', jns: 's', jo: 'o', jno: 'o', jbe: 'cz', ja: 'cz',
  jl: 'so', jge: 'so', jle: 'zso', jg: 'zso', jp: 'p', jnp: 'p' };

/** A memory operand at [ebx+disp], sized when `size` is given (and the instruction needs it). */
const mem = (disp, size, sized = true) => ({
  m: `${sized && size ? `${SZ[size]} ptr ` : ''}[ebx+${hex(disp)}]`,
  n: `${sized && size ? `${SZ[size]} ` : ''}[ebx+${hex(disp)}]`,
});
const reg = (name) => ({ m: name, n: name });
const imm = (v) => ({ m: hex(v), n: hex(v) });
const L = (op, ...ops) => ({ m: `${op}${ops.length ? ' ' : ''}${ops.map((o) => o.m).join(',')}`, n: `${op}${ops.length ? ' ' : ''}${ops.map((o) => o.n).join(',')}` });

/** A random snippet: { lines: [{m, n} | {label}], skip: flags not to compare }. */
function snippet(seed) {
  const r = rng(seed);
  const out = [];
  // Undefined flags, as the last instruction to touch each left it.
  const undef = new Set();
  const define = (flags) => { for (const f of flags) undef.delete(f); };
  const set = (l, defined, undefined_ = '') => { out.push(l); define(defined); for (const f of undefined_) undef.add(f); };
  for (const name of R[4]) out.push(L('mov', reg(name), imm(r.val(0xffffffff))));
  // The MMX registers: from the random fill, or from edge constants written first.
  for (let k = 0; k < 8; k++) {
    let at = r.int(DATA_END / 8) * 8;
    if (r.int(2)) {
      const EW = [0, 1, 0x7f, 0x80, 0xff, 0x7fff, 0x8000, 0x8001, 0xffff, 0x7ffe, 0x00ff, 0xff00];
      at = MMINIT + 8 * k;
      for (const half of [0, 4]) {
        const v = (r.pick(EW) | (r.pick(EW) << 16)) >>> 0;
        out.push(L('mov', mem(at + half, 4), imm(v)));
      }
    }
    out.push(L('movq', reg(`mm${k}`), mem(at, 8, false)));
  }
  let lab = 0;
  const dataDisp = (size) => r.int((DATA_END - 8) / size) * size + (r.int(4) === 0 ? r.int(size) : 0);
  const pickReg = (size, avoid = []) => r.pick(R[size].filter((x) => !avoid.includes(x)));
  const count = 8 + r.int(14);
  for (let i = 0; i < count; i++) {
    const kind = r.int(112);
    const size = r.pick([4, 4, 2, 1]);
    const mm = () => reg(`mm${r.int(8)}`);
    if (kind >= 100) {
      const shape = r.int(7);
      if (shape === 0) set(L('mul', r.int(2) ? reg(pickReg(4)) : mem(dataDisp(4), 4)), 'co', 'zsp');
      else if (shape === 1) {
        // Division with a divisor that cannot be zero and a quotient that must fit.
        out.push(L('or', reg('ecx'), imm(1)), L('xor', reg('edx'), reg('edx')));
        set(L('div', reg('ecx')), '', 'czsop');
      } else if (shape === 2) {
        out.push(L('and', reg('ecx'), imm(0x7fff)), L('or', reg('ecx'), imm(1)), L('cdq'));
        set(L('idiv', reg('ecx')), '', 'czsop');
      } else if (shape === 3) {
        const op = r.pick(['shld', 'shrd']), n = 1 + r.int(31);
        const d = r.int(3) ? reg(pickReg(4, ['ecx'])) : mem(dataDisp(4), 4);
        const c = r.int(2) ? imm(n) : (out.push(L('mov', reg('cl'), imm(n))), reg('cl'));
        set(L(op, d, reg(pickReg(4)), c), 'czsp', n === 1 ? '' : 'o');
        if (n === 1) define('o');
      } else if (shape === 4) {
        if (r.int(2)) out.push(L('push', imm(r.val(0xffffffff))), L('pop', reg(pickReg(4))));
        else out.push(L('bswap', reg(pickReg(4))));
      }
      else if (shape === 5) { set(L('sahf'), 'czsp'); }
      else {
        const op = r.pick(['movsb', 'movsd', 'stosb', 'stosd']), n = r.int(17);
        const si = hex(r.int(DATA_END - 80));
        out.push({ m: `lea esi,[ebx+${si}]`, n: `lea esi,[ebx+${si}]` });
        const di = hex(r.int(DATA_END - 80));
        out.push({ m: `lea edi,[ebx+${di}]`, n: `lea edi,[ebx+${di}]` }, L('mov', reg('ecx'), imm(n)));
        out.push(r.int(4) ? { m: `rep ${op}`, n: `rep ${op}` } : { m: op, n: op });
        // The addresses are the buffer's, which differ between the two machines: scrubbed.
        out.push(L('mov', reg('esi'), imm(r.u32())), L('mov', reg('edi'), imm(r.u32())));
      }
      continue;
    }
    if (kind < 16) {
      const op = r.pick(['add', 'sub', 'cmp', 'and', 'or', 'xor', 'test', 'adc', 'sbb']);
      const shape = r.int(5);
      const d = shape === 3 || shape === 4 ? mem(dataDisp(size), size) : reg(pickReg(size));
      const s = shape === 0 || shape === 4 ? imm(r.val(MASKW[size])) : shape === 2 ? mem(dataDisp(size), size) : reg(pickReg(size));
      if ((op === 'adc' || op === 'sbb') && undef.has('c')) continue;
      set(L(op, d, s), 'czsop');
    } else if (kind < 22) {
      const op = r.pick(['inc', 'dec', 'neg', 'not']);
      const d = r.int(3) ? reg(pickReg(size)) : mem(dataDisp(size), size);
      set(L(op, d), op === 'not' ? '' : op === 'neg' ? 'czsop' : 'zsop');
    } else if (kind < 30) {
      const op = r.pick(['shl', 'shr', 'sar', 'rol', 'ror']);
      const bits = size * 8;
      const n = 1 + r.int(bits - 1);
      const d = r.int(3) ? reg(pickReg(size, ['cl', 'cx', 'ecx'])) : mem(dataDisp(size), size);
      // A rotate writes CF (and OF for a count of one) and leaves ZF, SF and PF as they were.
      const written = op[0] === 'r' ? 'c' : 'czsp';
      if (r.int(3)) set(L(op, d, imm(n)), written, n === 1 ? '' : 'o');
      else { out.push(L('mov', reg('cl'), imm(n))); set(L(op, d, reg('cl')), written, n === 1 ? '' : 'o'); }
      if (n === 1) define('o');
    } else if (kind < 36) {
      const shape = r.int(3);
      const d = reg(pickReg(4));
      if (shape === 0) set(L('imul', d, r.int(2) ? reg(pickReg(4)) : mem(dataDisp(4), 4)), 'co', 'zsp');
      else if (shape === 1) set(L('imul', d, reg(pickReg(4)), imm(r.val(0xffff) << 16 >> 16)), 'co', 'zsp');
      else set(L('imul', r.int(2) ? reg(pickReg(4, ['eax', 'edx'])) : mem(dataDisp(4), 4)), 'co', 'zsp');
    } else if (kind < 46) {
      const shape = r.int(6);
      if (shape === 0) out.push(L('mov', reg(pickReg(size)), mem(dataDisp(size), size, false)));
      else if (shape === 1) out.push(L('mov', mem(dataDisp(size), size, false), reg(pickReg(size))));
      else if (shape === 2) out.push(L(r.pick(['movzx', 'movsx']), reg(pickReg(4)), r.int(2) ? reg(pickReg(r.pick([1, 2]))) : mem(dataDisp(2), r.pick([1, 2]))));
      else if (shape === 3) { const sc = r.pick([1, 2, 4, 8]), disp = hex(r.u32()); out.push(L('lea', reg(pickReg(4)), { m: `[edi+esi*${sc}+${disp}]`, n: `[edi+esi*${sc}+${disp}]` })); }
      else if (shape === 4) { out.push(L('xchg', reg(pickReg(size)), r.int(2) ? reg(pickReg(size)) : mem(dataDisp(size), size, false))); }
      else {
        // A scaled index the snippet bounds first.
        set(L('and', reg('ecx'), imm(0x3f)), 'czsop');
        const sc = r.pick([1, 2, 4, 8]);
        out.push({ m: `mov eax,dword ptr [ebx+ecx*${sc}+0x40]`, n: `mov eax,dword [ebx+ecx*${sc}+0x40]` });
      }
    } else if (kind < 49) {
      out.push(L('push', reg(pickReg(4))));
      out.push(L('pop', reg(pickReg(4))));
    } else if (kind < 51) {
      out.push(L(r.pick(['cdq', 'clc', 'stc', 'cmc'])));
      define(out.at(-1).m === 'cdq' ? '' : 'c');
    } else if (kind < 56) {
      const usable = Object.keys(JCC).filter((j) => ![...JCC[j]].some((f) => undef.has(f)));
      if (!usable.length) continue;
      const k = lab++;
      const j = r.pick(usable);
      out.push({ m: `${j} L${k}`, n: `${j} L${k}` });
      // The jump may skip the inc, so the flags it would define stay as undefined as they were.
      out.push(L('inc', reg(pickReg(4))));
      out.push({ label: `L${k}` });
    } else if (kind < 80) {
      const op = r.pick(MMX_BIN);
      out.push(L(op, mm(), r.int(3) ? mm() : mem(dataDisp(8), 8, false)));
    } else if (kind < 88) {
      const op = r.pick(MMX_SH);
      const shape = r.int(3);
      if (shape === 0) out.push(L(op, mm(), imm(r.int(4) ? r.int(op.endsWith('q') ? 64 : op.endsWith('d') ? 32 : 16) : r.int(80))));
      else if (shape === 1) out.push(L(op, mm(), mm()));
      else { const c = `mm${r.int(8)}`; out.push(L('movd', reg(c), reg(pickReg(4)))); out.push(L('pand', reg(c), mem(MMINIT + 0x40, 8, false))); out.push(L(op, mm(), reg(c))); }
    } else {
      const shape = r.int(9);
      if (shape === 0) out.push(L('movq', mm(), mm()));
      else if (shape === 1) out.push(L('movq', mem(dataDisp(8), 8, false), mm()));
      else if (shape === 2) out.push(L(r.pick(['movq', 'movntq']), mem(dataDisp(8), 8, false), mm()));
      else if (shape === 3) out.push(L('movd', mm(), r.int(2) ? reg(pickReg(4)) : mem(dataDisp(4), 4, false)));
      else if (shape === 4) out.push(L('movd', r.int(2) ? reg(pickReg(4)) : mem(dataDisp(4), 4, false), mm()));
      else if (shape === 5) out.push(L('pshufw', mm(), r.int(2) ? mm() : mem(dataDisp(8), 8, false), imm(r.int(256))));
      else if (shape === 6) out.push(L('pinsrw', mm(), reg(pickReg(4)), imm(r.int(4))));
      else if (shape === 7) out.push(L('pextrw', reg(pickReg(4)), mm(), imm(r.int(4))));
      else out.push(L('pmovmskb', reg(pickReg(4)), mm()));
    }
  }
  return { lines: out, skip: [...undef] };
}

// ---- the x87 ---------------------------------------------------------------------------------
// Values live in a table in the buffer; the stack's depth is tracked so no snippet overflows or
// underflows it; what is left on the stack is stored at the end, and the condition codes are
// stored only when a compare (or fprem) is the last x87 instruction to define them -- after
// anything else the SDM leaves C0, C2 and C3 undefined.
const FT = { dbl: 0xd00, flt: 0xd60, i32: 0xd80, i16: 0xd90, i64: 0xda0, small: 0xdb0, cw: 0xe70 };
const STATUS = OUT + 0x18, STACK = OUT + 0x60;
const sti = (i) => ({ m: `st(${i})`, n: `st${i}` });
const ST0 = { m: 'st', n: 'st0' };
const wordAt = (disp, v) => L('mov', mem(disp, 2), imm(v & 0xffff));
const dwordAt = (disp, v) => L('mov', mem(disp, 4), imm(v >>> 0));
/** Two dword moves that put the double v at disp. */
function doubleAt(disp, v) {
  const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, v, true);
  return [dwordAt(disp, b.getUint32(0, true)), dwordAt(disp + 4, b.getUint32(4, true))];
}
function floatBits(v) { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, v, true); return b.getUint32(0, true); }
const fmem = (disp, size) => ({ m: `${{ 2: 'word', 4: 'dword', 8: 'qword', 10: 'tbyte' }[size]} ptr [ebx+${hex(disp)}]`,
  n: `${{ 2: 'word', 4: 'dword', 8: 'qword', 10: 'tword' }[size]} [ebx+${hex(disp)}]` });

function fpuSnippet(seed) {
  const r = rng(seed);
  const out = [];
  for (const name of R[4]) out.push(L('mov', reg(name), imm(r.val(0xffffffff))));
  // The control word: precision 53 or 24 bits with round-to-nearest, where arithmetic is compared;
  // or a directed rounding, where only loads, integer stores, frndint and float stores are.
  const cw = r.pick([0x27f, 0x27f, 0x27f, 0x07f, 0x07f, 0x67f, 0xa7f, 0xe7f, 0x47f]);
  const nearest = ((cw >> 10) & 3) === 0, single = ((cw >> 8) & 3) === 0;
  out.push(L('fninit'), wordAt(FT.cw, cw), L('fldcw', fmem(FT.cw, 2)));
  // The table. Exponents stay small enough that no chain of these operations leaves a double's
  // range -- or, at 24 bits, a float's, which the x87's wider exponent would not leave either.
  // At 24 bits every value is a float, so that a load is exact under either reading of the precision
  // control: QEMU rounds a load of a double to it, which the SDM does not list (and MIRAGE does not do).
  const E = single ? 6 : 20;
  const nice = () => {
    const SPECIAL = [0, -0, 1, -1, 0.5, 2.5, -2.5, 1.5, 3, 7, 0.1, -1e-3];
    const v = r.int(3) === 0 ? r.pick(SPECIAL) : (r.int(2) ? -1 : 1) * (1 + r.u32() / 2 ** 32) * 2 ** (r.int(2 * E + 1) - E);
    return single ? Math.fround(v) : v;
  };
  const dbl = Array.from({ length: 12 }, nice);
  dbl.forEach((v, k) => out.push(...doubleAt(FT.dbl + 8 * k, v)));
  for (let k = 0; k < 6; k++) out.push(dwordAt(FT.flt + 4 * k, floatBits(Math.fround(nice()))));
  const I32 = [0, 1, -1, 7, 100000, -32768, 0x7fffffff, -0x80000000];
  for (let k = 0; k < 4; k++) out.push(dwordAt(FT.i32 + 4 * k, r.int(2) ? r.pick(I32) : (r.u32() % 2001) - 1000));
  for (let k = 0; k < 4; k++) out.push(wordAt(FT.i16 + 2 * k, r.int(2) ? r.pick([0, 1, -1, 32767, -32768, 12]) : (r.u32() % 201) - 100));
  for (let k = 0; k < 2; k++) { out.push(dwordAt(FT.i64 + 8 * k, r.u32())); out.push(dwordAt(FT.i64 + 8 * k + 4, r.int(2) ? 0 : 0xffffffff)); }
  for (let k = 0; k < 4; k++) out.push(wordAt(FT.small + 2 * k, r.int(21) - 10));

  let d = 0, cc = null, lab = 0;
  const D = () => fmem(FT.dbl + 8 * r.int(12), 8), F = () => fmem(FT.flt + 4 * r.int(6), 4);
  const slot = (size) => fmem(r.int((DATA_END - 16) / 8) * 8, size);
  const count = 6 + r.int(14);
  for (let i = 0; i < count; i++) {
    const kind = r.int(100);
    if (kind < 22 && d < 8) {
      const shape = r.int(7);
      if (shape === 0) out.push(L('fld', D()));
      else if (shape === 1) out.push(L('fld', F()));
      else if (shape === 2 && d > 0) out.push(L('fld', sti(r.int(d))));
      else if (shape === 3) out.push(L('fild', fmem(FT.i32 + 4 * r.int(4), 4)));
      else if (shape === 4) out.push(L('fild', fmem(FT.i16 + 2 * r.int(4), 2)));
      else if (shape === 5) out.push(L('fild', fmem(FT.i64 + 8 * r.int(2), 8)));
      // Not the irrational constants: the x87 holds them to 64 bits, a double to 53, so arithmetic on
      // one can differ in its last bit (part D checks each constant itself, exactly).
      else out.push(L(r.pick(['fld1', 'fldz'])));
      d++; cc = null;
    } else if (kind < 34 && d > 0) {
      const shape = r.int(6);
      if (shape === 0) out.push(L(r.pick(['fst', 'fstp']), slot(8)));
      else if (shape === 1) out.push(L(r.pick(['fst', 'fstp']), slot(4)));
      else if (shape === 2) out.push(L(r.pick(['fist', 'fistp']), slot(4)));
      else if (shape === 3) out.push(L(r.pick(['fist', 'fistp']), slot(2)));
      else if (shape === 4) out.push(L('fistp', slot(8)));
      else { out.push(L(r.pick(['fst', 'fstp']), sti(r.int(d)))); }
      if (out.at(-1).m.startsWith('fstp') || out.at(-1).m.startsWith('fistp')) d--;
      cc = null;
    } else if (kind < 60 && d > 0 && nearest) {
      const op = r.pick(['fadd', 'fsub', 'fsubr', 'fmul', 'fdiv', 'fdivr']);
      const shape = r.int(7);
      if (shape === 0) out.push(L(op, D()));
      else if (shape === 1) out.push(L(op, F()));
      else if (shape === 2) out.push(L(op, ST0, sti(r.int(d))));
      else if (shape === 3 && d > 1) out.push(L(op, sti(r.int(d)), ST0));
      else if (shape === 4 && d > 1) { out.push(L(`${op}p`, sti(1 + r.int(d - 1)), ST0)); d--; }
      else if (shape === 5 && d > 1) { out.push({ m: op, n: `${op}p st1,st0` }); d--; }
      else out.push(L(`fi${op.slice(1)}`, r.int(2) ? fmem(FT.i32 + 4 * r.int(4), 4) : fmem(FT.i16 + 2 * r.int(4), 2)));
      cc = null;
    } else if (kind < 68 && d > 0) {
      const op = nearest ? r.pick(['fchs', 'fabs', 'fsqrt', 'frndint']) : r.pick(['fchs', 'fabs', 'frndint']);
      out.push(L(op)); cc = null;
    } else if (kind < 72 && d > 1) {
      out.push(L('fxch', sti(1 + r.int(d - 1)))); cc = null;
    } else if (kind < 86 && d > 0) {
      const shape = r.int(8);
      if (shape === 0 && d > 1) out.push(L(r.pick(['fcom', 'fucom']), sti(1 + r.int(d - 1))));
      else if (shape === 1 && d > 1) { out.push(L(r.pick(['fcomp', 'fucomp']), sti(1 + r.int(d - 1)))); d--; }
      else if (shape === 2 && d > 1) { out.push(L(r.pick(['fcompp', 'fucompp']))); d -= 2; }
      else if (shape === 3) out.push(L('fcom', D()));
      else if (shape === 4) { out.push(L('fcomp', F())); d--; }
      else if (shape === 5 && d > 1) {
        // fcomi writes EFLAGS directly; a jump reads them.
        const op = r.pick(['fcomi', 'fcomip', 'fucomi', 'fucomip']);
        out.push(L(op, ST0, sti(1 + r.int(d - 1))));
        if (op.endsWith('p')) d--;
        const k = lab++;
        out.push({ m: `${r.pick(['jz', 'jc', 'jbe', 'ja', 'jp', 'jnp'])} F${k}`, n: '' });
        out.at(-1).n = out.at(-1).m;
        out.push(L('inc', reg('edx')), { label: `F${k}` });
        cc = null;
        continue;
      } else out.push(L('ftst'));
      cc = 'cmp';
      // The status word reaches a jump through AX and SAHF, as Visual C++ code does it.
      if (cc && r.int(2)) {
        const k = lab++;
        out.push(L('fnstsw', reg('ax')), L('sahf'), { m: `${r.pick(['jz', 'jc', 'jbe', 'ja', 'jp', 'jnp'])} F${k}`, n: '' });
        out.at(-1).n = out.at(-1).m;
        // AX keeps the whole status word: its exception flags and C1 are not modelled, so mask them.
        out.push(L('inc', reg('edx')), { label: `F${k}` }, L('and', reg('eax'), imm(0x4500)));
      }
    } else if (kind < 96 && d < 7) {
      // fprem is not here: Unicorn's QEMU 5 computes it in double (part D asks a newer QEMU).
      out.push(L('fild', fmem(FT.small + 2 * r.int(4), 2)), L('fld', D()), L('fscale'), L('fstp', sti(1)));
      d++; cc = null;
    } else if (d < 8) {
      // An 80-bit store and load back.
      out.push(L('fld', D()), L('fstp', fmem(0xc00, 10)), L('fld', fmem(0xc00, 10)));
      d++; cc = null;
    }
  }
  // The condition codes, when defined; then the stack, top first.
  // C1 after a compare is 0 by the SDM and not by QEMU: compared only as fprem's quotient bit.
  if (cc) out.push(L('fnstsw', reg('ax')), L('and', reg('eax'), imm(cc === 'prem' ? 0x4700 : 0x4500)), L('mov', mem(STATUS, 4, false), reg('eax')));
  for (let k = 0; k < d; k++) out.push(L('fstp', fmem(STACK + 8 * k, 8)));
  return { lines: out, skip: [] };
}

/*
 * SSE. The registers start from a table of floats -- ordinary ones, zeros of both signs, infinities, denormals, NaNs quiet
 * and signalling -- and are stored at the end where the MMX registers and the x87 stack are not (XMMOUT).
 */
const XMMTAB = 0xb00, XMMOUT = 0xc00;
function sseSnippet(seed) {
  const r = rng(seed), out = [];
  for (const name of R[4]) out.push(L('mov', reg(name), imm(r.val(0xffffffff))));
  const EDGE = [0, 0x80000000, 0x3f800000, 0xbf800000, 0x7f800000, 0xff800000, 0x7fc00001, 0xffc12345, 0x7f812345, 1, 0x80000001, 0x7f7fffff,
    0x3f000000, 0x3fc00000, 0x40200000, 0xc0200000, 0x4f000000, 0xcf000000, 0x4effffff];
  for (let k = 0; k < 32; k++) out.push(L('mov', mem(XMMTAB + 4 * k, 4), imm(r.int(3) ? floatBits((r.int(2) ? -1 : 1) * (1 + r.u32() / 2 ** 32) * 2 ** (r.int(40) - 20)) : r.pick(EDGE))));
  for (let k = 0; k < 8; k++) out.push(L('movups', reg(`xmm${k}`), mem(XMMTAB + 4 * r.int(29), 16, false)));
  const x = () => reg(`xmm${r.int(8)}`), gp = () => reg(r.pick(R[4]));
  const m16 = () => mem(XMMTAB + 16 * r.int(8), 16, false), m4 = () => mem(XMMTAB + 4 * r.int(32), 4), m8 = () => mem(XMMTAB + 8 * r.int(16), 8, false);
  const to = (n) => mem(16 * r.int(XMMTAB / 16), n, n === 4);
  const ARITH = ['add', 'sub', 'mul', 'div', 'min', 'max', 'sqrt'], CMP = ['eq', 'lt', 'le', 'unord', 'neq', 'nlt', 'nle', 'ord'];
  const count = 10 + r.int(16);
  let lab = 0;
  for (let i = 0; i < count; i++) {
    const kind = r.int(16);
    if (kind < 4) out.push(L(`${r.pick(ARITH)}ps`, x(), r.int(3) ? x() : m16()));
    else if (kind < 6) out.push(L(`${r.pick(ARITH)}ss`, x(), r.int(3) ? x() : m4()));
    else if (kind === 6) out.push(L(`cmp${r.pick(CMP)}ps`, x(), r.int(3) ? x() : m16()));
    else if (kind === 7) out.push(r.int(2) ? L(`cmp${r.pick(CMP)}ss`, x(), r.int(3) ? x() : m4()) : L('cmpps', x(), x(), imm(r.int(8))));
    else if (kind === 8) out.push(L(r.pick(['andps', 'andnps', 'orps', 'xorps']), x(), r.int(3) ? x() : m16()));
    else if (kind === 9) out.push(L('shufps', x(), r.int(3) ? x() : m16(), imm(r.int(256))));
    else if (kind === 10) out.push(L(r.pick(['unpcklps', 'unpckhps']), x(), r.int(3) ? x() : m16()));
    else if (kind === 11) out.push(L(r.pick(['movlhps', 'movhlps', 'movaps', 'movss']), x(), x()));
    else if (kind === 12) out.push(r.int(2) ? L('movss', x(), m4()) : L(r.pick(['movlps', 'movhps']), x(), m8()));
    else if (kind === 13) { const op = r.pick(['movaps', 'movups', 'movntps', 'movss', 'movlps', 'movhps']); out.push(L(op, to(op === 'movss' ? 4 : op[4] === 'l' || op[4] === 'h' ? 8 : 16), x())); }
    else if (kind === 14) { const op = r.pick(['cvtsi2ss', 'cvttss2si', 'cvtss2si', 'movmskps']); out.push(op === 'cvtsi2ss' ? L(op, x(), gp()) : L(op, gp(), op !== 'movmskps' && r.int(3) === 0 ? m4() : x())); }
    else {
      const k = lab++, j = r.pick(['jz', 'jc', 'jbe', 'ja', 'jp', 'jnp']);
      out.push(L(r.pick(['comiss', 'ucomiss']), x(), r.int(3) ? x() : m4()), { m: `${j} L${k}`, n: `${j} L${k}` }, L('inc', reg('edx')), { label: `L${k}` });
    }
  }
  for (let k = 0; k < 8; k++) out.push(L(k & 1 ? 'movaps' : 'movntps', mem(XMMOUT + 16 * k, 16, false), reg(`xmm${k}`)));
  return { lines: out, skip: ['c', 'z', 's', 'o', 'p'] };
}

/*
 * PART D: the x87 operations Unicorn's QEMU 5 computes in host double -- fprem, the transcendentals
 * -- asked instead of the oracle container's x87 (a newer QEMU, whose x87 is 80-bit floatx80, run by
 * Docker under linux/386). Each entry sets a control word, pushes its inputs (the last on top), runs
 * one operation and stores what it leaves. gcc's GNU asm and PRISM's __asm run the same entries.
 * Exact where the result is exact; in ULPs (2) for a transcendental, which neither side rounds
 * correctly. Entries marked `open` are printed, not judged: they are where the oracle and the SDM
 * part ways, and no silicon is at hand to say which one a Pentium follows.
 */
function x87Table() {
  const out = [];
  const add = (cw, inputs, ops, pushes, judge) => out.push({ cw, inputs, ops, pushes, ...judge });
  const xs = [0, -0, 1e-9, 0.5, -0.75, 1, 1.5707963267948966, 2, 3.141592653589793, -3, 6, 10, -10, 100.25, 1e5];
  for (const x of xs) {
    add(0x27f, [x], ['fsin'], 1, { tol: 2 }); add(0x27f, [x], ['fcos'], 1, { tol: 2 });
    add(0x27f, [x], ['fsincos'], 2, { tol: 2 }); add(0x27f, [x], ['fptan'], 2, { tol: 2 });
  }
  for (const x of [-1, -0.5, -1e-6, 0, 1e-6, 0.25, 0.5, 0.999, 1]) add(0x27f, [x], ['f2xm1'], 1, { tol: 2 });
  for (const [y, x] of [[1, 1], [-1, 1], [1, -1], [-1, -1], [0, 1], [0, -1], [1, 0], [-1, 0], [3, 4], [1e-3, 10], [10, 1e-3]]) add(0x27f, [y, x], ['fpatan'], 1, { tol: 2 });
  for (const [y, x] of [[1, 2], [1, 8], [2.5, 10], [1, 0.5], [-3, 7], [1, 1e-5], [0.5, 1e10], [1, 1]]) add(0x27f, [y, x], ['fyl2x'], 1, { tol: 2 });
  for (const [y, x] of [[1, 0], [1, 1e-9], [1, 0.25], [2, -0.25], [1, 0.1]]) add(0x27f, [y, x], ['fyl2xp1'], 1, { tol: 2 });
  // fprem: the sign of a zero remainder, quotients past 2^53, and a partial reduction (C2).
  for (const [b, a] of [[3, 7], [3, -7], [-3, 7], [-5, -5], [5, 5], [1.25, 5.5], [3, 1e10], [0.1, 1e15], [7.5, 1e18], [3, 1e30], [7.5, 1e300], [1e-300, 1e-200]]) {
    add(0x27f, [b, a], ['fprem', 'fstp st(1)'], 1, { exact: true });
    add(0x27f, [b, a], ['fprem', 'fstsw ax'], 0, { exact: true, status: true });
  }
  for (const op of ['fldpi', 'fldl2e', 'fldl2t', 'fldlg2', 'fldln2', 'fld1', 'fldz']) add(0x27f, [], [op], 1, { exact: true });
  // Precision control on the square root, which the SDM lists (and MIRAGE does not apply).
  for (const x of [2, 3, 0.5, 10, 1e-5, 12345.678, 7.000001, 1e30]) { add(0x27f, [x], ['fsqrt'], 1, { exact: true }); add(0x07f, [x], ['fsqrt'], 1, { exact: true }); }
  // Floats in, so that the load is exact under either reading (QEMU rounds a double loaded at 24 bits).
  for (const [a, b] of [[1.1, 2.2], [1 / 3, 1], [1e10, 3.3]].map((p) => p.map(Math.fround))) for (const op of ['faddp st(1),st', 'fmulp st(1),st', 'fdivp st(1),st', 'fsubp st(1),st']) add(0x07f, [a, b], [op], 1, { exact: true });
  // Where the oracle rounds and the SDM says the precision control does not.
  for (const [n, x] of [[3, 1.1], [-2, 1 / 3]]) add(0x07f, [n, x], ['fscale', 'fstp st(1)'], 1, { open: 'fscale at 24 bits' });
  for (const x of [1.2345678901234567, 0.1]) add(0x07f, [x], [], 1, { open: 'a double loaded at 24 bits' });
  for (const x of [0.4567890123456789]) add(0x07f, [x], ['fsin'], 1, { open: 'fsin at 24 bits' });
  return out;
}

/** One entry as GNU asm (AT&T) and as MSVC asm. */
function x87Gnu(e, k) {
  const st = (t) => t.replace(/st\((\d)\)/g, '%%st($1)').replace(/\bst\b(?!\()/g, '%%st');
  const lines = ['fninit', `fldcw CW${k}`, ...e.inputs.map((_, i) => `fldl IN${k}+${8 * i}`),
    ...e.ops.map((o) => {
      const m = /^(f\w+) (.*)$/.exec(o);
      if (o === 'fstsw ax') return 'fnstsw %%ax\\n\\tmovw %%ax, SW';
      if (!m) return o;
      // AT&T reverses the operands of the two-register forms -- and gas, keeping the Unixware
      // assembler's mistake, encodes fsubp/fdivp to st(i) as fsubrp/fdivrp and back.
      const ops = m[2].split(',').map((x) => st(x.trim())).reverse();
      const swap = ops.length === 2 ? { fsubp: 'fsubrp', fsubrp: 'fsubp', fdivp: 'fdivrp', fdivrp: 'fdivp' }[m[1]] : null;
      return `${swap ?? m[1]} ${ops.join(', ')}`;
    }),
    ...Array.from({ length: e.pushes }, (_, i) => `fstpl OUT+${8 * i}`)];
  return lines.join('\\n\\t');
}
function x87Masm(e, k) {
  return ['fninit', `fldcw word ptr [CW${k}]`, ...e.inputs.map((_, i) => `fld qword ptr [IN${k}+${8 * i}]`),
    ...e.ops.map((o) => (o === 'fstsw ax' ? 'fnstsw ax\n  mov word ptr [SW],ax' : o)),
    ...Array.from({ length: e.pushes }, (_, i) => `fstp qword ptr [OUT+${8 * i}]`)].join('\n  ');
}
function x87Program(table, dialect) {
  const data = table.map((e, k) => `static unsigned short CW${k} = ${e.cw}; static double IN${k}[4] = { ${[...e.inputs, 0].map((v) => (Object.is(v, -0) ? '-0.0' : v.toPrecision(17))).join(', ')} };`).join('\n');
  const fns = table.map((e, k) => (dialect === 'gnu'
    ? `void t${k}(void) { __asm__ volatile("${x87Gnu(e, k)}" ::: "memory", "ax"); }`
    : `void t${k}(void) {\n  __asm {\n  ${x87Masm(e, k)}\n  }\n}`)).join('\n');
  return `#include <stdio.h>
#include <string.h>
double OUT[8]; unsigned short SW;
${data}
${fns}
${dialect === 'gnu' ? `int main(void) {
  unsigned long long u; int j;
${table.map((e, k) => `  memset(OUT, 0, sizeof OUT); SW = 0; t${k}(); for (j = 0; j < ${Math.max(e.pushes, 1)}; j++) { memcpy(&u, &OUT[j], 8); printf("%016llx ", u); } printf("%04x\\n", SW & 0x4700);`).join('\n')}
  return 0;
}` : ''}
`;
}

function captureX87() {
  const table = x87Table();
  const r = compileRun(x87Program(table, 'gnu'), { std: 'gnu99' });
  if (r.code !== 0) throw new Error(`the oracle's x87 program: ${r.stderr}`);
  const rows = r.stdout.trim().split('\n');
  return table.map((e, k) => ({ ...e, want: rows[k] }));
}

function replayX87(g, mutate = null) {
  const table = g.x87;
  if (!table) { report(false, 'D. x87 against the oracle container', 'no x87 table in the golden: --capture'); return; }
  const p = compileProgram([{ file: 'x87.c', source: x87Program(table, 'masm') }], { resolve: builtinHeaderResolver({}), collect: true });
  for (const f of p.failures ?? []) report(false, `D. ${f.fn} compiles`, f.message);
  const dv = p.mod.dv, OUTA = p.mod.symbols.get('OUT').addr, SWA = p.mod.symbols.get('SW').addr;
  let pass = 0, n = 0;
  const opens = [];
  for (let k = 0; k < table.length; k++) {
    const e = table[k];
    for (let j = 0; j < 8; j++) dv.setFloat64(OUTA + 8 * j, 0, true);
    dv.setUint16(SWA, 0, true);
    p.M._x86 = makeX86(); mutate?.(p.M._x86);
    try { p.F[`t${k}`](); } catch (err) { report(false, `D. entry ${k} runs`, err.message); continue; }
    const want = e.want.split(' ');
    const got = [];
    for (let j = 0; j < Math.max(e.pushes, 1); j++) got.push(dv.getBigUint64(OUTA + 8 * j, true).toString(16).padStart(16, '0'));
    got.push((dv.getUint16(SWA, true) & 0x4700).toString(16).padStart(4, '0'));
    const what = `${e.ops.join('; ') || 'load'} on [${e.inputs.join(', ')}] at cw ${e.cw.toString(16)}`;
    if (e.open) { opens.push(`${e.open}: ${got.slice(0, e.pushes).join(' ') === want.slice(0, e.pushes).join(' ') ? 'agree' : `PRISM ${got[0]}, oracle ${want[0]}`}`); continue; }
    n++;
    let ok = true;
    for (let j = 0; j < want.length; j++) {
      if (j === want.length - 1) { if (e.status && got[j] !== want[j]) ok = false; continue; }
      if (e.exact) { if (got[j] !== want[j]) ok = false; continue; }
      const a = Buffer.from(got[j], 'hex').readDoubleBE(0), b = Buffer.from(want[j], 'hex').readDoubleBE(0);
      if (!(Number.isNaN(a) && Number.isNaN(b)) && ulpDistance(a, b) > e.tol) ok = false;
    }
    if (ok) pass++;
    else if (!mutate) console.log(`       ${what}: PRISM ${got.join(' ')} | oracle ${e.want}`);
  }
  if (mutate) return { pass, n };
  report(pass === n, `D. x87 against the oracle container's: ${pass}/${n} entries`, 'fprem, constants, the precision control, transcendentals in 2 ULPs');
  for (const o of opens) console.log(`       open -- ${o}`);
  return { pass, n };
}

/** Stores the results, on both sides: the five general registers, then the eight MMX ones. */
const SAVE = [...R[4].map((name, k) => L('mov', mem(OUT + 4 * k, 4, false), reg(name))),
  ...Array.from({ length: 8 }, (_, k) => L('movq', mem(OUT + 0x20 + 8 * k, 8, false), reg(`mm${k}`)))];

// On the chip the MMX registers ARE the x87 registers' significands, which this model does not alias
// (src/asm/msvc-rt.js): an x87 case stores the general registers only.
const saveFor = (fpu) => (fpu ? SAVE.slice(0, 5) : SAVE);

function nasmSource(lines, fpu = false) {
  return ['bits 32', `mov ebx,${hex(LAYOUT.buf)}`, ...[...lines, ...saveFor(fpu)].map((l) => (l.label ? `${l.label}:` : l.n))].join('\n') + '\n';
}

/** The C function PRISM runs for a case: the snippet, the stores, then the flags into globals. */
function cFunction(k, lines, fpu = false) {
  const body = ['lea ebx,g_mem', ...[...lines, ...saveFor(fpu)].map((l) => (l.label ? `${l.label}_${k}:` : l.m.replace(/\b([LF]\d+)\b/g, `$1_${k}`)))];
  const flags = [['jnc', 'cf'], ['jnz', 'zf'], ['jns', 'sf'], ['jno', 'of'], ['jnp', 'pf']]
    .map(([j, f]) => `  ${j} no_${f}_${k}\n  mov g_${f},1\nno_${f}_${k}:`);
  return `void c${k}(void) {\n  __asm {\n${body.map((l) => `  ${l}`).join('\n')}\n${flags.join('\n')}\n  }\n}\n`;
}

/** The flag grid: every ALU operation at the three widths on pairs of edge values, as the LAST instruction. */
function edgeGrid() {
  const EDGE = [0, 1, 0x7f, 0x80, 0xff, 0x7fff, 0x8000, 0xffff, 0x7fffffff, 0x80000000, 0xffffffff];
  const out = [];
  for (const [w, d, s] of [[4, 'eax', 'ecx'], [2, 'ax', 'cx'], [1, 'al', 'cl']]) {
    const vals = [...new Set(EDGE.map((v) => (v & MASKW[w]) >>> 0))];
    for (const op of ['add', 'sub', 'cmp', 'and', 'or', 'xor', 'test', 'adc', 'sbb']) {
      for (const a of vals) for (const b of vals) {
        const pre = op === 'adc' || op === 'sbb' ? [L(a & 1 ? 'stc' : 'clc')] : [];
        out.push([L('mov', reg('eax'), imm(a)), L('mov', reg('ecx'), imm(b)), ...pre, L(op, reg(d), reg(s))]);
      }
    }
    for (const op of ['inc', 'dec', 'neg']) {
      for (const a of vals) for (const cf of ['clc', 'stc']) out.push([L('mov', reg('eax'), imm(a)), L(cf), L(op, reg(d))]);
    }
    for (const op of ['shl', 'shr', 'sar', 'rol', 'ror']) {
      for (const a of vals) for (const n of [1, 2, w * 8 - 1]) {
        out.push([L('mov', reg('eax'), imm(a)), L('clc'), L('add', reg('edx'), reg('edx')), L(op, reg(d), imm(n))]);
      }
    }
  }
  return out.map((lines) => ({ lines, skip: lines.at(-1).m.match(/^(s[ha][lr]|ro[lr]) .*,0x(?!1$)/) ? ['o'] : [] }));
}

/**
 * A case from its kind and seed: the generators are deterministic, so the golden keeps the seed and a
 * hash of the text, and the replay makes the text again -- a generator that drifted is caught by the
 * hash and asks for a recapture instead of comparing against answers to other questions.
 */
let GRID = null;
function generate(kind, seed, index) {
  if (kind === 'int') return snippet(seed);
  if (kind === 'grid') return (GRID ??= edgeGrid())[index];
  if (kind === 'sse') return sseSnippet(seed);
  return fpuSnippet(seed);
}
const linesHash = (lines) => createHash('sha256').update(JSON.stringify(lines.map((l) => (l.label ? `${l.label}:` : l.m)))).digest('hex').slice(0, 16);

function capture() {
  const dir = mkdtempSync(join(tmpdir(), 'msvcasm-'));
  const cases = [];
  const grid = edgeGrid();
  const N = CASES + grid.length + FPU_CASES + SSE_CASES;
  for (let k = 0; k < N; k++) {
    const kind = k < CASES ? 'int' : k < CASES + grid.length ? 'grid' : k < CASES + grid.length + FPU_CASES ? 'fpu' : 'sse';
    const seed = kind === 'int' ? 0x3a5e0000 + k * 7919 : kind === 'fpu' ? 0x0f870000 + k * 104729 : kind === 'sse' ? 0x55e00000 + k * 15485863 : 0;
    const { lines, skip } = generate(kind, seed, k - CASES);
    const src = join(dir, `c${k}.asm`), bin = join(dir, `c${k}.bin`);
    const fpu = kind === 'fpu';
    writeFileSync(src, nasmSource(lines, fpu));
    const a = spawnSync('nasm', ['-f', 'bin', src, '-o', bin], { encoding: 'utf8' });
    if (a.status !== 0) throw new Error(`nasm on case ${k}: ${a.stderr}\n${nasmSource(lines, fpu)}`);
    cases.push({ seed, lines, skip, code: readFileSync(bin).toString('hex'), fill: kind !== 'grid', kind });
  }
  const r = spawnSync(PY, [join(ROOT, 'tools/oracle/unicorn-pm32.py')], {
    input: JSON.stringify({ layout: LAYOUT, cases: cases.map((c) => ({ code: c.code, seed: c.seed, fill: c.fill })) }),
    encoding: 'utf8', maxBuffer: 64 << 20,
  });
  if (r.status !== 0) throw new Error(`unicorn-pm32.py: ${r.stderr}`);
  const { results } = JSON.parse(r.stdout);
  const golden = {
    _doc: 'Unicorn 32-bit (a Pentium III), running nasm -f bin of the SAME snippets PRISM translates from Visual C++ '
      + '__asm syntax. Captured by tools/gate-msvcasm.mjs --capture; replayed without Python or nasm.',
    layout: LAYOUT,
    cases: cases.map((c, i) => ({ seed: c.seed, fill: c.fill, kind: c.kind, ...(c.kind === 'grid' ? { index: i - CASES } : {}), hash: linesHash(c.lines),
      // Only the stored registers are kept for diagnosis: five general ones and eight MMX ones.
      want: results[i].error ? results[i] : { ...results[i], out: results[i].out.slice(0, 0xa0 * 2) } })),
    // Part D: the oracle container's x87, through gcc's GNU asm.
    x87: captureX87(),
  };
  mkdirSync(dirname(GOLDEN), { recursive: true });
  writeFileSync(GOLDEN, `${JSON.stringify(golden)}\n`);
  const errs = results.filter((x) => x.error).length;
  console.log(`captured ${cases.length} cases (${errs} that Unicorn could not finish) -> goldens/msvc-asm.json`);
}

/** Build every case once; `check(g, builds, mutate)` then runs them all, each on registers of its own. */
function buildAll(g, passes) {
  const globals = ['unsigned char g_mem[4096];', ...['cf', 'zf', 'sf', 'of', 'pf'].map((f) => `unsigned g_${f};`)].join('\n');
  const BATCH = 250, builds = [];
  for (let from = 0; from < g.cases.length; from += BATCH) {
    const part = g.cases.slice(from, from + BATCH);
    const src = `${globals}\n${part.map((c, j) => cFunction(from + j, c.lines, c.kind === 'fpu')).join('\n')}`;
    builds.push(compileProgram([{ file: 'cases.c', source: src }], { resolve: builtinHeaderResolver({}), memory: 8 << 20, collect: true, ...(passes ? { ir: { passes } } : {}) }));
  }
  return builds;
}

/** How many doubles lie between a and b. */
function ulpDistance(a, b) {
  const v = new DataView(new ArrayBuffer(16));
  v.setFloat64(0, a); v.setFloat64(8, b);
  const ord = (o) => { const x = v.getBigInt64(o); return x < 0n ? -(x & 0x7fffffffffffffffn) : x; };
  const d = ord(0) - ord(8);
  return Number(d < 0n ? -d : d);
}

function check(g, builds, mutate = null) {
  let pass = 0, skipped = 0, firstBad = null;
  const byKind = {};
  const BATCH = 250;
  for (let k = 0; k < g.cases.length; k++) {
    const c = g.cases[k];
    const p = builds[Math.floor(k / BATCH)];
    p.M._x86 = makeX86(); mutate?.(p.M._x86);
    const failed = new Map((p.failures ?? []).map((f) => [f.fn, f.message]));
    const dv = p.mod.dv, u8 = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
    const at = (n) => p.mod.symbols.get(n).addr;
    if (c.want.error) { skipped++; continue; }
    const why = [];
    if (failed.has(`c${k}`)) why.push(`refused: ${failed.get(`c${k}`)}`);
    else {
      const buf = at('g_mem');
      if (c.fill) u8.set(fillBytes(c.seed, g.layout.size), buf); else u8.fill(0, buf, buf + g.layout.size);
      for (const f of ['cf', 'zf', 'sf', 'of', 'pf']) dv.setUint32(at(`g_${f}`), 0, true);
      try { p.F[`c${k}`](); } catch (e) { why.push(`threw ${e.message}`); }
      if (!why.length) {
        for (const f of ['cf', 'zf', 'sf', 'of', 'pf']) {
          if (c.skip.includes(f[0])) continue;
          const got = dv.getUint32(at(`g_${f}`), true);
          if (got !== c.want[f]) why.push(`${f} ${got} want ${c.want[f]}`);
        }
        const mine = u8.subarray(buf, buf + g.layout.size);
        if (c.tol !== undefined) {
          // In ULPs: the transcendentals of a double are not the 80-bit unit's, and need not be.
          const dvm = new DataView(mine.buffer, mine.byteOffset, mine.byteLength);
          const wantv = Buffer.from(c.want.out, 'hex');
          for (let j = 0; j < c.pushes; j++) {
            const a = dvm.getFloat64(g.layout.out + 0x60 + 8 * j, true), b = wantv.readDoubleLE(0x60 + 8 * j);
            const ulps = Number.isNaN(a) && Number.isNaN(b) ? 0 : Object.is(a, b) ? 0 : ulpDistance(a, b);
            if (ulps > c.tol) why.push(`st(${j}) ${a} want ${b} (${ulps} ulp)`);
          }
        } else if (createHash('sha256').update(mine).digest('hex') !== c.want.mem) {
          const got = Buffer.from(mine.subarray(g.layout.out)).toString('hex');
          const names = [...R[4], 'sw', ...Array.from({ length: 8 }, (_, i) => `mm${i}`), ...Array.from({ length: 8 }, (_, i) => `st${i}`)];
          const diffs = names.map((n, i) => {
            const [o, len] = i < 5 ? [4 * i, 4] : i === 5 ? [0x18, 4] : i < 14 ? [0x20 + 8 * (i - 6), 8] : [0x60 + 8 * (i - 14), 8];
            const a = got.slice(o * 2, (o + len) * 2), b = c.want.out.slice(o * 2, (o + len) * 2);
            return a === b ? null : `${n} ${a} want ${b}`;
          }).filter(Boolean);
          why.push(diffs.length ? diffs.join('; ') : 'data memory differs');
        }
      }
    }
    const kind = c.kind ?? 'int';
    byKind[kind] ??= { pass: 0, n: 0 }; byKind[kind].n++;
    if (why.length) { if (!firstBad) firstBad = { k, why, lines: c.lines }; if (process.env.ALLBAD && !mutate) console.log(`  case ${k} (${kind}): ${why.join('; ')}`); } else { pass++; byKind[kind].pass++; }
  }
  return { pass, n: g.cases.length - skipped, skipped, firstBad, byKind };
}

/** Unicorn's rule for two NaNs (replay()). */
const qemuNaNs = (X) => { X.s.twoNaNs = (a, b) => { const q = (v) => (v >>> 22) & 1, m = (v) => v & 0x7fffff; return q(a) !== q(b) ? (q(a) ? a : b) : m(a) !== m(b) ? (m(a) > m(b) ? a : b) : (a >>> 0) < (b >>> 0) ? a : b; }; };

/** A function called from the middle of a run reads the registers, and what it leaves in them is read after it. */
const ACROSS = `
float one[4] = { 1.5f, 2.5f, 3.5f, 4.5f }, got[4], back[4];
static int callee(void) { __asm { movups got, xmm0
  addps xmm0, xmm0
  xor eax, eax } }
void across(void) { int (*f)(void) = callee; __asm { movups xmm0, one
  addps xmm0, xmm0
  mov eax, f
  call eax
  addps xmm0, xmm0
  movups back, xmm0 } }
float twice(float *p) { float r; __asm { mov eax, p
  movups xmm1, [eax]
  movaps xmm2, xmm1
  shufps xmm2, xmm2, 0ffh
  mulps xmm1, xmm2
  addps xmm1, xmm2
  movss r, xmm1 }
  return r; }`;
function across(passes) {
  const p = compileProgram([{ file: 'across.c', source: ACROSS }], { resolve: builtinHeaderResolver({}), ir: { passes } });
  p.F.across();
  const f = (n) => Array.from({ length: 4 }, (_, k) => p.mod.dv.getFloat32(p.mod.symbols.get(n).addr + 4 * k, true)).join();
  const text = /\nfunction [\w$]*twice\([^]*?\n\}/.exec(p.src)[0];
  return { right: f('got') === '3,5,7,9' && f('back') === '12,20,28,36', inFile: text.match(/\$x\.s\.\w+\(/g)?.length ?? 0 };
}

/** The snippets of the golden file, made again; how many are not those captured. */
function load() {
  const g = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  let drifted = 0;
  for (const c of g.cases) {
    const { lines, skip } = generate(c.kind, c.seed, c.index);
    if (linesHash(lines) !== c.hash) drifted++;
    c.lines = lines; c.skip = skip;
  }
  return { g, drifted, sse: { ...g, cases: g.cases.filter((c) => c.kind === 'sse') } };
}
const IN_FILE = [], IN_VARIABLES = ['sse'], CHECKED = ['sse-check'];

/** What no snippet does: the registers across functions, early returns and calls, a full x87 stack, a dividend past 2^52. */
const WHOLE = `
unsigned short sw; double nine[9]; unsigned lo, hi; unsigned long long mm[2];
int full(void) { __asm { finit
  fld1
  fldz
  fld1
  fldz
  fld1
  fldz
  fld1
  fldz
  fld1
  fstp nine
  fstsw sw
  fstp nine[8]
  fstp nine[16] }
  return (sw & 0x3fff) * 4 + (nine[0] != nine[0]) * 2 + (nine[1] == 0 && nine[2] == 1); }
static void fill(void) { __asm { finit
  fld1
  fld1
  fld1
  fld1
  fld1
  fld1
  fld1
  fldz } }
int over(void) { fill(); __asm { fld1
  fstp nine
  fstsw sw
  fstp nine[8]
  finit }
  return (sw & 0x3fff) * 4 + (nine[0] != nine[0]) * 2 + (nine[1] == 0); }
static void bump(void) { __asm { movd mm1, lo
  paddd mm0, mm1 } }
int early(int n) { lo = 5; __asm { pcmpeqd mm0, mm0 }
  if (n) { __asm { psrld mm0, 28 } return 1; }
  __asm { psrld mm0, 24 } return 2; }
int kept(int n) { early(n); __asm { movd hi, mm0 } return hi; }
int called(void) { __asm { pxor mm0, mm0 } bump(); __asm { paddd mm0, mm0 } bump(); __asm { movd hi, mm0 } return hi; }
int borrow(int a, int b) { int r; __asm { mov eax, a
  sub eax, b
  mov ecx, b
  mov r, ecx }
  if (a) { __asm { sbb eax, eax
    mov r, eax } }
  return r; }
int turns(int n) { int r; __asm { xor eax, eax
  mov ecx, n
  clc
  next: adc eax, eax
  cmp eax, 100
  dec ecx
  jnz next
  mov r, eax }
  return r; }
int round(int a) { int r; __asm { mov eax, a
  mov r, 0
  rol eax, 1
  jno done
  mov r, 1
  done: }
  return r; }
void imul1(int a, int b) { __asm { mov eax, a
  imul b
  mov lo, eax
  mov hi, edx } }
void mul1(int a, int b) { __asm { mov eax, a
  mul b
  mov lo, eax
  mov hi, edx } }
void idiv1(int h, int l, int d) { __asm { mov eax, l
  mov edx, h
  idiv d
  mov lo, eax
  mov hi, edx } }
void div1(int h, int l, int d) { __asm { mov eax, l
  mov edx, h
  div d
  mov lo, eax
  mov hi, edx } }
int shifted(int a, int b) { __asm { mov eax, a
  imul b
  shr eax, 16
  shl edx, 16
  add eax, edx } }`;
/** The names of what is wrong in WHOLE under these passes, and the program. */
function apart(passes, count = 4000) {
  const p = compileProgram([{ file: 'whole.c', source: WHOLE }], { resolve: builtinHeaderResolver({}), ir: { passes } }), wrong = [];
  const is = (name, want, ...a) => { let got; try { got = p.F[name](...a); } catch (e) { got = e.message; } if (got !== want) wrong.push(`${name}(${a})=${String(got).replace(/ /g, '_')}`); };
  is('full', 0x241 * 4 + 3); is('over', 0x241 * 4 + 3);
  is('kept', 15, 1); is('kept', 255, 0); is('called', 15);
  is('borrow', -1, 1, 2); is('borrow', 0, 2, 1); is('turns', 7, 4); is('round', 1, -0x80000000);
  const g = (n) => p.mod.dv.getInt32(p.mod.symbols.get(n).addr, true), r = rng(77), S = (v) => BigInt(v | 0), U = (v) => BigInt(v >>> 0);
  const low = (v) => Number(BigInt.asIntN(32, v)), fits = (q, lo, hi) => q >= lo && q <= hi;
  let seen = 0;
  const pair = (what, l, h) => { seen++; if (g('lo') !== l || g('hi') !== h) { if (!wrong.includes(what)) wrong.push(what); } };
  for (let i = 0; i < count; i++) {
    const a = r.val(-1) | 0, b = r.val(-1) | 0, h = (r.int(2) ? r.val(-1) : r.val(-1) >> r.int(31)) | 0;
    p.F.imul1(a, b); const s = S(a) * S(b); pair('imul', low(s), low(s >> 32n));
    p.F.mul1(a, b); const u = U(a) * U(b); pair('mul', low(u), low(u >> 32n));
    for (const [op, n, d, min, max] of [['idiv', (S(h) << 32n) | U(a), S(b), -(2n ** 31n), 2n ** 31n - 1n], ['div', (U(h) << 32n) | U(a), U(b), 0n, 2n ** 32n - 1n]]) {
      const ok = d !== 0n && fits(n / d, min, max);
      try { p.F[`${op}1`](h, a, b); if (ok) pair(op, low(n / d), low(n % d)); else wrong.push(`${op}_goes_on`); } catch (e) { if (ok || !/by zero|overflow/.test(e.message)) wrong.push(`${op}_throws`); }
    }
  }
  return { wrong: [...new Set(wrong)], seen, text: /\nfunction [\w$]*shifted\([^]*?\n\}/.exec(p.src)[0] };
}

// Assembler beside C that the passes work on: what it names stays in memory, and the rest of the function does not.
const BESIDE = `
union Lanes { int i[2]; short s[4]; };
static Lanes add(Lanes a, Lanes b) { Lanes r; for (int k = 0; k < 4; k++) r.s[k] = a.s[k] + b.s[k]; return r; }
int free_of_it(int a, int b) { Lanes x, y; x.i[0] = a; x.i[1] = b; y = add(x, x); __asm { emms }
  return y.i[0] * 7 + y.s[3]; }
int named(int a, int b) { int t[3]; Lanes x; x.i[0] = a; x.i[1] = b; t[0] = a; t[1] = b; t[2] = 5; x = add(x, x);
  __asm { mov eax, t[4]
    add t[0], eax
    lea ecx, x
    mov dword ptr [ecx+4], 9
    inc t[8] }
  return t[0] * 100 + t[1] * 10 + t[2] + x.i[1] * 1000 + x.s[0]; }
`;
function beside(passes) {
  const p = compileProgram([{ file: 'beside.cpp', source: BESIDE }], { resolve: builtinHeaderResolver(), cxx: { compiler: 'msvc' }, ...(passes ? { ir: { passes } } : {}) }), wrong = [];
  const f = (n) => p.F[Object.keys(p.F).find((k) => k.includes(n))];
  const low = (v) => v << 16 >> 16, sum = (a, b) => [low(2 * a), low(2 * (a >> 16) + 0), low(2 * b), low(2 * (b >> 16))];
  for (const [a, b] of [[3, 4], [70000, -5], [-1, 0x7fffffff], [0x12345678, 40000]]) {
    const s = sum(a, b), i0 = s[0] & 65535 | s[1] << 16;
    if (f('free_of_it')(a, b) !== (Math.imul(i0, 7) + s[3] | 0)) wrong.push(`free_of_it(${a},${b})`);
    if (f('named')(a, b) !== (Math.imul(a + b | 0, 100) + Math.imul(b, 10) + 6 + 9000 + s[0] | 0)) wrong.push(`named(${a},${b})`);
  }
  return { wrong, memory: /\nfunction [\w$]*free_of_it[^]*?\n\}/.exec(p.src)[0].match(/D\.[gs]et|M\.copy/g)?.length ?? 0 };
}
const REG_FILE = [], REG_VARIABLES = ['registers'], REG_CHECKED = ['registers-check'];
/** The snippets that are not SSE, or `each` of each kind. */
const plain = (g, each = Infinity) => { const n = {}; return { ...g, cases: g.cases.filter((c) => c.kind !== 'sse' && (n[c.kind ?? 'int'] = (n[c.kind ?? 'int'] ?? 0) + 1) <= each) }; };
const REG_RED = {
  'a flag a jump reads taken for unused': ['conds.flatMap((c) => readsOf(c.js))', '[]'],
  'a flag another block reads taken for unused': ['for (const x of liveFlags(r.js, [])) live.add(x);', ''],
  'a flag set on a condition taken for set': ['if (!w.depth && !w[1] && !w[2]) for', 'for'],
  'a flag read to make another taken for unused': ['for (const f of readsOf(`${w[2] ?? \'\'}${w[4]}`)) live.add(f);', ''],
  'the x87 values left in their variables': ["held.splice(0).map((v) => `$f.push(${v});`).join('')", "(held.splice(0), '')"],
  'the x87 values put back in the wrong order': ['held.splice(0).map((v)', 'held.splice(0).reverse().map((v)'],
  'fxch forgotten': ['[held[a], held[b]] = [held[b], held[a]];', ''],
  'a register under the variables read at the wrong depth': ['`$f.get(${check ? k : k - n})`', '`$f.get(${k})`'],
  'a push that never finds the stack full': ['if(!$f.empty[${slot}])${s}=$f.full(${slot})', ''],
  'a ninth value beside the eight': ['if (n === 8) out += put();', ''],
  'the MMX registers not written back': ['if (written.size) {', 'if (false) {'],
  'the MMX registers not written back at a return': ['for (const [list, ret] of returns)', 'for (const [list, ret] of [])'],
  'the MMX registers kept across a call': ['if (!calls && known', 'if (known'],
  'a call on the register file given old values': ["check ? '' : reads.map", "check || true ? '' : reads.map"],
  'the result of a call on the register file not taken': ['return `${before}${out}${cells(+d)', 'return `${before}${out}${[]'],
};

/** src/ir/sse.js with one thing wrong: each must turn a case of part A, or the call above, red. */
const PASS_RED = {
  'a register read in the middle of a run taken from the file': ['if (!lanes.has(k)) {', 'if (home.get(k) !== lanes.get(k) || !lanes.has(k)) {'],
  'the registers not written back': ['[...lanes].filter(([k, v]) => home.get(k) !== v)', '[]'],
  'a run that goes on over a call': ["x?.k === 'asm' && !x.calls", "x?.k === 'asm'"],
  'a NaN that loses its bits in a store': ['else ${bits(N(v))};` :', 'else ${num(F(v))};` :'],
  'a NaN taken for bits it does not have': ['===$f${id}?$xu[${F32}]|0:$n${id};', '===$f${id}?$xu[${F32}]|0:$xu[${F32}]|0;'],
  'minps giving the destination for a NaN': ["nan: () => N(y) }", "nan: () => N(x) }"],
  'minps giving the destination for two zeros': ["${f === 'min' ? '<' : '>'}${F(y)}", "${f === 'min' ? '<=' : '>='}${F(y)}"],
  'a result kept in double': ['`Math.fround(${F(x)}${SIGN[f]}${F(y)})`', '`${F(x)}${SIGN[f]}${F(y)}`'],
  'a square root kept in double': ['`Math.fround(Math.sqrt(${F(y)}))`', '`Math.sqrt(${F(y)})`'],
  'an integer converted without rounding': ['`Math.fround(${p.v}|0)`', '`(${p.v}|0)`'],
  'cmpnltps false for a NaN': ['nlt: (a, b) => `!(${a}<${b})`', 'nlt: (a, b) => `${a}>=${b}`'],
  'andnps complementing the source': ['andn: (a, b) => `~${a}&${b}`', 'andn: (a, b) => `${a}&~${b}`'],
  'comiss calling a NaN equal only': ['$e.cf=$e.pf|(', '$e.cf=('],
  'sign bits out of place': ['>>>31<<${l}', '>>>31<<${3 - l}'],
  'movss from memory keeping the other lanes': ['x === 0 ? say(value({ bits: () => \'0\' }))', 'x === 0 ? get(p.d, l)'],
};

function replay() {
  if (!existsSync(GOLDEN)) { console.log('no goldens/msvc-asm.json: run with --capture first'); process.exit(1); }
  const { g, drifted, sse } = load();
  if (drifted) { report(false, 'A. the snippets are the ones captured', `${drifted} differ: the generator changed, run --capture`); return; }
  const builds = buildAll(g);
  const { pass, n, skipped, firstBad, byKind } = check(g, builds), whole = pass;
  /*
   * Unicorn's QEMU 5 picks between two NaNs by the x87's rule for SSE too: a quiet one over a signalling one, else
   * the larger significand. The SDM gives SSE the first operand. The cases that part there, and no others, must
   * agree once PRISM is given that rule.
   */
  const asQemu = check({ ...g, cases: g.cases.map((c) => (c.kind === 'sse' ? c : { ...c, want: { error: 'not asked' } })) }, builds, qemuNaNs);
  const two = byKind.sse.n - byKind.sse.pass;
  report(asQemu.pass === asQemu.n && two > 0 && two < 40, `A. SSE with Unicorn's choice of two NaNs: ${asQemu.pass}/${asQemu.n}`, `${two} of them differ by that choice alone`);
  report(pass === n - two, `A. Unicorn 32-bit: ${pass}/${n - two} other cases agree`, skipped ? `(${skipped} Unicorn could not finish)` : '');
  const KIND = { int: 'random integer and MMX snippets', grid: 'the flag grid', fpu: 'x87 snippets, exact', sse: 'SSE snippets, exact' };
  for (const [k, v] of Object.entries(byKind)) console.log(`        ${KIND[k] ?? k}: ${v.pass}/${v.n}`);
  if (firstBad && pass !== n - two) {
    console.log(`       first disagreement, case ${firstBad.k}: ${firstBad.why.slice(0, 4).join('; ')}`);
    for (const l of firstBad.lines) console.log(`         ${l.label ? `${l.label}:` : l.m}`);
  }
  // The three forms of an SSE instruction: a call on the register file, lanes in variables, and both held together.
  const inFile = buildAll(sse, IN_FILE), base2 = check(sse, inFile, qemuNaNs);
  report(base2.pass === base2.n, `A. SSE on the register file (no pass): ${base2.pass}/${base2.n}`);
  const both = check(sse, buildAll(sse, CHECKED), qemuNaNs);
  report(both.pass === both.n, `A. SSE in variables, each against the register file: ${both.pass}/${both.n}`, both.firstBad?.why[0] ?? '');
  const calls = [IN_FILE, IN_VARIABLES, CHECKED].map(across);
  report(calls.every((c) => c.right), 'A. xmm0 across a call to a function that reads and writes it');
  report(calls[0].inFile > 0 && calls[1].inFile === 0, 'A. twice(): calls on the register file left by the pass', `${calls[1].inFile} of ${calls[0].inFile}`);
  // The registers in the machine's objects, and in variables held against them; the default build has them in variables.
  for (const [what, passes] of [["in the machine's objects (no pass)", REG_FILE], ['in variables, each against the machine', REG_CHECKED]]) {
    const some = plain(g), c = check(some, buildAll(some, passes));
    report(c.pass === c.n, `A. registers ${what}: ${c.pass}/${c.n}`, c.firstBad?.why[0] ?? '');
  }
  for (const passes of [[], ['unroll', 'inline', 'scalars'], ['unroll', 'inline', 'scalars-check'], null]) {
    const { wrong, memory } = beside(passes);
    report(!wrong.length && (memory === 0) === (passes?.at(-1) === 'scalars' || !passes), `A. C beside assembler, ${passes ? passes.join(' + ') || 'no pass' : 'as by default'}`, wrong.join(' ') || `${memory} accesses to memory`);
  }
  const alone = [REG_FILE, REG_VARIABLES, REG_CHECKED].map((p) => apart(p));
  for (const [k, c] of alone.entries()) report(!c.wrong.length, `A. across functions, a full stack, 64-bit products, form ${k + 1} of 3`, c.wrong.join(' ').slice(0, 150) || `${c.seen} products and quotients`);
  report(/\$e\b/.test(alone[0].text) && !/\$e\b|par\[|BigInt/.test(alone[1].text), 'A. a 16.16 product: no register object, no parity, no BigInt');
  // Each mutation of the MMX runtime must be caught.
  const MUTATIONS = {
    'minps gives the destination for a NaN': (X) => { const { f, u } = X.s; X.s.minps = (d, s) => { for (let k = 0; k < 4; k++) if (f[s * 4 + k] < f[d * 4 + k]) u[d * 4 + k] = u[s * 4 + k]; }; },
    'cvtss2si truncates': (X) => { const t = X.s.toInt; X.s.toInt = (s) => t(s, true); },
    'a new NaN is positive': (X) => { const { f } = X.s; X.s.mulps = (d, s) => { for (let k = 0; k < 4; k++) f[d * 4 + k] *= f[s * 4 + k]; }; },
    'a count in a register keeps its low bits only': (X) => { const f = X.psrlw; X.psrlw = (d, s) => { const v = X.u32[s * 2]; X.u32[s * 2] = v & 15; f(d, s); if (d !== s) X.u32[s * 2] = v; }; },
  };
  // ...and of the x87's: part C or part D must turn red.
  const X87_MUTATIONS = {
    'precision control ignored': (X) => { X.f.r = (v) => v; },
    'frndint truncates': (X) => { X.f.rint = Math.trunc; },
    'fprem leaves the quotient bits': (X) => { const p = X.f.prem; X.f.prem = () => { const sw = X.f.sw; p(); X.f.sw = (X.f.sw & ~0x4300) | (sw & 0x4300); }; },
    'fcom reverses below and above': (X) => { const c = X.f.com; X.f.com = (a, b) => c(b, a); },
  };
  for (const [name, mutate] of Object.entries(MUTATIONS)) {
    // The SSE ones change the register file's instructions, which only the build without the pass calls.
    const onFile = /X\.s\b/.test(mutate), m = onFile ? check(sse, inFile, (X) => { qemuNaNs(X); mutate(X); }) : check(g, builds, mutate), pass = onFile ? base2.pass : whole;
    report(m.pass < pass, `   mutation '${name}' is caught`, `${pass - m.pass} more cases red`);
  }
  // Those of what is emitted in place are in the emitter: the MMX cases are built again under each.
  const some = { ...g, cases: g.cases.filter((c) => c.kind === 'int' || c.kind === undefined).slice(0, 750) }, base = check(some, builds);
  for (const [name, table, op, wrong] of [
    ['pmulhw gives the low halves', MMX_EMIT, 'pmulhw', (a, b, c, d) => MMX_EMIT.pmullw(a, b, c, d)],
    ['paddsw wraps', MMX_EMIT, 'paddsw', MMX_EMIT.paddw],
    ['psrlw keeps a count past 15', MMX_SHIFT_EMIT, 'psrlw', ((f) => (a, b, n) => f(a, b, n & 15))(MMX_SHIFT_EMIT.psrlw)],
  ]) {
    const right = table[op];
    table[op] = wrong;
    const m = check(some, buildAll(some));
    table[op] = right;
    report(m.pass < base.pass, `   mutation '${name}' is caught`, `${base.pass - m.pass} more cases red`);
  }
  replayX87(g);
  for (const [name, mutate] of Object.entries(X87_MUTATIONS)) {
    const c = check(g, builds, mutate), d = replayX87(g, mutate);
    const red = (pass - c.pass) + (d.n - d.pass);
    report(red > 0, `   mutation '${name}' is caught`, `${pass - c.pass} more cases and ${d.n - d.pass} entries red`);
  }
}

// ------------------------------------------------------------------------------------------ part B
const PROBES = `
typedef unsigned long long u64;
typedef struct { int pad; int Src; int Count; } Ctx;
enum { SEVEN = 7 };
int global = 5;
u64 mmsave;

int b_param(int a) { __asm { mov eax, [a] ; a comment that is not an instruction: mov eax, 0
    add eax, a } }
int b_local(void) { int x = 20; __asm { mov eax, x
  add x, eax }
  return x; }
int b_static(void) { static int s = 3; __asm { mov eax, s
  imul eax, eax, 11 } }
int b_global(void) { __asm add global, 10
  return global; }
int b_field(Ctx *c) { __asm { mov esi, [c]
  mov eax, [esi]Ctx.Count
  add eax, Ctx.Src } }
int b_enum(void) { __asm { mov eax, SEVEN } }
int shiftmem[8] = { 0, 1, 2, 3, 40, 5, 6, 7 };
int b_consts(int x) { __asm { mov eax, x
  and eax, not 7
  lea esi, shiftmem
  add eax, [esi + ((0x40 >> 4) * 4)]
  add eax, [esi + ((0x43 & 0xf) * 4)]
  add eax, (1 << 4) + 1 } }
int b_labels(int n) { __asm {
    xor eax, eax
    mov ecx, n
  again: add eax, ecx
    dec ecx
    jnz again } }
int b_computed(int m) {
  int r = 0;
  __asm {
    lea eax, l0
    cmp m, 1
    jne go
    lea eax, l1
  go:
    jmp eax
  l0:
    mov r, 100
    jmp done
  l1:
    mov r, 200
  done:
  }
  return r;
}
int b_oneline(void) { __asm mov eax, 1 __asm add eax, 2
  __asm { emms }; }
u64 b_edxeax(void) { __asm { mov edx, 0x11223344
  mov eax, 0x55667788 } }
unsigned char b_al(void) { __asm { mov eax, 0x1ff } }
short b_ax(void) { __asm { mov eax, 0x18000 } }
void b_mmset(void) { __asm { pcmpeqb mm5, mm5
  psrlw mm5, 1 } }
/* .kkrieger's _types.hpp, as written (the calling conventions dropped). */
void sFloatFix(void) { __asm {
    fclex;
    push 0103fh; // round to nearest even + single precision
    fldcw [esp];
    pop eax; } }
unsigned short b_cw(void) { unsigned short cw; __asm { fnstcw cw } return cw; }
int sFtol(const float f) { __asm {
    fld f
    push eax
    fistp dword ptr [esp]
    pop eax } }
float sFRound(const float f) { __asm {
    fld f
    frndint } }
void sFSinCos(const float x, float *sine, float *cosine) { __asm {
    fld x;
    fsincos;
    mov eax,[cosine];
    fstp dword ptr [eax];
    mov eax,[sine];
    fstp dword ptr [eax]; } }
int sMulShift(int var_a, int var_b) { __asm {
    mov eax, var_a
    imul var_b
    shrd eax, edx, 16 } }
int sDivShift(int var_a, int var_b) { __asm {
    mov eax,var_a
    mov edx,eax
    shl eax,16
    sar edx,16
    idiv var_b } }
int sMulDiv(int var_a, int var_b, int var_c) { __asm {
    mov eax,var_a
    imul var_b
    idiv var_c } }
float b_sincos(void) { float s, c; sFSinCos(0.5f, &s, &c); return s * 1000 + c; }
/* kdoc.cpp's CallCode: the operator's arguments copied onto the stack, then a call through a pointer. */
static int CallCode(int code, int *para, int count) {
  int result;
  __asm {
    mov eax,code
    mov esi,para
    mov ecx,count
    push ebp
    mov ebp,esp
    sub esp,ecx
    sub esp,ecx
    sub esp,ecx
    sub esp,ecx
    mov edi,esp
    rep movsd

    call eax

    mov esp,ebp
    pop ebp
    mov result,eax
  }
  return result;
}
int op3(int a, float b, int c) { return a * 1000 + (int)(b * 10) + c; }
int b_callcode(void) {
  float f = 2.5f;
  int para[3];
  para[0] = 7; para[1] = *(int *)&f; para[2] = 9;
  return CallCode((int)op3, para, 3);
}
/* a call through a register to a function returning a float: the result is ST(0), stored by fstp */
float opf(int a, int b) { return a * 0.5f + b; }
int b_callfloat(void) {
  float r;
  void *fn = (void *)opf;
  __asm {
    push 6
    push 9
    mov eax,fn
    call eax
    add esp,8
    fstp r
  }
  return (int)(r * 100);
}
int b_mmget(void) { __asm { movq mmsave, mm5
  emms }
  return mmsave == 0x7fff7fff7fff7fffULL; }
`;
// The same through the C++ front end, which rewrites the names first (src/cxx/sema-stmt.js msvcAsm).
const CXX_PROBES = `
typedef unsigned __int64 sU64;
struct Base { int pad; };
struct Ctx : Base { sU64 *Src; int XShift; };
enum { SEVEN = 7 };
namespace N { int g = 4; }
void Fade64(sU64 &r, sU64 &c0, sU64 &c1, int fade) {
  static const sU64 xor0 = 0xffffffff00000000;
  static const sU64 add0 = 0x0000800100000000;
  __asm {
    mov eax, [c0];
    movq mm2, [eax];
    mov eax, [c1];
    movq mm3, [eax];
    movd mm0, [fade];
    punpckldq mm0, mm0;
    psrad mm0, 1;
    pxor mm0, [xor0];
    paddd mm0, [add0];
    packssdw mm0, mm0;
    punpcklwd mm0, mm0;
    movq mm1, mm0;
    punpcklwd mm0, mm0;
    punpckhwd mm1, mm1;
    mov eax, [r];
    pmulhw mm3, mm0;
    pmulhw mm2, mm1;
    paddw mm2, mm3;
    psllw mm2, 1;
    movq [eax], mm2;
    emms;
  }
}
int x_fade(void) {
  sU64 r, a = 0x4000300020001000ULL, b = 0x1000200030004000ULL;
  Fade64(r, a, b, 0x4000);
  return r == 0x34002c0024001c00ULL;
}
int x_names(Ctx *ctx) { __asm {
    mov esi, [ctx];
    mov eax, [esi]Ctx.XShift;
    add eax, SEVEN
    add eax, N::g } }
class K { public: int v; int get() { int t = v; __asm { mov eax, t
  shl eax, 1 } } };
/* _viruz2.cpp's CV2MPlayer::Play: this in a register, a member as its offset. */
class V { public: int pad; int m_samplerate; int m_tpc; int ratio(int a_time) { int d;
  __asm {
    mov  ecx, this
    mov  eax, [a_time]
    mov  ebx, [ecx + m_samplerate]
    imul ebx
    mov  ebx, [ecx + m_tpc]
    idiv ebx
    mov  [d], eax
  }
  return d; } };
int x_member(void) { V v; v.m_samplerate = 44100; v.m_tpc = 7; return v.ratio(1000); }
int x_method(void) { K k; k.v = 21; return k.get(); }
`;

const REFUSE = [
  ['ebp', 'int f(void) { __asm { mov eax, [ebp+8] } }', /ebp/],
  ['call', 'void g(void); void f(void) { __asm { call g } }', /call/],
  ['int', 'void f(void) { __asm { int 3 } }', /int' outside a Watcom/],
  // Ports and the interrupt flag are a DOS routine's (a Watcom #pragma aux), never a Win32 block's.
  ['out', 'void f(void) { __asm { out dx, al } }', /out' outside a Watcom/],
  ['cli', 'void f(void) { __asm { cli } }', /cli' outside a Watcom/],
  ['an x87 instruction outside the subset', 'float x; void f(void) { __asm { fld x \n fxtract } }', /fxtract/],
  ['a string instruction that compares', 'void f(void) { __asm { rep scasb } }', /scasb/],
  ['an unknown label', 'void f(void) { __asm { jmp nowhere } }', /nowhere/],
  ['an SSE approximation', 'void f(void) { __asm { rsqrtps xmm0,xmm1 } }', /rsqrtps/],
  ['an unsized operand', 'struct S { int a, b; } s; void f(void) { __asm { inc [s] } }', /size/],
  ['an unknown instruction', 'void f(void) { __asm { addpd xmm0,xmm1 } }', /addpd/],
  ['a model that is not flat', 'void f(void) { __asm { nop } }', /flat/, { model: 'dos16m' }],
];

function probes() {
  const p = compileProgram([{ file: 'probes.c', source: PROBES }], { resolve: builtinHeaderResolver({}), collect: true });
  for (const f of p.failures ?? []) report(false, `B. ${f.fn} compiles`, f.message);
  const call = (name, ...a) => { try { return p.F[name](...a); } catch (e) { return `threw ${e.message}`; } };
  const B = (what, got, want) => report(got === want, `B. ${what}`, got === want ? '' : `got ${got} want ${want}`);
  B('a parameter by name, bracketed and bare; `;` begins a comment', call('b_param', 4), 8);
  B('a local, read and written', call('b_local'), 40);
  B('a static local; three-operand imul', call('b_static'), 33);
  B('a global, the one-line form', call('b_global'), 15);
  const ctx = p.M.rt.malloc(12);
  p.mod.dv.setInt32(ctx + 4, 30, true); p.mod.dv.setInt32(ctx + 8, 12, true);
  B('[esi]Type.field and Type.field as offsets', call('b_field', ctx), 16);
  B('an enum constant', call('b_enum'), 7);
  B('constants with NOT, >>, << and & (fried, genbitmap.cpp)', call('b_consts', 23), 16 + 40 + 3 + 17);
  B('a label before an instruction', call('b_labels', 10), 55);
  B('lea reg,label + jmp reg (Bitmap_Inner\'s dispatch), first way', call('b_computed', 0), 100);
  B('lea reg,label + jmp reg, the other way', call('b_computed', 1), 200);
  B('two __asm on one line, then `__asm { emms };`', call('b_oneline'), 3);
  B('a long long returned in EDX:EAX', String(call('b_edxeax')), String(0x1122334455667788n));
  B('an unsigned char returned in AL', call('b_al'), 0xff);
  B('a short returned in AX, sign-extended', call('b_ax'), -32768);
  call('b_mmset');
  const fl = (v) => Math.fround(v);
  call('sFloatFix');
  B('push 0103fh / fldcw [esp] / pop eax: sFloatFix sets the control word', call('b_cw'), 0x103f);
  B('fistp dword ptr [esp] then pop eax: sFtol rounds to nearest even', `${call('sFtol', 2.5)} ${call('sFtol', -3.5)} ${call('sFtol', 7.25)}`, '2 -4 7');
  B('a float returned in ST(0): sFRound', call('sFRound', 3.5), 4);
  B('fsincos through two pointers', call('b_sincos'), fl(fl(fl(Math.sin(0.5)) * 1000) + fl(Math.cos(0.5))));
  B('imul + shrd: sMulShift, 16.16 fixed point', call('sMulShift', 3 << 16, -(5 << 15)), -(15 << 15));
  B('shl/sar + idiv: sDivShift', call('sDivShift', 3 << 16, 2 << 16), 3 << 15);
  B('CallCode: push ebp/mov ebp,esp, rep movsd the arguments, call eax', call('b_callcode'), 7034);
  B('call eax to a function returning a float, its result in ST(0)', call('b_callfloat'), 1050);
  // The same calls from a SNAPSHOT (what a page loads): call reg reads the callee's declared return type, which
  // the snapshot must keep -- without it EAX was left as it was, and .kkrieger's CallCode returned garbage.
  {
    const s = snapshotProgram(p), q = loadSnapshot({ meta: s.meta, image: s.image, src: s.src });
    const qcall = (name) => { try { return q.F[name](); } catch (e) { return `threw ${e.message}`; } };
    B('CallCode from a snapshot', qcall('b_callcode'), 7034);
    B('call eax returning a float, from a snapshot', qcall('b_callfloat'), 1050);
  }
  B('imul + idiv through EDX:EAX: sMulDiv', call('sMulDiv', 1 << 20, 3000, 7), Math.trunc((2 ** 20 * 3000) / 7));
  B('MMX registers survive from one function to the next', call('b_mmget'), 1);

  const x = compileProgram([{ file: 'probes.cpp', source: CXX_PROBES }], { resolve: builtinHeaderResolver({}), collect: true, cxx: { compiler: 'msvc' } });
  for (const f of x.failures ?? []) report(false, `B. C++: ${f.fn} compiles`, f.message);
  const xcall = (name, ...a) => { try { return x.F[name](...a); } catch (e) { return `threw ${e.message}`; } };
  const xf = (name) => Object.keys(x.F).find((k) => k === name || k.startsWith(`_Z${name.length}${name}`));
  B('C++: Fade64 as genbitmap.cpp writes it, references and static locals', xcall(xf('x_fade')), 1);
  const ctx2 = x.M.rt.malloc(16);
  x.mod.dv.setInt32(ctx2 + 8, 30, true);
  B('C++: [esi]Class.field through a base, an enumerator, N::g', xcall(xf('x_names'), ctx2), 41);
  B('C++: a local in a member function', xcall(xf('x_method')), 42);
  B("C++: `this` and a member as its offset (_viruz2.cpp)", xcall(xf('x_member')), Math.trunc(44100 * 1000 / 7));

  for (const [what, src, re, opts = {}] of REFUSE) {
    const q = compileProgram([{ file: 'r.c', source: src }], { resolve: builtinHeaderResolver({}), collect: true, ...opts });
    const msg = (q.failures ?? []).map((f) => f.message).join(' | ');
    report(re.test(msg) && /inline assembly/.test(msg), `B. refused by name: ${what}`, msg ? msg.slice(0, 70) : 'NOT refused');
  }
}

if (red && process.argv[3].includes('scalars.js')) {
  console.log(`wrong: ${beside(['unroll', 'inline', 'scalars']).wrong.join(' ')}`);
  process.exit(0);
}
if (red && process.argv[3].includes('registers.js')) {
  const g = load().g, some = plain(g, 300), n = check(some, buildAll(some, REG_VARIABLES)), { wrong } = apart(REG_VARIABLES, 50);
  console.log(`wrong: ${[...(n.pass < n.n ? [`${n.n - n.pass}_cases`] : []), ...wrong].join(' ')}`);
  process.exit(0);
}
if (red) {
  const { sse } = load(), n = check(sse, buildAll(sse, IN_VARIABLES), qemuNaNs), wrong = n.pass < n.n ? [`${n.n - n.pass}_cases`] : [];
  if (!across(IN_VARIABLES).right) wrong.push('the_call');
  console.log(`wrong: ${wrong.join(' ')}`);
  process.exit(0);
}
if (CAPTURE) capture();
else {
  const controls = redAll(SELF, Object.entries(PASS_RED).map(([title, change]) => ({ title, file: '/src/ir/sse.js', change }))
    .concat(Object.entries(REG_RED).map(([title, change]) => ({ title, file: '/src/ir/registers.js', change })))
    .concat([{ title: 'an object the assembler names kept in variables', file: '/src/ir/scalars.js', change: ['else spoil(inside(d));', 'else ;'] }]));
  replay();
  for (const { title, seen, why } of await controls) report(!!seen?.[0], `   the pass with ${title}`, why.slice(0, 120));
  probes();
  console.log(bad ? `\n${bad} check(s) failed` : '\nall checks pass');
  process.exit(bad ? 1 : 0);
}
