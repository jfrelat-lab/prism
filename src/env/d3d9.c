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
/*
 * Direct3DShaderValidatorCreate9, d3d9.dll's undocumented export (D3DX hands it shaders to check). Wine 8.0's is what
 * is reproduced, as its device test observes it: one static object whose Begin, Instruction and End accept anything
 * without calling back, and whose Release leaves 1 reference.
 */
typedef struct prism_shader_validator { const void *vtbl; } prism_shader_validator;
static HRESULT WINAPI validator_QueryInterface(prism_shader_validator *v, REFIID iid, void **out) { (void)v; (void)iid; *out = 0; return E_NOINTERFACE; }
static ULONG WINAPI validator_AddRef(prism_shader_validator *v) { (void)v; return 2; }
static ULONG WINAPI validator_Release(prism_shader_validator *v) { (void)v; return 1; }
static HRESULT WINAPI validator_Begin(prism_shader_validator *v, void *cb, void *context, DWORD_PTR arg3) { (void)v; (void)cb; (void)context; (void)arg3; return S_OK; }
static HRESULT WINAPI validator_Instruction(prism_shader_validator *v, const char *file, int line, const DWORD *tokens, unsigned int count)
{ (void)v; (void)file; (void)line; (void)tokens; (void)count; return S_OK; }
static HRESULT WINAPI validator_End(prism_shader_validator *v) { (void)v; return S_OK; }
static const struct {
    HRESULT (WINAPI *QueryInterface)(prism_shader_validator *, REFIID, void **);
    ULONG (WINAPI *AddRef)(prism_shader_validator *);
    ULONG (WINAPI *Release)(prism_shader_validator *);
    HRESULT (WINAPI *Begin)(prism_shader_validator *, void *, void *, DWORD_PTR);
    HRESULT (WINAPI *Instruction)(prism_shader_validator *, const char *, int, const DWORD *, unsigned int);
    HRESULT (WINAPI *End)(prism_shader_validator *);
} validator_vtbl = { validator_QueryInterface, validator_AddRef, validator_Release, validator_Begin, validator_Instruction, validator_End };
static prism_shader_validator shader_validator = { &validator_vtbl };

void *WINAPI Direct3DShaderValidatorCreate9(void) { return &shader_validator; }

static void *d3d9_lookup(const char *module, const char *name)
{
    if (!_stricmp(module, "d3d9.dll")) {
        if (!name) return (void *)"d3d9.dll";
        if (!strcmp(name, "Direct3DCreate9")) return (void *)Direct3DCreate9;
        if (!strcmp(name, "Direct3DShaderValidatorCreate9")) return (void *)Direct3DShaderValidatorCreate9;
        return 0;
    }
    return 0;
}
void *(*prism_system_lookup)(const char *module, const char *name) = d3d9_lookup;
