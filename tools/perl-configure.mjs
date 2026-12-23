// perl-configure.mjs — what Perl 5.40.1 compiles, as its own Configure and Makefiles say, written as the target
// (targets/perl.json) and the files its build generates (corpus/perl-generated).
//
//   node tools/perl-configure.mjs           write both
//   node tools/perl-configure.mjs --check   exit 1 if either differs from what it would write
//   node tools/perl-configure.mjs --reuse   read the last build's results, without running it
//
// Perl writes much of its C with Perl (an extension's .xs becomes a .c, Encode's tables, perlmain.c), so it is
// built whole in the i386 oracle container -- on the container's own disk, /opt/perl540: the bind mount does not
// tell `makefile` from `Makefile`, and Perl's Makefile.SH removes the one beside the other. That perl is also the
// reference its gate compares with.
// No dynamic loading (every extension is linked in, as a page needs), no threads, 32-bit integers.
import { writeFileSync, readFileSync, rmSync, existsSync, mkdirSync, cpSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh } from './oracle.mjs';
import { filesOf } from './ref-cache.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = 'perl-5.40.1', GEN = 'perl-generated', WORK = join(ROOT, '.oracle/perl'), BUILD = '/opt/perl540/src';
// What PRISM has not, said to Configure, so that %Config says it too: Perl's own tests skip what it lacks, and the
// native perl they are compared with lacks it alike. System V IPC, the network's databases, the *at calls,
// crypt, a long double wider than a double, an off_t of 64 bits, the shadow passwords, the special functions of libm, and what Configure found in gcc 12 or glibc alone.
const WITHOUT = `
  d_msg d_sem d_shm d_prctl d_prctl_set_name d_getspnam i_shadow d_crypt d_cuserid d_sockatmark d_futimes d_mkostemp
  d_gethent d_sethent d_endhent d_getnbyname d_getnbyaddr d_getnent d_setnent d_endnent d_getsent d_setsent d_endsent
  d_getsbyport d_getpbyname d_getpbynumber d_getpent d_setpent d_endpent d_getgrent d_setgrent d_endgrent
  d_setresuid d_setresgid d_linkat d_unlinkat d_renameat d_openat d_fchmodat d_strtold d_strtold_l
  d_longdbl d_erf d_erfc d_tgamma d_lgamma d_lgamma_r d_j0 d_j0l d_backtrace i_execinfo i_quadmath d_procselfexe`.trim().split(/\s+/);
const OPTIONS = `-des -Uuselargefiles -Uusedl -Uusethreads -Dcc=gcc -Doptimize=-O1 -Dprefix=/usr/local/perl540 -Dman1dir=none -Dman3dir=none -Accflags=-fno-strict-aliasing -Dnoextensions=IPC/SysV ${WITHOUT.map((n) => `-U${n}`).join(' ')}`;

if (!existsSync(join(ROOT, 'corpus', SRC))) { console.error(`no corpus/${SRC}: see the "fetch" line of targets/perl.json`); process.exit(1); }
const run = (what, cmd) => { const r = sh(cmd, { timeout: 3600000 }); if (r.code !== 0) { console.error(`${what} failed:\n${r.stdout.slice(-3000)}${r.stderr.slice(-3000)}`); process.exit(1); } return r.stdout; };
mkdirSync(WORK, { recursive: true });
if (!process.argv.includes('--reuse')) {
  rmSync(join(WORK, 'src'), { recursive: true, force: true });
  cpSync(join(ROOT, 'corpus', SRC), join(WORK, 'src'), { recursive: true, preserveTimestamps: true });
  run('the build', `rm -rf ${BUILD} && mkdir -p /opt/perl540 && cp -a /work/perl/src /opt/perl540/ && cd ${BUILD} && chmod -R u+w . && { sh ./Configure ${OPTIONS} && make -j6; } > /work/perl/build.log 2>&1`);
}
// What make would compile were every source newer than its object, directory by directory.
const commands = run('make -n', `cd ${BUILD} && ar t libperl.a | sed 's/^/CORE /' && find ext dist cpan -name Makefile | sort | while read m; do d=$(dirname $m)
  [ -n "$(find $d -name '*.c' | head -1)" ] || continue
  echo "DIR $d"; (cd $d; make -n $(find . -name '*.c' -o -name '*.xs' | sed 's#^[.]/##; s/^/-W /') 2>/dev/null | grep -E -- '^(gcc|cc) +-c '); done; true`);
const units = [], include = [GEN, SRC], dirs = [];
let dir = null;
const defined = (words) => Object.fromEntries(words.filter((w) => w.startsWith('-D') && !/^-D(_FORTIFY_SOURCE|_LARGEFILE_SOURCE|_FILE_OFFSET_BITS)=?/.test(w))
  .map((w) => { const [k, ...v] = w.slice(2).split('='); return [k, v.length ? v.join('=').replace(/\\"/g, '"') : '1']; }));
for (const line of commands.split('\n')) {
  if (line.startsWith('CORE ')) { const c = line.slice(5).replace(/\.o\/?$/, '.c'); units.push({ file: c === 'DynaLoader.c' ? `${GEN}/ext/DynaLoader/${c}` : `${SRC}/${c}`, defines: { PERL_CORE: '1' } }); continue; }
  if (line.startsWith('DIR ')) { dir = line.slice(4); continue; }
  const words = line.match(/(?:[^\s"]|"[^"]*")+/g);
  if (!words) continue;
  if (!dirs.includes(dir)) dirs.push(dir);
  for (const w of words) if (/^-I(\.\/)?\w/.test(w) && !w.startsWith('-I/')) { const d = `${GEN}/${dir}/${w.slice(2).replace(/^\.\//, '')}`; if (!include.includes(d)) include.push(d); }
  for (const f of words.filter((w) => /\.c$/.test(w))) units.push({ file: `${GEN}/${dir}/${f.replace(/^\.\//, '')}`, defines: defined(words) });
}
units.push({ file: `${GEN}/perlmain.c`, defines: { PERL_CORE: '1' } });
units.push({ file: '../src/env/wide.c', defines: {} });     // mbtowc and the like, which a target lists
const unitDefines = Object.fromEntries(units.map((u) => [u.file.toLowerCase(), u.defines]));

// The generated files: the headers and perlmain.c the build made at the top, and each compiled extension's C.
rmSync(join(WORK, 'gen'), { recursive: true, force: true });
mkdirSync(join(WORK, 'gen'), { recursive: true });
run('copying what it generated', `cd ${BUILD} && for f in *.h *.inc perlmain.c; do [ -e /work/perl/src/$f ] && [ $f != config.h ] || cp $f /work/perl/gen/; done
  for d in ext/DynaLoader ${dirs.join(' ')}; do find $d \\( -name '*.c' -o -name '*.h' -o -name '*.inc' -o -name '*.xs' -o -name '*.exh' \\) | tar cf - -T - | tar xf - -C /work/perl/gen; done`);
const text = {};
for (const [name, bytes] of Object.entries(filesOf(join(WORK, 'gen')))) text[`corpus/${GEN}/${name}`] = bytes;

const target = {
  name: 'perl',
  title: 'Perl 5.40.1, with every extension of its own',
  dir: 'corpus',
  fetch: 'curl -sL -o perl-5.40.1.tar.xz https://www.cpan.org/src/5.0/perl-5.40.1.tar.xz (sha256 dfa20c2e...2ee3f), untarred into corpus; then node tools/perl-configure.mjs',
  _build: 'Written by tools/perl-configure.mjs from the commands of `make -n` after Configure -Uusedl -Uusethreads. Meant to run as a process: tools/hle.mjs build targets/perl.json.',
  units: { list: units.map((u) => u.file) },
  include,
  defines: { _GNU_SOURCE: '1', __linux__: '1' },
  unitDefines,
  env: ['stdio', 'getopt', 'tz', 'environ', 'fnmatch'],
  host: 'console',
  compile: { memory: 256, longDouble: 64 },
};
text['targets/perl.json'] = Buffer.from(`${JSON.stringify(target, null, 1)}\n`);
const off = Object.keys(text).filter((f) => !existsSync(join(ROOT, f)) || !readFileSync(join(ROOT, f)).equals(text[f]));
if (process.argv.includes('--check')) {
  console.log(off.length ? `differ from what the build writes: ${off.slice(0, 20).join(' ')}` : `the ${units.length} units and ${Object.keys(text).length - 1} generated files are the build's`);
  process.exit(off.length ? 1 : 0);
}
for (const f of off) { mkdirSync(dirname(join(ROOT, f)), { recursive: true }); writeFileSync(join(ROOT, f), text[f]); }
console.log(`wrote targets/perl.json: ${units.length} units, ${include.length} include directories; ${off.length} files changed`);
