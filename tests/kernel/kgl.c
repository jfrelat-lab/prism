/*
 * OpenGL in a process with a display (docs/ARCHITECTURE.md, "A display"): what gl.js drew must reach the
 * control block at every swap, and the keys the page queues there must reach the program. Two window
 * systems: `kgl` is SDL 2's (SDL_WINDOW_OPENGL, SDL_GL_SwapWindow; Neverball's), `kgl glut` GLUT's
 * (glutSwapBuffers; the Mesa demos'). Both clear a 32x16 window to blue and, through a scissor, all but its
 * first column to yellow. tools/gate-hle-display.mjs runs it.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <GL/gl.h>

static void draw(void) {
  glViewport(0, 0, 32, 16);
  glDisable(GL_SCISSOR_TEST);
  glClearColor(0, 0, 1, 1);
  glClear(GL_COLOR_BUFFER_BIT);
  glEnable(GL_SCISSOR_TEST);
  glScissor(1, 0, 31, 16);
  glClearColor(1, 1, 0, 1);
  glClear(GL_COLOR_BUFFER_BIT);
}

#ifdef KGL_GLUT
#include <GL/glut.h>

static void display(void) { draw(); glutSwapBuffers(); }
static void key(unsigned char k, int x, int y) {
  (void)x; (void)y;
  printf("key %c\n", k);
  if (k == 'q') exit(0);
}
static void idle(void) { glutPostRedisplay(); }

int main(int argc, char **argv) {
  glutInit(&argc, argv);
  glutInitDisplayMode(GLUT_RGB | GLUT_DOUBLE);
  glutInitWindowSize(32, 16);
  glutCreateWindow("kgl");
  glutDisplayFunc(display);
  glutKeyboardFunc(key);
  glutIdleFunc(idle);
  glutMainLoop();
  return 0;
}
#else
#include <SDL2/SDL.h>

int main(void) {
  if (SDL_Init(SDL_INIT_VIDEO) != 0) { printf("SDL_Init: %s\n", SDL_GetError()); return 1; }
  SDL_Window *w = SDL_CreateWindow("kgl", 0, 0, 32, 16, SDL_WINDOW_OPENGL);
  if (!w || !SDL_GL_CreateContext(w)) { printf("no GL window: %s\n", SDL_GetError()); return 1; }
  for (;;) {
    draw();
    SDL_GL_SwapWindow(w);
    SDL_Event e;
    while (SDL_PollEvent(&e)) {
      if (e.type != SDL_KEYDOWN) continue;
      printf("key %c\n", (char)e.key.keysym.sym);
      if (e.key.keysym.sym == SDLK_q) { SDL_Quit(); return 0; }
    }
  }
}
#endif
