/*
 * spin.c -- a program that waits for its sound in a loop that calls nothing, for tools/gate-sdl-mixer.mjs.
 *
 * Chocolate Duke3D's newgame() does `while(Sound[globalskillsound].lock>=200);` and only SDL's audio
 * thread, through the game's mixer callback, ever lowers that lock. Here an effect on channel 0 sets
 * a flag once it has seen the chunk's samples, and main() spins on the flag. On real SDL the audio
 * thread ends the wait; on PRISM, where there is no such thread, the safepoints have to.
 */
#include <stdio.h>
#include "SDL.h"
#include "SDL_mixer.h"

static volatile int heard;
static Uint8 samples[4096];

static void effect(int chan, void *stream, int len, void *udata) {
  (void)chan; (void)stream; (void)udata;
  heard += len;
}

int main(void) {
  Mix_Chunk *chunk;
  long spins = 0;
  int i;
  if (SDL_Init(SDL_INIT_AUDIO) < 0 || Mix_OpenAudio(22050, AUDIO_S16LSB, 2, 512) < 0) { printf("no audio\n"); return 1; }
  for (i = 0; i < (int)sizeof samples; i++) samples[i] = (Uint8)(i * 7);
  chunk = Mix_QuickLoad_RAW(samples, sizeof samples);
  Mix_RegisterEffect(0, effect, NULL, NULL);
  Mix_PlayChannel(0, chunk, 0);
  while (heard < (int)sizeof samples) spins++;
  printf("the wait ended: the effect saw %d bytes%s\n", heard, spins > 0 ? "" : " before the loop began");
  Mix_HaltChannel(-1);
  Mix_CloseAudio();
  SDL_Quit();
  return 0;
}
