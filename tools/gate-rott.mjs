// gate-rott.mjs — Rise of the Triad (targets/rott.json) from its start to the first level, on the shareware 1.3 data.
//
//   node --stack-size=7000 tools/gate-rott.mjs [--data=~/games/rott] [--write] [--dir=pictures/]
//
// The data is not in this repository; without it the gate says so and passes nothing. What it holds the run to:
//   - the game's OWN checksum of its data (W_CheckWADIntegrity), which covers the DOS handles of its files;
//   - four pictures, by hash, in goldens/rott.json. They were looked at when recorded, and are PRISM's own: they catch
//     a change, not an error that was there. The picture reference is the shipped ROTT.EXE, not done yet;
//   - controls: each thing this program needed from its compiler or its DOS, taken away, must be seen;
//   - the page's automatic PC speed (src/env/dos-display.js governor), on hosts of known speeds.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { buildTarget, loadTarget } from '../src/target.js';
import { governor, GOVERNOR } from '../src/env/dos-display.js';
import { writeIndexedPng } from './png.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const home = (p) => p.replace(/^~/, process.env.HOME ?? '');
const dataDir = home(arg('data', '~/games/rott'));
const GOLDEN = join(ROOT, 'goldens', 'rott.json');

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

function play(change = null, until = 44) {
  const target = structuredClone(loadTarget(join(ROOT, 'targets', 'rott.json')));
  change?.(target);
  const files = Object.fromEntries(readdirSync(dataDir).map((f) => [f, new Uint8Array(readFileSync(join(dataDir, f)))]));
  for (const [name, text] of Object.entries(target.files)) files[name] = new TextEncoder().encode(text);
  const { program: p } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files }, pcirq: { keys } } });
  const left = Object.entries(SHOTS), hashes = {}, sp = p.M.sp_;
  p.M.sp_ = (...a) => {
    sp(...a);
    const s = p.M.vclock.us / 1e6;
    while (left.length && s >= left[0][1]) {
      const [name] = left.shift(), f = p.M.ega.indexed();
      hashes[name] = f && createHash('sha256').update(f.pix).update(Uint8Array.from(f.palette.flat())).digest('hex').slice(0, 16);
      if (f && arg('dir') && !change) writeIndexedPng(join(home(arg('dir')), `rott-${name}.png`), { pixels: f.pix, width: f.width, height: f.height, palette: f.palette.flat() });
    }
    if (s > until) throw new Error('__done');
  };
  p.M.leashDeadline = performance.now() + 60000;
  let end;
  try { end = `exited ${p.run(['ROTT.EXE']).code}`; } catch (e) { end = e.message; }
  return { hashes, end, text: p.M.output(), refused: p.failures };
}

const run = play();
report(!run.refused.length, 'no function is refused', run.refused.map((f) => `${f.fn}: ${f.message}`).join(' '));
report(run.end === '__done', 'it runs from the DOS prompt into the first level', run.end);
report(/NUMLUMPS=2103/.test(run.text) && !/has been modified/.test(run.text), "its own checksum accepts the shareware data");
if (process.argv.includes('--write')) { writeFileSync(GOLDEN, `${JSON.stringify(run.hashes, null, 2)}\n`); console.log('recorded'); }
const golden = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {};
for (const name of Object.keys(SHOTS)) report(!!golden[name] && run.hashes[name] === golden[name], `picture: ${name}`, run.hashes[name]);

const red = (what, change, until, seen) => { const r = play(change, until); report(seen(r), `control: ${what}`, `${r.end.slice(0, 60)} ${Object.values(r.hashes).join(" ")}`); };
red('handles that are not DOS\'s are refused by the checksum', function handles(t) { t.env.stdio = { dosHandles: false }; }, 1, (r) => /has been modified/.test(r.text));
red('a signed plain char changes the menu', function char(t) { t.compile.signedChar = true; }, 22, (r) => r.hashes.title === golden.title && r.hashes.menu !== golden.menu);
red('a masked shift by -4 changes the level', function shift(t) { delete t.compile.negativeShift; }, 39, (r) => r.hashes.menu === golden.menu && r.hashes.level !== golden.level);

console.log(bad ? `\n${bad} WRONG` : '\nRise of the Triad starts, takes its menu and plays its first level.');
process.exit(bad ? 1 : 0);
