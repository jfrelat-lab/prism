// gate-x11-draw.mjs — the core drawing requests against a real X server.
//
//   node tools/gate-x11-draw.mjs
//
// 1. PIXELS. tests/x11/draw.c draws its scenes into 24-bit pixmaps and prints each back (XGetImage,
//    run-length rows), with the metrics of the fonts it loads. The oracle (linux/386 Debian) builds it
//    with gcc against the real libX11 and runs it on Xvfb (X.org's server, TrueColor depth 24, the
//    font path its xfonts-base misc directory); PRISM builds it and runs it on src/env/x11-draw.js with
//    the SAME font files as its font path (src/env/x11-font.js). Every scene must be the same pixels
//    and every metrics line the same text.
//    Zero-width lines, dashes, the 16 functions under a plane mask, tiles and stipples at their origin,
//    clip rectangles and a clip mask, XCopyPlane, overlapping XCopyArea, fonts found by XLFD name,
//    XTextExtents, XDrawString and XDrawImageString.
//
//    Zero-width lines are drawn with Xvfb's tie rule (lineBias 0, miline.h without XFREE86); x11-draw.js's
//    default is XFree86's bias, which only an XFree86 server can check (MIRAGE's ico, below).
//
// 2. MEMORY. x11-draw.js over a host whose memory is paged (M.u8 a Proxy with no buffer, MIRAGE's
//    shape): surfaces in host arrays or the `surface` hook's, guest memory read only in bulk
//    (subarray), never a byte at a time -- the same pixels as over the plain buffer.
//
// Controls, each shown red: XFree86's zero-line bias (lines-ties and the fan differ), no font path (the
// VGA font everywhere: the fonts scene and metrics differ), the paged host's byte counter (an
// XAllocColor's byte write is seen).
import { join, dirname } from 'node:path';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { installX11Draw, XFREE86_ZERO_LINE_BIAS } from '../src/env/x11-draw.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WORK = join(ROOT, '.oracle', 'x11draw');
let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(70)} ${detail}`); };

// ---- the oracle: real libX11 on Xvfb
const { up, sh, put } = await import('./oracle.mjs');
up();
mkdirSync(WORK, { recursive: true });
put('x11draw/draw.c', readFileSync(join(ROOT, 'tests', 'x11', 'draw.c'), 'utf8'));
if (!existsSync(join(WORK, 'fonts', 'fonts.dir'))) {
  const c = sh('mkdir -p /work/x11draw/fonts && cp /usr/share/fonts/X11/misc/fonts.dir /usr/share/fonts/X11/misc/fonts.alias /usr/share/fonts/X11/misc/*.pcf.gz /work/x11draw/fonts/');
  if (c.code !== 0) throw new Error(`the oracle has no misc fonts (xfonts-base): ${c.stderr}`);
}
// Display :9, its own: the server is started and stopped around the one run.
const r = sh('cd /work/x11draw && gcc -O0 -o draw draw.c -lX11 || exit 1; ' +
  'Xvfb :9 -screen 0 320x240x24 -nolisten tcp -fp /usr/share/fonts/X11/misc >/dev/null 2>&1 & x=$!; sleep 1; ' +
  'DISPLAY=:9 ./draw > native.txt; s=$?; kill $x; exit $s');
if (r.code !== 0) throw new Error(`the oracle's run failed: ${r.stderr || r.stdout}`);
const native = readFileSync(join(WORK, 'native.txt'), 'utf8');

// ---- PRISM, with the same font files
const fontDir = join(WORK, 'fonts');
const fonts = [{ dir: readFileSync(join(fontDir, 'fonts.dir'), 'utf8'), alias: readFileSync(join(fontDir, 'fonts.alias'), 'utf8'),
  read: (f) => (existsSync(join(fontDir, f)) ? new Uint8Array(readFileSync(join(fontDir, f))) : null) }];
function prism(draw = {}) {
  const x11 = { draw: { lineBias: 0, ...draw } };
  const target = { name: 'x11draw', dir: 'tests/x11', units: { list: ['draw.c'] }, env: ['stdio', 'x11'], compile: { memory: 32 } };
  const { program } = buildTarget(target, { root: ROOT, envExtra: { x11 } });
  return program.run(['draw']).stdout;
}

/* Scenes as pixel arrays, other lines as text. */
function parse(out) {
  const scenes = new Map(), text = [];
  let cur = null;
  for (const line of out.split('\n')) {
    const m = /^scene (\S+) (\d+)x(\d+)$/.exec(line);
    if (m) { cur = { w: +m[2], h: +m[3], px: [] }; scenes.set(m[1], cur); continue; }
    if (cur && /^[0-9a-f]+\*\d+( |$)/.test(line)) {
      for (const run of line.trim().split(' ')) { const [v, n] = run.split('*'); for (let i = 0; i < +n; i++) cur.px.push(parseInt(v, 16)); }
      continue;
    }
    cur = null;
    if (line) text.push(line);
  }
  return { scenes, text };
}
function compare(a, b) {
  const rows = [];
  for (const [name, s] of a.scenes) {
    const t = b.scenes.get(name);
    if (!t || t.px.length !== s.px.length) { rows.push({ name, diff: -1, where: [] }); continue; }
    const where = [];
    for (let i = 0; i < s.px.length; i++) if (s.px[i] !== t.px[i]) where.push([i % s.w, Math.floor(i / s.w)]);
    rows.push({ name, diff: where.length, where, n: s.px.length });
  }
  const textDiff = a.text.filter((l, i) => l !== b.text[i]).length + Math.max(0, b.text.length - a.text.length);
  return { rows, textDiff };
}
const accept = (row) => row.diff === 0;

const want = parse(native);
const got = parse(prism({ fonts }));
const c = compare(want, got);
for (const row of c.rows) {
  const detail = row.diff < 0 ? 'missing or a different size' : `${row.diff} of ${row.n} pixels differ` +
    (row.diff ? `: ${row.where.slice(0, 6).map(([x, y]) => `${x},${y}`).join(' ')}${row.diff > 6 ? ' ...' : ''}` : '');
  report(accept(row), `scene ${row.name}`, detail);
}
report(c.textDiff === 0, 'font metrics, XTextExtents, XTextWidth: the same lines', `${want.text.length - c.textDiff} of ${want.text.length}`);
if (c.textDiff) for (let i = 0; i < Math.max(want.text.length, got.text.length); i++) if (want.text[i] !== got.text[i]) console.log(`       xvfb : ${want.text[i]}\n       prism: ${got.text[i]}`);

// ---- controls
const scenesRed = (out, names) => { const k = compare(want, parse(out)); return names.filter((n) => !accept(k.rows.find((r) => r.name === n))); };
const xf86 = scenesRed(prism({ fonts, lineBias: XFREE86_ZERO_LINE_BIAS }), ['lines-fan', 'lines-ties']);
report(xf86.length === 2, "control: XFree86's zero-line bias is told from Xvfb's", `red: ${xf86.join(', ') || 'none'}`);
const vga = prism({});
const vgaRed = scenesRed(vga, ['fonts']);
report(vgaRed.length === 1 && compare(want, parse(vga)).textDiff > 0, 'control: no font path (the VGA font for every name) is seen', `red: ${vgaRed.join(', ') || 'none'}`);

// ---- 2. memory: a paged host
function pagedHost(counting) {
  const mem = new Uint8Array(1 << 20), dvw = new DataView(mem.buffer);
  let top = 4096;
  const counts = { byteReads: 0, byteWrites: 0, bulk: 0 };
  const u8 = new Proxy({}, {
    get(_, k) {
      if (typeof k === 'string' && /^\d+$/.test(k)) { counts.byteReads++; return mem[+k]; }
      if (k === 'subarray' || k === 'slice') return (a, b) => { counts.bulk++; return mem.slice(a, b); };
      if (k === 'set') return (src, at = 0) => { counts.bulk++; mem.set(src, at); };
      if (k === 'length' || k === 'byteLength') return mem.length;
      return undefined;
    },
    set(_, k, v) { counts.byteWrites++; mem[+k] = v; return true; },
  });
  const M = counting ? { u8 } : { u8: mem };
  M.mod = { dv: dvw, cstr: (p) => { let s = ''; while (mem[p]) s += String.fromCharCode(mem[p++]); return s; } };
  M.rt = { malloc: (n) => { const p = top; top += (n + 15) & ~15; return p; }, free: () => {}, calloc: (a, b) => M.rt.malloc(a * b) };
  M.rt.XCreateImage = () => 0;
  return { M, mem, counts };
}
function paint(host, opts) {
  const { M, mem } = host, d = installX11Draw(M, opts), a = d.api;
  const str = mem.length - 4096, pts = str + 64, img = str + 256;
  mem.set(new TextEncoder().encode('Xlib'), str);
  const dvw = new DataView(mem.buffer);
  [[2, 2], [60, 10], [30, 50], [5, 40]].forEach(([x, y], i) => { dvw.setInt16(pts + 4 * i, x, true); dvw.setInt16(pts + 4 * i + 2, y, true); });
  for (let i = 0; i < 64 * 64; i++) mem[img + i] = i & 255;
  d.addWindow(1, 64, 64, 0x203040);
  const gc = a.XCreateGC(0, 1, 0, 0);
  a.XSetForeground(0, gc, 0xffcc00);
  const pal = new Uint8Array(768).map((_, i) => (i * 7) & 255);
  d.putImage(1, img, 64, 64, 64, 8, 0, 0, 0, 0, 64, 64, pal);
  a.XFillPolygon(0, 1, gc, pts, 4, 0, 0);
  a.XDrawLines(0, 1, gc, pts, 4, 0);
  a.XDrawString(0, 1, gc, 4, 20, str, 4);
  return Array.from(d.pixels(1));
}
const VGA = new Uint8Array(4096).map((_, i) => (i * 37) & 0xff);
const flat = paint(pagedHost(false), { font: VGA });
const paged = pagedHost(true), pagedPx = paint(paged, { font: VGA });
report(flat.join() === pagedPx.join(), 'a paged host (no M.u8.buffer): the same pixels, surfaces in host arrays', `${flat.length} pixels`);
report(paged.counts.byteReads === 0 && paged.counts.bulk > 0, 'a paged host: guest memory read only in bulk', `${paged.counts.byteReads} byte reads, ${paged.counts.bulk} bulk`);
const given = [];
const hooked = paint(pagedHost(true), { font: VGA, surface: (n) => { const a = new Uint32Array(n / 4); given.push(a); return a; } });
report(hooked.join() === flat.join() && given.length === 1, "the surface hook: the window's pixels are the host's array", `${given.length} surface(s) given`);
const probe = pagedHost(true);
installX11Draw(probe.M, {}).api.XAllocColor(0, 0, 8192);
report(probe.counts.byteWrites > 0, 'control: the byte counter sees a byte write (XAllocColor\'s flags)', `${probe.counts.byteWrites} byte write(s)`);

if (bad) { console.log(`\n${bad} check(s) failed.`); process.exit(1); }
console.log('\nThe core drawing requests draw what a real X server draws, pixel for pixel.');
