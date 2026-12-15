// gate-d3dx-math.mjs — D3DX's math (src/env/d3dx-math.js), shared with MIRAGE-WIN32, on the guest interface.
//
//   node tools/gate-d3dx-math.mjs
//
// The expected values are MIRAGE's tools/test.js cases, which were checked against Wine's d3dx9_36
// (MIRAGE 03fcc5e): the perspective matrix, the vector arrays (strides on both sides, the gaps between the
// outputs left as they were, w divided out), CatmullRom, a length as a float result. Each runs on PRISM's
// flat guest and on the scattered guest (src/runtime/guest.js), which answers views across a page with
// copies, as a paged host may: a function that wrote through a view would lose its output there.
// RED CONTROLS, each a mutated copy of the module: the matrix read row for column; the array's output
// written whole over the stride's gaps; CatmullRom's 0.5 left out; the length not rounded to a float.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MODULE = join(ROOT, 'src/env/d3dx-math.js');
const { makeGuest, makeScatteredGuest } = await import(pathToFileURL(join(ROOT, 'src/runtime/guest.js')).href);

/** A machine of 64 KB of memory, with a bump malloc: all a guest needs here. */
function machine() {
  const buf = new ArrayBuffer(1 << 16), u8 = new Uint8Array(buf);
  let top = 0x1000;
  const M = { u8, dv: new DataView(buf), mod: { u8, dv: new DataView(buf), intern: () => 0 }, rt: { malloc: (n) => { const p = top; top += (n + 15) & ~15; return p; }, calloc: (n, s) => M.rt.malloc(n * s), free() {} } };
  M.mod.mem = M.mod; M.buffer = buf;
  return M;
}

async function cases(modUrl, scattered) {
  const { d3dxMath, d3dxVectorMath } = await import(modUrl);
  const M = machine(), G = scattered ? makeScatteredGuest(M, { page: 16 }) : makeGuest(M);
  const fns = { ...d3dxMath(G), ...d3dxVectorMath(G) }, call = (n, ...a) => fns[n][1](...a);
  const put = (p, v) => G.copyOut(p, new Uint8Array(Float32Array.from(v).buffer));
  const get = (p, n) => Array.from({ length: n }, (_, i) => G.getf32(p + 4 * i));
  const r3 = (v) => v.map((c) => +c.toFixed(3) + 0).join(' ');
  const out = {};
  // D3DXMatrixPerspectiveFovLH(m, pi/2, 2, 1, 3): elements 0, 5, 10, 11, 14
  const m = G.malloc(64); call('D3DXMatrixPerspectiveFovLH', m, Math.PI / 2, 2, 1, 3);
  out.perspective = r3([0, 5, 10, 11, 14].map((i) => get(m, 16)[i]));
  // the vector arrays: a scale, a translation, w = 2; two vectors 16 bytes apart, the outputs 16 apart over 0x7f
  const mm = G.malloc(64), pin = G.malloc(32), o3 = G.malloc(32), o4 = G.malloc(32);
  put(mm, [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 1, 2, 3, 2]); put(pin, [1, 1, 1, 99, -2, 0.5, 4, 99]);
  G.copyOut(o3, new Uint8Array(32).fill(0x7f));
  call('D3DXVec3TransformCoordArray', o3, 16, pin, 16, mm, 2);
  call('D3DXVec3TransformArray', o4, 16, pin, 16, mm, 2);
  out.arrays = [get(o3, 3).join(','), G.get32(o3 + 12).toString(16), get(o3 + 16, 3).join(','), get(o4, 8).join(',')].join(' | ');
  // CatmullRom of (i, 2i, 0) at 0.5; the length of (3, 4, 0), a float result
  const P = G.malloc(64), cr = G.malloc(16); [0, 1, 2, 3].forEach((i) => put(P + 16 * i, [i, 2 * i, 0]));
  call('D3DXVec3CatmullRom', cr, P, P + 16, P + 32, P + 48, 0.5);
  out.catmull = r3(get(cr, 3));
  put(P, [0.1, 0.2, 0]);
  out.length = `${call('D3DXVec3Length', P)} ${fns.D3DXVec3Length[2]?.float === true}`;
  return out;
}

const WANT = {
  perspective: '0.5 1 1.5 1 -1.5',
  arrays: '1.5,2.5,3.5 | 7f7f7f7f | -1.5,1.75,9.5 | 3,5,7,2,-3,3.5,19,2',
  catmull: '1.5 3 0',
  length: `${Math.fround(Math.hypot(Math.fround(0.1), Math.fround(0.2)))} true`,
};
const wrong = (got) => Object.keys(WANT).filter((k) => got[k] !== WANT[k]);

let bad = 0;
const report = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
for (const scattered of [false, true]) {
  const got = await cases(pathToFileURL(MODULE).href, scattered), w = wrong(got);
  report(!w.length, `${scattered ? 'scattered' : 'flat'} guest: ${w.length ? w.map((k) => `${k} "${got[k]}", Wine's "${WANT[k]}"`).join('; ') : Object.values(WANT).length + ' cases as Wine computes them'}`);
}

const CONTROLS = [
  ['the matrix read row for column', 'm[i] = dv.getFloat32(4 * i, true)', 'm[(i % 4) * 4 + (i >> 2)] = dv.getFloat32(4 * i, true)'],
  ["the array's output written over the stride's gaps", 'os === 4 * k ? new Uint8Array(span) : G.copyIn(out, span)', 'new Uint8Array(span)'],
  ["CatmullRom's 0.5 left out", 'a.map((_, i) => 0.5 * (', 'a.map((_, i) => 1 * ('],
  ['the length not rounded to a float', '(...a) => Math.fround(f(...a))', '(...a) => f(...a)'],
];
const dir = mkdtempSync(join(tmpdir(), 'd3dx-'));
const text = readFileSync(MODULE, 'utf8');
for (const [what, from, to] of CONTROLS) {
  if (text.split(from).length !== 2) { report(false, `control "${what}": its text is not in the module once`); continue; }
  const f = join(dir, `${CONTROLS.findIndex((c) => c[0] === what)}.mjs`);
  writeFileSync(f, text.replace(from, () => to));
  const w = wrong(await cases(pathToFileURL(f).href, false));
  report(w.length > 0, `control: ${what} -- ${w.join(', ') || 'nothing seen'}`);
}
rmSync(dir, { recursive: true, force: true });
console.log(bad ? `\n${bad} WRONG` : "\nD3DX's math computes Wine's values on both guests, and the controls turn red.");
process.exit(bad ? 1 : 0);
