// fnmatch.js — POSIX fnmatch, supplied as C, as getopt is (see getopt.js for why C and why an env).
//
// The C locale's matcher: `*`, `?`, bracket expressions with ranges and `!`/`^` negation, backslash
// escapes unless FNM_NOESCAPE, FNM_PATHNAME (a wildcard never matches '/'), FNM_PERIOD (a leading
// '.' -- after a '/' too when FNM_PATHNAME is set -- matches only a literal '.'). Character classes
// like [[:alpha:]] are not here; a pattern using one matches nothing rather than something wrong.

export const FNMATCH_C = `
#include <fnmatch.h>
#include <string.h>

static int fnm_leading(const char *s, const char *start, int flags)
{
    return *s == '.' && (flags & FNM_PERIOD)
        && (s == start || ((flags & FNM_PATHNAME) && s[-1] == '/'));
}

/* Matches one bracket expression at *pp against c; advances *pp past it. -1: malformed (no ']'). */
static int fnm_bracket(const char **pp, unsigned char c, int flags)
{
    const char *p = *pp;
    int neg = 0, ok = 0, first = 1;
    if (*p == '!' || *p == '^') { neg = 1; p++; }
    for (;; first = 0) {
        unsigned char lo, hi;
        if (*p == 0) return -1;
        if (*p == ']' && !first) break;
        if (*p == '[' && p[1] == ':') return -1;
        if (*p == '\\\\' && !(flags & FNM_NOESCAPE) && p[1]) p++;
        lo = (unsigned char)*p++;
        hi = lo;
        if (*p == '-' && p[1] && p[1] != ']') {
            p++;
            if (*p == '\\\\' && !(flags & FNM_NOESCAPE) && p[1]) p++;
            hi = (unsigned char)*p++;
        }
        if (lo <= c && c <= hi) ok = 1;
    }
    *pp = p + 1;
    return ok != neg;
}

static int fnm(const char *p, const char *s, const char *start, int flags)
{
    for (;;) {
        unsigned char c = (unsigned char)*p++;
        switch (c) {
        case 0:
            return *s == 0 ? 0 : FNM_NOMATCH;
        case '?':
            if (*s == 0 || (*s == '/' && (flags & FNM_PATHNAME)) || fnm_leading(s, start, flags)) return FNM_NOMATCH;
            s++;
            break;
        case '*':
            while (*p == '*') p++;
            if (fnm_leading(s, start, flags)) return FNM_NOMATCH;
            if (*p == 0)
                return (flags & FNM_PATHNAME) && strchr(s, '/') ? FNM_NOMATCH : 0;
            for (; *s; s++) {
                if (fnm(p, s, start, flags) == 0) return 0;
                if (*s == '/' && (flags & FNM_PATHNAME)) return FNM_NOMATCH;
            }
            return FNM_NOMATCH;
        case '[': {
            const char *q = p;
            int r;
            if (*s == 0 || (*s == '/' && (flags & FNM_PATHNAME)) || fnm_leading(s, start, flags)) return FNM_NOMATCH;
            r = fnm_bracket(&q, (unsigned char)*s, flags);
            if (r < 0) { if (*s != '[') return FNM_NOMATCH; s++; break; }   /* a lone '[' is literal */
            if (!r) return FNM_NOMATCH;
            p = q;
            s++;
            break;
        }
        case '\\\\':
            if (!(flags & FNM_NOESCAPE)) {
                if (*p == 0) return FNM_NOMATCH;            /* a trailing backslash escapes nothing */
                c = (unsigned char)*p++;
            }
            /* fall through */
        default:
            if ((unsigned char)*s != c) return FNM_NOMATCH;
            s++;
            break;
        }
    }
}

int fnmatch(const char *pattern, const char *string, int flags)
{
    return fnm(pattern, string, string, flags);
}
`;
