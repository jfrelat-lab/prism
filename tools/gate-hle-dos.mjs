// gate-hle-dos.mjs — a DOS program as a process: its screen, its keyboard and its disk are the host's.
//
//   node --stack-size=7000 tools/gate-hle-dos.mjs
//
//   1. tests/kernel/kdosdisk.c, real mode: files found whatever their case, in a directory too; one changed in place,
//      one made, one renamed, one deleted, one left open, all so on the host's disk; what it prints on descriptor 1.
//   2. Jump 'n Bump (unchained VGA), run from the DOS .EXE that wraps it (an MZ stub, then the executable), with a display: every page it shows in 300 is one jumpbump.exe showed
//      (goldens/jnb-pixels.json), read as a page reads it: the control block, a byte a pixel, its palette. Its own
//      assembly came with the executable. The right arrow, queued in the block, changes the pages from there on. 4:3 is said. Needs PRISM_JNB_DATA, as gate-jnb-pixels does.
//   3. Keen Dreams (EGA, 16-bit): its text screen arrives as 640x400 pixels, keys queued in the block take it to the
//      title and into the game, and the screens are those KDREAMS.EXE showed (goldens/keen-pixels.json), but for a few
//      read in the middle of being drawn, each shown once. Needs PRISM_KEEN_DATA.
//   4. Heretic (mode 13h, Watcom), its WAD's name in lower case: the title held on its screen is the WAD's own TITLE
//      lump through its PLAYPAL and the game's first gamma table, but for the advisory's corner; its time runs at the 35 tics a second it asks for, the process asleep between them; by
//      Escape, up, Enter and Y it leaves through its menu, status 0, its settings on the disk. No picture of the real
//      HERETIC.EXE is compared. Needs PRISM_HERETIC_DATA (a directory with HERETIC1.WAD).
// RED CONTROLS, modules replaced through a resolve hook: the disk not written back; a file opened to write not noted; the
// planes read as one; the assembly forgotten; the keys dropped; the text screen left to the page.
import { readFileSync, writeFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, readdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url), ROOT = dirname(dirname(SELF)), HOME = process.env.HOME ?? '';
const JNB = process.env.PRISM_JNB_DATA ?? join(HOME, 'games/jumpnbump'), KEEN = process.env.PRISM_KEEN_DATA ?? join(HOME, 'games/keendreams'), HTIC = process.env.PRISM_HERETIC_DATA ?? join(HOME, 'games/heretic');
const KEY_AT = 100;
const golden = (n) => new Set(JSON.parse(readFileSync(join(ROOT, 'goldens', n), 'utf8')).screens);

if (process.argv[2] === '--child') {
  const which = process.argv[3], out = {}, work = mkdtempSync(join(tmpdir(), 'prism-dos-'));
  try {
    const { buildHle, buildHleTarget } = await import('./hle.mjs');
    const { runBundle, readHle } = await import('../src/hle.js'), { nodeFsKernel } = await import('../src/host/nodefs-kernel.js');
    const { makeControl, controlViews, makeKeyboard, makeMouse, SLOT, KBD_EXTENDED } = await import('../src/env/webhost.js');
    const { loadTarget, dataObjectsFrom } = await import('../src/target.js'), { vgaHash } = await import('./dosref.mjs');
    if (which === 'disk') {
      const { compileProgram, builtinHeaderResolver, snapshotProgram } = await import('../src/compile.js');
      const { envHeaders, envBuiltins, envVars } = await import('../src/env/registry.js'), { writeHle } = await import('../src/hle.js'), { prismHash } = await import('../src/build-cache.js');
      const env = ['kernel', 'borland', 'dos'];
      const p = compileProgram([{ file: 'kdosdisk.c', source: readFileSync(join(ROOT, 'tests/kernel/kdosdisk.c'), 'utf8') }, ...envVars(env).map((v) => ({ file: `<${v.name}>`, source: v.source }))],
        { model: 'dos16m', resolve: builtinHeaderResolver(envHeaders(env)), extraBuiltins: envBuiltins(env), memory: 1 << 20 });
      if (p.undefined.length) throw new Error(`unresolved ${p.undefined.map((u) => u.name)}`);
      const exe = writeHle(snapshotProgram(p), { name: 'kdosdisk', env, prism: prismHash() });
      mkdirSync(join(work, 'Levels'));
      writeFileSync(join(work, 'Levels/one.txt'), 'first level'); writeFileSync(join(work, 'Scores.dat'), '0123456789'); writeFileSync(join(work, 'old.tmp'), 'x');
      const k = nodeFsKernel({ argv: ['kdosdisk'], cwd: work, sleep: false });
      out.status = runBundle(exe, { kernel: k });
      out.stdout = Buffer.from(k.stdout ?? []).toString();
      out.files = Object.fromEntries(readdirSync(work).filter((f) => f !== 'Levels').sort().map((f) => [f, readFileSync(join(work, f), 'latin1')]));
    } else if (which === 'heretic') {
      const wad = readFileSync(join(HTIC, 'HERETIC1.WAD')), lump = {};
      writeFileSync(join(work, 'heretic1.wad'), wad);
      for (let i = 0, at = wad.readUInt32LE(8); i < wad.readUInt32LE(4); i++, at += 16) lump[wad.toString('latin1', at + 8, at + 16).replace(/\0.*/, '')] ??= wad.subarray(wad.readUInt32LE(at), wad.readUInt32LE(at) + wad.readUInt32LE(at + 4));
      const exe = await buildHleTarget(loadTarget(join(ROOT, 'targets/heretic.json')));
      const control = makeControl(), v = controlViews(control), kb = makeKeyboard(v), g = (s) => Atomics.load(v.ctrl, SLOT[s]), add = Atomics.add, frames = [];
      Atomics.store(v.ctrl, SLOT.SPEED, 100);
      const keys = [[0x01, 0], [0x01, 1], [0x48, 0], [0x48, 1], [0x1c, 0], [0x1c, 1], [0x15, 0], [0x15, 1]];
      const gamma = (c) => (c < 128 ? c + 1 : c);          // V_VIDEO.C's gammatable[0]
      out.display = readHle(exe).header.display;             // a host gives a display to what says it draws, as MIRAGE does
      let mem = null, n = 0;
      out.title = 0;
      Atomics.add = (a, i, x) => {
        const was = add(a, i, x);
        if (i !== SLOT.FRAME || a.buffer !== control) return was;
        frames.push(performance.now());
        if (g('WIDTH') === 320 && g('HEIGHT') === 200 && !g('PIXFMT') && !g('TEXTMODE')) {
          const px = g('PIXELS');
          let same = 0;
          for (let i = 0; i < 320 * 155; i++) { const c = mem[px + i], w = lump.TITLE[i]; if ([0, 1, 2].every((k) => v.pal[3 * c + k] >> 2 === gamma(lump.PLAYPAL[3 * w + k]) >> 2)) same++; }
          if (same === 320 * 155) out.title++;
        }
        if (++n >= 70 && n % 8 === 0 && keys.length) { const [scan, up] = keys.shift(); kb.push(up ? scan | 0x80 : scan, 0); }
        if (n > 400) throw new Error('__done');
        return was;
      };
      const k = nodeFsKernel({ argv: ['heretic'], cwd: work });
      try { out.status = runBundle(exe, { kernel: k, display: out.display ? { control, onReady: (d) => { mem = new Uint8Array(d.memory); } } : null }); } catch (e) { if (e.message !== '__done') throw e; }
      out.aspect = `${g('ASPECT') >> 16}:${g('ASPECT') & 0xffff}`;
      out.hz = (frames.length - 1) * 1000 / (frames.at(-1) - frames[0]);
      out.idle = g('IDLE') / 10 / (frames.at(-1) - frames[0]);   // tenths of a millisecond asleep, over the run
      out.files = readdirSync(work).sort();
      out.cfg = out.files.includes('HERETIC.CFG') && /^mouse_sensitivity\s+5/m.test(readFileSync(join(work, 'HERETIC.CFG'), 'latin1'));
    } else {
      const jnb = which !== 'keen', data = jnb ? JNB : KEEN, t = loadTarget(join(ROOT, 'targets', `${jnb ? 'jumpnbump' : 'keendreams'}.json`));
      for (const f of readdirSync(data).filter((x) => (jnb ? /^jumpbump\.dat$/i : /^KDREAMS\.(AUD|CFG|CMP|EGA|MAP)$/i).test(x))) copyFileSync(join(data, f), join(work, f));
      const built = await buildHleTarget(jnb ? t : { ...t, dataObjects: dataObjectsFrom(t, join(data, 'static')) });
      // Jump 'n Bump runs from the DOS .EXE MIRAGE's DOS is given (src/hle.js dosExe), Keen from the file itself.
      const { dosExe, fromDosExe } = await import('../src/hle.js'), exe = jnb ? dosExe(built) : built;
      if (jnb) out.dosExe = fromDosExe(exe)?.length === built.length && exe[0] === 0x4d && exe[1] === 0x5a;
      const { header } = readHle(exe), control = makeControl(), v = controlViews(control), kb = makeKeyboard(v), font = new Uint8Array(readFileSync(join(ROOT, 'assets/vga-rom-8x16.bin')));
      out.display = header.display;
      const g = (s) => Atomics.load(v.ctrl, SLOT[s]), shots = [], t0 = performance.now(), SPEED = jnb ? 0 : 400, at = (ms) => (performance.now() - t0) * 4 >= ms;
      // Virtual milliseconds: the text screen a key, the title Enter, the control panel Enter (gate-keen-pixels).
      const keys = jnb ? [] : [[3000, 57, 0], [3400, 57, 1], [7000, 28, 0], [7400, 28, 1], [10000, 28, 0], [10400, 28, 1]];
      Atomics.store(v.ctrl, SLOT.SPEED, SPEED);
      if (which === 'jnbmouse') makeMouse(v).present(true);   // the machine has a mouse: the page says so, before the start
      let mem = null;
      const look = () => {                                  // the page: what the block says is on the screen now
        while (keys.length && at(keys[0][0])) { const [, scan, up] = keys.shift(); kb.push(up ? scan | 0x80 : scan, 0); }
        if (which === 'jnbkey' && shots.length === KEY_AT) kb.push(0x4d, 0, KBD_EXTENDED);   // the right arrow, held: the first player's
        if (which === 'jnbmouse' && shots.length === KEY_AT) makeMouse(v).buttons(2);   // the right button, held: Fizz, the mouse's player
        const w = g('WIDTH'), h = g('HEIGHT'), px = g('PIXELS');
        if (w && !g('TEXTMODE') && !g('PIXFMT')) {
          const c = new Uint8Array(w * h * (jnb ? 3 : 1)), level = (x) => Math.round(x / 85);
          for (let i = 0; i < w * h; i++) {
            const p = 3 * mem[px + i];
            if (jnb) for (let k = 0; k < 3; k++) c[3 * i + k] = v.pal[p + k] >> 2; else c[i] = (level(v.pal[p]) << 4) | (level(v.pal[p + 1]) << 2) | level(v.pal[p + 2]);
          }
          shots.push({ size: `${w}x${h}`, aspect: `${g('ASPECT') >> 16}:${g('ASPECT') & 0xffff}`, hash: vgaHash(c) });
        }
        if (jnb ? shots.length >= 300 : at(34000)) throw new Error('__done');
      };
      const add = Atomics.add;
      Atomics.add = (a, i, x) => { const r = add(a, i, x); if (i === SLOT.FRAME && a.buffer === control) look(); return r; };
      const wait = Atomics.wait;
      Atomics.wait = (...a) => { if (performance.now() - t0 > 60000) throw new Error('__done'); return wait(...a); };
      const k = nodeFsKernel({ argv: ['prog'], cwd: work, clock: () => 852076800 });   // 1997-01-01 00:00:00, gate-jnb-pixels' clock
      try { out.status = runBundle(exe, { kernel: k, display: out.display ? { control, font, onReady: (d) => { mem = new Uint8Array(d.memory); } } : null }); } catch (e) { if (e.message !== '__done') throw e; }
      out.shots = shots;
    }
  } catch (e) { out.error = String(e.stack).split('\n').slice(0, 4).join(' | '); } finally { rmSync(work, { recursive: true, force: true }); }
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

const child = (which, hook = null) => {
  const r = spawnSync(process.execPath, ['--stack-size=7000', ...(hook ? ['--import', pathToFileURL(hook).href] : []), SELF, '--child', which], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 150000, killSignal: 'SIGKILL' });
  try { return JSON.parse(r.stdout); } catch { return { error: (r.stderr || `no answer (${r.signal ?? r.status})`).split('\n').find((l) => /Error/.test(l)) ?? 'no answer' }; }
};
const FILES = { 'OPEN.LOG': 'left open', 'SAVEGAM0.SAV': 'saved\r\n', 'Scores.dat': '0123HIGH89' };
const verdict = {
  disk: (m) => [
    [m.status === 3 && m.stdout?.replace(/\r/g, '') === 'one: first level\nfound: SCORES.DAT 10\nwrote 7\n', `a real-mode program read the host's files: ${JSON.stringify(m.stdout)}, status ${m.status}`],
    [JSON.stringify(m.files) === JSON.stringify(FILES), `and left these: ${JSON.stringify(m.files)}`]],
  jnb: (m) => {
    const s = m.shots ?? [], own = s.filter((x) => x.size === '400x256'), ref = golden('jnb-pixels.json'), miss = own.filter((x) => !ref.has(x.hash)), kinds = new Set(own.map((x) => x.hash)).size;
    return [[m.dosExe === true, `Jump 'n Bump: built as a DOS .EXE, an MZ stub and the executable after it (${m.dosExe})`], [m.display === true && own.length >= 250 && kinds >= 50 && !miss.length && own.every((x) => x.aspect === '4:3'), `Jump 'n Bump: ${own.length} pages at 400x256 (${own[0]?.aspect}), ${kinds} different, ${miss.length} of them not jumpbump.exe's`]];
  },
  jnbkey: (m) => {
    const a = seen.jnb?.shots ?? [], b = m.shots ?? [], first = b.findIndex((x, i) => x.hash !== a[i]?.hash);
    return [[a.length === b.length && first >= KEY_AT && first < KEY_AT + 30, `Jump 'n Bump: the right arrow at page ${KEY_AT}, and the pages part from the run without it at ${first}`]];
  },
  jnbmouse: (m) => {
    const a = seen.jnb?.shots ?? [], b = m.shots ?? [], first = b.findIndex((x, i) => x.hash !== a[i]?.hash);
    return [[a.length === b.length && first >= KEY_AT && first < KEY_AT + 30, `Jump 'n Bump: a mouse button at page ${KEY_AT}, and the pages part from the run without it at ${first}`]];
  },
  keen: (m) => {
    const s = m.shots ?? [], ref = golden('keen-pixels.json'), times = new Map();
    for (const x of s) if (x.size === '320x200') times.set(x.hash, (times.get(x.hash) ?? 0) + 1);
    // A picture read while the program draws is a screen of neither: allowed when shown
    // once, one screen in ten at most; how many there are depends on the host's load (25 screens: gate-keen-pixels).
    const miss = [...times].filter(([h]) => !ref.has(h)), text = s.filter((x) => x.size === '640x400').length;
    return [[text > 3, `Keen Dreams: its text screen as pixels, ${text} frames`],
      [m.display === true && times.size >= 25 && miss.every(([, n]) => n === 1) && miss.length * 10 <= times.size, `Keen Dreams: ${times.size} different screens, ${miss.length} of them not KDREAMS.EXE's`]];
  },
  heretic: (m) => [
    [m.title >= 20 && m.aspect === '4:3', `Heretic: its title, the WAD's own pixel for pixel, on ${m.title} frames (${m.aspect})`],
    [Math.abs(m.hz - 35) < 1.5, `Heretic: ${m.hz?.toFixed?.(1)} tics a second`],
    [m.idle > 0.6, `Heretic: asleep ${Math.round(100 * m.idle)}% of the time`],
    [m.status === 0 && m.cfg === true, `Heretic: left through its menu with status ${m.status}, leaving ${m.files}`]],
};
const seen = {};
let bad = 0;
const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what}`); };
const runs = { disk: true, jnb: existsSync(join(JNB, 'jumpbump.dat')), jnbkey: existsSync(join(JNB, 'jumpbump.dat')), jnbmouse: existsSync(join(JNB, 'jumpbump.dat')), keen: existsSync(join(KEEN, 'KDREAMS.EGA')) && existsSync(join(KEEN, 'static')), heretic: existsSync(join(HTIC, 'HERETIC1.WAD')) };
for (const which of Object.keys(runs)) {
  if (!runs[which]) { console.log(`      not checked: ${which} (its data is not here)`); continue; }
  const m = seen[which] = child(which);
  if (m.error) check(false, `${which}: ${m.error}`); else for (const [ok, what] of verdict[which](m)) check(ok, what);
}

const CONTROLS = [
  ['disk', 'the disk not written back', 'env/dosdisk.js', 'for (const key of written) {', 'for (const key of []) {'],
  ['disk', 'a file opened to write not noted', 'env/dosdisk.js', 'if (f && /[wa+]/.test(cstr(mode))) opened(p);', ''],
  ['jnb', 'the DOS .EXE read as it is, its payload not looked for', 'hle.js', 'bytes = fromDosExe(bytes) ?? bytes;', ''],
  ['jnb', 'the four planes read as one', 'env/dos-display.js', '((x & 3) << 16) + src', 'src'],
  ['jnb', "the assembly left out of the executable's start", 'hle.js', 'if (asm?.gas?.length)', 'if (false)'],
  ['jnbkey', 'the arrow without its E0 byte', 'env/dos-display.js', 'prog.M.kbd.push(0xe0);', ''],
  ['jnbkey', 'no interrupt for a key', 'env/dos-display.js', 'prog.M.kbd.push(e.down ? e.scan : (e.scan | 0x80));\n      dosHost.deliver(0x09);', 'prog.M.kbd.push(e.down ? e.scan : (e.scan | 0x80));'],
  ['jnbmouse', 'the mouse not handed to INT 33h', 'hle.js', 'extra.go32 = { mouse: screen.mouse };', ''],
  ['keen', 'the keys not delivered', 'env/dos-display.js', 'prog.M.keyboard.at(now, ...codes);', ''],
  ['heretic', "a file's name looked for as it is written", 'env/registry.js', "=== 'i386' && !o.dos ?", "=== 'i386' ?"],
  ['heretic', 'the header silent about the display', 'hle.js', "'vgaplanar', 'ega', 'watcom'", "'vgaplanar', 'ega'"],
  ['heretic', 'the timer at the BIOS rate', 'env/watcom.js', 'state.serviceHz || 1193182', '1193182'],
  ['heretic', 'the wait for a tic left spinning', 'env/dos-display.js', 'if (park && waits.has(id))', 'if (false)'],
  ['heretic', 'the palette not published', 'hle.js', 'v.pal.set(palette); Atomics.add(v.ctrl, SLOT.PALGEN, 1); } };\n    extra.go32', '} };\n    extra.go32'],
  ['keen', 'the text screen left to the page', 'env/dos-display.js', 'if (font) showText();', 'if (false) showText();'],
];
const hook = join(ROOT, 'src', '.gate-hle-dos-hook.mjs'), loader = join(ROOT, 'src', '.gate-hle-dos-loader.mjs');
try {
  if (bad) console.log('      controls not read: the unmutated run is red');
  else for (const [which, name, file, from, to] of CONTROLS) {
    if (!runs[which]) continue;
    const at = join(ROOT, 'src', file), text = readFileSync(at, 'utf8'), mutant = join(dirname(at), '.gate-hle-dos-mutant.js');
    if (!text.includes(from)) { check(false, `control: ${name}: the pattern is gone`); continue; }
    writeFileSync(hook, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(loader).href)});\n`);
    writeFileSync(loader, `const FROM = ${JSON.stringify(pathToFileURL(at).href)}, TO = ${JSON.stringify(pathToFileURL(mutant).href)};\nexport async function resolve(s, c, n) { const r = await n(s, c); return r.url === FROM ? { ...r, url: TO } : r; }\n`);
    writeFileSync(mutant, text.replace(from, to));
    let m; try { m = child(which, hook); } finally { rmSync(mutant, { force: true }); }
    const red = m.error ? [m.error.slice(0, 110)] : verdict[which](m).filter(([ok]) => !ok).map(([, w]) => w.slice(0, 110));
    check(red.length > 0, `control: ${name} -- ${red.length ? red[0] : 'went UNNOTICED'}`);
  }
} finally { for (const f of [hook, loader]) rmSync(f, { force: true }); }
console.log(bad ? `${bad} FAILED` : "DOS programs run as processes: the host's screen, keyboard and files are theirs, and the controls turn red.");
process.exit(bad ? 1 : 0);
