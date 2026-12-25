// sdl12.js — SDL 1.2, for the ports written against it.
//
// NOT a variant of sdl2.js. The two APIs overlap on names and disagree behind them, which is why
// this and its headers travel together on one environment and why naming both is refused
// (src/env/registry.js). Every struct offset below is the one src/env/headers-sdl12.js declares,
// and tools/gate-sdl12abi.mjs checks both against the real headers -- so the layout the guest reads
// and the layout this file writes cannot drift apart without a gate going red.
//
// THE 40 ENTRY POINTS corpus/jumpnbump-sdl12 CALLS, counted by PRISM's own undefined-symbol report
// rather than by grep. Most are bookkeeping; the work is in three places.
//
// THE PIXEL PATH is the conventional 8-bit one and lands on the seam PRISM already has:
// SDL_SetVideoMode hands back a paletted surface, the program writes into surface->pixels at
// surface->pitch, and SDL_Flip publishes. Nothing is scaled or converted here -- by the time it
// flips, the program has drawn every pixel. Same shape as XPutImage in x11.js and as writing to
// 0xA0000 under DOS.
//
// THE KEYBOARD is where SDL 1.2 asks for something PRISM only recently had. The game reads the
// arrows (SDLK_UP is 273) and the numeric keypad (SDLK_KP8 is 264) as different keys, and in scan
// code set 1 they ARE the same code -- 72 for both. What separates them is the 0xE0 prefix a real
// controller sends, which this host now carries beside the code. Without it the keypad and the
// arrows would be one key here, silently.
//
// THE AUDIO CALLBACK is the one real design question, and this build answers it more simply than
// SDL2's does. Real SDL runs the mixing callback on its own thread and the program guards against
// it with SDL_LockAudio; there are no threads here: the callback registered through Mix_SetPostMix is
// RECORDED and pulled by pumpAudio(), in SDL's calls and at the safepoints -- in the middle of the
// program's own code, so the lock puts it off (state.audioLocks). What this build does NOT
// need is thread emulation: SDL_CreateThread and the semaphores live inside #ifdef USE_KAILLERA in
// sdl/interrpt.c, the netplay lobby, which this target does not select.
//
// SINCE THEN, FOR corpus/tuxracer-0.61: an OPENGL display -- SDL_SetVideoMode with SDL_OPENGL makes
// gl.js's framebuffer the display and SDL_GL_SwapBuffers publishes it -- the whole keyboard rather
// than one game's keys, the mouse as events, and SDL_RWFromFile for Mix_LoadWAV. And SDL_mixer now
// mixes for itself (src/env/sdlmixer.js), so the calls where a program yields to SDL -- a delay, a
// tick query, an event poll, a flip or a swap -- are also where the buffers due by the clock get
// mixed: state.pump(), the audio thread's work done at the safepoints.
//
// AND FOR corpus/scummvm-0.6.1, whose SDL backend draws the game in 8 bits, converts it to a 16-bit
// display with SDL_BlitSurface, runs its scalers over that and presents with SDL_UpdateRects: surfaces
// of any depth SDL 1.2 lays out (8, 15, 16, 32 bits, described by their masks), blits that convert
// between them, fills, surfaces made around the program's own pixels; the audio callback of
// SDL_OpenAudio -- which is the mixer's post-mix hook by another name, so it is pumped by the same
// clock; the periodic timer, fired at the same points; and honest answers for the CD-ROM and the
// joystick, which are not here.

/* SDL_Surface, SDL 1.2's. pitch is 16-BIT here -- SDL2 widened it, and the padding hides the
   difference from offsetof, which is why the gate measures member widths too. */
const S_FLAGS = 0, S_FORMAT = 4, S_W = 8, S_H = 12, S_PITCH = 16, S_PIXELS = 20,
      S_CLIP = 32, S_LOCKED = 44, S_REFCOUNT = 56, S_SIZE = 60;

/* SDL_PixelFormat, SDL 1.2's: palette first, then the two depth bytes, then the masks. */
const F_PALETTE = 0, F_BITS = 4, F_BYTES = 5, F_RMASK = 16, F_GMASK = 20, F_BMASK = 24,
      F_AMASK = 28, F_COLORKEY = 32, F_ALPHA = 36, F_SIZE = 40;

/* SDL_Palette { int ncolors; SDL_Color *colors; } and SDL_Color { r, g, b, unused }. */
const P_NCOLORS = 0, P_COLORS = 4, P_SIZE = 8, COLOR_SIZE = 4;

/* SDL_Event, SDL 1.2's. `type` is a Uint8 here and a Uint32 in SDL2 -- the difference that makes
   one version's PollEvent unusable by the other's program. */
const E_TYPE = 0, E_KEY_STATE = 2, E_KEY_SCAN = 4, E_KEY_SYM = 8, E_KEY_MOD = 12, E_KEY_UNICODE = 16,
      E_BTN_BUTTON = 2, E_BTN_STATE = 3, E_BTN_X = 4, E_BTN_Y = 6,
      E_MOTION_STATE = 2, E_MOTION_X = 4, E_MOTION_Y = 6, E_MOTION_XREL = 8, E_MOTION_YREL = 10, E_SIZE = 20;

const SDLK_LAST = 323;
const SDL_APPMOUSEFOCUS = 0x01, SDL_APPINPUTFOCUS = 0x02, SDL_APPACTIVE = 0x04;
/* SDL_Cursor { SDL_Rect area; Sint16 hot_x, hot_y; Uint8 *data, *mask, *save[2]; WMcursor *wm_cursor; } */
const CURSOR_SIZE = 36;
/* SDL_net's UDPpacket { int channel; Uint8 *data; int len, maxlen, status; IPaddress address; } */
const UDP_PACKET_SIZE = 28;
const SDL_KEYDOWN = 2, SDL_KEYUP = 3, SDL_MOUSEMOTION = 4, SDL_MOUSEBUTTONDOWN = 5, SDL_MOUSEBUTTONUP = 6;
const SDL_PRESSED = 1, SDL_RELEASED = 0;
/* The modifier each modifier key holds, by its symbol (SDL_keysym.h). */
const KMOD_OF = { 304: 0x0001, 303: 0x0002, 306: 0x0040, 305: 0x0080, 308: 0x0100, 307: 0x0200, 310: 0x0400, 309: 0x0800 };
const SDL_OPENGL = 0x00000002;
/* Back edges between two of the audio thread's turns at the safepoints: well under a millisecond of a loop. */
const AUDIO_EDGES = 1 << 16;

/* SDL_PixelFormat's loss and shift bytes, between the depth bytes and the masks. */
const F_RLOSS = 6, F_RSHIFT = 10;
/* SDL_AudioSpec: measured by tools/gate-sdl12abi.mjs like everything above. */
const A_FREQ = 0, A_FORMAT = 4, A_CHANNELS = 6, A_SILENCE = 7, A_SAMPLES = 8, A_SIZE = 12, A_CALLBACK = 16, A_USERDATA = 20, A_BYTES = 24;
const AUDIO_U8 = 0x0008, AUDIO_S16LSB = 0x8010;
/* The masks SDL gives a display of each depth when the program names none: 16 bits is 5-6-5, the
   format of every X server and frame buffer of the period; 15 is 5-5-5; 24 has red high, as SDL's shadow
   surface of that depth. 32 keeps this file's RGBA. */
const DEFAULT_MASKS = {
  15: [0x7c00, 0x03e0, 0x001f, 0],
  16: [0xf800, 0x07e0, 0x001f, 0],
  24: [0xff0000, 0x00ff00, 0x0000ff, 0],
  32: [0x000000ff, 0x0000ff00, 0x00ff0000, 0xff000000],
};
const CD_ERROR = -1;
const SDL_INIT_ALL = 0x331, SDL_SYSWMEVENT = 13, INPUT_EVENTS = 0x7c;   // timer, audio, video, CD, joystick; events 2 to 6
const SDL_SRCALPHA = 0x00010000, SDL_SRCCOLORKEY = 0x00001000;
const SDL_MUTEX_TIMEDOUT = 1;

/*
 * Scan code set 1 -> SDLKey, for a US keyboard. `extended` is the 0xE0 prefix: the arrows and the
 * keypad share a code and SDL 1.2 gives them different symbols, so the prefix is the whole
 * difference between SDLK_UP and SDLK_KP8. A printable key's symbol is its unshifted character.
 */
const SCAN_CHARS = `\0\x1b1234567890-=\b\tqwertyuiop[]\r\0asdfghjkl;'\`\0\\zxcvbnm,./\0\0\0 `;
const SDLK = {
  plain: {
    29: 306, 42: 304, 54: 303, 56: 308,               // left Ctrl, left Shift, right Shift, left Alt
    55: 268, 58: 301, 69: 300, 70: 302,               // keypad *, Caps Lock, Num Lock, Scroll Lock
    59: 282, 60: 283, 61: 284, 62: 285, 63: 286, 64: 287, 65: 288, 66: 289, 67: 290, 68: 291,   // F1..F10
    87: 292, 88: 293,                                 // F11 F12
    71: 263, 72: 264, 73: 265, 74: 269,               // keypad 7 8 9 -
    75: 260, 76: 261, 77: 262, 78: 270,               // keypad 4 5 6 +
    79: 257, 80: 258, 81: 259, 82: 256, 83: 266,      // keypad 1 2 3 0 .
  },
  extended: {
    28: 271, 29: 305, 53: 267, 56: 307,               // keypad Enter, right Ctrl, keypad /, right Alt
    71: 278, 72: 273, 73: 280, 75: 276, 77: 275,      // Home, up, Page Up, left, right
    79: 279, 80: 274, 81: 281, 82: 277, 83: 127,      // End, down, Page Down, Insert, Delete
    91: 310, 92: 309,                                 // left and right Meta
  },
};
for (let scan = 1; scan < SCAN_CHARS.length; scan++) {
  const ch = SCAN_CHARS.charCodeAt(scan);
  if (ch) SDLK.plain[scan] = ch;
}

/** The SDLKey this shim reports for a scan code (set 1, `extended` the 0xE0 prefix): the table above, as SDL_PollEvent reads it. */
export const sdl12KeySym = (scan, extended) => (extended ? SDLK.extended : SDLK.plain)[scan] ?? SDLK.plain[scan] ?? 0;

import { mixerApi, mixerBuiltins, MIXER_STATE, pumpMixer, parseWav } from './sdlmixer.js';
import { freeRunningClock } from './clock.js';
import { pngToSurface } from './sdl2-image.js';
import { format } from '../runtime/runtime.js';
import { isPng } from './png.js';
import { audioCvtApi } from './sdl12-audiocvt.js';
import { guestOf, perSpace } from '../runtime/guest.js';

const CPU_ASKED = ['RDTSC', 'MMX', 'MMXExt', '3DNow', '3DNowExt', 'SSE', 'SSE2', 'AltiVec'].map((n) => `SDL_Has${n}`);

export function installSDL12(M, { onPresent = null, onPalette = null, keyboard = null,
                                 clock = freeRunningClock(), threads = null } = {}) {
  const G = guestOf(M);
  // Guest bytes [p, p+n), to read now: a view where the guest gives one, else a copy.
  const bytesAt = (p, n) => G.view(p, n) ?? G.copyIn(p, n);
  const enc = new TextEncoder();

  /*
   * The three host hooks live in `state` and are READ AT CALL TIME, not captured here, so a harness
   * can attach them after the build the way it already assigns M.vga.onFrame. tools/build.mjs has to:
   * what it wants to do on a flip -- count the frame, tap a key, stop the run -- is not knowable
   * until the program has been compiled.
   */
  const state = {
    onPresent,
    audioLocks: 0,          // SDL_LockAudio's depth
    onPalette,
    keyboard,
    width: 0,
    height: 0,
    palette: new Uint8Array(768),   // 0..255 per channel, as a host would want it
    opengl: false,          // the display is an OpenGL context: gl.js draws, SDL only swaps
    onSwap: null,           // host hook: called at SDL_GL_SwapBuffers with the GL layer
    mouse: null,            // host hook: { poll() -> { x, y, buttons } }, buttons as SDL's mask
    cursor: 1,              // shown (SDL_ShowCursor)
    mods: 0,                // the modifier keys held, as SDLMod bits
    clock,                   // one clock for GetTicks and Delay both, see env/clock.js
    ...MIXER_STATE,          // the mixer's bookkeeping, shared with the SDL 2 environment
  };

  // time() moves on with this clock, by whole seconds (src/runtime/runtime.js), read without the
  // step a guest's own reading takes; the clock is read at call time, as a host may replace it.
  M.timeSeconds = () => Math.floor(state.clock.peek() / 1000);

  /*
   * The program's addresses this library keeps, one set an address space (perSpace): the display surface and
   * its pixels, SDL_GetError's text ('' until one is set), the key array, the two static answers, the key
   * names, the files open. `state` reads and writes the running program's.
   */
  const kept = perSpace(G, () => ({ surface: 0, pixels: 0, error: 0, noError: 0, keyArray: 0, linkedVersion: 0, videoInfo: 0, videoInfoFormat: 0, keyNames: null, rwFiles: new Map(),
    initialized: 0, wanted: ~(1 << SDL_SYSWMEVENT), formats: new Map(), caption: [0, 0], gamma: [0, 1, 2].map(() => new Uint8Array(512).map((_, i) => i >> 1)) }));
  for (const k of ['surface', 'pixels', 'keyArray', 'linkedVersion', 'videoInfo', 'videoInfoFormat', 'keyNames']) {
    Object.defineProperty(state, k, { enumerable: true, get: () => kept()[k], set: (v) => { kept()[k] = v; } });
  }
  Object.defineProperty(state, 'error', { enumerable: true, get: () => { const r = kept(); return r.error || (r.error = r.noError = G.string('')); }, set: (v) => { kept().error = v; } });
  /* SDL_GetError's text, which SDL_mixer sets too: Mix_GetError is the same string there. */
  state.setError = (text) => {
    if (state.error !== kept().noError) M.rt.free(state.error);
    const bytes = enc.encode(text);
    state.error = M.rt.malloc(bytes.length + 1);
    G.copyOut(state.error, bytes); G.set8(state.error + bytes.length, 0);
  };

  /* Files opened by SDL_RWFromFile: the handle is a guest block, so it is non-NULL and its own. */
  const rwFiles = { get: (rw) => kept().rwFiles.get(rw), set: (rw, b) => kept().rwFiles.set(rw, b), delete: (rw) => kept().rwFiles.delete(rw) };
  /*
   * What a stream still has to give, the stream closed unless the caller keeps it. One that is not a handle of
   * SDL_RWFromFile's below is the program's structure (src/env/sdl12-rwops.js, or its own): read through its functions.
   */
  const readRW = (rw, close = true) => {
    const bytes = rwFiles.get(rw);
    if (bytes) { if (close && rwFiles.delete(rw)) M.rt.free(rw); return bytes; }
    if (!rw) return null;
    const fn = (at, ...args) => M.icall(G.get32(rw + at), [rw, ...args]) | 0;
    const from = fn(0, 0, 1), end = fn(0, 0, 2), n = end - from;
    if (from < 0 || n < 0) return null;
    fn(0, from, 0);
    const p = M.rt.malloc(Math.max(n, 1)), got = n ? fn(4, p, 1, n) : 0, out = G.copyIn(p, Math.max(got, 0));
    M.rt.free(p);
    if (close) fn(12);
    return out;
  };

  /*
   * Mouse events are made here, from the difference between two polls of the host's pointer. A host that holds the
   * mouse gives dx and dy as well, the motion since its last answer: SDL 1.2 then keeps x and y in the window and
   * reports the motion whole, the edge reached or not.
   */
  const pointer = { x: 0, y: 0, buttons: 0, dx: 0, dy: 0 };
  const queue = [];
  const gatherMouse = () => {
    if (!state.mouse) return;
    const p = state.mouse.poll();
    // No motion and another position: the program moved the pointer itself (SDL_WarpMouse).
    const [xrel, yrel] = p.dx || p.dy ? [p.dx | 0, p.dy | 0] : [p.x - pointer.x, p.y - pointer.y];
    if (xrel || yrel) {
      queue.push({ type: SDL_MOUSEMOTION, x: p.x, y: p.y, xrel, yrel, held: p.buttons });
      pointer.dx += xrel; pointer.dy += yrel;
      pointer.x = p.x; pointer.y = p.y;
    }
    for (let button = 1; button <= 3; button++) {
      const bit = 1 << (button - 1);
      if ((p.buttons & bit) !== (pointer.buttons & bit)) {
        queue.push({ type: p.buttons & bit ? SDL_MOUSEBUTTONDOWN : SDL_MOUSEBUTTONUP, button, x: p.x, y: p.y });
      }
    }
    pointer.buttons = p.buttons;
  };

  /*
   * What SDL_AllocFormat gives a surface asked for with no red, green or blue mask: R-G-B from the top and no
   * alpha, 5-6-5 or 5-5-5 on two bytes. Not the display's own layout (DEFAULT_MASKS), which has an alpha channel:
   * a background made so would be transparent.
   */
  const standardMasks = (depth) => {
    const n = Math.min(depth, 24), c = Math.floor(n / 3), g = c + (n % 3);
    return [((1 << c) - 1) << (g + c), ((1 << g) - 1) << c, (1 << c) - 1, 0];
  };

  /** An SDL_PixelFormat of these masks to convert to: one kept per layout. */
  const formatLike = (depth, masks) => {
    const k = `${depth},${masks}`, { formats } = kept();
    if (!formats.has(k)) formats.set(k, surfaceFormat(makeSurface(1, 1, depth, { masks })));
    return formats.get(k);
  };

  /** A surface plus its format, laid out where the header says. Returns the surface's address. */
  const makeSurface = (w, h, depth, { masks = null, pixels = 0, pitch: givenPitch = 0 } = {}) => {
    const bytes = depth === 8 ? 1 : depth <= 16 ? 2 : depth === 24 ? 3 : 4;
    const pitch = givenPitch || w * bytes;
    // A surface made FROM the program's pixels uses them where they are; SDL does not copy them.
    const pix = pixels || M.rt.malloc(pitch * h);
    if (!pixels) G.fill(pix, pitch * h, 0);

    const fmt = M.rt.malloc(F_SIZE);
    G.fill(fmt, F_SIZE, 0);
    G.set8(fmt + F_BITS, depth);
    G.set8(fmt + F_BYTES, bytes);
    G.set8(fmt + 36, 255);        // format->alpha: SDL_AllocFormat starts it opaque
    if (depth === 8) {
      // An 8-bit surface owns a palette; the program reaches its colours through format->palette.
      const colors = M.rt.malloc(256 * COLOR_SIZE);
      G.fill(colors, 256 * COLOR_SIZE, 0);
      const pal = M.rt.malloc(P_SIZE);
      G.set32(pal + P_NCOLORS, 256);
      G.set32(pal + P_COLORS, colors);
      G.set32(fmt + F_PALETTE, pal);
    } else {
      const standard = masks && !(masks[0] || masks[1] || masks[2]);
      const m = standard ? standardMasks(depth) : masks ?? DEFAULT_MASKS[depth] ?? DEFAULT_MASKS[32];
      // Each mask, and the shift and loss SDL derives from it: where the component sits, and how
      // many of its 8 bits the format drops.
      m.forEach((mask, i) => {
        G.set32(fmt + F_RMASK + 4 * i, mask >>> 0);
        let shift = 0, bits = 0;
        if (mask) { while (!((mask >>> shift) & 1)) shift++; while ((mask >>> (shift + bits)) & 1) bits++; }
        G.set8(fmt + F_RLOSS + i, 8 - Math.min(bits, 8));
        G.set8(fmt + F_RSHIFT + i, shift);
      });
      if (standard) G.set8(fmt + F_RLOSS + 3, 0);   // SDL_AllocFormat leaves it at 0 there, where a mask of 0 gives 8
    }

    const s = M.rt.malloc(S_SIZE);
    G.fill(s, S_SIZE, 0);
    // A surface ASKED for with an alpha channel blends from the start (SDL_CreateRGBSurface).
    if (depth !== 8 && masks && masks[3]) G.set32(s + S_FLAGS, SDL_SRCALPHA);
    G.set32(s + S_FORMAT, fmt);
    G.set32(s + S_W, w);
    G.set32(s + S_H, h);
    G.set16(s + S_PITCH, pitch);   // 16-bit: see the header
    G.set32(s + S_PIXELS, pix);
    G.set32(s + S_REFCOUNT, 1);
    // clip_rect covers the whole surface, which is what SDL sets on creation.
    G.set16(s + S_CLIP + 0, 0); G.set16(s + S_CLIP + 2, 0);
    G.set16(s + S_CLIP + 4, w); G.set16(s + S_CLIP + 6, h);
    return s;
  };

  /*
   * An image file's surface. PNG as IMG_png.c makes it (pngToSurface: indexed stays indexed, RGB is
   * 24-bit and RGBA 32-bit, bytes in the file's order). JPEG is not decoded here yet: the load fails
   * and says so, as SDL_image does for a format it was built without.
   */
  const imageSurface = (bytes, what) => {
    if (!bytes) { state.setError(`Couldn't read ${what}`); return 0; }
    if (!isPng(bytes)) {
      state.setError(bytes[0] === 0xff && bytes[1] === 0xd8 ? `${what}: JPEG is not decoded here` : `${what}: unsupported image format`);
      return 0;
    }
    const img = pngToSurface(bytes);
    let s;
    if (img.bytes === 1) {
      s = makeSurface(img.width, img.height, 8);
      const colors = G.get32(G.get32(surfaceFormat(s) + F_PALETTE) + P_COLORS);
      for (let i = 0; i < img.palette.length / 3; i++) G.copyOut(colors + COLOR_SIZE * i, img.palette.subarray(3 * i, 3 * i + 3));
    } else if (img.bytes === 2) s = makeSurface(img.width, img.height, 16, { masks: [0xf800, 0x07e0, 0x001f, 0] });
    else if (img.bytes === 3) s = makeSurface(img.width, img.height, 24, { masks: [0x0000ff, 0x00ff00, 0xff0000, 0] });
    else s = makeSurface(img.width, img.height, 32, { masks: [0x000000ff, 0x0000ff00, 0x00ff0000, 0xff000000] });
    G.copyOut(surfacePixels(s), img.pixels);
    if (img.colorKey !== null) {
      G.set32(s, (G.get32(s) | SDL_SRCCOLORKEY) >>> 0);
      G.set32(surfaceFormat(s) + F_COLORKEY, img.colorKey >>> 0);
    }
    return s;
  };

  const surfacePixels = (s) => (s ? G.get32(s + S_PIXELS) : 0);
  const surfaceFormat = (s) => (s ? G.get32(s + S_FORMAT) : 0);

  /** What a blit or a fill needs to know about a surface, read from guest memory each time. */
  const info = (s) => {
    const fmt = surfaceFormat(s);
    const bits = G.get8(fmt + F_BITS), bytes = G.get8(fmt + F_BYTES);
    const pal = bits === 8 ? G.get32(fmt + F_PALETTE) : 0;
    return {
      w: G.gets32(s + S_W), h: G.gets32(s + S_H), pitch: G.get16(s + S_PITCH),
      pixels: G.get32(s + S_PIXELS), fmt, bits, bytes,
      colors: pal ? G.get32(pal + P_COLORS) : 0,
      masks: [0, 1, 2, 3].map((i) => G.get32(fmt + F_RMASK + 4 * i)),
      shifts: [0, 1, 2, 3].map((i) => G.get8(fmt + F_RSHIFT + i)),
      losses: [0, 1, 2, 3].map((i) => G.get8(fmt + F_RLOSS + i)),
      clip: [0, 2, 4, 6].map((o, i) => (i < 2 ? G.gets16(s + S_CLIP + o) : G.get16(s + S_CLIP + o))),
    };
  };
  /*
   * A pixel of a ROW: where the guest has one flat buffer, that buffer and the row's address, changed in
   * place; where it has not, the row's bytes from 0 (bytesAt to read it, copyIn to change it and copyOut
   * after), so a blit asks a paged guest two or three times a row, never once a pixel.
   */
  const getPixel = (u8, a, bytes) => (bytes === 1 ? u8[a] : bytes === 2 ? u8[a] | (u8[a + 1] << 8)
    : bytes === 3 ? u8[a] | (u8[a + 1] << 8) | (u8[a + 2] << 16) : (u8[a] | (u8[a + 1] << 8) | (u8[a + 2] << 16) | (u8[a + 3] << 24)) >>> 0);
  const putPixel = (u8, a, bytes, v) => {
    u8[a] = v; if (bytes > 1) u8[a + 1] = v >>> 8; if (bytes > 2) u8[a + 2] = v >>> 16; if (bytes > 3) u8[a + 3] = v >>> 24;
  };
  /* A component widened back to 8 bits the way SDL does it: shifted up, the low bits left zero. */
  const toRGB = (fi, p) => (fi.bits === 8
    ? (fi.pal ? [fi.pal[4 * p], fi.pal[4 * p + 1], fi.pal[4 * p + 2]]       // read once, by a loop over pixels (withPalette)
      : [G.get8(fi.colors + 4 * p), G.get8(fi.colors + 4 * p + 1), G.get8(fi.colors + 4 * p + 2)])
    : [0, 1, 2].map((i) => (((p & fi.masks[i]) >>> fi.shifts[i]) << fi.losses[i]) & 0xff));
  /* SDL_GetRGB's widening, which the blitters do not use: the top bits repeated below, so 565 white is 255. */
  const getRGB = (fi, p) => (fi.bits === 8 ? toRGB(fi, p) : [0, 1, 2].map((i) => {
    const v = ((p & fi.masks[i]) >>> fi.shifts[i]) >>> 0, loss = fi.losses[i];
    return ((v << loss) + (v >>> (8 - 2 * loss))) & 0xff;
  }));
  const withPalette = (fi, n) => { if (fi.bits === 8 && (n > 1024 || !G.flat)) fi.pal = G.copyIn(fi.colors, 256 * COLOR_SIZE); return fi; };
  const fromRGB = (fi, r, g, b) => {
    if (fi.bits === 8) return mapToPalette(r, g, b);
    return ((((r >> fi.losses[0]) << fi.shifts[0]) | ((g >> fi.losses[1]) << fi.shifts[1]) | ((b >> fi.losses[2]) << fi.shifts[2]) | fi.masks[3]) >>> 0);
  };
  /*
   * A blit with per-surface alpha, as SDL 1.2.15's SDL_blit_A.c does it: BlitNto1SurfaceAlpha onto an
   * 8-bit surface, BlitNtoNSurfaceAlpha otherwise, their ...Key forms skipping the colour key. The
   * arithmetic is ALPHA_BLEND's on C unsigned ints, d = (((s-d)*A+255)>>8)+d, and it is kept unsigned
   * here on purpose: a negative s-d leaves bit 24 set, which the 8-bit blitter masks off and the
   * N-to-N one shifts into the pixel exactly as SDL does. Onto 8 bits the blend is packed 3-3-2 and
   * looked up in MapNto1's table: each colour of SDL_DitherColors' palette matched in the destination's
   * palette by SDL_FindColor. (Between two surfaces of one layout: sameLayoutBlend, below.)
   */
  const blend = (s, d, A) => ((((Math.imul((s - d) >>> 0, A) + 255) >>> 0) >>> 8) + d) >>> 0;
  const ditherTable = (D) => {
    const pal = G.get32(D.fmt + F_PALETTE);
    const n = G.gets32(pal + P_NCOLORS), colors = G.copyIn(D.colors, n * COLOR_SIZE), table = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      let r = i & 0xe0; r |= (r >> 3) | (r >> 6);
      let g = (i << 3) & 0xe0; g |= (g >> 3) | (g >> 6);
      let b = i & 0x3; b |= b << 2; b |= b << 4;
      let best = 0, smallest = Infinity;
      for (let k = 0; k < n; k++) {
        const rd = colors[4 * k] - r, gd = colors[4 * k + 1] - g, bd = colors[4 * k + 2] - b;
        const dist = rd * rd + gd * gd + bd * bd;
        if (dist < smallest) { best = k; if (dist === 0) break; smallest = dist; }
      }
      table[i] = best;
    }
    return table;
  };
  /*
   * ...and the blitters SDL_CalculateAlphaBlit picks for two surfaces of ONE RGB layout with no colour key, the C
   * ones (an i386 build may pick MMX's, which round as these do or not: not transcribed). BlitRGBtoRGBSurfaceAlpha,
   * 32 bits: d + ((s - d) * A >> 8) a channel, no +255, the top byte set to 255; SDL blends the greens of two pixels
   * at once, which gives each the same value. Blit565to565SurfaceAlpha and Blit555to555SurfaceAlpha: the same on
   * five bits of alpha, >> 5. An alpha of 128 is the average, rounded down, in all three. False where it picks another.
   */
  const sameLayoutBlend = (S, D, sx, sy, dx, dy, w, h, A) => {
    const rgb = [0, 1, 2].every((i) => S.masks[i] === D.masks[i]);
    const wide = S.bytes === 4 && D.bytes === 4 && rgb && ((S.masks[0] | S.masks[1] | S.masks[2]) >>> 0) === 0xffffff;
    const green = D.masks[1], half = S.bytes === 2 && D.bytes === 2 && rgb && S.bits === D.bits && S.masks[3] === D.masks[3] && (green === 0x7e0 || green === 0x3e0);
    if (!wide && !half) return false;
    const flat = G.flat, bytes = S.bytes, Row = wide ? Uint32Array : Uint16Array;
    const apart = green === 0x7e0 ? 0x07e0f81f : 0x03e07c1f, top = green === 0x7e0 ? 0xf7de : 0xfbde, A5 = A >> 3;
    for (let y = 0; y < h; y++) {
      const sRow = S.pixels + (sy + y) * S.pitch + sx * bytes, dRow = D.pixels + (dy + y) * D.pitch + dx * bytes;
      // Rows of whole pixels: the program's memory itself where it is one array and aligned, else a copy.
      const inPlace = flat && (flat.byteOffset + sRow) % bytes === 0 && (flat.byteOffset + dRow) % bytes === 0;
      const sB = inPlace ? null : G.copyIn(sRow, w * bytes), dB = inPlace ? null : G.copyIn(dRow, w * bytes);
      const s = inPlace ? new Row(flat.buffer, flat.byteOffset + sRow, w) : new Row(sB.buffer, sB.byteOffset, w);
      const d = inPlace ? new Row(flat.buffer, flat.byteOffset + dRow, w) : new Row(dB.buffer, dB.byteOffset, w);
      if (wide && A === 128) {
        for (let x = 0; x < w; x++) d[x] = (((s[x] & 0xfefefe) + (d[x] & 0xfefefe)) >>> 1) + (s[x] & d[x] & 0x010101) | 0xff000000;
      } else if (wide) {
        for (let x = 0; x < w; x++) {
          const p = s[x], q = d[x], rb = q & 0xff00ff, g = q & 0xff00;
          d[x] = (rb + (Math.imul((p & 0xff00ff) - rb, A) >>> 8)) & 0xff00ff | (g + (Math.imul((p & 0xff00) - g, A) >>> 8)) & 0xff00 | 0xff000000;
        }
      } else if (A === 128) {
        for (let x = 0; x < w; x++) d[x] = (((s[x] & top) + (d[x] & top)) >>> 1) + (s[x] & d[x] & ~top & 0xffff);
      } else {
        for (let x = 0; x < w; x++) {
          const p = (s[x] | s[x] << 16) & apart, q = (d[x] | d[x] << 16) & apart, r = (q + (Math.imul(p - q, A5) >>> 5)) & apart;
          d[x] = r | r >>> 16;
        }
      }
      if (!inPlace) G.copyOut(dRow, dB);
    }
    return true;
  };
  const blendRows = (S, D, sx, sy, dx, dy, w, h, A, key, rgbMask) => {
    if (S.bytes === 1) throw new Error('SDL_BlitSurface: per-surface alpha from an 8-bit source (SDL_blit_1.c) is not transcribed');
    if (key < 0 && sameLayoutBlend(S, D, sx, sy, dx, dy, w, h, A)) return;
    const table = D.bits === 8 ? ditherTable(D) : null;
    if (!table && A === 0) return;   // BlitNtoNSurfaceAlpha does nothing at all (`if(sA)`); the 8-bit one blends and remaps
    const flat = G.flat, dA = D.masks[3] ? 255 : 0, pal = table ? G.copyIn(D.colors, 256 * COLOR_SIZE) : null;
    for (let y = 0; y < h; y++) {
      const sRow = S.pixels + (sy + y) * S.pitch + sx * S.bytes, dRow = D.pixels + (dy + y) * D.pitch + dx * D.bytes;
      const src = flat ?? bytesAt(sRow, w * S.bytes), srcAt = flat ? sRow : 0;
      const dst = flat ?? G.copyIn(dRow, w * D.bytes), dstAt = flat ? dRow : 0;
      for (let x = 0; x < w; x++) {
        const p = getPixel(src, srcAt + x * S.bytes, S.bytes);
        if (key >= 0 && ((p & rgbMask) >>> 0) === key) continue;
        const [sR, sG, sB] = toRGB(S, p), at = dstAt + x * D.bytes;
        if (table) {
          const c = 4 * dst[at];
          const r = blend(sR, pal[c], A) & 0xff, g = blend(sG, pal[c + 1], A) & 0xff, b = blend(sB, pal[c + 2], A) & 0xff;
          dst[at] = table[((r >> 5) << 5) | ((g >> 5) << 2) | (b >> 6)];
        } else {
          const [dR, dG, dB] = toRGB(D, getPixel(dst, at, D.bytes));
          const r = blend(sR, dR, A), g = blend(sG, dG, A), b = blend(sB, dB, A);
          putPixel(dst, at, D.bytes, (((r >>> D.losses[0]) << D.shifts[0]) | ((g >>> D.losses[1]) << D.shifts[1]) |
            ((b >>> D.losses[2]) << D.shifts[2]) | ((dA >>> D.losses[3]) << D.shifts[3])) >>> 0);
        }
      }
      if (!flat) G.copyOut(dRow, dst);
    }
  };
  /*
   * A blit with per-PIXEL alpha (SDL_SRCALPHA on a source with an alpha channel; the per-surface alpha and
   * the colour key are then ignored), as SDL 1.2.15's C blitters in SDL_blit_A.c do it, chosen as
   * SDL_CalculateAlphaBlit chooses: BlitNto1PixelAlpha onto 8 bits; BlitARGBto565PixelAlpha and
   * BlitARGBto555PixelAlpha (5-bit alpha, opaque copied, all three channels blended at once) from an
   * 8888 source onto 16 bits; BlitRGBtoRGBPixelAlpha (>>8 with no +255, 255 copied, the destination's
   * alpha kept) between 32-bit surfaces of one RGB layout; BlitNtoNPixelAlpha (ALPHA_BLEND where the
   * source alpha is not 0, destination alpha kept) otherwise. Unsigned C arithmetic, kept unsigned:
   * a negative difference leaves high bits the packing shifts as SDL's does. The MMX and AltiVec
   * forms a build may pick instead are not these.
   */
  const pixelAlphaRows = (S, D, sx, sy, dx, dy, w, h) => {
    const [sR, sG, sB, sAm] = S.masks;
    const sA = (p) => (((p & sAm) >>> S.shifts[3]) << S.losses[3]) >>> 0;
    let kind = 'NtoN';
    if (D.bits === 8) kind = 'Nto1';
    else if (D.bytes === 2 && S.bytes === 4 && sAm === 0xff000000 && sG === 0xff00
      && ((sR === 0xff && D.masks[0] === 0x1f) || (sB === 0xff && D.masks[2] === 0x1f))) {
      kind = D.masks[1] === 0x7e0 ? '565' : D.masks[1] === 0x3e0 ? '555' : 'NtoN';
    } else if (D.bytes === 4 && S.bytes === 4 && sR === D.masks[0] && sG === D.masks[1] && sB === D.masks[2] && sAm === 0xff000000) kind = 'RGB';
    const table = kind === 'Nto1' ? ditherTable(D) : null, pal = table ? G.copyIn(D.colors, 256 * COLOR_SIZE) : null;
    const dAlpha = (p) => (((p & D.masks[3]) >>> D.shifts[3]) << D.losses[3]) >>> 0;
    const flat = G.flat;
    for (let y = 0; y < h; y++) {
      const sRow = S.pixels + (sy + y) * S.pitch + sx * S.bytes, dRow = D.pixels + (dy + y) * D.pitch + dx * D.bytes;
      const src = flat ?? bytesAt(sRow, w * S.bytes), srcAt = flat ? sRow : 0;
      const dst = flat ?? G.copyIn(dRow, w * D.bytes), dstAt = flat ? dRow : 0;
      for (let x = 0; x < w; x++) {
        const s = getPixel(src, srcAt + x * S.bytes, S.bytes), at = dstAt + x * D.bytes;
        if (kind === 'RGB') {
          const alpha = s >>> 24;
          if (!alpha) continue;
          const d = getPixel(dst, at, 4);
          if (alpha === 255) { putPixel(dst, at, 4, ((s & 0x00ffffff) | (d & 0xff000000)) >>> 0); continue; }
          const s1 = s & 0xff00ff, d1 = d & 0xff00ff;
          const rb = (d1 + ((Math.imul((s1 - d1) >>> 0, alpha) >>> 0) >>> 8)) & 0xff00ff;
          const g = (d & 0xff00) + ((Math.imul(((s & 0xff00) - (d & 0xff00)) >>> 0, alpha) >>> 0) >>> 8) & 0xff00;
          putPixel(dst, at, 4, (rb | g | (d & 0xff000000)) >>> 0);
        } else if (kind === '565' || kind === '555') {
          const alpha = s >>> 27;
          if (!alpha) continue;
          const six = kind === '565';
          if (alpha === 31) {
            putPixel(dst, at, 2, six ? ((s >>> 8) & 0xf800) + ((s >>> 5) & 0x7e0) + ((s >>> 3) & 0x1f)
              : ((s >>> 9) & 0x7c00) + ((s >>> 6) & 0x3e0) + ((s >>> 3) & 0x1f));
            continue;
          }
          const m = six ? 0x07e0f81f : 0x03e07c1f;
          const s2 = (six ? ((s & 0xfc00) << 11) + ((s >>> 8) & 0xf800) : ((s & 0xf800) << 10) + ((s >>> 9) & 0x7c00)) + ((s >>> 3) & 0x1f);
          let d = getPixel(dst, at, 2);
          d = ((d | (d << 16)) & m) >>> 0;
          d = ((d + ((Math.imul((s2 - d) >>> 0, alpha) >>> 0) >>> 5)) & m) >>> 0;
          putPixel(dst, at, 2, (d | (d >>> 16)) & 0xffff);
        } else if (kind === 'Nto1') {
          const [r0, g0, b0] = toRGB(S, s), A = sA(s), c = 4 * dst[at];
          const r = blend(r0, pal[c], A) & 0xff, g = blend(g0, pal[c + 1], A) & 0xff, b = blend(b0, pal[c + 2], A) & 0xff;
          dst[at] = table[((r >> 5) << 5) | ((g >> 5) << 2) | (b >> 6)];
        } else {
          const A = sA(s);
          if (!A) continue;
          const [r0, g0, b0] = toRGB(S, s), p = getPixel(dst, at, D.bytes), [dR, dG, dB] = toRGB(D, p);
          const r = blend(r0, dR, A), g = blend(g0, dG, A), b = blend(b0, dB, A);
          if (D.bytes === 3) {   // ASSEMBLE_RGBA's 3-byte case: a byte per channel, at its shift
            dst[at + (D.shifts[0] >> 3)] = r; dst[at + (D.shifts[1] >> 3)] = g; dst[at + (D.shifts[2] >> 3)] = b;
            continue;
          }
          putPixel(dst, at, D.bytes, (((r >>> D.losses[0]) << D.shifts[0]) | ((g >>> D.losses[1]) << D.shifts[1]) |
            ((b >>> D.losses[2]) << D.shifts[2]) | ((dAlpha(p) >>> D.losses[3]) << D.shifts[3])) >>> 0);
        }
      }
      if (!flat) G.copyOut(dRow, dst);
    }
  };
  /** A rectangle argument, or the whole surface when it is NULL. */
  const rectOf = (r, w, h) => (r ? [G.gets16(r), G.gets16(r + 2), G.get16(r + 4), G.get16(r + 6)] : [0, 0, w, h]);

  /*
   * Nearest colour in the palette, which is what SDL_MapRGB means on an 8-bit surface. The game
   * calls it once per palette entry to find its own index back, so an exact hit is the common case
   * and the search only matters when it is not.
   */
  const mapToPalette = (r, g, b, colors = 0) => {
    const pal = colors ? G.copyIn(colors, 256 * COLOR_SIZE) : state.palette, step = colors ? COLOR_SIZE : 3;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < 256; i++) {
      const dr = pal[i * step] - r, dg = pal[i * step + 1] - g,
            db = pal[i * step + 2] - b;
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestD) { bestD = dist; best = i; if (dist === 0) break; }
    }
    return best;
  };

  const formatAt = (fmt) => {
    const at = (o, get) => [0, 1, 2, 3].map((i) => get(o, i)), palette = G.get32(fmt + F_PALETTE);
    return { bits: G.get8(fmt + F_BITS), colors: palette ? G.get32(palette + P_COLORS) : 0,
      masks: at(F_RMASK, (o, i) => G.get32(fmt + o + 4 * i)), shifts: at(F_RSHIFT, (o, i) => G.get8(fmt + o + i)), losses: at(F_RLOSS, (o, i) => G.get8(fmt + o + i)) };
  };
  /* One component of a pixel, widened as getRGB does: a program asks for it a pixel at a time, so nothing is made. */
  const component = (fmt, i, pixel) => {
    const v = ((pixel & G.get32(fmt + F_RMASK + 4 * i)) >>> G.get8(fmt + F_RSHIFT + i)) >>> 0, loss = G.get8(fmt + F_RLOSS + i);
    return ((v << loss) + (v >>> (8 - 2 * loss))) & 0xff;
  };
  /** SDL_MapRGBA; SDL_MapRGB is it with an opaque alpha. No format is the display's, 8 bits. */
  const mapColour = (fmt, r, g, b, a) => {
    if (!fmt) return mapToPalette(r, g, b);
    if (G.get8(fmt + F_BITS) === 8) return mapToPalette(r, g, b, formatAt(fmt).colors);
    const put = (v, i) => (v >> G.get8(fmt + F_RLOSS + i)) << G.get8(fmt + F_RSHIFT + i);
    return (put(r, 0) | put(g, 1) | put(b, 2) | (put(a, 3) & G.get32(fmt + F_RMASK + 12))) >>> 0;
  };

  const pumpAudio = (buffer, bytes) => pumpMixer(M, state, buffer, bytes);

  /* The next event into *ev, or with NULL whether there is one. */
  const nextEvent = (ev) => {
    state.pump();
    gatherMouse();
    if (queue.length) {
      if (!ev) return 1;
      const m = queue.shift();
      // An event the program pushed comes back as the bytes it pushed.
      if (m.raw) { G.copyOut(ev, m.raw); return 1; }
      G.fill(ev, E_SIZE, 0);
      G.set8(ev + E_TYPE, m.type);
      if (m.type === SDL_MOUSEMOTION) {
        G.set8(ev + E_MOTION_STATE, m.held);
        G.set16(ev + E_MOTION_X, m.x); G.set16(ev + E_MOTION_Y, m.y);
        G.set16(ev + E_MOTION_XREL, m.xrel); G.set16(ev + E_MOTION_YREL, m.yrel);
      } else {
        G.set8(ev + E_BTN_BUTTON, m.button);
        G.set8(ev + E_BTN_STATE, m.type === SDL_MOUSEBUTTONDOWN ? SDL_PRESSED : SDL_RELEASED);
        G.set16(ev + E_BTN_X, m.x); G.set16(ev + E_BTN_Y, m.y);
      }
      return 1;
    }
    if (!state.keyboard) return 0;
    // SDL_PollEvent(NULL) asks whether there is an event and leaves it there: a key read to answer
    // is kept for the next call rather than dropped.
    const e = state.heldKey ?? (state.keyboard.next ? state.keyboard.next() : null);
    state.heldKey = null;
    if (!e) return 0;
    if (!ev) { state.heldKey = e; return 1; }
    state.keys?.note(e.scan, e.ascii ?? 0, e.down);
    const sym = (!e.extended && state.keys?.sym(e.scan)) || sdl12KeySym(e.scan, e.extended);
    // The modifiers as they stand AFTER this event, which is what SDL reports with it.
    const bit = KMOD_OF[sym] ?? 0;
    state.mods = e.down ? (state.mods | bit) : (state.mods & ~bit);
    if (state.keyArray && sym > 0 && sym < SDLK_LAST) G.set8(state.keyArray + sym, e.down ? 1 : 0);
    G.fill(ev, E_SIZE, 0);
    G.set8(ev + E_TYPE, e.down ? SDL_KEYDOWN : SDL_KEYUP);
    G.set8(ev + E_KEY_STATE, e.down ? SDL_PRESSED : SDL_RELEASED);
    G.set8(ev + E_KEY_SCAN, e.scan & 0xff);
    G.set32(ev + E_KEY_SYM, sym);
    G.set32(ev + E_KEY_MOD, state.mods);
    G.set16(ev + E_KEY_UNICODE, e.ascii ?? 0);
    return 1;
  };
  const api = {
    // ---- lifecycle -------------------------------------------------------------------------
    SDL_Init: (flags) => { kept().initialized |= flags & SDL_INIT_ALL; return 0; },
    SDL_InitSubSystem: (flags) => { kept().initialized |= flags & SDL_INIT_ALL; return 0; },
    SDL_WasInit: (flags) => kept().initialized & (flags || SDL_INIT_ALL),
    SDL_Quit: () => { kept().initialized = 0; return 0; },
    SDL_GetError: () => state.error,
    SDL_SetError: (fmt, va) => { state.setError(format(M, fmt, va ?? [])); },
    SDL_ClearError: () => { state.setError(''); },
    SDL_Error: (code) => { state.setError(['Out of memory', 'Error reading from datastream', 'Error writing to datastream', 'Error seeking in datastream'][code] ?? 'Unknown SDL error'); },
    ...Object.fromEntries(CPU_ASKED.map((n) => [n, () => 0])),
    // A limiter built on sleeping SPINS when the sleep does nothing, so the host answers instead.
    SDL_Delay: (ms) => { state.clock.delay(ms | 0); state.pump(); return 0; },
    SDL_GetTicks: () => { state.pump(); return state.clock.now(); },
    SDL_RWFromFile: (name, _mode) => {
      const path = G.cstr(name);
      // stdio's store, or the kernel's files for a process (M.hostFiles, src/env/kernel.js).
      const key = M.files ? M.files.find(path, { guess: false }) : null;
      const bytes = M.files ? (key === null ? null : M.files.store.get(key)) : M.hostFiles?.read(path) ?? null;
      if (!bytes) { state.setError(`Couldn't open ${path}`); return 0; }
      const rw = M.rt.malloc(4);
      rwFiles.set(rw, bytes);
      return rw;
    },

    // ---- SDL_image 1.2: the kind of surface IMG_png.c makes of a PNG (src/env/sdl2-image.js) ----
    //      IMG_Load itself is C (src/env/sdl12-image.js, the `sdlimage12` env), over libjpeg; it asks
    //      here for an RWops' bytes, and for a PNG's surface.
    prism_RW_bytes: (rw, lenp, freesrc) => {
      const bytes = readRW(rw, !!freesrc);
      if (!bytes) { state.setError('Couldn\'t read the data source'); return 0; }
      const p = M.rt.malloc(Math.max(bytes.length, 1));
      G.copyOut(p, bytes);
      G.set32(lenp, bytes.length);
      return p;
    },
    prism_IMG_LoadPNG: (p, len) => imageSurface(G.copyIn(p, len), 'the image'),
    /* Read from the program's memory as it stands now: SDL reads it in place, and nothing writes it while a load runs. */
    SDL_RWFromMem: (mem, size) => {
      if (!mem || (size | 0) < 0) { state.setError('SDL_RWFromMem(): invalid memory'); return 0; }
      const rw = M.rt.malloc(4);
      rwFiles.set(rw, G.copyIn(mem, size | 0));
      return rw;
    },
    /*
     * SDL_bmp.c's SDL_LoadBMP_RW for the uncompressed files (BI_RGB) of 8, 24 and 32 bits: an 8-bit
     * surface with the file's palette (BGR0 entries, biClrUsed of them, or 256), or a surface whose
     * masks are the file's byte order (B, G, R from the low byte up); rows bottom-up unless the
     * height is negative, each padded to four bytes. The rest fail with SDL's own messages.
     */
    SDL_LoadBMP_RW: (rw, freesrc) => {
      const b = rw ? readRW(rw, !!freesrc) : null;
      if (!b) { state.setError('Couldn\'t read the data source'); return 0; }
      if (b.length < 54 || b[0] !== 0x42 || b[1] !== 0x4d) { state.setError('File is not a Windows BMP file'); return 0; }
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
      const off = v.getUint32(10, true), hsize = v.getUint32(14, true);
      const w = v.getInt32(18, true), hRaw = v.getInt32(22, true), bpp = v.getUint16(28, true);
      const comp = v.getUint32(30, true), used = v.getUint32(46, true);
      if (comp !== 0 || ![8, 24, 32].includes(bpp)) { state.setError('Compressed BMP files not supported'); return 0; }
      const h = Math.abs(hRaw), topDown = hRaw < 0;
      const s = bpp === 8 ? makeSurface(w, h, 8) : makeSurface(w, h, bpp, { masks: [0xff0000, 0x00ff00, 0x0000ff, 0] });
      if (bpp === 8) {
        const pal = G.get32(surfaceFormat(s) + F_PALETTE), colors = G.get32(pal + P_COLORS);
        const n = used || 256;
        G.set32(pal + P_NCOLORS, n);
        for (let i = 0; i < n; i++) {
          const at = 14 + hsize + 4 * i;
          G.set8(colors + COLOR_SIZE * i, b[at + 2]); G.set8(colors + COLOR_SIZE * i + 1, b[at + 1]); G.set8(colors + COLOR_SIZE * i + 2, b[at]);
        }
      }
      const rowBytes = w * (bpp >> 3), stride = (rowBytes + 3) & ~3;
      const pixels = surfacePixels(s), pitch = G.get16(s + S_PITCH);
      for (let y = 0; y < h; y++) {
        const src = off + (topDown ? y : h - 1 - y) * stride;
        G.copyOut(pixels + y * pitch, b.subarray(src, src + rowBytes));
      }
      return s;
    },

    // ---- video -----------------------------------------------------------------------------
    SDL_SetVideoMode: (w, h, depth, flags) => {
      state.width = w | 0;
      state.height = h | 0;
      state.depth = depth | 0 || 8;
      if (flags & SDL_OPENGL) {
        /*
         * An OpenGL display. The surface SDL hands back is one the program never draws into -- it
         * keeps the pointer and tests it against NULL -- so it has the geometry and no pixels.
         */
        if (!M.gl) { state.setError('No OpenGL here: the gl environment is not in the target\'s env list'); return 0; }
        M.gl.resize(state.width, state.height);
        state.opengl = true;
        state.surface = makeSurface(1, 1, 32);
        G.set32(state.surface + S_FLAGS, flags >>> 0);
        G.set32(state.surface + S_W, state.width);
        G.set32(state.surface + S_H, state.height);
        state.pixels = 0;
        return state.surface;
      }
      state.opengl = false;
      state.surface = makeSurface(w | 0, h | 0, depth | 0 || 8);
      state.pixels = surfacePixels(state.surface);
      /*
       * An 8-bit display starts with SDL's own palette, not black: SDL_SetVideoMode fills it with
       * SDL_DitherColors (SDL_video.c), 3 bits of red, 3 of green, 2 of blue by the index's bits. A
       * program that never sets colours draws in those -- Rosetta Code's Image noise writes 0 and 255,
       * black and white there, and came out all black here.
       */
      if (state.depth === 8) {
        for (let i = 0; i < 256; i++) {
          let r = i & 0xe0; r |= (r >> 3) | (r >> 6);
          let g = (i << 3) & 0xe0; g |= (g >> 3) | (g >> 6);
          let b = i & 0x3; b |= b << 2; b |= b << 4;
          state.palette[i * 3] = r; state.palette[i * 3 + 1] = g; state.palette[i * 3 + 2] = b;
        }
        if (state.onPalette) state.onPalette(state.palette);
      }
      return state.surface;
    },
    SDL_GL_SetAttribute: () => 0,
    // The dummy driver the reference runs has no GL to ask: 0, and the error SDL 1.2 sets.
    SDL_GL_GetAttribute: (_attr, value) => { if (value) G.set32(value, 0); state.setError('GL_GetAttribute not supported'); return -1; },
    // No extension entry points: NULL is what SDL answers for a name the driver does not export.
    SDL_GL_GetProcAddress: () => 0,
    SDL_GL_SwapBuffers: () => { state.pump(); if (state.onSwap) state.onSwap(M.gl); },
    SDL_GetVideoSurface: () => state.surface,
    SDL_CreateRGBSurface: (_flags, w, h, depth, r, g, b, a) => makeSurface(w | 0, h | 0, depth | 0 || 32, { masks: [r >>> 0, g >>> 0, b >>> 0, a >>> 0] }),
    SDL_FreeSurface: () => 0,    // the guest heap is not reclaimed here; nothing leaks per frame
    SDL_LockSurface: () => 0,    // software surfaces are always addressable
    SDL_UnlockSurface: () => 0,
    SDL_Flip: (s) => { state.pump(); if (state.onPresent) state.onPresent(s || state.surface); return 0; },
    SDL_UpdateRect: (s) => { state.pump(); if (state.onPresent) state.onPresent(s || state.surface); },
    // The colour key, kept where SDL keeps it (flags, format->colorkey); SDL_UpperBlit leaves the
    // pixels that match it alone. ScummVM 0.10.0 draws its mouse cursor through one.
    SDL_SetColorKey: (surf, flag, key) => {
      if (!surf) return -1;
      const fmt = G.get32(surf + 4), flags = G.get32(surf);
      if (flag & SDL_SRCCOLORKEY) { G.set32(surf, (flags | SDL_SRCCOLORKEY) >>> 0); G.set32(fmt + 32, key >>> 0); }
      else { G.set32(surf, (flags & ~SDL_SRCCOLORKEY) >>> 0); G.set32(fmt + 32, 0); }
      return 0;
    },
    // Per-surface alpha, recorded where SDL keeps it (flags, format->alpha); SDL_UpperBlit refuses to
    // blend with it rather than guess SDL's arithmetic.
    /*
     * SDL_ConvertSurface as SDL 1.2.15 does it: a surface of the format's depth and masks, the source
     * blitted in with its SDL_SRCALPHA off, then its flags carried over. Three things follow the format's
     * alpha channel. The colour key becomes transparency: it stays on for the blit, so its pixels stay 0
     * in the new surface, which gets no key -- unless SDL_SRCCOLORKEY was asked for. The source's
     * per-surface alpha is not reset for the blit, so it is the alpha the new pixels get. And the
     * new surface has SDL_SRCALPHA whatever the source had, its own per-surface alpha 0 if the source blended.
     */
    SDL_ConvertSurface: (src, fmt, flags) => {
      if (!src || !fmt) return 0;
      const si = info(src);
      const bits = G.get8(fmt + F_BITS);
      if (bits === 8) throw new Error('SDL_ConvertSurface: a conversion TO a palette is not done here yet');
      const masks = [0, 1, 2, 3].map((i) => G.get32(fmt + F_RMASK + 4 * i));
      const out = makeSurface(si.w, si.h, bits, { masks });
      const was = G.get32(src), key = G.get32(si.fmt + 32), wasAlpha = G.get8(si.fmt + 36);
      const blends = (was & SDL_SRCALPHA) !== 0;
      const keepKey = (was & SDL_SRCCOLORKEY) !== 0 && ((flags & SDL_SRCCOLORKEY) !== 0 || !masks[3]);
      if (keepKey) api.SDL_SetColorKey(src, 0, 0);
      if (blends) {
        if (masks[3]) G.set32(src, (G.get32(src) & ~SDL_SRCALPHA) >>> 0); else api.SDL_SetAlpha(src, 0, 0);
      }
      api.SDL_UpperBlit(src, 0, out, 0);
      for (let o = 0; o < 8; o += 2) G.set16(out + S_CLIP + o, G.get16(src + S_CLIP + o));
      if (keepKey) {
        const [r, g, b] = getRGB(si, key);
        api.SDL_SetColorKey(out, SDL_SRCCOLORKEY, fromRGB(info(out), r, g, b));
        api.SDL_SetColorKey(src, SDL_SRCCOLORKEY, key);
      }
      if (blends) {
        api.SDL_SetAlpha(out, SDL_SRCALPHA, masks[3] ? 0 : wasAlpha);
        if (masks[3]) G.set32(src, (G.get32(src) | SDL_SRCALPHA) >>> 0); else api.SDL_SetAlpha(src, SDL_SRCALPHA, wasAlpha);
      }
      return out;
    },
    /* SDL_video.c: the display's layout, less the alpha channel PRISM's own has and SDL's display does not. */
    SDL_DisplayFormat: (src) => {
      if (!state.surface) { state.setError('No video mode has been set'); return 0; }
      const at = surfaceFormat(state.surface), masks = [0, 1, 2].map((i) => G.get32(at + F_RMASK + 4 * i));
      const like = G.get8(at + F_BITS) === 8 ? at : formatLike(G.get8(at + F_BITS), [...masks, 0]);
      return api.SDL_ConvertSurface(src, like, G.get32(src) & (SDL_SRCCOLORKEY | SDL_SRCALPHA));
    },
    /* ...and 32 bits with an alpha channel, red low where the display has it low. */
    SDL_DisplayFormatAlpha: (src) => {
      if (!state.surface) { state.setError('No video mode has been set'); return 0; }
      const D = info(state.surface), low = D.bytes === 2 ? D.masks[0] === 0x1f && (D.masks[2] === 0xf800 || D.masks[2] === 0x7c00) : D.masks?.[0] === 0xff && D.masks[2] === 0xff0000;
      return api.SDL_ConvertSurface(src, formatLike(32, low ? [0xff, 0xff00, 0xff0000, 0xff000000] : [0xff0000, 0xff00, 0xff, 0xff000000]), G.get32(src) & SDL_SRCALPHA);
    },
    SDL_SetClipRect: (s, rect) => {
      if (!s) return 0;
      const w = G.get32(s + S_W), h = G.get32(s + S_H), [x, y, rw, rh] = rectOf(rect, w, h);
      const x0 = Math.max(x, 0), y0 = Math.max(y, 0), cw = Math.max(Math.min(x + rw, w) - x0, 0), ch = Math.max(Math.min(y + rh, h) - y0, 0);
      [x0, y0, cw, ch].forEach((v, i) => G.set16(s + S_CLIP + 2 * i, v & 0xffff));
      return !rect || (cw && ch) ? 1 : 0;
    },
    SDL_GetClipRect: (s, rect) => { if (s && rect) G.move(rect, s + S_CLIP, 8); },
    SDL_SetAlpha: (surf, flag, alpha) => {
      if (!surf) return -1;
      const fmt = G.get32(surf + 4);
      const flags = G.get32(surf);
      if (flag & SDL_SRCALPHA) { G.set32(surf, (flags | SDL_SRCALPHA) >>> 0); G.set8(fmt + 36, alpha & 0xff); }
      else { G.set32(surf, (flags & ~SDL_SRCALPHA) >>> 0); G.set8(fmt + 36, 255); }
      return 0;
    },
    SDL_WM_IconifyWindow: () => 0,
    // The dummy video driver the reference runs has no window manager to describe (SDL_GetWMInfo).
    SDL_GetWMInfo: () => 0,
    // ...nor gamma: SDL_SetGamma fails there, and here.
    SDL_SetGamma: () => { state.setError('Gamma ramp manipulation not supported'); return -1; },
    // The table is kept as if set, though no display takes it (SDL_gamma.c).
    SDL_SetGammaRamp: (r, g, b) => {
      if (!state.surface) { state.setError('No video mode has been set'); return -1; }
      [r, g, b].forEach((p, i) => { if (p) kept().gamma[i] = G.copyIn(p, 512); });
      state.setError('Gamma ramp manipulation not supported');
      return -1;
    },
    SDL_GetGammaRamp: (r, g, b) => { [r, g, b].forEach((p, i) => { if (p) G.copyOut(p, kept().gamma[i]); }); return 0; },
    SDL_WM_SetCaption: (title, icon) => {
      const { caption } = kept();
      [title, icon].forEach((p, i) => {
        if (!p) return;
        let n = 0; while (G.get8(p + n)) n++;
        const copy = M.rt.malloc(n + 1);
        G.move(copy, p, n + 1);
        if (caption[i]) M.rt.free(caption[i]);
        caption[i] = copy;
      });
    },
    SDL_WM_GetCaption: (title, icon) => { [title, icon].forEach((p, i) => { if (p) G.set32(p, kept().caption[i]); }); },
    SDL_WM_SetIcon: () => 0,
    SDL_WM_ToggleFullScreen: () => 0,   // 0 = refused, which the program treats as "stay windowed"
    /* SDL_mouse.c: the answer is what it was before. */
    SDL_ShowCursor: (toggle) => { const was = state.cursor; if ((toggle | 0) >= 0) state.cursor = toggle ? 1 : 0; return was; },

    /*
     * The palette, in BOTH places it has to be: the surface's own SDL_Color array, because the
     * program may read it back through format->palette, and this host's 768-byte copy, which is
     * what a display actually needs. Writing only one of them is the kind of half-update that
     * shows as colours that are right until something re-reads them.
     */
    SDL_SetColors: (s, colors, first, n) => {
      const fmt = surfaceFormat(s || state.surface);
      const pal = fmt ? G.get32(fmt + F_PALETTE) : 0;
      const dst = pal ? G.get32(pal + P_COLORS) : 0;
      for (let i = 0; i < (n | 0); i++) {
        const idx = (first | 0) + i;
        if (idx < 0 || idx > 255) continue;
        const src = colors + i * COLOR_SIZE;
        const r = G.get8(src), g = G.get8(src + 1), b = G.get8(src + 2);
        state.palette[idx * 3] = r;
        state.palette[idx * 3 + 1] = g;
        state.palette[idx * 3 + 2] = b;
        if (dst) {
          G.set8(dst + idx * COLOR_SIZE, r);
          G.set8(dst + idx * COLOR_SIZE + 1, g);
          G.set8(dst + idx * COLOR_SIZE + 2, b);
        }
      }
      if (state.onPalette) state.onPalette(state.palette);
      return 1;
    },

    // By the format's own palette or masks: a 16-bit display is 5-6-5, and a program's surface has any layout.
    SDL_MapRGB: (fmt, r, g, b) => mapColour(fmt, r & 0xff, g & 0xff, b & 0xff, 0xff),
    SDL_MapRGBA: (fmt, r, g, b, a) => mapColour(fmt, r & 0xff, g & 0xff, b & 0xff, a & 0xff),

    SDL_UpdateRects: (s) => { state.pump(); if (state.onPresent) state.onPresent(s || state.surface); },
    SDL_VideoModeOK: (_w, _h, bpp) => (bpp | 0) || 16,
    SDL_CreateRGBSurfaceFrom: (pixels, w, h, depth, pitch, r, g, b, a) =>
      makeSurface(w | 0, h | 0, depth | 0, { masks: [r >>> 0, g >>> 0, b >>> 0, a >>> 0], pixels, pitch: pitch | 0 }),
    SDL_GetRGB: (pixel, fmt, rp, gp, bp) => {
      if (G.get8(fmt + F_BITS) !== 8) {
        if (rp) G.set8(rp, component(fmt, 0, pixel)); if (gp) G.set8(gp, component(fmt, 1, pixel)); if (bp) G.set8(bp, component(fmt, 2, pixel));
        return;
      }
      const [r, g, b] = getRGB(formatAt(fmt), pixel >>> 0);
      if (rp) G.set8(rp, r); if (gp) G.set8(gp, g); if (bp) G.set8(bp, b);
    },
    SDL_GetRGBA: (pixel, fmt, rp, gp, bp, ap) => {
      api.SDL_GetRGB(pixel, fmt, rp, gp, bp);
      if (ap) G.set8(ap, G.get8(fmt + F_BITS) === 8 || !G.get32(fmt + F_RMASK + 12) ? 255 : component(fmt, 3, pixel));
    },

    /*
     * SDL_BlitSurface. The source rectangle is clipped to the source, the destination to its clip
     * rectangle, and `dstrect` is given back the rectangle actually drawn, as SDL does. Between two
     * surfaces of one format a row is a copy; otherwise each pixel goes through RGB -- an 8-bit
     * source through ITS palette, which is how a game's 8-bit screen becomes a 16-bit display.
     * A colour key (SDL_SetColorKey) is applied: its pixels are left alone.
     */
    SDL_UpperBlit: (src, srcrect, dst, dstrect) => {
      // SDL_CalculateBlit: under SDL_SRCALPHA a source WITH an alpha channel blends per pixel whatever
      // its per-surface alpha; one without blends by that alpha when it is below 255.
      const S = info(src), D = info(dst);
      const srcAlpha = (G.get32(src) & SDL_SRCALPHA) !== 0, perPixel = srcAlpha && S.masks[3] !== 0;
      const alpha = srcAlpha && !perPixel ? G.get8(G.get32(src + 4) + 36) : 255;
      let [sx, sy, w, h] = rectOf(srcrect, S.w, S.h);
      let [dx, dy] = dstrect ? rectOf(dstrect, 0, 0) : [0, 0];
      if (sx < 0) { w += sx; dx -= sx; sx = 0; }
      if (sy < 0) { h += sy; dy -= sy; sy = 0; }
      w = Math.min(w, S.w - sx); h = Math.min(h, S.h - sy);
      const [cx, cy, cw, ch] = D.clip;
      if (dx < cx) { w -= cx - dx; sx += cx - dx; dx = cx; }
      if (dy < cy) { h -= cy - dy; sy += cy - dy; dy = cy; }
      w = Math.min(w, cx + cw - dx); h = Math.min(h, cy + ch - dy);
      if (w < 0) w = 0; if (h < 0) h = 0;
      if (dstrect) { G.set16(dstrect, dx); G.set16(dstrect + 2, dy); G.set16(dstrect + 4, w); G.set16(dstrect + 6, h); }
      if (!w || !h) return 0;
      const same = S.bytes === D.bytes && (S.bits === 8 ? D.bits === 8 : S.masks.every((m, i) => m === D.masks[i]));
      // A colour-keyed source: a pixel equal to the key, its alpha bits aside, is not copied (SDL 1.2's
      // BlitNtoNKey, Blit1toNKey).
      const keyed = (G.get32(src) & SDL_SRCCOLORKEY) !== 0;
      const rgbMask = S.bits === 8 ? 0xff : ~(S.masks[3] ?? 0) >>> 0;
      const key = (G.get32(G.get32(src + 4) + 32) & rgbMask) >>> 0;
      const flat = G.flat;
      if (!same) withPalette(S, w * h);
      if (perPixel) { pixelAlphaRows(S, D, sx, sy, dx, dy, w, h); return 0; }
      if (alpha !== 255) { blendRows(S, D, sx, sy, dx, dy, w, h, alpha, keyed ? key : -1, rgbMask); return 0; }
      /*
       * A copy between formats, as SDL_CalculateBlitN picks it: onto 8 bits from a wider source, the
       * 3-3-2 pack looked up in MapNto1's table (Blit_RGB888_index8_map, BlitNto1); between two
       * surfaces that both have an alpha channel, the source's alpha copied as it is, not rescaled
       * (BlitNtoNCopyAlpha, and Blit4to4MaskAlpha when the RGB layouts agree); else the destination's
       * alpha set to the source's per-surface one (BlitNtoN), opaque but in a SDL_ConvertSurface.
       */
      const to332 = !same && D.bits === 8 && S.bits !== 8 ? ditherTable(D) : null;
      const copyAlpha = !same && !to332 && S.masks[3] && D.masks[3];
      const setAlpha = !same && !to332 && D.masks[3] ? ((G.get8(S.fmt + 36) >>> D.losses[3]) << D.shifts[3]) >>> 0 : 0;
      // Blit4to4MaskAlpha ORs the alpha onto the whole source word, its unused byte included.
      // Blit_RGB565_ARGB8888 and its three siblings: tables that spread 0..31 over 0..255 rounding down, the
      // green's two halves apart (one in each byte of the source), and always opaque.
      const from565 = setAlpha && !keyed && S.bytes === 2 && D.bytes === 4 && S.masks[0] === 0xf800 && S.masks[1] === 0x7e0 && S.masks[2] === 0x1f
        && [[16, 8, 0], [0, 8, 16], [24, 16, 8], [8, 16, 24]].some((l) => l.every((at, i) => D.masks[i] === (0xff << at) >>> 0));
      const orAlpha = setAlpha && !keyed && S.bytes === 4 && D.bytes === 4 && [0, 1, 2].every((i) => S.masks[i] === D.masks[i]);
      for (let y = 0; y < h; y++) {
        const sRow = S.pixels + (sy + y) * S.pitch + sx * S.bytes, dRow = D.pixels + (dy + y) * D.pitch + dx * D.bytes;
        if (same && !keyed) { G.move(dRow, sRow, w * S.bytes); continue; }
        const from = flat ?? bytesAt(sRow, w * S.bytes), fromAt = flat ? sRow : 0, toAt = flat ? dRow : 0;
        const to = flat ?? (keyed ? G.copyIn(dRow, w * D.bytes) : new Uint8Array(w * D.bytes));
        for (let x = 0; x < w; x++) {
          const p = getPixel(from, fromAt + x * S.bytes, S.bytes);
          if (keyed && ((p & rgbMask) >>> 0) === key) continue;
          // (keyed) BlitNtoNKey rebuilds the word from R, G and B: the byte no mask names becomes 0.
          if (same) { putPixel(to, toAt + x * D.bytes, D.bytes, S.bytes === 4 && !S.masks[3] ? (p & (S.masks[0] | S.masks[1] | S.masks[2])) >>> 0 : p); continue; }
          if (from565) {
            const g6 = (p >> 5) & 63;
            const r = ((p >> 11) * 255 / 31) | 0, g = (((g6 >> 3) * 2040 / 63) | 0) + (g6 & 7) * 4, b = ((p & 31) * 255 / 31) | 0;
            putPixel(to, toAt + x * D.bytes, 4, ((r << D.shifts[0]) | (g << D.shifts[1]) | (b << D.shifts[2]) | D.masks[3]) >>> 0);
            continue;
          }
          const [r, g, b] = toRGB(S, p);
          if (to332) { to[toAt + x] = to332[((r >> 5) << 5) | ((g >> 5) << 2) | (b >> 6)]; continue; }
          if (copyAlpha) {
            const a = (((p & S.masks[3]) >>> S.shifts[3]) << S.losses[3]) >>> 0;
            putPixel(to, toAt + x * D.bytes, D.bytes, ((fromRGB(D, r, g, b) & ~D.masks[3]) | ((a >>> D.losses[3]) << D.shifts[3])) >>> 0);
            continue;
          }
          putPixel(to, toAt + x * D.bytes, D.bytes, orAlpha ? (p | setAlpha) >>> 0
            : D.masks[3] ? ((fromRGB(D, r, g, b) & ~D.masks[3]) | setAlpha) >>> 0 : fromRGB(D, r, g, b));
        }
        if (!flat) G.copyOut(dRow, to);
      }
      return 0;
    },
    SDL_FillRect: (dst, rect, color) => {
      const D = info(dst);
      let [x, y, w, h] = rectOf(rect, D.w, D.h);
      const [cx, cy, cw, ch] = D.clip;
      const x0 = Math.max(x, cx), y0 = Math.max(y, cy);
      const x1 = Math.min(x + w, cx + cw), y1 = Math.min(y + h, cy + ch);
      if (x1 <= x0) return 0;
      const line = D.bytes === 1 ? null : new Uint8Array((x1 - x0) * D.bytes);
      if (line) for (let i = 0; i < line.length; i += D.bytes) putPixel(line, i, D.bytes, color >>> 0);
      for (let yy = y0; yy < y1; yy++) {
        const row = D.pixels + yy * D.pitch;
        if (D.bytes === 1) G.fill(row + x0, x1 - x0, color & 0xff);
        else G.copyOut(row + x0 * D.bytes, line);
      }
      return 0;
    },
    SDL_SaveBMP_RW: (_s, rw, freedst) => { if (freedst && rw) readRW(rw); state.setError('SDL_SaveBMP: no files are written here'); return -1; },
    SDL_RWclose: (rw) => { readRW(rw); return 0; },
    /*
     * SDL_LoadWAV_RW as SDL_wave.c has it for PCM (the ADPCM decoders are not here, and parseWav
     * names the encoding it refuses): the spec zeroed, then freq, format, channels and 4096 samples;
     * the samples in a block of the program's heap, which SDL_FreeWAV gives back.
     */
    SDL_LoadWAV_RW: (rw, freesrc, spec, bufp, lenp) => {
      let bytes = readRW(rw, !!freesrc);
      if (!bytes) { state.setError('Couldn\'t read the data source'); return 0; }
      // A caller may have read the "RIFF" already, to see what it had (SDL_mixer's Mix_LoadWAV_RW)
      if (bytes.length > 8 && String.fromCharCode(...bytes.subarray(4, 8)) === 'WAVE') { const whole = new Uint8Array(bytes.length + 4); whole.set([0x52, 0x49, 0x46, 0x46]); whole.set(bytes, 4); bytes = whole; }
      const wav = parseWav(bytes);
      if (wav.error) { state.setError(wav.error); return 0; }
      G.fill(spec, A_BYTES, 0);
      G.set32(spec + A_FREQ, wav.rate);
      G.set16(spec + A_FORMAT, wav.format);
      G.set8(spec + A_CHANNELS, wav.channels);
      G.set16(spec + A_SAMPLES, 4096);
      const p = M.rt.malloc(Math.max(wav.data.length, 1));
      G.copyOut(p, wav.data);
      G.set32(bufp, p);
      G.set32(lenp, wav.data.length);
      return spec;
    },
    SDL_FreeWAV: (p) => { M.rt.free(p); },
    SDL_WM_GrabInput: (mode) => { if ((mode | 0) >= 0) state.grab = mode | 0; return state.grab ?? 0; },

    // ---- the periodic timer: fired by pump(), at the points where the program yields to SDL ----
    SDL_SetTimer: (interval, cb) => {
      state.timer = cb && interval ? { cb, interval: interval >>> 0, next: state.clock.now() + (interval >>> 0) } : null;
      return 0;
    },
    // The newer interface: any number, each with its parameter, fired at the same points. An ID is
    // a small number the guest only hands back.
    SDL_AddTimer: (interval, cb, param) => {
      if (!cb) return 0;
      const id = (state.nextTimerId = (state.nextTimerId ?? 0) + 1);
      (state.timers ??= []).push({ id, cb, param, interval: interval >>> 0, next: state.clock.now() + (interval >>> 0) });
      return id;
    },
    SDL_RemoveTimer: (id) => {
      const i = (state.timers ?? []).findIndex((t) => t.id === id);
      if (i < 0) return 0;
      state.timers.splice(i, 1);
      return 1;
    },

    // ---- the CD-ROM: no drive -------------------------------------------------------------
    SDL_CDNumDrives: () => 0,
    SDL_CDName: () => 0,
    SDL_CDOpen: () => { state.setError('No CD-ROM drive here'); return 0; },
    SDL_CDStatus: () => CD_ERROR,
    SDL_CDPlayTracks: () => -1, SDL_CDPlay: () => -1, SDL_CDPause: () => -1, SDL_CDResume: () => -1,
    SDL_CDStop: () => -1, SDL_CDEject: () => -1,
    SDL_CDClose: () => 0,

    // ---- input -----------------------------------------------------------------------------
    SDL_EnableUNICODE: () => 0,
    SDL_EnableKeyRepeat: () => 0,
    SDL_GetModState: () => state.mods,
    SDL_SetModState: (mods) => { state.mods = mods & 0xffff; },
    /* SDL 1.2.15, the version the headers here declare. */
    SDL_Linked_Version: () => {
      if (!state.linkedVersion) { state.linkedVersion = M.rt.malloc(3); G.copyOut(state.linkedVersion, Uint8Array.of(1, 2, 15)); }
      return state.linkedVersion;
    },
    /* (SDL_Rect **)-1: any size, as SDL answers for a window; the page has no list of display modes to offer. */
    SDL_ListModes: () => -1,
    // SDL 1.2's key state array, one byte per SDLKey up to SDLK_LAST, kept as the events go by.
    SDL_GetKeyState: (numkeys) => {
      if (!state.keyArray) { state.keyArray = M.rt.malloc(SDLK_LAST); G.fill(state.keyArray, SDLK_LAST, 0); }
      if (numkeys) G.set32(numkeys, SDLK_LAST);
      return state.keyArray;
    },
    // SDL 1.2's key names (SDL_keyboard.c): a printable key is its character; the rest by name.
    SDL_GetKeyName: (key) => {
      key |= 0;
      const named = { 8: 'backspace', 9: 'tab', 12: 'clear', 13: 'return', 19: 'pause', 27: 'escape', 32: 'space', 127: 'delete',
        266: '[.]', 267: '[/]', 268: '[*]', 269: '[-]', 270: '[+]', 271: 'enter', 272: 'equals',
        273: 'up', 274: 'down', 275: 'right', 276: 'left', 277: 'insert', 278: 'home', 279: 'end', 280: 'page up', 281: 'page down',
        300: 'numlock', 301: 'caps lock', 302: 'scroll lock', 303: 'right shift', 304: 'left shift', 305: 'right ctrl', 306: 'left ctrl',
        307: 'right alt', 308: 'left alt', 309: 'right meta', 310: 'left meta', 311: 'left super', 312: 'right super', 313: 'alt gr', 314: 'compose' };
      const name = named[key] ?? (key > 32 && key < 127 ? String.fromCharCode(key) : key >= 256 && key <= 265 ? `[${key - 256}]`
        : key >= 282 && key <= 296 ? `f${key - 281}` : 'unknown key');
      return (state.keyNames ??= new Map()).get(name) ?? (state.keyNames.set(name, G.string(name)), state.keyNames.get(name));
    },
    SDL_GetMouseState: (xp, yp) => {
      if (xp) G.set32(xp, pointer.x);
      if (yp) G.set32(yp, pointer.y);
      return pointer.buttons;
    },
    SDL_WarpMouse: (x, y) => { if (state.mouse?.warp) state.mouse.warp(x & 0xffff, y & 0xffff); },
    /* The motion since the last call, which the call then forgets. */
    SDL_GetRelativeMouseState: (xp, yp) => {
      if (xp) G.set32(xp, pointer.dx);
      if (yp) G.set32(yp, pointer.dy);
      pointer.dx = 0; pointer.dy = 0;
      return pointer.buttons;
    },
    /* SDL_PumpEvents: the work a poll does before it looks at the queue. */
    SDL_PumpEvents: () => { state.pump(); gatherMouse(); },
    /* The page has the input focus and is shown: mouse focus, input focus and active, as SDL reports it. */
    SDL_GetAppState: () => SDL_APPMOUSEFOCUS | SDL_APPINPUTFOCUS | SDL_APPACTIVE,
    /*
     * Cursors: the page draws none of its own, so a cursor is only the block SDL_CreateCursor lays
     * out (its area's size and hot spot; the bitmaps are the program's), and SDL_GetCursor answers
     * the default one SDL makes at start-up. Which one is set is remembered, nothing more.
     */
    SDL_CreateCursor: (data, mask, w, h, hotX, hotY) => {
      if ((w | 0) % 8) { state.setError('Cursor width must be a multiple of 8'); return 0; }
      const c = M.rt.malloc(CURSOR_SIZE);
      G.fill(c, CURSOR_SIZE, 0);
      G.set16(c + 4, w & 0xffff); G.set16(c + 6, h & 0xffff);
      G.set16(c + 8, hotX); G.set16(c + 10, hotY);
      G.set32(c + 12, data >>> 0); G.set32(c + 16, mask >>> 0);
      return c;
    },
    SDL_GetCursor: () => (state.cursor ||= (state.defaultCursor ||= api.SDL_CreateCursor(0, 0, 16, 16, 0, 0))),
    SDL_SetCursor: (c) => { if (c) state.cursor = c; },
    SDL_FreeCursor: (c) => {
      if (!c || c === state.defaultCursor) return;
      if (c === state.cursor) state.cursor = state.defaultCursor;
      M.rt.free(c);
    },

    /*
     * One host key event becomes one SDL 1.2 event. `extended` is what tells SDLK_UP from SDLK_KP8,
     * which share scan code 72 -- the game binds the arrows and the keypad to different players, so
     * losing that flag would silently merge two players' controls.
     */
    /* SDL_PushEvent: onto the end of the one queue, as its bytes; 0 for success, as SDL 1.2 has it. */
    SDL_PushEvent: (ev) => { queue.push({ type: G.get8(ev), raw: G.copyIn(ev, E_SIZE) }); return 0; },
    /*
     * The filter sees each event the window system makes, not those the program pushed, and a zero drops it
     * (SDL_events.c). Here it sees them as the program takes them, not as they arrive.
     */
    SDL_SetEventFilter: (fn) => { state.filter = fn; },
    SDL_GetEventFilter: () => state.filter ?? 0,
    /* Whether events of a type (0xFF: any) are made at all; a new state empties the queue. */
    SDL_EventState: (type, to) => {
      const k = kept(), bits = (type & 0xff) === 0xff ? ~0 : 1 << type, was = k.wanted & bits ? 1 : 0;
      if (bits !== ~0 && to !== 0 && to !== 1) return was;
      k.wanted = to === 1 ? k.wanted | bits : k.wanted & ~bits;
      while (api.SDL_PollEvent(0)) api.SDL_PollEvent(k.bitbucket ||= M.rt.malloc(E_SIZE));
      return was;
    },
    /* SDL_events.c: looked for again every 10 ms */
    SDL_WaitEvent: (ev) => { while (!api.SDL_PollEvent(ev)) api.SDL_Delay(10); return 1; },
    SDL_PollEvent: (ev) => {
      const { wanted } = kept();
      if (!state.filter && (wanted & INPUT_EVENTS) === INPUT_EVENTS) return nextEvent(ev);
      for (;;) {
        gatherMouse();
        if (queue[0]?.raw) return nextEvent(ev);
        const at = M.rt.malloc(E_SIZE);
        try {
          if (!nextEvent(at)) return 0;
          if (!((wanted >>> G.get8(at)) & 1) || (state.filter && !M.icall(state.filter, [at]))) continue;
          const raw = G.copyIn(at, E_SIZE);
          if (ev) G.copyOut(ev, raw); else queue.unshift({ type: raw[0], raw });
          return 1;
        } finally { M.rt.free(at); }
      }
    },

    // ---- joysticks: none, answered honestly rather than left undefined ----------------------
    SDL_NumJoysticks: () => 0,
    SDL_JoystickOpen: () => 0,
    SDL_JoystickClose: () => 0,
    SDL_JoystickGetAxis: () => 0,
    SDL_JoystickGetButton: () => 0,
    SDL_JoystickName: () => { void state.error; return kept().noError; },
    SDL_JoystickNumAxes: () => 0, SDL_JoystickNumBalls: () => 0, SDL_JoystickNumHats: () => 0, SDL_JoystickNumButtons: () => 0,
    SDL_JoystickGetHat: () => 0,
    SDL_JoystickOpened: () => 0, SDL_JoystickIndex: () => -1, SDL_JoystickGetBall: () => -1,
    SDL_JoystickUpdate: () => {},
    // SDL_QUERY (-1) asks; anything else is the new state, which SDL answers back.
    SDL_JoystickEventState: (st) => ((st | 0) === -1 ? (state.joyEvents ?? 0) : (state.joyEvents = st | 0)),

    /*
     * SDL_PeepEvents over the one queue that can be looked into without being consumed, the mouse's.
     * The keyboard arrives one event at a time (state.keyboard.next) and there are no window events
     * (SDL_ACTIVEEVENT, which DOSBox peeks for): those never match. SDL_ADDEVENT is refused.
     */
    SDL_PeepEvents: (evs, n, action, mask) => {
      gatherMouse();
      if ((action | 0) === 0) { state.setError('SDL_PeepEvents: adding events is not supported'); return -1; }
      let got = 0;
      for (let i = 0; i < queue.length && got < (n | 0);) {
        const m = queue[i];
        if (!(((1 << m.type) >>> 0) & (mask >>> 0))) { i++; continue; }
        const ev = evs + got * E_SIZE;
        G.fill(ev, E_SIZE, 0);
        G.set8(ev + E_TYPE, m.type);
        if (m.type === SDL_MOUSEMOTION) {
          G.set8(ev + E_MOTION_STATE, m.held);
          G.set16(ev + E_MOTION_X, m.x); G.set16(ev + E_MOTION_Y, m.y);
          G.set16(ev + E_MOTION_XREL, m.xrel); G.set16(ev + E_MOTION_YREL, m.yrel);
        } else {
          G.set8(ev + E_BTN_BUTTON, m.button);
          G.set8(ev + E_BTN_STATE, m.type === SDL_MOUSEBUTTONDOWN ? SDL_PRESSED : SDL_RELEASED);
          G.set16(ev + E_BTN_X, m.x); G.set16(ev + E_BTN_Y, m.y);
        }
        got++;
        if ((action | 0) === 2) queue.splice(i, 1); else i++;
      }
      return got;
    },

    // SDL_SetPalette: the logical and the physical palette are one here, as on a display without a
    // separate hardware one, so both flags do what SDL_SetColors does.
    SDL_SetPalette: (s, _flags, colors, first, n) => api.SDL_SetColors(s, colors, first, n),

    /*
     * SDL_GetVideoInfo: no hardware surfaces or blits, the desktop's size (the display's, or the
     * window's once a mode is set; 640 x 480 before either), a 32-bit format.
     */
    SDL_GetVideoInfo: () => {
      if (!state.videoInfo) {
        state.videoInfo = M.rt.malloc(20);
        G.fill(state.videoInfo, 20, 0);
        state.videoInfoFormat = surfaceFormat(makeSurface(1, 1, 32));
      }
      const vi = state.videoInfo;
      G.set32(vi + 4, 0);
      G.set32(vi + 8, state.videoInfoFormat);
      G.set32(vi + 12, state.desktop?.w ?? (state.surface ? G.gets32(state.surface + S_W) : 640));
      G.set32(vi + 16, state.desktop?.h ?? (state.surface ? G.gets32(state.surface + S_H) : 480));
      return vi;
    },
    SDL_VideoDriverName: (buf, max) => { const t = 'prism'; if (!buf || (max | 0) <= 0) return 0; const k = Math.min(t.length, (max | 0) - 1); for (let i = 0; i < k; i++) G.set8(buf + i, t.charCodeAt(i)); G.set8(buf + k, 0); return buf; },
    SDL_AudioDriverName: (buf, max) => api.SDL_VideoDriverName(buf, max),
    SDL_GL_LoadLibrary: () => 0,

    // YUV overlays: none here. DOSBox's output=overlay then falls back to a surface, as on a display without them.
    SDL_CreateYUVOverlay: () => { state.setError('SDL_CreateYUVOverlay: no YUV overlays'); return 0; },
    SDL_LockYUVOverlay: () => -1, SDL_UnlockYUVOverlay: () => {}, SDL_DisplayYUVOverlay: () => -1, SDL_FreeYUVOverlay: () => {},
    SDL_QuitSubSystem: (flags) => { kept().initialized &= ~flags; },

    /*
     * ---- audio ----------------------------------------------------------------------------
     * There is no audio thread, but the callback runs at the safepoints of the program's loops (M.sp_ below),
     * in the middle of what the lock guards: SDL_mixer opening a tune while it mixes one had the decoder
     * called half way through. Held, the lock puts the sound off (pumpAll).
     */
    SDL_LockAudio: () => { if (state.audioOpen) state.audioLocks++; },
    SDL_UnlockAudio: () => { if (state.audioLocks) state.audioLocks--; },
    /*
     * Mutexes, for the same reason and with the same answer as the audio lock: the threads they
     * keep apart are not here. A mutex is a guest block, so it is non-NULL and its own; taking one
     * always succeeds.
     */
    /*
     * Threads are not emulated: SDL_CreateThread fails and says so (Cube's server browser starts
     * resolver threads when its menu opens, and finds no server). Semaphores are counters, exact in
     * one thread -- except a wait on zero, which would block forever and fails instead.
     */
    SDL_CreateThread: () => { state.setError('SDL_CreateThread: threads are not emulated here'); return 0; },
    SDL_WaitThread: (_t, status) => { if (status) G.set32(status, 0); },
    SDL_KillThread: () => {},
    SDL_ThreadID: () => 1,
    SDL_CreateSemaphore: (initial) => { const s = M.rt.malloc(4); G.set32(s, initial >>> 0); return s; },
    SDL_DestroySemaphore: (s) => { if (s) M.rt.free(s); },
    SDL_SemValue: (s) => (s ? G.get32(s) : 0),
    SDL_SemPost: (s) => { if (!s) return -1; G.set32(s, (G.get32(s) + 1) >>> 0); return 0; },
    SDL_SemTryWait: (s) => {
      if (!s) return -1;
      const v = G.get32(s);
      if (!v) return SDL_MUTEX_TIMEDOUT;
      G.set32(s, v - 1);
      return 0;
    },
    // SDL_CondWaitTimeout's reasoning: only a callback could post, so the wait runs them, a millisecond at a time.
    SDL_SemWaitTimeout: (s, ms) => {
      if (!s) return -1;
      if ((ms >>> 0) === 0xffffffff) return api.SDL_SemWait(s);      // SDL_MUTEX_MAXWAIT
      for (let left = ms >>> 0; !G.get32(s) && left > 0; left--) { state.clock.delay(1); state.pump(); }
      return api.SDL_SemTryWait(s);
    },
    SDL_SemWait: (s) => {
      if (!s) return -1;
      const v = G.get32(s);
      if (!v) { state.setError('SDL_SemWait: would wait forever with no other thread'); return -1; }
      G.set32(s, v - 1);
      return 0;
    },
    /*
     * Condition variables, for a program that waits on its audio callback (Chocolate Doom's
     * OPL_Delay waits for the OPL timer, which opl_sdl.c runs from the mixing callback). The only
     * party that could signal is that callback, so a wait gives it a millisecond -- SDL_Delay(1),
     * which pumps the audio -- and returns: a spurious wake-up, which every caller of a condition
     * variable already loops on.
     */
    SDL_CreateCond: () => M.rt.malloc(4),
    SDL_DestroyCond: (c) => { if (c) M.rt.free(c); },
    SDL_CondSignal: () => 0,
    SDL_CondBroadcast: () => 0,
    SDL_CondWait: () => { state.clock.delay(1); state.pump(); return 0; },
    SDL_CondWaitTimeout: (_c, _m, ms) => { state.clock.delay(Math.min(ms >>> 0, 1)); state.pump(); return SDL_MUTEX_TIMEDOUT; },
    /*
     * SDL_net, its UDP half: no network reaches the page, so the library starts and every socket
     * fails to open -- what a game sees on a host with no route, and copes with (Chocolate Doom
     * plays alone over its loopback module). Packets are real: they are only memory.
     */
    SDLNet_Init: () => 0,
    SDLNet_Quit: () => {},
    SDLNet_ResolveHost: (addr, host, port) => {
      if (addr) { G.set32(addr, host ? 0xffffffff : 0); G.set16(addr + 4, ((port & 0xff) << 8) | ((port >> 8) & 0xff)); }
      if (!host) return 0;
      state.setError('Couldn\'t resolve host: no network here');
      return -1;
    },
    SDLNet_AllocPacket: (size) => {
      const p = M.rt.malloc(UDP_PACKET_SIZE);
      if (!p) return 0;
      const data = M.rt.malloc(size | 0);
      if (!data) { M.rt.free(p); state.setError('Out of memory'); return 0; }
      G.fill(p, UDP_PACKET_SIZE, 0);
      G.set32(p + 4, data); G.set32(p + 12, size | 0);
      return p;
    },
    SDLNet_FreePacket: (p) => { if (p) { M.rt.free(G.get32(p + 4)); M.rt.free(p); } },
    SDLNet_UDP_Open: () => { state.setError('Couldn\'t create socket: no network here'); return 0; },
    SDLNet_UDP_Send: () => 0,
    SDLNet_UDP_Recv: () => -1,
    SDLNet_UDP_Close: () => {},
    SDL_CreateMutex: () => M.rt.malloc(4),
    SDL_DestroyMutex: (m) => { if (m) M.rt.free(m); },
    SDL_mutexP: () => 0,
    SDL_mutexV: () => 0,
    /*
     * SDL_OpenAudio's callback is called with (userdata, stream, len) for every buffer -- the very
     * shape of SDL_mixer's post-mix hook, so the device is the mixer's with no channels playing and
     * the callback as its hook: one pump, one clock, one path to the page's audio. The device opens
     * PAUSED, as SDL's does, until SDL_PauseAudio(0).
     */
    SDL_OpenAudio: (desired, obtained) => {
      const format = G.get16(desired + A_FORMAT), nch = G.get8(desired + A_CHANNELS);
      if (format !== AUDIO_U8 && format !== AUDIO_S16LSB) { state.setError(`Unsupported audio format 0x${format.toString(16)}`); return -1; }
      if (nch !== 1 && nch !== 2) { state.setError(`Unsupported number of audio channels: ${nch}`); return -1; }
      const frames = Math.max(G.get16(desired + A_SAMPLES), 1);
      state.freq = G.gets32(desired + A_FREQ) || 22050; state.format = format; state.outChannels = nch; state.chunkFrames = frames;
      state.mixBytes = frames * nch * (format === AUDIO_U8 ? 1 : 2);
      state.mixBuf = M.rt.malloc(state.mixBytes);
      state.postMix = G.get32(desired + A_CALLBACK);
      state.mixerDevice = false;           // the program's own callback: no SDL_mixer between
      state.postMixArg = G.get32(desired + A_USERDATA);
      state.channels = null;
      state.audioOpen = false;
      G.set8(desired + A_SILENCE, format === AUDIO_U8 ? 0x80 : 0);
      G.set32(desired + A_SIZE, state.mixBytes);
      if (obtained) G.move(obtained, desired, A_BYTES);
      return 0;
    },
    SDL_PauseAudio: (on) => {
      // SDL_mixer's device: Mix_OpenAudio already unpaused it (it calls SDL_PauseAudio(0) itself), and
      // a program may pause and unpause it again -- Chocolate Doom's OPL music calls
      // SDL_PauseAudio(0) after opening it. Pausing stops the buffers; it does not close the device,
      // whose spec Mix_QuerySpec still reports.
      if (state.mixerDevice && state.audioOpen) {
        const paused = (on | 0) !== 0;
        if (paused === !!state.devicePaused) return 0;
        state.devicePaused = paused;
        if (!paused) { state.mixT0 = state.clock.now(); state.buffersMixed = 0; }
        return 0;
      }
      const run = !(on | 0) && !!state.mixBuf && !!state.postMix;
      if (run && !state.audioOpen) { state.audioOpen = true; state.mixT0 = state.clock.now(); state.buffersMixed = 0; }
      else if (!run && state.audioOpen) state.audioOpen = false;
      else return 0;
      if (state.onAudioOpen) state.onAudioOpen(state);
      return 0;
    },
    // STOPPED 0, PLAYING 1, PAUSED 2
    SDL_GetAudioStatus: () => (state.mixerDevice && state.audioOpen ? (state.devicePaused ? 2 : 1) : state.audioOpen ? 1 : state.postMix && !state.mixerDevice ? 2 : 0),
    SDL_CloseAudio: () => {
      if (state.audioOpen && state.onAudioOpen) { state.audioOpen = false; state.onAudioOpen(state); }
      state.audioOpen = false; state.postMix = 0;
      return 0;
    },

    ...mixerApi(M, state, { readRW }),
    ...audioCvtApi(M, state.setError),
  };

  // The mixer's pump (installed by mixerApi above), then the timer: both are what SDL's threads
  // would have done by now, done where the program next yields.
  // NOT RE-ENTERED: SDL runs these on threads of its own, so a callback that asks for the time (and
  // ScummVM's timer handler does) never finds itself called again from inside. Here that question
  // is a pump point, and without this guard it recursed until the stack ran out.
  const mixerPump = state.pump;
  let pumping = false;
  state.pump = () => {
    if (pumping) return;
    pumping = true;
    try { pumpAll(); } finally { pumping = false; }
  };
  const pumpAll = () => {
    if (state.audioOpen && M.spBudget > AUDIO_EDGES) M.spBudget = AUDIO_EDGES;
    if (!state.audioLocks) mixerPump();
    // SDL_AddTimer's timers, each as SDL_SetTimer's below, its parameter passed; removed by
    // SDL_RemoveTimer or by returning 0.
    for (const t of [...(state.timers ?? [])]) {
      const now = state.clock.now();
      for (let n = 0; state.timers.includes(t) && now >= t.next && n < 64; n++) {
        const again = M.icall(t.cb, [t.interval, t.param]) >>> 0;
        if (!again) { const i = state.timers.indexOf(t); if (i >= 0) state.timers.splice(i, 1); break; }
        t.interval = again; t.next += again;
      }
      if (state.timers.includes(t) && now >= t.next) t.next = now + t.interval;
    }
    const t = state.timer;
    if (!t) return;
    const now = state.clock.now();
    for (let n = 0; state.timer === t && now >= t.next && n < 64; n++) {
      const again = M.icall(t.cb, [t.interval]) >>> 0;
      if (!again) { if (state.timer === t) state.timer = null; break; }
      t.interval = again; t.next += again;
    }
    // A program that stalled longer than 64 periods catches up from now, not from the past.
    if (state.timer === t && now >= t.next) t.next = now + t.interval;
  };

  /*
   * AND AT THE SAFEPOINTS THEMSELVES, once a device is open: a program may wait for its sound in a
   * loop that yields to nothing. Chocolate Duke3D's newgame() spins on
   * `while(Sound[globalskillsound].lock>=200);` until the mixer's callback, on SDL's audio thread,
   * says the skill sound has ended -- with no call in the loop, so the pump points above never come.
   * A loop's back edge is the one thing such a wait has; with the budget lowered while audio is
   * open (pumpAll), the audio thread's work is done every AUDIO_EDGES of them. Nothing here without
   * a build that has safepoints, where M.sp_ is never called.
   */
  // From the moment a device opens, not from the program's next call into SDL: a wait may come first.
  for (const name of ['Mix_OpenAudio', 'SDL_OpenAudio']) {
    const open = api[name];
    if (open) api[name] = (...a) => { state.audioLocks = 0; const r = open(...a); if (state.audioOpen && M.spBudget > AUDIO_EDGES) M.spBudget = AUDIO_EDGES; return r; };
  }
  const sp = M.sp_;
  M.sp_ = (...a) => {
    sp(...a);
    if (!state.audioOpen) return;
    state.pump();
    if (M.spBudget > AUDIO_EDGES) M.spBudget = AUDIO_EDGES;
  };

  /*
   * A HOST WITH THREADS (MIRAGE-LINUX): `threads(api, state, G)` gives the functions it answers itself, by
   * name, in place of these -- the audio device and its loop, the timers, the threads, the waits (SDL_Delay,
   * SDL_WaitEvent, the semaphores, mutexes and conditions), the clock, the swap's pacing. Each is called with the
   * program's arguments and what it returns is the call's result, a restart token included. `api` is what it
   * may call here (SDL_PollEvent inside SDL_WaitEvent). A name SDL has not is an entry point of the host's
   * own, which its thread loops trap into: added, and listed in M.sdl.hostEntries.
   */
  const own = threads ? threads({ ...api }, state, G) : {};
  const hostEntries = Object.keys(own).filter((n) => !(n in api));
  Object.assign(M.rt, api, own);
  // Reachable as M.sdl, the way the DAC is M.dac: a harness that wants the display or the palette
  // has nowhere else to ask.
  M.sdl = { state, pumpAudio, surfacePixels, hostEntries };
  return M.sdl;
}

/**
 * The signatures, which decide what a call's result is worth to the emitter. Every entry carries a
 * `ret` -- src/compile.js refuses one that does not, because a call with no result type makes its
 * CALLER unemittable and points the blame at the wrong function.
 */
export function sdl12Builtins(T) {
  const V = T.VOID, I = T.INT, U = T.UINT, P = T.ptr(T.CHAR), S = T.SHORT, B = T.UCHAR, F = T.FLOAT;
  const f = (ret, ...params) => ({ ret, params });
  return {
    SDL_Init: f(I, U),
    SDL_InitSubSystem: f(I, U), SDL_WasInit: f(U, U), SDL_EventState: f(T.UCHAR, T.UCHAR, I),
    SDL_Quit: f(V),
    SDL_GetError: f(P), SDL_ClearError: f(V),
    SDL_Delay: f(V, U),
    SDL_GetTicks: f(U),
    SDL_SetError: { ret: V, params: [P], variadic: true },
    SDL_Error: f(V, I), ...Object.fromEntries(CPU_ASKED.map((n) => [n, f(I)])),
    SDL_RWFromFile: f(P, P, P), SDL_LoadWAV_RW: f(P, P, I, P, P, P), SDL_FreeWAV: f(V, P), SDL_RWFromMem: f(P, P, I), SDL_LoadBMP_RW: f(P, P, I), prism_RW_bytes: f(P, P, P, I), prism_IMG_LoadPNG: f(P, P, I),

    SDL_SetVideoMode: f(P, I, I, I, U),
    SDL_GetVideoSurface: f(P),
    SDL_CreateRGBSurface: f(P, U, I, I, I, U, U, U, U),
    SDL_FreeSurface: f(V, P),
    SDL_LockSurface: f(I, P),
    SDL_UnlockSurface: f(V, P),
    SDL_GL_SetAttribute: f(I, I, I), SDL_GL_GetAttribute: f(I, I, P), SDL_ConvertSurface: f(P, P, P, U), SDL_GetKeyName: f(P, I),
    SDL_GL_GetProcAddress: f(P, P),
    SDL_GL_SwapBuffers: f(V),
    SDL_Flip: f(I, P),
    SDL_UpdateRect: f(V, P, I, I, U, U),
    SDL_UpdateRects: f(V, P, I, P),
    SDL_VideoModeOK: f(I, I, I, I, U),
    SDL_CreateRGBSurfaceFrom: f(P, P, I, I, I, I, U, U, U, U),
    SDL_GetRGB: f(V, U, P, P, P, P),
    SDL_GetRGBA: f(V, U, P, P, P, P, P),
    SDL_UpperBlit: f(I, P, P, P, P),
    SDL_FillRect: f(I, P, P, U),
    SDL_SaveBMP_RW: f(I, P, P, I),
    SDL_RWclose: f(I, P),
    SDL_WM_GrabInput: f(I, I),
    SDL_SetTimer: f(I, U, P), SDL_AddTimer: f(P, U, P, P), SDL_RemoveTimer: f(I, P),
    SDL_SetAlpha: f(I, P, U, B), SDL_WM_IconifyWindow: f(I), SDL_GetWMInfo: f(I, P), SDL_SetGamma: f(I, F, F, F),
    SDL_CDNumDrives: f(I), SDL_CDName: f(P, I), SDL_CDOpen: f(P, I), SDL_CDStatus: f(I, P),
    SDL_CDPlayTracks: f(I, P, I, I, I, I), SDL_CDPlay: f(I, P, I, I), SDL_CDPause: f(I, P), SDL_CDResume: f(I, P),
    SDL_CDStop: f(I, P), SDL_CDEject: f(I, P), SDL_CDClose: f(V, P),
    SDL_OpenAudio: f(I, P, P), SDL_MixAudio: f(V, P, P, U, I),
    SDL_CreateMutex: f(P), SDL_DestroyMutex: f(V, P), SDL_mutexP: f(I, P), SDL_mutexV: f(I, P),
    SDL_CreateThread: f(P, P, P), SDL_WaitThread: f(V, P, P), SDL_KillThread: f(V, P), SDL_ThreadID: f(U),
    SDL_CreateSemaphore: f(P, U), SDL_DestroySemaphore: f(V, P), SDL_SemValue: f(U, P), SDL_SemPost: f(I, P), SDL_SemTryWait: f(I, P), SDL_SemWait: f(I, P), SDL_SemWaitTimeout: f(I, P, U),
    SDL_JoystickName: f(P, I),
    SDL_SetColors: f(I, P, P, I, I),
    SDL_SetColorKey: f(I, P, U, U),
    SDL_MapRGB: f(U, P, B, B, B),
    SDL_MapRGBA: f(U, P, B, B, B, B),
    SDL_ShowCursor: f(I, I),
    SDL_WM_SetCaption: f(V, P, P), SDL_WM_GetCaption: f(V, P, P), SDL_SetGammaRamp: f(I, P, P, P), SDL_GetGammaRamp: f(I, P, P, P),
    SDL_DisplayFormat: f(P, P), SDL_DisplayFormatAlpha: f(P, P), SDL_SetClipRect: f(I, P, P), SDL_GetClipRect: f(V, P, P),
    SDL_JoystickOpened: f(I, I), SDL_JoystickIndex: f(I, P), SDL_JoystickGetBall: f(I, P, I, P, P), SDL_GetAudioStatus: f(I),
    SDL_WM_SetIcon: f(V, P, P),
    SDL_WM_ToggleFullScreen: f(I, P),

    SDL_PollEvent: f(I, P), SDL_PushEvent: f(I, P), SDL_SetEventFilter: f(V, P), SDL_GetEventFilter: f(P),
    SDL_WaitEvent: f(I, P),
    SDL_EnableUNICODE: f(I, I),
    SDL_EnableKeyRepeat: f(I, I, I),
    SDL_GetModState: f(I), SDL_SetModState: f(V, I), SDL_GetKeyState: f(P, P),
    SDL_Linked_Version: f(P), SDL_ListModes: f(P, P, U),
    SDL_GetMouseState: f(B, P, P), SDL_GetRelativeMouseState: f(B, P, P), SDL_PumpEvents: f(V), SDL_GetAppState: f(B),
    SDL_CreateCursor: f(P, P, P, I, I, I, I), SDL_GetCursor: f(P), SDL_SetCursor: f(V, P), SDL_FreeCursor: f(V, P),
    SDL_CreateCond: f(P), SDL_DestroyCond: f(V, P), SDL_CondSignal: f(I, P), SDL_CondBroadcast: f(I, P),
    SDL_CondWait: f(I, P, P), SDL_CondWaitTimeout: f(I, P, P, U),
    SDLNet_Init: f(I), SDLNet_Quit: f(V), SDLNet_ResolveHost: f(I, P, P, T.USHORT), SDLNet_AllocPacket: f(P, I),
    SDLNet_FreePacket: f(V, P), SDLNet_UDP_Open: f(P, T.USHORT), SDLNet_UDP_Send: f(I, P, I, P), SDLNet_UDP_Recv: f(I, P, P),
    SDLNet_UDP_Close: f(V, P),
    SDL_BuildAudioCVT: f(I, P, T.USHORT, B, I, T.USHORT, B, I), SDL_ConvertAudio: f(I, P),
    SDL_WarpMouse: f(V, T.USHORT, T.USHORT),

    SDL_NumJoysticks: f(I),
    SDL_JoystickOpen: f(P, I),
    SDL_JoystickClose: f(V, P),
    SDL_JoystickGetAxis: f(S, P, I),
    SDL_JoystickGetButton: f(B, P, I),
    SDL_JoystickNumAxes: f(I, P), SDL_JoystickNumBalls: f(I, P), SDL_JoystickNumHats: f(I, P), SDL_JoystickNumButtons: f(I, P),
    SDL_JoystickGetHat: f(B, P, I), SDL_JoystickUpdate: f(V), SDL_JoystickEventState: f(I, I),
    SDL_PeepEvents: f(I, P, I, I, U), SDL_SetPalette: f(I, P, I, P, I, I),
    SDL_GetVideoInfo: f(P), SDL_VideoDriverName: f(P, P, I), SDL_AudioDriverName: f(P, P, I), SDL_GL_LoadLibrary: f(I, P),
    SDL_CreateYUVOverlay: f(P, I, I, U, P), SDL_LockYUVOverlay: f(I, P), SDL_UnlockYUVOverlay: f(V, P),
    SDL_DisplayYUVOverlay: f(I, P, P), SDL_FreeYUVOverlay: f(V, P), SDL_QuitSubSystem: f(V, U),

    SDL_LockAudio: f(V),
    SDL_UnlockAudio: f(V),
    SDL_PauseAudio: f(V, I),
    SDL_CloseAudio: f(V),

    ...mixerBuiltins(T),
  };
}
