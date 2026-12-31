// gate-ub-faithful.mjs — the IR's passes keep what the machine does where C leaves it undefined.
//
//   node tools/gate-ub-faithful.mjs [--show N]
//
// PRISM's output is defined on the flat i386, not on C: the programs it compiles read a parameter's neighbours through
// its address (.kkrieger's (&tx)[j], Quake III's &callnum), reach one global from another's pointer, let a signed add wrap,
// build floats from their bits, copy over what they read. A pass may use what is true of the machine -- a load with no store
// between, a local whose address never leaves -- and never a licence C gives an optimiser: strict aliasing, signed overflow,
// provenance, objects that end at their bounds.
//
// THE CLAIM: each tests/ub/<case>.c prints what gcc -O0 prints in the i386 oracle container, with no pass, with every
// pass (the default) and with each pass alone (src/ir/index.js PASSES).
// RED CONTROLS: each licence a pass could take, put into it in a child process (mutate.mjs), turns a case red. Signed
// overflow is not among them: the one pass that follows ranges (conversions) uses them only to drop a narrowing, and a sum
// taken not to wrap is larger than the true one, so it never drops one -- a control that cannot turn red proves nothing.
// arith.c stays for the pass that would.
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutating, redAll } from './mutate.mjs';

const SELF = fileURLToPath(import.meta.url), ROOT = dirname(dirname(SELF)), DIR = join(ROOT, 'tests', 'ub');
const red = await mutating();
const { compileProgram, builtinHeaderResolver } = await import('../src/compile.js');
const { DEFAULT } = await import('../src/ir/index.js');
const { reference } = await import('./ref-cache.mjs');

const argv = process.argv.slice(2), SHOW = +(argv[argv.indexOf('--show') + 1] || 4);
const CASES = readdirSync(DIR).filter((f) => f.endsWith('.c')).sort().map((f) => ({ name: f.slice(0, -2), source: readFileSync(join(DIR, f), 'utf8') }));
const prism = (c, passes) => {
  try { return compileProgram([{ file: `${c.name}.c`, source: c.source }], { resolve: builtinHeaderResolver(), memory: 16 << 20, ir: { passes } }).run([c.name]).stdout; }
  catch (e) { return `threw ${e.message.split('\n')[0]}`; }
};
const firstDiff = (want, got) => {
  const a = want.split('\n'), b = got.split('\n'), i = a.findIndex((l, k) => l !== b[k]);
  return `line ${i + 1}: gcc "${a[i] ?? ''}", PRISM "${b[i] ?? ''}"`;
};
const native = (c) => String(reference({ [`${c.name}.c`]: c.source }, `gcc -w -O0 -o ${c.name} ${c.name}.c && ./${c.name}`).stdout);

if (red) {
  // A control: every pass on, each case; the names of those that differ.
  console.log(`wrong: ${CASES.filter((c) => prism(c, DEFAULT) !== native(c)).map((c) => c.name).join(' ')}`);
  process.exit(0);
}

let bad = 0;
const check = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(46)} ${detail}`); };
// Passes not on by default are held to the museum too: alone, and with the default ones before them.
const OPTIONAL = { stores: 'reuse' };
const RUNS = { 'no pass': [], 'every pass': DEFAULT, ...Object.fromEntries(DEFAULT.map((p) => [`${p} alone`, [p]])),
  ...Object.fromEntries(Object.entries(OPTIONAL).flatMap(([p, after]) => [[`${p} alone`, [p]],
    [`every pass + ${p}`, DEFAULT.flatMap((q) => (q === after ? [q, p] : [q]))]])) };
for (const c of CASES) {
  const want = native(c), wrong = [];
  for (const [run, passes] of Object.entries(RUNS)) { const got = prism(c, passes); if (got !== want) wrong.push(`${run}: ${firstDiff(want, got)}`); }
  check(!wrong.length, `${c.name}: ${want.trim().split('\n').length} lines`, wrong.length ? `${wrong.length} of ${Object.keys(RUNS).length} runs differ\n       ${wrong.slice(0, SHOW).join('\n       ')}` : `as gcc's, in ${Object.keys(RUNS).length} runs`);
}

/* Each a licence C gives and the machine does not, put into the pass that would take it. */
const CONTROLS = [
  { title: 'objects that end at their bounds (provenance)', file: '/src/ir/reuse.js', change: [
    "const own = (at, size) => (at.o && (at.b === '' || at.b === '_fp') && at.n >= at.o.from && at.n + size <= at.o.to ? at.o : undefined);\n  const apart = (a, b) => !!a && !!b && a.fp !== b.fp;",
    'const own = (at) => at.o;\n  const apart = (a, b) => !!a && !!b && (a.fp !== b.fp || a.to <= b.from || b.to <= a.from);'] },
  { title: 'strict aliasing: a store leaves other types alone', file: '/src/ir/reuse.js', change: [
    'stored(at, SIZE[s.ty] ?? 8);',
    '{ const keep = [...facts].filter(([, x]) => (READ[x.ty] ?? x.ty) !== (READ[s.ty] ?? s.ty)); stored(at, SIZE[s.ty] ?? 8); for (const [k, x] of keep) facts.set(k, x); }'] },
];
for (const { title, seen: names, why } of await redAll(SELF, CONTROLS)) {
  check(!!names?.[0], `control: ${title}`, names?.[0] ? `turns ${names.join(', ')} red` : `went UNNOTICED (${why.slice(0, 100)})`);
}

console.log(bad ? `\ngate-ub-faithful: ${bad} FAILED` : `\ngate-ub-faithful: ${CASES.length} programs that C leaves undefined print what the i386 prints, with every pass and each alone; each licence turns one red`);
process.exit(bad ? 1 : 0);
