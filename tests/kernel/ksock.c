/* ksock.c -- sockets, select, poll, wait and kill in ONE process, for PRISM's `kernel` environment
 * against a native i386 Linux build: a TCP server and client on the loopback (a connect to a
 * listening socket completes into its backlog, so one process can be both ends), a socketpair, and the
 * calls about other processes with none to wait for. Port numbers vary from run to run, so the program
 * prints only what it can compare: equalities, sizes, errnos.
 */
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <signal.h>
#include <poll.h>
#include <sys/types.h>
#include <sys/time.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <netinet/in.h>
#include <arpa/inet.h>

static void say(const char *what, int r) {
  if (r < 0) printf("%-28s -1 errno %d\n", what, errno);
  else printf("%-28s %d\n", what, r);
}

int main(void) {
  struct sockaddr_in addr, peer, mine;
  union { struct sockaddr_in in; char room[40]; } wide;
  int optbuf[3];
  socklen_t len;
  int one = 1, s, c, a, r, type, err, sv[2], st;
  char buf[64];
  fd_set rd;
  struct timeval tv;
  struct pollfd pf;
  unsigned short port;

  s = socket(AF_INET, SOCK_STREAM, 0);
  say("socket", s >= 0 ? 0 : -1);
  say("setsockopt SO_REUSEADDR", setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one));
  memset(&addr, 0, sizeof addr);
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = 0;
  say("bind 127.0.0.1:0", bind(s, (struct sockaddr *)&addr, sizeof addr));
  len = sizeof mine;
  say("getsockname", getsockname(s, (struct sockaddr *)&mine, &len));
  port = ntohs(mine.sin_port);
  printf("  len %d family %d port>0 %d addr %s\n", (int)len, mine.sin_family, port > 0, inet_ntoa(mine.sin_addr));
  say("listen", listen(s, 4));

  c = socket(AF_INET, SOCK_STREAM, 0);
  say("connect", connect(c, (struct sockaddr *)&mine, sizeof mine));

  FD_ZERO(&rd); FD_SET(s, &rd);
  tv.tv_sec = 2; tv.tv_usec = 0;
  r = select(s + 1, &rd, NULL, NULL, &tv);
  say("select listener readable", r);
  printf("  FD_ISSET %d\n", FD_ISSET(s, &rd) ? 1 : 0);

  len = sizeof peer;
  memset(&peer, 0xee, sizeof peer);
  a = accept(s, (struct sockaddr *)&peer, &len);
  say("accept", a >= 0 ? 0 : -1);
  printf("  len %d family %d addr %s\n", (int)len, peer.sin_family, inet_ntoa(peer.sin_addr));
  len = sizeof peer;
  say("getpeername", getpeername(c, (struct sockaddr *)&peer, &len));
  printf("  same port %d\n", ntohs(peer.sin_port) == port);

  say("send hello", send(c, "hello", 5, 0));
  pf.fd = a; pf.events = POLLIN; pf.revents = 0;
  r = poll(&pf, 1, 2000);
  say("poll accepted POLLIN", r);
  printf("  revents&POLLIN %d\n", (pf.revents & POLLIN) ? 1 : 0);
  memset(buf, 0, sizeof buf);
  r = recv(a, buf, sizeof buf, 0);
  say("recv", r);
  printf("  \"%s\"\n", buf);
  say("send world!", send(a, "world!", 6, 0));
  memset(buf, 0, sizeof buf);
  r = recv(c, buf, sizeof buf, 0);
  say("recv", r);
  printf("  \"%s\"\n", buf);
  say("write then read", write(c, "xyz", 3) == 3 && read(a, buf, 3) == 3 && !memcmp(buf, "xyz", 3));

  len = sizeof type;
  say("getsockopt SO_TYPE", getsockopt(a, SOL_SOCKET, SO_TYPE, &type, &len));
  printf("  type %d len %d\n", type, (int)len);
  len = sizeof err; err = 99;
  say("getsockopt SO_ERROR", getsockopt(a, SOL_SOCKET, SO_ERROR, &err, &len));
  printf("  error %d\n", err);

  FD_ZERO(&rd); FD_SET(a, &rd);
  tv.tv_sec = 0; tv.tv_usec = 0;
  say("select nothing to read", select(a + 1, &rd, NULL, NULL, &tv));
  printf("  FD_ISSET %d\n", FD_ISSET(a, &rd) ? 1 : 0);
  pf.fd = a; pf.events = POLLIN; pf.revents = 0;
  say("poll nothing, 0 ms", poll(&pf, 1, 0));

  say("shutdown SHUT_WR", shutdown(c, SHUT_WR));
  say("recv after shutdown", recv(a, buf, sizeof buf, 0));

  /* a buffer larger than the answer: the length must come back as the kernel's, not the capacity */
  len = sizeof wide;
  say("getsockname, 40-byte room", getsockname(a, (struct sockaddr *)&wide, &len));
  printf("  len %d family %d\n", (int)len, wide.in.sin_family);
  len = sizeof optbuf;
  say("getsockopt, 12-byte room", getsockopt(a, SOL_SOCKET, SO_TYPE, optbuf, &len));
  printf("  len %d type %d\n", (int)len, optbuf[0]);
  say("close accepted", close(a));
  say("close client", close(c));
  say("close listener", close(s));
  c = socket(AF_INET, SOCK_STREAM, 0);
  say("connect to closed port", connect(c, (struct sockaddr *)&mine, sizeof mine));
  close(c);

  say("socketpair AF_UNIX", socketpair(AF_UNIX, SOCK_STREAM, 0, sv));
  say("send on [0]", send(sv[0], "pair", 4, 0));
  memset(buf, 0, sizeof buf);
  say("recv on [1]", recv(sv[1], buf, sizeof buf, 0));
  printf("  \"%s\"\n", buf);
  close(sv[0]); close(sv[1]);

  {   /* inet_aton as glibc parses it: 1 to 4 parts, hex and octal, the last part filling the rest */
    static const char *const in[] = { "1.2.3.4", "127.1", "10.65535", "0x7f.0.0.1", "010.0.0.1", "3232235777",
      "1.2.3.4 tail", "256.1.1.1", "1.2.3.4.5", "1.2.3.", "", "0x", "08.1.1.1", "1.2.70000", "1.16777216" };
    unsigned k;
    struct in_addr ia;
    for (k = 0; k < sizeof in / sizeof *in; k++) {
      int ok = inet_aton(in[k], &ia);
      printf("  inet_aton %-14s %d %s", in[k], ok, ok ? inet_ntoa(ia) : "-");
      printf(" inet_addr %08x\n", (unsigned)inet_addr(in[k]));
    }
  }
  say("waitpid -1 WNOHANG", waitpid(-1, &st, WNOHANG));
  say("wait", wait(&st));
  say("kill self 0", kill(getpid(), 0));
  say("kill 999999 0", kill(999999, 0));
  return 0;
}
