/* kfork.c -- fork then exec as FreeCiv's client starts its server (client/connectdlg_common.c): the
 * parent listens, forks; the child closes stdout and stderr, opens a log on them with dup2, fchmods it,
 * puts /dev/null on stdin, tries an execvp that fails and one that works -- this program again, as a
 * client -- and _exits if both fail. The two processes talk over TCP on the loopback; the parent waits
 * for the child and prints its status and its log. Then a child that runs `sh -c 'exit 7'` (execlp).
 *
 *   kfork                     the parent
 *   kfork client <port>       the child's side: connect, send "ping", print the answer, exit 5
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/types.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <netinet/in.h>
#include <arpa/inet.h>

#define LOG "kfork.log"

static int client(int port) {
  struct sockaddr_in a;
  char buf[16] = { 0 };
  int c = socket(AF_INET, SOCK_STREAM, 0);
  memset(&a, 0, sizeof a);
  a.sin_family = AF_INET; a.sin_port = htons(port); a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (connect(c, (struct sockaddr *)&a, sizeof a) < 0) { printf("client: connect errno %d\n", errno); return 2; }
  send(c, "ping", 4, 0);
  recv(c, buf, sizeof buf - 1, 0);
  printf("client: got \"%s\"\n", buf);
  fprintf(stderr, "client: stderr goes to the log too\n");
  close(c);
  return 5;
}

int main(int argc, char **argv) {
  struct sockaddr_in a;
  socklen_t len = sizeof a;
  char port[16], buf[256] = { 0 };
  char *args[4];
  int s, c, st, fd;
  pid_t pid;
  FILE *f;

  if (argc == 3 && !strcmp(argv[1], "client")) return client(atoi(argv[2]));

  s = socket(AF_INET, SOCK_STREAM, 0);
  memset(&a, 0, sizeof a);
  a.sin_family = AF_INET; a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  bind(s, (struct sockaddr *)&a, sizeof a);
  getsockname(s, (struct sockaddr *)&a, &len);
  listen(s, 1);
  snprintf(port, sizeof port, "%d", ntohs(a.sin_port));
  args[0] = argv[0]; args[1] = "client"; args[2] = port; args[3] = NULL;
  fflush(stdout);

  pid = fork();
  if (pid == 0) {
    fclose(stdout);
    fclose(stderr);
    fd = open(LOG, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd != 1) dup2(fd, 1);
    if (fd != 2) dup2(fd, 2);
    fchmod(1, 0644);
    fclose(stdin);
    fd = open("/dev/null", O_RDONLY);
    if (fd != 0) dup2(fd, 0);
    execvp("./no-such-program", args);
    execvp(argv[0], args);
    _exit(1);
  }
  printf("fork: a child %d\n", pid > 0);
  if (pid < 0) { printf("fork failed: errno %d\n", errno); return 1; }   /* no client will come: do not wait in accept */
  printf("parent's stdout still open after the child's fclose\n");
  c = accept(s, NULL, NULL);
  printf("accept %d\n", c >= 0);
  recv(c, buf, 4, 0);
  printf("parent: got \"%s\"\n", buf);
  send(c, "pong", 4, 0);
  close(c);
  close(s);
  printf("waitpid is the child %d\n", waitpid(pid, &st, 0) == pid);
  printf("exited %d status %d\n", WIFEXITED(st) ? 1 : 0, WEXITSTATUS(st));
  f = fopen(LOG, "r");
  if (!f) { printf("no log: errno %d\n", errno); return 1; }
  memset(buf, 0, sizeof buf);
  fread(buf, 1, sizeof buf - 1, f);
  fclose(f);
  printf("log:\n%s", buf);

  pid = fork();
  if (pid == 0) {
    execlp("sh", "sh", "-c", "exit 7", (char *)0);
    _exit(1);
  }
  printf("sh: waitpid is the child %d\n", waitpid(pid, &st, 0) == pid);
  printf("sh: exited %d status %d\n", WIFEXITED(st) ? 1 : 0, WEXITSTATUS(st));
  return 0;
}
