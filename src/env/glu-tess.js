// glu-tess.js — GLU's tessellator for a program that reaches GLU through JavaScript entry points rather
// than compiling it: MIRAGE running an i386 binary whose libGLU.so.1 is src/env/glu.js (Debian's Blender
// 2.49b, whose FTGL draws polygon and outline fonts through it).
//
// A PRISM-compiled program gets GLU 9.0.2's libtess as C units beside its own (glu-c.js, the glu
// environment's `when`). This file runs THE SAME C -- glu-c.js's units, compiled by PRISM into a
// module of their own with its own memory, once, at the first gluNewTess -- so the triangles, their
// order and the combine calls are libtess's, not a JavaScript re-implementation's. Each entry point
// copies its arguments into that module (a vertex's three doubles; the program's vertex and polygon
// data pointers pass through as opaque numbers, which libtess never dereferences) and calls libtess.
//
// THE CALLBACKS are the program's functions, and a host such as MIRAGE cannot call one from inside a
// JavaScript call (the guest's CPU is not re-entered). So libtess's callbacks are recorded, never
// called, and every entry point ends by handing the host what it recorded, in order (`run(ops)`):
//
//   { which: 'begin' | 'edgeFlag' | 'vertex' | 'end' | 'error', fn, args, data }
//       call fn(...args), then (the *_DATA callbacks, `data` !== undefined) the polygon data as the
//       last argument: begin (type), edgeFlag (flag), vertex (vertexData), end (), error (errno)
//   { which: 'combine', fn, coords: [x, y, z], vertexData: [4], weights: [4], data, result: k }
//       the program's combine: coords (3 doubles), vertexData (4 pointers), weights (4 floats) and an
//       out-pointer, in the program's memory; what it stores through the out-pointer is combine result k
//
// A vertexData that is a combine's result is given as { combined: k }: libtess kept a stand-in for it
// (it needed a value at once, the program's comes when the host runs the combine), and the host puts
// the program's pointer in its place -- in a vertex callback, or in a later combine's vertexData. A
// combine whose program returns NULL is taken as one that returned a vertex: libtess decides at once
// whether a NULL needs GLU_TESS_NEED_COMBINE_CALLBACK, before the program has answered.
//
// `run` defaults to calling the functions through M.icall, a PRISM module's indirect call (what a test
// of these entry points from a PRISM-built program uses).

import { compileProgram, builtinHeaderResolver } from '../compile.js';
import { GL_HEADERS } from './headers-gl.js';
import { GLU_C } from './glu-c.js';

// GLU_TESS_BEGIN .. GLU_TESS_COMBINE_DATA (100100..100111), by name; the _DATA ones are 100106 onwards.
const WHICH = ['begin', 'vertex', 'end', 'error', 'edgeFlag', 'combine'];
const TOKEN = 0xf0000000;              // libtess's stand-in for combine result k: TOKEN + k
const MEMORY = 16 * 1024 * 1024;

let compiled = null;
/** libtess as its own PRISM module: compiled once, shared by every installation (each has its own tessellators). */
function libtess() {
  if (compiled) return compiled;
  const p = compileProgram(GLU_C, { resolve: builtinHeaderResolver(GL_HEADERS), memory: MEMORY });
  const fn = (n) => {
    const f = p.mod.funcs.get(n);
    if (!f?.fn) throw new Error(`glu-tess: libtess has no ${n}`);
    return (...a) => p.M.icall(f.addr, a);
  };
  compiled = { p, M: p.M, fn, scratch: p.M.rt.malloc(64) };
  return compiled;
}

export function installGluTess(M, { run = null } = {}) {
  const dv = () => M.mod.dv;
  let L = null;
  // the host's tessellator handle -> libtess's, and the program's callbacks of each, by `which` (0..11)
  const tesses = new Map();
  let ops = [], current = null, combined = 0;
  const lib = () => {
    if (L) return L;
    const c = libtess(), T = c.M.mod.dv;
    // One JavaScript function per callback kind, bound into libtess's module, recording into `ops` for the
    // tessellator being driven now (`current`). The plain ones are 0..5, the _DATA ones 6..11 (one more argument).
    const tok = (v) => ((v >>> 0) >= TOKEN ? { combined: (v >>> 0) - TOKEN } : v >>> 0);
    const record = (w) => (...a) => {
      const k = w % 6, withData = w >= 6, fn = current.cb[w];
      const data = withData ? a.pop() >>> 0 : undefined;
      if (WHICH[k] !== 'combine') {
        ops.push({ which: WHICH[k], fn, args: k === 1 ? [tok(a[0])] : a.map((x) => x >>> 0), data });
        return;
      }
      const [coords, vd, weights, out] = a, r = combined++;
      ops.push({ which: 'combine', fn, data, result: r,
        coords: [0, 1, 2].map((i) => T.getFloat64(coords + 8 * i, true)),
        vertexData: [0, 1, 2, 3].map((i) => tok(T.getUint32(vd + 4 * i, true))),
        weights: [0, 1, 2, 3].map((i) => T.getFloat32(weights + 4 * i, true)) });
      T.setUint32(out, TOKEN + r, true);
    };
    const bound = Array.from({ length: 12 }, (_, w) => c.p.mod.bindFunc(`__glu_tess_cb${w}`, record(w)).addr);
    L = { ...c, bound };
    return L;
  };
  const host = run ?? defaultRun(M);
  // Each entry point: libtess called on the tessellator, then what it recorded handed to the host.
  const drive = (t, call) => {
    const s = tesses.get(t >>> 0);
    if (!s) throw new Error(`glu-tess: 0x${(t >>> 0).toString(16)} is not a tessellator`);
    current = s; ops = [];
    let r;
    try { r = call(lib().fn, s.t); } finally { current = null; }
    const done = ops; ops = [];
    if (done.length) host(done);
    return r;
  };
  let nextHandle = 1;
  Object.assign(M.rt, {
    gluNewTess: () => {
      const t = lib().fn('gluNewTess')();
      if (!t) return 0;
      // The handle the program holds is a small number of ours, never dereferenced by it.
      const h = (0x7e000000 + nextHandle++) >>> 0;
      tesses.set(h, { t, cb: new Array(12).fill(0) });
      return h;
    },
    gluDeleteTess: (t) => { drive(t, (f, x) => f('gluDeleteTess')(x)); tesses.delete(t >>> 0); },
    gluTessCallback: (t, which, fn) => drive(t, (f, x) => {
      const w = (which | 0) - 100100;
      if (w < 0 || w > 11) return f('gluTessCallback')(x, which, 0);       // libtess reports GLU_INVALID_ENUM
      current.cb[w] = fn >>> 0;
      return f('gluTessCallback')(x, which, fn ? L.bound[w] : 0);
    }),
    gluTessProperty: (t, which, value) => drive(t, (f, x) => f('gluTessProperty')(x, which, value)),
    gluGetTessProperty: (t, which, out) => drive(t, (f, x) => {
      const s = L.scratch;
      f('gluGetTessProperty')(x, which, s);
      if (out) dv().setFloat64(out, L.M.mod.dv.getFloat64(s, true), true);
    }),
    gluTessNormal: (t, x, y, z) => drive(t, (f, h) => f('gluTessNormal')(h, x, y, z)),
    gluTessBeginPolygon: (t, data) => drive(t, (f, x) => f('gluTessBeginPolygon')(x, data >>> 0)),
    gluTessBeginContour: (t) => drive(t, (f, x) => f('gluTessBeginContour')(x)),
    gluTessVertex: (t, coords, data) => drive(t, (f, x) => {
      const s = L.scratch;
      for (let i = 0; i < 3; i++) L.M.mod.dv.setFloat64(s + 8 * i, dv().getFloat64(coords + 8 * i, true), true);
      return f('gluTessVertex')(x, s, data >>> 0);
    }),
    gluTessEndContour: (t) => drive(t, (f, x) => f('gluTessEndContour')(x)),
    gluTessEndPolygon: (t) => drive(t, (f, x) => f('gluTessEndPolygon')(x)),
    // GLU 1.1's, which libtess keeps (tess.c): a polygon begun with its first contour, the next, the end.
    gluBeginPolygon: (t) => drive(t, (f, x) => f('gluBeginPolygon')(x)),
    gluNextContour: (t, type) => drive(t, (f, x) => f('gluNextContour')(x, type)),
    gluEndPolygon: (t) => drive(t, (f, x) => f('gluEndPolygon')(x)),
  });
  return { tesses };
}

/** `run` for a PRISM module: each recorded call made through M.icall, combine results kept for what follows. */
export function defaultRun(M) {
  let scratch = 0;
  const results = [];
  return (ops) => {
    const dv = M.mod.dv;
    if (!scratch) scratch = M.rt.malloc(64);
    const val = (v) => (typeof v === 'object' ? results[v.combined] >>> 0 : v);
    for (const op of ops) {
      const extra = op.data === undefined ? [] : [op.data];
      if (op.which !== 'combine') { M.icall(op.fn, [...op.args.map(val), ...extra]); continue; }
      // coords at +0 (3 doubles), vertexData at +24 (4 pointers), weights at +40 (4 floats), the out-pointer's slot at +56
      op.coords.forEach((c, i) => dv.setFloat64(scratch + 8 * i, c, true));
      op.vertexData.forEach((d, i) => dv.setUint32(scratch + 24 + 4 * i, val(d), true));
      op.weights.forEach((w, i) => dv.setFloat32(scratch + 40 + 4 * i, w, true));
      dv.setUint32(scratch + 56, 0, true);
      M.icall(op.fn, [scratch, scratch + 24, scratch + 40, scratch + 56, ...extra]);
      results[op.result] = dv.getUint32(scratch + 56, true);
    }
  };
}
