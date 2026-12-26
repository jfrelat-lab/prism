// gate-stdin.mjs — standard input read by characters, by lines and by scanf: what a program sees is what it sees
// under i386 gcc and glibc.
//
// A number ends at the character after it, which is read and pushed back. PRISM's scanf threw that character away, and
// ungetc(c, stdin) always failed, so `scanf("%d")` on "123" read 23: Dhrystone asked for its number of runs and got 0.
//
// RED CONTROLS: the pushed-back character dropped, as before; the end of file kept after a push-back.
import { fileURLToPath } from 'node:url';
import { mutating, redAll } from './mutate.mjs';
import { reference } from './ref-cache.mjs';
const red = await mutating();
const { compileProgram, builtinHeaderResolver } = await import('../src/compile.js');
const { installStdio } = await import('../src/env/stdio.js');

const SOURCE = `#include <stdio.h>
int main(void) {
  int a = 0, b = 0, r, c; float f = 0; char w[20], line[20];
  r = scanf("%d", &a); printf("first %d %d\\n", r, a);
  c = getchar(); printf("after %d\\n", c);
  r = scanf("%d%d", &a, &b); printf("two %d %d %d\\n", r, a, b);
  r = scanf(" %[a-z]%d", w, &a); printf("set %d %s %d\\n", r, w, a);
  r = scanf("%f,%x", &f, &b); printf("float %d %g %d\\n", r, f, b);
  r = scanf("%d", &a); printf("mismatch %d\\n", r);
  c = getc(stdin); printf("left %c\\n", c);
  r = ungetc('Z', stdin); c = getchar(); printf("back %c %c\\n", r, c);
  fgets(line, 20, stdin); printf("line %s", line);
  fscanf(stdin, "%s", w); ungetc('+', stdin); fgets(line, 20, stdin); printf("mixed %s %s", w, line);
  r = scanf("%d", &a); printf("last %d %d %d\\n", r, a, feof(stdin) != 0);
  c = getchar(); printf("end %d %d\\n", c, feof(stdin) != 0);
  r = ungetc('q', stdin); printf("again %c %d\\n", r, feof(stdin) != 0);
  c = getchar(); printf("last_of_all %c %d\\n", c, getchar());
  return 0;
}
`;
const INPUT = '123\n  -7 +45 abc12 2.5,ff xyz\nword rest\n 99';

let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : 'FAIL '} ${what}`); };
const want = String(reference({ 't.c': SOURCE, 'in.txt': INPUT }, 'gcc -w -o t t.c && ./t < in.txt').stdout).trim().split('\n');
const program = compileProgram([{ file: 't.c', source: SOURCE }], { resolve: builtinHeaderResolver(), memory: 8 << 20 });
let at = 0;
installStdio(program.M, { readChar: () => (at < INPUT.length ? INPUT.charCodeAt(at++) : -1) });
const got = program.run(['t']).stdout.trim().split('\n');
const wrong = want.flatMap((l, i) => (l === got[i] ? [] : [l.split(' ')[0]]));
if (red) { console.log(`wrong: ${wrong.join(' ')}`); process.exit(0); }
check(want.length > 10 && !wrong.length, `${want.length} lines as gcc's${wrong.length ? `, but for ${wrong.map((w) => got.find((l) => l.startsWith(`${w} `)) ?? w).join('; ')}` : ''}`);
for (const { title, seen, why } of await redAll(fileURLToPath(import.meta.url), [
  { title: 'a pushed-back character dropped', file: '/src/env/stdio.js', change: ['stdinBack.push(c & 0xff);', ''] },
  { title: 'the end of file kept after a push-back', file: '/src/env/stdio.js', change: ['stdinEof = false;   // pushed back', ''] },
])) check(!!seen?.[0], `red with ${title}: ${why.slice(0, 200)}`);
console.log(`gate-stdin: ${bad ? `${bad} FAILED` : 'ok'}`);
process.exit(bad ? 1 : 0);
