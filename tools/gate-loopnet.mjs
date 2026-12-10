// gate-loopnet.mjs — TCP on 127.0.0.1 between PRISM processes in one Node (src/host/loopnet.js, served
// to each process by nodefs-kernel.js; tools/hle-net.mjs runs them), against a native i386 Linux build.
//
//   node --stack-size=7000 tools/gate-loopnet.mjs
//
// THE CLAIMS
//   1. tests/kernel/ksock.c -- a TCP server and client in one process, select, poll, shutdown, a refused
//      connect, a socketpair, lengths written back, waitpid/wait with no child, kill -- run by
//      hle-net.mjs prints what i386 gcc's build prints in the oracle, byte for byte.
//   2. With the FreeCiv corpus and the two FreeCiv executables ($PRISM_FREECIV_EXES: a directory with
//      freeciv-server and freeciv-sdl2, from tools/hle.mjs build), the client started beside the server
//      connects to it: the server says "tester has connected from 127.0.0.1". Skipped without them.
// RED CONTROLS, each a mutation of src/host/nodefs-kernel.js made in place and undone: connect and listen
// exchanged in socketcall's table, select not asking the hub about sockets, a socket's read not going
// to the hub. Each must change claim 1's output.
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { sh, put } from './oracle.mjs';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const NET = join(ROOT, 'tools', 'hle-net.mjs');
let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };

let native;
try {
  put('ksock.c', readFileSync(join(ROOT, 'tests', 'kernel', 'ksock.c')));
  const r = sh('cd /work && gcc -w -O0 -o ksock ksock.c && ./ksock');
  if (r.code !== 0) throw new Error(`native: ${r.stderr.slice(-300)}`);
  native = r.stdout;
} catch (e) { if (e?.code === 'PRISM_MISSING') skip(e.message); throw e; }

const dir = mkdtempSync(join(tmpdir(), 'prism-loopnet-'));
const exe = join(dir, 'ksock');
const build = spawnSync(process.execPath, [join(ROOT, 'tools', 'hle.mjs'), 'build', join(ROOT, 'tests', 'kernel', 'ksock.c'), '-o', exe], { encoding: 'utf8' });
if (build.status !== 0) { console.log(`FAIL build: ${build.stderr.slice(-300)}`); process.exit(1); }
const run = () => spawnSync(process.execPath, [NET, `--cwd=${dir}`, '--timeout=30', '--', exe], { encoding: 'utf8', maxBuffer: 1 << 24 });
const firstDiff = (a, b) => { const x = a.split('\n'), y = b.split('\n'), i = x.findIndex((l, j) => l !== y[j]); return i < 0 ? null : `line ${i + 1}: native ${JSON.stringify(x[i])}, PRISM ${JSON.stringify(y[i] ?? '(none)')}`; };

try {
  const r = run(), d = firstDiff(native, r.stdout);
  check(!d && r.status === 0, `ksock.c under hle-net prints what i386 gcc's build prints (${native.split('\n').length - 1} lines)${d ? `: ${d}` : r.status ? `: exit ${r.status} ${r.stderr.slice(-200)}` : ''}`);

  const KERNEL = join(ROOT, 'src', 'host', 'nodefs-kernel.js');
  const MUT = [
    ['connect and listen exchanged in socketcall\'s table', '    4: (fd, backlog) => net.call(OPS.LISTEN', '    3: (fd, backlog) => net.call(OPS.LISTEN'],
    ['select not asking the hub about sockets', '    if (socks.length && net) {', '    if (false) {'],
    ["a socket's read not going to the hub", "      if (f.kind === 'sock') return sockRecv(f, va, n);\n", ''],
  ];
  const original = readFileSync(KERNEL, 'utf8');
  for (const [name, from, to] of MUT) {
    if (!original.includes(from)) { check(false, `control ${name}: the pattern is gone`); continue; }
    try {
      writeFileSync(KERNEL, original.replace(from, to));
      const m = run(), md = firstDiff(native, m.stdout);
      check(!!md || m.status !== 0, `control: ${name} -- ${md ? `differs (${md.slice(0, 80)})` : m.status ? `fails (exit ${m.status})` : 'went UNNOTICED'}`);
    } finally { writeFileSync(KERNEL, original); }
  }

  const exes = process.env.PRISM_FREECIV_EXES, corpus = join(ROOT, 'corpus', 'freeciv-2.6.11');
  if (exes && existsSync(join(exes, 'freeciv-server')) && existsSync(join(exes, 'freeciv-sdl2')) && existsSync(corpus)) {
    const home = mkdtempSync(join(tmpdir(), 'prism-fc-home-'));
    const r2 = spawnSync(process.execPath, [NET, `--cwd=${corpus}`, '--timeout=60', '--', join(exes, 'freeciv-server'), '-p', '5556', '--', '@8', join(exes, 'freeciv-sdl2'), '-a', '-n', 'tester', '-s', '127.0.0.1', '-p', '5556'],
      { encoding: 'utf8', maxBuffer: 1 << 26, env: { ...process.env, HOME: home } });
    rmSync(home, { recursive: true, force: true });
    check(/tester has connected from 127\.0\.0\.1/.test(r2.stdout + r2.stderr), 'FreeCiv: the client started beside the server connects to it');
  } else console.log('skip FreeCiv (set PRISM_FREECIV_EXES to a directory with freeciv-server and freeciv-sdl2, and have corpus/freeciv-2.6.11)');
} finally { rmSync(dir, { recursive: true, force: true }); }

console.log(bad ? `\ngate-loopnet: ${bad} FAILED` : '\ngate-loopnet: PRISM processes talk TCP on the loopback as i386 Linux programs do, and the controls turn red');
process.exit(bad ? 1 : 0);
