// gate-kernel-mirage.mjs — the `kernel` environment's sockets, select, poll, wait, kill, fork, exec,
// getline, system and popen,
// run as processes of MIRAGE-LINUX from an OASIS image, against a native i386 Linux build.
//
// tests/kernel/ksock.c (a TCP server and client on the loopback in one process, a socketpair, lengths
// coming back smaller than their buffers, inet_aton's grammar, waitpid/wait with no child, kill) is
// built by gcc in the oracle (i386 Debian) and run there; and by this PRISM into an executable
// ("\0hle prism\n", src/hle.js) that MIRAGE-LINUX execs from an OASIS image -- BusyBox plus the program,
// MIRAGE's `prism` layer. Its stdout and status must be the native ones, byte for byte.
// tests/kernel/kfork.c starts a child as FreeCiv's client starts its server: fork, then in the child
// fclose/open/dup2/fchmod, a failing execvp and one that runs the same program as a client, which talks
// to the parent over TCP; waitpid, the child's log, then an execlp of `sh -c 'exit 7'`. PRISM's fork is
// vfork over MIRAGE's SPAWN (src/env/kernel.js): the output must still be the native fork's.
// tests/kernel/kproc.c: getline and getdelim on the kernel's streams (a line longer than the first
// buffer, none at the end, end of file), system and popen/pclose through /bin/sh both ways.
//
// MIRAGE runs the PRISM it vendors (vendor/prism), and a bundle runs only on the revision that emitted
// it; to check THIS checkout, its code (src, oasis, tools' scripts) is copied into .oracle/mirage with
// vendor/prism a link to this checkout and src/prism/revision.js stamped with this prismHash(). Nothing
// in MIRAGE's own tree is touched. Its layer cache is keyed by the revision, not by the C source: this
// program's cached builds are removed first.
//
// Red controls, each must break the agreement: the length a call writes back left at the caller's
// capacity (accept, getsockname, getsockopt: src/env/kernel.js sockOut), inet_aton taking "0x" alone, a
// child's dup2 not recorded in its table, execvp not walking PATH, getdelim's buffer not grown past
// its first size, pclose not waiting for the shell's status.
//
//   node --stack-size=7000 tools/gate-kernel-mirage.mjs        MIRAGE at $PRISM_MIRAGE, else ../mirage
import { readFileSync, writeFileSync, existsSync, rmSync, mkdirSync, symlinkSync, readdirSync, statSync, cpSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { sh, put, SCRATCH } from './oracle.mjs';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIRAGE = resolve(process.env.PRISM_MIRAGE ?? join(ROOT, '..', 'mirage'));
const COPY = join(SCRATCH, 'mirage');
const PROGS = ['ksock', 'kfork', 'kproc'];
const CACHE = join(process.env.OASIS_CACHE ?? join(homedir(), '.cache', 'oasis'), 'layers');

if (!existsSync(join(MIRAGE, 'src', 'prism', 'worker.js'))) skip(`no MIRAGE with PRISM executables at ${MIRAGE}`, 'set PRISM_MIRAGE to a MIRAGE checkout that has src/prism/worker.js');
const kwcImage = join(MIRAGE, 'oasis', 'images', 'linux', 'prism-kwc.json');
if (!existsSync(kwcImage)) skip(`MIRAGE at ${MIRAGE} has no linux/prism-kwc image to base the test image on`);

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `  ${detail}` : ''}`); };

// ---- the native runs
const native = {};
try {
  for (const PROG of PROGS) {
    put(`${PROG}.c`, readFileSync(join(ROOT, 'tests', 'kernel', `${PROG}.c`)));
    const r = sh(`cd /work && gcc -w -O0 -o ${PROG} ${PROG}.c && ./${PROG}; echo "status $?"`);
    if (r.code !== 0) throw new Error(`native build: ${r.stderr.slice(-400)}`);
    native[PROG] = r.stdout;
  }
} catch (e) { if (e?.code === 'PRISM_MISSING') skip(e.message); throw e; }

// ---- MIRAGE's code, its vendor/prism this checkout
function copyMirage() {
  rmSync(COPY, { recursive: true, force: true });
  mkdirSync(join(COPY, 'vendor'), { recursive: true });
  for (const d of ['src', 'oasis']) cpSync(join(MIRAGE, d), join(COPY, d), { recursive: true });
  cpSync(join(MIRAGE, 'package.json'), join(COPY, 'package.json'));
  // tools/: its scripts only (it also holds hundreds of MB of data)
  const walk = (rel) => {
    for (const f of readdirSync(join(MIRAGE, rel))) {
      const r = join(rel, f), st = statSync(join(MIRAGE, r));
      if (st.isDirectory()) walk(r);
      else if (/\.(m?js|json)$/.test(f) && st.size < 2 << 20) { mkdirSync(join(COPY, rel), { recursive: true }); cpSync(join(MIRAGE, r), join(COPY, r)); }
    }
  };
  walk('tools');
  symlinkSync(ROOT, join(COPY, 'vendor', 'prism'));
  for (const PROG of PROGS) {
    const m = JSON.parse(readFileSync(kwcImage, 'utf8'));
    m.title = `PRISM gate: ${PROG}`;
    m.layers = m.layers.map((l) => (l.prism ? { prism: `vendor/prism/tests/kernel/${PROG}.c`, to: `/usr/bin/${PROG}` } : l));
    writeFileSync(join(COPY, 'oasis', 'images', 'linux', `prism-${PROG}.json`), JSON.stringify(m, null, 2));
  }
}

/** The program under MIRAGE, from the image: its stdout and status line. */
async function mirageRun(PROG) {
  // prismHash() caches once per process: a child sees src/ as it is now, mutated or not
  const h = spawnSync(process.execPath, ['--input-type=module', '-e', `import {prismHash} from ${JSON.stringify(join(ROOT, 'src', 'build-cache.js'))}; console.log(prismHash())`], { encoding: 'utf8' }).stdout.trim();
  const rev = join(COPY, 'src', 'prism', 'revision.js');
  writeFileSync(rev, readFileSync(rev, 'utf8').replace(/'[0-9a-f]{64}'/, `'${h}'`));
  if (existsSync(CACHE)) for (const d of readdirSync(CACHE)) { const f = join(CACHE, d, PROG); if (existsSync(f)) rmSync(f); }
  const r = spawnSync(process.execPath, ['--stack-size=7000', join(COPY, 'tools', 'oasis.mjs'), 'run', `linux/prism-${PROG}`, '--terminal', '-c', `${PROG}; echo "status $?"`],
    { encoding: 'utf8', input: '', maxBuffer: 1 << 26, timeout: 300000, detached: true });
  // The timeout kills oasis.mjs alone; the MIRAGE run it started would go on, orphaned, at 100% of a core.
  // detached puts them in one process group, killed whole.
  try { process.kill(-r.pid, 'SIGKILL'); } catch { /* the group already ended */ }
  return { out: r.stdout, err: r.stderr, code: r.status };
}

const firstDiff = (a, b) => {
  const x = a.split('\n'), y = b.split('\n'), i = x.findIndex((l, j) => l !== y[j]);
  return i < 0 ? (x.length === y.length ? null : `length ${y.length} lines, native ${x.length}`) : `line ${i + 1}: native ${JSON.stringify(x[i])}, MIRAGE ${JSON.stringify(y[i] ?? '(none)')}`;
};

copyMirage();
for (const PROG of PROGS) {
  const green = await mirageRun(PROG);
  const d = firstDiff(native[PROG], green.out);
  report(!d && green.code === 0, `${PROG}.c on MIRAGE-LINUX from an OASIS image prints what i386 gcc's build prints (${native[PROG].split('\n').length - 1} lines)`,
    d ?? (green.code ? `oasis exit ${green.code}: ${green.err.slice(-300)}` : ''));
}

// ---- red controls: the source mutated, the program rebuilt, the run compared again
const KERNEL = join(ROOT, 'src', 'env', 'kernel.js');
const controls = [
  ['ksock', 'a written-back length left at the capacity', KERNEL,
    'if (cap) bytesOut(va, buf, Math.min(got, cap)); dv().setUint32(lenp, got, true); }', 'if (cap) bytesOut(va, buf, Math.min(got, cap)); }'],
  ['ksock', 'inet_aton taking "0x" alone', join(ROOT, 'src', 'env', 'stdio.js'), '0[xX][0-9a-fA-F]+|', '0[xX][0-9a-fA-F]*|'],
  ['kfork', "a child's dup2 not recorded", KERNEL, 'child.fds[to | 0] = p; return to | 0;', 'return to | 0;'],
  ['kfork', 'execvp not walking PATH', KERNEL, "execvp: (f, argv) => exec(utf8At(f), ptrList(argv), envList(), true)", "execvp: (f, argv) => exec(utf8At(f), ptrList(argv), envList(), false)"],
  ['kproc', "getdelim's buffer not grown past its first size", KERNEL, 'const want = Math.max(120, cap * 2, len + 2)', 'const want = Math.max(120, cap)'],
  ['kproc', "pclose not waiting for the shell's status", KERNEL, "      if (status < 0) { setErrno(-status); return -1; }\n      return status;\n    },\n  });", "      return 0;\n    },\n  });"],
];
for (const [PROG, name, file, from, to] of controls) {
  const original = readFileSync(file, 'utf8');
  if (!original.includes(from)) { report(false, `control: ${name}`, 'pattern not found'); continue; }
  try {
    writeFileSync(file, original.replace(from, to));
    const r = await mirageRun(PROG);
    const diff = firstDiff(native[PROG], r.out);
    report(!!diff, `control: ${name}`, diff ? `differs (${diff.slice(0, 90)})` : 'NOT SEEN');
  } finally { writeFileSync(file, original); }
}

console.log(bad ? `\ngate-kernel-mirage: ${bad} FAILED` : '\ngate-kernel-mirage: sockets, select, poll, wait, kill, fork, exec, getline, system and popen under MIRAGE-LINUX are i386 Linux\'s, and the controls turn red.');
process.exit(bad ? 1 : 0);
