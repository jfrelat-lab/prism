/* stores.c -- stores that look dead and are read: through a pointer kept elsewhere, by a call, from another
 * object's pointer, past the member they name.
 *
 * A store followed by another to the same place, with nothing between that C lets read it, is dead to a C
 * compiler; on the machine any of these reads it.
 */
#include <stdio.h>

int g, *gp = &g;
int h1[2], h2[2];
struct rec { int a[2]; int b; } r;

static int peek(void) { return *gp; }

int main(void) {
  int a, b, c, d, e, arr[2], *q;
  g = 1;
  a = peek();
  g = 2;
  b = *gp;
  g = 3;

  q = arr + 1;
  arr[1] = 4;
  c = q[0];
  arr[1] = 5;

  h1[0] = 1;
  d = *(h2 + (h1 - h2));
  h1[0] = 2;

  r.b = 6;
  e = r.a[2];
  r.b = 8;
  printf("%d %d %d %d %d | %d %d %d %d\n", a, b, c, d, e, g, arr[1], h1[0], r.b);
  return 0;
}
