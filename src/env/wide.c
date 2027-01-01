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
#include <time.h>
#include <inttypes.h>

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

/* The rest of C95's classes, the C locale's: ASCII, nothing above it (glibc's "C" LC_CTYPE). */
int iswupper(wint_t c) { return c >= 'A' && c <= 'Z'; }
int iswlower(wint_t c) { return c >= 'a' && c <= 'z'; }
int iswalpha(wint_t c) { return iswupper(c) || iswlower(c); }
int iswdigit(wint_t c) { return c >= '0' && c <= '9'; }
int iswalnum(wint_t c) { return iswalpha(c) || iswdigit(c); }
int iswxdigit(wint_t c) { return iswdigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'); }
int iswblank(wint_t c) { return c == ' ' || c == '\t'; }
int iswcntrl(wint_t c) { return c < 0x20 || c == 0x7F; }
int iswgraph(wint_t c) { return c > 0x20 && c < 0x7F; }
int iswpunct(wint_t c) { return iswgraph(c) && !iswalnum(c); }

/* wctype(name): the class's number, 1 to 12 in C99's order (7.25.2.2.2), 0 for an unknown name. */
static const char *const class_names[] = { "alnum", "alpha", "blank", "cntrl", "digit", "graph", "lower", "print", "punct", "space", "upper", "xdigit" };
wctype_t wctype(const char *name)
{
    for (unsigned i = 0; i < sizeof class_names / sizeof class_names[0]; i++)
        if (strcmp(name, class_names[i]) == 0) return i + 1;
    return 0;
}
int iswctype(wint_t c, wctype_t t)
{
    switch (t) {
    case 1: return iswalnum(c); case 2: return iswalpha(c); case 3: return iswblank(c); case 4: return iswcntrl(c);
    case 5: return iswdigit(c); case 6: return iswgraph(c); case 7: return iswlower(c); case 8: return iswprint(c);
    case 9: return iswpunct(c); case 10: return iswspace(c); case 11: return iswupper(c); case 12: return iswxdigit(c);
    }
    return 0;
}
/* wctrans: "tolower" and "toupper" (7.25.3.2.2), a handle the library alone reads. */
static const int trans_lower = 1, trans_upper = 2;
wctrans_t wctrans(const char *name)
{
    if (strcmp(name, "tolower") == 0) return &trans_lower;
    if (strcmp(name, "toupper") == 0) return &trans_upper;
    return 0;
}
wint_t towctrans(wint_t c, wctrans_t t)
{
    return t == &trans_lower ? towlower(c) : t == &trans_upper ? towupper(c) : c;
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

/*
 * The rest of C95's <wchar.h>, as libstdc++'s <cwchar> names it. Every one goes through btowc and wctob,
 * the runtime's glibc C locale (ASCII: a byte from 0x80 up is no character), so a wide stream and a
 * narrow one agree on what a byte is; anything without a narrow form is EILSEQ, never a stand-in.
 * The formatted and numeric ones narrow their arguments and call the narrow function: each wide
 * character is its byte, and %s means the same conversion in both families (C99 7.19.6.1, 7.24.2.1).
 *
 * Where this is NOT glibc (i386 jessie, measured): a wide stream there transliterates what ASCII lacks
 * on output -- fputwc(0x20AC) writes "EUR", any other such character "?", and succeeds -- and
 * swprintf's %lc/%ls keep a character beyond ASCII, wide to wide. Here both are EILSEQ. Input agrees:
 * a byte from 0x80 up read as a wide character is EILSEQ in both.
 */
static int narrowInto(char *d, const wchar_t *w, size_t n)
{
    size_t i;
    for (i = 0; i < n; i++) {
        int c = w[i] ? wctob((wint_t)w[i]) : 0;
        if (c == EOF) { errno = EILSEQ; return -1; }
        d[i] = (char)c;
        if (!c) return 0;
    }
    return 0;
}

static char *narrowedAscii(const wchar_t *w)
{
    size_t n = wcslen(w);
    char *c = malloc(n + 1);
    if (!c) return NULL;
    if (narrowInto(c, w, n + 1) < 0) { free(c); return NULL; }
    return c;
}

/* n bytes of s widened into d; -1 with EILSEQ where a byte is no character. */
static int widenInto(wchar_t *d, const char *s, size_t n)
{
    size_t i;
    for (i = 0; i < n; i++) {
        wint_t w = btowc((unsigned char)s[i]);
        if (w == WEOF) { errno = EILSEQ; return -1; }
        d[i] = (wchar_t)w;
    }
    return 0;
}

wint_t fgetwc(FILE *f)
{
    int c = fgetc(f);
    wint_t w;
    if (c == EOF) return WEOF;
    w = btowc(c);
    if (w == WEOF) errno = EILSEQ;
    return w;
}
wint_t getwc(FILE *f) { return fgetwc(f); }
wint_t getwchar(void) { return fgetwc(stdin); }

wint_t fputwc(wchar_t w, FILE *f)
{
    int c = wctob((wint_t)w);
    if (c == EOF) { errno = EILSEQ; return WEOF; }
    return fputc(c, f) == EOF ? WEOF : (wint_t)w;
}
wint_t putwc(wchar_t w, FILE *f) { return fputwc(w, f); }
wint_t putwchar(wchar_t w) { return fputwc(w, stdout); }

wint_t ungetwc(wint_t w, FILE *f)
{
    int c = w == WEOF ? EOF : wctob(w);
    if (c == EOF) return WEOF;
    return ungetc(c, f) == EOF ? WEOF : w;
}

wchar_t *fgetws(wchar_t *s, int n, FILE *f)
{
    int i = 0;
    if (n <= 0) return NULL;
    while (i < n - 1) {
        wint_t w = fgetwc(f);
        if (w == WEOF) { if (i == 0 || errno == EILSEQ) return NULL; break; }
        s[i++] = (wchar_t)w;
        if (w == L'\n') break;
    }
    s[i] = 0;
    return s;
}

int fputws(const wchar_t *s, FILE *f)
{
    for (; *s; s++) if (fputwc(*s, f) == WEOF) return -1;
    return 0;
}

/* A stream's orientation is not kept: every stream here takes bytes and wide characters alike, so the
   answer is the one asked for -- glibc's on a stream not yet oriented. (Kept in a table by FILE *, it
   would outlive an fclose: the runtime hands the token out again.) */
int fwide(FILE *f, int mode) { (void)f; return mode > 0 ? 1 : mode < 0 ? -1 : 0; }

size_t mbsrtowcs(wchar_t *dst, const char **src, size_t n, mbstate_t *ps)
{
    const char *s = *src;
    size_t i;
    (void)ps;
    for (i = 0; !dst || i < n; i++) {
        wint_t w = btowc((unsigned char)s[i]);
        if (w == WEOF) { errno = EILSEQ; if (dst) *src = s + i; return (size_t)-1; }
        if (dst) dst[i] = (wchar_t)w;
        if (!s[i]) { if (dst) *src = NULL; return i; }
    }
    *src = s + i;
    return i;
}

size_t wcsrtombs(char *dst, const wchar_t **src, size_t n, mbstate_t *ps)
{
    const wchar_t *w = *src;
    size_t i;
    (void)ps;
    for (i = 0; !dst || i < n; i++) {
        int c = w[i] ? wctob((wint_t)w[i]) : 0;
        if (c == EOF) { errno = EILSEQ; if (dst) *src = w + i; return (size_t)-1; }
        if (dst) dst[i] = (char)c;
        if (!c) { if (dst) *src = NULL; return i; }
    }
    *src = w + i;
    return i;
}

/* The C locale collates by code point. */
int wcscoll(const wchar_t *a, const wchar_t *b) { return wcscmp(a, b); }

wchar_t *wcsncat(wchar_t *d, const wchar_t *s, size_t n)
{
    wchar_t *p = d + wcslen(d);
    while (n-- && *s) *p++ = *s++;
    *p = 0;
    return d;
}

size_t wcsspn(const wchar_t *s, const wchar_t *set)
{
    size_t i = 0;
    while (s[i] && wcschr(set, s[i])) i++;
    return i;
}

size_t wcscspn(const wchar_t *s, const wchar_t *set)
{
    size_t i = 0;
    while (s[i] && !wcschr(set, s[i])) i++;
    return i;
}

wchar_t *wcspbrk(const wchar_t *s, const wchar_t *set)
{
    s += wcscspn(s, set);
    return *s ? (wchar_t *)s : NULL;
}

wchar_t *wcsstr(const wchar_t *h, const wchar_t *n)
{
    size_t k = wcslen(n);
    if (!k) return (wchar_t *)h;
    for (; *h; h++) if (*h == *n && !wmemcmp(h, n, k)) return (wchar_t *)h;
    return NULL;
}

/* The numeric conversions: the longest prefix with a narrow form (no number has a character beyond
   it), read by the narrow function; *end counts the same characters on the wide side. */
#define WIDE_NUMBER(T, name, call)                                           \
T name                                                                       \
{                                                                            \
    size_t n = 0;                                                            \
    char *b, *e;                                                             \
    T v;                                                                     \
    while (s[n] && wctob((wint_t)s[n]) != EOF) n++;                          \
    b = malloc(n + 1);                                                       \
    if (!b) { if (end) *end = (wchar_t *)s; errno = ENOMEM; return 0; }      \
    narrowInto(b, s, n); b[n] = 0;                                           \
    v = call;                                                                \
    if (end) *end = (wchar_t *)s + (e - b);                                  \
    free(b);                                                                 \
    return v;                                                                \
}
WIDE_NUMBER(unsigned long, wcstoul(const wchar_t *s, wchar_t **end, int base), strtoul(b, &e, base))
WIDE_NUMBER(long long, wcstoll(const wchar_t *s, wchar_t **end, int base), strtoll(b, &e, base))
WIDE_NUMBER(unsigned long long, wcstoull(const wchar_t *s, wchar_t **end, int base), strtoull(b, &e, base))
WIDE_NUMBER(intmax_t, wcstoimax(const wchar_t *s, wchar_t **end, int base), strtoll(b, &e, base))
WIDE_NUMBER(uintmax_t, wcstoumax(const wchar_t *s, wchar_t **end, int base), strtoull(b, &e, base))
WIDE_NUMBER(double, wcstod(const wchar_t *s, wchar_t **end), strtod(b, &e))
WIDE_NUMBER(float, wcstof(const wchar_t *s, wchar_t **end), strtof(b, &e))
/* Only where long double is a double: a unit in x87's layout cannot compute in it (compile.longDouble). */
#if __SIZEOF_LONG_DOUBLE__ == 8
WIDE_NUMBER(long double, wcstold(const wchar_t *s, wchar_t **end), strtold(b, &e))
#endif

/* The formatted output: the narrow text, then each of its bytes widened (C99 7.24.2.1's %s converts a
   multibyte string as mbrtowc does, so a byte that is no character fails the call here too). */
int vswprintf(wchar_t *s, size_t n, const wchar_t *fmt, va_list ap)
{
    char *nf = narrowedAscii(fmt), *out = NULL;
    int len;
    if (!nf) return -1;
    len = vasprintf(&out, nf, ap);
    free(nf);
    if (len < 0) return -1;
    /* n or more wide characters asked for is a failure, not a truncation (7.24.2.7) */
    if ((size_t)len >= n || widenInto(s, out, (size_t)len) < 0) { free(out); return -1; }
    s[len] = 0;
    free(out);
    return len;
}

int vfwprintf(FILE *f, const wchar_t *fmt, va_list ap)
{
    char *nf = narrowedAscii(fmt), *out = NULL;
    int len, i;
    if (!nf) return -1;
    len = vasprintf(&out, nf, ap);
    free(nf);
    if (len < 0) return -1;
    for (i = 0; i < len; i++)
        if (btowc((unsigned char)out[i]) == WEOF) { errno = EILSEQ; free(out); return -1; }
    i = (int)fwrite(out, 1, (size_t)len, f);
    free(out);
    return i == len ? len : -1;
}
int vwprintf(const wchar_t *fmt, va_list ap) { return vfwprintf(stdout, fmt, ap); }

int swprintf(wchar_t *s, size_t n, const wchar_t *fmt, ...)
{
    va_list ap; int r;
    va_start(ap, fmt); r = vswprintf(s, n, fmt, ap); va_end(ap);
    return r;
}
int fwprintf(FILE *f, const wchar_t *fmt, ...)
{
    va_list ap; int r;
    va_start(ap, fmt); r = vfwprintf(f, fmt, ap); va_end(ap);
    return r;
}
int wprintf(const wchar_t *fmt, ...)
{
    va_list ap; int r;
    va_start(ap, fmt); r = vfwprintf(stdout, fmt, ap); va_end(ap);
    return r;
}

/* The formatted input, under swscanf's rule above: %s, %c and %[ are refused. */
static char *scanFormatNarrowed(const wchar_t *fmt)
{
    char *nf = narrowedAscii(fmt);
    const char *f;
    for (f = nf; f && *f; f++) {
        if (*f != '%') continue;
        if (f[1] == '%') { f++; continue; }
        while (*++f && strchr("*0123456789hlLjzt", *f)) {}
        if (*f == 's' || *f == 'c' || *f == '[') { free(nf); return NULL; }
        if (!*f) break;
    }
    return nf;
}

int vswscanf(const wchar_t *s, const wchar_t *fmt, va_list ap)
{
    char *ns = narrowedAscii(s), *nf = scanFormatNarrowed(fmt);
    int r = EOF;
    if (ns && nf) r = vsscanf(ns, nf, ap);
    free(ns); free(nf);
    return r;
}

int vfwscanf(FILE *f, const wchar_t *fmt, va_list ap)
{
    char *nf = scanFormatNarrowed(fmt);
    int r = nf ? vfscanf(f, nf, ap) : EOF;
    free(nf);
    return r;
}
int vwscanf(const wchar_t *fmt, va_list ap) { return vfwscanf(stdin, fmt, ap); }

int fwscanf(FILE *f, const wchar_t *fmt, ...)
{
    va_list ap; int r;
    va_start(ap, fmt); r = vfwscanf(f, fmt, ap); va_end(ap);
    return r;
}
int wscanf(const wchar_t *fmt, ...)
{
    va_list ap; int r;
    va_start(ap, fmt); r = vfwscanf(stdin, fmt, ap); va_end(ap);
    return r;
}

size_t wcsftime(wchar_t *s, size_t n, const wchar_t *fmt, const struct tm *tm)
{
    char *nf = narrowedAscii(fmt), *out;
    size_t len;
    if (!nf || !n) { free(nf); return 0; }
    out = malloc(n);
    if (!out) { free(nf); return 0; }
    len = strftime(out, n, nf, tm);
    free(nf);
    if (len && widenInto(s, out, len) < 0) len = 0;
    if (len) s[len] = 0;
    free(out);
    return len;
}
