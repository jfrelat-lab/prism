// gate-sdl12-alphablit.mjs — SDL_BlitSurface with per-surface and per-pixel alpha against SDL 1.2.15's own.
//
//   node tools/gate-sdl12-alphablit.mjs
//
// src/env/sdl12.js blendRows transcribes SDL 1.2.15's BlitNto1SurfaceAlpha and BlitNtoNSurfaceAlpha
// (and their ...Key forms): ALPHA_BLEND on unsigned ints, the 3-3-2 pack looked up in MapNto1's
// table. DOSBox's splash fades in through exactly that path, a 32-bit surface onto the 8-bit screen.
//
// ONE PROBE, TWO BUILDS. tests/sdl/alphablit.c blends a 32-bit source onto 8-bit (palette), 32-bit
// (other byte order, with and without an alpha channel) and 16-bit 565 surfaces at seven alphas, with
// and without a colour key, through clipped rectangles, and prints a hash of each result. The oracle
// links it with SDL 1.2.15 built by Makefile.minimal (dummy drivers) in the i386 container; PRISM
// runs it on the sdl12 environment; the outputs must be identical.
//
// It then blits sources WITH an alpha channel (ARGB, ABGR, RGBA, 4444) under SDL_SRCALPHA -- per-pixel
// alpha, SDL_CalculateAlphaBlit's five C blitters -- and without it (the copies that carry the alpha);
// and prints what SDL_CreateRGBSurface and SDL_ConvertSurface leave in a surface: flags, alpha, key, clip, pixels.
//
// RED CONTROLS, each a mutated sdl12.js loaded through a resolve hook in a child process: ALPHA_BLEND
// without its +255, the palette match taking the LAST nearest colour, the colour key ignored, per-pixel
// alpha ignored, the destination alpha overwritten, 565's opaque special case lost, alpha not copied; and
// for surfaces, the flag, the key, the alpha and SDL_GetRGB's widening. A mutant must run to its end to count.
import { existsSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile, spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SELF = fileURLToPath(import.meta.url);

// The child: the probe on PRISM's sdl12 environment, its output on stdout.
if (process.argv[2] === '--child') {
  const { buildTarget } = await import('../src/target.js');
  const { virtualClock } = await import('../src/env/clock.js');
  const target = { name: 'alphablit', dir: 'tests/sdl', units: { list: ['alphablit.c'] }, env: ['stdio', 'sdl12'], compile: { memory: 16 } };
  const { program } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files: {} }, sdl12: { clock: virtualClock() } } });
  if (program.failures?.length) { console.log(JSON.stringify(program.failures)); process.exit(1); }
  process.stdout.write(program.run(['alphablit']).stdout);
  process.exit(0);
}

const { up, sh, SCRATCH } = await import('./oracle.mjs');
const { skip } = await import('./gate-skip.mjs');
const SDL = join(SCRATCH, 'sdl12src/SDL-1.2.15');
if (!existsSync(join(SDL, 'Makefile.minimal'))) skip(`no SDL 1.2.15 source at ${SDL}`, 'node tools/gate-sdl12-audiocvt.mjs fetches it');

// --- the reference: SDL 1.2.15 with dummy drivers, built once, and the probe linked against it.
up();
mkdirSync(join(SCRATCH, 'alphablit'), { recursive: true });
copyFileSync(join(ROOT, 'tests', 'sdl', 'alphablit.c'), join(SCRATCH, 'alphablit', 'alphablit.c'));
const lib = sh('cd /work/sdl12src/SDL-1.2.15 && (test -f libSDL.a || make -f Makefile.minimal -j4 >/tmp/sdlmake.log 2>&1 || tail -5 /tmp/sdlmake.log)', { timeout: 900000 });
const real = sh('cd /work/alphablit && gcc -O0 -I/work/sdl12src/SDL-1.2.15/include alphablit.c /work/sdl12src/SDL-1.2.15/libSDL.a -lpthread -lm -o alphablit 2>&1 && ./alphablit');
if (real.code !== 0) skip(`the oracle could not build the probe on SDL 1.2.15: ${(lib.stdout + real.stdout).split('\n').filter(Boolean).slice(-1)[0]}`);
const want = real.stdout.trim().split('\n');

const prism = (hook = null) => {
  const r = spawnSync(process.execPath, [...(hook ? ['--import', pathToFileURL(hook).href] : []), SELF, '--child'], { encoding: 'utf8', maxBuffer: 1 << 24 });
  return (r.stdout || r.stderr || '').trim().split('\n');
};
const differ = (got) => want.reduce((n, line, i) => n + (line !== got[i] ? 1 : 0), 0) + Math.max(0, got.length - want.length);

let bad = 0;
const got = prism();
const n = differ(got);
let shown = 0;
for (let i = 0; i < want.length && shown < 6; i++) if (want[i] !== got[i]) { shown++; console.log(`  real  ${want[i]}\n  PRISM ${got[i]}`); }
console.log(`${n ? 'FAIL' : 'ok  '} ${want.length} lines against SDL 1.2.15's SDL_blit_A.c${n ? `: ${n} differ` : ''}`);
if (n) bad++;

// --- the controls.
const SDL12 = join(ROOT, 'src', 'env', 'sdl12.js');
const MUTATIONS = {
  'one layout: a +255 it does not have': ['(Math.imul((p & 0xff00ff) - rb, A) >>> 8)', '((Math.imul((p & 0xff00ff) - rb, A) + 255) >>> 8)'],
  'one layout: 128 taken as any other alpha': ['if (wide && A === 128)', 'if (wide && A === 129)'],
  'one layout: 565 blended on eight bits of alpha': ['Math.imul(p - q, A5) >>> 5', 'Math.imul(p - q, A) >>> 8'],
  'one layout: the average rounded up': ['(s[x] & d[x] & ~top & 0xffff)', '((s[x] | d[x]) & ~top & 0xffff)'],
  'one layout: taken with a colour key too': ['if (key < 0 && sameLayoutBlend', 'if (sameLayoutBlend'],
  'no +255 in ALPHA_BLEND': ['Math.imul((s - d) >>> 0, A) + 255)', 'Math.imul((s - d) >>> 0, A) + 0)'],
  'last nearest palette colour': ['if (dist < smallest) { best = k; if (dist === 0) break; smallest = dist; }', 'if (dist <= smallest) { best = k; smallest = dist; }'],
  'colour key ignored': ['if (key >= 0 && ((p & rgbMask) >>> 0) === key) continue;', ''],
  'per-pixel alpha ignored (copied)': ['if (perPixel) { pixelAlphaRows(S, D, sx, sy, dx, dy, w, h); return 0; }', ''],
  'SDL_SRCALPHA not set at creation': ['if (depth !== 8 && masks && masks[3]) G.set32(s + S_FLAGS, SDL_SRCALPHA);', ''],
  'colour key kept by a conversion to alpha': ['((flags & SDL_SRCCOLORKEY) !== 0 || !masks[3])', 'true'],
  'per-surface alpha not carried by a conversion': ['api.SDL_SetAlpha(out, SDL_SRCALPHA, masks[3] ? 0 : wasAlpha);', ''],
  'SDL_GetRGB widening without the repeated bits': ['(v << loss) + (v >>> (8 - 2 * loss))', '(v << loss)'],
  'destination alpha overwritten in BlitRGBtoRGBPixelAlpha': ['putPixel(dst, at, 4, (rb | g | (d & 0xff000000)) >>> 0);', 'putPixel(dst, at, 4, (rb | g | 0xff000000) >>> 0);'],
  'SDL_MapRGBA in one fixed layout': ['mapColour(fmt, r & 0xff, g & 0xff, b & 0xff, a & 0xff),', '((r & 0xff) | ((g & 0xff) << 8) | ((b & 0xff) << 16) | ((a & 0xff) << 24)) >>> 0,'],
  'SDL_MapRGB in the display palette': ['return mapToPalette(r, g, b, formatAt(fmt).colors);', 'return mapToPalette(r, g, b);'],
  'the display\'s masks for a surface asked for with none': ['const m = standard ? standardMasks(depth) : masks ?? DEFAULT_MASKS[depth]', 'const m = !standard && masks ? masks : DEFAULT_MASKS[depth]'],
  'SDL_MapRGBA alpha not masked': ['(put(a, 3) & G.get32(fmt + F_RMASK + 12))', 'put(a, 3)'],
  '565 opaque pixels blended': ['if (alpha === 31) {', 'if (alpha === 32) {'],
  "the display's alpha channel in SDL_DisplayFormat": ['formatLike(G.get8(at + F_BITS), [...masks, 0])', 'formatLike(G.get8(at + F_BITS), [...masks, G.get32(at + F_RMASK + 12)])'],
  'an event type\'s state not kept': ['k.wanted = to === 1 ? k.wanted | bits : k.wanted & ~bits;', ''],
  'a clip rectangle not cut to the surface': ['Math.max(Math.min(x + rw, w) - x0, 0)', 'rw'],
  'alpha not copied between alpha formats': ['const copyAlpha = !same && !to332 && S.masks[3] && D.masks[3];', 'const copyAlpha = false;'],
};
const src = readFileSync(SDL12, 'utf8');
// Each mutant has files of its own, so several run at once; the lines are printed in the table's order.
const files = [];
const control = async ([name, [from, to]], n) => {
  if (!src.includes(from)) return [false, `${name}: could not place the mutation (the source changed?)`];
  const mutant = join(ROOT, 'src', 'env', `.gate-alphablit-sdl12-${n}.js`);
  const hook = join(ROOT, 'src', `.gate-alphablit-hook-${n}.mjs`), loader = join(ROOT, 'src', `.gate-alphablit-loader-${n}.mjs`);
  files.push(mutant, hook, loader);
  writeFileSync(mutant, src.replace(from, to));
  writeFileSync(hook, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(loader).href)});\n`);
  writeFileSync(loader, [
    `const FROM = ${JSON.stringify(pathToFileURL(SDL12).href)}, TO = ${JSON.stringify(pathToFileURL(mutant).href)};`,
    'export async function resolve(spec, ctx, next) { const r = await next(spec, ctx); return r.url === FROM ? { ...r, url: TO } : r; }',
  ].join('\n'));
  const out = await new Promise((done) => execFile(process.execPath, ['--import', pathToFileURL(hook).href, SELF, '--child'], { encoding: 'utf8', maxBuffer: 1 << 24 },
    (_e, stdout, stderr) => done((stdout || stderr || '').trim().split('\n'))));
  // A mutant that stops before the end differs everywhere and shows nothing about the rule it breaks.
  const m = differ(out), ran = out.length === want.length;
  return [m > 0 && ran, `${name}: ${!ran ? `did not run to its end: ${out.find((l) => /Error/.test(l)) ?? out.at(-1)}` : m ? `${m} lines differ, and this gate sees it` : 'went UNNOTICED'}`];
};
try {
  const todo = Object.entries(MUTATIONS), said = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, availableParallelism()) }, async () => { while (next < todo.length) { const n = next++; said[n] = await control(todo[n], n); } }));
  for (const [ok, line] of said) { console.log(`${ok ? 'ok  ' : 'FAIL'} control ${line}`); if (!ok) bad++; }
} finally { for (const f of files) rmSync(f, { force: true }); }

console.log(bad ? `\n${bad} check(s) failed` : `\nblits, creations and conversions match SDL 1.2.15 on all ${want.length}; ${Object.keys(MUTATIONS).length} controls red`);
process.exit(bad ? 1 : 0);
