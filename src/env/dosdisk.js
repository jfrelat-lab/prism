// dosdisk.js — env 'kernel' for a DOS program, 16-bit or Watcom's: its C: drive is the directory the process starts in.
//
// src/env/kernel.js is i386 Linux's C library: a real-mode program does not have its structures and pointers, and a
// Watcom one asks for HERETIC1.WAD whatever case the file has. Such a program meets DOS, and DOS here is stdio.js's store under `int 21h` and Borland's library (dos.js,
// borland-lib.js): names without case, handles DOS numbers. So the store stays and is given the kernel's files: each
// name of the directory, read when the program first looks at it, and written back when it closes one it opened to
// write, or ends. What the program prints goes to descriptor 1, and its clock is the kernel's.
import { installStdio } from './stdio.js';
import { SYS, DIRENT64 } from './kernel.js';

const O_RDONLY = 0, O_WRONLY = 1, O_CREAT = 0x40, O_TRUNC = 0x200, O_DIRECTORY = 0x10000;
const DT_DIR = 4, DT_REG = 8;
const DEPTH = 4;                         // directories below the program's own that are read

export function installDosDisk(M, { kernel, dos: _dos, ...options } = {}) {
  const K = kernel, BASE = K.base >>> 0, kb = K.buf, CHUNK = Math.min(K.size - 4096, 1 << 20) & ~7, AT = 4096;
  // The window: names below AT, data from there on.
  const path = (s) => { const b = new TextEncoder().encode(`${s}\0`); if (b.length > AT) throw new Error(`dosdisk: a path of ${b.length} bytes`); kb.set(b, 0); return BASE; };
  const sys = (top, n, a = 0, b = 0, c = 0) => K.sys(top, n, a, b, c, 0, 0, 0) | 0;
  const open = (name, flags) => { const at = path(name); return sys(AT, SYS.open, at, flags, 0o666); };

  const read = (name) => {
    const fd = open(name, O_RDONLY);
    if (fd < 0) throw new Error(`dosdisk: cannot open ${name}: errno ${-fd}`);
    const parts = [];
    let total = 0, got;
    while ((got = sys(AT + CHUNK, SYS.read, fd, BASE + AT, CHUNK)) > 0) { parts.push(kb.slice(AT, AT + got)); total += got; }
    sys(0, SYS.close, fd);
    if (got < 0) throw new Error(`dosdisk: cannot read ${name}: errno ${-got}`);
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  };
  const send = (fd, bytes) => {
    for (let at = 0; at < bytes.length;) {
      const n = Math.min(CHUNK, bytes.length - at);
      kb.set(bytes.subarray(at, at + n), AT);
      const r = sys(AT + n, SYS.write, fd, BASE + AT, n);
      if (r <= 0) return r;
      at += r;
    }
    return 0;
  };

  // The names as the kernel has them, by the name the store knows (lower case).
  const real = new Map(), files = {};
  (function list(dir, depth) {
    const fd = open(dir || '.', O_RDONLY | O_DIRECTORY);
    if (fd < 0) return;
    const found = [], dv = new DataView(kb.buffer, kb.byteOffset);
    for (let n; (n = sys(AT + CHUNK, SYS.getdents64, fd, BASE + AT, CHUNK)) > 0;) {
      for (let p = AT; p < AT + n; p += dv.getUint16(p + DIRENT64.reclen, true)) {
        let e = p + DIRENT64.name;
        while (kb[e]) e++;
        found.push([new TextDecoder().decode(kb.slice(p + DIRENT64.name, e)), kb[p + DIRENT64.type]]);
      }
    }
    sys(0, SYS.close, fd);
    for (const [name, type] of found.sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (name === '.' || name === '..') continue;
      const full = dir ? `${dir}/${name}` : name;
      if (type === DT_DIR) { if (depth) list(full, depth - 1); }
      else if (type === DT_REG && !real.has(full.toLowerCase())) { real.set(full.toLowerCase(), full); files[full] = () => read(full); }
    }
  })('', DEPTH);

  const api = installStdio(M, { ...options, files });
  const { store, find, norm } = M.files, cstr = (p) => M.mod.cstr(p);

  /*
   * Writing back. What a program opened to write goes to the kernel when it closes it -- whichever it closes: a
   * handle does not say its name here -- and whatever is left when it ends. A new file gets the name DOS gives it.
   */
  const written = new Set();
  const sync = () => {
    for (const key of written) {
      const bytes = store.get(key);
      if (!bytes) continue;
      if (!real.has(key)) real.set(key, key.toUpperCase());
      const fd = open(real.get(key), O_WRONLY | O_CREAT | O_TRUNC);
      const r = fd < 0 ? fd : send(fd, bytes);
      if (fd >= 0) sys(0, SYS.close, fd);
      if (r < 0) M.write(`cannot write ${real.get(key)}: errno ${-r}\r\n`);
    }
  };
  const wrap = (name, f) => { const inner = M.rt[name]; if (inner) M.rt[name] = function (...a) { return f.call(this, (...b) => inner.apply(this, b), ...a); }; };
  const opened = (p) => { const key = find(cstr(p)) ?? norm(cstr(p)); if (store.has(key)) written.add(key); };
  wrap('fopen', (inner, p, mode, ...r) => { const f = inner(p, mode, ...r); if (f && /[wa+]/.test(cstr(mode))) opened(p); return f; });
  wrap('open', (inner, p, flags, ...r) => { const fd = inner(p, flags, ...r); if (fd >= 0 && (flags & 3)) opened(p); return fd; });
  for (const name of ['fclose', 'close']) wrap(name, (inner, ...a) => { const r = inner(...a); sync(); if (!M.files.anyOpen()) written.clear(); return r; });
  for (const name of ['unlink', 'remove']) {
    wrap(name, (inner, p) => {
      const key = find(cstr(p)), r = inner(p);
      if (r === 0 && key) { written.delete(key); if (real.has(key)) { sys(AT, SYS.unlink, path(real.get(key))); real.delete(key); } }
      return r;
    });
  }
  wrap('rename', (inner, a, b) => {
    const from = find(cstr(a)), r = inner(a, b);
    if (r === 0 && from) {
      if (real.has(from)) { sys(AT, SYS.unlink, path(real.get(from))); real.delete(from); }
      written.delete(from); written.add(norm(cstr(b))); sync();
    }
    return r;
  });

  M.write = (text) => { send(1, Uint8Array.from(String(text), (c) => c.charCodeAt(0) & 0xff)); };
  M.rt.time = (p) => { const t = sys(0, SYS.time, 0); if (p) M.mod.dv.setInt32(p, t, true); return t; };
  M.syncDisk = sync;
  return api;
}
