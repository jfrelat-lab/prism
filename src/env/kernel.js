// kernel.js — the C library of a PROCESS: files, descriptors, directories and clocks asked of a kernel.
//
// src/env/stdio.js answers every file call itself, from an in-memory store the host filled: a FILE * is a
// token, a descriptor is the same token, paths are folded to lower case. That is right for a game in a
// page and wrong for a program that is one process among others -- under MIRAGE-LINUX, or against the
// real files of the machine `prism run` runs on. This environment replaces that layer: it keeps stdio's
// formatting and scanning (format, scanFormat), and every call that reaches outside the program becomes
// an i386 Linux system call made to a KERNEL through a small synchronous interface (docs/ARCHITECTURE.md,
// "The kernel interface", which is frozen):
//
//   kernel.base, kernel.size   the call window: addresses base .. base+size-1 in the kernel's view
//   kernel.buf                 a Uint8Array of `size` bytes, this side's view of the window
//   kernel.sys(top, n, a..f)   system call n; pointer arguments are window addresses; bytes 0..top-1 of
//                              the window are the call's, copied in before the call and back after;
//                              the result is the kernel's: -errno on failure
//   kernel.exit(status)        the process ends (the runner calls it, after the C library has flushed)
//   kernel.argv, kernel.envp   the process's arguments and environment, strings
//   kernel.sigwords, signals() the caught signals due (optional: src/env/signals.js)
//
// That is MIRAGE's HLE bridge (its src/node/worker.js `bridge`) as it is, so MIRAGE's prism worker hands
// its bridge over unchanged. Nothing is shared but the window: the program's memory is its own, and
// every argument is copied in and every result out here, as glibc's wrappers know each call's buffers.
//
// What a C program sees follows glibc: errno takes Linux's numbers (PRISM's errno.h has them already);
// a FILE * is a 148-byte object in the program's memory with its descriptor at glibc's offset 56; stdout
// is line-buffered when TCGETS says it is a terminal and fully buffered otherwise, stderr unbuffered;
// the kernel's struct stat64 and linux_dirent64 are translated into PRISM's own struct stat and struct
// dirent (src/env/headers.js), whose layouts are PRISM_STAT and PRISM_DIRENT below.
import { format, vaReader, bytesOf } from '../runtime/runtime.js';
import { scanFormat, ERRNO_TEXT } from './stdio.js';
import { installSignals } from './signals.js';

/** The i386 system call numbers this library makes (arch/x86/entry/syscalls/syscall_32.tbl). */
export const SYS = Object.freeze({
  read: 3, write: 4, open: 5, close: 6, unlink: 10, chdir: 12, time: 13, lseek: 19, getpid: 20,
  link: 9, chmod: 15, fchdir: 133, umask: 60, symlink: 83, fchmod: 94, lchown32: 198, fchown32: 207, chown32: 212, utimensat: 320,
  access: 33, rename: 38, mkdir: 39, rmdir: 40, dup: 41, pipe: 42, ioctl: 54, dup2: 63, getppid: 64,
  gettimeofday: 78, readlink: 85, fsync: 118, nanosleep: 162, pread64: 180, pwrite64: 181,
  getcwd: 183, truncate64: 193, ftruncate64: 194, stat64: 195, lstat64: 196, fstat64: 197, getdents64: 220, fcntl64: 221, clock_gettime: 265,
  getuid32: 199, getgid32: 200, kill: 37, socketcall: 102, wait4: 114, _newselect: 142, poll: 168,
});
/**
 * MIRAGE's SPAWN (src/node/host.js; not a Linux call): posix_spawn in one call -- path, argv and envp
 * (NULL-ended arrays of window addresses), the directory (0: the caller's), and the child's descriptors
 * 0..n-1 as the caller's map[i] (-1: closed). The child's pid, or -errno with no child made.
 */
export const SPAWN = 0x10000;
/** fork and vfork as an environment builtin: the emitter makes the call a resume point (src/backend/emit.js). */
export const kernelBuiltins = (T) => ({
  fork: { ret: T.INT, params: [], setjmp: true, fork: true },
  vfork: { ret: T.INT, params: [], setjmp: true, fork: true },
});
/** socketcall's sub-calls (include/uapi/linux/net.h): i386 glibc reaches every socket call through it. */
export const NET = Object.freeze({
  socket: 1, bind: 2, connect: 3, listen: 4, accept: 5, getsockname: 6, getpeername: 7, socketpair: 8,
  send: 9, recv: 10, sendto: 11, recvfrom: 12, shutdown: 13, setsockopt: 14, getsockopt: 15,
});

/** struct stat64 as the i386 kernel writes it, 96 bytes (arch/x86/include/uapi/asm/stat.h). */
export const STAT64 = Object.freeze({
  bytes: 96, dev: 0, ino32: 12, mode: 16, nlink: 20, uid: 24, gid: 28, rdev: 32, size: 44, blksize: 52,
  blocks: 56, atime: 64, mtime: 72, ctime: 80, ino: 88,
});
/** struct linux_dirent64 (include/linux/dirent.h): d_ino u64, d_off s64, d_reclen u16, d_type u8, d_name. */
export const DIRENT64 = Object.freeze({ ino: 0, off: 8, reclen: 16, type: 18, name: 19 });
/*
 * PRISM's struct stat (headers.js SYS_STAT): ten 4-byte fields then three timespecs, 64 bytes; and its
 * struct dirent, d_name[256], d_type, then d_ino. Passed as options so a check can move one field and see it fail.
 */
export const PRISM_STAT = Object.freeze({
  bytes: 64, dev: 0, ino: 4, mode: 8, nlink: 12, uid: 16, gid: 20, rdev: 24, size: 28, blksize: 32,
  blocks: 36, atim: 40, mtim: 48, ctim: 56,
});
export const PRISM_DIRENT = Object.freeze({ bytes: 264, name: 0, nameMax: 255, type: 256, ino: 260 });

// Linux's open flags, ioctl requests and the errnos this file produces itself.
const O_RDONLY = 0, O_WRONLY = 1, O_RDWR = 2, O_CREAT = 0x40, O_EXCL = 0x80, O_TRUNC = 0x200,
  O_APPEND = 0x400, O_DIRECTORY = 0x10000, O_CLOEXEC = 0x80000;
const TCGETS = 0x5401, TCSETS = 0x5402, TCSETSW = 0x5403, TCSETSF = 0x5404, TIOCGWINSZ = 0x5413,
  TIOCSWINSZ = 0x5414, FIONREAD = 0x541b, FIONBIO = 0x5421;
const KERNEL_TERMIOS = 36;          // struct termios as the kernel copies it (asm-generic/termbits.h)
const EBADF = 9, ECHILD = 10, EINVAL = 22, ENOTTY = 25, ENOSYS = 38, EOVERFLOW = 75;
const SEEK_SET = 0, SEEK_CUR = 1;
const FILE_BYTES = 148, FILE_FILENO = 56;   // glibc i386's struct _IO_FILE and where it keeps _fileno
const BUFSIZ = 8192;
const FDSET_BYTES = 128;            // fd_set: FD_SETSIZE 1024 bits, glibc's and PRISM's headers.js alike

/** A kernel that answers nothing: a build installs the environment, and only a run has a kernel to give it. */
export const idleKernel = () => ({ base: 0x08100000, size: 1 << 16, buf: new Uint8Array(1 << 16), sys: () => -ENOSYS, exit() {}, argv: [], envp: [] });

export function installKernel(M, { kernel, statLayout = PRISM_STAT, direntLayout = PRISM_DIRENT } = {}) {
  if (!kernel || typeof kernel.sys !== 'function') throw new Error("env 'kernel' needs a kernel: { base, size, buf, sys, exit, argv, envp }");
  if ((M.mod.model ?? 'i386') !== 'i386') throw new Error(`env 'kernel' is i386 Linux's C library, and this program is ${M.mod.model}`);
  const K = kernel, BASE = K.base >>> 0, SIZE = K.size >>> 0, kb = K.buf;
  if (SIZE < 65536) throw new Error(`env 'kernel': a call window of ${SIZE} bytes; the interface promises at least 64 KiB`);
  // The largest piece of a read or write: the window less room for the call's other arguments.
  const CHUNK = (SIZE - 4096) & ~7;
  const dv = () => M.mod.dv;

  // ---- the window: a bump allocator, emptied after each call (as src/node/kernel.js in MIRAGE).
  let top = 0;
  const alloc = (n) => { const at = top; top = (top + n + 7) & ~7; if (top > SIZE) throw new RangeError('kernel: the system call window is full'); return BASE + at; };
  const scope = (f) => { const mark = top; try { return f(); } finally { top = mark; } };
  // Whose process this is: a file it makes must be its own (PHP's sessions check). A host without the calls: 1000.
  const id = (call) => { const r = sys(call); return r < 0 && r > -4096 ? 1000 : r; };
  M.ids = { get uid() { return id(SYS.getuid32); }, get gid() { return id(SYS.getgid32); } };
  const raw = (n, a = 0, b = 0, c = 0, d = 0, e = 0, f = 0) => K.sys(top, n, a, b, c, d, e, f) | 0;
  // A kernel that delivers signals (src/env/signals.js) has them run around every call; an older one has none.
  let sys = raw;
  const kview = (va, n) => new DataView(kb.buffer, kb.byteOffset + (va - BASE), n);
  /** The C string at `p` in the program's memory, copied into the window with its NUL. */
  const cstrIn = (p) => {
    const u8 = M.u8;
    let e = p; while (u8[e]) e++;
    const va = alloc(e - p + 1);
    kb.set(u8.subarray(p, e + 1), va - BASE);
    return va;
  };
  /** n bytes of the program's memory at p into the window, or of the window back to it. */
  const bytesIn = (p, n) => { const va = alloc(n); kb.set(M.u8.subarray(p, p + n), va - BASE); return va; };
  const bytesOut = (va, p, n) => { M.u8.set(kb.subarray(va - BASE, va - BASE + n), p); };

  const setErrno = (v) => { const e = M.mod.symbols.get('errno'); if (e) dv().setInt32(e.addr, v, true); };
  const getErrno = () => { const e = M.mod.symbols.get('errno'); return e ? dv().getInt32(e.addr, true) : 0; };
  /** A system call's result as C returns it: -1 and errno, or the value. */
  const ret = (r) => (r < 0 ? (setErrno(-r), -1) : r);
  // A variadic call's first extra: an array at a direct call, a va reader through a pointer.
  const vaFirst = (rest) => (Array.isArray(rest) ? (rest[0] ?? 0) : rest && typeof rest === 'object' ? rest.i32() : (rest | 0));

  // ---- sockets and processes
  /** socketcall(call, args): the six argument words in the window. */
  const net = (call, ...a) => scope(() => { const va = alloc(24), k = kview(va, 24); for (let i = 0; i < 6; i++) k.setUint32(i * 4, (a[i] ?? 0) >>> 0, true); return sys(SYS.socketcall, call, va); });
  /**
   * A call that writes a buffer and its length back (accept, getsockname, getpeername, getsockopt): the
   * capacity *lenp in, the kernel's length out; glibc copies no more than the capacity, and reports the
   * whole length. `extra` are the words before the buffer (getsockopt's level and option).
   */
  const sockOut = (call, fd, buf, lenp, ...extra) => scope(() => {
    const cap = buf && lenp ? dv().getUint32(lenp, true) : 0, va = cap ? alloc(cap) : 0, l = lenp ? alloc(4) : 0;
    if (l) kview(l, 4).setUint32(0, cap, true);
    const r = net(call, fd, ...extra, buf ? va : 0, l);
    if (r >= 0 && l) { const got = kview(l, 4).getUint32(0, true); if (cap) bytesOut(va, buf, Math.min(got, cap)); dv().setUint32(lenp, got, true); }
    return r;
  });
  const waitFor = (pid, status, options) => scope(() => { const va = alloc(4); const r = sys(SYS.wait4, pid, status ? va : 0, options, 0); if (r > 0 && status) bytesOut(va, status, 4); return r; });

  // ---- descriptors
  const sysRead = (fd, dst, n) => {
    let got = 0;
    while (got < n) {
      const want = Math.min(n - got, CHUNK);
      const r = scope(() => { const va = alloc(want); const r = sys(SYS.read, fd, va, want); if (r > 0) bytesOut(va, dst + got, r); return r; });
      if (r < 0) return got ? got : r;
      got += r;
      if (r < want) break;                 // what was there: a read does not wait for more
    }
    return got;
  };
  const sysWrite = (fd, src, n) => {
    let put = 0;
    while (put < n) {
      const want = Math.min(n - put, CHUNK);
      const r = scope(() => sys(SYS.write, fd, bytesIn(src + put, want), want));
      if (r < 0) return put ? put : r;
      put += r;
      if (r < want) break;
    }
    return put;
  };
  /** Bytes held in JavaScript (a stream's buffer) to a descriptor, whole. */
  const writeBytes = (fd, bytes) => {
    let put = 0;
    while (put < bytes.length) {
      const want = Math.min(bytes.length - put, CHUNK);
      const r = scope(() => { const va = alloc(want); kb.set(bytes.subarray(put, put + want), va - BASE); return sys(SYS.write, fd, va, want); });
      if (r < 0) return r;
      if (r === 0) return -EINVAL;
      put += r;
    }
    return put;
  };
  const isTty = (fd) => scope(() => sys(SYS.ioctl, fd, TCGETS, alloc(KERNEL_TERMIOS))) === 0;

  // ---- struct translations
  /** The kernel's stat64 at window address va into PRISM's struct stat at st: 0, or -EOVERFLOW as glibc's 32-bit stat. */
  const toStat = (va, st) => {
    const k = kview(va, STAT64.bytes), L = statLayout, d = dv();
    const size = k.getBigInt64(STAT64.size, true), ino = k.getBigUint64(STAT64.ino, true), blocks = k.getBigUint64(STAT64.blocks, true);
    if (size > 0x7fffffffn || ino > 0xffffffffn || blocks > 0xffffffffn) return -EOVERFLOW;
    M.u8.fill(0, st, st + L.bytes);
    d.setUint32(st + L.dev, k.getUint32(STAT64.dev, true), true);
    d.setUint32(st + L.ino, Number(ino), true);
    d.setUint32(st + L.mode, k.getUint32(STAT64.mode, true), true);
    d.setUint32(st + L.nlink, k.getUint32(STAT64.nlink, true), true);
    d.setUint32(st + L.uid, k.getUint32(STAT64.uid, true), true);
    d.setUint32(st + L.gid, k.getUint32(STAT64.gid, true), true);
    d.setUint32(st + L.rdev, k.getUint32(STAT64.rdev, true), true);
    d.setInt32(st + L.size, Number(size), true);
    d.setInt32(st + L.blksize, k.getUint32(STAT64.blksize, true), true);
    d.setInt32(st + L.blocks, Number(blocks), true);
    for (const [at, from] of [[L.atim, STAT64.atime], [L.mtim, STAT64.mtime], [L.ctim, STAT64.ctime]]) {
      d.setInt32(st + at, k.getUint32(from, true), true);
      d.setInt32(st + at + 4, k.getUint32(from + 4, true), true);
    }
    return 0;
  };
  const statCall = (n, arg, st) => scope(() => {
    const buf = alloc(STAT64.bytes);
    const r = sys(n, n === SYS.fstat64 ? arg : cstrIn(arg), buf);
    return ret(r < 0 ? r : toStat(buf, st));
  });

  // ---- streams. A FILE * is an object in the program's memory; its state lives here, by address.
  const streams = new Map();
  const piped = new Map();          // popen's streams -> the shell's pid, for pclose
  const newStream = (fd, { rd, wr, append = false, mode = null, at = 0 }) => {
    const ptr = at || M.rt.malloc(FILE_BYTES);
    if (!ptr) return 0;
    M.u8.fill(0, ptr, ptr + FILE_BYTES);
    dv().setUint32(ptr, 0xfbad0000, true);            // _flags: glibc's magic, for a program that looks
    dv().setInt32(ptr + FILE_FILENO, fd, true);
    streams.set(ptr, {
      ptr, fd, rd, wr, append, mode, size: BUFSIZ,
      wbuf: null, wlen: 0, rbuf: null, rpos: 0, rlen: 0, ungot: [], eof: false, err: false,
    });
    return ptr;
  };
  const S = (fp) => streams.get(fp >>> 0) ?? null;
  /** Buffering decided at first use, as glibc does when it allocates the buffer: a terminal is line-buffered. */
  const decide = (s) => { if (s.mode === null) s.mode = isTty(s.fd) ? 'line' : 'full'; };
  const flush = (s) => {
    if (!s || !s.wlen) return 0;
    const r = writeBytes(s.fd, s.wbuf.subarray(0, s.wlen));
    s.wlen = 0;
    if (r < 0) { s.err = true; setErrno(-r); return -1; }
    return 0;
  };
  /** Reading buffered ahead of a write or a seek: the descriptor's offset is put back where the program is. */
  const dropRead = (s) => {
    const ahead = s.rlen - s.rpos + s.ungot.length;
    s.rpos = s.rlen = 0; s.ungot.length = 0;
    if (ahead) sys(SYS.lseek, s.fd, -ahead, SEEK_CUR);   // a pipe refuses (ESPIPE); nothing to give back then
  };
  const put = (s, bytes) => {
    if (!s.wr) { s.err = true; setErrno(EBADF); return -1; }
    if (s.rlen > s.rpos || s.ungot.length) dropRead(s);
    decide(s);
    if (s.mode === 'none') {
      if (s.wlen && flush(s) < 0) return -1;
      const r = writeBytes(s.fd, bytes);
      if (r < 0) { s.err = true; setErrno(-r); return -1; }
      return bytes.length;
    }
    if (!s.wbuf || s.wbuf.length < s.size) { const b = new Uint8Array(s.size); if (s.wbuf) b.set(s.wbuf.subarray(0, s.wlen)); s.wbuf = b; }
    let i = 0;
    while (i < bytes.length) {
      const n = Math.min(bytes.length - i, s.size - s.wlen);
      s.wbuf.set(bytes.subarray(i, i + n), s.wlen);
      s.wlen += n; i += n;
      if (s.wlen === s.size && flush(s) < 0) return -1;
    }
    if (s.mode === 'line' && bytes.includes(10) && flush(s) < 0) return -1;
    return bytes.length;
  };
  /*
   * Before a stream that is line-buffered or unbuffered waits for input, every line-buffered output
   * stream is flushed (glibc's _IO_flush_all_linebuffered): a prompt printed without a newline is on
   * the terminal before the program reads the answer.
   */
  const fill = (s) => {
    if (s.wlen) flush(s);
    decide(s);
    if (s.mode !== 'full') for (const o of streams.values()) if (o.mode === 'line' && o.wlen) flush(o);
    if (!s.rbuf || s.rbuf.length < s.size) s.rbuf = new Uint8Array(s.size);
    const r = scope(() => { const va = alloc(s.size); const r = sys(SYS.read, s.fd, va, s.size); if (r > 0) s.rbuf.set(kb.subarray(va - BASE, va - BASE + r)); return r; });
    s.rpos = 0; s.rlen = Math.max(0, r);
    if (r === 0) s.eof = true;
    else if (r < 0) { s.err = true; setErrno(-r); }
    return r;
  };
  // End of file is sticky, as in glibc since 2.28 (and C11): once seen, getc answers EOF until clearerr.
  const getc = (s) => {
    if (!s) return -1;
    if (s.ungot.length) return s.ungot.pop();
    if (s.rpos < s.rlen) return s.rbuf[s.rpos++];
    if (!s.rd) { s.err = true; setErrno(EBADF); return -1; }
    if (s.eof) return -1;
    return fill(s) > 0 ? s.rbuf[s.rpos++] : -1;
  };
  const ungetc = (c, s) => {
    if ((c | 0) === -1 || !s) return -1;
    c &= 0xff;
    if (!s.ungot.length && s.rpos > 0 && s.rbuf[s.rpos - 1] === c) s.rpos--; else s.ungot.push(c);
    s.eof = false;
    return c;
  };
  const tell = (s) => {
    const r = sys(SYS.lseek, s.fd, 0, SEEK_CUR);
    if (r < 0) return ret(r);
    return r - (s.rlen - s.rpos) - s.ungot.length + s.wlen;
  };
  const seek = (s, off, whence) => {
    if (!s) { setErrno(EBADF); return -1; }
    if (flush(s) < 0) return -1;
    if (whence === SEEK_CUR) off -= s.rlen - s.rpos + s.ungot.length;
    s.rpos = s.rlen = 0; s.ungot.length = 0;
    const r = sys(SYS.lseek, s.fd, off | 0, whence);
    if (r < 0) return ret(r);
    s.eof = false;
    return 0;
  };
  const readInto = (s, dst, want) => {
    let got = 0;
    while (got < want && s.ungot.length) M.u8[dst + got++] = s.ungot.pop();
    const have = Math.min(want - got, s.rlen - s.rpos);
    if (have > 0) { M.u8.set(s.rbuf.subarray(s.rpos, s.rpos + have), dst + got); s.rpos += have; got += have; }
    if (got < want && !s.rd) { s.err = true; setErrno(EBADF); return got; }
    while (got < want && !s.eof) {
      if (want - got >= s.size) {               // a large request goes straight to the descriptor
        if (s.wlen) flush(s);
        const r = sysRead(s.fd, dst + got, want - got);
        if (r < 0) { s.err = true; setErrno(-r); break; }
        if (r === 0) { s.eof = true; break; }
        got += r;
        continue;
      }
      if (fill(s) <= 0) break;
      const n = Math.min(want - got, s.rlen);
      M.u8.set(s.rbuf.subarray(0, n), dst + got); s.rpos = n; got += n;
    }
    return got;
  };
  /** fopen's mode string as open(2)'s flags. */
  const modeFlags = (mode) => {
    const plus = mode.includes('+'), x = mode.includes('x') ? O_EXCL : 0, e = mode.includes('e') ? O_CLOEXEC : 0;
    switch (mode[0]) {
      case 'r': return { flags: (plus ? O_RDWR : O_RDONLY) | e, rd: true, wr: plus };
      case 'w': return { flags: (plus ? O_RDWR : O_WRONLY) | O_CREAT | O_TRUNC | x | e, rd: plus, wr: true };
      case 'a': return { flags: (plus ? O_RDWR : O_WRONLY) | O_CREAT | O_APPEND | x | e, rd: plus, wr: true, append: true };
      default: return null;
    }
  };
  const openPath = (namePtr, flags, mode = 0o666) => scope(() => sys(SYS.open, cstrIn(namePtr), flags, mode));

  const AT_FDCWD = -100;
  const micros = (tv) => (tv ? [0, 8].map((o) => [dv().getInt32(tv + o, true), dv().getInt32(tv + o + 4, true) * 1000]) : null);
  const setTimes = (dirfd, p, times, flags) => ret(scope(() => {
    let va = 0;
    if (times) { va = alloc(16); const k = kview(va, 16); times.forEach(([s, ns], i) => { k.setInt32(8 * i, s, true); k.setInt32(8 * i + 4, ns, true); }); }
    return sys(SYS.utimensat, dirfd, p ? cstrIn(p) : 0, va, flags);
  }));

  const stdin = newStream(0, { rd: true, wr: false });
  const stdout = newStream(1, { rd: false, wr: true });
  const stderr = newStream(2, { rd: false, wr: true, mode: 'none' });
  const out = (fp, bytes) => { const s = S(fp); if (!s) { setErrno(EBADF); return -1; } return put(s, bytes); };
  const flushAll = () => { let r = 0; for (const s of streams.values()) if (flush(s) < 0) r = -1; return r; };

  // ---- the environment, the process's own: what the kernel gave it, and nothing assumed.
  M.envTZ = () => readEnviron().get('TZ') ?? null;
  const environment = new Map();
  for (const e of K.envp ?? []) { const i = String(e).indexOf('='); if (i > 0) environment.set(e.slice(0, i), e.slice(i + 1)); }
  /*
   * `environ`, for a program built with it (the `environ` environment): the environment is then what that array holds,
   * as in glibc, whoever wrote it -- Perl's %ENV and CPython's os.environ read it, env(1) replaces it whole.
   */
  const environAt = M.mod.symbols.get('environ')?.addr ?? 0;
  const utf8Bytes = (text) => new TextEncoder().encode(text);
  const stringOf = (text) => { const b = utf8Bytes(text), p = M.rt.malloc(b.length + 1); M.u8.set(b, p); M.u8[p + b.length] = 0; return p; };
  const environList = () => { const list = []; for (let a = dv().getUint32(environAt, true); a; a += 4) { const p = dv().getUint32(a, true); if (!p) break; list.push(p); } return list; };
  const readEnviron = () => {
    if (!environAt) return environment;
    environment.clear();
    for (const p of environList()) { const e = utf8At(p), i = e.indexOf('='); if (i > 0 && !environment.has(e.slice(0, i))) environment.set(e.slice(0, i), e.slice(i + 1)); }
    return environment;
  };
  let environArray = 0;                  // the array made here, freed when the next one takes its place; the strings stay, as glibc's
  const writeEnviron = (list) => {
    const a = M.rt.malloc(4 * (list.length + 1));
    list.forEach((p, i) => dv().setUint32(a + 4 * i, p, true));
    dv().setUint32(a + 4 * list.length, 0, true);
    dv().setUint32(environAt, a, true);
    if (environArray) M.rt.free(environArray);
    environArray = a;
  };
  /** One variable set, or taken away when `value` is null, in a map read from environ just before. */
  const changeEnv = (name, value) => {
    interned.delete(name);
    if (value === null) environment.delete(name); else environment.set(name, value);
    if (environAt) {
      const list = environList(), at = list.findIndex((p) => utf8At(p).startsWith(`${name}=`));
      if (value === null) writeEnviron(list.filter((p) => !utf8At(p).startsWith(`${name}=`)));
      else if (at >= 0) dv().setUint32(dv().getUint32(environAt, true) + 4 * at, stringOf(`${name}=${value}`), true);
      else writeEnviron([...list, stringOf(`${name}=${value}`)]);
    }
    return 0;
  };
  const interned = new Map();
  // The environment is text in UTF-8, as the kernel hands argv and envp over (a byte a character would mangle it).
  const utf8At = (p) => { let e = p; while (M.u8[e]) e++; return new TextDecoder().decode(M.u8.slice(p, e)); };
  const latin1 = (s) => { const b = new Uint8Array(s.length + 1); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff; return b; };
  // ---- directories: a DIR * is a small object in the program's memory, its state here.
  const dirs = new Map();
  const DIRENT_WINDOW = 32768;

  const { mmap: anonymous, munmap: unmap } = M.rt;
  const mapped = new Map();              // the shared, writable file mappings: address -> { n: bytes of the file, at, fd }
  const writeBack = (p, { n, at, fd }) => scope(() => {
    for (let done = 0; done < n;) {
      const k = Math.min(CHUNK - 64, n - done), r = sys(SYS.pwrite64, fd, bytesIn(p + done, k), k, at + done, 0);
      if (r <= 0) return;
      done += r;
    }
  });
  const api = {
    // ---- stdio over the streams
    fopen: (namePtr, modePtr) => {
      const m = modeFlags(M.mod.cstr(modePtr));
      if (!m) { setErrno(EINVAL); return 0; }
      const fd = ret(openPath(namePtr, m.flags));
      return fd < 0 ? 0 : newStream(fd, m);
    },
    fdopen: (fd, modePtr) => {
      const m = modeFlags(M.mod.cstr(modePtr));
      if (!m) { setErrno(EINVAL); return 0; }
      if (ret(sys(SYS.fcntl64, fd, 3 /* F_GETFL */, 0)) < 0) return 0;
      return newStream(fd | 0, m);
    },
    freopen: (namePtr, modePtr, fp) => {
      const s = S(fp), m = modeFlags(M.mod.cstr(modePtr));
      if (!s || !m || !namePtr) { setErrno(namePtr ? EINVAL : ENOSYS); return 0; }
      flush(s);
      const old = s.fd;
      sys(SYS.close, old);
      let fd = ret(openPath(namePtr, m.flags));
      if (fd < 0) { streams.delete(s.ptr); return 0; }
      // the stream keeps its descriptor number, as glibc's freopen of stdout keeps 1
      if (fd !== old) { sys(SYS.dup2, fd, old); sys(SYS.close, fd); fd = old; }
      newStream(fd, { ...m, at: s.ptr, mode: s.ptr === stderr ? 'none' : null });
      return s.ptr;
    },
    fclose: (fp) => {
      const s = S(fp);
      if (!s) { setErrno(EBADF); return -1; }
      let r = flush(s);
      if (ret(sys(SYS.close, s.fd)) < 0) r = -1;
      streams.delete(s.ptr);
      if (s.ptr !== stdin && s.ptr !== stdout && s.ptr !== stderr) M.rt.free(s.ptr);
      return r;
    },
    fflush: (fp) => {
      if (!fp) return flushAll();
      const s = S(fp);
      if (!s) { setErrno(EBADF); return -1; }
      if (s.rlen > s.rpos || s.ungot.length) dropRead(s);
      return flush(s);
    },
    setvbuf: (fp, _buf, mode, size) => {
      const s = S(fp);
      const m = ['full', 'line', 'none'][mode | 0];
      if (!s || !m) return -1;
      flush(s);
      s.mode = m; s.size = (size >>> 0) || BUFSIZ; s.wbuf = null;
      return 0;
    },
    setbuf: (fp, buf) => { api.setvbuf(fp, buf, buf ? 0 : 2, BUFSIZ); },
    setlinebuf: (fp) => { api.setvbuf(fp, 0, 1, BUFSIZ); },
    fileno: (fp) => { const s = S(fp); return s ? s.fd : (setErrno(EBADF), -1); },
    feof: (fp) => (S(fp)?.eof ? 1 : 0),
    ferror: (fp) => (S(fp)?.err ? 1 : 0),
    clearerr: (fp) => { const s = S(fp); if (s) { s.eof = false; s.err = false; } },

    fwrite: (src, size, count, fp) => {
      const n = (size >>> 0) * (count >>> 0);
      if (!n) return 0;
      const r = out(fp, M.u8.slice(src, src + n));
      return r < 0 ? 0 : count >>> 0;
    },
    fread: (dst, size, count, fp) => {
      const s = S(fp), want = (size >>> 0) * (count >>> 0);
      if (!s || !want) return 0;
      return Math.floor(readInto(s, dst, want) / size);
    },
    fputc: (c, fp) => (out(fp, Uint8Array.of(c & 0xff)) < 0 ? -1 : c & 0xff),
    putc: (c, fp) => api.fputc(c, fp),
    putc_unlocked: (c, fp) => api.fputc(c, fp),
    putchar: (c) => api.fputc(c, stdout),
    fputs: (p, fp) => (out(fp, bytesOf(M.mod.cstr(p))) < 0 ? -1 : 1),
    puts: (p) => { const b = bytesOf(M.mod.cstr(p) + '\n'); return out(stdout, b) < 0 ? -1 : b.length; },
    printf: (fmt, args) => { const b = bytesOf(format(M, fmt, args ?? [])); return out(stdout, b) < 0 ? -1 : b.length; },
    vprintf: (fmt, ap) => { const b = bytesOf(format(M, fmt, vaReader(M, ap))); return out(stdout, b) < 0 ? -1 : b.length; },
    fprintf: (fp, fmt, args) => { const b = bytesOf(format(M, fmt, args ?? [])); return out(fp, b) < 0 ? -1 : b.length; },
    vfprintf: (fp, fmt, ap) => { const b = bytesOf(format(M, fmt, vaReader(M, ap))); return out(fp, b) < 0 ? -1 : b.length; },
    perror: (p) => {
      const e = getErrno(), s = p ? M.mod.cstr(p) : '';
      out(stderr, bytesOf(`${s ? `${s}: ` : ''}${ERRNO_TEXT[e] ?? `Unknown error ${e}`}\n`));
    },

    fgetc: (fp) => getc(S(fp)),
    getc: (fp) => getc(S(fp)),
    getc_unlocked: (fp) => getc(S(fp)),
    getchar: () => getc(S(stdin)),
    ungetc: (c, fp) => ungetc(c, S(fp)),
    /*
     * getdelim and getline, on the kernel's streams: the line, its delimiter kept, NUL-ended, in a
     * buffer the program can free -- grown with the program's own realloc, from 120 bytes as glibc's.
     * -1 at end of file (or an error) with nothing read. FreeCiv's server reads its console so.
     */
    getdelim: (lineptr, np, delim, fp) => {
      const s = S(fp);
      if (!s || !lineptr || !np) { setErrno(EINVAL); return -1; }
      let buf = dv().getUint32(lineptr, true), cap = buf ? dv().getUint32(np, true) : 0, len = 0;
      for (;;) {
        const c = getc(s);
        if (c < 0) break;
        if (len + 2 > cap) {
          const want = Math.max(120, cap * 2, len + 2), grown = M.rt.realloc(buf, want);
          if (!grown) { setErrno(12); return -1; }   // ENOMEM
          buf = grown; cap = want;
          dv().setUint32(lineptr, buf, true); dv().setUint32(np, cap, true);
        }
        M.u8[buf + len++] = c;
        if (c === (delim & 0xff)) break;
      }
      if (!len) return -1;
      M.u8[buf + len] = 0;
      return len;
    },
    getline: (lineptr, np, fp) => api.getdelim(lineptr, np, 10, fp),
    fgets: (dst, n, fp) => {
      const s = S(fp), limit = (n | 0) - 1;
      if (!s || limit < 0) return 0;
      let i = 0;
      while (i < limit) {
        const c = getc(s);
        if (c < 0) break;
        M.u8[dst + i++] = c;
        if (c === 10) break;
      }
      if (i === 0 && limit > 0) return 0;
      M.u8[dst + i] = 0;
      return dst;
    },
    fscanf: (fp, fmt, args) => { const s = S(fp); return scanFormat(M, () => getc(s), (c) => ungetc(c, s), fmt, args ?? []); },
    scanf: (fmt, args) => { const s = S(stdin); return scanFormat(M, () => getc(s), (c) => ungetc(c, s), fmt, args ?? []); },

    fseek: (fp, off, whence) => seek(S(fp), off | 0, whence | 0),
    fseeko: (fp, off, whence) => seek(S(fp), off | 0, whence | 0),
    ftell: (fp) => { const s = S(fp); return s ? tell(s) : (setErrno(EBADF), -1); },
    ftello: (fp) => api.ftell(fp),
    rewind: (fp) => { const s = S(fp); if (s && seek(s, 0, SEEK_SET) === 0) s.err = false; },
    // fpos_t is a long here (stdio.h)
    fgetpos: (fp, pos) => { const p = api.ftell(fp); if (p < 0) return -1; dv().setInt32(pos, p, true); return 0; },
    fsetpos: (fp, pos) => seek(S(fp), dv().getInt32(pos, true), SEEK_SET),

    tmpfile: () => {
      const pid = sys(SYS.getpid);
      for (let i = 0; i < 100; i++) {
        tmpCount++;
        const name = M.rt.malloc(64);
        M.u8.set(latin1(`/tmp/prism-tmp-${pid}-${tmpCount}`), name);
        const fd = openPath(name, O_RDWR | O_CREAT | O_EXCL, 0o600);
        if (fd >= 0) { scope(() => sys(SYS.unlink, cstrIn(name))); M.rt.free(name); return newStream(fd, { rd: true, wr: true }); }
        M.rt.free(name);
        if (fd !== -17) { setErrno(-fd); return 0; }     // anything but EEXIST
      }
      return 0;
    },
    mkstemp: (tmpl) => {
      const name = M.mod.cstr(tmpl);
      if (!/XXXXXX$/.test(name)) { setErrno(EINVAL); return -1; }
      for (let i = 0; i < 100; i++) {
        const suffix = (++tmpCount * 7919 + sys(SYS.getpid)).toString(36).padStart(6, '0').slice(-6);
        M.u8.set(latin1(suffix).subarray(0, 6), tmpl + name.length - 6);
        const fd = openPath(tmpl, O_RDWR | O_CREAT | O_EXCL, 0o600);
        if (fd !== -17) return ret(fd);
      }
      return ret(-17);
    },

    // ---- descriptors
    open: (namePtr, flags, rest) => ret(openPath(namePtr, flags | 0, (flags & O_CREAT) ? vaFirst(rest) : 0)),
    creat: (namePtr, mode) => ret(openPath(namePtr, O_WRONLY | O_CREAT | O_TRUNC, mode | 0)),
    close: (fd) => ret(sys(SYS.close, fd)),
    read: (fd, dst, n) => ret(sysRead(fd | 0, dst, n >>> 0)),
    write: (fd, src, n) => ret(sysWrite(fd | 0, src, n >>> 0)),
    lseek: (fd, off, whence) => ret(sys(SYS.lseek, fd, off | 0, whence)),
    pread: (fd, dst, n, off) => ret(scope(() => { const want = Math.min(n >>> 0, CHUNK), va = alloc(want); const r = sys(SYS.pread64, fd, va, want, off | 0, (off | 0) < 0 ? -1 : 0); if (r > 0) bytesOut(va, dst, r); return r; })),
    pwrite: (fd, src, n, off) => ret(scope(() => { const want = Math.min(n >>> 0, CHUNK); return sys(SYS.pwrite64, fd, bytesIn(src, want), want, off | 0, (off | 0) < 0 ? -1 : 0); })),
    truncate: (p, len) => ret(scope(() => sys(SYS.truncate64, cstrIn(p), len | 0, (len | 0) < 0 ? -1 : 0))),
    ftruncate: (fd, len) => ret(sys(SYS.ftruncate64, fd, len | 0, (len | 0) < 0 ? -1 : 0)),
    fsync: (fd) => ret(sys(SYS.fsync, fd)),
    fdatasync: (fd) => ret(sys(SYS.fsync, fd)),
    dup: (fd) => ret(sys(SYS.dup, fd)),
    dup2: (fd, to) => ret(sys(SYS.dup2, fd, to)),
    pipe: (fds) => ret(scope(() => { const va = alloc(8); const r = sys(SYS.pipe, va); if (r === 0) bytesOut(va, fds, 8); return r; })),
    fcntl: (fd, cmd, rest) => {
      // the integer commands go to the kernel; record locks are granted (no two processes share a file yet)
      if (((cmd | 0) >= 0 && (cmd | 0) <= 4) || (cmd | 0) === 1030) return ret(sys(SYS.fcntl64, fd, cmd, vaFirst(rest)));
      return 0;
    },
    isatty: (fd) => { const r = scope(() => sys(SYS.ioctl, fd, TCGETS, alloc(KERNEL_TERMIOS))); return r < 0 ? (setErrno(-r), 0) : 1; },
    /*
     * ioctl with the arguments it moves known, as glibc's callers know them: the terminal's settings and
     * window size, the bytes waiting, the blocking flag. Any other request cannot be marshalled without
     * knowing its argument, so it is refused as a descriptor that does not take it (ENOTTY).
     */
    ioctl: (fd, req, rest) => {
      const r0 = req >>> 0, arg = vaFirst(rest) >>> 0;
      const outN = { [TCGETS]: KERNEL_TERMIOS, [TIOCGWINSZ]: 8, [FIONREAD]: 4 }[r0];
      const inN = { [TCSETS]: KERNEL_TERMIOS, [TCSETSW]: KERNEL_TERMIOS, [TCSETSF]: KERNEL_TERMIOS, [TIOCSWINSZ]: 8, [FIONBIO]: 4 }[r0];
      if (outN) return ret(scope(() => { const va = alloc(outN); const r = sys(SYS.ioctl, fd, r0, va); if (r >= 0 && arg) bytesOut(va, arg, outN); return r; }));
      if (inN) return ret(scope(() => sys(SYS.ioctl, fd, r0, arg ? bytesIn(arg, inN) : 0)));
      setErrno(ENOTTY); return -1;
    },

    // ---- paths
    stat: (p, st) => statCall(SYS.stat64, p, st),
    lstat: (p, st) => statCall(SYS.lstat64, p, st),
    fstat: (fd, st) => statCall(SYS.fstat64, fd | 0, st),
    access: (p, how) => ret(scope(() => sys(SYS.access, cstrIn(p), how | 0))),
    unlink: (p) => ret(scope(() => sys(SYS.unlink, cstrIn(p)))),
    rmdir: (p) => ret(scope(() => sys(SYS.rmdir, cstrIn(p)))),
    mkdir: (p, mode) => ret(scope(() => sys(SYS.mkdir, cstrIn(p), mode | 0))),
    chdir: (p) => ret(scope(() => sys(SYS.chdir, cstrIn(p)))),
    link: (a, b) => ret(scope(() => sys(SYS.link, cstrIn(a), cstrIn(b)))),
    symlink: (a, b) => ret(scope(() => sys(SYS.symlink, cstrIn(a), cstrIn(b)))),
    chmod: (p, mode) => ret(scope(() => sys(SYS.chmod, cstrIn(p), mode))),
    fchmod: (fd, mode) => ret(sys(SYS.fchmod, fd, mode)),
    umask: (mode) => sys(SYS.umask, mode),
    chown: (p, uid, gid) => ret(scope(() => sys(SYS.chown32, cstrIn(p), uid, gid))),
    lchown: (p, uid, gid) => ret(scope(() => sys(SYS.lchown32, cstrIn(p), uid, gid))),
    fchown: (fd, uid, gid) => ret(sys(SYS.fchown32, fd, uid, gid)),
    // The five ways C sets a file's times, all utimensat: `times` a pair of [seconds, nanoseconds], or null for now.
    utimensat: (dirfd, p, ts, flags) => setTimes(dirfd, p, ts ? [0, 8].map((o) => [dv().getInt32(ts + o, true), dv().getInt32(ts + o + 4, true)]) : null, flags),
    futimens: (fd, ts) => api.utimensat(fd, 0, ts, 0),
    utimes: (p, tv) => setTimes(AT_FDCWD, p, micros(tv), 0),
    futimes: (fd, tv) => setTimes(fd, 0, micros(tv), 0),
    utime: (p, t) => setTimes(AT_FDCWD, p, t ? [0, 4].map((o) => [dv().getInt32(t + o, true), 0]) : null, 0),
    rename: (a, b) => ret(scope(() => sys(SYS.rename, cstrIn(a), cstrIn(b)))),
    // glibc's remove: unlink, and rmdir where that is a directory (EISDIR)
    remove: (p) => {
      const r = scope(() => sys(SYS.unlink, cstrIn(p)));
      if (r !== -21) return ret(r);
      return ret(scope(() => sys(SYS.rmdir, cstrIn(p))));
    },
    readlink: (p, buf, size) => ret(scope(() => { const n = size >>> 0, va = alloc(n || 1); const r = sys(SYS.readlink, cstrIn(p), va, n); if (r > 0) bytesOut(va, buf, r); return r; })),
    // getcwd(NULL, size) allocates, as glibc's does; the system call's answer counts the NUL
    getcwd: (buf, size) => {
      const n = (size >>> 0) || (buf ? 0 : 4096);
      if (!n) { setErrno(EINVAL); return 0; }
      return scope(() => {
        const va = alloc(n), r = sys(SYS.getcwd, va, n);
        if (r < 0) { setErrno(-r); return 0; }
        const at = buf || M.rt.malloc(n);
        bytesOut(va, at, r);
        return at;
      });
    },
    getwd: (buf) => api.getcwd(buf, 4096),

    opendir: (p) => {
      const fd = ret(openPath(p, O_RDONLY | O_DIRECTORY | O_CLOEXEC));
      if (fd < 0) return 0;
      const ptr = M.rt.malloc(8);
      dv().setInt32(ptr, fd, true);
      dirs.set(ptr, { fd, bytes: null, pos: 0, ent: M.rt.malloc(direntLayout.bytes) });
      return ptr;
    },
    readdir: (dp) => {
      const d = dirs.get(dp >>> 0);
      if (!d) { setErrno(EBADF); return 0; }
      if (!d.bytes || d.pos >= d.bytes.length) {
        const r = scope(() => { const va = alloc(DIRENT_WINDOW); const r = sys(SYS.getdents64, d.fd, va, DIRENT_WINDOW); if (r > 0) d.bytes = kb.slice(va - BASE, va - BASE + r); return r; });
        if (r < 0) { setErrno(-r); return 0; }
        if (r === 0) return 0;                       // the end, errno untouched
        d.pos = 0;
      }
      const b = d.bytes, at = d.pos, L = direntLayout;
      const reclen = b[at + DIRENT64.reclen] | (b[at + DIRENT64.reclen + 1] << 8);
      let e = at + DIRENT64.name; while (e < at + reclen && b[e]) e++;
      const name = b.subarray(at + DIRENT64.name, Math.min(e, at + DIRENT64.name + L.nameMax));
      M.u8.fill(0, d.ent, d.ent + L.bytes);
      M.u8.set(name, d.ent + L.name);
      M.u8[d.ent + L.type] = b[at + DIRENT64.type];
      if (L.ino != null) M.u8.set(b.subarray(at + DIRENT64.ino, at + DIRENT64.ino + 4), d.ent + L.ino);
      d.off = b[at + DIRENT64.off] | (b[at + DIRENT64.off + 1] << 8) | (b[at + DIRENT64.off + 2] << 16) | (b[at + DIRENT64.off + 3] << 24);
      d.pos += reclen || b.length;
      return d.ent;
    },
    rewinddir: (dp) => { const d = dirs.get(dp >>> 0); if (d) { sys(SYS.lseek, d.fd, 0, SEEK_SET); d.bytes = null; d.pos = 0; d.off = 0; } },
    // The kernel's own cookie: the d_off of the last entry read, which lseek on the directory takes back.
    telldir: (dp) => { const d = dirs.get(dp >>> 0); if (!d) { setErrno(EBADF); return -1; } return d.off ?? 0; },
    seekdir: (dp, pos) => { const d = dirs.get(dp >>> 0); if (d) { sys(SYS.lseek, d.fd, pos | 0, SEEK_SET); d.bytes = null; d.pos = 0; d.off = pos | 0; } },
    dirfd: (dp) => { const d = dirs.get(dp >>> 0); if (!d) { setErrno(EBADF); return -1; } return d.fd; },
    closedir: (dp) => {
      const d = dirs.get(dp >>> 0);
      if (!d) { setErrno(EBADF); return -1; }
      dirs.delete(dp >>> 0);
      M.rt.free(d.ent); M.rt.free(dp >>> 0);
      return ret(sys(SYS.close, d.fd));
    },
    dirfd: (dp) => { const d = dirs.get(dp >>> 0); return d ? d.fd : (setErrno(EBADF), -1); },

    // ---- clocks and the process
    time: (p) => { const t = sys(SYS.time, 0); if (p) dv().setInt32(p, t, true); return t; },
    gettimeofday: (tv) => ret(scope(() => { const va = alloc(8); const r = sys(SYS.gettimeofday, va, 0); if (r === 0 && tv) bytesOut(va, tv, 8); return r; })),
    clock_gettime: (clk, ts) => ret(scope(() => { const va = alloc(8); const r = sys(SYS.clock_gettime, clk | 0, va); if (r === 0 && ts) bytesOut(va, ts, 8); return r; })),
    nanosleep: (req, rem) => ret(scope(() => { const a = bytesIn(req, 8), b = alloc(8); const r = sys(SYS.nanosleep, a, rem ? b : 0); if (rem) bytesOut(b, rem, 8); return r; })),
    usleep: (us) => ret(scope(() => { const a = alloc(8), k = kview(a, 8); k.setInt32(0, Math.floor((us >>> 0) / 1e6), true); k.setInt32(4, ((us >>> 0) % 1e6) * 1000, true); return sys(SYS.nanosleep, a, 0); })),
    sleep: (s) => scope(() => { const a = alloc(8), k = kview(a, 8); k.setInt32(0, s >>> 0, true); k.setInt32(4, 0, true); const b = alloc(8), r = sys(SYS.nanosleep, a, b); return r < 0 ? kview(b, 8).getInt32(0, true) : 0; }),
    getpid: () => sys(SYS.getpid),
    // gettid (224) only: a process's first thread's id is its pid, and threads here do not ask the kernel
    syscall: (n) => ((n | 0) === 224 ? sys(SYS.getpid) : (setErrno(ENOSYS), -1)),
    getppid: () => sys(SYS.getppid),

    // A file mapping is a copy of the file, read here; a shared, writable one goes back at msync, munmap and exit.
    mmap: (addr, length, prot, flags, fd, off) => {
      if ((flags & 0x20) || (fd | 0) === -1) return anonymous(addr, length, prot, flags, -1, 0);
      const at = off >>> 0, n = length >>> 0;
      if (!n || at & 4095) { setErrno(EINVAL); return -1; }
      const p = anonymous(addr, n, prot, flags, -1, 0);
      if (p === -1) return -1;
      const got = scope(() => {
        const va = alloc(CHUNK - 64);
        for (let done = 0; ;) {
          const k = done < n ? sys(SYS.pread64, fd, va, Math.min(CHUNK - 64, n - done), at + done, 0) : 0;
          if (k <= 0) return k || done;
          bytesOut(va, p + done, k); done += k;
        }
      });
      if (got < 0) { unmap(p, n); return ret(got); }
      if ((flags & 1) && (prot & 2)) mapped.set(p, { n: got, at, fd: sys(SYS.fcntl64, fd, 1030, 0) });
      return p;
    },
    msync: (addr, length) => { for (const [p, m] of mapped) if (p < (addr >>> 0) + (length >>> 0) && (addr >>> 0) < p + m.n) writeBack(p, m); return 0; },
    munmap: (addr, length) => { const m = mapped.get(addr >>> 0); if (m) { writeBack(addr >>> 0, m); sys(SYS.close, m.fd); mapped.delete(addr >>> 0); } return unmap(addr, length); },
    fchdir: (fd) => ret(sys(SYS.fchdir, fd)),
    getenv: (namePtr) => {
      const name = utf8At(namePtr);
      if (environAt) { for (const p of environList()) if (utf8At(p).startsWith(`${name}=`)) return p + utf8Bytes(name).length + 1; return 0; }
      if (!environment.has(name)) return 0;
      let p = interned.get(name);
      if (p === undefined) interned.set(name, p = stringOf(environment.get(name)));
      return p;
    },
    setenv: (namePtr, valPtr, overwrite) => {
      const name = utf8At(namePtr);
      if (!name || name.includes('=')) { setErrno(EINVAL); return -1; }
      if (readEnviron().has(name) && !overwrite) return 0;
      return changeEnv(name, utf8At(valPtr));
    },
    clearenv: () => { environment.clear(); interned.clear(); if (environAt) dv().setUint32(environAt, 0, true); return 0; },
    unsetenv: (namePtr) => { readEnviron(); return changeEnv(utf8At(namePtr), null); },
    putenv: (strPtr) => {
      const kv = utf8At(strPtr), eq = kv.indexOf('=');
      readEnviron();
      return eq < 0 ? changeEnv(kv, null) : changeEnv(kv.slice(0, eq), kv.slice(eq + 1));
    },

    // ---- sockets, through socketcall: its arguments an array of six words in the window
    socket: (domain, type, proto) => ret(net(NET.socket, domain, type, proto)),
    bind: (fd, addr, len) => ret(scope(() => net(NET.bind, fd, bytesIn(addr, len >>> 0), len))),
    connect: (fd, addr, len) => ret(scope(() => net(NET.connect, fd, bytesIn(addr, len >>> 0), len))),
    listen: (fd, backlog) => ret(net(NET.listen, fd, backlog)),
    accept: (fd, addr, lenp) => ret(sockOut(NET.accept, fd, addr, lenp)),
    getsockname: (fd, addr, lenp) => ret(sockOut(NET.getsockname, fd, addr, lenp)),
    getpeername: (fd, addr, lenp) => ret(sockOut(NET.getpeername, fd, addr, lenp)),
    socketpair: (domain, type, proto, sv) => ret(scope(() => { const va = alloc(8); const r = net(NET.socketpair, domain, type, proto, va); if (r === 0) bytesOut(va, sv, 8); return r; })),
    send: (fd, buf, n, flags) => ret(scope(() => { const want = Math.min(n >>> 0, CHUNK); return net(NET.send, fd, bytesIn(buf, want), want, flags); })),
    sendto: (fd, buf, n, flags, addr, len) => ret(scope(() => { const want = Math.min(n >>> 0, CHUNK); return net(NET.sendto, fd, bytesIn(buf, want), want, flags, addr ? bytesIn(addr, len >>> 0) : 0, addr ? len : 0); })),
    recv: (fd, buf, n, flags) => ret(scope(() => { const want = Math.min(n >>> 0, CHUNK), va = alloc(want || 1); const r = net(NET.recv, fd, va, want, flags); if (r > 0) bytesOut(va, buf, r); return r; })),
    recvfrom: (fd, buf, n, flags, addr, lenp) => ret(scope(() => {
      const want = Math.min(n >>> 0, CHUNK), va = alloc(want || 1);
      const cap = addr && lenp ? dv().getUint32(lenp, true) : 0, a = cap ? alloc(cap) : 0, l = cap ? alloc(4) : 0;
      if (l) kview(l, 4).setUint32(0, cap, true);
      const r = net(NET.recvfrom, fd, va, want, flags, a, l);
      if (r > 0) bytesOut(va, buf, r);
      if (r >= 0 && l) { const got = kview(l, 4).getUint32(0, true); bytesOut(a, addr, Math.min(got, cap)); dv().setUint32(lenp, got, true); }
      return r;
    })),
    shutdown: (fd, how) => ret(net(NET.shutdown, fd, how)),
    setsockopt: (fd, level, opt, val, len) => ret(scope(() => net(NET.setsockopt, fd, level, opt, val ? bytesIn(val, len >>> 0) : 0, len))),
    getsockopt: (fd, level, opt, val, lenp) => ret(sockOut(NET.getsockopt, fd, val, lenp, level, opt)),

    // ---- waiting on descriptors: fd_set (128 bytes), struct timeval and struct pollfd are the kernel's
    select: (n, rd, wr, ex, tv) => ret(scope(() => {
      const sets = [rd, wr, ex].map((p) => (p ? bytesIn(p, FDSET_BYTES) : 0)), t = tv ? bytesIn(tv, 8) : 0;
      const r = sys(SYS._newselect, n, sets[0], sets[1], sets[2], t);
      if (r >= 0) { [rd, wr, ex].forEach((p, i) => { if (p) bytesOut(sets[i], p, FDSET_BYTES); }); if (tv) bytesOut(t, tv, 8); }
      return r;
    })),
    poll: (fds, nfds, timeout) => ret(scope(() => {
      const n = (nfds >>> 0) * 8, va = n ? bytesIn(fds, n) : 0;
      const r = sys(SYS.poll, va, nfds, timeout);
      if (r >= 0 && n) bytesOut(va, fds, n);
      return r;
    })),

    // ---- other processes
    waitpid: (pid, status, options) => ret(waitFor(pid, status, options)),
    wait: (status) => ret(waitFor(-1, status, 0)),
    kill: (pid, sig) => ret(sys(SYS.kill, pid, sig)),

    // What is not served through the kernel yet fails by name instead of answering from stdio's store.
    realpath: () => (setErrno(ENOSYS), 0),
    filelength: () => (setErrno(ENOSYS), -1),
  };
  let tmpCount = 0;

  /*
   * fork as vfork. A PRISM process is a JavaScript worker, which nothing can copy; what a program does
   * between fork and exec (FreeCiv's client starting its server: fclose, open, dup2, execvp, _exit) is
   * nearly always that, and posix_spawn exists for it. So fork's first return is the child's, 0, in this
   * same process; the calls that would change the descriptors only change the CHILD's table; an exec
   * spawns the program with that table (SPAWN) and resumes the parent at its fork with the pid. A child
   * that ends without an exec (_exit, exit) resumes the parent with -1 and the last exec's errno: the
   * fork "failed", which a parent handles. What the child writes to memory the parent sees, as vfork.
   * So does a child that returns from the function that called fork, whose frame the parent needs: Perl's
   * own `fork` operator, whose child goes on interpreting. Its fork fails with ENOSYS.
   */
  let child = null;
  const resumeParent = (val) => {
    const c = child; child = null;
    for (const fd of c.opened) sys(SYS.close, fd);
    throw { __prismJmp: c.fp, pc: c.pc, sp: c.sp, val };
  };
  const childFree = () => { let i = 0; while (child.fds[i] === undefined ? flagsOf(i) >= 0 : child.fds[i] >= 0) i++; return i; };
  // A descriptor the child has not touched is the parent's: open in the child, and past its exec unless it is close-on-exec.
  const childFd = (fd) => { const p = child.fds[fd | 0]; return p === undefined ? fd | 0 : p; };
  const flagsOf = (fd) => sys(SYS.fcntl64, fd, 1 /* F_GETFD */, 0);
  const pastExec = (fd) => { if (child?.onExec.has(fd)) return -1; const p = child?.fds[fd]; if (p !== undefined) return p; const f = flagsOf(fd); return f < 0 || f & 1 ? -1 : fd; };
  /** Strings in the window as a NULL-ended array of their addresses. */
  const strIn = (str) => { const b = new TextEncoder().encode(`${str}\0`), a = alloc(b.length); kb.set(b, a - BASE); return a; };
  const stringsIn = (list) => {
    const addrs = list.map(strIn), va = alloc(4 * (list.length + 1)), k = kview(va, 4 * (list.length + 1));
    addrs.forEach((a, i) => k.setUint32(4 * i, a, true));
    k.setUint32(4 * list.length, 0, true);
    return va;
  };
  const ptrList = (pp) => { const out = []; if (!pp) return out; for (let a; (a = dv().getUint32(pp, true)); pp += 4) out.push(utf8At(a)); return out; };
  /** SPAWN with the child's descriptor i = map[i] (-1 closed): the pid, or -errno. */
  const spawnMap = (path, argv, envp, map) => scope(() => {
    const n = map.length, m = alloc(4 * Math.max(n, 1)), k = kview(m, 4 * Math.max(n, 1));
    for (let i = 0; i < n; i++) k.setInt32(4 * i, map[i], true);
    return sys(SPAWN, strIn(path), stringsIn(argv), stringsIn(envp), 0, m, n);
  });
  const spawnOne = (path, argv, envp) => spawnMap(path, argv, envp, Array.from({ length: child ? child.fds.length : 32 }, (_, i) => pastExec(i)));
  /** exec in the child: spawn, then resume the parent; with `search`, execvp's walk of PATH. */
  const exec = (file, argv, envp, search) => {
    const dirs = search && !file.includes('/') ? (readEnviron().get('PATH') ?? '/usr/local/bin:/usr/bin:/bin').split(':').map((d) => `${d || '.'}/${file}`) : [file];
    let err = -2;
    for (const path of dirs) {
      const r = spawnOne(path, argv, envp);
      if (r > 0 && child) resumeParent(r);
      /*
       * No fork before it: the program takes this process's place. A worker cannot become another program, so this
       * one waits for it with nothing more run, and ends as it ended (a signal as a shell says it, 128 + n).
       */
      if (r > 0) {
        const status = scope(() => { const va = alloc(4); let w; do w = sys(SYS.wait4, r, va, 0, 0); while (w === -4); return w < 0 ? 0xff00 : kview(va, 4).getInt32(0, true); });
        api._exit(status & 0x7f ? 128 + (status & 0x7f) : (status >> 8) & 0xff);
      }
      err = r;
      if (r !== -2 && r !== -20 && r !== -13) break;   // ENOENT, ENOTDIR, EACCES: the next directory
    }
    if (child) child.err = -err;
    setErrno(-err); return -1;
  };
  const envList = () => [...readEnviron()].map(([k, v]) => `${k}=${v}`);
  const varList = (first, rest) => {
    const out = [first];
    if (Array.isArray(rest)) { for (const p of rest) { if (!p) break; out.push(p >>> 0); } }
    else if (rest && typeof rest === 'object') for (let p; (p = rest.i32() >>> 0);) out.push(p);
    return out.filter((p) => p).map(utf8At);
  };
  Object.assign(api, {
    __prism_fork: (fp, pc) => {
      if (child) { setErrno(11); return -1; }           // EAGAIN: one child at a time is being set up
      child = { fp, pc, sp: M.sp, fds: [0, 1, 2], opened: [], onExec: new Set(), err: ENOSYS };
      return 0;
    },
    // An exception through the frame that forked: a longjmp the child makes is another way of leaving it (Perl's die).
    __prism_fork_lost: (fp, e) => { if (!child || child.fp !== fp || e?.__prismJmp === undefined || e.__prismJmp === fp) return e; try { resumeParent((setErrno(ENOSYS), -1)); } catch (to) { return to; } },
    __prism_fork_left: (fp) => { if (child && child.fp === fp) resumeParent((setErrno(ENOSYS), -1)); },
    execvp: (f, argv) => exec(utf8At(f), ptrList(argv), envList(), true),
    execv: (f, argv) => exec(utf8At(f), ptrList(argv), envList(), false),
    execve: (f, argv, envp) => exec(utf8At(f), ptrList(argv), ptrList(envp), false),
    execl: (f, a0, rest) => exec(utf8At(f), varList(a0, rest), envList(), false),
    execle: (f, a0, rest) => {                              // the environment follows the list's NULL
      const args = [a0];
      let envp = 0;
      if (Array.isArray(rest)) { const z = rest.findIndex((p) => !p); args.push(...rest.slice(0, z)); envp = rest[z + 1] >>> 0; }
      else { for (let p; (p = rest.i32() >>> 0);) args.push(p); envp = rest.i32() >>> 0; }
      return exec(utf8At(f), args.map(utf8At), ptrList(envp), false);
    },
    execlp: (f, a0, rest) => exec(utf8At(f), varList(a0, rest), envList(), true),
    /*
     * system and popen: /bin/sh -c, spawned with the descriptors it needs and waited for -- what
     * glibc's fork+exec amounts to, without the fork. Lua's os.execute and io.popen are their callers
     * in FreeCiv. system(NULL) asks whether a shell exists: the kernel answers by running `exit 0`.
     */
    system: (cmd) => {
      const r = spawnMap('/bin/sh', ['sh', '-c', cmd ? utf8At(cmd) : 'exit 0'], envList(), [0, 1, 2]);
      if (r < 0) { if (!cmd) return 0; setErrno(-r); return 127 << 8; }  // glibc: the shell could not run
      const status = scope(() => { const va = alloc(4); const w = sys(SYS.wait4, r, va, 0, 0); return w < 0 ? w : kview(va, 4).getInt32(0, true); });
      if (status < 0) { setErrno(-status); return -1; }
      return cmd ? status : (status === 0 ? 1 : 0);
    },
    popen: (cmd, modePtr) => {
      const mode = M.mod.cstr(modePtr), reading = mode[0] === 'r';
      if (!reading && mode[0] !== 'w') { setErrno(EINVAL); return 0; }
      const ends = scope(() => { const va = alloc(8); const r = sys(SYS.pipe, va); return r < 0 ? r : [kview(va, 8).getInt32(0, true), kview(va, 8).getInt32(4, true)]; });
      if (!Array.isArray(ends)) { setErrno(-ends); return 0; }
      const [rd, wr] = ends, mine = reading ? rd : wr, theirs = reading ? wr : rd;
      const pid = spawnMap('/bin/sh', ['sh', '-c', utf8At(cmd)], envList(), reading ? [0, theirs, 2] : [theirs, 1, 2]);
      sys(SYS.close, theirs);
      if (pid < 0) { sys(SYS.close, mine); setErrno(-pid); return 0; }
      const fp = newStream(mine, { rd: reading, wr: !reading });
      piped.set(fp, pid);
      return fp;
    },
    pclose: (fp) => {
      const pid = piped.get(fp >>> 0);
      if (pid === undefined) { setErrno(ECHILD); return -1; }
      piped.delete(fp >>> 0);
      api.fclose(fp);
      const status = scope(() => { const va = alloc(4); const w = sys(SYS.wait4, pid, va, 0, 0); return w < 0 ? w : kview(va, 4).getInt32(0, true); });
      if (status < 0) { setErrno(-status); return -1; }
      return status;
    },
  });
  if (K.sigwords && K.signals) {
    const s = installSignals(M, { kernel: K, raw, scope, alloc, kview, setErrno, inChild: () => child !== null });
    sys = s.call;
    Object.assign(api, s.api);
  }
  const { fcntl } = api;
  // The descriptor calls a child makes before its exec: its own table, the parent's untouched.
  const inChild = {
    close: (fd) => { if (childFd(fd) < 0) { setErrno(EBADF); return -1; } child.fds[fd | 0] = -1; return 0; },
    fclose: (fp) => { const st = S(fp); if (st) child.fds[st.fd] = -1; return 0; },
    // the descriptor flags of the child's own table: what it dups or opens is kept past the exec, the rest is asked of the parent's
    fcntl: (fd, cmd, rest) => {
      const p = childFd(fd);
      if (p < 0) { setErrno(EBADF); return -1; }
      if (cmd === 0 || cmd === 1030) { let to = vaFirst(rest); while (child.fds[to] === undefined ? flagsOf(to) >= 0 : child.fds[to] >= 0) to++; child.fds[to] = p; if (cmd) child.onExec.add(to); return to; }
      if (cmd === 1) return child.onExec.has(fd | 0) ? 1 : child.fds[fd | 0] === undefined ? flagsOf(p) : 0;
      if (cmd === 2) { child.fds[fd | 0] = p; if (vaFirst(rest) & 1) child.onExec.add(fd | 0); else child.onExec.delete(fd | 0); return 0; }
      return fcntl(p, cmd, rest);
    },
    dup2: (fd, to) => { const p = childFd(fd); if (p < 0) { setErrno(EBADF); return -1; } child.fds[to | 0] = p; child.onExec.delete(to | 0); return to | 0; },
    dup: (fd) => { const p = childFd(fd); if (p < 0) { setErrno(EBADF); return -1; } const i = childFree(); child.fds[i] = p; return i; },
    open: (namePtr, flags, rest) => {
      const p = openPath(namePtr, flags | 0, (flags & O_CREAT) ? vaFirst(rest) : 0);
      if (p < 0) { setErrno(-p); return -1; }
      child.opened.push(p);
      const i = childFree(); child.fds[i] = p; return i;
    },
    fchmod: () => 0,
    _exit: () => resumeParent((setErrno(child.err), -1)),
    exit: () => resumeParent((setErrno(child.err), -1)),
  };
  for (const [name, f] of Object.entries(inChild)) {
    const outside = api[name] ?? M.rt[name];
    api[name] = (...a) => (child ? f(...a) : outside(...a));
  }

  Object.assign(M.rt, api);
  // Names whose builtin slot (a function pointer the program took) must be bound again to these.
  M.rtOverrides = new Set([...(M.rtOverrides ?? []), ...Object.keys(api)]);
  // Output written through the runtime's own console path lands on stdout, the stream.
  M.write = (s) => { out(stdout, bytesOf(String(s))); };
  // exit and a return from main flush every stream (src/compile.js leave()).
  // A thread's instance of this environment finds the array already there.
  if (environAt && !environList().length) writeEnviron([...environment].map(([k, v]) => stringOf(`${k}=${v}`)));
  M.flushAll = () => { flushAll(); for (const [p, m] of mapped) writeBack(p, m); };
  M.files = null;
  /*
   * WHOLE FILES for an environment written in JavaScript (sdl2.js: SDL_RWFromFile, IMG_Load), which
   * under stdio reads its in-memory store and here goes to the kernel like the program's own fopen.
   */
  M.hostFiles = {
    read: (name) => scope(() => {
      const path = strIn(name), fd = sys(SYS.open, path, 0x8000 /* O_LARGEFILE */, 0);
      if (fd < 0) return null;
      const parts = [], va = alloc(CHUNK - 64);
      let total = 0;
      for (;;) {
        const r = sys(SYS.read, fd, va, CHUNK - 64);
        if (r <= 0) break;
        parts.push(kb.slice(va - BASE, va - BASE + r)); total += r;
      }
      sys(SYS.close, fd);
      const out = new Uint8Array(total);
      let at = 0;
      for (const p of parts) { out.set(p, at); at += p.length; }
      return out;
    }),
    write: (name, bytes) => scope(() => {
      const fd = sys(SYS.open, strIn(name), 0x8000 | 0x241 /* O_WRONLY|O_CREAT|O_TRUNC */, 0o644);
      if (fd < 0) return false;
      const va = alloc(CHUNK - 64);
      let ok = true;
      for (let at = 0; at < bytes.length && ok;) {
        const n = Math.min(CHUNK - 64, bytes.length - at);
        kb.set(bytes.subarray(at, at + n), va - BASE);
        const r = sys(SYS.write, fd, va, n);
        if (r <= 0) ok = false; else at += r;
      }
      sys(SYS.close, fd);
      return ok;
    }),
  };
  for (const [name, value] of [['stdin', stdin], ['stdout', stdout], ['stderr', stderr]]) {
    const sym = M.mod.symbols.get(name);
    if (sym) M.storePtr(sym.addr, value);
  }
  return { kernel: K, streams, stdin, stdout, stderr, flushAll };
}
