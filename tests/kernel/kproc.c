/*
 * getline/getdelim on the kernel's streams, and system/popen/pclose through a shell, as FreeCiv's
 * server reads its console and as Lua's os.execute and io.popen call them. tools/gate-kernel-mirage.mjs
 * runs it under MIRAGE-LINUX against i386 gcc's build.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>

int main(void) {
  char *line = NULL;
  size_t cap = 0;
  long n;
  FILE *f = fopen("kproc.txt", "w");
  fputs("first line\n\nno newline at the end", f);
  for (int i = 0; i < 300; i++) fputc('a' + i % 26, f);          /* longer than getline's first buffer */
  fputs("\nx;y;z", f);
  fclose(f);
  f = fopen("kproc.txt", "r");
  while ((n = getline(&line, &cap, f)) != -1) printf("getline %ld [%.20s] cap>=n+1 %d\n", n, line, cap >= (size_t)n + 1);
  printf("eof %d\n", feof(f));
  rewind(f);
  while ((n = getdelim(&line, &cap, ';', f)) != -1) printf("getdelim %ld ends with %d\n", n, line[n - 1]);
  fclose(f);
  free(line);
  line = NULL; cap = 0;
  printf("stdin getline %ld\n", getline(&line, &cap, stdin));

  fflush(stdout);
  int s = system("echo from the shell; exit 3");
  printf("system exited %d status %d\n", WIFEXITED(s), WEXITSTATUS(s));
  printf("system(NULL) %d\n", system(NULL) != 0);

  FILE *p = popen("echo one; echo two; exit 5", "r");
  while ((n = getline(&line, &cap, p)) != -1) printf("popen read %ld %s", n, line);
  s = pclose(p);
  printf("pclose exited %d status %d\n", WIFEXITED(s), WEXITSTATUS(s));

  p = popen("tr a-z A-Z > kproc.out", "w");
  fputs("written through a pipe\n", p);
  printf("pclose %d\n", pclose(p));
  f = fopen("kproc.out", "r");
  n = getline(&line, &cap, f);
  printf("the shell wrote %ld %s", n, line);
  fclose(f);
  free(line);
  remove("kproc.txt");
  remove("kproc.out");
  return 0;
}
