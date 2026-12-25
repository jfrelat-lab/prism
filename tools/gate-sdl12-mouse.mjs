// gate-sdl12-mouse.mjs — SDL 1.2's mouse events: a position kept inside the window, a motion that is not.
//
// A game that aims holds the mouse (SDL_WM_GrabInput and a hidden cursor) and reads xrel and yrel. SDL 1.2 then
// reports the device's own motion (SDL_PrivateMouseMotion, relative): x and y stop at the window's edge, xrel and
// yrel go on, and SDL_GetRelativeMouseState adds them up. A host says so by giving dx and dy with the position.
//
//   node tools/gate-sdl12-mouse.mjs
import { Module } from '../src/link/module.js';
import { makeMachine } from '../src/runtime/runtime.js';
import { installStdio } from '../src/env/stdio.js';
import { installSDL12 } from '../src/env/sdl12.js';
import { attachSDL12Display } from '../src/env/sdl12-display.js';

const SDL_MOUSEMOTION = 4;
function machine() {
  const M = makeMachine(new Module({ memory: 8 * 1024 * 1024 }));
  installStdio(M, {});
  const sdl = installSDL12(M, {}), ev = M.rt.malloc(64), xy = M.rt.malloc(8), dv = M.mod.dv;
  const poll = () => { const out = [];
    while (M.rt.SDL_PollEvent(ev)) if (M.u8[ev] === SDL_MOUSEMOTION) out.push([dv.getUint16(ev + 4, true), dv.getUint16(ev + 6, true), dv.getInt16(ev + 8, true), dv.getInt16(ev + 10, true)]);
    return out; };
  const relative = () => { M.rt.SDL_GetRelativeMouseState(xy, xy + 4); return [dv.getInt32(xy, true), dv.getInt32(xy + 4, true)]; };
  return { M, sdl, poll, relative };
}
/** The events of a host that answers `answers` one poll after the other, then stays where it is. */
function host(answers) {
  const { sdl, poll, relative } = machine();
  let last = { x: 0, y: 0, buttons: 0 };
  sdl.state.mouse = { poll: () => { const a = answers.shift(); if (a) { last = { x: a.x, y: a.y, buttons: 0 }; return { ...a, buttons: 0 }; } return last; } };
  const events = []; for (let n = answers.length; n--;) events.push(...poll());
  return { events, relative: relative() };
}
/** The page's display with the mouse held or not, moved by `moves`. */
function display(held, moves) {
  const { M, sdl, poll, relative } = machine();
  Object.assign(sdl.state, { width: 640, height: 480, grab: held ? 1 : 0, cursor: held ? 0 : 1 });
  let next = [0, 0];
  const mouse = { take: () => { const [dx, dy] = next; next = [0, 0]; return { dx, dy }; }, state: () => 0, want() {}, position: () => null };
  attachSDL12Display({ M, sdl }, { views: {}, keyboard: { nextEvent: () => null }, mouse, reader: null, pace: {}, pointer: true });
  const events = []; for (const m of moves) { next = m; events.push(...poll()); }
  return { events, relative: relative() };
}

let bad = 0;
const check = (what, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `\n     ${JSON.stringify(got)}\n     wanted ${JSON.stringify(want)}`}`); if (!ok) bad++; };

check('a position alone: the motion is the difference', host([{ x: 10, y: 5 }, { x: 10, y: 5 }, { x: 4, y: 9 }]),
  { events: [[10, 5, 10, 5], [4, 9, -6, 4]], relative: [4, 9] });
check('with dx and dy: they are the motion, at the edge too', host([{ x: 639, y: 0, dx: 700, dy: -3 }, { x: 639, y: 0, dx: 25, dy: -7 }, { x: 639, y: 0, dx: 0, dy: 0 }]),
  { events: [[639, 0, 700, -3], [639, 0, 25, -7]], relative: [725, -10] });
check('a pointer moved by the program alone (dx = dy = 0): the difference', host([{ x: 320, y: 240, dx: 0, dy: 0 }]),
  { events: [[320, 240, 320, 240]], relative: [320, 240] });
check('the page, mouse held: the aim does not stop at the edge', display(true, [[600, 10], [100, 0], [50, 0], [-20, 0]]),
  { events: [[600, 10, 600, 10], [639, 10, 100, 0], [639, 10, 50, 0], [619, 10, -20, 0]], relative: [730, 10] });
check('the page, mouse free: it stops there', display(false, [[600, 10], [100, 0], [50, 0]]),
  { events: [[600, 10, 600, 10], [639, 10, 39, 0]], relative: [639, 10] });

console.log(bad ? `\n${bad} check(s) failed` : '\nSDL 1.2 keeps the pointer in the window and a held mouse\'s motion whole.');
process.exit(bad ? 1 : 0);
