/*
 * sdl12-capture.c -- record what an SDL 1.2 program shows, from outside it. For tools/gate-chocdoom-pixels.mjs.
 *
 * Preloaded (LD_PRELOAD) into a program built from unmodified source against the real SDL 1.2 (on
 * this Debian, sdl12-compat), it stands in front of the calls by which a program publishes its
 * display -- SDL_Flip, SDL_UpdateRect(s), and SDL_SetColors on the display surface, which in 8-bit
 * mode IS a repaint -- and writes one line per DISTINCT picture: an FNV-1a hash of the picture as
 * RGB triples, whatever the surface's depth and masks, so two SDLs that lay a 32-bit pixel out
 * differently still hash the same picture alike. Nothing of the picture itself is kept.
 *
 *   SDL12_CAPTURE_OUT=<file>   where the hashes go (the first line describes the display)
 *   SDL12_CAPTURE_STOP=n       leave after n distinct pictures
 *   SDL12_CAPTURE_DUMP=a-b     for debugging: write distinct pictures a..b as dump-<n>.ppm
 *
 *   gcc -shared -fPIC -o sdl12-capture.so sdl12-capture.c -I/usr/include/SDL -ldl
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "SDL.h"

static FILE *out;
static int distinct, stop_at, started;
static unsigned last = 0;
static int dump_from = -1, dump_to = -1;

static void dump(SDL_Surface *s, int n) {
  char name[64];
  FILE *f;
  int x, y;
  snprintf(name, sizeof name, "dump-%d.ppm", n);
  f = fopen(name, "wb");
  fprintf(f, "P6\n%d %d\n255\n", s->w, s->h);
  for (y = 0; y < s->h; y++) {
    const Uint8 *row = (const Uint8 *)s->pixels + y * s->pitch;
    for (x = 0; x < s->w; x++) {
      Uint32 p = s->format->BytesPerPixel == 1 ? row[x] : s->format->BytesPerPixel == 2 ? ((const Uint16 *)row)[x] : ((const Uint32 *)row)[x];
      Uint8 rgb[3];
      SDL_GetRGB(p, s->format, &rgb[0], &rgb[1], &rgb[2]);
      fwrite(rgb, 1, 3, f);
    }
  }
  fclose(f);
}

static void start(SDL_Surface *s) {
  const char *o = getenv("SDL12_CAPTURE_OUT"), *st = getenv("SDL12_CAPTURE_STOP");
  started = 1;
  out = o ? fopen(o, "w") : stdout;
  stop_at = st ? atoi(st) : 0;
  if (getenv("SDL12_CAPTURE_DUMP")) sscanf(getenv("SDL12_CAPTURE_DUMP"), "%d-%d", &dump_from, &dump_to);
  fprintf(out, "display %dx%d %d-bit\n", s->w, s->h, s->format->BitsPerPixel);
}

static void record(SDL_Surface *s) {
  unsigned h = 2166136261u;
  int x, y;
  if (!s || s != SDL_GetVideoSurface()) return;
  if (!started) start(s);
  if (SDL_MUSTLOCK(s)) SDL_LockSurface(s);
  for (y = 0; y < s->h; y++) {
    const Uint8 *row = (const Uint8 *)s->pixels + y * s->pitch;
    for (x = 0; x < s->w; x++) {
      Uint32 p = 0;
      Uint8 rgb[3];
      int k;
      switch (s->format->BytesPerPixel) {
        case 1: p = row[x]; break;
        case 2: p = ((const Uint16 *)row)[x]; break;
        case 3: p = row[3 * x] | (row[3 * x + 1] << 8) | (row[3 * x + 2] << 16); break;
        default: p = ((const Uint32 *)row)[x]; break;
      }
      SDL_GetRGB(p, s->format, &rgb[0], &rgb[1], &rgb[2]);
      for (k = 0; k < 3; k++) h = (h ^ rgb[k]) * 16777619u;
    }
  }
  if (SDL_MUSTLOCK(s)) SDL_UnlockSurface(s);
  if (distinct && h == last) return;
  last = h;
  fprintf(out, "%d %08x\n", distinct, h);
  if (distinct >= dump_from && distinct <= dump_to) dump(s, distinct);
  fflush(out);
  if (stop_at && ++distinct >= stop_at) { fclose(out); _exit(0); }
  if (!stop_at) distinct++;
}

int SDL_Flip(SDL_Surface *s) {
  static int (*real)(SDL_Surface *);
  int r;
  if (!real) real = (int (*)(SDL_Surface *))dlsym(RTLD_NEXT, "SDL_Flip");
  r = real(s);
  record(s);
  return r;
}

void SDL_UpdateRect(SDL_Surface *s, Sint32 x, Sint32 y, Uint32 w, Uint32 h) {
  static void (*real)(SDL_Surface *, Sint32, Sint32, Uint32, Uint32);
  if (!real) real = (void (*)(SDL_Surface *, Sint32, Sint32, Uint32, Uint32))dlsym(RTLD_NEXT, "SDL_UpdateRect");
  real(s, x, y, w, h);
  record(s);
}

void SDL_UpdateRects(SDL_Surface *s, int n, SDL_Rect *rects) {
  static void (*real)(SDL_Surface *, int, SDL_Rect *);
  if (!real) real = (void (*)(SDL_Surface *, int, SDL_Rect *))dlsym(RTLD_NEXT, "SDL_UpdateRects");
  real(s, n, rects);
  record(s);
}

int SDL_SetColors(SDL_Surface *s, SDL_Color *colors, int first, int n) {
  static int (*real)(SDL_Surface *, SDL_Color *, int, int);
  int r;
  if (!real) real = (int (*)(SDL_Surface *, SDL_Color *, int, int))dlsym(RTLD_NEXT, "SDL_SetColors");
  r = real(s, colors, first, n);
  record(s);
  return r;
}
