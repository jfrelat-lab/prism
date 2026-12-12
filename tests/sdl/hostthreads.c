/* hostthreads.c -- which side answers SDL 1.2's threads, waits and clock (tools/gate-guest.mjs). */
#include <stdio.h>
#include <SDL.h>
int main(int argc, char **argv)
{
  SDL_sem *s;
  (void)argc; (void)argv;
  SDL_Init(SDL_INIT_VIDEO);
  s = SDL_CreateSemaphore(1);
  printf("wait %d, again %d, value %u\n", SDL_SemWaitTimeout(s, 5), SDL_SemWaitTimeout(s, 5), (unsigned)SDL_SemValue(s));
  SDL_Delay(3);
  printf("ticks %s, thread %u\n", SDL_GetTicks() == 4242 ? "host" : "own", (unsigned)SDL_ThreadID());
  return 0;
}
