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
// tests/kernel/kexec.c: fork called through a function of the program's own, inherited pipes, an exec with no fork.
//
// How this checkout's PRISM gets there: tools/mirage-image.mjs. MIRAGE's layer cache is keyed by the revision,
// not by the C source, so this program's cached builds are removed first.
//
// Red controls, each must break the agreement: the length a call writes back left at the caller's
// capacity (accept, getsockname, getsockopt: src/env/kernel.js sockOut), inet_aton taking "0x" alone, a
// child's dup2 not recorded in its table, execvp not walking PATH, getdelim's buffer not grown past
// its first size, pclose not waiting for the shell's status, fork's wrapper called as any function, a pipe's
// close-on-exec end passed on.
//
//   node --stack-size=7000 tools/gate-kernel-mirage.mjs        MIRAGE at $PRISM_MIRAGE, else ../mirage
import { readFileSync, writeFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh, put } from './oracle.mjs';
import { hubImage, mirageCopy, LAYERS } from './mirage-image.mjs';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PROGS = ['ksock', 'kfork', 'kproc', 'kexec'];
const kwc = hubImage('linux/prism-kwc');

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

const mirage = mirageCopy('mirage');
const images = Object.fromEntries(PROGS.map((PROG) => [PROG, mirage.image(`prism-${PROG}`, { ...kwc, title: `PRISM gate: ${PROG}`,
  layers: kwc.layers.map((l) => (l.prism ? { prism: `vendor/prism/tests/kernel/${PROG}.c`, to: `/usr/bin/${PROG}` } : l)) })]));

/** The program under MIRAGE, from the image: its stdout and status line. */
async function mirageRun(PROG) {
  mirage.stamp();
  if (existsSync(LAYERS)) for (const d of readdirSync(LAYERS)) { const f = join(LAYERS, d, PROG); if (existsSync(f)) rmSync(f); }
  return mirage.run(images[PROG], `${PROG}; echo "status $?"`, { seconds: 300 });
}

const firstDiff = (a, b) => {
  const x = a.split('\n'), y = b.split('\n'), i = x.findIndex((l, j) => l !== y[j]);
  return i < 0 ? (x.length === y.length ? null : `length ${y.length} lines, native ${x.length}`) : `line ${i + 1}: native ${JSON.stringify(x[i])}, MIRAGE ${JSON.stringify(y[i] ?? '(none)')}`;
};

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
  ['kfork', "a child's dup2 not recorded", KERNEL, 'child.fds[to | 0] = p; child.onExec', 'child.onExec'],
  ['kexec', "fork's wrapper called as any function", join(ROOT, 'src', 'backend', 'forkwrap.js'), 'if (c) n.fn = { ...c.fn };', ''],
  ['kexec', 'a close-on-exec descriptor passed on', KERNEL, 'return f < 0 || f & 1 ? -1 : fd; };', 'return f < 0 ? -1 : fd; };'],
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
