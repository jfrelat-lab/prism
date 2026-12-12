/*
 * dsoundcap.cpp -- plays buffers through DirectSound and leaves after a while: the program of
 * tools/gate-dsound-mix.mjs, run by Wine (its ALSA driver writing to a file) and compiled by PRISM.
 *
 *   dsoundcap <ms> <buffer>...     a buffer: bits,channels,rate,volume,pan,frequency,loop,frames,kind,value
 *   kind s: a sine of `value` Hz at half scale; d: the constant `value`. The right channel of a stereo buffer is
 *   the left one halved and turned over. frequency 0 leaves the rate.
 */
#include <windows.h>
#include <dsound.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>

int WINAPI WinMain(HINSTANCE, HINSTANCE, LPSTR line, int)
{
  static char args[1024];
  strncpy(args, line, sizeof args - 1);
  char *ms = strtok(args, " ");
  IDirectSound8 *ds = 0;
  if (DirectSoundCreate8(0, &ds, 0) != DS_OK) { printf("no device\n"); return 1; }
  ds->SetCooperativeLevel(GetDesktopWindow(), DSSCL_PRIORITY);
  for (char *spec; (spec = strtok(0, " ")) != 0; ) {
    int bits, ch, rate, vol, pan, freq, loop, frames; char kind; double v;
    if (sscanf(spec, "%d,%d,%d,%d,%d,%d,%d,%d,%c,%lf", &bits, &ch, &rate, &vol, &pan, &freq, &loop, &frames, &kind, &v) != 10) return 2;
    WAVEFORMATEX w; DSBUFFERDESC d; IDirectSoundBuffer *b = 0; void *p = 0, *p2 = 0; DWORD n1 = 0, n2 = 0;
    memset(&w, 0, sizeof w); w.wFormatTag = WAVE_FORMAT_PCM; w.nChannels = ch; w.nSamplesPerSec = rate; w.wBitsPerSample = bits; w.nBlockAlign = ch * bits / 8; w.nAvgBytesPerSec = rate * w.nBlockAlign;
    memset(&d, 0, sizeof d); d.dwSize = sizeof d; d.dwBufferBytes = frames * w.nBlockAlign; d.lpwfxFormat = &w;
    d.dwFlags = DSBCAPS_CTRLVOLUME | DSBCAPS_CTRLPAN | DSBCAPS_CTRLFREQUENCY | DSBCAPS_GLOBALFOCUS | DSBCAPS_GETCURRENTPOSITION2;
    if (ds->CreateSoundBuffer(&d, &b, 0) != DS_OK) { printf("no buffer\n"); return 1; }
    b->Lock(0, 0, &p, &n1, &p2, &n2, DSBLOCK_ENTIREBUFFER);
    for (int f = 0; f < frames; f++) for (int c = 0; c < ch; c++) {
      double x = kind == 's' ? 0.5 * sin(2 * 3.14159265358979 * v * f / rate) : v;
      if (c) x = -x / 2;
      if (bits == 16) ((short *)p)[f * ch + c] = (short)floor(x * 32767 + 0.5); else ((unsigned char *)p)[f * ch + c] = (unsigned char)floor(x * 127 + 128.5);
    }
    b->Unlock(p, n1, p2, n2);
    b->SetVolume(vol); b->SetPan(pan); if (freq) b->SetFrequency(freq);
    b->Play(0, 0, loop ? DSBPLAY_LOOPING : 0);
  }
  DWORD wait = atoi(ms), t0 = timeGetTime();
  while (timeGetTime() - t0 < wait) Sleep(1);             /* PRISM's clock moves when it is read */
  return 0;
}
