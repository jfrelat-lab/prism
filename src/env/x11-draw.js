// x11-draw.js — Xlib's core drawing: GCs, windows and pixmaps with pixels, the primitives, text.
//
// src/env/x11.js began as the slice of Xlib Doom's i_video.c uses, where the client draws every
// pixel into an XImage and the "server" only shows it. A textbook X program -- Rosetta Code's Xlib
// solutions, anything written from the Xlib manual -- does the opposite: it asks the SERVER to draw.
// XFillRectangle, XDrawLine, XDrawString on a window, with a GC's colours. This file is that server
// half, rasterised here because there is no server to send the requests to.
//
// The model is the one a TrueColor X server has: a pixel value is 0xRRGGBB (XBlackPixel 0,
// XWhitePixel 0xffffff, XAllocColor packs the colour it is given), and every drawable -- the window,
// each pixmap -- is a 32-bit surface, BGRA as the page reads it (PIXFMT 32), 0xff000000 | value. A
// pixmap of depth 1 (a bitmap: stipples, clip masks, XCopyPlane's source) holds 0 or 1 the same way.
// A window gets its surface on the first request that draws into it, so a program that only ever
// XPutImages an 8-bit frame (Doom, Quake) never has one and is shown exactly as before.
//
// Where a surface lives: in guest memory (M.rt.malloc, viewed over M.u8.buffer: the page reads the
// window from there) when the host's memory has a buffer; in a host array otherwise, or wherever the
// `surface(bytes)` hook says. Guest memory is read in bulk through M.u8.subarray, which a host with
// paged memory answers with a copy.
//
// What the server does is transcribed from the sample server it was in 1997, XFree86 3.3's mi/cfb
// (the protocol leaves zero-width lines to the server, so ties are the server's): zero-width lines
// are mi's Bresenham with the octant bias (miline.h, miGetZeroLineBias's default); the dash pattern
// steps one a pixel; the GC's function, plane mask, fill style (tile, stipple, origin) and clip (a
// mask pixmap or rectangles, at the clip origin) apply to every request as the protocol says, and
// ImageText ignores the function and fill style. tools/gate-x11-draw.mjs holds the result to a real
// X server (Xvfb with the real libX11).
//
// Text: with a font path (`fonts`, src/env/x11-font.js) the real bitmap fonts by XLFD name; without
// one, the VGA ROM's 8x16 font (`font`) as the only core font, whatever name is asked for, with X's
// metrics: ascent 12, descent 4. Arcs follow X's angles, 64ths of a degree counter-clockwise from 3
// o'clock; polygons fill by the GC's rule (even-odd by default).
import { fontPath } from './x11-font.js';

/* GC function codes (X.h): what a pixel becomes, given the source s and what is there, d. */
const GX = { clear: 0, and: 1, copy: 3, noop: 5, xor: 6, or: 7, set: 15 };
const ROP = [
  () => 0, (s, d) => s & d, (s, d) => s & ~d, (s) => s, (s, d) => ~s & d, (s, d) => d, (s, d) => s ^ d, (s, d) => s | d,
  (s, d) => ~(s | d), (s, d) => ~s ^ d, (s, d) => ~d, (s, d) => s | ~d, (s) => ~s, (s, d) => ~s | d, (s, d) => ~(s & d), () => ~0,
];

/* The colour names X programs actually ask for, with rgb.txt's values. */
const NAMED = {
  black: 0x000000, white: 0xffffff, red: 0xff0000, green: 0x00ff00, blue: 0x0000ff,
  yellow: 0xffff00, cyan: 0x00ffff, magenta: 0xff00ff, gray: 0xbebebe, grey: 0xbebebe,
  darkgray: 0xa9a9a9, darkgrey: 0xa9a9a9, lightgray: 0xd3d3d3, lightgrey: 0xd3d3d3,
  dimgray: 0x696969, dimgrey: 0x696969, orange: 0xffa500, purple: 0xa020f0, brown: 0xa52a2a,
  pink: 0xffc0cb, navy: 0x000080, navyblue: 0x000080, darkgreen: 0x006400, darkblue: 0x00008b,
  darkred: 0x8b0000, gold: 0xffd700, violet: 0xee82ee, maroon: 0xb03060, forestgreen: 0x228b22,
  skyblue: 0x87ceeb, steelblue: 0x4682b4, firebrick: 0xb22222, wheat: 0xf5deb3, tan: 0xd2b48c,
  salmon: 0xfa8072, coral: 0xff7f50, khaki: 0xf0e68c, orchid: 0xda70d6, turquoise: 0x40e0d0,
  limegreen: 0x32cd32, seagreen: 0x2e8b57, slategray: 0x708090, slategrey: 0x708090,
  midnightblue: 0x191970, royalblue: 0x4169e1, beige: 0xf5f5dc, ivory: 0xfffff0,
};

/*
 * XGCValues field offsets and the GC value-mask bits, from the layout PRISM's own <X11/Xlib.h>
 * declares, which is Xlib's on i386 (int and unsigned long 4 bytes). Changing either side alone is a
 * silent bug.
 */
const GCV = { function: 0, plane_mask: 4, foreground: 8, background: 12, line_width: 16, line_style: 20, cap_style: 24,
  join_style: 28, fill_style: 32, fill_rule: 36, arc_mode: 40, tile: 44, stipple: 48, ts_x_origin: 52, ts_y_origin: 56,
  font: 60, subwindow_mode: 64, graphics_exposures: 68, clip_x_origin: 72, clip_y_origin: 76, clip_mask: 80,
  dash_offset: 84, dashes: 88 };
const GC_FIELDS = ['function', 'plane_mask', 'foreground', 'background', 'line_width', 'line_style', 'cap_style', 'join_style',
  'fill_style', 'fill_rule', 'tile', 'stipple', 'ts_x_origin', 'ts_y_origin', 'font', 'subwindow_mode', 'graphics_exposures',
  'clip_x_origin', 'clip_y_origin', 'clip_mask', 'dash_offset', 'dashes', 'arc_mode'];   // bit i of the mask is field i
// Each XGCValues field as the GC record's own keys (a clip mask and clip rectangles are one thing).
const GC_KEYS = { function: ['fn'], plane_mask: ['pm'], foreground: ['fg'], background: ['bg'], line_width: ['lw'],
  line_style: ['lineStyle'], cap_style: ['cap'], join_style: ['join'], fill_style: ['fill'], fill_rule: ['rule'], tile: ['tile'],
  stipple: ['stipple'], ts_x_origin: ['tsx'], ts_y_origin: ['tsy'], font: ['font'], subwindow_mode: ['subwindow'],
  graphics_exposures: ['exposures'], clip_x_origin: ['clipX'], clip_y_origin: ['clipY'], clip_mask: ['clipMask', 'clipRects'],
  dash_offset: ['dashOffset'], dashes: ['dashes'], arc_mode: ['arcMode'] };
const FILL = { solid: 0, tiled: 1, stippled: 2, opaque: 3 };
const LINE = { solid: 0, onOff: 1, double: 2 };
const CAP_NOT_LAST = 0, WINDING = 1;
const FONT_BASE = 0x7500_0001;
const s16 = (v) => (v << 16) >> 16, u16 = (v) => v & 0xffff;

/*
 * miline.h: a line's octant as three bits, and the bias that breaks a Bresenham tie (the error term
 * exactly 0) by NOT stepping in the octants it names. XFree86 3.3's XF86_SVGA breaks ties as these four
 * octants (216 in this encoding): ico on the real server in MIRAGE, 100 of 100 frames pixel-identical,
 * where the OCTANT2|3|4|6 recalled from miline.h left 92 frames up to 34 pixels off. X.org's Xvfb, the
 * gate's oracle, draws with 0 (the gate measured it).
 */
const XDECREASING = 4, YDECREASING = 2, YMAJOR = 1;
const OCTANT = (bits) => 1 << bits;
export const XFREE86_ZERO_LINE_BIAS = OCTANT(YDECREASING | YMAJOR) | OCTANT(XDECREASING | YDECREASING | YMAJOR) |
  OCTANT(XDECREASING | YDECREASING) | OCTANT(XDECREASING);

/* The VGA ROM's 8x16 glyphs as a font of x11-font.js's shape: every cell 8 wide, ascent 12, descent 4. */
function vgaFont(rom) {
  const cell = { lb: 0, rb: 8, w: 8, asc: 12, desc: 4, attr: 0 };
  const glyphs = [];
  for (let c = 0; c < 256; c++) {
    const g = { ...cell, bits: () => {
      if (g.cached) return g.cached;
      const out = new Uint8Array(8 * 16);
      for (let row = 0; row < 16; row++) for (let col = 0; col < 8; col++) out[row * 8 + col] = (rom[c * 16 + row] >> (7 - col)) & 1;
      return (g.cached = out);
    } };
    glyphs.push(g);
  }
  for (const g of glyphs) g.ink = cell;
  return { name: 'vga', min2: 0, max2: 255, min1: 0, max1: 0, defaultChar: 0, allExist: true, ascent: 12, descent: 4, direction: 0,
    minBounds: cell, maxBounds: cell, inkMin: cell, inkMax: cell, props: [], glyph: (code) => (code < 256 ? glyphs[code] : null) };
}
const nonexistent = (g) => !g || (g.w === 0 && g.lb === 0 && g.rb === 0 && g.asc === 0 && g.desc === 0);
// What QueryFont reports is the ink: XFontStruct's bounds and per_char, and so XTextExtents.
const constantMetrics = (f) => ['lb', 'rb', 'w', 'asc', 'desc'].every((k) => f.inkMin[k] === f.inkMax[k]);

/**
 * `font`: the VGA ROM's 8x16 glyphs, the one core font when there is no font path.
 * `fonts`: a font path, x11-font.js's fontPath() or the array of directories it takes.
 * `surface(bytes)`: where a drawable's pixels live, a Uint32Array of bytes/4 the host gives (MIRAGE:
 * its guest memory is paged, so it has no M.u8.buffer to view). Without it: guest memory when M.u8
 * has a buffer, a host array when it has not.
 * `lineBias`: the server's zero-line bias (miline.h), XFree86's by default; 0 is X.org's non-XFree86 servers'.
 */
export function installX11Draw(M, { font = null, fonts = null, surface: surfaceHook = null, lineBias: bias = XFREE86_ZERO_LINE_BIAS } = {}) {
  const dv = () => M.mod.dv;
  const gcs = new Map();          // GC id -> its values
  const drawables = new Map();    // Window or Pixmap id -> { addr, px, w, h, depth, bg, window }
  let nextGC = 0x7400_0001, nextPixmap = 0x7300_0001;
  let dirty = false;
  const path = fonts ? (Array.isArray(fonts) ? fontPath(fonts) : fonts) : null;
  const vga = font ? vgaFont(font) : null;

  const newGC = () => ({ fn: GX.copy, pm: 0xffffffff, fg: 0x000000, bg: 0xffffff, lw: 0, lineStyle: LINE.solid, cap: 1, join: 0,
    fill: FILL.solid, rule: 0, arcMode: 1, tile: 0, stipple: 0, tsx: 0, tsy: 0, font: 0, subwindow: 0, exposures: 1,
    clipX: 0, clipY: 0, clipMask: 0, clipRects: null, dashOffset: 0, dashes: [4, 4] });
  const DEFAULT_GC = 0x7400_0000;
  gcs.set(DEFAULT_GC, newGC());

  // ---------------------------------------------------------------- memory
  const hasBuffer = () => { const b = M.u8?.buffer; return b instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && b instanceof SharedArrayBuffer); };
  /** Guest bytes [p, p+n), in one read: a view where memory is one buffer, a copy where it is paged. */
  const bytes = (p, n) => M.u8.subarray(p, p + n);

  /** A drawable's pixels, made on first use: the window's background, as a server clears it. */
  function surface(id) {
    const d = drawables.get(id >>> 0);
    if (!d) return null;
    if (!d.addr && !d.px) {
      const n = d.w * d.h;
      if (surfaceHook) d.px = surfaceHook(n * 4);
      else if (hasBuffer()) { d.addr = M.rt.malloc(n * 4); if (!d.addr) return null; }
      else d.px = new Uint32Array(n);
      pixels(d).fill(0xff000000 | d.bg);
    }
    return d;
  }
  // A view into guest memory is rebuilt when the heap's buffer changes (growth detaches the old one).
  function pixels(d) {
    if (!d.addr) return d.px;
    if (!d.px || d.px.buffer !== M.u8.buffer) d.px = new Uint32Array(M.u8.buffer, d.addr, d.w * d.h);
    return d.px;
  }
  const gcOf = (gc) => gcs.get(gc >>> 0) ?? gcs.get(DEFAULT_GC);
  const depthMask = (d) => (d.depth === 1 ? 1 : 0xffffff);
  const touch = (d) => { if (d.window) dirty = true; d.idx = null; };   // drawn in colours: no longer pens (recolour)

  // ---------------------------------------------------------------- the pixel pipeline
  /*
   * A request's rasteriser for one drawable and GC. pix(x, y, s) puts source value s through the clip,
   * the function and the plane mask; put(x, y) takes s from the fill style (the foreground, a tile, a
   * stipple), putBg(x, y) the background (a double dash's odd dashes). `image` is ImageText's GC:
   * function GXcopy and FillSolid, whatever the GC says.
   */
  function plotter(id, gc, { image = false } = {}) {
    const d = surface(id);
    if (!d) return null;
    touch(d);
    const g = gcOf(gc), px = pixels(d), w = d.w, h = d.h, mask = depthMask(d);
    const fn = image ? GX.copy : g.fn, pm = g.pm & mask, fg = g.fg & mask, bg = g.bg & mask;
    const rop = ROP[fn & 15], plain = fn === GX.copy && pm === mask;
    const clip = clipTest(g);
    const pix = (x, y, s) => {
      if (x < 0 || y < 0 || x >= w || y >= h || (clip && !clip(x, y))) return;
      const i = y * w + x;
      if (plain) { px[i] = 0xff000000 | s; return; }
      const old = px[i] & mask;
      px[i] = 0xff000000 | ((old & ~pm) | (rop(s, old) & pm & mask));
    };
    const fill = image ? FILL.solid : g.fill;
    const tile = fill === FILL.tiled ? patternOf(g.tile) : null, stip = fill >= FILL.stippled ? patternOf(g.stipple) : null;
    const patAt = (pat, x, y) => pat.px[(((y - g.tsy) % pat.h + pat.h) % pat.h) * pat.w + (((x - g.tsx) % pat.w + pat.w) % pat.w)];
    const solid = fill === FILL.solid || (fill === FILL.tiled && !tile) || (fill >= FILL.stippled && !stip);
    let put;
    if (solid) put = (x, y) => pix(x, y, fg);
    else if (fill === FILL.tiled) put = (x, y) => pix(x, y, patAt(tile, x, y) & mask);
    else if (fill === FILL.stippled) put = (x, y) => { if (patAt(stip, x, y) & 1) pix(x, y, fg); };
    else put = (x, y) => pix(x, y, patAt(stip, x, y) & 1 ? fg : bg);
    const putBg = fill === FILL.tiled && tile ? put
      : fill === FILL.stippled && stip ? (x, y) => { if (patAt(stip, x, y) & 1) pix(x, y, bg); }
      : (x, y) => pix(x, y, bg);
    const fast = plain && !clip && solid;
    const span = (x0, x1, y) => {      // x0..x1 inclusive
      if (y < 0 || y >= h) return;
      if (x0 < 0) x0 = 0;
      if (x1 >= w) x1 = w - 1;
      if (x1 < x0) return;
      if (fast) px.fill(0xff000000 | fg, y * w + x0, y * w + x1 + 1);
      else for (let x = x0; x <= x1; x++) put(x, y);
    };
    return { d, g, px, w, h, mask, fg, bg, pix, put, putBg, span, point: put };
  }
  /* A tile's or stipple's pixels, or null when the GC names none. */
  function patternOf(id) {
    const s = id ? surface(id) : null;
    return s ? { px: pixels(s), w: s.w, h: s.h } : null;
  }
  /* The GC's clip, in drawable coordinates: rectangles or a mask's 1 bits, at the clip origin. */
  function clipTest(g) {
    if (g.clipRects) {
      const rs = g.clipRects, cx = g.clipX, cy = g.clipY;
      return (x, y) => {
        for (const r of rs) if (x >= cx + r.x && y >= cy + r.y && x < cx + r.x + r.w && y < cy + r.y + r.h) return true;
        return false;
      };
    }
    if (g.clipMask) {
      const m = surface(g.clipMask);
      if (!m) return null;
      const mp = pixels(m), cx = g.clipX, cy = g.clipY;
      return (x, y) => { const mx = x - cx, my = y - cy; return mx >= 0 && my >= 0 && mx < m.w && my < m.h && (mp[my * m.w + mx] & 1) === 1; };
    }
    return null;
  }

  // ---------------------------------------------------------------- lines
  /* The dash pattern as a walker: on() says whether the current pixel is in an even (drawn) dash. */
  function dasher(g, offset) {
    let list = g.dashes.length ? g.dashes : [4, 4];
    if (list.length & 1) list = list.concat(list);
    const total = list.reduce((a, b) => a + b, 0);
    let i = 0, left = list[0];
    for (let o = ((offset % total) + total) % total; o > 0;) {
      if (o >= left) { o -= left; i = (i + 1) % list.length; left = list[i]; } else { left -= o; o = 0; }
    }
    return {
      even: () => (i & 1) === 0,
      step() { if (--left === 0) { i = (i + 1) % list.length; left = list[i]; } },
    };
  }

  /*
   * One zero-width segment, mi's way (mizerline.c, miline.h): the major axis is x only when |dx| > |dy|;
   * the error starts at 2*minor - major, less 1 in the bias's octants; the minor axis steps when the
   * error is >= 0. The last pixel only when `last`. Pixels outside the drawable are skipped, not
   * clipped away, so a clipped line keeps the error terms of the whole one.
   */
  function zeroSegment(p, x1, y1, x2, y2, last, dash) {
    let adx = x2 - x1, ady = y2 - y1, sx = 1, sy = 1, octant = 0;
    if (adx < 0) { adx = -adx; sx = -1; octant |= XDECREASING; }
    if (ady < 0) { ady = -ady; sy = -1; octant |= YDECREASING; }
    const plot = dash
      ? (x, y) => { if (dash.even()) p.put(x, y); else if (p.g.lineStyle === LINE.double) p.putBg(x, y); dash.step(); }
      : p.put;
    let x = x1, y = y1;
    if (adx > ady) {
      const e1 = ady << 1, e2 = e1 - (adx << 1);
      let e = e1 - adx - ((bias >> octant) & 1);
      for (let n = adx; n > 0; n--) {
        plot(x, y);
        if (e >= 0) { y += sy; e += e2; } else e += e1;
        x += sx;
      }
    } else {
      octant |= YMAJOR;
      const e1 = adx << 1, e2 = e1 - (ady << 1);
      let e = e1 - ady - ((bias >> octant) & 1);
      for (let n = ady; n > 0; n--) {
        plot(x, y);
        if (e >= 0) { x += sx; e += e2; } else e += e1;
        y += sy;
      }
    }
    if (last) plot(x, y);
  }

  /* A brush of width lw, for lines wider than one pixel (not X's wide-line rule). */
  function wideSegment(p, x0, y0, x1, y1) {
    const r = p.g.lw >> 1;
    const dot = (x, y) => { for (let yy = y - r; yy <= y + r; yy++) p.span(x - r, x + r, yy); };
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      dot(x0, y0);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  const zero = (p) => p.g.lw <= 1;
  const dashed = (p) => p.g.lineStyle !== LINE.solid;

  /* A segment on its own (XDrawLine, XDrawSegments): its last pixel unless CapNotLast, a fresh dash. */
  function segment(p, x1, y1, x2, y2) {
    if (!zero(p)) { wideSegment(p, x1, y1, x2, y2); return; }
    zeroSegment(p, x1, y1, x2, y2, p.g.cap !== CAP_NOT_LAST, dashed(p) ? dasher(p.g, p.g.dashOffset) : null);
  }
  /*
   * A polyline: each joint drawn once, the dash carried across them, the last point drawn unless
   * CapNotLast -- or unless it closes the line on its first point (cfbLineSS, miZeroLine), so a closed
   * outline in GXxor has no hole at its start.
   */
  function polyline(p, pts) {
    if (!pts.length) return;
    if (!zero(p)) { for (let i = 1; i < pts.length; i++) wideSegment(p, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]); return; }
    const dash = dashed(p) ? dasher(p.g, p.g.dashOffset) : null;
    for (let i = 1; i < pts.length; i++) zeroSegment(p, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], false, dash);
    const [lx, ly] = pts[pts.length - 1];
    if (p.g.cap !== CAP_NOT_LAST && (lx !== pts[0][0] || ly !== pts[0][1] || pts.length === 2)) {
      if (dash) { if (dash.even()) p.put(lx, ly); else if (p.g.lineStyle === LINE.double) p.putBg(lx, ly); } else p.put(lx, ly);
    }
  }

  /*
   * A polygon's scanline fill by the GC's rule (even-odd, or winding), sampled as mi's polygon fill
   * samples: at the integer point (x, y) itself, a span from ceil(left) to before ceil(right), a row
   * through a vertex counted for the edge going down from it (top in, bottom out).
   */
  function fillPolygon(p, pts) {
    if (pts.length < 3) return;
    let ymin = Infinity, ymax = -Infinity;
    for (const [, y] of pts) { ymin = Math.min(ymin, y); ymax = Math.max(ymax, y); }
    const winding = p.g.rule === WINDING;
    // Whole scanlines: an arc's points are not integers, and a fractional row indexes no pixel.
    for (let y = Math.max(0, Math.floor(ymin)); y <= Math.min(p.h - 1, Math.ceil(ymax)); y++) {
      const yc = y, xs = [];
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
        if ((ay <= yc) !== (by <= yc)) xs.push([ax + (yc - ay) * (bx - ax) / (by - ay), by > ay ? 1 : -1]);
      }
      xs.sort((a, b) => a[0] - b[0]);
      if (!winding) {
        for (let i = 0; i + 1 < xs.length; i += 2) p.span(Math.ceil(xs[i][0]), Math.ceil(xs[i + 1][0]) - 1, y);
      } else {
        let wn = 0;
        for (let i = 0; i + 1 < xs.length; i++) {
          wn += xs[i][1];
          if (wn) p.span(Math.ceil(xs[i][0]), Math.ceil(xs[i + 1][0]) - 1, y);
        }
      }
    }
  }

  /* An arc's angles: X gives a start and an EXTENT, in 64ths of a degree, counter-clockwise. */
  const arcPoint = (x, y, w, h, deg) => {
    const a = deg * Math.PI / 180;
    return [Math.round(x + w / 2 + (w / 2) * Math.cos(a)), Math.round(y + h / 2 - (h / 2) * Math.sin(a))];
  };
  function drawArc(p, x, y, w, h, a1, a2) {
    const start = a1 / 64, extent = Math.max(-360, Math.min(360, a2 / 64));
    const steps = Math.max(8, Math.ceil(Math.abs(extent) / 360 * Math.PI * (w + h)));
    const pts = [];
    for (let i = 0; i <= steps; i++) pts.push(arcPoint(x, y, w, h, start + extent * i / steps));
    polyline(p, pts);
  }
  function fillArc(p, x, y, w, h, a1, a2) {
    // A pie slice (ArcPieSlice, the default arc_mode) is the centre and the arc's points; a chord the points.
    const start = a1 / 64, extent = Math.max(-360, Math.min(360, a2 / 64));
    const steps = Math.max(12, Math.ceil(Math.abs(extent) / 360 * Math.PI * (w + h)));
    const pts = Math.abs(extent) >= 360 || p.g.arcMode === 0 ? [] : [[x + w / 2, y + h / 2]];
    for (let i = 0; i <= steps; i++) {
      const a = (start + extent * i / steps) * Math.PI / 180;
      pts.push([x + w / 2 + (w / 2) * Math.cos(a), y + h / 2 - (h / 2) * Math.sin(a)]);
    }
    fillPolygon(p, pts);
  }

  // ---------------------------------------------------------------- fonts and text
  const fontsById = new Map();      // Font id -> font
  const structs = new Map();        // XFontStruct address -> { font, fid, perChar }
  let nextFont = FONT_BASE, defaultFont = undefined;
  /** A font by name: the font path's, or the VGA font for any name when there is no path. */
  function openFont(name) {
    const f = path ? path.open(name) : vga;
    if (!f) return 0;
    const id = nextFont++;
    fontsById.set(id, f);
    return id;
  }
  // The server's default font, a GC's until XSetFont: "fixed", as every X server starts with.
  function gcFont(g) {
    if (g.font && fontsById.has(g.font)) return fontsById.get(g.font);
    if (defaultFont === undefined) defaultFont = path ? path.open('fixed') : vga;
    return defaultFont;
  }
  /* The metrics a character is drawn and measured with: its own, else the default character's, else none. */
  function charInfo(f, code) {
    const g = f.glyph(code);
    if (!nonexistent(g)) return g;
    const dg = f.glyph(f.defaultChar);
    return nonexistent(dg) ? null : dg;
  }
  function textWidth(f, codes) { let w = 0; for (const c of codes) { const g = charInfo(f, c); if (g) w += g.w; } return w; }

  function glyphs(p, f, x, y, codes, put) {
    for (const c of codes) {
      const g = charInfo(f, c);
      if (!g) continue;
      const bits = g.bits(), gw = g.rb - g.lb, gh = g.asc + g.desc, ox = x + g.lb, oy = y - g.asc;
      for (let r = 0; r < gh; r++) for (let col = 0; col < gw; col++) if (bits[r * gw + col]) put(ox + col, oy + r);
      x += g.w;
    }
    return x;
  }
  /* PolyText: glyphs in the fill style. ImageText: the font's full height behind them first, in GXcopy. */
  function text(dr, gc, x, y, codes, image) {
    const p = plotter(dr, gc, { image });
    if (!p) return;
    const f = gcFont(p.g);
    if (!f) return;
    if (image) {
      const w = textWidth(f, codes);
      for (let yy = y - f.ascent; yy < y + f.descent; yy++) for (let xx = x; xx < x + w; xx++) p.pix(xx, yy, p.bg);
    }
    glyphs(p, f, x, y, codes, p.put);
  }

  /* XFontStruct (and its per_char) as XLoadQueryFont leaves them, made in guest memory in one write each. */
  function queryFont(fid) {
    const f = fontsById.get(fid >>> 0);
    if (!f) return 0;
    const st = new Uint8Array(80), v = new DataView(st.buffer);
    const charStruct = (at, m) => {
      v.setInt16(at, m.lb, true); v.setInt16(at + 2, m.rb, true); v.setInt16(at + 4, m.w, true);
      v.setInt16(at + 6, m.asc, true); v.setInt16(at + 8, m.desc, true); v.setUint16(at + 10, m.attr ?? 0, true);
    };
    v.setUint32(4, fid >>> 0, true);
    v.setUint32(8, f.direction, true);
    v.setUint32(12, f.min2, true); v.setUint32(16, f.max2, true); v.setUint32(20, f.min1, true); v.setUint32(24, f.max1, true);
    v.setInt32(28, f.allExist ? 1 : 0, true);
    v.setUint32(32, f.defaultChar, true);
    charStruct(44, f.inkMin); charStruct(56, f.inkMax);
    v.setInt32(72, f.ascent, true); v.setInt32(76, f.descent, true);
    // dix's QueryFont sends no per-character metrics for a font whose characters all measure the same.
    let perChar = 0;
    if (!constantMetrics(f)) {
      const n = (f.max1 - f.min1 + 1) * (f.max2 - f.min2 + 1), pc = new Uint8Array(n * 12), pv = new DataView(pc.buffer);
      let i = 0;
      for (let b1 = f.min1; b1 <= f.max1; b1++) for (let b2 = f.min2; b2 <= f.max2; b2++, i++) {
        const g = f.glyph((b1 << 8) | b2)?.ink;
        if (!g) continue;
        pv.setInt16(i * 12, g.lb, true); pv.setInt16(i * 12 + 2, g.rb, true); pv.setInt16(i * 12 + 4, g.w, true);
        pv.setInt16(i * 12 + 6, g.asc, true); pv.setInt16(i * 12 + 8, g.desc, true); pv.setUint16(i * 12 + 10, g.attr ?? 0, true);
      }
      perChar = M.rt.malloc(pc.length);
      M.u8.set(pc, perChar);
    }
    v.setUint32(68, perChar, true);
    const p = M.rt.malloc(80);
    M.u8.set(st, p);
    structs.set(p, { font: f, fid: fid >>> 0, perChar });
    return p;
  }
  const fontOfStruct = (fs) => structs.get(fs >>> 0)?.font ?? null;
  const codes8 = (s, n) => Array.from(bytes(s, Math.max(0, n | 0)));
  const codes16 = (s, n) => { const b = bytes(s, Math.max(0, n | 0) * 2), out = []; for (let i = 0; i + 1 < b.length; i += 2) out.push((b[i] << 8) | b[i + 1]); return out; };

  /*
   * XTextExtents (Xlib's XTextExt.c): the characters' metrics through CI_GET_CHAR_INFO -- per_char, or
   * min_bounds for every character in range when there is none; a missing one the default character's,
   * else skipped.
   */
  function extents(fs, codes) {
    const f = fontOfStruct(fs);
    const all = { lb: 0, rb: 0, w: 0, asc: 0, desc: 0, attr: 0 };
    if (!f) return { f: null, all };
    const constant = constantMetrics(f);
    const info = (c) => {
      const inRange = (c >> 8) >= f.min1 && (c >> 8) <= f.max1 && (c & 255) >= f.min2 && (c & 255) <= f.max2;
      if (constant) return inRange ? f.inkMin : (charInfo(f, f.defaultChar) ? f.inkMin : null);
      return charInfo(f, c)?.ink ?? null;
    };
    let n = 0;
    for (const c of codes) {
      const cs = info(c);
      if (!cs) continue;
      if (n++ === 0) Object.assign(all, { lb: cs.lb, rb: cs.rb, w: 0, asc: cs.asc, desc: cs.desc, attr: cs.attr ?? 0 });
      else {
        all.asc = Math.max(all.asc, cs.asc); all.desc = Math.max(all.desc, cs.desc);
        all.lb = Math.min(all.lb, all.w + cs.lb); all.rb = Math.max(all.rb, all.w + cs.rb);
      }
      all.w += cs.w;
    }
    return { f, all };
  }
  function writeExtents(fs, codes, dir, asc, desc, overall) {
    const { f, all } = extents(fs, codes);
    if (dir) dv().setInt32(dir, f ? f.direction : 0, true);
    if (asc) dv().setInt32(asc, f ? f.ascent : 0, true);
    if (desc) dv().setInt32(desc, f ? f.descent : 0, true);
    if (overall) {
      const o = new Uint8Array(12), v = new DataView(o.buffer);
      v.setInt16(0, all.lb, true); v.setInt16(2, all.rb, true); v.setInt16(4, all.w, true);
      v.setInt16(6, all.asc, true); v.setInt16(8, all.desc, true); v.setUint16(10, all.attr, true);
      M.u8.set(o, overall);
    }
    return 1;
  }

  // ---------------------------------------------------------------- guest data
  const str = (ptr, n) => String.fromCharCode(...bytes(ptr, Math.max(0, n | 0)));
  const shorts = (ptr, n) => { const b = bytes(ptr, n * 2); const out = new Int16Array(n); for (let i = 0; i < n; i++) out[i] = (b[2 * i] | (b[2 * i + 1] << 8)) << 16 >> 16; return out; };
  const points = (ptr, n, mode) => {      // XPoint is { short x, y }; CoordModePrevious is 1
    n = Math.max(0, n | 0);
    const s = shorts(ptr, n * 2), out = [];
    for (let i = 0; i < n; i++) {
      let x = s[2 * i], y = s[2 * i + 1];
      if (mode === 1 && i) { x = s16(x + out[i - 1][0]); y = s16(y + out[i - 1][1]); }
      out.push([x, y]);
    }
    return out;
  };
  // XRectangle is { short x, y; unsigned short width, height; }, XSegment { short x1, y1, x2, y2 }.
  const rects = (ptr, n) => { n = Math.max(0, n | 0); const s = shorts(ptr, n * 4), out = []; for (let i = 0; i < n; i++) out.push({ x: s[4 * i], y: s[4 * i + 1], w: u16(s[4 * i + 2]), h: u16(s[4 * i + 3]) }); return out; };
  /** X's colour specs: a name from rgb.txt, or #rgb/#rrggbb/#rrrrggggbbbb, or rgb:r/g/b. */
  function parseColor(spec) {
    const s = spec.trim().toLowerCase();
    if (s.startsWith('#')) {
      const hex = s.slice(1), n = hex.length / 3;
      if (![1, 2, 3, 4].includes(n) || /[^0-9a-f]/.test(hex)) return null;
      const part = (i) => parseInt(hex.slice(i * n, i * n + n), 16) / (16 ** n - 1);
      return [part(0), part(1), part(2)].map((v) => Math.round(v * 65535));
    }
    const m = /^rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})$/.exec(s);
    if (m) return m.slice(1).map((h) => Math.round(parseInt(h, 16) / (16 ** h.length - 1) * 65535));
    const v = NAMED[s.replace(/\s+/g, '')];
    return v === undefined ? null : [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => c * 257);
  }
  /* XColor is { unsigned long pixel; unsigned short red, green, blue; char flags, pad; }. */
  function fillColor(ptr, [r, g, b]) {
    dv().setUint16(ptr + 4, r, true); dv().setUint16(ptr + 6, g, true); dv().setUint16(ptr + 8, b, true);
    dv().setUint32(ptr, ((r >> 8) << 16) | ((g >> 8) << 8) | (b >> 8), true);
    M.u8[ptr + 10] = 7;                 // DoRed | DoGreen | DoBlue
  }
  function applyGCValues(g, mask, ptr) {
    if (!ptr || !mask) return;
    const b = bytes(ptr, 92), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const i32 = (k) => v.getInt32(GCV[k], true), u32 = (k) => v.getUint32(GCV[k], true);
    const set = {
      function: () => { g.fn = i32('function') & 15; }, plane_mask: () => { g.pm = u32('plane_mask'); },
      foreground: () => { g.fg = u32('foreground'); }, background: () => { g.bg = u32('background'); },
      line_width: () => { g.lw = i32('line_width'); }, line_style: () => { g.lineStyle = i32('line_style'); },
      cap_style: () => { g.cap = i32('cap_style'); }, join_style: () => { g.join = i32('join_style'); },
      fill_style: () => { g.fill = i32('fill_style'); }, fill_rule: () => { g.rule = i32('fill_rule'); },
      tile: () => { g.tile = u32('tile'); }, stipple: () => { g.stipple = u32('stipple'); },
      ts_x_origin: () => { g.tsx = i32('ts_x_origin'); }, ts_y_origin: () => { g.tsy = i32('ts_y_origin'); },
      font: () => { g.font = u32('font'); }, subwindow_mode: () => { g.subwindow = i32('subwindow_mode'); },
      graphics_exposures: () => { g.exposures = i32('graphics_exposures'); },
      clip_x_origin: () => { g.clipX = i32('clip_x_origin'); }, clip_y_origin: () => { g.clipY = i32('clip_y_origin'); },
      clip_mask: () => { g.clipMask = u32('clip_mask'); g.clipRects = null; },
      dash_offset: () => { g.dashOffset = i32('dash_offset'); },
      dashes: () => { const d = b[GCV.dashes]; g.dashes = [d, d]; },
      arc_mode: () => { g.arcMode = i32('arc_mode'); },
    };
    GC_FIELDS.forEach((k, i) => { if (mask & (1 << i)) set[k](); });
  }
  function gcValues(g, mask, ptr) {
    const vals = { function: g.fn, plane_mask: g.pm, foreground: g.fg, background: g.bg, line_width: g.lw, line_style: g.lineStyle,
      cap_style: g.cap, join_style: g.join, fill_style: g.fill, fill_rule: g.rule, tile: g.tile, stipple: g.stipple,
      ts_x_origin: g.tsx, ts_y_origin: g.tsy, font: g.font, subwindow_mode: g.subwindow, graphics_exposures: g.exposures,
      clip_x_origin: g.clipX, clip_y_origin: g.clipY, clip_mask: g.clipMask, dash_offset: g.dashOffset, arc_mode: g.arcMode };
    GC_FIELDS.forEach((k, i) => {
      if (!(mask & (1 << i))) return;
      if (k === 'dashes') M.u8[ptr + GCV.dashes] = g.dashes[0];
      else dv().setUint32(ptr + GCV[k], vals[k] >>> 0, true);
    });
  }
  function newPixmap(w, h, depth) {
    const id = nextPixmap++;
    drawables.set(id, { addr: 0, px: null, w: Math.max(1, w | 0), h: Math.max(1, h | 0), depth: depth | 0, bg: 0, window: false });
    return id;
  }
  /* XBitmap data: rows of (w+7)/8 bytes, the first pixel in each byte's LOW bit (LSBFirst). */
  function bitmapPixmap(data, w, h, fg, bg, depth) {
    const id = newPixmap(w, h, depth), d = surface(id), px = pixels(d), bpr = ((w >>> 0) + 7) >> 3, b = bytes(data, bpr * (h >>> 0));
    for (let y = 0; y < d.h; y++) for (let x = 0; x < d.w; x++) px[y * d.w + x] = 0xff000000 | ((b[y * bpr + (x >> 3)] >> (x & 7)) & 1 ? fg : bg);
    return id;
  }
  /* The source rectangle of a copy, read before anything is written (src may be dst, overlapping). */
  function grab(s, sx, sy, w, h) {
    const sp = pixels(s), out = new Int32Array(w * h).fill(-1);
    for (let y = 0; y < h; y++) {
      const ys = sy + y;
      if (ys < 0 || ys >= s.h) continue;
      for (let x = 0; x < w; x++) { const xs = sx + x; if (xs >= 0 && xs < s.w) out[y * w + x] = sp[ys * s.w + xs] & 0xffffff; }
    }
    return out;
  }

  // ---------------------------------------------------------------- the requests
  const api = {
    XDefaultGC: () => DEFAULT_GC,
    XCreateGC: (_d, _dr, mask, values) => {
      const id = nextGC++, g = newGC();
      applyGCValues(g, mask >>> 0, values);
      gcs.set(id, g);
      return id;
    },
    XChangeGC: (_d, gc, mask, values) => { applyGCValues(gcOf(gc), mask >>> 0, values); return 1; },
    XGetGCValues: (_d, gc, mask, values) => { gcValues(gcOf(gc), mask >>> 0, values); return 1; },
    XCopyGC: (_d, src, mask, dst) => {
      const s = gcOf(src), t = gcOf(dst);
      GC_FIELDS.forEach((k, i) => { if (mask & (1 << i)) for (const f of GC_KEYS[k]) t[f] = Array.isArray(s[f]) ? [...s[f]] : s[f]; });
      return 1;
    },
    XFreeGC: (_d, gc) => { if ((gc >>> 0) !== DEFAULT_GC) gcs.delete(gc >>> 0); return 1; },
    XGContextFromGC: (gc) => gc >>> 0,
    XSetForeground: (_d, gc, pixel) => { gcOf(gc).fg = pixel >>> 0; return 1; },
    XSetBackground: (_d, gc, pixel) => { gcOf(gc).bg = pixel >>> 0; return 1; },
    XSetFunction: (_d, gc, fn) => { gcOf(gc).fn = fn & 15; return 1; },
    XSetPlaneMask: (_d, gc, pm) => { gcOf(gc).pm = pm >>> 0; return 1; },
    XSetState: (_d, gc, fg, bg, fn, pm) => { Object.assign(gcOf(gc), { fg: fg >>> 0, bg: bg >>> 0, fn: fn & 15, pm: pm >>> 0 }); return 1; },
    XSetLineAttributes: (_d, gc, width, style, cap, join) => { Object.assign(gcOf(gc), { lw: width | 0, lineStyle: style | 0, cap: cap | 0, join: join | 0 }); return 1; },
    XSetDashes: (_d, gc, offset, list, n) => { const g = gcOf(gc); g.dashOffset = offset | 0; g.dashes = Array.from(bytes(list, Math.max(0, n | 0))); return 1; },
    XSetFillStyle: (_d, gc, style) => { gcOf(gc).fill = style | 0; return 1; },
    XSetFillRule: (_d, gc, rule) => { gcOf(gc).rule = rule | 0; return 1; },
    XSetArcMode: (_d, gc, mode) => { gcOf(gc).arcMode = mode | 0; return 1; },
    XSetTile: (_d, gc, tile) => { gcOf(gc).tile = tile >>> 0; return 1; },
    XSetStipple: (_d, gc, stipple) => { gcOf(gc).stipple = stipple >>> 0; return 1; },
    XSetTSOrigin: (_d, gc, x, y) => { Object.assign(gcOf(gc), { tsx: x | 0, tsy: y | 0 }); return 1; },
    XSetFont: (_d, gc, fid) => { gcOf(gc).font = fid >>> 0; return 1; },
    XSetClipOrigin: (_d, gc, x, y) => { Object.assign(gcOf(gc), { clipX: x | 0, clipY: y | 0 }); return 1; },
    XSetClipMask: (_d, gc, mask) => { Object.assign(gcOf(gc), { clipMask: mask >>> 0, clipRects: null }); return 1; },
    XSetClipRectangles: (_d, gc, x, y, rs, n) => { Object.assign(gcOf(gc), { clipX: x | 0, clipY: y | 0, clipMask: 0, clipRects: rects(rs, n) }); return 1; },
    XSetGraphicsExposures: (_d, gc, on) => { gcOf(gc).exposures = on | 0; return 1; },
    XSetSubwindowMode: (_d, gc, mode) => { gcOf(gc).subwindow = mode | 0; return 1; },

    XCreatePixmap: (_d, _dr, w, h, depth) => newPixmap(w, h, depth),
    XFreePixmap: (_d, id) => {
      const d = drawables.get(id >>> 0);
      if (d?.addr) M.rt.free(d.addr);
      drawables.delete(id >>> 0);
      return 1;
    },
    XCreateBitmapFromData: (_d, _dr, data, w, h) => bitmapPixmap(data, w, h, 1, 0, 1),
    XCreatePixmapFromBitmapData: (_d, _dr, data, w, h, fg, bg, depth) => {
      const mask = (depth | 0) === 1 ? 1 : 0xffffff;
      return bitmapPixmap(data, w, h, fg & mask, bg & mask, depth);
    },

    XDrawPoint: (_d, dr, gc, x, y) => { plotter(dr, gc)?.put(s16(x), s16(y)); return 1; },
    XDrawPoints: (_d, dr, gc, pts, n, mode) => {
      const p = plotter(dr, gc);
      if (p) for (const [x, y] of points(pts, n, mode)) p.put(x, y);
      return 1;
    },
    XDrawLine: (_d, dr, gc, x0, y0, x1, y1) => { const p = plotter(dr, gc); if (p) segment(p, s16(x0), s16(y0), s16(x1), s16(y1)); return 1; },
    XDrawLines: (_d, dr, gc, pts, n, mode) => { const p = plotter(dr, gc); if (p) polyline(p, points(pts, n, mode)); return 1; },
    XDrawSegments: (_d, dr, gc, segs, n) => {
      const p = plotter(dr, gc);
      if (p) { const s = shorts(segs, Math.max(0, n | 0) * 4); for (let i = 0; i < s.length; i += 4) segment(p, s[i], s[i + 1], s[i + 2], s[i + 3]); }
      return 1;
    },
    // An outline covers w+1 by h+1 pixels (a closed polyline, as miPolyRectangle draws a thin one), a fill w by h.
    XDrawRectangle: (_d, dr, gc, x, y, w, h) => {
      const p = plotter(dr, gc);
      if (p) {
        x = s16(x); y = s16(y); w = u16(w); h = u16(h);
        polyline(p, [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]);
      }
      return 1;
    },
    XDrawRectangles: (_d, dr, gc, rs, n) => { for (const r of rects(rs, n)) api.XDrawRectangle(0, dr, gc, r.x, r.y, r.w, r.h); return 1; },
    XFillRectangle: (_d, dr, gc, x, y, w, h) => {
      const p = plotter(dr, gc);
      if (p) { x = s16(x); y = s16(y); w = u16(w); h = u16(h); for (let yy = y; yy < y + h; yy++) p.span(x, x + w - 1, yy); }
      return 1;
    },
    XFillRectangles: (_d, dr, gc, rs, n) => { for (const r of rects(rs, n)) api.XFillRectangle(0, dr, gc, r.x, r.y, r.w, r.h); return 1; },
    XFillPolygon: (_d, dr, gc, pts, n, _shape, mode) => { const p = plotter(dr, gc); if (p) fillPolygon(p, points(pts, n, mode)); return 1; },
    XDrawArc: (_d, dr, gc, x, y, w, h, a1, a2) => { const p = plotter(dr, gc); if (p) drawArc(p, s16(x), s16(y), u16(w), u16(h), a1 | 0, a2 | 0); return 1; },
    XFillArc: (_d, dr, gc, x, y, w, h, a1, a2) => { const p = plotter(dr, gc); if (p) fillArc(p, s16(x), s16(y), u16(w), u16(h), a1 | 0, a2 | 0); return 1; },
    // XArc is { short x, y; unsigned short width, height; short angle1, angle2; }.
    XDrawArcs: (_d, dr, gc, arcs, n) => { const s = shorts(arcs, Math.max(0, n | 0) * 6); for (let i = 0; i < s.length; i += 6) api.XDrawArc(0, dr, gc, s[i], s[i + 1], s[i + 2], s[i + 3], s[i + 4], s[i + 5]); return 1; },
    XFillArcs: (_d, dr, gc, arcs, n) => { const s = shorts(arcs, Math.max(0, n | 0) * 6); for (let i = 0; i < s.length; i += 6) api.XFillArc(0, dr, gc, s[i], s[i + 1], s[i + 2], s[i + 3], s[i + 4], s[i + 5]); return 1; },
    XDrawString: (_d, dr, gc, x, y, s, n) => { text(dr, gc, s16(x), s16(y), codes8(s, n), false); return 1; },
    XDrawImageString: (_d, dr, gc, x, y, s, n) => { text(dr, gc, s16(x), s16(y), codes8(s, n), true); return 1; },
    XDrawString16: (_d, dr, gc, x, y, s, n) => { text(dr, gc, s16(x), s16(y), codes16(s, n), false); return 1; },
    XDrawImageString16: (_d, dr, gc, x, y, s, n) => { text(dr, gc, s16(x), s16(y), codes16(s, n), true); return 1; },
    // XTextItem is { char *chars; int nchars; int delta; Font font; }: each item moves by delta, may change font.
    XDrawText: (_d, dr, gc, x, y, items, n) => {
      const p = plotter(dr, gc);
      if (!p) return 1;
      x = s16(x); y = s16(y);
      for (let i = 0; i < (n | 0); i++) {
        const it = items + i * 16, fid = dv().getUint32(it + 12, true);
        if (fid) p.g.font = fid;
        x += dv().getInt32(it + 8, true);
        const f = gcFont(p.g);
        if (f) x = glyphs(p, f, x, y, codes8(dv().getUint32(it, true), dv().getInt32(it + 4, true)), p.put);
      }
      return 1;
    },

    XClearArea: (_d, w, x, y, cw, ch) => {
      const d = surface(w);
      if (!d) return 1;
      touch(d);
      x = s16(x); y = s16(y);
      // A zero width or height means "to the edge of the window" (XClearArea(3)).
      const x1 = u16(cw) ? x + u16(cw) : d.w, y1 = u16(ch) ? y + u16(ch) : d.h;
      const px = pixels(d), bg = 0xff000000 | d.bg;
      for (let yy = Math.max(0, y); yy < Math.min(d.h, y1); yy++) px.fill(bg, yy * d.w + Math.max(0, x), yy * d.w + Math.min(d.w, x1));
      return 1;
    },
    XClearWindow: (d, w) => api.XClearArea(d, w, 0, 0, 0, 0),
    XSetWindowBackground: (_d, w, pixel) => { const d = drawables.get(w >>> 0); if (d) d.bg = pixel & 0xffffff; return 1; },

    // The source's pixels through the GC's function, plane mask and clip; none from outside the source.
    XCopyArea: (_d, src, dst, gc, sx, sy, w, h, dx, dy) => {
      const s = surface(src), p = s && plotter(dst, gc);
      if (!p) return 1;
      w = u16(w); h = u16(h); dx = s16(dx); dy = s16(dy);
      const box = grab(s, s16(sx), s16(sy), w, h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = box[y * w + x]; if (v >= 0) p.pix(dx + x, dy + y, v & p.mask); }
      return 1;
    },
    // One plane of the source as an opaque stipple: the foreground where its bit is 1, the background where 0.
    XCopyPlane: (_d, src, dst, gc, sx, sy, w, h, dx, dy, plane) => {
      const s = surface(src), p = s && plotter(dst, gc);
      if (!p) return 1;
      w = u16(w); h = u16(h); dx = s16(dx); dy = s16(dy);
      const box = grab(s, s16(sx), s16(sy), w, h), bit = plane >>> 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = box[y * w + x]; if (v >= 0) p.pix(dx + x, dy + y, (v & bit) ? p.fg : p.bg); }
      return 1;
    },
    // ZPixmap only, 32 bits a pixel (the TrueColor layout): an XImage the program owns, as Xlib's.
    XGetImage: (d, dr, x, y, w, h, planeMask, format) => {
      const s = surface(dr);
      if (!s || (format | 0) !== 2) return 0;
      w = u16(w); h = u16(h); x = s16(x); y = s16(y);
      const data = M.rt.malloc(Math.max(4, w * h * 4)), out = new Uint8Array(w * h * 4), sp = pixels(s), pm = planeMask >>> 0;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const xs = x + i, ys = y + j;
        const v = xs >= 0 && ys >= 0 && xs < s.w && ys < s.h ? sp[ys * s.w + xs] & 0xffffff & pm : 0, o = (j * w + i) * 4;
        out[o] = v & 255; out[o + 1] = (v >> 8) & 255; out[o + 2] = (v >> 16) & 255;
      }
      M.u8.set(out, data);
      return M.rt.XCreateImage(d, 0, 24, 2, 0, data, w, h, 32, w * 4);
    },

    XAllocColor: (_d, _cmap, c) => {
      fillColor(c, [dv().getUint16(c + 4, true), dv().getUint16(c + 6, true), dv().getUint16(c + 8, true)]);
      return 1;
    },
    XParseColor: (_d, _cmap, spec, c) => { const rgb = parseColor(M.mod.cstr(spec)); if (!rgb) return 0; fillColor(c, rgb); return 1; },
    XLookupColor: (_d, _cmap, spec, exact, screen) => {
      const rgb = parseColor(M.mod.cstr(spec));
      if (!rgb) return 0;
      if (exact) fillColor(exact, rgb);
      if (screen) fillColor(screen, rgb);
      return 1;
    },
    XAllocNamedColor: (_d, _cmap, spec, screen, exact) => {
      const rgb = parseColor(M.mod.cstr(spec));
      if (!rgb) return 0;
      if (screen) fillColor(screen, rgb);
      if (exact) fillColor(exact, rgb);
      return 1;
    },

    XLoadFont: (_d, name) => openFont(M.mod.cstr(name)),
    XQueryFont: (_d, fid) => queryFont(fid),
    XLoadQueryFont: (_d, name) => { const id = openFont(M.mod.cstr(name)); return id ? queryFont(id) : 0; },
    XUnloadFont: (_d, fid) => { fontsById.delete(fid >>> 0); return 1; },
    XFreeFont: (_d, fs) => {
      const s = structs.get(fs >>> 0);
      if (s) { if (s.perChar) M.rt.free(s.perChar); M.rt.free(fs >>> 0); structs.delete(fs >>> 0); fontsById.delete(s.fid); }
      return 1;
    },
    XGetFontProperty: () => 0,
    XTextWidth: (fs, s, n) => { const f = fontOfStruct(fs); return f ? extents(fs, codes8(s, n)).all.w : 8 * (n | 0); },
    XTextWidth16: (fs, s, n) => extents(fs, codes16(s, n)).all.w,
    XTextExtents: (fs, s, n, dir, asc, desc, overall) => writeExtents(fs, codes8(s, n), dir, asc, desc, overall),
    XTextExtents16: (fs, s, n, dir, asc, desc, overall) => writeExtents(fs, codes16(s, n), dir, asc, desc, overall),
    // The server's answer for a font id is the client's for its XFontStruct: the same metrics.
    XQueryTextExtents: (_d, fid, s, n, dir, asc, desc, overall) => {
      let fs = [...structs].find(([, v]) => v.fid === (fid >>> 0))?.[0];
      if (!fs) fs = queryFont(fid);
      return writeExtents(fs, codes8(s, n), dir, asc, desc, overall);
    },
    // char ** of the names a pattern matches, in guest memory; XFreeFontNames gives it back.
    XListFonts: (_d, pattern, max, count) => {
      const names = path ? path.list(M.mod.cstr(pattern), max | 0) : (vga ? ['fixed'] : []);
      if (count) dv().setInt32(count, names.length, true);
      if (!names.length) return 0;
      const arr = M.rt.malloc(4 * names.length);
      names.forEach((nm, i) => {
        const b = new TextEncoder().encode(nm + '\0'), p = M.rt.malloc(b.length);
        M.u8.set(b, p);
        dv().setUint32(arr + 4 * i, p, true);
      });
      return arr;
    },
    XFreeFontNames: () => 1,
  };

  return {
    api,
    /** A window, as XCreateWindow describes it: its size and background, no pixels yet. */
    addWindow(id, w, h, bg) { drawables.set(id >>> 0, { addr: 0, px: null, w: Math.max(1, w | 0), h: Math.max(1, h | 0), depth: 24, bg: bg & 0xffffff, window: true }); },
    window: (id) => drawables.get(id >>> 0),
    /** A drawable's pixels (0xff000000 | value, a Uint32Array), wherever they live, or null before any. */
    pixels: (id) => { const d = drawables.get(id >>> 0); return d && (d.addr || d.px) ? pixels(d) : null; },
    /* Mapping shows the window: its background, before the client has drawn anything (its Expose). */
    map(id) { if (surface(id)?.window) dirty = true; },
    /** An image put into a drawable that has pixels: converted to the surface (8-bit through the palette). */
    putImage(id, data, iw, ih, bpl, bpp, sx, sy, dx, dy, w, h, palette) {
      const t = surface(id);
      if (!t) return false;
      if (t.window) dirty = true;
      const tp = pixels(t);
      // The clipped span, once: the columns both the image and the drawable hold.
      const x0 = Math.max(0, -sx, -dx), x1 = Math.min(w, iw - sx, t.w - dx);
      if (x1 <= x0) return true;
      // An 8-bit put converts through a 256-entry table, not three palette reads a pixel.
      let lut = null;
      if (bpp === 8) {
        lut = new Uint32Array(256);
        for (let i = 0; i < 256; i++) lut[i] = 0xff000000 | (palette[i * 3] << 16) | (palette[i * 3 + 1] << 8) | palette[i * 3 + 2];
      }
      /*
       * THE PENS, beside the colours, for a window only 8-bit puts have filled: on a PseudoColor
       * visual the screen shows pens through the colormap, so storing new colours recolours what is
       * already there (recolour). Abuse puts its menu icons during a fade-in; converted once, they
       * stayed as dark as the fade's first step. A put that starts the window whole begins the record.
       */
      if (lut && t.window && !t.idx && w >= t.w && h >= t.h && sx === 0 && sy === 0 && dx === 0 && dy === 0) t.idx = new Uint8Array(t.w * t.h);
      else if (!lut) t.idx = null;
      const idx = t.idx, unit = bpp === 8 ? 1 : 4;
      for (let y = 0; y < h; y++) {
        const ys = sy + y, yt = dy + y;
        if (ys < 0 || ys >= ih || yt < 0 || yt >= t.h) continue;
        // The row's pixels in one read (a paged host answers subarray with a copy, not a byte at a time).
        const row = bytes(data + ys * bpl + (sx + x0) * unit, (x1 - x0) * unit), dst = yt * t.w + dx;
        if (lut) {
          for (let x = x0; x < x1; x++) tp[dst + x] = lut[row[x - x0]];
          if (idx) idx.set(row, dst + x0);
        } else for (let x = x0, o = 0; x < x1; x++, o += 4) tp[dst + x] = 0xff000000 | (row[o + 2] << 16) | (row[o + 1] << 8) | row[o];
      }
      return true;
    },
    /** New colours for the pens: every window that holds pens shows them (see putImage). */
    recolour(palette) {
      let lut = null;
      for (const d of drawables.values()) {
        if (!d.window || !d.idx || !(d.addr || d.px)) continue;
        if (!lut) {
          lut = new Uint32Array(256);
          for (let i = 0; i < 256; i++) lut[i] = 0xff000000 | (palette[i * 3] << 16) | (palette[i * 3 + 1] << 8) | palette[i * 3 + 2];
        }
        const tp = pixels(d), idx = d.idx;
        for (let i = 0; i < idx.length; i++) tp[i] = lut[idx[i]];
        dirty = true;
      }
    },
    /** Whether a window has been drawn into since the last call, and so has a frame to show. */
    takeDirty() { const d = dirty; dirty = false; return d; },
  };
}
