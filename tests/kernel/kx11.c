/*
 * An X client as a process with a display (docs/ARCHITECTURE.md, "A display"): what it draws must reach
 * the control block, and the keys the page queues there must reach XNextEvent. Two ways of drawing, the
 * two the shim publishes: `kx11 image` is DOOM's (linuxdoom-1.10 i_video.c: an 8-bit PseudoColor visual,
 * XStoreColors, an XImage the program writes and XPutImage), `kx11` core requests (XFillRectangle).
 * tools/gate-hle-display.mjs runs it.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/keysym.h>

int main(int argc, char **argv) {
  int image = argc > 1 && !strcmp(argv[1], "image");
  Display *d = XOpenDisplay(NULL);
  if (!d) { printf("no display\n"); return 1; }
  int s = DefaultScreen(d);
  Window w;
  GC gc;
  XImage *img = NULL;
  if (image) {
    XVisualInfo vi;
    if (!XMatchVisualInfo(d, s, 8, PseudoColor, &vi)) { printf("no 8-bit PseudoColor visual\n"); return 1; }
    Colormap cmap = XCreateColormap(d, RootWindow(d, s), vi.visual, AllocAll);
    XSetWindowAttributes a;
    a.colormap = cmap;
    a.event_mask = KeyPressMask | ExposureMask;
    w = XCreateWindow(d, RootWindow(d, s), 0, 0, 32, 16, 0, 8, InputOutput, vi.visual, CWColormap | CWEventMask, &a);
    XColor c[256];
    for (int i = 0; i < 256; i++) { c[i].pixel = i; c[i].red = c[i].green = c[i].blue = 0; c[i].flags = DoRed | DoGreen | DoBlue; }
    c[1].blue = 0xffff;                             /* 1: blue */
    c[2].red = c[2].green = 0xffff;                 /* 2: yellow */
    XStoreColors(d, cmap, c, 256);
    char *px = malloc(32 * 16);
    memset(px, 2, 32 * 16);
    px[0] = 1;
    img = XCreateImage(d, vi.visual, 8, ZPixmap, 0, px, 32, 16, 8, 32);
    gc = XCreateGC(d, w, 0, NULL);
    XMapWindow(d, w);
    XPutImage(d, w, gc, img, 0, 0, 0, 0, 32, 16);
  } else {
    w = XCreateSimpleWindow(d, RootWindow(d, s), 0, 0, 32, 16, 0, BlackPixel(d, s), BlackPixel(d, s));
    XSelectInput(d, w, KeyPressMask | ExposureMask);
    gc = XCreateGC(d, w, 0, NULL);
    XMapWindow(d, w);
    XSetForeground(d, gc, 0x0000ff);                /* blue, in a TrueColor pixel */
    XFillRectangle(d, w, gc, 0, 0, 1, 1);
    XSetForeground(d, gc, 0xffff00);
    XFillRectangle(d, w, gc, 1, 0, 31, 16);
  }
  XFlush(d);
  /* The keys the page queued: their names, until q. */
  for (int n = 0; n < 8; ) {
    XEvent e;
    XNextEvent(d, &e);
    if (e.type == Expose && image) XPutImage(d, w, gc, img, 0, 0, 0, 0, 32, 16);
    if (e.type != KeyPress) continue;
    KeySym k = XLookupKeysym(&e.xkey, 0);
    printf("key %s\n", XKeysymToString(k) ? XKeysymToString(k) : "?");
    n++;
    if (k == XK_q) break;
  }
  XCloseDisplay(d);
  return 0;
}
