/*
 * scenes.c -- one fixed-function OpenGL 1.1 scene per argument, drawn by Mesa (tools/oracle/glut-egl.c)
 * and by PRISM (src/env/gl.js) for tools/gate-gl-scenes.mjs. Each scene isolates one part of the
 * pipeline GLQuake leans on, so a difference names that part:
 *
 *   tex-nearest   a 64x64 checker, receding in perspective, GL_NEAREST (no mipmaps)
 *   wrap-blend-eq a 4x2 texture under GL_MIRRORED_REPEAT, nearest and linear, coordinates -1.25 to 2.5; then five
 *                 quads over stripes, one per glBlendEquation (ADD, SUBTRACT, REVERSE_SUBTRACT, MIN, MAX)
 *   blend-constant stripes under four quads blended by glBlendColor's colour, each of CONSTANT_COLOR,
 *                 ONE_MINUS_CONSTANT_COLOR, CONSTANT_ALPHA and ONE_MINUS_CONSTANT_ALPHA as a factor
 *   tex-linear    the same, GL_LINEAR
 *   mip-nn        the same with its own mip chain, GL_NEAREST_MIPMAP_NEAREST
 *   mip-ln        GL_LINEAR_MIPMAP_NEAREST (Quake's default)
 *   mip-ll        GL_LINEAR_MIPMAP_LINEAR
 *   lightmap      a textured floor, then a LUMINANCE lightmap blended on it with
 *                 glBlendFunc(GL_ZERO, GL_ONE_MINUS_SRC_COLOR), as gl_rsurf.c does
 *   alpha         an RGBA texture with holes under glAlphaFunc(GL_GREATER, 0.666)
 *   blend         a half-transparent quad over another, GL_SRC_ALPHA / GL_ONE_MINUS_SRC_ALPHA
 *   fog           linear fog on a receding floor
 *   clip          a floor that passes through the near plane, and a quad partly behind the eye
 *   depth         glDepthRange(0, 0.3) and GL_LEQUAL, as Quake draws its view model
 *
 * And what Tux Racer added (its terrain is textured by position, its ice by reflection):
 *
 *   texgen-object a floor with no texture coordinates, textured by GL_OBJECT_LINEAR planes
 *   texgen-sphere a dome with normals under GL_SPHERE_MAP, the environment map of the ice
 *   arrays-normal the same dome lit, drawn by glDrawElements from vertex and normal arrays
 *   colour-material  the dome lit under GL_COLOR_MATERIAL, its colour and ALPHA per vertex, blended
 *                 over a quad -- how the terrain's snow, ice and rock layers fade into each other
 *   matrix-rect   glMultMatrixd, glRectf and glRecti, and a 2x2 RGB texture whose rows are padded
 *                 to GL_UNPACK_ALIGNMENT (4, then 1)
 *
 * And what Neverball requires (ARB_vertex_buffer_object, ARB_point_parameters, ARB_point_sprite):
 *
 *   depth-texture the depth buffer copied into depth textures (glCopyTexImage2D, and glCopyTexSubImage2D into part of
 *                 one the program made), each GL_DEPTH_TEXTURE_MODE, and depths the program gives as floats and
 *                 shorts; the depths lie within 1% of each other and three units spread them 64 times, which
 *                 8 bits would not survive
 *   arb-depth-texture  a depth texture under a fragment program, its comparison set but not the program's to make
 *   tex-generic   a checker in each generic compressed format, over a colour
 *   quad-cut      which diagonal cuts a quad, by each road that draws one: an implementation's choice, held to Mesa's
 *   vbo-roads     arrays in buffer objects by the roads that read them one by one: glArrayElement, a list, quads by
 *                 bytes and shorts, two units, storage given again after the pointers
 *   vbo           the dome from buffers: positions in one, colours in another (half of them
 *                 replaced by glBufferSubData), indices in an element buffer, offsets not zero
 *   points        points of size 1 to 8, then a receding row whose size falls with distance
 *   point-sprite  textured points under GL_POINT_SPRITE and GL_COORD_REPLACE, blended, receding
 *   array-types   a 2D panel as Neverball's interface draws one: GL_SHORT positions, GL_UNSIGNED_BYTE
 *                 colours (normalized), GL_FLOAT texture coordinates, interleaved, under glOrtho
 *
 * And what the 4K intros of 2004 do (a frame fed back into the next):
 *
 *   copytex       a smooth-shaded triangle copied out of the framebuffer by glCopyTexSubImage2D into
 *                 part of a checker texture, and by glCopyTexImage2D into a texture of its own (RGB),
 *                 then both drawn, GL_NEAREST, on a cleared screen
 *   copy-readback  what the Windows demos of 2002-2004 do with one: the triangle copied by
 *                 glCopyTexImage2D and by glCopyTexSubImage2D into a texture of the program's own, each
 *                 read back by glGetTexImage and drawn from memory; an unpack alignment changed between
 *                 glPushClientAttrib(GL_CLIENT_ALL_ATTRIB_BITS) and its pop; and a glEnd without a
 *                 glBegin, a green square if it was GL_INVALID_OPERATION and red if not
 *
 * And what Retrospection (2009) does to fill its window:
 *
 *   far           identity matrices, a glRecti 10^7 times the clip volume and a smooth-shaded triangle
 *                 with one vertex 10^7 above it: both clipped to the volume
 *
 * And what a 2009 intro does with its noise:
 *
 *   multitex-four    four texture units, by each road a vertex takes to the picture (GL_MAX_TEXTURE_UNITS)
 *   multitex-shadow  Neverball's ball shadow on three texture units: unit 0 a shadow texture under
 *                 GL_COMBINE MODULATE (the previous colour by one minus its alpha), unit 1 a 1x2 clip
 *                 texture under INTERPOLATE (previous and primary colours by its alpha), unit 2 a checker
 *                 MODULATE; units 0 and 1 take three-component positions as coordinates, each through
 *                 its own texture matrix, unit 2 its own array; smooth colours, glDrawArrays
 *   combine       one strip per combiner: REPLACE with ONE_MINUS_SRC_COLOR, MODULATE by SRC_ALPHA with
 *                 RGB_SCALE 2, ADD of the constant colour, ADD_SIGNED with ALPHA_SCALE 2, INTERPOLATE of
 *                 texture and constant by the primary alpha, SUBTRACT of the constant; the last strip adds unit 1
 *                 under GL_OBJECT_LINEAR generation, MODULATE, and unit 2 under GL_SPHERE_MAP, DECAL
 *   lights        a rippled sheet turned so both of its sides show, under a directional light and a
 *                 positional one with attenuation, specular, GL_NORMALIZE under a scale, two-sided
 *                 lighting with a back material of its own, and a glMaterial between two vertices of
 *                 one strip; beside it flat shading (a fan, quads, a polygon), a user clip plane, and
 *                 face culling of one triangle of two
 *   fbo           a framebuffer object: two triangles through each other drawn into a 64x64 texture
 *                 with a depth renderbuffer deciding; read back with glReadPixels and copied with
 *                 glCopyTexSubImage2D while it is bound; then in the window the three textures side by
 *                 side, the first mipmapped by glGenerateMipmap and minified, and the framebuffer blitted
 *                 twice its size by glBlitFramebuffer
 *   polygon-mode  glPolygonMode: quads, a polygon and a quad strip as outlines (no diagonals), a
 *                 polygon as its corners in large points, a folded strip with its front in lines and its
 *                 back filled, back faces culled under GL_LINE, flat-shaded outlines, and an outline
 *                 crossing the near plane
 *   push-attrib   glPushAttrib/glPopAttrib: one lit, fogged, culled, scissored, stencilled strip drawn
 *                 between pushes of each group in turn (and of all of them, nested), each push followed
 *                 by changes to its group and each pop by the same strip, which shows any state left over
 *   stencil-separate  glStencil{Func,Op,Mask}Separate (GL 2.0): a front-facing quad and a back-facing one that
 *                 overlaps it write different values through different write masks, a front-facing strip whose
 *                 test fails counts up, then each value is painted its colour by quads of either facing, the
 *                 back faces' test through its own value mask
 *   immediate-forms  the immediate-mode spellings: a row of quads per glColor type (b, s, i, ub, us, ui,
 *                 d, scalar and v, 3 and 4 components, negative and full-scale values), glVertex in s, i,
 *                 d and 4 components with w = 2, glNormal in b, s, i under lighting, glTexCoord in 1, 3
 *                 and 4 components (q = 2), glMultiTexCoord on unit 1, all through glActiveTexture
 *                 (every textured quad planar in its coordinates: Mesa cuts these along 0-2)
 *   glut-shapes   GLUT's shapes, solid and lit on the top rows, wire below: sphere, cone, cube, torus,
 *                 dodecahedron, octahedron, tetrahedron, icosahedron (GLUT 3.7's own glut_shapes.c)
 *   raster-text   the raster position and glBitmap: a bitmap with the default unpack alignment of 4, its
 *                 colour the one current at glRasterPos (not at glBitmap), a raster position through a
 *                 rotation and a perspective, an invalid one (outside the view volume) drawing nothing
 *                 though it still moves; then GLUT's seven bitmap fonts and its two stroke fonts, laid out
 *                 by glutBitmapLength and glutStrokeLength
 *   evaluators    a Bezier curve with its colour map, by glEvalMesh1 (LINE) and as glEvalCoord1 points; a
 *                 bicubic patch lit under AUTO_NORMAL by glEvalMesh2 FILL, its colour and texture
 *                 coordinates mapped; the same patch by glEvalMesh2 LINE and as a rational (VERTEX_4)
 *                 surface of glEvalPoint2; then GLUT's teapot, solid and lit, and wire
 *   gl11-gaps     stippled lines (GL_LINES restarting the pattern, a strip continuing it, a repeat factor,
 *                 a steep one), wide lines (3 and 6, stippled too), a stippled polygon; glDrawPixels at the
 *                 raster position with glPixelZoom (2 and 3, then -1 in y) and glCopyPixels of it; a 1D
 *                 texture under GL_EYE_LINEAR generation; glCallLists with glListBase, in two name types
 *   accum         the accumulation buffer: a scene drawn 8 times jittered and averaged (GL_ACCUM 1/8,
 *                 GL_RETURN), then GL_LOAD, GL_MULT and GL_ADD (negative too) in a scissor box, a
 *                 return through a colour mask and with a scale over 1, and glClearAccum's value
 *   local-viewer  GL_LIGHT_MODEL_LOCAL_VIEWER: wide spheres with a sharp highlight from a directional and a
 *                 positional light, the viewer at infinity on the left and local on the right
 *   spotlight     two spotlights on a finely divided floor: a wide cone with a soft exponent, its direction
 *                 given under a rotation, and a narrow hard one with attenuation and some ambient
 *   float-texture ARB_texture_float: an RGBA16F texture given floats (GL_FLOAT), and an RGBA32F one as a
 *                 framebuffer object's colour, drawn into and then textured (values within [0, 1]: the
 *                 software rasteriser keeps 8 bits a channel)
 *   unpack-rows   GL_UNPACK_ROW_LENGTH, _SKIP_ROWS and _SKIP_PIXELS: textures cut out of one larger
 *                 client image (RGB bytes at alignment 1, floats, a glTexSubImage2D into the middle),
 *                 and a glBitmap read from a bit offset, then the store reset as a mipmap chain does
 *   list-arrays   glDrawElements, glDrawArrays and glArrayElement compiled into display lists, with
 *                 glScaled; the arrays rewritten and scaled before the lists are called, which must
 *                 draw what the arrays held when they were compiled (GL 1.1 5.4); and one list that
 *                 sets its own pointers and client state while it is compiled, as PLIB does: those
 *                 are never compiled, they run at once
 *   plib-track    SuperTuxKart's race state, as MIRAGE captured it: COLOR_MATERIAL on both faces for
 *                 ambient and diffuse, a white specular at shininess 0 then a black one, LIGHT0
 *                 directional, alpha test, culling, a textured list made as PLIB makes it
 *   client-state  glIsEnabled on the client arrays: one square an answer, white for 1 -- the texture
 *                 coordinate array as the client unit's, through a client attribute push and pop
 *   rect-forms    glRect in all eight forms (f, i, s, d and their vectors), each its own rectangle
 *                 and colour, under a window-sized glOrtho
 *   generate-mipmap  an 8x8 texture given as GL_FLOAT texels (some below 0, some above 1) to a texture
 *                 with GL_GENERATE_MIPMAP, drawn GL_NEAREST_MIPMAP_NEAREST in three bands that read
 *                 levels 1, 2 and 3 -- levels the program never gave
 *   level-range   GL_TEXTURE_BASE_LEVEL and GL_TEXTURE_MAX_LEVEL: a chain that stops short of 1x1, complete
 *                 only by its maximum level, both ends of a range, the range moved with no texel written,
 *                 GL_GENERATE_MIPMAP from a base level that is not 0, and a range over levels copied from
 *                 the framebuffer; each square is drawn at 1/8, 1/2 and 4 pixels a texel
 *
 * And what Doom 3's ARB path asks for (the WebGL rasteriser's: gate-gl-webgl only):
 *
 *   arb-programs  ARB_vertex_program + ARB_fragment_program: generic attributes, program.env and .local,
 *                 state.matrix rows, a cube map and a 2D texture on units 0 and 1, TXP, KIL, CMP, LRP,
 *                 POW, EX2/LG2, RSQ, _SAT; a quad under OPTION ARB_position_invariant and one transformed
 *                 by the program; then a vertex program alone over the fixed fragment stage
 *   cube-fixed    a cube map in the fixed function, as Doom 3 draws its skies: a box around the eye with
 *                 its corners' directions as (s, t, r), GL_TEXTURE_CUBE_MAP over an enabled GL_TEXTURE_2D,
 *                 by arrays under a turning texture matrix, then in immediate mode tinted
 *   texgen-projective  a blend light as Doom 3 draws one: a perspective floor of two triangles multiplied
 *                 by a projected image (s, t and q generated, object planes left, eye planes right) and a
 *                 falloff on unit 1 (s generated) -- q divided per fragment, not per vertex
 *   arb-depth-equal  Doom 3's interaction passes: a large and a small mesh under a perspective, their
 *                 depth laid by the fixed function, then drawn again by an ARB_position_invariant
 *                 program with GL_EQUAL -- every covered pixel must pass the second time
 *   arb-vbo       an ARB program pair fed from buffer objects, as Doom 3's vertex cache feeds its
 *                 interactions: the dome's positions (at an offset) and colours, half the triangles
 *                 drawn, the other half's colours rewritten by glBufferSubData, that half drawn, then the colour
 *                 buffer given new storage by glBufferData and the dome drawn again, smaller, then
 *                 once more with the colour array off (the current colour)
 *   ffp-vbo       arb-vbo's draws and buffer writes with the fixed function's arrays
 *   dot3          ARB_texture_env_dot3: DOT3_RGB and DOT3_RGBA of a texture against the primary colour
 *   glsl-wide-lines  lines wider than a pixel under a GLSL program with attributes of its own, as Craft
 *                 draws its crosshair: 4 wide from a buffer object, 5 wide x- and y-major diagonals from
 *                 client arrays, a 3 wide strip by glDrawElements, a colour per endpoint; then 1 wide;
 *                 back faces culled and the fill offset, which a line ignores whatever its width
 *
 * Every level of a mip chain is a different colour, so a wrong level choice is a wrong colour.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#define GL_GLEXT_PROTOTYPES
#include <GL/glut.h>
#include <GL/glext.h>
/* Mesa's libOpenGL exports these by their core (GL 1.4/1.5) names, the same functions; PRISM by the ARB ones. */
#ifndef __PRISM__
#define glGenBuffersARB glGenBuffers
#define glBindBufferARB glBindBuffer
#define glBufferDataARB glBufferData
#define glBufferSubDataARB glBufferSubData
#define glDeleteBuffersARB glDeleteBuffers
#define glPointParameterfARB glPointParameterf
#define glPointParameterfvARB glPointParameterfv
#define glActiveTextureARB glActiveTexture
#define glClientActiveTextureARB glClientActiveTexture
/* The program extensions have no core names: libOpenGL does not export them, the driver hands them out. */
#ifdef PRISM_OSMESA
#include <GL/osmesa.h>
#define PROC(n) OSMesaGetProcAddress(n)
#else
#include <EGL/egl.h>
#define PROC(n) eglGetProcAddress(n)
#endif
static PFNGLPROGRAMSTRINGARBPROC p_ProgramString; static PFNGLBINDPROGRAMARBPROC p_BindProgram;
static PFNGLGENPROGRAMSARBPROC p_GenPrograms; static PFNGLPROGRAMENVPARAMETER4FVARBPROC p_EnvParam;
static PFNGLPROGRAMLOCALPARAMETER4FVARBPROC p_LocalParam; static PFNGLVERTEXATTRIBPOINTERARBPROC p_AttribPointer;
static PFNGLENABLEVERTEXATTRIBARRAYARBPROC p_EnableAttrib; static PFNGLDISABLEVERTEXATTRIBARRAYARBPROC p_DisableAttrib;
static void arbProcs(void) {
  p_ProgramString = (PFNGLPROGRAMSTRINGARBPROC)PROC("glProgramStringARB"); p_BindProgram = (PFNGLBINDPROGRAMARBPROC)PROC("glBindProgramARB");
  p_GenPrograms = (PFNGLGENPROGRAMSARBPROC)PROC("glGenProgramsARB"); p_EnvParam = (PFNGLPROGRAMENVPARAMETER4FVARBPROC)PROC("glProgramEnvParameter4fvARB");
  p_LocalParam = (PFNGLPROGRAMLOCALPARAMETER4FVARBPROC)PROC("glProgramLocalParameter4fvARB");
  p_AttribPointer = (PFNGLVERTEXATTRIBPOINTERARBPROC)PROC("glVertexAttribPointerARB");
  p_EnableAttrib = (PFNGLENABLEVERTEXATTRIBARRAYARBPROC)PROC("glEnableVertexAttribArrayARB");
  p_DisableAttrib = (PFNGLDISABLEVERTEXATTRIBARRAYARBPROC)PROC("glDisableVertexAttribArrayARB");
}
#define glProgramStringARB p_ProgramString
#define glBindProgramARB p_BindProgram
#define glGenProgramsARB p_GenPrograms
#define glProgramEnvParameter4fvARB p_EnvParam
#define glProgramLocalParameter4fvARB p_LocalParam
#define glVertexAttribPointerARB p_AttribPointer
#define glEnableVertexAttribArrayARB p_EnableAttrib
#define glDisableVertexAttribArrayARB p_DisableAttrib
#else
static void arbProcs(void) {}
#endif

static const char *scene = "tex-nearest";
static unsigned char tex[64 * 64 * 4];

static void checker(int size, int level) {
  static const unsigned char tint[7][3] = { {255,255,255}, {255,80,80}, {80,255,80}, {80,80,255}, {255,255,80}, {255,80,255}, {80,255,255} };
  for (int y = 0; y < size; y++) for (int x = 0; x < size; x++) {
    int on = ((x * 8 / size) ^ (y * 8 / size)) & 1;
    unsigned char *p = tex + (y * size + x) * 4;
    for (int k = 0; k < 3; k++) p[k] = on ? tint[level % 7][k] : tint[level % 7][k] / 4;
    p[3] = 255;
  }
}
static void upload(int mip) {
  for (int level = 0, size = 64; size >= 1; level++, size /= 2) {
    checker(size, mip ? level : 0);
    glTexImage2D(GL_TEXTURE_2D, level, 4, size, size, 0, GL_RGBA, GL_UNSIGNED_BYTE, tex);
    if (!mip) break;
  }
}
static void floorQuad(float z0, float z1, float repeat) {
  glBegin(GL_QUADS);
  glTexCoord2f(0, 0); glVertex3f(-4, -1, z0);
  glTexCoord2f(repeat, 0); glVertex3f(4, -1, z0);
  glTexCoord2f(repeat, repeat); glVertex3f(4, -1, z1);
  glTexCoord2f(0, repeat); glVertex3f(-4, -1, z1);
  glEnd();
}
/* A 17x17 dome over [-2,2]x[-2,2]: z = 0.5 - (x*x + y*y) / 16, with its unit normals. */
static GLfloat domeV[17 * 17][3], domeN[17 * 17][3];
static GLuint domeI[16 * 16 * 6];
static void dome(void) {
  int n = 0;
  for (int j = 0; j <= 16; j++) for (int i = 0; i <= 16; i++) {
    float x = -2 + i * 0.25f, y = -2 + j * 0.25f, nx = x / 8, ny = y / 8;
    float l = (float)sqrt(nx * nx + ny * ny + 1);
    GLfloat *v = domeV[j * 17 + i], *nn = domeN[j * 17 + i];
    v[0] = x; v[1] = y; v[2] = 0.5f - (x * x + y * y) / 16;
    nn[0] = nx / l; nn[1] = ny / l; nn[2] = 1 / l;
  }
  for (int j = 0; j < 16; j++) for (int i = 0; i < 16; i++) {
    GLuint a = j * 17 + i, b = a + 1, c = a + 17, d = c + 1;
    domeI[n++] = a; domeI[n++] = b; domeI[n++] = d; domeI[n++] = a; domeI[n++] = d; domeI[n++] = c;
  }
}
static void display(void) {
  glClearColor(0.1, 0.1, 0.2, 1);
  glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
  glEnable(GL_DEPTH_TEST);
  glColor4f(1, 1, 1, 1);
  glTexEnvf(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
  if (!strncmp(scene, "tex-", 4) || !strncmp(scene, "mip-", 4)) {
    int mip = !strncmp(scene, "mip-", 4);
    GLenum min = !strcmp(scene, "tex-nearest") ? GL_NEAREST : !strcmp(scene, "tex-linear") ? GL_LINEAR
      : !strcmp(scene, "mip-nn") ? GL_NEAREST_MIPMAP_NEAREST : !strcmp(scene, "mip-ln") ? GL_LINEAR_MIPMAP_NEAREST : GL_LINEAR_MIPMAP_LINEAR;
    glBindTexture(GL_TEXTURE_2D, 1);
    upload(mip);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, min);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, min == GL_NEAREST || min == GL_NEAREST_MIPMAP_NEAREST ? GL_NEAREST : GL_LINEAR);
    glEnable(GL_TEXTURE_2D);
    floorQuad(-1.5, -60, 24);
  } else if (!strcmp(scene, "lightmap")) {
    static unsigned char lm[16 * 16];
    for (int i = 0; i < 16 * 16; i++) lm[i] = (unsigned char)((i % 16) * 16);
    glBindTexture(GL_TEXTURE_2D, 1); upload(1);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_NEAREST);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glEnable(GL_TEXTURE_2D);
    floorQuad(-1.5, -30, 12);
    glBindTexture(GL_TEXTURE_2D, 2);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_LUMINANCE, 16, 16, 0, GL_LUMINANCE, GL_UNSIGNED_BYTE, lm);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glEnable(GL_BLEND);
    glBlendFunc(GL_ZERO, GL_ONE_MINUS_SRC_COLOR);
    glDepthFunc(GL_LEQUAL);
    floorQuad(-1.5, -30, 1);
    glDisable(GL_BLEND); glDepthFunc(GL_LESS);
  } else if (!strcmp(scene, "alpha")) {
    for (int i = 0; i < 64 * 64; i++) { tex[i * 4] = 200; tex[i * 4 + 1] = 120; tex[i * 4 + 2] = 40; tex[i * 4 + 3] = (unsigned char)(((i % 64) / 8 + (i / 64) / 8) * 16); }
    glBindTexture(GL_TEXTURE_2D, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, 4, 64, 64, 0, GL_RGBA, GL_UNSIGNED_BYTE, tex);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glEnable(GL_TEXTURE_2D);
    glEnable(GL_ALPHA_TEST); glAlphaFunc(GL_GREATER, 0.666);
    floorQuad(-1.5, -20, 2);
    glDisable(GL_ALPHA_TEST);
  } else if (!strcmp(scene, "blend")) {
    glDisable(GL_TEXTURE_2D);
    glColor4f(0.9, 0.2, 0.1, 1); glBegin(GL_QUADS); glVertex3f(-2, -1, -6); glVertex3f(1, -1, -6); glVertex3f(1, 1.5, -6); glVertex3f(-2, 1.5, -6); glEnd();
    glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    glColor4f(0.1, 0.4, 1, 0.4); glBegin(GL_TRIANGLES); glVertex3f(-1, -1.5, -5); glVertex3f(2.5, -1, -5); glVertex3f(0.5, 2, -5); glEnd();
    glDisable(GL_BLEND);
  } else if (!strcmp(scene, "fog")) {
    GLfloat fc[4] = { 0.5, 0.5, 0.6, 1 };
    glBindTexture(GL_TEXTURE_2D, 1); upload(0);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glEnable(GL_TEXTURE_2D);
    glEnable(GL_FOG); glFogi(GL_FOG_MODE, GL_LINEAR); glFogf(GL_FOG_START, 2); glFogf(GL_FOG_END, 30); glFogfv(GL_FOG_COLOR, fc);
    floorQuad(-1.5, -40, 16);
    glDisable(GL_FOG);
  } else if (!strcmp(scene, "clip")) {
    glDisable(GL_TEXTURE_2D);
    glBegin(GL_QUADS);
    glColor3f(1, 0.5, 0); glVertex3f(-4, -1, 3); glColor3f(0, 0.5, 1); glVertex3f(4, -1, 3);
    glColor3f(1, 1, 0); glVertex3f(4, -1, -20); glColor3f(0, 1, 0.5); glVertex3f(-4, -1, -20);
    glEnd();
    glBegin(GL_TRIANGLES);
    glColor3f(1, 0, 1); glVertex3f(-1, 0, -3); glColor3f(1, 1, 1); glVertex3f(1, 0.5, 2); glColor3f(0, 1, 1); glVertex3f(1.5, 1.5, -4);
    glEnd();
  } else if (!strcmp(scene, "depth")) {
    glDisable(GL_TEXTURE_2D);
    glColor3f(0.3, 0.8, 0.3); glBegin(GL_QUADS); glVertex3f(-3, -2, -4); glVertex3f(3, -2, -4); glVertex3f(3, 2, -4); glVertex3f(-3, 2, -4); glEnd();
    glDepthRange(0, 0.3); glDepthFunc(GL_LEQUAL);
    glColor3f(0.9, 0.9, 0.2); glBegin(GL_TRIANGLES); glVertex3f(-1, -1, -8); glVertex3f(1.5, -1, -8); glVertex3f(0, 1.5, -8); glEnd();
    glDepthRange(0, 1); glDepthFunc(GL_LESS);
  } else if (!strcmp(scene, "texgen-object")) {
    GLfloat sp[4] = { 0.5f, 0, 0, 0.25f }, tp[4] = { 0, 0, 0.125f, 0 };
    glBindTexture(GL_TEXTURE_2D, 1); upload(0);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glEnable(GL_TEXTURE_2D);
    glTexGeni(GL_S, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR); glTexGenfv(GL_S, GL_OBJECT_PLANE, sp);
    glTexGeni(GL_T, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR); glTexGenfv(GL_T, GL_OBJECT_PLANE, tp);
    glEnable(GL_TEXTURE_GEN_S); glEnable(GL_TEXTURE_GEN_T);
    glBegin(GL_QUADS); glVertex3f(-4, -1, -1.5f); glVertex3f(4, -1, -1.5f); glVertex3f(4, -1, -40); glVertex3f(-4, -1, -40); glEnd();
    glDisable(GL_TEXTURE_GEN_S); glDisable(GL_TEXTURE_GEN_T);
  } else if (!strcmp(scene, "texgen-sphere") || !strcmp(scene, "arrays-normal")) {
    dome();
    glPushMatrix();
    glTranslatef(0, 0, -4.5f); glRotatef(-35, 1, 0, 0); glRotatef(20, 0, 0, 1);
    if (!strcmp(scene, "texgen-sphere")) {
      glBindTexture(GL_TEXTURE_2D, 1); upload(0);
      glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
      glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
      glEnable(GL_TEXTURE_2D);
      glTexGeni(GL_S, GL_TEXTURE_GEN_MODE, GL_SPHERE_MAP); glTexGeni(GL_T, GL_TEXTURE_GEN_MODE, GL_SPHERE_MAP);
      glEnable(GL_TEXTURE_GEN_S); glEnable(GL_TEXTURE_GEN_T);
      for (int j = 0; j < 16; j++) {
        glBegin(GL_QUAD_STRIP);
        for (int i = 0; i <= 16; i++) {
          glNormal3fv(domeN[j * 17 + i]); glVertex3fv(domeV[j * 17 + i]);
          glNormal3fv(domeN[(j + 1) * 17 + i]); glVertex3fv(domeV[(j + 1) * 17 + i]);
        }
        glEnd();
      }
      glDisable(GL_TEXTURE_GEN_S); glDisable(GL_TEXTURE_GEN_T);
    } else {
      GLfloat diffuse[4] = { 0.3f, 0.6f, 0.9f, 1 }, dir[4] = { 0.4f, 0.3f, 1, 0 };
      glDisable(GL_TEXTURE_2D);
      glEnable(GL_LIGHTING); glEnable(GL_LIGHT0);
      glLightfv(GL_LIGHT0, GL_POSITION, dir);
      glMaterialfv(GL_FRONT_AND_BACK, GL_AMBIENT_AND_DIFFUSE, diffuse);
      glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_NORMAL_ARRAY);
      glVertexPointer(3, GL_FLOAT, 0, domeV); glNormalPointer(GL_FLOAT, 0, domeN);
      glDrawElements(GL_TRIANGLES, 16 * 16 * 6, GL_UNSIGNED_INT, domeI);
      glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_NORMAL_ARRAY);
      glDisable(GL_LIGHTING);
    }
    glPopMatrix();
  } else if (!strcmp(scene, "colour-material")) {
    GLfloat dir[4] = { 0.4f, 0.3f, 1, 0 };
    dome();
    glDisable(GL_TEXTURE_2D);
    glColor4f(0.9f, 0.5f, 0.1f, 1);
    glBegin(GL_QUADS); glVertex3f(-3, -2, -7); glVertex3f(3, -2, -7); glVertex3f(3, 2, -7); glVertex3f(-3, 2, -7); glEnd();
    glPushMatrix();
    glTranslatef(0, 0, -4.5f); glRotatef(-35, 1, 0, 0); glRotatef(20, 0, 0, 1);
    glEnable(GL_LIGHTING); glEnable(GL_LIGHT0);
    glLightfv(GL_LIGHT0, GL_POSITION, dir);
    glEnable(GL_COLOR_MATERIAL);
    glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    for (int j = 0; j < 16; j++) {
      glBegin(GL_QUAD_STRIP);
      for (int i = 0; i <= 16; i++) {
        for (int k = 0; k < 2; k++) {
          int jj = j + k;
          glColor4f(i / 16.0f, 1 - jj / 16.0f, 0.8f, (i + jj) / 32.0f);
          glNormal3fv(domeN[jj * 17 + i]); glVertex3fv(domeV[jj * 17 + i]);
        }
      }
      glEnd();
    }
    glDisable(GL_BLEND); glDisable(GL_COLOR_MATERIAL); glDisable(GL_LIGHTING);
    glPopMatrix();
  } else if (!strcmp(scene, "matrix-rect")) {
    static const GLdouble m[16] = { 0.8, 0.3, 0, 0, -0.3, 0.8, 0, 0, 0, 0, 1, 0, -1.2, 0.3, -5, 1 };
    /* 2x2 RGB: a row is 6 bytes, padded to 8 under the default alignment of 4. */
    static const unsigned char padded[16] = { 255,0,0, 0,255,0, 99,99,  0,0,255, 255,255,0, 99,99 };
    static const unsigned char tight[12] = { 255,0,255, 0,255,255,  255,255,255, 60,60,60 };
    GLfloat sp[4] = { 0.5f, 0, 0, 0.5f }, tp[4] = { 0, 0.5f, 0, 0.5f };
    glTexGeni(GL_S, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR); glTexGenfv(GL_S, GL_OBJECT_PLANE, sp);
    glTexGeni(GL_T, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR); glTexGenfv(GL_T, GL_OBJECT_PLANE, tp);
    glEnable(GL_TEXTURE_GEN_S); glEnable(GL_TEXTURE_GEN_T); glEnable(GL_TEXTURE_2D);
    glPushMatrix();
    glMultMatrixd(m);
    glBindTexture(GL_TEXTURE_2D, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, padded);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glRectf(-1, -1, 1, 1);
    glPopMatrix();
    glPushMatrix();
    glTranslatef(1.6f, -0.4f, -5);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glBindTexture(GL_TEXTURE_2D, 2);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, tight);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glRecti(-1, -1, 1, 1);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
    glPopMatrix();
    glDisable(GL_TEXTURE_GEN_S); glDisable(GL_TEXTURE_GEN_T);
  } else if (!strcmp(scene, "far")) {
    /* Identity matrices: a rectangle 10^7 times the clip volume (at 10^8 Mesa's llvmpipe itself
       loses a corner of it), then a triangle with one vertex 10^7
       above it, smooth-shaded -- clipped to the volume, the colours as they are where it crosses. */
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity();
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST);
    glColor3f(0.5f, 0.5f, 0.5f);
    glRecti(-10000000, -10000000, 10000000, 10000000);
    glBegin(GL_TRIANGLES);
    glColor3f(1, 0, 0); glVertex2f(-0.9f, -0.9f);
    glColor3f(0, 1, 0); glVertex2f(0.9f, -0.9f);
    glColor3f(0, 0, 1); glVertex2f(0, 1e7f);
    glEnd();
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "multitex-shadow")) {
    static unsigned char shad[8 * 8 * 2], check[4 * 4 * 3];
    static const unsigned char clip[4] = { 0xff, 0xff, 0x00, 0x00 };
    static GLfloat pos[9 * 7 * 3], uv[9 * 7 * 2], col[9 * 7 * 4];
    static GLushort quads[8 * 6 * 4];
    GLuint tx[3];
    int n = 0;
    for (int j = 0; j < 8; j++) for (int i = 0; i < 8; i++) {
      float dx = i - 3.5f, dy = j - 3.5f, a = 255 - 60 * sqrtf(dx * dx + dy * dy);
      shad[(j * 8 + i) * 2] = 255; shad[(j * 8 + i) * 2 + 1] = (unsigned char)(a < 0 ? 0 : a);
    }
    for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {
      unsigned char *c = check + (j * 4 + i) * 3, on = (i + j) & 1;
      c[0] = on ? 240 : 90; c[1] = on ? 200 : 140; c[2] = on ? 120 : 220;
    }
    for (int j = 0; j < 7; j++) for (int i = 0; i < 9; i++) {
      int k = j * 9 + i;
      pos[3 * k] = i * 40; pos[3 * k + 1] = j * 40; pos[3 * k + 2] = -(i + 2 * j) / 20.0f;   /* z: the height the clip reads */
      uv[2 * k] = i * 0.5f; uv[2 * k + 1] = j * 0.5f;
      col[4 * k] = 0.4f + i * 0.07f; col[4 * k + 1] = 0.9f - j * 0.1f; col[4 * k + 2] = 0.5f; col[4 * k + 3] = 1;
    }
    for (int j = 0; j < 6; j++) for (int i = 0; i < 8; i++) {
      quads[n++] = j * 9 + i; quads[n++] = j * 9 + i + 1; quads[n++] = (j + 1) * 9 + i + 1; quads[n++] = (j + 1) * 9 + i;
    }
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST);
    glGenTextures(3, tx);
    /* Unit 0: the shadow, centred on (160, 120), 100 pixels across. */
    glActiveTextureARB(GL_TEXTURE0); glClientActiveTextureARB(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, tx[0]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_LUMINANCE_ALPHA, 8, 8, 0, GL_LUMINANCE_ALPHA, GL_UNSIGNED_BYTE, shad);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glEnable(GL_TEXTURE_2D);
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_COMBINE);
    glTexEnvi(GL_TEXTURE_ENV, GL_COMBINE_RGB, GL_MODULATE);
    glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE0_RGB, GL_PREVIOUS); glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE1_RGB, GL_TEXTURE);
    glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND0_RGB, GL_SRC_COLOR); glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND1_RGB, GL_ONE_MINUS_SRC_ALPHA);
    glTexEnvi(GL_TEXTURE_ENV, GL_COMBINE_ALPHA, GL_REPLACE);
    glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE0_ALPHA, GL_PREVIOUS); glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND0_ALPHA, GL_SRC_ALPHA);
    glMatrixMode(GL_TEXTURE); glLoadIdentity();
    glTranslatef(0.5f, 0.5f, 0); glScalef(0.01f, 0.01f, 1); glTranslatef(-160, -120, 0);
    glMatrixMode(GL_MODELVIEW);
    glEnableClientState(GL_TEXTURE_COORD_ARRAY); glTexCoordPointer(3, GL_FLOAT, 0, pos);
    /* Unit 1: the clip, its t the vertex's height (r) moved by 0.163 -- the row changes across the screen. */
    glActiveTextureARB(GL_TEXTURE1); glClientActiveTextureARB(GL_TEXTURE1);
    glBindTexture(GL_TEXTURE_2D, tx[1]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_LUMINANCE_ALPHA, 1, 2, 0, GL_LUMINANCE_ALPHA, GL_UNSIGNED_BYTE, clip);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glEnable(GL_TEXTURE_2D);
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_COMBINE);
    glTexEnvi(GL_TEXTURE_ENV, GL_COMBINE_RGB, GL_INTERPOLATE);
    glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE0_RGB, GL_PREVIOUS); glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE1_RGB, GL_PRIMARY_COLOR);
    glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE2_RGB, GL_TEXTURE);
    glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND0_RGB, GL_SRC_COLOR); glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND1_RGB, GL_SRC_COLOR);
    glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND2_RGB, GL_SRC_ALPHA);
    glTexEnvi(GL_TEXTURE_ENV, GL_COMBINE_ALPHA, GL_REPLACE);
    glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE0_ALPHA, GL_PREVIOUS); glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND0_ALPHA, GL_SRC_ALPHA);
    {
      static const GLfloat m[16] = { 0, 0, 0, 0,  0, 0, 0, 0,  0, -1, 0, 0,  0, 0.163f, 0, 1 };   /* t = 0.163 - z, never 0.5 on a vertex */
      glMatrixMode(GL_TEXTURE); glLoadMatrixf(m); glMatrixMode(GL_MODELVIEW);
    }
    glEnableClientState(GL_TEXTURE_COORD_ARRAY); glTexCoordPointer(3, GL_FLOAT, 0, pos);
    /* Unit 2: the surface. */
    glActiveTextureARB(GL_TEXTURE2); glClientActiveTextureARB(GL_TEXTURE2);
    glBindTexture(GL_TEXTURE_2D, tx[2]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 4, 4, 0, GL_RGB, GL_UNSIGNED_BYTE, check);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glEnable(GL_TEXTURE_2D);
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    glEnableClientState(GL_TEXTURE_COORD_ARRAY); glTexCoordPointer(2, GL_FLOAT, 0, uv);
    glEnableClientState(GL_VERTEX_ARRAY); glVertexPointer(3, GL_FLOAT, 0, pos);
    glEnableClientState(GL_COLOR_ARRAY); glColorPointer(4, GL_FLOAT, 0, col);
    glShadeModel(GL_SMOOTH);
    glDrawElements(GL_QUADS, n, GL_UNSIGNED_SHORT, quads);
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_COLOR_ARRAY);
    for (int u = 2; u >= 0; u--) {
      glActiveTextureARB(GL_TEXTURE0 + u); glClientActiveTextureARB(GL_TEXTURE0 + u);
      glDisableClientState(GL_TEXTURE_COORD_ARRAY); glDisable(GL_TEXTURE_2D);
      glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
      glMatrixMode(GL_TEXTURE); glLoadIdentity(); glMatrixMode(GL_MODELVIEW);
    }
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "large-primitive")) {
    /* one lit glBegin of more vertices than a batch of the WebGL path holds (65,536): small triangles over the
       window, then a strip as long, both also through a display list */
    static const GLfloat lpos[4] = { 0.3f, 0.5f, 1, 0 };
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST); glDisable(GL_TEXTURE_2D);
    glEnable(GL_LIGHTING); glEnable(GL_LIGHT0); glLightfv(GL_LIGHT0, GL_POSITION, lpos);
    glEnable(GL_COLOR_MATERIAL); glColorMaterial(GL_FRONT_AND_BACK, GL_AMBIENT_AND_DIFFUSE);
    for (int pass = 0; pass < 2; pass++) {
      if (pass) glNewList(70, GL_COMPILE);
      glPushMatrix(); glTranslatef(0, pass * 120, 0);
      glBegin(GL_TRIANGLES);
      for (int i = 0; i < 24000; i++) {
        int x = i % 160, y = i / 160;
        glColor3f(x / 160.0f, y / 150.0f, pass ? 0.8f : 0.1f); glNormal3f(x / 160.0f - 0.5f, y / 150.0f - 0.5f, 0.7f);
        glVertex2f(x, y * 0.7f); glVertex2f(x + 1, y * 0.7f); glVertex2f(x, y * 0.7f + 0.7f);
      }
      glEnd();
      glBegin(GL_TRIANGLE_STRIP);
      for (int i = 0; i < 70000; i++) {
        int row = i / 700, k = i % 700;
        glColor3f(row / 100.0f, 0.2f, k / 700.0f); glNormal3f(0, row / 100.0f, 0.5f);
        glVertex2f(165 + k * 0.21f, row + (k & 1));
      }
      glEnd();
      glPopMatrix();
      if (pass) { glEndList(); glCallList(70); }
    }
    glDisable(GL_COLOR_MATERIAL); glDisable(GL_LIGHTING); glColor3f(1, 1, 1);
    glMatrixMode(GL_PROJECTION); glPopMatrix(); glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "env-add-blend")) {
    /* GL_ADD and GL_BLEND under each base format: the colour above; below, the alpha, blended over the clear colour.
       The last column is GL_ADD on unit 1 over a modulated unit 0. */
    static const GLenum fmt[6] = { GL_RGB, GL_RGBA, GL_LUMINANCE, GL_LUMINANCE_ALPHA, GL_ALPHA, GL_INTENSITY }, mode[2] = { GL_ADD, GL_BLEND };
    static const GLfloat envColour[4] = { 0.9f, 0.3f, 0.6f, 0.8f };
    unsigned char img[4 * 4 * 4];
    GLuint tx[6];
    for (int i = 0; i < 64; i++) img[i] = (i * 37 + (i >> 2) * 11) & 255;
    glGenTextures(6, tx);
    for (int f = 0; f < 6; f++) {
      glBindTexture(GL_TEXTURE_2D, tx[f]);
      glTexImage2D(GL_TEXTURE_2D, 0, fmt[f], 4, 4, 0, GL_RGBA, GL_UNSIGNED_BYTE, img);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    }
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST); glEnable(GL_TEXTURE_2D);
    glTexEnvfv(GL_TEXTURE_ENV, GL_TEXTURE_ENV_COLOR, envColour);
    glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    glColor4f(0.5f, 0.35f, 0.2f, 0.6f);
    for (int q = 0; q < 28; q++) {
      int col = q % 7, row = q / 7, x = 4 + col * 45, y = 4 + row * 58;
      if (row & 1) glEnable(GL_BLEND); else glDisable(GL_BLEND);
      glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, col == 6 ? GL_MODULATE : mode[row / 2]);
      glBindTexture(GL_TEXTURE_2D, tx[col == 6 ? 0 : col]);
      if (col == 6) {
        glActiveTextureARB(GL_TEXTURE1); glEnable(GL_TEXTURE_2D); glBindTexture(GL_TEXTURE_2D, tx[1]);
        glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, mode[row / 2]);
      }
      glBegin(GL_QUADS);
      for (int k = 0; k < 4; k++) {
        int r = k == 1 || k == 2, u = k >= 2;
        glMultiTexCoord2f(GL_TEXTURE0, r, u); glMultiTexCoord2f(GL_TEXTURE1, u, r);
        glVertex2f(x + 40 * r, y + 52 * u);
      }
      glEnd();
      if (col == 6) { glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE); glDisable(GL_TEXTURE_2D); glActiveTextureARB(GL_TEXTURE0); }
    }
    glDisable(GL_BLEND); glDisable(GL_TEXTURE_2D); glColor3f(1, 1, 1);
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    glMatrixMode(GL_PROJECTION); glPopMatrix(); glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "multitex-four")) {
    /* one quad by each road a vertex takes: immediate unlit, one end behind the eye, arrays, immediate lit, a kept list.
       No bitmap: Mesa gives one its own coordinates instead of the raster position's (GL 1.3, 3.7) on four units */
    static unsigned char img[4][4 * 4 * 3];
    static const GLfloat white[4] = { 1, 1, 1, 1 }, tp[4] = { 0, 0.03f, 0, 0.004f };
    static const GLfloat xy[4][3] = { { 0, 0, 0 }, { 80, 0, 0 }, { 80, 80, 0 }, { 0, 80, 0 } };
    GLfloat uv[4][4][2];
    GLuint tx[4], list;
    int units = 0;
    glGetIntegerv(GL_MAX_TEXTURE_UNITS, &units);
    if (units < 4) return;
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glGenTextures(4, tx);
    for (int u = 0; u < 4; u++) {
      for (int i = 0; i < 16; i++) for (int c = 0; c < 3; c++) img[u][i * 3 + c] = 255 - ((i * (3 + 2 * u) + c * (5 + u)) % 7) * 22;
      for (int k = 0; k < 4; k++) { uv[u][k][0] = (k == 1 || k == 2) * (1 + 0.5f * u); uv[u][k][1] = (k >= 2) * (2 - 0.5f * u); }
      glActiveTextureARB(GL_TEXTURE0 + u); glClientActiveTextureARB(GL_TEXTURE0 + u);
      glBindTexture(GL_TEXTURE_2D, tx[u]);
      glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 4, 4, 0, GL_RGB, GL_UNSIGNED_BYTE, img[u]);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
      glEnable(GL_TEXTURE_2D);
      glTexCoordPointer(2, GL_FLOAT, 0, uv[u]); glEnableClientState(GL_TEXTURE_COORD_ARRAY);
    }
    /* unit 3 under a combiner of its own: the average of what comes in and its texture */
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_COMBINE); glTexEnvi(GL_TEXTURE_ENV, GL_COMBINE_RGB, GL_INTERPOLATE);
    glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE0_RGB, GL_TEXTURE); glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE1_RGB, GL_PREVIOUS); glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE2_RGB, GL_CONSTANT);
    { static const GLfloat half[4] = { 0.5f, 0.5f, 0.5f, 0.5f }; glTexEnvfv(GL_TEXTURE_ENV, GL_TEXTURE_ENV_COLOR, half); }
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix();
    glDisable(GL_DEPTH_TEST);
    glLightfv(GL_LIGHT0, GL_DIFFUSE, white); glNormal3f(0, 0, 1); glColor3f(1, 0.9f, 0.8f);
    list = glGenLists(1);
    glVertexPointer(3, GL_FLOAT, 0, xy); glEnableClientState(GL_VERTEX_ARRAY);
    glNewList(list, GL_COMPILE); glDrawArrays(GL_QUADS, 0, 4); glEndList();
    for (int q = 0; q < 5; q++) {
      int lit = q == 2 || q == 3 || q == 4;
      glLoadIdentity(); glTranslatef(15 + (q % 3) * 100, 20 + (q / 3) * 110, 0);
      if (lit) { glEnable(GL_LIGHTING); glEnable(GL_LIGHT0); }
      if (q == 1) {
        glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-1, 1, -0.75, 0.75, 1, 20); glMatrixMode(GL_MODELVIEW); glLoadIdentity();
      }
      if (q == 2) glDrawArrays(GL_QUADS, 0, 4);
      else if (q == 4) for (int n = 0; n < 6; n++) glCallList(list);
      else {
        if (q == 3) {   /* unit 3's t generated, its s as given */
          glTexGeni(GL_T, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR); glTexGenfv(GL_T, GL_OBJECT_PLANE, tp); glEnable(GL_TEXTURE_GEN_T);
        }
        glBegin(GL_QUADS);
        for (int k = 0; k < 4; k++) {
          for (int u = 0; u < 4; u++) glMultiTexCoord2fv(GL_TEXTURE0 + u, uv[u][k]);
          if (q == 1) glVertex3f((k == 1 || k == 2) ? 0.55f : -0.1f, k >= 2 ? 0.7f : -0.7f, k >= 2 ? -4 : 0.5f); else glVertex3fv(xy[k]);
        }
        glEnd();
        glDisable(GL_TEXTURE_GEN_T);
      }
      if (q == 1) { glMatrixMode(GL_PROJECTION); glPopMatrix(); glMatrixMode(GL_MODELVIEW); }
      if (lit) { glDisable(GL_LIGHTING); glDisable(GL_LIGHT0); }
    }
    glDeleteLists(list, 1); glDisableClientState(GL_VERTEX_ARRAY);
    for (int u = 3; u >= 0; u--) {
      glActiveTextureARB(GL_TEXTURE0 + u); glClientActiveTextureARB(GL_TEXTURE0 + u);
      glDisableClientState(GL_TEXTURE_COORD_ARRAY); glDisable(GL_TEXTURE_2D); glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    }
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "texgen-projective")) {
    /* a blend light as Doom 3 draws one (RB_BlendLight): a floor of two triangles, then a projected image
       on unit 0 by generated s, t and q, its falloff on unit 1 by generated s, multiplied into the floor */
    static unsigned char proj[8][8][3], fall[8][3];
    static const GLfloat floor[4][3] = { { -4, -1, -1.5f }, { 4, -1, -1.5f }, { 4, -1, -14 }, { -4, -1, -14 } };
    static const GLushort tris[6] = { 0, 1, 2, 0, 2, 3 };
    static const GLfloat ps[4] = { 0.5f, 0, -0.18f, 0 }, pt[4] = { 0, 0, -0.23f, -0.6f }, pq[4] = { 0, 0, -0.25f, 0 }, pf[4] = { 0, 0, -0.08f, 0 };
    GLuint tx[2];
    for (int j = 0; j < 8; j++) for (int i = 0; i < 8; i++) {
      int on = (i + j) & 1, edge = !i || !j || i == 7 || j == 7;
      proj[j][i][0] = edge ? 0 : on ? 255 : 120; proj[j][i][1] = edge ? 0 : on ? 160 : 230; proj[j][i][2] = edge ? 0 : on ? 60 : 255;
    }
    for (int i = 0; i < 8; i++) fall[i][0] = fall[i][1] = fall[i][2] = (unsigned char)(255 - i * 32);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glGenTextures(2, tx);
    glBindTexture(GL_TEXTURE_2D, tx[0]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 8, 8, 0, GL_RGB, GL_UNSIGNED_BYTE, proj);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glBindTexture(GL_TEXTURE_2D, tx[1]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 8, 1, 0, GL_RGB, GL_UNSIGNED_BYTE, fall);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-0.5, 0.5, -0.75, 0.75, 1, 50);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST);
    glEnableClientState(GL_VERTEX_ARRAY); glVertexPointer(3, GL_FLOAT, 0, floor);
    for (int half = 0; half < 2; half++) {
      glViewport(half * 160, 0, 160, 240);
      glMatrixMode(GL_MODELVIEW); glLoadIdentity(); glRotatef(half ? -12.0f : 8.0f, 0, 1, 0);
      /* the floor */
      glDisable(GL_BLEND); glColor3f(0.9f, 0.85f, 0.8f);
      glDrawElements(GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, tris);
      /* the light: object planes on the left, eye planes (given under this modelview) on the right */
      GLenum mode = half ? GL_EYE_LINEAR : GL_OBJECT_LINEAR, plane = half ? GL_EYE_PLANE : GL_OBJECT_PLANE;
      glEnable(GL_BLEND); glBlendFunc(GL_DST_COLOR, GL_ZERO);
      glActiveTextureARB(GL_TEXTURE1_ARB); glEnable(GL_TEXTURE_2D); glBindTexture(GL_TEXTURE_2D, tx[1]);
      glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
      glTexGeni(GL_S, GL_TEXTURE_GEN_MODE, mode); glTexGenfv(GL_S, plane, pf); glEnable(GL_TEXTURE_GEN_S);
      glMultiTexCoord2f(GL_TEXTURE1, 0, 0.5f);
      glActiveTextureARB(GL_TEXTURE0_ARB); glEnable(GL_TEXTURE_2D); glBindTexture(GL_TEXTURE_2D, tx[0]);
      glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
      glTexGeni(GL_S, GL_TEXTURE_GEN_MODE, mode); glTexGeni(GL_T, GL_TEXTURE_GEN_MODE, mode); glTexGeni(GL_Q, GL_TEXTURE_GEN_MODE, mode);
      glTexGenfv(GL_S, plane, ps); glTexGenfv(GL_T, plane, pt); glTexGenfv(GL_Q, plane, pq);
      glEnable(GL_TEXTURE_GEN_S); glEnable(GL_TEXTURE_GEN_T); glEnable(GL_TEXTURE_GEN_Q);
      glColor3f(1, 1, 1);
      glDrawElements(GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, tris);
      glDisable(GL_TEXTURE_GEN_S); glDisable(GL_TEXTURE_GEN_T); glDisable(GL_TEXTURE_GEN_Q); glDisable(GL_TEXTURE_2D);
      glActiveTextureARB(GL_TEXTURE1_ARB); glDisable(GL_TEXTURE_GEN_S); glDisable(GL_TEXTURE_2D);
      glActiveTextureARB(GL_TEXTURE0_ARB);
    }
    glDisableClientState(GL_VERTEX_ARRAY); glDisable(GL_BLEND);
    glViewport(0, 0, 320, 240);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "fog-pass")) {
    /* a fog light as Doom 3 draws one (RB_FogPass): a floor laid in depth, then drawn again with GL_EQUAL,
       blended by the alpha of two generated lookups -- the distance image on unit 0, the entry image on
       unit 1 -- in the fog's colour; vertices interleaved as idDrawVert (60 bytes) */
    static unsigned char fogImg[32][32][4], enterImg[16][16][4];
    static struct { float xyz[3], st[2], normal[3], tangents[6]; unsigned char color[4]; } vert[4];
    static const float corner[4][3] = { { -300, -40, -100 }, { 300, -40, -100 }, { 300, -40, -1400 }, { -300, -40, -1400 } };
    static const GLushort tris[6] = { 0, 1, 2, 0, 2, 3 };
    static const GLfloat s0[4] = { 0, 0, -0.0004f, 0.5f }, t0[4] = { 0, 0, 0, 0.5f }, s1[4] = { 0, 0, 0, 0.75f }, t1[4] = { 0, 0.001f, 0, -0.2f };
    static const char *vp = "!!ARBvp1.0\nOPTION ARB_position_invariant;\nMOV result.color, vertex.color;\nEND\n";
    GLuint tx[2], prog;
    /* Doom 3 loads its programs at start: the fixed function is then drawn as a program would be */
    arbProcs();
    glGenProgramsARB(1, &prog); glBindProgramARB(GL_VERTEX_PROGRAM_ARB, prog);
    glProgramStringARB(GL_VERTEX_PROGRAM_ARB, GL_PROGRAM_FORMAT_ASCII_ARB, (GLsizei)strlen(vp), vp);
    for (int y = 0; y < 32; y++) for (int x = 0; x < 32; x++) {
      float d = sqrtf((float)((x - 16) * (x - 16) + (y - 16) * (y - 16))) / 15;
      int b = d >= 1 ? 255 : (int)(d * 255);
      fogImg[y][x][0] = fogImg[y][x][1] = fogImg[y][x][2] = 255; fogImg[y][x][3] = (unsigned char)b;
    }
    for (int y = 0; y < 16; y++) for (int x = 0; x < 16; x++) {
      enterImg[y][x][0] = enterImg[y][x][1] = enterImg[y][x][2] = 255; enterImg[y][x][3] = (unsigned char)(x < 8 ? 255 : 255 - (x - 8) * 30);
    }
    for (int i = 0; i < 4; i++) { memset(&vert[i], 0, sizeof vert[i]); memcpy(vert[i].xyz, corner[i], sizeof corner[i]); vert[i].color[0] = 255; }
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glGenTextures(2, tx);
    glBindTexture(GL_TEXTURE_2D, tx[0]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 32, 32, 0, GL_RGBA, GL_UNSIGNED_BYTE, fogImg);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glBindTexture(GL_TEXTURE_2D, tx[1]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 16, 16, 0, GL_RGBA, GL_UNSIGNED_BYTE, enterImg);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glBindTexture(GL_TEXTURE_2D, 0);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-4, 4, -3, 3, 8, 3000);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity(); glRotatef(4, 0, 0, 1);
    glEnable(GL_DEPTH_TEST); glDepthFunc(GL_LEQUAL); glDepthMask(GL_TRUE); glClear(GL_DEPTH_BUFFER_BIT);
    glEnableClientState(GL_VERTEX_ARRAY); glVertexPointer(3, GL_FLOAT, sizeof vert[0], vert[0].xyz);
    /* the floor */
    glColor3f(0.6f, 0.65f, 0.7f);
    glDrawElements(GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, tris);
    /* the fog */
    glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA); glDepthFunc(GL_EQUAL); glDepthMask(GL_FALSE);
    glColor3f(0.8f, 0.25f, 0);
    glActiveTextureARB(GL_TEXTURE0_ARB); glClientActiveTextureARB(GL_TEXTURE0_ARB);
    glEnable(GL_TEXTURE_2D); glBindTexture(GL_TEXTURE_2D, tx[0]); glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    glDisableClientState(GL_TEXTURE_COORD_ARRAY);
    glTexGeni(GL_S, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR); glTexGeni(GL_T, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR);
    glEnable(GL_TEXTURE_GEN_S); glEnable(GL_TEXTURE_GEN_T);
    glTexCoord2f(0.5f, 0.5f);
    glActiveTextureARB(GL_TEXTURE1_ARB); glClientActiveTextureARB(GL_TEXTURE1_ARB);
    glEnable(GL_TEXTURE_2D); glBindTexture(GL_TEXTURE_2D, tx[1]); glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    glDisableClientState(GL_TEXTURE_COORD_ARRAY);
    glTexGeni(GL_S, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR); glTexGeni(GL_T, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR);
    glEnable(GL_TEXTURE_GEN_S); glEnable(GL_TEXTURE_GEN_T);
    glTexCoord2f(0.6f, 0.5f);
    glActiveTextureARB(GL_TEXTURE0_ARB); glTexGenfv(GL_S, GL_OBJECT_PLANE, s0); glTexGenfv(GL_T, GL_OBJECT_PLANE, t0);
    glActiveTextureARB(GL_TEXTURE1_ARB); glTexGenfv(GL_T, GL_OBJECT_PLANE, t1); glTexGenfv(GL_S, GL_OBJECT_PLANE, s1);
    glDrawElements(GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, tris);
    glDisable(GL_TEXTURE_GEN_S); glDisable(GL_TEXTURE_GEN_T); glDisable(GL_TEXTURE_2D);
    glActiveTextureARB(GL_TEXTURE0_ARB); glClientActiveTextureARB(GL_TEXTURE0_ARB);
    glDisable(GL_TEXTURE_GEN_S); glDisable(GL_TEXTURE_GEN_T); glDisable(GL_TEXTURE_2D);
    glDisableClientState(GL_VERTEX_ARRAY);
    glDisable(GL_BLEND); glDepthFunc(GL_LESS); glDepthMask(GL_TRUE); glDisable(GL_DEPTH_TEST);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "cube-fixed")) {
    /* a sky as Doom 3 draws one: a box around the eye, its coordinates the directions to its corners,
       GL_TEXTURE_CUBE_MAP enabled over GL_TEXTURE_2D, no program */
    static const unsigned char faces[6][2 * 2 * 3] = {
      { 255,40,40, 200,0,0, 150,0,60, 100,30,0 }, { 0,255,255, 0,200,160, 40,150,150, 0,100,120 },
      { 60,255,0, 0,200,40, 0,150,0, 30,100,0 }, { 255,0,255, 200,60,200, 150,0,150, 100,0,140 },
      { 0,0,255, 40,0,200, 0,60,150, 0,0,100 }, { 255,255,0, 200,200,60, 150,150,0, 120,100,0 } };
    static const unsigned char checker[2 * 2 * 3] = { 255,255,255, 0,0,0, 0,0,0, 255,255,255 };
    static GLfloat box[24][3];
    static const signed char corner[6][4][3] = {
      { {1,-1,-1}, {1,1,-1}, {1,1,1}, {1,-1,1} }, { {-1,-1,1}, {-1,1,1}, {-1,1,-1}, {-1,-1,-1} },
      { {-1,1,-1}, {-1,1,1}, {1,1,1}, {1,1,-1} }, { {-1,-1,1}, {-1,-1,-1}, {1,-1,-1}, {1,-1,1} },
      { {-1,-1,1}, {1,-1,1}, {1,1,1}, {-1,1,1} }, { {1,-1,-1}, {-1,-1,-1}, {-1,1,-1}, {1,1,-1} } };
    GLuint tx[2];
    for (int f = 0; f < 6; f++) for (int v = 0; v < 4; v++) for (int c = 0; c < 3; c++) box[f * 4 + v][c] = 10.0f * corner[f][v][c];
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glGenTextures(2, tx);
    glBindTexture(GL_TEXTURE_2D, tx[1]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, checker);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glBindTexture(GL_TEXTURE_CUBE_MAP_ARB, tx[0]);
    for (int f = 0; f < 6; f++) glTexImage2D(GL_TEXTURE_CUBE_MAP_POSITIVE_X_ARB + f, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, faces[f]);
    glTexParameteri(GL_TEXTURE_CUBE_MAP_ARB, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_CUBE_MAP_ARB, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_CUBE_MAP_ARB, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_CUBE_MAP_ARB, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-0.5, 0.5, -0.375, 0.375, 0.5, 100.0);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST);
    /* the 2D texture stays enabled: the cube map outranks it */
    glEnable(GL_TEXTURE_2D); glEnable(GL_TEXTURE_CUBE_MAP_ARB);
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_TEXTURE_COORD_ARRAY);
    glVertexPointer(3, GL_FLOAT, 0, box); glTexCoordPointer(3, GL_FLOAT, 0, box);
    /* left half: the box seen up and to the right, by arrays; the coordinates turned by the texture matrix */
    glViewport(0, 0, 160, 240);
    glRotatef(-25.0f, 1, 0, 0); glRotatef(35.0f, 0, 1, 0);
    glMatrixMode(GL_TEXTURE); glLoadIdentity(); glRotatef(20.0f, 0, 0, 1);
    glColor3ub(255, 255, 255);
    glDrawArrays(GL_QUADS, 0, 24);
    glMatrixMode(GL_TEXTURE); glLoadIdentity();
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_TEXTURE_COORD_ARRAY);
    /* right half: down and to the left, in immediate mode, tinted by the primary colour */
    glViewport(160, 0, 160, 240);
    glMatrixMode(GL_MODELVIEW); glLoadIdentity();
    glRotatef(30.0f, 1, 0, 0); glRotatef(-120.0f, 0, 1, 0);
    glColor3ub(255, 200, 160);
    glBegin(GL_QUADS);
    for (int i = 0; i < 24; i++) { glTexCoord3fv(box[i]); glVertex3fv(box[i]); }
    glEnd();
    glDisable(GL_TEXTURE_CUBE_MAP_ARB); glDisable(GL_TEXTURE_2D);
    glViewport(0, 0, 320, 240);
    glDeleteTextures(2, tx);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "arb-vbo")) {
    static const char *vp =
      "!!ARBvp1.0\n"
      "OPTION ARB_position_invariant;\n"
      "MOV result.color, vertex.color;\n"
      "END\n";
    static const char *fp =
      "!!ARBfp1.0\n"
      "MOV result.color, fragment.color;\n"
      "END\n";
    static GLfloat col[17 * 17][4];
    GLuint b[2], prog[2];
    arbProcs();
    dome();
    for (int i = 0; i < 17 * 17; i++) { col[i][0] = (i % 17) / 16.0f; col[i][1] = (i / 17) / 16.0f; col[i][2] = 0.5f; col[i][3] = 1; }
    glGenProgramsARB(2, prog);
    glBindProgramARB(GL_VERTEX_PROGRAM_ARB, prog[0]);
    glProgramStringARB(GL_VERTEX_PROGRAM_ARB, GL_PROGRAM_FORMAT_ASCII_ARB, (GLsizei)strlen(vp), vp);
    glBindProgramARB(GL_FRAGMENT_PROGRAM_ARB, prog[1]);
    glProgramStringARB(GL_FRAGMENT_PROGRAM_ARB, GL_PROGRAM_FORMAT_ASCII_ARB, (GLsizei)strlen(fp), fp);
    glGenBuffersARB(2, b);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, b[0]);
    glBufferDataARB(GL_ARRAY_BUFFER_ARB, 64 + sizeof domeV, NULL, GL_STATIC_DRAW_ARB);
    glBufferSubDataARB(GL_ARRAY_BUFFER_ARB, 64, sizeof domeV, domeV);
    glVertexPointer(3, GL_FLOAT, 0, (const void *)64);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, b[1]);
    glBufferDataARB(GL_ARRAY_BUFFER_ARB, sizeof col, col, GL_STATIC_DRAW_ARB);
    glColorPointer(4, GL_FLOAT, 0, 0);
    glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY);
    glEnable(GL_VERTEX_PROGRAM_ARB); glEnable(GL_FRAGMENT_PROGRAM_ARB);
    glPushMatrix();
    glTranslatef(0, 0, -4); glRotatef(-40, 1, 0, 0);
    /* the first half of the triangles; then the last eight rows white (what the second half reads), from
       the buffer still bound */
    glDrawElements(GL_TRIANGLES, 16 * 16 * 3, GL_UNSIGNED_INT, domeI);
    for (int i = 17 * 9; i < 17 * 17; i++) { col[i][0] = 1; col[i][1] = 1; col[i][2] = 1; }
    glBufferSubDataARB(GL_ARRAY_BUFFER_ARB, 17 * 9 * 4 * sizeof (GLfloat), 17 * 8 * 4 * sizeof (GLfloat), col[17 * 9]);
    glDrawElements(GL_TRIANGLES, 16 * 16 * 3, GL_UNSIGNED_INT, domeI + 16 * 16 * 3);
    /* new storage, every colour blue-green, and the dome again in front, a third of its size */
    for (int i = 0; i < 17 * 17; i++) { col[i][0] = 0.1f; col[i][1] = 0.8f; col[i][2] = 0.6f; }
    glBufferDataARB(GL_ARRAY_BUFFER_ARB, sizeof col, col, GL_STATIC_DRAW_ARB);
    glTranslatef(0, -0.3f, 1.5f); glScalef(0.33f, 0.33f, 0.33f);
    glDrawElements(GL_TRIANGLES, 16 * 16 * 6, GL_UNSIGNED_INT, domeI);
    /* the colour array off: the current colour, orange, for the small dome again to the left */
    glDisableClientState(GL_COLOR_ARRAY);
    glColor3f(1, 0.5f, 0);
    glTranslatef(-3.5f, 0, 0);
    glDrawElements(GL_TRIANGLES, 16 * 16 * 6, GL_UNSIGNED_INT, domeI);
    glPopMatrix();
    glDisable(GL_VERTEX_PROGRAM_ARB); glDisable(GL_FRAGMENT_PROGRAM_ARB);
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_COLOR_ARRAY);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, 0);
    glDeleteBuffersARB(2, b);
  } else if (!strcmp(scene, "ffp-vbo")) {
    /* arb-vbo's draws without the programs: the fixed function's arrays in the same buffers */
    static GLfloat col[17 * 17][4];
    GLuint b[2];
    dome();
    for (int i = 0; i < 17 * 17; i++) { col[i][0] = (i % 17) / 16.0f; col[i][1] = (i / 17) / 16.0f; col[i][2] = 0.5f; col[i][3] = 1; }
    glGenBuffersARB(2, b);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, b[0]);
    glBufferDataARB(GL_ARRAY_BUFFER_ARB, 64 + sizeof domeV, NULL, GL_STATIC_DRAW_ARB);
    glBufferSubDataARB(GL_ARRAY_BUFFER_ARB, 64, sizeof domeV, domeV);
    glVertexPointer(3, GL_FLOAT, 0, (const void *)64);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, b[1]);
    glBufferDataARB(GL_ARRAY_BUFFER_ARB, sizeof col, col, GL_STATIC_DRAW_ARB);
    glColorPointer(4, GL_FLOAT, 0, 0);
    glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY);
    glPushMatrix();
    glTranslatef(0, 0, -4); glRotatef(-40, 1, 0, 0);
    glDrawElements(GL_TRIANGLES, 16 * 16 * 3, GL_UNSIGNED_INT, domeI);
    for (int i = 17 * 9; i < 17 * 17; i++) { col[i][0] = 1; col[i][1] = 1; col[i][2] = 1; }
    glBufferSubDataARB(GL_ARRAY_BUFFER_ARB, 17 * 9 * 4 * sizeof (GLfloat), 17 * 8 * 4 * sizeof (GLfloat), col[17 * 9]);
    glDrawElements(GL_TRIANGLES, 16 * 16 * 3, GL_UNSIGNED_INT, domeI + 16 * 16 * 3);
    for (int i = 0; i < 17 * 17; i++) { col[i][0] = 0.1f; col[i][1] = 0.8f; col[i][2] = 0.6f; }
    glBufferDataARB(GL_ARRAY_BUFFER_ARB, sizeof col, col, GL_STATIC_DRAW_ARB);
    glTranslatef(0, -0.3f, 1.5f); glScalef(0.33f, 0.33f, 0.33f);
    glDrawElements(GL_TRIANGLES, 16 * 16 * 6, GL_UNSIGNED_INT, domeI);
    glPopMatrix();
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_COLOR_ARRAY);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, 0);
    glDeleteBuffersARB(2, b);
  } else if (!strcmp(scene, "arb-depth-texture")) {
    static const char *fp =
      "!!ARBfp1.0\n"
      "TEMP d;\n"
      "TXP d, fragment.texcoord[0], texture[0], 2D;\n"
      "MAD d, d, 100.0, -50.0;\n"
      "MOV result.color, d;\n"
      "END\n";
    static GLfloat df[32 * 32];
    GLuint prog;
    arbProcs();
    for (int j = 0; j < 32; j++) for (int i = 0; i < 32; i++) df[j * 32 + i] = 0.5f + 0.01f * (i + j) / 62;
    glGenProgramsARB(1, &prog);
    glBindProgramARB(GL_FRAGMENT_PROGRAM_ARB, prog);
    glProgramStringARB(GL_FRAGMENT_PROGRAM_ARB, GL_PROGRAM_FORMAT_ASCII_ARB, (GLsizei)strlen(fp), fp);
    glBindTexture(GL_TEXTURE_2D, 20);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexImage2D(GL_TEXTURE_2D, 0, 0x81A6, 32, 32, 0, GL_DEPTH_COMPONENT, GL_FLOAT, df);
#ifdef __PRISM__
    /* ARB_fragment_program: "it is as if TEXTURE_COMPARE_MODE_ARB is NONE". Mesa 22 samples 0 instead, so its
       picture is made with NONE itself */
    glTexParameteri(GL_TEXTURE_2D, 0x884C, 0x884E);
#endif
    glDisable(GL_DEPTH_TEST);
    glEnable(GL_TEXTURE_2D); glEnable(GL_FRAGMENT_PROGRAM_ARB);
    glBegin(GL_QUADS);
    glTexCoord4f(0, 0, 0.1f, 1); glVertex3f(-1.5f, -1.5f, -3); glTexCoord4f(2, 0, 0.9f, 2); glVertex3f(1.5f, -1.5f, -3);
    glTexCoord4f(2, 2, 0.9f, 2); glVertex3f(1.5f, 1.5f, -3); glTexCoord4f(0, 1, 0.1f, 1); glVertex3f(-1.5f, 1.5f, -3);
    glEnd();
    glDisable(GL_FRAGMENT_PROGRAM_ARB); glDisable(GL_TEXTURE_2D);
  } else if (!strcmp(scene, "arb-depth-equal")) {
    /* Doom 3's two passes: the depth laid by the fixed function, then light drawn by a position-invariant
       vertex program with GL_EQUAL -- every pixel the first pass covered must pass the second */
    static const char *vp =
      "!!ARBvp1.0\n"
      "OPTION ARB_position_invariant;\n"
      "MOV result.color, vertex.color;\n"
      "END\n";
    static const char *fp =
      "!!ARBfp1.0\n"
      "MOV result.color, fragment.color;\n"
      "END\n";
    enum { BIG = 21, SMALL = 5 };
    static GLfloat big[BIG * BIG][3], small[SMALL * SMALL][3];
    static GLushort bigIdx[(BIG - 1) * (BIG - 1) * 6], smallIdx[(SMALL - 1) * (SMALL - 1) * 6];
    GLuint prog[2];
    int nb = 0, ns = 0;
    arbProcs();
    for (int j = 0; j < BIG; j++) for (int i = 0; i < BIG; i++) {
      big[j * BIG + i][0] = -3.1f + i * 0.31f; big[j * BIG + i][1] = -2.3f + j * 0.23f;
      big[j * BIG + i][2] = 0.4f * (float)((i * 7 + j * 3) % 5) / 5.0f;
    }
    for (int j = 0; j < SMALL; j++) for (int i = 0; i < SMALL; i++) {
      small[j * SMALL + i][0] = -0.9f + i * 0.47f; small[j * SMALL + i][1] = -0.7f + j * 0.37f; small[j * SMALL + i][2] = 0.9f + 0.05f * (i ^ j);
    }
    for (int j = 0; j + 1 < BIG; j++) for (int i = 0; i + 1 < BIG; i++) {
      GLushort a = j * BIG + i;
      bigIdx[nb++] = a; bigIdx[nb++] = a + 1; bigIdx[nb++] = a + BIG + 1; bigIdx[nb++] = a; bigIdx[nb++] = a + BIG + 1; bigIdx[nb++] = a + BIG;
    }
    for (int j = 0; j + 1 < SMALL; j++) for (int i = 0; i + 1 < SMALL; i++) {
      GLushort a = j * SMALL + i;
      smallIdx[ns++] = a; smallIdx[ns++] = a + 1; smallIdx[ns++] = a + SMALL + 1; smallIdx[ns++] = a; smallIdx[ns++] = a + SMALL + 1; smallIdx[ns++] = a + SMALL;
    }
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-0.37, 0.41, -0.29, 0.31, 0.7, 37.0);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glTranslatef(0.13f, -0.07f, -5.3f); glRotatef(-31.7f, 1, 0.2f, 0); glRotatef(17.3f, 0, 0.3f, 1);
    /* the programs loaded first, as Doom 3 loads its own at start-up (draw_arb2.cpp R_ReloadARBPrograms_f) */
    glGenProgramsARB(2, prog);
    glBindProgramARB(GL_VERTEX_PROGRAM_ARB, prog[0]);
    glProgramStringARB(GL_VERTEX_PROGRAM_ARB, GL_PROGRAM_FORMAT_ASCII_ARB, (GLsizei)strlen(vp), vp);
    glBindProgramARB(GL_FRAGMENT_PROGRAM_ARB, prog[1]);
    glProgramStringARB(GL_FRAGMENT_PROGRAM_ARB, GL_PROGRAM_FORMAT_ASCII_ARB, (GLsizei)strlen(fp), fp);
    glEnable(GL_DEPTH_TEST); glDepthFunc(GL_LESS); glDepthMask(GL_TRUE);
    glClear(GL_DEPTH_BUFFER_BIT);
    glEnableClientState(GL_VERTEX_ARRAY);
    /* pass 1: depth, in a dark grey, by the fixed function */
    glColor3ub(40, 40, 40);
    glVertexPointer(3, GL_FLOAT, 0, big); glDrawElements(GL_TRIANGLES, nb, GL_UNSIGNED_SHORT, bigIdx);
    glVertexPointer(3, GL_FLOAT, 0, small); glDrawElements(GL_TRIANGLES, ns, GL_UNSIGNED_SHORT, smallIdx);
    /* pass 2: the same surfaces, GL_EQUAL, by the programs */
    glEnable(GL_VERTEX_PROGRAM_ARB); glEnable(GL_FRAGMENT_PROGRAM_ARB);
    glDepthFunc(GL_EQUAL); glDepthMask(GL_FALSE);
    glColor3ub(250, 210, 40);
    glVertexPointer(3, GL_FLOAT, 0, big); glDrawElements(GL_TRIANGLES, nb, GL_UNSIGNED_SHORT, bigIdx);
    glColor3ub(60, 200, 250);
    glVertexPointer(3, GL_FLOAT, 0, small); glDrawElements(GL_TRIANGLES, ns, GL_UNSIGNED_SHORT, smallIdx);
    glDisable(GL_VERTEX_PROGRAM_ARB); glDisable(GL_FRAGMENT_PROGRAM_ARB);
    glDisableClientState(GL_VERTEX_ARRAY);
    glDepthFunc(GL_LESS); glDepthMask(GL_TRUE); glDisable(GL_DEPTH_TEST);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "arb-programs")) {
    static const char *vpInvariant =
      "!!ARBvp1.0\n"
      "OPTION ARB_position_invariant;\n"
      "PARAM scale = program.env[0];\n"
      "PARAM bias = program.local[0];\n"
      "TEMP r;\n"
      "MUL r, vertex.attrib[8], scale;\n"
      "ADD result.texcoord[1], r, bias;\n"
      "MOV result.texcoord[0], vertex.attrib[9];\n"
      "MOV result.texcoord[2], vertex.attrib[10];\n"
      "MOV result.color, vertex.color;\n"
      "END\n";
    static const char *vpTransform =
      "!!ARBvp1.0\n"
      "PARAM mvp[4] = { state.matrix.mvp };\n"
      "DP4 result.position.x, vertex.position, mvp[0];\n"
      "DP4 result.position.y, vertex.position, mvp[1];\n"
      "DP4 result.position.z, vertex.position, mvp[2];\n"
      "DP4 result.position.w, vertex.position, mvp[3];\n"
      "MOV result.texcoord[0], vertex.attrib[9];\n"
      "MAD result.texcoord[1], vertex.attrib[8], program.env[0], program.local[0];\n"
      "MOV result.texcoord[2], vertex.attrib[10];\n"
      "SWZ result.color, vertex.color, z, y, x, 1;\n"
      "END\n";
    static const char *fp =
      "!!ARBfp1.0\n"
      "TEMP c, t, s, k;\n"
      "TEX c, fragment.texcoord[0], texture[0], CUBE;\n"
      "TEX t, fragment.texcoord[1], texture[1], 2D;\n"
      "TXP s, fragment.texcoord[2], texture[1], 2D;\n"
      "SUB k, fragment.color.x, 0.15;\n"
      "KIL k.x;\n"
      "LRP c, t.x, c, s;\n"
      "DP3 k, fragment.color, fragment.color;\n"
      "RSQ k, k.x;\n"
      "MUL_SAT k, k, 0.5;\n"
      "CMP c.z, -fragment.color.y, c.z, k.x;\n"
      "POW t.y, t.y, {2.5}.x;\n"
      "EX2 s.x, fragment.color.z;\n"
      "LG2 s.y, s.x;\n"
      "MAD result.color, c, fragment.color, t.y;\n"
      "MOV result.color.w, s.y;\n"
      "END\n";
    static const unsigned char faces[6][2 * 2 * 3] = {
      { 255,0,0, 200,0,0, 150,0,0, 100,0,0 }, { 0,255,255, 0,200,200, 0,150,150, 0,100,100 },
      { 0,255,0, 0,200,0, 0,150,0, 0,100,0 }, { 255,0,255, 200,0,200, 150,0,150, 100,0,100 },
      { 0,0,255, 0,0,200, 0,0,150, 0,0,100 }, { 255,255,0, 200,200,0, 150,150,0, 100,100,0 } };
    static const unsigned char checker4[4 * 4 * 3] = {
      255,255,255, 30,30,30, 255,255,255, 30,30,30,  30,30,30, 200,120,40, 30,30,30, 200,120,40,
      255,255,255, 30,30,30, 255,255,255, 30,30,30,  30,30,30, 200,120,40, 30,30,30, 200,120,40 };
    static const GLfloat env0[4] = { 2, 2, 1, 1 }, local0[4] = { 0.25f, -0.5f, 0, 0 };
    static const GLushort quad[6] = { 0, 1, 2, 0, 2, 3 };
    GLfloat pos[4][4], uv[4][4], dir[4][4], proj[4][4];
    GLubyte col[4][4] = { { 255, 40, 40, 255 }, { 40, 255, 60, 255 }, { 60, 80, 255, 255 }, { 20, 255, 255, 128 } };
    GLuint tx[2], prog[3];
    arbProcs();
    /* a program the driver refuses draws nothing: say which, and where */
#define LOAD(target, text) do { GLint at; glProgramStringARB(target, GL_PROGRAM_FORMAT_ASCII_ARB, (GLsizei)strlen(text), text); \
      glGetIntegerv(GL_PROGRAM_ERROR_POSITION_ARB, &at); \
      if (at != -1) fprintf(stderr, "arb-programs: refused at %d: %s\n", at, (const char *)glGetString(GL_PROGRAM_ERROR_STRING_ARB)); } while (0)
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glGenTextures(2, tx);
    glActiveTextureARB(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_CUBE_MAP_ARB, tx[0]);
    for (int f = 0; f < 6; f++) glTexImage2D(GL_TEXTURE_CUBE_MAP_POSITIVE_X_ARB + f, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, faces[f]);
    glTexParameteri(GL_TEXTURE_CUBE_MAP_ARB, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_CUBE_MAP_ARB, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_CUBE_MAP_ARB, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_CUBE_MAP_ARB, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    /* enabled, as Doom 3 leaves its normalisation cube map: under a fragment program it is the program's */
    glEnable(GL_TEXTURE_CUBE_MAP_ARB);
    glActiveTextureARB(GL_TEXTURE1);
    glBindTexture(GL_TEXTURE_2D, tx[1]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 4, 4, 0, GL_RGB, GL_UNSIGNED_BYTE, checker4);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glActiveTextureARB(GL_TEXTURE0);
    glGenProgramsARB(3, prog);
    glBindProgramARB(GL_VERTEX_PROGRAM_ARB, prog[0]);
    LOAD(GL_VERTEX_PROGRAM_ARB, vpInvariant);
    glProgramLocalParameter4fvARB(GL_VERTEX_PROGRAM_ARB, 0, local0);
    glBindProgramARB(GL_VERTEX_PROGRAM_ARB, prog[1]);
    LOAD(GL_VERTEX_PROGRAM_ARB, vpTransform);
    glProgramLocalParameter4fvARB(GL_VERTEX_PROGRAM_ARB, 0, local0);
    glBindProgramARB(GL_FRAGMENT_PROGRAM_ARB, prog[2]);
    LOAD(GL_FRAGMENT_PROGRAM_ARB, fp);
    glProgramEnvParameter4fvARB(GL_VERTEX_PROGRAM_ARB, 0, env0);
    glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY);
    glVertexPointer(4, GL_FLOAT, 0, pos); glColorPointer(4, GL_UNSIGNED_BYTE, 0, col);
    glVertexAttribPointerARB(8, 4, GL_FLOAT, GL_FALSE, 0, uv); glEnableVertexAttribArrayARB(8);
    glVertexAttribPointerARB(9, 4, GL_FLOAT, GL_FALSE, 0, dir); glEnableVertexAttribArrayARB(9);
    glVertexAttribPointerARB(10, 4, GL_FLOAT, GL_FALSE, 0, proj); glEnableVertexAttribArrayARB(10);
    glEnable(GL_VERTEX_PROGRAM_ARB); glEnable(GL_FRAGMENT_PROGRAM_ARB);
    for (int pass = 0; pass < 3; pass++) {
      /* the quad's corners: x0..x1 by y0..y1; u, v across it; a cube direction sweeping five faces; a
         projective coordinate whose w grows from 1 to 2 */
      float x0 = pass == 0 ? 10 : pass == 1 ? 170 : 10, x1 = pass == 2 ? 310 : x0 + 140, y0 = pass == 2 ? 10 : 60, y1 = pass == 2 ? 50 : 220;
      for (int i = 0; i < 4; i++) {
        float u = i == 1 || i == 2, v = i >= 2, w = 1 + u;
        pos[i][0] = u ? x1 : x0; pos[i][1] = v ? y1 : y0; pos[i][2] = 0; pos[i][3] = 1;
        uv[i][0] = u; uv[i][1] = v; uv[i][2] = 0; uv[i][3] = 1;
        dir[i][0] = 2 * u - 1; dir[i][1] = 0.4f; dir[i][2] = 2 * v - 1; dir[i][3] = 1;
        proj[i][0] = u * w; proj[i][1] = v * w; proj[i][2] = 0; proj[i][3] = w;
      }
      if (pass == 2) { glDisable(GL_FRAGMENT_PROGRAM_ARB); glActiveTextureARB(GL_TEXTURE0); glDisable(GL_TEXTURE_CUBE_MAP_ARB); }
      glBindProgramARB(GL_VERTEX_PROGRAM_ARB, prog[pass == 1 ? 1 : 0]);
      glDrawElements(GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, quad);
    }
    glDisable(GL_VERTEX_PROGRAM_ARB);
    glDisableVertexAttribArrayARB(8); glDisableVertexAttribArrayARB(9); glDisableVertexAttribArrayARB(10);
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_COLOR_ARRAY);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "client-state")) {
    /* every answer is a square, white for 1 and dark for 0; the arrays are never drawn from */
    GLboolean q[16];
    int n = 0;
    glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_NORMAL_ARRAY);
    q[n++] = glIsEnabled(GL_VERTEX_ARRAY); q[n++] = glIsEnabled(GL_NORMAL_ARRAY);
    q[n++] = glIsEnabled(GL_COLOR_ARRAY); q[n++] = glIsEnabled(GL_TEXTURE_COORD_ARRAY);
    /* the texture coordinate array is the client unit's */
    glClientActiveTextureARB(GL_TEXTURE1_ARB); glEnableClientState(GL_TEXTURE_COORD_ARRAY);
    q[n++] = glIsEnabled(GL_TEXTURE_COORD_ARRAY);
    glClientActiveTextureARB(GL_TEXTURE0_ARB);
    q[n++] = glIsEnabled(GL_TEXTURE_COORD_ARRAY);
    /* the server's active unit does not choose it */
    glActiveTextureARB(GL_TEXTURE1_ARB); q[n++] = glIsEnabled(GL_TEXTURE_COORD_ARRAY); glActiveTextureARB(GL_TEXTURE0_ARB);
    /* a client attribute push saves them */
    glPushClientAttrib(GL_CLIENT_VERTEX_ARRAY_BIT);
    glDisableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY);
    q[n++] = glIsEnabled(GL_VERTEX_ARRAY); q[n++] = glIsEnabled(GL_COLOR_ARRAY);
    glPopClientAttrib();
    q[n++] = glIsEnabled(GL_VERTEX_ARRAY); q[n++] = glIsEnabled(GL_COLOR_ARRAY);
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_NORMAL_ARRAY);
    q[n++] = glIsEnabled(GL_VERTEX_ARRAY); q[n++] = glIsEnabled(GL_NORMAL_ARRAY);
    glClientActiveTextureARB(GL_TEXTURE1_ARB); glDisableClientState(GL_TEXTURE_COORD_ARRAY); glClientActiveTextureARB(GL_TEXTURE0_ARB);
    /* and a capability still answers as one */
    glEnable(GL_BLEND); q[n++] = glIsEnabled(GL_BLEND); glDisable(GL_BLEND);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST); glDisable(GL_TEXTURE_2D);
    for (int k = 0; k < n; k++) {
      float x = 16 + (k % 7) * 42, y = 140 - (k / 7) * 60;
      if (q[k]) glColor3f(1, 1, 1); else glColor3f(0.2f, 0.1f, 0.1f);
      glRectf(x, y, x + 32, y + 40);
    }
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "list-arrays")) {
    static GLfloat v[8][2], c[8][3], w[3][2] = { { 120, 200 }, { 180, 200 }, { 150, 235 } }, wc[3][4] = { { 1, 1, 0, 1 }, { 0, 1, 1, 1 }, { 1, 0.5f, 0, 1 } };
    static const GLubyte idx[6] = { 0, 1, 2, 2, 3, 0 };
    GLuint base;
    for (int i = 0; i < 4; i++) {
      v[i][0] = 20 + (i == 1 || i == 2) * 80; v[i][1] = 30 + (i >= 2) * 70;
      v[4 + i][0] = v[i][0] + 150; v[4 + i][1] = v[i][1] + 90;
      c[i][0] = i * 0.3f; c[i][1] = 1 - i * 0.25f; c[i][2] = 0.5f;
      c[4 + i][0] = 1; c[4 + i][1] = i * 0.3f; c[4 + i][2] = 1 - i * 0.2f;
    }
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST); glDisable(GL_TEXTURE_2D);
    glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY);
    glVertexPointer(2, GL_FLOAT, 0, v); glColorPointer(3, GL_FLOAT, 0, c);
    base = glGenLists(4);
    glNewList(base, GL_COMPILE); glDrawElements(GL_TRIANGLES, 6, GL_UNSIGNED_BYTE, idx); glEndList();
    /* a fan, not GL_QUADS: which diagonal a quad is cut along is the implementation's (Mesa cuts a
       quad compiled into a list along 1-3 and one drawn at once along 0-2), and this scene is about
       what the list holds */
    glNewList(base + 1, GL_COMPILE); glDrawArrays(GL_TRIANGLE_FAN, 4, 4); glEndList();
    glNewList(base + 2, GL_COMPILE);
    glPushMatrix(); glTranslatef(200, 10, 0); glScaled(0.5, 0.5, 1.0);
    glBegin(GL_TRIANGLES); glArrayElement(0); glArrayElement(1); glArrayElement(2); glEnd();
    glPopMatrix();
    glEndList();
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_COLOR_ARRAY);
    glNewList(base + 3, GL_COMPILE);
    glPushClientAttrib(GL_CLIENT_VERTEX_ARRAY_BIT);
    glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY);
    glVertexPointer(2, GL_FLOAT, 0, w); glColorPointer(4, GL_FLOAT, 0, wc);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glPopClientAttrib();
    glEndList();
    glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY);
    glVertexPointer(2, GL_FLOAT, 0, v); glColorPointer(3, GL_FLOAT, 0, c);
    /* what the lists must not see: new positions and colours, a scale */
    for (int i = 0; i < 8; i++) { v[i][0] = 300; v[i][1] = 5; c[i][0] = c[i][1] = c[i][2] = 0; }
    glScaled(1.0, 1.0, 1.0);
    /* nothing a list drew while it was compiled may stand in for what it draws when called */
    glClear(GL_COLOR_BUFFER_BIT);
    glCallList(base); glCallList(base + 1); glCallList(base + 2); glCallList(base + 3);
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_COLOR_ARRAY);
    glDeleteLists(base, 4);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "glsl-wide-lines")) {
    static const char *vs =
      "#version 120\n"
      "uniform mat4 matrix;\n"
      "attribute vec2 position;\n"
      "attribute vec3 colour;\n"
      "varying vec3 c;\n"
      "void main() { c = colour; gl_Position = matrix * vec4(position, 0.0, 1.0); }\n";
    static const char *fs =
      "#version 120\n"
      "varying vec3 c;\n"
      "void main() { gl_FragColor = vec4(c, 1.0); }\n";
    /* window coordinates: x right, y up, 320 x 240 */
    static const GLfloat matrix[16] = { 2.0f / 320, 0, 0, 0,  0, 2.0f / 240, 0, 0,  0, 0, -1, 0,  -1, -1, 0, 1 };
    static const GLfloat cross[] = { 150, 200, 1, 1, 1,  170, 200, 1, 1, 1,  160, 190, 1, 1, 1,  160, 210, 1, 1, 1 };
    static const GLfloat diag[] = { 20, 20, 1, 0, 0,  140, 70, 0, 1, 0,   30, 90, 0, 0, 1,  70, 180, 1, 1, 0 };
    static const GLfloat strip[] = { 180, 30, 1, 0, 1,  300, 60, 0, 1, 1,  250, 150, 1, 0.5f, 0,  190, 120, 0.3f, 0.3f, 1 };
    static const GLushort order[] = { 0, 1, 2, 3, 0 };
    static const GLfloat thin[] = { 10, 230, 1, 1, 1,  310, 220, 0, 1, 0 };
    GLuint v = glCreateShader(GL_VERTEX_SHADER), f = glCreateShader(GL_FRAGMENT_SHADER), p = glCreateProgram(), b;
    glShaderSource(v, 1, &vs, NULL); glCompileShader(v);
    glShaderSource(f, 1, &fs, NULL); glCompileShader(f);
    glAttachShader(p, v); glAttachShader(p, f); glLinkProgram(p);
    glUseProgram(p);
    GLint pos = glGetAttribLocation(p, "position"), col = glGetAttribLocation(p, "colour");
    glUniformMatrix4fv(glGetUniformLocation(p, "matrix"), 1, GL_FALSE, matrix);
    glEnableVertexAttribArray(pos); glEnableVertexAttribArray(col);
    glEnable(GL_CULL_FACE); glEnable(GL_POLYGON_OFFSET_FILL); glPolygonOffset(0, -1000);
    glGenBuffers(1, &b);
    glBindBuffer(GL_ARRAY_BUFFER, b);
    glBufferData(GL_ARRAY_BUFFER, sizeof cross, cross, GL_STATIC_DRAW);
    glVertexAttribPointer(pos, 2, GL_FLOAT, GL_FALSE, 5 * sizeof (GLfloat), 0);
    glVertexAttribPointer(col, 3, GL_FLOAT, GL_FALSE, 5 * sizeof (GLfloat), (const void *)(2 * sizeof (GLfloat)));
    glLineWidth(4);
    glDrawArrays(GL_LINES, 0, 4);
    glBindBuffer(GL_ARRAY_BUFFER, 0);
    glVertexAttribPointer(pos, 2, GL_FLOAT, GL_FALSE, 5 * sizeof (GLfloat), diag);
    glVertexAttribPointer(col, 3, GL_FLOAT, GL_FALSE, 5 * sizeof (GLfloat), diag + 2);
    glLineWidth(5);
    glDrawArrays(GL_LINES, 0, 4);
    glVertexAttribPointer(pos, 2, GL_FLOAT, GL_FALSE, 5 * sizeof (GLfloat), strip);
    glVertexAttribPointer(col, 3, GL_FLOAT, GL_FALSE, 5 * sizeof (GLfloat), strip + 2);
    glLineWidth(3);
    glDrawElements(GL_LINE_STRIP, 5, GL_UNSIGNED_SHORT, order);
    glVertexAttribPointer(pos, 2, GL_FLOAT, GL_FALSE, 5 * sizeof (GLfloat), thin);
    glVertexAttribPointer(col, 3, GL_FLOAT, GL_FALSE, 5 * sizeof (GLfloat), thin + 2);
    glLineWidth(1);
    glDrawArrays(GL_LINES, 0, 2);
    glDisableVertexAttribArray(pos); glDisableVertexAttribArray(col);
    glDisable(GL_CULL_FACE); glDisable(GL_POLYGON_OFFSET_FILL); glPolygonOffset(0, 0);
    glUseProgram(0);
    glDeleteBuffers(1, &b);
  } else if (!strcmp(scene, "lists-kept")) {
    /* Lit lists drawn often enough to be kept on the GPU: what the list holds comes from there, what it
       does not hold (a colour, a normal) is the current value at each call; a list made again or deleted
       is not drawn from the old copy; the current colour after a list is what it was before. */
    static GLfloat v[6][3], n[6][3], c[6][4];
    static const GLfloat white[4] = { 1, 1, 1, 1 }, dim[4] = { 0.2f, 0.2f, 0.2f, 1 }, pos[4] = { 0.3f, 0.5f, 1, 0 };
    GLuint base = glGenLists(64);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -50, 50);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_TEXTURE_2D); glDisable(GL_DEPTH_TEST);
    glEnable(GL_LIGHTING); glEnable(GL_LIGHT0);
    glLightfv(GL_LIGHT0, GL_AMBIENT, dim); glLightfv(GL_LIGHT0, GL_DIFFUSE, white); glLightfv(GL_LIGHT0, GL_POSITION, pos);
    glColorMaterial(GL_FRONT_AND_BACK, GL_AMBIENT_AND_DIFFUSE); glEnable(GL_COLOR_MATERIAL);
    glEnableClientState(GL_VERTEX_ARRAY); glVertexPointer(3, GL_FLOAT, 0, v);
    glNormalPointer(GL_FLOAT, 0, n); glColorPointer(4, GL_FLOAT, 0, c);
    for (int i = 0; i < 48; i++) {
      float x = 8 + (i % 12) * 25, y = 10 + (i / 12) * 24;
      static const float dx[4] = { 0, 20, 0, 20 }, dy[4] = { 0, 0, 18, 18 };
      for (int k = 0; k < 4; k++) {
        float a = 0.5f * k - 0.7f;
        v[k][0] = x + dx[k] + (k == 3) * (i % 5); v[k][1] = y + dy[k]; v[k][2] = 0;
        n[k][0] = sinf(a); n[k][1] = 0; n[k][2] = cosf(a);
        c[k][0] = (i % 7) / 6.0f; c[k][1] = k / 3.0f; c[k][2] = 1 - (i % 5) / 4.0f; c[k][3] = 1;
      }
      if (i % 3) glEnableClientState(GL_NORMAL_ARRAY); else glDisableClientState(GL_NORMAL_ARRAY);
      if (i % 2) glEnableClientState(GL_COLOR_ARRAY); else glDisableClientState(GL_COLOR_ARRAY);
      glNewList(base + i, GL_COMPILE); glDrawArrays(GL_TRIANGLE_STRIP, 0, 4); glEndList();
    }
    for (int pass = 0; pass < 4; pass++) {
      glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
      glShadeModel(GL_SMOOTH);
      for (int i = 0; i < 48; i++) {
        if (!(i & 2)) { glColor4f(0.2f + pass * 0.2f, 0.9f - i / 60.0f, 0.3f, 1); glNormal3f(0.2f, 0.1f * pass, 0.9f); }
        glCallList(base + i);
      }
      glBegin(GL_TRIANGLES); glVertex3f(10, 115, 0); glVertex3f(60, 115, 0); glVertex3f(35, 150, 0); glEnd();
      /* lists of one form in a row, only the current colour between them, then only the matrix */
      glPushMatrix(); glTranslatef(4, 160, 0); glScalef(0.25f, 0.5f, 1);
      for (int i = 0; i < 48; i += 6) { glColor3f(i / 48.0f, 0.8f, 1 - i / 48.0f); glCallList(base + i); }
      glTranslatef(0, 60, 0); glColor3f(1, 0.5f, 0.1f);
      for (int i = 0; i < 48; i += 6) { glCallList(base + i); glTranslatef(8, 4, 0); }
      glPopMatrix();
      /* the same lists elsewhere, smaller, then flat */
      glPushMatrix(); glTranslatef(80, 112, 0); glScalef(0.6f, 0.6f, 1);
      for (int i = 1; i < 48; i += 2) glCallList(base + i);
      glPopMatrix();
      glShadeModel(GL_FLAT);
      glPushMatrix(); glTranslatef(80, 176, 0); glScalef(0.6f, 0.5f, 1);
      for (int i = 1; i < 48; i += 2) glCallList(base + i);
      glPopMatrix();
      if (pass == 1) {                        /* two made again, one gone: the kept copies are stale */
        glEnableClientState(GL_COLOR_ARRAY); glEnableClientState(GL_NORMAL_ARRAY);
        for (int k = 0; k < 4; k++) { v[k][0] = 290 + 22 * (k & 1); v[k][1] = 120 + 90 * (k >> 1); c[k][0] = 1; c[k][1] = 0.2f * k; c[k][2] = 0; }
        glNewList(base + 1, GL_COMPILE); glDrawArrays(GL_TRIANGLE_STRIP, 0, 4); glEndList();
        for (int k = 0; k < 4; k++) { v[k][0] -= 30; c[k][0] = 0; c[k][2] = 1; }
        glNewList(base + 5, GL_COMPILE); glDrawArrays(GL_TRIANGLE_STRIP, 0, 4); glEndList();
        glDeleteLists(base + 20, 1);
      }
    }
    glShadeModel(GL_SMOOTH);
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_NORMAL_ARRAY); glDisableClientState(GL_COLOR_ARRAY);
    glDisable(GL_COLOR_MATERIAL); glDisable(GL_LIGHTING); glDisable(GL_LIGHT0);
    glDeleteLists(base, 64);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "plib-track")) {
    static GLfloat v[4][3] = { { -1, 0, -2 }, { 1, 0, -2 }, { 1, 0, -6 }, { -1, 0, -6 } };
    static GLfloat n[4][3] = { { 0, 1, 0 }, { 0, 1, 0 }, { 0, 1, 0 }, { 0, 1, 0 } };
    static GLfloat t[4][2] = { { 0, 0 }, { 4, 0 }, { 4, 8 }, { 0, 8 } };
    static const GLushort idx[6] = { 0, 1, 2, 0, 2, 3 };
    static const GLfloat white[4] = { 1, 1, 1, 1 }, black[4] = { 0, 0, 0, 1 }, half[4] = { 0.5f, 0.5f, 0.5f, 1 };
    static const GLfloat pos[4] = { 0.4f, 0.4f, 0.4f, 0 };
    static GLubyte tex[8][8][3];
    GLuint list, name;
    for (int j = 0; j < 8; j++) for (int i = 0; i < 8; i++) { int on = (i + j) & 1; tex[j][i][0] = on ? 200 : 40; tex[j][i][1] = on ? 120 : 60; tex[j][i][2] = on ? 30 : 90; }
    glGenTextures(1, &name); glBindTexture(GL_TEXTURE_2D, name);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 8, 8, 0, GL_RGB, GL_UNSIGNED_BYTE, tex);
    glNewList(list = glGenLists(1), GL_COMPILE);
    glColor4fv(white);
    glPushClientAttrib(GL_CLIENT_VERTEX_ARRAY_BIT);
    glEnableClientState(GL_NORMAL_ARRAY); glNormalPointer(GL_FLOAT, 0, n);
    glEnableClientState(GL_TEXTURE_COORD_ARRAY); glTexCoordPointer(2, GL_FLOAT, 0, t);
    glEnableClientState(GL_VERTEX_ARRAY); glVertexPointer(3, GL_FLOAT, 0, v);
    glDrawElements(GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, idx);
    glPopClientAttrib();
    glEndList();
    glEnable(GL_CULL_FACE); glDisable(GL_TEXTURE_2D); glDisable(GL_BLEND);
    glColorMaterial(GL_FRONT_AND_BACK, GL_AMBIENT_AND_DIFFUSE);
    glMaterialf(GL_FRONT_AND_BACK, GL_SHININESS, 0);
    glMaterialfv(GL_FRONT_AND_BACK, GL_DIFFUSE, white); glMaterialfv(GL_FRONT_AND_BACK, GL_EMISSION, black);
    glMaterialfv(GL_FRONT_AND_BACK, GL_AMBIENT, white); glMaterialfv(GL_FRONT_AND_BACK, GL_SPECULAR, white);
    glShadeModel(GL_SMOOTH); glAlphaFunc(GL_GREATER, 0.01f);
    glEnable(GL_COLOR_MATERIAL); glEnable(GL_ALPHA_TEST); glEnable(GL_LIGHTING);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-0.0384, 0.0384, -0.0267, 0.0267, 0.05, 1000);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity(); glTranslatef(0, -0.6f, 0);
    glEnable(GL_LIGHT0);
    glLightfv(GL_LIGHT0, GL_AMBIENT, half); glLightfv(GL_LIGHT0, GL_DIFFUSE, white); glLightfv(GL_LIGHT0, GL_SPECULAR, white);
    glLightfv(GL_LIGHT0, GL_POSITION, pos);
    glMaterialfv(GL_FRONT_AND_BACK, GL_SPECULAR, black);
    glEnable(GL_TEXTURE_2D);
    glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
    glCallList(list);
    glDisable(GL_TEXTURE_2D); glDisable(GL_ALPHA_TEST); glDisable(GL_LIGHTING); glDisable(GL_COLOR_MATERIAL); glDisable(GL_CULL_FACE); glDisable(GL_LIGHT0);
    glDeleteLists(list, 1); glDeleteTextures(1, &name);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "unpack-rows")) {
    /* one 7x6 RGB source, each texel naming its own row and column; every texture is a window of it */
    static unsigned char src[6][7][3];
    static float fsrc[6][7][4];
    static const unsigned char bits[4][3] = { { 0xf0, 0x0f, 0xaa }, { 0x3c, 0xc3, 0x55 }, { 0x0f, 0xf0, 0xff }, { 0x81, 0x7e, 0x00 } };
    GLuint t[4];
    for (int j = 0; j < 6; j++) for (int i = 0; i < 7; i++) {
      src[j][i][0] = 30 + i * 35; src[j][i][1] = 20 + j * 45; src[j][i][2] = (i + j) & 1 ? 230 : 40;
      fsrc[j][i][0] = i / 6.0f; fsrc[j][i][1] = j / 5.0f; fsrc[j][i][2] = (i * j) % 3 / 2.0f; fsrc[j][i][3] = 1;
    }
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST);
    glGenTextures(4, t);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 7);
    /* the whole source, then a 4x2 window two rows and three columns in */
    glBindTexture(GL_TEXTURE_2D, t[0]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 4, 4, 0, GL_RGB, GL_UNSIGNED_BYTE, src);
    glPixelStorei(GL_UNPACK_SKIP_ROWS, 2); glPixelStorei(GL_UNPACK_SKIP_PIXELS, 3);
    glBindTexture(GL_TEXTURE_2D, t[1]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 4, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, src);
    /* another window, and a 2x2 piece of the source written into its middle */
    glPixelStorei(GL_UNPACK_SKIP_ROWS, 1); glPixelStorei(GL_UNPACK_SKIP_PIXELS, 2);
    glBindTexture(GL_TEXTURE_2D, t[2]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 4, 4, 0, GL_RGB, GL_UNSIGNED_BYTE, src);
    glTexSubImage2D(GL_TEXTURE_2D, 0, 1, 1, 2, 2, GL_RGB, GL_UNSIGNED_BYTE, src);
    /* floats: rows of 7 RGBA floats, from row 1, column 2 */
    glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
    glPixelStorei(GL_UNPACK_SKIP_ROWS, 1); glPixelStorei(GL_UNPACK_SKIP_PIXELS, 2);
    glBindTexture(GL_TEXTURE_2D, t[3]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 4, 4, 0, GL_RGBA, GL_FLOAT, fsrc);
    glEnable(GL_TEXTURE_2D);
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_REPLACE);
    for (int k = 0; k < 4; k++) {
      float x0 = 8 + k * 78;   /* 72 wide: no texel edge on a pixel centre */
      glBindTexture(GL_TEXTURE_2D, t[k]);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
      glBegin(GL_QUADS);
      glTexCoord2f(0, 0); glVertex2f(x0, 90); glTexCoord2f(1, 0); glVertex2f(x0 + 72, 90);
      glTexCoord2f(1, 1); glVertex2f(x0 + 72, 230); glTexCoord2f(0, 1); glVertex2f(x0, 230);
      glEnd();
    }
    glDisable(GL_TEXTURE_2D);
    /* a bitmap: rows of 24 bits, one row and five bits in */
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 24); glPixelStorei(GL_UNPACK_SKIP_ROWS, 1); glPixelStorei(GL_UNPACK_SKIP_PIXELS, 5);
    glColor3ub(250, 220, 60);
    for (int k = 0; k < 6; k++) {
      glRasterPos2f(20.5f + k * 40, 20.5f + (k & 1) * 30);   /* a pixel centre: exactly on an edge, rounding decides */
      glBitmap(13, 3, 0, 0, 0, 0, &bits[0][0]);
    }
    /* as a mipmap chain's loop leaves it, then GLU expects it */
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 0); glPixelStorei(GL_UNPACK_SKIP_ROWS, 0); glPixelStorei(GL_UNPACK_SKIP_PIXELS, 0);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
    glDeleteTextures(4, t);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "dot3")) {
    /* a normal map's texels against the primary colour as a light vector, both biased by -0.5 */
    static const unsigned char normals[4 * 4] = { 128,128,255,255,  255,128,128,200,  128,255,128,100,  60,60,230,40 };
    GLuint t;
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST);
    glGenTextures(1, &t);
    glBindTexture(GL_TEXTURE_2D, t);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 2, 2, 0, GL_RGBA, GL_UNSIGNED_BYTE, normals);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glEnable(GL_TEXTURE_2D);
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_COMBINE_ARB);
    glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE0_RGB_ARB, GL_TEXTURE); glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND0_RGB_ARB, GL_SRC_COLOR);
    glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE1_RGB_ARB, GL_PRIMARY_COLOR_ARB); glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND1_RGB_ARB, GL_SRC_COLOR);
    for (int strip = 0; strip < 2; strip++) {
      float x0 = 20 + strip * 150;
      glTexEnvi(GL_TEXTURE_ENV, GL_COMBINE_RGB_ARB, strip ? GL_DOT3_RGBA_ARB : GL_DOT3_RGB_ARB);
      glBegin(GL_QUADS);
      glColor4ub(255, 128, 128, 255); glTexCoord2f(0, 0); glVertex2f(x0, 20);
      glColor4ub(128, 128, 255, 255); glTexCoord2f(1, 0); glVertex2f(x0 + 130, 20);
      glColor4ub(128, 255, 128, 255); glTexCoord2f(1, 1); glVertex2f(x0 + 130, 220);
      glColor4ub(200, 200, 200, 128); glTexCoord2f(0, 1); glVertex2f(x0, 220);
      glEnd();
    }
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    glDisable(GL_TEXTURE_2D);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "combine")) {
    static const unsigned char rgba[4 * 4] = { 255,40,0,255,  30,200,90,128,  10,60,250,64,  220,220,40,0 };
    static const unsigned char grad[4 * 3] = { 0,0,0, 255,0,0, 0,255,0, 255,255,255 };
    static const unsigned char env[2 * 2 * 4] = { 255,255,255,255, 40,40,40,60, 40,40,40,128, 200,100,0,200 };
    static const GLfloat k[4] = { 0.2f, 0.5f, 0.1f, 0.6f }, plane[4] = { 0.01f, 0.003f, 0, 0 };
    GLuint tx[3];
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST);
    glGenTextures(3, tx);
    glBindTexture(GL_TEXTURE_2D, tx[0]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 2, 2, 0, GL_RGBA, GL_UNSIGNED_BYTE, rgba);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glEnable(GL_TEXTURE_2D);
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_COMBINE);
    glTexEnvfv(GL_TEXTURE_ENV, GL_TEXTURE_ENV_COLOR, k);
    for (int strip = 0; strip < 6; strip++) {
      GLenum fn = strip == 0 ? GL_REPLACE : strip == 1 ? GL_MODULATE : strip == 2 ? GL_ADD : strip == 3 ? GL_ADD_SIGNED : strip == 4 ? GL_INTERPOLATE : GL_SUBTRACT;
      glTexEnvi(GL_TEXTURE_ENV, GL_COMBINE_RGB, fn); glTexEnvi(GL_TEXTURE_ENV, GL_COMBINE_ALPHA, fn);
      glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE0_RGB, strip == 5 ? GL_PRIMARY_COLOR : GL_TEXTURE);
      glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE1_RGB, strip == 1 || strip == 3 ? GL_PRIMARY_COLOR : GL_CONSTANT);
      glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE2_RGB, GL_PRIMARY_COLOR);
      glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE0_ALPHA, strip == 5 ? GL_PRIMARY_COLOR : GL_TEXTURE);
      glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE1_ALPHA, strip == 5 ? GL_TEXTURE : GL_CONSTANT);
      glTexEnvi(GL_TEXTURE_ENV, GL_SOURCE2_ALPHA, GL_PRIMARY_COLOR);
      glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND0_RGB, strip == 0 ? GL_ONE_MINUS_SRC_COLOR : GL_SRC_COLOR);
      glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND1_RGB, strip == 1 ? GL_SRC_ALPHA : GL_SRC_COLOR);
      glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND2_RGB, GL_SRC_ALPHA);
      glTexEnvi(GL_TEXTURE_ENV, GL_OPERAND0_ALPHA, strip == 2 ? GL_ONE_MINUS_SRC_ALPHA : GL_SRC_ALPHA);
      glTexEnvf(GL_TEXTURE_ENV, GL_RGB_SCALE, strip == 1 ? 2 : 1);
      glTexEnvf(GL_TEXTURE_ENV, GL_ALPHA_SCALE, strip == 3 ? 2 : 1);
      if (strip == 5) {
        /* Units 1 and 2 as well: generated coordinates, MODULATE and DECAL. Rows of 2 RGB texels are 6
           bytes: the unpack alignment of 4 would read 8. */
        glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
        glActiveTextureARB(GL_TEXTURE1);
        glBindTexture(GL_TEXTURE_2D, tx[1]);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, grad);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glEnable(GL_TEXTURE_2D); glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
        glTexGeni(GL_S, GL_TEXTURE_GEN_MODE, GL_OBJECT_LINEAR); glTexGenfv(GL_S, GL_OBJECT_PLANE, plane);
        glEnable(GL_TEXTURE_GEN_S);
        glActiveTextureARB(GL_TEXTURE2);
        glBindTexture(GL_TEXTURE_2D, tx[2]);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 2, 2, 0, GL_RGBA, GL_UNSIGNED_BYTE, env);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glEnable(GL_TEXTURE_2D); glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_DECAL);
        glTexGeni(GL_S, GL_TEXTURE_GEN_MODE, GL_SPHERE_MAP); glTexGeni(GL_T, GL_TEXTURE_GEN_MODE, GL_SPHERE_MAP);
        glEnable(GL_TEXTURE_GEN_S); glEnable(GL_TEXTURE_GEN_T);
        glActiveTextureARB(GL_TEXTURE0);
        glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
      }
      /* Two triangles, not a quad: which diagonal a quad is cut along is the implementation's choice
         (Mesa's differs between its paths), and the generated coordinates are not affine across it. */
      static const GLfloat corner[4][9] = {
        { 0.6f, 0.3f, 0.6f, 0.25f, -0.5f, -0.3f, 0.8f, 0, 0 }, { 0.1f, 0.8f, 0.4f, 0.75f, 0.5f, -0.3f, 0.8f, 1, 0 },
        { 0.4f, 0.7f, 0.1f, 1.0f, 0.5f, 0.3f, 0.8f, 1, 1 }, { 0.9f, 0.2f, 0.3f, 0.5f, -0.5f, 0.3f, 0.8f, 0, 1 } };
      static const int order[6] = { 0, 1, 2, 0, 2, 3 };
      float y0 = strip * 40;
      glBegin(GL_TRIANGLES);
      for (int i = 0; i < 6; i++) {
        const GLfloat *c = corner[order[i]];
        glColor4f(c[0], c[1], c[2], c[3]); glNormal3f(c[4], c[5], c[6]); glTexCoord2f(c[7], c[8]);
        glVertex2f(c[7] * 320, y0 + c[8] * 40);
      }
      glEnd();
    }
    for (int u = 2; u >= 0; u--) {
      glActiveTextureARB(GL_TEXTURE0 + u);
      glDisable(GL_TEXTURE_GEN_S); glDisable(GL_TEXTURE_GEN_T); glDisable(GL_TEXTURE_2D);
      glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    }
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "lights")) {
    static const GLfloat dir[4] = { -0.4f, 0.6f, 0.7f, 0 }, at[4] = { 0.6f, -0.3f, -2.5f, 1 };
    static const GLfloat white[4] = { 1, 1, 1, 1 }, warm[4] = { 1, 0.6f, 0.3f, 1 }, dim[4] = { 0.1f, 0.1f, 0.1f, 1 };
    static const GLfloat front[4] = { 0.8f, 0.7f, 0.2f, 1 }, back[4] = { 0.2f, 0.4f, 0.9f, 1 }, other[4] = { 0.9f, 0.2f, 0.3f, 1 };
    static const GLdouble plane[4] = { 1, 1, 0, -0.2 };
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-1.33, 1.33, -1, 1, 1.5, 20);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glLightfv(GL_LIGHT0, GL_POSITION, dir); glLightfv(GL_LIGHT0, GL_DIFFUSE, white); glLightfv(GL_LIGHT0, GL_SPECULAR, white);
    glLightfv(GL_LIGHT1, GL_POSITION, at); glLightfv(GL_LIGHT1, GL_DIFFUSE, warm); glLightfv(GL_LIGHT1, GL_SPECULAR, warm); glLightfv(GL_LIGHT1, GL_AMBIENT, dim);
    glLightf(GL_LIGHT1, GL_CONSTANT_ATTENUATION, 0.5f); glLightf(GL_LIGHT1, GL_LINEAR_ATTENUATION, 0.2f); glLightf(GL_LIGHT1, GL_QUADRATIC_ATTENUATION, 0.05f);
    glEnable(GL_LIGHTING); glEnable(GL_LIGHT0); glEnable(GL_LIGHT1); glEnable(GL_NORMALIZE);
    glLightModeli(GL_LIGHT_MODEL_TWO_SIDE, 1);
    glMaterialfv(GL_FRONT, GL_AMBIENT_AND_DIFFUSE, front); glMaterialfv(GL_BACK, GL_AMBIENT_AND_DIFFUSE, back);
    glMaterialfv(GL_FRONT_AND_BACK, GL_SPECULAR, white); glMaterialf(GL_FRONT_AND_BACK, GL_SHININESS, 24);
    /* The sheet: z = 0.45 sin(3x) cos(2y), scaled by 1.5 (so its normals need GL_NORMALIZE), turned 78
       degrees about y so that some of its ripples face away. */
    for (int copy = 0; copy < 2; copy++) {   /* the second shows mostly its back */
    glPushMatrix();
    glTranslatef(copy ? 0.1f : -1.1f, 0, -4.2f); glRotatef(copy ? 140 : 78, 0, 1, 0); glScalef(copy ? 0.9f : 1.5f, copy ? 0.9f : 1.5f, copy ? 0.9f : 1.5f);
    for (int j = 0; j < 8; j++) {
      glBegin(GL_QUAD_STRIP);
      for (int i = 0; i <= 12; i++) {
        for (int k = 1; k >= 0; k--) {
          float x = -1 + i / 6.0f, y = -1 + (j + k) / 4.0f, z = 0.45f * sinf(3 * x) * cosf(2 * y);
          float dx = 1.35f * cosf(3 * x) * cosf(2 * y), dy = -0.9f * sinf(3 * x) * sinf(2 * y);
          glNormal3f(-dx, -dy, 1); glVertex3f(x, y, z);
        }
        if (!copy && j == 3 && i == 6) glMaterialfv(GL_FRONT, GL_AMBIENT_AND_DIFFUSE, other);   /* inside the strip */
      }
      glEnd();
    }
    glMaterialfv(GL_FRONT, GL_AMBIENT_AND_DIFFUSE, front);
    glPopMatrix();
    }
    glDisable(GL_NORMALIZE); glLightModeli(GL_LIGHT_MODEL_TWO_SIDE, 0);
    /* The rest lit too, its colours through GL_COLOR_MATERIAL: lit, it is what the GPU transforms (gl.js
       leaves unlit immediate primitives to its JavaScript path, which batches them). */
    glEnable(GL_COLOR_MATERIAL); glColorMaterial(GL_FRONT_AND_BACK, GL_AMBIENT_AND_DIFFUSE); glNormal3f(0, 0, 1);
    /* Flat shading: the provoking vertex of a fan, of quads, of a polygon. */
    glShadeModel(GL_FLAT);
    glPushMatrix(); glTranslatef(1.6f, 0.9f, -5);
    glBegin(GL_TRIANGLE_FAN);
    for (int i = 0; i < 6; i++) { glColor3f(i / 5.0f, 1 - i / 5.0f, (i & 1) ? 1 : 0); glVertex2f(i ? 0.6f * cosf(i * 0.9f) : 0, i ? 0.6f * sinf(i * 0.9f) : 0); }
    glEnd();
    glTranslatef(0, -1.1f, 0);
    glBegin(GL_QUADS);
    glColor3f(1, 0, 0); glVertex2f(-0.6f, -0.3f); glColor3f(0, 1, 0); glVertex2f(0, -0.3f); glColor3f(0, 0, 1); glVertex2f(0, 0.3f); glColor3f(1, 1, 0); glVertex2f(-0.6f, 0.3f);
    glEnd();
    glBegin(GL_POLYGON);
    glColor3f(0, 1, 1); glVertex2f(0.1f, -0.3f); glColor3f(1, 0, 1); glVertex2f(0.6f, -0.3f); glColor3f(1, 1, 1); glVertex2f(0.6f, 0.3f); glColor3f(0.5f, 0.5f, 0); glVertex2f(0.1f, 0.3f);
    glEnd();
    glPopMatrix();
    glShadeModel(GL_SMOOTH);
    /* A user clip plane through a smooth quad; culling of the front faces, one triangle of two wound each way. */
    glPushMatrix(); glTranslatef(1.6f, -1.4f, -5);
    glClipPlane(GL_CLIP_PLANE0, plane); glEnable(GL_CLIP_PLANE0);
    glBegin(GL_QUADS);
    glColor3f(1, 0.5f, 0); glVertex2f(-0.6f, -0.4f); glColor3f(0, 0.5f, 1); glVertex2f(0.6f, -0.4f); glColor3f(0.5f, 1, 0.5f); glVertex2f(0.6f, 0.4f); glColor3f(1, 1, 1); glVertex2f(-0.6f, 0.4f);
    glEnd();
    glDisable(GL_CLIP_PLANE0);
    glEnable(GL_CULL_FACE); glCullFace(GL_FRONT);
    glColor3f(0.9f, 0.9f, 0.9f);
    glBegin(GL_TRIANGLES);
    glVertex2f(-1.5f, -0.5f); glVertex2f(-0.9f, -0.5f); glVertex2f(-1.2f, 0.3f);    /* counter-clockwise: culled */
    glVertex2f(-0.8f, -0.5f); glVertex2f(-0.5f, 0.3f); glVertex2f(-0.2f, -0.5f);    /* clockwise: drawn */
    glEnd();
    glDisable(GL_CULL_FACE); glCullFace(GL_BACK);
    glPopMatrix();
    glDisable(GL_COLOR_MATERIAL); glDisable(GL_LIGHTING);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "fbo")) {
    static unsigned char back[64 * 64 * 4];
    GLuint tex[3], fbo, depth;
    int complete;
    glGenTextures(3, tex);
    for (int i = 0; i < 3; i++) {
      glBindTexture(GL_TEXTURE_2D, tex[i]);
      glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 64, 64, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    }
    glGenRenderbuffers(1, &depth); glBindRenderbuffer(GL_RENDERBUFFER, depth);
    glRenderbufferStorage(GL_RENDERBUFFER, GL_DEPTH_COMPONENT24, 64, 64);
    glGenFramebuffers(1, &fbo); glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex[0], 0);
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_RENDERBUFFER, depth);
    complete = glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
    glViewport(0, 0, 64, 64);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(-1, 1, -1, 1, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glClearColor(0.15f, 0.2f, 0.35f, 1); glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
    glEnable(GL_DEPTH_TEST);
    glBegin(GL_TRIANGLES);
    glColor3f(1, 0.3f, 0.2f); glVertex3f(-0.9f, -0.8f, -0.5f); glColor3f(1, 0.9f, 0.2f); glVertex3f(0.9f, -0.6f, 0.5f); glColor3f(0.9f, 0.2f, 0.6f); glVertex3f(0, 0.9f, 0);
    glColor3f(0.2f, 0.9f, 0.4f); glVertex3f(-0.8f, 0.5f, 0.4f); glColor3f(0.2f, 0.6f, 1); glVertex3f(0.8f, 0.7f, -0.4f); glColor3f(0.1f, 0.8f, 0.8f); glVertex3f(0.1f, -0.9f, 0);
    glEnd();
    glDisable(GL_DEPTH_TEST);
    /* Read back, and copied into another texture, while it is bound. */
    glReadPixels(0, 0, 64, 64, GL_RGBA, GL_UNSIGNED_BYTE, back);
    glBindTexture(GL_TEXTURE_2D, tex[2]); glCopyTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, 16, 16, 32, 32);
    glBindTexture(GL_TEXTURE_2D, tex[1]); glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, 64, 64, GL_RGBA, GL_UNSIGNED_BYTE, back);
    /* The window again. */
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glViewport(0, 0, 320, 240);
    glMatrixMode(GL_PROJECTION); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glLoadIdentity();
    glClearColor(0.1f, 0.1f, 0.2f, 1); glClear(GL_COLOR_BUFFER_BIT);
    glEnable(GL_TEXTURE_2D); glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_REPLACE);
    for (int i = 0; i < 3; i++) {
      float x = 8 + i * 104, y = 160;   /* 1:1, so that an edge texel is one pixel */
      glBindTexture(GL_TEXTURE_2D, tex[i]);
      glBegin(GL_QUADS);
      glTexCoord2f(0, 0); glVertex2f(x, y); glTexCoord2f(1, 0); glVertex2f(x + 64, y); glTexCoord2f(1, 1); glVertex2f(x + 64, y + 64); glTexCoord2f(0, 1); glVertex2f(x, y + 64);
      glEnd();
    }
    glBindTexture(GL_TEXTURE_2D, tex[0]);
    glGenerateMipmap(GL_TEXTURE_2D);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST_MIPMAP_NEAREST);
    glBegin(GL_QUADS);
    glTexCoord2f(0, 0); glVertex2f(16, 16); glTexCoord2f(1, 0); glVertex2f(32, 16); glTexCoord2f(1, 1); glVertex2f(32, 32); glTexCoord2f(0, 1); glVertex2f(16, 32);
    glEnd();
    glDisable(GL_TEXTURE_2D); glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    glBindFramebuffer(GL_READ_FRAMEBUFFER, fbo);
    glBlitFramebuffer(0, 0, 64, 64, 120, 4, 248, 132, GL_COLOR_BUFFER_BIT, GL_NEAREST);
    glBindFramebuffer(GL_READ_FRAMEBUFFER, 0);
    if (!complete) { glColor3f(1, 0, 0); glRecti(0, 0, 320, 240); }
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "rect-forms")) {
    static const GLfloat fa[2] = { 90, 10 }, fb[2] = { 150, 70 };
    static const GLint ia[2] = { 170, 10 }, ib[2] = { 230, 70 };
    static const GLshort sa[2] = { 250, 10 }, sb[2] = { 310, 70 };
    static const GLdouble da[2] = { 10.25, 90.5 }, db[2] = { 70.75, 150.25 };
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST);
    glColor3f(1, 0, 0); glRectf(10.5f, 10, 70, 70);
    glColor3f(0, 1, 0); glRecti(90, 90, 150, 150);
    glColor3f(0, 0, 1); glRects(170, 90, 230, 150);
    glColor3f(1, 1, 0); glRectd(250.5, 90.25, 310.75, 150.5);
    glColor3f(0, 1, 1); glRectfv(fa, fb);
    glColor3f(1, 0, 1); glRectiv(ia, ib);
    glColor3f(1, 1, 1); glRectsv(sa, sb);
    glColor3f(1, 0.5f, 0); glRectdv(da, db);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "polygon-mode")) {
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-1.33, 1.33, -1, 1, 1, 20);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity(); glTranslatef(0, 0, -4);
    glDisable(GL_DEPTH_TEST); glDisable(GL_TEXTURE_2D); glDisable(GL_LIGHTING);
    glShadeModel(GL_SMOOTH);
    glPolygonMode(GL_FRONT_AND_BACK, GL_LINE);
    /* Two quads, smooth colours: outlines without the diagonal. */
    glBegin(GL_QUADS);
    glColor3f(1, 0, 0); glVertex2f(-4.6f, 2.1f); glColor3f(0, 1, 0); glVertex2f(-3.3f, 2.3f);
    glColor3f(0, 0, 1); glVertex2f(-3.1f, 3.2f); glColor3f(1, 1, 0); glVertex2f(-4.4f, 3.1f);
    glColor3f(0, 1, 1); glVertex2f(-2.9f, 2.2f); glColor3f(1, 0, 1); glVertex2f(-1.8f, 2.0f);
    glColor3f(1, 1, 1); glVertex2f(-1.7f, 3.3f); glColor3f(1, 0.5f, 0); glVertex2f(-2.8f, 3.0f);
    glEnd();
    /* A hexagon as a polygon: its outline, none of the fan's inner edges. */
    glBegin(GL_POLYGON);
    for (int i = 0; i < 6; i++) { float a = i * 1.0472f + 0.2f; glColor3f(i & 1, (i >> 1) & 1, 1 - (i & 1)); glVertex2f(-0.4f + 0.8f * cosf(a), 2.6f + 0.7f * sinf(a)); }
    glEnd();
    /* A quad strip: rungs and sides, no diagonals. */
    glBegin(GL_QUAD_STRIP);
    for (int i = 0; i < 4; i++) { glColor3f(1, i / 3.0f, 0); glVertex2f(1.0f + i * 0.6f, 2.0f + 0.15f * i); glColor3f(0, i / 3.0f, 1); glVertex2f(1.1f + i * 0.6f, 3.2f - 0.1f * i); }
    glEnd();
    /* A pentagon as its corners, in 5-pixel points. */
    glPolygonMode(GL_FRONT_AND_BACK, GL_POINT); glPointSize(5);
    glBegin(GL_POLYGON);
    for (int i = 0; i < 5; i++) { float a = i * 1.2566f; glColor3f(1, i / 4.0f, 1 - i / 4.0f); glVertex2f(-3.6f + 0.9f * cosf(a), 0.3f + 0.9f * sinf(a)); }
    glEnd();
    glPointSize(1);
    /* A strip folded so both sides show: its front in lines, its back filled. */
    glPolygonMode(GL_FRONT, GL_LINE); glPolygonMode(GL_BACK, GL_FILL);
    glPushMatrix(); glTranslatef(-0.6f, 0.2f, 0); glRotatef(70, 0, 1, 0);
    glBegin(GL_TRIANGLE_STRIP);
    for (int i = 0; i < 6; i++) { float z = sinf(i * 1.3f) * 0.9f; glColor3f(i / 5.0f, 1 - i / 5.0f, 0.5f); glVertex3f(z, -0.9f + 0.36f * i, -0.6f); glVertex3f(-z, -0.9f + 0.36f * i, 0.6f); }
    glEnd();
    glPopMatrix();
    /* Back faces culled under GL_LINE: of two triangles of opposite windings, one remains. */
    glPolygonMode(GL_FRONT_AND_BACK, GL_LINE);
    glEnable(GL_CULL_FACE); glCullFace(GL_BACK);
    glBegin(GL_TRIANGLES);
    glColor3f(1, 1, 0); glVertex2f(1.0f, -0.4f); glVertex2f(2.0f, -0.3f); glVertex2f(1.4f, 0.8f);
    glColor3f(1, 0, 0); glVertex2f(2.3f, -0.4f); glVertex2f(2.9f, 0.8f); glVertex2f(3.6f, -0.3f);
    glEnd();
    glDisable(GL_CULL_FACE);
    /* Flat-shaded outlines: each quad in its provoking vertex's colour. */
    glShadeModel(GL_FLAT);
    glBegin(GL_QUADS);
    glColor3f(1, 0, 0); glVertex2f(-4.5f, -2.8f); glColor3f(0, 1, 0); glVertex2f(-3.4f, -2.7f);
    glColor3f(0, 0, 1); glVertex2f(-3.3f, -1.6f); glColor3f(1, 0, 1); glVertex2f(-4.4f, -1.7f);
    glColor3f(0, 1, 1); glVertex2f(-3.0f, -2.9f); glColor3f(1, 1, 1); glVertex2f(-1.9f, -2.6f);
    glColor3f(1, 1, 0); glVertex2f(-2.0f, -1.5f); glColor3f(0.5f, 0.5f, 1); glVertex2f(-3.1f, -1.8f);
    glEnd();
    glShadeModel(GL_SMOOTH);
    /* A triangle crossing the near plane: its outline clipped, the cut edge not drawn. */
    glBegin(GL_TRIANGLES);
    glColor3f(1, 0.5f, 0); glVertex3f(0.0f, -2.6f, 0.0f); glColor3f(0, 1, 0.5f); glVertex3f(2.5f, -2.0f, 0.0f);
    glColor3f(0.5f, 0, 1); glVertex3f(1.0f, -1.0f, 4.5f);
    glEnd();
    glPolygonMode(GL_FRONT_AND_BACK, GL_FILL);
    glEnable(GL_DEPTH_TEST);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "stencil-separate")) {
    /* x0, y0, x1, y1 counter-clockwise (front-facing) or clockwise */
    #define SQUAD(x0, y0, x1, y1, ccw) do { glBegin(GL_QUADS); if (ccw) { glVertex2f(x0, y0); glVertex2f(x1, y0); glVertex2f(x1, y1); glVertex2f(x0, y1); } \
      else { glVertex2f(x0, y0); glVertex2f(x0, y1); glVertex2f(x1, y1); glVertex2f(x1, y0); } glEnd(); } while (0)
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity();
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST); glDisable(GL_CULL_FACE); glDisable(GL_LIGHTING); glDisable(GL_TEXTURE_2D);
    glClearStencil(0); glClearColor(0.1f, 0.1f, 0.1f, 1); glClear(GL_COLOR_BUFFER_BIT | GL_STENCIL_BUFFER_BIT);
    glEnable(GL_STENCIL_TEST);
    glColorMask(GL_FALSE, GL_FALSE, GL_FALSE, GL_FALSE);
    /* front: 1 where drawn; back: 6 through the mask 0x06, so 7 over the front's 1 */
    glStencilFuncSeparate(GL_FRONT, GL_ALWAYS, 1, 0xff); glStencilOpSeparate(GL_FRONT, GL_KEEP, GL_KEEP, GL_REPLACE);
    glStencilFuncSeparate(GL_BACK, GL_ALWAYS, 6, 0xff); glStencilOpSeparate(GL_BACK, GL_KEEP, GL_KEEP, GL_REPLACE); glStencilMaskSeparate(GL_BACK, 0x06);
    SQUAD(-0.9f, -0.8f, 0.1f, 0.8f, 1);
    SQUAD(-0.1f, -0.5f, 0.9f, 0.5f, 0);
    /* a front-facing strip whose test never passes: its fail operation, the front's, counts up twice */
    glStencilFuncSeparate(GL_FRONT, GL_NEVER, 0, 0xff); glStencilOpSeparate(GL_FRONT, GL_INCR, GL_KEEP, GL_KEEP);
    SQUAD(-0.5f, 0.85f, 0.9f, 0.95f, 1); SQUAD(0.2f, 0.85f, 0.9f, 0.95f, 1);
    /* each value its colour: 1 red (front quad), 6 and 7 green (back quad, value mask 0x06), 7 blue, 2 white */
    glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE); glStencilMask(0xff); glStencilOp(GL_KEEP, GL_KEEP, GL_KEEP);
    glStencilFunc(GL_EQUAL, 1, 0xff); glColor3f(1, 0, 0); SQUAD(-1, -1, 1, 1, 1);
    glStencilFuncSeparate(GL_BACK, GL_EQUAL, 0x16, 0x06); glColor3f(0, 1, 0); SQUAD(-1, -1, 1, 1, 0);
    glStencilFuncSeparate(GL_FRONT, GL_EQUAL, 7, 0xff); glColor3f(0, 0, 1); SQUAD(-1, -1, 1, 1, 1);
    glStencilFunc(GL_EQUAL, 2, 0xff); glColor3f(1, 1, 1); SQUAD(-1, -1, 1, 1, 0);
    #undef SQUAD
    glDisable(GL_STENCIL_TEST);
    glMatrixMode(GL_PROJECTION); glPopMatrix(); glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "push-attrib")) {
    static const GLfloat amb[4] = { 0.1f, 0.1f, 0.2f, 1 }, dif[4] = { 0.9f, 0.6f, 0.3f, 1 }, pos[4] = { 0.3f, 0.5f, 1, 0 };
    static const GLfloat red[4] = { 1, 0, 0, 1 }, fogc[4] = { 0.2f, 0.3f, 0.6f, 1 }, plane[4] = { 1, 0, 0, 0.6f };
    static const GLubyte tex[4 * 3] = { 255, 255, 255, 40, 40, 200, 40, 200, 40, 200, 40, 40 };
    GLuint t;
    glGenTextures(1, &t); glBindTexture(GL_TEXTURE_2D, t);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glBindTexture(GL_TEXTURE_2D, 0);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-1.33, 1.33, -1, 1, 1, 20);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_TEXTURE_2D);
    /* The base state every strip is drawn in. */
    glEnable(GL_LIGHTING); glEnable(GL_LIGHT0); glLightfv(GL_LIGHT0, GL_AMBIENT, amb); glLightfv(GL_LIGHT0, GL_DIFFUSE, dif); glLightfv(GL_LIGHT0, GL_POSITION, pos);
    glEnable(GL_FOG); glFogi(GL_FOG_MODE, GL_LINEAR); glFogf(GL_FOG_START, 3); glFogf(GL_FOG_END, 9); glFogfv(GL_FOG_COLOR, fogc);
    glEnable(GL_DEPTH_TEST); glDepthFunc(GL_LESS);
    glShadeModel(GL_SMOOTH); glCullFace(GL_BACK); glEnable(GL_CULL_FACE);
    glClearColor(0.05f, 0.05f, 0.1f, 1);
    for (int k = 0; k < 13; k++) {
      static const GLbitfield groups[13] = { GL_CURRENT_BIT, GL_POLYGON_BIT, GL_LIGHTING_BIT, GL_FOG_BIT, GL_DEPTH_BUFFER_BIT,
        GL_VIEWPORT_BIT, GL_TRANSFORM_BIT, GL_ENABLE_BIT, GL_COLOR_BUFFER_BIT, GL_TEXTURE_BIT, GL_SCISSOR_BIT, GL_POINT_BIT | GL_LINE_BIT,
        GL_ALL_ATTRIB_BITS };
      int col = k % 5, row = k / 5;
      glViewport(col * 64, 240 - (row + 1) * 80, 64, 80);
      glPushAttrib(groups[k]);
      /* Every change, whatever the group: what the group did not save must stay. Not glMaterial:
         Mesa 22 (llvmpipe) draws with the changed material after the pop, which GL_LIGHTING_BIT
         saves (GL 1.1 table 6.9); gl.js restores it. */
      switch (k) {
        case 0: glColor3f(1, 0, 0); glNormal3f(0, 0, -1); break;
        case 1: glPolygonMode(GL_FRONT_AND_BACK, GL_LINE); glFrontFace(GL_CW); glCullFace(GL_FRONT); break;
        case 2: glShadeModel(GL_FLAT); glLightfv(GL_LIGHT0, GL_DIFFUSE, red); glLightModelfv(GL_LIGHT_MODEL_AMBIENT, red); glDisable(GL_LIGHT0); break;
        case 3: glFogfv(GL_FOG_COLOR, red); glFogf(GL_FOG_END, 4); glDisable(GL_FOG); break;
        case 4: glDepthFunc(GL_NEVER); glDepthMask(GL_FALSE); break;
        case 5: glViewport(0, 0, 10, 10); glDepthRange(0.5, 0.6); break;
        case 6: glMatrixMode(GL_PROJECTION); glClipPlane(GL_CLIP_PLANE0, plane); glEnable(GL_CLIP_PLANE0); glEnable(GL_NORMALIZE); break;
        case 7: glDisable(GL_LIGHTING); glDisable(GL_DEPTH_TEST); glDisable(GL_CULL_FACE); glEnable(GL_BLEND); glEnable(GL_TEXTURE_2D); break;
        case 8: glEnable(GL_BLEND); glBlendFunc(GL_ONE, GL_ONE); glColorMask(GL_TRUE, GL_FALSE, GL_TRUE, GL_TRUE); glEnable(GL_ALPHA_TEST); glAlphaFunc(GL_NEVER, 0); break;
        case 9: glEnable(GL_TEXTURE_2D); glBindTexture(GL_TEXTURE_2D, t); glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_REPLACE); break;
        case 10: glEnable(GL_SCISSOR_TEST); glScissor(0, 0, 1, 1); break;
        case 11: glPointSize(4); glLineWidth(3); break;
        case 12:
          glPushAttrib(GL_LIGHTING_BIT | GL_POLYGON_BIT);
          glShadeModel(GL_FLAT); glPolygonMode(GL_FRONT, GL_POINT);
          glPopAttrib();
          glColor3f(0, 1, 0); glPolygonMode(GL_FRONT_AND_BACK, GL_LINE); glDisable(GL_LIGHTING); glEnable(GL_TEXTURE_2D); glBindTexture(GL_TEXTURE_2D, t);
          glMatrixMode(GL_PROJECTION); glDepthFunc(GL_GREATER); glDisable(GL_FOG); glViewport(0, 0, 4, 4);
          break;
      }
      glPopAttrib();
      /* The strip: a ribbon going away from the eye, its colour from lighting, fog in its depth. */
      glLoadIdentity(); glTranslatef(0, 0, -3); glRotatef(-60, 1, 0, 0);
      glBegin(GL_TRIANGLE_STRIP);
      for (int i = 0; i < 6; i++) {
        float y = -1 + 0.8f * i, z = 0.3f * sinf(i * 1.7f);
        glNormal3f(0.3f * cosf(i * 1.7f), 0, 1); glTexCoord2f(0, i / 5.0f); glVertex3f(-0.8f, y, z); glTexCoord2f(1, i / 5.0f); glVertex3f(0.8f, y, z);
      }
      glEnd();
    }
    glViewport(0, 0, 320, 240);
    glDeleteTextures(1, &t);
    glDisable(GL_LIGHTING); glDisable(GL_LIGHT0); glDisable(GL_FOG); glDisable(GL_CULL_FACE);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "immediate-forms")) {
    static const GLubyte tex[4 * 4 * 3] = { 255,255,255, 0,0,0, 255,0,0, 0,255,0, 0,0,255, 255,255,0, 0,255,255, 255,0,255,
      128,128,128, 255,128,0, 0,128,255, 128,0,255, 64,64,64, 200,200,200, 255,64,64, 64,255,64 };
    static const GLbyte cb[4] = { 127, -64, 40, 100 }; static const GLshort cs[3] = { 10000, 32767, -100 };
    static const GLint ci[4] = { 2147483647, 1000000000, -2147483647 - 1, 2000000000 };
    static const GLubyte cub[3] = { 30, 200, 90 }; static const GLushort cus[4] = { 65535, 20000, 40000, 65535 };
    static const GLuint cui[3] = { 4294967295u, 1000000000u, 3000000000u }; static const GLdouble cd[4] = { 0.25, 0.5, 0.75, 1 };
    static const GLshort vs[2] = { 5, 5 }; static const GLint vi[3] = { 5, 5, 0 }; static const GLdouble vd[3] = { 0, 0, 0 };
    static const GLfloat v4[4] = { 0, 0, 0, 2 }; static const GLbyte nb[3] = { 20, 60, 100 };
    static const GLfloat t1[3] = { 0.9f, 0.1f, 0 }; static const GLshort mt[2] = { 1, 1 };
    GLuint t;
    glGenTextures(1, &t); glBindTexture(GL_TEXTURE_2D, t);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 4, 4, 0, GL_RGB, GL_UNSIGNED_BYTE, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST); glDisable(GL_TEXTURE_2D);
#define Q(x, y) glTranslatef(x, y, 0); glBegin(GL_QUADS); glVertex2f(0, 0); glVertex2f(30, 0); glVertex2f(30, 30); glVertex2f(0, 30); glEnd(); glLoadIdentity()
    /* Colours: one quad per spelling. */
    glColor3b(127, -64, 40); Q(5, 200);           glColor4bv(cb); Q(40, 200);
    glColor3s(10000, 32767, -100); Q(75, 200);    glColor3sv(cs); Q(110, 200);
    glColor4i(2147483647, 1000000000, -2147483647 - 1, 2000000000); Q(145, 200); glColor4iv(ci); Q(180, 200);
    glColor3ubv(cub); Q(215, 200);                glColor4us(65535, 20000, 40000, 65535); Q(250, 200);
    glColor4usv(cus); Q(285, 200);
    glColor3ui(4294967295u, 1000000000u, 3000000000u); Q(5, 160); glColor3uiv(cui); Q(40, 160);
    glColor4d(0.25, 0.5, 0.75, 1); Q(75, 160);    glColor4dv(cd); Q(110, 160);
    glColor3us(0, 65535, 30000); Q(145, 160);     glColor3i(0, 1500000000, -1500000000); Q(180, 160);
    /* Positions. */
    glColor3f(1, 1, 1);
    glTranslatef(215, 160, 0); glBegin(GL_TRIANGLES); glVertex2s(0, 0); glVertex2sv(vs); glVertex3i(30, 0, 0); glVertex3iv(vi); glVertex3d(30, 30, 0); glVertex3dv(vd); glEnd(); glLoadIdentity();
    glColor3f(1, 0.5f, 0);
    glTranslatef(250, 160, 0); glBegin(GL_TRIANGLES); glVertex4f(0, 0, 0, 2); glVertex4i(60, 0, 0, 2); glVertex4d(30, 60, 0, 2); glVertex4fv(v4); glVertex4s(15, 30, 0, 1); glVertex4dv(cd); glEnd(); glLoadIdentity();
    /* Normals under a light. */
    {
      static const GLfloat pos[4] = { 0, 0, 1, 0 };
      glEnable(GL_LIGHTING); glEnable(GL_LIGHT0); glLightfv(GL_LIGHT0, GL_POSITION, pos);
      glNormal3b(40, -80, 100); Q(5, 120); glNormal3bv(nb); Q(40, 120);
      glNormal3s(-12000, 9000, 20000); Q(75, 120); glNormal3i(1000000000, 0, 1500000000); Q(110, 120);
      glNormal3d(0.6, 0.0, 0.8); Q(145, 120);
      glDisable(GL_LIGHTING); glDisable(GL_LIGHT0);
    }
    /* Texture coordinates. */
    glEnable(GL_TEXTURE_2D); glColor3f(1, 1, 1);
    glTranslatef(180, 120, 0); glBegin(GL_QUADS); glTexCoord1i(0); glVertex2f(0, 0); glTexCoord1d(0.9); glVertex2f(30, 0); glTexCoord1f(0.9f); glVertex2f(30, 30); glTexCoord1s(0); glVertex2f(0, 30); glEnd(); glLoadIdentity();
    glTranslatef(215, 120, 0); glBegin(GL_QUADS); glTexCoord3f(0, 0, 0); glVertex2f(0, 0); glTexCoord3fv(t1); glVertex2f(30, 0); glTexCoord3d(0.9, 1.1, 0); glVertex2f(30, 30); glTexCoord3s(0, 1, 0); glVertex2f(0, 30); glEnd(); glLoadIdentity();
    glTranslatef(250, 120, 0); glBegin(GL_QUADS); glTexCoord4f(0, 0, 0, 2); glVertex2f(0, 0); glTexCoord4f(2, 0, 0, 2); glVertex2f(30, 0); glTexCoord4f(2, 2, 0, 2); glVertex2f(30, 30); glTexCoord4f(0, 2, 0, 2); glVertex2f(0, 30); glEnd(); glLoadIdentity();
    /* Unit 1, through the GL 1.3 names: its coordinates from glMultiTexCoord, unit 0's from glMultiTexCoord too. */
    glActiveTexture(GL_TEXTURE1); glEnable(GL_TEXTURE_2D); glBindTexture(GL_TEXTURE_2D, t); glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    glActiveTexture(GL_TEXTURE0);
    glTranslatef(5, 60, 0); glBegin(GL_QUADS);
    glMultiTexCoord1f(GL_TEXTURE0, 0); glMultiTexCoord2d(GL_TEXTURE1, 1, 0); glVertex2f(0, 0);
    glMultiTexCoord2i(GL_TEXTURE0, 1, 0); glMultiTexCoord2sv(GL_TEXTURE1, mt); glVertex2f(60, 0);
    glMultiTexCoord2f(GL_TEXTURE0, 1, 1); glMultiTexCoord3f(GL_TEXTURE1, 0, 1, 0); glVertex2f(60, 50);
    glMultiTexCoord2d(GL_TEXTURE0, 0, 1); glMultiTexCoord4f(GL_TEXTURE1, 0, 0, 0, 1); glVertex2f(0, 50);
    glEnd(); glLoadIdentity();
    glActiveTexture(GL_TEXTURE1); glDisable(GL_TEXTURE_2D); glActiveTexture(GL_TEXTURE0);
    glDisable(GL_TEXTURE_2D);
#undef Q
    glDeleteTextures(1, &t);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "glut-shapes")) {
    static const GLfloat pos[4] = { 1, 1, 2, 0 }, dif[4] = { 0.9f, 0.7f, 0.4f, 1 };
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(-4, 4, -3, 3, -10, 10);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glEnable(GL_DEPTH_TEST); glEnable(GL_LIGHTING); glEnable(GL_LIGHT0); glEnable(GL_NORMALIZE);
    glLightfv(GL_LIGHT0, GL_POSITION, pos); glMaterialfv(GL_FRONT_AND_BACK, GL_DIFFUSE, dif);
    for (int k = 0; k < 16; k++) {
      int wire = k >= 8, n = k % 8;
      if (wire) { glDisable(GL_LIGHTING); glColor3f(0.4f + 0.07f * n, 1, 0.6f); } else glEnable(GL_LIGHTING);
      glLoadIdentity();
      glTranslatef(-3.0f + 2.0f * (n % 4), (n < 4 ? 2.1f : 0.7f) - (wire ? 2.8f : 0), 0);
      glRotatef(25, 1, 0, 0); glRotatef(35 + 10 * n, 0, 1, 0);
      switch (n) {
        case 0: wire ? glutWireSphere(0.6, 12, 8) : glutSolidSphere(0.6, 16, 12); break;
        case 1: wire ? glutWireCone(0.5, 0.9, 10, 4) : glutSolidCone(0.5, 0.9, 14, 4); break;
        case 2: wire ? glutWireCube(0.8) : glutSolidCube(0.8); break;
        case 3: wire ? glutWireTorus(0.15, 0.45, 8, 14) : glutSolidTorus(0.15, 0.45, 10, 18); break;
        case 4: glScalef(0.35f, 0.35f, 0.35f); wire ? glutWireDodecahedron() : glutSolidDodecahedron(); break;
        case 5: glScalef(0.6f, 0.6f, 0.6f); wire ? glutWireOctahedron() : glutSolidOctahedron(); break;
        case 6: glScalef(0.5f, 0.5f, 0.5f); wire ? glutWireTetrahedron() : glutSolidTetrahedron(); break;
        case 7: glScalef(0.6f, 0.6f, 0.6f); wire ? glutWireIcosahedron() : glutSolidIcosahedron(); break;
      }
    }
    glDisable(GL_LIGHTING); glDisable(GL_LIGHT0); glDisable(GL_NORMALIZE);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "raster-text")) {
    static const GLubyte arrow[12 * 4] = {      /* 12 rows of 10 bits, each row padded to 4 bytes */
      0x0c,0x00,0,0, 0x0c,0x00,0,0, 0x0c,0x00,0,0, 0x0c,0x00,0,0, 0x0c,0x00,0,0, 0xff,0xc0,0,0,
      0x7f,0x80,0,0, 0x3f,0x00,0,0, 0x1e,0x00,0,0, 0x0c,0x00,0,0, 0x8c,0x40,0,0, 0xff,0xc0,0,0 };
    static void *const fonts[7] = { GLUT_BITMAP_8_BY_13, GLUT_BITMAP_9_BY_15, GLUT_BITMAP_TIMES_ROMAN_10, GLUT_BITMAP_TIMES_ROMAN_24,
      GLUT_BITMAP_HELVETICA_10, GLUT_BITMAP_HELVETICA_12, GLUT_BITMAP_HELVETICA_18 };
    static const unsigned char text[] = "Glyphs 0123 @&%!";
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST); glDisable(GL_TEXTURE_2D); glDisable(GL_LIGHTING);
    /* Bitmaps: the colour latched at glRasterPos; xmove/ymove carry the next one along. */
    glColor3f(1, 0.3f, 0.2f); glRasterPos2i(8, 210); glColor3f(0, 0, 1);
    for (int k = 0; k < 4; k++) glBitmap(10, 12, 0, 0, 14, 3, arrow);
    glColor3f(0.3f, 1, 0.3f); glRasterPos2f(80.6f, 208.4f); glBitmap(10, 12, 4.5f, 2.5f, 0, 0, arrow);
    /* Through a rotation and a perspective. */
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-1, 1, -0.75, 0.75, 1, 10);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity(); glTranslatef(0, 0, -3); glRotatef(30, 0, 0, 1);
    glColor3f(1, 1, 0); glRasterPos3f(0.8f, 1.2f, 0.5f); glBitmap(10, 12, 0, 0, 0, 0, arrow);
    /* Outside the view volume: invalid, nothing drawn, though it moves. */
    glColor3f(1, 0, 1); glRasterPos3f(0, 0, 5); glBitmap(10, 12, 0, 0, -200, 0, arrow); glBitmap(10, 12, 0, 0, 0, 0, arrow);
    glPopMatrix(); glMatrixMode(GL_PROJECTION); glPopMatrix(); glMatrixMode(GL_MODELVIEW);
    /* GLUT's bitmap fonts, one line each, and their lengths as bars. */
    for (int k = 0; k < 7; k++) {
      int y = 180 - 22 * k, x = 8, len = glutBitmapLength(fonts[k], text);
      glColor3f(0.6f + 0.05f * k, 0.9f, 1 - 0.1f * k); glRasterPos2i(x, y);
      for (const unsigned char *c = text; *c; c++) glutBitmapCharacter(fonts[k], *c);
      glColor3f(0.3f, 0.3f, 0.5f); glRecti(x, y - 4, x + len, y - 3);
      glColor3f(1, 1, 1); glRecti(x + glutBitmapWidth(fonts[k], 'W'), y - 6, x + glutBitmapWidth(fonts[k], 'W') + 1, y - 5);
    }
    /* The stroke fonts, scaled, and their lengths. */
    for (int k = 0; k < 2; k++) {
      void *font = k ? GLUT_STROKE_MONO_ROMAN : GLUT_STROKE_ROMAN;
      glLoadIdentity(); glTranslatef(170, 200 - 40 * k, 0); glScalef(0.15f, 0.15f, 1);
      glColor3f(1, 0.8f - 0.3f * k, 0.4f);
      for (const unsigned char *c = (const unsigned char *)"Stroke #1"; *c; c++) glutStrokeCharacter(font, *c);
      glLoadIdentity(); glColor3f(0.5f, 0.5f, 0.5f);
      glRecti(170, 195 - 40 * k, 170 + (int)(0.15f * glutStrokeLength(font, (const unsigned char *)"Stroke #1")), 196 - 40 * k);
      glRecti(170, 192 - 40 * k, 170 + (int)(0.15f * glutStrokeWidth(font, 'M')), 193 - 40 * k);
    }
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "evaluators")) {
    static const GLfloat curve[4][3] = { { -1, -1, 0 }, { -0.4f, 1.2f, 0 }, { 0.5f, -1.1f, 0 }, { 1, 0.9f, 0 } };
    static const GLfloat curveCol[4][4] = { { 1, 0, 0, 1 }, { 1, 1, 0, 1 }, { 0, 1, 1, 1 }, { 0.4f, 0.4f, 1, 1 } };
    static GLfloat patch[4][4][3], patch4[4][4][4];
    static const GLfloat patchCol[2][2][4] = { { { 1, 0.3f, 0.3f, 1 }, { 0.3f, 1, 0.3f, 1 } }, { { 0.3f, 0.3f, 1, 1 }, { 1, 1, 0.3f, 1 } } };
    static const GLfloat patchTex[2][2][2] = { { { 0, 0 }, { 0, 2 } }, { { 2, 0 }, { 2, 2 } } };
    static const GLubyte tex[2 * 2 * 3] = { 255, 255, 255, 120, 120, 160, 120, 120, 160, 255, 255, 255 };
    static const GLfloat pos[4] = { 0.5f, 1, 2, 0 }, dif[4] = { 0.9f, 0.8f, 0.6f, 1 };
    GLuint t;
    for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) {
      patch[i][j][0] = -1 + i * 0.66f; patch[i][j][1] = -1 + j * 0.66f;
      patch[i][j][2] = ((i == 1 || i == 2) && (j == 1 || j == 2)) ? 1.2f : (i + j) % 3 * 0.2f - 0.2f;
      for (int c = 0; c < 3; c++) patch4[i][j][c] = patch[i][j][c] * (1 + (i * j) % 3 * 0.5f);
      patch4[i][j][3] = 1 + (i * j) % 3 * 0.5f;
    }
    glGenTextures(1, &t); glBindTexture(GL_TEXTURE_2D, t); glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 2, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(-4, 4, -3, 3, -10, 10);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glEnable(GL_DEPTH_TEST); glDisable(GL_TEXTURE_2D); glDisable(GL_LIGHTING);
    /* The curve: a line strip through the grid, then its points. */
    glMap1f(GL_MAP1_VERTEX_3, 0, 1, 3, 4, &curve[0][0]); glMap1f(GL_MAP1_COLOR_4, 0, 1, 4, 4, &curveCol[0][0]);
    glEnable(GL_MAP1_VERTEX_3); glEnable(GL_MAP1_COLOR_4);
    glTranslatef(-2.8f, 1.8f, 0);
    glMapGrid1f(30, 0, 1); glEvalMesh1(GL_LINE, 0, 30);
    glTranslatef(0, -0.3f, 0); glPointSize(3);
    glBegin(GL_POINTS); for (int i = 0; i <= 8; i++) glEvalCoord1f(i / 8.0f); glEnd();
    glPointSize(1); glDisable(GL_MAP1_COLOR_4); glDisable(GL_MAP1_VERTEX_3);
    /* The patch, filled, lit by its automatic normals, coloured and textured by its maps. */
    glLoadIdentity(); glTranslatef(0, 1.6f, 0); glRotatef(-50, 1, 0, 0); glRotatef(20, 0, 0, 1);
    glMap2f(GL_MAP2_VERTEX_3, 0, 1, 3, 4, 0, 1, 12, 4, &patch[0][0][0]);
    glMap2f(GL_MAP2_COLOR_4, 0, 1, 4, 2, 0, 1, 8, 2, &patchCol[0][0][0]);
    glMap2f(GL_MAP2_TEXTURE_COORD_2, 0, 1, 2, 2, 0, 1, 4, 2, &patchTex[0][0][0]);
    glEnable(GL_MAP2_VERTEX_3); glEnable(GL_MAP2_COLOR_4); glEnable(GL_MAP2_TEXTURE_COORD_2); glEnable(GL_AUTO_NORMAL);
    glEnable(GL_LIGHTING); glEnable(GL_LIGHT0); glLightfv(GL_LIGHT0, GL_POSITION, pos);
    glEnable(GL_COLOR_MATERIAL); glEnable(GL_TEXTURE_2D);
    glMapGrid2f(12, 0, 1, 10, 0, 1); glEvalMesh2(GL_FILL, 0, 12, 0, 10);
    glDisable(GL_TEXTURE_2D); glDisable(GL_COLOR_MATERIAL); glDisable(GL_LIGHTING); glDisable(GL_MAP2_COLOR_4); glDisable(GL_MAP2_TEXTURE_COORD_2);
    /* The same patch as lines, and part of it. */
    glLoadIdentity(); glTranslatef(2.6f, 1.6f, 0); glRotatef(-50, 1, 0, 0); glRotatef(20, 0, 0, 1);
    glColor3f(0.6f, 1, 0.6f); glMapGrid2f(8, 0, 1, 8, 0, 1); glEvalMesh2(GL_LINE, 0, 8, 2, 7);
    /* A rational surface, its points by glEvalPoint2. */
    glMap2f(GL_MAP2_VERTEX_4, 0, 1, 4, 4, 0, 1, 16, 4, &patch4[0][0][0]); glEnable(GL_MAP2_VERTEX_4);
    glLoadIdentity(); glTranslatef(-2.6f, -1.2f, 0); glRotatef(-40, 1, 0, 0);
    glColor3f(1, 0.6f, 1); glMapGrid2f(10, 0, 1, 10, 0, 1); glPointSize(2);
    glBegin(GL_POINTS); for (int j = 0; j <= 10; j++) for (int i = 0; i <= 10; i++) glEvalPoint2(i, j); glEnd();
    glPointSize(1); glDisable(GL_MAP2_VERTEX_4); glDisable(GL_MAP2_VERTEX_3); glDisable(GL_AUTO_NORMAL);
    /* GLUT's teapot. */
    glMaterialfv(GL_FRONT_AND_BACK, GL_DIFFUSE, dif);
    glEnable(GL_LIGHTING); glEnable(GL_LIGHT0);
    glLoadIdentity(); glTranslatef(0, -1.5f, 0); glRotatef(20, 1, 0, 0); glRotatef(30, 0, 1, 0); glutSolidTeapot(0.9);
    glDisable(GL_LIGHTING); glDisable(GL_LIGHT0);
    glLoadIdentity(); glTranslatef(2.6f, -1.5f, 0); glRotatef(20, 1, 0, 0); glRotatef(-30, 0, 1, 0); glColor3f(1, 1, 0.5f); glutWireTeapot(0.8);
    glDeleteTextures(1, &t);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "gl11-gaps")) {
    static GLubyte fly[128], img[6 * 5 * 3];
    static const GLubyte ramp[8 * 3] = { 255,0,0, 255,128,0, 255,255,0, 0,255,0, 0,255,255, 0,0,255, 128,0,255, 255,255,255 };
    static const GLfloat plane[4] = { 0.0213f, 0.0117f, 0, 0 };
    static const GLubyte names8[3] = { 0, 2, 1 };
    static const GLushort names16[2] = { 1, 0 };
    GLuint t, base;
    for (int i = 0; i < 128; i++) fly[i] = (GLubyte)((i * 37) ^ (i >> 2) ^ 0x5a);
    for (int j = 0; j < 5; j++) for (int i = 0; i < 6; i++) { GLubyte *p = img + (j * 6 + i) * 3; p[0] = (GLubyte)(i * 50); p[1] = (GLubyte)(j * 60); p[2] = (GLubyte)((i + j) % 2 * 255); }
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST); glDisable(GL_TEXTURE_2D); glDisable(GL_LIGHTING);
    /* Stippled lines. */
    glEnable(GL_LINE_STIPPLE); glColor3f(1, 1, 1);
    glLineStipple(1, 0x1C47);
    glBegin(GL_LINES); glVertex2f(10.3f, 230.3f); glVertex2f(110.3f, 230.3f); glVertex2f(10.3f, 225.3f); glVertex2f(60.3f, 225.3f); glEnd();
    glColor3f(1, 1, 0);
    glBegin(GL_LINE_STRIP); for (int i = 0; i < 5; i++) glVertex2f(10.3f + 25 * i, 218.3f + (i & 1) * 4); glEnd();
    glLineStipple(3, 0x00FF); glColor3f(0, 1, 1);
    glBegin(GL_LINES); glVertex2f(10.3f, 208.3f); glVertex2f(150.3f, 208.3f); glVertex2f(130.3f, 150.3f); glVertex2f(150.3f, 200.3f); glEnd();
    /* Wide lines, one stippled. */
    glLineWidth(3); glColor3f(1, 0.4f, 0.4f);
    glBegin(GL_LINES); glVertex2f(10.3f, 195.3f); glVertex2f(110.3f, 185.3f); glVertex2f(115.3f, 150.3f); glVertex2f(122.3f, 195.3f); glEnd();
    glLineWidth(6); glLineStipple(2, 0xF0F0); glColor3f(0.4f, 1, 0.4f);
    glBegin(GL_LINES); glVertex2f(10.3f, 170.3f); glVertex2f(105.3f, 160.3f); glEnd();
    glDisable(GL_LINE_STIPPLE); glLineWidth(1);
    /* A stippled polygon, and a point beside it the stipple does not touch. */
    glEnable(GL_POLYGON_STIPPLE); glPolygonStipple(fly); glColor3f(0.6f, 0.6f, 1);
    glBegin(GL_TRIANGLES); glVertex2f(170.3f, 150.3f); glVertex2f(310.3f, 160.3f); glVertex2f(230.3f, 235.3f); glEnd();
    glPointSize(6); glBegin(GL_POINTS); glVertex2f(300.3f, 225.3f); glEnd(); glPointSize(1);
    glDisable(GL_POLYGON_STIPPLE);
    /* glDrawPixels, zoomed, and glCopyPixels of what it drew. */
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glRasterPos2f(10.3f, 100.3f); glDrawPixels(6, 5, GL_RGB, GL_UNSIGNED_BYTE, img);
    glPixelZoom(2, 3); glRasterPos2f(30.3f, 100.3f); glDrawPixels(6, 5, GL_RGB, GL_UNSIGNED_BYTE, img);
    glPixelZoom(3, -1); glRasterPos2f(60.3f, 140.3f); glDrawPixels(6, 5, GL_RGB, GL_UNSIGNED_BYTE, img);
    glPixelZoom(1, 1); glRasterPos2i(90, 100); glCopyPixels(30, 100, 12, 15, GL_COLOR);
    /* A 1D texture, its coordinate generated in eye space. */
    glGenTextures(1, &t); glBindTexture(GL_TEXTURE_1D, t);
    glTexImage1D(GL_TEXTURE_1D, 0, GL_RGB, 8, 0, GL_RGB, GL_UNSIGNED_BYTE, ramp);
    glTexParameteri(GL_TEXTURE_1D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_1D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_1D, GL_TEXTURE_WRAP_S, GL_REPEAT);
    glTexGeni(GL_S, GL_TEXTURE_GEN_MODE, GL_EYE_LINEAR); glTexGenfv(GL_S, GL_EYE_PLANE, plane);
    glEnable(GL_TEXTURE_GEN_S); glEnable(GL_TEXTURE_1D); glColor3f(1, 1, 1);
    glPushMatrix(); glTranslatef(150, 20, 0); glRotatef(15, 0, 0, 1);
    glBegin(GL_QUADS); glVertex2f(0, 0); glVertex2f(150, 0); glVertex2f(150, 60); glVertex2f(0, 60); glEnd();
    glPopMatrix();
    glDisable(GL_TEXTURE_1D); glDisable(GL_TEXTURE_GEN_S); glDeleteTextures(1, &t);
    /* Display lists through glListBase and glCallLists. */
    base = glGenLists(3);
    for (int k = 0; k < 3; k++) {
      glNewList(base + k, GL_COMPILE);
      glColor3f(k == 0, k == 1, k == 2); glRectf(0, 0, 14, 14); glTranslatef(18, 0, 0);
      glEndList();
    }
    glListBase(base);
    glLoadIdentity(); glTranslatef(10.3f, 20.3f, 0); glCallLists(3, GL_UNSIGNED_BYTE, names8);
    glLoadIdentity(); glTranslatef(10.3f, 40.3f, 0); glCallLists(2, GL_UNSIGNED_SHORT, names16);
    glListBase(0); glDeleteLists(base, 3);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "accum")) {
    static const GLfloat jitter[8][2] = { { -0.334818f, 0.435331f }, { 0.286438f, -0.393495f }, { 0.459462f, 0.141540f }, { -0.414498f, -0.192829f },
      { -0.183790f, 0.082102f }, { -0.079263f, -0.317383f }, { 0.102254f, 0.299133f }, { 0.164216f, -0.054399f } };
    glMatrixMode(GL_PROJECTION); glPushMatrix();
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_TEXTURE_2D); glDisable(GL_LIGHTING); glEnable(GL_DEPTH_TEST);
    glClearAccum(0, 0, 0, 0); glClear(GL_ACCUM_BUFFER_BIT);
    for (int k = 0; k < 8; k++) {
      glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
      glMatrixMode(GL_PROJECTION); glLoadIdentity();
      glTranslatef(jitter[k][0] * 2 / 320, jitter[k][1] * 2 / 240, 0); glOrtho(0, 320, 0, 240, -1, 1);
      glMatrixMode(GL_MODELVIEW);
      glBegin(GL_TRIANGLES);
      glColor3f(1, 0.3f, 0.1f); glVertex2f(20.2f, 20.7f); glColor3f(0.2f, 1, 0.3f); glVertex2f(190.4f, 60.3f); glColor3f(0.1f, 0.4f, 1); glVertex2f(70.6f, 220.1f);
      glColor3f(1, 1, 0.2f); glVertex2f(120.3f, 30.5f); glVertex2f(300.7f, 140.2f); glVertex2f(150.1f, 200.9f);
      glEnd();
      glAccum(GL_ACCUM, 1.0f / 8);
    }
    glAccum(GL_RETURN, 1.0f);
    /* In a scissor box: load, scale, bias, return twice as bright through a colour mask. */
    glEnable(GL_SCISSOR_TEST); glScissor(200, 20, 100, 60);
    glAccum(GL_LOAD, 0.5f); glAccum(GL_MULT, 0.75f); glAccum(GL_ADD, 0.1f); glAccum(GL_ADD, -0.05f);
    glColorMask(GL_TRUE, GL_FALSE, GL_TRUE, GL_TRUE); glAccum(GL_RETURN, 2.0f); glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
    /* glClearAccum's value, returned. */
    glScissor(20, 180, 60, 40); glClearAccum(0.25f, -0.5f, 0.75f, 1); glClear(GL_ACCUM_BUFFER_BIT); glAccum(GL_RETURN, 1.0f);
    glDisable(GL_SCISSOR_TEST);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "local-viewer")) {
    static const GLfloat dir[4] = { 0.3f, 0.5f, 0.8f, 0 }, at[4] = { -0.5f, 1.0f, -1.0f, 1 };
    static const GLfloat white[4] = { 1, 1, 1, 1 }, warm[4] = { 1, 0.7f, 0.4f, 1 }, base[4] = { 0.2f, 0.3f, 0.6f, 1 };
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-1.33, 1.33, -1, 1, 1.2, 20);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_TEXTURE_2D); glEnable(GL_DEPTH_TEST);
    glLightfv(GL_LIGHT0, GL_POSITION, dir); glLightfv(GL_LIGHT0, GL_DIFFUSE, white); glLightfv(GL_LIGHT0, GL_SPECULAR, white);
    glLightfv(GL_LIGHT1, GL_POSITION, at); glLightfv(GL_LIGHT1, GL_DIFFUSE, warm); glLightfv(GL_LIGHT1, GL_SPECULAR, warm);
    glEnable(GL_LIGHTING); glEnable(GL_LIGHT0); glEnable(GL_LIGHT1);
    glMaterialfv(GL_FRONT, GL_AMBIENT_AND_DIFFUSE, base); glMaterialfv(GL_FRONT, GL_SPECULAR, white); glMaterialf(GL_FRONT, GL_SHININESS, 40);
    for (int k = 0; k < 2; k++) {
      glLightModeli(GL_LIGHT_MODEL_LOCAL_VIEWER, k);
      glPushMatrix(); glTranslatef(k ? 1.05f : -1.05f, 0.02f, -2.6f); glutSolidSphere(0.95, 40, 30); glPopMatrix();
    }
    glLightModeli(GL_LIGHT_MODEL_LOCAL_VIEWER, 0);
    glDisable(GL_LIGHT1); glDisable(GL_LIGHT0); glDisable(GL_LIGHTING);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "spotlight")) {
    static const GLfloat at0[4] = { -1.2f, 1.5f, -3.0f, 1 }, at1[4] = { 1.4f, 1.2f, -4.0f, 1 }, down[3] = { 0, -1, 0 }, aim[3] = { -0.2f, -1, -0.3f };
    static const GLfloat white[4] = { 1, 1, 1, 1 }, warm[4] = { 1, 0.6f, 0.2f, 1 }, dim[4] = { 0.15f, 0.1f, 0.05f, 1 }, grey[4] = { 0.7f, 0.7f, 0.75f, 1 };
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glFrustum(-1.33, 1.33, -1, 1, 1.2, 20);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_TEXTURE_2D); glEnable(GL_DEPTH_TEST);
    glLightfv(GL_LIGHT0, GL_POSITION, at0); glLightfv(GL_LIGHT0, GL_DIFFUSE, white); glLightfv(GL_LIGHT0, GL_SPECULAR, white);
    glPushMatrix(); glRotatef(20, 0, 0, 1); glLightfv(GL_LIGHT0, GL_SPOT_DIRECTION, down); glPopMatrix();
    glLightf(GL_LIGHT0, GL_SPOT_CUTOFF, 40); glLightf(GL_LIGHT0, GL_SPOT_EXPONENT, 6);
    glLightfv(GL_LIGHT1, GL_POSITION, at1); glLightfv(GL_LIGHT1, GL_DIFFUSE, warm); glLightfv(GL_LIGHT1, GL_AMBIENT, dim);
    glLightfv(GL_LIGHT1, GL_SPOT_DIRECTION, aim); glLightf(GL_LIGHT1, GL_SPOT_CUTOFF, 18);
    glLightf(GL_LIGHT1, GL_LINEAR_ATTENUATION, 0.3f);
    glEnable(GL_LIGHTING); glEnable(GL_LIGHT0); glEnable(GL_LIGHT1);
    glMaterialfv(GL_FRONT, GL_AMBIENT_AND_DIFFUSE, grey); glMaterialfv(GL_FRONT, GL_SPECULAR, white); glMaterialf(GL_FRONT, GL_SHININESS, 20);
    glNormal3f(0, 1, 0);
    for (int j = 0; j < 48; j++) {
      glBegin(GL_QUAD_STRIP);
      for (int i = 0; i <= 64; i++) { float x = -3.2f + i * 0.1f; glVertex3f(x, -1, -1.6f - (j + 1) * 0.1f); glVertex3f(x, -1, -1.6f - j * 0.1f); }
      glEnd();
    }
    glLightf(GL_LIGHT0, GL_SPOT_CUTOFF, 180); glLightf(GL_LIGHT0, GL_SPOT_EXPONENT, 0); glLightf(GL_LIGHT1, GL_SPOT_CUTOFF, 180);
    glLightf(GL_LIGHT1, GL_LINEAR_ATTENUATION, 0);
    glDisable(GL_LIGHT1); glDisable(GL_LIGHT0); glDisable(GL_LIGHTING);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "float-texture")) {
    static GLfloat texels[4 * 4 * 4];
    GLuint tex[2], fbo;
    for (int i = 0; i < 16; i++) { texels[i * 4] = (i % 4) / 3.0f; texels[i * 4 + 1] = (i / 4) / 3.0f; texels[i * 4 + 2] = 0.5f; texels[i * 4 + 3] = 1; }
    glGenTextures(2, tex);
    glBindTexture(GL_TEXTURE_2D, tex[0]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA16F_ARB, 4, 4, 0, GL_RGBA, GL_FLOAT, texels);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glBindTexture(GL_TEXTURE_2D, tex[1]);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA32F_ARB, 64, 64, 0, GL_RGBA, GL_FLOAT, NULL);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glGenFramebuffers(1, &fbo); glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex[1], 0);
    glViewport(0, 0, 64, 64);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 64, 0, 64, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST); glDisable(GL_TEXTURE_2D); glDisable(GL_LIGHTING);
    glClearColor(0.1f, 0.2f, 0.3f, 1); glClear(GL_COLOR_BUFFER_BIT);
    glBegin(GL_TRIANGLES); glColor3f(1, 0.5f, 0); glVertex2f(4, 4); glColor3f(0, 1, 0.5f); glVertex2f(60, 10); glColor3f(0.5f, 0, 1); glVertex2f(20, 58); glEnd();
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glViewport(0, 0, 320, 240); glLoadIdentity();
    glMatrixMode(GL_PROJECTION); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1); glMatrixMode(GL_MODELVIEW);
    glClearColor(0, 0, 0, 0);
    glEnable(GL_TEXTURE_2D); glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_REPLACE); glColor3f(1, 1, 1);
    for (int k = 0; k < 2; k++) {
      float x = 20 + 150 * k;
      glBindTexture(GL_TEXTURE_2D, tex[k]);
      glBegin(GL_QUADS); glTexCoord2f(0, 0); glVertex2f(x, 40); glTexCoord2f(1, 0); glVertex2f(x + 128, 40); glTexCoord2f(1, 1); glVertex2f(x + 128, 168); glTexCoord2f(0, 1); glVertex2f(x, 168); glEnd();
    }
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE); glDisable(GL_TEXTURE_2D);
    glDeleteFramebuffers(1, &fbo); glDeleteTextures(2, tex);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "generate-mipmap")) {
    static GLfloat texels[8 * 8 * 3];
    for (int j = 0; j < 8; j++) for (int i = 0; i < 8; i++) {
      GLfloat *t = texels + (j * 8 + i) * 3;
      t[0] = ((i * 37 + j * 91) % 64) / 63.0f; t[1] = (i - 2) / 4.0f; t[2] = (j * j) / 40.0f;
    }
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST);
    glBindTexture(GL_TEXTURE_2D, 1);
    glTexParameteri(GL_TEXTURE_2D, GL_GENERATE_MIPMAP, GL_TRUE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST_MIPMAP_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 8, 8, 0, GL_RGB, GL_FLOAT, texels);
    glEnable(GL_TEXTURE_2D);
    glTexEnvf(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_REPLACE);
    /* Band b is 80 pixels high and the whole width; 2^(b+1) texels a pixel each way, so level b + 1. */
    for (int b = 0; b < 3; b++) {
      float r = (float)(2 << b) / 8, y0 = 80 * b, y1 = y0 + 80;
      glBegin(GL_QUADS);
      glTexCoord2f(0, 0); glVertex2f(0, y0);
      glTexCoord2f(320 * r, 0); glVertex2f(320, y0);
      glTexCoord2f(320 * r, 80 * r); glVertex2f(320, y1);
      glTexCoord2f(0, 80 * r); glVertex2f(0, y1);
      glEnd();
    }
    glDisable(GL_TEXTURE_2D);
    glTexEnvf(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "level-range")) {
    static const GLubyte tint[5][3] = { { 255, 40, 40 }, { 40, 255, 40 }, { 60, 60, 255 }, { 255, 255, 40 }, { 255, 40, 255 } };
    static GLubyte px[16 * 16 * 3];
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glDisable(GL_DEPTH_TEST);
    glTexEnvf(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_REPLACE);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    for (int c = 0; c < 8; c++) {
      /* cases 0-5: levels of a 16x16 texture, each its own colour; 0 and 1 are given levels 0 and 1 only */
      int copied = c >= 6, last = c < 2 ? 1 : 4;
      glBindTexture(GL_TEXTURE_2D, 100 + c);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, c == 1 ? GL_LINEAR_MIPMAP_LINEAR : c == 3 ? GL_NEAREST : GL_NEAREST_MIPMAP_NEAREST);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
      if (c < 2) glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, 1);
      if (c == 5) { glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_BASE_LEVEL, 1); glTexParameteri(GL_TEXTURE_2D, GL_GENERATE_MIPMAP, GL_TRUE); }
      if (copied) {
        for (int l = 0; l < 2; l++) {
          glDisable(GL_TEXTURE_2D);
          glColor3ubv(tint[l + 2]); glRectf(0, 0, 8, 16);
          glColor3ub(255, 255, 255); glRectf(8, 0, 16, 16);
          glCopyTexImage2D(GL_TEXTURE_2D, l, GL_RGB, 0, 0, 16 >> l, 16 >> l, 0);
        }
        glColor3f(0, 0, 0); glRectf(0, 0, 16, 16);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, 1);
      } else for (int l = 0; l <= last; l++) {
        int n = 16 >> l;
        for (int k = 0; k < n * n * 3; k++) px[k] = tint[l][k % 3] / (((k / 3 % n) ^ (k / 3 / n)) & 1 ? 2 : 1);
        if (c == 5 && l > 1) break;
        glTexImage2D(GL_TEXTURE_2D, l, GL_RGB, n, n, 0, GL_RGB, GL_UNSIGNED_BYTE, px);
      }
      if (c == 2) { glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_BASE_LEVEL, 1); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, 2); }
      if (c == 3) glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_BASE_LEVEL, 2);
      for (int pass = 0; pass < 2; pass++) {
        /* the second pass moves the range of a texture already drawn */
        if (pass && (c == 0 || c == 1)) glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, c ? 0 : 1000);   /* 1000: incomplete */
        if (pass && c == 4) glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_BASE_LEVEL, 3);
        if (pass && c == 6) glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_BASE_LEVEL, 1);
        if (pass && c == 7) glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, 0);
        glEnable(GL_TEXTURE_2D);
        for (int b = 0; b < 3; b++) {
          float x = 40 * c + 2, y = 120 * pass + 40 * b + 2, r = 36 / 16.0f * (b == 0 ? 8 : b == 1 ? 2 : 0.25f);
          glColor3f(0.5f, 0.5f, 0.5f);
          glBegin(GL_QUADS);
          float o = 0.02f, e = r + o;      /* off the texels' edges, where either neighbour may be taken */
          glTexCoord2f(o, o); glVertex2f(x, y); glTexCoord2f(e, o); glVertex2f(x + 36, y);
          glTexCoord2f(e, e); glVertex2f(x + 36, y + 36); glTexCoord2f(o, e); glVertex2f(x, y + 36);
          glEnd();
        }
      }
    }
    glDisable(GL_TEXTURE_2D);
    glTexEnvf(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "copytex")) {
    glDisable(GL_DEPTH_TEST);
    glBegin(GL_TRIANGLES);
    glColor3f(1, 0.2f, 0.2f); glVertex3f(-2.5f, -1.6f, -3);
    glColor3f(0.2f, 1, 0.2f); glVertex3f(2.5f, -1.4f, -3);
    glColor3f(0.2f, 0.2f, 1); glVertex3f(0.2f, 2, -3);
    glEnd();
    glColor4f(1, 1, 1, 1);
    glBindTexture(GL_TEXTURE_2D, 3);
    upload(0);
    glCopyTexSubImage2D(GL_TEXTURE_2D, 0, 8, 4, 120, 80, 48, 40);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glBindTexture(GL_TEXTURE_2D, 4);
    glCopyTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 96, 64, 64, 64, 0);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glClear(GL_COLOR_BUFFER_BIT);
    glEnable(GL_TEXTURE_2D);
    for (int k = 0; k < 2; k++) {
      float x = k ? 0.2f : -2.6f;
      glBindTexture(GL_TEXTURE_2D, 3 + k);
      glBegin(GL_QUADS);
      glTexCoord2f(0, 0); glVertex3f(x, -1.2f, -3);
      glTexCoord2f(1, 0); glVertex3f(x + 2.4f, -1.2f, -3);
      glTexCoord2f(1, 1); glVertex3f(x + 2.4f, 1.2f, -3);
      glTexCoord2f(0, 1); glVertex3f(x, 1.2f, -3);
      glEnd();
    }
    glDisable(GL_TEXTURE_2D);
  } else if (!strcmp(scene, "copy-readback")) {
    static GLubyte back[2][64 * 64 * 3];
    glDisable(GL_DEPTH_TEST);
    glBegin(GL_TRIANGLES);
    glColor3f(1, 0.2f, 0.2f); glVertex3f(-2.5f, -1.6f, -3);
    glColor3f(0.2f, 1, 0.2f); glVertex3f(2.5f, -1.4f, -3);
    glColor3f(0.2f, 0.2f, 1); glVertex3f(0.2f, 2, -3);
    glEnd();
    glBindTexture(GL_TEXTURE_2D, 4);
    glCopyTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 96, 64, 64, 64, 0);
    glBindTexture(GL_TEXTURE_2D, 5);
    for (int i = 0; i < 64 * 64 * 3; i++) back[0][i] = i / 192 * 4;      /* a grey ramp, row by row */
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 64, 64, 0, GL_RGB, GL_UNSIGNED_BYTE, back[0]);
    glCopyTexSubImage2D(GL_TEXTURE_2D, 0, 8, 4, 120, 80, 48, 40);
    glPushClientAttrib(GL_CLIENT_ALL_ATTRIB_BITS);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 8);
    glPopClientAttrib();
    for (int k = 0; k < 2; k++) {
      glBindTexture(GL_TEXTURE_2D, 4 + k);
      glGetTexImage(GL_TEXTURE_2D, 0, GL_RGB, GL_UNSIGNED_BYTE, back[k]);
    }
    glClear(GL_COLOR_BUFFER_BIT);
    /* 63 texels of each row: 189 bytes, which an alignment of 1, 4 or 8 pads differently. */
    glColor4f(1, 1, 1, 1);
    for (int k = 0; k < 2; k++) {
      static GLubyte rows[64 * 192];
      GLint align;
      glGetIntegerv(GL_UNPACK_ALIGNMENT, &align);
      for (int j = 0; j < 64; j++) memcpy(rows + j * ((189 + align - 1) / align * align), back[k] + j * 192, 189);
      glRasterPos3f(k ? 0.3f : -1.6f, -0.7f, -3);
      glDrawPixels(63, 64, GL_RGB, GL_UNSIGNED_BYTE, rows);
    }
    while (glGetError()) ;
    glEnd();
    if (glGetError() == GL_INVALID_OPERATION) glColor3f(0, 1, 0); else glColor3f(1, 0, 0);
    glTranslatef(0, 0, -3);
    glRectf(-0.3f, 0.9f, 0.3f, 1.3f);
  } else if (!strcmp(scene, "tex-generic")) {
    static const GLenum internal[6] = { 0x84E9, 0x84EA, 0x84EB, 0x84EC, 0x84ED, 0x84EE };
    static GLubyte px[16 * 16 * 4];
    GLint v = 7;
    for (int i = 0; i < 16 * 16; i++) { px[4 * i] = i / 16 / 4 * 80; px[4 * i + 1] = i % 16 / 4 * 80; px[4 * i + 2] = 200; px[4 * i + 3] = (i / 8 + i / 128) % 2 ? 255 : 90; }
    glDisable(GL_DEPTH_TEST);
    glEnable(GL_TEXTURE_2D); glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    glColor4f(1, 0.8f, 0.6f, 1);
    for (int k = 0; k < 6; k++) {
      float x = -2.6f + 1.8f * (k % 3), y = k < 3 ? 0.1f : -1.7f;
      glBindTexture(GL_TEXTURE_2D, 20 + k);
      glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
      glTexImage2D(GL_TEXTURE_2D, 0, internal[k], 16, 16, 0, GL_RGBA, GL_UNSIGNED_BYTE, px);
      glGetTexLevelParameteriv(GL_TEXTURE_2D, 0, 0x86A1, &v);        /* GL_TEXTURE_COMPRESSED: either answer is allowed */
      if (v != 0 && v != 1) glColor4f(1, 0, 0, 1);
      glBegin(GL_QUADS);
      glTexCoord2f(0, 0); glVertex3f(x, y, -3); glTexCoord2f(1, 0); glVertex3f(x + 1.6f, y, -3);
      glTexCoord2f(1, 1); glVertex3f(x + 1.6f, y + 1.6f, -3); glTexCoord2f(0, 1); glVertex3f(x, y + 1.6f, -3);
      glEnd();
    }
    glDisable(GL_BLEND); glDisable(GL_TEXTURE_2D);
  } else if (!strcmp(scene, "depth-texture")) {
    static const GLint mode[6] = { GL_LUMINANCE, GL_INTENSITY, GL_ALPHA, GL_LUMINANCE, GL_LUMINANCE, GL_INTENSITY };
    static GLfloat df[32 * 32]; static GLushort ds[33 * 32];
    GLfloat half[4] = { 0.5f, 0.5f, 0.5f, 0.5f }, none[4] = { 0, 0, 0, 0 };
    for (int j = 0; j < 32; j++) for (int i = 0; i < 32; i++) { df[j * 32 + i] = 0.5f + 0.01f * (i + j) / 62; ds[j * 32 + i] = (GLushort)(32768 + 600 * (i ^ j) / 31); }
    glEnable(GL_DEPTH_TEST); glDepthFunc(GL_LESS); glDepthRange(0.5, 0.51);
    glColorMask(GL_FALSE, GL_FALSE, GL_FALSE, GL_FALSE);             /* a shadow map's pass: depth only */
    glBegin(GL_TRIANGLES);
    glVertex3f(-2.5f, -1.6f, -1.2f); glVertex3f(2.5f, -1.4f, -6); glVertex3f(0.2f, 2, -3);
    glVertex3f(-1.5f, 1.6f, -5); glVertex3f(2.0f, 1.0f, -1.3f); glVertex3f(-0.2f, -1.8f, -2);
    glEnd();
    glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
    for (int k = 0; k < 6; k++) {
      glBindTexture(GL_TEXTURE_2D, 20 + k);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
      /* GL_DEPTH_TEXTURE_MODE: after a copy, for Mesa 22 samples as LUMINANCE a copy made once it is set */
      if (k == 3 || k == 4) glTexParameteri(GL_TEXTURE_2D, 0x884B, mode[k]);
      if (k < 3) glCopyTexImage2D(GL_TEXTURE_2D, 0, k == 1 ? 0x81A6 : GL_DEPTH_COMPONENT, 64, 32, 128, 128, 0);
      else if (k == 3) { glTexImage2D(GL_TEXTURE_2D, 0, 0x81A6, 32, 32, 0, GL_DEPTH_COMPONENT, GL_FLOAT, df); glCopyTexSubImage2D(GL_TEXTURE_2D, 0, 8, 4, 120, 80, 16, 20); }
      else if (k == 4) glTexImage2D(GL_TEXTURE_2D, 0, 0x81A6, 32, 32, 0, GL_DEPTH_COMPONENT, GL_FLOAT, df);
      else { glTexImage2D(GL_TEXTURE_2D, 0, 0x81A6, 32, 32, 0, GL_DEPTH_COMPONENT, GL_UNSIGNED_SHORT, ds); }
      if (k != 3 && k != 4) glTexParameteri(GL_TEXTURE_2D, 0x884B, mode[k]);
    }
    glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT); glDepthRange(0, 1); glDisable(GL_DEPTH_TEST);
    /* (depth - 0.5) * 4 on unit 0, times 4 on units 1 and 2, whose textures only have to be there; colour and alpha alike */
    for (int u = 2; u >= 0; u--) {
      glActiveTextureARB(GL_TEXTURE0_ARB + u); glEnable(GL_TEXTURE_2D); if (u) glBindTexture(GL_TEXTURE_2D, 24);
      glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, 0x8570);
      glTexEnvi(GL_TEXTURE_ENV, 0x8571, u ? GL_ADD : 0x84E7); glTexEnvi(GL_TEXTURE_ENV, 0x8572, u ? GL_ADD : 0x84E7);
      glTexEnvi(GL_TEXTURE_ENV, 0x8580, u ? 0x8578 : GL_TEXTURE); glTexEnvi(GL_TEXTURE_ENV, 0x8588, u ? 0x8578 : GL_TEXTURE);
      glTexEnvi(GL_TEXTURE_ENV, 0x8581, 0x8576); glTexEnvi(GL_TEXTURE_ENV, 0x8589, 0x8576);
      glTexEnvfv(GL_TEXTURE_ENV, GL_TEXTURE_ENV_COLOR, u ? none : half);
      glTexEnvf(GL_TEXTURE_ENV, 0x8573, 4); glTexEnvf(GL_TEXTURE_ENV, GL_ALPHA_SCALE, 4);
    }
    glEnable(GL_BLEND); glBlendFunc(GL_ONE, GL_SRC_ALPHA);           /* alpha shows too, over what is under it */
    for (int k = 0; k < 6; k++) {
      float x = -2.6f + 1.8f * (k % 3), y = k < 3 ? 0.1f : -1.7f;
      glDisable(GL_TEXTURE_2D);
      glBindTexture(GL_TEXTURE_2D, 20 + k); glEnable(GL_TEXTURE_2D);
      glBegin(GL_QUADS);
      glTexCoord2f(0, 0); glVertex3f(x, y, -3); glTexCoord2f(1, 0); glVertex3f(x + 1.6f, y, -3);
      glTexCoord2f(1, 1); glVertex3f(x + 1.6f, y + 1.6f, -3); glTexCoord2f(0, 1); glVertex3f(x, y + 1.6f, -3);
      glEnd();
    }
    glDisable(GL_BLEND);
    for (int u = 2; u >= 0; u--) { glActiveTextureARB(GL_TEXTURE0_ARB + u); glDisable(GL_TEXTURE_2D); glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE); }
  } else if (!strcmp(scene, "quad-cut")) {
    /* black, white, black, white corners: the diagonal between equal corners stays that colour at the centre */
    static const GLfloat p[8] = { 0,0, 40,0, 40,40, 0,40 };
    static const GLubyte c[16] = { 0,0,0,255, 255,255,255,255, 0,0,0,255, 255,255,255,255 };
    static const GLubyte ib[4] = {0,1,2,3}; static const GLushort is[4] = {0,1,2,3}; static const GLuint ii[4] = {0,1,2,3};
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1); glMatrixMode(GL_MODELVIEW); glPushMatrix(); glDisable(GL_DEPTH_TEST);
    glVertexPointer(2, GL_FLOAT, 0, p); glColorPointer(4, GL_UNSIGNED_BYTE, 0, c); glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY);
    /* the last columns: glDrawElements by bytes and by ints */
    glLoadIdentity(); glTranslatef(170, 10, 0); glDrawElements(GL_QUADS, 4, GL_UNSIGNED_BYTE, ib);
    glLoadIdentity(); glTranslatef(220, 10, 0); glDrawElements(GL_QUADS, 4, GL_UNSIGNED_INT, ii);
    /* columns: Begin/End, DrawArrays, DrawElements; rows: at once, in a list, a list of two draws, a list called in a list */
    for (int r = 0; r < 4; r++) for (int k = 0; k < 3; k++) {
      GLuint l = glGenLists(2);
      glLoadIdentity(); glTranslatef(10 + 50 * k, 10 + 55 * r, 0);
      if (r) glNewList(l, GL_COMPILE);
      for (int n = 0; n < (r == 2 ? 2 : 1); n++) {
        if (k == 0) { glBegin(GL_QUADS); for (int q = 0; q < 4; q++) { glColor4ubv(c + 4 * q); glVertex2fv(p + 2 * q); } glEnd(); }
        if (k == 1) glDrawArrays(GL_QUADS, 0, 4);
        if (k == 2) glDrawElements(GL_QUADS, 4, GL_UNSIGNED_SHORT, is);
      }
      if (r) { glEndList(); if (r == 3) { glNewList(l + 1, GL_COMPILE); glCallList(l); glEndList(); glCallList(l + 1); } else glCallList(l); }
    }
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_COLOR_ARRAY);
    glMatrixMode(GL_PROJECTION); glPopMatrix(); glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "vbo-roads")) {
    struct vx { GLshort p[2]; GLubyte c[4]; GLfloat t[2]; } v[9], other[9];
    static const GLubyte ib[8] = { 0, 1, 4, 3, 1, 2, 5, 4 };
    static const GLushort is[12] = { 9, 9, 9, 9, 3, 4, 7, 6, 4, 5, 8, 7 };
    static const GLfloat t1[9][2] = { {0,0}, {1,0}, {2,0}, {0,1}, {1,1}, {2,1}, {0,2}, {1,2}, {2,2} };
    GLuint b[5], tx[2], list;
    for (int i = 0; i < 9; i++) {
      v[i].p[0] = (i % 3) * 40; v[i].p[1] = (i / 3) * 40;
      for (int c = 0; c < 4; c++) v[i].c[c] = c == 3 ? 255 : 90 + (i * i * (31 + 17 * c)) % 160;
      v[i].t[0] = (i % 3) * 0.7f + 0.03f; v[i].t[1] = (i / 3) * 0.6f + 0.02f;
      other[i] = v[i]; other[i].p[0] = -v[i].p[0]; other[i].t[0] += 0.4f;
    }
    glGenTextures(2, tx); glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    for (int u = 0; u < 2; u++) {
      checker(8, 0);
      glActiveTextureARB(GL_TEXTURE0 + u); glBindTexture(GL_TEXTURE_2D, tx[u]);
      glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 8, 8, 0, GL_RGBA, GL_UNSIGNED_BYTE, tex);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
      glEnable(GL_TEXTURE_2D);
    }
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glDisable(GL_DEPTH_TEST);
    glGenBuffersARB(5, b);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, b[0]); glBufferDataARB(GL_ARRAY_BUFFER_ARB, sizeof other, other, GL_STATIC_DRAW_ARB);
    glVertexPointer(2, GL_SHORT, sizeof v[0], 0); glColorPointer(4, GL_UNSIGNED_BYTE, sizeof v[0], (const void *)4);
    glClientActiveTextureARB(GL_TEXTURE0); glTexCoordPointer(2, GL_FLOAT, sizeof v[0], (const void *)8); glEnableClientState(GL_TEXTURE_COORD_ARRAY);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, b[1]); glBufferDataARB(GL_ARRAY_BUFFER_ARB, 8, other, GL_STATIC_DRAW_ARB);
    glClientActiveTextureARB(GL_TEXTURE1); glTexCoordPointer(2, GL_FLOAT, 0, (const void *)16); glEnableClientState(GL_TEXTURE_COORD_ARRAY);
    /* the storage given again, the pointers left as they are */
    glBufferDataARB(GL_ARRAY_BUFFER_ARB, 16 + sizeof t1, NULL, GL_STATIC_DRAW_ARB); glBufferSubDataARB(GL_ARRAY_BUFFER_ARB, 16, sizeof t1, t1);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, b[0]); glBufferDataARB(GL_ARRAY_BUFFER_ARB, sizeof v, v, GL_STATIC_DRAW_ARB);
    glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY);
    glBindBufferARB(GL_ELEMENT_ARRAY_BUFFER_ARB, b[2]); glBufferDataARB(GL_ELEMENT_ARRAY_BUFFER_ARB, sizeof ib, ib, GL_STATIC_DRAW_ARB);
    glLoadIdentity(); glTranslatef(20, 20, 0); glDrawElements(GL_QUADS, 8, GL_UNSIGNED_BYTE, 0);
    glBindBufferARB(GL_ELEMENT_ARRAY_BUFFER_ARB, b[3]); glBufferDataARB(GL_ELEMENT_ARRAY_BUFFER_ARB, sizeof is, is, GL_STATIC_DRAW_ARB);
    glLoadIdentity(); glTranslatef(120, 20, 0); glDrawElements(GL_QUADS, 8, GL_UNSIGNED_SHORT, (const void *)8);
    glLoadIdentity(); glTranslatef(220, 20, 0);
    glBegin(GL_QUADS); glArrayElement(0); glArrayElement(1); glArrayElement(4); glArrayElement(3); glEnd();
    list = glGenLists(1); glNewList(list, GL_COMPILE); glDrawElements(GL_QUADS, 8, GL_UNSIGNED_SHORT, (const void *)8); glDrawArrays(GL_TRIANGLES, 0, 3); glEndList();
    glBufferDataARB(GL_ELEMENT_ARRAY_BUFFER_ARB, 4, NULL, GL_STATIC_DRAW_ARB);
    glLoadIdentity(); glTranslatef(20, 110, 0); glCallList(list);
    /* lit, so that the GPU transforms: the second unit's array with it */
    { static const GLfloat w[4] = { 1, 1, 1, 1 }; glLightfv(GL_LIGHT0, GL_DIFFUSE, w); glNormal3f(0, 0, 1); }
    glEnable(GL_LIGHTING); glEnable(GL_LIGHT0); glEnable(GL_COLOR_MATERIAL);
    glBindBufferARB(GL_ELEMENT_ARRAY_BUFFER_ARB, 0);
    glLoadIdentity(); glTranslatef(120, 130, 0); glDrawElements(GL_QUADS, 8, GL_UNSIGNED_BYTE, ib);
    glLoadIdentity(); glTranslatef(220, 110, 0); glDrawArrays(GL_QUADS, 1, 4);
    glDisable(GL_LIGHTING); glDisable(GL_LIGHT0); glDisable(GL_COLOR_MATERIAL);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, 0); glDeleteBuffersARB(5, b); glDeleteLists(list, 1);
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_COLOR_ARRAY);
    for (int u = 1; u >= 0; u--) { glActiveTextureARB(GL_TEXTURE0 + u); glClientActiveTextureARB(GL_TEXTURE0 + u); glDisableClientState(GL_TEXTURE_COORD_ARRAY); glDisable(GL_TEXTURE_2D); }
    glMatrixMode(GL_PROJECTION); glPopMatrix(); glMatrixMode(GL_MODELVIEW); glPopMatrix();
  } else if (!strcmp(scene, "vbo")) {
    static GLfloat col[17 * 17][4];
    GLuint b[3];
    dome();
    for (int i = 0; i < 17 * 17; i++) { col[i][0] = (i % 17) / 16.0f; col[i][1] = (i / 17) / 16.0f; col[i][2] = 0.5f; col[i][3] = 1; }
    glGenBuffersARB(3, b);
    /* Positions after 64 bytes of something else, so the array's offset is not zero. */
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, b[0]);
    glBufferDataARB(GL_ARRAY_BUFFER_ARB, 64 + sizeof domeV, NULL, GL_STATIC_DRAW_ARB);
    glBufferSubDataARB(GL_ARRAY_BUFFER_ARB, 64, sizeof domeV, domeV);
    glVertexPointer(3, GL_FLOAT, 0, (const void *)64);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, b[1]);
    glBufferDataARB(GL_ARRAY_BUFFER_ARB, sizeof col, col, GL_STATIC_DRAW_ARB);
    for (int i = 0; i < 17 * 8; i++) { col[i][0] = 1; col[i][1] = 1; col[i][2] = 1; }
    glBufferSubDataARB(GL_ARRAY_BUFFER_ARB, 0, 17 * 8 * 4 * sizeof (GLfloat), col);
    glColorPointer(4, GL_FLOAT, 0, 0);
    glBindBufferARB(GL_ARRAY_BUFFER_ARB, 0);
    glBindBufferARB(GL_ELEMENT_ARRAY_BUFFER_ARB, b[2]);
    glBufferDataARB(GL_ELEMENT_ARRAY_BUFFER_ARB, sizeof domeI, domeI, GL_STATIC_DRAW_ARB);
    glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY);
    glPushMatrix();
    glTranslatef(0, 0, -4); glRotatef(-40, 1, 0, 0);
    /* The second half of the triangles, from an offset into the element buffer. */
    glDrawElements(GL_TRIANGLES, 16 * 16 * 3, GL_UNSIGNED_INT, (const void *)(16 * 16 * 3 * sizeof (GLuint)));
    glTranslatef(0, 0, 0.01f);
    glDrawElements(GL_TRIANGLES, 16 * 16 * 3, GL_UNSIGNED_INT, 0);
    glPopMatrix();
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_COLOR_ARRAY);
    glBindBufferARB(GL_ELEMENT_ARRAY_BUFFER_ARB, 0);
    glDeleteBuffersARB(3, b);
  } else if (!strcmp(scene, "array-types")) {
    struct v { GLubyte c[4]; GLfloat u[2]; GLshort p[2]; } q[8];
    static const GLshort P[8][2] = { {20,20}, {150,20}, {150,110}, {20,110}, {170,130}, {300,130}, {300,220}, {170,220} };
    static const GLubyte K[8][4] = { {255,0,0,255}, {0,255,0,255}, {0,0,255,255}, {255,255,255,255}, {255,128,0,255}, {0,128,255,255}, {128,0,255,255}, {40,40,40,255} };
    for (int i = 0; i < 8; i++) { memcpy(q[i].c, K[i], 4); q[i].u[0] = (i & 1) ^ ((i >> 1) & 1); q[i].u[1] = (i >> 1) & 1; q[i].p[0] = P[i][0]; q[i].p[1] = P[i][1]; }
    checker(16, 0);
    glBindTexture(GL_TEXTURE_2D, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, 4, 16, 16, 0, GL_RGBA, GL_UNSIGNED_BYTE, tex);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glDisable(GL_DEPTH_TEST);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity(); glOrtho(0, 320, 0, 240, -1, 1);
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glEnableClientState(GL_VERTEX_ARRAY); glEnableClientState(GL_COLOR_ARRAY); glEnableClientState(GL_TEXTURE_COORD_ARRAY);
    glColorPointer(4, GL_UNSIGNED_BYTE, sizeof q[0], q[0].c);
    glTexCoordPointer(2, GL_FLOAT, sizeof q[0], q[0].u);
    glVertexPointer(2, GL_SHORT, sizeof q[0], q[0].p);
    glDrawArrays(GL_QUADS, 0, 4);
    glEnable(GL_TEXTURE_2D);
    glDrawArrays(GL_QUADS, 4, 4);
    glDisable(GL_TEXTURE_2D);
    glDisableClientState(GL_VERTEX_ARRAY); glDisableClientState(GL_COLOR_ARRAY); glDisableClientState(GL_TEXTURE_COORD_ARRAY);
    glPopMatrix(); glMatrixMode(GL_PROJECTION); glPopMatrix(); glMatrixMode(GL_MODELVIEW);
  } else if (!strcmp(scene, "points") || !strcmp(scene, "point-sprite")) {
    int sprite = !strcmp(scene, "point-sprite");
    static const GLfloat atten[3] = { 0, 0, 0.02f };
    if (sprite) {
      checker(16, 1);
      glBindTexture(GL_TEXTURE_2D, 1);
      glTexImage2D(GL_TEXTURE_2D, 0, 4, 16, 16, 0, GL_RGBA, GL_UNSIGNED_BYTE, tex);
      glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
      glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
      glEnable(GL_TEXTURE_2D);
      glEnable(GL_POINT_SPRITE_ARB);
      glTexEnvi(GL_POINT_SPRITE_ARB, GL_COORD_REPLACE_ARB, GL_TRUE);
      glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    } else {
      for (int k = 1; k <= 8; k++) {
        glPointSize((GLfloat)k);
        glBegin(GL_POINTS);
        glColor3f(1, k / 8.0f, 0.2f);
        glVertex3f(-3.5f + k * 0.8f, 1.5f, -5);
        glEnd();
      }
    }
    glPointSize(sprite ? 48 : 24);
    glPointParameterfARB(GL_POINT_SIZE_MIN_ARB, 2);
    glPointParameterfARB(GL_POINT_SIZE_MAX_ARB, 48);
    glPointParameterfvARB(GL_POINT_DISTANCE_ATTENUATION_ARB, atten);
    glBegin(GL_POINTS);
    for (int k = 0; k < 8; k++) {
      glColor4f(0.3f + k * 0.08f, 1, 1, sprite ? 0.8f : 1);
      glVertex3f(-2.5f + k * 0.7f, -0.8f, -3 - k * 3);
    }
    glEnd();
    static const GLfloat one[3] = { 1, 0, 0 };
    glPointParameterfvARB(GL_POINT_DISTANCE_ATTENUATION_ARB, one);
    glPointSize(1);
    glDisable(GL_POINT_SPRITE_ARB); glDisable(GL_TEXTURE_2D); glDisable(GL_BLEND);
  } else if (!strcmp(scene, "blend-constant")) {
    /* never CONSTANT_COLOR beside CONSTANT_ALPHA: WebGL refuses the pair (WebGL 1.0, 6.13) */
    static const GLenum fs[4] = { GL_CONSTANT_COLOR, GL_ONE_MINUS_CONSTANT_COLOR, GL_CONSTANT_ALPHA, GL_SRC_ALPHA };
    static const GLenum ds[4] = { GL_ONE_MINUS_CONSTANT_COLOR, GL_ONE, GL_ONE_MINUS_CONSTANT_ALPHA, GL_CONSTANT_ALPHA };
    glDisable(GL_DEPTH_TEST);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity();
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    for (int k = 0; k < 4; k++) {
      glColor3f(k & 1 ? 0.9f : 0.2f, k & 2 ? 0.8f : 0.3f, 0.5f);
      glBegin(GL_QUADS); glVertex2f(-1, -1 + k * 0.5f); glVertex2f(1, -1 + k * 0.5f); glVertex2f(1, -0.5f + k * 0.5f); glVertex2f(-1, -0.5f + k * 0.5f); glEnd();
    }
    glEnable(GL_BLEND);
    glBlendColor(0.25f, 0.5f, 1.5f, 0.375f);   /* blue clamped to 1 */
    for (int k = 0; k < 4; k++) {
      glBlendFunc(fs[k], ds[k]);
      glColor4f(0.9f, 0.6f, 0.3f, 0.8f);
      glBegin(GL_QUADS); glVertex2f(-0.95f + k * 0.48f, -0.98f); glVertex2f(-0.55f + k * 0.48f, -0.98f); glVertex2f(-0.55f + k * 0.48f, 0.98f); glVertex2f(-0.95f + k * 0.48f, 0.98f); glEnd();
    }
    glBlendFunc(GL_ONE, GL_ZERO); glDisable(GL_BLEND);
    glPopMatrix(); glMatrixMode(GL_PROJECTION); glPopMatrix(); glMatrixMode(GL_MODELVIEW);
  } else if (!strcmp(scene, "wrap-blend-eq")) {
    /* GL_MIRRORED_REPEAT (1.4) on s and t, nearest and linear; then glBlendEquation's five over stripes. */
    static const unsigned char t3[3 * 2 * 4] = { 255,0,0, 0,255,0, 255,255,0, 0,0,255, 255,0,255, 0,255,255, 255,255,255, 40,40,40 };
    glDisable(GL_DEPTH_TEST);
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity();
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glBindTexture(GL_TEXTURE_2D, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB, 4, 2, 0, GL_RGB, GL_UNSIGNED_BYTE, t3);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_MIRRORED_REPEAT);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_MIRRORED_REPEAT);
    glEnable(GL_TEXTURE_2D);
    for (int k = 0; k < 2; k++) {
      GLenum f = k ? GL_LINEAR : GL_NEAREST;
      float x0 = -0.95f + k * 0.97f;
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, f); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, f);
      glBegin(GL_QUADS);
      glTexCoord2f(-1.25f, -1.5f); glVertex2f(x0, 0.05f); glTexCoord2f(2.25f, -1.5f); glVertex2f(x0 + 0.9f, 0.05f);
      glTexCoord2f(2.25f, 2.5f); glVertex2f(x0 + 0.9f, 0.95f); glTexCoord2f(-1.25f, 2.5f); glVertex2f(x0, 0.95f);
      glEnd();
    }
    glDisable(GL_TEXTURE_2D);
    for (int k = 0; k < 4; k++) {
      glColor3f(k & 1 ? 0.9f : 0.2f, k & 2 ? 0.8f : 0.3f, 0.5f);
      glBegin(GL_QUADS); glVertex2f(-1, -1 + k * 0.25f); glVertex2f(1, -1 + k * 0.25f); glVertex2f(1, -0.75f + k * 0.25f); glVertex2f(-1, -0.75f + k * 0.25f); glEnd();
    }
    static const GLenum eq[5] = { GL_FUNC_ADD, GL_FUNC_SUBTRACT, GL_FUNC_REVERSE_SUBTRACT, GL_MIN, GL_MAX };
    glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE);
    for (int k = 0; k < 5; k++) {
      glBlendEquation(eq[k]);
      glColor4f(0.7f, 0.4f, 0.1f, 0.6f);
      glBegin(GL_QUADS); glVertex2f(-0.95f + k * 0.39f, -0.98f); glVertex2f(-0.6f + k * 0.39f, -0.98f); glVertex2f(-0.6f + k * 0.39f, -0.02f); glVertex2f(-0.95f + k * 0.39f, -0.02f); glEnd();
    }
    glBlendEquationSeparate(GL_FUNC_ADD, GL_MAX);
    glBlendEquation(GL_FUNC_ADD); glDisable(GL_BLEND);
    glPopMatrix(); glMatrixMode(GL_PROJECTION); glPopMatrix(); glMatrixMode(GL_MODELVIEW);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
  }
  glutSwapBuffers();
}
static void reshape(int w, int h) {
  glViewport(0, 0, w, h);
  glMatrixMode(GL_PROJECTION); glLoadIdentity(); glFrustum(-1, 1, -0.75, 0.75, 1, 100);
  glMatrixMode(GL_MODELVIEW); glLoadIdentity();
}
int main(int argc, char **argv) {
  glutInit(&argc, argv);
  if (argc > 1) scene = argv[1];
  glutInitWindowSize(320, 240);
  /* The accumulation scene alone asks for an accumulation buffer: its reference is built on OSMesa
     (tools/oracle/glut-egl.c), every other scene's on EGL. */
  glutInitDisplayMode(GLUT_RGB | GLUT_DEPTH | GLUT_DOUBLE | (!strcmp(scene, "accum") ? GLUT_ACCUM : 0) | (!strcmp(scene, "stencil-separate") ? GLUT_STENCIL : 0));
  glutCreateWindow("scenes");
  glutReshapeFunc(reshape);
  glutDisplayFunc(display);
  glutMainLoop();
  return 0;
}
