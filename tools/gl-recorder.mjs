// gl-recorder.mjs — a WebGL 2 context for Node that draws nothing and records: what WebGL calls cost a page, and what
// each draw is given. A case that asks "is the right thing sent, and only that" runs on it in milliseconds, where a
// Chrome and a GPU take seconds; what a GPU makes of it is for the gates that draw (gate-d3d9-visual, gate-gl-webgl).
//
// It keeps buffers' bytes, vertex arrays, uniforms, bindings and state as WebGL would. Not modelled: textures' texels,
// framebuffers' contents, shaders (they always compile). A call it does not know is a TypeError, not a silence.

/**
 * `sources`: the texts whose capitalised names are the constants the context answers. The context has two more
 * properties. `draws`, at each draw: { mode, n, vertices, uni, state }, texts to compare. `cost`: { calls, by (a
 * Map: how many of each), vec4 (sent by uniform4fv), writes (buffer bytes sent), inUse (the size of every
 * buffer written in part since a draw read it: a browser copies it whole) }.
 */
export function recorder(sources) {
  const consts = new Map(), nameOf = new Map(); let next = 0x10000;
  const fixed = { TRIANGLES: 4, TRIANGLE_STRIP: 5, TRIANGLE_FAN: 6, UNSIGNED_SHORT: 0x1403, UNSIGNED_INT: 0x1405, FLOAT: 0x1406, UNSIGNED_BYTE: 0x1401, NONE: 0, NO_ERROR: 0, ZERO: 0, ONE: 1,
    TEXTURE0: 0x84c0, COLOR_ATTACHMENT0: 0x8ce0, DRAW_FRAMEBUFFER: 0x8ca9, READ_FRAMEBUFFER: 0x8ca8, FRAMEBUFFER: 0x8d40, ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, FRAMEBUFFER_COMPLETE: 0x8cd5 };
  const k = (n) => { if (!consts.has(n)) { consts.set(n, fixed[n] ?? next++); nameOf.set(consts.get(n), n); } return consts.get(n); };
  const cost = { calls: 0, inUse: 0, vec4: 0, writes: 0, by: new Map() }, draws = [];
  const newVAO = () => ({ el: null, at: Array.from({ length: 16 }, () => ({ on: false, div: 0 })) }), none = newVAO();
  let vao = none, array = null, prog = null, unit = 0, fbo = null; const caps = new Map(), set = new Map(), texs = new Map(), bufs = new Map();
  const bound = (t) => (t === k('ELEMENT_ARRAY_BUFFER') ? vao.el : array);
  const vertices = (idx) => vao.at.map((a, i) => { if (!a.on) return null; const dv = new DataView(a.buf.bytes.buffer), fl = a.type === k('FLOAT');
    return `${i}:${idx.map((x) => { const o = a.off + (a.div ? 0 : x) * a.stride; return Array.from({ length: a.size }, (_, c) => { const at = o + c * (fl ? 4 : 1); return at + (fl ? 4 : 1) > a.buf.bytes.length ? 'outside' : fl ? dv.getFloat32(at, true) : dv.getUint8(at); }).join(' '); }).join('|')}`; }).filter(Boolean);
  const drew = (idx, mode, n) => {
    if (vao.el) vao.el.used = true; vao.at.forEach((a) => { if (a.on) a.buf.used = true; });
    const uni = [...prog.uni].filter(([, v]) => v).map(([n2, v]) => `${n2}=${[...v].join(' ')}`);
    draws.push({ mode: nameOf.get(mode), n, vertices: vertices(idx), uni, state: [...caps].filter(([, v]) => v).map(([c]) => nameOf.get(c)).sort().join() + ';' + [...set].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([n2, v]) => `${n2}(${v})`).join()
      + `;${[...texs].sort((a, b) => a[0] - b[0]).map(([u, t]) => `${u}:${t?.id}`).join()};fb${fbo?.id}:${bufs.get(fbo)}` });
  };
  let ids = 0; const object = (x) => ({ id: ++ids, ...x });
  const words = (a) => (a.length > 4 ? a : Array.from(a));
  const uniform = (loc, v) => { if (!loc) return; const file = loc.prog.uni.get(loc.name) ?? new Map(); loc.prog.uni.set(loc.name, file); for (let i = 0; i < v.length; i += 4) file.set(loc.at + i / 4, Array.from(v.slice(i, i + 4)).join('/')); };
  const m = {
    createBuffer: () => object({ bytes: new Uint8Array(0) }), createVertexArray: () => object(newVAO()), createProgram: () => object({ uni: new Map(), sh: [], loc: new Map() }), createShader: (t) => object({ t }),
    createTexture: () => object({}), createFramebuffer: () => object({}), createRenderbuffer: () => object({}), createSampler: () => object({}),
    shaderSource: (s, src) => { s.src = src; }, attachShader: (p, s) => { p.sh.push(s); },
    getShaderParameter: () => true, getProgramParameter: () => true, getShaderInfoLog: () => '', getProgramInfoLog: () => '', getExtension: () => null, getSupportedExtensions: () => [], getError: () => 0,
    getParameter: () => 16, checkFramebufferStatus: () => k('FRAMEBUFFER_COMPLETE'), getContextAttributes: () => ({}), isContextLost: () => false, getInternalformatParameter: () => [4],
    getUniformLocation: (p, n) => { const [, name, at] = n.match(/^(\w+)(?:\[(\d+)\])?$/); if (!p.sh.some((s) => new RegExp(`uniform [^;]*\\b${name}\\b`).test(s.src))) return null; if (!p.loc.has(n)) p.loc.set(n, { prog: p, name, at: +(at ?? 0) }); return p.loc.get(n); },
    bindVertexArray: (v) => { vao = v ?? none; }, bindBuffer: (t, b) => { if (t === k('ELEMENT_ARRAY_BUFFER')) vao.el = b; else array = b; },
    bufferData: (t, d) => { const b = bound(t); b.bytes = typeof d === 'number' ? new Uint8Array(d) : new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)); b.used = false; cost.writes += typeof d === 'number' ? 0 : d.byteLength; },
    bufferSubData: (t, o, d, from = 0, n = d.length - from) => { const b = bound(t); if (b.used) { cost.inUse += b.bytes.length; b.used = false; } cost.writes += n; b.bytes.set(d.subarray(from, from + n), o); },
    enableVertexAttribArray: (i) => { vao.at[i].on = true; }, disableVertexAttribArray: (i) => { vao.at[i].on = false; }, vertexAttribDivisor: (i, d) => { vao.at[i].div = d; },
    vertexAttribPointer: (i, size, type, norm, stride, off) => { if (off < 0) throw new Error(`vertexAttribPointer: offset ${off}`); Object.assign(vao.at[i], { buf: array, size, type, norm, stride, off }); },
    useProgram: (p) => { prog = p; }, activeTexture: (u) => { unit = u - k('TEXTURE0'); }, bindTexture: (_t, t) => { texs.set(unit, t); }, bindFramebuffer: (t, f) => { if (t !== k('READ_FRAMEBUFFER')) fbo = f; }, drawBuffers: (a) => { bufs.set(fbo, a.map((x) => nameOf.get(x)).join('+')); },
    enable: (c) => { caps.set(c, true); }, disable: (c) => { caps.set(c, false); },
    drawElements: (mode, n, type, off) => { const wide = type === k('UNSIGNED_INT'), size = wide ? 4 : 2, b = vao.el.bytes, dv = new DataView(b.buffer); drew(Array.from({ length: n }, (_, i) => (wide ? dv.getUint32(off + 4 * i, true) : dv.getUint16(off + size * i, true))), mode, n); },
    drawArrays: (mode, first, n) => drew(Array.from({ length: n }, (_, i) => first + i), mode, n),
    uniform4fv: (l, a, o = 0, n = a.length - o) => { cost.vec4 += n / 4; uniform(l, words(a).slice(o, o + n)); }, uniform4f: (l, ...a) => uniform(l, a), uniform1i: (l, v) => uniform(l, [v]), uniform1f: (l, v) => uniform(l, [v]), uniform2f: (l, ...a) => uniform(l, a),
  };
  for (const s of ['viewport', 'scissor', 'depthRange', 'depthFunc', 'depthMask', 'colorMask', 'cullFace', 'frontFace', 'blendColor', 'blendFuncSeparate', 'blendEquationSeparate', 'polygonOffset', 'stencilMask', 'stencilFunc', 'stencilOp', 'clearColor', 'clearDepth', 'clearStencil']) m[s] = (...a) => { set.set(s, a.join(' ')); };
  for (const s of ['stencilFuncSeparate', 'stencilOpSeparate', 'stencilMaskSeparate']) m[s] = (f, ...a) => { set.set(s + f, a.join(' ')); };
  for (const s of ['bindSampler']) m[s] = (u, x) => { set.set(s + u, x?.id); };
  for (const s of ['samplerParameteri', 'samplerParameterf']) m[s] = (x, p, v) => { set.set(`sampler${x.id} ${p}`, v); };
  const noop = () => undefined;
  const target = { canvas: { width: 64, height: 64 }, drawingBufferWidth: 64, drawingBufferHeight: 64, cost, draws };
  const names = ['blitFramebuffer', 'clear', 'clearBufferfi', 'clearBufferfv', 'clearBufferiv', 'compileShader', 'linkProgram', 'bindAttribLocation', 'deleteShader', 'deleteProgram', 'deleteBuffer', 'deleteTexture', 'deleteFramebuffer', 'deleteRenderbuffer', 'deleteSampler', 'deleteVertexArray', 'detachShader',
    'bindRenderbuffer', 'renderbufferStorage', 'renderbufferStorageMultisample', 'framebufferRenderbuffer', 'framebufferTexture2D', 'framebufferTextureLayer', 'invalidateFramebuffer', 'texStorage2D', 'texStorage3D', 'texImage2D', 'texImage3D', 'texSubImage2D', 'texSubImage3D', 'texParameteri', 'texParameterf', 'generateMipmap', 'pixelStorei', 'readBuffer', 'readPixels', 'copyTexSubImage2D', 'copyTexImage2D',
    'uniform1iv', 'uniform1fv', 'uniform2fv', 'uniform4iv', 'uniformMatrix4fv', 'uniform3f', 'uniform3fv', 'vertexAttrib4f', 'vertexAttrib4fv', 'flush', 'finish', 'drawElementsInstanced', 'drawArraysInstanced', 'hint', 'lineWidth', 'activeQuery', 'beginQuery', 'endQuery', 'createQuery', 'fenceSync', 'clientWaitSync', 'getBufferSubData'];
  for (const [n, f] of [...Object.entries(m), ...names.filter((x) => !m[x]).map((x) => [x, noop])]) target[n] = (...a) => { globalThis.PRISM_GATE_CALL?.(n); cost.calls++; cost.by.set(n, (cost.by.get(n) ?? 0) + 1); return f(...a); };
  // The constants the device reads, taken from its source: the context has them as properties, as WebGL's.
  for (const s of sources) for (const [n] of s.matchAll(/\b[A-Z][A-Z0-9_]{2,}\b/g)) if (!(n in target)) target[n] = k(n);
  for (const n of ['ZERO', 'ONE', 'SRC_COLOR', 'LINE_LOOP', 'BACK', 'FRONT']) target[n] = k(n);
  return target;
}
