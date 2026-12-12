// guest.js — the guest interface (docs/ARCHITECTURE.md, "Environment modules written once"): what an
// environment module touches of the program it serves, so one module runs on PRISM's flat memory, on
// MIRAGE's paged x86 machines and in a PRISM process of MIRAGE-LINUX.
//
//   makeGuest(M)                  PRISM's own: closures over the machine's flat memory, built once
//   makeScatteredGuest(M, opts)   a TEST guest that behaves as a paged host may: views refused across a
//                                 page and handed as copies, every waiting call restarted once, so a
//                                 module that relies on anything the contract does not promise shows it
//
// Addresses are Numbers; a value is little-endian. PRISM's memory is fixed in size, so the views
// captured here stay valid for the machine's life.

/*
 * One byte, one character of the same code, both ways. Not TextDecoder('latin1'): the web platform's is
 * windows-1252, which turns 27 of the bytes 80h-9Fh into other characters, so UTF-8 text did not come back.
 */
const LATIN1 = {
  decode(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 4096) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 4096));
    return out;
  },
};

/** The machine's guest: the host's (M.guest, MIRAGE sets its own), else PRISM's over its flat memory, made once. */
export const guestOf = (M) => M.guest ?? (M.guest = makeGuest(M));

/**
 * What a module keeps of the program's addresses, one record (`make()`) for each address space: a host that
 * runs several processes answers G.space() with the object that stands for the one running, so an address
 * made in one is never used in another, nor after an execve. Returns the function that gives the record.
 */
export function perSpace(G, make) {
  const records = new WeakMap();
  let space = null, record = null;        // the last one asked for, which is nearly always the one
  return () => {
    const now = G.space?.() ?? G;
    if (now !== space) {
      record = records.get(now);
      if (!record) records.set(now, record = make());
      space = now;
    }
    return record;
  };
}

export function makeGuest(M, { layout = 'i386', wait = null } = {}) {
  const mod = M.mod, u8 = mod?.u8 ?? M.u8, dv = mod?.dv ?? M.dv;
  const g = {
    layout,
    /*
     * The whole memory as one Uint8Array, where the host has one (PRISM), else null (MIRAGE: paged). Only
     * for an optimisation that has a path without it: a drawable's pixels kept in guest memory, where a
     * page in another thread reads them.
     */
    flat: u8 instanceof Uint8Array ? u8 : null,
    get8: (a) => u8[a],
    get16: (a) => dv.getUint16(a, true),
    get32: (a) => dv.getUint32(a, true),
    gets8: (a) => dv.getInt8(a),
    gets16: (a) => dv.getInt16(a, true),
    gets32: (a) => dv.getInt32(a, true),
    getf32: (a) => dv.getFloat32(a, true),
    getf64: (a) => dv.getFloat64(a, true),
    get64: (a) => dv.getBigUint64(a, true),
    set8: (a, v) => { u8[a] = v; },
    set16: (a, v) => { dv.setUint16(a, v, true); },
    set32: (a, v) => { dv.setUint32(a, v >>> 0, true); },
    setf32: (a, v) => { dv.setFloat32(a, v, true); },
    setf64: (a, v) => { dv.setFloat64(a, v, true); },
    set64: (a, v) => { dv.setBigUint64(a, BigInt.asUintN(64, BigInt(v)), true); },
    cstr(a, max = Infinity) {
      let e = a;
      const end = Math.min(u8.length, a + max);
      while (e < end && u8[e] !== 0) e++;
      return LATIN1.decode(u8.subarray(a, e));
    },
    copyIn: (a, n) => u8.slice(a, a + n),
    copyOut: (a, bytes) => { u8.set(bytes, a); },
    fill: (a, n, byte) => { u8.fill(byte, a, a + n); },
    move: (to, from, n) => { u8.copyWithin(to, from, from + n); },
    view: (a, n) => u8.subarray(a, a + n),
    malloc: (n) => M.rt.malloc(n),
    calloc: (n, size) => M.rt.calloc(n, size),
    free: (a) => { M.rt.free(a); },
    string(text) {
      const bytes = new TextEncoder().encode(text);
      return mod.intern([...bytes, 0]);
    },
    callThen: (fn, args, _ret, then) => then(M.icall(fn, args)),
    entry: (name, impl) => mod.bindFunc(name, impl).addr,
    space: () => M,                 // one program, one address space
    now: () => (M.timeMs ? M.timeMs() : performance.now()),
    /*
     * A call that has nothing to deliver asks this, as x11.js's `wait` option always has: a number is
     * the host's "block and restart" token, which the call returns at once (MIRAGE: lx.BLOCK, the call
     * made again from the start); true means "look again"; anything else, nothing is coming.
     */
    wait: () => (wait ? wait() : undefined),
  };
  return g;
}

/*
 * THE SCATTERED GUEST, for gates. Over the same flat memory (the program still runs on it), it refuses
 * what a paged host may refuse and does what MIRAGE does where the contract leaves it free:
 *   - view(a, n) is null when [a, a+n) crosses a page boundary, else a COPY: a module writing through a
 *     view loses the write, and its output changes;
 *   - wait() answers the restart token once for each waiting call, before the real answer: the gate's
 *     wrapper (restartable) then makes the whole call again, as MIRAGE restarts an int 80h, so an effect
 *     the module had before deciding to wait happens twice;
 *   - copyIn returns a fresh copy (as on every host); copyOut takes a Uint8Array and nothing else, since a
 *     paged host splits it with subarray at the page.
 * `counts` records what was asked, so a gate can see the paths were exercised (a control that never fires
 * proves nothing).
 */
export const RESTART = 0x7e57a12;

export function makeScatteredGuest(M, { page = 4096, wait = null, layout = 'i386' } = {}) {
  const flat = makeGuest(M, { layout, wait });
  const counts = { views: 0, refused: 0, restarts: 0 };
  let restartArmed = true;
  const g = {
    ...flat,
    view(a, n) {
      counts.views++;
      if (n > 0 && Math.floor(a / page) !== Math.floor((a + n - 1) / page)) { counts.refused++; return null; }
      return flat.copyIn(a, n);
    },
    copyOut(a, bytes) {
      if (!(bytes instanceof Uint8Array)) throw new TypeError('copyOut: a Uint8Array is wanted');
      flat.copyOut(a, bytes);
    },
    flat: null,
    wait() {
      if (restartArmed) { restartArmed = false; counts.restarts++; return RESTART; }
      return flat.wait();
    },
  };
  /** Wrap an environment function so the restart token makes the call again from the start. */
  g.restartable = (fn) => (...args) => {
    let r = fn(...args);
    while (r === RESTART) r = fn(...args);
    restartArmed = true;
    return r;
  };
  g.counts = counts;
  return g;
}
