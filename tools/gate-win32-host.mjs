// gate-win32-host.mjs — a Win32 program compiled by PRISM on MIRAGE's windows (src/env/win32-host.js), against the
// same program as its author built it, run by MIRAGE.
//
// Mines, of Simon Tatham's puzzles: the unmodified sources (corpus/puzzles/puzzles-20261129.8291b01) compiled here,
// and the author's mines.exe of the same version (corpus/puzzles/exe/mines.exe). Both play the same script on the same
// board: a square opened, a flag, the clock running, the Type menu, the configuration dialog, its combo box, the game
// it starts, the close box. At each stop the whole 1024x768 desktop must be the same, every pixel.
//
// MIRAGE is at $PRISM_MIRAGE, else ../mirage: its HEAD is copied to .oracle/mirage-win32 with vendor/prism a link to
// this checkout. Both sides draw text with the same two TrueType files ($PRISM_ARIAL, $PRISM_ARIAL_BOLD).
//
// Then as a process with a display, as OASIS runs it: an executable (src/hle.js), clicked through the control block.
//
// Red controls: MulDiv truncating (the dialog's font is then 10 pixels high, not 11), and GetTickCount reading the
// host's clock instead of the program's (the status bar stays at 0:00).
//
//   node tools/gate-win32-host.mjs      the pictures are left in .oracle/win32-host
import { readFileSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { Worker, isMainThread, workerData } from 'node:worker_threads';
import { compileProgram, builtinHeaderResolver, bindLateBuiltins } from '../src/compile.js';
import { installRealClock } from '../src/runtime/runtime.js';
import { installWin32Host, hostNames } from '../src/env/win32-host.js';
import { WIN32_NAMES, yieldedBy } from '../src/env/win32-names.js';
import { readHle, runBundle } from '../src/hle.js';
import { nodeFsKernel } from '../src/host/nodefs-kernel.js';
import { makeControl, controlViews, makeMouse, wake, SLOT, STATE } from '../src/env/webhost.js';
import { buildHle } from './hle.mjs';
import { skip } from './gate-skip.mjs';

if (!isMainThread) { await page(workerData); process.exit(0); }
/** The page's side of a process's display, in a thread: the pointer moved and pressed, the desktop read out of guest memory. */
async function page({ control, memory, pictures, done }) {
  const v = controlViews(control), mouse = makeMouse(v), wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const shot = (i) => { const n = 1024 * 768 * 4; new Uint8Array(pictures, i * n, n).set(new Uint8Array(memory, Atomics.load(v.ctrl, SLOT.PIXELS), n)); };
  const press = async (x, y) => { mouse.at(x, y); wake(v.ctrl); await wait(60); mouse.buttons(1); wake(v.ctrl); await wait(60); mouse.buttons(0); wake(v.ctrl); };
  for (let i = 0; i < 200 && !Atomics.load(v.ctrl, SLOT.PIXELS); i++) await wait(50);
  await wait(500); shot(0);
  await press(146, 184); await wait(400); shot(1);                  // less than a second after: the clock still says 0:00
  // Nobody touches anything: only the clock of the status bar draws.
  const before = Atomics.load(v.ctrl, SLOT.FRAME); await wait(2200);
  Atomics.store(new Int32Array(done), 0, Atomics.load(v.ctrl, SLOT.FRAME) - before);
  await press(256, 35);
}

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), OUT = join(ROOT, '.oracle', 'win32-host');
const SRC = join(ROOT, 'corpus', 'puzzles', 'puzzles-20261129.8291b01'), EXE = join(ROOT, 'corpus', 'puzzles', 'exe', 'mines.exe');
const MIRAGE = resolve(process.env.PRISM_MIRAGE ?? join(ROOT, '..', 'mirage')), COPY = join(ROOT, '.oracle', 'mirage-win32');
const MAC = '/System/Library/Fonts/Supplemental';
const FONTS = { arial: process.env.PRISM_ARIAL ?? `${MAC}/Arial.ttf`, 'arial:bold': process.env.PRISM_ARIAL_BOLD ?? `${MAC}/Arial Bold.ttf` };
if (!existsSync(SRC) || !existsSync(EXE)) skip('Simon Tatham\'s puzzles are not in corpus/puzzles', 'puzzles-20261129.8291b01.tar.gz unpacked there, and its mines.exe in corpus/puzzles/exe');
if (!existsSync(join(MIRAGE, 'src', 'win32', 'api.js'))) skip(`no MIRAGE at ${MIRAGE}`, 'set PRISM_MIRAGE to a checkout of it');
for (const f of Object.values(FONTS)) if (!existsSync(f)) skip(`no font ${f}`, 'set PRISM_ARIAL and PRISM_ARIAL_BOLD');

// one directory a revision of MIRAGE: nothing is ever removed
const head = execFileSync('git', ['-C', MIRAGE, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim(), M32 = join(COPY, head);
if (!existsSync(join(M32, 'vendor', 'prism'))) {
  mkdirSync(join(M32, 'vendor'), { recursive: true });
  execFileSync('tar', ['-x', '-C', M32], { input: execFileSync('git', ['-C', MIRAGE, 'archive', 'HEAD', 'src', 'tools', 'package.json'], { maxBuffer: 1 << 30 }) });
  symlinkSync(ROOT, join(M32, 'vendor', 'prism'));
}
const of = (p) => import(pathToFileURL(join(M32, p)).href);
const { win32Apis } = await of('src/win32/api.js'), { guestMemory } = await of('src/hle/memory.js'), { writePNG } = await of('tools/frame.mjs');

const GAME = '9x9n10#12345', click = (t, x, y, b = '') => [[t, `${x},${y},${b}down`], [t + 0.05, `${x},${y},${b}up`]];
const SCRIPTS = {
  play: { shots: [1, 2.6, 3.6, 4.6, 5.6, 6.6], end: 7, mouse: [...click(2, 146, 184), ...click(3.2, 66, 104, 'r'), ...click(4.2, 91, 55), ...click(5.2, 600, 600)] },
  dialog: { shots: [2.5, 4.3, 5.6, 6.6, 8], end: 8.5, mouse: [...click(2, 91, 55), ...click(3, 114, 328), ...click(5, 252, 195), ...click(6, 100, 222), ...click(7, 82, 243)] },
  about: { shots: [2.5, 4, 5.5], end: 6, mouse: [...click(2, 128, 55), ...click(3, 145, 76), ...click(5, 145, 222)] },
  message: { shots: [2.5, 4, 5.5], end: 6, mouse: [...click(2, 49, 55), ...click(3, 60, 270), ...click(5, 145, 227)] },
};
const UNITS = JSON.parse(readFileSync(join(ROOT, 'targets', 'mines.json'), 'utf8')).units.list;

mkdirSync(OUT, { recursive: true });
let bad = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}${detail ? `  ${detail}` : ''}`); if (!ok) bad++; };

/** The author's mines.exe in MIRAGE: a picture a stop. */
function reference(name, { shots, end, mouse }) {
  const env = { ...process.env, MIRAGE_W32DIR: dirname(EXE), MIRAGE_W32FONTS: Object.entries(FONTS).map(([k, f]) => `${k}=${f}`).join(','),
    MIRAGE_W32SHOTS: shots.join(','), MIRAGE_W32SECS: String(end), MIRAGE_W32SHOTPREFIX: join(OUT, `${name}-exe`), MIRAGE_W32MOUSE: mouse.map(([t, a]) => `${t}:${a}`).join('|') };
  const r = spawnSync(process.execPath, [join(M32, 'tools', 'win32', 'run.mjs'), EXE, GAME], { env, encoding: 'utf8' });
  if (shots.some((t) => !r.stderr.includes(`at ${t} s ->`))) throw new Error(`mines.exe in MIRAGE: ${(r.stderr + r.stdout).slice(-600)}`);
  return shots.map((t) => readFileSync(join(OUT, `${name}-exe-${t}s.png`)));
}

const names = hostNames(win32Apis); names.delete('mirageReturn');
{
  const gone = [...WIN32_NAMES].filter((n) => !names.has(n)), added = [...names].filter((n) => !WIN32_NAMES.has(n));
  check(!gone.length && !added.length, `src/env/win32-names.js: the ${names.size} names MIRAGE defines`, [...added.map((n) => `+${n}`), ...gone.map((n) => `-${n}`)].slice(0, 12).join(' '));
}
const fonts = Object.fromEntries(Object.entries(FONTS).map(([k, f]) => [k, new Uint8Array(readFileSync(f))]));
const fromTree = (base) => (n, ...r) => { const f = join(SRC, basename(n)); return existsSync(f) ? { path: f, text: readFileSync(f, 'latin1') } : base(n, ...r); };
const sources = (edit, list = ['win32-app.c', 'win32.c', 'win32-gui.c', 'win32-net.c']) => [...UNITS.map((u) => ({ file: u, source: readFileSync(join(SRC, u), 'latin1') })),
  ...list.map((n) => ({ file: `src/env/${n}`, source: edit(n, readFileSync(join(ROOT, 'src', 'env', n), 'utf8')) }))];
const DEFINES = { _WIN32: '1', WIN32: '1' };
function compiled(edit = (_n, s) => s) {
  return compileProgram(sources(edit).map((u) => ({ ...u, yields: yieldedBy(u.file, ['win32']) })), { resolve: fromTree(builtinHeaderResolver({})), collect: true, memory: 64 << 20, defines: DEFINES });
}

/** The same script on the compiled one, time passing only when the program waits. `rt` overrides host functions. */
function play(name, { shots, end, mouse }, { edit, rt = {} } = {}) {
  const p = compiled(edit), pictures = [], STOP = new Error('the script is over');
  if (p.failures.length) throw new Error(`Mines does not compile: ${p.failures.map((f) => `${f.fn}: ${f.message}`).join('; ')}`);
  const todo = [...mouse.map(([t, a]) => ({ t, a })), ...shots.map((t) => ({ t, shot: true }))].sort((a, b) => a.t - b.t);
  let now = 0;
  const host = installWin32Host(p.M, { win32Apis, guestMemory, fonts, mono: () => now, say: (t) => console.log(`    ${t}`), block(until) {
    now = Math.max(now, Math.min(until, todo.length ? todo[0].t : end));
    while (todo.length && now >= todo[0].t) {
      const { a, shot } = todo.shift(), input = host.tables.input;
      if (shot) { pictures.push(picture(`${name}-prism-${pictures.length + 1}`, host.screen())); continue; }
      const [X, Y, b] = a.split(',');
      input.mouseAt(+X, +Y); input.mouseButton(b[0] === 'r' ? 1 : 0, b.endsWith('down'));
    }
    if (now >= end) throw STOP;
  } });
  for (const { name: n } of p.undefined) if (p.M.rt[n]) p.F[n] = p.M.rt[n];
  installRealClock(p.M, { now: () => now * 1000 });
  Object.assign(p.M.rt, rt);
  bindLateBuiltins(p);
  let exit = null;
  try { exit = p.run(['mines', GAME]).code; } catch (e) { if (e !== STOP) throw e; }
  return { pictures, exit };
}
function picture(name, s) {
  const rgb = new Uint8Array(s.w * s.h * 3), f = join(OUT, `${name}.png`);
  for (let i = 0; i < s.w * s.h; i++) { rgb[3 * i] = s.px[i] >> 16; rgb[3 * i + 1] = s.px[i] >> 8; rgb[3 * i + 2] = s.px[i]; }
  writePNG(f, rgb, s.w, s.h, 1);
  return readFileSync(f);
}
/** Pixels that differ between two PNG files of writePNG's (RGB, one row filter byte, 0). */
function differ(a, b) {
  const raw = (f) => { const parts = []; let w = 0; for (let at = 8; at < f.length;) { const n = f.readUInt32BE(at), t = f.toString('latin1', at + 4, at + 8); if (t === 'IHDR') w = f.readUInt32BE(at + 8); if (t === 'IDAT') parts.push(f.subarray(at + 8, at + 8 + n)); at += 12 + n; } return { w, d: inflateSync(Buffer.concat(parts)) }; };
  const A = raw(a), B = raw(b), row = A.w * 3 + 1;
  if (A.w !== B.w || A.d.length !== B.d.length) return Infinity;
  let n = 0;
  for (let y = 0; y < A.d.length; y += row) for (let x = y + 1; x < y + row; x += 3) if (A.d[x] !== B.d[x] || A.d[x + 1] !== B.d[x + 1] || A.d[x + 2] !== B.d[x + 2]) n++;
  return n;
}

const want = {};
for (const [name, script] of Object.entries(SCRIPTS)) {
  want[name] = reference(name, script);
  const { pictures } = play(name, script), off = script.shots.map((_t, i) => differ(want[name][i], pictures[i]));
  check(off.every((n) => n === 0), `${name}: ${script.shots.length} screens as mines.exe's`, `pixels off: ${off.join(' ')}`);
  check(new Set(want[name].map((b) => b.toString('latin1'))).size >= Math.min(4, script.shots.length), `${name}: the screens are not all one picture`);
}
{
  // A struct by value, which MIRAGE takes as the words a .exe pushes: called by name and through a pointer.
  const p = compileProgram([{ file: 'point.c', source: `#include <windows.h>
int main(void) {
  RECT r = { 10, 20, 30, 40 }; POINT in = { 29, 20 }, right = { 30, 20 }, above = { 29, 19 }; int i, n = 0;
  BOOL (WINAPI *f)(const RECT *, POINT) = PtInRect;
  for (i = 0; i < 2; i++) { n = n * 2 + !!(i ? f : PtInRect)(&r, in); n = n * 2 + !!(i ? f(&r, right) : PtInRect(&r, right)); n = n * 2 + !!(i ? f(&r, above) : PtInRect(&r, above)); }
  return n;
}` }], { resolve: builtinHeaderResolver({}), collect: true, memory: 16 << 20, defines: DEFINES });
  installWin32Host(p.M, { win32Apis, guestMemory, fonts, mono: () => 0, block() {} });
  for (const { name: n } of p.undefined) if (p.M.rt[n]) p.F[n] = p.M.rt[n];
  bindLateBuiltins(p);
  const { code } = p.run(['point']);
  check(code === 0b100100, 'PtInRect: a POINT by value, inside and on the two edges, by name and by pointer', `got ${code.toString(2).padStart(6, '0')}`);
}
const closed = play('close', { shots: [], end: 5, mouse: click(2, 256, 35) });
check(closed.exit === 0, 'the close box ends the program', `exit ${closed.exit}`);
const inside = play('inside', { shots: [], end: 5, mouse: click(2, 256, 200) });
check(inside.exit === null, 'a click beside it does not');

/*
 * The same program as a process with a display (src/hle.js, src/env/win32-display.js): an executable file, its C
 * library the kernel's, its desktop read by a thread out of the memory the process shares, its clicks put in the
 * control block by that thread.
 */
{
  const exe = buildHle(sources((_n, s) => s), { name: 'mines', env: ['kernel', 'win32', 'wsock', 'vgafont'], memory: 64 << 20, defines: DEFINES, resolve: fromTree });
  const n = 1024 * 768 * 4, control = makeControl(), pictures = new SharedArrayBuffer(2 * n), done = new SharedArrayBuffer(4), kernel = nodeFsKernel({ argv: ['mines', GAME] });
  // Glyphs no file holds: those the program gets must be the display's, the only ones a page has.
  const font = Uint8Array.from({ length: 4096 }, (_v, i) => (i * 167 + (i >> 8) * 59) & 255);
  let threads = -1, shared = null;                                  // its own reader is the one expected
  const onWorker = () => { threads++; };
  process.on('worker', onWorker);
  let thread = null;
  const status = runBundle(exe, { kernel, display: { control, font, win32: { win32Apis, guestMemory, fonts }, onReady: ({ memory }) => { shared = memory; thread = new Worker(fileURLToPath(import.meta.url), { workerData: { control, memory, pictures, done } }); } } });
  const ctrl = controlViews(control).ctrl, rgb = (i) => picture(`process-prism-${i + 1}`, { w: 1024, h: 768, px: new Uint32Array(pictures, i * n, n / 4) });
  check(readHle(exe).header.display === true, 'a process: its header asks for a display');
  check(status === 0 && Atomics.load(ctrl, SLOT.STATE) === STATE.EXITED && Atomics.load(ctrl, SLOT.PIXFMT) === 32, 'a process: the close box ends it', `status ${status}`);
  const off = [differ(want.play[0], rgb(0)), differ(want.play[1], rgb(1))];
  // Before any pointer event MIRAGE draws none; after the click it is where the script's is.
  check(off.every((k) => k === 0), 'a process: the board, and the board after a click, as mines.exe\'s', `pixels off: ${off.join(' ')}; ${Atomics.load(ctrl, SLOT.FRAME)} frames`);
  const ticks = new Int32Array(done)[0];
  check(ticks >= 2 && ticks <= 4, 'a process: what it draws with nobody at the mouse is announced too', `${ticks} frames in 2.2 s of a clock`);
  check(differ(rgb(0), rgb(1)) > 0, 'a process: the click changed the picture');
  check(Buffer.from(shared).indexOf(Buffer.from(font)) > 0, 'a process: its font is the display\'s');
  await new Promise((r) => setTimeout(r, 50));
  process.off('worker', onWorker);
  check(threads === 0, 'a process: no thread of the host\'s sockets', `${threads} more than the page\'s`);
  await thread.terminate();
}

const red = (name, how, what) => {
  const { pictures } = play(`red-${name}`, SCRIPTS[name], how), n = pictures.reduce((s, p, i) => s + differ(want[name][i], p), 0);
  check(n > 0, `red control: ${what}`, `${n} pixels off`);
};
const ROUNDED = 'n = (n >= 0 ? n + d / 2 : n - d / 2) / d;';
red('dialog', { edit: (n, s) => { if (n !== 'win32-gui.c') return s; if (!s.includes(ROUNDED)) throw new Error('MulDiv has changed: the control no longer applies'); return s.replace(ROUNDED, 'n = n / d;'); } }, 'MulDiv truncating');
red('play', { rt: { prism_now_ms: () => Date.now() } }, 'GetTickCount on the host\'s clock');
console.log(bad ? `\n${bad} FAILED` : '\ngate-win32-host: Mines compiled by PRISM draws what mines.exe draws, pixel for pixel');
process.exit(bad ? 1 : 0);
