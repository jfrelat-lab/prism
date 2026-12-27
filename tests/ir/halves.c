/* 64-bit values handed from function to function: the halves of each reach the right place, in the order C calls. */
#include <stdio.h>
#include <stdarg.h>
typedef unsigned long long u64;
typedef long long s64;

static int trace;
static u64 seen(u64 v) { trace = trace * 31 + (int)(v >> 32) + (int)v; return v; }

static u64 rotate(u64 v, int n) { int i; for (i = 0; i < n; i++) v = v << 1 | v >> 63; return v; }
static s64 less(s64 a, s64 b) { int i; for (i = 0; i < 2; i++) a -= b; return a; }
/* a call in the arguments of a call: the second result must not be taken for the first */
static u64 nest(u64 a, u64 b) { return rotate(rotate(a, 3) ^ rotate(b, 5), 7) + rotate(b, 1) * rotate(a, 2); }
/* computes in 64 bits, calls and is called in 64 bits */
static u64 weave(u64 a, s64 b, int n) {
  while (n-- > 0) { a = rotate(a ^ (u64)b, 9) + 0x9e3779b97f4a7c15ULL; b = less(b, (s64)a); }
  return a ^ (u64)b;
}
static u64 fact(u64 n) { return n < 2 ? 1 : n * fact(n - 1); }
static s64 odd(s64 n);
static s64 even(s64 n) { return n == 0 ? 1 : -odd(n - 1); }
static s64 odd(s64 n) { return n == 0 ? 0 : -even(n - 1); }

static double mixed(int a, u64 b, double c, s64 d, float e, u64 f) { int i; for (i = 0; i < a; i++) c += (double)b - (double)d; return c * e + (double)f; }
static void put(u64 *to, u64 v, int k) { int i; for (i = 0; i <= k; i++) to[i] = v + i; }
struct pair { u64 lo, hi; };
static struct pair both(u64 a, s64 b) { struct pair p; int i; for (i = 0; i < 1; i++) { p.lo = a + 1; p.hi = (u64)(b - 1); } return p; }
static u64 of_pair(struct pair p, u64 k) { int i; for (i = 0; i < 3; i++) k += p.lo ^ p.hi; return k; }
static int by_address(u64 a, u64 b) { u64 *p = &b; int i; for (i = 0; i < 2; i++) *p += a; return (int)(b >> 32) ^ (int)b; }
static int ignored(u64 a, int b, u64 c) { int i, s = 0; for (i = 0; i < b; i++) s += i; return s; }
static u64 any(u64 first, int n, ...) { va_list ap; u64 s = first; va_start(ap, n); while (n--) s = s * 3 + va_arg(ap, u64); va_end(ap); return s; }
static u64 choose(int k, u64 a, u64 b) { switch (k) { case 0: return a; case 1: return b; default: break; } return k > 5 ? rotate(a, k) : rotate(b, k); }
static u64 leave(u64 v) { int i; for (i = 0; ; i++) { if (i == 3) goto out; v += rotate(v, i); } out: return v; }
static u64 old(a, b) u64 a; int b; { int i; for (i = 0; i < b; i++) a *= 3; return a; }

typedef u64 (*fn)(u64, int);
static fn by_pointer[] = { rotate, old };

/* a variable an argument after it changes: C leaves the order open, a comma does not */
static u64 stepped(u64 v) { u64 a = v, r; r = (a++, rotate(a, 1)); r += (seen(a), a--, rotate(a, 2)); return r + a; }

int main(void) {
  static const u64 V[] = { 0, 1, 0xffffffffu, 0x100000000ULL, 0x8000000000000000ULL, 0xffffffffffffffffULL, 0x123456789abcdef0ULL };
  int i, j; u64 h = 1, w[4];
  for (i = 0; i < 7; i++) for (j = 0; j < 7; j++) {
    struct pair p = both(V[i], (s64)V[j]);
    h = h * 1000003 ^ nest(V[i], V[j]); h = h * 1000003 ^ weave(V[i], (s64)V[j], 5);
    h = h * 1000003 ^ of_pair(p, V[j]); h = h * 1000003 ^ (u64)by_address(V[i], V[j]);
    h = h * 1000003 ^ (u64)less((s64)V[i], (s64)V[j]);
  }
  printf("calls    %016llx\n", h);
  printf("nest     %016llx %016llx\n", nest(3, 5), nest(V[6], V[4]));
  printf("weave    %016llx\n", weave(V[6], -9, 100));
  printf("fact     %llu %lld %lld\n", fact(20), even(10), odd(7));
  printf("mixed    %.17g\n", mixed(3, V[6], 0.5, -77, 1.5f, V[5]));
  put(w, V[2], 3); printf("put      %llx %llx\n", w[0], w[3]);
  printf("ignored  %d\n", ignored(V[5], 5, V[6]));
  printf("any      %016llx\n", any(V[6], 3, V[2], (u64)7, V[5]));
  printf("choose   %llx %llx %llx %llx\n", choose(0, 5, 6), choose(1, 5, V[4]), choose(3, 5, V[6]), choose(9, V[6], 6));
  printf("leave    %016llx\n", leave(V[6]));
  h = 0; for (i = 0; i < 2; i++) h = h * 7 + by_pointer[i](V[6], 5);
  printf("pointer  %016llx %016llx\n", h, old(V[3], 4));
  h = stepped(V[2]); printf("stepped  %016llx %d\n", h, trace);
  rotate(V[6], 1); seen(seen(V[6]) + 1); printf("dropped  %d\n", trace);
  return 0;
}
