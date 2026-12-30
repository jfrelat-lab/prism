// qemu-dos.mjs — run DOS programs in QEMU on FreeDOS, for an x87 that rounds as a 387 does: QEMU's softfloat
// computes in 80 bits, FBSTP included. DOSBox-X's x87 and MIRAGE's default one compute in doubles, and MIRAGE's
// exact one (src/fpu-exact.js) leaves FBLD/FBSTP to its double code: a C library that makes its digits with
// FBSTP (Borland's __XCVT) prints on them digits no 387 prints.
//
//   import { qemuDos } from './qemu-dos.mjs';
//   const text = await qemuDos(dir, ['FMT0', 'FMT1'], { seconds: 900 });   // what the programs printed, in order
//
// Each program is a command line run with its output to COM1; `setup` lines run before them, `memory` is in MB.
//
// The disk is MIRAGE's FreeDOS 1.4 (examples/boot/freedos.img.gz, built from the FreeDOS project's packages by
// its tools/mkfreedos.mjs; $PRISM_FREEDOS for another), unpacked into .oracle/qemu-dos and booted with -snapshot,
// so it is never changed. `dir` is D: (QEMU's vvfat). Each program's output goes to COM1, which QEMU writes to a
// file: FreeDOS writes a tab to COM1 as spaces, so the programs should separate their fields with something else.
// The commands are typed at C:\> through QEMU's monitor once FreeDOS has had `boot` seconds to start.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const QEMU = process.env.PRISM_QEMU ?? '/opt/homebrew/bin/qemu-system-i386';
const GZ = resolve(process.env.PRISM_FREEDOS ?? join(ROOT, '..', 'mirage', 'examples', 'boot', 'freedos.img.gz'));
const WORK = join(ROOT, '.oracle', 'qemu-dos');

/** Why qemuDos cannot run here, or null. */
export function qemuDosMissing() {
  if (!existsSync(QEMU)) return `no qemu-system-i386 at ${QEMU} (PRISM_QEMU)`;
  if (!existsSync(GZ)) return `no FreeDOS disk at ${GZ} (PRISM_FREEDOS)`;
  return null;
}

export async function qemuDos(dir, programs, { seconds = 600, boot = 12, memory = 32, setup = [] } = {}) {
  const missing = qemuDosMissing();
  if (missing) throw new Error(`qemu-dos: ${missing}`);
  mkdirSync(WORK, { recursive: true });
  const img = join(WORK, 'freedos.img');
  if (!existsSync(img)) execFileSync('sh', ['-c', 'gunzip -c "$1" > "$2"', 'sh', GZ, img]);
  writeFileSync(join(dir, 'RUN.BAT'), ['@ECHO OFF', ...setup, ...programs.map((p) => `${p} > COM1`), 'ECHO RUN-DONE > COM1', ''].join('\r\n'));
  const out = join(WORK, 'serial.txt');
  rmSync(out, { force: true });
  const q = spawn('/bin/sh', ['-c', `ulimit -t ${seconds + 60}; exec "$@"`, 'sh', QEMU, '-m', String(memory),
    '-drive', `file=${img},format=raw,if=ide,index=0,snapshot=on`, '-drive', `file=fat:${dir},format=raw,if=ide,index=1,snapshot=on`,
    '-serial', `file:${out}`, '-display', 'none', '-monitor', 'stdio', '-no-reboot'], { stdio: ['pipe', 'ignore', 'ignore'] });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const KEYS = { ':': 'shift-semicolon', '\n': 'ret', ' ': 'spc', '.': 'dot', '\\': 'backslash' };
  await sleep(boot * 1000);
  for (const c of 'D:\nRUN\n') { q.stdin.write(`sendkey ${KEYS[c] ?? c.toLowerCase()}\n`); await sleep(120); }
  for (let t = 0; t < seconds; t += 3) {
    await sleep(3000);
    if (existsSync(out) && statSync(out).size && readFileSync(out, 'latin1').includes('RUN-DONE')) break;
  }
  q.stdin.write('quit\n'); await sleep(800); q.kill('SIGKILL');
  const text = existsSync(out) ? readFileSync(out, 'latin1') : '';
  if (!text.includes('RUN-DONE')) throw new Error(`qemu-dos: the programs did not finish in ${seconds} s (${text.length} bytes printed)`);
  return text.slice(0, text.lastIndexOf('RUN-DONE')).replace(/\r\n/g, '\n');
}
