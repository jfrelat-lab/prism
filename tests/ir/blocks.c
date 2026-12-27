/* Blocks of a size known here: records assigned, memcpy, memmove, memset, and strcpy of a literal. */
#include <stdio.h>
#include <string.h>
typedef unsigned char byte;

static byte from[512], to[512];
static int trace;
static void *seen(void *p, int n) { trace = trace * 31 + n; return p; }
static void fill(byte *p, int seed) { int i; for (i = 0; i < 512; i++) p[i] = (byte)(seed = seed * 109 + 57); }
static unsigned sum(const byte *p) { unsigned h = 5381; int i; for (i = 0; i < 512; i++) h = h * 33 ^ p[i]; return h; }

struct r1 { byte b[1]; };
struct r2 { byte b[2]; };
struct r3 { byte b[3]; };
struct r4 { byte b[4]; };
struct r5 { byte b[5]; };
struct r6 { byte b[6]; };
struct r7 { byte b[7]; };
struct r8 { byte b[8]; };
struct r9 { byte b[9]; };
struct r10 { byte b[10]; };
struct r11 { byte b[11]; };
struct r12 { byte b[12]; };
struct r13 { byte b[13]; };
struct r15 { byte b[15]; };
struct r16 { byte b[16]; };
struct r17 { byte b[17]; };
struct r20 { byte b[20]; };
struct r23 { byte b[23]; };
struct r24 { byte b[24]; };
struct r31 { byte b[31]; };
struct r32 { byte b[32]; };
struct r33 { byte b[33]; };
struct r48 { byte b[48]; };
struct r63 { byte b[63]; };
struct r64 { byte b[64]; };
struct r65 { byte b[65]; };
struct r100 { byte b[100]; };

#define SIZE(n) \
  fill(from, n); fill(to, n + 1); *(struct r##n *)(to + 101) = *(struct r##n *)(from + 53); printf("record_%d %08x\n", n, sum(to)); \
  fill(to, n + 2); memcpy(to + 7, from + 9, n); printf("memcpy_%d %08x\n", n, sum(to)); \
  memmove(to + 203, to + 200, n); printf("up_%d %08x\n", n, sum(to)); memmove(to + 200, to + 203, n); printf("down_%d %08x\n", n, sum(to)); \
  memset(to + 31, 0, n); printf("zero_%d %08x\n", n, sum(to)); memset(to + 33, 0x1a5, n); printf("set_%d %08x\n", n, sum(to));

typedef struct { char name[31]; int kind; double weight; } entry;
/* everything here is a block of a known size: no call is left */
static int step(entry *a, entry *b, byte *out) {
  float f = 1.5f; int bits;
  *a = *b;
  memcpy(out, a, sizeof(entry));
  memset(b, 0, sizeof *b);
  strcpy(a->name, "DHRYSTONE PROGRAM, SOME STRING");
  memcpy(&bits, &f, sizeof bits);
  return bits;
}
/* what copies is the runtime's only if the program has none of its own */
static char *strncat_(char *d, const char *s) { return strcat(d, s); }
static int own_calls;
static void *mine(void *d, const void *s, size_t n) { own_calls++; return memcpy(d, s, n); }

int main(void) {
  entry a, b; byte *p; char text[80]; int i, n = 13;
  SIZE(1)
  SIZE(2)
  SIZE(3)
  SIZE(4)
  SIZE(5)
  SIZE(6)
  SIZE(7)
  SIZE(8)
  SIZE(9)
  SIZE(10)
  SIZE(11)
  SIZE(12)
  SIZE(13)
  SIZE(15)
  SIZE(16)
  SIZE(17)
  SIZE(20)
  SIZE(23)
  SIZE(24)
  SIZE(31)
  SIZE(32)
  SIZE(33)
  SIZE(48)
  SIZE(63)
  SIZE(64)
  SIZE(65)
  SIZE(100)
  memset(&b, 0, sizeof b); strcpy(b.name, "one"); b.kind = 7; b.weight = 2.5; memset(&a, 1, sizeof a);
  printf("step %08x", step(&a, &b, to)); printf(" %s %d %g %d %s\n", a.name, a.kind, a.weight, b.kind, (char *)to);
  /* the value of the call, and its arguments worked out once, in an order both compilers give one at a time */
  p = memcpy(seen(to, 1), from, 24); printf("value %d %d\n", (int)(p - to), trace);
  p = (byte *)strcpy(seen(text, 2), "abc") + 1; printf("value_text %s %d\n", (char *)p, trace);
  p = memset(seen(to, 3), 0, 12); printf("value_zero %d %d %d\n", (int)(p - to), to[11], trace);
  memset(text, 'x', sizeof text); strcpy(text, "ab\0cd"); printf("nul %d %d %d\n", text[2], text[3], text[5]);
  memset(text, 'x', sizeof text); strcpy(text, ""); printf("empty %d %d\n", text[0], text[1]);
  strcpy(text, "a literal of more than sixty-four characters, which is copied by the function"); printf("long %s\n", text);
  memcpy(to, from + 3, n); memset(to + 40, 0, n); printf("counted %08x\n", sum(to));
  mine(to + 5, from, 9); printf("own %d %08x\n", own_calls, sum(to));
  text[4] = 0; printf("cat %s\n", strncat_(text, "tail"));
  for (i = 0; i < 3; i++) { struct r12 v[4]; memset(v, 0, sizeof v); v[i].b[i] = 9; v[3] = v[i]; memcpy(to + 12 * i, &v[3], sizeof v[3]); }
  printf("loop %08x\n", sum(to));
  return 0;
}
