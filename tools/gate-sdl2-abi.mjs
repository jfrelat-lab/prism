// gate-sdl2-abi.mjs — SDL 2's structures where a program compiled against the real SDL 2 reads them.
//
//   node tools/gate-sdl2-abi.mjs
//
// src/env/sdl2.js and its surface, render and image parts fill SDL_Surfaces, pixel formats, palettes, display
// modes, renderer infos and events in the program's memory. MIRAGE answers x86 programs' libSDL2 with these
// files -- i386, and x86-64 binaries such as Brogue CE's Android libbrogue.so -- so the offsets are an ABI.
//
// 1. i386. A probe prints offsetof and sizeof of every entry of src/env/sdl2-layout.js's SDL2_I386; an i386 gcc
//    (the oracle container) builds it against SDL 2.30.12's own headers (Brogue CE's archive, configured as its
//    Android build is, __ANDROID__), PRISM against its own <SDL.h>. Both must equal the table.
// 2. LP64. The same probe built by an amd64 gcc (tools/oracle64, image prism-oracle64) must equal SDL2_LP64.
//    Without the image this half is SKIPPED, loudly.
// 3. WIDTHS. Each field POINTERS names is a pointer's width on both; an 8-byte LP64 field it does not name is a
//    double the table says so of -- so a pointer left out of POINTERS, which a module would then write as 4 bytes,
//    is found.
// 4. THE OPTION. sdl2.js and its parts on a guest whose layout is 'lp64', called as an x86-64 program calls them:
//    a surface, its format and palette, a texture's lock, the out-parameters, a display mode, a renderer info, an
//    audio spec and an audio conversion -- into memory full of 0xaa, so a pointer's upper half left unwritten shows.
//    Its control is the same calls on the default layout, which must fail them.
// Controls, each shown red: an i386 offset moved by 4, an LP64 offset moved by 8, a pointer left out of POINTERS, and
// for 4, each module's pointer access in turn put back to 4 bytes or to its i386 offset (a run of this gate each).
import { join, dirname } from 'node:path';
import { existsSync, mkdirSync, writeFileSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SDL2_I386, SDL2_LP64, POINTERS } from '../src/env/sdl2-layout.js';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { envHeaders } from '../src/env/registry.js';
import { up, sh, SCRATCH } from './oracle.mjs';
import { skip } from './gate-skip.mjs';
import { changing } from './mutate.mjs';
import { Module } from '../src/link/module.js';
import { makeMachine } from '../src/runtime/runtime.js';
import { makeGuest, makeScatteredGuest } from '../src/runtime/guest.js';
import { installStdio } from '../src/env/stdio.js';
import { installSDL2 } from '../src/env/sdl2.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INC = join(ROOT, 'corpus/brogue/src/android/SDL2/include');
if (!existsSync(join(INC, 'SDL.h'))) skip("SDL 2.30.12's headers (Brogue CE's source archive) are not in corpus/brogue", "fetch it as targets/brogue.json's 'fetch' says");

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(58)} ${detail}`); };

const TYPE = { surface: 'SDL_Surface', format: 'SDL_PixelFormat', palette: 'SDL_Palette', rwops: 'SDL_RWops', audioSpec: 'SDL_AudioSpec',
  audioCVT: 'SDL_AudioCVT', displayMode: 'SDL_DisplayMode', rendererInfo: 'SDL_RendererInfo', event: 'SDL_Event', key: 'SDL_KeyboardEvent',
  motion: 'SDL_MouseMotionEvent', button: 'SDL_MouseButtonEvent', text: 'SDL_TextInputEvent', rect: 'SDL_Rect' };
const DOUBLES = new Set(['audioCVT.rate_incr', 'audioCVT.len_ratio']);
const entries = (t) => Object.keys(TYPE).flatMap((s) => Object.keys(t[s]).map((f) => [s, f]));
// Every line: "<struct>.<field> <offset> <size>", or "<struct>.sizeof <size> 0".
const PROBE = `#define SDL_MAIN_HANDLED
#include <stdio.h>
#include <stddef.h>
#include "SDL.h"
#define F(s, T, f) printf(s " %d %d\\n", (int)offsetof(T, f), (int)sizeof(((T *)0)->f));
#define S(s, T) printf(s " %d 0\\n", (int)sizeof(T));
int main(void) {
${entries(SDL2_I386).map(([s, f]) => (f === 'sizeof' ? `  S("${s}.sizeof", ${TYPE[s]})` : `  F("${s}.${f}", ${TYPE[s]}, ${f})`)).join('\n')}
  return 0;
}
`;
const parse = (out) => new Map(out.trim().split('\n').filter(Boolean).map((l) => { const [k, o, n] = l.split(' '); return [k, [Number(o), Number(n)]]; }));
/** What differs from the table: "field got/want". */
const differences = (got, t) => entries(t).flatMap(([s, f]) => {
  const g = got.get(`${s}.${f}`)?.[0], w = t[s][f];
  return g === w ? [] : [`${s}.${f} ${g}/${w}`];
});
/** A pointer of the wrong width, or an 8-byte field POINTERS does not name. */
const widths = (got, t, pointers = POINTERS) => entries(t).flatMap(([s, f]) => {
  if (f === 'sizeof') return [];
  const n = got.get(`${s}.${f}`)?.[1], isPtr = pointers[s]?.includes(f);
  if (isPtr && n !== t.ptr) return [`${s}.${f} is ${n} bytes, not a pointer's ${t.ptr}`];
  if (!isPtr && n === 8 && t.ptr === 8 && !DOUBLES.has(`${s}.${f}`)) return [`${s}.${f} is 8 bytes and not in POINTERS`];
  return [];
});
const show = (d) => (d.length ? d.slice(0, 4).join(', ') + (d.length > 4 ? ` (+${d.length - 4})` : '') : '');
const fields = entries(SDL2_I386).length;

// ---- the probe, built three ways
const dir = join(SCRATCH, 'sdl2abi');
mkdirSync(dir, { recursive: true });
cpSync(INC, join(dir, 'include'), { recursive: true });
writeFileSync(join(dir, 'probe.c'), PROBE);
up();
const r32 = sh('cd /work/sdl2abi && gcc -w -D__ANDROID__ -Iinclude probe.c -o probe32 && ./probe32');
const i386 = r32.code === 0 ? parse(r32.stdout) : null;
report(!!i386, 'i386: gcc builds the probe on SDL 2.30.12', i386 ? `${i386.size} entries` : r32.stderr.slice(0, 200));

const prog = compileProgram([{ file: 'probe.c', source: PROBE.replace('"SDL.h"', '<SDL.h>') }], { resolve: builtinHeaderResolver(envHeaders(['sdl2'])), memory: 16 << 20 });
const prism = parse(prog.run(['probe']).stdout);

let lp64 = null;
if (spawnSync('docker', ['image', 'inspect', 'prism-oracle64'], { stdio: 'ignore' }).status !== 0) {
  console.log(' SKIP  LP64: no prism-oracle64 image (docker build --platform linux/amd64 -t prism-oracle64 tools/oracle64)');
} else {
  const r = spawnSync('docker', ['run', '--rm', '--platform', 'linux/amd64', '-v', `${dir}:/work`, '-w', '/work', 'prism-oracle64', 'sh', '-c',
    'gcc -w -D__ANDROID__ -Iinclude probe.c -o probe64 && ./probe64'], { encoding: 'utf8' });
  lp64 = r.status === 0 ? parse(r.stdout) : null;
  report(!!lp64, 'LP64: an amd64 gcc builds the probe on SDL 2.30.12', lp64 ? `${lp64.size} entries` : r.stderr.slice(0, 200));
}

// ---- 1. i386, 2. LP64, 3. widths
if (i386) {
  let d = differences(i386, SDL2_I386);
  report(!d.length, 'i386: SDL2_I386 is gcc\'s', d.length ? show(d) : `${fields} entries`);
  d = differences(prism, SDL2_I386);
  report(!d.length, 'i386: PRISM\'s <SDL.h> is the same', d.length ? show(d) : `${fields} entries`);
  d = widths(i386, SDL2_I386);
  report(!d.length, 'i386: every pointer field 4 bytes', show(d));
}
if (lp64) {
  let d = differences(lp64, SDL2_LP64);
  report(!d.length, 'LP64: SDL2_LP64 is amd64 gcc\'s', d.length ? show(d) : `${fields} entries`);
  d = widths(lp64, SDL2_LP64);
  report(!d.length, 'LP64: every pointer field 8 bytes, the rest named', show(d));
}

// ---- 4. the option
function lp64Host(layout, scattered = false) {
  const M = makeMachine(new Module({ memory: 8 * 1024 * 1024 }));
  M.guest = scattered ? makeScatteredGuest(M, { layout, page: 64 }) : makeGuest(M, { layout });
  installStdio(M, {});
  const sdl = installSDL2(M, { width: 64, height: 48 });
  const L = SDL2_LP64, dv = () => M.mod.dv, u32 = (a) => dv().getUint32(a, true), s32 = (a) => dv().getInt32(a, true);
  const ptr = (a) => `${u32(a)}:${u32(a + 4)}`, as = (p) => `${p}:0`;
  const junk = (n) => { const p = M.rt.malloc(n); M.u8.fill(0xaa, p, p + n); return p; };
  const fails = [];
  let checked = 0;
  const expect = (what, got, want) => { checked++; if (got !== want) fails.push(`${what} ${got} (want ${want})`); };
  M.rt.SDL_Init(0x20);
  const out = junk(16);
  M.rt.SDL_CreateWindowAndRenderer(64, 48, 0, out, out + 8);
  const win = u32(out), ren = u32(out + 8);
  expect('SDL_CreateWindowAndRenderer window', ptr(out), as(win));
  expect('SDL_CreateWindowAndRenderer renderer', ptr(out + 8), as(ren));
  // an 8-bit surface: format, pixels and the format's palette are pointers
  const sp = M.rt.SDL_CreateRGBSurface(0, 20, 10, 8, 0, 0, 0, 0), S = L.surface, F = L.format, P = L.palette;
  expect('SDL_Surface.w, h, pitch', `${s32(sp + S.w)} ${s32(sp + S.h)} ${s32(sp + S.pitch)}`, '20 10 20');
  expect('SDL_Surface.refcount', s32(sp + S.refcount), 1);
  expect('SDL_Surface.clip_rect', `${s32(sp + S.clip_rect + 8)} ${s32(sp + S.clip_rect + 12)}`, '20 10');
  const fmt = u32(sp + S.format), pix = u32(sp + S.pixels);
  expect('SDL_Surface.format, pixels upper halves', `${u32(sp + S.format + 4)} ${u32(sp + S.pixels + 4)}`, '0 0');
  expect('SDL_PixelFormat.format', u32(fmt + F.format) >>> 0, 0x13000801);
  expect('SDL_PixelFormat.BytesPerPixel', M.u8[fmt + F.BytesPerPixel], 1);
  const pal = u32(fmt + F.palette);
  expect('SDL_PixelFormat.palette upper half', u32(fmt + F.palette + 4), 0);
  expect('SDL_Palette.ncolors', s32(pal + P.ncolors), 256);
  const colors = junk(8);
  M.u8.set([10, 20, 30, 255, 40, 50, 60, 255], colors);
  M.rt.SDL_SetPaletteColors(pal, colors, 1, 2);
  const table = u32(pal + P.colors);
  expect('SDL_Palette.colors', table > 0 && u32(pal + P.colors + 4) === 0, true);
  expect('SDL_SetPaletteColors through SDL_Palette.colors', [...M.u8.subarray(table + 4, table + 12)].join(','), '10,20,30,255,40,50,60,255');
  M.u8.fill(2, pix, pix + 200);
  const rgb = junk(4);
  M.rt.SDL_GetRGB(2, fmt, rgb, rgb + 1, rgb + 2);
  expect('SDL_GetRGB of an indexed pixel', [...M.u8.subarray(rgb, rgb + 3)].join(','), '40,50,60');
  // a 32-bit copy of it: SDL_ConvertSurfaceFormat reads the source's pixels and palette by pointer
  const cp = M.rt.SDL_ConvertSurfaceFormat(sp, 0x16362004, 0);
  expect('SDL_ConvertSurfaceFormat pixel', cp ? u32(u32(cp + S.pixels)) >>> 0 : 0, 0xff28323c);
  // a texture's lock hands back an 8-byte pointer
  const tx = M.rt.SDL_CreateTexture(ren, 0x16362004, 1, 4, 4), lock = junk(12);
  M.rt.SDL_LockTexture(tx, 0, lock, lock + 8);
  expect('SDL_LockTexture pixels', `${u32(lock + 4)} ${s32(lock + 8)}`, '0 16');
  const dm = junk(L.displayMode.sizeof), D = L.displayMode;
  M.rt.SDL_GetDesktopDisplayMode(0, dm);
  expect('SDL_DisplayMode w, h, refresh', `${s32(dm + D.w)} ${s32(dm + D.h)} ${s32(dm + D.refresh_rate)}`, '1024 768 60');
  expect('SDL_DisplayMode.driverdata', ptr(dm + D.driverdata), '0:0');
  const ri = junk(L.rendererInfo.sizeof), R = L.rendererInfo;
  M.rt.SDL_GetRendererInfo(ren, ri);
  expect('SDL_RendererInfo.name upper half', u32(ri + R.name + 4), 0);
  expect('SDL_RendererInfo.num_texture_formats, formats[0]', `${u32(ri + R.num_texture_formats)} ${u32(ri + R.texture_formats) >>> 0}`, `1 ${0x16161804}`);
  // an audio spec the program filled: its callback and userdata are 8 bytes each
  const A = L.audioSpec, spec = junk(A.sizeof);
  dv().setInt32(spec + A.freq, 22050, true); dv().setUint16(spec + A.format, 0x8010, true);
  M.u8[spec + A.channels] = 2; dv().setUint16(spec + A.samples, 512, true);
  dv().setUint32(spec + A.callback, 0x1234, true); dv().setUint32(spec + A.callback + 4, 0, true);
  dv().setUint32(spec + A.userdata, 0x5678, true); dv().setUint32(spec + A.userdata + 4, 0, true);
  const obtained = junk(A.sizeof);
  M.rt.SDL_OpenAudio(spec, obtained);
  const opened = M.rt.SDL_GetAudioStatus() ? 'open' : 'closed';
  expect('SDL_OpenAudio obtained size', u32(obtained + A.size), 512 * 2 * 2);
  expect('SDL_OpenAudio obtained callback, userdata', `${ptr(obtained + A.callback)} ${ptr(obtained + A.userdata)}`, '4660:0 22136:0');
  expect('SDL_OpenAudio', opened, 'open');
  // the device asks the program's callback for a buffer: with the userdata the program gave
  const calls = [];
  M.icall = (fn, args) => { calls.push(`${fn}(${args[0]})`); };
  M.rt.SDL_PauseAudio(0);
  sdl.pumpAudio();
  expect('the audio callback and its userdata', calls.join(' '), '4660(22136)');
  const C = L.audioCVT, cvt = junk(C.sizeof);
  M.rt.SDL_BuildAudioCVT(cvt, 0x8010, 2, 22050, 0x8010, 2, 22050);
  expect('SDL_AudioCVT buf, len_mult, filter_index', `${ptr(cvt + C.buf)} ${s32(cvt + C.len_mult)} ${s32(cvt + C.filter_index)}`, '0:0 1 0');
  dv().setInt32(cvt + C.len, 100, true);
  M.rt.SDL_ConvertAudio(cvt);
  expect('SDL_ConvertAudio len_cvt', s32(cvt + C.len_cvt), 100);
  const fp = junk(16);
  M.rt.SDL_SetEventFilter(0x99, 0x77);
  M.rt.SDL_GetEventFilter(fp, fp + 8);
  expect('SDL_GetEventFilter', `${ptr(fp)} ${ptr(fp + 8)}`, '153:0 119:0');
  return { fails, checked };
}
{
  const { fails, checked } = lp64Host('lp64');
  report(!fails.length, "layout 'lp64': surfaces, palettes, textures, modes, audio, filters", fails.length ? fails[0] : `${checked} of ${checked} fields`);
  for (const f of fails.slice(1)) console.log(`       ${f}`);
  const sc = lp64Host('lp64', true);
  report(!sc.fails.length, "layout 'lp64' on a scattered guest (64-byte pages, views copied)", sc.fails.length ? sc.fails[0] : `${sc.checked} of ${sc.checked} fields`);
  const control = lp64Host('i386');
  report(control.fails.length > 0, 'control: the default layout fails the same reads', `${control.fails.length} of ${control.checked} wrong`);
}

// ---- controls: each comparison shown to fail on a table made wrong
const nudged = (t, s, f, by) => ({ ...t, [s]: { ...t[s], [f]: t[s][f] + by } });
if (i386) report(differences(i386, nudged(SDL2_I386, 'surface', 'pixels', 4)).length > 0, 'control: an i386 offset moved by 4', 'red');
if (lp64) {
  report(differences(lp64, nudged(SDL2_LP64, 'format', 'palette', 8)).length > 0, 'control: an LP64 offset moved by 8', 'red');
  const without = { ...POINTERS, surface: POINTERS.surface.filter((f) => f !== 'pixels') };
  report(widths(lp64, SDL2_LP64, without).length > 0, 'control: a pointer left out of POINTERS', 'red');
}

// ---- controls for 4: the option half of this gate, run on a module made wrong
const MODULES = [
  ['src/env/sdl2-layout.js', 'L.ptr === 8', 'L.ptr === 0', 'every pointer 4 bytes'],
  ['src/env/sdl2.js', 'setP(pixelsOut, tx.pixels)', 'G.set32(pixelsOut, tx.pixels)', "a locked texture's pixels 4 bytes"],
  ['src/env/sdl2.js', 'getP(desired + A.userdata)', 'G.get32(desired + 20)', "the audio userdata read at i386's offset"],
  ['src/env/sdl2.js', 'setP(cvt + CVT.buf, 0)', 'G.set32(cvt + CVT.buf, 0)', 'SDL_AudioCVT.buf 4 bytes'],
  ['src/env/sdl2.js', 'if (up) setP(up, state.filterData)', 'if (up) G.set32(up, state.filterData)', "the event filter's userdata 4 bytes"],
  ['src/env/sdl2-surface.js', 'setP(p + P_COLORS, colors)', 'G.set32(p + 4, colors)', "a palette's colors at i386's offset"],
  ['src/env/sdl2-surface.js', 'fmt: fmtOf(getP(p + S_FORMAT))', 'fmt: fmtOf(G.get32(p + 4))', "a surface's format read at i386's offset"],
];
if (!process.argv.includes('--option-only')) {
  for (const [file, from, to, what] of MODULES) {
    const r = spawnSync(process.execPath, ['--import', changing(file, from, to), fileURLToPath(import.meta.url), '--option-only'], { encoding: 'utf8' });
    const red = /BAD\s+layout 'lp64'/.test(r.stdout);
    report(red, `control: ${what}`, red ? 'red' : (r.stderr.split('\n').find((l) => /Error/.test(l)) ?? 'still green'));
  }
}

console.log(bad ? `\ngate-sdl2-abi: ${bad} BAD` : "\ngate-sdl2-abi: SDL 2's structures are where SDL 2.30 puts them, on i386 and on x86-64.");
process.exit(bad ? 1 : 0);
