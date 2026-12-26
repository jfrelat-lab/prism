/* A local object whose address goes nowhere, kept in variables, and what must keep it in memory. Each line is one case. */
#include <stdio.h>
#include <string.h>

typedef struct { double re, im; } Z;
typedef struct { int a; short s[2]; unsigned char c, d; float f; } Mix;
typedef struct { Z p, q; int n; } Two;
union U { int i; float f; unsigned char c[4]; };
int seen; int *kept;

static Z make(double a, double b) { Z z; z.re = a; z.im = b; return z; }
static Z mul(Z a, Z b) { return make(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re); }
static Z add(const Z *a, const Z *b) { Z z; z.re = a->re + b->re; z.im = a->im + b->im; return z; }
static double norm(const Z *z) { return z->re * z->re + z->im * z->im; }
static int escape(double x, double y) { Z c = make(x, y), z = make(0, 0); int i; for (i = 0; i < 60 && norm(&z) < 4; i++) { Z t = mul(z, z); z = add(&t, &c); } return i; }
static int mixed(int v) { Mix m; m.a = v; m.s[0] = v; m.s[1] = v >> 4; m.c = v; m.d = -1; m.f = v / 3.0; return m.a + m.s[0] * 3 + m.s[1] * 5 + m.c * 7 + m.d + (int)m.f; }
static int cleared(int v) { Mix m; memset(&m, 0, sizeof m); m.a = v; return m.a + m.s[1] + m.c + (int)m.f; }
static int zeroed(int v) { Mix m = {0}; if (v & 1) m.s[0] = v; return m.s[0] * 2 + m.d; }
static int punned(float f) { union U u; u.f = f; return u.i; }
static int bytes(int v) { union U u; u.i = v; return u.c[0] * 2 + u.c[3]; }
static int part(int v) { int x = v; ((unsigned char *)&x)[1] = 9; return x; }
static int indexed(int i) { int t[4]; t[0] = 3; t[1] = 5; t[2] = 7; t[3] = 11; return t[i & 3] + t[1]; }
static int fixed(int i) { int t[4]; t[0] = i; t[1] = t[0] + 1; t[2] = t[1] * 2; t[3] = t[2] - t[0]; return t[3] * 100 + t[2]; }
static void store(int *p) { *p += 1; seen = *p; }
static int passed(int v) { int x = v; store(&x); return x * 10 + v; }
static int remembered(int v) { int x = v; kept = &x; x += 2; seen = *kept; return seen; }
static int through(int v) { int x = v, *p = &x; *p += 4; p[0] *= 2; return x + *p; }
static int either(int v) { int x = v, y = 2 * v, *p = v & 1 ? &x : &y; *p = 50; return x * 100 + y; }
static int moved(int v) { int t[2], *p = t; t[0] = v; t[1] = v + 1; p++; *p += 5; return t[0] * 100 + t[1]; }
static int whole(int v) { Two a, b; a.p = make(v, 1); a.q = make(2, v); a.n = v; b = a; b.p.re += 1; a.q = b.p; return a.p.re * 1000 + a.q.re * 100 + b.q.im * 10 + b.n; }
static int outside(Two *o, int v) { Two a = *o; a.n += v; a.p.im = v; *o = a; return o->n + o->p.im + o->q.re; }
static int inner(int v) { Two a; Z *q = &a.q; a.n = 1; q->re = v; q->im = 3; return a.q.re * 10 + a.q.im + a.n; }
static int held(int v) { volatile int x = v; x += 1; return x; }
static long long wide(int v) { struct { long long a; int b; } w; w.a = (long long)v << 20; w.b = v; return w.a + w.b; }
static int turns(int n) { int i, s = 0; for (i = 0; i < n; i++) { Mix m; m.a = i; m.c = 250 + i; s = s * 3 + m.a + m.c; } return s; }
static int beyond(int v) { struct { int a[2]; int b; } w; w.a[0] = v; w.a[1] = 2; w.b = 3; memcpy(w.a, &w.b, 4); return w.a[0] * 10 + w.a[1]; }
static int stowed(int v, int w) { int x = v, y = w, *p, *q = 0, s; if (v > w) q = &y; s = *(p = &x); *(q = q ? q : &x) += 5; p = p == &x ? &y : p; *p += 1; return s * 100 + x * 10 + y; }
typedef struct { int a : 11, b : 9; unsigned c : 3; int d; } Bits;
static int bits(int v) { Bits t = {v, -3, 5, 7}, u; u = t; u.c++; return u.a * 1000 + u.b * 100 + u.c * 10 + u.d; }
static int past(int v) { int t[2], u[2], *e = &t[2], *p = t, s = 0; t[0] = v; t[1] = v * 2; u[0] = 9; u[1] = 8; while (p != e) s = s * 10 + *p++; return s * 100 + u[0] * 10 + u[1]; }
static int noted(int v) { int x = v, y = 9, *p, s = *(p = &x); if (v > 5) p = &y; return s * 10 + *p; }
static int cut(float f) { Mix m; m.c = f; m.s[0] = f * 300; return m.c * 7 + m.s[0]; }
static void outward(const Two *o, Two *r, int v) { Two a = *o; a.n += v; *r = a; }
static void (*volatile outwards)(const Two *, Two *, int) = outward;   /* not inlined: `r` stays in memory */
static int signs(int v) { union { signed char s; unsigned char u; } a; union { int i; unsigned u; } b; a.s = v; b.i = v; return a.u + (b.u > 9) * 1000; }
static int seen_twice(int v) { volatile int t[2]; t[0] = v; t[1] = t[0] + t[0]; return t[1]; }
static int block(int v) { Two t = {{v, 2}, {3, 4}, 5}; double _Complex z = v; int k = ({ Z *p = &t.q; int w = p->re; p->im += w; w + t.n; }); return k * 100 + t.q.im + ({ double _Complex y = z * z; __real__ y; }); }
static int swap(int a, int b) { int t[2], u; t[0] = a; t[1] = b; u = t[0]; t[0] = t[1]; t[1] = u; return t[0] * 100 + t[1]; }
static int param(int a, int b) { int *p = &a; *p += b; return a * 2; }
static int entry(int a, int b) { int *p = &a, i; for (i = 0; i < 3; i++) *p += b; return a * 2; }

int main(void) {
  Two t = {{1, 2}, {3, 4}, 5}; int i, s;
  for (i = 0, s = 0; i < 40; i++) s = s * 7 % 100003 + escape(i / 13.0 - 2, i / 30.0 - 0.6); printf("escape %d\n", s);
  printf("mixed %d %d\n", mixed(70000), mixed(-300));
  printf("cleared %d zeroed %d %d\n", cleared(6), zeroed(7), zeroed(8));
  printf("punned %d bytes %d part %d\n", punned(1.5f), bytes(0x7f000012), part(-1));
  printf("indexed %d %d fixed %d\n", indexed(0), indexed(3), fixed(8));
  i = passed(5); printf("passed %d %d\n", i, seen);
  i = remembered(5); printf("remembered %d %d\n", i, seen);
  printf("through %d either %d %d moved %d\n", through(3), either(3), either(4), moved(3));
  printf("whole %d\n", whole(4));
  i = outside(&t, 7); printf("outside %d %d %g %g\n", i, t.n, t.p.re, t.p.im);
  printf("inner %d held %d wide %lld\n", inner(6), held(6), wide(6));
  printf("stowed %d %d\n", stowed(3, 4), stowed(5, 2));
  printf("bits %d\n", bits(6));
  printf("past %d\n", past(3));
  printf("noted %d %d cut %d %d signs %d %d\n", noted(3), noted(7), cut(300.5f), cut(3), signs(-2), signs(5));
  { Two r = {{0, 0}, {0, 0}, 0}; outwards(&t, &r, 3); printf("outward %g %g %g %g %d %d\n", r.p.re, r.p.im, r.q.re, r.q.im, r.n, seen_twice(4)); }
  printf("block %d\n", block(6));
  printf("turns %d beyond %d swap %d param %d %d\n", turns(9), beyond(4), swap(3, 8), param(3, 4), entry(3, 4));
  return 0;
}
