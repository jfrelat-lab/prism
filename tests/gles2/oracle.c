/* oracle.c -- queries.c asked of Mesa's OpenGL ES 2.0 in memory (EGL, no window): tools/gate-gles2.mjs's reference. */
#include <EGL/egl.h>
#include <GLES2/gl2.h>
#include <stdio.h>
void queries(void);
int main(void) {
  static const EGLint ca[] = { EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT, EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_DEPTH_SIZE, 24, EGL_NONE }, sa[] = { EGL_WIDTH, 32, EGL_HEIGHT, 32, EGL_NONE }, xa[] = { EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE };
  EGLDisplay d = eglGetDisplay(EGL_DEFAULT_DISPLAY);
  EGLConfig c;
  EGLint n;
  EGLSurface s;
  EGLContext x;
  if (!eglInitialize(d, 0, 0) || !eglBindAPI(EGL_OPENGL_ES_API) || !eglChooseConfig(d, ca, &c, 1, &n) || !n) { fprintf(stderr, "no OpenGL ES 2\n"); return 1; }
  s = eglCreatePbufferSurface(d, c, sa);
  x = eglCreateContext(d, c, 0, xa);
  eglMakeCurrent(d, s, s, x);
  queries();
  return 0;
}
