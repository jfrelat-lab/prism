/*
 * xifevent.c — XIfEvent, XCheckIfEvent and XPeekIfEvent: the client's predicate is shown each queued
 * event in order, and the first it accepts is the one taken (or, peeking, copied). The predicate is
 * C code the X library calls back, so this is also what makes an environment call INTO the guest
 * (the guest interface's callThen) -- tools/gate-guest.mjs runs it on two guests.
 *
 * Three KeyPress events, keycodes 10, 20, 30, are queued with XPutBackEvent (which puts an event at
 * the head, so they go in reversed). The predicate accepts the keycode its argument names and counts
 * its calls; what it was shown is printed after each request.
 */
#include <stdio.h>
#include <stdlib.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XInput.h>
#include <X11/extensions/xf86vmode.h>

static int calls;
static char seen[64];
static int nseen;

static Bool want(Display *d, XEvent *e, XPointer arg)
{
  (void)d;
  calls++;
  if (nseen < 60) nseen += sprintf(seen + nseen, " %d", e->type == KeyPress ? (int)e->xkey.keycode : -e->type);
  return e->type == KeyPress && (int)e->xkey.keycode == *(int *)arg;
}

static void report(const char *what, int r, XEvent *e)
{
  printf("%s: %d keycode %d, predicate shown%s (%d call%s)\n", what, r,
         e->type == KeyPress ? (int)e->xkey.keycode : -1, seen, calls, calls == 1 ? "" : "s");
  calls = 0; nseen = 0; seen[0] = 0;
}

int main(void)
{
  Display *d = XOpenDisplay(0);
  Window w;
  XEvent e;
  int codes[3] = { 30, 20, 10 }, k, arg;
  if (!d) { puts("no display"); return 1; }
  w = XCreateSimpleWindow(d, DefaultRootWindow(d), 0, 0, 32, 16, 0, 0, 0);
  for (k = 0; k < 3; k++) {
    XEvent q;
    q.xkey.type = KeyPress; q.xkey.serial = 0; q.xkey.send_event = True; q.xkey.display = d; q.xkey.window = w;
    q.xkey.root = DefaultRootWindow(d); q.xkey.subwindow = None; q.xkey.time = 0; q.xkey.x = q.xkey.y = 0;
    q.xkey.x_root = q.xkey.y_root = 0; q.xkey.state = 0; q.xkey.keycode = codes[k]; q.xkey.same_screen = True;
    XPutBackEvent(d, &q);
  }
  e.type = 0;
  arg = 20; k = XCheckIfEvent(d, &e, want, (XPointer)&arg); report("check 20", k, &e);
  printf("queued %d\n", XQLength(d));
  e.type = 0;
  arg = 30; XPeekIfEvent(d, &e, want, (XPointer)&arg); report("peek 30", 0, &e);
  printf("queued %d\n", XQLength(d));
  e.type = 0;
  arg = 30; XIfEvent(d, &e, want, (XPointer)&arg); report("if 30", 0, &e);
  printf("queued %d\n", XQLength(d));
  e.type = 0;
  arg = 99; k = XCheckIfEvent(d, &e, want, (XPointer)&arg); report("check 99", k, &e);
  e.type = 0;
  arg = 10; XIfEvent(d, &e, want, (XPointer)&arg); report("if 10", 0, &e);
  printf("queued %d\n", XQLength(d));
  /* An image of 64x32 (8 KB: more than a page), drawn into the 32x16 window and read back: the library reads the program's
     pixels in bulk (the guest's view, or a copy where it gives none). */
  {
    int x, y;
    Visual *v = DefaultVisual(d, DefaultScreen(d));
    char *px = malloc(64 * 32 * 4);
    XImage *img = XCreateImage(d, v, 24, ZPixmap, 0, px, 64, 32, 32, 0), *back;
    GC gc = XCreateGC(d, w, 0, 0);
    for (y = 0; y < 32; y++) for (x = 0; x < 64; x++) XPutPixel(img, x, y, (unsigned long)(x * 4) << 16 | (y * 8) << 8 | ((x ^ y) & 255));
    XPutImage(d, w, gc, img, 0, 0, 0, 0, 64, 32);
    back = XGetImage(d, w, 0, 0, 64, 32, AllPlanes, ZPixmap);
    printf("pixels %06lx %06lx %06lx\n", back ? XGetPixel(back, 1, 1) & 0xffffff : 0UL, back ? XGetPixel(back, 31, 0) & 0xffffff : 0UL,
           back ? XGetPixel(back, 20, 15) & 0xffffff : 0UL);
  }
  /* Two extensions without GL: VidMode's gamma ramp (kept; no modes), and X Input (no such extension). */
  {
    unsigned short r[256], g[256], b[256], r2[256];
    int i, size = -1, n = 7, all = 7;
    XEventClass *l1, *l2;
    XF86VidModeGetGammaRampSize(d, 0, &size);
    XF86VidModeGetGammaRamp(d, 0, 256, r, g, b);
    printf("ramp %d: %d %d %d", size, r[1], g[128], b[255]);
    for (i = 0; i < 256; i++) r[i] = (unsigned short)(i * 100);
    XF86VidModeSetGammaRamp(d, 0, 256, r, g, b);
    XF86VidModeGetGammaRamp(d, 0, 256, r2, g, b);
    printf(", set %d, modes %d\n", r2[200], XF86VidModeQueryVersion(d, &i, &i));
    XGetSelectedExtensionEvents(d, w, &n, &l1, &all, &l2);
    printf("xinput %d: %d %d, state %d\n", XGetExtensionVersion(d, INAME) == (XExtensionVersion *)NoSuchExtension, n, all, XQueryDeviceState(d, 0) != 0);
  }
  XCloseDisplay(d);
  return 0;
}
