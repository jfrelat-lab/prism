/* tests/sdl/audiocvt.c -- every mono/stereo SDL_BuildAudioCVT pairing of five formats and five rates,
   converted from a seeded buffer: what was built, and a hash of what came out (gate-sdl12-audiocvt). */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "SDL.h"

static Uint32 rng = 12345;
static Uint8 next(void) { rng = rng * 1103515245u + 12345u; return (Uint8)(rng >> 16); }
static Uint32 fnv(const Uint8 *p, int n) { Uint32 h = 2166136261u; while (n--) { h ^= *p++; h *= 16777619u; } return h; }

int main(void)
{
    static const Uint16 formats[] = { AUDIO_U8, AUDIO_S8, AUDIO_U16LSB, AUDIO_S16LSB, AUDIO_S16MSB };
    static const int rates[] = { 8000, 11025, 22050, 44100, 48000 };
    int a, b, c, d, r, s;
    for (a = 0; a < 5; a++) for (b = 0; b < 5; b++)
    for (c = 1; c <= 2; c++) for (d = 1; d <= 2; d++)
    for (r = 0; r < 5; r++) for (s = 0; s < 5; s++) {
        SDL_AudioCVT cvt;
        int len = 600, i, built;
        memset(&cvt, 0, sizeof cvt);
        built = SDL_BuildAudioCVT(&cvt, formats[a], c, rates[r], formats[b], d, rates[s]);
        printf("%04x/%d/%d -> %04x/%d/%d: built %d needed %d mult %d ratio %.6f",
               formats[a], c, rates[r], formats[b], d, rates[s], built, cvt.needed, cvt.len_mult, cvt.len_ratio);
        if (built > 0) {
            cvt.len = len;
            cvt.buf = malloc(len * cvt.len_mult);
            for (i = 0; i < len; i++) cvt.buf[i] = next();
            SDL_ConvertAudio(&cvt);
            printf(" len_cvt %d hash %08x", cvt.len_cvt, (unsigned)fnv(cvt.buf, cvt.len_cvt));
            free(cvt.buf);
        }
        printf("\n");
    }
    return 0;
}
