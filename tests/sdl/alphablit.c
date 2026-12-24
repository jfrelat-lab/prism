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
#include <string.h>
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

  /*
   * Per-surface alpha between two surfaces of ONE RGB layout: SDL's blitters for 8888, 565 and 555, at every alpha,
   * widths odd and even, rows aligned alike and not (its 16-bit average reads two pixels at a time), with a key and without.
   */
  {
    static const Uint32 lm[6][5] = {
      { 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0 },
      { 32, 0x000000ff, 0x0000ff00, 0x00ff0000, 0 },
      { 32, 0xff000000, 0x00ff0000, 0x0000ff00, 0 },      /* the top byte is red: SDL's general blitter */
      { 16, 0xf800, 0x07e0, 0x001f, 0 },
      { 16, 0x001f, 0x07e0, 0xf800, 0 },
      { 15, 0x7c00, 0x03e0, 0x001f, 0 },
    };
    int l, A, form;
    for (l = 0; l < 6; l++)
      for (form = 0; form < 8; form++) {
        SDL_Surface *ps = SDL_CreateRGBSurface(SDL_SWSURFACE, 37, 23, lm[l][0], lm[l][1], lm[l][2], lm[l][3], 0);
        /* form & 4: onto a surface of the same layout that has an alpha channel, where there is room for one */
        SDL_Surface *pd = SDL_CreateRGBSurface(SDL_SWSURFACE, 41, 29, form & 4 && l == 5 ? 16 : lm[l][0], lm[l][1], lm[l][2], lm[l][3],
                                               form & 4 ? (l < 2 ? 0xff000000 : l == 2 ? 0xff : l == 5 ? 0x8000 : 0) : 0);
        unsigned all = 2166136261u;
        for (A = 0; A < 256; A++) {
          SDL_Rect sr = { 3, 2, 30, 20 }, dr = { 4, 5, 0, 0 };
          sr.x += form & 1; sr.w -= (form >> 1) & 1;
          fill(ps, 99 + A); fill(pd, 3000 + A);
          SDL_SetAlpha(ps, SDL_SRCALPHA, A);
          SDL_BlitSurface(ps, &sr, pd, &dr);
          all = (all ^ hash(pd)) * 16777619u;
          if (A == 128 || A == 77) printf("layout %d form %d alpha %d  %08x\n", l, form, A, hash(pd));
        }
        printf("layout %d form %d all  %08x\n", l, form, all);
        fill(ps, 5); fill(pd, 6);
        { Uint32 k = 0; memcpy(&k, (Uint8 *)ps->pixels + 8 * ps->pitch + 10 * ps->format->BytesPerPixel, ps->format->BytesPerPixel); SDL_SetColorKey(ps, SDL_SRCCOLORKEY, k); }
        SDL_SetAlpha(ps, SDL_SRCALPHA, 77);
        SDL_BlitSurface(ps, NULL, pd, NULL);
        printf("layout %d form %d key  %08x\n", l, form, hash(pd));
        SDL_FreeSurface(ps); SDL_FreeSurface(pd);
      }
  }
  /*
   * Per-PIXEL alpha: sources with an alpha channel under SDL_SRCALPHA (the per-surface alpha and the
   * colour key must not matter), onto every destination layout SDL_CalculateAlphaBlit tells apart;
   * then the same sources copied without SDL_SRCALPHA. Some pixels are forced fully transparent and
   * fully opaque, the two values the blitters special-case.
   */
  {
    static const Uint32 sm[4][5] = {
      { 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000 },   /* ARGB, SDL_DisplayFormatAlpha's */
      { 32, 0x000000ff, 0x0000ff00, 0x00ff0000, 0xff000000 },   /* ABGR */
      { 32, 0xff000000, 0x00ff0000, 0x0000ff00, 0x000000ff },   /* RGBA */
      { 16, 0x0f00, 0x00f0, 0x000f, 0xf000 },                   /* 4444 */
    };
    static const Uint32 dm[7][5] = {
      { 8, 0, 0, 0, 0 },
      { 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0 },
      { 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000 },
      { 32, 0x000000ff, 0x0000ff00, 0x00ff0000, 0xff000000 },
      { 16, 0xf800, 0x07e0, 0x001f, 0 },
      { 16, 0x001f, 0x03e0, 0x7c00, 0 },
      { 24, 0x00ff0000, 0x0000ff00, 0x000000ff, 0 },
    };
    static const char *dn[7] = { "8-bit", "32-rgb", "32-argb", "32-abgr", "16-565", "16-b555", "24-rgb" };
    int s, mode;
    for (s = 0; s < 4; s++)
      for (d = 0; d < 7; d++)
        for (mode = 0; mode < 4; mode++) {
          SDL_Surface *ps = SDL_CreateRGBSurface(SDL_SWSURFACE, 37, 23, sm[s][0], sm[s][1], sm[s][2], sm[s][3], sm[s][4]);
          SDL_Surface *pd = SDL_CreateRGBSurface(SDL_SWSURFACE, 31, 29, dm[d][0], dm[d][1], dm[d][2], dm[d][3], dm[d][4]);
          SDL_Rect sr = { 3, 2, 30, 20 }, dr = { -4, 5, 0, 0 };
          int y;
          if (dm[d][0] == 8) SDL_SetColors(pd, colors, 0, 256);
          fill(ps, 99 + s);
          fill(pd, 2000 + d);
          for (y = 0; y < ps->h; y += 3) {         /* columns of alpha 0 and alpha max */
            Uint8 *row = (Uint8 *)ps->pixels + y * ps->pitch;
            int bpp = ps->format->BytesPerPixel;
            Uint32 p0, p1;
            memcpy(&p0, row + 5 * bpp, bpp); memcpy(&p1, row + 6 * bpp, bpp);
            p0 &= ~sm[s][4]; p1 |= sm[s][4];
            memcpy(row + 5 * bpp, &p0, bpp); memcpy(row + 6 * bpp, &p1, bpp);
          }
          SDL_SetColorKey(ps, mode == 2 ? SDL_SRCCOLORKEY : 0, mode == 2 ? *(Uint32 *)((Uint8 *)ps->pixels + 8 * ps->pitch + 4 * ps->format->BytesPerPixel) : 0);
          if (mode == 3) SDL_SetAlpha(ps, 0, 255);
          else SDL_SetAlpha(ps, SDL_SRCALPHA, mode == 1 ? 128 : 255);
          SDL_BlitSurface(ps, &sr, pd, &dr);
          printf("pixel %d -> %-7s %s  rect %d,%d %dx%d  %08x\n", s, dn[d], mode == 3 ? "copy " : mode == 2 ? "key  " : mode == 1 ? "a=128" : "a=255",
                 dr.x, dr.y, dr.w, dr.h, hash(pd));
          SDL_FreeSurface(ps);
          SDL_FreeSurface(pd);
        }
  }
  /*
   * SDL_SRCALPHA from birth: what SDL_CreateRGBSurface sets for a mask with alpha, and what
   * SDL_ConvertSurface carries over -- flags, per-surface alpha, colour key, clip and pixels of the new
   * surface, and the source's own state afterwards -- then the new surface blitted untouched.
   */
  {
    static const Uint32 fm[7][5] = {
      { 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000 },
      { 32, 0x000000ff, 0x0000ff00, 0x00ff0000, 0xff000000 },
      { 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0 },
      { 16, 0x0f00, 0x00f0, 0x000f, 0xf000 },
      { 16, 0xf800, 0x07e0, 0x001f, 0 },
      { 24, 0x00ff0000, 0x0000ff00, 0x000000ff, 0 },
      { 8, 0, 0, 0, 0 },
    };
    const Uint32 seen = SDL_SRCALPHA | SDL_SRCCOLORKEY;
    int s, m;
    for (s = 0; s < 7; s++)
      for (d = 0; d < 6; d++)
        for (m = 0; m < 6; m++) {        /* 0 untouched, 1 alpha 128, 2 alpha off, 3 key, 4 key asked for, 5 key + alpha */
          SDL_Surface *ps = SDL_CreateRGBSurface(SDL_SWSURFACE, 19, 13, fm[s][0], fm[s][1], fm[s][2], fm[s][3], fm[s][4]);
          SDL_Surface *pf = SDL_CreateRGBSurface(SDL_SWSURFACE, 19, 13, fm[d][0], fm[d][1], fm[d][2], fm[d][3], fm[d][4]);
          SDL_Surface *c;
          SDL_Rect clip = { 2, 1, 9, 7 };
          Uint32 key = 0;
          if (fm[s][0] == 8) SDL_SetColors(ps, colors, 0, 256);
          fill(ps, 300 + s);
          fill(pf, 400 + d);
          if (m == 0 && d == 0) printf("create %d: flags %x alpha %d\n", s, (unsigned)(ps->flags & seen), ps->format->alpha);
          memcpy(&key, (Uint8 *)ps->pixels + 4 * ps->pitch + 5 * ps->format->BytesPerPixel, ps->format->BytesPerPixel);
          if (m == 1 || m == 5) SDL_SetAlpha(ps, SDL_SRCALPHA, 128);
          if (m == 2) SDL_SetAlpha(ps, 0, 0);
          if (m >= 3) SDL_SetColorKey(ps, SDL_SRCCOLORKEY, key);
          ps->clip_rect = clip;
          c = SDL_ConvertSurface(ps, pf->format, m == 4 ? SDL_SRCCOLORKEY : 0);
          printf("convert %d->%d m%d: flags %x alpha %d key %x clip %d,%d %dx%d px %08x src %x %d %x", s, d, m,
                 (unsigned)(c->flags & seen), c->format->alpha, (unsigned)((c->flags & SDL_SRCCOLORKEY) ? c->format->colorkey : 0),
                 c->clip_rect.x, c->clip_rect.y, c->clip_rect.w, c->clip_rect.h, hash(c),
                 (unsigned)(ps->flags & seen), ps->format->alpha, (unsigned)ps->format->colorkey);
          SDL_BlitSurface(c, NULL, pf, NULL);
          printf(" blit %08x", hash(pf));
          printf("\n");
          SDL_FreeSurface(c); SDL_FreeSurface(pf); SDL_FreeSurface(ps);
        }
  }
  /* Colours to pixels and back in every layout: channels at any shift, alpha masked, a surface's own palette. */
  {
    static const Uint32 fm[8][5] = {
      { 32, 0xff000000, 0x00ff0000, 0x0000ff00, 0x000000ff },
      { 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000 },
      { 32, 0x000000ff, 0x0000ff00, 0x00ff0000, 0 },
      { 24, 0x00ff0000, 0x0000ff00, 0x000000ff, 0 },
      { 16, 0xf800, 0x07e0, 0x001f, 0 },
      { 16, 0x7c00, 0x03e0, 0x001f, 0x8000 },
      { 16, 0x0f00, 0x00f0, 0x000f, 0xf000 },
      { 8, 0, 0, 0, 0 },
    };
    static const Uint8 px[6][4] = { { 0x81, 0x92, 0xa3, 0xb4 }, { 255, 255, 255, 0 }, { 0, 0, 0, 255 }, { 1, 2, 3, 4 }, { 200, 100, 50, 127 }, { 7, 248, 131, 128 } };
    int k, c;
    for (k = 0; k < 8; k++) {
      SDL_Surface *t = SDL_CreateRGBSurface(SDL_SWSURFACE, 4, 4, fm[k][0], fm[k][1], fm[k][2], fm[k][3], fm[k][4]);
      SDL_Surface *other = SDL_CreateRGBSurface(SDL_SWSURFACE, 4, 4, 8, 0, 0, 0, 0);
      if (fm[k][0] == 8) {                 /* the palette set last is another surface's */
        SDL_Color turned[256];
        SDL_SetColors(t, colors, 0, 256);
        for (c = 0; c < 256; c++) turned[c] = colors[255 - c];
        SDL_SetColors(other, turned, 0, 256);
      }
      for (c = 0; c < 6; c++) {
        Uint8 r, g, b, a, r2, g2, b2;
        Uint32 rgb = SDL_MapRGB(t->format, px[c][0], px[c][1], px[c][2]), rgba = SDL_MapRGBA(t->format, px[c][0], px[c][1], px[c][2], px[c][3]);
        SDL_GetRGBA(rgba, t->format, &r, &g, &b, &a);
        SDL_GetRGB(rgb, t->format, &r2, &g2, &b2);
        printf("map %d/%d: %08x %08x back %d,%d,%d,%d %d,%d,%d\n", k, c, (unsigned)rgb, (unsigned)rgba, r, g, b, a, r2, g2, b2);
      }
      SDL_FreeSurface(t); SDL_FreeSurface(other);
    }
  }
  /* No red, green or blue mask: SDL_AllocFormat's own layout, alone, with an alpha mask, and over given pixels. */
  {
    static const int depths[4] = { 15, 16, 24, 32 };
    static Uint32 given[19 * 13];
    int k, how;
    for (k = 0; k < 4; k++)
      for (how = 0; how < 3; how++) {
        const Uint32 am = how == 1 ? 0xff000000 : 0;
        SDL_Surface *t = how == 2 ? SDL_CreateRGBSurfaceFrom(given, 19, 13, depths[k], 19 * 4, 0, 0, 0, 0)
                                  : SDL_CreateRGBSurface(SDL_SWSURFACE, 19, 13, depths[k], 0, 0, 0, am);
        SDL_Surface *u = SDL_CreateRGBSurface(SDL_SWSURFACE, 19, 13, 32, 0xff0000, 0xff00, 0xff, 0xff000000);
        const SDL_PixelFormat *f = t->format;
        printf("standard %d/%d: %d bytes, %x %x %x %x, shifts %d %d %d %d, losses %d %d %d %d, flags %x, map %08x %08x", depths[k], how, f->BytesPerPixel,
               (unsigned)f->Rmask, (unsigned)f->Gmask, (unsigned)f->Bmask, (unsigned)f->Amask, f->Rshift, f->Gshift, f->Bshift, f->Ashift,
               f->Rloss, f->Gloss, f->Bloss, f->Aloss, (unsigned)(t->flags & (SDL_SRCALPHA | SDL_SRCCOLORKEY)),
               (unsigned)SDL_MapRGB(f, 0x81, 0x92, 0xa3), (unsigned)SDL_MapRGBA(f, 0x81, 0x92, 0xa3, 0xb4));
        fill(t, 500 + k); fill(u, 600 + k);
        if (how != 1) { SDL_BlitSurface(t, NULL, u, NULL); printf(" blit %08x", hash(u)); }
        printf("\n");
        SDL_FreeSurface(t); SDL_FreeSurface(u);
      }
  }
  /* Conversions to the display's layout, clip rectangles, and what the display keeps: SDL's own display has no alpha
     channel, so a pixel's alpha is not looked at after SDL_DisplayFormat. */
  {
    static const int modes[2] = { 16, 32 };
    static Uint16 ramp[3][256];
    char *title = NULL, *icon = NULL;
    int k, how, key, alpha, i;
#ifndef __PRISM__
    SDL_putenv("SDL_AUDIODRIVER=dummy");
    SDL_putenv("SDL_VIDEODRIVER=dummy");      /* this build of SDL keeps an environment of its own */
#endif
    if (SDL_Init(SDL_INIT_VIDEO) != 0) printf("init: %s\n", SDL_GetError());
    printf("no display: %d\n", SDL_DisplayFormat(SDL_CreateRGBSurface(SDL_SWSURFACE, 4, 4, 32, 0xff0000, 0xff00, 0xff, 0)) == NULL);
    for (k = 0; k < 2; k++) {
      SDL_SetVideoMode(64, 48, modes[k], SDL_SWSURFACE);
      for (how = 0; how < 4; how++) for (key = 0; key < 2; key++) for (alpha = 0; alpha < 2; alpha++) {
        SDL_Surface *t = SDL_CreateRGBSurface(SDL_SWSURFACE, 19, 13, 32, 0xff0000, 0xff00, 0xff, how & 1 ? 0xff000000 : 0), *c;
        unsigned h = 2166136261u;
        fill(t, 700 + how);
        /* a byte no mask names is copied or not by the display's own order of colours, which is not the same on both */
        if (!(how & 1)) for (i = 0; i < 19 * 13; i++) ((Uint32 *)t->pixels)[i] &= 0xffffff;
        for (i = 0; i < 19; i++) ((Uint32 *)t->pixels)[i * 3] = 0x00336699;
        if (key) SDL_SetColorKey(t, SDL_SRCCOLORKEY, 0x00336699);
        if (alpha) SDL_SetAlpha(t, SDL_SRCALPHA, 90);
        c = how & 2 ? SDL_DisplayFormatAlpha(t) : SDL_DisplayFormat(t);
        for (i = 0; i < c->w * c->h; i++) {
          const Uint8 *at = (Uint8 *)c->pixels + (i / c->w) * c->pitch + (i % c->w) * c->format->BytesPerPixel;
          Uint8 r, g, b, a;
          SDL_GetRGBA(c->format->BytesPerPixel == 2 ? *(const Uint16 *)at : *(const Uint32 *)at, c->format, &r, &g, &b, &a);
          h = (((h ^ r) * 16777619u ^ g) * 16777619u ^ b) * 16777619u;
          if (how & 2) h = (h ^ a) * 16777619u;
        }
        printf("display %d %s key %d alpha %d: %d bits, flags %x, alpha %d, %08x\n", modes[k], how & 2 ? "with alpha" : "as it is", key, alpha,
               c->format->BitsPerPixel, (unsigned)(c->flags & (SDL_SRCALPHA | SDL_SRCCOLORKEY)), c->format->alpha, h);
        SDL_FreeSurface(t); SDL_FreeSurface(c);
      }
    }
    {
      static const SDL_Rect rects[5] = { { 2, 3, 5, 6 }, { -4, -5, 10, 10 }, { 60, 40, 20, 20 }, { 70, 2, 5, 5 }, { 3, 3, 0, 4 } };
      SDL_Surface *s = SDL_GetVideoSurface();
      SDL_Rect got;
      for (i = 0; i < 6; i++) {
        const int r = SDL_SetClipRect(s, i < 5 ? &rects[i] : NULL);
        SDL_GetClipRect(s, &got);
        printf("clip %d: %d, %d %d %d %d\n", i, r, got.x, got.y, got.w, got.h);
      }
    }
    SDL_WM_SetCaption("one", NULL); SDL_WM_SetCaption("two", "small");
    SDL_WM_GetCaption(&title, &icon);
    printf("caption %s / %s\n", title, icon);
    printf("ramp %d", SDL_GetGammaRamp(ramp[0], ramp[1], ramp[2])); printf(" %04x %04x\n", ramp[0][7], ramp[2][255]);
    ramp[1][9] = 0x1234;
    printf("set %d", SDL_SetGammaRamp(NULL, ramp[1], NULL)); ramp[1][9] = 0;
    printf(" %d", SDL_GetGammaRamp(NULL, ramp[1], NULL)); printf(" %04x\n", ramp[1][9]);
    printf("events %d", SDL_EventState(SDL_KEYDOWN, SDL_QUERY)); printf(" %d", SDL_EventState(SDL_KEYDOWN, SDL_IGNORE));
    printf(" %d %d", SDL_EventState(SDL_KEYDOWN, SDL_QUERY), SDL_EventState(SDL_SYSWMEVENT, SDL_QUERY));
    printf(" %d", SDL_EventState(0xFF, SDL_IGNORE)); printf(" %d", SDL_EventState(0xFF, SDL_ENABLE)); printf(" %d\n", SDL_EventState(SDL_SYSWMEVENT, SDL_QUERY));
    printf("subsystems %x %x", (unsigned)SDL_WasInit(0), (unsigned)SDL_WasInit(SDL_INIT_CDROM));
    SDL_InitSubSystem(SDL_INIT_AUDIO); printf(" %x", (unsigned)SDL_WasInit(0)); SDL_QuitSubSystem(SDL_INIT_AUDIO); printf(" %x\n", (unsigned)SDL_WasInit(0));
    printf("audio %d\n", SDL_GetAudioStatus());
  }
  return 0;
}
