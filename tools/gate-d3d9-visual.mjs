// gate-d3d9-visual.mjs — Wine's d3d9 visual unit (corpus/wine-8.0-d3d9-tests/visual.c), compiled by PRISM, in a page.
//
// 146 000 checks of the pixels a device draws: the fixed function, shaders, fog, blending, formats, targets. In a
// headless Chrome on WebGL 2, on the Mac's GPU (SwiftShader and other GPUs round and fail elsewhere: SKIP there), with
// MIRAGE's user32. The expected colours are Windows', as Wine's authors recorded them, with their tolerances.
//
// OPEN has the functions with failures left, how many each has, and why; any other failure, or another count, is red.
// The red control is one page more, on a copy of src/ with every change of MUTATIONS: each must fail its function.
//
//   node --stack-size=7000 tools/gate-d3d9-visual.mjs [--list]      25 s; PRISM_CHROME=<path> names a Chrome
import { readFileSync, writeFileSync, existsSync, rmSync, cpSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { ROOT, wineUnit, results, judge } from './wine-d3d9.mjs';
import { skip } from './gate-skip.mjs';

const CHROME = process.env.PRISM_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
if (process.platform !== 'darwin') skip('the counts are those of a Mac\'s GPU');
if (!CHROME) skip('no Chrome', 'install Google Chrome, or PRISM_CHROME=<path to a Chrome or Chromium>');

const OPEN = {
  texkill_test: [2, 'the pixels on the edge of the killed area: interpolation at the last bit'],
  fp_special_test: [3, 'NaN and infinities as shader constants: each card has its own colours, this one others'],
  test_mvp_software_vertex_shaders: [5, 'software vertex processing\'s own constants, which Wine lacks too'],
  test_map_synchronisation: [2, 'a race with the card D3DLOCK_NOOVERWRITE lets a program lose: here it never does'],
};
const MUTATIONS = {
  color_fill_test: ['null, 1, argb, 1, 0, true)', 'null, 1, argb ^ 255, 1, 0, true)'],
  srgbtexture_test: ['const srgb = !!(st[11] & 1)', 'const srgb = false'],
  srgbwrite_format_test: ['const srgbTarget = (k) => !!rs', 'const srgbTarget = (k) => false && !!rs'],
  test_mipmap_autogen: ['if (t?.stale)', 'if (false)'],
  test_blend: ["{ 7: 'ONE', 8: 'ZERO', 11: 'ZERO' }", '{}'],
  test_max_index16: [': hasRestart(idx.ib, idx.offset, n))', ': false)'],
  test_mismatched_sample_types: ['if (!dims) return o;', 'return o;'],
  lighting_test: ['determinant(m) == 0.0 ? mat3(m)', 'false ? mat3(m)'],
  test_uninitialized_varyings: ["=== 'prism_col0' ? '1.0' : '0.0'", "=== 'prism_col0' ? '0.0' : '0.0'"],
};

const { snap, mirage, work, owner } = wineUnit('visual');
const bundle = `export const meta = ${JSON.stringify(snap.meta)};\nexport const factory = (function(){\n${snap.src}\n})();\n`;
const page = `<!doctype html><canvas id="c" width="640" height="480"></canvas><script type="module">
import { loadSnapshot, bindLateBuiltins } from '/src/compile.js';
import { installRealClock } from '/src/runtime/runtime.js';
import { guestOf } from '/src/runtime/guest.js';
import { buildEnv } from '/src/env/registry.js';
import { installWin32Host } from '/src/env/win32-host.js';
import { win32Apis } from '/mirage/src/win32/api.js';
import { guestMemory } from '/mirage/src/hle/memory.js';
import * as B from '/bundle.js';
const image = new Uint8Array(await (await fetch('/bundle.bin')).arrayBuffer());
const gl = document.getElementById('c').getContext('webgl2', { antialias: false }), res = { out: '', error: '' };
let program;
try {
  program = loadSnapshot({ meta: B.meta, factory: B.factory, image });
  const { M, F } = program;
  buildEnv(M, ['stdio', 'd3d9'], { stdio: { files: {} }, d3d9: { gl, census: () => {} } });
  installWin32Host(M, { win32Apis, guestMemory, fonts: {}, mono: () => performance.now() / 1000, block() {} });
  for (const [n, f] of Object.entries(M.rt)) if (typeof f === 'function' && typeof F[n] !== 'function') F[n] = f;
  // two functions MIRAGE's user32 does not have, stood in for: not part of what is checked
  const G = guestOf(M);
  F.GetCursorInfo ??= (p) => { G.set32(p + 4, 1); G.set32(p + 8, F.GetCursor()); F.GetCursorPos(p + 12); return 1; };
  F.GetMonitorInfoA ??= (h, p) => { const q = M.rt.malloc(104); G.set32(q, 104); const r = F.GetMonitorInfoW(h, q); G.copyOut(p + 4, G.copyIn(q + 4, 36)); M.rt.free(q); return r; };
  bindLateBuiltins(program); installRealClock(M);
  program.run(['d3d9_test.exe', 'visual']);
} catch (e) { res.error = String(e.stack ?? e).slice(0, 600); }
try { res.out = program.M.output(); } catch { /* the error above says why */ }
await fetch('/result', { method: 'POST', body: JSON.stringify(res) });
</script>`;

/** The unit in a Chrome of its own, on the sources in `src`. */
async function run(src, name) {
  let child, late, done;
  const result = new Promise((r) => { done = r; });
  const server = createServer((req, res) => {
    // cross-origin isolated, as the site is: performance.now() at 5 us, not 100 (test_map_synchronisation divides by a difference)
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin'); res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname), send = (type, body) => { res.writeHead(200, { 'content-type': type }); res.end(body); };
    if (path === '/result') { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { send('text/plain', ''); done(JSON.parse(b)); }); return; }
    if (path === '/') { send('text/html', page); return; }
    if (path === '/bundle.js') { send('text/javascript', bundle); return; }
    if (path === '/bundle.bin') { send('application/octet-stream', Buffer.from(snap.image)); return; }
    const file = path.startsWith('/mirage/') ? join(mirage, path.slice(8)) : path.startsWith('/src/') ? join(src, path.slice(5)) : null;
    if (!file || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    send(extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream', readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  child = spawn(CHROME, ['--headless=new', '--use-angle=metal', `--user-data-dir=${join(work, name)}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  child.on('error', (e) => done({ out: '', error: String(e) })); child.on('exit', () => done({ out: '', error: 'Chrome ended before the page did' }));
  late = setTimeout(() => done({ out: '', error: 'the page did not finish in 240 s' }), 240000);
  const stop = () => { child.kill('SIGKILL'); process.exit(1); };
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, stop);
  const r = await result;
  clearTimeout(late); const gone = new Promise((ok) => (child.exitCode === null && child.signalCode === null ? child.once('exit', ok) : ok())); child.kill('SIGKILL'); await gone; server.close(); server.closeAllConnections();
  return results('visual', r.out, owner, r.error);
}

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `  ${detail}` : ''}`); };
const mutant = join(work, 'src'); cpSync(join(ROOT, 'src'), mutant, { recursive: true });
let text = readFileSync(join(ROOT, 'src', 'env', 'd3d9.js'), 'utf8');
for (const [f, [a, b]] of Object.entries(MUTATIONS)) { if (text.split(a).length !== 2) report(false, `control: ${f}`, 'could not place the mutation (the source changed?)'); text = text.replace(a, b); }
writeFileSync(join(mutant, 'env', 'd3d9.js'), text);
const [real, broken] = await Promise.all([run(join(ROOT, 'src'), 'real'), run(mutant, 'mutant')]);
judge(report, real, OPEN, 146000);
if (broken.error) report(false, 'the page of the controls', broken.error);
for (const f of Object.keys(MUTATIONS)) report(broken.failed.has(f), `control: ${f}`, broken.failed.get(f)?.[0].slice(0, 130) ?? 'NOT SEEN');
rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(bad ? `\ngate-d3d9-visual: ${bad} FAILED` : "\ngate-d3d9-visual: a device draws what Windows' does, but for the open functions; the controls turn red.");
process.exit(bad ? 1 : 0);
