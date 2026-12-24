/*
 * pango.c -- SDL_Pango 0.1.2 laying out and drawing text, for tools/gate-sdl-pango.mjs: one line for each text (the
 * layout's size, the surface's, the box of what is drawn), and every surface's pixels in out.rgba, one after the other.
 * Built by gcc over Debian's Pango and by PRISM over its own (src/env/pango.js), with the same headers.
 */
#include <stdio.h>
#include <string.h>
#include "SDL.h"
#include "pango/pango.h"
#include "SDL_Pango.h"

static FILE *out;

static void draw(SDLPango_Context *c, const char *what)
{
    SDL_Surface *s;
    int x, y, x0 = 9999, y0 = 9999, x1 = -1, y1 = -1, w = SDLPango_GetLayoutWidth(c), h = SDLPango_GetLayoutHeight(c);
    s = SDLPango_CreateSurfaceDraw(c);
    for (y = 0; y < s->h; y++) {
        Uint8 *p = (Uint8 *)s->pixels + y * s->pitch;
        fwrite(p, 4, s->w, out);
        for (x = 0; x < s->w; x++) if (p[x * 4]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    printf("%s: layout %d %d lines %d surface %d %d box %d %d %d %d\n", what, w, h, pango_layout_get_line_count(SDLPango_GetPangoLayout(c)), s->w, s->h, x0, y0, x1, y1);
    SDL_FreeSurface(s);
}

int main(int argc, char **argv)
{
    static const char *fonts[] = { "sans 8", "sans 10", "sans 11", "sans 14", "sans 24", "sans 11 bold", "sans bold 11", "sans italic 10", "serif 12", "monospace 9", "sans 20px" };
    static const char *texts[] = {
        "Welcome to Frozen-Bubble",
        "The quick brown fox jumps over the lazy dog; AVAST, To Type: 0123456789 (100%)",
        "office affluent flying \xc3\xa9t\xc3\xa9 \xc3\xa0 No\xc3\xabl \xd0\x9f\xd1\x80\xd0\xb8\xd0\xb2\xd0\xb5\xd1\x82",
        "first line\nsecond, longer line\n\nfourth",
        "  leading and trailing  ",
        "" };
    static const int widths[] = { -1, 200, 90 };
    unsigned f, t, w, a;
    char what[200];
    out = fopen("out.rgba", "wb");
    if (SDL_Init(SDL_INIT_NOPARACHUTE) < 0) return 1;
    SDLPango_Init();
    printf("init %d\n", SDLPango_WasInit() != 0);
    for (f = 0; f < sizeof fonts / sizeof *fonts; f++) {
        SDLPango_Context *c = SDLPango_CreateContext_GivenFontDesc(fonts[f]);
        SDLPango_SetDefaultColor(c, MATRIX_TRANSPARENT_BACK_WHITE_LETTER);
        for (w = 0; w < 3; w++) for (t = 0; t < sizeof texts / sizeof *texts; t++) {
            if (w && (t == 4 || t == 5)) continue;
            a = w ? (t + w + f) % 3 : 0;
            SDLPango_SetMinimumSize(c, widths[w], 0);
            SDLPango_SetText_GivenAlignment(c, texts[t], -1, (SDLPango_Alignment)a);
            sprintf(what, "%s/%d/%u/%u", fonts[f], widths[w], t, a);
            draw(c, what);
        }
        SDLPango_FreeContext(c);
    }
    {
        static const char *marks[] = { "This is <b>bold</b>, <i>slanted</i> and <u>underlined</u>",
            "a <s>struck</s> word &amp; a <span foreground=\"#ff0000\" background=\"blue\">coloured</span> one &lt;ok&gt;",
            "<big>big</big> <small>small</small> <tt>typed</tt> <span size=\"20480\">twenty</span>" };
        SDLPango_Context *c = SDLPango_CreateContext();
        SDLPango_SetDefaultColor(c, MATRIX_BLACK_BACK);
        for (t = 0; t < 3; t++) { SDLPango_SetMarkup(c, marks[t], -1); sprintf(what, "markup %u", t); draw(c, what); }
        SDLPango_SetDpi(c, 72, 72); SDLPango_SetText(c, "72 dots per inch", -1); draw(c, "dpi");
        SDLPango_SetMinimumSize(c, 0, 60); SDLPango_SetText(c, "cut here", 3); draw(c, "minimum height, three bytes");
        SDLPango_FreeContext(c);
    }
    fclose(out);
    SDL_Quit();
    return 0;
}
