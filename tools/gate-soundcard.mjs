// gate-soundcard.mjs — a DOS program's sound on MIRAGE's sound cards (src/env/soundcard.js).
//
// 1. A small Watcom program finds the card, plays five bytes by DMA and takes its interrupt: the time of
//    that interrupt is the five bytes', and the samples pulled are the bytes.
// 2. Rise of the Triad's title music: the state of the FM chip at each note, against the shipped ROTT.EXE.
//    The published driver is newer than that program: it uses the OPL3 of an SB16 and plays sixteen MIDI
//    channels where the older one plays ten. The run is held to an SB Pro and ten channels, and the notes
//    are then the same ones.
//
//   node tools/gate-soundcard.mjs [--data=~/games/rott]
//   node tools/gate-soundcard.mjs --capture --mirage=DIR --game=DIR    ROTT.EXE 1.3 run by MIRAGE
//
// RED CONTROLS: a masked interrupt, a card at another port, sixteen channels.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { buildTarget, loadTarget } from '../src/target.js';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { buildEnv, envHeaders, envBuiltins, envVars } from '../src/env/registry.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GOLDEN = join(ROOT, 'goldens', 'rott-notes.json');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3).replace(/^~/, homedir());
const SECONDS = 22;
let bad = 0;
const say = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(66)} ${detail}`); };

/** Each new note: the milliseconds since the first, and a hash of its pitch, voice and both operators. */
function noteLog() {
  const MOD = [0, 1, 2, 8, 9, 10, 16, 17, 18], R = new Uint8Array(512), notes = [];
  let t0 = null;
  return { notes, write(seconds, bank, r, v) {
    const reg = (bank << 8) | r, was = R[reg];
    R[reg] = v;
    if (reg > 0xff || (r & 0xf0) !== 0xb0 || (r & 15) > 8 || !(v & 32) || (was & 32)) return;
    const c = r & 15, m = MOD[c];
    t0 ??= seconds;
    const state = [c, R[0xa0 + c], v, ...[0x20, 0x40, 0x60, 0x80, 0xe0].flatMap((b) => [R[b + m], R[b + m + 3]]), R[0xc0 + c] & 15];
    notes.push([Math.round((seconds - t0) * 1000), createHash('sha256').update(Uint8Array.from(state)).digest('hex').slice(0, 8)]);
  } };
}
const tap = (core, now) => { const log = noteLog(), w = core.write; core.write = (b, r, v) => { log.write(now(), b, r, v); return w(b, r, v); }; return log.notes; };

if (process.argv.includes('--capture')) {
  const from = (f) => import(pathToFileURL(join(arg('mirage'), f)));
  const { makeMachine } = await from('tools/harness.mjs'), { VFS } = await from('src/vfs.js'), { installAudio, clock } = await from('src/audio.js');
  const vfs = new VFS(), dir = arg('game');
  for (const f of readdirSync(dir)) vfs.addFile(`\\${f.toUpperCase()}`, new Uint8Array(readFileSync(join(dir, f))));
  // The configuration of the target, in the version this program reads.
  for (const [n, x] of Object.entries(loadTarget(join(ROOT, 'targets', 'rott.json')).files)) vfs.addFile(`\\${n}`, new TextEncoder().encode(x.replace('Version 14', 'Version 13')));
  vfs.chdir('\\');
  const { mc, dos } = makeMachine({ vfs, mem: 32 }), audio = installAudio(mc);
  dos.load(vfs.readFile('\\ROTT.EXE'), '', 'C:\\ROTT.EXE');
  const start = clock(mc), notes = tap(mc.opl.core, () => clock(mc));
  while (clock(mc) - start < SECONDS + 5) { mc.pumpKeyboard?.(); mc.runSlice(4000); audio.pull(44100); }
  writeFileSync(GOLDEN, `${JSON.stringify({ from: 'ROTT.EXE 1.3 shareware under MIRAGE', notes })}\n`);
  console.log(`captured ${notes.length} notes`);
}

// ---- 1. five bytes by DMA
const PROGRAM = `
#include <dos.h>
#include <conio.h>
#include <stdio.h>
#include <i86.h>
volatile int hits;
void (__interrupt __far *old)(void);
void __interrupt __far isr(void) { hits++; inp(0x22e); outp(0x20, 0x20); }
int dsp(int v) { int n = 60000; while ((inp(PORT + 0xc) & 0x80) && --n); outp(PORT + 0xc, v); return n; }
int main(void) {
  union REGS r; unsigned char *p; int i, n;
  outp(PORT + 6, 1); for (i = 0; i < 10; i++) inp(PORT + 6); outp(PORT + 6, 0);
  for (n = 1000; n && !(inp(PORT + 0xe) & 0x80); n--);
  printf("reset %x\\n", inp(PORT + 0xa));
  r.x.eax = 0x100; r.x.ebx = 2; r.x.ecx = r.x.edx = 0; int386(0x31, &r, &r);
  p = (unsigned char *)((r.x.eax & 0xffff) << 4);
  for (i = 0; i < 5; i++) p[i] = 0x80 + 20 * (i + 1);
  old = _dos_getvect(0x0f); _dos_setvect(0x0f, isr);
  outp(0x21, IMR);
  outp(0x0a, 5); outp(0x0c, 0); outp(0x0b, 0x49);
  outp(0x02, (unsigned)p & 255); outp(0x02, ((unsigned)p >> 8) & 255); outp(0x83, (unsigned)p >> 16);
  outp(0x03, 4); outp(0x03, 0); outp(0x0a, 1);
  dsp(0xd1); dsp(0x40); dsp(256 - 1000000 / 10000);
  dsp(0x14); dsp(4); dsp(0); mark(0);
  for (n = 0; !hits && n < 20000; n++);
  mark(1);
  printf("irq %d\\n", hits);
  return 0;
}`;
function five({ port = '0x220', imr = '0' } = {}) {
  const env = { ports: {}, watcom: {}, pcirq: { usPerEdge: 1 }, soundcard: {} };
  const p = compileProgram([{ file: 't.c', source: `void mark(int);\n${PROGRAM}` }, ...envVars(env).map(({ name, file, source }) => ({ file: file ?? `${name}-vars.c`, source }))], {
    resolve: builtinHeaderResolver(envHeaders(env)), collect: true, memory: 16 << 20, safepoints: true, extraBuiltins: envBuiltins(env),
    defines: { __WATCOMC__: '1050', PORT: port, IMR: imr } });
  if (p.failures?.length) throw new Error(p.failures.map((f) => `${f.fn}: ${f.message}`).join('; '));
  buildEnv(p.M, env);
  const at = [], pcm = [];
  p.F.mark = (i) => { at[i] = p.M.pc.now() / 1000; if (i) pcm.push(...p.M.soundcard.machine.sb.drain().samples); };
  p.M.leashDeadline = performance.now() + 20000;
  const { stdout } = p.run([]);
  return { stdout, us: at[1] - at[0], left: pcm.filter((_, i) => !(i & 1)).map((v) => v >> 8) };
}
const r = five();
say(/reset aa\nirq 1\n/.test(r.stdout), 'the card answers its reset, and its interrupt arrives once', JSON.stringify(r.stdout));
say(r.us > 400 && r.us < 620, 'five bytes at 10,000 a second: half a millisecond', `${r.us.toFixed(0)} us`);
say(r.left.join() === '20,40,60,80,100', 'the samples are the bytes', r.left.join());
say(/irq 0/.test(five({ imr: '0x80' }).stdout), 'RED: the 8259 masks the line');
say(/reset (?!aa)/.test(five({ port: '0x240' }).stdout), 'RED: no card at 240h');

// ---- 2. the music
const dataDir = arg('data') ?? join(homedir(), 'games', 'rott');
if (!existsSync(join(dataDir, 'HUNTBGIN.WAD')) || !existsSync(join(ROOT, 'corpus', 'rott'))) console.log('SKIPPED: the music needs HUNTBGIN.WAD and corpus/rott');
else {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')).notes;
  const music = (channels) => {
    const target = loadTarget(join(ROOT, 'targets', 'rott.json'));
    const files = Object.fromEntries(readdirSync(dataDir).map((f) => [f, new Uint8Array(readFileSync(join(dataDir, f)))]));
    for (const [n, x] of Object.entries(target.files)) files[n] = new TextEncoder().encode(x.replace('SBType 6', 'SBType 3'));
    const { program: p } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files } } });
    if (channels) p.M.mod.dv.setInt32(p.M.mod.symbols.get('audiolib_SOURCE_AL_MIDI$AL_MaxMidiChannel').addr, channels - 1, true);
    const notes = tap(p.M.soundcard.machine.opl.core, () => p.M.vclock.us / 1e6), sp = p.M.sp_;
    p.M.sp_ = (...a) => { sp(...a); if (p.M.vclock.us > SECONDS * 1e6) throw new Error('__done'); };
    try { p.run(['ROTT.EXE']); } catch (e) { if (e.message !== '__done') throw e; }
    return notes;
  };
  const same = (a) => { let i = 0; while (i < a.length && a[i][1] === golden[i]?.[1]) i++; return i; };
  const notes = music(10), n = same(notes);
  // One note in the shipped program is late by a screen's loading, and everything after it: the steps between notes are compared.
  const off = notes.slice(1, n).filter(([t], i) => Math.abs((t - notes[i][0]) - (golden[i + 1][0] - golden[i][0])) > 5).length;
  say(notes.length > 150 && n === notes.length, "Rise of the Triad's title music: every note is ROTT.EXE's", `${n} of ${notes.length}`);
  say(off <= 1, 'and at the same time, to 5 ms, but for one pause', `${off} other`);
  const all = music(0);
  say(same(all) < all.length, 'RED: the published driver\'s sixteen channels', `${same(all)} of ${all.length}`);
}
console.log(bad ? `FAIL gate-soundcard: ${bad}` : 'gate-soundcard: OK');
process.exit(bad ? 1 : 0);
