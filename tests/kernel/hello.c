/* hello.c -- the first program of a PRISM executable run as a process (tools/gate-hle.mjs): its arguments,
 * its environment, stdout and stderr through the kernel, and an exit status that is not 0. */
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
  int i;
  const char *who = getenv("WHO");
  printf("hello, %s\n", who ? who : "world");
  for (i = 0; i < argc; i++) printf("argv[%d] = %s\n", i, argv[i]);
  fprintf(stderr, "to stderr\n");
  return 3;
}
