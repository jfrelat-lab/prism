// OpenAL 1.1 played through the SDL 1.2 device -- the 'openal-sdl12' environment.
//
// WHAT IT IS: the al* / alc* calls a program makes (SuperTuxKart 0.6.2a's sound_manager.cpp,
// sfx_openal.cpp and music_ogg.cpp), held as JavaScript state, and their sources mixed into the
// buffers SDL_mixer's device fills (sdlmixer.js mixBuffer, state.extraMix) -- one pump, one clock,
// one path to the page's audio, as SDL_OpenAudio's callback has.
//
// THE DEVICE: alcOpenDevice opens that device at 44100 Hz, 16-bit stereo, 1024 frames, OpenAL Soft's
// own defaults (alcGetIntegerv ALC_FREQUENCY = 44100; ALC_STEREO output).
//
// WHAT FOLLOWS THE SPECIFICATION, AND WHAT DOES NOT YET FOLLOW OPENAL SOFT:
//   - source state (INITIAL/PLAYING/PAUSED/STOPPED), buffer queues and BUFFERS_PROCESSED, looping,
//     pitch, gain clamped to [MIN_GAIN, MAX_GAIN], and the default distance model
//     AL_INVERSE_DISTANCE_CLAMPED (OpenAL 1.1 spec, 3.4.2) are the specification's;
//   - resampling is linear and the panning of a mono source is equal-power on the listener's
//     right axis. OpenAL Soft 1.19 resamples and pans otherwise, so the samples are NOT its
//     samples: no gate compares them to it yet. Stereo buffers are not spatialised (spec 3.4).

import { guestOf } from '../runtime/guest.js';
import { freeRunningClock } from './clock.js';

const AL_NO_ERROR = 0, AL_INVALID_NAME = 0xA001, AL_INVALID_ENUM = 0xA002, AL_INVALID_VALUE = 0xA003, AL_INVALID_OPERATION = 0xA004;
const AL_SOURCE_RELATIVE = 0x202, AL_PITCH = 0x1003, AL_POSITION = 0x1004, AL_DIRECTION = 0x1005, AL_VELOCITY = 0x1006,
  AL_LOOPING = 0x1007, AL_BUFFER = 0x1009, AL_GAIN = 0x100A, AL_MIN_GAIN = 0x100D, AL_MAX_GAIN = 0x100E, AL_ORIENTATION = 0x100F,
  AL_SOURCE_STATE = 0x1010, AL_INITIAL = 0x1011, AL_PLAYING = 0x1012, AL_PAUSED = 0x1013, AL_STOPPED = 0x1014,
  AL_BUFFERS_QUEUED = 0x1015, AL_BUFFERS_PROCESSED = 0x1016, AL_REFERENCE_DISTANCE = 0x1020, AL_ROLLOFF_FACTOR = 0x1021,
  AL_MAX_DISTANCE = 0x1023, AL_SOURCE_TYPE = 0x1027, AL_STATIC = 0x1028, AL_STREAMING = 0x1029, AL_UNDETERMINED = 0x1030;
const AL_FORMAT_MONO8 = 0x1100, AL_FORMAT_MONO16 = 0x1101, AL_FORMAT_STEREO8 = 0x1102, AL_FORMAT_STEREO16 = 0x1103;
const AL_FREQUENCY = 0x2001, AL_BITS = 0x2002, AL_CHANNELS = 0x2003, AL_SIZE = 0x2004;
const ALC_INVALID_DEVICE = 0xA001, ALC_INVALID_CONTEXT = 0xA002;
const AUDIO_S16LSB = 0x8010, DEVICE_FREQ = 44100, DEVICE_FRAMES = 1024;
const FLT_MAX = 3.4028234663852886e38;

export function installOpenAL(M) {
  const G = guestOf(M);
  const sdl = () => {
    if (!M.sdl) throw new Error("openal-sdl12: the sdl12 environment is not installed");
    return M.sdl.state;
  };
  let error = AL_NO_ERROR, alcError = 0;
  const fail = (e) => { if (error === AL_NO_ERROR) error = e; };   // the first error sticks until read (spec 2.7)
  const buffers = new Map(), sources = new Map();
  let nextName = 1;
  // One device and its contexts: handles are small heap blocks, so the program's pointers are real.
  let device = 0, current = 0;
  const contexts = new Set();
  const listener = { pos: [0, 0, 0], vel: [0, 0, 0], at: [0, 0, -1], up: [0, 1, 0], gain: 1 };

  const newSource = () => ({
    state: AL_INITIAL, queue: [], index: 0, frac: 0, looping: false, relative: false, type: AL_UNDETERMINED,
    gain: 1, minGain: 0, maxGain: 1, pitch: 1, pos: [0, 0, 0], vel: [0, 0, 0], dir: [0, 0, 0],
    ref: 1, rolloff: 1, maxDist: FLT_MAX,
  });
  const source = (n) => { const s = sources.get(n >>> 0); if (!s) fail(AL_INVALID_NAME); return s; };

  /** Gain of a mono source at its place, and its pan in [-1, 1] (left .. right) -- see the header. */
  const spatial = (s) => {
    let [x, y, z] = s.pos;
    if (!s.relative) { x -= listener.pos[0]; y -= listener.pos[1]; z -= listener.pos[2]; }
    const dist = Math.hypot(x, y, z);
    // AL_INVERSE_DISTANCE_CLAMPED: distance clamped to [ref, max], then ref / (ref + rolloff * (d - ref)).
    const d = Math.min(Math.max(dist, s.ref), s.maxDist);
    const denom = s.ref + s.rolloff * (d - s.ref);
    const att = denom > 0 ? s.ref / denom : 1;
    let pan = 0;
    if (dist > 0) {
      // In the listener's frame, relative sources included (spec: relative to the listener's position only,
      // the orientation still applies): right = at x up.
      const [ax, ay, az] = listener.at, [ux, uy, uz] = listener.up;
      let rx = ay * uz - az * uy, ry = az * ux - ax * uz, rz = ax * uy - ay * ux;
      const rl = Math.hypot(rx, ry, rz) || 1; rx /= rl; ry /= rl; rz /= rl;
      pan = Math.max(-1, Math.min(1, (x * rx + y * ry + z * rz) / dist));
    }
    return { att, pan };
  };

  /** Mix every playing source into one device buffer (S16 stereo), advancing their queues. */
  const mix = (stream, len) => {
    if (!current) return;
    const frames = len >> 2;
    // The device buffer in bulk: the mix so far changed in a copy and written back.
    let out = null, m = null;
    for (const s of sources.values()) {
      if (s.state !== AL_PLAYING) continue;
      if (!out) { out = G.copyIn(stream, len); m = new DataView(out.buffer, out.byteOffset, len); }
      const gain = Math.min(Math.max(s.gain, s.minGain), s.maxGain) * listener.gain;
      let gl = gain, gr = gain;
      for (let f = 0; f < frames && s.state === AL_PLAYING;) {
        const b = buffers.get(s.queue[s.index]);
        if (!b || !b.frames) { advance(s); continue; }
        if (b.channels === 1) {
          const { att, pan } = spatial(s);
          gl = gain * att * Math.sqrt((1 - pan) / 2) * Math.SQRT2;
          gr = gain * att * Math.sqrt((1 + pan) / 2) * Math.SQRT2;
        } else { gl = gain; gr = gain; }
        const step = (s.pitch * b.freq) / DEVICE_FREQ;
        for (; f < frames; f++) {
          const i = s.frac | 0;
          if (i >= b.frames) break;
          const t = s.frac - i, j = Math.min(i + 1, b.frames - 1);
          let l, r;
          if (b.channels === 1) { const v = b.data[i] + (b.data[j] - b.data[i]) * t; l = v; r = v; }
          else { l = b.data[2 * i] + (b.data[2 * j] - b.data[2 * i]) * t; r = b.data[2 * i + 1] + (b.data[2 * j + 1] - b.data[2 * i + 1]) * t; }
          const o = f * 4;
          m.setInt16(o, clamp16(m.getInt16(o, true) + l * gl * 32767), true);
          m.setInt16(o + 2, clamp16(m.getInt16(o + 2, true) + r * gr * 32767), true);
          s.frac += step;
        }
        if ((s.frac | 0) >= b.frames) { s.frac -= b.frames; advance(s); }
      }
    }
    if (out) G.copyOut(stream, out);
  };
  const clamp16 = (v) => (v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v));
  // Past the end of the current buffer: the next one, the first again when looping, or STOPPED.
  const advance = (s) => {
    s.index++;
    if (s.index < s.queue.length) return;
    if (s.looping && s.queue.length) { s.index = 0; return; }
    s.state = AL_STOPPED; s.index = s.queue.length; s.frac = 0;
  };

  const openDevice = () => {
    const st = sdl();
    st.clock ??= freeRunningClock();
    if (!st.audioOpen) {
      if (M.rt.Mix_OpenAudio(DEVICE_FREQ, AUDIO_S16LSB, 2, DEVICE_FRAMES) !== 0) return false;
    }
    (st.extraMix ??= []).includes(mix) || st.extraMix.push(mix);
    return true;
  };

  const genNames = (n, out, make) => {
    n |= 0;
    if (n < 0) return fail(AL_INVALID_VALUE);
    for (let i = 0; i < n; i++) { const name = nextName++; make(name); G.set32(out + 4 * i, name); }
  };
  const names = (n, p) => Array.from({ length: Math.max(n | 0, 0) }, (_, i) => G.get32(p + 4 * i));

  const play = (s) => {
    if (s.state === AL_PAUSED) { s.state = AL_PLAYING; return; }
    // From the start (spec 4.3.4): a STOPPED or INITIAL source -- or a PLAYING one, restarted.
    s.index = 0; s.frac = 0;
    s.state = s.queue.length ? AL_PLAYING : AL_STOPPED;
  };

  const api = {
    // ---- the device and its context ------------------------------------------------------------
    alcOpenDevice: () => {
      if (device) return device;
      if (!openDevice()) return 0;
      device = M.rt.malloc(4);
      return device;
    },
    alcCloseDevice: (dev) => {
      if (!dev || dev !== device) { alcError = ALC_INVALID_DEVICE; return 0; }
      if (contexts.size) return 0;          // OpenAL Soft refuses while contexts remain
      const st = sdl();
      if (st.extraMix) st.extraMix = st.extraMix.filter((f) => f !== mix);
      M.rt.free(device); device = 0;
      return 1;
    },
    alcCreateContext: (dev) => {
      if (!dev || dev !== device) { alcError = ALC_INVALID_DEVICE; return 0; }
      const ctx = M.rt.malloc(4);
      contexts.add(ctx);
      return ctx;
    },
    alcMakeContextCurrent: (ctx) => {
      if (ctx && !contexts.has(ctx)) { alcError = ALC_INVALID_CONTEXT; return 0; }
      current = ctx;
      return 1;
    },
    alcGetCurrentContext: () => current,
    alcGetContextsDevice: (ctx) => (contexts.has(ctx) ? device : 0),
    alcDestroyContext: (ctx) => {
      if (!contexts.has(ctx)) { alcError = ALC_INVALID_CONTEXT; return; }
      contexts.delete(ctx);
      if (current === ctx) current = 0;
      M.rt.free(ctx);
    },
    alcGetError: () => { const e = alcError; alcError = 0; return e; },

    alGetError: () => { const e = error; error = AL_NO_ERROR; return e; },

    // ---- buffers -------------------------------------------------------------------------------
    alGenBuffers: (n, out) => genNames(n, out, (name) => buffers.set(name, { data: null, frames: 0, channels: 1, bits: 16, freq: 0, size: 0 })),
    alDeleteBuffers: (n, p) => {
      const list = names(n, p);
      if (list.some((b) => b && !buffers.has(b))) return fail(AL_INVALID_NAME);
      // A buffer still queued on a source cannot go (spec 6.2).
      if (list.some((b) => [...sources.values()].some((s) => s.queue.includes(b)))) return fail(AL_INVALID_OPERATION);
      for (const b of list) buffers.delete(b);
    },
    alBufferData: (name, format, data, size, freq) => {
      const b = buffers.get(name >>> 0);
      if (!b) return fail(AL_INVALID_NAME);
      const fmt = {
        [AL_FORMAT_MONO8]: [1, 8], [AL_FORMAT_MONO16]: [1, 16], [AL_FORMAT_STEREO8]: [2, 8], [AL_FORMAT_STEREO16]: [2, 16],
      }[format >>> 0];
      if (!fmt) return fail(AL_INVALID_ENUM);
      const [channels, bits] = fmt, bytes = bits / 8, frames = Math.floor((size >>> 0) / (channels * bytes));
      if (freq <= 0) return fail(AL_INVALID_VALUE);
      // Kept as floats in [-1, 1): 8-bit is unsigned, 16-bit signed little-endian (spec 6.3.4).
      const n = frames * channels * bytes, from = G.view(data, n) ?? G.copyIn(data, n), v = new DataView(from.buffer, from.byteOffset, n);
      const out = new Float32Array(frames * channels);
      for (let i = 0; i < frames * channels; i++) {
        out[i] = bits === 8 ? (from[i] - 128) / 128 : v.getInt16(2 * i, true) / 32768;
      }
      Object.assign(b, { data: out, frames, channels, bits, freq: freq | 0, size: frames * channels * bytes });
    },
    alGetBufferi: (name, param, out) => {
      const b = buffers.get(name >>> 0);
      if (!b) return fail(AL_INVALID_NAME);
      const v = { [AL_FREQUENCY]: b.freq, [AL_BITS]: b.bits, [AL_CHANNELS]: b.channels, [AL_SIZE]: b.size }[param >>> 0];
      if (v === undefined) return fail(AL_INVALID_ENUM);
      G.set32(out, v);
    },

    // ---- sources -------------------------------------------------------------------------------
    alGenSources: (n, out) => genNames(n, out, (name) => sources.set(name, newSource())),
    alDeleteSources: (n, p) => {
      const list = names(n, p);
      if (list.some((s) => !sources.has(s))) return fail(AL_INVALID_NAME);
      for (const s of list) sources.delete(s);
    },
    alSourcei: (name, param, value) => {
      const s = source(name);
      if (!s) return;
      switch (param >>> 0) {
        case AL_BUFFER: {
          // Only on a source that is not playing or paused (spec 4.3.2); 0 empties the queue.
          if (s.state === AL_PLAYING || s.state === AL_PAUSED) return fail(AL_INVALID_OPERATION);
          if (value && !buffers.has(value >>> 0)) return fail(AL_INVALID_VALUE);
          s.queue = value ? [value >>> 0] : []; s.index = 0; s.frac = 0;
          s.type = value ? AL_STATIC : AL_UNDETERMINED;
          return;
        }
        case AL_LOOPING: s.looping = !!value; return;
        case AL_SOURCE_RELATIVE: s.relative = !!value; return;
        case AL_REFERENCE_DISTANCE: s.ref = value; return;
        case AL_ROLLOFF_FACTOR: s.rolloff = value; return;
        case AL_MAX_DISTANCE: s.maxDist = value; return;
        default: fail(AL_INVALID_ENUM);
      }
    },
    alSourcef: (name, param, value) => {
      const s = source(name);
      if (!s) return;
      if (!Number.isFinite(value)) return fail(AL_INVALID_VALUE);
      switch (param >>> 0) {
        case AL_GAIN: if (value < 0) return fail(AL_INVALID_VALUE); s.gain = value; return;
        case AL_MIN_GAIN: s.minGain = value; return;
        case AL_MAX_GAIN: s.maxGain = value; return;
        case AL_PITCH: if (value <= 0) return fail(AL_INVALID_VALUE); s.pitch = value; return;
        case AL_REFERENCE_DISTANCE: s.ref = value; return;
        case AL_ROLLOFF_FACTOR: s.rolloff = value; return;
        case AL_MAX_DISTANCE: s.maxDist = value; return;
        default: fail(AL_INVALID_ENUM);
      }
    },
    alSource3f: (name, param, x, y, z) => {
      const s = source(name);
      if (!s) return;
      const v = [x, y, z];
      switch (param >>> 0) {
        case AL_POSITION: s.pos = v; return;
        case AL_VELOCITY: s.vel = v; return;
        case AL_DIRECTION: s.dir = v; return;
        default: fail(AL_INVALID_ENUM);
      }
    },
    alGetSourcei: (name, param, out) => {
      const s = source(name);
      if (!s) return;
      let v;
      switch (param >>> 0) {
        case AL_SOURCE_STATE: v = s.state; break;
        case AL_BUFFERS_QUEUED: v = s.queue.length; break;
        // A looping source processes nothing; a stopped one has processed its whole queue.
        case AL_BUFFERS_PROCESSED: v = s.looping ? 0 : s.state === AL_STOPPED ? s.queue.length : s.state === AL_INITIAL ? 0 : s.index; break;
        case AL_LOOPING: v = s.looping ? 1 : 0; break;
        case AL_SOURCE_RELATIVE: v = s.relative ? 1 : 0; break;
        case AL_BUFFER: v = s.queue[s.index] ?? s.queue[s.queue.length - 1] ?? 0; break;
        case AL_SOURCE_TYPE: v = s.type; break;
        default: return fail(AL_INVALID_ENUM);
      }
      G.set32(out, v);
    },
    alSourcePlay: (name) => { const s = source(name); if (s) play(s); },
    alSourcePause: (name) => { const s = source(name); if (s && s.state === AL_PLAYING) s.state = AL_PAUSED; },
    alSourceStop: (name) => {
      const s = source(name);
      if (s && s.state !== AL_INITIAL) { s.state = AL_STOPPED; s.index = s.queue.length; s.frac = 0; }
    },
    alSourceQueueBuffers: (name, n, p) => {
      const s = source(name);
      if (!s) return;
      if (s.type === AL_STATIC) return fail(AL_INVALID_OPERATION);
      const list = names(n, p);
      if (list.some((b) => b && !buffers.has(b))) return fail(AL_INVALID_NAME);
      // Queued on a stopped source, the new buffers are played by the next alSourcePlay from the start;
      // the processed count of a STOPPED source is the whole queue (OpenAL Soft keeps it so).
      s.queue.push(...list); s.type = AL_STREAMING;
    },
    alSourceUnqueueBuffers: (name, n, p) => {
      const s = source(name);
      if (!s) return;
      n |= 0;
      const processed = s.looping ? 0 : s.state === AL_STOPPED ? s.queue.length : s.state === AL_INITIAL ? 0 : s.index;
      if (n > processed) return fail(AL_INVALID_VALUE);
      const out = s.queue.splice(0, n);
      s.index = Math.max(s.index - n, 0);
      out.forEach((b, i) => G.set32(p + 4 * i, b));
      if (!s.queue.length) s.type = AL_UNDETERMINED;
    },

    // ---- the listener --------------------------------------------------------------------------
    alListener3f: (param, x, y, z) => {
      switch (param >>> 0) {
        case AL_POSITION: listener.pos = [x, y, z]; return;
        case AL_VELOCITY: listener.vel = [x, y, z]; return;
        default: fail(AL_INVALID_ENUM);
      }
    },
    alListenerfv: (param, p) => {
      const f = (i) => G.getf32(p + 4 * i);
      switch (param >>> 0) {
        case AL_POSITION: listener.pos = [f(0), f(1), f(2)]; return;
        case AL_VELOCITY: listener.vel = [f(0), f(1), f(2)]; return;
        case AL_ORIENTATION: listener.at = [f(0), f(1), f(2)]; listener.up = [f(3), f(4), f(5)]; return;
        case AL_GAIN: listener.gain = f(0); return;
        default: fail(AL_INVALID_ENUM);
      }
    },
    alListenerf: (param, v) => { if ((param >>> 0) === AL_GAIN) listener.gain = v; else fail(AL_INVALID_ENUM); },
  };
  Object.assign(M.rt, api);
  M.openal = { sources, buffers, listener };
  return M.openal;
}

export function openalBuiltins(T) {
  const V = T.VOID, I = T.INT, U = T.UINT, F = T.FLOAT, P = T.ptr(T.CHAR), C = T.CHAR;
  const f = (ret, ...params) => ({ ret, params });
  return {
    alcOpenDevice: f(P, P), alcCloseDevice: f(C, P), alcCreateContext: f(P, P, P), alcMakeContextCurrent: f(C, P),
    alcGetCurrentContext: f(P), alcGetContextsDevice: f(P, P), alcDestroyContext: f(V, P), alcGetError: f(I, P),
    alGetError: f(I),
    alGenBuffers: f(V, I, P), alDeleteBuffers: f(V, I, P), alBufferData: f(V, U, I, P, I, I), alGetBufferi: f(V, U, I, P),
    alGenSources: f(V, I, P), alDeleteSources: f(V, I, P),
    alSourcei: f(V, U, I, I), alSourcef: f(V, U, I, F), alSource3f: f(V, U, I, F, F, F), alGetSourcei: f(V, U, I, P),
    alSourcePlay: f(V, U), alSourcePause: f(V, U), alSourceStop: f(V, U),
    alSourceQueueBuffers: f(V, U, I, P), alSourceUnqueueBuffers: f(V, U, I, P),
    alListener3f: f(V, I, F, F, F), alListenerfv: f(V, I, P), alListenerf: f(V, I, F),
  };
}
