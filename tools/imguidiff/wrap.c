/*
 * wrap.c -- the native side of tools/gate-imgui.mjs: Dear ImGui's examples/example_sdl2_opengl2 built by
 * g++ against the REAL SDL 2 (2.26.5, the oracle's), drawn by Mesa (llvmpipe) on a surfaceless EGL
 * context and a framebuffer object -- with exactly the parts of SDL that depend on time, the window
 * system or focus replaced, by `ld --wrap`, with what src/env/sdl2.js and src/env/sdl2gl.js do under
 * PRISM's virtual clock (src/env/clock.js). Each replacement says what it transcribes:
 *
 *   the clock          virtualClock(): every reading advances 1/1024 ms; SDL_GetTicks and
 *                      SDL_GetPerformanceCounter read it (milliseconds, at a frequency of 1000)
 *   the window         SDL_CreateWindow on the dummy driver, without SDL_WINDOW_OPENGL (it has no GL);
 *                      SDL_GetWindowFlags 0, the keyboard and mouse focus the window, the driver
 *                      "prism", no DPI (-1), the drawable the window's size
 *   GL                 SDL_GL_CreateContext: EGL surfaceless + a w x h FBO (RGBA8, 24-bit depth) as
 *                      tools/cubediff/wrap.c; MakeCurrent, SetSwapInterval, SetAttribute accepted
 *   SDL_GL_SwapWindow  the frame: its FNV-1a hash as `frame N <hash>` (top row first), with PPM=n,..
 *                      those frames as imgui-frame-N.ppm; FRAMES=n stops after the n-th. Then the
 *                      events PRISM made for this frame, replayed (below)
 *   SDL_PollEvent      the queue those make, and nothing else
 */
#include <SDL.h>
#include <EGL/egl.h>
#include <EGL/eglext.h>
#define GL_GLEXT_PROTOTYPES 1
#include <GL/gl.h>
#include <GL/glext.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

SDL_Window *__real_SDL_CreateWindow(const char *, int, int, int, int, Uint32);

static double t_ms = 0;
static int clock_now(void) { t_ms += 1.0 / 1024; return (int)t_ms; }

Uint32 __wrap_SDL_GetTicks(void) { return (Uint32)clock_now(); }
Uint64 __wrap_SDL_GetPerformanceCounter(void) { return (Uint64)clock_now(); }
Uint64 __wrap_SDL_GetPerformanceFrequency(void) { return 1000; }
void __wrap_SDL_Delay(Uint32 ms) { if ((int)ms > 0) t_ms += ms; }

/* ---- the window */
static SDL_Window *win;
static int vw = 640, vh = 480, frames;
SDL_Window *__wrap_SDL_CreateWindow(const char *title, int x, int y, int w, int h, Uint32 flags) {
  win = __real_SDL_CreateWindow(title, x, y, w, h, flags & ~SDL_WINDOW_OPENGL);
  vw = w; vh = h;
  return win;
}
Uint32 __wrap_SDL_GetWindowFlags(SDL_Window *w) { (void)w; return 0; }
SDL_Window *__wrap_SDL_GetKeyboardFocus(void) { return win; }
SDL_Window *__wrap_SDL_GetMouseFocus(void) { return win; }
const char *__wrap_SDL_GetCurrentVideoDriver(void) { return "prism"; }
int __wrap_SDL_GetDisplayDPI(int i, float *d, float *h, float *v) { (void)i; (void)d; (void)h; (void)v; return -1; }
void __wrap_SDL_GetWindowSize(SDL_Window *w, int *pw, int *ph) { (void)w; if (pw) *pw = vw; if (ph) *ph = vh; }
void __wrap_SDL_GL_GetDrawableSize(SDL_Window *w, int *pw, int *ph) { (void)w; if (pw) *pw = vw; if (ph) *ph = vh; }
Uint32 __wrap_SDL_GetWindowID(SDL_Window *w) { (void)w; return 1; }

/* ---- GL */
int __wrap_SDL_GL_SetAttribute(SDL_GLattr a, int v) { (void)a; (void)v; return 0; }
int __wrap_SDL_GL_MakeCurrent(SDL_Window *w, SDL_GLContext c) { (void)w; (void)c; return 0; }
int __wrap_SDL_GL_SetSwapInterval(int n) { (void)n; return 0; }
void __wrap_SDL_GL_DeleteContext(SDL_GLContext c) { (void)c; }
SDL_GLContext __wrap_SDL_GL_CreateContext(SDL_Window *w) {
  PFNEGLGETPLATFORMDISPLAYEXTPROC get = (PFNEGLGETPLATFORMDISPLAYEXTPROC)eglGetProcAddress("eglGetPlatformDisplayEXT");
  EGLDisplay d = get(EGL_PLATFORM_SURFACELESS_MESA, EGL_DEFAULT_DISPLAY, NULL);
  static const EGLint cfg[] = { EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_BIT, EGL_NONE };
  EGLConfig conf; EGLint n;
  EGLContext ctx;
  GLuint fb, rb[2];
  (void)w;
  if (!eglInitialize(d, NULL, NULL)) { fprintf(stderr, "imgui wrap: eglInitialize failed\n"); exit(2); }
  eglBindAPI(EGL_OPENGL_API);
  if (!eglChooseConfig(d, cfg, &conf, 1, &n) || n < 1) { fprintf(stderr, "imgui wrap: no config\n"); exit(2); }
  ctx = eglCreateContext(d, conf, EGL_NO_CONTEXT, NULL);
  if (!eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, ctx)) { fprintf(stderr, "imgui wrap: makeCurrent failed\n"); exit(2); }
  glGenFramebuffers(1, &fb); glBindFramebuffer(GL_FRAMEBUFFER, fb);
  glGenRenderbuffers(2, rb);
  glBindRenderbuffer(GL_RENDERBUFFER, rb[0]); glRenderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, vw, vh);
  glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, rb[0]);
  glBindRenderbuffer(GL_RENDERBUFFER, rb[1]); glRenderbufferStorage(GL_RENDERBUFFER, GL_DEPTH_COMPONENT24, vw, vh);
  glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_RENDERBUFFER, rb[1]);
  if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) { fprintf(stderr, "imgui wrap: incomplete framebuffer\n"); exit(2); }
  glViewport(0, 0, vw, vh);
  return (SDL_GLContext)ctx;
}

/*
 * ---- input: the events PRISM's SDL 2 made for the script (tools/gate-imgui.mjs records them as
 * sdl2.js pushKey and pushMouse built them, SDL_events.h's layouts), replayed after the same frames.
 * Each line is one push -- `frame hex,hex,...` (zero or more 56-byte events) -- and a push reads the
 * clock once, as pushKey and pushMouse do; the events carry that reading as their timestamp.
 */
struct push { int frame, n; Uint8 ev[4][56]; };
static struct push script[4096];
static int nscript, scriptAt, loaded;
static Uint8 queue[256][56];
static int qh, qt;
static int hexval(int c) { return c <= '9' ? c - '0' : (c | 32) - 'a' + 10; }
static void load_script(void) {
  const char *f = getenv("EVENTS");
  FILE *fp;
  static char line[1024];
  loaded = 1;
  if (!f || !(fp = fopen(f, "r"))) return;
  while (nscript < 4096 && fgets(line, sizeof line, fp)) {
    struct push *p = &script[nscript];
    char *s = line;
    p->frame = (int)strtol(s, &s, 10);
    p->n = 0;
    while (*s == ' ' || *s == ',') s++;
    while (p->n < 4 && s[0] && s[0] != '\n' && s[1]) {
      int i;
      for (i = 0; i < 56; i++) p->ev[p->n][i] = (Uint8)(hexval(s[2 * i]) * 16 + hexval(s[2 * i + 1]));
      s += 112; p->n++;
      while (*s == ',') s++;
    }
    nscript++;
  }
  fclose(fp);
}
static void replay(int frame) {
  if (!loaded) load_script();
  while (scriptAt < nscript && script[scriptAt].frame <= frame) {
    struct push *p = &script[scriptAt++];
    Uint32 now = (Uint32)clock_now();
    int k;
    for (k = 0; k < p->n; k++) { memcpy(queue[qt], p->ev[k], 56); memcpy(queue[qt] + 4, &now, 4); qt = (qt + 1) & 255; }
  }
}
int __wrap_SDL_PollEvent(SDL_Event *e) {
  if (!e) return qh != qt;
  if (qh == qt) return 0;
  memset(e, 0, sizeof *e);
  memcpy(e, queue[qh], 56);
  qh = (qh + 1) & 255;
  return 1;
}

/* ---- a diagnosis: with SCISSOR_LOG=n, every glScissor of frame n printed as `scissor x y w h` */
void __real_glScissor(GLint, GLint, GLsizei, GLsizei);
void __wrap_glScissor(GLint x, GLint y, GLsizei w, GLsizei h) {
  const char *e = getenv("SCISSOR_LOG");
  if (e && atoi(e) == frames + 1) printf("scissor %d %d %d %d\n", x, y, w, h);
  __real_glScissor(x, y, w, h);
}

/* ---- the frame */
static int wanted(int n) {
  const char *p = getenv("PPM");
  while (p && *p) { if (atoi(p) == n) return 1; p = strchr(p, ','); if (p) p++; }
  return 0;
}
void __wrap_SDL_GL_SwapWindow(SDL_Window *w) {
  int stop = getenv("FRAMES") ? atoi(getenv("FRAMES")) : 1000, x, y;
  unsigned char *px;
  Uint32 h = 0x811c9dc5u;
  (void)w;
  glFinish();
  px = malloc((size_t)vw * vh * 4);
  glReadPixels(0, 0, vw, vh, GL_RGBA, GL_UNSIGNED_BYTE, px);
  for (y = vh - 1; y >= 0; y--) for (x = 0; x < vw * 4; x++) h = (h ^ px[(size_t)y * vw * 4 + x]) * 16777619u;
  printf("frame %d %08x\n", ++frames, h);
  if (wanted(frames)) {
    char name[64];
    FILE *o;
    sprintf(name, "imgui-frame-%d.ppm", frames);
    o = fopen(name, "wb");
    fprintf(o, "P6\n%d %d\n255\n", vw, vh);
    for (y = vh - 1; y >= 0; y--) for (x = 0; x < vw; x++) fwrite(px + ((size_t)y * vw + x) * 4, 1, 3, o);
    fclose(o);
  }
  free(px);
  if (frames >= stop) { fflush(stdout); exit(0); }
  replay(frames);
}
