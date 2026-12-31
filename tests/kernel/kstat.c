/* kstat.c -- stat, directories and errno, through the POSIX calls: what tools/gate-kernel-env.mjs runs
 * natively and under PRISM's `kernel` environment, in the same fixture directory.
 *
 * errno is printed by NAME, so a Linux build and a macOS one (whose numbers differ: ENOTEMPTY is 39 and
 * 66) agree when they mean the same thing. Directory listings are sorted: readdir's order is the
 * filesystem's. Nothing printed depends on an inode number or on the absolute path of the fixture.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <dirent.h>
#include <time.h>
#include <sys/stat.h>
#include <sys/time.h>

static const char *en(int e) {
  switch (e) {
    case 0: return "0";
    case ENOENT: return "ENOENT";
    case EEXIST: return "EEXIST";
    case ENOTDIR: return "ENOTDIR";
    case EISDIR: return "EISDIR";
    case ENOTEMPTY: return "ENOTEMPTY";
    case EBADF: return "EBADF";
    case EACCES: return "EACCES";
    case EINVAL: return "EINVAL";
    case ENOTTY: return "ENOTTY";
    case ERANGE: return "ERANGE";
    default: return "E?";
  }
}

static const char *kind(mode_t m) {
  return S_ISDIR(m) ? "dir" : S_ISREG(m) ? "reg" : S_ISLNK(m) ? "lnk" : S_ISFIFO(m) ? "fifo" : "other";
}

static void show(const char *what, const char *p, int r, struct stat *s) {
  if (r < 0) { printf("%s %s: -1 %s\n", what, p, en(errno)); return; }
  printf("%s %s: %s size %ld perm %o nlink %ld mtime %s\n", what, p, kind(s->st_mode), (long)s->st_size,
         (unsigned)(s->st_mode & 07777), (long)s->st_nlink, s->st_mtime == 1700000000 ? "fixture" : "now");
}
static void st(const char *p) { struct stat s; int r; errno = 0; r = stat(p, &s); show("stat", p, r, &s); }
static void lst(const char *p) { struct stat s; int r; errno = 0; r = lstat(p, &s); show("lstat", p, r, &s); }

static int cmp(const void *a, const void *b) { return strcmp(*(char *const *)a, *(char *const *)b); }
static void ls(const char *d) {
  char *names[64]; int n = 0, i; struct dirent *e; DIR *dp;
  errno = 0;
  dp = opendir(d);
  if (!dp) { printf("ls %s: %s\n", d, en(errno)); return; }
  while ((e = readdir(dp)) && n < 64) {
    char *s = malloc(strlen(e->d_name) + 3);
    sprintf(s, "%s%s", e->d_name, e->d_type == DT_DIR ? "/" : e->d_type == DT_LNK ? "@" : e->d_type == DT_REG ? "" : "?");
    names[n++] = s;
  }
  closedir(dp);
  qsort(names, n, sizeof *names, cmp);
  printf("ls %s:", d);
  for (i = 0; i < n; i++) { printf(" %s", names[i]); free(names[i]); }
  printf("\n");
}

/* errno only for a call that failed: after a success it is unspecified (POSIX), and glibc's remove() of a directory
 * leaves its unlink's EISDIR where macOS leaves 0. */
#define TRY(label, expr) do { int r_; errno = 0; r_ = (expr); printf("%-28s %d %s\n", label, r_ < 0 ? -1 : r_, r_ < 0 ? en(errno) : "-"); } while (0)

int main(void) {
  char cwd[512], buf[64]; struct stat s; int fd; ssize_t n; struct timeval tv; time_t now;

  st("a.txt"); st("sub"); st("empty"); st("missing"); st("a.txt/x"); st("link"); lst("link"); st("sub/deeper");
  ls("."); ls("sub"); ls("empty"); ls("missing"); ls("a.txt");

  fd = open("a.txt", O_RDONLY);
  errno = 0; show("fstat", "a.txt", fstat(fd, &s), &s);
  n = read(fd, buf, 5); buf[n > 0 ? n : 0] = 0;
  printf("read %ld \"%s\", lseek end %ld\n", (long)n, buf, (long)lseek(fd, 0, SEEK_END));
  close(fd);
  errno = 0; n = readlink("link", buf, sizeof buf - 1); if (n >= 0) buf[n] = 0;
  printf("readlink link: %ld \"%s\" %s\n", (long)n, n >= 0 ? buf : "", en(errno));

  TRY("open missing", open("missing", O_RDONLY));
  TRY("open a.txt/x", open("a.txt/x", O_RDONLY));
  TRY("open sub O_WRONLY", open("sub", O_WRONLY));
  TRY("open a.txt O_CREAT|O_EXCL", open("a.txt", O_WRONLY | O_CREAT | O_EXCL, 0644));
  TRY("close 99", close(99));
  TRY("access a.txt R_OK", access("a.txt", R_OK));
  TRY("access missing", access("missing", F_OK));
  TRY("mkdir sub", mkdir("sub", 0755));
  TRY("mkdir new", mkdir("new", 0755));
  st("new");
  TRY("rmdir sub (not empty)", rmdir("sub"));
  TRY("rmdir new", rmdir("new"));
  TRY("rmdir missing", rmdir("missing"));
  TRY("unlink missing", unlink("missing"));
  TRY("rename a.txt -> moved.txt", rename("a.txt", "moved.txt"));
  st("a.txt"); st("moved.txt");
  TRY("rename to nodir/x", rename("moved.txt", "nodir/x"));
  TRY("remove empty (a directory)", remove("empty"));
  ls(".");

  TRY("chdir sub", chdir("sub"));
  if (getcwd(cwd, sizeof cwd)) printf("cwd ends in /%s\n", strrchr(cwd, '/') + 1);
  st("../moved.txt"); st("c.txt");
  TRY("chdir c.txt", chdir("c.txt"));
  TRY("chdir ..", chdir(".."));
  if (getcwd(cwd, sizeof cwd)) printf("cwd ends in /%s\n", strrchr(cwd, '/') + 1);
  errno = 0; printf("getcwd into 4 bytes: %s %s\n", getcwd(cwd, 4) ? "ok" : "NULL", en(errno));

  fd = open("made.txt", O_WRONLY | O_CREAT | O_TRUNC, 0640);
  write(fd, "0123456789", 10); close(fd);
  st("made.txt");
  fd = open("made.txt", O_WRONLY | O_APPEND); write(fd, "ab", 2); close(fd);
  st("made.txt");
  TRY("unlink made.txt", unlink("made.txt"));
  st("made.txt");

  printf("isatty(1) %d, fileno(stdout) %d\n", isatty(1), fileno(stdout));   /* errno: macOS does not say ENOTTY */
  now = time(0); gettimeofday(&tv, 0);
  printf("time sane %d, gettimeofday agrees %d, pid > 0 %d\n", now > 1600000000, tv.tv_sec - now < 5 && now - tv.tv_sec < 5, getpid() > 0);
  return 3;
}
