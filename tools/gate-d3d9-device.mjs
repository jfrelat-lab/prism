// gate-d3d9-device.mjs — Wine's d3d9 device unit (corpus/wine-8.0-d3d9-tests/device.c), compiled by PRISM.
//
// 160 test functions on what a device refuses, counts, hands out and resets. Run in Node on the headless device
// model, which answers with the WebGL one's caps and formats (src/env/d3d9.js headlessAnswers), and on MIRAGE's
// user32 (src/env/win32-host.js). The expected values are Windows', as Wine's authors recorded them: the unit marks
// what Wine itself gets wrong, and such a mark does not excuse a failure here.
//
// Every test function must have no failure, but those in OPEN: how many each has, and why. One more is a regression,
// one fewer a count to lower. It cannot see pixels (Wine's visual unit does, in a page), nor a test the unit skips:
// those are printed.
//
// Red controls, each a copy of src/ with one change, must bring failures to a function that has none.
//
//   node --stack-size=7000 tools/gate-d3d9-device.mjs [--list]      --list: each failure of the open functions
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, cpSync, symlinkSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { buildTarget } from '../src/target.js';
import { snapshotProgram, loadSnapshot, bindLateBuiltins } from '../src/compile.js';
import { installRealClock } from '../src/runtime/runtime.js';
import { guestOf } from '../src/runtime/guest.js';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), TESTS = join(ROOT, 'corpus', 'wine-8.0-d3d9-tests');
const MIRAGE = process.env.PRISM_MIRAGE || join(ROOT, '..', 'mirage');
if (!existsSync(join(TESTS, 'device.c'))) skip('corpus/wine-8.0-d3d9-tests is not here');
if (!existsSync(join(MIRAGE, '.git'))) skip('MIRAGE is not beside PRISM (its user32 opens the windows)');

const OPEN = {
  test_fpu_setup: [2, 'the control word a window procedure sees during CreateDevice: no message is sent then'],
  test_wndproc: [57, 'activation messages between two applications, minimizing, display mode changes, threads'],
  test_wndproc_windowed: [6, 'threads, the foreground window, WM_ACTIVATEAPP'],
  test_window_style: [16, "MIRAGE's user32 does not keep WS_VISIBLE, WS_MINIMIZE and WS_EX_TOPMOST in a window's styles"],
  test_reset_fullscreen: [1, 'WM_ACTIVATEAPP to the focus window'],
  test_device_window_reset: [6, "MIRAGE's user32 gives two top-level windows of one class the same handle, and a frame to a full-screen one"],
  test_mode_change: [7, 'ENUM_CURRENT_SETTINGS after ChangeDisplaySettings(NULL)'],
  test_lost_device: [5, 'a device is not lost when another application is activated'],
  test_vertex_shader_constant: [6, '8192 constants with software vertex processing'],
  test_pixel_format: [2, 'opengl32 in a Direct3D 9 program'],
  test_shader_validator: [27, "Wine's own validator is what d3d9.c reproduces"],
  test_cursor_clipping: [3, "GetClipCursor's rectangle follows the display mode"],
  test_window_position: [4, 'a full-screen window has its frame'],
};

const work = join(ROOT, '.oracle', 'd3d9-device'); rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true });
writeFileSync(join(work, 'testlist.c'), '#define WIN32_LEAN_AND_MEAN\n#include <windows.h>\n#define STANDALONE\n#include "wine/test.h"\n'
  + 'extern void func_device(void);\nconst struct test winetest_testlist[] = { { "device", func_device }, { 0, 0 } };\n');
writeFileSync(join(work, 'dxguid.c'), '#include <windows.h>\n#include <initguid.h>\n#include <d3d9.h>\n');   // -ldxguid
const from = (p) => relative(work, p);
let snap;
buildTarget({ name: 'wine-d3d9-device', dir: work, units: { list: ['testlist.c', 'dxguid.c', from(join(ROOT, 'tools', 'oracle', 'wine-glue.c')), from(join(TESTS, 'device.c'))] },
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
const { win32Apis } = await import(pathToFileURL(join(mirage, 'src', 'win32', 'api.js')).href);
const { guestMemory } = await import(pathToFileURL(join(mirage, 'src', 'hle', 'memory.js')).href);

// the test function each line of device.c belongs to
const source = readFileSync(join(TESTS, 'device.c'), 'utf8').split('\n'), owner = [];
source.forEach((l, i) => { owner[i + 1] = /^(?:static )?\w[\w *]*?\b(\w+)\([^;]*\)?\s*$/.exec(l)?.[1] ?? owner[i]; });

/** The unit on the d3d9 environment of `src`: failures by test function, the summary line, what was skipped. */
async function run(src) {
  const at = (f) => import(pathToFileURL(join(src, 'env', f)).href);
  const { buildEnv } = await at('registry.js'), { installWin32Host } = await at('win32-host.js');
  const program = loadSnapshot(snap), { M, F } = program;
  buildEnv(M, ['stdio', 'd3d9'], { stdio: { files: {} }, d3d9: { census: () => {} } });
  installWin32Host(M, { win32Apis, guestMemory, fonts: {}, mono: () => performance.now() / 1000, block() {} });
  for (const [n, f] of Object.entries(M.rt)) if (typeof f === 'function' && typeof F[n] !== 'function') F[n] = f;
  // two functions MIRAGE's user32 does not have, stood in for: not part of what is checked
  const G = guestOf(M);
  F.GetCursorInfo ??= (p) => { G.set32(p + 4, 1); G.set32(p + 8, F.GetCursor()); F.GetCursorPos(p + 12); return 1; };
  F.GetMonitorInfoA ??= (h, p) => { const q = M.rt.malloc(104); G.set32(q, 104); const r = F.GetMonitorInfoW(h, q); G.copyOut(p + 4, G.copyIn(q + 4, 36)); M.rt.free(q); return r; };
  bindLateBuiltins(program); installRealClock(M);
  let error = '';
  try { program.run(['d3d9_test.exe', 'device']); } catch (e) { error = String(e.message ?? e).slice(0, 200); }
  const out = M.output().split('\n'), failed = new Map();
  for (const l of out) { const m = /device\.c:(\d+): Test failed: (.*)/.exec(l); if (m) { const f = owner[+m[1]]; failed.set(f, [...(failed.get(f) ?? []), `${m[1]}: ${m[2]}`]); } }
  return { error, failed, skipped: out.filter((l) => /Tests skipped/.test(l)), summary: out.find((l) => /tests executed/.test(l)) ?? '' };
}
const closed = (r) => [...r.failed].filter(([f]) => !(f in OPEN));

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `  ${detail}` : ''}`); };
const real = await run(join(ROOT, 'src'));
report(!real.error && +/(\d+) tests executed/.exec(real.summary)?.[1] > 54000, `the unit runs to its end`, real.error || real.summary.replace(/^.*?device: /, ''));
report(!closed(real).length, 'no test function fails but the open ones', closed(real).map(([f, l]) => `${f} ${l.length} (${l[0]})`).join('; ').slice(0, 600));
const moved = Object.entries(OPEN).filter(([f, [n]]) => (real.failed.get(f)?.length ?? 0) !== n).map(([f, [n]]) => `${f} ${n} -> ${real.failed.get(f)?.length ?? 0}`);
report(!moved.length, 'the open functions have the failures counted here, no more and no fewer', moved.join(', '));
for (const [f, l] of real.failed) if (f in OPEN) { console.log(`     open: ${f} ${l.length}  ${OPEN[f][1]}`); if (process.argv.includes('--list')) for (const x of l) console.log(`           ${x}`); }
console.log(`     skipped by the unit: ${real.skipped.map((l) => l.replace(/^.*?device\.c:(\d+): Tests skipped: /, '$1 ')).join(' | ')}`);

const MUTATIONS = {
  'Reset with a default-pool resource held': ['[...objs.values()].some(held)', 'false'],
  'the states kept through a Reset': ['      restart(self, q);\n', ''],
  'rows not on 4 bytes': [': (rowBytes(format, w) + 3) & ~3);', ': rowBytes(format, w));'],
  'any multisample type taken': ['=> ms > 1 || (ms === 1 && q > 0);', '=> false;'],
  'a cursor of any size': ['!pow2(r.w) || !pow2(r.h) || ', ''],
  'the scissor kept with a new render target': ['ob.scissor = [0, 0, rec.w, rec.h]; }', '}'],
};
const text = readFileSync(join(ROOT, 'src', 'env', 'd3d9-com.js'), 'utf8');
for (const [i, [what, [a, b]]] of Object.entries(MUTATIONS).entries()) {
  if (text.split(a).length !== 2) { report(false, `control: ${what}`, 'could not place the mutation (the source changed?)'); continue; }
  const src = join(work, `src${i}`); cpSync(join(ROOT, 'src'), src, { recursive: true });
  writeFileSync(join(src, 'env', 'd3d9-com.js'), text.replace(a, b));
  const c = closed(await run(src));
  report(c.length > 0, `control: ${what}`, c.length ? `${c[0][0]} ${c[0][1][0]}`.slice(0, 150) : 'NOT SEEN');
}
rmSync(work, { recursive: true, force: true });
console.log(bad ? `\ngate-d3d9-device: ${bad} FAILED` : "\ngate-d3d9-device: a device refuses, counts and resets as Windows' does, but for the open functions; the controls turn red.");
process.exit(bad ? 1 : 0);
