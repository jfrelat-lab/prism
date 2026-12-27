/* Short loops that always run the same turns, and those that must stay loops. Each line is one case. */
#include <stdio.h>
typedef struct { int v[4]; } V;
typedef struct { float x[3]; } P3;
int G[16], calls;
static V sum(V a, V b) { V r; int k; for (k = 0; k < 4; k++) r.v[k] = a.v[k] + b.v[k]; return r; }
static float dot(P3 a, P3 b) { float s = 0; for (int i = 0; i < 3; i++) s += a.x[i] * b.x[i]; return s; }
static int lanes(int n) { V a = {{n, n + 1, n + 2, n + 3}}, b = {{5, 6, 7, 8}}; a = sum(sum(a, b), b); return a.v[0] * 1000 + a.v[1] * 100 + a.v[2] * 10 + a.v[3]; }
static int after(int n) { int k; for (k = 1; k <= 5; k += 2) n = n * 3 + k; return n * 10 + k; }
static int down(int n) { int k; for (k = 6; k > 0; k -= 2) G[k] = n + k; for (k = 3; k >= 0; --k) n = n * 2 + G[k * 2]; return n + k; }
static int none(int n) { int k; for (k = 4; k < 4; k++) n += 100; return n + k; }
static int eight(int n) { int k; for (k = 0; k < 8; k++) n ^= n << k; return n; }
static int nine(int n) { int k; for (k = 0; k < 9; k++) n = n * 5 + k; return n; }
static int leave(int n) { int k; for (k = 0; k < 4; k++) { if (n == k) break; n += 10; } return n * 10 + k; }
static int skip(int n) { int k; for (k = 0; k < 4; k++) { if (k == 2) continue; n = n * 3 + k; } return n; }
static int found(int n) { int k; for (k = 0; k < 4; k++) if (G[k * 2] == n) return k; return -1; }
static int touched(int n) { int k; for (k = 0; k < 4; k++) { n += k; if (n & 1) k++; } return n * 10 + k; }
static int bound(int n) { int k, s = 0; for (k = 0; k < n; k++) s = s * 7 + k; return s; }
static int start(int n) { int s = 1, k = n & 1; for (; k < 4; k++) s = s * 7 + k; return s; }
static int pointed(int n) { int k, *p = &k; for (k = 0; k < 4; k++) { n = n * 3 + k; *p += n & 1; } return n; }
static int nested(int n) { int i, j, s = 0; for (i = 0; i < 3; i++) for (j = 0; j < 3 - i; j++) s = s * 3 + n * i + j; return s; }
static int square(int n) { int m[3][3], i, j; for (i = 0; i < 3; i++) for (j = 0; j < 3; j++) m[i][j] = n * i - j; for (i = 0, n = 0; i < 3; i++) n = n * 11 + m[i][2 - i]; return n; }
static int inside(int n) { int k, s = 0; for (k = 0; k < 4; k++) { int t = n + k, *q = &t; *q += 3; s = s * 5 + t; } return s; }
static int kept(int n) { int k, last = 0, s = 0; for (k = 0; k < 4; k++) { int t = last + n; s = s * 3 + t; last = t; } return s; }
static int stale(int n) { int k, s = 0, t = 1; for (k = 0; k < 4; k++) { s = s * 3 + t; t = n + k; } return s; }
static int bump(void) { return ++calls; }
static int called(int n) { int k; calls = 0; for (k = 0; k < 3; k++) n = n * 10 + bump(); return n; }
static int both(int n) { int a, b; for (a = 0, b = 9; a < 4; a++, b--) n = n * 3 + a * b; return n * 100 + b; }
static int parity(int n) { int k, s = 0; for (k = 0; k < 6; k++) s += (k % 2 ? n : -n) * (k / 2 + 1); return s; }
static unsigned wraps(unsigned n) { unsigned k; for (k = 0xfffffffeu; k != 2; k++) n = n * 3 + k; return n; }
static unsigned above(unsigned n) { unsigned k; for (k = 0x40000000u; k > 5; k += 0x40000000u) n = n * 3 + k; return n + k; }
static unsigned below(unsigned n) { unsigned k; for (k = 3; k < 4; k--) n = n * 3 + k; return n + k; }
static int small(int n) { unsigned char k; for (k = 254; k > 250; k++) n++; return n * 10 + k; }
static int wide(int n) { long long s = n; int k; for (k = 0; k < 4; k++) s = s * 100003 + k; return (int)(s >> 20); }
static int cond(int n) { int k, s = 0; for (k = 0; k < 5; k++) { if (n & (1 << k)) s = s * 3 + k; else { int t = s; s = t * 2 - 1; } } return s; }
static int swapped(int n) { int t[4], k; for (k = 0; k < 4; k++) t[k] = n * k; for (k = 0; k < 2; k++) { int u = t[k]; t[k] = t[3 - k]; t[3 - k] = u; } return t[0] * 1000 + t[1] * 100 + t[2] * 10 + t[3]; }
static int choose(int n) { int k, s = 0; for (k = 0; k < 3; k++) s = s * 10 + (k == 1 ? n : k); return s; }

int main(void) {
  P3 a = {{1.5f, 2.25f, -3}}, b = {{0.1f, 7, 11}};
  printf("lanes %d\n", lanes(3)); printf("dot %.9g\n", dot(a, b)); printf("after %d\n", after(2)); printf("down %d\n", down(3));
  printf("none %d\n", none(3)); printf("eight %d\n", eight(3)); printf("nine %d\n", nine(3)); printf("leave %d %d\n", leave(1), leave(30));
  printf("skip %d\n", skip(2)); printf("found %d %d\n", found(G[4]), found(-7)); printf("touched %d %d\n", touched(0), touched(1));
  printf("bound %d\n", bound(5)); printf("start %d %d\n", start(0), start(1)); printf("pointed %d\n", pointed(3)); printf("nested %d\n", nested(4));
  printf("square %d\n", square(5)); printf("inside %d\n", inside(6)); printf("kept %d\n", kept(6)); printf("stale %d\n", stale(6));
  printf("called %d\n", called(4)); printf("both %d\n", both(4)); printf("parity %d\n", parity(4)); printf("wraps %u\n", wraps(4)); printf("above %u\n", above(4)); printf("below %u\n", below(4));
  printf("small %d\n", small(4)); printf("wide %d\n", wide(4)); printf("cond %d %d\n", cond(21), cond(10)); printf("swapped %d\n", swapped(2)); printf("choose %d\n", choose(7));
  return 0;
}
