/* What Borland C++ 2.0's library answers for the calls Catacomb Abyss makes: tools/gate-borlandlib.mjs. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <dir.h>
#include <dos.h>
char *paths[] = { "C:\\GAMES\\ABYSS.SAV", "ab.sav", "*.sav", "A:x", "\\d\\", "..", ".", "a.b.c", "d/e.f", "LONGFILENAME.EXTRA", "noext", "", "dir\\..", "?x.t", ".cfg", "C:" };
int main(void) {
  int i; char dr[MAXDRIVE], di[MAXDIR], na[MAXFILE], ex[MAXEXT]; struct dfree d;
  for (i = 0; i < 6; i++) printf("%d ", rand());
  srand(12345); for (i = 0; i < 6; i++) printf("%d ", rand());
  srand(40000u); for (i = 0; i < 8; i++) printf("%d ", random(1000 + i * 4000));
  printf("\n%u %d\n", RAND_MAX, (int)sizeof(struct dfree));
  for (i = 0; i < sizeof(paths) / sizeof(paths[0]); i++) { int f = fnsplit(paths[i], dr, di, na, ex); printf("[%s] %d [%s][%s][%s][%s]\n", paths[i], f, dr, di, na, ex); }
  printf("%d\n", fnsplit("C:\\q\\w.e", NULL, NULL, na, NULL)); 
  sound(300); printf("%d ", inportb(0x61) & 3); nosound(); printf("%d\n", inportb(0x61) & 3);
  return 0;
}
