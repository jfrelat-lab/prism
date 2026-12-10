// loopnet.js — TCP on 127.0.0.1 between PRISM processes in one Node, each a Worker running
// nodefs-kernel.js: the network a FreeCiv server and its client need, without MIRAGE.
//
// A PRISM process never returns to its event loop while main runs, so its socket calls cannot be
// messages. Each process gets a CHANNEL, a SharedArrayBuffer: the process writes a request and waits
// on it (Atomics.wait); the hub, in the main thread, sees it through Atomics.waitAsync, answers at
// once or when the call can complete (data arrived, a connection came, a timeout ran out), and wakes
// the process. One hub, so two processes see one set of ports, as on one machine.
//
// What it is: stream sockets on the loopback, unbounded buffers (a send never blocks), connect
// completing at once when something listens and ECONNREFUSED when nothing does. Datagram sockets
// and other families are refused (ESOCKTNOSUPPORT, EAFNOSUPPORT), as FreeCiv's LAN announce expects.

// Channel layout: Int32 words, then the payload.
const ST = 0, OP = 1, ARG = 2, NARGS = 8, RES = 10, LEN = 11;
const IDLE = 0, REQUEST = 1, ANSWER = 2;
const PAYLOAD_AT = 64;
export const CHANNEL_BYTES = PAYLOAD_AT + (1 << 20);
export const OPS = { SOCKET: 1, BIND: 2, LISTEN: 3, ACCEPT: 4, CONNECT: 5, SEND: 6, RECV: 7, CLOSE: 8, SHUTDOWN: 9, NAME: 10, SELECT: 11, PAIR: 12, AVAIL: 13 };
const E = { EAGAIN: 11, EBADF: 9, EINVAL: 22, EPIPE: 32, ESOCKTNOSUPPORT: 94, EAFNOSUPPORT: 97, EADDRINUSE: 98, ENOTCONN: 107, ECONNREFUSED: 111 };
const LOOPBACK = 0x7f000001;

/** The process's side: a synchronous call. `args` are int32s, `bytes` the payload in. */
export function netClient(sab) {
  const w = new Int32Array(sab, 0, 16), payload = new Uint8Array(sab, PAYLOAD_AT);
  return {
    max: payload.length,
    call(op, args = [], bytes = null) {
      Atomics.store(w, OP, op);
      for (let i = 0; i < NARGS; i++) Atomics.store(w, ARG + i, args[i] ?? 0);
      if (bytes) payload.set(bytes);
      Atomics.store(w, LEN, bytes ? bytes.length : 0);
      Atomics.store(w, ST, REQUEST);
      Atomics.notify(w, ST);
      while (Atomics.load(w, ST) !== ANSWER) Atomics.wait(w, ST, REQUEST);
      const out = { r: Atomics.load(w, RES), args: [...w.subarray(ARG, ARG + NARGS)], bytes: payload.slice(0, Atomics.load(w, LEN)) };
      Atomics.store(w, ST, IDLE);
      return out;
    },
  };
}

/** The hub, in the main thread. attach() gives a new process its channel. */
export function makeLoopNet() {
  const socks = new Map();          // id -> socket
  let nextId = 1, nextPort = 40000;
  const pending = [];               // calls waiting for something to happen: { attempt, answer, timer }
  const listeners = new Map();      // port -> listening socket

  const mk = () => { const s = { id: nextId++, state: 'new', port: 0, peer: null, rx: [], peerGone: false, backlog: [], shutWr: false }; socks.set(s.id, s); return s; };
  const conn = (a, b) => { a.state = b.state = 'conn'; a.peer = b; b.peer = a; };
  const readable = (s) => (s.state === 'listen' ? s.backlog.length > 0 : s.state === 'conn' ? s.rx.length > 0 || s.peerGone : false);
  const writable = (s) => s.state === 'conn';
  const take = (s, max, peek) => {
    const out = [];
    let n = 0;
    while (s.rx.length && n < max) {
      const c = s.rx[0], k = Math.min(c.length, max - n);
      out.push(c.subarray(0, k)); n += k;
      if (peek) break;
      if (k === c.length) s.rx.shift(); else s.rx[0] = c.subarray(k);
    }
    const b = new Uint8Array(n); let at = 0;
    for (const c of out) { b.set(c, at); at += c.length; }
    return b;
  };

  /** One call: a result now ({ r, args?, bytes? }), or null to be tried again when something changes. */
  const attempt = (op, a, bytes) => {
    const s = socks.get(a[0]);
    switch (op) {
      case OPS.SOCKET: {
        if (a[0] !== 2) return { r: -E.EAFNOSUPPORT };
        if ((a[1] & 0xf) !== 1) return { r: -E.ESOCKTNOSUPPORT };
        return { r: mk().id };
      }
      case OPS.PAIR: { const x = mk(), y = mk(); conn(x, y); return { r: 0, args: [x.id, y.id] }; }
      case OPS.BIND: {
        if (!s) return { r: -E.EBADF };
        const port = a[1] || nextPort++;
        if (listeners.has(port) || [...socks.values()].some((o) => o !== s && o.port === port && o.state !== 'conn')) return { r: -E.EADDRINUSE };
        s.port = port;
        return { r: 0 };
      }
      case OPS.LISTEN: {
        if (!s) return { r: -E.EBADF };
        if (!s.port) s.port = nextPort++;
        s.state = 'listen'; listeners.set(s.port, s);
        return { r: 0 };
      }
      case OPS.ACCEPT: {
        if (!s || s.state !== 'listen') return { r: -E.EINVAL };
        if (!s.backlog.length) return a[1] ? { r: -E.EAGAIN } : null;
        const c = s.backlog.shift();
        return { r: c.id, args: [0, c.peer.port] };
      }
      case OPS.CONNECT: {
        if (!s) return { r: -E.EBADF };
        if ((a[2] >>> 0) !== LOOPBACK && a[2] !== 0) return { r: -E.ECONNREFUSED };
        const l = listeners.get(a[1]);
        if (!l || l.state !== 'listen') return { r: -E.ECONNREFUSED };
        const there = mk();
        if (!s.port) s.port = nextPort++;
        there.port = l.port;
        conn(s, there);
        l.backlog.push(there);
        return { r: 0 };
      }
      case OPS.SEND: {
        if (!s || s.state !== 'conn' || s.shutWr) return { r: -E.EPIPE };
        if (!s.peer || !socks.has(s.peer.id)) return { r: -E.EPIPE };
        if (bytes.length) s.peer.rx.push(bytes.slice());
        return { r: bytes.length };
      }
      case OPS.RECV: {
        if (!s) return { r: -E.EBADF };
        if (s.state !== 'conn') return { r: -E.ENOTCONN };
        if (!s.rx.length) return s.peerGone ? { r: 0 } : a[2] ? { r: -E.EAGAIN } : null;
        const b = take(s, a[1], !!a[3]);
        return { r: b.length, bytes: b };
      }
      case OPS.AVAIL: return { r: s ? s.rx.reduce((n, c) => n + c.length, 0) : -E.EBADF };
      case OPS.SHUTDOWN: {
        if (!s) return { r: -E.EBADF };
        if (s.state !== 'conn') return { r: -E.ENOTCONN };
        if (a[1] !== 0) { s.shutWr = true; if (s.peer) s.peer.peerGone = true; }
        return { r: 0 };
      }
      case OPS.CLOSE: {
        if (!s) return { r: -E.EBADF };
        if (s.state === 'listen') listeners.delete(s.port);
        if (s.peer) s.peer.peerGone = true;
        socks.delete(s.id);
        return { r: 0 };
      }
      case OPS.NAME: {
        if (!s) return { r: -E.EBADF };
        if (a[1] && !s.peer) return { r: -E.ENOTCONN };
        return { r: 0, args: [0, a[1] ? s.peer.port : s.port, a[1] || s.state !== 'new' || s.port ? LOOPBACK : 0] };
      }
      case OPS.SELECT: {
        // bytes: pairs of int32 (id, want: 1 read, 2 write); answer: the ready bits per pair
        const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), n = bytes.length / 8, out = new Uint8Array(n);
        let ready = 0;
        for (let i = 0; i < n; i++) {
          const o = socks.get(v.getInt32(8 * i, true)), want = v.getInt32(8 * i + 4, true);
          const bits = !o ? 1 : (want & 1 && readable(o) ? 1 : 0) | (want & 2 && writable(o) ? 2 : 0);
          out[i] = bits & want || (!o ? 1 : 0);
          if (out[i]) ready++;
        }
        return ready || a[0] === 0 ? { r: ready, bytes: out } : null;
      }
      default: return { r: -E.EINVAL };
    }
  };

  const retry = () => {
    for (let i = 0; i < pending.length; i++) {
      const p = pending[i], res = attempt(p.op, p.args, p.bytes);
      if (res) { pending.splice(i--, 1); if (p.timer) clearTimeout(p.timer); p.answer(res); }
    }
  };

  const serve = (sab) => {
    const w = new Int32Array(sab, 0, 16), payload = new Uint8Array(sab, PAYLOAD_AT);
    const answer = ({ r, args = [], bytes = null }) => {
      for (let i = 0; i < NARGS; i++) Atomics.store(w, ARG + i, args[i] ?? 0);
      if (bytes) payload.set(bytes);
      Atomics.store(w, LEN, bytes ? bytes.length : 0);
      Atomics.store(w, RES, r);
      Atomics.store(w, ST, ANSWER);
      Atomics.notify(w, ST);
      next();
    };
    const handle = () => {
      const op = Atomics.load(w, OP), args = [...w.subarray(ARG, ARG + NARGS)], bytes = payload.slice(0, Atomics.load(w, LEN));
      const res = attempt(op, args, bytes);
      // anything a call changed may complete another process's waiting call
      if (res) { answer(res); retry(); return; }
      const p = { op, args, bytes, answer, timer: null };
      // SELECT's timeout, in ms (args[0]; -1 none): answered with nothing ready when it runs out
      if (op === OPS.SELECT && args[0] > 0) p.timer = setTimeout(() => { const i = pending.indexOf(p); if (i >= 0) { pending.splice(i, 1); answer({ r: 0, bytes: new Uint8Array(bytes.length / 8) }); } }, args[0]);
      pending.push(p);
    };
    // One request at a time per channel: handle() runs once per REQUEST, and only answer() looks again.
    const next = () => {
      const st = Atomics.load(w, ST);
      if (st === REQUEST) { handle(); return; }
      const r = Atomics.waitAsync(w, ST, st);
      if (r.async) r.value.then(next); else next();
    };
    next();
  };

  return {
    /** A channel for a new process: pass it to the Worker and give netClient(it) to nodeFsKernel. */
    attach() { const sab = new SharedArrayBuffer(CHANNEL_BYTES); serve(sab); return sab; },
    get sockets() { return socks.size; },
  };
}
