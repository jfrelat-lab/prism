// gate-strings.mjs — strlen, strcpy, strcat, strcmp, strncmp, memcmp, strchr, memchr and the small block copy, which go four bytes at a time, do
// what the byte at a time does.
//
// The reference is each function's definition, written here one byte at a time, over every length to 21, every alignment,
// a difference at every place, bytes above 0x7f, a string that ends where memory ends, and a move that overlaps (strcpy
// of a string onto itself a byte lower is undefined in C and common in old programs).
//
// THE WORK IS COUNTED, not timed: how many single bytes a 200-character string costs.
//
// RED CONTROLS: a word that holds the end taken for a full one, a difference after the end taken for one, the last difference
// of a word taken for the first, a character looked for after the end, a word read past memory, an overlap taken for none.
import { fileURLToPath } from 'node:url';
import { mutating, redAll } from './mutate.mjs';
const red = await mutating();
const { compileProgram } = await import('../src/compile.js');

const SIZE = 8 << 20;
const { M } = compileProgram([{ file: 'x.c', source: 'int main(void) { return 0; }' }], { memory: SIZE });
const { rt } = M, m = M.u8, model = new Uint8Array(m.length);
const BYTE = {
  strlen: (p) => { let n = 0; while (model[p + n]) n++; return n; },
  strcpy: (d, s) => { let i = 0; do model[d + i] = model[s + i]; while (model[s + i++] && i < 300); return d; },
  strcat: (d, s) => { let e = d; while (model[e]) e++; BYTE.strcpy(e, s); return d; },
  strcmp: (a, b) => BYTE.strncmp(a, b, Infinity),
  strncmp: (a, b, n) => { n = n < 0 ? Infinity : n; for (let i = 0; i < n; i++) { const x = model[a + i], y = model[b + i]; if (x !== y) return x < y ? -1 : 1; if (!x) return 0; } return 0; },
  memcmp: (a, b, n) => { for (let i = 0; i < n; i++) { const x = model[a + i], y = model[b + i]; if (x !== y) return x < y ? -1 : 1; } return 0; },
  strchr: (p, c) => { for (c &= 255; ; p++) { if (model[p] === c) return p; if (!model[p]) return 0; } },
  memchr: (p, c, n) => { for (let i = 0; i < n; i++) if (model[p + i] === (c & 255)) return p + i; return 0; },
  memmove: (d, s, n) => { model.copyWithin(d, s, s + n); return d; },
};
const wrong = new Set();
let cases = 0;
const A = 4096, B = 8192, HIGH = m.length;
const put = (at, bytes) => { m.set(bytes, at); model.set(bytes, at); };
const text = (n, seed) => Uint8Array.from({ length: n + 1 }, (_, i) => (i === n ? 0 : 1 + (i * 37 + seed * 101) % 255));
function same(name, ...args) {
  cases++;
  let got, want = BYTE[name](...args);
  try { got = rt[name](...args) | 0; } catch (e) { got = e.message; }
  let ok = got === want;
  for (const [lo, hi] of [[A - 64, A + 320], [B - 64, B + 320], [HIGH - 64, HIGH]]) for (let i = lo; i < hi && ok; i++) ok = m[i] === model[i];
  if (!ok) { wrong.add(name); model.set(m); }
}
for (let n = 0; n <= 21; n++) for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
  const s = text(n, n + a);
  put(A - 32, new Uint8Array(128).fill(0xee)); put(B - 32, new Uint8Array(128).fill(0xdd));
  put(B + b, s); same('strlen', B + b); same('strcpy', A + a, B + b); same('strcmp', A + a, B + b);
  put(A + a, text(5, 3)); same('strcat', A + a, B + b);
  for (let k = 0; k <= n; k++) for (const v of [0, 1, 0x7f, 0x80, 0xff]) {
    put(A + a, s); put(B + b, s); put(B + b + k, [v]);
    same('strcmp', A + a, B + b); same('strcmp', B + b, A + a);
    // what is after the end differs too
    put(B + b + n + 1, [v, 7]); same('strcmp', A + a, B + b); same('strcmp', B + b, A + a);
    if (!a) { same('strchr', B + b, v); same('strchr', B + b, s[k] - 256); for (const c of [0, k, k + 1, n + 3]) { same('memchr', B + b, v, c); same('memchr', B + b, s[k], c); } }
    same('strncmp', A + a, B + b, -1);
    for (const c of [k, k + 1, n + 1]) { same('strncmp', A + a, B + b, c); same('memcmp', A + a, B + b, c); }
  }
  same('memmove', A + a, B + b, n * 4);
}
for (let n = 0; n <= 40; n++) for (let by = -9; by <= 9; by++) { put(A, text(90, n)); same('memmove', A + 20 + by, A + 20, n); if (by <= 0) { put(A + 20, text(n, 5)); same('strcpy', A + 20 + by, A + 20); } }
for (let n = 0; n <= 9; n++) { put(HIGH - n - 1, text(n, 2)); put(A, text(n, 2)); same('strlen', HIGH - n - 1); same('strchr', HIGH - n - 1, 0); same('memchr', HIGH - n - 1, 0, n + 1); same('memchr', HIGH - n - 1, 256 + 300, n + 1); same('strcmp', HIGH - n - 1, A); same('strcmp', A, HIGH - n - 1); same('memcmp', A, HIGH - n - 1, n + 1); same('strcpy', A + 7, HIGH - n - 1); same('strcpy', HIGH - n - 1, A); }

let reads = 0;
const real = M.mod.u8;
const work = (f) => { reads = 0; M.mod.u8 = new Proxy(real, { get: (t, k) => { if (typeof k === 'string' && /^\d+$/.test(k)) reads++; const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; }, set: (t, k, v) => { t[k] = v; return true; } }); try { f(); } finally { M.mod.u8 = real; } return reads; };
put(A, text(200, 1)); put(B, text(200, 1));
const counts = { strlen: work(() => rt.strlen(A)), strcmp: work(() => rt.strcmp(A, B)), strncmp: work(() => rt.strncmp(A, B, 200)), memcmp: work(() => rt.memcmp(A, B, 200)), strcpy: work(() => rt.strcpy(A, B)), strchr: work(() => rt.strchr(A, 0)), memchr: work(() => rt.memchr(A, 0, 201)) };

if (red) { console.log(`wrong: ${[...wrong].join(' ')}`); process.exit(0); }
let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : 'FAIL '} ${what}`); };
check(cases > 5000 && !wrong.size, `${cases} calls do what the byte at a time does${wrong.size ? `, but for ${[...wrong].join(' ')}` : ''}`);
for (const [n, k] of Object.entries(counts)) check(k <= 8, `${n} of 200 characters reads ${k} single bytes (8 at most)`);
const file = '/src/runtime/runtime.js';
for (const { title, seen, why } of await redAll(fileURLToPath(import.meta.url), [
  { title: 'the word that holds the end taken for a full one', file, change: ['const ends = (x) => ((x - 0x01010101) & ~x & 0x80808080) !== 0;', 'const ends = (x) => x === 0;'] },
  { title: 'a difference after the end taken for one', file, change: ['e !== 0 && lowest(e) < at ? 0 : ', ''] },
  { title: 'the last difference of a word taken for the first', file, change: ['(31 - Math.clz32(x & -x)) & 24', '(31 - Math.clz32(x)) & 24'] },
  { title: 'a character looked for after the end', file, change: ['if (ends(x) || ends(x ^ all)) break;', 'if (ends(x ^ all)) break;'] },
  { title: 'a word read past the end of memory', file, change: ['const words = (a, b) => u8().length - 4 - (a > b ? a : b);', 'const words = (a, b) => u8().length;'] },
  { title: 'an overlap taken for none', file, change: ['n <= 64 && (dst <= src || dst >= src + n)', 'n <= 64'] },
])) check(!!seen?.[0], `red with ${title}: ${why.slice(0, 160)}`);
console.log(`gate-strings: ${bad ? `${bad} FAILED` : 'ok'}`);
process.exit(bad ? 1 : 0);
