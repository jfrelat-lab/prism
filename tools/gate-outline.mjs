// gate-outline.mjs — a huge switch's arms outlined into functions of their own (src/backend/outline.js)
// change nothing a program computes, and do happen where they must.
//
//   node tools/gate-outline.mjs
//
// THE CLAIMS
//   1. tests/outline/interp.c -- a dispatch switch with every way out of an arm: fall-through, break,
//      continue, return with a value from the arm and from a loop inside it, a nested switch, a goto out
//      of the loop (structure.js's labelled break), two labels on one arm, an arm-local, the enclosing
//      function's locals read and written -- prints what i386 gcc's build prints, with every arm
//      outlined (thresholds forced to 1 through PRISM_OUTLINE) and without any.
//   2. Forced, all 11 of its arms are outlined; at the default thresholds none is (it is small).
//   3. DOSBox's CPU_Core_Normal_Run, when the corpus is there, is outlined at the default thresholds and
//      left under V8's limit: its emitted JavaScript under 120 KB (it is 950 KB whole).
//   4. tests/outline/regions.c -- functions with no switch, whose runs of statements are moved out as
//      REGIONS (outlineRegions: locals copied in and back, not pinned) -- prints what gcc's build prints
//      with regions forced at two sizes (regions inside regions among them) and with none; at the
//      default thresholds none is moved out.
//   5. tests/outline/wrapped-decl.c, regions forced at both sizes: a labelled block's declarations stay where
//      the statements after the block name them.
// RED CONTROLS, each a mutated outline.js loaded through a resolve hook: a `continue` taken for a local
// jump (its exit lost), fall-through turned into a break, the enclosing function's locals left out of
// memory (`refs` empty), an arm's own labelled block (structure.js's) taken for a way out of the arm.
// Each must change interp.c's output or fail its build. For regions, on regions.c: the locals a region
// assigns not copied back, an inner region's ways out not rewritten for the region around it (its body
// rewritten instead), a C return among the ways out not marked as one. On wrapped-decl.c: a labelled block
// taken out with its declarations.
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SELF = fileURLToPath(import.meta.url);
const INTERP = join(ROOT, 'tests', 'outline', 'interp.c');
const REGIONS = join(ROOT, 'tests', 'outline', 'regions.c');
const WRAPPED = join(ROOT, 'tests', 'outline', 'wrapped-decl.c');

// The child: interp.c on PRISM, its output and how many arms were outlined.
if (process.argv[2] === '--child') {
  const { compileProgram } = await import('../src/compile.js');
  const { installStdio } = await import('../src/env/stdio.js');
  const file = process.argv[3] ?? INTERP;
  let out;
  try {
    const p = compileProgram([{ file: 'interp.c', source: readFileSync(file, 'utf8') }], { memory: 4 << 20 });
    installStdio(p.M, {});
    out = { stdout: p.run(['interp']).stdout, arms: (p.src.match(/^function \S*__prism_arm\d+\(/gm) ?? []).length,
      regions: (p.src.match(/^function \S*__prism_rgn\d+\(/gm) ?? []).length,
      nested: (p.src.match(/^function \S*__prism_rgn\d+__prism_rgn\d+\(/gm) ?? []).length };
  } catch (e) { out = { error: String(e.message).split('\n')[0] }; }
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}
// The child for claim 3: DOSBox's core, emitted.
if (process.argv[2] === '--dosbox') {
  const { loadTarget, buildTarget } = await import('../src/target.js');
  const { program } = buildTarget(loadTarget(join(ROOT, 'targets', 'dosbox.json')), { root: ROOT });
  const at = program.src.indexOf('function _Z19CPU_Core_Normal_Runv(');
  const end = program.src.indexOf('\nfunction ', at + 10);
  process.stdout.write(JSON.stringify({ kb: (end - at) / 1024, arms: (program.src.match(/^function _Z19CPU_Core_Normal_Runv\S*__prism_arm\d+\(/gm) ?? []).length }));
  process.exit(0);
}

const child = (env = {}, hook = null, file = INTERP) => {
  const r = spawnSync(process.execPath, [...(hook ? ['--import', pathToFileURL(hook).href] : []), SELF, '--child', file],
    { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 1 << 24 });
  try { return JSON.parse(r.stdout); } catch { return { error: (r.stderr || `exit ${r.status}`).split('\n').find(Boolean) }; }
};

let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };

const { compileRun } = await import('./oracle.mjs');
const native = compileRun(readFileSync(INTERP, 'utf8'));
if (native.code !== 0) { console.log(`SKIP: the oracle could not run interp.c: ${(native.stderr || native.stdout).split('\n')[0]}`); process.exit(77); }
const FORCE = { PRISM_OUTLINE: '1,1,1' };
const forced = child(FORCE), plain = child();
check(forced.stdout === native.stdout, `interp.c, every arm outlined, prints what gcc's build prints${forced.stdout === native.stdout ? '' : `: ${JSON.stringify(forced.error ?? forced.stdout)} against ${JSON.stringify(native.stdout)}`}`);
check(plain.stdout === native.stdout, 'interp.c, nothing outlined, prints the same');
check(forced.arms === 11 && plain.arms === 0, `forced, ${forced.arms} of its 11 arms are outlined; at the default thresholds ${plain.arms}`);

const nativeR = compileRun(readFileSync(REGIONS, 'utf8'));
if (nativeR.code !== 0) { console.log(`SKIP: the oracle could not run regions.c: ${(nativeR.stderr || nativeR.stdout).split('\n')[0]}`); process.exit(77); }
// switch arms off (their thresholds out of reach), every function a candidate, regions of at most 12 or 40 nodes
const RFORCE = [{ PRISM_OUTLINE: '1,999999999,999999999,12,1' }, { PRISM_OUTLINE: '1,999999999,999999999,40,1' }];
let nestedAll = 0;
for (const env of RFORCE) {
  const r = child(env, null, REGIONS);
  nestedAll += r.nested ?? 0;
  check(r.stdout === nativeR.stdout, `regions.c, regions forced (${env.PRISM_OUTLINE}), prints what gcc's build prints${r.stdout === nativeR.stdout ? '' : `: ${JSON.stringify(r.error ?? r.stdout)} against ${JSON.stringify(nativeR.stdout)}`}`);
  check(r.regions >= 10, `  ${r.regions} regions moved out, ${r.nested} of them inside another`);
}
check(nestedAll >= 1, `regions inside regions among them: ${nestedAll}`);
const rplain = child({}, null, REGIONS);
check(rplain.stdout === nativeR.stdout && rplain.regions === 0, `regions.c at the default thresholds: the same output, ${rplain.regions} regions`);

const nativeW = compileRun(readFileSync(WRAPPED, 'utf8'));
const WFORCE = [{ PRISM_OUTLINE: '20,20,20,20,10' }, { PRISM_OUTLINE: '60,60,60,60,20' }];
for (const env of WFORCE) {
  const r = child(env, null, WRAPPED);
  check(nativeW.code === 0 && r.stdout === nativeW.stdout && r.regions >= 1, `wrapped-decl.c, regions forced (${env.PRISM_OUTLINE}), prints what gcc's build prints, ${r.regions} moved out${r.error ? `: ${r.error}` : ''}`);
}

if (existsSync(join(ROOT, 'corpus', 'dosbox'))) {
  const r = spawnSync(process.execPath, ['--stack-size=7000', SELF, '--dosbox'], { encoding: 'utf8', maxBuffer: 1 << 24, timeout: 900000 });
  let d = null; try { d = JSON.parse(r.stdout); } catch { /* reported below */ }
  check(d && d.arms > 100 && d.kb < 120, d ? `DOSBox's CPU_Core_Normal_Run: ${d.arms} arms outlined, ${d.kb.toFixed(0)} KB of JavaScript left` : `DOSBox did not build: ${(r.stderr || '').split('\n').find(Boolean)}`);
} else console.log('skip DOSBox (no corpus/dosbox)');

// The controls.
const OUTLINE = join(ROOT, 'src', 'backend', 'outline.js');
const src = readFileSync(OUTLINE, 'utf8');
const MUTATIONS = {
  'a continue taken for a local jump': [": node.n === 'continue' ? ctx.loop > 0 : false;", ": node.n === 'continue' ? true : false;"],
  'fall-through turned into a break': ["body: { n: 'block', items: [...copied, { n: 'return', expr: num(0) }] } };", "body: { n: 'block', items: [...copied, { n: 'return', expr: num(codeOf({ n: 'break' })) }] } };"],
  "the enclosing function's locals left out of memory": ["const refs = new Set([...named].filter((n) => !declared.has(n) && opts.localNames.has(n)));", 'const refs = new Set();'],
  "an arm's own labelled block taken for a way out": ["    if (x.n === 'lwrap') inside.add(x.label);", ''],
};
const mutant = join(ROOT, 'src', 'backend', '.gate-outline-mutant.js');
const hook = join(ROOT, 'src', '.gate-outline-hook.mjs'), loader = join(ROOT, 'src', '.gate-outline-loader.mjs');
writeFileSync(hook, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(loader).href)});\n`);
writeFileSync(loader, [
  `const FROM = ${JSON.stringify(pathToFileURL(OUTLINE).href)}, TO = ${JSON.stringify(pathToFileURL(mutant).href)};`,
  'export async function resolve(spec, ctx, next) { const r = await next(spec, ctx); return r.url === FROM ? { ...r, url: TO } : r; }',
].join('\n'));
const RMUTATIONS = {
  'the locals a region assigns not copied back': ['transfer = { refs, writes: refs.filter((n) => written.has(n)) };', 'transfer = { refs, writes: [] };'],
  "an inner region's body rewritten as if its returns were the outer region's ways out": ["    if (node.n === 'outlined') return { ...node, exits: rewrite(node.exits, leave, ctx) };\n", ''],
  'a C return among the ways out not marked as one': ["exits.push(node.n === 'return' ? { n: 'return', fromC: true } : node);", "exits.push(node.n === 'return' ? { n: 'return' } : node);"],
};
try {
  for (const [name, [from, to]] of Object.entries(RMUTATIONS)) {
    if (!src.includes(from)) { check(false, `control ${name}: could not place the mutation (the source changed?)`); continue; }
    writeFileSync(mutant, src.replace(from, to));
    // under both sizes: regions inside regions come only at the larger
    const ms = RFORCE.map((env) => child(env, hook, REGIONS));
    const m = ms.find((x) => x.stdout !== nativeR.stdout) ?? ms[0];
    check(m.stdout !== nativeR.stdout, `control: ${name} -- ${m.error ? `the build fails (${m.error.slice(0, 60)})` : m.stdout !== nativeR.stdout ? 'the output differs' : 'went UNNOTICED'}${m.stdout !== nativeR.stdout ? ', and this gate sees it' : ''}`);
  }
  {
    const from = "\n    || (s.n === 'lwrap' && s.items.some(declares))";
    if (!src.includes(from)) check(false, 'control a labelled block taken out with its declarations: could not place the mutation');
    else {
      writeFileSync(mutant, src.replace(from, ''));
      const m = WFORCE.map((env) => child(env, hook, WRAPPED)).find((x) => x.stdout !== nativeW.stdout);
      check(!!m, `control: a labelled block taken out with its declarations -- ${m ? m.error ? `the build fails (${m.error.slice(0, 60)})` : 'the output differs' : 'went UNNOTICED'}`);
    }
  }
  for (const [name, [from, to]] of Object.entries(MUTATIONS)) {
    if (!src.includes(from)) { check(false, `control ${name}: could not place the mutation (the source changed?)`); continue; }
    writeFileSync(mutant, src.replace(from, to));
    const m = child(FORCE, hook);
    check(m.stdout !== native.stdout, `control: ${name} -- ${m.error ? `the build fails (${m.error.slice(0, 60)})` : m.stdout !== native.stdout ? `the output differs` : `went UNNOTICED`}${m.stdout !== native.stdout ? ', and this gate sees it' : ''}`);
  }
} finally { for (const f of [mutant, hook, loader]) rmSync(f, { force: true }); }

console.log(bad ? `\n${bad} check(s) failed` : '\noutlined arms compute what the switch computed, and the controls turn red');
process.exit(bad ? 1 : 0);
