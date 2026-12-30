/* scenes.c -- small OpenGL ES 1.1 pictures, one a function, each about one thing a phone's game does. Built once, without a
 * libc, into scenes.so: Mesa draws them (oracle.c) and MIRAGE's Android layer draws them (tools/test-gles1.mjs), and the
 * pictures and the words in `said` are compared. `next` draws scene number `current` in a 96 x 96 window. */
#define GL_GLEXT_PROTOTYPES
#include <GLES/gl.h>
#include <GLES/glext.h>

int current; char said[4096]; static int end;
static void put(char c) { if (end < 4094) said[end++] = c; }
static void say(const char *s) { while (*s) put(*s++); }
static void num(int v) { char b[12]; int i = 0; unsigned u = v < 0 ? -(unsigned)v : v; if (v < 0) put('-'); do b[i++] = '0' + u % 10; while (u /= 10); while (i--) put(b[i]); put(' '); }
static void get(const char *name, GLenum e, int n) { GLint v[16] = { 0 }; int i; say(name); put('='); glGetIntegerv(e, v); for (i = 0; i < n; i++) num(v[i]); }
static void err(void) { say("err="); num(glGetError()); }
#define X(v) ((GLfixed)((v) * 65536))

static const GLfloat quad[] = { -.8f, -.8f, .8f, -.8f, -.8f, .8f, .8f, .8f }, unit[] = { 0, 1, 1, 1, 0, 0, 1, 0 };
static const GLubyte rgb4[] = { 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 128 };
static void ortho(void) { glMatrixMode(GL_PROJECTION); glLoadIdentity(); glOrthof(-1, 1, -1, 1, -1, 1); glMatrixMode(GL_MODELVIEW); glLoadIdentity(); }
static void rect(GLfloat x0, GLfloat y0, GLfloat x1, GLfloat y1, GLfloat z) { GLfloat v[12] = { x0, y0, z, x1, y0, z, x0, y1, z, x1, y1, z }; glEnableClientState(GL_VERTEX_ARRAY); glVertexPointer(3, GL_FLOAT, 0, v); glDrawArrays(GL_TRIANGLE_STRIP, 0, 4); }
static void textured(GLfloat x0, GLfloat y0, GLfloat x1, GLfloat y1) { glEnable(GL_TEXTURE_2D); glEnableClientState(GL_TEXTURE_COORD_ARRAY); glTexCoordPointer(2, GL_FLOAT, 0, unit); rect(x0, y0, x1, y1, 0); }
static void nearest(void) { glTexParameterx(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameterx(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST); }
static GLuint bound(void) { GLuint t; glGenTextures(1, &t); glBindTexture(GL_TEXTURE_2D, t); nearest(); return t; }

static void arrays(void) { glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY); glVertexPointer(2, GL_FLOAT, 0, quad); glColorPointer(4, GL_UNSIGNED_BYTE, 0, rgb4); glDrawArrays(GL_TRIANGLE_STRIP, 0, 4); }
static void fixed(void) {
  static const GLfixed v[] = { X(-20), X(-20), X(20), X(-20), X(0), X(30.5) }, c[] = { X(1), 0, 0, X(1), 0, X(1), 0, X(1), 0, 0, X(1), X(1) };
  glMatrixMode(GL_PROJECTION); glLoadIdentity(); glOrthox(X(-48), X(48), X(-48), X(48), X(-1), X(1)); glMatrixMode(GL_MODELVIEW); glLoadIdentity();
  glTranslatex(X(10), X(-5), 0); glRotatex(X(30), 0, 0, X(1)); glScalex(X(1.25), X(1), X(1));
  glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY); glVertexPointer(2, GL_FIXED, 0, v); glColorPointer(4, GL_FIXED, 0, c); glDrawArrays(GL_TRIANGLES, 0, 3);
  glDisableClientState(GL_COLOR_ARRAY); glLoadIdentity(); glColor4x(X(1), X(.5), 0, X(1)); glTranslatex(X(-40), X(-40), 0); glDrawArrays(GL_TRIANGLES, 0, 3); err();
}
static void fixedtex(void) {                            /* GL_FIXED coordinates, on unit 0 and on unit 1 */
  static const GLubyte t[] = { 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0 };
  static const GLfixed c[] = { 0, X(1), X(1), X(1), 0, 0, X(1), 0 }, h[] = { X(.5), X(.5), X(.5), X(.5), X(.5), X(.5), X(.5), X(.5) };
  glPixelStorei(GL_UNPACK_ALIGNMENT, 1); bound(); glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, t); glEnable(GL_TEXTURE_2D);
  glEnableClientState(GL_TEXTURE_COORD_ARRAY); glTexCoordPointer(2, GL_FIXED, 0, c); rect(-.9f, -.9f, 0, .9f, 0);
  glClientActiveTexture(GL_TEXTURE1); glActiveTexture(GL_TEXTURE1); bound(); glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, t); glEnable(GL_TEXTURE_2D);
  glTexEnvx(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_ADD); glEnableClientState(GL_TEXTURE_COORD_ARRAY); glTexCoordPointer(2, GL_FIXED, 0, h);
  glClientActiveTexture(GL_TEXTURE0); glActiveTexture(GL_TEXTURE0); rect(.1f, -.9f, .9f, .9f, 0); get("client", GL_CLIENT_ACTIVE_TEXTURE, 1); err();
}
static void small(void) {                               /* bytes and shorts, with a stride */
  static const struct { GLbyte x, y; GLshort pad; GLubyte c[4]; } b[] = { { -90, -90, 0, { 255, 0, 0, 255 } }, { 0, -90, 0, { 255, 255, 0, 255 } }, { -90, 0, 0, { 0, 0, 255, 255 } } };
  static const GLshort s[] = { 0, 0, 90, 0, 90, 90 };
  glScalef(.01f, .01f, 1); glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY);
  glVertexPointer(2, GL_BYTE, sizeof b[0], &b[0].x); glColorPointer(4, GL_UNSIGNED_BYTE, sizeof b[0], b[0].c); glDrawArrays(GL_TRIANGLES, 0, 3);
  glDisableClientState(GL_COLOR_ARRAY); glColor4ub(0, 200, 100, 255); glVertexPointer(2, GL_SHORT, 0, s); glDrawArrays(GL_TRIANGLES, 0, 3); err();
}
static void formats(void) {                             /* 2 x 2 texels of each format, unpacked as ES says */
  static const GLushort t565[] = { 0xf800, 0x07e0, 0x001f, 0xffff }, t4444[] = { 0xf00f, 0x0f0f, 0x00f8, 0xfff4 }, t5551[] = { 0xf801, 0x07c1, 0x003e, 0xffff };
  static const GLubyte l[] = { 0, 80, 160, 255 }, la[] = { 255, 255, 200, 128, 100, 255, 50, 64 }, a[] = { 255, 128, 64, 0 }, c3[] = { 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255 };
  int i; glPixelStorei(GL_UNPACK_ALIGNMENT, 1); glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
  for (i = 0; i < 7; i++) {
    bound();
    if (i == 0) glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_SHORT_5_6_5, t565);
    if (i == 1) glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 2, 2, 0, GL_RGBA, GL_UNSIGNED_SHORT_4_4_4_4, t4444);
    if (i == 2) glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 2, 2, 0, GL_RGBA, GL_UNSIGNED_SHORT_5_5_5_1, t5551);
    if (i == 3) glTexImage2D(GL_TEXTURE_2D, 0, GL_LUMINANCE, 2, 2, 0, GL_LUMINANCE, GL_UNSIGNED_BYTE, l);
    if (i == 4) glTexImage2D(GL_TEXTURE_2D, 0, GL_LUMINANCE_ALPHA, 2, 2, 0, GL_LUMINANCE_ALPHA, GL_UNSIGNED_BYTE, la);
    if (i == 5) glTexImage2D(GL_TEXTURE_2D, 0, GL_ALPHA, 2, 2, 0, GL_ALPHA, GL_UNSIGNED_BYTE, a);
    if (i == 6) glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, c3);
    textured(-.95f + .65f * (i % 3), -.95f + .65f * (i / 3), -.4f + .65f * (i % 3), -.4f + .65f * (i / 3));
  }
  err();
}
static void mipmap(void) {
  GLubyte t[16 * 16 * 3]; int i; for (i = 0; i < 256; i++) { t[3 * i] = (i ^ (i >> 4)) & 1 ? 255 : 0; t[3 * i + 1] = (i & 15) * 17; t[3 * i + 2] = (i >> 4) * 17; }
  bound(); glTexParameterf(GL_TEXTURE_2D, GL_GENERATE_MIPMAP, GL_TRUE); glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST_MIPMAP_NEAREST);
  glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 16, 16, 0, GL_RGB, GL_UNSIGNED_BYTE, t);
  textured(-1, -.65f, -.35f, 0); textured(0, 0, .16667f, .16667f); textured(.5f, .5f, .58334f, .58334f); err();
}
static void paletted(void) {
  static const GLubyte p4[16 * 3 + 8] = { 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0, 255, 0, 255, 0, 255, 255, 255, 255, 255, 40, 40, 40, [48] = 0x01, 0x23, 0x45, 0x67, 0x76, 0x54, 0x32, 0x10 };
  GLubyte p8[256 * 2 + 16]; int i; for (i = 0; i < 256; i++) { p8[2 * i] = i * 8; p8[2 * i + 1] = i; } for (i = 0; i < 16; i++) p8[512 + i] = i * 16;
  bound(); glCompressedTexImage2D(GL_TEXTURE_2D, 0, GL_PALETTE4_RGB8_OES, 4, 4, 0, sizeof p4, p4); err(); textured(-.9f, -.4f, -.1f, .4f);
  bound(); glCompressedTexImage2D(GL_TEXTURE_2D, 0, GL_PALETTE8_R5_G6_B5_OES, 4, 4, 0, sizeof p8, p8); err(); textured(.1f, -.4f, .9f, .4f);
}
static void etc1(void) {
  static const GLubyte t[] = { 0xf8, 0x40, 0x10, 0x20, 0x0f, 0x33, 0x5a, 0xc3, 0x4c, 0x8a, 0xe1, 0x57, 0x12, 0x34, 0x56, 0x78, 0x2f, 0x91, 0x6d, 0xb2, 0xff, 0x00, 0xaa, 0x55, 0x80, 0x80, 0x80, 0x93, 0x00, 0xff, 0x0f, 0xf0 };
  bound(); glCompressedTexImage2D(GL_TEXTURE_2D, 0, GL_ETC1_RGB8_OES, 8, 8, 0, sizeof t, t); err(); textured(-.8f, -.8f, .8f, .8f);
}
static void lighting(void) {
  static const GLfloat pos[] = { .5f, .7f, 1, 0 }, red[] = { .9f, .3f, .1f, 1 }, white[] = { .1f, .1f, .1f, 1 }, n[] = { -.5f, -.5f, .7f, .5f, -.5f, .7f, -.5f, .5f, .7f, .5f, .5f, .7f };
  static const GLfixed amb[] = { X(.2), X(.2), X(.4), X(1) };
  glEnable(GL_LIGHTING); glEnable(GL_LIGHT0); glEnable(GL_NORMALIZE); glLightfv(GL_LIGHT0, GL_POSITION, pos); glLightxv(GL_LIGHT0, GL_AMBIENT, amb);
  glMaterialfv(GL_FRONT_AND_BACK, GL_DIFFUSE, red); glMaterialfv(GL_FRONT_AND_BACK, GL_SPECULAR, white); glMaterialf(GL_FRONT_AND_BACK, GL_SHININESS, 8);
  glEnableClientState(GL_NORMAL_ARRAY); glNormalPointer(GL_FLOAT, 0, n); rect(-.9f, -.9f, 0, .9f, 0);
  glEnable(GL_COLOR_MATERIAL); glColor4f(.1f, .8f, .3f, 1); glShadeModel(GL_FLAT); rect(.1f, -.9f, .9f, .9f, 0); err();
}
static void fog(void) {
  static const GLfloat c[] = { .5f, .5f, 1, 1 }; int i; glMatrixMode(GL_PROJECTION); glLoadIdentity(); glFrustumf(-1, 1, -1, 1, 1, 20); glMatrixMode(GL_MODELVIEW);
  glEnable(GL_FOG); glFogfv(GL_FOG_COLOR, c); glFogf(GL_FOG_START, 1); glFogx(GL_FOG_END, X(10)); glFogf(GL_FOG_DENSITY, .2f); glColor4f(1, .2f, 0, 1);
  for (i = 0; i < 3; i++) { GLfloat v[] = { -2.f + i * 1.4f, -1.5f, -2, -1.f + i * 1.4f, -1.5f, -2, -2.f + i * 1.4f, 5, -9, -1.f + i * 1.4f, 5, -9 }; glFogf(GL_FOG_MODE, i == 0 ? GL_LINEAR : i == 1 ? GL_EXP : GL_EXP2); glEnableClientState(GL_VERTEX_ARRAY); glVertexPointer(3, GL_FLOAT, 0, v); glDrawArrays(GL_TRIANGLE_STRIP, 0, 4); } err();
}
static void alpha(void) { static const GLubyte a[] = { 0, 90, 180, 255 }; bound(); glPixelStorei(GL_UNPACK_ALIGNMENT, 1); glTexImage2D(GL_TEXTURE_2D, 0, GL_ALPHA, 2, 2, 0, GL_ALPHA, GL_UNSIGNED_BYTE, a); glEnable(GL_ALPHA_TEST); glAlphaFunc(GL_GREATER, .5f); glColor4f(1, 1, 0, 1); textured(-.9f, -.9f, 0, 0); glAlphaFuncx(GL_LEQUAL, X(.5)); glColor4f(0, 1, 1, 1); textured(0, 0, .9f, .9f); err(); }
static void blend(void) {
  static const GLenum s[] = { GL_ONE, GL_SRC_ALPHA, GL_DST_COLOR, GL_ONE_MINUS_DST_COLOR }, d[] = { GL_ONE, GL_ONE_MINUS_SRC_ALPHA, GL_ZERO, GL_ONE }; int i;
  arrays(); glDisableClientState(GL_COLOR_ARRAY); glEnable(GL_BLEND); glColor4f(.6f, .4f, .2f, .5f); for (i = 0; i < 4; i++) { glBlendFunc(s[i], d[i]); rect(-.9f + .45f * i, -.6f, -.5f + .45f * i, .6f, 0); }
  glBlendEquationOES(GL_FUNC_SUBTRACT_OES); glBlendFunc(GL_ONE, GL_ONE); rect(-1, .7f, 1, .9f, 0); err();
}
static void depth(void) { glEnable(GL_DEPTH_TEST); glColor4f(1, 0, 0, 1); rect(-.8f, -.8f, .3f, .3f, .2f); glColor4f(0, 1, 0, 1); rect(-.3f, -.3f, .8f, .8f, -.2f); glDepthFunc(GL_GREATER); glColor4f(0, 0, 1, 1); rect(-.6f, -.1f, .6f, .1f, -.5f); glDepthFunc(GL_LEQUAL); glEnable(GL_POLYGON_OFFSET_FILL); glPolygonOffset(0, -8); glColor4f(1, 1, 1, 1); rect(.4f, .4f, .7f, .7f, -.2f); glPolygonOffsetx(0, X(8)); rect(-.7f, -.7f, -.4f, -.4f, .2f); get("depth", GL_DEPTH_FUNC, 1); err(); }
static void stencil(void) { glEnable(GL_STENCIL_TEST); glClearStencil(1); glClear(GL_STENCIL_BUFFER_BIT); glStencilFunc(GL_ALWAYS, 5, 255); glStencilOp(GL_KEEP, GL_KEEP, GL_REPLACE); glColor4f(.2f, .2f, .2f, 1); rect(-.5f, -.5f, .5f, .5f, 0); glStencilFunc(GL_NOTEQUAL, 5, 255); glStencilOp(GL_KEEP, GL_KEEP, GL_INCR); glColor4f(1, 0, 1, 1); rect(-.8f, -.8f, .8f, .8f, 0); glStencilFunc(GL_EQUAL, 2, 255); glColor4f(0, 1, 0, 1); rect(-1, -.2f, 1, .2f, 0); err(); }
static void combine(void) {
  static const GLubyte t[] = { 200, 100, 50, 255, 50, 200, 100, 128, 100, 50, 200, 64, 255, 255, 255, 255 }; static const GLfloat c[] = { .3f, .6f, .9f, .5f }; static const GLenum mode[] = { GL_MODULATE, GL_DECAL, GL_REPLACE, GL_ADD, GL_BLEND, GL_COMBINE, GL_COMBINE, GL_COMBINE }; int i;
  bound(); glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 2, 2, 0, GL_RGBA, GL_UNSIGNED_BYTE, t); glTexEnvfv(GL_TEXTURE_ENV, GL_TEXTURE_ENV_COLOR, c); glColor4f(.8f, .5f, .7f, .9f);
  for (i = 0; i < 8; i++) {
    glTexEnvf(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, mode[i]);
    if (i >= 5) { glTexEnvx(GL_TEXTURE_ENV, GL_COMBINE_RGB, i == 5 ? GL_INTERPOLATE : i == 6 ? GL_ADD_SIGNED : GL_DOT3_RGB); glTexEnvx(GL_TEXTURE_ENV, GL_SRC0_RGB, GL_TEXTURE); glTexEnvx(GL_TEXTURE_ENV, GL_SRC1_RGB, GL_PRIMARY_COLOR); glTexEnvx(GL_TEXTURE_ENV, GL_SRC2_RGB, GL_CONSTANT); glTexEnvx(GL_TEXTURE_ENV, GL_OPERAND2_RGB, GL_SRC_COLOR); glTexEnvf(GL_TEXTURE_ENV, GL_RGB_SCALE, i == 6 ? 2 : 1); }
    textured(-.95f + .48f * (i % 4), i < 4 ? -.8f : .1f, -.55f + .48f * (i % 4), i < 4 ? -.1f : .8f);
  }
  err();
}
static void points(void) {
  static const GLfloat p[] = { -.6f, -.5f, 0, -.5f, .6f, -.5f, -.3f, .5f }, size[] = { 3, 9, 15, 21 }, att[] = { 1, 0, 1 }; glEnableClientState(GL_VERTEX_ARRAY); glVertexPointer(2, GL_FLOAT, 0, p); glColor4f(1, 1, 0, 1); glPointSize(6); glDrawArrays(GL_POINTS, 0, 1);
  glPointSizex(X(12)); glDrawArrays(GL_POINTS, 1, 1); glEnableClientState(GL_POINT_SIZE_ARRAY_OES); glPointSizePointerOES(GL_FLOAT, 0, size); glDrawArrays(GL_POINTS, 2, 2); glDisableClientState(GL_POINT_SIZE_ARRAY_OES);
  glPointSize(20); glPointParameterfv(GL_POINT_DISTANCE_ATTENUATION, att); glTranslatef(1, 1, .9f); glColor4f(1, 0, 1, 1); glDrawArrays(GL_POINTS, 1, 1); err();
}
static void sprites(void) { static const GLfloat p[] = { -.4f, -.4f, .4f, .4f }; static const GLubyte t[] = { 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255 }; glPixelStorei(GL_UNPACK_ALIGNMENT, 1); bound(); glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, t); glEnable(GL_TEXTURE_2D); glEnable(GL_POINT_SPRITE_OES); glTexEnvx(GL_POINT_SPRITE_OES, GL_COORD_REPLACE_OES, GL_TRUE); glPointSize(24); glEnableClientState(GL_VERTEX_ARRAY); glVertexPointer(2, GL_FLOAT, 0, p); glDrawArrays(GL_POINTS, 0, 2); err(); }
static void drawtex(void) { GLubyte t[8 * 8 * 4]; GLint crop[] = { 0, 8, 8, -8 }, half[] = { 2, 2, 4, 4 }; int i; for (i = 0; i < 64; i++) { t[4 * i] = (i & 7) * 36; t[4 * i + 1] = (i >> 3) * 36; t[4 * i + 2] = 128; t[4 * i + 3] = 255; } bound(); glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 8, 8, 0, GL_RGBA, GL_UNSIGNED_BYTE, t); glEnable(GL_TEXTURE_2D); glTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_CROP_RECT_OES, crop); glDrawTexiOES(8, 8, 0, 32, 32); glTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_CROP_RECT_OES, half); glDrawTexfOES(48, 40, 0, 40, 24); glDrawTexxOES(X(4), X(60), 0, X(16), X(16)); err(); }
static void buffers(void) { static const GLubyte ix[] = { 0, 1, 2, 2, 1, 3 }; static const GLfloat more[] = { -.2f, -.2f }; GLuint b[2]; glGenBuffers(2, b); glBindBuffer(GL_ARRAY_BUFFER, b[0]); glBufferData(GL_ARRAY_BUFFER, sizeof quad + sizeof rgb4, 0, GL_STATIC_DRAW); glBufferSubData(GL_ARRAY_BUFFER, 0, sizeof quad, quad); glBufferSubData(GL_ARRAY_BUFFER, sizeof quad, sizeof rgb4, rgb4); glBufferSubData(GL_ARRAY_BUFFER, 0, sizeof more, more); glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, b[1]); glBufferData(GL_ELEMENT_ARRAY_BUFFER, sizeof ix, ix, GL_STATIC_DRAW); glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY); glVertexPointer(2, GL_FLOAT, 0, 0); glColorPointer(4, GL_UNSIGNED_BYTE, 0, (void *)sizeof quad); glDrawElements(GL_TRIANGLES, 6, GL_UNSIGNED_BYTE, 0); glBindBuffer(GL_ARRAY_BUFFER, 0); glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, 0); say(glIsBuffer(b[0]) ? "buffer " : "none "); glDeleteBuffers(2, b); err(); }
static void lines(void) { static const GLfloat p[] = { -.8f, -.8f, .8f, -.6f, .6f, .8f, -.7f, .5f }; static const GLushort fan[] = { 3, 0, 1, 2 }; glEnableClientState(GL_VERTEX_ARRAY); glVertexPointer(2, GL_FLOAT, 0, p); glColor4f(.2f, .4f, .2f, 1); glDrawElements(GL_TRIANGLE_FAN, 4, GL_UNSIGNED_SHORT, fan); glColor4f(1, 1, 1, 1); glDrawArrays(GL_LINE_LOOP, 0, 4); glLineWidthx(X(3)); glColor4f(1, .5f, 0, 1); glScalef(.5f, .5f, 1); glDrawArrays(GL_LINE_STRIP, 0, 4); err(); }
static void clip(void) { static const GLfloat e[] = { 1, 1, 0, .3f }; static const GLfixed f[] = { X(-1), X(.2), 0, X(.5) }; glEnable(GL_CLIP_PLANE0); glClipPlanef(GL_CLIP_PLANE0, e); glEnable(GL_CLIP_PLANE1); glClipPlanex(GL_CLIP_PLANE1, f); arrays(); err(); }
static void fbo(void) { GLuint f, t; GLint old = 0; t = bound(); glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 32, 32, 0, GL_RGBA, GL_UNSIGNED_BYTE, 0); glGetIntegerv(GL_FRAMEBUFFER_BINDING_OES, &old); glGenFramebuffersOES(1, &f); glBindFramebufferOES(GL_FRAMEBUFFER_OES, f); glFramebufferTexture2DOES(GL_FRAMEBUFFER_OES, GL_COLOR_ATTACHMENT0_OES, GL_TEXTURE_2D, t, 0); num(glCheckFramebufferStatusOES(GL_FRAMEBUFFER_OES)); glViewport(0, 0, 32, 32); glClearColor(0, .3f, .6f, 1); glClear(GL_COLOR_BUFFER_BIT); arrays(); glDisableClientState(GL_COLOR_ARRAY); glColor4f(1, 1, 1, 1); glBindFramebufferOES(GL_FRAMEBUFFER_OES, old); glViewport(0, 0, 96, 96); textured(-.9f, -.6f, .5f, .9f); err(); }
static void units(void) { static const GLubyte a[] = { 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0 }, b[] = { 255, 100, 50, 200 }; glPixelStorei(GL_UNPACK_ALIGNMENT, 1); bound(); glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, a); glClientActiveTexture(GL_TEXTURE1); glActiveTexture(GL_TEXTURE1); bound(); glTexImage2D(GL_TEXTURE_2D, 0, GL_LUMINANCE, 2, 2, 0, GL_LUMINANCE, GL_UNSIGNED_BYTE, b); glEnable(GL_TEXTURE_2D); glMatrixMode(GL_TEXTURE); glLoadIdentity(); glScalef(2, 2, 1); glMultiTexCoord4x(GL_TEXTURE1, X(.6), X(.6), 0, X(1)); glClientActiveTexture(GL_TEXTURE0); glActiveTexture(GL_TEXTURE0); textured(-.9f, -.9f, 0, .9f); glClientActiveTexture(GL_TEXTURE1); glEnableClientState(GL_TEXTURE_COORD_ARRAY); glTexCoordPointer(2, GL_FLOAT, 0, unit); glClientActiveTexture(GL_TEXTURE0); textured(.1f, -.9f, .9f, .9f); err(); }
static void masks(void) { arrays(); glDisableClientState(GL_COLOR_ARRAY); glColorMask(GL_FALSE, GL_TRUE, GL_FALSE, GL_TRUE); glColor4f(1, 1, 1, 1); rect(-.5f, -.5f, 0, .5f, 0); glColorMask(1, 1, 1, 1); glEnable(GL_COLOR_LOGIC_OP); glLogicOp(GL_XOR); rect(.1f, -.5f, .6f, .5f, 0); glDisable(GL_COLOR_LOGIC_OP); glEnable(GL_SCISSOR_TEST); glScissor(10, 60, 40, 20); glClearColorx(0, X(1), X(1), X(1)); glClear(GL_COLOR_BUFFER_BIT); err(); }
static void culling(void) { static const GLfixed m[] = { X(.5), 0, 0, 0, 0, X(.5), 0, 0, 0, 0, X(1), 0, X(.4), X(.4), 0, X(1) }; glEnable(GL_CULL_FACE); glCullFace(GL_FRONT); glColor4f(1, 0, 0, 1); rect(-.9f, -.9f, -.1f, -.1f, 0); glFrontFace(GL_CW); glColor4f(0, 1, 0, 1); rect(-.9f, .1f, -.1f, .9f, 0); glPushMatrix(); glLoadMatrixx(m); glColor4f(1, 1, 1, 1); rect(-1, -1, 1, 1, 0); glPopMatrix(); glMultMatrixx(m); glColor4f(0, 0, 1, 1); rect(-.3f, -2, .3f, -1.2f, 0); err(); }
static void subimage(void) { GLubyte t[8 * 8 * 3], s[2 * 2 * 3]; int i; for (i = 0; i < 192; i++) t[i] = i; for (i = 0; i < 12; i++) s[i] = 255 - 20 * i; glPixelStorei(GL_UNPACK_ALIGNMENT, 1); bound(); glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 8, 8, 0, GL_RGB, GL_UNSIGNED_BYTE, t); glTexSubImage2D(GL_TEXTURE_2D, 0, 3, 2, 2, 2, GL_RGB, GL_UNSIGNED_BYTE, s); textured(-.9f, -.9f, .1f, .1f); bound(); glCopyTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 8, 8, 32, 32, 0); textured(.2f, .2f, .9f, .9f); glCopyTexSubImage2D(GL_TEXTURE_2D, 0, 8, 8, 60, 60, 16, 16); textured(.2f, -.9f, .9f, -.2f); err(); }
static void wrap(void) { static const GLubyte t[] = { 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255 }; static const GLfloat c[] = { -1, 2, 2, 2, -1, -1, 2, -1 }; int i; glPixelStorei(GL_UNPACK_ALIGNMENT, 1); for (i = 0; i < 3; i++) { bound(); glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, t); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, i == 1 ? GL_CLAMP_TO_EDGE : GL_REPEAT); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, i == 2 ? GL_MIRRORED_REPEAT_OES : i == 1 ? GL_CLAMP_TO_EDGE : GL_REPEAT); if (i == 2) glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR); glEnable(GL_TEXTURE_2D); glEnableClientState(GL_TEXTURE_COORD_ARRAY); glTexCoordPointer(2, GL_FLOAT, 0, c); rect(-.95f + .65f * i, -.4f, -.35f + .65f * i, .4f, 0); } err(); }
static void queries(void) {
  GLfloat f[16]; GLfixed x[16]; GLboolean b[4]; int i; GLubyte px[4];
  get("viewport", GL_VIEWPORT, 4); get("lights", GL_MAX_LIGHTS, 1); get("bits", GL_RED_BITS, 1); get("depth", GL_DEPTH_BITS, 1); get("stencil", GL_STENCIL_BITS, 1); get("align", GL_UNPACK_ALIGNMENT, 1);
  glTranslatef(2, 3, 0); glGetFloatv(GL_MODELVIEW_MATRIX, f); num((int)f[12]); num((int)f[13]); glGetFixedv(GL_MODELVIEW_MATRIX, x); num(x[13]); glColor4f(.5f, .25f, 1, 1); glGetFloatv(GL_CURRENT_COLOR, f); num((int)(f[1] * 100)); glGetBooleanv(GL_COLOR_WRITEMASK, b); num(b[2]); num(glIsEnabled(GL_BLEND)); glEnable(GL_BLEND); num(glIsEnabled(GL_BLEND)); err();
  glClearColor(.2f, .4f, .6f, .8f); glClear(GL_COLOR_BUFFER_BIT); glReadPixels(0, 0, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, px); for (i = 0; i < 4; i++) num(px[i]); for (i = 0; i < 13; i++) put(glGetString(GL_VERSION)[i]); put(32); err();
}
static void errors(void) {
  int i; glEnable(0x1234); err(); glBindTexture(GL_TEXTURE_2D, 7); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, 5); err(); glMatrixMode(GL_MODELVIEW); glPopMatrix(); err(); glLineWidth(-1); err(); glDrawArrays(9, 0, 3); err(); glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, &i); num(i); err();
}

static void (*const scenes[])(void) = { arrays, fixed, fixedtex, small, formats, mipmap, paletted, etc1, lighting, fog, alpha, blend, depth, stencil, combine, points, sprites, drawtex, buffers, lines, clip, fbo, units, masks, culling, subimage, wrap, queries, errors };
const char names[] = "arrays fixed fixedtex small formats mipmap paletted etc1 lighting fog alpha blend depth stencil combine points sprites drawtex buffers lines clip fbo units masks culling subimage wrap queries errors";

int next(void) {
  if (current >= (int)(sizeof scenes / sizeof *scenes)) return 0;
  end = 0; glViewport(0, 0, 96, 96); glClearColor(.1f, .1f, .1f, 1); glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT | GL_STENCIL_BUFFER_BIT); ortho();
  scenes[current](); said[end] = 0; return 1;
}
