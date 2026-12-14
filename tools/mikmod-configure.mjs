// mikmod-configure.mjs — libmikmod 3.1.8's mikmod.h, as its configure writes it from include/mikmod.h.in.
//
//   node tools/mikmod-configure.mjs           write corpus/mikmod-generated/mikmod.h and mikmod_build.h, the same
//   node tools/mikmod-configure.mjs --check   exit 1 if they differ
//
// The only generated file the library needs: its version, and a line empty for a compiler that has `signed`.
// config.h's macros are unitDefines in the target (targets/tuxracer.json). The library is what SDL_mixer plays
// modules with (src/env/sdlmixer-mikmod.c).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CORPUS = join(dirname(dirname(fileURLToPath(import.meta.url))), 'corpus');
const IN = join(CORPUS, 'mikmod/libmikmod-3.1.8/include/mikmod.h.in'), OUT = ['mikmod.h', 'mikmod_build.h'].map((f) => join(CORPUS, 'mikmod-generated', f));   // one text, two names
if (!existsSync(IN)) {
  console.error('no corpus/mikmod/libmikmod-3.1.8: https://downloads.sourceforge.net/project/mikmod/outdated_versions/libmikmod/3.1.8/libmikmod-3.1.8.tar.gz (sha256 66e12d8c...57cd), untarred into corpus/mikmod');
  process.exit(1);
}
const SUBST = { LIBMIKMOD_MAJOR_VERSION: '3', LIBMIKMOD_MINOR_VERSION: '1', LIBMIKMOD_MICRO_VERSION: '8', DOES_NOT_HAVE_SIGNED: '' };
const text = readFileSync(IN, 'latin1').replace(/@(\w+)@/g, (m, name) => { if (!(name in SUBST)) throw new Error(`mikmod.h.in: ${m} is not known here`); return SUBST[name]; });
if (process.argv.includes('--check')) {
  const same = OUT.every((f) => existsSync(f) && readFileSync(f, 'latin1') === text);
  console.log(same ? "corpus/mikmod-generated is configure's" : 'corpus/mikmod-generated differs: run tools/mikmod-configure.mjs');
  process.exit(same ? 0 : 1);
}
mkdirSync(dirname(OUT[0]), { recursive: true });
for (const f of OUT) writeFileSync(f, text, 'latin1');
console.log('wrote corpus/mikmod-generated/mikmod.h and mikmod_build.h');
