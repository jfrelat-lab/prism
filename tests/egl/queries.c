/* queries.c -- what an EGL 1.4 program asks of its EGL, one answer a line, on a display with pbuffers: the errors of a
 * wrong display, configuration, surface, context or attribute; the state each call leaves; every configuration's
 * attributes; and eglChooseConfig's answer to a dozen attribute lists. Called by oracle.c on Mesa's EGL (surfaceless) and
 * by main.c on PRISM's (src/env/egl.js); tools/gate-egl.mjs holds the two. */
#include <EGL/egl.h>
#include <stdio.h>
#include <string.h>

#define BAD ((void *)0x7777)
static EGLDisplay d;
static const EGLint ATTRS[] = { EGL_CONFIG_ID, EGL_BUFFER_SIZE, EGL_RED_SIZE, EGL_GREEN_SIZE, EGL_BLUE_SIZE, EGL_ALPHA_SIZE, EGL_LUMINANCE_SIZE,
  EGL_ALPHA_MASK_SIZE, EGL_DEPTH_SIZE, EGL_STENCIL_SIZE, EGL_SAMPLE_BUFFERS, EGL_SAMPLES, EGL_SURFACE_TYPE, EGL_RENDERABLE_TYPE, EGL_CONFORMANT,
  EGL_CONFIG_CAVEAT, EGL_COLOR_BUFFER_TYPE, EGL_LEVEL, EGL_NATIVE_RENDERABLE, EGL_NATIVE_VISUAL_TYPE, EGL_TRANSPARENT_TYPE,
  EGL_TRANSPARENT_RED_VALUE, EGL_TRANSPARENT_GREEN_VALUE, EGL_TRANSPARENT_BLUE_VALUE, EGL_BIND_TO_TEXTURE_RGB, EGL_BIND_TO_TEXTURE_RGBA,
  EGL_MIN_SWAP_INTERVAL, EGL_MAX_SWAP_INTERVAL,
  0x3339 /* EGL_COLOR_COMPONENT_TYPE_EXT (EGL_EXT_pixel_format_float): Mesa's; PRISM's has no float configurations */ };
#define NATTRS ((int)(sizeof ATTRS / sizeof *ATTRS))

static void say(const char *what, long r) { printf("%s %ld err=0x%x\n", what, r, eglGetError()); }

/* eglChooseConfig of `list` (EGL_NONE-ended): the list itself, then what it answered, then the configurations' ids. */
static void choose(const char *name, const EGLint *list, int size) {
  EGLConfig c[256];
  EGLint n = -7, id, i, r;
  printf("choose %s", name);
  for (i = 0; list && list[i] != EGL_NONE; i += 2) printf(" %d %d", list[i], list[i + 1]);
  r = eglChooseConfig(d, list, size < 0 ? 0 : c, size < 0 ? 0 : size, &n);
  printf(" | %d err=0x%x %d", r, eglGetError(), n);
  for (i = 0; size >= 0 && i < n; i++) { eglGetConfigAttrib(d, c[i], EGL_CONFIG_ID, &id); printf(" %d", id); }
  printf("\n");
}

void queries(void) {
  static const EGLint pb[] = { EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT, EGL_NONE };
  static const EGLint r565[] = { EGL_RED_SIZE, 5, EGL_GREEN_SIZE, 6, EGL_BLUE_SIZE, 5, EGL_DEPTH_SIZE, 16, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_NONE };
  static const EGLint r8888[] = { EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_DEPTH_SIZE, 24, EGL_STENCIL_SIZE, 8, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_NONE };
  static const EGLint byId[] = { EGL_CONFIG_ID, 3, EGL_RED_SIZE, 100, EGL_NONE };
  static const EGLint buf16[] = { EGL_BUFFER_SIZE, 16, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RED_SIZE, EGL_DONT_CARE, EGL_NONE };
  static const EGLint alpha[] = { EGL_ALPHA_SIZE, 1, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_DEPTH_SIZE, EGL_DONT_CARE, EGL_NONE };
  static const EGLint blue[] = { EGL_BLUE_SIZE, 1, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_NONE };
  static const EGLint level[] = { EGL_LEVEL, 1, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_NONE };
  static const EGLint stencil[] = { EGL_STENCIL_SIZE, 1, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES_BIT, EGL_NONE };
  static const EGLint caveat[] = { EGL_CONFIG_CAVEAT, EGL_NONE, EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_DEPTH_SIZE, 1, EGL_NONE };
  static const EGLint wrong[] = { 0x1234, 1, EGL_NONE };
  static const EGLint size[] = { EGL_WIDTH, 16, EGL_HEIGHT, 8, EGL_NONE }, badSize[] = { EGL_WIDTH, -1, EGL_NONE }, badPb[] = { 0x1234, 1, EGL_NONE };
  static const EGLint es2[] = { EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE }, badCtx[] = { 0x1234, 2, EGL_NONE };
  EGLConfig all[256], c;
  EGLint major = -7, minor = -7, n = -7, v, i, k;
  EGLSurface s, s2;
  EGLContext x;
  const char *str;
  void (*fn)(void);

  say("error_first", eglGetError());
  d = eglGetDisplay(EGL_DEFAULT_DISPLAY);
  printf("display %d\n", d != EGL_NO_DISPLAY);
  say("string_before_init", eglQueryString(d, EGL_VENDOR) != 0);
  say("configs_before_init", eglGetConfigs(d, all, 256, &n));
  say("init_bad_display", eglInitialize(BAD, &major, &minor));
  say("init", eglInitialize(d, &major, &minor));
  printf("init_major %d\n", major);
  printf("init_minor %d\n", minor);
  say("error_cleared", eglGetError());
  str = eglQueryString(d, EGL_CLIENT_APIS);
  printf("client_apis_es %d\n", str && strstr(str, "OpenGL_ES") != 0);
  str = eglQueryString(d, EGL_EXTENSIONS);
  printf("ext_surfaceless %d\n", str && strstr(str, "EGL_KHR_surfaceless_context") != 0);
  str = eglQueryString(d, EGL_VERSION);
  printf("version %s\n", str ? str : "(null)");
  say("string_bad_name", eglQueryString(d, 0x1234) != 0);
  say("string_bad_display", eglQueryString(BAD, EGL_VENDOR) != 0);

  /* every configuration, then the choices */
  say("configs_no_count", eglGetConfigs(d, all, 256, 0));
  n = -7;
  say("configs_count_only", eglGetConfigs(d, 0, 0, &n));
  printf("configs_total %d\n", n);
  eglGetConfigs(d, all, 256, &n);
  printf("attrs");
  for (k = 0; k < NATTRS; k++) printf(" %d", ATTRS[k]);
  printf("\n");
  for (i = 0; i < n; i++) {
    printf("config");
    for (k = 0; k < NATTRS; k++) { v = -7; eglGetConfigAttrib(d, all[i], ATTRS[k], &v); printf(" %d", v); }
    printf("\n");
  }
  say("attrib_bad_config", eglGetConfigAttrib(d, BAD, EGL_RED_SIZE, &v));
  say("attrib_bad_name", eglGetConfigAttrib(d, all[0], 0x1234, &v));
  choose("defaults", 0, 256);
  choose("pbuffer_es2", pb, 256);
  choose("rgb565", r565, 256);
  choose("rgba8888", r8888, 256);
  choose("by_id", byId, 256);
  choose("buffer16", buf16, 256);
  choose("alpha", alpha, 256);
  choose("blue", blue, 256);
  choose("level1", level, 256);
  choose("stencil_es1", stencil, 256);
  choose("caveat_none", caveat, 256);
  choose("count_only", pb, -1);
  choose("first_two", pb, 2);
  choose("wrong_attribute", wrong, 256);
  say("choose_no_count", eglChooseConfig(d, pb, all, 256, 0));

  /* the API, a pbuffer, a context */
  say("bind_api_bad", eglBindAPI(0x1234));
  say("bind_api_es", eglBindAPI(EGL_OPENGL_ES_API));
  say("query_api", eglQueryAPI() == EGL_OPENGL_ES_API);
  eglChooseConfig(d, pb, &c, 1, &n);
  eglGetConfigAttrib(d, c, EGL_CONFIG_ID, &k);
  say("pbuffer_bad_attribute", eglCreatePbufferSurface(d, c, badPb) != EGL_NO_SURFACE);
  say("pbuffer_negative", eglCreatePbufferSurface(d, c, badSize) != EGL_NO_SURFACE);
  say("pbuffer_bad_config", eglCreatePbufferSurface(d, BAD, size) != EGL_NO_SURFACE);
  s = eglCreatePbufferSurface(d, c, size);
  say("pbuffer", s != EGL_NO_SURFACE);
  v = -7; eglQuerySurface(d, s, EGL_WIDTH, &v); say("surface_width", v);
  v = -7; eglQuerySurface(d, s, EGL_HEIGHT, &v); say("surface_height", v);
  v = -7; eglQuerySurface(d, s, EGL_CONFIG_ID, &v); say("surface_config", v == k);
  v = -7; eglQuerySurface(d, s, EGL_LARGEST_PBUFFER, &v); say("surface_largest", v);
  v = -7; eglQuerySurface(d, s, EGL_RENDER_BUFFER, &v); say("surface_render_buffer", v);
  v = -7; eglQuerySurface(d, s, EGL_TEXTURE_FORMAT, &v); say("surface_texture_format", v);
  v = -7; eglQuerySurface(d, s, EGL_MIPMAP_LEVEL, &v); say("surface_mipmap_level", v);
  v = -7; eglQuerySurface(d, s, EGL_MULTISAMPLE_RESOLVE, &v); say("surface_resolve", v);
  say("surface_bad_attribute", eglQuerySurface(d, s, 0x1234, &v));
  say("surface_bad_surface", eglQuerySurface(d, BAD, EGL_WIDTH, &v));
  say("surface_attrib_level", eglSurfaceAttrib(d, s, EGL_MIPMAP_LEVEL, 2));
  v = -7; eglQuerySurface(d, s, EGL_MIPMAP_LEVEL, &v); say("surface_mipmap_level_set", v);
  say("surface_attrib_bad", eglSurfaceAttrib(d, s, 0x1234, 1));
  say("pixmap", eglCreatePixmapSurface(d, c, 0, 0) != EGL_NO_SURFACE);
  say("client_buffer", eglCreatePbufferFromClientBuffer(d, 0x1234, 0, c, 0) != EGL_NO_SURFACE);
  say("context_bad_config", eglCreateContext(d, BAD, EGL_NO_CONTEXT, es2) != EGL_NO_CONTEXT);
  say("context_bad_share", eglCreateContext(d, c, BAD, es2) != EGL_NO_CONTEXT);
  say("context_bad_attribute", eglCreateContext(d, c, EGL_NO_CONTEXT, badCtx) != EGL_NO_CONTEXT);
  x = eglCreateContext(d, c, EGL_NO_CONTEXT, es2);
  say("context", x != EGL_NO_CONTEXT);
  v = -7; eglQueryContext(d, x, EGL_CONFIG_ID, &v); say("context_config", v == k);
  v = -7; eglQueryContext(d, x, EGL_CONTEXT_CLIENT_TYPE, &v); say("context_client_type", v);
  v = -7; eglQueryContext(d, x, EGL_CONTEXT_CLIENT_VERSION, &v); say("context_client_version", v);
  say("context_bad_attribute_query", eglQueryContext(d, x, 0x1234, &v));
  say("context_bad_context", eglQueryContext(d, BAD, EGL_CONFIG_ID, &v));
  say("swap_interval_no_context", eglSwapInterval(d, 0));

  /* making it current */
  say("current_draw_only", eglMakeCurrent(d, s, EGL_NO_SURFACE, x));
  say("current_bad_surface", eglMakeCurrent(d, BAD, BAD, x));
  say("current_bad_context", eglMakeCurrent(d, s, s, BAD));
  say("current_no_context", eglMakeCurrent(d, s, s, EGL_NO_CONTEXT));
  say("current_bad_display", eglMakeCurrent(BAD, s, s, x));
  say("current", eglMakeCurrent(d, s, s, x));
  say("current_context", eglGetCurrentContext() == x);
  say("current_display", eglGetCurrentDisplay() == d);
  say("current_surface_draw", eglGetCurrentSurface(EGL_DRAW) == s);
  say("current_surface_read", eglGetCurrentSurface(EGL_READ) == s);
  say("current_surface_bad", eglGetCurrentSurface(0x1234) != EGL_NO_SURFACE);
  v = -7; eglQueryContext(d, x, EGL_RENDER_BUFFER, &v); say("context_render_buffer", v);
  say("swap_interval", eglSwapInterval(d, 0));
  say("swap_pbuffer", eglSwapBuffers(d, s));
  say("swap_bad_surface", eglSwapBuffers(d, BAD));
  fn = eglGetProcAddress("glGetString");
  printf("proc_gl %d\n", fn != 0);
  if (fn) printf("proc_gl_version %d\n", strncmp((const char *)((const unsigned char *(*)(unsigned))fn)(0x1F02), "OpenGL ES", 9) == 0);
  printf("proc_egl %d\n", eglGetProcAddress("eglGetError") != 0);
  say("wait_client", eglWaitClient());
  say("wait_gl", eglWaitGL());
  say("wait_native", eglWaitNative(EGL_CORE_NATIVE_ENGINE));
  say("wait_native_bad", eglWaitNative(0x1234));
  /* a second pbuffer, current in its place, then none at all (EGL_KHR_surfaceless_context) */
  s2 = eglCreatePbufferSurface(d, c, size);
  say("current_second", eglMakeCurrent(d, s2, s2, x));
  say("current_second_surface", eglGetCurrentSurface(EGL_DRAW) == s2);
  say("current_surfaceless", eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, x));
  say("current_surfaceless_surface", eglGetCurrentSurface(EGL_DRAW) != EGL_NO_SURFACE);
  say("current_surfaceless_context", eglGetCurrentContext() == x);
  say("destroy_surface", eglDestroySurface(d, s2));
  say("destroy_surface_again", eglDestroySurface(d, s2));
  say("release", eglMakeCurrent(d, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT));
  say("released_context", eglGetCurrentContext() != EGL_NO_CONTEXT);
  say("released_display", eglGetCurrentDisplay() != EGL_NO_DISPLAY);
  say("release_thread", eglReleaseThread());
  say("destroy_context", eglDestroyContext(d, x));
  say("destroy_context_again", eglDestroyContext(d, x));
  say("destroy_bad_surface", eglDestroySurface(d, BAD));
  say("destroy_pbuffer", eglDestroySurface(d, s));
  say("terminate", eglTerminate(d));
  say("string_after_terminate", eglQueryString(d, EGL_VENDOR) != 0);
  say("terminate_bad_display", eglTerminate(BAD));
  say("init_again", eglInitialize(d, 0, 0));
}
