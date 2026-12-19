// gate-win32-layout.mjs — the Windows and Direct3D 9 declarations Wine's d3d9 conformance tests need, laid out
// and valued as Wine 8.0's headers have them.
//
// tools/oracle/win32-layout.c prints sizeof and offsetof of the structures added for those tests (DEVMODEW and
// DEVMODEA with their unions, DISPLAY_DEVICEA/W, DIBSECTION, CURSORINFO, MONITORINFOEXA/W, WINDOWPOS,
// EXCEPTION_RECORD, D3DMATRIX's _11.._44 over m, Direct3D 9Ex's D3DDISPLAYMODEEX, D3DPRESENTSTATS, LUID), a few
// constants and an IID defined through <initguid.h>. Built by winegcc -m32 -mno-cygwin in prism-oracle and run
// under Wine 8.0, it printed goldens/win32-layout-wine.txt; PRISM must print the same.
//
//   node tools/gate-win32-layout.mjs              check PRISM against the golden
//   node tools/gate-win32-layout.mjs --capture    rebuild the golden in prism-oracle (docker)
//
// Red control: DEVMODEW with one DWORD fewer must differ.

import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '../src/compile.js';
import { HEADERS } from '../src/env/headers.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'tools/oracle/win32-layout.c');
const GOLDEN = join(ROOT, 'goldens/win32-layout-wine.txt');
const src = readFileSync(SRC, 'utf8');

if (process.argv[2] === '--capture') {
  const sh = (cmd) => execFileSync('docker', ['exec', 'prism-oracle', 'sh', '-c', cmd], { encoding: 'utf8', timeout: 600000 });
  sh('mkdir -p /tmp/win32-layout');
  execFileSync('docker', ['cp', SRC, 'prism-oracle:/tmp/win32-layout/layout.c']);
  const out = sh('cd /tmp/win32-layout && winegcc -m32 -mno-cygwin -w -o layout.exe layout.c && DISPLAY=:7 WINEDEBUG=-all wine ./layout.exe 2>&1 | cat').replace(/\r/g, '');
  writeFileSync(GOLDEN, out);
  console.log(`wrote ${GOLDEN}: ${out.split('\n').filter(Boolean).length} lines`);
  process.exit(0);
}

const golden = readFileSync(GOLDEN, 'utf8');
const run = (windowsH) => compile(src, {
  file: 'win32-layout.c',
  resolve: (name) => { const text = name === 'windows.h' ? windowsH : HEADERS[name]; return text == null ? null : { path: `<${name}>`, text }; },
}).run().stdout;

let fails = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || !detail ? '' : '\n        ' + detail}`); if (!ok) fails++; };

const out = run(HEADERS['windows.h']);
const g = golden.split('\n'), p = out.split('\n');
const diff = g.map((l, i) => (l === p[i] ? null : `Wine: ${l}  PRISM: ${p[i]}`)).filter(Boolean);
check(diff.length === 0 && g.length === p.length, `${g.filter(Boolean).length} lines as Wine 8.0 prints them`, diff.slice(0, 6).join('\n        '));

const mutant = HEADERS['windows.h'].replace('DWORD dmDisplayFrequency, dmICMMethod,', 'DWORD dmDisplayFrequency,');
check(mutant !== HEADERS['windows.h'] && run(mutant) !== golden, 'red: DEVMODEW one DWORD short differs');

console.log(fails ? `gate-win32-layout: ${fails} failed` : 'gate-win32-layout: the declarations lay out as Wine 8.0\'s, and the control is red');
process.exit(fails ? 1 : 0);
