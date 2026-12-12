// gate-dsound.mjs — src/env/dsound.c, DirectSound 8's objects, as a C++ program calls them (.kkrieger's _start.cpp
// does, through dsound.h's virtual methods). The rules are the SDK's, and the same program run by Wine's dsound agrees
// (`--wine` runs it in the oracle container), but for one: Wine gives a 3D listener from a primary buffer made
// without DSBCAPS_CTRL3D, where the SDK asks for the flag. What is heard is tools/gate-dsound-mix.mjs's.
// Each rule below has the mutation of dsound.c that must turn it red (run first) where one is listed:
//   - a 3D listener only from a primary buffer created with DSBCAPS_CTRL3D, a 3D buffer only from a CTRL3D buffer, mono;
//   - Lock wraps at the end of the buffer into a second part, DSBLOCK_ENTIREBUFFER takes the whole from the offset given;
//   - a duplicated buffer shares the bytes and keeps a cursor of its own;
//   - the play cursor stands still while stopped and advances with the clock at the frequency set, wrapping when
//     looping; Stop keeps it where it had got to, the end of a buffer that does not loop takes it back to 0;
//   - volume, pan and frequency need their DSBCAPS_CTRL flag and have a range.
//
//   node tools/gate-dsound.mjs [--wine]
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { installDsound, dsoundBuiltins } from '../src/env/dsound.js';
import * as T from '../src/sema/types.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PROGRAM = `
#include <windows.h>
#include <dsound.h>
#include <stdio.h>
extern "C" int WINAPI WinMain(HINSTANCE, HINSTANCE, LPSTR, int)
{
  IDirectSound8 *ds = 0; IDirectSoundBuffer *prim = 0, *prim2 = 0, *sb = 0, *dup = 0, *b3 = 0; IDirectSound3DListener *l = 0;
  IDirectSound3DBuffer *x3 = 0; setvbuf(stdout, 0, _IONBF, 0); DSBUFFERDESC d; WAVEFORMATEX f; void *p1, *p2; DWORD n1, n2, a, b, s; unsigned char *q;
  printf("create %d\\n", DirectSoundCreate8(0, &ds, 0) == DS_OK);
  memset(&d, 0, sizeof d); d.dwSize = sizeof d; d.dwFlags = DSBCAPS_PRIMARYBUFFER;
  ds->CreateSoundBuffer(&d, &prim, 0);
  printf("listener-plain %d\\n", prim->QueryInterface(IID_IDirectSound3DListener, (void **)&l) == E_NOINTERFACE);
  d.dwFlags = DSBCAPS_PRIMARYBUFFER | DSBCAPS_CTRL3D; ds->CreateSoundBuffer(&d, &prim2, 0);
  printf("listener-3d %d\\n", prim2->QueryInterface(IID_IDirectSound3DListener, (void **)&l) == DS_OK && l && l->CommitDeferredSettings() == DS_OK);
  memset(&f, 0, sizeof f); f.wFormatTag = WAVE_FORMAT_PCM; f.nChannels = 2; f.nSamplesPerSec = 1000; f.nBlockAlign = 4; f.nAvgBytesPerSec = 4000; f.wBitsPerSample = 16;
  d.dwFlags = DSBCAPS_GETCURRENTPOSITION2; d.dwBufferBytes = 4000; d.lpwfxFormat = &f;
  ds->CreateSoundBuffer(&d, &sb, 0);
  printf("buffer3d-plain %d\\n", sb->QueryInterface(IID_IDirectSound3DBuffer, (void **)&x3) == E_NOINTERFACE);
  d.dwFlags = DSBCAPS_CTRL3D; d.dwBufferBytes = 400; printf("buffer3d-mono-only %d\\n", ds->CreateSoundBuffer(&d, &b3, 0) == DSERR_INVALIDPARAM);
  f.nChannels = 1; f.nBlockAlign = 2; f.nAvgBytesPerSec = 2000; ds->CreateSoundBuffer(&d, &b3, 0); f.nChannels = 2; f.nBlockAlign = 4; f.nAvgBytesPerSec = 4000;
  printf("buffer3d-3d %d\\n", b3->QueryInterface(IID_IDirectSound3DBuffer, (void **)&x3) == DS_OK && x3);
  sb->Lock(3900, 300, &p1, &n1, &p2, &n2, 0);
  printf("lock-wrap %d\\n", n1 == 100 && n2 == 200 && p2 && (unsigned char *)p1 - (unsigned char *)p2 == 3900);
  sb->Lock(123, 0, &p1, &n1, &p2, &n2, DSBLOCK_ENTIREBUFFER);
  q = (unsigned char *)p1; q[7] = 42; sb->Unlock(p1, n1, p2, n2);
  printf("lock-entire %d\\n", n1 == 3877 && n2 == 123);      /* the length is ignored, not the offset */
  ds->DuplicateSoundBuffer(sb, &dup);
  dup->Lock(0, 0, &p1, &n1, &p2, &n2, DSBLOCK_ENTIREBUFFER);
  printf("duplicate-shares %d\\n", ((unsigned char *)p1)[130] == 42);
  sb->GetCurrentPosition(&a, 0); Sleep(30); sb->GetCurrentPosition(&b, 0);
  printf("stopped-still %d\\n", a == b);
  sb->Play(0, 0, DSBPLAY_LOOPING); a = timeGetTime(); while (timeGetTime() - a < 60) ; sb->GetCurrentPosition(&b, 0); sb->GetStatus(&s);
  printf("playing-advances %d\\n", b > 0 && b < 4000 && (s & DSBSTATUS_PLAYING) && (s & DSBSTATUS_LOOPING));
  dup->GetCurrentPosition(&a, 0);
  printf("duplicate-own-cursor %d\\n", a == 0);
  sb->GetCurrentPosition(&n1, 0); sb->Stop(); sb->GetCurrentPosition(&a, 0); Sleep(30); sb->GetCurrentPosition(&b, 0); sb->GetStatus(&s);
  printf("stop-holds %d\\n", a == b && a >= n1 && !(s & DSBSTATUS_PLAYING));
  /* levels: each needs its DSBCAPS_CTRL flag, and has a range */
  IDirectSoundBuffer *c = 0; LONG v; DWORD t0, w0;
  d.dwFlags = DSBCAPS_GETCURRENTPOSITION2; d.dwBufferBytes = 4000; b3 = 0; ds->CreateSoundBuffer(&d, &b3, 0);
  printf("volume-needs-flag %d\\n", b3->SetVolume(-100) == DSERR_CONTROLUNAVAIL && b3->SetPan(1) == DSERR_CONTROLUNAVAIL && b3->SetFrequency(2000) == DSERR_CONTROLUNAVAIL);
  d.dwFlags |= DSBCAPS_CTRLVOLUME | DSBCAPS_CTRLPAN | DSBCAPS_CTRLFREQUENCY; ds->CreateSoundBuffer(&d, &c, 0);
  printf("volume-range %d\\n", c->SetVolume(1) == DSERR_INVALIDPARAM && c->SetVolume(-10001) == DSERR_INVALIDPARAM && c->SetVolume(-10000) == DS_OK && c->GetVolume(&v) == DS_OK && v == -10000);
  printf("pan-range %d\\n", c->SetPan(10001) == DSERR_INVALIDPARAM && c->SetPan(-10001) == DSERR_INVALIDPARAM && c->SetPan(-500) == DS_OK && c->GetPan(&v) == DS_OK && v == -500);
  printf("frequency-range %d\\n", c->SetFrequency(99) == DSERR_INVALIDPARAM && c->SetFrequency(200001) == DSERR_INVALIDPARAM && c->SetFrequency(2000) == DS_OK && c->GetFrequency(&s) == DS_OK && s == 2000);
  printf("frequency-original %d\\n", c->SetFrequency(DSBFREQUENCY_ORIGINAL) == DS_OK && c->GetFrequency(&s) == DS_OK && s == 1000);
  /* the cursor runs at the frequency set: twice the rate, 8 bytes a millisecond */
  c->SetFrequency(2000); c->Play(0, 0, DSBPLAY_LOOPING); for (t0 = timeGetTime(), a = 0; a == 0 && timeGetTime() - t0 < 500; ) c->GetCurrentPosition(&a, 0); t0 = timeGetTime(); w0 = a;
  while (timeGetTime() - t0 < 200) ; c->GetCurrentPosition(&b, 0); t0 = timeGetTime() - t0; b = (b + 4000 - w0) % 4000;
  printf("frequency-cursor %d\\n", b >= 6 * t0 && b <= 10 * t0);
  /* Play on a buffer that plays goes on from where it is; a buffer that does not loop stops, back at 0 */
  c->Play(0, 0, 0); c->GetCurrentPosition(&a, 0); printf("play-again-goes-on %d\\n", a > 0);
  for (t0 = timeGetTime(); timeGetTime() - t0 < 1500; ) { c->GetStatus(&s); if (!(s & DSBSTATUS_PLAYING)) break; }
  c->GetStatus(&s); c->GetCurrentPosition(&a, 0); printf("end-stops-at-0 %d\\n", !(s & DSBSTATUS_PLAYING) && a == 0);
  printf("seek-wraps-aligned %d\\n", c->SetCurrentPosition(5002) == DS_OK && c->GetCurrentPosition(&a, 0) == DS_OK && a == 1000);
  return 0;
}
`;
const CHECKS = ['create', 'listener-plain', 'listener-3d', 'buffer3d-plain', 'buffer3d-mono-only', 'buffer3d-3d', 'lock-wrap', 'lock-entire', 'duplicate-shares',
  'stopped-still', 'playing-advances', 'duplicate-own-cursor', 'stop-holds', 'volume-needs-flag', 'volume-range', 'pan-range', 'frequency-range', 'frequency-original',
  'frequency-cursor', 'play-again-goes-on', 'end-stops-at-0', 'seek-wraps-aligned'];
// each must turn at least one check red
const MUTATIONS = [
  ['a listener from any primary', ' && (b->flags & DSBCAPS_CTRL3D)) { *out = s3d_new(b, &listener_vtbl)', ') { *out = s3d_new(b, &listener_vtbl)'],
  ['a 3D buffer from any buffer', 'if (same(riid, &IID_IDirectSound3DBuffer) && (b->flags & DSBCAPS_CTRL3D)', 'if (same(riid, &IID_IDirectSound3DBuffer)'],
  ['Lock does not wrap', 'if (p2) *p2 = n > *n1 ? b->bits : 0;', 'if (p2) *p2 = 0;'],
  ['a duplicate copies the bytes', '*b = *a;                                 /* the same bytes, a cursor of its own */',
    '*b = *a; b->bits = (unsigned char *)calloc(1, a->size + 1);'],
  ['any volume taken', 'if (v > DSBVOLUME_MAX || v < DSBVOLUME_MIN) return DSERR_INVALIDPARAM;', ''],
  ['the cursor at the format\'s rate', '* b->freq / 1000', '* b->fmt.nSamplesPerSec / 1000'],
  ['the cursor never moves', 'if (!b->playing || !b->size) return b->pos;', 'return b->pos;'],
  ['Stop forgets where it was', 'static HRESULT STDMETHODCALLTYPE sb_Stop(IDirectSoundBuffer8 *This) { SBuf *b = SB(This); fix(b);', 'static HRESULT STDMETHODCALLTYPE sb_Stop(IDirectSoundBuffer8 *This) { SBuf *b = SB(This); b->pos = 7;'],
];

const env = (n) => readFileSync(join(ROOT, 'src', 'env', n), 'utf8');
function run(dsound) {
  const units = [{ file: 'probe.cpp', source: PROGRAM }, ...['win32-app.c', 'win32.c'].map((n) => ({ file: `src/env/${n}`, source: env(n) })), { file: 'src/env/dsound.c', source: dsound }];
  const p = compileProgram(units, { resolve: builtinHeaderResolver({}), collect: true, memory: 32 << 20, extraBuiltins: dsoundBuiltins(T), cxx: { compiler: 'msvc', language: { '*.c': 'c' } } });
  if (p.failures?.length) return { error: p.failures.map((f) => `${f.fn}: ${f.message}`).join('; ') };
  installDsound(p.M);
  const out = p.run(['probe']).stdout;
  return Object.fromEntries(out.trim().split('\n').map((l) => l.split(' ')).map(([k, v]) => [k, v === '1']));
}

let bad = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}${ok || !detail ? '' : `\n        ${detail}`}`); if (!ok) bad++; };
const src = env('dsound.c');
for (const [name, a, b] of MUTATIONS) {
  if (src.split(a).length !== 2) { check(false, `mutation site for "${name}"`, 'not found exactly once in dsound.c'); continue; }
  const r = run(src.replace(a, b));
  check(!!r.error || CHECKS.some((k) => !r[k]), `red under: ${name}`, r.error ?? '');
}
const r = run(src);
if (r.error) check(false, 'dsound.c compiles', r.error);
else for (const k of CHECKS) check(!!r[k], k);
if (process.argv.includes('--wine')) {
  const { up, sh, SCRATCH } = await import('./oracle.mjs');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  up();
  const dir = join(SCRATCH, 'dsound'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'rules.cpp'), `#define INITGUID\n${PROGRAM}`);
  const w = sh("cd /work/dsound && wineg++ -m32 -O1 -o rules.exe rules.cpp -ldsound -lole32 -ldxguid -luuid -lwinmm 2>/dev/null; DISPLAY=:7 WINEDEBUG=-all WINEDLLOVERRIDES='winedbg.exe=;mscoree,mshtml=' timeout -s KILL 60 wine ./rules.exe 2>&1 | cat", { timeout: 300000 });
  const said = Object.fromEntries(w.stdout.replace(/\r/g, '').trim().split('\n').map((l) => l.split(' ')));
  for (const k of CHECKS) check(said[k] === (k === 'listener-plain' ? '0' : '1'), `Wine: ${k}`, `said ${said[k]}`);
}
if (bad) { console.log(`\n${bad} failed`); process.exit(1); }
console.log(`\nall ${CHECKS.length + MUTATIONS.length}${process.argv.includes('--wine') ? ', and Wine\'s answers,' : ''} passed`);
