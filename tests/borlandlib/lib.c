/* What Borland C++ 2.0's library answers for the calls Catacomb Abyss and Blake Stone make: tools/gate-borlandlib.mjs. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <dir.h>
#include <dos.h>
#include <io.h>
#include <fcntl.h>
#include <mem.h>
#include <sys\stat.h>
char *paths[] = { "C:\\GAMES\\ABYSS.SAV", "ab.sav", "*.sav", "A:x", "\\d\\", "..", ".", "a.b.c", "d/e.f", "LONGFILENAME.EXTRA", "noext", "", "dir\\..", "?x.t", ".cfg", "C:" };
char far * far names[] = { "one", "two", "" };          /* `far` on the pointer and on the array */
int seen;
int nth(int k) { seen = seen * 10 + k; return k; }
void three(int a, long b, int c) { }
void any(int a, ...) { }
#if yes                                            /* an enumeration's constants in #if: only once declared */
#define EARLY 1
#else
#define EARLY 0
#endif
enum { no, yes, five = 5, six, neg = -(five - 2), sized = (int)4 };
#define ON (yes)
int inner(void) {
  enum { in = 1 };
#if in
  return 1;
#else
  return 0;
#endif
}
int outer(void) {
#if in
  return 1;
#else
  return 0;
#endif
}
int conds(void) {
  int n = EARLY;
#if ON
  n |= 2;
#endif
#if six == 6 && neg == -3 && !no
  n |= 4;
#endif
#if defined(yes)
  n |= 8;
#endif
  return n;
}
void kind(int k) { seen = 7; if (k == 1) goto out; seen = 5; out: }   /* a label with nothing after it */
int main(void) {
  int i; char dr[MAXDRIVE], di[MAXDIR], na[MAXFILE], ex[MAXEXT]; struct dfree d;
  for (i = 0; i < 6; i++) printf("%d ", rand());
  srand(12345); for (i = 0; i < 6; i++) printf("%d ", rand());
  srand(40000u); for (i = 0; i < 8; i++) printf("%d ", random(1000 + i * 4000));
  printf("\n%u %d\n", RAND_MAX, (int)sizeof(struct dfree));
  for (i = 0; i < sizeof(paths) / sizeof(paths[0]); i++) { int f = fnsplit(paths[i], dr, di, na, ex); printf("[%s] %d [%s][%s][%s][%s]\n", paths[i], f, dr, di, na, ex); }
  printf("%d\n", fnsplit("C:\\q\\w.e", NULL, NULL, na, NULL)); 
  sound(300); printf("%d ", inportb(0x61) & 3); nosound(); printf("%d\n", inportb(0x61) & 3);
  {
    static char far text[60] = "Blake";
    char far *p; int h; unsigned n; char b[8]; int r;
    _fstrcat(text, " Stone^XX and more^XX");
    p = _fstrstr(text, "^XX"); printf("%Fs|%d %d\n", text, (int)(p - text), FP_SEG(p) == FP_SEG(text));
    printf("%Fs|%.3Fs|%Ns|%8Fs|\n", &text[6], p, "near", p + 14);
    printf("%d %d %d\n", _fstrstr(text, "^XY") == NULL, _fstrstr(text, "") == (char far *)text, (int)(_fstrstr(p + 1, "^XX") - text));
    p = _fmemchr(text, 'S', 20); printf("%d %d\n", (int)(p - text), _fmemchr(text, 'S', 3) == NULL);
    printf("%d %d %d\n", _fmemicmp("aBc", "AbCd", 3), _fmemicmp("abc", "abd", 3) < 0, _fmemicmp("b_", "bz", 2) > 0);
    h = open("T.TMP", O_RDWR | O_CREAT | O_BINARY, S_IREAD | S_IWRITE);
    write(h, "0123456789", 10); printf("%ld ", tell(h));
    r = chsize(h, 6L); lseek(h, 2L, SEEK_SET); printf("%d %ld %ld ", r, tell(h), filelength(h));
    r = _dos_read(h, (void far *)b, 8, &n); printf("%d %u %c%c\n", r, n, b[0], b[3]); close(h);
    printf("%d %d\n", (int)sizeof(struct dosdate_t), (int)&((struct dosdate_t *)0)->dayofweek);
  }
  printf("%Fs %Fs %d %d %d %d\n", names[0], names[1], *names[2], (int)sizeof(names), (kind(1), seen), (kind(2), seen)); printf("%d %d %d\n", conds(), inner(), outer());
  seen = 0; three(nth(1), nth(2), nth(3)); printf("%d ", seen); seen = 0; any(nth(1), nth(2), nth(3)); printf("%d\n", seen);
  return 0;
}
