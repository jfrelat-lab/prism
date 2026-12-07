// gate-evalorder.mjs — the orders C leaves unspecified, as each gcc chose them, and as PRISM does.
//
// tools/oracle/evalorder.c prints the order a compiler ran a call's arguments in (8 shapes) and,
// for 6 assignments whose right side moves what the left side points at, which side it read
// first. tools/oracle/evalorder.sh ran it under the gcc of every Debian i386 release from hamm
// (2.7.2.3, 1998) to bookworm (12), C and C++, -O0 and -O2; goldens/evalorder-gcc.json keeps the
// lines. Abuse is why: Debian's 1998 binary reads `cur->car = compile(s)` right side first, gcc 12
// left side first, and that decides whether its Lisp loses forms to the collector.
//
//   node tools/gate-evalorder.mjs                 check PRISM against the golden
//   node tools/gate-evalorder.mjs --capture F...  rebuild the golden from evalorder.sh's output
//
// Checks: the golden is the one evalorder.c wrote (its own md5), -O0 and -O2 agree in every row
// (else a single line per compiler would be a lie), PRISM with argOrder 'rtl' and assignOrder
// 'rhs' prints gcc 2.7.2.3's C line exactly, and with 'lhs' gcc 12's. Red controls: without
// assignOrder PRISM prints neither, with left-to-right arguments not 2.7.2.3's, and the two gcc
// lines differ (a matrix of equal rows could not tell PRISM anything).

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'tools/oracle/evalorder.c');
const GOLDEN = join(ROOT, 'goldens/evalorder-gcc.json');
const src = readFileSync(SRC, 'latin1');
const md5 = createHash('md5').update(src).digest('hex');

if (process.argv[2] === '--capture') {
  // "<release> gcc-<v> <lang> <opt>:args ... assign ..." — a later line for the same key wins,
  // so a re-run after a fixed install replaces the failed one.
  const rows = {};
  for (const f of process.argv.slice(3))
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      const m = /^(\S+) gcc-(\S+) (c|c\+\+) (-O\d):(args .*)$/.exec(line.trim());
      if (m) rows[`${m[2]} ${m[3]} ${m[4]}`] = { release: m[1], gcc: m[2], lang: m[3], opt: m[4], line: m[5] };
    }
  const compilers = {};
  for (const r of Object.values(rows)) {
    const c = (compilers[r.gcc] ??= { release: r.release });
    (c[r.lang] ??= {})[r.opt] = r.line;
  }
  const order = Object.keys(compilers).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const out = { source: 'tools/oracle/evalorder.c', md5, compilers: Object.fromEntries(order.map(k => [k, compilers[k]])) };
  writeFileSync(GOLDEN, JSON.stringify(out, null, 1) + '\n');
  console.log(`wrote ${GOLDEN}: ${order.length} compilers, ${Object.keys(rows).length} lines`);
  process.exit(0);
}

const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
let fail = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail++; };

check(golden.md5 === md5, `golden was written by this evalorder.c (${md5})`);
const missing = [];
for (const [v, c] of Object.entries(golden.compilers))
  for (const lang of ['c', 'c++']) {
    const l = c[lang];
    if (!l || !l['-O0'] || !l['-O2']) missing.push(`${v} ${lang}`);
    else check(l['-O0'] === l['-O2'], `gcc ${v} ${lang}: -O0 and -O2 agree`);
  }
check(missing.length === 0, `every compiler has C and C++ at both levels${missing.length ? ' (missing: ' + missing.join(', ') + ')' : ''}`);

const ref = golden.compilers['2.7.2.3']?.c?.['-O0'];
const modern = golden.compilers['12']?.c?.['-O0'];
check(ref && modern && ref !== modern, `red: gcc 12 and gcc 2.7.2.3 print different lines`);

const run = (argOrder, assignOrder) => {
  const m = compileProgram([{ file: "evalorder.c", source: src }], { resolve: builtinHeaderResolver(), argOrder, assignOrder });
  return m.run().stdout.trim();
};
const runs = { "rtl rhs": run("rtl", "rhs"), "rtl lhs": run("rtl", "lhs"), "rtl": run("rtl"), "default": run() };
check(runs["rtl rhs"] === ref, `PRISM argOrder rtl + assignOrder rhs prints gcc 2.7.2.3's C line\n       prism: ${runs["rtl rhs"]}\n       gcc:   ${ref}`);
check(runs["rtl lhs"] === modern, `PRISM argOrder rtl + assignOrder lhs prints gcc 12's C line\n       prism: ${runs["rtl lhs"]}\n       gcc:   ${modern}`);
// Red: each option must be what moves the line, so dropping either one must lose the match.
check(runs["rtl"] !== ref && runs["rtl"] !== modern, `red: without assignOrder neither line\n       prism: ${runs["rtl"]}`);
check(runs["default"] !== ref, `red: left-to-right arguments do not print gcc 2.7.2.3's line\n       prism: ${runs["default"]}`);

// Not a check: which compilers each PRISM setting equals, so a target can pick its era.
for (const [name, line] of Object.entries(runs)) {
  const same = Object.entries(golden.compilers).filter(([, c]) => c.c?.["-O0"] === line).map(([v]) => v);
  console.log(`     PRISM ${name.padEnd(8)} = C line of gcc ${same.join(", ") || "(none)"}`);
}
console.log(fail ? `FAIL: ${fail}` : 'PASS');
process.exit(fail ? 1 : 0);
