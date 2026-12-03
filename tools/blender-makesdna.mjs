// blender-makesdna.mjs — Blender 2.49b's makesdna, compiled and run by PRISM, as Blender's build runs it to
// generate dna.c: DNAstr/DNAlen, the .blend format's dictionary of every struct, read from the DNA headers at
// run time. The output is byte-identical to what makesdna built by i386 gcc -funsigned-char writes.
//
//   node tools/blender-makesdna.mjs        -> corpus/blender-2.49b-generated/dna.c (tools/blender.mjs links it)
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { envHeaders, envBuiltins, buildEnv } from '../src/env/registry.js';
import { DEFINES } from './blender.mjs';

const PRISM = dirname(dirname(fileURLToPath(import.meta.url)));
const ROOT = join(PRISM, 'corpus/blender-2.49b');
const OUT = join(PRISM, 'corpus/blender-2.49b-generated');
const ENV = ['stdio'];
const SDNA = join(ROOT, 'source/blender/makesdna');
const GA = join(ROOT, 'intern/guardedalloc');
// as intern/CMakeLists.txt lists it; mmap_win.c is the Windows half
const UNITS = [join(SDNA, 'intern/makesdna.c'), join(GA, 'intern/mallocn.c')];
const INC = [GA, SDNA];
const builtin = builtinHeaderResolver(envHeaders(ENV));
const isFile = (p) => existsSync(p) && statSync(p).isFile();
const read = (p) => readFileSync(p, 'latin1');
const resolve = (name, angled, from) => {
  const here = from && !from.startsWith('<') ? dirname(from) : null;
  for (const d of [...(!angled && here ? [here] : []), ...INC]) if (isFile(join(d, name))) return { path: join(d, name), text: read(join(d, name)) };
  const s = builtin(name);
  if (s) return s;
  throw new Error(`missing header ${name} (from ${from})`);
};
const prog = compileProgram(UNITS.map((file) => ({ file, source: read(file), signedChar: false })), {
  resolve, memory: 64 << 20, defines: DEFINES, extraBuiltins: envBuiltins(ENV),
});
if (prog.failures?.length) throw new Error(`makesdna: ${prog.failures.length} functions not emitted`);
// the DNA headers, where makesdna's base-directory argument says
const files = {};
for (const f of readdirSync(SDNA)) if (f.endsWith('.h')) files[`/dna/${f}`] = new Uint8Array(readFileSync(join(SDNA, f)));
buildEnv(prog.M, ENV, { stdio: { files } });
const r = prog.run(['makesdna', 'dna.c', '/dna/']);
const out = [...prog.M.files.store.entries()].find(([k]) => /dna\.c$/.test(k));
if (!out) throw new Error(`makesdna wrote no dna.c (exit ${r.code}): ${r.stdout?.slice(-500)}`);
const bytes = out[1].data ?? out[1];
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'dna.c'), bytes);
console.log(`${join(OUT, 'dna.c')}: ${bytes.length} bytes`);
