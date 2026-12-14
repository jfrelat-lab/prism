// gate-mremap.mjs — mremap shrinks and grows in place, refuses to grow over a neighbour, and moves when allowed.
//
//   node tools/gate-mremap.mjs
//
// It used to answer every call with the same address. PHP's allocator grows a block with flags 0 and takes any
// answer but MAP_FAILED for a block grown in place: told yes, it writes over what lies there.
//
// The expected line is Linux's mremap(2), reasoned and not measured: the i386 container runs under qemu-user on an
// ARM host, whose mremap loses the mapping on the grow after a shrink (the same C faults there, static or not).
// Run natively on an i386 or amd64 machine, the program below is its own oracle.
//
// RED CONTROL: the old mremap (the address back, always) must give another line.
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { ENV } from '../src/env/registry.js';

const source = `
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
int main(void) {
  char *a = mmap(NULL, 12 * 4096, 3, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0), *b = a + 8 * 4096, *c;
  memset(a, 1, 12 * 4096);
  printf("shrink %d ", mremap(a, 8 * 4096, 4 * 4096, 0) == (void *)a);
  printf("grow %d ", mremap(a, 4 * 4096, 8 * 4096, 0) == (void *)a);
  printf("%d %d %d ", a[4095], a[4 * 4096], b[0]);
  printf("refused %d ", mremap(a, 8 * 4096, 9 * 4096, 0) == MAP_FAILED);
  c = mremap(a, 8 * 4096, 64 * 4096, MREMAP_MAYMOVE);
  printf("moved %d %d %d %d %d", c != a, c[0], c[5 * 4096], c[63 * 4096], b[0]);
  return 0;
}`;
const WANT = 'shrink 1 grow 1 1 0 1 refused 1 moved 1 1 0 0 1';
const run = (perturb) => {
  const p = compileProgram([{ file: 'mremap.c', source }], { resolve: builtinHeaderResolver({}), memory: 16 * 1024 * 1024 });
  ENV.stdio.install(p.M, {}, {});
  perturb?.(p.M);
  return p.run(['mremap']).stdout;
};
let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
const got = run();
check(got === WANT, `mremap: ${got}`);
const red = run((M) => { M.rt.mremap = (a) => a; });
check(red !== WANT, `control, the address back always: ${red}`);
console.log(bad ? `\n${bad} WRONG` : '\nmremap answers as Linux does, and the control turns red.');
process.exit(bad ? 1 : 0);
