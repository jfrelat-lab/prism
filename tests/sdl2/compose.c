/*
 * compose.c -- a frame composed with SDL 2's renderer, read back pixel by pixel: every path of the software
 * renderer that src/env/sdl2-render.js transcribes. Fills in each blend mode, a clear, copies of part of a texture
 * with and without colour and alpha modulation (SDL picks a different blitter for each), copies that scale inside
 * the frame and past its edge, a source rectangle past the texture's edge, and a texture without alpha.
 *
 * Run against the real SDL 2 (SDL_VIDEODRIVER=dummy: the software renderer on an XRGB8888 window surface) and
 * through PRISM by tools/gate-sdl2-compose.mjs; every line must be the same.
 */
#include <stdio.h>
#include <SDL.h>

#define W 64
#define H 48

static Uint32 frame[W * H];

/* A source with every alpha from 0 to 255 and colours that differ by channel. */
static SDL_Texture *texture(SDL_Renderer *r, Uint32 format, int w, int h)
{
    SDL_Surface *s = SDL_CreateRGBSurfaceWithFormat(0, w, h, 32, format);
    for (int y = 0; y < h; y++) {
        Uint32 *row = (Uint32 *)((Uint8 *)s->pixels + y * s->pitch);
        for (int x = 0; x < w; x++) {
            Uint8 red = (Uint8)(x * 17 + y * 3), green = (Uint8)(255 - y * 13), blue = (Uint8)(x * y * 5);
            Uint8 alpha = (Uint8)((x + y * w) * 255 / (w * h - 1));
            if (x == 0) alpha = 0;
            if (x == w - 1) alpha = 255;
            row[x] = SDL_MapRGBA(s->format, red, green, blue, alpha);
        }
    }
    SDL_Texture *t = SDL_CreateTextureFromSurface(r, s);
    SDL_FreeSurface(s);
    return t;
}

static void dump(SDL_Renderer *r, const char *what)
{
    if (SDL_RenderReadPixels(r, NULL, SDL_PIXELFORMAT_ARGB8888, frame, W * 4) < 0) {
        printf("%s: ReadPixels failed: %s\n", what, SDL_GetError());
        return;
    }
    printf("== %s\n", what);
    for (int y = 0; y < H; y++) {
        for (int x = 0; x < W; x++) printf("%06x%c", (unsigned)(frame[y * W + x] & 0xffffff), x == W - 1 ? '\n' : ' ');
    }
}

int main(void)
{
    if (SDL_Init(SDL_INIT_VIDEO) < 0) { printf("init: %s\n", SDL_GetError()); return 1; }
    SDL_Window *win = SDL_CreateWindow("compose", 0, 0, W, H, 0);
    SDL_Renderer *r = SDL_CreateRenderer(win, -1, SDL_RENDERER_SOFTWARE);
    if (!r) { printf("renderer: %s\n", SDL_GetError()); return 1; }

    /* Fills: a clear, then one rectangle in each blend mode, half transparent, and one past the frame's corner. */
    SDL_SetRenderDrawColor(r, 10, 20, 30, 255);
    SDL_RenderClear(r);
    int modes[] = { SDL_BLENDMODE_NONE, SDL_BLENDMODE_BLEND, SDL_BLENDMODE_ADD, SDL_BLENDMODE_MOD, SDL_BLENDMODE_MUL };
    for (int k = 0; k < 5; k++) {
        SDL_SetRenderDrawBlendMode(r, modes[k]);
        SDL_SetRenderDrawColor(r, 200, 120 + 20 * k, 40 * k, 128);
        SDL_Rect a = { 4 + 11 * k, 2, 9, 20 };
        SDL_RenderFillRect(r, &a);
        SDL_SetRenderDrawColor(r, 250, 250, 250, 77);
        SDL_Rect b = { 6 + 11 * k, 8, 9, 6 };
        SDL_RenderFillRect(r, &b);
    }
    SDL_SetRenderDrawBlendMode(r, SDL_BLENDMODE_NONE);
    SDL_SetRenderDrawColor(r, 90, 60, 30, 0);
    SDL_Rect corner = { W - 5, H - 5, 20, 20 };
    SDL_RenderFillRect(r, &corner);
    dump(r, "fills");

    /* Copies of an ARGB8888 texture: plain blend, colour mod, alpha mod, both, no blending, add, mod, mul. */
    SDL_Texture *t = texture(r, SDL_PIXELFORMAT_ARGB8888, 16, 12);
    SDL_SetRenderDrawColor(r, 60, 120, 180, 255);
    SDL_RenderClear(r);
    struct { int blend, cr, cg, cb, a; } copies[] = {
        { SDL_BLENDMODE_BLEND, 255, 255, 255, 255 }, { SDL_BLENDMODE_BLEND, 200, 100, 50, 255 },
        { SDL_BLENDMODE_BLEND, 255, 255, 255, 140 }, { SDL_BLENDMODE_BLEND, 30, 220, 160, 90 },
        { SDL_BLENDMODE_NONE, 255, 255, 255, 255 }, { SDL_BLENDMODE_ADD, 255, 200, 255, 255 },
        { SDL_BLENDMODE_MOD, 255, 255, 255, 255 }, { SDL_BLENDMODE_MUL, 180, 255, 90, 200 },
    };
    for (int k = 0; k < 8; k++) {
        SDL_SetTextureBlendMode(t, copies[k].blend);
        SDL_SetTextureColorMod(t, copies[k].cr, copies[k].cg, copies[k].cb);
        SDL_SetTextureAlphaMod(t, copies[k].a);
        SDL_Rect src = { 2, 1, 13, 10 }, dst = { (k % 4) * 16, (k / 4) * 12, 13, 10 };
        SDL_RenderCopy(r, t, &src, &dst);
    }
    /* A source rectangle past the texture's corner, and a destination past the frame's. */
    SDL_SetTextureBlendMode(t, SDL_BLENDMODE_BLEND);
    SDL_SetTextureColorMod(t, 255, 255, 255);
    SDL_SetTextureAlphaMod(t, 255);
    SDL_Rect past = { 10, 8, 12, 12 }, at = { 3, 26, 12, 12 };
    SDL_RenderCopy(r, t, &past, &at);
    SDL_Rect whole = { 0, 0, 16, 12 }, out = { W - 9, H - 7, 16, 12 };
    SDL_RenderCopy(r, t, &whole, &out);
    dump(r, "copies");

    /* Scaling: up and down inside the frame, plain and modulated, and past the frame's edge (an intermediate surface). */
    SDL_SetRenderDrawColor(r, 200, 30, 90, 255);
    SDL_RenderClear(r);
    SDL_Rect up = { 1, 1, 27, 19 }, down = { 30, 2, 9, 7 }, edge = { -7, 24, 30, 21 }, edge2 = { 44, 30, 25, 25 };
    SDL_RenderCopy(r, t, NULL, &up);
    SDL_SetTextureColorMod(t, 140, 255, 200);
    SDL_RenderCopy(r, t, NULL, &down);
    SDL_RenderCopy(r, t, NULL, &edge);
    SDL_SetTextureColorMod(t, 255, 255, 255);
    SDL_RenderCopy(r, t, NULL, &edge2);
    dump(r, "scaled");

    /* A texture without alpha (XRGB8888), blended and modulated, and one copied whole onto the whole frame. */
    SDL_Texture *opaque = texture(r, SDL_PIXELFORMAT_RGB888, 16, 12);
    SDL_SetRenderDrawColor(r, 0, 0, 0, 255);
    SDL_RenderClear(r);
    SDL_SetTextureBlendMode(opaque, SDL_BLENDMODE_BLEND);
    SDL_SetTextureAlphaMod(opaque, 100);
    SDL_Rect o1 = { 5, 5, 16, 12 };
    SDL_RenderCopy(r, t, NULL, &o1);
    SDL_Rect o2 = { 12, 9, 16, 12 };
    SDL_RenderCopy(r, opaque, NULL, &o2);
    SDL_SetTextureAlphaMod(opaque, 255);
    SDL_SetTextureColorMod(opaque, 90, 180, 255);
    SDL_Rect o3 = { 30, 20, 16, 12 };
    SDL_RenderCopy(r, opaque, NULL, &o3);
    dump(r, "opaque");
    SDL_SetTextureColorMod(t, 255, 255, 255);
    SDL_RenderCopy(r, t, NULL, NULL);
    dump(r, "whole");

    SDL_DestroyRenderer(r);
    SDL_DestroyWindow(win);
    SDL_Quit();
    return 0;
}
