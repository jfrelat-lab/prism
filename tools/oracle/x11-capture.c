/*
 * x11-capture.c -- an LD_PRELOAD shim that watches what an 8-bit X client shows, for pixel gates.
 *
 *   gcc -shared -fPIC -O1 -o x11-capture.so x11-capture.c -ldl
 *   X11_CAPTURE_OUT=ref.txt LD_PRELOAD=./x11-capture.so ./abuse ...
 *
 * It keeps its own copy of the window: every XPutImage of an 8-bit ZPixmap image is copied into it
 * and every XStoreColors into its palette. A client says it has finished a frame by going back to
 * its event queue, so at each XPending after a change the copy is hashed (FNV-1a over the pixels as
 * RGB triples, over the largest rectangle ever drawn to) and the hash is written when it differs
 * from the last. tools/gate-abuse-pixels.mjs does the same over PRISM's calls, so the two sides are
 * one rule applied to two call streams, not two renderers' ideas of a frame.
 *
 * XQueryPointer answers a fixed place and no buttons, on both sides: the pointer is input, and a
 * gate's input is its own, not the X server's.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <sys/time.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>

#define W 1024
#define H 768
static unsigned char shadow[W * H];
static unsigned char pal[256][3];
static int extentW, extentH, dirty, frames;
static unsigned lastHash;
static FILE *out;

static void emit(void) {
  if (!dirty) return;
  dirty = 0;
  unsigned h = 2166136261u;
  for (int y = 0; y < extentH; y++)
    for (int x = 0; x < extentW; x++) {
      const unsigned char *c = pal[shadow[y * W + x]];
      h = (h ^ c[0]) * 16777619u; h = (h ^ c[1]) * 16777619u; h = (h ^ c[2]) * 16777619u;
    }
  if (frames && h == lastHash) return;
  lastHash = h;
  if (!out) { const char *p = getenv("X11_CAPTURE_OUT"); out = fopen(p ? p : "x11-capture.txt", "w"); }
  fprintf(out, "%d %08x %dx%d\n", frames, h, extentW, extentH);
  fflush(out);
  // X11_CAPTURE_PPM=<prefix>: every picture also as <prefix><n>.ppm, to look at a divergence.
  const char *ppm = getenv("X11_CAPTURE_PPM");
  if (ppm && *ppm) {
    char name[512];
    snprintf(name, sizeof name, "%s%d.ppm", ppm, frames);
    FILE *f = fopen(name, "wb");
    if (f) {
      fprintf(f, "P6\n%d %d\n255\n", extentW, extentH);
      for (int y = 0; y < extentH; y++) for (int x = 0; x < extentW; x++) fwrite(pal[shadow[y * W + x]], 1, 3, f);
      fclose(f);
    }
  }
  frames++;
  // X11_CAPTURE_STOP=<n>: leave once n pictures have been shown.
  const char *stop = getenv("X11_CAPTURE_STOP");
  if (stop && *stop && frames >= atoi(stop)) { fclose(out); _exit(0); }
}

int XPutImage(Display *d, Drawable dr, GC gc, XImage *img, int sx, int sy, int dx, int dy, unsigned w, unsigned h) {
  static int (*real)(Display *, Drawable, GC, XImage *, int, int, int, int, unsigned, unsigned);
  if (!real) real = dlsym(RTLD_NEXT, "XPutImage");
  if (img->format == ZPixmap && img->bits_per_pixel == 8) {
    for (unsigned y = 0; y < h; y++) {
      int ty = dy + (int)y, fy = sy + (int)y;
      if (ty < 0 || ty >= H || fy < 0 || fy >= img->height) continue;
      for (unsigned x = 0; x < w; x++) {
        int tx = dx + (int)x, fx = sx + (int)x;
        if (tx < 0 || tx >= W || fx < 0 || fx >= img->width) continue;
        shadow[ty * W + tx] = (unsigned char)img->data[fy * img->bytes_per_line + fx];
      }
    }
    if (dx + (int)w > extentW) extentW = dx + (int)w > W ? W : dx + (int)w;
    if (dy + (int)h > extentH) extentH = dy + (int)h > H ? H : dy + (int)h;
    dirty = 1;
  }
  return real(d, dr, gc, img, sx, sy, dx, dy, w, h);
}

int XStoreColors(Display *d, Colormap cm, XColor *c, int n) {
  static int (*real)(Display *, Colormap, XColor *, int);
  if (!real) real = dlsym(RTLD_NEXT, "XStoreColors");
  for (int i = 0; i < n; i++) {
    unsigned p = c[i].pixel & 255;
    if (c[i].flags & DoRed) pal[p][0] = c[i].red >> 8;
    if (c[i].flags & DoGreen) pal[p][1] = c[i].green >> 8;
    if (c[i].flags & DoBlue) pal[p][2] = c[i].blue >> 8;
  }
  dirty = 1;
  return real(d, cm, c, n);
}

/*
 * THE CLOCK, the same on both sides: time() is a fixed date, gettimeofday() moves CLOCK_STEP
 * microseconds a reading, and usleep() moves it by what it asks and returns. Abuse paces itself by
 * its own fps estimate (game.c: frame_panic, which its Lisp reads), so a clock that depends on how
 * fast the host is makes the game itself depend on it.
 */
#define CLOCK_EPOCH 820454400L   /* 1996-01-01 */
#define CLOCK_STEP 100
static long long micros;
time_t time(time_t *t) { if (t) *t = CLOCK_EPOCH; return CLOCK_EPOCH; }
int gettimeofday(struct timeval *tv, void *tz) {
  micros += CLOCK_STEP;
  if (tv) { tv->tv_sec = CLOCK_EPOCH + micros / 1000000; tv->tv_usec = micros % 1000000; }
  return 0;
}
int usleep(useconds_t us) { micros += us; return 0; }

/*
 * THE INPUT, the same on both sides: X11_CAPTURE_INPUT="n:c<x>,<y>,<polls> n:k<keysym hex>,<polls> ..."
 * -- once picture n has been shown, button 1 goes down at (x,y) in the window (a MotionNotify there
 * first), or the key goes down; it comes up <polls> XPending calls later. These events come before
 * any the server has. A key event carries KEY_MAGIC as its serial and its keysym in x_root, and
 * XLookupString answers that keysym: the server's keycode map is not part of the comparison.
 */
#define KEY_MAGIC 0x5052534dUL
#define MAX_INPUT 256
static struct { int at, key, x, y, polls, left; } input[MAX_INPUT];
static int nInput, inputRead;
static XEvent queue[64];
static int qHead, qTail;
static Window mainWin;
static void readInput(void) {
  inputRead = 1;
  const char *s = getenv("X11_CAPTURE_INPUT");
  int used;
  while (s && nInput < MAX_INPUT) {
    int at, a, b, c; char kind;
    used = 0;
    if (sscanf(s, " %d:%c%n", &at, &kind, &used) != 2) break;
    s += used; used = 0;
    if (kind == 'c' && sscanf(s, "%d,%d,%d%n", &a, &b, &c, &used) == 3) { input[nInput].key = 0; input[nInput].x = a; input[nInput].y = b; input[nInput].polls = c; }
    else if (kind == 'k' && sscanf(s, "%x,%d%n", &a, &c, &used) == 2) { input[nInput].key = a; input[nInput].polls = c; }
    else break;
    s += used;
    input[nInput].at = at; input[nInput].left = -1; nInput++;
  }
}
static void push(int type, int i) {
  XEvent *e = &queue[qTail++ & 63];
  memset(e, 0, sizeof *e);
  e->type = type;
  e->xany.window = mainWin;
  if (type == KeyPress || type == KeyRelease) { e->xkey.serial = KEY_MAGIC; e->xkey.x_root = input[i].key; e->xkey.same_screen = True; return; }
  e->xbutton.x = e->xbutton.x_root = input[i].x; e->xbutton.y = e->xbutton.y_root = input[i].y; e->xbutton.same_screen = True;
  if (type != MotionNotify) e->xbutton.button = 1;
}
static void schedule(void) {
  if (!inputRead) readInput();
  for (int i = 0; i < nInput; i++) {
    if (input[i].left > 0 && --input[i].left == 0) push(input[i].key ? KeyRelease : ButtonRelease, i);
    else if (input[i].left < 0 && input[i].at >= 0 && frames > input[i].at) {
      if (input[i].key) push(KeyPress, i); else { push(MotionNotify, i); push(ButtonPress, i); }
      input[i].left = input[i].polls; input[i].at = -1;
    }
  }
}

int XLookupString(XKeyEvent *e, char *buf, int n, KeySym *ks, XComposeStatus *st) {
  static int (*real)(XKeyEvent *, char *, int, KeySym *, XComposeStatus *);
  if (!real) real = dlsym(RTLD_NEXT, "XLookupString");
  if (e->serial != KEY_MAGIC) return real(e, buf, n, ks, st);
  KeySym k = (KeySym)e->x_root;
  if (ks) *ks = k;
  int c = k >= 0x20 && k < 0x7f ? (int)k : 0;
  if (n > 0) buf[0] = (char)c;
  return c ? 1 : 0;
}

int XSelectInput(Display *d, Window w, long mask) {
  static int (*real)(Display *, Window, long);
  if (!real) real = dlsym(RTLD_NEXT, "XSelectInput");
  mainWin = w;
  return real(d, w, mask);
}

int XPending(Display *d) {
  static int (*real)(Display *);
  if (!real) real = dlsym(RTLD_NEXT, "XPending");
  emit();
  schedule();
  if (qHead != qTail) return qTail - qHead;
  return real(d);
}

int XNextEvent(Display *d, XEvent *e) {
  static int (*real)(Display *, XEvent *);
  if (!real) real = dlsym(RTLD_NEXT, "XNextEvent");
  if (qHead != qTail) { *e = queue[qHead++ & 63]; return 0; }
  return real(d, e);
}

Bool XQueryPointer(Display *d, Window w, Window *root, Window *child, int *rx, int *ry, int *wx, int *wy, unsigned *mask) {
  static Bool (*real)(Display *, Window, Window *, Window *, int *, int *, int *, int *, unsigned *);
  if (!real) real = dlsym(RTLD_NEXT, "XQueryPointer");
  Bool r = real(d, w, root, child, rx, ry, wx, wy, mask);
  if (rx) *rx = 160; if (ry) *ry = 100; if (wx) *wx = 160; if (wy) *wy = 100; if (mask) *mask = 0;
  return r;
}
