/*
 * music.c -- a module played through SDL_mixer, for tools/gate-sdl-music.mjs.
 *
 *   music <file> <buffers>
 *
 * Opens the device as Tux Racer does, plays the file for ever at Tux Racer's volume, and prints a checksum of
 * each buffer the device is given, from the first that is not silent.
 */
#include <stdio.h>
#include <stdlib.h>
#include "SDL.h"
#include "SDL_mixer.h"

static int wanted, printed, started;
static void post(void *udata, Uint8 *stream, int len) {
  unsigned sum = 2166136261u;
  int i;
  (void)udata;
  for (i = 0; i < len && !started; i++) if (stream[i]) started = 1;
  if (!started || printed >= wanted) return;
  for (i = 0; i < len; i++) sum = (sum ^ stream[i]) * 16777619u;
  printf("%08x\n", sum);
  printed++;
}

int main(int argc, char **argv) {
  Mix_Music *m;
  wanted = argc > 2 ? atoi(argv[2]) : 0;
  if (SDL_Init(SDL_INIT_AUDIO) < 0 || Mix_OpenAudio(22050, AUDIO_S16LSB, 2, 2048) < 0) { printf("no device\n"); return 1; }
  m = Mix_LoadMUS(argv[1]);
  if (!m) { printf("Mix_LoadMUS: %s\n", Mix_GetError()); return 1; }
  Mix_SetPostMix(post, NULL);
  SDL_LockAudio();
  Mix_PlayMusic(m, -1);
  Mix_VolumeMusic(64);
  SDL_UnlockAudio();
  while (printed < wanted) SDL_Delay(50);
  Mix_HaltMusic();
  printf("playing %d\n", Mix_PlayingMusic());
  Mix_FreeMusic(m);
  Mix_CloseAudio();
  return 0;
}
