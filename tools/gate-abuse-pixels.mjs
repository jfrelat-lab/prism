// gate-abuse-pixels.mjs — Abuse on PRISM shows what Debian's own 1998 binary shows, picture for picture.
//
//   node tools/gate-abuse-pixels.mjs              compare against goldens/abuse-pixels.json
//   node tools/gate-abuse-pixels.mjs --capture    (re)make the golden from the real binary
//   ... --dump=n,m                                also write PRISM's pictures n, m as .oracle/abuse-prism-<n>.ppm
//
// THE REFERENCE is abuse.x11R6 from Debian 2.0's abuse_2.00-11.deb -- the binary gcc 2.7.2 built from
// the very tree targets/abuse.json compiles -- run in the oracle container on Xvfb (8-bit PseudoColor,
// no MIT-SHM, so it takes XPutImage as it does on PRISM's server) under tools/oracle/x11-capture.c.
// Not a fresh gcc build of the source: gcc 12 compiles Abuse's Lisp reader differently (lisp.c's
// `((cons_cell *)cur)->car=compile(s)` reads `cur` before the call, and the collector moves it during
// the call), so its build silently loses Lisp forms that the 1998 binary keeps -- the flyers' AI among
// them. The question this gate asks is what the shipped program did.
//
// THE RULE, applied the same way to both call streams: the shim's copy of the window takes every 8-bit
// XPutImage and XStoreColors; a picture is that copy hashed (FNV-1a over RGB) at an XPending after a
// change, kept when it differs from the last. The clock is the shim's too -- time() a fixed date,
// gettimeofday() 100 us a reading, usleep() advancing it -- because Abuse paces itself by its own fps
// estimate and its Lisp reads it (frame_panic): a host-speed clock would make the game itself differ.
// The input is a script of clicks and keys, each sent once a given picture has been shown.
//
// THE RUN: the intro, the menu, a click on its first icon, and level 1 played for ~2,000 pictures --
// walking, jumping, firing both ways, the bullets' sparks, the platform hint. defaults.prp turns on
// the game's own counter (fps_on: its fps estimate and its count of active objects, drawn in the
// corner), so the game's state is in the pictures, not only its drawing. gamma.lsp skips the gamma
// dialog. PRISM_ABUSE_DATA names Debian's abuse-lib laid out as it installs (plus abuse.lsp and
// light.tbl from the source); its sfx/ is left out, as Debian's wrapper starts the game -nosound.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync, rmSync, cpSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { loadTarget, buildTarget } from '../src/target.js';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GOLDEN = join(ROOT, 'goldens', 'abuse-pixels.json');
const DATA = process.env.PRISM_ABUSE_DATA ?? join(ROOT, '.oracle', 'abuse', 'data');
const BINARY = join(ROOT, 'corpus', 'abuse', 'debian-bin', 'data', 'usr', 'lib', 'games', 'abuse', 'abuse.x11R6');
const DEB_MD5 = '89fb2fc554408fe154c7bd633d49fa5c';      // abuse_2.00-11.deb, as Debian hamm's Packages lists it
const ARGS = ['-nosound'];
const INPUT = '321:c302,12,20 360:kff53,1500 400:c300,90,150 520:kff52,25 700:c310,60,300 900:kff52,25 '
  + '1100:c300,120,200 1300:kff51,800 1350:c10,100,200 1700:kff53,3000 1800:c310,100,600';
const PICTURES = 2500;
// Files the gate provides; the player's copies, if any, are not used.
const OWN = {
  'defaults.prp': 'fps_on = 1\n',
  'gamma.lsp': '(setq darkest_gray 28)\n',
};

if (!existsSync(join(DATA, 'abuse.lsp'))) skip(`Abuse's data at ${DATA}`, 'lay out Debian abuse-lib 2.00 as it installs, add abuse.lsp and light.tbl from the source, and set PRISM_ABUSE_DATA');
const dataFiles = {};
(function walk(d, prefix) {
  for (const e of readdirSync(d)) {
    const full = join(d, e), rel = `${prefix}${e}`;
    if (rel === 'sfx' || rel in OWN) continue;
    if (statSync(full).isDirectory()) walk(full, `${rel}/`);
    else dataFiles[rel] = new Uint8Array(readFileSync(full));
  }
})(DATA, '');
for (const [n, t] of Object.entries(OWN)) dataFiles[n] = new TextEncoder().encode(t);

if (process.argv.includes('--capture')) {
  if (!existsSync(BINARY)) skip(`Debian's abuse.x11R6 at ${BINARY}`, `extract abuse_2.00-11.deb (md5 ${DEB_MD5}) from archive.debian.org hamm main into corpus/abuse/debian-bin/data with ar and tar`);
  const binMd5 = createHash('md5').update(readFileSync(BINARY)).digest('hex');
  const { up, sh, SCRATCH } = await import('./oracle.mjs');
  up();
  const work = join(SCRATCH, 'abuse-pixels');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(join(work, 'data'), { recursive: true });
  for (const [rel, bytes] of Object.entries(dataFiles)) { mkdirSync(dirname(join(work, 'data', rel)), { recursive: true }); writeFileSync(join(work, 'data', rel), bytes); }
  copyFileSync(BINARY, join(work, 'abuse.x11R6'));
  copyFileSync(join(ROOT, 'tools', 'oracle', 'x11-capture.c'), join(work, 'x11-capture.c'));
  const r = sh('cd /work/abuse-pixels && chmod +x abuse.x11R6 && gcc -shared -fPIC -O1 -o x11-capture.so x11-capture.c -ldl 2>&1 && '
    + 'mkdir -p /var/lib/games && ln -sfn /work/abuse-pixels/data /var/lib/games/abuse && '
    + '([ -e /tmp/.X11-unix/X11 ] || (Xvfb :11 -screen 0 640x480x8 -extension MIT-SHM -nolisten tcp >/dev/null 2>&1 &)) && sleep 2 && '
    + `cd /var/lib/games/abuse && DISPLAY=:11 X11_CAPTURE_OUT=/work/abuse-pixels/ref.txt X11_CAPTURE_STOP=${PICTURES} X11_CAPTURE_INPUT="${INPUT}" `
    + `LD_PRELOAD=/work/abuse-pixels/x11-capture.so timeout 600 /work/abuse-pixels/abuse.x11R6 ${ARGS.join(' ')} > /work/abuse-pixels/run.log 2>&1; echo exit $?`,
    { timeout: 700000 });
  const lines = existsSync(join(work, 'ref.txt')) ? readFileSync(join(work, 'ref.txt'), 'utf8').trim().split('\n') : [];
  rmSync(join(work, 'data'), { recursive: true, force: true });   // the game's data does not stay in the scratch tree
  if (lines.length < PICTURES) throw new Error(`the reference showed ${lines.length} of ${PICTURES} pictures:\n${r.stdout}${readFileSync(join(work, 'run.log'), 'latin1').slice(-800)}`);
  writeFileSync(GOLDEN, `${JSON.stringify({
    _doc: `abuse.x11R6 from Debian 2.0's abuse_2.00-11.deb (md5 ${DEB_MD5}; the binary's md5 ${binMd5}) on Xvfb 640x480x8 without MIT-SHM `
      + 'in the oracle container, Debian abuse-lib 2.00 data, watched by tools/oracle/x11-capture.c: one FNV-1a hash per distinct picture, '
      + 'over the window as RGB triples, in order. Captured by tools/gate-abuse-pixels.mjs --capture.',
    binaryMd5: binMd5, args: ARGS, input: INPUT, own: OWN, screens: lines.map((l) => l.split(' ')[1]),
  })}\n`);
  console.log(`captured ${lines.length} pictures (${new Set(lines.map((l) => l.split(' ')[1])).size} distinct) -> goldens/abuse-pixels.json`);
  process.exit(0);
}

if (!existsSync(GOLDEN)) { console.log('no goldens/abuse-pixels.json: run with --capture first'); process.exit(1); }
const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
if (golden.input !== INPUT || JSON.stringify(golden.args) !== JSON.stringify(ARGS) || JSON.stringify(golden.own) !== JSON.stringify(OWN)) {
  console.log(' BAD  the golden was captured with another run: capture again'); process.exit(1);
}

const DUMP = (process.argv.find((a) => a.startsWith('--dump='))?.slice(7) ?? '').split(',').filter(Boolean).map(Number);
const files = Object.fromEntries(Object.entries(dataFiles).map(([k, v]) => [`var/lib/games/abuse/${k}`, v]));

/** Abuse on PRISM under the shim's rule; the pictures it shows, in order. */
function prism({ compile = {}, mutate = null, stop = golden.screens.length } = {}) {
  const { program } = buildTarget(loadTarget(join(ROOT, 'targets', 'abuse.json'), 'x11'), {
    root: ROOT, compile,
    envExtra: {
      stdio: { files, exactPaths: true, cwd: '/var/lib/games/abuse' },
      x11: { font: new Uint8Array(readFileSync(join(ROOT, 'assets/vga-rom-8x16.bin'))) },
    },
  });
  const M = program.M, dv = () => M.mod.dv;
  M.write = () => {};
  const wrap = (name, fn) => { const inner = M.rt[name]; M.rt[name] = (...a) => fn(inner, a); };

  // The window, as tools/oracle/x11-capture.c keeps it.
  const W = 1024, H = 768, shadow = new Uint8Array(W * H), pal = new Uint8Array(768), shown = [];
  let eW = 0, eH = 0, dirty = false, last = 0;
  const emit = () => {
    if (!dirty) return;
    dirty = false;
    let h = 2166136261 >>> 0;
    for (let y = 0; y < eH; y++) for (let x = 0; x < eW; x++) {
      const c = 3 * shadow[y * W + x];
      h = Math.imul(h ^ pal[c], 16777619); h = Math.imul(h ^ pal[c + 1], 16777619); h = Math.imul(h ^ pal[c + 2], 16777619);
    }
    h >>>= 0;
    if (shown.length && h === last) return;
    last = h;
    shown.push(h.toString(16).padStart(8, '0'));
    if (DUMP.includes(shown.length - 1)) {
      const o = Buffer.alloc(eW * eH * 3);
      for (let i = 0, y = 0; y < eH; y++) for (let x = 0; x < eW; x++) { const c = 3 * shadow[y * W + x]; o[i++] = pal[c]; o[i++] = pal[c + 1]; o[i++] = pal[c + 2]; }
      writeFileSync(join(ROOT, '.oracle', `abuse-prism-${shown.length - 1}.ppm`), Buffer.concat([Buffer.from(`P6\n${eW} ${eH}\n255\n`), o]));
    }
    if (shown.length >= stop) throw new Error('__done');
  };
  // XImage (i386): width 0, height 4, format 12, data 16, bytes_per_line 40, bits_per_pixel 44.
  wrap('XPutImage', (inner, a) => {
    const [, , , img, sx, sy, dx, dy, w, h] = a.map((v) => v | 0), d = dv();
    const iw = d.getInt32(img, true), ih = d.getInt32(img + 4, true), data = d.getUint32(img + 16, true), bpl = d.getInt32(img + 40, true);
    if (d.getInt32(img + 12, true) === 2 /* ZPixmap */ && d.getInt32(img + 44, true) === 8) {
      for (let y = 0; y < h; y++) {
        const ty = dy + y, fy = sy + y;
        if (ty < 0 || ty >= H || fy < 0 || fy >= ih) continue;
        for (let x = 0; x < w; x++) { const tx = dx + x, fx = sx + x; if (tx >= 0 && tx < W && fx >= 0 && fx < iw) shadow[ty * W + tx] = M.u8[data + fy * bpl + fx]; }
      }
      eW = Math.max(eW, Math.min(W, dx + w)); eH = Math.max(eH, Math.min(H, dy + h)); dirty = true;
    }
    return inner(...a);
  });
  // XColor (i386): pixel 0, red 4, green 6, blue 8, flags 10; 12 bytes.
  wrap('XStoreColors', (inner, a) => {
    const [, , c, n] = a, d = dv();
    for (let i = 0; i < n; i++) {
      const p = c + 12 * i, px = 3 * (d.getUint32(p, true) & 255), fl = M.u8[p + 10];
      if (fl & 1) pal[px] = d.getUint16(p + 4, true) >> 8;
      if (fl & 2) pal[px + 1] = d.getUint16(p + 6, true) >> 8;
      if (fl & 4) pal[px + 2] = d.getUint16(p + 8, true) >> 8;
    }
    dirty = true;
    return inner(...a);
  });
  wrap('XQueryPointer', (inner, a) => {
    const r = inner(...a), [, , , , rx, ry, wx, wy, mask] = a, d = dv();
    for (const [p, v] of [[rx, 160], [ry, 100], [wx, 160], [wy, 100]]) if (p) d.setInt32(p, v, true);
    if (mask) d.setUint32(mask, 0, true);
    return r;
  });

  // The clock.
  const EPOCH = 820454400, STEP = 100;
  let micros = 0;
  wrap('time', (_i, a) => { if (a[0]) dv().setInt32(a[0], EPOCH, true); return EPOCH; });
  wrap('gettimeofday', (_i, a) => {
    micros += STEP;
    if (a[0]) { dv().setInt32(a[0], EPOCH + Math.floor(micros / 1e6), true); dv().setInt32(a[0] + 4, micros % 1e6, true); }
    return 0;
  });
  wrap('usleep', (_i, a) => { micros += a[0] >>> 0; return 0; });

  // The input. A key event carries KEY_MAGIC as its serial and its keysym in x_root.
  const KEY_MAGIC = 0x5052534d, queue = [], counts = { fired: 0, keys: 0 };
  const input = INPUT.split(' ').map((s) => {
    let m = s.match(/^(\d+):c(-?\d+),(-?\d+),(\d+)$/);
    if (m) return { at: +m[1], key: 0, x: +m[2], y: +m[3], polls: +m[4], left: -1 };
    m = s.match(/^(\d+):k([0-9a-f]+),(\d+)$/i);
    return { at: +m[1], key: parseInt(m[2], 16), x: 0, y: 0, polls: +m[3], left: -1 };
  });
  let mainWin = 0;
  const schedule = () => {
    for (const i of input) {
      if (i.left > 0 && --i.left === 0) queue.push({ type: i.key ? 3 : 5, i });
      else if (i.left < 0 && i.at >= 0 && shown.length > i.at) {
        if (i.key) queue.push({ type: 2, i }); else { queue.push({ type: 6, i }); queue.push({ type: 4, i }); }
        i.left = i.polls; i.at = -1; counts.fired++;
      }
    }
  };
  wrap('XSelectInput', (inner, a) => { mainWin = a[1] >>> 0; return inner(...a); });
  wrap('XPending', (inner, a) => { emit(); schedule(); return queue.length ? queue.length : inner(...a); });
  // XEvent (i386): type 0, serial 4, window 16, x 32, y 36, x_root 40, y_root 44, keycode/button 52, same_screen 56; 96 bytes.
  wrap('XNextEvent', (inner, a) => {
    if (!queue.length) return inner(...a);
    const { type, i } = queue.shift(), p = a[1] >>> 0, d = dv();
    M.u8.fill(0, p, p + 96);
    d.setInt32(p, type, true); d.setUint32(p + 16, mainWin, true); d.setInt32(p + 56, 1, true);
    if (type === 2 || type === 3) { d.setUint32(p + 4, KEY_MAGIC, true); d.setInt32(p + 40, i.key, true); return 0; }
    d.setInt32(p + 32, i.x, true); d.setInt32(p + 36, i.y, true); d.setInt32(p + 40, i.x, true); d.setInt32(p + 44, i.y, true);
    if (type !== 6) d.setUint32(p + 52, 1, true);
    return 0;
  });
  wrap('XLookupString', (inner, a) => {
    const [e, buf, n, ks] = a.map((v) => v >>> 0), d = dv();
    if (d.getUint32(e + 4, true) !== KEY_MAGIC) return inner(...a);
    counts.keys++;
    const k = d.getUint32(e + 40, true), c = k >= 0x20 && k < 0x7f ? k : 0;
    if (ks) d.setUint32(ks, k, true);
    if (n > 0) M.u8[buf] = c;
    return c ? 1 : 0;
  });

  if (mutate) mutate(M, wrap);
  try { program.run(['abuse', ...ARGS]); } catch (e) { if (e.message !== '__done') return { shown, counts, error: e.message.split('\n')[0] }; }
  return { shown, counts, error: null };
}

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(66)} ${detail}`); };
const lead = (shown) => { let i = 0; while (i < shown.length && shown[i] === golden.screens[i]) i++; return i; };
const distinct = new Set(golden.screens).size;

report(golden.screens.length >= PICTURES, `the reference showed ${PICTURES} pictures`, `${golden.screens.length}, ${distinct} distinct`);
const t0 = performance.now();
const run = prism();
report(!run.error, 'the game ran its course on PRISM', run.error ?? `${run.shown.length} pictures in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
// The script must have reached the game, or the gate would compare an idle level.
const presses = INPUT.split(' ').filter((s) => s.includes(':k')).length;
report(run.counts.fired === INPUT.split(' ').length && run.counts.keys >= presses, 'control: every scripted click and key was sent, and the game read the keys',
  `${run.counts.fired} of ${INPUT.split(' ').length} sent; XLookupString read ${run.counts.keys} key events`);
report(lead(run.shown) === golden.screens.length && run.shown.length === golden.screens.length, 'every picture is the 1998 binary\'s, in the same order',
  `${lead(run.shown)} of ${golden.screens.length} agree`);

// Controls: each must part from the reference.
const ltr = prism({ compile: { argOrder: 'ltr' } });
report(lead(ltr.shown) < golden.screens.length, 'control: arguments left to right are told apart (the first spark)', `parts at picture ${lead(ltr.shown)}`);
// gcc 12's assignment order: lisp.c's cur->car = compile(s) stores into the cell the collector left.
const lhs = prism({ compile: { argOrder: 'rtl', assignOrder: 'lhs' } });
report(lead(lhs.shown) < golden.screens.length, 'control: the left side designated first (gcc 12) is told apart', `parts at picture ${lead(lhs.shown)}`);
const swapped = prism({
  stop: 400,
  mutate: (M, wrap) => wrap('XStoreColors', (inner, a) => {
    const [, , c, n] = a, d = M.mod.dv;
    for (let i = 0; i < n; i++) { const p = c + 12 * i, r = d.getUint16(p + 4, true); d.setUint16(p + 4, d.getUint16(p + 8, true), true); d.setUint16(p + 8, r, true); }
    return inner(...a);
  }),
});
report(lead(swapped.shown) < 400, 'control: a palette with red and blue exchanged is told apart', `parts at picture ${lead(swapped.shown)}`);

if (bad) { console.log(`\n${bad} check(s) failed.`); process.exit(1); }
console.log('\nAbuse shows on PRISM what Debian\'s 1998 abuse.x11R6 shows, picture for picture.');
