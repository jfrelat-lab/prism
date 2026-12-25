/* Every 64-bit operation on every pair of edge values, one hash a line: tools/gate-int64.mjs compares them with gcc's. */
#include <stdio.h>
typedef unsigned long long u64;
typedef long long s64;
typedef unsigned int u32;

static const u64 V[] = {
  0, 1, 2, 3, 7, 0x7fffffff, 0x80000000u, 0x80000001u, 0xffffffffu, 0x100000000ULL, 0x100000001ULL, 0x1ffffffffULL,
  0x7fffffffffffffffULL, 0x8000000000000000ULL, 0x8000000000000001ULL, 0xffffffffffffffffULL, 0xfffffffffffffffeULL,
  0xffffffff00000000ULL, 0xffffffff80000000ULL, 0xffffffff7fffffffULL, 0x001fffffffffffffULL, 0x0020000000000001ULL,
  0x123456789abcdef0ULL, 0xfedcba9876543210ULL, 0x00000000deadbeefULL, 0xdeadbeef00000000ULL, 1000000007ULL, 0xcbf29ce484222325ULL,
};
#define N ((int)(sizeof V / sizeof V[0]))

static u32 hash;
static void mix(u32 v) { hash = (hash ^ v) * 16777619u; hash ^= hash >> 13; }
static void mix64(const u64 *v) { mix(((const u32 *)v)[0]); mix(((const u32 *)v)[1]); }

#define BINARY(name, T, expr) static void name(u64 *r, const u64 *pa, const u64 *pb) { T a = *pa, b = *pb; T c = (expr); *r = c; }
BINARY(add_u, u64, a + b)            BINARY(sub_u, u64, a - b)           BINARY(mul_u, u64, a * b)
BINARY(add_s, s64, a + b)            BINARY(sub_s, s64, a - b)           BINARY(mul_s, s64, (s64)((u64)a * (u64)b))
BINARY(and_u, u64, a & b)            BINARY(or_u, u64, a | b)            BINARY(xor_s, s64, a ^ b)
BINARY(mixed_u, u64, (a + 5) * 3 - (b ^ 0x5555555555ULL))
BINARY(mixed_s, s64, (~a - 7) ^ -(b | 1))
BINARY(consts, s64, (a - (-5)) ^ (b - 0x7fffffff80000005LL) ^ (-3 - a) ^ ((b + -9) * -7) ^ (a & -16) ^ (b | -4294967296LL) ^ (-1 - b) ^ (a >> 32 << 32))
BINARY(div_u, u64, b ? a / b : 0)    BINARY(mod_u, u64, b ? a % b : 0)
BINARY(div_s, s64, b && b != -1 ? a / b : 0)  BINARY(mod_s, s64, b && b != -1 ? a % b : 0)
BINARY(shl_v, u64, a << (b & 63))    BINARY(shr_v, u64, a >> (b & 63))   BINARY(sar_v, s64, a >> (b & 63))
BINARY(pick, u64, a > b ? a - b : b)
BINARY(rot, u64, (a >> 14 | a << 50) ^ (b >> 41 | b << 23) ^ (a << 32) ^ (b >> 32) ^ (a >> 63) ^ (b << 1))
BINARY(sar_c, s64, (a >> 1) ^ (b >> 31) ^ (a >> 32) ^ (b >> 33) ^ (a >> 63))

static void compound(u64 *r, const u64 *pa, const u64 *pb) {
  u64 a = *pa; s64 s = (s64)*pb; u32 k;
  a += *pb; a ^= 0xff; a -= 3; a *= 10; a |= 1; a &= ~6ULL; a <<= 3; a >>= 2; a++; ++a; a--; k = (u32)a--;
  s += k; s <<= 5; s >>= 7; s *= -3; s -= (int)k; *r = a ^ (u64)s;
}
static void in_memory(u64 *r, const u64 *pa, const u64 *pb) {
  struct { int pad; u64 v; s64 w[2]; } m;
  m.v = *pa; m.w[0] = (s64)*pb; m.w[1] = m.w[0];
  m.v += 9; m.v ^= *pb; m.w[1] -= 100; m.w[0]++; --m.w[1]; m.v *= 3; m.v <<= 1; m.w[1] >>= 3;
  *r = m.v ^ (u64)m.w[0] ^ (u64)m.w[1]++;
  *r += (u64)m.w[1];
}
static int compare(const u64 *pa, const u64 *pb) {
  u64 a = *pa, b = *pb; s64 x = (s64)a, y = (s64)b; int n = 0;
  n = n * 2 + (a < b); n = n * 2 + (a <= b); n = n * 2 + (a > b); n = n * 2 + (a >= b); n = n * 2 + (a == b); n = n * 2 + (a != b);
  n = n * 2 + (x < y); n = n * 2 + (x <= y); n = n * 2 + (x > y); n = n * 2 + (x >= y); n = n * 2 + (x < 5); n = n * 2 + (a > 0xffffffffu);
  if (a) n += 4096; if (!x) n += 8192; if (a && b) n += 16384; n = n * 2 + (_Bool)a; while (b) { n += 32768; b = 0; }
  return n;
}
static void convert(u32 *out, const u64 *pa) {
  u64 a = *pa; s64 s = (s64)a; double d = (double)a, e = (double)s; float f = (float)s;
  int i = (int)a; unsigned u = (unsigned)s; short h = (short)a; unsigned char c = (unsigned char)s;
  u64 fi = i, fu = u, fh = h, fc = c; s64 si = i, su = u, back = (s64)(e / 4), small = (s64)(double)i, neg = (s64)(-0.75 * u);
  double both[2]; both[0] = d; both[1] = e + f;
  out[0] = ((u32 *)both)[0]; out[1] = ((u32 *)both)[1]; out[2] = ((u32 *)both)[2]; out[3] = ((u32 *)both)[3];
  fi = fi * 3 + fu; fh += fc; si = si - su + back; small ^= neg;
  *(u64 *)(out + 4) = fi ^ fh; *(s64 *)(out + 6) = si; *(s64 *)(out + 8) = small;
}
/* The shapes programs are made of: a fixed-point product, a phase, a 64-bit hash, a sum, a loop on a 64-bit count. */
static int fixmul(int a, int b) { return (int)(((s64)a * b) >> 16); }
static u32 high_u(u32 a, u32 b) { return (u32)(((u64)a * b) >> 32); }
static int phase(u32 counter, int span, int base) {
  u64 at = (u64)counter * span; return base + (int)(at >> 32) + (int)((u32)(at & 0xffffffffu) >> 9);
}
static int muldiv(int a, int b, int c) { return (int)((s64)a * b / c); }
static void fnv(u64 *r, const u32 *w, int n) {
  u64 h = 0xcbf29ce484222325ULL; int i; for (i = 0; i < n; i++) { h ^= w[i] & 255; h *= 0x100000001b3ULL; } *r = h;
}
static u64 through_calls(u64 a, s64 b) { return a * 3 + (u64)(b >> 1); }
static void sum(u64 *r, const u64 *v, int n) { s64 t = 0; u64 k; for (k = 0; k < (u64)n; k++) t += (s64)v[k] >> 3; *r = (u64)t; }

typedef void (*op)(u64 *, const u64 *, const u64 *);
static const struct { const char *name; op f; } OPS[] = {
#define OP(f) { #f, f },
  OP(add_u) OP(sub_u) OP(mul_u) OP(add_s) OP(sub_s) OP(mul_s) OP(and_u) OP(or_u) OP(xor_s) OP(mixed_u) OP(mixed_s) OP(consts) OP(div_u) OP(mod_u)
  OP(div_s) OP(mod_s) OP(shl_v) OP(shr_v) OP(sar_v) OP(pick) OP(rot) OP(sar_c) OP(compound) OP(in_memory)
};

int main(void) {
  int o, i, j; u64 r; u32 out[10];
  for (o = 0; o < (int)(sizeof OPS / sizeof OPS[0]); o++) {
    hash = 2166136261u;
    for (i = 0; i < N; i++) for (j = 0; j < N; j++) { OPS[o].f(&r, V + i, V + j); mix64(&r); }
    printf("%-10s %08x\n", OPS[o].name, hash);
  }
  hash = 1; for (i = 0; i < N; i++) for (j = 0; j < N; j++) mix((u32)compare(V + i, V + j)); printf("compare    %08x\n", hash);
  hash = 1; for (i = 0; i < N; i++) { convert(out, V + i); for (j = 0; j < 10; j++) mix(out[j]); } printf("convert    %08x\n", hash);
  hash = 1; for (i = 0; i < N; i++) for (j = 0; j < N; j++) {
    int a = (int)V[i], b = (int)V[j];
    mix((u32)fixmul(a, b)); mix(high_u((u32)a, (u32)b)); mix((u32)phase((u32)a, b, i)); mix((u32)muldiv(a >> 1, b, b | 3));
    r = through_calls(V[i], (s64)V[j]); mix64(&r);
  }
  printf("shapes     %08x\n", hash);
  fnv(&r, (const u32 *)V, 2 * N); printf("fnv        %08x%08x\n", (u32)(r >> 32), (u32)r);
  sum(&r, V, N); printf("sum        %llx %lld\n", r, (s64)r);
  return 0;
}
