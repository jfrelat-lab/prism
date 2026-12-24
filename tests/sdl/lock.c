/*
 * lock.c -- SDL_LockAudio keeps the callback out, for tools/gate-sdl-mixer.mjs: main() changes two words that have to
 * be equal, slowly, in a loop that calls nothing, and the callback looks at them. SDL_mixer's own music does this:
 * starting a tune while the last one plays. Built for SDL 1.2, and for SDL 2 by the gate's second target.
 */
#include <stdio.h>
#include "SDL.h"

static volatile int a, b, calls, torn;

static void callback(void *udata, Uint8 *stream, int len) {
  (void)udata; (void)stream; (void)len;
  SDL_LockAudio();                  /* from the callback itself: nothing to wait for */
  calls++;
  if (a != b) torn++;
  SDL_UnlockAudio();
}

int main(int argc, char **argv) {
  SDL_AudioSpec want;
  int i, k, changes = 0, before;
  (void)argc; (void)argv;
  if (SDL_Init(SDL_INIT_AUDIO) < 0) return 1;
  SDL_memset(&want, 0, sizeof want);
  want.freq = 44100; want.format = AUDIO_S16LSB; want.channels = 2; want.samples = 256; want.callback = callback;
  if (SDL_OpenAudio(&want, NULL) < 0) return 1;
  SDL_PauseAudio(0);
  while (calls < 20) {
    SDL_LockAudio(); SDL_LockAudio();
    before = calls;
    for (i = 0; i < 20; i++) { a++; for (k = 0; k < 100000; k++) changes++; if (i == 9) SDL_UnlockAudio(); SDL_GetTicks(); b++; }
    if (calls != before) torn += 1000;
    SDL_UnlockAudio();
    for (k = 0; k < 100000; k++) changes++;
    SDL_GetTicks();
  }
  SDL_CloseAudio();
  printf("%d torn, %s\n", torn, calls >= 20 && changes > 0 ? "the callback ran" : "no callback");
  SDL_Quit();
  return 0;
}
