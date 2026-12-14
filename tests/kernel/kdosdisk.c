/*
 * kdosdisk.c -- a real-mode program's files, for tools/gate-hle-dos.mjs: built dos16m with Borland's library and
 * DOS, run as a process. Its C: drive must be the directory it starts in, names without case.
 */
#include <stdio.h>
#include <string.h>
#include <io.h>
#include <fcntl.h>
#include <dir.h>

int main(void) {
  char line[40];
  struct ffblk f;
  FILE *p;
  int fd, n;

  p = fopen("LEVELS\\ONE.TXT", "r");
  printf("one: %s\n", p && fgets(line, sizeof line, p) ? line : "no");
  if (p) fclose(p);
  n = findfirst("*.dat", &f, 0);
  printf("found: %s %ld\n", n ? "none" : f.ff_name, n ? 0L : f.ff_fsize);
  p = fopen("SCORES.DAT", "r+");                    /* one that is there, under another case */
  fseek(p, 4L, SEEK_SET); fputs("HIGH", p); fclose(p);
  fd = open("SAVEGAM0.NEW", O_CREAT | O_WRONLY | O_BINARY, 0x180);
  n = write(fd, "saved\r\n", 7);
  close(fd);
  printf("wrote %d\n", n);
  rename("SAVEGAM0.NEW", "SAVEGAM0.SAV");
  unlink("OLD.TMP");
  p = fopen("OPEN.LOG", "w"); fputs("left open", p);   /* no fclose: the program's end closes it */
  return 3;
}
