// gate-stdout.mjs — what a program writes reaches the console from its memory as it does through strings.
//
// The reference is the same program with M.write.bytes taken away, so that each piece is made a string first: the output, the
// text cells and the cursor are the same. The program mixes puts, fputs, fwrite, printf and putchar, bytes above 0x7f, control
// characters, lines longer than the screen (one on the last screen), a write larger than a run, and the host putting text there itself.
//
// THE WORK IS COUNTED, not timed: how many pieces 20,000 lines leave on stdout.
//
// RED CONTROLS: the new line of puts left out, a run that never ends, a run gone on with after the host wrote, a control
// character drawn, a run not kept when it grows, a run of cells drawn on past a tab or past the row's end, the cursor not put
// back.
import { fileURLToPath } from 'node:url';
import { mutating, redAll } from './mutate.mjs';
const red = await mutating();
const { compileProgram } = await import('../src/compile.js');

const source = `
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <unistd.h>
int main(void) {
  static char all[256], line[300]; char *big; int i;
  for (i = 0; i < 255; i++) all[i] = i + 1;
  puts("one"); fputs("two", stdout); putchar('\\n'); printf("%s %d\\n", "three", 4); puts("");
  fputs("", stdout); fwrite(all, 1, 255, stdout); fputs(all, stdout); puts(all);
  for (i = 0; i < 300; i += 7) { memset(line, 'a' + i % 26, i); line[i] = 0; puts(line); fputs(line, stdout); }
  getpid(); puts("after the host"); getpid(); fputs("tab\\there\\rback\\b\\b!", stdout);
  big = malloc(3 << 20); for (i = 0; i < 3 << 20; i++) big[i] = i % 71 == 70 ? 10 : 33 + i % 90;
  fwrite(big, 1, 1500000, stdout); fwrite("a\\0b", 1, 3, stdout); fwrite(big, 1, 3 << 20, stdout);
  fputs("to stderr\\n", stderr);
  for (i = 0; i < 20000; i++) puts("a line of the many");
  memset(line, 'z', 170); line[170] = 0; puts(line);
  fputs("end\\tat 8\\b!", stdout);
  return 0;
}`;
function run(strings) {
  const p = compileProgram([{ file: 'x.c', source }], { memory: 16 << 20 }), { M } = p;
  let hosts = 0;
  M.rt.getpid = () => { M.write(hosts++ ? 'caf\u00e9\n' : 'h\u014dst \u2014 \u{1f600}\n'); return 0; };
  if (strings) delete M.write.bytes;
  const { code, stdout } = p.run();
  return { code, stdout, pieces: M.stdout.length, joined: M.stdout.join(''), cells: Buffer.from(M.u8.slice(0xb8000, 0xb8000 + 4000)).toString('latin1'), cursor: `${M.u8[0x450]},${M.u8[0x451]}` };
}
const a = run(false), b = run(true), wrong = [];
for (const k of ['code', 'stdout', 'joined', 'cells', 'cursor']) if (a[k] !== b[k]) wrong.push(k);
// Both ways share the runs: these are held to what the program says.
const lines = 'a line of the many\n'.repeat(20000);
if (!a.stdout.startsWith('one\ntwo\nthree 4\n\n')) wrong.push('start');
if (!a.stdout.includes('h\u014dst \u2014 \u{1f600}\nafter the host\ncaf\u00e9\ntab\there\rback\b\b!')) wrong.push('host');
if (!a.stdout.endsWith(`${lines}${'z'.repeat(170)}\nend\tat 8\b!`)) wrong.push('lines');
if (!a.cells.slice(24 * 160).startsWith([...'end     at !'].join('\x07'))) wrong.push('row');
if (a.pieces > 30) wrong.push(`pieces:${a.pieces}`);

if (red) { console.log(`wrong: ${wrong.join(' ')}`); process.exit(0); }
let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : 'FAIL '} ${what}`); };
check(!wrong.length, `${a.stdout.length} characters, the cells and the cursor as through strings, in ${a.pieces} pieces (30 at most)${wrong.length ? `, but for ${wrong.join(' ')}` : ''}`);
const file = '/src/env/console.js';
for (const { title, seen, why } of await redAll(fileURLToPath(import.meta.url), [
  { title: 'the new line of puts left out', file, change: ['if (line) { b[at + n] = 10; show(10); }', ''] },
  { title: 'a piece for each write', file, change: ['if (run === null ||', 'if (true ||'] },
  { title: 'a run gone on with after the host wrote', file, change: ['M.stdout.at(-1) !== run ||', ''] },
  { title: 'a control character drawn', file, change: ['} else if (code === 13 || code === 8 || code === 9 || code === 7) {\n      setPos(col, row); putc(code);', '} else if (code === 13 || code === 8 || code === 7) {\n      setPos(col, row); putc(code);'] },
  { title: 'a run not kept when it grows', file, change: ['b.set(run.b); run.b = b;', 'run.b = b;'] },
  { title: 'a run of cells drawn on past a tab', file, change: ['if (d < 32 && (d === 10 || d === 13 || d === 8 || d === 9 || d === 7)) break;', 'if (d < 32 && (d === 10 || d === 13 || d === 8 || d === 7)) break;'] },
  { title: 'a run of cells drawn on past the row\'s end', file, change: ['end = Math.min(n, i + TEXT_COLS - col)', 'end = n'] },
  { title: 'the cursor not put back', file, change: ['if (line) { b[at + n] = 10; show(10); }\n    setPos(col, row);', 'if (line) { b[at + n] = 10; show(10); }'] },
])) check(!!seen?.[0], `red with ${title}: ${why.slice(0, 160)}`);
console.log(`gate-stdout: ${bad ? `${bad} FAILED` : 'ok'}`);
process.exit(bad ? 1 : 0);
