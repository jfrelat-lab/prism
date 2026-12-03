// gate-fnmatch.mjs — src/env/fnmatch.js against glibc's fnmatch, case for case.
//
// A table of patterns x names x flag sets (FNM_PATHNAME, FNM_NOESCAPE, FNM_PERIOD and together),
// run by the same C program under the oracle's i386 gcc/glibc and under PRISM; every answer must
// agree. Control: the same table with the FNM_PERIOD rule taken out of PRISM's matcher must NOT
// agree, so a table that cannot tell the two apart is caught.
//
//   node tools/gate-fnmatch.mjs
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { envHeaders } from '../src/env/registry.js';
import { FNMATCH_C } from '../src/env/fnmatch.js';
import { put, sh, del } from './oracle.mjs';

const pats = ['*', '*.blend', '?', 'a?c', '[abc]', '[!abc]', '[^abc]', '[a-c]x', '[]]', '[!]]', '\\*', 'a\\', '[', 'a[b',
  '*/*', 'a*b*c', '.*', '*.*', 'x/*', 'x/.*', '**', '[-a]', '[a-]', 'image.[pj][np]g', '*.tg[ao]'];
const strs = ['', 'a', 'abc', 'x.blend', '.blend', 'b', 'd', 'ax', ']', '*', 'a\\', '[', 'a[b', 'x/y', 'x/.y', 'aXbYc',
  '.hidden', 'x.y', '-', 'image.png', 'image.jpg', 'scene.tga', 'scene.tgb'];
// glibc's values: FNM_PATHNAME 1, FNM_NOESCAPE 2, FNM_PERIOD 4
const flags = [0, 1, 2, 4, 5, 7];
const cases = pats.flatMap((p) => strs.flatMap((s) => flags.map((f) => [p, s, f])));
const lit = (x) => JSON.stringify(x);
const main = `#include <stdio.h>
#include <fnmatch.h>
static struct { const char *p, *s; int f; } T[] = {
${cases.map(([p, s, f]) => `{${lit(p)},${lit(s)},${f}}`).join(',\n')}
};
int main(void)
{
    int i;
    for (i = 0; i < (int)(sizeof T / sizeof T[0]); i++) putchar(fnmatch(T[i].p, T[i].s, T[i].f) == 0 ? '1' : '0');
    putchar('\\n');
    return 0;
}
`;

put('gate-fnmatch.c', main);
const r = sh('gcc -o gate-fnmatch gate-fnmatch.c && ./gate-fnmatch');
del('gate-fnmatch.c', 'gate-fnmatch');
if (r.code) { console.error(r.stderr); process.exit(2); }
const want = r.stdout.trim();

const run = (impl) => compileProgram([{ file: 'main.c', source: main }, { file: 'fnmatch.c', source: impl }],
  { resolve: builtinHeaderResolver(envHeaders(['stdio'])), memory: 8 << 20 }).run(['x']).stdout.trim();
const differ = (got) => cases.filter((_, i) => got[i] !== want[i]);

const bad = differ(run(FNMATCH_C));
for (const [p, s, f] of bad.slice(0, 20)) console.log(`  BAD fnmatch(${lit(p)}, ${lit(s)}, ${f})`);
console.log(`${bad.length ? ' BAD' : '  ok'}  ${cases.length - bad.length} of ${cases.length} answers are glibc's (${[...want].filter((c) => c === '1').length} matches)`);

const mutant = FNMATCH_C.replace('return *s == \'.\' && (flags & FNM_PERIOD)', 'return 0 && (flags & FNM_PERIOD)');
if (mutant === FNMATCH_C) throw new Error('control mutation did not apply');
const caught = differ(run(mutant)).length;
console.log(`${caught ? '  ok' : ' BAD'}  control: without the FNM_PERIOD rule, ${caught} answers differ`);
process.exit(bad.length || !caught ? 1 : 0);
