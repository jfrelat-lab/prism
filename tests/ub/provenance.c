/* provenance.c -- a pointer made from one object that reaches another.
 *
 * C says such a pointer may not be used; the machine says g1 + (g2 - g1) is g2, wherever the linker put
 * them. A pass may not take an address made from g1 to leave g2 alone.
 */
#include <stdio.h>

int g1[2], g2[2];
struct rec { int a[2]; int b; } r;

static int *across(int *from, int *to) { return from + (to - from); }

int main(void) {
  int seen, *p;
  g2[0] = 5;
  seen = g2[0];
  p = g1 + (g2 - g1);
  *p = 9;
  printf("arith %d %d\n", seen, g2[0]);

  g2[1] = 1;
  seen = g2[1];
  across(g1, g2)[1] = 2;
  printf("call %d %d\n", seen, g2[1]);

  /* one past an array member: the next member */
  r.b = 1;
  seen = r.b;
  r.a[2] = 7;
  printf("member %d %d\n", seen, r.b);

  /* in a loop: the sum reads g2[0] each turn while g1's pointer writes it */
  {
    int i, s = 0, *q = g1 + (g2 - g1);
    g2[0] = 0;
    for (i = 0; i < 4; i++) { s += g2[0]; *q = i + 1; }
    printf("loop %d %d\n", s, g2[0]);
  }
  /* a subscript past g1's end that lands in g2, worked out as the program runs */
  {
    int i, s = 0, past = (int)(g2 - g1);
    g2[1] = 0;
    for (i = 0; i < 4; i++) { s += g2[1]; g1[past + 1] = i + 1; }
    printf("index %d %d\n", s, g2[1]);
  }
  return 0;
}
