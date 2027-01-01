// sdl2-image.js — SDL_image's PNG loader: a file in, an SDL surface out.
//
// SDL_image is its own library, and what the program sees of it is the KIND of surface it gets back
// for a given file, because the program then treats paletted and RGBA images differently (SDLPoP
// keys the first and blends the second). The rules below are IMG_png.c's, the libpng loader, and
// tools/gate-sdl2-image.mjs holds each of them to SDL_image 2.6.3 itself:
//
//   a palette image stays 8-bit indexed whatever its bit depth, one byte a pixel, its palette
//   holding the file's colours -- and if its tRNS chunk marks exactly ONE entry fully transparent
//   and every other one opaque, that entry becomes the surface's colour key;
//   a palette image with any other transparency is expanded to RGBA;
//   greyscale becomes 8-bit indexed with a grey ramp, grey with alpha becomes RGBA -- and grey with
//   a tRNS level becomes a two-byte surface SDL names RGB565 (see below);
//   RGB is a 24-bit surface and RGBA a 32-bit one, bytes in the file's order (R first);
//   16-bit samples keep their high byte.
import { decodePng, isPng } from './png.js';
import { PIXELFORMAT } from './sdl2-surface.js';
import { guestOf } from '../runtime/guest.js';
import { sdl2Layout, ptrs } from './sdl2-layout.js';

/** The surface SDL_image would make of these bytes: { format, width, height, pixels, palette, colorKey }. */
export function pngToSurface(bytes) {
  const png = decodePng(bytes);
  const { width, height, depth, colorType, rows, rowBytes } = png;
  const sample = (y, i) => {                          // the i-th sample of row y, as 8 bits or fewer
    if (depth === 8) return rows[y * rowBytes + i];
    if (depth === 16) return rows[y * rowBytes + 2 * i];
    const per = 8 / depth, byte = rows[y * rowBytes + Math.floor(i / per)];
    return (byte >> (8 - depth * (1 + (i % per)))) & ((1 << depth) - 1);
  };
  let colorKey = null, expand = false;
  if (colorType === 3 && png.trns) {
    let t = -1, j = 0;
    for (; j < png.trns.length; j++) {
      if (png.trns[j] === 0) { if (t >= 0) break; t = j; } else if (png.trns[j] !== 255) break;
    }
    if (j === png.trns.length) colorKey = t >= 0 ? t : null; else expand = true;
  }
  if (colorType === 3 && !expand) {
    const pixels = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels[y * width + x] = sample(y, x);
    return { format: PIXELFORMAT.INDEX8, width, height, bytes: 1, pixels, palette: png.palette ?? new Uint8Array(0), colorKey };
  }
  if (colorType === 0) {
    // Grey, widened to eight bits, with the ramp SDL_image writes into the palette.
    const max = depth === 16 ? 255 : (1 << depth) - 1, pixels = new Uint8Array(width * height), palette = new Uint8Array(768);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels[y * width + x] = Math.round((sample(y, x) * 255) / max);
    for (let i = 0; i < 256; i++) palette[3 * i] = palette[3 * i + 1] = palette[3 * i + 2] = i;
    if (png.trns && png.trns.length >= 2) {
      /*
       * Grey WITH a transparent level, as the library really returns it (measured, not designed):
       * libpng expands the level into an alpha byte beside each sample, SDL_image asks for a surface
       * of two bytes a pixel with no masks, and SDL calls that RGB565. So the "16-bit colour" is a
       * grey byte and an alpha byte, and the colour key is 0.
       */
      const level = (png.trns[0] << 8) | png.trns[1], wide = new Uint8Array(width * height * 2);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const raw = depth === 16 ? (rows[y * rowBytes + 2 * x] << 8) | rows[y * rowBytes + 2 * x + 1] : sample(y, x);
        wide[2 * (y * width + x)] = pixels[y * width + x];
        wide[2 * (y * width + x) + 1] = raw === level ? 0 : 255;
      }
      return { format: PIXELFORMAT.RGB565, width, height, bytes: 2, pixels: wide, palette: null, colorKey: 0 };
    }
    return { format: PIXELFORMAT.INDEX8, width, height, bytes: 1, pixels, palette, colorKey };
  }
  const alpha = colorType === 6 || colorType === 4 || expand;
  const bytesPer = alpha ? 4 : 3, pixels = new Uint8Array(width * height * bytesPer);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * bytesPer;
      if (colorType === 3) {
        const i = sample(y, x);
        pixels[at] = png.palette[3 * i]; pixels[at + 1] = png.palette[3 * i + 1]; pixels[at + 2] = png.palette[3 * i + 2];
        pixels[at + 3] = i < png.trns.length ? png.trns[i] : 255;
      } else if (colorType === 4) {
        pixels[at] = pixels[at + 1] = pixels[at + 2] = sample(y, 2 * x); pixels[at + 3] = sample(y, 2 * x + 1);
      } else {
        const n = png.channels;
        for (let c = 0; c < n; c++) pixels[at + c] = sample(y, n * x + c);
      }
    }
  }
  // An RGB file's single transparent colour is a key too, as the mapped pixel value.
  if (colorType === 2 && png.trns && png.trns.length >= 6) {
    const s = depth === 16 ? 0 : 1;
    colorKey = (png.trns[s] | (png.trns[2 + s] << 8) | (png.trns[4 + s] << 16)) >>> 0;
  }
  return { format: alpha ? PIXELFORMAT.ABGR8888 : PIXELFORMAT.RGB24, width, height, bytes: bytesPer, pixels, palette: null, colorKey };
}

/**
 * IMG_Load and IMG_Load_RW over the surface machinery. `readStream` gives the bytes behind an
 * SDL_RWops and `readFile` those of a named file; both are the SDL environment's.
 */
export function imageApi(M, state, { surfaces, setErr, readStream, closeStream, readFile, cstr }) {
  const load = (bytes, what) => {
    if (!bytes) { setErr(`Couldn't open ${what}`); return 0; }
    if (!isPng(bytes)) { setErr('Unsupported image format'); return 0; }
    let img;
    try { img = pngToSurface(bytes); } catch (e) { setErr(e.message); return 0; }
    const p = surfaces.createSurface(img.width, img.height, img.format);
    const s = surfaces.surf(p), G = guestOf(M), Lp = sdl2Layout(G).palette, { getP } = ptrs(G, sdl2Layout(G));
    for (let y = 0; y < img.height; y++) {
      G.copyOut(s.pixels + y * s.pitch, img.pixels.subarray(y * img.width * img.bytes, (y + 1) * img.width * img.bytes));
    }
    if (img.palette) {
      const n = img.palette.length / 3, colors = getP(s.fmt.palette + Lp.colors);
      G.set32(s.fmt.palette + Lp.ncolors, n);     // ncolors: the file's count, as SDL_image sets it
      for (let i = 0; i < n; i++) G.copyOut(colors + 4 * i, img.palette.subarray(3 * i, 3 * i + 3));
    }
    if (img.colorKey !== null) M.rt.SDL_SetColorKey(p, 1, img.colorKey);
    return p;
  };
  return {
    IMG_Load: (file) => { const name = cstr(file); return load(readFile(name), name); },
    IMG_Load_RW: (rw, freesrc) => {
      const bytes = readStream(rw);
      if (freesrc) closeStream(rw);
      return load(bytes, 'the stream');
    },
    IMG_Init: (flags) => flags & 0x2,
    IMG_Quit: () => undefined,
    // Writing a PNG needs a deflater, which nothing here has; the call fails and says why.
    IMG_SavePNG: () => setErr('IMG_SavePNG is not supported in this implementation'),
  };
}

export function imageBuiltins(T) {
  const P = T.ptr(T.CHAR), I = T.INT;
  const f = (ret, ...params) => ({ ret, params });
  return { IMG_Load: f(P, P), IMG_Load_RW: f(P, P, I), IMG_SavePNG: f(I, P, P), IMG_Init: f(I, I), IMG_Quit: f(T.VOID) };
}
