// msvc.js — Visual C++'s inline assembly, 32-bit flat, translated to JavaScript.
//
//     void Fade64(sU64 &r, sU64 &c0, sU64 &c1, sInt fade) {      // .kkrieger, genbitmap.cpp
//       __asm {
//         mov       eax, [c0]
//         movq      mm2, [eax]
//         movd      mm0, [fade]
//         ...
//         emms
//       }
//     }
//
// Like Borland's (src/asm/borland.js), MSVC's asm is statements inside a C function, naming its
// variables and its labels, and it is lowered the same way, before the function is emitted:
// instructions become `asmins` statements, a label inside the block a C label, a conditional jump
// `if (cc) goto label`, so the escape analysis, flatten.js and the goto state machine see ordinary
// statements. What differs is the machine:
//
//   * FLAT 32-BIT. A pointer is its linear address, a C variable named in an operand is MEMORY at its
//     address (`[c0]` and `c0` alike, as MASM reads them), and the emitter pins every local the asm
//     names to a stack slot. `[esi]BilinearContext.Src` adds the field's offset: the parser folds a
//     `Type.field` to a number (src/parse/parser.js), so this file sees `[esi] 0`.
//   * THE MMX REGISTERS BELONG TO THE MACHINE (M.x86, src/asm/msvc-rt.js), the general registers to
//     the invocation: Visual C++ makes no promise about EAX..EDI between two __asm blocks, so no
//     correct program reads one it did not write -- and every register starts at zero, which is the
//     one value a reading it on purpose could not be relying on anyway.
//   * A COMPUTED JUMP. Bitmap_Inner picks one of twenty loops with `lea eax,loop0 ... jmp eax`. A
//     label's "address" is its state number in the goto state machine, so `lea reg,label` loads that
//     number and `jmp reg` is a computed goto -- the device GNU C's `goto *p` already uses.
//   * A function that falls off its end right after an __asm block returns what EAX holds (EDX:EAX
//     for eight bytes), which Visual C++ documents (warning C4035) and programs rely on.
//
// FLAGS: CF, ZF, SF and OF, computed eagerly at the operation's width, which every condition this
// file accepts reads. PF and AF are not computed, and jp/jnp are refused by name.
//
// Everything outside the subset is REFUSED BY NAME at compile time: ESP and EBP as operands (the
// frame is PRISM's, not Visual C++'s), int, the scanning string instructions, SSE's approximations and SSE2.
// The SSE registers are the machine's as the MMX ones are (src/asm/sse-rt.js); a MOVAPS off its 16-byte
// alignment, a fault on the chip, goes through.
// The instruction semantics are checked against Unicorn in 32-bit protected mode
// (tools/gate-msvcasm.mjs); the C-facing half -- names, fields, labels, the return in EAX -- by
// executing it.
import { ID, NUM, PUNCT } from '../cpp/token.js';
import { MMX_BINARY, MMX_SHIFT, MM_SCRATCH } from './msvc-rt.js';
import { MMX_EMIT, MMX_SHIFT_EMIT, pshufw } from './mmx-emit.js';
import { SSE_PACKED, SSE_SCALAR, SSE_CMP } from './sse-rt.js';

export class MsvcAsmError extends Error {}
const fail = (m) => { throw new MsvcAsmError(m); };

const R32 = ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi'];
const SUB = {
  ax: ['eax', 2, 0], cx: ['ecx', 2, 0], dx: ['edx', 2, 0], bx: ['ebx', 2, 0], si: ['esi', 2, 0], di: ['edi', 2, 0], bp: ['ebp', 2, 0], sp: ['esp', 2, 0],
  al: ['eax', 1, 0], cl: ['ecx', 1, 0], dl: ['edx', 1, 0], bl: ['ebx', 1, 0],
  ah: ['eax', 1, 8], ch: ['ecx', 1, 8], dh: ['edx', 1, 8], bh: ['ebx', 1, 8],
};
const PTR_SIZE = { byte: 1, word: 2, dword: 4, qword: 8, mmword: 8, xmmword: 16, tbyte: 10, real4: 4, real8: 8, real10: 10 };
const MASK = { 1: 0xff, 2: 0xffff, 4: 0xffffffff };

/** The register file one invocation declares. */
// ESP points into the free stack below this function's frame: the asm pushes there, and the C it is part
// of calls nothing while it runs. EBP stays refused -- it would be Visual C++'s frame, not PRISM's.
export const MSVC_REGISTER_DECLS = 'var $e={eax:0,ecx:0,edx:0,ebx:0,esi:0,edi:0,esp:((_fp&-16)-16)|0,ebp:0,cf:0,zf:0,sf:0,of:0,pf:0},$x=M.x86,$q=$x.i32,$f=$x.f,$a=0,$t=0,$u=0,$v=0,$w=0,$l=0,$h=0;';

const CC = {
  jz: '$e.zf', je: '$e.zf', jnz: '!$e.zf', jne: '!$e.zf',
  jc: '$e.cf', jb: '$e.cf', jnae: '$e.cf', jnc: '!$e.cf', jnb: '!$e.cf', jae: '!$e.cf',
  js: '$e.sf', jns: '!$e.sf', jo: '$e.of', jno: '!$e.of',
  jbe: '($e.cf||$e.zf)', jna: '($e.cf||$e.zf)', ja: '(!$e.cf&&!$e.zf)', jnbe: '(!$e.cf&&!$e.zf)',
  jl: '($e.sf!==$e.of)', jnge: '($e.sf!==$e.of)', jge: '($e.sf===$e.of)', jnl: '($e.sf===$e.of)',
  jle: '($e.zf||$e.sf!==$e.of)', jng: '($e.zf||$e.sf!==$e.of)', jg: '(!$e.zf&&$e.sf===$e.of)', jnle: '(!$e.zf&&$e.sf===$e.of)',
  jp: '$e.pf', jpe: '$e.pf', jnp: '!$e.pf', jpo: '!$e.pf',
  jecxz: '($e.ecx===0)',
};
const ALU = new Set(['add', 'sub', 'and', 'or', 'xor', 'cmp', 'test', 'adc', 'sbb']);
/** SSE's moves and conversions, and the hints, which do nothing. */
const SSE_OTHER = new Set(['movaps', 'movups', 'movntps', 'movss', 'movlps', 'movhps', 'movlhps', 'movhlps', 'shufps', 'cmpps', 'cmpss',
  'movmskps', 'cvtsi2ss', 'cvttss2si', 'cvtss2si', 'comiss', 'ucomiss']);
const HINTS = new Set(['prefetchnta', 'prefetcht0', 'prefetcht1', 'prefetcht2', 'sfence']);
const isSSE = (op) => SSE_PACKED.has(op) || SSE_SCALAR.has(op) || SSE_OTHER.has(op);
const KNOWN = new Set([...ALU, ...SSE_PACKED, ...SSE_SCALAR, ...SSE_OTHER, ...HINTS, 'cpuid', 'align', ...MMX_BINARY, ...MMX_SHIFT, 'mov', 'movzx', 'movsx', 'lea', 'inc', 'dec', 'neg', 'not',
  'shl', 'sal', 'shr', 'sar', 'imul', 'push', 'pop', 'xchg', 'cdq', 'nop', 'jmp', 'clc', 'stc', 'cmc',
  'movq', 'movd', 'movntq', 'emms', 'pshufw', 'pinsrw', 'pextrw', 'pmovmskb', ...Object.keys(CC),
  'mul', 'div', 'idiv', 'shld', 'shrd', 'cwde', 'cbw', 'cwd', 'sahf', 'lahf', 'rdtsc',
  'movsb', 'movsw', 'movsd', 'stosb', 'stosw', 'stosd', 'rol', 'ror', 'bswap',
  // The machine's own, for Watcom's #pragma aux routines on DOS (src/parse/parser.js #auxFunction).
  'in', 'out', 'int', 'cli', 'sti', 'cld', 'pushad', 'popad', 'pushfd', 'popfd', 'lar', 'bt']);
const MACHINE = new Set(['in', 'out', 'int', 'cli', 'sti', 'lar']);
/*
 * The segment registers a FLAT program sees: all four hold the one selector, 0x1F, which is what segread says
 * (src/env/watcom.js). A Watcom routine reads them, saves them and puts them back; one that loads anything else
 * is addressing memory this machine does not have, and throws.
 */
const SEGS = new Set(['cs', 'ds', 'es', 'ss']);
const FLAT_SELECTOR = 0x1f;
/** The x87 instructions this file translates. */
const X87 = new Set(['fld', 'fild', 'fst', 'fstp', 'fist', 'fistp', 'fadd', 'faddp', 'fiadd', 'fsub', 'fsubp',
  'fisub', 'fsubr', 'fsubrp', 'fisubr', 'fmul', 'fmulp', 'fimul', 'fdiv', 'fdivp', 'fidiv', 'fdivr', 'fdivrp',
  'fidivr', 'fchs', 'fabs', 'fsqrt', 'frndint', 'fscale', 'fprem', 'fxch', 'fsin', 'fcos', 'fsincos', 'fptan',
  'fpatan', 'f2xm1', 'fyl2x', 'fyl2xp1', 'fld1', 'fldz', 'fldpi', 'fldl2e', 'fldl2t', 'fldlg2', 'fldln2',
  'fcom', 'fcomp', 'fcompp', 'fucom', 'fucomp', 'fucompp', 'ftst', 'fcomi', 'fcomip', 'fucomi', 'fucomip',
  'fstsw', 'fnstsw', 'fstcw', 'fnstcw', 'fldcw', 'fclex', 'fnclex', 'finit', 'fninit', 'ffree', 'fwait',
  'wait', 'fnop', 'fincstp', 'fdecstp']);

/** MASM numbers: 0x3CE, 0ch, 43h, 255. */
function number(v) {
  const t = String(v).toLowerCase();
  let m = /^0x([0-9a-f]+)$/.exec(t) ?? /^([0-9][0-9a-f]*)h$/.exec(t);
  if (m) return parseInt(m[1], 16);
  if (/^[0-9]+$/.test(t)) return parseInt(t, 10);
  // MASM's radix suffixes: d decimal (Watcom pragmas write `mov ax, 11d`), b binary.
  m = /^([0-9]+)d$/.exec(t);
  if (m) return parseInt(m[1], 10);
  m = /^([01]+)b$/.exec(t);
  if (m) return parseInt(m[1], 2);
  return fail(`the number '${v}'`);
}

const isP = (t, v) => t && t.k === PUNCT && t.v === v;
const lc = (t) => (t && t.k === ID ? t.v.toLowerCase() : null);
const isMM = (r) => /^mm[0-7]$/.test(r);

/**
 * A constant the program rewrites as it runs (src/asm/tasm32.js, code that patches itself): held in a
 * static `_patchb_N`, a sign-extended byte, or `_patchd_N`, a dword. `[ebx + _valueof_patchd_3]` adds the
 * static's VALUE, where any other name is an address.
 */
const PATCHED = /^_valueof(_patch[bd]_\d+)$/;

/** An address or immediate: a constant, base/index registers (one of them scaled), one C symbol. */
function expression(toks) {
  let i = 0;
  const pure = (x) => !x.regs.length && !x.sym && !x.patch;
  const add = (a, b, sign) => {
    if (sign < 0 && !pure(b)) fail('subtracting a register or a symbol');
    if (a.sym && b.sym) fail('two symbols in one operand');
    if (a.patch && b.patch) fail('two patched constants in one operand');
    return { c: a.c + sign * b.c, regs: [...a.regs, ...b.regs], sym: a.sym ?? b.sym, patch: a.patch ?? b.patch };
  };
  const factor = () => {
    const t = toks[i++];
    if (!t) fail('an operand that ends too soon');
    if (isP(t, '(')) { const v = whole(); if (!isP(toks[i++], ')')) fail('an unclosed parenthesis'); return v; }
    if (isP(t, '-')) { const v = factor(); if (!pure(v)) fail('negating a register'); return { c: -v.c, regs: [], sym: null }; }
    if (isP(t, '+')) return factor();
    if (t.k === NUM) return { c: number(t.v), regs: [], sym: null };
    if (t.k === ID) {
      const r = t.v.toLowerCase();
      if (R32.includes(r)) return { c: 0, regs: [{ r, scale: 1 }], sym: null };
      if (SUB[r] || isMM(r)) fail(`'${t.v}' inside an address`);
      const held = PATCHED.exec(t.v);
      if (held) return { c: 0, regs: [], sym: null, patch: held[1] };
      return { c: 0, regs: [], sym: t.v };
    }
    return fail(`'${t.v}' in an operand`);
  };
  const term = () => {
    let v = factor();
    while (isP(toks[i], '*')) {
      i++;
      const w = factor();
      if (v.regs.length === 1 && pure(w) && !v.c && !v.sym) v = { c: 0, regs: [{ r: v.regs[0].r, scale: v.regs[0].scale * w.c }], sym: null };
      else if (w.regs.length === 1 && pure(v) && !w.c && !w.sym) v = { c: 0, regs: [{ r: w.regs[0].r, scale: w.regs[0].scale * v.c }], sym: null };
      else if (pure(v) && pure(w)) v = { c: v.c * w.c, regs: [], sym: null };
      else fail('scaling a symbol');
    }
    return v;
  };
  const sum = () => {
    let v = term();
    while (isP(toks[i], '+') || isP(toks[i], '-')) {
      const sign = toks[i++].v === '+' ? 1 : -1;
      v = add(v, term(), sign);
    }
    return v;
  };
  // C's shifts and `&`, and MASM's NOT, on constants: `[edi + ((0x41 & 0xf) * 2)]`, `[esi + ((0x40 >> 4) * 4)]`,
  // `and eax, not 7`. As in both languages they bind looser than a sum, NOT the loosest.
  const shift = () => {
    let v = sum();
    while (isP(toks[i], '<<') || isP(toks[i], '>>')) {
      const left = toks[i++].v === '<<', w = sum();
      if (!pure(v) || !pure(w)) fail('shifting a register or a symbol');
      v = { c: left ? v.c << w.c : v.c >>> w.c, regs: [], sym: null };
    }
    return v;
  };
  const whole = () => {
    if (lc(toks[i]) !== 'not') {
      let v = shift();
      while (isP(toks[i], '&')) {
        i++;
        const w = shift();
        if (!pure(v) || !pure(w)) fail('masking a register or a symbol');
        v = { c: v.c & w.c, regs: [], sym: null };
      }
      return v;
    }
    i++;
    const v = whole();
    if (!pure(v)) fail('NOT of a register or a symbol');
    return { c: ~v.c, regs: [], sym: null };
  };
  const v = whole();
  if (i !== toks.length) fail(`'${toks[i].v}' in an operand`);
  return v;
}

/** One operand: a general or MMX register, an immediate, or memory. */
function operand(toks) {
  let size = null, bracket = false, offset = false;
  const rest = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i], w = lc(t);
    if (w && PTR_SIZE[w] && lc(toks[i + 1]) === 'ptr') { size = PTR_SIZE[w]; i++; continue; }
    if (w === 'offset') { offset = true; continue; }
    // Brackets are addition: `x[esi]`, `[esi]4` and `[esi][ecx]` are x+esi, esi+4 and esi+ecx.
    const opPunct = (u) => u && u.k === PUNCT && '+-*('.includes(u.v);
    if (isP(t, '[')) { bracket = true; if (rest.length && !opPunct(rest.at(-1))) rest.push({ k: PUNCT, v: '+' }); continue; }
    if (isP(t, ']')) { const n = toks[i + 1]; if (n && !isP(n, '[') && !opPunct(n) && !isP(n, ')')) rest.push({ k: PUNCT, v: '+' }); continue; }
    rest.push(t);
  }
  if (!rest.length) fail('an empty operand');
  if (rest.length === 1 && !bracket && !size && !offset && rest[0].k === ID) {
    const r = rest[0].v.toLowerCase();
    if (R32.includes(r)) return { kind: 'reg', reg: r, size: 4 };
    if (SUB[r]) return { kind: 'reg', reg: r, size: SUB[r][1] };
    if (isMM(r)) return { kind: 'mm', n: Number(r[2]), size: 8 };
    if (/^xmm[0-7]$/.test(r)) return { kind: 'xmm', n: Number(r[3]), size: 16 };
    if (r === 'st') return { kind: 'st', i: 0 };
    if (SEGS.has(r)) return { kind: 'seg', reg: r, size: 2 };
  }
  // st(i)
  if (rest.length === 4 && lc(rest[0]) === 'st' && isP(rest[1], '(') && rest[2].k === NUM && isP(rest[3], ')') && !bracket && !size) {
    const i = number(rest[2].v);
    if (i > 7) fail(`st(${i})`);
    return { kind: 'st', i };
  }
  const e = expression(rest);
  if (offset) {
    if (!e.sym || e.regs.length) fail('OFFSET of something other than a symbol');
    return { kind: 'offset', sym: e.sym, c: e.c };
  }
  if (!bracket && !e.sym && !e.regs.length) return { kind: 'imm', value: e.c, size, patch: e.patch };
  if (e.regs.length > 2) fail('an address with more than two registers');
  if (e.regs.filter((x) => x.scale !== 1).length > 1) fail('an address with two scaled registers');
  for (const x of e.regs) {
    if (![1, 2, 4, 8].includes(x.scale)) fail(`the scale ${x.scale}`);
  }
  // A bare name with no register is either memory or a label: lowering decides, knowing the labels.
  return { kind: 'mem', size, regs: e.regs, sym: e.sym, patch: e.patch, c: e.c, bare: !bracket };
}

function splitOperands(toks) {
  const ops = [[]];
  let depth = 0;
  for (const t of toks) {
    if (isP(t, '[') || isP(t, '(')) depth++;
    if (isP(t, ']') || isP(t, ')')) depth--;
    if (isP(t, ',') && depth === 0) { ops.push([]); continue; }
    ops.at(-1).push(t);
  }
  return ops.filter((o) => o.length);
}

/** One line (a token list) into { label } or { op, ops, text }; a line may be `label: instruction`. */
export function parseLine(toks) {
  const text = toks.map((t) => t.v).join(' ');
  try {
    if (toks[0]?.k === ID && isP(toks[1], ':')) {
      const rest = toks.slice(2);
      return [{ label: toks[0].v, text }, ...(rest.length ? parseLine(rest) : [])];
    }
    const op = lc(toks[0]);
    if (!op) fail(`'${toks[0]?.v}' where an instruction was expected`);
    if (op === 'call') {
      const o = splitOperands(toks.slice(1)).map(operand);
      if (o.length !== 1 || !((o[0].kind === 'reg' && o[0].size === 4) || (o[0].kind === 'mem' && !o[0].bare))) fail('call to other than a pointer in a register or in memory');
      return [{ op, ops: o, text }];
    }
    // rep before movs and stos, which run upward: Visual C++ code runs with DF clear.
    if (op === 'rep') {
      const s = lc(toks[1]);
      if (!/^(movs|stos)[bwd]$/.test(s ?? '') || toks.length !== 2) fail(`rep ${s ?? ''}`);
      return [{ op: s, rep: true, ops: [], text }];
    }
    if (/^(rep[nez]+|lods[bwd]|scas[bwd]|cmps[bwd]|std)$/.test(op)) fail(`the string instruction '${op}'`);
    if (/^f/.test(op) && !X87.has(op)) fail(`the x87 instruction '${op}'`);
    if (!KNOWN.has(op) && !X87.has(op)) fail(`the instruction '${op}'`);
    if (op in CC || op === 'jmp') {
      const rest = toks.slice(1).filter((t) => !/^(short|near)$/i.test(t.v));
      if (rest.length === 1 && rest[0].k === ID) {
        const r = rest[0].v.toLowerCase();
        if (R32.includes(r)) return [{ op: 'jmpreg', reg: r, text }];
        return [{ op, label: rest[0].v, text }];
      }
      fail(`${op} to something other than a label or a register`);
    }
    return [{ op, ops: splitOperands(toks.slice(1)).map(operand), text }];
  } catch (e) {
    if (e instanceof MsvcAsmError && !e.message.includes(' -- in `')) e.message = `${e.message} -- in \`${text}\``;
    throw e;
  }
}

/**
 * Replace every MSVC asm block in a function body with ordinary statements. Returns the new body,
 * the names the asm reads as memory (the emitter gives each a slot), and whether control falls off
 * the function's end straight out of an asm block.
 */
export function lowerMsvcAsm(body, { INT }) {
  const labels = new Set();
  const collect = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(collect); return; }
    if (n.n === 'label') labels.add(n.name);
    if (n.n === 'asmmsvc') for (const line of n.lines) if (line[0]?.k === ID && isP(line[1], ':')) labels.add(line[0].v);
    for (const k of Object.keys(n)) if (k !== 'type' && k !== 'loc' && k !== 'sym') collect(n[k]);
  };
  collect(body);
  /*
   * EBP IS VISUAL C++'S FRAME POINTER, which PRISM has no equivalent of: a block that reads it without
   * having set it is reading the compiler's frame, and is refused. One that sets it first -- kdoc.cpp's
   * CallCode does `push ebp; mov ebp,esp` round a call -- is using a register like any other.
   */
  let readsEbp = null, writesEbp = false;
  const scan = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(scan); return; }
    if (n.n === 'asmmsvc') {
      for (const line of n.lines) {
        for (const ins of parseLine(line)) {
          if (!ins.ops) continue;
          const d = ins.ops[0];
          if (d?.kind === 'reg' && d.reg === 'ebp' && ['mov', 'pop', 'lea'].includes(ins.op)) writesEbp = true;
          const mentions = ins.ops.some((o, i) => (o.kind === 'reg' && o.reg === 'ebp' && !(i === 0 && ['mov', 'pop', 'lea'].includes(ins.op)))
            || (o.kind === 'mem' && o.regs.some((x) => x.r === 'ebp')));
          if (mentions && !writesEbp) readsEbp ??= ins.text;
        }
      }
    }
    for (const k of Object.keys(n)) if (k !== 'type' && k !== 'loc' && k !== 'sym') scan(n[k]);
  };
  scan(body);
  if (readsEbp && !(readsEbp.startsWith('push') && writesEbp)) fail(`ebp read before this function sets it (it would be Visual C++'s frame) -- in \`${readsEbp}\``);
  const names = new Set();
  const labelTaken = new Set();
  const lower = (node) => {
    const items = [];
    for (const line of node.lines) {
      for (const ins of parseLine(line)) {
        if (ins.label !== undefined && ins.op === undefined) { items.push({ n: 'label', name: ins.label, body: { n: 'empty' } }); continue; }
        if (ins.op === 'jmpreg') { items.push({ n: 'gotoexpr', expr: { n: 'asmval', js: `$e.${ins.reg}`, type: INT } }); continue; }
        if (ins.label !== undefined) {
          if (!labels.has(ins.label)) fail(`${ins.op} to '${ins.label}', which is not a label of this function -- in \`${ins.text}\``);
          const go = { n: 'goto', label: ins.label };
          items.push(ins.op === 'jmp' ? go : { n: 'if', cond: { n: 'asmcc', js: CC[ins.op], type: INT }, then: go, els: null });
          continue;
        }
        // `lea reg,label` -- a label's address, which is its state number.
        if (ins.op === 'lea' && ins.ops[1]?.kind === 'mem' && ins.ops[1].bare && labels.has(ins.ops[1].sym) && !ins.ops[1].regs.length && !ins.ops[1].c) {
          labelTaken.add(ins.ops[1].sym);
          items.push({ n: 'asmins', ins: { isa: 'msvc', op: 'lealabel', ops: ins.ops, label: ins.ops[1].sym, text: ins.text } });
          continue;
        }
        for (const o of ins.ops) { if (o.sym) names.add(o.sym); if (o.patch) names.add(o.patch); }
        items.push({ n: 'asmins', ins: { isa: 'msvc', ...ins, ...(node.machine ? { machine: true } : {}) } });
      }
    }
    const [ss, esp] = items.slice(-2).map((i) => i.ins);
    const loads = (ins, name) => ins?.op === 'mov' && ins.ops[0]?.reg === name;
    if (node.machine && loads(ss, 'ss') && loads(esp, 'esp')) ss.switchesStack = true;
    return { n: 'block', items, asm: true };
  };
  const walk = (n) => {
    if (!n || typeof n !== 'object') return n;
    if (Array.isArray(n)) return n.map(walk);
    if (n.n === 'asmmsvc') return lower(n);
    let out = n;
    for (const k of Object.keys(n)) {
      if (k === 'type' || k === 'loc' || k === 'sym') continue;
      const v = n[k];
      if (v && typeof v === 'object') {
        const w = walk(v);
        if (w !== v) { if (out === n) out = { ...n }; out[k] = w; }
      }
    }
    return out;
  };
  // `__asm { emms };` ends in an empty statement, which control passes straight through.
  const last = (items) => { const real = (items ?? []).filter((x) => x.n !== 'empty'); return real.at(-1); };
  const endsInAsm = (s) => !!s && (s.n === 'asmmsvc' || (s.n === 'label' && endsInAsm(s.body)) || (s.n === 'block' && endsInAsm(last(s.items))));
  return { body: walk(body), names, labelTaken, endsInAsm: endsInAsm(last(body?.items)) };
}

// --------------------------------------------------------------------------------------------------
// Emission. `env` is the emitter's side of the contract:
//   env.symbol(name)         -> { addr: js, type }    (memory, always)
//   env.load(addr, size)     -> js  (unsigned)
//   env.store(addr, size, v) -> js statement
//   env.labelIndex(name)     -> the label's state number
// --------------------------------------------------------------------------------------------------

/** The width a C object's type gives an operand that names it. */
function symbolSize(type) {
  let t = type;
  while (t?.k === 'array') t = t.of;
  // A struct names no width: `inc [s]` has to say which of its bytes it means.
  return t && t.k !== 'struct' && t.k !== 'union' && [1, 2, 4, 8].includes(t.size) ? t.size : null;
}

/** Read a general register at its width, unsigned. */
function rdReg(r) {
  if (R32.includes(r)) return `($e.${r}>>>0)`;
  const [full, size, shift] = SUB[r];
  return `(($e.${full}>>>${shift})&${MASK[size]})`;
}
function wrReg(r, v) {
  if (R32.includes(r)) return `$e.${r}=(${v})|0;`;
  const [full, size, shift] = SUB[r];
  const keep = ~(MASK[size] << shift) >>> 0;
  return `$e.${full}=(($e.${full}&${keep | 0})|(((${v})&${MASK[size]})<<${shift}))|0;`;
}

/** A shift's effect `js`, by the count `c` it calls `$v`: nothing for a count of 0, and one known here is written in. */
function byCount(c, js) {
  if (!/^\d+$/.test(c)) return `$v=${c};if($v){${js}}`;
  if (c === '0') return '';
  return js.replace(/if\(\$v===1\)([^;]*;)/, (_, set) => (c === '1' ? set : '')).replace(/\$v>=32\?0:/, '').replace(/Math\.min\(\$v-1,31\)/, c - 1).replace(/\$v/g, c);
}

/** Flags at width w from the inputs and the unmasked result; `k` names the operation family. */
function flagsJs(k, a, b, r, w) {
  const mask = MASK[w], sign = w === 4 ? 0x80000000 : w === 2 ? 0x8000 : 0x80;
  const zs = `$e.zf=((${r})&${mask})===0?1:0;$e.sf=((${r})&${sign})!==0?1:0;$e.pf=$x.par[(${r})&255];`;
  switch (k) {
    case 'add': return zs + `$e.cf=(${r})>${mask}?1:0;$e.of=((~((${a})^(${b}))&((${a})^(${r}))&${sign})!==0)?1:0;`;
    case 'sub': return zs + `$e.cf=(${a})<(${b})?1:0;$e.of=((((${a})^(${b}))&((${a})^(${r}))&${sign})!==0)?1:0;`;
    case 'logic': return zs + '$e.cf=0;$e.of=0;';
    default: throw new Error(k);
  }
}

/** SSE: `$x.s` holds the registers (src/asm/sse-rt.js). A memory operand's size is the instruction's. */
function emitSSE(op, ops, env, { addr, rd, wr, need }) {
  const at = (k) => (k ? `($t+${4 * k}|0)` : '$t');
  const x = (o) => { if (o?.kind !== 'xmm') fail(`${op} wants an SSE register, not a ${o?.kind} operand`); return o.n; };
  const mem = (o, size) => { if (o.size && o.size !== size) fail(`a ${o.size}-byte memory operand where ${size} bytes are wanted`); return `$t=${addr(o)};`; };
  /** A source of `n` lanes: a register number, after loading memory into the scratch one. */
  const src = (o, n) => {
    if (o.kind === 'xmm') return { pre: '', n: o.n };
    if (o.kind !== 'mem') return fail(`a ${o.kind} operand as an SSE source`);
    return { pre: `${mem(o, 4 * n)}$x.s.ld(${[0, 1, 2, 3].map((k) => (k < n ? env.load(at(k), 4) : '0')).join(',')});`, n: MM_SCRATCH };
  };
  const store = (o, r, from, n) => mem(o, 4 * n) + Array.from({ length: n }, (_, k) => `${env.store(at(k), 4, `$x.s.get(${r},${from + k})`)};`).join('');
  const imm = (o) => (o?.kind === 'imm' ? o.value & 0xff : fail(`${op} without an immediate`));
  const [d, s] = ops;
  if (op === 'shufps') { need(3); const b = src(s, 4); return `${b.pre}$x.s.shufps(${x(d)},${b.n},${imm(ops[2])});`; }
  if (op === 'cmpps' || op === 'cmpss') {
    need(3);
    const b = src(s, op === 'cmpps' ? 4 : 1), k = imm(ops[2]);
    return `${b.pre}$x.s.cmp${SSE_CMP[k] ?? fail(`${op}'s predicate ${k}`)}${op.slice(3)}(${x(d)},${b.n});`;
  }
  need(2);
  if (SSE_PACKED.has(op) || SSE_SCALAR.has(op)) { const b = src(s, SSE_PACKED.has(op) ? 4 : 1); return `${b.pre}$x.s.${op}(${x(d)},${b.n});`; }
  switch (op) {
    case 'movntps': if (d.kind !== 'mem') fail('movntps to a register');
    // falls through
    case 'movaps': case 'movups': {
      if (d.kind === 'mem') return store(d, x(s), 0, 4);
      const b = src(s, 4);
      return `${b.pre}$x.s.movaps(${x(d)},${b.n});`;
    }
    case 'movss': {
      if (d.kind === 'mem') return store(d, x(s), 0, 1);
      const b = src(s, 1);                               // from memory the other three lanes become 0
      return `${b.pre}$x.s.${s.kind === 'mem' ? 'movaps' : 'movss'}(${x(d)},${b.n});`;
    }
    case 'movlps': case 'movhps': {
      const lane = op === 'movhps' ? 2 : 0;
      if (d.kind === 'mem') return store(d, x(s), lane, 2);
      if (s.kind !== 'mem') fail(`${op} between registers`);
      return `${mem(s, 8)}$x.s.set(${x(d)},${lane},${env.load(at(0), 4)});$x.s.set(${x(d)},${lane + 1},${env.load(at(1), 4)});`;
    }
    case 'movlhps': return `$x.s.set(${x(d)},2,$x.s.get(${x(s)},0));$x.s.set(${x(d)},3,$x.s.get(${x(s)},1));`;
    case 'movhlps': return `$x.s.set(${x(d)},0,$x.s.get(${x(s)},2));$x.s.set(${x(d)},1,$x.s.get(${x(s)},3));`;
    case 'movmskps': return wr(d, `$x.s.movmskps(${x(s)})`, 4);
    case 'cvtsi2ss': return `$x.s.cvtsi2ss(${x(d)},${rd(s, 4)});`;
    case 'cvttss2si': case 'cvtss2si': { const b = src(s, 1); return `${b.pre}${wr(d, `$x.s.toInt(${b.n},${op === 'cvttss2si'})`, 4)}`; }
    default: {                                            // comiss, ucomiss: ZF, PF, CF; the others cleared
      const b = src(s, 1);
      return `${b.pre}$u=$x.s.com(${x(d)},${b.n});$e.cf=$u&1;$e.zf=$u>>1;$e.pf=$u===3?1:0;$e.sf=0;$e.of=0;`;
    }
  }
}

/** The same instruction as data, for the pass that keeps lanes in variables (src/ir/sse.js); emitSSE has checked it. */
function describeSSE(op, [d, s, i], { addr, rd, wr }) {
  const all = (r, ...l) => l.map((k) => [r, k]), im = () => i.value & 0xff;
  const from = (n) => (s.kind === 'mem' ? { m: addr(s), n } : { s: s.n, n });
  const lanes = (list, n) => ({ k: 'lanes', d: d.n, from: list, ...(s.kind === 'mem' ? { m: addr(s), n } : {}) });
  // A lane that comes from memory is its place there, from 1; 0 is zero, and null the lane as it was.
  const src = (k) => (s.kind === 'mem' ? k + 1 : [s.n, k]);
  const store = (...l) => ({ k: 'store', m: addr(d), from: all(s.n, ...l) });
  const gp = (x) => ({ ...x, wr: wr(d, '$w', 4), rd: rd(d, 4) });
  switch (op) {
    case 'movaps': case 'movups': case 'movntps': return d.kind === 'mem' ? store(0, 1, 2, 3) : lanes([0, 1, 2, 3].map(src), 4);
    case 'movss': return d.kind === 'mem' ? store(0) : lanes(s.kind === 'mem' ? [1, 0, 0, 0] : [src(0), null, null, null], 1);
    case 'movlps': return d.kind === 'mem' ? store(0, 1) : lanes([1, 2, null, null], 2);
    case 'movhps': return d.kind === 'mem' ? store(2, 3) : lanes([null, null, 1, 2], 2);
    case 'movlhps': return lanes([null, null, src(0), src(1)]);
    case 'movhlps': return lanes([src(2), src(3), null, null]);
    case 'shufps': return lanes([[d.n, im() & 3], [d.n, (im() >> 2) & 3], src((im() >> 4) & 3), src((im() >> 6) & 3)], 4);
    case 'unpcklps': return lanes([[d.n, 0], src(0), [d.n, 1], src(1)], 4);
    case 'unpckhps': return lanes([[d.n, 2], src(2), [d.n, 3], src(3)], 4);
    case 'movmskps': return gp({ k: 'mask', s: s.n });
    case 'cvtsi2ss': return { k: 'int', d: d.n, v: rd(s, 4) };
    case 'cvttss2si': case 'cvtss2si': return gp({ k: 'toint', trunc: op === 'cvttss2si', ...from(1) });
    case 'comiss': case 'ucomiss': return { k: 'com', d: d.n, ...from(1) };
    default: {
      const n = op.endsWith('ps') ? 4 : 1, name = op.slice(0, -2);
      return { k: 'op', f: name === 'cmp' ? SSE_CMP[im()] : name.replace(/^cmp/, ''), d: d.n, ...from(n) };
    }
  }
}

/** An SSE instruction as src/ir/sse.js takes it; null for any other. Called once emitInstruction has taken it. */
export const sseParts = (ins, env) => (isSSE(ins.op) ? emit(ins, ins.op, ins.ops, { ...env, parts: true }) : null);

export function emitInstruction(ins, env) {
  const { op, ops = [] } = ins;
  const line = `/* ${ins.text.replace(/\*\//g, '* /')} */`;
  try {
    return line + emit(ins, op, ops, env);
  } catch (e) {
    if (e instanceof MsvcAsmError && !e.message.includes(' -- in `')) e.message = `${e.message} -- in \`${ins.text}\``;
    throw e;
  }
}

function emit(ins, op, ops, env) {
  /** What a patched constant holds now. */
  const patched = (n) => { const at = env.symbol(n).addr; return n.startsWith('_patchb') ? `((${env.load(at, 1)}<<24)>>24)` : `(${env.load(at, 4)}|0)`; };
  /** The linear address of a memory operand, as a JS expression. */
  const addr = (o) => {
    const parts = [];
    if (o.sym) {
      const s = env.symbol(o.sym);
      if (s.isFunc) fail(`the function '${o.sym}' as memory`);
      parts.push(s.addr);
    }
    for (const x of o.regs) parts.push(x.scale === 1 ? `$e.${x.r}` : `Math.imul($e.${x.r},${x.scale})`);
    if (o.patch) parts.push(patched(o.patch));
    if (o.c) parts.push(String(o.c | 0));
    return parts.length ? `((${parts.join('+')})|0)` : '0';
  };
  /** The width of a memory operand: as written, else the named object's, else the other operand's. */
  const memSize = (o, other) => {
    if (o.size) return o.size;
    if (other) return other;
    if (o.sym) { const z = symbolSize(env.symbol(o.sym).type); if (z) return z; }
    return fail('an operand whose size nothing states (write BYTE/WORD/DWORD PTR)');
  };
  const regSize = (o) => (o?.kind === 'reg' ? o.size : null);
  const width = (a, b) => {
    const w = regSize(a) ?? regSize(b) ?? (a?.kind === 'mem' ? memSize(a, null) : null) ?? (b?.kind === 'mem' ? memSize(b, null) : 4);
    return MASK[w] ? w : fail(`a ${w}-byte operand for ${op}`);
  };
  const rd = (o, w) => {
    if (o.kind === 'reg') return rdReg(o.reg);
    if (o.kind === 'imm') return o.patch ? `((${patched(o.patch)}&${MASK[w] | 0})>>>0)` : String((o.value & MASK[w]) >>> 0);
    if (o.kind === 'seg') return ins.machine ? String(FLAT_SELECTOR) : fail(`the segment register ${o.reg}`);
    if (o.kind === 'offset') return `((${env.symbol(o.sym).addr}+${o.c | 0})>>>0)`;
    if (o.kind === 'mem') {
      const z = memSize(o, w);
      if (z !== w) fail(`a ${z}-byte memory operand where ${w} bytes are wanted`);
      // Unsigned at every width: the flags compare the operands as unsigned numbers.
      return `(${env.load(addr(o), w)}>>>0)`;
    }
    return fail(`a ${o.kind} operand here`);
  };
  const wr = (o, v, w) => {
    if (o.kind === 'reg') return wrReg(o.reg, v);
    if (o.kind === 'mem') {
      const z = memSize(o, w);
      if (z !== w) fail(`a ${z}-byte memory operand where ${w} bytes are wanted`);
      return `$a=${addr(o)};` + env.store('$a', w, v) + ';';
    }
    if (o.kind === 'seg' && ins.machine) return `if(((${v})&65535)!==${FLAT_SELECTOR})throw new Error("${o.reg} loaded with a selector that is not the flat one");`;
    return fail(`writing a ${o.kind} operand`);
  };
  /** An MMX source: a register number, after loading memory into the scratch one. */
  const mmSrc = (o) => {
    if (o.kind === 'mm') return { pre: '', n: o.n };
    if (o.kind === 'mem') {
      const z = memSize(o, 8);
      if (z !== 8) fail(`a ${z}-byte memory operand for an MMX source`);
      return { pre: `$t=${addr(o)};$x.ld(${env.load('$t', 4)},${env.load('($t+4|0)', 4)});`, n: MM_SCRATCH };
    }
    return fail(`a ${o.kind} operand as an MMX source`);
  };
  /** The same as two 32-bit halves, for what is emitted in place (mmx-emit.js). */
  const mmHalves = (o) => {
    if (o.kind === 'mm') return { pre: '', c: `$q[${2 * o.n}]`, d: `$q[${2 * o.n + 1}]` };
    if (o.kind !== 'mem') return fail(`a ${o.kind} operand as an MMX source`);
    const z = memSize(o, 8);
    if (z !== 8) fail(`a ${z}-byte memory operand for an MMX source`);
    return { pre: `$t=${addr(o)};$u=${env.load('$t', 4)};$v=${env.load('($t+4|0)', 4)};`, c: '$u', d: '$v' };
  };
  const mmSet = (n, [l, h]) => `$l=${l};$h=${h};$q[${2 * n}]=$l;$q[${2 * n + 1}]=$h;`;
  const need = (n) => { if (ops.length !== n) fail(`${op} with ${ops.length} operands`); };
  // Win32 code owns no port, no interrupt and no interrupt flag: only a Watcom #pragma aux routine
  // (src/parse/parser.js #auxFunction, which marks its block `machine`) reaches the machine.
  if (MACHINE.has(op) && !ins.machine) fail(`the instruction '${op}' outside a Watcom #pragma aux routine`);
  const mm = (o) => { if (o.kind !== 'mm') fail(`${op} wants an MMX register, not a ${o.kind} operand`); return o.n; };

  if (HINTS.has(op) || op === 'align') return '';
  if (isSSE(op)) return env.parts ? describeSSE(op, ops, { addr, rd, wr }) : emitSSE(op, ops, env, { addr, rd, wr, need });
  if (X87.has(op)) return emitX87(op, ops, env, { addr, memSize, rd, wr, need });
  if (op === 'lealabel') return `${wrReg(ops[0].reg, String(env.labelIndex(ins.label)))}`;

  if (MMX_BINARY.has(op)) {
    need(2);
    const n = mm(ops[0]);
    if (MMX_EMIT[op]) { const { pre, c, d } = mmHalves(ops[1]); return pre + mmSet(n, MMX_EMIT[op](`$q[${2 * n}]`, `$q[${2 * n + 1}]`, c, d)); }
    const s = mmSrc(ops[1]);
    return `${s.pre}$x.${op}(${n},${s.n});`;
  }
  if (MMX_SHIFT.has(op)) {
    need(2);
    if (ops[1].kind === 'imm') { const n = mm(ops[0]); return mmSet(n, MMX_SHIFT_EMIT[op](`$q[${2 * n}]`, `$q[${2 * n + 1}]`, ops[1].value & 0xff)); }
    const s = mmSrc(ops[1]);
    return `${s.pre}$x.${op}(${mm(ops[0])},${s.n});`;
  }

  switch (op) {
    case 'nop': return '';
    case 'cpuid': return '$t=$x.cpuid($e.eax);$e.eax=$t[0]|0;$e.ebx=$t[1]|0;$e.ecx=$t[2]|0;$e.edx=$t[3]|0;';
    case 'emms': return '$f.emms();';
    case 'clc': return '$e.cf=0;';
    case 'stc': return '$e.cf=1;';
    case 'cmc': return '$e.cf^=1;';
    case 'cdq': return '$e.edx=$e.eax>>31;';

    case 'movq': case 'movntq': {
      need(2);
      const [d, s] = ops;
      if (d.kind === 'mm') { const src = mmHalves(s); return src.pre + mmSet(d.n, MMX_EMIT.movq(null, null, src.c, src.d)); }
      if (d.kind === 'mem') {
        if (memSize(d, 8) !== 8) fail('a movq store of other than eight bytes');
        const n = mm(s);
        return `$t=${addr(d)};${env.store('$t', 4, `$q[${2 * n}]`)};${env.store('($t+4|0)', 4, `$q[${2 * n + 1}]`)};`;
      }
      return fail(`${op} to a ${d.kind} operand`);
    }
    case 'movd': {
      need(2);
      const [d, s] = ops;
      if (d.kind === 'mm') {
        if (s.kind === 'reg' && s.size !== 4) fail('movd from a narrow register');
        return `$q[${2 * d.n}]=${rd(s, 4)};$q[${2 * d.n + 1}]=0;`;
      }
      return wr(d, `$q[${2 * mm(s)}]`, 4);
    }
    case 'pshufw': {
      need(3);
      if (ops[2].kind !== 'imm') fail('pshufw without an immediate order');
      const s = mmHalves(ops[1]);
      return s.pre + mmSet(mm(ops[0]), pshufw(s.c, s.d, ops[2].value & 0xff));
    }
    case 'pinsrw': {
      need(3);
      if (ops[2].kind !== 'imm') fail('pinsrw without an immediate lane');
      const src = ops[1].kind === 'reg' ? rdReg(ops[1].reg) : rd(ops[1], 2);
      return `$x.pinsrw(${mm(ops[0])},${src},${ops[2].value & 3});`;
    }
    case 'pextrw': {
      need(3);
      if (ops[0].kind !== 'reg' || ops[0].size !== 4 || ops[2].kind !== 'imm') fail('pextrw other than into a 32-bit register');
      return wrReg(ops[0].reg, `$x.pextrw(${mm(ops[1])},${ops[2].value & 3})`);
    }
    case 'pmovmskb': {
      need(2);
      if (ops[0].kind !== 'reg' || ops[0].size !== 4) fail('pmovmskb other than into a 32-bit register');
      return wrReg(ops[0].reg, `$x.pmovmskb(${mm(ops[1])})`);
    }

    case 'mov': {
      need(2);
      const w = width(ops[0], ops[1]);
      // A stack switch, a routine ending with `mov ss, _` and `mov esp, _`, changes nothing C can see: compiled code keeps
      // its frames on M.sp and its return addresses on JavaScript's stack.
      if (ops[0].kind === 'seg' && ops[0].reg === 'ss' && ins.switchesStack) return ';';
      return wr(ops[0], rd(ops[1], w), w);
    }
    case 'movzx': case 'movsx': {
      need(2);
      const dw = regSize(ops[0]) ?? fail(`${op} into memory`);
      const sw = ops[1].kind === 'reg' ? ops[1].size : memSize(ops[1], null);
      if (sw >= dw) fail(`${op} from ${sw} bytes into ${dw}`);
      const v = rd(ops[1], sw);
      const sh = 32 - sw * 8;
      return wrReg(ops[0].reg, op === 'movzx' ? v : `((${v})<<${sh}>>${sh})`);
    }
    case 'lea': {
      need(2);
      if (ops[0].kind !== 'reg' || ops[0].size !== 4 || ops[1].kind !== 'mem') fail('lea other than a 32-bit register from an address');
      return wrReg(ops[0].reg, addr(ops[1]));
    }
    case 'xchg': {
      need(2);
      const w = width(ops[0], ops[1]);
      return `$u=${rd(ops[0], w)};$v=${rd(ops[1], w)};${wr(ops[0], '$v', w)}${wr(ops[1], '$u', w)}`;
    }
    case 'push': {
      need(1);
      return `$u=${rd(ops[0], 4)};$e.esp=($e.esp-4)|0;${env.store('$e.esp', 4, '$u')};`;
    }
    case 'pop': {
      need(1);
      return `$u=${env.load('$e.esp', 4)};$e.esp=($e.esp+4)|0;${wr(ops[0], '$u', 4)}`;
    }

    // EAX first, EDI last; the ESP pushed is the one before the first push, and popad skips it.
    case 'pushad':
      return '$t=$e.esp;' + ['eax', 'ecx', 'edx', 'ebx', null, 'ebp', 'esi', 'edi'].map((r, k) => env.store(`($t-${4 * (k + 1)}|0)`, 4, r ? `$e.${r}` : '$t') + ';').join('') + '$e.esp=($t-32)|0;';
    case 'popad':
      return '$t=$e.esp;' + ['edi', 'esi', 'ebp', null, 'ebx', 'edx', 'ecx', 'eax'].map((r, k) => (r ? `$e.${r}=${env.load(`($t+${4 * k}|0)`, 4)}|0;` : '')).join('') + '$e.esp=($t+32)|0;';
    // The arithmetic flags in their places, bit 1, and IF where the machine has one (M.cpu, src/env/pcirq.js), else set.
    // popfd puts IF back through the same _enable/_disable sti and cli reach.
    case 'pushfd':
      return `$u=$e.cf|2|($e.pf<<2)|($e.zf<<6)|($e.sf<<7)|($e.of<<11)|((M.cpu?M.cpu.if:1)<<9);$e.esp=($e.esp-4)|0;${env.store('$e.esp', 4, '$u')};`;
    case 'popfd':
      return `$u=${env.load('$e.esp', 4)};$e.esp=($e.esp+4)|0;$e.cf=$u&1;$e.pf=($u>>2)&1;$e.zf=($u>>6)&1;$e.sf=($u>>7)&1;$e.of=($u>>11)&1;`
        + (ins.machine ? 'if($u&512)M.rt._enable?.();else M.rt._disable?.();' : '');

    // Through a function pointer: M.asmCall reads the arguments off the asm's stack (src/runtime/runtime.js).
    case 'call': return `M.asmCall(${rd(ops[0], 4)}|0,$e.esp,$e);`;
    case 'cwde': return '$e.eax=($e.eax<<16)>>16;';
    case 'cbw': return wrReg('ax', '(($e.eax<<24)>>24)&65535');
    case 'cwd': return wrReg('dx', '(($e.eax<<16)>>31)&65535');
    // AH into SF ZF AF PF CF, which is how an x87 compare reaches a jump (fstsw ax; sahf).
    case 'sahf': return '$u=($e.eax>>>8)&255;$e.cf=$u&1;$e.pf=($u>>2)&1;$e.zf=($u>>6)&1;$e.sf=($u>>7)&1;';
    case 'lahf': return wrReg('ah', '$e.cf|2|($e.pf<<2)|($e.zf<<6)|($e.sf<<7)');
    case 'rdtsc': return '$t=$x.rdtsc();$e.eax=($t%4294967296)|0;$e.edx=Math.floor($t/4294967296)|0;';
    case 'mul': case 'div': case 'idiv': {
      need(1);
      const w = width(ops[0], null);
      if (w !== 4) fail(`${op} of ${w} bytes`);
      const v = rd(ops[0], 4);
      if (op === 'mul') {
        return `$u=${v}|0;$v=$e.eax;$e.eax=Math.imul($u,$v);$e.edx=$x.mulu($u,$v);$e.cf=$e.of=$e.edx!==0?1:0;`;
      }
      // A dividend below 2^52 has its quotient in double: rounded, it cannot reach the next integer.
      const S = op === 'idiv';
      return `$v=${v}${S ? '|0' : ''};$t=$e.edx${S ? '' : '>>>0'};$u=$t*4294967296+($e.eax>>>0);$w=Math.trunc($u/$v);`
        + `if(${S ? '$t>=-1048576&&$t<1048576&&$w>=-2147483648&&$w<=2147483647' : '$t<1048576&&$w<=4294967295'}){$e.eax=$w|0;$e.edx=($u-$w*$v)|0;}`
        + `else{$w=$x.${S ? 'div' : 'divu'}($t,$e.eax,$v);$e.eax=$w[0];$e.edx=$w[1];}`;
    }
    case 'shld': case 'shrd': {
      need(3);
      if (ops[0].kind === 'mem' ? memSize(ops[0], 4) !== 4 : ops[0].size !== 4) fail(`${op} of other than 32 bits`);
      if (ops[1].kind !== 'reg' || ops[1].size !== 4) fail(`${op} from other than a 32-bit register`);
      const c = ops[2].kind === 'imm' ? String(ops[2].value & 31)
        : ops[2].kind === 'reg' && ops[2].reg === 'cl' ? '($e.ecx&31)' : fail(`${op} by something other than an immediate or cl`);
      const r = op === 'shld' ? '(($u<<$v)|($w>>>(32-$v)))>>>0' : '(($u>>>$v)|($w<<(32-$v)))>>>0';
      const cf = op === 'shld' ? '($u>>>(32-$v))&1' : '($u>>>($v-1))&1';
      // OF is defined for a count of one: whether the sign changed. Otherwise kept, as the shifts keep it.
      return `$u=${rd(ops[0], 4)};$w=${rdReg(ops[1].reg)};` + byCount(c, `$t=${r};$e.cf=${cf};$e.zf=$t===0?1:0;$e.sf=$t>>>31;$e.pf=$x.par[$t&255];`
        + `if($v===1)$e.of=(($t^$u)>>>31);${wr(ops[0], '$t', 4)}`);
    }
    case 'movsb': case 'movsw': case 'movsd': case 'stosb': case 'stosw': case 'stosd': {
      // Upward, DF being clear in Visual C++ code. With rep, ECX times; ECX counts down to zero.
      const z = { b: 1, w: 2, d: 4 }[op.at(-1)];
      const one = op.startsWith('movs')
        ? `${env.store('$e.edi', z, env.load('$e.esi', z))};$e.esi=($e.esi+${z})|0;$e.edi=($e.edi+${z})|0;`
        : `${env.store('$e.edi', z, z === 4 ? '$e.eax' : `($e.eax&${MASK[z]})`)};$e.edi=($e.edi+${z})|0;`;
      return ins.rep ? `while($e.ecx!==0){${one}$e.ecx=($e.ecx-1)|0;}` : one;
    }
    case 'add': case 'sub': case 'cmp': case 'and': case 'or': case 'xor': case 'test': case 'adc': case 'sbb': {
      need(2);
      const w = width(ops[0], ops[1]);
      const mask = MASK[w];
      const a = `$u=${rd(ops[0], w)};`, b = `$v=${rd(ops[1], w)};`;
      let r, fl;
      switch (op) {
        case 'add': r = '$u+$v'; fl = flagsJs('add', '$u', '$v', '$t', w); break;
        case 'adc': r = '$u+$v+$e.cf'; fl = flagsJs('add', '$u', '$v', '$t', w); break;
        // The borrow is read before the flags overwrite it, and CF is a borrow out of v+CF, not of v.
        case 'sbb': r = '$u-$v-$w'; fl = flagsJs('sub', '$u', '$v', '$t', w) + '$e.cf=$u<$v+$w?1:0;'; break;
        case 'sub': case 'cmp': r = '$u-$v'; fl = flagsJs('sub', '$u', '$v', '$t', w); break;
        case 'and': case 'test': r = '($u&$v)>>>0'; fl = flagsJs('logic', '$u', '$v', '$t', w); break;
        case 'or': r = '($u|$v)>>>0'; fl = flagsJs('logic', '$u', '$v', '$t', w); break;
        case 'xor': r = '($u^$v)>>>0'; fl = flagsJs('logic', '$u', '$v', '$t', w); break;
      }
      const body = `${op === 'sbb' ? '$w=$e.cf;' : ''}${a}${b}$t=${r};${fl}`;
      return op === 'cmp' || op === 'test' ? body : body + wr(ops[0], `$t&${mask}`, w);
    }
    case 'inc': case 'dec': {
      need(1);
      const w = width(ops[0], null), mask = MASK[w], sign = w === 4 ? 0x80000000 : w === 2 ? 0x8000 : 0x80;
      // CF is not touched by inc and dec.
      const r = op === 'inc' ? '$u+1' : '$u-1';
      const of = op === 'inc' ? `(($t&${mask})>>>0)===${sign}` : `(($t&${mask})>>>0)===${sign - 1}`;
      return `$u=${rd(ops[0], w)};$t=(${r})>>>0;$e.zf=($t&${mask})===0?1:0;$e.sf=($t&${sign})!==0?1:0;$e.pf=$x.par[$t&255];$e.of=${of}?1:0;`
        + wr(ops[0], `$t&${mask}`, w);
    }
    case 'neg': {
      need(1);
      const w = width(ops[0], null), mask = MASK[w];
      return `$u=0;$v=${rd(ops[0], w)};$t=$u-$v;${flagsJs('sub', '$u', '$v', '$t', w)}$e.cf=$v!==0?1:0;` + wr(ops[0], `$t&${mask}`, w);
    }
    case 'rol': case 'ror': {
      need(2);
      const w = width(ops[0], null), bits = w * 8, mask = MASK[w];
      const c = ops[1].kind === 'imm' ? (ops[1].patch ? `(${patched(ops[1].patch)}&31)` : String(ops[1].value & 31))
        : ops[1].kind === 'reg' && ops[1].reg === 'cl' ? '($e.ecx&31)' : fail(`${op} by something other than an immediate or cl`);
      // The count is masked to 5 bits and THEN taken modulo the width; a masked count of zero changes
      // nothing. CF is the bit that went round: the result's low bit for rol, its high bit for ror. OF
      // is defined for a count of one only.
      const r = op === 'rol' ? `(($u<<$v)|($u>>>(${bits}-$v)))&${mask}` : `(($u>>>$v)|($u<<(${bits}-$v)))&${mask}`;
      const hi = `(($t>>>${bits - 1})&1)`;
      const flags = op === 'rol' ? `$e.cf=$t&1;if($w===1)$e.of=${hi}^$e.cf;` : `$e.cf=${hi};if($w===1)$e.of=${hi}^(($t>>>${bits - 2})&1);`;
      return `$u=${rd(ops[0], w)};$w=${c};$v=$w%${bits};if($w){$t=(${r})>>>0;${flags}${wr(ops[0], '$t', w)}}`;
    }
    // The access rights of the one flat selector (SEGS): a present ring-3 data segment, 32-bit, in pages. Rise of the
    // Triad's fixebp asks bit 22, whether its stack is a 32-bit one.
    case 'lar': {
      need(2);
      return `if(((${rd(ops[1], ops[1].size ?? 4)})&65535)===${FLAT_SELECTOR}){$e.zf=1;${wr(ops[0], '12645120', 4)}}else $e.zf=0;`;
    }
    case 'bt': {
      need(2);
      if (ops[0].kind !== 'reg' || ops[0].size !== 4 || ops[1].kind !== 'imm') fail('bt other than of a 32-bit register at a constant');
      return `$e.cf=($e.${ops[0].reg}>>>${Number(ops[1].value) & 31})&1;`;
    }
    case 'bswap': {
      need(1);
      if (ops[0].kind !== 'reg' || ops[0].size !== 4) fail('bswap of other than a 32-bit register');
      const R = `$e.${ops[0].reg}`;
      return `${R}=((${R}<<24)|((${R}&0xff00)<<8)|((${R}>>>8)&0xff00)|(${R}>>>24))|0;`;
    }
    /*
     * The machine's own instructions, which only Watcom's #pragma aux routines bring here: a DOS
     * program's port I/O goes to the environment's port seam (src/env/ports.js), its interrupt flag
     * to _disable/_enable, its software interrupts to the same __asmInt a compiled pragma reaches
     * (src/env/watcom.js). An environment without one is refused at the call, by name.
     */
    case 'in': case 'out': {
      need(2);
      const [data, port] = op === 'in' ? ops : [ops[1], ops[0]];
      if (data.kind !== 'reg' || !['al', 'ax', 'eax'].includes(data.reg)) fail(`${op} through ${data.reg ?? 'memory'}`);
      const p = port.kind === 'imm' ? String(port.value & 0xff) : port.kind === 'reg' && port.reg === 'dx' ? '($e.edx&65535)' : fail(`${op} at a port other than an immediate or dx`);
      const m = '(M.machine??(()=>{throw new Error("in/out with no port seam")})())';
      return op === 'in' ? wrReg(data.reg, `${m}.read(${p},${data.size})`) : `${m}.write(${p},${data.size},${rdReg(data.reg)});`;
    }
    case 'int': {
      need(1);
      if (ops[0].kind !== 'imm') fail('int of other than an immediate');
      return `{const _r=(M.rt.__asmInt??(()=>{throw new Error("int ${ops[0].value & 255} with no __asmInt")}))(${ops[0].value & 255},{eax:$e.eax,ebx:$e.ebx,ecx:$e.ecx,edx:$e.edx,esi:$e.esi,edi:$e.edi});`
        + '$e.eax=_r.eax|0;$e.ebx=_r.ebx|0;$e.ecx=_r.ecx|0;$e.edx=_r.edx|0;$e.esi=_r.esi|0;$e.edi=_r.edi|0;$e.zf=_r.zf?1:0;$e.cf=_r.cf?1:0;}';
    }
    case 'cli': return 'M.rt._disable?.();';
    case 'sti': return 'M.rt._enable?.();';
    // DF is clear throughout (the string instructions above run upward, and std is refused).
    case 'cld': return '';
    case 'not': {
      need(1);
      const w = width(ops[0], null);
      return wr(ops[0], `(~${rd(ops[0], w)})&${MASK[w]}`, w);
    }
    case 'shl': case 'sal': case 'shr': case 'sar': {
      need(2);
      const w = width(ops[0], null), bits = w * 8, mask = MASK[w], sign = w === 4 ? 0x80000000 : w === 2 ? 0x8000 : 0x80;
      const c = ops[1].kind === 'imm' ? (ops[1].patch ? `(${patched(ops[1].patch)}&31)` : String(ops[1].value & 31))
        : ops[1].kind === 'reg' && ops[1].reg === 'cl' ? '($e.ecx&31)' : fail(`${op} by something other than an immediate or cl`);
      const sx = 32 - bits;
      const r = op === 'shr' ? `($u>>>$v)` : op === 'sar' ? `(((($u<<${sx})>>${sx})>>$v)&${mask})>>>0`
        : `$v>=32?0:(($u<<$v)&${mask})>>>0`;
      // A count of zero changes nothing, flags included. CF is the last bit shifted out; OF is
      // defined for a count of one, and left as the SDM leaves it otherwise -- this file does not
      // invent a value for an undefined flag, it keeps the earlier one.
      const cf = op === 'shl' || op === 'sal' ? `$e.cf=$v<=${bits}?(($u>>>(${bits}-$v))&1):0;` : `$e.cf=(${op === 'sar' ? `(($u<<${sx})>>${sx})` : '$u'}>>>Math.min($v-1,31))&1;`;
      const of = op === 'shr' ? `if($v===1)$e.of=($u&${sign})!==0?1:0;` : op === 'sar' ? 'if($v===1)$e.of=0;'
        : `if($v===1)$e.of=((($t&${sign})!==0?1:0)^$e.cf);`;
      return `$u=${rd(ops[0], w)};` + byCount(c, `$t=${r};${cf}$e.zf=($t&${mask})===0?1:0;$e.sf=($t&${sign})!==0?1:0;$e.pf=$x.par[$t&255];${of}${wr(ops[0], '$t', w)}`);
    }
    case 'imul': {
      if (ops.length === 2 || ops.length === 3) {
        const d = ops[0];
        if (d.kind !== 'reg' || d.size !== 4) fail('imul into other than a 32-bit register');
        const a = ops.length === 3 ? rd(ops[1], 4) : rdReg(d.reg);
        const b = ops.length === 3 ? rd(ops[2], 4) : rd(ops[1], 4);
        // CF = OF = the product does not fit 32 bits signed. SF and ZF are undefined, and kept.
        return `$u=${a}|0;$v=${b}|0;$t=Math.imul($u,$v);$e.cf=$e.of=($u*$v!==$t)?1:0;${wrReg(d.reg, '$t')}`;
      }
      need(1);
      return `$u=${rd(ops[0], 4)}|0;$v=$e.eax;$e.eax=Math.imul($u,$v);$e.edx=$x.mul($u,$v);$e.cf=$e.of=$e.edx!==$e.eax>>31?1:0;`;
    }
  }
  return fail(`the instruction '${op}'`);
}

// --------------------------------------------------------------------------------------------------
// The x87 (src/asm/msvc-rt.js makeX87 holds the stack and the two words; `$f` is it).
// --------------------------------------------------------------------------------------------------

/** The two-operand arithmetic, as JS over `d` (the destination's value) and `s` (the source's). */
const FARITH = {
  fadd: (d, s) => `($u=${d},$v=${s},$f.g($f.r($u+$v),$u,$v))`, fmul: (d, s) => `($u=${d},$v=${s},$f.g($f.r($u*$v),$u,$v))`,
  fsub: (d, s) => `($u=${d},$v=${s},$f.g($f.r($u-$v),$u,$v))`, fsubr: (d, s) => `($u=${d},$v=${s},$f.g($f.r($v-$u),$u,$v))`,
  fdiv: (d, s) => `($u=${d},$v=${s},$f.g($f.r($f.dv($u,$v)),$u,$v))`, fdivr: (d, s) => `($u=${d},$v=${s},$f.g($f.r($f.dv($v,$u)),$u,$v))`,
};
const FCONST = { fld1: '1', fldz: '0', fldpi: 'Math.PI', fldl2e: 'Math.LOG2E', fldl2t: 'Math.log2(10)',
  fldlg2: 'Math.log10(2)', fldln2: 'Math.LN2' };

function emitX87(op, ops, env, { addr, memSize, rd, wr, need }) {
  const st = (o) => { if (o.kind !== 'st') fail(`${op} wants an x87 register, not a ${o.kind} operand`); return o.i; };
  const sz = (o, sizes) => {
    if (o.kind !== 'mem') fail(`${op} wants memory, not a ${o.kind} operand`);
    // A size only the instruction states: the control and status words are always two bytes.
    const z = memSize(o, sizes.length === 1 ? sizes[0] : null);
    if (!sizes.includes(z)) fail(`${op} of ${z} bytes`);
    return z;
  };
  const L4 = (a) => env.load(a, 4), L2 = (a) => env.load(a, 2);
  /** A real in memory, as a JS double. */
  const real = (o, z) => {
    const a = addr(o);
    if (z === 4) return `$f.fromF32(${L4(a)})`;
    if (z === 8) return `($a=${a},$f.fromF64(${L4('$a')},${L4('($a+4|0)')}))`;
    return `($a=${a},$f.fromF80(${L4('$a')},${L4('($a+4|0)')},${L2('($a+8|0)')}))`;
  };
  const int = (o, z) => {
    const a = addr(o);
    if (z === 2) return `((${L2(a)})<<16>>16)`;
    if (z === 4) return `((${L4(a)})|0)`;
    return `($a=${a},((${L4('($a+4|0)')})|0)*4294967296+((${L4('$a')})>>>0))`;
  };
  const storeReal = (o, z, v) => {
    const a = addr(o);
    if (z === 4) return `$w=${v};$a=${a};${env.store('$a', 4, '$f.toF32($w)')};`;
    if (z === 8) return `$w=${v};$a=${a};${env.store('$a', 4, '$f.toF64lo($w)')};${env.store('($a+4|0)', 4, '$f.toF64hi($w)')};`;
    return `$w=$f.toF80(${v});$a=${a};${env.store('$a', 4, '$w[0]')};${env.store('($a+4|0)', 4, '$w[1]')};${env.store('($a+8|0)', 2, '$w[2]')};`;
  };
  const storeInt = (o, z, v) => {
    const a = addr(o);
    if (z === 8) return `$w=$f.ist64(${v});$a=${a};${env.store('$a', 4, '$w[0]')};${env.store('($a+4|0)', 4, '$w[1]')};`;
    return `$a=${a};${env.store('$a', z, `$f.ist(${v},${z})`)};`;
  };

  switch (op) {
    case 'fld':
      need(1);
      if (ops[0].kind === 'st') return `$f.push($f.get(${ops[0].i}));`;
      return `$f.push(${real(ops[0], sz(ops[0], [4, 8, 10]))});`;
    case 'fild': need(1); return `$f.push(${int(ops[0], sz(ops[0], [2, 4, 8]))});`;
    case 'fst': case 'fstp': {
      need(1);
      const pop = op === 'fstp' ? '$f.pop();' : '';
      if (ops[0].kind === 'st') return `$f.set(${ops[0].i},$f.get(0));${pop}`;
      const z = sz(ops[0], op === 'fstp' ? [4, 8, 10] : [4, 8]);
      return storeReal(ops[0], z, '$f.get(0)') + pop;
    }
    case 'fist': case 'fistp': {
      need(1);
      const z = sz(ops[0], op === 'fistp' ? [2, 4, 8] : [2, 4]);
      return storeInt(ops[0], z, '$f.get(0)') + (op === 'fistp' ? '$f.pop();' : '');
    }
    case 'fadd': case 'fsub': case 'fsubr': case 'fmul': case 'fdiv': case 'fdivr': {
      const f = FARITH[op];
      // No operand: MASM's spelling of the popping form on ST(1).
      if (!ops.length) return `$f.set(1,${f('$f.get(1)', '$f.get(0)')});$f.pop();`;
      if (ops.length === 1) {
        if (ops[0].kind === 'st') return `$f.set(0,${f('$f.get(0)', `$f.get(${ops[0].i})`)});`;
        return `$f.set(0,${f('$f.get(0)', real(ops[0], sz(ops[0], [4, 8])))});`;
      }
      need(2);
      const d = st(ops[0]), s = st(ops[1]);
      if (d !== 0 && s !== 0) fail(`${op} between two registers neither of which is st`);
      return `$f.set(${d},${f(`$f.get(${d})`, `$f.get(${s})`)});`;
    }
    case 'faddp': case 'fsubp': case 'fsubrp': case 'fmulp': case 'fdivp': case 'fdivrp': {
      const f = FARITH[op.slice(0, -1)];
      const d = ops.length ? st(ops[0]) : 1;
      if (ops.length === 2 && st(ops[1]) !== 0) fail(`${op} from other than st`);
      return `$f.set(${d},${f(`$f.get(${d})`, '$f.get(0)')});$f.pop();`;
    }
    case 'fiadd': case 'fisub': case 'fisubr': case 'fimul': case 'fidiv': case 'fidivr': {
      need(1);
      const f = FARITH[`f${op.slice(2)}`];
      return `$f.set(0,${f('$f.get(0)', int(ops[0], sz(ops[0], [2, 4])))});`;
    }
    case 'fchs': return '$f.set(0,-$f.get(0));';
    case 'fabs': return '$f.set(0,Math.abs($f.get(0)));';
    case 'fsqrt': return '$u=$f.get(0);$f.set(0,$f.g($f.r(Math.sqrt($u)),$u));';
    case 'frndint': return '$f.set(0,$f.rint($f.get(0)));';
    case 'fscale': return '$f.scale();';
    case 'fprem': return '$f.prem();';
    case 'fxch': return `$f.xch(${ops.length ? st(ops[0]) : 1});`;
    case 'fsin': return '$f.trig((a)=>$f.set(0,$f.g(Math.sin(a),a)));';
    case 'fcos': return '$f.trig((a)=>$f.set(0,$f.g(Math.cos(a),a)));';
    case 'fsincos': return '$f.trig((a)=>{$f.set(0,$f.g(Math.sin(a),a));$f.push($f.g(Math.cos(a),a));});';
    case 'fptan': return '$f.trig((a)=>{$f.set(0,$f.g(Math.tan(a),a));$f.push(1);});';
    case 'fpatan': return '$u=$f.get(1);$v=$f.get(0);$f.set(1,$f.g(Math.atan2($u,$v),$u,$v));$f.pop();';
    case 'f2xm1': return '$u=$f.get(0);$f.set(0,$f.g(Math.expm1($u*Math.LN2),$u));';
    case 'fyl2x': return '$u=$f.get(1);$v=$f.get(0);$f.set(1,$f.g($u*Math.log2($v),$u,$v));$f.pop();';
    case 'fyl2xp1': return '$u=$f.get(1);$v=$f.get(0);$f.set(1,$f.g($u*(Math.log1p($v)/Math.LN2),$u,$v));$f.pop();';
    case 'fcom': case 'fcomp': case 'fucom': case 'fucomp': {
      const pop = op.endsWith('p') ? '$f.pop();' : '';
      if (!ops.length) return `$f.com($f.get(0),$f.get(1));${pop}`;
      need(1);
      const v = ops[0].kind === 'st' ? `$f.get(${ops[0].i})` : real(ops[0], sz(ops[0], [4, 8]));
      return `$f.com($f.get(0),${v});${pop}`;
    }
    case 'fcompp': case 'fucompp': return '$f.com($f.get(0),$f.get(1));$f.pop();$f.pop();';
    case 'ftst': return '$f.com($f.get(0),0);';
    case 'fcomi': case 'fcomip': case 'fucomi': case 'fucomip': {
      // These write EFLAGS directly: unordered ZF=PF=CF=1, below CF, equal ZF; OF, SF cleared.
      const i = ops.length === 2 ? (st(ops[0]) === 0 ? st(ops[1]) : fail(`${op} into other than st`)) : ops.length ? st(ops[0]) : 1;
      return `$u=$f.get(0);$v=$f.get(${i});if($u!==$u||$v!==$v){$e.zf=$e.pf=$e.cf=1;}else{$e.zf=$u===$v?1:0;$e.cf=$u<$v?1:0;$e.pf=0;}`
        + `$e.of=0;$e.sf=0;${op.endsWith('p') ? '$f.pop();' : ''}`;
    }
    case 'fstsw': case 'fnstsw':
      need(1);
      if (ops[0].kind === 'reg' && ops[0].reg === 'ax') return wr(ops[0], '$f.status()', 2);
      sz(ops[0], [2]);
      return wr(ops[0], '$f.status()', 2);
    case 'fstcw': case 'fnstcw': need(1); sz(ops[0], [2]); return wr(ops[0], '$f.cw', 2);
    case 'fldcw': need(1); sz(ops[0], [2]); return `$f.cw=${rd(ops[0], 2)};`;
    case 'fclex': case 'fnclex': return '$f.clex();';
    case 'finit': case 'fninit': return '$f.init();';
    case 'ffree': need(1); return `$f.free(${st(ops[0])});`;
    case 'fincstp': return '$f.top=($f.top+1)&7;';
    case 'fdecstp': return '$f.top=($f.top-1)&7;';
    case 'fwait': case 'wait': case 'fnop': return '';
  }
  if (FCONST[op]) return `$f.push(${FCONST[op]});`;
  return fail(`the x87 instruction '${op}'`);
}
