// gate-rott.mjs — Rise of the Triad (targets/rott.json) from its start to the first level, on the shareware 1.3 data.
//
//   node --stack-size=7000 tools/gate-rott.mjs [--data=~/games/rott] [--write] [--dir=pictures/]
//   node --stack-size=7000 tools/gate-rott.mjs --capture --mirage=DIR --game=DIR     ROTT.EXE 1.3 run by MIRAGE
//
// The data is not in this repository; without it the gate says so and passes nothing. What it holds the run to:
//   - the game's OWN checksum of its data (W_CheckWADIntegrity), which covers the DOS handles of its files;
//   - THE SHIPPED ROTT.EXE's screens (goldens/rott-exe.json): the four menus on the way in and the level's first second,
//     every pixel and colour. Not motion, nor the logo, which both depend on the machine's speed;
//   - its sound effects: six, each after what calls for it. gate-mixers.mjs holds the mixer itself;
//   - four pictures, by hash, in goldens/rott.json. They were looked at when recorded, and are PRISM's own: they catch
//     a change, not an error that was there;
//   - controls: each thing this program needed from its compiler or its DOS, taken away, must be seen;
//   - the page's automatic PC speed (src/env/dos-display.js governor), on hosts of known speeds.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { buildTarget, loadTarget } from '../src/target.js';
import { governor, GOVERNOR } from '../src/env/dos-display.js';
import { writeIndexedPng } from './png.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const home = (p) => p.replace(/^~/, process.env.HOME ?? '');
const dataDir = home(arg('data', '~/games/rott'));
const GOLDEN = join(ROOT, 'goldens', 'rott.json'), EXE = join(ROOT, 'goldens', 'rott-exe.json');

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(66)} ${detail}`); };

// --- the governor
for (const [what, start, cost, want] of [
  ['a host at rest reaches the fastest PC', 4, 0.2, (u) => u === GOVERNOR.FASTEST],
  ['a loaded host gets a slower PC it can follow', 0.25, 8, (u) => u > 0.25 && 8 / u / 16 <= GOVERNOR.BUSY],
  ['a host in the band is left alone', 1, 6, (u) => u === 1],
]) {
  const clock = { usPerEdge: start }, step = governor(clock);
  for (let i = 0, now = 0; i < 4000; i++) {
    const work = cost / clock.usPerEdge;
    now += work;
    if (work < 16) { step(now, 16 - work); now += 16 - work; } else step(now, 0, i % 16 === 0);
  }
  report(want(clock.usPerEdge), what, `${start} -> ${clock.usPerEdge.toFixed(2)} us an edge`);
}

// --- the instructions of IRQ.C's fixebp: is the stack's segment a 32-bit one (bit 22 of its access rights)?
for (const [bit, want] of [[22, 1], [21, 0]]) {
  const source = `int big(void);
#pragma aux big = "mov bx, ss" "lar ebx, ebx" "mov eax, 0" "bt ebx, ${bit}" "jnc out" "mov eax, 1" "out:" value [eax] modify [ebx];
int main(void) { return big(); }`;
  const p = compileProgram([{ file: 'lar.c', source }], { resolve: builtinHeaderResolver({}), defines: { __WATCOMC__: '1000' }, collect: true });
  let got;
  try { got = p.run(['lar']).code; } catch (e) { got = e.message; }
  report(got === want, `lar and bt: bit ${bit} of the flat stack's access rights is ${want}`, `${p.failures.map((f) => f.message).join() || got}`);
}

if (!existsSync(join(dataDir, 'HUNTBGIN.WAD'))) {
  console.log(`SKIPPED: no HUNTBGIN.WAD in ${dataDir}: the game itself was not run`);
  process.exit(bad ? 1 : 0);
}

const ENTER = 0x1c, SPACE = 0x39, UP = 0x48, RIGHT = 0x4d, CTRL = 0x1d;
// Enter leaves the credits, then takes each menu's first choice: new game, episode, player, difficulty.
const keys = [[14000, SPACE], [18000, ENTER], [22000, ENTER], [25000, ENTER], [28000, ENTER], [31000, ENTER],
  [39000, UP, 2000], [41500, RIGHT, 1000], [43000, CTRL]].flatMap(([ms, scan, held = 150]) => [{ ms, scan }, { ms: ms + held, scan: scan | 0x80 }]);
const SHOTS = { title: 13.5, menu: 17, level: 38, fired: 43.4 };

// A screen's hash: 320x200 pixels of the DAC's six bits a colour.
const screen = (rgb) => createHash('sha256').update(rgb).digest('hex').slice(0, 16);

if (process.argv.includes('--capture')) {
  const from = (f) => import(pathToFileURL(join(home(arg('mirage')), f)));
  const { makeMachine } = await from('tools/harness.mjs'), { VFS } = await from('src/vfs.js'), { installAudio, clock } = await from('src/audio.js');
  const vfs = new VFS(), dir = home(arg('game'));
  for (const f of readdirSync(dir)) vfs.addFile(`\\${f.toUpperCase()}`, new Uint8Array(readFileSync(join(dir, f))));
  for (const [n, x] of Object.entries(loadTarget(join(ROOT, 'targets', 'rott.json')).files)) vfs.addFile(`\\${n}`, new TextEncoder().encode(x));
  vfs.chdir('\\');
  const { mc, dos } = makeMachine({ vfs, mem: 32 }), audio = installAudio(mc);
  dos.load(vfs.readFile('\\ROTT.EXE'), '', 'C:\\ROTT.EXE');
  const held = [];
  let last = null, since = 0, next = 0;
  // Its logo ends about four seconds after PRISM's, and the level loads for twenty seconds on MIRAGE's slower PC.
  const script = keys.filter((k) => k.ms < 32000).map((k) => ({ ...k, at: k.ms / 1000 + 4 })).sort((a, b) => a.at - b.at);
  while (clock(mc) < 62) {
    while (script.length && clock(mc) >= script[0].at) mc.pushScancodes([script.shift().scan]);
    mc.pumpKeyboard(); mc.runSlice(2000); audio.pull(44100);
    if (clock(mc) < next || !mc.vga?.modeX) continue;
    next = clock(mc) + 1 / 60;
    const { crtc, planes } = mc.vga, { dac } = mc.bios, pitch = crtc[0x13] * 2, start = (crtc[0x0c] << 8) | crtc[0x0d], rgb = new Uint8Array(192000);
    for (let i = 0; i < 64000; i++) {
      const x = i % 320, d = planes[(x & 3) * 0x10000 + ((start + ((i / 320) | 0) * pitch + (x >> 2)) & 0xffff)] * 3;
      rgb[i * 3] = dac[d]; rgb[i * 3 + 1] = dac[d + 1]; rgb[i * 3 + 2] = dac[d + 2];
    }
    const h = screen(rgb);
    if (h === last) continue;
    if (last && next - since > 0.1) held.push(last);
    last = h; since = next;
  }
  writeFileSync(EXE, `${JSON.stringify({ from: 'ROTT.EXE 1.3 shareware under MIRAGE: the screens it held for 0.1 s', screens: [...new Set(held)] })}\n`);
  console.log(`captured ${new Set(held).size} screens`);
}

function play(change = null, until = 44) {
  const target = structuredClone(loadTarget(join(ROOT, 'targets', 'rott.json')));
  change?.(target);
  const files = Object.fromEntries(readdirSync(dataDir).map((f) => [f, new Uint8Array(readFileSync(join(dataDir, f)))]));
  for (const [name, text] of Object.entries(target.files)) files[name] = new TextEncoder().encode(text);
  const { program: p } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files }, pcirq: { keys } } });
  const left = Object.entries(SHOTS), hashes = {}, sp = p.M.sp_, screens = [], effects = [];
  let nextLook = 0, silentSince = -1;
  p.M.sp_ = (...a) => {
    sp(...a);
    const s = p.M.vclock.us / 1e6;
    while (left.length && s >= left[0][1]) {
      const [name] = left.shift(), f = p.M.ega.indexed();
      hashes[name] = f && createHash('sha256').update(f.pix).update(Uint8Array.from(f.palette.flat())).digest('hex').slice(0, 16);
      if (f && arg('dir') && !change) writeIndexedPng(join(home(arg('dir')), `rott-${name}.png`), { pixels: f.pix, width: f.width, height: f.height, palette: f.palette.flat() });
    }
    if (s >= nextLook) {
      nextLook = s + 1 / 60;
      const f = p.M.ega.indexed();
      if (f?.width === 320 && f.height === 200) {
        const rgb = new Uint8Array(192000);
        for (let i = 0; i < 64000; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = f.palette[f.pix[i]][c] >> 2;
        const h = screen(rgb);
        if (h !== screens.at(-1)?.h) screens.push({ h, from: s });
        screens.at(-1).to = s;
      }
      // An effect: samples that are not silence, after a tenth of a second of it.
      if (p.M.soundcard.machine.sb.drain().samples.some((v) => v)) { if (s - silentSince > 0.1) effects.push(s); silentSince = s; }
    }
    if (s > until) throw new Error('__done');
  };
  p.M.leashDeadline = performance.now() + 60000;
  let end;
  try { end = `exited ${p.run(['ROTT.EXE']).code}`; } catch (e) { end = e.message; }
  return { hashes, end, text: p.M.output(), refused: p.failures, screens, effects };
}

const run = play();
report(!run.refused.length, 'no function is refused', run.refused.map((f) => `${f.fn}: ${f.message}`).join(' '));
report(run.end === '__done', 'it runs from the DOS prompt into the first level', run.end);
report(/NUMLUMPS=2103/.test(run.text) && !/has been modified/.test(run.text), "its own checksum accepts the shareware data");
if (process.argv.includes('--write')) { writeFileSync(GOLDEN, `${JSON.stringify(run.hashes, null, 2)}\n`); console.log('recorded'); }
const golden = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {};
for (const name of Object.keys(SHOTS)) report(!!golden[name] && run.hashes[name] === golden[name], `picture: ${name}`, run.hashes[name]);

// From the first menu to the level's second second: every screen held is one ROTT.EXE held.
const exe = new Set(JSON.parse(readFileSync(EXE, 'utf8')).screens);
const heldScreens = run.screens.filter((x) => x.from > 14 && x.from < 36 && x.to - x.from > 0.5);
const same = heldScreens.filter((x) => exe.has(x.h));
report(same.length >= 5 && same.length === heldScreens.findLastIndex((x) => exe.has(x.h)) + 1, "the menus and the level's first second are ROTT.EXE's screens", `${same.length}, at ${same.map((x) => x.from.toFixed(1)).join(' ')} s`);
report(run.effects.length === 6, 'the effects are heard', `${run.effects.length}, at ${run.effects.map((x) => x.toFixed(1)).join(' ')} s`);

const red = (what, change, until, seen) => { const r = play(change, until); report(seen(r), `control: ${what}`, `${r.end.slice(0, 60)} ${Object.values(r.hashes).join(" ")}`); };
red('handles that are not DOS\'s are refused by the checksum', function handles(t) { t.env.stdio = { dosHandles: false }; }, 1, (r) => /has been modified/.test(r.text));
red('a signed plain char changes the menu', function char(t) { t.compile.signedChar = true; }, 22, (r) => r.hashes.title === golden.title && r.hashes.menu !== golden.menu);
red('no effects configured, none heard', function mute(t) { t.files['SOUND.ROT'] = t.files['SOUND.ROT'].replace('FXMode 2', 'FXMode 0'); }, 26, (r) => !r.effects.length && r.hashes.menu === golden.menu);
red('a masked shift by -4 changes the level', function shift(t) { delete t.compile.negativeShift; }, 39, (r) => r.hashes.menu === golden.menu && r.hashes.level !== golden.level);

console.log(bad ? `\n${bad} WRONG` : '\nRise of the Triad starts, takes its menu and plays its first level.');
process.exit(bad ? 1 : 0);
