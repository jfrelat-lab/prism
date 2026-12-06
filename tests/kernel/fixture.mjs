// fixture.mjs — what tools/gate-kernel-env.mjs and tools/gate-hle.mjs share: the directory the programs
// of tests/kernel/ run in, their native builds by this machine's clang, a native run, and the comparison.
import { writeFileSync, mkdirSync, rmSync, symlinkSync, utimesSync, lutimesSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The fixture, made afresh for every run: files, a symbolic link, directories, fixed modes and times. */
export function makeFixture(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'sub', 'deeper'), { recursive: true });
  mkdirSync(join(dir, 'empty'));
  writeFileSync(join(dir, 'a.txt'), 'hello world\nthe quick brown fox\n\tjumps  over the lazy dog\nno newline at the end');
  writeFileSync(join(dir, 'b.txt'), Array.from({ length: 300 }, (_, i) => `line ${i} ${'x'.repeat(i % 37)}\n`).join(''));
  writeFileSync(join(dir, 'nums.txt'), '1 2 3\n-4 x 10\n  7,8;9 end 100\n');
  writeFileSync(join(dir, 'sub', 'c.txt'), 'in a subdirectory\n');
  writeFileSync(join(dir, 'bin.dat'), Uint8Array.from({ length: 1000 }, (_, i) => (i * 37) & 0xff));
  symlinkSync('a.txt', join(dir, 'link'));
  for (const f of ['a.txt', 'b.txt', 'nums.txt', 'sub/c.txt', 'bin.dat']) chmodSync(join(dir, f), 0o644);
  const t = 1700000000;
  for (const f of ['a.txt', 'b.txt', 'nums.txt', 'sub/c.txt', 'bin.dat', 'sub/deeper', 'sub', 'empty', '.']) utimesSync(join(dir, f), t, t);
  lutimesSync(join(dir, 'link'), t, t);
}

/** tests/kernel/<prog>.c built by clang into `dir`: the binary's path. */
export function nativeBuild(prog, dir) {
  const bin = join(dir, prog);
  const cc = spawnSync('clang', ['-w', '-O0', '-o', bin, join(HERE, `${prog}.c`)], { encoding: 'utf8' });
  if (cc.status) throw new Error(`clang ${prog}.c: ${cc.stderr}`);
  return bin;
}

/** A native run in a fresh fixture: { stdout, stderr, status }, the streams as latin1 strings. */
export function nativeRun(bin, { args = [], stdin = '', fixture, env = {}, argv0 }) {
  makeFixture(fixture);
  const r = spawnSync(bin, args, { cwd: fixture, input: stdin, env: { PATH: process.env.PATH, ...env }, ...(argv0 ? { argv0 } : {}) });
  return { stdout: r.stdout.toString('latin1'), stderr: r.stderr.toString('latin1'), status: r.status };
}

/** The first difference between two runs, in words, or null. */
export function firstDiff(want, got) {
  for (const key of ['status', 'stderr', 'stdout']) {
    if (want[key] === got[key]) continue;
    if (key === 'status') return `status ${got.status}, native ${want.status}`;
    const a = String(want[key]).split('\n'), b = String(got[key]).split('\n');
    const i = a.findIndex((l, j) => l !== b[j]);
    return `${key} line ${i + 1}: native ${JSON.stringify(a[i])}, PRISM ${JSON.stringify(b[i] ?? '(none)')}`;
  }
  return null;
}
