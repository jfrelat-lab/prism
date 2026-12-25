// mmx-emit.js — the MMX instructions as JavaScript on 32-bit halves, emitted in place by src/asm/msvc.js.
//
// A register is two int32 cells of the machine's file (`$q` is M.x86.i32), and an entry here gives the two halves of
// the result from the operands': (a, b) the destination's low and high, (c, d) the source's. An instruction was a
// call into msvc-rt.js that read and wrote lanes through byte and word views; a lane loop of sixty instructions is
// past what V8 inlines into one function, and a 32-bit read of cells just written as bytes waits for them.
//
// `sb`, `ub`, `sw`, `uw` (msvc-rt.js) clamp a number to a signed or unsigned byte or word.

const lo = (v) => `(${v}<<16>>16)`, hi = (v) => `(${v}>>16)`, ulo = (v) => `(${v}&65535)`, uhi = (v) => `(${v}>>>16)`;
/** Both halves, each from its own pair. */
const each = (f) => (a, b, c, d) => [f(a, c), f(b, d)];
const word = (l, h) => `(${l})&65535|(${h})<<16`;
const words = (f) => each((x, y) => word(f(lo(x), lo(y)), f(hi(x), hi(y))));
const uwords = (f) => each((x, y) => word(f(ulo(x), ulo(y)), f(uhi(x), uhi(y))));
const byte = (v, k, signed) => (signed ? (k === 3 ? `(${v}>>24)` : `(${v}<<${24 - 8 * k}>>24)`) : k === 0 ? `(${v}&255)` : k === 3 ? `(${v}>>>24)` : `(${v}>>>${8 * k}&255)`);
const bytes = (f, signed = false) => each((x, y) => [0, 1, 2, 3].map((k) => { const v = `(${f(byte(x, k, signed), byte(y, k, signed))})`; return k === 3 ? `${v}<<24` : k ? `(${v}&255)<<${8 * k}` : `${v}&255`; }).join('|'));
const call = (f, op) => (x, y) => `$x.${f}(${x}${op}${y})`;
const min = (x, y) => `${x}<${y}?${x}:${y}`, max = (x, y) => `${x}>${y}?${x}:${y}`;
const test = (op) => (x, y) => `${x}${op}${y}?-1:0`;
const unpackBytes = (x, y) => [`(${x}&255)|(${y}&255)<<8|(${x}&65280)<<8|(${y}&65280)<<16`, `(${x}>>>16&255)|(${y}>>>8&65280)|(${x}>>>8&16711680)|(${y}&-16777216)`];
const unpackWords = (x, y) => [`(${x}&65535)|${y}<<16`, `${x}>>>16|(${y}&-65536)`];
const packBytes = (f) => (a, b, c, d) => [[a, b], [c, d]].map(([x, y]) => `$x.${f}(${lo(x)})&255|($x.${f}(${hi(x)})&255)<<8|($x.${f}(${lo(y)})&255)<<16|$x.${f}(${hi(y)})<<24`);

/** name -> (a, b, c, d) => [low, high]. */
export const MMX_EMIT = {
  movq: (a, b, c, d) => [c, d],
  pand: each((x, y) => `${x}&${y}`), por: each((x, y) => `${x}|${y}`), pxor: each((x, y) => `${x}^${y}`), pandn: each((x, y) => `~${x}&${y}`),
  // The lanes of a sum that carry into no other: bytes without their top bits, which an exclusive or puts back.
  paddb: each((x, y) => `(${x}&2139062143)+(${y}&2139062143)^(${x}^${y})&-2139062144`),
  psubb: each((x, y) => `(${x}|-2139062144)-(${y}&2139062143)^(${x}^~${y})&-2139062144`),
  paddw: each((x, y) => `${x}+${y}&65535|(${x}&-65536)+(${y}&-65536)`), psubw: each((x, y) => `${x}-${y}&65535|(${x}&-65536)-(${y}&-65536)`),
  paddd: each((x, y) => `${x}+${y}|0`), psubd: each((x, y) => `${x}-${y}|0`),
  paddsb: bytes(call('sb', '+'), true), psubsb: bytes(call('sb', '-'), true), paddusb: bytes(call('ub', '+')), psubusb: bytes(call('ub', '-')),
  paddsw: words(call('sw', '+')), psubsw: words(call('sw', '-')), paddusw: uwords(call('uw', '+')), psubusw: uwords(call('uw', '-')),
  pmullw: each((x, y) => word(`Math.imul(${x},${y})`, `Math.imul(${hi(x)},${hi(y)})`)),
  pmulhw: each((x, y) => `Math.imul(${lo(x)},${lo(y)})>>>16|Math.imul(${hi(x)},${hi(y)})&-65536`),
  pmulhuw: each((x, y) => `Math.imul(${ulo(x)},${ulo(y)})>>>16|Math.imul(${uhi(x)},${uhi(y)})&-65536`),
  pmaddwd: each((x, y) => `Math.imul(${lo(x)},${lo(y)})+Math.imul(${hi(x)},${hi(y)})|0`),
  pcmpeqb: bytes(test('===')), pcmpgtb: bytes(test('>'), true), pcmpeqw: words(test('===')), pcmpgtw: words(test('>')), pcmpeqd: each(test('===')), pcmpgtd: each(test('>')),
  pminsw: words(min), pmaxsw: words(max), pminub: bytes(min), pmaxub: bytes(max),
  pavgb: bytes((x, y) => `${x}+${y}+1>>1`), pavgw: uwords((x, y) => `${x}+${y}+1>>1`),
  punpcklbw: (a, b, c) => unpackBytes(a, c), punpckhbw: (a, b, c, d) => unpackBytes(b, d),
  punpcklwd: (a, b, c) => unpackWords(a, c), punpckhwd: (a, b, c, d) => unpackWords(b, d),
  punpckldq: (a, b, c) => [a, c], punpckhdq: (a, b, c, d) => [b, d],
  // The destination's lanes fill the low half and the source's the high one.
  packsswb: packBytes('sb'), packuswb: packBytes('ub'),
  packssdw: (a, b, c, d) => [word(`$x.sw(${a})`, `$x.sw(${b})`), word(`$x.sw(${c})`, `$x.sw(${d})`)],
};

const same = (f) => (a, b, n) => [f(a, n), f(b, n)];
/** The shifts by an immediate: name -> (a, b, n) => [low, high]. A count past the lane leaves zeros, or the sign. */
export const MMX_SHIFT_EMIT = {
  psllw: same((x, n) => (n > 15 ? '0' : `${x}<<${n}&65535|(${x}&-65536)<<${n}`)),
  psrlw: same((x, n) => (n > 15 ? '0' : `(${x}&65535)>>>${n}|${x}>>>16>>>${n}<<16`)),
  psraw: same((x, n) => word(`${lo(x)}>>${Math.min(n, 15)}`, `${x}>>16>>${Math.min(n, 15)}`)),
  pslld: same((x, n) => (n > 31 ? '0' : `${x}<<${n}`)), psrld: same((x, n) => (n > 31 ? '0' : `${x}>>>${n}`)), psrad: same((x, n) => `${x}>>${Math.min(n, 31)}`),
  psllq: (a, b, n) => (n > 63 ? ['0', '0'] : n > 31 ? ['0', `${a}<<${n - 32}`] : n ? [`${a}<<${n}`, `${b}<<${n}|${a}>>>${32 - n}`] : [a, b]),
  psrlq: (a, b, n) => (n > 63 ? ['0', '0'] : n > 31 ? [`${b}>>>${n - 32}`, '0'] : n ? [`${a}>>>${n}|${b}<<${32 - n}`, `${b}>>>${n}`] : [a, b]),
};
/** PSHUFW: the source's words picked by the immediate. */
export const pshufw = (c, d, imm) => {
  const pick = (k) => { const w = (imm >> (2 * k)) & 3, v = w & 2 ? d : c; return w & 1 ? uhi(v) : v; };
  return [word(pick(0), pick(1)), word(pick(2), pick(3))];
};
