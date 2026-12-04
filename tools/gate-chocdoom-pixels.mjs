// gate-chocdoom-pixels.mjs — Chocolate Doom on PRISM shows what the real build shows, picture for picture.
//
//   node tools/gate-chocdoom-pixels.mjs              compare against goldens/chocdoom-pixels.json
//   node tools/gate-chocdoom-pixels.mjs --capture    (re)make the golden from the real build
//
// THE REFERENCE is Chocolate Doom 2.3.0 built by gcc in the oracle container from the Makefiles its
// own configure writes (tools/chocdoom-configure.mjs, the same configuration targets/chocolate-doom.json
// compiles), run on the real SDL 1.2 with SDL's dummy video driver, and watched from outside by
// tools/oracle/sdl12-capture.c: one FNV-1a hash per DISTINCT picture published (SDL_Flip, or the
// palette set on an 8-bit display, which repaints it), taken over the picture as RGB triples.
//
// THE RUN is the shareware's first recorded demo under -timedemo, which plays one game tic per frame
// as fast as it can: the pictures follow from the game's logic alone, never from a clock, so the two
// runs must be the same 5,000-odd pictures in the same order. That covers the game's simulation
// (a demo replays its inputs: one wrong tic and the player walks elsewhere), the software renderer,
// the status bar, the palette flashes, and the aspect-ratio stretch to 320x240 (i_scale.c). Sound is
// off on both sides (-nosound): what is heard is gate-sdl-mixer's and gate-sdl12-audiocvt's.
//
// The data is DOOM1.WAD from id's DOOM 1.9 shareware (doom19s.zip), whose demos are version 109,
// the version Chocolate Doom plays; PRISM_DOOM1_DATA names its directory.
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { loadTarget, buildTarget } from '../src/target.js';
import { virtualClock } from '../src/env/clock.js';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GOLDEN = join(ROOT, 'goldens', 'chocdoom-pixels.json');
const DATA = process.env.PRISM_DOOM1_DATA ?? join(process.env.HOME ?? '', 'games', 'doom-shareware', 'unpacked');
const WAD_SHA1 = '5b2e249b9c5133ec987b3ea77596381dc0d6bc1d';
// The display both sides are asked for, so neither picks one from what its SDL reports.
const ARGS = ['-iwad', 'DOOM1.WAD', '-timedemo', 'demo1', '-nosound', '-window', '-width', '320', '-height', '240', '-bpp', '8'];
const MIN_DISTINCT = 4000;

const wadPath = join(DATA, 'DOOM1.WAD');
if (!existsSync(wadPath)) skip(`DOOM1.WAD at ${DATA}`, 'unpack doom19s.zip (web/unpack.js reads it) and set PRISM_DOOM1_DATA to its directory');
const wad = readFileSync(wadPath);
if (createHash('sha1').update(wad).digest('hex') !== WAD_SHA1) skip(`${wadPath} is not the 1.9 shareware DOOM1.WAD (sha1 ${WAD_SHA1})`);

if (process.argv.includes('--capture')) {
  const { up, sh, SCRATCH } = await import('./oracle.mjs');
  up();
  const conf = join(SCRATCH, 'chocdoom-configure');
  if (!existsSync(join(conf, 'config.h'))) throw new Error('no configured tree: run node tools/chocdoom-configure.mjs first');
  const b = sh('cd /work/chocdoom-configure/src && make chocolate-doom > make.log 2>&1 || tail -20 make.log', { timeout: 1800000 });
  if (b.code !== 0 || !existsSync(join(conf, 'src', 'chocolate-doom'))) throw new Error(`the reference did not build:\n${b.stdout}`);
  const work = join(SCRATCH, 'chocdoom-pixels');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  copyFileSync(wadPath, join(work, 'DOOM1.WAD'));
  copyFileSync(join(ROOT, 'tools', 'oracle', 'sdl12-capture.c'), join(work, 'sdl12-capture.c'));
  const r = sh('cd /work/chocdoom-pixels && gcc -shared -fPIC -O1 -o sdl12-capture.so sdl12-capture.c -I/usr/include/SDL -ldl 2>&1 && '
    + 'HOME=/work/chocdoom-pixels SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy SDL12_CAPTURE_OUT=ref.txt LD_PRELOAD=./sdl12-capture.so '
    + `timeout 900 /work/chocdoom-configure/src/chocolate-doom ${ARGS.join(' ')} > run.log 2>&1`, { timeout: 1000000 });
  const lines = existsSync(join(work, 'ref.txt')) ? readFileSync(join(work, 'ref.txt'), 'utf8').trim().split('\n') : [];
  rmSync(join(work, 'DOOM1.WAD'), { force: true });           // the game's data does not stay in the scratch tree
  const display = lines.shift() ?? '';
  const screens = lines.map((l) => l.split(' ')[1]);
  if (screens.length < MIN_DISTINCT) throw new Error(`the reference showed ${screens.length} distinct pictures (${display}):\n${r.stdout}${readFileSync(join(work, 'run.log'), 'utf8').slice(-800)}`);
  writeFileSync(GOLDEN, `${JSON.stringify({
    _doc: 'Chocolate Doom 2.3.0 built by gcc against the real SDL 1.2 (sdl12-compat on Debian 12) in the oracle container, '
      + `dummy video and audio drivers, arguments ${ARGS.join(' ')}, on the 1.9 shareware DOOM1.WAD (sha1 ${WAD_SHA1}); `
      + 'watched by tools/oracle/sdl12-capture.c: one FNV-1a hash per distinct picture published, over its pixels as RGB triples, in order. '
      + 'Captured by tools/gate-chocdoom-pixels.mjs --capture.',
    args: ARGS, display, screens,
  })}\n`);
  console.log(`captured ${screens.length} distinct pictures (${display}) -> goldens/chocdoom-pixels.json`);
  process.exit(0);
}
if (!existsSync(GOLDEN)) { console.log('no goldens/chocdoom-pixels.json: run with --capture first'); process.exit(1); }
const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
if (JSON.stringify(golden.args) !== JSON.stringify(ARGS)) { console.log(' BAD  the golden was captured with other arguments: capture again'); process.exit(1); }

/** The display as SDL_GetRGB sees it: every pixel through the surface's own format and palette. */
function hashDisplay(M, surface) {
  const d = M.mod.dv, u8 = M.u8;
  const fmt = d.getUint32(surface + 4, true), w = d.getInt32(surface + 8, true), h = d.getInt32(surface + 12, true);
  const pitch = d.getUint16(surface + 16, true), pixels = d.getUint32(surface + 20, true);
  const bytes = u8[fmt + 5], palette = d.getUint32(fmt, true);
  const colors = palette ? d.getUint32(palette + 4, true) : 0;
  const mask = (o) => d.getUint32(fmt + o, true), shift = (o) => u8[fmt + o], loss = (o) => u8[fmt + o];
  const [rm, gm, bm] = [mask(16), mask(20), mask(24)], [rs, gs, bs] = [shift(10), shift(11), shift(12)], [rl, gl, bl] = [loss(6), loss(7), loss(8)];
  let hsh = 2166136261 >>> 0;
  for (let y = 0; y < h; y++) {
    const row = pixels + y * pitch;
    for (let x = 0; x < w; x++) {
      let r, g, b;
      if (bytes === 1) { const c = colors + 4 * u8[row + x]; r = u8[c]; g = u8[c + 1]; b = u8[c + 2]; }
      else {
        const p = bytes === 2 ? d.getUint16(row + 2 * x, true) : d.getUint32(row + 4 * x, true);
        // SDL_GetRGB: the channel shifted down, then widened back to 8 bits by its loss.
        const ch = (m, s, l) => { const v = ((p & m) >>> s) << l; return (v | (v >>> (8 - l))) & 0xff; };
        r = ch(rm, rs, rl); g = ch(gm, gs, gl); b = ch(bm, bs, bl);
      }
      hsh = Math.imul(hsh ^ r, 16777619); hsh = Math.imul(hsh ^ g, 16777619); hsh = Math.imul(hsh ^ b, 16777619);
    }
  }
  return (hsh >>> 0).toString(16).padStart(8, '0');
}

/** For debugging (--dump=a,b,...): the display as a PPM, through the same decoding as the hash. */
const DUMP = (process.argv.find((a) => a.startsWith('--dump='))?.slice(7) ?? '').split(',').filter(Boolean).map(Number);
function dumpDisplay(M, surface, file) {
  const d = M.mod.dv, u8 = M.u8, fmt = d.getUint32(surface + 4, true), w = d.getInt32(surface + 8, true), h = d.getInt32(surface + 12, true);
  const pitch = d.getUint16(surface + 16, true), pixels = d.getUint32(surface + 20, true), colors = d.getUint32(d.getUint32(fmt, true) + 4, true);
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = colors + 4 * u8[pixels + y * pitch + x]; out.set(u8.subarray(c, c + 3), (y * w + x) * 3); }
  writeFileSync(file, Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), out]));
}
/** The demo on PRISM; the distinct pictures it publishes, in order. */
function prism({ mutate = null, stop = golden.screens.length } = {}) {
  const built = buildTarget(loadTarget(join(ROOT, 'targets', 'chocolate-doom.json')), {
    root: ROOT, envExtra: { stdio: { files: { 'DOOM1.WAD': new Uint8Array(wad) } }, sdl12: { clock: virtualClock() } },
  });
  const { program } = built, M = program.M;
  M.write = () => {};
  if (mutate) mutate(M);
  const shown = [];
  let last = '';
  const record = (surface) => {
    if (!surface || surface !== M.sdl.state.surface) return;
    const hash = hashDisplay(M, surface);
    if (hash === last && shown.length) return;
    last = hash; shown.push(hash);
    if (DUMP.includes(shown.length - 1)) dumpDisplay(M, surface, join(ROOT, ".oracle", `prism-dump-${shown.length - 1}.ppm`));
    if (shown.length >= stop) throw new Error('__done');
  };
  for (const name of ['SDL_Flip', 'SDL_SetColors']) {
    const inner = M.rt[name];
    M.rt[name] = function (surface, ...rest) { const r = inner.call(this, surface, ...rest); record(surface); return r; };
  }
  try { program.run(['chocolate-doom', ...ARGS]); } catch (e) { if (e.message !== '__done') return { shown, error: e.message.split('\n')[0] }; }
  return { shown, error: null };
}

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(62)} ${detail}`); };
const lead = (shown) => { let i = 0; while (i < shown.length && shown[i] === golden.screens[i]) i++; return i; };
/*
 * THE ONE PICTURE NO BUILD PINS. At tic 606 the shotgun sprite is drawn with a column whose first
 * row starts at frac -71, and R_DrawColumn reads source[(frac >> 16) & 127] = source[127]: past the
 * end of the patch column, past the end of the cached lump, into the header of the zone block that
 * follows it -- the top byte of its `user` pointer (memblock_t in z_zone.c). One pixel of the view
 * (183,155 on the 320x240 display) is that byte through the colormap. The real build in the
 * container has the pointer in glibc's brk heap (0x00582ed8: top byte 0), PRISM above its 16 MB
 * zone (0x012005d0: top byte 1). It is vanilla Doom's own over-read, and its value is a heap address:
 * shown by instrumenting r_draw.c on both sides (every draw touching the pixel, and the 32 bytes
 * around the read), 2026-12-04. Every other picture must be the reference's exactly.
 */
const ADDRESS_DEPENDENT = new Set([640]);
const unexplained = (shown) => shown.map((h, i) => i).filter((i) => shown[i] !== golden.screens[i] && !ADDRESS_DEPENDENT.has(i));

report(golden.screens.length >= MIN_DISTINCT, `the reference showed at least ${MIN_DISTINCT} distinct pictures`, `${golden.screens.length} (${golden.display})`);
const t0 = performance.now();
const run = prism();
report(!run.error, 'the demo played through on PRISM', run.error ?? `${run.shown.length} pictures in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
const wrong = unexplained(run.shown);
report(run.shown.length === golden.screens.length && !wrong.length, 'every picture is the real build\'s, in the same order',
  wrong.length ? `${wrong.length} differ, the first at picture ${wrong[0]}` : `${run.shown.length} of ${golden.screens.length}, ${[...ADDRESS_DEPENDENT].filter((i) => run.shown[i] !== golden.screens[i]).length} of them address-dependent (see ADDRESS_DEPENDENT)`);

// Controls, on the first 400 pictures: each must part from the reference.
const short = 400;
const swapped = prism({
  stop: short,
  mutate: (M) => {
    const inner = M.rt.SDL_SetColors;
    M.rt.SDL_SetColors = (s, colors, first, n) => {
      for (let i = 0; i < n; i++) { const at = colors + 4 * i, r = M.u8[at]; M.u8[at] = M.u8[at + 2]; M.u8[at + 2] = r; }
      return inner(s, colors, first, n);
    };
  },
});
report(lead(swapped.shown) < short, 'control: a palette with red and blue exchanged is told apart', `parts at picture ${lead(swapped.shown)}`);
// One pixel changed after the exception: the exception must not hide its neighbours.
const nudged = prism({
  stop: 700,
  mutate: (M) => {
    let flips = 0;
    const inner = M.rt.SDL_Flip;
    M.rt.SDL_Flip = (surface) => {
      if (++flips > 650) { const p = M.mod.dv.getUint32(surface + 20, true) + 100 * 320 + 50; M.u8[p] ^= 1; }
      return inner(surface);
    };
  },
});
report(unexplained(nudged.shown).length > 0, 'control: one pixel changed after picture 640 is told apart', `${unexplained(nudged.shown).length} pictures differ`);

if (bad) { console.log(`\n${bad} check(s) failed.`); process.exit(1); }
console.log('\nChocolate Doom shows on PRISM what it shows on the real SDL 1.2, picture for picture.');
