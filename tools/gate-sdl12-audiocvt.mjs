// gate-sdl12-audiocvt.mjs — SDL_BuildAudioCVT and SDL_ConvertAudio against SDL 1.2.15's own.
//
//   node tools/gate-sdl12-audiocvt.mjs
//
// src/env/sdl12-audiocvt.js transcribes SDL 1.2.15's src/audio/SDL_audiocvt.c. The reference here is
// that file itself, compiled by the i386 oracle's gcc: not the container's libSDL-1.2.so, which on
// Debian 12 is sdl12-compat -- SDL 1.2's API over SDL 2, whose converter resamples properly where
// 1.2.15 doubles samples and drops the remainder. Chocolate Doom's sound effects are exactly that
// case (11025 Hz mono 8-bit to the device's 44100 Hz stereo 16-bit), so the difference is audible.
//
// ONE PROBE, TWO BUILDS. tests/sdl/audiocvt.c converts a seeded buffer through every pairing of five
// formats, both channel counts and five rates, and prints what SDL_BuildAudioCVT answered (needed,
// len_mult, len_ratio), what SDL_ConvertAudio left (len_cvt) and a hash of the converted bytes. gcc
// links it with the real SDL_audiocvt.c, PRISM with the sdl12 environment; the outputs must be
// identical line for line.
//
// RED CONTROLS: each entry of MUTATIONS breaks one filter; every one must turn the comparison red,
// which proves the probe reaches that filter. They run after the real comparison, every time.
import { existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { up, sh, SCRATCH } from './oracle.mjs';
import { buildTarget } from '../src/target.js';
import { virtualClock } from '../src/env/clock.js';
import { FILTERS } from '../src/env/sdl12-audiocvt.js';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SDL = join(SCRATCH, 'sdl12src/SDL-1.2.15');
const URL = 'https://www.libsdl.org/release/SDL-1.2.15.tar.gz';

// --- the reference source: SDL 1.2.15, fetched once into the oracle's scratch directory.
if (!existsSync(join(SDL, 'src/audio/SDL_audiocvt.c'))) {
  try {
    mkdirSync(dirname(SDL), { recursive: true });
    execFileSync('sh', ['-c', `curl -sLf ${URL} | tar -xz -C '${dirname(SDL)}'`], { stdio: 'inherit' });
  } catch {
    skip(`no SDL 1.2.15 source at ${SDL}`, `fetch it: curl -sL ${URL} | tar -xz -C ${dirname(SDL)}`);
  }
}

// --- the reference: gcc, the probe, and SDL's own converter (SDL_SetError is all else it calls).
up();
mkdirSync(join(SCRATCH, 'audiocvt'), { recursive: true });
copyFileSync(join(ROOT, 'tests', 'sdl', 'audiocvt.c'), join(SCRATCH, 'audiocvt', 'audiocvt.c'));
const inc = '/work/sdl12src/SDL-1.2.15';
const real = sh(`cd /work/audiocvt && echo 'void SDL_SetError(const char *f, ...) { (void)f; }' > stub.c && ` +
  `gcc -O0 -I${inc}/include -I${inc}/src audiocvt.c stub.c ${inc}/src/audio/SDL_audiocvt.c -o audiocvt 2>&1 && ./audiocvt`);
if (real.code !== 0) skip(`the oracle could not build SDL 1.2.15's converter: ${(real.stdout || real.stderr).split('\n')[0]}`);
const want = real.stdout.trim().split('\n');

// --- PRISM: the same probe on the sdl12 environment.
const prism = () => {
  const target = { name: 'audiocvt', dir: 'tests/sdl', units: { list: ['audiocvt.c'] }, env: ['stdio', 'sdl12'], compile: { memory: 16 } };
  const { program } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files: {} }, sdl12: { clock: virtualClock() } } });
  return program.run(['audiocvt']).stdout.trim().split('\n');
};
const differ = (got) => want.reduce((n, line, i) => n + (line !== got[i] ? 1 : 0), 0) + Math.max(0, got.length - want.length);

const got = prism();
const bad = differ(got);
let shown = 0;
for (let i = 0; i < want.length && shown < 8; i++) if (want[i] !== got[i]) { shown++; console.log(`  real  ${want[i]}\n  PRISM ${got[i]}`); }
const converted = want.filter((l) => l.includes('len_cvt')).length;
console.log(`${bad ? ' BAD ' : '  ok '} ${want.length} pairings (${converted} converted) against SDL 1.2.15's SDL_audiocvt.c${bad ? `: ${bad} differ` : ''}`);

// --- the controls: each filter broken in turn must be seen. Indices are sdl12-audiocvt.js's.
const swapIn = (i, f) => { const was = FILTERS[i]; FILTERS[i] = f; try { return differ(prism()); } finally { FILTERS[i] = was; } };
const MUTATIONS = {
  // the endian swap that leaves the bytes alone
  endian: [1, (u8, buf, len, format) => [len, format ^ 0x1000]],
  // the sign flip on the low byte of a 16-bit sample instead of the high one
  sign: [2, (u8, buf, len, format) => { if ((format & 0xff) === 16) for (let i = 0; i + 1 < len; i += 2) u8[buf + i] ^= 0x80; else for (let i = 0; i < len; i++) u8[buf + i] ^= 0x80; return [len, format ^ 0x8000]; }],
  // 8 -> 16 bits with the byte in the LOW half
  'to16-low': [3, (u8, buf, len, format) => { for (let i = len - 1; i >= 0; i--) { u8[buf + 2 * i] = u8[buf + i]; u8[buf + 2 * i + 1] = 0; } return [len * 2, (format & ~0x0008) | 0x0010]; }],
  // 16 -> 8 bits from the low byte
  to8: [5, (u8, buf, len, format) => { for (let i = 0; i < len >> 1; i++) u8[buf + i] = u8[buf + 2 * i]; return [len >> 1, (format & ~0x9010) | 0x0008]; }],
  // mono -> stereo with the right channel silent
  stereo: [6, (u8, buf, len, format) => { const [n, f] = FILTERS_ORIGINAL[6](u8, buf, len, format); for (let i = (format & 0xff) === 16 ? 2 : 1; i < n; i += (format & 0xff) === 16 ? 4 : 2) u8[buf + i] = 0; return [n, f]; }],
  // stereo -> mono keeping the left channel instead of the mean
  mono: [7, (u8, buf, len, format) => { const w = (format & 0xff) >> 3; for (let i = 0; i < len / (2 * w); i++) for (let k = 0; k < w; k++) u8[buf + i * w + k] = u8[buf + 2 * i * w + k]; return [len >> 1, format]; }],
  // the rate doubled by repeating the whole buffer rather than each frame
  'mul2-mono': [8, (u8, buf, len, format) => { u8.copyWithin(buf + len, buf, buf + len); return [len * 2, format]; }],
  // the rate halved by keeping the second frame of each pair
  'div2-stereo': [11, (u8, buf, len, format) => { const f = (format & 0xff) >> 2; for (let i = 0; i < Math.floor(len / (2 * f)); i++) u8.copyWithin(buf + i * f, buf + (2 * i + 1) * f, buf + (2 * i + 2) * f); return [len >> 1, format]; }],
};
const FILTERS_ORIGINAL = [...FILTERS];
let silent = 0;
for (const [name, [index, broken]] of Object.entries(MUTATIONS)) {
  const n = swapIn(index, broken);
  if (!n) silent++;
  console.log(`${n ? '  ok ' : ' BAD '} control ${name.padEnd(12)} ${n ? `red: ${n} pairings differ` : 'went UNNOTICED: the probe does not reach that filter'}`);
}

if (bad || silent) { console.log(`\n${bad ? 'PRISM differs from SDL 1.2.15' : ''}${bad && silent ? '; ' : ''}${silent ? `${silent} control(s) unnoticed` : ''}`); process.exit(1); }
console.log(`\nSDL_BuildAudioCVT and SDL_ConvertAudio match SDL 1.2.15's on all ${want.length} pairings; ${Object.keys(MUTATIONS).length} controls red`);
