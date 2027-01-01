/*
 * libc-c99.c -- the C99 and POSIX 2008 pieces libstdc++ 4.9's headers name (<clocale>, <cstdlib>, <cwchar>),
 * each on its edges, printed: what tools/gate-libc-c99.mjs compares with i386 glibc in its C locale.
 */
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <locale.h>
#include <stdarg.h>
#include <time.h>
#include <wchar.h>

static void show(const char *what, const wchar_t *w)
{
    printf("%s [", what);
    for (; *w; w++) printf(*w < 128 && *w >= 32 ? "%c" : "\\x%x", (unsigned)*w);
    printf("]\n");
}

static int wsn(wchar_t *d, size_t n, const wchar_t *fmt, ...)
{
    va_list ap; int r;
    va_start(ap, fmt); r = vswprintf(d, n, fmt, ap); va_end(ap);
    return r;
}

static int wss(const wchar_t *s, const wchar_t *fmt, ...)
{
    va_list ap; int r;
    va_start(ap, fmt); r = vswscanf(s, fmt, ap); va_end(ap);
    return r;
}

static int nfs(FILE *f, const char *fmt, ...)
{
    va_list ap; int r;
    va_start(ap, fmt); r = vfscanf(f, fmt, ap); va_end(ap);
    return r;
}

static void never(void) { printf("atexit ran\n"); }

int main(void)
{
    int i;
    /* <locale.h>, POSIX 2008: only the C locale exists, under its three names */
    {
        const char *names[] = { "C", "POSIX", "", "pt_BR.UTF-8", "xx" };
        for (i = 0; i < 5; i++) {
            locale_t l;
            errno = 0;
            l = newlocale(LC_ALL_MASK, names[i], (locale_t)0);
            printf("newlocale(%s) %s errno %d\n", names[i], l ? "handle" : "NULL", errno);
            if (l) {
                locale_t d = duplocale(l), old = uselocale(l);
                printf("  dup %s, uselocale was global %d, now same %d\n", d ? "handle" : "NULL", old == LC_GLOBAL_LOCALE, uselocale((locale_t)0) == l);
                uselocale(old);
                printf("  back to global %d\n", uselocale((locale_t)0) == LC_GLOBAL_LOCALE);
                freelocale(d); freelocale(l);
            }
        }
        printf("masks %d %d %d\n", LC_CTYPE_MASK, LC_NUMERIC_MASK, LC_ALL_MASK != 0);
    }
    /* <stdlib.h>, C99 */
    {
        long long n[] = { 7, -7, 9000000000LL, -9000000000LL, 1 }, d[] = { 2, 2, -7, 7, -3 };
        for (i = 0; i < 5; i++) { lldiv_t q = lldiv(n[i], d[i]); printf("lldiv %lld %lld: %lld %lld\n", n[i], d[i], q.quot, q.rem); }
        const char *s[] = { "  -9223372036854775808", "9223372036854775807", "12abc", "", "+0x10", "-0" };
        for (i = 0; i < 6; i++) printf("atoll(%s) %lld\n", s[i], atoll(s[i]));
        const char *f[] = { "1.5", "-0x1p-3", "1e300", "nan", " 2.5e-3x", "inf" };
        for (i = 0; i < 6; i++) { char *e; errno = 0; long double v = strtold(f[i], &e); printf("strtold(%s) %.17g end %d errno %d\n", f[i], (double)v, (int)(e - f[i]), errno); }
    }
    /* <stdio.h>, C99's vfscanf */
    {
        FILE *t = tmpfile();
        int a = 0, b = 0; double x = 0; char w[16] = "";
        fputs("12 0x1f 3.25 word tail", t); rewind(t);
        printf("vfscanf %d:", nfs(t, "%d %i %lf %15s", &a, &b, &x, w));
        printf(" %d %d %g %s\n", a, b, x, w);
        printf("vfscanf at the end %d\n", nfs(t, "%d", &a));
        fclose(t);
    }
    /* <wchar.h>: the string functions */
    {
        wchar_t buf[32];
        wcscpy(buf, L"abc"); wcsncat(buf, L"defgh", 3); show("wcsncat", buf);
        wcsncat(buf, L"", 5); show("wcsncat empty", buf);
        printf("wcsspn %u wcscspn %u\n", (unsigned)wcsspn(L"aabbc", L"ab"), (unsigned)wcscspn(L"xyzab", L"ba"));
        printf("wcsspn none %u wcscspn none %u\n", (unsigned)wcsspn(L"xyz", L"ab"), (unsigned)wcscspn(L"xyz", L"ab"));
        printf("wcspbrk %d null %d\n", (int)(wcspbrk(L"hello", L"lo") - L"hello" >= 0), wcspbrk(L"hello", L"xz") == NULL);
        const wchar_t *h = L"a needle in a haystack";
        printf("wcsstr %d %d %d %d\n", (int)(wcsstr(h, L"needle") - h), (int)(wcsstr(h, L"a") - h), wcsstr(h, L"pin") == NULL, wcsstr(h, L"") == h);
        printf("wcscoll %d %d %d\n", wcscoll(L"abc", L"abd") < 0, wcscoll(L"b", L"a") > 0, wcscoll(L"same", L"same"));
    }
    /* the numeric conversions, with where they stop */
    {
        const wchar_t *s[] = { L"  123xyz", L"-1", L"0x7fffffff", L"4294967296", L"z", L"" };
        for (i = 0; i < 6; i++) {
            wchar_t *e; errno = 0;
            unsigned long u = wcstoul(s[i], &e, 0);
            printf("wcstoul #%d %lu end %d errno %d\n", i, u, (int)(e - s[i]), errno);
            errno = 0;
            long long ll = wcstoll(s[i], &e, 0);
            printf("wcstoll #%d %lld end %d errno %d\n", i, ll, (int)(e - s[i]), errno);
            errno = 0;
            unsigned long long ull = wcstoull(s[i], &e, 16);
            printf("wcstoull #%d %llu end %d errno %d\n", i, ull, (int)(e - s[i]), errno);
        }
        const wchar_t *f[] = { L"1.25", L" -3e-2z", L"1e999", L"0x1.8p1", L"nan(12)", L".", L"2.5\xe9" };
        for (i = 0; i < 7; i++) {
            wchar_t *e; errno = 0;
            double d = wcstod(f[i], &e);
            printf("wcstod #%d %.17g end %d errno %d\n", i, d, (int)(e - f[i]), errno);
            float g = wcstof(f[i], &e);
            printf("wcstof #%d %.9g end %d\n", i, (double)g, (int)(e - f[i]));
            long double ld = wcstold(f[i], &e);
            printf("wcstold #%d %.17g end %d\n", i, (double)ld, (int)(e - f[i]));
        }
    }
    /* multibyte strings: the C locale is ASCII, and 0xE9 is no character in it */
    {
        wchar_t w[8]; char c[8];
        const char *src = "hi!";
        size_t n = mbsrtowcs(w, &src, 8, NULL);
        printf("mbsrtowcs %u src null %d\n", (unsigned)n, src == NULL); show("  got", w);
        const char *six = "abcdef";
        src = six;
        n = mbsrtowcs(w, &src, 3, NULL);
        printf("mbsrtowcs short %u advanced %d\n", (unsigned)n, (int)(src - six));
        const char *bad = "ab\xe9";
        src = bad;
        errno = 0; n = mbsrtowcs(w, &src, 8, NULL);
        printf("mbsrtowcs 0xE9 %d errno %d stopped at %d\n", (int)n, errno, (int)(src - bad));
        printf("mbsrtowcs length %u\n", (unsigned)mbsrtowcs(NULL, (src = "four", &src), 0, NULL));
        const wchar_t *ws = L"ok";
        n = wcsrtombs(c, &ws, 8, NULL);
        printf("wcsrtombs %u [%s] src null %d\n", (unsigned)n, c, ws == NULL);
        const wchar_t *euro = L"a\x20ac";
        ws = euro;
        errno = 0; n = wcsrtombs(c, &ws, 8, NULL);
        printf("wcsrtombs euro %d errno %d stopped at %d\n", (int)n, errno, (int)(ws - euro));
        ws = L"length";
        printf("wcsrtombs length %u\n", (unsigned)wcsrtombs(NULL, &ws, 0, NULL));
    }
    /* formatted wide text */
    {
        wchar_t b[40];
        printf("swprintf %d", swprintf(b, 40, L"%d|%5.2f|%s|%c|%x", -42, 3.14159, "nar", 'q', 255)); show("", b);
        printf("swprintf too long %d\n", swprintf(b, 4, L"%s", "abcdef"));
        printf("swprintf exactly %d\n", swprintf(b, 4, L"%s", "abc"));
        printf("swprintf one over %d\n", swprintf(b, 4, L"%s", "abcd"));
        printf("swprintf fits %d", swprintf(b, 5, L"%s", "abcd")); show("", b);
        printf("vswprintf %d", wsn(b, 40, L"%+05d %-4s|%%", 7, "ab")); show("", b);
        printf("swprintf 0xE9 arg %d\n", swprintf(b, 40, L"%s", "caf\xe9"));
        int a = 0; unsigned x = 0; double d = 0;
        printf("vswscanf %d", wss(L" 17 ff 2.5", L"%d %x %lf", &a, &x, &d)); printf(" %d %u %g\n", a, x, d);
        printf("swscanf empty %d\n", swscanf(L"", L"%d", &a));
        struct tm tm; memset(&tm, 0, sizeof tm);
        tm.tm_year = 99; tm.tm_mon = 11; tm.tm_mday = 31; tm.tm_hour = 23; tm.tm_min = 59; tm.tm_sec = 58; tm.tm_wday = 5; tm.tm_yday = 364;
        printf("wcsftime %u", (unsigned)wcsftime(b, 40, L"%Y-%m-%d %H:%M:%S %a %j", &tm)); show("", b);
        printf("wcsftime short %u\n", (unsigned)wcsftime(b, 5, L"%Y-%m-%d", &tm));
    }
    /* wide streams, one orientation each (glibc refuses a wide call on a byte stream); one call a statement,
       since i386 gcc evaluates arguments right to left */
    {
        FILE *t = fopen("c99.tmp", "w+");
        wchar_t line[16];
        wint_t c;
        int n = 0;
        printf("fwide unoriented %d\n", fwide(t, 0));
        printf("fwide wide %d\n", fwide(t, 5));
        printf("fputwc %u\n", (unsigned)fputwc(L'Z', t));
        printf("fputws %d\n", fputws(L"ebra\nsecond line\n", t) >= 0);
        printf("fwprintf %d\n", fwprintf(t, L"n=%d %s\n", 12, "end"));
        rewind(t);
        c = fgetwc(t);
        printf("fgetwc %c\n", (int)c);
        printf("ungetwc %c\n", (int)ungetwc(L'Q', t));
        printf("getwc %c\n", (int)getwc(t));
        printf("fgetws [%s]", fgetws(line, 16, t) ? "ok" : "NULL"); show("", line);
        printf("fgetws short [%s]", fgetws(line, 4, t) ? "ok" : "NULL"); show("", line);
        printf("fgetws rest [%s]", fgetws(line, 16, t) ? "ok" : "NULL"); show("", line);
        printf("fwscanf %d", fwscanf(t, L"n=%d", &n)); printf(" %d\n", n);
        printf("fgetws tail [%s]", fgetws(line, 16, t) ? "ok" : "NULL"); show("", line);
        errno = 0;
        c = fgetwc(t);
        printf("fgetwc end %d errno %d\n", c == WEOF, errno);
        fclose(t);
        /* a byte that is no character, read as one */
        t = fopen("c99.tmp", "w");
        fputs("x\xe9y", t);
        fclose(t);
        t = fopen("c99.tmp", "r");
        c = fgetwc(t);
        printf("fgetwc x %d\n", c == L'x');
        errno = 0;
        c = fgetwc(t);
        printf("fgetwc 0xE9 %d errno %d\n", c == WEOF, errno);
        fclose(t);
        remove("c99.tmp");
    }
    /* _Exit leaves without the atexit list; stdout is flushed here, as _Exit does not. */
    atexit(never);
    printf("leaving by _Exit\n");
    fflush(stdout);
    _Exit(0);
}
