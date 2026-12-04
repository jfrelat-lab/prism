// gate-pragma-aux.mjs — Watcom `#pragma aux` routines, as the Build engine's PRAGMAS.H writes them.
//
// A pragma with an `=` and instruction strings IS the function (src/parse/parser.js #pragma). Two
// translators share the work: src/asm/pragma-aux.js for the few instructions it covers, as plain JS
// over locals, and src/asm/msvc.js for the rest, the pragma becoming a C function around an `__asm`
// block (#auxFunction). This gate holds what Duke Nukem 3D's DOS build leans on:
//
//   - a pragma for a name NOTHING declares is Watcom's implicit declaration (mulscale, divscale...);
//   - `parm nomemory [eax][edx]` still names the registers: nomemory is an attribute, not an end;
//   - with no `value`, the result is EAX (Build's `scale`);
//   - a shift by cl, carries through add/adc (dmulscale), rep stosd (clearbuf);
//   - a pragma for a PROTOTYPED name takes the prototype's types (a pointer in, a pointer out) and is
//     defined once though two units include it (weak).
//
// The expected numbers are worked out here in BigInt, independently of both translators. The
// instruction semantics themselves are checked against Unicorn by tools/gate-msvcasm.mjs.
//
// RED CONTROLS. Each invariant has a mutation of the compiler that must turn its check red: the
// source tree is copied, one line of it is changed, and the gate is run against the copy.
//
//   node tools/gate-pragma-aux.mjs
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// From the Build engine's PRAGMAS.H (GPL, 3D Realms' 2003 release), trimmed to what is checked.
const HEADER = `
#pragma aux scale =\\
	"imul edx",\\
	"idiv ecx",\\
	parm nomemory [eax][edx][ecx]\\
	modify exact [eax edx]\\

#pragma aux mulscale =\\
	"imul edx",\\
	"shrd eax, edx, cl",\\
	parm nomemory [eax][edx][ecx]\\
	modify exact [eax edx]\\

#pragma aux dmulscale16 =\\
	"imul edx",\\
	"mov ebx, eax",\\
	"mov eax, esi",\\
	"mov esi, edx",\\
	"imul edi",\\
	"add eax, ebx",\\
	"adc edx, esi",\\
	"shrd eax, edx, 16",\\
	parm nomemory [eax][edx][esi][edi]\\
	modify exact [eax ebx edx esi]\\

#pragma aux klabs =\\
	"test eax, eax",\\
	"jns skipnegate",\\
	"neg eax",\\
	"skipnegate:",\\
	parm nomemory [eax]\\

#pragma aux clearbuf =\\
	"rep stosd",\\
	parm [edi][ecx][eax]\\
	modify exact [edi ecx]\\

char *advance(char *p, unsigned short n);
#pragma aux advance =\\
	"add eax, ebx",\\
	parm [eax][ebx]\\
	modify exact [eax]\\
`;

const MAIN = `#include <stdio.h>
#include "pragmas.h"
long other(long a, long b);
int main(void) {
  static long buf[4];
  char text[8];
  printf("scale %ld\\n", scale(1000, 3, 7));
  printf("mulscale %ld %ld\\n", mulscale(0x30000, 0x28000, 16), mulscale(-7, 0x40000000, 30));
  printf("dmulscale16 %ld\\n", dmulscale16(0x40000000, 3, 0x40000000, 3));
  printf("klabs %ld %ld\\n", klabs(-5), klabs(9));
  clearbuf(buf, 3, 0x41424344);
  printf("clearbuf %lx %lx %lx %lx\\n", buf[0], buf[1], buf[2], buf[3]);
  printf("advance %d\\n", (int)(advance(text, 65535) - text));
  printf("other %ld\\n", other(5, 6));
  return 0;
}
`;
const OTHER = `#include "pragmas.h"
long other(long a, long b) { return (long)(advance((char *)0, 2) - (char *)0) + mulscale(a, b, 0); }
`;

// The answers, in BigInt: Watcom's 32-bit registers and an x86's 64-bit products.
const s32 = (v) => Number(BigInt.asIntN(32, v));
const expected = [
  `scale ${s32((1000n * 3n) / 7n)}`,
  `mulscale ${s32((0x30000n * 0x28000n) >> 16n)} ${s32((-7n * 0x40000000n) >> 30n)}`,
  `dmulscale16 ${s32((0x40000000n * 3n + 0x40000000n * 3n) >> 16n)}`,
  'klabs 5 9',
  'clearbuf 41424344 41424344 41424344 0',
  'advance 65535',
  `other ${2 + 5 * 6}`,
];

async function runWith(srcDir) {
  const { compileProgram, builtinHeaderResolver } = await import(pathToFileURL(join(srcDir, 'compile.js')).href);
  const std = builtinHeaderResolver({});
  const resolve = (name, angled) => (!angled && name === 'pragmas.h' ? { path: 'pragmas.h', text: HEADER } : std(name));
  try {
    const p = compileProgram([{ file: 'main.c', source: MAIN }, { file: 'other.c', source: OTHER }],
      { resolve, memory: 8 << 20, collect: true, c89: true });
    const fails = (p.failures ?? []).map((f) => `${f.fn}: ${f.message}`);
    const out = p.run(['x']).stdout.trim().split('\n');
    return { out, fails };
  } catch (e) { return { out: [], fails: [String(e.message).split('\n')[0]] }; }
}

let bad = 0;
const report = (ok, what, detail = '') => {
  if (!ok) bad++;
  console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(64)} ${detail}`);
};
const line = (r, i) => r.out.find((l) => l.startsWith(expected[i].split(' ')[0] + ' ')) ?? '(missing)';

const base = await runWith(join(ROOT, 'src'));
for (const f of base.fails) report(false, 'compiles', f);
const WHAT = [
  'with no `value`, the result is EAX',
  'a shift by cl, the count read from ECX',
  'a carry out of the low dwords, through add and adc',
  'a conditional jump over a neg (a label of the routine)',
  'rep stosd stores ECX dwords',
  'a prototype\'s types: a pointer in and out, a short widened',
  'two units include it: one routine, no clash',
];
expected.forEach((e, i) => report(line(base, i) === e, WHAT[i], line(base, i)));

/*
 * The mutations. Each changes one thing in a copy of src/ and names the check it must turn red.
 */
const MUTATIONS = [
  ['nomemory read as the end of parm', 'parse/parser.js',
    "if (v === 'exact' || v === 'nomemory' || v === '[' || v === ']') continue;", "if (v === 'exact' || v === '[' || v === ']') continue;\n        if (v === 'nomemory') break;", 0],
  ['no `value` reads as 0', 'asm/pragma-aux.js',
    "const ret = `return ${aux.value ?? 'eax'} | 0;`;", "const ret = aux.value ? `return ${aux.value} | 0;` : 'return 0;';", 0],
  ['a shift by cl ignores ECX', 'asm/pragma-aux.js',
    'const _c = ecx & 31; if (_c)', 'const _c = 16; if (_c)', 1],
  ['adc forgets the carry', 'asm/msvc.js',
    "case 'adc': r = '$u+$v+$e.cf';", "case 'adc': r = '$u+$v';", 2],
  ['a short parameter not widened', 'parse/parser.js',
    "`${t.signed ? 'movsx' : 'movzx'} ${r}, ${params[k]}`", "`movsx ${r}, ${params[k]}`", 5],
];
for (const [what, file, from, to, check] of MUTATIONS) {
  const tmp = mkdtempSync(join(tmpdir(), 'prism-aux-'));
  try {
    cpSync(join(ROOT, 'src'), join(tmp, 'src'), { recursive: true });
    const f = join(tmp, 'src', file);
    const text = readFileSync(f, 'utf8');
    if (!text.includes(from)) { report(false, `control: ${what}`, 'the line to mutate is gone: update this gate'); continue; }
    writeFileSync(f, text.replace(from, to));
    const r = await runWith(join(tmp, 'src'));
    const got = line(r, check);
    report(got !== expected[check], `control: ${what}`, `turns "${WHAT[check]}" red: ${got}`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

console.log(bad ? `\n${bad} check(s) failed` : '\nWatcom #pragma aux routines compute what the x86 computes, declared or not.');
process.exit(bad ? 1 : 0);
