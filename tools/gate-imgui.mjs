// gate-imgui.mjs — Dear ImGui's demo on PRISM against the same demo built by g++ on SDL 2 and Mesa.
//
// THE REFERENCE: examples/example_sdl2_opengl2, its eight units built by g++ 12 in the oracle
// (-std=c++11, as its Makefile; -msse2 -mfpmath=sse, as PRISM rounds float), linked to the real SDL
// 2.26.5 and drawn by Mesa (llvmpipe) on a surfaceless EGL context. tools/imguidiff/wrap.c replaces,
// by `ld --wrap`, what in SDL depends on time, the window system or focus with what PRISM's SDL 2
// does under its virtual clock -- so both sides run the same frames with the same delta times (the
// demo prints its frame time; it reads the same on both).
//
// THE INPUT is made once, by PRISM's SDL 2 (sdl2.js pushMouse and pushKey) as the scenario asks, and
// the very events -- SDL_events.h's 56 bytes each -- are replayed into the native build after the
// same frames, stamped by its own clock. A picture is compared pixel by pixel: every channel within
// TOL levels, no pixel outside (TOL, below, says what was measured).
//
// THE SCENARIOS:
//   click        the pointer onto "Widgets", a click: frames 3 (the two windows), 12 (unfolded), 30
//   --tour       EVERY SECTION OF THE DEMO, one run each: its header opened by the mouse, then the
//                keyboard walks it -- Down, Space, again -- so each control in turn is reached and
//                activated (buttons pressed, boxes ticked, sliders and fields entered, combos and
//                popups opened, tree nodes unfolded). A picture every second step. Configuration's
//                own boxes (NoKeyboard among them) can end a walk early: that is still the same run
//                on both sides, compared as far as it goes.
// CONTROLS, red: the click must show (the reference's frame 3 against its 12), and PRISM's frame 12
// without the script against the reference's with it.
//
//   node tools/gate-imgui.mjs [--tour] [--only=Basic] [--write]
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, cpSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh, SCRATCH, version } from './oracle.mjs';
import { loadTarget, buildTarget } from '../src/target.js';
import { virtualClock } from '../src/env/clock.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TARGET = loadTarget(join(ROOT, 'targets', 'imgui.json'));
const SRC = join(ROOT, TARGET.dir);
// Every channel within 3 levels, no pixel outside. Measured over the whole tour: 2 almost everywhere (blending rounded
// otherwise by Mesa), 3 at a few anti-aliased fringes -- a rounded corner's or the close button's, nearly transparent,
// where gl.js and Mesa's 8-bit blend round to either side. A defect of the program moves hundreds of pixels by tens.
const TOL = 3;
// A diagnosis: --scissor=N prints both sides' glScissor calls of frame N (PRISM's, then the reference's).
const SCISSOR = Number(process.argv.find((a) => a.startsWith('--scissor='))?.slice(10) ?? 0);
const DOWN = 81, SPACE = 44;                       // SDL_SCANCODE_DOWN, SDL_SCANCODE_SPACE
const WIDGETS = [707, 165];
const SUBSECTIONS = ['Basic', 'Bullets', 'Collapsing Headers', 'Combo', 'Color/Picker Widgets', 'Data Types', 'Disable Blocks',
  'Drag and Drop', 'Drag/Slider Flags', 'Fonts', 'Images', 'List Boxes', 'Live Edit Flags', 'Mixed Values',
  'Multi-component Widgets', 'Plotting', 'Progress Bars', 'Querying Item Status', 'Querying Window Status', 'Selectables',
  'Selection State & Multi-Select', 'Tabs', 'Text', 'Text Filter', 'Text Input', 'Tooltips', 'Tree Nodes', 'Vertical Sliders'];
// With Widgets closed, the demo's headers (frame 3's layout).
const HEADERS = [['Help', 96], ['Configuration', 119], ['Window options', 142], ['Layout & Scrolling', 188],
  ['Popups & Modal windows', 211], ['Tables & Columns', 234], ['Inputs & Focus', 257]];

const WRAPS = ['SDL_GetTicks', 'SDL_GetPerformanceCounter', 'SDL_GetPerformanceFrequency', 'SDL_Delay', 'SDL_CreateWindow',
  'SDL_GetWindowFlags', 'SDL_GetKeyboardFocus', 'SDL_GetMouseFocus', 'SDL_GetCurrentVideoDriver', 'SDL_GetDisplayDPI',
  'SDL_GetWindowSize', 'SDL_GL_GetDrawableSize', 'SDL_GetWindowID', 'SDL_GL_SetAttribute', 'SDL_GL_MakeCurrent',
  'SDL_GL_SetSwapInterval', 'SDL_GL_DeleteContext', 'SDL_GL_CreateContext', 'SDL_PollEvent', 'SDL_GL_SwapWindow', 'glScissor']
  .map((n) => `--wrap=${n}`).join(',');

/** A scenario: { name, acts: Map(frame -> [action]), at: [frames], last }. */
function scenario(name, clicks, steps) {
  const acts = new Map();
  const add = (f, a) => { if (!acts.has(f)) acts.set(f, []); acts.get(f).push(a); };
  let f = 3;
  for (const [x, y] of clicks) { add(f++, ['m', x, y, 0]); add(f++, ['m', x, y, 1]); add(f++, ['m', x, y, 0]); }
  add(f++, ['m', 1260, 780, 0]);                   // the pointer out of the way of what it would hover
  const at = [f];
  for (let s = 0; s < steps; s++) {
    for (const k of [DOWN, SPACE]) { add(f++, ['k', k, 1]); add(f++, ['k', k, 0]); }
    if (s % 2 === 1 || s === steps - 1) at.push(f + 1);
  }
  return { name, acts, at, last: f + 2 };
}
function scenarios() {
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
  const list = [];
  const click = scenario('click', [], 0);
  click.acts = new Map([[5, [['m', ...WIDGETS, 0]]], [7, [['m', ...WIDGETS, 1]]], [9, [['m', ...WIDGETS, 0]]]]);
  click.at = [3, 12, 30]; click.last = 30;
  list.push(click);
  if (process.argv.includes('--tour') || only) {
    SUBSECTIONS.forEach((s, i) => list.push(scenario(`Widgets/${s}`, [WIDGETS, [697, 186 + 17 * i]], s === 'Basic' ? 70 : 40)));
    for (const [h, y] of HEADERS) list.push(scenario(h, [[700, y]], 50));
  }
  return only ? list.filter((s) => s.name.includes(only)) : list;
}

function nativeBuild() {
  const dir = join(SCRATCH, 'imgui-native'), wrap = readFileSync(join(ROOT, 'tools/imguidiff/wrap.c'), 'utf8');
  if (existsSync(join(dir, 'imgui_native')) && readFileSync(join(dir, 'wrap.c'), 'utf8') === wrap) return;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(SRC, join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'wrap.c'), wrap);
  const units = TARGET.units.list;
  const cmds = [
    ...units.map((u, i) => `g++ -std=c++11 -O0 -msse2 -mfpmath=sse -w -Isrc -Isrc/backends $(sdl2-config --cflags) -c src/${u} -o u${i}.o`),
    'gcc -O0 $(sdl2-config --cflags) -c wrap.c -o wrap.o',
    `g++ -o imgui_native ${units.map((_, i) => `u${i}.o`).join(' ')} wrap.o $(sdl2-config --libs) -lOpenGL -lEGL -ldl -lm -Wl,${WRAPS}`,
  ];
  writeFileSync(join(dir, 'build.sh'), `set -e\n${cmds.join('\n')}\n`);
  const r = sh('cd /work/imgui-native && sh build.sh', { timeout: 1800000 });
  if (r.code !== 0) throw new Error(`native build failed: ${(r.stdout + r.stderr).slice(-1200)}`);
}

const hex = (u8) => Buffer.from(u8).toString('hex');
/** PRISM's run of a scenario: its pictures, and the events its SDL made, for the native side. */
function prismRun(sc, { quiet = false } = {}) {
  const b = buildTarget(TARGET, { root: ROOT, envExtra: { stdio: { files: {} }, sdl2: { clock: virtualClock() } } });
  if (b.program.failures?.length) throw new Error(`PRISM refused ${b.program.failures.length} function(s)`);
  const sdl = b.env.sdl2, pictures = {}, pushes = [];
  if (SCISSOR) { const inner = b.program.M.rt.glScissor; b.program.M.rt.glScissor = (...a) => { if (n + 1 === SCISSOR) console.log(`prism scissor ${a.join(' ')}`); return inner(...a); }; }
  let n = 0, mx = 0, my = 0;
  b.env.sdl2gl.onSwap = (gl) => {
    n++;
    if (sc.at.includes(n)) {
      const W = gl.state.width, H = gl.state.height, px = gl.readPixels(), rgb = new Uint8Array(W * H * 3);
      for (let i = 0; i < W * H; i++) { rgb[3 * i] = px[4 * i]; rgb[3 * i + 1] = px[4 * i + 1]; rgb[3 * i + 2] = px[4 * i + 2]; }
      pictures[n] = { w: W, h: H, rgb };
    }
    if (n >= sc.last) throw new Error('__imgui_done');
    if (quiet) return;
    for (const a of sc.acts.get(n) ?? []) {
      const before = sdl.state.events.length;
      if (a[0] === 'm') { sdl.pushMouse(a[1], a[2], a[1] - mx, a[2] - my, a[3]); mx = a[1]; my = a[2]; } else sdl.pushKey(a[1], !!a[2]);
      pushes.push(`${n} ${sdl.state.events.slice(before).map(hex).join(',')}`);
    }
  };
  try { b.program.run(['example_sdl2_opengl2']); } catch (e) { if (e.message !== '__imgui_done') throw e; }
  return { pictures, pushes };
}

function readPpm(buf) {
  const head = buf.subarray(0, 32).toString('latin1').match(/^P6\s+(\d+)\s+(\d+)\s+255\s/);
  return { w: +head[1], h: +head[2], rgb: new Uint8Array(buf.subarray(head[0].length)) };
}
function nativeRun(sc, pushes) {
  nativeBuild();
  const dir = join(SCRATCH, 'imgui-native');
  for (const f of readdirSync(dir)) if (/^imgui-frame-\d+\.ppm$/.test(f)) rmSync(join(dir, f));
  writeFileSync(join(dir, 'events.txt'), pushes.join('\n') + '\n');
  const r = sh(`cd /work/imgui-native && SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy EVENTS=events.txt SCISSOR_LOG=${SCISSOR} FRAMES=${sc.last} PPM=${sc.at.join(',')} HOME=/tmp ./imgui_native 2>/dev/null`, { timeout: 1200000 });
  if (SCISSOR) for (const l of r.stdout.split('\n')) if (l.startsWith('scissor')) console.log(`native ${l}`);
  const frames = [...r.stdout.matchAll(/^frame (\d+) [0-9a-f]{8}$/gm)].length;
  const pictures = {};
  for (const n of sc.at) { const p = join(dir, `imgui-frame-${n}.ppm`); if (existsSync(p)) { pictures[n] = readPpm(readFileSync(p)); rmSync(p); } }
  return { pictures, frames };
}

/** Pixels with some channel off by more than TOL, and the largest difference. */
function diff(a, b) {
  if (!a || !b || a.w !== b.w || a.h !== b.h) return { bad: Infinity, max: Infinity };
  let bad = 0, max = 0;
  for (let i = 0; i < a.w * a.h; i++) {
    let m = 0;
    for (let c = 0; c < 3; c++) m = Math.max(m, Math.abs(a.rgb[3 * i + c] - b.rgb[3 * i + c]));
    if (m > TOL) bad++;
    if (m > max) max = m;
  }
  return { bad, max };
}
const writePpm = (name, p) => writeFileSync(join(SCRATCH, name), Buffer.concat([Buffer.from(`P6\n${p.w} ${p.h}\n255\n`), Buffer.from(p.rgb)]));

console.log(version());
let failed = 0, pictures = 0;
const report = (ok, what, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} ${detail}`); };
for (const sc of scenarios()) {
  const t0 = performance.now();
  let ours, ref;
  // A run that throws -- an IM_ASSERT abort()ing on one side -- fails its scenario, and the next one runs.
  try { ours = prismRun(sc); ref = nativeRun(sc, ours.pushes); } catch (e) { report(false, `${sc.name}: ${e.message.split("\n")[0]}`); continue; }
  if (ref.frames !== sc.last) { report(false, `${sc.name}: the reference ran ${ref.frames} of ${sc.last} frames`); continue; }
  const bad = [];
  let max = 0;
  for (const n of sc.at) {
    const d = diff(ours.pictures[n], ref.pictures[n]);
    pictures++;
    max = Math.max(max, d.max);
    if (d.bad) {
      bad.push(`${n} (${d.bad === Infinity ? 'missing' : `${d.bad} px`})`);
      if (process.argv.includes('--write') && ours.pictures[n] && ref.pictures[n]) { const slug = sc.name.replace(/[^A-Za-z0-9]+/g, '_'); writePpm(`imgui-${slug}-prism-${n}.ppm`, ours.pictures[n]); writePpm(`imgui-${slug}-native-${n}.ppm`, ref.pictures[n]); }
    }
  }
  report(!bad.length, `${sc.name}: ${sc.at.length} pictures within ${TOL} levels of the native build`,
    bad.length ? `-- outside at frame ${bad.slice(0, 4).join(', ')}` : `(largest difference ${max}; ${((performance.now() - t0) / 1000).toFixed(0)} s)`);
  if (sc.name === 'click') {
    const c1 = diff(ref.pictures[3], ref.pictures[12]);
    report(c1.bad > 0, 'control: the click shows (the reference\'s frame 3 against its 12)', `(${c1.bad} px apart)`);
    const quiet = prismRun(sc, { quiet: true });
    const c2 = diff(quiet.pictures[12], ref.pictures[12]);
    report(c2.bad > 0, 'control: PRISM without the click against the reference with it, at frame 12', `(${c2.bad} px apart)`);
  }
}
console.log(failed ? `\ngate-imgui: ${failed} FAILED` : `\ngate-imgui: Dear ImGui's demo draws on PRISM what it draws under g++, SDL 2 and Mesa -- ${pictures} pictures, every pixel within ${TOL} levels.`);
process.exit(failed ? 1 : 0);
