// gate-sdl-pango.mjs — SDL_Pango 0.1.2's source over PRISM's Pango (src/env/pango.js): the layouts of Debian's Pango.
//
//   node --stack-size=7000 tools/gate-sdl-pango.mjs [--show]
//
// tests/sdl/pango.c is built twice over the same headers, src/env/pango.js's: by i386 gcc linked with Debian's
// libpangoft2 1.50 and libfontconfig, and by PRISM with its own Pango over FreeType 2.3.11. The DejaVu fonts are the
// container's. That the native build runs at all holds the structures those headers declare to the real library's.
//   1. The text is equal: each layout's size, line count and surface, over 11 fonts, 6 texts, widths and alignments.
//      The box of the ink may be a pixel wider or narrower: two versions of FreeType's automatic hinter.
//   2. The pixels are close: the two hinters again. The mean difference of a pixel that either side inks is bounded.
// RED CONTROLS: kerning lost; a line broken at the wrong space; the comparison given another font's pixels.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { ENV } from '../src/env/registry.js';
import { PANGO_HEADERS } from '../src/env/pango.js';
import { up, sh } from './oracle.mjs';
import { reference } from './ref-cache.mjs';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), CORPUS = join(ROOT, 'corpus');
const recipe = JSON.parse(readFileSync(join(ROOT, 'targets/perl-static/frozen-bubble.json'), 'utf8'));
const lib = (dir) => recipe.libraries.find((l) => l.dir.startsWith(dir)), PANGO = lib('SDL_Pango'), LIBS = [PANGO, lib('freetype'), lib('zlib')];
for (const l of LIBS) if (!existsSync(join(CORPUS, l.dir))) skip(`no corpus/${l.dir}`, 'targets/perl-static/frozen-bubble.json says where it is');
const HERE = 'targets/perl-static/sdl-pango', test = readFileSync(join(ROOT, 'tests/sdl/pango.c'));
up();

const font = (n) => Buffer.from(sh(`base64 -w0 /usr/share/fonts/truetype/dejavu/${n}.ttf`).stdout, 'base64');
const files = {};
for (const n of ['DejaVuSans', 'DejaVuSans-Bold', 'DejaVuSansMono', 'DejaVuSerif']) files[`/usr/share/fonts/truetype/dejavu/${n}.ttf`] = font(n);

const src = join(CORPUS, PANGO.dir);
const ref = reference({ 'pango.c': test, 'real/SDL_Pango.c': readFileSync(join(src, 'SDL_Pango.c')), 'real/SDL_Pango.h': readFileSync(join(src, 'SDL_Pango.h')),
  'over/SDL_Pango.h': readFileSync(join(ROOT, HERE, 'SDL_Pango.h')), 'over/additions.c': readFileSync(join(ROOT, HERE, 'additions.c')),
  'inc/pango/pango.h': PANGO_HEADERS['pango/pango.h'], 'inc/pango/pangoft2.h': PANGO_HEADERS['pango/pangoft2.h'] },
// each object holds the header's constants, as each of SDL-perl's shared objects does
`mkdir -p lib && for l in pango-1.0 pangoft2-1.0 fontconfig; do ln -sf $(ls /usr/lib/i386-linux-gnu/lib$l.so.? | head -1) lib/lib$l.so; done; `
  + `gcc -O1 -w -Wl,-z,muldefs -Iover -Ireal -Iinc -I/usr/include/freetype2 -I/usr/include/SDL -o t pango.c real/SDL_Pango.c over/additions.c -Llib -lpangoft2-1.0 -lpango-1.0 -lfontconfig -lgobject-2.0 -lglib-2.0 -lfreetype -lSDL && SDL_VIDEODRIVER=dummy ./t; echo "(exit $?)"`,
{ outputs: ['out.rgba'] });

function prism() {
  const unitDefines = {};
  for (const l of LIBS) for (const u of l.units) unitDefines[`${l.dir}/${u}`.toLowerCase()] = l.defines ?? {};
  const { program } = buildTarget({ name: 'sdl-pango', dir: 'corpus', units: { list: ['../tests/sdl/pango.c', ...LIBS.flatMap((l) => l.units.map((u) => `${l.dir}/${u}`))] },
    include: LIBS.flatMap((l) => l.include.map((i) => `${l.dir}/${i}`)), unitDefines, env: ['stdio', 'environ', 'sdl12', 'pango'], compile: { memory: 64 } },
  { root: ROOT, envExtra: { stdio: { files: { ...files } } } });
  const r = program.run(['pango']), at = program.M.files.find('out.rgba');
  return { text: `${r.stdout}${r.stderr ?? ''}(exit ${r.code})\n`, rgba: at === null ? new Uint8Array(0) : program.M.files.store.get(at).slice() };
}

let bad = 0;
const report = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
const BOX = / box (-?\d+) (-?\d+) (-?\d+) (-?\d+)$/;
/** Why two runs differ, or ''. */
function differs(got) {
  const a = ref.stdout.split('\n'), b = got.text.split('\n'), wrong = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const p = BOX.exec(a[i] ?? ''), q = BOX.exec(b[i] ?? '');
    if (a[i]?.replace(BOX, '') !== b[i]?.replace(BOX, '') || (p && [1, 2, 3, 4].some((k) => Math.abs(p[k] - q[k]) > 1))) wrong.push(`"${b[i]}", not "${a[i]}"`);
  }
  if (process.argv.includes('--show')) for (const w of wrong) console.log(`     ${w}`);
  if (wrong.length) return `${wrong.length} of ${a.length} lines: ${wrong[0]}`;
  const x = ref.files['out.rgba'], y = got.rgba;
  if (x.length !== y.length) return `${y.length} bytes, not ${x.length}`;
  let sum = 0, n = 0, same = 0;
  for (let i = 0; i < x.length; i += 4) if (x[i] || y[i]) { const d = Math.abs(x[i] - y[i]); sum += d; n++; if (!d) same++; }
  differs.said = `${n} inked pixels, ${(100 * same / n).toFixed(1)} % equal, ${(sum / n).toFixed(1)} of 255 apart on average`;
  return sum / n > 12 ? differs.said : '';
}
const got = prism(), why = differs(got);
report(!why && ref.stdout.includes('(exit 0)') && ref.stdout.split('\n').length > 150, why || `layouts equal; ${differs.said}`);

const control = (what, edit) => {
  const real = ENV.pango.vars, made = edit(real);
  if (made === real) { report(false, `control: ${what}: could not be placed`); return; }
  ENV.pango.vars = made;
  let r; try { r = differs(prism()); } catch (e) { r = e.message.split('\n')[0]; } finally { ENV.pango.vars = real; }
  report(!!r, `control: ${what}: ${r || 'NOT SEEN'}`);
};
if (!process.argv.includes('--show')) {
  control('kerning lost', (c) => c.replace('FT_HAS_KERNING(f->face)', '0'));
  control('a line broken one word early', (c) => c.replace(': g[j].width) > l->width && best', ': g[j].width) + 8192 > l->width && best'));
  const rgba = got.rgba.slice(); rgba.copyWithin(0, 40000);
  const r = differs({ ...got, rgba }); report(!!r, `control: other pixels: ${r || 'NOT SEEN'}`);
}
console.log(bad ? `\n${bad} WRONG` : '\nSDL_Pango lays text out on PRISM as over Debian\'s Pango.');
process.exit(bad ? 1 : 0);
