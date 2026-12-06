// gate-x11-abi.mjs — what an X client reads WITHOUT calling Xlib, as XFree86 3.3's Xlib lays it out.
//
//   node tools/gate-x11-abi.mjs [--xinclude=<dir holding X11/Xlib.h>]
//
// src/env/x11.js builds, at XOpenDisplay, the Display, Screen, Visuals, Depths and ScreenFormats a
// binary linked against the real Xlib reads through its macros, and makes each XImage Xlib's 88 bytes
// with the function table XDestroyImage/XGetPixel/XPutPixel call through. MIRAGE runs such binaries on
// this file (X DOOM, Quake II's ref_softx and ref_glx), so the offsets are an ABI, and an ABI gets a gate.
//
// 1. LAYOUT. One probe prints the offset of every field in x11.js's XLIB_I386 table (and each
//    structure's size); a real i386 gcc builds it against XFree86 3.3's own headers (xlib6-dev 3.3,
//    not shipped here: --xinclude, PRISM_XFREE86_INCLUDE, or .oracle/x11abi/include), PRISM against its
//    own <X11/Xlib.h>. Both must equal the table. Without the headers this half is SKIPPED, loudly.
// 2. CONTENTS. tests/x11/xlibabi.c, built by PRISM, reads the display through the real macros (copied
//    from 3.3's Xlib.h under an R_ prefix) beside the functions, calls through an XImage's table, does
//    the MIT-SHM round trip, takes keys as a host sends them, the host's pushed events and its wait(),
//    and GLX's visual and configuration. Its output must be WANT, line for line.
// Controls, each shown red: a table offset moved by 4 (the layout comparison finds it, and the probe
// reads the wrong field), the 'scan' keycodes, MIT-SHM not offered.
import { join, dirname } from 'node:path';
import { existsSync, cpSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { XLIB_I386 } from '../src/env/x11.js';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { envHeaders } from '../src/env/registry.js';
import { installStdio } from '../src/env/stdio.js';
import { buildTarget } from '../src/target.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(66)} ${detail}`); };

// ---- 1. layout
const TYPE = { display: '_XPrivDisplay', screen: 'Screen *', visual: 'Visual *', depth: 'Depth *', screenFormat: 'ScreenFormat *',
  image: 'XImage *', visualInfo: 'XVisualInfo *', windowAttributes: 'XWindowAttributes *', shmSegmentInfo: 'XShmSegmentInfo *',
  shmCompletionEvent: 'XShmCompletionEvent *' };
const table = (t) => Object.entries(t).flatMap(([s, fields]) => Object.entries(fields).map(([f, v]) => [`${s}.${f}`, v]));
const PROBE = `#include <stdio.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XShm.h>
int main(void) {
${Object.entries(XLIB_I386).flatMap(([s, fields]) => Object.keys(fields).map((f) => f === 'size'
    ? `  printf("${s}.size = %u\\n", (unsigned)sizeof(*(${TYPE[s]})0));`
    : `  printf("${s}.${f} = %u\\n", (unsigned)(unsigned long)&((${TYPE[s]})0)->${f});`)).join('\n')}
  return 0;
}
`;
const parse = (out) => new Map(out.trim().split('\n').map((l) => l.split(' = ')).map(([k, v]) => [k, Number(v)]));
const differences = (got, want) => want.filter(([k, v]) => got.get(k) !== v);

function prismLayout() {
  const prog = compileProgram([{ file: 'probe.c', source: PROBE }], { resolve: builtinHeaderResolver(envHeaders(['x11'])), memory: 16 * 1024 * 1024 });
  const out = [];
  prog.M.write = (s) => out.push(s);
  installStdio(prog.M, { files: {} });
  prog.run(['probe']);
  return parse(out.join(''));
}

const want = table(XLIB_I386);
const prism = prismLayout();
const pd = differences(prism, want);
report(!pd.length, "PRISM's <X11/Xlib.h> lays the structures out as x11.js writes them", `${want.length - pd.length} of ${want.length} offsets`);
for (const [k, v] of pd) console.log(`       ${k}: table ${v}, PRISM ${prism.get(k)}`);

const given = arg('xinclude') ?? process.env.PRISM_XFREE86_INCLUDE;
const staged = join(ROOT, '.oracle', 'x11abi', 'include');
if (given && existsSync(join(given, 'X11', 'Xlib.h'))) { mkdirSync(staged, { recursive: true }); cpSync(join(given, 'X11'), join(staged, 'X11'), { recursive: true }); }
if (existsSync(join(staged, 'X11', 'Xlib.h'))) {
  const { compileRun, version } = await import('./oracle.mjs');
  console.log(`       oracle: ${version().split('\n')[0]}, XFree86 3.3's headers from .oracle/x11abi/include`);
  const r = compileRun(PROBE, { extra: '-I/work/x11abi/include' });
  if (r.code !== 0) report(false, 'the oracle builds the probe against XFree86 3.3\'s headers', (r.stderr || r.stdout).split('\n')[0]);
  else {
    const real = parse(r.stdout), rd = differences(real, want);
    report(!rd.length, "x11.js's table is XFree86 3.3's i386 layout (gcc against its headers)", `${want.length - rd.length} of ${want.length} offsets`);
    for (const [k, v] of rd) console.log(`       ${k}: table ${v}, XFree86 3.3 ${real.get(k)}`);
    const mutated = want.map(([k, v]) => [k, k === 'screen.root' ? v + 4 : v]);
    report(differences(real, mutated).length === 1, 'control: the comparison finds screen.root moved by 4', '');
  }
} else {
  console.log(' SKIP  the layout against XFree86 3.3\'s own headers: none staged (xlib6-dev 3.3\'s /usr/X11R6/include)');
  console.log('       give them with --xinclude=<dir holding X11/> or PRISM_XFREE86_INCLUDE');
}

// ---- 2. contents
const WANT = `ConnectionNumber 1000 = call
DefaultScreen 0 ScreenCount 1
RootWindow = call
ScreenOfDisplay = call
DisplayWidth 640 x 480 = call
WidthOfScreen 640 HeightOfScreen 480
BlackPixel 0x0 WhitePixel 0xffffff = call
DefaultColormap = call DefaultGC = call
DefaultVisual = call id 1 class 3 bits_per_rgb 8 map_entries 256
DisplayPlanes 8 DisplayCells 256
Protocol 11.0 release 3300 name :0
BitmapUnit 32 BitmapPad 32 ImageByteOrder 0 keycodes 8..134 QLength 0
depth 8: 1 visual(s), id 1 class 3 masks 000000 000000 000000
depth 24: 1 visual(s), id 2 class 4 masks ff0000 00ff00 0000ff
format depth 8 bpp 8 pad 32
format depth 24 bpp 32 pad 32
Screen.display = the Display
XMatchVisualInfo 1: visual = DefaultVisual, id 1 = visual's 1
XGetVisualInfo 1: visual = DefaultVisual, depth 8 class 3
XVisualIDFromVisual 1
sizeof(XImage) 88
8-bit: put through f landed, get through f 0x5a, XGetPixel 0x5a, unit 32 pad 8 order 0
sub image 4x3 bpl 4 pixel 0x5a
24-bit: get through f 0x123456, bpp 32 unit 32 masks ff0000 00ff00 0000ff
MIT-SHM 1.1 pixmaps 0, event base 65, format 2
XQueryExtension MIT-SHM 1 major 129 event 65 error 128
shm image bpl 8 obdata = info, segment named yes
QLength after the put 1
ShmCompletion: drawable = window major 129 minor 3 shmseg = info offset 8
keys: key press keycode 9 keysym 0xff1b
keys: key press keycode 98 keysym 0xff52
keys: key press keycode 80 keysym 0xff97
keys: key release keycode 80 keysym 0xff97
XKeysymToKeycode Escape 9 Up 98 KP_8-or-Up keycode 80 is 0xff97, keycode 98 is 0xff52
keymap: 9 1 98 1
XNextEvent with nothing queued: 77
pushed: client message 2
pushed: client message 3
after a wait that pushed: type 33 message 4
glXChooseVisual: depth 24 class 4 id 2, visual id 2 class 4 masks ff0000 00ff00 0000ff
glXQueryExtension 1 glXQueryVersion 1 1.1
glXGetConfig DEPTH_SIZE 0 = 24, RGBA 1, DOUBLEBUFFER 1, an unknown attribute 2
`;

function contents({ keycodes = 'xfree86', shm = true } = {}) {
  // Escape, the Up arrow (an E0 key), then keypad 8 (the same scan code, no prefix) pressed and released.
  const keys = [{ scan: 1, down: true }, { scan: 72, extended: true, down: true }, { scan: 72, down: true }, { scan: 72, down: false }];
  let state = null, waits = 0;
  const clientMessage = (n) => {
    const b = new Uint8Array(96), v = new DataView(b.buffer);
    v.setInt32(0, 33, true); v.setInt32(24, 32, true); v.setInt32(28, n, true);   // type, format, data.l[0]
    return b;
  };
  // The host's wait: first a token for XNextEvent to return (two events pushed meanwhile), then "look again".
  const wait = () => {
    waits++;
    if (waits === 1) { state.push(clientMessage(2)); state.push(clientMessage(3)); return 77; }
    state.push(clientMessage(4));
    return true;
  };
  const target = { name: 'xlibabi', dir: 'tests/x11', units: { list: ['xlibabi.c'] }, env: ['stdio', 'x11', 'gl', 'glx'], compile: { memory: 16 } };
  const { program } = buildTarget(target, { root: ROOT, envExtra: {
    x11: { keyboard: { pending: () => keys.length, next: () => keys.shift() ?? null }, shm, wait, keycodes },
    gl: { backend: 'soft' },
  } });
  state = program.M.x11;
  return program.run(['xlibabi']).stdout;
}
const lines = (s) => s.split('\n');
const run = (opts) => { try { return contents(opts); } catch (e) { return `PRISM: ${e.message.split('\n')[0]}`; } };
const got = run();
const a = lines(WANT), b = lines(got);
report(got === WANT, 'the macros, the image table, MIT-SHM, keys, push/wait and GLX', `${a.filter((l, k) => l === b[k]).length} of ${a.length} lines`);
if (got !== WANT) for (let k = 0; k < Math.max(a.length, b.length); k++) if (a[k] !== b[k]) console.log(`       line ${k + 1}\n         got : ${JSON.stringify(b[k])}\n         want: ${JSON.stringify(a[k])}`);

// ---- controls
const differ = (out) => lines(out).filter((l, k) => l !== a[k]).length;
const saved = XLIB_I386.screen.root;
XLIB_I386.screen.root += 4;
const moved = run();
XLIB_I386.screen.root = saved;
report(moved !== WANT, 'control: x11.js writing Screen.root 4 bytes off is read wrong', `${differ(moved)} line(s) differ`);
const scan = run({ keycodes: 'scan' });
report(scan !== WANT, "control: the 'scan' keycodes are told apart", `${differ(scan)} line(s) differ`);
const noShm = run({ shm: false });
report(noShm !== WANT && noShm.includes('MIT-SHM absent'), 'control: MIT-SHM not offered is told apart', `${differ(noShm)} line(s) differ`);

if (bad) { console.log(`\n${bad} check(s) failed.`); process.exit(1); }
console.log("\nWhat an X client reads without calling is laid out and filled as XFree86 3.3's Xlib leaves it.");
