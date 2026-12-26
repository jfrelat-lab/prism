/* A value carried in a variable from one turn of a loop to the next, and what must stop it. Each line is one case. */
#include <stdio.h>
#include <string.h>

typedef struct { int n, sum; int *data; short tag; } Box;
int g, table[16]; volatile int hot;

static double weight(int i, int j) { return 1.0 / ((i + j) * (i + j + 1) / 2 + i + 1); }
static void rows(int n, const double *u, double *out) {
  int i, j;
  for (i = 0; i < n; i++) { out[i] = 0; for (j = 0; j < n; j++) out[i] += weight(i, j) * u[j]; }
}
static int total(Box *b) { int i; b->sum = 0; for (i = 0; i < b->n; i++) b->sum += b->data[i]; return b->sum; }
static int inside(int *a, int n) { int i; a[2] = 1; for (i = 0; i < n; i++) a[2] += a[i]; return a[2]; }
static int through(int *a, int *p, int n) { int i; a[0] = 1; for (i = 0; i < n; i++) { a[0] += 2; p[i & 1] += 5; } return a[0]; }
static int skips(int *a, int n) { int i; a[0] = 0; for (i = 0; i < n; i++) { if (i % 3 == 1) continue; a[0] += i; if (a[0] > 40) break; } return a[0]; }
static int skipped_store(int *a, int n) { int i, s = 0; a[0] = 3; for (i = 0; i < n; i++) { s += a[0]; if (i & 1) { a[0] = s; continue; } s ^= 1; } return s * 100 + a[0]; }
static int one_way(int *a, int n) { int i, s = 0; a[0] = 7; for (i = 0; i < n; i++) { s = s * 3 + a[0]; if (i & 1) a[0] = i; } return s + a[0]; }
static int walks(int *a, int n) { int s = 0; a[0] = 2; while (n--) { s = s * 5 + a[0]; a++; a[0] += 1; } return s; }
static void bump(void) { g += 3; }
static int calls(int n) { int i, s = 0; g = 1; for (i = 0; i < n; i++) { s += g; bump(); } return s * 10 + g; }
static int stepped(int *a, int n) { int s = 0; for (a[1] = 0; a[1] < n; a[1]++) s = s * 2 + a[1]; return s; }
static int once(int *a, int n) { int s = 0; a[0] = 1; do { s += a[0]; a[0] = s; } while (a[0] < n); return s * 10 + a[0]; }
static int never(int *a) { int i; a[0] = 9; for (i = 0; i < 0; i++) a[0] = 4; return a[0]; }
static int narrow(unsigned char *c, int n) { int i; c[0] = 200; for (i = 0; i < n; i++) c[0] += 17; return c[0]; }
static int parts(int *a, int n) { int i; a[0] = 0x01020304; for (i = 0; i < n; i++) { a[0] += 1; ((unsigned char *)a)[1] ^= i; } return a[0]; }
static int spins(int n) { int i, s = 0; hot = 1; for (i = 0; i < n; i++) { s += hot; hot = s; } return s; }
static int moved(int **p, int n) { int i, s = 0; **p = 5; for (i = 0; i < n; i++) { s = s * 7 + **p; *p += 1; } return s; }
static int kept(Box *b, int n) { int i, s = b->data[0]; for (i = 0; i < n; i++) s = s * 3 + b->data[i]; return s; }
static int copied(int *a, int *b, int n) { int i, s = 0; a[0] = 1; for (i = 0; i < n; i++) { s = s * 2 + a[0]; memcpy(a, b, 4); b[0]++; } return s; }
static int nested(int *a, int n) { int i, j; a[0] = 1; for (i = 0; i < n; i++) { a[0] += i; for (j = 0; j < 3; j++) a[0] = a[0] * 2 + j; } return a[0]; }
static int switched(int *a, int n) { int i; a[0] = 0; for (i = 0; i < n; i++) switch (i % 3) { case 0: a[0] += 5; break; case 1: a[0] *= 2; continue; default: a[0]--; } return a[0]; }
static float rounded(float *f, int n) { int i; f[0] = 0; for (i = 1; i <= n; i++) f[0] += 1.0f / i; return f[0]; }

/* the address is read in the loop, which stores there: `data` may be what the store changes */
typedef struct { float *f; unsigned char *c; double *d; } Out;
static void into(const Box *b, Box *o, int k) { int i; for (i = 0; i < b->n; i++) o->data[k] += b->data[i]; }
static void sum_into(const Out *u, Out *o, int n, int k) { int i; for (i = 0; i < n; i++) o->d[k] += u->d[i] * 1.5; }
static void single(Out *o, int n) { int i; for (i = 1; i <= n; i++) o->f[1] = o->f[1] + 1.0 / i; }
static void bytes(Out *o, int n) { int i; for (i = 0; i < n; i++) o->c[1] += 77; }
static void now_and_then(Box *o, int n, int k) { int i; for (i = 0; i < n; i++) if (o->data[k] % 3 != 1) o->data[k] += i; else o->data[k + 1] ^= 1; }
static void both(Box *o, Box *q, int n) { int i; for (i = 0; i < n; i++) { o->data[1] += i; q->data[1] *= 2; } }
static void again(Box *o, int n) { int i, j; for (j = 0; j < 3; j++) { for (i = 0; i < n; i++) o->data[1] += i + 1; o->data[1] *= 10; } }
static void with_call(Box *o, int n) { int i; for (i = 0; i < n; i++) { o->data[1] += i; if (i == 2) o->data = table; } }

int main(void) {
  int a[8], b[4], i, *p; double u[6], v[6]; Box box; float f[2]; unsigned char c[4];
#define A(w, x, y, z) (memset(a, 0, sizeof a), a[0] = w, a[1] = x, a[2] = y, a[3] = z, a)
  for (i = 0; i < 6; i++) u[i] = i + 0.5;
  rows(6, u, v); printf("rows %.17g %.17g %.17g\n", v[0], v[3], v[5]);
  rows(5, u, u); printf("over_itself %.17g %.17g\n", u[0], u[4]);
  box.n = 4; box.data = A(3, 4, 5, 6); i = total(&box); printf("total %d %d\n", i, box.sum);
  box.n = 2; box.data = &box.n; i = total(&box); printf("own_count %d %d\n", i, box.n);
  i = inside(A(1, 2, 3, 4), 4); printf("inside %d %d\n", i, a[2]);
  i = through(A(1, 2, 3, 4), a + 2, 5); printf("through %d\n", i);
  i = through(A(1, 2, 3, 4), a, 5); printf("through_itself %d\n", i);
  printf("skips %d\n", skips(A(1, 2, 3, 4), 9));
  printf("skipped_store %d\n", skipped_store(A(1, 2, 3, 4), 6));
  printf("one_way %d\n", one_way(A(1, 2, 3, 4), 6));
  printf("walks %d\n", walks(A(1, 2, 3, 4), 5));
  printf("calls %d\n", calls(5));
  printf("stepped %d\n", stepped(A(1, 2, 3, 4), 6));
  printf("once %d\n", once(A(1, 2, 3, 4), 50));
  printf("never %d\n", never(A(1, 2, 3, 4)));
  printf("narrow %d\n", narrow(c, 9));
  printf("parts %d\n", parts(A(1, 2, 3, 4), 7));
  printf("spins %d\n", spins(6));
  p = A(1, 2, 3, 4); printf("moved %d\n", moved(&p, 4));
  box.data = A(1, 2, 3, 4); printf("kept %d\n", kept(&box, 4));
  { Box q; Out x; static long links[8]; double d[3] = {1, 0.1, 2};
    box.n = 4; q.data = b; b[0] = b[1] = 1; box.data = A(1, 2, 3, 4); into(&box, &q, 1); printf("into %d\n", b[1]);
    q.data = a; into(&box, &q, 2); printf("into_itself %d\n", a[2]);
    memset(links, 0, sizeof links); links[1] = 4; box.n = 1; box.data = (int *)&links[1];
    q.data = (int *)&q.data; for (i = 0; i < 2; i++) into(&box, &q, 0); printf("into_its_address %d\n", (int)((char *)q.data - (char *)&q.data));
    q.data = (int *)&q.data; box.n = 3; into(&box, &q, 0); printf("moves_its_address %d\n", (int)((char *)q.data - (char *)&q.data));
    x.d = d; sum_into(&x, &x, 3, 1); f[1] = 0.1f; x.f = f; single(&x, 9); c[1] = 200; x.c = c; bytes(&x, 5); printf("kinds %.17g %.9g %d\n", d[1], f[1], c[1]);
    q.data = A(1, 2, 3, 4); now_and_then(&q, 9, 0); printf("now_and_then %d %d\n", a[0], a[1]);
    box.data = a; both(&q, &box, 5); printf("both %d\n", a[1]);
    again(&q, 3); printf("again %d\n", a[1]); table[1] = 50; with_call(&q, 6); printf("with_call %d %d\n", a[1], table[1]); }
  b[0] = 7; printf("copied %d\n", copied(A(1, 2, 3, 4), b, 5));
  printf("nested %d\n", nested(A(1, 2, 3, 4), 4));
  printf("switched %d\n", switched(A(1, 2, 3, 4), 8));
  printf("rounded %.9g\n", rounded(f, 20));
  return 0;
}
