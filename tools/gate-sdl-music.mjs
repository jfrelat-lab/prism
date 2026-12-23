// gate-sdl-music.mjs — a module played by PRISM's SDL_mixer sounds as the real one plays it.
//
//   node --stack-size=7000 tools/gate-sdl-music.mjs
//
// tests/sdl/music.c loads a module with Mix_LoadMUS and plays it for ever, as Tux Racer does; the target links
// libmikmod 3.1.8 and src/env/sdlmixer-mikmod.c. One checksum a buffer, all of them equal to:
//   1. the same library and glue built by i386 gcc (tests/sdl/music-native.c), on a ProTracker module made here:
//      two samples, one looping, with a slide, a vibrato, an arpeggio and a volume, played round more than twice.
//   2. Tux Racer's four tracks as Debian woody's own tuxracer, SDL_mixer 1.2.1 and all, played them: recordings of
//      its device under MIRAGE, .oracle/tuxracer/*-x86.wav, and $PRISM_TUX_MUSIC (default: the game's data in
//      OASIS's cache) for the modules. Said when missing.
// RED CONTROLS, on the glue: the volume not kept as the module's initial one (the second round is twice as loud),
// another md_volume, no panning separation.
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, cpSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { virtualClock } from '../src/env/clock.js';
import { up, SCRATCH } from './oracle.mjs';
import { reference, filesOf } from './ref-cache.mjs';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LIB = join(ROOT, 'corpus/mikmod/libmikmod-3.1.8'), GLUE = 'src/env/sdlmixer-mikmod.c';
if (!existsSync(LIB) || !existsSync(join(ROOT, 'corpus/mikmod-generated'))) skip('no corpus/mikmod', 'tools/mikmod-configure.mjs says where it is');

/** A 4-channel "M.K." module of two patterns: signed 8-bit samples, notes as ProTracker's periods. */
function makeModule() {
  const b = [], str = (s, n) => { for (let i = 0; i < n; i++) b.push(s.charCodeAt(i) || 0); }, be16 = (v) => b.push(v >> 8, v & 255);
  const wave = [new Array(64).fill(0).map((_, i) => (i < 32 ? 90 : -90)), new Array(3000).fill(0).map((_, i) => Math.trunc((((i * 37) % 201) - 100) * (3000 - i) / 3000))];
  str('prism', 20);
  for (let s = 0; s < 31; s++) { const w = wave[s]; str(w ? `s${s}` : '', 22); be16(w ? w.length / 2 : 0); b.push(0, w ? 64 - 16 * s : 0); be16(0); be16(s === 0 ? 32 : 1); }
  b.push(2, 127); for (let i = 0; i < 128; i++) b.push(i === 1 ? 1 : 0);
  str('M.K.', 4);
  const P = [428, 381, 339, 320, 285, 254, 226, 214];
  for (let p = 0; p < 2; p++) for (let row = 0; row < 64; row++) for (let c = 0; c < 4; c++) {
    const on = row % (4 + c) === 0, sample = on ? 1 + (c & 1) : 0, per = on ? P[(row + c * 3 + p) % 8] : 0;
    const fx = row === 0 && c === 0 ? [15, 4] : c === 0 ? [0, 0x47] : c === 1 ? [4, 0x48] : c === 2 && !on ? [1, 3] : c === 3 && on ? [12, 40] : [0, 0];
    b.push((sample & 0xf0) | (per >> 8), per & 255, ((sample & 15) << 4) | fx[0], fx[1]);
  }
  for (const w of wave) for (const v of w) b.push(v & 255);
  return Uint8Array.from(b);
}

const tux = JSON.parse(readFileSync(join(ROOT, 'targets/tuxracer.json'), 'utf8'));
const mikmod = tux.units.list.filter((u) => u.startsWith('mikmod/'));
const DEFINES = { HAVE_UNISTD_H: '1', HAVE_FCNTL_H: '1', HAVE_MALLOC_H: '1', HAVE_SRANDOM: '1' };
function prism(bytes, buffers, glue = GLUE) {
  const t = { name: 'sdl-music', dir: 'corpus', units: { list: ['../tests/sdl/music.c', ...mikmod] }, generated: [glue], include: tux.include.filter((i) => i.startsWith('mikmod')),
    defines: DEFINES, env: ['stdio', 'sdl12'], compile: { memory: 64, lenientPaste: true } };
  const { program } = buildTarget(t, { root: ROOT, envExtra: { stdio: { files: { 'm.mod': bytes } }, sdl12: { clock: virtualClock() } } });
  return program.run(['music', 'm.mod', String(buffers)]).stdout.trim().split('\n');
}
let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
const firstOff = (want, got) => want.findIndex((x, i) => x !== got[i]);

// --- 1: gcc's build. `ih.##name` and `name##(`, pastes that only gcc 2 let through, lose the ## in the copy it reads.
up();
const work = join(SCRATCH, 'sdlmusic'), module = makeModule(), N = 120;
rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true });
for (const d of ['playercode', 'loaders', 'drivers', 'mmio', 'include']) cpSync(join(LIB, d), join(work, d), { recursive: true });
cpSync(join(ROOT, 'corpus/mikmod-generated'), join(work, 'include'), { recursive: true });
for (const d of ['loaders', 'playercode']) for (const f of readdirSync(join(work, d)).filter((x) => x.endsWith('.c'))) {
  const p = join(work, d, f), s = readFileSync(p, 'latin1');
  writeFileSync(p, s.replace(/(\.|->)\s*##/g, '$1').replace(/##\s*\(/g, '('), 'latin1');
}
cpSync(join(ROOT, GLUE), join(work, 'glue.c')); cpSync(join(ROOT, 'tests/sdl/music-native.c'), join(work, 'main.c')); writeFileSync(join(work, 'm.mod'), module);
const cc = { code: 0, ...reference(filesOf(work), `gcc -O1 -w -std=gnu89 -fcommon ${Object.keys(DEFINES).map((d) => `-D${d}=1`).join(' ')} -Iinclude -o music main.c glue.c ${mikmod.map((u) => u.slice('mikmod/libmikmod-3.1.8/'.length)).join(' ')} && ./music m.mod ${N}`) };
if (cc.code !== 0) { console.log(` BAD  the reference did not build or run:\n${cc.stderr.slice(-600)}`); process.exit(1); }
const want = cc.stdout.trim().split('\n');
{ const got = prism(module, N), d = firstOff(want, got); check(want.length === N + 1 && d < 0, `a ProTracker module, ${N} buffers: gcc's ${d < 0 ? 'to the byte' : `differ at ${d}: ${want[d]} ${got[d]}`}`); }

// --- 2: the recordings, each from its first buffer that is not silent
const HERE = join(ROOT, '.oracle/tuxracer'), music = process.env.PRISM_TUX_MUSIC ?? join(homedir(), '.cache/oasis/layers/fe1ff0e5874745dd/usr/share/games/tuxracer/music');
for (const [wav, it] of [['title', 'start1-jt'], ['options1-jt', 'options1-jt'], ['race1-jt', 'race1-jt'], ['wonrace1-jt', 'wonrace1-jt']]) {
  const file = join(HERE, `${wav}-x86.wav`), track = join(music, `${it}.it`), rec = [];
  if (!existsSync(file) || !existsSync(track)) { console.log(`      not checked: ${it}.it (the recording or the game's data is not here)`); continue; }
  const w = readFileSync(file).subarray(44);
  for (let i = 0; i + 8192 <= w.length; i += 8192) {
    const b = w.subarray(i, i + 8192);
    if (!rec.length && !b.some((x) => x)) continue;
    let h = 2166136261; for (const x of b) h = Math.imul(h ^ x, 16777619) >>> 0;
    rec.push(h.toString(16).padStart(8, '0'));
  }
  const d = firstOff(rec, prism(new Uint8Array(readFileSync(track)), rec.length));
  check(rec.length > 200 && d < 0, `${it}.it, ${rec.length} buffers: the game's own recording ${d < 0 ? 'to the byte' : `differs at ${d}`}`);
}

// --- controls
const dir = mkdtempSync(join(tmpdir(), 'prism-music-')), source = readFileSync(join(ROOT, GLUE), 'utf8');
try {
  for (const [what, from, to] of [['the volume not kept as the initial one', '  if (m) m->initvolume =', '  if (0) m->initvolume ='], ['md_volume 97', 'md_volume = 96;', 'md_volume = 97;'], ['no panning separation', 'md_pansep = 128;', 'md_pansep = 0;']]) {
    if (!source.includes(from)) { check(false, `control: ${what}: the pattern is gone`); continue; }
    const f = join(dir, 'glue.c'); writeFileSync(f, source.replace(from, to));
    const got = prism(module, N, relative(ROOT, f)), d = firstOff(want, got);
    check(d >= 0 && got.length === N + 1, `control: ${what} -- ${d >= 0 ? `differs from buffer ${d}` : 'went UNNOTICED'}`);
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(bad ? `${bad} FAILED` : "Modules play through PRISM's SDL_mixer as through the real one, and the controls turn red.");
process.exit(bad ? 1 : 0);
