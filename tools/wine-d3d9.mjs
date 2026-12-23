// wine-d3d9.mjs — a unit of Wine 8.0's d3d9 tests, built for gate-d3d9-device.mjs and gate-d3d9-visual.mjs.
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { buildTarget } from '../src/target.js';
import { snapshotProgram } from '../src/compile.js';
import { skip } from './gate-skip.mjs';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TESTS = join(ROOT, 'corpus', 'wine-8.0-d3d9-tests'), MIRAGE = process.env.PRISM_MIRAGE || join(ROOT, '..', 'mirage');

/** { snap, mirage, work, owner }: the program, a copy of MIRAGE's HEAD, a work directory, each line's test function. */
export function wineUnit(unit) {
  if (!existsSync(join(TESTS, `${unit}.c`))) skip('corpus/wine-8.0-d3d9-tests is not here');
  if (!existsSync(join(MIRAGE, '.git'))) skip('MIRAGE is not beside PRISM (its user32 opens the windows)');
  const work = join(ROOT, '.oracle', `d3d9-${unit}`); rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true });
  writeFileSync(join(work, 'testlist.c'), '#define WIN32_LEAN_AND_MEAN\n#include <windows.h>\n#define STANDALONE\n#include "wine/test.h"\n'
    + `extern void func_${unit}(void);\nconst struct test winetest_testlist[] = { { "${unit}", func_${unit} }, { 0, 0 } };\n`);
  writeFileSync(join(work, 'dxguid.c'), '#include <windows.h>\n#include <initguid.h>\n#include <d3d9.h>\n');   // -ldxguid
  const from = (p) => relative(work, p);
  let snap;
  buildTarget({ name: `wine-d3d9-${unit}`, dir: work, units: { list: ['testlist.c', 'dxguid.c', from(join(ROOT, 'tools', 'oracle', 'wine-glue.c')), from(join(TESTS, `${unit}.c`))] },
    include: [from(join(TESTS, 'include')), from(TESTS)], defines: { __WINESRC__: '1' }, env: ['stdio', 'win32', 'd3d9'],
    generated: ['src/env/wide.c', 'src/env/win32-app.c', 'src/env/win32.c', 'src/env/win32-gui.c', 'src/env/d3d9.c'], compile: { memory: 512, collect: true, gcc: '12' } },
  { root: ROOT, onProgram: (p) => { if (p.failures?.length) throw new Error(`refused: ${p.failures.map((f) => f.fn).join(' ')}`); snap = snapshotProgram(p); } });
  // MIRAGE at its HEAD, a copy per commit, as tools/gate-win32-host.mjs keeps them
  const head = execFileSync('git', ['-C', MIRAGE, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim(), mirage = join(ROOT, '.oracle', 'mirage-win32', head);
  if (!existsSync(join(mirage, 'vendor', 'prism'))) {
    mkdirSync(join(mirage, 'vendor'), { recursive: true });
    execFileSync('tar', ['-x', '-C', mirage], { input: execFileSync('git', ['-C', MIRAGE, 'archive', 'HEAD', 'src', 'tools', 'package.json'], { maxBuffer: 1 << 30 }) });
    symlinkSync(ROOT, join(mirage, 'vendor', 'prism'));
  }
  const owner = [];
  readFileSync(join(TESTS, `${unit}.c`), 'utf8').split('\n').forEach((l, i) => { owner[i + 1] = /^(?:static )?\w[\w *]*?\b(\w+)\([^;]*\)?\s*$/.exec(l)?.[1] ?? owner[i]; });
  return { snap, mirage, work, owner };
}

/** What the unit printed: its failures by test function, the tests it skipped, its last line. */
export function results(unit, text, owner, error = '') {
  const out = text.split('\n'), failed = new Map(), at = new RegExp(`${unit}\\.c:(\\d+): Test failed: (.*)`);
  for (const l of out) { const m = at.exec(l); if (m) { const f = owner[+m[1]]; failed.set(f, [...(failed.get(f) ?? []), `${m[1]}: ${m[2]}`]); } }
  return { error, failed, skipped: out.filter((l) => /Tests skipped/.test(l)).map((l) => l.replace(/^.*?\.c:(\d+): Tests skipped: /, '$1 ')), summary: out.find((l) => /tests executed/.test(l)) ?? '' };
}

/** The checks both gates make of a run, against `open`: { function: [failures, why] }. */
export function judge(report, real, open, atLeast) {
  report(!real.error && +/(\d+) tests executed/.exec(real.summary)?.[1] > atLeast, 'the unit runs to its end', real.error || real.summary.replace(/^.*?: /, ''));
  const other = [...real.failed].filter(([f]) => !(f in open));
  report(!other.length, 'no test function fails but the open ones', other.map(([f, l]) => `${f} ${l.length} (${l[0]})`).join('; ').slice(0, 600));
  const moved = Object.entries(open).filter(([f, [n]]) => (real.failed.get(f)?.length ?? 0) !== n).map(([f, [n]]) => `${f} ${n} -> ${real.failed.get(f)?.length ?? 0}`);
  report(!moved.length, 'the open functions have the failures counted here, no more and no fewer', moved.join(', '));
  for (const [f, l] of real.failed) if (f in open) { console.log(`     open: ${f} ${l.length}  ${open[f][1]}`); if (process.argv.includes('--list')) for (const x of l) console.log(`           ${x}`); }
  console.log(`     skipped by the unit: ${real.skipped.join(' | ')}`);
}
