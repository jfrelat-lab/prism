/*
 * SDL 2's event filter and the calls FreeCiv's SDL 2 client added: SDL_SetEventFilter on a queue that
 * already holds events, SDL_PushEvent through a filter, SDL_GetEventFilter, SDL_GetRGBA on the
 * formats a surface gets, SDL_GetCursor, display modes, SDL_CreateCursor. Run with the dummy video
 * driver; tools/gate-sdl2-filter.mjs compares PRISM's output with the real library's.
 */
#include <stdio.h>
#include <string.h>
#include <SDL.h>

static int calls;
static char seen_types[256];
static int drop_motion(void *userdata, SDL_Event *e)
{
    calls++;
    sprintf(seen_types + strlen(seen_types), " %#x", (unsigned)e->type);
    if (userdata) (*(int *)userdata)++;
    return e->type != SDL_MOUSEMOTION;
}

static void push(Uint32 type, int code)
{
    SDL_Event e;
    SDL_memset(&e, 0, sizeof e);
    e.type = type;
    e.user.code = code;
    printf("  push %#x code %d -> %d\n", (unsigned)type, code, SDL_PushEvent(&e));
}

static void drain(const char *what)
{
    SDL_Event e;
    printf("  %s:", what);
    while (SDL_PollEvent(&e))
        if (e.type == SDL_MOUSEMOTION || e.type == SDL_USEREVENT) printf(" %#x/%d", (unsigned)e.type, e.type == SDL_USEREVENT ? e.user.code : 0);
    printf("\n");
}

int main(void)
{
    int seen = 0;
    SDL_EventFilter got = NULL;
    void *data = NULL;
    SDL_Surface *s;
    Uint8 r, g, b, a;
    int i, n;
    SDL_DisplayMode m;
    Uint8 bits[8] = { 0x18, 0x3c, 0x7e, 0xff, 0xff, 0x7e, 0x3c, 0x18 };
    Uint8 mask[8] = { 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff };
    SDL_Cursor *c;

    if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_EVENTS) != 0) { printf("init: %s\n", SDL_GetError()); return 1; }
    SDL_FlushEvents(SDL_FIRSTEVENT, SDL_LASTEVENT);

    n = SDL_GetEventFilter(&got, &data);
    printf("filter before any: %d\n", n);
    push(SDL_USEREVENT, 1);
    push(SDL_MOUSEMOTION, 0);
    push(SDL_USEREVENT, 2);
    SDL_SetEventFilter(drop_motion, &seen);
    printf("set filter: calls %d seen %d\n", calls, seen);
    /* The call first: the order a printf evaluates its arguments in is not C's to promise. */
    n = SDL_GetEventFilter(&got, &data);
    printf("get filter: %d same %d data %d\n", n, got == drop_motion, data == &seen);
    push(SDL_MOUSEMOTION, 0);
    push(SDL_USEREVENT, 3);
    drain("queue with filter");
    printf("calls %d seen %d:%s\n", calls, seen, seen_types);
    push(SDL_MOUSEMOTION, 0);
    SDL_SetEventFilter(NULL, NULL);
    n = SDL_GetEventFilter(&got, &data);
    printf("filter cleared: %d calls %d\n", n, calls);
    push(SDL_MOUSEMOTION, 0);
    drain("queue without filter");

    s = SDL_CreateRGBSurface(0, 4, 4, 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0xff000000);
    SDL_GetRGBA(0x80402010, s->format, &r, &g, &b, &a);
    printf("argb8888 0x80402010: %d %d %d %d\n", r, g, b, a);
    SDL_GetRGB(0x80402010, s->format, &r, &g, &b);
    printf("argb8888 rgb: %d %d %d\n", r, g, b);
    SDL_FreeSurface(s);
    s = SDL_CreateRGBSurface(0, 4, 4, 32, 0x00ff0000, 0x0000ff00, 0x000000ff, 0);
    SDL_GetRGBA(0x80402010, s->format, &r, &g, &b, &a);
    printf("rgb888 0x80402010: %d %d %d %d\n", r, g, b, a);
    SDL_FreeSurface(s);
    s = SDL_CreateRGBSurface(0, 4, 4, 16, 0xf800, 0x07e0, 0x001f, 0);
    SDL_GetRGBA(0x8410, s->format, &r, &g, &b, &a);
    printf("rgb565 0x8410: %d %d %d %d\n", r, g, b, a);
    SDL_GetRGBA(0xffff, s->format, &r, &g, &b, &a);
    printf("rgb565 0xffff: %d %d %d %d\n", r, g, b, a);
    /* Every 5- and 6-bit channel value, widened: the table SDL_GetRGBA reads. */
    printf("rgb565 red:");
    for (i = 0; i < 32; i++) { SDL_GetRGBA((Uint32)i << 11, s->format, &r, &g, &b, &a); printf(" %d", r); }
    printf("\nrgb565 green:");
    for (i = 0; i < 64; i++) { SDL_GetRGBA((Uint32)i << 5, s->format, &r, &g, &b, &a); printf(" %d", g); }
    printf("\n");
    SDL_FreeSurface(s);
    s = SDL_CreateRGBSurface(0, 4, 4, 8, 0, 0, 0, 0);
    s->format->palette->colors[7].r = 11; s->format->palette->colors[7].g = 22;
    s->format->palette->colors[7].b = 33; s->format->palette->colors[7].a = 44;
    SDL_GetRGBA(7, s->format, &r, &g, &b, &a);
    printf("index8 7: %d %d %d %d\n", r, g, b, a);
    SDL_GetRGBA(300, s->format, &r, &g, &b, &a);
    printf("index8 300: %d %d %d %d\n", r, g, b, a);
    SDL_FreeSurface(s);

    /* The dummy driver cannot make cursors ("Cursors are not currently supported"); the page can,
       so only what both agree on is printed: none is set at first, and a cursor made is current. */
    printf("cursor before: %s\n", SDL_GetCursor() ? "set" : "null");
    c = SDL_CreateCursor(bits, mask, 8, 8, 3, 3);
    if (c) { SDL_SetCursor(c); if (SDL_GetCursor() != c) printf("a cursor set is not current\n"); SDL_FreeCursor(c); }

    /* Event numbers handed out from SDL_USEREVENT up; none for a count of zero or past SDL_LASTEVENT. */
    printf("register 3: %#x\n", (unsigned)SDL_RegisterEvents(3));
    printf("register 1: %#x\n", (unsigned)SDL_RegisterEvents(1));
    printf("register 0: %#x\n", (unsigned)SDL_RegisterEvents(0));
    printf("register 40000: %#x\n", (unsigned)SDL_RegisterEvents(40000));
    printf("register 2: %#x\n", (unsigned)SDL_RegisterEvents(2));

    n = SDL_GetNumDisplayModes(0);
    printf("display modes: %d\n", n > 0);
    for (i = 0; i < n && i < 1; i++) {
        int got_mode;
        m.w = m.h = 0;
        got_mode = SDL_GetDisplayMode(0, i, &m);
        printf("mode %d: %d (%s)\n", i, got_mode, m.w > 0 && m.h > 0 ? "sized" : "empty");
    }
    printf("mode out of range: %d\n", SDL_GetDisplayMode(0, n, &m));
    printf("modes on display 5: %d\n", SDL_GetNumDisplayModes(5));
    SDL_Quit();
    return 0;
}
