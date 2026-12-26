/* What is known of one object while another is stored to, and what two ways that meet both know. Each line is one case. */
#include <stdio.h>
#include <string.h>

typedef struct { int n, at; int room[4]; } Bag;
int j = 1, k = 2, l = 3, near[4]; static int far_[4]; double e[4] = {1, 2, 3, 4}; Bag bag; extern int late[]; int *to = &k;
typedef union { int i; unsigned char c[4]; } Both; Both both;

static void turn(void) { e[j] = e[k]; e[k] = e[l]; e[l] = e[j]; }
static int own_field(int i) { bag.n = 3; bag.room[i] = 40; return bag.n; }
static int own_end(int i) { bag.at = 5; ((int *)&bag)[i] = 60; return bag.at; }
static int by_pointer(int i) { k = 5; to[i] = 9; return k; }
static int by_argument(int *p) { l = 5; *p = 11; return l; }
static int parts(int i) { both.i = 0x01020304; both.c[i] = 9; return both.i; }
static int moved(int i, int n) { int *p = near; j = 4; if (n) p = &j; p[i] = 6; return j; }
static int locals(int i) { int a[4], b[4], s; memset(a, 0, sizeof a); memset(b, 0, sizeof b); a[1] = 3; b[i] = 8; s = a[1]; a[i] = 7; return s * 100 + a[1] * 10 + b[1]; }
static int escaped(int i) { int a[4], *p; a[1] = 3; a[2] = 4; p = &a[1]; to = p; near[i & 3] = 5; to[0] = 8; to = &k; return a[1] * 10 + a[2]; }
static int declared(int i) { late[1] = 2; near[i] = 3; return late[1]; }

static int choose(int a) { if (a > 2) k = 1; else k = 0; if (k == 1) j = 2; else j = 3; if (j > 2) l = 0; else l = 1; return j * 100 + k * 10 + l; }
static int one_side(int a) { k = 7; if (a > 2) k = a; return k * 2; }
static int leaves(int a) { if (a > 2) k = 5; else if (a > 1) return 90; else k = 6; return k; }
static int nested(int a) { if (a & 1) { if (a & 2) k = 3; else k = 4; } else { k = 5; if (a & 2) l = 1; } return k; }
static int lost(int a) { if (a & 1) k = 3; else { k = 4; to[0] = 8; } return k; }
static int other_way(int a, int b) { if (a) { near[0] = b; near[1] = b + 1; } else { near[1] = b + 2; near[0] = b + 3; } return near[0] * 100 + near[1]; }
static int peak(const int *v, int n) { int i; k = v[0]; for (i = 1; i < n; i++) { if (v[i] > k) k = v[i]; else k--; } return k; }
static int swaps(int n) { int i; j = 1; k = 2; for (i = 0; i < n; i++) { if (i % 3) { int t = j; j = k; k = t; } else { j += k; } } return j * 100 + k; }
static unsigned narrow(int a) { static unsigned char c; if (a) c = 300; else c = a - 1; return c; }
static int stops(int n) { int i; k = 0; for (i = 0; i < n; i++) { if (i == 3) k = 9; else if (i == 5) break; else k += 2; if (k == 13) continue; near[k & 3] = i; } return k * 10 + near[1]; }

/* a subscript worked out twice: the same place if nothing it is made of has changed, and how far apart two of them are */
static void product(int n, int *c, const short *a, const short *b) {
  int i, j, m;
  for (i = 0; i < n; i++) for (j = 0; j < n; j++) { c[i * n + j] = 0; for (m = 0; m < n; m++) c[i * n + j] += a[i * n + m] * b[m * n + j]; }
}
static int same_cell(int *c, int i, int n) { c[i * n + 1] = 5; c[i * n + 2] = 6; c[n * i + 1] = 7; return c[i * n + 1] * 10 + c[i * n + 2]; }
static int row_moves(int *c, int i, int n) { c[i * n] = 5; i++; return c[i * n]; }
static int before(int *c, int i) { c[i - 1] = 3; c[i] = 4; c[i + 1] = 5; return c[i - 1] * 100 + c[i] * 10 + c[i + 1]; }
static int masked(int *c, int i) { c[i & 3] = 3; c[i & 1] = 4; return c[i & 3]; }
static int two_ways(int *c, int i) { c[i & 3] = 9; return c[i ^ 3]; }
static int cut(int i) { near[i - 256] = 6; near[1] = 4; i -= 256; near[i] = 3; i += 256; return near[(unsigned char)i]; }
static int low(int *c, int i) { c[i] = 8; return c[(unsigned char)i]; }
static int shifted(int *c, int i) { c[(i >> 30) & 7] = 1; c[((unsigned)i >> 30) & 7] = 2; return c[(i >> 30) & 7]; }
static int as_byte(int *c, int i) { c[(unsigned char)i] = 1; c[(signed char)i + 2] = 2; c[i & 7] = 3; return c[(unsigned char)i] * 10 + c[(signed char)i + 2]; }
static int by_byte(unsigned char *t, unsigned char x) { near[x & 3] = 1; t[0]++; x += 1; near[x & 3] += 5; return near[(x - 1) & 3] * 10 + near[x & 3]; }
static int somewhere(int i) { k = 2; near[i % 3] = 9; return k * 10 + near[1]; }
static int elsewhere(int i) { near[0] = 1; near[i % 3] = 9; return near[i % 2]; }

static int rounds(int *c, int i) {
  int x = i, y = i + 1;
#define ROUND x = x * y + (x ^ y); y = (x & y) + x * 3;
#define ROUNDS ROUND ROUND ROUND ROUND ROUND ROUND ROUND ROUND
  ROUNDS ROUNDS ROUNDS ROUNDS
  c[x & 7] = 4; return c[x & 7] + y;
}

int late[4];
int main(void) {
  int i, v[6] = {3, 9, 2, 12, 1, 1};
  for (i = 0; i < 4; i++) turn();
  printf("turn %g %g %g %g\n", e[0], e[1], e[2], e[3]);
  printf("own_field %d %d\n", own_field(0), own_field(-2));
  printf("own_end %d %d\n", own_end(2), own_end(1));
  i = by_pointer(0); printf("by_pointer %d %d\n", i, k);
  printf("by_argument %d %d\n", by_argument(&l), by_argument(&k));
  printf("parts %x %x\n", parts(0), parts(3));
  printf("moved %d %d\n", moved(0, 0), moved(0, 1));
  printf("locals %d %d\n", locals(1), locals(2));
  printf("escaped %d\n", escaped(1));
  i = declared(1); printf("declared %d %d\n", i, near[1]);
  printf("choose %d %d\n", choose(1), choose(3));
  printf("one_side %d %d\n", one_side(1), one_side(3));
  printf("leaves %d %d %d\n", leaves(1), leaves(2), leaves(3));
  printf("nested %d %d %d %d\n", nested(0), nested(1), nested(2), nested(3));
  printf("lost %d %d\n", lost(0), lost(1));
  printf("other_way %d %d\n", other_way(0, 1), other_way(1, 1));
  printf("peak %d\n", peak(v, 6)); printf("swaps %d\n", swaps(7));
  printf("narrow %u %u\n", narrow(0), narrow(1));
  printf("stops %d\n", stops(9));
  { short a[9], b[9]; int c[9], n[9];
    for (i = 0; i < 9; i++) { a[i] = i * 3 - 7; b[i] = 11 - i * 2; n[i] = i; }
    product(3, c, a, b); printf("product %d %d %d %d\n", c[0], c[1], c[5], c[8]);
    product(2, (int *)a, a, b); printf("product_over %d %d %d\n", a[0], a[1], a[7]);
    printf("same_cell %d\n", same_cell(n, 1, 3)); printf("row_moves %d\n", row_moves(n, 1, 3));
    printf("before %d\n", before(n, 4));
    printf("masked %d %d\n", masked(n, 2), masked(n, 5));
    memset(n, 0, sizeof n); printf("shifted %d %d\n", shifted(n, 5), shifted(n, 1 << 31));
    printf("as_byte %d\n", as_byte(n, 257)); { unsigned char t[2] = {4, 0}; printf("by_byte %d\n", by_byte(t, 2)); }
    printf("somewhere %d %d\n", somewhere(4), elsewhere(4)); }
  { static int big[300]; big[1] = 5; printf("low %d\n", low(big, 257)); big[1] = 6; big[2] = 7; printf("two_ways %d\n", two_ways(big, 2)); printf("cut %d\n", cut(257)); printf("rounds %d\n", rounds(big, 5)); }
  far_[0] = 1; return 0;
}
