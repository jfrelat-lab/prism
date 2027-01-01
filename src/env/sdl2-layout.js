// sdl2-layout.js — where SDL 2's structures put their fields, for an i386 program and for an x86-64 one.
//
// SDL2_I386 is what src/env/headers-sdl2.js declares and what SDL 2.30's own headers give an i386 gcc;
// SDL2_LP64 is what they give an amd64 gcc (pointers 8 bytes). tools/gate-sdl2-abi.mjs compiles offsetof
// and sizeof of every entry with both, against SDL 2.30.12's headers, and fails on any difference, a
// pointer field's width included (POINTERS). The events carry no pointer a module writes, so the two
// tables give them the same offsets; the gate holds that too.
//
// A module takes the table of its guest (`sdl2Layout(G)`, by `G.layout`) and reads or writes a pointer
// field with `ptrs(G, L)`: 4 bytes on i386, 8 on LP64, an address being a Number either way.

const EVENTS = {
  event: { sizeof: 56 },
  key: { type: 0, timestamp: 4, windowID: 8, state: 12, repeat: 13, 'keysym.scancode': 16, 'keysym.sym': 20, 'keysym.mod': 24 },
  motion: { type: 0, timestamp: 4, windowID: 8, which: 12, state: 16, x: 20, y: 24, xrel: 28, yrel: 32 },
  button: { type: 0, timestamp: 4, windowID: 8, which: 12, button: 16, state: 17, clicks: 18, x: 20, y: 24 },
  text: { type: 0, timestamp: 4, windowID: 8, text: 12 },
  rect: { x: 0, y: 4, w: 8, h: 12, sizeof: 16 },
};

export const SDL2_I386 = {
  ptr: 4,
  surface: { flags: 0, format: 4, w: 8, h: 12, pitch: 16, pixels: 20, userdata: 24, locked: 28, list_blitmap: 32, clip_rect: 36, map: 52, refcount: 56, sizeof: 60 },
  format: { format: 0, palette: 4, BitsPerPixel: 8, BytesPerPixel: 9, Rmask: 12, Gmask: 16, Bmask: 20, Amask: 24, Rloss: 28, Rshift: 32, refcount: 36, next: 40, sizeof: 44 },
  palette: { ncolors: 0, colors: 4, version: 8, refcount: 12, sizeof: 16 },
  rwops: { size: 0, seek: 4, read: 8, write: 12, close: 16, type: 20 },
  audioSpec: { freq: 0, format: 4, channels: 6, silence: 7, samples: 8, padding: 10, size: 12, callback: 16, userdata: 20, sizeof: 24 },
  audioCVT: { needed: 0, src_format: 4, dst_format: 6, rate_incr: 8, buf: 16, len: 20, len_cvt: 24, len_mult: 28, len_ratio: 32, filters: 40, filter_index: 80, sizeof: 84 },
  displayMode: { format: 0, w: 4, h: 8, refresh_rate: 12, driverdata: 16, sizeof: 20 },
  rendererInfo: { name: 0, flags: 4, num_texture_formats: 8, texture_formats: 12, max_texture_width: 76, max_texture_height: 80, sizeof: 84 },
  ...EVENTS,
};

export const SDL2_LP64 = {
  ptr: 8,
  surface: { flags: 0, format: 8, w: 16, h: 20, pitch: 24, pixels: 32, userdata: 40, locked: 48, list_blitmap: 56, clip_rect: 64, map: 80, refcount: 88, sizeof: 96 },
  format: { format: 0, palette: 8, BitsPerPixel: 16, BytesPerPixel: 17, Rmask: 20, Gmask: 24, Bmask: 28, Amask: 32, Rloss: 36, Rshift: 40, refcount: 44, next: 48, sizeof: 56 },
  palette: { ncolors: 0, colors: 8, version: 16, refcount: 20, sizeof: 24 },
  rwops: { size: 0, seek: 8, read: 16, write: 24, close: 32, type: 40 },
  audioSpec: { freq: 0, format: 4, channels: 6, silence: 7, samples: 8, padding: 10, size: 12, callback: 16, userdata: 24, sizeof: 32 },
  // SDL_AudioCVT is packed (SDL_AUDIOCVT_PACKED under gcc): nothing is aligned past the double.
  audioCVT: { needed: 0, src_format: 4, dst_format: 6, rate_incr: 8, buf: 16, len: 24, len_cvt: 28, len_mult: 32, len_ratio: 36, filters: 44, filter_index: 124, sizeof: 128 },
  displayMode: { format: 0, w: 4, h: 8, refresh_rate: 12, driverdata: 16, sizeof: 24 },
  rendererInfo: { name: 0, flags: 8, num_texture_formats: 12, texture_formats: 16, max_texture_width: 80, max_texture_height: 84, sizeof: 88 },
  ...EVENTS,
};

/** The fields that hold a pointer: the width the table's `ptr` says. */
export const POINTERS = {
  surface: ['format', 'pixels', 'userdata', 'list_blitmap', 'map'], format: ['palette', 'next'], palette: ['colors'],
  rwops: ['size', 'seek', 'read', 'write', 'close'], audioSpec: ['callback', 'userdata'], audioCVT: ['buf'],
  displayMode: ['driverdata'], rendererInfo: ['name'],
};

/** The table a guest's program was compiled with. */
export const sdl2Layout = (G) => (G.layout === 'lp64' ? SDL2_LP64 : SDL2_I386);

/** Pointer-width reads and writes: { getP(a), setP(a, v) }. */
export const ptrs = (G, L) => (L.ptr === 8
  ? { getP: (a) => Number(G.get64(a)), setP: (a, v) => G.set64(a, BigInt(v)) }
  : { getP: (a) => G.get32(a), setP: (a, v) => G.set32(a, v) });
