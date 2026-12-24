// gate-dos-tree.mjs — what a DOS source tree expects of its file system and its library, on a small tree
// made here: an #include longer than 8.3 naming the file DOS kept, a header switch stated by the target
// (`headerValues`), Watcom's directory search and the string calls Rise of the Triad needs.
//
//   node tools/gate-dos-tree.mjs
//
// RED CONTROLS: the same tree not said to be DOS's loses the header; without `headerValues` the switch
// is the file's own; a header that does not define the switch is refused.
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildTarget } from '../src/target.js';

const root = mkdtempSync(join(tmpdir(), 'dos-tree-'));
mkdirSync(join(root, 'src'));
const file = (n, t) => writeFileSync(join(root, 'src', n), t);
file('DEVELOP.H', '#define SHAREWARE   0\r\n#define DELUXE 7\r\n');
file('_RT_BUIL.H', '#define LONG_NAME 1\r\n');
file('MAIN.C', `
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <dos.h>
#include <fcntl.h>
extern int _argc;
extern char **_argv;
#include "develop.h"
#include "_rt_build.h"
#ifndef LONG_NAME
#define LONG_NAME 0
#endif
int main(void)
{
  struct find_t f;
  char b[40];
  int n = 0;
  unsigned r;
  printf("%d %d %d\\n", SHAREWARE, DELUXE, LONG_NAME);
  for (r = _dos_findfirst("SAVE?.ROT", 0, &f); !r; r = _dos_findnext(&f)) { printf("%s %lu %d\\n", f.name, f.size, f.attrib); n++; }
  printf("%d %u %u %d\\n", n, r, _dos_findfirst("*.NOT", 0, &f), (int)sizeof f);
  printf("%s ", ultoa(4000000000UL, b, 10));
  printf("%s %d %d\\n", ultoa(255, b, 16), _fstricmp("Rott", "rOTT"), _fstricmp("a", "b") < 0);
  printf("%d %d %s\\n", O_TEXT | O_BINARY, _argc, _argv[1]);
  return 0;
}
`);
const target = { name: 'dos-tree', dir: 'src', units: { list: ['MAIN.C'] }, caseInsensitive: true, defines: { __WATCOMC__: '1050', __386__: '1' },
  headerValues: { 'DEVELOP.H': { SHAREWARE: 1 } }, env: ['stdio', 'ports', 'crtstatus', 'vgadac', 'kbd8042', 'pit', 'watcom'] };
let bad = 0;
const say = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what} ${ok ? '' : detail}`); };
const run = (t) => {
  const files = { 'SAVE1.ROT': new Uint8Array(5), 'SAVE0.ROT': new Uint8Array(70000), 'SAVE10.ROT': new Uint8Array(1), 'OTHER.DAT': new Uint8Array(9) };
  const { program } = buildTarget({ ...target, ...t }, { root, envExtra: { stdio: { files } } });
  return program.run(['ROTT.EXE', 'warp', '3']).stdout;
};
const want = '1 7 1\nSAVE0.ROT 70000 32\nSAVE1.ROT 5 32\n2 18 2 43\n4000000000 ff 0 1\n0 3 warp\n';
const got = run({});
say(got === want, 'an 8.3 include, a stated switch, the directory search, ultoa, _fstricmp, O_TEXT', `got ${JSON.stringify(got)}`);
say(run({ headerValues: undefined }).startsWith('0 7 1\n'), 'RED: without headerValues the switch is the file\'s');
let red = '';
try { red = run({ caseInsensitive: false }); } catch (e) { red = e.message; }
say(!red.startsWith('1 7 1'), 'RED: a tree not said to be DOS\'s has no such header');
try { run({ headerValues: { 'DEVELOP.H': { NOSUCH: 1 } } }); red = 'built'; } catch (e) { red = e.message; }
say(/does not define NOSUCH/.test(red), 'RED: a switch the header does not define is refused', red);
console.log(bad ? `FAIL gate-dos-tree: ${bad}` : 'gate-dos-tree: OK');
process.exit(bad ? 1 : 0);
