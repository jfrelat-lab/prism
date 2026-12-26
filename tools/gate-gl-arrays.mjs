// gate-gl-arrays.mjs — glDrawArrays from buffer objects reaches WebGL as drawArrays, and draws what the index list draws.
//
// Where every array is in a buffer object, gl.js (arrayRun) hands WebGL the run of elements as it is instead of
// building an index list at each draw. Held in a headless Chrome (WebGL2 on SwiftShader), for each of the three
// paths that draw a program's own arrays -- a GLSL program's attributes, an ARB vertex/fragment pair, the fixed
// function -- each mode both APIs have (triangles, strip, fan), smooth and flat colours, no culling, back and
// front faces culled:
//   - the picture by glDrawArrays(mode, 7, n) is the one glDrawElements gives with the indices 7..7+n-1, pixel
//     for pixel, and is not empty where nothing is culled;
//   - WebGL was told drawArrays, once, and no index was sent;
//   - a quad list, which WebGL has not, still goes by indices and draws what its triangles cut along 0-2 draw.
// CONTROLS, gl.js served with one line changed: a run that starts one vertex late (the pictures differ), and
// arrayRun switched off (an index list is seen).
//
//   node tools/gate-gl-arrays.mjs      SKIPs without a Chrome (PRISM_CHROME=<path>)
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CHROME = process.env.PRISM_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!CHROME) skip('no Chrome', 'install Google Chrome, or PRISM_CHROME=<path to a Chrome or Chromium>');
let bad = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}${ok || !detail ? '' : `\n        ${detail}`}`); if (!ok) bad++; };

const RUN = 'return { mode, first, count: n, triangles';
const VARIANTS = {
  real: (t) => t,
  late: (t) => t.replace(RUN, 'return { mode, first: first + 1, count: n, triangles'),
  // (a buffer's storage taken from the program's memory as well)
  inside: (t) => t.replace('b.gen++;', 'b.gen++; M.rt.calloc(1, size);'),
  off: (t) => t.replace(RUN, 'return null; return { mode, first, count: n, triangles'),
};

const page = `<!doctype html><pre id=o>running</pre><script type=module>
import { installGL } from '/src/env/gl.js';
const W = 96, H = 96, FIRST = 7, N = 192;
const seen = { arrays: 0, elements: 0 };
for (const [f, k] of [['drawArrays', 'arrays'], ['drawElements', 'elements']]) {
  const real = WebGL2RenderingContext.prototype[f];
  WebGL2RenderingContext.prototype[f] = function (...a) { seen[k]++; return real.apply(this, a); };
}
const u8 = new Uint8Array(1 << 20), dv = new DataView(u8.buffer);
let heap = 4096;
const alloc = (n) => { const p = heap; heap = (heap + n + 7) & ~7; return p; };
const put = (s) => { const p = alloc(s.length + 1); for (let k = 0; k < s.length; k++) u8[p + k] = s.charCodeAt(k); return p; };
const cstr = (p) => { let s = ''; while (u8[p]) s += String.fromCharCode(u8[p++]); return s; };
const M = { u8, rt: { calloc: (n, z) => alloc(n * z), malloc: alloc, free: () => {} }, cstr, mod: { dv, cstr, intern: (b) => { const p = alloc(b.length); u8.set(b, p); return p; } } };
const gl = installGL(M, { backend: 'webgl' }), G = M.rt;
gl.resize(W, H); G.glViewport(0, 0, W, H);
const gen = (f) => { const p = alloc(4); G[f](1, p); return dv.getUint32(p, true); };
const buffer = (target, bytes) => { const id = gen('glGenBuffers'), p = alloc(bytes.length); u8.set(bytes, p); G.glBindBuffer(target, id); G.glBufferData(target, bytes.length, p, 0x88e4); return id; };

// x, y, r, g, b a vertex, a colour of its own; the first FIRST vertices are far from the shapes.
const shape = {
  4: (i) => { const c = i / 3 | 0, k = i % 3, x = (c % 8) * 0.24 - 0.95, y = (c / 8 | 0) * 0.24 - 0.95; const q = c & 1 ? [0, 2, 1][k] : k; return [x + (q === 1 ? 0.2 : 0), y + (q === 2 ? 0.2 : 0)]; },
  5: (i) => { const t = i / 14, r = 0.2 + i / 260 + (i & 1 ? 0.12 : 0); return [r * Math.cos(t), r * Math.sin(t)]; },
  6: (i) => (i ? [(0.5 + 0.4 * Math.sin(i / 5)) * Math.cos(i / 32), (0.5 + 0.4 * Math.sin(i / 5)) * Math.sin(i / 32)] : [0, 0]),
  7: (i) => { const c = i >> 2, k = i & 3, x = (c % 7) * 0.27 - 0.95, y = (c / 7 | 0) * 0.27 - 0.95; return [x + (k === 1 || k === 2 ? 0.22 : 0), y + (k > 1 ? 0.22 : 0)]; },
};
const vertices = (mode) => {
  const v = new Float32Array(5 * (FIRST + N));
  for (let i = 0; i < FIRST + N; i++) {
    const [x, y] = i < FIRST ? [i & 1 ? -1 : 1, i & 2 ? -1 : 1] : shape[mode](i - FIRST);
    v.set([x, y, ((i * 37) % 97) / 96, ((i * 59) % 89) / 88, ((i * 83) % 101) / 100], 5 * i);
  }
  return new Uint8Array(v.buffer);
};
const vbo = Object.fromEntries([4, 5, 6, 7].map((m) => [m, buffer(0x8892, vertices(m))]));
const ebo = buffer(0x8893, new Uint8Array(Uint16Array.from({ length: N }, (_, i) => FIRST + i).buffer));
// glDrawArrays cuts a quad along 0-2, as Mesa (glDrawElements along 1-3, scenes.c's quad-cut): the same quads as triangles
const cut = buffer(0x8893, new Uint8Array(Uint16Array.from({ length: N / 4 * 6 }, (_, i) => FIRST + 4 * (i / 6 | 0) + [0, 1, 2, 0, 2, 3][i % 6]).buffer));
const shader = (type, src) => { const id = G.glCreateShader(type), a = alloc(4); dv.setUint32(a, put(src), true); G.glShaderSource(id, 1, a, 0); G.glCompileShader(id); return id; };
const glsl = (q) => { const p = G.glCreateProgram();
  G.glAttachShader(p, shader(0x8b31, '#version 330 core\\nlayout(location = 0) in vec2 p;\\nlayout(location = 1) in vec3 c;\\n' + q + ' out vec3 v;\\nvoid main() { v = c; gl_Position = vec4(p, 0.0, 1.0); }\\n'));
  G.glAttachShader(p, shader(0x8b30, '#version 330 core\\n' + q + ' in vec3 v;\\nout vec4 o;\\nvoid main() { o = vec4(v, 1.0); }\\n')); G.glLinkProgram(p); return p; };
const programs = [glsl(''), glsl('flat')];
const arb = (target, src) => { const id = gen('glGenProgramsARB'); G.glBindProgramARB(target, id); G.glProgramStringARB(target, 0x8875, src.length, put(src)); };
arb(0x8620, '!!ARBvp1.0\\nMOV result.position, vertex.position;\\nMOV result.color, vertex.color;\\nEND');
arb(0x8804, '!!ARBfp1.0\\nMOV result.color, fragment.color;\\nEND');

const fixedArrays = () => { G.glEnableClientState(0x8074); G.glEnableClientState(0x8076); G.glVertexPointer(2, 0x1406, 20, 0); G.glColorPointer(3, 0x1406, 20, 8); };
const PATHS = {
  'GLSL program': { flat: true, on: (flat) => { G.glUseProgram(programs[flat]); G.glVertexAttribPointer(0, 2, 0x1406, 0, 20, 0); G.glVertexAttribPointer(1, 3, 0x1406, 0, 20, 8); G.glEnableVertexAttribArray(0); G.glEnableVertexAttribArray(1); },
    off: () => { G.glUseProgram(0); G.glDisableVertexAttribArray(0); G.glDisableVertexAttribArray(1); } },
  'ARB programs': { flat: false, on: () => { fixedArrays(); G.glEnable(0x8620); G.glEnable(0x8804); }, off: () => { G.glDisable(0x8620); G.glDisable(0x8804); } },
  'fixed function': { flat: true, on: (flat) => { fixedArrays(); G.glShadeModel(flat ? 0x1d00 : 0x1d01); }, off: () => G.glShadeModel(0x1d01) },
};
const out = [];
try {
  for (const [path, P] of Object.entries(PATHS)) for (const mode of [4, 5, 6, 7]) for (const flat of P.flat && mode !== 7 ? [0, 1] : [0]) for (const cull of [0, 0x405, 0x404]) {
    const shot = (draw) => {
      G.glClearColor(0, 0, 0.25, 1); G.glClear(0x4000);
      if (cull) { G.glEnable(0x0b44); G.glCullFace(cull); } else G.glDisable(0x0b44);
      G.glBindBuffer(0x8892, vbo[mode]); P.on(flat);
      seen.arrays = seen.elements = 0; draw(); const told = { ...seen };
      const px = Array.from(gl.readPixels()); P.off();
      return { px, told };
    };
    G.glBindBuffer(0x8893, 0);
    const a = shot(() => G.glDrawArrays(mode, FIRST, N));
    G.glBindBuffer(0x8893, mode === 7 ? cut : ebo);
    const e = shot(() => (mode === 7 ? G.glDrawElements(4, N / 4 * 6, 0x1403, 0) : G.glDrawElements(mode, N, 0x1403, 0)));
    let diff = 0, drawn = 0;
    for (let i = 0; i < a.px.length; i += 4) {
      if (a.px[i] !== e.px[i] || a.px[i + 1] !== e.px[i + 1] || a.px[i + 2] !== e.px[i + 2]) diff++;
      if (a.px[i] || a.px[i + 1]) drawn++;
    }
    out.push({ path, mode, flat, cull, diff, drawn, told: a.told });
  }
  // 64 MB of storage in a program that has 1 MB
  const id = gen('glGenBuffers'), before = heap;
  G.glBindBuffer(0x8892, id); G.glBufferData(0x8892, 64 << 20, 0, 0x88e4);
  out.push({ path: 'memory', taken: heap - before });
} catch (e) { out.push({ error: String(e.stack || e) }); }
document.getElementById('o').textContent = JSON.stringify(out);
</script>`;

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname, m = /^\/(\w+)(\/.*)$/.exec(path);
  const variant = m && VARIANTS[m[1]] ? m[1] : 'real', rest = m && VARIANTS[m[1]] ? m[2] : path;
  if (rest === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page.replace('/src/env/gl.js', `/${variant}/src/env/gl.js`)); return; }
  const file = join(ROOT, rest);
  if (!file.startsWith(join(ROOT, 'src')) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  const text = readFileSync(file, 'utf8');
  res.writeHead(200, { 'content-type': extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream' });
  res.end(rest === '/src/env/gl.js' ? VARIANTS[variant](text) : text);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const run = (variant) => new Promise((resolve) => {
  const p = spawn(CHROME, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--virtual-time-budget=20000', '--dump-dom', `http://127.0.0.1:${server.address().port}/${variant}/`], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000, killSignal: 'SIGKILL' });
  let s = ''; p.stdout.on('data', (d) => { s += d; });
  p.on('close', () => { try { resolve(JSON.parse(/<pre id="o">([\s\S]*?)<\/pre>/.exec(s)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))); } catch { resolve([{ error: s.slice(0, 300) || 'no output from Chrome' }]); } });
});
for (const v of ['late', 'off', 'inside']) if (VARIANTS[v](readFileSync(join(ROOT, 'src/env/gl.js'), 'utf8')) === readFileSync(join(ROOT, 'src/env/gl.js'), 'utf8')) check(false, `control "${v}" changes gl.js`, 'its text was not found');
const [real, late, off, inside] = await Promise.all(['real', 'late', 'off', 'inside'].map(run));
server.close();
const memory = [real, late, off, inside].map((rows) => { const i = rows.findIndex((r) => r.path === 'memory'); return i < 0 ? null : rows.splice(i, 1)[0].taken; });
check(memory[0] === 0, "a buffer object's storage takes none of the program's memory", `${memory[0]} bytes`);
check(memory[3] >= 64 << 20, 'control: storage in the program\'s memory is seen', `${memory[3]} bytes`);

const MODES = { 4: 'triangles', 5: 'strip', 6: 'fan', 7: 'quads' };
const name = (r) => `${MODES[r.mode]}${r.flat ? ' flat' : ''}${r.cull ? ` cull ${r.cull === 0x405 ? 'back' : 'front'}` : ''}`;
const native = (r) => r.told.arrays === 1 && r.told.elements === 0;
for (const r of [...real, ...late, ...off].filter((x) => x.error)) check(false, 'the WebGL2 page ran', r.error);
if (!bad) {
  for (const path of new Set(real.map((r) => r.path))) {
    const rows = real.filter((r) => r.path === path), wrong = rows.filter((r) => r.diff), empty = rows.filter((r) => !r.cull && r.drawn < 500);
    check(!wrong.length && !empty.length, `${path}: glDrawArrays draws what glDrawElements draws, ${rows.length} cases`, [...wrong.map((r) => `${name(r)}: ${r.diff} pixels differ`), ...empty.map((r) => `${name(r)}: ${r.drawn} pixels drawn`)].join('; '));
    const runs = rows.filter((r) => r.mode !== 7), odd = runs.filter((r) => !native(r));
    check(!odd.length, `${path}: triangles, strips and fans reach WebGL as one drawArrays, without an index`, odd.map((r) => `${name(r)}: ${JSON.stringify(r.told)}`).join('; '));
  }
  const culled = real.filter((r) => r.cull && r.mode === 4).every((r) => r.drawn > 200 && r.drawn < real.find((q) => q.path === r.path && q.mode === 4 && !q.cull && !q.flat).drawn - 200);
  check(culled, 'culling takes some of the triangles and leaves some, on each side');
  const uncull = late.filter((r) => r.mode !== 7 && !r.cull);
  check(uncull.every((r) => r.diff), 'control: a run one vertex late is another picture, in every path and mode', uncull.filter((r) => !r.diff).map((r) => `${r.path} ${name(r)}`).join('; '));
  check(off.filter((r) => r.mode !== 7).every((r) => !native(r)), 'control: with arrayRun off the index list is seen, in every path and mode');
}
console.log(bad ? `\ngate-gl-arrays: ${bad} check(s) failed` : '\ngate-gl-arrays: glDrawArrays from buffer objects goes to WebGL as it is, and the controls turn red.');
process.exit(bad ? 1 : 0);
