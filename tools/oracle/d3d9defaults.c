/*
 * d3d9defaults.c -- the state of a fresh Direct3D 9 device: every render state, texture stage state and
 * sampler state as GetRenderState/GetTextureStageState/GetSamplerState read them right after CreateDevice.
 *
 *   d3d9defaults [-dll d3d9.dll]
 *
 * Prints `rs <state> <value>`, `tss <stage> <type> <value>` and `ss <sampler> <type> <value>` in hex, one
 * per line, for each call that answers D3D_OK, and `rs <state> err <hr>` for those that do not.
 * D3DRS_POINTSIZE_MAX prints `caps` when it is the device's D3DCAPS9.MaxPointSize, the card's own number.
 * Then a second device, made without an automatic depth buffer: `nodepth rs 7 <value>`, its D3DRS_ZENABLE.
 * Built by winegcc in prism-oracle and run under Wine and DXVK (tools/gate-d3d9-stateblock.mjs); built by
 * PRISM and run on its device, it must print the same.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <windows.h>
#include <d3d9.h>

static IDirect3DDevice9 *make(IDirect3D9 *d3d, HWND wnd, int depth)
{
    D3DPRESENT_PARAMETERS pp;
    IDirect3DDevice9 *dev;
    HRESULT hr;
    memset(&pp, 0, sizeof pp);
    pp.BackBufferWidth = 64; pp.BackBufferHeight = 64; pp.BackBufferFormat = D3DFMT_X8R8G8B8;
    pp.BackBufferCount = 1; pp.SwapEffect = D3DSWAPEFFECT_DISCARD; pp.hDeviceWindow = wnd; pp.Windowed = TRUE;
    pp.EnableAutoDepthStencil = depth; pp.AutoDepthStencilFormat = depth ? D3DFMT_D24S8 : D3DFMT_UNKNOWN;
    pp.PresentationInterval = D3DPRESENT_INTERVAL_IMMEDIATE;
    hr = IDirect3D9_CreateDevice(d3d, D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, wnd, D3DCREATE_SOFTWARE_VERTEXPROCESSING, &pp, &dev);
    if (FAILED(hr)) { fprintf(stderr, "CreateDevice: %08lx\n", (unsigned long)hr); exit(1); }
    return dev;
}

int main(int argc, char **argv)
{
    const char *dll = NULL;
    int a;
    unsigned s, t;
    IDirect3D9 *d3d;
    IDirect3DDevice9 *dev;
    D3DCAPS9 caps;
    HWND wnd;
    HRESULT hr;
    DWORD v, maxpoint;
    static const unsigned samplers[] = { 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
                                         D3DVERTEXTEXTURESAMPLER0, D3DVERTEXTEXTURESAMPLER1,
                                         D3DVERTEXTEXTURESAMPLER2, D3DVERTEXTEXTURESAMPLER3 };

    for (a = 1; a < argc; a++) if (!strcmp(argv[a], "-dll") && a + 1 < argc) dll = argv[++a];
#ifdef __PRISM__
    wnd = NULL;
#else
    wnd = CreateWindowA("STATIC", "d3d9defaults", WS_POPUP, 0, 0, 64, 64, NULL, NULL, NULL, NULL);
#endif
    if (dll) {
        HMODULE m = LoadLibraryA(dll);
        IDirect3D9 *(WINAPI *create)(UINT) = m ? (void *)GetProcAddress(m, "Direct3DCreate9") : NULL;
        if (!create || !(d3d = create(D3D_SDK_VERSION))) { fprintf(stderr, "%s: no Direct3D 9\n", dll); return 1; }
    } else if (!(d3d = Direct3DCreate9(D3D_SDK_VERSION))) { fprintf(stderr, "Direct3DCreate9 failed\n"); return 1; }
    dev = make(d3d, wnd, 1);
    IDirect3DDevice9_GetDeviceCaps(dev, &caps);
    memcpy(&maxpoint, &caps.MaxPointSize, sizeof maxpoint);

    for (s = 0; s < 256; s++) {
        v = 0xdeadbeef;
        hr = IDirect3DDevice9_GetRenderState(dev, (D3DRENDERSTATETYPE)s, &v);
        if (hr == D3D_OK && s == D3DRS_POINTSIZE_MAX && v == maxpoint) printf("rs %x caps\n", s);
        else if (hr == D3D_OK) printf("rs %x %lx\n", s, (unsigned long)v);
        else printf("rs %x err %lx\n", s, (unsigned long)hr);
    }
    for (s = 0; s < 8; s++)
        for (t = 1; t <= 32; t++) {
            v = 0xdeadbeef;
            if (IDirect3DDevice9_GetTextureStageState(dev, s, (D3DTEXTURESTAGESTATETYPE)t, &v) == D3D_OK)
                printf("tss %x %x %lx\n", s, t, (unsigned long)v);
        }
    for (a = 0; a < (int)(sizeof samplers / sizeof samplers[0]); a++)
        for (t = 1; t <= 13; t++) {
            v = 0xdeadbeef;
            if (IDirect3DDevice9_GetSamplerState(dev, samplers[a], (D3DSAMPLERSTATETYPE)t, &v) == D3D_OK)
                printf("ss %x %x %lx\n", samplers[a], t, (unsigned long)v);
        }
    IDirect3DDevice9_Release(dev);
    dev = make(d3d, wnd, 0);
    IDirect3DDevice9_GetRenderState(dev, D3DRS_ZENABLE, &v);
    printf("nodepth rs 7 %lx\n", (unsigned long)v);
    IDirect3DDevice9_Release(dev);
    IDirect3D9_Release(d3d);
    return 0;
}
