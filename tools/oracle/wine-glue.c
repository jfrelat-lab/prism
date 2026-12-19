/*
 * The part of Wine's ntdll that include/wine/debug.h calls: wine_dbgstr_* format into a local buffer and
 * hand it to __wine_dbg_strdup, which must return a copy that outlives the call -- long enough for the
 * ok()/trace() that prints it. Wine keeps such copies in a per-thread ring; one thread here, one ring.
 * The debug channels themselves are off (WINEDEBUG=-all in the reference run), so nothing else is needed.
 */
#include <string.h>

static char ring[64 * 1024];
static unsigned int pos;

const char * __cdecl __wine_dbg_strdup(const char *str)
{
    unsigned int n = (unsigned int)strlen(str) + 1;
    char *p;
    if (n > sizeof(ring)) n = sizeof(ring);
    if (pos + n > sizeof(ring)) pos = 0;
    p = ring + pos;
    memcpy(p, str, n - 1);
    p[n - 1] = 0;
    pos += n;
    return p;
}
