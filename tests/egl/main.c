/* main.c -- PRISM's side of tests/egl: queries.c, then what Mesa's surfaceless EGL has not, a window. Its lines start
 * "window_" and are held to what tools/gate-egl.mjs sizes the window as; each eglSwapBuffers shows one frame (green,
 * then red), whose pixels the gate reads. */
#include <EGL/egl.h>
#include <GLES2/gl2.h>
#include <stdio.h>
void queries(void);
static void say(const char *what, long r) { printf("%s %ld err=0x%x\n", what, r, eglGetError()); }
int main(void) {
  static const EGLint want[] = { EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_DEPTH_SIZE, 24, EGL_SURFACE_TYPE, EGL_WINDOW_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT, EGL_NONE };
  static const EGLint single[] = { EGL_RENDER_BUFFER, EGL_SINGLE_BUFFER, EGL_NONE }, es2[] = { EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE };
  EGLDisplay d;
  EGLConfig c;
  EGLint n, v, visual;
  EGLSurface w;
  EGLContext x;
  queries();
  d = eglGetDisplay(EGL_DEFAULT_DISPLAY);
  eglInitialize(d, 0, 0);
  eglChooseConfig(d, want, &c, 1, &n);
  say("window_configs", n);
  eglGetConfigAttrib(d, c, EGL_NATIVE_VISUAL_ID, &visual);
  say("window_visual", visual);
  say("window_null", eglCreateWindowSurface(d, c, 0, 0) != EGL_NO_SURFACE);
  w = eglCreateWindowSurface(d, c, 1, single);
  say("window", w != EGL_NO_SURFACE);
  say("window_twice", eglCreateWindowSurface(d, c, 1, 0) != EGL_NO_SURFACE);
  v = -7; eglQuerySurface(d, w, EGL_WIDTH, &v); say("window_width", v);
  v = -7; eglQuerySurface(d, w, EGL_HEIGHT, &v); say("window_height", v);
  v = -7; eglQuerySurface(d, w, EGL_RENDER_BUFFER, &v); say("window_render_buffer", v);
  v = -7; eglQuerySurface(d, w, EGL_LARGEST_PBUFFER, &v); say("window_largest_untouched", v);
  x = eglCreateContext(d, c, EGL_NO_CONTEXT, es2);
  say("window_current", eglMakeCurrent(d, w, w, x));
  glViewport(0, 0, 64, 48);
  glClearColor(0, 1, 0, 1); glClear(GL_COLOR_BUFFER_BIT);
  say("window_swap", eglSwapBuffers(d, w));
  glClearColor(1, 0, 0, 1); glClear(GL_COLOR_BUFFER_BIT);
  say("window_swap_again", eglSwapBuffers(d, w));
  eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
  say("window_swap_not_current", eglSwapBuffers(d, w));
  eglTerminate(d);
  return 0;
}
