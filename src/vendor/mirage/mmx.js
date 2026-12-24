// mmx.js — the MMX register file and its instructions (Pentium MMX, 1997): eight 64-bit registers
// and the integer SIMD operations on them, packed bytes, words and doublewords, wrapping or
// saturating, as Intel's Software Developer's Manual (vol. 2, the MMX instructions) defines each.
// Heaven Seven (Exceed, 2000) needs it: its DOS version says "MMX instruction set required!".
//
// One ArrayBuffer of 9 x 8 bytes, typed views over it; register 8 is a scratch the recompiler loads
// a memory operand into, so every operation sees two registers. The x87 side of the architecture:
// an MMX instruction makes the x87 stack's top 0 and every tag valid, EMMS makes every tag empty
// (cpu.ftop, cpu.focc, which FNSTENV and FSAVE publish). The registers' VALUES are kept here, not in
// the x87 registers' significands they alias on the chip: a program that stores the x87 registers to
// read back MMX ones (FSAVE after MMX code) sees its x87 values, which no program of the time relied on.

export const MM_SCRATCH = 8;

// Operation codes: the second opcode byte (0F xx) where it names one operation; the shifts by an
// immediate (0F 71/72/73) are their register-count twins' codes, with the count as `imm`.
export const MMX = {
  PUNPCKLBW: 0x60, PUNPCKLWD: 0x61, PUNPCKLDQ: 0x62, PACKSSWB: 0x63, PCMPGTB: 0x64, PCMPGTW: 0x65,
  PCMPGTD: 0x66, PACKUSWB: 0x67, PUNPCKHBW: 0x68, PUNPCKHWD: 0x69, PUNPCKHDQ: 0x6a, PACKSSDW: 0x6b,
  MOVQ: 0x6f, PCMPEQB: 0x74, PCMPEQW: 0x75, PCMPEQD: 0x76,
  PSRLW: 0xd1, PSRLD: 0xd2, PSRLQ: 0xd3, PMULLW: 0xd5, PSUBUSB: 0xd8, PSUBUSW: 0xd9, PAND: 0xdb,
  PADDUSB: 0xdc, PADDUSW: 0xdd, PANDN: 0xdf, PSRAW: 0xe1, PSRAD: 0xe2, PMULHW: 0xe5, PSUBSB: 0xe8,
  PSUBSW: 0xe9, POR: 0xeb, PADDSB: 0xec, PADDSW: 0xed, PXOR: 0xef, PSLLW: 0xf1, PSLLD: 0xf2,
  PSLLQ: 0xf3, PMADDWD: 0xf5, PSUBB: 0xf8, PSUBW: 0xf9, PSUBD: 0xfa, PADDB: 0xfc, PADDW: 0xfd, PADDD: 0xfe,
  // SSE's additions on the MMX registers (Pentium III): .kkrieger's texture generator uses PMAXSW and its kin.
  PMINUB: 0xda, PMAXUB: 0xde, PAVGB: 0xe0, PAVGW: 0xe3, PMULHUW: 0xe4, PMINSW: 0xea, PMAXSW: 0xee, PSADBW: 0xf6,
  // SSE2's quadword operations on the MMX registers (Pentium 4): OpenSSL's 32-bit bignum code (bn-586's
  // SSE2 path: bn_mul_words, bn_mul_add_words) multiplies and adds with them once the CPU says SSE2.
  PADDQ: 0xd4, PSUBQ: 0xfb, PMULUDQ: 0xf4,
};
export const MMX_OPS = new Set(Object.values(MMX));

const s8 = (v) => (v < -128 ? -128 : v > 127 ? 127 : v);
const u8s = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
const s16 = (v) => (v < -32768 ? -32768 : v > 32767 ? 32767 : v);
const u16s = (v) => (v < 0 ? 0 : v > 65535 ? 65535 : v);

export function installMMX(cpu) {
  const buf = new ArrayBuffer(8 * 9);
  const u8 = new Uint8Array(buf), i8 = new Int8Array(buf), u16 = new Uint16Array(buf), i16 = new Int16Array(buf);
  const u32 = new Uint32Array(buf), i32 = new Int32Array(buf);
  cpu.mm = { buf, u8, i8, u16, i16, u32, i32 };
  const T = new Uint8Array(8), Tu16 = new Uint16Array(T.buffer), Ti16 = new Int16Array(T.buffer), Tu32 = new Uint32Array(T.buffer);

  // The x87 stack as MMX leaves it. Already so, as it is from the second instruction of a run of MMX
  // code on: the eight tags read as two words, not written again -- writing them took a fifth of AVS's
  // time (Winamp's visualizer, MMX throughout).
  let occ = null, occ32 = null;
  const enter = () => {
    const f = cpu.focc;
    if (!f) { cpu.ftop = 0; return; }
    if (f !== occ) { occ = f; occ32 = new Uint32Array(f.buffer, f.byteOffset, 2); }
    if (cpu.ftop === 0 && occ32[0] === 0x01010101 && occ32[1] === 0x01010101) return;
    cpu.ftop = 0; f.fill(1);
  };
  cpu.emms = () => { if (cpu.focc) cpu.focc.fill(0); };
  cpu.mmEnter = enter;

  // A memory operand inside one page of plain RAM the fast tables already map (memory.js rdOfs/wrOfs:
  // -1 for a device, a page not walked yet, or one holding translated code) moves as one copy; any
  // other goes byte by byte through the accessors, which translate, fault and fill those tables.
  cpu.mmLoad = (lin, len) => {
    const m = cpu.mem, b = MM_SCRATCH * 8;
    lin >>>= 0;
    if (m.paged && (lin & 4095) <= 4088) {
      const o = m.rdOfs[lin >>> 12];
      if (o !== -1) { const q = (o + lin) >>> 0; for (let k = 0; k < 8; k++) u8[b + k] = k < len ? m.u8[q + k] : 0; return; }
    }
    for (let k = 0; k < 8; k++) u8[b + k] = k < len ? m.r8((lin + k) >>> 0) : 0;
  };
  cpu.mmStore = (lin, reg) => {
    enter(); const m = cpu.mem;
    lin >>>= 0;
    if (m.paged && (lin & 4095) <= 4088) {
      const o = m.wrOfs[lin >>> 12];
      if (o !== -1) { m.u8.set(u8.subarray(reg * 8, reg * 8 + 8), (o + lin) >>> 0); return; }
    }
    for (let k = 0; k < 8; k++) m.w8((lin + k) >>> 0, u8[reg * 8 + k]);
  };
  cpu.mmMovdIn = (reg, v) => { enter(); u32[reg * 2] = v >>> 0; u32[reg * 2 + 1] = 0; };
  cpu.mmMovdOut = (reg) => { enter(); return u32[reg * 2]; };

  // PSHUFW: the source's words in the order imm8 names, two bits a word; PINSRW, PEXTRW: one word in
  // or out; PMOVMSKB: the top bit of each byte, as a byte.
  cpu.mmShufw = (d, s, imm) => { enter(); for (let k = 0; k < 4; k++) Tu16[k] = u16[s * 4 + ((imm >> (2 * k)) & 3)]; u8.set(T, d * 8); };
  cpu.mmInsrw = (d, v, imm) => { enter(); u16[d * 4 + (imm & 3)] = v & 0xffff; };
  cpu.mmExtrw = (s, imm) => { enter(); return u16[s * 4 + (imm & 3)]; };
  cpu.mmMovmskb = (s) => { enter(); let m = 0; for (let k = 0; k < 8; k++) m |= (u8[s * 8 + k] >> 7) << k; return m; };

  /** One operation: `d` the destination register, `s` the source one (or MM_SCRATCH), `imm` a count. */
  cpu.mmx = (op, d, s, imm) => {
    enter();
    const D = d * 8, S = s * 8, D2 = d * 4, S2 = s * 4, D4 = d * 2, S4 = s * 2;
    switch (op) {
      case MMX.MOVQ: u32[D4] = u32[S4]; u32[D4 + 1] = u32[S4 + 1]; return;
      case MMX.PADDB: for (let k = 0; k < 8; k++) u8[D + k] = u8[D + k] + u8[S + k]; return;
      case MMX.PADDW: for (let k = 0; k < 4; k++) u16[D2 + k] = u16[D2 + k] + u16[S2 + k]; return;
      case MMX.PADDD: for (let k = 0; k < 2; k++) u32[D4 + k] = u32[D4 + k] + u32[S4 + k]; return;
      case MMX.PSUBB: for (let k = 0; k < 8; k++) u8[D + k] = u8[D + k] - u8[S + k]; return;
      case MMX.PSUBW: for (let k = 0; k < 4; k++) u16[D2 + k] = u16[D2 + k] - u16[S2 + k]; return;
      case MMX.PSUBD: for (let k = 0; k < 2; k++) u32[D4 + k] = u32[D4 + k] - u32[S4 + k]; return;
      case MMX.PADDSB: for (let k = 0; k < 8; k++) i8[D + k] = s8(i8[D + k] + i8[S + k]); return;
      case MMX.PADDSW: for (let k = 0; k < 4; k++) i16[D2 + k] = s16(i16[D2 + k] + i16[S2 + k]); return;
      case MMX.PSUBSB: for (let k = 0; k < 8; k++) i8[D + k] = s8(i8[D + k] - i8[S + k]); return;
      case MMX.PSUBSW: for (let k = 0; k < 4; k++) i16[D2 + k] = s16(i16[D2 + k] - i16[S2 + k]); return;
      case MMX.PADDUSB: for (let k = 0; k < 8; k++) u8[D + k] = u8s(u8[D + k] + u8[S + k]); return;
      case MMX.PADDUSW: for (let k = 0; k < 4; k++) u16[D2 + k] = u16s(u16[D2 + k] + u16[S2 + k]); return;
      case MMX.PSUBUSB: for (let k = 0; k < 8; k++) u8[D + k] = u8s(u8[D + k] - u8[S + k]); return;
      case MMX.PSUBUSW: for (let k = 0; k < 4; k++) u16[D2 + k] = u16s(u16[D2 + k] - u16[S2 + k]); return;
      case MMX.PMULLW: for (let k = 0; k < 4; k++) i16[D2 + k] = Math.imul(i16[D2 + k], i16[S2 + k]); return;
      case MMX.PMULHW: for (let k = 0; k < 4; k++) i16[D2 + k] = Math.imul(i16[D2 + k], i16[S2 + k]) >> 16; return;
      case MMX.PMADDWD: {
        const a = Math.imul(i16[D2], i16[S2]) + Math.imul(i16[D2 + 1], i16[S2 + 1]);
        const b = Math.imul(i16[D2 + 2], i16[S2 + 2]) + Math.imul(i16[D2 + 3], i16[S2 + 3]);
        i32[D4] = a; i32[D4 + 1] = b; return;                // 8000h x 8000h twice wraps to 80000000h, as the chip gives
      }
      case MMX.PAND: u32[D4] &= u32[S4]; u32[D4 + 1] &= u32[S4 + 1]; return;
      case MMX.PANDN: u32[D4] = ~u32[D4] & u32[S4]; u32[D4 + 1] = ~u32[D4 + 1] & u32[S4 + 1]; return;
      case MMX.POR: u32[D4] |= u32[S4]; u32[D4 + 1] |= u32[S4 + 1]; return;
      case MMX.PXOR: u32[D4] ^= u32[S4]; u32[D4 + 1] ^= u32[S4 + 1]; return;
      case MMX.PCMPEQB: for (let k = 0; k < 8; k++) u8[D + k] = u8[D + k] === u8[S + k] ? 0xff : 0; return;
      case MMX.PCMPEQW: for (let k = 0; k < 4; k++) u16[D2 + k] = u16[D2 + k] === u16[S2 + k] ? 0xffff : 0; return;
      case MMX.PCMPEQD: for (let k = 0; k < 2; k++) u32[D4 + k] = u32[D4 + k] === u32[S4 + k] ? 0xffffffff : 0; return;
      case MMX.PCMPGTB: for (let k = 0; k < 8; k++) u8[D + k] = i8[D + k] > i8[S + k] ? 0xff : 0; return;
      case MMX.PCMPGTW: for (let k = 0; k < 4; k++) u16[D2 + k] = i16[D2 + k] > i16[S2 + k] ? 0xffff : 0; return;
      case MMX.PCMPGTD: for (let k = 0; k < 2; k++) u32[D4 + k] = i32[D4 + k] > i32[S4 + k] ? 0xffffffff : 0; return;
      // Packs: the destination's elements narrowed into the low half, the source's into the high one.
      case MMX.PACKSSWB: for (let k = 0; k < 4; k++) { T[k] = s8(i16[D2 + k]) & 255; T[k + 4] = s8(i16[S2 + k]) & 255; } u8.set(T, D); return;
      case MMX.PACKUSWB: for (let k = 0; k < 4; k++) { T[k] = u8s(i16[D2 + k]); T[k + 4] = u8s(i16[S2 + k]); } u8.set(T, D); return;
      case MMX.PACKSSDW: for (let k = 0; k < 2; k++) { Ti16[k] = s16(i32[D4 + k]); Ti16[k + 2] = s16(i32[S4 + k]); } u8.set(T, D); return;
      // Unpacks: the low (or high) halves of the two, interleaved, the destination's element first.
      case MMX.PUNPCKLBW: for (let k = 0; k < 4; k++) { T[2 * k] = u8[D + k]; T[2 * k + 1] = u8[S + k]; } u8.set(T, D); return;
      case MMX.PUNPCKHBW: for (let k = 0; k < 4; k++) { T[2 * k] = u8[D + 4 + k]; T[2 * k + 1] = u8[S + 4 + k]; } u8.set(T, D); return;
      case MMX.PUNPCKLWD: for (let k = 0; k < 2; k++) { Tu16[2 * k] = u16[D2 + k]; Tu16[2 * k + 1] = u16[S2 + k]; } u8.set(T, D); return;
      case MMX.PUNPCKHWD: for (let k = 0; k < 2; k++) { Tu16[2 * k] = u16[D2 + 2 + k]; Tu16[2 * k + 1] = u16[S2 + 2 + k]; } u8.set(T, D); return;
      case MMX.PUNPCKLDQ: Tu32[0] = u32[D4]; Tu32[1] = u32[S4]; u8.set(T, D); return;
      case MMX.PUNPCKHDQ: Tu32[0] = u32[D4 + 1]; Tu32[1] = u32[S4 + 1]; u8.set(T, D); return;
      case MMX.PMINUB: for (let k = 0; k < 8; k++) u8[D + k] = Math.min(u8[D + k], u8[S + k]); return;
      case MMX.PMAXUB: for (let k = 0; k < 8; k++) u8[D + k] = Math.max(u8[D + k], u8[S + k]); return;
      case MMX.PMINSW: for (let k = 0; k < 4; k++) i16[D2 + k] = Math.min(i16[D2 + k], i16[S2 + k]); return;
      case MMX.PMAXSW: for (let k = 0; k < 4; k++) i16[D2 + k] = Math.max(i16[D2 + k], i16[S2 + k]); return;
      case MMX.PAVGB: for (let k = 0; k < 8; k++) u8[D + k] = (u8[D + k] + u8[S + k] + 1) >> 1; return;
      case MMX.PAVGW: for (let k = 0; k < 4; k++) u16[D2 + k] = (u16[D2 + k] + u16[S2 + k] + 1) >> 1; return;
      case MMX.PMULHUW: for (let k = 0; k < 4; k++) u16[D2 + k] = (u16[D2 + k] * u16[S2 + k]) >>> 16; return;
      case MMX.PADDQ: { const lo = u32[D4] + u32[S4]; u32[D4 + 1] = u32[D4 + 1] + u32[S4 + 1] + (lo > 0xffffffff ? 1 : 0); u32[D4] = lo; return; }
      case MMX.PSUBQ: { const lo = u32[D4] - u32[S4]; u32[D4 + 1] = u32[D4 + 1] - u32[S4 + 1] - (lo < 0 ? 1 : 0); u32[D4] = lo; return; }
      case MMX.PMULUDQ: {                                    // the low doublewords' 64-bit product, exact: four 16 x 16 products
        const a = u32[D4], b = u32[S4], al = a & 0xffff, ah = a >>> 16, bl = b & 0xffff, bh = b >>> 16;
        const mid = al * bh + ah * bl, lo = al * bl + (mid % 65536) * 65536;
        u32[D4 + 1] = ah * bh + Math.floor(mid / 65536) + Math.floor(lo / 4294967296); u32[D4] = lo; return;
      }
      case MMX.PSADBW: { let t = 0; for (let k = 0; k < 8; k++) t += Math.abs(u8[D + k] - u8[S + k]); u32[D4] = t; u32[D4 + 1] = 0; return; }
    }
    // Shifts: the count is the source register's whole quadword, or the immediate (imm >= 0).
    const n = imm >= 0 ? imm : (u32[S4 + 1] !== 0 ? 64 : u32[S4]);
    switch (op) {
      case MMX.PSLLW: for (let k = 0; k < 4; k++) u16[D2 + k] = n > 15 ? 0 : u16[D2 + k] << n; return;
      case MMX.PSRLW: for (let k = 0; k < 4; k++) u16[D2 + k] = n > 15 ? 0 : u16[D2 + k] >>> n; return;
      case MMX.PSRAW: for (let k = 0; k < 4; k++) i16[D2 + k] = i16[D2 + k] >> (n > 15 ? 15 : n); return;
      case MMX.PSLLD: for (let k = 0; k < 2; k++) u32[D4 + k] = n > 31 ? 0 : u32[D4 + k] << n; return;
      case MMX.PSRLD: for (let k = 0; k < 2; k++) u32[D4 + k] = n > 31 ? 0 : u32[D4 + k] >>> n; return;
      case MMX.PSRAD: for (let k = 0; k < 2; k++) i32[D4 + k] = i32[D4 + k] >> (n > 31 ? 31 : n); return;
      // The quadword shifts on its two halves: BigInt arithmetic made each a few hundred nanoseconds,
      // and AVS shifts half a million quadwords a second.
      case MMX.PSLLQ: {
        const lo = u32[D4], hi = u32[D4 + 1];
        if (n > 63) { u32[D4] = 0; u32[D4 + 1] = 0; } else if (n >= 32) { u32[D4 + 1] = lo << (n - 32); u32[D4] = 0; }
        else if (n > 0) { u32[D4 + 1] = (hi << n) | (lo >>> (32 - n)); u32[D4] = lo << n; }
        return;
      }
      case MMX.PSRLQ: {
        const lo = u32[D4], hi = u32[D4 + 1];
        if (n > 63) { u32[D4] = 0; u32[D4 + 1] = 0; } else if (n >= 32) { u32[D4] = hi >>> (n - 32); u32[D4 + 1] = 0; }
        else if (n > 0) { u32[D4] = (lo >>> n) | (hi << (32 - n)); u32[D4 + 1] = hi >>> n; }
        return;
      }
    }
    throw new Error(`mmx: operation 0F ${op.toString(16)} is not implemented`);
  };
}

/** What the recompiler emits before an MMX instruction: cpu.mmEnter() only when the x87 top is not 0
 *  or a tag is not 1 -- a call per instruction was a twentieth of AVS's time. */
export const MM_ENTER = 'if(cpu.ftop!==0||cpu.focc32[0]!==16843009||cpu.focc32[1]!==16843009)cpu.mmEnter();';

/**
 * The paged fast forms of an MMX memory operand (the recompiler's paged strategy: rdo/wro, _po/_pw, dv
 * in scope): `len` bytes at linear `t` into the scratch register, or register `reg` to `t`, as one
 * copy when the page is plain mapped RAM, else cpu.mmLoad/mmStore.
 */
export const mmLoadPaged = (t, len) => `if((${t}&4095)<4089&&(_po=rdo[${t}>>>12])!==-1){var _mmi32=cpu.mm.i32;_mmi32[${MM_SCRATCH * 2}]=dv.getInt32((_po+${t})>>>0,true);`
  + `_mmi32[${MM_SCRATCH * 2 + 1}]=${len === 8 ? `dv.getInt32((_po+${t}+4)>>>0,true)` : '0'};}else cpu.mmLoad(${t},${len});`;
export const mmStorePaged = (t, reg) => `if((${t}&4095)<4089&&(_pw=wro[${t}>>>12])!==-1){${MM_ENTER}var _mmi32=cpu.mm.i32;dv.setInt32((_pw+${t})>>>0,_mmi32[${reg * 2}],true);`
  + `dv.setInt32((_pw+${t}+4)>>>0,_mmi32[${reg * 2 + 1}],true);}else cpu.mmStore(${t},${reg});`;

/**
 * The JavaScript the recompiler emits for an operation (MM_ENTER before it), as cpu.mmx computes it; null for the one
 * left to cpu.mmx, PSADBW. `d`, `s` registers (s may be MM_SCRATCH, a memory operand loaded), `imm` a shift's count or
 * -1. The two doublewords are read, then written, through one view whatever the lanes' width, so that V8 can keep a
 * register's value from an instruction to the next; the lanes are worked out inside a doubleword, bytes four at a time.
 */
export function mmxInline(op, d, s, imm) {
  const D = d * 2, S = s * 2, v = 'var _mmi32=cpu.mm.i32;', at = (k) => `_mmi32[${k}]`;
  if (op === MMX.MOVQ) return `${v}${at(D)}=${at(S)};${at(D + 1)}=${at(S + 1)};`;
  // x (the destination's doublewords, x0 and x1) and y (the source's); `each` the same for both, `pair` one for each.
  const pair = (e0, e1) => `${v}{let x0=${at(D)},x1=${at(D + 1)},y0=${at(S)},y1=${at(S + 1)};${at(D)}=${e0};${at(D + 1)}=${e1};}`;
  const each = (body) => `${v}{let x=${at(D)},y=${at(S)},X=${at(D + 1)},Y=${at(S + 1)},t,u;${body('x', 'y')}${at(D)}=t;${body('X', 'Y')}${at(D + 1)}=t;}`;
  const H8 = '-2139062144', L8 = '2139062143', H16 = '-2147450880', L16 = '2147450879';   // the lanes' top bits, and the others
  const lo = (x) => `(${x}<<16>>16)`, hi = (x) => `(${x}>>16)`, ulo = (x) => `(${x}&65535)`, uhi = (x) => `(${x}>>>16)`;
  const words = (a, b, e) => (x, y) => `t=${e(a(x), a(y))};u=${e(b(x), b(y))};`;
  const sat = (min, max) => `t=t<${min}?${min}:t>${max}?${max}:t;u=u<${min}?${min}:u>${max}?${max}:u;`, join16 = 't=t&65535|u<<16;';
  const signed = (e) => each((x, y) => words(lo, hi, e)(x, y) + sat(-32768, 32767) + join16), unsigned = (e) => each((x, y) => words(ulo, uhi, e)(x, y) + sat(0, 65535) + join16);
  // Lanes of bytes added or subtracted with no carry from one to the next, then t's top bits spread over their lanes.
  const add = (x, y, H, L) => `(${x}&${L})+(${y}&${L})^(${x}^${y})&${H}`, sub = (x, y, H, L) => `(${x}|${H})-(${y}&${L})^(${x}^~${y})&${H}`;
  const spread = 't=(t<<1)-(t>>>7)|0;', borrow = (x, y) => `u=${sub(x, y, H8, L8)};t=(~${x}&${y}|~(${x}^${y})&u)&${H8};${spread}`;   // u = x - y, t its lanes below 0
  const bytes = (e) => each((x, y) => ['0', '8', '16', '24'].map((n, k) => `${k ? 'u' : 't'}${k ? '=' : '='}${e(k === 3 ? `(${x}>>24)` : `(${x}<<${24 - n}>>24)`, k === 3 ? `(${y}>>24)` : `(${y}<<${24 - n}>>24)`)};${k ? `u=u<-128?-128:u>127?127:u;t|=(u&255)<<${n};` : 't=(t<-128?-128:t>127?127:t)&255;'}`).join(''));
  const s8 = (e) => `((t=${e})<-128?-128:t>127?127:t)&255`, u8 = (e) => `((t=${e})<0?0:t>255?255:t)`;
  const packB = (c) => `${v}{let x=${at(D)},X=${at(D + 1)},y=${at(S)},Y=${at(S + 1)},t;` + [['x', 'X'], ['y', 'Y']].map(([a, b], k) => `${at(D + k)}=${c(lo(a))}|(${c(hi(a))})<<8|(${c(lo(b))})<<16|(${c(hi(b))})<<24;`).join('') + '}';
  const s16 = (e) => `((t=${e})<-32768?-32768:t>32767?32767:t)`;
  if (imm < 0) switch (op) {
    case MMX.PAND: return pair('x0&y0', 'x1&y1');
    case MMX.POR: return pair('x0|y0', 'x1|y1');
    case MMX.PXOR: return d === s ? `${v}${at(D)}=0;${at(D + 1)}=0;` : pair('x0^y0', 'x1^y1');
    case MMX.PANDN: return pair('~x0&y0', '~x1&y1');
    case MMX.PADDD: return pair('x0+y0|0', 'x1+y1|0');
    case MMX.PSUBD: return pair('x0-y0|0', 'x1-y1|0');
    case MMX.PCMPEQD: return pair('x0===y0?-1:0', 'x1===y1?-1:0');
    case MMX.PCMPGTD: return pair('x0>y0?-1:0', 'x1>y1?-1:0');
    case MMX.PADDB: return each((x, y) => `t=${add(x, y, H8, L8)};`);
    case MMX.PSUBB: return each((x, y) => `t=${sub(x, y, H8, L8)};`);
    case MMX.PADDW: return each((x, y) => `t=${add(x, y, H16, L16)};`);
    case MMX.PSUBW: return each((x, y) => `t=${sub(x, y, H16, L16)};`);
    case MMX.PADDSW: return signed((a, b) => `${a}+${b}`);
    case MMX.PSUBSW: return signed((a, b) => `${a}-${b}`);
    case MMX.PADDUSW: return unsigned((a, b) => `${a}+${b}`);
    case MMX.PSUBUSW: return unsigned((a, b) => `${a}-${b}`);
    case MMX.PADDSB: return bytes((a, b) => `${a}+${b}`);
    case MMX.PSUBSB: return bytes((a, b) => `${a}-${b}`);
    case MMX.PADDUSB: return each((x, y) => `u=${add(x, y, H8, L8)};t=(${x}&${y}|(${x}|${y})&~u)&${H8};${spread}t|=u;`);
    case MMX.PSUBUSB: return each((x, y) => `${borrow(x, y)}t=u&~t;`);
    case MMX.PMINUB: return each((x, y) => `${borrow(x, y)}t=${x}&t|${y}&~t;`);
    case MMX.PMAXUB: return each((x, y) => `${borrow(x, y)}t=${y}&t|${x}&~t;`);
    case MMX.PCMPGTB: return each((x, y) => `${x}^=${H8};${y}^=${H8};${borrow(y, x)}`);
    case MMX.PCMPEQB: return each((x, y) => `u=${x}^${y};t=~((u&${L8})+${L8}|u)&${H8};${spread}`);
    case MMX.PAVGB: return each((x, y) => `t=(${x}|${y})-((${x}^${y})>>>1&${L8});`);
    case MMX.PAVGW: return each((x, y) => `t=(${x}|${y})-((${x}^${y})>>>1&${L16});`);
    case MMX.PCMPEQW: return each((x, y) => `u=${x}^${y};t=((u&65535)===0?65535:0)|((u>>>16)===0?-65536:0);`);
    case MMX.PCMPGTW: return each((x, y) => `t=(${lo(x)}>${lo(y)}?65535:0)|(${hi(x)}>${hi(y)}?-65536:0);`);
    case MMX.PMINSW: return each((x, y) => `t=(${lo(x)}<${lo(y)}?${x}:${y})&65535|(${hi(x)}<${hi(y)}?${x}:${y})&-65536;`);
    case MMX.PMAXSW: return each((x, y) => `t=(${lo(x)}>${lo(y)}?${x}:${y})&65535|(${hi(x)}>${hi(y)}?${x}:${y})&-65536;`);
    case MMX.PMULLW: return each((x, y) => `t=Math.imul(${x},${y})&65535|Math.imul(${hi(x)},${hi(y)})<<16;`);
    case MMX.PMULHW: return each((x, y) => `t=Math.imul(${lo(x)},${lo(y)})>>>16|Math.imul(${hi(x)},${hi(y)})&-65536;`);
    case MMX.PMULHUW: return each((x, y) => `t=Math.imul(${ulo(x)},${ulo(y)})>>>16|Math.imul(${uhi(x)},${uhi(y)})&-65536;`);
    case MMX.PMADDWD: return each((x, y) => `t=Math.imul(${lo(x)},${lo(y)})+Math.imul(${hi(x)},${hi(y)})|0;`);
    case MMX.PADDQ: return `${v}{let x=${at(D)}>>>0,y=${at(S)}>>>0,t=x+y;${at(D + 1)}=${at(D + 1)}+${at(S + 1)}+(t>4294967295?1:0);${at(D)}=t;}`;
    case MMX.PSUBQ: return `${v}{let x=${at(D)}>>>0,y=${at(S)}>>>0;${at(D + 1)}=${at(D + 1)}-${at(S + 1)}-(x<y?1:0);${at(D)}=x-y;}`;
    case MMX.PMULUDQ: return `${v}{let x=${at(D)},y=${at(S)},a=x&65535,b=x>>>16,c=y&65535,e=y>>>16,t=a*e+b*c,u=a*c+(t%65536)*65536;${at(D + 1)}=b*e+Math.floor(t/65536)+Math.floor(u/4294967296);${at(D)}=u;}`;
    case MMX.PACKSSWB: return packB(s8);
    case MMX.PACKUSWB: return packB(u8);
    case MMX.PACKSSDW: return `${v}{let x=${at(D)},X=${at(D + 1)},y=${at(S)},Y=${at(S + 1)},t;${at(D)}=${s16('x')}&65535|${s16('X')}<<16;${at(D + 1)}=${s16('y')}&65535|${s16('Y')}<<16;}`;
    case MMX.PUNPCKLBW: case MMX.PUNPCKHBW: {
      const k = op === MMX.PUNPCKHBW ? 1 : 0;
      return `${v}{let x=${at(D + k)},y=${at(S + k)};${at(D)}=x&255|(y&255)<<8|(x&65280)<<8|(y&65280)<<16;${at(D + 1)}=x>>>16&255|y>>>8&65280|x>>>8&16711680|y&-16777216;}`;
    }
    case MMX.PUNPCKLWD: case MMX.PUNPCKHWD: {
      const k = op === MMX.PUNPCKHWD ? 1 : 0;
      return `${v}{let x=${at(D + k)},y=${at(S + k)};${at(D)}=x&65535|y<<16;${at(D + 1)}=x>>>16|y&-65536;}`;
    }
    case MMX.PUNPCKLDQ: return `${v}${at(D + 1)}=${at(S)};`;
    case MMX.PUNPCKHDQ: return `${v}{let y=${at(S + 1)};${at(D)}=${at(D + 1)};${at(D + 1)}=y;}`;
  }
  // The shifts, by an immediate or by the source's whole quadword: `n`, past any width when that is large.
  const lit = imm >= 0, n = lit ? imm : 'n', W = { [MMX.PSRLW]: 16, [MMX.PSLLW]: 16, [MMX.PSRAW]: 16, [MMX.PSRLD]: 32, [MMX.PSLLD]: 32, [MMX.PSRAD]: 32, [MMX.PSRLQ]: 64, [MMX.PSLLQ]: 64 }[op];
  if (W === undefined) return null;
  const zero = `${at(D)}=0;${at(D + 1)}=0;`, both = (e) => [0, 1].map((k) => `${at(D + k)}=${e(at(D + k))};`).join('');
  const count = lit ? '' : `let n=${at(S + 1)}!==0?64:${at(S)};if(n<0||n>64)n=64;`;
  const over = (js) => (lit ? (n >= W ? zero : js) : `if(n>=${W}){${zero}}else{${js}}`);
  const top = lit ? Math.min(n, W - 1) : `(n>${W - 1}?${W - 1}:n)`;
  let js;
  switch (op) {
    case MMX.PSRLW: js = over(both((x) => `${x}>>>${n}&(65535>>>${n})*65537`)); break;
    case MMX.PSLLW: js = over(both((x) => `${x}<<${n}&(65535<<${n}&65535)*65537`)); break;
    case MMX.PSRAW: js = both((x) => `${x}<<16>>16>>${top}&65535|${x}>>${top}&-65536`); break;
    case MMX.PSRLD: js = over(both((x) => `${x}>>>${n}`)); break;
    case MMX.PSLLD: js = over(both((x) => `${x}<<${n}`)); break;
    case MMX.PSRAD: js = both((x) => `${x}>>${top}`); break;
    default: {
      const [a, b, down] = op === MMX.PSRLQ ? [D, D + 1, true] : [D + 1, D, false], R = down ? '>>>' : '<<', L = down ? '<<' : '>>>';   // bits go from b to a
      const far = `${at(a)}=${at(b)}${R}${lit ? n - 32 : '(n-32)'};${at(b)}=0;`, near = `${at(a)}=${at(a)}${R}${n}|${at(b)}${L}${lit ? 32 - n : '(32-n)'};${at(b)}=${at(b)}${R}${n};`;
      js = lit ? (n > 63 ? zero : n >= 32 ? far : n === 0 ? '' : near) : `if(n>63){${zero}}else if(n>=32){${far}}else if(n!==0){${near}}`;
    }
  }
  return js === '' ? '' : `${v}{${count}${js}}`;
}
