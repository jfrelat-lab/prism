// gate-d3d9-ffp.mjs — Direct3D 9's fixed function through src/env/d3d9.js: no shader set, the vertices
// transformed and lit by D3D9's own rules ("Mathematics of Lighting") and coloured by the default texture
// stage, held to two implementations of it, Wine's d3d9 (wined3d) and DXVK's, as tools/oracle/ffpref.c draws
// each scene in the oracle container (goldens/d3d9-ffp.json, --capture).
//
// Every scene is one grid of 8 x 8 quads, its normals bulging towards the viewer, under a world rotation and
// translation and a perspective projection: directional, point and spot lights, ambient, emissive and specular
// (the local viewer and not), attenuation and range, renormalised normals under a scaled world, the vertex's
// colour unlit or as the diffuse material, a texture modulated by the lit colour, a view matrix. Gouraud
// shading interpolates per-vertex colours, so the images agree to the rounding of colour, within 3 of 255.
// In a headless Chrome (WebGL2 on SwiftShader), as gate-hlsl.
//
//   node tools/gate-d3d9-ffp.mjs              SKIP when no Chrome is found (PRISM_CHROME=<path> names one)
//   node tools/gate-d3d9-ffp.mjs --capture    draws the references again in the oracle container first;
//                                             --capture=<text>: only the scenes whose name contains it
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
let bad = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}${ok ? '' : `\n        ${detail}`}`); if (!ok) bad++; };
const CHROME = process.env.PRISM_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
const N = 32;

// D3D's row-major matrices, for row vectors
const mul = (a, b) => Array.from({ length: 16 }, (_, k) => [0, 1, 2, 3].reduce((s, i) => s + a[(k & ~3) + i] * b[i * 4 + (k & 3)], 0));
const rotY = (t) => [Math.cos(t), 0, -Math.sin(t), 0, 0, 1, 0, 0, Math.sin(t), 0, Math.cos(t), 0, 0, 0, 0, 1];
const move = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const scale = (s) => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
const persp = (fov, zn, zf) => { const ys = 1 / Math.tan(fov / 2); return [ys, 0, 0, 0, 0, ys, 0, 0, 0, 0, zf / (zf - zn), 1, 0, 0, -zn * zf / (zf - zn), 0]; };
const WORLD = mul(rotY(0.3), move(0, 0, 3)), PROJ = persp(Math.PI / 3, 0.5, 10);
// Flat triangles meet at a step of colour, and each rasteriser gives a pixel centred on an edge to its own side:
// here every edge passes at least 0.16 pixel from every centre (SwiftShader places vertices to 1/16).
const ASIDE = mul(mul(scale(0.867), rotY(0.054)), move(0.126, 0.141, 3));
const light = (i, o) => ({ i, type: 3, diffuse: [0, 0, 0, 0], specular: [0, 0, 0, 0], ambient: [0, 0, 0, 0], position: [0, 0, 0], direction: [0, 0, 1], range: 0, falloff: 0, attenuation: [0, 0, 0], theta: 0, phi: 0, ...o });
const MATERIAL = { diffuse: [0.8, 0.6, 0.4, 1], ambient: [0.5, 0.5, 0.5, 1], specular: [0.7, 0.7, 0.7, 1], emissive: [0.05, 0, 0.05, 0], power: 12 };
const SUN = light(0, { diffuse: [0.9, 0.8, 0.7, 1], ambient: [0.1, 0.1, 0.1, 0], specular: [1, 1, 1, 1], direction: [0.3, -0.4, 1] });
const base = { fvf: 0x12, world: WORLD, proj: PROJ, lights: [SUN], material: MATERIAL, rs: [[139, 0x00202020]] };
// a float render state (D3DRS_FOGSTART, END, DENSITY) is its bits in the DWORD
const fb = (x) => new Uint32Array(new Float32Array([x]).buffer)[0];
const FOG = [[28, 1], [34, 0xffc08040]];
/*
 * Fog is held to Wine alone. DXVK 1.10.3 here takes the fog factor as Wine does and fogs towards BLACK, whatever
 * D3DRS_FOGCOLOR says (0x00c08040 and 0xffc08040 alike): where Wine and PRISM give the fog colour, 192,128,64,
 * DXVK gives 0,0,0, and every pixel in between is DXVK's colour times the factor. Its unfogged pixels are Wine's.
 */
const NOT_DXVK = 'DXVK 1.10.3 fogs towards black, ignoring D3DRS_FOGCOLOR';
const cases = [
  { name: 'a directional light: diffuse, the lights\' and the render state\'s ambient, emissive', ...base },
  { name: 'specular with the local viewer (the default)', ...base, rs: [...base.rs, [29, 1]] },
  { name: 'specular with a viewer at infinity (D3DRS_LOCALVIEWER off)', ...base, rs: [...base.rs, [29, 1], [142, 0]] },
  { name: 'a point light: attenuation and range', ...base, lights: [light(1, { type: 1, diffuse: [1, 0.9, 0.6, 1], specular: [1, 1, 1, 1], position: [0.5, 0.5, 2], range: 4, attenuation: [0.2, 0.3, 0.1] })], rs: [...base.rs, [29, 1]] },
  { name: 'a spot light: the cone between theta and phi, its falloff', ...base, lights: [light(2, { type: 2, diffuse: [1, 1, 1, 1], position: [0, 0, 1], direction: [0, 0, 1], range: 10, attenuation: [1, 0, 0], theta: 0.4, phi: 0.9, falloff: 1.5 })] },
  { name: 'two lights, renormalised normals under a scaled world (D3DRS_NORMALIZENORMALS)', ...base, world: mul(scale(1.5), WORLD),
    lights: [SUN, light(3, { type: 1, diffuse: [0.2, 0.4, 1, 1], position: [-1, 1, 2], range: 8, attenuation: [1, 0, 0] })], rs: [...base.rs, [143, 1]] },
  { name: 'lighting off: the vertex\'s own colour', ...base, fvf: 0x42, rs: [[137, 0]] },
  { name: 'the diffuse material from the vertex\'s colour (D3DMCS_COLOR1, the default)', ...base, fvf: 0x52 },
  { name: 'a texture modulated by the lit colour (texture stage 0 as D3D9 sets it)', ...base, fvf: 0x112, tex: true },
  { name: 'specular with a power of 0 (a material left at its zeros, as Stiletto\'s may be)', ...base, material: { ...MATERIAL, power: 0 }, rs: [...base.rs, [29, 1]] },
  { name: 'a view matrix: the camera moved and turned, the lights in world space', ...base, view: mul(move(0.4, -0.2, 0.5), rotY(-0.2)), rs: [...base.rs, [29, 1]] },
  { name: 'vertex fog, LINEAR, from the camera-space z (D3DRS_FOGVERTEXMODE)', ...base, rs: [...base.rs, ...FOG, [140, 3], [36, fb(2.4)], [37, fb(3.6)]], notDxvk: NOT_DXVK },
  { name: 'vertex fog, EXP', ...base, rs: [...base.rs, ...FOG, [140, 1], [38, fb(0.3)]], notDxvk: NOT_DXVK },
  { name: 'vertex fog by distance (D3DRS_RANGEFOGENABLE)', ...base, rs: [...base.rs, ...FOG, [140, 3], [48, 1], [36, fb(2.4)], [37, fb(3.8)]], notDxvk: NOT_DXVK },
  { name: 'pixel fog, LINEAR, from the eye depth w (D3DRS_FOGTABLEMODE, a perspective projection)', ...base, rs: [...base.rs, ...FOG, [35, 3], [36, fb(2.5)], [37, fb(3.5)]], notDxvk: NOT_DXVK },
  { name: 'pixel fog, EXP2', ...base, rs: [...base.rs, ...FOG, [35, 2], [38, fb(0.35)]], notDxvk: NOT_DXVK },
  { name: 'pretransformed vertices: fog by the specular alpha (both modes NONE)', ...base, fvf: 0xc4, rs: [...FOG], notDxvk: NOT_DXVK },
  { name: 'pretransformed vertices: pixel fog, LINEAR, from z', ...base, fvf: 0xc4, rs: [...FOG, [35, 3], [36, fb(0.2)], [37, fb(0.8)]], notDxvk: NOT_DXVK },
  { name: 'a world that shrinks, its normals left long (D3DRS_NORMALIZENORMALS off)', ...base, world: ASIDE, rs: [...base.rs, [29, 1]],
    notDxvk: 'between vertices whose specular is past 1, DXVK 1.10.3 and Wine are up to 28 of 255 apart (flat, the scene below, they are equal)' },
  { name: 'D3DSHADE_FLAT: each triangle its first vertex\'s lit colour, specular apart', ...base, world: ASIDE, rs: [...base.rs, [29, 1], [9, 1]] },
  { name: 'D3DSHADE_FLAT with the vertex\'s own colour under a texture still interpolated', ...base, world: ASIDE, fvf: 0x142, tex: true, rs: [[137, 0], [9, 1]] },
];
const scene = (k) => [`fvf ${k.fvf.toString(16)}`, ...(k.tex ? ['tex'] : []), ...(k.rs ?? []).map(([s, v]) => `rs ${s} ${v}`),
  `world ${k.world.join(' ')}`, ...(k.view ? [`view ${k.view.join(' ')}`] : []), `proj ${k.proj.join(' ')}`,
  ...k.lights.flatMap((l) => [`light ${l.i} ${l.type} ${[...l.diffuse, ...l.specular, ...l.ambient, ...l.position, ...l.direction, l.range, l.falloff, ...l.attenuation, l.theta, l.phi].join(' ')}`, `enable ${l.i}`]),
  `material ${[...k.material.diffuse, ...k.material.ambient, ...k.material.specular, ...k.material.emissive, k.material.power].join(' ')}`].join('\n') + '\n';

const GOLDEN = join(ROOT, 'goldens', 'd3d9-ffp.json');
const CAPTURE = process.argv.find((a) => /^--capture(=|$)/.test(a)), only = CAPTURE?.split('=')[1] ?? '';
if (CAPTURE) {
  const { sh, SCRATCH } = await import('./oracle.mjs');
  const dir = join(SCRATCH, 'wine');
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(ROOT, 'tools/oracle/ffpref.c'), join(dir, 'ffpref.c'));
  const b = sh('cd /work/wine && /usr/lib/wine/winegcc -m32 -O1 -o ffpref.exe ffpref.c -ld3d9 -lm 2>&1 | grep -v warning', { timeout: 600000 });
  if (!existsSync(join(dir, 'ffpref.exe.so'))) { console.log(`ffpref did not build:\n${b.stdout}${b.stderr}`); process.exit(1); }
  sh('[ -e /tmp/.X7-lock ] || { Xvfb :7 -screen 0 640x480x24 >/dev/null 2>&1 & sleep 2; }');
  const dxvk = sh('[ -f /opt/dxvk/x32/d3d9.dll ] && cp /opt/dxvk/x32/d3d9.dll /work/wine/dxvk_d3d9.dll && echo yes').stdout.includes('yes');
  const golden = { _note: `Each scene of tools/gate-d3d9-ffp.mjs drawn by tools/oracle/ffpref.c: the ${N}x${N} back buffer, row 0 (the top) first, R, G, B bytes; wine: Wine 8.0's d3d9, dxvk: DXVK 1.10.3's.`, cases: only ? JSON.parse(readFileSync(GOLDEN, 'utf8')).cases : {} };
  for (const [i, k] of cases.entries()) {
    if (!k.name.includes(only)) continue;
    writeFileSync(join(dir, `f${i}.txt`), scene(k));
    const run = (prefix, dll, out) => sh(`cd /work/wine && rm -f ${out} && WINEPREFIX=${prefix} DISPLAY=:7 WINEDEBUG=-all WINEDLLOVERRIDES=mscoree,mshtml= wine ./ffpref.exe ${dll}f${i}.txt ${out} ${N} ${N} 2>&1 | cat`, { timeout: 600000 });
    const rw = run('/root/.wine', '', `f${i}.rgb`);
    if (!existsSync(join(dir, `f${i}.rgb`))) { console.log(`${k.name}: Wine did not draw\n${rw.stdout}`); process.exit(1); }
    if (dxvk) run('/root/.wine-dxvk', '-dll dxvk_d3d9.dll ', `f${i}-dxvk.rgb`);
    golden.cases[k.name] = { wine: Array.from(readFileSync(join(dir, `f${i}.rgb`))),
      ...(dxvk && existsSync(join(dir, `f${i}-dxvk.rgb`)) ? { dxvk: Array.from(readFileSync(join(dir, `f${i}-dxvk.rgb`))) } : {}) };
  }
  writeFileSync(GOLDEN, `${JSON.stringify(golden)}\n`);
  console.log(`wrote ${GOLDEN}\n`);
}
if (!CHROME) skip('no Chrome for the WebGL2 part', 'install Google Chrome, or PRISM_CHROME=<path to a Chrome or Chromium>');
if (!existsSync(GOLDEN)) { console.log(`no ${GOLDEN}: node tools/gate-d3d9-ffp.mjs --capture`); process.exit(1); }
const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')).cases;

const page = `<!doctype html><canvas id="c" width="${N}" height="${N}"></canvas><pre id="o"></pre>
<script type="module">
import { createD3D9 } from '/src/env/d3d9.js';
const cases = ${JSON.stringify(cases)};
const out = {};
const gl = document.getElementById('c').getContext('webgl2', { antialias: false });
const d3d = createD3D9({ gl });
// the grid ffpref.c builds
function grid(fvf, n = 8) {
  const rhw = (fvf & 0xe) === 4;
  const stride = (rhw ? 4 : 3) + (fvf & 0x10 ? 3 : 0) + (fvf & 0x40 ? 1 : 0) + (fvf & 0x80 ? 1 : 0) + (fvf & 0x100 ? 2 : 0);
  const vb = new DataView(new ArrayBuffer((n + 1) * (n + 1) * stride * 4)), ib = new Uint16Array(n * n * 6);
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) {
    const px = Math.fround(-1 + 2 * x / n), py = Math.fround(-1 + 2 * y / n);
    let o = (y * (n + 1) + x) * stride * 4;
    const put = (v) => { vb.setFloat32(o, v, true); o += 4; };
    if (rhw) { put(Math.fround(x / n * ${N})); put(Math.fround(y / n * ${N})); put(0.5); put(1); } else { put(px); put(py); put(0); }
    if (fvf & 0x10) { const nx = Math.fround(0.6 * px), ny = Math.fround(0.6 * py), l = Math.fround(Math.sqrt(nx * nx + ny * ny + 1)); put(nx / l); put(ny / l); put(-1 / l); }
    if (fvf & 0x40) { vb.setUint32(o, (0xff000000 | (Math.floor((px + 1) / 2 * 255 + 0.5) << 16) | (Math.floor((py + 1) / 2 * 255 + 0.5) << 8) | 128) >>> 0, true); o += 4; }
    if (fvf & 0x80) { vb.setUint32(o, ((Math.floor(x / n * 255 + 0.5) << 24) | 0x203040) >>> 0, true); o += 4; }
    if (fvf & 0x100) { put(x / n); put(y / n); }
  }
  let k = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i0 = y * (n + 1) + x; ib.set([i0, i0 + 1, i0 + n + 1, i0 + 1, i0 + n + 2, i0 + n + 1], k); k += 6; }
  return { vb: new Uint8Array(vb.buffer), ib: new Uint8Array(ib.buffer), nv: (n + 1) * (n + 1), tris: n * n * 2, stride: stride * 4 };
}
for (const k of cases) {
  try {
    const dev = d3d.createDevice({ width: ${N}, height: ${N}, backBufferFormat: 22, backBufferCount: 1, autoDepthStencilFormat: 75, windowed: 1, presentInterval: 0 });
    dev.setRenderState(22, 1);
    for (const [s, v] of k.rs ?? []) dev.setRenderState(s, v);
    dev.setTransform(256, new Float32Array(k.world)); if (k.view) dev.setTransform(2, new Float32Array(k.view)); dev.setTransform(3, new Float32Array(k.proj));
    for (const l of k.lights) { dev.setLight(l.i, l); dev.lightEnable(l.i, true); }
    dev.setMaterial(k.material);
    if (k.tex) {
      const t = dev.createTexture(2, 2, 1, 0, 21);
      dev.textureWrite(t, 0, null, new Uint8Array([0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255]), 8);
      dev.setTexture(0, t); dev.setSamplerState(0, 5, 2); dev.setSamplerState(0, 6, 2);
    }
    const m = grid(k.fvf);
    dev.setFVF(k.fvf);
    dev.beginScene();
    dev.clear(null, 3, 0x204060, 1, 0);
    dev.drawIndexedPrimitiveUP(4, 0, m.nv, m.tris, m.ib, 101, m.vb, m.stride);
    dev.endScene();
    const { bytes, pitch } = dev.surfaceRead(dev.getBackBuffer(0, 0));
    const rgb = [];
    for (let y = 0; y < ${N}; y++) for (let x = 0; x < ${N}; x++) { const o = y * pitch + x * 4; rgb.push(bytes[o + 2], bytes[o + 1], bytes[o]); }
    out[k.name] = rgb;
  } catch (e) { out[k.name] = { error: String(e.message || e).slice(0, 3000) }; }
}
/*
 * D3DSHADE_FLAT without WEBGL_provoking_vertex (SwiftShader has none) reorders the indices of every primitive type,
 * from vertices alone and from an index buffer, 16- and 32-bit: each triangle or line keeps its first vertex's colour.
 */
try {
  const dev = d3d.createDevice({ width: ${N}, height: ${N}, backBufferFormat: 22, backBufferCount: 1, windowed: 1, presentInterval: 0 });
  dev.setRenderState(137, 0); dev.setRenderState(22, 1); dev.setRenderState(9, 1);
  const col = [0xffff0000, 0xff00ff00, 0xff0000ff, 0xffffff00, 0xffff00ff];
  const run = (type, prims, pts, spots, indexed) => {
    const vb = new DataView(new ArrayBuffer((pts.length + 1) * 20)), at = indexed ? 1 : 0;   // indexed: one vertex in front that nothing names
    pts.forEach(([x, y], i) => { const o = (i + at) * 20; vb.setFloat32(o, x, true); vb.setFloat32(o + 4, y, true); vb.setFloat32(o + 12, 1, true); vb.setUint32(o + 16, col[i], true); });
    dev.setFVF(0x44); dev.beginScene(); dev.clear(null, 1, 0x808080, 1, 0);
    const list = pts.map((_p, i) => i + 1), b = new Uint8Array(vb.buffer);
    if (indexed) dev.drawIndexedPrimitiveUP(type, 0, pts.length + 1, prims, new Uint8Array((indexed === 102 ? new Uint32Array(list) : new Uint16Array(list)).buffer), indexed, b, 20);
    else dev.drawPrimitiveUP(type, prims, b, 20);
    dev.endScene();
    const { bytes, pitch } = dev.surfaceRead(dev.getBackBuffer(0, 0));
    return spots.map(([x, y]) => { const o = y * pitch + x * 4; return ((bytes[o + 2] << 16) | (bytes[o + 1] << 8) | bytes[o]).toString(16).padStart(6, '0'); }).join(' ');
  };
  const strip = [[2, 28], [2, 2], [16, 28], [16, 2], [30, 28]], fan = [[2, 28], [2, 2], [16, 2], [30, 14], [30, 28]];
  const lines = [[2, 4], [28, 4], [2, 20], [28, 20]], bent = [[2, 4], [28, 4], [28, 28]];
  out.flat = {};
  for (const [how, ix] of [['vertices alone', 0], ['16-bit indices', 101], ['32-bit indices', 102]]) out.flat[how] = {
    strip: run(5, 3, strip, [[4, 20], [13, 10], [20, 22]], ix), fan: run(6, 3, fan, [[5, 10], [18, 10], [26, 24]], ix),
    lines: run(2, 2, lines, [[14, 4], [14, 20]], ix), 'line strip': run(3, 2, bent, [[14, 4], [28, 16]], ix) };
} catch (e) { out.flat = { error: String(e.message || e) }; }
document.getElementById('o').textContent = JSON.stringify(out);
</script>`;
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); return; }
  const file = join(ROOT, path);
  if (!file.startsWith(join(ROOT, 'src')) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const dom = await new Promise((resolve, reject) => {
  const p = spawn(CHROME, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--virtual-time-budget=20000', '--dump-dom', `http://127.0.0.1:${server.address().port}/`], { stdio: ['ignore', 'pipe', 'ignore'] });
  let s = ''; p.stdout.on('data', (d) => { s += d; }); p.on('close', () => resolve(s)); p.on('error', reject);
});
server.close();
const m = dom.match(/<pre id="o">([\s\S]*?)<\/pre>/);
let res = null;
try { res = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')); } catch { /* reported below */ }
if (!res) { check(false, 'the WebGL2 page ran', m ? m[1].slice(0, 200) : 'no output from Chrome'); process.exit(1); }
const off = (a, b) => { let worst = 0, at = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > worst) { worst = d; at = i; } } return { worst, at }; };
for (const k of cases) {
  const r = res[k.name], gd = golden[k.name];
  if (!r || r.error) { check(false, k.name, r ? r.error : 'not run'); continue; }
  if (k.notDxvk) console.log(`  --   ${k.name}, not against DXVK: ${k.notDxvk}`);
  for (const [who, ref] of [['Wine', gd.wine], ['DXVK', k.notDxvk ? null : gd.dxvk]]) {
    if (!ref) continue;
    const { worst, at } = off(r, ref), px = (at / 3) | 0;
    check(worst <= 3, `${k.name}, against ${who} (worst ${worst})`, `at (${px % N},${(px / N) | 0}): PRISM ${r.slice(px * 3, px * 3 + 3)}, ${who} ${ref.slice(px * 3, px * 3 + 3)}`);
  }
}
const FIRST = { strip: 'ff0000 00ff00 0000ff', fan: '00ff00 0000ff ffff00', lines: 'ff0000 0000ff', 'line strip': 'ff0000 00ff00' };
if (res.flat.error) check(false, 'D3DSHADE_FLAT by primitive type', res.flat.error);
else for (const [how, got] of Object.entries(res.flat)) for (const [what, want] of Object.entries(FIRST)) check(got[what] === want, `D3DSHADE_FLAT, ${what} from ${how}: the first vertex's colour`, `${got[what]}, not ${want}`);
if (bad) { console.log(`\n${bad} failed`); process.exit(1); }
console.log('\nevery scene agrees with Wine and DXVK (fog and one specular: with Wine)');
