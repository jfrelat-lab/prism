// gate-d3d9-getdc.mjs — IDirect3DSurface9::GetDC and ReleaseDC, as Wine 8.0's test_getdc and test_lockable_backbuffer
// observe Windows.
//
//   node tools/gate-d3d9-getdc.mjs
//
// A program compiled by PRISM with the d3d9 environment and PRISM's own GDI (win32-gui.c), headless, takes the DC of
// a 64x64 R5G6B5 and an X8R8G8B8 texture level and checks what Windows gives:
//   - a memory DC (OBJ_MEMDC) whose bitmap (OBJ_BITMAP) is a DIB section: GetObjectA fills a whole DIBSECTION, 64x64
//     with a positive height, DWORD-aligned rows, the format's bits, BI_BITFIELDS and 565 masks for 16 bits, BI_RGB
//     and no masks for 32;
//   - the surface's texels in the DIB at GetDC, and what was drawn in the DIB back in the surface at ReleaseDC;
//   - the DC takes the texture: the level does not lock, another level gives no DC, an UnlockRect of another level
//     succeeds; ReleaseDC twice fails;
//   - a format GDI does not draw (L8) and a back buffer made without D3DPRESENTFLAG_LOCKABLE_BACKBUFFER give no DC,
//     their out-pointer left as it was.
// RED CONTROLS: the DIB's rows copied without turning them over (src/env/d3d9.c), the DC not taking its texture
// (src/env/d3d9-com.js's lock), ReleaseDC not copying the DIB back. Each is a mutated copy of src/, built again.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, cpSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ENV = ['stdio', 'd3d9'];
const GENERATED = ['src/env/win32-app.c', 'src/env/win32.c', 'src/env/win32-gui.c', 'src/env/d3d9.c'];

const PROBE = String.raw`#include <windows.h>
#include <d3d9.h>
#include <stdio.h>

static void dib_of(const char *name, HDC dc, int bpp)
{
    DIBSECTION d;
    HGDIOBJ bm = GetCurrentObject(dc, OBJ_BITMAP);
    int n;
    memset(&d, 0xcc, sizeof d);
    n = GetObjectA(bm, sizeof d, &d);
    printf("%s dc %lu bitmap %lu size %d dib %ld x %ld rowbytes %ld planes %d bits %d pixels %d\n", name, GetObjectType(dc),
           GetObjectType(bm), n == (int)sizeof d, d.dsBm.bmWidth, d.dsBm.bmHeight, d.dsBm.bmWidthBytes, d.dsBm.bmPlanes,
           d.dsBm.bmBitsPixel, !!d.dsBm.bmBits);
    printf("%s header %lu %ld x %ld planes %d bits %d compression %lu masks %lx %lx %lx\n", name, d.dsBmih.biSize,
           d.dsBmih.biWidth, d.dsBmih.biHeight, d.dsBmih.biPlanes, d.dsBmih.biBitCount, d.dsBmih.biCompression,
           d.dsBitfields[0], d.dsBitfields[1], d.dsBitfields[2]);
    (void)bpp;
}

int main(void)
{
    IDirect3D9 *d3d = Direct3DCreate9(D3D_SDK_VERSION);
    D3DPRESENT_PARAMETERS pp = {0};
    IDirect3DDevice9 *dev = 0;
    IDirect3DTexture9 *t16, *t32, *t8;
    IDirect3DSurface9 *s16, *s16b, *s32, *s8, *back;
    D3DLOCKED_RECT lr;
    DIBSECTION d;
    HDC dc, dc2 = (HDC)0x1234;
    pp.Windowed = TRUE; pp.SwapEffect = D3DSWAPEFFECT_DISCARD; pp.BackBufferWidth = 64; pp.BackBufferHeight = 64;
    IDirect3D9_CreateDevice(d3d, 0, D3DDEVTYPE_HAL, 0, D3DCREATE_SOFTWARE_VERTEXPROCESSING, &pp, &dev);
    IDirect3DDevice9_CreateTexture(dev, 64, 64, 2, 0, D3DFMT_R5G6B5, D3DPOOL_MANAGED, &t16, 0);
    IDirect3DDevice9_CreateTexture(dev, 64, 64, 1, 0, D3DFMT_X8R8G8B8, D3DPOOL_MANAGED, &t32, 0);
    IDirect3DDevice9_CreateTexture(dev, 64, 64, 1, 0, D3DFMT_L8, D3DPOOL_MANAGED, &t8, 0);
    IDirect3DTexture9_GetSurfaceLevel(t16, 0, &s16);
    IDirect3DTexture9_GetSurfaceLevel(t16, 1, &s16b);
    IDirect3DTexture9_GetSurfaceLevel(t32, 0, &s32);
    IDirect3DTexture9_GetSurfaceLevel(t8, 0, &s8);

    /* a texel at (2,0) and one at (5,63) written through a lock, read in the DIB; then drawn in the DIB, read back */
    IDirect3DSurface9_LockRect(s16, &lr, 0, 0);
    ((WORD *)lr.pBits)[2] = 0x1234; ((WORD *)((BYTE *)lr.pBits + 63 * lr.Pitch))[5] = 0xabcd;
    IDirect3DSurface9_UnlockRect(s16);
    printf("getdc %#lx\n", IDirect3DSurface9_GetDC(s16, &dc));
    dib_of("r5g6b5", dc, 16);
    GetObjectA(GetCurrentObject(dc, OBJ_BITMAP), sizeof d, &d);
    printf("in dib %x %x\n", ((WORD *)d.dsBm.bmBits)[63 * 64 + 2], ((WORD *)d.dsBm.bmBits)[5]);
    ((WORD *)d.dsBm.bmBits)[63 * 64 + 7] = 0x5555;
    printf("taken: lock %#lx, other level dc %#lx, other level unlock %#lx\n", IDirect3DSurface9_LockRect(s16, &lr, 0, 0),
           IDirect3DSurface9_GetDC(s16b, &dc2), IDirect3DSurface9_UnlockRect(s16b));
    printf("release %#lx, again %#lx\n", IDirect3DSurface9_ReleaseDC(s16, dc), IDirect3DSurface9_ReleaseDC(s16, dc));
    IDirect3DSurface9_LockRect(s16, &lr, 0, D3DLOCK_READONLY);
    printf("in surface %x\n", ((WORD *)lr.pBits)[7]);
    IDirect3DSurface9_UnlockRect(s16);

    printf("getdc %#lx\n", IDirect3DSurface9_GetDC(s32, &dc));
    dib_of("x8r8g8b8", dc, 32);
    IDirect3DSurface9_ReleaseDC(s32, dc);

    dc2 = (HDC)0x1234;
    printf("l8 %#lx untouched %d\n", IDirect3DSurface9_GetDC(s8, &dc2), dc2 == (HDC)0x1234);
    IDirect3DDevice9_GetBackBuffer(dev, 0, 0, D3DBACKBUFFER_TYPE_MONO, &back);
    printf("back buffer %#lx untouched %d\n", IDirect3DSurface9_GetDC(back, &dc2), dc2 == (HDC)0x1234);
    return 0;
}
`;

const WANT = [
  'getdc 0',
  'r5g6b5 dc 10 bitmap 7 size 1 dib 64 x 64 rowbytes 128 planes 1 bits 16 pixels 1',
  'r5g6b5 header 40 64 x 64 planes 1 bits 16 compression 3 masks f800 7e0 1f',
  'in dib 1234 abcd',
  'taken: lock 0x8876086c, other level dc 0x8876086c, other level unlock 0',
  'release 0, again 0x8876086c',
  'in surface 5555',
  'getdc 0',
  'x8r8g8b8 dc 10 bitmap 7 size 1 dib 64 x 64 rowbytes 256 planes 1 bits 32 pixels 1',
  'x8r8g8b8 header 40 64 x 64 planes 1 bits 32 compression 0 masks 0 0 0',
  'l8 0x8876086c untouched 1',
  'back buffer 0x8876086c untouched 1',
];

async function run(root) {
  mkdirSync(join(root, 'getdc'), { recursive: true });
  writeFileSync(join(root, 'getdc', 'probe.c'), PROBE);
  const { buildTarget } = await import(pathToFileURL(join(root, 'src/target.js')).href);
  const { buildEnv } = await import(pathToFileURL(join(root, 'src/env/registry.js')).href);
  const { bindLateBuiltins } = await import(pathToFileURL(join(root, 'src/compile.js')).href);
  let out = '';
  buildTarget({ name: 'gate-d3d9-getdc', dir: 'getdc', units: { list: ['probe.c'] }, generated: GENERATED, env: ENV, compile: { memory: 32 } }, {
    root,
    onProgram: (p) => {
      if (p.failures?.length) throw new Error(`refused: ${p.failures.map((f) => f.fn).join(' ')}`);
      buildEnv(p.M, ENV, { stdio: { files: {} }, d3d9: {} });
      bindLateBuiltins(p);
      try { p.run(['probe.exe']); } catch (e) { out += `error ${e.message}\n`; }
      out += p.M.output();
    },
  });
  return out.trim().split('\n');
}
const differ = (got) => WANT.map((w, i) => (got[i] === w ? null : `want "${w}", got "${got[i] ?? '(nothing)'}"`)).filter(Boolean);

let bad = 0;
const report = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };

const work = mkdtempSync(join(tmpdir(), 'gate-d3d9-getdc-'));
try {
  cpSync(join(ROOT, 'src'), join(work, 'own', 'src'), { recursive: true });
  const d0 = differ(await run(join(work, 'own')));
  report(!d0.length, `GetDC on PRISM's GDI as Windows gives it${d0.length ? ' -- ' + d0.join('; ') : ''}`);

  const MUTATIONS = [
    ['the DIB rows not turned over', 'env/d3d9.c', '(prism_surface_dcs[i].h - 1 - y) * prism_surface_dcs[i].dpitch', 'y * prism_surface_dcs[i].dpitch'],
    ['the DC not taking its texture', 'env/d3d9-com.js', 'if (!lockable(rec) || rec.locked || owner(rec).dc) return', 'if (!lockable(rec) || rec.locked) return'],
    ['ReleaseDC not copying the DIB back', 'env/d3d9.c', 'if (out) memcpy(s, d, (size_t)prism_surface_dcs[i].row); else ', ''],
  ];
  for (const [what, file, from, to] of MUTATIONS) {
    const text = readFileSync(join(ROOT, 'src', file), 'utf8');
    if (!text.includes(from)) { report(false, `control "${what}": its text is not in src/${file}`); continue; }
    const copy = join(work, `m${MUTATIONS.findIndex((m) => m[0] === what)}`);
    cpSync(join(ROOT, 'src'), join(copy, 'src'), { recursive: true });
    writeFileSync(join(copy, 'src', file), text.replace(from, to));
    const d = differ(await run(copy));
    report(d.length > 0, `control: ${what} -- ${d.length ? d[0] : 'nothing seen'}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(bad ? `\n${bad} WRONG` : '\nGetDC gives a DIB section of the surface, which it takes until ReleaseDC; the controls turn red.');
process.exit(bad ? 1 : 0);
