/* The same bytes as integers of several sizes: one variable a word, and what must still stay in memory. Each line is one case. */
#include <stdio.h>
#include <string.h>
typedef union { unsigned u32[2]; int i32[2]; short i16[4]; unsigned short u16[4]; signed char i8[8]; unsigned char u8[8]; float f[2]; } L;
static L two(int a, int b) { L r; r.i32[0] = a; r.i32[1] = b; return r; }
static L add16(L a, L b) { L r; int k; for (k = 0; k < 4; k++) r.u16[k] = a.u16[k] + b.u16[k]; return r; }
static L low(L a, L b) { L r; int k; for (k = 0; k < 4 / 2; k++) { r.i16[2 * k] = a.i16[k]; r.i16[2 * k + 1] = b.i16[k]; } return r; }
static L madd(L a, L b) { L r; int k; for (k = 0; k < 2; k++) r.i32[k] = a.i16[2 * k] * b.i16[2 * k] + a.i16[2 * k + 1] * b.i16[2 * k + 1]; return r; }
static unsigned mix(int a, int b) { L x = two(a, b), y = two(b, a); x = add16(low(x, y), madd(x, y)); return x.u32[0] * 31 + x.u32[1]; }
static int narrow(int v) { L a = two(v, -v); return a.i8[0] + a.u8[1] * 3 + a.i8[3] * 5 + a.u8[7] * 7 + a.i16[1] * 11 + a.u16[3] * 13; }
static int put(int v) { L a = two(v, v * 3); a.i8[1] = v; a.u16[1] = v >> 3; a.i16[2] = -v; a.u8[7] = 200; return a.i32[0] ^ a.i32[1]; }
static int order(int v) { L a = two(v, 1); a.u8[0] = v > 9 ? (a.i16[1] = 5, v) : (a.i8[1] = 7); return a.i32[0]; }
static int self(int v) { L a = two(v, 1); a.u8[0] = (a.u8[2] = v >> 5) + 1; a.i16[1] += a.i16[0]; return a.i32[0]; }
static int part(int v) { L a = two(v, 9); a.f[1] = v; return a.i32[1] + a.i16[0]; }
static int cutf(int v) { L a = two(v, 9); a.f[1] = v; return a.i16[3] + a.i16[0]; }
/* The pointer is declared first and set further on: only its declaration is left, which is no use of it. */
static unsigned three(unsigned a, unsigned b, unsigned c) { return a * 5 + b * 3 + c; }
static unsigned late(unsigned color, int k) {
  unsigned char *p; int r = 0;
  if (k == 7) r = 2;
  else { p = (unsigned char *)&color; if (k & 1) { color = three(p[0], p[1], p[3]); } else { color = three(p[3], p[2], p[0]); } }
  return color + r;
}
/* Where a value is put is also left in a variable, which nothing reads: C++ is lowered so. */
static int unread(int v) { L a; short *p; int k, *q; for (k = 0; k < 4; k++) *(p = &a.i16[k]) = v + k; *(q = &a.i32[1]) += 3; *(q = &a.i32[0]) ^= 5; return a.i32[0] + a.i32[1]; }
static int across(int v) { struct { short s[3]; } a; a.s[0] = v; a.s[1] = v + 1; a.s[2] = v + 2; return *(int *)&a.s[1]; }
static int tail(int v) { struct { int i; unsigned char c[3]; } a; a.i = v; a.c[0] = 1; a.c[1] = v; a.c[2] = 3; return *(unsigned short *)(a.c + 1) + ((unsigned char *)&a.i)[2]; }
static int half(int v) { L a = two(v, v * 5), b = two(1, 2); memcpy(&b.u16[1], &a.u16[1], 2); memcpy(&b.i32[1], &a.i32[1], 4); return b.i32[0] * 3 + b.i16[3]; }
static int cleared(int v) { L a; memset(&a, 0, sizeof a); a.u8[2] = v; a.i16[2] = v; return a.i32[0] + a.i32[1]; }
static int turns(int n) { L a = two(0, 0); int i; for (i = 0; i < n; i++) { a.u16[0] += 40000; a.i32[0] ^= i; a.u8[5] = a.u8[0]; } return a.i32[0] + a.i32[1]; }
static int logic(int v) { L a = two(v, 0); a.u8[0] = v > 5; a.u8[1] = !v; return a.i32[0]; }

int main(void) {
  int i; unsigned s = 0;
  for (i = 0; i < 50; i++) s = s * 7 + mix(i * 1234567, 987654321 - i * 7654321); printf("mix %u\n", s);
  printf("narrow %d %d\n", narrow(0x89abcdef), narrow(-2)); printf("put %d %d\n", put(0x12345678), put(-99)); printf("self %d %d\n", self(0x7654321), self(-1));
  printf("order %d %d\n", order(0x1234567), order(-1)); printf("part %d cutf %d\n", part(-7), cutf(-7)); printf("late %u %u %u\n", late(0x12345678, 1), late(0x92345678, 2), late(5, 7)); printf("unread %d\n", unread(0x12345678)); printf("across %d\n", across(0x7ffe)); printf("tail %d\n", tail(0x1234567)); printf("half %d\n", half(0x76543210));
  printf("cleared %d\n", cleared(-3)); printf("turns %d\n", turns(1000)); printf("logic %d %d\n", logic(0x5a5a5a5a), logic(0));
  return 0;
}
