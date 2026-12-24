// gate-cat3d-pixels.mjs — Catacomb 3-D's pictures, held to the REAL CAT3D.EXE running under DOSBox-X.
//
// THE REFERENCE is the 1.00 release's own binary on its own data, driven by AUTOTYPE and recorded by DOSBox-X
// (tools/dosref.mjs, machine=vgaonly: the machine PRISM's environment is). PRISM's build is the 1.21 source on
// that same data, with the EGA tables tools/cat3d-static.mjs takes out of that binary.
//
// THE CLAIM is gate-keen-pixels': every screen PRISM shows for at least STABLE consecutive frames on the same key
// path (Space at the title, Enter for a new game, Enter for its difficulty, then nothing) is a screen the binary
// showed, pixel for pixel in the DAC's six bits. The path ends standing in the first level, so the walls and the
// scroll in front of the player are drawn by the scalers the program compiled at run time, run on MIRAGE's CPU.
//
// THE ONE EXCLUSION: the "Loading Control Panel" box, LOADING seconds after the first key. Its bar says how fast the
// machine reads its files, over whichever picture the key interrupted.
//
// WHAT IT CANNOT SEE: motion. Both runs move by elapsed tics, so no two frames of a walk are the same frame.
//
// It SKIPS without the data set (PRISM_CAT3D_DATA, default ~/games/catacomb3d). No game data enters the
// repository: the golden holds hashes of screens.
//
//   node tools/gate-cat3d-pixels.mjs --capture     # the real binary, into goldens/cat3d-pixels.json
//   node tools/gate-cat3d-pixels.mjs [--dump=dir]  # PRISM against it; --dump writes the screens it held
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dbxRun, vgaScreens, vgaHash } from './dosref.mjs';
import { writeIndexedPng } from './png.mjs';
import { skip } from './gate-skip.mjs';
import { installTargetX86Node } from './mirage-x86.mjs';
import { loadTarget, buildTarget, dataObjectsFrom } from '../src/target.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GOLDEN = join(ROOT, 'goldens', 'cat3d-pixels.json');
const DATA = process.env.PRISM_CAT3D_DATA ?? join(process.env.HOME ?? '', 'games', 'catacomb3d');
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const W = 320, H = 200, STABLE = 3, MIN_SCREENS = 8, VIRTUAL_SECONDS = 40, LOADING = 0.2;
// The binary waits for a key at its text screen; the commas are AUTOTYPE's pauses, for the title, the credits and the scores.
const DBX_KEYS = '-w 6 -p 4 space , , space enter enter';
// Late enough that the title, the credits and the high scores have each stood still before the key.
const PRISM_KEYS = [[22000, 57], [22150, 185], [25000, 28], [25150, 156], [27000, 28], [27150, 156]];

if (process.argv.includes('--capture')) {
  if (!existsSync(join(DATA, 'CAT3D.EXE'))) throw new Error(`--capture needs CAT3D.EXE at ${DATA} (PRISM_CAT3D_DATA)`);
  const stats = { frames: 0, text: 0, torn: 0 }, screens = new Set();
  const files = arg('avi')?.split(',') ?? dbxRun({ dir: DATA, command: 'CAT3D.EXE', seconds: 52, cycles: '20000', before: [`autotype ${DBX_KEYS}`] });
  for (const c of vgaScreens(files, W, H, stats)) screens.add(vgaHash(c));
  writeFileSync(GOLDEN, `${JSON.stringify({
    _doc: 'Catacomb 3-D 1.00, the real CAT3D.EXE under DOSBox-X (machine=vgaonly, cycles=20000), keys by AUTOTYPE. Each entry is the '
      + 'hash of one distinct 320x200 screen in six-bit r,g,b (tools/dosref.mjs). Captured by tools/gate-cat3d-pixels.mjs --capture.',
    keys: DBX_KEYS, frames: stats.frames, screens: [...screens].sort() })}\n`);
  console.log(`captured ${stats.frames} frames, ${screens.size} distinct screens (${stats.text} text, ${stats.torn} torn) -> goldens/cat3d-pixels.json`);
}
if (!existsSync(GOLDEN)) { console.log('no goldens/cat3d-pixels.json: run with --capture first'); process.exit(1); }
if (!existsSync(join(DATA, 'static'))) skip(`Catacomb 3-D's data set: EGAGRAPH.C3D and static/ at ${DATA}`, 'set PRISM_CAT3D_DATA to the 1.00 release (tools/cat3d-static.mjs writes static/)');
const ref = new Set(JSON.parse(readFileSync(GOLDEN, 'utf8')).screens);

const files = Object.fromEntries(readdirSync(DATA).filter((f) => /\.C3D$/i.test(f)).map((f) => [f.toUpperCase(), new Uint8Array(readFileSync(join(DATA, f)))]));
const target = loadTarget(join(ROOT, 'targets', 'catacomb3d.json'));
target.dataObjects = dataObjectsFrom(target, join(DATA, 'static'));
const { program: p } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files }, pcirq: { keys: PRISM_KEYS.map(([ms, scan]) => ({ ms, scan })) } } });
const x86 = await installTargetX86Node(p, target.x86);

const seen = new Map();                                   // hash -> { first, held, x86, f }
let last = null, run = 0, next = 0;
const sp = p.M.sp_;
p.M.sp_ = (...a) => {
  if (p.M.vclock.us >= next) {
    next += 14286;                                        // one sample per 70 Hz frame of virtual time
    const f = p.M.ega.indexed();
    if (f) {
      const c = new Uint8Array(W * H * 3);
      for (let i = 0; i < W * H; i++) { const q = f.palette[f.pix[i]]; c[3 * i] = q[0] >> 2; c[3 * i + 1] = q[1] >> 2; c[3 * i + 2] = q[2] >> 2; }
      const h = vgaHash(c);
      run = h === last ? run + 1 : 1; last = h;
      const s = seen.get(h) ?? { first: p.M.vclock.us / 1e6, held: 0, x86: x86.calls, f };
      s.held = Math.max(s.held, run); seen.set(h, s);
    }
    if (p.M.vclock.us >= VIRTUAL_SECONDS * 1e6) throw new Error('__done');
  }
  return sp(...a);
};
try { p.run(['C:\\CAT3D.EXE']); } catch (e) { if (e.message !== '__done') throw e; }

const loading = ({ first }) => first > PRISM_KEYS[0][0] / 1000 && first < PRISM_KEYS[0][0] / 1000 + LOADING;
const stable = [...seen].filter(([, s]) => s.held >= STABLE && !loading(s)), missing = stable.filter(([h]) => !ref.has(h));
if (arg('dump')) {
  mkdirSync(arg('dump'), { recursive: true });
  for (const [h, s] of stable) writeIndexedPng(join(arg('dump'), `${s.first.toFixed(2).padStart(6, '0')}-${ref.has(h) ? 'same' : 'MISSING'}.png`), { pixels: s.f.pix, width: W, height: H, palette: s.f.palette.flat() });
}
let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(72)} ${detail}`); };
report(stable.length >= MIN_SCREENS, `at least ${MIN_SCREENS} stable screens in ${VIRTUAL_SECONDS} s of virtual time`, `${stable.length}`);
report(!missing.length, 'every one of them is a screen the real CAT3D.EXE showed',
  missing.length ? `${missing.length} are not: ${missing.map(([, s]) => `${s.first.toFixed(2)} s`).join(', ')}` : `${stable.length} of ${stable.length}`);
report(stable.some(([h, s]) => ref.has(h) && s.x86 > 0), 'and one is the level, drawn by the scalers the program compiled', `${x86.calls} calls to them`);
console.log(bad ? `\n${bad} WRONG` : '\nCatacomb 3-D draws what the shipped binary draws, screen for screen.');
process.exit(bad ? 1 : 0);
