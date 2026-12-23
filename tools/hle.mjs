// hle.mjs — PRISM executables (src/hle.js): build one from C sources or a target, run one as a process.
//
//   node tools/hle.mjs build <file.c>... -o <out> [--memory=MB]     C sources, env ['kernel']
//   node tools/hle.mjs build targets/<name>.json[:variant] -o <out>  a target, its stdio/popen replaced by kernel
//     --dos: the executable inside a DOS .EXE (src/hle.js dosExe), for MIRAGE's DOS to run
//                                  [--static=DIR]  its data objects from the player's data (keen-static.mjs)
//   node --stack-size=7000 tools/hle.mjs run <exe> [args...]       the executable against this machine's
//                                                                   files (src/host/nodefs-kernel.js), with
//                                                                   this terminal's stdin/stdout/stderr
//
// `run` exits with the program's status. The file is what MIRAGE-LINUX execs: "\0hle prism\n" first.
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { resolve, dirname, basename, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { compileProgram, builtinHeaderResolver, snapshotProgram } from '../src/compile.js';
import { envHeaders, envBuiltins, envNames } from '../src/env/registry.js';
import { prismHash } from '../src/build-cache.js';
import { writeHle, runBundle } from '../src/hle.js';
import { WIN32_NAMES, yieldedBy } from '../src/env/win32-names.js';
import { nodeFsKernel } from '../src/host/nodefs-kernel.js';
import { nodeCodeCache } from '../src/host/code-cache.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SELF = fileURLToPath(import.meta.url);

/** The git commit of this PRISM, when it is a checkout: informational, beside the src/ hash that decides. */
export function prismCommit() {
  const r = spawnSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** A process's environment list: stdio's store and popen's in-page pipes give way to the kernel's. */
export const hleEnv = (env = ['stdio']) => ['kernel', ...envNames(env).filter((n) => n !== 'stdio' && n !== 'popen' && n !== 'kernel')];

/** An executable from C sources ({ file, source }). */
export function buildHle(units, { name = 'prog', env = ['kernel'], memory = 16 << 20, defines = {}, resolve: find = (base) => base, shared = env.includes('pthread') } = {}) {
  const given = units.map((u) => ({ yields: yieldedBy(u.file, env), ...u }));
  const program = compileProgram(given, { resolve: find(builtinHeaderResolver(envHeaders(env))), memory, shared, extraBuiltins: envBuiltins(env), defines, safepoints: 'signals' });
  // the host's own windows answer at run time (src/env/win32-display.js)
  const missing = program.undefined.filter((u) => !(env.includes('win32') && WIN32_NAMES.has(u.name)));
  if (missing.length) throw new Error(`${name}: unresolved ${missing.map((u) => u.name).join(' ')}`);
  return writeHle(snapshotProgram(program), { name, env, prism: prismHash(), commit: prismCommit() });
}

/** An executable from a target description. */
export async function buildHleTarget(target, { failures = [] } = {}) {
  const { buildTarget, assemblyOf } = await import('../src/target.js');
  const env = hleEnv(target.env);
  // An environment's options (Doom 3's GL extensions) go to the build and, for the run, into the header.
  const given = target.env && !Array.isArray(target.env) ? target.env : {};
  const options = Object.fromEntries(env.filter((n) => given[n] && Object.keys(given[n]).length).map((n) => [n, given[n]]));
  let snap = null;
  // buildTarget installs the environment after the snapshot is taken: a kernel that answers nothing stands in
  const idle = { base: 0x08100000, size: 1 << 16, buf: new Uint8Array(1 << 16), sys: () => -38, exit() {}, argv: [], envp: [] };
  const opened = new Set();
  buildTarget({ ...target, compile: { ...target.compile, safepoints: target.compile?.safepoints || 'signals' }, env: Object.keys(options).length ? Object.fromEntries(env.map((n) => [n, options[n] ?? {}])) : env }, { root: ROOT, envExtra: { kernel: { kernel: idle }, wsock: { sockets: false } }, onProgram: (p) => { snap = snapshotProgram(p); failures.push(...p.failures, ...p.undefined.map((u) => ({ unit: 'link', fn: u.name, message: 'defined nowhere' }))); }, onHeader: (p) => opened.add(p) });
  // Relative to the target's directory, as __FILE__ is (src/target.js), sorted: the same build writes the same
  // header, and nothing in it names where the tree was laid out (an absolute path, or one relative to PRISM's
  // root, put the builder's directories into the header).
  const base = resolve(ROOT, target.dir ?? '.');
  const headers = [...opened].map((p) => [relative(base, p), createHash('sha256').update(readFileSync(p)).digest('hex')]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  // What dlopen answers by name (src/target.js passes the same table at build time): a module's soname, kept for
  // the run, where nothing reads the target. Quake II asks for ref_softx.so and gamei386.so.
  const sonames = Object.fromEntries(Object.entries(target.modules ?? {}).filter(([n, m]) => !n.startsWith('_') && m.soname).map(([n, m]) => [m.soname, n]));
  const runOptions = { ...options, ...(env.includes('dl') && Object.keys(sonames).length ? { dl: { ...(options.dl ?? {}), modules: sonames } } : {}) };
  return writeHle(snap, { name: target.name, env, prism: prismHash(), commit: prismCommit(), headers, asm: assemblyOf(target, ROOT), ...(Object.keys(runOptions).length ? { envOptions: runOptions } : {}) });
}

if (process.argv[1] === SELF) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'build') {
    const o = rest.indexOf('-o');
    const out = o >= 0 ? rest[o + 1] : null;
    const inputs = rest.filter((a, i) => !a.startsWith('-') && (o < 0 || (i !== o + 1)));
    const mem = rest.find((a) => a.startsWith('--memory='));
    if (!out || !inputs.length) { console.error('usage: node tools/hle.mjs build <file.c>...|targets/<name>.json -o <out>'); process.exit(2); }
    let bytes;
    const failures = [];
    const target = inputs.length === 1 && /^(.*\.json)(?::(.+))?$/.exec(inputs[0]);
    if (target) {
      const { loadTarget, dataObjectsFrom } = await import('../src/target.js');
      const t = loadTarget(resolve(target[1]), target[2] ?? null), own = rest.find((a) => a.startsWith('--static='));
      bytes = await buildHleTarget(own ? { ...t, dataObjects: dataObjectsFrom(t, resolve(own.slice(9))) } : t, { failures });
    } else {
      bytes = buildHle(inputs.map((f) => ({ file: basename(f), source: readFileSync(f, 'utf8') })),
        { name: basename(out), memory: mem ? Number(mem.slice(9)) << 20 : 16 << 20 });
    }
    if (rest.includes('--dos')) { const { dosExe } = await import('../src/hle.js'); bytes = dosExe(bytes); }
    // A target built with `collect` has a stub for each function PRISM could not compile, which throws when called.
    if (failures.length) {
      console.error(`${failures.length} functions did not compile, and throw if they are called:`);
      for (const f of failures.slice(0, 20)) console.error(`  ${f.unit}: ${f.fn}: ${f.message}`);
      if (failures.length > 20) console.error(`  ... and ${failures.length - 20} more`);
    }
    writeFileSync(out, bytes);
    chmodSync(out, 0o755);
    console.log(`${out}: ${bytes.length} bytes, PRISM ${prismHash().slice(0, 12)}`);
  } else if (cmd === 'run') {
    const [exe, ...args] = rest;
    if (!exe) { console.error('usage: node tools/hle.mjs run <exe> [args...]'); process.exit(2); }
    const tty = { 0: !!process.stdin.isTTY, 1: !!process.stdout.isTTY, 2: !!process.stderr.isTTY };
    const kernel = nodeFsKernel({ argv: [exe, ...args], envp: Object.entries(process.env).map(([k, v]) => `${k}=${v}`), stdin: 'inherit', stdout: 'inherit', stderr: 'inherit', tty });
    process.exitCode = runBundle(new Uint8Array(readFileSync(exe)), { kernel, expectPrism: prismHash(), compileSource: nodeCodeCache() });
  } else {
    console.error('usage: node tools/hle.mjs build|run ...');
    process.exit(2);
  }
}
