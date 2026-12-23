// gate-glx-windows.mjs — two top-level X windows, each with its own GLX context and framebuffer (P15:
// Blender's render window), against the real libX11 and Mesa's libGL on Xvfb.
//
//   node tools/gate-glx-windows.mjs
//
// tests/x11/glx2.c draws window A without swapping it, draws and swaps window B, then finishes A over
// what A's back buffer kept, reading each back before its swap; it prints each context's viewport and
// scissor box (GLX sets them to the drawable's size when a context is first made current, and a context
// keeps its own) and each picture's hash. PRISM's build (src/env/glx.js on gl.js's software rasteriser)
// must print the oracle's lines, and present each swap through onFrame/onSwap with the window it is of:
// B's 40x32 picture named B, A's 64x48 named A, equal to what the program read back.
// (frames 0 to 2 asked: the third is never swapped, so the run ends as the program does.)
// CONTROLS, red: every drawable bound as one framebuffer (gl.bindDrawable ignoring its window: A's half
// drawn before B is lost), and every glXCreateContext answering one context (B's first viewport is A's).
import { mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { up, sh, SCRATCH } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(58)} ${detail}`); };

up();
mkdirSync(join(SCRATCH, 'glx2'), { recursive: true });
copyFileSync(join(ROOT, 'tests', 'x11', 'glx2.c'), join(SCRATCH, 'glx2', 'glx2.c'));
const r = sh('cd /work/glx2 && gcc -O0 -o glx2 glx2.c -lX11 -lGL && '
  + '{ rm -f display; Xvfb -displayfd 3 -screen 0 320x240x24 -nolisten tcp >/dev/null 2>&1 3>display & x=$!; for i in 1 2 3 4 5 6 7 8 9 10; do [ -s display ] && break; sleep 1; done; DISPLAY=:$(cat display) LIBGL_ALWAYS_SOFTWARE=1 ./glx2; s=$?; kill $x; exit $s; }');
if (r.code !== 0) throw new Error(`reference: ${r.stderr || r.stdout}`);
const want = r.stdout.trim().split('\n');

const target = { name: 'glx2', dir: 'tests/x11', units: { list: ['glx2.c'] }, compile: { memory: 16, collect: true }, env: ['stdio', 'x11', 'gl', 'glx'] };
/** glx2.c on PRISM: its lines and the frames presented; `mutate(M)` breaks something first, for a control. */
const prism = (mutate = null) => {
  const frames = [];
  const { program } = buildTarget(target, { root: ROOT, envExtra: { x11: { windowManager: false }, glx: {
    frames: [0, 1, 2], onFrame: (n, rgba, w, h, win) => frames.push({ n, w, h, win, rgba }),
  } } });
  mutate?.(program.M);
  const out = program.run(['glx2']).stdout.trim().split('\n');
  return { out, frames };
};
const fnvRgb = ({ rgba, w, h }) => {
  // the program hashes GL's rows, bottom first; onFrame's are top first
  let x = 2166136261;
  for (let y = h - 1; y >= 0; y--) for (let i = 0; i < w; i++) for (let k = 0; k < 3; k++) x = Math.imul(x ^ rgba[4 * (y * w + i) + k], 16777619) >>> 0;
  return x.toString(16).padStart(8, '0');
};
const diff = (out) => want.flatMap((l, i) => (out[i] === l ? [] : [`line ${i + 1}: PRISM "${out[i]}", Mesa "${l}"`])).concat(out.length === want.length ? [] : [`${out.length} lines, Mesa ${want.length}`]);

const { out, frames } = prism();
const d = diff(out);
report(!d.length, 'two windows, two contexts: the lines Mesa prints on Xvfb', d.length ? `\n       ${d.join('\n       ')}` : `${out.length} lines`);
// The frames presented: B then A, each at its size, named by its window, the picture the program read back.
const ids = [...new Set(frames.map((f) => f.win))];
const named = frames.length === 2 && frames[0].w === 40 && frames[0].h === 32 && frames[1].w === 64 && frames[1].h === 48 && ids.length === 2 && ids.every(Boolean);
const same = frames.length === 2 && out.find((l) => l.startsWith('B1 40x32'))?.split(' ')[2] === fnvRgb(frames[0])
  && out.find((l) => l.startsWith('A2 64x48'))?.split(' ')[2] === fnvRgb(frames[1]);
report(named && same, 'each swap presented with its window, size and picture', frames.map((f) => `#${f.n} win ${f.win} ${f.w}x${f.h} ${fnvRgb(f)}`).join(', '));

const one = diff(prism((M) => { const bind = M.gl.bindDrawable; M.gl.bindDrawable = (_k, w, h) => bind(0, w, h); }).out);
report(one.length > 0, 'control: every drawable one framebuffer', `${one.length} lines seen`);
const shared = diff(prism((M) => { const make = M.rt.glXCreateContext; M.rt.glXCreateContext = (...a) => { make(...a); return 1; }; }).out);
report(shared.length > 0, 'control: every glXCreateContext one context', `${shared.length} lines seen`);
console.log(bad ? `\n${bad} WRONG` : '\ntwo GLX windows draw on PRISM what they draw on Mesa.');
process.exit(bad ? 1 : 0);
