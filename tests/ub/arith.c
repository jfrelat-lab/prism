/* arith.c -- signed overflow and shifts as the i386 does them.
 *
 * Undefined in C, so an optimiser may take i + 1 > i to be true and a loop on a growing int to be endless;
 * on the machine the add wraps.
 */
#include <stdio.h>

static int big(void) { return 0x7ffffffd; }
static short half(void) { return 0x7fff; }

int main(void) {
  int i, n = 0, x = 0x7fffffff, k = 33, t = half();
  for (i = big(); i > 0; i++) n++;
  printf("loop %d %d\n", n, i);
  x += 1;
  printf("wrap %d %d\n", x, x + 1 > x);
  printf("neg %d\n", -(-0x7fffffff - 1));
  printf("mul %d\n", 0x10000 * big());
  /* a short's range, made an int, plus one that takes it past INT_MAX: the sum wraps to a negative */
  t = t + 0x7fffffff;
  printf("range %d %d\n", t, t < 0);
  /* shl by a count of 32 or more: the i386 takes the count mod 32 */
  printf("shift %d %u\n", 1 << k, 0x80000000u >> k);
  return 0;
}
