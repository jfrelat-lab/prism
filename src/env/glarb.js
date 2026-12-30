// glarb.js — ARB_vertex_program and ARB_fragment_program in gl.js: the program objects, their parameters, the
// generic vertex attributes, and the draw. A draw with either program enabled goes to the GPU as it stands:
// the arrays' bytes (a buffer object's, or the program's memory) uploaded for the elements it names, the pair
// translated to GLSL ES (arbprog.js) and drawn by WebGL with the raster state gl.js applies to any draw --
// depth, stencil, blending, masks, scissor. The software rasteriser has no programmable stages, so there a
// program draw is refused by name.
//
// Doom 3's ARB2 path (renderer/draw_arb2.cpp) is what this is for: its interaction, shadow and post-process
// programs over vertex.attrib[8..11], seven texture units and cube maps.

import { guestOf } from '../runtime/guest.js';
import { parseProgram, linkPrograms, ArbError } from './arbprog.js';

const VP = 0x8620, FP = 0x8804;
const MAX_ENV = 256, MAX_LOCAL = 256, ATTRIBS = 16;

/**
 * `ctx` is gl.js's own: { s, M, gpuState, triangleIndices, layout, inBuffer, webgl(), upload(id, t), mul,
 * invert4, MODELVIEW, PROJECTION, TEXTURE_MATRIX, CULL_FACE }.
 */
export function makeArbPrograms(ctx) {
  const { s, M } = ctx;
  const G = guestOf(M);
  const newGroup = () => ({ programs: new Map(), next: 1 });
  const newBindings = () => ({
    bound: { [VP]: 0, [FP]: 0 },
    env: { [VP]: new Float32Array(4 * MAX_ENV), [FP]: new Float32Array(4 * MAX_ENV) },
    attribs: null,                                  // the bound vertex array object's (below)
    errorPos: -1, errorString: '',
  });
  const st = { ...newGroup(), ...newBindings(), links: new Map(), versions: 0 };
  /*
   * Vertex array objects (OpenGL 3.0, 2.10): each holds the generic arrays' pointers and enables and the
   * element array binding. Object 0 is the default one, what a program without VAOs draws from; binding
   * another swaps the arrays and gl.js's element buffer for its own.
   */
  const newArrays = () => Array.from({ length: ATTRIBS }, () => ({ on: false, size: 4, type: 0x1406, norm: false, stride: 0, n: 4, step: 16, ptr: 0, buffer: 0, offset: 0, value: [0, 0, 0, 1] }));
  const newContext = () => { const attribs = newArrays(); return { ...newBindings(), attribs, vaos: new Map([[0, { attribs, element: 0 }]]), vao: 0, nextVao: 1 }; };
  let vaos, vao, nextVao;
  const setContext = (c) => { ({ vaos, vao, nextVao } = c); for (const k of ['bound', 'env', 'attribs', 'errorPos', 'errorString']) st[k] = c[k]; };
  setContext(newContext());
  const bindVao = (id) => {
    const o = vaos.get(id);
    if (!o) throw new Error(`gl: glBindVertexArray: ${id} is not a vertex array object`);
    vaos.get(vao).element = s.elementBuffer;
    vao = id; st.attribs = o.attribs; s.elementBuffer = o.element;
  };
  const object = (target, id = st.bound[target]) => {
    let p = st.programs.get(id);
    if (!p) { p = { target, ir: null, version: 0, local: new Float32Array(4 * MAX_LOCAL) }; st.programs.set(id, p); }
    return p;
  };
  const four = (ptr, dbl = false) => [0, 1, 2, 3].map((k) => (dbl ? G.getf64(ptr + 8 * k) : G.getf32(ptr + 4 * k)));
  const setEnv = (target, i, v) => { if (i >= 0 && i < MAX_ENV) st.env[target].set(v, 4 * i); };
  const setLocal = (target, i, v) => { if (i >= 0 && i < MAX_LOCAL) object(target).local.set(v, 4 * i); };

  const api = {
    glGenProgramsARB: (n, out) => {
      for (let k = 0; k < n; k++) {
        while (st.programs.has(st.next)) st.next++;
        st.programs.set(st.next, null);
        G.set32(out + 4 * k, st.next++);
      }
    },
    glDeleteProgramsARB: (n, ids) => {
      for (let k = 0; k < n; k++) {
        const id = G.get32(ids + 4 * k);
        st.programs.delete(id);
        for (const t of [VP, FP]) if (st.bound[t] === id) st.bound[t] = 0;
      }
    },
    glIsProgramARB: (id) => (st.programs.get(id) ? 1 : 0),
    glBindProgramARB: (target, id) => {
      if (target !== VP && target !== FP) throw new Error(`gl: program target 0x${target.toString(16)}`);
      st.bound[target] = id;
      if (!st.programs.get(id)) st.programs.set(id, null);
      object(target, id);
    },
    /*
     * The text compiled now, as a driver does: an error leaves the program as it was and is reported where
     * the specification puts it, GL_PROGRAM_ERROR_POSITION_ARB and GL_PROGRAM_ERROR_STRING_ARB, which Doom 3
     * reads back after each load (draw_arb2.cpp R_LoadARBProgram).
     */
    glProgramStringARB: (target, _format, len, ptr) => {
      const bytes = G.copyIn(ptr, len);
      const text = String.fromCharCode(...bytes);
      try {
        const ir = parseProgram(text);
        if (ir.kind !== (target === VP ? 'vertex' : 'fragment')) throw new ArbError(`a ${ir.kind} program given to the ${target === VP ? 'vertex' : 'fragment'} target`, 0);
        const p = object(target);
        p.ir = ir; p.version = ++st.versions;       // unlike any other program's, of the same name in another context too (linkOf)
        if (target === VP) s.vertexProgramLoaded = true;   // gl.js vertexWork
        st.errorPos = -1; st.errorString = '';
      } catch (e) {
        if (!(e instanceof ArbError)) throw e;
        st.errorPos = e.pos ?? 0; st.errorString = e.message;
        console.warn(`gl: glProgramStringARB: ${e.message} (at ${e.pos})`);
      }
    },
    glProgramEnvParameter4fARB: (target, i, x, y, z, w) => setEnv(target, i, [x, y, z, w]),
    glProgramEnvParameter4dARB: (target, i, x, y, z, w) => setEnv(target, i, [x, y, z, w]),
    glProgramEnvParameter4fvARB: (target, i, p) => setEnv(target, i, four(p)),
    glProgramEnvParameter4dvARB: (target, i, p) => setEnv(target, i, four(p, true)),
    glProgramLocalParameter4fARB: (target, i, x, y, z, w) => setLocal(target, i, [x, y, z, w]),
    glProgramLocalParameter4dARB: (target, i, x, y, z, w) => setLocal(target, i, [x, y, z, w]),
    glProgramLocalParameter4fvARB: (target, i, p) => setLocal(target, i, four(p)),
    glProgramLocalParameter4dvARB: (target, i, p) => setLocal(target, i, four(p, true)),
    glGetProgramEnvParameterfvARB: (target, i, out) => { for (let k = 0; k < 4; k++) G.setf32(out + 4 * k, st.env[target][4 * i + k]); },
    glGetProgramLocalParameterfvARB: (target, i, out) => { for (let k = 0; k < 4; k++) G.setf32(out + 4 * k, object(target).local[4 * i + k]); },
    // The limits a GL 2.0-class card answered; under the native limits, always (one translation, no fallback).
    glGetProgramivARB: (target, pname, out) => {
      const p = object(target);
      const v = {
        0x8627: 0, 0x8677: st.bound[target], 0x8876: 0x8875,                      // LENGTH, BINDING, FORMAT (ASCII)
        0x88b6: 1,                                                                  // UNDER_NATIVE_LIMITS
        0x88a0: p.ir?.insts.length ?? 0, 0x88a2: p.ir?.insts.length ?? 0,           // INSTRUCTIONS, NATIVE_INSTRUCTIONS
        0x88a1: 4096, 0x88a3: 4096, 0x88a5: 32, 0x88a7: 32, 0x88ad: 16, 0x88af: 16, // MAX_*: instructions, temporaries, attributes
        0x88b4: MAX_LOCAL, 0x88b5: MAX_ENV, 0x88a9: 96, 0x88ab: 96,                  // MAX_LOCAL/ENV_PARAMETERS, MAX_PARAMETERS
      }[pname] ?? 0;
      G.set32(out, v);
    },
    glVertexAttribPointerARB: (i, size, type, norm, stride, ptr) => {
      if (i >= ATTRIBS) throw new Error(`gl: vertex attribute ${i}`);
      Object.assign(st.attribs[i], { size, type, norm: !!norm, stride, ...ctx.layout(type, size, stride), ...ctx.inBuffer(ptr) });
    },
    glEnableVertexAttribArrayARB: (i) => { st.attribs[i].on = true; },
    glDisableVertexAttribArrayARB: (i) => { st.attribs[i].on = false; },
    glGenVertexArrays: (n, out) => {
      for (let k = 0; k < n; k++) {
        while (vaos.has(nextVao)) nextVao++;
        vaos.set(nextVao, { attribs: newArrays(), element: 0 });
        G.set32(out + 4 * k, nextVao++);
      }
    },
    glBindVertexArray: (id) => bindVao(id >>> 0),
    glDeleteVertexArrays: (n, ids) => {
      for (let k = 0; k < n; k++) {
        const id = G.get32(ids + 4 * k);
        if (!id || !vaos.has(id)) continue;
        if (id === vao) bindVao(0);             // deleting the bound object binds 0 (2.10)
        vaos.delete(id);
      }
    },
    glIsVertexArray: (id) => (id && vaos.has(id >>> 0) ? 1 : 0),
    glVertexAttrib4fARB: (i, x, y, z, w) => { st.attribs[i].value = [x, y, z, w]; },
    glVertexAttrib4fvARB: (i, p) => { st.attribs[i].value = four(p); },
    // The current value of an attribute with fewer components: the rest are 0, 0, 1 (GL 2.0 2.7).
    glVertexAttrib1fARB: (i, x) => { st.attribs[i].value = [x, 0, 0, 1]; },
    glVertexAttrib2fARB: (i, x, y) => { st.attribs[i].value = [x, y, 0, 1]; },
    glVertexAttrib3fARB: (i, x, y, z) => { st.attribs[i].value = [x, y, z, 1]; },
    glVertexAttrib1fvARB: (i, p) => { st.attribs[i].value = [G.getf32(p), 0, 0, 1]; },
    glVertexAttrib2fvARB: (i, p) => { st.attribs[i].value = [G.getf32(p), G.getf32(p + 4), 0, 1]; },
    glVertexAttrib3fvARB: (i, p) => { st.attribs[i].value = [G.getf32(p), G.getf32(p + 4), G.getf32(p + 8), 1]; },
  };
  for (const n of [1, 2, 3, 4]) for (const v of ['', 'v']) api[`glVertexAttrib${n}f${v}`] = api[`glVertexAttrib${n}f${v}ARB`];
  /*
   * A generic attribute's array state and current value (GL 2.0, 6.1.14, table 6.7): ENABLED, SIZE,
   * STRIDE as given, TYPE, NORMALIZED, BUFFER_BINDING, CURRENT_VERTEX_ATTRIB; and its pointer, the
   * offset into the buffer bound when it was set, else the program's own address.
   */
  const attribute = (i, pname) => {
    const a = st.attribs[i];
    if (!a) { s.error ||= 0x0501; return null; }
    const v = { 0x8622: [+a.on], 0x8623: [a.size], 0x8624: [a.stride], 0x8625: [a.type], 0x886a: [+a.norm], 0x889f: [a.buffer], 0x8626: a.value, 0x88fe: [a.divisor ?? 0], 0x88fd: [0] }[pname];
    if (!v) s.error ||= 0x0500;
    return v;
  };
  api.glGetVertexAttribfvARB = (i, pname, out) => attribute(i, pname)?.forEach((v, k) => G.setf32(out + 4 * k, v));
  api.glGetVertexAttribivARB = (i, pname, out) => attribute(i, pname)?.forEach((v, k) => G.set32(out + 4 * k, pname === 0x8626 ? Math.round(v) : v));
  api.glGetVertexAttribPointervARB = (i, pname, out) => {
    const a = st.attribs[i];
    if (!a) { s.error ||= 0x0501; return; }
    if (pname !== 0x8645) { s.error ||= 0x0500; return; }   // VERTEX_ATTRIB_ARRAY_POINTER
    G.set32(out, a.buffer ? a.offset : a.ptr);
  };
  for (const n of ['fv', 'iv', 'Pointerv']) api[`glGetVertexAttrib${n}`] = api[`glGetVertexAttrib${n}ARB`];
  // the GL 2.0 names of the shared entry points, as a 2.0 driver exports them beside the ARB ones
  api.glVertexAttribPointer = api.glVertexAttribPointerARB;
  api.glEnableVertexAttribArray = api.glEnableVertexAttribArrayARB;
  api.glDisableVertexAttribArray = api.glDisableVertexAttribArrayARB;

  const current = (target) => (s.caps.has(target) ? st.programs.get(st.bound[target])?.ir && object(target) : null) || null;
  /** Whether a draw now is a program draw. */
  const active = () => !!(current(VP) || current(FP));

  const pad = (v, w = 1) => [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? w];
  // Unit 0's current coordinate as given: gl.js keeps it divided by its q.
  const tex0 = () => { const t = s.tex, q = t[3] ?? 1; return [t[0] * q, t[1] * q, (t[2] ?? 0) * q, q]; };
  // What feeds each input the pair reads: an enabled array, or the current value of an array that is off.
  function sourceOf(name) {
    const A = s.arrays;
    if (name === 'pos') return st.attribs[0].on ? { a: st.attribs[0], norm: st.attribs[0].norm } : { a: A.vertex, norm: false };
    if (name === 'col') return A.color.on ? { a: A.color, norm: true } : { c: pad(s.colour) };
    if (name === 'col2') return { c: [0, 0, 0, 1] };
    if (name === 'nrm') return A.normal.on ? { a: A.normal, norm: true } : { c: pad(s.normal, 1) };
    if (name === 'fog') return { c: [0, 0, 0, 1] };
    let m = /^tc(\d+)$/.exec(name);
    if (m) {
      const k = +m[1], a = k === 0 ? A.tex : s.units[k]?.array;
      if (a?.on) return { a, norm: false };
      return { c: k === 0 ? tex0() : pad(s.units[k]?.coord ?? [0, 0, 0, 1], 1) };
    }
    m = /^att(\d+)$/.exec(name);
    if (m) { const g = st.attribs[+m[1]]; return g.on ? { a: g, norm: g.norm } : { c: g.value }; }
    throw new Error(`gl: program input ${name}`);
  }

  const f32 = (m) => Float32Array.from(m);
  const transpose = (m) => { const t = new Float64Array(16); for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) t[c * 4 + r] = m[r * 4 + c]; return t; };
  /*
   * A matrix a program reads, worked out again only when a stack top it depends on is another: the stacks'
   * tops are replaced, never written in place (gl.js setTop), and Doom 3 reads the same mvp for many draws.
   */
  const matMemo = new Map();
  function matrixValue(name) {
    const mv = s.stacks[ctx.MODELVIEW].at(-1), pr = s.stacks[ctx.PROJECTION].at(-1);
    let e = matMemo.get(name);
    if (!e) { e = { re: /^(modelview|projection|mvp|texture)(\d*)(?:_(inverse|transpose|invtrans))?$/.exec(name), mv: null, pr: null, tm: null, v: null }; matMemo.set(name, e); }
    const m = e.re, tm = +m[2] ? s.units[+m[2]].matrix.at(-1) : s.stacks[ctx.TEXTURE_MATRIX].at(-1);
    if (e.v && e.mv === mv && e.pr === pr && e.tm === tm) return e.v;
    let v = m[1] === 'modelview' ? mv : m[1] === 'projection' ? pr : m[1] === 'mvp' ? ctx.mul(pr, mv) : tm;
    if (m[3] === 'inverse') v = ctx.invert4(v);
    else if (m[3] === 'transpose') v = transpose(v);
    else if (m[3] === 'invtrans') v = transpose(ctx.invert4(v));
    e.mv = mv; e.pr = pr; e.tm = tm;
    return e.v = f32(v);
  }

  const linkOf = (vp, fp) => {
    const key = `${vp ? `${st.bound[VP]}.${vp.version}` : '-'}|${fp ? `${st.bound[FP]}.${fp.version}` : '-'}`;
    let link = st.links.get(key);
    if (!link) { link = linkPrograms(vp?.ir ?? null, fp?.ir ?? null); link.key = key; st.links.set(key, link); }
    return link;
  };
  /*
   * glBegin..glEnd under a program: at each glVertex the inputs the pair reads, four floats each, then one draw
   * of them. The generic attributes a vertex program reads by number are their current values, attribute 0 the
   * vertex itself.
   */
  let immLink = null, immData = [], immCount = 0;
  function immediateVertex(x, y, z, w) {
    if (!immCount) immLink = linkOf(current(VP), current(FP));
    for (const name of immLink.inputs) {
      const m = /^(tc|att)(\d+)$/.exec(name);
      const v = name === 'pos' || name === 'att0' ? [x, y, z, w] : name === 'col' ? pad(s.colour) : name === 'nrm' ? pad(s.normal, 1)
        : m?.[1] === 'tc' ? (m[2] === '0' ? tex0() : pad(s.units[+m[2]]?.coord ?? [0, 0, 0, 1], 1)) : m ? st.attribs[+m[2]].value : [0, 0, 0, 1];
      immData.push(v[0], v[1], v[2], v[3]);
    }
    immCount++;
  }
  function endImmediate(mode) {
    const n = immCount, data = immData, link = immLink;
    immCount = 0; immData = [];
    if (!n) return;
    const webgl = ctx.webgl();
    if (!webgl) throw new Error(NO_STAGES);
    const tri = ctx.elementTriangles(mode, n, Object.assign((i) => i, { first: 0 }), false);   // in order, as glDrawArrays: Mesa cuts those quads its own way
    if (!tri) throw new Error(`gl: primitive 0x${mode.toString(16)} under an ARB program is not implemented`);
    if (!tri.length) return;
    const stride = 16 * link.inputs.length;
    const attribs = link.inputs.map((_, loc) => ({ loc, size: 4, type: 0x1406, norm: false, stride, range: 0, offset: 16 * loc }));
    finish(webgl, link, [new Uint8Array(Float32Array.from(data).buffer)], attribs, [], n < 65536 ? Uint16Array.from(tri) : Uint32Array.from(tri), tri.length);
  }

  const NO_STAGES = 'gl: ARB vertex and fragment programs need the WebGL rasteriser (the software one has no programmable stages)';
  function draw(mode, count, indexAt) {
    const webgl = ctx.webgl();
    if (!webgl) throw new Error(NO_STAGES);
    const link = linkOf(current(VP), current(FP));
    const consts = [], arrays = [];
    link.inputs.forEach((name, loc) => {
      const src = sourceOf(name);
      if (src.c) consts.push({ loc, value: src.c }); else arrays.push({ loc, a: src.a, norm: src.norm });
    });
    /*
     * Every array in a buffer object WebGL can point at as it is: the buffers' copies on the GPU, brought up to
     * date where glBufferData/glBufferSubData changed them, and the indices unchanged. Doom 3's vertex cache is
     * such buffers, and copying each draw's span of them up again was most of what its draws cost.
     */
    const resident = arrays.length && arrays.every(({ a }) => a.buffer && s.buffers.has(a.buffer) && a.offset % a.n === 0 && a.step % a.n === 0 && a.step <= 255);
    const run = resident ? ctx.arrayRun(mode, count, indexAt) : null;
    const tri = run ? null : ctx.elementTriangles(mode, count, indexAt, false);
    if (!run && !tri) throw new Error(`gl: primitive 0x${mode.toString(16)} under an ARB program is not implemented`);
    if (run ? !run.triangles : !tri.length) return;
    // The lowest and highest index, for what is uploaded and rebased below; indices into buffers go as they are.
    const typed = tri instanceof Uint16Array || tri instanceof Uint32Array;
    let lo = Infinity, hi = -1;
    if (tri && !(resident && typed)) for (let k = 0; k < tri.length; k++) { const i = tri[k]; if (i < lo) lo = i; if (i > hi) hi = i; }
    if (resident) {
      const attribs = arrays.map(({ loc, a, norm }) => ({ loc, size: a.size, type: a.type, norm, stride: a.step, offset: a.offset, resident: { id: a.buffer, b: s.buffers.get(a.buffer) } }));
      const indices = run ?? (typed ? tri : hi < 65536 ? Uint16Array.from(tri) : Uint32Array.from(tri));
      finish(webgl, link, [], attribs, consts, indices, run ? 3 * run.triangles : tri.length);
      return;
    }
    // Each array's span for those elements; neighbouring spans (interleaved arrays) uploaded once.
    const spans = [];
    for (const { loc, a, norm } of arrays) {
      const base = a.ptr;
      spans.push({ loc, a, norm, start: base + lo * a.step, end: base + hi * a.step + a.size * a.n });
    }
    spans.sort((x, y) => x.start - y.start);
    const ranges = [];
    for (const sp of spans) {
      const r = ranges.at(-1);
      if (r && sp.start <= r.end + 256) { r.end = Math.max(r.end, sp.end); r.spans.push(sp); } else ranges.push({ start: sp.start, end: sp.end, spans: [sp] });
    }
    const uploads = [], attribs = [];
    ranges.forEach((r, i) => {
      const base = r.start - r.start % 4;
      uploads.push(ctx.arrayBytes(base, r.end - base));
      for (const sp of r.spans) attribs.push({ loc: sp.loc, size: sp.a.size, type: sp.a.type, norm: sp.norm, stride: sp.a.step, range: i, offset: sp.start - base });
    });
    const indices = hi - lo < 65536 ? new Uint16Array(tri.length) : new Uint32Array(tri.length);
    for (let i = 0; i < tri.length; i++) indices[i] = tri[i] - lo;
    finish(webgl, link, uploads, attribs, consts, indices, tri.length);
  }
  // The rest of a program draw: textures, uniforms, and the draw itself.
  function finish(webgl, link, uploads, attribs, consts, indices, n) {
    const vp = current(VP), fp = current(FP);
    // the textures of the fragment program's units, uploaded first if they changed
    const textures = [];
    for (const [u, target] of link.samplers) {
      const cube = target === 'CUBE';
      const id = cube ? (u ? s.units[u].boundCube : s.boundCube) : (u ? s.units[u].bound : s.bound);
      const t = id ? s.textures.get(id) : null;
      if (t && (cube ? !t.cube : t.cube)) throw new Error(`gl: texture ${id} on unit ${u} is not a ${cube ? 'cube map' : '2D texture'}`);
      if (t && t.dirty && !t.gpuOwned) { ctx.upload(id, t); t.dirty = false; }
      textures.push({ unit: u, cube, id: t ? id : 0, params: t ? [t.min, t.mag, t.wrapS, t.wrapT] : null });
    }
    const uniforms = {
      envV: st.env[VP].subarray(0, 4 * link.env.vertex), envF: st.env[FP].subarray(0, 4 * link.env.fragment),
      localV: vp ? vp.local.subarray(0, 4 * link.local.vertex) : null, localF: fp ? fp.local.subarray(0, 4 * link.local.fragment) : null,
      matrices: Object.fromEntries(link.matrices.map((m) => [m, matrixValue(m)])),
    };
    webgl.drawProgram(ctx.rasterState(), link, uploads, attribs, consts, indices, uniforms, textures,
      s.caps.has(ctx.CULL_FACE) ? [s.cullFace, s.frontFace] : null);
    s.stats.triangles += n / 3; s.stats.gpuDraws++;
  }

  /*
   * The texture each 2D sampler names by its unit (glUniform1i), whatever unit glActiveTexture left
   * current: Craft's block shader reads unit 0 (its atlas) and unit 2 (the sky, for its fog), its text
   * shader unit 1 or 3. Each goes to WebGL at 8 + its unit, as an ARB program's do. An array of samplers is
   * one entry per element, `name[k]`: glUniform1iv on the array gives element k values[k] (libGDX's
   * TextureArraySpriteBatch), glUniform1i on `name[k]` that element alone.
   */
  function samplerTextures(program) {
    const textures = [];
    for (const name of program.samplers ?? []) {
      const whole = (program.values.get(name) ?? program.values.get(`${name}[0]`))?.values ?? [], n = Math.max(1, whole.length);
      for (let k = 0; k < n; k++) {
        const own = k ? program.values.get(`${name}[${k}]`)?.values?.[0] : undefined;
        const u = own ?? whole[k] ?? 0;
        if (u < 0 || u >= s.units.length) continue;
        const id = u ? s.units[u].bound : s.bound, t = id ? s.textures.get(id) : null;
        if (t && t.dirty && !t.gpuOwned) { ctx.upload(id, t); t.dirty = false; }
        textures.push({ name: k ? `${name}[${k}]` : name, unit: u, id: t ? id : 0, params: t ? [t.min, t.mag, t.wrapS, t.wrapT] : null });
      }
    }
    return textures;
  }

  /*
   * A draw under a GLSL program whose vertex shader is a core one (glsl.js `generic`): each attribute it
   * declares fed from the generic array at its location, or that array's current value when it is off,
   * and drawn by WebGL with the program and gl.js's raster state, as draw() does for an ARB pair.
   */
  function drawGeneric(program, mode, count, indexAt) {
    const webgl = ctx.webgl();
    if (!webgl) throw new Error('gl: GLSL programs are drawn by the WebGL rasteriser only');
    /*
     * Every enabled array in a buffer object: WebGL points at the buffers' copies on the GPU (as draw() does for
     * an ARB pair) with the elements as they are, instead of the span copied up again at each draw -- Craft's
     * 441 chunks are each a buffer drawn every frame, by glDrawArrays: no list of indices either.
     */
    const on = program.attributes.map(({ loc }) => ({ loc, a: st.attribs[loc] }));
    const resident = on.some(({ a }) => a.on) && on.every(({ a }) => !a.on || (a.buffer && s.buffers.has(a.buffer) && a.offset % a.n === 0 && a.step % a.n === 0 && a.step <= 255));
    const fromBuffers = (indices, prim, triangles) => {
      const consts = [], attribs = [];
      for (const { loc, a } of on) {
        if (!a.on) consts.push({ loc, value: a.value });
        else attribs.push({ loc, size: a.size, type: a.type, norm: a.norm, stride: a.step, offset: a.offset, resident: { id: a.buffer, b: s.buffers.get(a.buffer) } });
      }
      webgl.drawGeneric(ctx.gpuState(), [], attribs, consts, indices, samplerTextures(program), prim);
      s.stats.triangles += triangles;
      s.stats.gpuDraws++;
    };
    const run = resident ? ctx.arrayRun(mode, count, indexAt) : null;
    if (run) { if (run.triangles) fromBuffers(run, 'triangles', run.triangles); return; }
    /*
     * Points and lines are WebGL's own, whose vertices the program's shader places: GL_LINES as they are,
     * a strip or a loop as its segments; a line wider than a pixel is drawn as quads (drawWide), WebGL2
     * having none. Craft's crosshair (4 pixels wide) and its block outline are GL_LINES.
     */
    let prim = 'triangles', tri;
    if (mode >= 0 && mode <= 3) {
      prim = mode === 0 ? 'points' : 'lines';
      tri = [];
      const el = new Uint32Array(count);
      for (let i = 0; i < count; i++) el[i] = indexAt(i);
      if (mode === 0) tri = Array.from(el);
      else if (mode === 1) for (let i = 0; i + 1 < count; i += 2) tri.push(el[i], el[i + 1]);
      else {
        for (let i = 0; i + 1 < count; i++) tri.push(el[i], el[i + 1]);
        if (mode === 2 && count > 2) tri.push(el[count - 1], el[0]);
      }
    } else tri = ctx.elementTriangles(mode, count, indexAt, false);
    if (!tri) throw new Error(`gl: primitive 0x${mode.toString(16)} under a GLSL program is not implemented`);
    if (!tri.length) return;
    let lo = Infinity, hi = -1;
    for (const i of tri) { if (i < lo) lo = i; if (i > hi) hi = i; }
    // The indices go to WebGL less the lowest, so that only the span drawn is uploaded -- unless the shader
    // reads gl_VertexID, which is the index itself (GL 3.3, 11.1.3.9).
    if (program.vertexId) lo = 0;
    const width = Math.round(s.lineWidth);
    if (prim === 'lines' && width > 1 && program.wideVertex) { drawWide(webgl, program, tri, lo, hi, width); return; }
    const consts = [], spans = [];
    if (resident) {
      fromBuffers(tri instanceof Uint16Array || tri instanceof Uint32Array ? tri : hi < 65536 ? Uint16Array.from(tri) : Uint32Array.from(tri), prim, prim === 'triangles' ? tri.length / 3 : 0);
      return;
    }
    for (const { loc } of program.attributes) {
      const a = st.attribs[loc];
      if (!a.on) { consts.push({ loc, value: a.value }); continue; }
      const base = a.ptr;
      spans.push({ loc, a, norm: a.norm, start: base + lo * a.step, end: base + hi * a.step + a.size * a.n });
    }
    spans.sort((x, y) => x.start - y.start);
    const ranges = [];
    for (const sp of spans) {
      const r = ranges.at(-1);
      if (r && sp.start <= r.end + 256) { r.end = Math.max(r.end, sp.end); r.spans.push(sp); } else ranges.push({ start: sp.start, end: sp.end, spans: [sp] });
    }
    const uploads = [], attribs = [];
    ranges.forEach((r, i) => {
      const base = r.start - r.start % 4;
      uploads.push(ctx.arrayBytes(base, r.end - base));
      for (const sp of r.spans) attribs.push({ loc: sp.loc, size: sp.a.size, type: sp.a.type, norm: sp.norm, stride: sp.a.step, range: i, offset: sp.start - base });
    });
    const indices = hi - lo < 65536 ? new Uint16Array(tri.length) : new Uint32Array(tri.length);
    for (let i = 0; i < tri.length; i++) indices[i] = tri[i] - lo;
    webgl.drawGeneric(ctx.gpuState(), uploads, attribs, consts, indices, samplerTextures(program), prim);
    if (prim === 'triangles') s.stats.triangles += tri.length / 3;
    s.stats.gpuDraws++;
  }

  /*
   * The segments `tri` (index pairs) of a line `width` pixels wide under a GLSL program: each enabled
   * array's bytes for the near then the far endpoint of every segment, gathered here, for the program's
   * wide variant to widen on the GPU (gl.js drawWide).
   */
  function drawWide(webgl, program, tri, lo, hi, width) {
    const segs = tri.length / 2, consts = [], attribs = [];
    for (const { loc } of program.attributes) {
      const a = st.attribs[loc];
      if (!a.on) { consts.push({ loc, value: a.value }); continue; }
      const len = a.size * a.n, vb = (len + 3) & ~3, base = a.ptr + lo * a.step;
      const span = ctx.arrayBytes(base, (hi - lo) * a.step + len), bytes = new Uint8Array(segs * 2 * vb);
      for (let k = 0; k < tri.length; k++) { const at = (tri[k] - lo) * a.step; bytes.set(span.subarray(at, at + len), k * vb); }
      attribs.push({ loc, size: a.size, type: a.type, norm: a.norm, vb, bytes });
    }
    webgl.drawWide(ctx.gpuState(), attribs, consts, segs, samplerTextures(program), width);
    s.stats.gpuDraws++;
  }

  return { api, active, draw, immediateVertex, endImmediate, drawGeneric, state: st, vertexArray: () => vao,
    errorPosition: () => st.errorPos, errorString: () => st.errorString,
    // What a group of contexts shares and what is one context's own (gl.js useContext).
    newGroup, newContext,
    get group() { return { programs: st.programs, next: st.next }; },
    set group(g) { st.programs = g.programs; st.next = g.next; },
    get context() { const { bound, env, attribs, errorPos, errorString } = st; return { bound, env, attribs, errorPos, errorString, vaos, vao, nextVao }; },
    set context(c) { setContext(c); },
  };
}
