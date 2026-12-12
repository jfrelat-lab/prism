// gate-guest.mjs — the environment modules moved onto the guest interface (src/runtime/guest.js,
// docs/ARCHITECTURE.md "Environment modules written once") keep to it, so MIRAGE can run them unchanged.
//
//   node --stack-size=7000 tools/gate-guest.mjs
//
// THE CLAIMS
//   1. LINT: the migrated modules touch the program's memory only through the guest -- none of M.u8,
//      M.mod.dv / dv(), M.mod.cstr, M.icall remains in them.
//   2. tests/x11/xifevent.c (XIfEvent, XCheckIfEvent, XPeekIfEvent: a C predicate the X library calls
//      back, the guest's callThen) prints what Xlib's IfEvent.c, ChkIfEv.c and PeekIfEv.c do: each
//      event shown to the predicate once, in queue order, the first it accepts taken (or copied).
//      After it: VidMode's gamma ramp and X Input's refusal with env x11 alone, and glxnames.c, GLX's strings.
//   3. The same output on the SCATTERED guest (makeScatteredGuest: views refused across a page and
//      handed as copies), and its views were asked for (a control that never fires proves nothing).
// RED CONTROLS, mutated in place and undone, each turning a claim red:
//   - a gamma ramp set and not kept (claim 2);
//   - a direct M.u8 read put back in x11.js (claim 1);
//   - the XCheckIfEvent rescan of events the predicate has seen (claim 2);
//   - XCheckIfEvent writing its event through a view instead of copyOut (claim 3: the scattered guest's
//     view is a copy, so the write is lost there and only there).
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATED = ['src/env/x11.js', 'src/env/x11-draw.js', 'src/env/x11-layout.js', 'src/env/x11-windows.js', 'src/env/glx.js'];
const DIRECT = /\bM\.u8\b|\bM\.mod\.dv\b|\bM\.mod\.cstr\b|\bM\.icall\b|(?<![\w.])dv\(\)|\bM\.mod\.u8\b/;

if (process.argv[2] === '--child') {
  const { buildTarget } = await import(pathToFileURL(join(ROOT, 'src', 'target.js')));
  const { makeScatteredGuest } = await import(pathToFileURL(join(ROOT, 'src', 'runtime', 'guest.js')));
  const scattered = process.argv[3] === 'scattered';
  let g = null;
  let stdout = '';
  for (const [name, env] of [['xifevent', ['stdio', 'x11']], ['glxnames', ['stdio', 'x11', 'gl', 'glx']]]) {
    const target = { name, dir: 'tests/x11', units: { list: [`${name}.c`] }, env, compile: { memory: 16 } };
    const { program } = buildTarget(target, { root: ROOT, envExtra: env.includes('gl') ? { gl: { backend: 'soft' } } : {},
      onProgram: (p) => { if (scattered) { const was = g?.counts; p.M.guest = g = makeScatteredGuest(p.M); if (was) g.counts.views += was.views; } } });
    stdout += program.run([name]).stdout;
  }
  process.stdout.write(JSON.stringify({ stdout, counts: g?.counts ?? null }));
  process.exit(0);
}

const WANT = `check 20: 1 keycode 20, predicate shown 10 20 (2 calls)
queued 2
peek 30: 0 keycode 30, predicate shown 10 30 (2 calls)
queued 2
if 30: 0 keycode 30, predicate shown 10 30 (2 calls)
queued 1
check 99: 0 keycode -1, predicate shown 10 (1 call)
if 10: 0 keycode 10, predicate shown 10 (1 call)
queued 0
pixels 040800 7c001f 50781b
ramp 256: 257 32896 65535, set 20000, modes 0
xinput 1: 0 0, state 0
client 1.1, server 1.1, extensions [] [], unknown 0
same string 1, glBegin 1, glNope 0
`;

const lint = () => MIGRATED.flatMap((f) => readFileSync(join(ROOT, f), 'utf8').split('\n')
  .map((l, k) => [l, k + 1]).filter(([l]) => DIRECT.test(l.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, ''))).map(([, k]) => `${f}:${k}`));
const child = (mode) => {
  const r = spawnSync(process.execPath, ['--stack-size=7000', fileURLToPath(import.meta.url), '--child', mode], { encoding: 'utf8', maxBuffer: 1 << 24 });
  try { return JSON.parse(r.stdout); } catch { return { error: (r.stderr || `exit ${r.status}`).split('\n').filter(Boolean).slice(-2).join(' | ') }; }
};
const claims = () => {
  const hits = lint(), flat = child('flat'), sc = child('scattered');
  return [
    [hits.length === 0, `lint: no direct memory access in ${MIGRATED.length} migrated modules${hits.length ? `: ${hits.slice(0, 4).join(' ')}` : ''}`],
    [flat.stdout === WANT, `xifevent on PRISM's guest: ${flat.error ?? JSON.stringify(flat.stdout).slice(0, 140)}`],
    [sc.stdout === WANT && sc.counts?.views > 0, `xifevent on the scattered guest, its views asked for: ${sc.error ?? `${sc.stdout === WANT ? 'same output' : JSON.stringify(sc.stdout).slice(0, 140)}, ${JSON.stringify(sc.counts)}`}`],
  ];
};

let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
for (const [ok, what] of claims()) check(ok, what);

const MUT = [
  ['the gamma ramp set is not kept', 'src/env/x11.js', 'gammaRamp()[c][i] = G.get16(p + 2 * i);', 'G.get16(p + 2 * i);'],
  ['a direct M.u8 read in x11.js', 'src/env/x11.js', "else G.set8(at, pixel & 0xff);", "else M.u8[at] = pixel & 0xff;"],
  ['XCheckIfEvent shows seen events again', 'src/env/x11.js', 'return findIf(d, fn, arg, take, seen);', 'return findIf(d, fn, arg, take);'],
  ['XCheckIfEvent writes its event through a view', 'src/env/x11.js', '      G.copyOut(ev, LY.eventOut(queue.splice(i, 1)[0]));\n      syncQlen();\n      return 1;',
    '      { const o = LY.eventOut(queue.splice(i, 1)[0]); (G.view(ev, o.length) ?? G.copyIn(ev, o.length)).set(o); }\n      syncQlen();\n      return 1;'],
];
if (!bad) for (const [name, rel, from, to] of MUT) {
  const file = join(ROOT, rel), text = readFileSync(file, 'utf8');
  if (!text.includes(from)) { check(false, `control ${name}: the pattern is gone`); continue; }
  try {
    writeFileSync(file, text.replace(from, to));
    const red = claims().filter(([ok]) => !ok).map(([, w]) => w.split(':')[0]);
    check(red.length > 0, `control: ${name} -- ${red.length ? `red: ${red.join('; ')}` : 'went UNNOTICED'}`);
  } finally { writeFileSync(file, text); }
}
console.log(bad ? `\ngate-guest: ${bad} FAILED` : '\ngate-guest: the migrated modules keep to the guest interface, and the controls turn red');
process.exit(bad ? 1 : 0);
