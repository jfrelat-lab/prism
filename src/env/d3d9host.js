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
import { createD3D9, headlessAnswers } from './d3d9.js';
import { d3d9Com, recordD3D9 } from './d3d9-com.js';
import { guestOf } from '../runtime/guest.js';

// census(message, iface, method): a census of what the device model does not do. Without it, such a method throws
// ('d3d9: ...', or the shader translators' 'sm9: ...' and 'hlsl: ...') and the program stops; with it, the method answers D3DERR_NOTAVAILABLE for a Create*, S_OK
// otherwise (what it would have done is not done), the message is handed over and the program goes on -- one run
// of a test suite then maps every wall at once. Errors of any other kind still throw.
export function installD3D9(M, { gl = null, canvas = null, onPresent = () => {}, onUnlocked = null, census = null } = {}) {
  const g = gl ?? canvas?.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true }) ?? null;
  const G = guestOf(M);
  const state = { dev: null, d3d: null, presents: 0, calls: new Map() };
  state.d3d = g ? createD3D9({ gl: g, onPresent: () => onPresent(state), census: census && ((m) => census(m, 'IDirect3DDevice9', 'Create*Shader')) }) : recordD3D9(headlessAnswers);
  const com = d3d9Com(G, {
    model: () => state.d3d,
    method: (iface, name, fn) => G.entry(`${iface}::${name}`, (...a) => {
      state.calls.set(name, (state.calls.get(name) ?? 0) + 1);
      let r;
      if (!census) r = fn(...a);
      else {
        try { r = fn(...a); } catch (e) {
          const m = /^(d3d9|sm9|hlsl): ([\s\S]*)/.exec(e?.message ?? '');
          if (!m) throw e;
          census(m[1] === 'd3d9' ? m[2] : `${m[1]}: ${m[2]}`, iface, name);
          r = /^Create/.test(name) ? 0x8876086a : 0;
        }
      }
      return typeof r === 'number' && Number.isInteger(r) ? r | 0 : r;
    }),
    made: (dev) => { state.dev = dev; },
    // the x87 control word of src/asm/msvc-rt.js, which a program's fldcw and fnstcw reach
    fpuSetup: () => { M.x86.f.cw = 0x7f; },
    presented: () => { state.presents++; },
    onUnlocked: onUnlocked ?? undefined,
    // a surface's DC, from the C functions src/env/d3d9.c hands over (win32-gui.c's GDI, or 0 without it)
    getDC: (bits, w, h, pitch, bpp, r, g, b) => (state.gdi ? M.icall(state.gdi[0], [bits, w, h, pitch, bpp, r, g, b]) >>> 0 : 0),
    releaseDC: (dc) => { if (state.gdi) M.icall(state.gdi[1], [dc]); },
    // MIRAGE's windows only: win32.c's one window is the page's canvas, which has its own full screen
    fullScreen: (hwnd, focus, w, h, keep) => { if (state.gdi?.[4] && M.win32Host) M.icall(state.gdi[4], [hwnd, focus, w, h, keep ? 1 : 0]); },
    windowSize: (hwnd) => {
      const [w, h] = state.gdi?.[3] && hwnd ? [0, 1].map((i) => M.icall(state.gdi[3], [hwnd, i]) | 0) : [0, 0];
      return w > 0 && h > 0 ? { w, h } : undefined;
    },
    desktop: () => (state.gdi?.[2] ? { w: M.icall(state.gdi[2], [0]) | 0, h: M.icall(state.gdi[2], [1]) | 0 } : null),
  });
  state.com = com;
  M.rt.prism_d3d9_create = () => com.create9();
  M.rt.prism_d3d9_gdi = (get, release, metrics, client, full) => { state.gdi = get ? [get, release, metrics, client, full] : null; };
  M.d3d9 = state;
  return state;
}

export function d3d9Builtins(T) {
  return { prism_d3d9_create: { ret: T.ptr(T.VOID), params: [T.INT] }, prism_d3d9_gdi: { ret: T.VOID, params: [T.ptr(T.VOID), T.ptr(T.VOID), T.ptr(T.VOID), T.ptr(T.VOID), T.ptr(T.VOID)] } };
}
