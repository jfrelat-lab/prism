// gate-sdl-ogg.mjs — SDL_mixer 1.2.12 itself, with libvorbis, compiled by PRISM over its SDL 1.2: what comes out.
//
//   node --stack-size=7000 tools/gate-sdl-ogg.mjs
//
// Frozen Bubble's sounds are all Ogg Vorbis, and SDL-perl binds the whole of SDL_mixer, so its target links the
// library's own source (targets/perl-static/frozen-bubble.json, whose lists this reads) instead of src/env/sdlmixer.js.
//   1. tests/sdl/mixer.c, gate-sdl-mixer's program: the stream of Debian's SDL_mixer to the byte, on three devices.
//   2. tests/sdl/ogg.c, on two of the game's files: an effect; music faded in, paused, faded out, from a stream, from 20 s.
//      The reference is the same sources built by i386 gcc with SSE arithmetic, over Debian's SDL. The text is equal;
//      a sample may be 1 off (97 of 701251 are; the libraries' sines and cosines differ in their last bits).
// RED CONTROLS: libvorbis left out of SDL_mixer; a stream's seek from the end lost; the comparison given one sample 2 off.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { ENV } from '../src/env/registry.js';
import { virtualClock } from '../src/env/clock.js';
import { up } from './oracle.mjs';
import { reference, filesOf } from './ref-cache.mjs';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), CORPUS = join(ROOT, 'corpus');
const recipe = JSON.parse(readFileSync(join(ROOT, 'targets/perl-static/frozen-bubble.json'), 'utf8')), LIBS = recipe.libraries.filter((l) => /^(SDL_mixer|libvorbis|libogg)-/.test(l.dir));
const SND = join(CORPUS, 'frozen-bubble-2.212/share/snd');
for (const d of [SND, ...LIBS.map((l) => join(CORPUS, l.dir))]) if (!existsSync(d)) skip(`no ${d.slice(ROOT.length + 1)}`, 'targets/perl-static/frozen-bubble.json says where it is');
const read = (f) => readFileSync(join(ROOT, 'tests/sdl', f)), ogg = (n) => readFileSync(join(SND, `${n}.ogg`));

function prism(unit, args, files = {}, drop = null) {
  const unitDefines = {};
  for (const l of LIBS) for (const u of l.units) unitDefines[`${l.dir}/${u}`.toLowerCase()] = Object.fromEntries(Object.entries(l.defines ?? {}).filter(([k]) => k !== drop));
  const { program } = buildTarget({ name: 'sdl-ogg', dir: 'corpus', units: { list: [`../tests/sdl/${unit}`, ...LIBS.flatMap((l) => l.units.map((u) => `${l.dir}/${u}`))] },
    include: LIBS.flatMap((l) => l.include.map((i) => `${l.dir}/${i}`)), unitDefines, env: ['stdio', 'sdl12'], compile: { memory: 64 } },
  { root: ROOT, envExtra: { stdio: { files }, sdl12: { clock: virtualClock() } } });
  const r = program.run(args), at = program.M.files.find('out.pcm');
  return { text: `${r.stdout}(exit ${r.code})\n`, pcm: at === null ? new Uint8Array(0) : program.M.files.store.get(at).slice() };
}
let bad = 0;
const report = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
up();

for (const d of ['22050 16 2', '11025 8 1', '44100 16 1']) {
  const want = reference({ 'mixer.c': read('mixer.c') }, `gcc -O1 -o mixer mixer.c -I/usr/include/SDL -lSDL_mixer -lSDL && SDL_AUDIODRIVER=dummy ./mixer ${d}; echo "(exit $?)"`).stdout;
  const got = prism('mixer.c', ['mixer', ...d.split(' ')]).text;
  report(got === want && want.includes('(exit 0)'), `sound effects on ${d}: Debian's stream, to the byte`);
}

const tree = {};
for (const l of LIBS) for (const [name, b] of Object.entries(filesOf(join(CORPUS, l.dir), `${l.dir}/`))) if (/\.[ch]$/.test(name)) tree[name] = b;
Object.assign(tree, filesOf(join(CORPUS, 'libogg-1.3.2-generated'), 'libogg-1.3.2-generated/'));
const defs = Object.entries(LIBS[0].defines).map(([k, v]) => `-D${k}=${v}`).join(' ');
const ref = reference({ ...tree, 'ogg.c': read('ogg.c'), 'e.ogg': ogg('applause'), 'm.ogg': ogg('introzik') },
  `gcc -O1 -msse2 -mfpmath=sse -ffp-contract=off -w ${defs} -o ogg ogg.c ${LIBS.flatMap((l) => l.units.map((u) => `${l.dir}/${u}`)).join(' ')} `
  + `${LIBS.flatMap((l) => l.include.map((i) => `-I${l.dir}/${i}`)).join(' ')} -I/usr/include/SDL -lSDL -lm && SDL_AUDIODRIVER=dummy ./ogg e.ogg m.ogg out.pcm; echo "(exit $?)"`, { outputs: ['out.pcm'] });
const samples = (b) => new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.byteLength & ~1)));
const want = samples(ref.files['out.pcm']);
/** Why the two differ, or '' : the text, the length, a sample more than 1 off, or more than 1 in 1000 off at all. */
function differs(got) {
  if (got.text !== ref.stdout) { const a = ref.stdout.split('\n'), b = got.text.split('\n'), i = a.findIndex((l, k) => l !== b[k]); return `line ${i + 1}: "${b[i]}", not "${a[i]}"`; }
  const g = samples(got.pcm);
  if (g.length !== want.length) return `${g.length} samples, not ${want.length}`;
  let off = 0, max = 0;
  for (let i = 0; i < g.length; i++) { const d = Math.abs(g[i] - want[i]); if (d) { off++; max = Math.max(max, d); } }
  differs.said = `${off} of ${g.length} samples are off, by ${max} at most`;
  return max > 1 || off * 1000 > g.length ? differs.said : '';
}
const loud = want.reduce((m, v) => Math.max(m, Math.abs(v)), 0), files = () => ({ 'e.ogg': ogg('applause'), 'm.ogg': ogg('introzik') }), ARGS = ['ogg', 'e.ogg', 'm.ogg', 'out.pcm'];
const got = prism('ogg.c', ARGS, files()), why = differs(got);
report(!why && want.length > 500000 && loud > 10000, `Ogg Vorbis: ${why || differs.said}`);

const control = (what, f) => { let r; try { r = differs(f()); } catch (e) { r = e.message.split('\n')[0]; } report(!!r, `control: ${what}: ${r || 'NOT SEEN'}`); };
control('SDL_mixer built without Ogg', () => prism('ogg.c', ARGS, files(), 'OGG_MUSIC'));
const real = ENV.sdl12.vars, END = 'if (fseek(rw->hidden.stdio.fp, offset, whence) == 0)';
if (real.split(END).length !== 2) report(false, 'control: the seek could not be placed');
else control('a file\'s seek from its end lost', () => { ENV.sdl12.vars = real.replace(END, () => END.replace('whence)', 'whence == RW_SEEK_END ? RW_SEEK_CUR : whence)')); try { return prism('ogg.c', ARGS, files()); } finally { ENV.sdl12.vars = real; } });
control('one sample 2 off', () => { const pcm = got.pcm.slice(); new DataView(pcm.buffer).setInt16(200000, want[100000] + 2, true); return { ...got, pcm }; });
console.log(bad ? `\n${bad} WRONG` : '\nSDL_mixer\'s own source sounds on PRISM as built by gcc.');
process.exit(bad ? 1 : 0);
