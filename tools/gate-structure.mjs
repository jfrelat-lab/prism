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
// Since 2026-12-14 also `case 1: case 2:` (stacked): the second label was taken for a nested one, and every
// function with two stacked cases, goto or not, became a state machine.
//
// THE CLAIM: each function below is emitted without `switch(_pc)`. THE CONTROL, which must be red: a
// goto INTO a loop past its condition, which no labelled statement can express, still gets the state machine -- were it
// structured, this gate would be checking nothing the fallback could fail.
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
int intoblock(int n) { if (n) goto in; while (n < 10) { n++;
in:
  n *= 2; } return n; }
int stacked(int v) { int r = 0; switch (v) { case 1: case 2: r = 5; break; case 3: default: r = 6; } return r; }
int duff(int v) { int r = 0; switch (v) { case 1: if (r) { case 2: r = 5; } } return r; }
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
for (const fn of ['fwd', 'back', 'both', 'core', 'elsechain', 'nested', 'intoloop', 'hop', 'stacked']) {
  const b = body(fn);
  check(b !== null && !b.includes('switch(_pc)'), `${fn}: labelled statements, no state machine`);
}
const ctl = body('intoblock');
check(ctl !== null && ctl.includes('switch(_pc)'), 'control: a goto into a loop past its condition keeps the state machine');
const inner = body('duff');
check(inner !== null && inner.includes('switch(_pc)'), 'control: a case inside an if of the switch keeps the state machine');
console.log(bad ? `\n${bad} WRONG` : '\nevery structured goto shape is emitted as labelled JavaScript.');
process.exit(bad ? 1 : 0);
