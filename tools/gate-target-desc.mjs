// gate-target-desc.mjs — src/target-desc.js, the reading of a target file shared by Node (src/target.js)
// and a page (over fetch), against itself and against what a page can load.
//
//   node --stack-size=7000 tools/gate-target-desc.mjs
//
// THE CLAIMS
//   1. For every target and variant whose tree is here, the asynchronous reading a page runs
//      (describeTarget, every read and list answered by a promise) gives what src/target.js gives
//      Node (targetUnits): the same units, sources, defines and modules, in the same order.
//   2. `reads` names every file the reading took a unit from: a cache key over it covers the units.
//   3. target-desc.js and every module it imports, transitively, import nothing but relative
//      modules: no node:, no package, so a page can load it as it is.
// RED CONTROLS, each a mutation of src/target-desc.js made in place and undone: the asynchronous
// driver dropping a read's answer for the next one's, `reads` not recording files, a node: import.
// Each must turn its claim red.
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DESC = join(ROOT, 'src', 'target-desc.js');

if (process.argv[2] === '--claims') {
  // One run of the three claims, in a fresh process so a mutated target-desc.js is the one loaded.
  const { loadTarget, targetUnits } = await import(pathToFileURL(join(ROOT, 'src', 'target.js')));
  const { foldVariant, describeTarget } = await import(pathToFileURL(DESC));
  const io = {
    read: async (p) => { const f = join(ROOT, p); return existsSync(f) && statSync(f).isFile() ? readFileSync(f, 'latin1') : null; },
    list: async (d) => { const f = join(ROOT, d); return existsSync(f) && statSync(f).isDirectory() ? readdirSync(f) : null; },
  };
  const rel = (f) => (f.startsWith(ROOT + '/') ? f.slice(ROOT.length + 1) : f);
  let same = 0, missing = 0, covered = 0;
  const differ = [], uncovered = [];
  for (const file of readdirSync(join(ROOT, 'targets')).filter((f) => f.endsWith('.json')).sort()) {
    const text = readFileSync(join(ROOT, 'targets', file), 'utf8');
    for (const v of [null, ...Object.keys(JSON.parse(text).variants ?? {})]) {
      const tag = `${file}${v ? ':' + v : ''}`;
      let node, page;
      try { node = targetUnits(loadTarget(join(ROOT, 'targets', file), v), ROOT); } catch (e) { node = e; }
      try { page = await describeTarget(foldVariant(text, v), io); } catch (e) { page = e; }
      if (node instanceof Error || page instanceof Error) {
        // Both refusing is agreement (a tree not fetched, a target that names a missing unit); one alone is not.
        if (node instanceof Error && page instanceof Error) missing++;
        else differ.push(`${tag}: ${node.message ?? 'ok'} | ${page.message ?? 'ok'}`);
        continue;
      }
      const A = JSON.stringify(node.units.map((u) => ({ ...u, file: rel(u.file) })));
      const B = JSON.stringify(page.units.map(({ made, ...u }) => u));
      if (A === B) same++; else differ.push(tag);
      const reads = new Set(page.reads);
      const lost = page.units.filter((u) => !u.made && !reads.has(u.file));
      if (lost.length) uncovered.push(`${tag}: ${lost[0].file}${lost.length > 1 ? ` and ${lost.length - 1} more` : ''}`); else covered++;
    }
  }
  const seen = new Set(), bare = [];
  const walk = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    for (const m of readFileSync(f, 'utf8').matchAll(/^\s*(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)) {
      const d = m[1] ?? m[2];
      if (!d.startsWith('.')) bare.push(`${relative(ROOT, f)} -> ${d}`); else walk(resolve(dirname(f), d));
    }
  };
  walk(DESC);
  console.log(JSON.stringify({ same, missing, differ, covered, uncovered, modules: seen.size, bare }));
  process.exit(0);
}

let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const claims = () => {
  const r = spawnSync(process.execPath, ['--stack-size=7000', fileURLToPath(import.meta.url), '--claims'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { error: (r.stderr || r.stdout).slice(-300) }; }
};

const base = claims();
if (base.error) { console.log(`FAIL the claims did not run: ${base.error}`); process.exit(1); }
// No target's tree fetched (CI): the two claims about reading a target have nothing to read, so they and their controls
// say nothing (tools/gate-skip.mjs); the import claim needs no corpus and still runs.
const fetched = base.same > 0 || base.differ.length > 0 || !base.missing;
if (!fetched) console.log(`skip reading targets: none of the ${base.missing} targets and variants is fetched`);
if (fetched) check(base.same > 0 && !base.differ.length, `the page's asynchronous reading gives Node's units: ${base.same} targets and variants${base.missing ? ` (${base.missing} refused by both)` : ''}${base.differ.length ? `; DIFFER: ${base.differ.slice(0, 3).join(', ')}` : ''}`);
if (fetched) check(base.covered > 0 && !base.uncovered.length, `reads names every unit's file: ${base.covered} targets${base.uncovered.length ? `; MISSING: ${base.uncovered.slice(0, 3).join(', ')}` : ''}`);
check(base.modules > 1 && !base.bare.length, `target-desc.js and the ${base.modules - 1} modules it imports import only relative modules${base.bare.length ? `: ${base.bare.slice(0, 3).join(', ')}` : ''}`);

const original = readFileSync(DESC, 'utf8');
const MUT = [
  ['the asynchronous driver dropping a read\'s answer', "    next = gen.next(await (q.read !== undefined ? read(q.read) : list(q.list)));",
    "    const answer = await (q.read !== undefined ? read(q.read) : list(q.list)); next = gen.next(q.read && reads.length % 7 === 3 ? null : answer);", (r) => r.differ?.length > 0, 'corpus'],
  ['reads not recording files', "    reads.push(q.read ?? `${q.list}/`);\n    next = gen.next(await", "    if (!q.read) reads.push(`${q.list}/`);\n    next = gen.next(await", (r) => r.uncovered?.length > 0, 'corpus'],
  ['a node: import', "import { envVars } from './env/registry.js';", "import { envVars } from './env/registry.js';\nimport 'node:fs';", (r) => r.bare?.length > 0],
];
try {
  for (const [name, from, to, red, needs] of MUT) {
    if (needs === 'corpus' && !fetched) continue;
    if (!original.includes(from)) { check(false, `control ${name}: the pattern is gone`); continue; }
    writeFileSync(DESC, original.replace(from, to));
    const r = claims();
    check(red(r), `control: ${name} -- ${red(r) ? 'turns its claim red' : `went UNNOTICED${r.error ? ` (${r.error.slice(0, 80)})` : ''}`}`);
  }
} finally { writeFileSync(DESC, original); }

console.log(bad ? `\ngate-target-desc: ${bad} FAILED` : fetched ? '\ngate-target-desc: a page reads a target as Node does, its reads cover the units, it needs no Node, and the controls turn red' : '\ngate-target-desc: it needs no Node, and its control turns red (no target fetched to read)');
process.exit(bad ? 1 : 0);
