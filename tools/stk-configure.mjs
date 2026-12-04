// stk-configure.mjs — what SuperTuxKart 0.6.2a and the PLIB 1.8.5 it links compile, as their own
// configure scripts and Makefiles say.
//
//   node tools/stk-configure.mjs           write corpus/supertuxkart-generated/build.json
//   node tools/stk-configure.mjs --check   exit 1 if the file on disk differs from what it writes
//   node tools/stk-configure.mjs --make    also build the game natively (the reference for the gates)
//   node tools/stk-configure.mjs --reuse   read the Makefiles of the last configure, without running it
//
// Both configures run in the i386 oracle container. PLIB is configured and installed into a prefix
// under .oracle/stk, from corpus/plib-1.8.5 -- the same source PRISM compiles, not Debian's package --
// and SuperTuxKart is configured against that prefix (its --with-plib only echoes the path, so the
// prefix goes in CPPFLAGS and LDFLAGS too). STK's configure insists on OpenAL, Ogg Vorbis and SDL 1.2;
// the container has their headers (libopenal-dev, libvorbis-dev, libsdl1.2-dev).
//
// include/plib/: the headers PLIB's `make install` puts in <prefix>/include/plib, which is where STK
// includes them from (<plib/ssg.h>).
//
// build.json: per unit, its path under corpus/ and the DEFS of the Makefile that compiles it. The
// units are supertuxkart_SOURCES, libstatic_ssg.a, bullet's three libraries and libenet.a from STK's
// tree, and the eight PLIB libraries supertuxkart_LDADD names (-lplibjs -lplibsl -lplibssg -lplibpu
// -lplibfnt -lplibsg -lplibul -lplibssgaux).
import { writeFileSync, readFileSync, rmSync, existsSync, mkdirSync, cpSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const STK = 'supertuxkart-0.6.2a', PLIB = 'plib-1.8.5';
const OUT = join(ROOT, 'corpus/supertuxkart-generated');
const WORK = join(ROOT, '.oracle/stk');
const PLIB_LIBS = ['js', 'sl', 'ssg', 'pui', 'fnt', 'sg', 'util', 'ssgAux'];   // directories of -lplibjs ... -lplibssgaux

for (const d of [STK, PLIB]) if (!existsSync(join(ROOT, 'corpus', d))) { console.error(`no corpus/${d}: see the "fetch" line of targets/supertuxkart.json`); process.exit(1); }
const reuse = process.argv.includes('--reuse');
export const OPTIONS = ['--with-plib=/work/stk/prefix', '--disable-dependency-tracking', 'CPPFLAGS=-I/work/stk/prefix/include', 'LDFLAGS=-L/work/stk/prefix/lib'];
const run = (what, cmd) => {
  const r = sh(cmd, { timeout: 3600000 });
  if (r.code !== 0) { console.error(`${what} failed:\n${r.stdout}${r.stderr}`); process.exit(1); }
};
if (!reuse) {
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
// Timestamps kept: a copy newer than its Makefile.am makes automake want to run again. STK's data/
// is 183 MB of which configure needs only the Makefile.in files.
cpSync(join(ROOT, 'corpus', PLIB), join(WORK, 'plib'), { recursive: true, preserveTimestamps: true });
cpSync(join(ROOT, 'corpus', STK), join(WORK, 'stk'), {
  recursive: true, preserveTimestamps: true,
  filter: (src) => !src.includes(`${STK}/data/`) || !/\.[^/]+$/.test(src) || /Makefile\.(in|am)$/.test(src),
});
run('PLIB configure + install', 'cd /work/stk/plib && ./configure --prefix=/work/stk/prefix > cfg.log 2>&1 && make -j4 > make.log 2>&1 && make install > inst.log 2>&1');
run('STK configure', `cd /work/stk/stk && ./configure ${OPTIONS.join(' ')} > cfg.log 2>&1`);
}
// Only what supertuxkart links: the top-level make also builds bullet's OpenGL demos, which want GLUT.
// gcc 12 needs the 2009 dialect (`return false` for a pointer) and <cstddef> before the headers that use NULL.
if (process.argv.includes('--make')) run('STK make', 'cd /work/stk/stk/src && make -C bullet/src -j4 > ../make.log 2>&1 && make -C enet -j4 >> ../make.log 2>&1 && make -j4 supertuxkart CXXFLAGS='-O2 -std=gnu++98 -include cstddef' >> ../make.log 2>&1');

/** A make variable's value in a configured directory: a Makefile that includes the real one and prints it. */
const vars = (dir, names) => {
  writeFileSync(join(WORK, dir, 'print.mk'), `include Makefile\nprint-vars:\n${names.map((v) => `\t@echo '${v}=$(${v})'`).join('\n')}\n`);
  const p = sh(`cd /work/stk/${dir} && make -s -f print.mk print-vars`);
  if (p.code !== 0) throw new Error(`${dir}: ${p.stdout}${p.stderr}`);
  return Object.fromEntries(names.map((v) => [v, (p.stdout.match(new RegExp(`^${v}=(.*)$`, 'm'))?.[1] ?? '').trim()]));
};
/** The words a POSIX shell makes of a command line: quotes and backslashes removed as sh removes them. */
const shellWords = (line) => {
  const words = [];
  let w = null, i = 0;
  const put = (c) => { w = (w ?? '') + c; };
  while (i < line.length) {
    const c = line[i++];
    if (c === "'") { const j = line.indexOf("'", i); put(line.slice(i, j)); i = j + 1; }
    else if (c === '"') {
      w ??= '';
      while (line[i] !== '"') {
        if (line[i] === '\\' && '"\\$`'.includes(line[i + 1])) { put(line[i + 1]); i += 2; } else put(line[i++]);
      }
      i++;
    } else if (c === '\\') put(line[i++]);
    else if (/\s/.test(c)) { if (w !== null) words.push(w); w = null; }
    else put(c);
  }
  if (w !== null) words.push(w);
  return words;
};
/** The -D options of a make variable, as the compiler receives them after the shell. */
const defines = (s) => {
  const out = {};
  for (const word of shellWords(s)) {
    const m = word.match(/^-D([A-Za-z_][A-Za-z0-9_]*)(?:=([\s\S]*))?$/);
    if (m) out[m[1]] = m[2] ?? '1';
  }
  return out;
};
const sources = (s) => s.split(/\s+/).filter((f) => /\.(c|cpp|cxx)$/.test(f));

const units = [];
const add = (corpusDir, dir, list, defs) => { for (const f of sources(list)) units.push({ file: `${corpusDir}/${dir}/${f}`, defines: defs }); };
{
  const v = vars('stk/src', ['supertuxkart_SOURCES', 'libstatic_ssg_a_SOURCES', 'DEFS', 'AM_CPPFLAGS', 'datadir', 'PACKAGE']);
  const defs = { ...defines(v.DEFS), ...defines(v.AM_CPPFLAGS) };
  add(STK, 'src', v.supertuxkart_SOURCES, defs);
  add(STK, 'src', v.libstatic_ssg_a_SOURCES, defs);
  const b = vars('stk/src/bullet/src', ['libbulletmath_a_SOURCES', 'libbulletcollision_a_SOURCES', 'libbulletdynamics_a_SOURCES', 'DEFS']);
  for (const k of ['libbulletmath_a_SOURCES', 'libbulletcollision_a_SOURCES', 'libbulletdynamics_a_SOURCES']) add(STK, 'src/bullet/src', b[k], defines(b.DEFS));
  const e = vars('stk/src/enet', ['libenet_a_SOURCES', 'DEFS']);
  add(STK, 'src/enet', e.libenet_a_SOURCES, defines(e.DEFS));
}
for (const lib of PLIB_LIBS) {
  const name = { pui: 'pu', util: 'ul', ssgAux: 'ssgaux' }[lib] ?? lib;
  const v = vars(`plib/src/${lib}`, [`libplib${name}_a_SOURCES`, 'DEFS']);
  add(PLIB, `src/${lib}`, v[`libplib${name}_a_SOURCES`], defines(v.DEFS));
}

const text = `${JSON.stringify({ options: OPTIONS, units }, null, 1)}\n`;
if (process.argv.includes('--check')) {
  const f = join(OUT, 'build.json');
  if (!existsSync(f) || readFileSync(f, 'utf8') !== text) { console.log('build.json differs from what configure writes'); process.exit(1); }
  console.log(`the ${units.length} units are configure's`);
  process.exit(0);
}
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'build.json'), text);
rmSync(join(OUT, 'include'), { recursive: true, force: true });
cpSync(join(WORK, 'prefix', 'include', 'plib'), join(OUT, 'include', 'plib'), { recursive: true });
console.log(`wrote ${OUT}/build.json: ${units.length} units`);
