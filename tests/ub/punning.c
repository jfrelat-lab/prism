/* punning.c -- an object read and written through a pointer of another type.
 *
 * Strict aliasing lets a C compiler take an int store to leave a float alone; the programs PRISM compiles
 * build floats this way (Quake's Q_rsqrt, a sign flipped in a double's high word).
 */
#include <stdio.h>

static float rsqrt(float number) {
  long i;
  float y = number;
  i = *(long *)&y;
  i = 0x5f3759df - (i >> 1);
  y = *(float *)&i;
  return y * (1.5f - (number * 0.5f * y * y));
}

int main(void) {
  float f = 1.0f, before, s = 0;
  int *ip = (int *)&f, i;
  double d = 2.0;
  unsigned *w = (unsigned *)&d;
  float a[4];
  int *ia = (int *)a;
  union { float f; unsigned u; short s[2]; } u;

  before = f;
  *ip = 0x40490fdb;
  printf("float %g %.6f\n", before, f);
  w[1] ^= 0x80000000u;
  printf("double %g\n", d);
  u.f = -0.0f;
  printf("union %08x %d\n", u.u, u.s[1]);
  printf("rsqrt %.5f\n", rsqrt(4.0f));
  /* each turn doubles a[i] through its bits, then reads it as a float */
  for (i = 0; i < 4; i++) { a[i] = 1.0f + i; ia[i] += 1 << 23; s += a[i]; }
  printf("loop %g %g\n", s, a[3]);
  return 0;
}
