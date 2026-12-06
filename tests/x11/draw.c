/*
 * draw.c -- the core drawing requests, each scene drawn into a 24-bit pixmap and read back with
 * XGetImage, printed as run-length rows. tools/gate-x11-draw.mjs builds it twice: with the oracle's
 * gcc against the real libX11, run on Xvfb (TrueColor, depth 24), and with PRISM on src/env/x11-draw.js.
 * The two outputs must be the same text.
 *
 * Pixel values are given as numbers (0xRRGGBB), never allocated: on a TrueColor visual of depth 24
 * the value IS the colour, on both sides.
 */
#include <stdio.h>
#include <string.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>

static Display *dpy;
static Window root;
static GC gc;

static Pixmap scene(int w, int h) {
  Pixmap p = XCreatePixmap(dpy, root, w, h, 24);
  XGCValues v;
  v.function = GXcopy; v.plane_mask = AllPlanes; v.foreground = 0x101010; v.background = 0xffffff;
  v.line_width = 0; v.line_style = LineSolid; v.cap_style = CapButt; v.join_style = JoinMiter;
  v.fill_style = FillSolid; v.fill_rule = EvenOddRule; v.arc_mode = ArcPieSlice;
  v.ts_x_origin = 0; v.ts_y_origin = 0; v.clip_x_origin = 0; v.clip_y_origin = 0; v.dash_offset = 0; v.dashes = 4;
  XChangeGC(dpy, gc, GCFunction | GCPlaneMask | GCForeground | GCBackground | GCLineWidth | GCLineStyle | GCCapStyle |
            GCJoinStyle | GCFillStyle | GCFillRule | GCArcMode | GCTileStipXOrigin | GCTileStipYOrigin |
            GCClipXOrigin | GCClipYOrigin | GCDashOffset | GCDashList, &v);
  XSetClipMask(dpy, gc, None);
  XFillRectangle(dpy, p, gc, 0, 0, w, h);
  XSetForeground(dpy, gc, 0x000000);
  return p;
}

static void dump(const char *name, Pixmap p, int w, int h) {
  XImage *img = XGetImage(dpy, p, 0, 0, w, h, AllPlanes, ZPixmap);
  int x, y;
  printf("scene %s %dx%d\n", name, w, h);
  for (y = 0; y < h; y++) {
    unsigned *row = (unsigned *)(img->data + y * img->bytes_per_line);
    unsigned last = row[0] & 0xffffff;
    int n = 0;
    for (x = 0; x <= w; x++) {
      unsigned v = x < w ? row[x] & 0xffffff : ~0u;
      if (x < w && v == last) { n++; continue; }
      printf("%x*%d%s", last, n, x < w ? " " : "\n");
      last = v; n = 1;
    }
  }
  XDestroyImage(img);
  XFreePixmap(dpy, p);
}

/* Zero-width lines from a centre to every point of a square's border: every slope, every octant. */
static void lines_fan(void) {
  int w = 81, h = 81, i;
  Pixmap p = scene(w, h);
  for (i = 0; i <= 80; i += 3) {
    XSetForeground(dpy, gc, 0x000000 + i);
    XDrawLine(dpy, p, gc, 40, 40, i, 0);
    XDrawLine(dpy, p, gc, 40, 40, i, 80);
    XDrawLine(dpy, p, gc, 40, 40, 0, i);
    XDrawLine(dpy, p, gc, 40, 40, 80, i);
  }
  dump("lines-fan", p, w, h);
}

/* The ties: lines whose minor step lands exactly half way, both directions, all eight octants. */
static void lines_ties(void) {
  int w = 96, h = 96, k, s;
  Pixmap p = scene(w, h);
  XSetFunction(dpy, gc, GXxor);
  XSetForeground(dpy, gc, 0x0000ff);
  for (k = 1; k <= 7; k++) for (s = 0; s < 8; s++) {
    int cx = 6 + (s % 4) * 24, cy = 6 + (s / 4) * 48 + (k - 1) * 5;
    int dx = 2 * k + 1, dy = 1;
    int sx = (s & 1) ? -1 : 1, sy = (s & 2) ? -1 : 1;
    if (s & 4) { int t = dx; dx = dy; dy = t; }
    if (sx < 0) cx += 14;
    if (sy < 0) cy += 3;
    XDrawLine(dpy, p, gc, cx, cy, cx + sx * dx, cy + sy * dy);
    XDrawLine(dpy, p, gc, cx + 2, cy + 1, cx + 2 + sx * 2 * k, cy + 1 + sy * k);
  }
  dump("lines-ties", p, w, h);
}

/* Lines that leave the drawable: a clipped Bresenham keeps the error term of the unclipped one. */
static void lines_clipped(void) {
  int w = 64, h = 48;
  Pixmap p = scene(w, h);
  XDrawLine(dpy, p, gc, -37, -5, 100, 41);
  XDrawLine(dpy, p, gc, 70, -20, -9, 60);
  XDrawLine(dpy, p, gc, 10, -100, 30, 200);
  XDrawLine(dpy, p, gc, -1000, 10, 1000, 13);
  dump("lines-clipped", p, w, h);
}

/* XOR shows what is drawn twice: a polyline's joints (one passing its start again), segments, CapNotLast. */
static void lines_xor(void) {
  int w = 64, h = 48;
  XPoint pts[6] = { { 5, 5 }, { 40, 9 }, { 30, 30 }, { 8, 40 }, { 5, 5 }, { 50, 44 } };
  XSegment segs[3] = { { 2, 44, 20, 44 }, { 20, 44, 20, 30 }, { 22, 22, 22, 22 } };
  Pixmap p = scene(w, h);
  XSetFunction(dpy, gc, GXxor);
  XSetForeground(dpy, gc, 0x00ff00);
  XDrawLines(dpy, p, gc, pts, 6, CoordModeOrigin);
  XDrawSegments(dpy, p, gc, segs, 3);
  XSetLineAttributes(dpy, gc, 0, LineSolid, CapNotLast, JoinMiter);
  XDrawLine(dpy, p, gc, 30, 40, 50, 30);
  XDrawLine(dpy, p, gc, 50, 30, 30, 40);
  XDrawPoint(dpy, p, gc, 33, 15);
  XDrawLine(dpy, p, gc, 33, 15, 33, 15);
  dump("lines-xor", p, w, h);
}

/* A closed polyline and a thin rectangle in GXxor: whether the closing point is drawn twice. */
static void closed_xor(void) {
  int w = 64, h = 24;
  XPoint closed[5] = { { 45, 4 }, { 60, 4 }, { 60, 20 }, { 45, 20 }, { 45, 4 } };
  Pixmap p = scene(w, h);
  XSetFunction(dpy, gc, GXxor);
  XSetForeground(dpy, gc, 0x00ff00);
  XDrawLines(dpy, p, gc, closed, 5, CoordModeOrigin);
  XDrawRectangle(dpy, p, gc, 26, 2, 12, 6);
  dump("closed-xor", p, w, h);
}

static void dashes(void) {
  int w = 80, h = 60;
  char odd[3] = { 3, 1, 2 };
  XPoint pts[4] = { { 4, 30 }, { 40, 34 }, { 44, 56 }, { 76, 40 } };
  Pixmap p = scene(w, h);
  XSetForeground(dpy, gc, 0xff0000);
  XSetBackground(dpy, gc, 0x0000ff);
  XSetLineAttributes(dpy, gc, 0, LineOnOffDash, CapButt, JoinMiter);
  XDrawLine(dpy, p, gc, 2, 2, 77, 2);
  XDrawLine(dpy, p, gc, 2, 6, 77, 20);
  XDrawLine(dpy, p, gc, 77, 24, 2, 9);
  XSetDashes(dpy, gc, 1, odd, 3);
  XDrawLines(dpy, p, gc, pts, 4, CoordModeOrigin);
  XSetLineAttributes(dpy, gc, 0, LineDoubleDash, CapButt, JoinMiter);
  XDrawLine(dpy, p, gc, 2, 26, 77, 26);
  XDrawRectangle(dpy, p, gc, 50, 44, 20, 10);
  XDrawLine(dpy, p, gc, 70, 4, 60, 50);
  dump("dashes", p, w, h);
}

static void functions(void) {
  int w = 64, h = 36, f;
  Pixmap p = scene(w, h);
  for (f = 0; f < 16; f++) {
    XSetFunction(dpy, gc, GXcopy);
    XSetForeground(dpy, gc, 0x3c5aa5);
    XFillRectangle(dpy, p, gc, (f % 8) * 8, (f / 8) * 18, 8, 12);
    XSetFunction(dpy, gc, f);
    XSetForeground(dpy, gc, 0x96f00f);
    XSetPlaneMask(dpy, gc, f & 1 ? 0xffffff : 0xf0f0f0);
    XFillRectangle(dpy, p, gc, (f % 8) * 8 + 2, (f / 8) * 18 + 4, 6, 12);
  }
  XSetPlaneMask(dpy, gc, AllPlanes);
  dump("functions", p, w, h);
}

static unsigned char checker_bits[] = { 0x33, 0x33, 0xcc, 0xcc, 0x01, 0x80, 0xff, 0x0f };   /* 16x4 */
static unsigned char mask_bits[] = { 0x18, 0x3c, 0x7e, 0xff, 0xff, 0x7e, 0x3c, 0x18 };       /* 8x8 */

static void fills(void) {
  int w = 72, h = 56;
  XPoint tri[3] = { { 40, 30 }, { 70, 34 }, { 50, 54 } };
  Pixmap tile = XCreatePixmap(dpy, root, 5, 3, 24);
  Pixmap stip = XCreateBitmapFromData(dpy, root, (char *)checker_bits, 16, 4);
  Pixmap p = scene(w, h);
  XSetForeground(dpy, gc, 0x112233); XFillRectangle(dpy, tile, gc, 0, 0, 5, 3);
  XSetForeground(dpy, gc, 0xaa00cc); XDrawLine(dpy, tile, gc, 0, 0, 4, 2);
  XSetForeground(dpy, gc, 0x00ee00); XDrawPoint(dpy, tile, gc, 4, 0);
  XSetFillStyle(dpy, gc, FillTiled);
  XSetTile(dpy, gc, tile);
  XSetTSOrigin(dpy, gc, 3, 1);
  XFillRectangle(dpy, p, gc, 1, 1, 30, 20);
  XSetForeground(dpy, gc, 0xff0000);
  XSetBackground(dpy, gc, 0x0000ff);
  XSetFillStyle(dpy, gc, FillStippled);
  XSetStipple(dpy, gc, stip);
  XSetTSOrigin(dpy, gc, -2, 7);
  XFillRectangle(dpy, p, gc, 34, 1, 36, 22);
  XDrawLine(dpy, p, gc, 2, 50, 30, 26);
  XSetFillStyle(dpy, gc, FillOpaqueStippled);
  XFillRectangle(dpy, p, gc, 1, 24, 30, 14);
  XFillPolygon(dpy, p, gc, tri, 3, Convex, CoordModeOrigin);
  XSetFillStyle(dpy, gc, FillSolid);
  dump("fills", p, w, h);
  XFreePixmap(dpy, tile);
  XFreePixmap(dpy, stip);
}

/* A self-intersecting star, by the even-odd rule and by the winding rule. */
static void polygons(void) {
  int w = 72, h = 34, i;
  XPoint star[5] = { { 16, 1 }, { 26, 31 }, { 1, 12 }, { 31, 12 }, { 6, 31 } };
  Pixmap p = scene(w, h);
  XSetForeground(dpy, gc, 0x2060a0);
  XFillPolygon(dpy, p, gc, star, 5, Complex, CoordModeOrigin);
  for (i = 0; i < 5; i++) star[i].x += 36;
  XSetFillRule(dpy, gc, WindingRule);
  XFillPolygon(dpy, p, gc, star, 5, Complex, CoordModeOrigin);
  dump("polygons", p, w, h);
}

static void clips(void) {
  int w = 64, h = 48;
  XRectangle r[2] = { { 0, 0, 20, 10 }, { 15, 12, 10, 20 } };
  Pixmap mask = XCreateBitmapFromData(dpy, root, (char *)mask_bits, 8, 8);
  Pixmap src = XCreatePixmap(dpy, root, 16, 16, 24);
  Pixmap p = scene(w, h);
  XSetForeground(dpy, gc, 0x804020); XFillRectangle(dpy, src, gc, 0, 0, 16, 16);
  XSetForeground(dpy, gc, 0x20ff40); XDrawLine(dpy, src, gc, 0, 0, 15, 15);
  XSetClipRectangles(dpy, gc, 4, 3, r, 2, Unsorted);
  XSetForeground(dpy, gc, 0x0000ff);
  XFillRectangle(dpy, p, gc, 0, 0, 40, 40);
  XSetForeground(dpy, gc, 0xff0000);
  XDrawLine(dpy, p, gc, 0, 0, 30, 36);
  XSetClipMask(dpy, gc, mask);
  XSetClipOrigin(dpy, gc, 40, 4);
  XSetForeground(dpy, gc, 0x00aa00);
  XFillRectangle(dpy, p, gc, 36, 0, 20, 20);
  XSetClipOrigin(dpy, gc, 45, 30);
  XCopyArea(dpy, src, p, gc, 2, 2, 12, 12, 43, 28);
  XSetClipMask(dpy, gc, None);
  dump("clips", p, w, h);
  XFreePixmap(dpy, mask);
  XFreePixmap(dpy, src);
}

static void planes(void) {
  int w = 64, h = 40;
  Pixmap bits = XCreateBitmapFromData(dpy, root, (char *)checker_bits, 16, 4);
  Pixmap deep = XCreatePixmap(dpy, root, 16, 8, 24);
  Pixmap p = scene(w, h);
  XSetForeground(dpy, gc, 0x000000); XFillRectangle(dpy, deep, gc, 0, 0, 16, 8);
  XSetForeground(dpy, gc, 0x000100); XFillRectangle(dpy, deep, gc, 3, 1, 9, 5);
  XSetForeground(dpy, gc, 0x0000ff); XFillRectangle(dpy, deep, gc, 6, 0, 3, 8);
  XSetForeground(dpy, gc, 0xffff00);
  XSetBackground(dpy, gc, 0x400040);
  XCopyPlane(dpy, bits, p, gc, 0, 0, 16, 4, 2, 2, 1);
  XCopyPlane(dpy, bits, p, gc, 3, 1, 12, 3, 30, 3, 1);
  XCopyPlane(dpy, deep, p, gc, 0, 0, 16, 8, 2, 12, 0x100);
  XCopyPlane(dpy, deep, p, gc, 0, 0, 16, 8, 22, 12, 0x4);
  XSetFunction(dpy, gc, GXxor);
  XCopyPlane(dpy, bits, p, gc, 0, 0, 16, 4, 40, 24, 1);
  XSetFunction(dpy, gc, GXcopy);
  XSetClipMask(dpy, gc, bits);
  XSetClipOrigin(dpy, gc, 4, 30);
  XCopyPlane(dpy, deep, p, gc, 0, 0, 16, 8, 2, 28, 0x100);
  XSetClipMask(dpy, gc, None);
  dump("planes", p, w, h);
  XFreePixmap(dpy, bits);
  XFreePixmap(dpy, deep);
}

static void copies(void) {
  int w = 48, h = 32;
  Pixmap p = scene(w, h);
  XSetForeground(dpy, gc, 0xff8000);
  XDrawLine(dpy, p, gc, 0, 0, 47, 31);
  XDrawLine(dpy, p, gc, 0, 31, 47, 0);
  XCopyArea(dpy, p, p, gc, 0, 0, 30, 20, 5, 3);        /* overlapping, down and right */
  XCopyArea(dpy, p, p, gc, 10, 10, 30, 20, 4, 8);      /* overlapping, up and left */
  XCopyArea(dpy, p, p, gc, -5, -5, 20, 20, 30, 15);    /* from outside the source */
  dump("copies", p, w, h);
}

static void fonts(void) {
  static const char *names[] = { "fixed", "6x13", "9x15", "-misc-fixed-medium-r-normal--15-140-75-75-c-90-iso8859-1",
    "-*-fixed-medium-r-normal--10-*", "nosuchfont", 0 };
  int i, w = 120, h = 80, y = 14;
  Pixmap p = scene(w, h);
  for (i = 0; names[i]; i++) {
    XFontStruct *f = XLoadQueryFont(dpy, names[i]);
    int dir, asc, desc;
    XCharStruct all;
    const char *s = "Ag|_~ Wy!";
    if (!f) { printf("font %s: none\n", names[i]); continue; }
    printf("font %s: chars %u-%u byte1 %u-%u default %u all %d ascent %d descent %d per_char %s\n", names[i],
           f->min_char_or_byte2, f->max_char_or_byte2, f->min_byte1, f->max_byte1, f->default_char, f->all_chars_exist,
           f->ascent, f->descent, f->per_char ? "yes" : "no");
    printf("  min %d %d %d %d %d max %d %d %d %d %d\n", f->min_bounds.lbearing, f->min_bounds.rbearing, f->min_bounds.width,
           f->min_bounds.ascent, f->min_bounds.descent, f->max_bounds.lbearing, f->max_bounds.rbearing, f->max_bounds.width,
           f->max_bounds.ascent, f->max_bounds.descent);
    XTextExtents(f, s, strlen(s), &dir, &asc, &desc, &all);
    printf("  extents dir %d ascent %d descent %d overall %d %d %d %d %d width %d\n", dir, asc, desc, all.lbearing,
           all.rbearing, all.width, all.ascent, all.descent, XTextWidth(f, s, strlen(s)));
    if (i < 5) {
      XSetFont(dpy, gc, f->fid);
      XSetForeground(dpy, gc, 0x000080 + i);
      XSetBackground(dpy, gc, 0xe0e0a0);
      if (i & 1) XDrawImageString(dpy, p, gc, 2, y, s, strlen(s));
      else XDrawString(dpy, p, gc, 2, y, s, strlen(s));
      y += f->ascent + f->descent;
    }
    XFreeFont(dpy, f);
  }
  dump("fonts", p, w, h);
}

int main(void) {
  dpy = XOpenDisplay(0);
  if (!dpy) { printf("no display\n"); return 1; }
  root = XRootWindow(dpy, 0);
  gc = XCreateGC(dpy, root, 0, 0);
  lines_fan();
  lines_ties();
  lines_clipped();
  lines_xor();
  closed_xor();
  dashes();
  functions();
  fills();
  polygons();
  clips();
  planes();
  copies();
  fonts();
  XFreeGC(dpy, gc);
  XCloseDisplay(dpy);
  return 0;
}
