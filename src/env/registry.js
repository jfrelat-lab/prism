// registry.js — the environment installers, by name, in ONE place instead of five harnesses.
//
// Before this, a program's environment was whichever `install*()` its tool in tools/ happened to
// import: `installGo32` in quake.mjs, `installWatcom` in raven.mjs, `installAllegro` in mame.mjs and
// gate-sound.mjs. That works while one tool exists per program and stops working the moment a
// program is described by data rather than by code.
//
// Each entry knows two things a JSON file cannot state for itself: what the installer wants passed
// (M, or the port machine, or both) and what has to exist first. `installPIT` takes the machine, so
// the machine has to be there; `installCrtStatus` and `installVgaDac` likewise. That ordering is not
// a convention to remember, it is `needs`, and buildEnv resolves it.
//
// What is deliberately NOT here: a program's own instrumentation. Quake's frame cap and key script,
// Doom's fire trigger, the audio drain -- those wrap the PROGRAM's functions to observe it, and they
// are not environment. Describing the build in JSON does not make them declarative, and pretending
// otherwise would put game logic in a config file.

import { installStdio } from './stdio.js';
import { installPorts } from './ports.js';
import { installPIT } from './pit.js';
import { installCrtStatus } from './crtstatus.js';
import { installVgaDac } from './vgadac.js';
import { installVgaPlanar } from './vgaplanar.js';
import { installKbd8042 } from './kbd8042.js';
import { installGo32, GO32_VARS } from './go32.js';
import { installWatcom } from './watcom.js';
import { installBorland, BORLAND_DOS_H, BORLAND_VARS, BORLAND_BUILTINS } from './borland.js';
import { installDos } from './dos.js';
import { installPcIrq } from './pcirq.js';
import { installSoundCard } from './soundcard.js';
import { installEga } from './ega.js';
import { installBorlandLib, BORLAND_LIB_HEADERS, BORLAND_LIB_BUILTINS } from './borland-lib.js';
import { WATCOM_VARS } from './headers-watcom.js';
import { installAllegro, ALLEGRO_VARS } from './allegro.js';
import { KEYMAP39, KEY39_OF_SCAN } from './allegro39.js';
import { ALLEGRO39_VARS } from './allegro39.js';
import { ALLEGRO39_HEADER } from './headers-djgpp.js';
import { installDj } from './dj.js';
import { GETOPT_VARS } from './getopt.js';
import { FNMATCH_C } from './fnmatch.js';
import { SDL12_IMAGE_C, SDL12_IMAGE_PNG_C } from './sdl12-image.js';
import { installX11 } from './x11.js';
import { installPopen } from './popen.js';
import { installKernel, kernelBuiltins } from './kernel.js';
import { installDosDisk } from './dosdisk.js';
import { installDsp } from './dsp.js';
import { installDl } from './dl.js';
import { installThreads, pthreadBuiltins } from '../runtime/threads.js';
import { OPENAL_HEADERS } from './headers-openal.js';
import { installSDL2, sdl2Builtins, SDL2_VARS } from './sdl2.js';
import { installSDL2GL, sdl2glBuiltins, SDL2GL_VARS } from './sdl2gl.js';
import { installSDL3, sdl3Builtins } from './sdl3.js';
import { SDL2_HEADERS } from './headers-sdl2.js';
import { SDL12_HEADERS } from './headers-sdl12.js';
import { installSDL12, sdl12Builtins } from './sdl12.js';
import { PANGO_HEADERS, PANGO_C, PANGO_USED } from './pango.js';
import { SDL12_RWOPS_C, RWOPS_USED } from './sdl12-rwops.js';
import { MIXER_HEADERS, mixerApi, mixerBuiltins, MIXER_STATE } from './sdlmixer.js';
import * as T from '../sema/types.js';
import { installSvgalib } from './svgalib.js';
import { installConsole } from './console.js';
import { installVgaFont } from './vgafont.js';
import { installWsock } from './wsock.js';
import { installGL, glBuiltins } from './gl.js';
import { installGlut, glutBuiltins } from './glut.js';
import { installGlfw, glfwBuiltins } from './glfw.js';
import { installOpenCL, openclBuiltins } from './opencl.js';
import { GLUT_C } from './glut-c.js';
import { GLU_C } from './glu-c.js';
import { installGlu, gluBuiltins } from './glu.js';
import { installZlib, zlibBuiltins, ZLIB_H } from './zlib.js';
import { GL_HEADERS, GLX_HEADERS } from './headers-gl.js';
import { GLES_HEADERS, GLES2_HEADERS } from './headers-gles.js';
import { installGles, glesBuiltins } from './gles.js';
import { installEgl, eglBuiltins } from './egl.js';
import { EGL_HEADERS } from './headers-egl.js';
import { ANDROID_HEADERS } from './headers-android.js';
import { installJni } from './jni.js';
import { installOpenAL, openalBuiltins } from './openal-sdl12.js';
import { installGlx, glxBuiltins } from './glx.js';
import { installFxMesa, fxmesaBuiltins, FXMESA_H } from './fxmesa.js';
import { installWgl, wglBuiltins } from './wgl.js';
import { installD3D9, d3d9Builtins } from './d3d9host.js';
import { installDsound, dsoundBuiltins } from './dsound.js';
import { installWin32Display } from './win32-display.js';

/** The port machine, created once. compileProgram already makes one, so this usually finds it. */
const machineOf = (M) => (M.machine ?? installPorts(M));

export const ENV = {
  ports: { install: (M, _c, o) => machineOf(M, o) },
  stdio: { install: (M, _c, o) => installStdio(M, o) },
  /*
   * The C library of a process (src/env/kernel.js): files, descriptors, directories and clocks asked of
   * a kernel -- MIRAGE-LINUX's, or src/host/nodefs-kernel.js over the host's files -- in place of stdio's
   * store. Its option `kernel` is the interface object (docs/ARCHITECTURE.md), passed through `extra`.
   */
  /*
   * The kernel IS the C library's file half: an environment that needs stdio (pthread does) is
   * satisfied by it. Installed again after the kernel, stdio's store replaced the kernel's fopen,
   * fputs and the rest, and FreeCiv's server under MIRAGE wrote its --help into nowhere.
   */
  kernel: { provides: ['stdio', 'popen'], builtins: kernelBuiltins(T),
    // A DOS program that names its files as DOS does -- every real-mode one, and `dos` -- has src/env/dosdisk.js.
    install: (M, _c, o) => ((M.mod.model ?? 'i386') === 'i386' && !o.dos ? installKernel(M, o) : installDosDisk(M, o)) },
  console: { install: (M, _c, o) => installConsole(M, o) },

  /*
   * The three devices a whole DOS game turns out to need, plus the clock. Mode 13h is absent on
   * purpose: it is a linear framebuffer at 0xA0000, which PRISM already has because the low
   * megabyte is reserved, so there is no register set to emulate.
   */
  pit: { needs: ['ports'], install: (M, c, o) => installPIT(c.machine, M, o) },
  crtstatus: { needs: ['ports'], install: (M, c, o) => installCrtStatus(c.machine, o) },
  // Reachable as M.dac, the way the keyboard controller is M.kbd: a harness that wants to know what
  // colours the program set has nowhere else to ask, and gate-pixels.mjs needs exactly that.
  vgadac: { needs: ['ports'], install: (M, c, o) => (M.dac = installVgaDac(c.machine, o)) },
  // The keyboard controller is reached as M.kbd by everything that pushes a scan code into it.
  kbd8042: { needs: ['ports'], install: (M, c, o) => (M.kbd = installKbd8042(c.machine, o)) },

  /*
   * UNCHAINED PLANAR VGA -- mode X -- and it is OPTIONAL even for a DOS program, which is the whole
   * point of its being an env a target lists rather than something the platform switches on.
   *
   * MAME is the reason. Its tweaked 256x256 modes write the same register file, but leave Chain-4
   * SET, so the window stays linear and it needs nothing from here. Turning this on for every DOS
   * target would make it pay for a mechanism it does not use, and change the JavaScript it emits.
   * A target that does not name this emits, byte for byte, what it emitted before this existed.
   *
   * Naming it has one consequence beyond the device: the image must be PAGED, because a planar
   * window means an address no longer denotes one place. buildTarget turns that on for a target
   * that asks for this, and the check below refuses rather than silently drawing into flat memory.
   */
  vgaplanar: {
    needs: ['ports'],
    install: (M, c, o) => {
      if (!M.memmap) {
        throw new Error("env 'vgaplanar' needs a paged image — it is the page map that makes a " +
          'planar window mean anything. Set compile.paged in the target.');
      }
      // Four planes plus the scratch bank the multi-plane case is contained in, in GUEST memory:
      // a translation target has to be an address the emitted code can reach.
      const planes = M.rt.malloc(5 * 0x10000);
      M.u8.fill(0, planes, planes + 5 * 0x10000);
      return (M.vga = installVgaPlanar(c.machine, { map: M.memmap, planes, ...o }));
    },
  },

  // The three compilers' runtimes.
  go32: { install: (M, _c, o) => installGo32(M, o), vars: GO32_VARS },          // DJGPP: Quake
  // `vars` is the DATA half of a platform layer: what the LINKER provides in a real build. It has
  // to be real C with external linkage because the program takes its address -- Allegro's `screen`
  // and `key[]`, Heretic's `joystickx`. Declaring the environment therefore also supplies its
  // globals, which is why no target file has to remember them.
  watcom: { install: (M, _c, o) => installWatcom(M, o), vars: WATCOM_VARS },
  allegro: { install: (M, _c, o) => installAllegro(M, o), vars: ALLEGRO_VARS },
  // Allegro 3.9, which MAME 0.37b5 links: the same shim, the library's renumbered keys, its own
  // allegro.h. Two versions of one library, so a build names one of the two (src/env/allegro39.js).
  allegro39: { install: (M, _c, o) => installAllegro(M, { keymap: KEYMAP39, scanOf: KEY39_OF_SCAN, ...o }), vars: ALLEGRO_VARS + ALLEGRO39_VARS,
    headers: { 'allegro.h': ALLEGRO39_HEADER } },
  // Borland C++ real mode: its <dos.h>, the vector table, and the seam `int n` is answered through.
  // ...and the parts of its runtime library a program calls by name (src/env/borland-lib.js).
  borland: {
    install: (M, _c, o) => { installBorlandLib(M); return installBorland(M, o); },
    vars: BORLAND_VARS,
    headers: { ...BORLAND_LIB_HEADERS, 'dos.h': BORLAND_DOS_H },
    builtins: { ...BORLAND_LIB_BUILTINS, ...BORLAND_BUILTINS },
  },
  // The machine's DOS and BIOS under `int n` (src/env/dos.js): files through stdio, a VGA, no EMS.
  dos: { install: (M, _c, o) => installDos(M, o) },
  // Hardware interrupts (src/env/pcirq.js): a virtual clock counted in back edges, the PIT's IRQ0,
  // the PIC, delivery to the program's int 8 handler. Needs compile.safepoints, which is the clock.
  pcirq: { install: (M, _c, o) => installPcIrq(M, o) },
  // A Sound Blaster 16, AdLib, General MIDI and the PC speaker, on pcirq's clock (src/env/soundcard.js).
  soundcard: { needs: ['pcirq'], install: (M) => installSoundCard(M) },
  // The EGA's planes behind A000h (src/env/ega.js); a target naming it is compiled with the window.
  ega: { install: (M) => installEga(M) },
  // dj: Jump n Bump s DOS sound library, source-less and therefore answered rather than built.
  dj: { install: (M, _c, o) => installDj(M, o) },

  /*
   * POSIX getopt, supplied as C because it is pure logic over argv and its state is three globals
   * the program reads directly. Named by a target rather than given to everything: an extra
   * translation unit for every program would change the JavaScript every existing target emits.
   */
  getopt: { install: () => ({}), vars: GETOPT_VARS },
  // POSIX fnmatch, C for the same reason (src/env/fnmatch.js).
  fnmatch: { install: () => ({}), vars: FNMATCH_C },
  // SDL_image 1.2 as C over the program's libjpeg (src/env/sdl12-image.js).
  sdlimage12: { install: () => ({}), vars: SDL12_IMAGE_C },
  sdlimage12png: { install: () => ({}), vars: SDL12_IMAGE_PNG_C },     // ...built without libjpeg
  // POSIX's time zone variables, for a program that reads them (Tcl's clock). There is no zone: GMT.
  // The environment as an array, for a program that walks it (Tcl copies it into $env). It is empty:
  // getenv answers from the host's own table (stdio.js), and nothing here is inherited from a parent.
  environ: { install: () => ({}), vars: 'static char *__prism_environ[1];\nchar **environ = __prism_environ;\n' },
  tz: { install: () => ({}), vars: 'long timezone = 0;\nchar *tzname[2] = { "GMT", "GMT" };\n' },

  // The POSIX side, for the one target that is not a DOS program.
  x11: { install: (M, _c, o) => installX11(M, o) },
  popen: { install: (M, _c, o) => installPopen(M, o) },
  dsp: { install: (M, _c, o) => installDsp(M, o) },
  // dlopen over PRISM's symbol table: the modules are the target's, passed by buildTarget.
  dl: { install: (M, _c, o) => installDl(M, o) },
  /*
   * POSIX threads (src/runtime/threads.js): each a worker over the shared image, run one at a time by the
   * home thread. Its sleeps replace stdio's, so stdio goes first. The host passes `spawn` and `image`.
   */
  /*
   * OpenAL 1.1's headers and nothing else: what a build compiles against where the library is the
   * program's own business -- Doom 3's Linux client links openal/stubs.cpp, its own empty al* functions.
   */
  openal: { install: () => ({}), headers: OPENAL_HEADERS },
  /*
   * ...and OpenAL 1.1 itself, its sources mixed on SDL 1.2's device (src/env/openal-sdl12.js):
   * SuperTuxKart's sound.
   */
  'openal-sdl12': { needs: ['openal', 'sdl12'], install: (M) => installOpenAL(M), builtins: openalBuiltins(T) },
  pthread: { needs: ['stdio'], install: (M, _c, o) => installThreads(M, o), builtins: pthreadBuiltins(T) },
  /*
   * The VGA ROM font, for a platform layer that has to RASTERISE text rather than hand it to a
   * toolkit. The Win32 shim's ExtTextOut needs one; nothing else does yet.
   */
  vgafont: { install: (M, _c, o) => installVgaFont(M, o) },
  /*
   * Real TCP, on a thread of its own. NODE ONLY: a browser cannot open a socket at all, and the same
   * C would need a WebSocket relay behind it there -- which is a host binding, not a different shim.
   */
  wsock: { install: (M, _c, o) => installWsock(M, o) },

  /*
   * SDL2 for the Open* family. See src/env/sdl2.js.
   *
   * The headers AND the builtin signatures travel with the shim rather than in the global tables,
   * and all three must stay one artifact: the guest reads `surface->pixels` and `surface->pitch` at
   * offsets the header decides, the signature says what a call returns, and the shim writes the
   * values. Split them and they drift silently.
   *
   * Registered globally, these answered for SDL 1.2 programs too: corpus/jumpnbump-sdl12 resolved
   * SDL_Init, SDL_PollEvent, SDL_CreateRGBSurface and SDL_MapRGB against SDL2's implementations
   * without ever naming this environment.
   */
  sdl2: {
    /*
     * SDL_mixer rides along, because a program linking -lSDL2 -lSDL2_mixer expects to find it and
     * the library is the same one the SDL 1.2 environment names. Sharing the declarations is what
     * envHeaders() allows on purpose: it refuses two environments that supply one header with
     * DIFFERENT text, and identical text is not a conflict.
     */
    install: (M, _c, o) => {
      const sdl = installSDL2(M, o);
      const mix = { ...MIXER_STATE };
      Object.assign(M.rt, mixerApi(M, mix));
      M.mixer = mix;
      return sdl;
    },
    headers: { ...SDL2_HEADERS, ...MIXER_HEADERS },
    builtins: { ...sdl2Builtins(T), ...mixerBuiltins(T) },
    vars: SDL2_VARS,
  },

  // SDL 3 (src/env/sdl3.js), with NO headers: a program compiles against SDL 3's own, from its target's include path.
  sdl3: { install: (M, _c, o) => installSDL3(M, o), builtins: sdl3Builtins(T) },

  // OpenGL for SDL 2 (src/env/sdl2gl.js): a target names it beside sdl2 and gl to get it.
  sdl2gl: { needs: ['sdl2', 'gl'], install: (M) => installSDL2GL(M), vars: SDL2GL_VARS, builtins: sdl2glBuiltins(T) },

  /*
   * SDL 1.2, for the ports written against it. See src/env/headers-sdl12.js.
   *
   * Headers, signatures and shim as one entry, for the reason sdl2 keeps them together: the guest
   * reads surface->pixels and surface->pitch at offsets the header decides, the signature says what
   * each call returns, and the shim writes the values. tools/gate-sdl12abi.mjs holds the first two
   * to the real SDL 1.2 headers.
   *
   * The shim's work list was read off the program rather than recalled: with the headers in place
   * and no implementation, the build named all 40 symbols it could not resolve, and those are what
   * src/env/sdl12.js implements -- no more.
   */
  sdl12: {
    install: (M, _c, o) => installSDL12(M, o),
    headers: { ...SDL12_HEADERS, ...MIXER_HEADERS },
    builtins: { ...sdl12Builtins(T), ...mixerBuiltins(T) },
    // SDL_RWops as a structure, for a program that calls its functions
    vars: SDL12_RWOPS_C, when: (units) => units.some((u) => RWOPS_USED.test(u.source)),
  },

  // Pango's layouts as C over the program's FreeType, for SDL_Pango (src/env/pango.js)
  pango: { install: () => ({}), headers: PANGO_HEADERS, vars: PANGO_C, when: (units) => units.some((u) => PANGO_USED.test(u.source)) },

  /*
   * OpenGL 1.1's fixed-function pipeline and the GLUT on top of it (src/env/gl.js, glut.js). The
   * headers and signatures travel with them, as SDL's do; gl.h's values are held to Mesa's by
   * tools/gate-gl-abi.mjs.
   */
  gl: { install: (M, _c, o) => installGL(M, o), headers: GL_HEADERS, builtins: glBuiltins(T) },
  // GLUT's shapes are GLUT 3.7's own C (glut-c.js), drawn through gl and glu as its library draws them.
  glut: { needs: ['gl', 'glu'], install: (M, _c, o) => installGlut(M, o), vars: GLUT_C, builtins: glutBuiltins(T) },
  /*
   * GLFW 3's window, input and clock on that GL (src/env/glfw.js). No header: GLFW's own <GLFW/glfw3.h>
   * is the program's, from the copy its source bundles (Craft's deps/glfw/include).
   */
  glfw: { needs: ['gl'], install: (M, _c, o) => installGlfw(M, o), builtins: glfwBuiltins(T) },
  // OpenCL 1.1 on a CPU device: kernels compiled by PRISM itself (src/env/opencl.js). <CL/cl.h> is the program's.
  opencl: { needs: ['stdio'], install: (M, _c, o) => installOpenCL(M, o), builtins: openclBuiltins(T) },
  // OpenGL ES 1.1 over that GL (src/env/gles.js, MIRAGE's Android layer, shared): <GLES/gl.h>, fixed point, OES names.
  gles1: { needs: ['gl'], install: (M) => installGles(M), headers: GLES_HEADERS, builtins: glesBuiltins(T) },
  // OpenGL ES 2.0: gl.js's own programs and shaders, with what ES 2.0 says it is (gles.js's gles2): <GLES2/gl2.h>.
  gles2: { needs: ['gl'], install: (M) => installGles(M, { es: 2 }), headers: GLES2_HEADERS, builtins: {} },
  // EGL 1.4 for OpenGL ES (src/env/egl.js): <EGL/egl.h>; its window is gl.js's framebuffer.
  egl: { needs: ['gl'], install: (M, _c, o) => installEgl(M, o), headers: EGL_HEADERS, builtins: eglBuiltins(T) },
  // Android's NDK: <jni.h> and <android/log.h> (the JNIEnv a library's Java side hands it: src/env/jni.js).
  android: { install: (M, _c, o) => installJni(M, o), headers: ANDROID_HEADERS },
  // GLU over that GL (src/env/glu.js): the projection helper, quadric spheres, mipmap building.
  /*
   * The tessellator is GLU 9's libtess as C (glu-c.js), compiled only into a program that calls it and
   * does not compile libtess itself (Chromium B.S.U.'s target lists its units, for FTGL).
   */
  glu: { needs: ['gl'], install: (M) => installGlu(M), builtins: gluBuiltins(T), vars: GLU_C,
    when: (units) => units.some((u) => /\bglu(NewTess|BeginPolygon)\b/.test(u.source)) && !units.some((u) => /^gluNewTess\s*\(/m.test(u.source)) },
  // zlib's interface, imitated (src/env/zlib.js) and held to zlib 1.1.3 compiled from its own
  // source (targets/zlib.json, tools/gate-zlib.mjs): what a program linked with -lz gets here.
  zlib: { install: (M) => installZlib(M), headers: { 'zlib.h': ZLIB_H }, builtins: zlibBuiltins(T) },
  // GLX on the X11 shim, for GLQuake's gl_vidlinuxglx.c. See src/env/glx.js.
  // Mesa's 3Dfx context API, for Quake II's own Linux GL build (linux/gl_fxmesa.c). See src/env/fxmesa.js.
  fxmesa: { needs: ['gl'], install: (M, _c, o) => installFxMesa(M, o), headers: { 'GL/fxmesa.h': FXMESA_H }, builtins: fxmesaBuiltins(T) },
  // The host half of src/env/opengl32.c (Win32 GL): framebuffer size and SwapBuffers. See src/env/wgl.js.
  wgl: { needs: ['gl'], install: (M, _c, o) => installWgl(M, o), headers: {}, builtins: wglBuiltins(T) },
  // Direct3D 9: its objects (src/env/d3d9-com.js) over src/env/d3d9.js; src/env/d3d9.c is Direct3DCreate9. See src/env/d3d9host.js.
  d3d9: { install: (M, _c, o) => installD3D9(M, o), headers: {}, builtins: d3d9Builtins(T) },
  // The host half of src/env/dsound.c (DirectSound): the mixer, and the page's sound. See src/env/dsound.js.
  dsound: { install: (M, _c, o) => installDsound(M, o), headers: {}, builtins: dsoundBuiltins(T) },
  // user32, gdi32, comctl32 and comdlg32 from the host (MIRAGE's), for a process with a display: src/env/win32-display.js.
  // The units src/env/win32*.c of a build that names it yield those names (win32-names.js, yieldedBy).
  win32: { install: (M, _c, o) => installWin32Display(M, o), headers: {} },
  glx: { needs: ['gl', 'x11'], install: (M, _c, o) => installGlx(M, o), headers: GLX_HEADERS, builtins: glxBuiltins(T) },

  // svgalib: Quake's OTHER Linux display path, the console framebuffer. See src/env/svgalib.js.
  svgalib: { needs: ['ports'], install: (M, _c, o) => installSvgalib(M, o) },
};

/**
 * Install a named environment, in dependency order, and return every installer's result by name.
 *
 * `spec` is either a list of names or an object of name -> options; a name may also carry options
 * the caller cannot put in JSON (a `micros` clock, a keyboard queue) through `extra`.
 */
/** A target's environment names, whether its `env` is a list or an object of name -> options. */
export function envNames(spec) { return Array.isArray(spec) ? spec : Object.keys(spec ?? {}); }

export function buildEnv(M, spec, extra = {}) {
  const wanted = Array.isArray(spec) ? Object.fromEntries(spec.map(n => [n, {}])) : { ...spec };
  const out = {}, done = new Set();
  for (const name of Object.keys(wanted)) for (const p of ENV[name]?.provides ?? []) done.add(p);

  const install = (name, stack = []) => {
    if (done.has(name)) return;
    const entry = ENV[name];
    if (!entry) throw new Error(`unknown environment '${name}' (have: ${Object.keys(ENV).join(' ')})`);
    if (stack.includes(name)) throw new Error(`environment cycle: ${[...stack, name].join(' -> ')}`);
    for (const dep of entry.needs ?? []) install(dep, [...stack, name]);
    const opts = { ...(name === 'stdio' && wanted.watcom ? { dosHandles: true } : {}),
      // What the card's driver disk puts in AUTOEXEC.BAT.
      ...(name === 'stdio' && wanted.soundcard ? { env: { BLASTER: 'A220 I7 D1 H5 P330 T6' } } : {}), ...(wanted[name] ?? {}), ...(extra[name] ?? {}) };
    out[name] = entry.install(M, { machine: M.machine, ...out }, opts);
    done.add(name);
  };

  // A dependency pulled in implicitly still lands in `out`, so a caller that asked only for
  // `crtstatus` can still reach the machine it needed.
  for (const name of Object.keys(wanted)) install(name);
  out.machine = M.machine ?? null;
  return out;
}

/** The C an environment supplies, for the units list, in the order the names were given. */
export function envVars(spec) {
  const names = Array.isArray(spec) ? spec : Object.keys(spec ?? {});
  // `vars` is one unit's source, or a list of { file, source } units (GLUT's fonts: static names that clash);
  // `when`, given the program's units, says whether it wants them.
  return names.filter(n => ENV[n]?.vars).flatMap(n => (Array.isArray(ENV[n].vars) ? ENV[n].vars.map(u => ({ name: n, when: ENV[n].when, ...u })) : [{ name: n, when: ENV[n].when, source: ENV[n].vars }]));
}

/**
 * The HEADERS an environment supplies, which is the other half of `vars`: that one is the data a
 * linker would provide, this one is the declarations a compiler would find on the include path.
 *
 * It exists because one global table cannot serve two versions of a library. src/env/headers.js
 * spread SDL2's headers into every build, so a target compiled against SDL 1.2 asked for "SDL.h",
 * received SDL2's, and died on `SDLKey key;` at main.c:1847 -- the parser reads an unknown type
 * name as an expression. Not a missing header: the WRONG one, handed to a target that had named no
 * SDL environment at all.
 *
 * THE CONFLICT IS REFUSED RATHER THAN RESOLVED, and generally rather than by naming the pair. Two
 * environments that claim one header name with different text cannot both be right, and picking the
 * last one is how `SDL_Surface` ends up with fields the shim does not write. Same rule as the page
 * map's multiWrite and vgaplanar's check: refuse, and say which two.
 */
export function envHeaders(spec) {
  // With what each needs, as buildEnv installs it: glx's <GL/glx.h> is the gl environment's.
  const names = withNeeds(Array.isArray(spec) ? spec : Object.keys(spec ?? {}));
  const out = {}, from = new Map();
  for (const n of names) {
    for (const [file, text] of Object.entries(ENV[n]?.headers ?? {})) {
      const held = from.get(file);
      if (held !== undefined && out[file] !== text) {
        throw new Error(`environments '${held}' and '${n}' both supply the header '${file}', with ` +
          `different contents. They are two versions of one library and a build compiles against ` +
          `exactly one — name the one this program was written for.`);
      }
      out[file] = text;
      from.set(file, n);
    }
  }
  return out;
}

/**
 * The BUILTIN SIGNATURES an environment supplies -- the third piece that belongs to a library,
 * beside its headers and its `vars`.
 *
 * A signature says what a call takes and what it returns, so it decides the type of the value the
 * emitter hands back. Two versions of one library disagree there as surely as they disagree about a
 * struct: SDL 1.2's SDL_PollEvent fills an event whose `type` is a Uint8, SDL2's one whose `type` is
 * a Uint32, and both are called SDL_PollEvent. Registered in one global table, SDL2's answered for
 * an SDL 1.2 program that had not named it -- which does not crash, it invents keystrokes.
 *
 * Refused on conflict for the same reason envHeaders refuses: two environments claiming one name
 * are two versions of one library, and a build links against exactly one.
 */
/** The names with what they need, dependencies first, as buildEnv installs them. */
function withNeeds(names) {
  const out = [];
  const add = (n) => { if (out.includes(n)) return; for (const d of ENV[n]?.needs ?? []) add(d); out.push(n); };
  names.forEach(add);
  return out;
}

export function envBuiltins(spec) {
  // What an environment needs is installed with it (buildEnv), so its entry points are builtins too:
  // glut needs glu for the quadrics of GLUT's own shapes (glut-c.js).
  const names = withNeeds(Array.isArray(spec) ? spec : Object.keys(spec ?? {}));
  const out = new Map(), from = new Map();
  for (const n of names) {
    for (const [sym, sig] of Object.entries(ENV[n]?.builtins ?? {})) {
      const held = from.get(sym);
      if (held !== undefined && out.get(sym) !== sig) {
        throw new Error(`environments '${held}' and '${n}' both define the builtin '${sym}'. They ` +
          `are two versions of one library and a build links against exactly one — name the one ` +
          `this program was written for.`);
      }
      out.set(sym, sig);
      from.set(sym, n);
    }
  }
  return out;
}
