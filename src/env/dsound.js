// dsound.js — the host side of src/env/dsound.c: the sound. dsound.c is DirectSound in C (the COM objects, the bytes
// of the buffers, the play cursors, on timeGetTime); it says here what plays, from where and how loud, and the
// mixer (src/env/dsound-mix.js, MIRAGE's too) makes one stream of it, on the same clock.
//
// WHEN. There is no audio thread: the frames the clock has covered are mixed at each call into DirectSound that
// changes or asks something, and at the safepoints once something plays. A program writes ahead of the play cursor,
// so what has been passed is final.
//
// With nobody listening (no onAudio: a gate, a tool) nothing is mixed, and DirectSound is the silent device that keeps
// its cursors moving.
//
//   installDsound(M, { onAudio })     onAudio(samples, frames, rate): an Int16Array, left and right, reused by the next call
//   installDsound(M, { publish })     the page's ring (src/env/webhost.js): { ctrl, audio }
import { createMixer, makeVoice, seekVoice } from './dsound-mix.js';
import { guestOf } from '../runtime/guest.js';
import { guestMicros } from '../runtime/runtime.js';
import { SLOT } from './webhost.js';

const BLOCK = 1024;           // frames mixed at a time
const EDGES = 20000;          // back edges between two looks at the clock while something plays, as SDL's

/** Sound into the page's ring. What it has no room for is dropped: waiting for it would stall the program. */
function ring({ ctrl, audio }) {
  const mask = audio.length - 1;
  let written = 0;
  return (samples, frames, rate) => {
    if (!written) { Atomics.store(ctrl, SLOT.AUDIO_CHANNELS, 2); Atomics.store(ctrl, SLOT.AUDIO_RATE, rate); }
    if (audio.length - 2 * (written - Atomics.load(ctrl, SLOT.AUDIO_READ)) < 2 * frames) return;
    for (let i = 0; i < 2 * frames; i++) audio[(2 * written + i) & mask] = samples[i];
    Atomics.store(ctrl, SLOT.AUDIO_WRITE, written += frames);
  };
}

export function installDsound(M, { publish = null, onAudio = publish && ring(publish), rate = 44100 } = {}) {
  const G = guestOf(M), mixer = createMixer({ rate }), block = new Int16Array(2 * BLOCK);
  const state = { playing: new Map(), voices: [], onAudio, rate, frames: 0 };
  // timeGetTime() as dsound.c last gave it, guestMicros() then, and the moment the first sound began.
  let ms = 0, us = 0, start = -1;

  const mixTo = (now) => {
    const due = Math.floor((now - start) * rate / 1000);
    while (state.frames < due) {
      const n = Math.min(BLOCK, due - state.frames);
      state.onAudio(mixer.mix(state.voices, n, block), n, rate);
      state.frames += n;
    }
    if (state.voices.some((v) => v.done)) state.voices = state.voices.filter((v) => !v.done);
  };
  const pump = () => { if (start >= 0) mixTo(ms + Math.max(0, guestMicros(M) - us) / 1000); };
  const at = (now) => {
    ms = now >>> 0; us = guestMicros(M);
    if (start >= 0) mixTo(ms);
  };
  const drop = (id) => { const v = state.playing.get(id); if (v) { state.playing.delete(id); state.voices = state.voices.filter((x) => x !== v); } };

  Object.assign(M.rt, {
    /** The clock has got to `now`: called before anything that changes what is heard. */
    prism_ds_clock: (now) => { if (state.onAudio) at(now); },
    /** Buffer `id` starts from byte `pos`; layout: channels, and the bits of a sample above bit 8. */
    prism_ds_play: (id, bits, size, layout, pos, loop) => {
      if (!state.onAudio) return;
      if (start < 0) { start = ms; if (M.spBudget > EDGES) M.spBudget = EDGES; }
      const v = makeVoice({ read: (from, n) => G.view(bits + from, n) ?? G.copyIn(bits + from, n), size, channels: layout & 0xff, bits: layout >> 8, freq: 0, pos, loop: !!loop });
      state.playing.set(id, v); state.voices.push(v);
    },
    prism_ds_level: (id, freq, volume, pan, loop) => { const v = state.playing.get(id); if (v) { v.freq = freq; v.volume = volume; v.pan = pan; v.loop = !!loop; } },
    prism_ds_seek: (id, pos) => { const v = state.playing.get(id); if (v) seekVoice(v, pos); },
    prism_ds_stop: (id) => drop(id),
  });

  const sp = M.sp_;
  M.sp_ = (...a) => {
    sp(...a);
    if (start < 0) return;
    pump();
    if (M.spBudget > EDGES) M.spBudget = EDGES;
  };
  M.dsound = { state, pump };
  return M.dsound;
}

export function dsoundBuiltins(T) {
  const I = T.INT, U = T.UINT, V = T.VOID, P = T.ptr(T.VOID), f = (ret, ...params) => ({ ret, params });
  return { prism_ds_clock: f(V, U), prism_ds_play: f(V, P, P, I, I, I, I), prism_ds_level: f(V, P, I, I, I, I), prism_ds_seek: f(V, P, I), prism_ds_stop: f(V, P) };
}
