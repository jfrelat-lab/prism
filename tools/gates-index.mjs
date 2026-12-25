// gates-index.mjs — which gates exercise a WebGL call, a function or a file: the ones to run first after a change.
//
//   node tools/gates.mjs --index [names...]          run gates recorded, and note what each one exercised
//   node tools/gates.mjs --for=uniform4fv[,...]      run the gates that make that WebGL call
//   node tools/gates.mjs --for=src/env/d3d9.js       ... that load that file; --for=stateCached: that run that function
//   node tools/gates.mjs --for=diff                  ... that the uncommitted changes concern (diff:<ref>: since it)
//   node tools/gates-index.mjs <the same values>     only list them, with their last durations
//
// tools/gates-index.json holds what was recorded, gate by gate, so that a few can be recorded again alone.
//
// WHAT IT IS NOT: a proof that the others are safe. It says what a gate did the day it was recorded: a gate that would
// reach a function now, and did not then, is missing; a gate never recorded is always proposed, and said. In a browser
// the WebGL calls are known one by one, but of the code only the files a page loaded: a function of such a file brings
// every gate whose page loads it. The whole suite still runs before a release.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FILE = join(ROOT, 'tools/gates-index.json');
export const allGates = () => readdirSync(join(ROOT, 'tools')).filter((f) => /^gate-.*\.mjs$/.test(f) && !['gate-skip.mjs', 'gate-preload.mjs', 'gate-trace.mjs'].includes(f)).sort();

/*
 * On disk, each distinct set of gates once, and each name with its set's number: most of the compiler's functions are
 * run by the same gates. { gates: [recorded], sets: [[gate numbers]], calls: { name: set }, files: { file: { '': set of
 * the gates that load it, '*': set of the pages that do, function: set } } }
 */
export function readIndex(file = FILE) {
  const index = new Map();                                     // gate -> { calls: Set, files: Map file -> Set of functions, '' and '*' among them }
  if (!existsSync(file)) return index;
  const j = JSON.parse(readFileSync(file, 'utf8'));
  for (const g of j.gates) index.set(g, { calls: new Set(), files: new Map() });
  for (const [n, s] of Object.entries(j.calls)) for (const k of j.sets[s]) index.get(j.gates[k]).calls.add(n);
  for (const [f, names] of Object.entries(j.files)) for (const [n, s] of Object.entries(names)) for (const k of j.sets[s]) {
    const { files } = index.get(j.gates[k]); if (!files.has(f)) files.set(f, new Set()); files.get(f).add(n);
  }
  return index;
}
export function writeIndex(index, file = FILE) {
  const gates = [...index.keys()].sort(), sets = [], known = new Map(), calls = new Map(), files = new Map();
  const add = (m, n, k) => { if (!m.has(n)) m.set(n, []); m.get(n).push(k); };
  gates.forEach((g, k) => {
    for (const n of index.get(g).calls) add(calls, n, k);
    for (const [f, names] of index.get(g).files) { if (!files.has(f)) files.set(f, new Map()); for (const n of names) add(files.get(f), n, k); }
  });
  const packed = (m) => Object.fromEntries([...m].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([n, list]) => { const key = list.join(); if (!known.has(key)) { known.set(key, sets.length); sets.push(list); } return [n, known.get(key)]; }));
  const c = packed(calls), f = [...files].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([n, m]) => [n, packed(m)]);
  const lines = (a) => a.map((x) => JSON.stringify(x)).join(',\n');
  writeFileSync(file, `{"gates":[\n${lines(gates)}],\n"calls":${JSON.stringify(c)},\n"files":{\n${f.map(([n, m]) => `${JSON.stringify(n)}:${JSON.stringify(m)}`).join(',\n')}},\n"sets":[\n${lines(sets)}]}\n`);
}

/** What a recorded run left in `dir` (gate-trace.mjs, NODE_V8_COVERAGE) as an entry of the index. */
export function collect(dir) {
  const calls = new Set(), files = new Map(), has = (f, n) => { if (!files.has(f)) files.set(f, new Set()); files.get(f).add(n); };
  const kept = (f) => /^(src|tools)\/.*\.m?js$/.test(f) && !/^tools\/(gate-|gates)/.test(f);
  for (const name of readdirSync(dir)) {
    if (/^calls-/.test(name)) for (const l of readFileSync(join(dir, name), 'utf8').split('\n')) {
      if (l.startsWith('gl ')) calls.add(l.slice(3));
      else if (l.startsWith('page ')) {
        const f = l.slice(5), whole = existsSync(join(ROOT, f)) ? f : f.replace(/-\d+(\.m?js)$/, '$1');      // d3d9-2.js: a gate's changed copy
        if (kept(whole)) has(whole, '*');
      }
    }
    if (!/^coverage-.*\.json$/.test(name)) continue;
    let j; try { j = JSON.parse(readFileSync(join(dir, name), 'utf8')); } catch { continue; }        // a process killed while it wrote
    for (const s of j.result) {
      if (!s.url.startsWith('file://')) continue;
      const f = relative(ROOT, fileURLToPath(s.url.replace(/[?#].*$/, '')));
      if (kept(f)) for (const fn of s.functions) if (fn.ranges[0].count) has(f, fn.functionName);
    }
  }
  return { calls, files };
}

/** The functions the lines a diff changed are in, by file: names the index has, '' where none encloses them. */
function changed(ref, index) {
  const git = (...a) => execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const out = new Map(), at = (f, n) => { if (!out.has(f)) out.set(f, new Set()); out.get(f).add(n); };
  for (const f of git('ls-files', '--others', '--exclude-standard', 'src', 'tools').split('\n').filter(Boolean)) at(f, '');
  let file = null, text = null;
  for (const l of git('diff', '-U0', ref, '--', 'src', 'tools').split('\n')) {
    if (l.startsWith('+++ ')) { file = l.startsWith('+++ b/') ? l.slice(6) : null; text = file && readFileSync(join(ROOT, file), 'utf8').split('\n'); continue; }
    if (l.startsWith('--- a/')) { file = l.slice(6); if (!existsSync(join(ROOT, file))) at(file, ''); continue; }
    const m = l.match(/^@@ .* \+(\d+)(?:,(\d+))? @@/); if (!m || !text) continue;
    const known = new Set([...index.values()].flatMap((e) => [...(e.files.get(file) ?? [])]));
    for (let k = +m[1] - 1, end = k + Math.max(1, +(m[2] ?? 1)); k < end; k++) {
      // The nearest line above, less indented each time, that names a function of the index.
      let depth = Infinity, found = '';
      for (let i = Math.min(k, text.length - 1); i >= 0 && !found && depth > 0; i--) {
        const s = text[i], d = s.search(/\S/); if (d < 0 || d >= depth) continue;
        depth = d;
        const n = s.match(/\bfunction\*? +([\w$]+)/)?.[1] ?? s.match(/([\w$#]+)\s*[:=]\s*(?:async\s*)?(?:function\b|\(|[\w$]+\s*=>)/)?.[1] ?? s.match(/^\s*(?:async\s+|static\s+|get\s+|set\s+)*([\w$#]+)\s*\([^)]*\)\s*\{/)?.[1];
        if (n && known.has(n)) found = n;
      }
      at(file, found);
    }
  }
  return out;
}

/** The gates `what` concerns: { gates: [names], why: Map name -> reason, missing: [never recorded] }. */
export function gatesFor(what, index = readIndex()) {
  const why = new Map(), say = (g, r) => { if (!why.has(g)) why.set(g, r); };
  const inFile = (f, names) => {
    const own = f.match(/^tools\/(gate-.*\.mjs)$/); if (own) say(own[1], 'changed');
    for (const [g, e] of index) { const h = e.files.get(f); if (h) for (const n of names) if (h.has(n) || h.has('*')) say(g, n && h.has(n) ? `${f}: ${n}` : f); }
  };
  for (const w of what) {
    const before = why.size;
    if (/^diff(:|$)/.test(w)) { for (const [f, names] of changed(w.slice(5) || 'HEAD', index)) inFile(f, names); continue; }
    if (/^(src|tools|vendor)\//.test(w)) { inFile(w, ['']); if (!existsSync(join(ROOT, w))) throw new Error(`${w}: no such file`); continue; }
    for (const [g, e] of index) { if (e.calls.has(w)) say(g, `WebGL ${w}`); for (const [f, names] of e.files) if (names.has(w)) say(g, `${f}: ${w}`); }
    const holds = new Set([...index.values()].flatMap((e) => [...e.files].filter(([, names]) => names.has(w)).map(([f]) => f)));
    for (const f of holds) inFile(f, ['*']);                       // the pages that load its file
    // Run by no recorded process: a function of a file that pages load.
    if (why.size === before) for (const f of new Set([...index.values()].flatMap((e) => [...e.files.keys()]))) if (existsSync(join(ROOT, f)) && new RegExp(`\\b${w.replace(/[^\w]/g, '\\$&')}\\b`).test(readFileSync(join(ROOT, f), 'utf8'))) inFile(f, ['*']);
    if (why.size === before) throw new Error(`${w}: in no gate recorded, nor in a file one loads`);
  }
  const all = allGates(), missing = all.filter((g) => !index.has(g));
  return { gates: all.filter((g) => why.has(g)), why, missing };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const what = process.argv.slice(2);
  if (!what.length) { console.log('usage: node tools/gates-index.mjs <a WebGL call | a function | a file | diff[:ref]>...'); process.exit(2); }
  let times = {}; try { times = JSON.parse(readFileSync(join(ROOT, 'dist/gate-times.json'), 'utf8')); } catch { /* none yet */ }
  let found; try { found = gatesFor(what); } catch (e) { console.error(e.message); process.exit(2); }
  const { gates, why, missing } = found;
  for (const g of gates) console.log(`${g.padEnd(32)} ${String(times[g] ?? '?').padStart(4)} s  ${why.get(g)}`);
  console.log(`\n${gates.length} of ${allGates().length} gates${missing.length ? `; ${missing.length} never recorded, so not known: node tools/gates.mjs --index` : ''}`);
}
