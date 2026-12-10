/*
 * An SDL 2 program as a process with a display (docs/ARCHITECTURE.md, "A display"): what it presents
 * must reach the control block as webhost.js lays it out, and what the page writes there (keys, text,
 * the pointer) must reach SDL_PollEvent. tools/gate-hle-display.mjs runs it.
 */
#include <stdio.h>
#include <SDL.h>

int main(void) {
  static Uint32 px[64 * 48];
  Uint32 color = 0xff000000;
  int frames = 0;
  SDL_Init(SDL_INIT_VIDEO);
  SDL_Window *w = SDL_CreateWindow("kdisplay", 0, 0, 64, 48, 0);
  SDL_Renderer *r = SDL_CreateRenderer(w, -1, 0);
  SDL_Texture *t = SDL_CreateTexture(r, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_STREAMING, 64, 48);
  while (frames < 3) {
    SDL_Event e;
    while (SDL_PollEvent(&e)) {
      if (e.type == SDL_KEYDOWN && e.key.keysym.sym == SDLK_r) color |= 0x00ff0000;
      if (e.type == SDL_KEYDOWN && e.key.keysym.sym == SDLK_g) color |= 0x0000ff00;
      if (e.type == SDL_TEXTINPUT) printf("text %s at frame %d\n", e.text.text, frames);
      if (e.type == SDL_MOUSEBUTTONDOWN) printf("button %d at %d,%d, frame %d\n", e.button.button, e.button.x, e.button.y, frames);
    }
    for (int i = 0; i < 64 * 48; i++) px[i] = color;
    px[0] = 0xff0000ff;                       /* one blue pixel, top left, to pin the byte order */
    SDL_UpdateTexture(t, NULL, px, 64 * 4);
    SDL_RenderCopy(r, t, NULL, NULL);
    SDL_RenderPresent(r);
    frames++;
  }
  printf("frames %d color %08x\n", frames, (unsigned)color);
  SDL_Quit();
  return 0;
}
