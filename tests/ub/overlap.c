/* overlap.c -- copies whose source and destination overlap, a byte or a word at a time.
 *
 * A copy loop through two pointers into one array: what a step stores, a later step reads. A pass that keeps
 * the value it read across the store, or reads ahead, smears differently.
 */
#include <stdio.h>

static void copy(char *d, const char *s, int n) { while (n--) *d++ = *s++; }
static void words(int *d, const int *s, int n) { int i; for (i = 0; i < n; i++) d[i] = s[i] + 10; }

int main(void) {
  char b[9] = "abcdefgh";
  int w[6] = { 1, 2, 3, 4, 5, 6 }, i;
  copy(b + 1, b, 7);
  printf("bytes %s\n", b);
  words(w + 1, w, 5);
  for (i = 0; i < 6; i++) printf("%d ", w[i]);
  printf("\n");
  /* backwards: each word read before it is written */
  copy(b, b + 2, 6);
  printf("down %s\n", b);
  return 0;
}
