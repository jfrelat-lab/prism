/* Small functions put in place of their calls, and what a call does that the copy must do too. Each line is one case. */
#include <stdio.h>

typedef struct { int n, *data; float w; unsigned char c; } Box;
int g, order[8], at;

static int note(int v) { order[at++ & 7] = v; return v; }
static int less(int a, int b) { return a - b; }
static int twice(int a) { return a + a; }
static int square(int a) { return a * a; }
static int assigned(int a) { a += 3; a *= 2; return a; }
static int locals(int a, int b) { int t = a * b, u = t - a; return t ^ u; }
static int byte(unsigned char c) { return c + 1; }
static int sbyte(signed char c) { return c * 2; }
static unsigned char wraps(int v) { return v; }
static float single(double d) { return d; }
static double promoted(float f) { return f * 3; }
static int size(const Box *b) { return b->n; }
static int *slot(Box *b, int i) { return b->data + i; }
static void put(Box *b, int i, int v) { b->data[i] = v; g++; }
static unsigned half(unsigned v) { return v >> 1; }
static int pick(int c, int a, int b) { return c ? a : b; }
static int outer(int a) { return twice(a + 1) + twice(a - 1); }
static int fact(int n) { return n < 2 ? 1 : n * fact(n - 1); }
static int even(int n); static int odd(int n) { return n == 0 ? 0 : even(n - 1); } static int even(int n) { return n == 0 ? 1 : odd(n - 1); }
static int address(int a) { int *p = &a; *p += 5; return a; }
static int text(void) { return "abc"[1]; }
static int counter(void) { static int n = 4; return ++n; }
static int unused(int a, int b) { return a; }
static long long wide(int a) { return (long long)a << 33; }
static int logical(int a, int b) { return a && b; }
static int via(int (*f)(int), int a) { return f(a); }
double later(double x);
static double before(double x) { return later(x) + 1; }
double later(double x) { return x / 3; }

int main(void) {
  int a[4] = {1, 2, 3, 4}, i = 5, s = 0; Box b = {4, 0, 1.5f, 250}; b.data = a;
  i = note(7); i = less(i, note(2)); printf("order %d %d %d\n", i, order[0], order[1]);
  i = 5; s = twice(i++); printf("effect %d %d %d\n", s, i, square(i & 1 ? 3 : 2));
  i = 4; printf("once %d", square(++i)); printf(" %d\n", i);
  i = 6; s = assigned(i); printf("assigned %d %d\n", s, i);
  printf("locals %d %d\n", locals(3, 9), locals(locals(1, 2), 5));
  printf("byte %d %d %d\n", byte(300), sbyte(200), wraps(511));
  printf("floats %.9g %.17g\n", single(0.1), promoted(0.1f));
  for (i = 0, s = 0; i < size(&b); i++) { *slot(&b, i) += i; s = s * 10 + *slot(&b, i); } printf("members %d\n", s);
  put(&b, 2, 77); printf("put %d %d\n", a[2], g);
  printf("unsigned %u\n", half(0xfffffff0u));
  i = note(3); s = pick(i, note(4), i); printf("pick %d %d\n", s, at);
  printf("outer %d\n", outer(10));
  printf("recursive %d %d %d\n", fact(6), even(7), odd(7));
  printf("address %d %d\n", address(4), text());
  s = counter(); printf("static %d %d\n", s, counter());
  printf("unused %d", unused(1, note(9))); printf(" %d\n", at);
  printf("wide %lld\n", wide(3));
  printf("logical %d %d\n", logical(4, 0), logical(4, 8));
  printf("pointer %d\n", via(twice, 21));
  printf("later %.17g\n", before(2));
  return 0;
}
