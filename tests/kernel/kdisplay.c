/*
 * An SDL 2 program as a process with a display (docs/ARCHITECTURE.md, "A display"): what it presents
 * must reach the control block as webhost.js lays it out, and what the page writes there (keys, text,
 * the pointer) must reach SDL_PollEvent; and SDL's own file access (IMG_Load, SDL_RWFromFile) must
 * reach the kernel's files, as the program's fopen does. tools/gate-hle-display.mjs runs it.
 */
#include <stdio.h>
#include <SDL.h>
#include <SDL_image.h>
#include <sys/random.h>

/* A 2x1 RGBA PNG: one opaque red pixel, one half-transparent blue one. */
static const unsigned char png[] = {137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,2,0,0,0,1,8,6,0,0,0,244,34,127,
  138,0,0,0,14,73,68,65,84,120,156,99,248,207,192,0,66,13,0,15,122,3,126,119,233,127,151,0,0,0,0,73,69,78,68,174,66,96,130};

static void files(void) {
  FILE *f = fopen("kdisplay.png", "wb");
  fwrite(png, 1, sizeof png, f);
  fclose(f);
  SDL_Surface *s = IMG_Load("kdisplay.png");
  if (!s) printf("IMG_Load failed: %s\n", SDL_GetError());
  else {
    Uint8 r, g, b, a;
    SDL_GetRGBA(((Uint32 *)s->pixels)[1], s->format, &r, &g, &b, &a);
    printf("IMG_Load %dx%d, second pixel %d,%d,%d,%d\n", s->w, s->h, r, g, b, a);
    SDL_FreeSurface(s);
  }
  SDL_RWops *rw = SDL_RWFromFile("kdisplay.out", "wb");
  SDL_RWwrite(rw, "through SDL_RWops\n", 1, 18);
  SDL_RWclose(rw);
  char line[64] = "";
  f = fopen("kdisplay.out", "r");
  if (f) { fgets(line, sizeof line, f); fclose(f); }
  printf("read back: %s", f ? line : "(no file)\n");
  remove("kdisplay.png");
  remove("kdisplay.out");
  /* Randomness into guest memory, which a display makes shared: more than one host call's 65536 bytes. */
  static unsigned char rnd[70000];
  unsigned char key[32] = {0};
  int got = (int)getrandom(rnd, sizeof rnd, 0), ent = getentropy(key, sizeof key), tail = 0, any = 0;
  for (int i = 65536; i < (int)sizeof rnd; i++) tail |= rnd[i];
  for (int i = 0; i < 32; i++) any |= key[i];
  printf("random: getrandom %d, tail %s, getentropy %d, key %s\n", got, tail ? "filled" : "empty", ent, any ? "filled" : "empty");
}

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
  files();
  SDL_Quit();
  return 0;
}
