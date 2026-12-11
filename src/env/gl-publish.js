// gl-publish.js — the frame src/env/gl.js drew, handed to whoever shows it: PRISM's own page (web/worker.js)
// and a process's display (src/hle.js), both through webhost.js's control block.
import { SLOT } from './webhost.js';

/**
 * A publisher, called at every swap with gl.js's object. Two ways out:
 *  - `onBitmap(bitmap)`, when the host takes an ImageBitmap (PIXFMT 2) and the backend is WebGL2: the
 *    canvas is transferred as it is, with no read-back. Its receiver must be the thread that shows it.
 *  - otherwise the pixels are read back into a guest buffer as B,G,R,A (PIXFMT 32), which any reader of the
 *    control block already shows -- the software rasteriser's only way, and WebGL2's when nobody takes bitmaps.
 * `log(text)` gets the size changes and, every 5 s, the frame rate.
 */
export function makeGlPublisher({ name, M, ctrl, onBitmap = null, log = () => {} }) {
  let out = 0, outW = 0, outH = 0, mode = 0, since = performance.now(), count = 0;
  return (gl) => {
    count++;
    // A test of the context-loss recovery, asked by the page through the control block (PRISM.loseGL()).
    if (Atomics.exchange(ctrl, SLOT.GL_LOSE, 0)) gl.loseContext?.();
    const now = performance.now();
    if (now - since >= 5000) { log(`${count} frames in ${((now - since) / 1000).toFixed(1)} s = ${(count * 1000 / (now - since)).toFixed(1)} fps (${gl.backend})`); since = now; count = 0; }
    const { width: w, height: h } = gl.state, bitmap = gl.backend === 'webgl' && !!onBitmap;
    // Again whenever the size changes: ET's vid_restart recreates its window at 1024x768, and a buffer
    // kept at the first window's size was overrun every frame while the page showed the old one.
    if (w !== outW || h !== outH || mode !== (bitmap ? 2 : 32)) {
      if (out) { M.rt.free(out); out = 0; }
      if (!bitmap) out = M.rt.malloc(w * h * 4);
      outW = w; outH = h; mode = bitmap ? 2 : 32;
      Atomics.store(ctrl, SLOT.WIDTH, w);
      Atomics.store(ctrl, SLOT.HEIGHT, h);
      Atomics.store(ctrl, SLOT.PIXELS, out);
      Atomics.store(ctrl, SLOT.PIXFMT, mode);
      Atomics.store(ctrl, SLOT.TEXTMODE, 0);
      log(`${name} display ${w}x${h}, ${gl.backend === 'webgl' ? 'WebGL2' : 'software rasteriser'}${gl.backend === 'webgl' && !bitmap ? ', read back' : ''}`);
    }
    if (bitmap) { onBitmap(gl.present()); return; }
    const px = gl.readPixels(), u8 = M.u8;
    for (let i = 0; i < w * h; i++) {
      u8[out + 4 * i] = px[4 * i + 2]; u8[out + 4 * i + 1] = px[4 * i + 1];
      u8[out + 4 * i + 2] = px[4 * i]; u8[out + 4 * i + 3] = 255;
    }
  };
}

/**
 * The page's keyboard and mouse (webhost.js) as GLUT's events, for glut.js's `events` option.
 */
export function makeGlutEvents({ keyboard, mouse, M }) {
  /*
   * INPUT, as GLUT callbacks. The page's keyboard queue carries PC set-1 scan codes: the arrows,
   * function keys and the navigation block become GLUT_KEY_* (glutSpecialFunc), everything else
   * its unshifted US character (glutKeyboardFunc), each with its release. The mouse arrives as
   * relative motion; GLUT wants a position, so it is accumulated and kept inside the window.
   */
  const GLUT_SPECIAL = { 0x3b: 1, 0x3c: 2, 0x3d: 3, 0x3e: 4, 0x3f: 5, 0x40: 6, 0x41: 7, 0x42: 8, 0x43: 9, 0x44: 10, 0x57: 11, 0x58: 12,
    0x4b: 100, 0x48: 101, 0x4d: 102, 0x50: 103, 0x49: 104, 0x51: 105, 0x47: 106, 0x4f: 107, 0x52: 108 };
  const SCAN_ASCII = `\0\x1b1234567890-=\b\tqwertyuiop[]\r\0asdfghjkl;'\`\0\\zxcvbnm,./\0*\0 `;
  const pointer = { x: 0, y: 0, buttons: 0 };
  return () => {
    const ev = [];
    for (let e = keyboard.nextEvent(); e; e = keyboard.nextEvent()) {
      const special = GLUT_SPECIAL[e.scan];
      if (special !== undefined) { ev.push({ kind: 'special', key: special, down: e.down }); continue; }
      const ch = e.scan === 0x53 ? 127 : SCAN_ASCII.charCodeAt(e.scan) || 0;
      if (ch) ev.push({ kind: 'key', ch, down: e.down });
    }
    const { dx, dy } = mouse.take(), b = mouse.state();
    const w = M.gl?.state.width ?? 640, h = M.gl?.state.height ?? 480;
    // Where the page says the pointer is (Live C, no capture); otherwise the motion, accumulated.
    const at = mouse.position();
    if (at && (at.x !== pointer.x || at.y !== pointer.y)) {
      pointer.x = at.x; pointer.y = at.y;
      ev.push({ kind: 'motion', x: pointer.x, y: pointer.y, held: b !== 0 });
    } else if (dx || dy) {
      pointer.x = Math.max(0, Math.min(w - 1, pointer.x + dx)); pointer.y = Math.max(0, Math.min(h - 1, pointer.y + dy));
      ev.push({ kind: 'motion', x: pointer.x, y: pointer.y, held: b !== 0 });
    }
    // The page's mask is left, right, middle; GLUT numbers them left, middle, right.
    for (const [bit, button] of [[1, 0], [4, 1], [2, 2]]) {
      if ((b & bit) !== (pointer.buttons & bit)) ev.push({ kind: 'button', button, down: (b & bit) !== 0, x: pointer.x, y: pointer.y });
    }
    pointer.buttons = b;
    return ev;
  };
}
