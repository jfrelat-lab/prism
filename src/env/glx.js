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
// The contexts are kept apart only in their viewport and scissor box, which GLX sets to the drawable's
// size the first time a context is made current and which a context keeps from then on; the rest of
// gl.js's state (matrices, enables, lights) is one, seen unchanged from one context to the other. A
// program whose contexts share their objects (GHOST shares every window's with the first) and that sets
// what it draws with before drawing, as Blender does, cannot tell; one that relies on two contexts'
// own matrices or enables would.
//
// The XFree86 VidMode and DGA extensions GLQuake's platform layer names are answered "not present"
// by their QueryVersion, which is the case the program is written to handle; their other entry points
// refuse, because a program that called them after that answer would be relying on something no X
// server here offers.

import { layoutOf } from './x11-layout.js';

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
  const s = { swaps: 0, window: { w: 640, h: 480 }, sizes: new Map(), context: 0, drawable: 0, contexts: new Map(), nextContext: 1 };
  const dv = () => M.mod.dv;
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
  const refuse = (name) => () => { throw new Error(`glx: ${name} after its QueryVersion answered "not present"`); };
  /*
   * The gamma ramp, as a server with the VidMode extension keeps it: 256 entries a channel, identity until
   * a program sets one, which is kept (s.gammaRamp) for a host to apply. Doom 3's glimp.cpp calls these
   * without asking QueryVersion and reads the ramp size into an uninitialised local, so a display that
   * answered "missing" left it a garbage size, a NULL malloc and a resample written from address 0 over
   * the engine's statics. Every X server of its day had the extension; this answers as one did.
   */
  const RAMP = 256;
  const ramp = () => (s.gammaRamp ??= [0, 1, 2].map(() => Uint16Array.from({ length: RAMP }, (_, i) => i * 257)));
  const gammaRampSize = (_dpy, _screen, out) => { if (out) dv().setInt32(out, RAMP, true); return 1; };
  const getGammaRamp = (_dpy, _screen, size, r, g, b) => {
    if (size !== RAMP) return 0;
    [r, g, b].forEach((p, c) => { if (p) ramp()[c].forEach((v, i) => dv().setUint16(p + 2 * i, v, true)); });
    return 1;
  };
  const setGammaRamp = (_dpy, _screen, size, r, g, b) => {
    if (size !== RAMP) return 0;
    [r, g, b].forEach((p, c) => { if (p) for (let i = 0; i < RAMP; i++) ramp()[c][i] = dv().getUint16(p + 2 * i, true); });
    return 1;
  };
  Object.assign(M.rt, {
    /*
     * GLX 1.4's glXGetProcAddressARB: the address of a GL entry point this environment implements --
     * bound as dlsym binds libGL's (src/env/dl.js), under the library's own name -- and NULL for any
     * other, as for an extension the driver does not have. Doom 3's glimp_dlopen takes it from libGL
     * with dlsym and asks it for every extension function the GL_EXTENSIONS string advertised.
     */
    glXGetProcAddressARB: (namePtr) => {
      const name = namePtr ? M.mod.cstr(namePtr) : '';
      if (!/^gl/.test(name) || typeof M.rt[name] !== 'function') return 0;
      if (procAddress) return procAddress(name) >>> 0;
      if (!M.mod.bindFunc) return 0;
      const link = `libGL.so$${name}`, known = M.mod.funcs.get(link);
      return (known?.fn ? known : M.mod.bindFunc(link, M.rt[name])).addr;
    },
    glXChooseVisual: (_d, _screen, attribs) => {
      // The one visual there is has no stereo pair, so a list asking for one is matched by nothing.
      // GLX_USE_GL, GLX_RGBA, GLX_DOUBLEBUFFER and GLX_STEREO stand alone; every other name has a value.
      for (let p = attribs; p && dv().getInt32(p, true) !== 0;) {
        const name = dv().getInt32(p, true);
        if (name === 6) return 0;
        p += name === 1 || name === 4 || name === 5 ? 4 : 8;
      }
      // XVisualInfo in the program's layout (x11.js's: i386's 40 bytes, or x86-64's 64)
      const ly = xs()?.layout ?? layoutOf('i386'), size = ly.L.visualInfo.size;
      const vi = M.rt.malloc(size);
      M.u8.fill(0, vi, vi + size);
      // The display's 24-bit TrueColor Visual (x11.js), which a program reads for its XCreateWindow and colormap.
      for (const [f, v] of [['visual', xs()?.visualFor?.(_d, 24) ?? 0], ['visualid', 2], ['screen', _screen | 0], ['depth', 24],
        ['class', 4 /* TrueColor */], ['red_mask', 0xff0000], ['green_mask', 0x00ff00], ['blue_mask', 0x0000ff], ['colormap_size', 256],
        ['bits_per_rgb', 8]]) ly.put(dv(), vi, 'visualInfo', f, v);
      return vi;
    },
    // A context: its handle, and the viewport and scissor box it keeps (null until first made current).
    glXCreateContext: () => { const id = s.nextContext++; s.contexts.set(id, null); return id; },
    /*
     * The window's own framebuffer, made at its size the first time and again whenever that changed:
     * ET's vid_restart destroys its 800x600 window and context and makes a 1024x768 pair current, and
     * a framebuffer sized only once left the game drawing 1024x768 into 800x600 (its menu cut off).
     */
    glXMakeCurrent: (_d, w, ctx) => {
      const st = gl.state;
      if (s.contexts.has(s.context)) s.contexts.set(s.context, { viewport: [...st.viewport], scissor: [...st.scissor] });
      s.context = ctx >>> 0; s.drawable = ctx ? w >>> 0 : 0;
      if (!ctx) return 1;
      const { w: width, h: height } = sizeOf(w), kept = s.contexts.get(ctx >>> 0);
      gl.bindDrawable(w >>> 0, width, height);
      // GLX 1.4, 3.3.7: the first time a context is made current, its viewport and scissor box are the drawable's size.
      M.rt.glViewport(...(kept?.viewport ?? [0, 0, width, height]));
      M.rt.glScissor(...(kept?.scissor ?? [0, 0, width, height]));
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
    glXDestroyContext: (_d, ctx) => { s.contexts.delete(ctx >>> 0); },
    /*
     * The rest of GLX 1.1 (<GL/glx.h> of Mesa 2.x and 3.x): the extension is there, at version 1.1 --
     * the newest whose macro those headers and PRISM's define -- with no events or errors of its own,
     * rendering is direct (it is all in this address space), and a context has no state apart from gl.js's
     * to copy. glXGetConfig describes the one visual glXChooseVisual answers.
     */
    glXQueryExtension: (_d, err, ev) => { if (err) dv().setInt32(err, 0, true); if (ev) dv().setInt32(ev, 0, true); return 1; },
    glXQueryVersion: (_d, major, minor) => { if (major) dv().setInt32(major, 1, true); if (minor) dv().setInt32(minor, 1, true); return 1; },
    glXIsDirect: () => 1,
    glXCopyContext: () => {},
    glXWaitGL: () => {},
    glXWaitX: () => {},
    glXGetCurrentContext: () => s.context || (gl.state.win ? 1 : 0),
    glXGetCurrentDrawable: () => s.drawable,
    glXGetConfig: (_d, _vi, attr, value) => {
      const v = glxConfig(attr | 0, gl);
      if (v === undefined) return 2;               // GLX_BAD_ATTRIBUTE
      if (value) dv().setInt32(value, v, true);
      return 0;
    },
    XF86VidModeQueryVersion: () => 0,
    /*
     * THE DGA MOUSE. XFree86-DGA is how these games read a mouse by default (in_dgamouse 1 in
     * GLQuake, Quake III and Enemy Territory): the server reports relative motion and the pointer
     * stops being a position. Refusing it sent them to their fallback, which warps the pointer to
     * the centre and waits for the motion event a real server sends for the warp -- one this Xlib
     * does not send -- so Enemy Territory's menu cursor never left the corner. Only the mouse
     * part is here: DirectVideo with any other flag is refused.
     */
    XF86DGAQueryVersion: (_dpy, major, minor) => {
      if (major) dv().setInt32(major, 1, true);
      if (minor) dv().setInt32(minor, 0, true);
      return 1;
    },
    XF86VidModeGetAllModeLines: refuse('XF86VidModeGetAllModeLines'),
    XF86VidModeSwitchToMode: refuse('XF86VidModeSwitchToMode'),
    XF86VidModeSetViewPort: refuse('XF86VidModeSetViewPort'),
    // the ramp calls (see RAMP above); the 1.0 gamma triple is still refused
    XF86VidModeGetGamma: refuse('XF86VidModeGetGamma'), XF86VidModeSetGamma: refuse('XF86VidModeSetGamma'),
    XF86VidModeGetGammaRampSize: gammaRampSize, XF86VidModeGetGammaRamp: getGammaRamp, XF86VidModeSetGammaRamp: setGammaRamp,
    XF86DGADirectVideo: (_dpy, _screen, flags) => {
      if (flags & ~0x4) throw new Error(`glx: XF86DGADirectVideo with flags 0x${(flags >>> 0).toString(16)}: only the DGA mouse is implemented`);
      if (xs()) xs().dgaMouse = (flags & 0x4) !== 0;         // XF86DGADirectMouse
      return 1;
    },
  });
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
    glXQueryExtension: f(I, P, P, P), glXQueryVersion: f(I, P, P, P), glXIsDirect: f(I, P, P), glXCopyContext: f(V, P, P, P, U),
    glXWaitGL: f(V), glXWaitX: f(V), glXGetCurrentDrawable: f(U), glXGetConfig: f(I, P, P, I, P),
    XF86VidModeQueryVersion: f(I, P, P, P), XF86DGAQueryVersion: f(I, P, P, P),
    XF86VidModeGetAllModeLines: f(I, P, I, P, P), XF86VidModeSwitchToMode: f(I, P, I, P),
    XF86VidModeSetViewPort: f(I, P, I, I, I), XF86VidModeGetGamma: f(I, P, I, P), XF86VidModeSetGamma: f(I, P, I, P),
    XF86VidModeGetGammaRampSize: f(I, P, I, P), XF86VidModeGetGammaRamp: f(I, P, I, I, P, P, P), XF86VidModeSetGammaRamp: f(I, P, I, I, P, P, P), XF86DGADirectVideo: f(I, P, I, I),
  };
}
