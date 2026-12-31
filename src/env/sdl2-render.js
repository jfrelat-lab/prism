// sdl2-render.js — SDL 2's SOFTWARE RENDERER, for a program that composes its frame with the renderer itself:
// SDL_RenderFillRect, a part of a texture (a tile atlas), a texture's colour or alpha modulation, a blend mode.
//
// sdl2.js's renderer is a seam, not a renderer: the texture SDL_RenderCopy names IS the frame, which is all a program
// that draws every pixel itself needs (OpenTyrian, SDLPoP, Jump 'n Bump). That stays as it was. The first time a
// program asks for something only a renderer can do, this one takes over for the rest of the run: a frame the size of
// the output, in the XRGB8888 of the window surface SDL's software renderer draws on (SDL_VIDEODRIVER=dummy), drawn
// with the ARITHMETIC OF SDL'S OWN BLITTERS, which differ by path and are not interchangeable:
//
//   - a blended copy with no modulation goes to SDL_blit_A.c's BlitRGBtoRGBPixelAlphaMMX: `s * a >> 8` plus
//     `d * (255 - a) >> 8`, and an opaque pixel copied whole;
//   - a source without alpha blended at the texture's alpha, to BlitRGBtoRGBSurfaceAlphaMMX (and its alpha-128 twin);
//   - anything modulated, or another blend mode, to SDL_blit_auto.c's generated blitters: the source premultiplied
//     by `/ 255`, then `src + (255 - srcA) * dst / 255`;
//   - a blended fill to SDL_blendfillrect.c: the colour premultiplied by DRAW_MUL, then `DRAW_MUL(inva, dst) + c`;
//   - a copy whose size changes, nearest-pixel, stepping 16.16 from half a step in (the generated `_Scale` blitters),
//     through an intermediate surface when the destination leaves the frame (SDL_render_sw.c).
//
// Transcribed from SDL 2.30.12's source and held to the real library by tools/gate-sdl2-compose.mjs. Not done: a
// logical size (SDL_RenderSetLogicalSize) is not applied to a composed frame -- no program here composes with one.
import { guestOf } from '../runtime/guest.js';
import { PIXELFORMAT } from './sdl2-surface.js';

/** SDL_BlendMode, and the SDL_COPY_* flags a surface's blit is chosen by (SDL_blit.h). */
export const BLENDMODE = { NONE: 0, BLEND: 1, ADD: 2, MOD: 4, MUL: 8 };
const MOD_COLOR = 0x1, MOD_ALPHA = 0x2, C_BLEND = 0x10, C_ADD = 0x20, C_MOD = 0x40, C_MUL = 0x80;
const copyBlend = (mode) => ({ 1: C_BLEND, 2: C_ADD, 4: C_MOD, 8: C_MUL })[mode] ?? 0;
/** floor(n / 255) in integers, exact for 0 <= n <= 255 * 255 (checked over the whole range), the products of two bytes. */
const d255 = (n) => (n + 1 + (n >> 8)) >> 8;
/*
 * THE FRAME IS KEPT OPAQUE: its top byte is 0xff, where SDL's XRGB8888 window surface keeps whatever a blitter left
 * (BlitRGBtoRGBPixelAlpha writes a blended alpha there). Nothing reads that byte back as colour -- ReadPixels and the
 * screen make it opaque -- so the frame can be handed over as it is.
 */
const OPAQUE = 0xff000000;

export function renderApi(M, state, { setErr, surfaces }) {
  const G = guestOf(M);
  const bytesAt = (p, n) => G.view(p, n) ?? G.copyIn(p, n);
  // SDL_CreateRenderer zeroes the renderer: black, transparent, no blending, until the program says otherwise.
  const draw = { r: 0, g: 0, b: 0, a: 0, blend: BLENDMODE.NONE };
  let frame = null;            // { w, h, px: Uint32Array } once composing, XRGB8888
  let cleared = null;          // a clear asked for before composing began: its colour

  const size = () => ({ w: state.winW | 0, h: state.winH | 0 });
  /** The frame, made (or remade at a new output size) on demand. */
  const target = () => {
    const { w, h } = size();
    if (!frame || frame.w !== w || frame.h !== h) frame = { w, h, px: new Uint32Array(Math.max(w * h, 1)).fill(OPAQUE) };
    return frame;
  };

  /*
   * A texture as source: its pixels decoded once to ARGB (alpha 255 for a format without it), kept on the texture
   * until the program writes it again (sdl2.js drops `argb` in SDL_LockTexture and SDL_UpdateTexture). The 4-byte
   * formats only; others are refused by name.
   */
  const reader = (tx) => {
    const lay = surfaces.LAYOUT[tx.format >>> 0];
    if (!lay || lay[1] !== 4) return null;
    if (!tx.argb) {
      const [, , rm, gm, bm, am] = lay, w = tx.w, h = tx.h;
      const sh = (m) => (m ? 31 - Math.clz32(m & -m) : 0);
      const rs = sh(rm), gs = sh(gm), bs = sh(bm), as = sh(am);
      const argb = new Uint32Array(Math.max(w * h, 1));
      for (let y = 0; y < h; y++) {
        const row = new Uint32Array(new Uint8Array(bytesAt(tx.pixels + y * tx.pitch, w * 4)).buffer);
        if (rm === 0xff0000 && gm === 0xff00 && bm === 0xff && am === 0xff000000) { argb.set(row, y * w); continue; }
        for (let x = 0; x < w; x++) {
          const v = row[x];
          argb[y * w + x] = ((am ? ((v & am) >>> as) << 24 : 0xff000000) | (((v & rm) >>> rs) << 16) | (((v & gm) >>> gs) << 8) | ((v & bm) >>> bs)) >>> 0;
        }
      }
      // frameOrder: the channels where the frame keeps them, which SDL's surface-alpha blitter asks of a source.
      tx.argb = { px: argb, w, h, alpha: !!am, frameOrder: rm === 0xff0000 && gm === 0xff00 && bm === 0xff };
    }
    return tx.argb;
  };

  /** The copy flags of a texture, as SDL_SetSurfaceColorMod/AlphaMod/BlendMode leave them. */
  const flagsOf = (tx) => {
    const m = tx.colorMod ?? [255, 255, 255], a = tx.alphaMod ?? 255;
    return (m[0] !== 255 || m[1] !== 255 || m[2] !== 255 ? MOD_COLOR : 0) | (a !== 255 ? MOD_ALPHA : 0) | copyBlend(tx.blend ?? 0);
  };

  /**
   * One pixel through SDL_blit_auto.c's generated blitter for these flags: s ARGB, d the frame's XRGB. A blended
   * source that ends transparent leaves d exactly, and an opaque one replaces it, so those return early.
   */
  const generated = (flags, mr, mg, mb, ma, s, d) => {
    let sa = s >>> 24;
    if (flags & MOD_ALPHA) sa = d255(sa * ma);
    if ((flags & (C_BLEND | C_ADD | C_MOD | C_MUL)) === C_BLEND && sa === 0) return d;
    let sr = (s >>> 16) & 255, sg = (s >>> 8) & 255, sb = s & 255;
    if (flags & MOD_COLOR) { sr = d255(sr * mr); sg = d255(sg * mg); sb = d255(sb * mb); }
    if (flags & (C_BLEND | C_ADD) && sa < 255) { sr = d255(sr * sa); sg = d255(sg * sa); sb = d255(sb * sa); }
    let dr = (d >>> 16) & 255, dg = (d >>> 8) & 255, db = d & 255;
    switch (flags & (C_BLEND | C_ADD | C_MOD | C_MUL)) {
      case C_BLEND:
        if (sa === 255) { dr = sr; dg = sg; db = sb; break; }
        dr = sr + d255((255 - sa) * dr); dg = sg + d255((255 - sa) * dg); db = sb + d255((255 - sa) * db); break;
      case C_ADD: dr = Math.min(sr + dr, 255); dg = Math.min(sg + dg, 255); db = Math.min(sb + db, 255); break;
      case C_MOD: dr = d255(sr * dr); dg = d255(sg * dg); db = d255(sb * db); break;
      case C_MUL:
        dr = Math.min(((sr * dr) + (dr * (255 - sa))) / 255 | 0, 255);
        dg = Math.min(((sg * dg) + (dg * (255 - sa))) / 255 | 0, 255);
        db = Math.min(((sb * db) + (db * (255 - sa))) / 255 | 0, 255); break;
      default: dr = sr; dg = sg; db = sb;
    }
    return (OPAQUE | (dr << 16) | (dg << 8) | db) >>> 0;
  };

  /**
   * BlitRGBtoRGBPixelAlphaMMX, the blit SDL picks for a plain blended 32-bit copy on x86, where every SDL is built
   * with MMX (the oracle's i386 one is): each channel `(s * a >> 8) + (d * (255 - a) >> 8)`, in 16-bit lanes. The +1
   * it adds to alpha goes to the alpha lane only. (The scalar BlitRGBtoRGBPixelAlpha, `d + ((s - d) * a >> 8)`, is
   * off by one or two from it, and the real library proves which one runs.)
   */
  const pixelAlpha = (s, d) => {
    const alpha = s >>> 24;
    if (!alpha) return d;
    if (alpha === 255) return s;
    const inva = 255 - alpha;
    const r = ((((s >>> 16) & 255) * alpha) >> 8) + ((((d >>> 16) & 255) * inva) >> 8);
    const g = ((((s >>> 8) & 255) * alpha) >> 8) + ((((d >>> 8) & 255) * inva) >> 8);
    const b = (((s & 255) * alpha) >> 8) + (((d & 255) * inva) >> 8);
    return (OPAQUE | (r << 16) | (g << 8) | b) >>> 0;
  };

  /**
   * BlitRGBtoRGBSurfaceAlphaMMX, for a source without alpha blended at the texture's alpha: each channel
   * `d + ((s - d) * a >> 8)` in a 16-bit lane, the difference signed and the shift logical, added back a byte at a
   * time; at alpha 128, BlitRGBtoRGBSurfaceAlpha128MMX's average with its carry instead.
   */
  const surfaceAlpha = (s, d, a) => {
    if (a === 128) return (OPAQUE | ((((s & 0xfefefe) + (d & 0xfefefe)) >>> 1) + (s & d & 0x010101))) >>> 0;
    const lane = (sc, dc) => (dc + ((((sc - dc) * a) & 0xffff) >>> 8)) & 0xff;
    return (OPAQUE | (lane((s >>> 16) & 255, (d >>> 16) & 255) << 16) | (lane((s >>> 8) & 255, (d >>> 8) & 255) << 8) | lane(s & 255, d & 255)) >>> 0;
  };

  /**
   * SDL_LowerBlit of a w x h block, source and destination the same size: the blitter SDL_CalculateBlit chooses for
   * these flags (a scaling blit always takes a generated one: `scaling`).
   */
  const blit = (src, sx, sy, f, dx, dy, w, h, flags, mod, ma, scaling = false) => {
    const S = src.px, sw = src.w, D = f.px, fw = f.w, [mr, mg, mb] = mod;
    if (!flags && !scaling) {
      for (let y = 0; y < h; y++) {
        const so = (sy + y) * sw + sx, d0 = (dy + y) * fw + dx;
        for (let x = 0; x < w; x++) D[d0 + x] = (S[so + x] | OPAQUE) >>> 0;
      }
    } else if (flags === C_BLEND && src.alpha && !scaling) {
      for (let y = 0; y < h; y++) {
        const so = (sy + y) * sw + sx, d0 = (dy + y) * fw + dx;
        for (let x = 0; x < w; x++) D[d0 + x] = pixelAlpha(S[so + x], D[d0 + x]);
      }
    } else if (flags === (MOD_ALPHA | C_BLEND) && !src.alpha && src.frameOrder && !scaling) {
      for (let y = 0; y < h; y++) {
        const so = (sy + y) * sw + sx, d0 = (dy + y) * fw + dx;
        for (let x = 0; x < w; x++) D[d0 + x] = surfaceAlpha(S[so + x], D[d0 + x], ma);
      }
    } else {
      for (let y = 0; y < h; y++) {
        const so = (sy + y) * sw + sx, d0 = (dy + y) * fw + dx;
        for (let x = 0; x < w; x++) D[d0 + x] = generated(flags, mr, mg, mb, ma, S[so + x], D[d0 + x]);
      }
    }
  };

  /** SDL_UpperBlit's clipping: to the source's bounds (moving the destination), then to the frame. */
  const upperBlit = (src, r, f, dx, dy, flags, mod, ma) => {
    let sx = r.x, sy = r.y, w = r.w, h = r.h;
    if (sx < 0) { w += sx; dx -= sx; sx = 0; }
    if (sy < 0) { h += sy; dy -= sy; sy = 0; }
    w = Math.min(w, src.w - sx); h = Math.min(h, src.h - sy);
    if (dx < 0) { w += dx; sx -= dx; dx = 0; }
    if (dy < 0) { h += dy; sy -= dy; dy = 0; }
    w = Math.min(w, f.w - dx); h = Math.min(h, f.h - dy);
    if (w > 0 && h > 0) blit(src, sx, sy, f, dx, dy, w, h, flags, mod, ma);
  };

  /** The source rectangle scaled to dw x dh, nearest pixel, as the generated `_Scale` blitters step: 16.16, from half a step. */
  const scaled = (src, r, dw, dh) => {
    const incx = Math.floor((r.w * 65536) / dw), incy = Math.floor((r.h * 65536) / dh);
    const px = new Uint32Array(dw * dh);
    for (let y = 0, py = incy >> 1; y < dh; y++, py += incy) {
      const row = (r.y + (py >> 16)) * src.w + r.x;
      for (let x = 0, pxx = incx >> 1; x < dw; x++, pxx += incx) px[y * dw + x] = src.px[row + (pxx >> 16)];
    }
    return { px, w: dw, h: dh, alpha: src.alpha };
  };

  /** Compose from here on: what a clear or a whole-texture frame asked before is drawn first. */
  const begin = () => {
    if (state.composing) return target();
    state.composing = true;
    const f = target();
    if (cleared !== null) f.px.fill(cleared);
    if (state.current) copy(state.current, null, null);
    return f;
  };

  const rectAt = (p) => (p ? { x: G.gets32(p), y: G.gets32(p + 4), w: G.gets32(p + 8), h: G.gets32(p + 12) } : null);

  /** SDL_RenderCopy as SW_RunCommandQueue's COPY does it. */
  const copy = (tx, srcRect, dstRect) => {
    const f = target();
    const src = reader(tx);
    if (!src) return setErr(`SDL_RenderCopy from a texture of format 0x${(tx.format >>> 0).toString(16)} is not supported`);
    // SDL_render.c's SDL_RenderCopy: the source cut to the texture, the destination kept whole -- so a source past the
    // texture's edge is stretched over it -- and nothing drawn when either misses entirely.
    let r = { x: 0, y: 0, w: tx.w, h: tx.h };
    if (srcRect) {
      const x0 = Math.max(srcRect.x, 0), y0 = Math.max(srcRect.y, 0);
      const x1 = Math.min(srcRect.x + srcRect.w, tx.w), y1 = Math.min(srcRect.y + srcRect.h, tx.h);
      if (x1 <= x0 || y1 <= y0) return 0;
      r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    const d = dstRect ?? { x: 0, y: 0, w: f.w, h: f.h };
    if (d.w <= 0 || d.h <= 0 || d.x >= f.w || d.y >= f.h || d.x + d.w <= 0 || d.y + d.h <= 0) return 0;
    const flags = flagsOf(tx), mod = tx.colorMod ?? [255, 255, 255], ma = tx.alphaMod ?? 255;
    if (r.w === d.w && r.h === d.h) { upperBlit(src, r, f, d.x, d.y, flags, mod, ma); return 0; }
    if (d.w <= 0 || d.h <= 0 || r.w <= 0 || r.h <= 0) return 0;
    const s = scaled(src, r, d.w, d.h), all = { x: 0, y: 0, w: d.w, h: d.h };
    // SDL_render_sw.c: a destination leaving the frame is scaled unmodulated and unblended into a surface of the
    // source's format first, then blitted -- an ordinary blit, with the blitter that chooses.
    if (d.x < 0 || d.y < 0 || d.x + d.w > f.w || d.y + d.h > f.h) { upperBlit(s, all, f, d.x, d.y, flags, mod, ma); return 0; }
    // In the frame: one scaling blit, whose flags carry SDL_COPY_NEAREST, so it is always a generated blitter.
    blit(s, 0, 0, f, d.x, d.y, d.w, d.h, flags, mod, ma, true);
    return 0;
  };

  /** SDL_FillRects / SDL_BlendFillRects on the frame. */
  const fill = (rect) => {
    const f = begin();
    let { x, y, w, h } = rect ?? { x: 0, y: 0, w: f.w, h: f.h };
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
    w = Math.min(w, f.w - x); h = Math.min(h, f.h - y);
    if (w <= 0 || h <= 0) return 0;
    let { r, g, b } = draw;
    const a = draw.a, inva = 255 - a, mul = (p, q) => d255(p * q);
    if (draw.blend === BLENDMODE.BLEND || draw.blend === BLENDMODE.ADD) { r = mul(r, a); g = mul(g, a); b = mul(b, a); }
    const chan = {
      [BLENDMODE.BLEND]: (d, c) => mul(inva, d) + c,
      [BLENDMODE.ADD]: (d, c) => Math.min(d + c, 255),
      [BLENDMODE.MOD]: (d, c) => mul(d, c),
      [BLENDMODE.MUL]: (d, c) => Math.min(mul(d, c) + mul(inva, d), 255),
    }[draw.blend];
    const flat = (OPAQUE | (r << 16) | (g << 8) | b) >>> 0;
    for (let yy = y; yy < y + h; yy++) {
      const at = yy * f.w;
      if (!chan) { f.px.fill(flat, at + x, at + x + w); continue; }
      for (let xx = x; xx < x + w; xx++) {
        const d = f.px[at + xx];
        f.px[at + xx] = (OPAQUE | (chan((d >>> 16) & 255, r) << 16) | (chan((d >>> 8) & 255, g) << 8) | chan(d & 255, b)) >>> 0;
      }
    }
    return 0;
  };

  const texture = (t) => state.textures.get(t) ?? null;

  return {
    /** sdl2.js's SDL_RenderClear and SDL_RenderCopy ask first; true when this renderer has taken the frame. */
    composing: () => !!state.composing && !state.target,
    clear: () => {
      const c = (OPAQUE | (draw.r << 16) | (draw.g << 8) | draw.b) >>> 0;
      if (state.composing) target().px.fill(c); else cleared = c;
      return 0;
    },
    /*
     * A copy that only names the frame stays sdl2.js's: the whole texture, unmodulated and unblended, placed anywhere
     * (OpenTyrian letterboxes it), or a part of it copied onto the same place (OpenDUNE's partial updates). Anything
     * else -- a part moved, a tint, a blend -- begins composing.
     */
    copy: (t, srcp, dstp) => {
      const tx = texture(t);
      if (!tx) return setErr('Invalid texture');
      const s = rectAt(srcp), d = rectAt(dstp);
      const inPlace = s && d && s.x === d.x && s.y === d.y && s.w === d.w && s.h === d.h;
      const simple = !flagsOf(tx) && (!s || inPlace);
      if (!state.composing && simple) return null;
      begin();
      return copy(tx, rectAt(srcp), rectAt(dstp));
    },
    /** The frame as sdl2.js publishes one: ARGB8888 bytes, opaque, as ReadPixels from the window surface gives them. */
    present: () => {
      const f = target();
      return { w: f.w, h: f.h, bpp: 4, format: PIXELFORMAT.ARGB8888, bytes: new Uint8Array(f.px.slice().buffer), pitch: f.w * 4 };
    },
    api: {
      SDL_SetRenderDrawColor: (_r, r, g, b, a) => { draw.r = r & 255; draw.g = g & 255; draw.b = b & 255; draw.a = a & 255; return 0; },
      SDL_GetRenderDrawColor: (_r, rp, gp, bp, ap) => { if (rp) G.set8(rp, draw.r); if (gp) G.set8(gp, draw.g); if (bp) G.set8(bp, draw.b); if (ap) G.set8(ap, draw.a); return 0; },
      SDL_SetRenderDrawBlendMode: (_r, mode) => { draw.blend = mode | 0; return 0; },
      SDL_GetRenderDrawBlendMode: (_r, p) => { if (p) G.set32(p, draw.blend); return 0; },
      SDL_RenderFillRect: (_r, p) => fill(rectAt(p)),
      SDL_RenderFillRects: (_r, p, n) => { for (let k = 0; k < n; k++) fill(rectAt(p + 16 * k)); return 0; },
      SDL_SetTextureColorMod: (t, r, g, b) => { const tx = texture(t); if (!tx) return setErr('Invalid texture'); tx.colorMod = [r & 255, g & 255, b & 255]; return 0; },
      SDL_GetTextureColorMod: (t, rp, gp, bp) => { const tx = texture(t); if (!tx) return setErr('Invalid texture'); const m = tx.colorMod ?? [255, 255, 255]; if (rp) G.set8(rp, m[0]); if (gp) G.set8(gp, m[1]); if (bp) G.set8(bp, m[2]); return 0; },
      SDL_SetTextureAlphaMod: (t, a) => { const tx = texture(t); if (!tx) return setErr('Invalid texture'); tx.alphaMod = a & 255; return 0; },
      SDL_GetTextureAlphaMod: (t, ap) => { const tx = texture(t); if (!tx) return setErr('Invalid texture'); if (ap) G.set8(ap, tx.alphaMod ?? 255); return 0; },
      SDL_SetTextureBlendMode: (t, mode) => { const tx = texture(t); if (!tx) return setErr('Invalid texture'); tx.blend = mode | 0; return 0; },
      SDL_GetTextureBlendMode: (t, p) => { const tx = texture(t); if (!tx) return setErr('Invalid texture'); if (p) G.set32(p, tx.blend ?? 0); return 0; },
      /** The frame read back, in ARGB8888 or XRGB8888: what the window surface holds, alpha opaque. */
      SDL_RenderReadPixels: (_r, rectp, format, pixels, pitch) => {
        const fmt = format >>> 0;
        if (fmt !== PIXELFORMAT.ARGB8888 && fmt !== PIXELFORMAT.RGB888) return setErr('SDL_RenderReadPixels into this format is not supported');
        const f = begin(), r = rectAt(rectp) ?? { x: 0, y: 0, w: f.w, h: f.h };
        for (let y = 0; y < r.h; y++) {
          const line = new Uint8Array(r.w * 4), v = new Uint32Array(line.buffer);
          v.set(f.px.subarray((r.y + y) * f.w + r.x, (r.y + y) * f.w + r.x + r.w));
          G.copyOut(pixels + y * pitch, line);
        }
        return 0;
      },
    },
  };
}
