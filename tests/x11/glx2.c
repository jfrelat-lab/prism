/*
 * glx2.c -- two top-level X windows, each with its own GLX context, drawn in turn: what Blender does
 * with its render window. tools/gate-glx-windows.mjs builds it against the real libX11/libGL on Xvfb
 * (Mesa) and with PRISM, and the two must print the same lines.
 *
 *   1. window A (64x48), context a: its viewport, a red clear and a green left half -- not swapped;
 *   2. window B (40x32), context b sharing a's objects: its viewport, a blue clear and a white square;
 *      read back and swapped;
 *   3. window A again, context a: its viewport (a's own, not b's), a yellow right half drawn over what
 *      step 1 left in A's back buffer, which a GL keeps for A while B is drawn; read back and swapped.
 *
 * Every shape is an axis-aligned rectangle on pixel boundaries, so both sides draw the same pixels.
 */
#include <X11/Xlib.h>
#include <GL/gl.h>
#include <GL/glx.h>
#include <stdio.h>
#include <stdlib.h>

static void rect(float x0, float y0, float x1, float y1) {
  glBegin(GL_QUADS); glVertex2f(x0, y0); glVertex2f(x1, y0); glVertex2f(x1, y1); glVertex2f(x0, y1); glEnd();
}

static void viewport(const char *what) {
  GLint v[4], s[4];
  glGetIntegerv(GL_VIEWPORT, v); glGetIntegerv(GL_SCISSOR_BOX, s);
  printf("%s viewport %d %d %d %d scissor %d %d %d %d\n", what, v[0], v[1], v[2], v[3], s[0], s[1], s[2], s[3]);
}

/* The back buffer read: its size, an FNV-1a hash of its RGB bytes, and the colour at four points. */
static void readBack(const char *what, int w, int h) {
  unsigned char *px = malloc(w * h * 3);
  unsigned int hash = 2166136261u;
  int k;
  glPixelStorei(GL_PACK_ALIGNMENT, 1);
  glReadPixels(0, 0, w, h, GL_RGB, GL_UNSIGNED_BYTE, px);
  for (k = 0; k < w * h * 3; k++) hash = (hash ^ px[k]) * 16777619u;
  printf("%s %dx%d %08x", what, w, h, hash);
  {
    int at[4][2] = { { 2, 2 }, { w - 3, 2 }, { 2, h - 3 }, { w / 2 - 1, h / 2 } };
    for (k = 0; k < 4; k++) { unsigned char *p = px + 3 * (at[k][1] * w + at[k][0]); printf(" (%d,%d)=%d,%d,%d", at[k][0], at[k][1], p[0], p[1], p[2]); }
  }
  printf("\n");
  free(px);
}

static Window makeWindow(Display *d, XVisualInfo *vi, int w, int h) {
  XSetWindowAttributes a;
  Window win;
  a.colormap = XCreateColormap(d, RootWindow(d, vi->screen), vi->visual, AllocNone);
  a.border_pixel = 0;
  a.event_mask = ExposureMask | StructureNotifyMask;
  win = XCreateWindow(d, RootWindow(d, vi->screen), 0, 0, w, h, 0, vi->depth, InputOutput, vi->visual, CWColormap | CWBorderPixel | CWEventMask, &a);
  XMapWindow(d, win);
  return win;
}

int main(void) {
  static int attrs[] = { GLX_RGBA, GLX_RED_SIZE, 8, GLX_GREEN_SIZE, 8, GLX_BLUE_SIZE, 8, GLX_DEPTH_SIZE, 16, GLX_DOUBLEBUFFER, None };
  Display *d = XOpenDisplay(NULL);
  XVisualInfo *vi;
  GLXContext a, b;
  Window wa, wb;
  if (!d) { fprintf(stderr, "no display\n"); return 2; }
  vi = glXChooseVisual(d, DefaultScreen(d), attrs);
  if (!vi) { fprintf(stderr, "no visual\n"); return 2; }
  wa = makeWindow(d, vi, 64, 48);
  wb = makeWindow(d, vi, 40, 32);
  a = glXCreateContext(d, vi, NULL, True);
  b = glXCreateContext(d, vi, a, True);
  XSync(d, False);

  glXMakeCurrent(d, wa, a);
  viewport("A1");
  glClearColor(1, 0, 0, 1); glClear(GL_COLOR_BUFFER_BIT);
  glColor3f(0, 1, 0); rect(-1, -1, 0, 1);
  glFinish();

  glXMakeCurrent(d, wb, b);
  viewport("B1");
  glClearColor(0, 0, 1, 1); glClear(GL_COLOR_BUFFER_BIT);
  glColor3f(1, 1, 1); rect(-0.5f, -0.5f, 0.5f, 0.5f);
  readBack("B1", 40, 32);
  glXSwapBuffers(d, wb);

  glXMakeCurrent(d, wa, a);
  viewport("A2");
  glColor3f(1, 1, 0); rect(0, -1, 1, 1);
  readBack("A2", 64, 48);
  glXSwapBuffers(d, wa);

  glXMakeCurrent(d, None, NULL);
  glXDestroyContext(d, b); glXDestroyContext(d, a);
  XDestroyWindow(d, wb); XDestroyWindow(d, wa);
  XCloseDisplay(d);
  return 0;
}
