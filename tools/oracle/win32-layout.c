#include <stdio.h>
#include <stddef.h>
#include <windows.h>
#include <initguid.h>
#include <d3d9.h>
#define P(T) printf("%s %u\n", #T, (unsigned)sizeof(T))
#define O(T, f) printf("%s.%s %u\n", #T, #f, (unsigned)offsetof(T, f))
int main(void) {
  P(DEVMODEW); O(DEVMODEW, dmFields); O(DEVMODEW, dmPosition); O(DEVMODEW, dmDisplayFixedOutput); O(DEVMODEW, dmColor); O(DEVMODEW, dmFormName); O(DEVMODEW, dmBitsPerPel); O(DEVMODEW, dmDisplayFlags); O(DEVMODEW, dmPanningHeight);
  P(DEVMODEA); O(DEVMODEA, dmPelsWidth); O(DEVMODEA, dmDisplayFrequency);
  P(DISPLAY_DEVICEW); O(DISPLAY_DEVICEW, StateFlags); P(DISPLAY_DEVICEA); O(DISPLAY_DEVICEA, DeviceKey);
  P(DIBSECTION); O(DIBSECTION, dsBmih); O(DIBSECTION, dshSection);
  P(CURSORINFO); P(MONITORINFOEXA); P(MONITORINFOEXW); P(WINDOWPOS); P(EXCEPTION_RECORD); P(EXCEPTION_POINTERS);
  P(D3DMATRIX); O(D3DMATRIX, _11); O(D3DMATRIX, _44); O(D3DMATRIX, m);
  P(D3DDISPLAYMODEEX); P(D3DDISPLAYMODEFILTER); P(D3DPRESENTSTATS); O(D3DPRESENTSTATS, SyncQPCTime); P(LUID);
  printf("S_PRESENT_OCCLUDED %lx E_NOTIMPL %lx D3DSTREAMSOURCE_INSTANCEDATA %x D3DFMT_MULTI2_ARGB8 %x\n", (unsigned long)S_PRESENT_OCCLUDED, (unsigned long)E_NOTIMPL, (unsigned)D3DSTREAMSOURCE_INSTANCEDATA, (unsigned)D3DFMT_MULTI2_ARGB8);
  printf("D3DQUERYTYPE_MEMORYPRESSURE %d D3DMULTISAMPLE_16_SAMPLES %d D3DDISPLAYROTATION_270 %d D3DCOMPOSERECTS_NEG %d\n", D3DQUERYTYPE_MEMORYPRESSURE, D3DMULTISAMPLE_16_SAMPLES, D3DDISPLAYROTATION_270, D3DCOMPOSERECTS_NEG);
  printf("IID_IDirect3DDevice9Ex %08lx-%04x\n", (unsigned long)IID_IDirect3DDevice9Ex.Data1, IID_IDirect3DDevice9Ex.Data2);
  return 0;
}
