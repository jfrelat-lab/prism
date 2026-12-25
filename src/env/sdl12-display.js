// sdl12-display.js — an SDL 1.2 program's display, keyboard, pointer and sound on webhost.js's control block.
//
// Shared by the page's worker (web/worker.js, platform 'sdl') and by a process given a display (src/hle.js), as
// sdl2-display.js is for SDL 2. An 8-bit surface is read where it lies, a 15-, 16- or 32-bit one goes out as
// B,G,R,A, and an OpenGL display is `publishGL`'s (gl-publish.js), at every SDL_GL_SwapBuffers.
import { SLOT } from './webhost.js';

/**
 * `views` is controlViews(control); keyboard, mouse, reader and pace are webhost.js's. `keys`: the symbols a layout
 * gives the keys (scancodes.js keyNames). `pointer`: say in MOUSE_MODE which pointer the program wants.
 */
export function attachSDL12Display(prog, { views, keyboard, mouse, reader, pace, publishGL = null, keys = null, pointer: pointerMode = false, log = () => {} }) {
  const { ctrl, audio } = views, sdl = prog.M.sdl;
  if (!sdl) throw new Error("an SDL 1.2 display needs the sdl12 environment: name it in the target's env list.");
  if (pointerMode) mouse.want(1);

  /*
   * One page event becomes one SDL event, and `extended` has to survive the trip: the arrows and
   * the numeric keypad share scan code 72, SDL 1.2 gives them different symbols, and this game
   * binds them to two different players. Dropping the flag would merge their controls silently.
   */
  if (keys) sdl.state.keys = keys;
  sdl.state.keyboard = {
    next: () => {
      const e = keyboard.nextEvent();
      // `ascii` is SDL's `unicode`: text, so always the visitor's layout, as on a real machine.
      return e ? { scan: e.scan, extended: !!e.extended, down: e.down, ascii: e.down ? e.ascii : 0 } : null;
    },
  };

  /*
   * THE MOUSE, as a position. The page reports relative motion; SDL reports where the pointer
   * is, so the motion is accumulated and kept inside the display. The page's button mask is left,
   * right, middle; SDL numbers them left, middle, right.
   */
  const pointer = { x: 0, y: 0 };
  sdl.state.mouse = {
    poll: () => {
      const { dx, dy } = mouse.take(), b = mouse.state();
      const w = sdl.state.width || 640, h = sdl.state.height || 480;
      pointer.x = Math.max(0, Math.min(w - 1, pointer.x + dx));
      pointer.y = Math.max(0, Math.min(h - 1, pointer.y + dy));
      // Asked for only of a process's page (`pointer`): captured while the program holds it hidden, as SDL 1.2 reports motion then.
      const held = pointerMode && !!sdl.state.grab && sdl.state.cursor === 0;
      if (pointerMode) mouse.want(held ? 2 : 1);
      const at = held ? null : mouse.position();       // the page's own position, when it reports one
      if (at) { pointer.x = at.x; pointer.y = at.y; }
      return { x: pointer.x, y: pointer.y, buttons: (b & 1) | ((b & 4) >> 1) | ((b & 2) << 1), ...(held ? { dx, dy } : null) };
    },
    warp: (x, y) => { pointer.x = x; pointer.y = y; },
  };

  /*
   * SOUND. SDL_mixer's buffers go into the ring the page plays, at the rate and channel count the
   * program opened the device with; an 8-bit device is widened here, because the ring is 16-bit.
   * A buffer the ring has no room for is dropped: the page is the clock, and a mixer that waited
   * for it would stall the game for its sound.
   */
  let audioWritten = 0;
  sdl.state.onAudioOpen = (s) => {
    Atomics.store(ctrl, SLOT.AUDIO_CHANNELS, s.outChannels);
    Atomics.store(ctrl, SLOT.AUDIO_RATE, s.audioOpen ? s.freq : 0);
    if (s.audioOpen) log(`SDL_mixer device ${s.freq} Hz, ${s.format & 0xff}-bit, ${s.outChannels === 2 ? 'stereo' : 'mono'}, ${s.chunkFrames} frames a buffer`);
  };
  sdl.state.onAudio = (buf, frames, s) => {
    const n = frames * s.outChannels, mask = audio.length - 1;
    const read = Atomics.load(ctrl, SLOT.AUDIO_READ);
    if (audio.length - (audioWritten - read) * s.outChannels < n) return;
    const at = audioWritten * s.outChannels, dv = prog.M.mod.dv, u8 = prog.M.u8;
    if ((s.format & 0xff) === 16) for (let i = 0; i < n; i++) audio[(at + i) & mask] = dv.getInt16(buf + 2 * i, true);
    else for (let i = 0; i < n; i++) audio[(at + i) & mask] = (u8[buf + i] - 128) << 8;
    audioWritten += frames;
    Atomics.store(ctrl, SLOT.AUDIO_WRITE, audioWritten);
  };

  const presented = () => { Atomics.add(ctrl, SLOT.FRAME, 1); reader.endFrame(); };

  /*
   * AN OPENGL DISPLAY: the frame gl.js drew, published at every SDL_GL_SwapBuffers by glPublisher.
   */
  sdl.state.onSwap = (gl) => {
    publishGL?.(gl);
    presented();
    pace();
  };

  let published = 0;
  // The 16-bit display's B,G,R,A copy. Its own, not glPublisher's: when that one took its buffer
  // into a closure these went with it, and every ScummVM present threw "out is not defined".
  let out = 0, outW = 0, outH = 0;
  sdl.state.onPresent = () => {
    const { width: w, height: h, pixels } = sdl.state;
    if (!w || !h || !pixels) return;
    /*
     * A 16-BIT DISPLAY -- ScummVM's, 5-6-5, which its scalers write -- goes out as B,G,R,A like the
     * OpenGL one above, converted whole at every present: a component's high bits repeated into its
     * low ones, so that 31 is white. A 5-5-5 display (the masks say which) the same way. A 32-bit
     * one is R,G,B,A in memory (src/env/sdl12.js DEFAULT_MASKS) and only needs R and B swapped:
     * Chocolate Doom asks for the display's own depth, and that depth is 32. A 24-bit one, Frozen
     * Bubble's, is B,G,R already.
     */
    const depth = sdl.state.depth;
    if (depth === 15 || depth === 16 || depth === 24 || depth === 32) {
      if (!out || w !== outW || h !== outH) {
        if (out) prog.M.rt.free(out);
        out = prog.M.rt.malloc(w * h * 4);
        outW = w; outH = h;
        Atomics.store(ctrl, SLOT.WIDTH, w);
        Atomics.store(ctrl, SLOT.HEIGHT, h);
        Atomics.store(ctrl, SLOT.PIXELS, out);
        Atomics.store(ctrl, SLOT.PIXFMT, 32);
        Atomics.store(ctrl, SLOT.TEXTMODE, 0);
        log(`SDL 1.2 display ${w}x${h}, ${depth}-bit`);
      }
      const u8 = prog.M.u8, pitch = prog.M.mod.dv.getUint16(sdl.state.surface + 16, true);
      const g6 = depth === 16;
      if (depth === 24) {
        for (let y = 0; y < h; y++) {
          let src = pixels + y * pitch, dst = out + y * w * 4;
          for (let x = 0; x < w; x++, src += 3, dst += 4) {
            u8[dst] = u8[src]; u8[dst + 1] = u8[src + 1]; u8[dst + 2] = u8[src + 2]; u8[dst + 3] = 255;
          }
        }
        presented();
        pace();
        return;
      }
      if (depth === 32) {
        for (let y = 0; y < h; y++) {
          let src = pixels + y * pitch, dst = out + y * w * 4;
          for (let x = 0; x < w; x++, src += 4, dst += 4) {
            u8[dst] = u8[src + 2]; u8[dst + 1] = u8[src + 1]; u8[dst + 2] = u8[src]; u8[dst + 3] = 255;
          }
        }
        presented();
        pace();
        return;
      }
      for (let y = 0; y < h; y++) {
        let src = pixels + y * pitch, dst = out + y * w * 4;
        for (let x = 0; x < w; x++, src += 2, dst += 4) {
          const p = u8[src] | (u8[src + 1] << 8);
          const b = p & 31, g = g6 ? (p >> 5) & 63 : (p >> 5) & 31, r = g6 ? p >> 11 : (p >> 10) & 31;
          u8[dst] = (b << 3) | (b >> 2);
          u8[dst + 1] = g6 ? (g << 2) | (g >> 4) : (g << 3) | (g >> 2);
          u8[dst + 2] = (r << 3) | (r >> 2);
          u8[dst + 3] = 255;
        }
      }
      presented();
      pace();
      return;
    }
    // Republished only when the mode actually changes; the surface does not move per frame.
    if (published !== pixels) {
      published = pixels;
      Atomics.store(ctrl, SLOT.WIDTH, w);
      Atomics.store(ctrl, SLOT.HEIGHT, h);
      Atomics.store(ctrl, SLOT.PIXELS, pixels);
      Atomics.store(ctrl, SLOT.PIXFMT, 0);
      Atomics.store(ctrl, SLOT.TEXTMODE, 0);
      log(`SDL 1.2 display ${w}x${h}, 8-bit`);
    }
    presented();
    pace();
  };
}
