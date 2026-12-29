// gles.js — OpenGL ES 1.1 (and the OES extensions games of the time use) over gl.js: ES's own names, its 16.16
// fixed-point forms, its paletted textures, glDrawTex*, sizes a point, and a driver's answers.
//
// Written by MIRAGE for Android's native programs (its src/android/gles1.js, up to 2bf21c1) and moved here so both
// hosts run one copy: it touches the program only through the guest interface (docs/ARCHITECTURE.md), and OpenGL only
// through `gl`, a table { name: [signature, fn] } -- PRISM's installGles builds it from M.rt; MIRAGE's from its own
// GL entries, whose signature letters it keeps. Held to Mesa's OpenGL ES 1.1 by tools/gate-gles1.mjs (MIRAGE's
// scenes) and its header values by tools/gate-gl-abi.mjs.

import { guestOf } from '../runtime/guest.js';

const EXTENSIONS = ['GL_OES_blend_equation_separate', 'GL_OES_blend_func_separate', 'GL_OES_blend_subtract', 'GL_OES_byte_coordinates', 'GL_OES_compressed_ETC1_RGB8_texture', 'GL_OES_compressed_paletted_texture', 'GL_OES_draw_texture', 'GL_OES_element_index_uint',
  'GL_OES_fixed_point', 'GL_OES_framebuffer_object', 'GL_OES_point_size_array', 'GL_OES_point_sprite', 'GL_OES_rgb8_rgba8', 'GL_OES_single_precision', 'GL_OES_stencil_wrap', 'GL_OES_texture_mirrored_repeat', 'GL_OES_texture_npot', 'GL_EXT_texture_format_BGRA8888'];
// What OpenGL ES 1.1 can be asked that PRISM's gl.js does not answer.
const LIMITS = { 0x0d31: [8], 0x0d32: [6], 0x84e2: [4], 0x86a2: [11], 0x86a3: [0x8b90, 0x8b91, 0x8b92, 0x8b93, 0x8b94, 0x8b95, 0x8b96, 0x8b97, 0x8b98, 0x8b99, 0x8d64], 0x8b9a: [0x1401], 0x8b9b: [0x1908], 0x80a9: [0], 0x80a8: [0] };
// Values a fixed-point function takes as they are: names, not numbers.
const NAMES = new Set([0x0b65, 0x0b52, 0x2200, 0x8571, 0x8572, 0x8862, 0x8580, 0x8581, 0x8582, 0x8588, 0x8589, 0x858a, 0x8590, 0x8591, 0x8592, 0x8598, 0x8599, 0x859a, 0x2800, 0x2801, 0x2802, 0x2803, 0x8191]);
/** How many numbers a parameter has. */
const COUNT = { 0x1200: 4, 0x1201: 4, 0x1202: 4, 0x1203: 4, 0x1204: 3, 0x1600: 4, 0x1602: 4, 0x0b53: 4, 0x0b66: 4, 0x2201: 4, 0x8b9d: 4, 0x8129: 3 };
/** What glGetFixedv's parameter has. */
const HAS = (p) => (p >= 0x0ba6 && p <= 0x0ba8 ? 16 : p === 0x0b00 || p === 0x0c22 || p === 0x0ba2 || p === 0x0c10 ? 4 : p === 0x0b02 ? 3 : p === 0x0b70 || p === 0x846d || p === 0x846e ? 2 : 1);

/** A paletted texture's bytes (GL_OES_compressed_paletted_texture) as RGBA, its `levels` sizes one after the other. */
export function paletted(format, bytes, width, height, levels) {
  const k = format - 0x8b90, wide = k >= 5, n = wide ? 256 : 16, size = [3, 4, 2, 2, 2][k % 5], v = new DataView(bytes.buffer, bytes.byteOffset), pal = [];
  const up = (x, bits) => Math.round((x * 255) / ((1 << bits) - 1));
  for (let i = 0; i < n; i++) {
    const w = size === 2 ? v.getUint16(2 * i, true) : 0, b = bytes.subarray(size * i, size * i + size);
    pal.push([[b[0], b[1], b[2], 255], [...b], [up(w >> 11, 5), up((w >> 5) & 63, 6), up(w & 31, 5), 255], [up(w >> 12, 4), up((w >> 8) & 15, 4), up((w >> 4) & 15, 4), up(w & 15, 4)], [up(w >> 11, 5), up((w >> 6) & 31, 5), up((w >> 1) & 31, 5), w & 1 ? 255 : 0]][k % 5]);
  }
  const out = []; let at = n * size;
  for (let l = 0; l < levels; l++) {
    const w = Math.max(1, width >> l), h = Math.max(1, height >> l), px = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) px.set(pal[wide ? bytes[at + i] : (bytes[at + (i >> 1)] >> (i & 1 ? 0 : 4)) & 15], 4 * i);
    at += wide ? w * h : (w * h + 1) >> 1; out.push({ w, h, px });
  }
  return out;
}
/** What the same texture takes in bytes. */
const palettedSize = (format, w, h, levels) => { const k = format - 0x8b90, wide = k >= 5; let n = (wide ? 256 : 16) * [3, 4, 2, 2, 2][k % 5]; for (let l = 0; l < levels; l++) { const t = Math.max(1, w >> l) * Math.max(1, h >> l); n += wide ? t : (t + 1) >> 1; } return n; };

/** 16-bit texels (565, 4444, 5551) as RGBA bytes, rows `align` bytes apart at least. */
export function packed(type, b, w, h, align) {
  const px = new Uint8Array(w * h * 4), row = Math.ceil((2 * w) / align) * align, up = (x, bits) => Math.round((x * 255) / ((1 << bits) - 1));
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
    const v = b[y * row + 2 * x] | (b[y * row + 2 * x + 1] << 8);
    px.set(type === 0x8363 ? [up(v >> 11, 5), up((v >> 5) & 63, 6), up(v & 31, 5), 255] : type === 0x8033 ? [(v >> 12) * 17, ((v >> 8) & 15) * 17, ((v >> 4) & 15) * 17, (v & 15) * 17] : [up(v >> 11, 5), up((v >> 6) & 31, 5), up((v >> 1) & 31, 5), v & 1 ? 255 : 0], o);
  }
  return px;
}


/** ES 1.1's entries ({ name: [signature, fn] }) over OpenGL's (`gl`, the same shape), on PRISM's guest interface (pointers are its addresses). */
/*
 * `at()`: where the view's lower left corner is on the host's one canvas (MIRAGE's Android windows); `error(code)` sets
 * what glGetError answers next (gl.js's setError) for what only ES refuses; `vendor`, glGetString(GL_VENDOR)'s answer.
 */
export function gles1(gl, guest, at = () => [0, 0], { error = () => {}, vendor = 'MIRAGE' } = {}) {
  const es = { ...gl }, X = 1 / 65536, S = { at: 0, size: 0 };
  const call = (name, ...a) => { const f = gl[name]; if (!f) throw new Error(`gles: OpenGL has no ${name}`); return f[1](...a); };
  const room = (n) => { if (n > S.size) { if (S.at) guest.free(S.at); S.at = guest.malloc(n); S.size = n; } return S.at; };
  const floats = (v) => { const p = room(64); v.forEach((f, i) => guest.setf32(p + 4 * i, f)); return p; };
  const fixed = (p, n) => Array.from({ length: n }, (_, i) => (guest.get32(p + 4 * i) | 0) * X);
  const ask = (name, ...a) => { const p = room(64); call(name, ...a, p); return p; };
  const int = (what) => guest.get32(ask('glGetIntegerv', what)) | 0;

  // ---- floats where OpenGL has doubles, and OpenGL's functions under ES's names ----
  for (const [name, as, sig] of [['glFrustumf', 'glFrustum', 'ffffff'], ['glOrthof', 'glOrtho', 'ffffff'], ]) es[name] = [sig, (...a) => call(as, ...a)];
  for (const n of ['GenFramebuffers', 'DeleteFramebuffers', 'BindFramebuffer', 'IsFramebuffer', 'CheckFramebufferStatus', 'FramebufferTexture2D', 'FramebufferRenderbuffer', 'GenRenderbuffers', 'DeleteRenderbuffers', 'BindRenderbuffer', 'IsRenderbuffer', 'RenderbufferStorage', 'GetRenderbufferParameteriv', 'GetFramebufferAttachmentParameteriv', 'GenerateMipmap', 'BlendEquation', 'BlendFuncSeparate', 'BlendEquationSeparate']) { const f = gl[`gl${n}`] || gl[`gl${n}EXT`]; if (f) es[`gl${n}OES`] = f; }
  const planes = (plane, v) => { const p = room(64); v.forEach((d, i) => guest.setf64(p + 8 * i, d)); return call('glClipPlane', plane, p); };
  es.glClipPlanef = ['up', (plane, p) => planes(plane, [0, 1, 2, 3].map((i) => guest.getf32(p + 4 * i)))]; es.glClipPlanex = ['up', (plane, p) => planes(plane, fixed(p, 4))];

  // ---- fixed point: 'x' a number to convert, anything else as it is ----
  const NUMBERS = { AlphaFunc: 'ux', ClearColor: 'xxxx', ClearDepth: 'x', Color4: 'xxxx', DepthRange: 'xx', Frustum: 'xxxxxx', Ortho: 'xxxxxx', LineWidth: 'x', MultiTexCoord4: 'uxxxx', Normal3: 'xxx', PointSize: 'x', PolygonOffset: 'xx', Rotate: 'xxxx', Scale: 'xxx', Translate: 'xxx', SampleCoverage: 'xu' };
  for (const [n, sig] of Object.entries(NUMBERS)) {
    const to = ['', 'f'].map((e) => `gl${n}${e}`).find((k) => gl[k] || (es[k] && k.endsWith('f'))); if (!to) continue;
    es[`gl${n}x`] = [sig.replace(/x/g, 'i'), (...a) => (gl[to] || es[to])[1](...a.map((v, i) => (sig[i] === 'x' ? v * X : v)))];
  }
  const value = (p, v) => (NAMES.has(p) ? v : v * X);
  for (const [n, sig] of [['Fog', 'ui'], ['LightModel', 'ui'], ['Light', 'uui'], ['Material', 'uui'], ['TexEnv', 'uui'], ['TexParameter', 'uui'], ['PointParameter', 'ui']]) {
    const f = gl[`gl${n}f`] ? `gl${n}f` : `gl${n}fARB`, fv = gl[`gl${n}fv`] ? `gl${n}fv` : `gl${n}fvARB`, last = sig.length - 1;
    es[`gl${n}f`] ||= gl[f]; es[`gl${n}fv`] ||= gl[fv];
    es[`gl${n}x`] = [sig, (...a) => call(f, ...a.slice(0, last), value(a[last - 1], a[last]))];
    es[`gl${n}xv`] = [sig.replace('i', 'p'), (...a) => { const p = a[last - 1]; return call(fv, ...a.slice(0, last), floats(fixed(a[last], COUNT[p] || 1).map((v) => (NAMES.has(p) ? v * 65536 : v)))); }];
  }
  for (const n of ['LoadMatrix', 'MultMatrix']) es[`gl${n}x`] = ['p', (p) => call(`gl${n}f`, floats(fixed(p, 16)))];
  const put = (to, from, n, names = false) => { for (let i = 0; i < n; i++) guest.set32(to + 4 * i, Math.round(guest.getf32(from + 4 * i) * (names ? 1 : 65536))); };
  es.glGetFixedv = ['up', (p, to) => put(to, ask('glGetFloatv', p), HAS(p))];
  for (const n of ['GetLight', 'GetMaterial', 'GetTexEnv', 'GetTexParameter']) es[`gl${n}xv`] = ['uup', (t, p, to) => put(to, ask(`gl${n}fv`, t, p), COUNT[p] || 1, NAMES.has(p))];
  // The arrays of fixed-point numbers, made floats at each draw: { kind: [size, stride, address] } of those now set so.
  const arrays = new Map(), pointer = { glVertexPointer: 0x8074, glNormalPointer: 0x8075, glColorPointer: 0x8076, glTexCoordPointer: 0x8078 };
  const key = (cap) => (cap === 0x8078 ? cap + 0x10000 * int(0x84e1) : cap);                 // coordinates: one array a unit
  for (const [n, cap] of Object.entries(pointer)) {
    if (!gl[n]) continue; const normal = n === 'glNormalPointer';
    es[n] = [gl[n][0], (...a) => {
      const [size, type, stride, p] = normal ? [3, ...a] : a, k = key(cap);
      if (type !== 0x140c) { arrays.delete(k); return call(n, ...a); }
      if (int(0x8894)) throw new Error('gles: fixed-point numbers in a buffer object');
      arrays.set(k, { n, normal, size, stride: stride || 4 * size, p, unit: k >> 16, room: 0, at: 0 }); return call(n, ...(normal ? [] : [size]), 0x1406, 0, p);
    }];
  }
  const converted = (first, count) => {
    const unit = arrays.size ? int(0x84e1) : 0;
    for (const a of arrays.values()) {
      const n = 4 * a.size, need = n * (first + count); if (need > a.room) { if (a.at) guest.free(a.at); a.at = guest.malloc(need); a.room = need; }
      const from = guest.copyIn(a.p, a.stride * (first + count - 1) + n), v = new DataView(from.buffer, from.byteOffset), out = new Float32Array(a.size * (first + count));
      for (let i = first; i < first + count; i++) for (let c = 0; c < a.size; c++) out[i * a.size + c] = v.getInt32(i * a.stride + 4 * c, true) * X;
      guest.copyOut(a.at, new Uint8Array(out.buffer)); if (a.unit) call('glClientActiveTexture', a.unit); call(a.n, ...(a.normal ? [] : [a.size]), 0x1406, 0, a.at); if (a.unit) call('glClientActiveTexture', unit);
    }
  };
  // GL_POINT_SIZE_ARRAY_OES: a size a point, so a draw a point.
  const sizes = { on: false, type: 0, stride: 4, p: 0 };
  const client = (n, on) => [gl[n][0], (cap) => { if (cap === 0x8b9c) { sizes.on = on; return undefined; } return call(n, cap); }];
  es.glEnableClientState = client('glEnableClientState', true); es.glDisableClientState = client('glDisableClientState', false);
  es.glPointSizePointerOES = ['uip', (type, stride, p) => { Object.assign(sizes, { type, stride: stride || 4, p }); }];
  const dots = (each, count) => { const f = ask('glGetFloatv', 0x0b11), was = guest.getf32(f); for (let i = 0; i < count; i++) { const v = each(i), at = sizes.p + sizes.stride * v; call('glPointSize', sizes.type === 0x140c ? (guest.get32(at) | 0) * X : guest.getf32(at)); call('glDrawArrays', 0, v, 1); } return call('glPointSize', was); };
  // ES 1.1 has points, lines and triangles only: GL_QUADS, QUAD_STRIP and POLYGON (7-9) are names it does not know.
  const known = (mode) => { if (mode <= 6) return true; error(0x0500); return false; };
  es.glDrawArrays = [gl.glDrawArrays[0], (mode, first, count) => { if (!known(mode)) return undefined; if (arrays.size && count > 0) converted(first, count); return mode === 0 && sizes.on ? dots((i) => first + i, count) : call('glDrawArrays', mode, first, count); }];
  es.glDrawElements = [gl.glDrawElements[0], (mode, count, type, p) => {
    if (!known(mode)) return undefined;
    if (arrays.size || (mode === 0 && sizes.on)) {
      if (int(0x8895)) throw new Error('gles: fixed-point numbers or sizes a point drawn by a buffer of indices');
      const w = type === 0x1401 ? 1 : type === 0x1403 ? 2 : 4, b = guest.copyIn(p, count * w), v = new DataView(b.buffer, b.byteOffset), at = (i) => (w === 1 ? b[i] : w === 2 ? v.getUint16(2 * i, true) : v.getUint32(4 * i, true));
      let max = -1; for (let i = 0; i < count; i++) max = Math.max(max, at(i));
      if (arrays.size && max >= 0) converted(0, max + 1);
      if (mode === 0 && sizes.on) return dots(at, count);
    }
    return call('glDrawElements', mode, count, type, p);
  }];

  // ---- textures: BGRA storage, the compressed formats, the rectangle glDrawTex* takes from one ----
  const crop = new Map(), bound = () => int(0x8069);
  const short = (type) => type === 0x8363 || type === 0x8033 || type === 0x8034;
  const texels = (type, w, h, p) => { if (!p) return 0; const align = int(0x0cf5), px = packed(type, guest.copyIn(p, Math.ceil((2 * w) / align) * align * h), w, h, align), q = room(px.length); guest.copyOut(q, px); return q; };
  es.glTexImage2D = [gl.glTexImage2D[0], (t, l, inner, w, h, border, format, type, p) => (short(type)
    ? call('glTexImage2D', t, l, format, w, h, border, 0x1908, 0x1401, texels(type, w, h, p)) : call('glTexImage2D', t, l, inner === 0x80e1 ? 0x1908 : inner, w, h, border, format, type, p))];
  es.glTexSubImage2D = [gl.glTexSubImage2D[0], (t, l, tx, ty, w, h, format, type, p) => (short(type)
    ? call('glTexSubImage2D', t, l, tx, ty, w, h, 0x1908, 0x1401, texels(type, w, h, p)) : call('glTexSubImage2D', t, l, tx, ty, w, h, format, type, p))];
  es.glCompressedTexImage2D = ['uiuiiiip', (target, level, format, w, h, border, size, p) => {
    const pal = format >= 0x8b90 && format <= 0x8b99;
    if (!pal) return call('glCompressedTexImage2D', target, level, format, w, h, border, size, p);     // ETC1 too: gl.js's own
    const all = paletted(format, guest.copyIn(p, palettedSize(format, w, h, 1 - level)), w, h, 1 - level);
    all.forEach((m, i) => { const q = room(m.px.length); guest.copyOut(q, m.px); call('glTexImage2D', target, i, 0x1908, m.w, m.h, 0, 0x1908, 0x1401, q); });
    return undefined;
  }];
  for (const [n, read] of [['glTexParameteriv', (p) => [0, 4, 8, 12].map((i) => guest.get32(p + i) | 0)], ['glTexParameterfv', (p) => [0, 4, 8, 12].map((i) => guest.getf32(p + i))], ['glTexParameterxv', (p) => fixed(p, 4)]]) { const f = es[n]; es[n] = ['uup', (t, p, v) => { if (p === 0x8b9d) { crop.set(bound(), read(v)); return undefined; } return f[1](t, p, v); }]; }
  const drawTex = (sx, sy, z, w, h) => {
    const p = ask('glGetIntegerv', 0x0ba2), [, , vw, vh] = [0, 4, 8, 12].map((i) => guest.get32(p + i) | 0), mode = int(0x0ba0), active = int(0x84e0), units = [];
    const depth = z <= 0 ? 0 : z >= 1 ? 1 : z, from = at(), vp = [0, 4].map((i, k) => (guest.get32(ask('glGetIntegerv', 0x0ba2) + i) | 0) - from[k]);
    for (let u = 0; u < 4; u++) {
      call('glActiveTexture', 0x84c0 + u); if (!call('glIsEnabled', 0x0de1)) continue;
      const q = room(64); call('glGetTexLevelParameteriv', 0x0de1, 0, 0x1000, q); call('glGetTexLevelParameteriv', 0x0de1, 0, 0x1001, q + 4);
      const tw = guest.get32(q), th = guest.get32(q + 4), [cx, cy, cw, ch] = crop.get(bound()) || [0, 0, 0, 0]; units.push([u, cx / tw, cy / th, (cx + cw) / tw, (cy + ch) / th]);
      call('glMatrixMode', 0x1702); call('glPushMatrix'); call('glLoadIdentity');
    }
    const lit = call('glIsEnabled', 0x0b50); if (lit) call('glDisable', 0x0b50);
    for (const m of [0x1701, 0x1700]) { call('glMatrixMode', m); call('glPushMatrix'); call('glLoadIdentity'); }
    call('glBegin', 5);
    for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { for (const [u, s0, t0, s1, t1] of units) call('glMultiTexCoord2f', 0x84c0 + u, i ? s1 : s0, j ? t1 : t0); call('glVertex3f', (2 * (sx + i * w - vp[0])) / vw - 1, (2 * (sy + j * h - vp[1])) / vh - 1, 2 * depth - 1); }
    call('glEnd');
    for (const m of [0x1701, 0x1700]) { call('glMatrixMode', m); call('glPopMatrix'); }
    for (const [u] of units) { call('glActiveTexture', 0x84c0 + u); call('glMatrixMode', 0x1702); call('glPopMatrix'); }
    if (lit) call('glEnable', 0x0b50); call('glActiveTexture', active); call('glMatrixMode', mode);
  };
  for (const [e, sig, k] of [['i', 'iiiii', 1], ['s', 'iiiii', 1], ['f', 'fffff', 1], ['x', 'iiiii', X]]) {
    es[`glDrawTex${e}OES`] = [sig, (...a) => drawTex(...a.map((v) => v * k))];
    es[`glDrawTex${e}vOES`] = ['p', (p) => drawTex(...[0, 1, 2, 3, 4].map((i) => (e === 'f' ? guest.getf32(p + 4 * i) : e === 's' ? (guest.get16(p + 2 * i) << 16) >> 16 : guest.get32(p + 4 * i) | 0) * k))];
  }

  // ---- what it says it is, and the state PRISM's gl.js keeps without an answer for it ----
  const now = { 0x8ca6: [0], 0x8ca7: [0], 0x0c23: [1, 1, 1, 1] };
  const keep = (n, p, of) => { const f = es[n]; if (f) es[n] = [f[0], (...a) => { now[p] = of(a); return f[1](...a); }]; };
  keep('glBindFramebufferOES', 0x8ca6, (a) => [a[1]]); keep('glBindRenderbufferOES', 0x8ca7, (a) => [a[1]]); keep('glColorMask', 0x0c23, (a) => a.map((v) => (v & 255 ? 1 : 0)));
  return common(es, guest, at, error, { 0x1f00: vendor, 0x1f01: 'PRISM', 0x1f02: 'OpenGL ES-CM 1.1', 0x1f03: EXTENSIONS.join(' ') }, new Proxy(LIMITS, { get: (t, p) => t[p] || now[p] }));
}

/*
 * What ES 1.1 and 2.0 share over OpenGL: the strings `words` (glGetString of another name is GL_INVALID_ENUM), the
 * answers `answers` gl.js does not give ({ name: values }, read when asked), a name no glGet knows set as
 * GL_INVALID_ENUM as both specify (gl.js throws on it, which names a gap on the desktop), the view moved by `at()`,
 * and the active attributes and uniforms PRISM does not tell yet.
 */
function common(es, guest, at, error, words, answers) {
  const texts = new Map();
  es.glGetString = ['u', (n) => { if (!words[n]) { error(0x0500); return 0; } if (!texts.has(n)) texts.set(n, guest.string(words[n])); return texts.get(n); }];
  // A view smaller than the screen is a part of the one canvas, `at()` its lower left corner: what is told of pixels there moves with it, but for a framebuffer of the program's own.
  let own = 0; for (const n of ['glBindFramebuffer', 'glBindFramebufferOES']) { const f = es[n]; if (f) es[n] = [f[0], (...a) => { own = a[1]; return f[1](...a); }]; }
  const off = () => (own ? [0, 0] : at()); for (const n of ['glViewport', 'glScissor', 'glReadPixels', 'glCopyTexImage2D', 'glCopyTexSubImage2D']) { const f = es[n], i = { glCopyTexImage2D: 3, glCopyTexSubImage2D: 4 }[n] || 0; if (f) es[n] = [f[0], (...a) => { const [x, y] = off(); a[i] += x; a[i + 1] += y; return f[1](...a); }]; }
  for (const [n, get, set] of [['glGetIntegerv', guest.get32, guest.set32], ['glGetFloatv', guest.getf32, guest.setf32]]) { const f = es[n]; if (f) es[n] = [f[0], (p, to) => { const r = f[1](p, to); if (p === 0x0ba2 || p === 0x0c10) off().forEach((d, i) => set(to + 4 * i, (n === 'glGetFloatv' ? get(to + 4 * i) : get(to + 4 * i) | 0) - d)); return r; }]; }
  // A program's active attributes and uniforms, which PRISM does not tell yet: those its shaders' texts declare and use.
  if (!es.glGetActiveAttrib && es.glShaderSource) {
    const text = new Map(), made = new Map(), str = (p) => { let t = ''; for (let c; (c = guest.get8(p) & 255); p++) t += String.fromCharCode(c); return t; };
    const after = (n, f) => { const g = es[n]; if (g) es[n] = [g[0], (...a) => { f(...a); return g[1](...a); }]; };
    after('glShaderSource', (n, k, list, lens) => { let t = ''; for (let i = 0; i < k; i++) { const p = guest.get32(list + 4 * i), l = lens ? guest.get32(lens + 4 * i) | 0 : -1; t += l < 0 ? str(p) : str(p).slice(0, l); } text.set(n, t.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ' ')); });
    after('glAttachShader', (p, n) => { if (!made.has(p)) made.set(p, new Set()); made.get(p).add(n); });
    const TYPES = { float: 0x1406, vec2: 0x8b50, vec3: 0x8b51, vec4: 0x8b52, int: 0x1404, ivec2: 0x8b53, ivec3: 0x8b54, ivec4: 0x8b55, bool: 0x8b56, bvec2: 0x8b57, bvec3: 0x8b58, bvec4: 0x8b59, mat2: 0x8b5a, mat3: 0x8b5b, mat4: 0x8b5c, sampler2D: 0x8b5e, samplerCube: 0x8b60 };
    const active = (p, kind) => {
      const all = new Map();
      for (const n of made.get(p) || []) {
        const t = text.get(n) || '', defs = new Map([...t.matchAll(/^[ \t]*#[ \t]*define[ \t]+(\w+)[ \t]+(\d+)/gm)].map((m) => [m[1], +m[2]]));
        for (const [, type, names] of t.matchAll(new RegExp(`\\b${kind}\\s+(?:(?:lowp|mediump|highp)\\s+)?(\\w+)\\s+([^;]+);`, 'g'))) for (const w of names.split(',')) {
          const m = /^\s*(\w+)\s*(?:\[\s*(\w+)\s*\])?/.exec(w); if (!m || !TYPES[type] || (t.match(new RegExp(`\\b${m[1]}\\b`, 'g')) || []).length < 2) continue;
          all.set(m[1], { name: m[2] ? `${m[1]}[0]` : m[1], size: m[2] ? defs.get(m[2]) ?? +m[2] : 1, type: TYPES[type] });
        }
      }
      return [...all.values()];
    };
    for (const [n, kind] of [['glGetActiveAttrib', 'attribute'], ['glGetActiveUniform', 'uniform']]) es[n] = ['uuippp' + 'p', (p, i, room, length, size, type, name) => { const v = active(p, kind)[i]; if (!v) return undefined; const t = v.name.slice(0, Math.max(0, room - 1)); if (length) guest.set32(length, t.length); guest.set32(size, v.size); guest.set32(type, v.type); if (room > 0) guest.copyOut(name, Uint8Array.from(`${t}\0`, (c) => c.charCodeAt(0))); return undefined; }];
    const COUNTS = { 0x8b89: (p) => active(p, 'attribute').length, 0x8b86: (p) => active(p, 'uniform').length, 0x8b8a: (p) => Math.max(0, ...active(p, 'attribute').map((v) => v.name.length + 1)), 0x8b87: (p) => Math.max(0, ...active(p, 'uniform').map((v) => v.name.length + 1)), 0x8b85: (p) => (made.get(p) || new Set()).size };
    const iv = es.glGetProgramiv; if (iv) es.glGetProgramiv = [iv[0], (p, what, v) => (COUNTS[what] ? void guest.set32(v, COUNTS[what](p)) : iv[1](p, what, v))];
  }
  const UNKNOWN = /^gl: glGet(Integer|Float|Boolean)v 0x/;
  const limit = (n, set, size = 4) => { const f = es[n]; if (f) es[n] = [f[0], (p, to) => {
    const v = answers[p];
    if (v) { v.forEach((d, i) => set(to + size * i, d)); return undefined; }
    try { return f[1](p, to); } catch (e) { if (!UNKNOWN.test(e.message)) throw e; error(0x0500); return undefined; }
  }]; };
  limit('glGetIntegerv', guest.set32); limit('glGetFloatv', guest.setf32); limit('glGetBooleanv', (p, v) => guest.set8(p, v ? 1 : 0), 1);
  return es;
}

const EXTENSIONS2 = ['GL_OES_compressed_ETC1_RGB8_texture', 'GL_OES_element_index_uint', 'GL_OES_rgb8_rgba8', 'GL_OES_texture_npot', 'GL_OES_depth24', 'GL_EXT_texture_format_BGRA8888'];
/*
 * What OpenGL ES 2.0 can be asked that gl.js does not answer as ES: the compressed formats (ETC1, which gl.js
 * decodes), the colour read glReadPixels takes besides RGBA bytes (the same), the core framebuffer bindings.
 */
const LIMITS2 = { 0x86a2: [1], 0x86a3: [0x8d64], 0x8b9a: [0x1401], 0x8b9b: [0x1908] };

/**
 * ES 2.0's entries over OpenGL's (`gl`, { name: [signature, fn] }, as gles1's): gl.js's own programs, shaders,
 * generic attributes and buffers as they are, its float forms and precision answers (OpenGL 4.1's), with what ES 2.0
 * says it is -- version, GLSL ES 1.00 -- and the rest of common().
 */
export function gles2(gl, guest, at = () => [0, 0], { error = () => {}, vendor = 'MIRAGE' } = {}) {
  const es = { ...gl }, now = { 0x8ca6: [0], 0x8ca7: [0] };
  for (const [n, p] of [['glBindFramebuffer', 0x8ca6], ['glBindRenderbuffer', 0x8ca7]]) { const f = es[n]; if (f) es[n] = [f[0], (...a) => { now[p] = [a[1]]; return f[1](...a); }]; }
  const words = { 0x1f00: vendor, 0x1f01: 'PRISM', 0x1f02: 'OpenGL ES 2.0 PRISM', 0x1f03: EXTENSIONS2.join(' '), 0x8b8c: 'OpenGL ES GLSL ES 1.00 PRISM' };
  return common(es, guest, at, error, words, new Proxy(LIMITS2, { get: (t, p) => t[p] ?? now[p] }));
}

// ---------------------------------------------------------------- PRISM's host

/** The gles1 (or, `es: 2`, gles2) environment: ES's entries in M.rt, over the gl environment's own (taken before any is replaced). */
export function installGles(M, { vendor = 'PRISM', es: version = 1 } = {}) {
  if (!M.gl) throw new Error('gles: needs the gl environment');
  const gl = {};
  for (const [k, f] of Object.entries(M.rt)) if (k.startsWith('gl') && typeof f === 'function') gl[k] = ['', f];
  const es = (version === 2 ? gles2 : gles1)(gl, guestOf(M), () => [0, 0], { error: (e) => M.gl.setError(e), vendor });
  for (const [k, [, f]] of Object.entries(es)) if (gl[k]?.[1] !== f) M.rt[k] = f;
  return es;
}

/** The C signatures of what ES 1.1 adds to OpenGL's names (GLfixed is an int, GLclampx too). */
export function glesBuiltins(T) {
  // (only what gl.js has under it: no glSampleCoverage, so neither its fixed form)
  const I = T.INT, U = T.UINT, V = T.VOID, F = T.FLOAT, P = T.ptr(T.CHAR), B = T.UCHAR, S = T.SHORT;
  const f = (ret, ...params) => ({ ret, params });
  const out = {
    glFrustumf: f(V, F, F, F, F, F, F), glOrthof: f(V, F, F, F, F, F, F),
    glClipPlanef: f(V, U, P), glClipPlanex: f(V, U, P),
    glAlphaFuncx: f(V, U, I), glClearColorx: f(V, I, I, I, I), glClearDepthx: f(V, I), glColor4x: f(V, I, I, I, I), glDepthRangex: f(V, I, I),
    glFrustumx: f(V, I, I, I, I, I, I), glOrthox: f(V, I, I, I, I, I, I), glLineWidthx: f(V, I), glMultiTexCoord4x: f(V, U, I, I, I, I),
    glNormal3x: f(V, I, I, I), glPointSizex: f(V, I), glPolygonOffsetx: f(V, I, I), glRotatex: f(V, I, I, I, I), glScalex: f(V, I, I, I),
    glTranslatex: f(V, I, I, I),
    glLoadMatrixx: f(V, P), glMultMatrixx: f(V, P), glGetFixedv: f(V, U, P),
    glPointParameterf: f(V, U, F), glPointParameterfv: f(V, U, P), glPointSizePointerOES: f(V, U, I, P),
  };
  for (const n of ['Fog', 'LightModel', 'PointParameter']) { out[`gl${n}x`] = f(V, U, I); out[`gl${n}xv`] = f(V, U, P); }
  for (const n of ['Light', 'Material', 'TexEnv', 'TexParameter']) { out[`gl${n}x`] = f(V, U, U, I); out[`gl${n}xv`] = f(V, U, U, P); }
  for (const n of ['GetLight', 'GetMaterial', 'GetTexEnv', 'GetTexParameter']) out[`gl${n}xv`] = f(V, U, U, P);
  out.glTexParameterxv = f(V, U, U, P);
  for (const [e, t] of [['i', I], ['s', S], ['f', F], ['x', I]]) { out[`glDrawTex${e}OES`] = f(V, t, t, t, t, t); out[`glDrawTex${e}vOES`] = f(V, P); }
  // OES_framebuffer_object, OES_blend_*: OpenGL's own under ES's names.
  Object.assign(out, {
    glGenFramebuffersOES: f(V, I, P), glDeleteFramebuffersOES: f(V, I, P), glBindFramebufferOES: f(V, U, U), glIsFramebufferOES: f(B, U),
    glCheckFramebufferStatusOES: f(U, U), glFramebufferTexture2DOES: f(V, U, U, U, U, I), glFramebufferRenderbufferOES: f(V, U, U, U, U),
    glGenRenderbuffersOES: f(V, I, P), glDeleteRenderbuffersOES: f(V, I, P), glBindRenderbufferOES: f(V, U, U), glIsRenderbufferOES: f(B, U),
    glRenderbufferStorageOES: f(V, U, U, I, I), glGetRenderbufferParameterivOES: f(V, U, U, P), glGetFramebufferAttachmentParameterivOES: f(V, U, U, U, P),
    glGenerateMipmapOES: f(V, U), glBlendEquationOES: f(V, U), glBlendFuncSeparateOES: f(V, U, U, U, U), glBlendEquationSeparateOES: f(V, U, U),
  });
  return out;
}
