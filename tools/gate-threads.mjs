// gate-threads.mjs — POSIX threads (src/runtime/threads.js): PRISM runs each program with its threads in
// Node workers over the shared image; gcc -pthread runs the same source in the i386 oracle. stdout and
// the exit status must agree. Every case's output is one the program itself makes independent of the
// interleaving -- joins, locks, queues -- so a correct run on any schedule prints the same thing.
//
//   node tools/gate-threads.mjs [--verbose] [--selftest] [--parallel] [filter]
//
// --parallel: the same cases with threads truly at once (threads.js's opt-in PARALLEL MODE, 4 cores).
//
// --selftest: the mutations that must turn it red -- the main thread's mutex made a no-op, so its
// increments race the other threads' across their usleep, and mutex-counter must then FAIL; a thread's
// writes into a pipe dropped (the home thread answering them without storing the bytes), and
// pipe-select must then FAIL.

import { compileRun } from './oracle.mjs';
import { compileProgram, threadImage } from '../src/compile.js';
import { buildEnv, envBuiltins } from '../src/env/registry.js';
import { nodeSpawn } from './threads-node.mjs';

const VERBOSE = process.argv.includes('--verbose');
const SELFTEST = process.argv.includes('--selftest');
const PARALLEL = process.argv.includes('--parallel') ? 4 : 0;
const SELFTESTED = ['mutex-counter', 'pipe-select'];
const FILTER = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? null;
const cases = [];
const C = (name, src, expect = null, opts = {}) => cases.push({ name, src, expect, ...opts });

// glibc 2.12's pthread_setname_np: 15 bytes at most (the kernel's TASK_COMM_LEN less the NUL), ERANGE beyond.
C('setname-np', `
#define _GNU_SOURCE
#include <stdio.h>
#include <pthread.h>
static void *named(void *p) { return (void *)(long)pthread_setname_np(pthread_self(), (const char *)p); }
int main(void)
{
    pthread_t t; void *r;
    printf("%d %d %d\\n", pthread_setname_np(pthread_self(), "main"), pthread_setname_np(pthread_self(), "exactly15bytes!"),
           pthread_setname_np(pthread_self(), "sixteen-bytes-xx"));
    pthread_create(&t, NULL, named, (void *)"worker-with-a-long-name");
    pthread_join(t, &r);
    printf("%ld\\n", (long)r);
    return 0;
}
`);

C('create-join-result', `
#include <stdio.h>
#include <pthread.h>
static void *twice(void *p) { return (void *)((long)p * 2); }
int main(void)
{
    pthread_t t[3]; void *r; long i;
    for (i = 0; i < 3; i++) if (pthread_create(&t[i], NULL, twice, (void *)(i + 20))) { printf("create failed\\n"); return 1; }
    for (i = 0; i < 3; i++) { pthread_join(t[i], &r); printf("%ld -> %ld\\n", i, (long)r); }
    printf("self is equal to itself: %d\\n", pthread_equal(pthread_self(), pthread_self()) != 0);
    return 0;
}
`);

C('mutex-counter', `
#include <stdio.h>
#include <unistd.h>
#include <pthread.h>
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static int counter;
static void *work(void *p)
{
    int i;
    for (i = 0; i < 500; i++) {
        pthread_mutex_lock(&lock);
        { int v = counter; if (i % 97 == 0) usleep(100); counter = v + 1; }
        pthread_mutex_unlock(&lock);
    }
    return p;
}
int main(void)
{
    pthread_t t[4]; int i;
    for (i = 0; i < 4; i++) pthread_create(&t[i], NULL, work, NULL);
    work(NULL);
    for (i = 0; i < 4; i++) pthread_join(t[i], NULL);
    printf("counter %d\\n", counter);
    return 0;
}
`);

C('condvar-queue', `
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <pthread.h>
static pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t nonempty = PTHREAD_COND_INITIALIZER, nonfull = PTHREAD_COND_INITIALIZER;
static char *q[4]; static int head, count;
static void put(char *s) { pthread_mutex_lock(&m); while (count == 4) pthread_cond_wait(&nonfull, &m); q[(head + count++) % 4] = s; pthread_cond_signal(&nonempty); pthread_mutex_unlock(&m); }
static char *take(void) { char *s; pthread_mutex_lock(&m); while (!count) pthread_cond_wait(&nonempty, &m); s = q[head]; head = (head + 1) % 4; count--; pthread_cond_signal(&nonfull); pthread_mutex_unlock(&m); return s; }
static void *producer(void *p)
{
    int i; char buf[32];
    for (i = 0; i < 12; i++) { sprintf(buf, "item %d", i * i); put(strdup(buf)); }
    put(NULL);
    return p;
}
int main(void)
{
    pthread_t t; char *s; int n = 0;
    pthread_create(&t, NULL, producer, NULL);
    while ((s = take()) != NULL) { printf("%s (%d)\\n", s, (int)strlen(s)); free(s); n++; }
    pthread_join(t, NULL);
    printf("%d taken\\n", n);
    return 0;
}
`);

/* The shape of Doom 3's sys/linux/main.cpp: an async thread that sleeps to the next 16 ms tick, runs the
   tick and signals an event the main loop waits on; at the end it is cancelled at pthread_testcancel. */
C('async-tick-cancel', `
#include <stdio.h>
#include <unistd.h>
#include <sys/time.h>
#include <pthread.h>
static pthread_mutex_t lock;
static pthread_cond_t event;
static int signaled, waiting, ticks;
static int ms(void) { struct timeval tv; static int base; gettimeofday(&tv, NULL); if (!base) base = tv.tv_sec; return (tv.tv_sec - base) * 1000 + tv.tv_usec / 1000; }
static void trigger(void) { pthread_mutex_lock(&lock); if (waiting) pthread_cond_signal(&event); else signaled = 1; pthread_mutex_unlock(&lock); }
static void waitEvent(void) { pthread_mutex_lock(&lock); if (!signaled) { waiting = 1; pthread_cond_wait(&event, &lock); waiting = 0; } else signaled = 0; pthread_mutex_unlock(&lock); }
static void *async(void *p)
{
    int now = ms(), ticked = now >> 4, to;
    for (;;) {
        now = ms();
        { int next = (now & ~15) + 16, want = (next - now - 1) * 1000; if (want > 0) usleep(want); }
        to = ms() >> 4;
        while (ticked < to) { pthread_mutex_lock(&lock); ticks++; pthread_mutex_unlock(&lock); ticked++; trigger(); }
        pthread_testcancel();
    }
    return p;
}
int main(void)
{
    pthread_t t; pthread_mutexattr_t a; void *r; int i, seen;
    pthread_mutexattr_init(&a); pthread_mutexattr_settype(&a, PTHREAD_MUTEX_ERRORCHECK);
    pthread_mutex_init(&lock, &a); pthread_mutexattr_destroy(&a);
    pthread_cond_init(&event, NULL);
    pthread_create(&t, NULL, async, NULL);
    for (i = 0; i < 6; i++) waitEvent();
    pthread_mutex_lock(&lock); seen = ticks; pthread_mutex_unlock(&lock);
    printf("waited 6 events, ticks >= 6: %d\\n", seen >= 6);
    pthread_cancel(t);
    pthread_join(t, &r);
    printf("joined, cancelled: %d\\n", r == PTHREAD_CANCELED);
    return 0;
}
`, /* The oracle cannot run this one: its i386 gcc build runs under qemu-user on this host, and glibc's
     forced unwind for a cancellation crashes there (SIGSEGV in a three-line pthread_cancel program).
     What Linux prints, by hand: */
  { code: 0, stdout: 'waited 6 events, ticks >= 6: 1\njoined, cancelled: 1\n' });

C('mutex-kinds-errors', `
#include <stdio.h>
#include <errno.h>
#include <pthread.h>
static pthread_mutex_t ec, rec;
static void *other(void *p)
{
    printf("trylock held: %s\\n", pthread_mutex_trylock(&ec) == EBUSY ? "EBUSY" : "?");
    printf("unlock not owner: %s\\n", pthread_mutex_unlock(&ec) == EPERM ? "EPERM" : "?");
    return p;
}
int main(void)
{
    pthread_mutexattr_t a; pthread_t t;
    pthread_mutexattr_init(&a);
    pthread_mutexattr_settype(&a, PTHREAD_MUTEX_ERRORCHECK); pthread_mutex_init(&ec, &a);
    pthread_mutexattr_settype(&a, PTHREAD_MUTEX_RECURSIVE); pthread_mutex_init(&rec, &a);
    pthread_mutex_lock(&ec);
    printf("relock: %s\\n", pthread_mutex_lock(&ec) == EDEADLK ? "EDEADLK" : "?");
    pthread_create(&t, NULL, other, NULL);
    pthread_join(t, NULL);
    printf("unlock owner: %d\\n", pthread_mutex_unlock(&ec));
    { int a1 = pthread_mutex_lock(&rec), a2 = pthread_mutex_lock(&rec), a3 = pthread_mutex_unlock(&rec), a4 = pthread_mutex_unlock(&rec);
      printf("recursive: %d %d %d %d, then not owner: %s\\n", a1, a2, a3, a4, pthread_mutex_unlock(&rec) == EPERM ? "EPERM" : "?"); }
    printf("join self: %s\\n", pthread_join(pthread_self(), NULL) == EDEADLK ? "EDEADLK" : "?");
    return 0;
}
`);

C('once-and-keys', `
#include <stdio.h>
#include <stdlib.h>
#include <pthread.h>
static pthread_once_t once = PTHREAD_ONCE_INIT;
static pthread_key_t key;
static pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;
static int inits, freed;
static void dtor(void *v) { pthread_mutex_lock(&m); freed += *(int *)v; pthread_mutex_unlock(&m); free(v); }
static void init(void) { inits++; pthread_key_create(&key, dtor); }
static void *body(void *p)
{
    int *mine = malloc(sizeof *mine);
    pthread_once(&once, init);
    *mine = (int)(long)p;
    pthread_setspecific(key, mine);
    return (void *)(long)(*(int *)pthread_getspecific(key) + 1);
}
int main(void)
{
    pthread_t t[3]; void *r; int i, sum = 0;
    for (i = 0; i < 3; i++) pthread_create(&t[i], NULL, body, (void *)(long)((i + 1) * 10));
    for (i = 0; i < 3; i++) { pthread_join(t[i], &r); sum += (int)(long)r; }
    printf("inits %d sum %d freed %d main's value %p\\n", inits, sum, freed, pthread_getspecific(key));
    return 0;
}
`);

C('exit-from-a-thread', `
#include <stdio.h>
#include <stdlib.h>
#include <pthread.h>
static void bye(void) { printf("atexit ran\\n"); }
static void *quit(void *p) { printf("thread exits\\n"); fflush(stdout); exit(5); return p; }
int main(void)
{
    pthread_t t;
    atexit(bye);
    pthread_create(&t, NULL, quit, NULL);
    pthread_join(t, NULL);
    printf("not reached\\n");
    return 0;
}
`);

C('detached-and-exit', `
#include <stdio.h>
#include <unistd.h>
#include <pthread.h>
static pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t c = PTHREAD_COND_INITIALIZER;
static int done;
static void finish(void) { pthread_mutex_lock(&m); done++; pthread_cond_broadcast(&c); pthread_mutex_unlock(&m); }
static void *viaexit(void *p) { finish(); pthread_exit((void *)7); return p; }
static void *detached(void *p) { usleep(2000); finish(); return p; }
int main(void)
{
    pthread_t a, b; pthread_attr_t at; void *r;
    pthread_attr_init(&at); pthread_attr_setdetachstate(&at, PTHREAD_CREATE_DETACHED);
    pthread_create(&b, &at, detached, NULL);
    pthread_attr_destroy(&at);
    pthread_create(&a, NULL, viaexit, NULL);
    pthread_join(a, &r);
    pthread_mutex_lock(&m); while (done < 2) pthread_cond_wait(&c, &m); pthread_mutex_unlock(&m);
    printf("pthread_exit value %ld, both finished: %d\\n", (long)r, done);
    return 0;
}
`);

// The positive control of --parallel: two threads spin on each other's flag and make no pthread call
// between create and join, so neither ever hands control back. One at a time, this never ends.
if (PARALLEL) C('spin-handshake', `
#include <stdio.h>
#include <pthread.h>
static volatile int ping, pong;
static void *other(void *p) { long n; for (n = 0; n < 5; n++) { while (ping == n) ; pong = n + 1; } return p; }
int main(void)
{
    pthread_t t; long n;
    pthread_create(&t, NULL, other, NULL);
    for (n = 0; n < 5; n++) { ping = n + 1; while (pong == n) ; }
    pthread_join(t, NULL);
    printf("handshakes: %d %d\\n", ping, pong);
    return 0;
}
`);

// THE POOL (threads.js): twenty threads, two at a time, run on two workers -- each one with its own
// stack and its own thread-specific values, none left over from the thread the worker ran before.
C('pool-reuse', `
#include <stdio.h>
#include <pthread.h>
static pthread_key_t key;
static void *work(void *p)
{
    long n = (long)p, i, sum = 0; volatile long deep[256];
    if (pthread_getspecific(key) != NULL) return (void *)-1;
    pthread_setspecific(key, p);
    for (i = 0; i < 256; i++) deep[i] = n * i;
    for (i = 0; i < 256; i++) sum += deep[i];
    return (void *)(sum + (long)pthread_getspecific(key));
}
int main(void)
{
    pthread_t a, b; void *ra, *rb; long r, total = 0;
    pthread_key_create(&key, NULL);
    for (r = 0; r < 10; r++) {
        pthread_create(&a, NULL, work, (void *)(2 * r + 1));
        pthread_create(&b, NULL, work, (void *)(2 * r + 2));
        pthread_join(a, &ra); pthread_join(b, &rb);
        if ((long)ra < 0 || (long)rb < 0) printf("round %ld: a value left over\\n", r);
        total += (long)ra + (long)rb;
    }
    printf("total %ld\\n", total);
    return 0;
}
`, null, { maxWorkers: 2 });

// THE SHARED HEAP (--parallel): four threads allocate and free at once, sizes small and over 64 KB,
// each block filled with its owner's mark and checked before it goes back -- two threads handed the
// same bytes would see each other's mark. In parallel mode malloc and free must not be forwarded.
C('heap-churn', `
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <pthread.h>
static void *churn(void *p)
{
    long id = (long)p, i, k, bad = 0; unsigned char *b[16]; size_t n[16];
    unsigned seed = (unsigned)id * 2654435761u;
    for (k = 0; k < 16; k++) b[k] = NULL;
    for (i = 0; i < 4000; i++) {
        k = i & 15;
        if (b[k]) { size_t j; for (j = 0; j < n[k]; j++) if (b[k][j] != (unsigned char)id) bad++; free(b[k]); }
        seed = seed * 1103515245u + 12345u;
        n[k] = (seed >> 8) % 3 == 0 ? 70000 + (seed >> 20) % 5000 : 1 + (seed >> 12) % 600;
        b[k] = malloc(n[k]);
        memset(b[k], (int)id, n[k]);
        if (i % 7 == 0) { b[k] = realloc(b[k], n[k] + 100); memset(b[k] + n[k], (int)id, 100); n[k] += 100; }
    }
    for (k = 0; k < 16; k++) free(b[k]);
    return (void *)bad;
}
int main(void)
{
    pthread_t t[4]; void *r; long i, bad = 0;
    for (i = 0; i < 4; i++) pthread_create(&t[i], NULL, churn, (void *)(i + 1));
    for (i = 0; i < 4; i++) { pthread_join(t[i], &r); bad += (long)r; }
    printf("bytes found overwritten: %ld\\n", bad);
    return 0;
}
`, null, { localInParallel: ['malloc', 'free', 'realloc'] });

// PIPES between threads (src/env/stdio.js pipe()): a thread writes lines into one pipe, the main thread
// waits for them in select() with a timeout and reads them; the main thread writes into a second pipe
// that the thread reads with a BLOCKING read; then a write larger than the pipe's 64 KB, which waits
// until the reader drains it. Around it: select on an empty pipe times out and empties the set, a
// non-blocking read is EAGAIN, a closed writer is end of file, a closed reader is EPIPE. QuickJS's
// os.Worker posts its messages through exactly this (a pipe per port, its event loop in select).
C('pipe-select', `
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <unistd.h>
#include <pthread.h>
#include <sys/select.h>
static int up[2], down[2];
static char big[100000];
static void *worker(void *p)
{
    char buf[64]; int i, n;
    for (i = 0; i < 5; i++) {
        usleep(2000);
        n = sprintf(buf, "line %d\\n", i);
        write(up[1], buf, n);
    }
    n = read(down[0], buf, sizeof buf - 1);          /* blocks until main writes */
    buf[n > 0 ? n : 0] = 0;
    printf("worker read %d: %s\\n", n, buf);
    memset(big, 'x', sizeof big);
    n = write(up[1], big, sizeof big);               /* more than the pipe holds: waits for main */
    printf("worker wrote %d\\n", n);
    close(up[1]);
    return p;
}
int main(void)
{
    pthread_t t; fd_set rd; struct timeval tv; char buf[256]; int got = 0, n, total, fl, r;
    signal(SIGPIPE, SIG_IGN);
    if (pipe(up) || pipe(down)) { printf("pipe failed %d\\n", errno); return 1; }
    printf("distinct and small: %d\\n", up[0] != up[1] && up[0] < FD_SETSIZE && up[1] < FD_SETSIZE && down[0] < FD_SETSIZE);
    FD_ZERO(&rd); FD_SET(up[0], &rd); tv.tv_sec = 0; tv.tv_usec = 1000;
    r = select(up[0] + 1, &rd, NULL, NULL, &tv);
    printf("empty: select %d, set %d\\n", r, FD_ISSET(up[0], &rd) != 0);
    fl = fcntl(up[0], F_GETFL);
    fcntl(up[0], F_SETFL, fl | O_NONBLOCK);
    r = read(up[0], buf, 1);
    printf("non-blocking empty read: %d %s\\n", r, r < 0 && errno == EAGAIN ? "EAGAIN" : "?");
    fcntl(up[0], F_SETFL, fl);
    pthread_create(&t, NULL, worker, NULL);
    while (got < 35) {                                /* five lines of 7 bytes */
        FD_ZERO(&rd); FD_SET(up[0], &rd); tv.tv_sec = 5; tv.tv_usec = 0;
        r = select(up[0] + 1, &rd, NULL, NULL, &tv);
        if (r != 1 || !FD_ISSET(up[0], &rd)) { printf("select %d: timed out\\n", r); return 2; }
        n = read(up[0], buf + got, sizeof buf - 1 - got);
        if (n <= 0) { printf("read %d\\n", n); return 3; }
        got += n;
    }
    buf[got] = 0;
    printf("main read:\\n%s", buf);
    write(down[1], "hello", 5);
    for (total = 0; (n = read(up[0], buf, sizeof buf)) > 0; ) total += n;
    printf("main drained %d, then end of file %d\\n", total, n);
    pthread_join(t, NULL);
    close(down[0]);
    r = write(down[1], "x", 1);
    printf("write with no reader: %d %s\\n", r, r < 0 && errno == EPIPE ? "EPIPE" : "?");
    return 0;
}
`);

const ENVS = ['stdio', 'pthread'];
let pass = 0, fail = 0;
for (const k of cases) {
  if (FILTER && !k.name.includes(FILTER)) continue;
  if (SELFTEST && !SELFTESTED.includes(k.name)) continue;
  const want = k.expect ?? compileRun(k.src, { extra: '-pthread' });
  let got;
  try {
    const program = compileProgram([{ file: `${k.name}.c`, source: k.src }], { shared: true, extraBuiltins: envBuiltins(ENVS) });
    if (program.failures.length) throw new Error(`compile: ${program.failures.map((f) => f.message ?? f).join('; ')}`);
    if (program.undefined.length) throw new Error(`undefined: ${program.undefined.map((u) => u.name).join(' ')}`);
    const env = buildEnv(program.M, ENVS, { pthread: { spawn: nodeSpawn, image: threadImage(program), parallel: PARALLEL } });
    if (SELFTEST && k.name === 'mutex-counter') program.M.rt.pthread_mutex_lock = program.M.rt.pthread_mutex_unlock = () => 0;
    if (SELFTEST && k.name === 'pipe-select') program.M.rt.__prism_write_nb = (_fd, _src, n) => n;
    try {
      const r = program.run([k.name]);
      got = { code: r.code, stdout: r.stdout };
      // the pool's own check: how many workers the program's threads took
      const n = env.pthread.workers.size;
      if (k.maxWorkers && n > k.maxWorkers) got.error = `${n} workers started, at most ${k.maxWorkers} expected (the pool reused none)`;
      // the shared heap's own check: these calls made by each thread, none forwarded home
      for (const name of PARALLEL ? k.localInParallel ?? [] : []) {
        const fwd = env.pthread.served.get(name) ?? 0;
        if (fwd) got.error = `${name} was forwarded to the home thread ${fwd} times (the shared heap is not in use)`;
      }
    } finally { env.pthread.shutdown(); }
  } catch (e) { got = { code: -1, stdout: '', error: e?.stack ?? String(e) }; }
  const ok = !got.error && got.code === want.code && got.stdout === want.stdout;
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${k.name}`);
  if (!ok || VERBOSE) {
    console.log(`  gcc   (${want.code}): ${JSON.stringify(want.stdout)}`);
    console.log(`  prism (${got.code}): ${JSON.stringify(got.stdout)}`);
    if (got.error) console.log(`  ${got.error.split('\n').slice(0, 8).join('\n  ')}`);
  }
}
if (SELFTEST) {
  const all = fail === SELFTESTED.length;
  console.log(all ? '\nselftest: every mutation is caught (red, as it must be)' : `\nselftest: ${SELFTESTED.length - fail} mutation(s) went UNNOTICED -- the gate is vacuous there`);
  process.exit(all ? 0 : 1);
}
console.log(`\n${pass} of ${pass + fail} agree with gcc -pthread`);
process.exit(fail ? 1 : 0);
