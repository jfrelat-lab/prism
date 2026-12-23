/*
 * libc-more.c -- the C library functions Perl 5.40.1 asked for, each on its edges, printed: what
 * tools/gate-libc-more.mjs compares with i386 glibc.
 */
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>
#include <fenv.h>
#include <errno.h>
#include <locale.h>
#include <dirent.h>
#include <endian.h>
#include <netdb.h>
#include <stdalign.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <fcntl.h>
#include <time.h>
#include <utime.h>
#include <sys/time.h>
#include <unistd.h>
#include <wctype.h>
#include <sys/stat.h>
#include <sys/types.h>

static const double X[] = { 0.0, -0.0, 1, -1, 0.5, 1.5, 2.5, -2.5, 3, 7.75, -100.25, 1e300, -1e300, 1e-310, 5e-324, 2.2250738585072014e-308,
    9.2e18, 1e19, 4294967296.5, HUGE_VAL, -HUGE_VAL };
#define N(a) (int)(sizeof (a) / sizeof *(a))

/*
 * remquo's quotient, sign and three bits. The oracle's emulator leaves fprem1's quotient bits at zero (fprem's are
 * there), so natively it is computed: exact here, the operands being quarters under 200. Built with -DOWN_QUOTIENT,
 * the function's own answer.
 */
static int quotient(double x, double y, int q)
{
    if (!(fabs(x) < 200 && fabs(y) >= 0.5 && fabs(y) < 200)) return 0;
#ifdef OWN_QUOTIENT
    return q;
#else
    return (int)rint(x / y) % 8;
#endif
}

static void maths(void)
{
    static const int e[] = { 0, 1, -1, 1023, -1074, 2100, -2100 };
    double nn = nan("");
    for (int i = 0; i < N(X); i++) {
        double x = X[i];
        int a, b;
        errno = 0; double l = logb(x); a = errno;
        errno = 0; int il = ilogb(x); b = errno;
        printf("%.17g: logb %.17g %d ilogb %d %d class %d %d sign %d normal %d", x, l, a, il, b, fpclassify(x), fpclassify((float)x), !!signbit(x), !!isnormal(x));
        printf(" ll %lld %lld next %.17g\n", llrint(x), llround(x), nexttoward(x, 1.0L));
        for (int j = 0; j < N(e); j++) printf(" %.17g %.17g", scalbn(x, e[j]), scalbln(x, e[j]));
        puts("");
        for (int j = 0; j < N(X); j++) { int q = 99; double r = remquo(x, X[j], &q); if (r == r) printf(" %.17g/%d", r, quotient(x, X[j], q)); else printf(" nan"); }
        puts("");
    }
    printf("nan: class %d ilogb %d normal %d, llround(0.49999999999999994) %lld\n", fpclassify(nn), ilogb(nn), !!isnormal(nn), llround(0.49999999999999994));
    printf("round %d %d %d\n", fegetround(), fesetround(FE_TONEAREST), fesetround(12345) != 0);
}

static void strings(void)
{
    static const char hay[] = "abcabcabd\0xyz";
    char buf[8];
    wchar_t wc = 0;
#define AT(p) ((p) ? (int)((const char *)(p) - hay) : -1)
    printf("memmem %d %d %d %d %d %d\n", AT(memmem(hay, 13, "abd", 3)), AT(memmem(hay, 13, "d\0x", 3)), AT(memmem(hay, 13, "z", 1)),
        AT(memmem(hay, 12, "z", 1)), AT(memmem(hay, 13, "", 0)), AT(memmem(hay, 2, "abc", 3)));
    printf("memrchr %d %d %d %d\n", AT(memrchr(hay, 'a', 13)), AT(memrchr(hay, 'a', 6)), AT(memrchr(hay, 'q', 13)), AT(memrchr(hay, 'a', 0)));
    printf("strxfrm %d", (int)strxfrm(buf, "hello", 8)); printf(" %s %d\n", buf, (int)strxfrm(NULL, "longer than it", 0));
    int k = mbtowc(&wc, "A", 1); printf("mb %d %d", k, (int)wc); printf(" %d %d %d %d", mbtowc(NULL, "", 1), mbtowc(&wc, "x", 0), k = wctomb(buf, L'z'), 0); printf(" %d", buf[0]); printf(" %d\n", wctomb(NULL, 0));
    printf("tow %d %d %d %d\n", (int)towupper('q'), (int)towupper('1'), (int)towlower('Q'), (int)towlower(200));
    struct lconv *l = localeconv();
    printf("lconv %d %d %d %d %d %d %d %d", l->int_frac_digits, l->frac_digits, l->p_cs_precedes, l->p_sep_by_space, l->n_cs_precedes, l->n_sep_by_space, l->p_sign_posn, l->n_sign_posn);
    printf(" %d %d %d %d %d %d size %d\n", l->int_p_cs_precedes, l->int_p_sep_by_space, l->int_n_cs_precedes, l->int_n_sep_by_space, l->int_p_sign_posn, l->int_n_sign_posn, (int)sizeof *l);
}

static void files(void)
{
    char name[16];
    struct stat st;
    mkdir("d", 0755);
    for (int i = 0; i < 5; i++) { sprintf(name, "d/f%d", i); FILE *f = fopen(name, "w"); fputs("0123456789", f); fclose(f); }
    int a = truncate("d/f1", 4), b = truncate("d/f2", 20), c = truncate("d/none", 1);
    printf("truncate %d %d %d", a, b, c);
    stat("d/f1", &st); printf(" %d", (int)st.st_size); stat("d/f2", &st); printf(" %d\n", (int)st.st_size);
    /* the order is the file system's: only that a seek comes back to the same entry */
    DIR *d = opendir("d");
    char at[8][256]; long pos[8]; int n = 0, same = 0;
    struct dirent *e;
    while (pos[n] = telldir(d), e = readdir(d)) strcpy(at[n++], e->d_name);
    for (int i = n - 1; i >= 0; i--) { seekdir(d, pos[i]); e = readdir(d); same += e && !strcmp(e->d_name, at[i]); }
    rewinddir(d); e = readdir(d);
    printf("dir %s, first again %d\n", same == n ? "every seek came back" : "LOST", e && !strcmp(e->d_name, at[0]));
    closedir(d);
    setenv("ONE", "1", 1); clearenv(); printf("env %d", getenv("ONE") == NULL); setenv("TWO", "2", 1); printf(" %s\n", getenv("TWO"));
    setlinebuf(stdout);
}

/* fchdir, link and symlink, the mode bits, and the five ways of setting a file's times */
static void attributes(void)
{
    struct stat st;
    char buf[32] = "";
    int fd = open("d", O_RDONLY), k;
    printf("fchdir %d", fchdir(fd)); printf(" %d", access("f1", F_OK)); printf(" %d", chdir("..")); printf(" %d", fchdir(99)); printf(" %d\n", errno); close(fd);
    printf("link %d", link("d/f1", "hard")); stat("hard", &st); printf(" %d", (int)st.st_nlink);
    printf(" %d", symlink("d/f1", "soft")); k = readlink("soft", buf, 31); printf(" %d %s", k, buf); printf(" %d", link("none", "x")); printf(" %d\n", errno);
    umask(027); close(open("masked", O_CREAT | O_WRONLY, 0666)); stat("masked", &st); printf("mode %o %o", umask(022), st.st_mode & 07777);
    chmod("hard", 0640); stat("hard", &st); printf(" %o", st.st_mode & 07777); fd = open("hard", O_RDWR); fchmod(fd, 0600); fstat(fd, &st); printf(" %o\n", st.st_mode & 07777);
    struct utimbuf ut = { 1000, 2000 };
    struct timeval tv[2] = { { 3000, 500000 }, { 4000, 250000 } };
    struct timespec ts[2] = { { 5000, 0 }, { 0, UTIME_OMIT } };
    utime("hard", &ut); stat("hard", &st); printf("times %ld %ld", (long)st.st_atime, (long)st.st_mtime);
    utimes("hard", tv); stat("hard", &st); printf(" %ld %ld.%ld", (long)st.st_atime, (long)st.st_mtime, st.st_mtim.tv_nsec / 1000000);
    futimens(fd, ts); stat("hard", &st); printf(" %ld %ld", (long)st.st_atime, (long)st.st_mtime);
    utime("hard", NULL); stat("hard", &st); printf(" now %d", labs((long)st.st_mtime - (long)time(NULL)) < 5); printf(" %d", utime("none", NULL)); printf(" %d\n", errno);
}

static void calendar(void)
{
    static const char *zones[] = { "UTC0", "GMT-5", "GMT+5", "EST5EDT,M3.2.0,M11.1.0", "CET-1CEST,M3.5.0,M10.5.0/3", "NZST-12NZDT,M9.5.0,M4.1.0/3", "<+0330>-3:30", "XYZ3ABC,J60/0,300/1:30", "nonsense" };
    static const time_t at[] = { 0, -1, -1296000, -2147483647 - 1, 2147483647, 1111892400, 1130634000, 1700000000, 1172718000, 1204254000, 951868800 };
    char buf[80];
    for (int z = 0; z < 9; z++) {
        setenv("TZ", zones[z], 1); tzset();
        for (int i = 0; i < 11; i++) {
            struct tm t = *localtime(&at[i]), u;
            strftime(buf, sizeof buf, "%Y-%m-%d %H:%M:%S %Z", &t);
            u = t;                                  /* tm_isdst kept: with -1, which of two hours of the same name is glibc's guess */
            printf("%s %d %d %s%s%s", buf, t.tm_yday, t.tm_isdst, i > 3 ? (mktime(&u) == at[i] ? "=" : "~") : "", t.tm_zone, i % 2 ? "\n" : " | ");
        }
        printf("\n");
    }
    unsetenv("TZ");
    printf("%s", asctime(gmtime(&at[2])));
}

static void digits(void)
{
    static const double v[] = { 2.5, 3.5, 0.125, 0.375, 25, 35, 1.005, 1e22, 5e-324, 1.7976931348623157e308, 9.5, 99.5, -2.5, 0.5, 1e23, 0 };
    for (int i = 0; i < 16; i++) {
        printf("%.0e %.1e %.1g %.2g %#.3g|", v[i], v[i], v[i], v[i], v[i]);
        printf("%.120g|%.110e\n", v[i], v[i]);
    }
    printf("%.800g\n%.1100e\n", 5e-324, 2.2250738585072014e-308);
}

static const long aligns[] = { _Alignof(char), _Alignof(int), _Alignof(double), alignof(long long) };

static void format(void)
{
    static const char *conv[] = { "%C %D %e %F %g %G %h %I %k %l %n%P %r %R %t %T %u %U %V %W %w %j", "%c|%x|%X|%p|%s|%z|%Z|%y|%%|%Ey|%Od|%Q", "%-d|%_H|%03d|%10Y|%^a|%#Z|%^B|%#p|%-I|%_5m|%_j|%-j|%012s|%5a|%e|%_e|%0e" };
    static const time_t at[] = { 1784041445, 0, 1104537600, 1230768000, 1262304000, 1293840000, 1325376000, 951782400, 978220800, -86400 };
    char buf[400];
    setenv("TZ", "CET-1CEST,M3.5.0,M10.5.0/3", 1); tzset();
    for (int i = 0; i < 10; i++) for (int k = 0; k < 3; k++) { strftime(buf, sizeof buf, conv[k], localtime(&at[i])); puts(buf); }
    printf("%d %d\n", (int)strftime(buf, 5, "%Y", gmtime(&at[0])), (int)strftime(buf, 4, "%Y", gmtime(&at[0])));
}

static void more(void)
{
    char h[64], s[16], b[9] = "", *m;
    struct sockaddr_in a = { 0 };
    int fd, k;
    printf("align %ld %ld %ld %ld\n", aligns[0], aligns[1], aligns[2], aligns[3]);
    printf("endian %x %x %x %llx %llx %x\n", htobe16(0x1234), htobe32(0x12345678), htole32(0x12345678), htobe64(0x123456789abcdef0ULL), htole64(5ULL), be16toh(0xff01));
    for (double x = -7; x < 30; x += 0.61) printf("%.13g %.13g|", erf(x), erfc(x));
    printf("%g %g %g %g\n", erf(0.0), erf(1e-310), erfc(INFINITY), erf(-INFINITY));
    a.sin_family = AF_INET; a.sin_port = htons(80); a.sin_addr.s_addr = htonl(0x7f000001);
    k = getnameinfo((struct sockaddr *)&a, sizeof a, h, sizeof h, s, sizeof s, NI_NUMERICHOST | NI_NUMERICSERV); printf("name %d %s %s", k, h, s);
    k = getnameinfo((struct sockaddr *)&a, sizeof a, h, sizeof h, s, sizeof s, 0); printf(" %d %s %s", k, h, s);
    printf(" %d", getnameinfo((struct sockaddr *)&a, sizeof a, h, 4, NULL, 0, NI_NUMERICHOST));
    struct hostent *e = gethostbyname("localhost"); printf(" %s %d %d %s", e->h_name, e->h_addrtype, e->h_length, inet_ntoa(*(struct in_addr *)e->h_addr));
    e = gethostbyname("10.1.2.3"); printf(" %s %s\n", e->h_name, inet_ntoa(*(struct in_addr *)e->h_addr_list[0]));
    fd = open("map", O_RDWR | O_CREAT, 0600); write(fd, "mapped file", 11);
    m = mmap(NULL, 11, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0); printf("mmap %.11s", m); m[0] = 'M'; msync(m, 11, MS_SYNC); pread(fd, b, 8, 0); printf(" %s", b);
    munmap(m, 11); m = mmap(NULL, 100, PROT_READ, MAP_PRIVATE, fd, 0); printf(" %s %d", m, m[50]); printf(" %d", mmap(NULL, 5, PROT_READ, MAP_PRIVATE, fd, 3) == MAP_FAILED); printf(" %d", errno);
    printf(" %d", mmap(NULL, 5, PROT_READ, MAP_PRIVATE, 77, 0) == MAP_FAILED); printf(" %d\n", errno);
    k = fcntl(fd, F_DUPFD, 20); printf("dupfd %d", k); printf(" %d", fcntl(k, F_GETFD)); k = fcntl(fd, F_DUPFD_CLOEXEC, 30); printf(" %d %d\n", k, fcntl(k, F_GETFD));
}

extern char **environ;
static void show(const char *when) { char **e; printf("%s:", when); for (e = environ; e && *e; e++) printf(" %s", *e); printf("\n"); }

/* environ is the environment: what the library changes shows in it, and an array put there is what the library reads */
static void environment(void)
{
    static char *other[] = { "X=9", "TZ=ABC-2", "X=10", NULL };
    time_t zero = 0;
    char *p;
    show("start"); printf("%s\n", getenv("B")); p = getenv("A");
    setenv("B", "deux", 1); setenv("B", "zwei", 0); setenv("C", "", 1); putenv("D=4=4"); show("set"); printf("%s %d\n", p, getenv("C") && !*getenv("C"));
    unsetenv("A"); putenv("D"); show("unset"); printf("%d\n", getenv("A") == NULL);
    environ = other; show("other"); printf("%s %d", getenv("X"), localtime(&zero)->tm_hour); setenv("Y", "1", 1); show(" and"); clearenv(); show("clear"); printf("%d %d\n", open("", O_RDONLY), errno);
}

int main(void) { environment(); maths(); strings(); files(); attributes(); calendar(); digits(); format(); more(); return 0; }
