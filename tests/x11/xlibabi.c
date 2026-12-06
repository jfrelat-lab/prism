/*
 * xlibabi.c -- what a binary linked against XFree86 3.3's Xlib reads WITHOUT calling, for
 * tools/gate-x11-abi.mjs.
 *
 * Xlib's macros are field reads of the Display and the Screen, and XDestroyImage, XGetPixel and
 * XPutPixel are calls through the XImage's own table. PRISM's <X11/Xlib.h> keeps those macros as
 * calls, so this file carries the real ones, copied from XFree86 3.3's Xlib.h and Xutil.h under an R_
 * prefix, and prints what they read beside what the functions answer. Then the MIT-SHM round trip, the
 * keycodes and the event queue as a host drives them, and GLX's visual and configuration.
 */
#include <stdio.h>
#include <stddef.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/keysym.h>
#include <X11/extensions/XShm.h>
#include <GL/glx.h>

/* XFree86 3.3, <X11/Xlib.h> */
#define R_ConnectionNumber(dpy) 	(((_XPrivDisplay)dpy)->fd)
#define R_RootWindow(dpy, scr) 	(R_ScreenOfDisplay(dpy,scr)->root)
#define R_DefaultScreen(dpy) 	(((_XPrivDisplay)dpy)->default_screen)
#define R_DefaultVisual(dpy, scr) (R_ScreenOfDisplay(dpy,scr)->root_visual)
#define R_DefaultGC(dpy, scr) 	(R_ScreenOfDisplay(dpy,scr)->default_gc)
#define R_BlackPixel(dpy, scr) 	(R_ScreenOfDisplay(dpy,scr)->black_pixel)
#define R_WhitePixel(dpy, scr) 	(R_ScreenOfDisplay(dpy,scr)->white_pixel)
#define R_QLength(dpy) 		(((_XPrivDisplay)dpy)->qlen)
#define R_DisplayWidth(dpy, scr) 	(R_ScreenOfDisplay(dpy,scr)->width)
#define R_DisplayHeight(dpy, scr) (R_ScreenOfDisplay(dpy,scr)->height)
#define R_DisplayPlanes(dpy, scr) (R_ScreenOfDisplay(dpy,scr)->root_depth)
#define R_DisplayCells(dpy, scr) 	(R_DefaultVisual(dpy,scr)->map_entries)
#define R_ScreenCount(dpy) 	(((_XPrivDisplay)dpy)->nscreens)
#define R_ProtocolVersion(dpy) 	(((_XPrivDisplay)dpy)->proto_major_version)
#define R_ProtocolRevision(dpy) 	(((_XPrivDisplay)dpy)->proto_minor_version)
#define R_VendorRelease(dpy) 	(((_XPrivDisplay)dpy)->release)
#define R_DisplayString(dpy) 	(((_XPrivDisplay)dpy)->display_name)
#define R_DefaultColormap(dpy, scr)(R_ScreenOfDisplay(dpy,scr)->cmap)
#define R_BitmapUnit(dpy) 	(((_XPrivDisplay)dpy)->bitmap_unit)
#define R_BitmapPad(dpy) 		(((_XPrivDisplay)dpy)->bitmap_pad)
#define R_ImageByteOrder(dpy) 	(((_XPrivDisplay)dpy)->byte_order)
#define R_ScreenOfDisplay(dpy, scr)(&((_XPrivDisplay)dpy)->screens[scr])
/* XFree86 3.3, <X11/Xutil.h> */
#define R_XDestroyImage(ximage) \
	((*((ximage)->f.destroy_image))((ximage)))
#define R_XGetPixel(ximage, x, y) \
	((*((ximage)->f.get_pixel))((ximage), (x), (y)))
#define R_XPutPixel(ximage, x, y, pixel) \
	((*((ximage)->f.put_pixel))((ximage), (x), (y), (pixel)))
#define R_XSubImage(ximage, x, y, width, height)  \
	((*((ximage)->f.sub_image))((ximage), (x), (y), (width), (height)))

static char pixels8[16 * 8], pixels32[16 * 8 * 4], shmpixels[64 * 4];

static void events(Display *d, const char *when) {
  while (XPending(d)) {
    XEvent e;
    XNextEvent(d, &e);
    if (e.type == KeyPress || e.type == KeyRelease)
      printf("%s: key %s keycode %u keysym 0x%lx\n", when, e.type == KeyPress ? "press" : "release", e.xkey.keycode,
             (unsigned long)XLookupKeysym(&e.xkey, 0));
    else if (e.type == ClientMessage) printf("%s: client message %ld\n", when, e.xclient.data.l[0]);
    else if (e.type == Expose) printf("%s: expose\n", when);
    else printf("%s: event %d\n", when, e.type);
  }
}

int main(void) {
  Display *d = XOpenDisplay(NULL);
  int s = R_DefaultScreen(d), i, n, major, minor, base, ev, err;
  Screen *scr = R_ScreenOfDisplay(d, s);
  Visual *v = R_DefaultVisual(d, s);
  XVisualInfo vi, *vl;
  XImage *img, *sub;
  XEvent e;
  char keymap[32];

  /* the display through the macros, against the functions */
  printf("ConnectionNumber %d %s\n", R_ConnectionNumber(d), R_ConnectionNumber(d) == XConnectionNumber(d) ? "= call" : "!= call");
  printf("DefaultScreen %d ScreenCount %d\n", s, R_ScreenCount(d));
  printf("RootWindow %s\n", R_RootWindow(d, s) == XRootWindow(d, s) ? "= call" : "!= call");
  printf("ScreenOfDisplay %s\n", scr == ScreenOfDisplay(d, s) ? "= call" : "!= call");
  printf("DisplayWidth %d x %d %s\n", R_DisplayWidth(d, s), R_DisplayHeight(d, s),
         R_DisplayWidth(d, s) == XDisplayWidth(d, s) && R_DisplayHeight(d, s) == XDisplayHeight(d, s) ? "= call" : "!= call");
  printf("WidthOfScreen %d HeightOfScreen %d\n", WidthOfScreen(scr), HeightOfScreen(scr));
  printf("BlackPixel 0x%lx WhitePixel 0x%lx %s\n", R_BlackPixel(d, s), R_WhitePixel(d, s),
         R_BlackPixel(d, s) == XBlackPixel(d, s) && R_WhitePixel(d, s) == XWhitePixel(d, s) ? "= call" : "!= call");
  printf("DefaultColormap %s DefaultGC %s\n", R_DefaultColormap(d, s) == XDefaultColormap(d, s) ? "= call" : "!= call",
         R_DefaultGC(d, s) == XDefaultGC(d, s) ? "= call" : "!= call");
  printf("DefaultVisual %s id %lu class %d bits_per_rgb %d map_entries %d\n", v == XDefaultVisual(d, s) ? "= call" : "!= call",
         v->visualid, v->class, v->bits_per_rgb, v->map_entries);
  printf("DisplayPlanes %d DisplayCells %d\n", R_DisplayPlanes(d, s), R_DisplayCells(d, s));
  printf("Protocol %d.%d release %d name %s\n", R_ProtocolVersion(d), R_ProtocolRevision(d), R_VendorRelease(d), R_DisplayString(d));
  printf("BitmapUnit %d BitmapPad %d ImageByteOrder %d keycodes %d..%d QLength %d\n", R_BitmapUnit(d), R_BitmapPad(d),
         R_ImageByteOrder(d), ((_XPrivDisplay)d)->min_keycode, ((_XPrivDisplay)d)->max_keycode, R_QLength(d));
  for (i = 0; i < scr->ndepths; i++) {
    Depth *dp = &scr->depths[i];
    Visual *dv = dp->visuals;
    printf("depth %d: %d visual(s), id %lu class %d masks %06lx %06lx %06lx\n", dp->depth, dp->nvisuals, dv->visualid, dv->class,
           dv->red_mask, dv->green_mask, dv->blue_mask);
  }
  for (i = 0; i < ((_XPrivDisplay)d)->nformats; i++) {
    ScreenFormat *f = &((_XPrivDisplay)d)->pixmap_format[i];
    printf("format depth %d bpp %d pad %d\n", f->depth, f->bits_per_pixel, f->scanline_pad);
  }
  printf("Screen.display %s\n", scr->display == d ? "= the Display" : "!= the Display");

  /* the visuals a client is handed */
  printf("XMatchVisualInfo %d: visual %s, id %lu = visual's %lu\n", XMatchVisualInfo(d, s, 8, PseudoColor, &vi),
         vi.visual == v ? "= DefaultVisual" : "!= DefaultVisual", vi.visualid, vi.visual->visualid);
  vl = XGetVisualInfo(d, 0 /* VisualNoMask */, &vi, &n);
  printf("XGetVisualInfo %d: visual %s, depth %d class %d\n", n, vl->visual == v ? "= DefaultVisual" : "!= DefaultVisual", vl->depth, vl->class);
  XFree(vl);
  printf("XVisualIDFromVisual %lu\n", XVisualIDFromVisual(v));

  /* an XImage through its own table */
  printf("sizeof(XImage) %u\n", (unsigned)sizeof(XImage));
  img = XCreateImage(d, v, 8, ZPixmap, 0, pixels8, 16, 8, 8, 16);
  R_XPutPixel(img, 3, 2, 0x5a);
  printf("8-bit: put through f %s, get through f 0x%lx, XGetPixel 0x%lx, unit %d pad %d order %d\n", pixels8[2 * 16 + 3] == 0x5a ? "landed" : "missed",
         R_XGetPixel(img, 3, 2), XGetPixel(img, 3, 2), img->bitmap_unit, img->bitmap_pad, img->byte_order);
  sub = R_XSubImage(img, 2, 1, 4, 3);
  printf("sub image %dx%d bpl %d pixel 0x%lx\n", sub->width, sub->height, sub->bytes_per_line, R_XGetPixel(sub, 1, 1));
  R_XDestroyImage(sub);
  img->data = NULL;
  R_XDestroyImage(img);
  img = XCreateImage(d, scr->depths[1].visuals, 24, ZPixmap, 0, pixels32, 16, 8, 32, 64);
  R_XPutPixel(img, 15, 7, 0x123456);
  printf("24-bit: get through f 0x%lx, bpp %d unit %d masks %06lx %06lx %06lx\n", R_XGetPixel(img, 15, 7), img->bits_per_pixel, img->bitmap_unit,
         img->red_mask, img->green_mask, img->blue_mask);
  img->data = NULL;
  R_XDestroyImage(img);

  /* MIT-SHM: the image put, its completion queued */
  if (XShmQueryExtension(d)) {
    XShmSegmentInfo info;
    Window w = XCreateSimpleWindow(d, R_RootWindow(d, s), 0, 0, 8, 8, 0, 0, 0);
    Bool pix;
    XShmQueryVersion(d, &major, &minor, &pix);
    printf("MIT-SHM %d.%d pixmaps %d, event base %d, format %d\n", major, minor, pix, XShmGetEventBase(d), XShmPixmapFormat(d));
    printf("XQueryExtension MIT-SHM %d", XQueryExtension(d, "MIT-SHM", &major, &ev, &err));
    printf(" major %d event %d error %d\n", major, ev, err);
    info.shmseg = 0; info.shmid = 7; info.shmaddr = shmpixels; info.readOnly = False;
    img = XShmCreateImage(d, v, 8, ZPixmap, shmpixels + 8, &info, 7, 8);
    XShmAttach(d, &info);
    printf("shm image bpl %d obdata %s, segment named %s\n", img->bytes_per_line, img->obdata == (char *)&info ? "= info" : "!= info",
           info.shmseg ? "yes" : "no");
    XShmPutImage(d, w, R_DefaultGC(d, s), img, 0, 0, 0, 0, 7, 8, True);
    printf("QLength after the put %d\n", R_QLength(d));
    /* the keys the host has queued stay where they are: only the completion is taken */
    if (XCheckTypedEvent(d, XShmGetEventBase(d) + ShmCompletion, &e)) {
      {
        XShmCompletionEvent *c = (XShmCompletionEvent *)&e;
        printf("ShmCompletion: drawable %s major %d minor %d shmseg %s offset %lu\n", c->drawable == w ? "= window" : "!= window",
               c->major_code, c->minor_code, c->shmseg == info.shmseg ? "= info" : "!= info", c->offset);
      }
    }
  } else printf("MIT-SHM absent\n");

  /* keys as the host sends them, read as keycodes */
  events(d, "keys");
  printf("XKeysymToKeycode Escape %d Up %d KP_8-or-Up keycode 80 is 0x%lx, keycode 98 is 0x%lx\n", XKeysymToKeycode(d, XK_Escape),
         XKeysymToKeycode(d, 0xff52), (unsigned long)XKeycodeToKeysym(d, 80, 0), (unsigned long)XKeycodeToKeysym(d, 98, 0));
  XQueryKeymap(d, keymap);
  printf("keymap: 9 %d 98 %d\n", (keymap[9 >> 3] >> (9 & 7)) & 1, (keymap[98 >> 3] >> (98 & 7)) & 1);
  /* the host's own events (push) and its wait(): see tools/gate-x11-abi.mjs */
  printf("XNextEvent with nothing queued: %d\n", XNextEvent(d, &e));
  events(d, "pushed");
  XNextEvent(d, &e);
  printf("after a wait that pushed: type %d message %ld\n", e.type, e.xclient.data.l[0]);

  /* GLX's visual and configuration */
  {
    int attrs[] = { GLX_RGBA, GLX_DOUBLEBUFFER, GLX_DEPTH_SIZE, 16, None }, value = -1;
    XVisualInfo *g = glXChooseVisual(d, s, attrs);
    printf("glXChooseVisual: depth %d class %d id %lu, visual id %lu class %d masks %06lx %06lx %06lx\n", g->depth, g->class, g->visualid,
           g->visual->visualid, g->visual->class, g->visual->red_mask, g->visual->green_mask, g->visual->blue_mask);
    printf("glXQueryExtension %d", glXQueryExtension(d, &err, &ev));
    printf(" glXQueryVersion %d", glXQueryVersion(d, &major, &minor));
    printf(" %d.%d\n", major, minor);
    printf("glXGetConfig DEPTH_SIZE %d", glXGetConfig(d, g, GLX_DEPTH_SIZE, &value));
    printf(" = %d, RGBA %d", value, (glXGetConfig(d, g, GLX_RGBA, &value), value));
    printf(", DOUBLEBUFFER %d, an unknown attribute %d\n", (glXGetConfig(d, g, GLX_DOUBLEBUFFER, &value), value), glXGetConfig(d, g, 999, &value));
  }
  return 0;
}
