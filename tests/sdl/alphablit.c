/*
 * alphablit.c -- SDL_BlitSurface with per-surface alpha (SDL_SetAlpha), for tools/gate-sdl12-alphablit.mjs.
 *
 * A 32-bit source with no alpha channel (DOSBox's splash: R in the low byte) is blended onto four
 * destinations -- 8-bit with a palette, 32-bit in the other byte order, 32-bit with an alpha channel,
 * 16-bit 565 -- at several alphas, with clipped and offset rectangles, with and without a colour key.
 * Each blit prints a hash of the destination's pixels and the rectangle SDL gave back. Built against
 * SDL 1.2.15 by gcc and against PRISM's sdl12 environment, the outputs must be identical.
 */
#include <stdio.h>
#include "SDL.h"

static unsigned seed = 12345;
static unsigned rnd(void) { seed = seed * 1103515245u + 12345u; return seed >> 8; }

static unsigned hash(SDL_Surface *s) {
  unsigned h = 2166136261u;
  int y, x;
  for (y = 0; y < s->h; y++) {
    const unsigned char *row = (const unsigned char *)s->pixels + y * s->pitch;
    for (x = 0; x < s->w * s->format->BytesPerPixel; x++) h = (h ^ row[x]) * 16777619u;
  }
  return h;
}

static void fill(SDL_Surface *s, unsigned with) {
  int y, x;
  seed = with;
  for (y = 0; y < s->h; y++) {
    unsigned char *row = (unsigned char *)s->pixels + y * s->pitch;
    for (x = 0; x < s->w * s->format->BytesPerPixel; x++) row[x] = (unsigned char)rnd();
  }
}

int main(void) {
  static const int alphas[] = { 0, 1, 64, 127, 128, 200, 254 };
  SDL_Surface *dst[4];
  const char *names[4] = { "8-bit", "32-bgr", "32-argb", "16-565" };
  SDL_Color colors[256];
  SDL_Surface *src;
  int d, a, k, i;

  src = SDL_CreateRGBSurface(SDL_SWSURFACE, 37, 23, 32, 0x000000ff, 0x0000ff00, 0x00ff0000, 0);
  dst[0] = SDL_CreateRGBSurface(SDL_SWSURFACE, 31, 29, 8, 0, 0, 0, 0);
  dst[1] = SDL_CreateRGBSurface(SDL_SWSURFACE, 31, 29, 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0);
  dst[2] = SDL_CreateRGBSurface(SDL_SWSURFACE, 31, 29, 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000);
  dst[3] = SDL_CreateRGBSurface(SDL_SWSURFACE, 31, 29, 16, 0xf800, 0x07e0, 0x001f, 0);
  seed = 777;
  for (i = 0; i < 256; i++) { colors[i].r = rnd(); colors[i].g = rnd(); colors[i].b = rnd(); colors[i].unused = 0; }
  for (i = 192; i < 256; i++) colors[i] = colors[i - 192];   /* ties: SDL_FindColor keeps the first */
  SDL_SetColors(dst[0], colors, 0, 256);

  for (d = 0; d < 4; d++)
    for (k = 0; k < 2; k++)
      for (a = 0; a < (int)(sizeof alphas / sizeof alphas[0]); a++) {
        SDL_Rect sr = { 3, 2, 30, 20 }, dr = { -4, 5, 0, 0 };
        fill(src, 99);
        fill(dst[d], 1000 + d);
        if (k) SDL_SetColorKey(src, SDL_SRCCOLORKEY, *(Uint32 *)((Uint8 *)src->pixels + 8 * src->pitch + 4 * 10));
        else SDL_SetColorKey(src, 0, 0);
        SDL_SetAlpha(src, SDL_SRCALPHA, alphas[a]);
        SDL_BlitSurface(src, &sr, dst[d], &dr);
        printf("%-7s key=%d alpha=%3d  rect %d,%d %dx%d  %08x\n", names[d], k, alphas[a], dr.x, dr.y, dr.w, dr.h, hash(dst[d]));
      }
  return 0;
}
