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
void prism_d3d9_gdi(void *get, void *release, void *metrics, void *client, void *fullscreen);

/*
 * IDirect3DSurface9::GetDC's device context, made with GDI's public calls so that any GDI serves (win32-gui.c's, or
 * MIRAGE's under --win32): a memory DC holding a DIB section of the surface's format, 16-bit ones with their masks,
 * the surface's rows copied in at GetDC and back out at ReleaseDC. The DIB is bottom-up: GetObject then reports the
 * positive height Windows does (test_getdc).
 */
static struct { HDC dc; HBITMAP bitmap, old; unsigned char *dib, *bits; int h, pitch, row, dpitch; } prism_surface_dcs[16];

static void surface_dc_copy(int i, int out)
{
    int y;
    for (y = 0; y < prism_surface_dcs[i].h; y++) {
        unsigned char *s = prism_surface_dcs[i].bits + y * prism_surface_dcs[i].pitch;
        unsigned char *d = prism_surface_dcs[i].dib + (prism_surface_dcs[i].h - 1 - y) * prism_surface_dcs[i].dpitch;
        if (out) memcpy(s, d, (size_t)prism_surface_dcs[i].row); else memcpy(d, s, (size_t)prism_surface_dcs[i].row);
    }
}
HDC prism_surface_dc(void *bits, int w, int h, int pitch, int bpp, DWORD r, DWORD g, DWORD b)
{
    struct { BITMAPINFOHEADER h; DWORD masks[3]; } bi;
    void *dib = 0;
    int i;
    for (i = 0; i < 16 && prism_surface_dcs[i].dc; i++) {}
    if (i == 16) return 0;
    memset(&bi, 0, sizeof bi);
    bi.h.biSize = sizeof bi.h; bi.h.biWidth = w; bi.h.biHeight = h; bi.h.biPlanes = 1; bi.h.biBitCount = (WORD)bpp;
    bi.h.biCompression = bpp == 16 ? BI_BITFIELDS : BI_RGB;
    bi.masks[0] = r; bi.masks[1] = g; bi.masks[2] = b;
    prism_surface_dcs[i].bitmap = CreateDIBSection(0, (BITMAPINFO *)&bi, DIB_RGB_COLORS, &dib, 0, 0);
    if (!prism_surface_dcs[i].bitmap || !dib) return 0;
    prism_surface_dcs[i].dc = CreateCompatibleDC(0);
    if (!prism_surface_dcs[i].dc) { DeleteObject(prism_surface_dcs[i].bitmap); return 0; }
    prism_surface_dcs[i].old = SelectObject(prism_surface_dcs[i].dc, prism_surface_dcs[i].bitmap);
    prism_surface_dcs[i].dib = dib; prism_surface_dcs[i].bits = bits; prism_surface_dcs[i].h = h; prism_surface_dcs[i].pitch = pitch;
    prism_surface_dcs[i].row = w * bpp / 8; prism_surface_dcs[i].dpitch = ((w * bpp + 31) >> 3) & ~3;
    surface_dc_copy(i, 0);
    return prism_surface_dcs[i].dc;
}
void prism_surface_dc_release(HDC dc)
{
    int i;
    for (i = 0; i < 16; i++) if (prism_surface_dcs[i].dc == dc && dc) {
        surface_dc_copy(i, 1);
        SelectObject(dc, prism_surface_dcs[i].old);
        DeleteDC(dc);
        DeleteObject(prism_surface_dcs[i].bitmap);
        memset(&prism_surface_dcs[i], 0, sizeof prism_surface_dcs[i]);
    }
}

/* The desktop's display mode, as user32 has it (MIRAGE's under --win32): GetSystemMetrics' screen width (0), height (1). */
static int prism_display(int which) { return GetSystemMetrics(which ? SM_CYSCREEN : SM_CXSCREEN); }

/* A window's client area: its width (0), its height (1); 0 for no window. */
static int prism_client(HWND hwnd, int which)
{
    RECT r;
    if (!hwnd || !GetClientRect(hwnd, &r)) return 0;
    return which ? r.bottom - r.top : r.right - r.left;
}

/*
 * A device going full screen or back, as Wine's test_wndproc and test_device_window_reset see it: the display takes
 * its mode, its window covers the display (unless D3DCREATE_NOWINDOWCHANGES), and Direct3D's own procedure stands
 * before the focus window's until the device is windowed again or released. w is 0 to go back; the window then keeps its place, as on Windows.
 * Not done: the device lost, and its window minimized, when another application is activated.
 */
static struct { HWND focus; WNDPROC proc; int moving; } prism_focus;
/* What Direct3D's own move of the window sends is not the program's to see (test_reset_fullscreen's WM_SIZE). */
static LRESULT CALLBACK prism_focus_proc(HWND h, UINT m, WPARAM w, LPARAM l) 
{
    if (prism_focus.moving) return DefWindowProc(h, m, w, l);
    return prism_focus.proc ? prism_focus.proc(h, m, w, l) : 0;
}
static int prism_fullscreen(HWND window, HWND focus, int w, int h, int keep)
{
    DEVMODE mode;
    if (prism_focus.focus && (!w || prism_focus.focus != focus)) {
        if (GetWindowLong(prism_focus.focus, GWL_WNDPROC) == (LONG)prism_focus_proc) SetWindowLong(prism_focus.focus, GWL_WNDPROC, (LONG)prism_focus.proc);
        prism_focus.focus = 0;
    }
    if (!w) { ChangeDisplaySettings(0, 0); return 0; }
    memset(&mode, 0, sizeof mode);
    mode.dmSize = sizeof mode; mode.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT; mode.dmPelsWidth = (DWORD)w; mode.dmPelsHeight = (DWORD)h;
    if (!prism_focus.focus && focus) {
        prism_focus.proc = (WNDPROC)GetWindowLong(focus, GWL_WNDPROC);
        SetWindowLong(focus, GWL_WNDPROC, (LONG)prism_focus_proc);
        prism_focus.focus = focus;
    }
    if (!keep) {
        prism_focus.moving = 1;
        SetWindowPos(window, HWND_TOPMOST, 0, 0, w, h, SWP_SHOWWINDOW | SWP_NOACTIVATE);
        prism_focus.moving = 0;
    }
    ChangeDisplaySettings(&mode, CDS_FULLSCREEN);         /* last: MIRAGE keeps the mode in its main window's size */
    return 1;
}

IDirect3D9 *WINAPI Direct3DCreate9(UINT version)
{
    if (version != D3D_SDK_VERSION) return 0;
    prism_d3d9_gdi((void *)prism_surface_dc, (void *)prism_surface_dc_release, (void *)prism_display, (void *)prism_client, (void *)prism_fullscreen);
    return prism_d3d9_create(version);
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
