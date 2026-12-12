// gate-dga-mouse.mjs — the XFree86-DGA mouse reports motion as deltas, and only while it is on.
//
// GLQuake, Quake III and Enemy Territory read the mouse through XFree86-DGA by default. PRISM's
// Xlib used to answer "no such extension", which sent them to their fallback: warp the pointer to
// the centre and wait for the MotionNotify a real server sends for the warp. This Xlib sends none,
// so Enemy Territory queued no mouse movement at all -- its menu cursor never left the corner, and
// nothing in its first dialog could be clicked or typed into.
//
// There is NO external reference here: DGA 1 is gone from every X server one could run today. What
// this holds is the contract as XF86DGA(3) states it and as the three games read it -- a
// MotionNotify under XF86DGADirectMouse carries the motion in x/y and in x_root/y_root -- against a
// scripted host mouse, with the same script in position mode on either side of it. In position
// mode x_root/y_root equal x/y: the one window is the root (XRootWindow), as on a server whose
// top-level sits at the screen's origin.
//
//   node tools/gate-dga-mouse.mjs
import { join, dirname } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { buildTarget } from '../src/target.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/* The host's mouse: one delta each time the client drains its queue, then a click. */
const last = {};
function run({ dga = true } = {}) {
  const moves = [[5, -3], [0, 0], [2, 7], [-4, 1], [0, 0], [6, 6], [1, -2], [0, 0], [3, 3], [0, 0]];
  const levels = [0, 0, 0, 0, 1, 1, 0, 0, 0, 0];
  let i = 0, pendingMove = null;
  const mouse = {
    take: () => { if (pendingMove === null) pendingMove = moves[Math.min(i, moves.length - 1)]; const [dx, dy] = pendingMove; pendingMove = [0, 0]; return { dx, dy }; },
    state: () => levels[Math.min(i, levels.length - 1)],
    // The page's side of MOUSE_MODE (webhost's mouse.want/wanted): what the X server asked for, in order.
    mode: 1, wants: [],
    want(m) { this.mode = m; this.wants.push(m); },
    wanted() { return this.mode; },
  };
  last.mouse = mouse;
  const target = { name: 'dgamouse', dir: 'tests/x11', units: { list: ['dgamouse.c'] }, env: ['stdio', 'x11'], compile: { memory: 16 } };
  // X11 alone: the DGA mouse is the X server's, so a program without GL (Quake II's ref_softx) has it too.
  const { program } = buildTarget(target, { root: ROOT, envExtra: { x11: { mouse } } });
  // One script step per drain: the client's XPending going false is the end of a step.
  const pending = program.M.rt.XPending;
  const step = (dpy) => { const n = pending(dpy); if (!n) { i++; pendingMove = null; } return n; };
  program.M.rt.XPending = step;
  for (const [name] of program.mod.funcs) if (name === 'XPending' || name.endsWith('$XPending')) program.mod.bindFunc(name, step);
  if (!dga) {
    program.M.rt.XF86DGADirectVideo = () => 1;             // accepted, and nothing switched
    for (const [name] of program.mod.funcs) if (name.endsWith('XF86DGADirectVideo')) program.mod.bindFunc(name, program.M.rt.XF86DGADirectVideo);
  }
  return program.run(['dgamouse']).stdout;
}

const WANT = `DGA 1.0
position motion x 105 y 77 root 105 77
position motion x 107 y 84 root 107 84
direct mouse: 1
dga motion x -4 y 1 root -4 1
dga press 1
dga motion x 6 y 6 root 6 6
dga release 1
dga motion x 1 y -2 root 1 -2
off: 1
position motion x 110 y 87 root 110 87
`;

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(60)} ${detail}`); };
let got;
try { got = run(); } catch (e) { got = `PRISM: ${e.message.split('\n')[0]}`; }
const a = WANT.split('\n'), b = got.split('\n');
report(got === WANT, 'deltas under the DGA mouse, positions on either side of it', `${a.filter((l, k) => l === b[k]).length} of ${a.length} lines`);
if (got !== WANT) for (let k = 0; k < Math.max(a.length, b.length); k++) if (a[k] !== b[k]) console.log(`       line ${k + 1}\n         got : ${JSON.stringify(b[k])}\n         want: ${JSON.stringify(a[k])}`);
let plain;
try { plain = run({ dga: false }); } catch (e) { plain = `threw: ${e.message.split('\n')[0]}`; }
report(plain !== WANT && !plain.startsWith('threw'), 'control: DirectMouse accepted but not switched on is told apart', `${plain.split('\n').filter((l, k) => l !== a[k]).length} line(s) differ`);

/*
 * The page follows the grab: DGA on asks for MOUSE_MODE 2 (motion; MIRAGE takes Pointer Lock), DGA off gives
 * back the mode before it. Control: x11.js's request removed in place, read back by a child run of this gate.
 */
try { run(); } catch {}
const wants = JSON.stringify(last.mouse?.wants ?? null);
report(wants === '[2,1]', 'MOUSE_MODE follows the DGA mouse: 2 when on, 1 again when off', wants);
const X11 = join(ROOT, 'src', 'env', 'x11.js'), from = 'modeBeforeGrab = mouse.wanted?.() ?? 1; mouse.want(2);';
const src = readFileSync(X11, 'utf8');
if (!src.includes(from)) report(false, 'control: could not place the mutation (the source changed?)');
else if (!process.env.GATE_CHILD) {
  const { spawnSync } = await import('node:child_process');
  try {
    writeFileSync(X11, src.replace(from, 'modeBeforeGrab = 1;'));
    const r = spawnSync(process.execPath, ['--stack-size=7000', fileURLToPath(import.meta.url)], { env: { ...process.env, GATE_CHILD: '1' }, encoding: 'utf8' });
    report(/BAD +MOUSE_MODE follows/.test(r.stdout), 'control: the X server never asks for MOUSE_MODE 2 -- told apart', r.stdout.match(/MOUSE_MODE follows[^\n]*/)?.[0]?.replace(/\s+/g, ' ') ?? '');
  } finally { writeFileSync(X11, src); }
}

if (bad) { console.log(`\n${bad} check(s) failed.`); process.exit(1); }
console.log('\nThe DGA mouse reports motion the way its clients read it.');
