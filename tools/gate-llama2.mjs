// gate-llama2.mjs — llama2.c (corpus/llama2.c, unmodified) tells on PRISM the story i386 gcc's build tells.
//
// The model is stories260K (1 MB), at temperature 0: each token is the likeliest, so one wrong digit in
// some thousand multiplications per token shows as another story sooner or later, and the same text for
// TOKENS tokens is the claim. The model reaches the program through a private file mapping (stdio.js),
// which the controls spoil.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTarget, buildTarget } from '../src/target.js';
import { reference } from './ref-cache.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), MODELS = join(ROOT, 'corpus/tinyllamas'), TOKENS = '200';
const target = loadTarget(join(ROOT, 'targets/llama2.json'));
if (!existsSync(join(MODELS, 'stories260K.bin')) || !existsSync(join(ROOT, 'corpus/llama2.c/run.c'))) { console.error('no llama2.c or no model: see targets/llama2.json\'s fetch'); process.exit(77); }
const files = { 'm.bin': readFileSync(join(MODELS, 'stories260K.bin')), 't.bin': readFileSync(join(MODELS, 'tok512.bin')) };
const args = ['m.bin', '-z', 't.bin', '-t', '0', '-n', TOKENS];
const gcc = String(reference({ ...files, 'run.c': readFileSync(join(ROOT, 'corpus/llama2.c/run.c')) }, `gcc -O2 -msse2 -mfpmath=sse -w -o run run.c -lm && ./run ${args.join(' ')} 2>/dev/null`).stdout);

function prism(change = () => {}) {
  const { program } = buildTarget(target, { root: ROOT });
  for (const [f, b] of Object.entries(files)) program.M.files.store.set(f, new Uint8Array(b));
  change(program.M);
  const { code, stdout } = program.run(['run', ...args]);
  return { code, text: String(stdout).replace(/achieved tok\/s: .*\n/, '') };       // that line is stderr's
}
let bad = 0;
const check = (name, ok, detail) => { console.log(`${ok ? '  ok ' : ' FAIL'}  ${name}: ${detail}`); if (!ok) bad++; };
const same = (a) => { let i = 0; while (i < gcc.length && a[i] === gcc[i]) i++; return i; };
const p = prism();
check('the story is gcc\'s', p.code === 0 && p.text === gcc && gcc.length > 300, `${same(p.text)} of ${gcc.length} characters, exit ${p.code}`);
const spoil = (f) => (M) => { const { mmap } = M.rt; M.rt.mmap = (...a) => { const at = mmap(...a); if (at !== -1) f(M, at, a[1]); return at; }; };
for (const [name, f] of [['a mapping a float late', (M, at, n) => M.u8.copyWithin(at + 28, at + 32, at + n)], ['a mapping whose end is not the file\'s', (M, at, n) => M.u8.fill(0, at + (n >> 1), at + n)]]) {
  let text;
  try { ({ text } = prism(spoil(f))); } catch (e) { text = String(e.message); }
  check(`control: ${name}`, text !== gcc, `${same(text)} characters are gcc's`);
}
process.exit(bad ? 1 : 0);
