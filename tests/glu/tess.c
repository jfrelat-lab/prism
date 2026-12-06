/*
 * tess.c -- GLU's tessellator driven through every entry point and callback, each callback printed with
 * its arguments, for tools/gate-glu.mjs: Debian's libGLU natively, and on PRISM both GLU 9's libtess
 * compiled beside the program and src/env/glu-tess.js (the JavaScript entry points MIRAGE binds).
 *
 *   square      a convex quad, GLU_TESS_BEGIN/VERTEX/END
 *   concave     an L with a notch, and the edge flag callback (which makes every primitive GL_TRIANGLES)
 *   hole        a square with a square hole: two contours, ODD winding
 *   star        a self-intersecting pentagram: COMBINE makes its five crossings; ODD, NONZERO, POSITIVE,
 *               ABS_GEQ_TWO, and boundary-only
 *   data        the *_DATA callbacks, with polygon data, and gluTessNormal
 *   old         GLU 1.1's gluBeginPolygon / gluNextContour / gluEndPolygon
 *   error       gluTessEndPolygon with no polygon begun: GLU_TESS_MISSING_BEGIN_POLYGON to the error callback
 *   property    gluGetTessProperty of the winding rule and the tolerance
 *
 * A vertex is printed by its id (the vertex data is a pointer to a struct holding it); a combined vertex
 * gets the next id and prints its coordinates, its four sources and their weights.
 */
#include <GL/gl.h>
#include <GL/glu.h>
#include <stdio.h>
#include <stdlib.h>

#ifndef CALLBACK
#define CALLBACK
#endif

typedef struct { GLdouble xyz[3]; int id; } V;
static V pool[256];
static int used;

static V *vertex(double x, double y, double z) { V *v = &pool[used]; v->xyz[0] = x; v->xyz[1] = y; v->xyz[2] = z; v->id = used++; return v; }

static void CALLBACK onBegin(GLenum type) { printf("begin %d\n", type); }
static void CALLBACK onEnd(void) { printf("end\n"); }
static void CALLBACK onVertex(void *d) { printf(" v %d\n", ((V *)d)->id); }
static void CALLBACK onEdge(GLboolean f) { printf(" edge %d\n", f); }
static void CALLBACK onError(GLenum e) { printf("error %d\n", e); }
static void CALLBACK onCombine(GLdouble c[3], void *d[4], GLfloat w[4], void **out) {
  V *v = vertex(c[0], c[1], c[2]);
  int k;
  printf(" combine %d (%.6f %.6f %.6f)", v->id, c[0], c[1], c[2]);
  for (k = 0; k < 4; k++) printf(" %d:%.6f", d[k] ? ((V *)d[k])->id : -1, w[k]);
  printf("\n");
  *out = v;
}
static void CALLBACK onBeginData(GLenum type, void *p) { printf("begin-data %d %s\n", type, (char *)p); }
static void CALLBACK onVertexData(void *d, void *p) { printf(" v-data %d %s\n", ((V *)d)->id, (char *)p); }
static void CALLBACK onEndData(void *p) { printf("end-data %s\n", (char *)p); }

typedef void (CALLBACK *CB)();

static void contour(GLUtesselator *t, const double (*pts)[2], int n) {
  int k;
  gluTessBeginContour(t);
  for (k = 0; k < n; k++) { V *v = vertex(pts[k][0], pts[k][1], 0); gluTessVertex(t, v->xyz, v); }
  gluTessEndContour(t);
}

static void plain(GLUtesselator *t) {
  gluTessCallback(t, GLU_TESS_BEGIN, (CB)onBegin);
  gluTessCallback(t, GLU_TESS_VERTEX, (CB)onVertex);
  gluTessCallback(t, GLU_TESS_END, (CB)onEnd);
  gluTessCallback(t, GLU_TESS_ERROR, (CB)onError);
  gluTessCallback(t, GLU_TESS_COMBINE, (CB)onCombine);
}

int main(void) {
  static const double square[4][2] = { { 0, 0 }, { 2, 0 }, { 2, 2 }, { 0, 2 } };
  static const double ell[6][2] = { { 0, 0 }, { 3, 0 }, { 3, 1 }, { 1, 1 }, { 1, 3 }, { 0, 3 } };
  static const double outer[4][2] = { { 0, 0 }, { 4, 0 }, { 4, 4 }, { 0, 4 } };
  static const double inner[4][2] = { { 1, 1 }, { 1, 3 }, { 3, 3 }, { 3, 1 } };
  static const double star[5][2] = { { 0, 3 }, { 1.763, -2.427 }, { -2.853, 0.927 }, { 2.853, 0.927 }, { -1.763, -2.427 } };
  static const GLdouble rules[4] = { GLU_TESS_WINDING_ODD, GLU_TESS_WINDING_NONZERO, GLU_TESS_WINDING_POSITIVE, GLU_TESS_WINDING_ABS_GEQ_TWO };
  static char tag[] = "poly";
  GLUtesselator *t = gluNewTess();
  GLdouble got;
  int r;

  plain(t);
  printf("== square\n");
  gluTessBeginPolygon(t, NULL); contour(t, square, 4); gluTessEndPolygon(t);

  printf("== concave\n");
  gluTessCallback(t, GLU_TESS_EDGE_FLAG, (CB)onEdge);
  gluTessBeginPolygon(t, NULL); contour(t, ell, 6); gluTessEndPolygon(t);
  gluTessCallback(t, GLU_TESS_EDGE_FLAG, NULL);

  printf("== hole\n");
  gluTessProperty(t, GLU_TESS_WINDING_RULE, GLU_TESS_WINDING_ODD);
  gluTessBeginPolygon(t, NULL); contour(t, outer, 4); contour(t, inner, 4); gluTessEndPolygon(t);

  for (r = 0; r < 4; r++) {
    printf("== star rule %d\n", (int)rules[r]);
    gluTessProperty(t, GLU_TESS_WINDING_RULE, rules[r]);
    gluTessBeginPolygon(t, NULL); contour(t, star, 5); gluTessEndPolygon(t);
  }
  printf("== star boundary\n");
  gluTessProperty(t, GLU_TESS_WINDING_RULE, GLU_TESS_WINDING_NONZERO);
  gluTessProperty(t, GLU_TESS_BOUNDARY_ONLY, GL_TRUE);
  gluTessBeginPolygon(t, NULL); contour(t, star, 5); gluTessEndPolygon(t);
  gluTessProperty(t, GLU_TESS_BOUNDARY_ONLY, GL_FALSE);

  printf("== property\n");
  gluGetTessProperty(t, GLU_TESS_WINDING_RULE, &got); printf("winding %d\n", (int)got);
  gluTessProperty(t, GLU_TESS_TOLERANCE, 0.25); gluGetTessProperty(t, GLU_TESS_TOLERANCE, &got); printf("tolerance %g\n", got);
  gluTessProperty(t, GLU_TESS_TOLERANCE, 0);

  printf("== error\n");
  gluTessEndPolygon(t);
  gluTessProperty(t, GLU_TESS_WINDING_RULE, 12345);

  printf("== data\n");
  gluTessCallback(t, GLU_TESS_BEGIN_DATA, (CB)onBeginData);
  gluTessCallback(t, GLU_TESS_VERTEX_DATA, (CB)onVertexData);
  gluTessCallback(t, GLU_TESS_END_DATA, (CB)onEndData);
  gluTessNormal(t, 0, 0, -1);
  gluTessBeginPolygon(t, tag); contour(t, ell, 6); gluTessEndPolygon(t);
  gluTessNormal(t, 0, 0, 0);
  gluDeleteTess(t);

  printf("== old\n");
  t = gluNewTess();
  plain(t);
  gluBeginPolygon(t);
  { int k; for (k = 0; k < 4; k++) { V *v = vertex(outer[k][0], outer[k][1], 0); gluTessVertex(t, v->xyz, v); } }
  gluNextContour(t, GLU_INTERIOR);
  { int k; for (k = 0; k < 4; k++) { V *v = vertex(inner[k][0], inner[k][1], 0); gluTessVertex(t, v->xyz, v); } }
  gluEndPolygon(t);
  gluDeleteTess(t);
  return 0;
}
