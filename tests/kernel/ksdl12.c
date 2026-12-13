/*
 * SDL 1.2 in a process with a display (docs/ARCHITECTURE.md, "A display"): `ksdl12 8` draws an 8-bit
 * surface with a palette, `ksdl12 32` a 32-bit one, `ksdl12 gl` through OpenGL -- index 1 or blue in the
 * first column, index 2 or yellow elsewhere -- and prints the keys and the click it gets. It first loads a
 * BMP it wrote itself with fopen: SDL's file access must reach the kernel's files.
 * tools/gate-hle-display.mjs runs it.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <SDL.h>
#include <GL/gl.h>

static void le(unsigned char *p, unsigned v) { p[0] = v; p[1] = v >> 8; p[2] = v >> 16; p[3] = v >> 24; }

/* A 2x1 24-bit BMP: blue, then red. */
static void bmp(void) {
  unsigned char b[62];
  FILE *f = fopen("ksdl12.bmp", "wb");
  SDL_Surface *s;
  Uint8 r, g, bl;
  memset(b, 0, sizeof b);
  b[0] = 'B'; b[1] = 'M'; le(b + 2, 62); le(b + 10, 54); le(b + 14, 40); le(b + 18, 2); le(b + 22, 1);
  b[26] = 1; b[28] = 24; le(b + 34, 8);
  b[54] = 255; b[59] = 255;
  fwrite(b, 1, sizeof b, f);
  fclose(f);
  s = SDL_LoadBMP("ksdl12.bmp");
  remove("ksdl12.bmp");
  if (!s) { printf("SDL_LoadBMP: %s\n", SDL_GetError()); return; }
  {
    unsigned char *p = (unsigned char *)s->pixels + s->format->BytesPerPixel;
    Uint32 v = p[0] | p[1] << 8 | p[2] << 16;
    SDL_GetRGB(v, s->format, &r, &g, &bl);
    printf("SDL_LoadBMP %dx%d, second pixel %d,%d,%d\n", s->w, s->h, r, g, bl);
  }
}

int main(int argc, char **argv) {
  const char *mode = argc > 1 ? argv[1] : "8";
  int gl = !strcmp(mode, "gl"), x, y;
  SDL_Surface *s;
  if (SDL_Init(SDL_INIT_VIDEO) < 0) { printf("SDL_Init: %s\n", SDL_GetError()); return 1; }
  bmp();
  s = SDL_SetVideoMode(64, 48, gl ? 0 : atoi(mode), gl ? SDL_OPENGL : 0);
  if (!s) { printf("SDL_SetVideoMode: %s\n", SDL_GetError()); return 1; }
  if (!strcmp(mode, "8")) {
    SDL_Color c[2] = { { 0, 0, 255, 0 }, { 255, 255, 0, 0 } };
    SDL_SetColors(s, c, 1, 2);
  }
  for (;;) {
    SDL_Event e;
    if (gl) {
      glDisable(GL_SCISSOR_TEST); glClearColor(0, 0, 1, 1); glClear(GL_COLOR_BUFFER_BIT);
      glEnable(GL_SCISSOR_TEST); glScissor(1, 0, 63, 48); glClearColor(1, 1, 0, 1); glClear(GL_COLOR_BUFFER_BIT);
      SDL_GL_SwapBuffers();
    } else {
      Uint32 blue = s->format->BitsPerPixel == 8 ? 1 : SDL_MapRGB(s->format, 0, 0, 255);
      Uint32 yellow = s->format->BitsPerPixel == 8 ? 2 : SDL_MapRGB(s->format, 255, 255, 0);
      for (y = 0; y < 48; y++)
        for (x = 0; x < 64; x++) {
          Uint8 *p = (Uint8 *)s->pixels + y * s->pitch + x * s->format->BytesPerPixel;
          if (s->format->BytesPerPixel == 1) *p = x ? yellow : blue; else *(Uint32 *)p = x ? yellow : blue;
        }
      SDL_Flip(s);
    }
    while (SDL_PollEvent(&e)) {
      if (e.type == SDL_MOUSEBUTTONDOWN) printf("button %d at %d,%d\n", e.button.button, e.button.x, e.button.y);
      if (e.type != SDL_KEYDOWN) continue;
      printf("key %s\n", SDL_GetKeyName(e.key.keysym.sym));
      if (e.key.keysym.sym == SDLK_q) { SDL_Quit(); return 0; }
    }
  }
}
