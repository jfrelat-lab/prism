/*
 * indices.c -- the same index arrays drawn again, as Doom 3 draws its surfaces, for tools/gate-webgl-stream.mjs.
 *
 * Whatever buffer WebGL takes a draw's indices from, they must be the program's bytes at that draw -- what a
 * cache of index lists on the GPU has to get right. Each draw below names what it tests of that: the same
 * array again, one index changed at its end and at its start, the same place with fewer indices, the same
 * indices at another place, 16-bit indices -- by an ARB program pair and by the fixed function, both from a
 * vertex buffer object (the only draws whose indices go to WebGL as the program gave them).
 */
#define GL_GLEXT_PROTOTYPES
#include <GL/glut.h>
#include <GL/glext.h>
#include <string.h>

#define N 9                                   /* a grid of N x N vertices */
#define T ((N - 1) * (N - 1) * 6)            /* its triangles' indices */

static GLfloat grid[N * N][3];
static GLuint idx[T], twin[T];
static GLushort idx16[T];

static void draws(void) {
  glDrawElements(GL_TRIANGLES, T, GL_UNSIGNED_INT, idx);        /* first sight */
  glDrawElements(GL_TRIANGLES, T, GL_UNSIGNED_INT, idx);        /* the same bytes again */
  idx[T - 1] = 0;                                               /* the last index changed */
  glDrawElements(GL_TRIANGLES, T, GL_UNSIGNED_INT, idx);
  idx[0] = N * N - 1;                                           /* the first one */
  glDrawElements(GL_TRIANGLES, T, GL_UNSIGNED_INT, idx);
  glDrawElements(GL_TRIANGLES, T / 2, GL_UNSIGNED_INT, idx);    /* the same place, half the indices */
  glDrawElements(GL_TRIANGLES, T, GL_UNSIGNED_INT, twin);       /* the first draw's indices, elsewhere */
  glDrawElements(GL_TRIANGLES, T, GL_UNSIGNED_SHORT, idx16);    /* 16-bit */
  idx16[T / 2] = 1;
  glDrawElements(GL_TRIANGLES, T, GL_UNSIGNED_SHORT, idx16);    /* one 16-bit index changed in the middle */
}

static void display(void) {
  static const char *vp = "!!ARBvp1.0\nOPTION ARB_position_invariant;\nMOV result.color, {1, 0.5, 0, 1};\nEND\n";
  static const char *fp = "!!ARBfp1.0\nMOV result.color, fragment.color;\nEND\n";
  GLuint prog[2], b;
  for (int j = 0; j < N; j++) for (int i = 0; i < N; i++) { grid[j * N + i][0] = i / 4.0f - 1; grid[j * N + i][1] = j / 4.0f - 1; grid[j * N + i][2] = 0; }
  int k = 0;
  for (int j = 0; j + 1 < N; j++) for (int i = 0; i + 1 < N; i++) {
    GLuint a = j * N + i;
    idx[k++] = a; idx[k++] = a + 1; idx[k++] = a + N;
    idx[k++] = a + 1; idx[k++] = a + N + 1; idx[k++] = a + N;
  }
  memcpy(twin, idx, sizeof idx);
  for (k = 0; k < T; k++) idx16[k] = (GLushort)idx[k];
  glGenBuffers(1, &b);
  glBindBuffer(GL_ARRAY_BUFFER, b);
  glBufferData(GL_ARRAY_BUFFER, sizeof grid, grid, GL_STATIC_DRAW);
  glVertexPointer(3, GL_FLOAT, 0, 0);
  glEnableClientState(GL_VERTEX_ARRAY);
  glClear(GL_COLOR_BUFFER_BIT);

  glGenProgramsARB(2, prog);
  glBindProgramARB(GL_VERTEX_PROGRAM_ARB, prog[0]);
  glProgramStringARB(GL_VERTEX_PROGRAM_ARB, GL_PROGRAM_FORMAT_ASCII_ARB, (GLsizei)strlen(vp), vp);
  glBindProgramARB(GL_FRAGMENT_PROGRAM_ARB, prog[1]);
  glProgramStringARB(GL_FRAGMENT_PROGRAM_ARB, GL_PROGRAM_FORMAT_ASCII_ARB, (GLsizei)strlen(fp), fp);
  glEnable(GL_VERTEX_PROGRAM_ARB); glEnable(GL_FRAGMENT_PROGRAM_ARB);
  draws();
  glDisable(GL_VERTEX_PROGRAM_ARB); glDisable(GL_FRAGMENT_PROGRAM_ARB);

  /* the fixed function, the arrays restored first */
  memcpy(idx, twin, sizeof idx);
  for (k = 0; k < T; k++) idx16[k] = (GLushort)idx[k];
  glColor3f(0, 0.5f, 1);
  draws();
  glutSwapBuffers();
}

int main(int argc, char **argv) {
  glutInit(&argc, argv);
  glutInitDisplayMode(GLUT_RGB | GLUT_DOUBLE);
  glutInitWindowSize(64, 64);
  glutCreateWindow("indices");
  glutDisplayFunc(display);
  glutMainLoop();
  return 0;
}
