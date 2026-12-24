// glx.js — GLX for an X client that draws with GL, on src/env/gl.js and the X11 shim.
//
// GLX is the seam between an X window and a GL context, and here both are PRISM's, so the seam is
// thin: glXChooseVisual answers one TrueColor visual, glXCreateContext a handle, glXMakeCurrent
// binds gl.js to the framebuffer of the window it names (gl.bindDrawable: one per X window, at the
// window's size in x11.js's tree), and glXSwapBuffers is the frame boundary -- where a host takes the
// picture (`onSwap(index, gl, window)`), and where a gate takes the frames it asked for (`frames`,
// `onFrame(index, rgba, w, h, window)`), as glut.js does. Two top-level windows -- Blender's main
// window and its render window -- each draw into their own framebuffer and are each presented, named.
//
// A context is gl.js's (createContext): a state of its own, and the textures, lists and buffers of the
// contexts it shares with. GLX sets its viewport and scissor box to the drawable's size the first time it
// is made current. A pbuffer (GLX 1.3) is gl.js's off-screen drawable; those entry points are here for a
// program that links them, though the version answered stays 1.1.
//
// The XFree86 VidMode and DGA extensions GLQuake's platform layer names are answered "not present"
// by their QueryVersion, which is the case the program is written to handle; their other entry points
// refuse, because a program that called them after that answer would be relying on something no X
// server here offers.

import { layoutOf } from './x11-layout.js';
import { guestOf } from '../runtime/guest.js';

/*
 * Host options: `procAddress(name)` answers glXGetProcAddressARB with an entry address of the host's
 * (MIRAGE's stubs) or 0, in place of binding gl.js's function through M.mod.bindFunc (PRISM's own way,
 * and the default when there is a bindFunc).
 */
// `x11` is installX11's returned state, for a host that installed X11 on another object than M (MIRAGE); default M.x11.
export function installGlx(M, { frames = null, onFrame = null, onSwap = null, onFlush = null, procAddress = null, x11 = null } = {}) {
  const xs = () => x11 ?? M.x11;
  const gl = M.gl;
  if (!gl) throw new Error('glx: needs the gl environment');
  // What was drawn to the front buffer and flushed is on the screen too, with no swap (gl.js glFlush).
  if (onFlush) gl.onFrontFlush = () => onFlush(gl);
  const want = frames ? new Set(frames) : null;
  const last = frames ? Math.max(...frames) : Infinity;
  const s = { swaps: 0, window: { w: 640, h: 480 }, sizes: new Map(), context: 0, drawable: 0, contexts: new Map(), nextContext: 1, pbuffers: new Map(), nextPbuffer: 0x7000001 };
  const G = guestOf(M);
  /*
   * A window's size: its size now in x11.js's tree (it follows XResizeWindow), else what the program's
   * own XCreateWindow(dpy, parent, x, y, w, h, ...) asked for, else the last window made.
   */
  const createWindow = M.rt.XCreateWindow;
  M.rt.XCreateWindow = (...a) => {
    s.window = { w: a[4] | 0, h: a[5] | 0 };
    const id = createWindow(...a);
    s.sizes.set(id >>> 0, s.window);
    return id;
  };
  const sizeOf = (w) => { const win = xs()?.windows?.get?.(w); return win ? { w: win.w, h: win.h } : s.sizes.get(w >>> 0) ?? s.window; };
  // A window destroyed takes its framebuffer with it.
  const destroyWindow = M.rt.XDestroyWindow;
  if (destroyWindow) M.rt.XDestroyWindow = (d, w) => { gl.dropDrawable(w >>> 0); s.sizes.delete(w >>> 0); return destroyWindow(d, w); };
  // GLX_VENDOR 1, GLX_VERSION 2, GLX_EXTENSIONS 3, for the client's, the server's and the screen's: one library
  // answers for all three, at glXQueryVersion's 1.1, with no extension of its own. One string each a display, whose
  // memory is the program's that opened it.
  const NAMES = { 1: 'PRISM', 2: '1.1', 3: '' };
  const nameString = (d, n) => {
    const strings = xs().displayOf(d)?.glxNames ?? new Map();
    if (NAMES[n] === undefined) return 0;
    if (!strings.has(n)) { const b = new TextEncoder().encode(NAMES[n] + '\0'), p = G.malloc(b.length); G.copyOut(p, b); strings.set(n, p); }
    return strings.get(n);
  };
  Object.assign(M.rt, {
    /*
     * GLX 1.4's glXGetProcAddressARB: the address of a GL entry point this environment implements --
     * bound as dlsym binds libGL's (src/env/dl.js), under the library's own name -- and NULL for any
     * other, as for an extension the driver does not have. Doom 3's glimp_dlopen takes it from libGL
     * with dlsym and asks it for every extension function the GL_EXTENSIONS string advertised.
     */
    glXGetProcAddressARB: (namePtr) => {
      const name = namePtr ? G.cstr(namePtr) : '';
      if (!/^gl/.test(name) || typeof M.rt[name] !== 'function') return 0;
      if (procAddress) return procAddress(name) >>> 0;
      if (!M.mod.bindFunc) return 0;
      const link = `libGL.so$${name}`, known = M.mod.funcs.get(link);
      return (known?.fn ? known : M.mod.bindFunc(link, M.rt[name])).addr;
    },
    glXChooseVisual: (_d, _screen, attribs) => {
      // The one visual there is has no stereo pair, so a list asking for one is matched by nothing.
      // GLX_USE_GL, GLX_RGBA, GLX_DOUBLEBUFFER and GLX_STEREO stand alone; every other name has a value.
      for (let p = attribs; p && G.gets32(p) !== 0;) {
        const name = G.gets32(p);
        if (name === 6) return 0;
        p += name === 1 || name === 4 || name === 5 ? 4 : 8;
      }
      // XVisualInfo in the program's layout (x11.js's: i386's 40 bytes, or x86-64's 64)
      const ly = xs()?.layout ?? layoutOf('i386'), size = ly.L.visualInfo.size;
      const vi = G.malloc(size);
      G.fill(vi, size, 0);
      // The display's 24-bit TrueColor Visual (x11.js), which a program reads for its XCreateWindow and colormap.
      for (const [f, v] of [['visual', xs()?.visualFor?.(_d, 24) ?? 0], ['visualid', 2], ['screen', _screen | 0], ['depth', 24],
        ['class', 4 /* TrueColor */], ['red_mask', 0xff0000], ['green_mask', 0x00ff00], ['blue_mask', 0x0000ff], ['colormap_size', 256],
        ['bits_per_rgb', 8]]) ly.put(G, vi, 'visualInfo', f, v);
      return vi;
    },
    glXCreateContext: (_d, _vi, share) => { const id = s.nextContext++; s.contexts.set(id, gl.createContext(s.contexts.get(share >>> 0) ?? null)); return id; },
    // GLX 1.3: one frame buffer configuration, the visual's, with alpha in a pbuffer.
    glXChooseFBConfig: (_d, _screen, _attribs, countPtr) => {
      const list = G.malloc(8);
      G.set32(list, 1); G.set32(list + 4, 0);
      if (countPtr) G.set32(countPtr, 1);
      return list;
    },
    glXCreateNewContext: (d, _config, _type, share, direct) => M.rt.glXCreateContext(d, 0, share, direct),
    glXCreatePbuffer: (_d, _config, attribs) => {
      const at = {};
      for (let p = attribs; p && G.gets32(p) !== 0; p += 8) at[G.gets32(p)] = G.gets32(p + 4);
      const id = s.nextPbuffer++;
      s.pbuffers.set(id, gl.createDrawable(at[0x8041] ?? 0, at[0x8040] ?? 0));          // GLX_PBUFFER_WIDTH, _HEIGHT
      return id;
    },
    glXDestroyPbuffer: (_d, id) => { gl.dropDrawable(s.pbuffers.get(id >>> 0)); s.pbuffers.delete(id >>> 0); },
    glXMakeContextCurrent: (d, draw, read, ctx) => {
      if (draw !== read) throw new Error('glx: glXMakeContextCurrent with one drawable to draw into and another to read is not implemented');
      return M.rt.glXMakeCurrent(d, draw, ctx);
    },
    /*
     * The window's own framebuffer, made at its size the first time and again whenever that changed:
     * ET's vid_restart destroys its 800x600 window and context and makes a 1024x768 pair current, and
     * a framebuffer sized only once left the game drawing 1024x768 into 800x600 (its menu cut off).
     */
    glXMakeCurrent: (_d, w, ctx) => {
      s.context = ctx >>> 0; s.drawable = ctx ? w >>> 0 : 0;
      if (!ctx) return 1;
      const pbuffer = s.pbuffers.get(w >>> 0);
      // A handle another implementation of glXCreateContext gave (MIRAGE's own): its objects are the current context's.
      if (!s.contexts.has(s.context)) s.contexts.set(s.context, gl.createContext(gl.context));
      const context = s.contexts.get(s.context);
      if (pbuffer) { gl.makeCurrent(context, pbuffer); return 1; }
      const { w: width, h: height } = sizeOf(w);
      gl.bindDrawable(w >>> 0, width, height);
      gl.useContext(context);
      return 1;
    },
    // The current drawable's picture. A swap of a window that is not current has no framebuffer bound to
    // read; it is counted and not presented (GLX swaps it; no program here does that).
    glXSwapBuffers: (_d, w) => {
      const win = w >>> 0, current = win === s.drawable || !win;
      if (current && want?.has(s.swaps) && onFrame) onFrame(s.swaps, gl.readPixels(), gl.state.width, gl.state.height, s.drawable);
      if (current && onSwap) onSwap(s.swaps, gl, s.drawable);
      if (s.swaps++ >= last) throw new Error('__glx_done');
    },
    glXDestroyContext: (_d, ctx) => { const c = s.contexts.get(ctx >>> 0); if (c) gl.deleteContext(c); s.contexts.delete(ctx >>> 0); },
    /*
     * The rest of GLX 1.1 (<GL/glx.h> of Mesa 2.x and 3.x): the extension is there, at version 1.1 --
     * the newest whose macro those headers and PRISM's define -- with no events or errors of its own,
     * rendering is direct (it is all in this address space), and a context has no state apart from gl.js's
     * to copy. glXGetConfig describes the one visual glXChooseVisual answers.
     */
    glXQueryExtension: (_d, err, ev) => { if (err) G.set32(err, 0); if (ev) G.set32(ev, 0); return 1; },
    glXQueryVersion: (_d, major, minor) => { if (major) G.set32(major, 1); if (minor) G.set32(minor, 1); return 1; },
    glXIsDirect: () => 1,
    glXCopyContext: () => {},
    glXWaitGL: () => {},
    glXWaitX: () => {},
    glXGetCurrentContext: () => s.context || (gl.state.win ? 1 : 0),
    glXGetCurrentDrawable: () => s.drawable,
    glXGetConfig: (_d, _vi, attr, value) => {
      const v = glxConfig(attr | 0, gl);
      if (v === undefined) return 2;               // GLX_BAD_ATTRIBUTE
      if (value) G.set32(value, v);
      return 0;
    },
    glXGetClientString: (d, name) => nameString(d, name | 0),
    glXQueryServerString: (d, _screen, name) => nameString(d, name | 0),
    glXQueryExtensionsString: (d) => nameString(d, 3),
    // VidMode's gamma ramp and the DGA mouse are the X server's (src/env/x11.js), for a program with or without GL.
  });
  M.rt.glXGetProcAddress = M.rt.glXGetProcAddressARB;      // GLX 1.4's name for it
  M.glx = s;
  return s;
}

/*
 * glXGetConfig's answers for the visual: 24-bit RGB, double-buffered, no alpha (the WebGL canvas is
 * opaque, gl.js answers GL_ALPHA_BITS 0), gl.js's 24-bit depth and its stencil and accumulation buffers.
 * Attribute numbers from <GL/glx.h> (_GLX_CONFIGS).
 */
function glxConfig(attr, gl) {
  const accum = gl.state.win?.accum ? 16 : 0;
  return { 1: 1, 2: 24, 3: 0, 4: 1, 5: 1, 6: 0, 7: 0, 8: 8, 9: 8, 10: 8, 11: 0, 12: 24, 13: gl.state.stencilBits | 0,
    14: accum, 15: accum, 16: accum, 17: 0 }[attr];
}

export function glxBuiltins(T) {
  const I = T.INT, V = T.VOID, P = T.ptr(T.CHAR), U = T.UINT;
  const f = (ret, ...params) => ({ ret, params });
  return {
    glXGetProcAddressARB: f(P, P), glXChooseVisual: f(P, P, I, P), glXCreateContext: f(P, P, P, P, I), glXMakeCurrent: f(I, P, U, P),
    glXSwapBuffers: f(V, P, U), glXDestroyContext: f(V, P, P),
    glXChooseFBConfig: f(P, P, I, P, P), glXCreateNewContext: f(P, P, P, I, P, I), glXCreatePbuffer: f(U, P, P, P), glXDestroyPbuffer: f(V, P, U),
    glXMakeContextCurrent: f(I, P, U, U, P),
    glXQueryExtension: f(I, P, P, P), glXQueryVersion: f(I, P, P, P), glXIsDirect: f(I, P, P), glXCopyContext: f(V, P, P, P, U),
    glXWaitGL: f(V), glXWaitX: f(V), glXGetCurrentDrawable: f(U), glXGetConfig: f(I, P, P, I, P),
    glXGetProcAddress: f(P, P), glXGetClientString: f(P, P, I), glXQueryServerString: f(P, P, I, I), glXQueryExtensionsString: f(P, P, I),
  };
}
