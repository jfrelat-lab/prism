// gate-borland-sound.mjs — what the Borland games tell the sound hardware, held to their SHIPPED BINARIES.
//
//   node --stack-size=7000 tools/gate-borland-sound.mjs [game ...]
//   node --stack-size=7000 tools/gate-borland-sound.mjs [game ...] --capture --mirage=DIR
//
// The reference is each game's own .EXE run by MIRAGE: every write to the OPL2, the speaker and the Sound Blaster
// (tools/sound-log.mjs). The chips' own sound is gate-soundcard's subject, not this one's.
//   - MUSIC: each track's register writes, in order, and when: the two runs change track at their own moment (one
//     loads faster), so a track is compared as far as the shorter goes;
//   - EFFECTS on the OPL's channel 0 or the speaker, and DIGITISED ones by the bytes the DMA takes: each one PRISM
//     plays must be one the binary played, as far as the shorter goes (a new effect cuts the last).
// It does not hold WHICH effect follows which, except where the demo plays.
//
// goldens/borland-sound.json keeps chained hashes, no game data. A game without its data set here is skipped.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTarget, buildTarget, dataObjectsFrom } from '../src/target.js';
import { installTargetX86Node } from './mirage-x86.mjs';
import { soundLog, exeSoundLog } from './sound-log.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), GOLDEN = join(ROOT, 'goldens', 'borland-sound.json');
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const home = (p) => p.replace(/^~/, process.env.HOME ?? '');
const press = (...list) => list.flatMap(([ms, scan, held = 150]) => [[ms, scan], [ms + held, scan | 0x80]]).sort((a, b) => a[0] - b[0]);
const ENTER = 28, SPACE = 57, ESC = 1, CTRL = 29, LEFT = 75, RIGHT = 77, ALT = 56;

/** `keys` for PRISM, `exeKeys` where the binary, on MIRAGE's slower PC, needs others. */
const GAMES = {
  bstone: { exe: 'BS_AOG.EXE', files: /\.BS1$/i, seconds: 60, exeSeconds: 150, tracks: 2, effects: 20, samples: 20 },
  wolf3d: { exe: 'WOLF3D.EXE', files: /\.WL6$/i, seconds: 75, tracks: 2, effects: 3, samples: 3, keys: press([6000, SPACE]) },
  catacomb3d: { exe: 'CAT3D.EXE', files: /\.C3D$/i, seconds: 40, exeSeconds: 56, tracks: 1, effects: 3,
    keys: press([6000, ENTER], [9000, ENTER], [12000, SPACE], [15000, ENTER], [28000, CTRL], [30000, CTRL], [32000, CTRL, 1500]),
    exeKeys: press([6000, ENTER], [9000, ENTER], [12000, SPACE], [15000, ENTER], [42000, CTRL], [44000, CTRL], [46000, CTRL, 1500]) },
  catabyss: { exe: 'CATABYSS.EXE', args: ['^(a@&r`'], files: /\.ABS$/i, seconds: 40, exeSeconds: 56, effects: 2,
    keys: press([6000, ENTER], [9000, ENTER], [12000, SPACE], [15000, ENTER], [18000, ENTER], [28000, CTRL], [30000, CTRL], [32000, CTRL, 1500]),
    exeKeys: press([6000, ENTER], [9000, ENTER], [12000, SPACE], [15000, ENTER], [18000, ENTER], [42000, CTRL], [44000, CTRL], [46000, CTRL, 1500]) },
  // The game takes an AdLib when there is one, and its KDREAMS.AUD holds sounds for the speaker only: /NOAL is its own switch.
  keendreams: { exe: 'KDREAMS.EXE', args: ['/NOAL'], loader: 'START.EXE', adlib: false, files: /^KDREAMS\.(EGA|CMP|MAP|AUD)$/i, seconds: 40, exeSeconds: 50, speaker: 3,
    keys: press([2000, SPACE], [5000, ENTER], [7000, ENTER], [12000, LEFT, 1200], [14000, CTRL], [20000, CTRL], [22000, CTRL], [24000, RIGHT, 1500], [26000, ALT]),
    exeKeys: press([3000, 6], [6000, SPACE], [10000, ENTER], [13000, ENTER], [20000, LEFT, 1200], [22000, CTRL], [30000, CTRL], [32000, CTRL], [34000, RIGHT, 1500], [36000, ALT]) },
};

const LATE = 30;                                              // ms: two of the 70 Hz ticks
const STEP = 16;                                              // writes to a link of a chain
const chain = (list, step = STEP) => {
  const out = [], h = createHash('sha1');
  for (let i = 0; i + step <= list.length; i += step) { h.update(list.slice(i, i + step).join()); out.push(h.copy().digest('hex').slice(0, 8)); }
  return out;
};
const CH0 = new Set([0x20, 0x23, 0x40, 0x43, 0x60, 0x63, 0x80, 0x83, 0xe0, 0xe3, 0xa0, 0xb0, 0xc0]);

/** A log as this gate compares it: chained hashes of each track, effect and sample. */
function digest(log) {
  // Music: after the start-up's zeroing, everything not on channel 0. A track ends where channels 1 to 8 are all silenced.
  const tracks = [], music = log.opl.filter(([, r]) => !CH0.has(r) && r > 8);
  let cur = [], off = 0;
  for (const w of music) {
    cur.push(w);
    off = w[1] === 0xb1 + off && w[2] === 0 ? off + 1 : 0;
    if (off === 8) { cur.length -= 8; if (cur.at(-1)?.[1] === 0xbd) cur.pop(); tracks.push(cur); cur = []; off = 0; }
  }
  tracks.push(cur);
  const played = tracks.map((t) => t.slice(Math.max(0, t.findIndex(([, r, v]) => r > 0xb0 && r < 0xb9 && v & 32)))).filter((t) => t.length > 100 && t.some(([, r, v]) => r > 0xb0 && r < 0xb9 && v & 32));
  // Effects on channel 0: one starts where its instrument is loaded (register 20h).
  const effects = [];
  for (const [, r, v] of log.opl.slice(300)) { if (!CH0.has(r)) continue; if (r === 0x20) effects.push([]); effects.at(-1)?.push(`${r}:${v}`); }
  // An effect cut short ends on a note off that a whole one does not have there.
  for (const e of effects) while (e.at(-1) === '176:0') e.pop();
  // The speaker's: apart by a fifth of a second of silence.
  const beeps = [];
  let quiet = -1;
  for (const [t, v] of log.speaker) { if (quiet < 0 || (v && t - quiet > 0.2)) beeps.push([]); beeps.at(-1).push(v); quiet = v ? Infinity : t; if (v) quiet = t + 1e9; }
  return {
    tracks: played.map((t) => ({ c: chain(t.map(([, r, v]) => `${r}:${v}`)), ms: t.filter((_, i) => i % STEP === 0).map(([at]) => Math.round((at - t[0][0]) * 1000)) })),
    effects: effects.map((e) => chain(e, 4)).filter((c) => c.length > 4),
    speaker: beeps.map((e) => chain(e, 2)).filter((c) => c.length > 1),
    samples: log.samples.map((s) => chain(Array.from(s), 128)).filter((c) => c.length > 1),
  };
}
const agrees = (a, b) => { const n = Math.min(a.length, b.length); return n > 0 && a[n - 1] === b[n - 1]; };

async function prism(name, change = null) {
  const g = GAMES[name], dir = dataOf(name), target = structuredClone(loadTarget(join(ROOT, 'targets', `${name}.json`)));
  change?.(target);
  if (existsSync(join(dir, 'static'))) {
    if (name === 'keendreams') target.dataObjects = target.dataObjects.map((o) => (/MAP(HEAD|DICT)/.test(o.file ?? '') ? { ...o, file: join(dir, 'static', o.file.split('/').pop()) } : o));
    else target.dataObjects = dataObjectsFrom(target, join(dir, 'static'));
  }
  const files = Object.fromEntries(gameFiles(name).filter((f) => g.files.test(f)).map((f) => [f.toUpperCase(), new Uint8Array(readFileSync(join(dir, f)))]));
  const { program: p } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files }, pcirq: { keys: (g.keys ?? []).map(([ms, scan]) => ({ ms, scan })) } } });
  await installTargetX86Node(p, target.x86);
  const { M } = p, log = soundLog(() => M.vclock.us / 1e6, () => M.mod.u8), write = M.machine.write, sp = M.sp_;
  M.machine.write = function sound(port, size, v) { log.write(port, v); return write.call(this, port, size, v); };
  let next = 0;
  M.sp_ = (...a) => {
    if (M.vclock.us > g.seconds * 1e6) throw new Error('__done');
    if (M.vclock.us > next) { next = M.vclock.us + 1e5; M.soundcard?.pull(44100); }
    return sp(...a);
  };
  try { p.run([`C:\\${g.exe}`, ...(g.args ?? [])]); } catch (e) { if (e.message !== '__done') throw e; }
  return log;
}
const dataOf = (name) => home(process.env[`PRISM_${name.toUpperCase()}_DATA`] ?? join('~/games', name));
// The configuration a game wrote on another PC is left out: each run chooses its hardware itself.
const gameFiles = (name) => (existsSync(dataOf(name)) ? readdirSync(dataOf(name)).filter((f) => !/^CONFIG\.|^KDREAMS\.CFG/i.test(f) && statSync(join(dataOf(name), f)).isFile()) : []);

const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--')), names = wanted.length ? wanted : Object.keys(GAMES);
const golden = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {};
let bad = 0, ran = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(58)} ${detail}`); };
/** How a run compares: the writes of music held, the worst time off, and what the binary never played. */
function against(ref, mine) {
  let writes = 0, late = 0, tracks = 0;
  for (const [i, t] of mine.tracks.entries()) {
    const r = ref.tracks[i];
    if (!r || !agrees(r.c, t.c)) break;
    const n = Math.min(r.c.length, t.c.length);
    tracks++; writes += n * STEP;
    for (let k = 0; k < n; k++) late = Math.max(late, Math.abs(r.ms[k] - t.ms[k]));
  }
  const strange = (k) => mine[k].filter((e) => !ref[k].some((x) => agrees(x, e))).length;
  return { tracks, writes, late, effects: strange('effects'), speaker: strange('speaker'), samples: strange('samples') };
}
for (const name of names) {
  const g = GAMES[name];
  if (!gameFiles(name).some((f) => g.files.test(f))) { console.log(`  --  ${name}: no data set at ${dataOf(name)}, skipped`); continue; }
  if (process.argv.includes('--capture')) {
    const log = await exeSoundLog({ mirage: home(arg('mirage', '~/Projects/mirage')), dir: dataOf(name), files: gameFiles(name), exe: g.loader ?? g.exe, adlib: g.adlib, args: g.loader ? '' : (g.args ?? []).join(' '), keys: g.exeKeys ?? g.keys ?? [], seconds: g.exeSeconds ?? g.seconds });
    golden[name] = digest(log);
    writeFileSync(GOLDEN, `${JSON.stringify(golden)}\n`);
  }
  const ref = golden[name], log = await prism(name), mine = digest(log), r = against(ref, mine);
  ran++;
  if (arg('show')) console.log(name, Object.fromEntries(Object.keys(mine).map((k) => [k, `${mine[k].length} (exe ${ref[k].length}): ${mine[k].map((x) => (x.c ?? x).length).join(' ')} | ${ref[k].map((x) => (x.c ?? x).length).join(' ')}`])));
  if (g.tracks) report(r.tracks >= g.tracks && r.tracks === mine.tracks.length && r.late <= LATE, `${name}: the music is the binary's, write for write`, `${r.tracks} of ${mine.tracks.length} tracks, ${r.writes} writes, at most ${r.late} ms off`);
  for (const [k, what] of [['effects', 'FM effects'], ['speaker', 'speaker effects'], ['samples', 'digitised effects']]) {
    if (g[k]) report(mine[k].length >= g[k] && !r[k], `${name}: its ${what} are ones the binary plays`, `${mine[k].length - r[k]} of ${mine[k].length}`);
  }
  // The controls: the same log with one value in 40 wrong, and with a clock one hundredth slow.
  const wrong = against(ref, digest({ opl: log.opl.map(([t, reg, v], i) => [t, reg, i % 40 === 7 && reg !== 0x20 && reg < 0xb0 ? v ^ 1 : v]),
    speaker: log.speaker.map(([t, v], i) => [t, i % 9 === 1 && v ? v + 1 : v]), samples: log.samples.map((x) => x.map((b, i) => (i === 60 ? b ^ 1 : b))) }));
  const slow = g.tracks ? against(ref, digest({ ...log, opl: log.opl.map(([t, reg, v]) => [t * 1.01, reg, v]) })).late > LATE : true;
  const caught = (!g.tracks || wrong.tracks < r.tracks) && ['effects', 'speaker', 'samples'].every((k) => !g[k] || wrong[k] > 0);
  report(caught && slow, `${name}: a wrong value and a slow clock are both seen`);
}
console.log(bad ? `\n${bad} WRONG` : ran ? "\nthe Borland games play what their shipped binaries play." : '\nSKIPPED: no data set');
process.exit(bad ? 1 : 0);
