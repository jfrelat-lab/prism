// gate-ir-passes.mjs — a pass over the IR leaves every program computing what it computed.
//
//   node tools/gate-ir-passes.mjs
//
// THE CLAIMS, for each pass (src/ir/index.js PASSES)
//   1. tests/ir/<case>.c (loops.c and objects.c are two more for `reuse`) prints what gcc -m32 -msse2 -mfpmath=sse prints, with the pass and without it.
//   2. What the pass took for granted holds as the program runs: under `<pass>-check` it asserts instead.
//   3. It does its work: one emitted function holds the number of operations written below, not the number
//      it holds without the pass. Work is counted, not timed.
// RED CONTROLS: a claim of the pass made too wide, one at a time, in a child process (mutate.mjs). Each is seen by an
// assertion or by the output.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutating, redAll } from './mutate.mjs';

const SELF = fileURLToPath(import.meta.url), ROOT = dirname(dirname(SELF));
const red = await mutating();
const { compileProgram, builtinHeaderResolver } = await import('../src/compile.js');
const { reference } = await import('./ref-cache.mjs');

/*
 * What calls a function in 64 bits without being its own program's direct call: a unit that declares it otherwise, and
 * what replaces it from outside, which has to see the calls and to reach the body it replaced. Returns what went wrong.
 */
function crossings(passes) {
  const files = {
    'use.c': '#include <stdio.h>\nextern long long twice(long long, int);\nunsigned long long half();\nstatic long long sum(long long a, long long b) { int i; for (i = 0; i < 2; i++) a += b; return a; }\n'
      + 'int main(void) { printf("%lld %llx\\n", twice(-5000000000LL, 3), half(0xf000000000000001ULL, 1)); printf("%lld\\n", sum(1LL << 40, -3)); return 0; }\n',
    'def.c': 'unsigned long long twice(unsigned long long a, int n) { while (n--) a *= 2; return a; }\nunsigned long long half(unsigned long long a, int n) { while (n--) a /= 2; return a; }\n',
  };
  const want = String(reference(files, 'gcc -w -O0 -o t use.c def.c && ./t').stdout);
  const make = () => compileProgram(Object.entries(files).map(([file, source]) => ({ file, source })), { resolve: builtinHeaderResolver(), memory: 16 << 20, ir: { passes } });
  const wrong = [];
  try {
    if (make().run(['t']).stdout !== want) wrong.push('declared_otherwise');
    const p = make(); let calls = 0;
    for (const name of ['half', 'use$sum']) { const was = p.F[name]; p.F[name] = (...a) => { calls++; return was(...a); }; }
    if (p.run(['t']).stdout !== want) wrong.push('replaced');
    if (calls !== 2) wrong.push(`replaced_seen_${calls}_times`);
  } catch (e) { wrong.push(`crossings_threw:${e.message.replace(/\s+/g, '_').slice(0, 60)}`); }
  return wrong;
}

const CASES = {
  conversions: { passes: ['conversions'], fn: 'step', what: /Math\.fround\(/g, without: 48, with: 17 },
  // a CRC a bit at a time: what a short is cut to is known, but for the counter and what the caller gives
  bits: { passes: ['conversions'], file: 'conversions', fn: 'step', what: /&\(?(?:255|65535)\)/g, without: 13, with: 4 },
  reuse: { passes: ['reuse'], fn: 'step', what: /D\.getFloat32\(/g, without: 8, with: 2 },
  // a sum in memory, read and written at every turn: read no more
  loops: { passes: ['inline', 'reuse'], file: 'reuse', fn: 'rows', what: /D\.getFloat64\(/g, without: 2, with: 1 },
  // where the address is read in the loop: once, for the turn that finds another one
  remembered: { passes: ['inline', 'conversions', 'reuse'], file: 'reuse', source: 'loops', fn: 'sum_into', what: /===\(*_h\d/g, without: 0, with: 1 },
  // j and k swapped or summed in a loop: two globals told apart by their addresses, read once. (turn(), e[j] = e[k]...,
  // gains nothing: a store to e at a subscript not known may be j, k or l on the machine.)
  objects: { passes: ['inline', 'reuse'], file: 'reuse', fn: 'swaps', what: /D\.getInt32\(/g, without: 6, with: 2 },
  // k = 1 or 0, asked at once, and again for the result
  joins: { passes: ['inline', 'reuse'], file: 'reuse', source: 'objects', fn: 'choose', what: /D\.getInt32\(/g, without: 5, with: 0 },
  // c[i*n + j] += a[i*n + m] * b[m*n + j]: the sum is not read back
  subscripts: { passes: ['reuse'], file: 'reuse', source: 'objects', fn: 'product', what: /D\.getInt32\(/g, without: 1, with: 0 },
  // four lanes added and handed back, twice: no loop, and the record in no memory
  unroll: { passes: ['unroll', 'inline', 'scalars'], fn: 'lanes', what: /for\(|D\.[gs]et|M\.copy|M\.sp|k\$sum/g, without: 21, with: 0 },
  // 16-bit lanes of 32-bit words, made, crossed, multiplied and added
  lanes: { passes: ['unroll', 'inline', 'scalars'], file: 'scalars', source: 'lanes', fn: 'mix', what: /D\.[gs]et|M\.copy|M\.sp/g, without: 15, with: 0 },
  late: { passes: ['unroll', 'inline', 'scalars'], file: 'scalars', source: 'lanes', fn: 'late', what: /D\.[gs]et|M\.sp/g, without: 17, with: 0 },
  unread: { passes: ['unroll', 'inline', 'scalars'], file: 'scalars', source: 'lanes', fn: 'unread', what: /D\.[gs]et|M\.sp/g, without: 11, with: 0 },
  inline: { passes: ['inline'], fn: 'outer', what: /inline\$\w+\(/g, without: 3, with: 1 },   // its own name is one
  // z = z*z + c on records passed and returned by value: nothing left in memory
  scalars: { passes: ['inline', 'scalars'], fn: 'escape', what: /D\.[gs]et|M\.copy|M\.sp/g, without: 10, with: 0 },
  // two 64-bit parameters, one 64-bit result, four calls of the same kind
  halves: { passes: ['halves'], fn: 'nest', what: /BigInt/g, without: 37, with: 0, also: crossings },
  // a record assigned, memcpy, memset, strcpy of a literal, a float read as its bits: no call is left
  blocks: { passes: ['blocks'], fn: 'step', what: /M\.copy|M\.zero|M\.rt\.\w+/g, without: 5, with: 0 },
  // fields set twice, a global stored twice, a byte under the word stored next: those stores are not made
  stores: { passes: ['stores'], fn: 'fill', what: /D\.set\w+\(/g, without: 5, with: 3 },
  // a digit, a letter, a capital: one comparison each instead of two
  ranges: { passes: ['ranges'], fn: 'step', what: /[<>]=?\(/g, without: 6, with: 3 },
  // a switch of four constants, four equalities, three together: no case is left, and one comparison for each
  tables: { passes: ['tables'], fn: 'step', what: /case |[!=]==\(\(*(?:32|9|10|13|12[012])\b/g, without: 11, with: 0 },
  volatile: { passes: ['inline', 'scalars'], file: 'scalars', source: 'scalars', fn: 'seen_twice', what: /D\.[gs]et/g, without: 5, with: 5 },
  // a function with branches called for each pixel: in place of the call in the loop, a call where it is called once
  loopcall: { passes: ['inline'], file: 'inline', fn: 'column', what: /shade\(/g, without: 1, with: 0, counted: true },
  loopless: { passes: ['inline'], file: 'inline', source: 'loopcall', fn: 'once', what: /shade\(/g, without: 1, with: 1, counted: true },
};
const RED = {
  bits: {
    'an `or` taken for its larger side': ['int(0, bits(Math.max(a.hi, b.hi)))', 'int(0, Math.max(a.hi, b.hi))'],
    'signs left out of an `or`': ['return plain ?', 'return true ?'],
    'a sum taken for its larger side': ['whole(a.lo + b.lo, a.hi + b.hi)', 'whole(Math.min(a.lo, b.lo), Math.max(a.hi, b.hi))'],
    'a difference taken end by end': ['whole(a.lo - b.hi, a.hi - b.lo)', 'whole(a.lo - b.lo, a.hi - b.hi)'],
    'a sum that wraps taken for one that does not': ['(lo >= INT32.lo && hi <= INT32.hi ? int(lo, hi) : INT32), plain', 'int(Math.max(lo, INT32.lo) / 65536 | 0, Math.min(hi, INT32.hi) / 65536 | 0), plain'],
    'a remainder taken for a positive one': ['a.lo < 0 ? 1 - b.hi : 0', '0'],
    'an unsigned remainder taken for a signed one': ['signed ? INT32 : int(0, INT32.hi)', 'INT32'],
    'a remainder by what may be 0 or less': ['b.lo > 0 && within', 'within'],
    'a shift to the left taken for its operand': ['a.hi * 2 ** b.lo) : null', 'a.hi) : null'],
    'a shift to the right one too far': ['Math.floor(a.hi / 2 ** b.lo)', 'Math.floor(a.hi / 2 ** (b.lo + 1))'],
    'a parameter not cut on entry': ['f.spills = [...entry, ...f.spills];', ''],
  },
  reuse: {
    'a store elsewhere taken to miss': ['!apart(own(x.at, x.size), own(at, size))', 'false'],
    'a store over a part taken to miss': ['at.n < x.at.n + x.size', 'at.n === x.at.n'],
    'a store beside, one byte short': ['x.at.n < at.n + size', 'x.at.n < at.n + size - 1'],
    'facts kept over a call': ["if (n.k !== 'math' && n.k !== 'mathf') called();", ''],
    'facts kept when a base moves': ['if (x.at.vars.includes(v)) facts.delete(k);', ';'],
    'an address kept when its base moves': ['if (k === v || x.vars.includes(v)) alias.delete(k);', ';'],
    'facts of one way kept where two meet': ['      else a.facts.delete(k);\n', ''],
    'facts kept at a label': ["case 'labelled': if (s.loop) forget();", "case 'labelled':"],
    'facts kept at a case': ["fresh(s.items); return;\n      case 'labelled'", "for (const x of s.items) if (x.k !== 'case') stmt(x); return;\n      case 'labelled'"],
    'facts kept over a block copy': ['      default: forget();\n    }\n  };\n  const fresh', '      default:\n    }\n  };\n  const fresh'],
    'a 64-bit store that is not seen': ['if (is64(n.ty)) { if (acts(n)) forget(); return n; }', 'if (is64(n.ty)) return n;'],
  },
  stores: {
    'a load at an address not known taken to read nothing': ['!at || (at.b === p.at.b', 'false && (at.b === p.at.b'],
    'a call taken to read nothing': ["if (!PURE.has(n.op)) { all(); return; }", "if (!PURE.has(n.op)) { for (const a of n.a ?? []) scan(a); return; }"],
    'a place of another base taken apart': [": !((at.b === '' && p.at.b === '_fp')", ": false && !((at.b === '' && p.at.b === '_fp')"],
    'a cover one byte short': ['p.at.n + p.size <= w.n + size', 'p.at.n + p.size <= w.n + size + 1'],
    'an address kept when its variable changes': ['const changed = (v) => { pending', 'const changed = (v) => { return; pending'],
    'a store inside an expression (a way of ?:) taken to cover': ["else if (s.s === 'drop') scan(s.x); else all(); scan(n.v); return; }", "else if (s.s === 'drop') scan(s.x); else if (s.s === 'store') steps([s]); else all(); scan(n.v); return; }"],
  },
  loops: {
    'an entry fact kept whatever the loop does': ['if (!x) live[i].dead = lost = true;', 'if (!x) facts.set(h.k, h.head);'],
    'a value that moves taken for one that stays': ['live[i].moves = lost = true;', ';'],
    'a carried value not passed on': ['if (last.length) s.body.push', 'if (false) s.body.push'],
    'a carried value not passed on by a continue': ["if (n.length) list.splice(i++, 0, { k: 'do', s: n });", ''],
    'a carried value not set before the loop': ["before.push({ s: 'set', v: mine", "[].push({ s: 'set', v: mine"],
    'a step that stores taken for quiet': ['!(s.step && touches(s.step))', 'true'],
  },
  objects: {
    'an address of no known object taken for another': ['!!a && !!b && a.fp !== b.fp', '!a || !b || a.fp !== b.fp'],
  },
  subscripts: {
    'a subscript kept when what it is made of changes': ['vars: p.flatMap((x) => x.vars)', 'vars: []'],
    'a distance counted the wrong way': ["n.o === '+' ? a.n + c.n : a.n - c.n", 'a.n + c.n'],
    'a shift taken for the other one': ['made(`${n.op} ${n.ty}`, n.a, n.b)', 'made(n.op, n.a, n.b)'],
    'two operations taken for one': ['return made(n.o, n.a, n.b);', "return made('', n.a, n.b);"],
    'a narrowed number taken for the whole one': ["made(`${n.ty}<${n.from}`, n.x)", 'place(n.x)'],
    'a subscript described however long that is': ['b.length > 200', 'false'],
    'an unknown place in an object taken for its start': ['b: `?${ids++}`', "b: '?'"],
  },
  joins: {
    'the value of the first way only': ['for (const [end, y] of x.ways) end.push', 'for (const [end, y] of x.ways.slice(0, 1)) end.push'],
    'a way that has left taken to meet': ['if (a.gone || b.gone) { be(a.gone ? b : a); return; }', ''],
    'a value known one way only taken for both': ['if (ends && y && y.ty === x.ty)', 'if (ends && y?.ty !== 0)'],
  },
  remembered: {
    'a second place that writes': ['writers(s) === 1', 'true'],
    'an address kept from the loop before': ["x: { op: 'const', ty: 'i32', v: '-1' }", "x: get(last, 'p32')"],
    'another address taken for the last': ["o: '==', of: 'i32', a: { op: 'tee'", "o: '>=', of: 'i32', a: { op: 'tee'"],
  },
  inline: {
    'arguments given to the wrong parameters': ['v: name.get(t.params[i].v), x })', 'v: name.get(t.params.at(-1 - i).v), x })'],
    'a frame shared with the caller': ['Math.ceil(f.frame.size / align) * align', '0'],
    'steps left out': ['...mine(t.steps)];', '];'],
    'one copy of its variables for all': ['const to = `_t${f.tmps++}`', 'const to = v'],
  },
  loopcall: {
    'a branch left out': ["out.push({ s: 'if', c: s.c, a: one(a), b: one(b) });", "out.push({ s: 'if', c: s.c, a: one(a), b: one([]) });"],
    'the branches swapped': ["out.push({ s: 'if', c: s.c, a: one(a), b: one(b) });", "out.push({ s: 'if', c: s.c, a: one(b), b: one(a) });"],
    'a loop not seen as one': ['const deeper = inLoop || LOOPS.has(n.k);', 'const deeper = inLoop;'],
  },
  loopless: {
    'a branching copy put where the call is not repeated': ['(t.loopOnly && !inLoop) || ', ''],
  },
  scalars: {
    'an address passed on not seen': ['if (k !== null) { escapes(k); beside(n); return; }', 'if (k !== null) { beside(n); return; }'],
    'an address put in a variable set twice not seen': ["else if (n.op === 'tee' && !defs.get(n.v) && !unread(n.v)) see(n.x);", ''],
    'one object read as two types': ['if (isF(was.ty) !== isF(ty)) spoil(o);', 'if (false) spoil(o);'],
    'parts that overlap': ['if (over.length) {', 'if (false) {'],
    'a store not cut to its width': ["x: conv(p.ty, s.ty, x) }];\n    }", "x }];\n    }"],
    'a copy with holes': ['part(o, k, size, `i${size * 8}`);', ''],
    'an unsigned part read as it was stored': ["const s = effects(n.addr), v = p.ty === n.ty ?", "const s = effects(n.addr), v = true ?"],
    'a bit-field store not seen': ["if (j !== null) escapes(j); return; }", 'return; }'],
  },
  late: {
    'a declaration taken for a use of the address': ["n.x?.op === 'const' && gone.has(n.v)) return;", "n.x?.op === 'const' && false) return;"],
  },
  lanes: {
    'a float over an integer taken for one': ['over.some(([, p]) => isF(p.ty)) || isF(ty) || ', ''],
    'a value over two words taken to be in one': [' || k + size > w + 4', ''],
    'the upper half read for the lower': ["a: get(p.v, 'i32'), b: num(up) }", "a: get(p.v, 'i32'), b: num(16 - up) }"],
    'a part read as the word it is in': ['if (p.size !== SIZE[n.ty]) {', 'if (false) {'],
    'the rest of the word lost': ['b: num(~(mask << up))', 'b: num(0)'],
    'a byte put in without being cut': ["o: '&', a: conv('i32', ty, x), b: num(mask) }", "o: '|', a: conv('i32', ty, x), b: num(0) }"],
  },
  unroll: {
    'one turn too few': ['if (!on) return { at, end: v };', 'if (!on) return { at: at.slice(1), end: v };'],
    'the counter not left at its end': ['v: k, x: num(', 'v: `${k}$end`, x: num('],
    'a counter the body moves': ['if (n.v === k) ok = false;', ''],
    'a way out taken for a step': ['if (n.k && !n.op && (!PLAIN.has(n.k) || n.mark)) { ok = false; return; }', "if (n.k === 'break' || n.k === 'continue' || n.k === 'ret') return;"],
    'a start that is not a number': ["if (s?.k === 'let') return s.v === k ? value(s.x) : null;", "if (s?.k === 'let') return s.v === k ? value(s.x) ?? 0 : null;"],
    'an unsigned counter compared as a signed one': ['HOLDS[n.o](wrap(n.of, a), wrap(n.of, b))', 'HOLDS[n.o](a | 0, b | 0)'],
    'a value from the turn before taken for a new one': ["how === 'let' ||", "true || how === 'let' ||"],
    'the subscript of the first turn for all': ['(v === k ? at : null)); if', '(v === k ? t.at[0] : null)); if'],
  },
  volatile: {
    'a volatile object': ['else if (vol || !SIZE[ty]) spoil(o);', 'else if (!SIZE[ty]) spoil(o);'],
  },
  blocks: {
    'a word written before the next is read': ["`x${i}=D.getInt${w * 8}(${from(at)},1)`).join(',')};`", "`x${i}=D.getInt${w * 8}(${from(at)},1);D.setInt${w * 8}(${to(at)},x${i},1)`).join(',').replace(/;D/g, ',_$&').replace(/,_;D/g, ';D').replace(/\\),x/g, ');const x')};`"],
    'the last bytes left out': ['for (let at = 0; at < n;)', 'for (let at = 0; at < (n & ~3 || n);)'],
    'a literal without its end': ['end - at + 1 : 0', 'end - at || 1 : 0'],
    'a literal cut at the most a block may be': ['return end - at < MOST ?', 'return end - at <= MOST ?'],
    'a clearing by a value that is not zero': ['number(x.a[1]) === 0', 'number(x.a[1]) >= 0'],
    'the destination taken for the source': ['dst: n.a[0], src: n.a[1]', 'dst: n.a[1], src: n.a[0]'],
  },
  ranges: {
    'two variables taken for one': ['p.key !== q.key', 'false'],
    'a value changed in between': ['!read(q.x)', 'false'],
    'an end left out taken for one kept': ['lo: strict ? v + 1 : v', 'lo: v'],
    'an end kept taken for one left out': ['hi: strict ? v - 1 : v', 'hi: v - 1'],
    'what `or` leaves out taken with its ends': ['hi: strict ? v : v - 1', 'hi: v'],
    'the other end of what `or` leaves out': ['lo: strict ? v : v + 1', 'lo: v'],
    'an empty range taken for the numbers around it': [' || lo > hi', ''],
    'an unsigned end taken for a signed one': ['Number(c.v) >>> 0', 'Number(c.v) | 0'],
    'a constant on the left read as one on the right': ['[b, a, FLIP[o]]', '[b, a, o]'],
    'the condition before the two forgotten': ['far ? { ...n, a: n.a.a, b: m } : m', 'm'],
  },
  tables: {
    'a table read one past its end': ['x: s.d }, lo) }, n - 1)', 'x: s.d }, lo) }, n)'],
    'a hole taken for the number beside it': ["e && e !== 'none' ? e : other", "e && e !== 'none' ? e : first"],
    'a hole with no answer looked up': ["other === 'none' ? holes :", "other === 'none' ? false :"],
    'a case that does nothing given the default': ['keys.length > known.length && !next', 'false'],
    'the return after the switch taken for a default that is there': ["if (other === 'none' && first.ret)", 'if (first.ret)'],
    'an arm that runs into the next': ["if (next.k !== 'break' || next.label) return null;", 'if (next.k !== \'break\') i--;'],
    'two variables taken for one': ['a.v !== first.v || ', ''],
    'the sign of zero lost': ["Object.is(v, -0) ? '-0' : String(v)", 'String(v)'],
    'a float not rounded': ["n.ty === 'f32' ? Math.fround(Number(n.v)) : Number(n.v)", 'Number(n.v)'],
    'a narrowed constant kept whole': ['u8: (v) => v & 255', 'u8: (v) => v'],
    'every table one of integers': ['String(v | 0) === v', 'true'],
    'one table for all': ['if (!used.has(text))', 'if (!used.size)'],
    'a mask of 34 bits': ['c - lo < 32', 'c - lo < 34'],
    'numbers outside the mask taken for those in it': ["span, any ? '<=' : '>')", "0xffffffff, any ? '<=' : '>')"],
    'the equalities no mask holds left out': ['for (const c of left) out.push', 'for (const c of []) out.push'],
    'a variable changed in between': ['|| !read(e.x)', ''],
    'another variable in the chain taken for the same': ['e.key !== run[0].key', 'false'],
    'a value set twice': ['x = again(run[0].x);', ''],
  },
  halves: {
    'a parameter\'s halves the wrong way round': ["(sig[i] === '_' ? [p] : [p, high(p)])", "(sig[i] === '_' ? [p] : [high(p), p])"],
    'a result put together without its high half': ["big(call, '$h64', ret)", "big(call, '0', ret)"],
    'an entry nobody defined left out': ['filter(([js]) => !defined.has(js))', 'filter(() => false)'],
    'an entry of the caller\'s signature given the wrong halves': ["big(p, high(p), sig[i])", 'big(high(p), p, sig[i])'],
    'a function replaced for some of its callers': ["own.get(name) ?? ''", "''"],
    'a function found by address called with BigInts taken for halves': ['f.$${sig}??$as64', 'f??$as64'],
    'the body reached through the entry that was replaced': ['const call = `${body}(${params.flatMap', 'const call = `${entry(name, sig)}(${params.flatMap'],
  },
  conversions: {
    'an unsigned int made from a float taken for an int': ['UNSIGNED.has(ty) ? UINT32 : INT32', 'INT32'],
    'a logical shift taken for an int': ["?? (n.ty === 'i32' ? INT32 : UINT32)", '?? INT32'],
    'an unsigned char taken for a signed one': ['u8: int(0, 255)', 'u8: int(-128, 127)'],
    'a choice taken for its first half': ['join(kind(n.a), kind(n.b))', 'kind(n.a)'],
    'a variable taken for the first value it is given': ['k = first ? e : join(k, e); first = false; if (!k) break;', 'k = e; break;'],
    'a mask taken for its operand': ['return int(0, b.hi);', 'return int(0, b.hi >> 1);'],
    'a float parameter not rounded on entry': ['f.spills = [...entry, ...f.spills];', ''],
  },
};

let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : 'FAIL '} ${what}`); };
const wrong = [], controls = [];
for (const [name, { passes: used, file: pass = name, source: from = name, fn, what, also, counted, ...counts }] of Object.entries(CASES)) {
  const checked = used.map((p) => (['inline', 'unroll', 'blocks', 'ranges', 'tables', 'halves'].includes(p) ? p : `${p}-check`));
  const file = `${from}.c`, source = readFileSync(join(ROOT, 'tests/ir', file), 'utf8');
  const want = String(reference({ [file]: source }, `gcc -w -O0 -msse2 -mfpmath=sse -o t ${file} && ./t`).stdout).trim().split('\n');
  const build = (passes) => compileProgram([{ file, source }], { resolve: builtinHeaderResolver(), memory: 16 << 20, ir: { passes } });
  const differs = (passes) => {
    let got;
    try { got = build(passes).run([from]).stdout.trim().split('\n'); } catch (e) { return [`threw:${e.message.replace(/\s+/g, '_').slice(0, 90)}`]; }
    return want.flatMap((l, i) => (l === got[i] ? [] : [l.split(' ')[0]]));
  };
  const step = (passes) => build(passes).src.split(/^(?=function )/m).find((t) => t.slice(0, t.indexOf('(')).replace(/\$\$[su_]+$/, '').endsWith(`$${fn}`)).match(what)?.length ?? 0;
  if (red) {
    wrong.push(...differs(used), ...differs(checked), ...(also?.(used) ?? []));
    // What reads a volatile object prints the same with fewer reads: only their number tells.
    if (name === 'volatile' && !wrong.length && step(used) !== counts.with) wrong.push('fewer_accesses');
    // Whether a call is put in place prints the same: only the calls left tell.
    if (counted && step(used) !== counts.with) wrong.push(`${name}_calls_${step(used)}`);
    continue;
  }
  for (const passes of [[], used, ...(checked.join() === used.join() ? [] : [checked])]) {
    const d = differs(passes);
    check(want.length > 5 && !d.length, `${name}: ${passes.join(' + ') || 'no pass'}: ${want.length} lines as gcc's${d.length ? `, but for ${d.join(' ')}` : ''}`);
  }
  if (also) for (const passes of [[], used]) { const w = also(passes); check(!w.length, `${name}: ${passes.join(' + ') || 'no pass'}: called from elsewhere and replaced${w.length ? `: ${w.join(' ')}` : ''}`); }
  for (const [when, n] of Object.entries(counts)) {
    const got = step(when === 'with' ? used : used.slice(0, ['loops', 'objects', 'joins'].includes(name) ? 1 : 0));
    check(got === n, `${fn}() ${when} ${name}: ${got} of ${what.source} (${n} expected)`);
  }
  for (const [title, change] of Object.entries(RED[name] ?? {})) controls.push({ title, file: `/src/ir/${pass}.js`, change });
}
if (red) { console.log(`wrong: ${wrong.join(' ')}`); process.exit(0); }
for (const { title, seen, why } of await redAll(SELF, controls)) check(!!seen?.[0], `red with ${title}: ${why.slice(0, 200)}`);
console.log(`gate-ir-passes: ${bad ? `${bad} FAILED` : 'ok'}`);
process.exit(bad ? 1 : 0);
