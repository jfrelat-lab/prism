// gate-x11-events.mjs — what an X server sends a client, against a real Xlib on a real server.
//
//   node tools/gate-x11-events.mjs [--no-oracle]
//
// tests/x11/xevents.c builds a window tree, selects events on it, drives the pointer and the keyboard
// with XTEST and prints every event it gets, with windows named and without times; then the queue
// searches, XQueryTree, XTranslateCoordinates, XQueryPointer, XQueryKeymap and XLookupString.
//
// 1. ORACLE. The real libX11 and libXtst, against Xvfb, in the oracle container (tools/oracle.mjs):
//    its output, less two things, must be tests/x11/xevents.want. The two:
//      - MappingNotify: Xvfb's XTEST sends one when a fake key needs the keymap changed; XFree86 3.3,
//        whose keymap holds every key the program presses, has nothing to say.
//      - XLookupString under Shift+Lock: bookworm's libX11 is built with XKB, and XKB lets Shift cancel
//        Caps Lock ("a"); the classic _XTranslateKey of XFree86 3.3's Xlib, the one these binaries were
//        linked against, takes the shifted symbol and then upper-cases it for Lock ("A"). The want file
//        holds the classic answer.
//    Without the container this half is SKIPPED, loudly.
// 2. PRISM. The same program built by PRISM, with no window manager (windowManager:false, as the Xvfb
//    runs), must print xevents.want line for line.
// 3. KEYCODES. Keys sent as a PC keyboard sends them, E0 prefix included, must reach the client at
//    XFree86's keycodes (xkb/keycodes/xfree86: <UP> = 98, <PRSC> = 111, <KPMU> = 63) with XFree86
//    3.3's keysyms.
// 4. XLIB. Three things Xlib does around the server, which MIRAGE's ico, xmodmap and xev showed: an
//    XCheck*Event with nothing queued flushes the output; XKeysymToString's names live in each
//    display's storage; the pointer starts where the host has it, with no MotionNotify for it.
// Controls, each shown red: do_not_propagate_mask ignored, an Expose series in the wrong order, a
// window manager present (its synthetic ConfigureNotify), the 'scan' keycodes, and one for each of 4.
import { join, dirname } from 'node:path';
import { readFileSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { Module } from '../src/link/module.js';
import { makeMachine } from '../src/runtime/runtime.js';
import { installStdio } from '../src/env/stdio.js';
import { installX11 } from '../src/env/x11.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WANT = readFileSync(join(ROOT, 'tests/x11/xevents.want'), 'utf8');

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(70)} ${detail}`); };
const lines = (s) => s.split('\n');
const same = (got) => lines(WANT).filter((l, k) => l === lines(got)[k]).length;
const showDiff = (got) => {
  const a = lines(WANT), b = lines(got);
  for (let k = 0, n = 0; k < Math.max(a.length, b.length) && n < 12; k++) if (a[k] !== b[k]) { n++; console.log(`       line ${k + 1}\n         got : ${JSON.stringify(b[k])}\n         want: ${JSON.stringify(a[k])}`); }
};

// ---- 1. the oracle
if (process.argv.includes('--no-oracle')) console.log(' SKIP  the real Xlib on Xvfb (--no-oracle)');
else {
  let oracle = null;
  try { oracle = await import('./oracle.mjs'); oracle.up(); } catch (e) { console.log(` SKIP  the real Xlib on Xvfb: ${e.message.split('\n')[0]}`); oracle = null; }
  if (oracle) {
    const dir = join(oracle.SCRATCH, 'x11ev');
    mkdirSync(dir, { recursive: true });
    copyFileSync(join(ROOT, 'tests/x11/xevents.c'), join(dir, 'xevents.c'));
    writeFileSync(join(dir, 'real.sh'), [
      'set -e',
      'gcc -std=gnu99 -O0 -w xevents.c -o xevents -lXtst -lX11',
      'Xvfb :57 -screen 0 640x480x8 -nolisten tcp >xvfb.log 2>&1 &',
      'XP=$!',
      'for i in 1 2 3 4 5 6 7 8 9 10; do [ -e /tmp/.X11-unix/X57 ] && break; sleep 0.3; done',
      'DISPLAY=:57 ./xevents > real.txt 2>&1 || true',
      'kill $XP',
      '',
    ].join('\n'));
    const r = oracle.sh('cd /work/x11ev && sh real.sh', { timeout: 60000 });
    if (r.code !== 0) report(false, 'the oracle builds and runs xevents.c on Xvfb (libx11-dev, libxtst-dev)', (r.stderr || r.stdout).split('\n')[0]);
    else {
      const raw = readFileSync(join(dir, 'real.txt'), 'utf8');
      const real = raw.split('\n').filter((l) => !l.startsWith('  MappingNotify')).join('\n')
        .replace(/^ {2}lookup a state 0x3 -> a 61$/m, '  lookup a state 0x3 -> A 41');
      report(real === WANT, 'xevents.want is what the real Xlib gets from Xvfb', `${same(real)} of ${lines(WANT).length} lines`);
      if (real !== WANT) showDiff(real);
    }
  }
}

// ---- 2. PRISM
function prism(x11 = {}) {
  try {
    const target = { name: 'xevents', dir: 'tests/x11', units: { list: ['xevents.c'] }, env: ['stdio', 'x11'], compile: { memory: 16 } };
    const { program } = buildTarget(target, { root: ROOT, envExtra: { x11: { windowManager: false, ...x11 } } });
    return program.run(['xevents']).stdout;
  } catch (e) { return `PRISM: ${e.message.split('\n')[0]}`; }
}
const got = prism();
report(got === WANT, 'PRISM sends what Xvfb sends: delivery, crossings, grabs, structure, Exposes', `${same(got)} of ${lines(WANT).length} lines`);
if (got !== WANT) showDiff(got);

const differ = (out) => lines(out).filter((l, k) => l !== lines(WANT)[k]).length;
for (const [what, opts] of [
  ['control: do_not_propagate_mask ignored is told apart', { mutation: 'propagation' }],
  ['control: an Expose series in the wrong order is told apart', { mutation: 'bands' }],
  ['control: a window manager\'s ConfigureNotify is told apart', { windowManager: true }],
  ['control: the \'scan\' keycodes are told apart', { keycodes: 'scan' }],
]) { const out = prism(opts); report(out !== WANT && !out.startsWith('PRISM:'), what, `${differ(out)} line(s) differ`); }

// ---- 3. keycodes from the host's scan codes
function hostKeys(keycodes) {
  const M = makeMachine(new Module({ memory: 8 * 1024 * 1024 }));
  installStdio(M, {});
  // Up and Print (E0 48, E0 37), then keypad * (37 alone): the E0 prefix is what tells them apart.
  const queue = [{ scan: 0x48, extended: true, down: true }, { scan: 0x37, extended: true, down: true }, { scan: 0x37, down: true }];
  installX11(M, { keycodes, keyboard: { pending: () => queue.length, next: () => queue.shift() ?? null } });
  const ev = M.rt.malloc(96), out = [];
  for (let i = 0; i < 3; i++) {
    M.rt.XNextEvent(0, ev);
    out.push(`${M.mod.dv.getUint32(ev + 52, true)}=${M.rt.XLookupKeysym(ev, 0).toString(16)}`);
  }
  return out.join(' ');
}
const KEYS = '98=ff52 111=ff61 63=ffaa';
const keys = hostKeys('xfree86');
report(keys === KEYS, 'E0 keys at XFree86\'s keycodes: Up 98, Print 111, and keypad * 63', keys);
const scanKeys = hostKeys('scan');
report(scanKeys !== KEYS, 'control: the \'scan\' keycodes are told apart', scanKeys);

// ---- 4. what Xlib does around the server (MIRAGE's ico, xmodmap and xev)
function xlib(mutation, { at = null, alloc = null } = {}) {
  const M = makeMachine(new Module({ memory: 8 * 1024 * 1024 }));
  installStdio(M, {});
  let frames = 0;
  const mouse = { state: () => 0, take: () => ({ dx: 0, dy: 0 }), position: () => at };
  installX11(M, { mutation, mouse, alloc: alloc && ((n) => alloc(M, n)), frame: () => { frames++; } });
  return { M, frames: () => frames, move: (p) => { at = p; } };
}
const T = { MotionNotify: 6 }, PointerMotionMask = 1 << 6, ExposureMask = 1 << 15;
// XCheckWindowEvent with nothing queued flushes what was drawn: ico draws and only ever calls it.
function checkFlushes(mutation) {
  const { M, frames } = xlib(mutation), d = M.rt.XOpenDisplay(0), ev = M.rt.malloc(96);
  const w = M.rt.XCreateSimpleWindow(d, M.rt.XRootWindow(d, 0), 0, 0, 64, 64, 0, 0, 0);
  M.rt.XMapWindow(d, w); M.rt.XSync(d, 1);
  const before = frames(), gc = M.rt.XCreateGC(d, w, 0, 0);
  M.rt.XFillRectangle(d, w, gc, 4, 4, 8, 8);
  M.rt.XCheckWindowEvent(d, w, ExposureMask, ev);
  return frames() - before;
}
report(checkFlushes(null) === 1, 'XCheckWindowEvent with nothing queued shows what was drawn (ChkWinEv.c)', `${checkFlushes(null)} frame(s)`);
report(checkFlushes('checkNoFlush') === 0, 'control: an XCheck that does not flush is told apart', `${checkFlushes('checkNoFlush')} frame(s)`);
// Two programs, one after the other, each with its own heap: the second's names are in the second's.
function keysymTwice(mutation) {
  let top = 0x400000;
  const { M } = xlib(mutation, { alloc: (_M, n) => { const p = top; top += (n + 7) & ~7; return p; } });
  M.rt.XOpenDisplay(0);
  M.rt.XKeysymToString(0xffe1);                                    // Shift_L
  M.u8.fill(0, 0x400000, top); top = 0x500000;                     // the first program is gone
  M.rt.XOpenDisplay(0);
  const p = M.rt.XKeysymToString(0xffe1);
  return p ? M.mod.cstr(p) : '(null)';
}
report(keysymTwice(null) === 'Shift_L', 'XKeysymToString in a second program names the key (xmodmap -pm twice)', JSON.stringify(keysymTwice(null)));
report(keysymTwice('keysymShared') !== 'Shift_L', 'control: one copy of the names for every display is told apart', JSON.stringify(keysymTwice('keysymShared')));
// The pointer is where the host has it when the first window is made, with no MotionNotify; then it moves.
function firstMotion(mutation) {
  const x = xlib(mutation, { at: { x: 20, y: 30 } }), { M } = x, d = M.rt.XOpenDisplay(0), ev = M.rt.malloc(96);
  const w = M.rt.XCreateSimpleWindow(d, M.rt.XRootWindow(d, 0), 0, 0, 64, 64, 0, 0, 0);
  M.rt.XSelectInput(d, w, PointerMotionMask); M.rt.XMapWindow(d, w); M.rt.XSync(d, 0);
  const motions = () => { let n = 0; while (M.rt.XCheckTypedWindowEvent(d, w, T.MotionNotify, ev)) n++; return n; };
  const first = motions();
  x.move({ x: 21, y: 30 });
  return `${first} then ${motions()}`;
}
report(firstMotion(null) === '0 then 1', 'no MotionNotify for where the pointer starts, one when it moves (xev)', firstMotion(null));
report(firstMotion('initialMotion') !== '0 then 1', 'control: a MotionNotify for the start is told apart', firstMotion('initialMotion'));

if (bad) { console.log(`\n${bad} check(s) failed.`); process.exit(1); }
console.log('\nPRISM\'s X server sends what a real one sends, where a client can tell.');
