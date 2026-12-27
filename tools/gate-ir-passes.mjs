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

const CASES = {
  conversions: { passes: ['conversions'], fn: 'step', what: /Math\.fround\(/g, without: 48, with: 17 },
  reuse: { passes: ['reuse'], fn: 'step', what: /D\.getFloat32\(/g, without: 8, with: 2 },
  // a sum in memory, read and written at every turn: read no more
  loops: { passes: ['inline', 'reuse'], file: 'reuse', fn: 'rows', what: /D\.getFloat64\(/g, without: 2, with: 1 },
  // where the address is read in the loop: once, for the turn that finds another one
  remembered: { passes: ['inline', 'conversions', 'reuse'], file: 'reuse', source: 'loops', fn: 'sum_into', what: /===\(*_h\d/g, without: 0, with: 1 },
  // e[j] = e[k]; e[k] = e[l]; e[l] = e[j]: the three subscripts are read once, whatever is stored in e
  objects: { passes: ['inline', 'reuse'], file: 'reuse', fn: 'turn', what: /D\.getInt32\(/g, without: 6, with: 3 },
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
  volatile: { passes: ['inline', 'scalars'], file: 'scalars', source: 'scalars', fn: 'seen_twice', what: /D\.[gs]et/g, without: 5, with: 5 },
};
const RED = {
  reuse: {
    'a store elsewhere taken to miss': ['!apart(x.at.o, at.o)', 'false'],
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
  loops: {
    'an entry fact kept whatever the loop does': ['if (!x) live[i].dead = lost = true;', 'if (!x) facts.set(h.k, h.head);'],
    'a value that moves taken for one that stays': ['live[i].moves = lost = true;', ';'],
    'a carried value not passed on': ['if (last.length) s.body.push', 'if (false) s.body.push'],
    'a carried value not passed on by a continue': ["if (n.length) list.splice(i++, 0, { k: 'do', s: n });", ''],
    'a carried value not set before the loop': ["before.push({ s: 'set', v: mine", "[].push({ s: 'set', v: mine"],
    'a step that stores taken for quiet': ['!(s.step && touches(s.step))', 'true'],
  },
  objects: {
    'an address of no known object taken for another': ['!!a && !!b && (a.fp', '(!a || !b || a.fp'],
    'one object taken for two': ['a.to <= b.from || b.to <= a.from', 'true'],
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
  conversions: {
    'an unsigned int made from a float taken for an int': ['UNSIGNED.has(ty) ? UINT32 : INT32', 'INT32'],
    'a logical shift taken for an int': ["n.ty === 'u32' ? UINT32 : null", "n.ty === 'u32' ? INT32 : null"],
    'an unsigned char taken for a signed one': ['u8: int(0, 255)', 'u8: int(-128, 127)'],
    'a choice taken for its first half': ['join(kind(n.a), kind(n.b))', 'kind(n.a)'],
    'a variable taken for the first value it is given': ['k = first ? e : join(k, e); first = false; if (!k) break;', 'k = e; break;'],
    'a mask taken for its operand': ['return int(0, c.hi);', 'return int(0, c.hi >> 1);'],
    'a float parameter not rounded on entry': ['f.spills = [...entry, ...f.spills];', ''],
  },
};

let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : 'FAIL '} ${what}`); };
const wrong = [], controls = [];
for (const [name, { passes: used, file: pass = name, source: from = name, fn, what, ...counts }] of Object.entries(CASES)) {
  const checked = used.map((p) => (p === 'inline' || p === 'unroll' ? p : `${p}-check`));
  const file = `${from}.c`, source = readFileSync(join(ROOT, 'tests/ir', file), 'utf8');
  const want = String(reference({ [file]: source }, `gcc -w -O0 -msse2 -mfpmath=sse -o t ${file} && ./t`).stdout).trim().split('\n');
  const build = (passes) => compileProgram([{ file, source }], { resolve: builtinHeaderResolver(), memory: 16 << 20, ir: { passes } });
  const differs = (passes) => {
    let got;
    try { got = build(passes).run([from]).stdout.trim().split('\n'); } catch (e) { return [`threw:${e.message.replace(/\s+/g, '_').slice(0, 90)}`]; }
    return want.flatMap((l, i) => (l === got[i] ? [] : [l.split(' ')[0]]));
  };
  const step = (passes) => build(passes).src.split(/^(?=function )/m).find((t) => t.slice(0, t.indexOf('(')).endsWith(`$${fn}`)).match(what)?.length ?? 0;
  if (red) {
    wrong.push(...differs(used), ...differs(checked));
    // What reads a volatile object prints the same with fewer reads: only their number tells.
    if (name === 'volatile' && !wrong.length && step(used) !== counts.with) wrong.push('fewer_accesses');
    continue;
  }
  for (const passes of [[], used, ...(checked.join() === used.join() ? [] : [checked])]) {
    const d = differs(passes);
    check(want.length > 5 && !d.length, `${name}: ${passes.join(' + ') || 'no pass'}: ${want.length} lines as gcc's${d.length ? `, but for ${d.join(' ')}` : ''}`);
  }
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
