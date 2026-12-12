// dsound-mix.js — DirectSound's mixing: the buffers that play, each with its own format, frequency, volume, pan
// and loop, summed into one signed 16-bit stereo stream. Plain arrays in and out: no COM, no guest memory, no
// clock. PRISM's dsound.js and MIRAGE's dsound.dll both draw their sound from it.
//
// THE HOST keeps the play cursor, on its clock, and asks for the frames that clock has covered. THE MIXER keeps
// where each voice has got to, with the fraction of a source frame left over, so two blocks meet without a seam.
// It reads only the source frames the block covers, once each: a program refills its ring just behind the play
// cursor, so a frame already played may have changed. What the filter needs of the past is kept in the voice,
// and the output is DELAY source frames late for it (4 ms at 11025 Hz).
//
// Volume and pan are hundredths of a decibel of attenuation: a gain of 10^(v/2000), the pan on one side only,
// DSBVOLUME_MIN silent. Wine computes 2^(v/600), 0.2 % away at -20 dB. Rates are converted with a windowed
// sinc, whose cutoff follows the frequency when it is above the output's. tools/gate-dsound-mix.mjs holds the
// whole to Wine's dsound.

const DELAY = 40, HISTORY = 2 * DELAY;       // source frames; the widest filter is HISTORY long
const PHASES = 128, LOBES = 8;
const VOLUME_MIN = -10000;

/** Filter tables by cutoff, in quarter octaves below the source's Nyquist: PHASES + 1 rows of `taps` coefficients. */
const tables = [];
function table(step) {
  const q = step <= 1 ? 0 : Math.min(9, Math.ceil(4 * Math.log2(step) - 1e-9));
  if (tables[q]) return tables[q];
  const cut = 2 ** (-q / 4), half = Math.min(DELAY, Math.ceil(LOBES / cut)), taps = 2 * half, c = new Float32Array((PHASES + 1) * taps);
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0;
    const row = new Float64Array(taps);
    for (let i = 0; i < taps; i++) {
      const x = i - half + 1 - p / PHASES, y = Math.PI * cut * x;                // distance from the point wanted
      const w = Math.abs(x) >= half ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * x / half) + 0.08 * Math.cos(2 * Math.PI * x / half);
      sum += row[i] = (Math.abs(y) < 1e-9 ? 1 : Math.sin(y) / y) * w;
    }
    for (let i = 0; i < taps; i++) c[p * taps + i] = row[i] / sum;               // a constant stays itself
  }
  return (tables[q] = { half, taps, c });
}

/** [left, right] gains of a volume and a pan in hundredths of a decibel. */
export function gains(volume, pan) {
  const g = (v) => (v <= VOLUME_MIN ? 0 : 10 ** (Math.min(v, 0) / 2000));
  return [g(volume - Math.max(pan, 0)), g(volume + Math.min(pan, 0))];
}

/**
 * A buffer that plays. `read(at, n)` gives n of its bytes from byte `at`, never across its end; they are used
 * before the next call. `size` is in bytes, `pos` the byte it starts from. The host may change freq, volume, pan
 * and loop between two blocks. `done` turns true once a buffer that does not loop has been heard to its end.
 */
export function makeVoice({ read, size, channels, bits, freq, volume = 0, pan = 0, loop = false, pos = 0 }) {
  const align = channels * bits / 8;
  return { read, frames: Math.floor(size / align), align, channels, bits, freq, volume, pan, loop,
    at: Math.floor(pos / align), frac: 1, tail: 0, done: false, past: new Float32Array(2 * HISTORY) };
}

/** Moves a voice to byte `pos` (SetCurrentPosition); what was heard before stays in the filter, so it does not click. */
export function seekVoice(v, pos) { v.at = Math.floor(pos / v.align); v.tail = 0; v.done = false; }

/** The next `n` source frames into `out` from frame `o`, as left and right floats in 16-bit units: silence past the end. */
function take(v, n, out, o) {
  while (n > 0) {
    if (v.at >= v.frames) {
      if (!v.loop || !v.frames) {
        out.fill(0, 2 * o, 2 * (o + n));
        v.tail += n;
        if (v.tail >= DELAY) v.done = true;
        return;
      }
      v.at %= v.frames;
    }
    const k = Math.min(n, v.frames - v.at), b = v.read(v.at * v.align, k * v.align);
    let d = 2 * o;
    if (v.bits === 16) {
      const right = v.channels === 2 ? 2 : 0;
      for (let i = 0, s = 0; i < k; i++, s += v.align, d += 2) {
        out[d] = (b[s] | (b[s + 1] << 8)) << 16 >> 16;
        out[d + 1] = (b[s + right] | (b[s + right + 1] << 8)) << 16 >> 16;
      }
    } else {
      const right = v.channels === 2 ? 1 : 0;
      for (let i = 0, s = 0; i < k; i++, s += v.align, d += 2) { out[d] = (b[s] - 128) << 8; out[d + 1] = (b[s + right] - 128) << 8; }
    }
    v.at += k; o += k; n -= k;
  }
}

/** A mixer to `rate` frames a second. */
export function createMixer({ rate = 44100 } = {}) {
  let sum = new Float32Array(0), src = new Float32Array(0);

  function add(v, from, to) {
    const n = to - from, step = v.freq / rate, [gl, gr] = gains(v.volume, v.pan);
    // v.frac: where the next output frame is, in source frames after the last one read; below 1 it needs no new one.
    const last = v.frac + step * (n - 1), fresh = Math.floor(last), need = HISTORY + fresh;
    if (src.length < 2 * need) src = new Float32Array(2 * need + 1024);
    src.set(v.past);
    if (fresh > 0) take(v, fresh, src, HISTORY);
    if (gl || gr) {
      const s = src, out = sum;
      if (step === 1 && v.frac === Math.floor(v.frac)) {
        let i = 2 * (HISTORY - 1 + v.frac - DELAY);
        for (let o = 2 * from; o < 2 * to; o += 2, i += 2) { out[o] += s[i] * gl; out[o + 1] += s[i + 1] * gr; }
      } else {
        const { half, taps, c } = table(step), base = HISTORY - DELAY - half;
        for (let k = 0, o = 2 * from; k < n; k++, o += 2) {
          const at = v.frac + step * k, whole = Math.floor(at), ph = (at - whole) * PHASES, p = Math.floor(ph), f = ph - p;
          let l = 0, r = 0, a = p * taps, i = 2 * (base + whole);
          for (let t = 0; t < taps; t++, a++, i += 2) {
            const h = c[a] + (c[a + taps] - c[a]) * f;
            l += s[i] * h; r += s[i + 1] * h;
          }
          out[o] += l * gl; out[o + 1] += r * gr;
        }
      }
    }
    v.past.set(src.subarray(2 * fresh, 2 * need));
    v.frac = last + step - fresh;
  }

  return {
    rate,
    /**
     * `n` frames of every voice, interleaved left and right. A voice may be heard in part of the block only:
     * `from` and `to`, output frames, for one played or stopped inside it. `out`: an Int16Array to fill.
     */
    mix(voices, n, out = new Int16Array(2 * n)) {
      if (sum.length < 2 * n) sum = new Float32Array(2 * n);
      sum.fill(0, 0, 2 * n);
      for (const v of voices) {
        const from = Math.max(0, v.from ?? 0), to = Math.min(n, v.to ?? n);
        if (!v.done && to > from && v.freq > 0) add(v, from, to);
      }
      for (let i = 0; i < 2 * n; i++) { const x = Math.round(sum[i]); out[i] = x > 32767 ? 32767 : x < -32768 ? -32768 : x; }
      return out;
    },
  };
}
