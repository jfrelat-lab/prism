// gate-sdl3.mjs — SDL 3 on PRISM (src/env/sdl3.js), and the first program built on it: Anarch RE's Android build
// (targets/anarch.json), compiled against SDL 3.4.8's own headers.
//
// Four parts:
//   layout   tests/sdl3/layout.c, the structures and constants sdl3.js reads and writes, printed by PRISM and by i386
//            gcc on the same SDL headers: the two equal, and both equal to SDL3_LAYOUT.
//   assets   the game's six asset tools (anarch-re/assets/*.c) under PRISM write what they write under gcc
//            (tools/anarch-assets.mjs --check), and its --red control is red.
//   test     the game's own main_test.c (it plays, prints the screens in ASCII, then runs its unit tests): PRISM's
//            output is gcc's, but for the one line that times the run on the host's clock.
//   play     the Android build headless at 854 x 480: SDL_main returns after SDL_AppInit; its menu has black
//            letterbox bars, the touch d-pad drawn over it, and music in the mix; Enter, Enter again past the
//            story, and the game is on, its view nothing like the menu's.
//
// CONTROLS, red: one SDL3_LAYOUT entry off by four (layout); main_test.c compiled with SFG_PLAYER_TURN_SPEED 179 (180 is the default) by PRISM alone
// (test); SDL_RenderClear in white (bars), SDL_RenderTextureRotated drawing nothing (dpad), the music stream's
// callback never set (music), and SDL_GetKeyboardState all up (keys).
//
//   node tools/gate-sdl3.mjs
import { readFileSync, existsSync, statSync, mkdirSync, cpSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { envHeaders, envBuiltins, buildEnv } from '../src/env/registry.js';
import { loadTarget, buildTarget } from '../src/target.js';
import { SDL3_LAYOUT } from '../src/env/sdl3.js';
import { virtualClock } from '../src/env/clock.js';
import { sh, SCRATCH } from './oracle.mjs';
import { skip } from './gate-skip.mjs';

const PRISM = dirname(dirname(fileURLToPath(import.meta.url)));
const SDL_INC = join(PRISM, 'corpus/anarch/src/app/jni/SDL/include');
const GAME = join(PRISM, 'corpus/anarch/src/app/jni/src/anarch-re'), GEN = join(PRISM, 'corpus/anarch-generated');
if (!existsSync(SDL_INC) || !existsSync(GAME)) skip("Anarch RE's source archive (it carries SDL 3.4.8's headers) is not in corpus/anarch", "fetch it as targets/anarch.json's 'fetch' says");

let failed = 0;
const report = (ok, what, detail) => { if (!ok) failed++; console.log(` ${ok ? 'ok ' : 'BAD'}  ${what.padEnd(40)} ${detail}`); };
const isFile = (p) => existsSync(p) && statSync(p).isFile();
const read = (p) => readFileSync(p, 'latin1');
const ENV = ['stdio'];
const builtin = builtinHeaderResolver(envHeaders(ENV));
const resolver = (dirs) => (name, angled, from) => {
  for (const d of [...(!angled && from && !from.startsWith('<') ? [dirname(from)] : []), ...dirs]) if (isFile(join(d, name))) return { path: join(d, name), text: read(join(d, name)) };
  const s = builtin(name); if (s) return s;
  throw new Error(`missing header ${name}`);
};
const prismRun = (file, dirs, defines = {}) => {
  const prog = compileProgram([{ file, source: read(file) }], { resolve: resolver(dirs), memory: 64 << 20, extraBuiltins: envBuiltins(ENV), defines });
  buildEnv(prog.M, ENV, {});
  return prog.run(['prog']);
};
const work = (name, files) => {
  const dir = join(SCRATCH, name); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  for (const [to, from] of files) cpSync(from, join(dir, to), { recursive: true });
  return `/work/${name}`;
};

// ---- layout
const parse = (text) => Object.fromEntries(text.trim().split('\n').map((l) => { const i = l.lastIndexOf(' '); return [l.slice(0, i), +l.slice(i + 1)]; }));
const layoutC = join(PRISM, 'tests/sdl3/layout.c');
const ours = parse(prismRun(layoutC, [SDL_INC]).stdout);
const dir = work('gate-sdl3-layout', [['layout.c', layoutC], ['include', SDL_INC]]);
const g = sh(`cd ${dir} && gcc -std=gnu99 -w -Iinclude layout.c -o layout && ./layout`);
if (g.code !== 0) throw new Error(`gcc's layout probe: ${g.stderr.slice(-300)}`);
const gcc = parse(g.stdout);
const layoutBad = (table) => Object.keys(gcc).filter((k) => gcc[k] !== ours[k] || gcc[k] !== table[k]);
let bad = layoutBad(SDL3_LAYOUT);
report(!bad.length && Object.keys(gcc).length === Object.keys(SDL3_LAYOUT).length, 'layout: PRISM = gcc = sdl3.js',
  bad.length ? `${bad.length}: ${bad.slice(0, 3).map((k) => `${k} gcc ${gcc[k]} PRISM ${ours[k]} sdl3.js ${SDL3_LAYOUT[k]}`).join('; ')}` : `${Object.keys(gcc).length} of ${Object.keys(gcc).length}`);
bad = layoutBad({ ...SDL3_LAYOUT, 'SDL_TouchFingerEvent.x': SDL3_LAYOUT['SDL_TouchFingerEvent.x'] + 4 });
report(bad.length === 1, 'control: layout', bad.length === 1 ? `red (${bad[0]})` : 'STILL GREEN');

// ---- assets
const assets = (flag) => spawnSync(process.execPath, [join(PRISM, 'tools/anarch-assets.mjs'), flag], { encoding: 'utf8' });
const a = assets('--check'), ar = assets('--red');
report(a.status === 0, "assets: the game's tools as gcc's", (a.stdout.trim().split('\n').pop() ?? '').slice(0, 70));
report(ar.status === 0, 'control: assets', ar.status === 0 ? 'red (one changed byte seen)' : 'STILL GREEN');
assets('--check');     // the outputs the build reads, unchanged

// ---- main_test.c
const timed = /^benchmarked ms per frame: .*$/m;
const testC = join(GAME, 'main_test.c');
const tdir = work('gate-sdl3-test', [...readdirSync(GAME).filter((f) => /\.h$|^main_test\.c$/.test(f)).map((f) => [f, join(GAME, f)]), ...readdirSync(GEN).map((f) => [f, join(GEN, f)])]);
const gt = sh(`cd ${tdir} && gcc -std=gnu99 -O0 -w -o main_test main_test.c -lm && ./main_test`, { timeout: 600000 });
if (gt.code !== 0) throw new Error(`gcc's main_test: ${gt.stderr.slice(-300)}`);
const want = gt.stdout.replace(timed, 'benchmarked');
const mine = prismRun(testC, [GEN, GAME]);
const same = (r) => r.code === 0 && r.stdout.replace(timed, 'benchmarked') === want;
report(same(mine) && /Everything seems OK/.test(want), "test: main_test.c as gcc's", `${want.split('\n').length} lines, 'Everything seems OK.'`);
report(!same(prismRun(testC, [GEN, GAME], { SFG_PLAYER_TURN_SPEED: '179' })), 'control: test', 'red when PRISM alone builds it turning at 179');

// ---- play
const W = 854, H = 480;
const target = loadTarget(join(PRISM, 'targets/anarch.json'));
const play = (frames, keys, mutate = null) => {
  const clock = virtualClock();
  const { program } = buildTarget(target, { root: PRISM, envExtra: { sdl3: { clock, width: W, height: H, log: () => {} } } });
  const M = program.M, s = M.sdl3;
  mutate?.(M);
  const main = s.start(program, ['anarch-re']);
  const shots = {}, energy = [];
  for (let f = 0; f < frames; f++) {
    for (const [at, sc, down] of keys) if (at === f) s.key(sc, down);
    clock.delay(1000 / 60);
    if (s.iterate() !== 0) break;
    energy.push(s.mix(800).reduce((t, v) => t + Math.abs(v), 0));
    shots[f] = s.frame.slice();
  }
  return { main, shots, energy };
};
const px = (f, x, y) => { const o = 4 * (y * W + x); return (f[o] << 16) | (f[o + 1] << 8) | f[o + 2]; };
const menu = (r) => {
  const f = r.shots[59];
  if (!f) return ['no frame 59'];
  const why = [];
  if (r.main !== 0) why.push(`SDL_main answered ${r.main}`);
  let lit = 0; for (let y = 0; y < 200; y++) for (const x of [0, 50, 106, 747, 800, 853]) if (px(f, x, y)) lit++;
  if (lit) why.push(`${lit} bar pixels not black`);
  let pad = 0; for (let y = 260; y < 470; y++) for (let x = 10; x < 230; x++) if (px(f, x, y)) pad++;
  if (pad < 500) why.push(`d-pad: ${pad} pixels drawn`);
  const music = r.energy.slice(0, 60).reduce((t, v) => t + v, 0);
  if (!(music > 1)) why.push(`music: energy ${music.toFixed(2)}`);
  return why;
};
const ENTER = 40, STORY = [[100, ENTER, true], [104, ENTER, false], [420, ENTER, true], [424, ENTER, false]];
const onGame = (r) => {
  const m = r.shots[59], f = r.shots[599];
  if (!f) return ['no frame 599'];
  let diff = 0, n = 0; for (let y = 0; y < H; y += 4) for (let x = 107; x < 747; x += 4) { n++; if (px(m, x, y) !== px(f, x, y)) diff++; }
  return diff / n > 0.5 ? [] : [`only ${((100 * diff) / n).toFixed(0)}% of the view differs from the menu's`];
};
const base = play(600, STORY);
let why = menu(base);
report(!why.length, 'play: the menu', why.length ? why.join('; ') : 'bars black, d-pad drawn, music playing');
why = onGame(base);
report(!why.length, 'play: Enter, Enter, the game', why.length ? why.join('; ') : 'the view is not the menu');
const wrap = (M, name, f) => { const old = M.rt[name]; M.rt[name] = (...x) => f(old, ...x); };
const CONTROLS = {
  bars: [60, (M) => wrap(M, 'SDL_SetRenderDrawColor', (o, r) => o(r, 255, 255, 255, 255)), menu],
  dpad: [60, (M) => wrap(M, 'SDL_RenderTextureRotated', () => 1), menu],
  music: [60, (M) => wrap(M, 'SDL_SetAudioStreamGetCallback', () => 1), menu],
  keys: [600, (M) => wrap(M, 'SDL_GetKeyboardState', (o, n) => { const p = M.rt.malloc(512); M.rt.memset(p, 0, 512); if (n) M.storeInt(n, 512); return p; }), onGame],
};
for (const [name, [frames, mutate, check]] of Object.entries(CONTROLS)) {
  const w = check(play(frames, STORY, mutate));
  report(w.length > 0, `control: ${name}`, w.length ? `red (${w[0]})` : 'STILL GREEN');
}

console.log(failed ? `\ngate-sdl3: ${failed} BAD` : "\ngate-sdl3: SDL 3's structures are gcc's, Anarch's tools and test are gcc's, and its Android build plays.");
process.exit(failed ? 1 : 0);
