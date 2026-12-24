// cat-pixels.mjs — the comparison gate-cat3d-pixels, gate-catabyss-pixels and gate-bstone-pixels share: a game's held
// screens against those its own executable showed under DOSBox-X.
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dbxRun, vgaScreens, vgaHash } from './dosref.mjs';
import { writeIndexedPng } from './png.mjs';
import { skip } from './gate-skip.mjs';
import { installTargetX86Node } from './mirage-x86.mjs';
import { loadTarget, buildTarget, dataObjectsFrom } from '../src/target.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const W = 320, H = 200, STABLE = 3, LOADING = 0.2;

/**
 * `game`: the target's name and title, its executable with its arguments and version, the data directory (`env`, or
 * ~/games/<name>) with the `marker` that says it is there and the files the game reads, and one key path spelled twice,
 * for DOSBox-X's AUTOTYPE (`dbxKeys`; a comma is a pause) and for PRISM ([ms, scancode]). `demoAfter`: the game plays its
 * demos by itself, and `minDemo` stable screens must come after that second; else a level drawn by the scalers the program
 * compiled must. `set`: more DOSBox-X settings.
 */
export async function catPixels({ gate, name, title, version, exe, args = [], env, marker, needs, where, files: files_, dbxKeys, captureSeconds, prismKeys, seconds, minScreens, loadingAfterKey = false, set = [], demoAfter = null, minDemo = 0 }) {
  const GOLDEN = join(ROOT, 'goldens', `${gate}.json`), DATA = process.env[env] ?? join(process.env.HOME ?? '', 'games', name);
  if (process.argv.includes('--capture')) {
    if (!existsSync(join(DATA, exe))) throw new Error(`--capture needs ${exe} at ${DATA} (${env})`);
    const stats = { frames: 0, text: 0, torn: 0 }, screens = new Set();
    const files = arg('avi')?.split(',') ?? dbxRun({ dir: DATA, command: [exe, ...args].join(' '), seconds: captureSeconds, cycles: '20000', before: dbxKeys ? [`autotype ${dbxKeys}`] : [], set });
    for (const c of vgaScreens(files, W, H, stats)) screens.add(vgaHash(c));
    writeFileSync(GOLDEN, `${JSON.stringify({
      _doc: `${title} ${version}, the real ${exe} under DOSBox-X (machine=vgaonly, cycles=20000${set.length ? `, ${set.join(', ')}` : ''})${dbxKeys ? ', keys by AUTOTYPE' : ''}. Each entry is the `
        + `hash of one distinct 320x200 screen in six-bit r,g,b (tools/dosref.mjs). Captured by tools/gate-${gate}.mjs --capture.`,
      keys: dbxKeys, frames: stats.frames, screens: [...screens].sort() })}\n`);
    console.log(`captured ${stats.frames} frames, ${screens.size} distinct screens (${stats.text} text, ${stats.torn} torn) -> goldens/${gate}.json`);
  }
  if (!existsSync(GOLDEN)) { console.log(`no goldens/${gate}.json: run with --capture first`); process.exit(1); }
  if (!existsSync(join(DATA, marker))) skip(`${title}'s data set: ${needs} at ${DATA}`, `set ${env} to ${where}`);
  const ref = new Set(JSON.parse(readFileSync(GOLDEN, 'utf8')).screens);

  const files = Object.fromEntries(readdirSync(DATA).filter((f) => files_.test(f)).map((f) => [f.toUpperCase(), new Uint8Array(readFileSync(join(DATA, f)))]));
  const target = loadTarget(join(ROOT, 'targets', `${name}.json`));
  if (existsSync(join(DATA, 'static'))) target.dataObjects = dataObjectsFrom(target, join(DATA, 'static'));
  const { program: p } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files }, pcirq: { keys: prismKeys.map(([ms, scan]) => ({ ms, scan })) } } });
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
      if (p.M.vclock.us >= seconds * 1e6) throw new Error('__done');
    }
    return sp(...a);
  };
  try { p.run([`C:\\${exe}`, ...args]); } catch (e) { if (e.message !== '__done') throw e; }

  const loading = ({ first }) => loadingAfterKey && first > prismKeys[0][0] / 1000 && first < prismKeys[0][0] / 1000 + LOADING;
  const stable = [...seen].filter(([, s]) => s.held >= STABLE && !loading(s)), missing = stable.filter(([h]) => !ref.has(h));
  if (arg('dump')) {
    mkdirSync(arg('dump'), { recursive: true });
    for (const [h, s] of stable) writeIndexedPng(join(arg('dump'), `${s.first.toFixed(2).padStart(6, '0')}-${ref.has(h) ? 'same' : 'MISSING'}.png`), { pixels: s.f.pix, width: W, height: H, palette: s.f.palette.flat() });
  }
  let bad = 0;
  const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(72)} ${detail}`); };
  report(stable.length >= minScreens, `at least ${minScreens} stable screens in ${seconds} s of virtual time`, `${stable.length}`);
  report(!missing.length, `every one of them is a screen the real ${exe} showed`,
    missing.length ? `${missing.length} are not: ${missing.map(([, s]) => `${s.first.toFixed(2)} s`).join(', ')}` : `${stable.length} of ${stable.length}`);
  if (demoAfter !== null) {
    const demo = stable.filter(([, s]) => s.first > demoAfter).length;
    report(demo >= minDemo, `and at least ${minDemo} of them are of the demos (after ${demoAfter} s)`, `${demo}`);
  } else report(stable.some(([h, s]) => ref.has(h) && s.x86 > 0), 'and one is the level, drawn by the scalers the program compiled', `${x86.calls} calls to them`);
  console.log(bad ? `\n${bad} WRONG` : `\n${title} draws what the shipped binary draws, screen for screen.`);
  process.exit(bad ? 1 : 0);
}
