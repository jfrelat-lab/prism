/*
 * interp.c -- a bytecode interpreter whose dispatch switch has every way out of an arm, for
 * tools/gate-outline.mjs: fall-through into the next arm, break, continue of the loop around the switch,
 * return with a value, a return from a nested loop inside an arm, a nested switch whose breaks stay
 * inside, a local declared in an arm, the enclosing function's locals read and written, and a goto out of
 * the loop that structure.js turns into a labelled break, and a goto that stays inside its arm; and the
 * enclosing function's function-pointer parameter CALLED inside an arm (ImGui's InputTextEx calls its
 * `callback` so), which must stay an indirect call through the pinned slot.
 */
#include <stdio.h>

static int trace[64];
static int ntrace;

static int twist(int v) { return (v & 7) + 1; }

static int run(const unsigned char *code, int n, int acc, int (*hook)(int)) {
  int pc = 0, steps = 0, scratch = 7;
  while (pc < n) {
    steps++;
    switch (code[pc++]) {
    case 0:                                   /* nop, falls into 1 */
      trace[ntrace++ & 63] = 0;
    case 1:
      acc += 1;
      break;
    case 2: {                                 /* add immediate, a local of its own */
      int imm = code[pc++];
      acc += imm;
      break;
    }
    case 3:                                   /* skip the next byte: continue the loop */
      pc++;
      continue;
    case 4:                                   /* halt with a value */
      return acc * 1000 + steps;
    case 5: {                                 /* inner loop with an early return */
      int i;
      for (i = 0; i < 10; i++) {
        if (acc > 50) return -acc;
        acc += i;
      }
      break;
    }
    case 6:                                   /* nested switch: its breaks are its own */
      switch (acc & 3) {
      case 0: acc ^= 5; break;
      case 1: acc += 9; break;
      default: acc -= 2; break;
      }
      scratch = scratch * 3 + acc;            /* the enclosing function's local, written */
      if (hook) acc += hook(acc);             /* ...and its function pointer, called */
      break;
    case 7:
      if (acc > 30) goto out;                 /* out of the loop: a labelled break */
      acc *= 2;
      break;
    case 8: case 9:                           /* two labels, one arm */
      acc -= code[pc - 1];
      break;
    case 10: {                                /* a goto inside the arm: a labelled block of its own */
      if (acc & 1) goto odd;
      acc += 4;
    odd:
      acc ^= 1;
    }
      break;
    default:
      acc = -1;
      return acc;
    }
    trace[ntrace++ & 63] = acc;
  }
out:
  return acc + scratch * 100000 + steps;
}

int main(void) {
  static const unsigned char p1[] = { 0, 1, 2, 5, 3, 99, 6, 7, 8, 9, 7, 7, 7, 4 };
  static const unsigned char p2[] = { 2, 20, 5, 1, 1 };
  static const unsigned char p3[] = { 6, 6, 10, 6, 2, 3, 6, 10, 10, 7, 7, 1 };
  static const unsigned char p4[] = { 1, 1, 42 };
  int i, h = 0;
  printf("%d\n", run(p1, sizeof p1, 0, 0));
  printf("%d\n", run(p2, sizeof p2, 0, 0));
  printf("%d\n", run(p3, sizeof p3, 3, twist));
  printf("%d\n", run(p4, sizeof p4, 0, 0));
  printf("%d\n", run(p1, sizeof p1, 0, twist));
  for (i = 0; i < 64; i++) h = h * 31 + trace[i];
  printf("trace %d %d\n", ntrace, h);
  return 0;
}
