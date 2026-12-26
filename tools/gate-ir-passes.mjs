// gate-ir-passes.mjs — a pass over the IR leaves every program computing what it computed.
//
//   node tools/gate-ir-passes.mjs
//
// THE CLAIMS, for each pass (src/ir/index.js PASSES)
//   1. tests/ir/<pass>.c prints what gcc -m32 -msse2 -mfpmath=sse prints, with the pass and without it.
//   2. What the pass took for granted holds as the program runs: under `<pass>-check` it asserts instead.
//   3. It does its work: the emitted filter (step) holds the number of operations written below, not the number
//      it holds without the pass. Work is counted, not timed.
// RED CONTROLS: a claim of the pass made too wide, one at a time, in a child process (mutate.mjs). Each is seen by an
// assertion or by the output.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutating, redWith } from './mutate.mjs';

const SELF = fileURLToPath(import.meta.url), ROOT = dirname(dirname(SELF));
const red = await mutating();
const { compileProgram, builtinHeaderResolver } = await import('../src/compile.js');
const { reference } = await import('./ref-cache.mjs');

const FILTER = { conversions: { what: /Math\.fround\(/g, without: 48, with: 17 }, reuse: { what: /D\.getFloat32\(/g, without: 8, with: 2 } };
const RED = {
  reuse: {
    'a store elsewhere taken to miss': ['x.at.b !== at.b || (', 'x.at.b === at.b && ('],
    'a store over a part taken to miss': ['at.n < x.at.n + x.size', 'at.n === x.at.n'],
    'a store beside, one byte short': ['x.at.n < at.n + size', 'x.at.n < at.n + size - 1'],
    'facts kept over a call': ["if (n.k !== 'math' && n.k !== 'mathf') forget();", ''],
    'facts kept when a base moves': ['if (x.at.vars.includes(v)) facts.delete(k);', ';'],
    'an address kept when its base moves': ['if (k === v || x.vars.includes(v)) alias.delete(k);', ';'],
    'facts kept into a loop': ["case 'for':\n        forget();", "case 'for':"],
    'facts of one way kept where two meet': ['if (b.facts.get(k) !== x) a.facts.delete(k);', ';'],
    'facts kept at a label': ["case 'labelled': if (s.loop) forget();", "case 'labelled':"],
    'facts kept at a case': ["fresh(s.items); return;\n      case 'labelled'", "for (const x of s.items) if (x.k !== 'case') stmt(x); return;\n      case 'labelled'"],
    'facts kept over a block copy': ['      default: forget();\n    }\n  };\n  const fresh', '      default:\n    }\n  };\n  const fresh'],
    'a 64-bit store that is not seen': ['if (is64(n.ty)) { if (acts(n)) forget(); return n; }', 'if (is64(n.ty)) return n;'],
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
const wrong = [];
for (const name of Object.keys(FILTER)) {
  const file = `${name}.c`, source = readFileSync(join(ROOT, 'tests/ir', file), 'utf8');
  const want = String(reference({ [file]: source }, `gcc -w -O0 -msse2 -mfpmath=sse -o t ${file} && ./t`).stdout).trim().split('\n');
  const build = (passes) => compileProgram([{ file, source }], { resolve: builtinHeaderResolver(), memory: 16 << 20, ir: { passes } });
  const differs = (passes) => {
    let got;
    try { got = build(passes).run([name]).stdout.trim().split('\n'); } catch (e) { return [`threw:${e.message.replace(/\s+/g, '_').slice(0, 90)}`]; }
    return want.flatMap((l, i) => (l === got[i] ? [] : [l.split(' ')[0]]));
  };
  if (red) { wrong.push(...differs([name]), ...differs([`${name}-check`])); continue; }
  for (const passes of [[], [name], [`${name}-check`]]) {
    const d = differs(passes);
    check(want.length > 5 && !d.length, `${passes[0] ?? 'no pass'}: ${want.length} lines as gcc's${d.length ? `, but for ${d.join(' ')}` : ''}`);
  }
  const { what, ...counts } = FILTER[name];
  const step = (passes) => /\nfunction \S*\$step\([^]*?\n\}/.exec(build(passes).src)[0].match(what).length;
  for (const [when, n] of Object.entries(counts)) {
    const got = step(when === 'with' ? [name] : []);
    check(got === n, `the filter ${when} ${name}: ${got} of ${what.source} (${n} expected)`);
  }
  for (const [title, change] of Object.entries(RED[name])) {
    const { seen, why } = redWith(SELF, `/src/ir/${name}.js`, ...change);
    check(!!seen?.[0], `red with ${title}: ${why}`);
  }
}
if (red) { console.log(`wrong: ${wrong.join(' ')}`); process.exit(0); }
console.log(`gate-ir-passes: ${bad ? `${bad} FAILED` : 'ok'}`);
process.exit(bad ? 1 : 0);
