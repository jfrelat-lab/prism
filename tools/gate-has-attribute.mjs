// gate-has-attribute.mjs — __has_attribute as each gcc had it, and as PRISM answers it for a target naming that gcc.
//
// tools/oracle/has-attribute.sh ran in every prism-gcc image (tools/oracle/gcc-images.sh) and printed whether the
// gcc has __has_attribute, and its answer for the names the corpus asks about (Wine 8.0's debug.h, CPython 3.15,
// PHP, sqlite, libpng, freeciv) and those PRISM treats specially. goldens/has-attribute-gcc.json keeps the lines.
//
//   node tools/gate-has-attribute.mjs              check PRISM against the golden
//   node tools/gate-has-attribute.mjs --capture F  rebuild the golden from has-attribute.sh's output
//
// Checks, for every measured gcc, PRISM given that gcc (compile.gcc through src/toolchain.js): `#ifdef
// __has_attribute` as the gcc says; each name's value the gcc's, except PRISM_LACKS_ATTRIBUTES (what PRISM refuses
// or does not carry out), which answer 0; `__packed__` as `packed`; an unknown name 0. Without compile.gcc, PRISM is
// its __GNUC__ 4.9 and has none. Red controls: the table without the PRISM exceptions disagrees, and a gcc 12 row
// run without the option says no.

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '../src/compile.js';
import { gccOrders, GCC_ATTRIBUTES, PRISM_LACKS_ATTRIBUTES, gccSeries } from '../src/toolchain.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GOLDEN = join(ROOT, 'goldens/has-attribute-gcc.json');
const md5 = createHash('md5').update(readFileSync(join(ROOT, 'tools/oracle/has-attribute.sh'))).digest('hex');

if (process.argv[2] === '--capture') {
  const lines = readFileSync(process.argv[3], 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  writeFileSync(GOLDEN, JSON.stringify({ has_attribute_sh_md5: md5, lines }, null, 1) + '\n');
  console.log(`wrote ${GOLDEN}: ${lines.length} lines`);
  process.exit(0);
}

const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
let fails = 0, passes = 0;
const check = (ok, what) => { if (ok) passes++; else { fails++; console.log(`  FAIL ${what}`); } };
check(golden.has_attribute_sh_md5 === md5, 'the golden is the one tools/oracle/has-attribute.sh wrote (its md5)');

const VALUES = ['201904', '201309', '200809', '1', '0'];
// What PRISM's preprocessor says: `#ifdef __has_attribute`, then each name's value as one of VALUES.
const probe = (names) => `#include <stdio.h>
int main(void) {
#ifdef __has_attribute
  printf("yes");
${names.map((n) => VALUES.map((v, i) => `#${i ? 'elif' : 'if'} __has_attribute(${n}) == ${v}\n  printf(" ${n}=${v}");`).join('\n') + `\n#else\n  printf(" ${n}=?");\n#endif`).join('\n')}
#else
  printf("no");
#endif
  return 0;
}
`;
const prism = (opts, names) => {
  const [has, ...vals] = compile(probe(names), { file: 'ha.c', ...opts }).run().stdout.split(' ');
  return { has, vals: Object.fromEntries(vals.map((x) => x.split('='))) };
};

let rows = 0, yes = 0;
for (const line of golden.lines) {
  const m = /^(\S+) gcc-(\S+) has_attribute:(yes|no)((?: \S+=\S+)*)$/.exec(line);
  if (!m) { check(false, `a golden line this gate reads: ${line}`); continue; }
  rows++;
  const [, release, gcc, has, rest] = m;
  const measured = Object.fromEntries(rest.trim().split(/\s+/).filter(Boolean).map((x) => x.split('=')));
  const names = Object.keys(measured);
  const opts = { hasAttribute: gccOrders(gcc, 'c').hasAttribute ?? null };
  const p = prism(opts, names);
  check(p.has === has, `gcc ${gcc} (${release}): __has_attribute ${has}, PRISM ${p.has}`);
  if (has !== 'yes') continue;
  yes++;
  // the table in src/toolchain.js is the measurement
  const row = GCC_ATTRIBUTES[gccSeries(gcc)] ?? {};
  for (const n of names) {
    if (n === 'x' || n === '__packed__') continue;
    check((row[n] ?? '0') === measured[n], `gcc ${gcc}: src/toolchain.js says ${n}=${row[n] ?? '0'}, gcc ${measured[n]}`);
  }
  for (const n of names) {
    const want = n === '__packed__' ? measured.packed : PRISM_LACKS_ATTRIBUTES.includes(n) ? '0' : measured[n];
    check(p.vals[n] === want, `gcc ${gcc}: PRISM __has_attribute(${n}) = ${p.vals[n]}, want ${want}${PRISM_LACKS_ATTRIBUTES.includes(n) ? ' (PRISM lacks it)' : ''}`);
  }
}
check(rows >= 12 && yes >= 4, `the golden covers 12 gcc releases, 4 with __has_attribute (${rows}, ${yes})`);
check(prism({}, ['aligned']).has === 'no', 'without compile.gcc PRISM is gcc 4.9: no __has_attribute');

// Red controls.
const gcc12 = golden.lines.find((l) => l.startsWith('bookworm '));
check(gcc12 && PRISM_LACKS_ATTRIBUTES.some((n) => /=1\b/.test((gcc12.match(new RegExp(` ${n}=\\S+`)) ?? [''])[0])),
  'red: gcc 12 answers 1 for an attribute PRISM lacks, so the exceptions are observable');
check(prism({ hasAttribute: GCC_ATTRIBUTES['12'] }, ['vector_size']).vals.vector_size === '1', 'red: the raw gcc 12 table would answer vector_size=1');

console.log(`gate-has-attribute: ${rows} gcc releases (${yes} with __has_attribute); ${passes} checks pass, ${fails} fail`);
process.exit(fails ? 1 : 0);
