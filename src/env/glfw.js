// glfw.js — GLFW 3's window, context, input and clock for a program that draws with src/env/gl.js.
//
// A GLFW program owns its loop: it swaps (glfwSwapBuffers), then asks for its events (glfwPollEvents),
// which GLFW hands to the callbacks the program set, and it reads the keys and the cursor as states in
// between (glfwGetKey, glfwGetCursorPos). So this is SDL 2's shape (src/env/sdl2gl.js), not GLUT's:
// the swap is the frame boundary, where a host publishes the picture and paces (`onSwap(index, gl)`),
// and the poll is where the input the host gathered becomes callbacks.
//
// An environment rather than GLFW compiled from its source over the X11 shim: GLFW 3's X11 platform
// needs XRandR, Xinerama, XKB, Xcursor, the X input method and GLX 1.3's FBConfigs before it opens a
// window, none of which a window that is a canvas has any use for, and all of which x11.js and glx.js
// would have to grow. The program's own <GLFW/glfw3.h> stays the header (a target puts its bundled
// include/ on the path, as its build does): GLFW's interface is the header's, its values GLFW 3's.
//
// One window, one monitor (1024x768 at 60 Hz), one context: gl.js's framebuffer, made at the window's
// size by glfwCreateWindow. The window never changes size and is never closed by a window manager;
// glfwWindowShouldClose says what the program set, or that the host asked the program to stop.
//
// Input comes from webhost.js's keyboard queue and mouse (`keyboard`, `mouse`, the objects
// makeKeyboard and makeMouse return): PC set-1 scan codes with their 0xE0 flag, which become GLFW's
// key tokens (US layout, as GLFW names physical keys), and the page's pointer -- reported where it is
// while the cursor is GLFW_CURSOR_NORMAL, captured and summed into an unbounded virtual position while
// it is GLFW_CURSOR_DISABLED, as GLFW 3 defines that mode. Without them (a headless run) there is no
// input. `now()` is the time in ms GLFW's timer counts from (real time by default).

const GLFW = {
  PRESS: 1, RELEASE: 0, REPEAT: 2,
  CURSOR: 0x00033001, STICKY_KEYS: 0x00033002, STICKY_MOUSE_BUTTONS: 0x00033003,
  CURSOR_NORMAL: 0x00034001, CURSOR_HIDDEN: 0x00034002, CURSOR_DISABLED: 0x00034003,
  MOD_SHIFT: 1, MOD_CONTROL: 2, MOD_ALT: 4, MOD_SUPER: 8,
  // glfwGetWindowAttrib
  FOCUSED: 0x00020001, ICONIFIED: 0x00020002, RESIZABLE: 0x00020003, VISIBLE: 0x00020004, DECORATED: 0x00020005,
  CLIENT_API: 0x00022001, CONTEXT_VERSION_MAJOR: 0x00022002, CONTEXT_VERSION_MINOR: 0x00022003, OPENGL_API: 0x00030001,
};

/*
 * PC set-1 scan codes as GLFW 3's key tokens (glfw3.h): printable keys are their US character (letters
 * upper case), the rest GLFW's own numbers. `[plain, extended]`: the 0xE0-prefixed key where it is
 * another one -- the arrows, the navigation block, the right Ctrl and Alt, the keypad's Enter and slash.
 */
const KEYS = {
  0x01: 256, 0x0e: 259, 0x0f: 258, 0x1c: [257, 335], 0x1d: [341, 345], 0x2a: 340, 0x36: 344, 0x38: [342, 346],
  0x39: 32, 0x0c: 45, 0x0d: 61, 0x1a: 91, 0x1b: 93, 0x27: 59, 0x28: 39, 0x29: 96, 0x2b: 92, 0x33: 44, 0x34: 46, 0x35: [47, 331],
  0x37: 332, 0x3a: 280, 0x45: 282, 0x46: 281, 0x4a: 333, 0x4e: 334, 0x57: 300, 0x58: 301, 0x5b: [0, 343], 0x5c: [0, 347],
  0x47: [327, 268], 0x48: [328, 265], 0x49: [329, 266], 0x4b: [324, 263], 0x4c: 325, 0x4d: [326, 262],
  0x4f: [321, 269], 0x50: [322, 264], 0x51: [323, 267], 0x52: [320, 260], 0x53: [330, 261],
};
'1234567890'.split('').forEach((c, i) => { KEYS[0x02 + i] = c.charCodeAt(0); });
for (const [at, row] of [[0x10, 'QWERTYUIOP'], [0x1e, 'ASDFGHJKL'], [0x2c, 'ZXCVBNM']]) row.split('').forEach((c, i) => { KEYS[at + i] = c.charCodeAt(0); });
for (let i = 0; i < 10; i++) KEYS[0x3b + i] = 290 + i;                     // F1..F10
const keyOf = (scan, extended) => { const k = KEYS[scan]; return Array.isArray(k) ? k[extended ? 1 : 0] : k ?? 0; };
const MOD_OF = { 340: GLFW.MOD_SHIFT, 344: GLFW.MOD_SHIFT, 341: GLFW.MOD_CONTROL, 345: GLFW.MOD_CONTROL, 342: GLFW.MOD_ALT, 346: GLFW.MOD_ALT, 343: GLFW.MOD_SUPER, 347: GLFW.MOD_SUPER };

const WINDOW = 0x47f00001, MONITOR = 0x47f00100;
const SCREEN = { w: 1024, h: 768, hz: 60 };

export function installGlfw(M, { onSwap = null, now = null, stop = () => false, keyboard = null, mouse = null } = {}) {
  const gl = M.gl;
  if (!gl) throw new Error('glfw: needs the gl environment');
  const t0 = performance.now();
  const clock = now ?? (() => performance.now() - t0);
  const s = {
    init: false, window: 0, w: 640, h: 480, swaps: 0, close: 0, title: '', interval: 0,
    cursorMode: GLFW.CURSOR_NORMAL, sticky: 0, stickyButtons: 0,
    cb: {}, keys: new Uint8Array(512), buttons: 0, x: 0, y: 0, timeBase: 0, mods: 0,
    user: 0, monitor: 0, vidmode: 0, name: 0, version: 0, clipboard: 0,
  };
  const out = { state: s, get onSwap() { return onSwap; }, set onSwap(f) { onSwap = f; } };
  const mem = () => M.mod.dv;
  const cstr = (str) => { const b = new TextEncoder().encode(`${str}\0`), p = M.rt.malloc(b.length); M.u8.set(b, p); return p; };
  const call = (fn, args) => { if (fn) M.icall(fn, args); };

  /*
   * THE EVENTS since the last poll, as GLFW 3.1 delivers them: a key's callback (key, scancode,
   * action, mods) and, for a press that types a character, the character's (Unicode code point);
   * a button's callback (left 0, right 1, middle 2, as GLFW numbers them); the pointer's position.
   * A key's state is kept for glfwGetKey whether or not a callback is set.
   */
  function poll() {
    if (keyboard) {
      for (let e = keyboard.nextEvent(); e; e = keyboard.nextEvent()) {
        const key = keyOf(e.scan, e.extended);
        const action = e.down ? (key && s.keys[key] === GLFW.PRESS ? GLFW.REPEAT : GLFW.PRESS) : GLFW.RELEASE;
        if (key) {
          if (MOD_OF[key]) s.mods = e.down ? s.mods | MOD_OF[key] : s.mods & ~MOD_OF[key];
          // With sticky keys a released key reads GLFW_PRESS once more (3), so a tap between two reads is seen.
          s.keys[key] = e.down ? GLFW.PRESS : s.sticky ? 3 : GLFW.RELEASE;
          call(s.cb.key, [s.window, key, e.scan | (e.extended ? 0x100 : 0), action, s.mods]);
        }
        if (e.down && e.ascii >= 32 && e.ascii !== 127) call(s.cb.char, [s.window, e.ascii]);
      }
    }
    if (mouse) {
      const { dx, dy } = mouse.take(), b = mouse.state(), at = s.cursorMode === GLFW.CURSOR_DISABLED ? null : mouse.position();
      let moved = false;
      if (at && (at.x !== s.x || at.y !== s.y)) { s.x = at.x; s.y = at.y; moved = true; }
      else if (!at && (dx || dy)) { s.x += dx; s.y += dy; moved = true; }
      if (moved) call(s.cb.cursorPos, [s.window, s.x, s.y]);
      // The page's mask is left, right, middle: GLFW's buttons 0, 1, 2.
      for (let button = 0; button < 3; button++) {
        const bit = 1 << button;
        if ((b & bit) !== (s.buttons & bit)) call(s.cb.mouseButton, [s.window, button, b & bit ? GLFW.PRESS : GLFW.RELEASE, s.mods]);
      }
      s.buttons = b;
    }
  }

  const setCursorMode = (mode) => {
    s.cursorMode = mode;
    // Disabled: the page captures the pointer and reports its motion (MOUSE_MODE 2); else where it is (1).
    mouse?.want(mode === GLFW.CURSOR_DISABLED ? 2 : 1);
  };
  const setter = (name) => (_win, fn) => { const old = s.cb[name] ?? 0; s.cb[name] = fn; return old; };

  Object.assign(M.rt, {
    glfwInit: () => { s.init = true; return 1; },
    glfwTerminate: () => { s.init = false; s.window = 0; },
    glfwGetVersion: (major, minor, rev) => { if (major) mem().setInt32(major, 3, true); if (minor) mem().setInt32(minor, 1, true); if (rev) mem().setInt32(rev, 2, true); },
    glfwGetVersionString: () => (s.version ||= cstr('3.1.2 PRISM')),
    glfwSetErrorCallback: (fn) => { const old = s.cb.error ?? 0; s.cb.error = fn; return old; },

    // The monitor: one, the size the page's canvas is sized for, with one video mode.
    glfwGetPrimaryMonitor: () => MONITOR,
    glfwGetMonitors: (count) => {
      if (count) mem().setInt32(count, 1, true);
      if (!s.monitors) { s.monitors = M.rt.malloc(4); mem().setUint32(s.monitors, MONITOR, true); }
      return s.monitors;
    },
    glfwGetMonitorName: () => (s.name ||= cstr('PRISM')),
    glfwGetMonitorPos: (_m, x, y) => { if (x) mem().setInt32(x, 0, true); if (y) mem().setInt32(y, 0, true); },
    // 1024x768 at 96 dpi: 271x203 mm
    glfwGetMonitorPhysicalSize: (_m, w, h) => { if (w) mem().setInt32(w, 271, true); if (h) mem().setInt32(h, 203, true); },
    glfwGetVideoModes: (_m, count) => { if (count) mem().setInt32(count, 1, true); return M.rt.glfwGetVideoMode(_m); },
    // GLFWvidmode: width, height, redBits, greenBits, blueBits, refreshRate
    glfwGetVideoMode: () => {
      if (!s.vidmode) {
        s.vidmode = M.rt.malloc(24);
        [SCREEN.w, SCREEN.h, 8, 8, 8, SCREEN.hz].forEach((v, i) => mem().setInt32(s.vidmode + 4 * i, v, true));
      }
      return s.vidmode;
    },
    glfwSetMonitorCallback: (fn) => { const old = s.cb.monitor ?? 0; s.cb.monitor = fn; return old; },

    // Hints change nothing: every window has an 8-bit RGB, 24-bit depth, 8-bit stencil context.
    glfwDefaultWindowHints: () => {}, glfwWindowHint: () => {},
    glfwCreateWindow: (w, h, title) => {
      if (s.window) return 0;                         // one window
      s.w = w > 0 ? w : SCREEN.w; s.h = h > 0 ? h : SCREEN.h;
      s.title = title ? M.mod.cstr(title) : '';
      gl.stencilBits = 8;
      gl.resize(s.w, s.h);
      s.window = WINDOW; s.close = 0;
      setCursorMode(GLFW.CURSOR_NORMAL);
      return WINDOW;
    },
    glfwDestroyWindow: () => { s.window = 0; },
    glfwWindowShouldClose: () => (s.close || stop() ? 1 : 0),
    glfwSetWindowShouldClose: (_w, v) => { s.close = v ? 1 : 0; },
    glfwSetWindowTitle: (_w, t) => { s.title = t ? M.mod.cstr(t) : ''; },
    glfwGetWindowPos: (_w, x, y) => { if (x) mem().setInt32(x, 0, true); if (y) mem().setInt32(y, 0, true); },
    glfwSetWindowPos: () => {},
    glfwGetWindowSize: (_w, w, h) => { if (w) mem().setInt32(w, s.w, true); if (h) mem().setInt32(h, s.h, true); },
    glfwSetWindowSize: () => {},
    glfwGetFramebufferSize: (_w, w, h) => { if (w) mem().setInt32(w, s.w, true); if (h) mem().setInt32(h, s.h, true); },
    glfwGetWindowFrameSize: (_w, l, t, r, b) => { for (const p of [l, t, r, b]) if (p) mem().setInt32(p, 0, true); },
    glfwIconifyWindow: () => {}, glfwRestoreWindow: () => {}, glfwShowWindow: () => {}, glfwHideWindow: () => {},
    glfwGetWindowMonitor: () => 0,
    glfwGetWindowAttrib: (_w, a) => ({ [GLFW.FOCUSED]: 1, [GLFW.VISIBLE]: 1, [GLFW.DECORATED]: 1, [GLFW.CLIENT_API]: GLFW.OPENGL_API,
      [GLFW.CONTEXT_VERSION_MAJOR]: 2, [GLFW.CONTEXT_VERSION_MINOR]: 1 })[a] ?? 0,
    glfwSetWindowUserPointer: (_w, p) => { s.user = p; },
    glfwGetWindowUserPointer: () => s.user,
    ...Object.fromEntries([['Pos', 'pos'], ['Size', 'size'], ['Close', 'close'], ['Refresh', 'refresh'], ['Focus', 'focus'],
      ['Iconify', 'iconify']].map(([n, k]) => [`glfwSetWindow${n}Callback`, setter(`win${k}`)])),
    glfwSetFramebufferSizeCallback: setter('fbsize'),

    glfwPollEvents: () => poll(),
    // Nothing else wakes a program waiting for events here: the next turn of its loop is the event.
    glfwWaitEvents: () => poll(),
    glfwPostEmptyEvent: () => {},

    glfwGetInputMode: (_w, mode) => (mode === GLFW.CURSOR ? s.cursorMode : mode === GLFW.STICKY_KEYS ? s.sticky : mode === GLFW.STICKY_MOUSE_BUTTONS ? s.stickyButtons : 0),
    glfwSetInputMode: (_w, mode, value) => {
      if (mode === GLFW.CURSOR) setCursorMode(value);
      else if (mode === GLFW.STICKY_KEYS) s.sticky = value ? 1 : 0;
      else if (mode === GLFW.STICKY_MOUSE_BUTTONS) s.stickyButtons = value ? 1 : 0;
    },
    glfwGetKey: (_w, key) => {
      const v = s.keys[key] ?? 0;
      if (v === 3) { s.keys[key] = GLFW.RELEASE; return GLFW.PRESS; }
      return v === GLFW.PRESS ? GLFW.PRESS : GLFW.RELEASE;
    },
    glfwGetMouseButton: (_w, b) => (b >= 0 && b < 3 && s.buttons & (1 << b) ? GLFW.PRESS : GLFW.RELEASE),
    glfwGetCursorPos: (_w, x, y) => { if (x) mem().setFloat64(x, s.x, true); if (y) mem().setFloat64(y, s.y, true); },
    glfwSetCursorPos: (_w, x, y) => { s.x = x; s.y = y; },
    glfwCreateCursor: () => 0, glfwCreateStandardCursor: () => 0, glfwDestroyCursor: () => {}, glfwSetCursor: () => {},
    glfwSetKeyCallback: setter('key'),
    glfwSetCharCallback: setter('char'),
    glfwSetCharModsCallback: setter('charMods'),
    glfwSetMouseButtonCallback: setter('mouseButton'),
    glfwSetCursorPosCallback: setter('cursorPos'),
    glfwSetCursorEnterCallback: setter('cursorEnter'),
    // The page's pointer has no wheel channel: a scroll callback is kept and never called.
    glfwSetScrollCallback: setter('scroll'),
    glfwSetDropCallback: setter('drop'),
    // No joystick.
    glfwJoystickPresent: () => 0,
    glfwGetJoystickAxes: (_j, count) => { if (count) mem().setInt32(count, 0, true); return 0; },
    glfwGetJoystickButtons: (_j, count) => { if (count) mem().setInt32(count, 0, true); return 0; },
    glfwGetJoystickName: () => 0,
    // A clipboard of the program's own: what it set, and the empty string before.
    glfwSetClipboardString: (_w, p) => { if (s.clipboard) M.rt.free(s.clipboard); s.clipboard = cstr(p ? M.mod.cstr(p) : ''); },
    glfwGetClipboardString: () => (s.clipboard ||= cstr('')),

    // GLFW's timer: seconds since glfwInit, or since the value glfwSetTime gave.
    glfwGetTime: () => clock() / 1000 - s.timeBase,
    glfwSetTime: (t) => { s.timeBase = clock() / 1000 - t; },

    glfwMakeContextCurrent: () => {},
    glfwGetCurrentContext: () => s.window,
    // A frame: what was drawn is published, and the host paces it (the swap interval is the host's 60 Hz).
    glfwSwapBuffers: () => { const n = s.swaps++; if (onSwap) onSwap(n, gl); },
    glfwSwapInterval: (n) => { s.interval = n | 0; },
    glfwExtensionSupported: (p) => {
      const name = p ? M.mod.cstr(p) : '';
      return name && !name.includes(' ') && gl.extensions.split(' ').includes(name) ? 1 : 0;
    },
    // The address of a GL entry point gl.js implements, bound as glXGetProcAddressARB binds it (src/env/glx.js).
    glfwGetProcAddress: (p) => {
      const name = p ? M.mod.cstr(p) : '';
      if (!/^gl/.test(name) || typeof M.rt[name] !== 'function' || !M.mod.bindFunc) return 0;
      const link = `libGL.so$${name}`, known = M.mod.funcs.get(link);
      return (known?.fn ? known : M.mod.bindFunc(link, M.rt[name])).addr;
    },
  });
  M.glfw = s;
  return out;
}

/** The signatures, as GLFW 3.1's glfw3.h declares them (pointers and handles as char *, callbacks too). */
export function glfwBuiltins(T) {
  const P = T.ptr(T.CHAR), I = T.INT, V = T.VOID, D = T.DOUBLE;
  const f = (ret, ...params) => ({ ret, params });
  const out = {
    glfwInit: f(I), glfwTerminate: f(V), glfwGetVersion: f(V, P, P, P), glfwGetVersionString: f(P), glfwSetErrorCallback: f(P, P),
    glfwGetPrimaryMonitor: f(P), glfwGetMonitors: f(P, P), glfwGetMonitorName: f(P, P), glfwGetMonitorPos: f(V, P, P, P),
    glfwGetMonitorPhysicalSize: f(V, P, P, P), glfwGetVideoModes: f(P, P, P), glfwGetVideoMode: f(P, P), glfwSetMonitorCallback: f(P, P),
    glfwDefaultWindowHints: f(V), glfwWindowHint: f(V, I, I),
    glfwCreateWindow: f(P, I, I, P, P, P), glfwDestroyWindow: f(V, P), glfwWindowShouldClose: f(I, P), glfwSetWindowShouldClose: f(V, P, I),
    glfwSetWindowTitle: f(V, P, P), glfwGetWindowPos: f(V, P, P, P), glfwSetWindowPos: f(V, P, I, I), glfwGetWindowSize: f(V, P, P, P),
    glfwSetWindowSize: f(V, P, I, I), glfwGetFramebufferSize: f(V, P, P, P), glfwGetWindowFrameSize: f(V, P, P, P, P, P),
    glfwIconifyWindow: f(V, P), glfwRestoreWindow: f(V, P), glfwShowWindow: f(V, P), glfwHideWindow: f(V, P),
    glfwGetWindowMonitor: f(P, P), glfwGetWindowAttrib: f(I, P, I), glfwSetWindowUserPointer: f(V, P, P), glfwGetWindowUserPointer: f(P, P),
    glfwSetFramebufferSizeCallback: f(P, P, P),
    glfwPollEvents: f(V), glfwWaitEvents: f(V), glfwPostEmptyEvent: f(V),
    glfwGetInputMode: f(I, P, I), glfwSetInputMode: f(V, P, I, I), glfwGetKey: f(I, P, I), glfwGetMouseButton: f(I, P, I),
    glfwGetCursorPos: f(V, P, P, P), glfwSetCursorPos: f(V, P, D, D),
    glfwCreateCursor: f(P, P, I, I), glfwCreateStandardCursor: f(P, I), glfwDestroyCursor: f(V, P), glfwSetCursor: f(V, P, P),
    glfwJoystickPresent: f(I, I), glfwGetJoystickAxes: f(P, I, P), glfwGetJoystickButtons: f(P, I, P), glfwGetJoystickName: f(P, I),
    glfwSetClipboardString: f(V, P, P), glfwGetClipboardString: f(P, P),
    glfwGetTime: f(D), glfwSetTime: f(V, D),
    glfwMakeContextCurrent: f(V, P), glfwGetCurrentContext: f(P), glfwSwapBuffers: f(V, P), glfwSwapInterval: f(V, I),
    glfwExtensionSupported: f(I, P), glfwGetProcAddress: f(P, P),
  };
  for (const n of ['Pos', 'Size', 'Close', 'Refresh', 'Focus', 'Iconify']) out[`glfwSetWindow${n}Callback`] = f(P, P, P);
  for (const n of ['Key', 'Char', 'CharMods', 'MouseButton', 'CursorPos', 'CursorEnter', 'Scroll', 'Drop']) out[`glfwSet${n}Callback`] = f(P, P, P);
  return out;
}
