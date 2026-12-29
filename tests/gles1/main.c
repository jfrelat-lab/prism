/* main.c -- PRISM's side of tests/gles1: scene number argv[1] of scenes.c (MIRAGE's, as is) drawn once in a 96 x 96 GLUT
 * window, its words printed. oracle.c is Mesa's side (tools/gate-gles1.mjs). */
#include <GL/glut.h>
#include <stdio.h>
#include <stdlib.h>
extern int current;
extern char said[];
int next(void);
static void display(void) {
  next();
  printf("%s\n", said);
  glutSwapBuffers();
}
int main(int argc, char **argv) {
  glutInit(&argc, argv);
  glutInitWindowSize(96, 96);
  glutInitDisplayMode(GLUT_RGBA | GLUT_DEPTH | GLUT_STENCIL | GLUT_DOUBLE);
  glutCreateWindow("gles1");
  current = argc > 1 ? atoi(argv[1]) : 0;
  glutDisplayFunc(display);
  glutMainLoop();
  return 0;
}
