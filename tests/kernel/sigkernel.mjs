// sigkernel.mjs — a kernel with signals for one process, for tools/gate-signals.mjs: src/host/nodefs-kernel.js
// plus the calls of docs/ARCHITECTURE.md "Signals". The process is a worker thread and its interval timer runs
// in the thread that made it, so a signal arrives while the program computes, as from a real kernel.
//
//   runSignals(tree, bundleFile, argv, seconds) -> { status, out }    status as sh gives it: 128 + a fatal signal
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The shared block: what is due (the interface's words), pending, the mask, a generation waits watch, then
// each signal's handler word and flags.
const DUE = 0, PEND = 2, MASK = 4, GEN = 6, HANDLER = 8, FLAGS = 80, WORDS = 152;
const RESTART = 0x10000000, RESETHAND = 0x80000000 | 0, IGNORED = new Set([17, 18, 23, 28]);

function signals(ctl) {
  /** Pending signals the mask lets through become due. */
  const promote = () => {
    for (let i = 0; i < 2; i++) for (let b = 0; b < 32; b++) {
      const bit = 1 << b, sig = 32 * i + b + 1;
      if (!(Atomics.load(ctl, PEND + i) & bit) || (Atomics.load(ctl, MASK + i) & bit)) continue;
      Atomics.and(ctl, PEND + i, ~bit);
      if (Atomics.load(ctl, FLAGS + sig) & RESETHAND) Atomics.store(ctl, HANDLER + sig, 0);
      Atomics.or(ctl, DUE + i, bit);
    }
    Atomics.add(ctl, GEN, 1); Atomics.notify(ctl, GEN);
  };
  /** `sig` sent to the process: true when it ends it. */
  const send = (sig) => {
    const h = Atomics.load(ctl, HANDLER + sig);
    if (h === 1 || (h === 0 && IGNORED.has(sig))) return false;
    if (h === 0) return true;
    Atomics.or(ctl, PEND + ((sig - 1) >> 5), 1 << ((sig - 1) & 31)); promote();
    return false;
  };
  return { promote, send };
}

export function runSignals(tree, bundle, argv, seconds = 20) {
  return new Promise((done) => {
    const ctl = new Int32Array(new SharedArrayBuffer(4 * WORDS)), { send } = signals(ctl);
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { tree, bundle, argv, ctl }, resourceLimits: { stackSizeMb: 8 } });
    let timer = null, end = null;
    const finish = (r) => { if (end) return; end = r; clearTimeout(limit); clearTimeout(timer); w.terminate().then(() => done(r)); };
    const limit = setTimeout(() => finish({ status: 'time limit', out: '' }), seconds * 1000);
    w.on('message', (m) => {
      if (m.timer !== undefined) { clearTimeout(timer); if (m.timer) timer = setTimeout(() => { if (send(14)) finish({ status: 142, out: '' }); }, m.timer); }
      else finish(m);
    });
    w.on('error', (e) => finish({ status: 'error', out: String(e.stack ?? e).slice(0, 600) }));
  });
}

if (!isMainThread && workerData?.ctl) {
  const { tree, bundle, argv, ctl } = workerData;
  const at = (f) => import(pathToFileURL(join(tree, f)).href);
  const [{ runBundle }, { nodeFsKernel }] = await Promise.all([at('src/hle.js'), at('src/host/nodefs-kernel.js')]);
  const K = nodeFsKernel({ argv, sleep: false }), base = K.sys.bind(K), v = new DataView(K.buf.buffer, K.buf.byteOffset, K.size);
  const { promote, send } = signals(ctl), off = (va) => (va >>> 0) - K.base;
  const text = (b) => (typeof b === 'string' ? b : Buffer.from(b ?? []).toString('latin1'));
  const died = (sig) => { parentPort.postMessage({ status: 128 + sig, out: text(K.stdout) }); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); };
  const due = () => Atomics.load(ctl, DUE) | Atomics.load(ctl, DUE + 1);
  /** Wait for a signal due, at most `ms`: false when the time ran out. */
  const wait = (ms = Infinity) => { const t = performance.now(); for (;;) { const g = Atomics.load(ctl, GEN); if (due()) return true; const left = ms - (performance.now() - t); if (left <= 0) return false; Atomics.wait(ctl, GEN, g, left); } };
  const restarts = () => { for (let s = 1; s <= 64; s++) if (Atomics.load(ctl, DUE + ((s - 1) >> 5)) & (1 << ((s - 1) & 31))) return !!(Atomics.load(ctl, FLAGS + s) & RESTART); return false; };
  let ends = 0;                                       // when the interval timer rings
  const arm = (ms) => { const left = ends ? Math.max(1, ends - performance.now()) : 0; ends = ms ? performance.now() + ms : 0; parentPort.postMessage({ timer: ms }); return left; };
  K.sigwords = ctl.subarray(DUE, DUE + 2);
  K.signals = () => [Atomics.exchange(ctl, DUE, 0), Atomics.exchange(ctl, DUE + 1, 0)];
  const setMask = (lo, hi) => { Atomics.store(ctl, MASK, lo); Atomics.store(ctl, MASK + 1, hi); };
  const mine = {
    3: (...a) => { const r = base(...a); if (r !== -11) return r; wait(); return restarts() ? -512 : -4; },
    27: (_t, _n, s) => Math.round(arm(s * 1000) / 1000),
    29: () => { wait(); return -4; },
    37: (_t, _n, _pid, sig) => { if (send(sig)) died(sig); return 0; },
    104: (_t, _n, _w, p) => { arm(v.getInt32(off(p) + 8, true) * 1000 + v.getInt32(off(p) + 12, true) / 1000); return 0; },
    162: (_t, _n, req, rem) => {
      const ms = v.getInt32(off(req), true) * 1000 + v.getInt32(off(req) + 4, true) / 1e6, t = performance.now();
      if (!wait(ms)) return 0;
      const left = Math.max(0, ms - (performance.now() - t));
      if (rem) { v.setInt32(off(rem), Math.floor(left / 1000), true); v.setInt32(off(rem) + 4, Math.floor((left % 1000) * 1e6), true); }
      return -4;
    },
    174: (_t, _n, sig, nu, old) => {
      if (old) { v.setInt32(off(old), Atomics.load(ctl, HANDLER + sig), true); v.setInt32(off(old) + 4, Atomics.load(ctl, FLAGS + sig), true); }
      if (nu) { Atomics.store(ctl, HANDLER + sig, v.getInt32(off(nu), true)); Atomics.store(ctl, FLAGS + sig, v.getInt32(off(nu) + 4, true)); }
      return 0;
    },
    175: (_t, _n, _how, nu, old) => {
      if (old) for (let i = 0; i < 2; i++) v.setInt32(off(old) + 4 * i, Atomics.load(ctl, MASK + i), true);
      if (nu) {
        setMask(v.getInt32(off(nu), true), v.getInt32(off(nu) + 4, true));
        for (let i = 0; i < 2; i++) { const m = Atomics.load(ctl, MASK + i); Atomics.or(ctl, PEND + i, Atomics.and(ctl, DUE + i, ~m) & m); }
        promote();
      }
      return 0;
    },
    176: (_t, _n, set) => { for (let i = 0; i < 2; i++) v.setInt32(off(set) + 4 * i, Atomics.load(ctl, PEND + i), true); return 0; },
    179: (_t, _n, set) => {
      const was = [Atomics.load(ctl, MASK), Atomics.load(ctl, MASK + 1)];
      setMask(v.getInt32(off(set), true), v.getInt32(off(set) + 4, true)); promote(); wait(); setMask(...was);
      return -4;
    },
  };
  K.sys = (top, n, ...a) => (mine[n] ? mine[n](top, n, ...a) : base(top, n, ...a));
  const status = runBundle(new Uint8Array(readFileSync(bundle)), { kernel: K });
  parentPort.postMessage({ status, out: text(K.stdout) });
}
