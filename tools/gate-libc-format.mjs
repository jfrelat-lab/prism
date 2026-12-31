// gate-libc-format.mjs — src/libc/format.js prints what three real C libraries print, case for case.
//
// tests/libc/format-cases.mjs lists ~9,000 printf cases (every flag, width and precision over the integer
// conversions; the doubles where libraries part ways: ties, subnormals, the largest, carries, infinities and
// NaNs; strings, null strings, pointers, %n, * widths). The same table, compiled as C, runs through:
//   glibc   the oracle container's (i386 Debian, gcc)                                  -> dialect GLIBC
//   apple   this Mac's libSystem (clang, native; arm64 and x86_64 under Rosetta print alike) -> dialect APPLE
//   msvcrt  Visual C++ 7.1's static libc.lib, linked by its own cl, run under Wine: Wine's own
//           msvcrt is not involved, only its WriteFile                                -> dialect MSVCRT
//   ucrt    Microsoft's ucrtbase.dll 10.0.26624 (the Windows SDK's redistributable), loaded by that
//           program under another name and called as the UCRT's sprintf is; every case      -> dialect UCRT
//   watcom  Open Watcom 2.0's clib and mathlib built for Linux 386 (wcl386 in the container); every case -> WATCOM_LINUX
//   watcom-dos  the same library built for DOS (wcl386, CauseWay), run on MIRAGE-DOS with its 80-bit x87:
//           what Watcom's DOS/4GW programs link; skipped without MIRAGE ($PRISM_MIRAGE)          -> dialect WATCOM
//   djgpp   DJGPP 2.05's libc: its own gcc 9.3 compiles in QEMU on FreeDOS and the program runs there (tools/qemu-dos.mjs);
//           the archives in .oracle/djgpp/dl ($PRISM_DJGPP), skipped without them                  -> dialect DJGPP
//   borland Borland C++ 3.1's large-model library: BCC in DOSBox-X, the programs in QEMU on FreeDOS (tools/qemu-dos.mjs,
//           an x87 whose FBSTP is a 387's); no 64-bit or pointer cases; skipped without them      -> dialect BORLAND
// Each output line (the text, sprintf's return value, what %n stored) must be the dialect's. The libraries'
// answers are kept in .oracle/ref-cache (Apple's under this Mac's kernel version), so a later run builds none again.
// Then the same cases through a program PRISM compiles (Linux target): its printf must be glibc's too.
//
// CONTROLS, red: each dialect with one of its differences from the others taken out (glibc's signed NaN,
// Microsoft's 17-digit rounding and its ties, Apple's %a, Watcom's 80-bit digits and its DOS %F, Borland's FBSTP),
// glibc's answers held to Apple's dialect and Borland's to glibc's.
//
//   node tools/gate-libc-format.mjs [--only glibc|apple|msvcrt|ucrt|watcom|watcom-dos|borland|djgpp] [--show N]
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { release } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cases, cProgram, cProgram16, STRS } from '../tests/libc/format-cases.mjs';
import { cformat, GLIBC, APPLE, MSVCRT, UCRT, WATCOM, WATCOM_LINUX, BORLAND, DJGPP } from '../src/libc/format.js';
import { bccRun, BC_DEFAULT } from './oracle-borland.mjs';
import { qemuDos, qemuDosMissing } from './qemu-dos.mjs';
import { up, sh, watcom } from './oracle.mjs';
import { compile } from '../src/compile.js';
import { buildTarget } from '../src/target.js';
import { refCached } from './ref-cache.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), W = join(ROOT, '.oracle/libc-format');
const argv = process.argv.slice(2), opt = (k) => { const i = argv.indexOf(k); return i < 0 ? null : argv[i + 1]; };
const SHOW = +(opt('--show') ?? 6), ONLY = opt('--only');
const ALL = cases();
const listOf = (lib) => ALL.filter((c) => lib === 'borland' ? c.k !== 'i64' && c.k !== 'ptr'
  : lib === 'ucrt' || lib === 'djgpp' || lib.startsWith('watcom') || !c.only || c.only.includes(lib));
// DJGPP 2.05 as delorie.com's v2/, v2gnu/ and v2misc/ ship it: the libc, gcc 9.3, binutils 2.35.1, CWSDPMI
const DJ = resolve(process.env.PRISM_DJGPP ?? join(ROOT, '.oracle/djgpp'));
const DJGPP_ZIPS = ['djdev205', 'gcc930b', 'bnu2351b', 'csdpmi7b'];
const LIBS = { glibc: GLIBC, apple: APPLE, msvcrt: MSVCRT, ucrt: UCRT, watcom: WATCOM_LINUX, 'watcom-dos': WATCOM, borland: BORLAND, djgpp: DJGPP };
const MIRAGE = resolve(process.env.PRISM_MIRAGE ?? join(ROOT, '..', 'mirage'));
// Microsoft's, from the Windows SDK's Universal CRT Redistributable (Visual Studio's manifest, package
// Microsoft.Windows.UniversalCRT.Redistributable.Msi 10.0.26624), unpacked into .oracle/ucrt; never committed.
const WCL = join(ROOT, '.oracle/msvc/wcl.sh');
const UCRT_DLL = join(ROOT, '.oracle/ucrt/redist/tree/Program Files/Windows Kits/10/Redist/ucrt/DLLs/x86/ucrtbase.dll');

/** One library's answers: per case [text, return value, n]. */
async function oracle(lib) {
  // Under Wine the DLL goes by another name: Wine's own DLLs import ucrtbase.dll and would get Microsoft's.
  // Borland's: chunks of 2,000, a large-model module keeping its string literals in one 64 KB segment
  const chunks = [];
  if (lib === 'borland') for (let i = 0, l = listOf(lib); i < l.length; i += 2000) chunks.push(cProgram16(l.slice(i, i + 2000), { sep: '|' }));
  const src = lib === 'borland' ? chunks.join('\f') : cProgram(listOf(lib), lib === 'ucrt' ? { ucrt: 'ucrt26624.dll' } : lib === 'djgpp' ? { sep: '|' } : {});
  const got = await refCached(['gate-libc-format', lib, src, lib === 'apple' ? release() : '', lib === 'ucrt' ? readFileSync(UCRT_DLL) : '',
    lib === 'watcom-dos' ? readFileSync(join(MIRAGE, 'src/fpu-exact.js')) : '', lib === 'djgpp' ? DJGPP_ZIPS.map((z) => readFileSync(join(DJ, 'dl', z, `${z}.zip`))) : '',
    lib === 'borland' ? readFileSync(join(BC_DEFAULT, 'LIB', 'CL.LIB')) : ''], async () => {
    if (lib === 'djgpp') {
      // DJGPP's own gcc 9.3 compiles in QEMU on FreeDOS, and the program runs there (tools/qemu-dos.mjs)
      const R = join(DJ, 'run');
      if (!existsSync(join(R, 'bin', 'gcc.exe'))) {
        mkdirSync(R, { recursive: true });
        for (const z of DJGPP_ZIPS) execFileSync('python3', ['-I', '-c', 'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', join(DJ, 'dl', z, `${z}.zip`), R]);
      }
      rmSync(join(R, 'w'), { recursive: true, force: true }); mkdirSync(join(R, 'w'));
      writeFileSync(join(R, 'w', 'fmt.c'), src);
      const text = await qemuDos(R, ['redir -eo gcc -x c -O1 -w W/FMT.C -o W/FMT.EXE', 'W\\FMT.EXE'], { memory: 256, seconds: 1500,
        setup: ['SET DJGPP=D:\\DJGPP.ENV', 'SET PATH=D:\\BIN;%PATH%', 'SET TMPDIR=C:/TEMP', 'MD C:\\TEMP'] });
      const rows = text.split('\n').filter((l) => /^\d+\|/.test(l));
      if (!rows.length) return { error: text.slice(0, 2000) };
      return { text: rows.map((l) => { const a = l.split('|'); return [a[0], a[1], a.slice(2, -1).join('|'), a.at(-1)].join('\t'); }).join('\n') + '\n' };
    }
    if (lib === 'borland') {
      // Borland C++ 3.1 compiles in DOSBox-X; the programs run in QEMU on FreeDOS, whose x87 makes Borland's FBSTP
      // digits as a 387 does (tools/qemu-dos.mjs). Its fields come separated by '|': FreeDOS expands a tab on COM1.
      const outs = bccRun(chunks.map((source, i) => ({ name: `FMT${i}`, source })), { options: ['-ml', '-f87', '-w-'], run: false });
      const dir = join(W, 'borland-dos');
      mkdirSync(dir, { recursive: true });
      for (const o of outs) { if (!o.exe) return { error: `${o.name}: ${o.compileLog}` }; copyFileSync(o.exe, join(dir, `${o.name}.EXE`)); }
      const text = await qemuDos(dir, outs.map((o) => o.name), { seconds: 900 });
      return { text: text.split('\n').filter((l) => /^\d+\|/.test(l)).map((l) => { const a = l.split('|'); return [a[0], a[1], a.slice(2, -1).join('|'), a.at(-1)].join('\t'); }).join('\n') + '\n' };
    }
    mkdirSync(W, { recursive: true });
    writeFileSync(join(W, `${lib}.c`), src);
    if (lib === 'glibc') {
      up();
      const r = sh('cd /work/libc-format && gcc -O0 -w -o glibc glibc.c && ./glibc > glibc.txt');
      if (r.code) return { error: r.stderr || r.stdout };
    } else if (lib === 'apple') execFileSync('sh', ['-c', 'clang -O0 -w -o apple apple.c && ./apple > apple.txt'], { cwd: W });
    else if (lib === 'watcom') {
      // Open Watcom's clib and mathlib built for Linux 386: the printf DOS and DOS/4GW programs link (one source).
      up();
      const r = watcom('cd /work/libc-format && wcl386 -q -bt=linux -l=linux -ox watcom.c -fe=watcom.elf && ./watcom.elf > watcom.txt');
      if (r.code) return { error: r.stderr || r.stdout };
    } else if (lib === 'watcom-dos') {
      // The DOS/4GW library (CauseWay's extender here: the library is the same), on MIRAGE-DOS's 80-bit x87
      up();
      const r = watcom('cd /work/libc-format && mkdir -p wdos && wcl386 -q -bt=dos -l=causeway -ox watcom-dos.c -fe=wdos/WDOS.EXE');
      if (r.code) return { error: r.stderr || r.stdout };
      const text = execFileSync('node', [join(ROOT, 'tools/mirage-dos-run.mjs'), join(W, 'wdos/WDOS.EXE')], { maxBuffer: 1 << 26 });
      writeFileSync(join(W, 'watcom-dos.txt'), text);
    }
    else {
      if (lib === 'ucrt') copyFileSync(UCRT_DLL, join(W, 'ucrt26624.dll'));
      execFileSync(WCL, [W, 'cl.exe', '/nologo', '/ML', '/O2', `${lib}.c`, 'kernel32.lib'], { stdio: 'ignore' });
      execFileSync('sh', ['-c', `docker run --rm --platform linux/386 -v "${ROOT}/.oracle/msvc/winehi/winehi:/usr/lib/wine/winehi:ro" -v "${W}:/work" -w /work -e WINEDEBUG=-all -e WINEPREFIX=/tmp/wine -e WINELOADER=/usr/lib/wine/winehi prism-msvc-wine /usr/lib/wine/winehi ${lib}.exe > ${lib}.txt 2>/dev/null`], { cwd: W });
    }
    return { text: readFileSync(join(W, `${lib}.txt`), 'latin1').replace(/\r\n/g, '\n') };
  });
  if (got.error) throw new Error(`${lib}: ${got.error}`);
  return got.text.split('\n').slice(0, -1).map((l) => { const [, r, ...rest] = l.split('\t'); const n = rest.pop(); return [rest.join('\t'), +r, +n]; });
}

const fromBits = (b) => { const v = new DataView(new ArrayBuffer(8)); v.setBigUint64(0, b); return v.getFloat64(0); };
const STR_AT = 0x1000, N_AT = 0x2000;

/** A case through cformat in dialect `d`: [text, length, n]. */
function mine(c, d) {
  const i32 = Number(BigInt.asIntN(32, c.v));
  const long = d.sizes.long === 64 ? BigInt(i32) : i32;
  const args = {
    int: [i32], uint: [i32], long: [long], i64: [BigInt.asIntN(64, c.v)], dbl: [fromBits(c.v)], ptr: [Number(c.v)],
    str: [i32 < 0 ? 0 : STR_AT + i32], chr: [i32], n: [N_AT], in: [i32, N_AT], wi: [c.w, i32], pd: [c.p, fromBits(c.v)],
    wpd: [c.w, c.p, fromBits(c.v)], none: [],
  }[c.k] ?? [];
  let k = 0, n = -1;
  const arg = {
    next: () => args[k++],
    str: (p, max) => STRS[p - STR_AT].slice(0, max),
    store: (_p, _t, v) => { n = v; },
  };
  const t = cformat(c.f, arg, d);
  return [t, t.length, n];
}

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(52)} ${detail}`); };
const wrongs = (list, answers, d) => list.flatMap((c, i) => {
  const a = answers[i], m = mine(c, d);
  return a[0] === m[0] && a[1] === m[1] && a[2] === m[2] ? [] : [`${c.f} v=${c.v.toString(16)}: libc [${a.join('|')}] mine [${m.join('|')}]`];
});

const answers = {};
for (const lib of Object.keys(LIBS)) {
  if (ONLY && ONLY !== lib) continue;
  // apple is this machine's libSystem: on another host clang would link a different C library
  if (lib === 'apple' && process.platform !== 'darwin') { console.log(` SKIP apple: not a Mac (${process.platform})`); continue; }
  if (lib === 'msvcrt' && !existsSync(WCL)) { console.log(` SKIP msvcrt: no Visual C++ 7.1 under Wine at ${WCL}`); continue; }
  if (lib === 'ucrt' && !existsSync(UCRT_DLL)) { console.log(` SKIP ucrt: no ucrtbase.dll at ${UCRT_DLL}`); continue; }
  if (lib === 'watcom-dos' && !existsSync(join(MIRAGE, 'src/fpu-exact.js'))) { console.log(` SKIP ${lib}: no MIRAGE at ${MIRAGE} (PRISM_MIRAGE)`); continue; }
  if (lib === 'borland' && !existsSync(join(BC_DEFAULT, 'BIN', 'BCC.EXE'))) { console.log(` SKIP borland: no Borland C++ 3.1 at ${BC_DEFAULT} (PRISM_BC)`); continue; }
  if (lib === 'borland' && qemuDosMissing()) { console.log(` SKIP borland: ${qemuDosMissing()}`); continue; }
  if (lib === 'djgpp' && (qemuDosMissing() || !DJGPP_ZIPS.every((z) => existsSync(join(DJ, 'dl', z, `${z}.zip`))))) { console.log(` SKIP djgpp: ${qemuDosMissing() ?? `no DJGPP archives in ${DJ}/dl (PRISM_DJGPP)`}`); continue; }
  answers[lib] = await oracle(lib);
  const list = listOf(lib), w = wrongs(list, answers[lib], LIBS[lib]);
  report(!w.length, `${lib}: ${list.length} cases`, w.length ? `${w.length} differ\n       ${w.slice(0, SHOW).join('\n       ')}` : 'every one equal');
}
/*
 * PRISM's own printf, in a compiled program: the glibc table, its sprintf PRISM's (runtime.js over format.js).
 * Only the lines are compared: the program cannot tell its target's libc from the case list.
 */
if (!ONLY || ONLY === 'glibc') {
  const src = cProgram(listOf('glibc'));
  let lines;
  try { lines = compile(src, { file: 'cases.c' }).run().stdout.split('\n').slice(0, -1); }
  catch (e) { lines = null; report(false, 'PRISM: the table compiles and runs', e.message.split('\n')[0]); }
  if (lines) {
    const theirs = answers.glibc ?? await oracle('glibc'), list = listOf('glibc');
    const w = list.flatMap((c, i) => { const [, r, ...rest] = (lines[i] ?? '').split('\t'); const n = rest.pop(), t = rest.join('\t'), a = theirs[i];
      return a[0] === t && a[1] === +r && a[2] === +n ? [] : [`${c.f} v=${c.v.toString(16)}: glibc [${a.join('|')}] PRISM [${t}|${r}|${n}]`]; });
    report(!w.length, `PRISM's printf: ${list.length} cases`, w.length ? `${w.length} differ from glibc\n       ${w.slice(0, SHOW).join('\n       ')}` : "every one glibc's");
  }
}
/*
 * The same under the watcom environment (a DOS/4GW program's): its printf must be Watcom's. The run is held to
 * the DOS build's answers, else the Linux build's with its %F cases left out. Red: the environment's dialect taken
 * away (glibc's printf then answers).
 */
async function underWatcom(env) {
  const list = listOf('watcom'), src = cProgram(list);
  const root = join(W, 'env-watcom');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'cases.c'), src);
  const { program } = buildTarget({ name: 'libc-format-watcom', dir: '.', units: { list: ['cases.c'] }, defines: { __WATCOMC__: '1300', __386__: '1' }, env }, { root });
  const lines = program.run(['CASES.EXE']).stdout.split('\n').slice(0, -1);
  const dos = answers['watcom-dos'] ?? (existsSync(join(MIRAGE, 'src/fpu-exact.js')) ? await oracle('watcom-dos') : null);
  const theirs = dos ?? answers.watcom ?? await oracle('watcom');
  return list.flatMap((c, i) => {
    if (!dos && /F$/.test(c.f)) return [];
    const [, r, ...rest] = (lines[i] ?? '').split('\t'); const n = rest.pop(), t = rest.join('\t'), a = theirs[i];
    return a[0] === t && a[1] === +r && a[2] === +n ? [] : [`${c.f} v=${c.v.toString(16)}: watcom [${a.join('|')}] PRISM [${t}|${r}|${n}]`];
  });
}
if (!ONLY || ONLY.startsWith('watcom')) {
  try {
    const w = await underWatcom(['stdio', 'watcom']);
    report(!w.length, "PRISM's printf, env watcom", w.length ? `${w.length} differ from Watcom\n       ${w.slice(0, SHOW).join('\n       ')}` : "every one Watcom's");
    const red = (await underWatcom(['stdio'])).length;
    report(red > 0, 'control: the same program without the watcom environment', `${red} cases differ`);
  } catch (e) { report(false, "PRISM's printf, env watcom: the table compiles and runs", e.message.split('\n')[0]); }
}
/*
 * And under the borland environment (a 16-bit DOS program's), in both of Borland's data models: its printf must be
 * Borland's, held to the large-model library's answers (the medium one differs only in its pointers' default
 * width, which no case asks). Red: the environment's dialect taken away.
 */
async function underBorland(model, env) {
  const list = listOf('borland'), theirs = answers.borland, out = [];
  const root = join(W, 'env-borland');
  mkdirSync(root, { recursive: true });
  for (let i = 0; i < list.length; i += 2000) {
    writeFileSync(join(root, 'cases.c'), cProgram16(list.slice(i, i + 2000)));
    const { program } = buildTarget({ name: 'libc-format-borland', dir: '.', units: { list: ['cases.c'] }, env,
      compile: { memory: 16, c89: true, model } }, { root });
    out.push(...program.run(['CASES.EXE']).stdout.split('\n').slice(0, -1));
  }
  return list.flatMap((c, i) => {
    const [, r, ...rest] = (out[i] ?? '').split('\t'); const n = rest.pop(), t = rest.join('\t'), a = theirs[i];
    return a[0] === t && a[1] === +r && a[2] === +n ? [] : [`${c.f} v=${c.v.toString(16)}: borland [${a.join('|')}] PRISM [${t}|${r}|${n}]`];
  });
}
if (answers.borland) {
  for (const model of ['dos16l', 'dos16m']) {
    try {
      const w = await underBorland(model, { stdio: {}, borland: {} });
      report(!w.length, `PRISM's printf, env borland, ${model}`, w.length ? `${w.length} differ from Borland\n       ${w.slice(0, SHOW).join('\n       ')}` : "every one Borland's");
    } catch (e) { report(false, `PRISM's printf, env borland, ${model}: the table compiles and runs`, e.message.split('\n')[0]); }
  }
  const red = (await underBorland('dos16l', { stdio: {} })).length;
  report(red > 0, 'control: the same program without the borland environment', `${red} cases differ`);
}
if (!ONLY) {
  const red = (what, lib, d) => { const n = wrongs(listOf(lib), answers[lib], d).length; report(n > 0, `control: ${what}`, `${n} cases differ`); };
  red("glibc's NaN unsigned", 'glibc', { ...GLIBC, nanSign: false });
  if (answers.msvcrt) red("Microsoft's doubles exact", 'msvcrt', { ...MSVCRT, float: 'exact' });
  if (answers.apple) red("Apple's %a as glibc's", 'apple', { ...APPLE, hex: 'glibc' });
  if (answers.msvcrt) red("Microsoft's 17th-digit ties to even", 'msvcrt', { ...MSVCRT, tieDown: false });
  if (answers.ucrt) red("the Universal CRT's ties to even", 'ucrt', { ...UCRT, away: false });
  red("Watcom's digits exact", 'watcom', { ...WATCOM_LINUX, float: 'exact' });
  if (answers['watcom-dos']) red("Watcom's DOS %F as C99's", 'watcom-dos', WATCOM_LINUX);
  if (answers.djgpp) {
    red("DJGPP's answers in glibc's dialect", 'djgpp', GLIBC);
    red("DJGPP's answers in Watcom's dialect", 'djgpp', WATCOM_LINUX);
  }
  if (answers.borland) {
    red("Borland's FBSTP through a double (MIRAGE's and DOSBox-X's x87)", 'borland', { ...BORLAND, fbstpDouble: true });
    red("Borland's answers in glibc's dialect at its sizes", 'borland', { ...GLIBC, sizes: BORLAND.sizes });
  }
  red("glibc's answers in Apple's dialect", 'glibc', APPLE);
}
console.log(bad ? `\ngate-libc-format: ${bad} BAD` : "\ngate-libc-format: one printf prints what glibc, Apple, Visual C++ 7.1, the Universal CRT, Open Watcom, Borland C++ and DJGPP print.");
process.exit(bad ? 1 : 0);
