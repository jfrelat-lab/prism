/*
 * images.c -- SDL_image, SDL_ttf and SDL_gfx, for tools/gate-sdl-images.mjs: each picture named on the command line,
 * then a font's text and SDL_gfx's shapes, zooms, rotations and filters. One line each; the pixels go to out.bin.
 */
#include <stdio.h>
#include <string.h>
#include "SDL.h"
#include "SDL_image.h"
#include "SDL_ttf.h"
#include "SDL_gfxPrimitives.h"
#include "SDL_rotozoom.h"
#include "SDL_imageFilter.h"
#include "SDL_gfxBlitFunc.h"

static FILE *out;

static void show(const char *what, SDL_Surface *s)
{
    int y, i;
    const SDL_PixelFormat *f;
    if (!s) { printf("%s: %s\n", what, SDL_GetError()); return; }
    f = s->format;
    printf("%s: %dx%d %d bits, masks %08x %08x %08x %08x, key %d %x, alpha %d %d, colours %d\n", what, s->w, s->h, f->BitsPerPixel, f->Rmask, f->Gmask, f->Bmask, f->Amask,
        (s->flags & SDL_SRCCOLORKEY) != 0, s->flags & SDL_SRCCOLORKEY ? f->colorkey : 0, (s->flags & SDL_SRCALPHA) != 0, f->alpha, f->palette ? f->palette->ncolors : 0);
    if (f->palette) for (i = 0; i < f->palette->ncolors; i++) fwrite(&f->palette->colors[i], 1, 3, out);
    for (y = 0; y < s->h; y++) fwrite((Uint8 *)s->pixels + y * s->pitch, f->BytesPerPixel, s->w, out);
}

static void done(const char *what, SDL_Surface *s) { show(what, s); if (s) SDL_FreeSurface(s); }

int main(int argc, char **argv)
{
    static const char *xpm[] = { "4 3 3 1", "  c None", "a c #ff8000", "b c blue", "a bb", " aa ", "bb a" };
    static const SDL_Color white = { 255, 255, 255 }, red = { 200, 30, 40 };
    int i, w, h;
    char what[80];
    SDL_Surface *s, *t;
    TTF_Font *font;
    out = fopen("out.bin", "wb");
    if (SDL_Init(SDL_INIT_NOPARACHUTE) < 0) return 1;
    printf("init %x\n", IMG_Init(IMG_INIT_PNG | IMG_INIT_JPG));
    for (i = 2; i < argc; i++) {
        SDL_RWops *rw = SDL_RWFromFile(argv[i], "rb");
        printf("%d: gif %d png %d jpg %d bmp %d tell %d\n", i, IMG_isGIF(rw), IMG_isPNG(rw), IMG_isJPG(rw), IMG_isBMP(rw), SDL_RWtell(rw));
        SDL_RWclose(rw);
        sprintf(what, "picture %d", i);
        done(what, IMG_Load(argv[i]));
    }
    done("no file", IMG_Load("nothing.png"));
    done("xpm", IMG_ReadXPMFromArray((char **)xpm));

    if (TTF_Init() < 0 || !(font = TTF_OpenFont(argv[1], 17))) { printf("font: %s\n", SDL_GetError()); return 1; }
    TTF_SizeUTF8(font, "Frozen \xc3\xa9t\xc3\xa9 AVA", &w, &h);
    printf("font: height %d ascent %d descent %d skip %d, size %d %d, %s %s\n", TTF_FontHeight(font), TTF_FontAscent(font), TTF_FontDescent(font), TTF_FontLineSkip(font), w, h, TTF_FontFaceFamilyName(font), TTF_FontFaceStyleName(font));
    done("solid", TTF_RenderUTF8_Solid(font, "Frozen \xc3\xa9t\xc3\xa9 AVA", white));
    done("shaded", TTF_RenderUTF8_Shaded(font, "Frozen \xc3\xa9t\xc3\xa9 AVA", white, red));
    done("blended", TTF_RenderText_Blended(font, "0123 fly", red));
    TTF_SetFontStyle(font, TTF_STYLE_BOLD | TTF_STYLE_ITALIC | TTF_STYLE_UNDERLINE);
    done("styled", TTF_RenderText_Blended(font, "0123 fly", red));
    TTF_SetFontStyle(font, TTF_STYLE_NORMAL); TTF_SetFontOutline(font, 2);
    done("outline", TTF_RenderText_Blended(font, "Ag", white));
    TTF_CloseFont(font);
    TTF_Quit();

    s = SDL_CreateRGBSurface(SDL_SWSURFACE, 160, 120, 32, 0xff0000, 0xff00, 0xff, 0xff000000);
    SDL_FillRect(s, NULL, 0xff203040);
    boxRGBA(s, 10, 10, 60, 40, 255, 0, 0, 128); circleRGBA(s, 80, 60, 30, 0, 255, 0, 255); aacircleRGBA(s, 80, 60, 40, 255, 255, 0, 200);
    filledEllipseRGBA(s, 120, 80, 25, 15, 0, 128, 255, 90); aalineRGBA(s, 3, 110, 150, 7, 255, 255, 255, 255); thickLineRGBA(s, 5, 5, 100, 100, 6, 90, 60, 200, 180);
    filledPieRGBA(s, 40, 80, 25, 30, 200, 200, 100, 50, 255); roundedBoxRGBA(s, 100, 10, 150, 40, 8, 250, 250, 250, 100); stringRGBA(s, 20, 100, "SDL_gfx", 255, 255, 255, 255);
    { static const Sint16 bx[4] = { 5, 50, 110, 155 }, by[4] = { 60, 5, 118, 30 }, px[5] = { 60, 90, 100, 75, 50 }, py[5] = { 50, 55, 80, 95, 70 };
      bezierRGBA(s, bx, by, 4, 12, 255, 0, 255, 255); aapolygonRGBA(s, px, py, 5, 255, 255, 255, 255); filledPolygonRGBA(s, px, py, 5, 10, 200, 100, 70); }
    show("shapes", s);
    done("rotozoom", rotozoomSurface(s, 33.0, 1.4, 1)); done("rotozoom, not smooth", rotozoomSurface(s, -70.0, 0.6, 0));
    done("zoom", zoomSurface(s, 0.5, 1.7, 1)); done("shrink", shrinkSurface(s, 2, 3)); done("quarter turn", rotateSurface90Degrees(s, 1));
    t = SDL_CreateRGBSurface(SDL_SWSURFACE, 160, 120, 32, 0xff0000, 0xff00, 0xff, 0xff000000);
    SDL_gfxSetAlpha(s, 100); SDL_gfxBlitRGBA(s, NULL, t, NULL); show("gfx blit", t);
    SDL_imageFilterMMXoff();
    { static unsigned char a[4096], b[4096], c[4096];
      for (i = 0; i < 4096; i++) { a[i] = i * 7; b[i] = i * 13 + (i >> 5); }
      SDL_imageFilterAdd(a, b, c, 4096); fwrite(c, 1, 4096, out); SDL_imageFilterMean(a, b, c, 4096); fwrite(c, 1, 4096, out); SDL_imageFilterSub(a, b, c, 4096); fwrite(c, 1, 4096, out);
      SDL_imageFilterMultByByte(a, c, 4096, 3); fwrite(c, 1, 4096, out); SDL_imageFilterSobelX(a, c, 64, 64); fwrite(c, 1, 4096, out); SDL_imageFilterNormalizeLinear(a, c, 4096, 10, 200, 0, 255); fwrite(c, 1, 4096, out); }
    fclose(out);
    printf("done\n");
    return 0;
}
