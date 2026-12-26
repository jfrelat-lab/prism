/* What an expression evaluates once, converts to _Bool, and yields from a ?: b. One function a line of output. */
#include <stdio.h>
#pragma pack(push, 1)
struct Packed { unsigned a : 23; int f : 26; unsigned c : 7; };
#pragma pack(pop)
struct B { unsigned a : 4, b : 4; signed int m : 11; int k; };
struct W { unsigned long long w : 9, x : 20; int k; };
static struct B bs[6]; static struct Packed ps[6]; static struct W ws[6];
static int calls;
static struct B *next(void) { return &bs[calls++]; }
static struct B *cur;
static int move(int v) { cur = &bs[3]; return v; }
static void clear(void) { int k; calls = 0; for (k = 0; k < 6; k++) { bs[k].a = bs[k].b = 0; bs[k].m = 0; ps[k].a = 0; ps[k].f = 0; ps[k].c = 0; ws[k].w = 0; ws[k].x = 0; } }
static void show(const char *n, int at, int v) { int k; printf("%s %d %d:", n, at, v); for (k = 0; k < 5; k++) printf(" %d,%d,%d,%d,%d", bs[k].a, bs[k].b, bs[k].m, ps[k].f, (int)ws[k].x); printf("\n"); }

static void bf_store(void) { struct B *p = bs; int v = (p++)->b = 19; show("bf_store", (int)(p - bs), v); }
static void bf_store_call(void) { int v = next()->m = 1081; show("bf_store_call", calls, v); }
static void bf_compound(void) { struct B *p = bs; int v = (p++)->a += 5; v += (++p)->b -= 1; show("bf_compound", (int)(p - bs), v); }
static void bf_incdec(void) { int v = next()->a++; v += ++next()->b; v += next()->m--; v += --next()->a; show("bf_incdec", calls, v); }
static void bf_packed(void) { struct Packed *p = ps; int v = (p++)->f = -5; v += (p++)->f += 7; v += ++(p++)->f; show("bf_packed", (int)(p - ps), v); }
static void bf_wide(void) { struct W *p = ws; int v = (p++)->x = 70000; v += (p++)->x += 9; v += ++(p++)->x; show("bf_wide", (int)(p - ws), v); }
static void bf_moved(void) { int v; cur = &bs[1]; bs[3].m = 77; v = cur->m = move(6); show("bf_moved", (int)(cur - bs), v); }
static int set_b(int v) { bs[1].b = 9; return v; }
static void bf_compound_call(void) { int v; bs[1].b = 1; v = bs[1].b += set_b(2); show("bf_compound_call", 0, v); }
static void bf_statement(void) { struct B *p = bs; int k; for (k = 0; k < 4; k++) (p++)->b = k + 1; next()->a = 3; show("bf_statement", (int)(p - bs), calls); }

static float f_half = 0.5f, f_two = 2.0f, f_zero = -0.0f; static double d_small = 1e-300, d_big = 4294967296.0;
static _Bool take(_Bool b) { return b; }
static _Bool give(double d) { return d; }
static _Bool g_half = 0.5, g_zero = 0.0, g_two = 2, g_wide = 1LL << 40; static struct { _Bool a; _Bool b : 1, c : 1; } g_bits = { 0.5, 2, 0.25 };
static void bool_float(void) { _Bool a = f_half, b = f_two, c = f_zero, d = d_small, e = d_big; double n = 0.0; printf("bool_float %d%d%d%d%d %d%d %d%d %d%d %d%d\n", a, b, c, d, e, (_Bool)-0.25, (_Bool)f_zero, take(f_half), give(d_small), g_half, g_zero, (_Bool)(n / n), take(d_big)); }
static void bool_ops(void) { struct { _Bool b; _Bool c : 1; } s; _Bool x = 0; s.b = f_half; s.c = f_two; x += 0.25; printf("bool_ops %d %d %d %d%d %d%d%d\n", s.b, s.c, x, g_two, g_wide, g_bits.a, g_bits.b, g_bits.c); }

static void elvis_int(void) { int z = 0, s = 7; int a = z ?: 9, b = s ?: 9, c = calls++ ?: 4, d = calls++ ?: 4; printf("elvis_int %d %d %d %d %d\n", a, b, c, d, calls); }
static void elvis_types(void) { signed char c = -3; unsigned u = 5; float f = 0.5f; double r = f ?: 3; double q = c ?: 1.5; long long w = (c ?: u); long long x = 0; long long y = x ?: c; long long v = (x + (1LL << 40)) ?: 2; double dl = (x + (1LL << 40)) ?: 2.5;
  printf("elvis_types %g %g %lld %lld %lld %g\n", r, q, w, y, v, dl); }
static void elvis_ptr(void) { const char *n = 0, *s = "set"; struct B *p = 0; printf("elvis_ptr %s %s %d\n", n ?: "none", s ?: "none", (int)((p ?: &bs[2]) - bs)); }
static void elvis_nested(void) { int a = 0, b = 0, c = 3; int r = a ?: b ?: c, t = (a ?: b) ? 1 : 2; if (a ?: c) r += 10; while (c ?: 0) c--; printf("elvis_nested %d %d %d\n", r, t, c); }

static void asm_tie(void) { long long a = 1LL << 40, b = -2, c; int i = 3, j = 4; __asm__("" : "=r"(i), "=r"(j) : "0"(j), "1"(i)); __asm__("" : "=A"(c) : "0"(a)); printf("asm_tie %d %d %lld\n", i, j, c); }
static void swap_64(void) { long long a = 1LL << 40, b = -2; int n = 0; a ^= b; b ^= a; a ^= b; n = (int)a; b = a++; b += a--; printf("swap_64 %lld %lld %d\n", a, b, n); }

static int extent(int n) { return n + 5; }
static void sizeof_vla(void) { int n = 4; char names[2 * n]; int a = sizeof(char[extent(n)]), b = sizeof(double[n][3]), c; n = 9; c = sizeof(__typeof__(names)); printf("sizeof_vla %d %d %d %d\n", (int)sizeof names, a, b, c); }

static int sw(long long v) { switch (v) { case -1: return 1; case 0: return 2; case 1LL << 33: return 3; case 5: return 4; default: return 5; } }
static int usw(unsigned long long v) { switch (v) { case 0xffffffffu: return 1; case ~0ULL: return 2; case 0x100000000ULL: return 3; default: return 4; } }
static void switch_64(void) { printf("switch_64 %d%d%d%d%d%d %d%d%d%d\n", sw(-1), sw(0), sw(1LL << 33), sw(5), sw((1LL << 32) + 5), sw(0xffffffffLL), usw(0xffffffffu), usw(~0ULL), usw(1ULL << 32), usw(0)); }

int main(void) {
  void (*all[])(void) = { bf_store, bf_store_call, bf_compound, bf_incdec, bf_packed, bf_wide, bf_moved, bf_compound_call, bf_statement, bool_float, bool_ops, elvis_int, elvis_types, elvis_ptr, elvis_nested, asm_tie, swap_64, sizeof_vla, switch_64 };
  unsigned k; for (k = 0; k < sizeof all / sizeof *all; k++) { clear(); all[k](); }
  return 0;
}
