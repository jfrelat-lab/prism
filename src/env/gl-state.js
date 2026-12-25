// gl-state.js — a WebGL 2 context that is not asked again for what it already has.
//
// Each WebGL call goes to the browser's GPU process, one that changes nothing included: of the 80,757 calls of a frame of
// Debris (1485 draws), 58,355 did not. stateCached(gl).g is the context, its bindings and state held here: a call that
// sets what is set returns at once. The active texture unit and the vertex array are set when a call needs them, not
// when they are named.
//
// Everything must go through `g`. Whoever hands the context itself to somebody else calls forget() afterwards; one
// cache serves all the users of a context.

const caches = new WeakMap();
const same = (a, b) => { if (!a || a.length !== b.length) return false; for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false; return true; };

export function stateCached(gl) {
  if (caches.has(gl)) return caches.get(gl);
  const g = {}, call = {};
  const chain = []; for (let p = gl; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) chain.push(p);
  for (const p of chain) for (const n of Object.getOwnPropertyNames(p)) {
    if (n in g || n === 'constructor') continue;
    if (/^[A-Z][A-Z0-9_]*$/.test(n)) { g[n] = gl[n]; continue; }
    if (typeof gl[n] === 'function') g[n] = call[n] = gl[n].bind(gl);
    else Object.defineProperty(g, n, { get: () => gl[n], set: (v) => { gl[n] = v; }, enumerable: true });       // drawingBufferWidth, canvas...
  }

  let state, caps, units, unit, wantUnit, vaos, vao, wantVao, array, readFb, drawFb, bufs, params;
  const uniforms = new WeakMap(), SCREEN = {};
  function reset() {
    state = new Map(); caps = new Map(); units = []; unit = undefined; wantUnit = undefined; vaos = new Map(); vao = undefined; wantVao = undefined;
    array = readFb = drawFb = undefined; bufs = new WeakMap(); params = new WeakMap();
  }
  reset();
  const useUnit = () => { if (wantUnit !== undefined && unit !== wantUnit) call.activeTexture(unit = wantUnit); };
  const useVao = () => { if (wantVao !== undefined && vao !== wantVao) call.bindVertexArray(vao = wantVao); let v = vaos.get(vao); if (!v) vaos.set(vao, v = { element: undefined, on: [], div: [], at: [] }); return v; };

  const forget = () => { useUnit(); useVao(); reset(); };

  // One value a name, or a name and its first argument (a face; a texture unit).
  for (const n of ['viewport', 'scissor', 'depthRange', 'depthFunc', 'depthMask', 'colorMask', 'cullFace', 'frontFace', 'blendColor', 'blendFunc', 'blendFuncSeparate', 'blendEquation',
    'blendEquationSeparate', 'polygonOffset', 'stencilMask', 'stencilFunc', 'stencilOp', 'clearColor', 'clearDepth', 'clearStencil', 'useProgram']) {
    // The short forms set what the long ones do.
    const others = { blendFunc: ['blendFuncSeparate'], blendFuncSeparate: ['blendFunc'], blendEquation: ['blendEquationSeparate'], blendEquationSeparate: ['blendEquation'],
      stencilMask: ['stencilMaskSeparate'], stencilFunc: ['stencilFuncSeparate'], stencilOp: ['stencilOpSeparate'] }[n] ?? [];
    g[n] = (...a) => { if (same(state.get(n), a)) return; state.set(n, a); for (const o of others) { state.delete(o); state.delete(o + gl.FRONT); state.delete(o + gl.BACK); } call[n](...a); };
  }
  for (const [n, short] of [['stencilMaskSeparate', 'stencilMask'], ['stencilFuncSeparate', 'stencilFunc'], ['stencilOpSeparate', 'stencilOp']]) {
    g[n] = (...a) => { const k = a[0] === gl.FRONT || a[0] === gl.BACK ? n + a[0] : null; if (k && same(state.get(k), a)) return;
      if (k) state.set(k, a); else { state.delete(n + gl.FRONT); state.delete(n + gl.BACK); } state.delete(short); call[n](...a); };
  }
  g.enable = (c) => { if (caps.get(c) === true) return; caps.set(c, true); call.enable(c); };
  g.disable = (c) => { if (caps.get(c) === false) return; caps.set(c, false); call.disable(c); };

  g.activeTexture = (u) => { wantUnit = u; };
  g.bindTexture = (target, t) => {
    if (wantUnit === undefined) { call.bindTexture(target, t); return; }
    const u = units[wantUnit] ??= new Map();
    if (u.get(target) === t) return;
    useUnit(); u.set(target, t); call.bindTexture(target, t);
  };
  // What works on the texture bound to the active unit.
  for (const n of Object.keys(call)) if (/^(tex|compressedTex|copyTex|generateMipmap|getTexParameter)/.test(n)) g[n] = (...a) => { useUnit(); return call[n](...a); };
  g.texParameteri = (target, p, v) => {
    const t = wantUnit === undefined ? null : units[wantUnit]?.get(target);
    if (t) { let m = params.get(t); if (!m) params.set(t, m = new Map()); if (m.get(p) === v) return; m.set(p, v); }
    useUnit(); call.texParameteri(target, p, v);
  };
  g.bindSampler = (u, s) => { const k = `sampler${u}`, h = state.get(k); if (h && h[0] === s) return; state.set(k, [s]); call.bindSampler(u, s); };
  g.samplerParameteri = (s, p, v) => { let m = params.get(s); if (!m) params.set(s, m = new Map()); if (m.get(p) === v) return; m.set(p, v); call.samplerParameteri(s, p, v); };
  g.samplerParameterf = (s, p, v) => { let m = params.get(s); if (!m) params.set(s, m = new Map()); if (m.get(p) === v) return; m.set(p, v); call.samplerParameterf(s, p, v); };

  g.bindFramebuffer = (target, f) => {
    const read = target !== gl.DRAW_FRAMEBUFFER, draw = target !== gl.READ_FRAMEBUFFER;
    if ((!read || readFb === f) && (!draw || drawFb === f)) return;
    if (read) readFb = f; if (draw) drawFb = f;
    call.bindFramebuffer(target, f);
  };
  g.drawBuffers = (list) => { if (drawFb !== undefined) { const k = drawFb ?? SCREEN; if (same(bufs.get(k), list)) return; bufs.set(k, list.slice()); } call.drawBuffers(list); };

  g.bindVertexArray = (v) => { wantVao = v; };
  g.bindBuffer = (target, b) => {
    if (target === gl.ELEMENT_ARRAY_BUFFER) { const v = useVao(); if (v.element === b) return; v.element = b; }
    else if (target === gl.ARRAY_BUFFER) { if (array === b) return; array = b; }
    call.bindBuffer(target, b);
  };
  for (const n of ['bufferData', 'bufferSubData', 'getBufferSubData', 'getBufferParameter']) if (call[n]) g[n] = (...a) => { if (a[0] === gl.ELEMENT_ARRAY_BUFFER) useVao(); return call[n](...a); };
  g.enableVertexAttribArray = (i) => { const v = useVao(); if (v.on[i] === true) return; v.on[i] = true; call.enableVertexAttribArray(i); };
  g.disableVertexAttribArray = (i) => { const v = useVao(); if (v.on[i] === false) return; v.on[i] = false; call.disableVertexAttribArray(i); };
  g.vertexAttribDivisor = (i, d) => { const v = useVao(); if (v.div[i] === d) return; v.div[i] = d; call.vertexAttribDivisor(i, d); };
  g.vertexAttribPointer = (i, size, type, norm, stride, off) => {
    const v = useVao(), p = v.at[i];
    if (p && array !== undefined && p.buf === array && p.size === size && p.type === type && p.norm === norm && p.stride === stride && p.off === off) return;
    v.at[i] = { buf: array, size, type, norm, stride, off }; call.vertexAttribPointer(i, size, type, norm, stride, off);
  };
  if (call.vertexAttribIPointer) g.vertexAttribIPointer = (i, ...a) => { useVao().at[i] = null; call.vertexAttribIPointer(i, ...a); };
  for (const n of Object.keys(call)) if (/^(draw(Arrays|Elements|Range)|getVertexAttrib)/.test(n)) g[n] = (...a) => { useVao(); return call[n](...a); };

  for (const n of ['uniform1i', 'uniform1f', 'uniform2f', 'uniform3f', 'uniform4f']) g[n] = (loc, ...a) => { if (!loc || same(uniforms.get(loc), a)) return; uniforms.set(loc, a); call[n](loc, ...a); };
  // A deleted object leaves the bindings it was in.
  for (const n of Object.keys(call)) if (/^delete/.test(n)) g[n] = (x) => { if (!x) return; const u = wantUnit, v = wantVao; forget(); call[n](x); wantUnit = u; wantVao = v === x ? null : v; };
  const cache = { g, forget };
  caches.set(gl, cache);
  return cache;
}
