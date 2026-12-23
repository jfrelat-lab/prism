// gate-realloc.mjs — realloc grows a block in place when it can, as glibc does.
//
// The allocator's buckets (src/runtime/runtime.js makeLibc) reuse a freed block only at its exact
// rounded size, so a realloc that always copied made a block grown one element at a time cost the
// SUM of all its sizes. Chocolate Doom's midifile.c ReadTrack reallocs once per MIDI event; E1M1's
// music asked for some 360 MB of a 128 MB heap and the game stopped at the first level it loaded.
//
// Held here: the same pattern -- 3000 reallocs, 20 bytes at a time -- in an 8 MB machine keeps its
// address and its contents; a block that is NOT at the heap's frontier still moves, with its bytes,
// and without overlapping the neighbour that pinned it. The control runs the pattern through the
// realloc this file replaced (malloc, copy, free, over the same allocator): the block must move, every time. It fits
// all the same, since a full heap joins what was freed and uses it again (gate-run's heap-reuse) -- checked too.
//
//   node tools/gate-realloc.mjs
import { Module } from '../src/link/module.js';
import { makeMachine, finalizeHeap } from '../src/runtime/runtime.js';

const machine = () => { const M = makeMachine(new Module({ memory: 8 * 1024 * 1024 })); finalizeHeap(M); return M; };
let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };
const STEP = 20, COUNT = 3000;

/** Grow one block STEP bytes at a time, writing each new element; report whether it fit and held. */
const grow = (M, realloc) => {
  let p = 0, moved = 0;
  try {
    for (let i = 1; i <= COUNT; i++) {
      const q = realloc(p, i * STEP);
      if (p && q !== p) moved++;
      p = q;
      M.u8.fill(i & 0xff, p + (i - 1) * STEP, p + i * STEP);
    }
  } catch (e) { return { ok: false, why: e.message }; }
  for (let i = 1; i <= COUNT; i++) if (M.u8[p + (i - 1) * STEP] !== (i & 0xff)) return { ok: false, why: `element ${i} lost` };
  return { ok: true, moved };
};

{
  const M = machine();
  const r = grow(M, M.rt.realloc);
  check(r.ok && r.moved === 0, `${COUNT} reallocs of +${STEP} bytes at the frontier: kept in an 8 MB heap, never moved, contents intact${r.ok ? '' : ` (${r.why})`}`);
}
{
  const M = machine();
  const a = M.rt.malloc(40), b = M.rt.malloc(40);
  M.u8.fill(0xaa, a, a + 40); M.u8.fill(0xbb, b, b + 40);
  const a2 = M.rt.realloc(a, 400);
  const aKept = M.u8.subarray(a2, a2 + 40).every(x => x === 0xaa);
  M.u8.fill(0xcc, a2 + 40, a2 + 400);
  const bKept = M.u8.subarray(b, b + 40).every(x => x === 0xbb);
  check(a2 !== a && aKept && bKept, 'a block pinned by a neighbour moves, keeps its bytes, and the neighbour is untouched');
  const c = M.rt.malloc(20), c2 = M.rt.realloc(c, 24);   // both round to a 32-byte block
  check(c2 === c, 'growing within the 16-byte rounding keeps the address');
}
{
  const M = machine();
  // The realloc this gate guards against, verbatim in effect: always a new block, a copy, a free.
  const copying = (p, n) => {
    if (!p) return M.rt.malloc(n);
    const old = M.mod.dv.getUint32(p - 8, true);
    if (n <= old) return p;
    const q = M.rt.malloc(n);
    M.u8.copyWithin(q, p, p + old);
    M.rt.free(p);
    return q;
  };
  const r = grow(M, copying);
  check(r.moved === COUNT - 1, `control: a realloc that always copies moves the block each time (${r.moved ?? r.why})`);
  check(r.ok && COUNT * (COUNT + 1) / 2 * STEP > 8 << 20, `...and its ${(COUNT * (COUNT + 1) / 2 * STEP / 1e6).toFixed(0)} MB in all fit in 8, freed blocks joined and used again, contents intact${r.ok ? '' : ` (${r.why})`}`);
}

console.log(bad ? `\n${bad} check(s) failed` : '\nrealloc grows in place where it can and moves cleanly where it cannot');
process.exit(bad ? 1 : 0);
