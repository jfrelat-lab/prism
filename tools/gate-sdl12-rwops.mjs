// gate-sdl12-rwops.mjs — SDL 1.2's SDL_RWops behaves on PRISM as SDL 1.2.15's own.
//
//   node tools/gate-sdl12-rwops.mjs
//
// tests/sdl/rwops.c prints every answer and error of the streams src/env/sdl12-rwops.js makes -- a file, a FILE, memory,
// read-only memory, the program's own functions -- and what SDL_LoadWAV_RW reads through one. The reference is the same
// program on the real SDL 1.2.15 in the oracle container. RED CONTROLS: the C with one rule changed.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { ENV } from '../src/env/registry.js';
import { up } from './oracle.mjs';
import { reference } from './ref-cache.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), SOURCE = join(ROOT, 'tests/sdl/rwops.c');
up();
const want = reference({ 'rwops.c': readFileSync(SOURCE) }, 'gcc -O1 -w -o rwops rwops.c -I/usr/include/SDL -lSDL && ./rwops').stdout.split('\n');
function prism() {
  const { program } = buildTarget({ name: 'rwops', dir: 'tests/sdl', units: { list: ['rwops.c'] }, env: ['stdio', 'sdl12'], compile: { memory: 16 } }, { root: ROOT, envExtra: { stdio: { files: {} } } });
  return program.run(['rwops']).stdout.split('\n');
}
let bad = 0;
const report = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
const off = (got) => want.map((l, i) => [i, l, got[i]]).filter(([, a, b]) => a !== b);
const got = prism(), d = off(got);
report(want.length > 80 && !d.length && got.length === want.length, `${want.length} lines, SDL 1.2.15's`);
for (const [i, a, b] of d.slice(0, 8)) console.log(`       line ${i + 1}\n         prism: ${b}\n         real : ${a}`);
const real = ENV.sdl12.vars;
for (const [what, from, to] of [
  ['a seek before a block refused, not brought back', 'to = rw->hidden.mem.base;', 'return -1;'],
  ['a read of memory cut to whole items', 'if (bytes > left) bytes = left;', 'if (bytes > left) bytes = left / size * size;'],
  ['a file not said to be missing', `SDL_SetError("Couldn't open %s", file);`, ''],
  ['big-endian items not swapped', 'return SDL_SwapBE##bits(v);', 'return v;'],
]) {
  if (real.split(from).length !== 2) { report(false, `control: ${what}: could not be placed`); continue; }
  ENV.sdl12.vars = real.replace(from, () => to);
  let n; try { n = off(prism()).length; } catch { n = -1; } finally { ENV.sdl12.vars = real; }
  report(n > 0, `control: ${what}: ${n} lines differ`);
}
console.log(bad ? `\n${bad} WRONG` : '\nSDL 1.2\'s streams answer on PRISM as in SDL 1.2.15.');
process.exit(bad ? 1 : 0);
