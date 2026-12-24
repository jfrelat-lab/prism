// nodefs-kernel.js — src/host/fs-kernel.js over node:fs: a PRISM program run as a process against the host's real files,
// with no MIRAGE. NODE ONLY.
//
// It is the reference the env's check runs against (tools/gate-kernel-env.mjs), and what `prism run`
// would hand a program to see the person's files (P17.2).
import * as fs from 'node:fs';
import { fsKernel } from './fs-kernel.js';

/** fsKernel's options, `cwd` as the host writes it (default the host's own); the captured output and cwd as Node's types. */
export function nodeFsKernel({ cwd = process.cwd(), ...options } = {}) {
  const k = fsKernel({ fs, hostPath: (p) => Buffer.from(p, 'latin1'), cwd: Buffer.from(fs.realpathSync(cwd), 'utf8').toString('latin1'),
    umask: (mode) => process.umask(mode), uid: () => process.getuid?.() ?? 1000, gid: () => process.getgid?.() ?? 1000, ...options });
  for (const name of ['stdout', 'stderr']) {
    const { get } = Object.getOwnPropertyDescriptor(k, name);
    Object.defineProperty(k, name, { get: () => Buffer.from(get()) });
  }
  const { get } = Object.getOwnPropertyDescriptor(k, 'cwd');
  return Object.defineProperty(k, 'cwd', { get: () => Buffer.from(get(), 'latin1').toString('utf8') });
}
