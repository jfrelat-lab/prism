/*
 * d3d9.c -- what is left of d3d9.dll in C: Direct3DCreate9, and the DLL for LoadLibrary and GetProcAddress.
 *
 * Direct3D 9's objects are src/env/d3d9-com.js, shared with MIRAGE-WIN32 and installed by the `d3d9` environment
 * (src/env/d3d9host.js): every method is a function of the program's, so .kkrieger's _start.cpp calls them through
 * d3d9.h's virtual methods (whose table layout is src/env/com.js's) as it would d3d9.dll's. prism_d3d9_create is that
 * environment's: the IDirect3D9 a program starts from.
 *
 * d3d9.dll reaches the program through prism_system_lookup (src/env/win32-app.c). DirectSound is src/env/dsound.c,
 * for a target that needs it (.kkrieger stops without a sound device).
 */
#include <windows.h>
#include <d3d9.h>
#include <olectl.h>
#include <string.h>

IDirect3D9 *prism_d3d9_create(UINT version);

IDirect3D9 *WINAPI Direct3DCreate9(UINT version)
{
    return version == D3D_SDK_VERSION ? prism_d3d9_create(version) : 0;
}

/* No image codec here: LoadBitmapCore's own "no picture" path runs. */
HRESULT WINAPI CreateStreamOnHGlobal(HGLOBAL h, BOOL del, LPSTREAM *out) { (void)h; (void)del; *out = 0; return E_NOTIMPL; }
HRESULT WINAPI OleLoadPicture(LPSTREAM s, LONG n, BOOL run, REFIID riid, LPVOID *out) { (void)s; (void)n; (void)run; (void)riid; *out = 0; return E_NOTIMPL; }

/* The GUIDs dsound.h and olectl.h declare are src/env/win32-app.c's, defined for every Win32 program. */

/* d3d9.dll, for LoadLibrary and GetProcAddress (src/env/win32-app.c). */
static void *d3d9_lookup(const char *module, const char *name)
{
    if (!_stricmp(module, "d3d9.dll")) {
        if (!name) return (void *)"d3d9.dll";
        if (!strcmp(name, "Direct3DCreate9")) return (void *)Direct3DCreate9;
        return 0;
    }
    return 0;
}
void *(*prism_system_lookup)(const char *module, const char *name) = d3d9_lookup;
