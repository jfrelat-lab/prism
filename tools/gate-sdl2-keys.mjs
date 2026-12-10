#!/usr/bin/env node
// gate-sdl2-keys -- every key name SDL 2 defines has the value the real SDL 2 gives it.
//
// The names are read from the real SDL_keycode.h and SDL_scancode.h in the oracle (SDL 2.26.5,
// Debian 12): each enumerator and #define of SDLK_*, SDL_SCANCODE_* and KMOD_*. One program prints
// them all; gcc builds it against the real headers and PRISM against src/env/headers-sdl2.js. A
// name PRISM lacks does not compile, and a wrong value prints differently. FreeCiv's SDL 2 client
// is where the gaps showed: `case SDLK_ASTERISK:` and KMOD_NUM.
//
// Control: one value moved by one, after the headers, must make the outputs differ.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { up, sh, SCRATCH } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
up();
const text = sh('cat /usr/include/SDL2/SDL_keycode.h /usr/include/SDL2/SDL_scancode.h').stdout;
// Only definitions: an enumerator at the start of a line, or a #define -- comments name keys too.
const names = [...new Set([...text.matchAll(/^\s*(?:#define\s+)?(SDLK_\w+|SDL_SCANCODE_\w+|KMOD_\w+)\b(?!\()/gm)].map((m) => m[1]))]
  .filter((n) => n !== 'SDLK_SCANCODE_MASK');

const program = (extra = '') => '#include <stdio.h>\n#include <SDL.h>\n' + extra + 'int main(void) {\n' +
  names.map((n) => `  printf("%s %ld\\n", "${n}", (long)(${n}));\n`).join('') + '  return 0;\n}\n';

const dir = join(SCRATCH, 'gate-sdl2-keys');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'keys.c'), program());
const built = sh('cd /work/gate-sdl2-keys && gcc -o keys keys.c -I/usr/include/SDL2 -lSDL2 2>&1 && ./keys');
if (built.code !== 0) { console.log(` BAD  the reference did not build:\n${built.stdout}${built.stderr}`); process.exit(1); }
const want = built.stdout;

function prism(source) {
  writeFileSync(join(dir, 'prism-keys.c'), source);
  const target = { name: 'sdl2-keys', dir: '.oracle/gate-sdl2-keys', units: { list: ['prism-keys.c'] }, env: ['stdio', 'sdl2'], compile: { memory: 16 } };
  try {
    const { program: p } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files: {} } } });
    return p.run(['keys']).stdout;
  } catch (e) { return `PRISM: ${e.message.split('\n')[0]}`; }
}

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(58)} ${detail}`); };
const lines = want.trim().split('\n');
report(lines.length > 400, 'the reference printed every name', `${lines.length} names`);
const got = prism(program());
const mine = got.trim().split('\n');
report(got === want, 'every name has the real SDL 2 value', `${lines.filter((l, i) => l === mine[i]).length} of ${lines.length}`);
if (got !== want) {
  let shown = 0;
  for (let i = 0; i < Math.max(lines.length, mine.length) && shown < 8; i++) {
    if (lines[i] !== mine[i]) { console.log(`       prism: ${mine[i]}\n       real : ${lines[i]}`); shown++; }
  }
}
const moved = prism(program('#undef SDLK_ASTERISK\n#define SDLK_ASTERISK 43\n'));
report(moved !== want && !moved.startsWith('PRISM:'), 'control: SDLK_ASTERISK moved by one', `${moved.trim().split('\n').filter((l, i) => l !== lines[i]).length} line(s) differ`);

if (bad) { console.log(`\n${bad} check(s) failed.`); process.exit(1); }
console.log(`\nSDL 2's ${lines.length} key names are the real SDL 2's.`);
