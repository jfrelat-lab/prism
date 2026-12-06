/* kwc.c -- cat and wc in one, through stdio: what tools/gate-kernel-env.mjs runs natively and under
 * PRISM's `kernel` environment, on the same files.
 *
 *   kwc [-o copy] [-s] [file...]     each file (stdin when none) echoed, then its lines, words, bytes;
 *                                    -o appends every file to `copy` and reads it back with open/read;
 *                                    -s sums the integers of each file with fscanf instead
 * A file that cannot be opened is reported on stderr as cat does, and the status is 1.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/stat.h>

static long tl, tw, tc;

static void count(FILE *f, const char *name) {
  long l = 0, w = 0, c = 0;
  int in = 0, ch;
  while ((ch = getc(f)) != EOF) {
    putchar(ch);
    c++;
    if (ch == '\n') l++;
    if (ch == ' ' || ch == '\n' || ch == '\t') in = 0;
    else if (!in) { in = 1; w++; }
  }
  printf("%7ld %7ld %7ld %s%s\n", l, w, c, name, ferror(f) ? " (error)" : "");
  tl += l; tw += w; tc += c;
}

static void sum(FILE *f, const char *name) {
  long total = 0; int v, n = 0, ch;
  for (;;) {
    int r = fscanf(f, "%d", &v);
    if (r == 1) { total += v; n++; continue; }
    if (r == EOF) break;
    ch = getc(f);                                   /* not a number: skip one character, put back the next */
    if (ch == EOF) break;
    ch = getc(f);
    if (ch != EOF) ungetc(ch, f);
  }
  printf("%s: %d numbers, sum %ld, eof %d\n", name, n, total, feof(f) != 0);
}

int main(int argc, char **argv) {
  int status = 0, i = 1, sums = 0;
  const char *copy = 0;
  for (; i < argc && argv[i][0] == '-' && argv[i][1]; i++) {
    if (!strcmp(argv[i], "-o") && i + 1 < argc) copy = argv[++i];
    else if (!strcmp(argv[i], "-s")) sums = 1;
  }
  if (i >= argc) { if (sums) sum(stdin, "-"); else count(stdin, "-"); }
  for (; i < argc; i++) {
    FILE *f = fopen(argv[i], "r");
    long size;
    if (!f) { fprintf(stderr, "kwc: %s: %s\n", argv[i], strerror(errno)); status = 1; continue; }
    fseek(f, 0, SEEK_END);
    size = ftell(f);
    rewind(f);
    printf("[%s: %ld bytes, fd %d]\n", argv[i], size, fileno(f) > 2);
    if (sums) sum(f, argv[i]); else count(f, argv[i]);
    if (copy) {
      char buf[100]; size_t n;
      FILE *o = fopen(copy, "a");
      rewind(f);
      while ((n = fread(buf, 1, sizeof buf, f)) > 0) fwrite(buf, 1, n, o);
      fclose(o);
    }
    fclose(f);
  }
  if (copy) {
    struct stat st; char b[16] = {0}, t[6] = {0}; ssize_t n;
    int fd = open(copy, O_RDONLY);
    fstat(fd, &st);
    n = read(fd, b, 10);
    lseek(fd, -5, SEEK_END);
    read(fd, t, 5);
    printf("copy: %ld bytes, starts \"%.*s\", ends \"%s\"\n", (long)st.st_size, (int)n, b, t);
    close(fd);
  }
  if (!sums) printf("%7ld %7ld %7ld total\n", tl, tw, tc);
  return status;
}
