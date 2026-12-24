// cat3d.mjs — run Catacomb 3-D (targets/catacomb3d.json), or with --target=catabyss Catacomb Abyss, headless and look at it.
//
// The game's data is NOT in this repository: pass the directory of the 1.00 release (AUDIO.C3D, EGAGRAPH.C3D,
// GAMEMAPS.C3D), with the static/ tools/cat3d-static.mjs writes from its CAT3D.EXE; or of Catacomb Abyss's shareware
// 1.13 (*.ABS), whose source has its own headers. Nothing is fetched.
//
//   node tools/cat3d.mjs --data=~/Projects/catacomb3d-data/Cataco3D [--keys=2000:57,2100:185]
//        [--seconds=20] [--frame=cat.png] [--every=1 --dir=frames/] [--args="..."] [--stack]      (as tools/wolf3d.mjs)
import { readdirSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTarget, buildTarget, dataObjectsFrom } from '../src/target.js';
import { writeIndexedPng } from './png.mjs';
import { installTargetX86Node } from './mirage-x86.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const home = (p) => p.replace(/^~/, process.env.HOME ?? '');
const dataDir = arg('data') && home(arg('data'));
const game = { catacomb3d: { ext: /\.C3D$/i, exe: 'CAT3D.EXE' }, catabyss: { ext: /\.ABS$/i, exe: 'CATABYSS.EXE', args: '^(a@&r`' } }[arg('target', 'catacomb3d')];
if (!dataDir) { console.error('--data=<directory with the *.C3D files> is required'); process.exit(2); }

const files = Object.fromEntries(readdirSync(dataDir).filter((f) => game.ext.test(f)).map((f) => [f.toUpperCase(), new Uint8Array(readFileSync(join(dataDir, f)))]));
const keys = (arg('keys', '') ?? '').split(',').filter(Boolean).map((k) => { const [ms, scan] = k.split(':').map(Number); return { ms, scan }; });
const t0 = performance.now();
const target = loadTarget(join(ROOT, 'targets', `${arg('target', 'catacomb3d')}.json`));
if (existsSync(join(dataDir, 'static'))) target.dataObjects = dataObjectsFrom(target, join(dataDir, 'static'));
const { program: p, tasmBound } = buildTarget(target, { root: ROOT, envExtra: { stdio: { files }, pcirq: { keys } } });
const x86 = await installTargetX86Node(p, target.x86, arg('mirage') ? { mirage: home(arg('mirage')) } : {});
console.log(`built in ${(performance.now() - t0).toFixed(0)} ms; ${p.failures.length} refused; ${tasmBound.length} TASM routines bound`);
if (process.argv.includes('--refused')) for (const f of p.failures) console.log(`  ${f.unit} ${f.fn}: ${f.message}`);

const picture = (path) => { const f = p.M.ega.indexed(); if (f) writeIndexedPng(path, { pixels: f.pix, width: f.width, height: f.height, palette: f.palette.flat() }); return !!f; };
const every = Number(arg('every', 0)) * 1e6, shotDir = arg('dir') && home(arg('dir'));
if (every && shotDir) {
  mkdirSync(shotDir, { recursive: true });
  let next = every, n = 0;
  const sp = p.M.sp_;
  p.M.sp_ = (...a) => {
    if (p.M.vclock.us >= next) { picture(join(shotDir, `frame${String(n++).padStart(3, '0')}.png`)); next += every; }
    return sp(...a);
  };
}

p.M.leashDeadline = performance.now() + Number(arg('seconds', 20)) * 1000;
let ended;
try { ended = `exited ${p.run([`C:\\${game.exe}`, ...(arg('args', game.args ?? '') ?? '').split(/\s+/).filter(Boolean)]).code}`; } catch (e) {
  ended = e.message === '__leash' ? 'stopped by the leash' : `threw: ${e.message}`;
  if (process.argv.includes('--stack') && e.message !== '__leash') console.log(e.stack.split('\n').slice(1, 16).join('\n'));
}
if (x86) console.log(`x86 run on MIRAGE: ${x86.calls} far calls, ${x86.blocks} blocks, ${x86.flushes} flushes`);
console.log(`${ended} at ${(p.M.vclock.us / 1e6).toFixed(2)} s virtual, video mode ${p.M.ega.mode.toString(16)}h`);
if (arg('frame')) console.log(picture(home(arg('frame'))) ? `frame -> ${arg('frame')}` : 'no graphics frame (text mode)');
