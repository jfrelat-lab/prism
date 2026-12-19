// gate-stdc.mjs — the C standard a program was compiled for, as each gcc chose it and as PRISM does.
//
// tools/oracle/stdc.sh ran in every prism-gcc image (tools/oracle/gcc-images.sh: the gcc and glibc of
// each Debian i386 release, potato to bookworm) and printed the C standard its gcc compiles by default
// (__STDC_VERSION__), whether <assert.h> defines static_assert by default and under _GNU_SOURCE, and, in
// bookworm, the macros every -std value sets. goldens/stdc-gcc.json keeps the lines.
//
//   node tools/gate-stdc.mjs                 check PRISM against the golden
//   node tools/gate-stdc.mjs --capture F     rebuild the golden from stdc.sh's output
//
// Checks: every measured gcc has a row in src/toolchain.js's GCC_STD, and PRISM given that gcc
// (compile.gcc -> compile.std) prints its __STDC_VERSION__; under a glibc of 2.16 or later -- PRISM's
// headers are 2.36's -- it defines static_assert exactly when that release's <assert.h> does; each -std
// value sets __STDC_VERSION__, __STRICT_ANSI__ and i386 as gcc 12 sets them. Red controls: compile.std
// ignored, strictness ignored, and an unmeasured series (5) refused.

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '../src/compile.js';
import { GCC_STD, gccSeries, gccOrders } from '../src/toolchain.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GOLDEN = join(ROOT, 'goldens/stdc-gcc.json');
const md5 = createHash('md5').update(readFileSync(join(ROOT, 'tools/oracle/stdc.sh'))).digest('hex');

if (process.argv[2] === '--capture') {
  const lines = readFileSync(process.argv[3], 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  writeFileSync(GOLDEN, JSON.stringify({ stdc_sh_md5: md5, lines }, null, 1) + '\n');
  console.log(`wrote ${GOLDEN}: ${lines.length} lines`);
  process.exit(0);
}

const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
let fails = 0, passes = 0;
const check = (ok, what) => { if (ok) passes++; else { fails++; console.log(`  FAIL ${what}`); } };
check(golden.stdc_sh_md5 === md5, 'the golden is the one tools/oracle/stdc.sh wrote (its md5)');

// What PRISM's preprocessor and headers say under `opts`: the three macros, and static_assert by default
// and under _GNU_SOURCE.
const PROBE = (gnu) => `${gnu ? '#define _GNU_SOURCE\n' : ''}#include <stdio.h>
#include <assert.h>
#define S_(x) #x
#define S(x) S_(x)
int main(void) {
#ifdef __STDC_VERSION__
  printf("%s ", S(__STDC_VERSION__));
#else
  printf("none ");
#endif
#ifdef __STRICT_ANSI__
  printf("strict:%s ", S(__STRICT_ANSI__));
#else
  printf("strict:none ");
#endif
#ifdef i386
  printf("i386:%s ", S(i386));
#else
  printf("i386:none ");
#endif
#ifdef static_assert
  printf("yes");
#else
  printf("no");
#endif
  return 0;
}
`;
const prism = (opts, gnu = false) => {
  const [ver, strict, i386, sa] = compile(PROBE(gnu), { file: 'stdc.c', ...opts }).run().stdout.split(' ');
  return { ver, strict: strict.slice(7), i386: i386.slice(5), sa };
};
const glibcAtLeast = (v, want) => { const [a, b] = v.split(/[.-]/).map(Number); return a > want[0] || (a === want[0] && b >= want[1]); };

let rows = 0, stds = 0;
for (const line of golden.lines) {
  let m = /^(\S+) gcc-(\S+) libc6-(\S+) c:(\S+) c\+\+:(\S+) static_assert:(yes|no) gnu_source:(yes|no)$/.exec(line);
  if (m) {
    rows++;
    const [, release, gcc, libc, c, , sa, sag] = m;
    check(GCC_STD[gccSeries(gcc)], `gcc ${gcc} (${release}) has a row in src/toolchain.js's GCC_STD`);
    const opts = { std: gccOrders(gcc, 'c').std };
    const plain = prism(opts), gnu = prism(opts, true);
    check(plain.ver === c, `gcc ${gcc} (${release}): __STDC_VERSION__ ${c}, PRISM ${plain.ver}`);
    if (glibcAtLeast(libc, [2, 16])) {
      check(plain.sa === sa && gnu.sa === sag, `gcc ${gcc} + glibc ${libc} (${release}): static_assert ${sa}/${sag}, PRISM ${plain.sa}/${gnu.sa}`);
    }
    continue;
  }
  m = /^(\S+) std (\S+): (\S+) strict:(\S+) i386:(\S+)$/.exec(line);
  if (m) {
    stds++;
    const [, , std, ver, strict, i386] = m;
    const p = prism({ std });
    check(p.ver === ver && p.strict === strict && p.i386 === i386,
      `-std=${std}: ${ver} strict:${strict} i386:${i386}, PRISM ${p.ver} strict:${p.strict} i386:${p.i386}`);
    continue;
  }
  check(false, `a golden line this gate reads: ${line}`);
}
check(rows >= 12 && stds >= 8, `the golden covers 12 gcc releases and 8 -std values (${rows}, ${stds})`);

// Red controls.
const stretch = golden.lines.find((l) => l.startsWith('stretch '));
check(stretch && prism({}).ver !== /c:(\S+)/.exec(stretch)[1], 'red: compile.std ignored, gcc 6 prints no __STDC_VERSION__');
check(prism({ std: 'gnu11' }).strict !== prism({ std: 'c11' }).strict, 'red: c11 and gnu11 differ in __STRICT_ANSI__');
let refused = false; try { gccOrders('5'); } catch { refused = true; }
check(refused, 'red: an unmeasured series (gcc 5) is refused');
let badStd = false; try { prism({ std: 'c23' }); } catch { badStd = true; }
check(badStd, 'red: a standard PRISM does not model (c23) is refused');

console.log(`gate-stdc: ${rows} gcc releases, ${stds} -std values; ${passes} checks pass, ${fails} fail`);
process.exit(fails ? 1 : 0);
