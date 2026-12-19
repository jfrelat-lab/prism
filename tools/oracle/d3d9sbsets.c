/*
 * d3d9sbsets.c -- which states each kind of Direct3D 9 state block holds, measured rather than read:
 * for D3DSBT_ALL, D3DSBT_VERTEXSTATE and D3DSBT_PIXELSTATE, a block is created over the current state, one
 * state is changed, the block is applied, and the state is read back -- restored means the block holds it.
 *
 *   d3d9sbsets [-dll d3d9.dll]
 *
 * Prints `<type> rs <state> <0|1>`, `<type> tss <stage> <state> <0|1>`, `<type> ss <sampler> <state> <0|1>`
 * and `<type> <thing> <0|1>` for the rest (a transform, a light, the material, the viewport, a clip plane,
 * a texture, a stream, the indices, the declaration, the FVF, both shaders, shader constants, the scissor).
 */
#include <stdio.h>
#include <string.h>
#include <windows.h>
#include <d3d9.h>

static IDirect3DDevice9 *dev;
#define TYPES 3
static const D3DSTATEBLOCKTYPE types[TYPES] = { D3DSBT_ALL, D3DSBT_VERTEXSTATE, D3DSBT_PIXELSTATE };
static const char *const names[TYPES] = { "all", "vertex", "pixel" };

static IDirect3DStateBlock9 *block(int t)
{
    IDirect3DStateBlock9 *sb = NULL;
    if (FAILED(IDirect3DDevice9_CreateStateBlock(dev, types[t], &sb))) { fprintf(stderr, "CreateStateBlock failed\n"); exit(1); }
    return sb;
}
static void apply(IDirect3DStateBlock9 *sb) { IDirect3DStateBlock9_Apply(sb); IDirect3DStateBlock9_Release(sb); }

int main(int argc, char **argv)
{
    const char *dll = NULL;
    IDirect3D9 *d3d;
    D3DPRESENT_PARAMETERS pp;
    HWND wnd;
    int a, t;
    unsigned s, k;
    DWORD v0, v;
    static const unsigned samplers[] = { 0, 15, D3DVERTEXTEXTURESAMPLER0 };

    for (a = 1; a < argc; a++) if (!strcmp(argv[a], "-dll") && a + 1 < argc) dll = argv[++a];
#ifdef __PRISM__
    wnd = NULL;
#else
    wnd = CreateWindowA("STATIC", "d3d9sbsets", WS_POPUP, 0, 0, 64, 64, NULL, NULL, NULL, NULL);
#endif
    if (dll) {
        HMODULE m = LoadLibraryA(dll);
        IDirect3D9 *(WINAPI *create)(UINT) = m ? (void *)GetProcAddress(m, "Direct3DCreate9") : NULL;
        if (!create || !(d3d = create(D3D_SDK_VERSION))) { fprintf(stderr, "%s: no Direct3D 9\n", dll); return 1; }
    } else if (!(d3d = Direct3DCreate9(D3D_SDK_VERSION))) { fprintf(stderr, "Direct3DCreate9 failed\n"); return 1; }
    memset(&pp, 0, sizeof pp);
    pp.BackBufferWidth = 64; pp.BackBufferHeight = 64; pp.BackBufferFormat = D3DFMT_X8R8G8B8;
    pp.BackBufferCount = 1; pp.SwapEffect = D3DSWAPEFFECT_DISCARD; pp.hDeviceWindow = wnd; pp.Windowed = TRUE;
    pp.EnableAutoDepthStencil = TRUE; pp.AutoDepthStencilFormat = D3DFMT_D24S8;
    if (FAILED(IDirect3D9_CreateDevice(d3d, D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, wnd, D3DCREATE_SOFTWARE_VERTEXPROCESSING, &pp, &dev))) {
        fprintf(stderr, "CreateDevice failed\n"); return 1;
    }

    for (t = 0; t < TYPES; t++) {
        /* render states D3D9 names: 7..209, the gaps answer as unchanged and are dropped by the reader */
        for (s = 7; s <= 209; s++) {
            IDirect3DStateBlock9 *sb;
            IDirect3DDevice9_GetRenderState(dev, (D3DRENDERSTATETYPE)s, &v0);
            sb = block(t);
            IDirect3DDevice9_SetRenderState(dev, (D3DRENDERSTATETYPE)s, v0 ^ 1);
            apply(sb);
            IDirect3DDevice9_GetRenderState(dev, (D3DRENDERSTATETYPE)s, &v);
            printf("%s rs %x %d\n", names[t], s, v == v0);
            IDirect3DDevice9_SetRenderState(dev, (D3DRENDERSTATETYPE)s, v0);
        }
        for (k = 0; k < 2; k++)
            for (s = 1; s <= 32; s++) {
                IDirect3DStateBlock9 *sb;
                unsigned stage = k ? 7 : 0;
                IDirect3DDevice9_GetTextureStageState(dev, stage, (D3DTEXTURESTAGESTATETYPE)s, &v0);
                sb = block(t);
                IDirect3DDevice9_SetTextureStageState(dev, stage, (D3DTEXTURESTAGESTATETYPE)s, v0 ^ 1);
                apply(sb);
                IDirect3DDevice9_GetTextureStageState(dev, stage, (D3DTEXTURESTAGESTATETYPE)s, &v);
                printf("%s tss %x %x %d\n", names[t], stage, s, v == v0);
                IDirect3DDevice9_SetTextureStageState(dev, stage, (D3DTEXTURESTAGESTATETYPE)s, v0);
            }
        for (k = 0; k < sizeof samplers / sizeof samplers[0]; k++)
            for (s = 1; s <= 13; s++) {
                IDirect3DStateBlock9 *sb;
                IDirect3DDevice9_GetSamplerState(dev, samplers[k], (D3DSAMPLERSTATETYPE)s, &v0);
                sb = block(t);
                IDirect3DDevice9_SetSamplerState(dev, samplers[k], (D3DSAMPLERSTATETYPE)s, v0 ^ 1);
                apply(sb);
                IDirect3DDevice9_GetSamplerState(dev, samplers[k], (D3DSAMPLERSTATETYPE)s, &v);
                printf("%s ss %x %x %d\n", names[t], samplers[k], s, v == v0);
                IDirect3DDevice9_SetSamplerState(dev, samplers[k], (D3DSAMPLERSTATETYPE)s, v0);
            }
        {   /* the rest: one representative of each, changed from what the block captured */
            IDirect3DStateBlock9 *sb;
            D3DMATRIX m0, m1, m;
            D3DLIGHT9 l0, l1, l;
            D3DMATERIAL9 mt0, mt1, mt;
            D3DVIEWPORT9 vp0, vp1, vp;
            float c0[4] = { 1, 2, 3, 4 }, c1[4] = { 5, 6, 7, 8 }, c[4];
            int i0[4] = { 1, 2, 3, 4 }, i1[4] = { 5, 6, 7, 8 }, ic[4];
            BOOL b0 = TRUE, b1 = FALSE, bc;
            RECT r0 = { 0, 0, 8, 8 }, r1 = { 1, 1, 9, 9 }, r;
            float p0[4] = { 1, 0, 0, 0 }, p1[4] = { 0, 1, 0, 0 }, pl[4];
            DWORD fvf;
            BOOL on;
            static const D3DTRANSFORMSTATETYPE transforms[] = { D3DTS_WORLD, D3DTS_VIEW, D3DTS_PROJECTION, D3DTS_TEXTURE0, D3DTS_TEXTURE7, D3DTS_WORLDMATRIX(255) };
            static const char *const tname[] = { "world", "view", "projection", "texture0", "texture7", "world255" };

            memset(&m0, 0, sizeof m0); m0.m[0][0] = 2; memset(&m1, 0, sizeof m1); m1.m[0][0] = 3;
            for (k = 0; k < sizeof transforms / sizeof transforms[0]; k++) {
                IDirect3DDevice9_SetTransform(dev, transforms[k], &m0);
                sb = block(t); IDirect3DDevice9_SetTransform(dev, transforms[k], &m1); apply(sb);
                IDirect3DDevice9_GetTransform(dev, transforms[k], &m);
                printf("%s transform-%s %d\n", names[t], tname[k], !memcmp(&m, &m0, sizeof m));
            }
            memset(&l0, 0, sizeof l0); l0.Type = D3DLIGHT_DIRECTIONAL; l0.Direction.z = 1; l0.Diffuse.r = 1;
            l1 = l0; l1.Diffuse.r = 0.5f;
            IDirect3DDevice9_SetLight(dev, 0, &l0); IDirect3DDevice9_LightEnable(dev, 0, TRUE);
            sb = block(t); IDirect3DDevice9_SetLight(dev, 0, &l1); apply(sb);
            IDirect3DDevice9_GetLight(dev, 0, &l); printf("%s light %d\n", names[t], !memcmp(&l, &l0, sizeof l));
            sb = block(t); IDirect3DDevice9_LightEnable(dev, 0, FALSE); apply(sb);
            IDirect3DDevice9_GetLightEnable(dev, 0, &on); printf("%s light-enable %d\n", names[t], !!on);
            memset(&mt0, 0, sizeof mt0); mt0.Power = 1; mt1 = mt0; mt1.Power = 2;
            IDirect3DDevice9_SetMaterial(dev, &mt0);
            sb = block(t); IDirect3DDevice9_SetMaterial(dev, &mt1); apply(sb);
            IDirect3DDevice9_GetMaterial(dev, &mt); printf("%s material %d\n", names[t], !memcmp(&mt, &mt0, sizeof mt));
            IDirect3DDevice9_GetViewport(dev, &vp0); vp1 = vp0; vp1.Width = 32;
            sb = block(t); IDirect3DDevice9_SetViewport(dev, &vp1); apply(sb);
            IDirect3DDevice9_GetViewport(dev, &vp); printf("%s viewport %d\n", names[t], !memcmp(&vp, &vp0, sizeof vp));
            IDirect3DDevice9_SetViewport(dev, &vp0);
            IDirect3DDevice9_SetClipPlane(dev, 0, p0);
            sb = block(t); IDirect3DDevice9_SetClipPlane(dev, 0, p1); apply(sb);
            IDirect3DDevice9_GetClipPlane(dev, 0, pl); printf("%s clipplane %d\n", names[t], !memcmp(pl, p0, sizeof pl));
            IDirect3DDevice9_SetVertexShaderConstantF(dev, 0, c0, 1);
            sb = block(t); IDirect3DDevice9_SetVertexShaderConstantF(dev, 0, c1, 1); apply(sb);
            IDirect3DDevice9_GetVertexShaderConstantF(dev, 0, c, 1); printf("%s vsconstF %d\n", names[t], !memcmp(c, c0, sizeof c));
            IDirect3DDevice9_SetVertexShaderConstantI(dev, 0, i0, 1);
            sb = block(t); IDirect3DDevice9_SetVertexShaderConstantI(dev, 0, i1, 1); apply(sb);
            IDirect3DDevice9_GetVertexShaderConstantI(dev, 0, ic, 1); printf("%s vsconstI %d\n", names[t], !memcmp(ic, i0, sizeof ic));
            IDirect3DDevice9_SetVertexShaderConstantB(dev, 0, &b0, 1);
            sb = block(t); IDirect3DDevice9_SetVertexShaderConstantB(dev, 0, &b1, 1); apply(sb);
            IDirect3DDevice9_GetVertexShaderConstantB(dev, 0, &bc, 1); printf("%s vsconstB %d\n", names[t], bc == b0);
            IDirect3DDevice9_SetPixelShaderConstantF(dev, 0, c0, 1);
            sb = block(t); IDirect3DDevice9_SetPixelShaderConstantF(dev, 0, c1, 1); apply(sb);
            IDirect3DDevice9_GetPixelShaderConstantF(dev, 0, c, 1); printf("%s psconstF %d\n", names[t], !memcmp(c, c0, sizeof c));
            IDirect3DDevice9_SetPixelShaderConstantI(dev, 0, i0, 1);
            sb = block(t); IDirect3DDevice9_SetPixelShaderConstantI(dev, 0, i1, 1); apply(sb);
            IDirect3DDevice9_GetPixelShaderConstantI(dev, 0, ic, 1); printf("%s psconstI %d\n", names[t], !memcmp(ic, i0, sizeof ic));
            IDirect3DDevice9_SetPixelShaderConstantB(dev, 0, &b0, 1);
            sb = block(t); IDirect3DDevice9_SetPixelShaderConstantB(dev, 0, &b1, 1); apply(sb);
            IDirect3DDevice9_GetPixelShaderConstantB(dev, 0, &bc, 1); printf("%s psconstB %d\n", names[t], bc == b0);
            IDirect3DDevice9_SetScissorRect(dev, &r0);
            sb = block(t); IDirect3DDevice9_SetScissorRect(dev, &r1); apply(sb);
            IDirect3DDevice9_GetScissorRect(dev, &r); printf("%s scissor %d\n", names[t], !memcmp(&r, &r0, sizeof r));
            IDirect3DDevice9_SetFVF(dev, D3DFVF_XYZ);
            sb = block(t); IDirect3DDevice9_SetFVF(dev, D3DFVF_XYZRHW); apply(sb);
            IDirect3DDevice9_GetFVF(dev, &fvf); printf("%s fvf %d\n", names[t], fvf == D3DFVF_XYZ);
            {
                IDirect3DTexture9 *tx, *got;
                IDirect3DVertexBuffer9 *vb, *gvb;
                IDirect3DIndexBuffer9 *ib, *gib;
                UINT off, stride;
                IDirect3DDevice9_CreateTexture(dev, 4, 4, 1, 0, D3DFMT_A8R8G8B8, D3DPOOL_MANAGED, &tx, NULL);
                IDirect3DDevice9_SetTexture(dev, 0, NULL);
                sb = block(t); IDirect3DDevice9_SetTexture(dev, 0, (IDirect3DBaseTexture9 *)tx); apply(sb);
                IDirect3DDevice9_GetTexture(dev, 0, (IDirect3DBaseTexture9 **)&got); printf("%s texture %d\n", names[t], got == NULL);
                if (got) IDirect3DTexture9_Release(got);
                IDirect3DDevice9_SetTexture(dev, 0, NULL);
                IDirect3DDevice9_CreateVertexBuffer(dev, 64, 0, 0, D3DPOOL_MANAGED, &vb, NULL);
                IDirect3DDevice9_SetStreamSource(dev, 0, NULL, 0, 0);
                sb = block(t); IDirect3DDevice9_SetStreamSource(dev, 0, vb, 0, 16); apply(sb);
                IDirect3DDevice9_GetStreamSource(dev, 0, &gvb, &off, &stride); printf("%s stream %d\n", names[t], gvb == NULL);
                if (gvb) IDirect3DVertexBuffer9_Release(gvb);
                IDirect3DDevice9_SetStreamSource(dev, 0, NULL, 0, 0);
                IDirect3DDevice9_SetStreamSourceFreq(dev, 0, 1);
                sb = block(t); IDirect3DDevice9_SetStreamSourceFreq(dev, 0, 2); apply(sb);
                IDirect3DDevice9_GetStreamSourceFreq(dev, 0, &off); printf("%s streamfreq %d\n", names[t], off == 1);
                IDirect3DDevice9_SetStreamSourceFreq(dev, 0, 1);
                IDirect3DDevice9_CreateIndexBuffer(dev, 64, 0, D3DFMT_INDEX16, D3DPOOL_MANAGED, &ib, NULL);
                IDirect3DDevice9_SetIndices(dev, NULL);
                sb = block(t); IDirect3DDevice9_SetIndices(dev, ib); apply(sb);
                IDirect3DDevice9_GetIndices(dev, &gib); printf("%s indices %d\n", names[t], gib == NULL);
                if (gib) IDirect3DIndexBuffer9_Release(gib);
                IDirect3DDevice9_SetIndices(dev, NULL);
                IDirect3DTexture9_Release(tx); IDirect3DVertexBuffer9_Release(vb); IDirect3DIndexBuffer9_Release(ib);
            }
            {
                static const D3DVERTEXELEMENT9 el[] = { { 0, 0, D3DDECLTYPE_FLOAT3, 0, D3DDECLUSAGE_POSITION, 0 }, D3DDECL_END() };
                static const DWORD vs[] = { 0xfffe0101, 0x0000001f, 0x80000000, 0x900f0000, 0x00000001, 0xc00f0000, 0x90e40000, 0x0000ffff };
                static const DWORD ps[] = { 0xffff0101, 0x00000001, 0x800f0000, 0xa0e40000, 0x0000ffff };
                IDirect3DVertexDeclaration9 *d, *gd;
                IDirect3DVertexShader9 *v9, *gv;
                IDirect3DPixelShader9 *p9, *gp;
                IDirect3DDevice9_CreateVertexDeclaration(dev, el, &d);
                IDirect3DDevice9_SetVertexDeclaration(dev, NULL);
                sb = block(t); IDirect3DDevice9_SetVertexDeclaration(dev, d); apply(sb);
                IDirect3DDevice9_GetVertexDeclaration(dev, &gd); printf("%s declaration %d\n", names[t], gd == NULL);
                if (gd) IDirect3DVertexDeclaration9_Release(gd);
                IDirect3DDevice9_SetVertexDeclaration(dev, NULL);
                IDirect3DDevice9_CreateVertexShader(dev, vs, &v9);
                IDirect3DDevice9_SetVertexShader(dev, NULL);
                sb = block(t); IDirect3DDevice9_SetVertexShader(dev, v9); apply(sb);
                IDirect3DDevice9_GetVertexShader(dev, &gv); printf("%s vertexshader %d\n", names[t], gv == NULL);
                if (gv) IDirect3DVertexShader9_Release(gv);
                IDirect3DDevice9_SetVertexShader(dev, NULL);
                IDirect3DDevice9_CreatePixelShader(dev, ps, &p9);
                IDirect3DDevice9_SetPixelShader(dev, NULL);
                sb = block(t); IDirect3DDevice9_SetPixelShader(dev, p9); apply(sb);
                IDirect3DDevice9_GetPixelShader(dev, &gp); printf("%s pixelshader %d\n", names[t], gp == NULL);
                if (gp) IDirect3DPixelShader9_Release(gp);
                IDirect3DDevice9_SetPixelShader(dev, NULL);
                IDirect3DVertexDeclaration9_Release(d); IDirect3DVertexShader9_Release(v9); IDirect3DPixelShader9_Release(p9);
            }
        }
    }
    IDirect3DDevice9_Release(dev);
    IDirect3D9_Release(d3d);
    return 0;
}
