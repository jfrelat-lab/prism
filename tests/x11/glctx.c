/*
 * glctx.c -- GL contexts apart and sharing, on a window and on pbuffers, switched the way an engine that
 * draws its textures off screen switches them. tools/gate-gl-contexts.mjs builds it against the real
 * libX11/libGL on Xvfb (Mesa) and with PRISM, and the two must print the same lines.
 *
 * Contexts a and b share their objects, c shares nothing. Every shape is an axis-aligned rectangle on
 * pixel boundaries and every texture is sampled GL_NEAREST at texel centres, so both sides draw the same.
 */
#define GL_GLEXT_PROTOTYPES 1
#include <X11/Xlib.h>
#include <GL/gl.h>
#include <GL/glext.h>
#include <GL/glx.h>
#include <stdio.h>
#include <stdlib.h>

#define W 64
#define H 48
#define PW 32
#define PH 16

static Display *d;
static Window win;

static void rect(float x0, float y0, float x1, float y1) {
  glBegin(GL_QUADS);
  glTexCoord2f(0, 0); glVertex2f(x0, y0); glTexCoord2f(1, 0); glVertex2f(x1, y0);
  glTexCoord2f(1, 1); glVertex2f(x1, y1); glTexCoord2f(0, 1); glVertex2f(x0, y1);
  glEnd();
}

/* The state one context must not see of another's. */
static void state(const char *what) {
  GLint v[4], s[4], mode, tex, depth, stencil, array, blend[2], prog, depthFunc, align;
  GLfloat col[4], mv[16], clear[4], env[4];
  glGetIntegerv(GL_VIEWPORT, v); glGetIntegerv(GL_SCISSOR_BOX, s); glGetIntegerv(GL_MATRIX_MODE, &mode);
  glGetIntegerv(GL_TEXTURE_BINDING_2D, &tex); glGetIntegerv(GL_ARRAY_BUFFER_BINDING_ARB, &array);
  glGetIntegerv(GL_BLEND_SRC, &blend[0]); glGetIntegerv(GL_BLEND_DST, &blend[1]); glGetIntegerv(GL_DEPTH_FUNC, &depthFunc);
  glGetIntegerv(GL_UNPACK_ALIGNMENT, &align);
  glGetFloatv(GL_CURRENT_COLOR, col); glGetFloatv(GL_MODELVIEW_MATRIX, mv); glGetFloatv(GL_COLOR_CLEAR_VALUE, clear);
  glGetProgramEnvParameterfvARB(GL_VERTEX_PROGRAM_ARB, 3, env);
  glGetProgramivARB(GL_VERTEX_PROGRAM_ARB, GL_PROGRAM_BINDING_ARB, &prog);
  glGetIntegerv(GL_DEPTH_BITS, &depth); glGetIntegerv(GL_STENCIL_BITS, &stencil);
  printf("%s viewport %d %d %d %d scissor %d %d %d %d mode %x tex %d buffer %d blend %x %x depthfunc %x align %d\n", what,
    v[0], v[1], v[2], v[3], s[0], s[1], s[2], s[3], mode, tex, array, blend[0], blend[1], depthFunc, align);
  printf("%s on: depth %d blend %d texture %d light %d varray %d; colour %g %g %g %g mv %g %g %g clear %g %g %g %g env %g %g prog %d\n", what,
    glIsEnabled(GL_DEPTH_TEST), glIsEnabled(GL_BLEND), glIsEnabled(GL_TEXTURE_2D), glIsEnabled(GL_LIGHTING), glIsEnabled(GL_VERTEX_ARRAY),
    col[0], col[1], col[2], col[3], mv[0], mv[12], mv[13], clear[0], clear[1], clear[2], clear[3], env[0], env[3], prog);
}

static void objects(const char *what) {
  printf("%s textures %d %d list %d buffer %d program %d\n", what, glIsTexture(1), glIsTexture(2), glIsList(1), glIsBufferARB(1), glIsProgramARB(1));
}

/* The drawable read: an FNV-1a hash of its bytes, RGBA in a pbuffer and RGB in a window, and four pixels. */
static void readBack(const char *what, int w, int h, int alpha) {
  int n = alpha ? 4 : 3, k;
  unsigned char *px = malloc(w * h * 4);
  unsigned int hash = 2166136261u;
  glPixelStorei(GL_PACK_ALIGNMENT, 1);
  glReadPixels(0, 0, w, h, alpha ? GL_RGBA : GL_RGB, GL_UNSIGNED_BYTE, px);
  for (k = 0; k < w * h * n; k++) hash = (hash ^ px[k]) * 16777619u;
  printf("%s %dx%d %08x", what, w, h, hash);
  {
    int at[4][2] = { { 2, 2 }, { w - 3, 2 }, { 2, h - 3 }, { w / 2 - 1, h / 2 } };
    for (k = 0; k < 4; k++) {
      unsigned char *p = px + n * (at[k][1] * w + at[k][0]);
      printf(" (%d,%d)=%d,%d,%d", at[k][0], at[k][1], p[0], p[1], p[2]);
      if (alpha) printf(",%d", p[3]);
    }
  }
  printf("\n");
  free(px);
}

static void texture(int id, int r, int g, int b) {
  unsigned char px[2 * 2 * 4];
  int k;
  for (k = 0; k < 4; k++) { px[4 * k] = k & 1 ? r : r / 2; px[4 * k + 1] = k & 1 ? g : g / 2; px[4 * k + 2] = k & 2 ? b : b / 2; px[4 * k + 3] = 255; }
  glBindTexture(GL_TEXTURE_2D, id);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
  glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 2, 2, 0, GL_RGBA, GL_UNSIGNED_BYTE, px);
}

int main(void) {
  static int attrs[] = { GLX_RGBA, GLX_RED_SIZE, 8, GLX_GREEN_SIZE, 8, GLX_BLUE_SIZE, 8, GLX_DEPTH_SIZE, 16, GLX_DOUBLEBUFFER, None };
  static const int config[] = { GLX_DRAWABLE_TYPE, GLX_PBUFFER_BIT | GLX_WINDOW_BIT, GLX_RENDER_TYPE, GLX_RGBA_BIT, GLX_RED_SIZE, 8, GLX_GREEN_SIZE, 8,
    GLX_BLUE_SIZE, 8, GLX_ALPHA_SIZE, 8, GLX_DEPTH_SIZE, 24, GLX_DOUBLEBUFFER, True, None };
  static const int pb[] = { GLX_PBUFFER_WIDTH, PW, GLX_PBUFFER_HEIGHT, PH, GLX_PRESERVED_CONTENTS, True, None };
  static const float corners[] = { -1, -1, 1, -1, 1, 1, -1, 1 };
  XSetWindowAttributes at;
  XVisualInfo *vi;
  GLXFBConfig *fb;
  GLXPbuffer p, q;
  GLXContext a, b, c;
  GLint bits;
  GLuint id;
  int n = 0, k;
  d = XOpenDisplay(NULL);
  if (!d) { fprintf(stderr, "no display\n"); return 2; }
  vi = glXChooseVisual(d, DefaultScreen(d), attrs);
  fb = glXChooseFBConfig(d, DefaultScreen(d), config, &n);
  if (!vi || !fb || !n) { fprintf(stderr, "no visual or configuration\n"); return 2; }
  at.colormap = XCreateColormap(d, RootWindow(d, vi->screen), vi->visual, AllocNone);
  at.border_pixel = 0; at.event_mask = ExposureMask;
  win = XCreateWindow(d, RootWindow(d, vi->screen), 0, 0, W, H, 0, vi->depth, InputOutput, vi->visual, CWColormap | CWBorderPixel | CWEventMask, &at);
  XMapWindow(d, win); XSync(d, False);
  a = glXCreateNewContext(d, fb[0], GLX_RGBA_TYPE, NULL, True);
  b = glXCreateNewContext(d, fb[0], GLX_RGBA_TYPE, a, True);
  c = glXCreateNewContext(d, fb[0], GLX_RGBA_TYPE, NULL, True);
  p = glXCreatePbuffer(d, fb[0], pb);
  q = glXCreatePbuffer(d, fb[0], pb);
  if (!a || !b || !c || !p || !q) { fprintf(stderr, "no context or pbuffer\n"); return 2; }

  /* a on the window: objects, and state of every kind set away from its initial value. */
  glXMakeCurrent(d, win, a);
  state("a first");
  texture(1, 255, 0, 0);
  glNewList(1, GL_COMPILE); glColor4f(0, 1, 0, 0.5f); rect(-0.5f, -0.5f, 0.5f, 0.5f); glEndList();
  glBindBufferARB(GL_ARRAY_BUFFER_ARB, 1);
  glBufferDataARB(GL_ARRAY_BUFFER_ARB, sizeof corners, corners, GL_STATIC_DRAW_ARB);
  glVertexPointer(2, GL_FLOAT, 0, 0); glEnableClientState(GL_VERTEX_ARRAY);
  glBindProgramARB(GL_VERTEX_PROGRAM_ARB, 1);
  glProgramEnvParameter4fARB(GL_VERTEX_PROGRAM_ARB, 3, 5, 6, 7, 8);
  glTranslatef(0.25f, 0.5f, 0); glMatrixMode(GL_TEXTURE); glPixelStorei(GL_UNPACK_ALIGNMENT, 2);
  glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA); glEnable(GL_BLEND);
  glDepthFunc(GL_LEQUAL); glEnable(GL_DEPTH_TEST);
  glClearColor(0, 0, 1, 1); glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
  glColor4f(1, 1, 0, 1);
  glPushMatrix(); glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity(); glTranslatef(0, 0, -0.5f); rect(-1, -1, 0, 1); glPopMatrix();
  state("a set");

  /* b on a pbuffer: GL's initial state, a's objects, an alpha channel. */
  glXMakeCurrent(d, p, b);
  state("b first"); objects("b");
  glGetIntegerv(GL_ALPHA_BITS, &bits); printf("b alpha bits %d\n", bits);
  glClearColor(0.2f, 0.4f, 0.6f, 0.2f); glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
  glCallList(1);
  glEnable(GL_TEXTURE_2D); glBindTexture(GL_TEXTURE_2D, 1); glColor4f(1, 1, 1, 1); rect(0.5f, -1, 1, 1);
  glReadBuffer(GL_BACK);
  glGenTextures(1, &id); printf("b generates %u\n", id);
  glBindTexture(GL_TEXTURE_2D, 2);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
  glCopyTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 0, 0, PW, PH, 0);
  readBack("b", PW, PH, 1);

  /* c on the other pbuffer: none of their objects, its own under the same names. */
  glXMakeCurrent(d, q, c);
  state("c first"); objects("c");
  texture(1, 255, 255, 0);
  glNewList(1, GL_COMPILE); glColor4f(1, 0, 1, 1); rect(-1, 0, 0, 1); glEndList();
  glClearColor(0, 0, 0, 0); glClear(GL_COLOR_BUFFER_BIT);
  glCallList(1);
  glEnable(GL_TEXTURE_2D); glColor4f(1, 1, 1, 1); rect(0, -1, 1, 1);
  readBack("c", PW, PH, 1);
  glViewport(4, 2, 16, 8);

  /* a again: its state, the window's colour and depth as it left them, b's copy of the pbuffer blended over. */
  glXMakeCurrent(d, win, a);
  state("a again"); objects("a");
  glDrawArrays(GL_QUADS, 0, 4);                          /* offset by a's matrix, behind the left half */
  glMatrixMode(GL_MODELVIEW); glLoadIdentity();
  glEnable(GL_TEXTURE_2D); glBindTexture(GL_TEXTURE_2D, 1); rect(-1, -1, 1, 0);
  glDisable(GL_DEPTH_TEST);
  glBindTexture(GL_TEXTURE_2D, 2); glColor4f(1, 1, 1, 1); rect(-0.5f, -1.0f / 3, 0.5f, 1.0f / 3);
  readBack("a", W, H, 0);

  /* Three rounds of switches: each pbuffer keeps what it had. No swap between
     them, which would leave the back buffer undefined, and no blending in the window, whose rounding is each GL's own. */
  glDisable(GL_BLEND);
  for (k = 0; k < 3; k++) {
    glXMakeCurrent(d, p, b);
    glDisable(GL_TEXTURE_2D); glColor4f(k * 0.4f, 1, 0, 0.6f); rect(-1 + k * 0.25f, -1, -0.75f + k * 0.25f, 0);
    glBindTexture(GL_TEXTURE_2D, 2); glCopyTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, 0, 0, PW, PH);
    glXMakeCurrent(d, q, c);
    glEnable(GL_SCISSOR_TEST); glScissor(4 * k, 4, 2, 4); glClearColor(1, 1, 1, 1); glClear(GL_COLOR_BUFFER_BIT);
    glXMakeCurrent(d, win, a);
    rect(-0.5f, 1.0f / 3, 0.5f, 1);
    readBack("round", W, H, 0);
  }
  glXSwapBuffers(d, win);
  glXMakeCurrent(d, p, b); readBack("b after", PW, PH, 1); state("b after");
  glXMakeCurrent(d, q, c); readBack("c after", PW, PH, 1); state("c after"); glCallList(1); readBack("c list", PW, PH, 1);

  /* The same context on another drawable keeps its viewport, and draws what is that drawable's. */
  glXMakeCurrent(d, q, b);
  state("b on q"); readBack("b on q", PW, PH, 1);

  /* What b deletes is gone for a, and not for c. */
  id = 2; glDeleteTextures(1, &id); glDeleteLists(1, 1);
  glXMakeCurrent(d, win, a); objects("a after");
  glXMakeCurrent(d, q, c); objects("c after");
  /* A context sharing with one that is destroyed keeps the objects. */
  glXMakeCurrent(d, win, a);
  glXDestroyContext(d, b); glXDestroyPbuffer(d, p);
  objects("a alone");
  printf("error %x\n", glGetError());
  glXMakeCurrent(d, None, NULL);
  glXDestroyContext(d, a); glXDestroyContext(d, c); glXDestroyPbuffer(d, q);
  return 0;
}
