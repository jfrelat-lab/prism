// gate-structure.mjs — a goto of a structured shape is emitted as labelled JavaScript, not as the
// state machine.
//
// src/backend/structure.js turns a forward goto into `break L` out of a labelled block, a backward one
// into `continue L` of a loop that runs once, and a goto to a label among a switch's statements into a
// re-entry of the switch. The state machine (`for(;;) switch(_pc)`) stays for the rest. It is exact
// either way -- gate-run's gotos-structured case holds the answers to gcc's -- so what this gate holds
// is the SHAPE, which is what decides speed: DOSBox's CPU core as a state machine was a 1.1 MB function
// V8 never optimised, five times slower on MIRAGE's tube.com than the same core structured.
//
// Since 2026-12-05 also the jumps INTO a statement structure.js rewrites first (elsechain, nested,
// intoloop, hop: the shapes CPython's ceval.c has), with gate-run's gotos-entered holding the answers.
//
// Since 2026-12-18 also a goto into a switch from outside it (sre: sre's DO_JUMP return labels, reached from the
// switch after the dispatch switch), which selects the case before the label with a flag instead of the discriminant;
// sreloop: the same label inside a `while` with a condition, past a declaration in a nested block.
//
// Since 2026-12-18 also a goto from one case into another case's block (predicted: CPython 3.15's
// JUMP_TO_PREDICTED), which re-enters the switch at that case with a flag the block takes down to the label.
//
// Since 2026-12-14 also `case 1: case 2:` (stacked): the second label was taken for a nested one, and every
// function with two stacked cases, goto or not, became a state machine.
//
// Since 2026-12-23 also `goto *table[op]` when the labels are in one block (threaded: Lua's and QuickJS's dispatch,
// src/backend/cgoto.js), a goto between branches of one if (branches), and one to a short tail that returns (tail).
//
// THE CLAIM: each function below is emitted without `switch(_pc)`. THE CONTROL, which must be red: a
// goto INTO a `for` past its initialiser, which entering cannot skip, still gets the state machine -- were it
// structured, this gate would be checking nothing the fallback could fail. (Until 2026-12-18 the control was a goto
// into a `while` past its condition, which the flag now enters: `while (f || c)`.)
//
//   node tools/gate-structure.mjs
import { compile } from '../src/compile.js';

const SOURCE = `
int fwd(int n) { int i, j, s = 0;
  for (i = 0; i < n; i++) for (j = 0; j < n; j++) { s += i * j; if (s > 50) goto done; }
  s = -1;
done:
  return s; }
int back(int x) { int t = 0;
again:
  t++; x = x * 3 + 1; if (x % 7) goto again; return t; }
int both(int n) { int s = 0; if (n < 0) goto mid; s += 100;
mid:
  s += n; n--; if (n > 0) goto mid; return s; }
int core(const unsigned char *c, int len) { int pc = 0, acc = 0, p = 0;
  while (pc < len) { p = 0;
restart:
    switch (c[pc++]) {
    case 0x66: p++; goto restart;
    case 1: acc += 1 + p; break;
    case 2: if (p > 1) goto illegal; acc *= 2; break;
    case 3: continue;
    case 4: goto out;
    default:
    illegal:
      acc -= 100; break;
    }
    acc += 10;
  }
  return acc;
out:
  return -acc; }
int elsechain(int a, int b, int c) { int x = 0;
  if (a) { if (b) goto slow; x = 1; } else if (c) { x = 2; } else {
slow:
    x += 30; }
  return x; }
int nested(int fast, int g, int b) { int x = 0, r = 0;
  if (fast) goto error;
  x = g * 2;
  if (x == 0) { x = b; if (x == 0) {
error:
    r = -1; } r += 2; }
  return r + x; }
int intoloop(int skip, int n) { int a = 0, b = 0;
  if (skip) goto mid;
  for (;;) { a++; if (a > n) break;
mid:
    b++; if (b > 55) break; }
  return a + b; }
int hop(const unsigned char *c, int len) { int pc = 0, acc = 0;
  while (pc < len) {
    if (acc > 40) goto on_error;
next:
    switch (c[pc++]) { case 1: acc += 3; if (pc < len) goto next; break; case 3: goto on_error; default: acc--; }
    acc++;
on_error:
    acc /= 2; }
  return acc; }
int intoblock(int n) { int i; if (n) goto in; for (i = 0; i < 10; i++) { n++;
in:
  n *= 2; } return n; }
int predicted(const unsigned char *c, int len) { int pc = 0, acc = 0;
  while (pc < len) switch (c[pc++]) {
    case 1: { acc += 1000;
pred:;
      int k = c[pc - 1] + 1; acc += k; break; }
    case 2: { if (acc & 1) goto pred; acc += 7; break; }
    default: acc /= 2; }
  return acc; }
int sre(const unsigned char *prog) { int st[16], sp = 0, acc = 0, jump; const unsigned char *pc = prog;
entrance:;
  int local = sp;
dispatch:
  switch (*pc++) {
  case 1: acc += local; goto dispatch;
  case 2: if (sp < 8) { st[sp++] = (int)(pc - prog); st[sp++] = 7; goto entrance;
ret7:
      acc++; } goto dispatch;
  default: goto exit; }
exit:
  if (!sp) return acc;
  jump = st[--sp]; pc = prog + st[--sp];
  switch (jump) { case 7: goto ret7; }
  return -1; }
int sreloop(const unsigned char *prog) { int st[16], sp = 0, acc = 0, n = 0, jump; const unsigned char *pc = prog;
entrance:;
  int local = sp;
dispatch:
  switch (*pc++) {
  case 1: acc += local; goto dispatch;
  case 2: { int t = acc; acc = t * 2; }
    n = 3;
    while (n > sp) { if (sp < 8) { st[sp++] = (int)(pc - prog); st[sp++] = 7; goto entrance;
ret7:
        acc++; } n--; }
    goto dispatch;
  default: goto exit; }
exit:
  if (!sp) return acc;
  jump = st[--sp]; pc = prog + st[--sp];
  switch (jump) { case 7: goto ret7; }
  return -1; }
int stacked(int v) { int r = 0; switch (v) { case 1: case 2: r = 5; break; case 3: default: r = 6; } return r; }
int duff(int v) { int r = 0; switch (v) { case 1: if (r) { case 2: r = 5; } } return r; }
int threaded(const unsigned char *pc) { static const void *const t[] = { &&end, &&inc, &&twice }; int acc = 0;
  goto *t[*pc++];
  { inc: acc++; goto *t[*pc++]; twice: acc *= 2; goto *t[*pc++]; end: return acc; } }
int branches(int op, int v) { int d;
  if (op == 0) { d = v * 2; if (v > 5) goto res; d = -1; } else if (op == 1) { d = v * 3; v++; res: d += v; } else d = 0;
  return d; }
int tail(int a, int b) { if (a) { if (b) goto bad; a++; } if (a > 3) { if (b) { bad: return a * 1000 + b; } return b + 5; } return a; }
int spread(int n) { void *p = n ? &&in : &&out; goto *p; { int k = n; in: n = 2; k = n; } out: return n; }
int main(void) { return 0; }
`;

const src = compile(SOURCE, { file: 'structure.c' }).src;
const body = (fn) => {
  const i = src.search(new RegExp(`function [^(]*\\b${fn}\\(`));
  if (i < 0) return null;
  const j = src.indexOf('\nfunction ', i + 5);
  return src.slice(i, j < 0 ? undefined : j);
};
let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
for (const fn of ['fwd', 'back', 'both', 'core', 'elsechain', 'nested', 'intoloop', 'hop', 'predicted', 'sre', 'sreloop', 'stacked', 'threaded', 'branches', 'tail']) {
  const b = body(fn);
  check(b !== null && !b.includes('switch(_pc)'), `${fn}: labelled statements, no state machine`);
}
const ctl = body('intoblock');
check(ctl !== null && ctl.includes('switch(_pc)'), 'control: a goto into a for past its initialiser keeps the state machine');
const apart = body('spread');
check(apart !== null && apart.includes('switch(_pc)'), 'control: labels as values in two blocks keep the state machine');
const inner = body('duff');
check(inner !== null && inner.includes('switch(_pc)'), 'control: a case inside an if of the switch keeps the state machine');
console.log(bad ? `\n${bad} WRONG` : '\nevery structured goto shape is emitted as labelled JavaScript.');
process.exit(bad ? 1 : 0);
