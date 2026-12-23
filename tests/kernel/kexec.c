/*
 * kexec.c -- fork through a function of the program's own (Perl's my_fork), whose frame is gone when the child execs;
 * a pipe the child inherits, close-on-exec but for its copy as descriptor 1; and an exec with no fork before it,
 * which takes the program's place: its output and its status.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/wait.h>
pid_t my_fork(void) { pid_t pid; pid = fork(); return pid; }
static pid_t other(void) { return fork(); }
static int back(const char *cmd, char *out, int n, int which)
{
    int p[2], st, got = 0, k;
    pid_t pid;
    pipe(p);
    fcntl(p[0], F_SETFD, FD_CLOEXEC); fcntl(p[1], F_SETFD, FD_CLOEXEC);
    while ((pid = which ? other() : my_fork()) < 0) if (errno != EAGAIN) return -1;
    if (pid == 0) {
        if (p[1] != 1) { dup2(p[1], 1); close(p[1]); }
        execl("/bin/sh", "sh", "-c", cmd, (char *)0);
        _exit(9);
    }
    close(p[1]);
    while ((k = read(p[0], out + got, n - 1 - got)) > 0) got += k;
    out[got] = 0; close(p[0]);
    waitpid(pid, &st, 0);
    return WEXITSTATUS(st);
}
int main(int argc, char **argv)
{
    char b[200]; int r;
    r = back("for i in 3 4; do if (eval ': >&'$i) 2>/dev/null; then echo -n open; else echo -n closed; fi; done; echo one; exit 3", b, 200, 0); printf("%d %s", r, b);
    r = back("echo two $((6*7))", b, 200, 1); printf("%d %s", r, b);
    fflush(stdout);
    execl("/bin/sh", "sh", "-c", "echo in its place; exit 5", (char *)0);
    puts("not reached");
    return 1;
}
