// sdl2.js — SDL2, for the Open* family.
//
// The 70 entry points OpenTyrian actually CALLS, counted by PRISM's own undefined-symbol report
// rather than by grep, and implemented in the proportions that report gave: half of them are
// bookkeeping (12 joystick queries that answer "no joystick", 8 logging calls, 15 window and
// renderer state setters), and the work is in 13 pixel calls and 7 audio ones.
//
// The pixel path lands on a seam PRISM already has. `SDL_LockTexture` hands the program a buffer,
// `SDL_RenderCopy` names which buffer is the frame and `SDL_RenderPresent` publishes it — the same
// shape as `XPutImage` in x11.js and as writing to 0xA0000 under DOS. Nothing is scaled or blended
// here: the program has already drawn every pixel by the time it presents.
//
// The one real design question is the AUDIO CALLBACK. SDL calls the program's function from another
// thread to fill a buffer, and there are no threads here. So the callback is RECORDED and pulled --
// `pumpAudio()` — which is the same answer safepoints give for the timer: an asynchronous event
// reaches a C program only where the host chooses to reach into it.

const NULLPTR = 0;

import { guestOf, perSpace } from '../runtime/guest.js';
import { sdl2Layout, ptrs } from './sdl2-layout.js';
import { format } from '../runtime/runtime.js';
import { freeRunningClock } from './clock.js';
import { surfaceApi, surfaceBuiltins } from './sdl2-surface.js';
import { imageApi, imageBuiltins } from './sdl2-image.js';
import { renderApi } from './sdl2-render.js';

/*
 * Two event-queue behaviours of SDL 2.24+ a plausible reading gets wrong, named so
 * tools/gate-sdl2-filter.mjs can turn each off and see the real library disagree.
 */
export const SDL2_RULES = { flushOnSetFilter: true, pollSentinel: true };

/*
 * The structures it fills and reads in the program's memory are where the program's SDL 2 headers put them:
 * i386's, or x86-64's when the host's guest says `layout: 'lp64'` (src/env/sdl2-layout.js, held to SDL 2.30's
 * headers by tools/gate-sdl2-abi.mjs). Not covered by the layout: the calls into the program (M.icall), printf's
 * va_list (M.rt.vsnprintf), and SDL_AllocRW below, which is C compiled with the program -- a host running another
 * binary brings those.
 *
 * display:  the one display's size, [w, h] (a desktop of 1024x768 unless the host says otherwise).
 * windowIsDisplay: every window IS the display, whatever size it was asked for -- SDL's Android driver.
 * prefPath: what SDL_GetPrefPath answers, before the organisation and application.
 * vsync:    the display has a vertical blank at this rate (Hz): a renderer made with SDL_RENDERER_PRESENTVSYNC waits for
 *           the next one in SDL_RenderPresent, on the clock, as a phone's does. Off (0) unless the host says so.
 * renderer: the renderer's name as SDL_GetRendererInfo gives it: the platform's ('opengles2' on a phone), which a
 *           program may decide by -- Brogue CE clears each frame only off "software". The drawing stays the software
 *           renderer's arithmetic (src/env/sdl2-render.js) whatever the name.
 * assets:   { name: bytes }, an Android application's assets: SDL_RWFromFile reads a RELATIVE name from them and
 *           nowhere else, as SDL's Android driver reads the APK's (Android_JNI_FileOpen).
 */
export function installSDL2(M, { width = 0, height = 0, onPresent = null, keyboard = null,
                                clock = freeRunningClock(), display = [1024, 768], windowIsDisplay = false,
                                prefPath = './', assets = null, vsync = 0, renderer = 'software' } = {}) {
  const G = guestOf(M);
  // The structures where the program's SDL headers put them: i386, or LP64 for an x86-64 program (src/env/sdl2-layout.js).
  const L = sdl2Layout(G), { getP, setP } = ptrs(G, L);
  const A = L.audioSpec, CVT = L.audioCVT, DM = L.displayMode, RI = L.rendererInfo;
  const bytesAt = (p, n) => G.view(p, n) ?? G.copyIn(p, n);      // guest bytes, to read now
  const enc = new TextEncoder();
  const POLLSENTINEL = 0x7f00;
  const typeOf = (e) => (e[0] | (e[1] << 8) | (e[2] << 16) | (e[3] << 24)) >>> 0;

  const state = {
    textures: new Map(),     // handle -> { w, h, format, bpp, pixels, pitch }
    window: 0, renderer: 0,
    frame: null,             // the last presented texture, as a JS view
    frames: 0,
    clock,                   // SDL_GetTicks and SDL_Delay are two views of THIS, see env/clock.js
    audio: null,             // { callback, userdata, spec, silence }
    events: [],
    initFlags: 0, ignored: new Set(),
    // The pointer as the program sees it: position, SDL button mask (1 left, 2 middle, 4 right), motion not yet read.
    mouse: { x: 0, y: 0, buttons: 0, relX: 0, relY: 0 }, relative: false, onRelative: null,
    textInput: true,
    quit: false,
    filter: 0, filterData: 0, // SDL_SetEventFilter's callback and its userdata
    sentinelPending: false,  // an SDL_POLLSENTINEL is in the queue (see SDL_PollEvent)
  };
  /*
   * The program's addresses this library keeps, one set an address space (perSpace); `state` reads and writes
   * the running program's. surfaces: surface -> { w, h, pitch, pixels, bpp }; surfaceSide: what SDL keeps beside
   * one; filterEvent: the 56-byte event a filter is shown. A host may assign `error` an address of its own.
   */
  const kept = perSpace(G, () => ({ surfaces: new Map(), formats: new Map(), surfaceSide: new Map(), error: 0, keyNames: {}, displayName: null,
    cursors: null, cursor: 0, filterEvent: 0, keyState: 0 }));
  for (const k of Object.keys(kept())) Object.defineProperty(state, k, { enumerable: true, get: () => kept()[k], set: (v) => { kept()[k] = v; } });
  M.sdl = state;
  /*
   * Every event enters the queue here, as every event enters SDL's through SDL_PushEvent: the filter
   * sees it first (in guest memory, where it may change it) and a zero keeps it out. 1 if queued.
   */
  const enqueue = (e) => {
    if (state.filter) {
      state.filterEvent ||= G.malloc(56);
      G.copyOut(state.filterEvent, e);
      if (!M.icall(state.filter, [state.filterData, state.filterEvent])) return 0;
      e = G.copyIn(state.filterEvent, 56);
    }
    if (((e[0] | (e[1] << 8)) >>> 0) === POLLSENTINEL) state.sentinelPending = true;
    state.events.push(e);
    return 1;
  };

  let nextHandle = 0x51000000;
  const handle = () => (nextHandle += 16);

  const cstr = (p) => (p ? G.cstr(p) : '');
  const intern = (s) => G.string(s);
  const setErr = (s) => { state.error = intern(s); return -1; };

  /* Surfaces, formats, palettes and blits: src/env/sdl2-surface.js. */
  const surfaces = surfaceApi(M, state, { setErr, intern, cstr });
  const bytesPerPixel = (format) => surfaces.LAYOUT[format >>> 0]?.[1] ?? 0;
  /* SDL's software renderer, for a program that composes its frame: src/env/sdl2-render.js. */
  const render = renderApi(M, state, { setErr, surfaces });

  /*
   * SDL_RWops: a stream over a block of the program's own memory, or over a file. A handle here is
   * a number the program only hands back; what it names is kept on this side.
   */
  const streams = new Map();
  /*
   * A stream the PROGRAM made (SDL_AllocRW, then its own size, seek, read, write and close): every
   * pointer that is not one of these handles. Its functions are at the head of SDL_RWops.
   */
  const own = (rw) => rw !== 0 && !streams.has(rw);
  const { size: RW_SIZE, seek: RW_SEEK, read: RW_READ, write: RW_WRITE, close: RW_CLOSE } = L.rwops;
  const fn = (rw, at) => getP(rw + at);
  const streamBytes = (st) => (st.data ? st.data : G.view(st.mem, st.size) ?? G.copyIn(st.mem, st.size));
  /* A named file whole: stdio's in-memory store, or, under the kernel environment, its files. */
  const fileBytes = (name) => {
    if (M.files) { const key = M.files.find(name, { guess: false }); return key === null ? null : M.files.store.get(key); }
    return M.hostFiles?.read(name) ?? null;
  };
  const fileWrite = (name, bytes) => {
    if (M.files) M.files.store.set(M.files.norm(name), bytes);
    else M.hostFiles?.write(name, bytes);
  };
  const closeStream = (rw) => {
    const st = streams.get(rw);
    if (!st) return -1;
    if (st.write && st.name) fileWrite(st.name, st.data.slice(0, st.size));
    streams.delete(rw);
    return 0;
  };

  /* The keyboard as SDL_GetKeyboardState shows it, and the modifiers a key event reports. */
  const KEYS = 512;
  let modState = 0;
  const keyArray = () => { if (!state.keyState) { state.keyState = G.malloc(KEYS); G.fill(state.keyState, KEYS, 0); } return state.keyState; };

  /* Timers. SDL runs them on a thread; here the due ones run where the program yields to SDL. */
  const timers = new Map();
  let nextTimer = 1;
  const pumpTimers = () => {
    if (!timers.size) return;
    const now = state.clock.now();
    for (const [id, t] of timers) {
      if (now < t.due) continue;
      const next = M.icall(t.callback, [t.interval, t.param]) >>> 0;
      if (!next) timers.delete(id); else { t.interval = next; t.due = now + next; }
    }
  };

  /*
   * THE AUDIO THREAD, WITHOUT A THREAD: the buffers due by the clock are asked of the program's
   * callback where it yields to SDL. A program may WAIT on what its callback does -- SDLPoP holds a
   * scene until the callback reports its sound finished -- so this runs whether or not anybody
   * listens; a listener (state.onAudio) is handed the newest buffers only.
   */
  const pumpAudioDue = () => {
    const a = state.audio;
    if (!a || a.locks || a.paused || !a.callback || !a.spec.freq || !a.spec.samples) return;
    const due = Math.floor(((state.clock.now() - a.t0) * a.spec.freq) / (1000 * a.spec.samples)) + 1;
    while (a.done < due) {
      if (!a.buffer) a.buffer = G.malloc(a.size);
      G.fill(a.buffer, a.size, a.silence);
      a.done++;
      M.icall(a.callback, [a.userdata, a.buffer, a.size]);
      if (state.onAudio && due - a.done < 2) state.onAudio(a.buffer, a.spec.samples, a.spec);
      if (!state.audio || state.audio.paused) break;       // the callback may stop the device itself
    }
  };
  const pump = () => { pumpTimers(); pumpAudioDue(); };
  /*
   * SDL_render.c's UpdateLogicalSize, without integer scaling: the aspect ratios equal (within 1e-4)
   * scale by width; a wider logical size letterboxes, a narrower one gets side bars, the bars centred
   * by integer division. Float arithmetic where SDL's is float.
   */
  const logicalGeometry = () => {
    const w = state.winW | 0, h = state.winH | 0, lw = state.logicalW | 0, lh = state.logicalH | 0;
    if (!lw || !lh) return { scale: 1, x: 0, y: 0, w, h };
    const f = Math.fround, want = f(lw / lh), real = f(w / h);
    if (Math.abs(want - real) < 0.0001) return { scale: f(w / lw), x: 0, y: 0, w, h };
    if (want > real) {
      const scale = f(w / lw), vh = Math.floor(f(lh * scale));
      return { scale, x: 0, y: ((h - vh) / 2) | 0, w, h: vh };
    }
    const scale = f(h / lh), vw = Math.floor(f(lw * scale));
    return { scale, x: ((w - vw) / 2) | 0, y: 0, w: vw, h };
  };
  state.pump = pump;

  const api = {
    // ---------------------------------------------------------------- core
    SDL_Init: (flags) => { state.initFlags |= flags >>> 0; return 0; },
    SDL_InitSubSystem: () => 0,
    SDL_QuitSubSystem: () => 0,
    SDL_Quit: () => 0,
    SDL_GetError: () => state.error,
    SDL_SetHint: () => 1,
    /*
     * A clock that actually moves, because OpenTyrian paces itself with it: 29 calls, more than any
     * other SDL function in the program.
     */
    SDL_GetTicks: () => { pump(); return state.clock.now(); },
    // A millisecond counter is the resolution this clock has; the frequency says so.
    SDL_GetPerformanceCounter: () => { pump(); return BigInt(state.clock.now()); },
    SDL_GetPerformanceFrequency: () => 1000n,
    // What was initialised: every subsystem is always there, so it is whatever was asked for.
    SDL_WasInit: (flags) => (flags ? flags & state.initFlags : state.initFlags) >>> 0,
    prism_SDL_SetErrorText: (text) => { state.error = intern(cstr(text)); },
    // One display, the page: a 1024x768 desktop at 60 Hz, 32-bit, unless the host gave another size.
    SDL_GetDesktopDisplayMode: (_i, mode) => {
      G.set32(mode + DM.format, 0x16161804); G.set32(mode + DM.w, display[0]); G.set32(mode + DM.h, display[1]);
      G.set32(mode + DM.refresh_rate, 60); setP(mode + DM.driverdata, 0);
      return 0;
    },
    /*
     * The mode a window would go fullscreen in: SDL takes the closest display mode at least the
     * window's size -- here the one mode, the desktop's -- and with none, zeroes the mode and fails
     * (gate-sdl2-render).
     */
    SDL_GetWindowDisplayMode: (_w, mode) => {
      if (!mode) return setErr('Parameter \'mode\' is invalid');
      if ((state.winW | 0) > display[0] || (state.winH | 0) > display[1]) { G.fill(mode, 20, 0); return setErr("Couldn't find display mode match"); }
      return api.SDL_GetDesktopDisplayMode(0, mode);
    },
    // No image file is written here, as in the SDL 1.2 shim: a failure SDL can give, the stream closed if asked.
    SDL_SaveBMP_RW: (_s, rw, freedst) => { if (rw && freedst) api.SDL_RWclose(rw); return setErr('SDL_SaveBMP: no files are written here'); },
    SDL_GetDisplayName: () => (state.displayName ??= intern('PRISM')),
    // The one display has the one mode, the desktop's; SDL's range errors otherwise.
    SDL_GetNumDisplayModes: (i) => ((i | 0) === 0 ? 1 : setErr('displayIndex must be in the range 0 - 0')),
    SDL_GetDisplayMode: (i, k, mode) => {
      if ((i | 0) !== 0) return setErr('displayIndex must be in the range 0 - 0');
      if ((k | 0) !== 0) return setErr('index must be in the range of 0 - 0');
      return api.SDL_GetDesktopDisplayMode(0, mode);
    },
    SDL_GetWindowID: (w) => (w ? 1 : 0),
    // The pointer belongs to the page, which captures it on a click; nothing to grab or move here.
    SDL_SetWindowGrab: () => {},
    SDL_WarpMouseInWindow: () => {},
    // Which kinds of event are delivered: all, and a query answers so; an IGNORE is kept and honoured.
    SDL_EventState: (type, st) => {
      const was = state.ignored.has(type >>> 0) ? 0 : 1;
      if (st === 0) state.ignored.add(type >>> 0); else if (st === 1) state.ignored.delete(type >>> 0);
      return was;
    },
    SDL_GetKeyName: (key) => {
      const name = keyName(key >>> 0);
      return (state.keyNames[name] ??= intern(name));
    },
    SDL_GetKeyFromName: (p) => keyFromName(cstr(p)),
    SDL_GetVersion: (ver) => { G.copyOut(ver, Uint8Array.of(2, 0, 22)); },   // headers-sdl2.js's own
    SDL_free: (p) => G.free(p),
    SDL_memset: (p, c, n) => M.rt.memset(p, c, n),
    SDL_strlen: (p) => M.rt.strlen(p),
    SDL_AddTimer: (interval, callback, param) => {
      const id = nextTimer++;
      timers.set(id, { interval: interval >>> 0, callback, param, due: state.clock.now() + (interval >>> 0) });
      return id;
    },
    SDL_RemoveTimer: (id) => (timers.delete(id | 0) ? 1 : 0),
    /*
     * Delay writes to the SAME clock GetTicks reads, and the host decides what waiting costs.
     *
     * This used to return 0 and do nothing, on the argument that the guest's clock keeps running so
     * its pacing logic still sees time pass. Time did pass; the deadline never arrived any sooner
     * for it. A limiter written as "sleep a little, ask again" is then a spin, and OpenTyrian's ran
     * 487 million times over 200 frames -- 96% of the wall clock, against 1.1 s of actual game work.
     */
    SDL_Delay: (ms) => { state.clock.delay(ms | 0); pump(); return 0; },
    SDL_ShowSimpleMessageBox: (_flags, title, msg) => {
      M.write(`[SDL messagebox] ${cstr(title)}: ${cstr(msg)}\n`);
      return 0;
    },
    SDL_strlcpy: (dst, src, maxlen) => {
      const s = cstr(src), n = Math.min(s.length, Math.max(0, (maxlen | 0) - 1));
      if (maxlen > 0) G.copyOut(dst, Uint8Array.from({ length: n + 1 }, (_, i) => (i < n ? s.charCodeAt(i) : 0)));
      return s.length;
    },
    SDL_vsnprintf: (dst, n, fmt, ap) => M.rt.vsnprintf(dst, n, fmt, ap),

    // ---------------------------------------------------------------- logging
    SDL_Log: (fmt, va) => { M.write('[SDL] ' + format(M, fmt, va ?? []) + '\n'); },
    SDL_LogDebug: (_c, fmt, va) => { M.write('[SDL debug] ' + format(M, fmt, va ?? []) + '\n'); },
    SDL_LogWarn: (_c, fmt, va) => { M.write('[SDL warn] ' + format(M, fmt, va ?? []) + '\n'); },
    SDL_LogError: (_c, fmt, va) => { M.write('[SDL error] ' + format(M, fmt, va ?? []) + '\n'); },
    SDL_LogMessageV: (_c, _p, fmt, ap) => { M.rt.vprintf(fmt, ap); },
    SDL_LogSetPriority: () => 0,

    // ---------------------------------------------------------------- window and renderer
    SDL_CreateWindow: (_t, _x, _y, w, h) => {
      state.window = handle();
      [state.winW, state.winH] = windowIsDisplay ? display : [w | 0, h | 0];
      return state.window;
    },
    SDL_DestroyWindow: () => { state.window = 0; },
    SDL_ShowWindow: () => 0,
    SDL_SetWindowSize: (_w, w, h) => { if (!windowIsDisplay) { state.winW = w | 0; state.winH = h | 0; } },
    SDL_SetWindowPosition: () => 0,
    SDL_SetWindowFullscreen: () => 0,
    SDL_GetWindowSize: (_w, wp, hp) => {
      if (wp) G.set32(wp, state.winW | 0);
      if (hp) G.set32(hp, state.winH | 0);
    },
    SDL_GetWindowDisplayIndex: () => 0,
    SDL_GetWindowPosition: (_w, xp, yp) => { if (xp) G.set32(xp, 0); if (yp) G.set32(yp, 0); },
    // The page is no driver SDL knows: Dear ImGui then reads the mouse from events, as the page gives it.
    SDL_GetCurrentVideoDriver: () => intern('prism'),
    // The page does not say how dense its pixels are: an error, as SDL answers a driver that cannot.
    SDL_GetDisplayDPI: () => { state.error = intern('That operation is not supported'); return -1; },
    SDL_GetWindowWMInfo: () => { state.error = intern("Video driver doesn't support window manager information"); return 0; },
    SDL_Vulkan_GetDrawableSize: (w, wp, hp) => api.SDL_GetWindowSize(w, wp, hp),
    // The cursor: one object per system cursor, the one set kept (the page draws its own pointer).
    SDL_CreateSystemCursor: (id) => { state.cursors ??= new Map(); if (!state.cursors.has(id)) state.cursors.set(id, G.malloc(4)); return state.cursors.get(id); },
    SDL_SetCursor: (c) => { if (c) state.cursor = c; },
    // No cursor until one is set: what SDL reports with no default cursor of the driver's.
    SDL_GetCursor: () => state.cursor,
    // A cursor from a bitmap and mask, or from a surface: the page draws its own, so only its identity counts.
    SDL_CreateCursor: () => G.malloc(4),
    SDL_CreateColorCursor: () => G.malloc(4),
    SDL_FreeCursor: () => 0,
    // No pointer beyond the window: the global state is the window's, and capture is not available.
    SDL_GetGlobalMouseState: (xp, yp) => api.SDL_GetMouseState(xp, yp),
    SDL_CaptureMouse: () => { state.error = intern('That operation is not supported'); return -1; },
    SDL_GetKeyboardFocus: () => state.window || NULLPTR,
    SDL_GetMouseFocus: () => state.window || NULLPTR,
    // The clipboard is the program's own (a copy, as SDL_GetClipboardText gives one, freed with SDL_free).
    SDL_SetClipboardText: (p) => { state.clipboard = p ? cstr(p) : ''; return 0; },
    SDL_GetClipboardText: () => {
      const s = state.clipboard ?? '', p = G.malloc(s.length + 1);      // the bytes it was given, one a character
      G.copyOut(p, Uint8Array.from({ length: s.length + 1 }, (_, i) => (i < s.length ? s.charCodeAt(i) : 0)));
      return p;
    },
    SDL_HasClipboardText: () => (state.clipboard ? 1 : 0),
    SDL_OpenURL: () => { state.error = intern('That operation is not supported'); return -1; },
    SDL_GetNumVideoDisplays: () => 1,
    /** One display, the size of the window the program asked for. */
    SDL_GetDisplayBounds: (_i, rect) => {
      if (!rect) return -1;
      G.set32(rect, 0); G.set32(rect + 4, 0);
      G.set32(rect + 8, state.winW || 640);
      G.set32(rect + 12, state.winH || 400);
      return 0;
    },
    SDL_CreateRenderer: (_w, _i, flags) => { state.vsync = !!(flags & 0x4) && vsync > 0; return (state.renderer = handle()); },
    /* One renderer, which can draw into a texture: software, or accelerated under the platform's name. */
    SDL_GetRendererInfo: (_r, info) => {
      if (!info) return -1;
      G.fill(info, RI.sizeof, 0);
      setP(info + RI.name, intern(renderer));
      G.set32(info + RI.flags, (renderer === 'software' ? 0x1 : 0x2) | 0x8 | (state.vsync ? 0x4 : 0));  // SOFTWARE or ACCELERATED, TARGETTEXTURE, PRESENTVSYNC
      G.set32(info + RI.num_texture_formats, 1);
      G.set32(info + RI.texture_formats, 0x16161804);          // SDL_PIXELFORMAT_RGB888
      return 0;
    },
    SDL_GetRendererOutputSize: (_r, wp, hp) => {
      if (wp) G.set32(wp, state.winW | 0);
      if (hp) G.set32(hp, state.winH | 0);
      return 0;
    },
    SDL_GL_GetDrawableSize: (_w, wp, hp) => {
      if (wp) G.set32(wp, state.winW | 0);
      if (hp) G.set32(hp, state.winH | 0);
    },
    SDL_GetWindowFlags: () => 0,
    SDL_RenderGetLogicalSize: (_r, wp, hp) => {
      if (wp) G.set32(wp, state.logicalW | 0);
      if (hp) G.set32(hp, state.logicalH | 0);
    },
    // What SDL's UpdateLogicalSize makes of a logical size (gate-sdl2-render): a float scale, and a
    // viewport kept in output pixels and given back divided by that scale, truncated -- 1024 over
    // 3.2f is 319. Abuse scales its mouse by both.
    SDL_RenderGetScale: (_r, xp, yp) => {
      const g = logicalGeometry();
      if (xp) G.setf32(xp, g.scale);
      if (yp) G.setf32(yp, g.scale);
    },
    SDL_RenderGetViewport: (_r, rect) => {
      if (!rect) return;
      const g = logicalGeometry();
      [g.x, g.y, g.w, g.h].forEach((v, k) => G.set32(rect + 4 * k, Math.floor(v / g.scale)));
    },
    SDL_RenderSetIntegerScale: () => 0,
    /*
     * A texture as the render target: what SDL_RenderCopy then draws lands in that texture instead
     * of on the display. SDLPoP uses it to double its picture before the final stretch.
     */
    SDL_SetRenderTarget: (_r, t) => {
      if (t && !state.textures.has(t)) return setErr('Invalid texture');
      state.target = t ? state.textures.get(t) : null;
      return 0;
    },
    SDL_DestroyRenderer: () => { state.renderer = 0; },
    SDL_RenderClear: () => {
      const t = state.target;
      if (!t) return render.clear();
      G.fill(t.pixels, t.pitch * t.h, 0);
      t.argb = null;
      return 0;
    },
    SDL_ShowCursor: () => 0,
    // Relative mode: the host captures the pointer and reports motion only (state.onRelative).
    SDL_SetRelativeMouseMode: (on) => { state.relative = !!on; state.onRelative?.(state.relative); return 0; },
    SDL_GetRelativeMouseMode: () => (state.relative ? 1 : 0),

    // ---------------------------------------------------------------- textures: the frame
    SDL_CreateTexture: (_r, format, _access, w, h) => {
      const bpp = bytesPerPixel(format >>> 0);
      const pitch = (w | 0) * bpp;
      const pixels = G.malloc(pitch * (h | 0));
      G.fill(pixels, pitch * (h | 0), 0);
      const t = handle();
      state.textures.set(t, { w: w | 0, h: h | 0, format: format >>> 0, bpp, pixels, pitch });
      return t;
    },
    SDL_DestroyTexture: (t) => {
      const tx = state.textures.get(t);
      if (tx) { G.free(tx.pixels); state.textures.delete(t); }
    },
    SDL_QueryTexture: (t, fp, ap, wp, hp) => {
      const tx = state.textures.get(t);
      if (!tx) return setErr('invalid texture');
      if (fp) G.set32(fp, tx.format);
      if (ap) G.set32(ap, 1);
      if (wp) G.set32(wp, tx.w);
      if (hp) G.set32(hp, tx.h);
      return 0;
    },
    /*
     * The program writes its frame here itself. A streaming texture IS a buffer plus a pitch, so
     * handing over the real ones is not a shortcut -- it is what SDL does.
     */
    SDL_LockTexture: (t, _rect, pixelsOut, pitchOut) => {
      const tx = state.textures.get(t);
      if (!tx) return setErr('invalid texture');
      tx.argb = null;                       // the renderer's decoded copy (sdl2-render.js) is stale from here
      if (pixelsOut) setP(pixelsOut, tx.pixels);
      if (pitchOut) G.set32(pitchOut, tx.pitch);
      return 0;
    },
    SDL_UnlockTexture: () => 0,
    SDL_RenderCopy: (_r, t, srcp, dstp) => {
      const tx = state.textures.get(t) ?? null, to = state.target;
      if (!to) {
        const composed = render.copy(t, srcp, dstp);
        if (composed !== null) return composed;
        state.current = tx;
        return 0;
      }
      if (!tx) return setErr('Invalid texture');
      if (tx.bpp !== to.bpp) return setErr('SDL_RenderCopy between textures of different formats is not supported');
      to.argb = null;
      // The whole texture onto the whole target, nearest pixel.
      for (let y = 0; y < to.h; y++) {
        const from = bytesAt(tx.pixels + Math.floor((y * tx.h) / to.h) * tx.pitch, tx.w * tx.bpp), line = new Uint8Array(to.w * tx.bpp);
        for (let x = 0; x < to.w; x++) {
          const a = Math.floor((x * tx.w) / to.w) * tx.bpp, at = x * tx.bpp;
          for (let k = 0; k < tx.bpp; k++) line[at + k] = from[a + k];
        }
        G.copyOut(to.pixels + y * to.pitch, line);
      }
      return 0;
    },
    /** Publish. Everything above this line only prepared bytes; this is where a frame exists. */
    SDL_RenderPresent: () => {
      if (state.vsync) {
        const period = 1000 / vsync, now = state.clock.now();
        state.clock.delay(Math.max(1, Math.ceil((Math.floor(now / period) + 1) * period - now)));
      }
      pump();
      const tx = state.current;
      if (state.composing) state.frame = render.present();
      else if (!tx) return;
      else state.frame = {
        w: tx.w, h: tx.h, bpp: tx.bpp, format: tx.format,
        bytes: G.copyIn(tx.pixels, tx.pitch * tx.h), pitch: tx.pitch,
      };
      state.frames++;
      if (onPresent) onPresent(state.frame, state.frames);
    },

    /*
     * ------------------------------------------- what Jump 'n Bump's SDL 2 port adds
     *
     * Two groups, and the split is the interesting part. SDL_CreateWindowAndRenderer,
     * SDL_UpdateTexture, SDL_ConvertSurfaceFormat and SDL_SetPaletteColors are SDL2's own; the rest
     * are names SDL2 KEPT from 1.2, with the same meaning -- which is exactly why the two versions
     * cannot share one table. Same name, same intent, different structs behind them.
     */
    SDL_CreateWindowAndRenderer: (w, h, _flags, winOut, rendOut) => {
      state.window = handle();
      state.winW = w | 0; state.winH = h | 0;
      state.renderer = handle();
      if (winOut) setP(winOut, state.window);
      if (rendOut) setP(rendOut, state.renderer);
      return 0;
    },
    SDL_RenderSetLogicalSize: (_r, w, h) => { state.logicalW = w | 0; state.logicalH = h | 0; return 0; },
    SDL_SetWindowTitle: () => 0,
    SDL_SetWindowIcon: () => 0,

    /*
     * The upload path this port uses instead of locking a texture: it hands over a whole buffer and
     * a pitch, so the bytes are copied into the texture's own store and RenderCopy/RenderPresent
     * publish it exactly as they do for the locked path.
     */
    SDL_UpdateTexture: (tex, _rect, pixels, pitch) => {
      const t = state.textures.get(tex);
      if (!t || !pixels) return -1;
      t.argb = null;
      const src = pitch | 0, dst = t.pitch, n = Math.min(src, dst);
      for (let y = 0; y < t.h; y++) {
        G.move(t.pixels + y * dst, pixels + y * src, n);
      }
      return 0;
    },

    SDL_GetMouseState: (xp, yp) => {
      const m = state.mouse;
      if (xp) G.set32(xp, m.x);
      if (yp) G.set32(yp, m.y);
      return m.buttons >>> 0;
    },
    SDL_GetRelativeMouseState: (xp, yp) => {
      const m = state.mouse;
      if (xp) G.set32(xp, m.relX);
      if (yp) G.set32(yp, m.relY);
      m.relX = 0; m.relY = 0;
      return m.buttons >>> 0;
    },
    /* No audio thread: the callback runs inside SDL's calls, and not while the program holds the lock (pumpAudioDue). */
    SDL_LockAudio: () => { if (state.audio) state.audio.locks = (state.audio.locks ?? 0) + 1; },
    SDL_UnlockAudio: () => { if (state.audio?.locks) state.audio.locks--; },

    // ---------------------------------------------------------------- events
    SDL_PollEvent: (evt) => {
      pump();
      // With NULL it only asks whether one is waiting, and leaves it there (SDL_PeepEvents with
      // SDL_PEEKEVENT): Abuse's IsPending asks so before each event it reads.
      if (!evt) return state.events.some((e) => typeOf(e) !== POLLSENTINEL) ? 1 : 0;
      /*
       * SDL 2.24 ends a poll cycle with a sentinel: the first poll of a cycle queues an
       * SDL_POLLSENTINEL behind what is waiting -- through the filter, which sees it -- and the poll
       * that reaches it answers 0. Only a filter can tell (tests/sdl2/filter.c: three calls, not two).
       */
      if (!state.sentinelPending && SDL2_RULES.pollSentinel) {
        const s = new Uint8Array(56), d = new DataView(s.buffer);
        d.setUint32(0, POLLSENTINEL, true); d.setUint32(4, state.clock.now() >>> 0, true);
        enqueue(s);
      }
      const e = state.events.shift();
      if (!e) return 0;
      if (typeOf(e) === POLLSENTINEL) { state.sentinelPending = false; return 0; }
      G.fill(evt, 56, 0); G.copyOut(evt, e);
      return 1;
    },
    SDL_PumpEvents: () => { pump(); },
    // Every queued event whose type is in [min, max] goes.
    SDL_FlushEvents: (min, max) => {
      const keep = state.events.filter((e) => { const t = typeOf(e); return t < (min >>> 0) || t > (max >>> 0); });
      state.events.splice(0, state.events.length, ...keep);
      state.sentinelPending = keep.some((e) => typeOf(e) === POLLSENTINEL);
    },
    SDL_PushEvent: (evt) => (evt ? enqueue(G.copyIn(evt, 56)) : 0),
    // A new filter empties the queue -- what was waiting is gone, not filtered (tests/sdl2/filter.c).
    SDL_SetEventFilter: (filter, userdata) => {
      state.filter = filter || 0; state.filterData = userdata || 0;   // addresses: no 32-bit cut (an x86-64 program's)
      if (SDL2_RULES.flushOnSetFilter) { state.events.length = 0; state.sentinelPending = false; }
    },
    // Numbers for a program's own events, from SDL_USEREVENT up to SDL_LASTEVENT; (Uint32)-1 when none.
    SDL_RegisterEvents: (n) => {
      n |= 0;
      state.userEvents ??= 0x8000;
      if (n <= 0 || state.userEvents + n > 0xffff) return 0xffffffff;
      state.userEvents += n;
      return state.userEvents - n;
    },
    SDL_GetEventFilter: (fp, up) => {
      if (fp) setP(fp, state.filter);
      if (up) setP(up, state.filterData);
      return state.filter ? 1 : 0;
    },
    SDL_GetKeyboardState: (numkeys) => {
      if (numkeys) G.set32(numkeys, KEYS);
      return keyArray();
    },
    SDL_SetTextInputRect: () => 0,
    // Text input is ON from the start, as SDL 2 starts it with its video (SDL_VideoInit).
    SDL_StartTextInput: () => { state.textInput = true; },
    SDL_StopTextInput: () => { state.textInput = false; },
    SDL_IsTextInputActive: () => (state.textInput ? 1 : 0),
    SDL_GetScancodeName: (sc) => intern(scancodeName(sc | 0)),
    SDL_GetScancodeFromName: (name) => scancodeFromName(cstr(name)),

    // ---------------------------------------------------------------- joystick: there is none
    SDL_NumJoysticks: () => 0,
    SDL_JoystickOpen: () => NULLPTR,
    SDL_JoystickClose: () => 0,
    SDL_JoystickName: () => intern('none'),
    SDL_JoystickNumAxes: () => 0,
    SDL_JoystickNumButtons: () => 0,
    SDL_JoystickNumHats: () => 0,
    SDL_JoystickGetAxis: () => 0,
    SDL_JoystickGetButton: () => 0,
    SDL_JoystickGetHat: () => 0,
    SDL_JoystickUpdate: () => 0,
    SDL_JoystickEventState: () => 0,
    SDL_JoystickRumble: () => -1,
    // Game controllers and force feedback: none, said the way SDL says it.
    SDL_IsGameController: () => 0,
    SDL_GameControllerOpen: () => NULLPTR,
    SDL_GameControllerClose: () => 0,
    SDL_GameControllerFromInstanceID: () => NULLPTR,
    SDL_GameControllerRumble: () => -1,
    SDL_GameControllerGetAxis: () => 0,
    SDL_GameControllerGetButton: () => 0,
    SDL_GameControllerAddMapping: () => 0,
    SDL_GameControllerAddMappingsFromRW: (rw, freerw) => { if (rw && freerw) closeStream(rw); return rw ? 0 : -1; },
    SDL_HapticOpen: () => NULLPTR,
    // No joystick or controller is ever opened, so these are never handed one; SDL's answers for a bad one.
    SDL_JoystickInstanceID: () => -1,
    SDL_JoystickCurrentPowerLevel: () => -1,
    SDL_GameControllerGetJoystick: () => NULLPTR,
    SDL_GameControllerMapping: () => NULLPTR,
    SDL_GameControllerName: () => NULLPTR,
    SDL_HapticOpenFromJoystick: () => NULLPTR,
    SDL_HapticClose: () => 0,
    SDL_HapticSetAutocenter: () => -1,
    SDL_GetPreferredLocales: () => { state.error = intern('That operation is not supported'); return NULLPTR; },
    SDL_HapticRumbleInit: () => -1,
    SDL_HapticRumblePlay: () => -1,

    // ---------------------------------------------------------------- streams
    SDL_RWFromConstMem: (mem, size) => { const rw = handle(); streams.set(rw, { mem, size: size | 0, pos: 0 }); return rw; },
    SDL_RWFromMem: (mem, size) => { const rw = handle(); streams.set(rw, { mem, size: size | 0, pos: 0, writable: true }); return rw; },
    SDL_RWFromFile: (file, mode) => {
      const name = cstr(file), m = cstr(mode);
      if (/[wa+]/.test(m)) {
        const rw = handle();
        streams.set(rw, { data: new Uint8Array(256), size: 0, pos: 0, write: true, writable: true, name });
        return rw;
      }
      const data = assets && !name.startsWith('/') ? assets[name] ?? null : fileBytes(name);
      if (data === null) { setErr(`Couldn't open ${name}`); return NULLPTR; }
      const rw = handle();
      streams.set(rw, { data, size: data.length, pos: 0 });
      return rw;
    },
    SDL_RWread: (rw, ptr, size, maxnum) => {
      if (own(rw)) return M.icall(fn(rw, RW_READ), [rw, ptr, size, maxnum]) >>> 0;
      const st = streams.get(rw);
      if (!st || !(size >>> 0)) return 0;
      const n = Math.min(maxnum >>> 0, Math.floor((st.size - st.pos) / (size >>> 0)));
      if (n <= 0) return 0;
      if (st.data) G.copyOut(ptr, st.data.subarray(st.pos, st.pos + n * size));
      else G.move(ptr, st.mem + st.pos, n * size);
      st.pos += n * size;
      return n;
    },
    SDL_RWwrite: (rw, ptr, size, num) => {
      if (own(rw)) return M.icall(fn(rw, RW_WRITE), [rw, ptr, size, num]) >>> 0;
      const st = streams.get(rw), bytes = (size >>> 0) * (num >>> 0);
      if (!st || !st.writable || !bytes) return 0;
      if (st.data) {
        if (st.pos + bytes > st.data.length) { const bigger = new Uint8Array(Math.max(st.data.length * 2, st.pos + bytes)); bigger.set(st.data); st.data = bigger; }
        st.data.set(G.copyIn(ptr, bytes), st.pos);
        st.size = Math.max(st.size, st.pos + bytes);
      } else {
        if (st.pos + bytes > st.size) return 0;
        G.move(st.mem + st.pos, ptr, bytes);
      }
      st.pos += bytes;
      return num >>> 0;
    },
    SDL_RWtell: (rw) => (own(rw) ? BigInt(M.icall(fn(rw, RW_SEEK), [rw, 0n, 1])) : BigInt(streams.get(rw)?.pos ?? -1)),
    SDL_RWclose: (rw) => (own(rw) ? M.icall(fn(rw, RW_CLOSE), [rw]) | 0 : closeStream(rw)),
    // An offset from the start, the position or the end (RW_SEEK_SET, CUR, END); -1 outside the stream.
    SDL_RWseek: (rw, offset, whence) => {
      if (own(rw)) return BigInt(M.icall(fn(rw, RW_SEEK), [rw, BigInt(offset), whence]));
      const st = streams.get(rw);
      if (!st) return -1n;
      const to = Number(offset) + (whence === 1 ? st.pos : whence === 2 ? st.size : 0);
      if (to < 0) return -1n;
      st.pos = to;
      return BigInt(to);
    },
    SDL_RWsize: (rw) => (own(rw) ? BigInt(M.icall(fn(rw, RW_SIZE), [rw])) : BigInt(streams.get(rw)?.size ?? -1)),

    // ---------------------------------------------------------------- audio
    /*
     * The device is opened and the program's callback recorded. Nothing is played from here: the
     * callback is PULLED by pumpAudio(), because SDL would call it on a thread this host does not
     * have. `obtained` echoes `desired`, which is what a device that can do exactly what was asked
     * reports -- and saying so is why the program's own resampling never runs.
     */
    SDL_OpenAudio: (desired, obtained) => {
      if (!api.SDL_OpenAudioDevice(0, 0, desired, obtained)) return -1;
      // With no `obtained`, SDL writes what it computed back into `desired`: the program reads
      // the silence value and the buffer size from there.
      if (!obtained) {
        G.set32(desired + A.size, state.audio.size);
        G.set8(desired + A.silence, state.audio.silence);
      }
      return 0;
    },
    SDL_CloseAudio: () => { state.audio = null; if (state.onAudioOpen) state.onAudioOpen(null); },
    SDL_PauseAudio: (pause) => api.SDL_PauseAudioDevice(0, pause),
    SDL_GetAudioStatus: () => (!state.audio ? 0 : state.audio.paused ? 2 : 1),
    SDL_OpenAudioDevice: (_dev, _capture, desired, obtained) => {
      if (!desired) return 0;
      const spec = {
        freq: G.gets32(desired + A.freq),
        format: G.get16(desired + A.format),
        channels: G.get8(desired + A.channels),
        samples: G.get16(desired + A.samples),
      };
      const callback = getP(desired + A.callback);
      const userdata = getP(desired + A.userdata);
      const size = spec.samples * spec.channels * (spec.format & 0xff) / 8;
      const silence = (spec.format & 0xff) === 8 && !(spec.format & 0x8000) ? 0x80 : 0;
      if (obtained) {
        G.move(obtained, desired, A.sizeof);
        G.set32(obtained + A.size, size);
        G.set8(obtained + A.silence, silence);
      }
      state.audio = { callback, userdata, spec, size, silence, paused: true, buffer: 0, t0: 0, done: 0 };
      if (state.onAudioOpen) state.onAudioOpen(spec);
      return handle();
    },
    SDL_CloseAudioDevice: () => { state.audio = null; if (state.onAudioOpen) state.onAudioOpen(null); },
    SDL_PauseAudioDevice: (_d, pause) => {
      const a = state.audio;
      if (!a) return;
      // Leaving a pause starts the count of buffers again from now: none is owed for the silence.
      if (a.paused && !(pause | 0)) { a.t0 = state.clock.now(); a.done = 0; }
      a.paused = !!(pause | 0);
    },
    SDL_LockAudioDevice: () => api.SDL_LockAudio(),
    SDL_UnlockAudioDevice: () => api.SDL_UnlockAudio(),
    /*
     * No conversion is needed, because `obtained` matched `desired`. Returning 0 is SDL's own way of
     * saying that, and it is TRUE here rather than convenient -- a caller that got 1 would then run
     * its own resampler over data that is already in the right shape.
     */
    SDL_BuildAudioCVT: (cvt, srcFormat, _sc, srcRate, dstFormat, _dc, dstRate) => {
      if (!cvt) return -1;
      /*
       * Returning 0 -- "no conversion needed" -- is not the whole contract. Real SDL ALWAYS fills
       * the struct: len_mult 1, len_ratio 1.0, rate_incr 1.0, and the two formats. A caller then
       * sizes its buffer with `len * cvt.len_mult`.
       *
       * Leaving those fields alone meant the caller multiplied by whatever was on its stack, and
       * OpenTyrian asked malloc for 4,294,550,356 bytes -- which is -416,940 read as unsigned. The
       * struct is packed, so these offsets are SDL's exactly; see headers-sdl2.js.
       */
      G.set32(cvt + CVT.needed, 0);
      G.set16(cvt + CVT.src_format, srcFormat & 0xffff);
      G.set16(cvt + CVT.dst_format, dstFormat & 0xffff);
      G.setf64(cvt + CVT.rate_incr, (dstRate | 0) && (srcRate | 0) ? dstRate / srcRate : 1);
      setP(cvt + CVT.buf, 0);
      G.set32(cvt + CVT.len, 0);
      G.set32(cvt + CVT.len_cvt, 0);
      G.set32(cvt + CVT.len_mult, 1);
      G.setf64(cvt + CVT.len_ratio, 1);
      G.set32(cvt + CVT.filter_index, 0);
      return 0;
    },
    /** needed was 0, so the data is already in shape: len_cvt is len, unchanged. */
    SDL_ConvertAudio: (cvt) => {
      if (!cvt) return -1;
      G.set32(cvt + CVT.len_cvt, G.gets32(cvt + CVT.len));
      return 0;
    },
  };

  Object.assign(api, render.api, {
    /*
     * A texture made from a surface, as SDL_CreateTextureFromSurface makes one on the software renderer: a 32-bit
     * surface keeps its format, any other is converted to ARGB8888; blending is on when the surface has alpha or a
     * colour key, and the surface's colour and alpha modulation come along.
     */
    SDL_CreateTextureFromSurface: (_r, sp) => {
      const s = state.surfaces.get(sp);
      if (!s) { setErr('Parameter \'surface\' is invalid'); return 0; }
      const fmt = G.get32(getP(sp + L.surface.format)) >>> 0, keep = bytesPerPixel(fmt) === 4;
      const from = keep ? sp : api.SDL_ConvertSurfaceFormat(sp, 0x16362004, 0);
      if (!from) return 0;
      const f = state.surfaces.get(from), format = keep ? fmt : 0x16362004;
      const t = api.SDL_CreateTexture(_r, format, 0, f.w, f.h), tx = state.textures.get(t);
      for (let y = 0; y < f.h; y++) G.copyOut(tx.pixels + y * tx.pitch, G.copyIn(f.pixels + y * f.pitch, f.w * 4));
      const side = state.surfaceSide.get(sp);
      if (bytesPerPixel(fmt) === 4 && (surfaces.LAYOUT[fmt][5] || side?.colorKey != null)) tx.blend = 1;
      else if (side?.colorKey != null) tx.blend = 1;
      if (side && side.alphaMod !== 255) tx.alphaMod = side.alphaMod;
      if (!keep) api.SDL_FreeSurface(from);
      return t;
    },
    SDL_GetRenderer: () => state.renderer || NULLPTR,
    SDL_GetModState: () => modState,
    SDL_GetTicks64: () => { pump(); return BigInt(Math.floor(state.clock.now())); },
    /* The directory a program keeps its files in, made by SDL: a copy, which the program frees with SDL_free. */
    SDL_GetPrefPath: (org, app) => {
      const path = enc.encode(`${prefPath}${org ? cstr(org) + '/' : ''}${cstr(app)}/\0`), p = G.malloc(path.length);
      G.copyOut(p, path);
      return p;
    },
    SDL_GetCurrentDisplayMode: (i, mode) => api.SDL_GetDesktopDisplayMode(i, mode),
    SDL_RestoreWindow: () => 0,
    SDL_PixelFormatEnumToMasks: (format, bpp, rp, gp, bp, ap) => {
      const lay = surfaces.LAYOUT[format >>> 0];
      if (!lay) { setErr('Unknown pixel format'); return 0; }
      [bpp, rp, gp, bp, ap].forEach((p, k) => { if (p) G.set32(p, k ? lay[k + 1] : lay[0]); });
      return 1;
    },
    SDL_CreateRGBSurfaceWithFormat: (_flags, w, h, _depth, format) => surfaces.createSurface(w, h, format >>> 0),
    /* The window's own surface, XRGB8888 as the dummy and Android drivers give it; SDL_UpdateWindowSurface shows it. */
    SDL_GetWindowSurface: () => (state.windowSurface ||= surfaces.createSurface(state.winW | 0, state.winH | 0, 0x16161804)),
    SDL_UpdateWindowSurface: () => {
      const s = state.surfaces.get(state.windowSurface);
      if (!s) return setErr('Window surface is invalid, please call SDL_GetWindowSurface() to get a new surface');
      state.frame = { w: s.w, h: s.h, bpp: 4, format: 0x16161804, bytes: G.copyIn(s.pixels, s.pitch * s.h), pitch: s.pitch };
      state.frames++;
      if (onPresent) onPresent(state.frame, state.frames);
      return 0;
    },
    /* On Android, the JNIEnv of the thread and the SDLActivity, from the android environment (src/env/jni.js). */
    SDL_AndroidGetJNIEnv: () => M.jni?.env ?? NULLPTR,
    SDL_AndroidGetActivity: () => (M.jni ? M.jni.ref(M.jni.activity) : NULLPTR),
  });

  Object.assign(api, surfaces.api, imageApi(M, state, {
    surfaces, setErr, cstr, closeStream,
    readStream: (rw) => { const st = streams.get(rw); return st ? streamBytes(st).subarray(st.pos, st.size) : null; },
    readFile: fileBytes,
  }));

  /** Ask the program to fill one audio buffer, the way a device thread would. */
  function pumpAudio() {
    const a = state.audio;
    if (!a || a.paused || !a.callback) return null;
    if (!a.buffer) a.buffer = G.malloc(a.size);
    G.fill(a.buffer, a.size, 0);
    M.icall(a.callback, [a.userdata, a.buffer, a.size]);
    return G.copyIn(a.buffer, a.size);
  }

  /** Queue a key event the way a window system would deliver one. `scancode` is SDL's own. */
  function pushKey(scancode, down) {
    scancode >>>= 0;
    const bit = MOD_BIT[scancode] ?? 0;
    modState = down ? modState | bit : modState & ~bit;
    if (scancode < KEYS) G.set8(keyArray() + scancode, down ? 1 : 0);
    const e = new Uint8Array(56);
    const d = new DataView(e.buffer);
    d.setUint32(0, down ? 0x300 : 0x301, true);      // SDL_KEYDOWN / SDL_KEYUP
    d.setUint32(4, state.clock.now() >>> 0, true);   // timestamp
    // windowID: the window with the keyboard focus, as SDL_SendKeyboardKey sets it -- Dear ImGui's backend
    // drops a key event for no window of its own.
    d.setUint32(8, state.window ? 1 : 0, true);
    d.setUint8(12, down ? 1 : 0);                    // state
    d.setUint32(16, scancode, true);                 // keysym.scancode
    d.setInt32(20, keycodeOf(scancode), true);       // keysym.sym
    d.setUint16(24, modState, true);                 // keysym.mod
    enqueue(e);
  }
  /*
   * The pointer, as a window system delivers it: moved to (x, y) by (xrel, yrel), with these buttons
   * down (SDL's mask). A motion event when it moved and SDL_MOUSEMOTION is not ignored, then one
   * button event per button that changed -- SDL_mouse.c's order. Layouts are SDL_events.h's.
   */
  function pushMouse(x, y, xrel, yrel, buttons) {
    const m = state.mouse, now = state.clock.now() >>> 0;
    m.relX += xrel; m.relY += yrel;
    if ((xrel || yrel || x !== m.x || y !== m.y) && !state.ignored.has(0x400)) {
      const e = new Uint8Array(56), d = new DataView(e.buffer);
      d.setUint32(0, 0x400, true); d.setUint32(4, now, true); d.setUint32(8, 1, true);
      d.setUint32(16, buttons >>> 0, true);
      d.setInt32(20, x, true); d.setInt32(24, y, true); d.setInt32(28, xrel, true); d.setInt32(32, yrel, true);
      enqueue(e);
    }
    m.x = x; m.y = y;
    for (let b = 1; b <= 3; b++) {
      const bit = 1 << (b - 1), down = (buttons & bit) !== 0;
      if (down === ((m.buttons & bit) !== 0)) continue;
      m.buttons = down ? m.buttons | bit : m.buttons & ~bit;
      if (state.ignored.has(down ? 0x401 : 0x402)) continue;
      const e = new Uint8Array(56), d = new DataView(e.buffer);
      d.setUint32(0, down ? 0x401 : 0x402, true); d.setUint32(4, now, true); d.setUint32(8, 1, true);
      d.setUint8(16, b); d.setUint8(17, down ? 1 : 0); d.setUint8(18, 1);
      d.setInt32(20, x, true); d.setInt32(24, y, true);
      enqueue(e);
    }
  }
  /*
   * The text a key typed, as SDL_TEXTINPUT after its SDL_KEYDOWN: UTF-8 in a 32-byte field, while
   * text input is on. What the page's keyboard typed, layout and shift included.
   */
  function pushText(text) {
    if (!state.textInput || state.ignored.has(0x303)) return;
    const e = new Uint8Array(56), d = new DataView(e.buffer);
    d.setUint32(0, 0x303, true); d.setUint32(4, state.clock.now() >>> 0, true); d.setUint32(8, 1, true);
    e.set(enc.encode(text).subarray(0, 31), 12);
    enqueue(e);
  }
  /** The same, from a PC set-1 scan code and its 0xE0 prefix, which is what a host's keyboard has. */
  function pushScan(scan, extended, down) {
    const code = (extended ? SET1_EXTENDED : SET1)[scan];
    if (code) pushKey(code, down);
  }

  Object.assign(M.rt, api);
  return { state, pumpAudio, pushKey, pushScan, pushMouse, pushText };
}

/* PC scan code set 1 -> SDL scancode (the USB usage), for a US keyboard. */
const SET1 = {
  1: 41, 2: 30, 3: 31, 4: 32, 5: 33, 6: 34, 7: 35, 8: 36, 9: 37, 10: 38, 11: 39, 12: 45, 13: 46, 14: 42, 15: 43,
  16: 20, 17: 26, 18: 8, 19: 21, 20: 23, 21: 28, 22: 24, 23: 12, 24: 18, 25: 19, 26: 47, 27: 48, 28: 40, 29: 224,
  30: 4, 31: 22, 32: 7, 33: 9, 34: 10, 35: 11, 36: 13, 37: 14, 38: 15, 39: 51, 40: 52, 41: 53, 42: 225, 43: 49,
  44: 29, 45: 27, 46: 6, 47: 25, 48: 5, 49: 17, 50: 16, 51: 54, 52: 55, 53: 56, 54: 229, 55: 85, 56: 226, 57: 44, 58: 57,
  59: 58, 60: 59, 61: 60, 62: 61, 63: 62, 64: 63, 65: 64, 66: 65, 67: 66, 68: 67, 69: 83, 70: 71,
  71: 95, 72: 96, 73: 97, 74: 86, 75: 92, 76: 93, 77: 94, 78: 87, 79: 89, 80: 90, 81: 91, 82: 98, 83: 99, 87: 68, 88: 69,
};
const SET1_EXTENDED = {
  28: 88, 29: 228, 53: 84, 56: 230, 71: 74, 72: 82, 73: 75, 75: 80, 77: 79, 79: 77, 80: 81, 81: 78, 82: 73, 83: 76,
};
/* KMOD_* by the scancode of the key that holds it down. */
const MOD_BIT = { 225: 0x0001, 229: 0x0002, 224: 0x0040, 228: 0x0080, 226: 0x0100, 230: 0x0200 };
/* SDL_Keycode: a printable key is its unshifted character, the rest the scancode with bit 30 set. */
const PRINTABLE = { 40: 13, 41: 27, 42: 8, 43: 9, 44: 32, 45: 45, 46: 61, 47: 91, 48: 93, 49: 92, 51: 59, 52: 39, 53: 96, 54: 44, 55: 46, 56: 47, 76: 127 };
function keycodeOf(sc) {
  if (sc >= 4 && sc <= 29) return 97 + sc - 4;
  if (sc >= 30 && sc <= 38) return 49 + sc - 30;
  if (sc === 39) return 48;
  return PRINTABLE[sc] ?? (sc | (1 << 30));
}

/* The names SDL gives scancodes, for the few the program round-trips through its config file. */
const NAMES = {
  40: 'Return', 41: 'Escape', 42: 'Backspace', 43: 'Tab', 44: 'Space', 79: 'Right', 80: 'Left',
  81: 'Down', 82: 'Up', 58: 'F1', 59: 'F2', 60: 'F3', 61: 'F4', 62: 'F5', 63: 'F6',
  224: 'Left Ctrl', 225: 'Left Shift', 226: 'Left Alt',
};
function scancodeName(sc) {
  if (sc >= 4 && sc <= 29) return String.fromCharCode(65 + sc - 4);
  if (sc >= 30 && sc <= 38) return String.fromCharCode(49 + sc - 30);
  if (sc === 39) return '0';
  return NAMES[sc] ?? '';
}
function scancodeFromName(name) {
  if (!name) return 0;
  if (name.length === 1) {
    const c = name.toUpperCase().charCodeAt(0);
    if (c >= 65 && c <= 90) return 4 + (c - 65);
    if (c >= 49 && c <= 57) return 30 + (c - 49);
    if (c === 48) return 39;
  }
  for (const [k, v] of Object.entries(NAMES)) if (v === name) return +k;
  return 0;
}

/** The declarations, in the shape src/compile.js's BUILTINS table wants. */
export function sdl2Builtins(T) {
  const P = T.ptr(T.CHAR), I = T.INT, U = T.UINT, V = T.VOID;
  const f = (ret, ...params) => ({ ret, params });
  const varargs = (ret, ...params) => ({ ret, params, variadic: true });
  return {
    SDL_Init: f(I, U), SDL_InitSubSystem: f(I, U), SDL_QuitSubSystem: f(V, U), SDL_Quit: f(V),
    SDL_GetError: f(P), SDL_SetHint: f(I, P, P), SDL_GetTicks: f(U), SDL_Delay: f(V, U),
    SDL_ShowSimpleMessageBox: f(I, U, P, P, P),
    SDL_strlcpy: f(U, P, P, U), SDL_vsnprintf: f(I, P, U, P, P),
    SDL_Log: varargs(V, P), SDL_LogDebug: varargs(V, I, P), SDL_LogWarn: varargs(V, I, P),
    SDL_LogError: varargs(V, I, P), SDL_LogMessageV: f(V, I, I, P, P), SDL_LogSetPriority: f(V, I, I),
    SDL_CreateWindow: f(P, P, I, I, I, I, U), SDL_DestroyWindow: f(V, P), SDL_ShowWindow: f(V, P),
    SDL_SetWindowSize: f(V, P, I, I), SDL_SetWindowPosition: f(V, P, I, I),
    SDL_SetWindowFullscreen: f(I, P, U), SDL_GetWindowSize: f(V, P, P, P),
    SDL_GetWindowDisplayIndex: f(I, P), SDL_GetNumVideoDisplays: f(I),
    SDL_GetDisplayBounds: f(I, I, P),
    SDL_CreateRenderer: f(P, P, I, U), SDL_DestroyRenderer: f(V, P),
    SDL_SetRenderDrawColor: f(I, P, I, I, I, I), SDL_RenderClear: f(I, P),
    SDL_ShowCursor: f(I, I), SDL_SetRelativeMouseMode: f(I, I), SDL_GetRelativeMouseMode: f(I),
    SDL_CreateTexture: f(P, P, U, I, I, I), SDL_DestroyTexture: f(V, P),
    SDL_QueryTexture: f(I, P, P, P, P, P), SDL_LockTexture: f(I, P, P, P, P),
    SDL_UnlockTexture: f(V, P), SDL_RenderCopy: f(I, P, P, P, P), SDL_RenderPresent: f(V, P),
    /* What Jump 'n Bump's SDL 2 port adds; signatures read from the real headers, not recalled. */
    SDL_CreateWindowAndRenderer: f(I, I, I, U, P, P),
    SDL_RenderSetLogicalSize: f(I, P, I, I),
    SDL_UpdateTexture: f(I, P, P, P, I),
    SDL_SetWindowTitle: f(V, P, P), SDL_SetWindowIcon: f(V, P, P),
    SDL_GetMouseState: f(U, P, P), SDL_GetRelativeMouseState: f(U, P, P),
    SDL_LockAudio: f(V), SDL_UnlockAudio: f(V),
    SDL_PollEvent: f(I, P), SDL_PushEvent: f(I, P), SDL_PumpEvents: f(V), SDL_FlushEvents: f(V, U, U),
    SDL_StartTextInput: f(V), SDL_StopTextInput: f(V), SDL_IsTextInputActive: f(I),
    SDL_GetScancodeName: f(P, I), SDL_GetScancodeFromName: f(I, P),
    SDL_NumJoysticks: f(I), SDL_JoystickOpen: f(P, I), SDL_JoystickClose: f(V, P),
    SDL_JoystickName: f(P, P), SDL_JoystickNumAxes: f(I, P), SDL_JoystickNumButtons: f(I, P),
    SDL_JoystickNumHats: f(I, P), SDL_JoystickGetAxis: f(T.SHORT, P, I),
    SDL_JoystickGetButton: f(T.UCHAR, P, I), SDL_JoystickGetHat: f(T.UCHAR, P, I),
    SDL_JoystickUpdate: f(V), SDL_JoystickEventState: f(I, I),
    SDL_OpenAudioDevice: f(U, P, I, P, P, I), SDL_CloseAudioDevice: f(V, U),
    SDL_PauseAudioDevice: f(V, U, I), SDL_LockAudioDevice: f(V, U), SDL_UnlockAudioDevice: f(V, U),
    SDL_BuildAudioCVT: f(I, P, I, I, I, I, I, I), SDL_ConvertAudio: f(I, P),
    /* What SDLPoP adds; prototypes read from the real SDL 2 headers in the oracle container. */
    SDL_GetPerformanceCounter: f(T.ULLONG), SDL_GetPerformanceFrequency: f(T.ULLONG),
    SDL_WasInit: f(U, U), prism_SDL_SetErrorText: f(V, P), SDL_GetDesktopDisplayMode: f(I, I, P), SDL_GetWindowDisplayMode: f(I, P, P), SDL_SaveBMP_RW: f(I, P, P, I), SDL_GetDisplayName: f(P, I),
    SDL_GetWindowID: f(U, P), SDL_SetWindowGrab: f(V, P, I), SDL_WarpMouseInWindow: f(V, P, I, I), SDL_EventState: f(U, U, I),
    SDL_GetKeyName: f(P, I), SDL_GetKeyFromName: f(I, P),
    SDL_RWseek: f(T.LLONG, P, T.LLONG, I), SDL_RWsize: f(T.LLONG, P),
    SDL_GetVersion: f(V, P), SDL_free: f(V, P), SDL_memset: f(P, P, I, U), SDL_strlen: f(U, P),
    SDL_AddTimer: f(I, U, P, P), SDL_RemoveTimer: f(I, I),
    SDL_GetRendererInfo: f(I, P, P), SDL_GetRendererOutputSize: f(I, P, P, P),
    SDL_GL_GetDrawableSize: f(V, P, P, P), SDL_GetWindowFlags: f(U, P),
    SDL_RenderGetLogicalSize: f(V, P, P, P), SDL_RenderGetScale: f(V, P, P, P),
    SDL_RenderGetViewport: f(V, P, P), SDL_RenderSetIntegerScale: f(I, P, I),
    SDL_SetRenderTarget: f(I, P, P),
    SDL_GetKeyboardState: f(P, P), SDL_SetTextInputRect: f(V, P),
    SDL_JoystickRumble: f(I, P, T.USHORT, T.USHORT, U),
    SDL_IsGameController: f(I, I), SDL_GameControllerOpen: f(P, I), SDL_GameControllerClose: f(V, P),
    SDL_GameControllerGetAxis: f(T.SHORT, P, I), SDL_GameControllerGetButton: f(T.UCHAR, P, I),
    SDL_GetWindowPosition: f(V, P, P, P), SDL_GetCurrentVideoDriver: f(P), SDL_GetDisplayDPI: f(I, I, P, P, P),
    SDL_GetWindowWMInfo: f(I, P, P), SDL_Vulkan_GetDrawableSize: f(V, P, P, P),
    SDL_CreateSystemCursor: f(P, I), SDL_SetCursor: f(V, P), SDL_FreeCursor: f(V, P),
    SDL_GetCursor: f(P), SDL_CreateCursor: f(P, P, P, I, I, I, I), SDL_CreateColorCursor: f(P, P, I, I),
    SDL_SetEventFilter: f(V, P, P), SDL_GetEventFilter: f(I, P, P), SDL_RegisterEvents: f(U, I),
    SDL_GetNumDisplayModes: f(I, I), SDL_GetDisplayMode: f(I, I, I, P),
    SDL_GetGlobalMouseState: f(U, P, P), SDL_CaptureMouse: f(I, I), SDL_GetKeyboardFocus: f(P), SDL_GetMouseFocus: f(P),
    SDL_SetClipboardText: f(I, P), SDL_GetClipboardText: f(P), SDL_HasClipboardText: f(I), SDL_OpenURL: f(I, P),
    SDL_GameControllerFromInstanceID: f(P, I), SDL_GameControllerRumble: f(I, P, T.USHORT, T.USHORT, U),
    SDL_GameControllerAddMapping: f(I, P), SDL_GameControllerAddMappingsFromRW: f(I, P, I),
    SDL_HapticOpen: f(P, I), SDL_HapticRumbleInit: f(I, P), SDL_HapticRumblePlay: f(I, P, T.FLOAT, U),
    SDL_JoystickInstanceID: f(I, P), SDL_JoystickCurrentPowerLevel: f(I, P), SDL_GameControllerGetJoystick: f(P, P),
    SDL_GameControllerMapping: f(P, P), SDL_GameControllerName: f(P, P), SDL_HapticOpenFromJoystick: f(P, P),
    SDL_HapticClose: f(V, P), SDL_HapticSetAutocenter: f(I, P, I), SDL_GetPreferredLocales: f(P),
    SDL_RWFromConstMem: f(P, P, I), SDL_RWFromMem: f(P, P, I), SDL_RWFromFile: f(P, P, P),
    SDL_RWread: f(U, P, P, U, U), SDL_RWwrite: f(U, P, P, U, U), SDL_RWtell: f(T.LLONG, P), SDL_RWclose: f(I, P),
    SDL_OpenAudio: f(I, P, P), SDL_CloseAudio: f(V), SDL_PauseAudio: f(V, I), SDL_GetAudioStatus: f(I),
    /* The software renderer of src/env/sdl2-render.js, and the rest of Brogue CE's platform layer. */
    SDL_GetRenderDrawColor: f(I, P, P, P, P, P), SDL_SetRenderDrawBlendMode: f(I, P, I), SDL_GetRenderDrawBlendMode: f(I, P, P),
    SDL_RenderFillRect: f(I, P, P), SDL_RenderFillRects: f(I, P, P, I),
    SDL_SetTextureColorMod: f(I, P, T.UCHAR, T.UCHAR, T.UCHAR), SDL_GetTextureColorMod: f(I, P, P, P, P),
    SDL_SetTextureAlphaMod: f(I, P, T.UCHAR), SDL_GetTextureAlphaMod: f(I, P, P),
    SDL_SetTextureBlendMode: f(I, P, I), SDL_GetTextureBlendMode: f(I, P, P),
    SDL_CreateTextureFromSurface: f(P, P, P), SDL_RenderReadPixels: f(I, P, P, U, P, I),
    SDL_GetRenderer: f(P, P), SDL_GetModState: f(T.USHORT), SDL_GetTicks64: f(T.ULLONG),
    SDL_GetPrefPath: f(P, P, P), SDL_GetCurrentDisplayMode: f(I, I, P), SDL_RestoreWindow: f(V, P),
    SDL_PixelFormatEnumToMasks: f(I, U, P, P, P, P, P), SDL_CreateRGBSurfaceWithFormat: f(P, U, I, I, I, U),
    SDL_GetWindowSurface: f(P, P), SDL_UpdateWindowSurface: f(I, P),
    SDL_AndroidGetJNIEnv: f(P), SDL_AndroidGetActivity: f(P),
    ...surfaceBuiltins(T), ...imageBuiltins(T),
  };
}

/*
 * KEY NAMES, as SDL_GetKeyName gives them (SDL_keyboard.c): a key with SDLK_SCANCODE_MASK by its
 * scancode's name, the few control characters by theirs, a letter in capitals, any other character
 * as itself. Neverball keeps its keys in its configuration by these names.
 */
const SCANCODE_NAMES = {
  58: 'F1', 59: 'F2', 60: 'F3', 61: 'F4', 62: 'F5', 63: 'F6', 64: 'F7', 65: 'F8', 66: 'F9', 67: 'F10', 68: 'F11', 69: 'F12',
  73: 'Insert', 74: 'Home', 75: 'PageUp', 76: 'Delete', 77: 'End', 78: 'PageDown', 79: 'Right', 80: 'Left', 81: 'Down', 82: 'Up',
  224: 'Left Ctrl', 225: 'Left Shift', 226: 'Left Alt', 227: 'Left GUI', 228: 'Right Ctrl', 229: 'Right Shift', 230: 'Right Alt', 231: 'Right GUI',
};
const CHAR_NAMES = { 13: 'Return', 27: 'Escape', 8: 'Backspace', 9: 'Tab', 32: 'Space', 127: 'Delete' };
function keyName(key) {
  if (key & 0x40000000) return SCANCODE_NAMES[key & ~0x40000000] ?? '';
  if (CHAR_NAMES[key]) return CHAR_NAMES[key];
  if (key >= 0x61 && key <= 0x7a) return String.fromCharCode(key - 32);
  return key ? String.fromCharCode(key) : '';
}
function keyFromName(name) {
  if (!name) return 0;
  const low = name.toLowerCase();
  for (const [code, n] of Object.entries(SCANCODE_NAMES)) if (n.toLowerCase() === low) return (0x40000000 | +code) >>> 0;
  for (const [code, n] of Object.entries(CHAR_NAMES)) if (n.toLowerCase() === low) return +code;
  if (name.length === 1) return name.toLowerCase().charCodeAt(0);
  return 0;
}

/*
 * The two that are C: SDL_SetError is variadic, so it formats through SDL_vsnprintf and hands the
 * text over; SDL_AllocRW's structure is the program's to fill, so it is the program's memory.
 */
export const SDL2_VARS = `
#include <stdarg.h>
#include <stdlib.h>
#include <SDL.h>
void prism_SDL_SetErrorText(const char *text);
int SDL_SetError(const char *fmt, ...)
{
    static char text[1024];
    va_list ap;
    va_start(ap, fmt);
    SDL_vsnprintf(text, sizeof text, fmt, ap);
    va_end(ap);
    prism_SDL_SetErrorText(text);
    return -1;
}
SDL_RWops *SDL_AllocRW(void) { return (SDL_RWops *)calloc(1, sizeof (SDL_RWops)); }
void SDL_FreeRW(SDL_RWops *area) { free(area); }
`;
