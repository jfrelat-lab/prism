/* Switches between constants and chains of equalities: every shape, type, hole and edge. */
#include <stdio.h>
typedef unsigned char byte;

static int calls;
static int next(int v) { calls++; return v; }

static int step(int c) {
  int n;
  switch (c) { case 'a': n = 3; break; case 'b': n = 1; break; case 'c': n = 4; break; case 'd': n = 1; break; default: n = 0; }
  if (c == ' ' || c == '\t' || c == '\n' || c == '\r') n += 10;
  if (c != 'x' && c != 'y' && c != 'z') n += 20;
  return n;
}

static int by_default(int x) { switch (x) { case -2: return 5; case 0: case 1: return -7; case 2: return 'x'; case 5: return 0x7fffffff; default: return 2; } }
static int by_after(int x) { switch (next(x)) { case 1: return 5; case 2: return 7; case 4: break; case 5: return 9; case 6: return 8; } return 11; }
static int by_fall(int x) { switch (x) { case 1: return 5; case 2: return 7; case 3: return 9; case 4: return 8; } x += 5; return x * 3; }
static int holes(int x) { switch (x) { case 1: return 5; case 2: return 7; case 4: return 9; case 5: return 8; } x += 1; return x; }
static int kept(int x) { int r = 50; switch (x) { case 3: r = 5; break; case 1: r = 7; break; case 2: r = 9; break; case 4: r = 8; } return r; }
static int kept_holes(int x) { int r = 50; switch (x) { case 3: r = 5; break; case 1: r = 7; break; case 6: r = 9; break; case 4: r = 8; } return r; }
static int nothing(int x) { int r = 50; switch (x) { case 1: r = 5; break; case 2: r = 7; break; case 3: break; case 4: r = 9; break; case 5: r = 8; break; default: r = 1; } return r; }
static int through(int x) { int r = 0; switch (x) { case 1: r = 5; case 2: r = 7; break; case 3: r = 9; break; case 4: r = 8; break; case 5: r = 2; break; } return r; }
static int two(int x) { int r = 0, q = 0; switch (x) { case 1: r = 5; break; case 2: q = 7; break; case 3: r = 9; break; case 4: r = 8; break; case 5: r = 3; } return r * 100 + q; }
static int braces(int x) { switch (x) { case 1: { return 5; } case 2: { return 7; } break; case 3: return 9; break; case 4: return 8; default: { return 6; } } return 99; }
static int first_default(int x) { switch (x) { default: return 6; case 1: return 5; case 2: return 7; case 3: return 9; case 4: return 8; } }
static int far_apart(int x) { switch (x) { case 1: return 5; case 1000: return 7; case 100000: return 9; case -100000: return 8; } return 0; }
static int edges(int x) { switch (x) { case 2147483647: return 5; case 2147483646: return 7; case 2147483645: return 9; case 2147483644: return 8; } return 0; }
static int bottom(int x) { switch (x) { case -2147483647 - 1: return 5; case -2147483647: return 7; case -2147483646: return 9; case -2147483645: return 8; } return 0; }
static const char *text(int x) { switch (x) { case 1: return "one"; case 2: return "two"; case 3: return "three"; case 4: return "four"; } return "none"; }
static double reals(int x) { switch (x) { case 1: return 1.5; case 2: return -2.5; case 3: return 0.1; case 4: return -0.0; default: return 7; } }
static float singles(int x) { switch (x) { case 1: return 1.5f; case 2: return 0.1f; case 3: return 3; case 4: return 0.3; default: return 0.7f; } }
static unsigned big(unsigned x) { switch (x) { case 0xfffffffeu: return 0xffffffffu; case 0xfffffffdu: return 3000000000u; case 0xffffffffu: return 1; case 0xfffffffcu: return 2; } return 0x80000000u; }
static byte narrow(byte x) { switch (x) { case 1: return 255; case 2: return 259; case 3: return -1; case 4: return 9; default: return 128; } }
static signed char small(short x) { switch (x) { case -1: return -128; case -2: return 200; case -3: return -1; case -4: return 127; } return 0; }
static long long wide(int x) { switch (x) { case 1: return 5; case 2: return 7000000000LL; case 3: return 9; case 4: return 8; } return 0; }
static int in_loop(int x) {
  int i, r = 0;
  for (i = 0; i < 8; i++) {
    switch (i ^ x) { case 1: r += 1; continue; case 2: break; case 3: r = r * 3; break; case 4: r ^= 5; }
    switch (i) { case 1: x = 4; break; case 2: x = 6; break; case 3: x = 1; break; case 4: x = 9; break; }
    r = r * 5 + x;
  }
  return r;
}

static int spread(int c) { return c == 1 || c == 200 || c == 3 || c == 5 || c == 90 || c == 210 || c == 229 || c == 5000; }
static int none_of(int c) { return c != 1 && c != 200 && c != 3 && c != 5 && c != 90 && c != 210 && c != 232; }
static int thirty_two(int c) { return c == 40 || c == 50 || c == 73 || c == 72; }
static int below(int c) { return c == -3 || c == 0 || c == 4 || c == -9; }
static int unsigneds(unsigned c) { return c == 0xffffffffu || c == 0xfffffff0u || c == 0xfffffff8u || c == 2u; }
static int among(int c, int d) { return d > 3 || c == 1 || c == 4 || d == 2 || 6 == c || 9 == c || c == 12 || d == 1; }
static int two_values(int c, int d) { return c == 1 || d == 4 || c == 6 || d == 9; }
static int made(const byte *p) { int c; return (c = *p) == 1 || c == 100 || c == 102 || c == 107 || c == 3; }
static int once(int v) { int c; return (c = next(v)) == 1 || c == 100 || c == 102 || c == 107 || c == 3 || c == 5; }
static int changed(int c) { return c == 1 || (c = c + 1) == 4 || c == 6 || c == 9 || c == 12; }
static int mixed(int c) { return (c == 1 || c == 4 || c == 6) && (c != 4 && c != 9 && c != 12); }

int main(void) {
  static const int V[] = { -2147483647 - 1, -2147483647, -2147483646, -2147483645, -2147483644, -100000, 1000, 5000, 65535, 100000, 2147483643, 2147483644, 2147483645, 2147483646, 2147483647 };
  int i, n = 0;
  for (i = -300; i < 300; i++) n = n * 7 + step(i);
  printf("step %d\n", n);
  for (i = -20; i < 275; i++) {
    int v = i < 260 ? i : V[i - 260]; byte b = v;
    if (v < 15 || i >= 260) {
      printf("ints %d: %d %d %d %d %d %d %d %d %d\n", v, by_default(v), by_after(v), by_fall(v), holes(v), kept(v), kept_holes(v), nothing(v), through(v), two(v));
      printf("more %d: %d %d %d %d %d %s %d\n", v, braces(v), first_default(v), far_apart(v), edges(v), bottom(v), text(v), in_loop(v));
      printf("types %d: %.17g %d %.17g %u %d %d %lld\n", v, reals(v), 1 / reals(v) < 0, singles(v), big(v), narrow(v), small(v), wide(v));
    }
    printf("sets %d: %d%d%d%d%d %d%d%d%d%d %d%d%d%d\n", v, spread(v), none_of(v), thirty_two(v), below(v), unsigneds(v),
      among(v, 0), among(v, 2), among(3, v), two_values(v, 9), two_values(3, v), made(&b), once(v), changed(v), mixed(v));
  }
  printf("calls %d\n", calls);
  return 0;
}
