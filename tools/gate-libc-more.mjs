// gate-libc-more.mjs — the C library functions Perl asked for (tests/libc-more.c) answer as i386 glibc's do.
//
//   node tools/gate-libc-more.mjs
//
// memmem, memrchr, strxfrm, mbtowc, truncate, telldir and seekdir, clearenv, localeconv's numbers, and of <math.h>
// logb, ilogb, scalbn, remquo, nexttoward, llrint, llround and the classification macros, on their edges.
// Run as a process over the kernel (tools/hle.mjs), where the files and directories are real.
// RED CONTROLS: runtime.js or the kernel's library mutated, each in one function; the output must differ.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { reference } from './ref-cache.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), SELF = fileURLToPath(import.meta.url);
const SRC = join(ROOT, 'tests/libc-more.c');
if (process.argv[2] === '--child') {
  const { buildHle } = await import('./hle.mjs');
  const { runBundle, prismHash } = await import('../src/hle.js');
  const { nodeFsKernel } = await import('../src/host/nodefs-kernel.js');
  const unit = (file) => ({ file, source: readFileSync(join(ROOT, file), 'utf8') });
  const main = unit('tests/libc-more.c');
  const bytes = buildHle([{ ...main, source: `#define OWN_QUOTIENT 1\n${main.source}` }, unit('src/env/wide.c')], { name: 'libc-more', env: ['kernel', 'environ'], memory: 16 << 20 });
  process.exitCode = runBundle(new Uint8Array(bytes), { kernel: nodeFsKernel({ argv: ['libc-more'], envp: ['A=1', 'B=two'], stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' }), expectPrism: prismHash?.() });
} else {
  const native = reference({ 'm.c': readFileSync(SRC) }, 'gcc -w -O0 -o m m.c -lm && env -i A=1 B=two ./m').stdout;
  const dir = mkdtempSync(join(tmpdir(), 'libc-more-'));
  const child = (hook) => {
    const cwd = mkdtempSync(join(dir, 'run-'));
    return spawnSync(process.execPath, [...(hook ? ['--import', pathToFileURL(hook).href] : []), SELF, '--child'], { cwd, encoding: 'utf8' });
  };
  let bad = 0;
  const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
  const mutant = join(ROOT, 'src', `.gate-libc-more-${process.pid}.mjs`), loader = join(dir, 'loader.mjs');
  try {
    const r = child(null), want = String(native).split('\n'), got = r.stdout.split('\n');
    const at = want.findIndex((l, i) => l !== got[i]);
    check(r.stdout === String(native), `${want.length - 1} lines are glibc's${at < 0 ? '' : `: line ${at + 1} is\n     ${got[at]?.slice(0, 200)}\n  not ${want[at].slice(0, 200)}\n${r.stderr.slice(0, 400)}`}`);
    for (const [name, file, from, to] of [
      ['a tie of %e rounded up', 'src/runtime/runtime.js', "if (next !== null && !(/5e/.test(next) && Number(next) === v)) return", 'return'],
      ["a rule's fifth week taken as counted", 'src/runtime/posix-tz.js', 'while (d >= length) d -= 7;', ''],
      ['UTIME_OMIT setting a time', 'src/host/nodefs-kernel.js', 'ns === 0x3ffffffe ? was / 1000 :', ''],
      ["a week in the year of its Monday", 'src/runtime/runtime.js', 'g(7) - wday + 3;', 'g(7) - wday;'],
      ['a shared mapping never written back', 'src/env/kernel.js', 'writeBack(p, m); return 0; },', 'return 0; },'],
      ['environ left as the process began', 'src/env/kernel.js', "else writeEnviron([...list, stringOf(`${name}=${value}`)]);", ''],
      ['memmem a byte short of the end', 'src/runtime/runtime.js', 'last = h + hn - n;', 'last = h + hn - n - 1;'],
      ['a tie of remquo not to even', 'src/runtime/runtime.js', '(rest * 2 === ay && (n & 1))', '(rest * 2 === ay)'],
      ["a subnormal's exponent as stored", 'src/runtime/runtime.js', '(X64[0] === x ? 0 : 54)', '0'],
      ["seekdir at the entry after", 'src/env/kernel.js', 'd.off = pos | 0; } },', 'd.off = pos | 0; api.readdir(dp); } },'],
    ]) {
      const path = join(ROOT, file), text = readFileSync(path, 'utf8');
      if (text.split(from).length !== 2) { check(false, `control ${name}: the text to change is not there once`); continue; }
      const own = join(dirname(path), `.gate-libc-more-${process.pid}.js`);
      writeFileSync(own, text.replace(from, to));
      try {
        writeFileSync(loader, `const FROM = ${JSON.stringify(pathToFileURL(path).href)}, TO = ${JSON.stringify(pathToFileURL(own).href)};
export async function resolve(s, c, n) { const r = await n(s, c); return r.url === FROM ? { ...r, url: TO } : r; }\n`);
        writeFileSync(mutant, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(loader).href)});\n`);
        const m = child(mutant);
        check(m.stdout !== String(native) && m.stdout.length > 1000, `control: ${name}: ${m.stdout === String(native) ? 'went UNNOTICED' : m.stdout.length > 1000 ? 'the output differs' : `did not run: ${m.stderr.slice(0, 200)}`}`);
      } finally { rmSync(own, { force: true }); }
    }
  } finally { rmSync(mutant, { force: true }); rmSync(dir, { recursive: true, force: true }); }
  console.log(bad ? `\n${bad} WRONG` : "\ngate-libc-more: the library's answers are glibc's, and the controls turn red.");
  process.exit(bad ? 1 : 0);
}
