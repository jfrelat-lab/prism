// live/worker.js — compile and run ONE program that was typed into the page.
//
// The shell's worker (web/worker.js) fetches a corpus, resolves a target, installs a platform layer
// and hands the guest a framebuffer. None of that applies here: there is no program on disk, no
// machine, and nothing to draw. What is left is the compiler and libc, which is the whole claim
// being demonstrated — so this file is deliberately the SMALL one, and its smallness is the point.
//
// Two things it does share with the shell, because they are the same problems:
//
//   * the control block, for stop and for stdin. `prog.run()` never returns, so the worker's event
//     loop is gone from the moment the program starts: a keystroke posted as a message would be
//     delivered to nobody. It arrives through shared memory instead, exactly as it does for a game.
//   * postMessage for OUTPUT, which works in the other direction while the thread is blocked —
//     sending does not need this worker's loop, only the page's.

import { compileProgram, threadImage } from '../../src/compile.js';
import { envBuiltins } from '../../src/env/registry.js';
import { installThreads } from '../../src/runtime/threads.js';
import { installRealClock } from '../../src/runtime/runtime.js';
import { nowDefines } from './envs.js';
import { installStdio } from '../../src/env/stdio.js';
import { controlViews, makeKeyboard, SLOT, STATE, pageSafepoints, installStopSafepoint, STOPPED } from '../../src/env/webhost.js';

const post = (type, data = {}) => self.postMessage({ type, ...data });

self.onmessage = async (e) => {
  if (e.data.type !== 'start') return;
  try {
    await run(e.data);
  } catch (err) {
    post('diag', { message: String(err && err.message || err) });
    post('done', { code: -1 });
  }
};

async function run({ files, argv, control, stdinText, language }) {
  const views = controlViews(control);
  const { ctrl } = views;
  const keyboard = makeKeyboard(views);
  Atomics.store(ctrl, SLOT.STATE, STATE.COMPILING);

  /*
   * WHICH FILES ARE UNITS. A .c is compiled; a .h is only ever reached through an #include, and
   * compiling it as a unit would define its contents twice. The distinction is the file name, which
   * is exactly how a makefile makes it.
   */
  const UNIT = /\.(c|cpp|cc|cxx)$/i;
  const units = files.filter(f => UNIT.test(f.name))
    .map(f => ({ file: f.name, source: f.source }));
  if (!units.length) throw new Error('nothing to compile: no .c or .cpp file');
  /*
   * TWO DEFINITIONS OF main IS NOT A BIGGER PROGRAM. A real linker refuses it; PRISM's placement
   * pass simply lets the last one win, which means one of the two files you can see silently does
   * not run. Said out loud here rather than left as a mystery about which file is live.
   */
  const mains = units.filter(u => /^[^#\n]*\bmain\s*\(/m.test(u.source)).map(u => u.file);
  if (mains.length > 1) {
    throw new Error(`${mains.length} files define main (${mains.join(', ')}) — a program has one. ` +
      `Remove one, or rename it to something the other calls.`);
  }

  // The headers the person wrote, for #include "…". The standard ones come from PRISM's own set,
  // which compileProgram installs when no resolver is given.
  const includes = Object.fromEntries(files.filter(f => !UNIT.test(f.name))
    .map(f => [f.name, f.source]));

  /*
   * A program that includes <pthread.h> gets threads (src/runtime/threads.js): its memory shared, so
   * another worker can run the same program over it, and pthread's entry points as builtins. The code is
   * the witness, as envs.js has it for the platform layers.
   */
  const threads = files.some((f) => /^\s*#\s*include\s*[<"]pthread\.h[>"]/m.test(f.source));
  const t0 = performance.now();
  const prog = compileProgram(units, {
    ...(threads ? { shared: true, extraBuiltins: envBuiltins(['stdio', 'pthread']) } : {}),
    includes,
    defines: nowDefines(),       // today's __DATE__ and __TIME__, not the compiler's fixed pair
    memory: 64 * 1024 * 1024,
    collect: true,               // report every gap in one build rather than dying on the first
    safepoints: pageSafepoints(), // so Stop ends a `while (1);` (below) -- they cost nothing measurable
    // The language choice of the page: by file name (absent), or every unit as C or as C++.
    cxx: language === 'c' || language === 'c++' ? { language: { '*': language } } : undefined,
  });
  const ms = performance.now() - t0;

  post('built', {
    ms,
    units: units.length,
    lines: units.reduce((n, u) => n + u.source.split('\n').length, 0),
    functions: Object.keys(prog.F).length,
    bytes: prog.src.length,
    /*
     * The functions that could NOT be emitted, named. They do not stop the build -- each throws if
     * it is called -- and hiding them would turn "PRISM cannot do this yet" into a mysterious
     * exception halfway through someone's program.
     */
    failures: prog.failures.map(f => f.message),
  });
  // The emitted JavaScript, for the pane that shows it. It is what the compiler produced, not a
  // rendering of it -- so it is also the thing to paste into a bug report.
  post('emitted', { source: prog.src });

  /*
   * stdin, from the page's own field through the same shared queue a game's keyboard uses. Enter
   * arrives as 13 because that is what a PC's BIOS buffer holds; a C program reading a line wants
   * 10, and `fgets` looks for nothing else.
   */
  /*
   * The visitor's clock, date and time zone, as the shelf gives a program (web/worker.js): time(),
   * localtime() and clock() read now and here, not the fixed day the gates run on. At normal speed
   * -- this page has no speed control, and an unset one would read as "unlimited".
   */
  installRealClock(prog.M, { speed: () => 100 });
  prog.M.wallClock = () => Date.now() / 1000;
  prog.M.utcOffset = (secs) => -new Date(secs * 1000).getTimezoneOffset() * 60;
  prog.M.isDst = (secs) => {
    const y = new Date(secs * 1000).getFullYear();
    const std = Math.max(new Date(y, 0, 1).getTimezoneOffset(), new Date(y, 6, 1).getTimezoneOffset());
    return new Date(secs * 1000).getTimezoneOffset() < std;
  };
  /* %Z: the zone's short name as the browser knows it, standard or summer ("CET", "CEST"). */
  prog.M.tzName = (dst) => {
    const y = new Date().getFullYear(), jan = new Date(y, 0, 1), jul = new Date(y, 6, 1);
    const summer = jan.getTimezoneOffset() > jul.getTimezoneOffset() ? jul : jan;
    const at = dst ? summer : (summer === jul ? jan : jul);
    return new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' }).formatToParts(at).find((x) => x.type === 'timeZoneName')?.value ?? 'UTC';
  };

  installStdio(prog.M, {
    readChar: () => {
      const c = keyboard.read();
      // Ctrl+D, which the terminal sends as 4 on an empty line: end of file, as a terminal's line
      // discipline reports it -- fgets returns NULL and a `while (fgets(...))` loop ends.
      return c === 4 ? -1 : c === 13 ? 10 : c;
    },
    stdinPending: () => keyboard.pending() > 0,
  });
  if (stdinText) for (const ch of stdinText) keyboard.push(0, ch.charCodeAt(0) & 0xff);
  // Its threads' workers are started by the PAGE (this worker never returns to its event loop).
  if (threads) installThreads(prog.M, { image: threadImage(prog), spawn: (init) => { post('thread', { init }); return null; } });

  /*
   * WHAT THE PROGRAM PRINTS, as it prints it. `prog.run` never returns, so this cannot be collected
   * at the end: a program that prints a line and then loops for ever would show nothing at all, and
   * the loop is exactly when you want to see the line.
   */
  // M.write carries one character per byte (stdio writes bytes); the terminal shows UTF-8 text, so the
  // bytes are decoded here, as a stream: a character split across two writes must still come out whole.
  const write = prog.M.write;
  const utf8 = new TextDecoder();
  prog.M.write = (text) => {
    const s = String(text);
    let shown;
    if (/[^\x00-\xff]/.test(s)) shown = utf8.decode() + s;          // already text (a runtime message)
    else {
      const b = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
      shown = utf8.decode(b, { stream: true });
    }
    if (shown) post('out', { text: shown });
    return write(text);
  };

  /*
   * STOP (P2b.4): every loop that is not proved to end has a safepoint, so the program leaves whatever
   * loop it is in at most ~a millisecond after Stop, and says which function it was in. The page still
   * terminates the worker if this never answers (live.js stop()).
   */
  const stopped = installStopSafepoint(prog, ctrl);

  Atomics.store(ctrl, SLOT.STATE, STATE.RUNNING);
  const t1 = performance.now();
  let code = 0;
  try {
    code = prog.run(argv && argv.length ? argv : ['prog']).code;
  } catch (err) {
    if (err?.message === STOPPED) {
      prog.M.threads?.shutdown();
      Atomics.store(ctrl, SLOT.STATE, STATE.EXITED);
      post('stopped', { fn: stopped.site, ms: performance.now() - t1 });
      return;
    }
    post('threw', { message: String(err && err.message || err) });
    prog.M.threads?.shutdown();
    Atomics.store(ctrl, SLOT.STATE, STATE.ERROR);
    post('done', { code: -1, ms: performance.now() - t1 });
    return;
  }
  // the threads still parked finish with the program
  prog.M.threads?.shutdown();
  Atomics.store(ctrl, SLOT.STATE, STATE.EXITED);
  post('done', { code, ms: performance.now() - t1 });
}
