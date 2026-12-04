// chocdoom-configure.mjs — Chocolate Doom 2.3.0's config.h and what its Makefiles compile into
// chocolate-doom, as its own configure writes them.
//
//   node tools/chocdoom-configure.mjs           write corpus/chocolate-doom-generated/{config.h,build.json}
//   node tools/chocdoom-configure.mjs --check   exit 1 if the files on disk differ from what they write
//
// configure runs in the i386 oracle container (which has SDL 1.2, SDL_mixer and SDL_net's headers),
// without the two optional libraries PRISM does not have: libsamplerate (a resampler for SDL_mixer's
// output, off by default in the game's own settings) and libpng (PNG screenshots; PCX ones remain).
// build.json lists, for targets/chocolate-doom.json, the sources of the chocolate-doom program and of
// the four libraries it links: libdoom.a, libtextscreen.a, libpcsound.a, libopl.a.
import { writeFileSync, readFileSync, cpSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, 'corpus/chocolate-doom-2.3.0');
const OUT = join(ROOT, 'corpus/chocolate-doom-generated');
const WORK = join(ROOT, '.oracle/chocdoom-configure');
export const OPTIONS = ['--without-libsamplerate', '--without-libpng', '--disable-dependency-tracking'];

if (!existsSync(SRC)) { console.error(`no ${SRC}: see the "fetch" line of targets/chocolate-doom.json`); process.exit(1); }
rmSync(WORK, { recursive: true, force: true });
// Timestamps kept: a copy newer than its Makefile.am makes automake want to run again.
cpSync(SRC, WORK, { recursive: true, preserveTimestamps: true });
const r = sh(`cd chocdoom-configure && ./configure ${OPTIONS.join(' ')} > configure.log 2>&1`, { timeout: 1800000 });
if (r.code !== 0) { console.error(readFileSync(join(WORK, 'config.log'), 'utf8').slice(-3000)); process.exit(1); }

/** A make variable's value in a configured directory: a Makefile that includes the real one and prints it. */
const vars = (dir, names) => {
  writeFileSync(join(WORK, dir, 'print.mk'), `include Makefile\nprint-vars:\n${names.map((v) => `\t@echo '${v}=$(${v})'`).join('\n')}\n`);
  const p = sh(`cd chocdoom-configure/${dir} && make -s -f print.mk print-vars`);
  if (p.code !== 0) throw new Error(`${dir}: ${p.stdout}${p.stderr}`);
  return Object.fromEntries(names.map((v) => [v, (p.stdout.match(new RegExp(`^${v}=(.*)$`, 'm'))?.[1] ?? '').trim()]));
};
const cfiles = (dir, s) => s.split(/\s+/).filter((f) => f.endsWith('.c')).map((f) => (dir === '.' ? f : `${dir}/${f}`));

const game = vars('src', ['chocolate-doom_SOURCES', 'DEFS']);
const units = [
  ...cfiles('src', game['chocolate-doom_SOURCES']),
  ...cfiles('src/doom', vars('src/doom', ['libdoom_a_SOURCES']).libdoom_a_SOURCES),
  ...cfiles('textscreen', vars('textscreen', ['libtextscreen_a_SOURCES']).libtextscreen_a_SOURCES),
  ...cfiles('pcsound', vars('pcsound', ['libpcsound_a_SOURCES']).libpcsound_a_SOURCES),
  ...cfiles('opl', vars('opl', ['libopl_a_SOURCES']).libopl_a_SOURCES),
];
const files = {
  'config.h': readFileSync(join(WORK, 'config.h'), 'utf8'),
  'build.json': `${JSON.stringify({ options: OPTIONS, defs: game.DEFS, units }, null, 1)}\n`,
};
if (process.argv.includes('--check')) {
  const bad = Object.entries(files).filter(([f, text]) => !existsSync(join(OUT, f)) || readFileSync(join(OUT, f), 'utf8') !== text).map(([f]) => f);
  if (bad.length) { console.log(`differ from what configure writes: ${bad.join(', ')}`); process.exit(1); }
  console.log(`config.h and the ${units.length} units are configure's`);
  process.exit(0);
}
mkdirSync(OUT, { recursive: true });
for (const [f, text] of Object.entries(files)) writeFileSync(join(OUT, f), text);
console.log(`wrote ${OUT}: config.h, ${units.length} units`);
