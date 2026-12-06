/*
 * core-egl.c -- an OpenGL 3.3 CORE profile context for a reference scene, in the oracle container.
 *
 * tools/gate-gl-core.mjs generates scene.c from the same list of GL calls it gives PRISM's gl.js, and
 * links it with this file: a surfaceless EGL display (Mesa, llvmpipe), a 3.3 core context, and a
 * framebuffer object of W x H standing for the window, since a surfaceless context has none. The scene
 * binds framebuffer 0 through prism_bindFramebuffer, which means that one. After the scene the window
 * is read back and written to core.rgba as W * H * 4 bytes, BOTTOM row first (glReadPixels' order).
 *
 *   gcc -o core core-egl.c scene.c -lEGL -lOpenGL && ./core W H
 */
#define GL_GLEXT_PROTOTYPES
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GL/gl.h>
#include <GL/glext.h>
#include <stdio.h>
#include <stdlib.h>

void scene(void);
static GLuint windowFb;
void prism_bindFramebuffer(GLenum target, GLuint fb) { glBindFramebuffer(target, fb ? fb : windowFb); }

int main(int argc, char **argv)
{
  int w = argc > 2 ? atoi(argv[1]) : 64, h = argc > 2 ? atoi(argv[2]) : 48;
  PFNEGLGETPLATFORMDISPLAYEXTPROC getDisplay = (PFNEGLGETPLATFORMDISPLAYEXTPROC)eglGetProcAddress("eglGetPlatformDisplayEXT");
  EGLDisplay d = getDisplay(EGL_PLATFORM_SURFACELESS_MESA, EGL_DEFAULT_DISPLAY, NULL);
  if (!eglInitialize(d, NULL, NULL)) { fprintf(stderr, "core-egl: eglInitialize failed\n"); return 2; }
  eglBindAPI(EGL_OPENGL_API);
  static const EGLint cfg[] = { EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_BIT, EGL_NONE };
  EGLConfig c; EGLint n;
  if (!eglChooseConfig(d, cfg, &c, 1, &n) || n < 1) { fprintf(stderr, "core-egl: no config\n"); return 2; }
  static const EGLint attrs[] = { EGL_CONTEXT_MAJOR_VERSION, 3, EGL_CONTEXT_MINOR_VERSION, 3,
    EGL_CONTEXT_OPENGL_PROFILE_MASK, EGL_CONTEXT_OPENGL_CORE_PROFILE_BIT, EGL_NONE };
  EGLContext ctx = eglCreateContext(d, c, EGL_NO_CONTEXT, attrs);
  if (!ctx || !eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, ctx)) { fprintf(stderr, "core-egl: no 3.3 core context\n"); return 2; }
  GLint profile = 0;
  glGetIntegerv(GL_CONTEXT_PROFILE_MASK, &profile);
  if (!(profile & GL_CONTEXT_CORE_PROFILE_BIT)) { fprintf(stderr, "core-egl: the context is not a core profile one\n"); return 2; }
  GLuint rb;
  glGenFramebuffers(1, &windowFb); glBindFramebuffer(GL_FRAMEBUFFER, windowFb);
  glGenRenderbuffers(1, &rb); glBindRenderbuffer(GL_RENDERBUFFER, rb); glRenderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, w, h);
  glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, rb);
  if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) { fprintf(stderr, "core-egl: incomplete framebuffer\n"); return 2; }
  glViewport(0, 0, w, h);
  scene();
  GLenum e = glGetError();
  if (e) { fprintf(stderr, "core-egl: GL error 0x%x after the scene\n", e); return 3; }
  unsigned char *px = malloc((size_t)w * h * 4);
  glBindFramebuffer(GL_FRAMEBUFFER, windowFb);
  glReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, px);
  FILE *f = fopen("core.rgba", "wb");
  fwrite(px, 1, (size_t)w * h * 4, f);
  fclose(f);
  return 0;
}
