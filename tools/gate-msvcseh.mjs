// gate-msvcseh.mjs — Visual C++'s __try, __except, __finally and __leave, against Visual C++ itself.
//
// One program prints its way through them: faults (a write and a read at an address nobody maps, a call through a
// null pointer), RaiseException, a C++ throw reaching an __except and an exception of Windows reaching catch (...),
// filters that decline, leaving by __leave, return, break and continue, __finally on both paths, a handler that
// raises again, and a recursion thrown through. The reference is Visual C++ Toolkit 2003 (cl 13.10.3077, /EHa).
//
// It does not hold what PRISM does differently and says so (src/cxx/sema-stmt.js sehTry): a filter runs after an
// inner __finally, not before; reading a null pointer and dividing an integer by zero raise nothing.
//
//   node tools/gate-msvcseh.mjs [--capture]    --capture needs .oracle/msvc/wcl.sh (Visual C++ under Wine, in Docker)
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GOLDEN = join(ROOT, 'goldens', 'msvcseh.json'), WCL = join(ROOT, '.oracle', 'msvc', 'wcl.sh');

const SOURCE = String.raw`#include <stdio.h>
extern "C" void __stdcall RaiseException(unsigned long, unsigned long, unsigned long, const unsigned long *);
extern "C" unsigned long __cdecl _exception_code(void);
extern "C" int __cdecl _abnormal_termination(void);
#define CODE _exception_code()
static int *volatile bad = (int *)0xf0000000;
static int (*volatile nofn)() = 0;
static int filter(const char *who, unsigned long code, int answer) { printf("filter %s %08lx %d\n", who, code, answer); return answer; }
static void raise(unsigned long c) { RaiseException(c, 0, 0, 0); }

static int fault(int kind)
{
  int r = 100;
  __try { r += 1; if (kind == 0) *bad = 1; if (kind == 1) r = *bad; if (kind == 2) r = nofn(); r += 10; }
  __except (filter("fault", CODE, 1)) { printf("handler %08lx\n", CODE); r += 1000; }
  return r;
}
static void declines(unsigned long c)
{
  __try {
    __try { raise(c); printf("NOT REACHED\n"); }
    __except (filter("inner", CODE, CODE == 0x1234)) { printf("inner takes it\n"); }
    printf("after inner\n");
  }
  __except (filter("outer", CODE, 1)) { printf("outer takes it\n"); }
}
static int leaving(int n)
{
  int i, s = 0;
  for (i = 0; i < 6; i++) {
    __try {
      if (i == 1) continue;
      if (i == 2) __leave;
      if (i == 4 && n == 4) break;
      if (i == 4 && n == 5) return s;
      s += 10;
      if (i == 3) raise(7);
      s += 1;
    }
    __except (1) { s += 100; if (n == 3) return -s; continue; }
    s += 1000;
  }
  return s + 10000;
}
static void finals(int raises)
{
  __try {
    __try {
      __try { printf("body\n"); if (raises == 1) raise(9); if (raises == 2) __leave; printf("body ends\n"); }
      __finally { printf("finally 1, abnormal %d\n", _abnormal_termination() != 0); }
      printf("between\n");
    }
    __finally { printf("finally 2, abnormal %d\n", _abnormal_termination() != 0); }
  }
  __except (1) { printf("caught %08lx\n", CODE); }
}
static void again()
{
  __try {
    __try { raise(1); }
    __except (1) { printf("first %08lx\n", CODE); raise(2); }
  }
  __except (1) { printf("second %08lx\n", CODE); }
}
static int deep(int n) { volatile char pad[200]; pad[n] = (char)n; if (!n) raise(0xc0de); return deep(n - 1) + pad[n]; }
static int recursion() { int i, k = 0; for (i = 0; i < 3000; i++) { __try { deep(20); } __except (CODE == 0xc0de) { k++; } } return k; }
static void thrower() { throw 5; }
static void cxxThrough() { __try { thrower(); } __except (filter("c++", CODE, 1)) { printf("a C++ throw\n"); } }
static void sehThrough()
{
  try { try { raise(3); } catch (int) { printf("WRONG int\n"); } } catch (...) { printf("catch (...)\n"); }
  try { *bad = 2; } catch (...) { printf("catch (...) of a fault\n"); }
}
static void passesTry() { try { *bad = 3; } catch (int) { printf("WRONG int\n"); } }
static void outsideTry() { __try { passesTry(); } __except (1) { printf("past a C++ try %08lx\n", CODE); } }
int main()
{
  int k;
  for (k = 0; k < 4; k++) printf("fault %d = %d\n", k, fault(k));
  declines(0x1234); declines(0x5678);
  for (k = 3; k < 7; k++) printf("leaving %d = %d\n", k, leaving(k));
  for (k = 0; k < 3; k++) finals(k);
  again();
  printf("recursion %d\n", recursion());
  cxxThrough(); sehThrough(); outsideTry();
  return 0;
}
`;
// What src/env/win32.c does, which this program has no other need of.
const RAISE = `extern "C" void __prism_seh_raise(unsigned int);
extern "C" void __stdcall RaiseException(unsigned long c, unsigned long, unsigned long, const unsigned long *) { __prism_seh_raise(c); }`;

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(66)} ${detail}`); };
function prism(mutate = () => {}) {
  const p = compileProgram([{ file: 'seh.cpp', source: SOURCE }, { file: 'raise.cpp', source: RAISE }], { resolve: builtinHeaderResolver({}), cxx: { compiler: 'msvc' } });
  mutate(p.M);
  let end = '';
  try { p.run(); } catch (e) { end = `\nTHREW ${e.message}`; }
  return (p.M.stdout.join('') + end).trim().split('\n');
}
if (process.argv.includes('--capture')) {
  if (!existsSync(WCL)) { console.log(`--capture needs ${WCL}`); process.exit(1); }
  const dir = join(ROOT, '.oracle', 'msvc', 'seh');
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'seh.cpp'), SOURCE);
  const run = (...args) => { const r = spawnSync(WCL, [dir, ...args], { encoding: 'utf8' }); return (r.stdout + r.stderr).replace(/\r/g, '').split('\n').filter((l) => !/XDG_RUNTIME|configuration directory/.test(l)).join('\n'); };
  const out = run('cl.exe', '/nologo', '/EHa', '/ML', 'seh.cpp', 'kernel32.lib');
  if (!existsSync(join(dir, 'seh.exe'))) throw new Error(`cl failed:\n${out}`);
  writeFileSync(GOLDEN, `${JSON.stringify({ compiler: 'Visual C++ Toolkit 2003, cl 13.10.3077, /EHa /ML', lines: run('seh.exe').trim().split('\n') }, null, 1)}\n`);
}
if (!existsSync(GOLDEN)) { console.log('no goldens/msvcseh.json: run with --capture first'); process.exit(1); }
// The container emulates an i386 on an ARM Mac, and there every memory fault, at address 0 too, comes to Wine as an
// illegal instruction (C000001Dh). Windows documents C0000005h, EXCEPTION_ACCESS_VIOLATION, and that is held here.
const want = JSON.parse(readFileSync(GOLDEN, 'utf8')).lines.map((l) => l.replace('c000001d', 'c0000005'));
const differ = (got) => { const i = want.findIndex((l, k) => l !== got[k]); return i < 0 && got.length === want.length ? null : `line ${i < 0 ? want.length : i}: want "${want[i]}" got "${got[i]}"`; };
const d = differ(prism());
report(!d && want.length > 40, `__try as cl compiles it, ${want.length} lines`, d ?? '');
// The controls: each a wrong runtime.
for (const [what, mutate] of [
  ['a fault reaches no __except', (M) => { M.rt.__prism_seh_fault = (e) => e; }],
  ['catch (int) takes a structured exception', (M) => { M.rt.__prism_eh_is = () => 1; }],
  ['every exception has the same code', (M) => { M.rt.__prism_seh_code = () => 0xc0000005; }],
]) { const m = differ(prism(mutate)); report(!!m, `control: ${what}`, (m ?? 'went UNNOTICED').slice(0, 90)); }
console.log(bad ? `\ngate-msvcseh: ${bad} BAD` : '\n__try does what Visual C++ makes it do.');
process.exit(bad ? 1 : 0);
