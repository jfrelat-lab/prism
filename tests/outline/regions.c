/*
 * regions.c -- functions with no switch to split, for tools/gate-outline.mjs, built with every run of
 * statements outline.js can move out moved out (outlineRegions, thresholds forced small) and with
 * none. A region copies the locals it names in and the ones it assigns back, so this exercises what
 * that copy must keep: every scalar type (char, unsigned, float, double, long long both signs, a
 * pointer, a function pointer), a local whose address is taken (it stays in the frame), a static
 * local, a name a block redeclares, a structure parameter and a VLA (both keep their region in place),
 * a variable written in a region and read after it, one written on only one path, recursion through a
 * region while another call of the same region is under way, and every way out: break, continue,
 * return with a value from inside loops, a goto turned into a labelled block (structure.js), and a
 * switch around a region whose case labels fall through.
 */
#include <stdio.h>
#include <string.h>

struct pt { int x, y; };

static int sq(int v) { return v * v; }

static long long mix(int n, struct pt p) {
  char c = -3;
  unsigned u = 0xfffffff0u;
  float f = 1.5f;
  double d = 0.25;
  long long ll = -5;
  unsigned long long ull = 0xffffffffffffff00ull;
  int arr[8] = { 1, 2, 3, 4, 5, 6, 7, 8 };
  int *ptr = arr + 2;
  int (*fn)(int) = sq;
  int addr = 11, *pa = &addr;
  static int calls;
  int i, only_one_path, acc = 0;
  calls++;
  for (i = 0; i < n; i++) {
    c = (char)(c * 7 + i);
    u += (unsigned)i * 0x10000001u;
    f += 0.5f;                  /* exact: x87 and SSE agree */
    d += 0.25 * (i & 3);
    ll = (ll * 3 - i) % 1000000007LL;
    ull = ull * 5 + (unsigned long long)i;
    ptr = arr + (i & 7);
    acc += *ptr + fn(i & 3);
    *pa += i;
    if (i == 3) continue;
    if (acc > 400) break;
    {
      int c = i * 2;            /* redeclares c in a block */
      acc += c;
    }
  }
  if (n & 1) only_one_path = 5; else only_one_path = 9;
  acc += only_one_path + p.x * p.y + addr + calls;
  printf("mix c=%d u=%u f=%.6f d=%.6f ll=%lld ull=%llu acc=%d\n", c, u, f, d, ll, ull, acc);
  return ll + (long long)ull + acc;
}

static int vla(int n) {
  int a[n], i, s = 0;
  for (i = 0; i < n; i++) a[i] = i * i;
  for (i = 0; i < n; i++) s += a[i] ^ i;
  return s;
}

/* Recursion through a region: the inner call runs the same region while the outer one is inside it. */
static int rec(int depth, int seed) {
  int a = seed, b = seed * 3, r = 0;
  a += depth;
  b ^= a;
  if (depth > 0) {
    r = rec(depth - 1, a + b);
    a += r;
    b -= r;
  }
  r = a * 31 + b;
  return r & 0xffff;
}

static int ways(int k) {
  int i, j, t = 0;
  for (i = 0; i < 10; i++) {
    for (j = 0; j < 10; j++) {
      if (j == k) break;
      if ((i + j) % 3 == 0) continue;
      t += i * j;
      if (t > 500 + k * 10) return t + 100000;
    }
    if (i == k + 2) goto done;
    t ^= i;
  }
  t = -t;
done:
  switch (k % 4) {
  case 0:
    t += 1;
  case 1:
    t += 10;
    t *= 2;
    break;
  case 2:
    t -= 7;
  default:
    t += 3;
  }
  return t;
}

static void noret(int *out, int k) {
  int x = k;
  while (x > 1) {
    if (x & 1) x = 3 * x + 1; else x /= 2;
    (*out)++;
    if (*out > 1000) return;
  }
}

int main(void) {
  struct pt p = { 3, 4 };
  int k, steps = 0;
  for (k = 0; k < 9; k++) printf("mix %d -> %lld\n", k, mix(k * 13, p));
  printf("vla %d %d\n", vla(5), vla(17));
  printf("rec %d %d\n", rec(5, 1), rec(9, 7));
  for (k = 0; k < 8; k++) printf("ways %d -> %d\n", k, ways(k));
  for (k = 1; k < 30; k++) noret(&steps, k);
  printf("collatz %d\n", steps);
  printf("%s\n", __func__);
  return 0;
}
