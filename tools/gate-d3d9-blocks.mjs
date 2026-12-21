// gate-d3d9-blocks: the block-format decoder (src/env/d3d9-blocks.js) against the colours Windows draws in Wine's
// d3d9 visual tests -- yuv_color_test (UYVY, YUY2; Wine's own tolerance, 18) and test_3dc_formats (ATI1, ATI2; 1) --
// and BC1's two palette modes. Each control mutates a copy of the decoder and must turn the gate red.
// Usage: node tools/gate-d3d9-blocks.mjs
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const MODULE = new URL('../src/env/d3d9-blocks.js', import.meta.url);

const le = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24];
const rgb = (px, i) => (px[4 * i] << 16) | (px[4 * i + 1] << 8) | px[4 * i + 2];
// visual.c's yuv_color_test: the DWORD written, the left and the right pixel's colour
const YUV = {
  uyvy: [[0x00000000, 0x008700, 0x008700], [0xff000000, 0x008700, 0x4bff1c], [0x00ff0000, 0xb30000, 0xb30000], [0x0000ff00, 0x4bff1c, 0x008700],
    [0x000000ff, 0x0030e1, 0x0030e1], [0xffff0000, 0xb30000, 0xffd01c], [0xff00ff00, 0x4bff1c, 0x4bff1c], [0xff0000ff, 0x0030e1, 0x4bffff],
    [0x00ffff00, 0xffd01c, 0xb30000], [0x00ff00ff, 0xb300e1, 0xb300e1], [0x0000ffff, 0x4bffff, 0x1030e1], [0xffffff00, 0xffd01c, 0xffd01c],
    [0xffff00ff, 0xb300e1, 0xff79ff], [0xffffffff, 0xff79ff, 0xff79ff], [0x4cff4c54, 0xff0000, 0xff0000], [0x00800080, 0x000000, 0x000000],
    [0xff80ff80, 0xffffff, 0xffffff], [0x1c6b1cff, 0x0000fd, 0x0000fd]],
  yuy2: [[0x00000000, 0x008700, 0x008700], [0xff000000, 0xb30000, 0xb30000], [0x00ff0000, 0x008700, 0x4bff1c], [0x0000ff00, 0x0030e1, 0x0030e1],
    [0x000000ff, 0x4bff1c, 0x008700], [0xffff0000, 0xb30000, 0xffd01c], [0xff00ff00, 0xb300e1, 0xb300e1], [0xff0000ff, 0xffd01c, 0xb30000],
    [0x00ffff00, 0x0030e1, 0x4bffff], [0x00ff00ff, 0x4bff1c, 0x4bff1c], [0x0000ffff, 0x4bffff, 0x0030e1], [0xffffff00, 0xb300e1, 0xff79ff],
    [0xffff00ff, 0xffd01c, 0xffd01c], [0xffffffff, 0xff79ff, 0xff79ff], [0x4cff4c54, 0x0b8b00, 0xb6ffa3], [0x00800080, 0x00ff00, 0x00ff00],
    [0xff80ff80, 0xff00ff, 0xff00ff], [0x1c6b1cff, 0x6dff45, 0x00d500]],
};

// the failures of one decoder module, as "what: got/want" strings
async function failures(url) {
  const { decodeBlocks } = await import(url);
  const out = [];
  const near = (got, want, tol, what) => {
    const d = [16, 8, 0].map((s) => Math.abs(((got >>> s) & 255) - ((want >>> s) & 255)));
    if (Math.max(...d) > tol) out.push(`${what}: ${got.toString(16).padStart(6, '0')} for ${want.toString(16).padStart(6, '0')}`);
  };
  for (const [kind, rows] of Object.entries(YUV)) for (const [inp, left, right] of rows) {
    const px = decodeBlocks(kind, Uint8Array.from(le(inp)), 2, 1, 4);
    near(rgb(px, 0), left, 18, `${kind} ${inp.toString(16)} left`);
    near(rgb(px, 1), right, 18, `${kind} ${inp.toString(16)} right`);
  }
  const z = Array(6).fill(0);
  near(rgb(decodeBlocks('bc4', Uint8Array.from([0x7f, 0x7f, ...z]), 4, 4, 8), 5), 0x7f0000, 1, 'ATI1');
  const ati2 = decodeBlocks('bc5', Uint8Array.from([0x7f, 0x7f, ...z, 0, 0, ...z, 0, 0, ...z, 0x7f, 0x7f, ...z]), 8, 4, 32);
  near(rgb(ati2, 1), 0x007fff, 1, 'ATI2 block 1'); near(rgb(ati2, 6), 0x7f00ff, 1, 'ATI2 block 2');
  // BC1: red and blue end points; index 2 is 2/3 red + 1/3 blue; with c0 <= c1, index 3 is transparent black
  const bc1 = (c0, c1, idx) => decodeBlocks('bc1', Uint8Array.from([c0 & 255, c0 >> 8, c1 & 255, c1 >> 8, idx, idx, idx, idx]), 4, 4, 8);
  near(rgb(bc1(0xf800, 0x001f, 0xaa), 0), 0xaa0055, 1, 'BC1 index 2');
  const t = bc1(0x001f, 0xf800, 0xff);
  if (t[3] !== 0 || rgb(t, 0) !== 0) out.push('BC1 three-colour index 3 is not transparent black');
  return out;
}

const CONTROLS = [
  ['U and V swapped', '[0, 1, 2, 3] : [1, 0, 3, 2]', '[0, 3, 2, 1] : [1, 2, 3, 0]'],
  ["ATI2's channels in GL's order", 'out[o] = b[i]; out[o + 1] = a[i];', 'out[o] = a[i]; out[o + 1] = b[i];'],
  ['BC1 always four colours', 'if (four || c0 > c1) {', 'if (true) {'],
];

let bad = 0;
const report = (good, msg) => { if (!good) bad++; console.log(`${good ? 'ok  ' : 'FAIL'} ${msg}`); };
const own = await failures(MODULE.href);
report(!own.length, own.length ? `the decoder: ${own.join('; ')}` : 'the decoder draws Windows\' colours');
const text = readFileSync(MODULE, 'utf8'), dir = mkdtempSync(join(tmpdir(), 'd3d9blocks-'));
for (const [i, [what, from, to]] of CONTROLS.entries()) {
  if (text.split(from).length !== 2) { report(false, `control "${what}": its text is not in the module once`); continue; }
  const f = join(dir, `${i}.mjs`);
  writeFileSync(f, text.replace(from, () => to));
  const w = await failures(pathToFileURL(f).href);
  report(w.length > 0, `control: ${what} -- ${w.length} failure(s)`);
}
rmSync(dir, { recursive: true, force: true });
console.log(bad ? `\n${bad} FAIL` : '\nDXTn, ATI1/2 and YUV decode to the colours Windows draws; the controls turn red.');
process.exit(bad ? 1 : 0);
