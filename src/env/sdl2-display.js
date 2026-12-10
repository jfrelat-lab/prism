// sdl2-display.js — an SDL 2 program's window, keyboard, pointer and sound on webhost.js's control block.
//
// Shared by the page's worker (web/worker.js, platform 'sdl2') and by a PRISM process given a
// display (src/hle.js runProcess; docs/ARCHITECTURE.md, "A display"): the same
// slots, written the same way, whoever runs the program.
import { SLOT } from './webhost.js';

/**
 * Wire `prog`'s SDL 2 environment (`env`, what buildEnv returned) to the control block. `views` is
 * controlViews(control); keyboard, mouse, reader and pace are webhost.js's makeKeyboard, makeMouse,
 * makeKeyReader and makePacer over it. Returns { deliverKeys } for a host that presents frames
 * another way (an OpenGL swap).
 */
export function attachSDL2Display(prog, env, { views, keyboard, mouse, reader, pace, log = () => {} }) {
  const { ctrl, audio } = views;
  const sdl = prog.M.sdl;
  if (!sdl) {
    throw new Error("host 'sdl2' needs the sdl2 environment — it is what supplies the texture " +
      "the page reads. Name it in the target's env list.");
  }

  /*
   * SDL_RenderPresent is where the PROGRAM says a frame is finished, so it is wrapped rather than
   * timed. Wrapping the entry point needs nothing from the shim, which is why this branch differs
   * in shape from the SDL 1.2 one without differing in what it means.
   */
  /*
   * The page's keyboard speaks PC scan codes; SDL 2 speaks its own (the USB usage table), so each
   * event goes through the shim's translation, the 0xE0 prefix with it -- the arrows and the
   * keypad are different keys to SDL.
   */
  /*
   * ...and the pointer. A program starts with a visible pointer the page reports (MOUSE_MODE 1);
   * SDL_SetRelativeMouseMode asks for it captured (2), its motion only. In the window's pixels --
   * the canvas is the GL framebuffer, scaled -- and the page's buttons (left, right, middle) in SDL's
   * order (left, middle, right).
   */
  const pointer = { x: 0, y: 0 };
  mouse.want(1);
  sdl.onRelative = (on) => mouse.want(on ? 2 : 1);
  const deliverMouse = () => {
    const { dx, dy } = mouse.take(), b = mouse.state(), at = sdl.relative ? null : mouse.position();
    const w = sdl.winW || 640, h = sdl.winH || 480;
    let x, y, xrel = dx, yrel = dy;
    if (at) { x = Math.max(0, Math.min(w - 1, at.x)); y = Math.max(0, Math.min(h - 1, at.y)); xrel = x - pointer.x; yrel = y - pointer.y; }
    else { x = Math.max(0, Math.min(w - 1, pointer.x + dx)); y = Math.max(0, Math.min(h - 1, pointer.y + dy)); }
    pointer.x = x; pointer.y = y;
    env.sdl2?.pushMouse?.(x, y, xrel, yrel, (b & 1) | ((b & 4) >> 1) | ((b & 2) << 1));
  };
  const deliverKeys = () => {
    for (let e = keyboard.nextEvent(); e; e = keyboard.nextEvent()) {
      if (env.sdl2?.pushScan) env.sdl2.pushScan(e.scan, !!e.extended, e.down);
      // A printable character the key typed follows its key down, as SDL_TEXTINPUT.
      if (e.down && e.ascii >= 32 && e.ascii !== 127) env.sdl2?.pushText?.(String.fromCharCode(e.ascii));
    }
    deliverMouse();
  };
  const innerPresent = prog.M.rt.SDL_RenderPresent;
  let published = 0, wide = 0, wideW = 0, wideH = 0;
  prog.M.rt.SDL_RenderPresent = function (...a) {
    const r = innerPresent.apply(this, a);
    // The texture the program last copied to the display; before it has, the newest one.
    const tex = sdl.current ?? [...sdl.textures.values()].pop();
    if (tex && tex.w && tex.h) {
      let pixels = tex.pixels;
      if (tex.bpp === 3) {
        /*
         * A 24-BIT TEXTURE (SDLPoP presents SDL_PIXELFORMAT_RGB24: R, G, B, three bytes a pixel).
         * The page reads four, B first, so the frame is widened into a buffer of this host's own.
         */
        if (!wide || wideW !== tex.w || wideH !== tex.h) {
          if (wide) prog.M.rt.free(wide);
          wide = prog.M.rt.malloc(tex.w * tex.h * 4);
          wideW = tex.w; wideH = tex.h;
        }
        const u8 = prog.M.u8, rFirst = tex.format === 0x17101803;
        for (let y = 0; y < tex.h; y++) {
          let from = tex.pixels + y * tex.pitch, to = wide + y * tex.w * 4;
          for (let x = 0; x < tex.w; x++, from += 3, to += 4) {
            u8[to] = u8[from + (rFirst ? 2 : 0)]; u8[to + 1] = u8[from + 1]; u8[to + 2] = u8[from + (rFirst ? 0 : 2)]; u8[to + 3] = 255;
          }
        }
        pixels = wide;
      }
      if (published !== pixels) {
        published = pixels;
        Atomics.store(ctrl, SLOT.WIDTH, tex.w);
        Atomics.store(ctrl, SLOT.HEIGHT, tex.h);
        Atomics.store(ctrl, SLOT.PIXELS, pixels);
        Atomics.store(ctrl, SLOT.PIXFMT, 32);      // B,G,R,A in memory, as the page expects
        Atomics.store(ctrl, SLOT.TEXTMODE, 0);
        log(`SDL 2 display ${tex.w}x${tex.h}, ${tex.bpp * 8}-bit texture`);
      }
      deliverKeys();
      reader.endFrame();
      pace();
    }
    return r;
  };
  /*
   * ...and where the program ASKS for its events, not only when it presents: SDLPoP holds its
   * title while the music plays, polling and presenting nothing, and a key that waited for the
   * next frame never arrived.
   */
  const innerPoll = prog.M.rt.SDL_PollEvent;
  prog.M.rt.SDL_PollEvent = function (...a) { deliverKeys(); return innerPoll.apply(this, a); };

  /*
   * SOUND: the buffers the program's SDL audio callback fills go into the ring the page plays, at
   * the rate and channel count the program opened the device with. A buffer the ring has no room
   * for is dropped rather than waited for.
   */
  let audioWritten = 0;
  sdl.onAudioOpen = (spec) => {
    Atomics.store(ctrl, SLOT.AUDIO_CHANNELS, spec ? spec.channels : 1);
    Atomics.store(ctrl, SLOT.AUDIO_RATE, spec ? spec.freq : 0);
    if (spec) log(`SDL 2 audio ${spec.freq} Hz, ${spec.format & 0xff}-bit, ${spec.channels === 2 ? 'stereo' : 'mono'}, ${spec.samples} frames a buffer`);
  };
  sdl.onAudio = (buf, frames, spec) => {
    const n = frames * spec.channels, mask = audio.length - 1;
    const read = Atomics.load(ctrl, SLOT.AUDIO_READ);
    if (audio.length - (audioWritten - read) * spec.channels < n) return;
    const at = audioWritten * spec.channels, dv = prog.M.mod.dv, u8 = prog.M.u8;
    if ((spec.format & 0xff) === 16) for (let i = 0; i < n; i++) audio[(at + i) & mask] = dv.getInt16(buf + 2 * i, true);
    else for (let i = 0; i < n; i++) audio[(at + i) & mask] = (u8[buf + i] - 128) << 8;
    audioWritten += frames;
    Atomics.store(ctrl, SLOT.AUDIO_WRITE, audioWritten);
  };
  return { deliverKeys };
}
