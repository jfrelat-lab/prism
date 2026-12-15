// d3d9host.js — the `d3d9` environment: Direct3D 9's objects (src/env/d3d9-com.js, shared with MIRAGE-WIN32) for a
// program compiled by PRISM. Each method of each interface is a function of the program's (M.mod.bindFunc, through
// the guest's `entry`), so a vtable is a table of function addresses and `p->lpVtbl->Clear(p, ...)` calls into
// d3d9-com.js with the program's own arguments. src/env/d3d9.c is what is left in C: Direct3DCreate9, which asks
// prism_d3d9_create (below) for the IDirect3D9, and d3d9.dll for LoadLibrary and GetProcAddress.
//
// The device model is src/env/d3d9.js on WebGL 2 when there is a context; headless (Node, the texture gates) it is
// recordD3D9(), and every texture, surface and buffer is still the program's to lock and read back.
//
//   installD3D9(M, { gl, canvas, onPresent, onUnlocked })
//     gl: a WebGL2RenderingContext, or a canvas to take one from; neither: headless
//     onUnlocked(info): each texture level a program unlocks, with what it wrote ({ texture, face, level, width, height,
//       format, bits, pitch, bytes() }: d3d9-com.js's host.onUnlocked; .kkrieger's texture harness hashes them)
import { createD3D9 } from './d3d9.js';
import { d3d9Com, recordD3D9 } from './d3d9-com.js';
import { guestOf } from '../runtime/guest.js';

export function installD3D9(M, { gl = null, canvas = null, onPresent = () => {}, onUnlocked = null } = {}) {
  const g = gl ?? canvas?.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true }) ?? null;
  const G = guestOf(M);
  const state = { dev: null, d3d: null, presents: 0, calls: new Map() };
  state.d3d = g ? createD3D9({ gl: g, onPresent: () => onPresent(state) }) : recordD3D9();
  const com = d3d9Com(G, {
    model: () => state.d3d,
    method: (iface, name, fn) => G.entry(`${iface}::${name}`, (...a) => {
      state.calls.set(name, (state.calls.get(name) ?? 0) + 1);
      const r = fn(...a);
      return typeof r === 'number' && Number.isInteger(r) ? r | 0 : r;
    }),
    made: (dev) => { state.dev = dev; },
    presented: () => { state.presents++; },
    onUnlocked: onUnlocked ?? undefined,
  });
  state.com = com;
  M.rt.prism_d3d9_create = () => com.create9();
  M.d3d9 = state;
  return state;
}

export function d3d9Builtins(T) {
  return { prism_d3d9_create: { ret: T.ptr(T.VOID), params: [T.INT] } };
}
