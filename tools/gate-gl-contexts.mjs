// gate-gl-contexts.mjs — GL contexts apart and sharing, on a window and on pbuffers, against Mesa on Xvfb.
//
//   node tools/gate-gl-contexts.mjs
//
// tests/x11/glctx.c makes three contexts -- two that share their objects, one that shares nothing -- and
// switches them between a window and two pbuffers: each context's state, which objects it sees, each
// drawable's colour, alpha and depth kept while another is bound, glCopyTex(Sub)Image2D from a pbuffer into
// a texture the window's context draws with, and what stays when an object or a context goes. It prints
// queries and hashes of what it reads back; PRISM must print Mesa's lines, on gl.js's software rasteriser
// and, when there is a Chrome, on its WebGL2 one (headless, SwiftShader).
// CONTROLS, red, on each rasteriser that has the line: gl.js (served or loaded) with one place broken.
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, rmSync, cpSync, writeFileSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { buildTarget } from '../src/target.js';
import { snapshotProgram } from '../src/compile.js';
import { SCRATCH } from './oracle.mjs';
import { reference } from './ref-cache.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(66)} ${detail}`); };

const want = reference({ 'glctx.c': readFileSync(join(ROOT, 'tests', 'x11', 'glctx.c')) }, 'gcc -O0 -o glctx glctx.c -lX11 -lGL && '
  + '{ rm -f display; Xvfb -displayfd 3 -screen 0 320x240x24 -nolisten tcp >/dev/null 2>&1 3>display & x=$!; for i in 1 2 3 4 5 6 7 8 9 10; do [ -s display ] && break; sleep 1; done; DISPLAY=:$(cat display) LIBGL_ALWAYS_SOFTWARE=1 ./glctx; s=$?; kill $x; exit $s; }')
  .stdout.trim().split('\n');
if (want.at(-1) !== 'error 0') throw new Error(`reference: ${want.at(-1)}`);
const diff = (out) => want.flatMap((l, i) => (out[i] === l ? [] : [`line ${i + 1}: PRISM "${out[i]}", Mesa "${l}"`])).concat(out.length === want.length ? [] : [`${out.length} lines, Mesa ${want.length}`]);

// [what, the rasteriser it is for (null: both), from, to]
const CONTROLS = [
  ['a context starts from the state of the one before', null, 'Object.assign(s, c.group.state, c.state);', 'Object.assign(s, c.group.state);'],
  ['two contexts that share nothing see the same objects', null, 'group = share ? share.group : newGroup(st);', 'group = context.group;'],
  ['two contexts that share see different objects', null, 'group = share ? share.group : newGroup(st);', 'group = newGroup(st);'],
  ["ARB programs' state seen from one context to the other", null, 'p.context = c.parts[i];', ''],
  ['a drawable made again each time it is bound', null, 'if (boundDrawable !== drawable) { boundDrawable = drawable; useBuffers(win); }', 'boundDrawable = drawable; useBuffers(newBuffers(win.width, win.height, false, win.alpha));'],
  ['the viewport of the drawable at every switch', null, 'if (!c.seen && s.win)', 'if (s.win)'],
  ["one group's textures drawn as another's on the GPU", 'webgl', 'if (was !== c.group) webgl?.useGroup(c.group.id);', ''],
  ["every drawable the first one's framebuffer on the GPU", 'webgl', '({ fb: target, depth: depthTex } = targets.get(win));', ''],
];
const broken = (text, [what, , from, to]) => {
  if (text.split(from).length !== 2) throw new Error(`control "${what}": ${JSON.stringify(from)} is not in gl.js once`);
  return text.replace(from, () => to);
};
const target = { name: 'glctx', dir: 'tests/x11', units: { list: ['glctx.c'] }, compile: { memory: 16, collect: true }, env: ['stdio', 'x11', 'gl', 'glx'] };
const envExtra = { x11: { windowManager: false } };

// ---- the software rasteriser, here
const soft = (build) => { try { return build(target, { root: ROOT, envExtra }).program.run(['glctx']).stdout.trim().split('\n'); } catch (e) { return [String(e.message)]; } };
const d = diff(soft(buildTarget));
report(!d.length, 'software: three contexts, a window, two pbuffers', d.length ? `\n       ${d.join('\n       ')}` : `${want.length} lines, Mesa's`);
const COPY = join(SCRATCH, 'gl-contexts');
for (const [i, c] of CONTROLS.entries()) {
  if (c[1] === 'webgl') continue;
  // src/ copied with gl.js broken: a module is loaded once a path
  const dir = join(COPY, String(i));
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  cpSync(join(ROOT, 'src'), join(dir, 'src'), { recursive: true }); cpSync(join(ROOT, 'package.json'), join(dir, 'package.json'));
  writeFileSync(join(dir, 'src', 'env', 'gl.js'), broken(readFileSync(join(ROOT, 'src', 'env', 'gl.js'), 'utf8'), c));
  const seen = diff(soft((await import(pathToFileURL(join(dir, 'src', 'target.js')).href)).buildTarget));
  report(seen.length > 0, `control, software: ${c[0]}`, `${seen.length} lines seen`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- WebGL2, in a page
const CHROME = process.env.PRISM_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!CHROME) console.log('  --  no Chrome: the WebGL2 half did not run (PRISM_CHROME=<path to one>)');
else {
  let snap = null;
  buildTarget(target, { root: ROOT, envExtra, onProgram: (p) => { snap = snapshotProgram(p); } });
  const page = `<!doctype html><pre id=o>running</pre><script type=module>
import * as B from '/bundle.js';
const image = new Uint8Array(await (await fetch('/bundle.bin')).arrayBuffer());
for (const at of ${JSON.stringify(['', ...CONTROLS.map((_, i) => `/control-${i}`)])}) {
  let out;
  try {
    const { loadSnapshot, bindLateBuiltins } = await import(at + '/src/compile.js'), { buildEnv } = await import(at + '/src/env/registry.js');
    const program = loadSnapshot({ meta: B.meta, factory: B.factory, image });
    buildEnv(program.M, ${JSON.stringify(target.env)}, { gl: { backend: 'webgl' }, dl: { modules: {} }, x11: { windowManager: false } });
    bindLateBuiltins(program);
    out = program.run(['glctx']).stdout;
    if (program.M.gl.backend !== 'webgl') out = 'not drawn by WebGL';
  } catch (e) { out = String(e.stack || e.message || e); }
  await fetch('/out?at=' + at, { method: 'POST', body: out });
}
await fetch('/done', { method: 'POST' });
</script>`;
  const outs = {};
  let finish;
  const done = new Promise((r) => { finish = r; });
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x'), path = decodeURIComponent(url.pathname);
    if (req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => { if (path === '/out') outs[url.searchParams.get('at')] = Buffer.concat(chunks).toString().trim().split('\n'); res.end('ok'); if (path === '/done') finish(); });
      return;
    }
    const send = (type, body) => { res.writeHead(200, { 'content-type': type }); res.end(body); };
    if (path === '/') return send('text/html', page);
    if (path === '/bundle.js') return send('text/javascript', `export const meta = ${JSON.stringify(snap.meta)};\nexport const factory = (function(){\n${snap.src}\n})();\n`);
    if (path === '/bundle.bin') return send('application/octet-stream', Buffer.from(snap.image));
    const control = path.match(/^\/control-(\d+)(\/.*)/), file = join(ROOT, control ? control[2] : path);
    if (!file.startsWith(join(ROOT, 'src')) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    const body = readFileSync(file);
    send(extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream',
      control && file.endsWith('/src/env/gl.js') ? broken(body.toString(), CONTROLS[+control[1]]) : body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const chrome = spawn(CHROME, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', `--user-data-dir=${join(SCRATCH, 'chrome-gl-contexts')}`,
    `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
  process.on('exit', () => chrome.kill());
  const timeout = setTimeout(() => finish('timeout'), 120000), why = await done;
  clearTimeout(timeout); chrome.kill(); server.close();
  if (why === 'timeout') report(false, 'WebGL2: the page did not finish in 2 minutes');
  else {
    const w = diff(outs['']);
    report(!w.length, 'WebGL2: the same', w.length ? `\n       ${w.join('\n       ')}` : `${want.length} lines, Mesa's`);
    CONTROLS.forEach((c, i) => { const seen = diff(outs[`/control-${i}`]); report(seen.length > 0, `control, WebGL2: ${c[0]}`, `${seen.length} lines seen`); });
  }
}
console.log(bad ? `\n${bad} WRONG` : '\nGL contexts and off-screen drawables behave on PRISM as on Mesa.');
process.exit(bad ? 1 : 0);
