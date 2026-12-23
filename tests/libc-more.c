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

int main(void) { maths(); strings(); files(); return 0; }
