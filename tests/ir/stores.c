/* Stores a later store covers, and stores that look so and are read. Each line of output is one case. */
#include <stdio.h>
#include <string.h>

typedef struct { int a, b, c; } Rec;
typedef union { int w; unsigned char c[4]; } Word;
int g, h, *gp = &g;
Rec rec;
Word word;

static int seen(void) { return *gp; }

/* fields set twice: the first two stores are not made */
static void fill(Rec *r, int x) { r->a = 0; r->b = 0; r->c = x; r->a = x + 1; r->b = x + 2; }
/* a global stored twice, then once more after a read of it */
static int twice(int x) { int y; g = 1; g = x; y = g; g = y * 2; return y; }
/* a read through a pointer that may be g: both stores stay */
static int pointer(int *p) { int y; g = 1; y = *p; g = 2; return y; }
/* a call that reads g: both stay */
static int call(void) { int y; g = 3; y = seen(); g = 4; return y; }
/* a byte, then the word over it: the byte goes; the word, then a byte: both stay */
static unsigned words(void) { unsigned r; word.c[1] = 9; word.w = 0x01020304; r = word.w; word.w = 0; word.c[2] = 7; return r + word.w; }
/* two bytes, then one over the first of them: both stay */
static unsigned halves(void) { word.w = 0x11223344; *(unsigned short *)word.c = 0x5566; word.c[0] = 7; return word.w; }
/* one global past another's end: g + (&h - &g) is h, read before h is stored again */
static int across(void) { int y; h = 5; y = *(&g + (&h - &g)); h = 6; return y; }
/* a store in one way of a ?: covers nothing */
static int either(int c) { g = 1; c ? (g = 2) : 0; return g; }
/* the address moves between the two stores: two places */
static int moved(int *p) { *p = 1; p++; *p = 2; return p[-1] * 10 + p[0]; }

int main(void) {
  int a[2], x, y;
  /* each call before its printf: the order of a call's arguments is the compiler's */
  fill(&rec, 10);
  printf("fill %d %d %d\n", rec.a, rec.b, rec.c);
  x = twice(7); printf("twice %d %d\n", x, g);
  x = pointer(&g); printf("pointer %d %d\n", x, g);
  x = call(); printf("call %d %d\n", x, g);
  x = (int)words(); printf("words %u %08x\n", (unsigned)x, (unsigned)word.w);
  printf("halves %08x\n", halves());
  x = across(); printf("across %d %d\n", x, h);
  x = either(0); y = either(1); printf("either %d %d\n", x, y);
  printf("moved %d\n", moved(a));
  return 0;
}
