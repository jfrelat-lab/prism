// d3d9-com.js — Direct3D 9 (and 8) and D3DX's objects, written once for every host: PRISM's `d3d9` environment
// (src/env/d3d9host.js, for a program compiled from C or C++) and MIRAGE-WIN32's d3d9.dll, d3d8.dll, d3dx9_NN.dll
// and dx8vb.dll (its src/win32/d3d9.js keeps the DLLs' stubs, ordinals and export tables and calls these).
//
// What a program holds is a pointer into its memory to a vtable (the host's: `host.method` makes an entry for
// each method); what stands behind it is a JavaScript object here, and behind that a handle of the DEVICE MODEL:
// src/env/d3d9.js on WebGL 2 in a page, or recordD3D9() below headless, which answers as a device would and
// draws nothing. The model never reads the program's memory: what a method points to is read here, on the
// guest interface (src/runtime/guest.js), and handed over as typed arrays.
//
// MEMORY. Every texture level, surface and buffer a program locks has its bytes in the program's memory (the
// STORE, made at its first lock and kept, `host.alloc`'s): a lock hands out a pointer into it, so what a
// program wrote is there when it reads it back, headless too. At an unlock only what was locked goes to the
// model (a rectangle, a buffer's range; nothing for D3DLOCK_READONLY); a render target's pixels are the
// model's, read back into its store when it is locked. A D3DPOOL_SYSTEMMEM or SCRATCH resource has no model
// object: the program only copies to and from it.
//
// Layouts are d3d9.h's, d3d8.h's and d3dx9*.h's (Wine's include/ the oracle): the vtables' orders, the
// structures, the HRESULTs. Pointers are host.ptr.size bytes (8 for MIRAGE's x64), where a structure holds one.
//
// Moved from MIRAGE's src/win32/d3d9.js at 03fcc5e, with what PRISM's src/env/d3d9.c did that it did not:
// stores read back headless, volume textures, cube surfaces, UpdateSurface, ColorFill and StretchRect between
// stores, the device's own record of its states for the Get methods.

import { d3dxMath, d3dxVectorMath } from './d3dx-math.js';
import { blockOf, sizeChecked, decodeBlocks } from './d3d9-blocks.js';

export const S_OK = 0;
const E_NOINTERFACE = 0x80004002, E_FAIL = 0x80004005, E_NOTIMPL = 0x80004001;
const D3DERR_INVALIDCALL = 0x8876086c, D3DERR_NOTAVAILABLE = 0x8876086a, D3DERR_NOTFOUND = 0x88760866, D3DERR_MOREDATA = 0x88760867, D3DERR_DEVICENOTRESET = 0x88760869;
const SPD_IUNKNOWN = 1;

/*
 * A fresh device's states, as GetRenderState/GetTextureStageState/GetSamplerState read them after CreateDevice:
 * measured by tools/oracle/d3d9defaults.c under Wine 8.0 (goldens/d3d9-defaults-wine.txt; tools/gate-d3d9-stateblock.mjs),
 * with DXVK 1.10.3 as a second opinion that agrees on all but the last two below. Render states not listed read 0.
 * Two follow the device rather than a table: D3DRS_ZENABLE is 1 with an automatic depth buffer and 0 without,
 * and D3DRS_POINTSIZE_MAX is the caps' MaxPointSize (DXVK: 64.0 whatever its caps). D3DRS_DEBUGMONITORTOKEN
 * reads 0xbaadcafe in Wine, 0 in DXVK. Wine's are kept: its tests pass on Windows.
 */
const RS_DEFAULTS = [[8, 0x3], [9, 0x2], [14, 0x1], [16, 0x1], [19, 0x2], [20, 0x1], [22, 0x3], [23, 0x4], [25, 0x8], [37, 0x3f800000], [38, 0x3f800000], [53, 0x1], [54, 0x1], [55, 0x1], [56, 0x8], [58, 0xffffffff], [59, 0xffffffff], [60, 0xffffffff], [136, 0x1], [137, 0x1], [141, 0x1], [142, 0x1], [145, 0x1], [146, 0x2], [154, 0x3f800000], [155, 0x3f800000], [158, 0x3f800000], [161, 0x1], [162, 0xffffffff], [165, 0xbaadcafe], [168, 0xf], [171, 0x1], [172, 0x3], [173, 0x1], [178, 0x3f800000], [179, 0x3f800000], [182, 0x3f800000], [186, 0x1], [187, 0x1], [188, 0x1], [189, 0x8], [190, 0xf], [191, 0xf], [192, 0xf], [193, 0xffffffff], [207, 0x2], [208, 0x1], [209, 0x1]];
const RS_ZENABLE = 7, RS_POINTSIZE_MAX = 166, CAPS_MAXPOINTSIZE = 176, CAPS_MAXUSERCLIPPLANES = 164;
// Every stage: COLOROP DISABLE, COLORARG1 TEXTURE, COLORARG2 CURRENT, ALPHAOP DISABLE, ALPHAARG1 TEXTURE,
// ALPHAARG2 CURRENT, COLORARG0/ALPHAARG0/RESULTARG CURRENT; stage 0's ops MODULATE and SELECTARG1; TEXCOORDINDEX the stage.
const TSS_DEFAULTS = [[1, 1], [2, 2], [3, 1], [4, 1], [5, 2], [6, 1], [26, 1], [27, 1], [28, 1]];
const TSS_STAGE0 = [[1, 4], [4, 2]], TSS_TEXCOORDINDEX = 11;
// Every sampler, the vertex texture samplers included: ADDRESSU/V/W WRAP, MAGFILTER/MINFILTER POINT, MAXANISOTROPY 1.
const SS_DEFAULTS = [[1, 1], [2, 1], [3, 1], [5, 1], [6, 1], [10, 1]];
const SAMPLERS = [...Array(16).keys(), 257, 258, 259, 260];
const USAGE_AUTOGENMIPMAP = 0x400, LOCK_READONLY = 0x10, LOCK_NO_DIRTY_UPDATE = 0x8000, USAGE_DYNAMIC = 0x200, POOL_MANAGED = 1;
const USAGE_RENDERTARGET = 1, USAGE_DEPTHSTENCIL = 2;
const DEPTH_FORMATS = new Set([70, 71, 75, 77, 79, 80, 82, 83]);   // D16_LOCKABLE D32 D15S1 D24S8 D24X8 D24X4S4 D16 D32F_LOCKABLE D24FS8
/*
 * What Windows refuses at creation (test_resource_access): a render target or depth stencil outside the default
 * pool or made dynamic, a depth-stencil texture (the adapter reports no depth format as a texture), and a block
 * format as a render target. A format the model lacks is left to the model, which records it.
 */
// WRITEONLY is a buffer's usage: a texture with it is refused (test_lockrect_invalid)
const badTexture = (usage, fmt, pool) => !!(usage & 8) || ((usage & (USAGE_RENDERTARGET | USAGE_DEPTHSTENCIL)) && (pool || (usage & USAGE_DYNAMIC)))
  || (usage & USAGE_DEPTHSTENCIL) || DEPTH_FORMATS.has(fmt) || ((usage & USAGE_RENDERTARGET) && !!blockOf(fmt));
// GetDC's formats: bits per pixel and, for 16 bits, the red, green and blue masks of the DIB section (test_getdc)
const DC_FORMATS = { 20: [24, 0, 0, 0], 21: [32, 0, 0, 0], 22: [32, 0, 0, 0], 23: [16, 0xf800, 0x7e0, 0x1f], 24: [16, 0x7c00, 0x3e0, 0x1f], 25: [16, 0x7c00, 0x3e0, 0x1f] };
// An AUTOGENMIPMAP texture shows the program one level, its others the model's to make: it takes 0 or 1 levels and
// no SYSTEMMEM pool (test_mipmap_gen). Volumes do not generate.
const badAutogen = (usage, levels, pool) => !!(usage & USAGE_AUTOGENMIPMAP) && (levels > 1 || pool === 2);
// RGB formats as [read(bytes, at, rgba), write(bytes, at, rgba)], little-endian as D3D lays them out
const u16 = (b, i) => b[i] | (b[i + 1] << 8), put16 = (b, i, v) => { b[i] = v & 255; b[i + 1] = v >> 8; };
const x5 = (v) => (v << 3) | (v >> 2), x6 = (v) => (v << 2) | (v >> 4), x4 = (v) => v * 17;
const RGB_FORMATS = {
  20: [(b, i, p) => { p[0] = b[i + 2]; p[1] = b[i + 1]; p[2] = b[i]; p[3] = 255; }, (b, i, p) => { b[i] = p[2]; b[i + 1] = p[1]; b[i + 2] = p[0]; }],
  21: [(b, i, p) => { p[0] = b[i + 2]; p[1] = b[i + 1]; p[2] = b[i]; p[3] = b[i + 3]; }, (b, i, p) => { b[i] = p[2]; b[i + 1] = p[1]; b[i + 2] = p[0]; b[i + 3] = p[3]; }],
  22: [(b, i, p) => { p[0] = b[i + 2]; p[1] = b[i + 1]; p[2] = b[i]; p[3] = 255; }, (b, i, p) => { b[i] = p[2]; b[i + 1] = p[1]; b[i + 2] = p[0]; b[i + 3] = 255; }],
  23: [(b, i, p) => { const v = u16(b, i); p[0] = x5(v >> 11); p[1] = x6((v >> 5) & 63); p[2] = x5(v & 31); p[3] = 255; },
    (b, i, p) => put16(b, i, ((p[0] >> 3) << 11) | ((p[1] >> 2) << 5) | (p[2] >> 3))],
  24: [(b, i, p) => { const v = u16(b, i); p[0] = x5((v >> 10) & 31); p[1] = x5((v >> 5) & 31); p[2] = x5(v & 31); p[3] = 255; },
    (b, i, p) => put16(b, i, 0x8000 | ((p[0] >> 3) << 10) | ((p[1] >> 3) << 5) | (p[2] >> 3))],
  25: [(b, i, p) => { const v = u16(b, i); p[0] = x5((v >> 10) & 31); p[1] = x5((v >> 5) & 31); p[2] = x5(v & 31); p[3] = v & 0x8000 ? 255 : 0; },
    (b, i, p) => put16(b, i, (p[3] >= 128 ? 0x8000 : 0) | ((p[0] >> 3) << 10) | ((p[1] >> 3) << 5) | (p[2] >> 3))],
  26: [(b, i, p) => { const v = u16(b, i); p[0] = x4((v >> 8) & 15); p[1] = x4((v >> 4) & 15); p[2] = x4(v & 15); p[3] = x4(v >> 12); },
    (b, i, p) => put16(b, i, ((p[3] >> 4) << 12) | ((p[0] >> 4) << 8) | ((p[1] >> 4) << 4) | (p[2] >> 4))],
};
const badBuffer = (usage, pool) => pool === 3 || !!(usage & (USAGE_RENDERTARGET | USAGE_DEPTHSTENCIL));
// a float as IEEE half bits, rounded to nearest even
const f32b = new Float32Array(1), u32b = new Uint32Array(f32b.buffer);
function halfBits(v) {
  f32b[0] = v; const x = u32b[0], sign = (x >>> 16) & 0x8000, e = (x >>> 23) & 255, m = x & 0x7fffff;
  if (e === 255) return sign | 0x7c00 | (m ? 0x200 : 0);
  const he = e - 112;
  if (he >= 31) return sign | 0x7c00;
  if (he <= 0) { if (he < -10) return sign; const mm = (m | 0x800000) >>> (1 - he); return sign | ((mm >>> 13) + ((mm >>> 12) & 1 && ((mm & 0x1fff) !== 0x1000 || (mm >>> 13) & 1) ? 1 : 0)); }
  const r = (he << 10) | (m >>> 13), rest = m & 0x1fff;
  return sign | (r + (rest > 0x1000 || (rest === 0x1000 && (r & 1)) ? 1 : 0));
}
// a multisample type CheckDeviceMultiSampleType does not offer, or a quality past its one level (test_checkdevicemultisampletype)
const badSamples = (ms, q) => ms > 1 || (ms === 1 && q > 0);
const hosted = (pool) => pool !== 2 && pool !== 3;           // not D3DPOOL_SYSTEMMEM, not D3DPOOL_SCRATCH
// A vertex or index buffer, or a texture, in D3DPOOL_SYSTEMMEM can be drawn from (test_sysmem_draw, test_mipmap_upload);
// only a SCRATCH one cannot.
const hostedBuffer = (pool) => pool !== 3;

/*
 * The declaration an FVF stands for, as the runtime builds it (device.c's fvf_to_decl_tests): position, blend weights,
 * blend indices, normal, point size, diffuse, specular, texture coordinates, packed in that order. The last beta is
 * the blend indices when LASTBETA_UBYTE4 or LASTBETA_D3DCOLOR is set, or with XYZB5; XYZB2 with LASTBETA_D3DCOLOR has
 * a D3DCOLOR weight and UBYTE4 indices.
 */
function declOfFvf(fvf) {
  const FLOAT = [0, 0, 1, 2, 3], SIZE = [4, 8, 12, 16, 4, 4], els = [], pos = fvf & 0x400e, B = fvf & 0xe, color = fvf & 0x8000;
  let at = 0;
  const add = (type, usage, usageIndex = 0) => { els.push({ offset: at, type, usage, usageIndex }); at += SIZE[type]; };
  if (pos) add(pos === 4 || pos === 0x4002 ? 3 : 2, pos === 4 ? 9 : 0);
  if (B > 4) {
    const idx = (fvf & 0x1000) || color || B === 0xe, n = (B - 4) / 2 - (idx ? 1 : 0), b2c = B === 8 && color;
    if (n > 0) add(b2c ? 4 : FLOAT[n], 1);
    if (idx) add((fvf & 0x1000) || b2c ? 5 : color ? 4 : 0, 2);
  }
  if (fvf & 0x10) add(2, 3);
  if (fvf & 0x20) add(0, 4);
  if (fvf & 0x40) add(4, 10, 0);
  if (fvf & 0x80) add(4, 10, 1);
  for (let i = 0; i < ((fvf >> 8) & 0xf); i++) add([1, 2, 3, 0][(fvf >> (16 + 2 * i)) & 3], 5, i);
  return els;
}
/** The FVF GetFVF answers after SetVertexDeclaration: XYZ or XYZRHW from a position element, else 0. */
function fvfOfDecl(bytes) {
  for (let i = 0; 8 * i + 8 <= bytes.length && bytes[8 * i] !== 0xff; i++) {
    const [type, , usage, index] = bytes.subarray(8 * i + 4, 8 * i + 8);
    if (index === 0 && usage === 0 && type === 2) return 2;
    if (index === 0 && usage === 9 && type === 3) return 4;
  }
  return 0;
}

// ---- the vtables ------------------------------------------------------------------------------------
// Each method's name and the signature of its arguments after `this` (a digit: that many 32-bit words;
// otherwise letters, f a float by value): MIRAGE's stubs decode the stack by them.
const UNK = 'QueryInterface:2 AddRef:0 Release:0';
const RES = `${UNK} GetDevice:1 SetPrivateData:4 GetPrivateData:3 FreePrivateData:1 SetPriority:1 GetPriority:0 PreLoad:0 GetType:0`;
const BASETEX = `${RES} SetLOD:1 GetLOD:0 GetLevelCount:0 SetAutoGenFilterType:1 GetAutoGenFilterType:0 GenerateMipSubLevels:0`;
export const VTABLES = {
  IDirect3D9: `${UNK} RegisterSoftwareDevice:1 GetAdapterCount:0 GetAdapterIdentifier:3 GetAdapterModeCount:2 EnumAdapterModes:4
    GetAdapterDisplayMode:2 CheckDeviceType:5 CheckDeviceFormat:6 CheckDeviceMultiSampleType:6 CheckDepthStencilMatch:5
    CheckDeviceFormatConversion:4 GetDeviceCaps:3 GetAdapterMonitor:1 CreateDevice:6`,
  IDirect3DDevice9: `${UNK} TestCooperativeLevel:0 GetAvailableTextureMem:0 EvictManagedResources:0 GetDirect3D:1 GetDeviceCaps:1
    GetDisplayMode:2 GetCreationParameters:1 SetCursorProperties:3 SetCursorPosition:3 ShowCursor:1 CreateAdditionalSwapChain:2
    GetSwapChain:2 GetNumberOfSwapChains:0 Reset:1 Present:4 GetBackBuffer:4 GetRasterStatus:2 SetDialogBoxMode:1 SetGammaRamp:3
    GetGammaRamp:2 CreateTexture:8 CreateVolumeTexture:9 CreateCubeTexture:7 CreateVertexBuffer:6 CreateIndexBuffer:6
    CreateRenderTarget:8 CreateDepthStencilSurface:8 UpdateSurface:4 UpdateTexture:2 GetRenderTargetData:2 GetFrontBufferData:2
    StretchRect:5 ColorFill:3 CreateOffscreenPlainSurface:6 SetRenderTarget:2 GetRenderTarget:2 SetDepthStencilSurface:1
    GetDepthStencilSurface:1 BeginScene:0 EndScene:0 Clear:upuufu SetTransform:2 GetTransform:2 MultiplyTransform:2 SetViewport:1
    GetViewport:1 SetMaterial:1 GetMaterial:1 SetLight:2 GetLight:2 LightEnable:2 GetLightEnable:2 SetClipPlane:2 GetClipPlane:2
    SetRenderState:2 GetRenderState:2 CreateStateBlock:2 BeginStateBlock:0 EndStateBlock:1 SetClipStatus:1 GetClipStatus:1
    GetTexture:2 SetTexture:2 GetTextureStageState:3 SetTextureStageState:3 GetSamplerState:3 SetSamplerState:3 ValidateDevice:1
    SetPaletteEntries:2 GetPaletteEntries:2 SetCurrentTexturePalette:1 GetCurrentTexturePalette:1 SetScissorRect:1 GetScissorRect:1
    SetSoftwareVertexProcessing:1 GetSoftwareVertexProcessing:0 SetNPatchMode:f GetNPatchMode:0 DrawPrimitive:3
    DrawIndexedPrimitive:6 DrawPrimitiveUP:4 DrawIndexedPrimitiveUP:8 ProcessVertices:6 CreateVertexDeclaration:2
    SetVertexDeclaration:1 GetVertexDeclaration:1 SetFVF:1 GetFVF:1 CreateVertexShader:2 SetVertexShader:1 GetVertexShader:1
    SetVertexShaderConstantF:3 GetVertexShaderConstantF:3 SetVertexShaderConstantI:3 GetVertexShaderConstantI:3
    SetVertexShaderConstantB:3 GetVertexShaderConstantB:3 SetStreamSource:4 GetStreamSource:4 SetStreamSourceFreq:2
    GetStreamSourceFreq:2 SetIndices:1 GetIndices:1 CreatePixelShader:2 SetPixelShader:1 GetPixelShader:1 SetPixelShaderConstantF:3
    GetPixelShaderConstantF:3 SetPixelShaderConstantI:3 GetPixelShaderConstantI:3 SetPixelShaderConstantB:3 GetPixelShaderConstantB:3
    DrawRectPatch:3 DrawTriPatch:3 DeletePatch:1 CreateQuery:2`,
  IDirect3DTexture9: `${BASETEX} GetLevelDesc:2 GetSurfaceLevel:2 LockRect:4 UnlockRect:1 AddDirtyRect:1`,
  IDirect3DCubeTexture9: `${BASETEX} GetLevelDesc:2 GetCubeMapSurface:3 LockRect:5 UnlockRect:2 AddDirtyRect:2`,
  IDirect3DVolumeTexture9: `${BASETEX} GetLevelDesc:2 GetVolumeLevel:2 LockBox:4 UnlockBox:1 AddDirtyBox:1`,
  IDirect3DVolume9: `${UNK} GetDevice:1 SetPrivateData:4 GetPrivateData:3 FreePrivateData:1 GetContainer:2 GetDesc:1 LockBox:3 UnlockBox:0`,
  IDirect3DSurface9: `${RES} GetContainer:2 GetDesc:1 LockRect:3 UnlockRect:0 GetDC:1 ReleaseDC:1`,
  IDirect3DSwapChain9: `${UNK} Present:5 GetFrontBufferData:1 GetBackBuffer:3 GetRasterStatus:1 GetDisplayMode:1 GetDevice:1 GetPresentParameters:1`,
  IDirect3DVertexBuffer9: `${RES} Lock:4 Unlock:0 GetDesc:1`,
  IDirect3DIndexBuffer9: `${RES} Lock:4 Unlock:0 GetDesc:1`,
  IDirect3DVertexShader9: `${UNK} GetDevice:1 GetFunction:2`,
  IDirect3DPixelShader9: `${UNK} GetDevice:1 GetFunction:2`,
  IDirect3DVertexDeclaration9: `${UNK} GetDevice:1 GetDeclaration:2`,
  IDirect3DQuery9: `${UNK} GetDevice:1 GetType:0 GetDataSize:0 Issue:1 GetData:3`,
  IDirect3DStateBlock9: `${UNK} GetDevice:1 Capture:0 Apply:0`,
  ID3DXBuffer: `${UNK} GetBufferPointer:0 GetBufferSize:0`,
  ID3DXConstantTable: `${UNK} GetBufferPointer:0 GetBufferSize:0 GetDesc:1 GetConstantDesc:3 GetSamplerIndex:1 GetConstant:2
    GetConstantByName:2 GetConstantElement:2 SetDefaults:1 SetValue:4 SetBool:3 SetBoolArray:4 SetInt:3 SetIntArray:4 SetFloat:ppf
    SetFloatArray:4 SetVector:3 SetVectorArray:4 SetMatrix:3 SetMatrixArray:4 SetMatrixPointerArray:4 SetMatrixTranspose:3
    SetMatrixTransposeArray:4 SetMatrixTransposePointerArray:4`,
  ID3DXMesh: `${UNK} DrawSubset:1 GetNumFaces:0 GetNumVertices:0 GetFVF:0 GetDeclaration:1 GetNumBytesPerVertex:0 GetOptions:0
    GetDevice:1 CloneMeshFVF:4 CloneMesh:4 GetVertexBuffer:1 GetIndexBuffer:1 LockVertexBuffer:2 UnlockVertexBuffer:0
    LockIndexBuffer:2 UnlockIndexBuffer:0 GetAttributeTable:2 ConvertPointRepsToAdjacency:2 ConvertAdjacencyToPointReps:2
    GenerateAdjacency:fp UpdateSemantics:1 LockAttributeBuffer:2 UnlockAttributeBuffer:0 Optimize:6 OptimizeInplace:5
    SetAttributeTable:2`,
  ID3DXTextureShader: `${UNK} GetFunction:1 GetConstantBuffer:1 GetDesc:1 GetConstantDesc:3 GetConstant:2 GetConstantByName:2
    GetConstantElement:2 SetDefaults:0 SetValue:3 SetBool:2 SetBoolArray:3 SetInt:2 SetIntArray:3 SetFloat:pf SetFloatArray:3
    SetVector:2 SetVectorArray:3 SetMatrix:2 SetMatrixArray:3 SetMatrixPointerArray:3 SetMatrixTranspose:2
    SetMatrixTransposeArray:3 SetMatrixTransposePointerArray:3`,
  ID3DXSkinInfo: `${UNK} SetBoneInfluence:4 SetBoneVertexInfluence:uuf GetNumBoneInfluences:1 GetBoneInfluence:3
    GetBoneVertexInfluence:4 GetMaxVertexInfluences:1 GetNumBones:0 FindBoneVertexInfluenceIndex:3 GetMaxFaceInfluences:3
    SetMinBoneInfluence:f GetMinBoneInfluence:0 SetBoneName:2 GetBoneName:1 SetBoneOffsetMatrix:2 GetBoneOffsetMatrix:1
    Clone:1 Remap:2 SetFVF:1 SetDeclaration:1 GetFVF:0 GetDeclaration:1 UpdateSkinnedMesh:4 ConvertToBlendedMesh:10
    ConvertToIndexedBlendedMesh:11`,
  ID3DXMatrixStack: `${UNK} Pop:0 Push:0 LoadIdentity:0 LoadMatrix:1 MultMatrix:1 MultMatrixLocal:1 RotateAxis:pf RotateAxisLocal:pf
    RotateYawPitchRoll:fff RotateYawPitchRollLocal:fff Scale:fff ScaleLocal:fff Translate:fff TranslateLocal:fff GetTop:0`,
};
/*
 * Direct3D 8's interfaces (d3d8.h, Wine's include/ the oracle): the same device model under other vtables.
 * Their methods translate what differs -- D3DPRESENT_PARAMETERS without MultiSampleQuality, D3DCAPS8 and
 * D3DADAPTER_IDENTIFIER8 shorter, the sampler states still texture stage states, a vertex shader handle
 * that is an FVF, SetIndices' base vertex index -- and call Direct3D 9's (IMPL8 below). GameMaker 8's
 * runner (2009; the Undertale demo) draws with them, fixed function and textures.
 */
const BASETEX8 = `${RES} SetLOD:1 GetLOD:0 GetLevelCount:0`;
Object.assign(VTABLES, {
  IDirect3D8: `${UNK} RegisterSoftwareDevice:1 GetAdapterCount:0 GetAdapterIdentifier:3 GetAdapterModeCount:1 EnumAdapterModes:3
    GetAdapterDisplayMode:2 CheckDeviceType:5 CheckDeviceFormat:6 CheckDeviceMultiSampleType:5 CheckDepthStencilMatch:5
    GetDeviceCaps:3 GetAdapterMonitor:1 CreateDevice:6`,
  IDirect3DDevice8: `${UNK} TestCooperativeLevel:0 GetAvailableTextureMem:0 ResourceManagerDiscardBytes:1 GetDirect3D:1 GetDeviceCaps:1
    GetDisplayMode:1 GetCreationParameters:1 SetCursorProperties:3 SetCursorPosition:3 ShowCursor:1 CreateAdditionalSwapChain:2
    Reset:1 Present:4 GetBackBuffer:3 GetRasterStatus:1 SetGammaRamp:2 GetGammaRamp:1 CreateTexture:7 CreateVolumeTexture:8
    CreateCubeTexture:6 CreateVertexBuffer:5 CreateIndexBuffer:5 CreateRenderTarget:6 CreateDepthStencilSurface:5
    CreateImageSurface:4 CopyRects:5 UpdateTexture:2 GetFrontBuffer:1 SetRenderTarget:2 GetRenderTarget:1
    GetDepthStencilSurface:1 BeginScene:0 EndScene:0 Clear:upuufu SetTransform:2 GetTransform:2 MultiplyTransform:2
    SetViewport:1 GetViewport:1 SetMaterial:1 GetMaterial:1 SetLight:2 GetLight:2 LightEnable:2 GetLightEnable:2
    SetClipPlane:2 GetClipPlane:2 SetRenderState:2 GetRenderState:2 BeginStateBlock:0 EndStateBlock:1 ApplyStateBlock:1
    CaptureStateBlock:1 DeleteStateBlock:1 CreateStateBlock:2 SetClipStatus:1 GetClipStatus:1 GetTexture:2 SetTexture:2
    GetTextureStageState:3 SetTextureStageState:3 ValidateDevice:1 GetInfo:3 SetPaletteEntries:2 GetPaletteEntries:2
    SetCurrentTexturePalette:1 GetCurrentTexturePalette:1 DrawPrimitive:3 DrawIndexedPrimitive:5 DrawPrimitiveUP:4
    DrawIndexedPrimitiveUP:8 ProcessVertices:5 CreateVertexShader:4 SetVertexShader:1 GetVertexShader:1 DeleteVertexShader:1
    SetVertexShaderConstant:3 GetVertexShaderConstant:3 GetVertexShaderDeclaration:3 GetVertexShaderFunction:3
    SetStreamSource:3 GetStreamSource:3 SetIndices:2 GetIndices:2 CreatePixelShader:2 SetPixelShader:1 GetPixelShader:1
    DeletePixelShader:1 SetPixelShaderConstant:3 GetPixelShaderConstant:3 GetPixelShaderFunction:3 DrawRectPatch:3
    DrawTriPatch:3 DeletePatch:1`,
  IDirect3DTexture8: `${BASETEX8} GetLevelDesc:2 GetSurfaceLevel:2 LockRect:4 UnlockRect:1 AddDirtyRect:1`,
  IDirect3DCubeTexture8: `${BASETEX8} GetLevelDesc:2 GetCubeMapSurface:3 LockRect:5 UnlockRect:2 AddDirtyRect:2`,
  IDirect3DSurface8: `${UNK} GetDevice:1 SetPrivateData:4 GetPrivateData:3 FreePrivateData:1 GetContainer:2 GetDesc:1 LockRect:3 UnlockRect:0`,
  IDirect3DSwapChain8: `${UNK} Present:4 GetBackBuffer:3`,
  IDirect3DVertexBuffer8: `${RES} Lock:4 Unlock:0 GetDesc:1`,
  IDirect3DIndexBuffer8: `${RES} Lock:4 Unlock:0 GetDesc:1`,
});
/** Each interface's methods, in table order: [name, signature]. */
export const METHODS = Object.fromEntries(Object.entries(VTABLES).map(([i, s]) => [i, s.trim().split(/\s+/).map((t) => t.split(':'))]));
/** A method's signature as MIRAGE's stubs read it, `this` first. */
export const sigOf = (s) => 'p' + (/^\d+$/.test(s) ? 'u'.repeat(+s) : s);

// ---- formats, vertices, texels ---------------------------------------------------------------------
// Bytes a pixel of a D3DFORMAT takes (d3d9types.h's numbers); 4 for any other.
const BPP = { 20: 3, 21: 4, 22: 4, 23: 2, 24: 2, 25: 2, 26: 2, 28: 1, 31: 4, 32: 4, 33: 4, 34: 4, 35: 4, 36: 8, 41: 1, 50: 1, 51: 2,
  60: 2, 63: 4, 64: 4, 67: 4, 70: 2, 71: 4, 75: 4, 77: 4, 80: 2, 81: 2, 101: 2, 102: 4, 110: 8, 111: 2, 112: 4, 113: 8, 114: 4, 115: 8, 116: 16 };
export const bpp = (format) => BPP[format] || 4;
// A level of a block format (DXTn, ATI1/2, YUY2/UYVY) is rows of blocks: its pitch is a row of them, a rectangle in it
// starts at the block that holds its corner.
// ATI1/ATI2's broken pitch is a byte a texel (d3d9-blocks.js): their rows of blocks are four rows apart.
const broken = (format) => !!blockOf(format)?.[4];
const rowBytes = (format, w) => { const b = blockOf(format); return b && !b[4] ? Math.ceil(w / b[1]) * b[3] : w * (b ? 1 : bpp(format)); };
// ...and a surface's rows start on 4 bytes, as programs that skip the Pitch count on (device.c test_surface_alignment)
const pitchOf = (format, w) => (blockOf(format) ? rowBytes(format, w) : (rowBytes(format, w) + 3) & ~3);
const rowsOf = (format, h) => { const b = blockOf(format); return b && !b[4] ? Math.ceil(h / b[2]) : h; };
const offsetOf = (format, pitch, x, y) => { const b = blockOf(format); return b && !b[4] ? Math.floor(y / b[2]) * pitch + Math.floor(x / b[1]) * b[3] : y * pitch + x * (b ? 1 : bpp(format)); };
// the distance between two rows of blocks, as the model's decoder takes it
const blockPitch = (format, pitch) => (broken(format) ? 4 * pitch : pitch);
// [l, t, r, b) inside a w x h level, not empty, its edges on blocks (or the level's own edge)
const fits = (format, w, h, [l, t, r, b]) => {
  const [, bw, bh] = blockOf(format) ?? [0, 1, 1];
  return l >= 0 && t >= 0 && l < r && t < b && r <= w && b <= h && !(l % bw) && !(t % bh) && (!(r % bw) || r === w) && (!(b % bh) || b === h);
};
// D3DERR_INVALIDCALL for a DXTn resource whose top level is not whole blocks (test_surface_blocks, test_volume_blocks)
// an empty resource is refused (test_surface_dimensions), as is a DXTn one that is not whole blocks (test_surface_blocks)
const badSize = (format, w, h) => !w || !h || (sizeChecked(format) && (w % 4 || h % 4));
const IDENTITY = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
// Behind a state block's recorder: every renderer call answers 0 and does nothing.
const NO_RENDERER = new Proxy({}, { get: () => () => 0 });
// Bytes a vertex of an FVF takes (D3DXGetFVFVertexSize): the position (XYZ, XYZRHW, XYZB1..5, XYZW), a
// normal, a point size, two colours, then each texture coordinate set's 1 to 4 floats.
export function fvfSize(fvf) {
  return fvfParts(fvf).reduce((n, [, size]) => n + size, 0);
}
/** An FVF's vertex as [name, bytes, offset] parts, in the order they are laid out. */
export function fvfParts(fvf) {
  const out = [], add = (name, size) => out.push([name, size, out.reduce((n, [, s]) => n + s, 0)]);
  const pos = { 2: 12, 4: 16, 6: 16, 8: 20, 0xa: 24, 0xc: 28, 0xe: 32, 0x4002: 16 }[fvf & 0x400e];
  if (pos) add(`pos${fvf & 0x400e}`, pos);
  if (fvf & 0x10) add('normal', 12);
  if (fvf & 0x20) add('psize', 4);
  if (fvf & 0x40) add('diffuse', 4);
  if (fvf & 0x80) add('specular', 4);
  for (let i = 0; i < ((fvf >> 8) & 0xf); i++) add(`tex${i}`, 4 * [2, 3, 4, 1][(fvf >>> (16 + 2 * i)) & 3]);
  return out;
}
// A texel as a D3DFORMAT stores it, from four floats (r, g, b, a): unsigned normalized formats clamped
// and rounded, D3DCOLOR's bytes B, G, R, A; float16 and float32 as they are.
const half = (f) => {
  const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, f, true); const x = b.getUint32(0, true);
  const s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 112, m = x & 0x7fffff;
  if (((x >>> 23) & 0xff) === 0xff) return s | 0x7c00 | (m ? 0x200 : 0);
  if (e >= 31) return s | 0x7c00;
  if (e <= 0) return e < -10 ? s : s | Math.round((m | 0x800000) / 2 ** (14 - e));
  const r = (e << 10) | (m >>> 13), rest = m & 0x1fff;
  return s | (r + (rest > 0x1000 || (rest === 0x1000 && (r & 1)) ? 1 : 0));
};
const unorm = (f, max) => Math.round(Math.min(1, Math.max(0, f)) * max);
export function texel(format, [r, g, b, a], dv, off) {
  switch (format) {
    case 21: case 22: dv.setUint32(off, ((format === 22 ? 255 : unorm(a, 255)) << 24 | unorm(r, 255) << 16 | unorm(g, 255) << 8 | unorm(b, 255)) >>> 0, true); return;
    case 32: dv.setUint32(off, (unorm(a, 255) << 24 | unorm(b, 255) << 16 | unorm(g, 255) << 8 | unorm(r, 255)) >>> 0, true); return;
    case 28: dv.setUint8(off, unorm(a, 255)); return;
    case 50: dv.setUint8(off, unorm(r, 255)); return;
    case 111: dv.setUint16(off, half(r), true); return;
    case 112: dv.setUint16(off, half(r), true); dv.setUint16(off + 2, half(g), true); return;
    case 113: [r, g, b, a].forEach((v, i) => dv.setUint16(off + 2 * i, half(v), true)); return;
    case 114: dv.setFloat32(off, r, true); return;
    case 115: dv.setFloat32(off, r, true); dv.setFloat32(off + 4, g, true); return;
    case 116: [r, g, b, a].forEach((v, i) => dv.setFloat32(off + 4 * i, v, true)); return;
    default: throw new Error(`d3d9: a texel of D3DFORMAT ${format} is not made`);
  }
}
// Vertices a primitive count takes: D3DPRIMITIVETYPE 1 points .. 6 fan.
const VERTS = [0, (n) => n, (n) => 2 * n, (n) => n + 1, (n) => 3 * n, (n) => n + 2, (n) => n + 2];

/**
 * recordD3D9(): the device model's interface (src/env/d3d9.js createD3D9's), answering as a device would —
 * handles, a D3DCAPS9 of a shader model 3 card, the display mode — drawing nothing and counting every call.
 * `answers` replaces some of its functions (d3d9.js headlessAnswers: the WebGL device's caps and formats).
 * `headless` tells the objects above that no pixel is kept there: a render target's are its store's.
 */
export function recordD3D9(answers = {}) {
  let next = 1;
  const calls = new Map(), handle = () => next++;
  const count = (name) => calls.set(name, (calls.get(name) || 0) + 1);
  const dev = new Proxy({ calls, presents: 0, last: {}, headless: true }, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k !== 'string') return undefined;
      return (...a) => {
        count(k); t.last[k] = a;
        if (k === 'present') t.presents++;
        if (/^(create|get(SurfaceLevel|CubeMapSurface|BackBuffer|RenderTarget|DepthStencilSurface))/.test(k)) return handle();
        if (k === 'surfaceRead') return { bytes: new Uint8Array(16), pitch: 4 };
        return 0;
      };
    },
  });
  const caps = new Uint8Array(304), cv = new DataView(caps.buffer);
  cv.setUint32(0, 1, true);                                               // D3DDEVTYPE_HAL
  cv.setUint32(88, 8192, true); cv.setUint32(92, 8192, true);            // MaxTextureWidth, MaxTextureHeight
  cv.setUint32(148, 8, true); cv.setUint32(152, 8, true);                // MaxTextureBlendStages, MaxSimultaneousTextures
  cv.setUint32(CAPS_MAXUSERCLIPPLANES, 6, true);                         // MaxUserClipPlanes, as d3d9.js
  cv.setUint32(20, 0x80000001, true);                                    // PresentationIntervals ONE|IMMEDIATE, as d3d9.js
  cv.setUint32(188, 16, true); cv.setUint32(192, 255, true);             // MaxStreams, MaxStreamStride
  cv.setUint32(196, 0xfffe0300, true); cv.setUint32(200, 256, true);     // VertexShaderVersion 3.0, MaxVertexShaderConst
  cv.setUint32(204, 0xffff0300, true);                                   // PixelShaderVersion 3.0
  return {
    device: dev, calls, headless: true,
    getAdapterDisplayMode: () => ({ width: 1280, height: 720, refresh: 60, format: 22 }),
    checkDeviceFormat: () => S_OK, checkDeviceType: () => S_OK, getDeviceCaps: () => caps,
    createDevice(p) { count('createDevice'); dev.last.createDevice = [p]; return dev; },
    hlslConstants: () => [], ...answers,
  };
}

/**
 * PRISM's HLSL blob, what D3DXCompileShader answers (it compiles nothing): the profile's version token, a
 * comment holding 'PRSM', the entry point and the source, the end token; src/env/d3d9.js translates it from
 * the source. A texture shader (tx_1_0, for D3DXFillTextureTX) has D3DX's 'TX' token, 0x5458 and its version.
 */
export function hlslBlob(profile, entry, source) {
  const m = /^(ps|vs|tx)_(\d)_(\d)/.exec(profile);
  if (!m) throw new Error(`d3d9: D3DXCompileShader: profile ${profile}`);
  const ver = ({ ps: 0xffff0000, vs: 0xfffe0000, tx: 0x54580000 })[m[1]] | (+m[2] << 8) | +m[3];
  const text = new TextEncoder().encode(`${entry}\0${source}\0`), n = 1 + Math.ceil(text.length / 4);
  const u = new Uint32Array(n + 3);
  u[0] = ver >>> 0; u[1] = (0xfffe | (n << 16)) >>> 0; u[2] = 0x4d535250;
  new Uint8Array(u.buffer, 12, text.length).set(text);
  u[n + 2] = 0xffff;
  return u;
}

/**
 * The objects, on guest `G`. `host`:
 *   method(iface, name, impl) -> address   the vtable entry for a method; impl(self, ...args) (required)
 *   model() -> device model                src/env/d3d9.js createD3D9({ gl }) or recordD3D9() (required)
 *   alloc(n), free(p)                      memory the objects and stores live in (G.malloc, G.free)
 *   ptr: { size, read(p), write(p, v) }   a pointer in a structure (4 bytes, G's get32/set32)
 *   windowSize(hwnd) -> { w, h }               a windowed device's size when the program asks for 0 (1280x720)
 *   fullScreen(hwnd, focus, w, h, keep)    a device goes full screen (w 0: back); keep: D3DCREATE_NOWINDOWCHANGES
 *   desktop() -> { w, h } | null           the display mode's size: the desktop user32 reports (else the model's)
 *   onDevice(params, hwnd)                 a device is being made (MIRAGE: the window the picture goes to)
 *   made(dev)                              the model's device, once made
 *   present() -> undefined | value         before a Present: a value is returned at once (MIRAGE's wait), else it presents
 *   presented()                            after a Present
 *   onUnlocked(info)                       a texture level unlocked: { seq, texture (its number), handle (the model's), iface, face, level,
 *                                          width, height, format, bits, pitch, bytes() }
 *   textMesh(hdc, text, deviation, extrusion) -> { nVerts, nFaces, verts, faces, metrics }   D3DXCreateText's mesh
 *   fillTexture(tex, fn, data)             D3DXFillTexture: the program's function called for each texel (the host's to call)
 *   strict                                 a method not written here throws (MIRAGE); otherwise it answers E_NOTIMPL
 */
export function d3d9Com(G, host) {
  const alloc = host.alloc ?? ((n) => G.malloc(n)), freeRaw = host.free ?? ((p) => G.free(p));
  // what zeroed() moved up to a 16-byte boundary, by the pointer it handed out
  const bases = new Map();
  // a full-screen device changes the display's mode until it is released or Reset windowed: { dev, w, h }. Kept
  // here, not set in user32: MIRAGE's ChangeDisplaySettings(NULL) does not put the registry's mode back.
  let fullMode = null;
  const setMode = (dev, w, h) => {
    const last = fullMode; fullMode = dev ? { dev, w, h } : null;
    if (!dev && !last) return;
    const ob = o(dev || last.dev), [, , focus, flags] = ob.created;
    host.fullScreen?.(new DataView(ob.pp.buffer, ob.pp.byteOffset).getUint32(PS === 4 ? 28 : 32, true), focus, dev ? w : 0, dev ? h : 0, !!(flags & 0x800));
  };
  const free = (p) => { const b = bases.get(p); if (b !== undefined) bases.delete(p); freeRaw(b ?? p); };
  const ptr = host.ptr ?? { size: 4, read: (p) => G.get32(p), write: (p, v) => G.set32(p, v) };
  const PS = ptr.size;
  const objs = new Map();                                 // guest address -> { iface, base, ref, ... }
  const vtables = new Map();
  let d3d = null;
  const model = () => d3d || (d3d = host.model());
  const headless = () => !!model().headless;
  const NOT = (iface, n) => () => { if (host.strict) throw new Error(`d3d9: ${iface}::${n} is not implemented`); return E_NOTIMPL; };

  // ---- memory -------------------------------------------------------------------------------------
  // Windows hands out a lock's memory 16-byte aligned, which SSE code relies on (test_vertex_buffer_alignment)
  const zeroed = (n) => {
    const m = Math.max(n, 1), b = alloc(m + 15), p = b + ((16 - (b % 16)) % 16);
    G.fill(p, m, 0); if (p !== b) bases.set(p, b); return p;
  };
  const u32 = (p, vals) => { G.copyOut(p, new Uint8Array(Uint32Array.from(vals, (v) => v >>> 0).buffer)); return S_OK; };
  const r32s = (p, n) => { const b = G.copyIn(p, 4 * n); return new Uint32Array(b.buffer, b.byteOffset, n); };
  const floats = (p, n) => { const b = G.copyIn(p, 4 * n); return new Float32Array(b.buffer, b.byteOffset, n); };
  const rect = (p) => (p ? Array.from(new Int32Array(G.copyIn(p, 16).buffer)) : null);
  const outPtr = (pp, v) => { if (pp) ptr.write(pp, v); };

  // An object: 16 bytes of the program's memory, its vtable first. An object of a Direct3D 8 device (props.v8,
  // or its device's) is made with the interface's 8 vtable; `base` keeps the 9 name the methods test.
  const make = (iface, props = {}) => {
    const base = iface, v8 = props.v8 ?? (props.devPtr && objs.get(props.devPtr >>> 0) ? !!objs.get(props.devPtr >>> 0).v8 : false);
    if (v8 && METHODS[iface.replace(/9$/, '8')]) iface = iface.replace(/9$/, '8');
    if (!vtables.has(iface)) {
      const ms = METHODS[iface], v = alloc(ms.length * PS);
      ms.forEach(([n], i) => ptr.write(v + PS * i, host.method(iface, n, impl(iface, n))));
      vtables.set(iface, v);
    }
    const p = zeroed(4 * PS);
    ptr.write(p, vtables.get(iface));
    objs.set(p, { iface, base, ref: props.implicit ? 0 : 1, ...props, v8 });
    if (child(o(p)) && o(p).ref > 0) o(props.devPtr).ref++;
    return p;
  };
  const o = (p) => objs.get(p >>> 0);
  const h = (p) => (p ? o(p)?.h ?? 0 : 0);
  const D = (self) => o(self).dev;
  // a reference handed out, as AddRef counts it
  const addRef = (p) => { if (p && o(p)) unknown.AddRef(p); return p; };
  /*
   * REFERENCE COUNTS, as Wine's test_refcount observes Windows keep them:
   *   - an object of a device holds a reference to it while its own count is above 0 (made, it holds one; its
   *     count back to 0, it gives it back; AddRef from 0 takes it again), so the device's count is the program's
   *     references to it plus its live objects;
   *   - the device's own objects (back buffer, depth buffer, implicit swap chain, the declarations SetFVF makes) are
   *     made at 0, live as long as the device, and a Release at 0 leaves them at 0;
   *   - a texture level's count IS its texture's: its AddRef and Release are the texture's.
   */
  const child = (ob) => !!ob.devPtr && !texLevel(ob) && ob.base !== 'IDirect3DDevice9' && ob.base !== 'IDirect3D9';

  /*
   * STORES. A level record { w, h, format, usage, pool, mem, pitch } is one texture level, cube face level or
   * surface: its bytes when it has been locked (or filled, or read back), and how the model knows it -- `push`
   * hands a rectangle of it over, `pull` reads a render target's pixels back into it.
   */
  // A texture's levels share one block, each after the one before and face after face, as Windows lays them
  // out: test_mipmap_upload locks level 0 and writes every level through it.
  const store = (rec) => {
    if (rec.mem) return rec.mem;
    const t = rec.tex;
    if (t?.levels && !t.block) {
      t.block = zeroed(t.levels.reduce((n, r) => n + pitchOf(r.format, r.w) * rowsOf(r.format, r.h), 0) + 16 * t.faces);
      // ...each cube face on 16 bytes (test_miptree_layout)
      let at = t.block;
      for (const r of t.levels) { if (r.face > 0 && r.level === 0) at = t.block + ((at - t.block + 15) & ~15); r.pitch = pitchOf(r.format, r.w); r.mem = at; at += r.pitch * rowsOf(r.format, r.h); }
    } else { rec.pitch = pitchOf(rec.format, rec.w); rec.mem = zeroed(rec.pitch * rowsOf(rec.format, rec.h)); }
    return rec.mem;
  };
  const pull = (rec) => {
    if (!rec.surf || !(rec.usage & USAGE_RENDERTARGET) || headless()) return;
    const { bytes, pitch } = rec.dev.surfaceRead(rec.surf), row = Math.min(pitch, rec.w * bpp(rec.format)), at = store(rec);
    for (let y = 0; y < rec.h; y++) G.copyOut(at + y * rec.pitch, bytes.subarray(y * pitch, y * pitch + row));
  };
  // A rectangle [l, t, r, b) of a texture level (the whole when null) to the model, and to the host's capture.
  // A render target's goes to its surface (StretchRect from memory, a lockable target written), where the model
  // has one; it used to stop here, and the bytes never reached what is drawn or read back.
  const push = (rec, r) => {
    const rt = !!(rec.usage & USAGE_RENDERTARGET);
    if (rt ? !rec.surf || headless() || !rec.dev?.surfaceWrite : !rec.tex || !rec.tex.h) return;
    if (blockOf(rec.format)) r = null;                                    // a block level goes whole: it is decoded so
    const [x0, y0, x1, y1] = r ?? [0, 0, rec.w, rec.h], b = bpp(rec.format);
    if (x1 <= x0 || y1 <= y0) return;
    const bytes = r ? G.copyIn(rec.mem + y0 * rec.pitch + x0 * b, (y1 - y0 - 1) * rec.pitch + (x1 - x0) * b) : G.copyIn(rec.mem, rec.pitch * rowsOf(rec.format, rec.h));
    if (rt) { rec.dev.surfaceWrite(rec.surf, r ? { left: x0, top: y0, right: x1, bottom: y1 } : null, bytes, rec.pitch); return; }
    rec.tex.dev.textureWrite(rec.tex.h, rec.level, r ? { left: x0, top: y0, right: x1, bottom: y1 } : null, bytes, blockPitch(rec.format, rec.pitch), Math.max(rec.face, 0));
  };
  // D3DLOCKED_RECT: Pitch, then pBits (at the pointer's alignment).
  // A rectangle a default-pool block level cannot take (off its blocks, outside it, empty) is refused; every other
  // pool takes any rectangle, as Windows XP did (test_surface_blocks, test_lockrect_invalid).
  // A default-pool surface locks only when made for it: dynamic, a lockable render target or depth format, a lockable
  // back buffer, a plain surface; block formats lock in every pool (test_resource_access, test_surface_blocks).
  /*
   * A DC takes its surface's texture (or the surface alone): while one is out no level of it locks or gives another
   * DC, and an UnlockRect of any of its levels succeeds and does nothing -- the DC counts as a map of the texture
   * (test_getdc). A level locked keeps its texture from giving a DC.
   */
  const owner = (rec) => rec.tex ?? rec;
  const taken = (rec) => { const t = owner(rec); return !!t.dc || (rec.tex ? t.levels.some((l) => l.locked) : !!rec.locked); };
  const lockable = (rec) => {
    if (rec.lockable !== undefined) return rec.lockable;
    const t = rec.tex;
    return !t || !!t.pool || !!(t.usage & USAGE_DYNAMIC) || !!blockOf(rec.format) || !!o(t.devPtr)?.v8;
  };
  const lockRect = (rec, pLocked, pRect, flags) => {
    const r = rect(pRect);
    if (!lockable(rec) || rec.locked || owner(rec).dc) return D3DERR_INVALIDCALL;
    if (r && blockOf(rec.format) && !(rec.pool ?? 0) && !fits(rec.format, rec.w, rec.h, r)) return D3DERR_INVALIDCALL;
    pull(rec);
    const at = store(rec);
    rec.locked = { r, flags: flags >>> 0 };
    G.set32(pLocked, rec.pitch);
    ptr.write(pLocked + PS, at + (r ? offsetOf(rec.format, rec.pitch, r[0], r[1]) : 0));
    return S_OK;
  };
  /*
   * DIRTY REGIONS, as Wine's add_dirty_rect_test has Windows keep them: a texture's rectangles in level 0's texels
   * ('all', or none once UpdateTexture has taken them). A texture is made dirty; a lock marks its rectangle unless
   * READONLY or NO_DIRTY_UPDATE; AddDirtyRect marks one. UpdateTexture copies only a dirty source's rectangles. A
   * managed texture locked with NO_DIRTY_UPDATE keeps the old texels on the model until AddDirtyRect or
   * EvictManagedResources; a dynamic one ignores the flag.
   */
  const markDirty = (t, r) => { if (!t) return; if (!r) t.dirty = 'all'; else if (t.dirty !== 'all') (t.dirty ??= []).push(r); };
  const toLevel = (r, k, rec) => [r[0] >> k, r[1] >> k, Math.min(rec.w, Math.max((r[2] + (1 << k) - 1) >> k, (r[0] >> k) + 1)), Math.min(rec.h, Math.max((r[3] + (1 << k) - 1) >> k, (r[1] >> k) + 1))];
  const dirtyRects = (t, rec, k) => (t.dirty === 'all' ? [null] : (t.dirty ?? []).map((r) => toLevel(r, k, rec)));
  const unlockRect = (rec) => {
    const lk = rec.locked; rec.locked = null;
    // not locked: a lockable 2D texture's level unlocks all the same (test_lockrect_invalid), any other surface
    // refuses, a level that cannot be locked included (test_resource_access)
    if (!lk) return owner(rec).dc || (rec.tex && rec.face === -1 && lockable(rec)) ? S_OK : D3DERR_INVALIDCALL;
    if (lk.flags & LOCK_READONLY) return S_OK;
    const t = rec.tex, noDirty = (lk.flags & LOCK_NO_DIRTY_UPDATE) && !(t?.usage & USAGE_DYNAMIC);
    if (t && !noDirty) markDirty(t, lk.r && clip(rec, lk.r).map((v) => v << (rec.level ?? 0)));
    // a managed or system-memory texture is the program's bytes, read at the next draw: a lock may have written
    // past its level into the next ones (test_mipmap_upload), which only the whole block shows
    if (t && !noDirty && (t.pool === POOL_MANAGED || t.pool === 2)) t.unsent = true;
    if (rec.onUnlock) rec.onUnlock(rec);
    if (noDirty && t?.pool === POOL_MANAGED) return S_OK;
    push(rec, lk.r && clip(rec, lk.r));
    return S_OK;
  };
  // AddDirtyRect: a rectangle outside level 0 is refused; a managed texture's marked texels reach the model now
  const addDirtyRect = (t, face, pRect) => {
    const r = rect(pRect), l0 = t.levels?.[0];
    if (r && l0 && (r[0] < 0 || r[1] < 0 || r[2] > l0.w || r[3] > l0.h || r[0] >= r[2] || r[1] >= r[3])) return D3DERR_INVALIDCALL;
    markDirty(t, r);
    if (t.pool === POOL_MANAGED) for (let k = 0; k < t.nLevels; k++) { const rec = levelOf(t, face, k); if (rec?.mem) push(rec, r && toLevel(r, k, rec)); }
    return S_OK;
  };
  const clip = (rec, [l, t, r, b]) => [Math.max(0, l), Math.max(0, t), Math.min(rec.w, r), Math.min(rec.h, b)];
  // Fill a rectangle of a store with a D3DCOLOR, in the store's own format.
  /*
   * A D3DCOLOR as one texel of a store's format, for ColorFill into memory: each channel taken as a unit float and
   * written as the format holds it -- half floats, floats, 16-bit channels (the byte replicated: 0xad -> 0xadad), 5/6
   * bits. Wine's color_fill_test has Windows' bytes for each. Other formats keep the colour's own four bytes.
   */
  const fillTexel = (format, c) => {
    const ch = [(c >>> 16) & 255, (c >>> 8) & 255, c & 255, c >>> 24];          // R, G, B, A
    const buf = new ArrayBuffer(16), dv = new DataView(buf);
    const halves = { 111: 1, 112: 2, 113: 4 }[format], floats = { 114: 1, 115: 2, 116: 4 }[format], shorts = { 34: 2, 36: 4 }[format];
    if (halves) { ch.slice(0, halves).forEach((v, i) => dv.setUint16(2 * i, halfBits(v / 255), true)); return new Uint8Array(buf, 0, 2 * halves); }
    if (floats) { ch.slice(0, floats).forEach((v, i) => dv.setFloat32(4 * i, v / 255, true)); return new Uint8Array(buf, 0, 4 * floats); }
    if (shorts) { ch.slice(0, shorts).forEach((v, i) => dv.setUint16(2 * i, v * 257, true)); return new Uint8Array(buf, 0, 2 * shorts); }
    if (format === 23) { dv.setUint16(0, ((ch[0] >> 3) << 11) | ((ch[1] >> 2) << 5) | (ch[2] >> 3), true); return new Uint8Array(buf, 0, 2); }
    if (format === 28) return new Uint8Array([ch[3]]);
    dv.setUint32(0, c >>> 0, true);
    return new Uint8Array(buf, 0, Math.min(4, bpp(format)));
  };
  // a block of one colour: both BC1 end points the colour (BC2/BC3 opaque, BC4/BC5 its red and green), YUV its Y U V.
  // Windows' drivers each fill blocks their own way (color_fill_test reads none of them back).
  const fillBlock = (kind, c) => {
    const R = (c >>> 16) & 255, Gc = (c >>> 8) & 255, B = c & 255, A = c >>> 24;
    const w = ((R >> 3) << 11) | ((Gc >> 2) << 5) | (B >> 3), bc1 = [w & 255, w >> 8, w & 255, w >> 8, 0, 0, 0, 0];
    if (kind === 'bc1') return bc1;
    if (kind === 'bc2') return [...Array(8).fill(255), ...bc1];
    if (kind === 'bc3') return [A, A, 0, 0, 0, 0, 0, 0, ...bc1];
    if (kind === 'bc4') return [R, R, 0, 0, 0, 0, 0, 0];
    if (kind === 'bc5') return [Gc, Gc, 0, 0, 0, 0, 0, 0, R, R, 0, 0, 0, 0, 0, 0];
    const Y = Math.round(0.299 * R + 0.587 * Gc + 0.114 * B), U = Math.round(128 + 0.564 * (B - Y)), V = Math.round(128 + 0.713 * (R - Y));
    const cl = (v) => Math.max(0, Math.min(255, v));
    return kind === 'yuy2' ? [Y, cl(U), Y, cl(V)] : [cl(U), Y, cl(V), Y];
  };
  const fillRect = (rec, r, c) => {
    const k = blockOf(rec.format);
    if (k) {
      const [x0, y0, x1, y1] = r ?? [0, 0, rec.w, rec.h], at = store(rec), one = fillBlock(k[0], c >>> 0);
      const n = Math.ceil((x1 - x0) / k[1]), row = new Uint8Array(n * k[3]);
      for (let i = 0; i < n; i++) row.set(one, i * k[3]);
      for (let y = 0; y < rowsOf(rec.format, y1 - y0); y++) G.copyOut(at + offsetOf(rec.format, rec.pitch, x0, y0) + y * rec.pitch, row);
      return;
    }
    const [x0, y0, x1, y1] = clip(rec, r ?? [0, 0, rec.w, rec.h]), b = bpp(rec.format), at = store(rec);
    if (x1 <= x0 || y1 <= y0) return;
    const row = new Uint8Array((x1 - x0) * b), texel = fillTexel(rec.format, c);
    for (let x = 0; x < x1 - x0; x++) row.set(texel.subarray(0, b), x * b);
    for (let y = y0; y < y1; y++) G.copyOut(at + y * rec.pitch + x0 * b, row);
  };
  // A rectangle between two stores of one pixel size, nearest-sampled when the sizes differ.
  const copyRect = (s, sr, d, dr) => {
    if (blockOf(s.format) || blockOf(d.format)) return copyBlocks(s, sr, d, dr);
    if (s.format !== d.format && RGB_FORMATS[s.format] && RGB_FORMATS[d.format]) return convertRect(s, sr, d, dr);
    const b = bpp(s.format);
    if (bpp(d.format) !== b) return D3DERR_INVALIDCALL;
    const [sx0, sy0, sx1, sy1] = sr ?? [0, 0, s.w, s.h], [dx0, dy0, dx1, dy1] = dr ?? [0, 0, d.w, d.h];
    const sw = sx1 - sx0, sh = sy1 - sy0, dw = dx1 - dx0, dh = dy1 - dy0, src = store(s), dst = store(d);
    for (let y = 0; y < dh; y++) {
      const sy = sy0 + Math.floor(y * sh / dh);
      if (sw === dw) { G.copyOut(dst + (dy0 + y) * d.pitch + dx0 * b, G.copyIn(src + sy * s.pitch + sx0 * b, dw * b)); continue; }
      const line = G.copyIn(src + sy * s.pitch, s.pitch), out = new Uint8Array(dw * b);
      for (let x = 0; x < dw; x++) { const sx = sx0 + Math.floor(x * sw / dw); out.set(line.subarray(sx * b, sx * b + b), x * b); }
      G.copyOut(dst + (dy0 + y) * d.pitch + dx0 * b, out);
    }
    return S_OK;
  };
  // Between two RGB formats a copy converts, as StretchRect does on Windows (test_stretch_rect: R5G6B5 <-> X8R8G8B8):
  // each pixel read to 8-bit R, G, B, A, then written, a channel of n bits from its top n bits; a format without
  // alpha reads as opaque.
  const convertRect = (s, sr, d, dr) => {
    const [rd] = RGB_FORMATS[s.format], [, wr] = RGB_FORMATS[d.format], sb = bpp(s.format), db = bpp(d.format);
    const [sx0, sy0, sx1, sy1] = sr ?? [0, 0, s.w, s.h], [dx0, dy0, dx1, dy1] = dr ?? [0, 0, d.w, d.h];
    const sw = sx1 - sx0, sh = sy1 - sy0, dw = dx1 - dx0, dh = dy1 - dy0, src = store(s), dst = store(d);
    const px = [0, 0, 0, 0];
    for (let y = 0; y < dh; y++) {
      const line = G.copyIn(src + (sy0 + Math.floor(y * sh / dh)) * s.pitch, s.pitch), out = new Uint8Array(dw * db);
      for (let x = 0; x < dw; x++) { rd(line, (sx0 + Math.floor(x * sw / dw)) * sb, px); wr(out, x * db, px); }
      G.copyOut(dst + (dy0 + y) * d.pitch + dx0 * db, out);
    }
    return S_OK;
  };
  // StretchRect is where a YUY2/UYVY surface becomes RGB (yuv_color_test, yuv_layout_test): decoded as the model
  // decodes a YUV texture, point-sampled into an 8-bit-per-channel destination.
  const yuvOf = (r) => /^(yuy2|uyvy)$/.test(blockOf(r.format)?.[0] ?? '');
  const copyYuv = (s, sr, d, dr) => {
    if (bpp(d.format) !== 4) return D3DERR_INVALIDCALL;
    const [sx0, sy0, sx1, sy1] = sr ?? [0, 0, s.w, s.h], [dx0, dy0, dx1, dy1] = dr ?? [0, 0, d.w, d.h];
    const x0 = sx0 & ~1, w = sx1 - x0, sw = sx1 - sx0, sh = sy1 - sy0, dw = dx1 - dx0, dh = dy1 - dy0;
    const rgba = decodeBlocks(blockOf(s.format)[0], G.copyIn(store(s) + sy0 * s.pitch + x0 * 2, sh * s.pitch), w, sh, s.pitch);
    const dst = store(d), out = new Uint8Array(dw * 4);
    for (let y = 0; y < dh; y++) {
      const sy = Math.floor(y * sh / dh);
      for (let x = 0; x < dw; x++) {
        const k = (sy * w + (sx0 - x0) + Math.floor(x * sw / dw)) * 4;
        out[4 * x] = rgba[k + 2]; out[4 * x + 1] = rgba[k + 1]; out[4 * x + 2] = rgba[k]; out[4 * x + 3] = 255;   // B, G, R, A
      }
      G.copyOut(dst + (dy0 + y) * d.pitch + dx0 * 4, out);
    }
    return S_OK;
  };
  // Between two levels of one block format: rectangles of one size, on blocks, copied a row of blocks at a time.
  const copyBlocks = (s, sr, d, dr) => {
    const a = sr ?? [0, 0, s.w, s.h], z = dr ?? [0, 0, d.w, d.h];
    if (s.format !== d.format || !fits(s.format, s.w, s.h, a) || !fits(d.format, d.w, d.h, z) || a[2] - a[0] !== z[2] - z[0] || a[3] - a[1] !== z[3] - z[1]) return D3DERR_INVALIDCALL;
    const f = s.format, src = store(s) + offsetOf(f, s.pitch, a[0], a[1]), dst = store(d) + offsetOf(f, d.pitch, z[0], z[1]);
    const len = rowBytes(f, a[2] - a[0]), rows = rowsOf(f, a[3] - a[1]);
    for (let y = 0; y < rows; y++) G.copyOut(dst + y * d.pitch, G.copyIn(src + y * s.pitch, len));
    return S_OK;
  };
  const surfDesc = (p, rec) => u32(p, [rec.format, rec.type ?? 1, rec.usage || 0, rec.pool || 0, 0, 0, rec.w, rec.h]);
  const freeStore = (rec) => { if (rec?.mem) { free(rec.mem); rec.mem = 0; } };

  // The DWORDs of a shader's function: the version token to the end token, comments stepped over.
  // What Windows refuses before translating (test_unsupported_shaders): the other kind's bytecode, a version past
  // 3.0, and a constant register past the version's count -- float c: 256 in a vertex shader (8192 on a device
  // made for software or mixed vertex processing), 8/32/224 in a
  // pixel shader 1.x/2.x/3.0; integer i and boolean b: 16, none in ps_2_0 or 1.x. def/defi/defb's values are
  // skipped (a float's bits read as a register), and comments.
  const badShader = (t, pixel, swvp) => {
    const kind = t[0] >>> 16, major = (t[0] >>> 8) & 0xff, minor = t[0] & 0xff;
    if (kind !== (pixel ? 0xffff : 0xfffe) || major > 3) return true;
    const nF = pixel ? (major < 2 ? 8 : major === 2 ? 32 : 224) : swvp ? 8192 : 256, nIB = pixel && (major < 2 || (major === 2 && !minor)) ? 0 : 16;
    for (let i = 1; i < t.length; i++) {
      const tok = t[i];
      if (!(tok & 0x80000000)) {
        const op = tok & 0xffff;
        if (op === 0xfffe) i += tok >>> 16;
        else if (op === 0x51 || op === 0x30) i += 5;              // def, defi: a register and four values
        else if (op === 0x2f) i += 2;                             // defb: a register and a BOOL
        // dcl_position0 of an input: ps_3_0 has vPos for that (test_position_index)
        else if (op === 0x1f && pixel && major === 3 && (t[i + 2] & 0x70001800) === 0x10000000 && !(t[i + 1] & 0xf001f)) return true;
        continue;
      }
      const type = ((tok >>> 28) & 7) | ((tok >>> 8) & 0x18), index = tok & 0x7ff;
      const c = type === 2 ? index : type >= 11 && type <= 13 ? 2048 * (type - 10) + index : -1;   // CONST2-4: c2048 on
      if (c >= nF) return true;
      if ((type === 7 || type === 14) && index >= nIB) return true;
    }
    return false;
  };
  const shaderTokens = (p) => {
    const out = [G.get32(p)], major = (out[0] >>> 8) & 0xff;
    for (let i = 1; i < 1 << 20;) {
      const t = G.get32(p + 4 * i);
      if (t === 0xffff) { out.push(t); break; }
      const n = (t & 0xffff) === 0xfffe ? t >>> 16 : major >= 2 ? (t >>> 24) & 0xf : 0;
      for (let k = 0; k <= n; k++) out.push(G.get32(p + 4 * (i + k)));
      i += n + 1;
    }
    return Uint32Array.from(out);
  };

  // A draw's vertices from the program's memory. With an FVF, a stride wider than the FVF's vertex (luxo4k
  // draws XYZ, 12 bytes, 16 apart) reads each vertex's elements where they are and skips the rest, as
  // Direct3D does; the vertices go to the model packed at the FVF's own size.
  const packed = (self, p, n, stride) => {
    const fvf = o(self).fvf, size = fvf ? fvfSize(fvf) : stride;
    if (!fvf || stride <= size) return [G.copyIn(p, n * stride), stride];
    const all = G.copyIn(p, n * stride), out = new Uint8Array(n * size);
    for (let i = 0; i < n; i++) out.set(all.subarray(i * stride, i * stride + size), i * size);
    return [out, size];
  };

  // ---- the methods ------------------------------------------------------------------------------------
  const texLevel = (ob) => (ob.base === 'IDirect3DSurface9' || ob.base === 'IDirect3DVolume9') && !!ob.tex;
  const unknown = {
    // the object itself for any interface asked, as d3d9.dll answers for its own (a surface has none)
    QueryInterface: (self, riid, pp) => {
      if (o(self)?.base === 'IDirect3DSurface9') { outPtr(pp, 0); return E_NOINTERFACE; }
      // a volume is no resource (test_volume_get_container)
      if (o(self)?.iface === 'IDirect3DVolume9' && !isIid(riid, 'IUnknown') && !isIid(riid, 'IDirect3DVolume9')) { outPtr(pp, 0); return E_NOINTERFACE; }
      outPtr(pp, addRef(self)); return S_OK;
    },
    // a texture level's surface counts on its texture as well (a surface's `tex` is its texture; a device's, the
    // textures it has bound: an array, which `>>> 0` reads as its one element's pointer)
    AddRef: (self) => {
      const ob = o(self);
      if (texLevel(ob)) return unknown.AddRef(ob.tex);
      if (ob.ref++ === 0 && child(ob)) unknown.AddRef(ob.devPtr);
      return ob.ref;
    },
    Release: (self) => {
      const ob = o(self); if (!ob) return 0;
      if (texLevel(ob)) return unknown.Release(ob.tex);
      if (ob.ref <= 0) return 0;
      if (--ob.ref > 0) return ob.ref;
      const dev = child(ob) ? ob.devPtr : 0;
      // A texture's level lives as long as its texture; the device's own surfaces (its back buffer, its depth
      // buffer, as GetBackBuffer, GetRenderTarget and GetDepthStencilSurface hand them out) as long as the device:
      // GameMaker 8 releases the render target it saved and set back.
      // a device let go drops what it held bound and its own surfaces' bytes (the objects stay: see above)
      if (ob.base === 'IDirect3DDevice9') {
        ob.tex.forEach((t, i) => { rebind(self, t, 0); ob.tex[i] = 0; });
        ob.streams.forEach((st, i) => { rebind(self, st?.[0], 0); ob.streams[i] = undefined; });
        for (const k of ['ib', 'decl', 'vs', 'ps']) { rebind(self, ob[k], 0); ob[k] = 0; }
        ob.rt.forEach((r, i) => { if (r !== ob.back) { rebind(self, r, 0); ob.rt[i] = i ? 0 : ob.back; } });
        if (ob.ds && !o(ob.ds)?.implicit) { rebind(self, ob.ds, 0); ob.ds = 0; }
        dropChain(self);
        for (const sf of [ob.back, ob.ds]) if (sf && o(sf)) freeStore(o(sf).rec);   // made again at a later lock or read
        if (ob.d3d && !ob.d3dGone) { ob.d3dGone = true; unknown.Release(ob.d3d); }   // its IDirect3D9's reference
        if (fullMode?.dev === self) setMode(0);
      }
      if (ob.implicit || ob.base === 'IDirect3DDevice9' || ob.base === 'IDirect3D9') { ob.ref = 0; if (dev) unknown.Release(dev); return 0; }
      if (ob.bound > 0) ob.dead = true; else destroy(self);
      if (dev) unknown.Release(dev);
      return 0;
    },
  };
  function destroy(self) {
    const ob = o(self);
    for (const e of ob.priv?.values() ?? []) dropPrivate(e);
    ob.priv = null;
    if (ob.back && ob.additional) destroy(ob.back);
    if (ob.h && ob.dev) ob.dev.release(ob.h);
    if (ob.block) { free(ob.block); ob.block = 0; for (const rec of ob.levels ?? []) rec.mem = 0; }
    for (const rec of ob.levels ?? []) freeStore(rec);
    freeStore(ob.rec); if (ob.mem && ob.ownsMem) free(ob.mem);
    for (const s of ob.surfaces ?? []) if (s) { objs.delete(s >>> 0); free(s); }
    objs.delete(self >>> 0); free(self);
  }
  /*
   * What a device has bound -- textures, vertex and index buffers, shaders, declarations, render targets and the
 * depth surface -- it keeps alive, as
   * Direct3D 9 does by a reference of its own that the program's count does not show (Wine's release_buffer_test
   * releases a bound index buffer and draws with it). A Release to 0 of a bound object marks it dead; the
   * unbinding that leaves it unbound and unreferenced destroys it. A state block's recorder binds nothing.
   */
  const rebind = (self, old, nu) => {
    if (o(self).base !== 'IDirect3DDevice9' || old === nu) return;
    if (nu && o(nu)) o(nu).bound = (o(nu).bound | 0) + 1;
    const x = old && o(old);
    if (x && --x.bound <= 0 && x.dead && x.ref <= 0) destroy(old);
  };
  const getDevice = (self, pp) => { const d = o(self).devPtr; if (!d) { outPtr(pp, 0); return D3DERR_INVALIDCALL; } outPtr(pp, addRef(d)); return S_OK; };
  // Private data (SetPrivateData's): per object, by GUID; an interface stored with D3DSPD_IUNKNOWN is referenced while held.
  const guidKey = (riid) => Array.from(G.copyIn(riid, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  const unkRef = (p, up) => {
    if (!p) return;
    if (o(p)) { if (up) unknown.AddRef(p); else unknown.Release(p); return; }
    G.callThen(G.get32(G.get32(p) + (up ? PS : 2 * PS)), [p], 'i', () => {});    // a program's own object: IUnknown's slot 1 or 2
  };
  const dropPrivate = (e) => { if (e?.unk) unkRef(e.unk, 0); };
  const resource = {
    GetDevice: getDevice,
    SetPrivateData: (self, riid, data, size, flags) => {
      const unk = flags & SPD_IUNKNOWN;
      // an interface pointer is held as one pointer; a refused call leaves the data already under the tag
      if (unk && size !== PS) return D3DERR_INVALIDCALL;
      const ob = o(self), key = guidKey(riid);
      dropPrivate(ob.priv?.get(key));
      ob.priv ??= new Map();
      if (unk) { unkRef(data, 1); ob.priv.set(key, { unk: data >>> 0, size }); }
      else ob.priv.set(key, { bytes: data ? G.copyIn(data, size) : new Uint8Array(size), size });
      return S_OK;
    },
    // no data under the tag leaves *pSize alone; a short buffer is told the size (D3DERR_MOREDATA) and left unwritten
    GetPrivateData: (self, riid, data, pSize) => {
      const e = o(self).priv?.get(guidKey(riid));
      if (!e) return D3DERR_NOTFOUND;
      if (!data) { G.set32(pSize, e.size); return S_OK; }
      if (G.get32(pSize) < e.size) { G.set32(pSize, e.size); return D3DERR_MOREDATA; }
      if (e.unk) { unkRef(e.unk, 1); ptr.write(data, e.unk); } else G.copyOut(data, e.bytes);
      G.set32(pSize, e.size); return S_OK;
    },
    FreePrivateData: (self, riid) => {
      const ob = o(self), key = guidKey(riid), e = ob.priv?.get(key);
      if (!e) return D3DERR_NOTFOUND;
      ob.priv.delete(key); dropPrivate(e); return S_OK;
    },
    // a managed texture's or buffer's, kept for the program; a surface has none (test_resource_priority)
    SetPriority: (self, n) => { const ob = o(self), was = ob.priority ?? 0; if (ob.pool === POOL_MANAGED && !ob.rec) ob.priority = n >>> 0; return was; },
    GetPriority: (self) => o(self).priority ?? 0, PreLoad: () => {},
    GetType: (self) => ({ IDirect3DSurface9: 1, IDirect3DTexture9: 3, IDirect3DVolumeTexture9: 4, IDirect3DCubeTexture9: 5, IDirect3DVertexBuffer9: 6, IDirect3DIndexBuffer9: 7 })[o(self).base],
    // a managed texture's most detailed level (the previous one returned); other pools keep 0
    SetLOD: (self, lod) => {
      const t = o(self), old = t.lod ?? 0; if (t.pool !== POOL_MANAGED) return 0;
      t.lod = Math.min(lod >>> 0, (t.nLevels || 1) - 1); if (t.h) t.dev?.setLOD?.(t.h, t.lod);
      return old;
    },
    GetLOD: (self) => o(self).lod ?? 0, GetLevelCount: (self) => o(self).nLevels,
    // the filter is the program's to choose and read back, LINEAR at first; NONE is no filter at all
    SetAutoGenFilterType: (self, f) => { if (!f) return D3DERR_INVALIDCALL; o(self).genFilter = f; return S_OK; },
    GetAutoGenFilterType: (self) => o(self).genFilter ?? 2, GenerateMipSubLevels: () => {},
  };

  // A texture: its levels' records (a cube's face by face, face-major), each knowing its container.
  const levelOf = (t, face, l) => (l < t.nLevels && face < t.faces ? t.levels[face * t.nLevels + l] : null);
  const makeLevels = (t, w, hh, faces) => {
    t.levels = []; t.dirty = 'all';
    for (let f = 0; f < faces; f++) for (let l = 0; l < t.nLevels; l++)
      t.levels.push({ w: Math.max(1, w >> l), h: Math.max(1, hh >> l), format: t.format, usage: t.usage, pool: t.pool, tex: t, level: l,
        face: faces === 6 ? f : -1, dev: t.dev, onUnlock: captured });
  };
  // What a program wrote into a texture, as it unlocks it: for the host (PRISM's texture gate, MIRAGE's capture).
  let texSeq = 0, nextId = 0;
  function captured(rec) {
    if (!host.onUnlocked) return;
    const t = rec.tex;
    host.onUnlocked({ seq: texSeq++, texture: t.id, handle: t.h, iface: rec.face < 0 ? 'texture' : 'cube', face: rec.face, level: rec.level, width: rec.w, height: rec.h,
      format: rec.format, bits: rec.mem, pitch: rec.pitch, bytes: () => G.copyIn(rec.mem, rec.pitch * rec.h) });
  }
  // A level's surface object, made once and kept with its texture (its references the texture's).
  const levelSurface = (self, rec) => {
    const t = o(self), k = t.levels.indexOf(rec);
    t.surfaces ??= [];
    if (!t.surfaces[k]) {
      if (t.h && !rec.surf) rec.surf = rec.face < 0 ? t.dev.getSurfaceLevel(t.h, rec.level) : t.dev.getCubeMapSurface(t.h, rec.face, rec.level);
      t.surfaces[k] = make('IDirect3DSurface9', { rec, tex: self, devPtr: t.devPtr, dev: t.dev });
    }
    return addRef(t.surfaces[k]);
  };
  const texture = {
    GetLevelDesc: (self, l, p) => { const r = levelOf(o(self), 0, l); return r ? surfDesc(p, r) : D3DERR_INVALIDCALL; },
    GetSurfaceLevel: (self, l, pp) => { const r = levelOf(o(self), 0, l); if (!r) return D3DERR_INVALIDCALL; outPtr(pp, levelSurface(self, r)); return S_OK; },
    LockRect: (self, l, pLocked, pRect, flags) => { const r = levelOf(o(self), 0, l); return r ? lockRect(r, pLocked, pRect, flags) : D3DERR_INVALIDCALL; },
    UnlockRect: (self, l) => { const r = levelOf(o(self), 0, l); return r ? unlockRect(r) : D3DERR_INVALIDCALL; },
    AddDirtyRect: (self, pRect) => addDirtyRect(o(self), 0, pRect),
  };
  const cube = {
    GetLevelDesc: (self, l, p) => { const r = levelOf(o(self), 0, l); return r ? surfDesc(p, r) : D3DERR_INVALIDCALL; },
    GetCubeMapSurface: (self, f, l, pp) => { const r = levelOf(o(self), f, l); if (!r) return D3DERR_INVALIDCALL; outPtr(pp, levelSurface(self, r)); return S_OK; },
    LockRect: (self, f, l, pLocked, pRect, flags) => { const r = levelOf(o(self), f, l); return r ? lockRect(r, pLocked, pRect, flags) : D3DERR_INVALIDCALL; },
    // through the cube texture, a face not locked unlocks all the same; through its surface it does not
    UnlockRect: (self, f, l) => { const r = levelOf(o(self), f, l); return !r ? D3DERR_INVALIDCALL : r.locked ? unlockRect(r) : S_OK; },
    AddDirtyRect: (self, f, pRect) => addDirtyRect(o(self), f, pRect),
  };
  // Volume textures: a level's slices one after the other, to the model whole at the unlock.
  const vdim = (n, l) => Math.max(1, n >> l);
  const volume = {
    GetLevelDesc: (self, l, p) => {
      const v = o(self); if (l >= v.nLevels) return D3DERR_INVALIDCALL;
      return u32(p, [v.format, 2, v.usage, v.pool, vdim(v.w, l), vdim(v.hh, l), vdim(v.d, l)]);
    },
    // a level's volume object, made once and kept with its texture, as a texture level's surface is
    GetVolumeLevel: (self, l, pp) => {
      const v = o(self); if (l >= v.nLevels) { outPtr(pp, 0); return D3DERR_INVALIDCALL; }
      v.surfaces ??= [];
      if (!v.surfaces[l]) { v.surfaces[l] = make('IDirect3DVolume9', { tex: self, level: l, devPtr: v.devPtr, dev: v.dev }); o(v.surfaces[l]).ref = 0; }
      o(v.surfaces[l]).ref++; v.ref++;
      outPtr(pp, v.surfaces[l]); return S_OK;
    },
    // D3DLOCKED_BOX: RowPitch, SlicePitch, pBits
    LockBox: (self, l, pBox, pB, flags) => {
      const v = o(self);
      if (l >= v.nLevels || v.locks?.has(l)) return D3DERR_INVALIDCALL;
      // the default pool locks when dynamic, or for blocks (test_volume_locking, test_volume_blocks)
      if (!v.pool && !(v.usage & USAGE_DYNAMIC) && !blockOf(v.format)) { ptr.write(pBox + 8, 0); return D3DERR_INVALIDCALL; }
      const f = v.format, W = vdim(v.w, l), H = vdim(v.hh, l), rp = pitchOf(f, W), sp = rp * rowsOf(f, H);
      const box = pB ? Array.from(r32s(pB, 6)) : null;                       // Left, Top, Right, Bottom, Front, Back
      // a volume refuses a box outside it, empty, or off its blocks, whatever its pool (test_volume_blocks)
      if (box && !(fits(f, W, H, box.slice(0, 4)) && box[4] < box[5] && box[5] <= vdim(v.d, l))) return D3DERR_INVALIDCALL;
      v.mems ??= []; v.mems[l] ||= zeroed(sp * vdim(v.d, l));
      (v.locks ??= new Map()).set(l, flags >>> 0);
      G.set32(pBox, rp); G.set32(pBox + 4, sp);
      ptr.write(pBox + 8, v.mems[l] + (box ? box[4] * sp + offsetOf(f, rp, box[0], box[1]) : 0));
      return S_OK;
    },
    UnlockBox: (self, l) => {
      const v = o(self), flags = v.locks?.get(l);
      if (flags === undefined) return D3DERR_INVALIDCALL;
      v.locks.delete(l);
      if ((flags & LOCK_READONLY) || !v.h || !v.mems?.[l]) return S_OK;
      const rp = pitchOf(v.format, vdim(v.w, l)), sp = rp * rowsOf(v.format, vdim(v.hh, l));
      v.dev.volumeWrite(v.h, l, G.copyIn(v.mems[l], sp * vdim(v.d, l)), blockPitch(v.format, rp), sp);
      return S_OK;
    },
    AddDirtyBox: () => S_OK,
  };
  const volumeLevel = {
    GetContainer: (self, riid, pp) => container(o(self).tex, riid, pp),
    // D3DVOLUME_DESC: Format, Type (D3DRTYPE_VOLUME), Usage, Pool, Width, Height, Depth
    GetDesc: (self, p) => { const t = o(o(self).tex), l = o(self).level; return u32(p, [t.format, 2, t.usage, t.pool, vdim(t.w, l), vdim(t.hh, l), vdim(t.d, l)]); },
    LockBox: (self, pBox, pB, flags) => volume.LockBox(o(self).tex, o(self).level, pBox, pB, flags),
    UnlockBox: (self) => volume.UnlockBox(o(self).tex, o(self).level),
  };
  /*
   * A texture level's container: the texture, through the interfaces a texture of its kind has (IUnknown,
   * IDirect3DResource9, IDirect3DBaseTexture9, its own); any other IID is E_NOINTERFACE.
   */
  const IIDS = {
    IUnknown: [0, 0, 0, 0xc0, 0, 0, 0, 0, 0, 0, 0x46], IDirect3DResource9: [0x05eec05d, 0x8f7d, 0x4362, 0xb9, 0x99, 0xd1, 0xba, 0xf3, 0x57, 0xc7, 0x04],
    IDirect3DBaseTexture9: [0x580ca87e, 0x1d3c, 0x4d54, 0x99, 0x1d, 0xb7, 0xd3, 0xe3, 0xc2, 0x98, 0xce],
    IDirect3DTexture9: [0x85c31227, 0x3de5, 0x4f00, 0x9b, 0x3a, 0xf1, 0x1a, 0xc3, 0x8c, 0x18, 0xb5],
    IDirect3DCubeTexture9: [0xfff32f81, 0xd953, 0x473a, 0x92, 0x23, 0x93, 0xd6, 0x52, 0xab, 0xa9, 0x3f],
    IDirect3DVolumeTexture9: [0x2518526c, 0xe789, 0x4111, 0xa7, 0xb9, 0x47, 0xef, 0x32, 0x8d, 0x13, 0xe6],
    IDirect3DVolume9: [0x24f416e6, 0x1f67, 0x4aa7, 0xb8, 0x8e, 0xd3, 0x3f, 0x6f, 0x31, 0x28, 0xa1],
    IDirect3DSwapChain9: [0x794950f2, 0xadfc, 0x458a, 0x90, 0x5e, 0x10, 0xa1, 0x0b, 0x0b, 0x50, 0x3b],
    IDirect3DDevice9: [0xd0223b96, 0xbf7a, 0x43fd, 0x92, 0xbd, 0xa4, 0x3b, 0x0d, 0x82, 0xb9, 0xeb],
  };
  const isIid = (riid, name) => {
    const [d1, d2, d3, ...d4] = IIDS[name], b = G.copyIn(riid, 16), dv = new DataView(b.buffer, b.byteOffset, 16);
    return dv.getUint32(0, true) === d1 >>> 0 && dv.getUint16(4, true) === d2 && dv.getUint16(6, true) === d3 && d4.every((x, i) => b[8 + i] === x);
  };
  const container = (tex, riid, pp) => {
    const ok = riid && ['IUnknown', 'IDirect3DResource9', 'IDirect3DBaseTexture9', o(tex).base].some((n) => IIDS[n] && isIid(riid, n));
    if (!ok) { outPtr(pp, 0); return E_NOINTERFACE; }
    outPtr(pp, addRef(tex)); return S_OK;
  };
  const surface = {
    // a texture's level: its texture; the implicit back buffer: the swap chain; any other surface: its device
    GetContainer: (self, riid, pp) => {
      const s = o(self);
      if (s.tex) return container(s.tex, riid, pp);
      const d = s.devPtr && o(s.devPtr);
      const c = !d ? 0 : s.swap ? s.swap : d.back === self && !d.v8 ? swapOf(s.devPtr) : s.devPtr;
      if (!c || !riid || !['IUnknown', o(c).base].some((n) => IIDS[n] && isIid(riid, n))) { outPtr(pp, 0); return E_NOINTERFACE; }
      outPtr(pp, addRef(c)); return S_OK;
    },
    GetDesc: (self, p) => surfDesc(p, o(self).rec),
    LockRect: (self, pLocked, pRect, flags) => lockRect(o(self).rec, pLocked, pRect, flags),
    UnlockRect: (self) => unlockRect(o(self).rec),
    // GetDC: a memory DC over the surface's bytes, from the host's GDI, for the formats GDI draws; any other leaves
    // the out-pointer as it was (test_getdc), as does a surface that does not lock (test_lockable_backbuffer).
    // ReleaseDC is an unlock of the whole surface.
    GetDC: (self, p) => {
      const rec = o(self).rec, f = DC_FORMATS[rec.format];
      if (!f || !lockable(rec) || taken(rec) || !host.getDC) return D3DERR_INVALIDCALL;
      pull(rec);
      const dc = host.getDC(store(rec), rec.w, rec.h, rec.pitch, ...f);
      if (!dc) return D3DERR_INVALIDCALL;
      owner(rec).dc = { dc, rec }; outPtr(p, dc); return S_OK;
    },
    ReleaseDC: (self, dc) => {
      const rec = o(self).rec, t = owner(rec);
      if (!t.dc || t.dc.rec !== rec || t.dc.dc !== dc >>> 0) return D3DERR_INVALIDCALL;
      host.releaseDC?.(t.dc.dc); t.dc = null;
      rec.locked = { r: null, flags: 0 };
      return unlockRect(rec);
    },
  };
  // A draw from a buffer still locked sees what was written through the lock so far (test_draw_mapped_buffer):
  // the locked range goes to the model before the draw, as Unlock would send it.
  const undeclared = (self) => { const d = o(self); return !d.decl && !d.fvf; };
  const unsetUP = (self, indices, stride = 0) => {
    const d = o(self);
    rebind(self, d.streams[0]?.[0], 0); d.streams[0] = stride ? [0, 0, stride] : undefined; D(self).setStreamSource(0, 0, 0, 0);
    if (indices) { rebind(self, d.ib, 0); d.ib = 0; D(self).setIndices(0); }
  };
  const mapped = (self) => {
    const d = o(self);
    for (const tp of d.tex) {
      const t = tp ? o(tp) : null;
      // an AUTOGENMIPMAP texture's lower levels are made from level 0, not from its memory
      if (t?.unsent) { t.unsent = false; for (const rec of t.levels ?? []) if (rec.mem && !(rec.level && t.usage & USAGE_AUTOGENMIPMAP)) push(rec, null); }
    }
    for (const b of [...d.streams.map((x) => x?.[0]), d.ib]) {
      const r = b ? o(b) : null, lk = r?.lock;
      if (lk && lk.n && !(lk.flags & LOCK_READONLY) && r.h) r.dev.bufferWrite(r.h, lk.off, G.copyIn(r.mem + lk.off, lk.n));
    }
  };
  const buffer = {
    Lock: (self, off, size, pp, flags) => {
      const b = o(self);
      b.mem ||= zeroed(b.length);
      off = Math.min(off >>> 0, b.length);
      const n = size && off + size <= b.length ? size >>> 0 : b.length - off;
      b.lock = { off, n, flags: flags >>> 0 };
      outPtr(pp, b.mem + off); return S_OK;
    },
    Unlock: (self) => {
      const b = o(self), lk = b.lock; b.lock = null;
      // a managed buffer goes to the card whole the first time, what was written past the lock included (test_max_index16)
      if (lk && b.pool === 1 && !b.sent && !(lk.flags & LOCK_READONLY)) { b.sent = true; lk.off = 0; lk.n = b.length; }
      if (lk && lk.n && !(lk.flags & LOCK_READONLY) && b.h) b.dev.bufferWrite(b.h, lk.off, G.copyIn(b.mem + lk.off, lk.n));
      return S_OK;
    },
    GetDesc: (self, p) => {
      const b = o(self), vb = b.base === 'IDirect3DVertexBuffer9';
      return u32(p, vb ? [b.format, 6, b.usage, b.pool, b.length, b.fvf] : [b.format, 7, b.usage, b.pool, b.length]);
    },
  };
  const shaderObj = {
    GetDevice: getDevice,
    GetFunction: (self, p, pSize) => { const s = o(self); if (p) G.copyOut(p, new Uint8Array(s.tokens.buffer)); G.set32(pSize, s.tokens.length * 4); return S_OK; },
    // a declaration counts in elements, D3DDECL_END included, where a shader's function counts in bytes
    GetDeclaration: (self, p, pN) => { const d = o(self); if (p) G.copyOut(p, d.bytes); G.set32(pN, d.bytes.length / 8); return S_OK; },
  };
  const query = {
    GetDevice: getDevice, GetType: (self) => o(self).type, GetDataSize: () => 4, Issue: () => S_OK,
    GetData: (self, p, n) => { if (p && n >= 4) G.set32(p, 1); return S_OK; },          // an event: done
  };
  // D3DPRESENT_PARAMETERS' k-th field: seven UINTs, then hDeviceWindow -- a pointer, 8-aligned and 8 bytes
  // on x64 -- then six more UINTs.
  const ppAt = (k) => (PS === 4 || k < 7 ? 4 * k : k === 7 ? 32 : 40 + 4 * (k - 8));
  const ppSize = PS === 4 ? 56 : 64;
  // What Direct3D 9 refuses in D3DPRESENT_PARAMETERS (test_swapchain_parameters): a swap effect other than
  // DISCARD, FLIP and COPY (the 9Ex ones included), more than 3 back buffers or more than 1 with COPY, and a
  // presentation interval that is neither DEFAULT nor one of the caps' PresentationIntervals bits.
  const CAPS_PRESENTINTERVALS = 20;
  const badParams = (r) => {
    const swap = r(6), count = r(3), iv = r(13) >>> 0;
    const caps = new DataView(model().getDeviceCaps().buffer).getUint32(CAPS_PRESENTINTERVALS, true);
    const ivOk = iv === 0 || ([1, 2, 4, 8, 0x80000000].includes(iv) && (caps & iv) >>> 0 === iv);
    return swap < 1 || swap > 3 || count > 3 || (swap === 3 && count > 1) || !ivOk;
  };
  const PP_FLAGS = 11;
  // the device's automatic depth surface, over the model's `surf`
  const autoDepth = (devPtr, dev, { width, height, autoDepthStencilFormat: format }, surf) => make('IDirect3DSurface9', { devPtr, dev, implicit: true,
    rec: { w: width, h: height, format, usage: USAGE_DEPTHSTENCIL, pool: 0, surf, dev, lockable: format === 70 || format === 82 } });
  const clientSize = (hwnd) => host.windowSize?.(hwnd) ?? { w: 1280, h: 720 };
  /** The states a device starts with, and starts again with after a Reset. */
  const defaults = (params) => {
    const rs = new Map(RS_DEFAULTS), tss = new Map(), ss = new Map();
    rs.set(RS_ZENABLE, params.autoDepthStencilFormat ? 1 : 0);
    rs.set(RS_POINTSIZE_MAX, new DataView(model().getDeviceCaps().buffer).getUint32(CAPS_MAXPOINTSIZE, true));
    for (let st = 0; st < 8; st++) {
      for (const [k, v] of [...TSS_DEFAULTS, ...(st ? [] : TSS_STAGE0), [TSS_TEXCOORDINDEX, st]]) tss.set(st * 64 + k, v);
    }
    for (const sm of SAMPLERS) for (const [k, v] of SS_DEFAULTS) ss.set(sm * 64 + k, v);
    return { rs, tss, ss };
  };
  // The modes offered, all X8R8G8B8: the usual sizes that fit the desktop, then the desktop's own. No larger one:
  // programs take the last.
  const USUAL = [[640, 480], [800, 600], [1024, 768], [1280, 720], [1280, 1024], [1600, 1200], [1920, 1080]];
  const modes = () => {
    const m = model().getAdapterDisplayMode(), d = host.desktop?.(), W = d?.w || m.width, H = d?.h || m.height;
    return [...USUAL.filter(([w, h]) => w <= W && h <= H && (w < W || h < H)), [W, H]];
  };
  const displaySize = () => { const m = model().getAdapterDisplayMode(), d = fullMode ?? host.desktop?.(); return [d?.w || m.width, d?.h || m.height]; };
  const d3d9 = {
    RegisterSoftwareDevice: () => D3DERR_NOTAVAILABLE, GetAdapterCount: () => 1,
    GetAdapterIdentifier: (self, ad, fl, p) => {
      G.fill(p, 1100, 0); G.copyOut(p, new TextEncoder().encode('prism')); G.copyOut(p + 512, new TextEncoder().encode('PRISM Direct3D 9'));
      G.copyOut(p + 1024, new TextEncoder().encode('\\\\.\\DISPLAY1')); return S_OK;
    },
    GetAdapterModeCount: (self, ad, fmt) => (fmt === 22 ? modes().length : 0),
    EnumAdapterModes: (self, ad, fmt, i, p) => {
      const m = fmt === 22 && modes()[i >>> 0];
      return m ? u32(p, [...m, model().getAdapterDisplayMode().refresh, 22]) : D3DERR_INVALIDCALL;
    },
    GetAdapterDisplayMode: (self, ad, p) => {
      const m = model().getAdapterDisplayMode();
      return u32(p, [...displaySize(), m.refresh, m.format]);
    },
    // A display format is X8R8G8B8, R5G6B5, X1R5G5B5 or, full-screen, A2R10G10B10. Windowed, the back buffer is any
    // render target format, UNKNOWN the display's; full-screen, the display's format or that with alpha (test_display_formats).
    CheckDeviceType: (self, ad, type, dfmt, bfmt, windowed) => {
      if (![22, 23, 24].includes(dfmt) && (dfmt !== 35 || windowed)) return D3DERR_NOTAVAILABLE;
      if (!windowed) return bfmt === dfmt || (dfmt === 22 && bfmt === 21) || (dfmt === 24 && bfmt === 25) ? model().checkDeviceType(ad, type, dfmt, bfmt, windowed) : D3DERR_NOTAVAILABLE;
      return d3d9.CheckDeviceFormat(self, ad, type, dfmt, USAGE_RENDERTARGET, 1, bfmt || dfmt);
    },
    // what Windows answers before asking the driver (test_check_device_format): no adapter format, or a buffer as
    // the resource type, is INVALIDCALL; an adapter format that is not a display format (X8R8G8B8, R5G6B5,
    // X1R5G5B5, A2R10G10B10) is not available, nor SRGBWRITE on a surface that is not a render target
    CheckDeviceFormat: (self, ad, type, afmt, usage, rtype, fmt) => {
      if (!afmt || rtype === 6 || rtype === 7) return D3DERR_INVALIDCALL;
      if (![22, 23, 24, 35].includes(afmt) || ((usage & 0x40000) && rtype === 1 && !(usage & USAGE_RENDERTARGET))) return D3DERR_NOTAVAILABLE;
      return model().checkDeviceFormat(afmt, usage, rtype, fmt);
    },
    CheckDeviceMultiSampleType: (self, ad, type, fmt, win, ms, pQ) => { if (pQ) G.set32(pQ, 1); return ms <= 1 ? S_OK : D3DERR_NOTAVAILABLE; },
    // a depth format the device does not make matches nothing
    CheckDepthStencilMatch: (self, ad, type, afmt, rtfmt, dsfmt) => (model().checkDeviceFormat(afmt, USAGE_DEPTHSTENCIL, 1, dsfmt) || model().checkDeviceFormat(afmt, USAGE_RENDERTARGET, 1, rtfmt) ? D3DERR_NOTAVAILABLE : S_OK),
    CheckDeviceFormatConversion: () => S_OK,
    GetDeviceCaps: (self, ad, type, p) => { G.copyOut(p, model().getDeviceCaps()); return S_OK; },
    GetAdapterMonitor: () => 1,
    // D3DPRESENT_PARAMETERS: a windowed device's zero size is its window's client area, written back.
    CreateDevice: (self, ad, type, hwnd, flags, pp, ppDev, v8 = false) => {
      const r = (k) => G.get32(pp + ppAt(k)), windowed = !!r(8);
      if (!v8 && badParams(r)) { outPtr(ppDev, 0); return D3DERR_INVALIDCALL; }
      let w = r(0), hh = r(1);
      if (!w || !hh) { const s = clientSize(ptr.read(pp + ppAt(7)) || hwnd); w = s.w; hh = s.h; G.set32(pp, w); G.set32(pp + 4, hh); }
      const params = { width: w, height: hh, backBufferFormat: r(2) || 22, backBufferCount: r(3) || 1, autoDepthStencilFormat: r(9) ? r(10) : 0, windowed, presentInterval: r(13) };
      host.onDevice?.(params, ptr.read(pp + ppAt(7)) || hwnd);
      // without D3DCREATE_FPU_PRESERVE the runtime sets the x87 to single precision, exceptions masked (0x7f)
      if (!(flags & 2)) host.fpuSetup?.();
      const dev = model().createDevice(params);
      host.made?.(dev);
      const p = make('IDirect3DDevice9', { dev, d3d: self, params, pp: G.copyIn(pp, ppSize), created: [ad, type, hwnd, flags], v8,
        rs: new Map(), tss: new Map(), ss: new Map(), tex: [], rt: [0, 0, 0, 0], ds: 0, streams: [], consts: {}, transforms: new Map() });
      const ob = o(p); ob.devPtr = p;
      Object.assign(ob, defaults(params));
      // the device's own surfaces, as the model holds them
      ob.back = make('IDirect3DSurface9', { devPtr: p, dev, implicit: true, rec: { w, h: hh, format: params.backBufferFormat === 21 ? 21 : 22, usage: USAGE_RENDERTARGET, pool: 0, surf: dev.getBackBuffer(0, 0), dev, lockable: !!(r(11) & 1) } });
      if (params.autoDepthStencilFormat) ob.ds = autoDepth(p, dev, params, dev.getDepthStencilSurface());
      ob.autoDs = ob.ds; ob.rt[0] = ob.back;
      ob.vp = { x: 0, y: 0, width: w, height: hh, minZ: 0, maxZ: 1 }; ob.scissor = [0, 0, w, hh];
      // a NULL hDeviceWindow is the focus window, and a BackBufferCount of 0 is 1, as GetPresentParameters reports them
      const pv = new DataView(ob.pp.buffer, ob.pp.byteOffset);
      if (!ptr.read(pp + ppAt(7))) pv.setUint32(ppAt(7), hwnd, true);
      if (!v8 && !r(3)) pv.setUint32(ppAt(3), 1, true);
      if (!windowed) setMode(p, w, hh);
      addRef(self);
      outPtr(ppDev, p); return S_OK;
    },
  };
  const surfOf = (p) => o(p)?.rec;
  const swapOf = (self) => (o(self).swap ??= make('IDirect3DSwapChain9', { devPtr: self, implicit: true }));
  // The back buffers after the first, made when a program asks for one: render targets of the device's own.
  const chain = (self) => {
    const ob = o(self), pp = new DataView(ob.pp.buffer, ob.pp.byteOffset), rec = surfOf(ob.back);
    return ob.chain ??= Array.from({ length: Math.max(0, pp.getUint32(ppAt(3), true) - 1) }, () => {
      const sp = zeroed(PS); device.CreateRenderTarget(self, rec.w, rec.h, rec.format, 0, 0, 1, sp);
      const x = ptr.read(sp); free(sp);
      Object.assign(o(x), { implicit: true, ref: 0 }); ob.ref--;
      return x;
    });
  };
  function dropChain(self) { const c = o(self).chain; o(self).chain = null; for (const x of c ?? []) destroy(x); }
  const clipIndex = (self, i) => (o(self).v8 ? i : Math.min(i >>> 0, new DataView(model().getDeviceCaps().buffer).getUint32(CAPS_MAXUSERCLIPPLANES, true) - 1));
  const res = (self, iface, hd, props) => make(iface, { h: hd, dev: D(self), devPtr: self, ...props });
  const regs = (ob, kind, n) => (ob.consts[kind] ??= new Uint8Array(n));
  /*
   * How many registers of each kind a hardware device has: MaxVertexShaderConst (256) float constants for vertex
   * shaders, ps_3_0's 224 for pixel shaders, 16 integer and 16 boolean ones. A range past them, or starting below 0,
   * is refused (device.c test_vertex_shader_constant, test_pixel_shader_constant).
   */
  const CONST_REGS = { vsF: 256, psF: 224, vsI: 16, psI: 16, vsB: 16, psB: 16 };
  const setConsts = (kind, size, send) => (self, start, p, n) => {
    if ((start | 0) < 0 || (n | 0) < 0 || (start >>> 0) + (n >>> 0) > (CONST_REGS[kind] ?? 256)) return D3DERR_INVALIDCALL;
    const all = regs(o(self), kind, 256 * size), bytes = G.copyIn(p, n * size);
    if (start * size < all.length) all.set(bytes.subarray(0, Math.max(0, all.length - start * size)), start * size);
    return send(D(self), start, bytes) || S_OK;
  };
  const getConsts = (kind, size) => (self, start, p, n) => { G.copyOut(p, regs(o(self), kind, 256 * size).slice(start * size, (start + n) * size)); return S_OK; };
  const f32 = (b) => new Float32Array(b.buffer, b.byteOffset, b.length / 4);
  const i32 = (b) => new Int32Array(b.buffer, b.byteOffset, b.length / 4);
  /** After a Reset: the device's own targets, everything unbound, every state as on a new device (test_reset). */
  const restart = (self, params) => {
    const ob = o(self);
    ob.recording = 0; ob.inScene = false;
    for (let i = 1; i < 4; i++) if (ob.rt[i]) device.SetRenderTarget(self, i, 0);
    device.SetRenderTarget(self, 0, ob.back);
    device.SetDepthStencilSurface(self, ob.autoDs ?? 0);
    ob.tex.forEach((t, i) => { if (t) device.SetTexture(self, i, 0); });
    ob.streams.forEach((s, i) => { if (s) device.SetStreamSource(self, i, 0, 0, 0); }); ob.streams = [];
    if (ob.ib) device.SetIndices(self, 0);
    if (ob.vs) device.SetVertexShader(self, 0);
    if (ob.ps) device.SetPixelShader(self, 0);
    const { rs, tss, ss } = defaults(params);
    for (const [k, v] of rs) device.SetRenderState(self, k, v);
    for (const [k, v] of tss) device.SetTextureStageState(self, k >> 6, k & 63, v);
    for (const [k, v] of ss) device.SetSamplerState(self, k >> 6, k & 63, v);
    for (const k of ob.transforms.keys()) D(self).setTransform(k, IDENTITY);
    ob.transforms.clear();
    for (const [i, l] of ob.lights ?? []) if (l.on) device.LightEnable(self, i, 0);
  };
  const device = {
    TestCooperativeLevel: (self) => (o(self).lost ? D3DERR_DEVICENOTRESET : S_OK),
    // 512 MB less what the default pool holds, in whole megabytes
    GetAvailableTextureMem: (self) => {
      let used = 0;
      const level = (f, w, hh) => pitchOf(f, w) * rowsOf(f, hh);
      for (const t of objs.values()) {
        if (t.devPtr !== self || t.tex) continue;
        if (t.levels && !t.pool) for (const l of t.levels) used += level(l.format, l.w, l.h);
        else if (t.d && !t.pool) for (let l = 0; l < t.nLevels; l++) used += level(t.format, vdim(t.w, l), vdim(t.hh, l)) * vdim(t.d, l);
        else if (t.rec && !t.rec.pool) used += level(t.rec.format, t.rec.w, t.rec.h);
      }
      return Math.max(0, 512 - Math.ceil(used / 0x100000)) << 20;
    },
    EvictManagedResources: () => {               // a managed texture's every level goes to the model again
      for (const t of objs.values()) if (t.pool === POOL_MANAGED && t.levels) for (const rec of t.levels) if (rec.mem) push(rec, null);
      return S_OK;
    },
    GetDirect3D: (self, pp) => { outPtr(pp, addRef(o(self).d3d)); return S_OK; },
    GetDeviceCaps: (self, p) => { G.copyOut(p, model().getDeviceCaps()); return S_OK; },
    // the display's mode: the desktop's, or what a full-screen device set (test_get_display_mode)
    GetDisplayMode: (self, sw, p) => d3d9.GetAdapterDisplayMode(0, 0, p),
    GetCreationParameters: (self, p) => { const [a, t, w, f] = o(self).created; G.set32(p, a); G.set32(p + 4, t); ptr.write(p + 8, w); G.set32(p + 8 + PS, f); return S_OK; },
    // The cursor's rules (test_cursor); its picture is not drawn. ShowCursor answers what was, and shows nothing without one.
    SetCursorProperties: (self, hx, hy, s) => {
      const r = surfOf(s), pow2 = (n) => n && !(n & (n - 1)), [w, hh] = displaySize();
      if (!r || r.format !== 21 || !pow2(r.w) || !pow2(r.h) || r.w > w || r.h > hh) return D3DERR_INVALIDCALL;
      o(self).cursor = true; return S_OK;
    },
    SetCursorPosition: () => {},
    ShowCursor: (self, show) => { const ob = o(self), was = ob.cursorShown ? 1 : 0; ob.cursorShown = !!(show && ob.cursor); return was; },
    SetDialogBoxMode: () => S_OK,
    // An additional swap chain: a back buffer of its own, a render target the program can draw into; its
    // Present shows nothing. A zero size is the device window's client area, the device's own back buffer size.
    CreateAdditionalSwapChain: (self, p, pp) => {
      if (!p || !pp) return D3DERR_INVALIDCALL;
      const q = o(self).params, r = (k) => G.get32(p + ppAt(k)), w = r(0) || q.width, hh = r(1) || q.height;
      // a fullscreen swap chain, or any on a fullscreen device, is refused (test_swapchain)
      const devPP = new DataView(o(self).pp.buffer, o(self).pp.byteOffset);
      if (!r(8) || !devPP.getUint32(ppAt(8), true)) { outPtr(pp, 0); return D3DERR_INVALIDCALL; }
      if (!r(3)) G.set32(p + ppAt(3), 1);                                   // written back, as Windows does
      const fmt = r(2) || q.backBufferFormat, sp = zeroed(PS);
      const hr = device.CreateRenderTarget(self, w, hh, fmt, 0, 0, 0, sp);
      if (hr) { free(sp); outPtr(pp, 0); return hr; }
      const back = ptr.read(sp); free(sp);
      const pb = G.copyIn(p, ppSize), dv = new DataView(pb.buffer, pb.byteOffset); dv.setUint32(0, w, true); dv.setUint32(4, hh, true); dv.setUint32(8, fmt, true);
      if (!ptr.read(p + ppAt(7))) dv.setUint32(ppAt(7), devPP.getUint32(ppAt(7), true), true);   // NULL: the device's window
      // its back buffer is the swap chain's own, as the device's is the device's: at 0, holding nothing, freed with it
      const sw = make('IDirect3DSwapChain9', { devPtr: self, additional: true, back, pp: pb });
      Object.assign(o(back), { implicit: true, ref: 0, swap: sw }); o(self).ref--;
      outPtr(pp, sw);
      return S_OK;
    },
    SetGammaRamp: () => {}, GetGammaRamp: (self, sw, p) => { const r = new Uint16Array(768); for (let i = 0; i < 768; i++) r[i] = (i & 255) * 257; G.copyOut(p, new Uint8Array(r.buffer)); },
    GetNumberOfSwapChains: () => 1,
    // The implicit swap chain: its methods are the device's (.kkrieger asks for it to present).
    GetSwapChain: (self, i, pp) => { if (i) { outPtr(pp, 0); return D3DERR_INVALIDCALL; } outPtr(pp, addRef(swapOf(self))); return S_OK; },
    /*
     * Reset (test_reset): refused, the device then waiting for a Reset that succeeds, for bad parameters, for a
     * full-screen size no display has, and while the program holds a default-pool resource or one of the device's own
     * surfaces. What a program let go but left bound does not count.
     */
    Reset: (self, pp) => {
      const r = (k) => G.get32(pp + ppAt(k)), ob = o(self), q = ob.params, v8 = ob.v8, windowed = !!r(8);
      const mode = (w, hh) => [...USUAL, ...modes(), displaySize()].some(([a, b]) => a === w && b === hh);
      const held = (x) => x.devPtr === self && x.ref > 0 && !x.tex && (x.rec ? !x.rec.pool : x.pool === 0);
      if ((!v8 && badParams(r)) || (!windowed && !mode(r(0), r(1))) || [...objs.values()].some(held)) { ob.lost = true; return D3DERR_INVALIDCALL; }
      let w = r(0), hh = r(1);
      if (!w || !hh) { const c = clientSize(ptr.read(pp + ppAt(7)) || new DataView(ob.pp.buffer, ob.pp.byteOffset).getUint32(ppAt(7), true)); w ||= c.w; hh ||= c.h; }
      if (!v8) {
        const keep = ptr.read(pp + ppAt(7)) ? 0 : ob.pp.slice(ppAt(7), ppAt(7) + PS);   // NULL keeps the window
        G.set32(pp, w); G.set32(pp + 4, hh);                                            // written back, as at creation
        if (!r(2)) G.set32(pp + ppAt(2), 22);
        if (!r(3)) G.set32(pp + ppAt(3), 1);
        ob.pp = G.copyIn(pp, ppSize).slice();
        if (keep) ob.pp.set(keep, ppAt(7));
      }
      q.width = w; q.height = hh; q.autoDepthStencilFormat = r(9) ? r(10) : 0; q.windowed = windowed;
      D(self).reset({ ...q });
      if (windowed) { if (fullMode?.dev === self) setMode(0); } else setMode(self, w, hh);
      const back = surfOf(ob.back); back.w = w; back.h = hh; freeStore(back); dropChain(self);
      back.lockable = !!(r(PP_FLAGS) & 1);
      // the automatic depth surface comes, goes or changes with the parameters
      const ds = ob.autoDs && surfOf(ob.autoDs);
      if (ds && ds.format === q.autoDepthStencilFormat) Object.assign(ds, { w, h: hh });
      else {
        const old = ob.autoDs; ob.autoDs = q.autoDepthStencilFormat ? autoDepth(self, D(self), q, D(self).createDepthStencilSurface(w, hh, q.autoDepthStencilFormat, 0, 0, 0)) : 0;
        if (old) { if (ob.ds === old) ob.ds = 0; destroy(old); }
      }
      restart(self, q);
      ob.lost = false;
      return S_OK;
    },
    Present: (self) => {
      const wait = host.present?.(); if (wait !== undefined) return wait;
      o(self).presents = (o(self).presents | 0) + 1;
      D(self).present();
      // the buffers turn: each takes the next one's pixels (test_flip), once a program has asked for one
      const ob = o(self);
      if (ob.chain && !headless()) {
        const all = [ob.back, ...ob.chain].map((s) => surfOf(s).surf), d = D(self);
        for (let k = 0; k + 1 < all.length; k++) d.stretchRect(all[k + 1], null, all[k], null, 0);
      }
      host.presented?.();
      return S_OK;
    },
    GetBackBuffer: (self, sw, i, type, pp) => {
      const count = new DataView(o(self).pp.buffer, o(self).pp.byteOffset).getUint32(ppAt(3), true) || 1;
      if (sw || i >>> 0 >= count) { outPtr(pp, 0); return D3DERR_INVALIDCALL; }
      const ob = o(self);
      if (i && !ob.v8) { outPtr(pp, addRef(chain(self)[i - 1])); return S_OK; }
      outPtr(pp, addRef(ob.back)); return S_OK;
    },
    GetRasterStatus: (self, sw, p) => u32(p, [1, 0]),
    CreateTexture: (self, w, hh, levels, usage, fmt, pool, pp) => {
      if (badSize(fmt, w, hh) || badTexture(usage, fmt, pool) || badAutogen(usage, levels, pool)) { outPtr(pp, 0); return D3DERR_INVALIDCALL; }
      let n = levels; if (!n) { n = 1; while ((w >> n) || (hh >> n)) n++; }
      if (usage & USAGE_AUTOGENMIPMAP) n = 1;
      const p = res(self, 'IDirect3DTexture9', hostedBuffer(pool) ? D(self).createTexture(w, hh, levels, usage, fmt, pool) : 0, { w, hh, nLevels: n, usage, format: fmt, pool, faces: 1, id: ++nextId });
      makeLevels(o(p), w, hh, 1);
      outPtr(pp, p); return S_OK;
    },
    CreateCubeTexture: (self, edge, levels, usage, fmt, pool, pp) => {
      if (badSize(fmt, edge, edge) || badTexture(usage, fmt, pool) || badAutogen(usage, levels, pool)) { outPtr(pp, 0); return D3DERR_INVALIDCALL; }
      let n = levels; if (!n) { n = 1; while (edge >> n) n++; }
      if (usage & USAGE_AUTOGENMIPMAP) n = 1;
      const p = res(self, 'IDirect3DCubeTexture9', hostedBuffer(pool) ? D(self).createCubeTexture(edge, levels, usage, fmt, pool) : 0, { w: edge, hh: edge, nLevels: n, usage, format: fmt, pool, faces: 6, id: ++nextId });
      makeLevels(o(p), edge, edge, 6);
      outPtr(pp, p); return S_OK;
    },
    CreateVolumeTexture: (self, w, hh, d, levels, usage, fmt, pool, pp) => {
      // ...and a format the model does not take as a volume outside the scratch pool (ATI1/ATI2: only AMD's drivers
      // do), or a volume
      // render target or depth stencil (test_resource_access); a dynamic one is for the default and system pools
      if (badSize(fmt, w, hh) || !d || (usage & (USAGE_RENDERTARGET | USAGE_DEPTHSTENCIL | USAGE_AUTOGENMIPMAP | 8)) || ((usage & USAGE_DYNAMIC) && (pool === POOL_MANAGED || pool === 3)) || (blockOf(fmt) && pool !== 3 && model().checkDeviceFormat(22, usage, 4, fmt))) { outPtr(pp, 0); return D3DERR_INVALIDCALL; }
      let n = levels; if (!n) { n = 1; while ((w >> n) || (hh >> n) || (d >> n)) n++; }
      outPtr(pp, res(self, 'IDirect3DVolumeTexture9', hosted(pool) ? D(self).createVolumeTexture(w, hh, d, n, usage, fmt, pool) : 0, { w, hh, d, nLevels: n, usage, format: fmt, pool }));
      return S_OK;
    },
    // a buffer is refused in the scratch pool, or as a render target or depth stencil (test_resource_access)
    CreateVertexBuffer: (self, len, usage, fvf, pool, pp) => { if (badBuffer(usage, pool)) { outPtr(pp, 0); return D3DERR_INVALIDCALL; } outPtr(pp, res(self, 'IDirect3DVertexBuffer9', hostedBuffer(pool) ? D(self).createVertexBuffer(len, usage, fvf, pool) : 0, { length: len, usage, fvf, pool, format: 100 })); return S_OK; },
    CreateIndexBuffer: (self, len, usage, fmt, pool, pp) => { if (badBuffer(usage, pool)) { outPtr(pp, 0); return D3DERR_INVALIDCALL; } outPtr(pp, res(self, 'IDirect3DIndexBuffer9', hostedBuffer(pool) ? D(self).createIndexBuffer(len, usage, fmt, pool) : 0, { length: len, usage, pool, format: fmt })); return S_OK; },
    CreateRenderTarget: (self, w, hh, fmt, ms, q, lockable, pp) => {
      if (badSize(fmt, w, hh) || DEPTH_FORMATS.has(fmt) || blockOf(fmt) || badSamples(ms, q)) { outPtr(pp, 0); return D3DERR_INVALIDCALL; }
      const surf = D(self).createRenderTarget(w, hh, fmt, ms, q, lockable);
      outPtr(pp, res(self, 'IDirect3DSurface9', surf, { rec: { w, h: hh, format: fmt, usage: USAGE_RENDERTARGET, pool: 0, surf, dev: D(self), lockable: !!lockable } })); return S_OK;
    },
    CreateDepthStencilSurface: (self, w, hh, fmt, ms, q, discard, pp) => {
      if (!w || !hh || !DEPTH_FORMATS.has(fmt) || badSamples(ms, q)) { outPtr(pp, 0); return D3DERR_INVALIDCALL; }
      const surf = D(self).createDepthStencilSurface(w, hh, fmt, ms, q, discard);
      outPtr(pp, res(self, 'IDirect3DSurface9', surf, { rec: { w, h: hh, format: fmt, usage: USAGE_DEPTHSTENCIL, pool: 0, surf, dev: D(self), lockable: fmt === 70 || fmt === 82 } })); return S_OK;
    },
    // A surface in system memory: a store and nothing on the model (GetRenderTargetData reads back into it).
    // ...not managed, no depth format, and ATI1/ATI2 in the scratch pool only (test_resource_access)
    CreateOffscreenPlainSurface: (self, w, hh, fmt, pool, pp) => { if (badSize(fmt, w, hh) || pool === POOL_MANAGED || DEPTH_FORMATS.has(fmt) || (/^bc[45]$/.test(blockOf(fmt)?.[0]) && pool !== 3)) { outPtr(pp, 0); return D3DERR_INVALIDCALL; } outPtr(pp, res(self, 'IDirect3DSurface9', 0, { rec: { w, h: hh, format: fmt, usage: 0, pool } })); return S_OK; },
    UpdateSurface: (self, s, pSr, d, pDp) => {
      const a = surfOf(s), b = surfOf(d); if (!a || !b) return D3DERR_INVALIDCALL;
      const sr = rect(pSr), dx = pDp ? G.gets32(pDp) : 0, dy = pDp ? G.gets32(pDp + 4) : 0;
      const dr = [dx, dy, dx + (sr ? sr[2] - sr[0] : a.w), dy + (sr ? sr[3] - sr[1] : a.h)];
      if (a.locked || b.locked) return D3DERR_INVALIDCALL;
      pull(a);
      if (copyRect(a, sr, b, dr) !== S_OK) return D3DERR_INVALIDCALL;
      push(b, dr); return S_OK;
    },
    // UpdateTexture(system-memory texture, default-pool texture): each level of the first into the second. SDL 2's
    // Direct3D 9 renderer streams its textures so (Chocolate Doom's frames).
    // A larger source starts at its level of the destination's size, as in wined3d_device_update_texture
    // (test_updatetexture: 8x8 into 2x2 takes levels 2 and 3).
    UpdateTexture: (self, src, dst) => {
      const s = o(src), t = o(dst);
      // from the system-memory pool into the default pool, and nothing else (test_update_texture_pool)
      if (!s || !t || s.pool !== 2 || (t.pool ?? 0) !== 0) return D3DERR_INVALIDCALL;
      const size = (x) => Math.max(x.w ?? x.levels?.[0]?.w ?? 1, x.hh ?? x.levels?.[0]?.h ?? 1, x.d ?? 1);
      let skip = 0; for (let n = size(s ?? {}); n > size(t ?? {}); n >>= 1) skip++;
      if (s?.d && t?.d) {                                                   // volume textures: whole levels of slices
        for (let k = 0; k + skip < s.nLevels && k < t.nLevels; k++) {
          const m = s.mems?.[k + skip]; if (!m || !t.h) continue;
          const rp = pitchOf(t.format, vdim(t.w, k)), sp = rp * rowsOf(t.format, vdim(t.hh, k));
          const bytes = G.copyIn(m, sp * vdim(t.d, k));
          if (t.mems?.[k]) G.copyOut(t.mems[k], bytes);                     // what a later LockBox of it reads
          t.dev.volumeWrite(t.h, k, bytes, blockPitch(t.format, rp), sp);
        }
        return S_OK;
      }
      if (!s?.levels || !t?.levels) return D3DERR_INVALIDCALL;
      if (!s.dirty) return S_OK;                                            // nothing marked since the last one
      for (const face of Array.from({ length: Math.min(s.faces, t.faces) }, (_, f) => f)) {
        for (let k = 0; k + skip < s.nLevels && k < t.nLevels; k++) {
          const a = levelOf(s, face, k + skip), b = levelOf(t, face, k); if (!a?.mem || !b) continue;
          for (const r of dirtyRects(s, a, k + skip)) {
            if (r && (r[2] <= r[0] || r[3] <= r[1])) continue;
            // into the destination's store too: a later StretchRect or GetRenderTargetData reads it (test_mipmap_autogen)
            copyRect(a, r, b, r);
            if (!r && t.h) captured(b);
            push(b, r);
          }
        }
      }
      s.dirty = null;
      return S_OK;
    },
    GetRenderTargetData: (self, src, dst) => { const a = surfOf(src), b = surfOf(dst); if (!a || !b) return D3DERR_INVALIDCALL; pull(a); return copyRect(a, null, b, null); },
    GetFrontBufferData: (self, sw, dst) => { const a = surfOf(o(self).back), b = surfOf(dst); if (!b) return D3DERR_INVALIDCALL; pull(a); return copyRect(a, null, b, null); },
    // Between two of the model's render targets, on the model; otherwise between stores, the source read back first.
    /*
     * StretchRect's refusals, as Wine's stretchrect_test has Windows answer them: a rectangle inverted or outside
     * its surface; a filter other than NONE, POINT or LINEAR; a destination that is a plain texture's level; into an
     * offscreen plain surface, anything but an offscreen plain surface of the same size (Wine itself still lets those
     * through, todo_wine). Both in the default pool.
     */
    StretchRect: (self, src, pSr, dst, pDr, filter) => {
      const a = surfOf(src), b = surfOf(dst); if (!a || !b) return D3DERR_INVALIDCALL;
      const sr = rect(pSr), dr = rect(pDr);
      const bad = (r, s) => r && (r[0] > r[2] || r[1] > r[3] || r[0] < 0 || r[1] < 0 || r[2] > s.w || r[3] > s.h);
      const plain = (s) => !s.tex && !(s.usage & (USAGE_RENDERTARGET | USAGE_DEPTHSTENCIL));
      const size = (r, s) => (r ? [r[2] - r[0], r[3] - r[1]] : [s.w, s.h]).join();
      if (bad(sr, a) || bad(dr, b) || (filter >>> 0) > 2 || a.pool !== 0 || b.pool !== 0) return D3DERR_INVALIDCALL;
      // depth: only whole surfaces of one size, depth into depth (depth_blit_test)
      const depth = (x) => !!(x.usage & USAGE_DEPTHSTENCIL), whole = (r, x) => !r || (r[0] === 0 && r[1] === 0 && r[2] === x.w && r[3] === x.h);
      if (depth(a) || depth(b)) {
        if (!depth(a) || !depth(b) || !whole(sr, a) || !whole(dr, b) || a.w !== b.w || a.h !== b.h) return D3DERR_INVALIDCALL;
        if (a.surf && b.surf && !headless()) D(self).depthBlit?.(a.surf, b.surf);
        return S_OK;
      }
      if (b.tex && !(b.usage & USAGE_RENDERTARGET)) return D3DERR_INVALIDCALL;
      if (plain(b) && (!plain(a) || size(sr, a) !== size(dr, b))) return D3DERR_INVALIDCALL;
      if ((a.usage & USAGE_RENDERTARGET) && (b.usage & USAGE_RENDERTARGET) && a.surf && b.surf && !headless()) return D(self).stretchRect(a.surf, rect(pSr), b.surf, rect(pDr), filter) || S_OK;
      pull(a);
      const hr = yuvOf(a) && !blockOf(b.format) ? copyYuv(a, rect(pSr), b, rect(pDr)) : copyRect(a, rect(pSr), b, rect(pDr));
      push(b, rect(pDr) && clip(b, rect(pDr)));
      return hr;
    },
    // ColorFill: on the model for its render target (the device's targets, viewport and scissor kept); into the store
    // for anything else, then to the model.
    ColorFill: (self, s, pRect, argb) => {
      const r = surfOf(s), rr = rect(pRect); if (!r) return D3DERR_INVALIDCALL;
      // Windows fills only the default pool, never a depth surface, and of a texture only a render target's level
      if ((r.pool ?? 0) !== 0 || (r.usage & USAGE_DEPTHSTENCIL) || (r.tex && !(r.usage & USAGE_RENDERTARGET))) return D3DERR_INVALIDCALL;
      if (blockOf(r.format) && rr && !fits(r.format, r.w, r.h, rr)) return D3DERR_INVALIDCALL;
      if ((r.usage & USAGE_RENDERTARGET) && r.surf && !headless()) {
        const d = D(self);
        if (d.colorFill) return d.colorFill(r.surf, rr, argb >>> 0) || S_OK;
        const rts = [0, 1, 2, 3].map((i) => d.getRenderTarget(i)), vp = d.getViewport(), sc = d.getScissorRect();
        d.setRenderTarget(0, r.surf); for (let i = 1; i < 4; i++) d.setRenderTarget(i, 0);
        d.clear(rr ? [rr] : null, 1, argb >>> 0, 1, 0, true);
        rts.forEach((hd, i) => d.setRenderTarget(i, hd));
        d.setViewport(vp); d.setScissorRect(...sc);
        return S_OK;
      }
      fillRect(r, rr, argb >>> 0);
      push(r, rr && clip(r, rr));
      return S_OK;
    },
    SetRenderTarget: (self, i, s) => {
      const ob = o(self);
      if (i > 3 || (i === 0 && !s)) return D3DERR_INVALIDCALL;
      const rec = surfOf(s);
      if (s && (!(rec?.usage & USAGE_RENDERTARGET) || (ob.base === 'IDirect3DDevice9' && o(s).devPtr !== self))) return D3DERR_INVALIDCALL;   // another device's too
      if (rec?.tex && !rec.surf && rec.tex.h) rec.surf = rec.face < 0 ? rec.tex.dev.getSurfaceLevel(rec.tex.h, rec.level) : rec.tex.dev.getCubeMapSurface(rec.tex.h, rec.face, rec.level);
      rebind(self, ob.rt[i], s); ob.rt[i] = s;
      if (i === 0) { ob.vp = { x: 0, y: 0, width: rec.w, height: rec.h, minZ: 0, maxZ: 1 }; ob.scissor = [0, 0, rec.w, rec.h]; }
      return D(self).setRenderTarget(i, rec?.surf ?? 0) || S_OK;
    },
    GetRenderTarget: (self, i, pp) => { const s = i < 4 ? o(self).rt[i] : 0; outPtr(pp, addRef(s)); return s ? S_OK : D3DERR_NOTFOUND; },
    SetDepthStencilSurface: (self, s) => { if (s && !(surfOf(s)?.usage & USAGE_DEPTHSTENCIL)) return D3DERR_INVALIDCALL; rebind(self, o(self).ds, s); o(self).ds = s; return D(self).setDepthStencilSurface(surfOf(s)?.surf ?? 0) || S_OK; },
    GetDepthStencilSurface: (self, pp) => { const s = o(self).ds; outPtr(pp, addRef(s)); return s ? S_OK : D3DERR_NOTFOUND; },
    BeginScene: (self) => { const ob = o(self); if (ob.inScene) return D3DERR_INVALIDCALL; ob.inScene = true; return D(self).beginScene() || S_OK; },
    EndScene: (self) => { const ob = o(self); if (!ob.inScene) return D3DERR_INVALIDCALL; ob.inScene = false; return D(self).endScene() || S_OK; },
    // Clear: on the model; headless, into the render target's store too (the viewport's rectangle, or those given).
    Clear: (self, count, pRects, flags, color, z, stencil) => {
      if (!count && pRects) return S_OK;          // rectangles given and a count of 0: Windows clears nothing (clear_test)
      if ((flags & 6) && !o(self).ds) return D3DERR_INVALIDCALL;            // depth or stencil, and no such surface
      const rects = count && pRects ? Array.from({ length: count }, (_, i) => rect(pRects + 16 * i)) : null;
      const hr = D(self).clear(rects, flags >>> 0, color >>> 0, z, stencil);
      const ob = o(self), rt0 = surfOf(ob.rt[0]);
      if ((flags & 1) && rt0 && headless()) for (const r of rects ?? [[ob.vp.x, ob.vp.y, ob.vp.x + ob.vp.width, ob.vp.y + ob.vp.height]]) fillRect(rt0, r, color >>> 0);
      return hr || S_OK;
    },
    // The transforms, kept here for GetTransform and MultiplyTransform (identity until set). Multiply as
    // the documentation and wined3d's multiply_matrix have it: the new matrix is pMatrix x the state's.
    SetTransform: (self, st2, p) => { const m = Float32Array.from(floats(p, 16)); o(self).transforms.set(st2, m); return D(self).setTransform(st2, m) || S_OK; },
    GetTransform: (self, st2, p) => { G.copyOut(p, new Uint8Array((o(self).transforms.get(st2) || IDENTITY).slice().buffer)); return S_OK; },
    // it goes to the device's own transforms even while a state block records (test_multiply_transform)
    MultiplyTransform: (self, st2, p) => {
      const a = floats(p, 16), b = o(self).transforms.get(st2) || IDENTITY, m = new Float32Array(16);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) m[i * 4 + j] += a[i * 4 + k] * b[k * 4 + j];
      o(self).transforms.set(st2, m); return D(self).setTransform(st2, m) || S_OK;
    },
    // The fixed function's lights and material: D3DLIGHT9 (type; diffuse, specular, ambient; position,
    // direction; range, falloff, attenuation 0-2, theta, phi) and D3DMATERIAL9 (diffuse, ambient,
    // specular, emissive; power), kept here for the Gets and handed to the device model.
    SetLight: (self, i, p) => {
      if (!p) return D3DERR_INVALIDCALL;
      const f = floats(p + 4, 25), L = { type: G.get32(p), diffuse: [...f.slice(0, 4)], specular: [...f.slice(4, 8)], ambient: [...f.slice(8, 12)],
        position: [...f.slice(12, 15)], direction: [...f.slice(15, 18)], range: f[18], falloff: f[19], attenuation: [...f.slice(20, 23)], theta: f[23], phi: f[24] };
      const dev = o(self); (dev.lights ??= new Map()).set(i, { bytes: G.copyIn(p, 104), on: dev.lights.has(i) && dev.lights.get(i).on });
      return D(self).setLight?.(i, L) || S_OK;
    },
    GetLight: (self, i, p) => { const l = o(self).lights?.get(i); if (!l) return D3DERR_INVALIDCALL; G.copyOut(p, l.bytes); return S_OK; },
    LightEnable: (self, i, on) => {
      const lights = o(self).lights ??= new Map();
      if (!lights.has(i)) {                                             // a light never set: Direct3D's default, white, along +z
        const d = new Float32Array(26); d.set([1, 1, 1], 1); d[18] = 1; new Uint32Array(d.buffer)[0] = 3;
        lights.set(i, { bytes: new Uint8Array(d.buffer), on: false });
        D(self).setLight?.(i, { type: 3, diffuse: [1, 1, 1, 0], specular: [0, 0, 0, 0], ambient: [0, 0, 0, 0], position: [0, 0, 0],
          direction: [0, 0, 1], range: 0, falloff: 0, attenuation: [0, 0, 0], theta: 0, phi: 0 });
      }
      lights.get(i).on = !!on;
      return D(self).lightEnable?.(i, !!on) || S_OK;
    },
    GetLightEnable: (self, i, p) => { const l = o(self).lights?.get(i); if (!l) return D3DERR_INVALIDCALL; G.set32(p, l.on ? 128 : 0); return S_OK; },
    SetMaterial: (self, p) => {
      if (!p) return D3DERR_INVALIDCALL;
      const f = floats(p, 17);
      o(self).material = G.copyIn(p, 68);
      return D(self).setMaterial?.({ diffuse: [...f.slice(0, 4)], ambient: [...f.slice(4, 8)], specular: [...f.slice(8, 12)], emissive: [...f.slice(12, 16)], power: f[16] }) || S_OK;
    },
    GetMaterial: (self, p) => { G.copyOut(p, o(self).material || new Uint8Array(68)); return S_OK; },
    // Direct3D 9 takes a plane past MaxUserClipPlanes as the last one, setting and getting (test_clip_planes_limits)
    SetClipPlane: (self, i, p) => { i = clipIndex(self, i); (o(self).clip ??= new Map()).set(i, G.copyIn(p, 16)); D(self).setClipPlane?.(i, floats(p, 4)); return S_OK; },
    GetClipPlane: (self, i, p) => { G.copyOut(p, o(self).clip?.get(clipIndex(self, i)) ?? new Uint8Array(16)); return S_OK; },
    // On a Direct3D 8 device a viewport beyond the render target is refused, the one SetRenderTarget set kept
    // (D3DERR_INVALIDCALL): GameMaker 8 sets its 640x480 port while drawing into a 320x240 surface, and the
    // room was drawn twice its size, its corner in the middle. Direct3D 9 takes it as given. Both measured
    // under Wine 8.0, a 640x640 viewport on a 1x1 target (Wine's visual test sets one).
    SetViewport: (self, p) => {
      const u = r32s(p, 4), f = floats(p + 16, 2), v = { x: u[0], y: u[1], width: u[2], height: u[3], minZ: f[0], maxZ: f[1] };
      const rt = surfOf(o(self).rt[0]);
      if (o(self).v8 && rt && (v.x + v.width > rt.w || v.y + v.height > rt.h)) return D3DERR_INVALIDCALL;
      // a depth range outside [0, 1] is taken (test_reset), and draws as if within it (depth_clamp_test)
      o(self).vp = v;
      return D(self).setViewport(v) || S_OK;
    },
    GetViewport: (self, p) => {
      const v = o(self).vp, b = new DataView(new ArrayBuffer(24));
      [v.x, v.y, v.width, v.height].forEach((x, i) => b.setUint32(4 * i, x, true)); b.setFloat32(16, v.minZ, true); b.setFloat32(20, v.maxZ, true);
      G.copyOut(p, new Uint8Array(b.buffer)); return S_OK;
    },
    SetRenderState: (self, s, v) => { o(self).rs.set(s, v >>> 0); return D(self).setRenderState(s, v >>> 0) || S_OK; },
    GetRenderState: (self, s, p) => { G.set32(p, o(self).rs.get(s) ?? 0); return S_OK; },
    CreateStateBlock: (self, t, pp) => {
      if (!pp || !SB_TYPES[t] || o(self).recording) { outPtr(pp, 0); return D3DERR_INVALIDCALL; }
      const sb = make('IDirect3DStateBlock9', { devPtr: self, slots: new Map() });
      for (const key of blockKeys(o(self), t)) o(sb).slots.set(key, slotGet(o(self), key));
      outPtr(pp, sb); return S_OK;
    },
    // Recording: until EndStateBlock the device's setters write into a recorder, an object with the device's
    // state containers, empty, and no renderer behind it; what they wrote is what the block holds.
    BeginStateBlock: (self) => {
      const ob = o(self);
      if (ob.recording) return D3DERR_INVALIDCALL;
      ob.recording = make('IDirect3DStateBlock9', { devPtr: self, implicit: true, dev: NO_RENDERER, rt: ob.rt, rs: new Map(), tss: new Map(), ss: new Map(), transforms: new Map(),
        lights: new Map(), clip: new Map(), freq: new Map(), tex: [], streams: [], consts: {}, keys: new Set() });
      return S_OK;
    },
    EndStateBlock: (self, pp) => {
      const ob = o(self), rec = ob.recording;
      if (!rec || !pp) return D3DERR_INVALIDCALL;
      ob.recording = 0;
      const r = o(rec), slots = new Map([...r.keys].map((key) => [key, slotGet(r, key)]));
      for (const k of Object.keys(r)) if (!['iface', 'base', 'ref', 'v8', 'devPtr'].includes(k)) delete r[k];
      // made at 0 (a recording does not count on the device), it is the program's from here (test_refcount)
      Object.assign(r, { slots, ref: 1 }); o(self).ref++;
      outPtr(pp, rec); return S_OK;
    },
    SetClipStatus: () => S_OK, GetClipStatus: (self, p) => u32(p, [0, 0]),
    GetTexture: (self, s, pp) => { outPtr(pp, addRef(o(self).tex[s] ?? 0)); return S_OK; },
    SetTexture: (self, stage, t) => { rebind(self, o(self).tex[stage], t); o(self).tex[stage] = t; return D(self).setTexture(stage, h(t)) || S_OK; },
    GetTextureStageState: (self, s, t, p) => { G.set32(p, o(self).tss.get(s * 64 + t) ?? 0); return S_OK; },
    SetTextureStageState: (self, s, t, v) => { o(self).tss.set(s * 64 + t, v >>> 0); return D(self).setTextureStageState(s, t, v >>> 0) || S_OK; },
    GetSamplerState: (self, s, t, p) => { G.set32(p, o(self).ss.get(s * 64 + t) ?? 0); return S_OK; },
    SetSamplerState: (self, s, t, v) => { o(self).ss.set(s * 64 + t, v >>> 0); return D(self).setSamplerState(s, t, v >>> 0) || S_OK; },
    ValidateDevice: (self, p) => { G.set32(p, 1); return S_OK; },
    // without D3DPTEXTURECAPS_ALPHAPALETTE, which no model reports, an entry's alpha is 0xff (test_set_palette)
    SetPaletteEntries: (self, n, p) => { const e = G.copyIn(p, 1024); for (let i = 3; i < 1024; i += 4) if (e[i] !== 0xff) return D3DERR_INVALIDCALL; return S_OK; },
    GetPaletteEntries: () => D3DERR_INVALIDCALL,
    SetCurrentTexturePalette: () => S_OK, GetCurrentTexturePalette: (self, p) => { G.set32(p, 0); return S_OK; },
    SetScissorRect: (self, p) => { const r = rect(p); o(self).scissor = r; return D(self).setScissorRect(...r) || S_OK; },
    GetScissorRect: (self, p) => { const r = o(self).scissor ?? [0, 0, 0, 0]; G.copyOut(p, new Uint8Array(Int32Array.from(r).buffer)); return S_OK; },
    SetSoftwareVertexProcessing: () => S_OK, GetSoftwareVertexProcessing: () => 0,
    SetNPatchMode: () => S_OK, GetNPatchMode: () => 0,
    /*
     * What the runtime refuses before drawing (device.c test_draw_primitive): any draw without a declaration or an
     * FVF, a UP one of no primitives or of stride 0. An indexed one without indices succeeds and draws nothing. A UP
     * draw, refused for its declaration too, leaves stream 0 unset (and the indices, for the indexed one), as the device itself does it: a state block being recorded does not
     * see it.
     */
    DrawPrimitive: (self, type, start, n) => {
      if (undeclared(self)) return D3DERR_INVALIDCALL;
      mapped(self); return D(self).drawPrimitive(type, start, n) || S_OK;
    },
    DrawIndexedPrimitive: (self, ...a) => {
      if (undeclared(self)) return D3DERR_INVALIDCALL;
      if (!o(self).ib) return S_OK;
      mapped(self); return D(self).drawIndexedPrimitive(...a) || S_OK;
    },
    DrawPrimitiveUP: (self, type, n, p, stride) => {
      if (!n || !stride) return D3DERR_INVALIDCALL;
      if (undeclared(self)) { unsetUP(self, false, stride); return D3DERR_INVALIDCALL; }
      mapped(self); const [v, st] = packed(self, p, VERTS[type](n), stride);
      const r = D(self).drawPrimitiveUP(type, n, v, st) || S_OK;
      unsetUP(self, false); return r;
    },
    DrawIndexedPrimitiveUP: (self, type, minIndex, numVerts, n, pIdx, ifmt, pV, stride) => {
      if (!n || !stride) return D3DERR_INVALIDCALL;
      if (undeclared(self)) { unsetUP(self, true, stride); return D3DERR_INVALIDCALL; }
      mapped(self);
      const [v, st] = packed(self, pV, minIndex + numVerts, stride);
      const r = D(self).drawIndexedPrimitiveUP(type, minIndex, numVerts, n, G.copyIn(pIdx, VERTS[type](n) * (ifmt === 102 ? 4 : 2)), ifmt, v, st) || S_OK;
      unsetUP(self, true); return r;
    },
    /*
     * ProcessVertices, the fixed function's transform on the CPU: vertices of the current FVF from stream 0, their
     * position times WORLD x VIEW x PROJECTION, divided by w and mapped to the viewport, written as XYZRHW into the
     * destination buffer at DestIndex. The diffuse and specular colours and the texture coordinate sets both
     * formats have are copied, unless D3DPV_DONOTCOPYDATA. Not done: lighting, a vertex declaration or a vertex
     * shader as the source, clipping flags.
     */
    ProcessVertices: (self, srcStart, dstIndex, n, pDest, a5, a6) => {
      const d = o(self), flags = d.v8 ? a5 : a6, fvf = d.fvf, b = pDest ? o(pDest) : null, s0 = d.streams[0];
      if (!fvf || (fvf & 0x400e) !== 2 || !b || (b.fvf & 0x400e) !== 4 || !s0?.[0]) return D3DERR_INVALIDCALL;
      const sb = o(s0[0]), ss = s0[2] || fvfSize(fvf), ds = fvfSize(b.fvf);
      if ((dstIndex + n) * ds > b.length || s0[1] + (srcStart + n) * ss > sb.length) return D3DERR_INVALIDCALL;
      sb.mem ||= zeroed(sb.length); b.mem ||= zeroed(b.length);
      const X = (k) => d.transforms.get(k) || IDENTITY;
      const mul = (A, B) => Float32Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((t, k) => t + A[(i & ~3) + k] * B[4 * k + (i & 3)], 0));
      const M = mul(mul(X(256), X(2)), X(3)), vp = d.vp;
      const src = G.copyIn(sb.mem + s0[1] + srcStart * ss, n * ss), out = G.copyIn(b.mem + dstIndex * ds, n * ds).slice();
      const sv = new DataView(src.buffer, src.byteOffset, src.length), dv = new DataView(out.buffer);
      const sp = new Map(fvfParts(fvf).map(([nm, sz, off]) => [nm, [sz, off]])), dp = fvfParts(b.fvf);
      for (let v = 0; v < n; v++) {
        const at = v * ss, to = v * ds, p = [0, 1, 2].map((k) => sv.getFloat32(at + 4 * k, true));
        const c = [0, 1, 2, 3].map((j) => p[0] * M[j] + p[1] * M[4 + j] + p[2] * M[8 + j] + M[12 + j]), rhw = 1 / c[3];
        [vp.x + (1 + c[0] * rhw) * vp.width / 2, vp.y + (1 - c[1] * rhw) * vp.height / 2, vp.minZ + c[2] * rhw * (vp.maxZ - vp.minZ), rhw]
          .forEach((x, k) => dv.setFloat32(to + 4 * k, x, true));
        if (flags & 1) continue;                                                        // D3DPV_DONOTCOPYDATA
        for (const [nm, sz, off] of dp) {
          const from = sp.get(nm);
          if (from && nm !== 'pos4') out.set(src.subarray(at + from[1], at + from[1] + Math.min(sz, from[0])), to + off);
        }
      }
      G.copyOut(b.mem + dstIndex * ds, out);
      if (b.h) b.dev.bufferWrite(b.h, dstIndex * ds, out);
      return S_OK;
    },
    // D3DVERTEXELEMENT9s to D3DDECL_END (stream 0xFF).
    CreateVertexDeclaration: (self, p, pp) => {
      let n = 0; while (n < 64 && G.get16(p + 8 * n) !== 0xff) n++;
      const bytes = G.copyIn(p, 8 * (n + 1)), dv = new DataView(bytes.buffer);
      const els = Array.from({ length: n }, (_, i) => ({ stream: dv.getUint16(8 * i, true), offset: dv.getUint16(8 * i + 2, true), type: bytes[8 * i + 4],
        method: bytes[8 * i + 5], usage: bytes[8 * i + 6], usageIndex: bytes[8 * i + 7] }));
      if (els.some((e) => e.type === 17 || e.offset & 3)) { outPtr(pp, 0); return E_FAIL; }   // D3DDECLTYPE_UNUSED before the end; an offset off 4 bytes
      outPtr(pp, res(self, 'IDirect3DVertexDeclaration9', D(self).createVertexDeclaration(els), { bytes })); return S_OK;
    },
    /*
     * The runtime converts between the two. After SetFVF, GetVertexDeclaration answers a declaration made from the FVF
     * (one per FVF, kept by the device; SetFVF(0) changes nothing); after SetVertexDeclaration, GetFVF answers the declaration's FVF, which
     * Windows gives only for a position element (device.c's decl_to_fvf_tests), 0 otherwise. Neither changes what draws.
     */
    SetVertexDeclaration: (self, d) => {
      const ob = o(self); rebind(self, ob.decl, d); ob.decl = d; ob.fvf = 0; ob.fvfDecl = 0; ob.declFvf = d ? fvfOfDecl(o(d).bytes) : 0;
      return D(self).setVertexDeclaration(h(d)) || S_OK;
    },
    GetVertexDeclaration: (self, pp) => { const ob = o(self); outPtr(pp, addRef(ob.decl || ob.fvfDecl || 0)); return S_OK; },
    SetFVF: (self, fvf) => {
      const ob = o(self); fvf >>>= 0;
      if (!fvf) return S_OK;                                                            // no FVF: nothing changes
      rebind(self, ob.decl, 0); ob.fvf = fvf; ob.decl = 0; ob.declFvf = 0;
      ob.fvfDecls ||= new Map();
      if (fvf && !ob.fvfDecls.has(fvf)) {
        const els = declOfFvf(fvf), bytes = new Uint8Array(8 * (els.length + 1)), dv = new DataView(bytes.buffer);
        els.forEach((e, i) => { dv.setUint16(8 * i, 0, true); dv.setUint16(8 * i + 2, e.offset, true); bytes.set([e.type, 0, e.usage, e.usageIndex], 8 * i + 4); });
        bytes.set([0xff, 0, 0, 0, 17, 0, 0, 0], 8 * els.length);                      // D3DDECL_END()
        // the device's: what the program counts is only what GetVertexDeclaration gave it (implicit: kept at 0)
        const d = res(self, 'IDirect3DVertexDeclaration9', D(self).createVertexDeclaration(els.map((e) => ({ stream: 0, method: 0, ...e }))), { bytes, implicit: true });
        o(d).ref = 0; ob.fvfDecls.set(fvf, d);
      }
      ob.fvfDecl = ob.fvfDecls.get(fvf);
      return D(self).setFVF(fvf) || S_OK;
    },
    GetFVF: (self, p) => { const ob = o(self); G.set32(p, ob.fvf || ob.declFvf || 0); return S_OK; },
    CreateVertexShader: (self, p, pp) => { const t = shaderTokens(p); if (badShader(t, false, !!((o(self).created?.[3] ?? 0) & 0xa0))) return D3DERR_INVALIDCALL; outPtr(pp, res(self, 'IDirect3DVertexShader9', D(self).createVertexShader(t), { tokens: t })); return S_OK; },
    CreatePixelShader: (self, p, pp) => { const t = shaderTokens(p); if (badShader(t, true)) return D3DERR_INVALIDCALL; outPtr(pp, res(self, 'IDirect3DPixelShader9', D(self).createPixelShader(t), { tokens: t })); return S_OK; },
    SetVertexShader: (self, s) => { rebind(self, o(self).vs, s); o(self).vs = s; return D(self).setVertexShader(h(s)) || S_OK; },
    GetVertexShader: (self, pp) => { outPtr(pp, addRef(o(self).vs ?? 0)); return S_OK; },
    SetPixelShader: (self, s) => { rebind(self, o(self).ps, s); o(self).ps = s; return D(self).setPixelShader(h(s)) || S_OK; },
    GetPixelShader: (self, pp) => { outPtr(pp, addRef(o(self).ps ?? 0)); return S_OK; },
    SetVertexShaderConstantF: setConsts('vsF', 16, (d, s, b) => d.setVertexShaderConstantF(s, f32(b))),
    SetVertexShaderConstantI: setConsts('vsI', 16, (d, s, b) => d.setVertexShaderConstantI(s, i32(b))),
    SetVertexShaderConstantB: setConsts('vsB', 4, (d, s, b) => d.setVertexShaderConstantB(s, new Uint32Array(b.buffer, b.byteOffset, b.length / 4))),
    SetPixelShaderConstantF: setConsts('psF', 16, (d, s, b) => d.setPixelShaderConstantF(s, f32(b))),
    SetPixelShaderConstantI: setConsts('psI', 16, (d, s, b) => d.setPixelShaderConstantI(s, i32(b))),
    SetPixelShaderConstantB: setConsts('psB', 4, (d, s, b) => d.setPixelShaderConstantB(s, new Uint32Array(b.buffer, b.byteOffset, b.length / 4))),
    GetVertexShaderConstantF: getConsts('vsF', 16), GetVertexShaderConstantI: getConsts('vsI', 16), GetVertexShaderConstantB: getConsts('vsB', 4),
    GetPixelShaderConstantF: getConsts('psF', 16), GetPixelShaderConstantI: getConsts('psI', 16), GetPixelShaderConstantB: getConsts('psB', 4),
    // a stream set to NULL keeps its offset and its stride (test_set_stream_source, test_refcount)
    SetStreamSource: (self, n, b, off, stride) => { const was = o(self).streams[n]; rebind(self, was?.[0], b); o(self).streams[n] = b ? [b, off, stride] : [0, was?.[1] ?? 0, was?.[2] ?? 0]; return D(self).setStreamSource(n, h(b), off, stride) || S_OK; },
    GetStreamSource: (self, n, pp, pOff, pStride) => { const [b = 0, off = 0, st = 0] = o(self).streams[n] ?? []; outPtr(pp, addRef(b)); G.set32(pOff, off); G.set32(pStride, st); return S_OK; },
    // refused: no count, both kinds at once, stream 0 stepped by instances (stream_test)
    SetStreamSourceFreq: (self, n, f) => { if (!f || f >>> 30 === 3 || (!n && f >>> 31)) return D3DERR_INVALIDCALL; (o(self).freq ??= new Map()).set(n, f >>> 0); D(self).setStreamSourceFreq?.(n, f >>> 0); return S_OK; },
    GetStreamSourceFreq: (self, n, p) => { G.set32(p, o(self).freq?.get(n) ?? 1); return S_OK; },
    SetIndices: (self, b) => { rebind(self, o(self).ib, b); o(self).ib = b; return D(self).setIndices(h(b)) || S_OK; },
    GetIndices: (self, pp) => { outPtr(pp, addRef(o(self).ib ?? 0)); return S_OK; },
    DrawRectPatch: () => D3DERR_INVALIDCALL, DrawTriPatch: () => D3DERR_INVALIDCALL, DeletePatch: () => S_OK,
    // Queries: an event is done as soon as it is asked; others are not here.
    // a type it does not make leaves the out pointer as it was (test_query_support)
    CreateQuery: (self, type, pp) => { if (type !== 8) return D3DERR_NOTAVAILABLE; if (pp) outPtr(pp, make('IDirect3DQuery9', { type, devPtr: self })); return S_OK; },
  };
  /*
   * STATE BLOCKS. A block is a map of slots, `kind:index` -> value. A slot is read off a device (or off a
   * recorder, which has the device's containers) by slotGet and set back through the device's own method by
   * slotPut, so the renderer sees an Apply as it sees the program's calls. Which slots a block of each type
   * holds was measured on Wine 8.0 (tools/oracle/d3d9sbsets.c): the same render states, stage states and
   * sampler states for every stage and sampler.
   */
  const sbScratch = (n) => (scratchMem.n >= n ? scratchMem.p : (scratchMem.p && free(scratchMem.p), Object.assign(scratchMem, { p: zeroed(n), n })).p);
  const scratchMem = { p: 0, n: 0 };
  const putBytes = (b, f) => { const p = sbScratch(b.length); G.copyOut(p, b); return f(p); };
  const CONSTS = { vsF: [16, 'VertexShaderConstantF'], vsI: [16, 'VertexShaderConstantI'], vsB: [4, 'VertexShaderConstantB'],
    psF: [16, 'PixelShaderConstantF'], psI: [16, 'PixelShaderConstantI'], psB: [4, 'PixelShaderConstantB'] };
  const SLOT = {
    rs: [(ob, i) => ob.rs.get(i) ?? 0, (d, i, v) => device.SetRenderState(d, i, v)],
    tss: [(ob, i) => ob.tss.get(i) ?? 0, (d, i, v) => device.SetTextureStageState(d, i >> 6, i & 63, v)],
    ss: [(ob, i) => ob.ss.get(i) ?? 0, (d, i, v) => device.SetSamplerState(d, i >> 6, i & 63, v)],
    xf: [(ob, i) => (ob.transforms.get(i) ?? IDENTITY).slice(), (d, i, v) => putBytes(new Uint8Array(v.buffer), (p) => device.SetTransform(d, i, p))],
    light: [(ob, i) => ob.lights?.get(i)?.bytes, (d, i, v) => v && putBytes(v, (p) => device.SetLight(d, i, p))],
    lighton: [(ob, i) => ob.lights?.get(i)?.on, (d, i, v) => v !== undefined && device.LightEnable(d, i, v ? 1 : 0)],
    material: [(ob) => ob.material?.slice() ?? new Uint8Array(68), (d, i, v) => putBytes(v, (p) => device.SetMaterial(d, p))],
    vp: [(ob) => ({ ...ob.vp }), (d, i, v) => {
      const b = new DataView(new ArrayBuffer(24));
      [v.x, v.y, v.width, v.height].forEach((x, k) => b.setUint32(4 * k, x, true)); b.setFloat32(16, v.minZ, true); b.setFloat32(20, v.maxZ, true);
      return putBytes(new Uint8Array(b.buffer), (p) => device.SetViewport(d, p));
    }],
    clip: [(ob, i) => ob.clip?.get(i)?.slice() ?? new Uint8Array(16), (d, i, v) => putBytes(v, (p) => device.SetClipPlane(d, i, p))],
    scissor: [(ob) => ob.scissor?.slice(), (d, i, v) => v && putBytes(new Uint8Array(Int32Array.from(v).buffer), (p) => device.SetScissorRect(d, p))],
    tex: [(ob, i) => ob.tex[i] ?? 0, (d, i, v) => device.SetTexture(d, i, v)],
    // Capture takes a stream's buffer and stride but keeps the offset the block had (Wine's test marks it
    // SB_QUIRK_STREAM_OFFSET_NOT_UPDATED): slotCapture passes the old value in.
    stream: [(ob, i, old) => { const [b = 0, off = 0, st = 0] = ob.streams[i] ?? []; return [b, old ? old[1] : off, st]; },
      (d, i, v) => device.SetStreamSource(d, i, ...v)],
    freq: [(ob, i) => ob.freq?.get(i) ?? 1, (d, i, v) => device.SetStreamSourceFreq(d, i, v)],
    ib: [(ob) => ob.ib ?? 0, (d, i, v) => device.SetIndices(d, v)],
    // The vertex declaration and the FVF are one state: the one set last. A block holding neither sets nothing.
    vdecl: [(ob) => [ob.decl ?? 0, ob.fvf ?? 0], (d, i, [decl, fvf]) => (fvf ? device.SetFVF(d, fvf) : decl ? device.SetVertexDeclaration(d, decl) : 0)],
    vs: [(ob) => ob.vs ?? 0, (d, i, v) => device.SetVertexShader(d, v)],
    ps: [(ob) => ob.ps ?? 0, (d, i, v) => device.SetPixelShader(d, v)],
  };
  for (const [kind, [size, name]] of Object.entries(CONSTS)) {
    SLOT[kind] = [(ob, i) => regs(ob, kind, 256 * size).slice(i * size, (i + 1) * size), (d, i, v) => putBytes(v, (p) => device[`Set${name}`](d, i, p, 1))];
  }
  const keyOf = (kind, i = 0) => `${kind}:${i}`;
  const slotGet = (ob, key, old) => { const [kind, i] = key.split(':'); return SLOT[kind][0](ob, +i, old); };
  const slotPut = (d, key, v) => { const [kind, i] = key.split(':'); return SLOT[kind][1](d, +i, v); };
  const span = (ranges) => ranges.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => a + k));
  const RS_ALL = span([[7, 9], [14, 16], [19, 20], [22, 29], [34, 38], [48, 48], [52, 60], [128, 137], [139, 143], [145, 148], [151, 152], [154, 163], [165, 168], [170, 176], [178, 195], [198, 209]]);
  const RS_VERTEX = span([[9, 9], [22, 22], [28, 29], [34, 38], [48, 48], [136, 137], [139, 143], [145, 148], [151, 152], [154, 163], [166, 167], [170, 170], [172, 173], [178, 184]]);
  const RS_PIXEL = span([[7, 9], [14, 16], [19, 20], [23, 27], [36, 38], [52, 60], [128, 135], [168, 168], [171, 171], [174, 176], [185, 188], [190, 195], [198, 209]]);
  const TSS_PIXEL = span([[1, 11], [22, 24], [26, 28]]);
  const STAGES = [...Array(8).keys()], TEXUNITS = [...Array(16).keys(), 257, 258, 259, 260];
  // D3DSBT_ALL 1, D3DSBT_PIXELSTATE 2, D3DSBT_VERTEXSTATE 3
  const SB_TYPES = {
    1: { rs: RS_ALL, tss: [...TSS_PIXEL, 32], ss: span([[1, 13]]), all: true, vertex: true, pixel: true },
    2: { rs: RS_PIXEL, tss: TSS_PIXEL, ss: span([[1, 12]]), pixel: true },
    3: { rs: RS_VERTEX, tss: [11, 24], ss: [13], vertex: true },
  };
  const blockKeys = (ob, type) => {
    const T = SB_TYPES[type], keys = T.rs.map((s) => keyOf('rs', s));
    for (const st of STAGES) for (const t of T.tss) keys.push(keyOf('tss', st * 64 + t));
    for (const sm of TEXUNITS) for (const t of T.ss) keys.push(keyOf('ss', sm * 64 + t));
    if (T.vertex) {
      for (const i of ob.lights?.keys() ?? []) keys.push(keyOf('light', i), keyOf('lighton', i));
      for (const k of ['vsF', 'vsI', 'vsB']) for (let i = 0; i < (k === 'vsF' ? 256 : 16); i++) keys.push(keyOf(k, i));
      keys.push(keyOf('vs'), keyOf('vdecl'));
    }
    if (T.pixel) {
      for (const k of ['psF', 'psI', 'psB']) for (let i = 0; i < (k === 'psF' ? 224 : 16); i++) keys.push(keyOf(k, i));
      keys.push(keyOf('ps'));
    }
    if (T.all) {
      for (const i of [2, 3, ...span([[16, 23], [256, 511]])]) keys.push(keyOf('xf', i));
      for (let i = 0; i < 6; i++) keys.push(keyOf('clip', i));
      for (const i of TEXUNITS) keys.push(keyOf('tex', i));
      for (let i = 0; i < 16; i++) keys.push(keyOf('stream', i), keyOf('freq', i));
      keys.push(keyOf('material'), keyOf('vp'), keyOf('scissor'), keyOf('ib'));
    }
    return keys;
  };
  // What each setter writes, as slot keys: a recorder notes them.
  const RECORDS = {
    SetRenderState: (s) => [keyOf('rs', s)], SetTextureStageState: (st, t) => [keyOf('tss', st * 64 + t)], SetSamplerState: (sm, t) => [keyOf('ss', sm * 64 + t)],
    SetTransform: (t) => [keyOf('xf', t)], SetLight: (i) => [keyOf('light', i)], LightEnable: (i) => [keyOf('lighton', i)],
    SetMaterial: () => [keyOf('material')], SetViewport: () => [keyOf('vp')], SetClipPlane: (i) => [keyOf('clip', i)], SetScissorRect: () => [keyOf('scissor')],
    SetTexture: (i) => [keyOf('tex', i)], SetStreamSource: (i) => [keyOf('stream', i)], SetStreamSourceFreq: (i) => [keyOf('freq', i)], SetIndices: () => [keyOf('ib')],
    SetVertexDeclaration: () => [keyOf('vdecl')], SetFVF: () => [keyOf('vdecl')], SetVertexShader: () => [keyOf('vs')], SetPixelShader: () => [keyOf('ps')],
  };
  for (const [kind, [, name]] of Object.entries(CONSTS)) RECORDS[`Set${name}`] = (start, p, n) => Array.from({ length: n }, (_, k) => keyOf(kind, start + k));
  // A shared handle (pSharedHandle, each Create*'s last argument) is Direct3D 9Ex's: Direct3D 9 refuses one with
  // E_NOTIMPL and makes nothing (test_shared_handle). Direct3D 8's calls have no such argument.
  for (const [name, n] of Object.entries({ CreateTexture: 8, CreateVolumeTexture: 9, CreateCubeTexture: 7, CreateVertexBuffer: 6,
    CreateIndexBuffer: 6, CreateRenderTarget: 8, CreateDepthStencilSurface: 8, CreateOffscreenPlainSurface: 6 })) {
    const create = device[name];
    device[name] = (self, ...a) => (a.length >= n && a[n - 1] ? E_NOTIMPL : create(self, ...a));
  }
  // D3DFMT_UNKNOWN: every creation refuses it and clears the out pointer (test_format_unknown); [format, out] indices.
  for (const [name, [f, out]] of Object.entries({ CreateTexture: [4, 6], CreateVolumeTexture: [5, 7], CreateCubeTexture: [3, 5],
    CreateRenderTarget: [2, 6], CreateDepthStencilSurface: [2, 6], CreateOffscreenPlainSurface: [2, 4] })) {
    const create = device[name];
    device[name] = (self, ...a) => { if (a[f]) return create(self, ...a); outPtr(a[out], 0); return D3DERR_INVALIDCALL; };
  }
  for (const [name, keys] of Object.entries(RECORDS)) {
    const set = device[name];
    device[name] = (self, ...a) => {
      const rec = o(self).recording;
      if (!rec) return set(self, ...a);
      const hr = set(rec, ...a);
      if (!hr) for (const k of keys(...a)) o(rec).keys.add(k);
      return hr;
    };
  }
  const stateBlock = {
    GetDevice: getDevice,
    Capture: (self) => {
      const ob = o(self), d = o(ob.devPtr);
      if (d.recording) return D3DERR_INVALIDCALL;
      for (const [key, v] of ob.slots) ob.slots.set(key, slotGet(d, key, v));
      return S_OK;
    },
    Apply: (self) => {
      const ob = o(self);
      if (o(ob.devPtr).recording) return D3DERR_INVALIDCALL;
      for (const [key, v] of ob.slots) slotPut(ob.devPtr, key, v);
      return S_OK;
    },
  };

  const swapChain = {
    Present: (self, a, b, c, d) => (o(self).additional ? S_OK : device.Present(o(self).devPtr, a, b, c, d)),
    // an index past BackBufferCount is refused, the out pointer left as it was; its buffers are one surface here
    GetBackBuffer: (self, i, type, pp) => {
      const ob = o(self);
      if (!ob.additional) return pp ? device.GetBackBuffer(ob.devPtr, 0, i, type, pp) : D3DERR_INVALIDCALL;
      if (!pp || i >>> 0 >= new DataView(ob.pp.buffer, ob.pp.byteOffset).getUint32(ppAt(3), true)) return D3DERR_INVALIDCALL;
      outPtr(pp, addRef(ob.back)); return S_OK;
    },
    GetFrontBufferData: (self, s) => device.GetFrontBufferData(o(self).devPtr, 0, s),
    GetRasterStatus: (self, p) => device.GetRasterStatus(o(self).devPtr, 0, p),
    GetDisplayMode: (self, p) => device.GetDisplayMode(o(self).devPtr, 0, p),
    GetDevice: getDevice,
    GetPresentParameters: (self, p) => {
      if (o(self).additional) { G.copyOut(p, o(self).pp); return S_OK; }
      const d = o(o(self).devPtr), q = d.params, b = d.pp.slice(), dv = new DataView(b.buffer);
      dv.setUint32(0, q.width, true); dv.setUint32(4, q.height, true);
      G.copyOut(p, b); return S_OK;
    },
  };

  // ---- D3DX -------------------------------------------------------------------------------------------
  const blobObj = (u8) => { const d = alloc(u8.length); G.copyOut(d, u8); return make('ID3DXBuffer', { mem: d, ownsMem: true, size: u8.length }); };
  const xbuffer = { GetBufferPointer: (self) => o(self).mem, GetBufferSize: (self) => o(self).size };
  /*
   * ID3DXMatrixStack (D3DXCreateMatrixStack), as Wine's d3dx9_36/math.c: the matrices in guest memory,
   * GetTop a pointer to the top one. An operation multiplies the top on the right ("MultMatrix": top x M),
   * its Local form on the left (M x top) -- D3DX's row vectors, so Local applies M first. Atrium (2008)
   * builds its scene's transforms with one.
   */
  const math = d3dxMath(G);
  const stackTop = (s) => s.mem + 64 * s.depth;
  // The operation's matrix made in JavaScript and multiplied with the top, read once and written once (Atrium makes
  // thousands a frame; through a matrix in guest memory and D3DXMatrixMultiply, they cost a third of its time).
  const stackOp = (mk) => (local) => (self, ...a) => {
    const s = o(self), t = stackTop(s), m = mk(...a), top = math.read(t);
    math.write(t, local ? math.mul(m, top) : math.mul(top, m));
    return S_OK;
  };
  const rotAxis = stackOp(math.D3DXMatrixRotationAxis.pure);
  const rotYPR = stackOp(math.D3DXMatrixRotationYawPitchRoll.pure);
  const scale = stackOp(math.D3DXMatrixScaling.pure);
  const translate = stackOp(math.D3DXMatrixTranslation.pure);
  const mult = stackOp((pm) => math.read(pm));
  const matrixStack = {
    Push: (self) => {
      const s = o(self);
      if (s.depth + 1 >= s.cap) { const mem = alloc(128 * s.cap); G.copyOut(mem, G.copyIn(s.mem, 64 * s.cap)); free(s.mem); s.mem = mem; s.cap *= 2; }
      G.copyOut(stackTop(s) + 64, G.copyIn(stackTop(s), 64)); s.depth++; return S_OK;
    },
    Pop: (self) => { const s = o(self); if (s.depth) s.depth--; return S_OK; },
    LoadIdentity: (self) => (math.D3DXMatrixIdentity[1](stackTop(o(self))), S_OK),
    LoadMatrix: (self, pm) => { if (!pm) return D3DERR_INVALIDCALL; G.copyOut(stackTop(o(self)), G.copyIn(pm, 64)); return S_OK; },
    MultMatrix: mult(false), MultMatrixLocal: mult(true),
    RotateAxis: rotAxis(false), RotateAxisLocal: rotAxis(true),
    RotateYawPitchRoll: rotYPR(false), RotateYawPitchRollLocal: rotYPR(true),
    Scale: scale(false), ScaleLocal: scale(true), Translate: translate(false), TranslateLocal: translate(true),
    GetTop: (self) => stackTop(o(self)),
  };
  const createMatrixStack = (flags, pp) => {
    if (!pp) return D3DERR_INVALIDCALL;
    const cap = 32, mem = alloc(64 * cap);
    math.D3DXMatrixIdentity[1](mem);
    outPtr(pp, make('ID3DXMatrixStack', { mem, cap, depth: 0 }));
    return S_OK;
  };
  const ctab = {
    GetBufferPointer: (self) => o(self).mem, GetBufferSize: (self) => o(self).size,
    GetDesc: (self, p) => { G.set32(p, 0); G.set32(p + PS, o(self).version); G.set32(p + PS + 4, o(self).consts.length); return S_OK; },
    GetConstantByName: (self, hc, name) => { const s = G.cstr(name), i = o(self).consts.findIndex((c) => c.name === s); return i < 0 ? 0 : i + 1; },
    GetConstant: (self, hc, i) => (i < o(self).consts.length ? i + 1 : 0),
    GetConstantElement: (self, hc) => hc,
    GetSamplerIndex: (self, hc) => o(self).consts[hc - 1]?.regIndex ?? -1,
    // D3DXCONSTANT_DESC: Name, RegisterSet, RegisterIndex, RegisterCount, Class, Type, Rows, Columns, Elements, StructMembers, Bytes, DefaultValue.
    GetConstantDesc: (self, hc, p, pCount) => {
      const c = o(self).consts[hc - 1]; if (!c) return D3DERR_INVALIDCALL;
      if (p) {
        G.fill(p, 40 + 2 * PS, 0);
        u32(p + PS, [c.regSet, c.regIndex, c.regCount, c.rows > 1 ? 3 : c.columns > 1 ? 1 : 0, c.type ?? 3, c.rows || 1, c.columns || 1, 1, 0, 4 * (c.rows || 1) * (c.columns || 1)]);
      }
      if (pCount) G.set32(pCount, 1); return S_OK;
    },
    SetDefaults: () => S_OK,
  };
  // A constant's registers set on the device the table's shader runs on: four floats a register; a
  // matrix as fxc packs it by default (column-major: register i holds column i).
  const setRegs = (self, dev, hc, f4) => {
    const t = o(self), c = t.consts[hc - 1]; if (!c) return D3DERR_INVALIDCALL;
    const d = D(dev), n = Math.min(c.regCount, f4.length / 4), data = f4.subarray(0, 4 * n);
    if (c.regSet === 2) (t.ps ? d.setPixelShaderConstantF : d.setVertexShaderConstantF).call(d, c.regIndex, data);
    else if (c.regSet === 1) (t.ps ? d.setPixelShaderConstantI : d.setVertexShaderConstantI).call(d, c.regIndex, Int32Array.from(data));
    else if (c.regSet === 0) (t.ps ? d.setPixelShaderConstantB : d.setVertexShaderConstantB).call(d, c.regIndex, Uint32Array.from(data.filter((v, i) => i % 4 === 0)));
    return S_OK;
  };
  const vec4 = (vals) => { const f = new Float32Array(Math.ceil(vals.length / 4) * 4); f.set(vals); return f; };
  const matRegs = (m, transpose) => { const f = new Float32Array(16); for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) f[r * 4 + c] = transpose ? m[c * 4 + r] : m[r * 4 + c]; return f; };
  Object.assign(ctab, {
    SetFloat: (self, dev, hc, v) => setRegs(self, dev, hc, vec4([v])),
    SetInt: (self, dev, hc, v) => setRegs(self, dev, hc, vec4([v | 0])),
    SetBool: (self, dev, hc, v) => setRegs(self, dev, hc, vec4([v ? 1 : 0])),
    SetVector: (self, dev, hc, p) => setRegs(self, dev, hc, Float32Array.from(floats(p, 4))),
    SetValue: (self, dev, hc, p, n) => setRegs(self, dev, hc, vec4(floats(p, n >>> 2))),
    SetFloatArray: (self, dev, hc, p, n) => { const v = floats(p, n); return setRegs(self, dev, hc, Float32Array.from({ length: 4 * n }, (_, i) => (i % 4 ? 0 : v[i / 4]))); },
    SetVectorArray: (self, dev, hc, p, n) => setRegs(self, dev, hc, Float32Array.from(floats(p, 4 * n))),
    SetMatrix: (self, dev, hc, p) => setRegs(self, dev, hc, matRegs(floats(p, 16), true)),
    SetMatrixTranspose: (self, dev, hc, p) => setRegs(self, dev, hc, matRegs(floats(p, 16), false)),
  });
  const LATIN1 = new TextDecoder('latin1');
  const d3dxCompile = (src, srcLen, pDefines, pInclude, pEntry, pProfile, flags, ppShader, ppErrors, ppTable) => {
    let defs = '';
    for (let d = pDefines; d && ptr.read(d); d += 2 * PS) defs += `#define ${G.cstr(ptr.read(d))} ${G.cstr(ptr.read(d + PS))}\n`;
    const profile = G.cstr(pProfile), entry = G.cstr(pEntry), blob = hlslBlob(profile, entry, defs + LATIN1.decode(G.copyIn(src, srcLen)));
    const bytes = new Uint8Array(blob.buffer), buf = blobObj(bytes);
    outPtr(ppShader, buf);
    outPtr(ppErrors, 0);
    if (ppTable) {
      const m = model(), consts = m.hlslConstants ? m.hlslConstants(blob) : [];
      outPtr(ppTable, make('ID3DXConstantTable', { consts, ps: profile.startsWith('ps'), version: blob[0], mem: o(buf).mem, size: bytes.length }));
    }
    return S_OK;
  };
  // ID3DXMesh (d3dx9mesh.h; Wine's d3dx9_36/mesh.c as the oracle): a vertex buffer, an index buffer (16-bit
  // unless D3DXMESH_32BIT) and an attribute a face, all on the device. DrawSubset draws each run of faces
  // with that attribute as an indexed triangle list. Wine sets the vertex declaration made from the FVF;
  // here the FVF itself, which declares the same vertex to the device.
  const meshFVF = (faces, verts, options, fvf, devPtr) => {
    const stride = fvfSize(fvf), wide = options & 1, d = D(devPtr), ilen = faces * 3 * (wide ? 4 : 2);
    const vb = res(devPtr, 'IDirect3DVertexBuffer9', d.createVertexBuffer(verts * stride, 0, fvf, 1), { length: verts * stride, usage: 0, fvf, pool: 1, format: 100 });
    const ib = res(devPtr, 'IDirect3DIndexBuffer9', d.createIndexBuffer(ilen, 0, wide ? 102 : 101, 1), { length: ilen, usage: 0, pool: 1, format: wide ? 102 : 101 });
    const attr = zeroed(faces * 4);
    addRef(devPtr);
    return make('ID3DXMesh', { devPtr, faces, verts, options, fvf, stride, vb, ib, attr });
  };
  // A mesh's buffers as the program sees them: locked, written, unlocked.
  const vbOf = (self) => { const b = o(o(self).vb); b.mem ||= zeroed(b.length); return b; };
  const ibOf = (self) => { const b = o(o(self).ib); b.mem ||= zeroed(b.length); return b; };
  const writeBuf = (bp, bytes) => { buffer.Lock(bp, 0, 0, 0, 0); G.copyOut(o(bp).mem, bytes); buffer.Unlock(bp); };
  const meshIndices = (self) => {
    const m = o(self), b = G.copyIn(ibOf(self).mem, 3 * m.faces * (m.options & 1 ? 4 : 2));
    return m.options & 1 ? new Uint32Array(b.buffer, 0, 3 * m.faces) : Uint32Array.from(new Uint16Array(b.buffer, 0, 3 * m.faces));
  };
  const attrs = (self) => r32s(o(self).attr, o(self).faces);
  const mesh = {
    DrawSubset: (self, id) => {
      const m = o(self), d = D(m.devPtr), a = attrs(self);
      d.setFVF(m.fvf); o(m.devPtr).fvf = m.fvf; d.setStreamSource(0, h(m.vb), 0, m.stride); d.setIndices(h(m.ib));
      for (let f = 0; f < m.faces;) {
        if (a[f] !== id) { f++; continue; }
        let e = f + 1;
        while (e < m.faces && a[e] === id) e++;
        d.drawIndexedPrimitive(4, 0, 0, m.verts, 3 * f, e - f);
        f = e;
      }
      return S_OK;
    },
    GetNumFaces: (self) => o(self).faces, GetNumVertices: (self) => o(self).verts, GetFVF: (self) => o(self).fvf,
    GetNumBytesPerVertex: (self) => o(self).stride, GetOptions: (self) => o(self).options,
    GetDevice: getDevice,
    GetVertexBuffer: (self, pp) => { outPtr(pp, addRef(o(self).vb)); return S_OK; }, GetIndexBuffer: (self, pp) => { outPtr(pp, addRef(o(self).ib)); return S_OK; },
    LockVertexBuffer: (self, flags, pp) => buffer.Lock(o(self).vb, 0, 0, pp, flags), UnlockVertexBuffer: (self) => buffer.Unlock(o(self).vb),
    LockIndexBuffer: (self, flags, pp) => buffer.Lock(o(self).ib, 0, 0, pp, flags), UnlockIndexBuffer: (self) => buffer.Unlock(o(self).ib),
    LockAttributeBuffer: (self, flags, pp) => { outPtr(pp, o(self).attr); return S_OK; }, UnlockAttributeBuffer: () => S_OK,
    GetAttributeTable: (self, p, pN) => { if (pN) G.set32(pN, 0); return S_OK; },          // none until Optimize makes one
    // ConvertAdjacencyToPointReps as Wine's: each vertex represented by the lowest index its shared edges
    // carry over, propagated across the faces forwards, then backwards.
    ConvertAdjacencyToPointReps: (self, pAdj, pReps) => {
      if (!pAdj || !pReps) return D3DERR_INVALIDCALL;
      const reps = pointReps(self, r32s(pAdj, 3 * o(self).faces));
      if (!reps) return D3DERR_INVALIDCALL;
      G.copyOut(pReps, new Uint8Array(reps.buffer)); return S_OK;
    },
    // GenerateAdjacency as Wine's d3dx9_mesh_GenerateAdjacency: the vertices sorted by x + y + z to find
    // the ones within epsilon of each other; two faces are adjacent across an edge whose ends are the
    // same vertices or coincide, each edge taking the first such face.
    GenerateAdjacency: (self, eps, pAdj) => {
      if (!pAdj) return D3DERR_INVALIDCALL;
      const m = o(self), S = m.stride / 4, nf = m.faces, nv = m.verts, F = Math.fround;
      const vf = new Float32Array(G.copyIn(vbOf(self).mem, nv * m.stride).buffer), idx = meshIndices(self);
      const key = Float32Array.from({ length: nv }, (_, v) => F(F(vf[v * S] + vf[v * S + 1]) + vf[v * S + 2]));
      const first = new Int32Array(nv).fill(-1), shared = new Int32Array(3 * nf), adj = new Int32Array(3 * nf).fill(-1);
      for (let i = 0; i < 3 * nf; i++) { shared[i] = first[idx[i]]; first[idx[i]] = i; }
      const order = Array.from({ length: nv }, (_, i) => i).sort((a, c) => key[a] - key[c]), eps2 = F(eps * eps);
      const d2 = (a, c) => { let s2 = 0; for (let k = 0; k < 3; k++) { const d = F(vf[a * S + k] - vf[c * S + k]); s2 = F(s2 + F(d * d)); } return s2; };
      for (let i = 0; i < nv; i++) {
        const va = order[i];
        for (let sa = first[va]; sa !== -1; sa = first[va]) {
          let j = i, sb = shared[sa], vb = va;
          for (;;) {
            for (; sb !== -1; sb = shared[sb]) {
              const ba = sa - (sa % 3), bb = sb - (sb % 3);
              let adjacent = false;
              for (let k = 0; k < 3; k++) if (adj[bb + k] === ba / 3) { adjacent = true; break; }
              if (adjacent) continue;
              for (let k = 1; k <= 2; k++) {
                const a2 = ba + (sa + k) % 3, b2 = bb + (sb + 3 - k) % 3;
                adjacent = idx[a2] === idx[b2];
                if (!adjacent && eps >= 0) { const l = d2(idx[a2], idx[b2]); adjacent = eps === 0 ? l === 0 : l < eps2; }
                if (adjacent) {
                  const aa = ba + 2 - (a2 + sa + 1) % 3, ab = bb + 2 - (b2 + sb + 1) % 3;
                  if (adj[aa] === -1 && adj[ab] === -1) { adj[aa] = bb / 3; adj[ab] = ba / 3; break; }
                }
              }
            }
            while (++j < nv) {
              vb = order[j];
              if (key[vb] - key[va] > eps * 3) { j = nv; break; }
              if ([0, 1, 2].every((k) => Math.abs(vf[va * S + k] - vf[vb * S + k]) <= eps)) break;
            }
            if (j >= nv) break;
            sb = first[vb];
          }
          first[va] = shared[first[va]];
        }
      }
      G.copyOut(pAdj, new Uint8Array(adj.buffer)); return S_OK;
    },
    // A copy with another FVF, index size or device, as Wine's CloneMesh: what both vertices have is
    // copied (a texture coordinate set as far as the shorter), the rest starts at zero; indices widened or
    // narrowed, attributes kept.
    CloneMeshFVF: (self, options, fvf, dev, pp) => {
      const m = o(self), c = meshFVF(m.faces, m.verts, options, fvf, dev || m.devPtr), n = o(c);
      const from = fvfParts(m.fvf), to = fvfParts(fvf), src = G.copyIn(vbOf(self).mem, m.verts * m.stride);
      const dst = new Uint8Array(m.verts * n.stride);
      for (const [name, size, off] of to) {
        const f = from.find((e) => e[0] === name); if (!f) continue;
        for (let v = 0; v < m.verts; v++) dst.set(src.subarray(v * m.stride + f[2], v * m.stride + f[2] + Math.min(size, f[1])), v * n.stride + off);
      }
      writeBuf(n.vb, dst);
      const idx = meshIndices(self);
      writeBuf(n.ib, new Uint8Array((options & 1 ? Uint32Array.from(idx) : Uint16Array.from(idx)).buffer));
      G.copyOut(n.attr, G.copyIn(m.attr, 4 * m.faces));
      outPtr(pp, c); return S_OK;
    },
  };
  const pointReps = (self, adj) => {
    const m = o(self), idx = meshIndices(self), nw = idx.slice(), reps = Uint32Array.from({ length: m.verts }, (_, i) => i);
    const face = (f) => {
      for (let e = 0; e < 3; e++) {
        const g = adj[3 * f + e]; if (g === 0xffffffff) continue;
        if (g >= m.faces) return false;
        let oe = 0; while (oe < 3 && adj[3 * g + oe] !== f) oe++;
        for (let i = 0; i < 2; i++) {
          const from = 3 * f + (e + 1 - i) % 3, to = 3 * g + (oe + i) % 3;
          if (nw[to] > nw[from]) { nw[to] = nw[from]; reps[idx[to]] = nw[from]; }
        }
      }
      return true;
    };
    for (let f = 0; f < m.faces; f++) if (!face(f)) return null;
    for (let f = m.faces - 1; f >= 0; f--) if (!face(f)) return null;
    return reps;
  };
  // D3DXComputeNormals as Wine's (D3DXComputeTangentFrameEx computing normals in place): each face's
  // normal, weighted by its angle at each corner, summed on the corner's point representative, normalized
  // there and copied to the vertices it represents.
  const computeNormals = (self, pAdj) => {
    const m = o(self); if (!m || m.iface !== 'ID3DXMesh') return D3DERR_INVALIDCALL;
    const parts = fvfParts(m.fvf), pos = parts.find((e) => /^pos/.test(e[0])), nrm = parts.find((e) => e[0] === 'normal');
    if (!pos || !nrm) return D3DERR_INVALIDCALL;
    const reps = pAdj ? pointReps(self, r32s(pAdj, 3 * m.faces)) : Uint32Array.from({ length: m.verts }, (_, i) => i);
    if (!reps) return D3DERR_INVALIDCALL;
    const idx = meshIndices(self), S = m.stride / 4, F = Math.fround, at = vbOf(self).mem, vf = new Float32Array(G.copyIn(at, m.verts * m.stride).buffer);
    const P = (v) => [0, 1, 2].map((k) => vf[v * S + pos[2] / 4 + k]), N = (v) => v * S + nrm[2] / 4;
    const sub = (a, b) => a.map((c, k) => F(c - b[k])), len = (a) => F(Math.hypot(...a)), dot = (a, b) => F(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
    for (let v = 0; v < m.verts; v++) vf.set([0, 0, 0], N(v));
    const angle = (a, b) => { const d = F(len(a) * len(b)); return d ? F(Math.acos(F(dot(a, b) / d))) : 0; };
    for (let f = 0; f < m.faces; f++) {
      const c = [idx[3 * f], idx[3 * f + 1], idx[3 * f + 2]], [v0, v1, v2] = c.map(P);
      const a = sub(v0, v1), b = sub(v0, v2), cr = [F(a[1] * b[2] - a[2] * b[1]), F(a[2] * b[0] - a[0] * b[2]), F(a[0] * b[1] - a[1] * b[0])];
      const w = [angle(a, b), angle(sub(v1, v0), sub(v1, v2)), angle(sub(v2, v0), sub(v2, v1))], l = len(cr), fn = l ? cr.map((q) => F(q / l)) : [0, 0, 0];
      for (let j = 0; j < 3; j++) { const r = N(reps[c[j]]); for (let k = 0; k < 3; k++) vf[r + k] = F(vf[r + k] + F(fn[k] * w[j])); }
    }
    for (let v = 0; v < m.verts; v++) {
      const r = reps[v];
      if (r === v) { const n = Array.from(vf.subarray(N(v), N(v) + 3)), l = len(n); if (l) vf.set(n.map((q) => F(q / l)), N(v)); }
      else vf.set(vf.subarray(N(r), N(r) + 3), N(v));
    }
    writeBuf(m.vb, new Uint8Array(vf.buffer)); return S_OK;
  };
  // ID3DXTextureShader (d3dx9shader.h): a compiled tx_1_0 function, for D3DXFillTextureTX to evaluate at
  // each texel of each level of a texture — its centre as POSITION, the texel's size as PSIZE, as
  // D3DXFillTexture's function is called. The evaluation is the device model's (src/env/d3d9.js draws it
  // on the GPU, HLSL's tx-only noise() included); Wine leaves D3DXFillTextureTX a stub.
  const textureShader = {
    GetFunction: (self, pp) => { outPtr(pp, blobObj(new Uint8Array(o(self).tokens.buffer))); return S_OK; },
    SetDefaults: () => S_OK,
  };
  const createTextureShader = (pFn, pp) => {
    if (!pFn || !pp) return D3DERR_INVALIDCALL;
    outPtr(pp, make('ID3DXTextureShader', { tokens: shaderTokens(pFn) })); return S_OK;
  };
  const fillTextureTX = (pTex, pTs) => {
    const t = o(pTex), ts = o(pTs); if (!t || !ts) return D3DERR_INVALIDCALL;
    return t.dev.fillTextureTX(t.h, ts.tokens) || S_OK;
  };
  // ID3DXSkinInfo (Wine's d3dx9_36/skin.c): each bone's influences (vertices and weights), its name and
  // offset matrix, kept here; UpdateSkinnedMesh writes each vertex as the weighted sum of its position
  // and normal transformed by its bones' matrices (the normal by the inverse transposes when given), the
  // rest of the vertex copied — the offset matrices are the program's to fold into those it passes.
  const skin = {
    SetBoneInfluence: (self, bone, n, pV, pW) => {
      const sk = o(self); if (bone >= sk.bones.length) return D3DERR_INVALIDCALL;
      sk.bones[bone].v = Uint32Array.from(r32s(pV, n)); sk.bones[bone].w = Float32Array.from(floats(pW, n)); return S_OK;
    },
    GetNumBoneInfluences: (self, bone) => o(self).bones[bone]?.v.length ?? 0,
    GetBoneInfluence: (self, bone, pV, pW) => {
      const b = o(self).bones[bone]; if (!b) return D3DERR_INVALIDCALL;
      G.copyOut(pV, new Uint8Array(b.v.slice().buffer)); G.copyOut(pW, new Uint8Array(b.w.slice().buffer)); return S_OK;
    },
    GetNumBones: (self) => o(self).bones.length,
    SetBoneName: (self, bone, p) => {
      const b = o(self).bones[bone]; if (!b) return D3DERR_INVALIDCALL;
      const t = G.cstr(p); b.name = alloc(t.length + 1); G.copyOut(b.name, Uint8Array.from(t + '\0', (c) => c.charCodeAt(0))); return S_OK;
    },
    GetBoneName: (self, bone) => o(self).bones[bone]?.name ?? 0,
    SetBoneOffsetMatrix: (self, bone, p) => { const b = o(self).bones[bone]; if (!b) return D3DERR_INVALIDCALL; G.copyOut(b.offset, G.copyIn(p, 64)); return S_OK; },
    GetBoneOffsetMatrix: (self, bone) => o(self).bones[bone]?.offset ?? 0,
    SetFVF: (self, fvf) => { o(self).fvf = fvf; return S_OK; }, GetFVF: (self) => o(self).fvf,
    UpdateSkinnedMesh: (self, pM, pInvT, pSrc, pDst) => {
      const sk = o(self), S = fvfSize(sk.fvf), parts = fvfParts(sk.fvf), n = sk.verts;
      const src = new Float32Array(G.copyIn(pSrc, n * S).buffer), dst = new Uint8Array(src.buffer.slice(0)), df = new Float32Array(dst.buffer);
      const pos = parts.find((e) => e[0] === 'pos2'), nrm = parts.find((e) => e[0] === 'normal');
      for (const e of [pos, nrm]) if (e) for (let v = 0; v < n; v++) df.fill(0, (v * S + e[2]) / 4, (v * S + e[2]) / 4 + 3);
      sk.bones.forEach((b, i) => {
        const m = floats(pM + 64 * i, 16), mi = pInvT ? floats(pInvT + 64 * i, 16) : m;
        b.v.forEach((v, j) => {
          const w = b.w[j];
          if (pos) { const k = (v * S + pos[2]) / 4, [a, c, d] = src.subarray(k, k + 3), hw = a * m[3] + c * m[7] + d * m[11] + m[15];
            for (let q = 0; q < 3; q++) df[k + q] += w * (a * m[q] + c * m[4 + q] + d * m[8 + q] + m[12 + q]) / hw; }
          if (nrm) { const k = (v * S + nrm[2]) / 4, [a, c, d] = src.subarray(k, k + 3);
            for (let q = 0; q < 3; q++) df[k + q] += w * (a * mi[q] + c * mi[4 + q] + d * mi[8 + q]); }
        });
      });
      G.copyOut(pDst, dst); return S_OK;
    },
  };
  const createSkinInfoFVF = (verts, fvf, nBones, pp) => {
    if (!pp) return D3DERR_INVALIDCALL;
    const offsets = alloc(64 * Math.max(1, nBones));
    const bones = Array.from({ length: nBones }, (_, i) => { G.copyOut(offsets + 64 * i, new Uint8Array(IDENTITY.slice().buffer)); return { v: new Uint32Array(0), w: new Float32Array(0), name: 0, offset: offsets + 64 * i }; });
    outPtr(pp, make('ID3DXSkinInfo', { verts, fvf, bones })); return S_OK;
  };
  // A mesh of XYZ | NORMAL made from vertices and 16-bit indices, its adjacency as given.
  const meshOf = (devPtr, faces, verts, v, idx, adj, ppMesh, ppAdj) => {
    const m = meshFVF(faces, verts, 0x10 /* D3DXMESH_MANAGED */, 0x12 /* XYZ | NORMAL */, devPtr), ob = o(m);
    writeBuf(ob.vb, new Uint8Array(v.buffer)); writeBuf(ob.ib, new Uint8Array(idx.buffer));
    if (ppAdj && adj) outPtr(ppAdj, blobObj(new Uint8Array(adj.buffer)));
    outPtr(ppMesh, m); return S_OK;
  };
  // D3DXCreatePolygon as Wine's: the centre and `sides` corners on a circle in z = 0, the first at +y, each
  // side `length` long, normals +z; face i is (0, i+1, i+2), the last closing on corner 1. Its adjacency:
  // the faces before and after across the spokes, none across the rim.
  const createPolygon = (devPtr, length, sides, ppMesh, ppAdj) => {
    if (!devPtr || length < 0 || sides < 3 || !ppMesh) return D3DERR_INVALIDCALL;
    const v = new Float32Array(6 * (sides + 1)), sc = 0.5 * length / Math.sin(Math.PI / sides);
    let angle = Math.PI / 2;
    v[5] = 1;
    for (let i = 1; i <= sides; i++, angle += 2 * Math.PI / sides) v.set([Math.cos(angle) * sc, Math.sin(angle) * sc, 0, 0, 0, 1], 6 * i);
    const idx = new Uint16Array(3 * sides);
    for (let i = 0; i < sides; i++) idx.set([0, i + 1, i + 2], 3 * i);
    idx[3 * sides - 1] = 1;
    const adj = new Uint32Array(3 * sides);
    for (let i = 0; i < sides; i++) adj.set([(i + sides - 1) % sides, 0xffffffff, (i + 1) % sides], 3 * i);
    return meshOf(devPtr, sides, sides + 1, v, idx, adj, ppMesh, ppAdj);
  };
  // D3DXCreateBox as Wine's: a unit cube scaled, four corners a side (-x, +y, +x, -y, +z, -z), each side
  // two faces (a, a+1, a+2) and (a+2, a+3, a); Wine's adjacency table. Atrium (2008) builds with boxes.
  const BOX = [-1, -1, -1, -1, -1, 1, -1, 1, 1, -1, 1, -1, -1, 1, -1, -1, 1, 1, 1, 1, 1, 1, 1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1, -1, -1,
    -1, -1, 1, -1, -1, -1, 1, -1, -1, 1, -1, 1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1, -1, -1, -1, -1, 1, -1, 1, 1, -1, 1, -1, -1];
  const BOX_NORMALS = [-1, 0, 0, 0, 1, 0, 1, 0, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
  const BOX_ADJ = [6, 9, 1, 2, 10, 0, 1, 9, 3, 4, 10, 2, 3, 8, 5, 7, 11, 4, 0, 11, 7, 5, 8, 6, 7, 4, 9, 2, 0, 8, 1, 3, 11, 5, 6, 10];
  const createBox = (devPtr, w, hh, dd, ppMesh, ppAdj) => {
    if (!devPtr || w < 0 || hh < 0 || dd < 0 || !ppMesh) return D3DERR_INVALIDCALL;
    const v = new Float32Array(6 * 24), idx = new Uint16Array(36);
    for (let i = 0; i < 24; i++) v.set([w * BOX[3 * i] / 2, hh * BOX[3 * i + 1] / 2, dd * BOX[3 * i + 2] / 2, ...BOX_NORMALS.slice(3 * (i >> 2), 3 * (i >> 2) + 3)], 6 * i);
    for (let i = 0, f = 0; i < 12; i++, f += 2) idx.set([f, f + 1, i % 2 ? f - 2 : f + 2], 3 * i);
    return meshOf(devPtr, 12, 24, v, idx, Uint32Array.from(BOX_ADJ), ppMesh, ppAdj);
  };
  // D3DXCreateText: the text in the font selected into `hdc`, a mesh of XYZ | NORMAL in ems (the host's
  // textMesh: MIRAGE's src/win32/textmesh.js, Wine's algorithm), its glyphs' metrics in ems if asked. As
  // Wine: no adjacency.
  const createText = (devPtr, hdc, text, deviation, extrusion, ppMesh, ppAdj, pGM) => {
    if (!devPtr || !hdc || !text || deviation < 0 || extrusion < 0 || !ppMesh) return D3DERR_INVALIDCALL;
    if (ppAdj) throw new Error('d3d9: D3DXCreateText: the adjacency out is not made');
    if (!host.textMesh) return E_NOTIMPL;
    const tm = host.textMesh(hdc, text, deviation, extrusion);
    if (!tm || tm.nVerts > 0x10000) return D3DERR_INVALIDCALL;
    meshOf(devPtr, tm.nFaces, tm.nVerts, tm.verts, tm.faces, null, ppMesh, 0);
    // GLYPHMETRICSFLOAT: black box x, y, origin x, y, cell increment x, y
    if (pGM) tm.metrics.forEach((g, i) => G.copyOut(pGM + 24 * i, new Uint8Array(new Float32Array([g.blackBoxX, g.blackBoxY, g.originX, g.originY, g.cellIncX, 0]).buffer)));
    return S_OK;
  };
  const latin1 = (p) => G.cstr(p);
  const utf16 = (p) => { let s = ''; for (let c; (c = G.get16(p)); p += 2) s += String.fromCharCode(c); return s; };
  // D3DXTessellateNPatches: each triangle cut into segs x segs, its points on the PN triangle (Vlachos,
  // Peters, Boyd, Mitchell, "Curved PN Triangles", 2001) its corners' positions and normals make — the
  // position cubic, the normal linear (or quadratic), the other parts of the vertex linear. A face's
  // pieces keep its winding and its attribute. Wine leaves this function a stub; Elevated (2009) cuts a
  // quad into 512 segments an edge, flat since its normals are the plane's, for its vertex shader to raise.
  const tessellate = (self, pAdjIn, segs, quadNormals, ppOut, ppAdjOut) => {
    const m = o(self), n = Math.max(1, Math.round(segs)), parts = fvfParts(m.fvf), S = m.stride;
    if (ppAdjOut) throw new Error('d3d9: D3DXTessellateNPatches: the adjacency out is not made');
    const hasN = parts.find((e) => e[0] === 'normal'), nOff = hasN ? hasN[2] : -1;
    const per = (n + 1) * (n + 2) / 2, verts = m.faces * per, faces = m.faces * n * n;
    if (!(m.options & 1) && verts > 0x10000) return D3DERR_INVALIDCALL;
    const wide = m.options & 1, src = G.copyIn(vbOf(self).mem, m.verts * S), sf = new Float32Array(src.slice().buffer), idx = meshIndices(self), at0 = attrs(self);
    const out = meshFVF(faces, verts, m.options, m.fvf, m.devPtr), ob = o(out);
    const vb = new Uint8Array(verts * S), vf = new Float32Array(vb.buffer), ib = wide ? new Uint32Array(3 * faces) : new Uint16Array(3 * faces);
    const at = new Uint32Array(faces), sub = (a, b) => a.map((v, i) => v - b[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
    let vo = 0, io = 0, fo = 0;
    for (let f = 0; f < m.faces; f++) {
      const c = [idx[3 * f], idx[3 * f + 1], idx[3 * f + 2]];
      const P = c.map((v) => Array.from(sf.subarray(v * S / 4, v * S / 4 + 3)));
      const N = c.map((v) => (hasN ? Array.from(sf.subarray((v * S + nOff) / 4, (v * S + nOff) / 4 + 3)) : [0, 0, 0]));
      // the cubic's control points: b[i][j] the one two thirds of the way from corner i towards corner j
      const b = [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i === j ? P[i] : P[i].map((p, k) => (2 * p + P[j][k] - dot(sub(P[j], P[i]), N[i]) * N[i][k]) / 3))));
      const E = [0, 1, 2].map((k) => (b[0][1][k] + b[1][0][k] + b[1][2][k] + b[2][1][k] + b[2][0][k] + b[0][2][k]) / 6);
      const V = [0, 1, 2].map((k) => (P[0][k] + P[1][k] + P[2][k]) / 3), b111 = E.map((e, k) => e + (e - V[k]) / 2);
      const nm = [0, 1, 2].map((i) => [0, 1, 2].map((j) => { if (i === j) return N[i]; const d = sub(P[j], P[i]), s2 = N[i].map((v, k) => v + N[j][k]);
        const t = dot(d, d) ? 2 * dot(d, s2) / dot(d, d) : 0; return norm(s2.map((v, k) => v - t * d[k])); }));
      const first = vo / S;
      for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
        const w = [1 - (i + j) / n, i / n, j / n], here = vo;
        // every part linear first, then position and normal as the patch says
        for (const [name, size, off] of parts) {
          if (name === 'diffuse' || name === 'specular') { for (let k = 0; k < 4; k++) vb[here + off + k] = Math.round(w[0] * src[c[0] * S + off + k] + w[1] * src[c[1] * S + off + k] + w[2] * src[c[2] * S + off + k]); continue; }
          for (let k = off; k < off + size; k += 4) for (let q = 0; q < 3; q++) vf[(here + k) / 4] += w[q] * sf[(c[q] * S + k) / 4];
        }
        for (let k = 0; k < 3; k++) {
          const [a, u, v] = w;
          vf[here / 4 + k] = P[0][k] * a ** 3 + P[1][k] * u ** 3 + P[2][k] * v ** 3 + 3 * (b[0][1][k] * a * a * u + b[1][0][k] * a * u * u + b[0][2][k] * a * a * v
            + b[1][2][k] * u * u * v + b[2][0][k] * a * v * v + b[2][1][k] * u * v * v) + 6 * b111[k] * a * u * v;
        }
        if (hasN) {
          const [a, u, v] = w, nn = quadNormals
            ? [0, 1, 2].map((k) => N[0][k] * a * a + N[1][k] * u * u + N[2][k] * v * v + nm[0][1][k] * a * u + nm[1][2][k] * u * v + nm[0][2][k] * a * v)
            : [0, 1, 2].map((k) => N[0][k] * a + N[1][k] * u + N[2][k] * v);
          vf.set(norm(nn), (here + nOff) / 4);
        }
        vo += S;
      }
      const pt = (i, j) => first + i * (n + 1) - (i * (i - 1)) / 2 + j;          // the point (i, j) of row i
      for (let i = 0; i < n; i++) for (let j = 0; j < n - i; j++) {
        ib.set([pt(i, j), pt(i + 1, j), pt(i, j + 1)], io); io += 3; at[fo++] = at0[f];
        if (j < n - i - 1) { ib.set([pt(i + 1, j), pt(i + 1, j + 1), pt(i, j + 1)], io); io += 3; at[fo++] = at0[f]; }
      }
    }
    writeBuf(ob.vb, vb); writeBuf(ob.ib, new Uint8Array(ib.buffer));
    G.copyOut(ob.attr, new Uint8Array(at.buffer));
    outPtr(ppOut, out); return S_OK;
  };
  const profile = (s) => { let p = 0; return () => (p ||= G.string ? G.string(s) : (() => { const q = alloc(s.length + 1); G.copyOut(q, Uint8Array.from(s + '\0', (c) => c.charCodeAt(0))); return q; })()); };
  // D3DXFillTexture: the host calls the program's function for each texel (see host.fillTexture); the texture as
  // its levels and a way to write one.
  const fillTarget = (pTex) => {
    const t = o(pTex);
    return { format: t.format, levels: t.nLevels, size: (l) => [Math.max(1, t.w >> l), Math.max(1, t.hh >> l)],
      write: (l, bytes, pitch) => { const rec = levelOf(t, 0, l); if (rec.mem) for (let y = 0; y < rec.h; y++) G.copyOut(rec.mem + y * rec.pitch, bytes.subarray(y * pitch, (y + 1) * pitch)); if (t.h) t.dev.textureWrite(t.h, l, null, bytes, pitch); } };
  };
  const d3dx = {
    D3DXCompileShader: ['puppppuppp', d3dxCompile],
    D3DXCreateMatrixStack: ['up', createMatrixStack],
    D3DXCreateBox: ['pfffpp', createBox],
    D3DXCreateMeshFVF: ['uuuupp', (faces, verts, options, fvf, dev, pp) => {
      if (!faces || !verts || !dev || !pp || (!(options & 1) && verts > 0x10000)) return D3DERR_INVALIDCALL;
      outPtr(pp, meshFVF(faces, verts, options, fvf, dev)); return S_OK;
    }],
    D3DXCreatePolygon: ['pfupp', createPolygon],
    D3DXCreateTextA: ['pppffppp', (dev, hdc, p, ...r) => createText(dev, hdc, p && latin1(p), ...r)],
    D3DXCreateTextW: ['pppffppp', (dev, hdc, p, ...r) => createText(dev, hdc, p && utf16(p), ...r)],
    D3DXCreateSkinInfoFVF: ['uuup', createSkinInfoFVF],
    D3DXComputeNormals: ['pp', computeNormals],
    D3DXCreateTextureShader: ['pp', createTextureShader],
    D3DXFillTextureTX: ['pp', fillTextureTX],
    D3DXTessellateNPatches: ['ppfupp', tessellate],
    D3DXGetFVFVertexSize: ['u', (fvf) => fvfSize(fvf)],
    D3DXGetPixelShaderProfile: ['p', profile('ps_3_0')], D3DXGetVertexShaderProfile: ['p', profile('vs_3_0')],
    D3DXGetShaderVersion: ['p', (p) => G.get32(p)],
    ...(host.fillTexture ? { D3DXFillTexture: ['ppp', (pTex, fn, data) => host.fillTexture(fillTarget(pTex), fn, data)] } : {}),
    ...math,
  };

  // ---- Direct3D 8: Direct3D 9's methods, with what differs translated (see VTABLES' note) ----------------
  // The texture stage states that became sampler states: ADDRESSU..MAXANISOTROPY, ADDRESSW.
  const SAMPLER8 = { 13: 1, 14: 2, 15: 4, 16: 5, 17: 6, 18: 7, 19: 8, 20: 9, 21: 10, 25: 3 };
  let scratch = 0;
  const scratchAt = () => (scratch ||= alloc(64));
  // D3DCAPS8: D3DCAPS9's first 212 bytes; vertex shader 1.1, pixel shader 1.4.
  const caps8 = () => { const c = model().getDeviceCaps().slice(0, 212), v = new DataView(c.buffer); v.setUint32(196, 0xfffe0101, true); v.setUint32(204, 0xffff0104, true); return c; };
  // D3DSURFACE_DESC8: D3DSURFACE_DESC9's offsets, with the size in bytes at 16 (D3D9's multisample type there).
  const withSize = (p) => { const w = G.get32(p + 24), hh = G.get32(p + 28); G.set32(p + 16, w * hh * bpp(G.get32(p))); G.set32(p + 20, 0); return S_OK; };
  // D3DPRESENT_PARAMETERS8 as Direct3D 9's, which has MultiSampleQuality after the multisample type
  const params9 = (pp) => { const r = (k) => G.get32(pp + 4 * k); const q = scratchAt(); u32(q, [r(0), r(1), r(2), r(3), r(4), 0, r(5), r(6), r(7), r(8), r(9), r(10), r(11), r(12)]); return q; };
  const d3d8 = {
    RegisterSoftwareDevice: () => E_FAIL, GetAdapterCount: () => 1,
    GetAdapterIdentifier: (self, ad, fl, p) => { G.fill(p, 1068, 0); G.copyOut(p, new TextEncoder().encode('prism')); G.copyOut(p + 512, new TextEncoder().encode('PRISM Direct3D 8')); return S_OK; },
    GetAdapterModeCount: () => modes().length,
    EnumAdapterModes: (self, ad, i, p) => d3d9.EnumAdapterModes(self, ad, 22, i, p),
    GetAdapterDisplayMode: d3d9.GetAdapterDisplayMode, CheckDeviceType: d3d9.CheckDeviceType, CheckDeviceFormat: d3d9.CheckDeviceFormat,
    CheckDeviceMultiSampleType: (self, ad, type, fmt, win, ms) => (ms <= 1 ? S_OK : D3DERR_NOTAVAILABLE),
    CheckDepthStencilMatch: () => S_OK, GetAdapterMonitor: () => 1,
    GetDeviceCaps: (self, ad, type, p) => { G.copyOut(p, caps8()); return S_OK; },
    // D3DPRESENT_PARAMETERS8 laid out as Direct3D 9's (MultiSampleQuality 0 after MultiSampleType), and the
    // size a windowed device took written back.
    CreateDevice: (self, ad, type, hwnd, flags, pp, ppDev) => {
      const q = params9(pp);
      const hr = d3d9.CreateDevice(self, ad, type, hwnd, flags, q, ppDev, true);
      G.set32(pp, G.get32(q)); G.set32(pp + 4, G.get32(q + 4));
      return hr;
    },
  };
  const device8 = {
    TestCooperativeLevel: device.TestCooperativeLevel, GetAvailableTextureMem: device.GetAvailableTextureMem, ResourceManagerDiscardBytes: () => S_OK,
    GetDirect3D: device.GetDirect3D, GetDeviceCaps: (self, p) => { G.copyOut(p, caps8()); return S_OK; },
    GetDisplayMode: (self, p) => device.GetDisplayMode(self, 0, p), GetCreationParameters: device.GetCreationParameters,
    SetCursorProperties: () => S_OK, SetCursorPosition: () => {}, ShowCursor: () => 0,
    Reset: (self, pp) => device.Reset(self, params9(pp)), Present: device.Present,
    GetBackBuffer: (self, i, type, pp) => device.GetBackBuffer(self, 0, i, type, pp),
    GetRasterStatus: (self, p) => device.GetRasterStatus(self, 0, p),
    SetGammaRamp: () => {}, GetGammaRamp: (self, p) => device.GetGammaRamp(self, 0, p),
    CreateTexture: (self, w, hh, l, u, f, pool, pp) => device.CreateTexture(self, w, hh, l, u, f, pool, pp),
    CreateCubeTexture: (self, e, l, u, f, pool, pp) => device.CreateCubeTexture(self, e, l, u, f, pool, pp),
    CreateVertexBuffer: (self, n, u, fvf, pool, pp) => device.CreateVertexBuffer(self, n, u, fvf, pool, pp),
    CreateIndexBuffer: (self, n, u, f, pool, pp) => device.CreateIndexBuffer(self, n, u, f, pool, pp),
    CreateRenderTarget: (self, w, hh, f, ms, lockable, pp) => device.CreateRenderTarget(self, w, hh, f, ms, 0, lockable, pp),
    CreateDepthStencilSurface: (self, w, hh, f, ms, pp) => device.CreateDepthStencilSurface(self, w, hh, f, ms, 0, 0, pp),
    CreateImageSurface: (self, w, hh, f, pp) => device.CreateOffscreenPlainSurface(self, w, hh, f, 2, pp),
    // CopyRects: each source rectangle to a point of the destination, the same size (all of it when none is given).
    CopyRects: (self, src, pRects, n, dst, pPts) => {
      if (!pRects || !n) return device.StretchRect(self, src, 0, dst, 0, 0);
      const q = scratchAt();
      for (let i = 0; i < n; i++) {
        const r = rect(pRects + 16 * i), X = pPts ? G.gets32(pPts + 8 * i) : r[0], Y = pPts ? G.gets32(pPts + 8 * i + 4) : r[1];
        G.copyOut(q, new Uint8Array(Int32Array.of(...r, X, Y, X + r[2] - r[0], Y + r[3] - r[1]).buffer));
        device.StretchRect(self, src, q, dst, q + 16, 0);
      }
      return S_OK;
    },
    // SetRenderTarget(target or NULL to keep it, depth stencil or NULL for none).
    SetRenderTarget: (self, rt, zs) => { if (rt) device.SetRenderTarget(self, 0, rt); return device.SetDepthStencilSurface(self, zs); },
    GetRenderTarget: (self, pp) => device.GetRenderTarget(self, 0, pp), GetDepthStencilSurface: device.GetDepthStencilSurface,
    BeginScene: device.BeginScene, EndScene: device.EndScene, Clear: device.Clear,
    SetTransform: device.SetTransform, GetTransform: device.GetTransform, MultiplyTransform: device.MultiplyTransform,
    SetViewport: device.SetViewport, GetViewport: device.GetViewport, SetMaterial: device.SetMaterial, GetMaterial: device.GetMaterial,
    SetLight: device.SetLight, GetLight: device.GetLight, LightEnable: device.LightEnable, GetLightEnable: device.GetLightEnable,
    SetClipPlane: device.SetClipPlane, GetClipPlane: device.GetClipPlane, SetClipStatus: () => S_OK,
    SetRenderState: (self, s2, v) => (s2 === 47 ? S_OK : device.SetRenderState(self, s2, v)),   // D3DRS_ZBIAS: not D3D9's
    GetRenderState: device.GetRenderState,
    // State blocks: tokens that record nothing.
    BeginStateBlock: () => S_OK, EndStateBlock: (self, p) => { G.set32(p, 1); return S_OK; }, CreateStateBlock: (self, t, p) => { G.set32(p, 1); return S_OK; },
    ApplyStateBlock: () => S_OK, CaptureStateBlock: () => S_OK, DeleteStateBlock: () => S_OK,
    SetTexture: device.SetTexture, GetTexture: device.GetTexture,
    SetTextureStageState: (self, stage, t, v) => { o(self).tss.set(stage * 64 + t, v >>> 0); return SAMPLER8[t] ? device.SetSamplerState(self, stage, SAMPLER8[t], v) : device.SetTextureStageState(self, stage, t, v); },
    GetTextureStageState: device.GetTextureStageState,
    ValidateDevice: device.ValidateDevice, GetInfo: () => 1,                                  // S_FALSE: nothing to tell
    SetPaletteEntries: () => S_OK, SetCurrentTexturePalette: () => S_OK,
    DrawPrimitive: device.DrawPrimitive, DrawPrimitiveUP: device.DrawPrimitiveUP, DrawIndexedPrimitiveUP: device.DrawIndexedPrimitiveUP,
    // The base vertex index came with SetIndices.
    DrawIndexedPrimitive: (self, type, minIndex, numVerts, start, n) => device.DrawIndexedPrimitive(self, type, o(self).base8 | 0, minIndex, numVerts, start, n),
    SetIndices: (self, b, baseVertex) => { o(self).base8 = baseVertex | 0; return device.SetIndices(self, b); },
    SetStreamSource: (self, n, b, stride) => device.SetStreamSource(self, n, b, 0, stride),
    // A vertex shader handle that is an FVF: the fixed function, with that vertex. Programmable shaders are
    // not here yet (CreateVertexShader: its declaration and vs_1_1 tokens).
    SetVertexShader: (self, hnd) => { o(self).vs8 = hnd; device.SetVertexShader(self, 0); return device.SetFVF(self, hnd); },
    GetVertexShader: (self, p) => { G.set32(p, o(self).vs8 | 0); return S_OK; },
    SetPixelShader: (self, hnd) => (hnd ? NOT('IDirect3DDevice8', 'SetPixelShader')() : device.SetPixelShader(self, 0)),
  };
  const texture8 = { ...resource, ...texture, GetLevelDesc: (self, l, p) => { texture.GetLevelDesc(self, l, p); return withSize(p); } };
  const cube8 = { ...resource, ...cube, GetLevelDesc: (self, l, p) => { cube.GetLevelDesc(self, l, p); return withSize(p); } };
  const surface8 = { ...resource, ...surface, GetDesc: (self, p) => { surface.GetDesc(self, p); return withSize(p); } };
  const swapChain8 = {
    Present: (self, a, b, c, d) => device.Present(o(self).devPtr, a, b, c, d),
    GetBackBuffer: (self, i, type, pp) => device.GetBackBuffer(o(self).devPtr, 0, i, type, pp),
  };
  const IMPL8 = {
    IDirect3D8: d3d8, IDirect3DDevice8: device8, IDirect3DTexture8: texture8, IDirect3DCubeTexture8: cube8, IDirect3DSurface8: surface8,
    IDirect3DSwapChain8: swapChain8, IDirect3DVertexBuffer8: { ...resource, ...buffer }, IDirect3DIndexBuffer8: { ...resource, ...buffer },
  };
  const IMPL = {
    IDirect3D9: d3d9, IDirect3DDevice9: device, IDirect3DTexture9: { ...resource, ...texture }, IDirect3DCubeTexture9: { ...resource, ...cube },
    IDirect3DVolumeTexture9: { ...resource, ...volume }, IDirect3DVolume9: { ...resource, ...volumeLevel }, IDirect3DSwapChain9: swapChain, IDirect3DSurface9: { ...resource, ...surface },
    IDirect3DVertexBuffer9: { ...resource, ...buffer }, IDirect3DIndexBuffer9: { ...resource, ...buffer },
    IDirect3DVertexShader9: shaderObj, IDirect3DPixelShader9: shaderObj, IDirect3DVertexDeclaration9: shaderObj, IDirect3DQuery9: query,
    IDirect3DStateBlock9: stateBlock,
    ID3DXBuffer: xbuffer, ID3DXConstantTable: ctab, ID3DXMesh: mesh, ID3DXSkinInfo: skin, ID3DXTextureShader: textureShader, ID3DXMatrixStack: matrixStack,
  };
  /** The function behind `iface`'s method `n`, (self, ...args). */
  function impl(iface, n) {
    return unknown[n] || (/8$/.test(iface) ? IMPL8 : IMPL)[iface]?.[n] || NOT(iface, n);
  }
  return {
    impl, d3dx, model,
    /** Direct3DCreate9(sdk): the IDirect3D9 a program starts from. */
    create9: (sdk) => make('IDirect3D9'),
    create8: (sdk) => make('IDirect3D8', { v8: true }),
    /** The object behind a pointer the program holds (tools, gates). */
    object: o,
  };
}
