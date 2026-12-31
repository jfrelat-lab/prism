// egl.js — EGL 1.4, the native one (libEGL.so, <EGL/egl.h>): displays, configurations, surfaces and contexts for
// OpenGL ES (gles.js) over the one framebuffer gl.js draws into.
//
// Written for both hosts, as gles.js is: it touches the program only through the guest interface, and the screen
// only through `host` -- window(native) the size of a native window or null, current(surface, context) when what is
// current changes (the host sizes its framebuffer by the surface), swap(surface) at eglSwapBuffers of a window, and
// proc(name) the address of a function for eglGetProcAddress. PRISM's installEgl is one host, MIRAGE's Android loader
// (ANativeWindow) another. Held to Mesa's EGL by tools/gate-egl.mjs: its errors and state as Mesa's, its
// configurations chosen and sorted as EGL 1.4's 3.4.1 says (Mesa's own choices held to the same rules).
//
// One display, one thread, and one OpenGL state: every context draws into gl.js's, so two contexts share everything.

import { guestOf } from '../runtime/guest.js';

// ---- EGL's numbers ----
const E = {
  SUCCESS: 0x3000, NOT_INITIALIZED: 0x3001, BAD_ACCESS: 0x3002, BAD_ALLOC: 0x3003, BAD_ATTRIBUTE: 0x3004, BAD_CONFIG: 0x3005, BAD_CONTEXT: 0x3006,
  BAD_DISPLAY: 0x3008, BAD_MATCH: 0x3009, BAD_NATIVE_PIXMAP: 0x300a, BAD_NATIVE_WINDOW: 0x300b, BAD_PARAMETER: 0x300c, BAD_SURFACE: 0x300d,
};
const A = {
  BUFFER_SIZE: 0x3020, ALPHA_SIZE: 0x3021, BLUE_SIZE: 0x3022, GREEN_SIZE: 0x3023, RED_SIZE: 0x3024, DEPTH_SIZE: 0x3025, STENCIL_SIZE: 0x3026,
  CONFIG_CAVEAT: 0x3027, CONFIG_ID: 0x3028, LEVEL: 0x3029, MAX_PBUFFER_HEIGHT: 0x302a, MAX_PBUFFER_PIXELS: 0x302b, MAX_PBUFFER_WIDTH: 0x302c,
  NATIVE_RENDERABLE: 0x302d, NATIVE_VISUAL_ID: 0x302e, NATIVE_VISUAL_TYPE: 0x302f, SAMPLES: 0x3031, SAMPLE_BUFFERS: 0x3032, SURFACE_TYPE: 0x3033,
  TRANSPARENT_TYPE: 0x3034, TRANSPARENT_BLUE_VALUE: 0x3035, TRANSPARENT_GREEN_VALUE: 0x3036, TRANSPARENT_RED_VALUE: 0x3037,
  BIND_TO_TEXTURE_RGB: 0x3039, BIND_TO_TEXTURE_RGBA: 0x303a, MIN_SWAP_INTERVAL: 0x303b, MAX_SWAP_INTERVAL: 0x303c, LUMINANCE_SIZE: 0x303d,
  ALPHA_MASK_SIZE: 0x303e, COLOR_BUFFER_TYPE: 0x303f, RENDERABLE_TYPE: 0x3040, MATCH_NATIVE_PIXMAP: 0x3041, CONFORMANT: 0x3042,
};
const NONE = 0x3038, DONT_CARE = -1, UNKNOWN = -1;
const SLOW = 0x3050, NON_CONFORMANT = 0x3051, TRANSPARENT_RGB = 0x3052;
const VENDOR = 0x3053, VERSION = 0x3054, EXTENSIONS = 0x3055, CLIENT_APIS = 0x308d;
const HEIGHT = 0x3056, WIDTH = 0x3057, LARGEST_PBUFFER = 0x3058, DRAW = 0x3059, READ = 0x305a, CORE_NATIVE_ENGINE = 0x305b;
const NO_TEXTURE = 0x305c, TEXTURE_RGB = 0x305d, TEXTURE_RGBA = 0x305e, TEXTURE_2D = 0x305f;
const TEXTURE_FORMAT = 0x3080, TEXTURE_TARGET = 0x3081, MIPMAP_TEXTURE = 0x3082, MIPMAP_LEVEL = 0x3083;
const BACK_BUFFER = 0x3084, SINGLE_BUFFER = 0x3085, RENDER_BUFFER = 0x3086, VG_COLORSPACE = 0x3087, VG_ALPHA_FORMAT = 0x3088;
const VG_COLORSPACE_SRGB = 0x3089, VG_COLORSPACE_LINEAR = 0x308a, VG_ALPHA_NONPRE = 0x308b, VG_ALPHA_PRE = 0x308c;
const RGB_BUFFER = 0x308e, LUMINANCE_BUFFER = 0x308f, HORIZONTAL_RESOLUTION = 0x3090, VERTICAL_RESOLUTION = 0x3091, PIXEL_ASPECT_RATIO = 0x3092;
const SWAP_BEHAVIOR = 0x3093, BUFFER_PRESERVED = 0x3094, BUFFER_DESTROYED = 0x3095, OPENVG_IMAGE = 0x3096;
const CONTEXT_CLIENT_TYPE = 0x3097, CONTEXT_CLIENT_VERSION = 0x3098, MULTISAMPLE_RESOLVE = 0x3099, RESOLVE_DEFAULT = 0x309a, RESOLVE_BOX = 0x309b;
const OPENGL_ES_API = 0x30a0, OPENVG_API = 0x30a1, OPENGL_API = 0x30a2;
const PBUFFER_BIT = 1, PIXMAP_BIT = 2, WINDOW_BIT = 4, SWAP_PRESERVED_BIT = 0x400, RESOLVE_BOX_BIT = 0x200;
const ES_BIT = 1, ES2_BIT = 4;

/*
 * THE CONFIGURATIONS: what a WebGL canvas can be -- 8 bits a colour, with or without alpha -- and the RGB565 ones an
 * Android device also offers (a GLSurfaceView's chooser asks the sizes exactly, and most games ask 565 with a depth of
 * 16), drawn in 8 bits all the same; each with no depth, 16, 24, and 24 with a stencil of 8. Their native visual is
 * Android's pixel format (AHARDWAREBUFFER/HAL: RGBA_8888 1, RGBX_8888 2, RGB_565 4), which the NDK's samples hand to
 * ANativeWindow_setBuffersGeometry.
 */
export const CONFIGS = (() => {
  const out = [];
  for (const [r, g, b, a, visual] of [[8, 8, 8, 8, 1], [8, 8, 8, 0, 2], [5, 6, 5, 0, 4]]) {
    for (const [d, st] of [[0, 0], [16, 0], [24, 0], [24, 8]]) {
      out.push({
        [A.CONFIG_ID]: out.length + 1, [A.BUFFER_SIZE]: r + g + b + a, [A.RED_SIZE]: r, [A.GREEN_SIZE]: g, [A.BLUE_SIZE]: b, [A.ALPHA_SIZE]: a,
        [A.DEPTH_SIZE]: d, [A.STENCIL_SIZE]: st, [A.LUMINANCE_SIZE]: 0, [A.ALPHA_MASK_SIZE]: 0, [A.SAMPLES]: 0, [A.SAMPLE_BUFFERS]: 0,
        [A.SURFACE_TYPE]: WINDOW_BIT | PBUFFER_BIT, [A.RENDERABLE_TYPE]: ES_BIT | ES2_BIT, [A.CONFORMANT]: ES_BIT | ES2_BIT,
        [A.CONFIG_CAVEAT]: NONE, [A.COLOR_BUFFER_TYPE]: RGB_BUFFER, [A.LEVEL]: 0, [A.NATIVE_RENDERABLE]: 0,
        [A.NATIVE_VISUAL_ID]: visual, [A.NATIVE_VISUAL_TYPE]: NONE, [A.TRANSPARENT_TYPE]: NONE,
        [A.TRANSPARENT_RED_VALUE]: 0, [A.TRANSPARENT_GREEN_VALUE]: 0, [A.TRANSPARENT_BLUE_VALUE]: 0,
        [A.BIND_TO_TEXTURE_RGB]: 0, [A.BIND_TO_TEXTURE_RGBA]: 0, [A.MIN_SWAP_INTERVAL]: 0, [A.MAX_SWAP_INTERVAL]: 1,
        [A.MAX_PBUFFER_WIDTH]: 4096, [A.MAX_PBUFFER_HEIGHT]: 4096, [A.MAX_PBUFFER_PIXELS]: 4096 * 4096,
      });
    }
  }
  return out;
})();

/*
 * HOW eglChooseConfig MATCHES (EGL 1.4, Table 3.4): each attribute's default, and its criterion -- at least, exactly,
 * the bits of a mask, or not considered. EGL_DONT_CARE leaves an attribute out, where the table allows it.
 */
const CRITERIA = {
  [A.BUFFER_SIZE]: [0, 'least'], [A.RED_SIZE]: [0, 'least'], [A.GREEN_SIZE]: [0, 'least'], [A.BLUE_SIZE]: [0, 'least'],
  [A.LUMINANCE_SIZE]: [0, 'least'], [A.ALPHA_SIZE]: [0, 'least'], [A.ALPHA_MASK_SIZE]: [0, 'least'],
  [A.BIND_TO_TEXTURE_RGB]: [DONT_CARE, 'exact'], [A.BIND_TO_TEXTURE_RGBA]: [DONT_CARE, 'exact'], [A.COLOR_BUFFER_TYPE]: [RGB_BUFFER, 'exact'],
  [A.CONFIG_CAVEAT]: [DONT_CARE, 'exact'], [A.CONFIG_ID]: [DONT_CARE, 'exact'], [A.CONFORMANT]: [0, 'mask'], [A.DEPTH_SIZE]: [0, 'least'],
  [A.LEVEL]: [0, 'exact'], [A.MATCH_NATIVE_PIXMAP]: [NONE, 'pixmap'], [A.MAX_SWAP_INTERVAL]: [DONT_CARE, 'exact'], [A.MIN_SWAP_INTERVAL]: [DONT_CARE, 'exact'],
  [A.NATIVE_RENDERABLE]: [DONT_CARE, 'exact'], [A.NATIVE_VISUAL_TYPE]: [DONT_CARE, 'exact'], [A.RENDERABLE_TYPE]: [ES_BIT, 'mask'],
  [A.SAMPLE_BUFFERS]: [0, 'least'], [A.SAMPLES]: [0, 'least'], [A.STENCIL_SIZE]: [0, 'least'], [A.SURFACE_TYPE]: [WINDOW_BIT, 'mask'],
  [A.TRANSPARENT_TYPE]: [NONE, 'exact'], [A.TRANSPARENT_RED_VALUE]: [DONT_CARE, 'transparent'], [A.TRANSPARENT_GREEN_VALUE]: [DONT_CARE, 'transparent'],
  [A.TRANSPARENT_BLUE_VALUE]: [DONT_CARE, 'transparent'],
  [A.MAX_PBUFFER_WIDTH]: [0, 'ignore'], [A.MAX_PBUFFER_HEIGHT]: [0, 'ignore'], [A.MAX_PBUFFER_PIXELS]: [0, 'ignore'], [A.NATIVE_VISUAL_ID]: [0, 'ignore'],
};

/** The configurations of `all` that `want` ({attribute: value}, defaults filled) asks for, in EGL 1.4's order (3.4.1). */
export function chooseConfigs(all, want) {
  if (want[A.CONFIG_ID] !== DONT_CARE) return all.filter((c) => c[A.CONFIG_ID] === want[A.CONFIG_ID]);   // the others are ignored
  const fits = (c) => Object.entries(CRITERIA).every(([k, [, how]]) => {
    const v = want[k];
    if (how === 'ignore' || how === 'pixmap' || v === DONT_CARE) return true;
    if (how === 'transparent') return want[A.TRANSPARENT_TYPE] !== TRANSPARENT_RGB || c[k] === v;
    return how === 'least' ? c[k] >= v : how === 'exact' ? c[k] === v : (c[k] & v) === v;
  });
  // The colour bits counted are those of the components asked for with a size other than 0 and EGL_DONT_CARE.
  const asked = (k) => want[k] !== 0 && want[k] !== DONT_CARE;
  const colour = (c) => (c[A.COLOR_BUFFER_TYPE] === RGB_BUFFER ? [A.RED_SIZE, A.GREEN_SIZE, A.BLUE_SIZE, A.ALPHA_SIZE] : [A.LUMINANCE_SIZE, A.ALPHA_SIZE])
    .reduce((n, k) => n + (asked(k) ? c[k] : 0), 0);
  const caveat = (c) => ({ [NONE]: 0, [SLOW]: 1, [NON_CONFORMANT]: 2 })[c[A.CONFIG_CAVEAT]];
  return all.filter(fits).sort((x, y) => caveat(x) - caveat(y) || (x[A.COLOR_BUFFER_TYPE] === RGB_BUFFER ? 0 : 1) - (y[A.COLOR_BUFFER_TYPE] === RGB_BUFFER ? 0 : 1)
    || colour(y) - colour(x) || x[A.BUFFER_SIZE] - y[A.BUFFER_SIZE] || x[A.SAMPLE_BUFFERS] - y[A.SAMPLE_BUFFERS] || x[A.SAMPLES] - y[A.SAMPLES]
    || x[A.DEPTH_SIZE] - y[A.DEPTH_SIZE] || x[A.STENCIL_SIZE] - y[A.STENCIL_SIZE] || x[A.ALPHA_MASK_SIZE] - y[A.ALPHA_MASK_SIZE]
    || x[A.CONFIG_ID] - y[A.CONFIG_ID]);
}
/** eglChooseConfig's attribute list read: {attribute: value} with the defaults, or the error code. */
export function wantedConfig(pairs) {
  const want = Object.fromEntries(Object.entries(CRITERIA).map(([k, [d]]) => [k, d]));
  for (const [k, v] of pairs) { if (!(k in CRITERIA)) return E.BAD_ATTRIBUTE; want[k] = v; }
  return want;
}

const DPY = 1, SURFACE = 0x10000, CONTEXT = 0x20000;

/**
 * EGL's entries ({ name: [signature, fn] }, MIRAGE's signature letters), over `guest` (PRISM's guest interface) and
 * `host` (above). `vendor` is EGL_VENDOR's answer.
 */
export function egl(guest, { window = () => null, current = () => {}, swap = () => {}, proc = () => 0, vendor = 'MIRAGE', configs = CONFIGS } = {}) {
  let error = E.SUCCESS, inited = false, nextSurface = SURFACE + 1, nextContext = CONTEXT + 1, interval = 1;
  const surfaces = new Map(), contexts = new Map(), texts = new Map();
  const now = { draw: null, read: null, context: null };
  const fail = (e, r = 0) => { error = e; return r; };
  const ok = (r = 1) => { error = E.SUCCESS; return r; };
  const display = (d) => (d !== DPY ? fail(E.BAD_DISPLAY, false) : !inited ? fail(E.NOT_INITIALIZED, false) : true);
  const configOf = (c) => configs[(c >>> 0) - 1];
  const pairs = (p) => { const out = []; if (p) for (let i = 0; ; i += 8) { const k = guest.gets32(p + i); if (k === NONE) break; out.push([k, guest.gets32(p + i + 4)]); } return out; };
  const text = (s) => { if (!texts.has(s)) texts.set(s, guest.string(s)); return texts.get(s); };
  const sizeOf = (s) => { if (s.kind === 'window') { const w = window(s.native); if (w) { s.width = w.width; s.height = w.height; } } return s; };
  const compatible = (s, x) => [A.RED_SIZE, A.GREEN_SIZE, A.BLUE_SIZE, A.ALPHA_SIZE, A.DEPTH_SIZE, A.STENCIL_SIZE].every((k) => s.config[k] === x.config[k]);
  // What was destroyed while current goes when it no longer is (3.5.5, 3.7.1.3).
  const release = () => { for (const o of [now.draw, now.read, now.context]) if (o?.gone) o.dead = true; };
  const makeCurrent = (draw, read, context) => {
    release();
    Object.assign(now, { draw, read, context });
    current(draw && sizeOf(draw), context);
  };
  const out = (p, v) => { if (p) guest.set32(p, v); };

  const api = {
    eglGetError: ['', () => { const e = error; error = E.SUCCESS; return e; }],
    eglGetDisplay: ['p', () => DPY],
    eglInitialize: ['ppp', (d, major, minor) => { if (d !== DPY) return fail(E.BAD_DISPLAY); inited = true; out(major, 1); out(minor, 4); return ok(); }],
    eglTerminate: ['p', (d) => {
      if (d !== DPY) return fail(E.BAD_DISPLAY);
      for (const m of [surfaces, contexts]) for (const [h, o] of m) { m.delete(h); o.gone = true; }
      inited = false;
      return ok();
    }],
    eglQueryString: ['pi', (d, name) => {
      if (!display(d)) return 0;
      const s = { [VENDOR]: vendor, [VERSION]: `1.4 ${vendor}`, [CLIENT_APIS]: 'OpenGL_ES', [EXTENSIONS]: 'EGL_KHR_get_all_proc_addresses EGL_KHR_surfaceless_context' }[name];
      return s === undefined ? fail(E.BAD_PARAMETER) : ok(text(s));
    }],
    eglGetConfigs: ['ppip', (d, list, size, count) => {
      if (!display(d)) return 0;
      if (!count) return fail(E.BAD_PARAMETER);
      const n = list ? Math.max(0, Math.min(size, configs.length)) : configs.length;
      for (let i = 0; list && i < n; i++) guest.set32(list + 4 * i, i + 1);
      guest.set32(count, n);
      return ok();
    }],
    eglChooseConfig: ['pppip', (d, attribs, list, size, count) => {
      if (!display(d)) return 0;
      if (!count) return fail(E.BAD_PARAMETER);
      const want = wantedConfig(pairs(attribs));
      if (typeof want === 'number') return fail(want);
      if (want[A.MATCH_NATIVE_PIXMAP] !== NONE) return fail(E.BAD_NATIVE_PIXMAP);   // there are no pixmaps
      const found = chooseConfigs(configs, want), n = list ? Math.max(0, Math.min(size, found.length)) : found.length;
      for (let i = 0; list && i < n; i++) guest.set32(list + 4 * i, found[i][A.CONFIG_ID]);
      guest.set32(count, n);
      return ok();
    }],
    eglGetConfigAttrib: ['ppip', (d, c, what, value) => {
      if (!display(d)) return 0;
      const cfg = configOf(c);
      if (!cfg) return fail(E.BAD_CONFIG);
      if (!(what in cfg)) return fail(E.BAD_ATTRIBUTE);
      out(value, cfg[what]);
      return ok();
    }],
    eglCreateWindowSurface: ['pppp', (d, c, native, attribs) => {
      if (!display(d)) return 0;
      const cfg = configOf(c);
      if (!cfg) return fail(E.BAD_CONFIG);
      let buffer = BACK_BUFFER;
      for (const [k, v] of pairs(attribs)) {
        if (k === RENDER_BUFFER) { if (v !== BACK_BUFFER && v !== SINGLE_BUFFER) return fail(E.BAD_ATTRIBUTE); buffer = v; }
        else if (k !== VG_COLORSPACE && k !== VG_ALPHA_FORMAT) return fail(E.BAD_ATTRIBUTE);
      }
      // The native window is looked at before the configuration's surface types, as Mesa does.
      const size = native ? window(native) : null;
      if (!size) return fail(E.BAD_NATIVE_WINDOW);
      if (!(cfg[A.SURFACE_TYPE] & WINDOW_BIT)) return fail(E.BAD_MATCH);
      if ([...surfaces.values()].some((s) => s.kind === 'window' && s.native === native)) return fail(E.BAD_ALLOC);   // one surface a window (3.5.1)
      const h = nextSurface++;
      surfaces.set(h, { h, kind: 'window', native, config: cfg, width: size.width, height: size.height, asked: buffer, mipmapLevel: 0, texture: [NO_TEXTURE, NO_TEXTURE, 0] });
      return ok(h);
    }],
    eglCreatePbufferSurface: ['ppp', (d, c, attribs) => {
      if (!display(d)) return 0;
      const cfg = configOf(c);
      if (!cfg) return fail(E.BAD_CONFIG);
      let width = 0, height = 0, largest = 0, format = NO_TEXTURE, target = NO_TEXTURE, mipmap = 0;
      for (const [k, v] of pairs(attribs)) {
        if (k === WIDTH) width = v; else if (k === HEIGHT) height = v; else if (k === LARGEST_PBUFFER) largest = v;
        else if (k === TEXTURE_FORMAT) { if (v !== NO_TEXTURE && v !== TEXTURE_RGB && v !== TEXTURE_RGBA) return fail(E.BAD_ATTRIBUTE); format = v; }
        else if (k === TEXTURE_TARGET) { if (v !== NO_TEXTURE && v !== TEXTURE_2D) return fail(E.BAD_ATTRIBUTE); target = v; }
        else if (k === MIPMAP_TEXTURE) mipmap = v;
        else if (k !== VG_COLORSPACE && k !== VG_ALPHA_FORMAT) return fail(E.BAD_ATTRIBUTE);
      }
      if (!(cfg[A.SURFACE_TYPE] & PBUFFER_BIT)) return fail(E.BAD_MATCH);
      if (width < 0 || height < 0) return fail(E.BAD_PARAMETER);
      // No configuration binds to a texture (EGL_BIND_TO_TEXTURE_RGB(A) false), so a texture format is not this one's.
      if ((format === TEXTURE_RGB && !cfg[A.BIND_TO_TEXTURE_RGB]) || (format === TEXTURE_RGBA && !cfg[A.BIND_TO_TEXTURE_RGBA])) return fail(E.BAD_ATTRIBUTE);
      if ((format === NO_TEXTURE) !== (target === NO_TEXTURE)) return fail(E.BAD_MATCH);
      const max = cfg[A.MAX_PBUFFER_WIDTH];
      if (width > max || height > max) { if (!largest) return fail(E.BAD_ALLOC); width = Math.min(width, max); height = Math.min(height, max); }
      const h = nextSurface++;
      surfaces.set(h, { h, kind: 'pbuffer', config: cfg, width, height, largest, asked: BACK_BUFFER, mipmapLevel: 0, texture: [format, target, mipmap] });
      return ok(h);
    }],
    eglCreatePixmapSurface: ['pppp', (d, c, pixmap) => { if (!display(d)) return 0; const cfg = configOf(c); if (!cfg) return fail(E.BAD_CONFIG); return fail(!pixmap || cfg[A.SURFACE_TYPE] & PIXMAP_BIT ? E.BAD_NATIVE_PIXMAP : E.BAD_MATCH); }],
    eglCreatePbufferFromClientBuffer: ['puppp', (d, type, buffer, c) => {
      if (!display(d)) return 0;
      if (type !== OPENVG_IMAGE) return fail(E.BAD_PARAMETER);
      return fail(configOf(c) ? E.BAD_ACCESS : E.BAD_CONFIG);                    // no OpenVG
    }],
    eglDestroySurface: ['pp', (d, h) => {
      if (!display(d)) return 0;
      const s = surfaces.get(h);
      if (!s) return fail(E.BAD_SURFACE);
      surfaces.delete(h); s.gone = true;
      if (s !== now.draw && s !== now.read) s.dead = true;
      return ok();
    }],
    eglQuerySurface: ['ppip', (d, h, what, value) => {
      if (!display(d)) return 0;
      const s = surfaces.get(h);
      if (!s) return fail(E.BAD_SURFACE);
      sizeOf(s);
      const v = {
        // EGL_RENDER_BUFFER: a window's as it was asked (3.5.6); the context's query says which one is drawn to.
        [A.CONFIG_ID]: s.config[A.CONFIG_ID], [WIDTH]: s.width, [HEIGHT]: s.height, [RENDER_BUFFER]: s.asked,
        [TEXTURE_FORMAT]: s.texture[0], [TEXTURE_TARGET]: s.texture[1], [MIPMAP_TEXTURE]: s.texture[2], [MIPMAP_LEVEL]: s.mipmapLevel,
        [SWAP_BEHAVIOR]: BUFFER_DESTROYED, [MULTISAMPLE_RESOLVE]: RESOLVE_DEFAULT,
        [HORIZONTAL_RESOLUTION]: UNKNOWN, [VERTICAL_RESOLUTION]: UNKNOWN, [PIXEL_ASPECT_RATIO]: UNKNOWN,
        [VG_ALPHA_FORMAT]: VG_ALPHA_NONPRE, [VG_COLORSPACE]: VG_COLORSPACE_SRGB,
      }[what];
      // EGL_LARGEST_PBUFFER is a pbuffer's; of any other surface, the value is left as it was (3.5.6).
      if (what === LARGEST_PBUFFER) { if (s.kind === 'pbuffer') out(value, s.largest); return ok(); }
      if (v === undefined) return fail(E.BAD_ATTRIBUTE);
      out(value, v);
      return ok();
    }],
    eglSurfaceAttrib: ['ppii', (d, h, what, v) => {
      if (!display(d)) return 0;
      const s = surfaces.get(h);
      if (!s) return fail(E.BAD_SURFACE);
      if (what === MIPMAP_LEVEL) { s.mipmapLevel = v; return ok(); }
      if (what === SWAP_BEHAVIOR) return v === BUFFER_DESTROYED ? ok() : v === BUFFER_PRESERVED ? fail(s.config[A.SURFACE_TYPE] & SWAP_PRESERVED_BIT ? E.BAD_PARAMETER : E.BAD_MATCH) : fail(E.BAD_PARAMETER);
      if (what === MULTISAMPLE_RESOLVE) return v === RESOLVE_DEFAULT ? ok() : v === RESOLVE_BOX ? fail(s.config[A.SURFACE_TYPE] & RESOLVE_BOX_BIT ? E.BAD_PARAMETER : E.BAD_MATCH) : fail(E.BAD_PARAMETER);
      return fail(E.BAD_ATTRIBUTE);
    }],
    eglBindTexImage: ['ppi', (d, h, buffer) => bindTex(d, h, buffer)],
    eglReleaseTexImage: ['ppi', (d, h, buffer) => bindTex(d, h, buffer)],
    eglSwapInterval: ['pi', (d, n) => {
      if (!display(d)) return 0;
      if (!now.context) return fail(E.BAD_CONTEXT);
      if (!now.draw) return fail(E.BAD_SURFACE);
      interval = Math.max(now.draw.config[A.MIN_SWAP_INTERVAL], Math.min(now.draw.config[A.MAX_SWAP_INTERVAL], n));
      return ok();
    }],
    eglBindAPI: ['u', (api) => (api === OPENGL_ES_API ? ok() : fail(E.BAD_PARAMETER))],   // OpenGL and OpenVG are not here
    eglQueryAPI: ['', () => ok(OPENGL_ES_API)],
    eglWaitClient: ['', () => ok()],
    eglWaitGL: ['', () => ok()],
    eglWaitNative: ['i', (engine) => (engine === CORE_NATIVE_ENGINE ? ok() : fail(E.BAD_PARAMETER))],
    eglReleaseThread: ['', () => { if (now.context || now.draw || now.read) makeCurrent(null, null, null); return ok(); }],
    eglCreateContext: ['pppp', (d, c, share, attribs) => {
      if (!display(d)) return 0;
      const cfg = configOf(c);
      if (!cfg) return fail(E.BAD_CONFIG);
      if (share && !contexts.has(share)) return fail(E.BAD_CONTEXT);
      let version = 1;
      for (const [k, v] of pairs(attribs)) { if (k !== CONTEXT_CLIENT_VERSION) return fail(E.BAD_ATTRIBUTE); version = v; }
      if (version !== 1 && version !== 2) return fail(E.BAD_MATCH);
      if (!(cfg[A.RENDERABLE_TYPE] & (version === 2 ? ES2_BIT : ES_BIT))) return fail(E.BAD_CONFIG);
      const h = nextContext++;
      contexts.set(h, { h, config: cfg, version });
      return ok(h);
    }],
    eglDestroyContext: ['pp', (d, h) => {
      if (!display(d)) return 0;
      const x = contexts.get(h);
      if (!x) return fail(E.BAD_CONTEXT);
      contexts.delete(h); x.gone = true;
      if (x !== now.context) x.dead = true;
      return ok();
    }],
    eglMakeCurrent: ['pppp', (d, draw, read, ctx) => {
      if (d !== DPY) return fail(E.BAD_DISPLAY);
      // Releasing needs only a display (3.7.3); anything else, an initialised one.
      if (!ctx) {
        if (draw || read) return fail(E.BAD_MATCH);
        if (now.context || now.draw || now.read) makeCurrent(null, null, null);
        return ok();
      }
      if (!inited) return fail(E.NOT_INITIALIZED);
      const x = contexts.get(ctx);
      if (!x) return fail(E.BAD_CONTEXT);
      if (!draw !== !read) return fail(E.BAD_MATCH);
      const sd = draw ? surfaces.get(draw) : null, sr = read ? surfaces.get(read) : null;
      if ((draw && !sd) || (read && !sr)) return fail(E.BAD_SURFACE);
      // No surface at all: EGL_KHR_surfaceless_context, which this EGL advertises.
      if (sd && (!compatible(sd, x) || !compatible(sr, x))) return fail(E.BAD_MATCH);
      makeCurrent(sd, sr, x);
      return ok();
    }],
    eglGetCurrentContext: ['', () => ok(now.context ? now.context.h : 0)],
    eglGetCurrentDisplay: ['', () => ok(now.context ? DPY : 0)],
    eglGetCurrentSurface: ['i', (which) => {
      if (which !== DRAW && which !== READ) return fail(E.BAD_PARAMETER);
      const s = which === DRAW ? now.draw : now.read;
      return ok(s ? s.h : 0);
    }],
    eglQueryContext: ['ppip', (d, h, what, value) => {
      if (!display(d)) return 0;
      const x = contexts.get(h);
      if (!x) return fail(E.BAD_CONTEXT);
      const v = what === A.CONFIG_ID ? x.config[A.CONFIG_ID] : what === CONTEXT_CLIENT_TYPE ? OPENGL_ES_API : what === CONTEXT_CLIENT_VERSION ? x.version
        : what === RENDER_BUFFER ? (x === now.context && now.draw ? BACK_BUFFER : NONE) : undefined;
      if (v === undefined) return fail(E.BAD_ATTRIBUTE);
      out(value, v);
      return ok();
    }],
    eglSwapBuffers: ['pp', (d, h) => {
      if (!display(d)) return 0;
      const s = surfaces.get(h);
      if (!s || !now.context || s !== now.draw) return fail(E.BAD_SURFACE);
      if (s.kind !== 'window') return ok();                                  // a pbuffer has no front buffer to show
      const r = swap(sizeOf(s), interval);
      return r === undefined ? ok() : r;                                      // a host's own answer (MIRAGE: wait and restart)
    }],
    eglCopyBuffers: ['ppp', (d, h) => { if (!display(d)) return 0; return fail(surfaces.has(h) ? E.BAD_NATIVE_PIXMAP : E.BAD_SURFACE); }],
    eglGetProcAddress: ['p', (p) => { const n = p ? guest.cstr(p) : ''; return /^(gl|egl)[A-Z]/.test(n) ? proc(n) : 0; }],
  };
  function bindTex(d, h, buffer) {
    if (!display(d)) return 0;
    const s = surfaces.get(h);
    if (!s) return fail(E.BAD_SURFACE);
    if (buffer !== BACK_BUFFER) return fail(E.BAD_PARAMETER);
    return fail(E.BAD_MATCH);                       // no surface here has a texture format
  }
  return api;
}

/** The C signatures (PRISM's builtins). */
export function eglBuiltins(T) {
  const I = T.INT, U = T.UINT, P = T.ptr(T.CHAR), V = T.VOID;
  const f = (ret, ...params) => ({ ret, params });
  return {
    eglGetError: f(I), eglGetDisplay: f(P, P), eglInitialize: f(U, P, P, P), eglTerminate: f(U, P), eglQueryString: f(P, P, I),
    eglGetConfigs: f(U, P, P, I, P), eglChooseConfig: f(U, P, P, P, I, P), eglGetConfigAttrib: f(U, P, P, I, P),
    eglCreateWindowSurface: f(P, P, P, U, P), eglCreatePbufferSurface: f(P, P, P, P), eglCreatePixmapSurface: f(P, P, P, U, P),
    eglCreatePbufferFromClientBuffer: f(P, P, U, P, P, P), eglDestroySurface: f(U, P, P), eglQuerySurface: f(U, P, P, I, P),
    eglSurfaceAttrib: f(U, P, P, I, I), eglBindTexImage: f(U, P, P, I), eglReleaseTexImage: f(U, P, P, I), eglSwapInterval: f(U, P, I),
    eglBindAPI: f(U, U), eglQueryAPI: f(U), eglWaitClient: f(U), eglWaitGL: f(U), eglWaitNative: f(U, I), eglReleaseThread: f(U),
    eglCreateContext: f(P, P, P, P, P), eglDestroyContext: f(U, P, P), eglMakeCurrent: f(U, P, P, P, P),
    eglGetCurrentContext: f(P), eglGetCurrentDisplay: f(P), eglGetCurrentSurface: f(P, I), eglQueryContext: f(U, P, P, I, P),
    eglSwapBuffers: f(U, P, P), eglCopyBuffers: f(U, P, P, U), eglGetProcAddress: f(T.ptr(V), P),
  };
}

/*
 * PRISM's host: a window is gl.js's framebuffer, `width` x `height` whatever native window the program names (any but
 * 0); a surface made current sizes the framebuffer (a surfaceless context keeps the one there is); eglSwapBuffers of a
 * window ends a frame, as glutSwapBuffers does: `onFrame(n, pixels, w, h)` for the frames listed, `onSwap(n, gl)` at each.
 */
export function installEgl(M, { width = 300, height = 300, frames = null, onFrame = null, onSwap = null } = {}) {
  const gl = M.gl;
  if (!gl) throw new Error('egl: needs the gl environment');
  const G = guestOf(M), want = frames ? new Set(frames) : null, procs = new Map();
  let swaps = 0;
  const api = egl(G, {
    vendor: 'PRISM',
    window: () => ({ width, height }),
    current: (s) => { if (s && s.width && s.height && (gl.state.win?.width !== s.width || gl.state.win?.height !== s.height)) gl.resize(s.width, s.height); },
    swap: () => {
      if (want?.has(swaps) && onFrame) onFrame(swaps, gl.readPixels(), gl.state.win.width, gl.state.win.height);
      if (onSwap) onSwap(swaps, gl);
      swaps++;
    },
    proc: (n) => {
      if (typeof M.rt[n] !== 'function') return 0;
      if (!procs.has(n)) procs.set(n, G.entry(`egl$${n}`, (...a) => M.rt[n](...a)));
      return procs.get(n);
    },
  });
  for (const [k, [, f]] of Object.entries(api)) M.rt[k] = f;
  M.egl = { api, swaps: () => swaps };
  return api;
}
