// gate-hle-display.mjs — a PRISM process given a display (version 2 of the kernel interface,
// docs/ARCHITECTURE.md) presents through webhost.js's control block and reads its input from it.
//
//   node tools/gate-hle-display.mjs
//
// THE CLAIMS, on tests/kernel/kdisplay.c built as a PRISM executable (env kernel + sdl2) and run by
// runBundle with a display, keys, text and a click queued in the block as the page queues them:
//   1. onReady hands over the control block and the guest memory, both SharedArrayBuffers, before main.
//   2. The block says what the program presented: 64x48, PIXFMT 32, PIXELS a guest address whose bytes
//      are B,G,R,A (the blue pixel at 0,0; the rest yellow once R and G were pressed), STATE EXITED,
//      EXITCODE 0.
//   3. The program saw the input in its FIRST poll, before anything was presented (frame 0): its
//      colour has R and G, its text events say r and g, the click came
//      at the pointer's position, and it printed so on stdout (through the kernel).
//   4. SDL's own file access reaches the kernel's files: IMG_Load of a PNG the program wrote with fopen,
//      a file written through SDL_RWFromFile read back with fopen.
//      Randomness reaches the memory a display shares (getrandom of 70000 bytes, getentropy), with
//      getRandomValues refusing a shared view as browsers do (Node accepts one, so this run makes it refuse).
//   6. An X client (tests/kernel/kx11.c, env kernel + x11) draws into the same block both ways the shim
//      publishes: core requests as PIXFMT 32 (B,G,R,A: blue, then yellow), DOOM's 8-bit PseudoColor
//      XImage as PIXFMT 0 with the palette slots (indices 1, 2; palette blue, yellow); the keys queued
//      reach XNextEvent; its header says display: true.
//   7. OpenGL (tests/kernel/kgl.c) through both window systems a process has, SDL 2 (sdl2gl) and GLUT:
//      each swap of gl.js's frame reaches the block as PIXFMT 32, B,G,R,A (blue, then yellow), the keys
//      queued reach SDL_PollEvent and glutKeyboardFunc; the header says display: true.
//   8. SDL 1.2 (tests/kernel/ksdl12.c): an 8-bit surface as PIXFMT 0 with the palette slots, a 32-bit one and
//      OpenGL as PIXFMT 32; an arrow key (its 0xE0 prefix), the middle button at the pointer's position, the
//      page told to show its pointer; a BMP written with fopen read back by SDL_LoadBMP.
//   5. Headless (no display) the same executable still runs and prints the same colour line; built
//      with pthread too (which needs stdio), it still prints through the kernel.
// RED CONTROLS, each a mutated module loaded through a resolve hook: the kernel environment not
// providing stdio (registry.js: pthread's dependency installs stdio over it); sdl2.js reading or writing no file
// under the kernel; in sdl2-display.js the pixel format
// published as 0 (indexed), the keys not delivered where the program polls, the pointer's buttons
// passed without SDL's reordering of middle and right; in src/hle.js, x11 given no block to publish
// into, x11 not reading the block's keys, SDL 2's GL swaps not published; gl-publish.js reading GL's
// pixels back as R,G,B,A; runtime.js filling guest memory with
// getRandomValues directly. Each must turn a claim red.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SELF = fileURLToPath(import.meta.url);
const TEST = join(ROOT, 'tests', 'kernel', 'kdisplay.c');

if (process.argv[2] === '--child') {
  // As a browser does: "The provided ArrayBufferView value must not be shared".
  const real = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  globalThis.crypto.getRandomValues = (v) => {
    if (v.buffer instanceof SharedArrayBuffer) throw new TypeError('The provided ArrayBufferView value must not be shared.');
    return real(v);
  };
  const { buildHle } = await import('./hle.mjs');
  const { runBundle } = await import('../src/hle.js');
  const { nodeFsKernel } = await import('../src/host/nodefs-kernel.js');
  const { makeControl, controlViews, makeKeyboard, makeMouse, SLOT } = await import('../src/env/webhost.js');
  const out = {};
  try {
    const exe = buildHle([{ file: 'kdisplay.c', source: readFileSync(TEST, 'utf8') }], { name: 'kdisplay', env: ['kernel', 'sdl2'] });
    const run = (display) => {
      const k = nodeFsKernel({ argv: ['kdisplay'], sleep: false });
      const status = runBundle(exe, { kernel: k, display });
      return { status, stdout: Buffer.from(k.stdout ?? []).toString() };
    };
    // The page's side: the block made first, input queued in it as web/app.js queues it.
    const control = makeControl(), views = controlViews(control);
    const kbd = makeKeyboard(views), mouse = makeMouse(views);
    kbd.push(0x13, 'r'.charCodeAt(0)); kbd.push(0x13 | 0x80, 0);       // R down, up (set 1)
    kbd.push(0x22, 'g'.charCodeAt(0)); kbd.push(0x22 | 0x80, 0);       // G
    mouse.at(10, 20); mouse.buttons(4);                                  // the middle button, at 10,20
    let ready = null;
    const shown = run({ control, onReady: (d) => { ready = { control: d.control === control, sabControl: d.control instanceof SharedArrayBuffer, sabMemory: d.memory instanceof SharedArrayBuffer, memory: d.memory }; } });
    const ctrl = views.ctrl, at = Atomics.load(ctrl, SLOT.PIXELS);
    const u8 = ready ? new Uint8Array(ready.memory) : null;
    Object.assign(out, {
      shown: { status: shown.status, stdout: shown.stdout },
      ready: ready && { control: ready.control, sabControl: ready.sabControl, sabMemory: ready.sabMemory },
      block: { w: Atomics.load(ctrl, SLOT.WIDTH), h: Atomics.load(ctrl, SLOT.HEIGHT), fmt: Atomics.load(ctrl, SLOT.PIXFMT), state: Atomics.load(ctrl, SLOT.STATE), exit: Atomics.load(ctrl, SLOT.EXITCODE) },
      first: u8 && at ? [...u8.subarray(at, at + 4)] : null,
      second: u8 && at ? [...u8.subarray(at + 4, at + 8)] : null,
    });
    out.headless = run(null);
    // An X client, both ways of drawing.
    const x11 = buildHle([{ file: 'kx11.c', source: readFileSync(join(ROOT, 'tests', 'kernel', 'kx11.c'), 'utf8') }], { name: 'kx11', env: ['kernel', 'x11'] });
    out.x11 = { display: (await import('../src/hle.js')).readHle(x11).header.display };
    for (const mode of ['core', 'image']) {
      const c = makeControl(), v = controlViews(c), kb = makeKeyboard(v);
      kb.push(0x13, 'r'.charCodeAt(0)); kb.push(0x13 | 0x80, 0); kb.push(0x10, 'q'.charCodeAt(0)); kb.push(0x10 | 0x80, 0);
      let mem = null;
      const k = nodeFsKernel({ argv: ['kx11', ...(mode === 'image' ? ['image'] : [])], sleep: false });
      const status = runBundle(x11, { kernel: k, display: { control: c, onReady: (r) => { mem = new Uint8Array(r.memory); } } });
      const at = Atomics.load(v.ctrl, SLOT.PIXELS), fmt = Atomics.load(v.ctrl, SLOT.PIXFMT);
      out.x11[mode] = { status, stdout: Buffer.from(k.stdout ?? []).toString(), w: Atomics.load(v.ctrl, SLOT.WIDTH), h: Atomics.load(v.ctrl, SLOT.HEIGHT), fmt,
        px: mem && at ? (fmt === 32 ? [...mem.subarray(at, at + 8)] : [mem[at], mem[at + 1]]) : null, pal: [...v.pal.subarray(3, 9)] };
    }
    // OpenGL, through SDL 2 and through GLUT.
    out.gl = {};
    const glSource = readFileSync(join(ROOT, 'tests', 'kernel', 'kgl.c'), 'utf8');
    for (const [mode, env, defines] of [['sdl', ['kernel', 'sdl2', 'gl', 'sdl2gl'], {}], ['glut', ['kernel', 'gl', 'glu', 'glut'], { KGL_GLUT: '1' }]]) {
      const exe = buildHle([{ file: 'kgl.c', source: glSource }], { name: 'kgl', env, defines });
      const c = makeControl(), v = controlViews(c), kb = makeKeyboard(v);
      kb.push(0x13, 'r'.charCodeAt(0)); kb.push(0x13 | 0x80, 0); kb.push(0x10, 'q'.charCodeAt(0)); kb.push(0x10 | 0x80, 0);
      let mem = null;
      const k = nodeFsKernel({ argv: ['kgl'], sleep: false });
      const status = runBundle(exe, { kernel: k, display: { control: c, onReady: (r) => { mem = new Uint8Array(r.memory); } } });
      const at = Atomics.load(v.ctrl, SLOT.PIXELS), fmt = Atomics.load(v.ctrl, SLOT.PIXFMT);
      out.gl[mode] = { display: (await import('../src/hle.js')).readHle(exe).header.display, status, stdout: Buffer.from(k.stdout ?? []).toString(),
        w: Atomics.load(v.ctrl, SLOT.WIDTH), h: Atomics.load(v.ctrl, SLOT.HEIGHT), fmt, px: mem && at ? [...mem.subarray(at, at + 8)] : null };
    }
    // SDL 1.2: an 8-bit surface, a 32-bit one, and OpenGL.
    const sdl12 = buildHle([{ file: 'ksdl12.c', source: readFileSync(join(ROOT, 'tests', 'kernel', 'ksdl12.c'), 'utf8') }], { name: 'ksdl12', env: ['kernel', 'gl', 'sdl12'] });
    out.sdl12 = { display: (await import('../src/hle.js')).readHle(sdl12).header.display };
    for (const mode of ['8', '32', 'gl']) {
      const c = makeControl(), v = controlViews(c), kb = makeKeyboard(v), m = makeMouse(v);
      m.at(10, 20); m.buttons(4);
      kb.push(0x48, 0, 1); kb.push(0x48 | 0x80, 0, 1); kb.push(0x10, 'q'.charCodeAt(0)); kb.push(0x10 | 0x80, 0);
      Atomics.store(v.ctrl, SLOT.PIXFMT, 99);                  // a block another program left
      let mem = null;
      const k = nodeFsKernel({ argv: ['ksdl12', mode], cwd: tmpdir(), sleep: false });
      const status = runBundle(sdl12, { kernel: k, display: { control: c, onReady: (r) => { mem = new Uint8Array(r.memory); } } });
      const at = Atomics.load(v.ctrl, SLOT.PIXELS), fmt = Atomics.load(v.ctrl, SLOT.PIXFMT);
      out.sdl12[mode] = { status, stdout: Buffer.from(k.stdout ?? []).toString(), w: Atomics.load(v.ctrl, SLOT.WIDTH), h: Atomics.load(v.ctrl, SLOT.HEIGHT), fmt,
        px: mem && at ? (fmt === 32 ? [...mem.subarray(at, at + 8)] : [mem[at], mem[at + 1]]) : null, pal: [...v.pal.subarray(3, 9)], pointer: Atomics.load(v.ctrl, SLOT.MOUSE_MODE) };
    }
    // With pthread, which needs stdio: the kernel's C library must still be the one printing.
    const withThreads = buildHle([{ file: 'kdisplay.c', source: readFileSync(TEST, 'utf8') }], { name: 'kdisplay', env: ['kernel', 'sdl2', 'pthread'] });
    { const k = nodeFsKernel({ argv: ['kdisplay'], sleep: false }); const status = runBundle(withThreads, { kernel: k }); out.threads = { status, stdout: Buffer.from(k.stdout ?? []).toString() }; }
  } catch (e) { out.error = String(e.stack).split('\n').slice(0, 3).join(' | '); }
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

const child = (hook = null) => {
  // A mutant may leave a program waiting for ever (an X client whose keys never come): a run that does
  // not end within the limit is a failed run, and its process group is killed whole.
  const r = spawnSync(process.execPath, [...(hook ? ['--import', pathToFileURL(hook).href] : []), SELF, '--child'], { encoding: 'utf8', maxBuffer: 1 << 24, timeout: 120000, detached: true });
  try { process.kill(-r.pid, 'SIGKILL'); } catch { /* the group already ended */ }
  if (r.error?.code === 'ETIMEDOUT') return { error: 'the run did not end within 120 s' };
  try { return JSON.parse(r.stdout); } catch { return { error: (r.stderr || `exit ${r.status}`).split('\n').find(Boolean) }; }
};
const FILES = 'IMG_Load 2x1, second pixel 0,0,255,128\nread back: through SDL_RWops\nrandom: getrandom 70000, tail filled, getentropy 0, key filled\n';
const EXPECT_OUT = `text r at frame 0\ntext g at frame 0\nbutton 2 at 10,20, frame 0\nframes 3 color ffffff00\n${FILES}`;
const verdict = (m) => {
  const c = [];
  c.push([!!m.ready && m.ready.control && m.ready.sabControl && m.ready.sabMemory, `onReady: the block and the memory, shared: ${JSON.stringify(m.ready)}`]);
  const b = m.block ?? {};
  c.push([b.w === 64 && b.h === 48 && b.fmt === 32 && b.state === 4 && b.exit === 0, `the block: ${b.w}x${b.h}, PIXFMT ${b.fmt}, STATE ${b.state}, EXITCODE ${b.exit}`]);
  c.push([JSON.stringify(m.first) === '[255,0,0,255]' && JSON.stringify(m.second) === '[0,255,255,255]', `pixels as B,G,R,A: ${JSON.stringify(m.first)} ${JSON.stringify(m.second)}`]);
  c.push([m.shown?.stdout === EXPECT_OUT && m.shown?.status === 0, `input reached SDL_PollEvent: ${JSON.stringify(m.shown?.stdout)}`]);
  c.push([m.headless?.stdout === `frames 3 color ff000000\n${FILES}` && m.headless?.status === 0, `headless, the same executable: ${JSON.stringify(m.headless?.stdout)}`]);
  const x = m.x11 ?? {};
  c.push([x.display === true && x.core?.status === 0 && x.core?.stdout === 'key r\nkey q\n' && x.core?.w === 32 && x.core?.h === 16 && x.core?.fmt === 32
    && JSON.stringify(x.core?.px) === '[255,0,0,255,0,255,255,255]', `X11 core requests, PIXFMT 32, keys at XNextEvent: ${JSON.stringify(x.core)}`]);
  c.push([x.image?.status === 0 && x.image?.stdout === 'key r\nkey q\n' && x.image?.fmt === 0 && JSON.stringify(x.image?.px) === '[1,2]'
    && JSON.stringify(x.image?.pal) === '[0,0,255,255,255,0]', `X11 8-bit XImage, PIXFMT 0 and the palette: ${JSON.stringify(x.image)}`]);
  for (const mode of ['sdl', 'glut']) {
    const g = m.gl?.[mode];
    c.push([g?.display === true && g?.status === 0 && g?.stdout === 'key r\nkey q\n' && g?.w === 32 && g?.h === 16 && g?.fmt === 32
      && JSON.stringify(g?.px) === '[255,0,0,255,0,255,255,255]', `OpenGL through ${mode === 'sdl' ? 'SDL 2' : 'GLUT'}, PIXFMT 32, keys: ${JSON.stringify(g)}`]);
  }
  for (const mode of ['8', '32', 'gl']) {
    const g = m.sdl12?.[mode];
    c.push([m.sdl12?.display === true && g?.status === 0 && g?.w === 64 && g?.h === 48 && g?.pointer === 1
      && (mode === '8' ? g.fmt === 0 && JSON.stringify(g.px) === '[1,2]' && JSON.stringify(g.pal) === '[0,0,255,255,255,0]' : g?.fmt === 32 && JSON.stringify(g.px) === '[255,0,0,255,0,255,255,255]')
      && g.stdout.startsWith('SDL_LoadBMP 2x1, second pixel 255,0,0\n') && ['key up\n', 'key q\n', 'button 2 at 10,20\n'].every((s) => g.stdout.includes(s)),
    `SDL 1.2 ${mode === 'gl' ? 'through OpenGL' : `${mode}-bit`}, its keys, pointer and files: ${JSON.stringify(g)}`]);
  }
  c.push([m.threads?.stdout === `frames 3 color ff000000\n${FILES}`, `with pthread (which needs stdio), still printed through the kernel: ${JSON.stringify(m.threads?.stdout)}`]);
  return c;
};

let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const base = child();
if (base.error) check(false, `the run: ${base.error}`);
for (const [ok, what] of verdict(base)) check(ok, what);

const MOD = join(ROOT, 'src', 'env', 'sdl2-display.js');
const src = readFileSync(MOD, 'utf8');
const REG = join(ROOT, 'src', 'env', 'registry.js');
const MUTATIONS = {
  "the kernel not providing stdio": ["kernel: { provides: ['stdio', 'popen'],", 'kernel: {', REG],
  "SDL's file reads left on stdio's store": ['    return M.hostFiles?.read(name) ?? null;', '    return null;', join(ROOT, 'src', 'env', 'sdl2.js')],
  "SDL's file writes left on stdio's store": ['    else M.hostFiles?.write(name, bytes);', '', join(ROOT, 'src', 'env', 'sdl2.js')],
  'the pixel format published as 0': ['Atomics.store(ctrl, SLOT.PIXFMT, 32);', 'Atomics.store(ctrl, SLOT.PIXFMT, 0);'],
  'an 8-bit SDL 1.2 surface leaving PIXFMT as it was': ['      Atomics.store(ctrl, SLOT.PIXFMT, 0);\n', '', join(ROOT, 'src', 'env', 'sdl12-display.js')],
  'SDL 1.2 given no page': ['if (program.M.sdl?.state && !env2.sdl2) attachSDL12Display', 'if (false) attachSDL12Display', join(ROOT, 'src', 'hle.js')],
  "SDL 1.2's palette not published": ['onPalette: (palette) => { views.pal.set(palette);', 'onPalette: () => {', join(ROOT, 'src', 'hle.js')],
  "SDL 1.2's arrow keys without their prefix": ['extended: !!e.extended,', '', join(ROOT, 'src', 'env', 'sdl12-display.js')],
  "SDL 1.2's file reads left on stdio's store": [': M.hostFiles?.read(path) ?? null;', ': null;', join(ROOT, 'src', 'env', 'sdl12.js')],
  'the keys not delivered where the program polls': ['prog.M.rt.SDL_PollEvent = function (...a) { deliverKeys(); return innerPoll.apply(this, a); };', ''],
  "the buttons passed in the page's order": ['(b & 1) | ((b & 4) >> 1) | ((b & 2) << 1)', 'b'],
  'x11 given no block to publish into': ['      publish: { ctrl: v.ctrl, pal: v.pal },', '      publish: null,', join(ROOT, 'src', 'hle.js')],
  "x11 not reading the block's keys": ['      keyboard: { pending: () => kb.pending(), next: () => kb.nextEvent() },', '      keyboard: null,', join(ROOT, 'src', 'hle.js')],
  "SDL 2's GL swaps not published": ['if (env2.sdl2gl && publishGL) env2.sdl2gl.onSwap =', 'if (false) env2.sdl2gl.onSwap =', join(ROOT, 'src', 'hle.js')],
  "GL read back as R,G,B,A": ['u8[out + 4 * i] = px[4 * i + 2];', 'u8[out + 4 * i] = px[4 * i];', join(ROOT, 'src', 'env', 'gl-publish.js')],
  'randomness written straight into guest memory': ['      globalThis.crypto.getRandomValues(part);\n      M.u8.set(part, buf + o);',
    '      globalThis.crypto.getRandomValues(M.u8.subarray(buf + o, buf + o + k));', join(ROOT, 'src', 'runtime', 'runtime.js')],
};
let mutant = join(ROOT, 'src', 'env', '.gate-hle-display-mutant.js');
const hook = join(ROOT, 'src', '.gate-hle-display-hook.mjs'), loader = join(ROOT, 'src', '.gate-hle-display-loader.mjs');
writeFileSync(hook, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(loader).href)});\n`);
const aim = (file) => (mutant = join(dirname(file), '.gate-hle-display-mutant.js'), writeFileSync(loader, [
  `const FROM = ${JSON.stringify(pathToFileURL(file).href)}, TO = ${JSON.stringify(pathToFileURL(mutant).href)};`,
  'export async function resolve(spec, ctx, next) { const r = await next(spec, ctx); return r.url === FROM ? { ...r, url: TO } : r; }',
].join('\n')));
try {
  // A control is only worth reading against a run that was green.
  if (bad) throw new Error('the unmutated run is red: no control is read');
  for (const [name, [from, to, file = MOD]] of Object.entries(MUTATIONS)) {
    const text = file === MOD ? src : readFileSync(file, 'utf8');
    if (!text.includes(from)) { check(false, `control ${name}: could not place the mutation (the source changed?)`); continue; }
    aim(file);
    // The mutant is written beside the module it replaces, so its relative imports still resolve.
    writeFileSync(mutant, text.replace(from, to));
    const m = child(hook);
    // Mutants land in several directories; the final cleanup only knows the last one.
    rmSync(mutant, { force: true });
    const failed = m.error ? [`the run fails (${m.error.slice(0, 60)})`] : verdict(m).filter(([ok]) => !ok).map(([, w]) => w.split(':')[0]);
    check(failed.length > 0, `control: ${name} -- ${failed.length ? `red: ${failed.join('; ')}` : 'went UNNOTICED'}`);
  }
} catch (e) { console.log(`skip controls: ${e.message}`); } finally { for (const f of [mutant, join(ROOT, 'src', 'env', '.gate-hle-display-mutant.js'), hook, loader]) rmSync(f, { force: true }); }

console.log(bad ? `\n${bad} check(s) failed` : '\na process with a display presents through the control block and reads its input there; the controls turn red');
process.exit(bad ? 1 : 0);
