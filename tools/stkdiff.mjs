// stkdiff.mjs — SuperTuxKart 0.6.2a on PRISM against SuperTuxKart built natively, picture by picture.
//
// The native side: the units of targets/supertuxkart.json that corpus/supertuxkart-generated/build.json describes
// (STK, its Bullet and ENet, PLIB's five libraries), each with its own Makefile's DEFS, by g++ 12 and gcc in the oracle
// container (-std=gnu++98 -fpermissive, which g++ 3 was, and <cstddef> first, which g++ 3 headers gave; -msse2 -mfpmath=sse, as PRISM rounds float and double), over
// the real SDL 1.2, OpenAL, Ogg Vorbis and libstdc++ (PRISM's side has STLport), drawn by Mesa (llvmpipe) on a
// surfaceless EGL context -- tools/cubediff/wrap.c, as it is: sdl12.js's virtual clock, pump, input and date,
// transcribed, and `frame N <hash>` per swap -- and tools/stkdiff/glx.c. Its pictures are written as cube-frame-N.ppm: the name is Cube's.
//
// Both sides run in a directory holding data/ (STK's own lookup finds it there) and .supertuxkart/config, with no
// HOME: the configuration turns sound effects and music off. The game's state does not depend on them, but OpenAL
// Soft's null device consumes buffers on a clock of its own, so the calls STK makes to stream music would not be
// the same calls. Arguments: no start screen, a track, a kart, a number of karts, 320x240.
//
//   node tools/stkdiff.mjs [--frames=N] [--at=n1,n2,...] [--tol=8]
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, cpSync, rmSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CORPUS = join(ROOT, 'corpus'), STK = 'supertuxkart-0.6.2a';
const NATIVE = join(ROOT, '.oracle/stk-native');
export const ARGS = ['-N', '--track', 'lighthouse', '--kart', 'tux', '--numkarts', '4', '--screensize', '320x240'];
// The reader wants a node per player (PLAYERS is 4); their key bindings are left to the defaults.
export const CONFIG = `(tuxkart-config\n  (configFileVersion 7)\n  (sfx #f)\n  (music #f)\n${[1, 2, 3, 4].map((i) => `  (player-${i} (name "Player ${i}"))\n`).join('')})\n`;
const WRAPS = ['SDL_GetTicks', 'SDL_Delay', 'SDL_PollEvent', 'SDL_WarpMouse', 'SDL_GetMouseState', 'time', 'SDL_SetTimer',
  'SDL_OpenAudio', 'SDL_PauseAudio', 'SDL_CloseAudio', 'SDL_LockAudio', 'SDL_UnlockAudio', 'SDL_SetVideoMode',
  'SDL_GL_SetAttribute', 'SDL_GL_SwapBuffers', 'glDrawBuffer', 'glReadBuffer'].map((n) => `--wrap=${n}`).join(',');
const LIBS = '-lopenal -lvorbisfile -lvorbis -logg $(sdl-config --libs) -lGLU -lOpenGL -lEGL -lX11 -lm -lpthread';

/** The target's units that build.json describes, with their DEFS. */
function units() {
  const target = JSON.parse(readFileSync(join(ROOT, 'targets/supertuxkart.json'), 'utf8'));
  const defs = new Map(JSON.parse(readFileSync(join(CORPUS, 'supertuxkart-generated/build.json'), 'utf8')).units.map((u) => [u.file, u.defines]));
  return target.units.list.filter((u) => defs.has(u)).map((u) => ({ file: u, defines: defs.get(u) }));
}
const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The native build, made once into .oracle/stk-native (and again when wrap.c or the unit list changes). */
export function nativeBuild() {
  const wrap = readFileSync(join(ROOT, 'tools/cubediff/wrap.c'), 'utf8'), glx = readFileSync(join(ROOT, 'tools/stkdiff/glx.c'), 'utf8'), list = units();
  const includes = ['supertuxkart-generated/include', `${STK}/src`, `${STK}/src/bullet/src`, `${STK}/src/enet/include`,
    'plib-1.8.5/src/sg', 'plib-1.8.5/src/util', 'plib-1.8.5/src/ssg', 'plib-1.8.5/src/fnt'].map((d) => `-I${d}`).join(' ');
  const rules = list.map((u, i) => {
    const d = Object.entries(u.defines).map(([k, v]) => quote(`-D${k}=${v}`)).join(' ');
    const cmd = /\.c$/.test(u.file) ? `gcc -O0 -msse2 -mfpmath=sse -w ${includes} ${d}` : `g++ -std=gnu++98 -fpermissive -include cstddef -O0 -msse2 -mfpmath=sse -fsigned-char -w ${includes} $(SDLC) ${d}`;
    return `o/${i}.o: ${u.file}\n\t@${cmd.replace(/\$\(sdl-config --cflags\)/g, '$(SDLC)')} -c $< -o $@\n`;
  });
  const make = `SDLC := $(shell sdl-config --cflags)\nall: stk_native\n${rules.join('')}`
    + `wrap.o: wrap.c\n\tgcc -O0 $(SDLC) -c wrap.c -o wrap.o\n`
    + `glx.o: glx.c\n\tgcc -O0 -c glx.c -o glx.o\n`
    + `stk_native: ${list.map((_, i) => `o/${i}.o`).join(' ')} wrap.o glx.o\n\tg++ -o stk_native $^ ${LIBS.replace(/\$\(sdl-config --libs\)/, '$(shell sdl-config --libs)')} -Wl,${WRAPS}\n`;
  if (existsSync(join(NATIVE, 'stk_native')) && existsSync(join(NATIVE, 'Makefile')) && readFileSync(join(NATIVE, 'Makefile'), 'utf8') === make
    && readFileSync(join(NATIVE, 'wrap.c'), 'utf8') === wrap && readFileSync(join(NATIVE, 'glx.c'), 'utf8') === glx) return;
  mkdirSync(join(NATIVE, 'o'), { recursive: true });
  for (const d of [`${STK}/src`, 'plib-1.8.5/src', 'supertuxkart-generated/include']) {
    if (!existsSync(join(NATIVE, d))) cpSync(join(CORPUS, d), join(NATIVE, d), { recursive: true });
  }
  writeFileSync(join(NATIVE, 'wrap.c'), wrap);
  writeFileSync(join(NATIVE, 'glx.c'), glx);
  writeFileSync(join(NATIVE, 'Makefile'), make);
  const r = sh('cd /work/stk-native && make -j8 2>&1 | tail -30', { timeout: 7200000 });
  if (r.code !== 0 || !existsSync(join(NATIVE, 'stk_native'))) throw new Error(`native build failed: ${(r.stdout + r.stderr).slice(-1500)}`);
}

/** The run directory: data/ and .supertuxkart/config. */
function nativeData() {
  const dir = join(NATIVE, 'run');
  if (!existsSync(join(dir, 'data/stk_config.data'))) cpSync(join(CORPUS, STK, 'data'), join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, '.supertuxkart'), { recursive: true });
  writeFileSync(join(dir, '.supertuxkart/config'), CONFIG);
}

/** Native frames: { hashes, pictures: { n: { w, h, rgb } }, output }. */
export async function nativeFrames(frames, at = []) {
  nativeBuild();
  nativeData();
  writeFileSync(join(NATIVE, 'events.txt'), '');
  const { refCached, treeHash } = await import('./ref-cache.mjs');
  dataHash ??= treeHash(join(NATIVE, 'run/data'));
  return refCached(['stk-native', readFileSync(join(NATIVE, 'stk_native')), dataHash, CONFIG, String(frames), at.join(','), ARGS.join(' ')],
    () => nativeRun(frames, at));
}
let dataHash = null;
function nativeRun(frames, at) {
  const r = sh(`cd /work/stk-native/run && rm -f cube-frame-*.ppm && env -u HOME EVENTS=/work/stk-native/events.txt SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy `
    + `ALSOFT_DRIVERS=null FRAMES=${frames} PPM=${at.join(',')} ../stk_native ${ARGS.join(' ')} 2>&1`, { timeout: 3600000 });
  const pictures = {};
  for (const n of at) {
    const p = join(NATIVE, 'run', `cube-frame-${n}.ppm`);
    if (!existsSync(p)) continue;
    const b = readFileSync(p), m = b.toString('latin1', 0, 32).match(/^P6\n(\d+) (\d+)\n255\n/);
    pictures[n] = { w: +m[1], h: +m[2], rgb: new Uint8Array(b.subarray(m[0].length)) };
  }
  return { hashes: [...r.stdout.matchAll(/^frame \d+ ([0-9a-f]{8})$/gm)].map((x) => x[1]), pictures, output: r.stdout.slice(-4000) };
}

/** PRISM frames: { frames, pictures, output, error }. */
export async function prismFrames(frames, at = []) {
  const { loadTarget, buildTarget } = await import('../src/target.js');
  const { virtualClock } = await import('../src/env/clock.js');
  const files = {};
  const walk = (d, pre) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p, `${pre}${f}/`); else files[pre + f] = new Uint8Array(readFileSync(p)); } };
  walk(join(CORPUS, STK, 'data'), 'data/');
  files['.supertuxkart/config'] = new Uint8Array(Buffer.from(CONFIG));
  const b = buildTarget(loadTarget(join(ROOT, 'targets/supertuxkart.json')), { root: ROOT, compile: { safepoints: true },
    envExtra: { stdio: { files }, sdl12: { clock: virtualClock() } } });
  const M = b.program.M, pictures = {}, sdl = M.sdl.state;
  sdl.keyboard = { next: () => null };
  sdl.mouse = { poll: () => ({ x: 0, y: 0, buttons: 0 }), warp: () => {} };
  let n = 0;
  sdl.onSwap = (gl) => {
    n++;
    if (at.includes(n)) {
      const W = gl.state.width, H = gl.state.height, px = gl.readPixels(), rgb = new Uint8Array(W * H * 3);
      for (let i = 0; i < W * H; i++) { rgb[3 * i] = px[4 * i]; rgb[3 * i + 1] = px[4 * i + 1]; rgb[3 * i + 2] = px[4 * i + 2]; }
      pictures[n] = { w: W, h: H, rgb };
    }
    if (n >= frames) throw new Error('__frames_done');
  };
  M.spBudget = 200000;
  M.sp_ = () => { M.spBudget = 200000; };
  let error = null;
  try { b.program.run(['supertuxkart', ...ARGS]); } catch (e) { if (!/__frames_done/.test(e.message)) error = e.message.split('\n')[0]; }
  return { frames: n, pictures, output: String(M.output?.() ?? ''), error };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => process.argv.find((x) => x.startsWith(`--${k}=`))?.split('=')[1] ?? d;
  const frames = +arg('frames', 100), at = arg('at', '30,100').split(',').map(Number), tol = +arg('tol', 8);
  const { comparePictures } = await import('./cubediff.mjs');
  const t0 = Date.now();
  const nat = await nativeFrames(frames, at);
  console.log(`native: ${nat.hashes.length} frames (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  if (!nat.hashes.length) console.log(nat.output);
  if (process.argv.includes('--native-only')) process.exit(0);
  const t1 = Date.now();
  const mine = await prismFrames(frames, at);
  console.log(`PRISM: ${mine.frames} frames (${((Date.now() - t1) / 1000).toFixed(0)} s)${mine.error ? `, ${mine.error}` : ''}`);
  const { writeRgbPng } = await import('./png.mjs');
  for (const k of at) {
    if (!nat.pictures[k] || !mine.pictures[k]) { console.log(`frame ${k}: missing on ${nat.pictures[k] ? 'PRISM' : 'native'}'s side`); continue; }
    const c = comparePictures(mine.pictures[k], nat.pictures[k], tol);
    // PRISM | native, as B,G,R,A (png.mjs reads the page's byte order).
    const a = mine.pictures[k], r = nat.pictures[k], W = a.w, H = a.h, out = new Uint8Array(W * 2 * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) [a, r].forEach((p, side) => {
      const s = (y * W + x) * 3, o = (y * 2 * W + side * W + x) * 4;
      out[o] = p.rgb[s + 2]; out[o + 1] = p.rgb[s + 1]; out[o + 2] = p.rgb[s]; out[o + 3] = 255;
    });
    mkdirSync(join(ROOT, 'dist'), { recursive: true });
    writeRgbPng(join(ROOT, `dist/stkdiff-${k}.png`), { bytes: out, width: W * 2, height: H });
    console.log(`frame ${k}: ${c.off} of ${c.total} pixels off by more than ${tol} (${(100 * c.off / c.total).toFixed(2)}%), worst ${c.max}; dist/stkdiff-${k}.png (PRISM | native)`);
  }
}
