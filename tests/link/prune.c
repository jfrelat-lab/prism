/* Internal functions a unit never references are dropped (src/link/prune.js); every way of
   referencing one keeps it. The names say which: keep_* must survive, drop_* must not. */
#include <stdio.h>
#include <stdlib.h>

static int drop_leaf(int x) { return x + 1; }
static int drop_ping(int);
static int drop_pong(int x) { return x ? drop_ping(x - 1) : 0; }   /* a cycle nothing enters */
static int drop_ping(int x) { return x ? drop_pong(x - 1) : 1; }
static int drop_late(void);
int drop_late(void) { return 41; }          /* internal by the prior static declaration */

static int keep_table(int x) { return x * 3; }
static int (*const table[])(int) = { keep_table };                 /* a file-scope initialiser */
static int keep_inner(int x) { return x - 2; }
static int keep_outer(int x) { return keep_inner(x) * 2; }        /* reached only through keep_outer */
static int keep_late(void);
int keep_late(void) { return 40; }
static int keep_ptr(int x) { return x + 100; }
static int keep_local(int x) { return x * 7; }

static int keep_extent(int x) { return x + 6; }

static int counter(void) {
  static int (*p)(int) = keep_local;       /* a block-scope static's initialiser */
  return p(3);
}

int main(void) {
  int (*f)(int) = keep_ptr;
  char row[2 * keep_extent(1)];             /* the size of a variable-length array */
  div_t q = div(17, 5);                      /* stdlib.h's div is used, ldiv is not */
  printf("%d %d %d %d %d %d.%d %d\n", table[0](5), keep_outer(10), keep_late(), f(1), counter(), q.quot, q.rem, (int)sizeof row);
  return 0;
}
