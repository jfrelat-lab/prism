// sdl3.js — SDL 3, for a program compiled against SDL's OWN headers (a target puts SDL 3's include/ on its path;
// nothing of SDL 3 is declared here). The entry points are the ones Anarch RE's Android build calls, read from
// PRISM's undefined-symbol report; each structure offset below is held to i386 gcc on those headers by
// tools/gate-sdl3.mjs (tests/sdl3/layout.c), and a mismatch there is a bug HERE.
//
// The renderer draws in software into one RGBA frame the size of the window: textures are sampled nearest (the only
// scale mode the program sets), with colour modulation, the blend modes SDL defines, and rotation about a point.
// That frame is what a host shows (`onPresent`) and what a headless run captures.
//
// SDL_MAIN_USE_CALLBACKS: the program's SDL_main hands SDL_EnterAppMainCallbacks its four functions. SDL would loop
// there until the program is done; this cannot, a page's main thread must come back, so it runs SDL_AppInit and
// returns, and the HOST calls `M.sdl3.iterate()` once a frame: queued events go to SDL_AppEvent, then SDL_AppIterate.
// That is the order SDL's own callback loop keeps (SDL_IterateMainCallbacks pumps, then iterates).
//
// Audio streams are mixed when the host pulls (`M.sdl3.mix(n)`): a stream with a get-callback is asked for what it
// lacks, as SDL asks it when the device needs data. No thread runs it in between.
import { guestOf } from '../runtime/guest.js';
import { format } from '../runtime/runtime.js';
import { freeRunningClock } from './clock.js';

/** Offsets in SDL 3.4's structures on i386; tools/gate-sdl3.mjs checks each against gcc. */
export const SDL3_LAYOUT = {
  'sizeof SDL_Surface': 32, 'SDL_Surface.flags': 0, 'SDL_Surface.format': 4, 'SDL_Surface.w': 8, 'SDL_Surface.h': 12,
  'SDL_Surface.pitch': 16, 'SDL_Surface.pixels': 20, 'SDL_Surface.refcount': 24,
  'sizeof SDL_Palette': 16, 'SDL_Palette.ncolors': 0, 'SDL_Palette.colors': 4,
  'sizeof SDL_Color': 4, 'sizeof SDL_FRect': 16, 'sizeof SDL_Rect': 16, 'sizeof SDL_FPoint': 8,
  'sizeof SDL_AudioSpec': 12, 'SDL_AudioSpec.format': 0, 'SDL_AudioSpec.channels': 4, 'SDL_AudioSpec.freq': 8,
  'sizeof SDL_Locale': 8, 'SDL_Locale.language': 0, 'SDL_Locale.country': 4,
  'sizeof SDL_Event': 128, 'SDL_Event.type': 0, 'SDL_CommonEvent.timestamp': 8,
  'SDL_WindowEvent.windowID': 16, 'SDL_WindowEvent.data1': 20, 'SDL_WindowEvent.data2': 24,
  'SDL_KeyboardEvent.windowID': 16, 'SDL_KeyboardEvent.which': 20, 'SDL_KeyboardEvent.scancode': 24,
  'SDL_KeyboardEvent.key': 28, 'SDL_KeyboardEvent.mod': 32, 'SDL_KeyboardEvent.raw': 34,
  'SDL_KeyboardEvent.down': 36, 'SDL_KeyboardEvent.repeat': 37,
  'SDL_TouchFingerEvent.touchID': 16, 'SDL_TouchFingerEvent.fingerID': 24, 'SDL_TouchFingerEvent.x': 32,
  'SDL_TouchFingerEvent.y': 36, 'SDL_TouchFingerEvent.dx': 40, 'SDL_TouchFingerEvent.dy': 44,
  'SDL_TouchFingerEvent.pressure': 48, 'SDL_TouchFingerEvent.windowID': 52,
  'SDL_MouseWheelEvent.windowID': 16, 'SDL_MouseWheelEvent.which': 20, 'SDL_MouseWheelEvent.x': 24,
  'SDL_MouseWheelEvent.y': 28, 'SDL_MouseWheelEvent.direction': 32, 'SDL_MouseWheelEvent.mouse_x': 36,
  'SDL_MouseWheelEvent.mouse_y': 40, 'SDL_GamepadDeviceEvent.which': 16,
  SDL_EVENT_QUIT: 256, SDL_EVENT_WINDOW_RESIZED: 518, SDL_EVENT_KEY_DOWN: 768, SDL_EVENT_KEY_UP: 769,
  SDL_EVENT_FINGER_DOWN: 1792, SDL_EVENT_FINGER_UP: 1793, SDL_EVENT_FINGER_MOTION: 1794, SDL_EVENT_MOUSE_WHEEL: 1027,
  SDL_PIXELFORMAT_RGB565: 353701890, SDL_PIXELFORMAT_INDEX1LSB: 286261504,
  SDL_AUDIO_U8: 8, SDL_AUDIO_S16: 32784, SDL_AUDIO_F32: 33056,
  SDL_BLENDMODE_BLEND: 1, SDL_BLENDMODE_BLEND_PREMULTIPLIED: 16, SDL_SCANCODE_COUNT: 512,
};
const L = SDL3_LAYOUT;
const APP_CONTINUE = 0, APP_FAILURE = 2;
const BLEND_NONE = 0, BLEND_BLEND = 1, BLEND_PREMUL = 16, BLEND_ADD = 2, BLEND_MOD = 4, BLEND_MUL = 8;

/**
 * `width`, `height`: the window SDL hands the program (a phone's screen when it asks for fullscreen; default 854x480,
 * a landscape phone). `clock`: SDL_GetTicks and SDL_Delay (env/clock.js): `now()` in ms since SDL started -- small, it
 * goes through `| 0` -- and moving while polled (a clock that stands still makes a frame limiter spin), as
 * virtualClock's does. `onPresent(frame, w, h)`: each frame.
 * `storage`: { path: Uint8Array } kept by SDL_OpenUserStorage's files. `prefPath`: SDL_GetPrefPath's answer.
 * `locales`: SDL_GetPreferredLocales', as ['en', 'US'] pairs. `rate`: the mix's sample rate.
 */
export function installSDL3(M, { width = 854, height = 480, clock = freeRunningClock(), onPresent = null,
  storage = {}, prefPath = '/data/data/app/files/', locales = [['en', 'US']], rate = 48000, log = null } = {}) {
  const G = guestOf(M);
  const write = log ?? ((s) => M.write(s));
  const cstr = (p) => (p ? G.cstr(p) : '');
  const handles = new Map();
  let nextHandle = 1;
  /** An opaque handle the program holds: an address of its own (4 bytes), so NULL means failure as SDL's does. */
  const handle = (rec) => { const p = G.malloc(4); G.set32(p, nextHandle++); handles.set(p, rec); return p; };
  const drop = (p) => { if (handles.delete(p)) G.free(p); };
  const errorText = G.string('');
  const keys = G.malloc(L.SDL_SCANCODE_COUNT); G.fill(keys, L.SDL_SCANCODE_COUNT, 0);
  const W = { w: width, h: height };
  const frame = new Uint8Array(width * height * 4);
  // The frame's pixels as words, RGBA in memory order (every JS host is little-endian), for whole-pixel stores.
  const frame32 = new Uint32Array(frame.buffer);
  const state = {
    window: 0, renderer: 0, frame, width, height, frames: 0, clock, storage, events: [],
    mouse: { x: 0, y: 0, buttons: 0, relX: 0, relY: 0 }, draw: [0, 0, 0, 255],
    app: null, appstate: 0, result: APP_CONTINUE, streams: new Set(), devices: new Map(), surfaces: new Map(),
  };
  M.sdl3 = state;

  // ---- drawing
  const texture = (p) => { const t = handles.get(p); if (!t || t.kind !== 'texture') throw new Error(`sdl3: ${p} is not a texture`); return t; };
  /** A texture's texels as RGBA, read now: a streaming RGB565 texture is the program's buffer, converted. */
  const texels = (t) => {
    if (t.rgba) return t.rgba;
    const n = t.w * t.h, out = t.scratch ??= new Uint8Array(n * 4), out32 = t.scratch32 ??= new Uint32Array(out.buffer);
    // One read of the whole buffer: a paged host's view refuses or copies, so fall back to a copy.
    const src = G.view(t.pixels, 2 * n) ?? G.copyIn(t.pixels, 2 * n), lut = rgb565();
    for (let i = 0; i < n; i++) out32[i] = lut[src[2 * i] | (src[2 * i + 1] << 8)];
    return out;
  };
  /** RGB565 to an RGBA word, each channel widened by repeating its top bits, as SDL does. */
  let LUT565 = null;
  const rgb565 = () => {
    if (LUT565) return LUT565;
    LUT565 = new Uint32Array(65536);
    for (let v = 0; v < 65536; v++) {
      const r = v >>> 11, g = (v >>> 5) & 63, b = v & 31;
      LUT565[v] = (((r << 3) | (r >>> 2)) | (((g << 2) | (g >>> 4)) << 8) | (((b << 3) | (b >>> 2)) << 16) | (255 << 24)) >>> 0;
    }
    return LUT565;
  };
  /** The texels as words, when they lie on a word boundary (they always do here: each is its own buffer). */
  const words = (tex) => (tex.byteOffset & 3 ? null : new Uint32Array(tex.buffer, tex.byteOffset, tex.length >> 2));
  const rectF = (p, w, h) => (p ? [G.getf32(p), G.getf32(p + 4), G.getf32(p + 8), G.getf32(p + 12)] : [0, 0, w, h]);
  const rectI = (p, w, h) => (p ? [G.gets32(p), G.gets32(p + 4), G.gets32(p + 8), G.gets32(p + 12)] : [0, 0, w, h]);
  /** One texel blended into the frame at byte `o`, as SDL's blend mode says (colour already modulated). */
  const blend = (mode, o, r, g, b, a) => {
    if (mode === BLEND_NONE) { frame[o] = r; frame[o + 1] = g; frame[o + 2] = b; frame[o + 3] = a; return; }
    if (mode === BLEND_PREMUL) {
      const k = 1 - a / 255;
      frame[o] = Math.min(255, r + frame[o] * k); frame[o + 1] = Math.min(255, g + frame[o + 1] * k); frame[o + 2] = Math.min(255, b + frame[o + 2] * k);
      frame[o + 3] = Math.min(255, a + frame[o + 3] * k); return;
    }
    if (mode === BLEND_ADD) { const s = a / 255; frame[o] = Math.min(255, frame[o] + r * s); frame[o + 1] = Math.min(255, frame[o + 1] + g * s); frame[o + 2] = Math.min(255, frame[o + 2] + b * s); return; }
    if (mode === BLEND_MOD) { frame[o] = (frame[o] * r) / 255; frame[o + 1] = (frame[o + 1] * g) / 255; frame[o + 2] = (frame[o + 2] * b) / 255; return; }
    if (mode === BLEND_MUL) { const k = 1 - a / 255; for (const [i, c] of [[0, r], [1, g], [2, b]]) frame[o + i] = Math.min(255, (c * frame[o + i]) / 255 + frame[o + i] * k); return; }
    const s = a / 255, k = 1 - s;
    frame[o] = r * s + frame[o] * k; frame[o + 1] = g * s + frame[o + 1] * k; frame[o + 2] = b * s + frame[o + 2] * k; frame[o + 3] = a + frame[o + 3] * k;
  };
  /**
   * Texture `t`'s `src` rectangle onto `dst` (floats), turned `angle` degrees clockwise about `centre` (relative to
   * dst), each frame pixel whose centre falls inside sampled nearest -- the inverse map, so nothing is left unfilled.
   */
  const renderTexture = (t, src, dst, angle = 0, centre = null, flip = 0) => {
    const tex = texels(t), [sx, sy, sw, sh] = src, [dx, dy, dw, dh] = dst;
    if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) return true;
    const [cx, cy] = centre ?? [dw / 2, dh / 2], rad = (angle * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
    const ox = dx + cx, oy = dy + cy;
    const corners = [[0, 0], [dw, 0], [0, dh], [dw, dh]].map(([x, y]) => [ox + (x - cx) * cos - (y - cy) * sin, oy + (x - cx) * sin + (y - cy) * cos]);
    const x0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0])))), x1 = Math.min(W.w, Math.ceil(Math.max(...corners.map((c) => c[0]))));
    const y0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1])))), y1 = Math.min(W.h, Math.ceil(Math.max(...corners.map((c) => c[1]))));
    const [mr, mg, mb] = t.mod, ma = t.alphaMod, mode = t.blend;
    if (angle === 0) {
      /*
       * Unrotated, u depends on x alone and v on y alone, so each column's and row's texel is found once. The same
       * arithmetic as the general loop (cos 1, sin 0 add nothing), so the same texels. A copy that neither blends
       * nor modulates stores whole words.
       */
      const cols = new Int32Array(Math.max(0, x1 - x0));
      for (let x = x0; x < x1; x++) {
        const u = x + 0.5 - ox + cx;
        let tx = -1;
        if (u >= 0 && u < dw) { tx = Math.floor((u / dw) * sw); if (flip & 1) tx = sw - 1 - tx; tx += sx; }
        cols[x - x0] = tx;
      }
      const tex32 = mode === BLEND_NONE && mr === 255 && mg === 255 && mb === 255 && ma === 255 ? words(tex) : null;
      for (let y = y0; y < y1; y++) {
        const v = y + 0.5 - oy + cy;
        if (v < 0 || v >= dh) continue;
        let ty = Math.floor((v / dh) * sh);
        if (flip & 2) ty = sh - 1 - ty;
        const row = (sy + ty) * t.w, line = y * W.w;
        for (let x = x0; x < x1; x++) {
          const tx = cols[x - x0];
          if (tx < 0) continue;
          if (tex32) { frame32[line + x] = tex32[row + tx]; continue; }
          const i = 4 * (row + tx), a = (tex[i + 3] * ma) / 255;
          blend(mode, 4 * (line + x), (tex[i] * mr) / 255, (tex[i + 1] * mg) / 255, (tex[i + 2] * mb) / 255, a);
        }
      }
      return true;
    }
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const px = x + 0.5 - ox, py = y + 0.5 - oy;
        const u = px * cos + py * sin + cx, v = -px * sin + py * cos + cy;     // back into dst's unrotated frame
        if (u < 0 || v < 0 || u >= dw || v >= dh) continue;
        let tx = Math.floor((u / dw) * sw), ty = Math.floor((v / dh) * sh);
        if (flip & 1) tx = sw - 1 - tx;
        if (flip & 2) ty = sh - 1 - ty;
        const i = 4 * ((sy + ty) * t.w + sx + tx), o = 4 * (y * W.w + x);
        const a = (tex[i + 3] * ma) / 255;
        blend(mode, o, (tex[i] * mr) / 255, (tex[i + 1] * mg) / 255, (tex[i + 2] * mb) / 255, mode === BLEND_PREMUL ? a : a);
      }
    }
    return true;
  };

  // ---- events: each written into the program's 128-byte SDL_Event, as SDL_AppEvent receives it
  const event = G.malloc(L['sizeof SDL_Event']);
  const writeEvent = (e) => {
    G.fill(event, L['sizeof SDL_Event'], 0);
    G.set32(event, e.type); G.set64(event + L['SDL_CommonEvent.timestamp'], BigInt(Math.round(state.clock.now() * 1e6)));
    if (e.type === L.SDL_EVENT_KEY_DOWN || e.type === L.SDL_EVENT_KEY_UP) {
      G.set32(event + L['SDL_KeyboardEvent.windowID'], 1); G.set32(event + L['SDL_KeyboardEvent.scancode'], e.scancode);
      G.set32(event + L['SDL_KeyboardEvent.key'], e.key ?? 0); G.set8(event + L['SDL_KeyboardEvent.down'], e.type === L.SDL_EVENT_KEY_DOWN ? 1 : 0);
    } else if (e.type >= L.SDL_EVENT_FINGER_DOWN && e.type <= L.SDL_EVENT_FINGER_MOTION) {
      G.set64(event + L['SDL_TouchFingerEvent.touchID'], 1n); G.set64(event + L['SDL_TouchFingerEvent.fingerID'], BigInt(e.finger ?? 0));
      G.setf32(event + L['SDL_TouchFingerEvent.x'], e.x); G.setf32(event + L['SDL_TouchFingerEvent.y'], e.y);
      G.setf32(event + L['SDL_TouchFingerEvent.dx'], e.dx ?? 0); G.setf32(event + L['SDL_TouchFingerEvent.dy'], e.dy ?? 0);
      G.setf32(event + L['SDL_TouchFingerEvent.pressure'], e.type === L.SDL_EVENT_FINGER_UP ? 0 : 1); G.set32(event + L['SDL_TouchFingerEvent.windowID'], 1);
    } else if (e.type === L.SDL_EVENT_MOUSE_WHEEL) {
      G.set32(event + L['SDL_MouseWheelEvent.windowID'], 1); G.setf32(event + L['SDL_MouseWheelEvent.x'], e.x ?? 0); G.setf32(event + L['SDL_MouseWheelEvent.y'], e.y ?? 0);
    } else if (e.type === L.SDL_EVENT_WINDOW_RESIZED) {
      G.set32(event + L['SDL_WindowEvent.windowID'], 1); G.set32(event + L['SDL_WindowEvent.data1'], e.w); G.set32(event + L['SDL_WindowEvent.data2'], e.h);
    }
    return event;
  };
  /** A key as the host sees it: SDL's scancode (USB HID usage), down or up. The keyboard state follows. */
  state.key = (scancode, down) => { G.set8(keys + scancode, down ? 1 : 0); state.events.push({ type: down ? L.SDL_EVENT_KEY_DOWN : L.SDL_EVENT_KEY_UP, scancode }); };
  /**
   * A finger: kind 'down' | 'move' | 'up', x and y in window pixels (SDL normalises them; the renderer turns them back).
   * `finger` is never 0, which SDL keeps for "no finger": its Android driver numbers a pointer id + 1.
   */
  state.touch = (kind, x, y, finger = 1) => {
    const type = { down: L.SDL_EVENT_FINGER_DOWN, up: L.SDL_EVENT_FINGER_UP, move: L.SDL_EVENT_FINGER_MOTION }[kind];
    const last = (state.fingers ??= new Map()).get(finger) ?? [x, y];
    state.fingers.set(finger, [x, y]); if (kind === 'up') state.fingers.delete(finger);
    state.events.push({ type, finger, x: x / W.w, y: y / W.h, dx: (x - last[0]) / W.w, dy: (y - last[1]) / W.h });
  };
  state.quit = () => state.events.push({ type: L.SDL_EVENT_QUIT });

  /** One turn of SDL's callback loop: the events, then SDL_AppIterate. Returns the app's SDL_AppResult. */
  state.iterate = () => {
    if (!state.app || state.result !== APP_CONTINUE) return state.result;
    while (state.events.length && state.result === APP_CONTINUE) state.result = M.icall(state.app.event, [state.appstate, writeEvent(state.events.shift())]) | 0;
    if (state.result === APP_CONTINUE) state.result = M.icall(state.app.iterate, [state.appstate]) | 0;
    if (state.result !== APP_CONTINUE) M.icall(state.app.quit, [state.appstate, state.result]);
    return state.result;
  };
  /** The program's SDL_main(argc, argv), which SDL's Java calls on Android; it returns once SDL_AppInit has. */
  state.start = (program, argv = ['app']) => {
    const vec = G.malloc(4 * (argv.length + 1));
    argv.forEach((a, i) => G.set32(vec + 4 * i, G.string(a))); G.set32(vec + 4 * argv.length, 0);
    for (const [name, fn] of Object.entries(program.F ?? {})) if (name.startsWith('__prism_cxx_init')) fn();
    return program.F.SDL_main(argv.length, vec);
  };

  // ---- audio: each stream a queue of the program's samples, as floats at its own rate
  const stream = (p) => handles.get(p);
  const decode = (s, bytes) => {
    const f = s.spec.format, ch = s.spec.channels, out = [];
    if (f === L.SDL_AUDIO_U8) for (let i = 0; i < bytes.length; i += ch) out.push((bytes[i] - 128) / 128);
    else if (f === L.SDL_AUDIO_S16) { const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length); for (let i = 0; i + 1 < bytes.length; i += 2 * ch) out.push(dv.getInt16(i, true) / 32768); }
    else if (f === L.SDL_AUDIO_F32) { const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length); for (let i = 0; i + 3 < bytes.length; i += 4 * ch) out.push(dv.getFloat32(i, true)); }
    else throw new Error(`sdl3: audio format ${f} is not written yet`);
    return out;
  };
  const bytesPerFrame = (s) => s.spec.channels * ({ [L.SDL_AUDIO_U8]: 1, [L.SDL_AUDIO_S16]: 2, [L.SDL_AUDIO_F32]: 4 }[s.spec.format] ?? 1);
  /** `n` samples of the bound streams mixed at `rate`, mono: what the device plays next. */
  state.mix = (n) => {
    const out = new Float32Array(n);
    for (const s of state.streams) {
      if (!s.device) continue;
      const step = s.spec.freq / rate, need = Math.ceil((s.phase + n * step)) - s.queue.length;
      if (need > 0 && s.get) M.icall(s.get.fn, [s.get.userdata, s.handle, need * bytesPerFrame(s), need * bytesPerFrame(s)]);
      for (let i = 0; i < n; i++) {
        const k = Math.floor(s.phase);
        if (k >= s.queue.length) break;
        out[i] += s.queue[k] * s.gain;
        s.phase += step;
      }
      const used = Math.min(Math.floor(s.phase), s.queue.length);
      s.queue.splice(0, used); s.phase -= used;
    }
    return out;
  };

  const store = (p) => { const s = handles.get(p); if (!s || s.kind !== 'storage') throw new Error(`sdl3: ${p} is not a storage`); return s; };
  const fileKey = (s, path) => `${s.root}${cstr(path)}`;

  Object.assign(M.rt, {
    SDL_EnterAppMainCallbacks: (_argc, _argv, init, iterate, ev, quit) => {
      state.app = { init, iterate, event: ev, quit };
      state.appstate = G.malloc(4); G.set32(state.appstate, 0);
      state.result = M.icall(init, [state.appstate, _argc, _argv]) | 0;
      const box = state.appstate; state.appstate = G.get32(box);
      if (state.result !== APP_CONTINUE) M.icall(quit, [state.appstate, state.result]);
      return state.result === APP_FAILURE ? 1 : 0;
    },
    SDL_InitSubSystem: () => 1, SDL_Quit: () => {}, SDL_SetHint: () => 1, SDL_SetAppMetadataProperty: () => 1,
    SDL_GetError: () => errorText,
    SDL_ShowSimpleMessageBox: (_f, title, msg) => { write(`[SDL message] ${cstr(title)}: ${cstr(msg)}\n`); return 1; },
    SDL_Log: (fmt, va) => { write(format(M, fmt, va ?? []) + '\n'); },
    SDL_LogInfo: (_c, fmt, va) => { write(format(M, fmt, va ?? []) + '\n'); },
    SDL_LogWarn: (_c, fmt, va) => { write('WARN: ' + format(M, fmt, va ?? []) + '\n'); },
    SDL_LogCritical: (_c, fmt, va) => { write('CRITICAL: ' + format(M, fmt, va ?? []) + '\n'); },
    SDL_ReportAssertion: (data, func, file, line) => { throw new Error(`sdl3: assertion failed in ${cstr(func)} at ${cstr(file)}:${line}`); },
    SDL_free: (p) => M.rt.free(p), SDL_strdup: (p) => M.rt.strdup(p), SDL_strcmp: (a, b) => M.rt.strcmp(a, b),
    SDL_sqrtf: (x) => Math.fround(Math.sqrt(x)), SDL_atan2f: (y, x) => Math.fround(Math.atan2(y, x)),
    SDL_GetTicks: () => BigInt(Math.floor(state.clock.now())), SDL_Delay: (ms) => { state.clock.delay(ms >>> 0); },
    SDL_GetPreferredLocales: (count) => {
      const vec = G.malloc(4 * (locales.length + 1));
      locales.forEach(([lang, country], i) => { const l = G.malloc(L['sizeof SDL_Locale']); G.set32(l, G.string(lang)); G.set32(l + 4, country ? G.string(country) : 0); G.set32(vec + 4 * i, l); });
      G.set32(vec + 4 * locales.length, 0); if (count) G.set32(count, locales.length); return vec;
    },
    SDL_GetPrefPath: () => G.string(prefPath),
    SDL_GetUserFolder: () => 0,     // Android has none (SDL_sysfilesystem.c for Android returns NULL)

    SDL_CreateWindowAndRenderer: (_title, _w, _h, _flags, win, ren) => {
      state.window = handle({ kind: 'window' }); state.renderer = handle({ kind: 'renderer' });
      G.set32(win, state.window); G.set32(ren, state.renderer); return 1;
    },
    SDL_GetWindowSize: (_win, w, h) => { if (w) G.set32(w, W.w); if (h) G.set32(h, W.h); return 1; },
    SDL_SetWindowFullscreen: () => 1, SDL_SetWindowRelativeMouseMode: () => 1,
    SDL_DestroyWindow: (p) => drop(p), SDL_DestroyRenderer: (p) => drop(p),
    SDL_GetRenderSafeArea: (_r, rect) => { G.set32(rect, 0); G.set32(rect + 4, 0); G.set32(rect + 8, W.w); G.set32(rect + 12, W.h); return 1; },
    SDL_ConvertEventToRenderCoordinates: (_r, ev) => {
      const t = G.get32(ev);
      if (t >= L.SDL_EVENT_FINGER_DOWN && t <= L.SDL_EVENT_FINGER_MOTION) {
        for (const [k, s] of [['x', W.w], ['y', W.h], ['dx', W.w], ['dy', W.h]]) { const a = ev + L[`SDL_TouchFingerEvent.${k}`]; G.setf32(a, G.getf32(a) * s); }
      }
      return 1;
    },
    SDL_SetRenderDrawColor: (_r, r, g, b, a) => { state.draw = [r & 255, g & 255, b & 255, a & 255]; return 1; },
    SDL_RenderClear: () => { const [r, g, b, a] = state.draw; frame32.fill((r | (g << 8) | (b << 16) | (a << 24)) >>> 0); return 1; },
    SDL_RenderPresent: () => { state.frames++; onPresent?.(frame, W.w, W.h); return 1; },
    SDL_CreateTexture: (_r, fmt, _access, w, h) => {
      if (fmt >>> 0 !== L.SDL_PIXELFORMAT_RGB565) throw new Error(`sdl3: texture format ${fmt >>> 0} is not written yet`);
      const pixels = G.malloc(w * h * 2); G.fill(pixels, w * h * 2, 0);
      return handle({ kind: 'texture', w, h, pixels, pitch: w * 2, mod: [255, 255, 255], alphaMod: 255, blend: BLEND_NONE });
    },
    SDL_LockTexture: (p, _rect, pixels, pitch) => { const t = texture(p); G.set32(pixels, t.pixels); G.set32(pitch, t.pitch); return 1; },
    SDL_UnlockTexture: () => {},
    SDL_DestroyTexture: (p) => { const t = handles.get(p); if (t?.pixels) G.free(t.pixels); drop(p); },
    SDL_SetTextureScaleMode: () => 1,
    SDL_SetTextureBlendMode: (p, mode) => { texture(p).blend = mode >>> 0; return 1; },
    SDL_SetTextureColorMod: (p, r, g, b) => { texture(p).mod = [r & 255, g & 255, b & 255]; return 1; },
    SDL_RenderTexture: (_r, p, src, dst) => { const t = texture(p); return renderTexture(t, rectF(src, t.w, t.h), rectF(dst, W.w, W.h)) ? 1 : 0; },
    SDL_RenderTextureRotated: (_r, p, src, dst, angle, centre, flip) => {
      const t = texture(p);
      return renderTexture(t, rectF(src, t.w, t.h), rectF(dst, W.w, W.h), angle, centre ? [G.getf32(centre), G.getf32(centre + 4)] : null, flip) ? 1 : 0;
    },
    SDL_CreateSurfaceFrom: (w, h, fmt, pixels, pitch) => {
      if (fmt >>> 0 !== L.SDL_PIXELFORMAT_INDEX1LSB) throw new Error(`sdl3: surface format ${fmt >>> 0} is not written yet`);
      const s = G.malloc(L['sizeof SDL_Surface']); G.fill(s, L['sizeof SDL_Surface'], 0);
      G.set32(s + L['SDL_Surface.format'], fmt); G.set32(s + L['SDL_Surface.w'], w); G.set32(s + L['SDL_Surface.h'], h);
      G.set32(s + L['SDL_Surface.pitch'], pitch); G.set32(s + L['SDL_Surface.pixels'], pixels); G.set32(s + L['SDL_Surface.refcount'], 1);
      state.surfaces.set(s, { w, h, pitch, pixels, palette: 0 }); return s;
    },
    SDL_CreateSurfacePalette: (s) => {
      const rec = state.surfaces.get(s), n = 2, p = G.malloc(L['sizeof SDL_Palette']), colors = G.malloc(4 * n);
      G.fill(colors, 4 * n, 255); G.fill(colors, 4, 0); G.set8(colors + 3, 255);   // SDL's default for 1 bit: black, white
      G.set32(p, n); G.set32(p + 4, colors); G.set32(p + 8, 1); G.set32(p + 12, 1); rec.palette = p; return p;
    },
    SDL_CreateTextureFromSurface: (_r, s) => {
      const rec = state.surfaces.get(s), { w, h, pitch, pixels, palette } = rec, colors = G.get32(palette + 4), rgba = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const bit = (G.get8(pixels + y * pitch + (x >> 3)) >> (x & 7)) & 1, c = colors + 4 * bit, o = 4 * (y * w + x);
        rgba[o] = G.get8(c); rgba[o + 1] = G.get8(c + 1); rgba[o + 2] = G.get8(c + 2); rgba[o + 3] = G.get8(c + 3);
      }
      // A palette with alpha gives a texture that blends, as SDL_CreateTextureFromSurface decides.
      return handle({ kind: 'texture', w, h, rgba, mod: [255, 255, 255], alphaMod: 255, blend: BLEND_BLEND });
    },
    SDL_DestroySurface: (s) => { const rec = state.surfaces.get(s); if (!rec) return; if (rec.palette) { G.free(G.get32(rec.palette + 4)); G.free(rec.palette); } state.surfaces.delete(s); G.free(s); },

    SDL_GetKeyboardState: (n) => { if (n) G.set32(n, L.SDL_SCANCODE_COUNT); return keys; },
    SDL_GetMouseState: (x, y) => { if (x) G.setf32(x, state.mouse.x); if (y) G.setf32(y, state.mouse.y); return state.mouse.buttons; },
    SDL_GetRelativeMouseState: (x, y) => { if (x) G.setf32(x, state.mouse.relX); if (y) G.setf32(y, state.mouse.relY); state.mouse.relX = state.mouse.relY = 0; return state.mouse.buttons; },
    // No gamepad and no haptic device: what SDL answers on a phone with none connected.
    SDL_OpenGamepad: () => 0, SDL_CloseGamepad: () => {}, SDL_GetGamepadID: () => 0, SDL_GetGamepadButton: () => 0, SDL_GetGamepadAxis: () => 0,
    SDL_SetGamepadLED: () => 0, SDL_RumbleGamepad: () => 0,
    SDL_GetHaptics: (count) => { if (count) G.set32(count, 0); const v = G.malloc(4); G.set32(v, 0); return v; },
    SDL_OpenHaptic: () => 0, SDL_CloseHaptic: () => {}, SDL_InitHapticRumble: () => 0, SDL_PlayHapticRumble: () => 0,

    SDL_OpenAudioDevice: (_id, _spec) => { const id = state.devices.size + 2; state.devices.set(id, { streams: [] }); return id; },
    SDL_CloseAudioDevice: (id) => { for (const s of state.streams) if (s.device === id) s.device = 0; state.devices.delete(id); },
    SDL_CreateAudioStream: (src) => {
      const spec = { format: G.get32(src + L['SDL_AudioSpec.format']), channels: G.gets32(src + L['SDL_AudioSpec.channels']), freq: G.gets32(src + L['SDL_AudioSpec.freq']) };
      const s = { kind: 'stream', spec, queue: [], phase: 0, gain: 1, device: 0, get: null };
      s.handle = handle(s); state.streams.add(s); return s.handle;
    },
    SDL_DestroyAudioStream: (p) => { const s = stream(p); if (s) state.streams.delete(s); drop(p); },
    SDL_BindAudioStreams: (dev, list, n) => { for (let i = 0; i < n; i++) stream(G.get32(list + 4 * i)).device = dev; return 1; },
    SDL_SetAudioStreamGain: (p, gain) => { stream(p).gain = gain; return 1; },
    SDL_SetAudioStreamGetCallback: (p, fn, userdata) => { stream(p).get = fn ? { fn, userdata } : null; return 1; },
    SDL_PutAudioStreamData: (p, buf, len) => { const s = stream(p); for (const v of decode(s, G.copyIn(buf, len))) s.queue.push(v); return 1; },

    SDL_OpenUserStorage: (org, app) => handle({ kind: 'storage', root: `${cstr(org)}/${cstr(app)}/` }),
    SDL_StorageReady: () => 1,
    SDL_CloseStorage: (p) => { drop(p); return 1; },
    SDL_GetStorageFileSize: (p, path, len) => {
      const f = storage[fileKey(store(p), path)];
      if (!f) { if (len) G.set64(len, 0n); return 0; }
      if (len) G.set64(len, BigInt(f.length)); return 1;
    },
    SDL_ReadStorageFile: (p, path, dst, len) => {
      const f = storage[fileKey(store(p), path)], n = Number(len);
      if (!f || f.length !== n) return 0;     // SDL refuses a length that is not the file's
      G.copyOut(dst, f); return 1;
    },
    SDL_WriteStorageFile: (p, path, src, len) => { storage[fileKey(store(p), path)] = G.copyIn(src, Number(len)); return 1; },
  });
  return state;
}

/** The signatures, as SDL 3.4's headers declare them (bool is _Bool, Uint64 unsigned long long). */
export function sdl3Builtins(T) {
  const P = T.ptr(T.CHAR), I = T.INT, U = T.UINT, V = T.VOID, F = T.FLOAT, D = T.DOUBLE, B = T.scalar('_Bool'), Q = T.ULLONG;
  const f = (ret, ...params) => ({ ret, params });
  const varargs = (ret, ...params) => ({ ret, params, variadic: true });
  return {
    SDL_EnterAppMainCallbacks: f(I, I, P, P, P, P, P),
    SDL_InitSubSystem: f(B, U), SDL_Quit: f(V), SDL_SetHint: f(B, P, P), SDL_SetAppMetadataProperty: f(B, P, P),
    SDL_GetError: f(P), SDL_ShowSimpleMessageBox: f(B, U, P, P, P),
    SDL_Log: varargs(V, P), SDL_LogInfo: varargs(V, I, P), SDL_LogWarn: varargs(V, I, P), SDL_LogCritical: varargs(V, I, P),
    SDL_ReportAssertion: f(I, P, P, P, I),
    SDL_free: f(V, P), SDL_strdup: f(P, P), SDL_strcmp: f(I, P, P), SDL_sqrtf: f(F, F), SDL_atan2f: f(F, F, F),
    SDL_GetTicks: f(Q), SDL_Delay: f(V, U), SDL_GetPreferredLocales: f(P, P), SDL_GetPrefPath: f(P, P, P), SDL_GetUserFolder: f(P, I),
    SDL_CreateWindowAndRenderer: f(B, P, I, I, Q, P, P), SDL_GetWindowSize: f(B, P, P, P),
    SDL_SetWindowFullscreen: f(B, P, B), SDL_SetWindowRelativeMouseMode: f(B, P, B),
    SDL_DestroyWindow: f(V, P), SDL_DestroyRenderer: f(V, P), SDL_GetRenderSafeArea: f(B, P, P),
    SDL_ConvertEventToRenderCoordinates: f(B, P, P),
    SDL_SetRenderDrawColor: f(B, P, T.UCHAR, T.UCHAR, T.UCHAR, T.UCHAR), SDL_RenderClear: f(B, P), SDL_RenderPresent: f(B, P),
    SDL_CreateTexture: f(P, P, U, I, I, I), SDL_LockTexture: f(B, P, P, P, P), SDL_UnlockTexture: f(V, P), SDL_DestroyTexture: f(V, P),
    SDL_SetTextureScaleMode: f(B, P, I), SDL_SetTextureBlendMode: f(B, P, U), SDL_SetTextureColorMod: f(B, P, T.UCHAR, T.UCHAR, T.UCHAR),
    SDL_RenderTexture: f(B, P, P, P, P), SDL_RenderTextureRotated: f(B, P, P, P, P, D, P, I),
    SDL_CreateSurfaceFrom: f(P, I, I, U, P, I), SDL_CreateSurfacePalette: f(P, P), SDL_CreateTextureFromSurface: f(P, P, P), SDL_DestroySurface: f(V, P),
    SDL_GetKeyboardState: f(P, P), SDL_GetMouseState: f(U, P, P), SDL_GetRelativeMouseState: f(U, P, P),
    SDL_OpenGamepad: f(P, U), SDL_CloseGamepad: f(V, P), SDL_GetGamepadID: f(U, P), SDL_GetGamepadButton: f(B, P, I), SDL_GetGamepadAxis: f(T.SHORT, P, I),
    SDL_SetGamepadLED: f(B, P, T.UCHAR, T.UCHAR, T.UCHAR), SDL_RumbleGamepad: f(B, P, T.USHORT, T.USHORT, U),
    SDL_GetHaptics: f(P, P), SDL_OpenHaptic: f(P, U), SDL_CloseHaptic: f(V, P), SDL_InitHapticRumble: f(B, P), SDL_PlayHapticRumble: f(B, P, F, U),
    SDL_OpenAudioDevice: f(U, U, P), SDL_CloseAudioDevice: f(V, U), SDL_CreateAudioStream: f(P, P, P), SDL_DestroyAudioStream: f(V, P),
    SDL_BindAudioStreams: f(B, U, P, I), SDL_SetAudioStreamGain: f(B, P, F), SDL_SetAudioStreamGetCallback: f(B, P, P, P), SDL_PutAudioStreamData: f(B, P, P, I),
    SDL_OpenUserStorage: f(P, P, P, U), SDL_StorageReady: f(B, P), SDL_CloseStorage: f(B, P),
    SDL_GetStorageFileSize: f(B, P, P, P), SDL_ReadStorageFile: f(B, P, P, P, Q), SDL_WriteStorageFile: f(B, P, P, P, Q),
  };
}
