// gate-sdl-mixer.mjs — PRISM's SDL_mixer mixes sound effects as the real SDL_mixer 1.2 does.
//
// src/env/sdlmixer.js loads a WAV, converts it to the device's format and mixes channels itself, and
// what comes out is what a player hears. tests/sdl/mixer.c writes three WAV files in three formats,
// plays them together -- a chunk volume, a channel volume, a loop -- and captures the mixed stream
// through Mix_SetPostMix, the library's own tap. It runs against the real SDL 1.2.15 and SDL_mixer
// 1.2.12 in the oracle container (SDL_AUDIODRIVER=dummy), and through PRISM, on three devices that
// between them make every conversion SDL knows for PCM: halving and doubling a rate once and twice,
// 8 bits to 16 and back, mono to stereo and back. Every line must be the same -- the length of the
// stream, a checksum over every byte, samples along it.
//
// Controls: each rule the reference decided, swapped for its near miss.
//
//   node tools/gate-sdl-mixer.mjs
import { readFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { virtualClock, freeRunningClock } from '../src/env/clock.js';
import { checkLeash } from '../src/runtime/runtime.js';
import { FILTER, MIX_RULES } from '../src/env/sdlmixer.js';
import { up, sh, SCRATCH } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEVICES = [['22050', '16', '2'], ['11025', '8', '1'], ['44100', '16', '1']];

// --- the reference: the real libraries
up();
mkdirSync(join(SCRATCH, 'sdlmix'), { recursive: true });
copyFileSync(join(ROOT, 'tests', 'sdl', 'mixer.c'), join(SCRATCH, 'sdlmix', 'mixer.c'));
const built = sh('cd /work/sdlmix && gcc -O1 -o mixer mixer.c -I/usr/include/SDL -lSDL_mixer -lSDL 2>&1');
if (built.code !== 0) { console.log(` BAD  the reference did not build:\n${built.stdout}${built.stderr}`); process.exit(1); }
const reference = (device) => sh(`cd /work/sdlmix && SDL_AUDIODRIVER=dummy ./mixer ${device.join(' ')}; echo "(exit $?)"`).stdout;

// --- PRISM: the same source on its own SDL 1.2 and SDL_mixer, with a clock that only moves when
//     the program waits, so the run is the same run every time
let patchRt = null;   // a control's change to the library, applied to each build (see controls)
function prism(device) {
  const target = { name: 'sdl-mixer', dir: 'tests/sdl', units: { list: ['mixer.c'] }, env: ['stdio', 'sdl12'], compile: { memory: 16 } };
  const { program } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files: {} }, sdl12: { clock: virtualClock() } } });
  if (patchRt) patchRt(program.M.rt);
  const r = program.run(['mixer', ...device]);
  return `${r.stdout}(exit ${r.code})\n`;
}

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(62)} ${detail}`); };
const want = new Map();
for (const device of DEVICES) {
  const name = `${device[0]} Hz, ${device[1]}-bit, ${device[2] === '2' ? 'stereo' : 'mono'}`;
  const ref = reference(device);
  want.set(device, ref);
  // A reference that mixed nothing would agree with a mixer that mixes nothing.
  const frames = +(/mixed (\d+) frames/.exec(ref)?.[1] ?? 0);
  if (frames < 1000 || !ref.includes('(exit 0)')) { report(false, `${name}: the reference mixed a stream`, JSON.stringify(ref.slice(0, 120))); continue; }
  let got;
  try { got = prism(device); } catch (e) { got = `PRISM: ${e.message.split('\n')[0]}`; }
  const a = ref.split('\n'), b = got.split('\n');
  report(got === ref, `${name}: the mixed stream is the real mixer's`, `${a.filter((l, i) => l === b[i]).length} of ${a.length} lines, ${frames} frames`);
  if (got !== ref) {
    let shown = 0;
    for (let i = 0; i < Math.max(a.length, b.length) && shown < 4; i++) {
      if (a[i] !== b[i]) { console.log(`       line ${i + 1}\n         prism: ${JSON.stringify(b[i])}\n         real : ${JSON.stringify(a[i])}`); shown++; }
    }
  }
}

/*
 * Each control changes one rule, runs every device, and must be told apart on at least one. The
 * rule is put back afterwards whatever happened.
 */
const swap = (object, key, value) => { const was = object[key]; object[key] = value; return () => { object[key] = was; }; };
const controls = [
  ['two channels averaged by shift, not by division', () => swap(MIX_RULES, 'monoHalf', (sum) => sum >> 1)],
  ['an 8-bit sum that saturates at 255, not 254', () => swap(MIX_RULES, 'top8', 255)],
  ['a volume applied by shift, not by division', () => swap(MIX_RULES, 'scale16', (s, v) => (s * v) >> 7)],
  ['a halved rate that keeps the second frame of each pair', () => swap(FILTER, 'div2', (c) => {
    const n = Math.floor(c.len / (2 * c.unit));
    for (let i = 0; i < n; i++) for (let k = 0; k < c.unit; k++) c.buf[i * c.unit + k] = c.buf[(2 * i + 1) * c.unit + k];
    c.len = Math.floor(c.len / 2);
  })],
  ['a doubled rate that interpolates instead of repeating', () => swap(FILTER, 'mul2', (c) => {
    const src = c.buf.slice(0, c.len), n = Math.floor(c.len / c.unit);
    for (let i = 0; i < n; i++) for (let k = 0; k < c.unit; k++) {
      const here = src[i * c.unit + k], next = src[Math.min(i + 1, n - 1) * c.unit + k];
      c.buf[2 * i * c.unit + k] = here; c.buf[(2 * i + 1) * c.unit + k] = (here + next) >> 1;
    }
    c.len *= 2;
  })],
  ['8 bits widened without the sign change', () => swap(FILTER, 'sign', () => {})],
  // The calls Chocolate Duke3D found, each undone as the shim had them before.
  ['a second Mix_OpenAudio that opens the device anew', () => {
    patchRt = (rt) => { const open = rt.Mix_OpenAudio, close = rt.Mix_CloseAudio; rt.Mix_OpenAudio = (...a) => { while (rt.Mix_QuerySpec(0, 0, 0)) close(); return open(...a); }; };
    return () => { patchRt = null; };
  }],
  ['an effect registered and never run', () => {
    patchRt = (rt) => { rt.Mix_RegisterEffect = (chan, fn) => (chan === 3 && fn ? 1 : 0); };
    return () => { patchRt = null; };
  }],
  // ...and the ones Chocolate Doom's OPL music found.
  ['SDL_PauseAudio(0) that closes the device SDL_mixer opened', () => {
    patchRt = (rt) => { const pause = rt.SDL_PauseAudio; rt.SDL_PauseAudio = (on) => { if (!(on | 0)) while (rt.Mix_QuerySpec(0, 0, 0)) rt.Mix_CloseAudio(); else pause(on); }; };
    return () => { patchRt = null; };
  }],
  ['a music hook that is never called', () => {
    patchRt = (rt) => { rt.Mix_HookMusic = () => {}; };
    return () => { patchRt = null; };
  }],
  ['an effect on MIX_CHANNEL_POST refused', () => {
    patchRt = (rt) => { const reg = rt.Mix_RegisterEffect; rt.Mix_RegisterEffect = (chan, ...r) => ((chan | 0) === -2 ? 0 : reg(chan, ...r)); };
    return () => { patchRt = null; };
  }],
];
for (const [name, apply] of controls) {
  const undo = apply();
  let told = 0, ran = 0;
  try {
    for (const device of DEVICES) {
      let out;
      try { out = prism(device); ran++; } catch (e) { out = `threw: ${e.message.split('\n')[0]}`; }
      if (out !== want.get(device)) told++;
    }
  } finally { undo(); }
  // A control that threw on every device was not run, and proves nothing about the comparison.
  report(told > 0 && ran > 0, `control: ${name}`, ran ? `told apart on ${told} of ${DEVICES.length} devices` : 'could not be run');
}

/*
 * A WAIT FOR THE SOUND THAT CALLS NOTHING (tests/sdl/spin.c, Chocolate Duke3D's newgame()): only the
 * audio thread can end it, and here that thread's work is done at the safepoints. Built with them,
 * on a clock that is real time (a virtual one moves only when read, and this loop does not read it),
 * and on a leash, because the control is a loop that never ends.
 */
copyFileSync(join(ROOT, 'tests', 'sdl', 'spin.c'), join(SCRATCH, 'sdlmix', 'spin.c'));
const spinBuilt = sh('cd /work/sdlmix && gcc -O1 -o spin spin.c -I/usr/include/SDL -lSDL_mixer -lSDL 2>&1');
const spinRef = spinBuilt.code === 0 ? sh('cd /work/sdlmix && SDL_AUDIODRIVER=dummy timeout 20 ./spin; echo "(exit $?)"').stdout : `the reference did not build: ${spinBuilt.stdout}`;
function spin(withoutPump = false) {
  const target = { name: 'sdl-spin', dir: 'tests/sdl', units: { list: ['spin.c'] }, env: ['stdio', 'sdl12'], compile: { memory: 16, safepoints: true } };
  const { program } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files: {} }, sdl12: { clock: freeRunningClock() } } });
  const M = program.M;
  if (withoutPump) M.sp_ = () => { M.spBudget = 1 << 20; checkLeash(M); };
  M.leashDeadline = performance.now() + 5000;
  try { const r = program.run(['spin']); return `${r.stdout}(exit ${r.code})\n`; } catch (e) { return `threw: ${e.message.split('\n')[0]}`; }
}
report(spinRef.includes('the wait ended') && spinRef.includes('(exit 0)'), 'a wait for the sound ends on real SDL, by its audio thread', JSON.stringify(spinRef.split('\n')[0]));
const spun = spin();
report(spun === spinRef, 'and here, by the safepoints', JSON.stringify(spun.split('\n')[0]));
const unpumped = spin(true);
report(unpumped !== spinRef, 'control: safepoints that leave the audio alone', JSON.stringify(unpumped.split('\n')[0]));

/*
 * SDL_LockAudio (tests/sdl/lock.c), under SDL 1.2 and SDL 2: the callback, which the safepoints and SDL's calls run,
 * stays out while the program holds it.
 */
copyFileSync(join(ROOT, 'tests', 'sdl', 'lock.c'), join(SCRATCH, 'sdlmix', 'lock.c'));
const lockRef = sh('cd /work/sdlmix && gcc -O1 -o lock lock.c -I/usr/include/SDL -lSDL && SDL_AUDIODRIVER=dummy timeout 20 ./lock; echo "(exit $?)"').stdout;
report(lockRef === '0 torn, the callback ran\n(exit 0)\n', 'SDL_LockAudio on real SDL keeps its audio thread out', JSON.stringify(lockRef));
for (const env of ['sdl12', 'sdl2']) for (const broken of [false, true]) {
  const { program } = buildTarget({ name: `sdl-lock-${env}`, dir: 'tests/sdl', units: { list: ['lock.c'] }, env: ['stdio', env], compile: { memory: 16, safepoints: true } },
    { root: ROOT, envExtra: { stdio: { files: {} }, [env]: { clock: freeRunningClock() } } });
  if (broken) program.M.rt.SDL_LockAudio = () => {};
  program.M.leashDeadline = performance.now() + 15000;
  let out; try { const r = program.run(['lock']); out = `${r.stdout}(exit ${r.code})\n`; } catch (e) { out = `threw: ${e.message.split('\n')[0]}`; }
  if (broken) report(out !== lockRef && out.includes('the callback ran'), `control: ${env} with a lock that holds nothing`, JSON.stringify(out));
  else report(out === lockRef, `and on ${env}`, JSON.stringify(out));
}

if (bad) { console.log(`\n${bad} check(s) failed.`); process.exit(1); }
console.log('\nSound effects are mixed as SDL_mixer 1.2 mixes them.');
