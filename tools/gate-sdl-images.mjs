// gate-sdl-images.mjs — SDL_image 1.2.12, SDL_ttf 2.0.11 and SDL_gfx 2.0.26 themselves, compiled by PRISM: every pixel.
//
//   node --stack-size=7000 tools/gate-sdl-images.mjs
//
// Frozen Bubble's target links the libraries' own sources, with libpng, libjpeg, zlib and FreeType
// (targets/perl-static/frozen-bubble.json, whose lists this reads). tests/sdl/images.c loads some of the game's PNG and
// GIF files and one JPEG, renders text and draws with SDL_gfx. The reference is the same sources built by i386 gcc with
// SSE arithmetic over Debian's SDL: the text and every pixel are equal.
// RED CONTROLS: SDL_image without its GIF loader; a colour key lost; the comparison given one pixel changed.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { up, sh } from './oracle.mjs';
import { reference, filesOf } from './ref-cache.mjs';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), CORPUS = join(ROOT, 'corpus');
const recipe = JSON.parse(readFileSync(join(ROOT, 'targets/perl-static/frozen-bubble.json'), 'utf8'));
const LIBS = recipe.libraries.filter((l) => /^(SDL_image|SDL_ttf|SDL_gfx|libpng|jpeg|zlib|freetype)-/.test(l.dir)), GFX = join(CORPUS, 'frozen-bubble-2.212/share/gfx');
for (const d of [GFX, ...LIBS.map((l) => join(CORPUS, l.dir))]) if (!existsSync(d)) skip(`no ${d.slice(ROOT.length + 1)}`, 'targets/perl-static/frozen-bubble.json says where it is');
up();
const pictures = ['loading.png', 'menu/logo.png', 'balls/bubble-1.gif', 'balls/bubble-colourblind-3.gif', 'balls/bubble-2-mini.png', 'shoot/base.png'].filter((n) => existsSync(join(GFX, n))).map((n) => [n.replace('/', '-'), readFileSync(join(GFX, n))]);
const jpeg = join(CORPUS, 'jpeg-6b/testimg.jpg'), prog = join(CORPUS, 'jpeg-6b/testprog.jpg'), bmp = join(CORPUS, 'jpeg-6b/testimg.bmp');
for (const f of [jpeg, prog, bmp]) if (existsSync(f)) pictures.push([f.split('/').pop(), readFileSync(f)]);
const files = { ...Object.fromEntries(pictures), 'font.ttf': Buffer.from(sh('base64 -w0 /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf').stdout, 'base64') };
const args = ['images', 'font.ttf', ...pictures.map(([n]) => n)], test = readFileSync(join(ROOT, 'tests/sdl/images.c'));

const dirs = [...new Set(LIBS.flatMap((l) => [l.dir, ...l.include.filter((i) => i.startsWith('../')).map((i) => i.slice(3).split('/')[0])]))], tree = {};
for (const d of dirs) for (const [name, b] of Object.entries(filesOf(join(CORPUS, d), `${d}/`))) if (/\.[ch]$/.test(name)) tree[name] = b;
const flags = (l) => Object.entries(l.defines ?? {}).map(([k, v]) => (v === null ? `-U${k}` : `'-D${k}=${v}'`)).join(' ');
const inc = LIBS.flatMap((l) => l.include.map((i) => `-I${l.dir}/${i}`)).join(' ');
const ref = reference({ ...tree, ...files, 'images.c': test },
  `${LIBS.map((l, i) => `mkdir -p o${i} && (for f in ${l.units.join(' ')}; do echo $f; done | xargs -P 8 -IUNIT sh -c 'gcc -c -O1 -msse2 -mfpmath=sse -ffp-contract=off -w "$@" ${l.dir}/UNIT -o o${i}/$(echo UNIT | tr / _).o' sh ${flags(l)} ${inc} -I/usr/include/SDL)`).join(' && ')} && `
  + `gcc -O1 -w ${inc} -I/usr/include/SDL -o images images.c o*/*.o -lSDL -lm && SDL_VIDEODRIVER=dummy ./${args.join(' ')}; echo "(exit $?)"; [ -f out.bin ]`, { outputs: ['out.bin'] });

function prism(drop = null) {
  const unitDefines = {};
  for (const l of LIBS) for (const u of l.units) unitDefines[`${l.dir}/${u}`.toLowerCase()] = Object.fromEntries(Object.entries(l.defines ?? {}).filter(([k]) => k !== drop));
  const { program } = buildTarget({ name: 'sdl-images', dir: 'corpus', units: { list: ['../tests/sdl/images.c', ...LIBS.flatMap((l) => l.units.map((u) => `${l.dir}/${u}`))] },
    include: LIBS.flatMap((l) => l.include.map((i) => `${l.dir}/${i}`)), unitDefines, env: ['stdio', 'environ', 'sdl12'], compile: { memory: 64 } }, { root: ROOT, envExtra: { stdio: { files: { ...files } } } });
  return program;
}
const run = (program) => { const r = program.run(args), at = program.M.files.find('out.bin'); return { text: `${r.stdout}${r.stderr ?? ''}(exit ${r.code})\n`, bytes: at === null ? new Uint8Array(0) : program.M.files.store.get(at).slice() }; };
let bad = 0;
const report = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
function differs(got) {
  const a = ref.stdout.split('\n'), b = got.text.split('\n'), i = a.findIndex((l, k) => l !== b[k]);
  if (i >= 0) return `line ${i + 1}: "${b[i]}", not "${a[i]}"`;
  const x = ref.files['out.bin'];
  if (x.length !== got.bytes.length) return `${got.bytes.length} bytes, not ${x.length}`;
  let n = 0, first = -1, max = 0;
  for (let k = 0; k < x.length; k++) if (x[k] !== got.bytes[k]) { if (first < 0) first = k; n++; max = Math.max(max, Math.abs(x[k] - got.bytes[k])); }
  return n ? `${n} of ${x.length} bytes differ, by ${max} at most, the first at ${first}` : '';
}
const got = run(prism()), why = differs(got);
report(!why && ref.stdout.includes('done\n(exit 0)') && pictures.length >= 6, why || `${pictures.length} pictures, text and shapes: ${ref.files['out.bin'].length} bytes of pixels, all equal`);
if (process.argv.includes('--show')) console.log(ref.stdout);
const control = (what, f) => { let r; try { r = differs(f()); } catch (e) { r = e.message.split('\n')[0]; } report(!!r, `control: ${what}: ${r || 'NOT SEEN'}`); };
control('SDL_image built without GIF', () => run(prism('LOAD_GIF')));
control('a colour key lost', () => { const p = prism(), real = p.M.rt.SDL_SetColorKey; p.M.rt.SDL_SetColorKey = (s, flag, key) => real(s, 0, key); return run(p); });
control('one pixel changed', () => { const bytes = got.bytes.slice(); bytes[1000] ^= 1; return { ...got, bytes }; });
console.log(bad ? `\n${bad} WRONG` : '\nSDL_image, SDL_ttf and SDL_gfx draw on PRISM what they draw built by gcc.');
process.exit(bad ? 1 : 0);
