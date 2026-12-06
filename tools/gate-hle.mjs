// gate-hle.mjs — a PRISM executable (src/hle.js) is the program, run as a process through runBundle.
//
// tests/kernel/hello.c and tests/kernel/kwc.c are built into "\0hle prism\n" files (tools/hle.mjs
// buildHle), written to disk and read back, and run by runBundle -- the call MIRAGE's prism worker makes
// -- against src/host/nodefs-kernel.js. Their stdout, stderr and exit status must be the native clang
// build's on the same arguments, environment, stdin and files; hello's are also written out here from
// what its source prints (so two wrong answers cannot agree). The header must name this PRISM.
//
// Red controls: an executable whose header says env ['stdio'] (its output stays in the program's memory,
// as a worker that left M.write on M.stdout would: the kernel's stdout is empty); a runtime of another
// revision (refused by name); a file one byte short (refused).
//
//   node --stack-size=7000 tools/gate-hle.mjs
import { readFileSync, writeFileSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { prismHash } from '../src/build-cache.js';
import { readHle, runBundle, isHlePrism, HLE_MAGIC } from '../src/hle.js';
import { nodeFsKernel } from '../src/host/nodefs-kernel.js';
import { buildHle } from './hle.mjs';
import { makeFixture, nativeBuild, nativeRun, firstDiff } from '../tests/kernel/fixture.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const work = realpathSync(mkdtempSync(join(tmpdir(), 'prism-hle-')));
const fixture = join(work, 'fx');
let bad = 0;
const check = (ok, text) => { console.log(`${ok ? '  ok' : ' BAD'}  ${text}`); if (!ok) bad++; };

const exe = {};
for (const prog of ['hello', 'kwc']) {
  const bytes = buildHle([{ file: `${prog}.c`, source: readFileSync(join(ROOT, 'tests', 'kernel', `${prog}.c`), 'utf8') }], { name: prog });
  writeFileSync(join(work, `${prog}.exe`), bytes);
  exe[prog] = new Uint8Array(readFileSync(join(work, `${prog}.exe`)));
}
const { header } = readHle(exe.hello);
check(isHlePrism(exe.hello) && String.fromCharCode(...exe.hello.subarray(0, HLE_MAGIC.length)) === HLE_MAGIC && header.prism === prismHash() && header.env.includes('kernel'),
  `hello: ${exe.hello.length} bytes, "\\0hle prism\\n", emitted by PRISM ${header.prism.slice(0, 12)}, env ${header.env.join(',')}`);

/** An executable run as a process in a fresh fixture. */
const runExe = (bytes, { args = [], stdin = '', envp = [], expectPrism = prismHash() } = {}) => {
  makeFixture(fixture);
  const kernel = nodeFsKernel({ cwd: fixture, argv: args, envp, stdin });
  const status = runBundle(bytes, { kernel, expectPrism });
  return { stdout: kernel.stdout.toString('latin1'), stderr: kernel.stderr.toString('latin1'), status: kernel.status, returned: status };
};

const native = { hello: nativeBuild('hello', work), kwc: nativeBuild('kwc', work) };
const CASES = [
  { prog: 'hello', args: ['hello', 'one', 'two words'], envp: ['WHO=kernel'],
    want: { stdout: 'hello, kernel\nargv[0] = hello\nargv[1] = one\nargv[2] = two words\n', stderr: 'to stderr\n', status: 3 } },
  { prog: 'kwc', args: ['kwc', 'a.txt', 'b.txt', 'missing.txt'] },
  { prog: 'kwc', args: ['kwc', '-o', 'copy.txt', 'bin.dat'] },
  { prog: 'kwc', args: ['kwc'], stdin: 'through stdin\nof the process\n' },
];
for (const c of CASES) {
  const envObj = Object.fromEntries(c.envp?.map((e) => e.split('=')) ?? []);
  const nat = nativeRun(native[c.prog], { args: c.args.slice(1), stdin: c.stdin ?? '', fixture, env: envObj, argv0: c.args[0] });
  const got = runExe(exe[c.prog], { args: c.args, stdin: c.stdin ?? '', envp: c.envp ?? [] });
  const d = firstDiff(nat, got) ?? (c.want ? firstDiff(c.want, got) : null) ?? (got.returned === got.status ? null : `runBundle returned ${got.returned}, kernel.exit got ${got.status}`);
  check(!d, `${c.args.join(' ')}${c.stdin ? ' <stdin' : ''}: status ${got.status}, ${got.stdout.split('\n').length - 1} lines${d ? `\n        ${d}` : ''}`);
}

// ---- red controls
const red = (label, fn) => {
  let caught;
  try { caught = fn(); } catch (e) { caught = `refused: ${e.message.split('\n')[0]}`; }
  check(!!caught, `control: ${label}${caught ? `: ${caught}` : ' -- not caught'}`);
};
/** hello with its header edited: the same image and code. */
const edited = (edit) => {
  const nl = exe.hello.indexOf(10, HLE_MAGIC.length);
  const h = JSON.parse(new TextDecoder().decode(exe.hello.subarray(HLE_MAGIC.length, nl)));
  edit(h);
  const head = new TextEncoder().encode(`${JSON.stringify(h)}\n`), rest = exe.hello.subarray(nl + 1);
  const out = new Uint8Array(HLE_MAGIC.length + head.length + rest.length);
  out.set(exe.hello.subarray(0, HLE_MAGIC.length)); out.set(head, HLE_MAGIC.length); out.set(rest, HLE_MAGIC.length + head.length);
  return out;
};
red("header env ['stdio']: output kept in the program", () => firstDiff(CASES[0].want, runExe(edited((h) => { h.env = ['stdio']; }), { args: CASES[0].args, envp: CASES[0].envp })));
red('a runtime of another revision', () => firstDiff(CASES[0].want, runExe(exe.hello, { args: CASES[0].args, envp: CASES[0].envp, expectPrism: '0'.repeat(64) })));
red('the file one byte short', () => firstDiff(CASES[0].want, runExe(exe.hello.subarray(0, exe.hello.length - 1), { args: CASES[0].args, envp: CASES[0].envp })));

rmSync(work, { recursive: true, force: true });
console.log(bad ? `\n${bad} BAD` : `\nPRISM executables run as processes: ${CASES.length} runs equal clang's, 3 controls caught`);
process.exit(bad ? 1 : 0);
