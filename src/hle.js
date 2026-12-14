// hle.js — a PRISM program as ONE executable file a kernel can exec, and the host-side runner for it.
//
// MIRAGE-LINUX runs a file that begins "\0hle <kind>\n" as a JavaScript process in a Worker, its system
// calls served by the kernel (MIRAGE's src/node/host.js; its `hle` layer in tools/oasis.mjs writes the
// magic). A PRISM program is the kind "prism": the magic, one line of JSON naming the PRISM revision
// that emitted it, then the static bundle (src/compile.js snapshotProgram: the memory image and the
// emitted JavaScript). One file, so `cp prog /tmp/x; /tmp/x` and a re-exec through argv[0] work.
//
//   "\0hle prism\n"                         11 bytes
//   <header>\n                              JSON on one line (no newline inside), UTF-8:
//       { format: 1, prism: <hash of PRISM's src/>, commit: <git commit or null>, name,
//         env: [environment names, 'kernel' among them], meta: <snapshot meta>,
//         asm: the program's own assembly, when it has some (src/target.js assemblyOf),
//         image: <bytes of image>, js: <bytes of JavaScript> }
//   <image>                                 header.image bytes: the 64 KB pages meta.pages lists
//   <js>                                    header.js bytes, UTF-8: the emitted module's source
//
// Browser-safe: nothing here touches node:*. The bundle runs only on the PRISM runtime of the revision
// that emitted it (the emitted code names that revision's runtime services); a host that knows its own
// revision passes it as `expectPrism` and a mismatch is refused by name rather than run.
import { loadSnapshot, bindLateBuiltins } from './compile.js';
import { buildEnv } from './env/registry.js';
import { makeControl, controlViews, makeKeyboard, makeMouse, makeKeyReader, makePacer, makeParker, SLOT, STATE } from './env/webhost.js';
import { attachSDL12Display } from './env/sdl12-display.js';
import { attachSDL2Display } from './env/sdl2-display.js';
import { sleepingClock } from './env/clock.js';
import { makeGlPublisher, makeGlutEvents } from './env/gl-publish.js';
import { attachPlanarDisplay, attachEgaDisplay, attachWatcomDisplay, TEXT_FRAME } from './env/dos-display.js';
import { installAsm } from './asm/link.js';
import { tasmModules, installTasm } from './asm/tasm-link.js';

export const HLE_MAGIC = '\0hle prism\n';
export const HLE_FORMAT = 1;
const MAGIC = Uint8Array.from(HLE_MAGIC, (c) => c.charCodeAt(0));

/**
 * The environments that draw: a process with one of them gets a display when its runner has one
 * (runProcess), and its header says so (`display: true`), so a runner need not keep the list.
 */
export const DISPLAY_ENVS = ['sdl2', 'sdl12', 'x11', 'glut', 'win32', 'vgaplanar', 'ega', 'watcom'];

/** Is it a PRISM executable? */
export const isHlePrism = (b) => !!b && b.length >= MAGIC.length && MAGIC.every((c, i) => b[i] === c);

/**
 * The executable file of a snapshot. `env` must name 'kernel': a process's C library is the kernel's.
 * `prism` is the emitting revision (src/build-cache.js prismHash() in Node). `headers`: the files of the
 * disk its #includes opened, [path, sha256] (tools/hle.mjs), what a cache of the build must also cover.
 */
export function writeHle({ meta, image, src }, { name = 'prog', env = ['kernel'], prism, commit = null, headers = null, envOptions = null, asm = null }) {
  if (!env.includes('kernel')) throw new Error(`an hle bundle runs as a process: its environment must name 'kernel' (has: ${env.join(' ')})`);
  if (!prism) throw new Error('an hle bundle must name the PRISM revision that emitted it');
  const js = new TextEncoder().encode(src);
  const header = new TextEncoder().encode(`${JSON.stringify({ format: HLE_FORMAT, prism, commit, name, env, display: env.some((e) => DISPLAY_ENVS.includes(e)), ...(headers ? { headers } : {}), ...(envOptions ? { envOptions } : {}), ...(asm ? { asm } : {}), meta, image: image.length, js: js.length })}\n`);
  const out = new Uint8Array(MAGIC.length + header.length + image.length + js.length);
  out.set(MAGIC, 0);
  out.set(header, MAGIC.length);
  out.set(image, MAGIC.length + header.length);
  out.set(js, MAGIC.length + header.length + image.length);
  return out;
}

/** The header and the snapshot of an executable file. Throws by name on anything that is not one. */
export function readHle(bytes) {
  if (!isHlePrism(bytes)) throw new Error('not a PRISM executable (no "\\0hle prism\\n" magic)');
  const nl = bytes.indexOf(10, MAGIC.length);
  if (nl < 0) throw new Error('PRISM executable: its header line is not terminated');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(MAGIC.length, nl)));
  if (header.format !== HLE_FORMAT) throw new Error(`PRISM executable: format ${header.format}, and this runtime reads ${HLE_FORMAT}`);
  const at = nl + 1;
  if (bytes.length !== at + header.image + header.js) throw new Error(`PRISM executable: ${bytes.length} bytes, its header says ${at + header.image + header.js}`);
  const image = bytes.subarray(at, at + header.image);
  const src = new TextDecoder().decode(bytes.subarray(at + header.image));
  return { header, snapshot: { meta: header.meta, image, src } };
}

/**
 * Run a loaded program as a process of `kernel` (the interface of docs/ARCHITECTURE.md): its C library
 * is the `kernel` environment, its arguments the kernel's argv. Returns the exit status, after calling
 * kernel.exit(status). An error that is not the program leaving (a trap, a defect) propagates, so that
 * the host reports it its own way (MIRAGE's worker: FAIL).
 */
export function runProcess(program, env, kernel, display = null, envOptions = null, asm = null) {
  // wsock.js would open the host's own sockets under Node: a process has its kernel's network, or none.
  const extra = { kernel: { kernel, dos: env.includes('watcom') }, wsock: { sockets: false } };
  // dlopen's table, soname -> module (tools/hle.mjs writes it into the header).
  if (env.includes('dl') && envOptions?.dl) extra.dl = { ...envOptions.dl };
  let screen = null, publishGL = null;
  const t0 = performance.now();
  const say = display?.log ?? (() => {});
  /*
   * OPENGL (src/env/gl.js): WebGL2 on an OffscreenCanvas the worker makes itself, else the software rasteriser
   * (Node). Each swap is published by gl-publish.js: an ImageBitmap to display.onBitmap where the host takes
   * one, else read back into guest memory as B,G,R,A, which any reader of the control block shows.
   */
  if (env.includes('gl')) {
    extra.gl = { backend: typeof OffscreenCanvas === 'undefined' ? 'soft' : 'webgl', extensions: envOptions?.gl?.extensions ?? [],
      onLost: () => say('WebGL context lost: a new one was created and the picture goes on') };
  }
  if (display) {
    /*
     * A DISPLAY (docs/ARCHITECTURE.md, "A display"): webhost.js's control block, the one PRISM's
     * own page reads, and the guest memory it points into. The worker cannot receive once main
     * runs, so input arrives through the block too, and the frame limiter waits on its wake channel.
     */
    const control = display.control ?? makeControl();
    const views = controlViews(control);
    const park = makeParker(views.ctrl);
    screen = { control, views, park, keyboard: makeKeyboard(views), mouse: makeMouse(views), reader: makeKeyReader(views), pace: makePacer(views.ctrl, display.fps ?? 60) };
    extra.sdl2 = { clock: sleepingClock((ms) => { park(ms); }) };
    extra.sdl12 = { clock: sleepingClock((ms) => { park(ms); }), onPalette: (palette) => { views.pal.set(palette); Atomics.add(views.ctrl, SLOT.PALGEN, 1); } };
    /*
     * An X client draws through Xlib's shim into the same block, as on PRISM's page (web/worker.js):
     * PIXFMT 32 for what core requests drew, PIXFMT 0 and the palette slots for an 8-bit XImage (DOOM).
     * A call that waits for an event parks up to a frame, cut short by input. `display.font` is the
     * VGA ROM's 8x16 glyphs (assets/vga-rom-8x16.bin) for the core font -- without it, none -- and for vgafont,
     * which reads them from the file under Node and has no other source in a page.
     */
    const { views: v, keyboard: kb } = screen;
    extra.x11 = {
      publish: { ctrl: v.ctrl, pal: v.pal },
      keyboard: { pending: () => kb.pending(), next: () => kb.nextEvent() },
      mouse: screen.mouse,
      wait: () => (park(16) && kb.pending() > 0) || undefined,
      onFrame: () => { screen.reader.endFrame(); screen.pace(); },
      font: display.font ?? null,
    };
    extra.vgafont = { bytes: display.font ?? null };
    extra.vgadac = { onChange: (palette) => { v.pal.set(palette); Atomics.add(v.ctrl, SLOT.PALGEN, 1); } };
    extra.go32 = { mouse: screen.mouse };
    extra.watcom = { publish: { ctrl: v.ctrl, pal: v.pal }, mouse: screen.mouse };
    if (env.includes('watcom')) extra.pit = { micros: () => performance.now() * 1000 };
    extra.dsound = { publish: { ctrl: v.ctrl, audio: v.audio } };
    extra.win32 = { host: display.win32 ?? null, screen, log: display.log };
    if (env.includes('gl')) {
      publishGL = makeGlPublisher({ name: 'GL', M: program.M, ctrl: v.ctrl, onBitmap: display.onBitmap ?? null, log: say });
      const frame = () => { screen.reader.endFrame(); screen.pace(); };
      // GLX: the window x11.js shows is the one whose swaps are shown (Blender's render window over its main one).
      const shown = (win) => !win || win === program.M.x11?.frameWindow();
      extra.glx = { onSwap: (_n, gl, win) => { if (shown(win)) publishGL(gl); frame(); }, onFlush: (gl) => { if (shown(gl.drawable)) publishGL(gl); } };
      extra.glut = { now: () => performance.now() - t0, stop: () => Atomics.load(v.ctrl, SLOT.STOP) !== 0, events: makeGlutEvents({ keyboard: kb, mouse: screen.mouse, M: program.M }),
        onSwap: (_n, gl) => { publishGL(gl); frame(); } };
    }
  }
  const env2 = buildEnv(program.M, env, extra);
  env2.win32?.bind(program);
  bindLateBuiltins(program);
  // The program's own assembly, after the environments: a routine that does `out` needs the ports to exist.
  if (asm?.tasm?.length) installTasm(program, tasmModules(asm.tasm, (n) => asm.files[String(n).toLowerCase()] ?? null));
  if (asm?.gas?.length) installAsm(program, { sources: asm.gas, symbols: program.globalAddrs ?? {}, machine: program.M.machine ?? null });
  if (screen) {
    const sdl = env2.sdl2 ? attachSDL2Display(program, env2, { ...screen, log: display.log }) : null;
    if (program.M.sdl?.state && !env2.sdl2) attachSDL12Display(program, { ...screen, publishGL, pointer: true, log: say });
    // An SDL_WINDOW_OPENGL window (sdl2gl): the frame gl.js drew, at every SDL_GL_SwapWindow.
    if (env2.sdl2gl && publishGL) env2.sdl2gl.onSwap = (gl) => { publishGL(gl); sdl.deliverKeys(); screen.reader.endFrame(); screen.pace(); };
    // A DOS program's own drawing (src/env/dos-display.js): the VGA's planes, or the EGA's.
    if (program.M.vga) attachPlanarDisplay(program, { ...screen, host: env2.go32 ?? null, log: say });
    else if (program.M.watcomHost) attachWatcomDisplay(program, { ...screen, idle: envOptions?.watcom?.idle });
    else if (program.M.ega) attachEgaDisplay(program, { ...screen, font: display.font ?? null });
    Atomics.store(screen.views.ctrl, SLOT.STATE, STATE.RUNNING);
    display.onReady?.({ control: screen.control, memory: program.M.u8.buffer });
  }
  let code;
  try {
    ({ code } = program.run(kernel.argv?.length ? [...kernel.argv] : ['prog']));
  } finally {
    program.M.syncDisk?.();                    // a DOS program's files it left open (src/env/dosdisk.js)
    if (screen) Atomics.store(screen.views.ctrl, SLOT.STATE, STATE.EXITED);
  }
  if (screen) Atomics.store(screen.views.ctrl, SLOT.EXITCODE, code);
  kernel.exit(code);
  return code;
}

/**
 * Run a PRISM executable. `kernel` is the interface; `argv` and `envp`, when given, stand for the
 * kernel's own; `expectPrism` is the host's PRISM revision, refused when the file's differs.
 * `display` (docs/ARCHITECTURE.md, "A display"): { control?, fps?, log?, font?, win32?, onReady({ control, memory }) }.
 */
export function runBundle(bytes, { kernel, argv, envp, expectPrism = null, display = null }) {
  const { header, snapshot } = readHle(bytes);
  if (expectPrism && header.prism !== expectPrism) {
    throw new Error(`PRISM executable '${header.name}' was emitted by PRISM ${header.prism.slice(0, 12)}, and this runtime is ${expectPrism.slice(0, 12)}`);
  }
  const k = argv || envp ? Object.create(kernel, { argv: { value: argv ?? kernel.argv }, envp: { value: envp ?? kernel.envp } }) : kernel;
  // With a display the page reads guest memory while the program runs: it must be shared.
  return runProcess(loadSnapshot(snapshot, { shared: !!display, beyond: display && header.env.includes('ega') ? TEXT_FRAME : 0 }), header.env, k, display, header.envOptions ?? null, header.asm ?? null);
}

