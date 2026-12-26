// gate-ir.mjs — the JavaScript printed through the IR is the JavaScript emit.js writes, byte for byte.
//
// Compiles each unit twice -- with a REFERENCE compiler and with this tree's, going through the IR
// (compile.ir) -- and compares the emitted module, the linked memory image, the safepoint table and the
// lists of what was refused or left undefined. Nothing is run: two equal texts need no execution.
//
//   node tools/gate-ir.mjs                                 the repository's own C (tests/), then the red controls
//   node tools/gate-ir.mjs lua.json zlib.json ...          targets/, optionally with a variant: quake.json:x11
//   node tools/gate-ir.mjs --files=<dir> [--from=N --to=M] every .c of a directory, each a program (two suites use this)
//   --base=<commit>    the reference is that commit's src/ (git archive), which also holds this tree's emit.js
//                      to it; without it, this tree's own emit.js with the IR off
//   --time             also what the stage costs: the compile with the IR off and on, --repeat times each, in alternating order
//   --options=JSON     compile options for --files or tests/, e.g. '{"model":"dos16l","safepoints":"lean"}'
//   --census           the kinds of node the printer has a spelling for and that no compared function held:
//                      what an "identical" above says nothing about
//   --fallbacks        name every function that did not go through the IR, not only how many and why
//
// A function the IR does not reach is emitted by emit.js, so it compares equal and proves nothing: the
// gate counts those apart, with the reason, and "identical" is only ever printed beside both counts.
//
// RED CONTROLS, on every plain run: each of MUTATIONS changes one token of one printer method; each must be
// seen as a difference, in a named function. One byte of the image, moved, must be seen too.

import { readFileSync, readdirSync, mkdtempSync, rmSync, cpSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const opt = (n) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const flag = (n) => args.includes(`--${n}`);
const names = args.filter((a) => !a.startsWith('--'));

// A copy even of this tree: structure.js numbers its labels for the life of the process, so the reference must
// be another instance of the compiler for both to have counted the same.
const scratch = mkdtempSync(join(tmpdir(), 'prism-ir-')), refSrc = join(scratch, 'src');
let refName = "a copy of this tree's src/, IR off";
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
if (!opt('base')) for (const f of ['src', 'package.json']) cpSync(join(ROOT, f), join(scratch, f), { recursive: true });
else {
  const tar = execFileSync('git', ['-C', ROOT, 'archive', opt('base'), 'src', 'package.json'], { maxBuffer: 1 << 30 });
  execFileSync('tar', ['-x', '-C', scratch], { input: tar });
  refName = `src/ of ${opt('base')}`;
}
const load = async (src) => ({ ...await import(pathToFileURL(join(src, 'compile.js'))), ...await import(pathToFileURL(join(src, 'target.js'))) });
const REF = await load(refSrc), NEW = await load(join(ROOT, 'src'));
console.log(`reference: ${refName}\n`);

/** What one compile made, or the refusal it ended in. */
const made = (p) => ({ src: p.src, image: p.mod.u8, brk: p.mod.brk, points: p.mod.safepoints.join('\n'), ir: p.irStats, failures: p.failures,
  reports: JSON.stringify([p.failures ?? [], p.undefined ?? [], p.undefinedVars ?? []]) });
const attempt = (fn) => { try { return fn(); } catch (e) { return { error: String(e.message ?? e) }; } };

const { buildBlender } = names.includes('blender.json') ? await import('./blender.mjs') : {};
/** A program: { name, compile(compiler, ir) }. */
function targetProgram(spec) {
  const [file, variant] = spec.split(':');
  // targets/blender.json cannot express its build: tools/blender.mjs is the builder.
  if (file === 'blender.json') return { name: spec, compile: (C, ir) => made(buildBlender({ compile: C.compileProgram, options: { ir: ir ?? false } }).prog) };
  const target = NEW.loadTarget(join(ROOT, 'targets', file), variant ?? null);
  const t = !variant && target.default ? NEW.loadTarget(join(ROOT, 'targets', file), target.default) : target;
  if (!existsSync(join(ROOT, t.dir))) return { name: spec, absent: t.dir };
  return {
    name: spec,
    compile: (C, ir) => {
      let out = null;
      // The image is copied before the environments write into it.
      const done = new Error('compiled');
      try { C.buildTarget(t, { root: ROOT, compile: { ir: ir ?? false }, onProgram: (p) => { out = made(p); throw done; } }); } catch (e) { if (e !== done) throw e; }
      return out;
    },
  };
}
function fileProgram(path, options = {}) {
  const source = readFileSync(path, 'latin1');
  return {
    name: basename(path),
    compile: (C, ir) => {
      const std = C.builtinHeaderResolver();
      const resolve = (name, angled, from) => {
        if (!angled) for (const d of [from ? dirname(from) : dirname(path), dirname(path)]) {
          const p = join(d, name);
          if (existsSync(p)) return { path: p, text: readFileSync(p, 'latin1') };
        }
        return std(name, angled, from);
      };
      return made(C.compileProgram([{ file: path, source }], { resolve, collect: true, memory: 16 << 20, ...options, ir: ir ?? false }));
    },
  };
}

/** The functions of an emitted module: name -> text. What is not in a function is under ''. */
function functions(src) {
  const out = new Map();
  for (const part of src.split(/^(?=function )/m)) {
    const name = /^function ([^(]+)\(/.exec(part)?.[1] ?? '';
    out.set(name, (out.get(name) ?? '') + part);
  }
  return out;
}

/** The differences between two compiles: [] when there are none. */
function differences(a, b) {
  if (a.error || b.error) return a.error === b.error ? [] : [`reference: ${a.error ?? 'compiled'}\n      this tree: ${b.error ?? 'compiled'}`];
  const out = [];
  if (a.src !== b.src) {
    const x = functions(a.src), y = functions(b.src);
    for (const [name, text] of x) {
      const other = y.get(name);
      if (other === text) continue;
      const p = text.split('\n'), q = (other ?? '').split('\n'), i = p.findIndex((l, k) => l !== q[k]);
      out.push(`${name || 'the module'}, line ${i + 1}\n      - ${(p[i] ?? '(end)').slice(0, 400)}\n      + ${(q[i] ?? '(end)').slice(0, 400)}`);
    }
    if (!out.length) out.push('the modules differ outside the functions they share');
  }
  if (a.brk !== b.brk || Buffer.compare(a.image, b.image)) out.push(`the memory image: ${a.image.findIndex((v, i) => v !== b.image[i])} is the first address to differ, brk ${a.brk} and ${b.brk}`);
  if (a.points !== b.points) out.push('the safepoint table');
  if (a.reports !== b.reports) out.push('the reports of what was refused or undefined');
  return out;
}

const total = { asm: 0, programs: 0, functions: 0, viaIr: 0, refused: 0, fallback: new Map(), bad: 0, bytes: 0, same: 0, neither: 0 };
// Rounded down: 100.0% is said of all of them and nothing less.
const pct = (a, b) => (b ? `${(Math.floor(1000 * a / b) / 10).toFixed(1)}%` : "-");
// Every spelling the printer has, from its own text, against those asked of it.
const PRINTER = readFileSync(join(ROOT, 'src/ir/print-js.js'), 'utf8');
const SPELLED = new Set([...PRINTER.matchAll(/^ {2}'?([a-z][\w.]*)'?: \(x\) =>|, '?([a-z][\w.]*)'?: \(x\) =>/gm)].map((m) => m[1] ?? m[2])
  .concat([...PRINTER.slice(PRINTER.indexOf('class JsPrinter')).matchAll(/case '([a-z]\w*)'/g)].map((m) => m[1])));
const asked = new Set();
const census = (printer) => { for (const m of ['x', 'step', 'stmt', 'cond']) { const was = printer[m]; printer[m] = function (n, ...a) { asked.add(n.op ?? (m === 'step' ? n.s : n.k)); if (n.op === 'call') asked.add(n.k); return was.call(this, n, ...a); }; } };
const CHECK = { check: true, passes: (opt('passes') ?? '').split(',').filter(Boolean), ...(flag('census') ? { print: census } : {}) };
function compare(p, { quiet = false, ir = CHECK } = {}) {
  if (p.absent) { console.log(`skip ${p.name}: ${p.absent} is absent`); return null; }
  const a = attempt(() => p.compile(REF, null)), b = attempt(() => p.compile(NEW, ir));
  const diff = differences(a, b), s = b.ir ?? { functions: 0, viaIr: 0, refused: [], broken: [], fallback: new Map() };
  // Refused by the lowering and compiled by emit.js all the same: a fallback like any other, and one to look at.
  const failed = new Set((b.failures ?? []).map((f) => f.fn));
  const alone = b.error ? [] : s.refused.filter(([n]) => !failed.has(n) && ![...failed].some((f) => n.endsWith(`$${f}`) || n.startsWith(`${f}$`)));
  for (const [n, why] of alone) s.fallback.set(`refused by the lowering alone (${why})`, [...(s.fallback.get(`refused by the lowering alone (${why})`) ?? []), n]);
  const refused = s.refused.length - alone.length;
  const fell = [...s.fallback.values()].reduce((n, l) => n + l.length, 0);
  if (s.broken.length) diff.unshift(`${s.broken.length} functions broke the IR: ${s.broken[0].slice(0, 500)}`);
  if (s.viaIr + fell + refused + s.broken.length !== s.functions) diff.push(`${s.functions} functions, but ${s.viaIr} + ${fell} + ${refused} + ${s.broken.length} accounted for`);
  if (!quiet) {
    total.programs++; total.functions += s.functions; total.viaIr += s.viaIr; total.asm += s.withAsm ?? 0; total.refused += refused; total.bytes += a.src?.length ?? 0;
    for (const [why, l] of s.fallback) total.fallback.set(why, [...(total.fallback.get(why) ?? []), ...l.map((f) => `${p.name}:${f}`)]);
    if (diff.length) total.bad++; else if (a.error) total.neither++; else total.same++;
  }
  return { diff, stats: s, fell, refused, error: a.error, bytes: a.src?.length ?? 0 };
}
function report(p, r) {
  if (!r) return;
  if (r.error && !r.diff.length) { console.log(`--   ${p.name}: compiled by neither: ${r.error.replace(/^\S*\//, '').slice(0, 110)}`); return; }
  const why = [...r.stats.fallback].map(([w, l]) => `${l.length} ${w}`).join(', ');
  console.log(`${r.diff.length ? 'FAIL' : 'ok  '} ${p.name}: ${r.stats.functions} functions, ${r.stats.viaIr} through the IR (${pct(r.stats.viaIr, r.stats.functions)}${r.stats.withAsm ? `, ${r.stats.withAsm} of them holding opaque assembler` : ''}), ${r.fell} by emit.js${why ? ` (${why})` : ''}${r.refused ? `, ${r.refused} refused by both` : ''}, ${(r.bytes / 1024).toFixed(0)} KB`);
  for (const d of r.diff.slice(0, +(opt('show') ?? 4))) console.log(`     ${d}`);
  if (r.diff.length > 4) console.log(`     ... ${r.diff.length} differences in all`);
}
function timing(p) {
  if (p.absent) return;
  const n = +(opt('repeat') ?? 3), best = { off: Infinity, on: Infinity };
  let st = null;
  for (let i = 0; i < n; i++) for (const [k, ir] of i % 2 ? [['off', null], ['on', true]] : [['on', true], ['off', null]]) {
    globalThis.gc?.();
    const t = performance.now(), m = p.compile(NEW, ir);
    best[k] = Math.min(best[k], performance.now() - t);
    if (m.ir) st = m.ir;
  }
  console.log(`${p.name}: compile, best of ${n}: ${best.off.toFixed(0)} ms without the IR, ${best.on.toFixed(0)} ms with (${((best.on / best.off - 1) * 100).toFixed(1)}%); lowering ${st.msLower.toFixed(0)} ms, printing ${st.msPrint.toFixed(0)} ms`);
}

const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? walk(join(d, f.name)) : /\.c$/.test(f.name) ? [join(d, f.name)] : []));
if (names.length) {
  for (const n of names) { const p = targetProgram(n); report(p, compare(p)); }
  if (flag('time')) for (const n of names) timing(targetProgram(n));
} else {
  const dir = opt('files') ?? join(ROOT, 'tests');
  const files = walk(dir).sort().slice(+(opt('from') ?? 0), +(opt('to') ?? Infinity));
  for (const f of files) {
    // The repository's 16-bit programs are Borland's; the others are compiled as i386.
    const dos = /dos16|borlandlib|\/ega\/|pcirq|tasm-link/.test(f), p = fileProgram(f, { ...(dos ? { model: 'dos16m', c89: true } : {}), ...JSON.parse(opt('options') ?? '{}') });
    const r = compare(p);
    if (!opt('files') || r.diff.length) report(p, r);
  }
}
const fell = [...total.fallback].sort((a, b) => b[1].length - a[1].length);
console.log(`\n${total.same} of ${total.programs - total.neither} programs identical${total.neither ? ` (${total.neither} more compiled by neither: nothing compared)` : ''}, ${(total.bytes / 1048576).toFixed(1)} MB of JavaScript: ${total.functions} functions compared, ` +
  `${total.viaIr} through the IR (${pct(total.viaIr, total.functions)}${total.asm ? `, ${total.asm} of them holding opaque assembler` : ''}), ${fell.reduce((n, [, l]) => n + l.length, 0)} by emit.js, ${total.refused} refused by both`);
for (const [why, l] of fell) console.log(`  by emit.js: ${String(l.length).padStart(5)}  ${why}${flag('fallbacks') ? `\n${l.map((x) => `           ${x}`).join('\n')}` : `, e.g. ${l[0]}`}`);
if (flag('census')) console.log(`  printed at least once: ${[...asked].length} kinds of node; never: ${[...SPELLED].filter((k) => !asked.has(k)).join(' ') || 'none'}`);
let bad = total.bad;
if (!total.functions) { console.log("FAIL nothing was compared"); bad++; }

// ---- the red controls
/** `printer`'s method `m` with `from` replaced by `to` in what it returns, the first time it appears. */
const swap = (m, from, to) => (printer) => { const was = printer[m].bind(printer); printer[m] = (...a) => { const s = was(...a); return typeof s === 'string' ? s.replace(from, to) : s; }; };
const MUTATIONS = {
  'an addition printed as a subtraction': swap('bin', ')+(', ')-('),
  'a load of the wrong signedness': swap('load', 'getUint8', 'getInt8'),
  'a store without its endianness': swap('store', ',1)', ')'),
  'a condition negated': swap('c', '!==0', '===0'),
  'a call losing its parenthesis pair': swap('call', '(', '(0,'),
  'a safepoint numbered off by one': swap('sp', /sp_\((\d+)/, (_, n) => `sp_(${+n + 1}`),
};
const CONTROL = `static unsigned char b[4]; int g(int); int f(int n, unsigned char *p) { int i, s = 0; for (i = 0; i < n; i++) { if (p[i]) s += p[i] + b[i & 3]; b[i & 3] = (unsigned char)s; *(int *)p = s + g(i); } return s; }`;
const control = { name: 'control', compile: (C, ir) => made(C.compileProgram([{ file: 'control.c', source: CONTROL }], { memory: 16 << 20, safepoints: true, ir: ir ?? false })) };
if (!names.length && !opt('files')) {
  console.log('');
  const verdict = (ok, text) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); if (!ok) bad++; };
  verdict(compare(control, { quiet: true }).diff.length === 0, 'the control program is identical when nothing is altered');
  for (const [what, print] of Object.entries(MUTATIONS)) {
    const d = compare(control, { quiet: true, ir: { print, passes: [] } }).diff;
    verdict(d.some((x) => x.startsWith('f,')), `red: ${what} is seen${d.length ? `, in ${d[0].split('\n')[0]}` : ''}`);
  }
  // PRISM_IR=shadow, by which any other gate holds the IR against emit.js on what it compiles.
  const shadow = attempt(() => control.compile(NEW, { shadow: true, print: MUTATIONS['an addition printed as a subtraction'] }));
  verdict(/PRISM_IR=shadow: f, line/.test(shadow.error ?? ''), 'red: the shadow mode reports the subtraction');
  process.exitCode = 0;
  verdict(!attempt(() => control.compile(NEW, { shadow: true })).error, 'the shadow mode passes the control program unaltered');
  const moved = { ...control, compile: (C, ir) => { const m = control.compile(C, ir); if (ir) m.image[0x100000] ^= 1; return m; } };
  verdict(compare(moved, { quiet: true }).diff.some((x) => x.startsWith('the memory image: 1048576')), 'red: one byte of the image is seen');
}
process.exit(bad ? 1 : 0);
