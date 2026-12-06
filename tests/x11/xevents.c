/*
 * xevents.c -- what an X server sends a client, for tools/gate-x11-events.mjs.
 *
 * A window tree (a top-level T with children C and S, C with a child G), event masks on each, and
 * input made with the XTEST extension: the pointer moved across the tree, keys and a button pressed.
 * Every event is printed with its windows named, never their ids, and without its time, so the same
 * text comes out of a real Xlib on a real server (Xvfb, in the oracle container) and out of PRISM.
 * Keycodes are asked of the server (XKeysymToKeycode), since Xvfb numbers them as evdev does and
 * XFree86 3.3 as the PC's scan codes plus 8.
 *
 * What it exercises: delivery to the deepest window under the pointer and propagation to its
 * ancestors (do_not_propagate_mask stopping it), the fields of key, button, motion and crossing
 * events (state as it was BEFORE the event, subwindow, coordinates relative to the event window),
 * the implicit grab a ButtonPress starts, Enter/Leave with their details, the structure events
 * (CreateNotify, MapNotify, UnmapNotify, ConfigureNotify, ReparentNotify, DestroyNotify) to a window
 * and to its parent, Expose for what each change uncovers, the queue searches (XCheckWindowEvent,
 * XCheckMaskEvent, XCheckTypedEvent, XPeekEvent, XPutBackEvent), XQueryTree, XTranslateCoordinates,
 * XQueryPointer, XQueryKeymap, and XLookupString under each modifier.
 */
#include <stdio.h>
#include <string.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/keysym.h>
#include <X11/extensions/XTest.h>

static Display *d;
static Window root, T, C, G, S;

static const char *wn(Window w);
/* map_state, the masks and override_redirect, as XGetWindowAttributes reads them. */
static void attrs(const char *name, Window w) {
  XWindowAttributes a;
  XGetWindowAttributes(d, w, &a);
  printf("attributes %s: %d,%d %dx%d class %d map_state %d all 0x%lx yours 0x%lx dnp 0x%lx override %d\n", name, a.x, a.y,
         a.width, a.height, a.class, a.map_state, a.all_event_masks, a.your_event_mask, a.do_not_propagate_mask, a.override_redirect);
}

static const char *wn(Window w) {
  static char other[4][16];
  static int k;
  if (w == None) return "none";
  if (w == root) return "root";
  if (w == T) return "T";
  if (w == C) return "C";
  if (w == G) return "G";
  if (w == S) return "S";
  k = (k + 1) & 3;
  sprintf(other[k], "other");
  return other[k];
}

static const char *const NAMES[] = { "?", "?", "KeyPress", "KeyRelease", "ButtonPress", "ButtonRelease", "MotionNotify",
  "EnterNotify", "LeaveNotify", "FocusIn", "FocusOut", "KeymapNotify", "Expose", "GraphicsExpose", "NoExpose",
  "VisibilityNotify", "CreateNotify", "DestroyNotify", "UnmapNotify", "MapNotify", "MapRequest", "ReparentNotify",
  "ConfigureNotify", "ConfigureRequest", "GravityNotify", "ResizeRequest", "CirculateNotify", "CirculateRequest",
  "PropertyNotify", "SelectionClear", "SelectionRequest", "SelectionNotify", "ColormapNotify", "ClientMessage",
  "MappingNotify" };

static void show(XEvent *e) {
  int t = e->type & 0x7f;
  printf("  %s%s", t < 35 ? NAMES[t] : "extension", e->xany.send_event ? " (sent)" : "");
  switch (t) {
  case KeyPress: case KeyRelease: {
    char buf[8];
    KeySym ks = 0;
    int n = XLookupString(&e->xkey, buf, sizeof buf, &ks, NULL);
    buf[n > 0 ? n : 0] = 0;
    printf(" win %s sub %s at %d,%d root %d,%d state 0x%x keysym %s text \"%s\" same %d\n", wn(e->xkey.window),
           wn(e->xkey.subwindow), e->xkey.x, e->xkey.y, e->xkey.x_root, e->xkey.y_root, e->xkey.state,
           XKeysymToString(XLookupKeysym(&e->xkey, 0)) ? XKeysymToString(XLookupKeysym(&e->xkey, 0)) : "NoSymbol", buf,
           e->xkey.same_screen);
    break;
  }
  case ButtonPress: case ButtonRelease:
    printf(" win %s sub %s at %d,%d root %d,%d state 0x%x button %u same %d\n", wn(e->xbutton.window), wn(e->xbutton.subwindow),
           e->xbutton.x, e->xbutton.y, e->xbutton.x_root, e->xbutton.y_root, e->xbutton.state, e->xbutton.button,
           e->xbutton.same_screen);
    break;
  case MotionNotify:
    printf(" win %s sub %s at %d,%d root %d,%d state 0x%x hint %d same %d\n", wn(e->xmotion.window), wn(e->xmotion.subwindow),
           e->xmotion.x, e->xmotion.y, e->xmotion.x_root, e->xmotion.y_root, e->xmotion.state, e->xmotion.is_hint,
           e->xmotion.same_screen);
    break;
  case EnterNotify: case LeaveNotify:
    printf(" win %s sub %s at %d,%d root %d,%d mode %d detail %d same %d focus %d state 0x%x\n", wn(e->xcrossing.window),
           wn(e->xcrossing.subwindow), e->xcrossing.x, e->xcrossing.y, e->xcrossing.x_root, e->xcrossing.y_root,
           e->xcrossing.mode, e->xcrossing.detail, e->xcrossing.same_screen, e->xcrossing.focus, e->xcrossing.state);
    break;
  case FocusIn: case FocusOut:
    printf(" win %s mode %d detail %d\n", wn(e->xfocus.window), e->xfocus.mode, e->xfocus.detail);
    break;
  case Expose:
    printf(" win %s %d,%d %dx%d count %d\n", wn(e->xexpose.window), e->xexpose.x, e->xexpose.y, e->xexpose.width,
           e->xexpose.height, e->xexpose.count);
    break;
  case CreateNotify:
    printf(" parent %s win %s %d,%d %dx%d border %d override %d\n", wn(e->xcreatewindow.parent), wn(e->xcreatewindow.window),
           e->xcreatewindow.x, e->xcreatewindow.y, e->xcreatewindow.width, e->xcreatewindow.height,
           e->xcreatewindow.border_width, e->xcreatewindow.override_redirect);
    break;
  case DestroyNotify:
    printf(" event %s win %s\n", wn(e->xdestroywindow.event), wn(e->xdestroywindow.window));
    break;
  case UnmapNotify:
    printf(" event %s win %s from_configure %d\n", wn(e->xunmap.event), wn(e->xunmap.window), e->xunmap.from_configure);
    break;
  case MapNotify:
    printf(" event %s win %s override %d\n", wn(e->xmap.event), wn(e->xmap.window), e->xmap.override_redirect);
    break;
  case ReparentNotify:
    printf(" event %s win %s parent %s at %d,%d override %d\n", wn(e->xreparent.event), wn(e->xreparent.window),
           wn(e->xreparent.parent), e->xreparent.x, e->xreparent.y, e->xreparent.override_redirect);
    break;
  case ConfigureNotify:
    printf(" event %s win %s %d,%d %dx%d border %d above %s override %d\n", wn(e->xconfigure.event), wn(e->xconfigure.window),
           e->xconfigure.x, e->xconfigure.y, e->xconfigure.width, e->xconfigure.height, e->xconfigure.border_width,
           wn(e->xconfigure.above), e->xconfigure.override_redirect);
    break;
  default:
    printf(" win %s\n", wn(e->xany.window));
  }
}

/* What the server has sent so far, all of it. */
static void drain(const char *step) {
  XEvent e;
  XSync(d, False);
  printf("%s\n", step);
  while (XPending(d)) { XNextEvent(d, &e); show(&e); }
}

static void move(int x, int y) { XTestFakeMotionEvent(d, 0, x, y, CurrentTime); }
static void key(KeySym ks, int down) { XTestFakeKeyEvent(d, XKeysymToKeycode(d, ks), down, CurrentTime); }
static void button(int b, int down) { XTestFakeButtonEvent(d, b, down, CurrentTime); }

static void lookup(KeySym ks, unsigned state) {
  XKeyEvent k;
  char buf[8];
  KeySym out = 0;
  int n;
  memset(&k, 0, sizeof k);
  k.type = KeyPress; k.display = d; k.window = T; k.root = root; k.keycode = XKeysymToKeycode(d, ks); k.state = state;
  n = XLookupString(&k, buf, sizeof buf, &out, NULL);
  printf("  lookup %s state 0x%x -> %s", XKeysymToString(ks), state, XKeysymToString(out) ? XKeysymToString(out) : "NoSymbol");
  for (int i = 0; i < n; i++) printf(" %02x", (unsigned char)buf[i]);
  printf("\n");
}

int main(void) {
  XSetWindowAttributes a;
  XEvent e;
  int ev, er, maj, min, x, y, rx, ry;
  unsigned n, w, h, bw, depth, mask;
  Window r, p, *kids, child;
  char keys[32];

  d = XOpenDisplay(NULL);
  if (!d) { printf("no display\n"); return 1; }
  root = DefaultRootWindow(d);
  printf("XTEST %d\n", XTestQueryExtension(d, &ev, &er, &maj, &min) ? 1 : 0);
  XWarpPointer(d, None, root, 0, 0, 0, 0, 600, 400);
  drain("-- pointer parked outside");

  memset(&a, 0, sizeof a);
  a.background_pixel = 0;
  a.event_mask = KeyPressMask | KeyReleaseMask | ButtonPressMask | ButtonReleaseMask | PointerMotionMask | ExposureMask |
                 StructureNotifyMask | SubstructureNotifyMask | EnterWindowMask | LeaveWindowMask;
  T = XCreateWindow(d, root, 10, 20, 200, 150, 0, CopyFromParent, InputOutput, CopyFromParent, CWBackPixel | CWEventMask, &a);
  C = XCreateSimpleWindow(d, T, 30, 40, 100, 60, 0, 0, 0);
  XSelectInput(d, C, ButtonPressMask | ButtonReleaseMask | ExposureMask | StructureNotifyMask | EnterWindowMask | LeaveWindowMask);
  a.do_not_propagate_mask = KeyPressMask;
  G = XCreateWindow(d, C, 5, 5, 20, 20, 0, CopyFromParent, InputOutput, CopyFromParent, CWBackPixel | CWDontPropagate, &a);
  S = XCreateSimpleWindow(d, T, 150, 10, 40, 40, 2, 0, 0);
  XSelectInput(d, S, ExposureMask | PointerMotionMask | EnterWindowMask | LeaveWindowMask | KeyPressMask);
  drain("-- created");

  XMapSubwindows(d, T);
  XMapWindow(d, G);
  drain("-- children mapped, T not yet");
  XMapWindow(d, T);
  drain("-- T mapped");

  move(30, 40);
  drain("-- into T");
  move(90, 90);
  drain("-- into C");
  move(48, 68);
  drain("-- into G");
  key(XK_Shift_L, 1); key(XK_a, 1); key(XK_a, 0); key(XK_Shift_L, 0);
  drain("-- Shift+a in G (KeyPress stopped by G's do_not_propagate_mask)");
  button(1, 1);
  drain("-- button 1 down in G");
  move(170, 40);
  drain("-- dragged into S");
  button(1, 0);
  drain("-- button 1 up in S");
  key(XK_b, 1); key(XK_b, 0);
  drain("-- b in S");

  /* the queue, searched: four events queued, two taken out of the middle */
  key(XK_c, 1);
  XSync(d, False);
  XQueryKeymap(d, keys);
  printf("keymap c %d\n", (keys[XKeysymToKeycode(d, XK_c) >> 3] >> (XKeysymToKeycode(d, XK_c) & 7)) & 1);
  key(XK_c, 0); key(XK_d, 1); key(XK_d, 0);
  XSync(d, False);
  printf("-- searches\n");
  printf("XCheckWindowEvent T KeyRelease %d", XCheckWindowEvent(d, T, KeyReleaseMask, &e));
  show(&e);
  printf("XCheckMaskEvent KeyPress %d", XCheckMaskEvent(d, KeyPressMask, &e));
  show(&e);
  printf("XCheckWindowEvent C KeyPress %d\n", XCheckWindowEvent(d, C, KeyPressMask, &e));
  printf("XCheckTypedEvent ButtonPress %d\n", XCheckTypedEvent(d, ButtonPress, &e));
  XPeekEvent(d, &e);
  printf("XPeekEvent");
  show(&e);
  XPutBackEvent(d, &e);
  printf("QLength %d\n", QLength(d));
  XWindowEvent(d, S, KeyPressMask, &e);
  printf("XWindowEvent S KeyPress");
  show(&e);
  drain("-- the rest, in order");

  XUnmapWindow(d, C);
  drain("-- C unmapped");
  attrs("C", C); attrs("G", G); attrs("T", T);
  XMoveResizeWindow(d, S, 100, 50, 60, 30);
  drain("-- S moved and resized away from the pointer");
  XReparentWindow(d, G, T, 0, 0);
  drain("-- G reparented into T");
  XRaiseWindow(d, G);
  XMapWindow(d, C);
  drain("-- C mapped again");
  XDestroyWindow(d, S);
  drain("-- S destroyed");

  XQueryTree(d, T, &r, &p, &kids, &n);
  printf("XQueryTree T: root %s parent %s children", wn(r), wn(p));
  for (unsigned i = 0; i < n; i++) printf(" %s", wn(kids[i]));
  printf("\n");
  if (kids) XFree(kids);
  XGetGeometry(d, C, &r, &x, &y, &w, &h, &bw, &depth);
  printf("XGetGeometry C: root %s %d,%d %ux%u border %u\n", wn(r), x, y, w, h, bw);
  XTranslateCoordinates(d, G, root, 1, 2, &x, &y, &child);
  printf("XTranslateCoordinates G 1,2 -> root %d,%d child %s\n", x, y, wn(child));
  XTranslateCoordinates(d, root, T, 50, 70, &x, &y, &child);
  printf("XTranslateCoordinates root 50,70 -> T %d,%d child %s\n", x, y, wn(child));
  button(3, 1);
  XSync(d, False);
  XQueryPointer(d, T, &r, &child, &rx, &ry, &x, &y, &mask);
  printf("XQueryPointer T: root %s child %s root %d,%d win %d,%d mask 0x%x\n", wn(r), wn(child), rx, ry, x, y, mask);
  button(3, 0);
  drain("-- button 3 clicked in T");

  printf("-- XLookupString\n");
  lookup(XK_a, 0); lookup(XK_a, ShiftMask); lookup(XK_a, LockMask); lookup(XK_a, ShiftMask | LockMask);
  lookup(XK_a, ControlMask); lookup(XK_1, 0); lookup(XK_1, ShiftMask); lookup(XK_1, LockMask);
  lookup(XK_bracketleft, ControlMask); lookup(XK_Return, 0); lookup(XK_Escape, 0); lookup(XK_Up, 0);
  lookup(XK_KP_End, 0); lookup(XK_KP_End, Mod2Mask);
  {
    KeyCode k = XKeysymToKeycode(d, XK_a);
    int per;
    KeySym *map = XGetKeyboardMapping(d, k, 1, &per);
    printf("  XKeycodeToKeysym a 0 %s 1 %s, mapping %s %s\n", XKeysymToString(XKeycodeToKeysym(d, k, 0)),
           XKeysymToString(XKeycodeToKeysym(d, k, 1)), XKeysymToString(map[0]), XKeysymToString(map[1]));
    XFree(map);
    printf("  XStringToKeysym Next 0x%lx BackSpace 0x%lx\n", XStringToKeysym("Next"), XStringToKeysym("BackSpace"));
  }
  XCloseDisplay(d);
  return 0;
}
