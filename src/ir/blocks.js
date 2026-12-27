// blocks.js — a pass: a block of a size known here is moved or cleared by loads and stores, not by a call.
//
// What it takes, up to 64 bytes: a record assigned or passed, `memcpy` and `memmove` of a constant size, `memset` to
// zero of a constant size when its value is not used, and `strcpy` of a string literal, whose length is known. gcc and
// clang do the same. TurboFan inlines neither M.copy's loop, whose count it does not know, nor the copyWithin
// and fill builtins: 11 to 18 ns for 48 bytes, against 2 to 6.
//
// The printer writes `$c<n>(dst, src)` and `$z<n>(dst)`, small functions V8 puts in place of their calls. A copy reads
// its whole source before it writes, so an overlap is a memmove's. By words of 32 bits, never of 64: a float64 read and
// written back may lose the bits of a NaN, and two int32 cost the same.
//
// A `memcpy` that is a copy node is one the later passes know: `memcpy(&bits, &f, 4)` leaves both where scalars finds them.
//
// WHAT IT TAKES FOR GRANTED: that a string literal is as long as the program was compiled with. One made longer as it runs
// would be cut.
//
// Not where an address may be a device's (a memory map, the EGA's window), nor in real mode, whose pointers are not addresses.

const MOST = 64;
const WORD = new Set(['i32', 'u32', 'p32']);
/** `n` without what leaves a 32-bit value as it is. */
const bare = (n) => (n.op === 'ea' || n.op === 'paren' || n.op === 'same' || (n.op === 'conv' && WORD.has(n.ty) && WORD.has(n.from)) ? bare(n.x) : n);
const number = (n) => { const c = bare(n); return c.op === 'const' ? Number(c.v) : NaN; };
const size = (n) => { const v = number(n); return v > 0 && v <= MOST ? v : 0; };
const literal = (n) => { const g = bare(n); return g.op === 'gaddr' && g.sym === 'str' ? g.a : null; };

export function blocks(f, { paged, window, dos16, image } = {}) {
  if (paged || window || dos16) return 0;
  f.blocks = 1;
  let taken = 0;
  /** The size of what a call copies, 0 when it is none of these. */
  const copied = (n) => {
    if (n.op !== 'call' || n.k !== 'rt') return 0;
    if (n.f === 'memcpy' || n.f === 'memmove') return n.a.length === 3 ? size(n.a[2]) : 0;
    if (n.f !== 'strcpy' || n.a.length !== 2) return 0;
    const at = literal(n.a[1]);
    if (at === null) return 0;
    const u8 = image();
    let end = at;
    while (end - at < MOST && u8[end]) end++;
    return end - at < MOST ? end - at + 1 : 0;
  };
  const walk = (n) => {
    if (n === null || typeof n !== 'object') return n;
    for (const k in n) if (typeof n[k] === 'object') n[k] = walk(n[k]);
    const c = copied(n);
    if (c) { taken++; return { op: 'copyv', ty: n.ty, dst: n.a[0], src: n.a[1], n: c }; }
    if (n.s === 'drop') {
      const x = n.x;
      if (x.op === 'copyv') return { s: 'copy', dst: x.dst, src: x.src, n: x.n };
      if (x.op === 'call' && x.k === 'rt' && x.f === 'memset' && x.a.length === 3 && size(x.a[2]) && number(x.a[1]) === 0) {
        taken++;
        return { s: 'zero', dst: x.a[0], n: size(x.a[2]) };
      }
    }
    return n;
  };
  walk(f.spills); walk(f.body);
  return taken;
}

/** The functions a module's copies (`c<n>`) and clearings (`z<n>`) call. */
export function linkBlocks(used) {
  return [...used].sort().map((name) => {
    const n = +name.slice(1), parts = [];
    for (let at = 0; at < n;) { const w = n - at >= 4 ? 4 : n - at >= 2 ? 2 : 1; parts.push([at, w]); at += w; }
    const to = (at) => (at ? `d+${at}` : 'd'), from = (at) => (at ? `s+${at}` : 's');
    if (name[0] === 'z') return `function $${name}(d){${parts.map(([at, w]) => `D.setInt${w * 8}(${to(at)},0,1);`).join('')}}\n`;
    return `function $${name}(d,s){const ${parts.map(([at, w], i) => `x${i}=D.getInt${w * 8}(${from(at)},1)`).join(',')};`
      + `${parts.map(([at, w], i) => `D.setInt${w * 8}(${to(at)},x${i},1);`).join('')}return d;}\n`;
  }).join('');
}
