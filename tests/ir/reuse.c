/* A value read again from memory, and everything that may have changed it since. Each line is one case. */
#include <stdio.h>
#include <string.h>

typedef struct { float l, b; } Filter;
typedef struct Node { int v; struct Node *next; short s[4]; unsigned char c; } Node;
int g, arr[8]; volatile int hot; Filter gf;

static float step(Filter *s, float in, float freq, float reso) {
  float h;
  s->l += freq * s->b;
  s->b += freq * (in - s->b * reso - s->l);
  h = in - s->b * reso - s->l;
  s->b += freq * h;
  return h;
}
static int alias(int *p, int *q) { int a = *p; *q = a + 1; return a + *p; }
static int punned(int *p, float *f) { int a = *p; *f = 1.5f; return a ^ *p; }
static int partial(int *p) { int a = *p; ((unsigned char *)p)[1] = 7; return a + *p; }
static int beside(int *p) { int a = p[0]; p[1] = 9; p[0] = a + p[0]; return p[0] * p[1]; }
static void bump(void) { g++; arr[g & 7] += 3; }
static int called(void) { int a = g; bump(); return a * 10 + g; }
static int moved(int *p) { int a = *p; p++; a = a * 10 + *p; p += a & 1; return a * 10 + *p; }
static int left_behind(int *p) { int *q = p + 1, a; p++; a = p[1]; return a * 10 + *q; }
static int indexed(int *p, int i) { int a = p[i]; i++; a += p[i] * 10; p[i - 1] = 4; i--; return a + p[i] * 100 + p[i + 1]; }
static int looped(int *p, int n) { int s = p[0], i; for (i = 0; i < n; i++) { s += p[0]; p[0] = s & 15; s += p[0]; } return s + p[0]; }
static int either(int *p, int z) { int s = 0; if (z) { p[0] = 5; s = p[1]; } else p[1] = 6; return s + p[0] * 10 + p[1]; }
static int shorted(int *p, int z) { int s = (z && (p[0] = 3)) ? p[1] : p[2]; return s * 100 + p[0] * 10 + (z ? (p[1] = 2) : p[1]) + p[1]; }
static int cases(int *p, int k) { int s = p[0]; switch (k) { case 0: p[0] = 8; case 1: s += p[0]; break; default: s -= p[0]; } return s + p[0]; }
static int narrowed(Node *n, int v) { int a; n->c = v; a = n->c; n->s[1] = v * 3; a += n->s[1]; return a + (signed char)n->c; }
static int chained(Node *n) { int a = n->next->v; n->next->v = 5; a += n->next->v; n->next = n->next->next; return a * 10 + n->next->v; }
static int copied(int *p, int *q) { int a = p[0] + p[1]; memcpy(p, q, 8); a = a * 10 + p[0] + p[1]; *(Filter *)p = gf; return a + p[0]; }
static int own_address(int **p, int *q) { int a = **p; *p = q; return a * 10 + **p; }
static int across(int *p) { unsigned char *c = (unsigned char *)p; int a = c[1]; *(short *)p = 0x0605; return a * 10 + c[1]; }
static int headed(int *p) { int a = p[0], i; for (i = 0; i < 9 && p[0] < 9; i++) p[0] += a; return i * 100 + p[0]; }
static int again(int *p) { int s = p[0], n = 0; top: s += p[0]; p[0]++; if (++n < 3) goto top; return s * 10 + p[0]; }
static int spin(void) { int a = hot; hot = a + 1; a += hot; return a + hot; }
static double wide(double *d, long long *w) { double a = *d; *w = 0x4000000000000000LL; return a + *d; }

int main(void) {
  Filter s = {0.1f, 0.2f}; int i, a[4]; float h = 0; double d = 1.25; long long w; Node n[3];
#define A(v0, v1, v2, v3) (a[0] = v0, a[1] = v1, a[2] = v2, a[3] = v3, a)
  for (i = 0; i < 50; i++) h = step(&s, i * 0.01f, 0.17f, 0.9f);
  printf("filter %.9g %.9g %.9g\n", h, s.l, s.b);
  i = alias(A(1, 2, 3, 4), a); printf("alias %d %d\n", i, alias(a, a + 1));
  printf("punned %d\n", punned(A(1, 2, 3, 4), (float *)a));
  printf("partial %d\n", partial(A(1, 2, 3, 4)));
  printf("beside %d\n", beside(A(1, 2, 3, 4)));
  i = called(); printf("called %d %d\n", i, called());
  printf("moved %d\n", moved(A(1, 2, 3, 4)));
  printf("left_behind %d\n", left_behind(A(1, 2, 3, 4)));
  printf("indexed %d\n", indexed(A(1, 2, 3, 4), 1));
  printf("looped %d\n", looped(A(1, 2, 3, 4), 5));
  i = either(A(1, 2, 3, 4), 0); printf("either %d %d\n", i, either(A(1, 2, 3, 4), 1));
  i = shorted(A(1, 2, 7, 4), 0); printf("shorted %d %d\n", i, shorted(A(1, 2, 7, 4), 1));
  i = cases(A(1, 2, 3, 4), 0); i = i * 100 + cases(A(1, 2, 3, 4), 1); printf("cases %d %d\n", i, cases(A(1, 2, 3, 4), 2));
  printf("narrowed %d\n", narrowed(n, 456));
  n[0].next = n + 1; n[1].next = n + 2; n[1].v = 3; n[2].v = 8;
  printf("chained %d\n", chained(n));
  gf.l = 2.5f; printf("copied %d\n", copied(A(1, 2, 3, 4), a + 2));
  { int x = 3, y = 4, *p = &x; printf("own_address %d\n", own_address(&p, &y)); }
  printf("again %d\n", again(A(1, 2, 3, 4)));
  printf("across %d\n", across(A(0x1234, 2, 3, 4)));
  printf("headed %d\n", headed(A(1, 2, 3, 4)));
  printf("spin %d\n", spin());
  printf("wide %g\n", wide(&d, (long long *)&d));
  return 0;
}
