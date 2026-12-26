/* What a conversion does when its operand is, and is not, already what it makes. Each line is one case. */
#include <stdio.h>

enum { NEG = -5 };
typedef struct { float l, b; } Filter;
volatile float k = 0.3f; volatile double big = 3000000000.0; volatile int m = -7; volatile unsigned u = 0xfffffff0u; volatile unsigned char c = 200;

/* Every value here is a float already, except the sums and products. */
static float step(Filter *s, float in, float freq, float reso) {
  float h;
  in += k;
  s->l += freq * s->b - k;
  s->b += freq * (in - s->b * reso - s->l);
  h = in - s->b * reso - s->l;
  s->b += freq * h;
  return h;
}
/* Called without a prototype below: its caller passes doubles, which round here. */
float twice(a, b) float a, b; { return a * a - b * b + (a - b) * (a + b); }
float (*through)() = twice;

static void unsigned_from_float(void) {
  unsigned x = (unsigned)big; int y = (int)(unsigned)big;
  printf("ufloat %u %d %d %d\n", x, y, (int)x < 0, (int)((unsigned)big >> 1));
  printf("ufloat8 %d %d\n", (unsigned char)(big - 2999999999.0), (int)(signed char)(big - 3000000100.0));
}
static void shifts(void) {
  int a = u >> 1, b = u >> 0, d = (int)(u >> 0) >> 1; long long w = (int)(u >> 0);
  printf("shifts %d %d %d %lld %g\n", a, b, d, w, (double)(int)(u >> 0));
}
static void narrow(void) {
  signed char s = c; unsigned char t = m; short h = c * 300; int i = s, j = t, n = (signed char)c, q = (unsigned char)m;
  printf("narrow %d %d %d %d %d %d %d\n", s, t, h, i, j, n, q);
}
static void joined(int z) {
  int a = z ? c : m; unsigned char b = z ? c : m; float f = z ? k : 1.0f / 3; int g = z ? c : (int)(u >> 0);
  printf("joined %d %d %.9g %d %d\n", a, b, f, g, (signed char)(z ? c : 5));
}
static void grows(void) {
  int i, total = 0; unsigned char w = 250; float f = 0, one = 1; short s = 32760;
  for (i = 0; i < 20; i++) { w += 3; s += 5; total += w; f += k; one = one / 3 + f; }
  printf("grows %d %d %d %.9g %.9g\n", total, w, s, f, one);
}
static void masks(void) {
  int a = m & 255, b = m & -256, d = (unsigned char)(m & 255), e = (signed char)(m & 255);
  printf("masks %d %d %d %d %d\n", a, b, d, e, (short)(u & 0xffff));
}
static void constants(void) {
  int a = -5, b = 7; char *p = "abcdef" + 5;
  printf("constants %d %d %c %d\n", b - -5, b - a, p[-2], (int)(p - (p - 3)) - -1);
  printf("far %d\n", (int)((p - (char *)NEG) - (p - (char *)0)));
}
static void doubles(void) {
  double d = k; float f = d, g = d + 1e-9; float n = -f;
  printf("doubles %.9g %.9g %.9g %d %.17g\n", f, g, n, f == d, d * d);
}
static void late(int z) {
  float f, g; int i; double d;
  if (z) f = 16777217, i = 16777217; else f = k, i = 3;
  g = i; d = i; d += f; f = d;
  printf("late %.9g %.9g %.17g\n", f, g, d);
}
static void assigned(void) {
  int a, b, i; float f; unsigned char t;
  a = (b = m) + 4; f = (t = 300.0 * k); b += (a = b) + 3;
  printf("assigned %d %d %d %g\n", a, b, t, f);
  a = c; i = (unsigned char)a; a = m * 1000; printf("reassigned %d %d %d\n", i, (unsigned char)a, (short)a);
}

int main(void) {
  Filter s = {0.1f, 0.2f}; int i; float h = 0;
  for (i = 0; i < 50; i++) h = step(&s, i * 0.01f, 0.17f, 0.9f);
  printf("filter %.9g %.9g %.9g\n", h, s.l, s.b);
  printf("knr %.9g\n", through(0.1, 0.7));
  unsigned_from_float(); shifts(); narrow(); joined(0); joined(1); grows(); masks(); constants(); doubles(); late(0); late(1); assigned();
  return 0;
}
