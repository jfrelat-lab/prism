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
// (XLIB_I386 below, held to that header by tools/gate-x11-abi.mjs): XOpenDisplay returns a real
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
//                    else for the idle Expose this file has always answered
//   keycodes         'xfree86' (default: a PC scan code + 8, the extended keys at XFree86's own
//                    numbers) or 'scan' (the scan code itself, PRISM's numbering until 2026-12-06)
// and on the state it returns, push(event) queues a 96-byte XEvent (a Uint8Array) after the others.

import { keyNames } from './scancodes.js';
import { SLOT } from './webhost.js';
import { installX11Draw } from './x11-draw.js';

const WINDOW = 0x7200_0002;
const COLORMAP = 0x7200_0003;

/*
 * Xlib's structures as XFree86 3.3's <X11/Xlib.h> and <X11/extensions/XShm.h> lay them out on i386:
 * the offsets of the fields a program reads through a macro or directly. tools/gate-x11-abi.mjs
 * compiles offsetof for every entry with i386 gcc against those headers, and with PRISM against its
 * own, and fails on any difference.
 */
export const XLIB_I386 = {
  // _XPrivDisplay: what ConnectionNumber, DefaultScreen, ScreenCount, QLength... read
  display: { size: 176, fd: 8, proto_major_version: 16, proto_minor_version: 20, vendor: 24, byte_order: 48, bitmap_unit: 52,
    bitmap_pad: 56, bitmap_bit_order: 60, nformats: 64, pixmap_format: 68, release: 76, qlen: 88, last_request_read: 92, request: 96,
    max_request_size: 116, display_name: 128, default_screen: 132, nscreens: 136, screens: 140, motion_buffer: 144,
    min_keycode: 152, max_keycode: 156, xdefaults: 172 },
  screen: { size: 80, display: 4, root: 8, width: 12, height: 16, mwidth: 20, mheight: 24, ndepths: 28, depths: 32, root_depth: 36,
    root_visual: 40, default_gc: 44, cmap: 48, white_pixel: 52, black_pixel: 56, max_maps: 60, min_maps: 64, backing_store: 68,
    save_unders: 72, root_input_mask: 76 },
  visual: { size: 32, visualid: 4, class: 8, red_mask: 12, green_mask: 16, blue_mask: 20, bits_per_rgb: 24, map_entries: 28 },
  depth: { size: 12, depth: 0, nvisuals: 4, visuals: 8 },
  screenFormat: { size: 16, depth: 4, bits_per_pixel: 8, scanline_pad: 12 },
  image: { size: 88, width: 0, height: 4, xoffset: 8, format: 12, data: 16, byte_order: 20, bitmap_unit: 24, bitmap_bit_order: 28,
    bitmap_pad: 32, depth: 36, bytes_per_line: 40, bits_per_pixel: 44, red_mask: 48, green_mask: 52, blue_mask: 56, obdata: 60,
    'f.create_image': 64, 'f.destroy_image': 68, 'f.get_pixel': 72, 'f.put_pixel': 76, 'f.sub_image': 80, 'f.add_pixel': 84 },
  visualInfo: { size: 40, visual: 0, visualid: 4, screen: 8, depth: 12, class: 16, red_mask: 20, green_mask: 24, blue_mask: 28,
    colormap_size: 32, bits_per_rgb: 36 },
  windowAttributes: { size: 92, visual: 24, root: 28, class: 32, colormap: 60, map_installed: 64, map_state: 68, screen: 88 },
  shmSegmentInfo: { size: 16, shmseg: 0, shmid: 4, shmaddr: 8, readOnly: 12 },
  shmCompletionEvent: { size: 36, type: 0, serial: 4, send_event: 8, display: 12, drawable: 16, major_code: 20, minor_code: 24,
    shmseg: 28, offset: 32 },
};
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
  28: 108, 29: 109, 53: 112, 56: 113 };
const XF86_EXTENDED_SCAN = Object.fromEntries(Object.entries(XF86_EXTENDED).map(([s, k]) => [k, +s]));

/**
 * `publish` is the same control block everything else uses. An XImage's pixel buffer lives in guest
 * memory, so the page reads it directly — no copy, and the same mechanism as Quake's vid_buffer.
 */
/*
 * Where a keycode goes inside an XEvent. These are not free choices: the guest reads the field with
 * its own `offsetof`, from the XKeyEvent this header declares, so a shim that writes anywhere else
 * hands it whatever happens to be there.
 *
 * They are MEASURED, by compiling `offsetof(XEvent, xkey.keycode)` with PRISM and reading the answer,
 * because counting the fields by hand is what produced 36 -- which is xexpose.count, one union arm
 * over. Every key reached Doom with keycode 0, `XKeycodeToKeysym(0)` returned 0, and the menu ignored
 * it. The one key that looked like it worked was Escape, and it did not: during demo playback
 * G_Responder opens the menu on ANY keydown, so an undecoded key and a decoded Escape are the same
 * picture. A shim's offsets are part of the ABI, and the ABI has a gate for a reason.
 */
const XKEY_KEYCODE = 52;
const XEXPOSE_COUNT = 36;
// XAnyEvent.window, and XExposeEvent's width and height (x and y at 20 and 24 stay 0).
const XANY_WINDOW = 16, XEXPOSE_WIDTH = 28, XEXPOSE_HEIGHT = 32;
/*
 * The pointer fields, from the same struct: `int x, y` at 32 and 36, `unsigned int state` at 48, and
 * at 52 either `keycode` (a key event) or `button` (a button event). XMotionEvent has a `char is_hint`
 * there instead, which nothing in this corpus reads.
 */
const XEV_X = 32, XEV_Y = 36, XEV_X_ROOT = 40, XEV_Y_ROOT = 44, XEV_STATE = 48, XEV_BUTTON = 52;
/* X numbers its buttons 1 left, 2 MIDDLE, 3 right, and its state mask starts at bit 8. */
const X_BUTTON_MASK = [0, 1 << 8, 1 << 9, 1 << 10];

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
                                draw: drawOptions = {} } = {}) {
  let peeked = null, errorHandler = 0, nextShmSeg = 0x7300_0001;
  // Events a client put back (XPutBackEvent), the last one first: 96 bytes each, as given.
  const putBack = [];
  const pointerCtl = [2, 1, 4];
  const dv = () => M.mod.dv;

  // XImage, in Xlib's layout (XLIB_I386.image), which PRISM's own X11/Xlib.h declares too.
  const IMG = XLIB_I386.image;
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
  const symOf = (code) => { const scan = scanOf(code); return keys.sym(scan) || keysymFor(scan); };
  const charOf = (code) => { const scan = scanOf(code); return keys.char(scan) || keysymFor(scan); };

  /*
   * THE DISPLAY a program can read: _XPrivDisplay, one Screen, the two Visuals with a Depth each, and
   * a ScreenFormat for each depth, in guest memory as Xlib would have left them. Built anew by each
   * XOpenDisplay, as Xlib does; `displays` maps a Display's address to its parts.
   */
  const displays = new Map();
  let lastDisplay = null;
  const zalloc = (n) => { const p = alloc ? alloc(n) : M.rt.malloc(n); M.u8.fill(0, p, p + n); return p; };
  const gstr = (s) => { const p = zalloc(s.length + 1); for (let i = 0; i < s.length; i++) M.u8[p + i] = s.charCodeAt(i) & 0xff; return p; };
  function openDisplay(name) {
    const D = XLIB_I386.display, S = XLIB_I386.screen, V = XLIB_I386.visual, DP = XLIB_I386.depth, F = XLIB_I386.screenFormat;
    const d = zalloc(D.size), s = zalloc(S.size), pseudo = zalloc(V.size), trueColor = zalloc(V.size);
    const depths = zalloc(2 * DP.size), formats = zalloc(2 * F.size);
    const w32 = (p, v) => dv().setUint32(p, v >>> 0, true);
    w32(pseudo + V.visualid, PSEUDO_ID); w32(pseudo + V.class, 3 /* PseudoColor */); w32(pseudo + V.bits_per_rgb, 8); w32(pseudo + V.map_entries, 256);
    w32(trueColor + V.visualid, TRUECOLOR_ID); w32(trueColor + V.class, 4 /* TrueColor */);
    w32(trueColor + V.red_mask, 0xff0000); w32(trueColor + V.green_mask, 0xff00); w32(trueColor + V.blue_mask, 0xff);
    w32(trueColor + V.bits_per_rgb, 8); w32(trueColor + V.map_entries, 256);
    [[8, pseudo], [24, trueColor]].forEach(([depth, v], i) => {
      w32(depths + i * DP.size + DP.depth, depth); w32(depths + i * DP.size + DP.nvisuals, 1); w32(depths + i * DP.size + DP.visuals, v);
    });
    [[8, 8, 32], [24, 32, 32]].forEach(([depth, bpp, pad], i) => {
      w32(formats + i * F.size + F.depth, depth); w32(formats + i * F.size + F.bits_per_pixel, bpp); w32(formats + i * F.size + F.scanline_pad, pad);
    });
    const [w, h] = screen;
    const screenFields = { display: d, root: WINDOW, width: w, height: h,
      // millimetres at 90 dots an inch, which is what a server says when the monitor does not tell it
      mwidth: Math.round(w * 25.4 / 90), mheight: Math.round(h * 25.4 / 90),
      ndepths: 2, depths, root_depth: 8, root_visual: pseudo, default_gc: draw.api.XDefaultGC(), cmap: COLORMAP,
      white_pixel: api.XWhitePixel(), black_pixel: api.XBlackPixel(), max_maps: 1, min_maps: 1 };
    for (const [k, v] of Object.entries(screenFields)) w32(s + S[k], v);
    const displayFields = { fd: api.XConnectionNumber(), proto_major_version: 11, proto_minor_version: 0, vendor: gstr('PRISM'),
      byte_order: 0 /* LSBFirst */, bitmap_unit: 32, bitmap_pad: 32, bitmap_bit_order: 0, nformats: 2, pixmap_format: formats,
      release: 3300, max_request_size: 65535, display_name: gstr(name || ':0'), default_screen: 0, nscreens: 1, screens: s,
      motion_buffer: 256, min_keycode: xf86 ? 8 : 1, max_keycode: 255 };
    for (const [k, v] of Object.entries(displayFields)) w32(d + D[k], v);
    const parts = { d, s, pseudo, trueColor };
    displays.set(d, parts);
    lastDisplay = parts;
    return d;
  }
  // The parts of the display `d` names, or of the last one opened when `d` is not one (a caller that passes 0).
  const displayOf = (d) => displays.get(d >>> 0) ?? lastDisplay;
  const screenOf = (d, n = 0) => { const p = displayOf(d); return p ? p.s + XLIB_I386.screen.size * (n | 0) : 0; };
  // A Screen this file made, or null: the accessors read it, as the macros would.
  const isScreen = (s) => [...displays.values()].some((p) => p.s === (s >>> 0));
  const syncQlen = () => {
    const n = putBack.length + (peeked ? 1 : 0) + events.length;
    for (const p of displays.values()) dv().setInt32(p.d + XLIB_I386.display.qlen, n, true);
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
    const set = (k, v) => dv().setUint32(img + IMG[k], v >>> 0, true);
    set('width', w); set('height', h); set('xoffset', offset); set('format', 2 /* ZPixmap */); set('data', data);
    set('byte_order', 0); set('bitmap_unit', 32); set('bitmap_bit_order', 0); set('bitmap_pad', pad || 32);
    set('depth', depth); set('bytes_per_line', bpl); set('bits_per_pixel', bpp);
    const V = XLIB_I386.visual, ours = [...displays.values()].some((p) => p.pseudo === (visual >>> 0) || p.trueColor === (visual >>> 0));
    const masks = ours ? [V.red_mask, V.green_mask, V.blue_mask].map((o) => dv().getUint32(visual + o, true)) : bpp > 8 ? [0xff0000, 0xff00, 0xff] : [0, 0, 0];
    set('red_mask', masks[0]); set('green_mask', masks[1]); set('blue_mask', masks[2]);
    IMAGE_FUNCS.forEach((n, i) => set(`f.${IMAGE_SLOTS[i]}`, imageFunc(n)));
  }
  const pixelAddr = (img, x, y) => {
    const data = dv().getUint32(img + IMG_DATA, true), bpl = dv().getInt32(img + IMG_BYTES_PER_LINE, true), bpp = dv().getInt32(img + IMG_BITS_PER_PIXEL, true);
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
                   */
                  pointer: { x: 0, y: 0 }, buttons: 0,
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
   */
  const events = [];
  M.x11 = state;
  // A host's event, 96 bytes as Xlib lays an XEvent out, delivered after those already queued.
  const rawType = (b) => b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24);
  state.push = (ev) => { const raw = new Uint8Array(96); raw.set(ev.subarray ? ev.subarray(0, 96) : ev.slice(0, 96)); events.push({ type: rawType(raw), raw }); syncQlen(); };
  // The Visual of that depth (8 PseudoColor, 24 TrueColor) on the display `d` opened, or 0.
  state.visualFor = (d, depth) => { const p = displayOf(d); return p ? ((depth | 0) > 8 ? p.trueColor : p.pseudo) : 0; };
  state.display = () => lastDisplay && { ...lastDisplay };

  const api = {
    XOpenDisplay: (name) => openDisplay(name ? M.mod.cstr(name) : ''),
    XCloseDisplay: (d) => { const p = displays.get(d >>> 0); if (p) { displays.delete(d >>> 0); if (lastDisplay === p) lastDisplay = [...displays.values()].pop() ?? null; } return 0; },
    /*
     * Xlib's functions for what its macros read, for a client that calls them (a binary may: they are
     * exported by libX11 beside the macros). Each reads the Display or Screen as the macro would.
     */
    XDisplayString: (d) => (displayOf(d) ? dv().getUint32(displayOf(d).d + XLIB_I386.display.display_name, true) : 0),
    XDisplayName: (name) => name || (lastDisplay ? dv().getUint32(lastDisplay.d + XLIB_I386.display.display_name, true) : gstr(':0')),
    XScreenCount: () => 1,
    XScreenOfDisplay: (d, n) => screenOf(d, n),
    XDefaultScreenOfDisplay: (d) => screenOf(d, 0),
    XDefaultRootWindow: () => WINDOW,
    XDefaultDepth: () => 8,
    XDisplayPlanes: () => 8,
    XDisplayCells: () => 256,
    XDefaultDepthOfScreen: () => 8,
    XRootWindowOfScreen: (s) => (isScreen(s) ? dv().getUint32(s + XLIB_I386.screen.root, true) : WINDOW),
    XDefaultVisualOfScreen: (s) => (isScreen(s) ? dv().getUint32(s + XLIB_I386.screen.root_visual, true) : 0),
    XDefaultColormapOfScreen: () => COLORMAP,
    XDefaultGCOfScreen: () => draw.api.XDefaultGC(),
    XBlackPixelOfScreen: () => api.XBlackPixel(),
    XWhitePixelOfScreen: () => api.XWhitePixel(),
    XDisplayOfScreen: (s) => (isScreen(s) ? dv().getUint32(s + XLIB_I386.screen.display, true) : 0),
    XScreenNumberOfScreen: () => 0,
    XQLength: () => putBack.length + (peeked ? 1 : 0) + events.length,
    XProtocolVersion: () => 11,
    XProtocolRevision: () => 0,
    XVendorRelease: () => 3300,
    XServerVendor: (d) => (displayOf(d) ? dv().getUint32(displayOf(d).d + XLIB_I386.display.vendor, true) : 0),
    XImageByteOrder: () => 0,
    XBitmapUnit: () => 32,
    XBitmapPad: () => 32,
    XBitmapBitOrder: () => 0,
    // The requests so far are on the screen: a frame, for a client that draws with requests.
    XSync: () => { if (present()) onFrame?.(); return 0; },
    XFlush: () => { if (present()) onFrame?.(); return 0; },
    XSynchronize: () => 0,
    XDefaultScreen: () => 0,
    XRootWindow: () => WINDOW,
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
      events.push({ type: 31, requestor: requestor >>> 0, selection: sel >>> 0, target: target >>> 0 });
      return 1;
    },
    // No property is ever stored (XChangeProperty keeps nothing), so every read finds none.
    XGetWindowProperty: (_d, _w, _p, _o, _l, _del, _t, type, format, nitems, after, prop) => {
      for (const p of [type, format, nitems, after, prop]) if (p) dv().setInt32(p, 0, true);
      return 0;
    },
    XDeleteProperty: () => 0,
    // There is no other client to deliver to: an event sent anywhere is accepted and goes nowhere.
    XSendEvent: () => 1,
    XFetchName: (_d, _w, name) => {
      if (!name) return 0;
      const n = state.windowName, t = n ? M.rt.malloc(n.length + 1) : 0;   // XFree releases it
      if (t) { for (let i = 0; i < n.length; i++) M.u8[t + i] = n.charCodeAt(i) & 0xff; M.u8[t + n.length] = 0; }
      dv().setUint32(name, t, true);
      return t ? 1 : 0;
    },
    XGetInputFocus: (_d, focus, revert) => {
      if (focus) dv().setUint32(focus, state.focus, true);
      if (revert) dv().setInt32(revert, 1 /* RevertToPointerRoot */, true);
      return 1;
    },
    XSetInputFocus: (_d, w) => { state.focus = w >>> 0; return 1; },
    XLowerWindow: () => 0,
    // The keys held now, one bit per keycode.
    XQueryKeymap: (_d, out) => {
      M.u8.fill(0, out, out + 32);
      for (const k of state.keysDown) if (k >= 0 && k < 256) M.u8[out + (k >> 3)] |= 1 << (k & 7);
      return 1;
    },
    // The extended keys first, so XK_Up is the arrow's keycode (98), not the keypad 8's (80).
    XKeysymToKeycode: (_d, sym) => {
      const want = sym >>> 0, lower = want >= 0x41 && want <= 0x5a ? want + 32 : want;
      const codes = xf86 ? [...Object.keys(XF86_EXTENDED_SCAN).map(Number), ...Array.from({ length: 248 }, (_, i) => i + 8)] : Array.from({ length: 255 }, (_, i) => i + 1);
      for (const k of codes) { const s = symOf(k); if (s && (s === want || s === lower)) return k; }
      return 0;
    },
    // Into the image's own data, at its own depth -- 32, 16 or 8 bits a pixel, as XCreateImage made it.
    XPutPixel: (img, x, y, pixel) => {
      const { at, bpp, data } = pixelAddr(img, x, y);
      if (!data) return 0;
      if (bpp === 32) dv().setUint32(at, pixel >>> 0, true); else if (bpp === 16) dv().setUint16(at, pixel & 0xffff, true); else M.u8[at] = pixel & 0xff;
      return 1;
    },
    XGetPixel: (img, x, y) => {
      const { at, bpp, data } = pixelAddr(img, x, y);
      if (!data) return 0;
      return bpp === 32 ? dv().getUint32(at, true) : bpp === 16 ? dv().getUint16(at, true) : M.u8[at];
    },
    // A new image of that rectangle, with its own data (Xlib's _XSubImage: what is outside the source is 0).
    XSubImage: (img, x, y, w, h) => {
      const bpp = dv().getInt32(img + IMG_BITS_PER_PIXEL, true), depth = dv().getInt32(img + IMG_DEPTH, true);
      const sw = dv().getInt32(img + IMG_WIDTH, true), sh = dv().getInt32(img + IMG_HEIGHT, true);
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
      const w = dv().getInt32(img + IMG_WIDTH, true), h = dv().getInt32(img + IMG_HEIGHT, true);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) api.XPutPixel(img, i, j, (api.XGetPixel(img, i, j) + (value | 0)) >>> 0);
      return 0;
    },
    XDefineCursor: () => 0,
    XGrabPointer: () => 0,
    XUngrabPointer: () => 0,
    // GLQuake's GLX layer (gl_vidlinuxglx.c) grabs the keyboard and places its window; there is one
    // window and nothing else to take focus from, so each succeeds (GrabSuccess is 0).
    XGrabKeyboard: () => 0,
    XUngrabKeyboard: () => 0,
    XMoveWindow: () => 0,
    XRaiseWindow: () => 0,
    /*
     * XWarpPointer MOVES THE POINTER, and here that is the whole mechanism rather than a courtesy.
     *
     * Both games use the same idiom: read a MotionNotify's absolute x, subtract the window centre to
     * get a delta, then warp back to the centre so the next one is a delta too. If the warp did
     * nothing -- as this stub did -- the position would keep drifting and the "delta" would grow
     * without bound until the pointer pinned itself to an edge. Quake even turns PointerMotionMask
     * off around its warp (vid_x.c:889) precisely so the warp itself does not look like motion, so
     * this does not synthesise an event for it either.
     */
    XWarpPointer: (_dpy, _src, _dst, _sx, _sy, _sw, _sh, x, y) => {
      state.pointer.x = x | 0;
      state.pointer.y = y | 0;
      return 0;
    },
    XSelectInput: (_d, _w, mask) => { state.eventMask |= mask; return 0; },
    XStoreName: (_d, _w, name) => { if (name) setTitle(M.mod.cstr(name)); return 0; },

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
      const name = M.mod.cstr(namePtr);
      if (!state.atoms.has(name)) state.atoms.set(name, state.atoms.size + 1);
      return state.atoms.get(name);
    },
    XChangeProperty: () => 0,
    /* One display, of the size the host installed (`screen`), by either spelling: the DisplayWidth macro is XDisplayWidth. */
    ScreenOfDisplay: (d, n) => screenOf(d, n) || 1,
    WidthOfScreen: (s) => (isScreen(s) ? dv().getInt32(s + XLIB_I386.screen.width, true) : screen[0]),
    HeightOfScreen: (s) => (isScreen(s) ? dv().getInt32(s + XLIB_I386.screen.height, true) : screen[1]),
    XDisplayWidth: () => screen[0],
    XDisplayHeight: () => screen[1],
    XSetWMProtocols: (_d, _w, atoms, n) => {
      state.protocols = Array.from({ length: n | 0 }, (_, i) => dv().getUint32(atoms + i * 4, true));
      return 1;
    },
    XConfigureWindow: () => 0,
    XUndefineCursor: () => 0,
    // Zeroed storage the caller owns, which is the whole contract. Quake writes flags into it and
    // frees it; handing back 0 would be a null dereference two lines later.
    XAllocWMHints: () => M.rt.calloc(1, 40),
    XAllocSizeHints: () => M.rt.calloc(1, 80),
    XAllocClassHint: () => M.rt.calloc(1, 8),
    // Hints for a window manager there is not.
    XSetClassHint: () => 1,
    XSetWMHints: () => 1,
    XFree: (p) => { if (p) M.rt.free(p); return 1; },
    // The cut buffer: empty, as on a display nobody has copied anything to.
    XFetchBytes: (_d, n) => { if (n) dv().setInt32(n, 0, true); return 0; },
    XFreeFont: () => 1,
    /*
     * The window's NAME, which is the one part of this a page can act on: XTextProperty's first
     * field is the string. It goes where XStoreName's would, so a shell that shows a title shows
     * this one too.
     */
    XSetWMProperties: (_d, _w, namePtr) => {
      if (!namePtr) return 0;
      const str = M.mod.dv.getInt32(namePtr, true);
      if (str) setTitle(M.mod.cstr(str));
      return 0;
    },
    XSetWindowColormap: () => 0,
    XAutoRepeatOn: () => 0,
    XAutoRepeatOff: () => 0,
    /*
     * Mapped, the window is exposed and -- the window manager giving the new top-level the focus, as every
     * desktop does -- focused: a FocusIn to a client that selected FocusChangeMask. Blender's GHOST takes
     * it as the window's activation, and until then ignores the pointer (ghostwinlay.c: win->active).
     */
    XMapWindow: (_d, w) => {
      draw.map(w);
      events.push({ type: 12 /* Expose */, count: 0 });
      if (state.eventMask & (1 << 21)) events.push({ type: 9 /* FocusIn */ });
      return 0;
    },
    /*
     * The one window's geometry, as XCreateWindow set it: depth 8 on the PseudoColor visual, mapped
     * (map_state IsViewable), the root being the window itself as XRootWindow says.
     */
    XPutBackEvent: (_d, ev) => { putBack.push(M.u8.slice(ev, ev + 96)); return 0; },
    // XCreateImage allocated both; a client that owns the pixels sets data to NULL first (Abuse does).
    XDestroyImage: (img) => {
      if (!img) return 0;
      const data = dv().getUint32(img + IMG_DATA, true);
      if (data) M.rt.free(data);
      M.rt.free(img);
      return 1;
    },
    // The one window, at its new size: as XCreateWindow made it, the place kept.
    XResizeWindow: (_d, _w, w, h) => { makeWindow(state.win.x, state.win.y, w, h, 0); return 0; },
    // No extension at all, as XInitExtension says: a MIT-SHM client takes its XPutImage path.
    // No extension at all -- but MIT-SHM when the host offers it (`shm`), at its XFree86 3.3 numbers.
    XQueryExtension: (_d, name, op, ev, err) => {
      const has = shm && name && M.mod.cstr(name) === 'MIT-SHM';
      [[op, SHM_MAJOR], [ev, SHM_EVENT_BASE], [err, SHM_ERROR_BASE]].forEach(([p, v]) => { if (p) dv().setInt32(p, has ? v : 0, true); });
      return has ? 1 : 0;
    },
    // A one-bit pixmap: only ever an icon here, handed to a window manager there is none of.
    XCreateBitmapFromData: (d, dr, _data, w, h) => M.rt.XCreatePixmap(d, dr, w, h, 1),
    // The window is the root (XRootWindow), so a point is where it was, with no child under it.
    XTranslateCoordinates: (_d, _src, _dst, x, y, dx, dy, child) => {
      if (dx) dv().setInt32(dx, x | 0, true);
      if (dy) dv().setInt32(dy, y | 0, true);
      if (child) dv().setUint32(child, 0, true);
      return 1;
    },
    XQueryTree: (_d, _w, root, parent, children, n) => {
      if (root) dv().setUint32(root, WINDOW, true);
      if (parent) dv().setUint32(parent, WINDOW, true);
      if (children) dv().setUint32(children, 0, true);
      if (n) dv().setUint32(n, 0, true);
      return 1;
    },
    /*
     * An event of one type, taken out of the queue if there is one: one put back, or a queued Expose
     * or ConfigureNotify (written as XNextEvent writes it). Key and pointer events are made at the
     * moment they are read, so they are not searched -- a gap to close when a client asks for them.
     */
    XCheckTypedEvent: (d, type, ev) => {
      for (let i = putBack.length - 1; i >= 0; i--) {
        if (new DataView(putBack[i].buffer).getInt32(0, true) === (type | 0)) { M.u8.set(putBack.splice(i, 1)[0], ev); return 1; }
      }
      const i = events.findIndex((e) => e.type === (type | 0) && (e.raw || e.type === 12 || e.type === 22));
      if (i < 0) return 0;
      const [e] = events.splice(i, 1);
      if (e.raw) { M.u8.set(e.raw, ev); return 1; }
      M.u8.fill(0, ev, ev + 96);
      dv().setInt32(ev, e.type, true);
      if (e.type === 12) {
        dv().setUint32(ev + XANY_WINDOW, WINDOW, true);
        dv().setInt32(ev + XEXPOSE_WIDTH, state.win.w, true);
        dv().setInt32(ev + XEXPOSE_HEIGHT, state.win.h, true);
      } else {
        dv().setUint32(ev + 20, WINDOW, true);
        for (const [k, o] of [['x', 24], ['y', 28], ['w', 32], ['h', 36]]) dv().setInt32(ev + o, state.win[k], true);
      }
      return 1;
    },
    XDefaultColormap: () => COLORMAP,
    // A colour's components from the colormap's pixel -- the palette XStoreColors filled.
    XQueryColor: (d, c, color) => M.rt.XQueryColors(d, c, color, 1),
    XQueryColors: (_d, _c, colors, n) => {
      for (let i = 0; i < (n | 0); i++) {
        const c = colors + i * 12, p = dv().getUint32(c, true) & 0xff;
        for (let k = 0; k < 3; k++) dv().setUint16(c + 4 + k * 2, state.palette[p * 3 + k] * 257, true);
        M.u8[c + 10] = 7;                                 // DoRed | DoGreen | DoBlue
      }
      return 1;
    },
    // XTextProperty { value, encoding, format, nitems }: the strings NUL-separated, STRING, 8 bits.
    XStringListToTextProperty: (list, count, prop) => {
      const strs = []; for (let i = 0; i < (count | 0); i++) strs.push(M.mod.cstr(dv().getUint32(list + i * 4, true)));
      const bytes = new TextEncoder().encode(strs.join('\0'));
      const v = M.rt.malloc(bytes.length + 1);
      M.u8.set(bytes, v); M.u8[v + bytes.length] = 0;
      dv().setUint32(prop, v, true); dv().setUint32(prop + 4, 31, true);   // XA_STRING
      dv().setInt32(prop + 8, 8, true); dv().setUint32(prop + 12, bytes.length, true);
      return 1;
    },
    XUnloadFont: () => 1,
    XGetWindowAttributes: (_d, _w, a) => {
      const A = XLIB_I386.windowAttributes;
      M.u8.fill(0, a, a + A.size);
      [state.win.x, state.win.y, state.win.w, state.win.h, 0, 8].forEach((v, i) => dv().setInt32(a + i * 4, v, true));
      dv().setUint32(a + A.visual, api.XDefaultVisual(_d, 0), true);
      dv().setUint32(a + A.root, WINDOW, true);
      dv().setInt32(a + A.class, 1, true);                 // InputOutput
      dv().setUint32(a + A.colormap, COLORMAP, true);
      dv().setInt32(a + A.map_installed, 1, true);
      dv().setInt32(a + A.map_state, 2, true);             // IsViewable
      dv().setUint32(a + A.screen, screenOf(_d, 0), true);
      return 1;
    },
    XGetGeometry: (_d, _dr, root, x, y, w, h, border, depth) => {
      if (root) dv().setUint32(root, WINDOW, true);
      [[x, state.win.x], [y, state.win.y], [w, state.win.w], [h, state.win.h], [border, 0], [depth, 8]]
        .forEach(([p, v]) => { if (p) dv().setInt32(p, v, true); });
      return 1;
    },
    // Where the pointer is, in the window and on the screen alike (the window is the root here).
    XQueryPointer: (_d, _w, root, child, rx, ry, wx, wy, mask) => {
      if (root) dv().setUint32(root, WINDOW, true);
      if (child) dv().setUint32(child, 0, true);
      for (const [p, v] of [[rx, state.pointer.x], [ry, state.pointer.y], [wx, state.pointer.x], [wy, state.pointer.y]]) if (p) dv().setInt32(p, v, true);
      if (mask) dv().setUint32(mask, (state.buttons & 7) << 8, true);   // Button1Mask is 1 << 8
      return 1;
    },
    // The Visual's own id, read as Xlib reads it; 1 for something that is not one of ours.
    XVisualIDFromVisual: (v) => ([...displays.values()].some((p) => p.pseudo === (v >>> 0) || p.trueColor === (v >>> 0))
      ? dv().getUint32(v + XLIB_I386.visual.visualid, true) : PSEUDO_ID),
    // The root's Visual, as DefaultVisual reads it; 1 (a non-null Visual *) before any display is open.
    XDefaultVisual: (d) => state.visualFor(d, 8) || 1,
    XDestroyWindow: () => 0,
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
      const SIZE = 40;
      const p = M.rt.malloc(SIZE);
      if (!p) return 0;
      M.u8.fill(0, p, p + SIZE);
      dv().setInt32(p + 0, state.visualFor(_dpy, 8) || 1, true);   // the PseudoColor Visual
      dv().setInt32(p + 4, 1, true);        // visualid
      dv().setInt32(p + 8, 0, true);        // screen
      dv().setInt32(p + 12, 8, true);       // depth
      dv().setInt32(p + 16, 3, true);       // class = PseudoColor
      dv().setInt32(p + 32, 256, true);     // colormap_size
      dv().setInt32(p + 36, 8, true);       // bits_per_rgb
      if (nitemsPtr) dv().setInt32(nitemsPtr, 1, true);
      return p;
    },


    /** A visual is always available and always 8-bit PseudoColor, which is what Doom asks for. */
    XMatchVisualInfo: (_dpy, _screen, depth, _class, vinfo) => {
      if ((depth | 0) !== 8) return 0;
      // struct XVisualInfo { Visual *visual; VisualID visualid; int screen, depth; int class; ... }
      dv().setInt32(vinfo, state.visualFor(_dpy, 8) || 1, true);   // the PseudoColor Visual
      dv().setInt32(vinfo + 4, 1, true);      // visualid
      dv().setInt32(vinfo + 8, 0, true);      // screen
      dv().setInt32(vinfo + 12, 8, true);     // depth
      /*
       * `class` matters and was the thing left unset. Doom uploads its palette only under
       *   if (X_visualinfo.class == PseudoColor && X_visualinfo.depth == 8)
       * so a zero here meant XStoreColors was never called, PENS stayed 0, and the game rendered
       * into a canvas with no colours — 213 fps of black.
       */
      dv().setInt32(vinfo + 16, 3, true);      // class = PseudoColor
      dv().setInt32(vinfo + 32, 256, true);    // colormap_size
      dv().setInt32(vinfo + 36, 8, true);      // bits_per_rgb
      return 1;
    },

    /*
     * ONE top-level window, whatever is asked: its size and background are kept (x11-draw.js gives it
     * pixels when something draws into it) and its place, for a page that frames it. XCreateWindow's
     * background is XSetWindowAttributes.background_pixel when CWBackPixel says it was set.
     */
    XCreateWindow: (_d, _parent, x, y, w, h, _border, _depth, _class, _visual, mask, attrs) => {
      // CWEventMask: XSetWindowAttributes.event_mask, at 40 on i386
      if (attrs && (mask & (1 << 11))) state.eventMask |= dv().getInt32(attrs + 40, true);
      return makeWindow(x, y, w, h, attrs && (mask & (1 << 1)) ? dv().getUint32(attrs + 4, true) : 0);
    },
    // The convenience form: a window with a border and a background, the same one window here.
    XCreateSimpleWindow: (_d, _parent, x, y, w, h, _bw, _border, background) => makeWindow(x, y, w, h, background),

    XCreateImage: (_dpy, vis, depth, _fmt, off, data, w, h, pad, bpl) => {
      // Deeper than 8 bits is a TrueColor image, 32 bits a pixel; only such a client draws with one.
      const deep = (depth | 0) > 8, bpp = deep ? 32 : 8;
      const img = M.rt.malloc(IMG_SIZE);
      M.u8.fill(0, img, img + IMG_SIZE);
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
      const data = dv().getInt32(img + IMG_DATA, true);
      const w = dv().getInt32(img + IMG_WIDTH, true);
      const h = dv().getInt32(img + IMG_HEIGHT, true);
      const bpp = dv().getInt32(img + IMG_BITS_PER_PIXEL, true);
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
      if (target && (target.addr || !target.window || bpp !== 8 || !whole) && !(whole && target.window)) {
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
        draw.putImage(drawable, data, w, h, dv().getInt32(img + IMG_BYTES_PER_LINE, true), bpp,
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
      state.shownWhole = { data, w, h, bpl: dv().getInt32(img + IMG_BYTES_PER_LINE, true) };
      publishGeometry();
      if (publish) Atomics.add(publish.ctrl, SLOT.FRAME, 1);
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
      if (major) dv().setInt32(major, 1, true); if (minor) dv().setInt32(minor, 1, true); if (pixmaps) dv().setInt32(pixmaps, 0, true);
      return 1;
    },
    XShmPixmapFormat: () => (shm ? 2 /* ZPixmap */ : 0),
    // The X Input extension is refused the same way: NoSuchExtension, and no devices beyond the core pointer.
    XGetExtensionVersion: () => 1,     // NoSuchExtension, which <X11/extensions/XInput.h> defines as (XExtensionVersion *)1
    XListInputDevices: (_d, n) => { if (n) M.mod.dv.setInt32(n, 0, true); return 0; },
    XFreeDeviceList: () => {},
    XOpenDevice: () => 0,
    XCloseDevice: () => 0,
    XSelectExtensionEvent: () => 0,
    XShmGetEventBase: () => SHM_EVENT_BASE,
    // XCreateImage's image, with the segment kept in obdata as Xlib keeps it (XShmPutImage reads it back).
    XShmCreateImage: (d, vis, depth, fmt, data, info, w, h) => {
      if (!shm) return 0;
      const bpp = (depth | 0) > 8 ? 32 : 8, bpl = ((((w >>> 0) * bpp) + 31) >>> 5) << 2;
      const img = api.XCreateImage(d, vis, depth, fmt, 0, data, w, h, 32, bpl);
      dv().setUint32(img + IMG.obdata, info >>> 0, true);
      return img;
    },
    /*
     * Attach and detach report SUCCESS, which is the truthful answer rather than a convenient one:
     * there is nothing attached, so detaching it cannot fail. Returning False sent Doom into
     * I_Error -> I_ShutdownGraphics -> I_Error until the stack ran out. Attaching names the segment
     * (XShmSegmentInfo.shmseg, an XID), as Xlib's XShmAttach does.
     */
    XShmAttach: (_d, info) => { if (info && !dv().getUint32(info + XLIB_I386.shmSegmentInfo.shmseg, true)) dv().setUint32(info + XLIB_I386.shmSegmentInfo.shmseg, nextShmSeg++, true); return 1; },
    XShmDetach: () => 1,
    XShmPutImage: (d, dr, gc, img, sx, sy, dx, dy, w, h, sendEvent) => {
      api.XPutImage(d, dr, gc, img, sx, sy, dx, dy, w, h);
      if (sendEvent) {
        const E = XLIB_I386.shmCompletionEvent, I = XLIB_I386.shmSegmentInfo, info = dv().getUint32(img + IMG.obdata, true);
        const ev = new Uint8Array(96), v = new DataView(ev.buffer);
        v.setInt32(E.type, SHM_EVENT_BASE + 0 /* ShmCompletion */, true);
        v.setUint32(E.display, d >>> 0, true); v.setUint32(E.drawable, dr >>> 0, true);
        v.setInt32(E.major_code, SHM_MAJOR, true); v.setInt32(E.minor_code, X_SHM_PUT_IMAGE, true);
        if (info) {
          v.setUint32(E.shmseg, dv().getUint32(info + I.shmseg, true), true);
          v.setUint32(E.offset, (dv().getUint32(img + IMG_DATA, true) - dv().getUint32(info + I.shmaddr, true)) >>> 0, true);
        }
        state.push(ev);
      }
      return 1;
    },

    /** The palette. XColor is { pixel, red, green, blue, flags, pad } with 16-bit components. */
    XStoreColors: (_dpy, _cmap, colors, n) => {
      for (let i = 0; i < (n | 0); i++) {
        const c = colors + i * 12;
        const pixel = dv().getInt32(c, true) & 0xff;
        state.palette[pixel * 3] = dv().getUint16(c + 4, true) >> 8;
        state.palette[pixel * 3 + 1] = dv().getUint16(c + 6, true) >> 8;
        state.palette[pixel * 3 + 2] = dv().getUint16(c + 8, true) >> 8;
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
     * Input. The host has PC scan codes; a keycode is XFree86's number for that key (keycodeOf), and
     * XKeycodeToKeysym turns it back into the scan code the keysym tables below are indexed by.
     */
    XPending: () => {
      pollManager();
      const n = putBack.length + (peeked ? 1 : 0) + events.length + (keyboard ? keyboard.pending() : 0) + (mousePending() ? 1 : 0);
      // A client that draws and polls has finished a frame when nothing is waiting for it.
      if (!n && present()) onFrame?.();
      syncQlen();
      return n;
    },
    // Every mode counts the same queue: there is no connection to flush or read from.
    XEventsQueued: (dpy) => M.rt.XPending(dpy),
    /*
     * XPeekEvent: the next event WITHOUT removing it. It is taken the way XNextEvent takes it, and the
     * 96 bytes kept, so the following XNextEvent hands back exactly what was peeked -- Quake III
     * peeks after a KeyRelease to see whether a KeyPress of the same key follows (auto-repeat).
     */
    XPeekEvent: (dpy, ev) => {
      if (putBack.length) { M.u8.set(putBack[putBack.length - 1], ev); return 0; }
      // Kept only once taken: XNextEvent hands back a kept event first, so it must not see one yet.
      if (!peeked) {
        const tmp = M.rt.calloc(1, 96), r = M.rt.XNextEvent(dpy, tmp);
        // the host's wait() asked for the call to be made again later: nothing was taken
        if (r) { M.rt.free(tmp); return r; }
        peeked = M.u8.slice(tmp, tmp + 96); M.rt.free(tmp);
      }
      M.u8.set(peeked, ev);
      return 0;
    },
    /*
     * Errors: this server raises none, so a handler is recorded and never called; the text is what
     * Xlib prints for a code it has no name for.
     */
    XSetErrorHandler: (h) => { const old = errorHandler; errorHandler = h; return old; },
    XGetErrorText: (_dpy, code, buf, n) => {
      if (n > 0) { const b = new TextEncoder().encode(`X error ${code | 0}`.slice(0, n - 1)); M.u8.set(b, buf); M.u8[buf + b.length] = 0; }
      return 0;
    },
    // Pointer acceleration: the server's defaults (2/1 above 4 pixels), and a change is kept.
    XGetPointerControl: (_dpy, num, den, thr) => {
      if (num) dv().setInt32(num, pointerCtl[0], true); if (den) dv().setInt32(den, pointerCtl[1], true); if (thr) dv().setInt32(thr, pointerCtl[2], true);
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

    XNextEvent: (_dpy, ev) => {
      for (;;) {
        if (putBack.length) { M.u8.set(putBack.pop(), ev); syncQlen(); return 0; }
        if (peeked) { M.u8.set(peeked, ev); peeked = null; syncQlen(); return 0; }
        pollManager();
        if (present()) onFrame?.();
        /*
         * Nothing to deliver: a real XNextEvent blocks here. A host that can block (`wait`) does, or
         * hands back a token for XNextEvent to return so the call is made again later; without one,
         * the idle Expose below stands in.
         */
        if (!wait || events.length || (keyboard && keyboard.pending()) || mousePending()) break;
        const r = wait();
        if (typeof r === 'number') return r;
        if (r !== true) break;
      }
      M.u8.fill(0, ev, ev + 96);
      dv().setUint32(ev + XANY_WINDOW, WINDOW, true);
      /*
       * The POINTER first, and before the keyboard, because a game reads its mouse every frame and
       * its keys occasionally: leaving motion behind a queue of keystrokes would make aiming lag
       * behind typing. A synthesised event is built here rather than pushed into `events` so that no
       * motion is ever stale -- it carries the position as of the moment the client asked.
       */
      const m = takeMouseEvent();
      if (m) {
        dv().setInt32(ev, m.type, true);
        /*
         * Under the DGA mouse (XF86DGADirectMouse, src/env/glx.js) a MotionNotify carries how far
         * the pointer MOVED, in x and y and in x_root and y_root alike -- GLQuake reads the first
         * pair, Quake III and Enemy Territory the second -- and there is no position to keep.
         */
        if (m.relative) {
          dv().setInt32(ev + XEV_X, m.dx, true); dv().setInt32(ev + XEV_Y, m.dy, true);
          dv().setInt32(ev + XEV_X_ROOT, m.dx, true); dv().setInt32(ev + XEV_Y_ROOT, m.dy, true);
          dv().setInt32(ev + XEV_STATE, m.state, true);
          return 0;
        }
        dv().setInt32(ev + XEV_X, state.pointer.x, true);
        dv().setInt32(ev + XEV_Y, state.pointer.y, true);
        // ...and on the root window, which is the same place here (XQueryPointer says so too): Blender's
        // GHOST builds its cursor events from x_root and y_root alone.
        dv().setInt32(ev + XEV_X_ROOT, state.pointer.x, true);
        dv().setInt32(ev + XEV_Y_ROOT, state.pointer.y, true);
        dv().setInt32(ev + XEV_STATE, m.state, true);
        if (m.button) dv().setInt32(ev + XEV_BUTTON, m.button, true);
        return 0;
      }
      const e = events.shift() ?? (keyboard ? keyboard.next() : null)
        // An Expose when there is nothing else: XNextEvent BLOCKS on a real system, and a client that
        // waits for one must eventually get it. Returning a harmless redraw request is the closest
        // truthful answer available without a server to wait for.
        ?? idleExpose();
      syncQlen();
      // A host's event (push), or a ShmCompletion: its 96 bytes as they were given.
      if (e.raw) { M.u8.set(e.raw, ev); return 0; }
      if (e.type === 12) {
        dv().setInt32(ev, 12, true);                    // Expose
        dv().setInt32(ev + XEXPOSE_COUNT, 0, true);
        dv().setInt32(ev + XEXPOSE_WIDTH, state.win.w, true);
        dv().setInt32(ev + XEXPOSE_HEIGHT, state.win.h, true);
        return 0;
      }
      if (e.type === 9) {                               // FocusIn: mode NotifyNormal, detail NotifyNonlinear
        dv().setInt32(ev, 9, true);
        dv().setInt32(ev + 20, 0, true);
        dv().setInt32(ev + 24, 3, true);
        return 0;
      }
      if (e.type === 22) {                              // ConfigureNotify, after a drag
        dv().setInt32(ev, 22, true);
        dv().setUint32(ev + 20, WINDOW, true);          // xconfigure.window
        for (const [k, o] of [['x', 24], ['y', 28], ['w', 32], ['h', 36]]) dv().setInt32(ev + o, state.win[k], true);
        return 0;
      }
      if (e.type === 31) {                              // SelectionNotify: refused, property None
        dv().setInt32(ev, 31, true);
        dv().setUint32(ev + 16, e.requestor, true);
        dv().setUint32(ev + 20, e.selection, true);
        dv().setUint32(ev + 24, e.target, true);
        dv().setUint32(ev + 28, 0, true);
        dv().setUint32(ev + 32, 0, true);
        return 0;
      }
      if (e.type === 33) {                              // ClientMessage: WM_PROTOCOLS / WM_DELETE_WINDOW
        dv().setInt32(ev, 33, true);
        dv().setUint32(ev + 20, M.rt.XInternAtom(0, scratchString('WM_PROTOCOLS')), true);
        dv().setInt32(ev + 24, 32, true);
        dv().setUint32(ev + 28, e.atom, true);
        return 0;
      }
      dv().setInt32(ev, e.down ? 2 : 3, true);          // KeyPress / KeyRelease
      const code = keycodeOf(e.scan, !!e.extended);
      dv().setInt32(ev + XKEY_KEYCODE, code, true);
      keys.note(e.scan, e.ascii ?? 0, e.down);
      if (e.down) state.keysDown.add(code); else state.keysDown.delete(code);
      return 0;
    },
    XKeycodeToKeysym: (_dpy, code) => symOf(code & 255),
    /*
     * Extensions this server does not have (XInitExtension: none -- XQueryExtension says so too), and libXext's
     * bookkeeping a client library keeps of them: XExtensionInfo { head, cur, ndisplays } and per display
     * XExtDisplayInfo { next, display, codes, data }, codes NULL for an extension that is absent.
     */
    XInitExtension: () => 0,
    XextCreateExtension: () => { const p = M.rt.malloc(12); for (let k = 0; k < 12; k++) M.u8[p + k] = 0; return p; },
    XextDestroyExtension: () => {},
    XextFindDisplay: () => 0,
    XextAddDisplay: (_info, dpy, _name, _hooks, _nevents, data) => {
      const p = M.rt.malloc(16);
      for (let k = 0; k < 16; k++) M.u8[p + k] = 0;
      M.mod.dv.setInt32(p + 4, dpy, true); M.mod.dv.setInt32(p + 12, data, true);
      return p;
    },
    XextRemoveDisplay: () => 1,
    XMissingExtension: () => 0,
    XGetErrorDatabaseText: (_dpy, _name, _msg, dflt, buf, n) => {
      if (!buf || n <= 0) return 0;
      const s = dflt ? M.mod.cstr(dflt) : '';
      let k = 0;
      for (; k < s.length && k < n - 1; k++) M.u8[buf + k] = s.charCodeAt(k) & 255;
      M.u8[buf + k] = 0;
      return 0;
    },
    _XGetRequest: () => { throw new Error('x11: a protocol request for an extension this server does not have'); },
    _XReply: () => { throw new Error('x11: a protocol reply from an extension this server does not have'); },
    _XRead: () => { throw new Error('x11: _XRead: no extension protocol here'); },
    _XEatData: () => { throw new Error('x11: _XEatData: no extension protocol here'); },
    _XSetLastRequestRead: () => 0,
    // XKB: the library is version 1.0 and the server has no such extension, which a client takes in its stride
    XkbLibraryVersion: (major, minor) => { if (major) M.mod.dv.setInt32(major, 1, true); if (minor) M.mod.dv.setInt32(minor, 0, true); return 1; },
    XkbQueryExtension: () => 0,
    // Only asked once XkbQueryExtension said yes, which it never does here: not supported.
    XkbSetDetectableAutoRepeat: (_d, _on, supported) => { if (supported) M.mod.dv.setInt32(supported, 0, true); return 0; },
    XkbGetState: (_dpy, _dev, st) => { if (st) for (let k = 0; k < 18; k++) M.u8[st + k] = 0; return 0; },
    XkbKeycodeToKeysym: (_dpy, code) => symOf(code & 255),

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
    // The keysym of a key event's keycode, the same table XLookupString reads (index 0: unshifted).
    XLookupKeysym: (ev) => symOf(ev ? dv().getInt32(ev + XKEY_KEYCODE, true) & 255 : 0),
    XLookupString: (ev, buf, n, ksOut, _status) => {
      // With the visitor's layout, what the key typed, shift included, as XLookupString composes it.
      const ks = charOf(ev ? dv().getInt32(ev + XKEY_KEYCODE, true) & 255 : 0);
      if (ksOut) dv().setInt32(ksOut, ks, true);
      if (!buf || (n | 0) <= 0) return 0;
      const printable = ks >= 0x20 && ks <= 0x7e;
      if (!printable) { M.u8[buf] = 0; return 0; }
      M.u8[buf] = ks;
      if ((n | 0) > 1) M.u8[buf + 1] = 0;
      return 1;
    },
  };

  /*
   * WHAT THE POINTER HAS TO SAY, as one event at a time.
   *
   * Buttons are edges here even though the channel carries a level, because X sends ButtonPress and
   * ButtonRelease and a client counts them (Doom's `event.data1` is built from the STATE mask, but
   * Quake's `case ButtonPress` is an edge). Comparing against the last mask turns one into the other,
   * and one button changes per event because that is what a real server sends.
   */
  function pendingButtonChange() {
    if (!mouse) return 0;
    const now = mouse.state();
    return now ^ state.buttons;                 // bits that differ; 0 when nothing changed
  }
  const mousePending = () => !!mouse && (pendingButtonChange() !== 0 || pointerMoved() || mouseHasMotion());
  /* A page that reports WHERE the pointer is (Live C, no capture): the position is the event. */
  function pointerMoved() {
    const at = mouse.position?.();
    return !!at && (at.x !== state.pointer.x || at.y !== state.pointer.y);
  }

  let carriedDx = 0, carriedDy = 0;
  function mouseHasMotion() {
    if (carriedDx || carriedDy) return true;
    const { dx, dy } = mouse.take();
    carriedDx += dx; carriedDy += dy;
    return !!(carriedDx || carriedDy);
  }

  /** X's `state` mask for the buttons currently down, from the channel's INT 33h bit order. */
  function stateMask(mask) {
    return ((mask & 1) ? X_BUTTON_MASK[1] : 0)      // left  -> X button 1
         | ((mask & 4) ? X_BUTTON_MASK[2] : 0)      // middle-> X button 2
         | ((mask & 2) ? X_BUTTON_MASK[3] : 0);     // right -> X button 3
  }

  function takeMouseEvent() {
    if (!mouse) return null;
    // A button change first: a click that arrived with a movement must not be delayed behind it.
    const changed = pendingButtonChange();
    /*
     * ...except where the page reports a POSITION and the pointer is not yet where the click is: a server
     * sends the MotionNotify that brings the pointer there before the ButtonPress, and a client that takes
     * the place of a click from its last motion (Blender) clicked where the pointer had been.
     */
    if (changed && pointerMoved()) {
      const at = mouse.position();
      state.pointer.x = at.x; state.pointer.y = at.y;
      return { type: 6, button: 0, state: stateMask(state.buttons) };                 // MotionNotify
    }
    if (changed) {
      const bit = changed & -changed;             // lowest differing bit, one event at a time
      const at = mouse.position?.();               // a click lands where the visible pointer is
      if (at) { state.pointer.x = at.x; state.pointer.y = at.y; }
      const now = mouse.state();
      state.buttons ^= bit;
      const button = bit === 1 ? 1 : bit === 2 ? 3 : 2;   // left, right, middle -> X's 1, 3, 2
      return { type: (now & bit) ? 4 : 5, button, state: stateMask(state.buttons) };  // Press / Release
    }
    if (pointerMoved()) {
      const at = mouse.position();
      state.pointer.x = at.x; state.pointer.y = at.y;
      return { type: 6, button: 0, state: stateMask(state.buttons) };                 // MotionNotify
    }
    if (!mouseHasMotion()) return null;
    if (state.dgaMouse) {
      const m = { type: 6, button: 0, state: stateMask(state.buttons), relative: true, dx: carriedDx, dy: carriedDy };
      carriedDx = 0; carriedDy = 0;
      return m;
    }
    state.pointer.x += carriedDx;
    state.pointer.y += carriedDy;
    carriedDx = 0; carriedDy = 0;
    return { type: 6, button: 0, state: stateMask(state.buttons) };                   // MotionNotify
  }

  /*
   * THE DRAWING HALF and what ties it to the page. A client that draws with requests has its frame
   * in the window's surface; `present` publishes it when something was drawn since the last time,
   * and says so, so the caller can pace there -- that is the frame boundary for such a client.
   */
  const draw = installX11Draw(M, { font, ...drawOptions });
  let surfaceMode = false, title = '';
  Object.assign(api, draw.api);
  // The top-level window's pixels, for a tool that wants the picture without a page (rosetta-run).
  state.window = () => draw.window(WINDOW);
  function present() {
    if (!draw.takeDirty()) return false;
    const d = draw.window(WINDOW);
    if (!publish || !d?.addr) return false;
    surfaceMode = true;
    Atomics.store(publish.ctrl, SLOT.WIDTH, d.w);
    Atomics.store(publish.ctrl, SLOT.HEIGHT, d.h);
    Atomics.store(publish.ctrl, SLOT.PIXELS, d.addr);
    Atomics.store(publish.ctrl, SLOT.PIXFMT, 32);
    Atomics.store(publish.ctrl, SLOT.TEXTMODE, 0);
    Atomics.add(publish.ctrl, SLOT.FRAME, 1);
    return true;
  }
  function makeWindow(x, y, w, h, background) {
    Object.assign(state.win, { x: x | 0, y: y | 0, w: w >>> 0, h: h >>> 0 });
    draw.addWindow(WINDOW, w >>> 0, h >>> 0, background >>> 0);
    publishWindow();
    return WINDOW;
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
      state.win.x = Atomics.load(publish.ctrl, SLOT.DRAG_X);
      state.win.y = Atomics.load(publish.ctrl, SLOT.DRAG_Y);
      publishWindow();
      events.push({ type: 22 });
    }
    if (Atomics.load(publish.ctrl, SLOT.WIN_CLOSE)) {
      Atomics.store(publish.ctrl, SLOT.WIN_CLOSE, 0);
      /*
       * A window manager ASKS a client that took part in WM_DELETE_WINDOW, and otherwise ends its
       * connection -- after which Xlib's I/O error handler exits the program. Both, as here.
       */
      const del = state.atoms.get('WM_DELETE_WINDOW');
      if (del && state.protocols.includes(del)) events.push({ type: 33, atom: del });
      else M.rt.exit(1);
    }
  }
  /*
   * Nothing to deliver: a real XNextEvent blocks, so this one stands in an Expose -- and, for a client
   * that draws, waits a frame first, or its redraw-on-Expose loop would spin as fast as it could.
   */
  function idleExpose() {
    if (surfaceMode) onFrame?.();
    return { type: 12, count: 0 };
  }
  let scratch = 0;
  function scratchString(s) {
    if (!scratch) scratch = M.rt.malloc(64);
    for (let i = 0; i < s.length; i++) M.u8[scratch + i] = s.charCodeAt(i);
    M.u8[scratch + s.length] = 0;
    return scratch;
  }

  function publishGeometry() {
    if (!publish || !state.imageData) return;
    if (surfaceMode) return;
    Atomics.store(publish.ctrl, SLOT.PIXFMT, 0);
    /*
     * The pointer starts at the CENTRE, because that is where these games warp it to and what they
     * subtract from. Starting at 0,0 would make the first MotionNotify report a delta of half the
     * screen -- one enormous spin before anything settled.
     */
    if (!state.pointer.x && !state.pointer.y) {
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
