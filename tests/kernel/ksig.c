/* ksig.c -- a process's signals, each case printing what a handler, a mask or an interrupted call did.
 * `ksig` runs them all; `ksig die` and `ksig twice` end by a signal. tools/gate-signals.mjs. */
#include <errno.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

static volatile sig_atomic_t hits, last;
static char trace[256];
static int pipefd[2];
static jmp_buf plain;
static sigjmp_buf saved;

static void say(const char *s) { strcat(trace, s); }
static void count(int sig) { hits++; last = sig; }
static void feed(int sig) { hits++; last = sig; write(pipefd[1], "x", 1); }
static void one(int sig) { say("<1"); (void)sig; say(">"); }
static void two(int sig) { say("<2"); (void)sig; say(">"); }
static void nest(int sig) { say("<n"); raise(SIGUSR2); say(sig == SIGUSR1 ? "1>" : "?>"); }
static void info(int sig, siginfo_t *si, void *ctx) { printf("  siginfo %d %d %d\n", sig, si->si_signo, ctx != 0); }
static void leave(int sig) { (void)sig; longjmp(plain, 1); }
static void leavemask(int sig) { (void)sig; siglongjmp(saved, 1); }

static void in(int ms) { struct itimerval t; memset(&t, 0, sizeof t); t.it_value.tv_usec = ms * 1000; setitimer(ITIMER_REAL, &t, 0); }
static void on(int sig, void (*h)(int), int flags, int alsomasked) {
    struct sigaction a; memset(&a, 0, sizeof a); a.sa_handler = h; a.sa_flags = flags;
    sigemptyset(&a.sa_mask); if (alsomasked) sigaddset(&a.sa_mask, alsomasked);
    sigaction(sig, &a, 0);
}
static void mask(int how, int s1, int s2) { sigset_t m; sigemptyset(&m); if (s1) sigaddset(&m, s1); if (s2) sigaddset(&m, s2); sigprocmask(how, &m, 0); }
static int masked(int sig) { sigset_t m; sigprocmask(SIG_BLOCK, 0, &m); return sigismember(&m, sig); }
static void shown(const char *what) { printf("  %s: %s\n", what, trace); trace[0] = 0; }

/* an interpreter by computed gotos, its program one jump to itself */
static void dispatch(void)
{
    static void *const op[] = { &&jump, &&end };
    static const unsigned char code[] = { 0, 1 };
    int pc = 0;
    goto *op[code[pc]];
jump:
    if (hits) pc++;
    goto *op[code[pc]];
end:
    return;
}

/* the same with its labels in two blocks, which PRISM does not make a switch (src/backend/cgoto.js) */
static void apart(void)
{
    void *next = &&jump;
    goto *next;
    {
jump:
        next = hits ? &&end : &&jump;
        goto *next;
    }
end:
    return;
}

int main(int argc, char **argv)
{
    sigset_t m; struct sigaction old; struct timespec ts, rem; char c; int r;
    unsigned k, sum;

    if (argc > 1 && !strcmp(argv[1], "die")) { in(50); for (;;) ; }
    if (argc > 1 && !strcmp(argv[1], "twice")) { on(SIGUSR1, count, SA_RESETHAND, 0); raise(SIGUSR1); write(1, "once\n", 5); raise(SIGUSR1); write(1, "never\n", 6); return 0; }

    puts("a loop that calls nothing");
    signal(SIGALRM, count); hits = 0; in(50);
    while (!hits) ;
    printf("  hits %d sig %d\n", (int)hits, (int)last);

    puts("a loop of computed gotos");
    hits = 0; in(50); dispatch(); printf("  hits %d\n", (int)hits);
    hits = 0; in(50); apart(); printf("  hits %d\n", (int)hits);

    puts("a computation interrupted keeps its result");
    hits = 0; in(30); sum = 0;
    for (k = 0; k < 400000000u || !hits; k++) { sum = sum * 31 + k; if (k == 400000000u) break; }
    printf("  sum %u hits %d\n", sum, (int)hits);

    puts("read, with SA_RESTART and without");
    pipe(pipefd);
    on(SIGALRM, feed, SA_RESTART, 0); in(50); errno = 0; r = read(pipefd[0], &c, 1); printf("  %d %c errno %d\n", r, c, errno);
    on(SIGALRM, feed, 0, 0); in(50); errno = 0; r = read(pipefd[0], &c, 1); printf("  %d errno %d\n", r, errno);
    r = read(pipefd[0], &c, 1); printf("  %d %c\n", r, c);

    puts("two at once");
    on(SIGUSR1, one, 0, 0); on(SIGUSR2, two, 0, 0);
    mask(SIG_BLOCK, SIGUSR1, SIGUSR2); raise(SIGUSR1); raise(SIGUSR2); raise(SIGUSR2);
    sigpending(&m); printf("  pending %d %d %d\n", sigismember(&m, SIGUSR1), sigismember(&m, SIGUSR2), sigismember(&m, SIGALRM));
    mask(SIG_UNBLOCK, SIGUSR1, SIGUSR2); shown("neither masks the other");
    on(SIGUSR1, one, 0, SIGUSR2);
    mask(SIG_BLOCK, SIGUSR1, SIGUSR2); raise(SIGUSR2); raise(SIGUSR1); mask(SIG_UNBLOCK, SIGUSR1, SIGUSR2); shown("the first masks the second");

    puts("one raised inside another");
    on(SIGUSR1, nest, 0, 0); raise(SIGUSR1); shown("free");
    on(SIGUSR1, nest, 0, SIGUSR2); raise(SIGUSR1); shown("masked");

    puts("sigsuspend and pause");
    signal(SIGUSR1, count); hits = 0; mask(SIG_BLOCK, SIGUSR1, 0); raise(SIGUSR1); printf("  held %d\n", (int)hits);
    sigemptyset(&m); r = sigsuspend(&m); printf("  %d %d hits %d still blocked %d\n", r, errno == EINTR, (int)hits, masked(SIGUSR1));
    mask(SIG_UNBLOCK, SIGUSR1, 0);
    signal(SIGALRM, count); in(50); r = pause(); printf("  %d %d sig %d\n", r, errno == EINTR, (int)last);

    puts("nanosleep and sleep");
    ts.tv_sec = 5; ts.tv_nsec = 0; in(50); r = nanosleep(&ts, &rem); printf("  %d %d left %ld\n", r, errno == EINTR, (long)rem.tv_sec);
    in(50); r = sleep(5); printf("  sleep left %d\n", r >= 4);
    alarm(20); r = alarm(0); printf("  alarm had %d\n", r);

    puts("a handler that jumps out");
    signal(SIGUSR1, leave); if (!setjmp(plain)) raise(SIGUSR1); printf("  longjmp: blocked %d\n", masked(SIGUSR1)); mask(SIG_UNBLOCK, SIGUSR1, 0);
    signal(SIGUSR1, leavemask); if (!sigsetjmp(saved, 1)) raise(SIGUSR1); printf("  siglongjmp, saved: blocked %d\n", masked(SIGUSR1));
    if (!sigsetjmp(saved, 0)) raise(SIGUSR1); printf("  siglongjmp, not saved: blocked %d\n", masked(SIGUSR1)); mask(SIG_UNBLOCK, SIGUSR1, 0);

    puts("dispositions");
    printf("  signal gives back %d\n", signal(SIGUSR1, SIG_IGN) == leavemask); raise(SIGUSR1); puts("  ignored");
    on(SIGUSR1, count, SA_RESTART, SIGUSR2); sigaction(SIGUSR1, 0, &old);
    printf("  %d %d %d %d\n", old.sa_handler == count, (old.sa_flags & SA_RESTART) != 0, sigismember(&old.sa_mask, SIGUSR2), sigismember(&old.sa_mask, SIGINT));
    errno = 0; r = signal(SIGKILL, count) == SIG_ERR; printf("  SIGKILL %d %d\n", r, errno == EINVAL);
    memset(&old, 0, sizeof old); old.sa_sigaction = info; old.sa_flags = SA_SIGINFO; sigaction(SIGUSR2, &old, 0); raise(SIGUSR2);
    on(SIGUSR1, count, SA_RESETHAND, 0); raise(SIGUSR1); sigaction(SIGUSR1, 0, &old); printf("  reset %d\n", old.sa_handler == SIG_DFL);
    puts("end");
    return 0;
}
