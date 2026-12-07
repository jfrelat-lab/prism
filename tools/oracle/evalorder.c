/* Which order does a compiler evaluate what C leaves unspecified?
   Builds as C89 and as C++ under every gcc from 2.7.2.3 on. One line out:
     args <8 orders>  assign <6 sides>
   An args order lists the argument calls as they ran ("21" = right to left).
   An assign side is L when the store went where the left side pointed BEFORE
   the call on the right moved it, R when it went where it points after. */
#include <stdio.h>
#include <stdarg.h>

static char seq[16];
static int nseq;
static int t(int v) { seq[nseq++] = (char)('0' + v); return v; }
static void flush(void) { seq[nseq] = 0; printf(" %s", seq); nseq = 0; }

static int f2(int a, int b) { return a + b; }
static int f3(int a, int b, int c) { return a + b + c; }
static int f5(int a, int b, int c, int d, int e) { return a + b + c + d + e; }
static int fv(int n, ...) { va_list ap; int s = 0; va_start(ap, n); while (n--) s += va_arg(ap, int); va_end(ap); return s; }
struct pt { int x, y; };
static int fs(struct pt p, int a, int b) { return p.x + a + b; }
static struct pt mk(int v) { struct pt p; p.x = t(v); p.y = 0; return p; }
static int (*fp)(int, int) = f2;

struct cell { void *car; int n; struct pt s; };
static struct cell ca, cb, *cur;
static void *movecar(void) { cur = &cb; return (void *)1; }
static int moven(void) { cur = &cb; return 1; }
static struct pt moves(void) { struct pt p; cur = &cb; p.x = 1; p.y = 1; return p; }
static int arr[2], idx;
static int moveidx(void) { idx = 1; return 1; }
static int *pp, pa, pb;
static int movepp(void) { pp = &pb; return 1; }
static int bump(void) { cur->n = 5; cur = &cb; return 1; }

static void side(int old) { printf(" %c", old ? 'L' : 'R'); }
static void reset(void) { ca.car = cb.car = 0; ca.n = cb.n = 0; ca.s.x = cb.s.x = 0; cur = &ca; }

int main(void) {
  volatile int sink = 0;
  printf("args");
  sink += f2(t(1), t(2));                   flush();  /* two arguments */
  sink += f3(t(1), t(2), t(3));             flush();  /* three */
  sink += f5(t(1), t(2), t(3), t(4), t(5)); flush();  /* five: past any register convention */
  sink += f2(t(1), f2(t(2), t(3)));         flush();  /* nested */
  sink += f3(t(1), 7, t(3));                flush();  /* a constant between */
  sink += fv(3, t(1), t(2), t(3));          flush();  /* variadic */
  sink += fp(t(1), t(2));                   flush();  /* through a pointer */
  sink += fs(mk(1), t(2), t(3));            flush();  /* a struct by value */
  printf(" assign");
  reset(); cur->car = movecar();            side(ca.car != 0);  /* Abuse's lisp.c:1219 */
  reset(); cur->n = moven();                side(ca.n != 0);    /* an int member */
  reset(); cur->s = moves();                side(ca.s.x != 0);  /* a struct returned */
  arr[0] = arr[1] = 0; idx = 0;
  arr[idx] = moveidx();                     side(arr[0] != 0);  /* an index the call moves */
  pa = pb = 0; pp = &pa;
  *pp = movepp();                           side(pa != 0);      /* a pointer the call moves */
  reset(); cur->n += bump();                side(cb.n == 0);    /* compound: the store missed the cell the call moved to */
  printf("\n");
  return sink == -1;
}
