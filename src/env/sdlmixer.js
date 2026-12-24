// sdlmixer.js — SDL_mixer, shared by the SDL 1.2 and SDL 2 environments.
//
// The audio conversion and SDL_MixAudio routines are transcribed from SDL 1.2.15 and are under the
// LGPL-2.1, not MIT; the channel mixing follows SDL_mixer 1.2.12 (zlib licence). See THIRD-PARTY.md.
//
// SDL_mixer is its OWN library, not part of SDL, and across the two SDL majors it did not change
// where these entry points are concerned. That is measured rather than assumed: the same
// prototypes were compiled beside the genuine headers of BOTH libsdl-mixer1.2-dev and
// libsdl2-mixer-dev, and a conflicting declaration is a compile error, so the file building twice
// IS the agreement. MIX_DEFAULT_FORMAT is 0x8010 and MIX_MAX_VOLUME is 128 in both.
//
// So it lives in one place and both environments name it. envHeaders() allows that on purpose: it
// refuses two environments that supply one header with DIFFERENT text, and identical text is not a
// conflict -- which is exactly the case a shared satellite library makes.
//
// SOUND EFFECTS ARE REAL: a WAV is loaded and converted to the device's format the way SDL 1.2
// converts it, channels are mixed the way SDL_mixer 1.2 mixes them, and tools/gate-sdl-mixer.mjs
// holds the mixed stream, byte for byte, to the real libraries in the oracle. MUSIC is real for a target
// that compiles libmikmod and src/env/sdlmixer-mikmod.c (modules only: MOD, IT, XM, S3M...). For any other,
// Mix_LoadMUS returns NULL and the program copes -- Jump 'n Bump prints "Couldn't load music" and
// plays on -- which is the library's own failure path rather than an invented switch.
//
// What is here is what corpus/jumpnbump-sdl12, corpus/jumpnbump-sdl2 and corpus/tuxracer-0.61 call.
import { guestOf } from '../runtime/guest.js';

export const MIXER_HEADERS = {
  'SDL_mixer.h': `
#ifndef _SDL_mixer_h
#define _SDL_mixer_h
/* SDL_mixer.h includes the SDL headers it uses (SDL_types.h, SDL_audio.h, ...): a program may include it first. */
#include <SDL.h>
#define MIX_CHANNELS 8
#define MIX_DEFAULT_FREQUENCY 22050
#define MIX_DEFAULT_FORMAT 0x8010
#define MIX_DEFAULT_CHANNELS 2
#define MIX_MAX_VOLUME 128
typedef struct Mix_Chunk {
    int allocated;
    Uint8 *abuf;
    Uint32 alen;
    Uint8 volume;
} Mix_Chunk;
typedef struct _Mix_Music Mix_Music;
struct SDL_RWops;
int Mix_OpenAudio(int frequency, Uint16 format, int channels, int chunksize);
void Mix_CloseAudio(void);
int Mix_QuerySpec(int *frequency, Uint16 *format, int *channels);
char *Mix_GetError(void);
void Mix_SetPostMix(void (*mix_func)(void *udata, Uint8 *stream, int len), void *arg);
void Mix_HookMusic(void (*mix_func)(void *udata, Uint8 *stream, int len), void *arg);
int Mix_SetMusicPosition(double position);
int Mix_FadeInMusicPos(Mix_Music *music, int loops, int ms, double position);
int Mix_SetSynchroValue(int value);
int Mix_GetSynchroValue(void);
int Mix_UnregisterAllEffects(int channel);
const SDL_version *Mix_Linked_Version(void);
#define MIX_CHANNEL_POST -2
Mix_Chunk *Mix_LoadWAV_RW(struct SDL_RWops *src, int freesrc);
#define Mix_LoadWAV(file) Mix_LoadWAV_RW(SDL_RWFromFile(file, "rb"), 1)
void Mix_FreeChunk(Mix_Chunk *chunk);
int Mix_VolumeChunk(Mix_Chunk *chunk, int volume);
int Mix_Volume(int channel, int volume);
int Mix_PlayChannelTimed(int channel, Mix_Chunk *chunk, int loops, int ticks);
#define Mix_PlayChannel(channel, chunk, loops) Mix_PlayChannelTimed(channel, chunk, loops, -1)
int Mix_HaltChannel(int channel);
int Mix_AllocateChannels(int numchans);
int Mix_ReserveChannels(int num);
int Mix_SetPanning(int channel, Uint8 left, Uint8 right);
typedef void (*Mix_EffectFunc_t)(int chan, void *stream, int len, void *udata);
typedef void (*Mix_EffectDone_t)(int chan, void *udata);
int Mix_RegisterEffect(int chan, Mix_EffectFunc_t f, Mix_EffectDone_t d, void *arg);
Mix_Chunk *Mix_QuickLoad_RAW(Uint8 *mem, Uint32 len);
int Mix_Playing(int channel);
Mix_Music *Mix_LoadMUS(const char *file);
Mix_Music *Mix_LoadMUS_RW(struct SDL_RWops *src, int freesrc);
int Mix_FadeOutGroup(int tag, int ms);
void Mix_FreeMusic(Mix_Music *music);
int Mix_PlayMusic(Mix_Music *music, int loops);
int Mix_VolumeMusic(int volume);
int Mix_HaltMusic(void);
void Mix_PauseMusic(void);
void Mix_ResumeMusic(void);
int Mix_FadeOutMusic(int ms);
void Mix_HookMusicFinished(void (*music_finished)(void));
int Mix_PlayingMusic(void);
int Mix_PausedMusic(void);
int Mix_SetMusicCMD(const char *command);
#endif
`,
  'SDL2/SDL_mixer.h': null,   // filled in below; the two names serve one text
};
MIXER_HEADERS['SDL2/SDL_mixer.h'] = MIXER_HEADERS['SDL_mixer.h'];

const AUDIO_U8 = 0x0008, AUDIO_S16LSB = 0x8010;
const MIX_CHANNELS = 8, MIX_MAX_VOLUME = 128;
/* Mix_Chunk { int allocated; Uint8 *abuf; Uint32 alen; Uint8 volume; }, the same in both majors. */
const C_ALLOCATED = 0, C_ABUF = 4, C_ALEN = 8, C_VOLUME = 12, C_SIZE = 16;

/*
 * SDL_LoadWAV_RW, for what it accepts of PCM: a RIFF/WAVE file, its `fmt ` chunk, then the first
 * `data` chunk, with any other chunk stepped over. 8-bit samples are unsigned and 16-bit ones
 * signed little-endian, which is the file format's rule and not a choice here.
 */
export function parseWav(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return { error: 'Unrecognized file type (not WAVE)' };
  let fmt = null;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = tag(at), len = dv.getUint32(at + 4, true), body = at + 8;
    if (id === 'fmt ') {
      if (len < 16) return { error: 'Wave format chunk too small' };
      fmt = { encoding: dv.getUint16(body, true), channels: dv.getUint16(body + 2, true),
              rate: dv.getUint32(body + 4, true), bits: dv.getUint16(body + 14, true) };
      // SDL decodes the two ADPCM encodings as well; this does not, and says which it met.
      if (fmt.encoding !== 1) return { error: `Unknown WAVE data format: 0x${fmt.encoding.toString(16).padStart(4, '0')}` };
      if (fmt.bits !== 8 && fmt.bits !== 16) return { error: `Unknown ${fmt.bits}-bit PCM data format` };
    } else if (id === 'data') {
      if (!fmt) return { error: 'Complex WAVE files not supported' };
      const frame = (fmt.bits >> 3) * fmt.channels;
      const n = Math.min(len, bytes.length - body);
      return { format: fmt.bits === 8 ? AUDIO_U8 : AUDIO_S16LSB, channels: fmt.channels, rate: fmt.rate,
               data: bytes.subarray(body, body + (n - n % frame)) };
    }
    at = body + len;
  }
  return { error: 'Complex WAVE files not supported' };
}

/*
 * SDL 1.2's audio conversion, TRANSCRIBED from SDL_audiocvt.c rather than reasoned out, because
 * what a sound becomes when it is loaded is exactly what these filters do and nothing more
 * principled: a rate is only ever halved or doubled -- 44100 to 22050 keeps every other frame, and
 * 32000 to 22050 is left at 32000 and plays slow, as it does under the real library -- and each
 * filter works in place on one buffer, front to back when it shrinks and back to front when it
 * grows. The order is SDL_BuildAudioCVT's: sign, width, channels, rate.
 */
export const FILTER = {
  sign(c) {
    if ((c.format & 0xff) === 16) for (let i = 1; i < c.len; i += 2) c.buf[i] ^= 0x80;
    else for (let i = 0; i < c.len; i++) c.buf[i] ^= 0x80;
    c.format ^= 0x8000;
  },
  to16(c) {
    for (let s = c.len - 1, d = c.len * 2 - 2; s >= 0; s--, d -= 2) { c.buf[d + 1] = c.buf[s]; c.buf[d] = 0; }
    c.format = (c.format & ~0x0008) | 0x0010;
    c.len *= 2;
  },
  to8(c) {
    const n = c.len >> 1;
    for (let i = 0; i < n; i++) c.buf[i] = c.buf[2 * i + 1];
    c.format = (c.format & ~0x9010) | AUDIO_U8;
    c.len = n;
  },
  stereo(c) {
    const b = c.buf;
    if ((c.format & 0xff) === 16) {
      for (let s = (c.len & ~1) - 2, d = (c.len & ~1) * 2 - 4; s >= 0; s -= 2, d -= 4) {
        const lo = b[s], hi = b[s + 1];
        b[d] = lo; b[d + 1] = hi; b[d + 2] = lo; b[d + 3] = hi;
      }
    } else {
      for (let s = c.len - 1, d = c.len * 2 - 2; s >= 0; s--, d -= 2) { b[d] = b[s]; b[d + 1] = b[s]; }
    }
    c.len *= 2;
  },
  mono(c) {
    const b = c.buf;
    if ((c.format & 0xff) === 16) {
      const signed = (c.format & 0x8000) !== 0, n = c.len >> 2;
      const at = (i) => { const v = b[i] | (b[i + 1] << 8); return signed ? (v << 16) >> 16 : v; };
      for (let i = 0; i < n; i++) {
        const v = MIX_RULES.monoHalf(at(4 * i) + at(4 * i + 2));
        b[2 * i] = v & 0xff; b[2 * i + 1] = (v >> 8) & 0xff;
      }
    } else {
      const signed = (c.format & 0x8000) !== 0, n = c.len >> 1;
      const at = (i) => (signed ? (b[i] << 24) >> 24 : b[i]);
      for (let i = 0; i < n; i++) b[i] = MIX_RULES.monoHalf(at(2 * i) + at(2 * i + 1)) & 0xff;
    }
    c.len >>= 1;
  },
  mul2(c) {
    const b = c.buf, unit = c.unit, n = Math.floor(c.len / unit);
    for (let i = n - 1; i >= 0; i--) {
      const s = c.len - (n - i) * unit, d = c.len * 2 - (n - i) * 2 * unit;
      for (let k = unit - 1; k >= 0; k--) { const v = b[s + k]; b[d + k] = v; b[d + unit + k] = v; }
    }
    c.len *= 2;
  },
  div2(c) {
    const b = c.buf, unit = c.unit, n = Math.floor(c.len / (2 * unit));
    for (let i = 0; i < n; i++) for (let k = 0; k < unit; k++) b[i * unit + k] = b[2 * i * unit + k];
    c.len = Math.floor(c.len / 2);
  },
};
/*
 * The pieces of arithmetic where a plausible reading and the library differ by one unit, each
 * MEASURED on SDL 1.2.15 rather than recalled: two channels are averaged by a division that rounds
 * toward zero (a shift is one off on odd negative sums), a sample is scaled by a volume of 0..128
 * the same way, and an unsigned 8-bit sum saturates at 254, not 255 -- SDL's lookup table ends one
 * short. Named, and in one place, because tools/gate-sdl-mixer.mjs holds each to the real library
 * and swaps it for its near miss to show that it would notice.
 */
export const MIX_RULES = {
  monoHalf: (sum) => Math.trunc(sum / 2),
  scale16: (s, volume) => Math.trunc((s * volume) / MIX_MAX_VOLUME),
  top8: 254,
};

/** The filter list SDL_BuildAudioCVT would make, and how far the buffer can grow under it. */
export function buildConversion(src, dst) {
  const steps = [];
  let mult = 1, { format, channels, rate } = src;
  if ((format & 0x8000) !== (dst.format & 0x8000)) steps.push('sign');
  if ((format & 0xff) !== (dst.format & 0xff)) {
    if ((dst.format & 0xff) === 8) steps.push('to8'); else { steps.push('to16'); mult *= 2; }
  }
  while (channels * 2 <= dst.channels) { steps.push('stereo'); channels *= 2; mult *= 2; }
  while (channels % 2 === 0 && channels / 2 >= dst.channels) { steps.push('mono'); channels /= 2; }
  if (Math.floor(rate / 100) !== Math.floor(dst.rate / 100)) {
    const down = rate > dst.rate, hi = down ? rate : dst.rate;
    for (let lo = down ? dst.rate : rate; Math.floor(lo * 2 / 100) <= Math.floor(hi / 100); lo *= 2) {
      steps.push(down ? 'div2' : 'mul2');
      if (!down) mult *= 2;
    }
  }
  return { steps, mult, unit: ((dst.format & 0xff) >> 3) * channels };
}

export function convertAudio(data, src, dst) {
  const { steps, mult, unit } = buildConversion(src, dst);
  const c = { buf: new Uint8Array(data.length * mult), len: data.length, format: src.format, unit };
  c.buf.set(data);
  for (const s of steps) FILTER[s](c);
  return c.buf.subarray(0, c.len);
}

/**
 * The implementations, over a `state` the caller owns — so an environment can keep the mixer's
 * bookkeeping beside its own rather than in a second place that has to be kept in step.
 *
 * `readRW` turns the handle SDL_RWFromFile returned into the file's bytes; the SDL environment
 * that owns the handles supplies it. Without one, Mix_LoadWAV_RW fails the way a missing file does.
 */
const MIX_CHANNEL_POST = -2;

export function mixerApi(M, state, { readRW = null } = {}) {
  const G = guestOf(M);
  const enc = new TextEncoder();
  let errorAt = 0;
  const setError = (text) => {
    state.mixError = text;
    if (state.setError) state.setError(text);
  };
  const channels = () => (state.channels ??= Array.from({ length: MIX_CHANNELS }, () => (
    { chunk: 0, samples: 0, playing: 0, looping: 0, volume: MIX_MAX_VOLUME, paused: false, pan: null })));
  const frameBytes = () => ((state.format & 0xff) >> 3) * state.outChannels;
  const chunkVolume = (c) => G.get8(c + C_VOLUME);

  /* SDL_MixAudio for the two formats a device is opened in here. */
  const mixInto = (dst, src, len, volume, format = state.format) => {
    if (!volume) return;
    // Both buffers in bulk: the mix so far changed in a copy and written back.
    const from = G.view(src, len) ?? G.copyIn(src, len), mix = G.copyIn(dst, len);
    if ((format & 0xff) === 16) {
      const s = new DataView(from.buffer, from.byteOffset, len), m = new DataView(mix.buffer, mix.byteOffset, len);
      for (let i = 0; i + 1 < len; i += 2) {
        const v = m.getInt16(i, true) + MIX_RULES.scale16(s.getInt16(i, true), volume);
        m.setInt16(i, v > 32767 ? 32767 : v < -32768 ? -32768 : v, true);
      }
    } else {
      for (let i = 0; i < len; i++) {
        const v = mix[i] + Math.trunc(((from[i] - 128) * volume) / MIX_MAX_VOLUME);
        mix[i] = v > MIX_RULES.top8 ? MIX_RULES.top8 : v < 0 ? 0 : v;
      }
    }
    G.copyOut(dst, mix);
  };

  /*
   * A channel's effects over the samples about to be mixed (Mix_DoEffects): the samples are copied
   * and the copy changed. Mix_SetPanning's is effect_position.c's _Eff_position_s16lsb for a 16-bit
   * stereo device: each sample times left_f (or right_f) times distance_f, in float, then cast to
   * Sint16. Then the program's own (Mix_RegisterEffect), in the order registered, each handed the
   * copy as it stands: Chocolate Duke3D writes its whole software mix into channel 0's this way.
   */
  let effectBuf = 0, effectLen = 0;
  const withEffects = (ch, src, len) => {
    const pan = ch.pan && state.outChannels === 2 && (state.format & 0xff) === 16;
    if (!pan && !ch.effects?.length) return src;
    if (effectLen < len) { if (effectBuf) M.rt.free(effectBuf); effectBuf = M.rt.malloc(len); effectLen = len; }
    if (pan) {
      const { left, right, distance } = ch.pan, out = G.copyIn(src, len), o = new DataView(out.buffer, out.byteOffset, len);
      for (let i = 0; i + 4 <= len; i += 4) {
        const l = o.getInt16(i, true), r = o.getInt16(i + 2, true);
        o.setInt16(i, Math.trunc(Math.fround(Math.fround(l * left) * distance)), true);
        o.setInt16(i + 2, Math.trunc(Math.fround(Math.fround(r * right) * distance)), true);
      }
      G.copyOut(effectBuf, out);
    } else G.move(effectBuf, src, len);
    if (ch.effects?.length) {
      const chan = channels().indexOf(ch);
      for (const e of ch.effects) M.icall(e.f, [chan, effectBuf, len, e.arg]);
    }
    return effectBuf;
  };

  /*
   * THE MUSIC, when the program was linked with src/env/sdlmixer-mikmod.c: music.c of SDL_mixer 1.2.1 as Debian
   * woody's library runs it (read in the binary: music_mixer, lowlevel_play, lowlevel_halt). `playing` is the
   * module, `active` what Mix_PauseMusic clears. Its thread answers Mix_HaltMusic at the next buffer, and the
   * caller waits for it; here it is done at once.
   */
  const FADING_OUT = 1, FADING_IN = 2, NO_FADING = 0;
  const modFunc = (name) => M.mod?.funcs?.get(name);
  const mod = (name, ...args) => M.icall(modFunc(name).addr, args);
  const hasMusic = () => !!modFunc('prism_mod_write')?.fn;
  const music = () => (state.music ??= { open: false, playing: 0, active: 1, loops: 0, fading: NO_FADING, fadeVolume: 0, fadeStep: 0, fadeSteps: 0 });
  const musicStart = (m) => {
    mod('prism_mod_volume', state.musicVolume);
    mod('prism_mod_start', m);
  };
  const musicHalt = () => {
    const mu = music();
    if (!mu.playing) return;
    mod('prism_mod_stop');
    if (mu.fading !== NO_FADING) state.musicVolume = mu.fadeVolume;
    mu.fading = NO_FADING; mu.playing = 0; mu.active = 0; mu.loops = 0;
  };
  const fadeSteps = (ms) => Math.trunc((ms | 0) / Math.max(1, Math.trunc((state.chunkFrames * 1000) / state.freq)));
  const musicVolume = (v) => {
    state.musicVolume = Math.max(0, Math.min(v, MIX_MAX_VOLUME));
    if (state.music?.playing) mod('prism_mod_volume', state.musicVolume);
  };
  const mixMusic = (stream, len) => {
    const mu = state.music;
    if (!mu?.playing || !mu.active) return;
    if (mu.fading !== NO_FADING) {
      if (mu.fadeStep++ < mu.fadeSteps) musicVolume(Math.trunc((mu.fadeVolume * (mu.fading === FADING_IN ? mu.fadeStep : mu.fadeSteps - mu.fadeStep)) / mu.fadeSteps));
      else if (mu.fading === FADING_OUT) { musicHalt(); return; }
      else { musicVolume(mu.fadeVolume); mu.fading = NO_FADING; }
    }
    if (!mod('prism_mod_active')) {
      // `if (music_loops && --music_loops)`: -1 goes on for ever. Rewound, then started as from the beginning.
      if (mu.loops && --mu.loops) { mod('prism_mod_start', mu.playing); musicStart(mu.playing); }
      else if (state.musicFinished) { musicHalt(); M.icall(state.musicFinished, []); return; }
    }
    if (state.musicVolume > 0) mod('prism_mod_write', stream, len);
  };

  /*
   * One device buffer, as SDL_mixer's mix_channels fills it: silence, then every playing channel
   * added at chunk volume times channel volume, a looping chunk starting again where it ended so a
   * loop has no gap, then the program's own post-mix hook over the result.
   */
  const mixBuffer = () => {
    const stream = state.mixBuf, len = state.mixBytes;
    // SDL_mixer's mix_channels asks SDL_GetTicks for the time at every buffer (for its channels'
    // expiry and fades): a reading of the clock, which moves it, on a device Mix_OpenAudio opened.
    if (state.mixerDevice && state.clock) state.clock.now();
    G.fill(stream, len, (state.format & 0xff) === 8 ? 0x80 : 0);
    // The music first, "must be done before the channels are added": a program's own hook
    // (Mix_HookMusic) is called whether or not music is playing, and takes the place of the built-in one.
    if (state.musicHook) M.icall(state.musicHook, [state.musicHookArg, stream, len]);
    else mixMusic(stream, len);
    // Sources mixed by another library on this device: OpenAL's (openal-sdl12.js).
    for (const mixer of state.extraMix ?? []) mixer(stream, len);
    for (const ch of channels()) {
      if (ch.paused || !ch.chunk) continue;
      let index = 0, volume = 0;
      while (ch.playing > 0 && index < len) {
        volume = Math.trunc((ch.volume * chunkVolume(ch.chunk)) / MIX_MAX_VOLUME);
        const mixable = Math.min(ch.playing, len - index);
        mixInto(stream + index, withEffects(ch, ch.samples, mixable), mixable, volume);
        ch.samples += mixable; ch.playing -= mixable; index += mixable;
        // Done playing: SDL_mixer removes the channel's effects (_Mix_channel_done_playing).
        if (!ch.playing && !ch.looping) { ch.pan = null; dropEffects(ch); }
      }
      const abuf = G.get32(ch.chunk + C_ABUF), alen = G.get32(ch.chunk + C_ALEN);
      while (ch.looping && index < len && alen > 0) {
        const remaining = Math.min(len - index, alen);
        mixInto(stream + index, withEffects(ch, abuf, remaining), remaining, volume);
        ch.looping--;
        ch.samples = abuf + remaining; ch.playing = alen - remaining; index += remaining;
      }
      if (!ch.playing && ch.looping) { ch.looping--; ch.samples = abuf; ch.playing = alen; }
    }
    // The post effects (Mix_RegisterEffect on MIX_CHANNEL_POST) change the mix itself, in order.
    for (const e of state.postEffects ?? []) M.icall(e.f, [MIX_CHANNEL_POST, stream, len, e.arg]);
    if (state.postMix) M.icall(state.postMix, [state.postMixArg, stream, len]);
    state.buffersMixed++;
  };

  /*
   * THE AUDIO THREAD, WITHOUT A THREAD. Real SDL calls the mixer from its own thread each time the
   * device wants a buffer; here the buffers that are due by the clock are mixed at the points where
   * the program hands control to SDL -- a delay, a tick query, an event poll, a buffer swap. The
   * mixer's state therefore advances as time does, whether or not anybody listens. A listener
   * (state.onAudio, the page) is only handed the newest buffers: after a stall the old ones are
   * history, and playing them late would put everything after them late as well.
   */
  const pump = () => {
    if (!state.audioOpen || state.devicePaused || !state.clock || !state.mixBuf) return;
    const due = Math.floor(((state.clock.now() - state.mixT0) * state.freq) / (1000 * state.chunkFrames)) + 1;
    while (state.buffersMixed < due) {
      mixBuffer();
      if (state.onMixed) state.onMixed(state.mixBuf, state.mixBytes);   // every one: a comparison's
      if (state.onAudio && due - state.buffersMixed < 2) state.onAudio(state.mixBuf, state.chunkFrames, state);
    }
  };
  state.pump = pump;

  const halt = (ch) => { ch.playing = 0; ch.looping = 0; };
  // ...and halting one, or starting another chunk on it, is done playing too.
  const done = (ch) => { halt(ch); ch.pan = null; dropEffects(ch); };
  // _Mix_remove_all_effects: each effect's done callback, then the list is empty.
  const dropEffects = (ch) => {
    if (!ch.effects?.length) return;
    const chan = channels().indexOf(ch), effects = ch.effects;
    ch.effects = null;
    for (const e of effects) if (e.d) M.icall(e.d, [chan, e.arg]);
  };
  const newChannel = () => ({ chunk: 0, samples: 0, playing: 0, looping: 0, volume: MIX_MAX_VOLUME, paused: false, pan: null });
  const active = (ch) => ch.playing > 0 || ch.looping > 0;

  const api = {
    /*
     * SDL_MixAudio itself, for a program that mixes its own buffers (Blender's sequencer audio): in
     * the open device's format, and AUDIO_S16 when none is open, as SDL 1.2.15's SDL_MixAudio has it.
     */
    SDL_MixAudio: (dst, src, len, volume) => mixInto(dst, src, len >>> 0, volume | 0, state.mixBuf ? state.format : 0x8010),
    /*
     * The device is opened as asked: SDL's own drivers take any of these rates and both of these
     * formats without correcting them.
     */
    Mix_OpenAudio: (freq, format, nch, chunk) => {
      format &= 0xffff;
      // Already open: SDL_mixer 1.2.12 counts the opening and returns, the device and its channels as
      // they were, when the format and the channels match (Chocolate Duke3D opens it for its effects,
      // then again for its music); otherwise it closes every opening and opens anew.
      if (state.audioOpen && state.mixerDevice) {
        if (format === state.format && (nch | 0) === state.outChannels) { state.opened++; return 0; }
        while (state.audioOpen) api.Mix_CloseAudio();
      }
      if (format !== AUDIO_U8 && format !== AUDIO_S16LSB) { setError(`Unsupported audio format 0x${format.toString(16)}`); return -1; }
      if ((nch | 0) !== 1 && (nch | 0) !== 2) { setError(`Unsupported number of audio channels: ${nch | 0}`); return -1; }
      const frames = Math.max(chunk | 0, 1);
      state.freq = freq | 0; state.format = format; state.outChannels = nch | 0; state.chunkFrames = frames;
      state.mixBytes = frames * frameBytes();
      state.mixBuf = M.rt.malloc(state.mixBytes);
      state.mixT0 = state.clock ? state.clock.now() : 0;
      state.buffersMixed = 0;
      state.channels = null;
      state.audioOpen = true;
      state.mixerDevice = true;
      state.devicePaused = false;
      state.opened = 1;
      if (state.onAudioOpen) state.onAudioOpen(state);
      return 0;
    },
    Mix_CloseAudio: () => {
      // ...and closes it on the last of those openings only.
      if (state.audioOpen && state.mixerDevice && state.opened > 1) { state.opened--; return; }
      if (state.music?.open) { musicHalt(); mod('prism_mod_close'); state.music = null; }
      state.audioOpen = false;
      if (state.onAudioOpen) state.onAudioOpen(state);
    },
    Mix_QuerySpec: (freq, fmt, ch) => {
      if (freq) G.set32(freq, state.freq);
      if (fmt) G.set16(fmt, state.format);
      if (ch) G.set32(ch, state.outChannels);
      // The number of openings, as SDL_mixer returns it (0 when closed).
      return state.audioOpen ? (state.mixerDevice ? state.opened : 1) : 0;
    },
    Mix_GetError: () => {
      if (errorAt) M.rt.free(errorAt);
      const text = enc.encode(state.mixError ?? '');
      errorAt = M.rt.malloc(text.length + 1);
      G.copyOut(errorAt, text); G.set8(errorAt + text.length, 0);
      return errorAt;
    },
    Mix_SetPostMix: (fn, arg) => { state.postMix = fn | 0; state.postMixArg = arg | 0; },
    /* A NULL function gives the music back to the built-in mixer. */
    Mix_HookMusic: (fn, arg) => { state.musicHook = fn | 0; state.musicHookArg = fn ? arg | 0 : 0; },
    /* _Mix_UnregisterAllEffects_locked: every effect's done callback, then none; 1, or 0 for a bad channel. */
    Mix_UnregisterAllEffects: (chan) => {
      chan |= 0;
      if (chan === MIX_CHANNEL_POST) {
        const effects = state.postEffects ?? [];
        state.postEffects = null;
        for (const e of effects) if (e.d) M.icall(e.d, [chan, e.arg]);
        return 1;
      }
      const ch = channels()[chan];
      if (!ch) { setError('Invalid channel number'); return 0; }
      dropEffects(ch);
      return 1;
    },
    /* SDL_mixer 1.2.12, the version whose behaviour this file follows. */
    Mix_Linked_Version: () => {
      if (!state.mixLinkedVersion) { state.mixLinkedVersion = M.rt.malloc(3); G.copyOut(state.mixLinkedVersion, Uint8Array.of(1, 2, 12)); }
      return state.mixLinkedVersion;
    },
    /* Not for a module, in 1.2.1. */
    Mix_SetMusicPosition: () => { setError('Music isn\'t playing'); return -1; },
    /* Appended to the channel's list; a NULL function or a channel out of range is refused, as effect_position's caller sees it. */
    Mix_RegisterEffect: (chan, fn, doneFn, arg) => {
      if ((chan | 0) === MIX_CHANNEL_POST) {
        if (!fn) { setError('NULL effect callback'); return 0; }
        (state.postEffects ??= []).push({ f: fn | 0, d: doneFn | 0, arg: arg | 0 });
        return 1;
      }
      const ch = channels()[chan | 0];
      if (!ch) { setError('Invalid channel number'); return 0; }
      if (!fn) { setError('NULL effect callback'); return 0; }
      (ch.effects ??= []).push({ f: fn | 0, d: doneFn | 0, arg: arg | 0 });
      return 1;
    },
    /* A chunk over the caller's own samples, already in the device's format: not copied, not freed with the chunk. */
    Mix_QuickLoad_RAW: (mem, len) => {
      if (!state.audioOpen) { setError('Audio device hasn\'t been opened'); return 0; }
      const chunk = M.rt.malloc(C_SIZE);
      G.set32(chunk + C_ALLOCATED, 0);
      G.set32(chunk + C_ABUF, mem >>> 0);
      G.set32(chunk + C_ALEN, len >>> 0);
      G.set32(chunk + C_VOLUME, MIX_MAX_VOLUME);
      return chunk;
    },

    // ---- sound effects ---------------------------------------------------------------------
    Mix_LoadWAV_RW: (rw, freesrc) => {
      if (!rw) { setError('Mix_LoadWAV_RW with NULL src'); return 0; }
      if (!state.audioOpen) { setError('Audio device hasn\'t been opened'); return 0; }
      const bytes = readRW ? readRW(rw, !!freesrc) : null;
      if (!bytes) { setError('Mix_LoadWAV_RW: nothing to read from'); return 0; }
      const wav = parseWav(bytes);
      if (wav.error) { setError(wav.error); return 0; }
      const out = convertAudio(wav.data, wav, { format: state.format, channels: state.outChannels, rate: state.freq });
      const abuf = M.rt.malloc(Math.max(out.length, 1));
      G.copyOut(abuf, out);
      const chunk = M.rt.malloc(C_SIZE);
      G.set32(chunk + C_ALLOCATED, 1);
      G.set32(chunk + C_ABUF, abuf);
      G.set32(chunk + C_ALEN, out.length);
      G.set32(chunk + C_VOLUME, MIX_MAX_VOLUME);
      return chunk;
    },
    Mix_FreeChunk: (chunk) => {
      if (!chunk) return;
      for (const ch of channels()) if (ch.chunk === chunk) { halt(ch); ch.chunk = 0; }
      if (G.gets32(chunk + C_ALLOCATED)) M.rt.free(G.get32(chunk + C_ABUF));
      M.rt.free(chunk);
    },
    Mix_VolumeChunk: (chunk, volume) => {
      if (!chunk) return -1;
      const was = chunkVolume(chunk);
      if ((volume | 0) >= 0) G.set8(chunk + C_VOLUME, Math.min(volume | 0, MIX_MAX_VOLUME));
      return was;
    },
    Mix_Volume: (which, volume) => {
      const all = channels();
      const one = (ch) => { const was = ch.volume; if ((volume | 0) >= 0) ch.volume = Math.min(volume | 0, MIX_MAX_VOLUME); return was; };
      if ((which | 0) === -1) return Math.trunc(all.reduce((sum, ch) => sum + one(ch), 0) / all.length);
      return all[which | 0] ? one(all[which | 0]) : 0;
    },
    Mix_PlayChannelTimed: (which, chunk, loops, ticks) => {
      if (!chunk) return -1;
      const all = channels();
      // A chunk is played in whole frames: SDL_mixer trims the length itself, here, on every play.
      const alen = G.get32(chunk + C_ALEN), whole = alen - (alen % frameBytes());
      if (whole !== alen) G.set32(chunk + C_ALEN, whole);
      if (!whole) { setError('Tried to play a chunk with a bad frame'); return -1; }
      which |= 0;
      if (which === -1) {
        // The first free channel past the reserved ones (Mix_ReserveChannels), as mix_channels' loop.
        which = all.findIndex((ch, i) => i >= (state.reserved ?? 0) && ch.playing <= 0);
        if (which < 0) { setError('No free channels available'); return -1; }
      }
      if (which < 0 || which >= all.length) return -1;
      if ((ticks | 0) > 0 && !state.warnedTimed) {
        state.warnedTimed = true;
        console.warn('sdlmixer: Mix_PlayChannelTimed with a time limit plays the whole chunk in this implementation');
      }
      const ch = all[which];
      // SDL_mixer takes the start time with SDL_GetTicks -- the shim's, which pumps and reads the clock.
      if (state.mixerDevice && state.clock) { pump(); state.clock.now(); }
      // A chunk started over a playing one ends that one first, effects and all.
      if (active(ch)) done(ch);
      ch.chunk = chunk; ch.samples = G.get32(chunk + C_ABUF); ch.playing = whole;
      ch.looping = loops | 0; ch.paused = false;
      return which;
    },
    Mix_HaltChannel: (which) => {
      const all = channels();
      if ((which | 0) === -1) all.forEach(done); else if (all[which | 0]) done(all[which | 0]);
      return 0;
    },
    /* The first `num` channels are left out of Mix_PlayChannel(-1)'s choice; more than exist is all of them. */
    Mix_ReserveChannels: (num) => { num |= 0; const n = channels().length; state.reserved = num > n ? n : num; return state.reserved; },
    /* As many channels as asked: the ones dropped are halted, the new ones as Mix_OpenAudio makes them. */
    Mix_AllocateChannels: (n) => {
      const all = channels();
      n |= 0;
      if (n < 0 || n === all.length) return all.length;
      for (let i = n; i < all.length; i++) done(all[i]);
      if (n < all.length) all.length = n;
      else while (all.length < n) all.push(newChannel());
      return n;
    },
    /*
     * Stereo panning, effect_position.c: left and right volumes 0..255 kept as floats (x / 255.0f);
     * 255 and 255 at full distance is no effect at all, and unregisters it. On a mono device it is
     * a no-op that succeeds.
     */
    Mix_SetPanning: (which, left, right) => {
      const all = channels();
      which |= 0; left &= 0xff; right &= 0xff;
      if (which < 0 || which >= all.length) { setError('Invalid channel number'); return 0; }
      if (state.outChannels === 1) return 1;
      const ch = all[which];
      if (left === 255 && right === 255 && (!ch.pan || ch.pan.distanceU8 === 255)) { ch.pan = null; return 1; }
      ch.pan = { left: Math.fround(left / 255), right: Math.fround(right / 255), distance: ch.pan?.distance ?? 1, distanceU8: ch.pan?.distanceU8 ?? 255 };
      return 1;
    },
    // The function a binary links by name; C reaches the same call through the header's macro.
    Mix_PlayChannel: (which, chunk, loops) => api.Mix_PlayChannelTimed(which, chunk, loops, -1),
    /*
     * Every channel's tag is -1 here (there is no Mix_GroupChannel), so tag -1 names them all and any
     * other tag none. The fade itself is not modelled: the channels stop at once, as Mix_FadeOutMusic
     * stops the music. The count is of the channels that were playing, which SDL_mixer returns.
     */
    Mix_FadeOutGroup: (tag) => {
      if ((tag | 0) !== -1) return 0;
      const all = channels(), n = all.filter(active).length;
      all.forEach(done);
      return n;
    },
    Mix_Playing: (which) => {
      const all = channels();
      if ((which | 0) === -1) return all.filter(active).length;
      return all[which | 0] && active(all[which | 0]) ? 1 : 0;
    },

    // ---- music: modules with libmikmod linked in (see mixMusic), else none: Mix_LoadMUS fails, the library's
    //      own answer to a format it was built without, and a program copes with it as it would there. --------
    Mix_LoadMUS: (path) => {
      if (!hasMusic()) { setError('Unrecognized music format'); return 0; }
      const mu = music(), why = () => setError(G.cstr(mod('prism_mod_error')));
      if (!mu.open) {
        if (mod('prism_mod_open', state.freq, (state.format & 0xff) === 16 ? 1 : 0, state.outChannels)) { why(); return 0; }
        mu.open = true;
      }
      const m = mod('prism_mod_load', path) >>> 0;
      if (!m) why();
      return m;
    },
    // The same answer from a stream, which SDL_mixer closes on failure when asked to free it.
    Mix_LoadMUS_RW: (rw, freesrc) => { if (rw && freesrc) M.rt.SDL_RWclose?.(rw); setError('Unrecognized music format'); return 0; },
    Mix_FreeMusic: (m) => {
      if (!m || !state.music?.open) return;
      if (state.music.playing === m >>> 0) musicHalt();
      mod('prism_mod_free', m);
    },
    Mix_PlayMusic: (m, loops) => {
      if (!hasMusic()) { state.musicPlaying = true; return 0; }
      if (!m) return -1;
      const mu = music();
      if (mu.playing) musicHalt();
      musicStart(m);
      Object.assign(mu, { playing: m >>> 0, active: 1, loops: loops | 0, fading: NO_FADING });
      return 0;
    },
    Mix_FadeInMusicPos: (m, loops, ms, position) => {
      if (position > 0) { setError('Position not implemented for music type'); return -1; }
      const r = api.Mix_PlayMusic(m, loops), mu = state.music;
      if (r === 0 && mu?.playing) {
        Object.assign(mu, { fading: FADING_IN, fadeVolume: state.musicVolume, fadeStep: 0, fadeSteps: fadeSteps(ms) });
        musicVolume(0);
      }
      return r;
    },
    Mix_PlayingMusic: () => (state.music?.playing ? (mod('prism_mod_active') ? 1 : 0) : state.musicPlaying ? 1 : 0),
    Mix_HaltMusic: () => { state.musicPlaying = false; if (state.music) musicHalt(); return 0; },
    Mix_PauseMusic: () => { if (state.music?.playing) state.music.active = 0; },
    Mix_ResumeMusic: () => { if (state.music?.playing) state.music.active = 1; },
    Mix_PausedMusic: () => (state.music && !state.music.active ? 1 : 0),
    Mix_FadeOutMusic: (ms) => {
      state.musicPlaying = false;
      const mu = state.music;
      if (!mu) return 1;
      if (!mu.playing || mu.fading !== NO_FADING || state.musicVolume <= 0) return 0;
      Object.assign(mu, { fading: FADING_OUT, fadeVolume: state.musicVolume, fadeStep: 0, fadeSteps: fadeSteps(ms) });
      return 1;
    },
    // Called when a piece ends by itself, its loops done.
    Mix_HookMusicFinished: (fn) => { state.musicFinished = fn >>> 0; },
    Mix_VolumeMusic: (v) => {
      const was = state.musicVolume;
      if ((v | 0) >= 0) musicVolume(v | 0);
      return was;
    },
    Mix_SetMusicCMD: () => 0,
    Mix_SetSynchroValue: () => -1, Mix_GetSynchroValue: () => -1,      // "no longer supported" in music.c
  };
  return api;
}

/** Pull the recorded mixing callback, the way a host with no audio thread has to. */
export function pumpMixer(M, state, buffer, bytes) {
  if (!state.postMix) return 0;
  M.icall(state.postMix, [state.postMixArg, buffer, bytes]);
  return bytes;
}

/** The fields mixerApi reads and writes, for an environment building its own state object. */
export const MIXER_STATE = {
  postMix: 0, postMixArg: 0, musicHook: 0, musicHookArg: 0, postEffects: null, audioOpen: false, musicPlaying: false, musicVolume: 128, musicFinished: 0, music: null,
  freq: 44100, format: AUDIO_S16LSB, outChannels: 2, chunkFrames: 0, mixBuf: 0, mixBytes: 0,
  mixT0: 0, buffersMixed: 0, channels: null, mixError: '', onAudio: null, onAudioOpen: null, opened: 0,
};

export function mixerBuiltins(T) {
  const V = T.VOID, I = T.INT, P = T.ptr(T.CHAR), B = T.UCHAR;
  const f = (ret, ...params) => ({ ret, params });
  return {
    Mix_OpenAudio: f(I, I, T.USHORT, I, I),
    Mix_CloseAudio: f(V),
    Mix_QuerySpec: f(I, P, P, P),
    Mix_GetError: f(P),
    Mix_SetPostMix: f(V, P, P), Mix_HookMusic: f(V, P, P), Mix_UnregisterAllEffects: f(I, I), Mix_Linked_Version: f(P),
    Mix_SetMusicPosition: f(I, T.DOUBLE), Mix_FadeInMusicPos: f(I, P, I, I, T.DOUBLE), Mix_SetSynchroValue: f(I, I), Mix_GetSynchroValue: f(I),
    Mix_RegisterEffect: f(I, I, P, P, P), Mix_QuickLoad_RAW: f(P, P, T.UINT),
    Mix_LoadWAV_RW: f(P, P, I),
    Mix_FreeChunk: f(V, P),
    Mix_VolumeChunk: f(I, P, I),
    Mix_Volume: f(I, I, I),
    Mix_PlayChannelTimed: f(I, I, P, I, I),
    Mix_HaltChannel: f(I, I), Mix_AllocateChannels: f(I, I), Mix_ReserveChannels: f(I, I), Mix_SetPanning: f(I, I, B, B),
    Mix_Playing: f(I, I),
    Mix_LoadMUS: f(P, P), Mix_LoadMUS_RW: f(P, P, I), Mix_FadeOutGroup: f(I, I, I),
    Mix_FreeMusic: f(V, P),
    Mix_PlayMusic: f(I, P, I),
    Mix_PlayingMusic: f(I), Mix_PausedMusic: f(I),
    Mix_HaltMusic: f(I), Mix_PauseMusic: f(V), Mix_ResumeMusic: f(V),
    Mix_FadeOutMusic: f(I, I),
    Mix_HookMusicFinished: f(V, P),
    Mix_VolumeMusic: f(I, I),
    Mix_SetMusicCMD: f(I, P),
  };
}
