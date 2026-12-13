// win32-display.js — a Win32 process's desktop on webhost.js's control block: MIRAGE's windows (win32-host.js), their
// screen published from guest memory, the page's keys and pointer delivered to them.
//
// The host gives `display.win32`: { win32Apis, guestMemory, fonts, desk? }, MIRAGE's two functions and the TrueType
// files its windows draw text with (src/hle.js runProcess). Each process has a desktop of its own.
import { SLOT, STOPPED } from './webhost.js';
import { installSpinDamping } from '../runtime/runtime.js';
import { installWin32Host } from './win32-host.js';
import { WIN32_NAMES } from './win32-names.js';

const ASKS_A_FRAME = 8;            // PeekMessage, GetCursorPos, the buttons: what one turn of a game's loop asks

/** `screen` is what runProcess made over the control block: views, park, keyboard, mouse, reader. */
export function installWin32Display(M, { host = null, screen = null, log = () => {} } = {}) {
  const own = (program) => new Set(program.threadLink?.emitted ?? program.link?.emitted ?? []);
  if (!host || !screen) {
    return { bind(program) {
      const mine = own(program);
      for (const n of WIN32_NAMES) if (!mine.has(n)) program.F[n] = () => { throw new Error(`${n}: this program draws windows, and its runner gave it no display with them (display.win32)`); };
    } };
  }
  const { views: { ctrl }, park, keyboard, mouse, reader } = screen, t0 = performance.now();
  const mono = () => (performance.now() - t0) / 1000;
  const at = { x: -1, y: -1, buttons: 0 };
  let version = -1, presented = -1, shown = 0, moved = false, idle = 0;

  /** Keys, then the pointer. Returns whether there was anything. */
  function deliver() {
    const { input } = win.tables;
    let any = false;
    for (let e = keyboard.nextEvent(); e; e = keyboard.nextEvent()) { input.key(e.down, e.scan, !!e.extended); any = true; }
    // MOUSE_MODE: the pointer captured while the program holds it (a game that warps or clips it), else its position.
    const held = !!input.captures(), { dx, dy } = mouse.take(), p = held ? null : mouse.position(), buttons = mouse.state();
    mouse.want(held ? 2 : 1);
    if (held) { if (dx || dy) { input.mouseMove(dx, dy); any = true; } } else if (p && (p.x !== at.x || p.y !== at.y)) { at.x = p.x; at.y = p.y; input.mouseAt(p.x, p.y); any = moved = true; }
    const changed = buttons ^ at.buttons;                          // left, right, middle: the page's order and MIRAGE's
    for (let b = 0; b < 3; b++) if (changed & (1 << b)) { input.mouseButton(b, !!(buttons & (1 << b))); any = true; }
    at.buttons = buttons;
    return any;
  }
  /** The desktop, when it has changed: it is in guest memory already, B,G,R,0. The pointer is drawn into it. */
  function publish() {
    const s = win.screen(), { wm, input } = win.tables, drawn = wm.presented(), v = wm.version();
    // `version` also counts the cursor put back by a game that holds it, hidden: nothing to show.
    if (!s || (drawn === presented && !moved && (v === version || input.captures()))) return false;
    version = v; presented = drawn; moved = false;
    if (shown !== s.at) {
      shown = s.at;
      Atomics.store(ctrl, SLOT.WIDTH, s.w); Atomics.store(ctrl, SLOT.HEIGHT, s.h);
      Atomics.store(ctrl, SLOT.PIXELS, s.at); Atomics.store(ctrl, SLOT.PIXFMT, 32); Atomics.store(ctrl, SLOT.TEXTMODE, 0);
    }
    Atomics.add(ctrl, SLOT.FRAME, 1);
    reader.endFrame();
    return true;
  }
  const stopped = () => { if (Atomics.load(ctrl, SLOT.STOP)) throw new Error(STOPPED); };
  const win = installWin32Host(M, {
    ...host, mono, say: log,
    block(until) {                                                 // GetMessage with nothing queued
      publish();
      if (deliver()) return;
      stopped();
      park(Math.min(Math.max(1, (until - mono()) * 1000), 16));
    },
    /*
     * A game's loop that never waits: Quake asks PeekMessage over and over until its next frame is due. Asked
     * again with nothing drawn and nothing to deliver since, it is waiting, and the thread sleeps a millisecond.
     */
    poll() {
      const news = deliver(), drawn = publish();
      stopped();
      idle = news || drawn ? 0 : idle + 1;
      if (idle > ASKS_A_FRAME) park(1);
    },
  });
  return {
    win,
    /** The program's calls to the names it leaves undefined, to the host's. Its own function of such a name stands. */
    bind(program) {
      const mine = own(program);
      for (const n of WIN32_NAMES) if (!mine.has(n) && M.rt[n]) program.F[n] = M.rt[n];
      // A loop that asks only the clock until its next frame (Quake's Host_FilterTime): each ask is a system call.
      installSpinDamping(M, { park, frame: () => Atomics.load(ctrl, SLOT.FRAME), services: { gettimeofday: 64, prism_now_ms: 64 } });
    },
  };
}
