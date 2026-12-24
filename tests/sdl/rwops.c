/*
 * rwops.c -- SDL 1.2's streams as a program uses them, for tools/gate-sdl12-rwops.mjs: over a file, a FILE of the
 * program's, a block of memory, a read-only one, and one whose functions are the program's own. Every answer and
 * every error is printed; built against the real SDL 1.2.15 and by PRISM.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "SDL.h"

static void said(const char *what, long v) { printf("%s: %ld, \"%s\"\n", what, v, SDL_GetError()); SDL_ClearError(); }
static unsigned sum(const Uint8 *p, int n) { unsigned h = 2166136261u; while (n-- > 0) h = (h ^ *p++) * 16777619u; return h; }

static void walk(const char *name, SDL_RWops *rw, int size)
{
    Uint8 b[64];
    long n;
    printf("== %s\n", name);
    said("seek to the end", SDL_RWseek(rw, 0, RW_SEEK_END));
    said("beyond it", SDL_RWseek(rw, 5, RW_SEEK_CUR));
    said("back before the start", SDL_RWseek(rw, -1000, RW_SEEK_SET));
    said("whence 7", SDL_RWseek(rw, 0, 7));
    said("rewind", SDL_RWseek(rw, 0, RW_SEEK_SET));
    memset(b, 0, sizeof b); n = SDL_RWread(rw, b, 1, 10); said("10 bytes", n); printf("%08x\n", sum(b, sizeof b));
    said("tell", SDL_RWtell(rw));
    memset(b, 0, sizeof b); n = SDL_RWread(rw, b, 7, 5); said("5 items of 7", n); printf("%08x\n", sum(b, sizeof b));
    said("tell", SDL_RWtell(rw));
    said("3 from the end", SDL_RWseek(rw, -3, RW_SEEK_END));
    memset(b, 0, sizeof b); n = SDL_RWread(rw, b, 2, 9); said("items of 2, 3 bytes left", n); printf("%08x\n", sum(b, sizeof b));
    said("tell", SDL_RWtell(rw));
    said("at the end", SDL_RWread(rw, b, 1, 1));
    SDL_RWseek(rw, 1, RW_SEEK_SET);
    { Uint16 l = SDL_ReadLE16(rw), m = SDL_ReadBE16(rw); printf("le16 %x be16 %x\n", l, m); }
    { Uint32 l = SDL_ReadLE32(rw), m = SDL_ReadBE32(rw); printf("le32 %x be32 %x\n", l, m); }
    { Uint64 l = SDL_ReadLE64(rw), m = SDL_ReadBE64(rw); printf("le64 %llx be64 %llx\n", (unsigned long long)l, (unsigned long long)m); }
    said("tell", SDL_RWtell(rw));
    SDL_RWseek(rw, 4, RW_SEEK_SET);
    said("write", SDL_RWwrite(rw, "WXYZ", 2, 2));
    SDL_RWseek(rw, size - 3, RW_SEEK_SET);
    if (strcmp(name, "a file") && strcmp(name, "a FILE")) said("write past the end", SDL_RWwrite(rw, "abcdef", 2, 3));
    SDL_RWseek(rw, 0, RW_SEEK_SET);
    memset(b, 0, sizeof b); n = SDL_RWread(rw, b, 1, size); printf("now %ld %08x\n", n, sum(b, sizeof b));
}

/* the program's own: bytes that count up, 100 of them */
static int c_seek(SDL_RWops *c, int o, int w) { long *at = (long *)&c->hidden.unknown.data1; *at = w == RW_SEEK_SET ? o : w == RW_SEEK_CUR ? *at + o : 100 + o; return *at; }
static int c_read(SDL_RWops *c, void *p, int size, int num)
{
    long *at = (long *)&c->hidden.unknown.data1;
    int i, n = size * num;
    if (n > 100 - *at) n = 100 - *at;
    for (i = 0; i < n; i++) ((Uint8 *)p)[i] = (Uint8)(*at + i);
    *at += n;
    return n / size;
}
static int closed;
static int c_close(SDL_RWops *c) { closed++; SDL_FreeRW(c); return 42; }

/* a WAV of 8 samples in memory, behind 5 bytes, read by SDL's own loader */
static const Uint8 wav[] = { 1, 2, 3, 4, 5, 'R','I','F','F', 52,0,0,0, 'W','A','V','E', 'f','m','t',' ', 16,0,0,0, 1,0, 1,0, 0x11,0x2b,0,0, 0x22,0x56,0,0, 2,0, 16,0,
  'd','a','t','a', 16,0,0,0, 1,0,2,0,3,0,4,0,5,0,6,0,7,0,8,1 };

int main(int argc, char **argv)
{
    Uint8 mem[40];
    int i, skip;
    FILE *f;
    SDL_RWops *rw;
    (void)argc; (void)argv;
    for (i = 0; i < 40; i++) mem[i] = (Uint8)(i * 7 + 3);
    f = fopen("rw.bin", "wb"); fwrite(mem, 1, 40, f); fclose(f);

    rw = SDL_RWFromFile("rw.bin", "r+b"); walk("a file", rw, 40); said("close", SDL_RWclose(rw));
    f = fopen("rw.bin", "r+b"); rw = SDL_RWFromFP(f, 0); walk("a FILE", rw, 40); said("close", SDL_RWclose(rw)); printf("still open: %d\n", fclose(f));
    rw = SDL_RWFromMem(mem, 40); walk("memory", rw, 40); said("close", SDL_RWclose(rw));
    rw = SDL_RWFromConstMem(mem, 40); walk("read-only memory", rw, 40); said("close", SDL_RWclose(rw));
    rw = SDL_RWFromFile("missing.bin", "rb"); said("a missing file", rw != NULL);
    rw = SDL_RWFromFile("", "rb"); said("no name", rw != NULL);
    rw = SDL_RWFromFile("out.bin", "wb");
    printf("writes %d", SDL_WriteLE16(rw, 0x1234)); printf(" %d", SDL_WriteBE32(rw, 0x01020304)); printf(" %d\n", SDL_WriteBE64(rw, 0x0102030405060708ull));
    SDL_RWclose(rw);
    f = fopen("out.bin", "rb"); i = fread(mem, 1, 40, f); fclose(f); printf("out.bin %d %08x\n", i, sum(mem, i));

    rw = SDL_AllocRW(); rw->seek = c_seek; rw->read = c_read; rw->write = NULL; rw->close = c_close; rw->hidden.unknown.data1 = 0;
    SDL_RWseek(rw, 50, RW_SEEK_SET); printf("own: %x", SDL_ReadBE32(rw)); printf(" at %d", SDL_RWtell(rw)); printf(", close %d", SDL_RWclose(rw)); printf(", closed %d\n", closed);

    /* the loader from where the stream stands; then with "RIFF" already read, as SDL_mixer calls it; a failure's error */
    for (skip = 5; skip <= 9; skip += 4) {
        SDL_AudioSpec spec; Uint8 *buf = NULL; Uint32 len = 0;
        rw = SDL_RWFromConstMem(wav, sizeof wav); SDL_RWseek(rw, skip, RW_SEEK_SET);
        if (!SDL_LoadWAV_RW(rw, 1, &spec, &buf, &len)) { said("wav", -1); continue; }
        printf("wav %d Hz, format %x, %d channel, %u bytes %08x\n", spec.freq, spec.format, spec.channels, (unsigned)len, sum(buf, len));
        SDL_FreeWAV(buf);
    }
    return 0;
}
