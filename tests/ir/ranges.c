/* Two comparisons of one value with two constants: every operator, order, type and edge. */
#include <stdio.h>
typedef unsigned char byte;

static int calls;
static int next(int v) { calls++; return v; }

static int step(int c) {
  int n = 0;
  if (c >= '0' && c <= '9') n += 1;
  if (c < 'a' || c > 'z') n += 2;
  n += ((c >= 'A') & (c <= 'Z')) * 4;
  return n;
}

/* The value is made by the first comparison and read by the second. */
static int scan(const char *p) {
  int c, n = 0;
  while ((c = *p++) != 0) {
    if (c >= '0' && c <= '9') n = n * 10 + c - '0';
    else if (!(c < 'a' || c > 'f')) n = n * 16 + c - 'a' + 10;
  }
  return n;
}
static int taken(const byte *p) { int c; return (c = *p) >= 100 && c <= 200; }

/* Not one value: another variable, a call, a value changed in between. */
static int two(int a, int b) { return a >= 3 && b <= 9; }
static int called(int v) { return next(v) >= 3 && next(v) <= 9; }
static int moved(int v) { return v >= 3 && ++v <= 9; }
static int moved_first(int v) { int r = v++ >= 3 && v <= 9; return r * 100 + v; }

#define EACH(name, type) \
static void name(type x) { \
  printf(#name " %ld %d%d%d%d %d%d%d%d %d%d%d%d %d%d%d%d\n", (long)x, \
    x >= 3 && x <= 9, x > 3 && x < 9, 3 <= x && 9 >= x, x <= 9 && x >= 3, \
    x < 3 || x > 9, x <= 3 || x >= 9, 3 > x || 9 < x, x > 9 || x < 3, \
    x >= 9 && x <= 3, x < 9 || x > 3, x >= 5 && x <= 5, x > 5 && x < 6, \
    (x >= 3) & (x <= 9), (x < 3) | (x > 9), (x & 1) && x >= 3 && x <= 9, 9 <= x && 3 >= x); }
EACH(ints, int)
EACH(units, unsigned)
EACH(bytes, byte)
EACH(chars, signed char)
EACH(shorts, short)
EACH(words, unsigned short)

static void edges(int x) {
  unsigned u = x;
  printf("edge %d %d%d%d%d %d%d%d%d%d\n", x,
    x >= -2147483647 - 1 && x <= 2147483647, x >= -5 && x <= 5, x > 2147483647 - 1 && x <= 2147483647, x < -2147483647 || x > 2147483646,
    u >= 0x7fffffffu && u <= 0x80000001u, u >= 0xfffffff0u && u <= 0xffffffffu, u < 5u || u > 0xfffffffau, u > 0u && u < 0xffffffffu, u >= 0xfffffff0u && u <= 5u);
}
static void others(double d, long long l) {
  printf("other %g %d%d\n", d, d >= 3 && d <= 9, l >= 3 && l <= 9);
}

int main(void) {
  static const int V[] = { -2147483647 - 1, -2147483647, -129, -128, -6, -5, -1, 0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 127, 128, 255, 256, 259, 65535, 65539, 2147483646, 2147483647 };
  static const byte B[] = { 0, 99, 100, 101, 199, 200, 201, 255 };
  int i, n = 0;
  for (i = -300; i < 300; i++) n = n * 7 + step(i);
  printf("step %d\n", n);
  printf("scan %d %d\n", scan("12a9"), scan("z7/:g`f"));
  for (i = 0; i < 8; i++) printf("taken %d\n", taken(B + i));
  for (i = 0; i < 26; i++) {
    int v = V[i];
    ints(v); units(v); bytes(v); chars(v); shorts(v); words(v); edges(v); others(v + 0.5, (long long)v << 1);
    printf("pair %d %d%d %d %d\n", v, two(v, 9 - v), called(v), moved(v & 15), moved_first(v & 15));
  }
  printf("calls %d\n", calls);
  return 0;
}
