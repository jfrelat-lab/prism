/* oracle.c -- scenes.so drawn by Mesa's OpenGL ES 1.1 in memory (EGL, no window), a fresh context a scene. On stdout: for
 * each scene its words, a zero, then its 96 x 96 RGB pixels, bottom row first. */
#include <EGL/egl.h>
#include <GLES/gl.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
/* The extensions, which Mesa gives by eglGetProcAddress only. */
#define V(name, params, args) void name params { ((void (*) params)eglGetProcAddress(#name)) args; }
V(glBlendEquationOES, (GLenum a), (a)) V(glDrawTexiOES, (GLint a, GLint b, GLint c, GLint d, GLint e), (a, b, c, d, e)) V(glDrawTexxOES, (GLfixed a, GLfixed b, GLfixed c, GLfixed d, GLfixed e), (a, b, c, d, e)) V(glDrawTexfOES, (GLfloat a, GLfloat b, GLfloat c, GLfloat d, GLfloat e), (a, b, c, d, e))
V(glGenFramebuffersOES, (GLsizei n, GLuint *f), (n, f)) V(glBindFramebufferOES, (GLenum t, GLuint f), (t, f)) V(glFramebufferTexture2DOES, (GLenum a, GLenum b, GLenum c, GLuint d, GLint e), (a, b, c, d, e))
GLenum glCheckFramebufferStatusOES(GLenum t) { return ((GLenum (*)(GLenum))eglGetProcAddress("glCheckFramebufferStatusOES"))(t); }
extern int current, next(void); extern char said[];
int main(void) {
  static const EGLint ca[] = { EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES_BIT, EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_DEPTH_SIZE, 24, EGL_STENCIL_SIZE, 8, EGL_NONE }, sa[] = { EGL_WIDTH, 96, EGL_HEIGHT, 96, EGL_NONE }, xa[] = { EGL_CONTEXT_CLIENT_VERSION, 1, EGL_NONE };
  EGLDisplay d = eglGetDisplay(EGL_DEFAULT_DISPLAY); EGLConfig c; EGLint n; unsigned char p[96 * 96 * 4]; int i;
  if (!eglInitialize(d, 0, 0) || !eglBindAPI(EGL_OPENGL_ES_API) || !eglChooseConfig(d, ca, &c, 1, &n) || !n) { fprintf(stderr, "no OpenGL ES 1\n"); return 1; }
  for (current = 0;; current++) {
    EGLSurface s = eglCreatePbufferSurface(d, c, sa); EGLContext x = eglCreateContext(d, c, 0, xa); eglMakeCurrent(d, s, s, x);
    if (!next()) break;
    glPixelStorei(GL_PACK_ALIGNMENT, 1); glDisable(GL_SCISSOR_TEST); glReadPixels(0, 0, 96, 96, GL_RGBA, GL_UNSIGNED_BYTE, p);
    fwrite(said, 1, strlen(said) + 1, stdout); for (i = 0; i < 96 * 96; i++) fwrite(p + 4 * i, 1, 3, stdout);
    eglMakeCurrent(d, 0, 0, 0); eglDestroyContext(d, x); eglDestroySurface(d, s);
  }
  return 0;
}
