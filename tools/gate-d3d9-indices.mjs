// gate-d3d9-indices.mjs — a 16-bit index 0xffff names vertex 65535 on the Direct3D 9 device, as Direct3D has it.
//
//   node tools/gate-d3d9-indices.mjs            SKIP when no Chrome is found (PRISM_CHROME=<path> names one)
//
// WebGL takes 0xffff as a primitive restart, so src/env/d3d9.js draws a range that holds one with 32-bit indices, and
// keeps, for each range of an index buffer, whether it does. Each case is a strip of two triangles whose fourth vertex is
// 65535 or 3, both at the same place: the second triangle's pixel says whether it was drawn. That 0xffff is a vertex
// is Wine's test_max_index16's claim (gate-d3d9-visual, on a Mac's GPU); what is kept, and for how long, is this one's.
// RED CONTROLS, on copies of d3d9.js: never widened; the answer kept across a write; one answer for the whole buffer.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CHROME = process.env.PRISM_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!CHROME) skip('no Chrome', 'install Google Chrome, or PRISM_CHROME=<path to a Chrome or Chromium>');

const source = readFileSync(join(ROOT, 'src/env/d3d9.js'), 'utf8');
const MUTATIONS = [
  ['never widened', ': hasRestart(idx.ib, idx.offset, n))', ': false)'],
  ['kept across a write', 'b.restarts?.clear();', ''],
  ['one answer for the whole buffer', 'const key = o * 0x1000000 + n;', 'const key = 0;'],
];
let bad = 0;
const report = (ok, name, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`); };
const variants = [source, ...MUTATIONS.map(([name, from, to]) => {
  if (source.split(from).length !== 2) report(false, `control: ${name}`, 'could not place the mutation (the source changed?)');
  return source.replace(from, to);
})];

const page = `<!doctype html><pre id="o"></pre><script type="module">
const out = [];
for (let m = 0; m < ${variants.length}; m++) {
  const got = {};
  out.push(got);
  try {
    const { createD3D9 } = await import('/src/env/d3d9-' + m + '.js');
    const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 });
    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
    const dev = createD3D9({ gl }).createDevice({ width: 16, height: 16, backBufferFormat: 22, backBufferCount: 1, autoDepthStencilFormat: 0, windowed: 1, presentInterval: 0 });
    // XYZRHW | DIFFUSE, 20 bytes; vertices 3 and 65535 are the strip's last corner
    const V = 65536, vertices = new Uint8Array(V * 20), dv = new DataView(vertices.buffer);
    [[0, -.5, -.5], [1, 15.5, -.5], [2, -.5, 15.5], [3, 15.5, 15.5], [65535, 15.5, 15.5]].forEach(([i, x, y]) => {
      dv.setFloat32(i * 20, x, true); dv.setFloat32(i * 20 + 4, y, true); dv.setFloat32(i * 20 + 12, 1, true); dv.setUint32(i * 20 + 16, 0xffffffff, true);
    });
    const vb = dev.createVertexBuffer(vertices.length, 0, 0x44, 1), ib = dev.createIndexBuffer(16, 0, 101, 1);
    dev.bufferWrite(vb, 0, vertices);
    const plain = [0, 1, 2, 3], last = [0, 1, 2, 65535], write = (at, list) => dev.bufferWrite(ib, at * 2, new Uint8Array(Uint16Array.from(list).buffer));
    dev.setFVF(0x44); dev.setStreamSource(0, vb, 0, 20); dev.setIndices(ib);
    // the two triangles' pixels, as '11' when both are drawn
    const shot = (name, draw) => {
      dev.beginScene(); dev.clear(null, 1, 0xff000000, 1, 0); draw(); dev.endScene(); dev.present();
      const at = (x, y) => { const p = new Uint8Array(4); gl.readPixels(x, 15 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p); return p[0] >> 7; };
      got[name] = '' + at(3, 3) + at(12, 12);
    };
    const range = (start) => () => dev.drawIndexedPrimitive(5, 0, 0, V, start, 2);
    write(0, [...plain, ...last]);
    shot('a range without it', range(0));
    shot('a range with it', range(4));
    shot('the same range again', range(4));
    write(0, last);
    shot('written into a range already drawn', range(0));
    write(0, plain);
    shot('written out again', range(0));
    shot('indices of the program', () => dev.drawIndexedPrimitiveUP(5, 0, V, 2, new Uint8Array(Uint16Array.from(last).buffer), 101, vertices, 20));
    got.glError = String(gl.getError());
  } catch (e) { got.error = String(e.stack || e).slice(0, 600); }
}
document.getElementById('o').textContent = JSON.stringify(out);
</script>`;
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname), m = /^\/src\/env\/d3d9-(\d)\.js$/.exec(path);
  if (path === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); return; }
  const file = join(ROOT, path);
  if (!m && (!file.startsWith(join(ROOT, 'src')) || !existsSync(file))) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': m || extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream' });
  res.end(m ? variants[+m[1]] : readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const dom = await new Promise((resolve, reject) => {
  const p = spawn(CHROME, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--virtual-time-budget=20000', '--dump-dom', `http://127.0.0.1:${server.address().port}/`], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000, killSignal: 'SIGKILL' });
  let s = ''; p.stdout.on('data', (d) => { s += d; }); p.on('close', () => resolve(s)); p.on('error', reject);
});
server.close();
const json = /<pre id="o">([^<]*)<\/pre>/.exec(dom)?.[1];
if (!json) { console.log('FAIL the page answered nothing'); process.exit(1); }
const results = JSON.parse(json.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
const wrong = (r) => (r.error ? [r.error] : Object.entries(r).filter(([k, v]) => v !== (k === 'glError' ? '0' : '11')).map(([k, v]) => `${k}: ${v}`));
if (results[0].error) report(false, 'the device', results[0].error);
else for (const [k, v] of Object.entries(results[0])) report(v === (k === 'glError' ? '0' : '11'), k, v);
MUTATIONS.forEach(([name], i) => { const r = results[i + 1], w = wrong(r); report(!r.error && w.length > 0, `control: ${name}`, w.join(' | ') || 'NOT SEEN'); });
console.log(bad ? `\ngate-d3d9-indices: ${bad} FAILED` : '\ngate-d3d9-indices: index 0xffff is a vertex, whatever was drawn or written before; the controls turn red.');
process.exit(bad ? 1 : 0);
