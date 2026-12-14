/*
 * music-native.c -- tests/sdl/music.c's work without SDL, for tools/gate-sdl-music.mjs: libmikmod through
 * src/env/sdlmixer-mikmod.c, built by gcc, with the steps src/env/sdlmixer.js takes written out.
 */
#include <stdio.h>
#include <stdlib.h>
int prism_mod_open(int, int, int), prism_mod_active(void);
void *prism_mod_load(char *);
void prism_mod_start(void *), prism_mod_volume(int), prism_mod_write(void *, int);
int main(int argc, char **argv) {
  static unsigned char stream[8192];
  int n, i, started = 0;
  void *m;
  if (prism_mod_open(22050, 1, 2) || !(m = prism_mod_load(argv[1]))) return 1;
  prism_mod_volume(128);
  prism_mod_start(m);
  prism_mod_volume(64);
  for (n = atoi(argv[2]); n;) {
    unsigned sum = 2166136261u;
    if (!prism_mod_active()) { prism_mod_start(m); prism_mod_volume(64); prism_mod_start(m); }
    prism_mod_write(stream, sizeof stream);
    for (i = 0; i < sizeof stream; i++) { if (stream[i]) started = 1; sum = (sum ^ stream[i]) * 16777619u; }
    if (started) { printf("%08x\n", sum); n--; }
  }
  printf("playing 0\n");
  return 0;
}
