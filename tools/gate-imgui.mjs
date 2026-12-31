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
// --gl3: THE OPENGL 3 BACKEND, examples/example_sdl2_opengl3 (targets/imgui.json variant gl3) -- its GLSL
// 1.30 shaders, vertex buffers and vertex array object. gl.js draws GLSL with its WebGL rasteriser only, so
// PRISM's side runs in a headless Chrome (WebGL2 on SwiftShader, as gate-gl-webgl), the compiled program
// loaded as a snapshot; the reference is the same example natively, Mesa held to OpenGL 3.0 and GLSL 1.30
// (MESA_GL_VERSION_OVERRIDE), the version PRISM reports and the backend picks its paths by. Same scenarios,
// same events (made in the page by the same sdl2.js), same tolerance.
//
//   node tools/gate-imgui.mjs [--tour] [--only=Basic] [--write] [--gl3]
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { refCached } from './ref-cache.mjs';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, cpSync, readdirSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { snapshotProgram } from '../src/compile.js';
import { skip } from './gate-skip.mjs';
import { fileURLToPath } from 'node:url';
import { sh, SCRATCH, version } from './oracle.mjs';
import { loadTarget, buildTarget } from '../src/target.js';
import { virtualClock } from '../src/env/clock.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GL3 = process.argv.includes('--gl3');
// --page: the OpenGL 2 build drawn in the page as the OpenGL 3 one is (WebGL), to tell the GPU's rasterisation from the backend's.
const PAGE = GL3 || process.argv.includes('--page');
const TARGET = loadTarget(join(ROOT, 'targets', 'imgui.json'), GL3 ? 'gl3' : null);
const EXE = GL3 ? 'example_sdl2_opengl3' : 'example_sdl2_opengl2';
const NATIVE = GL3 ? 'imgui-native-gl3' : 'imgui-native';
const CHROME = process.env.PRISM_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (PAGE && !CHROME) skip('no Chrome for the WebGL2 renderer the OpenGL 3 backend draws with', 'install Google Chrome, or PRISM_CHROME=<path to a Chrome or Chromium>');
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
  return only ? list.filter((s) => only.split(',').some((o) => s.name.includes(o))) : list;
}

function nativeBuild() {
  const dir = join(SCRATCH, NATIVE), wrap = readFileSync(join(ROOT, 'tools/imguidiff/wrap.c'), 'utf8');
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
  const r = sh(`cd /work/${NATIVE} && sh build.sh`, { timeout: 1800000 });
  if (r.code !== 0) throw new Error(`native build failed: ${(r.stdout + r.stderr).slice(-1200)}`);
}

const hex = (u8) => Buffer.from(u8).toString('hex');
/** PRISM's run of a scenario: its pictures, and the events its SDL made, for the native side. */
function prismRun(sc, { quiet = false } = {}) {
  if (PAGE) {
    const r = pageRuns.get(`${sc.name}${quiet ? ' (quiet)' : ''}`);
    if (r.error) throw new Error(r.error);
    return r;
  }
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
  try { b.program.run([EXE]); } catch (e) { if (e.message !== '__imgui_done') throw e; }
  return { pictures, pushes };
}

function readPpm(buf) {
  const head = buf.subarray(0, 32).toString('latin1').match(/^P6\s+(\d+)\s+(\d+)\s+255\s/);
  return { w: +head[1], h: +head[2], rgb: new Uint8Array(buf.subarray(head[0].length)) };
}
/*
 * The reference's pictures of a scenario, drawn by Mesa once: kept (ref-cache.mjs) under the native binary, the
 * command and the events, so that anything that could change them draws them again. PRISM_REF_CACHE=0 always does.
 * Deflated: the tour's are 788 of 3 MB.
 */
async function nativeRun(sc, pushes) {
  nativeBuild();
  const dir = join(SCRATCH, NATIVE), events = pushes.join('\n') + '\n';
  const mesa = GL3 ? 'MESA_GL_VERSION_OVERRIDE=3.0 MESA_GLSL_VERSION_OVERRIDE=130 ' : '';
  const run = `cd /work/${NATIVE} && ${mesa}SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy EVENTS=events.txt SCISSOR_LOG=${SCISSOR} FRAMES=${sc.last} PPM=${sc.at.join(',')} HOME=/tmp ./imgui_native 2>/dev/null`;
  const draw = () => {
    for (const f of readdirSync(dir)) if (/^imgui-frame-\d+\.ppm$/.test(f)) rmSync(join(dir, f));
    writeFileSync(join(dir, 'events.txt'), events);
    const r = sh(run, { timeout: 1200000 });
    if (SCISSOR) for (const l of r.stdout.split('\n')) if (l.startsWith('scissor')) console.log(`native ${l}`);
    const frames = [...r.stdout.matchAll(/^frame (\d+) [0-9a-f]{8}$/gm)].length;
    if (frames !== sc.last) throw new Error(`the reference ran ${frames} of ${sc.last} frames`);
    const pictures = {};
    for (const n of sc.at) { const p = join(dir, `imgui-frame-${n}.ppm`); const { w, h, rgb } = readPpm(readFileSync(p)); pictures[n] = { w, h, z: new Uint8Array(deflateRawSync(rgb, { level: 1 })) }; rmSync(p); }
    return { pictures };
  };
  const ref = SCISSOR ? { ...draw(), cached: false } : await refCached(['imgui', readFileSync(join(dir, 'imgui_native')), run, events], draw);
  for (const p of Object.values(ref.pictures)) p.rgb = new Uint8Array(inflateRawSync(p.z));
  return ref;
}

/*
 * In the page (--gl3, --page) the picture is WebGL's, SwiftShader's rasterisation against llvmpipe's: the
 * same triangles, but an anti-aliased fringe pixel -- a header's arrow, the check mark, the close cross,
 * where ImGui fades the vertex alpha over one pixel -- can be covered or interpolated a little apart, and
 * a magnified texture (Widgets/Images' zoomed font atlas) filtered a little apart. The OpenGL 2 build
 * drawn in the page shows exactly the same pixels as the OpenGL 3 one (both are compared below), so they
 * are the GPU's, not a backend's. Measured over the whole --gl3 tour (2026-11-30): 7 levels at most on the
 * fringes, 13 on the magnified texture (32 px, the same with the OpenGL 2 build in the page); up to 2185
 * such pixels in a picture (Multi-component Widgets' colour fields), of 1,024,000. Allowed: FRINGE_BUDGET
 * per picture within FRINGE_TOL. A defect of the program moves 100,000 (the click's controls).
 */
const FRINGE_TOL = 16, FRINGE_BUDGET = Number(process.argv.find((a) => a.startsWith('--fringe-budget='))?.slice(16) ?? 4096);
/** Pixels with some channel off by more than TOL (in the page, beyond the fringe allowance), and the largest difference. */
function diff(a, b, { exact = false } = {}) {
  if (!a || !b || a.w !== b.w || a.h !== b.h) return { bad: Infinity, max: Infinity };
  const tol = exact ? 0 : TOL;
  let bad = 0, max = 0, fringe = 0;
  for (let i = 0; i < a.w * a.h; i++) {
    let m = 0;
    for (let c = 0; c < 3; c++) m = Math.max(m, Math.abs(a.rgb[3 * i + c] - b.rgb[3 * i + c]));
    if (m > tol) { if (PAGE && !exact && m <= FRINGE_TOL) fringe++; else bad++; }
    if (m > max) max = m;
  }
  if (fringe > FRINGE_BUDGET) bad += fringe;
  return { bad, max, fringe };
}
const writePpm = (name, p) => writeFileSync(join(SCRATCH, name), Buffer.concat([Buffer.from(`P6\n${p.w} ${p.h}\n255\n`), Buffer.from(p.rgb)]));

/*
 * The OpenGL 3 side: every scenario run in ONE headless Chrome page, each on a fresh copy of the program
 * (a snapshot compiled here once, as gate-gl-webgl loads its own), sdl2.js under the same virtual clock
 * and the same actions after the same frames as in Node; the pictures and the events posted back.
 */
const pageRuns = new Map(), pageRunsGl2 = new Map();
async function runPage(list, target = TARGET, exe = EXE, store = pageRuns) {
  let snap = null;
  const b = buildTarget(target, { root: ROOT, onProgram: (p) => { snap = snapshotProgram(p); } });
  if (b.program.failures?.length) throw new Error(`PRISM refused ${b.program.failures.length} function(s)`);
  const bundleJs = `export const meta = ${JSON.stringify(snap.meta)};\nexport const factory = (function(){\n${snap.src}\n})();\n`;
  const runs = list.map((r) => ({ key: r.key, quiet: r.quiet, at: r.sc.at, last: r.sc.last, acts: [...r.sc.acts] }));
  const page = `<!doctype html><pre id=o>running</pre><script type=module>
import { loadSnapshot, bindLateBuiltins } from '/src/compile.js';
import { buildEnv } from '/src/env/registry.js';
import { virtualClock } from '/src/env/clock.js';
import * as B from '/bundle.js';
const image = new Uint8Array(await (await fetch('/bundle.bin')).arrayBuffer());
const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
for (const run of ${JSON.stringify(runs)}) {
  const acts = new Map(run.acts), pictures = {}, pushes = [];
  let error = null;
  try {
    const program = loadSnapshot({ meta: B.meta, factory: B.factory, image });
    const env = buildEnv(program.M, ${JSON.stringify(target.env)}, { stdio: { files: {} }, sdl2: { clock: virtualClock() }, gl: { backend: 'webgl' }, dl: { modules: {} } });
    bindLateBuiltins(program);
    const sdl = env.sdl2;
    let n = 0, mx = 0, my = 0;
    env.sdl2gl.onSwap = (gl) => {
      n++;
      if (run.at.includes(n)) {
        const W = gl.state.width, H = gl.state.height, px = gl.readPixels(), rgb = new Uint8Array(W * H * 3);
        for (let i = 0; i < W * H; i++) { rgb[3 * i] = px[4 * i]; rgb[3 * i + 1] = px[4 * i + 1]; rgb[3 * i + 2] = px[4 * i + 2]; }
        pictures[n] = { w: W, h: H, rgb };
        if (program.M.gl.backend !== 'webgl') throw new Error('not drawn by WebGL');
      }
      if (n >= run.last) throw new Error('__imgui_done');
      if (run.quiet) return;
      for (const a of acts.get(n) ?? []) {
        const before = sdl.state.events.length;
        if (a[0] === 'm') { sdl.pushMouse(a[1], a[2], a[1] - mx, a[2] - my, a[3]); mx = a[1]; my = a[2]; } else sdl.pushKey(a[1], !!a[2]);
        pushes.push(n + ' ' + sdl.state.events.slice(before).map(hex).join(','));
      }
    };
    try { program.run(['${exe}']); } catch (e) { if (e.message !== '__imgui_done') throw e; }
  } catch (e) { error = String(e.stack || e.message || e).slice(0, 600); }
  for (const [n, p] of Object.entries(pictures)) await fetch('/picture?key=' + encodeURIComponent(run.key) + '&n=' + n + '&w=' + p.w + '&h=' + p.h, { method: 'POST', body: p.rgb });
  await fetch('/run?key=' + encodeURIComponent(run.key) + (error ? '&error=' + encodeURIComponent(error) : ''), { method: 'POST', body: pushes.join('\\n') });
}
await fetch('/done', { method: 'POST' });
document.getElementById('o').textContent = 'done';
</script>`;
  for (const r of list) store.set(r.key, { pictures: {}, pushes: [], error: 'the page did not report this run' });
  let finish;
  const done = new Promise((res) => { finish = res; });
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x'), path = decodeURIComponent(url.pathname), q = url.searchParams;
    if (req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks), run = store.get(q.get('key'));
        if (path === '/picture') run.pictures[+q.get('n')] = { w: +q.get('w'), h: +q.get('h'), rgb: new Uint8Array(body) };
        if (path === '/run') { run.error = q.get('error'); run.pushes = body.length ? body.toString().split('\n') : []; }
        res.end('ok');
        if (path === '/done') finish();
      });
      return;
    }
    if (path === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); return; }
    if (path === '/bundle.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(bundleJs); return; }
    if (path === '/bundle.bin') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(Buffer.from(snap.image)); return; }
    const file = join(ROOT, path);
    if (!file.startsWith(join(ROOT, 'src')) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const chrome = spawn(CHROME, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', `--user-data-dir=${join(SCRATCH, 'chrome-imgui-gl3')}`,
    `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  const timeout = setTimeout(() => finish('timeout'), 60000 * (5 + 2 * list.length));
  const why = await done;
  clearTimeout(timeout);
  chrome.kill();
  server.close();
  if (why === 'timeout') throw new Error('the page did not finish');
}

console.log(version());
let failed = 0, pictures = 0;
if (PAGE) {
  const list = scenarios().flatMap((sc) => [{ key: sc.name, sc, quiet: false }, ...(sc.name === 'click' ? [{ key: 'click (quiet)', sc, quiet: true }] : [])]);
  const t0 = performance.now();
  await runPage(list);
  // The OpenGL 2 build in the same page: the OpenGL 3 backend must draw exactly what it draws.
  if (GL3) await runPage(list, loadTarget(join(ROOT, 'targets', 'imgui.json')), 'example_sdl2_opengl2', pageRunsGl2);
  console.log(`(the page ran ${list.length * (GL3 ? 2 : 1)} run(s) in ${((performance.now() - t0) / 1000).toFixed(0)} s)`);
}
const report = (ok, what, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} ${detail}`); };
for (const sc of scenarios()) {
  const t0 = performance.now();
  let ours, ref;
  // A run that throws -- an IM_ASSERT abort()ing on one side -- fails its scenario, and the next one runs.
  // Dear ImGui's tree not fetched: every scenario needs it, so the gate says nothing (tools/gate-skip.mjs).
  try { ours = prismRun(sc); ref = await nativeRun(sc, ours.pushes); } catch (e) { if (e.code === 'PRISM_MISSING') skip(e.message.split("\n")[0]); report(false, `${sc.name}: ${e.message.split("\n")[0]}`); continue; }
  const bad = [], same = [];
  let max = 0, fringe = 0;
  for (const n of sc.at) {
    if (GL3) { const e = diff(ours.pictures[n], pageRunsGl2.get(sc.name)?.pictures[n], { exact: true }); if (e.bad) same.push(`${n} (${e.bad === Infinity ? 'missing' : `${e.bad} px`})`); }
    const d = diff(ours.pictures[n], ref.pictures[n]);
    pictures++;
    max = Math.max(max, d.max); fringe = Math.max(fringe, d.fringe ?? 0);
    if (d.bad) {
      bad.push(`${n} (${d.bad === Infinity ? 'missing' : `${d.bad} px`})`);
      if (process.argv.includes('--write') && ours.pictures[n] && ref.pictures[n]) { const slug = sc.name.replace(/[^A-Za-z0-9]+/g, '_'); writePpm(`imgui-${slug}-prism-${n}.ppm`, ours.pictures[n]); writePpm(`imgui-${slug}-native-${n}.ppm`, ref.pictures[n]); }
    }
  }
  report(!bad.length, `${sc.name}: ${sc.at.length} pictures within ${TOL} levels of the native build`,
    bad.length ? `-- outside at frame ${bad.slice(0, 4).join(', ')}` : `(largest difference ${max}${PAGE ? `, at most ${fringe} fringe px` : ''}; ${((performance.now() - t0) / 1000).toFixed(0)} s)`);
  if (GL3) report(!same.length, `${sc.name}: the OpenGL 3 backend draws what the OpenGL 2 one does, in the page, bit for bit`, same.length ? `-- not at frame ${same.slice(0, 4).join(', ')}` : '');
  if (sc.name === 'click') {
    const c1 = diff(ref.pictures[3], ref.pictures[12]);
    report(c1.bad > 0, 'control: the click shows (the reference\'s frame 3 against its 12)', `(${c1.bad} px apart)`);
    const quiet = prismRun(sc, { quiet: true });
    const c2 = diff(quiet.pictures[12], ref.pictures[12]);
    report(c2.bad > 0, 'control: PRISM without the click against the reference with it, at frame 12', `(${c2.bad} px apart)`);
    if (GL3) {
      const c3 = diff(quiet.pictures[12], pageRunsGl2.get(sc.name)?.pictures[12], { exact: true });
      report(c3.bad > 0 && c3.bad !== Infinity, 'control: OpenGL 3 without the click against OpenGL 2 with it, at frame 12', `(${c3.bad} px apart)`);
    }
  }
}
console.log(failed ? `\ngate-imgui: ${failed} FAILED` : `\ngate-imgui: Dear ImGui's demo draws on PRISM what it draws under g++, SDL 2 and Mesa -- ${pictures} pictures, every pixel within ${TOL} levels${PAGE ? ` (WebGL: but for at most ${FRINGE_BUDGET} anti-aliased fringe pixels within ${FRINGE_TOL})` : ''}${GL3 ? '; its OpenGL 3 backend draws what its OpenGL 2 one does, bit for bit' : ''}.`);
process.exit(failed ? 1 : 0);
