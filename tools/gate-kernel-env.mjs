// gate-kernel-env.mjs — the `kernel` environment (src/env/kernel.js) against the native C library.
//
// Two programs, tests/kernel/kwc.c (cat + wc through stdio: fopen, getc, fseek/ftell, fread/fwrite,
// fscanf/ungetc, open/read/lseek/fstat, a missing file on stderr) and tests/kernel/kstat.c (stat, lstat,
// fstat, readdir, readlink, mkdir/rmdir/rename/unlink/remove, chdir/getcwd, errno by name), are built
// twice: by this Mac's clang, and by PRISM with env ['kernel'] run against src/host/nodefs-kernel.js.
// Each case runs both in a fresh copy of one fixture directory; stdout, stderr and the exit status must
// be byte for byte the same. Then stdout's buffering, which no output comparison sees: to a pipe the
// C library writes in blocks, to a terminal (TCGETS answers) once a line.
//
// Red controls, each must break the agreement: the same program built with env ['stdio'] (its store is
// empty: ENOENT for files that are there), struct stat's st_size read from the wrong offset, struct
// dirent's d_type written to the wrong one, and stdout left unbuffered on a pipe.
//
//   node --stack-size=7000 tools/gate-kernel-env.mjs [--verbose]
import { readFileSync, mkdtempSync, rmSync, realpathSync, readdirSync, lstatSync, readlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { compileProgram, builtinHeaderResolver, snapshotProgram, loadSnapshot } from '../src/compile.js';
import { envHeaders, envBuiltins, buildEnv } from '../src/env/registry.js';
import { PRISM_STAT, PRISM_DIRENT } from '../src/env/kernel.js';
import { runProcess } from '../src/hle.js';
import { nodeFsKernel } from '../src/host/nodefs-kernel.js';
import { fsKernel } from '../src/host/fs-kernel.js';
import { memFs } from '../src/host/mem-fs.js';
import { makeFixture, nativeBuild, nativeRun, firstDiff } from '../tests/kernel/fixture.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const VERBOSE = process.argv.includes('--verbose');
const work = realpathSync(mkdtempSync(join(tmpdir(), 'prism-kernel-env-')));
const fixture = join(work, 'fx');

const CASES = [
  { prog: 'kwc', args: ['a.txt', 'b.txt'] },
  { prog: 'kwc', args: [], stdin: 'from standard input\ntwo words\n\nend' },
  { prog: 'kwc', args: ['a.txt', 'missing.txt', 'a.txt/x'] },
  { prog: 'kwc', args: ['-o', 'copy.txt', 'a.txt', 'bin.dat', 'a.txt'] },
  { prog: 'kwc', args: ['-s', 'nums.txt'] },
  { prog: 'kwc', args: ['-s'], stdin: '5 6 seven 8\n' },
  { prog: 'kstat', args: [] },
];

// ---- native
const native = { kwc: nativeBuild('kwc', work), kstat: nativeBuild('kstat', work) };
const runNative = (c) => nativeRun(native[c.prog], { args: c.args, stdin: c.stdin, fixture });

// ---- PRISM
const snaps = {};
const build = (prog, env) => {
  const p = compileProgram([{ file: `${prog}.c`, source: readFileSync(join(ROOT, 'tests', 'kernel', `${prog}.c`), 'utf8') }],
    { resolve: builtinHeaderResolver(envHeaders(env)), memory: 16 << 20, extraBuiltins: envBuiltins(env) });
  if (p.undefined.length) throw new Error(`${prog}: unresolved ${p.undefined.map((u) => u.name).join(' ')}`);
  return snapshotProgram(p);
};
for (const prog of ['kwc', 'kstat']) snaps[prog] = build(prog, ['kernel']);

/** The directory `dir` as src/host/mem-fs.js holds one, its files read when they are opened. */
function inMemory(dir) {
  const files = {}, links = [], dirs = [dir];
  for (const d of dirs) for (const name of readdirSync(d)) {
    const p = join(d, name), st = lstatSync(p);
    if (st.isDirectory()) dirs.push(p); else if (st.isSymbolicLink()) links.push(p); else files[p] = () => new Uint8Array(readFileSync(p));
  }
  const fs = memFs(files);
  for (const p of dirs) try { fs.statSync(p); } catch { fs.mkdirSync(p); }
  for (const p of links) fs.symlinkSync(readlinkSync(p), p);
  for (const p of [...Object.keys(files), ...links, ...dirs]) {
    const st = lstatSync(p);
    fs.lutimesSync(p, st.atimeMs / 1000, st.mtimeMs / 1000);
    if (!st.isSymbolicLink()) fs.chmodSync(p, st.mode & 0o777);
  }
  return fs;
}

/** A case under PRISM: env 'kernel' over the node:fs kernel, or env 'stdio' (the red control). */
const runPrism = (c, { stdio = false, opts = {}, tty = {}, memory = null } = {}) => {
  makeFixture(fixture);
  const program = loadSnapshot(snaps[c.prog]);
  if (stdio) {
    buildEnv(program.M, ['stdio'], { stdio: { readChar: ((s, i) => () => (i < s.length ? s.charCodeAt(i++) : -1))(c.stdin ?? '', 0) } });
    const { code, stdout } = program.run([c.prog, ...c.args]);
    return { stdout, stderr: '', status: code };
  }
  const given = { cwd: fixture, argv: [c.prog, ...c.args], stdin: c.stdin ?? '', tty };
  const k = memory ? fsKernel({ ...given, fs: memory(inMemory(fixture)), uid: () => process.getuid(), gid: () => process.getgid() }) : nodeFsKernel(given);
  const text = (b) => Buffer.from(b).toString('latin1');
  buildEnv(program.M, ['kernel'], { kernel: { kernel: k, ...opts } });
  runProcess(program, [], k);         // the env is installed above, with the options a control needs
  return { stdout: text(k.stdout), stderr: text(k.stderr), status: k.status, writes: k.calls.get(4) ?? 0 };
};

let bad = 0;
const wants = CASES.map(runNative);
CASES.forEach((c, i) => {
  const got = runPrism(c), d = firstDiff(wants[i], got);
  const lines = wants[i].stdout.split('\n').length - 1;
  console.log(`${d ? ' BAD' : '  ok'}  ${c.prog} ${c.args.join(' ')}${c.stdin ? ' <stdin' : ''}: ${lines} lines, status ${wants[i].status}${d ? `\n        ${d}` : ''}`);
  if (VERBOSE && d) console.log(got.stdout, got.stderr);
  if (d) bad++;
});

// ---- the same over the file system in memory, which is what the page gives a process. A directory's size and links
// are its file system's own (APFS counts every entry) and so is a symbolic link's mode (0777 on Linux): left out.
const dirless = (r) => ({ ...r, stdout: r.stdout.replace(/(dir size) \d+(.*? nlink) \d+/g, '$1 -$2 -').replace(/(lnk size \d+ perm) \d+/g, '$1 -') });
CASES.forEach((c, i) => {
  const d = firstDiff(dirless(wants[i]), dirless(runPrism(c, { memory: (fs) => fs })));
  console.log(`${d ? ' BAD' : '  ok'}  in memory: ${c.prog} ${c.args.join(' ')}${c.stdin ? ' <stdin' : ''}${d ? `\n        ${d}` : ''}`);
  if (d) bad++;
});

// stdout's buffering: b.txt is 300 lines
const big = CASES[0];
const pipeRun = runPrism(big), ttyRun = runPrism(big, { tty: { 1: true } });
const outLines = wants[0].stdout.split('\n').length - 1;
const bufOk = pipeRun.writes * 10 < outLines && ttyRun.writes >= outLines && ttyRun.stdout === wants[0].stdout;
console.log(`${bufOk ? '  ok' : ' BAD'}  stdout buffering: ${outLines} lines in ${pipeRun.writes} write(2)s to a pipe, ${ttyRun.writes} to a terminal`);
if (!bufOk) bad++;

// ---- red controls
const red = (label, fn) => {
  let caught;
  try { caught = fn(); } catch (e) { caught = `threw ${e.message.split('\n')[0]}`; }
  console.log(`${caught ? '  ok' : ' BAD'}  control: ${label}${caught ? `: ${caught}` : ' -- still agrees'}`);
  if (!caught) bad++;
};
red("env ['stdio'] instead of ['kernel']", () => firstDiff(wants[0], runPrism(CASES[0], { stdio: true })));
red("struct stat's st_size read at offset 32", () => firstDiff(wants[6], runPrism(CASES[6], { opts: { statLayout: { ...PRISM_STAT, size: 32 } } })));
red("struct dirent's d_type written at 257", () => firstDiff(wants[6], runPrism(CASES[6], { opts: { direntLayout: { ...PRISM_DIRENT, type: 257 } } })));
red('a file system in memory whose lstat follows links', () => firstDiff(dirless(wants[6]), dirless(runPrism(CASES[6], { memory: (fs) => ({ ...fs, lstatSync: fs.statSync }) }))));
red('and one whose unlinked files stay', () => firstDiff(dirless(wants[6]), dirless(runPrism(CASES[6], { memory: (fs) => ({ ...fs, unlinkSync: (p) => { fs.lstatSync(p); } }) }))));
red('stdout unbuffered on a pipe', () => {
  const p = loadSnapshot(snaps.kwc);
  makeFixture(fixture);
  const k = nodeFsKernel({ cwd: fixture, argv: ['kwc', ...big.args] });
  const env = buildEnv(p.M, ['kernel'], { kernel: { kernel: k } });
  env.kernel.streams.get(env.kernel.stdout).mode = 'none';
  runProcess(p, [], k);
  const writes = k.calls.get(4);
  return writes * 10 < outLines ? null : `${writes} write(2)s`;
});

rmSync(work, { recursive: true, force: true });
console.log(bad ? `\n${bad} BAD` : `\nall ${CASES.length} cases agree with clang's C library; over the host's files and in memory; buffering and 6 controls hold`);
process.exit(bad ? 1 : 0);
