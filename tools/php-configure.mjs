// php-configure.mjs — what PHP 8.6.0's CLI compiles, as its own configure and Makefile say, written as the
// target (targets/php.json) and the files configure generates (corpus/php-generated).
//
//   node tools/php-configure.mjs           write both
//   node tools/php-configure.mjs --check   exit 1 if either differs from what it would write
//   node tools/php-configure.mjs --reuse   read the last configure's results, without running it
//
// Configure runs in the i386 oracle container, on a copy of corpus/php/php-8.6.0 under .oracle/php; nothing of
// PHP is compiled there: `make -n` gives the commands. SQLite (the amalgamation in corpus/sqlite), zlib and libxml2
// are built in the container for configure's link tests only, and compiled by PRISM as more units. libxml2 is
// without iconv and threads: it reads UTF-8, UTF-16 and Latin-1.
//
// php_config.h is configure's but for UNDEFINED below: what it found in gcc, glibc or the processor that PRISM is
// not. Each is a macro configure leaves undefined on another system, so PHP has its own way without it.
// The VM is the CALL one (no global registers), and fibers have no context switch here: they fail when started.
import { writeFileSync, readFileSync, rmSync, existsSync, mkdirSync, cpSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = 'php/php-8.6.0', GEN = 'php-generated', WORK = join(ROOT, '.oracle/php');
const OPTIONS = ['--disable-all', '--enable-cli', '--disable-cgi', '--disable-phpdbg', '--enable-ctype', '--enable-filter',
  '--enable-tokenizer', '--enable-pdo', '--with-pdo-sqlite', '--with-sqlite3', '--with-zlib', '--with-libxml', '--enable-dom',
  '--enable-simplexml', '--enable-xml', '--enable-xmlreader', '--enable-xmlwriter', '--enable-session', '--enable-posix', '--enable-phar', '--enable-fileinfo',
  '--without-pcre-jit', '--disable-opcache-jit', '--disable-fiber-asm', '--disable-gcc-global-regs', 'CFLAGS=-O1'];
const UNDEFINED = `
  HAVE_ASM_GOTO HAVE_CPUID_COUNT HAVE_CPUID_H HAVE_FPU_INLINE_ASM_X86 HAVE__FPU_SETCW HAVE_FUNC_ATTRIBUTE_IFUNC
  HAVE_FUNC_ATTRIBUTE_TARGET PHP_HAVE_AVX512_SUPPORTS PHP_HAVE_AVX512_VBMI_SUPPORTS PHP_HAVE_BUILTIN_CPU_INIT
  PHP_HAVE_BUILTIN_CPU_SUPPORTS HAVE_POSIX_SPAWN_FILE_ACTIONS_ADDCHDIR_NP HAVE_FOPENCOOKIE COOKIE_SEEKER_USES_OFF64_T
  HAVE_EPOLL HAVE_EPOLL_PWAIT2 HAVE_SENDFILE HAVE_SPLICE HAVE_COPY_FILE_RANGE HAVE_RES_NSEARCH HAVE_RES_SEARCH
  HAVE_PTHREAD_GETATTR_NP ZEND_FIBER_UCONTEXT HAVE_PRCTL HAVE_MEMFD_CREATE HAVE_SHM_MMAP_POSIX HAVE_SHM_IPC
  HAVE_GETIFADDRS HAVE_FTOK HAVE_STRPTIME HAVE_GETSERVBYPORT HAVE_GETPROTOBYNAME HAVE_GETPROTOBYNUMBER`.trim().split(/\s+/);
const ZLIB = 'zlib/zlib-1.4', XML = 'libxml2/libxml2-2.13.9', XMLGEN = ['config.h', 'include/libxml/xmlversion.h'];
const XML_OPTIONS = ['--disable-shared', '--without-python', '--without-iconv', '--without-threads', '--without-zlib', '--without-lzma', '--without-http', '--without-modules', 'CFLAGS=-O0'];
const GENERATED = ['main/php_config.h', 'main/build-defs.h', 'main/internal_functions.c', 'main/internal_functions_cli.c',
  'Zend/zend_config.h', 'ext/date/lib/timelib_config.h'];
const SQLITE = { SQLITE_THREADSAFE: '0', SQLITE_OMIT_LOAD_EXTENSION: '1', SQLITE_ENABLE_COLUMN_METADATA: '1', SQLITE_ENABLE_MATH_FUNCTIONS: '1',
  SQLITE_SOUNDEX: '1', SQLITE_ENABLE_FTS3: '1', SQLITE_ENABLE_FTS3_PARENTHESIS: '1', SQLITE_ENABLE_FTS4: '1', SQLITE_ENABLE_FTS5: '1', SQLITE_ENABLE_RTREE: '1' };

for (const d of [SRC, 'sqlite', ZLIB, XML]) if (!existsSync(join(ROOT, 'corpus', d))) { console.error(`no corpus/${d}: see the "fetch" line of targets/php.json`); process.exit(1); }
if (!process.argv.includes('--reuse')) {
  const run = (what, cmd) => { const r = sh(cmd, { timeout: 3600000 }); if (r.code !== 0) { console.error(`${what} failed:\n${r.stdout}${r.stderr}`); process.exit(1); } };
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(join(WORK, 'dep'), { recursive: true });
  cpSync(join(ROOT, 'corpus', SRC), join(WORK, 'src'), { recursive: true, preserveTimestamps: true });
  for (const f of ['sqlite3.c', 'sqlite3.h', 'sqlite3ext.h']) cpSync(join(ROOT, 'corpus/sqlite', f), join(WORK, 'dep', f));
  run('SQLite', 'cd /work/php/dep && gcc -O0 -DSQLITE_ENABLE_COLUMN_METADATA -c sqlite3.c && ar rcs libsqlite3.a sqlite3.o');
  for (const [from, to] of [[ZLIB, 'zlib'], [XML, 'libxml2']]) cpSync(join(ROOT, 'corpus', from), join(WORK, to), { recursive: true, preserveTimestamps: true });
  run('zlib', 'cd /work/php/zlib && ./configure --static > ../zlib.log 2>&1 && make -j4 libz.a >> ../zlib.log 2>&1 && cp libz.a zlib.h zconf.h ../dep');
  run('libxml2', `cd /work/php/libxml2 && { ./configure ${XML_OPTIONS.join(' ')} && make -n V=1 libxml2.la > ../make-n-xml.log && make -j4 libxml2.la; } > ../xml.log 2>&1 && cp .libs/libxml2.a ../dep`);
  run('configure', `cd /work/php/src && SQLITE_CFLAGS=-I/work/php/dep SQLITE_LIBS='-L/work/php/dep -lsqlite3 -lm -lpthread -ldl' ZLIB_CFLAGS=-I/work/php/dep ZLIB_LIBS='-L/work/php/dep -lz' LIBXML_CFLAGS=-I/work/php/libxml2/include LIBXML_LIBS='-L/work/php/dep -lxml2 -lm' ./configure ${OPTIONS.join(' ')} > ../cfg.log 2>&1 || { tail -20 ../cfg.log; exit 1; }`);
  run('make -n', 'cd /work/php/src && make -n > ../make-n.log 2>&1');
}

// The compile commands: libtool's, one a line. No quoting beyond what a -D value may have.
const inCorpus = (p) => {
  const q = p.replace(/^\/work\/php\/src\/?/, '').replace(/\/+$/, '');
  if (p.startsWith('/work/php/dep')) return 'sqlite';
  if (p.startsWith('/work/php/libxml2')) return `${XML}/include`;
  const gen = GENERATED.includes(q) ? GEN : SRC;
  return q === '' || q === '.' ? gen : `${gen}/${q}`;
};
const units = [], include = [GEN];
for (const line of readFileSync(join(WORK, 'make-n.log'), 'utf8').split('\n')) {
  const at = line.indexOf('--mode=compile');
  if (at < 0) continue;
  const words = line.slice(at).match(/(?:[^\s'"]|'[^']*'|"[^"]*")+/g).map((w) => w.replace(/['"]/g, ''));
  const defines = {};
  for (const w of words) {
    if (w.startsWith('-D')) { const [k, ...v] = w.slice(2).split('='); defines[k] = v.length ? v.join('=') : '1'; }
    if (w.startsWith('-I')) {
      const d = inCorpus(w.slice(2));
      for (const x of [d, ...(d.startsWith(SRC + '/') && GENERATED.some((g) => g.startsWith(d.slice(SRC.length + 1) + '/')) ? [d.replace(SRC, GEN)] : [])]) if (!include.includes(x)) include.push(x);
    }
  }
  units.push({ file: inCorpus(words[words.indexOf('-c') + 1]), defines });
}
const ofPhp = units.length;
units.push({ file: 'sqlite/sqlite3.c', defines: SQLITE });
for (const f of ['adler32', 'compress', 'crc32', 'deflate', 'gzclose', 'gzlib', 'gzread', 'gzwrite', 'infback', 'inffast', 'inflate', 'inftrees', 'trees', 'uncompr', 'zutil']) {
  units.push({ file: `${ZLIB}/${f}.c`, defines: { HAVE_UNISTD_H: '1', HAVE_STDARG_H: '1' } });
}
for (const f of new Set(readFileSync(join(WORK, 'make-n-xml.log'), 'utf8').match(/(?<=-o (?:libxml2_la-)?\w+\.lo [^\n]*?)\b\w+\.c\b(?=['"\s;]|$)/gm))) units.push({ file: `${XML}/${f}`, defines: { HAVE_CONFIG_H: '1' } });
include.push(ZLIB, `${GEN}/libxml2`, `${GEN}/libxml2/include`, XML);
// What every PHP unit has is the program's; the rest is the unit's.
const common = Object.fromEntries(Object.entries(units[0].defines).filter(([k, v]) => units.slice(0, ofPhp).every((u) => u.defines[k] === v)));
const unitDefines = {};
for (const u of units) {
  const own = Object.entries(u.defines).filter(([k, v]) => common[k] !== v);
  if (own.length) unitDefines[u.file.toLowerCase()] = Object.fromEntries(own);
}

const target = {
  name: 'php',
  title: 'PHP 8.6.0: the command-line interpreter and its web server, with PCRE, SQLite, zlib and libxml2',
  dir: 'corpus',
  fetch: 'curl -sL -o corpus/php/php-8.6.0.tar.xz https://www.php.net/distributions/php-8.6.0.tar.xz (sha256 5f84beaa...a087), untarred into corpus/php; corpus/sqlite as tools/sqlite.mjs says; https://zlib.net/zlib-1.4.tar.xz (sha256 4f11c512...5a7c) into corpus/zlib; https://download.gnome.org/sources/libxml2/2.13/libxml2-2.13.9.tar.xz (sha256 a2c9ae7b...143a) into corpus/libxml2; then node tools/php-configure.mjs',
  _build: 'Written by tools/php-configure.mjs from the commands of `make -n` after configure --disable-all and the extensions it names. Meant to run as a process: tools/hle.mjs build targets/php.json.',
  units: { list: units.map((u) => u.file) },
  include,
  defines: { ...common, __linux__: '1' },
  unitDefines,
  env: ['stdio', 'getopt', 'tz', 'environ', 'fnmatch'],
  host: 'console',
  compile: { memory: 256, longDouble: 64 },
};
const files = new Map([['targets/php.json', `${JSON.stringify(target, null, 1)}\n`]]);
for (const f of XMLGEN) files.set(`corpus/${GEN}/libxml2/${f}`, readFileSync(join(WORK, 'libxml2', f), 'utf8'));
for (const f of GENERATED) {
  let text = readFileSync(join(WORK, 'src', f), 'utf8');
  if (f === 'main/php_config.h') for (const n of UNDEFINED) text = text.replace(new RegExp(`^#define ${n} 1$`, 'm'), `/* #undef ${n} */`);
  files.set(`corpus/${GEN}/${f}`, text);
}
if (process.argv.includes('--check')) {
  const off = [...files].filter(([f, text]) => !existsSync(join(ROOT, f)) || readFileSync(join(ROOT, f), 'utf8') !== text).map(([f]) => f);
  console.log(off.length ? `differ from what configure writes: ${off.join(' ')}` : `the ${units.length} units and ${GENERATED.length} generated files are configure's`);
  process.exit(off.length ? 1 : 0);
}
for (const [f, text] of files) { mkdirSync(dirname(join(ROOT, f)), { recursive: true }); writeFileSync(join(ROOT, f), text); }
console.log(`wrote targets/php.json: ${units.length} units, ${include.length} include directories`);
