/*
 * wrapped-decl.c -- Storable's store_scalar, reduced: one branch's gotos into another's block, at a label past its
 * declarations and at a second one after it. structure.js wraps what lies between in a labelled block, the
 * declarations with it, and they are still named after it: a region must not take that block out.
 */
#include <stdio.h>
#include <string.h>
static int f(int k, const char *s)
{
    int iv = 0;
    const char *pv;
    size_t len;
    if ((k & 12) == 12) {
        if (k == 12) return -1;
        else { pv = "yes"; len = 3; goto string; }
    } else if (k & 32) {
        goto string_readlen;
    } else if (k & 1) {
        iv = k;
    integer:
        if (iv > 100) goto string_readlen;
        if (iv < 10) return iv * 2;
        return iv;
    } else if (k & 2) {
        double d = k / 4.0;
        if (d == (int) d) { iv = (int) d; goto integer; }
        if (k > 200) goto string_readlen;
        return (int) (d * 100);
    } else if (k & 64) {
        const char *mg;
        unsigned wlen;
    string_readlen:
        pv = s; len = strlen(pv);
    string:
        if (len > 3 && (mg = strchr(pv, 'z'))) { const int len = 9; iv += len + *mg; }
        wlen = (unsigned) len;
        do { if (wlen & 1) { int ilen = (int) wlen; iv += ilen; } else iv += wlen * 1000; } while (0);
    } else return -2;
    return iv;
}
int main(void)
{
    static const int k[] = { 0, 1, 2, 3, 6, 12, 14, 17, 18, 32, 64, 101, 103, 130, 146, 202, 402, 514 };
    int i;
    for (i = 0; i < 18; i++) printf("%d:%d,%d ", k[i], f(k[i], "ab"), f(k[i], "abzcd"));
    puts("");
    return 0;
}
