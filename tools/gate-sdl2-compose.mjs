// gate-sdl2-compose.mjs — a frame composed with PRISM's SDL 2 renderer is, pixel for pixel, the real SDL 2's.
//
// tests/sdl2/compose.c fills rectangles in every blend mode, copies parts of a texture with and without colour and
// alpha modulation, scales copies inside the frame and past its edge, copies a texture without alpha, and reads the
// frame back after each scene. It runs against the real SDL 2 in the oracle container (SDL_VIDEODRIVER=dummy: the
// software renderer on an XRGB8888 window surface) and through PRISM (src/env/sdl2-render.js), and every line --
// every pixel -- must be the same. Brogue CE composes its whole screen this way: a tile atlas, filled backgrounds,
// glyphs tinted by colour modulation.
//
// Controls, each a path of SDL's that a plausible renderer gets wrong: a plain blended copy through the generated
// blitter (SDL picks BlitRGBtoRGBPixelAlphaMMX, `>> 8`), a source without alpha at the texture's alpha likewise
// (BlitRGBtoRGBSurfaceAlphaMMX), a blended fill whose colour is not premultiplied, scaling that
// steps from the pixel's edge instead of half a step in, a copy past the frame's edge scaled without SDL's
// intermediate surface, alpha modulation ignored, and a clear asked for before the first fill forgotten.
//
//   node tools/gate-sdl2-compose.mjs
import { mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildTarget } from '../src/target.js';
import { up, sh, SCRATCH } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ENV = join(ROOT, 'src', 'env', 'sdl2-render.js');
const TARGET = { name: 'sdl2-compose', dir: 'tests/sdl2', units: { list: ['compose.c'] }, env: ['stdio', 'sdl2'], compile: { memory: 16 } };

up();
mkdirSync(join(SCRATCH, 'sdl2compose'), { recursive: true });
copyFileSync(join(ROOT, 'tests', 'sdl2', 'compose.c'), join(SCRATCH, 'sdl2compose', 'compose.c'));
const built = sh('cd /work/sdl2compose && gcc -O1 -std=c99 -o compose compose.c -I/usr/include/SDL2 -lSDL2 2>&1');
if (built.code !== 0) { console.log(` BAD  the reference did not build:\n${built.stdout}${built.stderr}`); process.exit(1); }
const want = sh('cd /work/sdl2compose && SDL_VIDEODRIVER=dummy ./compose; echo "(exit $?)"').stdout;

function prism() {
  const { program } = buildTarget(TARGET, { root: ROOT, envExtra: { stdio: { files: {} } } });
  const r = program.run(['compose']);
  return `${r.stdout}(exit ${r.code})\n`;
}

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(62)} ${detail}`); };
const lines = want.split('\n');
const scenes = ['fills', 'copies', 'scaled', 'opaque', 'whole'];
report(scenes.every((s) => want.includes(`== ${s}\n`)) && want.includes('(exit 0)'), 'the reference drew every scene', `${lines.length} lines`);
let got;
try { got = prism(); } catch (e) { got = `PRISM: ${e.message.split('\n')[0]}`; }
const mine = got.split('\n');
/** Pixels that differ, of all pixels read back. */
const pixels = (a, b) => {
  let n = 0, differ = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = (a[i] ?? '').split(' '), y = (b[i] ?? '').split(' ');
    if ((a[i] ?? '').startsWith('==') || (b[i] ?? '').startsWith('==')) continue;
    for (let k = 0; k < Math.max(x.length, y.length); k++) { n++; if (x[k] !== y[k]) differ++; }
  }
  return { n, differ };
};
const p = pixels(lines, mine);
report(got === want, 'every pixel is the real SDL 2\'s', `${p.n - p.differ} of ${p.n}`);
if (got !== want) {
  let scene = '';
  for (let i = 0, shown = 0; i < Math.max(lines.length, mine.length) && shown < 6; i++) {
    if (lines[i]?.startsWith('==')) scene = lines[i];
    if (lines[i] === mine[i]) continue;
    const x = (lines[i] ?? '').split(' '), y = (mine[i] ?? '').split(' '), k = x.findIndex((v, j) => v !== y[j]);
    console.log(`       ${scene} row ${i}: pixel ${k}: prism ${y[k]} real ${x[k]}`);
    shown++;
  }
}

// The controls edit the module's source, run it in a child process, and restore it.
const controls = [
  ['a plain blended copy through the generated blitter', '} else if (flags === C_BLEND && src.alpha && !scaling) {', '} else if (false) {'],
  ['a source without alpha blended through the generated blitter', '} else if (flags === (MOD_ALPHA | C_BLEND) && !src.alpha && src.frameOrder && !scaling) {', '} else if (false) {'],
  ['a blended fill not premultiplied', 'if (draw.blend === BLENDMODE.BLEND || draw.blend === BLENDMODE.ADD) { r = mul(r, a);', 'if (false) { r = mul(r, a);'],
  ['scaling stepping from the edge, not half a step in', 'pxx = incx >> 1', 'pxx = 0'],
  ['past the edge, scaled without the intermediate surface', 'if (d.x < 0 || d.y < 0 || d.x + d.w > f.w || d.y + d.h > f.h) { upperBlit(', 'if (false) { upperBlit('],
  ['alpha modulation ignored', 'if (flags & MOD_ALPHA) sa = d255(sa * ma);', ''],
  ['a clear before the first fill forgotten', 'if (cleared !== null) f.px.fill(cleared);', ''],
];
const original = readFileSync(ENV, 'utf8');
for (const [name, from, to] of controls) {
  if (!original.includes(from)) { report(false, `control: ${name}`, 'pattern not found'); continue; }
  writeFileSync(ENV, original.replace(from, to));
  let out;
  try {
    const r = spawnSync(process.execPath,
      ['--input-type=module', '-e', `import { buildTarget } from ${JSON.stringify(join(ROOT, 'src', 'target.js'))};
const { program } = buildTarget(${JSON.stringify(TARGET)}, { root: ${JSON.stringify(ROOT)}, envExtra: { stdio: { files: {} } } });
const r = program.run(['compose']); process.stdout.write(r.stdout + '(exit ' + r.code + ')\\n');`], { encoding: 'utf8', maxBuffer: 1 << 26 });
    out = r.stdout || `threw: ${r.stderr.split('\n').find((l) => l.trim()) ?? ''}`;
  } finally { writeFileSync(ENV, original); }
  const q = pixels(lines, out.split('\n'));
  report(out !== want && !out.startsWith('threw'), `control: ${name}`, out.startsWith('threw') ? out.slice(0, 70) : `${q.differ} pixel(s) differ`);
}

if (bad) { console.log(`\n${bad} check(s) failed.`); process.exit(1); }
console.log('\nFills, tinted and blended copies and scaled copies land on the same pixels as SDL 2\'s software renderer.');
