// signals.js — a process's signals: handlers in C, run when the kernel says one is due.
//
// The kernel keeps the dispositions, the mask and what is pending, and carries out SIG_DFL and SIG_IGN
// itself. A signal the program CATCHES it cannot deliver as it does to an x86 process, by building a frame
// on its stack: the program is JavaScript. It sets the signal's bit in two words shared with this side
// (docs/ARCHITECTURE.md, "Signals"), and the handler runs here, at the next of two places:
//
//   - after a system call. One that was waiting returns EINTR, or -512 when the kernel's restart rule
//     (SA_RESTART and the call's own) says it is to be made again, once the handlers have run;
//   - at a loop's back edge (M.sp_, src/backend/emit.js #safepoint), so that a loop that calls nothing is
//     interrupted too. A process that names signal or sigaction is compiled with them (tools/hle.mjs).
//
// Several at once run as on Linux, where each frame is built on top of the last: the lowest number is set
// up first and so runs LAST, except that one its mask holds back waits until it has returned.
const SYS = { alarm: 27, pause: 29, kill: 37, setitimer: 104, getitimer: 105, rt_sigaction: 174, rt_sigprocmask: 175, rt_sigpending: 176, rt_sigsuspend: 179 };
const SA = { SIGINFO: 4, RESTART: 0x10000000, NODEFER: 0x40000000, RESETHAND: 0x80000000 };
const RESTARTSYS = -512, EINVAL = 22, NSIG = 64, SIGKILL = 9, SIGSTOP = 19;
const CAUGHT = 2;                          // the kernel's record of a handler: neither SIG_DFL (0) nor SIG_IGN (1)
const SET_BYTES = 128, ACTION_BYTES = 140; // glibc's sigset_t and struct sigaction (src/env/headers.js)
// Back edges between two looks at the words: well under a millisecond of any loop.
const EDGES = 1 << 16;

const bit = (sig) => 1n << BigInt(sig - 1);

/**
 * `io` is kernel.js's: { kernel, sys (raw), scope, alloc, kview, inChild() }. Returns the C functions, and
 * `call(n, ...args)`: a system call with the delivery and the restart around it.
 */
export function installSignals(M, { kernel: K, raw, scope, alloc, kview, setErrno, inChild }) {
  const words = K.sigwords, dv = () => M.mod.dv;
  const actions = new Map();               // signal -> { fn, flags, mask }, what the program installed
  let blocked = null;                      // the mask as this side knows it: asked for once
  let held = 0n;                           // taken from the kernel, and left by a handler that jumped out

  const ret = (r) => (r < 0 && r > -4096 ? (setErrno(-r), -1) : r);
  const due = () => Atomics.load(words, 0) | Atomics.load(words, 1);
  const get64 = (k, at) => k.getBigUint64(at, true);

  function call(n, ...args) {
    for (;;) {
      const r = raw(n, ...args);
      if (due() !== 0) deliver();
      if (r !== RESTARTSYS) return r;
    }
  }
  /** rt_sigprocmask with SIG_SETMASK, or the mask alone; the old one. */
  const setMask = (mask) => scope(() => {
    const nu = alloc(8), old = alloc(8);
    if (mask !== null) kview(nu, 8).setBigUint64(0, mask, true);
    raw(SYS.rt_sigprocmask, 2, mask === null ? 0 : nu, old, 8);
    return get64(kview(old, 8), 0);
  });
  const mask = () => (blocked ??= setMask(null));

  function deliver() {
    let set = 0n;
    while (due() !== 0) {
      const w = K.signals();
      set |= BigInt(w[0] >>> 0) | (BigInt(w[1] >>> 0) << 32n);
    }
    // What the kernel gave is deliverable by ITS mask, sigsuspend's included; what a jump left, by the present one.
    const free = held & ~mask();
    held &= ~free; set |= free;
    if (set) run(set);
  }

  function run(set) {
    let sig = 1;
    while (!(set & bit(sig))) sig++;
    const rest = set & ~bit(sig), a = actions.get(sig);
    if (!a || a.fn < 2) { if (rest) run(rest); return; }        // changed since the kernel set the bit
    const before = mask(), during = before | a.mask | (a.flags & SA.NODEFER ? 0n : bit(sig));
    if (a.flags & SA.RESETHAND) actions.set(sig, { fn: 0, flags: 0, mask: 0n });
    const after = rest & during, above = rest & ~during;
    held |= after;                         // a handler that jumps out leaves them pending
    blocked = during; setMask(during);
    if (due() !== 0) deliver();
    if (above) run(above);
    const sp = M.sp;
    if (a.flags & SA.SIGINFO) {
      // siginfo_t (128 bytes) and room for a ucontext, zeroed, on the program's stack as Linux lays them.
      const info = (sp - 128 - 512) & -16;
      M.u8.fill(0, info, info + 640); dv().setInt32(info, sig, true);
      M.sp = info - 16;
      M.icall(a.fn, [sig, info, info + 128]);
    } else M.icall(a.fn, [sig]);
    M.sp = sp;
    // Past here only when the handler returned: longjmp leaves the mask as it is, as on Linux.
    blocked = before; setMask(before);
    if (due() !== 0 || (held & ~before)) deliver();
  }

  M.spBudget = EDGES;
  M.sp_ = () => { M.spBudget = EDGES; if (due() !== 0) deliver(); };

  const setAt = (p) => dv().getBigUint64(p, true);
  const putSet = (p, v) => { M.u8.fill(0, p, p + SET_BYTES); dv().setBigUint64(p, v, true); };
  /** The present action; one never set here is what the process was started with. */
  const actionOf = (sig) => {
    let a = actions.get(sig);
    if (!a) {
      const h = scope(() => { const old = alloc(20); raw(SYS.rt_sigaction, sig, 0, old, 8); return kview(old, 4).getUint32(0, true); });
      actions.set(sig, a = { fn: h === 1 ? 1 : 0, flags: 0, mask: 0n });
    }
    return a;
  };
  const valid = (sig) => sig >= 1 && sig <= NSIG;
  /** rt_sigaction: { handler, flags, restorer, mask[2] }, i386's. */
  const setAction = (sig, a) => {
    // Between a fork and its exec (vfork, src/env/kernel.js) the dispositions are the parent's: an exec resets handlers anyway.
    if (inChild()) return 0;
    const r = scope(() => {
      const nu = alloc(20), k = kview(nu, 20);
      k.setUint32(0, a.fn > 1 ? CAUGHT : a.fn, true); k.setUint32(4, a.flags >>> 0, true); k.setUint32(8, 0, true);
      k.setBigUint64(12, a.mask, true);
      return raw(SYS.rt_sigaction, sig, nu, 0, 8);
    });
    if (r === 0) actions.set(sig, a);
    return r;
  };
  const refuses = (sig) => !valid(sig) || sig === SIGKILL || sig === SIGSTOP;
  const itimer = (n, which, val, old) => ret(scope(() => {
    const a = val ? alloc(16) : 0, b = old ? alloc(16) : 0;
    const w = a ? kview(a, 16) : null;
    if (w) for (let i = 0; i < 16; i += 4) w.setUint32(i, dv().getUint32(val + i, true), true);
    const r = n === SYS.getitimer ? call(n, which, b) : call(n, which, a, b);
    if (r === 0 && old) { const k = kview(b, 16); for (let i = 0; i < 16; i += 4) dv().setUint32(old + i, k.getUint32(i, true), true); }
    return r;
  }));

  const api = {
    // glibc's signal is BSD's: the handler stays, interrupted calls are made again, the signal is held back meanwhile.
    signal: (sig, fn) => {
      sig |= 0; fn >>>= 0;
      if (refuses(sig)) { setErrno(EINVAL); return -1; }
      const old = actionOf(sig).fn, r = setAction(sig, { fn, flags: SA.RESTART, mask: bit(sig) });
      return r < 0 ? ret(r) : old | 0;
    },
    sigaction: (sig, act, old) => {
      sig |= 0;
      if (!valid(sig) || (act && refuses(sig))) { setErrno(EINVAL); return -1; }
      const was = actionOf(sig);
      const nu = act ? { fn: dv().getUint32(act, true), mask: setAt(act + 4), flags: dv().getUint32(act + 132, true) } : null;
      if (old) {
        M.u8.fill(0, old, old + ACTION_BYTES);
        dv().setUint32(old, was.fn, true); dv().setBigUint64(old + 4, was.mask, true); dv().setUint32(old + 132, was.flags >>> 0, true);
      }
      return nu ? ret(setAction(sig, nu)) : 0;
    },
    raise: (sig) => ret(call(SYS.kill, call(20 /* getpid */), sig | 0)),
    killpg: (pgrp, sig) => ret(call(SYS.kill, -(pgrp | 0), sig | 0)),
    sigprocmask: (how, set, old) => {
      const was = mask();
      if (set) {
        const v = setAt(set) & ~(bit(SIGKILL) | bit(SIGSTOP));
        const next = how === 0 ? was | v : how === 1 ? was & ~v : how === 2 ? v : null;
        if (next === null) { setErrno(EINVAL); return -1; }
        if (!inChild()) { blocked = next; setMask(next); }
      }
      if (old) putSet(old, was);
      if (due() !== 0 || (held & ~blocked)) deliver();
      return 0;
    },
    sigpending: (set) => { putSet(set, held | scope(() => { const va = alloc(8); raw(SYS.rt_sigpending, va, 8); return get64(kview(va, 8), 0); })); return 0; },
    sigsuspend: (set) => ret(scope(() => {
      const va = alloc(8), v = setAt(set);
      if (held & ~v) { const free = held & ~v; held &= ~free; run(free); return -4; }
      kview(va, 8).setBigUint64(0, v, true);
      return call(SYS.rt_sigsuspend, va, 8);
    })),
    pause: () => ret(call(SYS.pause)),
    alarm: (s) => call(SYS.alarm, s >>> 0),
    setitimer: (which, val, old) => itimer(SYS.setitimer, which, val, old),
    getitimer: (which, old) => itimer(SYS.getitimer, which, 0, old),
    // sigsetjmp's mask, kept in the buffer's last words (src/env/headers.js SETJMP).
    __prism_sigsave: (env, save) => { dv().setInt32(env + 20, save ? 1 : 0, true); if (save) dv().setBigUint64(env + 24, mask(), true); return env; },
    __prism_sigrestore: (env) => {
      if (dv().getInt32(env + 20, true)) { blocked = dv().getBigUint64(env + 24, true); setMask(blocked); if (due() !== 0 || (held & ~blocked)) deliver(); }
      return env;
    },
  };
  return { api, call };
}
