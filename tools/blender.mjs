// blender.mjs — Blender 2.49b linked whole: the build targets/blender.json cannot express (its `bundleOnly`).
//
//   node --max-old-space-size=8192 tools/blender.mjs --bundle [--out=dist]     dist/blender.{js,bin}
//   node --max-old-space-size=8192 --stack-size=7000 tools/blender.mjs --run [blender args...]
//        e.g. --run -b /root/B.blend -o /root/render_ -F PNG -f 1     renders the startup scene, headless
//   ... --run --shot=<n>:<file.png> [--screen=WxH] [blender args]     the UI's frame n as a PNG, then stops
//   ... --run --shot=f<n>:<file.png> ...                              the n-th front-buffer flush (f1: the splash)
//   ... --run --prebuilt=dist ...                                       run dist/blender.{js,bin} rather than build
//   ... --run --file=<host>:<guest> ...                                 a file in the program's filesystem (a -P script)
//   ... --run --threads=<n> ...                                         n threads truly at once (threads.js PARALLEL MODE);
//                                                                       Blender's render then uses n (its auto-detect)
//   ... --run --hook=<module> ...                                     its default export called with the program before it runs
//
// Why a builder and not a target: Blender is some forty modules, each compiled with the include path
// its own CMakeLists.txt gives it, all of them -funsigned-char (Blender's PLATFORM_CFLAGS); it links a
// libpython 2.5.6 built signed, with its own defines per unit, and zlib, libpng, libjpeg and STLport
// 4.6.2 as the corpus carries them. A target's units share one include path and one char signedness.
//
// Configuration, Blender's minimal Linux one: WITH_GAMEENGINE, WITH_BULLET, WITH_INTERNATIONAL,
// WITH_ELBEEM, WITH_OPENEXR, WITH_DDS, WITH_OPENAL, WITH_FFMPEG, WITH_QUICKTIME, WITH_VERSE and
// WITH_OPENJPEG all OFF; Python ON (it has no switch). Generated files: corpus/blender-2.49b-generated/
// dna.c is makesdna's output (tools/blender-makesdna.mjs, run under PRISM, identical to an i386 gcc
// -funsigned-char build's); corpus/Python-2.5.6-generated holds the pyconfig.h and Modules/config.c an
// i386 `configure --with-threads` wrote, with the SIZEOF_* values measured in PRISM, and Setup.local.
// libtiff 3.8.2's headers are read (dynlibtiff dlopens libtiff, which the page does not have: no TIFF).
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { compileProgram, builtinHeaderResolver, bindLateBuiltins, threadImage, snapshotProgram } from '../src/compile.js';
import { envHeaders, envBuiltins, envVars, buildEnv } from '../src/env/registry.js';
import { pageSafepoints } from '../src/env/webhost.js';

const PRISM = dirname(dirname(fileURLToPath(import.meta.url)));
const SELF = fileURLToPath(import.meta.url);
const CORPUS = join(PRISM, 'corpus');
const ROOT = join(CORPUS, 'blender-2.49b');
const PY_ROOT = join(CORPUS, 'Python-2.5.6');
const PY_GEN = join(CORPUS, 'Python-2.5.6-generated');
const STL = join(CORPUS, 'stlport/STLport-4.6.2');
export const ENV = ['stdio', 'environ', 'tz', 'getopt', 'fnmatch', 'x11', 'glx', 'gl', 'glu', 'sdl12', 'pthread', 'dl'];
/** Every corpus tree the build reads: what an export ships as the program's corresponding source. */
export const TREES = ['blender-2.49b', 'blender-2.49b-generated', 'Python-2.5.6', 'Python-2.5.6-generated', 'stlport',
  'zlib-1.1.3', 'libpng-1.6.16', 'libpng-1.6.16-generated', 'jpeg-6b', 'jpeg-6b-generated', 'tiff-3.8.2', 'tiff-3.8.2-generated'];

const isFile = (p) => existsSync(p) && statSync(p).isFile();
const read = (p) => readFileSync(p, 'latin1');
const glob = (dir, pat) => {
  const d = join(dir, dirname(pat)), base = pat.split('/').pop();
  if (!existsSync(d)) return [];
  if (!base.includes('*')) return existsSync(join(d, base)) ? [join(d, base)] : [];
  const re = new RegExp('^' + base.replace(/\./g, '\\.').replace(/\*/g, '.*') + '$');
  return readdirSync(d).filter((f) => re.test(f)).sort().map((f) => join(d, f));
};

// ---- Blender: module directory -> source globs, as its CMakeLists.txt has them
const MODULES = {
  'intern/guardedalloc': ['intern/*.c'],
  'intern/string': ['intern/*.cpp'],
  'intern/ghost': ['intern/*.cpp'],              // the X11 three kept, Win32 and Carbon removed (EXCLUDE)
  'intern/bmfont': ['intern/*.cpp'],
  'intern/moto': ['intern/*.cpp'],
  'intern/container': ['intern/*.cpp'],
  'intern/memutil': ['intern/*.cpp'],
  'intern/decimation': ['intern/*.cpp'],
  'intern/iksolver': ['intern/*.cpp'],
  'intern/boolop': ['intern/*.cpp'],
  'intern/opennl': ['intern/*.c', 'superlu/*.c'],
  'intern/bsp': ['intern/*.cpp'],
  'intern/SoundSystem': ['dummy/*.cpp', 'intern/*.cpp'],   // WITH_OPENAL off
  'extern/glew': ['src/glew.c'],
  'extern/binreloc': ['binreloc.c'],
  'source/kernel': ['gen_messaging/intern/messaging.c', 'gen_system/GEN_HashedPtr.cpp', 'gen_system/GEN_Matrix4x4.cpp', 'gen_system/SYS_SingletonSystem.cpp', 'gen_system/SYS_System.cpp'],
  'source/blender/avi': ['intern/*.c'],
  'source/blender/nodes': ['intern/*.c', 'intern/CMP_nodes/*.c', 'intern/SHD_nodes/*.c', 'intern/TEX_nodes/*.c'],
  'source/blender/blenkernel': ['intern/*.c'],
  'source/blender/blenlib': ['intern/*.c'],
  'source/blender/blenloader': ['intern/*.c'],
  'source/blender/blenpluginapi': ['intern/*.c'],
  'source/blender/imbuf': ['intern/*.c'],
  'source/blender/imbuf/intern/cineon': ['*.c'],
  'source/blender/gpu': ['intern/*.c'],
  'source/blender/python': ['api2_2x/*.c', 'BPY_interface.c', 'BPY_menus.c'],
  'source/blender/radiosity': ['intern/source/*.c'],
  'source/blender/readblenfile': ['intern/*.c'],
  'source/blender/render': ['intern/source/*.c'],
  'source/blender/src': ['*.c'],
  'source/blender/yafray': ['intern/*.cpp'],
  'source/creator': ['creator.c'],
};
const EXCLUDE = /GHOST_(DisplayManager|System|Window)(Win32|Carbon)\.cpp$/;
export const DEFINES = {
  __linux__: '1', __linux: '1', linux: '1', __unix__: '1', __unix: '1', unix: '1', XP_UNIX: '1',
  DISABLE_ELBEEM: '1', NDEBUG: '1',
};
/** A module's include directories: its CMakeLists' first SET(INC ...), relative to it, ${...} dropped. */
function incOf(mod) {
  const dir = join(ROOT, mod), cm = join(dir, 'CMakeLists.txt');
  if (!existsSync(cm)) return [dir];
  const text = read(cm);
  // SET(INC ...) where the module has one, else its INCLUDE_DIRECTORIES (creator); BINRELOC_INC is the one
  // ${...} that names a directory of the tree rather than a system library's (PYTHON_INC, SDL_INC: PRISM's
  // own headers and the libraries below stand for those)
  const m = /SET\(\s*INC\b([^)]*)\)/.exec(text) ?? /INCLUDE_DIRECTORIES\(([^)]*)\)/.exec(text);
  const list = m ? m[1].split(/\s+/).filter((x) => x && !x.startsWith('${')) : [];
  const extra = /\$\{BINRELOC_INC\}/.test(text) ? [join(ROOT, 'extern/binreloc/include')] : [];
  return [dir, ...list.map((x) => join(dir, x)), ...extra];
}
// the libraries' include directories, after the module's own, as the system's /usr/include would have them
const SYSTEM_INC = [join(CORPUS, 'zlib-1.1.3'), join(CORPUS, 'libpng-1.6.16'), join(CORPUS, 'libpng-1.6.16-generated'),
  join(CORPUS, 'jpeg-6b'), join(CORPUS, 'jpeg-6b-generated'), PY_GEN, join(PY_ROOT, 'Include'),
  join(CORPUS, 'tiff-3.8.2-generated'), join(CORPUS, 'tiff-3.8.2/libtiff')];
const BLENDER = Object.entries(MODULES).flatMap(([mod, pats]) =>
  pats.flatMap((p) => glob(join(ROOT, mod), p)).filter((f) => !EXCLUDE.test(f))
    // C++: STLport 4.6.2 as the standard library, first on the path, as targets/dosbox.json has it
    .map((file) => ({ file, inc: [...(file.endsWith('.cpp') ? [join(STL, 'stlport')] : []), ...incOf(mod)], after: SYSTEM_INC,
      defines: DEFINES, signedChar: false })));
// makesdna's output
const DNA = { file: join(CORPUS, 'blender-2.49b-generated/dna.c'), inc: [], defines: DEFINES, signedChar: false };

// ---- libpython 2.5.6, as Makefile.pre.in lists it (python.c, the interpreter's main, left out: Blender has its own)
const pyMake = read(join(PY_ROOT, 'Makefile.pre.in'));
const pyList = (name) => {
  const m = new RegExp(`^${name}=([\\s\\S]*?)\\n\\n`, 'm').exec(pyMake);
  return m ? m[1].split(/\s+/).filter((x) => x.endsWith('.o')) : [];
};
const pyObjs = ['Modules/_typesmodule.o', 'Modules/getbuildinfo.o',      // LIBRARY_OBJS adds these two
  ...pyList('POBJS'), 'Parser/myreadline.o', 'Parser/tokenizer.o', ...pyList('OBJECT_OBJS'),
  'Objects/unicodeobject.o', 'Objects/unicodectype.o', ...pyList('PYTHON_OBJS'), ...pyList('MODULE_OBJS'),
  // Setup.dist's modules built in every interpreter, and the signal module configure adds
  ...['posixmodule', 'errnomodule', 'pwdmodule', '_sre', '_codecsmodule', 'zipimport', 'symtablemodule',
    'xxsubtype', 'signalmodule'].map((m) => `Modules/${m}.o`),
  // --with-threads: THREADOBJ, and Setup.config's thread module
  'Python/thread.o', 'Modules/threadmodule.o',
  // Setup.local's: the modules setup.py would have built as shared objects, built in
  ...read(join(PY_GEN, 'Modules/Setup.local')).split('\n').filter((l) => l && !l.startsWith('#'))
    .flatMap((l) => l.split(/\s+/).filter((w) => w.endsWith('.c')).map((c) => `Modules/${c.replace(/\.c$/, '.o')}`))];
const PY_DEFINES = { NDEBUG: '1', Py_BUILD_CORE: '1', __linux__: '1', linux: '1', __unix__: '1', unix: '1' };
// keyed by path: what the Makefile passes these units on their command line (MACHDEP: the classic linux2)
const PY_UNIT_DEFINES = {
  'Modules/getpath.c': { PYTHONPATH: '":plat-linux2:lib-tk"', PREFIX: '"/usr/local"', EXEC_PREFIX: '"/usr/local"', VERSION: '"2.5"', VPATH: '""' },
  'Python/getplatform.c': { PLATFORM: '"linux2"' },
  'Modules/getbuildinfo.c': { SVNVERSION: '"exported"' },     // what SVNVERSION answers outside a checkout
};
const PYTHON = [...new Set(pyObjs)].map((o) => o.replace(/\.o$/, '.c'))
  // Modules/config.c is makesetup's, from the oracle's build
  .map((c) => ({ rel: c, file: join(c === 'Modules/config.c' ? PY_GEN : PY_ROOT, c) })).filter((u) => existsSync(u.file))
  .map(({ rel, file }) => ({ file, inc: [PY_GEN, join(PY_ROOT, 'Include'), PY_ROOT],
    defines: { ...PY_DEFINES, ...PY_UNIT_DEFINES[rel] }, signedChar: true }));

// ---- the libraries, as their own makefiles list them
const jpegMake = read(join(CORPUS, 'jpeg-6b/makefile.cfg'));
const jpegObjs = ['COMOBJECTS', 'CLIBOBJECTS', 'DLIBOBJECTS'].flatMap((v) =>
  new RegExp(`^${v}=([\\s\\S]*?)(?<!\\\\)\\n`, 'm').exec(jpegMake)[1].split(/[\s\\]+/).filter((w) => w.endsWith('.$(O)')))
  .map((w) => w.replace('.$(O)', '.c'));
// STLport picks its glibc stdio layer by these, as targets/dosbox.json builds it
const STL_DEFINES = { __linux__: '1', _GNU_SOURCE: '1' };
const LIBRARIES = [
  ...['adler32', 'compress', 'crc32', 'gzio', 'uncompr', 'deflate', 'trees', 'zutil', 'inflate', 'infblock', 'inftrees',
    'infcodes', 'infutil', 'inffast'].map((n) => ({ file: join(CORPUS, 'zlib-1.1.3', `${n}.c`), inc: [join(CORPUS, 'zlib-1.1.3')] })),
  ...['png', 'pngset', 'pngget', 'pngrutil', 'pngtrans', 'pngwutil', 'pngread', 'pngrio', 'pngwio', 'pngwrite', 'pngrtran',
    'pngwtran', 'pngmem', 'pngerror', 'pngpread'].map((n) => ({ file: join(CORPUS, 'libpng-1.6.16', `${n}.c`),
    inc: [join(CORPUS, 'libpng-1.6.16-generated'), join(CORPUS, 'libpng-1.6.16'), join(CORPUS, 'zlib-1.1.3')] })),
  // SYSDEPMEM: the memory manager's system half, the no-backing-store one
  ...[...jpegObjs, 'jmemnobs.c'].map((c) => ({ file: join(CORPUS, 'jpeg-6b', c), inc: [join(CORPUS, 'jpeg-6b-generated'), join(CORPUS, 'jpeg-6b')] })),
  // STLport 4.6.2's compiled half, the units targets/dosbox.json links
  ...['dll_main', 'fstream', 'strstream', 'sstream', 'ios', 'streambuf', 'stdio_streambuf', 'istream', 'ostream', 'iostream',
    'codecvt', 'collate', 'ctype', 'monetary', 'num_get', 'num_put', 'num_get_float', 'num_put_float', 'numpunct', 'time_facets',
    'messages', 'locale_impl', 'locale', 'locale_catalog', 'facets_byname', 'c_locale_stub', 'complex', 'complex_exp', 'complex_io',
    'complex_trig', 'complex_io_w', 'string_w'].map((n) => ({ file: join(STL, 'src', `${n}.cpp`), inc: [join(STL, 'stlport')], defines: STL_DEFINES })),
  { file: join(STL, 'src', 'c_locale.c'), inc: [join(STL, 'stlport')], defines: STL_DEFINES },
];
// what a linker would take from the C library: the environments' variables (environ, optarg, tzname...) and
// the wide-character corner, src/env/wide.c, which a target lists
const SYSTEM = [...envVars(ENV).map((v) => ({ file: v.file ? `prism-${v.name}-${v.file}` : `prism-${v.name}-vars.c`, text: v.source, inc: [] })),
  { file: join(PRISM, 'src/env/wide.c'), inc: [] }];

/*
 * One resolver for the program, which knows the unit it is in: units are preprocessed one after another, so
 * the include path of the unit whose source was read last is the one in force (each module has its own, and
 * some header names exist in several of them).
 */
export function blenderUnits() {
  const builtin = builtinHeaderResolver(envHeaders(ENV));
  const missing = new Set();
  let current = null;
  const resolve = (name, angled, from) => {
    const here = from && !from.startsWith('<') ? dirname(from) : dirname(current.file);
    if (!angled && isFile(join(here, name))) return { path: join(here, name), text: read(join(here, name)) };
    for (const d of current.inc) if (isFile(join(d, name))) return { path: join(d, name), text: read(join(d, name)) };
    const s = builtin(name);
    if (s) return s;
    for (const d of current.after ?? []) if (isFile(join(d, name))) return { path: join(d, name), text: read(join(d, name)) };
    missing.add(`${name} (${current.file.replace(CORPUS + '/', '')})`);
    return { path: `<missing:${name}>`, text: '' };
  };
  const all = [...BLENDER, DNA, ...PYTHON, ...LIBRARIES, ...SYSTEM];
  // a C++ unit's long double is 64 bits, as targets/dosbox.json compiles STLport; the source is read as the
  // unit's turn comes, which is when `current` must be it
  const units = all.map((u) => ({
    file: u.file, defines: u.defines, signedChar: u.signedChar, ...(/\.cpp$/.test(u.file) ? { longDouble: 64 } : {}),
    get source() { current = u; return u.text ?? read(u.file); },
  }));
  return { units, resolve, missing, counts: { blender: BLENDER.length, python: PYTHON.length, libraries: LIBRARIES.length } };
}

/** The linked program (compileProgram's), with what the link left undefined. */
export function buildBlender({ safepoints = false, compile = compileProgram, options = {} } = {}) {
  const { units, resolve, missing, counts } = blenderUnits();
  const t0 = Date.now();
  const prog = compile(units, {
    resolve, collect: true, memory: 512 << 20, shared: true, safepoints,
    cxx: { std: 'c++98', compiler: 'gcc3' }, extraBuiltins: envBuiltins(ENV), ...options,
  });
  if (missing.size) throw new Error(`missing headers: ${[...missing].join(', ')}`);
  return { prog, seconds: (Date.now() - t0) / 1000, units: units.length, counts };
}

/** <dir>/<name>.{js,bin} in tools/bundle.mjs's format; its result as writeBundle returns it. */
export function writeBlenderBundle(dir, name = 'blender') {
  // built as the page runs it (src/env/webhost.js pageSafepoints), or the page refuses the bundle
  const { prog, seconds, units } = buildBlender({ safepoints: pageSafepoints() });
  const snap = snapshotProgram(prog);
  const about = { name, title: 'Blender 2.49b', env: ENV, lightOf: null, notEmitted: (prog.failures ?? []).map((f) => f.fn) };
  const js = [
    '// Blender 2.49b -- a static bundle written by PRISM\'s tools/blender.mjs (the format of tools/bundle.mjs). Not a',
    '// source file: the program below is JavaScript emitted from C and C++, and it needs its memory image beside it.',
    `export const meta = ${JSON.stringify(snap.meta)};`,
    `export const about = ${JSON.stringify(about)};`,
    `export const factory = (function(){\n${snap.src}\n})();`,
    '',
  ].join('\n');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.js`), js);
  writeFileSync(join(dir, `${name}.bin`), snap.image);
  return { name, seconds, js: js.length, image: snap.image.length,
    gzip: gzipSync(js).length + gzipSync(snap.image).length, functions: snap.meta.emitted.length, units };
}

// what tools/site.mjs calls for a target's `builder`
export const writeTargetBundle = writeBlenderBundle;

/** Python's Lib/ where getpath.c looks (/usr/local), for a run that imports from it. */
function pythonLib() {
  const files = {};
  (function walk(d, pre) {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) { if (f !== 'test') walk(p, `${pre}${f}/`); }
      else if (f.endsWith('.py')) files[`/usr/local/lib/python2.5/${pre}${f}`] = new Uint8Array(readFileSync(p));
    }
  })(join(PY_ROOT, 'Lib'), '');
  files['/usr/local/lib/python2.5/lib-dynload/.keep'] = new Uint8Array(0);   // getpath.c finds exec_prefix by it
  return files;
}

if (process.argv[1] === SELF) {
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  if (process.argv.includes('--bundle')) {
    const out = resolvePath(arg('out') ?? join(PRISM, 'dist'));
    const r = writeBlenderBundle(out);
    console.log(`${r.units} units in ${r.seconds.toFixed(0)} s: ${out}/blender.js ${(r.js / 1e6).toFixed(1)} MB, blender.bin ${(r.image / 1e6).toFixed(1)} MB (gzipped ${(r.gzip / 1e6).toFixed(1)} MB)`);
  }
  const at = process.argv.indexOf('--run');
  if (at >= 0) {
    /*
     * --prebuilt=<dir>: the program of <dir>/blender.{js,bin} (a --bundle), not a build -- seconds, not a
     * minute and a half. Its threads import that module, as the page's do.
     */
    let prog;
    if (arg('prebuilt')) {
      const { readBundle } = await import('./bundle.mjs');
      const { loadSnapshot } = await import('../src/compile.js');
      const { pathToFileURL } = await import('node:url');
      const dir = resolvePath(arg('prebuilt'));
      prog = loadSnapshot((await readBundle(dir, 'blender')).snapshot, { shared: true });
      prog.M.threadHost = { image: threadImage(prog, { module: pathToFileURL(join(dir, 'blender.js')).href }) };
    } else {
      const built = buildBlender();
      prog = built.prog;
      console.error(`built in ${built.seconds.toFixed(0)} s`);
      prog.M.threadHost = { image: threadImage(prog) };
    }
    const args = process.argv.slice(at + 1).filter((a) => !/^--(shot|screen|prebuilt|file|threads|hook)=/.test(a));
    const [shotN, shotFile] = (arg('shot') ?? '').split(':');
    const screen = arg('screen')?.split('x').map(Number);
    const { nodeSpawn } = await import('./threads-node.mjs');
    const { writeRgbPng } = await import('./png.mjs');
    // --shot=f<n>: the n-th flush of the FRONT buffer instead of the n-th swap -- the splash, like the menus, is
    // drawn there and never swapped
    let flushes = 0;
    const onFlush = (gl) => { if (shotFile && shotN === `f${++flushes}`) onSwap(shotN, gl); };
    const onSwap = (n, gl) => {
      if (!shotFile || String(n) !== shotN) return;
      const W = gl.state.width, H = gl.state.height, px = gl.readPixels(), bgrx = new Uint8Array(W * H * 4);
      for (let i = 0; i < W * H; i++) { bgrx[4 * i] = px[4 * i + 2]; bgrx[4 * i + 1] = px[4 * i + 1]; bgrx[4 * i + 2] = px[4 * i]; }
      writeRgbPng(resolvePath(shotFile), { bytes: bgrx, width: W, height: H });   // png.mjs takes B,G,R,X
      throw new Error('__shot_done');
    };
    // the startup scene (B.blend.c holds it as decimal bytes) as a file -b can render, and the release's .blend files
    const files = pythonLib();
    const bc = read(join(ROOT, 'source/blender/src/B.blend.c'));
    files['/root/B.blend'] = new Uint8Array(bc.slice(bc.indexOf('{') + 1, bc.lastIndexOf('}')).split(',').map((s) => s.trim()).filter(Boolean).map(Number));
    for (const f of ['splash.blend', 'preview.blend']) files[`/root/${f}`] = new Uint8Array(readFileSync(join(ROOT, 'release/datafiles', f)));
    // --file=<host path>:<guest path>, as often as needed: a script for -P, a .blend to open
    for (const f of process.argv.filter((x) => x.startsWith('--file='))) {
      const [from, to] = f.slice(7).split(':');
      files[to] = new Uint8Array(readFileSync(resolvePath(from)));
    }
    buildEnv(prog.M, ENV, { stdio: { files, exactPaths: true, cwd: '/root' }, pthread: { spawn: nodeSpawn, parallel: +(arg('threads') ?? 0) }, dl: { modules: {} },
      glx: { onSwap, onFlush }, ...(screen ? { x11: { screen } } : {}) });
    bindLateBuiltins(prog);
    // --hook=<module>: as tools/build.mjs has it, its default export called with the program before it runs
    if (arg('hook')) (await import((await import('node:url')).pathToFileURL(resolvePath(arg('hook'))).href)).default(prog, { args });
    const before = new Set(prog.M.files.store.keys());
    let r;
    try { r = prog.run(['blender', ...args]); } catch (e) {
      if (!String(e?.message).includes('__shot_done')) throw e;
      r = { code: `frame ${shotN} written to ${shotFile}`, stdout: '' };
    }
    process.stdout.write(r.stdout ?? '');
    console.error(`exit ${r.code}`);
    // what the run wrote, under ./blender-out/ (not the .pyc files Python caches beside its library)
    for (const [k, v] of prog.M.files.store) if (!before.has(k) && !k.includes('python2.5/')) {
      const bytes = v.data ?? v;
      mkdirSync('blender-out', { recursive: true });
      writeFileSync(join('blender-out', k.replace(/\//g, '_')), bytes);
      console.error(`wrote ${k} (${bytes.length} bytes) -> blender-out/`);
    }
  }
}
