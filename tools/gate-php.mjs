// gate-php.mjs — PHP 8.6.0's CLI, compiled by PRISM and run as a process, against PHP's own i386 build.
//
//   node --stack-size=7000 tools/gate-php.mjs
//
// THE CLAIMS, each a script's output equal to the byte to what Docker's i386/php image prints
//   1. tests/php/lang.php: the language, PCRE, JSON, hashes, dates, SPL, random numbers, files.
//      tests/php/libs.php: zlib, XML and HTML, sessions, tar archives, file types.
//   2. tests/php/pdo.php: SQLite through PDO, in memory and in a file.
//   3. tests/php/memory.php: big strings and arrays, which grow and free mapped memory.
//   4. tests/php/client.php asking `php -S` for tests/php/www: two PRISM processes on the loopback here, two
//      native ones in the image.
// RED CONTROLS, each a mutation of the runtime made in place and undone (the executable holds the program, not its
// C library): mkstemp failing, mremap answering yes to every growth, listen missing from socketcall's table.
//
// Needs corpus/php, corpus/php-generated (tools/php-configure.mjs) and the image; PRISM_PHP_EXE names an
// executable already built, which saves its 80 s.
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const IMAGE = 'i386/php@sha256:7cbb83fdc90ce177860bc29a0146adfa4be9b00bf425f2431a84539205d57bf4';
const T = join(ROOT, 'tests', 'php'), PORT = 8099, URL = `http://127.0.0.1:${PORT}`;
const spawn = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300000, ...opts });

if (!existsSync(join(ROOT, 'corpus/php-generated'))) skip('no corpus/php-generated: run tools/php-configure.mjs');
if (spawn('docker', ['image', 'inspect', IMAGE]).status !== 0) skip(`no image ${IMAGE}`);

let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const native = (cmd) => spawn('docker', ['run', '--platform', 'linux/386', '--rm', '-w', '/tmp', '-v', `${T}:/t:ro`, IMAGE, 'sh', '-c', cmd]).stdout;

const dir = mkdtempSync(join(tmpdir(), 'prism-php-'));
const node = ['--stack-size=7000', '--max-old-space-size=8000'];
let exe = process.env.PRISM_PHP_EXE;
if (!exe) {
  exe = join(dir, 'php');
  const b = spawn(process.execPath, [...node, join(ROOT, 'tools/hle.mjs'), 'build', join(ROOT, 'targets/php.json'), '-o', exe], { timeout: 600000 });
  if (b.status !== 0) { console.log(`FAIL build: ${b.stderr.slice(-400)}`); process.exit(1); }
}
// hle-net for the scripts too: hle.mjs run refuses a runtime that is not the one the executable was built with,
// which every control below is, and an output empty for that reason would pass for a control gone red.
const net = (timeout, ...procs) => {
  const r = spawn(process.execPath, [join(ROOT, 'tools/hle-net.mjs'), `--cwd=${dir}`, `--timeout=${timeout}`, ...procs]);
  if (!r.stdout) console.log(`     nothing printed: ${r.stderr.slice(-300)}`);
  return r.stdout;
};
const script = (name) => net(60, '--', exe, '-n', join(T, `${name}.php`));
// The server never ends: hle-net stops it at its timeout. Only the client writes to stdout.
const web = () => net(15, '--', exe, '-n', '-S', `0.0.0.0:${PORT}`, '-t', join(T, 'www'), '--', '@1', exe, '-n', join(T, 'client.php'), URL);
const firstDiff = (a, b) => { const x = a.split('\n'), y = b.split('\n'), i = x.findIndex((l, j) => l !== y[j]); return i < 0 ? (a === b ? null : 'more output') : `line ${i + 1}: native ${JSON.stringify(x[i]).slice(0, 160)}, PRISM ${JSON.stringify(y[i] ?? '(none)').slice(0, 160)}`; };

const RUNS = {
  lang: [native('php -n /t/lang.php'), () => script('lang')],
  libs: [native('php -n /t/libs.php'), () => script('libs')],
  pdo: [native('php -n /t/pdo.php'), () => script('pdo')],
  memory: [native('php -n /t/memory.php'), () => script('memory')],
  web: [native(`php -n -S 0.0.0.0:${PORT} -t /t/www 2>/dev/null & php -n /t/client.php ${URL}`), web],
};
const MUT = [
  ['lang', 'src/env/kernel.js', 'mkstemp failing', '    mkstemp: (tmpl) => {\n', '    mkstemp: (tmpl) => {\n      if (tmpl) return -1;\n'],
  ['memory', 'src/env/stdio.js', 'mremap answering yes to every growth', /^    mremap: \(([^)]*)\) => \{\n/m, '    mremap: ($1) => {\n      if (addr) return addr;\n'],
  ['web', 'src/host/nodefs-kernel.js', "listen missing from socketcall's table", '    4: (fd, backlog) => net.call(OPS.LISTEN', '    99: (fd, backlog) => net.call(OPS.LISTEN'],
];
try {
  for (const [name, [want, run]] of Object.entries(RUNS)) {
    const lines = want.split('\n').length - 1, d = lines ? firstDiff(want, run()) : 'the native build printed nothing';
    check(!d, `${name}: PRISM's PHP prints what the native one prints (${lines} lines)${d ? `: ${d}` : ''}`);
  }
  for (const [name, file, what, from, to] of MUT) {
    const path = join(ROOT, file), original = readFileSync(path, 'utf8'), mutated = original.replace(from, to);
    if (mutated === original) { check(false, `control ${what}: the pattern is gone`); continue; }
    try {
      writeFileSync(path, mutated);
      const got = RUNS[name][1](), d = firstDiff(RUNS[name][0], got);
      check(!!d && got !== '', `control: ${what} -- ${d ? `differs (${d.slice(0, 90)})` : 'went UNNOTICED'}`);
    } finally { writeFileSync(path, original); }
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(bad ? `${bad} FAILED` : "PHP 8.6.0 on PRISM prints and serves what its native build does, and the controls turn red.");
process.exit(bad ? 1 : 0);
