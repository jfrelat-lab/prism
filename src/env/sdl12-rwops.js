// sdl12-rwops.js — SDL 1.2's SDL_RWops, as C the program is linked with.
//
// A stream is a structure whose functions the program calls itself: SDL_RWread and its companions are macros over
// its members, and a library over SDL (SDL_mixer's own source, SDL-perl) reads, seeks and closes one, or fills one
// of its own (SDL_AllocRW). Its functions are therefore the program's: over stdio's FILE, and over a block of memory.
//
// Linked only into a program that looks inside a stream (RWOPS_USED). Any other hands SDL_RWFromFile's result to one
// loader and never touches it: src/env/sdl12.js answers that with a handle, which needs neither stdio nor this unit.
// What a call answers, and SDL's error for each failure, are held to SDL 1.2.15 by tools/gate-sdl12-rwops.mjs.
export const RWOPS_USED = /\bSDL_(RW(seek|tell|read|write|close|FromFP|FromConstMem)|AllocRW|FreeRW|(Read|Write)[LB]E(16|32|64))\b/;

export const SDL12_RWOPS_C = `
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <SDL.h>

static int prism_rwf_seek(SDL_RWops *rw, int offset, int whence)
{
    if (fseek(rw->hidden.stdio.fp, offset, whence) == 0) return ftell(rw->hidden.stdio.fp);
    SDL_SetError("Error seeking in datastream");
    return -1;
}
static int prism_rwf_read(SDL_RWops *rw, void *ptr, int size, int maxnum)
{
    size_t n = fread(ptr, size, maxnum, rw->hidden.stdio.fp);
    if (n == 0 && ferror(rw->hidden.stdio.fp)) SDL_SetError("Error reading from datastream");
    return n;
}
static int prism_rwf_write(SDL_RWops *rw, const void *ptr, int size, int num)
{
    size_t n = fwrite(ptr, size, num, rw->hidden.stdio.fp);
    if (n == 0 && ferror(rw->hidden.stdio.fp)) SDL_SetError("Error writing to datastream");
    return n;
}
static int prism_rwf_close(SDL_RWops *rw)
{
    if (rw) {
        if (rw->hidden.stdio.autoclose) fclose(rw->hidden.stdio.fp);
        SDL_FreeRW(rw);
    }
    return 0;
}

/* A block of memory: a position outside it is brought back to its nearer end. */
static int prism_rwm_seek(SDL_RWops *rw, int offset, int whence)
{
    Uint8 *to;
    switch (whence) {
    case RW_SEEK_SET: to = rw->hidden.mem.base + offset; break;
    case RW_SEEK_CUR: to = rw->hidden.mem.here + offset; break;
    case RW_SEEK_END: to = rw->hidden.mem.stop + offset; break;
    default: SDL_SetError("Unknown value for 'whence'"); return -1;
    }
    if (to < rw->hidden.mem.base) to = rw->hidden.mem.base;
    if (to > rw->hidden.mem.stop) to = rw->hidden.mem.stop;
    rw->hidden.mem.here = to;
    return to - rw->hidden.mem.base;
}
/* A read takes what is left, an item cut short included, and counts the whole ones; a write that does not fit is cut to whole items. */
static int prism_rwm_read(SDL_RWops *rw, void *ptr, int size, int maxnum)
{
    size_t bytes = (size_t)maxnum * size, left = rw->hidden.mem.stop - rw->hidden.mem.here;
    if (maxnum <= 0 || size <= 0 || bytes / maxnum != (size_t)size) return 0;
    if (bytes > left) bytes = left;
    memcpy(ptr, rw->hidden.mem.here, bytes);
    rw->hidden.mem.here += bytes;
    return bytes / size;
}
static int prism_rwm_write(SDL_RWops *rw, const void *ptr, int size, int num)
{
    if (rw->hidden.mem.here + num * size > rw->hidden.mem.stop) num = (rw->hidden.mem.stop - rw->hidden.mem.here) / size;
    memcpy(rw->hidden.mem.here, ptr, num * size);
    rw->hidden.mem.here += num * size;
    return num;
}
static int prism_rwm_const(SDL_RWops *rw, const void *ptr, int size, int num)
{
    (void)rw; (void)ptr; (void)size; (void)num;
    SDL_SetError("Can't write to read-only memory");
    return -1;
}
static int prism_rwm_close(SDL_RWops *rw)
{
    if (rw) SDL_FreeRW(rw);
    return 0;
}

SDL_RWops *SDL_AllocRW(void)
{
    SDL_RWops *rw = (SDL_RWops *)malloc(sizeof *rw);
    if (!rw) SDL_SetError("Out of memory");
    return rw;
}
void SDL_FreeRW(SDL_RWops *rw) { free(rw); }

SDL_RWops *SDL_RWFromFP(FILE *fp, int autoclose)
{
    SDL_RWops *rw = SDL_AllocRW();
    if (!rw) return NULL;
    rw->seek = prism_rwf_seek; rw->read = prism_rwf_read; rw->write = prism_rwf_write; rw->close = prism_rwf_close;
    rw->hidden.stdio.fp = fp;
    rw->hidden.stdio.autoclose = autoclose;
    return rw;
}
SDL_RWops *SDL_RWFromFile(const char *file, const char *mode)
{
    FILE *fp;
    if (!file || !*file || !mode || !*mode) { SDL_SetError("SDL_RWFromFile(): No file or no mode specified"); return NULL; }
    fp = fopen(file, mode);
    if (!fp) { SDL_SetError("Couldn't open %s", file); return NULL; }
    return SDL_RWFromFP(fp, 1);
}
static SDL_RWops *prism_rwm(const void *mem, int size, int (*write)(SDL_RWops *, const void *, int, int))
{
    SDL_RWops *rw = SDL_AllocRW();
    if (!rw) return NULL;
    rw->seek = prism_rwm_seek; rw->read = prism_rwm_read; rw->write = write; rw->close = prism_rwm_close;
    rw->hidden.mem.base = rw->hidden.mem.here = (Uint8 *)mem;
    rw->hidden.mem.stop = rw->hidden.mem.base + size;
    return rw;
}
SDL_RWops *SDL_RWFromMem(void *mem, int size) { return prism_rwm(mem, size, prism_rwm_write); }
SDL_RWops *SDL_RWFromConstMem(const void *mem, int size) { return prism_rwm(mem, size, prism_rwm_const); }

/* One item of a given byte order, 0 at the end of the stream. */
#define PRISM_ITEM(bits) \\
    Uint##bits SDL_ReadLE##bits(SDL_RWops *src) { Uint##bits v = 0; SDL_RWread(src, &v, sizeof v, 1); return SDL_SwapLE##bits(v); } \\
    Uint##bits SDL_ReadBE##bits(SDL_RWops *src) { Uint##bits v = 0; SDL_RWread(src, &v, sizeof v, 1); return SDL_SwapBE##bits(v); } \\
    int SDL_WriteLE##bits(SDL_RWops *dst, Uint##bits v) { v = SDL_SwapLE##bits(v); return SDL_RWwrite(dst, &v, sizeof v, 1); } \\
    int SDL_WriteBE##bits(SDL_RWops *dst, Uint##bits v) { v = SDL_SwapBE##bits(v); return SDL_RWwrite(dst, &v, sizeof v, 1); }
PRISM_ITEM(16)
PRISM_ITEM(32)
PRISM_ITEM(64)
`;
