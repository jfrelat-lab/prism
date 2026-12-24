// fs-kernel.js — a kernel for src/env/kernel.js over an object with node:fs's synchronous functions: node:fs itself
// (nodefs-kernel.js, a program run against the host's real files) or a file system in memory (mem-fs.js, the page's).
//
// It implements the frozen kernel interface (docs/ARCHITECTURE.md, "The kernel interface") with the i386
// Linux semantics the C library expects: Linux's errno numbers (a host error is mapped by its NAME, never
// by the host's number -- macOS's ENOTEMPTY is 66, Linux's 39), Linux's open flags translated to the
// host's, struct stat64 and linux_dirent64 laid out as the i386 kernel writes them, "." and ".." listed,
// unlink of a directory EISDIR as Linux answers (macOS says EPERM). It is one process: pipe() works
// within it, and a read of an empty pipe whose writer is still open answers EAGAIN rather than waiting
// for a writer that cannot run. Given `net` (src/host/loopnet.js netClient), it has TCP sockets on
// 127.0.0.1 shared with the other processes of that hub, and select/poll over them and its own
// descriptors.
import { OPS } from './loopnet.js';

const LINUX_ERRNO = {
  EPERM: 1, ENOENT: 2, ESRCH: 3, EINTR: 4, EIO: 5, ENXIO: 6, E2BIG: 7, ENOEXEC: 8, EBADF: 9, ECHILD: 10,
  EAGAIN: 11, ENOMEM: 12, EACCES: 13, EFAULT: 14, EBUSY: 16, EEXIST: 17, EXDEV: 18, ENODEV: 19, ENOTDIR: 20,
  EISDIR: 21, EINVAL: 22, ENFILE: 23, EMFILE: 24, ENOTTY: 25, ETXTBSY: 26, EFBIG: 27, ENOSPC: 28, ESPIPE: 29,
  EROFS: 30, EMLINK: 31, EPIPE: 32, ERANGE: 34, ENAMETOOLONG: 36, ENOSYS: 38, ENOTEMPTY: 39, ELOOP: 40,
  EOVERFLOW: 75, ENOTSOCK: 88, ENOTSUP: 95, EOPNOTSUPP: 95,
};
const E = LINUX_ERRNO;
// Linux's open(2) flags (asm-generic/fcntl.h, i386).
const L = { WRONLY: 1, RDWR: 2, CREAT: 0x40, EXCL: 0x80, NOCTTY: 0x100, TRUNC: 0x200, APPEND: 0x400, NONBLOCK: 0x800, DIRECTORY: 0x10000, NOFOLLOW: 0x20000 };
const DT = { fifo: 1, chr: 2, dir: 4, blk: 6, reg: 8, lnk: 10, sock: 12 };

/** Seconds since 1970 to the microsecond, as gettimeofday gives them: Date.now() has whole milliseconds. */
function hostSeconds() {
  let from = performance.timeOrigin;
  return () => {
    const wall = Date.now(), p = performance.now();
    if (Math.abs(from + p - wall) > 2) from = wall - p;   // the machine slept, or its clock was set
    return (from + p) / 1000;
  };
}

/** Bytes as a string of one character each, and back. */
const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const joined = (chunks) => { const b = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let at = 0; for (const c of chunks) { b.set(c, at); at += c.length; } return b; };
/** The absolute path `p` names from `dir`, "." and ".." folded, as node's path.posix.resolve gives it. */
function resolvePath(dir, p) {
  const out = [];
  for (const s of (p[0] === '/' ? p : `${dir}/${p}`).split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); }
  return `/${out.join('/')}`;
}

/**
 * A kernel over `fs`. Options:
 *   fs        node:fs's synchronous functions and constants
 *   hostPath  a path of ours (bytes, as a latin1 string) as `fs` takes it
 *   cwd       the process's directory, absolute, in the same bytes
 *   argv, envp  strings handed to the program
 *   stdin     bytes (Uint8Array or string) to read on fd 0, or 'inherit' for the host's stdin
 *   stdout, stderr  'capture' (default: bytes kept on the result), 'inherit' (the host's), or a function given each write's bytes
 *   umask, uid, gid  what those calls answer: functions
 *   tty       { 0, 1, 2 }: which standard descriptors answer TCGETS as a terminal
 *   clock     seconds since the epoch, as a number (default the host's)
 *   pid, ppid, base, size, sleep (false: nanosleep returns at once)
 *   net       a loopnet.js netClient: TCP on the loopback (without it socketcall is ENOSYS)
 *   stdin 'never' is a descriptor that is never readable (a server's console nobody types into)
 * The object is the interface plus what it saw: stdout/stderr bytes, status, calls (count by number).
 */
export function fsKernel({
  fs, hostPath = (p) => p, cwd = '/', umask = () => 0o022, uid = () => 1000, gid = () => 1000, argv = ['prog'], envp = [], stdin = new Uint8Array(0), stdout = 'capture', stderr = 'capture',
  tty = {}, clock = hostSeconds(), pid = 1000, ppid = 1, base = 0x08100000, size = 1 << 20, sleep = true,
  net = null,
} = {}) {
  const buf = new Uint8Array(size);
  const view = new DataView(buf.buffer);
  // Paths are BYTES: kept as latin1 strings (one character a byte), handed to fs by hostPath.
  let dir = cwd;
  // An empty name names nothing, where resolvePath gives the current directory.
  const resolve = (p) => { if (p === '') throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return resolvePath(dir, p); };
  const at = (va) => {
    const o = (va >>> 0) - base;
    if (o < 0 || o >= size) throw Object.assign(new Error('EFAULT'), { code: 'EFAULT' });
    return o;
  };
  const rdStr = (va) => { const o = at(va); let e = o; while (e < size && buf[e]) e++; return latin1(buf.subarray(o, e)); };
  const fail = (e) => -(E[e?.code] ?? E.EIO);

  // Open file descriptions, shared by dup'd descriptors: { kind, refs, ... }.
  const fds = new Map();
  const captured = { 1: typeof stdout === 'function' ? { push: stdout } : [], 2: typeof stderr === 'function' ? { push: stderr } : [] };
  const stdinBytes = typeof stdin === 'string' ? bytesOf(stdin) : stdin;
  fds.set(0, stdin === 'inherit' ? { kind: 'host', hfd: 0, refs: 1, rd: true } : stdin === 'never' ? { kind: 'never', refs: 1, rd: true }
    : { kind: 'data', bytes: stdinBytes, pos: 0, refs: 1, rd: true });
  fds.set(1, stdout === 'inherit' ? { kind: 'host', hfd: 1, refs: 1, wr: true } : { kind: 'sink', chunks: captured[1], refs: 1, wr: true });
  fds.set(2, stderr === 'inherit' ? { kind: 'host', hfd: 2, refs: 1, wr: true } : { kind: 'sink', chunks: captured[2], refs: 1, wr: true });
  const ttyOf = new Map([0, 1, 2].map((n) => [fds.get(n), !!tty[n]]));
  const lowest = (from = 0) => { let n = from; while (fds.has(n)) n++; return n; };
  const fdOf = (fd) => { const f = fds.get(fd | 0); if (!f) throw Object.assign(new Error('EBADF'), { code: 'EBADF' }); return f; };
  const onExec = new Set();              // the descriptors with FD_CLOEXEC
  const install = (f, from = 0) => { const n = lowest(from); onExec.delete(n); fds.set(n, f); f.refs = (f.refs ?? 0) + 1; return n; };
  const release = (f) => {
    if (--f.refs > 0) return;
    if (f.kind === 'file' || f.kind === 'dir') fs.closeSync(f.hfd);
    if (f.kind === 'pipe') f.end === 'w' ? f.q.writers-- : f.q.readers--;
    if (f.kind === 'sock') net.call(OPS.CLOSE, [f.id]);
  };

  // ---- sockets, through the hub. struct sockaddr_in: family (LE), port (BE), address (BE), 8 zeros.
  const sockOf = (fd) => { const f = fdOf(fd); if (f.kind !== 'sock') throw Object.assign(new Error('ENOTSOCK'), { code: 'ENOTSOCK' }); return f; };
  const addrIn = (va) => ({ family: view.getUint16(at(va), true), port: (buf[at(va) + 2] << 8) | buf[at(va) + 3], addr: view.getUint32(at(va) + 4, false) });
  const addrOut = (va, lenva, port, addr) => {
    if (!va || !lenva) return;
    const cap = view.getUint32(at(lenva), true), b = new Uint8Array(16), d = new DataView(b.buffer);
    d.setUint16(0, 2, true); d.setUint16(2, port, false); d.setUint32(4, addr >>> 0, false);
    buf.set(b.subarray(0, Math.min(cap, 16)), at(va));
    view.setUint32(at(lenva), 16, true);
  };
  const sockSend = (f, va, n) => net.call(OPS.SEND, [f.id], buf.slice(at(va), at(va) + Math.min(n, net.max))).r;
  const sockRecv = (f, va, n, flags = 0) => {
    const r = net.call(OPS.RECV, [f.id, Math.min(n, net.max), f.nonblock || (flags & 0x40) ? 1 : 0, flags & 2 ? 1 : 0]);
    if (r.r > 0) buf.set(r.bytes, at(va));
    return r.r;
  };
  const newSock = (id, nonblock = false) => install({ kind: 'sock', id, rd: true, wr: true, nonblock });
  // socketcall's sub-calls, by number (linux/net.h), with the six words it was given
  const SOCK = {
    1: (domain, type) => { const r = net.call(OPS.SOCKET, [domain, type]).r; return r < 0 ? r : newSock(r, !!(type & L.NONBLOCK)); },
    2: (fd, va) => { const f = sockOf(fd), a = addrIn(va); return net.call(OPS.BIND, [f.id, a.port, a.addr]).r; },
    4: (fd, backlog) => net.call(OPS.LISTEN, [sockOf(fd).id, backlog]).r,
    5: (fd, va, lenva) => {
      const f = sockOf(fd), r = net.call(OPS.ACCEPT, [f.id, f.nonblock ? 1 : 0]);
      if (r.r < 0) return r.r;
      addrOut(va, lenva, r.args[1], 0x7f000001);
      return newSock(r.r);
    },
    3: (fd, va) => { const f = sockOf(fd), a = addrIn(va); if (a.family !== 2) return -97; return net.call(OPS.CONNECT, [f.id, a.port, a.addr]).r; },
    6: (fd, va, lenva) => { const r = net.call(OPS.NAME, [sockOf(fd).id, 0]); if (r.r < 0) return r.r; addrOut(va, lenva, r.args[1], r.args[2]); return 0; },
    7: (fd, va, lenva) => { const r = net.call(OPS.NAME, [sockOf(fd).id, 1]); if (r.r < 0) return r.r; addrOut(va, lenva, r.args[1], r.args[2]); return 0; },
    8: (domain, type, proto, va) => {
      if (domain !== 1 && domain !== 2) return -97;
      const r = net.call(OPS.PAIR), a = newSock(r.args[0]), b = newSock(r.args[1]);
      view.setInt32(at(va), a, true); view.setInt32(at(va) + 4, b, true);
      return 0;
    },
    9: (fd, va, n) => sockSend(sockOf(fd), va, n),
    10: (fd, va, n, flags) => sockRecv(sockOf(fd), va, n, flags),
    11: (fd, va, n) => sockSend(sockOf(fd), va, n),
    12: (fd, va, n, flags, ava, lenva) => { const r = sockRecv(sockOf(fd), va, n, flags); if (r >= 0 && ava) SOCK[7](fd, ava, lenva); return r; },
    13: (fd, how) => net.call(OPS.SHUTDOWN, [sockOf(fd).id, how]).r,
    14: (fd) => { sockOf(fd); return 0; },                              // setsockopt: accepted, nothing to tune
    15: (fd, level, opt, va, lenva) => {                                 // getsockopt: SO_TYPE 1 (stream), the rest 0
      sockOf(fd);
      const cap = view.getUint32(at(lenva), true), v = level === 1 && opt === 3 ? 1 : 0;
      if (cap >= 4) view.setInt32(at(va), v, true);
      view.setUint32(at(lenva), 4, true);
      return 0;
    },
  };
  /** Which of `list` ({ fd, want: 1 read | 2 write }) are ready, waiting up to `ms` (-1: for ever). */
  const ready = (list, ms) => {
    const bits = list.map(({ fd, want }) => {
      const f = fds.get(fd);
      if (!f) return 1;
      if (f.kind === 'sock') return null;
      const rd = f.kind === 'never' || f.kind === 'host' ? false : f.kind === 'pipe' ? f.q.bytes.length > 0 || f.q.writers <= 0 : true;
      return (want & 1 && rd ? 1 : 0) | (want & 2 && f.kind !== 'never' ? 2 : 0);
    });
    const socks = list.map((x, i) => [x, i]).filter(([, i]) => bits[i] === null);
    const anyLocal = bits.some((b) => b);
    let sockBits = [];
    if (socks.length && net) {
      const b = new Uint8Array(8 * socks.length), d = new DataView(b.buffer);
      socks.forEach(([x], j) => { d.setInt32(8 * j, fds.get(x.fd).id, true); d.setInt32(8 * j + 4, x.want, true); });
      sockBits = [...net.call(OPS.SELECT, [anyLocal ? 0 : ms], b).bytes];
    } else if (!anyLocal && ms !== 0) {
      // nothing a socket could change: sleep out the timeout (for ever would be a hang; a minute stands for it)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms < 0 ? 60000 : ms);
    }
    socks.forEach(([, i], j) => { bits[i] = sockBits[j] ?? 0; });
    return bits;
  };

  /** struct stat64 (i386), 96 bytes, from node's BigIntStats. */
  const putStat = (va, st) => {
    const o = at(va);
    buf.fill(0, o, o + 96);
    const sec = (ns) => Number(ns / 1000000000n), nsec = (ns) => Number(ns % 1000000000n);
    view.setBigUint64(o + 0, st.dev, true);
    // A 64-bit inode folded into 32: an i386 program's stat fails with EOVERFLOW past them, and macOS has such (/tmp).
    const ino = st.ino > 0xffffffffn ? (st.ino ^ (st.ino >> 32n)) & 0xffffffffn : st.ino;
    view.setUint32(o + 12, Number(ino), true);
    view.setUint32(o + 16, Number(st.mode), true);
    view.setUint32(o + 20, Number(st.nlink), true);
    view.setUint32(o + 24, Number(st.uid), true);
    view.setUint32(o + 28, Number(st.gid), true);
    view.setBigUint64(o + 32, st.rdev, true);
    view.setBigInt64(o + 44, st.size, true);
    view.setUint32(o + 52, Number(st.blksize), true);
    view.setBigUint64(o + 56, st.blocks, true);
    for (const [k, ns] of [[64, st.atimeNs], [72, st.mtimeNs], [80, st.ctimeNs]]) { view.setUint32(o + k, sec(ns), true); view.setUint32(o + k + 4, nsec(ns), true); }
    view.setBigUint64(o + 88, ino, true);
    return 0;
  };
  // A pipe or a captured stream has no inode on the host: a FIFO, as Linux's pipefs reports one.
  const fifoStat = () => ({ dev: 12n, ino: 1n, mode: 0o010600n, nlink: 1n, uid: 0n, gid: 0n, rdev: 0n, size: 0n, blksize: 4096n, blocks: 0n, atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n });
  const statOf = (f) => (f.kind === 'file' || f.kind === 'dir' ? fs.fstatSync(f.hfd, { bigint: true }) : f.kind === 'host' ? fs.fstatSync(f.hfd, { bigint: true }) : fifoStat());

  const dirEntries = (f) => {
    if (f.entries) return f.entries;
    const ino = (p) => { try { return fs.inoSync ? BigInt(fs.inoSync(hostPath(p))) : fs.lstatSync(hostPath(p), { bigint: true }).ino; } catch { return 0n; } };
    const typeOf = (d) => (d.isDirectory() ? DT.dir : d.isFile() ? DT.reg : d.isSymbolicLink() ? DT.lnk : d.isFIFO() ? DT.fifo : d.isCharacterDevice() ? DT.chr : d.isBlockDevice() ? DT.blk : d.isSocket() ? DT.sock : 0);
    const list = [{ name: bytesOf('.'), type: DT.dir, ino: ino(f.path) }, { name: bytesOf('..'), type: DT.dir, ino: ino(resolvePath(f.path, '..')) }];
    for (const d of fs.readdirSync(hostPath(f.path), { encoding: 'buffer', withFileTypes: true })) {
      list.push({ name: d.name, type: typeOf(d), ino: ino(resolvePath(f.path, latin1(d.name))) });
    }
    return (f.entries = list);
  };

  const SYS = {
    3(fd, va, n) {                                                       // read
      const f = fdOf(fd);
      if (f.kind === 'dir') return -E.EISDIR;
      if (!f.rd) return -E.EBADF;
      if (f.kind === 'sock') return sockRecv(f, va, n);
      if (f.kind === 'never') return -E.EAGAIN;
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
      if (f.kind === 'sock') return sockSend(f, va, n);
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
    133(fd) { const f = fdOf(fd); if (f.kind !== 'dir') return -E.ENOTDIR; dir = f.path; return 0; },   // fchdir
    13(tva) { const t = Math.floor(clock()); if (tva) view.setInt32(at(tva), t, true); return t; },   // time
    19(fd, off, whence) {                                                // lseek
      const f = fdOf(fd);
      if (f.kind === 'dir') { if (whence !== 0 || off < 0) return -E.EINVAL; f.pos = off; if (!off) f.entries = null; return off; }
      if (f.kind !== 'file') return -E.ESPIPE;
      const p = (whence === 0 ? 0 : whence === 1 ? f.pos : whence === 2 ? Number(fs.fstatSync(f.hfd).size) : NaN) + (off | 0);
      if (!(p >= 0)) return -E.EINVAL;
      return (f.pos = p);
    },
    199() { return uid(); },                        // getuid32
    200() { return gid(); },                        // getgid32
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
          const n = f.kind === 'sock' ? net.call(OPS.AVAIL, [f.id]).r : f.kind === 'pipe' ? f.q.bytes.length : f.kind === 'data' ? f.bytes.length - f.pos : f.kind === 'file' ? Math.max(0, Number(fs.fstatSync(f.hfd).size) - f.pos) : 0;
          view.setInt32(at(va), n, true); return 0;
        }
        case 0x5421: if (f.kind === 'sock') f.nonblock = view.getInt32(at(va), true) !== 0; return 0;   // FIONBIO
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
    78(tva) { const t = clock(); if (tva) { const us = Math.floor(t * 1e6), s = Math.floor(us / 1e6); view.setInt32(at(tva), s, true); view.setInt32(at(tva) + 4, us - s * 1e6, true); } return 0; },   // gettimeofday
    85(pva, va, n) {                                                     // readlink
      const b = fs.readlinkSync(hostPath(resolve(rdStr(pva))), { encoding: 'buffer' });
      const r = Math.min(b.length, n); buf.set(b.subarray(0, r), at(va)); return r;
    },
    193(p, lo, hi) { const n = (hi | 0) * 4294967296 + (lo >>> 0); return n < 0 ? -E.EINVAL : (fs.truncateSync(hostPath(resolve(rdStr(p))), n), 0); },
    194(fd, lo, hi) { const f = fdOf(fd); if (f.kind !== 'file' || !f.wr) return -E.EINVAL; const n = (hi | 0) * 4294967296 + (lo >>> 0); if (n < 0) return -E.EINVAL; fs.ftruncateSync(f.hfd, n); return 0; },   // ftruncate64
    9(ava, bva) { fs.linkSync(hostPath(resolve(rdStr(ava))), hostPath(resolve(rdStr(bva)))); return 0; },
    83(ava, bva) { fs.symlinkSync(rdStr(ava), hostPath(resolve(rdStr(bva)))); return 0; },
    15(pva, mode) { fs.chmodSync(hostPath(resolve(rdStr(pva))), mode & 0o7777); return 0; },
    94(fd, mode) { fs.fchmodSync(fdOf(fd).hfd, mode & 0o7777); return 0; },
    60(mode) { return umask(mode & 0o777); },
    212(pva, uid, gid) { fs.chownSync(hostPath(resolve(rdStr(pva))), uid, gid); return 0; },      // -1 leaves one as it is, as here
    198(pva, uid, gid) { fs.lchownSync(hostPath(resolve(rdStr(pva))), uid, gid); return 0; },
    207(fd, uid, gid) { fs.fchownSync(fdOf(fd).hfd, uid, gid); return 0; },
    320(dirfd, pva, tva, flags) {                                        // utimensat: from the caller's directory, or (no path) a descriptor
      const now = clock(), f = pva ? null : fdOf(dirfd).hfd;
      const p = pva ? hostPath(resolve(rdStr(pva))) : null, st = pva ? fs.statSync(p) : fs.fstatSync(f);
      const time = (o, was) => { if (!tva) return now; const s = view.getInt32(at(tva) + o, true), ns = view.getInt32(at(tva) + o + 4, true);
        return ns === 0x3fffffff ? now : ns === 0x3ffffffe ? was / 1000 : s + ns / 1e9; };                   // UTIME_NOW, UTIME_OMIT
      const a = time(0, st.atimeMs), m = time(8, st.mtimeMs);
      if (!pva) fs.futimesSync(f, a, m); else if (flags & 0x100) fs.lutimesSync(p, a, m); else fs.utimesSync(p, a, m);
      return 0;
    },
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
      const b = bytesOf(`${dir}\0`);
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
        case 0: { const n = install(f, arg | 0); onExec.delete(n); return n; }                 // F_DUPFD
        case 1030: { const n = install(f, arg | 0); onExec.add(n); return n; }                 // F_DUPFD_CLOEXEC
        case 1: return onExec.has(fd | 0) ? 1 : 0;                       // F_GETFD
        case 2: if (arg & 1) onExec.add(fd | 0); else onExec.delete(fd | 0); return 0;         // F_SETFD
        case 4: if (f.kind === 'sock') f.nonblock = !!(arg & L.NONBLOCK); return 0;   // F_SETFL: O_NONBLOCK on a socket
        case 3: return (f.kind === 'file' || f.kind === 'dir' ? f.acc : f.rd && f.wr ? 2 : f.wr ? 1 : 0) | (f.append ? L.APPEND : 0) | (f.nonblock ? L.NONBLOCK : 0);   // F_GETFL
        default: return -E.EINVAL;
      }
    },
    // One process with no children: wait4 has none to wait for, kill reaches only itself.
    114() { return -E.ECHILD; },                                         // wait4
    37(p, sig) { return (p | 0) === pid || (p | 0) === 0 ? (sig ? -E.ENOSYS : 0) : -E.ESRCH; },   // kill
    102(call, va) {                                                      // socketcall
      if (!net) return -E.ENOSYS;
      const h = SOCK[call];
      if (!h) return -E.EINVAL;
      return h(...[0, 1, 2, 3, 4, 5].map((i) => view.getInt32(at(va) + 4 * i, true)));
    },
    142(n, rva, wva, eva, tva) {                                         // _newselect
      const list = [];
      for (let fd = 0; fd < Math.min(n, 1024); fd++) {
        const want = (rva && buf[at(rva) + (fd >> 3)] & (1 << (fd & 7)) ? 1 : 0) | (wva && buf[at(wva) + (fd >> 3)] & (1 << (fd & 7)) ? 2 : 0);
        if (want) list.push({ fd, want });
      }
      const ms = tva ? view.getInt32(at(tva), true) * 1000 + Math.floor(view.getInt32(at(tva) + 4, true) / 1000) : -1;
      const bits = ready(list, ms);
      for (const va of [rva, wva, eva]) if (va) buf.fill(0, at(va), at(va) + 128);
      let count = 0;
      list.forEach(({ fd }, i) => {
        if (bits[i] & 1 && rva) { buf[at(rva) + (fd >> 3)] |= 1 << (fd & 7); count++; }
        if (bits[i] & 2 && wva) { buf[at(wva) + (fd >> 3)] |= 1 << (fd & 7); count++; }
      });
      return count;
    },
    168(va, nfds, timeout) {                                             // poll: POLLIN 1, POLLOUT 4, POLLNVAL 32
      const list = [];
      for (let i = 0; i < nfds; i++) {
        const fd = view.getInt32(at(va) + 8 * i, true), ev = view.getInt16(at(va) + 8 * i + 4, true);
        list.push({ fd, want: (ev & 1 ? 1 : 0) | (ev & 4 ? 2 : 0) });
      }
      const bits = ready(list.filter((x) => x.fd >= 0), timeout | 0);
      let count = 0, j = 0;
      list.forEach(({ fd }, i) => {
        let rev = 0;
        if (fd >= 0) { const b = bits[j++]; rev = !fds.has(fd) ? 32 : (b & 1 ? 1 : 0) | (b & 2 ? 4 : 0); }
        view.setInt16(at(va) + 8 * i + 6, rev, true);
        if (rev) count++;
      });
      return count;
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
    get stdout() { return joined(captured[1]); },
    get stderr() { return joined(captured[2]); },
    get cwd() { return dir; },
  };
  return k;
}
