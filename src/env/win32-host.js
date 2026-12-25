// win32-host.js — user32, gdi32, comctl32, comdlg32 and OLE's streams and pictures for a compiled program, as host functions: MIRAGE's
// (its src/win32), the ones it serves a .exe with, so a program draws the same windows compiled or run as a binary.
//
// The host passes MIRAGE's `win32Apis` and `guestMemory`; this file imports nothing of MIRAGE. What stays PRISM's C is
// kernel32 (src/env/win32-app.c): the units of src/env/win32*.c are compiled with `yields: hostNames(win32Apis)`
// (compile.js), which gives their user32 and gdi32 up.
//
// MIRAGE's functions see an x86 caller: their arguments on the stack, and a window procedure entered by setting EIP
// and returned from through a stub (`mirageReturn`). Here each call gets such a frame in guest memory; the procedure
// recorded by abi.enter() is called with M.icall, EAX pushed as the stub would, and mirageReturn run, until no
// procedure is left to call.
//
// Not served: PE resources (a compiled program has none), and windows shared between threads.

export const HOST_DLLS = ['user32', 'gdi32', 'comctl32', 'comdlg32'];
const STACK = 1 << 18, BLOCK = Symbol('block');
/* Of these DLLs, only what works on the memory and the bitmaps of the others: streams and pictures, with their methods. */
const OLE = { ole32: ['CreateStreamOnHGlobal', 'GetHGlobalFromStream'], oleaut32: ['OleLoadPicture', 'OleLoadPictureEx'] };
const dllOf = (tables, d) => tables.find((t) => t.dll === `${d}.dll`).fns;
const isMethod = (n) => n.includes('::');
const functionsOf = (tables, dlls) => Object.assign({}, ...dlls.map((d) => dllOf(tables, d)),
  ...(dlls.includes('gdi32') ? Object.entries(OLE).map(([d, names]) => Object.fromEntries(Object.entries(dllOf(tables, d)).filter(([n]) => isMethod(n) || names.includes(n)))) : []));
/** MIRAGE names FooA as the DLL exports it; <windows.h> without UNICODE calls it Foo. */
const unsuffixed = (all) => Object.keys(all).filter((n) => n.endsWith('A') && !all[n.slice(0, -1)]).map((n) => n.slice(0, -1));

/** The names the host defines: what the env's own units must yield. win32-names.js keeps them for a build without MIRAGE. */
export function hostNames(win32Apis, dlls = HOST_DLLS) {
  const all = functionsOf(win32Apis({}), dlls);
  return new Set([...Object.keys(all), ...unsuffixed(all), 'CreateWindow'].filter((n) => !isMethod(n)));
}

/*
 * Functions with a POINT passed by value, and which argument it is. A .exe pushes its two words, and MIRAGE's
 * signature counts them as x and y; compiled code passes the address of a copy, as it does for any struct. The
 * LARGE_INTEGERs of a stream's methods, whose first argument is the stream, are the same.
 */
const POINTS = { PtInRect: 1, WindowFromPoint: 0, MonitorFromPoint: 0, 'IStream::Seek': 1, 'IStream::SetSize': 1 };

const ASKS = new Set(['GetMessageA', 'PeekMessageA', 'GetAsyncKeyState', 'GetKeyState', 'GetCursorPos']);

/**
 * Put them in M.rt, before the program's undefined names are bound. `fonts` and `desk` are win32Apis'. `mono()` is the
 * guest's time in seconds, and `block(until)` is called when the program waits (GetMessage on an empty queue): it
 * delivers input and lets time pass, up to `until`. `poll()` is called first by the functions a program that never
 * waits asks for its input with. Returns win32Apis' tables (`tables.input`, `tables.wm`) and `screen()`: the desktop
 * once something has been drawn, { w, h, at, px }, 0xRRGGBB pixels at guest address `at`.
 */
export function installWin32Host(M, { win32Apis, guestMemory, fonts, desk = null, mono, block, poll = null, dlls = HOST_DLLS, say = () => {} }) {
  M.win32Host = true;                                     // user32 is MIRAGE's (d3d9host.js)
  const mod = M.mod, rt = M.rt, tables = win32Apis({ fonts, desk }), all = functionsOf(tables, dlls);
  let screen = null, wake = 0;
  const lx = { pid: 1, phys: (p) => p, alive: () => true, mono, now: () => 0, epoch: 0, wake: null, runNext() {}, threadExits: new Map(),
    onOutput: (_fd, bytes) => say(new TextDecoder().decode(bytes)), romFont: () => null,
    fbView: (w, h) => {
      if (!screen || screen.w !== w || screen.h !== h) {
        if (screen) rt.free(screen.at);
        const at = rt.malloc(w * h * 4);
        screen = { w, h, at, px: new Uint32Array(mod.u8.buffer, mod.u8.byteOffset + at, w * h) };
        screen.px.fill(0);
      }
      return screen.px;
    } };
  const mem = guestMemory(lx, { u8: mod.u8, dv: mod.dv });
  const reg = new Uint32Array(8); reg[4] = rt.malloc(STACK) + STACK - 64;
  const sizes = new Map(), entries = new Map();
  const heapAlloc = (n) => { const p = rt.malloc(Math.max(1, n)); sizes.set(p, n); return p; };
  const heapFree = (p) => { sizes.delete(p); rt.free(p); };
  const entry = (name) => { if (!entries.has(name)) entries.set(name, mod.bindFunc(`win32-host$${name}`, compiled(name)).addr); return entries.get(name); };
  let pending = null;             // the procedure of the program's to call before the API answers
  const x = {
    ...mem, lx, backend: { swapReady: () => true, swap() {} }, sleep: () => 0,
    cpu: { reg, eip: 1 },
    waitUntil: (t) => { if (mono() >= t) return 0; wake = t; return BLOCK; },
    abi: { slot: 4, sp: () => reg[4], setSp: (v) => { reg[4] = v; }, rd: (a) => mem.r32(a), wr: (a, v) => mem.w32(a, v >>> 0), argAt: (i) => reg[4] + 4 + 4 * i,
      enter: (fn, args) => { pending = { fn, args }; },
      // Called synchronously, often inside mirageReturn (a dialog's loop begins as its WM_INITDIALOG ends): below the frame in use.
      modal: (data) => below(() => modalLoop(data)), jump: (fn, args) => procedure({ fn, args }),
      leave: (sp) => { reg[4] = sp; },
      again: () => { throw new Error('win32-host: a message sent to a window of another thread'); } },
    win: { base: 0x400000, path: 'C:\\prog.exe', args: '', heapAlloc, heapFree, heapSize: (p) => sizes.get(p), made: () => false, say,
      load: (name) => ({ name, exports: { get: entry } }), proc: (_module, name) => (name === 2600 ? 0xffff : entry(name)) },   // 2600: mirageReturn, never called by address
  };

  /** A modal dialog's loop, which MIRAGE runs as x86 code for a .exe (createDialog, windows.js). */
  function modalLoop(data) {
    const dlg = mem.r32(data + 4), msg = data + 12;
    while (!mem.r32(data) && call('GetMessageA', [msg, 0, 0, 0])) {
      if (call('IsDialogMessageA', [dlg, msg])) continue;
      call('TranslateMessage', [msg]); call('DispatchMessageA', [msg]);
    }
    call('DestroyWindow', [dlg]);
    return mem.r32(data + 8);
  }
  const below = (run) => { const sp = reg[4]; reg[4] = sp - 256; try { return run(); } finally { reg[4] = sp; } };
  const procedure = ({ fn, args }) => below(() => M.icall(fn, args.map((v) => v | 0)));
  function call(name, args) {
    const [sig, fn] = all[name], a = Array.from(sig, (c, i) => (c === 'i' ? args[i] | 0 : args[i] >>> 0));
    if (poll && ASKS.has(name)) poll();
    for (;;) {
      const sp0 = reg[4], sp = sp0 - 4 * (a.length + 2);
      let r;
      try {
        reg[4] = sp;
        a.forEach((v, i) => mem.w32(sp + 4 + 4 * i, v));
        r = fn(x, ...a);
        while (pending) {
          const p = pending; pending = null;
          const eax = procedure(p);
          reg[4] -= 4; mem.w32(reg[4], eax);
          r = all.mirageReturn[1](x);
        }
      } finally { reg[4] = sp0; }
      if (r !== BLOCK) return r === undefined ? 1 : r;
      block(wake);
    }
  }

  const pointed = (a, at) => [...a.slice(0, at), mem.r32(a[at] >>> 0), mem.r32((a[at] >>> 0) + 4), ...a.slice(at + 1)];
  const compiled = (name) => (name in POINTS ? (...a) => call(name, pointed(a, POINTS[name])) : (...a) => call(name, a));
  for (const name of Object.keys(all)) if (name !== 'mirageReturn' && !isMethod(name)) rt[name] = compiled(name);
  for (const name of unsuffixed(all)) rt[name] = rt[`${name}A`];
  rt.CreateWindow = (...a) => call('CreateWindowExA', [0, ...a]);
  return { tables, call, screen: () => screen };
}
