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
//    Each field's SIZE too: an int's 4, or a LONG's (x11-layout.js) pointer width.
// 1b. LP64. The same probe built by an amd64 gcc against Debian bookworm's headers (tools/oracle64,
//    image prism-oracle64) must print XLIB_LP64, every LONG 8 bytes; an amd64 program filling an XEvent
//    of each kind x11.js sends must leave the bytes x11-layout.js's eventOut makes from the i386 event,
//    and eventIn must give it back. Without the image this half is SKIPPED, loudly.
// 1c. THE OPTION. installX11 with layout 'lp64', called as a 64-bit program would: the Display and
//    Screen, XGetWindowAttributes, XQueryTree's 8-byte Windows, a KeyPress, XLookupString's KeySym and
//    glXChooseVisual's XVisualInfo read at bookworm's offsets from memory full of 0xaa.
// 2. CONTENTS. tests/x11/xlibabi.c, built by PRISM, reads the display through the real macros (copied
//    from 3.3's Xlib.h under an R_ prefix) beside the functions, calls through an XImage's table, does
//    the MIT-SHM round trip, takes keys as a host sends them, the host's pushed events and its wait(),
//    and GLX's visual and configuration. Its output must be WANT, line for line.
// Controls, each shown red: a table offset moved by 4 (the layout comparison finds it, and the probe
// reads the wrong field), an LP64 offset moved, a LONG left out, the events unconverted, the default
// layout read as LP64, the 'scan' keycodes, MIT-SHM not offered.
import { join, dirname } from 'node:path';
import { existsSync, cpSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { XLIB_I386, XLIB_LP64, LONG, SIZES, layoutOf } from '../src/env/x11-layout.js';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { envHeaders } from '../src/env/registry.js';
import { installStdio } from '../src/env/stdio.js';
import { buildTarget } from '../src/target.js';
import { Module } from '../src/link/module.js';
import { makeMachine } from '../src/runtime/runtime.js';
import { installX11 } from '../src/env/x11.js';
import { installGlx } from '../src/env/glx.js';
import { installGL } from '../src/env/gl.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(66)} ${detail}`); };

// ---- 1. layout
const TYPE = { display: '_XPrivDisplay', screen: 'Screen *', visual: 'Visual *', depth: 'Depth *', screenFormat: 'ScreenFormat *',
  image: 'XImage *', visualInfo: 'XVisualInfo *', windowAttributes: 'XWindowAttributes *', setWindowAttributes: 'XSetWindowAttributes *',
  windowChanges: 'XWindowChanges *', color: 'XColor *', shmSegmentInfo: 'XShmSegmentInfo *', shmCompletionEvent: 'XShmCompletionEvent *',
  event: 'XEvent *' };
/*
 * Every field's offset and its size: the size is an int's 4 bytes, a LONG's word (4 or 8), or what SIZES
 * says -- so a field LONG forgets, which x11-layout.js would then write as 4 bytes on x86-64, is found.
 */
const fieldSize = (s, f, word) => (s === 'event' && f === 'xclient.data' ? 5 * word : SIZES[`${s}.${f}`] ?? (LONG[s].includes(f) ? word : 4));
const table = (t, word, long = LONG) => Object.entries(t).flatMap(([s, fields]) => Object.entries(fields).flatMap(([f, v]) => f === 'size'
  ? [[`${s}.size`, v]]
  : [[`${s}.${f}`, v], [`${s}.${f}#size`, s === 'event' && f === 'xclient.data' ? 5 * word : SIZES[`${s}.${f}`] ?? (long[s].includes(f) ? word : 4)]]));
const PROBE = `#include <stdio.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XShm.h>
int main(void) {
${Object.entries(XLIB_I386).flatMap(([s, fields]) => Object.keys(fields).map((f) => f === 'size'
    ? `  printf("${s}.size = %u\\n", (unsigned)sizeof(*(${TYPE[s]})0));`
    : `  printf("${s}.${f} = %u\\n", (unsigned)(unsigned long)&((${TYPE[s]})0)->${f});
  printf("${s}.${f}#size = %u\\n", (unsigned)sizeof(((${TYPE[s]})0)->${f}));`)).join('\n')}
  return 0;
}
`;
const parse = (out) => new Map(out.trim().split('\n').map((l) => l.split(' = ')).map(([k, v]) => [k, Number(v)]));
const differences = (got, want) => want.filter(([k, v]) => got.get(k) !== v);
const fields = (t) => Object.values(t).reduce((n, f) => n + Object.keys(f).length - 1, 0);

function prismLayout() {
  const prog = compileProgram([{ file: 'probe.c', source: PROBE }], { resolve: builtinHeaderResolver(envHeaders(['x11'])), memory: 16 * 1024 * 1024 });
  const out = [];
  prog.M.write = (s) => out.push(s);
  installStdio(prog.M, { files: {} });
  prog.run(['probe']);
  return parse(out.join(''));
}

const want = table(XLIB_I386, 4);
const prism = prismLayout();
const pd = differences(prism, want);
report(!pd.length, "PRISM's <X11/Xlib.h> lays the structures out as x11.js writes them", `${want.length - pd.length} of ${want.length} offsets and sizes`);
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
    report(!rd.length, "x11.js's table is XFree86 3.3's i386 layout (gcc against its headers)", `${want.length - rd.length} of ${want.length} offsets and sizes`);
    for (const [k, v] of rd) console.log(`       ${k}: table ${v}, XFree86 3.3 ${real.get(k)}`);
    const mutated = want.map(([k, v]) => [k, k === 'screen.root' ? v + 4 : v]);
    report(differences(real, mutated).length === 1, 'control: the comparison finds screen.root moved by 4', '');
  }
} else {
  console.log(' SKIP  the layout against XFree86 3.3\'s own headers: none staged (xlib6-dev 3.3\'s /usr/X11R6/include)');
  console.log('       give them with --xinclude=<dir holding X11/> or PRISM_XFREE86_INCLUDE');
}

/*
 * 1b. LP64. The same probe built by an amd64 gcc against Debian bookworm's headers (tools/oracle64,
 * `docker build --platform linux/amd64 -t prism-oracle64 tools/oracle64`) must print XLIB_LP64, with
 * every LONG 8 bytes; and an amd64 program that fills an XEvent of each kind x11.js sends, field by
 * field, must leave the bytes layoutOf('lp64').eventOut makes from the same i386 event -- and eventIn
 * must give that i386 event back.
 */
const lp64Dir = join(ROOT, '.oracle', 'x11lp64');
const ARMS = { 2: 'xkey', 4: 'xbutton', 6: 'xmotion', 7: 'xcrossing', 9: 'xfocus', 11: 'xkeymap', 12: 'xexpose', 16: 'xcreatewindow',
  17: 'xdestroywindow', 18: 'xunmap', 19: 'xmap', 21: 'xreparent', 22: 'xconfigure', 28: 'xproperty', 31: 'xselection', 33: 'xclient',
  34: 'xmapping' };
const armFields = (arm) => Object.keys(XLIB_I386.event).filter((k) => k.startsWith(`${arm}.`) || k.startsWith('xany.'));
// The value each field gets: distinct, and small enough for a char; data.l[4] negative, which a long must carry sign-extended.
const valueOf = (type, j) => ((type << 4) + j + 1) & 0x7f;
const EVENTS = `#include <stdio.h>
#include <string.h>
#include <X11/Xlib.h>
static void dump(XEvent *e) { const unsigned char *b = (const unsigned char *)e; for (unsigned i = 0; i < sizeof *e; i++) printf("%02x", b[i]); printf("\\n"); }
int main(void) {
  XEvent e;
${Object.entries(ARMS).map(([type, arm]) => `  memset(&e, 0, sizeof e);
${armFields(arm).map((k, j) => k === 'xany.type' ? `  e.type = ${type};`
    : k === 'xkeymap.key_vector' ? `  for (int i = 0; i < 32; i++) e.xkeymap.key_vector[i] = (char)(i * 7 + 1);`
    : k === 'xclient.data' ? `  for (int i = 0; i < 5; i++) e.xclient.data.l[i] = i == 4 ? -2 : ${valueOf(+type, j)} + i;`
    : k === 'xclient.format' ? '  e.xclient.format = 32;'
    : `  e.${k} = ${valueOf(+type, j)};`).join('\n')}
  dump(&e);`).join('\n')}
  return 0;
}
`;
// The same events as x11.js keeps them: i386, 96 bytes.
function i386Events() {
  return Object.entries(ARMS).map(([type, arm]) => {
    const raw = new Uint8Array(96), v = new DataView(raw.buffer);
    armFields(arm).forEach((k, j) => {
      const at = XLIB_I386.event[k], x = valueOf(+type, j);
      if (k === 'xany.type') v.setInt32(at, +type, true);
      else if (k === 'xkeymap.key_vector') for (let i = 0; i < 32; i++) raw[at + i] = (i * 7 + 1) & 0xff;
      else if (k === 'xclient.data') for (let i = 0; i < 5; i++) v.setInt32(at + 4 * i, i === 4 ? -2 : x + i, true);
      else if (k === 'xclient.format') v.setInt32(at, 32, true);
      else if (k === 'xmotion.is_hint') raw[at] = x;
      else v.setInt32(at, x, true);
    });
    return raw;
  });
}
const hex = (b) => Buffer.from(b).toString('hex');
const docker64 = (cmd) => spawnSync('docker', ['run', '--rm', '--platform', 'linux/amd64', '-v', `${lp64Dir}:/work`, '-w', '/work', 'prism-oracle64', 'sh', '-c', cmd], { encoding: 'utf8' });
if (spawnSync('docker', ['image', 'inspect', 'prism-oracle64'], { stdio: 'ignore' }).status !== 0) {
  console.log(' SKIP  the LP64 layout: no prism-oracle64 image (docker build --platform linux/amd64 -t prism-oracle64 tools/oracle64)');
} else {
  mkdirSync(lp64Dir, { recursive: true });
  writeFileSync(join(lp64Dir, 'probe.c'), PROBE);
  writeFileSync(join(lp64Dir, 'events.c'), EVENTS);
  const r = docker64('gcc -w probe.c -o probe64 && ./probe64 && gcc -std=gnu99 -w events.c -o events64 && ./events64 >events.txt');
  if (r.status !== 0) report(false, 'the amd64 oracle builds the probes against bookworm\'s headers', (r.stderr || r.stdout).split('\n')[0]);
  else {
    const want64 = table(XLIB_LP64, 8), real = parse(r.stdout), rd = differences(real, want64);
    report(!rd.length, "XLIB_LP64 is bookworm's x86-64 layout (amd64 gcc against its headers)", `${want64.length - rd.length} of ${want64.length} offsets and sizes (${fields(XLIB_LP64)} fields)`);
    for (const [k, v] of rd) console.log(`       ${k}: table ${v}, bookworm amd64 ${real.get(k)}`);
    const moved = want64.map(([k, v]) => [k, k === 'event.xkey.keycode' ? v + 4 : v]);
    report(differences(real, moved).length === 1, 'control: the comparison finds xkey.keycode moved by 4', '');
    const shortLong = { ...LONG, event: LONG.event.filter((f) => f !== 'xconfigure.above') };
    report(differences(real, table(XLIB_LP64, 8, shortLong)).length === 1, 'control: a LONG left out (xconfigure.above) is found by its size', '');

    const gcc = readFileSync(join(lp64Dir, 'events.txt'), 'utf8').trim().split('\n');
    const ours = i386Events(), ly = layoutOf('lp64');
    const out = ours.map((e) => hex(ly.eventOut(e))), back = gcc.map((h, i) => hex(ly.eventIn(Buffer.from(h, 'hex'))) === hex(ours[i]));
    const agree = out.filter((h, i) => h === gcc[i]).length;
    report(agree === gcc.length, 'eventOut lays each kind of event out as gcc does on x86-64', `${agree} of ${gcc.length} kinds`);
    for (let i = 0; i < gcc.length; i++) if (out[i] !== gcc[i]) console.log(`       type ${Object.keys(ARMS)[i]}\n         ours: ${out[i]}\n         gcc : ${gcc[i]}`);
    report(back.every(Boolean), 'eventIn gives the i386 event back from gcc\'s bytes', `${back.filter(Boolean).length} of ${gcc.length} kinds`);
    const flat = ours.map((e) => hex(layoutOf('i386').eventOut(e)).padEnd(384, '0'));
    report(flat.filter((h, i) => h === gcc[i]).length === 0, 'control: the i386 events, unconverted, are told apart', '');
  }
}

/*
 * 1c. THE OPTION. x11.js with `layout: 'lp64'`, called as an x86-64 program would call it: the
 * Display and Screen it builds read at bookworm's offsets, a window's attributes, XQueryTree's array
 * of 8-byte Windows, and a KeyPress delivered as a 192-byte XEvent -- into memory full of 0xaa, so a
 * LONG's upper half left unwritten shows. Its control is the default layout, which must fail them.
 */
function lp64Host(layout) {
  const M = makeMachine(new Module({ memory: 8 * 1024 * 1024 }));
  installStdio(M, {});
  installX11(M, { layout, windowManager: false });
  installGL(M, { backend: 'soft' });
  installGlx(M);
  const L = XLIB_LP64, dv = () => M.mod.dv, u32 = (a) => dv().getUint32(a, true), hi = (a) => dv().getUint32(a + 4, true);
  const junk = (n) => { const p = M.rt.malloc(n); M.u8.fill(0xaa, p, p + n); return p; };
  const fails = [];
  let checked = 0;
  const expect = (what, got, want) => { checked++; if (got !== want) fails.push(`${what} ${got} (want ${want})`); };
  const d = M.rt.XOpenDisplay(0), s = u32(d + L.display.screens), root = M.rt.XDefaultRootWindow(d);
  expect('Display.default_screen', dv().getInt32(d + L.display.default_screen, true), 0);
  expect('Display.screens -> Screen.display', u32(s + L.screen.display), d);
  expect('Screen.root', u32(s + L.screen.root), root);
  expect('Screen.width', dv().getInt32(s + L.screen.width, true), 640);
  expect('Visual.class of root_visual', dv().getInt32(u32(s + L.screen.root_visual) + L.visual.class, true), 3);
  const w = M.rt.XCreateSimpleWindow(d, root, 10, 20, 100, 50, 0, 0, 0);
  M.rt.XSelectInput(d, w, 1 /* KeyPressMask */ | (1 << 17) /* StructureNotifyMask */);
  M.rt.XMapWindow(d, w);
  const a = junk(L.windowAttributes.size);
  M.rt.XGetWindowAttributes(d, w, a);
  expect('XWindowAttributes.width', dv().getInt32(a + L.windowAttributes.width, true), 100);
  expect('XWindowAttributes.root', u32(a + L.windowAttributes.root) + ':' + hi(a + L.windowAttributes.root), `${root}:0`);
  expect('XWindowAttributes.map_state', dv().getInt32(a + L.windowAttributes.map_state, true), 2);
  expect('XWindowAttributes.your_event_mask', u32(a + L.windowAttributes.your_event_mask) + ':' + hi(a + L.windowAttributes.your_event_mask), `${1 | (1 << 17)}:0`);
  const out = junk(32), kids = junk(8), n = junk(4);
  M.rt.XQueryTree(d, root, out, out + 8, kids, n);
  const arr = u32(kids);
  expect('XQueryTree children[0]', `${u32(arr)}:${hi(arr)}`, `${w}:0`);
  const ev = junk(L.event.size);
  for (;;) { M.rt.XNextEvent(d, ev); if (dv().getInt32(ev, true) !== 19 /* MapNotify */) break; }
  // nothing else is queued once the map's events are taken but the Expose (no Exposure selected), so fake a key
  M.rt.XTestFakeMotionEvent(d, 0, 20, 30, 0);
  M.rt.XTestFakeKeyEvent(d, 38, 1, 0);
  M.rt.XNextEvent(d, ev);
  expect('KeyPress.type', dv().getInt32(ev + L.event['xany.type'], true), 2);
  expect('KeyPress.window', `${u32(ev + L.event['xany.window'])}:${hi(ev + L.event['xany.window'])}`, `${w}:0`);
  expect('KeyPress.keycode', dv().getInt32(ev + L.event['xkey.keycode'], true), 38);
  expect('KeyPress.x', dv().getInt32(ev + L.event['xkey.x'], true), 10);
  const ks = junk(8);
  M.rt.XLookupString(ev, junk(8), 8, ks, 0);
  expect('XLookupString keysym', `${u32(ks)}:${hi(ks)}`, '97:0');   // 'a'
  const attribs = M.rt.malloc(8);
  dv().setInt32(attribs, 4 /* GLX_RGBA */, true); dv().setInt32(attribs + 4, 0, true);
  const vi = M.rt.glXChooseVisual(d, 0, attribs);
  expect('glXChooseVisual depth, class', `${dv().getInt32(vi + L.visualInfo.depth, true)} ${dv().getInt32(vi + L.visualInfo.class, true)}`, '24 4');
  expect('glXChooseVisual visual', u32(vi + L.visualInfo.visual), u32(u32(s + L.screen.depths) + L.depth.size + L.depth.visuals));
  return { fails, checked };
}
{
  const { fails, checked } = lp64Host('lp64');
  report(!fails.length, "layout 'lp64': display, attributes, XQueryTree, KeyPress, KeySym, GLX visual", fails.length ? fails[0] : `${checked} of ${checked} fields`);
  for (const f of fails.slice(1)) console.log(`       ${f}`);
  const control = lp64Host('i386');
  report(control.fails.length > 0, 'control: the default layout fails the same reads', `${control.fails.length} of ${control.checked} wrong`);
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
