#!/usr/bin/env node
// gate-sdl2-filter -- SDL 2's event filter, SDL_GetRGBA, cursors and display modes, as the real SDL 2.
//
// tests/sdl2/filter.c runs under the real SDL 2.26.5 in the oracle (SDL_VIDEODRIVER=dummy) and
// under PRISM's src/env/sdl2.js. It sets a filter on a queue that already holds events, pushes
// through it, polls, and counts what the filter was shown; then widens every 5- and 6-bit channel
// value through SDL_GetRGBA and asks for the display's modes. FreeCiv's SDL 2 client is the reason.
//
// Controls, each a behaviour a plausible reading gets wrong: a filter that leaves the queue alone,
// polls with no sentinel, a channel widened by repeating its top bits.

import { mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { SDL2_RULES } from '../src/env/sdl2.js';
import { SURFACE_RULES } from '../src/env/sdl2-surface.js';
import { up, sh, SCRATCH } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

up();
mkdirSync(join(SCRATCH, 'sdl2filter'), { recursive: true });
copyFileSync(join(ROOT, 'tests', 'sdl2', 'filter.c'), join(SCRATCH, 'sdl2filter', 'filter.c'));
const built = sh('cd /work/sdl2filter && gcc -O1 -o filter filter.c -I/usr/include/SDL2 -lSDL2 2>&1');
if (built.code !== 0) { console.log(` BAD  the reference did not build:\n${built.stdout}${built.stderr}`); process.exit(1); }
const want = sh('cd /work/sdl2filter && SDL_VIDEODRIVER=dummy ./filter; echo "(exit $?)"').stdout;

function prism() {
  const target = { name: 'sdl2-filter', dir: 'tests/sdl2', units: { list: ['filter.c'] }, env: ['stdio', 'sdl2'], compile: { memory: 16 } };
  const { program } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files: {} } } });
  const r = program.run(['filter']);
  return `${r.stdout}(exit ${r.code})\n`;
}

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(62)} ${detail}`); };
const lines = want.split('\n');
report(lines.length > 25 && want.includes('(exit 0)') && want.includes('0x7f00'), 'the reference ran, and its filter saw a poll sentinel', `${lines.length} lines`);
let got;
try { got = prism(); } catch (e) { got = `PRISM: ${e.message.split('\n')[0]}`; }
const mine = got.split('\n');
report(got === want, 'every line is what the real SDL 2 prints', `${lines.filter((l, i) => l === mine[i]).length} of ${lines.length} lines`);
if (got !== want) {
  let shown = 0;
  for (let i = 0; i < Math.max(lines.length, mine.length) && shown < 6; i++) {
    if (lines[i] !== mine[i]) { console.log(`       line ${i + 1}\n         prism: ${JSON.stringify(mine[i])}\n         real : ${JSON.stringify(lines[i])}`); shown++; }
  }
}

const swap = (object, key, value) => { const was = object[key]; object[key] = value; return () => { object[key] = was; }; };
const controls = [
  ['a new filter that leaves the queue as it was', () => swap(SDL2_RULES, 'flushOnSetFilter', false)],
  ['polls without SDL 2.24\'s sentinel', () => swap(SDL2_RULES, 'pollSentinel', false)],
  ['a channel widened by repeating its top bits', () => swap(SURFACE_RULES, 'expand', (v, max) => { const n = Math.log2(max + 1); return ((v << (8 - n)) | (v >>> (2 * n - 8))) & 0xff; })],
];
for (const [name, apply] of controls) {
  const undo = apply();
  let out;
  try { out = prism(); } catch (e) { out = `threw: ${e.message.split('\n')[0]}`; } finally { undo(); }
  const differ = out.split('\n').filter((l, i) => l !== lines[i]).length;
  report(out !== want && !out.startsWith('threw'), `control: ${name}`, out.startsWith('threw') ? out.slice(0, 70) : `${differ} line(s) differ`);
}

if (bad) { console.log(`\n${bad} check(s) failed.`); process.exit(1); }
console.log('\nThe event filter, SDL_GetRGBA, cursors and display modes behave as SDL 2 does.');
