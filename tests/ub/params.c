/* params.c -- parameters read through each other's addresses, as the cdecl stack lays them out.
 *
 * .kkrieger's Mesh_Cube reads its coordinates as (&tx)[j]; Quake III's VM_Call reads the arguments after
 * &callnum. Undefined in C; on i386 the parameters are consecutive words of the caller's frame.
 */
#include <stdio.h>

static float pick(float tx, float ty, float tz, int j) { return (&tx)[j]; }

static int vm_call(int callnum, ...) {
  int *args = &callnum;
  return callnum * 100 + args[1] * 10 + args[2];
}

/* the same read after a store to the parameter it does not name */
static int after(int a, int b, int c) {
  int *p = &a;
  b = 7;
  return p[1] * 10 + p[2];
}

int main(void) {
  int j;
  for (j = 0; j < 3; j++) printf("pick %d %g\n", j, pick(1.5f, 2.5f, 3.5f, j));
  printf("vm_call %d\n", vm_call(3, 4, 5));
  printf("after %d\n", after(1, 2, 3));
  return 0;
}
