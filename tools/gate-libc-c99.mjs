// gate-libc-c99.mjs — the C99 and POSIX 2008 library pieces libstdc++ 4.9's headers name (tests/libc-c99.c) answer
// as i386 glibc's do in its C locale.
//
//   node tools/gate-libc-c99.mjs
//
// newlocale/uselocale/duplocale/freelocale, lldiv, atoll, strtold, vfscanf, _Exit, and <wchar.h>'s C95 rest:
// wide streams, wcs* searches, wcsto* with where they stop, mbsrtowcs/wcsrtombs, swprintf/vswscanf, wcsftime.
// Run as a process over the kernel (tools/hle.mjs), where the files are real.
// RED CONTROLS: the library mutated, each in one function; the output must differ.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { reference } from './ref-cache.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), SELF = fileURLToPath(import.meta.url);
const SRC = join(ROOT, 'tests/libc-c99.c');
if (process.argv[2] === '--child') {
  const { buildHle } = await import('./hle.mjs');
  const { runBundle, prismHash } = await import('../src/hle.js');
  const { nodeFsKernel } = await import('../src/host/nodefs-kernel.js');
  // A C source under a control is read mutated: the loader below redirects JS modules only.
  const cMutant = process.env.GATE_C_MUTANT ? JSON.parse(process.env.GATE_C_MUTANT) : null;
  const unit = (file) => {
    const source = readFileSync(join(ROOT, file), 'utf8');
    return { file, source: cMutant?.file === file ? source.replace(cMutant.from, cMutant.to) : source };
  };
    // long double as a double (compile.longDouble 64), the only one PRISM computes in; glibc's answers are
  // printed through a double, so its x87 values compare.
  const bytes = buildHle([unit('tests/libc-c99.c'), unit('src/env/wide.c')].map((u) => ({ ...u, longDouble: 64 })), { name: 'libc-c99', env: ['kernel', 'environ'], memory: 16 << 20 });
  process.exitCode = runBundle(new Uint8Array(bytes), { kernel: nodeFsKernel({ argv: ['libc-c99'], envp: [], stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' }), expectPrism: prismHash?.() });
} else {
  const native = reference({ 'm.c': readFileSync(SRC) }, 'gcc -w -O0 -o m m.c -lm && env -i ./m').stdout;
  const dir = mkdtempSync(join(tmpdir(), 'libc-c99-'));
  const child = (hook, env = process.env) => {
    const cwd = mkdtempSync(join(dir, 'run-'));
    return spawnSync(process.execPath, [...(hook ? ['--import', pathToFileURL(hook).href] : []), SELF, '--child'], { cwd, env, encoding: 'utf8' });
  };
  let bad = 0;
  const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
  const mutant = join(ROOT, 'src', `.gate-libc-c99-${process.pid}.mjs`), loader = join(dir, 'loader.mjs');
  try {
    const r = child(null), want = String(native).split('\n'), got = r.stdout.split('\n');
    const at = want.findIndex((l, i) => l !== got[i]);
    check(r.stdout === String(native), `${want.length - 1} lines are glibc's${at < 0 ? '' : `: line ${at + 1} is\n     ${got[at]?.slice(0, 200)}\n  not ${want[at].slice(0, 200)}\n${r.stderr.slice(0, 400)}`}`);
    for (const [name, file, from, to] of [
      ['newlocale taking any name', 'src/runtime/runtime.js', "if (name !== '' && name !== 'C' && name !== 'POSIX') { lib.__setErrno(2); return 0; }", ''],
      ['uselocale forgetting the thread\'s', 'src/runtime/runtime.js', 'if (l !== 0) M.__threadLocale = l >>> 0;', ''],
      ['lldiv flooring', 'src/env/headers.js', 'lldiv_t r; r.quot = n / d; r.rem = n % d;', 'lldiv_t r; r.quot = n / d - (n % d < 0); r.rem = n % d + (n % d < 0) * d;'],
      ['atoll in base 0', 'src/runtime/runtime.js', 'atoll: (p) => lib.strtoll(p, 0, 10),', 'atoll: (p) => lib.strtoll(p, 0, 0),'],
      ['wcsncat a character long', 'src/env/wide.c', 'while (n-- && *s) *p++ = *s++;', 'while (n-- + 1 && *s) *p++ = *s++;'],
      ['wcsstr missing a match at the start', 'src/env/wide.c', 'for (; *h; h++) if (*h == *n', 'for (h++; *h; h++) if (*h == *n'],
      ['a wide number\'s end counted short', 'src/env/wide.c', 'if (end) *end = (wchar_t *)s + (e - b);', 'if (end) *end = (wchar_t *)s + (e - b) - (e > b);'],
      ['mbsrtowcs taking 0xE9', 'src/env/wide.c', 'if (w == WEOF) { errno = EILSEQ; if (dst) *src = s + i; return (size_t)-1; }', ''],
      ['swprintf truncating', 'src/env/wide.c', 'if ((size_t)len >= n || widenInto', 'if ((size_t)len > n || widenInto'],
      ['fgetws past its newline', 'src/env/wide.c', "if (w == L'\\n') break;", ''],
      ['ungetwc refused', 'src/env/wide.c', 'return ungetc(c, f) == EOF ? WEOF : w;', 'return WEOF;'],
      ['_Exit running atexit', 'src/runtime/runtime.js', '_Exit: (code) => { throw new ExitCalled(code | 0, true); },', '_Exit: (code) => { throw new ExitCalled(code | 0); },'],
    ]) {
      const path = join(ROOT, file), text = readFileSync(path, 'utf8');
      if (text.split(from).length !== 2) { check(false, `control ${name}: the text to change is not there once`); continue; }
      if (file.endsWith('.c')) {
        const m = child(null, { ...process.env, GATE_C_MUTANT: JSON.stringify({ file, from, to }) });
        check(m.stdout !== String(native) && m.stdout.length > 1000, `control: ${name}: ${m.stdout === String(native) ? 'went UNNOTICED' : m.stdout.length > 1000 ? 'the output differs' : `did not run: ${m.stderr.slice(0, 200)}`}`);
        continue;
      }
      const own = join(dirname(path), `.gate-libc-c99-${process.pid}.js`);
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
  console.log(bad ? `\n${bad} WRONG` : "\ngate-libc-c99: the library's answers are glibc's, and the controls turn red.");
  process.exit(bad ? 1 : 0);
}
