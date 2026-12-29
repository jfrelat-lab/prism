/*
 * gl-caps.c -- every number glEnable takes in Mesa's compatibility context (gl.js VALID_CAPS), one per line.
 *
 *   gcc -O0 -o caps gl-caps.c -lEGL -lOpenGL && ./caps     (in the oracle container)
 */
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GL/gl.h>
#include <stdio.h>
int main(void) {
  PFNEGLGETPLATFORMDISPLAYEXTPROC gd = (PFNEGLGETPLATFORMDISPLAYEXTPROC)eglGetProcAddress("eglGetPlatformDisplayEXT");
  EGLDisplay d = gd(EGL_PLATFORM_SURFACELESS_MESA, EGL_DEFAULT_DISPLAY, NULL);
  eglInitialize(d, 0, 0);
  eglBindAPI(EGL_OPENGL_API);
  static const EGLint ca[] = { EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_BIT, EGL_NONE };
  EGLConfig c; EGLint n; eglChooseConfig(d, ca, &c, 1, &n);
  EGLContext x = eglCreateContext(d, c, EGL_NO_CONTEXT, 0);
  if (!eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, x)) { fprintf(stderr, "no context\n"); return 2; }
  fprintf(stderr, "%s / %s\n", glGetString(GL_VERSION), glGetString(GL_RENDERER));
  while (glGetError()) ;
  for (unsigned v = 0; v < 0x10000; v++) {
    glEnable(v);
    GLenum e = glGetError();
    glDisable(v);
    while (glGetError()) ;
    if (e != GL_INVALID_ENUM) printf("0x%x %x\n", v, e);
  }
  return 0;
}
