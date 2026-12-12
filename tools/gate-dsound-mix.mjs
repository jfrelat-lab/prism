// gate-dsound-mix.mjs — what DirectSound sounds like: src/env/dsound-mix.js (the mixer PRISM and MIRAGE share) and the
// path to it (src/env/dsound.c, src/env/dsound.js), held to Wine's dsound.
//
// tools/oracle/dsoundcap.cpp plays each scene. `--capture` runs it in the oracle container under Wine, whose ALSA driver
// writes the sound to a file, and keeps in goldens/dsound.json the level of each sine on each side, the peak and,
// for a buffer that ends, how long it was heard. Wine's stream has gaps at its start, so a level is the best of
// many windows of 25 ms. A normal run measures the same on the mixer alone, and on dsoundcap.cpp itself compiled
// by PRISM. Within 2 %: Wine's gain is 2^(v/600) where the SDK's hundredths of a decibel are 10^(v/2000).
//
//   node tools/gate-dsound-mix.mjs [--capture]
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { up, sh, SCRATCH } from './oracle.mjs';
import { buildTarget } from '../src/target.js';
import { createMixer, makeVoice, seekVoice } from '../src/env/dsound-mix.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), GOLDEN = join(ROOT, 'goldens', 'dsound.json');
// bits,channels,rate,volume,pan,frequency,loop,frames,kind,value -- every sine a whole number of periods, and of 40 Hz
const SCENES = {
  '16-bit mono': [['16,1,22050,0,0,0,1,2205,s,440'], [440]],
  '8-bit stereo, 6 dB down': [['8,2,11025,-600,0,0,1,2205,s,400'], [400]],
  'pan to the right': [['16,2,44100,0,1000,0,1,4410,s,440'], [440]],
  'volume and pan to the left': [['16,2,44100,-2000,-1500,0,1,4410,s,440'], [440]],
  'frequency raised by half': [['16,1,22050,0,0,33075,1,2205,s,440'], [660]],
  'frequency above the output\'s': [['16,1,44100,0,0,88200,1,4410,s,400'], [800]],
  'two buffers, two formats': [['16,1,22050,-300,0,0,1,2205,s,440', '8,2,11025,0,500,0,1,2205,s,1000'], [440, 1000]],
  'a high note, and its image': [['16,1,22050,0,0,0,1,2205,s,5000'], [5000, 17050]],
  'played once': [['16,1,22050,0,0,0,0,11025,s,440'], [440], 1500],
  'the lowest volume': [['16,1,22050,-10000,0,0,1,2205,s,440'], [440]],
};
let bad = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}${detail ? `  ${detail}` : ''}`); if (!ok) bad++; };

/** Of a stereo stream (get(frame, side), floats): each sine's best level a side, and how long it lasts in ms. */
function measure(get, frames, rate, hz) {
  const N = Math.round(rate / 40), levels = hz.map((h) => [0, 1].map((c) => {
    let best = 0;
    for (let a = 0; a + N <= frames; a += N >> 2) {
      let x = 0, y = 0;
      for (let i = 0; i < N; i++) { const v = get(a + i, c), t = 2 * Math.PI * h * i / rate; x += v * Math.cos(t); y += v * Math.sin(t); }
      best = Math.max(best, 2 * Math.hypot(x, y) / N);
    }
    return +best.toFixed(5);
  }));
  let first = 0, last = frames - 1;
  while (first < frames && Math.abs(get(first, 0)) < 1e-3) first++;
  while (last > first && Math.abs(get(last, 0)) < 1e-3) last--;
  return { levels, ms: Math.round(1000 * (last - first + 1) / rate) };
}

if (process.argv.includes('--capture')) {
  up();
  const dir = join(SCRATCH, 'dsound'); mkdirSync(dir, { recursive: true });
  copyFileSync(join(ROOT, 'tools', 'oracle', 'dsoundcap.cpp'), join(dir, 'dsoundcap.cpp'));
  writeFileSync(join(dir, 'alsa.conf'), 'pcm.default { type plug slave.pcm "cap" }\n'
    + 'pcm.cap { type file slave.pcm "nul" file "/work/dsound/out.raw" format "raw" }\npcm.nul { type null }\nctl.default { type hw card 0 }\n');   // alone: alsa.conf would read the container's ~/.asoundrc last
  const b = sh('cd /work/dsound && wineg++ -m32 -O1 -o dsoundcap.exe dsoundcap.cpp -ldsound -lole32 -ldxguid -luuid -lwinmm', { timeout: 600000 });
  if (!existsSync(join(dir, 'dsoundcap.exe.so'))) { console.log(`dsoundcap did not build:\n${b.stdout}${b.stderr}`); process.exit(1); }
  const g = { _doc: ['Wine 8.0 dsound playing tools/oracle/dsoundcap.cpp: each sine\'s level on the left and right (full scale 1), the',
    'milliseconds of sound for a buffer that ends. Written by node tools/gate-dsound-mix.mjs --capture.'], scenes: {} };
  for (const [name, [buffers, hz, ms = 900]] of Object.entries(SCENES)) {
    const r = sh(`cd /work/dsound && rm -f out.raw && ALSA_CONFIG_PATH=/work/dsound/alsa.conf DISPLAY=:7 WINEDEBUG=-all WINEDLLOVERRIDES='winedbg.exe=;mscoree,mshtml=' timeout -s KILL 60 wine ./dsoundcap.exe ${ms} ${buffers.join(' ')} 2>&1 | cat`, { timeout: 120000 });
    if (!existsSync(join(dir, 'out.raw'))) { console.log(`${name}: nothing captured\n${r.stdout}${r.stderr}`); process.exit(1); }
    const raw = readFileSync(join(dir, 'out.raw')), f = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~7)));
    g.scenes[name] = measure((i, c) => f[2 * i + c], f.length / 2, 48000, hz);             // Wine's mix: 32-bit floats, 48000 Hz
    if (ms === 900) delete g.scenes[name].ms;
    console.log(`  ${name}: ${JSON.stringify(g.scenes[name])}`);
  }
  writeFileSync(GOLDEN, `${JSON.stringify(g, null, 1)}\n`);
}
if (!existsSync(GOLDEN)) { console.log(`no ${GOLDEN}: node tools/gate-dsound-mix.mjs --capture`); process.exit(1); }
const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')).scenes;

const bytesOf = (spec) => {
  const [bits, channels, rate, volume, pan, freq, loop, frames, kind, value] = spec.split(',').map((x) => (/^[a-z]$/.test(x) ? x : +x));
  const b = new Uint8Array(frames * channels * bits / 8), dv = new DataView(b.buffer);
  for (let f = 0; f < frames; f++) for (let c = 0; c < channels; c++) {
    const x = (kind === 's' ? 0.5 * Math.sin(2 * Math.PI * value * f / rate) : value) * (c ? -0.5 : 1), i = f * channels + c;
    if (bits === 16) dv.setInt16(2 * i, Math.floor(x * 32767 + 0.5), true); else b[i] = Math.floor(x * 127 + 128.5);
  }
  return { b, voice: (more) => makeVoice({ read: (at, n) => b.subarray(at, at + n), size: b.length, channels, bits, freq: freq || rate, volume, pan, loop: !!loop, ...more }) };
};
const voice = (spec, more) => bytesOf(spec).voice(more);
const DIRECT = { rate: 48000, gain: 1 };
const direct = ([buffers, hz, ms = 900], change = DIRECT) => {
  const m = createMixer({ rate: change.rate }), v = buffers.map((s) => voice(s)), frames = Math.round(ms * change.rate / 1000), out = [];
  for (let i = 0; i < frames; i += 480) out.push(...m.mix(v, 480));
  return measure((i, c) => out[2 * i + c] / 32768 * change.gain, frames, change.rate, hz);
};
const wrong = (mine, wine) => {
  const said = mine.levels.flatMap((l, k) => l.flatMap((x, c) => (Math.abs(x - wine.levels[k][c]) <= Math.max(0.002, 0.02 * wine.levels[k][c]) ? [] : [`${'LR'[c]} ${x}, Wine ${wine.levels[k][c]}`])));
  // Wine pads the end with what its device had not taken: no shorter, and within two of its periods
  if (wine.ms !== undefined && (mine.ms < 490 || mine.ms > 510 || wine.ms < mine.ms - 5 || wine.ms > mine.ms + 40)) said.push(`heard ${mine.ms} ms, Wine ${wine.ms}`);
  return said.join('; ');
};
for (const [name, s] of Object.entries(SCENES)) { const w = wrong(direct(s), golden[name]); check(!w, `the mixer: ${name}`, w); }

// ---- the same program compiled by PRISM: dsound.c, dsound.js, the mixer at the page's rate ----
let heard = [];
const target = { name: 'dsoundcap', dir: 'tools/oracle', units: { list: ['dsoundcap.cpp'] }, generated: ['src/env/win32-app.c', 'src/env/win32.c', 'src/env/win32-gui.c', 'src/env/dsound.c'],
  env: ['stdio', 'dsound'], compile: { memory: 32, collect: true, cxx: { compiler: 'msvc', language: { '*.c': 'c' } } } };
for (const [name, [buffers, hz, ms = 900]] of Object.entries(SCENES)) {
  heard = [];
  const { program } = buildTarget(target, { root: ROOT, envExtra: { dsound: { onAudio: (s, n) => { for (let i = 0; i < 2 * n; i++) heard.push(s[i]); } } } });
  if (program.failures?.length) { check(false, 'dsoundcap.cpp compiles', program.failures.map((f) => `${f.fn}: ${f.message}`).join('; ')); break; }
  const r = program.run(['dsoundcap', String(ms), ...buffers]);
  program.M.dsound.pump();
  const w = heard.length ? wrong(measure((i, c) => heard[2 * i + c] / 32768, heard.length / 2, 44100, hz), golden[name]) : `no sound: ${r.stdout}`;
  check(!w, `the compiled program: ${name}`, w);
}

// ---- what the mixer promises beyond Wine's figures ----
{
  const spec = '16,2,22050,0,0,31234,1,2205,s,440', m = createMixer(), whole = m.mix([voice(spec)], 5000), v = [voice(spec)], parts = [];
  for (let i = 0, n = 1; i < 5000; n = (n * 7 + 3) % 311 + 1) { const k = Math.min(n, 5000 - i); parts.push(...m.mix(v, k)); i += k; }
  const worst = (a, b) => Math.max(...Array.from(a, (x, i) => Math.abs(x - b[i])));
  check(worst(whole, parts) <= 1, 'blocks of 1 to 311 frames meet without a seam');
  const fresh = []; for (let i = 0; i < 5000; i += 100) fresh.push(...m.mix([voice(spec, { pos: 4 * Math.floor(i * 31234 / 44100) })], 100));
  check(worst(whole, fresh) > 1000, 'control: a voice started again at each block is heard');

  const own = bytesOf('16,2,44100,0,0,0,0,4410,s,440'), o = m.mix([own.voice()], 4600), src = new Int16Array(own.b.buffer);
  check(src.every((x, i) => o[80 + i] === x) && o.subarray(0, 80).every((x) => !x), 'at the output\'s own rate and full volume, the samples are the buffer\'s');
  const clip = m.mix([voice('16,1,22050,0,0,0,1,2205,d,0.75'), voice('16,1,22050,0,0,0,1,2205,d,0.75')], 2000);
  check(clip[3000] === 32767, 'too loud a sum stops at full scale');
  const part = voice('16,1,44100,0,0,0,1,4410,d,0.5'); part.from = 100; part.to = 300;
  const p = m.mix([part], 400);
  check(p[2 * 139] === 0 && p[2 * 141] !== 0 && p[2 * 299] !== 0 && p[2 * 300] === 0, 'a voice played and stopped inside a block');
  let asked = 0; const ring = voice('16,1,22050,0,0,0,1,2205,s,440'), rd = ring.read; ring.read = (a, n) => { asked += n; return rd(a, n); };
  m.mix([ring], 44100);
  check(Math.abs(asked - 44100) <= 4, 'each source frame is read once', `${asked} bytes for a second of 22050 Hz mono`);
  const once = voice('16,1,44100,0,0,0,0,4410,s,440'); m.mix([once], 4500); const ended = once.done; seekVoice(once, 0);
  check(ended && !once.done, 'a buffer that does not loop is done at its end, until it is moved');
}
// ---- controls: a wrong gain, a wrong rate ----
{
  const s = SCENES['8-bit stereo, 6 dB down'], g = golden['8-bit stereo, 6 dB down'];
  check(wrong(direct(s, { rate: 48000, gain: 1.05 }), g), 'control: 5 % too loud is told apart');
  const t = ['16,1,22050,0,0,33750,1,2205,s,440'];
  check(wrong(direct([t, [660]]), golden['frequency raised by half']), 'control: a frequency 2 % off is told apart');
}
console.log(bad ? `\n${bad} FAILED` : '\ngate-dsound-mix: DirectSound sounds on PRISM as it does on Wine');
process.exit(bad ? 1 : 0);
