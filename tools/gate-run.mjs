// gate-run.mjs — PRISM EXECUTES a program; gcc executes the same source; the two must agree.
//
// The first gate that observes behaviour rather than shape. Compared: everything the program wrote
// to stdout, byte for byte, and its exit status. Both sides compile the SAME unmodified source —
// gcc against its own headers, PRISM against the ones in src/env/headers.js.
//
//   node tools/gate-run.mjs [--verbose] [filter]

import { version } from './oracle.mjs';
import { referenceCases } from './ref-cache.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '../src/compile.js';

const VERBOSE = process.argv.includes('--verbose');
const FILTER = process.argv.slice(2).find(a => !a.startsWith('--')) ?? null;

const cases = [];
// `prismUnits`: C files of PRISM's own library (src/env/wide.c) appended to the case for PRISM alone, as a target
// links them; gcc's build takes the same functions from glibc.
// `expectJs`: a pattern PRISM's emitted JavaScript must contain, so a case written for an optimisation
// cannot pass by the optimisation never happening.
const C = (name, src, { prismUnits = [], expectJs = null } = {}) => cases.push({ name, src, prismUnits, expectJs });

// Jumps out of a GNU statement expression whose value is not used (perl's XSRETURN), and one that is the last
// statement of another, whose value it then is.
C('statement-expression-jumps', `#include <stdio.h>
#define START (void)({
#define END })
static int n;
static void f(int x) { START { if (x > 2) { START n += 100; return; END; } n++; } END; n += 10; }
static int g(int x) { ({ if (x) return x * 2; }); return -1; }
static int loop(void) { int i, s = 0; for (i = 0; i < 9; i++) { ({ if (i == 2) continue; if (i == 5) break; }); s += i; } return s; }
static int jump(int x) { ({ if (x) goto out; }); return 1; out: return 2; }
static int value(void) { int k = ({ int a = 3; ({ int b = a; b + 4; }); }); return k; }
static int shadow(void) { int a = 1; ({ int a = 5; a++; }); return a; }
static int nested(int x) { START { START { if (x) return 3; } END; } END; return 4; }
static int dangling(int x) { if (x) ({ n = 7; }); else n = 8; return n; }
int main(void) { f(1); printf("%d ", n); f(3); printf("%d ", n); printf("%d %d %d %d %d %d %d ", g(0), g(4), loop(), jump(0), jump(1), value(), shadow()); printf("%d %d ", nested(0), nested(1)); printf("%d ", dangling(1)); printf("%d\\n", dangling(0)); return 0; }
`);

// A flexible array member filled by the initialiser. The object is then LARGER than its type says,
// which is the whole point -- and the case that matters is the global defined right after it, which
// must not land on top of the extra bytes.
/*
 * An enum PROMOTES as its own type does: with no negative constant gcc makes it unsigned int, so
 * `x - 1 < 0` is false and `(x - 1) > 0` true. PRISM promoted every enum to a signed int and printed
 * "1 0" -- a wrong answer no case here asked about until the 16-bit enum work reached promote().
 */
/*
 * Leaving the program runs the atexit handlers, in the REVERSE order of registration (C99
 * 7.20.4.3), for exit() and for a return from main alike. PRISM recorded them and never ran them.
 * (No _exit case: gcc's stdout is block-buffered into a pipe, so what _exit leaves unflushed is a
 * buffering difference, not an atexit one.)
 */
C('atexit-reverse-order', `
#include <stdio.h>
#include <stdlib.h>
static int n;
static void a(void) { printf("a %d\\n", n++); }
static void b(void) { printf("b %d\\n", n++); }
static void c(void) { printf("c %d\\n", n++); }
static void deep(int k) { if (k) deep(k - 1); else exit(7); }
int main(int argc, char **argv)
{
    atexit(a); atexit(b); atexit(c);
    printf("main\\n");
    if (argc > 5) deep(3);
    return 3;
}
`);
C('atexit-from-exit', `
#include <stdio.h>
#include <stdlib.h>
static void bye(void) { printf("bye\\n"); }
static void deep(int k) { if (k) deep(k - 1); else exit(7); }
int main(void)
{
    atexit(bye);
    deep(3);
    printf("not reached\\n");
    return 0;
}
`);

/*
 * mktime WRITES its argument: out-of-range fields are normalised and tm_wday/tm_yday are filled in
 * (C99 7.23.2.3). PRISM's returned the time and left the struct alone, so a caller reading it back
 * got whatever it held -- Lua's os.time copies it into the caller's table, and files.lua's date
 * round trip failed on garbage weekdays. January 32nd, 25:61, is February 2nd, 02:01.
 */
// What FreeCiv 2.6.11's configure finds in glibc and calls: iconv between UTF-8, ISO-8859-1 (its stand-in
// for the C locale's ASCII) and UTF-16 (the sdl2 client's), with every error and the resumption a
// caller does after E2BIG; strcasestr; getentropy/getrandom; at_quick_exit, whose handlers run last
// first and without the atexit ones. Printed through write(2) from the handlers: quick_exit flushes
// nothing.
C('glibc-iconv-quick-exit', `
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <iconv.h>
#include <unistd.h>
#include <sys/random.h>

static void conv(const char *to, const char *from, const char *in, size_t inlen, size_t room) {
    char out[64], *ip = (char *)in, *op = out;
    size_t il = inlen, ol = room, r, i;
    iconv_t cd = iconv_open(to, from);
    if (cd == (iconv_t)-1) { printf("%s<-%s: open errno %d\\n", to, from, errno); return; }
    errno = 0;
    r = iconv(cd, &ip, &il, &op, &ol);
    printf("%s<-%s: r %d errno %d in %d left %d out %d:", to, from, (int)r, r == (size_t)-1 ? errno : 0,
           (int)(ip - in), (int)il, (int)(op - out));
    for (i = 0; i < (size_t)(op - out); i++) printf(" %02x", (unsigned char)out[i]);
    printf("\\n");
    if (r == (size_t)-1 && errno == E2BIG) {            /* resume into fresh room */
        op = out; ol = sizeof out;
        r = iconv(cd, &ip, &il, &op, &ol);
        printf("  resumed: r %d left %d out %d\\n", (int)r, (int)il, (int)(op - out));
    }
    iconv(cd, NULL, NULL, NULL, NULL);
    iconv_close(cd);
}
static void h1(void) { write(1, "quick 1\\n", 8); }
static void h2(void) { write(1, "quick 2\\n", 8); }
static void never(void) { write(1, "atexit ran\\n", 11); }

int main(void) {
    const char *u = "Caf\\xc3\\xa9 \\xe2\\x82\\xac \\xf0\\x9f\\x98\\x80!";
    unsigned char b[300];
    conv("ISO-8859-1", "UTF-8", "Caf\\xc3\\xa9", 5, 64);
    conv("ISO-8859-1", "UTF-8", u, strlen(u), 64);          /* the euro sign: EILSEQ */
    conv("UTF-16LE", "UTF-8", u, strlen(u), 64);            /* a surrogate pair */
    conv("UTF-16BE", "UTF-8", u, strlen(u), 64);
    conv("UTF-8", "UTF-16LE", "A\\0\\x3d\\xd8\\x00\\xde", 6, 64);
    conv("UTF-8", "UTF-8", "ab\\xe2\\x82", 4, 64);          /* cut short: EINVAL */
    conv("UTF-8", "UTF-8", "ab\\xc0\\xaf", 4, 64);          /* overlong: EILSEQ */
    conv("UTF-8", "ISO-8859-1", "\\xe9t\\xe9", 3, 3);       /* no room: E2BIG, then resume */
    conv("UTF-32BE", "latin1", "\\xff", 1, 64);
    conv("ascii", "ANSI_X3.4-1968", "\\x80", 1, 64);
    conv("UTF-8", "KLINGON", "x", 1, 64);
    printf("%s|%s|%d\\n", strcasestr("Members of TEAM red", "team R"), strcasestr("abc", "x") ? "?" : "null",
           (int)(strcasestr("abc", "") - "abc"));
    printf("entropy %d %d errno %d\\n", getentropy(b, 256), getentropy(b, 257), errno);
    printf("getrandom %d\\n", (int)getrandom(b, 300, 0));
    atexit(never);
    at_quick_exit(h1);
    at_quick_exit(h2);
    fflush(stdout);
    quick_exit(3);
}
`);
/*
 * getifaddrs: the loopback interface every glibc system lists, field by field (its AF_INET entry; a container's
 * other interfaces are the host's business). SuperTuxKart's socket_address.cpp walks it for its LAN addresses.
 */
C('glibc-getifaddrs-loopback', `
#include <stdio.h>
#include <string.h>
#include <sys/types.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <net/if.h>
#include <ifaddrs.h>

int main(void) {
    struct ifaddrs *list = NULL, *p;
    int lo = 0, err = getifaddrs(&list);
    printf("getifaddrs %d %s\\n", err, list ? "list" : "NULL");
    for (p = list; p; p = p->ifa_next) {
        const unsigned char *a, *m;
        if (strcmp(p->ifa_name, "lo") || !p->ifa_addr || p->ifa_addr->sa_family != AF_INET) continue;
        a = (const unsigned char *)&((struct sockaddr_in *)p->ifa_addr)->sin_addr;
        m = (const unsigned char *)&((struct sockaddr_in *)p->ifa_netmask)->sin_addr;
        const unsigned char *d = p->ifa_dstaddr ? (const unsigned char *)&((struct sockaddr_in *)p->ifa_dstaddr)->sin_addr : NULL;
        printf("%s flags %x %d.%d.%d.%d/%d.%d.%d.%d dst %d.%d.%d.%d fam %d data %s\\n", p->ifa_name, p->ifa_flags,
               a[0], a[1], a[2], a[3], m[0], m[1], m[2], m[3], d ? d[0] : -1, d ? d[1] : -1, d ? d[2] : -1, d ? d[3] : -1, p->ifa_dstaddr ? p->ifa_dstaddr->sa_family : -1, p->ifa_data ? "set" : "NULL");
        lo++;
    }
    printf("lo inet entries %d\\n", lo);
    freeifaddrs(list);
    return 0;
}
`);
/*
 * getaddrinfo with nothing to resolve -- numeric IPv4 and no node at all -- and the refusals
 * glibc gives before it would look anything up; getline/getdelim growing a buffer from NULL, over
 * lines that cross glibc's 4096-byte stdio blocks. No node with AF_UNSPEC is not asked: glibc
 * adds the IPv6 wildcard, and PRISM offers no IPv6 (a numeric IPv4 node gets no IPv6 from either).
 */
C('glibc-getaddrinfo-getline', `
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <netdb.h>
static void show(const char *node, const char *serv, int flags, int family, int socktype) {
    struct addrinfo hints, *res = NULL, *p;
    int err;
    memset(&hints, 0, sizeof hints);
    hints.ai_flags = flags; hints.ai_family = family; hints.ai_socktype = socktype;
    err = getaddrinfo(node, serv, &hints, &res);
    printf("%s %s f%x fam%d st%d -> %d", node ? node : "NULL", serv ? serv : "NULL", flags, family, socktype, err);
    if (err) printf(" (%s)", gai_strerror(err));
    for (p = res; p; p = p->ai_next) {
        const unsigned char *a = (const unsigned char *)&((struct sockaddr_in *)p->ai_addr)->sin_addr;
        printf(" [%d %d %d %d len%u %d.%d.%d.%d:%d%s%s]", p->ai_flags, p->ai_family, p->ai_socktype, p->ai_protocol,
               (unsigned)p->ai_addrlen, a[0], a[1], a[2], a[3], ntohs(((struct sockaddr_in *)p->ai_addr)->sin_port),
               p->ai_canonname ? " canon " : "", p->ai_canonname ? p->ai_canonname : "");
    }
    printf("\\n");
    if (!err) freeaddrinfo(res);
}
int main(void) {
    FILE *f;
    char *line = NULL;
    size_t n = 0;
    long got;
    int i;
    printf("sizeof addrinfo %u\\n", (unsigned)sizeof(struct addrinfo));
    show("127.0.0.1", "5556", AI_PASSIVE | AI_NUMERICSERV, AF_INET, SOCK_DGRAM);
    show(NULL, "5556", AI_PASSIVE | AI_NUMERICSERV, AF_INET, SOCK_DGRAM);
    show("10.9.8.7", "80", 0, AF_UNSPEC, 0);
    show(NULL, "80", AI_PASSIVE, AF_INET, SOCK_STREAM);
    show("10.1.2.3", NULL, 0, AF_INET, 0);
    show("10.1.2.3", NULL, AI_CANONNAME | AI_NUMERICHOST, AF_INET, SOCK_DGRAM);
    show("10.1.2.300", NULL, AI_NUMERICHOST, AF_INET, 0);
    show("not-a-number", NULL, AI_NUMERICHOST, AF_INET, 0);
    show(NULL, NULL, 0, AF_INET, 0);
    show(NULL, "http", AI_NUMERICSERV, AF_INET, 0);
    show(NULL, "80", 0x10000, AF_INET, 0);
    show(NULL, "80", AI_CANONNAME, AF_INET, 0);
    show(NULL, "80", 0, 12345, 0);
    show(NULL, "80", 0, AF_INET, 99);
    show(NULL, "80", 0, AF_INET, SOCK_RAW);
    for (i = -13; i <= 1; i++) printf("gai %d: %s\\n", i, gai_strerror(i));

    f = fopen("getline.txt", "w");
    fputs("short\\n", f);
    for (i = 0; i < 300; i++) fputc('a' + i % 26, f);
    fputc('\\n', f);
    for (i = 0; i < 9000; i++) fputc('a' + i % 26, f);
    fputs("\\nmid\\n", f);
    for (i = 0; i < 5000; i++) fputc('0' + i % 10, f);
    fputs("\\nlast-without-newline", f);
    fclose(f);
    f = fopen("getline.txt", "r");
    while ((got = getline(&line, &n, f)) != -1) printf("got %ld n %u: %.12s\\n", got, (unsigned)n, line);
    printf("eof %d\\n", feof(f) != 0);
    rewind(f);
    got = getdelim(&line, &n, 'a', f);
    printf("delim a: %ld [%s]\\n", got, line);
    fclose(f);
    free(line);
    remove("getline.txt");
    return 0;
}
`);

// sizeof of a variable-length array is the size its declaration computed, each time it runs:
// FreeCiv's `char buf2[buf_len]; team_pretty_name(pteam, buf2, sizeof(buf2));` (common/research.c).
C('vla-sizeof', `
#include <stdio.h>
#include <string.h>
static int fill(char *buf, size_t len) { memset(buf, 'x', len - 1); buf[len - 1] = 0; return (int)strlen(buf); }
int main(void) {
    int n;
    for (n = 1; n <= 4; n++) {
        char a[n * 3];
        int w[n];
        size_t s = sizeof a;
        printf("%u %u %u %d\\n", (unsigned)s, (unsigned)sizeof(w), (unsigned)(sizeof w / sizeof w[0]), fill(a, sizeof(a)));
    }
    return 0;
}
`);

// Variable-length arrays with a run-time row size, FreeCiv's two shapes: `struct terrain *lake_for_ocean[2][n]`
// (server/generator/utilities.c) and `bool could_switch[players][governments]` (server/techtools.c) --
// indexed, measured with sizeof row by row, cleared with memset, walked by address, in a loop
// whose extents change every turn.
C('vla-runtime-rows', `
#include <stdio.h>
#include <string.h>
static int cells(int n, int m) {
    char b[n][m];
    int i, j, sum = 0;
    char *p;
    memset(b, 0, sizeof b);
    for (i = 0; i < n; i++) for (j = 0; j < m; j++) b[i][j] = (char)(i * 10 + j);
    for (p = &b[0][0]; p < &b[0][0] + n * m; p++) sum += *p;
    printf("b %dx%d: sizeof %u row %u b[1] at +%d last %d sum %d\\n", n, m, (unsigned)sizeof b, (unsigned)sizeof b[0],
           (int)((char *)b[1] - (char *)b), b[n - 1][m - 1], sum);
    return sum;
}
/* A case label below a switch's own statement list sends the function through flatten.js, which
   renames block locals and copies their types: the run-time sizes must reach the types the
   expressions still carry. */
static int relabelled(int n) {
    int got = 0;
    if (n > 0) {
        int r[2][n + 0];
        struct { int a, b, c; } s[n * 1];
        int i;
        for (i = 0; i < n; i++) { r[0][i] = i; r[1][i] = 100 + i; s[i].b = i * 7; }
        switch (n & 1) {
        case 0: {
            got += 1000;
        case 1:
            got += r[1][n - 1] + s[n - 1].b + (int)(sizeof r + sizeof r[1] + sizeof s);
        }
        }
    }
    return got;
}
int main(void) {
    int n, k, total = 0;
    static const char *names[] = { "ocean", "deep", "lake", "swamp", "glacier" };
    for (n = 1; n <= 4; n++) {
        const char *pick[2][n];
        for (k = 0; k < n; k++) { pick[0][k] = names[k % 5]; pick[1][k] = names[(k + 2) % 5]; }
        printf("n %d: sizeof %u row %u count %u: %s %s %s\\n", n, (unsigned)sizeof pick, (unsigned)sizeof pick[1],
               (unsigned)(sizeof pick[1] / sizeof pick[1][0]), pick[0][n - 1], pick[1][0], pick[1][n - 1]);
        total += cells(n, n + 2);
    }
    printf("total %d\\n", total);
    printf("relabelled %d %d\\n", relabelled(3), relabelled(5));
    return 0;
}
`);

// C11's _Static_assert at file scope, in a block and among a struct's members, on an enum constant
// and a sizeof -- FreeCiv's FC_STATIC_ASSERT (utility/log.h) once its configure finds gcc takes it.
C('c11-static-assert', `
#include <stdio.h>
enum cause { EC_NONE, EC_A, EC_B, EC_COUNT };
_Static_assert(EC_COUNT < 8, "extra_causes_over_limit");
struct packet {
    int kind;
    _Static_assert(sizeof(int) == 4, "int is" " four bytes");
    char body[EC_COUNT];
};
int main(void) {
    _Static_assert(sizeof(struct packet) == 8, "packet layout");
    struct packet p = { EC_B, { 1, 2, 3 } };
    printf("%d %d %d\\n", p.kind, (int)sizeof p, p.body[2]);
    return 0;
}
`);

// C11's _Generic, and <tgmath.h> written with it: which association is taken for each kind of type (the
// controlling expression loses its qualifiers and an array is its pointer; what it points to keeps them), only
// that one evaluated -- Simon Tatham's puzzles include <tgmath.h>.
C('c11-generic', `
#include <stdio.h>
#include <tgmath.h>
struct s { int a; }; struct u { int a; }; typedef unsigned int word; enum e { A, B = -1 };
#define KIND(x) _Generic((x), char: "char", signed char: "schar", unsigned char: "uchar", short: "short", int: "int", \\
    word: "uint", long: "long", unsigned long: "ulong", long long: "llong", float: "float", double: "double", long double: "ldouble", \\
    char *: "char*", const char *: "cchar*", int *: "int*", struct s: "s", struct u *: "u*", int (*)(int): "fn", void *: "void*", default: "other")
static int f(int x) { return x + 1; }
static int touched;
int main(void)
{
    const float cf = 2; char c = 1; const char arr[3] = "ab"; struct s s = { 4 }; struct u u = { 5 }; const volatile int ci = 3; int n[2]; enum e e = A;
    volatile float r1 = sqrt(cf), r2 = atan2(cf, cf), r3 = pow(cf, cf);   /* stored: the x87 keeps more of a result than its type */
    printf("%s %s %s %s %s\\n", KIND(cf), KIND(c), KIND(+c), KIND('a'), KIND((signed char)1));
    printf("%s %s %s %s %s\\n", KIND(arr), KIND("x"), KIND(n), KIND(&u), KIND(s));
    printf("%s %s %s %s %s\\n", KIND(f), KIND(&f), KIND((void *)0), KIND(ci), KIND(1.0));
    printf("%s %s %s %s %s %s\\n", KIND(1u), KIND(1L), KIND(1ULL), KIND(1LL), KIND(&s), KIND((long double)1));
    printf("%d\\n", _Generic(1.0f, float: 10, default: touched++) + _Generic(touched++, int: 20) + touched);
    printf("%d %d %d\\n", (int)sizeof(sqrt(cf)), (int)sizeof(sqrt(2.0)), (int)sizeof(sqrt(2)));
    printf("%.17g %.17g %.17g %.17g\\n", r1, sqrt(2.0), sqrt(2), r2);
    printf("%.17g %.17g %.17g %d\\n", r3, pow(cf, 0.5), (double)fabs(-cf), (int)floor(2.5f));
    return (int)sizeof(_Generic(e, int: 1, unsigned: 2, default: 3));
}
`);

// Where an attribute may stand -- inside a pointer declarator's parentheses, as PHP's ZEND_FASTCALL does, and before a
// local declaration -- sigsetjmp, and _Generic telling `const struct s *` from `struct s *` (ZEND_CONTAINER_OF).
C('attributes-sigsetjmp', `
#include <stdio.h>
#include <setjmp.h>
#define FAST __attribute__((fastcall))
struct s { int a; }; struct outer { int pad; struct s in; };
typedef int (FAST *op)(int);
typedef struct s *(FAST *get)(struct s *);
static int FAST twice(int x) { return 2 * x; }
static struct s *FAST same(struct s *p) { return p; }
static int apply(__attribute__((unused)) int n, int (FAST *f)(int), int v) { return f(v); }
#define OUTER(p) _Generic((p), const __typeof__(((struct outer *)0)->in) *: "const", __typeof__(((struct outer *)0)->in) *: "plain")
static sigjmp_buf env;
static void bail(int v) { siglongjmp(env, v); }
int main(void)
{
    __attribute__((aligned(32))) unsigned char state[40];
    op f = twice; get g = same; struct outer o = { 1, { 7 } }; struct s *p = &o.in; const struct s *q = p;
    sigjmp_buf *bailout = &env;
    int r = sigsetjmp(*bailout, 0);
    if (r == 0) bail(5);
    printf("%d %d %d %d %d\\n", r, f(4), g(p)->a, apply(0, twice, 9), (int)(sizeof state));
    printf("%s %s\\n", OUTER(p), OUTER(q));
    return 0;
}
`);

// C99's hexadecimal floats through strtod, as Lua's POSIX build reads back every "%a" that
// string.format("%q") writes. PRISM's parsed "0x1.921fb54442d18p+1" as 1: parseInt stopped at the point.
C('strtod-hex-float', `
#include <stdio.h>
#include <stdlib.h>
int main(void)
{
    static const char *in[] = { "0x1.921fb54442d18p+1", "-0x1.4p+1", "0x.8", "0X1P-1074", "0x1p-1075",
        "0x1.8p-1075", "0x0.012688b70e62bp-1022", "0x1.fffffffffffff8p0", "0x1.00000000000008p0",
        "0x1.000000000000081p0", "0x1p1024", "0x1.7e43c8800759cp+996 tail", "0x10", "0xg" };
    double v[] = { 3.141592653589793, 0.1, -2.5, 1e-310, 1e300 };
    char b[64], *end;
    int i;
    for (i = 0; i < (int)(sizeof in / sizeof *in); i++) {
        double d = strtod(in[i], &end);
        printf("%-28s %a used=%d\\n", in[i], d, (int)(end - in[i]));
    }
    for (i = 0; i < 5; i++) {
        snprintf(b, sizeof b, "%a", v[i]);
        printf("%s %s\\n", b, strtod(b, 0) == v[i] ? "round-trips" : "DIFFERS");
    }
    return 0;
}
`);
// POSIX's _setjmp/_longjmp, which Lua's POSIX build throws its errors with (ldo.c LUAI_THROW).
C('posix-underscore-setjmp', `
#define _XOPEN_SOURCE 600
#include <stdio.h>
#include <setjmp.h>
static jmp_buf jb;
static void deep(int k) { if (k) deep(k - 1); else _longjmp(jb, 42); }
int main(void)
{
    volatile int n = 0;
    int r = _setjmp(jb);
    printf("r=%d n=%d\\n", r, n);
    if (n++ < 2) deep(3);
    return 0;
}
`);
C('mktime-normalises', `
#include <stdio.h>
#include <time.h>
int main(void)
{
    struct tm t = { 0 };
    t.tm_year = 97; t.tm_mon = 0; t.tm_mday = 32; t.tm_hour = 25; t.tm_min = 61;
    t.tm_wday = 99; t.tm_yday = 999; t.tm_isdst = 0;
    long s = (long)mktime(&t);
    printf("%ld %d-%d-%d %d:%d:%d wday=%d yday=%d\\n", s, t.tm_year, t.tm_mon, t.tm_mday,
           t.tm_hour, t.tm_min, t.tm_sec, t.tm_wday, t.tm_yday);
    return 0;
}
`);

// stat() fills the caller's struct stat and nothing past it. PRISM's filled 56 bytes of a 52-byte
// struct from the start; Chromium B.S.U.'s findFont lost its caller's `this` to the four extra.
C('stat-stays-in-its-struct', `
#include <stdio.h>
#include <sys/stat.h>
int main(void)
{
    struct { struct stat st; int canary; } x;
    FILE *f = fopen("stat-probe.txt", "w");
    fputs("twelve bytes", f);
    fclose(f);
    x.canary = 0x12345678;
    int r = stat("stat-probe.txt", &x.st);
    printf("%d size=%ld canary=%x\\n", r, (long)x.st.st_size, x.canary);
    return 0;
}
`);

C('enum-promotion', `
#include <stdio.h>
enum e { A, B };
enum n { M = -1, N };
int main(void)
{
    enum e x = A;
    enum n y = N;
    printf("%d %d %d %d\\n", x - 1 < 0, (x - 1) > 0, y - 1 < 0, (int)sizeof(x - 1));
    return 0;
}
`);

C('flexible-array-init', `
#include <stdio.h>
struct str { int n; char s[]; };
struct nums { int n; int v[]; };
static struct str a = { 3, "wx" };
static int between = 0x11223344;
static struct str b = { 4, { 'e', 'b', 'c' } };
static struct nums c = { 2, { 7, 8, 9, 10 } };
static struct nums empty = { .n = 40, .v = {} };
union both { struct str s; char pad[sizeof(struct str) + 8]; };
static union both u = { { 5, "12345678" } };
int main(void)
{
    printf("%d %c%c%d\\n", a.n, a.s[0], a.s[1], a.s[2]);
    printf("%x\\n", between);
    printf("%d %c%c%c\\n", b.n, b.s[0], b.s[1], b.s[2]);
    printf("%d %d %d %d %d\\n", c.n, c.v[0], c.v[1], c.v[2], c.v[3]);
    printf("%d\\n", empty.n);
    printf("%d %s\\n", u.s.n, u.s.s);
    printf("%d %d\\n", (int)sizeof(struct str), (int)sizeof(struct nums));
    return 0;
}
`);

// __builtin_classify_type: a constant naming the class of its argument's TYPE, whose value is never
// computed. The codes are gcc's, and this case is how they were established -- not from a header.
C('classify-type', `
#include <stdio.h>
struct S { int a; }; union U { int a; }; enum E { E1 };
static int calls = 0;
static int bump(void) { return ++calls; }
int fn(void);
int main(void)
{
    int i; char c; unsigned char uc; short sh; long l; long long ll; _Bool b;
    float f; double d; int *p; struct S s; union U u; enum E e; int arr[3]; char str[4];
    printf("%d %d %d %d %d %d %d\\n", __builtin_classify_type(i), __builtin_classify_type(c),
           __builtin_classify_type(uc), __builtin_classify_type(sh), __builtin_classify_type(l),
           __builtin_classify_type(ll), __builtin_classify_type(b));
    printf("%d %d %d\\n", __builtin_classify_type(f), __builtin_classify_type(d),
           __builtin_classify_type(p));
    printf("%d %d %d %d %d %d\\n", __builtin_classify_type(s), __builtin_classify_type(u),
           __builtin_classify_type(e), __builtin_classify_type(arr), __builtin_classify_type(str),
           __builtin_classify_type(fn));
    /* The argument is NOT evaluated. */
    printf("%d calls=%d\\n", __builtin_classify_type(bump()), calls);
    return 0;
}
`);

// __attribute__((alias)): a second NAME for an object that already exists, not a copy of it. The
// test is that a write through one is read back through the other.
C('symbol-alias', `
#include <stdio.h>
int a[4] = { 1, 2, 3, 4 };
extern int b[4] __attribute__((alias("a")));
static int counter = 7;
extern int shadow __attribute__((alias("counter")));
static int twice(int x) { return x * 2; }
int doubled(int x) __attribute__((alias("twice")));
int main(void)
{
    b[1] = 20;
    printf("%d %d %d\\n", a[1], b[1], (int)(&a[1] == &b[1]));
    shadow += 5;
    printf("%d %d\\n", counter, shadow);
    printf("%d %d\\n", doubled(21), twice(21));
    return 0;
}
`);

// Three small things the compiler provides rather than the program: the shift count's own type
// (a shift has no common type), __alignof__ of an expression, and __func__.
C('small-gnu', `
#include <stdio.h>
unsigned long long big = 0x95dd3d896f7422e2ULL;
struct wide { double d; };
int main(void)
{
    struct wide w; long long n = 3; int i = 1;
    /* The count is 64-bit and the value is not: no common type, C99 6.5.7p3. */
    printf("%u\\n", ((unsigned) big) >> n);
    printf("%llu\\n", big >> (unsigned char) 4);
    printf("%d\\n", i << (long long) 5);
    printf("%d %d %d\\n", (int)__alignof__(w), (int)__alignof__(w.d), (int)__alignof__(i));
    printf("%s %s\\n", __func__, __FUNCTION__);
    return 0;
}
`);

// setjmp/longjmp, in both spellings, with the thing that separates a correct resume from a
// plausible one: memory alloca'd BEFORE the setjmp is still alive after the longjmp.
C('setjmp-resume', `
#include <stdio.h>
#include <setjmp.h>
#include <string.h>
static jmp_buf env;
static void deeper(int n) { if (n) deeper(n - 1); else longjmp(env, 7); }
static void *bbuf[8];
static void jump_back(void) { __builtin_longjmp(bbuf, 1); }
int main(void)
{
    char *p = (char *) __builtin_alloca(24);
    strcpy(p, "before");
    int v = setjmp(env);
    if (v == 0) { printf("out %s\\n", p); deeper(3); printf("unreachable\\n"); }
    else printf("back %d %s\\n", v, p);
    {
        char *q = (char *) __builtin_alloca(16);
        strcpy(q, "second");
        if (__builtin_setjmp(bbuf) == 0) jump_back();
        else printf("builtin %s %s\\n", q, p);
    }
    return 0;
}
`);

// A compound literal is a POSTFIX expression, so it can be indexed and its members read straight
// off it -- and an array one states its extent by listing it. Next to it: an aggregate member
// initialised from a single expression, which is a copy and not a store.
C('compound-literal-postfix', `
#include <stdio.h>
typedef struct { short v; } W;
struct node { W a; W b; int t; };
struct pt { int x, y; };
int main(void)
{
    int i = 1;
    int *p = &(int []){10, 20, 30}[i];
    printf("%d %d\\n", *p, (int)sizeof((int []){10, 20, 30}));
    printf("%d %d\\n", (struct pt){4, 5}.y, (int []){7, 8, 9}[2]);
    { struct node m = { .a = (W){5}, .b = (W){6}, .t = 7 };
      W copy = m.a;
      struct node n2 = { .a = copy, .b = m.b, .t = m.t + 1 };
      printf("%d %d %d %d\\n", m.a.v, n2.a.v, n2.b.v, n2.t); }
    { int a = 0; int *q = &(int []){0, 1, 2}[++a]; printf("%d %d\\n", a, *q); }
    return 0;
}
`);

// Brace elision in a LOCAL initialiser: an aggregate member with no braces of its own takes as many
// items as it needs from the enclosing list. The static path had it; the dynamic one handed the
// member a single scalar and asked for a struct-sized store.
C('brace-elision-local', `
#include <stdio.h>
struct s { int f[4]; };
struct pt { int x, y; };
struct mix { char tag; struct pt p; int rest[3]; };
union one { int v; };
static int use(struct s v, int extra) { return v.f[3] + extra; }
int main(void)
{
    struct s a = { 1, 2, 3, 4 };
    struct pt row[2] = { 1, 2, 3, 4 };
    struct mix m = { 'z', 5, 6, 7, 8, 9 };
    struct { int c; union one u; } d = { .u = 3 };
    struct { int c; union one u; } e = { 1, 4 };
    /* A value that IS an aggregate is a copy, not a source of items for the member's first field. */
    struct pt inner = { 11, 12 };
    struct { int tag; struct pt p; } outer = { 3, inner };
    printf("%d %d %d %d\\n", a.f[0], a.f[3], use(a, 700), (int)sizeof a);
    printf("%d %d %d %d\\n", row[0].x, row[0].y, row[1].x, row[1].y);
    printf("%c %d %d %d %d %d\\n", m.tag, m.p.x, m.p.y, m.rest[0], m.rest[1], m.rest[2]);
    printf("%d %d %d %d\\n", d.c, d.u.v, e.c, e.u.v);
    printf("%d %d %d\\n", outer.tag, outer.p.x, outer.p.y);
    return 0;
}
`);

// GNU/C99 complex arithmetic. A complex value is a two-member record here, so what is tested is the
// arithmetic: the halves, the conversions each way, and division, which follows libgcc's Smith
// method rather than the naive formula.
C('complex', `
#include <stdio.h>
static _Complex double twice(_Complex double z) { return z * 2.0; }
static _Complex double gd = 1.0 + 2.0i;
static _Complex float gf = 3.0f + 4.0fi;
static struct { int tag; _Complex double z; } gs = { 7, 1.5 - 2.5i };
int main(void)
{
    _Complex double z = 3.0 + 4.0i, w;
    printf("%d %d %d\\n", (int)sizeof(_Complex float), (int)sizeof(_Complex double),
           (int)sizeof(_Complex int));
    printf("%.2f %.2f\\n", __real__ z, __imag__ z);
    w = z * z;      printf("%.2f %.2f\\n", __real__ w, __imag__ w);
    w = z + 1.0;    printf("%.2f %.2f\\n", __real__ w, __imag__ w);
    w = z - 2.0i;   printf("%.2f %.2f\\n", __real__ w, __imag__ w);
    w = z / (1.0 + 1.0i); printf("%.4f %.4f\\n", __real__ w, __imag__ w);
    w = z / 1e300;  printf("%.4e %.4e\\n", __real__ w, __imag__ w);
    w = -z;         printf("%.2f %.2f\\n", __real__ w, __imag__ w);
    w = ~z;         printf("%.2f %.2f\\n", __real__ w, __imag__ w);
    w = twice(z);   printf("%.2f %.2f\\n", __real__ w, __imag__ w);
    w = z; w += 1.0 + 1.0i; printf("%.2f %.2f\\n", __real__ w, __imag__ w);
    __real__ w = 9.0; __imag__ w = -9.0; printf("%.2f %.2f\\n", __real__ w, __imag__ w);
    printf("%d %d %d\\n", z == 3.0 + 4.0i, z == 3.0, z != 0.0);
    printf("%.2f %.2f\\n", (double) z, (double) __builtin_cimag(z));
    { _Complex double c = 5.0; printf("%.2f %.2f\\n", __real__ c, __imag__ c); }
    { _Complex float f = gf * gf; printf("%.2f %.2f\\n", (double)__real__ f, (double)__imag__ f); }
    { _Complex int n = 3 + 4i; n = n * n; printf("%d %d\\n", (int)__real__ n, (int)__imag__ n); }
    { _Complex double cj = __builtin_conj(z); printf("%.2f %.2f\\n", __real__ cj, __imag__ cj); }
    printf("%.2f %.2f %d %.2f %.2f\\n", __real__ gd, __imag__ gd, gs.tag, __real__ gs.z, __imag__ gs.z);
    printf("%d\\n", z ? 1 : 0);
    return 0;
}
`);

// A `switch` whose discriminant does not fit in 32 bits, and a GNU case RANGE too wide to spell out
// one label at a time.
C('switch-wide', `
#include <stdio.h>
static int f(unsigned long long v)
{
    switch (v) {
    case 0x100000000ULL: return 1;
    case 2: return 2;
    case 1000000000000000000ULL ... 9999999999999999999ULL: return 19;
    default: return 3;
    }
}
static int g(int c)
{
    switch (c) { case 'a' ... 'z': return 1; case '0' ... '9': return 2; default: return 0; }
}
int main(void)
{
    printf("%d %d %d %d\\n", f(0x100000000ULL), f(2), f(1000000000000000001ULL), f(7));
    printf("%d %d %d\\n", g('q'), g('4'), g('!'));
    return 0;
}
`);

// __attribute__((mode(M))): the machine mode gives the WIDTH and the written type gives only the
// signedness, which is the trap -- `unsigned int` with mode(QI) is an unsigned char, not an int.
C('attribute-mode', `
#include <stdio.h>
typedef unsigned int u8 __attribute__((mode(QI)));
typedef signed int s8 __attribute__((mode(QI)));
typedef unsigned int u16 __attribute__((mode(HI)));
typedef int s32 __attribute__((mode(SI)));
typedef int s64 __attribute__((mode(DI)));
typedef int word_t __attribute__((mode(word)));
typedef float f64 __attribute__((mode(DF)));
struct packed { char c; s64 big; };
int main(void)
{
    u8 a = 250; s8 b = -3; u16 c = 70000; s64 d = 1; f64 e = 0.5;
    printf("%d %d %d %d %d %d %d\\n", (int)sizeof(u8), (int)sizeof(s8), (int)sizeof(u16),
           (int)sizeof(s32), (int)sizeof(s64), (int)sizeof(word_t), (int)sizeof(f64));
    a += 10; b -= 200;
    printf("%d %d %u %lld %.2f\\n", (int)a, (int)b, (unsigned)c, (long long)(d << 40), (double)e);
    printf("%d %d\\n", (int)sizeof(struct packed), (int)__builtin_offsetof(struct packed, big));
    { int x __attribute__((mode(QI))) = 300; printf("%d\\n", x); }
    return 0;
}
`);

// A compound literal at FILE SCOPE has static storage duration, so its address is an address
// constant -- and the same literal named twice is one object, not two.
C('static-compound-literal', `
#include <stdio.h>
struct S { int a, b; };
struct S *p = &(struct S){ 1, 2 };
struct S *q = &(struct S){ 3, 4 };
int *r = (int []){ 10, 20, 30 };
struct outer { struct S *s; int tag; };
struct outer o = { &(struct S){ 5, 6 }, 7 };
int main(void)
{
    printf("%d %d %d %d\\n", p->a, p->b, q->a, q->b);
    printf("%d %d %d\\n", r[0], r[1], r[2]);
    printf("%d %d %d\\n", o.s->a, o.s->b, o.tag);
    p->a = 99;
    printf("%d %d\\n", p->a, q->a);
    return 0;
}
`);

// GNU array RANGE designators, `[1 ... 5] = v`, static and local, overlapping and with a
// non-constant value -- each element gets the VALUE, not the expression.
C('range-designator', `
#include <stdio.h>
int a[12] = { [1 ... 5] = 9, [6 ... 10] = 4, [4 ... 7] = 3 };
struct P { int x, y; };
struct P ps[4] = { [0 ... 2] = { 1, 2 } };
char s[6] = { [0 ... 4] = 'x' };
static int calls;
static int next(void) { return ++calls; }
int main(void)
{
    int i, e = 7;
    int b[8] = { [2 ... 5] = e + 1 };
    int c[6] = { [0 ... 3] = next() };
    for (i = 0; i < 12; i++) printf("%d", a[i]); printf("\\n");
    for (i = 0; i < 8; i++) printf("%d", b[i]); printf("\\n");
    for (i = 0; i < 4; i++) printf("%d%d ", ps[i].x, ps[i].y); printf("\\n");
    for (i = 0; i < 6; i++) printf("%d,", c[i]); printf(" calls=%d\\n", calls);
    printf("%s|\\n", s);
    return 0;
}
`);

// The ADDRESS of a library function, called only through the pointer. The variadic case needs an
// adapter: an indirect call packs the tail into the va buffer, where a direct call would have handed
// the runtime a plain list.
C('library-function-address', `
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
static int (*gp)(const char *) = &puts;
static int (*gfp)(FILE *, const char *, ...) = &fprintf;
static void *(*gmem)(void *, const void *, size_t) = &memcpy;
int main(void)
{
    char buf[8];
    int (*local)(const char *, ...) = printf;
    size_t (*len)(const char *) = strlen;
    gp("through a pointer");
    gfp(stdout, "%d %s\\n", 42, "args");
    local("%s %d\\n", "direct", 7);
    gmem(buf, "abcdef", 7);
    printf("%s %d\\n", buf, (int)len(buf));
    printf("%d %d\\n", gp == &puts, (int)(gfp != 0));
    return 0;
}
`);

// GNU statement expressions, `({ ... })`. Emitted as an arrow function called on the spot, so the
// body runs exactly where it is written -- inside a loop condition, inside an untaken branch of a
// `?:` -- rather than being hoisted ahead of the statement.
C('stmt-expressions', `
#include <stdio.h>
#define MAX(a,b) ({ int _a = (a), _b = (b); _a > _b ? _a : _b; })
struct pair { int x, y; };
static int calls = 0;
static int bump(void) { calls++; return calls; }
int main(void)
{
    int i = 3, n = 0;
    printf("%d\\n", MAX(2 + 2, 5));
    /* In a loop condition: once per iteration, not once. */
    while ( ({ i--; }) ) n++;
    printf("%d %d\\n", i, n);
    /* In the untaken arm of a conditional: must not run at all. */
    printf("%d\\n", 1 ? 7 : ({ bump(); 9; }));
    printf("calls=%d\\n", calls);
    /* A struct value, and a member read straight off it. */
    printf("%d\\n", ({ struct pair p; p.x = 4; p.y = 6; p; }).y);
    /* Its own loop and switch inside, whose break belongs to them. */
    printf("%d\\n", ({ int s = 0, k; for (k = 0; k < 4; k++) { if (k == 3) break; s += k; }
                       switch (s) { case 3: s = 30; break; default: s = -1; } s; }));
    /* Void: the last statement is not an expression. */
    ({ int unused = 1; (void)unused; });
    return 0;
}
`);

// GNU nested functions. They become sibling JS functions taking the enclosing FRAME as a hidden
// first parameter -- not JavaScript closures, which would capture the emitted variables when what a
// nested C function needs is the frame. Every name one mentions is therefore pinned to a slot.
C('nested-functions', `
#include <stdio.h>
static int apply(int (*fn)(int), int x) { return fn(x); }
static int outer(int base)
{
    int total = 0;
    int add(int x) { return x + base; }        /* reads the enclosing frame */
    void bump(int by) { total += by; }         /* WRITES it */
    bump(add(5));
    bump(add(1));
    return total;
}
static int counted(void)
{
    int n = 0;
    void tick(void) { n++; }
    int i;
    for (i = 0; i < 4; i++) tick();
    return n;
}
static int recursive(int n)
{
    int depth = 0;
    int go(int k) { depth++; return k <= 1 ? 1 : k * go(k - 1); }
    { int r = go(n); return r * 100 + depth; }
}
int main(void)
{
    printf("%d\\n", outer(10));
    printf("%d\\n", counted());
    printf("%d\\n", recursive(5));
    /* An aligned local, whose address the nested function also takes. */
    { typedef int aligned __attribute__((aligned));
      aligned jj; void set(void) { jj = 7; } set();
      printf("%d %d\\n", jj, (int)(((long)&jj) & 15)); }
    return 0;
}
`);

// An inline asm whose TEMPLATE IS EMPTY emits no instructions, so everything it does is in its
// constraints. A digit constraint on an input names the output it shares a register with, and with
// nothing in between the output ends up holding the input. gcc has twenty of these; they exist to
// defeat the optimiser, and the value carried through the tie is their whole observable effect.
C('empty-asm', `
#include <stdio.h>
static int calls;
static int slot;
static int *bump(void) { calls++; return &slot; }
static int low(long long x) { int i; __asm__("" : "=r"(i) : "0"(x)); return i; }
int main(void)
{
    int a = 7, b = 0;
    asm ("" : "=r"(b) : "0"(a));
    printf("tie: %d\\n", b);
    printf("truncated: %d\\n", low(-2147483647LL));
    printf("wide: %d\\n", low(0x1234567800000009LL));

    /* A read-write output evaluates its lvalue ONCE, side effects and all. */
    slot = 5;
    asm ("" : "+r"(*bump()));
    printf("calls=%d slot=%d\\n", calls, slot);

    /* Two ties at once, and an untied output keeps what it had. */
    { int p = 1, q = 2, r = 30, s = 40;
      asm ("" : "=r"(r), "=r"(s) : "0"(p), "1"(q));
      printf("%d %d\\n", r, s); }

    /* No outputs at all: the inputs are still evaluated. */
    asm ("" : : "r"(bump()));
    printf("calls=%d\\n", calls);
    return 0;
}
`);

// __typeof__ of a comma expression is its right operand's type: the C++ lowering reads a pointer
// once into a local that way, `__typeof__((t = new_object(), t)) u = ...`, and it was an int.
C('typeof-comma', `
#include <stdio.h>
struct S { int a, b; };
static int n;
int main(void) {
  struct S s = { 1, 2 }, *t;
  __typeof__((n = 1, &s)) p = &s;
  __typeof__((t = &s)) q = &s;
  printf("%d %d %d\\n", p->b, q->a, (int)sizeof(__typeof__((n, s))));
  return 0;
}
`);

// The address of a block-scope static is an address constant (saga's puzzle.cpp: `static const
// char *hintPtr = hintBuf;`), and a static local shadowing a global is the one meant.
C('static-local-address', `
#include <stdio.h>
#include <string.h>
static int shadow = 5;
static const char *hint(int k) {
    static char hintBuf[64];
    static const char *hintPtr = hintBuf;
    static char *mid = hintBuf + 3;
    sprintf(hintBuf, "piece %d", k);
    return k ? hintPtr : mid;
}
int main(void) {
    char x[16];
    const char *b;
    static int shadow = 7;
    static int *ps = &shadow;
    strcpy(x, hint(1));
    b = hint(0);
    printf("%s|%s %d\\n", x, b, *ps);
    return 0;
}
`);

// dirent.h's d_type, which ScummVM 0.10.0's posix-fs.cpp reads: the DT_ values are glibc's, and the
// type of an entry is one a reader may be given -- DT_UNKNOWN here, which sends it to stat(), or the
// real one there.
C('dirent-type', `
#include <stdio.h>
#include <string.h>
#include <dirent.h>
int main(void)
{
    FILE *w = fopen("dirent-gate.tmp", "w");
    fputs("x", w);
    fclose(w);
    printf("%d %d %d %d %d\\n", DT_UNKNOWN, DT_DIR, DT_REG, DT_LNK, DT_SOCK);
    DIR *d = opendir(".");
    struct dirent *e;
    int seen = 0;
    while (d && (e = readdir(d)) != NULL)
        if (strcmp(e->d_name, "dirent-gate.tmp") == 0) { seen = 1; printf("type %s\\n", e->d_type == DT_UNKNOWN || e->d_type == DT_REG ? "given" : "wrong"); }
    if (d) closedir(d);
    printf("seen %d\\n", seen);
    remove("dirent-gate.tmp");
    return 0;
}
`);

// modff, which mt32's partial.cpp calls: the float halves, signs kept (-0.0 for -0.5's integer part).
C('modff', `
#include <stdio.h>
#include <math.h>
int main(void)
{
    float xs[] = { 3.75f, -2.25f, -0.5f, 0.0f, 8388607.5f, 1e30f };
    int i;
    for (i = 0; i < 6; i++) {
        float ip = 99.0f, fr = modff(xs[i], &ip);
        printf("%.9g %.9g %d\\n", fr, ip, signbit(ip) != 0);
    }
    return 0;
}
`);

// %a and %A, C99's hexadecimal floats, which gate-glu prints its results with: zero and -0, a
// subnormal, precisions that round half to even and carry into the leading digit, inf and nan, and
// the flags that pad and sign.
C('printf-hexfloat', `
#include <stdio.h>
int main(void)
{
    double xs[] = { 1.0, -0.6875, 0.1, 0.0, -0.0, 1.5, 2.5, 1e300, 4.9406564584124654e-324, 2.2250738585072014e-308, 1.0 / 3.0 };
    double inf = 1e308 * 10, nan = inf - inf;
    int i;
    for (i = 0; i < 11; i++)
        printf("%a|%A|%.0a|%.1a|%.3a|%.20a|%+a|% a|%20a|%-20a|%#.0a\\n", xs[i], xs[i], xs[i], xs[i], xs[i], xs[i], xs[i], xs[i], xs[i], xs[i], xs[i]);
    printf("%a %A %8a|%-8a|\\n", inf, -inf, inf, inf);
    return 0;
}
`);

// The parts of a stream that say NO. Every one of these was silently permissive, and each is what a
// program checks when it wants to know whether something worked: gcc's suite never asks, and Lua's
// files.lua asks about all of them.
//
// The RETURN VALUES are asserted and the error INDICATOR is not: C leaves it unspecified whether a
// wrong-direction operation sets it, and glibc does not. Reads are one per statement, because
// argument evaluation order is unspecified and three getc calls in one printf come out backwards.
C('stream-refusals', `
#include <stdio.h>
int main(void)
{
    const char *f = "refusals-gate.tmp";
    FILE *w = fopen(f, "w");
    fputs("ab", w);
    printf("read from a write stream: %d\\n", fgetc(w));
    fclose(w);

    FILE *r = fopen(f, "r");
    printf("write to a read stream: %d\\n", (int)fwrite("z", 1, 1, r));
    clearerr(r);
    { int a = fgetc(r); int b = fgetc(r); int c = fgetc(r);
      printf("%d %d %d eof=%d\\n", a, b, c, feof(r) != 0); }
    { int c = fgetc(r); int u = ungetc(c, r); int e = feof(r) != 0; int n = fgetc(r);
      printf("ungetc(EOF)=%d eof still %d, next=%d\\n", u, e, n); }
    fclose(r);

    /* r+ opens for UPDATE and must not truncate. */
    FILE *u = fopen(f, "r+");
    { char b[4] = {0}; fread(b, 1, 2, u); printf("r+ kept [%s]\\n", b); }
    fclose(u);

    /* A file cannot be created in a directory that does not exist. */
    printf("no such dir: %d\\n", fopen("/a/b/c/d", "w") == 0);
    remove(f);
    return 0;
}
`);

// Variable-length arrays, for LOCALS. The storage is alloca'd, which puts it on the same shadow
// stack as the frame and therefore releases it at return -- exactly a VLA's lifetime.
C('vla', `
#include <stdio.h>
static int sum(int n, int *a) { int i, s = 0; for (i = 0; i < n; i++) s += a[i]; return s; }
static int f(int n)
{
    int a[n], i;
    for (i = 0; i < n; i++) a[i] = i * i;
    return sum(n, a) + a[n - 1];
}
static int nested(int n)
{
    int total = 0, k;
    for (k = 1; k <= n; k++) { int row[k]; int i;
        for (i = 0; i < k; i++) row[i] = k;
        total += sum(k, row); }
    return total;
}
int main(void)
{
    int n = 5, i;
    double x[n];
    for (i = 0; i < n; i++) x[i] = i / 2.0;
    printf("%d %d %d\\n", f(3), f(5), f(1));
    printf("%.1f %.1f\\n", x[0], x[4]);
    { char buf[n * 2]; for (i = 0; i < n * 2; i++) buf[i] = 'a' + i; buf[n * 2 - 1] = 0;
      printf("%s\\n", buf); }
    printf("%d\\n", nested(4));
    { int *p; int a[n]; p = a; p[2] = 7; printf("%d\\n", a[2]); }
    /*
     * DEALLOCATION. A VLA whose declaration runs again -- around a loop, or back to a label -- gives
     * its storage back, so a hundred thousand of them occupy the room of one. What is comparable
     * with the reference build is not the address but whether it MOVES.
     */
    { int moved = 0, k; void *first = 0;
      for (k = 0; k < 100000; k++) { int a[k % 500 + 1]; a[0] = k;
        if (!first) first = a; else if ((void *)a != first) moved = 1; }
      printf("loop moved=%d\\n", moved); }
    { int moved = 0, k = 0; void *first = 0;
     again:
      { int a[k % 500 + 1]; a[0] = k;
        if (!first) first = a; else if ((void *)a != first) moved = 1; }
      { int b[7]; b[0] = k; if (b[0] != k) moved = 1; }
      if (++k < 100000) goto again;
      printf("goto moved=%d\\n", moved); }
    return 0;
}
`);

// Three GNU spellings gcc accepts and the corpus uses: an attribute on a PARAMETER, `__asm` and
// `__attribute` without the trailing underscores, and the pre-C99 designator `field: value`.
C('gnu-spellings', `
#include <stdio.h>
struct S { int a, b, c; };
static struct S g = { b: 2, a: 1, c: 3 };
int __attribute ((unused)) unused_marker;
static int f(int x __attribute__((unused)), int y __attribute((unused)), int z)
{
    __asm ("");            /* an empty template is a barrier and emits nothing */
    return z;
}
int main(void)
{
    struct S l = { c: 30, a: 10 };
    printf("%d %d %d\\n", g.a, g.b, g.c);
    printf("%d %d %d\\n", l.a, l.b, l.c);
    printf("%d\\n", f(1, 2, 3));
    { typedef __builtin_va_list my_va; my_va *p = 0; printf("%d\\n", (int)(p == 0)); }
    return 0;
}
`);

// Bitfields whose declared type is 64-bit. The width is what decides the PROMOTION -- int if int
// can hold every value, else unsigned int -- and the declared type is what decides the storage. Six
// torture programs failed on the first with "Cannot mix BigInt and other types", which is what a
// read that returns a BigInt does when the type says int.
C('bitfield-64', `
#include <stdio.h>
struct A { unsigned long long a:8, b:32; };
struct B { unsigned long long l1:24, l2:8; long long s:20; };
int main(void)
{
    struct A x; struct B b;
    /* Every one CAST: a narrow field promotes to int, so passing it bare to %llu misaligns the
       varargs -- which is a property of the promotion working, not a bug. */
    x.a = 12; x.b = 0xcdef1234;
    printf("%llu %llu\\n", (unsigned long long)x.a, (unsigned long long)x.b);
    b.l1 = 0xdeadbe; b.l2 = 0xef; b.s = -12345;
    printf("%llx %llx %lld\\n", (unsigned long long)b.l1, (unsigned long long)b.l2,
           (long long)b.s);
    b.l2 += 1; b.s -= 1; x.b += 1;
    printf("%llx %lld %llu\\n", (unsigned long long)b.l2, (long long)b.s,
           (unsigned long long)x.b);
    /* The promotion: a narrow field is an int, so this arithmetic is int arithmetic. */
    printf("%d %d\\n", (int)(x.a * 2), (int)sizeof(x.a + 0));
    { struct A y = { 200, 4000000000U };
      printf("%llu %llu\\n", (unsigned long long)y.a, (unsigned long long)y.b); }
    return 0;
}
`);

// The overflow builtins, which are TYPE-GENERIC: the width and signedness come from the third
// argument's pointee, not from the call. Both halves are checked -- the return value AND the stored
// result, which is wrapped to the destination type whether or not it overflowed.
//
// The result is taken into a variable BEFORE printing it. Putting the call and the destination in
// one printf reads the destination at an unspecified moment: gcc evaluates its arguments right to
// left and printed the value from before the call.
C('overflow-builtins', `
#include <stdio.h>
#define SHOW(fmt, call, var) do { int r_ = (call); printf("%d " fmt "\\n", r_, var); } while (0)
int main(void)
{
    int i; unsigned u; long long l; unsigned long long ul; unsigned char c; short s;
    SHOW("%d",   __builtin_add_overflow(2147483647, 1, &i), i);
    SHOW("%d",   __builtin_add_overflow(1, 2, &i), i);
    SHOW("%u",   __builtin_sub_overflow(0u, 1u, &u), u);
    SHOW("%d",   __builtin_mul_overflow(65536, 65536, &i), i);
    SHOW("%lld", __builtin_mul_overflow(4000000000LL, 4000000000LL, &l), l);
    SHOW("%llu", __builtin_mul_overflow(4000000000ULL, 4ULL, &ul), ul);
    SHOW("%d",   __builtin_add_overflow(200, 100, &c), c);
    SHOW("%d",   __builtin_sub_overflow(-32768, 1, &s), s);
    SHOW("%lld", __builtin_add_overflow(9223372036854775807LL, 1LL, &l), l);
    SHOW("%d",   __builtin_sadd_overflow(1, 2, &i), i);
    /* The destination is one of the OPERANDS, and each operand keeps its own signedness: gcc's
       pr85095.c is this, and 0xffffffffu read as -1 reports no overflow at all. */
    { unsigned int a = 0xffffffffu; unsigned int r = __builtin_add_overflow(a, 1u, &a);
      printf("%u %u\\n", r, a); }
    { unsigned long a = 0xfffffffful; unsigned long r = __builtin_add_overflow(a, 1ul, &a);
      printf("%lu %lu\\n", r, a); }
    return 0;
}
`);

// freopen on an ORDINARY stream, plus the file round trip underneath it.
//
// The other half -- freopen redirecting STDOUT, and the discovery that printf, puts and putchar
// wrote straight to the host console instead of through the stream -- is checked by gcc's own
// printf-2.c and user-printf.c, which is the better oracle for it anyway. It cannot be checked here:
// this gate compares stdout, and PRISM's stderr lands in the same buffer while gcc's does not, so a
// program that reports its findings on stderr is not comparable.
C('freopen', `
#include <stdio.h>
int main(void)
{
    const char *a = "freopen-gate-a.tmp", *b = "freopen-gate-b.tmp";
    FILE *f = fopen(a, "w");
    if (!f) { perror("fopen a"); return 1; }
    fputs("first\\n", f);

    /* Reopen the SAME FILE* on another file: the old one is closed, the token is reused. */
    f = freopen(b, "w", f);
    if (!f) { perror("freopen b"); return 1; }
    fprintf(f, "second %d\\n", 2);
    fclose(f);

    { char line[64]; FILE *g = fopen(a, "r");
      printf("a: %s", g && fgets(line, sizeof line, g) ? line : "(nothing)\\n");
      if (g) fclose(g); }
    { char line[64]; FILE *g = fopen(b, "r");
      printf("b: %s", g && fgets(line, sizeof line, g) ? line : "(nothing)\\n");
      if (g) fclose(g); }
    remove(a); remove(b);
    printf("gone: %d %d\\n", fopen(a, "r") == 0, fopen(b, "r") == 0);
    return 0;
}
`);

// printf's LENGTH MODIFIERS. `h` and `hh` do not change how the argument arrives -- promotion has
// already made it an int -- they change what the conversion prints (C99 7.19.6.1p7). gcc's
// pr78622.c checks it, and was passing only because __builtin_snprintf was missing: a refusal was
// hiding a wrong answer, which is the transition worth watching for.
C('printf-length-modifiers', `
#include <stdio.h>
int main(void)
{
    printf("[%hhd][%hhd][%hhu][%hd][%hu][%hhx][%hho]\\n",
           4104, -1, 300, 70000, 70000, 300, 300);
    printf("[%ld][%lu][%lld][%llu][%jd]\\n",
           123456789L, 4000000000UL, -1LL, 18446744073709551615ULL, (long long)-7);
    { char b[8]; int n = snprintf(b, sizeof b, "%hhd", 4104); printf("[%s][%d]\\n", b, n); }
    return 0;
}
`);

// The __builtin_ family gcc's torture suite reaches for. Most are aliases; the bit-counting and
// classification ones are real functions, and each has an edge the obvious implementation misses --
// ffs of zero, signbit of NEGATIVE zero, mempcpy returning the END of the copy.
C('builtins', `
#include <stdio.h>
int main(void)
{
    printf("%d %d %d %d %d\\n", __builtin_ffs(0), __builtin_ffs(1), __builtin_ffs(6),
           __builtin_ffs(0x80000000), __builtin_ffs(-1));
    printf("%d %d %d %d\\n", __builtin_clz(1u), __builtin_clz(0xffffffffu),
           __builtin_ctz(8u), __builtin_ctz(0x80000000u));
    printf("%d %d %d\\n", __builtin_popcount(0xf0f0u), __builtin_parity(7u), __builtin_parity(3u));
    printf("%x %x\\n", __builtin_bswap16(0x1234), __builtin_bswap32(0x11223344u));
    printf("%llx\\n", (unsigned long long)__builtin_bswap64(0x0123456789abcdefULL));
    printf("%d %d %d %d\\n", __builtin_signbit(-0.0), __builtin_signbit(1.0),
           __builtin_isinf(1.0/0.0), __builtin_isnan(0.0/0.0));
    printf("%f %f\\n", __builtin_copysign(3.0, -1.0), __builtin_copysign(-3.0, 1.0));
    { char a[8] = "abc", b[8]; char *e = (char *)__builtin_mempcpy(b, a, 4);
      printf("%s %d\\n", b, (int)(e - b)); }
    { char b[8]; char *e = __builtin_stpcpy(b, "hello"); printf("%s %d\\n", b, (int)(e - b)); }
    { char b[8]; __builtin_strncpy(b, "xy", 3); printf("%s %s\\n", b, __builtin_strchr(b, 'y')); }
    return 0;
}
`);

// Bitfields in a brace initialiser, which is where a "two fields at one offset means an anonymous
// union" rule quietly eats them: consecutive bitfields all report the offset of their storage unit.
// gcc's bf-sign-1.c and 20000113-1.c are this, and they fail as WRONG ANSWERS rather than refusals.
C('bitfield-init', `
#include <stdio.h>
struct S { signed int s:3; unsigned int u:3; int i:3; };
struct X { unsigned x1:1, x2:2, x3:3; };
struct M { int before; unsigned a:5, b:5, c:5; int after; };
static struct X g = { 1, 2, 3 };
int main(void)
{
    struct S x = { -1, -1, -1 };
    struct X d = { 1, 2, 3 };
    struct M m = { 11, 3, 5, 7, 22 };
    struct X *c = &d;
    printf("%d %u %d\\n", x.s, x.u, x.i);
    printf("%u %u %u | %u %u %u\\n", d.x1, d.x2, d.x3, g.x1, g.x2, g.x3);
    printf("%d %u %u %u %d\\n", m.before, m.a, m.b, m.c, m.after);
    c->x3 += (d.x2 - d.x1) * c->x2;
    printf("%u\\n", c->x3);
    return 0;
}
`);

// Shadowing, and shadowing in a function that has to be FLATTENED.
//
// The emitter keeps one map of locals per function and named its JS variables after the C ones, so
// two `i`s in sibling blocks shared a variable and a struct shadowed by a `char[2]` broke every use
// of the struct after that block. The `goto` is not decoration: it forces the control-flow
// flattening pass, which hoists every declaration to function scope and is where the sharing bites.
C('shadowed-locals', `
#include <stdio.h>
struct W { int n; char *p; };
static int flat(int k)
{
    int total = 0;
    struct W w;
    w.n = 10; w.p = "outer";
    if (k > 2) goto late;
    { int i; for (i = 0; i < 3; i++) total += i; }
    { char i = 'A'; total += i; }
    { static int i = 100; i++; total += i; }
    {
        char w[2];
        w[0] = 'z'; w[1] = 0;
        total += w[0];
    }
late:
    { static int i = 200; i++; total += i; }
    total += w.n + (int)w.p[0];
    { int i; for (i = 0; i < 2; i++) total += i * 1000; }
    return total;
}
int main(void)
{
    /* One call per statement: these have side effects and argument evaluation order is unspecified. */
    int a = flat(0), b = flat(0), c = flat(5), d = flat(5);
    printf("%d %d %d %d\\n", a, b, c, d);
    return 0;
}
`);

// Designated initialisers that go MORE THAN ONE LEVEL DEEP, and bitfields among them. PuTTY's
// conf_key_info writes `.default_value.ival = x` into a struct whose union member is anonymous, and
// c-testsuite has no case of that shape -- which is how a first fix here could write every
// designated bitfield as zero and still pass 205/219.
C('designator-chain', `
#include <stdio.h>
struct S {
    int subkey, vtype;
    union { int i; const char *s; } dv;
    int save_custom : 1;
    int not_saved : 1;
    int arr[3];
    const char *kw;
};
static const struct S t[] = {
    { .vtype = 11, .dv.i = 42, .kw = "a" },
    { .subkey = 3, .dv.i = 5, .not_saved = 1, .kw = "b" },
    { .vtype = 7, .not_saved = 1, .dv.i = -1, .arr[1] = 9 },
    { 9, 8, { .i = 4 }, 1, 0, { 1, 2, 3 }, "d" },
};
int main(void)
{
    int i;
    for (i = 0; i < 4; i++)
        printf("%d %d | %d | %d %d | %d %d %d | %s\\n", t[i].subkey, t[i].vtype, t[i].dv.i,
               t[i].save_custom, t[i].not_saved, t[i].arr[0], t[i].arr[1], t[i].arr[2],
               t[i].kw ? t[i].kw : "-");
    {
        struct S local = { .vtype = 2, .dv.i = 3, .not_saved = 1, .arr[2] = 6, .kw = "local" };
        printf("%d %d | %d | %d %d | %d %d %d | %s\\n", local.subkey, local.vtype, local.dv.i,
               local.save_custom, local.not_saved, local.arr[0], local.arr[1], local.arr[2],
               local.kw);
    }
    return 0;
}
`);

// Zero fill on the integer conversions. Both halves of this were wrong and neither was visible in
// anything the corpus prints: `%04X` of a value with an a-f digit lost its fill because the inf/nan
// check tested EVERY conversion for a letter, and `#` put the zeros before the 0x instead of after.
C('printf-zero-fill', `
#include <stdio.h>
int main(void)
{
    unsigned v[] = { 0x68, 0x6C, 0xA2, 0x24, 0x72, 0xABCDEF, 0 };
    int i;
    for (i = 0; i < 7; i++) printf("%04X|%04x|%#010x|%#012o|%08d\\n", v[i], v[i], v[i], v[i], v[i]);
    printf("%08.2f|%08f|%+#014.0f|%-8.3f|\\n", 1.0/0.0, -1.0/0.0, 100.0, 2.5);
    printf("%.u|%.0d|%#o|%#x|\\n", 0u, 0, 0, 0);
    return 0;
}
`);

C('hello', `
#include <stdio.h>
int main(void) { printf("hello, world\\n"); return 0; }
`);

C('exit-status', `
int main(void) { return 42; }
`);

C('arithmetic', `
#include <stdio.h>
int main(void) {
  int a = 17, b = 5;
  printf("%d %d %d %d %d\\n", a+b, a-b, a*b, a/b, a%b);
  printf("%d %d %d\\n", -a/b, -a%b, a/-b);
  printf("%d %d %d %d\\n", a&b, a|b, a^b, ~a);
  printf("%d %d\\n", a<<3, a>>2);
  printf("%d %d %d\\n", -1>>1, (int)((unsigned)-1>>1), 1<<31);
  return 0;
}
`);

C('unsigned-wrap', `
#include <stdio.h>
int main(void) {
  unsigned u = 0;
  u = u - 1;
  printf("%u %x\\n", u, u);
  printf("%u %u\\n", u/3, u%3);
  printf("%d\\n", (int)u);
  unsigned char c = 250;
  c = c + 10;
  printf("%d\\n", c);
  short s = 32767;
  s = s + 1;
  printf("%d\\n", s);
  return 0;
}
`);

/*
 * File-scope statics kept in JavaScript variables (src/backend/promote.js) next to the ones that must
 * stay in memory: an addressed static, a struct copied whole, a const read through a pointer. Narrow
 * types must still wrap, a block-scope `extern` and a nested function must reach the same variable,
 * and a longjmp must not restore a static. `expectJs` makes the case fail if nothing was promoted.
 */
C('static-promotion', `
#include <stdio.h>
#include <setjmp.h>
static int count = 7;
static unsigned char wrap = 250;
static short half = 32767;
static unsigned u;
static float f = 1.5f;
static double d = 0.25;
static int pinned = 3;                       /* its address is taken: memory */
static struct { int a; char c; double x; } st = { 1, 2, 3.5 };
static struct P { int a, b; } whole = { 4, 5 }, copy;  /* copied whole: memory */
static const int K = 11;                     /* read through a pointer too */
static int hidden = 5;                       /* has a second name: memory */
extern int other __attribute__((alias("hidden")));
static jmp_buf jb;
static int bump(void) { extern int count; return ++count; }
static void touch(int *p) { *p += 10; }
static void jump(void) { count += 100; longjmp(jb, 1); }
int main(void) {
  int i, sum = 0;
  const int *kp = &K;
  for (i = 0; i < 10; i++) { wrap++; half++; u -= 3; f *= 2; d += f; st.a += i; st.c += 50; st.x *= 1.5; }
  int nested(int k) { return count * k + st.a; }
  sum = bump() + nested(2);
  touch(&pinned);
  copy = whole;
  copy.a += whole.b;
  if (!setjmp(jb)) jump();
  hidden = 9;
  touch(&other);
  printf("%d %d\\n", hidden, other);
  printf("%d %u %d %u %g %g %d %d %d %g %d %d %d %d\\n", count, wrap, half, u, f, d, st.a, st.c, (int)st.x, st.x, pinned, copy.a, *kp + K, sum);
  return 0;
}
`, { expectJs: /\$s_\d+/ });

C('control-flow', `
#include <stdio.h>
int main(void) {
  int i, total = 0;
  for (i = 0; i < 10; i++) { if (i % 3 == 0) continue; if (i == 8) break; total += i; }
  printf("%d\\n", total);
  i = 0;
  while (i < 5) { total += i * i; i++; }
  printf("%d\\n", total);
  i = 0;
  do { total -= 1; i++; } while (i < 3);
  printf("%d\\n", total);
  switch (total % 4) {
    case 0: printf("zero\\n"); break;
    case 1: printf("one\\n");
    case 2: printf("two\\n"); break;
    default: printf("other\\n");
  }
  return 0;
}
`);

C('recursion', `
#include <stdio.h>
int fib(int n) { return n < 2 ? n : fib(n-1) + fib(n-2); }
int fact(int n) { if (n <= 1) return 1; return n * fact(n-1); }
int main(void) { printf("%d %d\\n", fib(20), fact(10)); return 0; }
`);

C('pointers', `
#include <stdio.h>
int main(void) {
  int a[5] = {10, 20, 30, 40, 50};
  int *p = a;
  printf("%d %d %d\\n", *p, *(p+2), p[4]);
  p += 3;
  printf("%d %d\\n", *p, (int)(p - a));
  *p = 99;
  printf("%d\\n", a[3]);
  int x = 7, *q = &x;
  *q = *q * 2;
  printf("%d\\n", x);
  int **pp = &q;
  **pp = 5;
  printf("%d\\n", x);
  return 0;
}
`);

C('arrays-2d', `
#include <stdio.h>
int main(void) {
  int m[3][4];
  int i, j, s = 0;
  for (i = 0; i < 3; i++) for (j = 0; j < 4; j++) m[i][j] = i * 10 + j;
  for (i = 0; i < 3; i++) for (j = 0; j < 4; j++) s += m[i][j];
  printf("%d %d %d\\n", s, m[1][2], m[2][3]);
  return 0;
}
`);

C('structs', `
#include <stdio.h>
struct pt { int x, y; };
struct box { struct pt lo, hi; char tag; };
int main(void) {
  struct box b;
  b.lo.x = 1; b.lo.y = 2; b.hi.x = 30; b.hi.y = 40; b.tag = 'Z';
  printf("%d %d %d %d %c\\n", b.lo.x, b.lo.y, b.hi.x, b.hi.y, b.tag);
  struct box c = b;
  c.lo.x = 100;
  printf("%d %d\\n", b.lo.x, c.lo.x);
  struct pt *p = &b.hi;
  p->x = 7;
  printf("%d %d\\n", b.hi.x, p->y);
  printf("%d\\n", (int)sizeof(struct box));
  return 0;
}
`);

C('struct-array-and-init', `
#include <stdio.h>
struct rec { int id; char name[8]; };
struct rec table[3] = { {1, "one"}, {2, "two"}, {3, "three"} };
int counter = 7;
int main(void) {
  int i;
  for (i = 0; i < 3; i++) printf("%d:%s ", table[i].id, table[i].name);
  printf("\\n%d\\n", counter);
  return 0;
}
`);

// Structs by value. A parameter is a pointer to a copy the CALLER made — so the callee may modify it
// without the caller seeing it — and a return goes through a caller-supplied buffer, because the
// callee's frame is released before the value could be read out of it.
// User-defined variadic functions. The caller packs the tail into a buffer and passes its address;
// va_list is a plain char*, as on i386 SysV. `bump` checks that each argument is evaluated ONCE —
// taking the type from the parser's annotation rather than by emitting the expression.
// goto, as a state machine over the function's top-level statements. Covers the four shapes real
// code uses: a backward loop, a forward exit, a jump out of a for loop, and label fallthrough
// (`fall(0)` must reach BOTH labels, giving 11).
// GNU label addresses and computed goto. In a state-machine translation the "address" of a label IS
// its dispatch value, so `&&lab` and `goto *p` fall out for free — including from a static table.
C('computed-goto', `
#include <stdio.h>
int walk(int n) {
  static const void *tbl[] = { &&one, &&two, &&three };
  int s = 0;
  if (n < 0 || n > 2) return -1;
  goto *tbl[n];
one:
  s += 1;
two:
  s += 20;
three:
  s += 300;
  return s;
}
struct bf { unsigned a : 3; signed b : 11; };
int main(void) {
  printf("%d %d %d %d\\n", walk(0), walk(1), walk(2), walk(9));
  struct bf f; f.a = 6; f.b = 1023;
  /* Sequenced on purpose: printf of f.a++ and f.a in one call reads and modifies one object with
     unsequenced subexpressions, which is UNDEFINED - the third time this trap was written into a
     case in this project. See docs/TESTING.md. */
  unsigned p1 = f.a++; unsigned p2 = f.a;
  printf("%u %u\\n", p1, p2);
  printf("%u\\n", ++f.a);
  int q1 = f.b++; int q2 = f.b;
  printf("%d %d\\n", q1, q2);
  return 0;
}
`);

C('goto', `
#include <stdio.h>
int f(int n) {
  int i = 0, s = 0;
retry:
  i++;
  if (i > n) goto done;
  s += i;
  goto retry;
done:
  return s;
}
int g(int n) {
  int i, s = 0;
  for (i = 0; i < 10; i++) { if (i == n) goto out; s += i; }
  s = -1;
out:
  return s;
}
int h(int x) {
  if (x < 0) goto neg;
  if (x == 0) goto zero;
  return 1;
neg:
  return -1;
zero:
  return 0;
}
int fall(int x) {
  int s = 0;
  if (x) goto b;
a:
  s += 1;
b:
  s += 10;
  return s;
}
int nested(int n) {
  int i, j, s = 0;
  for (i = 0; i < 4; i++) for (j = 0; j < 4; j++) { if (i * j > n) goto stop; s += i * j; }
stop:
  return s;
}
int main(void) {
  printf("%d %d %d\\n", f(5), f(0), f(1));
  printf("%d %d\\n", g(4), g(99));
  printf("%d %d %d\\n", h(-5), h(0), h(7));
  printf("%d %d\\n", fall(0), fall(1));
  printf("%d %d\\n", nested(2), nested(99));
  return 0;
}
`);

C('varargs', `
#include <stdarg.h>
#include <stdio.h>
int sum(int n, ...) {
  va_list ap; int i, s = 0;
  va_start(ap, n);
  for (i = 0; i < n; i++) s += va_arg(ap, int);
  va_end(ap);
  return s;
}
double avg(int n, ...) {
  va_list ap; int i; double s = 0;
  va_start(ap, n);
  for (i = 0; i < n; i++) s += va_arg(ap, double);
  va_end(ap);
  return s / n;
}
void cat(char *out, int n, ...) {
  va_list ap; int i; char *p = out;
  va_start(ap, n);
  for (i = 0; i < n; i++) { char *s = va_arg(ap, char *); while (*s) *p++ = *s++; }
  va_end(ap);
  *p = 0;
}
long long bigsum(int n, ...) {
  va_list ap; int i; long long s = 0;
  va_start(ap, n);
  for (i = 0; i < n; i++) s += va_arg(ap, long long);
  va_end(ap);
  return s;
}
int mixed(int n, ...) {
  va_list ap;
  va_start(ap, n);
  int a = va_arg(ap, int);
  double d = va_arg(ap, double);
  char *s = va_arg(ap, char *);
  va_end(ap);
  return a + (int)d + (int)s[0];
}
int calls = 0;
int bump(void) { return ++calls; }
int main(void) {
  printf("%d %d %d\\n", sum(4, 1, 2, 3, 4), sum(1, 42), sum(0));
  printf("%.3f\\n", avg(3, 1.0, 2.0, 6.0));
  char buf[64]; cat(buf, 3, "ab", "cd", "ef");
  printf("%s\\n", buf);
  printf("%lld\\n", bigsum(3, 4000000000LL, 4000000000LL, 1LL));
  printf("%d\\n", mixed(3, 7, 2.5, "A"));
  int r = sum(2, bump(), bump());
  printf("%d %d\\n", r, calls);
  return 0;
}
`);

C('struct-by-value', `
#include <stdio.h>
struct pt { int x, y; };
struct big { int a[6]; char tag; };
struct pt mk(int x, int y) { struct pt p; p.x = x; p.y = y; return p; }
int sum(struct pt p) { p.x += 100; return p.x + p.y; }
struct pt add(struct pt a, struct pt b) { return mk(a.x + b.x, a.y + b.y); }
struct big mkbig(int seed) { struct big b; int i; for (i=0;i<6;i++) b.a[i]=seed+i; b.tag='B'; return b; }
int bigsum(struct big b) { int i, s = 0; for (i=0;i<6;i++) s += b.a[i]; return s + b.tag; }
int main(void) {
  struct pt p = mk(3, 4);
  printf("%d %d\\n", p.x, p.y);
  printf("%d %d %d\\n", sum(p), p.x, p.y);
  struct pt q = add(p, mk(10, 20));
  printf("%d %d\\n", q.x, q.y);
  printf("%d\\n", add(mk(1,2), mk(3,4)).x);
  struct big b = mkbig(5);
  printf("%d %c %d\\n", b.a[0], b.tag, bigsum(b));
  printf("%d\\n", mk(7,8).y);
  return 0;
}
`);

C('function-pointers', `
#include <stdio.h>
int add(int a, int b) { return a + b; }
int sub(int a, int b) { return a - b; }
int mul(int a, int b) { return a * b; }
int main(void) {
  int (*ops[3])(int, int);
  ops[0] = add; ops[1] = sub; ops[2] = mul;
  int i;
  for (i = 0; i < 3; i++) printf("%d ", ops[i](12, 4));
  printf("\\n");
  int (*f)(int, int) = add;
  printf("%d %d\\n", f(1, 2), f == add);
  printf("%d\\n", f == sub);
  return 0;
}
`);

C('strings', `
#include <stdio.h>
#include <string.h>
int main(void) {
  char buf[32];
  strcpy(buf, "abc");
  strcat(buf, "def");
  printf("%s %d\\n", buf, (int)strlen(buf));
  printf("%d %d\\n", strcmp("a", "b"), strcmp("b", "a"));
  printf("%d\\n", strcmp("same", "same"));
  const char *s = "hello";
  printf("%c%c%c\\n", s[0], s[1], s[4]);
  memset(buf, 'x', 4);
  buf[4] = 0;
  printf("%s\\n", buf);
  return 0;
}
`);

C('malloc', `
#include <stdio.h>
#include <stdlib.h>
int main(void) {
  int *p = (int *)malloc(10 * sizeof(int));
  int i, s = 0;
  for (i = 0; i < 10; i++) p[i] = i * i;
  for (i = 0; i < 10; i++) s += p[i];
  printf("%d\\n", s);
  int *q = (int *)malloc(4);
  *q = 123;
  printf("%d %d\\n", *q, p != q);
  free(q); free(p);
  return 0;
}
`);

// NB: the three calls are sequenced into separate statements ON PURPOSE. Argument evaluation order
// is UNSPECIFIED in C — gcc evaluates printf's arguments right to left — so a single
// printf("%d %d %d", tick(), tick(), tick()) tests the compiler's choice, not its correctness.
C('static-locals', `
#include <stdio.h>
int tick(void) { static int n = 10; return ++n; }
int main(void) {
  int a = tick(); int b = tick(); int c = tick();
  printf("%d %d %d\\n", a, b, c);
  return 0;
}
`);

C('bitfields-run', `
#include <stdio.h>
struct flags { unsigned a : 3; unsigned b : 5; int c : 20; };
int main(void) {
  struct flags f;
  f.a = 5; f.b = 30; f.c = -1000;
  printf("%u %u %d\\n", f.a, f.b, f.c);
  f.a = 9;                       /* overflows 3 bits: keeps the low 3 */
  printf("%u\\n", f.a);
  return 0;
}
`);

C('casts-and-chars', `
#include <stdio.h>
int main(void) {
  int big = 300;
  char c = (char)big;
  unsigned char uc = (unsigned char)big;
  printf("%d %d\\n", c, uc);
  printf("%d\\n", (int)(char)-1);
  double d = 3.99;
  printf("%d %d\\n", (int)d, (int)-3.99);
  printf("%d\\n", (int)(short)70000);
  return 0;
}
`);

C('floats', `
#include <stdio.h>
int main(void) {
  double a = 1.5, b = 0.25;
  printf("%.4f %.4f %.4f %.4f\\n", a+b, a-b, a*b, a/b);
  float f = 1.0f / 3.0f;
  printf("%.6f\\n", (double)f);
  printf("%d\\n", (int)(a * 4));
  printf("%.2f\\n", (double)(int)2.99);
  return 0;
}
`);

C('logic-and-shortcircuit', `
#include <stdio.h>
int calls = 0;
int bump(void) { calls++; return 1; }
int main(void) {
  int r = 0 && bump();
  printf("%d %d\\n", r, calls);
  r = 1 || bump();
  printf("%d %d\\n", r, calls);
  r = 1 && bump();
  printf("%d %d\\n", r, calls);
  printf("%d %d %d\\n", !0, !5, !!5);
  return 0;
}
`);

// `printf("%d %d", i++, ++i)` is UNDEFINED, not merely unspecified: two unsequenced modifications
// of the same object. Sequenced into statements so the case tests ++ and -- instead of luck.
C('incdec', `
#include <stdio.h>
int main(void) {
  int i = 5;
  int p1 = i++; int p2 = i; int p3 = ++i; int p4 = i;
  printf("%d %d %d %d\\n", p1, p2, p3, p4);
  int a[3] = {0,0,0};
  int *p = a;
  *p++ = 1;
  *p++ = 2;
  printf("%d %d %d %d\\n", a[0], a[1], a[2], (int)(p - a));
  int j = 10;
  j += 5; j -= 2; j *= 3; j /= 4; j %= 7;
  printf("%d\\n", j);
  return 0;
}
`);

C('compound-assign-once', `
#include <stdio.h>
int idx = 0;
int next(void) { return idx++; }
int main(void) {
  int a[4] = {10, 20, 30, 40};
  a[next()] += 5;
  printf("%d %d %d %d %d\\n", a[0], a[1], a[2], a[3], idx);
  return 0;
}
`);

// A packed struct puts members at offsets that are NOT multiples of their own size, which is what
// exposes an address expression whose precedence is wrong: `((p)|0+2|0)` parses as `p|2`, and on an
// aligned base `p|4` happens to equal `p+4` — so an ordinary struct hides the bug entirely.
C('packed-access-through-pointer', `
#include <stdio.h>
struct P { char c; short s __attribute__((packed)); int i __attribute__((packed)); double d __attribute__((packed)); };
int readback(struct P *p) { return p->s == 258 && p->i == 70000 && p->d == 2.5; }
int main(void) {
  struct P p;
  p.c = 7; p.s = 258; p.i = 70000; p.d = 2.5;
  printf("%d %d %d %d %.1f %d\\n", (int)sizeof(struct P), p.c, p.s, p.i, p.d, readback(&p));
  return 0;
}
`);

// wchar_t is 4 bytes on i386, so a wide literal is an array of 32-bit elements — and the L prefix
// must be dropped BEFORE the quotes, not folded into the slice that removes them.
C('wide-literals', `
#include <stdio.h>
typedef __WCHAR_TYPE__ wchar_t;
wchar_t ws[] = L"abc";
wchar_t wc = L'Z';
int main(void) {
  printf("%d %d %d %d %d %d\\n", (int)sizeof(ws), (int)(sizeof(ws)/sizeof(wchar_t)),
         (int)ws[0], (int)ws[2], (int)ws[3], (int)wc);
  printf("%d %d\\n", (int)sizeof(L"ab"), (int)sizeof("ab"));
  return 0;
}
`);

C('union-punning', `
#include <stdio.h>
union u { int i; unsigned char b[4]; };
int main(void) {
  union u v;
  v.i = 0x01020304;
  printf("%d %d %d %d\\n", v.b[0], v.b[1], v.b[2], v.b[3]);
  v.b[0] = 0xff;
  printf("%x\\n", (unsigned)v.i);
  return 0;
}
`);

// 64-bit integers. tier-0 represents them as BigInt, so every crossing in and out of that world is
// explicit — a single missed conversion throws "Cannot mix BigInt and other types" rather than
// producing a wrong number, which is the failure mode worth having.
C('long-long', `
#include <stdio.h>
long long gbig = 1234567890123456789LL;
unsigned long long gu = 0xFEDCBA9876543210ULL;
long long twice(long long v) { return v * 2; }
int main(void) {
  long long a = 4000000000LL, b = 3;
  unsigned long long u = 0xFFFFFFFFFFFFFFFFULL;
  printf("%lld %lld %lld %lld\\n", a+b, a*b, a/b, a%b);
  printf("%lld %lld %lld\\n", -a, ~a, a << 8);
  printf("%lld %lld\\n", -a >> 4, (long long)((unsigned long long)-a >> 4));
  printf("%llu %llx %llo\\n", u, u, (unsigned long long)8);
  printf("%lld %llx\\n", gbig, gu);
  printf("%d %d %d %d\\n", a > b, a == 4000000000LL, !a, !(a-a));
  printf("%d %lld\\n", (int)(a & 0xFF), twice(a));
  printf("%d %lld %f\\n", (int)a, (long long)3.9, (double)a);
  printf("%d\\n", (int)sizeof(long long));
  long long acc = 0; int i;
  for (i = 0; i < 5; i++) acc += a;
  printf("%lld\\n", acc);
  return 0;
}
`);

C('printf-formats', `
#include <stdio.h>
int main(void) {
  printf("[%5d][%-5d][%05d]\\n", 42, 42, 42);
  printf("[%x][%X][%#x][%o]\\n", 255, 255, 255, 8);
  printf("[%s][%10s][%-10s]\\n", "ab", "ab", "ab");
  printf("[%c][%%]\\n", 'q');
  printf("[%.3f][%.0f][%8.2f]\\n", 3.14159, 2.5, 1.5);
  printf("[%u][%d]\\n", 4294967295U, -1);
  printf("[%+d][% d]\\n", 5, 5);
  return 0;
}
`);

// ---------------------------------------------------------------- run

C('offsetof-by-hand', `#include <stdio.h>

/*
 * How C spelled offsetof before it had one, in the two forms real code uses: the Windows SDK's
 * FIELD_OFFSET, which dereferences a null pointer, and OpenDUNE's, which uses 8 and subtracts it
 * back out to keep a null-dereference warning quiet. Both have to work in a STATIC INITIALISER,
 * which is where they are actually written.
 */
#define FIELD_OFFSET(t, f) ((long)&(((t *)0)->f))
#define OFFSET_8(t, f)     (((unsigned long)&((t *)8)->f) - 8)

struct inner { char pad; int deep; };
struct outer {
    char  a;
    int   b;
    short c[6];
    struct inner in;
    double d;
};

/* The table shape that made this matter: a static array whose entries are offsets. */
static const long table[] = {
    FIELD_OFFSET(struct outer, a),
    FIELD_OFFSET(struct outer, b),
    FIELD_OFFSET(struct outer, c),
    FIELD_OFFSET(struct outer, c[3]),
    FIELD_OFFSET(struct outer, in),
    FIELD_OFFSET(struct outer, in.deep),
    FIELD_OFFSET(struct outer, d),
};
static const unsigned long table8[] = {
    OFFSET_8(struct outer, a),
    OFFSET_8(struct outer, b),
    OFFSET_8(struct outer, c[3]),
    OFFSET_8(struct outer, in.deep),
    OFFSET_8(struct outer, d),
};

/* And in the places a constant expression is REQUIRED, not merely allowed. */
static char sized[FIELD_OFFSET(struct outer, d) + 1];

int main(void)
{
    int i;
    for (i = 0; i < (int)(sizeof table / sizeof table[0]); i++)
        printf("table[%d] = %ld\\n", i, table[i]);
    for (i = 0; i < (int)(sizeof table8 / sizeof table8[0]); i++)
        printf("table8[%d] = %lu\\n", i, table8[i]);
    printf("sizeof sized = %d\\n", (int)sizeof sized);
    switch ((int)sizeof sized) {
    case FIELD_OFFSET(struct outer, d) + 1: printf("case label folded\\n"); break;
    default: printf("case label WRONG\\n"); break;
    }
    return 0;
}
`);

C('duffs-device', `#include <stdio.h>

/*
 * The real thing, from Quake's vid_x.c: a case label INSIDE the loop the switch opens. Every
 * remainder class is exercised, because the whole point of the construction is that the entry point
 * depends on count % 8 -- a lowering that placed the labels wrongly would still be right for the
 * multiples of eight and wrong for everything else.
 */
static void copy(unsigned char *dst, const unsigned char *src, int count)
{
    int n;
    if (count <= 0) return;
    n = (count + 7) / 8;
    switch (count % 8) {
    case 0: do { *dst++ = *src++;
    case 7:      *dst++ = *src++;
    case 6:      *dst++ = *src++;
    case 5:      *dst++ = *src++;
    case 4:      *dst++ = *src++;
    case 3:      *dst++ = *src++;
    case 2:      *dst++ = *src++;
    case 1:      *dst++ = *src++;
            } while (--n > 0);
    }
}

/* The same shape with the labels under an if-statement rather than a loop, which is the other
   place C allows one and JavaScript does not. */
static int classify(int x)
{
    int r = 0;
    switch (x) {
    case 1: if (x > 0)
    case 2:     r += 10;
            r += 1;
            break;
    case 3: r = 99; break;
    default: r = -1;
    }
    return r;
}

int main(void)
{
    unsigned char src[32], dst[32];
    int i, k;
    for (i = 0; i < 32; i++) src[i] = (unsigned char)(i * 7 + 1);
    for (k = 0; k <= 20; k++) {
        int sum = 0;
        for (i = 0; i < 32; i++) dst[i] = 0;
        copy(dst, src, k);
        for (i = 0; i < 32; i++) sum += dst[i] * (i + 1);
        printf("copy %2d -> %d\\n", k, sum);
    }
    for (k = 0; k < 5; k++) printf("classify %d = %d\\n", k, classify(k));
    return 0;
}
`);

C('flatten-gotos', `#include <stdio.h>

/* Quake's edge-insert shape: labels inside a do-while, gotos jumping around them. */
static int search(int *a, int n, int want)
{
    int i = 0, hits = 0;
    do {
    again:
        if (i >= n) goto done;
        if (a[i] == want) goto found;
        i++;
        goto again;
    found:
        hits++;
        i++;
        goto again;
    done:
        break;
    } while (1);
    return hits;
}

/* A label inside a switch, jumped to from another arm — Quake's menu key handlers. */
static int keys(int k)
{
    int out = 0;
    switch (k) {
    case 1:
        out = 10;
        goto forward;
    case 2:
        out = 20;
        break;
    case 3:
    forward:
        out += 100;
        break;
    default:
        out = -1;
        break;
    }
    return out;
}

/* break and continue inside loops that get flattened because a label sits in one of them. */
static int loops(int n)
{
    int i, total = 0;
    for (i = 0; i < n; i++) {
        if (i % 3 == 0) continue;
        if (i > 12) break;
        total += i;
        if (total > 30) goto stop;
    }
    while (n > 0) {
        n--;
        total++;
    }
stop:
    return total;
}

/* A goto that lands inside a nested if — D_PolysetRecursiveTriangle's shape. */
static int nested(int x)
{
    int r = 0;
    if (x > 0) {
        if (x > 10) {
        deep:
            r += 1000;
            if (x > 100) r += 7;
            return r;
        }
        r += 1;
    }
    if (x == 5) goto deep;
    return r;
}

int main(void)
{
    int a[8];
    int i;
    for (i = 0; i < 8; i++) a[i] = i % 3;

    printf("search %d %d %d\\n", search(a, 8, 0), search(a, 8, 2), search(a, 8, 9));
    printf("keys %d %d %d %d\\n", keys(1), keys(2), keys(3), keys(9));
    printf("loops %d %d %d\\n", loops(5), loops(20), loops(0));
    printf("nested %d %d %d %d\\n", nested(-1), nested(3), nested(5), nested(200));
    return 0;
}
`);

/*
 * rand() must AGREE WITH THE REFERENCE, not merely be deterministic.
 *
 * `rand()` is implementation-defined, so any two libcs may differ and both be right -- which makes
 * it harmless until a program's OUTPUT depends on it, and then it silently invalidates every
 * comparison downstream. MAME 0.4 is where that happened: its Z80 core does `R.R = rand()` for the
 * refresh register and Wizard of Wor reads it with `LD A,R` to seed its own generator, so one
 * implementation-defined value reached the guest and changed the picture 266 frames later.
 *
 * This case exists so that never regresses silently. It checks the unseeded default and three
 * seeds, including 0 (which glibc maps to 1) -- and note that it can only pass against a glibc
 * reference, which is exactly what the oracle is.
 */
// A FUNCTION declared inside a block names the file-scope one (C11 6.2.2p5), as an extern does.
// Quake II's MainWndProc declares CDAudio_MessageHandler
// in a case block; the flattening pass renamed it as a local and the whole window procedure was lost.
C('flatten-block-function-decl', `#include <stdio.h>
int triple(int x) { return 3 * x; }
static int wndproc(int msg, int k)
{
    int r = 0;
    switch (msg) {
    case 1:
        {
            int triple(int);
            r = triple(k);
        }
        break;
    case 2:
        r = 7;
        goto forward;     /* a label inside the switch is what sends it through the flattening pass */
    case 3:
    forward:
        r += 100;
        break;
    default:
        r = -1;
    }
    return r + 1;
}
int main(void)
{
    printf("%d %d %d %d\\n", wndproc(1, 5), wndproc(2, 0), wndproc(3, 0), wndproc(9, 0));
    return 0;
}
`);

// A variadic function's named parameters sit just below its variadic ones, as i386 cdecl lays the
// call out: Quake III's VM_Call hands &callnum to its bytecode interpreter, which reads the arguments
// after it straight from memory. Undefined in C; the stack layout of every i386 compiler.
C('variadic-named-args-in-memory', `#include <stdio.h>
static int sum(const int *p, int n) { int s = 0, i; for (i = 0; i < n; i++) s += p[i]; return s; }
static int vcall(int callnum, ...) { return callnum * 1000 + sum(&callnum + 1, 3); }
static int vcall2(int a, int b, ...) { int *p = &b; return a + p[1] * 10 + p[2]; }
static int vfirst(int callnum, ...) { int *p = &callnum; return p[0]; }
int main(void)
{
    printf("%d %d %d %d\\n", vcall(1, 2, 3, 4), vcall(5, 10, 20, 30), vcall2(1, 2, 4, 5), vfirst(42));
    return 0;
}
`);

// ET's engine calls each module's non-variadic vmMain through `int (*)(int, ...)`; cdecl lays both
// out alike, so the arguments arrive -- including (&callnum)[i] read straight off the caller's frame.
C('variadic-pointer-to-plain-function', `#include <stdio.h>
static int vmMain(int command, int a0, int a1, int a2) { return command * 1000 + a0 * 100 + a1 * 10 + a2; }
static int mixed(int a, double d, const char *s, long long q) { return a + (int)(d * 10) + s[0] + (int)(q >> 32); }
static int (*entry)(int, ...) = (int (*)(int, ...))vmMain;
static int vm_call(int callnum, ...) { return entry((&callnum)[0], (&callnum)[1], (&callnum)[2], (&callnum)[3]); }
int main(void)
{
    int (*m)(int, ...) = (int (*)(int, ...))mixed;
    printf("%d %d %d\\n", entry(7, 1, 2, 3), vm_call(4, 5, 6, 7), m(1, 2.5, "A", 3LL << 32));
    return 0;
}
`);

// Tcl 8.4 is K&R throughout: `Tcl_Obj *CONST objv[];` after the parameter list. An array parameter
// is a pointer there too -- sizeof says so, and so does writing through it.
C('kr-array-parameter-decays', `#include <stdio.h>
static int total(n, v, names)
    int n;
    int v[];
    char *const names[];
{
    int i, s = 0;
    for (i = 0; i < n; i++) s += v[i];
    v[0] = 99;
    return s * 100 + (int)(sizeof(v) == sizeof(int *)) * 10 + (names[1][0] == 98);
}
int main(void)
{
    int a[3] = { 1, 2, 3 };
    char *const names[2] = { "a", "b" };
    int t = total(3, a, names);
    printf("%d %d\\n", t, a[0]);
    return 0;
}
`);

// SDLPoP's start_game keeps its setjmp INSIDE a branch: `if (first) { first = 0; setjmp(buf); }
// else { ...; longjmp(buf, -1); }`. A longjmp resumes after the call, inside the branch -- it does
// not evaluate the `if` again. PRISM lifted the call out in front of the statement, so the second
// pass through took the longjmp once more, for ever. The same in a loop body and a switch.
C('setjmp-nested-in-a-branch', `#include <stdio.h>
#include <setjmp.h>
static jmp_buf buf, buf2, buf3;
static int first = 1, depth, laps;
static void restart(void)
{
    if (first) {
        first = 0;
        setjmp(buf);
    } else {
        printf("unwinding from depth %d\\n", depth);
        longjmp(buf, -1);
    }
    printf("past the branch, lap %d\\n", ++laps);
    if (laps < 3) { depth++; restart(); }
}
static int in_loop(void)
{
    int i, hits = 0;
    for (i = 0; i < 3; i++) {
        if (i == 1) {
            if (setjmp(buf2)) { hits += 10; continue; }
            hits++;
            longjmp(buf2, 1);
        }
        hits += 100;
    }
    return hits;
}
static int in_switch(int k)
{
    volatile int seen = 0;
    switch (k) {
    case 1:
        seen = 1;
        break;
    case 2:
        if (setjmp(buf3) == 0) { seen += 2; longjmp(buf3, 7); }
        seen += 40;
        break;
    }
    return seen;
}
int main(void)
{
    restart();
    printf("%d %d %d\\n", in_loop(), in_switch(1), in_switch(2));
    return 0;
}
`);

// %n: the characters a scan has consumed so far, assigned but not counted, and white space not
// skipped before it. Neverball's mapc reads every line of a .map with it.
C('scanf-percent-n', `#include <stdio.h>
int main(void)
{
    int a = 0, b = 0, n = -1, m = -1, k;
    char w[16] = "-";
    k = sscanf("  12 abc 7", "%d%n %s%n", &a, &n, w, &m);
    printf("%d %d %d %s %d\\n", k, a, n, w, m);
    k = sscanf("x", "%n", &n);
    printf("%d %d\\n", k, n);
    k = sscanf("( 1 2 3 ) tail", "( %d %d %d )%n", &a, &b, &a, &n);
    printf("%d %d\\n", k, n);
    n = -1;
    k = sscanf("abc", "%*s%n", &n);
    printf("%d %d\\n", k, n);
    return 0;
}
`);

// The length modifier sizes the object stored, each next to a sentinel that a wider store would hit:
// %lf a double (Dear ImGui's InputDouble), %hd a short, %hhd a char, %lld a long long.
C('scanf-length-modifiers', `#include <stdio.h>
int main(void)
{
    struct { double d; int g1; } x = { 999999.5, 77 };
    struct { float f; int g; } y = { 0, 55 };
    struct { short s; short g; } z = { 0, 66 };
    struct { signed char c; signed char g; } w = { 0, 44 };
    struct { long long q; int g; } v = { 0, 33 };
    int k = sscanf(\"999999.00000001 2.5 -1234 -7 -123456789012345\", \"%lf %f %hd %hhd %lld\", &x.d, &y.f, &z.s, &w.c, &v.q);
    printf(\"%d %.8f %d %g %d %d %d %d %d %lld %d\\n\", k, x.d, x.g1, y.f, y.g, z.s, z.g, w.c, w.g, v.q, v.g);
    k = sscanf(\"0x7fff 300 1e300\", \"%hi %hhu %le\", &z.s, (unsigned char *)&w.c, &x.d);
    printf(\"%d %d %d %g\\n\", k, z.s, (unsigned char)w.c, x.d);
    return 0;
}
`);

// What a scan returns when the input ENDS, measured on glibc: white space in the format is satisfied
// by none at all, so running out while skipping it is not a failure; a conversion that finds the
// input already ended is one, and is EOF when nothing was assigned before it. SDLPoP's ini reader
// ends every line with fscanf(f, " ;%*[^\\n]") and fscanf(f, " \\n"), and took PRISM's -1 from the
// second as a truncated file.
C('scanf-at-the-end-of-input', `#include <stdio.h>
#include <string.h>
static void probe(const char *text, const char *fmt)
{
    char a[64] = "-", b[64] = "-";
    int n = 0, r = sscanf(text, fmt, a, b);
    (void)n;
    printf("%d [%s] [%s]\\n", r, a, b);
}
int main(void)
{
    static const char *texts[] = { "", "\\n", ";x\\n", ";\\n", ";x", "  \\n\\n", "a = b\\n", "a", " ;", "[s]\\n", " name = value ; note" };
    static const char *fmts[] = { " ;%*[^\\n]", " \\n", "[%63[^];\\n]]\\n", " %63[^=;\\n] = %63[^;\\n]", "%s %s", " %63[^\\n]" };
    unsigned i, k;
    for (i = 0; i < sizeof texts / sizeof *texts; i++)
        for (k = 0; k < sizeof fmts / sizeof *fmts; k++) probe(texts[i], fmts[k]);
    return 0;
}
`);

// GCC inline assembly over EAX and EDX: MAME 0.34's vec_mult (src/msdos/osinline.h), the high half
// of a signed 32x32 multiply, with an output pinned to EAX by its constraint and a one-operand
// imull. The oracle runs these very instructions on a real x86.
C('gcc-asm-imull-high-half', `#include <stdio.h>
static int vec_mult(int x, int y)
{
    int result;
    __asm__ (
            "movl  %1    , %0    ; "
            "imull %2            ; "
            "movl  %%edx , %%eax ; "
            :  "=&a" (result)
            :  "mr" (x),
               "mr" (y)
            :  "%edx", "%cc"
        );
    return result;
}
int main(void)
{
    static const int v[] = { 0, 1, -1, 12, 65536, -65536, 0x40000000, -0x40000000, 0x7fffffff, (-0x7fffffff - 1), 123456789 };
    unsigned i, k;
    for (i = 0; i < sizeof v / sizeof *v; i++) {
        for (k = 0; k < sizeof v / sizeof *v; k++) printf("%d ", vec_mult(v[i], v[k]));
        printf("\\n");
    }
    return 0;
}
`);

// offsetof is an integer constant expression, so it may initialise a static -- alone, in
// arithmetic, through a nested member and an array element. MAME 0.37b5's ADSP-2100 core finds
// its registers through a table of them, and PRISM refused the table.
C('offsetof-in-a-static-initialiser', `#include <stdio.h>
#include <stddef.h>
struct pair { short s; char c; };
struct regs { char tag; struct pair ax0, ax1; int stack[4]; double d; };
static unsigned table[] = {
    offsetof(struct regs, tag), offsetof(struct regs, ax0.s), offsetof(struct regs, ax1.c),
    offsetof(struct regs, stack[2]), offsetof(struct regs, d),
    offsetof(struct regs, ax1) - offsetof(struct regs, ax0), sizeof(struct regs) - offsetof(struct regs, d),
};
static const int where = (int)offsetof(struct regs, stack) * 2 + 1;
int main(void)
{
    unsigned i;
    struct regs r;
    for (i = 0; i < sizeof table / sizeof *table; i++) printf("%u ", table[i]);
    printf("%d\\n", where);
    *(short *)((char *)&r + table[1]) = 1234;
    printf("%d\\n", r.ax0.s);
    return 0;
}
`);

// `T a[];` defined after `extern T a[N];` is N long -- C's composite type -- and so is the reverse
// order. MAME 0.37b5's generated 68000 core declares its 65,536-entry jump table the first way, and
// the definition alone, taken as the type, gave it no storage: the table overwrote what followed.
C('an-incomplete-array-takes-its-length-from-another-declaration', `#include <stdio.h>
extern void (*table[0x100])(void);
void (*table[])(void);
int later[];
extern int later[32];
int after = 77;
static void f(void) {}
int main(void)
{
    int i;
    for (i = 0; i < 0x100; i++) table[i] = f;
    for (i = 0; i < 32; i++) later[i] = i;
    printf("%d %d %d %d\\n", (int)sizeof table, (int)sizeof later, later[31], after);
    return 0;
}
`);

// offsetof written by hand, `&((struct S *)0)->b`, folded as a number under an operator too. The C a
// C++ unit is lowered to records each virtual table's offset to the whole object as
// `(void *)(-(int)&((struct C *)0)->__b1)` in a static table; the minus was refused.
C('a-negated-offsetof-in-a-static-initialiser', `#include <stdio.h>
struct S { int a[3]; struct { char c; short d; } in; int b; };
static long table[4] = { -(long)&((struct S *)0)->b, (long)(void *)-(int)&((struct S *)0)->in.d, ~(long)&((struct S *)0)->in, +(long)&((struct S *)0)->b };
int main(void)
{
    printf("%ld %ld %ld %ld\\n", table[0], table[1], table[2], table[3]);
    return 0;
}
`);

// A chain of && or || is emitted once per operand. Each operand used to be emitted twice, so a
// chain of n cost 2^n to compile: MAME 0.37b5's fronthlp.c tests its command line with one `||` of
// several dozen strcmp's, and its build never ended. Forty here: the old emitter does not finish.
C('a-long-chain-of-or-compiles-once', `#include <stdio.h>
#include <string.h>
static int known(const char *a)
{
    return !strcmp(a, \"w0\") ||
        !strcmp(a, \"w1\") ||
        !strcmp(a, \"w2\") ||
        !strcmp(a, \"w3\") ||
        !strcmp(a, \"w4\") ||
        !strcmp(a, \"w5\") ||
        !strcmp(a, \"w6\") ||
        !strcmp(a, \"w7\") ||
        !strcmp(a, \"w8\") ||
        !strcmp(a, \"w9\") ||
        !strcmp(a, \"w10\") ||
        !strcmp(a, \"w11\") ||
        !strcmp(a, \"w12\") ||
        !strcmp(a, \"w13\") ||
        !strcmp(a, \"w14\") ||
        !strcmp(a, \"w15\") ||
        !strcmp(a, \"w16\") ||
        !strcmp(a, \"w17\") ||
        !strcmp(a, \"w18\") ||
        !strcmp(a, \"w19\") ||
        !strcmp(a, \"w20\") ||
        !strcmp(a, \"w21\") ||
        !strcmp(a, \"w22\") ||
        !strcmp(a, \"w23\") ||
        !strcmp(a, \"w24\") ||
        !strcmp(a, \"w25\") ||
        !strcmp(a, \"w26\") ||
        !strcmp(a, \"w27\") ||
        !strcmp(a, \"w28\") ||
        !strcmp(a, \"w29\") ||
        !strcmp(a, \"w30\") ||
        !strcmp(a, \"w31\") ||
        !strcmp(a, \"w32\") ||
        !strcmp(a, \"w33\") ||
        !strcmp(a, \"w34\") ||
        !strcmp(a, \"w35\") ||
        !strcmp(a, \"w36\") ||
        !strcmp(a, \"w37\") ||
        !strcmp(a, \"w38\") ||
        !strcmp(a, \"w39\");
}
int main(void)
{
    printf("%d %d %d\\n", known("w0"), known("w39"), known("x"));
    return 0;
}
`);

// malloc of more than any machine has returns NULL, and a program may count on it: MAME 0.34's
// readsamples asks for `sizeof(header) + (n - 1) * sizeof(entry)` with n == 0 -- a negative size,
// four gigabytes once unsigned -- and takes the NULL to mean "no samples". PRISM trapped instead.
C('malloc-of-an-impossible-size-is-null', `#include <stdio.h>
#include <stdlib.h>
struct entry { int a, b, c, d, e; };
struct table { int total; struct entry *e[1]; };
static void *get(int n) { return malloc(sizeof(struct table) + (n - 1) * sizeof(struct entry) * 4); }
int main(void)
{
    void *none = get(0), *some = get(3);
    printf("%d %d\\n", none == 0, some != 0);
    free(some);
    printf("%d\\n", malloc((size_t)-1) == 0);
    return 0;
}
`);

// Unsigned arithmetic in a STATIC initialiser, which is folded by the compiler and not by the
// emitted code: `(UINT32)0xff800000 >> 3` is 0x1ff00000, not the sign-extended 0xfff00000. MAME
// 0.34's TMS34010 memory maps are tables of exactly that (TOBYTE), and Smash TV read its reset
// vector from outside its ROM. The same expressions in a local were always right.
C('unsigned-arithmetic-in-a-static-initialiser', `#include <stdio.h>
typedef unsigned int UINT32;
#define TOBYTE(bitaddr) ((UINT32) (bitaddr)>>3)
struct M { int start, end; };
static struct M map[] = {
    { TOBYTE(0xff800000), TOBYTE(0xffffffff) },
    { (UINT32)0xff800000 >> 3, 0xff800000 >> 3 },
    { (int)((unsigned)0x80000000 >> 31), (int)0x80000000 >> 31 },
    { (UINT32)-8 / 3, (UINT32)-8 % 7 },
    { (UINT32)-1 > 1, -1 > 1 },
    { (0x80000000u | 1) >> 4, ~0u >> 28 },
    { (0xc0000000u + 0xc0000000u) >> 1, (0x10000u * 0x10001u) >> 8 },
    { 1u << 31 >> 31, (int)(1u << 31) >> 31 },
};
static int one = TOBYTE(0xff800000);
static unsigned two = (UINT32)(-8) >> 1;
static long long three = (UINT32)0xff800000 >> 3;
int main(void)
{
    unsigned i;
    int local = TOBYTE(0xff800000);
    for (i = 0; i < sizeof map / sizeof *map; i++) printf("%x %x\\n", map[i].start, map[i].end);
    printf("%x %x %llx %x\\n", one, two, three, local);
    return 0;
}
`);

// Descriptor 1 IS stdout: write(2) to it is output, not nothing, and lseek on it fails because it
// cannot seek, not because it does not exist. (Only write(), so that no stdio buffer is involved.)
C('write-to-the-standard-descriptors', `#include <unistd.h>
#include <errno.h>
#include <stdio.h>
int main(void)
{
    char buf[32];
    int n, r;
    write(1, "one\\n", 4);
    r = (int)lseek(1, 0, SEEK_CUR);
    n = sprintf(buf, "%d %d\\n", r, r == -1 && errno == EBADF);
    write(1, buf, n);
    return 0;
}
`);

C('rand-matches-the-reference', `#include <stdio.h>
#include <stdlib.h>

static void run(const char *what)
{
    int i;
    printf("%s:", what);
    for (i = 0; i < 8; i++) printf(" %d", rand());
    printf("\\n");
}

int main(void)
{
    long a, b, c;
    run("unseeded");
    srand(1);      run("seed 1");
    srand(0);      run("seed 0");
    srand(12345);  run("seed 12345");
    srand(2147483647); run("seed INT_MAX");
    /*
     * random() is the same generator in glibc; rand() is defined as calling it.
     *
     * One call per statement, and that is not style: passing three random() calls as three printf
     * arguments tests the ORDER THEY ARE EVALUATED IN, which C leaves unspecified. The first draft
     * of this case did exactly that and "failed" -- the same three values, reversed, because gcc
     * evaluates arguments right-to-left and PRISM left-to-right. Both are correct; the test was not.
     */
    srandom(42);
    a = random(); b = random(); c = random();
    printf("random after srandom(42): %ld %ld %ld\\n", a, b, c);
    printf("RAND_MAX %d\\n", RAND_MAX);
    return 0;
}
`);

/*
 * One parameter's address taken, and the others read through it: (&tx)[j] is .kkrieger's Mesh_Cube walking
 * tx, ty, tz. Undefined in C; the i386 stack layout in practice -- each parameter in order in its 4-byte slot,
 * a short widened to one, a double in two, a structure in place. A write through the pointer to an int
 * parameter is what it then holds by name (not to a short: gcc -O0 copies a narrow one to a local first).
 */
C('parameters-read-through-the-address-of-the-first', `#include <stdio.h>
struct srt { float s, r, t; };
static int walk(int tx, int ty, int tz, int flags) { int j, s = 0; for (j = 0; j < 3; j++) s = s * 100 + (&tx)[j]; return s + flags; }
static int mixed(int a, short b, double c, struct srt d, int e)
{
    int *p = &a;
    p[7] = 50;                                       /* e's slot */
    return a * 1000000 + p[1] * 10000 + b * 100 + (int)c + (int)d.t + e;   /* p[1]: b as pushed, widened */
}
int main(void)
{
    struct srt d = { 1, 2, 3 };
    printf("%d\\n", walk(8, 4, 1, 3));
    printf("%d\\n", mixed(10, -20, 30.5, d, 40));
    return 0;
}
`);

// GCC inline assembly as Doom 3 writes it: the clock-ticks template and the breakpoint.
C('gcc-asm-clock-ticks', `
#include <stdio.h>
#include <sys/time.h>
/* Doom 3's sys/linux/main.cpp Sys_GetClockTicks: push/pop %ebx, xor, cpuid, rdtsc, mov to "=r" outputs (with the
   clobbers it leaves out: the native build is a gcc 12 PIE, which needs them; PRISM reads them as it reads none). */
static double ticks(void) {
	unsigned long lo, hi;
	__asm__ __volatile__ (
		"push %%ebx\\n"
		"xor %%eax,%%eax\\n"
		"cpuid\\n"
		"rdtsc\\n"
		"mov %%eax,%0\\n"
		"mov %%edx,%1\\n"
		"pop %%ebx\\n"
		: "=r" (lo), "=r" (hi) : : "eax", "ecx", "edx" );	/* the clobbers id left out: gcc 12 needs them */
	return (double) lo + (double) 0xFFFFFFFF * hi;
}
/* ...and idlib/Lib.cpp's AssertFailed: int $0x03, here never reached */
static void trap(int t) { if (t) __asm__ __volatile__ ("int $0x03"); }
int main(void) {
	struct timeval tv;
	double a, b;
	gettimeofday(&tv, 0); a = ticks();
	gettimeofday(&tv, 0); b = ticks();
	trap(0);
	printf("counted %d, advanced %d\\n", a > 0, b > a);
	return 0;
}
`);

// The x87 control word as Wine's d3d9 tests (device.c set_fpu_cw, get_fpu_cw) set and read it. Each value is set
// before it is read: at entry the word is Visual C++'s 0x27f in PRISM, Linux's 0x37f under gcc.
C('gcc-asm-x87-control-word', `
#include <stdio.h>
static void set_cw(unsigned short cw) { __asm__ volatile ("fnclex"); __asm__ volatile ("fldcw %0" : : "m" (cw)); }
static unsigned short get_cw(void) { unsigned short cw = 0; __asm__ volatile ("fnstcw %0" : "=m" (cw)); return cw; }
int main(void) {
	set_cw(0xf60); printf("%#x\\n", get_cw());
	set_cw(0x7f); printf("%#x\\n", get_cw());
	set_cw(0x37f); printf("%#x\\n", get_cw());
	return 0;
}
`);

// ...and as PHP does: a size computed with its overflow (zend_multiply.h), the atomics of any width, and the libc
// calls it found missing.
C('gcc-asm-safe-address', `
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <arpa/inet.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <ctype.h>
static size_t safe(size_t nmemb, size_t size, size_t offset, int *overflow) {
	size_t res = nmemb, m_overflow = 0;
	if (offset == 0) __asm__ ("mull %3\\n\\tadcl $0,%1" : "=&a"(res), "=&d" (m_overflow) : "%0"(res), "rm"(size) : "cc");
	else __asm__ ("mull %3\\n\\taddl %4,%0\\n\\tadcl $0,%1" : "=&a"(res), "=&d" (m_overflow) : "%0"(res), "rm"(size), "rm"(offset) : "cc");
	*overflow = m_overflow != 0;
	return m_overflow ? 0 : res;
}
int main(void) {
	static const size_t v[][3] = { {3, 5, 0}, {3, 5, 7}, {0x10000, 0x10000, 0}, {0xffffffff, 1, 0}, {0xffffffff, 1, 1}, {0x7fffffff, 2, 1},
		{0x7fffffff, 2, 2}, {0xffffffff, 0xffffffff, 5}, {65535, 65537, 0}, {65535, 65537, 1}, {0, 9, 0} };
	static const char *a[] = { "1.2.3.4", "1.2.3", "01.2.3.4", "256.1.1.1", "::", "::1", "1::", "fe80::1:0:0:2", "1:2:3:4:5:6:7:8", "1:0:0:2:0:0:0:3",
		"::ffff:10.0.0.1", "::10.0.0.1", "1:2:3:4:5:6:7::", "1::2::3", "12345::", "1:2:3:4:5:6:7", "::1.2.3", "0:0:1::", ":1", "1:" };
	unsigned i; int o; char s[] = "a,b;;c", *save, *t, buf[64]; unsigned char b[16];
	unsigned char flag = 0, on = 1, was = 9, want = 1; int n = 5, m = 7, k;
	struct timeval x = { 3, 900000 }, y = { 1, 950000 }, z;
	for (i = 0; i < sizeof v / sizeof *v; i++) { size_t r = safe(v[i][0], v[i][1], v[i][2], &o); printf("%lu %d\\n", (unsigned long)r, o); }
	__atomic_exchange(&flag, &on, &was, __ATOMIC_SEQ_CST); __atomic_load(&n, &k, __ATOMIC_SEQ_CST); __atomic_store(&n, &m, __ATOMIC_SEQ_CST);
	printf("%d %d %d %d ", flag, was, k, n);
	on = 4; k = __atomic_compare_exchange(&flag, &want, &on, 0, 5, 5); printf("%d %d ", k, flag);
	k = __atomic_compare_exchange(&flag, &want, &on, 0, 5, 5); printf("%d %d %d\\n", k, flag, want);
	for (t = strtok_r(s, ",;", &save); t; t = strtok_r(NULL, ",;", &save)) printf("[%s]", t);
	explicit_bzero(s, sizeof s); printf(" %d %d%d%d\\n", s[0], !!isblank(' '), !!isblank('\\t'), !!isblank('a'));
	for (i = 0; i < sizeof a / sizeof *a; i++) {
		int f = strchr(a[i], ':') ? AF_INET6 : AF_INET, r = inet_pton(f, a[i], b);
		printf("%s %d %s\\n", a[i], r, r == 1 ? inet_ntop(f, b, buf, sizeof buf) : "-");
	}
	printf("%d\\n", inet_ntop(AF_INET, b, buf, 4) == NULL);
	timersub(&x, &y, &z); printf("%ld.%06ld ", (long)z.tv_sec, (long)z.tv_usec); timeradd(&x, &y, &z); printf("%ld.%06ld %d %d\\n", (long)z.tv_sec, (long)z.tv_usec, timercmp(&x, &y, <), timercmp(&x, &y, >));
	return 0;
}
`);

// Constant expressions are evaluated in their types: converted operands, unsigned wrap (PHP's zend_hash.c sizes an
// array by -HT_MIN_MASK). And `case` labels stacked or computed, in a function with and without a goto.
C('const-expr-unsigned', `
#include <stdio.h>
#define M ((unsigned)-2)
static const unsigned ub[-M] = { (unsigned)-1, (unsigned)-1 }, after[2] = { 7, 8 };
enum { A = -M, B = ~0u > 5, C1 = -1u / 2, D = -1 < 0u, E = (-1 / 2u) >> 4, F = (1 ? -1 : 0u) > 0, G = (unsigned char)300, H = -7 / 2, I = -7 % 3u,
       J = ~(unsigned char)0, K = -1 >> 1, L = (-1LL < 0u), N = (unsigned short)-1 > -1, O = (2u - 3 > 0) ? 4 : 5 };
static int f(int v) {
	int r = 0;
	switch (v) { case 1: case 2: case 3: r += 5; case 4: r++; break; default: case 9: r = 7; }
	for (;;) { if (v == 9) goto out; switch (v) { case 1: case 2: r += 50; break; case M + 6: r += 60; } v = 9; }
out:	return r;
}
int main(void) {
	int i;
	printf("%d %u %u %u %u\\n", (int)sizeof ub, ub[0], ub[1], after[0], after[1]);
	printf("%d %d %d %d %d %d %d %d %d %d %d %d %d %d\\n", A, B, C1, D, E, F, G, H, I, J, K, L, N, O);
	printf("%d %d\\n", (int)sizeof(1 ? (char)1 : (char)2), (1 ? -1 : 0u) > 0);
	for (i = 0; i < 11; i++) printf("%d ", f(i));
	printf("\\n");
	return 0;
}
`);

// Anonymous mappings unmapped in parts, as PHP's allocator does for a 2 MB chunk on a 2 MB boundary: 100 rounds
// in the 64 MB a program has here, every page zeroed and the kept ones intact.
C('mmap-partial', `
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#define MB (1024 * 1024)
static char *chunk(void) {
	size_t size = 2 * MB, align = 2 * MB, off; char *p = mmap(NULL, size + align - 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	if (p == MAP_FAILED) return NULL;
	off = (size_t)p & (align - 1);
	if (off) { off = align - off; munmap(p, off); p += off; align -= off; }
	if (align > 4096) munmap(p + size, align - 4096);
	return p;
}
int main(void) {
	char *keep[4], *p; int i, j, bad = 0;
	for (i = 0; i < 4; i++) { if (!(keep[i] = chunk())) return 1; memset(keep[i], i + 1, 2 * MB); }
	for (i = 0; i < 100; i++) {
		if (!(p = chunk())) { printf("exhausted at %d\\n", i); return 1; }
		bad += ((size_t)p & (2 * MB - 1)) != 0;
		for (j = 0; j < 2 * MB; j += 4096) bad += p[j] != 0;
		memset(p, 0x55, 2 * MB); munmap(p, 2 * MB);
	}
	for (i = 0; i < 4; i++) for (j = 0; j < 2 * MB; j++) bad += keep[i][j] != i + 1;
	printf("bad %d\\n", bad);
	return 0;
}
`);

// gotos emitted as labelled blocks and loops (src/backend/structure.js): forward out of nested loops,
// backward, one label both ways, into a switch's default and middle case, a C continue and break
// across the loops that adds, chained labels, a declaration before a switch's first case. gate-structure holds the shape; this, the answers.
C('gotos-structured', `#include <stdio.h>

/* forward out of nested loops */
static int fwd(int n) {
  int i, j, s = 0;
  for (i = 0; i < n; i++)
    for (j = 0; j < n; j++) {
      s += i * j;
      if (s > 50) goto done;
    }
  s = -1;
done:
  return s;
}

/* backward: a retry loop made of goto */
static int back(int x) {
  int tries = 0;
again:
  tries++;
  x = x * 3 + 1;
  if (x % 7) goto again;
  return tries * 1000 + x;
}

/* the same label reached forward and backward */
static int both(int n) {
  int s = 0;
  if (n < 0) goto mid;
  s += 100;
mid:
  s += n;
  n--;
  if (n > 0) goto mid;
  return s;
}

/* a core-like loop: prefix bytes restart the decode, unknown opcodes jump to default */
static int core(const unsigned char *code, int len) {
  int pc = 0, acc = 0, prefix = 0, steps = 0;
  while (pc < len) {
    prefix = 0;
restart:
    steps++;
    switch (code[pc++]) {
    case 0x66: prefix++; goto restart;
    case 0x01: acc += 1 + prefix; break;
    case 0x02:
      if (prefix > 1) goto illegal;
      acc *= 2;
      break;
    case 0x03: continue;          /* the while's continue, through the added loops */
    case 0x04: goto out;
    case 0x05:
      { int k; for (k = 0; k < 3; k++) { if (k == 1) continue; acc += k; } }
      break;
    default:
    illegal:
      acc -= 100;
      break;
    }
    acc += 10;
  }
  return acc * 1000 + steps;
out:
  return -acc;
}

/* into a middle case, with fallthrough from it */
static int midcase(int v) {
  int r = 0;
  switch (v) {
  case 1: r += 1; if (r) goto two;
  case 5: r += 50;
  two:
  case 2: r += 2;
  case 3: r += 3; break;
  }
  return r;
}

/* chained labels, and a do loop whose break must leave the do, not an added loop */
static int chain(int n) {
  int s = 0;
  do {
  a: b:
    s++;
    if (s < n) goto a;
    if (s == n) { s += 10; break; }
    goto b;
  } while (0);
  return s;
}

/* a declaration before the first case, in a function with a goto (ScummVM's format parser) */
static int predecl(const char *p) {
  int n = 0;
  while (*p) {
    switch (*p++) {
      int i;
    case 'd': i = *p++ - '0'; n += i; break;
    case '\\\\': goto literal;
    default:
    literal:
      n += 100;
    }
  }
  return n;
}

int main(void) {
  static const unsigned char prog[] = { 0x01, 0x66, 0x01, 0x66, 0x66, 0x02, 0x03, 0x02, 0x07, 0x05, 0x01, 0x04, 0x01 };
  printf("%d %d %d %d\\n", fwd(10), fwd(2), back(1), back(5));
  printf("%d %d\\n", both(4), both(-3));
  printf("%d %d\\n", core(prog, sizeof prog), core(prog, 11));
  printf("%d %d %d %d\\n", midcase(1), midcase(2), midcase(5), midcase(9));
  printf("%d %d\\n", chain(3), chain(1));
  printf("%d %d\\n", predecl("d3xd4"), predecl("\\\\\\\\d1"));
  return 0;
}
`);

// gotos INTO a statement, which structure.js now rewrites before structuring (CPython's ceval.c has
// each): a label at the start of an if chain's last else, reached from an earlier branch; a jump into
// nested ifs from a sibling statement (conditions forced, the statements before skipped); a jump from
// before a loop into its body; a forward jump over a label that backward gotos make a loop head (it
// hops from label to label). Each driven over enough inputs that every way in and out is taken.
C('complex-is-a-name', `#define _GNU_SOURCE
#include <stdio.h>
#include <math.h>
#include <time.h>
#include <unistd.h>
/* libxml2's xmlParseNCName: the word is <complex.h>'s, not the language's */
static int f(int x) {
  double complex = x;
  if (x) goto complex;
  return 1;
complex:
  return (int) complex * 2;
}
int main(void) {
  double n = NAN; time_t t = 951782400; char buf[32];
  printf("%d %d %d%d%d ", f(0), f(4), isunordered(n, 1.0) != 0, isunordered(1.0f, 2.0) != 0, isunordered(1.0, n) != 0);
  printf("%d%d%d%d ", isgreater(2.0, 1.0) != 0, isless(n, 1.0) != 0, islessgreater(n, 1.0) != 0, islessgreater(2.0, 1.0) != 0);
  printf("%d %.10s\\n", eaccess("/no/such", R_OK), ctime_r(&t, buf));
  return 0;
}`);

/*
 * A structure of one or two words copied and zeroed by value: CPython 3.15's _PyStackRef, a union of one
 * uintptr_t returned by value from every stack helper. The runtime copies 4 and 8 bytes with one load and
 * one store each (runtime.js copy/zero), so the copies here must still read their whole source first.
 */
C('struct-word-copy', `#include <stdio.h>
typedef union { unsigned bits; } ref;
typedef struct { int a, b; } pair;
static ref steal(void *p, int tag) { return (ref){ .bits = (unsigned)(unsigned long)p | (unsigned)tag }; }
static ref dup(ref r) { ref c = r; c.bits += 2; return c; }
static pair swap(pair p) { pair q = { p.b, p.a }; return q; }
typedef struct { short a, b; } half;
typedef struct { short a, b, c, d; } quarter;
static int dirty(void) { volatile int junk[16]; int i, s = 0; for (i = 0; i < 16; i++) junk[i] = -1 - i; for (i = 0; i < 16; i++) s += junk[i]; return s; }
static int partial(int v) { half h = { .a = (short)v }; quarter q = { .c = (short)v }; return h.a + h.b * 7 + q.a * 11 + q.b * 13 + q.c + q.d * 17; }
int main(void) {
  static int obj[4];
  ref stack[8];
  int i;
  for (i = 0; i < 8; i++) stack[i] = steal(&obj[i & 3], i & 1);
  for (i = 7; i > 0; i--) stack[i] = dup(stack[i - 1]);
  ref z = (ref){ 0 };
  stack[0] = z;
  unsigned h = 0;
  for (i = 1; i < 8; i++) h = h * 31 + (stack[i].bits - (unsigned)(unsigned long)obj);
  h = h * 31 + stack[0].bits;
  pair ps[3] = { { 1, 2 }, { 3, 4 }, { 5, 6 } };
  ps[1] = swap(ps[0]); ps[2] = ps[1]; ps[0] = swap(ps[2]);
  pair e = (pair){ 0 };
  int pz = dirty(); pz += partial(5); pz += dirty(); pz += partial(9);
  printf("%u %d %d %d %d %d %d %d %d %d\\n", h, pz, ps[0].a, ps[0].b, ps[1].a, ps[1].b, ps[2].a, ps[2].b, e.a, e.b);
  return 0;
}
`);

/*
 * The C surface CPython 3.15 reaches for: __builtin_types_compatible_p (Py_ARRAY_LENGTH's check), _Alignof,
 * _Static_assert (<assert.h>'s static_assert has its own cases, static-assert-*), the __atomic_*_n builtins at their operand's own width (pyatomic_gcc.h on 8, 16,
 * 64 bits and pointers), `?:` with a constant condition in a static initialiser (_Py_LATIN1_CHR), and glibc's
 * C-locale nl_langinfo, wcsrchr/wcstok/wcstol, clock_getres.
 */
C('c-surface-cpython315', `#include <stdio.h>
#include <stdint.h>
#include <assert.h>
#include <langinfo.h>
#include <locale.h>
#include <wchar.h>
#include <errno.h>
#include <time.h>
#define LEN(a) (sizeof(a) / sizeof((a)[0]) + 0 * sizeof(char[1 - 2 * __builtin_types_compatible_p(__typeof__(a), __typeof__(&(a)[0]))]))
_Static_assert(sizeof(int) == 4, "int");
struct S { char c; double d; long long q; };
static const int pick[] = { 1 ? 10 : 20, 0 ? 30 : 40, (sizeof(int) == 4) ? 50 : 60 };
static const char *const said[] = { 1 ? "yes" : "no" };
int main(void) {
  int arr[6];
  printf("len %u tc %d %d %d %d\\n", (unsigned)LEN(arr),
         __builtin_types_compatible_p(int, const int), __builtin_types_compatible_p(int, unsigned),
         __builtin_types_compatible_p(int *, int *), __builtin_types_compatible_p(char[3], char[3]));
  printf("align %u %u %u %u\\n", (unsigned)_Alignof(char), (unsigned)_Alignof(struct S), (unsigned)_Alignof(long long), (unsigned)_Alignof(double));
  uint8_t b = 250; uint16_t h = 65530; uint64_t q = 0xFFFFFFFFull; void *p = 0; int x = 7, e = 7;
  uint8_t ob = __atomic_fetch_add(&b, 10, 5);
  uint16_t oh = __atomic_fetch_add(&h, 10, 5);
  uint64_t oq = __atomic_fetch_add(&q, 1, 5);
  void *op = __atomic_exchange_n(&p, (void *)&x, 5);
  int ok = __atomic_compare_exchange_n(&x, &e, 9, 0, 5, 5);
  int ok2 = __atomic_compare_exchange_n(&x, &e, 11, 0, 5, 5);
  printf("atomics %u %u %u %u %llu %llu %d %d %d %d %d %d\\n", ob, b, oh, h, (unsigned long long)oq, (unsigned long long)q,
         op == 0, p == (void *)&x, ok, ok2, e, x);
  /* one atomic a statement: the order of printf's arguments is unspecified (gcc goes right to left) */
  int ld = __atomic_load_n(&x, 5);
  unsigned sf = __atomic_sub_fetch(&h, 1, 5);
  unsigned fo = __atomic_fetch_or(&b, 0x80, 5);
  unsigned fx = __atomic_fetch_xor(&b, 0xff, 5);
  printf("load %d sub %u or %u xor %u then %u\\n", ld, sf, fo, fx, b);
  printf("pick %d %d %d %s\\n", pick[0], pick[1], pick[2], said[0]);
  setlocale(LC_ALL, "C");
  printf("langinfo [%s] [%s] [%s] [%s] [%s] [%s] [%s]\\n", nl_langinfo(CODESET), nl_langinfo(RADIXCHAR), nl_langinfo(DAY_1),
         nl_langinfo(ABMON_12), nl_langinfo(D_T_FMT), nl_langinfo(YESEXPR), nl_langinfo(T_FMT_AMPM));
  wchar_t w[] = L"12,ab,,cd", *save, *t, *end;
  int n = 0;
  printf("wcsrchr %d\\n", (int)(wcsrchr(w, L',') - w));
  for (t = wcstok(w, L",", &save); t; t = wcstok(NULL, L",", &save)) n++;
  errno = 0;
  long v = wcstol(L"  -0x1F rest", &end, 16);
  int rest = (int)(end - L"  -0x1F rest");
  long big = wcstol(L"99999999999", &end, 10);
  printf("wcstok %d wcstol %ld %d %ld %d\\n", n, v, rest, big, errno == ERANGE);
  struct timespec r;
  int gr = clock_getres(CLOCK_MONOTONIC, &r);
  printf("getres %d %ld %ld\\n", gr, (long)r.tv_sec, r.tv_nsec);
  return 0;
}
`, { prismUnits: ['src/env/wide.c'] });

// swscanf over numbers and literal text, as Wine's d3d9 test reads a display's number out of its device name; vsscanf
// beneath it. A conversion past the text answers the matches made so far, an empty text EOF.
C('swscanf-numbers', `
#include <stdio.h>
#include <wchar.h>
int main(void) {
  unsigned int u = 0; int d = 0, e = 0; long l = 0; double f = 0;
  int n1 = swscanf(L"\\\\\\\\.\\\\DISPLAY12", L"\\\\\\\\.\\\\DISPLAY%u", &u);
  int n2 = swscanf(L"  -42 7 x", L"%d %ld %d", &d, &l, &e);
  int n3 = swscanf(L"3.25", L"%lf", &f);
  int n4 = swscanf(L"", L"%d", &d);
  int n5 = swscanf(L"\\\\\\\\.\\\\MONITOR3", L"\\\\\\\\.\\\\DISPLAY%u", &u);
  printf("%d %u | %d %d %ld | %d %g | %d | %d %u\\n", n1, u, n2, d, l, n3, f, n4, n5, u);
  return 0;
}
`, { prismUnits: ['src/env/wide.c'] });

/*
 * <assert.h>'s static_assert as glibc 2.36 decides it (__USE_ISOC11): absent under gcc -std=gnu89 alone,
 * present once _GNU_SOURCE (CPython's pyconfig.h) or _ISOC11_SOURCE asks. Both sides held to gcc.
 */
C('static-assert-gnu-source', `#define _GNU_SOURCE
#include <stdio.h>
#include <assert.h>
static_assert(sizeof(short) == 2, "short");
int main(void) {
#ifdef static_assert
  puts("static_assert defined");
#endif
  return 0;
}
`);
C('static-assert-isoc11-source', `#define _ISOC11_SOURCE
#include <stdio.h>
#include <assert.h>
int main(void) {
#ifdef static_assert
  puts("static_assert defined");
#else
  puts("static_assert absent");
#endif
  return 0;
}
`);
C('static-assert-gnu89', `#include <stdio.h>
#include <assert.h>
int main(void) {
#ifdef static_assert
  puts("static_assert defined");
#else
  puts("static_assert absent");
#endif
  return 0;
}
`);

// C11's _Alignas, by a number and by a type, several on one declaration, at file and block scope and on a
// member: CPython 3.15's PyObject header under C11 is `union { ...; _Alignas(N) _Alignas(char) char _aligner; }`.
C('alignas-c11', `#include <stdio.h>
#include <stddef.h>
struct ob { union { unsigned refcnt; _Alignas(8) _Alignas(char) char aligner; } u; void *type; };
struct mix { char c; _Alignas(double) char d; _Alignas(16) short s; char tail; _Alignas(long long) char ll; };
_Alignas(32) static char filebuf[5];
static int aligned(const void *p, unsigned n) { return ((unsigned long)p & (n - 1)) == 0; }
int main(void) {
  _Alignas(16) char local[3];
  char pad = 1;
  _Alignas(8) int two[2];
  printf("ob %u %u %u\\n", (unsigned)sizeof(struct ob), (unsigned)_Alignof(struct ob), (unsigned)offsetof(struct ob, type));
  printf("mix %u %u %u %u %u %u\\n", (unsigned)sizeof(struct mix), (unsigned)_Alignof(struct mix),
         (unsigned)offsetof(struct mix, d), (unsigned)offsetof(struct mix, s), (unsigned)offsetof(struct mix, tail),
         (unsigned)offsetof(struct mix, ll));
  printf("aligned %d %d %d %d\\n", aligned(filebuf, 32), aligned(local, 16), aligned(two, 8), pad);
  return 0;
}
`);

C('gotos-entered', `#include <stdio.h>

/* BINARY_ADD's shape: the last else's label reached from the first branch */
static int elsechain(int a, int b, int c) {
  int x = 0;
  if (a) {
    if (b) goto slow;
    x = 1;
  } else if (c) {
    x = 2;
  } else {
  slow:
    x += 30;
    x *= 2;
  }
  return x * 10 + a + b + c;
}

/* BINARY_SUBSCR's shape: the label IS the else branch */
static int elselabel(int a, int b) {
  int x = 5;
  if (a) { if (b) goto slow; x = 7; }
  else slow: x = x * 3 + b;
  return x;
}

/* LOAD_GLOBAL's shape: into two nested ifs, past a statement that must not run */
static int calls;
static int lookup(int v) { calls++; return v; }
static int nested(int fast, int g, int b) {
  int x = 0, r = 0;
  if (fast) {
    if (g) return 100 + g;
    goto error;
  }
  x = lookup(g);
  if (x == 0) {
    x = lookup(b);
    if (x == 0) {
    error:
      r = -1;
      x = 99;
    }
    r += 2;
  }
  return r * 1000 + x;
}

/* the throwflag shape: from before a loop into its body */
static int intoloop(int skip, int n) {
  int a = 0, b = 0;
  if (skip) { b = 50; goto mid; }
  for (;;) {
    a++;
    if (a > n) break;
  mid:
    b++;
    if (b > 55) break;
  }
  return a * 100 + b;
}

/* the fast_next_opcode shape: a forward goto over a loop-head label, in a loop body */
static int hop(const unsigned char *code, int len) {
  int pc = 0, acc = 0, err = 0, ticks = 0;
  while (pc < len) {
    if (++ticks % 4 == 0 && acc > 40) goto on_error;
  next:
    if (pc >= len) break;
    switch (code[pc++]) {
    case 1: acc += 3; goto next;
    case 2: acc *= 2; break;
    case 3: goto on_error;
    default: acc -= 1; break;
    }
    acc += 1;
  on_error:
    if (acc > 40 || code[pc - 1] == 3) { err++; acc /= 3; }
  }
  return acc * 100 + err;
}

/* ceval's JUMP_TO_PREDICTED: from a specialised case into the middle of the generic case's block,
   past statements the generic entry runs and the specialised one must not */
static int predicted(const unsigned char *code, int len) {
  int pc = 0, acc = 0, stats = 0, misses = 0;
  while (pc < len) {
    switch (code[pc++]) {
    case 1: {
      stats++;
      acc += 1000;
    predicted_add:;
      int k = code[pc - 1] + 1;
      acc += k * 3;
      break;
    }
    case 2: {
      if (acc & 1) { misses++; goto predicted_add; }
      acc += 7;
      break;
    }
    case 3: {
      int t = acc % 5;
      if (t > 2) { misses += 10; goto predicted_add; }
      acc -= t;
      break;
    }
    default: acc /= 2; break;
    }
  }
  return acc * 1000 + stats * 100 + misses;
}

/* sre's DO_JUMP: a "call" saves its place and jumps back to the top; the return label sits inside the
   opcode's case, under an if, and the exit's own switch jumps to it from outside the dispatch switch */
static int sre_like(const unsigned char *prog, int budget) {
  int stack[64], sp = 0, depth = 0, jump;
  unsigned acc = 0;   /* it wraps: unsigned, so the wrap is defined */
  const unsigned char *pc = prog;
entrance:;
  unsigned local = depth * 10;
dispatch:
  if (--budget < 0) return -1000;
  switch (*pc++) {
  case 1: acc += 1 + local; goto dispatch;
  case 2: {
      local = acc;
      if (depth < 3 && acc % 3 != 2) {
        stack[sp++] = (int)(pc - prog);
        stack[sp++] = 7;
        depth++;
        pc = prog + 1;
        goto entrance;
      ret7:
        acc = acc * 2 + local;
      }
      acc++;
      goto dispatch;
    }
  case 3: {
      if (depth < 2) {
        stack[sp++] = (int)(pc - prog);
        stack[sp++] = 9;
        depth++;
        goto entrance;
      ret9:
        acc -= 3;
      }
      goto dispatch;
    }
  case 4: acc *= 3; goto dispatch;
  default: goto exit;
  }
exit:
  if (sp == 0) return (int)(acc % 1000003);
  jump = stack[--sp];
  pc = prog + stack[--sp];
  depth--;
  switch (jump) {
  case 7: goto ret7;
  case 9: goto ret9;
  }
  return -1;
}

/* sre's REPEAT_ONE / BRANCH: the return label inside a while with a condition and inside a for without an
   initialiser, past a first call site and a declaration in a nested block that entering must skip */
static int sre_loops(const unsigned char *prog, int budget) {
  int stack[96], sp = 0, depth = 0, jump, count = 0, aux = 0;
  unsigned acc = 0;
  const unsigned char *pc = prog, *alt;
entrance:;
  unsigned local = depth * 7 + 1;
dispatch:
  if (--budget < 0) return -1000;
  switch (*pc++) {
  case 1: acc += local; goto dispatch;
  case 2:
    if (depth < 2) {
      stack[sp++] = (int)(pc - prog); stack[sp++] = count; stack[sp++] = 5; depth++;
      goto entrance;
    ret5:
      count = aux;
      acc ^= 0x55;
    }
    { unsigned scratch = acc * 3u; acc = scratch + 1; }
    count = 3;
    while (count > depth) {
      if (depth < 3) {
        stack[sp++] = (int)(pc - prog); stack[sp++] = count; stack[sp++] = 6; depth++;
        goto entrance;
      ret6:
        count = aux;
      }
      acc += (unsigned)count * 5u;
      count--;
    }
    goto dispatch;
  case 3: {
    alt = prog + 1;
    for (; *alt && *alt != 3; alt++) {
      if (depth < 2 && *alt == 1) {
        stack[sp++] = (int)(pc - prog); stack[sp++] = (int)(alt - prog); stack[sp++] = 8; depth++;
        goto entrance;
      ret8:
        alt = prog + aux;
        acc += 11;
      }
    }
    goto dispatch;
  }
  default: goto exit;
  }
exit:
  if (sp == 0) return (int)(acc % 1000003);
  jump = stack[--sp];
  aux = stack[--sp];
  pc = prog + stack[--sp];
  depth--;
  switch (jump) {
  case 5: goto ret5;
  case 6: goto ret6;
  case 8: goto ret8;
  }
  return -1;
}

int main(void) {
  static const unsigned char p1[] = { 1, 1, 2, 3, 2, 2, 1, 4, 2, 2, 3, 1, 1, 1, 2 };
  static const unsigned char p2[] = { 2, 1, 2, 1, 2, 1, 2, 3, 3, 1 };
  int a, b, c, h = 0;
  for (a = 0; a < 2; a++) for (b = 0; b < 2; b++) for (c = 0; c < 2; c++) h = h * 31 + elsechain(a, b, c);
  printf("elsechain %d\\n", h);
  for (a = 0; a < 2; a++) for (b = 0; b < 3; b++) printf("elselabel(%d,%d) = %d\\n", a, b, elselabel(a, b));
  for (a = 0; a < 2; a++) for (b = 0; b < 2; b++) for (c = 0; c < 2; c++) printf("nested(%d,%d,%d) = %d\\n", a, b, c, nested(a, b, c));
  printf("lookups %d\\n", calls);
  for (a = 0; a < 2; a++) for (b = 0; b < 70; b += 23) printf("intoloop(%d,%d) = %d\\n", a, b, intoloop(a, b));
  printf("hop %d %d\\n", hop(p1, sizeof p1), hop(p2, sizeof p2));
  printf("predicted %d %d\\n", predicted(p1, sizeof p1), predicted(p2, sizeof p2));
  {
    static const unsigned char s1[] = { 1, 2, 1, 4, 3, 1, 0 }, s2[] = { 4, 1, 2, 2, 3, 4, 1, 0 }, s3[] = { 3, 1, 3, 2, 0 };
    printf("sre_like %d %d %d\\n", sre_like(s1, 500), sre_like(s2, 500), sre_like(s3, 500));
    static const unsigned char l2[] = { 1, 2, 1, 3, 1, 2, 0 };
    printf("sre_loops %d %d %d\\n", sre_loops(s1, 5000), sre_loops(l2, 5000), sre_loops(s3, 5000));
  }
  return 0;
}
`);


// A case constant is converted to the promoted type of the controlling expression (6.8.4.2p5): unsigned ones
// from 2^31 up were written positive beside a discriminant in `|0`, and never met -- MAME 0.37b5 lost its
// memory handlers that way, and Rastan its sound. 64-bit ones keep every digit through the state machine.
C('switch-case-constants', `#include <stdio.h>
static int a(unsigned x){ switch(x){ case 0x80000000u: return 1; case 0xfffffff0u ... 0xfffffff2u: return 4; case 3: return 2; } return 3; }
static int n(unsigned x){ switch(x){ case -1: return 1; case -2: case -3: return 2; case 5: return 3; } return 0; }
static int l(long long x){ switch(x){ case 0x100000001LL: return 1; case 1: return 2; case -1: return 3; case 0x7fffffffffffffffLL: case 8: return 4; } return 0; }
static int ul(unsigned long long x){ switch(x){ case 0xffffffffffffffffULL: return 1; case 0xffffffffULL: return 2; case 0x8000000000000000ULL ... 0x8000000000000002ULL: return 3;} return 0; }
static int t(int x){ switch(x){ case 0x80000000: return 1; case 0xffffffff: return 2; case 0x100000003LL: return 5; } return 0; }
static int p(void *q){ switch((unsigned long)q){ case (unsigned long)-7: case (unsigned long)-6: return 1; case (unsigned long)-5: return 2;} return 0; }
static int uc(unsigned char x){ switch(x){ case 0xff: return 1; case -1: return 2; case 256: return 3; } return 0; }
static int g(unsigned x){ int i=0; again: switch(x){ case 0xffffffffu: i++; x=0x80000001u; goto again; case 0x80000001u: i+=10; if(i<30) goto again; return i; case 7: { case 0x90000000u: return 77; } } return i; }
static int h(unsigned x){ int r=0; switch(x){ case 1: r=1; if(r) goto far; break; case 2: r=5; break; far: case 0xf0000000u: r+=10; break; default: r=99; } return r; }
int main(void){ unsigned u[]={0x80000000u,0xfffffff0u,0xfffffff1u,0xfffffff2u,0xfffffff3u,3,4,5,0xffffffffu,0xfffffffeu,0xfffffffdu,0x80000001u,0x90000000u,7}; int i;
 for(i=0;i<14;i++) printf("%d%d%d%d%d ",a(u[i]),n(u[i]),t((int)u[i]),p((void*)(long)(int)u[i]),g(u[i]));
 long long v[]={0x100000001LL,1,-1,0x7fffffffffffffffLL,8,9,0xffffffffLL}; for(i=0;i<7;i++) printf("%d%d ",l(v[i]),ul(v[i]));
 for(i=0;i<4;i++) printf("%d ",ul(0x8000000000000000ULL+i)); for(i=-7;i<-3;i++) printf("%d ",p((void*)(long)i)); printf("%d %d %d %d %d %d %d\\n",uc(255),uc(0),uc(1),h(1),h(2),h(0xf0000000u),h(3)); return 0; }
`);

// A scalar local whose initialiser is in braces (C89 3.5.7: "optionally enclosed in braces"). Blender's
// Draw.c writes `PyGILState_STATE gilstate = {0};`; the slot path took it, a plain local crashed the emitter.
C('scalar-initialiser-in-braces', `#include <stdio.h>
typedef enum { OFF, ON } state;
int main(void)
{
    state s = {ON};
    int i = {41};
    double d = {2.5};
    char *p = {0};
    long long q = {-3};
    int *ip = {&i};
    unsigned char c = {300};
    printf("%d %d %g %d %lld %d %d\\n", (int)s, i + 1, d, p == 0, q, *ip, c);
    return 0;
}
`);

// strerror's words are glibc's, number for number (it was one fixed string: CPython reported ENOSYS as
// "No such file or directory"). perror writes to stderr, which this gate cannot compare (see above).
C('strerror-text', `#include <stdio.h>
#include <string.h>
#include <errno.h>
int main(void)
{
    int i;
    for (i = 0; i < 140; i++) printf("%d %s\\n", i, strerror(i));
    return 0;
}
`);

// fputs writes a C string's BYTES, one per character, as fprintf and fputc do: it encoded the string
// as UTF-8, so each byte above 0x7F became two. Read back from a file (this gate's oracle output is
// decoded text, which cannot carry such bytes).
// Labels as values (src/backend/cgoto.js), and the gotos structure.js took on with them.
C('gotos-computed', `#include <stdio.h>
/* threaded dispatch: direct entry, break/continue/return out of the block, shared arms, fallthrough */
static int run(const unsigned char *pc, int x) {
  static const void *const tab[] = { &&op_end, &&op_inc, &&op_add, &&op_loop, &&op_brk, &&op_ret, &&op_slow, &&op_sw, &&op_fall, &&op_inc2, &&op_cont };
  int acc = x, rounds = 0;
  for (;;) {
    int k = 0;
    if (rounds++ > 50) return -1;
    goto *tab[*pc++];
    {
      op_inc: op_inc2: acc++; goto *tab[*pc++];
      op_add: acc += *pc++; goto *tab[*pc++];
      op_loop: for (k = 0; k < 5; k++) { if (k == 3) break; if (k == 1) continue; acc += k; } goto *tab[*pc++];
      op_brk: if (acc > 10) break; goto *tab[*pc++];
      op_ret: if (acc & 1) return acc * 100; goto *tab[*pc++];
      op_slow: if (acc < 5) { acc += 7; goto shared; } acc--; goto *tab[*pc++];
      op_sw: switch (acc & 3) { case 0: acc += 1; break; case 1: acc += 2; case 2: acc += 3; goto shared; default: acc -= 1; } goto *tab[*pc++];
      op_fall: acc *= 2;
      shared: acc += 1000; goto *tab[*pc++];
      op_cont: acc += 3; continue;
      op_end: printf("end %d %d\\n", acc, k); return acc;
    }
  }
  return acc + rounds * 10000;
}
/* no dispatch in front: falls into the first label; a value kept in a variable; label difference */
static int fallin(int n) {
  void *next; int s = 0;
  { a: s += 1; next = &&b; goto *next; c: s += 100; if (n-- > 0) { next = &&a; goto *next; } return s; b: s += 10; next = n & 1 ? &&a : &&c; n--; goto *next; }
}
static int branches(int op, int v) {            /* one branch into another of the same if chain */
  int d;
  if (op == 0) { d = v * 2; if (v > 5) goto res; d = -1; }
  else if (op == 1) { d = v * 3; if (v == 2) goto slow; v++; res: d += v; }
  else { int t; slow: t = v + 1; d = t * 7; }
  return d;
}
static int nota(int a, int b) {
  if (a) { if (b) goto bad; a++; }
  if (a > 3) { int q = b; if (q) { bad: return a * 1000 + b; } return q + 5; }
  return a;
}
int main(void) {
  static const unsigned char p[][16] = { {1,2,5,3,0}, {1,1,6,5,0}, {7,7,7,7,7,0}, {8,4,0}, {9,2,20,4}, {10,1,10,1,5,0}, {6,6,6,7,5,8,0} };
  int i, j;
  for (i = 0; i < 7; i++) for (j = 0; j < 9; j++) printf("%d ", run(p[i], j));
  for (i = 0; i < 9; i++) printf("f%d ", fallin(i));
  for (i = 0; i < 3; i++) for (j = 0; j < 9; j++) printf("b%d n%d ", branches(i, j), nota(i * j, j & 1));
  printf("\\n"); return 0;
}
`);
// Two arrays growing in turn, neither at the heap's end when it grows: 2 MB live, 512 asked for in all.
C('heap-reuse', `#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int main(void)
{
    char *p[2] = { 0, 0 };
    int i, j, n = 0, bad = 0;
    for (i = 1; i <= 256; i++)
        for (j = 0; j < 2; j++) {
            p[j] = realloc(p[j], i * 4096);
            memset(p[j] + (i - 1) * 4096, i + 100 * j, 4096);
        }
    for (j = 0; j < 2; j++)
        for (i = 0; i < 256 * 4096; i++, n++)
            if (p[j][i] != (char)(i / 4096 + 1 + 100 * j)) bad++;
    free(p[0]); free(p[1]);
    printf("%d bytes, %d wrong\\n", n, bad);
    return 0;
}
`);
C('fputs-bytes', `#include <stdio.h>
int main(void)
{
    const char *name = "fputs-bytes.tmp";
    FILE *f = fopen(name, "wb");
    int c, n = 0;
    if (!f) return 1;
    fputs("\\xe4\\xff-a", f);
    fprintf(f, "%s|%c", "\\x80\\x9f", 0xe9);
    fputc(0xc3, f);
    fclose(f);
    f = fopen(name, "rb");
    while ((c = fgetc(f)) != EOF) { printf("%02x ", c); n++; }
    fclose(f);
    remove(name);
    printf("\\n%d bytes\\n", n);
    return 0;
}
`);

/*
 * A call gives the caller's stack pointer back EXACTLY. odd() and even() have 8-aligned frames (a
 * variadic call's buffer) of sizes 13 and 27, not multiples of 8: restoring "frame + size" instead of the
 * entry value let each round the pointer down a little more, and a loop calling them in turn walked
 * it down without bound -- QuickJS's stack guard fired in a flat loop. dyn() has no frame of its own
 * but alloca's: its allocation must be given back too. main's frame address is the shadow stack
 * pointer here, a constant under gcc.
 */
C('stack-pointer-restored', `#include <stdio.h>
#include <stdarg.h>
#include <alloca.h>
static void use(volatile void *p) { (void)p; }
static int vfirst(int n, ...) { va_list ap; int r; va_start(ap, n); r = va_arg(ap, int); va_end(ap); return r + n; }
static int odd(int x) { int r = vfirst(1, x); { char b[5]; use(b); } return r; }
static int even(int x) { int r = vfirst(2, x); { char b[19]; use(b); } return r; }
static int dyn(int n) { char *p = (char *)alloca(n); p[0] = (char)n; return p[0]; }
int main(void)
{
    char *before = (char *)__builtin_frame_address(0), *after;
    long i, s = 0;
    for (i = 0; i < 1000000; i++) s += odd((int)i & 7) + even((int)i & 3) + dyn(16 + ((int)i & 15));
    after = (char *)__builtin_frame_address(0);
    printf("sum %ld drift %ld\\n", s, (long)(before - after));
    return 0;
}
`);

/*
 * A LOCAL initialised through anonymous members. The automatic-storage walk dropped every unnamed
 * member, so D3DMATRIX's `{{{ ... }}}` (a union of an anonymous struct of sixteen floats and float
 * m[4][4]) left the whole matrix zero -- and Wine's test_pointsize drew its points nowhere. A file-scope
 * object took the other path and was right, which is why the static twin is here as the control.
 */
C('local-anonymous-members', `#include <stdio.h>
typedef struct M { union { struct { float _11, _12, _13, _14, _21, _22, _23, _24, _31, _32, _33, _34, _41, _42, _43, _44; }; float m[4][4]; }; } M;
struct S1 { int x, y; };
struct V { int a, b; union { int c, d; }; struct S1 s; };
struct W { int a; struct { int p, q; }; int z; };
struct B { unsigned u:3, v:3; union { short h; char ch[2]; }; int tail; };
static void show(const char *what, const M *x) { int i; printf("%s:", what); for (i = 0; i < 16; i++) printf(" %g", (&x->_11)[i]); printf("\\n"); }
int main(void)
{
    M local = {{{ 2.0f / 640.0f, 0.0f, 0.0f, 0.0f, 0.0f, -2.0f / 480.0f, 0.0f, 0.0f, 0.0f, 0.0f, 1.0f, 0.0f, -1.0f, 1.0f, 0.0f, 1.0f }}};
    static M stat = {{{ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16 }}};
    M flat = { 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16 };
    struct V v = {1, 2, 3, {4, 5}}, e = {1, 2, 3, 4, 5};
    struct W w = {1, 2, 3, 4}, wb = {1, {2, 3}, 4}, wd = {.q = 9, .z = 8};
    struct B b = {5, 6, {7}, 8};
    show("local", &local); show("static", &stat); show("flat", &flat);
    printf("m[3][0] %g m[1][1] %g\\n", local.m[3][0], local.m[1][1]);
    printf("v %d %d %d %d %d %d / e %d %d %d %d %d\\n", v.a, v.b, v.c, v.d, v.s.x, v.s.y, e.a, e.b, e.c, e.s.x, e.s.y);
    printf("w %d %d %d %d / wb %d %d %d %d / wd %d %d %d %d\\n", w.a, w.p, w.q, w.z, wb.a, wb.p, wb.q, wb.z, wd.a, wd.p, wd.q, wd.z);
    printf("b %u %u %d %d\\n", b.u, b.v, b.h, b.tail);
    return 0;
}
`);

C('a string leaves zeros after it in a local array', `
#include <stdio.h>
#include <string.h>
struct S { int a; char s[7]; int z; };
int dirty(int c) { char x[400]; memset(x, c, sizeof x); return x[c]; }
int count(const char *b, int n) { int i, k = 0; for (i = 0; i < n; i++) k += b[i] != 0; return k; }
int a(void) { char h[64], b[9] = "", c[5] = "ab", d[3] = "abc", e[300] = "long"; h[0] = 0; return count(b, 9) * 1000 + count(c, 5) * 100 + count(d, 3) * 10 + count(e, 300); }
int b(void) { char b[9] = { "xy" }; char m[3][6] = { "one", "", "three" }; return count(b, 9) * 100 + count(m[0], 18); }
int c(void) { struct S s = { 1, "abc", 2 }, t[2] = { { 3, "", 4 }, { 5, "z", 6 } }; return count(s.s, 7) * 10 + count(t[0].s, 7) + count(t[1].s, 7) + s.z * 100; }
int main(void) {
    dirty(3); printf("%d ", a()); dirty(5); printf("%d ", b()); dirty(7); printf("%d\\n", c());
    return 0;
}
`);

const active = cases.filter(c => !FILTER || c.name.includes(FILTER));
console.log(version());
console.log(`gate-run: ${active.length} cases\n`);

const ref = referenceCases(active.map((c) => ({ files: { 'r.c': c.src }, cmd: 'gcc -std=gnu89 -w -o r r.c -lm 2>&1 && ./r' })));

let pass = 0;
const fails = [];

for (const [n, c] of active.entries()) {
  const g = ref[n];

  let got, js;
  try {
    const root = dirname(dirname(fileURLToPath(import.meta.url)));
    const src = [c.src, ...c.prismUnits.map((u) => readFileSync(join(root, u), 'utf8'))].join('\n');
    const prog = compile(src, { file: `r${n}.c` });
    js = prog.src;
    got = prog.run();
  } catch (e) {
    fails.push({ c, why: `PRISM: ${e.message.split('\n')[0]}` });
    continue;
  }

  // gcc's stdout arrives split on newlines and rejoined, so compare the same normalisation.
  if (c.expectJs && !c.expectJs.test(js)) { fails.push({ c, why: `emitted JavaScript lacks ${c.expectJs}` }); continue; }
  const ourOut = got.stdout.replace(/\n$/, '');
  const refOut = g.out.replace(/\n$/, '');
  if (ourOut === refOut && got.code === g.rc) {
    pass++;
    if (VERBOSE) console.log(`  ok   ${c.name}`);
    continue;
  }
  fails.push({
    c,
    why: got.code !== g.rc && ourOut === refOut
      ? `exit status: prism=${got.code} gcc=${g.rc}`
      : `stdout differs (exit prism=${got.code} gcc=${g.rc})\n` +
        `    prism: ${JSON.stringify(ourOut)}\n    gcc  : ${JSON.stringify(refOut)}`,
  });
}

console.log(`${pass}/${active.length} programs behave identically to a native i386 build`);
if (fails.length) {
  console.log(`\n${fails.length} failing:\n`);
  for (const f of fails) console.log(`--- ${f.c.name}\n    ${f.why}\n`);
  process.exit(1);
}
