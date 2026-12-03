// gate-posix-open.mjs — POSIX open()'s flags in PRISM's descriptor layer, against glibc's.
//
// One program walks the cases a program meets: a missing file with and without O_CREAT, O_EXCL on a
// file that exists and on one that does not, O_WRONLY|O_CREAT keeping an existing file's bytes (only
// O_TRUNC truncates), O_APPEND, O_RDWR reading and writing through one descriptor, read() on a
// write-only descriptor (EBADF, not end of file) and O_RDONLY|O_CREAT. It runs under the oracle's
// i386 gcc/glibc and under PRISM; every line must agree. Python's tempfile opens
// O_RDWR|O_CREAT|O_EXCL, writes, seeks back and reads -- this is what it needs.
//
// Control: with O_EXCL stripped from every open, the lines must NOT agree.
//
//   node tools/gate-posix-open.mjs
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { envHeaders, envBuiltins, buildEnv } from '../src/env/registry.js';
import { put, sh, del } from './oracle.mjs';

const src = `#include <stdio.h>
#include <string.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
static void seed(const char *n, const char *s) { int fd = open(n, O_WRONLY | O_CREAT | O_TRUNC, 0644); write(fd, s, strlen(s)); close(fd); }
static void show(const char *what, const char *n) {
  char b[16] = {0}; int fd = open(n, O_RDONLY); int r = fd < 0 ? -1 : (int)read(fd, b, 15);
  printf("%-28s -> %d '%s'\\n", what, r, b); if (fd >= 0) close(fd);
}
int main(void) {
  int fd, r; char b[16];
  unlink("pf_a"); unlink("pf_b"); unlink("pf_c");
  errno = 0; fd = open("pf_a", O_RDONLY); printf("missing RDONLY %d errno %d\\n", fd < 0 ? -1 : 0, errno);
  errno = 0; fd = open("pf_a", O_WRONLY); printf("missing WRONLY %d errno %d\\n", fd < 0 ? -1 : 0, errno);
  seed("pf_a", "hello");
  errno = 0; fd = open("pf_a", O_RDWR | O_CREAT | O_EXCL, 0600); printf("EXCL existing %d errno %d\\n", fd < 0 ? -1 : 0, errno);
  fd = open("pf_a", O_WRONLY | O_CREAT, 0644); write(fd, "J", 1); close(fd); show("WRONLY|CREAT keeps", "pf_a");
  fd = open("pf_a", O_WRONLY | O_TRUNC); write(fd, "ab", 2); close(fd); show("WRONLY|TRUNC", "pf_a");
  fd = open("pf_a", O_WRONLY | O_APPEND); write(fd, "cd", 2); close(fd); show("WRONLY|APPEND", "pf_a");
  fd = open("pf_a", O_RDWR); r = (int)read(fd, b, 2); write(fd, "Z", 1); close(fd); printf("RDWR read %d\\n", r); show("RDWR write after read", "pf_a");
  errno = 0; fd = open("pf_a", O_WRONLY); r = (int)read(fd, b, 2); printf("read on WRONLY %d errno %d\\n", r, errno); close(fd);
  fd = open("pf_b", O_RDWR | O_CREAT | O_EXCL, 0600); write(fd, "tmp", 3); lseek(fd, 0, SEEK_SET); memset(b, 0, sizeof b);
  r = (int)read(fd, b, 15); printf("EXCL new: write, seek, read %d '%s'\\n", r, b); close(fd);
  fd = open("pf_c", O_RDONLY | O_CREAT, 0644); printf("RDONLY|CREAT new %d\\n", fd < 0 ? -1 : 0); close(fd); show("  created empty", "pf_c");
  return 0;
}
`;

put('gate-posix-open.c', src);
const o = sh('rm -rf /tmp/gate-posix-open && mkdir /tmp/gate-posix-open && cd /tmp/gate-posix-open && gcc -o of /work/gate-posix-open.c && ./of');
del('gate-posix-open.c');
if (o.code) { console.error(o.stderr); process.exit(2); }
const want = o.stdout.trim().split('\n');

function run(mutate) {
  const p = compileProgram([{ file: 'm.c', source: src }],
    { resolve: builtinHeaderResolver(envHeaders(['stdio'])), memory: 8 << 20, extraBuiltins: envBuiltins(['stdio']) });
  buildEnv(p.M, ['stdio']);
  if (mutate) { const open = p.M.rt.open; p.M.rt.open = (n, f, ...m) => open(n, f & ~0x80, ...m); }
  const got = p.run(['x']).stdout.trim().split('\n');
  return want.filter((w, i) => w !== got[i]).map((w) => [w, got[want.indexOf(w)]]);
}

const bad = run(false);
for (const [w, g] of bad) console.log(`  want ${w}\n  got  ${g}`);
console.log(`${bad.length ? ' BAD' : '  ok'}  ${want.length - bad.length} of ${want.length} lines are glibc's`);
const caught = run(true).length;
console.log(`${caught ? '  ok' : ' BAD'}  control: with O_EXCL ignored, ${caught} lines differ`);
process.exit(bad.length || !caught ? 1 : 0);
