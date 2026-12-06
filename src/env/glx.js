// glx.js — GLX for an X client that draws with GL, on src/env/gl.js and the X11 shim.
//
// GLX is the seam between an X window and a GL context, and here both are PRISM's, so the seam is
// thin: glXChooseVisual answers one TrueColor visual, glXCreateContext a handle, glXMakeCurrent
// sizes gl.js's framebuffer to the window it is bound to (the size its XCreateWindow asked for), and
// glXSwapBuffers is the frame boundary -- where a host takes the picture (`onSwap`), and where a gate
// takes the frames it asked for (`frames`, `onFrame(index, rgba, w, h)`), as glut.js does.
//
// The XFree86 VidMode and DGA extensions GLQuake's platform layer names are answered "not present"
// by their QueryVersion, which is the case the program is written to handle; their other entry points
// refuse, because a program that called them after that answer would be relying on something no X
// server here offers.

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
  const s = { swaps: 0, window: { w: 640, h: 480 }, current: false, context: 0, drawable: 0 };
  const dv = () => M.mod.dv;
  // The window size comes from the program's own XCreateWindow(dpy, parent, x, y, w, h, ...).
  const createWindow = M.rt.XCreateWindow;
  M.rt.XCreateWindow = (...a) => { s.window = { w: a[4] | 0, h: a[5] | 0 }; return createWindow(...a); };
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
      const vi = M.rt.malloc(40);                    // XVisualInfo, i386: 40 bytes, depth at 12
      for (let k = 0; k < 40; k += 4) dv().setInt32(vi + k, 0, true);
      // The display's 24-bit TrueColor Visual (x11.js), which a program reads for its XCreateWindow and colormap.
      dv().setUint32(vi, xs()?.visualFor?.(_d, 24) ?? 0, true);
      dv().setInt32(vi + 4, 2, true);               // visualid: that Visual's
      dv().setInt32(vi + 8, _screen | 0, true);
      dv().setInt32(vi + 12, 24, true);             // depth
      dv().setInt32(vi + 16, 4, true);              // class TrueColor
      dv().setUint32(vi + 20, 0xff0000, true); dv().setUint32(vi + 24, 0x00ff00, true); dv().setUint32(vi + 28, 0x0000ff, true);
      dv().setInt32(vi + 32, 256, true); dv().setInt32(vi + 36, 8, true);
      return vi;
    },
    glXCreateContext: () => 1,
    glXMakeCurrent: (_d, w, ctx) => {
      s.context = ctx >>> 0; s.drawable = ctx ? w >>> 0 : 0;
      // Again whenever the window bound now has another size: ET's vid_restart destroys its 800x600
      // window and context and makes a 1024x768 pair current, and a framebuffer sized only once
      // left the game drawing 1024x768 into 800x600 (the top of its menu cut off).
      if (ctx && (!s.current || gl.state.width !== s.window.w || gl.state.height !== s.window.h)) {
        gl.resize(s.window.w, s.window.h); s.current = true;
      }
      return 1;
    },
    glXSwapBuffers: () => {
      if (want?.has(s.swaps) && onFrame) onFrame(s.swaps, gl.readPixels(), gl.state.width, gl.state.height);
      if (onSwap) onSwap(s.swaps, gl);
      if (s.swaps++ >= last) throw new Error('__glx_done');
    },
    glXDestroyContext: () => {},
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
