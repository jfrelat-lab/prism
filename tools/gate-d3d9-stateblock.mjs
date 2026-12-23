// gate-d3d9-stateblock.mjs — a fresh Direct3D 9 device's states, and its state blocks, against Wine's.
//
//   node tools/gate-d3d9-stateblock.mjs [--capture]
//
// src/env/d3d9-com.js keeps every render state, texture stage state and sampler state a program can read back,
// and the state blocks that capture and apply them. Three checks, each run on the headless device (no WebGL):
//   - tools/oracle/d3d9defaults.c, compiled by PRISM, prints what a new device reads: it must equal
//     goldens/d3d9-defaults-wine.txt, the same program built by winegcc and run under Wine 8.0;
//   - tools/oracle/d3d9sbsets.c prints which states each kind of block (all, vertex, pixel) holds, by changing
//     one and applying the block: it must equal goldens/d3d9-sbsets-wine.txt;
//   - when corpus/wine-8.0-d3d9-tests is there, Wine's own stateblock test unit, compiled by PRISM, must
//     report what it reports under Wine: 14738 tests, 0 failures. It is the one that records blocks
//     (BeginStateBlock/EndStateBlock), captures into them and switches render targets in between.
// Only states <d3d9.h> names are compared: what a device answers for an undefined one is not D3D9's.
// RED CONTROLS, each a mutated copy of d3d9-com.js under a copy of src/: no render-state defaults; the vertex
// block holding the pixel block's render states; setters writing through to the device while it records;
// Capture keeping what the block had. Each must turn its check red.
// --capture rebuilds both probes in the prism-oracle container and rewrites the two goldens from Wine's run.
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, cpSync, copyFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildTarget } from '../src/target.js';
import { snapshotProgram, loadSnapshot, bindLateBuiltins } from '../src/compile.js';
import { D3D9_H } from '../src/env/headers-d3d9.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WINE_TESTS = join(ROOT, 'corpus', 'wine-8.0-d3d9-tests');
const ENV = ['stdio', 'd3d9'];
const GOLDEN = { d3d9defaults: 'goldens/d3d9-defaults-wine.txt', d3d9sbsets: 'goldens/d3d9-sbsets-wine.txt' };

if (process.argv.includes('--capture')) {
  const sh = (c) => execSync(`docker exec prism-oracle sh -c '${c}'`, { encoding: 'utf8', timeout: 600000 });
  for (const [probe, golden] of Object.entries(GOLDEN)) {
    copyFileSync(join(ROOT, 'tools', 'oracle', `${probe}.c`), join(ROOT, '.oracle', 'wine', `${probe}.c`));
    sh(`cd /work/wine && /usr/lib/wine/winegcc -m32 -O1 -o ${probe}.exe ${probe}.c -ld3d9 2>&1 | grep -v warning; true`);
    const out = sh(`cd /work/wine && WINEPREFIX=/root/.wine DISPLAY=:7 WINEDEBUG=-all WINEDLLOVERRIDES=mscoree,mshtml= wine ./${probe}.exe 2>&1`);
    writeFileSync(join(ROOT, golden), out.replace(/\r/g, ''));
    console.log(`${golden}: ${out.split('\n').length - 1} lines from Wine`);
  }
  process.exit(0);
}

let failures = 0;
const check = (ok, what, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${!ok && detail ? `\n        ${detail}` : ''}`);
};

// The states <d3d9.h> names, by kind.
const named = (prefix) => new Set([...D3D9_H.matchAll(new RegExp(`\\b${prefix}[A-Z0-9_]+\\s*=\\s*(0x[0-9a-fA-F]+|\\d+)`, 'g'))]
  .filter((m) => !/FORCE_DWORD/.test(m[0])).map((m) => parseInt(m[1])));
const NAMED = { rs: named('D3DRS_'), tss: named('D3DTSS_'), ss: named('D3DSAMP_') };
// `rs 7 1`, `tss 0 1 4`, `all rs 7 1`, `nodepth rs 7 0`: a render state follows its kind, a stage or sampler state
// follows the stage or sampler.
const keep = (line) => {
  const w = line.split(' '), k = w.findIndex((x) => x in NAMED);
  if (k < 0) return /^(all|vertex|pixel) /.test(line);
  return NAMED[w[k]].has(parseInt(w[w[k] === 'rs' ? k + 1 : k + 2], 16));
};
const lines = (text) => text.split('\n').filter((l) => /^(rs|tss|ss|nodepth|all|vertex|pixel) /.test(l) && keep(l));

// ---- build: each program once, as a snapshot every run loads fresh
const snaps = {};
const build = (name, target) => buildTarget(target, { root: ROOT, onProgram: (p) => {
  if (p.failures?.length) throw new Error(`${name}: ${p.failures.map((f) => f.fn).join(' ')} refused`);
  snaps[name] = snapshotProgram(p);
} });
const generated = ['src/env/win32-app.c', 'src/env/win32.c', 'src/env/win32-gui.c', 'src/env/d3d9.c'];
for (const probe of Object.keys(GOLDEN))
  build(probe, { name: probe, dir: 'tools/oracle', units: { list: [`${probe}.c`] }, generated, env: ENV, compile: { memory: 32 } });
const work = mkdtempSync(join(tmpdir(), 'gate-d3d9-stateblock-'));
const haveWine = existsSync(join(WINE_TESTS, 'stateblock.c')) && existsSync(join(WINE_TESTS, 'include', 'wine', 'debug.h'));
if (haveWine) {
  // the testlist Wine's makedep writes for a one-unit test program
  writeFileSync(join(work, 'testlist.c'), '#define WIN32_LEAN_AND_MEAN\n#include <windows.h>\n#define STANDALONE\n#include "wine/test.h"\n'
    + 'extern void func_stateblock(void);\nconst struct test winetest_testlist[] = { { "stateblock", func_stateblock }, { 0, 0 } };\n');
  copyFileSync(join(ROOT, 'tools', 'oracle', 'wine-glue.c'), join(work, 'wine-glue.c'));
  build('stateblock', { name: 'wine-d3d9-stateblock', dir: work, units: { list: ['testlist.c', 'wine-glue.c', relative(work, join(WINE_TESTS, 'stateblock.c'))] },
    include: [relative(work, join(WINE_TESTS, 'include')), relative(work, WINE_TESTS)], defines: { __WINESRC__: '1' }, generated, env: ENV, compile: { memory: 64, gcc: '12' } });
}

// ---- run: a snapshot on the d3d9 environment of `src` (the tree's own, or a mutated copy)
async function runAll(src) {
  const { buildEnv } = await import(pathToFileURL(join(src, 'env', 'registry.js')).href);
  const run = (name, args) => {
    const program = loadSnapshot(snaps[name]);
    buildEnv(program.M, ENV, { stdio: { files: {} }, d3d9: {} });
    bindLateBuiltins(program);
    let error = '';
    try { program.run(args); } catch (e) { error = String(e.message || e); }
    return { out: program.M.output(), error };
  };
  const r = {};
  for (const probe of Object.keys(GOLDEN)) {
    const { out, error } = run(probe, [`${probe}.exe`]);
    const got = lines(out), want = lines(readFileSync(join(ROOT, GOLDEN[probe]), 'utf8'));
    const diff = want.map((l, i) => (l !== got[i] ? `${l}  /  PRISM ${got[i] ?? '(nothing)'}` : null)).filter(Boolean);
    r[probe] = { ok: !error && got.length === want.length && !diff.length, n: want.length, detail: error || `${diff.length} differ: ${diff.slice(0, 4).join('; ')}` };
  }
  if (haveWine) {
    const { out, error } = run('stateblock', ['d3d9_test.exe', 'stateblock']);
    const summary = out.match(/stateblock: (\d+) tests executed \(\d+ marked as todo, \d+ as flaky, (\d+) failures?\)/);
    r.stateblock = { ok: !error && summary?.[1] === '14738' && summary?.[2] === '0', summary: summary?.[0] ?? '(no summary)',
      detail: error || out.split('\n').filter((l) => /Test failed/.test(l)).slice(0, 3).join(' | ') };
  }
  return r;
}

try {
  const real = await runAll(join(ROOT, 'src'));
  check(real.d3d9defaults.ok, `a fresh device reads as under Wine: ${real.d3d9defaults.n} named render, stage and sampler states, POINTSIZE_MAX the caps', ZENABLE without a depth buffer`, real.d3d9defaults.detail);
  check(real.d3d9sbsets.ok, `the states each kind of state block holds are Wine's: ${real.d3d9sbsets.n} (all, vertex, pixel) x state`, real.d3d9sbsets.detail);
  if (haveWine) check(real.stateblock.ok, `Wine's stateblock unit as under Wine: ${real.stateblock.summary}`, real.stateblock.detail);
  else console.log('skip Wine\'s stateblock unit: corpus/wine-8.0-d3d9-tests (with include/wine/debug.h) is not here');

  // ---- red controls: each mutation in a copy of src/, and the check it must turn red
  const MUTATIONS = [
    ['no render-state defaults', 'const rs = new Map(RS_DEFAULTS),', 'const rs = new Map(),', 'd3d9defaults'],
    ['the vertex block holds the pixel render states', '3: { rs: RS_VERTEX,', '3: { rs: RS_PIXEL,', 'd3d9sbsets'],
    ['setters write through to the device while it records', 'if (!rec) return set(self, ...a);', 'return set(self, ...a);', 'stateblock'],
    ['Capture keeps what the block had', 'for (const [key, v] of ob.slots) ob.slots.set(key, slotGet(d, key, v));', '', 'stateblock'],
  ];
  const original = readFileSync(join(ROOT, 'src', 'env', 'd3d9-com.js'), 'utf8');
  for (const [what, from, to, which] of MUTATIONS) {
    if (which === 'stateblock' && !haveWine) { console.log(`skip control: ${what} (needs Wine's stateblock unit)`); continue; }
    if (!original.includes(from)) { check(false, `control: ${what}`, `the text to mutate is not in d3d9-com.js: ${from}`); continue; }
    const copy = join(work, `src-${MUTATIONS.findIndex((m) => m[0] === what)}`);
    cpSync(join(ROOT, 'src'), copy, { recursive: true });
    writeFileSync(join(copy, 'env', 'd3d9-com.js'), original.replace(from, to));
    const r = await runAll(copy);
    check(!r[which].ok, `control: ${what} turns ${which} red`, r[which].summary ?? '');
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} FAILED` : '\nall pass');
process.exit(failures ? 1 : 0);
