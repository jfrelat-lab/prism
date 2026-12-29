/*
 * gets.c -- GL 1.1's state queries and the setters only they can see, printed one line each, for
 * tools/gate-gl-scenes.mjs ('gets'): Mesa (tools/oracle/glut-egl.c) and PRISM (src/env/gl.js) must print
 * the same lines. What it covers: the colour index and edge flag state an RGBA window keeps, the pixel
 * maps in their three forms, the integer and double setters of lights, materials, fog, the light model,
 * texture generation, environment and parameters, and the queries glGetLight, glGetMaterial,
 * glGetTexParameter, glGetTexEnv, glGetTexGen, glGetMap, glGetClipPlane, glGetPolygonStipple and
 * glGetTexImage, each in every form GL 1.1 has. A query that sets a GL error prints "error".
 *
 * Lines starting "bits" are the framebuffer's sizes through the four glGet forms: they describe the
 * window, which is Mesa's on one side and gl.js's on the other, so the gate compares them only with
 * each other and with gl.js's framebuffer, not with Mesa.
 */
#define GL_GLEXT_PROTOTYPES
#include <GL/glut.h>
#include <GL/glext.h>
#include <stdio.h>
#include <string.h>

static void err(const char *what) { GLenum e = glGetError(); if (e) printf("%s error 0x%x\n", what, e); }
static void pf(const char *what, const GLfloat *v, int n) { int k; printf("%s", what); for (k = 0; k < n; k++) printf(" %.7g", v[k]); printf("\n"); }
static void pd(const char *what, const GLdouble *v, int n) { int k; printf("%s", what); for (k = 0; k < n; k++) printf(" %.7g", v[k]); printf("\n"); }
static void pi(const char *what, const GLint *v, int n) { int k; printf("%s", what); for (k = 0; k < n; k++) printf(" %d", v[k]); printf("\n"); }
static void pu(const char *what, const GLuint *v, int n) { int k; printf("%s", what); for (k = 0; k < n; k++) printf(" %u", v[k]); printf("\n"); }

static void bits(void) {
  static const GLenum names[] = { GL_RED_BITS, GL_GREEN_BITS, GL_BLUE_BITS, GL_ALPHA_BITS, GL_DEPTH_BITS, GL_STENCIL_BITS, GL_INDEX_BITS,
    GL_ACCUM_RED_BITS, GL_ACCUM_GREEN_BITS, GL_ACCUM_BLUE_BITS, GL_ACCUM_ALPHA_BITS };
  unsigned k;
  for (k = 0; k < sizeof names / sizeof *names; k++) {
    GLint i = -7; GLfloat f = -7; GLdouble d = -7; GLboolean b = 7;
    glGetIntegerv(names[k], &i); glGetFloatv(names[k], &f); glGetDoublev(names[k], &d); glGetBooleanv(names[k], &b);
    printf("bits 0x%x %d %g %g %d\n", names[k], i, f, d, b);
    err("bits");
  }
}

static void indexState(void) {
  GLint i[4]; GLfloat f[4]; GLboolean b[4];
  glIndexf(3.75f); glGetIntegerv(GL_CURRENT_INDEX, i); glGetFloatv(GL_CURRENT_INDEX, f); printf("current-index %d %g\n", i[0], f[0]);
  glIndexi(5); glGetFloatv(GL_CURRENT_INDEX, f); pf("indexi", f, 1);
  { GLdouble d = 2.5; glIndexdv(&d); } glGetFloatv(GL_CURRENT_INDEX, f); pf("indexdv", f, 1);
  { GLshort s = 9; glIndexsv(&s); } glGetFloatv(GL_CURRENT_INDEX, f); pf("indexsv", f, 1);
  { GLubyte u = 200; glIndexubv(&u); } glGetFloatv(GL_CURRENT_INDEX, f); pf("indexubv", f, 1);
  glClearIndex(7.25f); glGetFloatv(GL_INDEX_CLEAR_VALUE, f); glGetIntegerv(GL_INDEX_CLEAR_VALUE, i); printf("clear-index %g %d\n", f[0], i[0]);
  glIndexMask(0x0f); glGetIntegerv(GL_INDEX_WRITEMASK, i); pi("index-mask", i, 1);
  glGetBooleanv(GL_EDGE_FLAG, b); printf("edge-flag-initial %d\n", b[0]);
  glEdgeFlag(GL_FALSE); glGetBooleanv(GL_EDGE_FLAG, b); printf("edge-flag %d\n", b[0]);
  { GLboolean t = GL_TRUE; glEdgeFlagv(&t); } glGetIntegerv(GL_EDGE_FLAG, i); pi("edge-flagv", i, 1);
  glGetIntegerv(GL_RGBA_MODE, i); pi("rgba-mode", i, 1);
  glGetIntegerv(GL_INDEX_MODE, i); pi("index-mode", i, 1);
  err("index");
}

static void pixelMaps(void) {
  GLfloat f[8]; GLuint u[8]; GLushort us[8]; GLint n;
  static const GLfloat rmap[4] = { 0.0f, 0.25f, 1.5f, -0.5f };
  static const GLuint gmap[2] = { 0u, 0x80000000u };
  static const GLushort bmap[4] = { 0, 1000, 32768, 65535 };
  static const GLfloat imap[4] = { 0, 3, 2.5f, 1 };
  static const GLfloat smap[2] = { 1.4f, 2.6f };
  glGetIntegerv(GL_PIXEL_MAP_I_TO_R_SIZE, &n); glGetPixelMapfv(GL_PIXEL_MAP_I_TO_R, f); printf("map-initial %d %g\n", n, f[0]);
  glPixelMapfv(GL_PIXEL_MAP_I_TO_R, 4, rmap); glGetIntegerv(GL_PIXEL_MAP_I_TO_R_SIZE, &n); glGetPixelMapfv(GL_PIXEL_MAP_I_TO_R, f); printf("map-r %d", n); pf("", f, 4);
  glGetPixelMapusv(GL_PIXEL_MAP_I_TO_R, us); printf("map-r-us %u %u %u %u\n", us[0], us[1], us[2], us[3]);
  glPixelMapuiv(GL_PIXEL_MAP_I_TO_G, 2, gmap); glGetPixelMapfv(GL_PIXEL_MAP_I_TO_G, f); pf("map-g", f, 2);
  glPixelMapusv(GL_PIXEL_MAP_R_TO_R, 4, bmap); glGetPixelMapfv(GL_PIXEL_MAP_R_TO_R, f); pf("map-rr", f, 4);
  glGetPixelMapusv(GL_PIXEL_MAP_R_TO_R, us); printf("map-rr-us %u %u %u %u\n", us[0], us[1], us[2], us[3]);
  glPixelMapfv(GL_PIXEL_MAP_I_TO_I, 4, imap); glGetPixelMapfv(GL_PIXEL_MAP_I_TO_I, f); pf("map-ii", f, 4);
  glGetPixelMapuiv(GL_PIXEL_MAP_I_TO_G, u); pu("map-g-ui", u, 2);
  /* S_TO_S read back as floats only: Mesa 22's glGetPixelMapuiv copies that map's float BITS (1.0 as
     1065353216), against GL 1.1 6.1.3; PRISM answers the integers */
  glPixelMapfv(GL_PIXEL_MAP_S_TO_S, 2, smap); glGetPixelMapfv(GL_PIXEL_MAP_S_TO_S, f); pf("map-ss-f", f, 2);
  err("maps");
  /* a size that is not a power of two, for a map indexed by an index: GL_INVALID_VALUE, the map unchanged */
  glPixelMapfv(GL_PIXEL_MAP_I_TO_B, 3, rmap); printf("map-bad 0x%x", glGetError()); glGetIntegerv(GL_PIXEL_MAP_I_TO_B_SIZE, &n); printf(" %d\n", n);
  glGetIntegerv(GL_MAX_PIXEL_MAP_TABLE, &n); printf("max-pixel-map %d\n", n);
}

/* a negative count: GL_INVALID_VALUE, nothing drawn */
static void counts(void) {
  static const GLfloat v[6] = { 0, 0, 1, 0, 1, 1 };
  static const GLushort i[3] = { 0, 1, 2 };
  glEnableClientState(GL_VERTEX_ARRAY); glVertexPointer(2, GL_FLOAT, 0, v);
  glDrawArrays(GL_TRIANGLES, 0, -3); printf("arrays -3: 0x%x\n", glGetError());
  glDrawElements(GL_TRIANGLES, -23424, GL_UNSIGNED_SHORT, i); printf("elements -23424: 0x%x\n", glGetError());
  glDrawElements(GL_TRIANGLES, 0, GL_UNSIGNED_SHORT, i); printf("elements 0: 0x%x\n", glGetError());
  glDisableClientState(GL_VERTEX_ARRAY);
}

static void lights(void) {
  GLfloat f[4]; GLint i[4];
  static const GLint amb[4] = { 0x7fffffff, 0x3fffffff, 0, -0x40000000 };
  static const GLint pos[4] = { 1, 2, 3, 0 };
  glMatrixMode(GL_MODELVIEW); glLoadIdentity();
  glLightiv(GL_LIGHT1, GL_AMBIENT, amb); glGetLightfv(GL_LIGHT1, GL_AMBIENT, f); pf("light-ambient-f", f, 4);
  glGetLightiv(GL_LIGHT1, GL_AMBIENT, i); pi("light-ambient-i", i, 4);
  glLightiv(GL_LIGHT1, GL_POSITION, pos); glGetLightfv(GL_LIGHT1, GL_POSITION, f); pf("light-position", f, 4);
  glTranslatef(1, 0, 0); glScalef(2, -1, 0.5f);
  { static const GLfloat p[4] = { 1, 0, 0, 1 }, d[3] = { 0, 1, 0 }; glLightfv(GL_LIGHT2, GL_POSITION, p); glLightfv(GL_LIGHT2, GL_SPOT_DIRECTION, d); }
  glGetLightfv(GL_LIGHT2, GL_POSITION, f); pf("light-position-xf", f, 4);
  glGetLightfv(GL_LIGHT2, GL_SPOT_DIRECTION, f); pf("light-spot-direction", f, 3);
  glGetLightiv(GL_LIGHT2, GL_SPOT_DIRECTION, i); pi("light-spot-direction-i", i, 3);
  glLoadIdentity();
  glLighti(GL_LIGHT1, GL_SPOT_CUTOFF, 45); glGetLightfv(GL_LIGHT1, GL_SPOT_CUTOFF, f); pf("light-cutoff", f, 1);
  glLightf(GL_LIGHT1, GL_LINEAR_ATTENUATION, 0.75f); glGetLightiv(GL_LIGHT1, GL_LINEAR_ATTENUATION, i); glGetLightfv(GL_LIGHT1, GL_LINEAR_ATTENUATION, f); printf("light-linear %d %g\n", i[0], f[0]);
  glGetLightfv(GL_LIGHT0, GL_DIFFUSE, f); pf("light0-diffuse", f, 4);
  glGetLightfv(GL_LIGHT3, GL_CONSTANT_ATTENUATION, f); pf("light3-constant", f, 1);
  glGetLightfv(GL_LIGHT3, GL_SPOT_EXPONENT, f); pf("light3-exponent", f, 1);
  glMaterialiv(GL_FRONT, GL_DIFFUSE, amb); glGetMaterialfv(GL_FRONT, GL_DIFFUSE, f); pf("material-diffuse", f, 4);
  glGetMaterialiv(GL_FRONT, GL_DIFFUSE, i); pi("material-diffuse-i", i, 4);
  glMateriali(GL_BACK, GL_SHININESS, 17); glGetMaterialiv(GL_BACK, GL_SHININESS, i); glGetMaterialfv(GL_FRONT, GL_SHININESS, f); printf("material-shininess %d %g\n", i[0], f[0]);
  glMaterialf(GL_FRONT, GL_SHININESS, 2.5f); glGetMaterialiv(GL_FRONT, GL_SHININESS, i); pi("material-shininess-round", i, 1);
  glGetMaterialiv(GL_FRONT, GL_COLOR_INDEXES, i); pi("material-indexes", i, 3);
  glLightModeliv(GL_LIGHT_MODEL_AMBIENT, amb); glGetFloatv(GL_LIGHT_MODEL_AMBIENT, f); pf("light-model-ambient", f, 4);
  glFogiv(GL_FOG_COLOR, amb); glGetFloatv(GL_FOG_COLOR, f); pf("fog-color", f, 4);
  { GLint m = GL_LINEAR; glFogiv(GL_FOG_MODE, &m); } glGetIntegerv(GL_FOG_MODE, i); pi("fog-mode", i, 1);
  err("lights");
}

/* Each unit has its own, and the query answers for the one that is active. */
static void textureMatrix(void) {
  GLfloat f[16];
  glMatrixMode(GL_TEXTURE); glLoadIdentity(); glTranslatef(1, 2, 3);
  glActiveTexture(GL_TEXTURE1); glGetFloatv(GL_TEXTURE_MATRIX, f); pf("texture-matrix-1", f, 16);
  glScalef(4, 5, 6); glPushMatrix(); glTranslatef(0.5f, -2, 8); glGetFloatv(GL_TEXTURE_MATRIX, f); pf("texture-matrix-1-top", f, 16);
  glPopMatrix(); glLoadIdentity();
  glActiveTexture(GL_TEXTURE0); glGetFloatv(GL_TEXTURE_MATRIX, f); pf("texture-matrix-0", f, 16);
  glLoadIdentity(); glMatrixMode(GL_MODELVIEW);
  err("texture-matrix");
}

/* Every format of glInterleavedArrays, packed and with a stride: what it enables, and its element 1 as the feedback
   buffer (position, colour) and the current normal and coordinates give it. A format's missing arrays keep the current values set before it. */
static GLuint listed;   /* the element drawn from this display list, when there is one */
static void element(const char *what) {
  GLfloat out[16], n[4], t[4]; GLint k;
  printf("%s on %d %d %d %d", what, glIsEnabled(GL_TEXTURE_COORD_ARRAY), glIsEnabled(GL_COLOR_ARRAY), glIsEnabled(GL_NORMAL_ARRAY), glIsEnabled(GL_VERTEX_ARRAY));
  glTexCoord4f(0.5f, 0.25f, 0.125f, 1); glColor4f(0.25f, 0.5f, 0.75f, 0.5f); glNormal3f(0, 0, 1);
  memset(out, 0, sizeof out);
  glFeedbackBuffer(16, GL_4D_COLOR_TEXTURE, out); glRenderMode(GL_FEEDBACK);
  if (listed) glCallList(listed); else { glBegin(GL_POINTS); glArrayElement(1); glEnd(); }
  k = glRenderMode(GL_RENDER); printf(" values %d", k);
  glGetFloatv(GL_CURRENT_NORMAL, n); pf(" normal", n, 3);
  glGetFloatv(GL_CURRENT_TEXTURE_COORDS, t); pf("  coordinates", t, 4);
  printf("  element"); for (k = 0; k < 9; k++) printf(" %.6g", out[k]); printf("\n");   /* a window position is a quotient: its last digit is each implementation's own */
}

static void interleaved(void) {
  static GLfloat data[64]; char name[32]; GLenum format; GLuint list; int k;
  for (k = 0; k < 64; k++) data[k] = (k % 23 + 1) / 32.0f;
  glViewport(0, 0, 64, 64);
  glMatrixMode(GL_MODELVIEW); glLoadIdentity(); glMatrixMode(GL_PROJECTION); glLoadIdentity(); glMatrixMode(GL_MODELVIEW);
  for (format = GL_V2F; format <= GL_T4F_C4F_N3F_V4F; format++) {
    glInterleavedArrays(format, 0, data); sprintf(name, "interleaved 0x%x packed", format); element(name);
    glInterleavedArrays(format, 68, data + 1); sprintf(name, "interleaved 0x%x stride", format); element(name);
  }
  /* a list keeps what the arrays held when it was compiled */
  listed = glGenLists(1);
  glInterleavedArrays(GL_T4F_C4F_N3F_V4F, 0, data);
  glNewList(listed, GL_COMPILE); glBegin(GL_POINTS); glArrayElement(1); glEnd(); glEndList();
  glInterleavedArrays(GL_V2F, 0, data); element("interleaved element in a list");
  glDeleteLists(listed, 1); listed = 0;
  /* client state: it runs at once inside a list being compiled, and is not in the list */
  list = glGenLists(1);
  glNewList(list, GL_COMPILE); glInterleavedArrays(GL_C3F_V3F, 0, data); glEndList(); element("interleaved in a list");
  glInterleavedArrays(GL_T2F_V3F, 0, data); glCallList(list); element("interleaved list called");
  glDeleteLists(list, 1);
  /* the texture coordinates are the active client unit's */
  glClientActiveTexture(GL_TEXTURE1); glInterleavedArrays(GL_V3F, 0, data); glClientActiveTexture(GL_TEXTURE0); element("interleaved unit 1");
  glInterleavedArrays(0x2A2E, 0, data); err("interleaved bad format"); glInterleavedArrays(GL_V2F, -4, data); err("interleaved bad stride");
  element("interleaved after errors");
  glDisableClientState(GL_TEXTURE_COORD_ARRAY); glDisableClientState(GL_VERTEX_ARRAY);
  err("interleaved");
}

static void texgenEnvParams(void) {
  GLfloat f[4]; GLint i[4]; GLdouble d[4];
  static const GLdouble plane[4] = { 1, 2.5, -3, 0.5 };
  static const GLint iplane[4] = { 4, 5, 6, 7 };
  static const GLint col[4] = { 0x7fffffff, 0, 0x40000000, 0x7fffffff };
  glMatrixMode(GL_MODELVIEW); glLoadIdentity();
  glTexGend(GL_S, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR); glGetTexGeniv(GL_S, GL_TEXTURE_GEN_MODE, i); pi("texgen-mode", i, 1);
  glTexGendv(GL_S, GL_OBJECT_PLANE, plane); glGetTexGendv(GL_S, GL_OBJECT_PLANE, d); pd("texgen-object-d", d, 4);
  glGetTexGeniv(GL_S, GL_OBJECT_PLANE, i); pi("texgen-object-i", i, 4);
  glTexGeniv(GL_T, GL_EYE_PLANE, iplane); glGetTexGenfv(GL_T, GL_EYE_PLANE, f); pf("texgen-eye", f, 4);
  glGetTexGenfv(GL_R, GL_OBJECT_PLANE, f); pf("texgen-r-initial", f, 4);
  glTexEnviv(GL_TEXTURE_ENV, GL_TEXTURE_ENV_COLOR, col); glGetTexEnvfv(GL_TEXTURE_ENV, GL_TEXTURE_ENV_COLOR, f); pf("texenv-color", f, 4);
  glGetTexEnviv(GL_TEXTURE_ENV, GL_TEXTURE_ENV_COLOR, i); pi("texenv-color-i", i, 4);
  { GLint m = GL_DECAL; glTexEnviv(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, &m); } glGetTexEnvfv(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, f); pf("texenv-mode", f, 1);
  { GLuint t; glGenTextures(1, &t); glBindTexture(GL_TEXTURE_2D, t); }
  { GLint v = GL_NEAREST; glTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, &v); }
  glTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_BORDER_COLOR, col);
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, i); pi("texparam-min", i, 1);
  glGetTexParameterfv(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, f); pf("texparam-mag", f, 1);
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, i); pi("texparam-wrap-s", i, 1);
  glGetTexParameterfv(GL_TEXTURE_2D, GL_TEXTURE_BORDER_COLOR, f); pf("texparam-border", f, 4);
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_BORDER_COLOR, i); pi("texparam-border-i", i, 4);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_BASE_LEVEL, 2); glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, 5);
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_BASE_LEVEL, i); pi("texparam-base-level", i, 1);
  glGetTexParameterfv(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, f); pf("texparam-max-level", f, 1);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_BASE_LEVEL, -1); err("texparam-base-level -1");
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_BASE_LEVEL, 0); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, 1000);
  glGetIntegerv(GL_LIST_INDEX, i); glGetIntegerv(GL_LIST_MODE, i + 1); pi("list-none", i, 2);
  glNewList(7, GL_COMPILE); glGetIntegerv(GL_LIST_INDEX, i); glGetIntegerv(GL_LIST_MODE, i + 1); glEndList(); pi("list-compile", i, 2);
  glNewList(9, GL_COMPILE_AND_EXECUTE); glGetIntegerv(GL_LIST_INDEX, i); glGetIntegerv(GL_LIST_MODE, i + 1); glEndList(); pi("list-execute", i, 2);
  glGetIntegerv(GL_LIST_INDEX, i); glGetIntegerv(GL_LIST_MODE, i + 1); pi("list-ended", i, 2);
  glGetTexParameterfv(GL_TEXTURE_2D, GL_TEXTURE_PRIORITY, f); pf("texparam-priority", f, 1);
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_RESIDENT, i); pi("texparam-resident", i, 1);
  { GLfloat v = 1.0f; glPixelStoref(GL_UNPACK_ALIGNMENT, v); glGetIntegerv(GL_UNPACK_ALIGNMENT, i); pi("pixelstoref", i, 1); }
  {
    /* a 3x2 RGB image (rows padded to 4 by default), read back in five formats, bytes and floats */
    static const GLubyte rgb[3 * 3 * 2] = { 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180 };
    static const GLubyte lum[4] = { 10, 200, 90, 255 };
    GLubyte out[64]; GLfloat fo[32]; GLboolean res[1]; GLuint t; int k;
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 3, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, rgb);
    memset(out, 0xee, sizeof out); glGetTexImage(GL_TEXTURE_2D, 0, GL_RGBA, GL_UNSIGNED_BYTE, out);
    printf("teximage-rgba"); for (k = 0; k < 24; k++) printf(" %d", out[k]); printf("\n");
    memset(out, 0xee, sizeof out); glGetTexImage(GL_TEXTURE_2D, 0, GL_RGB, GL_UNSIGNED_BYTE, out);
    printf("teximage-rgb-packed4"); for (k = 0; k < 24; k++) printf(" %d", out[k]); printf("\n");
    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    memset(out, 0xee, sizeof out); glGetTexImage(GL_TEXTURE_2D, 0, 0x80E0 /* GL_BGR, GL 1.2 */, GL_UNSIGNED_BYTE, out);
    printf("teximage-bgr"); for (k = 0; k < 18; k++) printf(" %d", out[k]); printf("\n");
    glGetTexImage(GL_TEXTURE_2D, 0, GL_GREEN, GL_FLOAT, fo); pf("teximage-green-f", fo, 6);
    glGenTextures(1, &t); glBindTexture(GL_TEXTURE_2D, t);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_LUMINANCE, 2, 2, 0, GL_LUMINANCE, GL_UNSIGNED_BYTE, lum);
    memset(out, 0xee, sizeof out); glGetTexImage(GL_TEXTURE_2D, 0, GL_RGBA, GL_UNSIGNED_BYTE, out);
    printf("teximage-lum-rgba"); for (k = 0; k < 16; k++) printf(" %d", out[k]); printf("\n");
    memset(out, 0xee, sizeof out); glGetTexImage(GL_TEXTURE_2D, 0, GL_LUMINANCE_ALPHA, GL_UNSIGNED_BYTE, out);
    printf("teximage-lum-la"); for (k = 0; k < 8; k++) printf(" %d", out[k]); printf("\n");
    {
      /* 16-bit components: an ALPHA16 image (Unity 4's), a LUMINANCE8 one a row of 3 of which is padded to 8, part of it given again */
      static const GLushort us[8] = { 0, 127, 128, 129, 0x80ff, 0xff00, 0xfe80, 0xffff }, part[1] = { 0x1280 };
      glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
      glTexImage2D(GL_TEXTURE_2D, 0, 0x803e /* GL_ALPHA16 */, 8, 1, 0, GL_ALPHA, GL_UNSIGNED_SHORT, us);
      memset(out, 0xee, sizeof out); glGetTexImage(GL_TEXTURE_2D, 0, GL_ALPHA, GL_UNSIGNED_BYTE, out);
      printf("teximage-us-alpha16"); for (k = 0; k < 8; k++) printf(" %d", out[k]); printf("\n");
      glTexImage2D(GL_TEXTURE_2D, 0, 0x8040 /* GL_LUMINANCE8 */, 3, 2, 0, GL_LUMINANCE, GL_UNSIGNED_SHORT, us);
      glTexSubImage2D(GL_TEXTURE_2D, 0, 1, 1, 1, 1, GL_LUMINANCE, GL_UNSIGNED_SHORT, part);
      memset(out, 0xee, sizeof out); glGetTexImage(GL_TEXTURE_2D, 0, GL_LUMINANCE, GL_UNSIGNED_BYTE, out);
      printf("teximage-us-lum8"); for (k = 0; k < 6; k++) printf(" %d", out[k]); printf("\n");
    }
    res[0] = 9; printf("resident %d %d\n", glAreTexturesResident(1, &t, res), res[0]);
    glPixelStorei(GL_PACK_ALIGNMENT, 4); glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
  }
  err("tex");
}

static void mapsClipStipple(void) {
  GLfloat f[16]; GLint i[16]; GLdouble d[16]; GLubyte st[128]; int k;
  static const GLfloat pts[3 * 3] = { 0, 0, 0, 1.5f, 2.25f, -1, 2, 0.5f, 3 };
  static const GLdouble eq[4] = { 1, 0, 0, -0.5 };
  glGetMapiv(GL_MAP1_VERTEX_3, GL_ORDER, i); pi("map1-initial-order", i, 1);
  glGetMapfv(GL_MAP1_COLOR_4, GL_COEFF, f); pf("map1-color-initial", f, 4);
  glGetMapfv(GL_MAP1_NORMAL, GL_COEFF, f); pf("map1-normal-initial", f, 3);
  glGetMapfv(GL_MAP1_TEXTURE_COORD_4, GL_COEFF, f); pf("map1-tc4-initial", f, 4);
  glGetMapfv(GL_MAP2_VERTEX_4, GL_COEFF, f); pf("map2-v4-initial", f, 4);
  glGetMapdv(GL_MAP2_INDEX, GL_DOMAIN, d); pd("map2-index-domain", d, 4);
  glMap1f(GL_MAP1_VERTEX_3, 0.5f, 2.0f, 3, 3, pts);
  glGetMapiv(GL_MAP1_VERTEX_3, GL_ORDER, i); pi("map1-order", i, 1);
  glGetMapfv(GL_MAP1_VERTEX_3, GL_DOMAIN, f); pf("map1-domain", f, 2);
  glGetMapfv(GL_MAP1_VERTEX_3, GL_COEFF, f); pf("map1-coeff", f, 9);
  glGetMapiv(GL_MAP1_VERTEX_3, GL_COEFF, i); pi("map1-coeff-i", i, 9);
  glGetMapdv(GL_MAP1_VERTEX_3, GL_COEFF, d); pd("map1-coeff-d", d, 9);
  glMap2f(GL_MAP2_VERTEX_3, 0, 1, 3, 1, -1, 1, 3, 3, pts);
  glGetMapiv(GL_MAP2_VERTEX_3, GL_ORDER, i); pi("map2-order", i, 2);
  glGetMapfv(GL_MAP2_VERTEX_3, GL_DOMAIN, f); pf("map2-domain", f, 4);
  glGetMapfv(GL_MAP2_VERTEX_3, GL_COEFF, f); pf("map2-coeff", f, 9);
  glMatrixMode(GL_MODELVIEW); glLoadIdentity(); glTranslatef(2, 0, 0);
  glClipPlane(GL_CLIP_PLANE1, eq); glGetClipPlane(GL_CLIP_PLANE1, d); pd("clip-plane", d, 4);
  glGetClipPlane(GL_CLIP_PLANE4, d); pd("clip-plane-unset", d, 4);
  glLoadIdentity();
  for (k = 0; k < 128; k++) st[k] = (GLubyte)(k * 37 + 1);
  glPolygonStipple(st);
  memset(st, 0, sizeof st); glGetPolygonStipple(st);
  printf("stipple"); for (k = 0; k < 128; k += 5) printf(" %d", st[k]); printf("\n");
  glPixelStorei(GL_PACK_ALIGNMENT, 8);
  memset(st, 0xee, sizeof st); glGetPolygonStipple(st);
  printf("stipple-align8"); for (k = 0; k < 16; k++) printf(" %d", st[k]); printf("\n");
  glPixelStorei(GL_PACK_ALIGNMENT, 4);
  err("maps");
}

/* What a wrong name or value sets, and that the call then changes nothing. */
static void errors(void) {
  GLint v;
  err("before-errors");
  glEnable(0x1234); printf("enable-unknown 0x%x\n", glGetError());
  glDisable(0x1234); printf("disable-unknown 0x%x\n", glGetError());
  glBindTexture(GL_TEXTURE_2D, 7);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, 5); printf("min-filter-5 0x%x\n", glGetError());
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, &v); printf("min-filter-kept 0x%x\n", v);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, 5); printf("wrap-5 0x%x\n", glGetError());
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_MIRRORED_REPEAT); printf("wrap-mirrored 0x%x\n", glGetError());
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, &v); printf("wrap-kept 0x%x\n", v);
  glBindTexture(GL_TEXTURE_2D, 0);
  glMatrixMode(GL_MODELVIEW); glPopMatrix(); printf("pop-empty 0x%x\n", glGetError());
  glLineWidth(-1); printf("line-width-negative 0x%x\n", glGetError());
  glDrawArrays(0x77, 0, 3); printf("draw-mode-unknown 0x%x\n", glGetError());
  glBlendEquation(0x1234); printf("blend-equation-unknown 0x%x\n", glGetError());
  glGetIntegerv(GL_BLEND_EQUATION_RGB, &v); printf("blend-equation-kept 0x%x\n", v);
  glBlendEquationSeparate(GL_FUNC_SUBTRACT, GL_MIN); glGetIntegerv(GL_BLEND_EQUATION_RGB, &v); printf("blend-equation-rgb 0x%x", v);
  glGetIntegerv(GL_BLEND_EQUATION_ALPHA, &v); printf(" alpha 0x%x 0x%x\n", v, glGetError());
  glBlendEquation(GL_FUNC_ADD);
}

static void display(void) {}

int main(int argc, char **argv) {
  glutInit(&argc, argv);
  glutInitWindowSize(64, 64);
  glutInitDisplayMode(GLUT_RGB | GLUT_DEPTH | GLUT_DOUBLE);
  glutCreateWindow("gets");
  glutDisplayFunc(display);
  bits();
  indexState();
  pixelMaps();
  counts(); lights();
  textureMatrix();
  interleaved();
  texgenEnvParams();
  mapsClipStipple();
  errors();
  return 0;
}
