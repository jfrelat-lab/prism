// gate-safepoint-census.mjs — which loops keep their safepoint, program by program, held to a golden.
//
// gate-safepoint holds the RULE on small shapes. This holds what the rule DOES to the real programs:
// every target that asks for safepoints (its targets/*.json `compile.safepoints`, or a web/programs
// entry's `safepoints`) is compiled with `safepoints: 'lean'`, and each function's loops are counted
// in two kinds, read off the emitted code:
//
//   checked  `if(--M.spBudget<0)M.sp_(id)` on the back edge: the loop can wait, every turn yields
//   exempt   `{const $spT=...;if($spT>0&&(M.spBudget-=$spT)<0)M.sp_(id)}` before it: proved to end
//
// The census goes to goldens/safepoint-census.json. Any difference fails, named by target and
// function, and a loop moving from checked to exempt is called out first: that is the direction in
// which a waiting loop can stop yielding (a game frozen on its title screen), where the other is
// only a cost. A change of the rule (src/backend/emit.js countedFor) is accepted with --write, after
// reading the list it prints.
//
// Red controls: (1) the comparison itself -- one checked loop of the measured census moved to
// exempt must be reported, as a checked→exempt move; (2) the compiler -- two mutated emit.js
// (lean instruments nothing; lean exempts nothing), loaded in a child process through a module
// hook, must each change the census of the smallest target.
//
//   node --stack-size=7000 tools/gate-safepoint-census.mjs [--only=a,b] [--write] [--no-controls]
import { readFileSync, writeFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SELF = fileURLToPath(import.meta.url);
const GOLDEN = join(ROOT, 'goldens', 'safepoint-census.json');
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const flag = (k) => process.argv.includes(`--${k}`);

const EDGE = /if\(--M\.spBudget<0\)M\.sp_\((\d+)/g;
const ENTRY = /\(M\.spBudget-=\$spT\)<0\)M\.sp_\((\d+)/g;

/** The targets that ask for safepoints, from both places a program can ask. */
function optedIn() {
  const out = new Set();
  for (const f of readdirSync(join(ROOT, 'targets')).filter((x) => x.endsWith('.json'))) {
    const t = JSON.parse(readFileSync(join(ROOT, 'targets', f), 'utf8'));
    if (t.compile?.safepoints) out.add(f.replace(/\.json$/, ''));
  }
  for (const f of readdirSync(join(ROOT, 'web', 'programs')).filter((x) => x.endsWith('.json'))) {
    const p = JSON.parse(readFileSync(join(ROOT, 'web', 'programs', f), 'utf8'));
    if (p.safepoints && p.target) out.add(String(p.target).split(':')[0]);
  }
  return [...out].sort();
}

/** One target's census: { functions: { name: [checked, exempt] }, checked, exempt }. */
async function census(name) {
  const { loadTarget, buildTarget } = await import('../src/target.js');
  const target = loadTarget(join(ROOT, 'targets', `${name}.json`));
  let program = null;
  buildTarget(target, { root: ROOT, compile: { safepoints: 'lean' }, onProgram: (p) => { program = p; } });
  if (!program) throw new Error('the build produced no program');
  const names = program.mod.safepoints;
  const functions = {};
  let checked = 0, exempt = 0;
  const count = (re, slot) => {
    for (const m of program.src.matchAll(re)) {
      const fn = String(names[+m[1]] ?? `?${m[1]}`).replace(/#\d+$/, '');
      (functions[fn] ??= [0, 0])[slot]++;
      if (slot) exempt++; else checked++;
    }
  };
  count(EDGE, 0);
  count(ENTRY, 1);
  /*
   * An id in the table and not in the code belongs to a function that failed to emit after its loops
   * were numbered (Catacomb 3-D's FizzleFade, whose inline assembly the build refuses): counted apart,
   * and only accepted when that function IS among the build's failures.
   */
  const inCode = new Set([...program.src.matchAll(/M\.sp_\((\d+)/g)].map((m) => +m[1]));
  const failed = new Set((program.failures ?? []).map((f) => f.fn ?? f.name));
  const lost = names.filter((_, i) => !inCode.has(i)).map((n) => String(n).replace(/#\d+$/, ''));
  // A static's emitted name carries its unit's tag (`<tag>$_MIDI_ServiceRoutine` for `_MIDI_ServiceRoutine`); the failure list has the C name.
  const stray = lost.filter((fn) => !failed.has(fn) && !failed.has(fn.replace(/^.*\$/, '')));
  if (stray.length) throw new Error(`safepoints in the table, not in the code, of functions that did not fail: ${[...new Set(stray)].join(' ')}`);
  if (checked + exempt + lost.length !== names.length) throw new Error(`${checked + exempt} safepoints read off the code in the two known shapes, ${names.length - lost.length} in it`);
  const sorted = Object.fromEntries(Object.keys(functions).sort().map((k) => [k, functions[k]]));
  return { checked, exempt, notEmitted: lost.length, functions: sorted };
}

/** Differences between two censuses of one target, checked→exempt moves first. */
function diff(want, got) {
  const moves = [], others = [];
  for (const fn of new Set([...Object.keys(want.functions), ...Object.keys(got.functions)])) {
    const [wc, we] = want.functions[fn] ?? [0, 0], [gc, ge] = got.functions[fn] ?? [0, 0];
    if (wc === gc && we === ge) continue;
    const line = `${fn}: checked ${wc}→${gc}, exempt ${we}→${ge}`;
    (gc < wc && ge > we ? moves : others).push(line);
  }
  return { moves, others };
}

// ---------------------------------------------------------------- child: one census, as JSON
if (process.argv[2] === '--child') {
  const r = await census(process.argv[3]).catch((e) => ({ error: e.message.split('\n')[0] }));
  process.stdout.write(JSON.stringify(r));
  process.exit(0);
}

const runChild = (name, hook = null) => {
  const r = spawnSync(process.execPath, ['--stack-size=7000', ...(hook ? ['--import', pathToFileURL(hook).href] : []), SELF, '--child', name],
    { encoding: 'utf8', maxBuffer: 1 << 28 });
  try { return JSON.parse(r.stdout); } catch { return { error: (r.stderr || r.stdout || `exit ${r.status}`).split('\n').slice(0, 3).join(' | ') }; }
};

const only = arg('only')?.split(',');
const names = optedIn().filter((n) => !only || only.includes(n));
const golden = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : { targets: {} };
const measured = {};
let bad = 0;

console.log(`${names.length} targets ask for safepoints: ${names.join(' ')}\n`);
for (const name of names) {
  const t0 = Date.now();
  const got = runChild(name);
  const s = ((Date.now() - t0) / 1000).toFixed(0);
  if (got.error) { console.log(`FAIL ${name}: ${got.error} (${s} s)`); bad++; continue; }
  measured[name] = got;
  const fns = Object.keys(got.functions).length;
  const head = `${name}: ${got.checked + got.exempt} loops in ${fns} functions, ${got.checked} checked, ${got.exempt} exempt (${s} s)`;
  const want = golden.targets[name];
  if (!want) { console.log(`${flag('write') ? 'new ' : 'FAIL'} ${head} -- not in the golden`); if (!flag('write')) bad++; continue; }
  const { moves, others } = diff(want, got);
  if (!moves.length && !others.length) { console.log(`ok   ${head}`); continue; }
  console.log(`${flag('write') ? 'chg ' : 'FAIL'} ${head}`);
  for (const l of moves) console.log(`       checked→exempt  ${l}`);
  for (const l of others.slice(0, 40)) console.log(`       ${l}`);
  if (others.length > 40) console.log(`       ... ${others.length - 40} more (${others.length} in all)`);
  if (!flag('write')) bad++;
}

if (flag('write')) {
  const out = { _about: 'tools/gate-safepoint-census.mjs: per target asking for safepoints, compiled with safepoints:\'lean\', each function\'s loops as [checked, exempt].', targets: { ...golden.targets, ...measured } };
  writeFileSync(GOLDEN, `${JSON.stringify(out, null, 1)}\n`);
  console.log(`\nwrote ${GOLDEN}`);
}

if (!flag('no-controls') && Object.keys(measured).length) {
  console.log('\nred controls:');
  // (1) The comparison: one checked loop moved to exempt must be reported as such.
  const [t, c] = Object.entries(measured).find(([, v]) => Object.values(v.functions).some(([k]) => k > 0)) ?? [];
  if (t) {
    const fn = Object.keys(c.functions).find((k) => c.functions[k][0] > 0);
    const moved = { ...c, functions: { ...c.functions, [fn]: [c.functions[fn][0] - 1, c.functions[fn][1] + 1] } };
    const { moves } = diff(c, moved);
    const ok = moves.length === 1 && moves[0].startsWith(`${fn}:`);
    console.log(`${ok ? 'ok  ' : 'FAIL'} control "one checked loop of ${t} made exempt" is reported as a checked→exempt move`);
    if (!ok) bad++;
  }
  // (2) The compiler: mutated emit.js, loaded through a resolve hook, must change the smallest census.
  const small = Object.entries(measured).sort((a, b) => (a[1].checked + a[1].exempt) - (b[1].checked + b[1].exempt))
    .find(([, v]) => v.checked > 0 && v.exempt > 0);
  if (!small) { console.log('FAIL no measured target has both checked and exempt loops to mutate'); bad++; }
  else {
    const [sname, sref] = small;
    const emitPath = join(ROOT, 'src', 'backend', 'emit.js');
    const emitSrc = readFileSync(emitPath, 'utf8');
    const mEmit = join(ROOT, 'src', 'backend', '.gate-census-mutant-emit.js');
    const hook = join(ROOT, 'src', '.gate-census-hook.mjs');
    const MUTANTS = [
      { name: 'lean instruments nothing', from: "    if (!this.ctx.safepoints) return '';\n", to: "    if (!this.ctx.safepoints || this.ctx.safepoints === 'lean') return '';\n" },
      { name: 'lean exempts nothing', from: '  const st = s.step;\n  if (!s.cond || !st) return null;\n', to: '  return null;\n' },
    ];
    writeFileSync(hook, [
      "import { register } from 'node:module';",
      `register(${JSON.stringify(pathToFileURL(join(ROOT, 'src', '.gate-census-loader.mjs')).href)});`,
    ].join('\n'));
    writeFileSync(join(ROOT, 'src', '.gate-census-loader.mjs'), [
      `const REAL = ${JSON.stringify(pathToFileURL(emitPath).href)}, MUT = ${JSON.stringify(pathToFileURL(mEmit).href)};`,
      'export async function resolve(spec, ctx, next) { const r = await next(spec, ctx); return r.url === REAL ? { ...r, url: MUT } : r; }',
    ].join('\n'));
    try {
      for (const m of MUTANTS) {
        const e = emitSrc.replace(m.from, m.to);
        if (e === emitSrc) { console.log(`FAIL control "${m.name}": could not place the mutation (the source changed?)`); bad++; continue; }
        writeFileSync(mEmit, e);
        const got = runChild(sname, hook);
        const d = got.error ? null : diff(sref, got);
        const red = !!got.error || d.moves.length + d.others.length > 0;
        console.log(`${red ? 'ok  ' : 'FAIL'} control "${m.name}" changes ${sname}'s census (${got.error ?? `${got.checked} checked, ${got.exempt} exempt`})`);
        if (!red) bad++;
      }
    } finally {
      for (const f of [mEmit, hook, join(ROOT, 'src', '.gate-census-loader.mjs')]) rmSync(f, { force: true });
    }
  }
}

console.log(bad ? `\n${bad} check(s) failed` : `\nsafepoint census: ${Object.keys(measured).length} targets as pinned${flag('no-controls') ? '' : ', and each control turns red'}`);
process.exit(bad ? 1 : 0);
