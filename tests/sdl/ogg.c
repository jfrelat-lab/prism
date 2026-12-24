/*
 * ogg.c -- Ogg Vorbis through SDL_mixer 1.2, for tools/gate-sdl-ogg.mjs: an effect decoded whole at its loading, a
 * music decoded as it plays, faded in, paused, faded out, played from a stream; and what Frozen Bubble asks between.
 *
 *   ogg <effect.ogg> <music.ogg> <out.pcm>       22050 Hz, 16 bits, stereo: Frozen Bubble's device
 *
 * The clock is not the same on both sides, so the capture is a number of buffers from each start, under
 * SDL_LockAudio: nothing printed or kept depends on when a buffer came.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "SDL.h"
#include "SDL_mixer.h"

static Uint8 *kept;
static int want, have, finished;
static void post(void *u, Uint8 *s, int len) { (void)u; if (have + len <= want) { memcpy(kept + have, s, len); have += len; } }
static void done(void) { finished++; }
static void capture(FILE *out, int buffers) { SDL_UnlockAudio(); while (have < want) SDL_Delay(5); SDL_LockAudio(); fwrite(kept, 1, want, out); want = have = 0; (void)buffers; }
static void arm(int buffers) { want = buffers * 4096; have = 0; }

int main(int argc, char **argv)
{
    Mix_Chunk *c;
    Mix_Music *m;
    FILE *out;
    int freq, chans;
    Uint16 fmt;
    if (argc < 4 || SDL_Init(SDL_INIT_AUDIO) < 0 || Mix_OpenAudio(22050, AUDIO_S16SYS, 2, 1024) < 0) { printf("no device: %s\n", SDL_GetError()); return 1; }
    out = fopen(argv[3], "wb"); kept = malloc(400 * 4096);
    Mix_QuerySpec(&freq, &fmt, &chans); printf("%d %x %d\n", freq, fmt, chans);
    printf("Mix_Init %d\n", Mix_Init(MIX_INIT_OGG) & MIX_INIT_OGG);
    c = Mix_LoadWAV(argv[1]);
    if (!c) { printf("effect: %s\n", Mix_GetError()); return 1; }
    printf("effect %u bytes, volume %d\n", (unsigned)c->alen, c->volume);
    fwrite(c->abuf, 1, c->alen, out);
    Mix_SetPostMix(post, NULL); Mix_HookMusicFinished(done);
    SDL_LockAudio();

    m = Mix_LoadMUS(argv[2]);
    if (!m) { printf("music: %s\n", Mix_GetError()); return 1; }
    printf("type %d, playing %d, fading %d\n", Mix_GetMusicType(m), Mix_PlayingMusic(), Mix_FadingMusic());
    arm(40); printf("fade in %d\n", Mix_FadeInMusic(m, -1, 500)); printf("fading %d\n", Mix_FadingMusic()); capture(out, 40);
    printf("then %d, playing %d\n", Mix_FadingMusic(), Mix_PlayingMusic());
    arm(20); Mix_GroupChannel(3, 7); Mix_SetPosition(3, 90, 40); printf("on %d\n", Mix_PlayChannel(3, c, 1)); printf("group: %d of %d, newest %d\n", Mix_GroupAvailable(7), Mix_GroupCount(7), Mix_GroupNewer(7)); capture(out, 20);
    Mix_PauseMusic(); printf("paused %d\n", Mix_PausedMusic()); arm(4); capture(out, 4); Mix_ResumeMusic(); arm(4); capture(out, 4);
    arm(30); printf("fade out %d\n", Mix_FadeOutMusic(300)); capture(out, 30);
    printf("playing %d, fading %d, finished %d\n", Mix_PlayingMusic(), Mix_FadingMusic(), finished);
    SDL_UnlockAudio(); Mix_FreeMusic(m); SDL_LockAudio();

    m = Mix_LoadMUS_RW(SDL_RWFromFile(argv[2], "rb"));
    if (!m) { printf("music from a stream: %s\n", Mix_GetError()); return 1; }
    arm(200); Mix_PlayMusic(m, 0); printf("at 20 s: %d\n", Mix_SetMusicPosition(20.0)); capture(out, 200);
    SDL_UnlockAudio(); Mix_HaltMusic(); printf("playing %d\n", Mix_PlayingMusic());
    Mix_FreeMusic(m); Mix_FreeChunk(c); Mix_CloseAudio(); fclose(out);
    printf("%s\n", Mix_LoadMUS("missing.ogg") ? "?" : Mix_GetError());
    SDL_Quit();
    return 0;
}
