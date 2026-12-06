// nodefs-kernel.js — a kernel for src/env/kernel.js made of node:fs: a PRISM program run as a process
// against the host's real files, with no MIRAGE. NODE ONLY.
//
// It implements the frozen kernel interface (docs/ARCHITECTURE.md, "The kernel interface") with the i386
// Linux semantics the C library expects: Linux's errno numbers (a host error is mapped by its NAME, never
// by the host's number -- macOS's ENOTEMPTY is 66, Linux's 39), Linux's open flags translated to the
// host's, struct stat64 and linux_dirent64 laid out as the i386 kernel writes them, "." and ".." listed,
// unlink of a directory EISDIR as Linux answers (macOS says EPERM). It is one process: pipe() works
// within it, and a read of an empty pipe whose writer is still open answers EAGAIN rather than waiting
// for a writer that cannot run.
//
// It is the reference the env's check runs against (tools/gate-kernel-env.mjs), and what `prism run`
// would hand a program to see the person's files (P17.2).
import * as fs from 'node:fs';
import { posix as path } from 'node:path';

const LINUX_ERRNO = {
  EPERM: 1, ENOENT: 2, ESRCH: 3, EINTR: 4, EIO: 5, ENXIO: 6, E2BIG: 7, ENOEXEC: 8, EBADF: 9, ECHILD: 10,
  EAGAIN: 11, ENOMEM: 12, EACCES: 13, EFAULT: 14, EBUSY: 16, EEXIST: 17, EXDEV: 18, ENODEV: 19, ENOTDIR: 20,
  EISDIR: 21, EINVAL: 22, ENFILE: 23, EMFILE: 24, ENOTTY: 25, ETXTBSY: 26, EFBIG: 27, ENOSPC: 28, ESPIPE: 29,
  EROFS: 30, EMLINK: 31, EPIPE: 32, ERANGE: 34, ENAMETOOLONG: 36, ENOSYS: 38, ENOTEMPTY: 39, ELOOP: 40,
  EOVERFLOW: 75, ENOTSUP: 95, EOPNOTSUPP: 95,
};
const E = LINUX_ERRNO;
// Linux's open(2) flags (asm-generic/fcntl.h, i386).
const L = { WRONLY: 1, RDWR: 2, CREAT: 0x40, EXCL: 0x80, NOCTTY: 0x100, TRUNC: 0x200, APPEND: 0x400, NONBLOCK: 0x800, DIRECTORY: 0x10000, NOFOLLOW: 0x20000 };
const DT = { fifo: 1, chr: 2, dir: 4, blk: 6, reg: 8, lnk: 10, sock: 12 };

/**
 * A kernel over node:fs. Options:
 *   cwd       the process's directory (default the host's)
 *   argv, envp  strings handed to the program
 *   stdin     bytes (Uint8Array or string) to read on fd 0, or 'inherit' for the host's stdin
 *   stdout, stderr  'capture' (default: bytes kept on the result) or 'inherit' (the host's)
 *   tty       { 0, 1, 2 }: which standard descriptors answer TCGETS as a terminal
 *   clock     seconds since the epoch, as a number (default the host's)
 *   pid, ppid, base, size, sleep (false: nanosleep returns at once)
 * The object is the interface plus what it saw: stdout/stderr bytes, status, calls (count by number).
 */
export function nodeFsKernel({
  cwd = process.cwd(), argv = ['prog'], envp = [], stdin = new Uint8Array(0), stdout = 'capture', stderr = 'capture',
  tty = {}, clock = () => Date.now() / 1000, pid = 1000, ppid = 1, base = 0x08100000, size = 1 << 20, sleep = true,
} = {}) {
  const buf = new Uint8Array(size);
  const view = new DataView(buf.buffer);
  // Paths are BYTES: kept as latin1 strings (one character a byte), handed to fs as Buffers.
  let dir = Buffer.from(fs.realpathSync(cwd), 'utf8').toString('latin1');
  const hostPath = (p) => Buffer.from(p, 'latin1');
  const resolve = (p) => path.resolve(dir, p);
  const at = (va) => {
    const o = (va >>> 0) - base;
    if (o < 0 || o >= size) throw Object.assign(new Error('EFAULT'), { code: 'EFAULT' });
    return o;
  };
  const rdStr = (va) => { const o = at(va); let e = o; while (e < size && buf[e]) e++; return Buffer.from(buf.subarray(o, e)).toString('latin1'); };
  const fail = (e) => -(E[e?.code] ?? E.EIO);

  // Open file descriptions, shared by dup'd descriptors: { kind, refs, ... }.
  const fds = new Map();
  const captured = { 1: [], 2: [] };
  const stdinBytes = typeof stdin === 'string' ? Buffer.from(stdin, 'latin1') : stdin;
  fds.set(0, stdin === 'inherit' ? { kind: 'host', hfd: 0, refs: 1, rd: true } : { kind: 'data', bytes: stdinBytes, pos: 0, refs: 1, rd: true });
  fds.set(1, stdout === 'inherit' ? { kind: 'host', hfd: 1, refs: 1, wr: true } : { kind: 'sink', chunks: captured[1], refs: 1, wr: true });
  fds.set(2, stderr === 'inherit' ? { kind: 'host', hfd: 2, refs: 1, wr: true } : { kind: 'sink', chunks: captured[2], refs: 1, wr: true });
  const ttyOf = new Map([0, 1, 2].map((n) => [fds.get(n), !!tty[n]]));
  const lowest = (from = 0) => { let n = from; while (fds.has(n)) n++; return n; };
  const fdOf = (fd) => { const f = fds.get(fd | 0); if (!f) throw Object.assign(new Error('EBADF'), { code: 'EBADF' }); return f; };
  const install = (f, from = 0) => { const n = lowest(from); fds.set(n, f); f.refs = (f.refs ?? 0) + 1; return n; };
  const release = (f) => {
    if (--f.refs > 0) return;
    if (f.kind === 'file' || f.kind === 'dir') fs.closeSync(f.hfd);
    if (f.kind === 'pipe') f.end === 'w' ? f.q.writers-- : f.q.readers--;
  };

  /** struct stat64 (i386), 96 bytes, from node's BigIntStats. */
  const putStat = (va, st) => {
    const o = at(va);
    buf.fill(0, o, o + 96);
    const sec = (ns) => Number(ns / 1000000000n), nsec = (ns) => Number(ns % 1000000000n);
    view.setBigUint64(o + 0, st.dev, true);
    view.setUint32(o + 12, Number(st.ino & 0xffffffffn), true);
    view.setUint32(o + 16, Number(st.mode), true);
    view.setUint32(o + 20, Number(st.nlink), true);
    view.setUint32(o + 24, Number(st.uid), true);
    view.setUint32(o + 28, Number(st.gid), true);
    view.setBigUint64(o + 32, st.rdev, true);
    view.setBigInt64(o + 44, st.size, true);
    view.setUint32(o + 52, Number(st.blksize), true);
    view.setBigUint64(o + 56, st.blocks, true);
    for (const [k, ns] of [[64, st.atimeNs], [72, st.mtimeNs], [80, st.ctimeNs]]) { view.setUint32(o + k, sec(ns), true); view.setUint32(o + k + 4, nsec(ns), true); }
    view.setBigUint64(o + 88, st.ino, true);
    return 0;
  };
  // A pipe or a captured stream has no inode on the host: a FIFO, as Linux's pipefs reports one.
  const fifoStat = () => ({ dev: 12n, ino: 1n, mode: 0o010600n, nlink: 1n, uid: 0n, gid: 0n, rdev: 0n, size: 0n, blksize: 4096n, blocks: 0n, atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n });
  const statOf = (f) => (f.kind === 'file' || f.kind === 'dir' ? fs.fstatSync(f.hfd, { bigint: true }) : f.kind === 'host' ? fs.fstatSync(f.hfd, { bigint: true }) : fifoStat());

  const dirEntries = (f) => {
    if (f.entries) return f.entries;
    const ino = (p) => { try { return fs.lstatSync(hostPath(p), { bigint: true }).ino; } catch { return 0n; } };
    const typeOf = (d) => (d.isDirectory() ? DT.dir : d.isFile() ? DT.reg : d.isSymbolicLink() ? DT.lnk : d.isFIFO() ? DT.fifo : d.isCharacterDevice() ? DT.chr : d.isBlockDevice() ? DT.blk : d.isSocket() ? DT.sock : 0);
    const list = [{ name: Buffer.from('.'), type: DT.dir, ino: ino(f.path) }, { name: Buffer.from('..'), type: DT.dir, ino: ino(path.dirname(f.path)) }];
    for (const d of fs.readdirSync(hostPath(f.path), { encoding: 'buffer', withFileTypes: true })) {
      list.push({ name: d.name, type: typeOf(d), ino: ino(path.join(f.path, d.name.toString('latin1'))) });
    }
    return (f.entries = list);
  };

  const SYS = {
    3(fd, va, n) {                                                       // read
      const f = fdOf(fd);
      if (f.kind === 'dir') return -E.EISDIR;
      if (!f.rd) return -E.EBADF;
      const o = at(va); n = Math.min(n, size - o);
      if (f.kind === 'data') { const r = Math.max(0, Math.min(n, f.bytes.length - f.pos)); buf.set(f.bytes.subarray(f.pos, f.pos + r), o); f.pos += r; return r; }
      if (f.kind === 'pipe') {
        if (!f.q.bytes.length) return f.q.writers > 0 ? -E.EAGAIN : 0;
        const r = Math.min(n, f.q.bytes.length); buf.set(f.q.bytes.subarray(0, r), o); f.q.bytes = f.q.bytes.slice(r); return r;
      }
      if (f.kind === 'host') return fs.readSync(f.hfd, buf, o, n, null);
      const r = fs.readSync(f.hfd, buf, o, n, f.pos); f.pos += r; return r;
    },
    4(fd, va, n) {                                                       // write
      const f = fdOf(fd);
      if (!f.wr) return -E.EBADF;
      const o = at(va); n = Math.min(n, size - o);
      const bytes = buf.slice(o, o + n);
      if (f.kind === 'sink') { f.chunks.push(bytes); return n; }
      if (f.kind === 'pipe') {
        if (f.q.readers <= 0) return -E.EPIPE;
        const b = new Uint8Array(f.q.bytes.length + n); b.set(f.q.bytes); b.set(bytes, f.q.bytes.length); f.q.bytes = b; return n;
      }
      if (f.kind === 'host') return fs.writeSync(f.hfd, bytes);
      if (f.append) f.pos = Number(fs.fstatSync(f.hfd).size);
      const r = fs.writeSync(f.hfd, bytes, 0, n, f.pos); f.pos += r; return r;
    },
    5(pva, flags, mode) {                                                // open
      const p = resolve(rdStr(pva)), acc = flags & 3;
      let st = null;
      try { st = (flags & L.NOFOLLOW ? fs.lstatSync : fs.statSync)(hostPath(p)); } catch (e) { if (e.code !== 'ENOENT') return fail(e); }
      if (st && (flags & L.CREAT) && (flags & L.EXCL)) return -E.EEXIST;
      if (!st && (flags & L.DIRECTORY)) return -E.ENOENT;
      if (st?.isDirectory()) {
        if (acc !== 0) return -E.EISDIR;
        return install({ kind: 'dir', hfd: fs.openSync(hostPath(p), fs.constants.O_RDONLY), path: p, pos: 0, rd: false, acc });
      }
      if (flags & L.DIRECTORY) return -E.ENOTDIR;
      const c = fs.constants;
      const host = (acc === 1 ? c.O_WRONLY : acc === 2 ? c.O_RDWR : c.O_RDONLY) | (flags & L.CREAT ? c.O_CREAT : 0) | (flags & L.EXCL ? c.O_EXCL : 0) |
        (flags & L.TRUNC ? c.O_TRUNC : 0) | (flags & L.NOFOLLOW ? c.O_NOFOLLOW : 0) | (flags & L.NONBLOCK ? c.O_NONBLOCK : 0);
      // O_APPEND is kept here, not given to the host: each write goes to the end as the position says (pwrite ignores O_APPEND nowhere alike)
      const hfd = fs.openSync(hostPath(p), host, mode & 0o7777);
      return install({ kind: 'file', hfd, path: p, pos: 0, rd: acc !== 1, wr: acc !== 0, append: !!(flags & L.APPEND), acc });
    },
    6(fd) { const f = fdOf(fd); fds.delete(fd | 0); release(f); return 0; },    // close
    10(pva) {                                                            // unlink
      const p = hostPath(resolve(rdStr(pva)));
      if (fs.lstatSync(p).isDirectory()) return -E.EISDIR;
      fs.unlinkSync(p); return 0;
    },
    12(pva) {                                                            // chdir
      const p = resolve(rdStr(pva));
      if (!fs.statSync(hostPath(p)).isDirectory()) return -E.ENOTDIR;
      dir = p; return 0;
    },
    13(tva) { const t = Math.floor(clock()); if (tva) view.setInt32(at(tva), t, true); return t; },   // time
    19(fd, off, whence) {                                                // lseek
      const f = fdOf(fd);
      if (f.kind === 'dir') { if (whence === 0 && off === 0) { f.pos = 0; f.entries = null; return 0; } return -E.EINVAL; }
      if (f.kind !== 'file') return -E.ESPIPE;
      const p = (whence === 0 ? 0 : whence === 1 ? f.pos : whence === 2 ? Number(fs.fstatSync(f.hfd).size) : NaN) + (off | 0);
      if (!(p >= 0)) return -E.EINVAL;
      return (f.pos = p);
    },
    20() { return pid; },                                                // getpid
    33(pva, how) { fs.accessSync(hostPath(resolve(rdStr(pva))), how & 7); return 0; },   // access
    38(ava, bva) { fs.renameSync(hostPath(resolve(rdStr(ava))), hostPath(resolve(rdStr(bva)))); return 0; },   // rename
    39(pva, mode) { fs.mkdirSync(hostPath(resolve(rdStr(pva))), { mode: mode & 0o7777 }); return 0; },   // mkdir
    40(pva) { fs.rmdirSync(hostPath(resolve(rdStr(pva)))); return 0; },   // rmdir
    41(fd) { return install(fdOf(fd)); },                                // dup
    42(va) {                                                             // pipe
      const q = { bytes: new Uint8Array(0), readers: 1, writers: 1 };
      const r = lowest(); fds.set(r, { kind: 'pipe', q, end: 'r', rd: true, refs: 1 });
      const w = lowest(); fds.set(w, { kind: 'pipe', q, end: 'w', wr: true, refs: 1 });
      view.setInt32(at(va), r, true); view.setInt32(at(va) + 4, w, true);
      return 0;
    },
    54(fd, req, va) {                                                    // ioctl
      const f = fdOf(fd), isTty = ttyOf.get(f) === true;
      switch (req >>> 0) {
        case 0x5401:                                                     // TCGETS: a terminal in canonical mode, echoing
          if (!isTty) return -E.ENOTTY;
          buf.fill(0, at(va), at(va) + 36);
          view.setUint32(at(va), 0x2d02, true); view.setUint32(at(va) + 4, 0x5, true); view.setUint32(at(va) + 8, 0xbf, true); view.setUint32(at(va) + 12, 0x8a3b, true);
          return 0;
        case 0x5402: case 0x5403: case 0x5404: return isTty ? 0 : -E.ENOTTY;
        case 0x5413:                                                     // TIOCGWINSZ: 24x80
          if (!isTty) return -E.ENOTTY;
          view.setUint16(at(va), 24, true); view.setUint16(at(va) + 2, 80, true); view.setUint32(at(va) + 4, 0, true);
          return 0;
        case 0x541b: {                                                   // FIONREAD
          const n = f.kind === 'pipe' ? f.q.bytes.length : f.kind === 'data' ? f.bytes.length - f.pos : f.kind === 'file' ? Math.max(0, Number(fs.fstatSync(f.hfd).size) - f.pos) : 0;
          view.setInt32(at(va), n, true); return 0;
        }
        case 0x5421: return 0;                                           // FIONBIO
        default: return -E.ENOTTY;
      }
    },
    63(fd, to) {                                                         // dup2
      const f = fdOf(fd);
      if ((fd | 0) === (to | 0)) return to;
      const old = fds.get(to | 0);
      if (old) { fds.delete(to | 0); release(old); }
      fds.set(to | 0, f); f.refs++;
      return to;
    },
    64() { return ppid; },                                               // getppid
    78(tva) { const t = clock(); if (tva) { view.setInt32(at(tva), Math.floor(t), true); view.setInt32(at(tva) + 4, Math.floor((t - Math.floor(t)) * 1e6), true); } return 0; },   // gettimeofday
    85(pva, va, n) {                                                     // readlink
      const b = fs.readlinkSync(hostPath(resolve(rdStr(pva))), { encoding: 'buffer' });
      const r = Math.min(b.length, n); buf.set(b.subarray(0, r), at(va)); return r;
    },
    194(fd, lo, hi) { const f = fdOf(fd); if (f.kind !== 'file' || !f.wr) return -E.EINVAL; const n = (hi | 0) * 4294967296 + (lo >>> 0); if (n < 0) return -E.EINVAL; fs.ftruncateSync(f.hfd, n); return 0; },   // ftruncate64
    118(fd) { const f = fdOf(fd); if (f.kind === 'file') fs.fsyncSync(f.hfd); return 0; },      // fsync
    162(rva) {                                                           // nanosleep
      const o = at(rva), ms = view.getInt32(o, true) * 1000 + view.getInt32(o + 4, true) / 1e6;
      if (ms < 0) return -E.EINVAL;
      if (sleep && ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      return 0;
    },
    180(fd, va, n, lo, hi) { const f = fdOf(fd); if (f.kind !== 'file') return -E.ESPIPE; if (!f.rd) return -E.EBADF; return fs.readSync(f.hfd, buf, at(va), n, (hi | 0) * 4294967296 + (lo >>> 0)); },    // pread64
    181(fd, va, n, lo, hi) { const f = fdOf(fd); if (f.kind !== 'file') return -E.ESPIPE; if (!f.wr) return -E.EBADF; return fs.writeSync(f.hfd, buf, at(va), n, (hi | 0) * 4294967296 + (lo >>> 0)); },  // pwrite64
    183(va, n) {                                                         // getcwd: its length, NUL counted
      const b = Buffer.from(`${dir}\0`, 'latin1');
      if (b.length > n) return -E.ERANGE;
      buf.set(b, at(va)); return b.length;
    },
    195(pva, va) { return putStat(va, fs.statSync(hostPath(resolve(rdStr(pva))), { bigint: true })); },    // stat64
    196(pva, va) { return putStat(va, fs.lstatSync(hostPath(resolve(rdStr(pva))), { bigint: true })); },   // lstat64
    197(fd, va) { return putStat(va, statOf(fdOf(fd))); },                                              // fstat64
    220(fd, va, count) {                                                 // getdents64
      const f = fdOf(fd);
      if (f.kind !== 'dir') return -E.ENOTDIR;
      const list = dirEntries(f), o0 = at(va);
      let o = 0;
      while (f.pos < list.length) {
        const e = list[f.pos], len = (19 + e.name.length + 1 + 7) & ~7;
        if (o + len > count) { if (o === 0) return -E.EINVAL; break; }
        buf.fill(0, o0 + o, o0 + o + len);
        view.setBigUint64(o0 + o, e.ino, true);
        view.setBigInt64(o0 + o + 8, BigInt(f.pos + 1), true);
        view.setUint16(o0 + o + 16, len, true);
        buf[o0 + o + 18] = e.type;
        buf.set(e.name, o0 + o + 19);
        o += len; f.pos++;
      }
      return o;
    },
    221(fd, cmd, arg) {                                                  // fcntl64
      const f = fdOf(fd);
      switch (cmd) {
        case 0: return install(f, arg | 0);                              // F_DUPFD
        case 1: case 2: case 4: return 0;                                // F_GETFD, F_SETFD, F_SETFL
        case 3: return (f.kind === 'file' || f.kind === 'dir' ? f.acc : f.rd && f.wr ? 2 : f.wr ? 1 : 0) | (f.append ? L.APPEND : 0);   // F_GETFL
        default: return -E.EINVAL;
      }
    },
    265(id, va) {                                                        // clock_gettime
      const t = id === 0 ? clock() : id === 1 || id === 4 ? performance.now() / 1000 : NaN;
      if (Number.isNaN(t)) return -E.EINVAL;
      view.setInt32(at(va), Math.floor(t), true); view.setInt32(at(va) + 4, Math.floor((t - Math.floor(t)) * 1e9), true);
      return 0;
    },
  };

  const k = {
    base, size, buf, argv, envp,
    calls: new Map(), status: null,
    sys(top, n, a, b, c, d, e, f) {
      k.calls.set(n, (k.calls.get(n) ?? 0) + 1);
      const h = SYS[n];
      if (!h) return -E.ENOSYS;
      try { return h(a, b, c, d, e, f) ?? 0; } catch (err) { return fail(err); }
    },
    exit(status) { k.status = status & 0xff; },
    get stdout() { return Buffer.concat(captured[1]); },
    get stderr() { return Buffer.concat(captured[2]); },
    get cwd() { return Buffer.from(dir, 'latin1').toString('utf8'); },
  };
  return k;
}
