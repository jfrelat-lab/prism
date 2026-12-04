// sdl12-audiocvt.js — SDL 1.2's audio format conversion: SDL_BuildAudioCVT and SDL_ConvertAudio.
//
// Transcribed from SDL 1.2.15's src/audio/SDL_audiocvt.c, the filters a mono or stereo stream
// meets: endianness, sign, 8 <-> 16 bits, mono <-> stereo, and the rate halved or doubled. Two
// things about that file decide what a converted sound is, and neither is guessable:
//   - the rate changes ONLY by powers of two. 11025 -> 44100 is two doublings, each sample written
//     twice (no interpolation); 11025 -> 48000 is the same two doublings and nothing else, since the
//     slow filter that would finish the job is compiled out (#if 1 ... "punt") -- the sound plays
//     at 44100 against a 48000 device, slightly fast, exactly as with the real library;
//   - the 8 -> 16 bit filter puts the byte in the HIGH half and zero in the low one.
// Surround (4 or 6 channels) is refused rather than half done: no program here asks for it.
//
// SDL_AudioCVT's filters[] are function pointers in C. Here they hold small non-zero numbers that
// name the filters below; a program that called one itself would fail, and none does.

/* SDL_AudioCVT on i386 (tools/gate-sdl12abi.mjs measures these): the doubles are 4-aligned there. */
const CVT_NEEDED = 0, CVT_SRC_FORMAT = 4, CVT_DST_FORMAT = 6, CVT_RATE_INCR = 8, CVT_BUF = 16, CVT_LEN = 20,
      CVT_LEN_CVT = 24, CVT_LEN_MULT = 28, CVT_LEN_RATIO = 32, CVT_FILTERS = 40, CVT_FILTER_INDEX = 80;
const AUDIO_U8 = 0x0008, AUDIO_U16LSB = 0x0010, AUDIO_U16MSB = 0x1010;

/*
 * Each filter, over the buffer `buf` (its first `len` bytes, room for what it grows to), returns the
 * new length and the format it leaves -- what the C filters keep in cvt->len_cvt and pass on.
 */
export const FILTERS = [
  null,
  // 1: SDL_ConvertEndian
  (u8, buf, len, format) => {
    for (let i = len >> 1, p = buf; i; --i, p += 2) { const t = u8[p]; u8[p] = u8[p + 1]; u8[p + 1] = t; }
    return [len, format ^ 0x1000];
  },
  // 2: SDL_ConvertSign
  (u8, buf, len, format) => {
    if ((format & 0xff) === 16) {
      let p = buf + ((format & 0x1000) !== 0x1000 ? 1 : 0);
      for (let i = len >> 1; i; --i, p += 2) u8[p] ^= 0x80;
    } else for (let i = 0; i < len; i++) u8[buf + i] ^= 0x80;
    return [len, format ^ 0x8000];
  },
  // 3: SDL_Convert16LSB -- the byte becomes the high half, from the end backwards
  (u8, buf, len, format) => {
    for (let i = len, src = buf + len, dst = buf + len * 2; i; --i) { src -= 1; dst -= 2; u8[dst + 1] = u8[src]; u8[dst] = 0; }
    return [len * 2, (format & ~0x0008) | AUDIO_U16LSB];
  },
  // 4: SDL_Convert16MSB
  (u8, buf, len, format) => {
    for (let i = len, src = buf + len, dst = buf + len * 2; i; --i) { src -= 1; dst -= 2; u8[dst] = u8[src]; u8[dst + 1] = 0; }
    return [len * 2, (format & ~0x0008) | AUDIO_U16MSB];
  },
  // 5: SDL_Convert8 -- the high byte of each sample
  (u8, buf, len, format) => {
    let src = buf + ((format & 0x1000) !== 0x1000 ? 1 : 0), dst = buf;
    for (let i = len >> 1; i; --i, src += 2) u8[dst++] = u8[src];
    return [len >> 1, (format & ~0x9010) | AUDIO_U8];
  },
  // 6: SDL_ConvertStereo -- each sample twice, from the end backwards
  (u8, buf, len, format) => {
    if ((format & 0xff) === 16) {
      for (let i = len >> 1, src = buf + len, dst = buf + len * 2; i; --i) {
        dst -= 4; src -= 2;
        u8[dst] = u8[src]; u8[dst + 1] = u8[src + 1]; u8[dst + 2] = u8[src]; u8[dst + 3] = u8[src + 1];
      }
    } else {
      for (let i = len, src = buf + len, dst = buf + len * 2; i; --i) { dst -= 2; src -= 1; u8[dst] = u8[src]; u8[dst + 1] = u8[src]; }
    }
    return [len * 2, format];
  },
  // 7: SDL_ConvertMono -- the two channels' sum over 2, C's division (toward zero), and the cast
  //    back to the sample's width wraps rather than clamps: the switch is on format & 0x8018
  (u8, buf, len, format) => {
    let src = buf, dst = buf;
    const big = (format & 0x1000) === 0x1000;
    const s8 = (b) => (b << 24) >> 24, s16 = (w) => (w << 16) >> 16;
    switch (format & 0x8018) {
      case 0x0008:   // AUDIO_U8
        for (let i = len >> 1; i; --i, src += 2) u8[dst++] = Math.trunc((u8[src] + u8[src + 1]) / 2) & 0xff;
        break;
      case 0x8008:   // AUDIO_S8
        for (let i = len >> 1; i; --i, src += 2) u8[dst++] = Math.trunc((s8(u8[src]) + s8(u8[src + 1])) / 2) & 0xff;
        break;
      case 0x0010: case 0x8010: {   // AUDIO_U16, AUDIO_S16, either byte order
        const signed = (format & 0x8000) !== 0;
        const word = (p) => { const w = big ? (u8[p] << 8) | u8[p + 1] : (u8[p + 1] << 8) | u8[p]; return signed ? s16(w) : w; };
        for (let i = len >> 2; i; --i, src += 4, dst += 2) {
          const sample = Math.trunc((word(src) + word(src + 2)) / 2);
          if (big) { u8[dst + 1] = sample & 0xff; u8[dst] = (sample >> 8) & 0xff; }
          else { u8[dst] = sample & 0xff; u8[dst + 1] = (sample >> 8) & 0xff; }
        }
        break;
      }
    }
    return [len >> 1, format];
  },
  // 8: SDL_RateMUL2 (mono), 9: SDL_RateMUL2_c2 (stereo) -- each frame twice, from the end backwards
  (u8, buf, len, format) => mul2(u8, buf, len, (format & 0xff) >> 3, format),
  (u8, buf, len, format) => mul2(u8, buf, len, ((format & 0xff) >> 3) * 2, format),
  // 10: SDL_RateDIV2 (mono), 11: SDL_RateDIV2_c2 (stereo) -- every other frame
  (u8, buf, len, format) => div2(u8, buf, len, (format & 0xff) >> 3, format),
  (u8, buf, len, format) => div2(u8, buf, len, ((format & 0xff) >> 3) * 2, format),
];
function mul2(u8, buf, len, frame, format) {
  for (let i = Math.floor(len / frame), src = buf + len, dst = buf + len * 2; i; --i) {
    src -= frame; dst -= 2 * frame;
    for (let k = 0; k < frame; k++) { u8[dst + k] = u8[src + k]; u8[dst + frame + k] = u8[src + k]; }
  }
  return [len * 2, format];
}
function div2(u8, buf, len, frame, format) {
  for (let i = Math.floor(len / (2 * frame)), src = buf, dst = buf; i; --i, src += 2 * frame, dst += frame) {
    for (let k = 0; k < frame; k++) u8[dst + k] = u8[src + k];
  }
  return [len >> 1, format];
}
const ENDIAN = 1, SIGN = 2, TO16LSB = 3, TO16MSB = 4, TO8 = 5, STEREO = 6, MONO = 7, MUL2 = 8, MUL2_C2 = 9, DIV2 = 10, DIV2_C2 = 11;

export function audioCvtApi(M, setError) {
  const dv = () => M.mod.dv;
  return {
    SDL_BuildAudioCVT: (cvt, srcFormat, srcChannels, srcRate, dstFormat, dstChannels, dstRate) => {
      const d = dv();
      srcFormat &= 0xffff; dstFormat &= 0xffff; srcChannels &= 0xff; dstChannels &= 0xff; srcRate |= 0; dstRate |= 0;
      const filters = [];
      let lenMult = 1, lenRatio = 1.0;
      d.setInt32(cvt + CVT_NEEDED, 0, true);
      d.setInt32(cvt + CVT_FILTER_INDEX, 0, true);
      d.setUint32(cvt + CVT_FILTERS, 0, true);
      d.setInt32(cvt + CVT_LEN_MULT, 1, true);
      d.setFloat64(cvt + CVT_LEN_RATIO, 1.0, true);
      if (srcChannels > 2 || dstChannels > 2) { setError('SDL_BuildAudioCVT: surround conversion is not implemented here'); return -1; }

      if ((srcFormat & 0x1000) !== (dstFormat & 0x1000) && (srcFormat & 0xff) === 16 && (dstFormat & 0xff) === 16) filters.push(ENDIAN);
      if ((srcFormat & 0x8000) !== (dstFormat & 0x8000)) filters.push(SIGN);
      if ((srcFormat & 0xff) !== (dstFormat & 0xff)) {
        switch (dstFormat & 0x10ff) {
          case AUDIO_U8: filters.push(TO8); lenRatio /= 2; break;
          case AUDIO_U16LSB: filters.push(TO16LSB); lenMult *= 2; lenRatio *= 2; break;
          case AUDIO_U16MSB: filters.push(TO16MSB); lenMult *= 2; lenRatio *= 2; break;
        }
      }
      if (srcChannels !== dstChannels) {
        if (srcChannels === 1 && dstChannels > 1) { filters.push(STEREO); lenMult *= 2; srcChannels = 2; lenRatio *= 2; }
        while (srcChannels * 2 <= dstChannels) { filters.push(STEREO); lenMult *= 2; srcChannels *= 2; lenRatio *= 2; }
        while (srcChannels % 2 === 0 && srcChannels / 2 >= dstChannels) { filters.push(MONO); srcChannels /= 2; lenRatio /= 2; }
      }
      d.setFloat64(cvt + CVT_RATE_INCR, 0.0, true);
      if (Math.trunc(srcRate / 100) !== Math.trunc(dstRate / 100)) {
        let hi, lo, step, mult, ratio;
        if (srcRate > dstRate) { hi = srcRate; lo = dstRate; step = srcChannels === 1 ? DIV2 : DIV2_C2; mult = 1; ratio = 0.5; }
        else { hi = dstRate; lo = srcRate; step = srcChannels === 1 ? MUL2 : MUL2_C2; mult = 2; ratio = 2.0; }
        // Unsigned in C (Uint32 hi_rate, lo_rate): a negative rate is a huge one there.
        hi >>>= 0; lo >>>= 0;
        while (Math.trunc(((lo * 2) >>> 0) / 100) <= Math.trunc(hi / 100)) { filters.push(step); lenMult *= mult; lo = (lo * 2) >>> 0; lenRatio *= ratio; }
        // The slow filter that would finish an inexact ratio is compiled out of 1.2.15 ("punt").
      }
      if (filters.length > 9) { setError('SDL_BuildAudioCVT: too many filters'); return -1; }
      d.setInt32(cvt + CVT_LEN_MULT, lenMult, true);
      d.setFloat64(cvt + CVT_LEN_RATIO, lenRatio, true);
      d.setInt32(cvt + CVT_FILTER_INDEX, filters.length, true);
      for (let i = 0; i < filters.length; i++) d.setUint32(cvt + CVT_FILTERS + 4 * i, filters[i], true);
      d.setUint32(cvt + CVT_FILTERS + 4 * filters.length, 0, true);
      if (filters.length) {
        d.setInt32(cvt + CVT_NEEDED, 1, true);
        d.setUint16(cvt + CVT_SRC_FORMAT, srcFormat, true);
        d.setUint16(cvt + CVT_DST_FORMAT, dstFormat, true);
        d.setInt32(cvt + CVT_LEN, 0, true);
        d.setUint32(cvt + CVT_BUF, 0, true);
        return 1;
      }
      return 0;
    },
    SDL_ConvertAudio: (cvt) => {
      const d = dv(), buf = d.getUint32(cvt + CVT_BUF, true);
      if (!buf) { setError('No buffer allocated for conversion'); return -1; }
      let len = d.getInt32(cvt + CVT_LEN, true);
      d.setInt32(cvt + CVT_LEN_CVT, len, true);
      if (!d.getUint32(cvt + CVT_FILTERS, true)) return 0;
      let format = d.getUint16(cvt + CVT_SRC_FORMAT, true), i = 0;
      for (let id; i < 10 && (id = d.getUint32(cvt + CVT_FILTERS + 4 * i, true)); i++) {
        const filter = FILTERS[id];
        if (!filter) { setError('SDL_ConvertAudio: a filter this implementation did not build'); return -1; }
        [len, format] = filter(M.u8, buf, len, format);
      }
      d.setInt32(cvt + CVT_LEN_CVT, len, true);
      d.setInt32(cvt + CVT_FILTER_INDEX, i, true);
      return 0;
    },
  };
}
