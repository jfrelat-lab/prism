/*
 * mixer.c -- what SDL_mixer does with sound effects, for tools/gate-sdl-mixer.mjs.
 *
 *   mixer [rate bits channels]      the device, 22050 16 2 when not given
 *
 * Built twice: against the real SDL 1.2 and SDL_mixer 1.2 in the oracle (SDL_AUDIODRIVER=dummy, so
 * no sound card is needed), and by PRISM against src/env/sdl12.js and sdlmixer.js. It writes three
 * WAV files itself, in three formats, so that each conversion SDL makes when loading is exercised:
 *
 *   a.wav   44100 Hz, stereo, 16-bit   -> halved to the device's 22050 Hz
 *   b.wav   22050 Hz, mono,   8-bit    -> widened to 16 bits and to stereo
 *   c.wav   11025 Hz, mono,   16-bit   -> doubled in rate, and to stereo
 *
 * plays them together on three channels -- one at a chunk volume of 64, one on a channel at 96, one
 * looped once -- and CAPTURES the mixed stream with Mix_SetPostMix, the hook SDL_mixer gives a
 * program to see exactly what goes to the device. The three start under SDL_LockAudio, so they
 * start in the same buffer; the capture is trimmed of the silence before and after, and what is
 * printed is its length, a checksum of every byte, and samples from along it.
 *
 * A fourth sound is the program's own samples, given as they are (Mix_QuickLoad_RAW) on channel 3,
 * where an effect (Mix_RegisterEffect) sees each piece before it is mixed and changes it: a checksum
 * of what it saw, and its done callback when the chunk ends, are printed; what it changed is in the
 * capture. The device is also opened a second time, as Chocolate Duke3D does for its music, and
 * closed once: Mix_QuerySpec answers with the number of openings each time.
 *
 * Then what Chocolate Doom's OPL music asks of the mixer: a program's own music generator
 * (Mix_HookMusic), called before the channels are added; an effect on the whole mix
 * (MIX_CHANNEL_POST), after them and before the post-mix hook; SDL_PauseAudio(0) on a device
 * SDL_mixer has opened and already unpaused, which must leave it open and playing; and
 * Mix_UnregisterAllEffects on the post channel, which calls each effect's done callback. Everything
 * starts under SDL_LockAudio, so the first buffers captured are the same buffers on both sides.
 *
 * The waveforms are integer ramps, not sines: nothing here depends on libm. Their peaks are odd and
 * add up past 32767, so the stream has samples that only clipping explains and halvings that only
 * one rounding explains.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "SDL.h"
#include "SDL_mixer.h"

#define CAPACITY (1 << 21)
static unsigned char captured[CAPACITY];
static int capturedLen;

static void post(void *udata, Uint8 *stream, int len) {
  (void)udata;
  if (capturedLen + len <= CAPACITY) { memcpy(captured + capturedLen, stream, len); capturedLen += len; }
}

static unsigned seen = 2166136261u;
static int seenBytes, effectDone;
static void effect(int chan, void *stream, int len, void *udata) {
  Uint8 *s = (Uint8 *)stream;
  int i;
  (void)udata;
  if (chan != 3) return;
  for (i = 0; i < len; i++) { seen = (seen ^ s[i]) * 16777619u; s[i] ^= 0x10; }
  seenBytes += len;
}
static void effectEnded(int chan, void *udata) { (void)udata; effectDone += 1 + 10 * chan; }

/* The music: a ramp that counts the bytes it has written, whatever the buffer size. */
static unsigned musicBytes;
static int musicCalls;
static void music(void *udata, Uint8 *stream, int len) {
  int i;
  (void)udata;
  for (i = 0; i < len; i++, musicBytes++) stream[i] = (Uint8)((musicBytes * 7) >> 3);
  musicCalls++;
}
/* The whole mix, changed in place: every byte's low bit flipped, and a checksum of what it saw. */
static unsigned postSeen = 2166136261u;
static int postChan = 99, postDone;
static void postEffect(int chan, void *stream, int len, void *udata) {
  Uint8 *s = (Uint8 *)stream;
  int i;
  (void)udata;
  postChan = chan;
  for (i = 0; i < len; i++) { postSeen = (postSeen ^ s[i]) * 16777619u; s[i] ^= 1; }
}
static void postEnded(int chan, void *udata) { (void)udata; postDone = 100 + chan; }

static void le32(FILE *f, unsigned v) { fputc(v & 255, f); fputc((v >> 8) & 255, f); fputc((v >> 16) & 255, f); fputc((v >> 24) & 255, f); }
static void le16(FILE *f, unsigned v) { fputc(v & 255, f); fputc((v >> 8) & 255, f); }

/* A ramp of `period` frames, peak `amp`, the right channel a quarter period behind the left. */
static void writeWav(const char *name, int rate, int channels, int bits, int frames, int period, int amp) {
  FILE *f = fopen(name, "wb");
  int bytes = frames * channels * (bits / 8), i, c;
  fwrite("RIFF", 1, 4, f); le32(f, 36 + bytes); fwrite("WAVEfmt ", 1, 8, f);
  le32(f, 16); le16(f, 1); le16(f, channels); le32(f, rate); le32(f, rate * channels * (bits / 8));
  le16(f, channels * (bits / 8)); le16(f, bits);
  fwrite("data", 1, 4, f); le32(f, bytes);
  for (i = 0; i < frames; i++) {
    for (c = 0; c < channels; c++) {
      int phase = (i + c * period / 4) % period;
      int v = (phase * 2 * amp) / period - amp;               /* -amp .. amp */
      if (v == 0) v = 1;                                      /* never silent: the trim relies on it */
      if (bits == 16) le16(f, (unsigned)v & 0xffff); else fputc((v >> 8) + 128, f);
    }
  }
  fclose(f);
}

int main(int argc, char **argv) {
  int rate = argc > 3 ? atoi(argv[1]) : 22050, bits = argc > 3 ? atoi(argv[2]) : 16, out = argc > 3 ? atoi(argv[3]) : 2;
  int frame = (bits / 8) * out, silence = bits == 8 ? 0x80 : 0;
  int freq = 0, channels = 0, i, first, last, v[4];
  Uint16 format = 0;
  Mix_Chunk *a, *b, *c, *raw;
  static Uint8 rawBytes[2000 * 4];
  unsigned sum = 2166136261u;

  if (SDL_Init(SDL_INIT_AUDIO) < 0) { printf("SDL_Init failed\n"); return 1; }
  if (Mix_OpenAudio(rate, bits == 8 ? AUDIO_U8 : AUDIO_S16LSB, out, 1024) < 0) { printf("Mix_OpenAudio failed\n"); return 1; }
  Mix_QuerySpec(&freq, &format, &channels);
  printf("device %d Hz, format %x, %d channels\n", freq, format, channels);
  v[0] = Mix_OpenAudio(rate, bits == 8 ? AUDIO_U8 : AUDIO_S16LSB, out, 512);
  v[1] = Mix_QuerySpec(&freq, &format, &channels);
  printf("opened again: %d, openings %d, device %d Hz, format %x, %d channels\n", v[0], v[1], freq, format, channels);

  writeWav("a.wav", 44100, 2, 16, 9000, 100, 21001);
  writeWav("b.wav", 22050, 1, 8, 3000, 37, 9000);
  writeWav("c.wav", 11025, 1, 16, 2500, 23, 23003);
  a = Mix_LoadWAV("a.wav"); b = Mix_LoadWAV("b.wav"); c = Mix_LoadWAV("c.wav");
  if (!a || !b || !c) { printf("Mix_LoadWAV failed\n"); return 1; }
  printf("loaded %u %u %u bytes; missing: %s\n", (unsigned)a->alen, (unsigned)b->alen, (unsigned)c->alen,
         Mix_LoadWAV("none.wav") ? "loaded?" : "null");

  /* One call per statement: the order of evaluation of arguments is not the compiler's to promise. */
  v[0] = Mix_VolumeChunk(b, 64); v[1] = Mix_Volume(2, 96); v[2] = Mix_VolumeChunk(b, -1); v[3] = Mix_Volume(2, -1);
  printf("volumes %d %d %d %d\n", v[0], v[1], v[2], v[3]);
  /* 2000 frames in the device's own format, a ramp in each channel. */
  for (i = 0; i < 2000 * out; i++) {
    int r = (i * 53) % 4001 - 2000;
    if (bits == 16) { rawBytes[2 * i] = (Uint8)(r & 255); rawBytes[2 * i + 1] = (Uint8)((r >> 8) & 255); }
    else rawBytes[i] = (Uint8)((r >> 4) + 128);
  }
  raw = Mix_QuickLoad_RAW(rawBytes, 2000 * frame);
  v[0] = Mix_RegisterEffect(99, effect, effectEnded, NULL);
  v[1] = Mix_RegisterEffect(3, NULL, effectEnded, NULL);
  v[2] = Mix_RegisterEffect(3, effect, effectEnded, NULL);
  printf("raw %u bytes; effects registered %d %d %d\n", (unsigned)raw->alen, v[0], v[1], v[2]);
  Mix_SetPostMix(post, NULL);
  SDL_LockAudio();
  v[0] = Mix_PlayChannel(0, a, 0); v[1] = Mix_PlayChannel(1, b, 1); v[2] = Mix_PlayChannel(-1, c, 0); v[3] = Mix_PlayChannel(3, raw, 0);
  SDL_UnlockAudio();
  printf("channels %d %d %d %d, playing %d\n", v[0], v[1], v[2], v[3], Mix_Playing(-1));
  for (i = 0; i < 400 && Mix_Playing(-1); i++) SDL_Delay(10);
  SDL_Delay(120);
  SDL_LockAudio();
  Mix_SetPostMix(NULL, NULL);
  SDL_UnlockAudio();
  printf("still playing %d\n", Mix_Playing(-1));
  printf("the effect saw %d bytes, checksum %08x; done %d\n", seenBytes, seen, effectDone);

  for (first = 0; first < capturedLen && captured[first] == silence; first++) {}
  first -= first % frame;                                     /* whole frames */
  for (last = capturedLen; last > first && captured[last - 1] == silence; last--) {}
  last += (frame - last % frame) % frame;
  for (i = first; i < last; i++) sum = (sum ^ captured[i]) * 16777619u;
  printf("mixed %d frames, checksum %08x\n", (last - first) / frame, sum);
  for (i = 0; i < 12; i++) {
    int at = first + ((last - first) / frame) * i / 12 * frame, c;
    printf("  frame %6d:", (at - first) / frame);
    for (c = 0; c < out; c++) {
      if (bits == 16) printf(" %6d", (short)(captured[at + 2 * c] | (captured[at + 2 * c + 1] << 8)));
      else printf(" %6d", captured[at + c]);
    }
    printf("\n");
  }

  /* The music hook, a post effect, one chunk: the first eight buffers captured. */
  SDL_LockAudio();
  capturedLen = 0;
  v[0] = Mix_RegisterEffect(MIX_CHANNEL_POST, postEffect, postEnded, NULL);
  Mix_HookMusic(music, NULL);
  v[1] = Mix_PlayChannel(0, c, 0);
  Mix_SetPostMix(post, NULL);
  SDL_UnlockAudio();
  SDL_PauseAudio(0);
  v[2] = Mix_QuerySpec(&freq, &format, &channels);
  for (i = 0; i < 400 && capturedLen < 8 * 1024 * frame; i++) SDL_Delay(10);
  SDL_LockAudio();
  Mix_SetPostMix(NULL, NULL);
  Mix_HookMusic(NULL, NULL);
  SDL_UnlockAudio();
  v[3] = Mix_UnregisterAllEffects(MIX_CHANNEL_POST);
  sum = 2166136261u;
  for (i = 0; i < 8 * 1024 * frame && i < capturedLen; i++) sum = (sum ^ captured[i]) * 16777619u;
  printf("post effect %d, unpaused: openings %d; captured %s, checksum %08x; post channel %d; unregistered %d, done %d; music called %s\n",
         v[0], v[2], capturedLen >= 8 * 1024 * frame ? "8 buffers" : "too little", sum, postChan, v[3], postDone,
         musicCalls >= 8 ? "for each" : "too seldom");
  printf("  first bytes:");
  for (i = 0; i < 12; i++) printf(" %d", captured[i]);
  printf("\n");

  Mix_HaltChannel(-1);
  Mix_FreeChunk(a); Mix_FreeChunk(b); Mix_FreeChunk(c); Mix_FreeChunk(raw);
  Mix_CloseAudio();
  printf("closed once: openings %d\n", Mix_QuerySpec(&freq, &format, &channels));
  Mix_CloseAudio();
  printf("closed twice: openings %d\n", Mix_QuerySpec(&freq, &format, &channels));
  SDL_Quit();
  return 0;
}
