// x11.js — Xlib, shimmed at the library boundary.
//
// Doom's only published source is the Linux/X11 tree, so compiling it unmodified means being a UNIX
// host with an X server. PRISM supplies the header and the library, and Doom's own `i_video.c` is
// compiled exactly as id wrote it — which is the whole claim of this project, and the reason this
// file exists rather than a hand-written replacement for i_video.c.
//
// Stated plainly, because it would be easy to overclaim: **this shims the LIBRARY, not the protocol.**
// `XOpenDisplay` returns a token rather than a connection, and nothing here speaks to an X server or
// ever could. What makes that honest is that the program cannot tell: it asks Xlib for an image
// buffer, draws into it, and hands it back with `XPutImage`. Where those bytes go afterwards is the
// host's business, and here they go straight to the page.
//
// The surface is measured, not invented — every symbol below appears in Doom's i_video.c. Quake's
// vid_x.c wants nearly the same set plus MIT-SHM, which is refused by default: `XShmQueryExtension`
// answering "no" is a supported answer that sends a program down its ordinary XImage path. A host
// that runs BINARIES linked against the real Xlib (MIRAGE) turns it on (`shm`), since a segment is
// only the program's own memory, which this "server" reads anyway.
//
// What a binary reads WITHOUT calling is laid out as XFree86 3.3's Xlib lays it out on i386
// (XLIB_I386 in x11-layout.js, held to that header by tools/gate-x11-abi.mjs): XOpenDisplay returns a real
// Display with its Screen, Visuals, Depths and ScreenFormats, so Xlib's macros (DefaultScreen,
// RootWindow, DefaultVisual, BlackPixel, ConnectionNumber...) read the same answers the functions
// give; an XImage is Xlib's 88 bytes, with the function table XDestroyImage, XGetPixel and XPutPixel
// call through. PRISM's own <X11/Xlib.h> keeps those macros as calls, so its programs are unchanged.
//
// Host options beyond the page's (all optional; PRISM's own behaviour is unchanged without them):
//   alloc(n)         where XOpenDisplay's structures go (default M.rt.malloc); zeroed here
//   imageFuncs(name) the address of a function an XImage's table points at, for each of
//                    XCreateImage, XDestroyImage, XGetPixel, XPutPixel, XSubImage, XAddPixel
//                    (default: those of this file, bound through M.mod.bindFunc when there is one)
//   shm              answer MIT-SHM present: XShmPutImage draws and queues its ShmCompletion
//   wait()           XNextEvent has nothing to deliver: return a number to have XNextEvent return
//                    it at once (a host's "block and restart" token), true to look again, anything
//                    else for the idle Expose this file has always answered. Every call that
//                    blocks asks it: XNextEvent, XPeekEvent, XWindowEvent, XMaskEvent, XIfEvent,
//                    XPeekIfEvent
//   keycodes         'xfree86' (default: a PC scan code + 8, the extended keys at XFree86's own
//                    numbers, with XFree86 3.3's keymap) or 'scan' (the scan code itself, PRISM's
//                    numbering until 2026-12-06)
//   windowManager    true (default): the host is the window manager of the top-level windows -- a
//                    mapped one gets its synthetic ConfigureNotify (ICCCM 4.1.5), then the focus and
//                    a FocusIn; false: a server with no window manager, as the Xvfb oracle runs
//   frame(f)         every frame shown, publish block or not: { pixels, width, height, bpl, palette }
//                    for an 8-bit image put whole (pixels: a Uint8Array over its bytes), { pixels,
//                    width, height } for a window drawn with requests (pixels: a Uint32Array, ARGB)
//   mutation         breaks one server rule on purpose, for a gate's red control (x11-windows.js)
//                    -- and three of Xlib's here: 'checkNoFlush', 'keysymShared', 'initialMotion'
//   layout           'i386' (default: XFree86 3.3's ILP32 structures, PRISM's own headers) or 'lp64'
//                    (Debian bookworm's x86-64 ones, for a 64-bit program MIRAGE runs: the Display,
//                    Screen, Visual, XImage, XVisualInfo, window attributes, XEvent at 192 bytes, and
//                    8-byte Window/Atom/KeySym out-parameters); src/env/x11-layout.js. Not covered:
//                    x11-draw.js's structures (XGCValues, XColor in XAllocColor, fonts)
//   now()            the server's time in milliseconds, which events carry (default: the host clock)
// and on the state it returns, push(event) queues a 96-byte XEvent (a Uint8Array) after the others.
//
// The window tree, event masks, input delivery and the Exposes are src/env/x11-windows.js; the keymap
// and XLookupString's rules src/env/x11-keymap.js.

import { keyNames } from './scancodes.js';
import { SLOT } from './webhost.js';
import { installX11Draw } from './x11-draw.js';
import { layoutOf, XLIB_I386 } from './x11-layout.js';
import { createWindows, ROOT, MASK, eventMatchesMask } from './x11-windows.js';
import { guestOf, perSpace } from '../runtime/guest.js';
import { MIN_KEYCODE, MAX_KEYCODE, PER_KEYCODE, MODMAP, KEYMAP, keyboardState, keycodeToKeysym, keysymToKeycode, translateKey,
  keysymChars, keysymName, keysymOf } from './x11-keymap.js';

// The first top-level window a client makes (the root is x11-windows.js's ROOT).
const WINDOW = 0x7200_0002;
const COLORMAP = 0x7200_0003;

export { XLIB_I386, XLIB_LP64 } from './x11-layout.js';
// An XImage's function table, in its order.
const IMAGE_FUNCS = ['XCreateImage', 'XDestroyImage', 'XGetPixel', 'XPutPixel', 'XSubImage', 'XAddPixel'];
const IMAGE_SLOTS = ['create_image', 'destroy_image', 'get_pixel', 'put_pixel', 'sub_image', 'add_pixel'];
/*
 * MIT-SHM's numbers on a server where it is the second extension after SHAPE, as on XFree86 3.3:
 * its major opcode, its first event (ShmCompletion is that + 0) and its first error (BadShmSeg).
 */
const SHM_MAJOR = 129, SHM_EVENT_BASE = 65, SHM_ERROR_BASE = 128, X_SHM_PUT_IMAGE = 3;
// The two visuals: the root's 8-bit PseudoColor (id 1, what XMatchVisualInfo has always answered) and
// a 24-bit TrueColor (id 2), glXChooseVisual's.
const PSEUDO_ID = 1, TRUECOLOR_ID = 2;
/*
 * XFree86's keycodes for the keys a PC keyboard sends with an E0 prefix, from its xkb keycodes file
 * (xkb/keycodes/xfree86, "xfree86"): every other key is its scan code + 8 (min_keycode). Doom 3's
 * linux/input.cpp indexes its s_scantokey[] by these numbers (Home 0x61, Up 0x62...).
 */
const XF86_EXTENDED = { 71: 97, 72: 98, 73: 99, 75: 100, 77: 102, 79: 103, 80: 104, 81: 105, 82: 106, 83: 107,
  28: 108, 29: 109, 53: 112, 56: 113, 55: 111, 91: 115, 92: 116, 93: 117 };
const XF86_EXTENDED_SCAN = Object.fromEntries(Object.entries(XF86_EXTENDED).map(([s, k]) => [k, +s]));

/**
 * `publish` is the same control block everything else uses. An XImage's pixel buffer lives in guest
 * memory, so the page reads it directly — no copy, and the same mechanism as Quake's vid_buffer.
 */

/*
 * `font` is the VGA ROM's 8x16 glyphs, for the core drawing requests (src/env/x11-draw.js); without it
 * the server has no core font, as before. `draw` goes to x11-draw.js as it is: `fonts`, a font path
 * (src/env/x11-font.js: real bitmap fonts by XLFD name), `surface(bytes)`, where the drawables'
 * pixels live, `lineBias`, the zero-width lines' tie rule. `windowed` makes the page the window manager: the window
 * gets a frame, a title and a place, and can be dragged and closed (the SLOT.WIN_* channel the Win32
 * host uses). A game on the shelf leaves it off and fills the screen.
 */
export function installX11(M, { publish = null, keyboard = null, mouse = null, onFrame = null, keys = keyNames(),
                                font = null, windowed = false, onTitle = null, screen = [640, 480],
                                alloc = null, imageFuncs = null, shm = false, wait = null, keycodes = 'xfree86',
                                draw: drawOptions = {}, windowManager = true, frame: frameHook = null, now = null,
                                mutation = null, layout = 'i386' } = {}) {
  let errorHandler = 0, nextShmSeg = 0x7300_0001;
  const pointerCtl = [2, 1, 4];
  const G = guestOf(M);
  const RAMP = 256, gammaRamp = () => (state.gammaRamp ??= [0, 1, 2].map(() => Uint16Array.from({ length: RAMP }, (_, i) => i * 257)));
  // A string's bytes (latin1, as Xlib's are), with its NUL when asked.
  const latin1 = (t, nul = false) => { const b = new Uint8Array(t.length + (nul ? 1 : 0)); for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i) & 0xff; return b; };

  /*
   * The program's structures: i386's (XLIB_I386, PRISM's own headers), or x86-64's for an LP64
   * program (`layout: 'lp64'`). Events stay i386 inside this file and are converted at the edge.
   */
  const LY = layoutOf(layout, { shmEvent: SHM_EVENT_BASE }), L = LY.L;
  const put = (s, base, f, v) => LY.put(G, base, s, f, v);
  const putWord = (at, v) => LY.putWord(G, at, v), getWord = (at) => LY.getWord(G, at), WORD = LY.word;
  // XImage, in Xlib's layout (L.image), which PRISM's own X11/Xlib.h declares too.
  const IMG = L.image;
  const IMG_WIDTH = IMG.width, IMG_HEIGHT = IMG.height, IMG_FORMAT = IMG.format, IMG_DATA = IMG.data,
        IMG_DEPTH = IMG.depth, IMG_BYTES_PER_LINE = IMG.bytes_per_line, IMG_BITS_PER_PIXEL = IMG.bits_per_pixel, IMG_SIZE = IMG.size;

  /*
   * KEYCODES. The host speaks PC scan codes (with an `extended` flag for the E0 keys); X speaks
   * keycodes, which on XFree86 are the scan code + 8 and, for the E0 keys, numbers of their own. The
   * keysym tables below stay indexed by scan code, so a keycode is turned back into one to look it up.
   */
  const xf86 = keycodes !== 'scan';
  const keycodeOf = (scan, extended) => !xf86 ? scan : (extended && XF86_EXTENDED[scan]) || scan + 8;
  const scanOf = (code) => !xf86 ? code : XF86_EXTENDED_SCAN[code] ?? (code >= 8 ? code - 8 : 0);
  /*
   * A keycode's keysym in column `col`: what the visitor's layout typed on that key first (keys,
   * 'typed' mode), then XFree86 3.3's keymap -- or, with the 'scan' numbering, PRISM's own one-column
   * table.
   */
  const scanSyms = (code) => [keysymFor(scanOf(code)), 0];
  const symAt = (code, col = 0) => (col === 0 && keys.sym(scanOf(code))) || keycodeToKeysym(code, col, xf86 ? undefined : scanSyms);
  const symOf = (code) => symAt(code, 0);
  // The keyboard's modifiers and keys down, as the server keeps them (XFree86's modifier map; with 'scan', the PC's keys).
  const modmap = xf86 ? MODMAP : [[42, 54], [58, 0], [29, 0], [56, 0], [69, 0], [0, 0], [0, 0], [70, 0]];
  const kbd = keyboardState({ modmap, locking: xf86 ? [66, 77] : [58, 69] });

  /*
   * THE DISPLAY a program can read: _XPrivDisplay, one Screen, the two Visuals with a Depth each, and
   * a ScreenFormat for each depth, in guest memory as Xlib would have left them. Built anew by each
   * XOpenDisplay, as Xlib does; `opened` maps a Display's address to its parts.
   */
  // The displays a program opened and the last of them, by address space: two processes may be given the same address.
  const opened = perSpace(G, () => ({ all: new Map(), last: null, keysyms: new Map() }));
  const zalloc = (n) => { const p = alloc ? alloc(n) : M.rt.malloc(n); G.fill(p, n, 0); return p; };
  const gstr = (s) => { const p = zalloc(s.length + 1); G.copyOut(p, latin1(s)); return p; };
  function openDisplay(name) {
    const D = L.display, S = L.screen, V = L.visual, DP = L.depth, F = L.screenFormat;
    const d = zalloc(D.size), s = zalloc(S.size), pseudo = zalloc(V.size), trueColor = zalloc(V.size);
    const depths = zalloc(2 * DP.size), formats = zalloc(2 * F.size);
    const each = (st, base, fields) => { for (const [k, v] of Object.entries(fields)) put(st, base, k, v); };
    each('visual', pseudo, { visualid: PSEUDO_ID, class: 3 /* PseudoColor */, bits_per_rgb: 8, map_entries: 256 });
    each('visual', trueColor, { visualid: TRUECOLOR_ID, class: 4 /* TrueColor */, red_mask: 0xff0000, green_mask: 0xff00, blue_mask: 0xff,
      bits_per_rgb: 8, map_entries: 256 });
    [[8, pseudo], [24, trueColor]].forEach(([depth, v], i) => each('depth', depths + i * DP.size, { depth, nvisuals: 1, visuals: v }));
    [[8, 8, 32], [24, 32, 32]].forEach(([depth, bpp, pad], i) =>
      each('screenFormat', formats + i * F.size, { depth, bits_per_pixel: bpp, scanline_pad: pad }));
    const [w, h] = screen;
    const screenFields = { display: d, root: ROOT, width: w, height: h,
      // millimetres at 90 dots an inch, which is what a server says when the monitor does not tell it
      mwidth: Math.round(w * 25.4 / 90), mheight: Math.round(h * 25.4 / 90),
      ndepths: 2, depths, root_depth: 8, root_visual: pseudo, default_gc: draw.api.XDefaultGC(), cmap: COLORMAP,
      white_pixel: api.XWhitePixel(), black_pixel: api.XBlackPixel(), max_maps: 1, min_maps: 1 };
    each('screen', s, screenFields);
    const displayFields = { fd: api.XConnectionNumber(), proto_major_version: 11, proto_minor_version: 0, vendor: gstr('PRISM'),
      byte_order: 0 /* LSBFirst */, bitmap_unit: 32, bitmap_pad: 32, bitmap_bit_order: 0, nformats: 2, pixmap_format: formats,
      release: 3300, max_request_size: 65535, display_name: gstr(name || ':0'), default_screen: 0, nscreens: 1, screens: s,
      motion_buffer: 256, min_keycode: xf86 ? MIN_KEYCODE : 1, max_keycode: xf86 ? MAX_KEYCODE : 255 };
    each('display', d, displayFields);
    // keysyms: XKeysymToString's names, in this display's storage -- a program run after another gets its own.
    const parts = { d, s, pseudo, trueColor, glxNames: new Map(), keysyms: mutation === 'keysymShared' ? keysymStrings : new Map() };
    opened().all.set(d, parts);
    opened().last = parts;
    return d;
  }
  // The parts of the display `d` names, or of the last one opened when `d` is not one (a caller that passes 0).
  const displayOf = (d) => opened().all.get(d >>> 0) ?? opened().last;
  const screenOf = (d, n = 0) => { const p = displayOf(d); return p ? p.s + L.screen.size * (n | 0) : 0; };
  // A Screen this file made, or null: the accessors read it, as the macros would.
  const isScreen = (s) => [...opened().all.values()].some((p) => p.s === (s >>> 0));
  const syncQlen = () => {
    for (const p of opened().all.values()) G.set32(p.d + L.display.qlen, queue.length);
  };

  /*
   * An XImage's function table: the host's addresses when it gives them, else this file's own
   * functions bound as C function pointers, so a program that calls img->f.put_pixel reaches them.
   */
  const boundFuncs = {};
  const imageFunc = (name) => {
    if (imageFuncs) return imageFuncs(name) >>> 0;
    if (!M.mod?.bindFunc) return 0;
    return (boundFuncs[name] ??= M.mod.bindFunc(`libX11.so$${name}`, (...a) => M.rt[name](...a)).addr);
  };
  /*
   * XCreateImage's work as the Xlib manual states it (the library's ImUtil.c was not at hand): byte
   * order, bitmap unit and bit order are the display's, the pad the caller's, a Z image's masks the
   * visual's -- a deep image made with a visual that is not one of ours gets the TrueColor masks --
   * and the table of the image's routines.
   */
  function fillImage(img, { w, h, depth, bpp, data, bpl, offset = 0, pad = 32, visual = 0 }) {
    const set = (k, v) => put('image', img, k, v);
    set('width', w); set('height', h); set('xoffset', offset); set('format', 2 /* ZPixmap */); set('data', data);
    set('byte_order', 0); set('bitmap_unit', 32); set('bitmap_bit_order', 0); set('bitmap_pad', pad || 32);
    set('depth', depth); set('bytes_per_line', bpl); set('bits_per_pixel', bpp);
    const V = L.visual, ours = [...opened().all.values()].some((p) => p.pseudo === (visual >>> 0) || p.trueColor === (visual >>> 0));
    const masks = ours ? [V.red_mask, V.green_mask, V.blue_mask].map((o) => G.get32(visual + o)) : bpp > 8 ? [0xff0000, 0xff00, 0xff] : [0, 0, 0];
    set('red_mask', masks[0]); set('green_mask', masks[1]); set('blue_mask', masks[2]);
    IMAGE_FUNCS.forEach((n, i) => set(`f.${IMAGE_SLOTS[i]}`, imageFunc(n)));
  }
  // The PseudoColor visual's XVisualInfo; its masks, which the caller's memory may hold anything in, zero.
  const pseudoInfo = (d, p) => {
    for (const [f, v] of [['visual', state.visualFor(d, 8) || 1], ['visualid', PSEUDO_ID], ['screen', 0], ['depth', 8], ['class', 3],
      ['red_mask', 0], ['green_mask', 0], ['blue_mask', 0], ['colormap_size', 256], ['bits_per_rgb', 8]]) put('visualInfo', p, f, v);
  };
  const pixelAddr = (img, x, y) => {
    const data = G.get32(img + IMG_DATA), bpl = G.gets32(img + IMG_BYTES_PER_LINE), bpp = G.gets32(img + IMG_BITS_PER_PIXEL);
    return { at: data + (y | 0) * bpl + (x | 0) * (bpp >> 3), bpp, data };
  };

  const state = { width: 0, height: 0, imageData: 0, palette: new Uint8Array(768),
                  // Interned atom names, and the window's own title when it sets one through ICCCM.
                  atoms: new Map(), windowName: '',
                  /*
                   * A VIRTUAL POINTER. X reports where the pointer IS; the host has only how far it
                   * moved. So the position is kept here, advanced by each delta and reset by
                   * XWarpPointer -- which is exactly the loop both games run, and it means their
                   * "subtract the centre" arithmetic works out to the delta they wanted.
                   * It is the server's pointer (x11-windows.js, on the root) seen from the window
                   * the host shows, whose coordinates a page's pointer is in (defined below).
                   */
                  pointer: null, buttons: 0,
                  // The top-level window's geometry, and the WM protocols it asked for (WM_DELETE_WINDOW).
                  win: { x: 0, y: 0, w: 0, h: 0 }, protocols: [],
                  dgaMouse: false,
                  // the events the client selected, on any of its windows (XSelectInput, XCreateWindow's event_mask)
                  eventMask: 0,
                  // selection owners by atom, and the window XSetInputFocus named (PointerRoot until one is)
                  selections: new Map(), focus: 1,
                  keysDown: new Set() };    // keycodes pressed and not yet released, for XQueryKeymap         // XF86DGADirectMouse: motion is reported as deltas

  /*
   * An event queue, because a real X server sends events a client waits for. Doom maps its window and
   * then blocks until an Expose arrives:
   *
   *     oktodraw = 0;
   *     while (!oktodraw) { XNextEvent(X_display, &X_event);
   *                         if (X_event.type == Expose && !X_event.xexpose.count) oktodraw = 1; }
   *
   * With nothing ever delivered that loop never ends — 1.98 million XNextEvent calls before the
   * profiler caught it. Mapping the window enqueues the Expose the server would have sent.
   *
   * The queue is Xlib's: every event a 96-byte XEvent, complete when it is queued (as the server
   * sent it), in order -- what XNextEvent takes from the front, XPutBackEvent puts there, and the
   * searches (XCheckMaskEvent...) take from the middle. The page's input is read into it at each call
   * that reads the connection (pump below), as Xlib reads the socket.
   */
  const queue = [];
  M.x11 = state;
  const raw96 = (ev) => { const raw = new Uint8Array(96); raw.set(ev.subarray ? ev.subarray(0, 96) : ev.slice(0, 96)); return raw; };
  // A host's event, 96 bytes as Xlib lays an XEvent out, delivered after those already queued.
  state.push = (ev) => { queue.push(raw96(ev)); syncQlen(); };
  /*
   * What the server sends. The page's motion is folded into a MotionNotify still waiting at the end
   * of the queue (the same window, child and state): one per look at the queue, with the position
   * of that moment, as PRISM always delivered it -- and, for the DGA mouse, the deltas added up.
   */
  const send = (raw, extra = {}) => {
    const v = new DataView(raw.buffer);
    if (extra.relative) { const [dx, dy] = extra.relative; for (const [o, d] of [[32, dx], [36, dy], [40, dx], [44, dy]]) v.setInt32(o, d, true); }
    const tail = queue[queue.length - 1];
    if (extra.host && tail && v.getInt32(0, true) === 6) {
      const t = new DataView(tail.buffer);
      if (t.getInt32(0, true) === 6 && [16, 24, 48].every((o) => t.getUint32(o, true) === v.getUint32(o, true))) {
        if (extra.relative) for (const o of [32, 36, 40, 44]) v.setInt32(o, v.getInt32(o, true) + t.getInt32(o, true), true);
        queue[queue.length - 1] = raw;
        return;
      }
    }
    queue.push(raw);
    syncQlen();
  };
  // An event this file makes itself: its type, then [offset, value] for each int field.
  const rawEvent = (type, fields, sent = false) => {
    const raw = new Uint8Array(96), v = new DataView(raw.buffer);
    v.setInt32(0, type, true); v.setInt32(8, sent ? 1 : 0, true); v.setUint32(12, (opened().last?.d ?? 0) >>> 0, true);
    for (const [o, x] of fields) v.setInt32(o, x | 0, true);
    return raw;
  };
  const clock = now ??(() => Math.floor(globalThis.performance?.now?.() ?? Date.now()) >>> 0);
  /*
   * An exposed part of a window, filled with its background before its Expose goes: a window shown for
   * the first time gets its pixels (x11-draw.js makes them on the first use), one that had some has the
   * part cleared.
   */
  const paint = (id, boxes, whole) => {
    const d = draw.window(id);
    if (!d) return;
    if (whole && !draw.pixels(id)) { draw.map(id); return; }
    for (const [x1, y1, x2, y2] of boxes) draw.api.XClearArea(0, id, x1, y1, x2 - x1, y2 - y1, 0);
  };
  const srv = createWindows({ screen, send, display: () => opened().last?.d ?? 0, now: () => clock(), paint, mutation });
  srv.setMods(() => kbd.mods());
  state.windows = srv;
  /*
   * THE WINDOW THE HOST SHOWS: the top-level window mapped last (or, before any is mapped, the first
   * made). Its pixels are the frame, its place is the one a page frames, and a page's pointer is in its
   * coordinates. The first top-level is WINDOW, the id this file gave its one window before the tree.
   */
  let frameId = 0;
  const frameWin = () => srv.get(frameId);
  srv.setFrame(frameWin);
  const frameOrigin = () => { const w = frameWin(); return w ? srv.origin(w) : { x: 0, y: 0 }; };
  state.pointer = {
    get x() { return srv.pointer.x - frameOrigin().x; }, set x(v) { srv.pointer.x = (v | 0) + frameOrigin().x; },
    get y() { return srv.pointer.y - frameOrigin().y; }, set y(v) { srv.pointer.y = (v | 0) + frameOrigin().y; },
  };
  let pointerPlaced = false;
  function syncWin() {
    const w = frameWin();
    if (!w) return;
    Object.assign(state.win, { x: w.x, y: w.y, w: w.w, h: w.h });
    publishWindow();
  }
  function setFrame(id) { if (frameId === id) return; frameId = id; syncWin(); }
  state.frameWindow = () => frameId;
  // What XOpenDisplay made for the display `d` (glx.js keeps its strings there).
  state.displayOf = displayOf;
  // Whether the client holds the pointer (XGrabPointer, or the DGA mouse): a page then sends motion, not a place.
  state.grabbed = () => !!(srv.grab && !srv.grab.implicit) || state.dgaMouse;
  // The Visual of that depth (8 PseudoColor, 24 TrueColor) on the display `d` opened, or 0.
  // The program's structure layout (x11-layout.js), for glx.js's XVisualInfo.
  state.layout = LY;
  state.visualFor = (d, depth) => { const p = displayOf(d); return p ? ((depth | 0) > 8 ? p.trueColor : p.pseudo) : 0; };
  state.display = () => opened().last && { ...opened().last };

  const api = {
    XOpenDisplay: (name) => openDisplay(name ? G.cstr(name) : ''),
    XCloseDisplay: (d) => { const p = opened().all.get(d >>> 0); if (p) { opened().all.delete(d >>> 0); if (opened().last === p) opened().last = [...opened().all.values()].pop() ?? null; } return 0; },
    /*
     * Xlib's functions for what its macros read, for a client that calls them (a binary may: they are
     * exported by libX11 beside the macros). Each reads the Display or Screen as the macro would.
     */
    XDisplayString: (d) => (displayOf(d) ? G.get32(displayOf(d).d + L.display.display_name) : 0),
    XDisplayName: (name) => name || (opened().last ? G.get32(opened().last.d + L.display.display_name) : gstr(':0')),
    XScreenCount: () => 1,
    XScreenOfDisplay: (d, n) => screenOf(d, n),
    XDefaultScreenOfDisplay: (d) => screenOf(d, 0),
    XDefaultRootWindow: () => ROOT,
    XDefaultDepth: () => 8,
    XDisplayPlanes: () => 8,
    XDisplayCells: () => 256,
    XDefaultDepthOfScreen: () => 8,
    XRootWindowOfScreen: (s) => (isScreen(s) ? G.get32(s + L.screen.root) : ROOT),
    XDefaultVisualOfScreen: (s) => (isScreen(s) ? G.get32(s + L.screen.root_visual) : 0),
    XDefaultColormapOfScreen: () => COLORMAP,
    XDefaultGCOfScreen: () => draw.api.XDefaultGC(),
    XBlackPixelOfScreen: () => api.XBlackPixel(),
    XWhitePixelOfScreen: () => api.XWhitePixel(),
    XDisplayOfScreen: (s) => (isScreen(s) ? G.get32(s + L.screen.display) : 0),
    XScreenNumberOfScreen: () => 0,
    XQLength: () => queue.length,
    XProtocolVersion: () => 11,
    XProtocolRevision: () => 0,
    XVendorRelease: () => 3300,
    XServerVendor: (d) => (displayOf(d) ? G.get32(displayOf(d).d + L.display.vendor) : 0),
    XImageByteOrder: () => 0,
    XBitmapUnit: () => 32,
    XBitmapPad: () => 32,
    XBitmapBitOrder: () => 0,
    // The requests so far are on the screen: a frame, for a client that draws with requests.
    // XSync reads what the server sent into the queue, and with discard drops the queue.
    XSync: (_d, discard) => { pump(); if (discard) { queue.length = 0; syncQlen(); } if (present()) onFrame?.(); return 0; },
    XFlush: () => { if (present()) onFrame?.(); return 0; },
    XSynchronize: () => 0,
    XDefaultScreen: () => 0,
    XRootWindow: () => ROOT,
    XCreateColormap: () => COLORMAP,
    XCreatePixmapCursor: () => 0,
    // A font cursor is named by its glyph; there is no pointer image to change, so the id is all it is.
    XCreateFontCursor: (_d, shape) => (shape | 0) + 1,
    XFreeCursor: () => 0,
    /*
     * SELECTIONS. This client is the only one, so a selection is owned by it or by nobody: a request
     * for one nobody owns is answered at once with a SelectionNotify whose property is None, which
     * is the protocol's "no conversion" and what a client waiting on the clipboard loops for.
     */
    XSetSelectionOwner: (_d, sel, owner) => { state.selections.set(sel >>> 0, owner >>> 0); return 1; },
    XGetSelectionOwner: (_d, sel) => state.selections.get(sel >>> 0) ?? 0,
    XConvertSelection: (_d, sel, target, _prop, requestor) => {
      send(rawEvent(31, [[16, requestor], [20, sel], [24, target], [28, 0], [32, clock()]]));
      return 1;
    },
    // No property is ever stored (XChangeProperty keeps nothing), so every read finds none.
    XGetWindowProperty: (_d, _w, _p, _o, _l, _del, _t, type, format, nitems, after, prop) => {
      for (const p of [type, nitems, after, prop]) if (p) putWord(p, 0);
      if (format) G.set32(format, 0);
      return 0;
    },
    XDeleteProperty: () => 0,
    /*
     * XSendEvent: the event as the client wrote it, send_event set, to the window (PointerWindow 0: the one
     * under the pointer; InputFocus 1: the focus) -- with an empty mask to the window's creator, which is
     * this client; else to a window that selected one of the mask's events, up its ancestors when
     * propagate says so (and none stops it), as the protocol's SendEvent.
     */
    XSendEvent: (_d, w, propagate, mask, ev) => {
      let win = (w >>> 0) === 0 ? srv.sprite : (w >>> 0) === 1 ? (srv.focus > 1 ? srv.get(srv.focus) : srv.sprite) : srv.get(w);
      if (!win) return 0;
      const raw = raw96(LY.eventIn(G.copyIn(ev, L.event.size)));
      new DataView(raw.buffer).setInt32(8, 1, true);
      if (!(mask >>> 0)) { send(raw); return 1; }
      for (; win; win = propagate ? win.parent : null) {
        if (win.mask & mask) { send(raw); return 1; }
        if (win.dnp & mask) break;
      }
      return 1;
    },
    XFetchName: (_d, _w, name) => {
      if (!name) return 0;
      const n = state.windowName, t = n ? M.rt.malloc(n.length + 1) : 0;   // XFree releases it
      if (t) G.copyOut(t, latin1(n, true));
      putWord(name, t);
      return t ? 1 : 0;
    },
    XGetInputFocus: (_d, focus, revert) => {
      if (focus) putWord(focus, srv.focus);
      if (revert) G.set32(revert, 1 /* RevertToPointerRoot */);
      return 1;
    },
    XSetInputFocus: (_d, w) => { srv.focus = w >>> 0; state.focus = srv.focus; return 1; },
    // The keys held now, one bit per keycode.
    XQueryKeymap: (_d, out) => {
      pump();
      G.copyOut(out, kbd.down);
      return 1;
    },
    // Xlib's search: column 0 of every keycode, then column 1 (so XK_Up is the arrow's 98, not the keypad's 80).
    XKeysymToKeycode: (_d, sym) => {
      if (xf86) return keysymToKeycode(sym >>> 0);
      const want = sym >>> 0, lower = want >= 0x41 && want <= 0x5a ? want + 32 : want;
      const codes = xf86 ? [...Object.keys(XF86_EXTENDED_SCAN).map(Number), ...Array.from({ length: 248 }, (_, i) => i + 8)] : Array.from({ length: 255 }, (_, i) => i + 1);
      for (const k of codes) { const s = symOf(k); if (s && (s === want || s === lower)) return k; }
      return 0;
    },
    // Into the image's own data, at its own depth -- 32, 16 or 8 bits a pixel, as XCreateImage made it.
    XPutPixel: (img, x, y, pixel) => {
      const { at, bpp, data } = pixelAddr(img, x, y);
      if (!data) return 0;
      if (bpp === 32) G.set32(at, pixel >>> 0); else if (bpp === 16) G.set16(at, pixel & 0xffff); else G.set8(at, pixel & 0xff);
      return 1;
    },
    XGetPixel: (img, x, y) => {
      const { at, bpp, data } = pixelAddr(img, x, y);
      if (!data) return 0;
      return bpp === 32 ? G.get32(at) : bpp === 16 ? G.get16(at) : G.get8(at);
    },
    // A new image of that rectangle, with its own data (Xlib's _XSubImage: what is outside the source is 0).
    XSubImage: (img, x, y, w, h) => {
      const bpp = G.gets32(img + IMG_BITS_PER_PIXEL), depth = G.gets32(img + IMG_DEPTH);
      const sw = G.gets32(img + IMG_WIDTH), sh = G.gets32(img + IMG_HEIGHT);
      const bpl = ((((w >>> 0) * bpp) + 31) >>> 5) << 2, data = M.rt.calloc(1, Math.max(1, bpl * (h >>> 0)));
      const sub = M.rt.calloc(1, IMG_SIZE);
      fillImage(sub, { w: w >>> 0, h: h >>> 0, depth, bpp, data, bpl });
      for (let j = 0; j < (h >>> 0); j++) for (let i = 0; i < (w >>> 0); i++) {
        const sx = (x | 0) + i, sy = (y | 0) + j;
        if (sx >= 0 && sy >= 0 && sx < sw && sy < sh) api.XPutPixel(sub, i, j, api.XGetPixel(img, sx, sy));
      }
      return sub;
    },
    // Every pixel increased by `value` (Xlib's _XAddPixel), in the image's own width.
    XAddPixel: (img, value) => {
      const w = G.gets32(img + IMG_WIDTH), h = G.gets32(img + IMG_HEIGHT);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) api.XPutPixel(img, i, j, (api.XGetPixel(img, i, j) + (value | 0)) >>> 0);
      return 0;
    },
    XDefineCursor: () => 0,
    /*
     * Grabs: the pointer's events go to the grab window -- as usual first when owner_events, and then
     * only those its event_mask names -- until the ungrab (x11-windows.js). GrabSuccess 0, or
     * GrabNotViewable 3 for a window not on the screen. GLQuake's GLX layer grabs the keyboard too.
     */
    XGrabPointer: (_d, w, owner, mask) => srv.grabPointer(w, owner, mask),
    XUngrabPointer: () => { srv.ungrabPointer(); return 1; },
    XGrabKeyboard: (_d, w, owner) => srv.grabKeyboard(w, owner),
    XUngrabKeyboard: () => { srv.ungrabKeyboard(); return 1; },
    XAllowEvents: () => 1,
    /*
     * THE WINDOW TREE (x11-windows.js): a change to a window's place, size or stacking sends its
     * ConfigureNotify and the Exposes of what it uncovered; one whose size changed is cleared and
     * exposed whole, its pixels made anew at the new size.
     */
    XMoveWindow: (_d, w, x, y) => configureWindow(w, { x, y }),
    XResizeWindow: (_d, w, width, height) => configureWindow(w, { w: width, h: height }),
    XMoveResizeWindow: (_d, w, x, y, width, height) => configureWindow(w, { x, y, w: width, h: height }),
    XSetWindowBorderWidth: (_d, w, bw) => configureWindow(w, { bw }),
    XRaiseWindow: (_d, w) => configureWindow(w, { stackMode: 0 }),
    XLowerWindow: (_d, w) => configureWindow(w, { stackMode: 1 }),
    // XWindowChanges { x, y, width, height, border_width, sibling, stack_mode }, its fields by CWX..CWStackMode.
    XConfigureWindow: (_d, w, mask, ch) => {
      const c = {}, at = (f) => LY.get(G, ch, 'windowChanges', f) | 0;
      if (ch) [['x', 'x'], ['y', 'y'], ['w', 'width'], ['h', 'height'], ['bw', 'border_width'], ['sibling', 'sibling'], ['stackMode', 'stack_mode']]
        .forEach(([k, f], i) => { if (mask & (1 << i)) c[k] = at(f); });
      return configureWindow(w, c);
    },
    XMapRaised: (d, w) => { configureWindow(w, { stackMode: 0 }); return api.XMapWindow(d, w); },
    XMapSubwindows: (_d, w) => { srv.mapSubwindows(w); return 1; },
    XUnmapWindow: (_d, w) => { srv.unmap(w); if ((w >>> 0) === frameId) showTop(); return 1; },
    XUnmapSubwindows: (_d, w) => { srv.unmapSubwindows(w); return 1; },
    XReparentWindow: (_d, w, parent, x, y) => { srv.reparent(w, parent, x, y); return 1; },
    XDestroyWindow: (_d, w) => { forget(srv.destroy(w)); return 1; },
    XDestroySubwindows: (_d, w) => { forget(srv.destroySubwindows(w)); return 1; },
    // XSetWindowAttributes: CWBackPixel 1<<1 (background_pixel 4), CWEventMask 1<<11 (event_mask 40),
    // CWDontPropagate 1<<12 (do_not_propagate_mask 44), CWOverrideRedirect 1<<9 (override_redirect 48).
    XChangeWindowAttributes: (_d, w, vmask, attrs) => { setAttributes(w, vmask, attrs); return 1; },
    XSetWindowBackground: (d, w, pixel) => { srv.setAttributes(w, { bgNone: false }); return draw.api.XSetWindowBackground(d, w, pixel); },
    /*
     * XWarpPointer MOVES THE POINTER, and here that is the whole mechanism rather than a courtesy.
     *
     * Both games use the same idiom: read a MotionNotify's absolute x, subtract the window centre to
     * get a delta, then warp back to the centre so the next one is a delta too. If the warp did
     * nothing -- as this stub did -- the position would keep drifting and the "delta" would grow
     * without bound until the pointer pinned itself to an edge. Quake even turns PointerMotionMask
     * off around its warp (vid_x.c:889) precisely because, on a server, the warp DOES look like motion:
     * it makes the events the hand would (and Doom's i_video.c skips the one that lands on the centre).
     * The destination is a place in dst, or with dst None a move by (x, y).
     */
    // To dst's x,y, or by x,y when dst is None (XWarpPointer(3)); the host's motion is read later, when the client reads.
    XWarpPointer: (_dpy, _src, dst, _sx, _sy, _sw, _sh, x, y) => {
      const to = srv.get(dst);
      if (to) { const o = srv.origin(to); srv.warp(o.x + (x | 0), o.y + (y | 0)); }
      else srv.warp(srv.pointer.x + (x | 0), srv.pointer.y + (y | 0));
      return 0;
    },
    XSelectInput: (_d, w, mask) => { state.eventMask |= mask; srv.select(w, mask); return 0; },
    XStoreName: (_d, _w, name) => { if (name) setTitle(G.cstr(name)); return 0; },

    /*
     * ICCCM: what a client tells a WINDOW MANAGER about itself. Quake's SUN driver sets every one of
     * them where its Linux driver sets none -- a program written for a workstation desktop against
     * one written for a Linux box in 1996.
     *
     * There is no window manager here, so these record what a page could use and otherwise answer
     * the way a server with nothing to argue about would. They are not stubs in the bad sense: an
     * atom really is an interned string, XAllocWMHints really does return storage the caller frees,
     * and getting THAT wrong is what makes a program crash rather than merely look plain.
     */
    XInternAtom: (_d, namePtr) => {
      const name = G.cstr(namePtr);
      if (!state.atoms.has(name)) state.atoms.set(name, state.atoms.size + 1);
      return state.atoms.get(name);
    },
    XChangeProperty: () => 0,
    /* One display, of the size the host installed (`screen`), by either spelling: the DisplayWidth macro is XDisplayWidth. */
    ScreenOfDisplay: (d, n) => screenOf(d, n) || 1,
    WidthOfScreen: (s) => (isScreen(s) ? G.gets32(s + L.screen.width) : screen[0]),
    HeightOfScreen: (s) => (isScreen(s) ? G.gets32(s + L.screen.height) : screen[1]),
    XDisplayWidth: () => screen[0],
    XDisplayHeight: () => screen[1],
    XSetWMProtocols: (_d, _w, atoms, n) => {
      state.protocols = Array.from({ length: n | 0 }, (_, i) => getWord(atoms + i * WORD));
      return 1;
    },
    XUndefineCursor: () => 0,
    // Zeroed storage the caller owns, which is the whole contract. Quake writes flags into it and
    // frees it; handing back 0 would be a null dereference two lines later.
    // XWMHints, XSizeHints, XClassHint: 36, 72 and 8 bytes on i386, 56, 80 and 16 on x86-64
    XAllocWMHints: () => M.rt.calloc(1, WORD === 8 ? 56 : 40),
    XAllocSizeHints: () => M.rt.calloc(1, 80),
    XAllocClassHint: () => M.rt.calloc(1, 2 * WORD),
    // Hints for a window manager there is not.
    XSetClassHint: () => 1,
    XSetWMHints: () => 1,
    XFree: (p) => { if (p) M.rt.free(p); return 1; },
    // The cut buffer: empty, as on a display nobody has copied anything to.
    XFetchBytes: (_d, n) => { if (n) G.set32(n, 0); return 0; },
    XFreeFont: () => 1,
    /*
     * The window's NAME, which is the one part of this a page can act on: XTextProperty's first
     * field is the string. It goes where XStoreName's would, so a shell that shows a title shows
     * this one too.
     */
    XSetWMProperties: (_d, _w, namePtr) => {
      if (!namePtr) return 0;
      const str = G.gets32(namePtr);
      if (str) setTitle(G.cstr(str));
      return 0;
    },
    XSetWindowColormap: () => 0,
    XAutoRepeatOn: () => 0,
    XAutoRepeatOff: () => 0,
    /*
     * Mapped, the window gets its MapNotify and its Exposes (x11-windows.js). A top-level one is the
     * window manager's too (`windowManager`): placed -- its synthetic ConfigureNotify first, as a
     * reparenting manager sends it -- and, as every desktop does, given the focus: a FocusIn to a client
     * that selected FocusChangeMask. Blender's GHOST takes that as the window's activation, and until
     * then ignores the pointer (ghostwinlay.c: win->active).
     */
    XMapWindow: (_d, w) => {
      const win = srv.get(w);
      if (!win || win.mapped) return 0;
      const top = win.parent === srv.root, managed = top && windowManager && !win.override;
      if (top && win.cls !== 2) { setFrame(win.id); draw.map(win.id); }
      if (managed) srv.configureNotifySent(win.id);
      srv.map(win.id);
      if (managed) { srv.focus = win.id; state.focus = win.id; srv.focusIn(win.id); }
      return 0;
    },
    XPutBackEvent: (_d, ev) => { queue.unshift(raw96(LY.eventIn(G.copyIn(ev, L.event.size)))); syncQlen(); return 0; },
    // XCreateImage allocated both; a client that owns the pixels sets data to NULL first (Abuse does).
    XDestroyImage: (img) => {
      if (!img) return 0;
      const data = G.get32(img + IMG_DATA);
      if (data) M.rt.free(data);
      M.rt.free(img);
      return 1;
    },
    // No extension at all, as XInitExtension says: a MIT-SHM client takes its XPutImage path.
    // No extension at all -- but MIT-SHM when the host offers it (`shm`), at its XFree86 3.3 numbers.
    XQueryExtension: (_d, name, op, ev, err) => {
      const has = shm && name && G.cstr(name) === 'MIT-SHM';
      [[op, SHM_MAJOR], [ev, SHM_EVENT_BASE], [err, SHM_ERROR_BASE]].forEach(([p, v]) => { if (p) G.set32(p, has ? v : 0); });
      return has ? 1 : 0;
    },
    // A one-bit pixmap: only ever an icon here, handed to a window manager there is none of.
    XCreateBitmapFromData: (d, dr, _data, w, h) => M.rt.XCreatePixmap(d, dr, w, h, 1),
    // Where a point of src is in dst, and the child of dst it is in (x11-windows.js). Same screen: True.
    XTranslateCoordinates: (_d, src, dst, x, y, dx, dy, child) => {
      const t = srv.translate(src, dst, x, y);
      if (dx) G.set32(dx, t.x);
      if (dy) G.set32(dy, t.y);
      if (child) putWord(child, t.child);
      return 1;
    },
    // The root, the parent and the children from the bottom of the stack up, in storage the caller XFrees.
    XQueryTree: (_d, w, root, parent, children, n) => {
      const win = srv.get(w) ?? srv.root, kids = win.kids.map((k) => k.id);
      if (root) putWord(root, ROOT);
      if (parent) putWord(parent, win.parent ? win.parent.id : 0);
      if (children) {
        const p = kids.length ? M.rt.malloc(4 * kids.length) : 0;
        kids.forEach((k, i) => putWord(p + WORD * i, k));
        putWord(children, p);
      }
      if (n) G.set32(n, kids.length);
      return 1;
    },
    /*
     * THE QUEUE'S SEARCHES (Xlib's XCheck*Event, XWindowEvent, XMaskEvent, XIfEvent): the first event
     * that matches, taken out of the queue wherever it is, the others left in their order. The window is
     * XAnyEvent's; a mask matches as XWindowEvent.c tests it (x11-windows.js eventMatchesMask). The
     * XCheck forms answer False at once; the others wait for one (wait()).
     */
    XCheckTypedEvent: (_d, type, ev) => check(ev, (r) => typeOf(r) === (type | 0)),
    XCheckTypedWindowEvent: (_d, w, type, ev) => check(ev, (r) => typeOf(r) === (type | 0) && windowOf(r) === (w >>> 0)),
    XCheckWindowEvent: (_d, w, mask, ev) => check(ev, (r) => windowOf(r) === (w >>> 0) && masked(r, mask)),
    XCheckMaskEvent: (_d, mask, ev) => check(ev, (r) => masked(r, mask)),
    XWindowEvent: (_d, w, mask, ev) => nextMatching(ev, (r) => windowOf(r) === (w >>> 0) && masked(r, mask), false, w, mask),
    XMaskEvent: (_d, mask, ev) => nextMatching(ev, (r) => masked(r, mask), false, 0, mask),
    XIfEvent: (d, ev, pred, arg) => nextIf(d, ev, pred, arg, false),
    XCheckIfEvent: (d, ev, pred, arg) => checkIf(d, ev, pred, arg),
    XPeekIfEvent: (d, ev, pred, arg) => nextIf(d, ev, pred, arg, true),
    XDefaultColormap: () => COLORMAP,
    // A colour's components from the colormap's pixel -- the palette XStoreColors filled.
    XQueryColor: (d, c, color) => M.rt.XQueryColors(d, c, color, 1),
    XQueryColors: (_d, _c, colors, n) => {
      for (let i = 0; i < (n | 0); i++) {
        const c = colors + i * L.color.size, p = LY.get(G, c, 'color', 'pixel') & 0xff;
        ['red', 'green', 'blue'].forEach((f, k) => put('color', c, f, state.palette[p * 3 + k] * 257));
        put('color', c, 'flags', 7);                                 // DoRed | DoGreen | DoBlue
      }
      return 1;
    },
    // XTextProperty { value, encoding, format, nitems }: the strings NUL-separated, STRING, 8 bits.
    XStringListToTextProperty: (list, count, prop) => {
      const strs = []; for (let i = 0; i < (count | 0); i++) strs.push(G.cstr(getWord(list + i * WORD)));
      const bytes = new TextEncoder().encode(strs.join('\0'));
      const v = M.rt.malloc(bytes.length + 1);
      G.copyOut(v, bytes); G.set8(v + bytes.length, 0);
      // value, encoding (XA_STRING), format, nitems: the int is padded to 8 before nitems on x86-64
      putWord(prop, v); putWord(prop + WORD, 31);
      G.set32(prop + 2 * WORD, 8); putWord(prop + (WORD === 8 ? 24 : 12), bytes.length);
      return 1;
    },
    XUnloadFont: () => 1,
    // A window's attributes (XWindowAttributes, i386): its geometry, class, map state and event masks.
    XGetWindowAttributes: (_d, w, a) => {
      const A = L.windowAttributes, win = srv.get(w) ?? srv.root;
      G.fill(a, A.size, 0);
      const set = (f, v) => put('windowAttributes', a, f, v);
      [['x', win.x], ['y', win.y], ['width', win.w], ['height', win.h], ['border_width', win.bw], ['depth', 8]].forEach(([f, v]) => set(f, v));
      set('visual', api.XDefaultVisual(_d, 0));
      set('root', ROOT);
      set('class', win.cls);
      set('colormap', COLORMAP);
      set('map_installed', 1);
      set('map_state', !win.mapped ? 0 : srv.viewable(win) ? 2 : 1);   // IsUnmapped, IsUnviewable, IsViewable
      // all_event_masks 72, your_event_mask 76, do_not_propagate_mask 80, override_redirect 84
      for (const [f, v] of [['all_event_masks', win.mask], ['your_event_mask', win.mask], ['do_not_propagate_mask', win.dnp], ['override_redirect', win.override ? 1 : 0]]) set(f, v);
      set('screen', screenOf(_d, 0));
      return 1;
    },
    // A window's place in its parent, size and border; a pixmap's size; the root's, the screen's.
    XGetGeometry: (_d, dr, root, x, y, w, h, border, depth) => {
      const win = srv.get(dr), pix = !win && draw.window(dr);
      const g = win ? [win.x, win.y, win.w, win.h, win.bw] : pix ? [0, 0, pix.w, pix.h, 0] : [state.win.x, state.win.y, state.win.w, state.win.h, 0];
      if (root) putWord(root, ROOT);
      [[x, g[0]], [y, g[1]], [w, g[2]], [h, g[3]], [border, g[4]], [depth, 8]].forEach(([p, v]) => { if (p) G.set32(p, v); });
      return 1;
    },
    // Where the pointer is, on the root and in w; the child of w it is in; the modifiers and buttons held.
    XQueryPointer: (_d, w, root, child, rx, ry, wx, wy, mask) => {
      pump();
      const win = srv.get(w) ?? srv.root, o = srv.origin(win);
      if (root) putWord(root, ROOT);
      if (child) putWord(child, srv.pointerChild(win.id));
      for (const [p, v] of [[rx, srv.pointer.x], [ry, srv.pointer.y], [wx, srv.pointer.x - o.x], [wy, srv.pointer.y - o.y]]) if (p) G.set32(p, v);
      if (mask) G.set32(mask, srv.state());
      return 1;
    },
    // The Visual's own id, read as Xlib reads it; 1 for something that is not one of ours.
    XVisualIDFromVisual: (v) => ([...opened().all.values()].some((p) => p.pseudo === (v >>> 0) || p.trueColor === (v >>> 0))
      ? G.get32(v + L.visual.visualid) : PSEUDO_ID),
    // The root's Visual, as DefaultVisual reads it; 1 (a non-null Visual *) before any display is open.
    XDefaultVisual: (d) => state.visualFor(d, 8) || 1,
    XFreeColormap: () => 0,

    /*
     * XGetVisualInfo returns an ARRAY, and its caller keeps the pointer: Quake II's rw_x11.c holds
     * `x_visinfo` for the life of the window and reads `->depth` on every mode change. So this
     * allocates rather than filling a caller's struct, which is the one real difference from
     * XMatchVisualInfo above.
     *
     * One visual, 8-bit PseudoColor, which is what ref_soft asks for -- it is a palettised renderer
     * and `pwidth = x_visinfo->depth / 8` has to come out 1.
     */
    XGetVisualInfo: (_dpy, _mask, _template, nitemsPtr) => {
      // struct XVisualInfo { Visual *visual; VisualID visualid; int screen, depth, class;
      //                      unsigned long red_mask, green_mask, blue_mask;
      //                      int colormap_size, bits_per_rgb; }
      const SIZE = L.visualInfo.size;
      const p = M.rt.malloc(SIZE);
      if (!p) return 0;
      G.fill(p, SIZE, 0);
      pseudoInfo(_dpy, p);
      if (nitemsPtr) G.set32(nitemsPtr, 1);
      return p;
    },


    /** A visual is always available and always 8-bit PseudoColor, which is what Doom asks for. */
    XMatchVisualInfo: (_dpy, _screen, depth, _class, vinfo) => {
      if ((depth | 0) !== 8) return 0;
      // struct XVisualInfo { Visual *visual; VisualID visualid; int screen, depth; int class; ... }
      /*
       * `class` matters and was the thing left unset. Doom uploads its palette only under
       *   if (X_visualinfo.class == PseudoColor && X_visualinfo.depth == 8)
       * so a zero here meant XStoreColors was never called, PENS stayed 0, and the game rendered
       * into a canvas with no colours — 213 fps of black.
       */
      pseudoInfo(_dpy, vinfo);
      return 1;
    },

    /*
     * A window in the tree (x11-windows.js), under its parent (the root for an unknown one); an
     * InputOutput one gets pixels in x11-draw.js when something draws into it or it is shown. Its
     * background is XSetWindowAttributes.background_pixel when CWBackPixel says it was set, else None:
     * nothing is painted where it is exposed. Event masks, do_not_propagate and override_redirect come
     * from the attributes as XChangeWindowAttributes takes them.
     */
    XCreateWindow: (_d, parent, x, y, w, h, bw, _depth, cls, _visual, mask, attrs) => {
      const has = attrs && (mask & (1 << 1));
      const id = createWindow(parent, x, y, w, h, bw, (cls | 0) === 2 ? 2 : 1, has ? LY.get(G, attrs, 'setWindowAttributes', 'background_pixel') : 0, !has);
      setAttributes(id, mask, attrs);
      return id;
    },
    // The convenience form: an InputOutput window with a border and a background pixel.
    XCreateSimpleWindow: (_d, parent, x, y, w, h, bw, _border, background) => createWindow(parent, x, y, w, h, bw, 1, background, false),

    XCreateImage: (_dpy, vis, depth, _fmt, off, data, w, h, pad, bpl) => {
      // Deeper than 8 bits is a TrueColor image, 32 bits a pixel; only such a client draws with one.
      const deep = (depth | 0) > 8, bpp = deep ? 32 : 8;
      const img = M.rt.malloc(IMG_SIZE);
      G.fill(img, IMG_SIZE, 0);
      fillImage(img, { w: w | 0, h: h | 0, depth: depth | 0, bpp, data: data | 0, bpl: (bpl | 0) || (w | 0) * (bpp >> 3), offset: off | 0, pad: pad | 0, visual: vis });
      if (deep) return img;
      state.width = w | 0; state.height = h | 0; state.imageData = data | 0;
      publishGeometry();
      return img;
    },

    /*
     * The frame. Doom has already drawn into the image's own buffer, so there is nothing to copy —
     * publishing the address is the whole operation, and the page reads guest memory from there.
     */
    XPutImage: (_dpy, drawable, _gc, img, sx, sy, dx, dy, pw, ph) => {
      const data = G.gets32(img + IMG_DATA);
      const w = G.gets32(img + IMG_WIDTH);
      const h = G.gets32(img + IMG_HEIGHT);
      const bpp = G.gets32(img + IMG_BITS_PER_PIXEL);
      /*
       * Into the pixels of a drawable that has some -- a pixmap, or a window something has DRAWN into
       * -- the image is converted there. Only an 8-bit frame that is the whole window keeps the path
       * Doom has always taken: the page reads the image's own buffer, through the palette. A PART of
       * one goes into the window's pixels at its place, however few it has: Abuse's put_part_image
       * puts a 260x175 dialog at an offset of a 320x200 window, which the image path showed as the
       * whole frame.
       */
      const target = draw.window(drawable);
      const whole = bpp === 8 && (!target?.window || (pw >>> 0) >= target.w && (ph >>> 0) >= target.h);
      // Only the window the host shows can be shown by its image; any other window holds the pixels.
      const other = target?.window && (drawable >>> 0) !== frameId;
      if (target && ((target.addr || target.px || !target.window || bpp !== 8 || !whole) && !(whole && target.window) || other)) {
        /*
         * The window's last whole frame went by the image path, so its pixels never saw it: put it
         * there first, as a server's one window would hold it, and this part over it. Abuse puts its
         * title whole, then its menu's icons as parts.
         */
        // The image last PUT whole, not the last one created: XCreateImage names its image as the frame
        // (Doom publishes it before its first put), and Abuse creates its gamma dialog's 260x175 image
        // just before putting it at 24,9 -- carried as "the frame", it was drawn again at 0,0.
        const shown = state.shownWhole;
        if (target.window && state.lastPut === 'image' && shown) {
          draw.putImage(drawable, shown.data, shown.w, shown.h, shown.bpl, 8,
            0, 0, 0, 0, shown.w, shown.h, state.palette);
        }
        state.lastPut = 'surface';
        draw.putImage(drawable, data, w, h, G.gets32(img + IMG_BYTES_PER_LINE), bpp,
          sx | 0, sy | 0, dx | 0, dy | 0, pw >>> 0, ph >>> 0, state.palette);
        /*
         * A put that covers the window is a frame. A PART is not: Abuse's update_dirty puts one per
         * dirty rectangle, dozens a frame, and presenting (and pacing) each one counted every
         * rectangle as a frame. The parts stay drawn and are presented where the client next looks
         * at its connection -- XPending with nothing waiting, XSync, XFlush -- once a frame.
         */
        const covers = !target.window || ((pw >>> 0) >= target.w && (ph >>> 0) >= target.h);
        if (covers && present()) onFrame?.();
        return 0;
      }
      surfaceMode = false;
      state.lastPut = 'image';
      state.imageData = data; state.width = w; state.height = h;
      state.shownWhole = { data, w, h, bpl: G.gets32(img + IMG_BYTES_PER_LINE) };
      publishGeometry();
      if (publish) Atomics.add(publish.ctrl, SLOT.FRAME, 1);
      frameHook?.({ pixels: G.view(data, state.shownWhole.bpl * h) ?? G.copyIn(data, state.shownWhole.bpl * h), width: w, height: h, bpl: state.shownWhole.bpl, palette: state.palette });
      // The frame boundary, which is where a host paces: XPutImage is exactly when an X client
      // presents, so blocking here is indistinguishable from a slower machine.
      if (onFrame) onFrame();
      return 0;
    },

    /*
     * MIT-SHM is refused by default. "No" is a supported answer — every X program of this era carries
     * the ordinary XImage path as its fallback. A host running binaries linked against the real Xlib
     * offers it (`shm`), because there it is no pretence: the "server" reads the program's memory
     * wherever an image's data is, so a shared segment is only that memory at the address shmat gave,
     * and XShmPutImage is XPutImage plus the ShmCompletion a client waits for before its next frame.
     */
    XShmQueryExtension: () => (shm ? 1 : 0),
    XShmQueryVersion: (_d, major, minor, pixmaps) => {
      if (!shm) return 0;
      if (major) G.set32(major, 1); if (minor) G.set32(minor, 1); if (pixmaps) G.set32(pixmaps, 0);
      return 1;
    },
    XShmPixmapFormat: () => (shm ? 2 /* ZPixmap */ : 0),
    /*
     * THE DGA MOUSE (XFree86-DGA 1.0). The default mouse of GLQuake, Quake II 3.21, Quake III and Enemy
     * Territory (in_dgamouse 1): with XF86DGADirectMouse on, the server reports relative motion and the
     * pointer stops being a position (srv.relativeMotion, from the host mouse's deltas). `state.grabbed`
     * says so, but no host reads it yet: asking the page to capture the pointer (MOUSE_MODE 2, Pointer
     * Lock) is the X11 step of the guest interface's order (docs/ARCHITECTURE.md). Refusing it sends them to their fallback, which warps the pointer to the centre and waits
     * for the motion event a real server sends for the warp -- one this Xlib does not send -- so Enemy
     * Territory's menu cursor never left the corner. Only the mouse: direct framebuffer access is refused
     * (DirectVideo with any other flag answers 0, GetVideo fails), as a server whose screen cannot be mapped.
     */
    XF86DGAQueryVersion: (_dpy, major, minor) => {
      if (major) G.set32(major, 1);
      if (minor) G.set32(minor, 0);
      return 1;
    },
    XF86DGAQueryExtension: (_dpy, eventBase, errorBase) => {
      if (eventBase) G.set32(eventBase, 0);
      if (errorBase) G.set32(errorBase, 0);
      return 1;
    },
    XF86DGADirectVideo: (_dpy, _screen, flags) => {
      if (flags & ~0x4) return 0;                       // only XF86DGADirectMouse
      state.dgaMouse = (flags & 0x4) !== 0;
      return 1;
    },
    XF86DGAQueryDirectVideo: (_dpy, _screen, flags) => { if (flags) G.set32(flags, 0); return 1; },
    XF86DGAGetVideoLL: () => 0, XF86DGAGetVideo: () => 0, XF86DGADirectVideoLL: () => 0,
    XF86DGAGetViewPortSize: () => 0, XF86DGASetViewPort: () => 0, XF86DGAGetVidPage: () => 0, XF86DGASetVidPage: () => 0,
    XF86DGAInstallColormap: () => 0, XF86DGAForkApp: () => -1, XF86DGAViewPortChanged: () => 1,
    /*
     * XFree86-VidModeExtension: the gamma ramp, as a server with the extension keeps it -- 256 entries a
     * channel, identity until a program sets one, which is kept (state.gammaRamp) for a host to apply. Doom 3's
     * glimp.cpp calls these without asking QueryVersion and reads the ramp size into an uninitialised local,
     * so a display that answered "missing" left it a garbage size, a NULL malloc and a resample written from
     * address 0 over the engine's statics. QueryVersion says absent: there is no monitor whose mode could
     * switch, and a program told otherwise goes on to switch it.
     */
    XF86VidModeQueryVersion: () => 0,
    ...Object.fromEntries(['GetAllModeLines', 'SwitchToMode', 'SetViewPort', 'GetGamma', 'SetGamma'].map((n) => [`XF86VidMode${n}`,
      () => { throw new Error(`x11: XF86VidMode${n} after its QueryVersion answered "not present"`); }])),
    XF86VidModeGetGammaRampSize: (_d, _s, out) => { if (out) G.set32(out, RAMP); return 1; },
    XF86VidModeGetGammaRamp: (_d, _s, size, r, g, b) => {
      if (size !== RAMP) return 0;
      [r, g, b].forEach((p, c) => { if (p) gammaRamp()[c].forEach((v, i) => G.set16(p + 2 * i, v)); });
      return 1;
    },
    XF86VidModeSetGammaRamp: (_d, _s, size, r, g, b) => {
      if (size !== RAMP) return 0;
      [r, g, b].forEach((p, c) => { if (p) for (let i = 0; i < RAMP; i++) gammaRamp()[c][i] = G.get16(p + 2 * i); });
      return 1;
    },
    // The X Input extension is refused the same way: NoSuchExtension, and no devices beyond the core pointer.
    XGetExtensionVersion: () => 1,     // NoSuchExtension, which <X11/extensions/XInput.h> defines as (XExtensionVersion *)1
    XListInputDevices: (_d, n) => { if (n) G.set32(n, 0); return 0; },
    XFreeDeviceList: () => {},
    XOpenDevice: () => 0,
    XCloseDevice: () => 0,
    XSelectExtensionEvent: () => 0,
    XGetSelectedExtensionEvents: (_d, _w, mine, _ml, all, _al) => { for (const p of [mine, all]) if (p) G.set32(p, 0); return 0; },
    XQueryDeviceState: () => 0,
    XFreeDeviceState: () => {},
    XShmGetEventBase: () => SHM_EVENT_BASE,
    // XCreateImage's image, with the segment kept in obdata as Xlib keeps it (XShmPutImage reads it back).
    XShmCreateImage: (d, vis, depth, fmt, data, info, w, h) => {
      if (!shm) return 0;
      const bpp = (depth | 0) > 8 ? 32 : 8, bpl = ((((w >>> 0) * bpp) + 31) >>> 5) << 2;
      const img = api.XCreateImage(d, vis, depth, fmt, 0, data, w, h, 32, bpl);
      put('image', img, 'obdata', info);
      return img;
    },
    /*
     * Attach and detach report SUCCESS, which is the truthful answer rather than a convenient one:
     * there is nothing attached, so detaching it cannot fail. Returning False sent Doom into
     * I_Error -> I_ShutdownGraphics -> I_Error until the stack ran out. Attaching names the segment
     * (XShmSegmentInfo.shmseg, an XID), as Xlib's XShmAttach does.
     */
    XShmAttach: (_d, info) => { if (info && !LY.get(G, info, 'shmSegmentInfo', 'shmseg')) put('shmSegmentInfo', info, 'shmseg', nextShmSeg++); return 1; },
    XShmDetach: () => 1,
    XShmPutImage: (d, dr, gc, img, sx, sy, dx, dy, w, h, sendEvent) => {
      api.XPutImage(d, dr, gc, img, sx, sy, dx, dy, w, h);
      if (sendEvent) {
        const E = XLIB_I386.shmCompletionEvent, I = L.shmSegmentInfo, info = G.get32(img + IMG.obdata);
        const ev = new Uint8Array(96), v = new DataView(ev.buffer);
        v.setInt32(E.type, SHM_EVENT_BASE + 0 /* ShmCompletion */, true);
        v.setUint32(E.display, d >>> 0, true); v.setUint32(E.drawable, dr >>> 0, true);
        v.setInt32(E.major_code, SHM_MAJOR, true); v.setInt32(E.minor_code, X_SHM_PUT_IMAGE, true);
        if (info) {
          v.setUint32(E.shmseg, G.get32(info + I.shmseg), true);
          v.setUint32(E.offset, (G.get32(img + IMG_DATA) - G.get32(info + I.shmaddr)) >>> 0, true);
        }
        state.push(ev);
      }
      return 1;
    },

    /** The palette. XColor is { pixel, red, green, blue, flags, pad } with 16-bit components. */
    XStoreColors: (_dpy, _cmap, colors, n) => {
      for (let i = 0; i < (n | 0); i++) {
        const c = colors + i * 12;
        const pixel = G.gets32(c) & 0xff;
        state.palette[pixel * 3] = G.get16(c + 4) >> 8;
        state.palette[pixel * 3 + 1] = G.get16(c + 6) >> 8;
        state.palette[pixel * 3 + 2] = G.get16(c + 8) >> 8;
      }
      // A window shown through the pens it was put in takes the new colours, as PseudoColor does.
      draw.recolour(state.palette);
      if (present()) onFrame?.();
      if (publish) {
        publish.pal.set(state.palette);
        Atomics.store(publish.ctrl, SLOT.PENS, 256);
        Atomics.add(publish.ctrl, SLOT.PALGEN, 1);
      }
      return 0;
    },

    /*
     * Input. The host has PC scan codes; a keycode is XFree86's number for that key (keycodeOf). The
     * page's keys and pointer are read into the queue first (pump), as Xlib reads its connection.
     */
    XPending: () => {
      pump();
      const n = queue.length;
      // A client that draws and polls has finished a frame when nothing is waiting for it.
      if (!n && present()) onFrame?.();
      syncQlen();
      return n;
    },
    // QueuedAlready counts what is queued; the other modes read the connection first.
    XEventsQueued: (dpy, mode) => ((mode | 0) === 0 ? queue.length : M.rt.XPending(dpy)),
    /*
     * XPeekEvent: the next event WITHOUT removing it, so the following XNextEvent hands back exactly
     * what was peeked -- Quake III peeks after a KeyRelease to see whether a KeyPress of the same key
     * follows (auto-repeat).
     */
    XPeekEvent: (_dpy, ev) => nextMatching(ev, null, true, 0, 0),
    /*
     * Errors: this server raises none, so a handler is recorded and never called; the text is what
     * Xlib prints for a code it has no name for.
     */
    XSetErrorHandler: (h) => { const old = errorHandler; errorHandler = h; return old; },
    XGetErrorText: (_dpy, code, buf, n) => {
      if (n > 0) { const b = new TextEncoder().encode(`X error ${code | 0}`.slice(0, n - 1)); G.copyOut(buf, b); G.set8(buf + b.length, 0); }
      return 0;
    },
    // Pointer acceleration: the server's defaults (2/1 above 4 pixels), and a change is kept.
    XGetPointerControl: (_dpy, num, den, thr) => {
      if (num) G.set32(num, pointerCtl[0]); if (den) G.set32(den, pointerCtl[1]); if (thr) G.set32(thr, pointerCtl[2]);
      return 0;
    },
    XChangePointerControl: (_dpy, doAccel, doThr, num, den, thr) => { if (doAccel) { pointerCtl[0] = num; pointerCtl[1] = den; } if (doThr) pointerCtl[2] = thr; return 0; },
    // One thread here, so Xlib's thread support is trivially there.
    XInitThreads: () => 1,
    // The connection's descriptor: a number no file here uses. select() on it reports nothing ready,
    // which is true -- every event this server has is already in the queue XPending counts.
    XConnectionNumber: () => 1000,
    // TrueColor, so black is 0 and white every bit of the visual's 24.
    XBlackPixel: () => 0,
    XWhitePixel: () => 0xffffff,
    // A window manager would read these; there is none, and the window's size is set by XCreateWindow.
    XSetWMNormalHints: () => {},

    /*
     * The next event, taken. The POINTER is read before the keyboard (pump), because a game reads its
     * mouse every frame and its keys occasionally: motion left behind a queue of keystrokes would make
     * aiming lag behind typing. Under the DGA mouse (XF86DGADirectMouse, src/env/glx.js) a MotionNotify
     * carries how far the pointer MOVED, in x and y and in x_root and y_root alike -- GLQuake reads the
     * first pair, Quake III and Enemy Territory the second.
     */
    XNextEvent: (_dpy, ev) => nextMatching(ev, null, false, 0, 0),
    /*
     * Extensions this server does not have (XInitExtension: none -- XQueryExtension says so too), and libXext's
     * bookkeeping a client library keeps of them: XExtensionInfo { head, cur, ndisplays } and per display
     * XExtDisplayInfo { next, display, codes, data }, codes NULL for an extension that is absent.
     */
    XInitExtension: () => 0,
    XextCreateExtension: () => M.rt.calloc(1, 3 * WORD),
    XextDestroyExtension: () => {},
    XextFindDisplay: () => 0,
    XextAddDisplay: (_info, dpy, _name, _hooks, _nevents, data) => {
      const p = M.rt.calloc(1, 4 * WORD);
      putWord(p + WORD, dpy); putWord(p + 3 * WORD, data);
      return p;
    },
    XextRemoveDisplay: () => 1,
    XMissingExtension: () => 0,
    XGetErrorDatabaseText: (_dpy, _name, _msg, dflt, buf, n) => {
      if (!buf || n <= 0) return 0;
      const s = dflt ? G.cstr(dflt) : '';
      let k = 0;
      for (; k < s.length && k < n - 1; k++) G.set8(buf + k, s.charCodeAt(k) & 255);
      G.set8(buf + k, 0);
      return 0;
    },
    _XGetRequest: () => { throw new Error('x11: a protocol request for an extension this server does not have'); },
    _XReply: () => { throw new Error('x11: a protocol reply from an extension this server does not have'); },
    _XRead: () => { throw new Error('x11: _XRead: no extension protocol here'); },
    _XReadPad: () => { throw new Error('x11: _XReadPad: no extension protocol here'); },
    // The output buffer sent: every request here has already been carried out.
    _XFlush: () => {},
    /*
     * MIT-SHM's read: the drawable's rectangle at (x, y), the image's size, into the image's own data
     * (its shared segment), as XGetImage reads it -- ZPixmap, 32 bits a pixel -- row by row at the
     * image's bytes_per_line. False for a drawable with no pixels or another image format.
     */
    XShmGetImage: (d, dr, img, x, y, planeMask) => {
      const w = G.gets32(img + IMG_WIDTH), h = G.gets32(img + IMG_HEIGHT);
      if (G.gets32(img + IMG_FORMAT) !== 2 || G.gets32(img + IMG_BITS_PER_PIXEL) !== 32) return 0;
      const got = M.rt.XGetImage(d, dr, x, y, w, h, planeMask, 2);
      if (!got) return 0;
      const src = getWord(got + IMG_DATA), dst = getWord(img + IMG_DATA), bpl = G.gets32(img + IMG_BYTES_PER_LINE);
      for (let j = 0; j < h; j++) G.move(dst + j * bpl, src + j * w * 4, w * 4);
      M.rt.XDestroyImage(got);
      return 1;
    },
    _XEatData: () => { throw new Error('x11: _XEatData: no extension protocol here'); },
    _XSetLastRequestRead: () => 0,
    // XKB: the library is version 1.0 and the server has no such extension, which a client takes in its stride
    XkbLibraryVersion: (major, minor) => { if (major) G.set32(major, 1); if (minor) G.set32(minor, 0); return 1; },
    XkbQueryExtension: () => 0,
    // Only asked once XkbQueryExtension said yes, which it never does here: not supported.
    XkbSetDetectableAutoRepeat: (_d, _on, supported) => { if (supported) G.set32(supported, 0); return 0; },
    XkbGetState: (_dpy, _dev, st) => { if (st) G.fill(st, 18, 0); return 0; },
    XkbKeycodeToKeysym: (_dpy, code, _group, level) => symAt(code & 255, level | 0),

    /*
     * XLookupString, which is the OTHER way an X client asks what a key was -- and it was a stub
     * returning 0, so every client that uses it saw every key as nothing.
     *
     * Doom asks with XKeycodeToKeysym and worked from the first day; Quake II's XLateKey
     * (linux/rw_x11.c:447) asks with this one, and `keysym` is an OUT parameter it never wrote. Every
     * key therefore translated to 0, Quake II ignored all of them, and the game looked perfectly
     * healthy while being completely deaf: it rendered, it ran its server, it stood still.
     *
     * The real function fills in the keysym AND writes the composed characters into the caller's
     * buffer, returning how many. The printable range is the keysym itself, which is how X defines
     * the Latin-1 keysyms; anything else composes to no characters, and saying 0 there is not a
     * shortcut -- it is what a real Xlib answers for a function key.
     */
    XLookupKeysym: (ev, col) => (ev ? symAt(G.gets32(ev + L.event['xkey.keycode']) & 255, col | 0) : 0),
    /*
     * The keysym and the characters a key event makes: what the visitor's layout typed on that key
     * (keys, 'typed' mode), else Xlib's _XTranslateKey over the keymap with the event's state (Shift,
     * Caps Lock, Num Lock on the keypad) and _XTranslateKeySym (Control making control characters)
     * -- x11-keymap.js. With the 'scan' numbering, PRISM's one-column table and printable characters.
     */
    XLookupString: (ev, buf, n, ksOut, _status) => {
      const code = ev ? G.gets32(ev + L.event['xkey.keycode']) & 255 : 0, st = ev ? G.get32(ev + L.event['xkey.state']) : 0;
      const typed = keys.char(scanOf(code));
      let ks, chars;
      if (typed || !xf86) {
        ks = typed || keysymFor(scanOf(code));
        chars = ks >= 0x20 && ks <= 0x7e ? [ks] : [];
      } else {
        ks = translateKey(code, st);
        chars = keysymChars(ks, st);
      }
      if (ksOut) putWord(ksOut, ks);
      if (!buf || (n | 0) <= 0) return 0;
      chars = chars.slice(0, n | 0);
      G.copyOut(buf, Uint8Array.from(chars));
      if ((n | 0) > chars.length) G.set8(buf + chars.length, 0);
      return chars.length;
    },
    XKeycodeToKeysym: (_dpy, code, col) => symAt(code & 255, col | 0),
    // The server's keycode range, its keymap (two keysyms a keycode, storage the caller XFrees) and modifier map.
    XDisplayKeycodes: (_d, min, max) => {
      if (min) G.set32(min, xf86 ? MIN_KEYCODE : 1);
      if (max) G.set32(max, xf86 ? MAX_KEYCODE : 255);
      return 1;
    },
    XGetKeyboardMapping: (_d, first, count, per) => {
      const n = Math.max(1, count | 0), p = M.rt.malloc(4 * PER_KEYCODE * n);
      for (let i = 0; i < n; i++) {
        const code = ((first & 255) + i) & 255, s = xf86 ? (KEYMAP.get(code) ?? [0, 0]) : [keysymFor(code), 0];
        for (let c = 0; c < PER_KEYCODE; c++) putWord(p + WORD * (PER_KEYCODE * i + c), s[c] || 0);
      }
      if (per) G.set32(per, PER_KEYCODE);
      return p;
    },
    // XModifierKeymap { int max_keypermod; KeyCode *modifiermap }: two keys for each of the eight modifiers.
    XGetModifierMapping: () => {
      const p = M.rt.malloc(8), map = M.rt.malloc(16);
      G.set32(p, 2); putWord(p + WORD, map);
      G.copyOut(map, Uint8Array.from(modmap.flat()));
      return p;
    },
    XFreeModifiermap: (p) => { if (p) { M.rt.free(getWord(p + WORD)); M.rt.free(p); } return 1; },
    XGetPointerMapping: (_d, map, n) => { for (let i = 0; i < Math.min(3, n | 0); i++) G.set8(map + i, i + 1); return 3; },
    XRefreshKeyboardMapping: () => 0,
    // A keysym's name, in storage Xlib owns (kept here, one string a name); and back.
    XKeysymToString: (ks) => {
      const name = keysymName(ks >>> 0);
      if (!name) return 0;
      const names = opened().last?.keysyms ?? opened().keysyms;
      if (!names.has(name)) names.set(name, gstr(name));
      return names.get(name);
    },
    XStringToKeysym: (s) => (s ? keysymOf(G.cstr(s)) : 0),
    /*
     * XTEST: input made by the client, as the devices would make it -- the same delivery as the page's
     * (x11-windows.js), so a program, or tests/x11/xevents.c, can drive it exactly as on a real server.
     */
    XTestQueryExtension: (_d, ev, err, major, minor) => {
      for (const [p, v] of [[ev, 0], [err, 0], [major, 2], [minor, 2]]) if (p) G.set32(p, v);
      return 1;
    },
    XTestFakeKeyEvent: (_d, code, press) => { pump(); key(code & 255, !!press); return 1; },
    XTestFakeButtonEvent: (_d, b, press) => { pump(); srv.button(b | 0, !!press); return 1; },
    XTestFakeMotionEvent: (_d, _screen, x, y) => { pump(); srv.motion(x | 0, y | 0); return 1; },
    XTestFakeRelativeMotionEvent: (_d, x, y) => { pump(); srv.motion(srv.pointer.x + (x | 0), srv.pointer.y + (y | 0)); return 1; },
  };

  /*
   * THE PAGE'S INPUT, read into the server (x11-windows.js) at each call that reads the connection.
   *
   * Buttons are edges here even though the channel carries a level, because X sends ButtonPress and
   * ButtonRelease and a client counts them (Doom's `event.data1` is built from the STATE mask, but
   * Quake's `case ButtonPress` is an edge). Comparing against the last mask turns one into the other,
   * one button a press, as a real server sends them. Where the page reports a POSITION (Live C, no
   * capture), the pointer is brought there first: a server sends the MotionNotify that brings the
   * pointer to a click before its ButtonPress, and a client that takes the place of a click from its
   * last motion (Blender) clicked where the pointer had been. Otherwise the page's motion is a delta,
   * added to the pointer, or under the DGA mouse sent as it is.
   */
  const HOST = { host: true };
  /*
   * Where the host's pointer already is when the first window is made is where the server's pointer
   * starts: it was there all along, so no MotionNotify brings it (xev on a real server gets none).
   */
  let pointerStarted = false;
  function placePointer() {
    if (pointerStarted || mutation === 'initialMotion') return;
    pointerStarted = true;
    const at = mouse?.position?.();
    if (!at) return;
    const o = frameOrigin();
    srv.pointer.x = o.x + (at.x | 0); srv.pointer.y = o.y + (at.y | 0);
  }
  /*
   * The page's pointer follows the grab: while the client holds the pointer (an active XGrabPointer, or
   * the DGA mouse) the host is asked for MOUSE_MODE 2, motion rather than a place (webhost's mouse.want;
   * MIRAGE's page then takes Pointer Lock on a click), and given back the mode it had when the grab ends.
   * A client that never grabs never writes the slot.
   */
  let modeBeforeGrab = null;
  function syncPointerMode() {
    if (!mouse.want) return;
    const grabbed = state.grabbed();
    if (grabbed && modeBeforeGrab === null) { modeBeforeGrab = mouse.wanted?.() ?? 1; mouse.want(2); }
    else if (!grabbed && modeBeforeGrab !== null) { mouse.want(modeBeforeGrab || 1); modeBeforeGrab = null; }
  }
  function pumpMouse() {
    if (!mouse) return;
    syncPointerMode();
    for (let guard = 0; guard < 64; guard++) {
      const now = mouse.state(), changed = now ^ state.buttons, at = mouse.position?.();
      if (at && (at.x !== state.pointer.x || at.y !== state.pointer.y)) {
        const o = frameOrigin();
        srv.motion(o.x + at.x, o.y + at.y, HOST);
        continue;
      }
      if (changed) {
        const bit = changed & -changed;               // one button at a time, the lowest first
        state.buttons ^= bit;
        srv.button(bit === 1 ? 1 : bit === 2 ? 3 : 2, (now & bit) !== 0, HOST);   // left, right, middle -> X's 1, 3, 2
        continue;
      }
      const { dx, dy } = mouse.take();
      if (!dx && !dy) return;
      if (state.dgaMouse) srv.relativeMotion(dx, dy, HOST);
      else srv.motion(srv.pointer.x + dx, srv.pointer.y + dy, HOST);
    }
  }
  // A key, down or up: sent with the modifiers as they were before it, then the keyboard's state changes.
  function key(code, down, extra) {
    srv.key(code, down, extra);
    kbd.update(code, down);
    if (down) state.keysDown.add(code); else state.keysDown.delete(code);
  }
  function pump() {
    pollManager();
    pumpMouse();
    if (!keyboard) return;
    for (let guard = 0; guard < 4096 && keyboard.pending() > 0; guard++) {
      const e = keyboard.next();
      if (!e) break;
      keys.note(e.scan, e.ascii ?? 0, e.down);
      key(keycodeOf(e.scan, !!e.extended), e.down, HOST);
    }
  }

  // ---- the queue's searches
  const typeOf = (r) => new DataView(r.buffer).getInt32(0, true) & 0x7f;
  const windowOf = (r) => new DataView(r.buffer).getUint32(16, true);
  const masked = (r, mask) => eventMatchesMask(typeOf(r), new DataView(r.buffer).getUint32(48, true), mask >>> 0);
  /*
   * XIfEvent's predicate, a C function each queued event is shown to in guest memory, in order: k(i)
   * with the first one it accepts, or -1. A call into the guest is a continuation (callThen): PRISM
   * makes it at once, MIRAGE returns to the guest and comes back, so whatever k returns is what the
   * Xlib call returns. The predicate may not call Xlib (XIfEvent(3)), so the queue holds still meanwhile.
   */
  function findIf(d, fn, arg, k, from = 0) {
    if (from >= queue.length) return k(-1);
    return askIf(d, fn, arg, queue[from], (yes) => (yes ? k(from) : findIf(d, fn, arg, k, from + 1)));
  }
  function askIf(d, fn, arg, r, k) {
    // Asked for and given back each time: an address kept here would be another process's, on a host that runs several.
    const ev = G.malloc(L.event.size);
    G.copyOut(ev, LY.eventOut(r));
    return G.callThen(fn >>> 0, [d, ev, arg], 'i32', (v) => { G.free(ev); return k((v | 0) !== 0); });
  }
  /*
   * XCheckIfEvent, as ChkIfEv.c: what is queued, then the output flushed and read again -- and the
   * predicate is shown only events it has not seen (Xlib keeps its place in the queue, `prev`).
   */
  function checkIf(d, ev, fn, arg) {
    const take = (i) => {
      if (i < 0) return 0;
      G.copyOut(ev, LY.eventOut(queue.splice(i, 1)[0]));
      syncQlen();
      return 1;
    };
    pump();
    const seen = queue.length;
    return findIf(d, fn, arg, (i) => {
      if (i >= 0 || mutation === 'checkNoFlush') return take(i);
      if (present()) onFrame?.();
      pump();
      return findIf(d, fn, arg, take, seen);
    });
  }
  /*
   * XIfEvent and XPeekIfEvent (IfEvent.c, PeekIfEv.c): as nextMatching below, the predicate shown each
   * event once, the new ones after a wait. A host that restarts the call (wait answers a number) shows
   * the queue again from its head: the one place the predicate may see an event twice.
   */
  function nextIf(d, ev, fn, arg, keep, from = 0) {
    pump();
    const seen = queue.length;
    return findIf(d, fn, arg, (i) => {
      if (i >= 0) {
        G.copyOut(ev, LY.eventOut(queue[i]));
        if (!keep) queue.splice(i, 1);
        syncQlen();
        return 0;
      }
      if (present()) onFrame?.();
      if (wait) {
        const r = wait();
        if (typeof r === 'number') return r;
        if (r === true) return nextIf(d, ev, fn, arg, keep, seen);
      }
      const idle = idleExpose(0);
      return askIf(d, fn, arg, idle, (yes) => {
        if (!yes) throw new Error('x11: a call that waits for an event would wait forever: no wait() hook, and nothing it accepts is coming');
        G.copyOut(ev, LY.eventOut(idle));
        if (keep) queue.unshift(idle);
        return 0;
      });
    }, from);
  }
  // As ChkWinEv.c: what is queued, then what was read, then the output flushed and read again.
  function check(ev, match) {
    pump();
    let i = queue.findIndex(match);
    if (i < 0 && mutation !== 'checkNoFlush') {
      if (present()) onFrame?.();
      pump();
      i = queue.findIndex(match);
    }
    if (i < 0) return 0;
    G.copyOut(ev, LY.eventOut(queue.splice(i, 1)[0]));
    syncQlen();
    return 1;
  }
  /*
   * An event `match` accepts (the first one, when null), taken -- or with `keep` only copied. Nothing
   * matches: a real Xlib blocks here. A host that can block (`wait`) does, or hands back a number for
   * the call to return so it is made again later (MIRAGE's system-call restart), or true to look
   * again; without one, the idle Expose below stands in, for the window asked about (`w`, else the
   * one shown) when an Expose is what the call accepts.
   */
  function nextMatching(ev, match, keep, w, mask) {
    for (;;) {
      pump();
      const i = match ? queue.findIndex(match) : queue.length ? 0 : -1;
      if (i >= 0) {
        G.copyOut(ev, LY.eventOut(queue[i]));
        if (!keep) queue.splice(i, 1);
        syncQlen();
        return 0;
      }
      if (present()) onFrame?.();
      if (wait) {
        const r = wait();
        if (typeof r === 'number') return r;
        if (r === true) continue;
      }
      const idle = idleExpose(w);
      if (match && !(mask & MASK.Exposure) && !match(idle)) throw new Error('x11: a call that waits for an event would wait forever: no wait() hook, and nothing it accepts is coming');
      G.copyOut(ev, LY.eventOut(idle));
      if (keep) queue.unshift(idle);
      return 0;
    }
  }

  /*
   * THE DRAWING HALF and what ties it to the page. A client that draws with requests has its frame
   * in the window's surface; `present` publishes it when something was drawn since the last time,
   * and says so, so the caller can pace there -- that is the frame boundary for such a client.
   */
  const draw = installX11Draw(M, { font, ...drawOptions });
  let surfaceMode = false, title = '';
  Object.assign(api, draw.api);
  // A window's background colour is the server's (x11-windows.js paints its exposures) as well as the surface's.
  api.XSetWindowBackground = (d, w, pixel) => { srv.setAttributes(w, { bgNone: false }); return draw.api.XSetWindowBackground(d, w, pixel); };
  // The top-level window's pixels, for a tool that wants the picture without a page (rosetta-run).
  state.window = () => draw.window(frameId);
  /*
   * The children's pixels into the shown window's, each where it is seen (x11-windows.js visible):
   * a server keeps one framebuffer, which a window's drawing reaches only where the window shows.
   * A child with no pixels yet (background None, nothing drawn) shows what is under it.
   */
  let composeGC = 0;
  function compose(f) {
    const fo = srv.origin(f);
    const each = (w) => {
      for (const k of w.kids) {
        if (!k.mapped) continue;
        if (draw.pixels(k.id)) {
          const o = srv.origin(k);
          composeGC ||= draw.api.XCreateGC(0, 0, 0, 0);
          for (const [x1, y1, x2, y2] of srv.visible(k)) draw.api.XCopyArea(0, k.id, f.id, composeGC, x1, y1, x2 - x1, y2 - y1, o.x - fo.x + x1, o.y - fo.y + y1);
        }
        each(k);
      }
    };
    each(f);
  }
  function present() {
    if (!draw.takeDirty()) return false;
    const f = frameWin(), d = f && draw.window(f.id), px = f && draw.pixels(f.id);
    if (!px) return false;
    if (f.kids.length) { compose(f); draw.takeDirty(); }
    frameHook?.({ pixels: px, width: d.w, height: d.h });
    if (!publish || !d.addr) return false;
    surfaceMode = true;
    Atomics.store(publish.ctrl, SLOT.WIDTH, d.w);
    Atomics.store(publish.ctrl, SLOT.HEIGHT, d.h);
    Atomics.store(publish.ctrl, SLOT.PIXELS, d.addr);
    Atomics.store(publish.ctrl, SLOT.PIXFMT, 32);
    Atomics.store(publish.ctrl, SLOT.TEXTMODE, 0);
    Atomics.add(publish.ctrl, SLOT.FRAME, 1);
    return true;
  }
  /*
   * A window made: in the tree, with pixels to come for an InputOutput one. The first top-level one is
   * WINDOW (and again once that one is destroyed), and is shown until another top-level is mapped.
   */
  function createWindow(parent, x, y, w, h, bw, cls, bg, bgNone) {
    const p = srv.get(parent) ?? srv.root, top = p === srv.root;
    const id = srv.create(p.id, x, y, w, h, bw, { cls, bgNone, id: top && !srv.get(WINDOW) ? WINDOW : 0 });
    if (cls !== 2) draw.addWindow(id, w >>> 0, h >>> 0, bg >>> 0);
    if (top && !frameWin()) { setFrame(id); placePointer(); }
    return id;
  }
  function setAttributes(id, vmask, attrs) {
    if (!attrs) return;
    const at = (f) => LY.get(G, attrs, 'setWindowAttributes', f);
    if (vmask & (1 << 11)) { state.eventMask |= at('event_mask'); srv.select(id, at('event_mask')); }
    srv.setAttributes(id, {
      ...(vmask & (1 << 12) ? { dnp: at('do_not_propagate_mask') } : {}),
      ...(vmask & (1 << 9) ? { override: at('override_redirect') !== 0 } : {}),
    });
    if (vmask & (1 << 1)) api.XSetWindowBackground(0, id, at('background_pixel'));
  }
  // A change of place, size, border or stacking; a new size gets new pixels before the Exposes paint them.
  function configureWindow(id, c) {
    const w = srv.get(id);
    if (!w) return 0;
    const width = c.w !== undefined ? Math.max(1, c.w >>> 0) : w.w, height = c.h !== undefined ? Math.max(1, c.h >>> 0) : w.h;
    const d = draw.window(id);
    if (d && (width !== w.w || height !== w.h)) draw.addWindow(id, width, height, d.bg);
    srv.configure(id, c);
    if (id >>> 0 === frameId) syncWin();
    if (c.stackMode !== undefined && w.parent === srv.root && w.mapped) showTop();
    return 1;
  }
  /*
   * A top-level window unmapped, raised or lowered: the window shown is then the top-most one mapped
   * (Blender's render window over its main window, until it is lowered or closed); with none mapped,
   * the shown one stays.
   */
  function showTop() {
    const top = [...srv.root.kids].reverse().find((k) => k.mapped && k.cls !== 2);
    if (top) setFrame(top.id);
  }
  // Windows destroyed: their pixels go, and the shown window is the next top-level one still mapped.
  function forget(ids) {
    for (const id of ids) if (draw.window(id)) draw.api.XFreePixmap(0, id);
    if (ids.includes(frameId)) {
      const next = [...srv.root.kids].reverse().find((k) => k.mapped && k.cls !== 2) ?? srv.root.kids.find((k) => k.cls !== 2);
      frameId = next ? next.id : 0;
      syncWin();
    }
  }
  function setTitle(name) {
    state.windowName = name;
    if (name !== title) { title = name; onTitle?.(name); }
  }
  /* The page as window manager: the frame's place and size, then what the person did to it. */
  let lastDrag = 0;
  function publishWindow() {
    if (!publish || !windowed) return;
    Atomics.store(publish.ctrl, SLOT.WIN_X, state.win.x);
    Atomics.store(publish.ctrl, SLOT.WIN_Y, state.win.y);
    Atomics.store(publish.ctrl, SLOT.WIN_W, state.win.w);
    Atomics.store(publish.ctrl, SLOT.WIN_H, state.win.h);
    Atomics.store(publish.ctrl, SLOT.WIN_HAS, 1);
  }
  function pollManager() {
    if (!publish || !windowed) return;
    const gen = Atomics.load(publish.ctrl, SLOT.DRAG_GEN);
    if (gen !== lastDrag) {
      lastDrag = gen;
      // The manager moved the window's frame: the window is elsewhere on the root, told by a synthetic ConfigureNotify.
      const f = frameWin();
      state.win.x = Atomics.load(publish.ctrl, SLOT.DRAG_X);
      state.win.y = Atomics.load(publish.ctrl, SLOT.DRAG_Y);
      if (f) { f.x = state.win.x; f.y = state.win.y; srv.configureNotifySent(f.id); }
      publishWindow();
    }
    if (Atomics.load(publish.ctrl, SLOT.WIN_CLOSE)) {
      Atomics.store(publish.ctrl, SLOT.WIN_CLOSE, 0);
      /*
       * A window manager ASKS a client that took part in WM_DELETE_WINDOW, and otherwise ends its
       * connection -- after which Xlib's I/O error handler exits the program. Both, as here.
       */
      const del = state.atoms.get('WM_DELETE_WINDOW');
      // ClientMessage { window 16, message_type 20, format 24, data.l[0] 28 }, sent by the manager
      if (del && state.protocols.includes(del)) send(rawEvent(33, [[16, frameId], [20, withString('WM_PROTOCOLS', (p) => M.rt.XInternAtom(0, p))], [24, 32], [28, del]], true));
      else M.rt.exit(1);
    }
  }
  /*
   * Nothing to deliver: a real XNextEvent blocks, so this one stands in an Expose -- and, for a client
   * that draws, waits a frame first, or its redraw-on-Expose loop would spin as fast as it could.
   */
  function idleExpose(w) {
    if (surfaceMode) onFrame?.();
    const win = srv.get(w) ?? frameWin();
    return rawEvent(12, [[16, win ? win.id : WINDOW], [28, win ? win.w : state.win.w], [32, win ? win.h : state.win.h]]);
  }
  const keysymStrings = new Map();
  /** fn(the address of `s` in the program's memory), for the length of the call. */
  function withString(s, fn) {
    const p = G.malloc(s.length + 1);
    G.copyOut(p, latin1(s, true));
    try { return fn(p); } finally { G.free(p); }
  }

  function publishGeometry() {
    if (!publish || !state.imageData) return;
    if (surfaceMode) return;
    Atomics.store(publish.ctrl, SLOT.PIXFMT, 0);
    /*
     * The pointer starts at the CENTRE of the first image, because that is where these games warp it
     * to and what they subtract from. Anywhere else would make the first MotionNotify report a delta
     * of half the screen -- one enormous spin before anything settled.
     */
    if (!pointerPlaced) {
      pointerPlaced = true;
      state.pointer.x = state.width >> 1;
      state.pointer.y = state.height >> 1;
    }
    Atomics.store(publish.ctrl, SLOT.WIDTH, state.width);
    Atomics.store(publish.ctrl, SLOT.HEIGHT, state.height);
    Atomics.store(publish.ctrl, SLOT.PIXELS, state.imageData);
    Atomics.store(publish.ctrl, SLOT.TEXTMODE, 0);
  }

  Object.assign(M.rt, api);
  return state;
}

/*
 * PC scan code -> X keysym, for the keys Doom names. Doom switches on keysyms (XK_Up, XK_Escape...),
 * and the host speaks scan codes, so the translation has to happen somewhere; Xlib is exactly where
 * it happens on a real system, so it happens here.
 */
const KEYSYM = {
  1: 0xff1b,   // Escape
  28: 0xff0d,  // Return
  15: 0xff09,  // Tab
  14: 0xff08,  // BackSpace
  57: 0x0020,  // space
  72: 0xff52, 80: 0xff54, 75: 0xff51, 77: 0xff53,   // Up Down Left Right
  29: 0xffe3,  // Control_L
  42: 0xffe1,  // Shift_L
  54: 0xffe2,  // Shift_R
  56: 0xffe9,  // Alt_L
  59: 0xffbe, 60: 0xffbf, 61: 0xffc0, 62: 0xffc1, 63: 0xffc2,   // F1..F5
  64: 0xffc3, 65: 0xffc4, 66: 0xffc5, 67: 0xffc6, 68: 0xffc7,   // F6..F10
  87: 0xffc8, 88: 0xffc9,                                        // F11 F12
  12: 0x002d,  // minus
  13: 0x003d,  // equal
  41: 0x007e,  // asciitilde
  83: 0xffff,  // Delete
};

function keysymFor(scan) {
  if (KEYSYM[scan] !== undefined) return KEYSYM[scan];
  // Letters and digits map to their ASCII keysym, which is what X does for the printable range.
  const ASCII = {
    2: 49, 3: 50, 4: 51, 5: 52, 6: 53, 7: 54, 8: 55, 9: 56, 10: 57, 11: 48,
    16: 113, 17: 119, 18: 101, 19: 114, 20: 116, 21: 121, 22: 117, 23: 105, 24: 111, 25: 112,
    30: 97, 31: 115, 32: 100, 33: 102, 34: 103, 35: 104, 36: 106, 37: 107, 38: 108,
    44: 122, 45: 120, 46: 99, 47: 118, 48: 98, 49: 110, 50: 109,
  };
  return ASCII[scan] ?? 0;
}
