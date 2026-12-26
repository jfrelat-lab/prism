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
  far_[0] = 1; return 0;
}
