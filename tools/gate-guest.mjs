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
//   4. tests/sdl/alphablit.c (SDL 1.2's alpha blits) prints the same on both guests.
//   5. The X library keeps no address of the program's between calls (a host runs several processes), and SDL 1.2
//      hands its threads, waits and clock to a host that gives its own (tests/sdl/hostthreads.c).
//   3. The same output on the SCATTERED guest (makeScatteredGuest: views refused across a page and
//      handed as copies), and its views were asked for (a control that never fires proves nothing).
// RED CONTROLS, mutated in place and undone, each turning a claim red:
//   - a blit that changes its copy of the row and does not write it back (claim 4, the scattered guest only);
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
// SDL 1.2's memory is the guest's too; its callbacks (the mixer's hooks, the timers) are still M.icall: a host with
// threads runs them on its own (docs/ARCHITECTURE.md), so the lint lets that one through here.
const MEMORY_ONLY = ['src/env/sdl12.js', 'src/env/sdl12-audiocvt.js', 'src/env/sdlmixer.js', 'src/env/sdl2-image.js',
  'src/env/openal-sdl12.js', 'src/env/sdl2.js', 'src/env/sdl2-surface.js', 'src/env/sdl2gl.js',
  'src/env/gl.js', 'src/env/glu.js', 'src/env/glarb.js', 'src/env/glsl.js', 'src/env/gles.js'];
const DIRECT = /\bM\.u8\b|\bM\.mod\.dv\b|\bM\.mod\.cstr\b|\bM\.icall\b|(?<![\w.])dv\(\)|\bM\.mod\.u8\b/;

if (process.argv[2] === '--child') {
  const { buildTarget } = await import(pathToFileURL(join(ROOT, 'src', 'target.js')));
  const { makeScatteredGuest } = await import(pathToFileURL(join(ROOT, 'src', 'runtime', 'guest.js')));
  const scattered = process.argv[3] === 'scattered';
  let g = null;
  let stdout = '', kept = 0;
  for (const [name, env] of [['xifevent', ['stdio', 'x11']], ['glxnames', ['stdio', 'x11', 'gl', 'glx']]]) {
    const target = { name, dir: 'tests/x11', units: { list: [`${name}.c`] }, env, compile: { memory: 16 } };
    const { program } = buildTarget(target, { root: ROOT, envExtra: env.includes('gl') ? { gl: { backend: 'soft' } } : {},
      onProgram: (p) => { if (scattered) { const was = g?.counts; p.M.guest = g = makeScatteredGuest(p.M); if (was) g.counts.views += was.views; } } });
    // What the X library asks for and must give back: its predicate's event, 96 bytes, freed after each call.
    const { malloc, free } = program.M.guest, out = new Set();
    program.M.guest.malloc = (n) => { const p = malloc(n); if (n === 96) out.add(p); return p; };
    program.M.guest.free = (p) => { out.delete(p); free(p); };
    stdout += program.run([name]).stdout;
    kept += out.size;
  }
  // SDL 1.2's pixel paths: tests/sdl/alphablit.c, held to SDL 1.2.15 itself by gate-sdl12-alphablit.
  const { program } = buildTarget({ name: 'alphablit', dir: 'tests/sdl', units: { list: ['alphablit.c'] }, env: ['stdio', 'sdl12'], compile: { memory: 16 } },
    { root: ROOT, onProgram: (p) => { if (scattered) { const was = g.counts; p.M.guest = g = makeScatteredGuest(p.M); g.counts.views += was.views; } } });
  const sdl = program.run(['alphablit']).stdout;
  // SDL 2: its blits and conversions, its renderer, its event filter, each held to the real SDL 2 by gate-sdl2-*.
  let sdl2 = '';
  for (const name of ['surfaces', 'render', 'filter']) {
    const t = buildTarget({ name, dir: 'tests/sdl2', units: { list: [`${name}.c`] }, env: ['stdio', 'sdl2'], compile: { memory: 16 } },
      { root: ROOT, envExtra: { stdio: { files: {} } }, onProgram: (p) => { if (scattered) p.M.guest = makeScatteredGuest(p.M); } }).program;
    sdl2 += t.run([name]).stdout;
  }
  // OpenGL: what glGet* writes, and the pictures of the scenes that read the program most (gate-gl-scenes holds them to Mesa).
  let gl = '';
  for (const scene of ['gets', 'list-arrays', 'unpack-rows', 'array-types', 'vbo', 'evaluators', 'rect-forms', 'float-texture', 'immediate-forms', 'raster-text', 'mip-ln', 'lightmap']) {
    const unit = scene === 'gets' ? 'gets' : 'scenes';
    const { createHash } = await import('node:crypto');
    const onFrame = (_n, rgba, w, h) => { gl += ` ${w}x${h} ${new Set(new Uint32Array(Uint8Array.from(rgba).buffer)).size} colours ${createHash('sha1').update(rgba).digest('hex').slice(0, 12)}`; };
    const t = buildTarget({ name: `gl-${unit}`, dir: 'tests/gl', units: { list: [`${unit}.c`] }, env: ['stdio', 'gl', 'glut'], compile: { memory: 16, collect: true } },
      { root: ROOT, envExtra: { glut: { frames: [0], onFrame } }, onProgram: (p) => { if (scattered) p.M.guest = makeScatteredGuest(p.M); } }).program;
    gl += `\n${scene}`;
    const said = t.run([unit, scene]).stdout;        // the frame is drawn, and noted, inside
    gl += said;
  }
  // The three version structs, which a paged host is given as a Uint8Array like everything else.
  let versions = '';
  for (const [dir, unit, env] of [['tests/sdl', 'hostthreads.c', ['stdio', 'sdl12']], ['tests/sdl2', 'filter.c', ['stdio', 'sdl2']]]) {
    const { M } = buildTarget({ name: 'versions', dir, units: { list: [unit] }, env, compile: { memory: 16 } },
      { root: ROOT, envExtra: { stdio: { files: {} } }, onProgram: (p) => { if (scattered) p.M.guest = makeScatteredGuest(p.M); } }).program, at = M.rt.malloc(4);
    if (M.rt.SDL_GetVersion) { M.rt.SDL_GetVersion(at); versions += `2:${[...M.guest.copyIn(at, 3)]} `; }
    for (const name of ['SDL_Linked_Version', 'Mix_Linked_Version']) if (M.rt[name]) versions += `${name}:${[...M.guest.copyIn(M.rt[name](), 3)]} `;
  }
  // A host with threads answers its own names, with PRISM's functions at hand, and adds its entry points.
  let threads = '';
  for (const host of [null, (api, state, G) => ({ SDL_GetTicks: () => 4242, SDL_ThreadID: () => 9, SDL_Delay: () => {}, SDL_host_loop: () => typeof api.SDL_PollEvent + typeof G.callThen })]) {
    const t = buildTarget({ name: 'hostthreads', dir: 'tests/sdl', units: { list: ['hostthreads.c'] }, env: ['stdio', 'sdl12'], compile: { memory: 16 } },
      { root: ROOT, envExtra: { sdl12: { threads: host } } }).program;
    threads += t.run(['hostthreads']).stdout + `entries [${t.M.sdl.hostEntries}] ${t.M.rt.SDL_host_loop?.() ?? ''}\n`;
  }
  // Every byte a C string can hold comes back as the character of its own code.
  let bytes = 0;
  {
    const { M } = program, at = M.rt.malloc(256);
    M.guest.copyOut(at, Uint8Array.from({ length: 256 }, (_, i) => (i + 1) & 255));
    const s = M.guest.cstr(at);
    for (let i = 0; i < 255; i++) if (s.charCodeAt(i) === i + 1) bytes++;
  }
  // A second address space (another process, or the same after execve): what the first one was given is not its.
  let spaces = '';
  {
    const { M } = buildTarget({ name: 'spaces', dir: 'tests/sdl', units: { list: ['hostthreads.c'] }, env: ['stdio', 'sdl12', 'x11'], compile: { memory: 16 } }, { root: ROOT }).program;
    const A = {}, B = {};
    let now = A;
    M.guest.space = () => now;
    const look = () => [M.rt.SDL_GetKeyState(0), M.rt.SDL_Linked_Version(), M.rt.SDL_GetError()];
    M.rt.SDL_CreateThread(0, 0);          // it fails, which sets SDL_GetError's text
    const d = M.rt.XOpenDisplay(0), a = look();
    now = B;
    M.rt.SDL_CreateThread(0, 0);
    const none = M.x11.display(), b = look();
    now = A;
    spaces = `B has ${none ? 'a display' : 'no display'}, ${a.filter((p, i) => p === b[i]).length} shared; A again: display ${M.x11.display()?.d === d}, ${look().filter((p, i) => p === a[i]).length} of ${a.length}`;
  }
  process.stdout.write(JSON.stringify({ stdout, sdl, sdl2, gl, versions, bytes, spaces, kept, threads, counts: g?.counts ?? null }));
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
another display, its own string 1
`;
const THREADS = `wait 0, again 1, value 0
ticks own, thread 1
entries []${' '}
wait 0, again 1, value 0
ticks host, thread 9
entries [SDL_host_loop] functionfunction
`;

const lint = () => [...MIGRATED, ...MEMORY_ONLY].flatMap((f) => readFileSync(join(ROOT, f), 'utf8').split('\n').map((l) => (MEMORY_ONLY.includes(f) ? l.replace(/M\.icall/g, '') : l))
  .map((l, k) => [l, k + 1]).filter(([l]) => DIRECT.test(l.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, ''))).map(([, k]) => `${f}:${k}`));
const child = (mode) => {
  const r = spawnSync(process.execPath, ['--stack-size=7000', fileURLToPath(import.meta.url), '--child', mode], { encoding: 'utf8', maxBuffer: 1 << 24 });
  try { return JSON.parse(r.stdout); } catch { return { error: (r.stderr || `exit ${r.status}`).split('\n').filter(Boolean).slice(-2).join(' | ') }; }
};
const claims = () => {
  const hits = lint(), flat = child('flat'), sc = child('scattered');
  return [
    [hits.length === 0, `lint: no direct memory access in ${MIGRATED.length + MEMORY_ONLY.length} migrated modules${hits.length ? `: ${hits.slice(0, 4).join(' ')}` : ''}`],
    [flat.stdout === WANT, `xifevent on PRISM's guest: ${flat.error ?? JSON.stringify(flat.stdout).slice(0, 140)}`],
    [sc.stdout === WANT && sc.counts?.views > 0, `xifevent on the scattered guest, its views asked for: ${sc.error ?? `${sc.stdout === WANT ? 'same output' : JSON.stringify(sc.stdout).slice(0, 140)}, ${JSON.stringify(sc.counts)}`}`],
    [flat.kept === 0 && sc.kept === 0, `no address kept between calls: ${flat.kept} and ${sc.kept} predicate events not given back`],
    [flat.spaces === 'B has no display, 0 shared; A again: display true, 3 of 3', `each address space its own addresses: ${flat.spaces}`],
    [flat.sdl2?.length > 1000 && flat.sdl2 === sc.sdl2, `SDL 2's surfaces, renderer and events the same on both guests: ${flat.sdl2?.length ?? 0} and ${sc.sdl2?.length ?? 0} characters`],
    [flat.gl?.split('colours').length >= 12 && flat.gl === sc.gl, `OpenGL's state and ${(flat.gl?.split('colours').length ?? 1) - 1} scenes the same on both guests`],
    [/1,2,15.*1,2,12.*2:2,0,22/.test(flat.versions) && flat.versions === sc.versions, `SDL's versions on both guests: ${flat.versions}`],
    [flat.bytes === 255 && sc.bytes === 255, `a C string's bytes are its characters' codes: ${flat.bytes} and ${sc.bytes} of 255`],
    [flat.threads === THREADS, `SDL 1.2's threads and clock, PRISM's then a host's: ${flat.threads === THREADS ? 'as given' : JSON.stringify(flat.threads)}`],
    [flat.sdl?.length > 500 && flat.sdl === sc.sdl, `SDL 1.2's blits the same on both guests: ${flat.sdl?.length ?? 0} and ${sc.sdl?.length ?? 0} characters`],
  ];
};

let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
for (const [ok, what] of claims()) check(ok, what);

const MUT = [
  ['texels read through a view the guest may refuse', 'src/env/gl.js', 'const given = bytesAt(ptr, (h - 1)', 'const given = G.view(ptr, (h - 1)'],
  ['bytes written as a plain array', 'src/env/sdl12.js', 'Uint8Array.of(1, 2, 15)', '[1, 2, 15]'],
  ["an SDL 2 blit does not write its row back", 'src/env/sdl2-surface.js', '      if (!flat) G.copyOut(row, dst);\n', ''],
  ['C strings read as windows-1252', 'src/runtime/guest.js', 'return LATIN1.decode(', "return new TextDecoder('latin1').decode("],
  ['one record for every address space', 'src/runtime/guest.js', 'const now = G.space?.() ?? G;', 'const now = G;'],
  ['the predicate event is not given back', 'src/env/x11.js', '{ G.free(ev); return k(', '{ return k('],
  ['GLX strings shared by two displays', 'src/env/glx.js', 'xs().displayOf(d)?.glxNames ?? new Map()', '(s.names ??= new Map())'],
  ["the host's thread functions are ignored", 'src/env/sdl12.js', 'Object.assign(M.rt, api, own);', 'Object.assign(M.rt, api);'],
  ["a blit does not write its row back", 'src/env/sdl12.js', '      if (!flat) G.copyOut(dRow, dst);\n', ''],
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
