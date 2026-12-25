// gate-olepic.mjs — OLE's streams and pictures for a compiled program: MIRAGE's, through src/env/win32-host.js,
// against Wine's, by one program that PRISM and Visual C++ Toolkit 2003 compile.
//
// It writes a picture (libjpeg's own test pictures) into a stream, seeks, reads back, has Windows decode it, asks the
// picture its type and size, selects it into a DC as .werkkzeug3's LoadBitmapCore does, copies and stretches it into
// a second bitmap (twice its size: at a ratio that is not whole, MIRAGE and Wine choose other pixels) and prints a sum of the pixels and a sample of them; then bytes that are no picture. A JPEG's pixels
// are left out: they are the decoder's (gate-jpeg.mjs), and Wine's is another version of libjpeg.
//
//   node tools/gate-olepic.mjs [--capture]    --capture needs .oracle/msvc/wcl.sh (Visual C++ under Wine)
//
// MIRAGE is at $PRISM_MIRAGE, else ../mirage.
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { compileProgram, builtinHeaderResolver, bindLateBuiltins } from '../src/compile.js';
import { yieldedBy } from '../src/env/win32-names.js';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GOLDEN = join(ROOT, 'goldens', 'olepic.json'), WCL = join(ROOT, '.oracle', 'msvc', 'wcl.sh');
const JPEG = join(ROOT, 'corpus', 'jpeg-6b');
const MIRAGE = resolve(process.env.PRISM_MIRAGE ?? join(ROOT, '..', 'mirage'));
const PICTURES = ['testimg.bmp', 'testimg.jpg'];
const SOURCE = String.raw`#include <windows.h>
#include <olectl.h>
#include <stdio.h>
#include <string.h>
static unsigned char data[65536], pixels[512 * 512 * 4];
static int silent;
static void sum(const char *what, int w, int h)
{
  unsigned a = 1, b = 0; int i, n = w * h * 4;
  if (silent) return;
  for (i = 0; i < n; i++) if ((i & 3) != 3) { a = (a + pixels[i]) % 65521; b = (b + a) % 65521; }
  printf("%s %dx%d %08x:", what, w, h, b << 16 | a);
  for (i = 0; i < 6; i++) { unsigned char *p = pixels + 4 * ((h * i / 6) * w + w * i / 6); printf(" %02x%02x%02x", p[2], p[1], p[0]); }
  printf("\n");
}
static void bits(HDC dc, HBITMAP bm, int w, int h)
{
  BITMAPINFO bi; memset(&bi, 0, sizeof bi);
  bi.bmiHeader.biSize = sizeof bi.bmiHeader; bi.bmiHeader.biWidth = w; bi.bmiHeader.biHeight = -h; bi.bmiHeader.biPlanes = 1; bi.bmiHeader.biBitCount = 32;
  GetDIBits(dc, bm, 0, h, pixels, &bi, DIB_RGB_COLORS);
}
static void picture(const unsigned char *p, int n)
{
  IStream *s; IPicture *pic = 0; ULARGE_INTEGER size, at; LARGE_INTEGER to; DWORD k = 0; SHORT type = -1; LONG w = 0, h = 0; HRESULT hr; unsigned char four[4];
  hr = CreateStreamOnHGlobal(0, TRUE, &s); size.QuadPart = n;
  s->SetSize(size); s->Write(p, n, &k); printf("stream %08lx wrote %lu", hr, k);
  to.QuadPart = -4; s->Seek(to, STREAM_SEEK_END, &at); s->Read(four, 4, &k); printf(" at %lu read %lu %02x%02x", (unsigned long)at.QuadPart, k, four[2], four[3]);
  s->Read(four, 4, &k); printf(" then %lu\n", k);
  to.QuadPart = 0; s->Seek(to, STREAM_SEEK_SET, &at);
  hr = OleLoadPicture(s, n, TRUE, IID_IPicture, (void **)&pic);
  printf("load %s\n", FAILED(hr) ? "failed" : "ok");
  if (SUCCEEDED(hr)) {
    HDC screen = GetDC(0), a = CreateCompatibleDC(screen), b = CreateCompatibleDC(screen), was; HBITMAP bm, own; OLE_HANDLE handle; int pw, ph;
    pic->get_Type(&type); pic->get_Width(&w); pic->get_Height(&h);
    pw = (96 * w + 1270) / 2540; ph = (96 * h + 1270) / 2540; printf("type %d size %ld %ld = %d %d\n", type, w, h, pw, ph);
    pic->SelectPicture(b, &was, &handle); own = (HBITMAP)(ULONG_PTR)handle;
    bm = CreateCompatibleBitmap(screen, 512, 512); SelectObject(a, bm);
    StretchBlt(a, 0, 0, 2 * pw, 2 * ph, b, 0, 0, pw, ph, SRCCOPY); bits(a, bm, 512, 512); sum("twice as large", 512, 512);
    memset(pixels, 0, sizeof pixels); StretchBlt(a, 0, 0, pw, ph, b, 0, 0, pw, ph, SRCCOPY); bits(a, bm, 512, 512); sum("beside it", 512, 512);
    pic->SelectPicture(was, 0, &handle);
    printf("references %lu\n", pic->Release());
    DeleteDC(a); DeleteDC(b); DeleteObject(bm); ReleaseDC(0, screen);
  }
  printf("references %lu\n", s->Release());
}
int main(int argc, char **argv)
{
  int i;
  for (i = 1; i < argc; i++) { FILE *f = fopen(argv[i], "rb"); int n = f ? (int)fread(data, 1, sizeof data, f) : 0; if (f) fclose(f); printf("%s %d\n", argv[i], n); silent = !strstr(argv[i], ".bmp"); picture(data, n); }
  for (i = 0; i < 64; i++) data[i] = (unsigned char)(i * 7);
  printf("no picture\n"); picture(data, 64);
  return 0;
}
`;
let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(60)} ${detail}`); };
if (!existsSync(JPEG)) skip('corpus/jpeg-6b is not here', 'jpegsrc.v6b.tar.gz from www.ijg.org/files, unpacked there');
if (!existsSync(join(MIRAGE, 'src', 'win32', 'picture.js'))) skip(`no MIRAGE at ${MIRAGE}`, 'set PRISM_MIRAGE to a checkout of it');

if (process.argv.includes('--capture')) {
  if (!existsSync(WCL)) { console.log(`--capture needs ${WCL}`); process.exit(1); }
  const dir = join(ROOT, '.oracle', 'msvc', 'olepic'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'olepic.cpp'), SOURCE); for (const f of PICTURES) copyFileSync(join(JPEG, f), join(dir, f));
  const run = (...args) => { const r = spawnSync(WCL, [dir, ...args], { encoding: 'utf8' }); return (r.stdout + r.stderr).replace(/\r/g, '').split('\n').filter((l) => !/XDG_RUNTIME|configuration directory/.test(l)).join('\n'); };
  const out = run('cl.exe', '/nologo', '/ML', 'olepic.cpp', 'gdi32.lib', 'user32.lib', 'ole32.lib', 'oleaut32.lib', 'uuid.lib');
  if (!existsSync(join(dir, 'olepic.exe'))) throw new Error(`cl failed:\n${out}`);
  writeFileSync(GOLDEN, `${JSON.stringify({ reference: "Wine's oleaut32, ole32 and gdi32, the program built by Visual C++ Toolkit 2003", lines: run('olepic.exe', ...PICTURES).trimEnd().split('\n') }, null, 1)}\n`);
}
const { win32Apis } = await import(pathToFileURL(join(MIRAGE, 'src', 'win32', 'api.js')).href), { guestMemory } = await import(pathToFileURL(join(MIRAGE, 'src', 'hle', 'memory.js')).href);
const HOST = join(ROOT, 'src', 'env', 'win32-host.js'), hostText = readFileSync(HOST, 'utf8');
/** What the program prints on `text`, the source of win32-host.js, and MIRAGE's functions as `apis` leaves them. */
async function prism({ text = hostText, apis = () => {} } = {}) {
  const { installWin32Host } = await import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
  const env = ['win32-app.c', 'win32.c', 'win32-gui.c'].map((f) => ({ file: `src/env/${f}`, source: readFileSync(join(ROOT, 'src/env', f), 'utf8') }));
  const p = compileProgram([{ file: 'olepic.cpp', source: SOURCE }, ...env.map((u) => ({ ...u, yields: yieldedBy(u.file, ['win32']) }))],
    { resolve: builtinHeaderResolver({}), collect: true, memory: 64 << 20, cxx: { compiler: 'msvc', language: { '*.c': 'c' } } });
  if (p.failures.length) throw new Error(p.failures.map((f) => `${f.fn}: ${f.message}`).join('; '));
  installWin32Host(p.M, { win32Apis: (o) => { const t = win32Apis(o); apis((dll) => t.find((k) => k.dll === dll).fns); return t; }, guestMemory, fonts: {}, mono: () => 0, block() {} });
  for (const { name: n } of p.undefined) if (p.M.rt[n]) p.F[n] = p.M.rt[n];
  bindLateBuiltins(p);
  for (const f of PICTURES) p.M.files.store.set(p.M.files.norm(f), new Uint8Array(readFileSync(join(JPEG, f))));
  let end = '';
  try { p.run(['olepic', ...PICTURES]); } catch (e) { end = `\nTHREW ${e.message}`; }
  return (p.M.stdout.join('') + end).trimEnd().split('\n');
}
const want = JSON.parse(readFileSync(GOLDEN, 'utf8')).lines;
const differ = (got) => { const at = want.flatMap((l, i) => (l === got[i] ? [] : [i])); return at.length || got.length !== want.length ? { n: at.length, text: at.slice(0, 4).map((i) => `\n       want ${want[i]}\n       got  ${got[i]}`).join('') } : null; };
const d = differ(await prism());
report(!d && want.length > 12, `streams, pictures and stretched copies, ${want.length} lines`, d?.text ?? '');
const wrap = (dll, name, change) => ({ apis: (of) => { const e = of(dll)[name], fn = e[1]; e[1] = (...a) => change(fn, ...a); } });
for (const [what, how] of [
  ['a LARGE_INTEGER is passed as its address', { text: hostText.replace("'IStream::Seek': 1, 'IStream::SetSize': 1", '') }],
  ['a stretched copy starts a pixel to the right', wrap('gdi32.dll', 'StretchBlt', (fn, x, d, dx, ...a) => fn(x, d, dx + 1, ...a))],
  ['a picture is a hundredth of a millimetre wider', wrap('oleaut32.dll', 'IPicture::get_Width', (fn, x, self, p) => { const r = fn(x, self, p); x.w32(p, x.r32(p) + 1); return r; })],
  ['a stream forgets a reference', wrap('ole32.dll', 'IStream::Release', (fn, x, self) => fn(x, self) + 1)],
]) { const m = differ(await prism(how)); report(!!m, `control: ${what}`, m ? `${m.n} lines differ` : 'went UNNOTICED'); }
console.log(bad ? `\ngate-olepic: ${bad} BAD` : '\nstreams and pictures answer as those of Windows.');
process.exit(bad ? 1 : 0);
