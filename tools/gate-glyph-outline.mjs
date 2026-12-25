// gate-glyph-outline.mjs — GetGlyphOutline (src/env/win32-gui.c) against Windows' own interface, as Wine answers it.
//
// One program, compiled by PRISM and by Visual C++ Toolkit 2003, prints the measures and the curve records of a few
// glyphs of Droid Sans at several sizes: straight and curved contours, a glyph of several contours, a composite one
// (an accented letter), a blank one, a buffer too small, and a matrix that slants. The reference is Wine's gdi32.
// A point may be 1/64 of a pixel off: Wine fills a coordinate's low ten bits with a copy of its fraction's high ones
// (1/2 comes as 0x8208), which PRISM leaves zero, and it rounds to 1/64 before a matrix and after it. Of the slanted
// glyph the box is not held: Wine slants the upright box's corners, PRISM has the slanted points' own.
//
//   node tools/gate-glyph-outline.mjs [--capture]    --capture needs .oracle/msvc/wcl.sh (Visual C++ under Wine)
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GOLDEN = join(ROOT, 'goldens', 'glyph-outline.json'), WCL = join(ROOT, '.oracle', 'msvc', 'wcl.sh');
const FONT = join(ROOT, 'corpus', 'imgui-1.93.1', 'misc', 'fonts', 'DroidSans.ttf');
const SOURCE = String.raw`#include <windows.h>
#include <stdio.h>
#include <string.h>
static unsigned char buf[65536];
static void show(HDC dc, int c, UINT fmt, const MAT2 *m)
{
  GLYPHMETRICS gm; DWORD n, i; const unsigned char *p = buf, *end;
  memset(&gm, 0, sizeof gm);
  n = GetGlyphOutlineA(dc, c, fmt, &gm, sizeof buf, buf, m);
  printf("%d %x: %ld box %u %u origin %ld %ld inc %d %d\n", c, fmt, (long)n, gm.gmBlackBoxX, gm.gmBlackBoxY, (long)gm.gmptGlyphOrigin.x, (long)gm.gmptGlyphOrigin.y, gm.gmCellIncX, gm.gmCellIncY);
  if (n == GDI_ERROR || (fmt & 0x7f) != GGO_NATIVE) return;
  for (end = buf + n; p < end;) {
    const TTPOLYGONHEADER *h = (const TTPOLYGONHEADER *)p; const unsigned char *ce = p + h->cb;
    printf(" contour %lu type %lu at %ld %ld\n", (unsigned long)h->cb, (unsigned long)h->dwType, *(long *)&h->pfxStart.x, *(long *)&h->pfxStart.y);
    for (p += sizeof *h; p < ce;) {
      const TTPOLYCURVE *t = (const TTPOLYCURVE *)p;
      printf("  %d:", t->wType);
      for (i = 0; i < t->cpfx; i++) printf(" %ld,%ld", *(long *)&t->apfx[i].x, *(long *)&t->apfx[i].y);
      printf("\n");
      p += 4 + 8 * t->cpfx;
    }
  }
}
int main(int argc, char **argv)
{
  static const int size[] = { 64, -40, 13 }; static const char text[] = "HogB8% i\351";
  MAT2 id = { {0,1}, {0,0}, {0,0}, {0,1} }, slant = { {0,1}, {0,0}, {0x4000,0}, {0,1} };
  GLYPHMETRICS gm; HDC dc = CreateCompatibleDC(0); int s, i;
  if (argc > 1) AddFontResourceExA(argv[1], FR_PRIVATE, 0);
  for (s = 0; s < 3; s++) {
    HFONT f = CreateFontA(size[s], 0, 0, 0, 400, 0, 0, 0, 0, 0, 0, 0, 0, argc > 1 ? "Droid Sans" : "Arial");
    HGDIOBJ old = SelectObject(dc, f);
    printf("size %d\n", size[s]);
    for (i = 0; text[i]; i++) show(dc, (unsigned char)text[i], GGO_NATIVE | GGO_UNHINTED, &id);
    show(dc, 'k', GGO_NATIVE | GGO_UNHINTED, &slant);
    printf("asks %ld, too small %ld\n", (long)GetGlyphOutlineA(dc, 'o', GGO_NATIVE | GGO_UNHINTED, &gm, 0, 0, &id), (long)GetGlyphOutlineA(dc, 'o', GGO_NATIVE | GGO_UNHINTED, &gm, 40, buf, &id));
    SelectObject(dc, old); DeleteObject(f);
  }
  return 0;
}
`;
let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(60)} ${detail}`); };
if (!existsSync(FONT)) { console.log('skipped: corpus/imgui-1.93.1 is not here'); process.exit(0); }

if (process.argv.includes('--capture')) {
  if (!existsSync(WCL)) { console.log(`--capture needs ${WCL}`); process.exit(1); }
  const dir = join(ROOT, '.oracle', 'msvc', 'glyph-outline'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'glyph.cpp'), SOURCE); copyFileSync(FONT, join(dir, 'DroidSans.ttf'));
  const run = (...args) => { const r = spawnSync(WCL, [dir, ...args], { encoding: 'utf8' }); return (r.stdout + r.stderr).replace(/\r/g, '').split('\n').filter((l) => !/XDG_RUNTIME|configuration directory/.test(l)).join('\n'); };
  const out = run('cl.exe', '/nologo', '/ML', '/D_WIN32_WINNT=0x0500', 'glyph.cpp', 'gdi32.lib', 'user32.lib');
  if (!existsSync(join(dir, 'glyph.exe'))) throw new Error(`cl failed:\n${out}`);
  writeFileSync(GOLDEN, `${JSON.stringify({ reference: "Wine's gdi32, the program built by Visual C++ Toolkit 2003", lines: run('glyph.exe', 'DroidSans.ttf').trimEnd().split('\n') }, null, 1)}\n`);
}
function prism(change = (s) => s) {
  const sources = [{ file: 'glyph.cpp', source: SOURCE }];
  for (const f of ['win32-app.c', 'win32.c', 'win32-gui.c']) sources.push({ file: join(ROOT, 'src/env', f), source: change(readFileSync(join(ROOT, 'src/env', f), 'utf8')) });
  const p = compileProgram(sources, { resolve: builtinHeaderResolver({}), collect: true, cxx: { compiler: 'msvc', language: { '*.c': 'c' } } });
  p.M.files.store.set(p.M.files.norm('c:/windows/fonts/arial.ttf'), new Uint8Array(readFileSync(FONT)));
  p.run(['glyph']);
  return p.M.stdout.join('').trimEnd().split('\n');
}
const want = JSON.parse(readFileSync(GOLDEN, 'utf8')).lines;
const isPoints = (l) => /^ (contour|  ?\d:)/.test(l), SLANTED = `${'k'.charCodeAt(0)} `;
const shape = (l) => (isPoints(l) ? l.replace(/-?\d+(?=,)|(?<=,)-?\d+|(?<=at )-?\d+ -?\d+/g, '#') : l.startsWith(SLANTED) ? l.replace(/box.*/, '') : l);
const points = (l) => (isPoints(l) ? l.replace(/^.*?(at|:)/, '').split(/[ ,]+/).filter(Boolean).map(Number) : []);
const same = (a, b) => { const p = points(a), q = points(b ?? ''); return b !== undefined && shape(a) === shape(b) && p.every((v, i) => Math.abs((v & ~1023) - q[i]) <= 1024); };
const differ = (got) => { const at = want.flatMap((l, i) => (same(l, got[i]) ? [] : [i])); return at.length || got.length !== want.length ? { n: at.length, text: `${at.length} of ${want.length} lines; first: want "${want[at[0]]}" got "${got[at[0]]}"`.slice(0, 260) } : null; };
const d = differ(prism());
report(!d && want.length > 100, `measures and curves as Wine gives them, ${want.length} lines`, d?.text ?? '');
for (const [what, from, to] of [
  ['a spline that closes a contour lacks its start', 'closes = !on[i] && j == n;', 'closes = 0;'],
  ['the matrix is ignored', 't[2] = PRISM_FIX(mat->eM21) * m.sy / m.sx;', 't[2] = 0;'],
  ['the box is not held to the cell', 'if (y0 < -m.descent)', 'if (0)'],
  ['the unhinted advance is rounded', 'ceil(tt_advance_units', 'rint(tt_advance_units'],
]) {
  const m = differ(prism((s) => s.replace(from, to)));
  report(!!m, `control: ${what}`, m ? `${m.n} lines differ` : 'went UNNOTICED');
}
console.log(bad ? `\ngate-glyph-outline: ${bad} BAD` : '\nglyph outlines agree.');
process.exit(bad ? 1 : 0);
