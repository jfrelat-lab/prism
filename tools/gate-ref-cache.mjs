// gate-ref-cache.mjs — a kept reference is given back only for the question it answered (tools/ref-cache.mjs).
//
// The gates compare PRISM with native programs whose output is kept between runs; an answer given for another
// question would let a defect pass, so each thing that changes the question must run the program again. Every
// program here prints a number of its own container run (/proc/uptime), so that "ran again" is seen, not timed.
//   node tools/gate-ref-cache.mjs
import { reference, referenceCases } from './ref-cache.mjs';
let bad = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}${ok || !detail ? '' : `\n        ${detail}`}`); if (!ok) bad++; };
const stamp = 'cut -d" " -f1 /proc/uptime && cat /proc/sys/kernel/random/uuid';
const SRC = '#include "n.h"\n#include <stdio.h>\nint main(void) { printf("n %d\\n", N); return 0; }\n';
// this run's own question: what an earlier run kept is no part of the test
const files = { 'a.c': `/* ${process.pid} ${Date.now()} */\n${SRC}`, 'n.h': '#define N 1\n' }, cmd = `gcc -o a a.c && ./a && ${stamp}`;
const first = reference(files, cmd).stdout;
check(/^n 1\n/.test(first), 'the program runs, and says what it was given', first);
check(reference(files, cmd).stdout === first, 'asked again, the kept answer');
const other = (what, f, c, want) => { const r = reference(f, c).stdout; check(r !== first && r.startsWith(want), `${what}: it runs again`, r); };
other('a header changed', { ...files, 'n.h': '#define N 2\n' }, cmd, 'n 2\n');
other('a file added', { ...files, extra: '' }, cmd, 'n 1\n');
other('the command changed', files, `${cmd} `, 'n 1\n');
process.env.PRISM_REF_CACHE = '0';
other('PRISM_REF_CACHE=0', files, cmd, 'n 1\n');
delete process.env.PRISM_REF_CACHE;
for (const time of ['first', 'second']) {
  let threw = '';
  try { reference({ 'a.c': files['a.c'] }, cmd); } catch (e) { threw = e.message; }
  check(/n\.h: No such file/.test(threw), `a header the gate forgot to name fails the build, the ${time} time`, threw || 'it answered');
}
const out = reference(files, 'printf "\\000\\377\\n" > bin', { outputs: ['bin'] });
check(reference(files, 'printf "\\000\\377\\n" > bin', { outputs: ['bin'] }).files.bin.equals(out.files.bin) && out.files.bin.toString('hex') === '00ff0a', 'an output file comes back byte for byte', out.files.bin.toString('hex'));
const A = { files: {}, cmd: `echo a; ${stamp}; exit 3` }, B = { files: { x: `${process.pid} ${Date.now()}` }, cmd: `cat x; ${stamp}` };
const one = referenceCases([A]), two = referenceCases([B, A]);
check(one[0].rc === 3 && two[1].out === one[0].out && two[0].out.startsWith(B.files.x), 'a case added runs alone, the others keep their answers, and a failing case is one', JSON.stringify([one, two]));
const seek = referenceCases([{ files: {}, cmd: 'test -p /dev/stdout && echo pipe' }]);
check(seek[0].out === 'pipe\n', "a case's output is a pipe", JSON.stringify(seek));
console.log(bad ? `\ngate-ref-cache: ${bad} check(s) failed` : '\ngate-ref-cache: a kept reference is given back only for the question it answered.');
process.exit(bad ? 1 : 0);
