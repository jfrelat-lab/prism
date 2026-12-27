/* What is known of a number through shifts, masks, sums and remainders, at the edges of each type. */
#include <stdio.h>
typedef unsigned char u8; typedef unsigned short u16; typedef signed char s8;

/* Every cut to 16 bits in the loop is of a number that has no more. */
static u16 step(u8 data, u16 crc) {
  u8 i, x, carry;
  for (i = 0; i < 8; i++) {
    x = (u8)((data & 1) ^ ((u8)crc & 1));
    data >>= 1;
    if (x == 1) { crc ^= 0x4002; carry = 1; } else carry = 0;
    crc >>= 1;
    if (carry) crc |= 0x8000; else crc &= 0x7fff;
  }
  return crc;
}
/* Called through a pointer without a prototype: the caller passes ints of any size. */
static int cut(a, b) u8 a; s8 b; { u8 x = a, y = a; s8 z = b, t = b; return (x + y) * 1000 + z + t; }
static int (*any)() = cut;

static void line(int a, unsigned u) {
  u8 b = a, c = u; s8 s = a, t = u; u16 w = a; short h = u; int i = a & 63, j = (a >> 5) & 31;
  u8 n1 = b >> 1, n2 = b | c, n3 = b ^ c, n4 = (b >> 4) + (c >> 4), n5 = b + c, n6 = b - c, n7 = (b & 15) << 4, n8 = b << 1, n9 = b | 256, n10 = (b & 128) | (c & 65);
  s8 m1 = s >> 1, m2 = s | t, m3 = s ^ t, m4 = b >> 1, m5 = b, m6 = s + 1, m7 = (b & 63) - (c & 63), m8 = (b & 127) - 128, m9 = (b & 127) - 129, m10 = -(b & 128);
  u16 k1 = b << 8, k2 = b << 9, k3 = w >> 1, k4 = w | b, k5 = b * c, k6 = (b << 7) + (c << 7), k7 = (b << 8) + (c << 8), k8 = u >> 16, k9 = u >> 15, k10 = a >> 16;
  short g1 = h >> 3, g2 = w >> 1, g3 = w, g4 = b - c, g5 = a % 32768, g6 = a % 32770, g7 = (w & 32767) + 1, g8 = -(w & 32767) - 1;
  printf("bytes %d %u: %d %d %d %d %d %d %d %d %d %d\n", a, u, n1, n2, n3, n4, n5, n6, n7, n8, n9, n10);
  printf("chars %d %u: %d %d %d %d %d %d %d %d %d %d\n", a, u, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10);
  printf("words %d %u: %d %d %d %d %d %d %d %d %d %d\n", a, u, k1, k2, k3, k4, k5, k6, k7, k8, k9, k10);
  printf("shorts %d %u: %d %d %d %d %d %d %d %d\n", a, u, g1, g2, g3, g4, g5, g6, g7, g8);
  { u8 r1 = a % 7, r2 = a % 256, r3 = a % 257, r4 = u % 200, r5 = (unsigned)s % 7, r6 = (unsigned)(i - 40) % 100, r7 = a % (j + 1), r8 = i % (j - 9 ? j - 9 : 1); s8 r9 = a % 128, r10 = a % 129, r11 = (unsigned)s % 7u, r12 = u % 128;
    printf("rest %d %u: %d %d %d %d %d %d %d %d %d %d %d %d\n", a, u, r1, r2, r3, r4, r5, r6, r7, r8, r9, r10, r11, r12); }
  /* Each is in its type by the wrong rule, and beyond it by the right one. */
  { u8 e1 = (i % 6 | j % 3) + 250, e2 = s ^ t, e3 = i % (j - 40) + 230, e4 = w >> 7, e5 = (i & 7) << 6; s8 e6 = (unsigned)(i - 64) % 100u + 100;
    printf("edge %d %u: %d %d %d %d %d %d\n", a, u, e1, e2, e3, e4, e5, e6); }
  { int x1 = i << 25, x2 = i << 26, x3 = (int)((unsigned)i << 27) >> 27, x4 = (b << 23) + (c << 23), x5 = (int)((u >> 1) + 1u) < 0; unsigned y1 = u >> 1, y2 = u >> 0;
    printf("ints %d %u: %d %d %d %d %d %u %u %d %d\n", a, u, x1, x2, x3, x4, x5, y1, y2, (int)y2 < 0, (int)(y2 | 1) < 0); }
}

int main(void) {
  static const int V[] = { 0, 1, -1, 2, 127, 128, 129, -127, -128, -129, 255, 256, 257, 32767, 32768, 65535, 65536, -32768, -32769, 0x7fffffff, -2147483647 - 1, 0x40000000, 1234567, -7654321 };
  int i, j; u16 crc = 0;
  for (i = 0; i < 600; i++) crc = step((u8)(i * 7), crc);
  printf("step %d %d %d\n", crc, step(255, 65535), step(0, 1));
  for (i = 0; i < 200; i++) line(i * 7, i);
  for (i = 0; i < 24; i++) { printf("cut %d: %d %d\n", V[i], any(V[i], V[23 - i]), any(5, V[i])); for (j = 0; j < 24; j += 1 + i % 3) line(V[i], V[j]); }
  return 0;
}
