// gate-gates-index.mjs — the index gates are chosen by (tools/gates-index.mjs, tools/gate-trace.mjs) says what gates did.
//
// Two gates made for this, recorded in processes of their own: one runs a function of src and not its neighbour, one
// serves a page. The page's own script is not run here (no Chrome): what it would post is posted. A wrong index is silent
// -- a gate is just not run -- so each way of losing one is a case.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { ROOT, collect, gatesFor, readIndex, writeIndex } from './gates-index.mjs';

let bad = 0;
const report = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  ${JSON.stringify(got)}, not ${JSON.stringify(want)}`}`); };
const work = mkdtempSync(join(tmpdir(), 'gate-gates-index-')), src = (f) => pathToFileURL(join(ROOT, f)).href;
function record(name, text) {
  const dir = mkdtempSync(join(work, 'trace-')), file = join(work, `${name}.mjs`); writeFileSync(file, text);
  const r = spawnSync('node', [file], { encoding: 'utf8', env: { ...process.env, NODE_V8_COVERAGE: dir, PRISM_GATE_TRACE: dir, NODE_OPTIONS: `--import=${src('tools/gate-trace.mjs')}` } });
  if (r.status) throw new Error(r.stderr); return { e: collect(dir), out: r.stdout };
}
try {
  const node = record('a', `import { decodeJPEG } from '${src('src/env/jpeg.js')}'; decodeJPEG(new Uint8Array(4));
    import { recorder } from '${src('tools/gl-recorder.mjs')}'; recorder([]).createBuffer();`);
  const page = record('b', `import { createServer } from 'node:http';
    const s = createServer((q, r) => { if (q.url === '/plain') return void r.end('ok'); r.writeHead(200, { 'content-type': 'text/html', 'content-length': 27 }); r.end('<!doctype html><p>hello</p>'); });
    s.listen(0, '127.0.0.1', async () => { const at = 'http://127.0.0.1:' + s.address().port; const t = await (await fetch(at + '/')).text();
      console.log(/^<!doctype html><script>/.test(t) && t.endsWith('<p>hello</p>') && t.includes('WebGL2RenderingContext'));
      console.log(await fetch(at + '/plain').then((x) => x.text(), () => 'no answer'));
      await (await fetch(at + '/__gate_call/uniform4fv,clear', { method: 'POST' })).text(); await (await fetch(at + '/src/env/d3d9.js')).text(); await (await fetch(at + '/src/env/sm9-2.js')).text(); s.close(); s.closeAllConnections(); });`);
  report('a page gets the recorder, whole, whatever length was announced', page.out.trim().split('\n')[0], 'true');
  report('an answer without headers of its own arrives', page.out.trim().split('\n')[1], 'ok');
  report('its calls, its files, and the file a changed copy stands for', [[...page.e.calls], [...page.e.files.keys()].sort()], [['uniform4fv', 'clear'], ['src/env/d3d9.js', 'src/env/sm9.js']]);
  report("a function run is noted, one not run is not, a recorder's call is", ['decodeJPEG', 'idct'].map((n) => node.e.files.get('src/env/jpeg.js')?.has(n)).concat(node.e.calls.has('createBuffer')), [true, false, true]);

  const A = 'gate-jpeg.mjs', B = 'gate-d3d9-visual.mjs', file = join(work, 'index.json');
  writeIndex(new Map([[A, node.e], [B, page.e]]), file);
  const index = readIndex(file), ask = (...w) => gatesFor(w, index).gates;
  report('read back as written', [...index].map(([g, e]) => [g, [...e.calls].sort(), [...e.files].map(([f, n]) => [f, [...n].sort()]).sort()]), [[B, page.e], [A, node.e]].map(([g, e]) => [g, [...e.calls].sort(), [...e.files].map(([f, n]) => [f, [...n].sort()]).sort()]));
  report('by a WebGL call', [ask('uniform4fv'), ask('createBuffer')], [[B], [A]]);
  report('by a file, by a function run, by one of a file a page loads', [ask('src/env/jpeg.js'), ask('decodeJPEG'), ask('hasRestart')], [[A], [A], [B]]);
  report('what no gate does is an error, not an empty list', (() => { try { return ask('no_such_name_anywhere'); } catch (e) { return /in no gate/.test(e.message); } })(), true);
  report('the gates never recorded are said', gatesFor(['uniform4fv'], index).missing.includes('gate-run.mjs'), true);
} finally { rmSync(work, { recursive: true, force: true }); }
console.log(bad ? `\ngate-gates-index: ${bad} FAILED` : '\nThe index names the gates that make a call, run a function or load a file.');
process.exit(bad ? 1 : 0);
