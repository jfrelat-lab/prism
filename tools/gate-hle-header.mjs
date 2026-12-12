// gate-hle-header.mjs — what a PRISM executable's header tells a runner that does not read PRISM's
// code (MIRAGE's OASIS): `display`, whether it draws, and `headers`, the files of the disk its
// #includes opened with their sha256, which a cache of the build (OASIS's layer key) must cover.
//
//   node --stack-size=7000 tools/gate-hle-header.mjs
//
// THE CLAIMS, on a target made here (a tree with main.c, which includes "local.h" and <stdio.h>):
//   1. `headers` is exactly [local.h, its sha256]: the tree's header, not PRISM's own <stdio.h>.
//   2. Edit local.h and build again: its sha256 in `headers` changes with it.
//   3. `display` is false with env stdio, true with env sdl2 (src/hle.js DISPLAY_ENVS).
//   4. Nothing in the executable names where it was built: `headers` is relative to the target's directory,
//      the tree's path is nowhere in the file, and __FILE__ is "main.c" and "local.h", relative to the
//      target's directory as a makefile's gcc sees them.
//   5. A C++ unit's static constructor and destructor are named from its relative path
//      (__prism_cxx_init_ctor_cpp), and the build directory is absent in its mangled form too.
// RED CONTROLS, mutated in place and undone: buildTarget's onHeader never called (src/target.js),
// `display` always false (src/hle.js), __FILE__ left absolute (src/target.js),
// the C++ unit tag left absolute (src/compile.js). Each must turn a claim red.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

if (process.argv[2] === '--child') {
  const { buildHleTarget } = await import(pathToFileURL(join(ROOT, 'tools', 'hle.mjs')));
  const { readHle } = await import(pathToFileURL(join(ROOT, 'src', 'hle.js')));
  const dir = process.argv[3];
  let bytes = null;
  const header = async (env) => readHle(bytes = await buildHleTarget({ name: 't', dir, units: { list: ['main.c'] }, env })).header;
  const out = {};
  writeFileSync(join(dir, 'local.h'), '#define ANSWER 42\nstatic const char *in_header = __FILE__;\n');
  const a = await header(['stdio']);
  const file = Buffer.from(bytes), has = (t) => file.includes(Buffer.from(t));
  out.leak = has(dir) || has(realpathSync(dir));
  out.fileNames = [has('\0main.c\0'), has('\0local.h\0')];
  writeFileSync(join(dir, 'local.h'), '#define ANSWER 43\nstatic const char *in_header = __FILE__;\n');
  // A C++ unit with a static constructor: its init/fini functions are named from the unit's path, mangled
  // to an identifier (/ and . become _), so the plain path search above cannot see that form.
  writeFileSync(join(dir, 'ctor.cpp'), '#include <stdio.h>\nstruct S { S() { puts("ctor"); } ~S() { puts("dtor"); } } s;\nint main() { return 0; }\n');
  const cxFile = Buffer.from(await buildHleTarget({ name: 'c', dir, units: { list: ['ctor.cpp'] }, env: ['stdio'] }));
  const mangle = (t) => t.replace(/[^A-Za-z0-9_]/g, '_');
  out.cxxLeak = [dir, realpathSync(dir)].some((d) => cxFile.includes(Buffer.from(mangle(d))) || cxFile.includes(Buffer.from(d)));
  out.cxxInit = cxFile.includes(Buffer.from('__prism_cxx_init_ctor_cpp'));
  const b = await header(['stdio']);
  const s = await header(['sdl2']);
  Object.assign(out, { a: a.headers, b: b.headers, displayStdio: a.display, displaySdl2: s.display });
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

const sha = (t) => createHash('sha256').update(t).digest('hex');
const run = () => {
  const dir = mkdtempSync(join(tmpdir(), 'prism-hle-header-'));
  try {
    writeFileSync(join(dir, 'main.c'), '#include <stdio.h>\n#include "local.h"\nint main(void) { printf("%d %s %s\\n", ANSWER, __FILE__, in_header); return 0; }\n');
    const r = spawnSync(process.execPath, ['--stack-size=7000', fileURLToPath(import.meta.url), '--child', dir], { encoding: 'utf8', maxBuffer: 1 << 24 });
    try { return { dir, ...JSON.parse(r.stdout) }; } catch { return { error: (r.stderr || `exit ${r.status}`).split('\n').filter(Boolean).slice(-2).join(' | ') }; }
  } finally { rmSync(dir, { recursive: true, force: true }); }
};
const claims = (m) => {
  const want = (n) => JSON.stringify([['local.h', sha(`#define ANSWER ${n}\nstatic const char *in_header = __FILE__;\n`)]]);
  return [
    [JSON.stringify(m.a) === want(42), `headers names the tree's local.h and its sha256, and not <stdio.h>: ${JSON.stringify(m.a)?.slice(0, 120)}`],
    [JSON.stringify(m.b) === want(43), `edited, local.h's sha256 follows: ${JSON.stringify(m.b)?.slice(0, 120)}`],
    [m.leak === false && JSON.stringify(m.fileNames) === '[true,true]', `no build path in the file, __FILE__ relative (main.c, local.h): leak ${m.leak}, names ${JSON.stringify(m.fileNames)}`],
    [m.cxxLeak === false && m.cxxInit === true, `C++ static constructors named from the relative path (__prism_cxx_init_ctor_cpp), not the build directory: leak ${m.cxxLeak}, relative name ${m.cxxInit}`],
    [m.displayStdio === false && m.displaySdl2 === true, `display: ${m.displayStdio} with stdio, ${m.displaySdl2} with sdl2`],
  ];
};

let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const base = run();
if (base.error) check(false, `the builds: ${base.error}`);
else for (const [ok, what] of claims(base)) check(ok, what);

const MUT = [
  ["buildTarget's onHeader never called", join(ROOT, 'src', 'target.js'), "if (hit?.path && !hit.path.startsWith('<')) onHeader(hit.path);", ''],
  ['__FILE__ left absolute', join(ROOT, 'src', 'target.js'), "fileLabel: (f) => (f.startsWith('/') ? relativePath(base, f) : f),", 'fileLabel: null,'],
  ["C++ unit tag left absolute", join(ROOT, 'src', 'compile.js'), "const tag = pp.fileLabel && typeof file === 'string' && file.startsWith('/') ? pp.fileLabel(file) : file;", 'const tag = file;'],
  ['display always false', join(ROOT, 'src', 'hle.js'), 'display: env.some((e) => DISPLAY_ENVS.includes(e)),', 'display: false,'],
];
if (!bad) for (const [name, file, from, to] of MUT) {
  const text = readFileSync(file, 'utf8');
  if (!text.includes(from)) { check(false, `control ${name}: the pattern is gone`); continue; }
  try {
    writeFileSync(file, text.replace(from, to));
    const m = run();
    const red = m.error ? ['the builds fail'] : claims(m).filter(([ok]) => !ok).map(([, w]) => w.split(':')[0]);
    check(red.length > 0, `control: ${name} -- ${red.length ? `red: ${red.join('; ')}` : 'went UNNOTICED'}`);
  } finally { writeFileSync(file, text); }
}

console.log(bad ? `\ngate-hle-header: ${bad} FAILED` : '\ngate-hle-header: the header names the files a build read and whether it draws, and the controls turn red');
process.exit(bad ? 1 : 0);
