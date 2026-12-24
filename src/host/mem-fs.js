// mem-fs.js — a file system in memory with the names and errors of node:fs's synchronous functions, as many of them as
// src/host/fs-kernel.js calls: what a page gives a program that wants a process's files (descriptors, directories,
// links, /dev/null) rather than src/env/stdio.js's store.
//
// memFs(files): `files` maps an absolute path to its bytes (Uint8Array), or to a function answering them the first time
// the file is opened or measured, null when it cannot be had (ENOENT). Paths are the kernel's, one character a byte.
const S_IFDIR = 0o040000, S_IFREG = 0o100000, S_IFLNK = 0o120000, S_IFCHR = 0o020000;
const constants = { O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 0x40, O_EXCL: 0x80, O_TRUNC: 0x200, O_NOFOLLOW: 0x20000, O_NONBLOCK: 0x800 };
const bad = (code) => Object.assign(new Error(code), { code });

export function memFs(files = {}) {
  let inodes = 1;
  const now = () => Date.now();
  const node = (type, more) => ({ ino: ++inodes, type, perm: type === S_IFDIR ? 0o755 : 0o644, uid: 1000, gid: 1000, nlink: 1, atime: now(), mtime: now(), ctime: now(), ...more });
  const directory = () => node(S_IFDIR, { entries: new Map() });
  const root = directory(), devices = new Map();

  /** A file's contents: `bytes` has room to grow, `size` is what is in use. */
  const load = (n) => {
    if (n.lazy) {
      const b = n.lazy();
      if (!b) throw bad('ENOENT');
      n.lazy = null; n.bytes = b; n.size = b.length;
    }
    return n;
  };
  const resize = (n, size) => {
    load(n);
    if (size > n.bytes.length || n.foreign) { const b = new Uint8Array(Math.max(size, size > n.size ? n.size * 2 : 0, 256)); b.set(n.bytes.subarray(0, Math.min(n.size, size))); n.bytes = b; n.foreign = false; }
    else if (size < n.size) n.bytes.fill(0, size, n.size);
    n.size = size; n.mtime = n.ctime = now();
  };

  /** { dir, name, node }: the directory that holds the last part of `path`, and what is there (or none). */
  function walk(path, follow = true, depth = 0) {
    if (depth > 40) throw bad('ELOOP');
    const parts = path.split('/').filter(Boolean);
    let dir = root, at = '';
    if (!parts.length) return { dir: root, name: '', node: root };
    for (let i = 0; ; i++) {
      if (dir.type !== S_IFDIR) throw bad('ENOTDIR');
      const name = parts[i], found = dir.entries.get(name), last = i === parts.length - 1;
      if (found?.type === S_IFLNK && (follow || !last)) {
        const to = found.target[0] === '/' ? found.target : `${at}/${found.target}`;
        const stack = [];
        for (const s of `${to}/${parts.slice(i + 1).join('/')}`.split('/')) { if (s === '..') stack.pop(); else if (s && s !== '.') stack.push(s); }
        return walk(`/${stack.join('/')}`, follow, depth + 1);
      }
      if (last) return { dir, name, node: found ?? null };
      if (!found) throw bad('ENOENT');
      dir = found; at += `/${name}`;
    }
  }
  const find = (path, follow = true) => walk(path, follow).node ?? (() => { throw bad('ENOENT'); })();
  const put = (path, n) => { const at = walk(path, false); if (at.node) throw bad('EEXIST'); at.dir.entries.set(at.name, n); at.dir.mtime = at.dir.ctime = now(); return n; };
  const drop = (at) => { at.dir.entries.delete(at.name); at.dir.mtime = at.dir.ctime = now(); at.node.nlink--; at.node.ctime = now(); };

  const statOf = (n, { bigint = false } = {}) => {
    const size = n.type === S_IFREG ? load(n).size : n.type === S_IFLNK ? n.target.length : n.type === S_IFDIR ? 4096 : 0;
    const v = { dev: 8, ino: n.ino, mode: n.type | n.perm, nlink: n.type === S_IFDIR ? 2 + [...n.entries.values()].filter((e) => e.type === S_IFDIR).length : n.nlink, uid: n.uid, gid: n.gid, rdev: n.rdev ?? 0, size, blksize: 4096, blocks: Math.ceil(size / 512) };
    const is = { isDirectory: () => n.type === S_IFDIR, isFile: () => n.type === S_IFREG, isSymbolicLink: () => n.type === S_IFLNK };
    if (!bigint) return { ...v, ...is, atimeMs: n.atime, mtimeMs: n.mtime, ctimeMs: n.ctime };
    const ns = (ms) => BigInt(Math.round(ms * 1000)) * 1000n;
    return { ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, BigInt(x)])), ...is, atimeNs: ns(n.atime), mtimeNs: ns(n.mtime), ctimeNs: ns(n.ctime) };
  };

  // Open files by a number of this file system's own: the kernel above has the process's descriptors.
  const open = new Map();
  let handles = 0;
  const of = (h) => open.get(h) ?? (() => { throw bad('EBADF'); })();
  const change = (n, what) => { Object.assign(n, what, { ctime: now() }); };
  const owner = (n, uid, gid) => change(n, { uid: (uid | 0) === -1 ? n.uid : uid, gid: (gid | 0) === -1 ? n.gid : gid });
  const times = (n, a, m) => change(n, { atime: a * 1000, mtime: m * 1000 });

  const fs = {
    constants,
    accessSync(path, how = 0) { const n = find(path); if (how & 1 && n.type === S_IFREG && !(n.perm & 0o111)) throw bad('EACCES'); },
    openSync(path, flags = 0, perm = 0o666) {
      const at = walk(path, !(flags & constants.O_NOFOLLOW)), writes = (flags & 3) !== 0;
      let n = at.node;
      if (n && flags & constants.O_CREAT && flags & constants.O_EXCL) throw bad('EEXIST');
      if (n?.type === S_IFLNK) throw bad('ELOOP');
      if (n?.type === S_IFDIR && writes) throw bad('EISDIR');
      if (!n) {
        if (!(flags & constants.O_CREAT)) throw bad('ENOENT');
        n = node(S_IFREG, { bytes: new Uint8Array(0), size: 0, perm: perm & 0o755 });
        at.dir.entries.set(at.name, n); at.dir.mtime = at.dir.ctime = now();
      }
      if (n.type === S_IFREG) { if (flags & constants.O_TRUNC) { if (n.lazy) Object.assign(n, { lazy: null, bytes: new Uint8Array(0), size: 0 }); resize(n, 0); } else load(n); }
      open.set(++handles, n);
      return handles;
    },
    closeSync(h) { of(h); open.delete(h); },
    readSync(h, buf, offset, length, position) {
      const n = of(h);
      if (devices.has(n)) return devices.get(n)(buf.subarray(offset, offset + length));
      const r = Math.max(0, Math.min(length, n.size - position));
      buf.set(n.bytes.subarray(position, position + r), offset);
      return r;
    },
    writeSync(h, buf, offset, length, position) {
      const n = of(h);
      if (devices.has(n)) return length;
      if (position + length > n.size || n.foreign) resize(n, Math.max(n.size, position + length));
      n.bytes.set(buf.subarray(offset, offset + length), position);
      n.mtime = n.ctime = now();
      return length;
    },
    fsyncSync(h) { of(h); },
    statSync: (path, o) => statOf(find(path), o), lstatSync: (path, o) => statOf(find(path, false), o), fstatSync: (h, o) => statOf(of(h), o),
    truncateSync(path, size) { const n = find(path); if (n.type === S_IFDIR) throw bad('EISDIR'); resize(n, size); },
    ftruncateSync(h, size) { resize(of(h), size); },
    mkdirSync(path, { mode = 0o777 } = {}) { put(path, Object.assign(directory(), { perm: mode & 0o755 })); },
    rmdirSync(path) {
      const at = walk(path, false);
      if (!at.node) throw bad('ENOENT');
      if (at.node.type !== S_IFDIR) throw bad('ENOTDIR');
      if (at.node === root) throw bad('EBUSY');
      if (at.node.entries.size) throw bad('ENOTEMPTY');
      drop(at);
    },
    unlinkSync(path) { const at = walk(path, false); if (!at.node) throw bad('ENOENT'); if (at.node.type === S_IFDIR) throw bad('EISDIR'); drop(at); },
    renameSync(from, to) {
      const a = walk(from, false), b = walk(to, false), isDir = a.node?.type === S_IFDIR;
      if (!a.node) throw bad('ENOENT');
      if (a.node === b.node) return;
      if (isDir && `${to}/`.startsWith(`${from}/`)) throw bad('EINVAL');
      if (b.node) {
        if (isDir && b.node.type !== S_IFDIR) throw bad('ENOTDIR');
        if (!isDir && b.node.type === S_IFDIR) throw bad('EISDIR');
        if (isDir && b.node.entries.size) throw bad('ENOTEMPTY');
        b.node.nlink--;
      }
      a.dir.entries.delete(a.name); b.dir.entries.set(b.name, a.node);
      a.dir.mtime = a.dir.ctime = b.dir.mtime = b.dir.ctime = a.node.ctime = now();
    },
    linkSync(from, to) { const n = find(from, false); if (n.type === S_IFDIR) throw bad('EPERM'); put(to, n); n.nlink++; n.ctime = now(); },
    symlinkSync(target, path) { put(path, node(S_IFLNK, { target, perm: 0o777 })); },
    readlinkSync(path) { const n = find(path, false); if (n.type !== S_IFLNK) throw bad('EINVAL'); return Uint8Array.from(n.target, (c) => c.charCodeAt(0)); },
    /** Always as { encoding: 'buffer', withFileTypes: true }: the one way it is asked. */
    readdirSync(path) {
      const n = find(path), no = () => false;
      if (n.type !== S_IFDIR) throw bad('ENOTDIR');
      return [...n.entries].map(([name, e]) => ({ name: Uint8Array.from(name, (c) => c.charCodeAt(0)), isDirectory: () => e.type === S_IFDIR, isFile: () => e.type === S_IFREG,
        isSymbolicLink: () => e.type === S_IFLNK, isFIFO: no, isCharacterDevice: () => e.type === S_IFCHR, isBlockDevice: no, isSocket: no }));
    },
    /** An entry's inode alone, for a listing: a stat would fetch every file of the directory. */
    inoSync: (path) => find(path, false).ino,
    chmodSync(path, mode) { change(find(path), { perm: mode & 0o7777 }); }, fchmodSync(h, mode) { change(of(h), { perm: mode & 0o7777 }); },
    chownSync(path, uid, gid) { owner(find(path), uid, gid); }, lchownSync(path, uid, gid) { owner(find(path, false), uid, gid); }, fchownSync(h, uid, gid) { owner(of(h), uid, gid); },
    utimesSync(path, a, m) { times(find(path), a, m); }, lutimesSync(path, a, m) { times(find(path, false), a, m); }, futimesSync(h, a, m) { times(of(h), a, m); },
  };

  /** A path with the directories above it made as needed. */
  const place = (path, n) => {
    const parts = path.split('/').filter(Boolean), name = parts.pop();
    let dir = root;
    for (const p of parts) { let d = dir.entries.get(p); if (!d) dir.entries.set(p, d = directory()); if (d.type !== S_IFDIR) throw new Error(`${path}: ${p} is a file and a directory`); dir = d; }
    dir.entries.set(name, n);
    return n;
  };
  for (const [path, b] of Object.entries(files)) place(path, node(S_IFREG, typeof b === 'function' ? { lazy: b, foreign: true, bytes: null, size: 0 } : { bytes: b, size: b.length, foreign: true }));
  if (!root.entries.has('tmp')) fs.mkdirSync('/tmp');
  fs.chmodSync('/tmp', 0o1777);
  const device = (path, rdev, read) => devices.set(place(path, node(S_IFCHR, { rdev, perm: 0o666 })), read);
  device('/dev/null', 0x103, () => 0);
  device('/dev/zero', 0x105, (b) => b.fill(0).length);
  device('/dev/urandom', 0x109, (b) => { for (let i = 0; i < b.length; i += 65536) crypto.getRandomValues(b.subarray(i, i + 65536)); return b.length; });
  return fs;
}
