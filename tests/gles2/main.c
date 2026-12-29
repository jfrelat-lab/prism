/* main.c -- PRISM's side of tests/gles2: queries.c asked once in a GLUT window's context (gles2 environment).
 * oracle.c is Mesa's side (tools/gate-gles2.mjs). */
#include <GL/glut.h>
void queries(void);
static void display(void) {
  queries();
  glutSwapBuffers();
}
int main(int argc, char **argv) {
  glutInit(&argc, argv);
  glutInitWindowSize(32, 32);
  glutInitDisplayMode(GLUT_RGBA | GLUT_DEPTH | GLUT_DOUBLE);
  glutCreateWindow("gles2");
  glutDisplayFunc(display);
  glutMainLoop();
  return 0;
}
