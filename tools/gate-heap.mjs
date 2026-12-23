// gate-heap.mjs [--bless] — malloc, free and realloc answer the addresses they always answered.
//
// A program that reads a freed block, or past a block's end, sees whatever its neighbour is: old programs
// do, and pixel gates depend on it. So the addresses are part of the behaviour, and a faster allocator must
// give the same ones. goldens/heap.json holds a hash of 60,000 random calls per case, made by the allocator
// of 6594302, before its pools of small sizes moved to an array; the heap is often full, so that splitting
// and joining freed blocks runs too, in the i386 layout and in a 16-bit one, which gives its top back.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { compileProgram } from '../src/compile.js';

const GOLDEN = join(dirname(dirname(fileURLToPath(import.meta.url))), 'goldens/heap.json');
function answers(options, seed, wrap = (rt) => rt) {
  const { M } = compileProgram([{ file: '/x.c', source: 'int main(void){return 0;}' }], options);
  if ((options.model === 'dos16l') !== (M.mod.layout?.heapMargin !== undefined)) throw new Error('not the layout asked for');
  const rt = wrap(M.rt), live = [], hash = createHash('md5');
  let s = seed, refused = 0;
  const rnd = (n) => { s = Math.imul(s, 1103515245) + 12345 | 0; return (s >>> 8) % n; };
  const drop = () => rt.free(live.splice(rnd(live.length), 1)[0]);
  for (let i = 0; i < 60000; i++) {
    const k = rnd(10), size = rnd(8) ? rnd(200) : rnd(9000);
    let said;
    try {
      if (k < 5 || !live.length) live.push(said = rt.malloc(size));
      else if (k < 9) drop();
      else { const j = rnd(live.length); said = live[j] = rt.realloc(live[j], size); }
    } catch (e) { said = e.message; refused++; for (let j = 0; j < 40 && live.length; j++) drop(); }
    hash.update(`${said} ${M.heapEnd}\n`);
  }
  return { hash: hash.digest('hex'), refused };
}
const cases = { i386: { memory: 3 << 20 }, dos16l: { model: 'dos16l' } }, seeds = [1, 7, 42], got = {};
for (const [name, options] of Object.entries(cases)) for (const seed of seeds) got[`${name} ${seed}`] = answers(options, seed);
if (process.argv.includes('--bless')) writeFileSync(GOLDEN, `${JSON.stringify(got, null, 1)}\n`);
const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
let bad = 0;
const check = (ok, what) => { console.log(`${ok ? '  ok ' : ' FAIL'}  ${what}`); if (!ok) bad++; };
for (const [name, g] of Object.entries(golden)) check(got[name].hash === g.hash && g.refused > 50, `${name}: the same addresses, ${got[name].refused} refusals`);
// the control: two blocks of a size, freed, come back in the order they were freed instead of the last first
const swapped = (rt) => { let held = 0; return { ...rt, malloc: rt.malloc, realloc: rt.realloc, free: (p) => { if (held) { rt.free(p); rt.free(held); held = 0; } else held = p; } }; };
check(answers(cases.i386, 1, swapped).hash !== golden['i386 1'].hash, 'control: blocks freed in another order answer other addresses');
process.exit(bad ? 1 : 0);
