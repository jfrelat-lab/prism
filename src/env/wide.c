/*
 * wide.c -- the wide-character corner of the C library, written in C on purpose.
 *
 * These could have gone in runtime.js with the rest of string.h, and that would have been wrong for
 * the same reason mgl.c is C: their contract is a TYPE whose width the compiler settles and the
 * JavaScript cannot see. wchar_t is two bytes under the Microsoft ABI and four under i386 SysV, so a
 * JS implementation would need the build's -D flags plumbed through to it just to know how far to
 * step. Written here, `wchar_t *p; p++` is simply correct on both.
 *
 * The locale is "C" -- the only one PRISM has -- and everything below follows from that rather than
 * being a simplification of it. The multibyte encoding is one byte per character, so mbrtowc and
 * wcrtomb are the identity on 0..255; wcrtomb must REFUSE anything larger instead of truncating it;
 * and mbstate_t carries nothing, because a one-byte encoding never leaves a conversion unfinished.
 */

#include <stddef.h>
#include <wchar.h>
#include <wctype.h>
#include <errno.h>
#include <limits.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

size_t wcslen(const wchar_t *s)
{
    const wchar_t *p = s;
    while (*p) p++;
    return (size_t)(p - s);
}

wchar_t *wcscpy(wchar_t *d, const wchar_t *s)
{
    wchar_t *r = d;
    while ((*d++ = *s++) != 0) ;
    return r;
}

wchar_t *wcscat(wchar_t *d, const wchar_t *s)
{
    wcscpy(d + wcslen(d), s);
    return d;
}

/* Pads to n and does NOT terminate beyond it, which is str[n]cpy's whole trap and is deliberate. */
wchar_t *wcsncpy(wchar_t *d, const wchar_t *s, size_t n)
{
    size_t i = 0;
    for (; i < n && s[i]; i++) d[i] = s[i];
    for (; i < n; i++) d[i] = 0;
    return d;
}

int wcscmp(const wchar_t *a, const wchar_t *b)
{
    while (*a && *a == *b) { a++; b++; }
    return *a < *b ? -1 : (*a > *b ? 1 : 0);
}

size_t mbrtowc(wchar_t *pwc, const char *s, size_t n, mbstate_t *ps)
{
    unsigned char c;
    (void)ps;
    if (!s) return 0;                    /* "return to the initial state", of which there is none */
    if (n == 0) return (size_t)-2;       /* nothing to look at yet */
    c = (unsigned char)*s;
    if (pwc) *pwc = (wchar_t)c;
    return c ? 1 : 0;                    /* the null character reports 0, not 1 */
}

size_t wcrtomb(char *s, wchar_t wc, mbstate_t *ps)
{
    (void)ps;
    if (!s) return 1;                    /* the length of the null character's sequence */
    if ((unsigned long)wc > 0xFFUL) return (size_t)-1;   /* no C-locale byte means this */
    *s = (char)wc;
    return 1;
}

/*
 * The string forms, on the same one-byte encoding: each byte is its character. A NULL destination
 * asks only for the length (Chromium B.S.U. sizes a message that way); a wide character no byte
 * means stops wcstombs with (size_t)-1.
 */
size_t mbstowcs(wchar_t *dst, const char *src, size_t n)
{
    size_t i = 0;
    if (!dst) { while (src[i]) i++; return i; }
    for (; i < n; i++) {
        dst[i] = (wchar_t)(unsigned char)src[i];
        if (!src[i]) return i;
    }
    return i;
}

size_t wcstombs(char *dst, const wchar_t *src, size_t n)
{
    size_t i = 0;
    for (; !dst || i < n; i++) {
        if ((unsigned long)src[i] > 0xFFUL) return (size_t)-1;
        if (dst) dst[i] = (char)src[i];
        if (!src[i]) return i;
    }
    return i;
}

int mbtowc(wchar_t *pwc, const char *s, size_t n)
{
    if (!s) return 0;                    /* no shift states */
    if (!n) return -1;
    return (int)mbrtowc(pwc, s, n, 0);
}

int wctomb(char *s, wchar_t wc)
{
    return s ? (int)wcrtomb(s, wc, 0) : 0;
}

int iswprint(wint_t c)
{
    return c >= 0x20 && c < 0x7F;
}

/* The C locale's white space: the space and \t \n \v \f \r. */
int iswspace(wint_t c)
{
    return c == 0x20 || (c >= 0x09 && c <= 0x0D);
}

int wcsncmp(const wchar_t *a, const wchar_t *b, size_t n)
{
    while (n && *a && *a == *b) { a++; b++; n--; }
    if (!n) return 0;
    return *a < *b ? -1 : (*a > *b ? 1 : 0);
}

wchar_t *wcsrchr(const wchar_t *s, wchar_t c)
{
    const wchar_t *last = 0;
    for (;; s++) {
        if (*s == c) last = s;
        if (!*s) return (wchar_t *)last;
    }
}

/* glibc's: tokens between runs of the delimiters, the place to resume kept in *save. */
wchar_t *wcstok(wchar_t *s, const wchar_t *delim, wchar_t **save)
{
    if (!s) s = *save;
    while (*s && wcschr(delim, *s)) s++;
    if (!*s) { *save = s; return 0; }
    wchar_t *tok = s;
    while (*s && !wcschr(delim, *s)) s++;
    if (*s) *s++ = 0;
    *save = s;
    return tok;
}

/* strtol's rules on wide characters: white space, a sign, 0x for base 16 or 0, a leading 0 for base 0;
   out of range is LONG_MAX or LONG_MIN with ERANGE, and no digits leaves *end at the start. */
long wcstol(const wchar_t *s, wchar_t **end, int base)
{
    const wchar_t *p = s;
    while (iswspace(*p)) p++;
    int neg = 0;
    if (*p == L'+' || *p == L'-') neg = *p++ == L'-';
    if ((base == 0 || base == 16) && p[0] == L'0' && (p[1] == L'x' || p[1] == L'X')) {
        wchar_t d = p[2];
        if ((d >= L'0' && d <= L'9') || (d >= L'a' && d <= L'f') || (d >= L'A' && d <= L'F')) { p += 2; base = 16; }
    }
    if (base == 0) base = *p == L'0' ? 8 : 10;
    unsigned long limit = neg ? (unsigned long)LONG_MAX + 1 : (unsigned long)LONG_MAX, v = 0;
    int any = 0, over = 0;
    for (;; p++) {
        int d;
        if (*p >= L'0' && *p <= L'9') d = *p - L'0';
        else if (*p >= L'a' && *p <= L'z') d = *p - L'a' + 10;
        else if (*p >= L'A' && *p <= L'Z') d = *p - L'A' + 10;
        else break;
        if (d >= base) break;
        any = 1;
        if (v > (limit - d) / base) over = 1; else v = v * base + d;
    }
    if (end) *end = (wchar_t *)(any ? p : s);
    if (over) { errno = ERANGE; return neg ? LONG_MIN : LONG_MAX; }
    return neg ? (long)(0 - v) : (long)v;
}

/*
 * swscanf: the wide string and format narrowed to the one-byte C locale, then vsscanf. A character
 * beyond 255 has no narrow form, and the call refuses it (EOF) rather than matching a stand-in.
 * So are %s, %c and %[: narrowed, they would store chars where the caller gave wchar_ts.
 */
static char *narrowed(const wchar_t *w)
{
    size_t n = wcslen(w), i;
    char *c = malloc(n + 1);
    if (!c) return NULL;
    for (i = 0; i <= n; i++) {
        if ((unsigned long)w[i] > 255) { free(c); return NULL; }
        c[i] = (char)w[i];
    }
    return c;
}

int swscanf(const wchar_t *s, const wchar_t *fmt, ...)
{
    char *ns = narrowed(s), *nf = narrowed(fmt);
    int r = EOF;
    va_list ap;
    const char *f;
    for (f = nf; f && *f; f++) {
        if (*f != '%') continue;
        if (f[1] == '%') { f++; continue; }
        while (*++f && strchr("*0123456789hlLjzt", *f)) {}
        if (*f == 's' || *f == 'c' || *f == '[') { free(ns); free(nf); return EOF; }
        if (!*f) break;
    }
    if (ns && nf) { va_start(ap, fmt); r = vsscanf(ns, nf, ap); va_end(ap); }
    free(ns); free(nf);
    return r;
}
