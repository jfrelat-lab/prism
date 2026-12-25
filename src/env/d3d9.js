// d3d9.js — Direct3D 9's device model on WebGL 2: what a program's calls through IDirect3D9 and
// IDirect3DDevice9 do, for a COM layer that owns the objects and the guest memory (an
// emulator's Win32 layer calls this). Nothing here reads or writes guest memory: the layer hands bytes in
// (Uint8Array, Uint32Array, Float32Array views it made) and copies the ones it gets back. Enum values
// are d3d9types.h's; returns are HRESULTs; what is not implemented throws, naming the method and value.
//
// ORIENTATION. A render target keeps D3D's rows: row 0, the top of the picture, is the GL texture's
// first row -- so a texture the program uploads and one it draws into are read with the same
// coordinates, (0,0) the first row of each. Present blits the back buffer to the canvas flipped. The
// clip space is D3D's too: a shader's position goes through prism_posFix (y flipped, the half-pixel
// offset of D3D9's pixel centres at integer coordinates), and a pretransformed vertex (XYZRHW) is a
// render-target pixel position, its centre at x + 0.5 in GL's terms.
//
// SHADERS. A shader is HLSL carried in the blob D3DXCompileShader returns (hlsl.js: makeBlob,
// translateHLSL) or shader bytecode, ps_1_x to vs/ps_3_0 (sm9.js). With none set, the fixed function
// (ffVertex, ffPixel): transform, lighting, the texture stages.
//
// DIRECT3D 11 AT FEATURE LEVEL 9_x is this device too: MIRAGE's d3d11.dll drives it as Microsoft's own
// 10level9 layer drives a Direct3D 9 driver, each shader's Aon9 chunk (SM2 bytecode) going to sm9.js. What
// that asked for is Direct3D 9's as well (several streams, Reset, a rectangle of a texture), but for the
// index format SetIndices may give. Feature level 10 and above (SM4/5, constant buffers, texture arrays,
// geometry and compute shaders) is not grafted here: it would be a model of its own, held to Wine and DXVK
// in Direct3D 11 as this one is in Direct3D 9.
import { translateHLSL, blobHLSL, hlslConstants } from './hlsl.js';
import { translateBytecode, bytecodeVersion } from './sm9.js';
import { stateCached } from './gl-state.js';
import { BLOCK_FORMATS, decodeBlocks } from './d3d9-blocks.js';

const D3DOK_NOAUTOGEN = 0x0876086f, USAGE_DYNAMIC = 0x200;
const OK = 0, D3DERR_NOTAVAILABLE = 0x8876086a | 0, D3DERR_INVALIDCALL = 0x8876086c | 0;
const fail = (msg) => { throw new Error(`d3d9: ${msg}`); };

// Formats: [GL internal format, format, type, bytes a texel, how the D3D bytes become GL's]
const FMT = {
  21: ['RGBA8', 'RGBA', 'UNSIGNED_BYTE', 4, 'bgra'],      // A8R8G8B8: memory B,G,R,A
  22: ['RGBA8', 'RGBA', 'UNSIGNED_BYTE', 4, 'bgrx'],      // X8R8G8B8
  32: ['RGBA8', 'RGBA', 'UNSIGNED_BYTE', 4, 'rgba'],      // A8B8G8R8
  28: ['R8', 'RED', 'UNSIGNED_BYTE', 1, 'a8'],            // A8: alpha only
  23: ['RGB565', 'RGB', 'UNSIGNED_SHORT_5_6_5', 2, 'copy'],   // R5G6B5: one little-endian word, R in the top bits in both APIs
  50: ['R8', 'RED', 'UNSIGNED_BYTE', 1, 'l8'],            // L8
  111: ['R16F', 'RED', 'HALF_FLOAT', 2, 'copy'],          // R16F
  112: ['RG16F', 'RG', 'HALF_FLOAT', 4, 'copy'],          // G16R16F
  113: ['RGBA16F', 'RGBA', 'HALF_FLOAT', 8, 'copy'],      // A16B16G16R16F
  114: ['R32F', 'RED', 'FLOAT', 4, 'copy'],               // R32F
  115: ['RG32F', 'RG', 'FLOAT', 8, 'copy'],               // G32R32F
  116: ['RGBA32F', 'RGBA', 'FLOAT', 16, 'copy'],          // A32B32G32R32F
  // signed formats (bump and normal maps): memory U, V, W, Q -- the shader's x, y, z, w -- each byte / 127
  63: ['RGBA8_SNORM', 'RGBA', 'BYTE', 4, 'snorm'],        // Q8W8V8U8
  60: ['RG8_SNORM', 'RG', 'BYTE', 2, 'snorm'],            // V8U8
};
// DXTn, ATI1/2, YUY2/UYVY: decoded to RGBA8 as they are written (d3d9-blocks.js)
for (const [format, [kind]] of Object.entries(BLOCK_FORMATS)) FMT[format] = ['RGBA8', 'RGBA', 'UNSIGNED_BYTE', 4, kind];
// Formats a sampler reads as sRGB (D3DSAMP_SRGBTEXTURE) and a target takes as sRGB (D3DRS_SRGBWRITEENABLE): those of
// unsigned colour. Others are read and written as they are.
const SRGB = new Set([21, 22, 23, 32, 50, 0x31545844, 0x32545844, 0x33545844, 0x34545844, 0x35545844]);   // ..., DXT1 to DXT5
const USAGE_SRGBREAD = 0x10000, USAGE_SRGBWRITE = 0x40000;
const toSRGB = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const GLSL_SRGB = { read: 'vec3 prism_tolin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), greaterThan(c, vec3(0.04045))); }',
  write: 'vec3 prism_tosrgb(vec3 x) { vec3 c = clamp(x, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, greaterThan(c, vec3(0.0031308))); }' };
const blocked = (f) => !!f && !['bgra', 'bgrx', 'rgba', 'a8', 'copy', 'l8', 'snorm'].includes(f[4]);
// a float as IEEE half bits (round to nearest even), for reading an F16 target back
const f32h = new Float32Array(1), u32h = new Uint32Array(f32h.buffer), f32b1 = new Float32Array(1), u32b1 = new Uint32Array(f32b1.buffer);
function half(v) {
  f32h[0] = v; const x = u32h[0], sign = (x >>> 16) & 0x8000, e = (x >>> 23) & 255, m = x & 0x7fffff;
  if (e === 255) return sign | 0x7c00 | (m ? 0x200 : 0);
  const he = e - 112;
  if (he >= 31) return sign | 0x7c00;
  if (he <= 0) { if (he < -10) return sign; const mm = (m | 0x800000) >>> (1 - he); return sign | ((mm >>> 13) + ((mm >>> 12) & 1 && ((mm & 0x1fff) !== 0x1000 || (mm >>> 13) & 1) ? 1 : 0)); }
  const r = (he << 10) | (m >>> 13), rest = m & 0x1fff;
  return sign | (r + (rest > 0x1000 || (rest === 0x1000 && (r & 1)) ? 1 : 0));
}
const DEPTH_FMT = new Set([70, 71, 75, 77, 79, 80, 82, 83]);   // D15S1 D32 D24S8 D24X8 D24X4S4 D16 D32F_LOCKABLE D24FS8
const USAGE_RENDERTARGET = 1, USAGE_DEPTHSTENCIL = 2, USAGE_AUTOGENMIPMAP = 0x400;
const TARGET = { '2D': 'TEXTURE_2D', Cube: 'TEXTURE_CUBE_MAP', '3D': 'TEXTURE_3D' };

// Render states (D3DRENDERSTATETYPE) and their defaults; the device's auto depth buffer sets ZENABLE.
const RS = { CLIPPING: 136, CLIPPLANEENABLE: 152, VERTEXBLEND: 151, INDEXEDVERTEXBLENDENABLE: 167, ZENABLE: 7, FILLMODE: 8, SHADEMODE: 9, ZWRITEENABLE: 14, ALPHATESTENABLE: 15, SRCBLEND: 19, DESTBLEND: 20, CULLMODE: 22, ZFUNC: 23,
  ALPHAREF: 24, ALPHAFUNC: 25, DITHERENABLE: 26, ALPHABLENDENABLE: 27, FOGENABLE: 28, SPECULARENABLE: 29, FOGCOLOR: 34, FOGTABLEMODE: 35, FOGSTART: 36, FOGEND: 37, FOGDENSITY: 38, RANGEFOGENABLE: 48, FOGVERTEXMODE: 140, STENCILENABLE: 52, STENCILFAIL: 53, STENCILZFAIL: 54,
  STENCILPASS: 55, STENCILFUNC: 56, STENCILREF: 57, STENCILMASK: 58, STENCILWRITEMASK: 59, TEXTUREFACTOR: 60, LIGHTING: 137, COLORWRITEENABLE: 168,
  BLENDOP: 171, SCISSORTESTENABLE: 174, SLOPESCALEDEPTHBIAS: 175, SRGBWRITEENABLE: 194, DEPTHBIAS: 195, SEPARATEALPHABLENDENABLE: 206,
  SRCBLENDALPHA: 207, DESTBLENDALPHA: 208, BLENDOPALPHA: 209, BLENDFACTOR: 193, POINTSIZE: 154, POINTSIZE_MIN: 155, POINTSPRITEENABLE: 156, POINTSCALEENABLE: 157, POINTSCALE_A: 158, POINTSCALE_B: 159, POINTSCALE_C: 160, POINTSIZE_MAX: 166, AMBIENT: 139, COLORVERTEX: 141, LOCALVIEWER: 142,
  NORMALIZENORMALS: 143, DIFFUSEMATERIALSOURCE: 145, SPECULARMATERIALSOURCE: 146, AMBIENTMATERIALSOURCE: 147, EMISSIVEMATERIALSOURCE: 148,
  TWOSIDEDSTENCILMODE: 185, CCW_STENCILFAIL: 186, CCW_STENCILZFAIL: 187, CCW_STENCILPASS: 188, CCW_STENCILFUNC: 189 };
const RS_DEFAULT = { [RS.CLIPPING]: 1, [RS.FILLMODE]: 3, [RS.SHADEMODE]: 2, [RS.ZWRITEENABLE]: 1, [RS.SRCBLEND]: 2, [RS.DESTBLEND]: 1, [RS.CULLMODE]: 3, [RS.ZFUNC]: 4,
  [RS.ALPHAFUNC]: 8, [RS.DITHERENABLE]: 0, [RS.STENCILFAIL]: 1, [RS.STENCILZFAIL]: 1, [RS.STENCILPASS]: 1, [RS.STENCILFUNC]: 8, [RS.STENCILMASK]: 0xffffffff,
  [RS.STENCILWRITEMASK]: 0xffffffff, [RS.TEXTUREFACTOR]: 0xffffffff, [RS.LIGHTING]: 1, [RS.COLORWRITEENABLE]: 0xf, [RS.BLENDOP]: 1, [RS.SRCBLENDALPHA]: 2,
  [RS.DESTBLENDALPHA]: 1, [RS.BLENDOPALPHA]: 1, [RS.BLENDFACTOR]: 0xffffffff, [RS.COLORVERTEX]: 1, [RS.LOCALVIEWER]: 1, [RS.DIFFUSEMATERIALSOURCE]: 1,
  [RS.SPECULARMATERIALSOURCE]: 2, [RS.FOGEND]: 0x3f800000, [RS.FOGDENSITY]: 0x3f800000, [RS.CCW_STENCILFAIL]: 1, [RS.CCW_STENCILZFAIL]: 1, [RS.CCW_STENCILPASS]: 1, [RS.CCW_STENCILFUNC]: 8 };
// Texture stage states (D3DTEXTURESTAGESTATETYPE) the fixed function's pixel stage reads, and their defaults: stage 0
// modulates its texture by the diffuse colour and takes the texture's alpha, the others are disabled.
const TTFF_PROJECTED = 0x100;
const TSS = { COLOROP: 1, COLORARG1: 2, COLORARG2: 3, ALPHAOP: 4, ALPHAARG1: 5, ALPHAARG2: 6, TEXCOORDINDEX: 11, TEXTURETRANSFORMFLAGS: 24,
  COLORARG0: 26, ALPHAARG0: 27, RESULTARG: 28, CONSTANT: 32, BUMPENVMAT00: 7, BUMPENVLSCALE: 22, BUMPENVLOFFSET: 23 };
const tssDefault = (k) => ({ [TSS.COLOROP]: k ? 1 : 4, [TSS.COLORARG1]: 2, [TSS.COLORARG2]: 1, [TSS.ALPHAOP]: k ? 1 : 2, [TSS.ALPHAARG1]: 2, [TSS.ALPHAARG2]: 1,
  [TSS.TEXCOORDINDEX]: k, [TSS.TEXTURETRANSFORMFLAGS]: 0 });
// Sampler states (D3DSAMPLERSTATETYPE): ADDRESSU/V/W, BORDERCOLOR, MAG/MIN/MIPFILTER, MIPMAPLODBIAS, MAXMIPLEVEL, MAXANISOTROPY, SRGBTEXTURE
const SAMP_DEFAULT = [0, 1, 1, 1, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0];

/** D3DCAPS9 (304 bytes), as this device answers it. */
function caps() {
  const f = [
    ['DeviceType', 1], ['AdapterOrdinal', 0], ['Caps', 0x20000], ['Caps2', 0x60020000], ['Caps3', 0x3a0], ['PresentationIntervals', 0x80000001], ['CursorCaps', 1],
    ['DevCaps', 0x1bbef0], ['PrimitiveMiscCaps', 0xfcef2], ['RasterCaps', 0x7732191], ['ZCmpCaps', 0xff], ['SrcBlendCaps', 0x3fff], ['DestBlendCaps', 0x3fff],
    ['AlphaCmpCaps', 0xff], ['ShadeCaps', 0x84208], ['TextureCaps', 0x1ec05], ['TextureFilterCaps', 0x3030700], ['CubeTextureFilterCaps', 0x3030300],
    ['VolumeTextureFilterCaps', 0x3030300], ['TextureAddressCaps', 0x3f], ['VolumeTextureAddressCaps', 0x3f], ['LineCaps', 0x1f], ['MaxTextureWidth', 8192],
    ['MaxTextureHeight', 8192], ['MaxVolumeExtent', 2048], ['MaxTextureRepeat', 8192], ['MaxTextureAspectRatio', 8192], ['MaxAnisotropy', 16],
    ['MaxVertexW', 1e10, 'f'], ['GuardBandLeft', -8192, 'f'], ['GuardBandTop', -8192, 'f'], ['GuardBandRight', 8192, 'f'], ['GuardBandBottom', 8192, 'f'],
    ['ExtentsAdjust', 0, 'f'], ['StencilCaps', 0x1ff], ['FVFCaps', 0x180008], ['TextureOpCaps', 0x3ffffff], ['MaxTextureBlendStages', 8], ['MaxSimultaneousTextures', 8],
    ['VertexProcessingCaps', 0x17b], ['MaxActiveLights', 8], ['MaxUserClipPlanes', 6], ['MaxVertexBlendMatrices', 4], ['MaxVertexBlendMatrixIndex', 0],
    ['MaxPointSize', 64, 'f'], ['MaxPrimitiveCount', 0xffffff], ['MaxVertexIndex', 0xffffff], ['MaxStreams', 16], ['MaxStreamStride', 508],
    ['VertexShaderVersion', 0xfffe0300], ['MaxVertexShaderConst', 256], ['PixelShaderVersion', 0xffff0300], ['PixelShader1xMaxValue', 65504, 'f'],
    ['DevCaps2', 0x51], ['MaxNpatchTessellationLevel', 0, 'f'], ['Reserved5', 0], ['MasterAdapterOrdinal', 0], ['AdapterOrdinalInGroup', 0],
    ['NumberOfAdaptersInGroup', 1], ['DeclTypes', 0x30f], ['NumSimultaneousRTs', 4], ['StretchRectFilterCaps', 0x3000300],
    ['VS20Caps.Caps', 1], ['VS20Caps.DynamicFlowControlDepth', 24], ['VS20Caps.NumTemps', 32], ['VS20Caps.StaticFlowControlDepth', 4],
    ['PS20Caps.Caps', 0x1f], ['PS20Caps.DynamicFlowControlDepth', 24], ['PS20Caps.NumTemps', 32], ['PS20Caps.StaticFlowControlDepth', 4],
    ['PS20Caps.NumInstructionSlots', 512], ['VertexTextureFilterCaps', 0x3000300], ['MaxVShaderInstructionsExecuted', 65535],
    ['MaxPShaderInstructionsExecuted', 65535], ['MaxVertexShader30InstructionSlots', 32768], ['MaxPixelShader30InstructionSlots', 32768],
  ];
  if (f.length * 4 !== 304) fail(`D3DCAPS9 is ${f.length * 4} bytes`);
  const b = new Uint8Array(304), v = new DataView(b.buffer);
  f.forEach(([, x, t], k) => (t === 'f' ? v.setFloat32(4 * k, x, true) : v.setUint32(4 * k, x >>> 0, true)));
  return b;
}

/** CheckDeviceFormat's answer: whether this device makes a resource of a format; `floatRT`, whether float formats render. */
const formatSupport = (floatRT) => (adapterFmt, usage, rtype, fmt) => {
  // depth formats as surfaces (D3DRTYPE_SURFACE 1) only: a depth texture (shadow maps, INTZ) is not made here
  // ...and not the LOCKABLE ones (D16_LOCKABLE 70, D32F_LOCKABLE 82): WebGL cannot read depth back, so a lock
  // would hand out bytes that were never the buffer's. A program asking first takes D24S8 instead.
  // ...nor D32 (71), which no driver offers (test_check_device_format)
  if (usage & USAGE_DEPTHSTENCIL) return DEPTH_FMT.has(fmt) && fmt !== 70 && fmt !== 71 && fmt !== 82 && rtype === 1 ? OK : D3DERR_NOTAVAILABLE;
  const f = FMT[fmt];
  if (!f || ((usage & (USAGE_SRGBREAD | USAGE_SRGBWRITE)) && !SRGB.has(fmt))) return D3DERR_NOTAVAILABLE;
  if ((usage & USAGE_RENDERTARGET) && /F$/.test(f[0]) && !floatRT) return D3DERR_NOTAVAILABLE;
  // blocks are written, never drawn into; ATI1/ATI2 are textures only: as a volume they are AMD's alone
  // (test_volume_blocks), as a plain surface Windows makes them in the scratch pool only (test_resource_access)
  // mipmaps are generated where WebGL can (generateMipmap): never from a block format, nor for a DYNAMIC texture
  if ((usage & USAGE_AUTOGENMIPMAP) && (usage & USAGE_DYNAMIC)) return D3DERR_NOTAVAILABLE;
  if (blocked(f) && ((usage & USAGE_RENDERTARGET) || ((rtype === 4 || rtype === 1) && /^bc[45]$/.test(f[4])))) return D3DERR_NOTAVAILABLE;
  return blocked(f) && (usage & USAGE_AUTOGENMIPMAP) ? D3DOK_NOAUTOGEN : OK;
};
/** What the headless device model (d3d9-com.js recordD3D9) answers as this one does. */
export const headlessAnswers = { getDeviceCaps: caps, checkDeviceFormat: formatSupport(true) };

/**
 * IDirect3D9, on a WebGL2 context; `onPresent()` after each Present. `census(message)`, when given (d3d9host.js's census
 * mode), takes a shader the translators refuse: it is made all the same, broken, and a draw with it fails by name.
 */
export function createD3D9({ gl, onPresent = () => {}, census = null }) {
  const { g, forget } = stateCached(gl);
  const floatRT = !!g.getExtension('EXT_color_buffer_float');
  g.getExtension('OES_texture_float_linear');
  const d3d = {
    hlslConstants,
    getAdapterDisplayMode: () => ({ width: g.drawingBufferWidth, height: g.drawingBufferHeight, refresh: 60, format: 22 }),
    getDeviceCaps: caps,
    checkDeviceType: () => OK,
    checkDeviceFormat: formatSupport(floatRT),
    checkDepthStencilMatch: () => OK,
    checkDeviceMultiSampleType: (a, b, c, d, type) => (type === 0 ? OK : D3DERR_NOTAVAILABLE),
    createDevice: (p) => createDevice(g, p, { floatRT, onPresent, census, forget }),
  };
  return d3d;
}

function createDevice(g, params, { floatRT, onPresent, census, forget }) {
  const objects = new Map();
  let nextHandle = 1;
  const add = (o) => { const h = nextHandle++; objects.set(h, o); return h; };
  const get = (h, kind) => { const o = objects.get(h); if (!o || (kind && o.kind !== kind)) fail(`handle ${h} is not a ${kind}`); return o; };

  // ---- surfaces and textures ----
  // A texture of one of D3D9's three kinds: dim '2D', 'Cube' (six faces, D3D's face order and texel rows are
  // GL's: both follow RenderMan's cube layout) or '3D' (a volume, depth d). Each 2D level and cube face level
  // is a surface; `faces[f]` lists a cube face's, `surfaces` is face 0's (a 2D texture's own).
  function makeTexture(w, h, levels, usage, format, dim = '2D', d = 1) {
    const f = FMT[format] ?? fail(`texture format ${format}`);
    if ((usage & USAGE_RENDERTARGET) && /F$/.test(f[0]) && !floatRT) fail('a float render target without EXT_color_buffer_float');
    if (dim === '3D' && (usage & USAGE_RENDERTARGET)) fail('a volume render target is not supported yet');
    if (blocked(f) && (usage & USAGE_RENDERTARGET)) fail(`a render target in block format ${format}`);
    // AUTOGENMIPMAP keeps the whole chain for generateMipmap, which a block format cannot have: that is
    // D3DOK_NOAUTOGEN's texture, one level and nothing generated
    const gen = !!(usage & USAGE_AUTOGENMIPMAP) && !blocked(f);
    const big = Math.max(w, h, d), n = (usage & USAGE_AUTOGENMIPMAP) && !gen ? 1 : levels || 1 + Math.floor(Math.log2(big));
    const tex = g.createTexture(), target = TARGET[dim];
    g.bindTexture(g[target], tex);
    const storage = gen ? 1 + Math.floor(Math.log2(big)) : n;
    if (dim === '3D') g.texStorage3D(g.TEXTURE_3D, storage, g[f[0]], w, h, d);
    else g.texStorage2D(g[target], storage, g[f[0]], w, h);
    const t = { kind: 'texture', dim, target, tex, w, h, d, levels: n, usage, format, f, surfaces: [], faces: [] };
    if (dim !== '3D') for (let face = 0; face < (dim === 'Cube' ? 6 : 1); face++) {
      const list = [];
      for (let l = 0; l < n; l++) list.push(add({ kind: 'surface', tex: t, face, level: l, w: Math.max(1, w >> l), h: Math.max(1, h >> l), format }));
      t.faces.push(list);
    }
    t.surfaces = t.faces[0] ?? [];
    return t;
  }
  // a texture at a new size, its handles kept: a new GL texture (texStorage2D's storage is immutable), its surfaces resized
  function resizeTexture(t, w, h) {
    g.deleteTexture(t.tex);
    t.tex = g.createTexture(); t.w = w; t.h = h;
    g.bindTexture(g[t.target], t.tex);
    g.texStorage2D(g[t.target], t.levels, g[t.f[0]], w, h);
    for (const list of t.faces) list.forEach((sh, l) => { const sf = objects.get(sh); sf.w = Math.max(1, w >> l); sf.h = Math.max(1, h >> l); });
  }
  function makeDepth(w, h) {
    const rb = g.createRenderbuffer();
    g.bindRenderbuffer(g.RENDERBUFFER, rb);
    g.renderbufferStorage(g.RENDERBUFFER, g.DEPTH24_STENCIL8, w, h);
    return { kind: 'surface', depth: rb, w, h, sized: new Map() };
  }
  // D3D9 draws into a render target smaller than the depth buffer through the depth buffer's top-left
  // corner; WebGL wants attachments of one size. A depth surface met with a smaller target answers with
  // a renderbuffer of that size, a working copy of the full one's corner (bindTarget keeps the two in step).
  function depthFor(d, w, h) {
    if (d.w === w && d.h === h) return d.depth;
    // D3D9 wants the depth buffer at least as large; with a smaller one what a draw does is undefined (Wine's ds_size_test:
    // NVIDIA and AMD differ) and a colour clear still works: the target is used with no depth buffer.
    if (w > d.w || h > d.h) return null;
    let rb = d.sized.get(`${w}x${h}`);
    if (!rb) { rb = g.createRenderbuffer(); g.bindRenderbuffer(g.RENDERBUFFER, rb); g.renderbufferStorage(g.RENDERBUFFER, g.DEPTH24_STENCIL8, w, h); d.sized.set(`${w}x${h}`, rb); }
    return rb;
  }
  const W = params.width || g.drawingBufferWidth, H = params.height || g.drawingBufferHeight;
  const depthClamp = g.getExtension('EXT_depth_clamp'), clipExt = g.getExtension('WEBGL_clip_cull_distance');
  const provoking = g.getExtension('WEBGL_provoking_vertex');
  provoking?.provokingVertexWEBGL(provoking.FIRST_VERTEX_CONVENTION_WEBGL);
  const clipPlanes = new Float32Array(24);
  const backTex = makeTexture(W, H, 1, USAGE_RENDERTARGET, params.backBufferFormat === 22 ? 22 : 21);
  const backBuffer = backTex.surfaces[0];
  const autoDepth = params.autoDepthStencilFormat ? add(makeDepth(W, H)) : 0;

  // Framebuffers, one per (colour surfaces, depth surface). WebGL 2 wants every attachment the same size, D3D9 does
  // not (Wine's visual test sets a 1x1 and a 1x2 target): a colour target whose size is not render target 0's is left
  // out of the framebuffer (fbApart): a Clear clears it on its own, a draw does not reach it.
  const fbos = new Map(), fbBufs = new Map(), fbApart = new Map(), fbDepth = new Map();
  /*
   * One depth buffer, several sizes (depth_buffer_test): the full renderbuffer is the surface's contents
   * and at most one smaller copy is out at a time. Binding a framebuffer whose depth is another one puts
   * the copy's corner back into the full buffer, then fills the new copy from it. Rows are D3D's, top
   * first, so the top-left corner is GL's (0, 0, w, h).
   */
  let depthOut = null;                       // { d, rb, w, h }: the smaller copy now holding the corner
  const blitFbs = [null, null];
  function blitDepth(from, to, w, h) {
    if (!blitFbs[0]) { blitFbs[0] = g.createFramebuffer(); blitFbs[1] = g.createFramebuffer(); }
    const scissorOn = g.isEnabled(g.SCISSOR_TEST);
    g.bindFramebuffer(g.READ_FRAMEBUFFER, blitFbs[0]); g.framebufferRenderbuffer(g.READ_FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, from);
    g.bindFramebuffer(g.DRAW_FRAMEBUFFER, blitFbs[1]); g.framebufferRenderbuffer(g.DRAW_FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, to);
    g.disable(g.SCISSOR_TEST);
    g.blitFramebuffer(0, 0, w, h, 0, 0, w, h, g.DEPTH_BUFFER_BIT | g.STENCIL_BUFFER_BIT, g.NEAREST);
    if (scissorOn) g.enable(g.SCISSOR_TEST);
  }
  function depthIn() { if (depthOut) { blitDepth(depthOut.rb, depthOut.d.depth, depthOut.w, depthOut.h); depthOut = null; } }
  function bindTarget(fb) {
    const z = fbDepth.get(fb);
    if (z && depthOut?.rb !== z.rb) {
      depthIn();
      if (z.rb !== z.d.depth) { blitDepth(z.d.depth, z.rb, z.w, z.h); depthOut = z; }
    }
    g.bindFramebuffer(g.FRAMEBUFFER, fb);
  }
  function framebuffer() {
    const key = `${rt.join(',')}/${depthSurface}`;
    let fb = fbos.get(key);
    if (!fb) {
      fb = g.createFramebuffer();
      g.bindFramebuffer(g.FRAMEBUFFER, fb);
      const bufs = [], apart = [], s0 = rt[0] ? get(rt[0], 'surface') : null;
      rt.forEach((h, k) => {
        if (!h) { bufs.push(g.NONE); return; }
        const s = get(h, 'surface');
        if (s0 && (s.w !== s0.w || s.h !== s0.h)) { bufs.push(g.NONE); apart.push(h); return; }
        // a cube face is its own attachment target; D3D9's face order (+X -X +Y -Y +Z -Z) is GL's
        g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0 + k, s.tex.dim === 'Cube' ? g.TEXTURE_CUBE_MAP_POSITIVE_X + s.face : g.TEXTURE_2D, s.tex.tex, s.level);
        bufs.push(g.COLOR_ATTACHMENT0 + k);
      });
      g.drawBuffers(bufs);
      fbBufs.set(fb, bufs); fbApart.set(fb, apart);
      const first = rt.find(Boolean);
      const fw = first ? get(first, 'surface').w : 0, fh = first ? get(first, 'surface').h : 0;
      const drb = depthSurface && first ? depthFor(get(depthSurface, 'surface'), fw, fh) : null;
      if (drb) { g.framebufferRenderbuffer(g.FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, drb); fbDepth.set(fb, { d: get(depthSurface, 'surface'), rb: drb, w: fw, h: fh }); }
      const st = g.checkFramebufferStatus(g.FRAMEBUFFER);
      if (st !== g.FRAMEBUFFER_COMPLETE) fail(`render target incomplete (0x${st.toString(16)})`);
      fbos.set(key, fb);
    }
    return fb;
  }

  // ---- state ----
  const rs = new Map(Object.entries(RS_DEFAULT).map(([k, v]) => [+k, v]));
  rs.set(RS.ZENABLE, autoDepth ? 1 : 0);
  // sampler slots: 0-15 the pixel shader's, 16-19 the vertex shader's (D3DVERTEXTEXTURESAMPLER0-3, 257-260); a slot is also its texture unit
  const slot = (s) => (s >= 0 && s < 16 ? s : s >= 257 && s <= 260 ? s - 241 : fail(`sampler ${s}`));
  const samp = Array.from({ length: 20 }, () => SAMP_DEFAULT.slice());
  const textures = new Array(20).fill(0);
  /*
   * The float constants: a register keeps the number of the last change to it, and a program the last number it was
   * given, so a draw sends the registers between the first and the last its program lacks, and nothing when it lacks
   * none (tools/gate-d3d9-cost.mjs counts them).
   */
  const constFile = (n) => ({ bits: new Uint32Array(4 * n), changed: new Uint32Array(n), last: 0 });
  const vsF = constFile(256), psF = constFile(224);
  const setConstants = (file, start, v) => {
    const n = Math.min(v.length, file.bits.length - 4 * start) >> 2, from = new Uint32Array(v.buffer, v.byteOffset, 4 * n), to = file.bits;
    for (let r = 0, i = 0, o = 4 * start, now = file.last + 1; r < n; r++, i += 4, o += 4) {
      if (to[o] === from[i] && to[o + 1] === from[i + 1] && to[o + 2] === from[i + 2] && to[o + 3] === from[i + 3]) continue;
      to[o] = from[i]; to[o + 1] = from[i + 1]; to[o + 2] = from[i + 2]; to[o + 3] = from[i + 3];
      file.changed[start + r] = file.last = now;
    }
    return OK;
  };
  /** What a program holds of a file: `size` registers of it, as its source declares the array `name`; null for none. */
  const constantsOf = (prog, name, source, file) => {
    const m = source.match(new RegExp(`^uniform vec4 ${name}\\[(\\d+)\\];`, 'm'));
    return m && g.getUniformLocation(prog, name) ? { prog, name, file, size: +m[1], sent: -1, at: [], view: new Float32Array(file.bits.buffer) } : null;
  };
  const sendConstants = (c) => {
    const { file, sent } = c, { changed } = file;
    if (sent === file.last) return;
    let lo = 0, hi = c.size - 1;
    if (sent >= 0) { while (lo <= hi && changed[lo] <= sent) lo++; while (hi > lo && changed[hi] <= sent) hi--; }
    c.sent = file.last;
    if (lo > hi) return;
    if (c.at[lo] === undefined) c.at[lo] = g.getUniformLocation(c.prog, `${c.name}[${lo}]`);
    g.uniform4fv(c.at[lo], c.view, 4 * lo, 4 * (hi - lo + 1));
  };
  const vsI = new Int32Array(16 * 4), psI = new Int32Array(16 * 4), vsB = new Int32Array(16), psB = new Int32Array(16);
  let rt = [backBuffer, 0, 0, 0], depthSurface = autoDepth;
  let viewport = { x: 0, y: 0, width: W, height: H, minZ: 0, maxZ: 1 }, scissor = [0, 0, W, H];
  let fvf = 0, decl = 0, vs = 0, ps = 0, inScene = false;
  const streams = Array.from({ length: 16 }, () => ({ vb: 0, offset: 0, stride: 0 }));
  // the index buffer and the format it is read in: its own (D3DFMT_INDEX16/32), unless SetIndices names one -- Direct3D 11's
  // IASetIndexBuffer does, through MIRAGE's d3d11.dll
  let indices = 0, indexFormat = 0;
  // the fixed function's state: transforms (D3DTRANSFORMSTATETYPE, D3D's row-major matrices), lights, the material, the stages
  const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const transforms = new Map();
  const transform = (t) => transforms.get(t) ?? IDENTITY;
  const lights = new Map(), lightOn = new Set();
  let material = { diffuse: [0, 0, 0, 0], ambient: [0, 0, 0, 0], specular: [0, 0, 0, 0], emissive: [0, 0, 0, 0], power: 0 };
  const tss = Array.from({ length: 8 }, (_, k) => new Map(Object.entries(tssDefault(k)).map(([t, v]) => [+t, v])));

  // ---- shaders ----
  function makeShader(tokens, type) {
    // the HLSL source D3DXCompileShader's caller was handed (hlsl.js), or real shader bytecode (sm9.js)
    const h = blobHLSL(tokens), v = h ? null : bytecodeVersion(tokens);
    const profile = h ? h.profile : v ? `${v.stage}_${v.major}_${v.minor}` : fail(`${type} shader: version token 0x${(tokens[0] >>> 0).toString(16)}`);
    if ((profile[0] === 'p') !== (type === 'pixel')) fail(`a ${profile} shader given as a ${type} shader`);
    const t = h ? translateHLSL(h.source, h.entry, h.profile) : translateBytecode(tokens);
    const sh = g.createShader(type === 'pixel' ? g.FRAGMENT_SHADER : g.VERTEX_SHADER);
    g.shaderSource(sh, t.glsl); g.compileShader(sh);
    if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) fail(`${profile}${h ? ` ${h.entry}` : ''}: ${g.getShaderInfoLog(sh)}\n${t.glsl}`);
    // ps_1_x declares no sampler kinds: a tex reads whatever is bound, so the shader is translated again per kinds
    return { kind: type, sh, ...t, ...(v && v.stage === 'ps' && v.major < 2 ? { ps1: Array.from(tokens), variants: new Map() } : v && v.stage === 'ps' ? { tokens: Array.from(tokens), variants: new Map() } : {}) };
  }
  function shaderOrBroken(tokens, type) {
    if (!census) return makeShader(tokens, type);
    try { return makeShader(tokens, type); } catch (e) {
      if (!/^(d3d9|sm9|hlsl): /.test(e?.message ?? '')) throw e;
      census(e.message.split('\n')[0]);
      return { kind: type, broken: e.message.split('\n')[0] };
    }
  }
  function levelWrite(t, face, level, rect, bytes, pitch) {
    if (t.dim === '3D') fail('textureWrite on a volume texture (volumeWrite)');
    const s = get(t.faces[face]?.[level] ?? fail(`face ${face} level ${level}`), 'surface');
    // a rectangle [left, top, right, bottom) of the level: bytes is that box's, pitch apart (UpdateSubresource of a box
    // into a 2048x2048 GameMaker texture page, through MIRAGE's d3d11.dll)
    const [x0, y0, x1, y1] = rect ? [rect.left, rect.top, rect.right, rect.bottom] : [0, 0, s.w, s.h];
    if (x0 < 0 || y0 < 0 || x1 > s.w || y1 > s.h || x1 <= x0 || y1 <= y0) fail(`texture write of [${x0}, ${y0}, ${x1}, ${y1}) into a ${s.w}x${s.h} level`);
    if (blocked(t.f) && (/^bc/.test(t.f[4]) ? x0 % 4 || y0 % 4 : x0 % 2)) fail(`a block-format write at (${x0}, ${y0}), not on a block`);
    g.bindTexture(g[t.target], t.tex);
    g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
    g.texSubImage2D(t.dim === 'Cube' ? g.TEXTURE_CUBE_MAP_POSITIVE_X + face : g.TEXTURE_2D, level, x0, y0, x1 - x0, y1 - y0, g[t.f[1]], g[t.f[2]], texels(t.f, bytes, x1 - x0, y1 - y0, pitch));
    if (level === 0 && (t.usage & USAGE_AUTOGENMIPMAP) && (t.dim === '2D' || face === 5)) { g.texParameteri(g[t.target], g.TEXTURE_BASE_LEVEL, 0); g.generateMipmap(g[t.target]); }   // from level 0, whatever MAXMIPLEVEL left
    return OK;
  }
  function ps1Variant(o) {
    const dims = {};
    for (const sm of o.samplers) { const t = textures[sm.index] ? objects.get(textures[sm.index]) : null; if (t && t.dim !== '2D') dims[sm.index] = t.dim; }
    // ...and per D3DTTFF_PROJECTED: ps_1_1 to 1_3 divide a tex's coordinates by their w when the stage says so
    const projected = {};
    for (const sm of o.samplers) if (tss[sm.index].get(TSS.TEXTURETRANSFORMFLAGS) & TTFF_PROJECTED) projected[sm.index] = true;
    const key = JSON.stringify([dims, projected]);
    if (key === '[{},{}]') return o;
    let x = o.variants.get(key);
    if (!x) {
      const t = translateBytecode(o.ps1, { samplerDims: dims, projected });
      const sh = g.createShader(g.FRAGMENT_SHADER); g.shaderSource(sh, t.glsl); g.compileShader(sh);
      if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) fail(`${t.profile} with samplers ${key}: ${g.getShaderInfoLog(sh)}\n${t.glsl}`);
      o.variants.set(key, x = { kind: 'pixel', sh, ...t });
    }
    return x;
  }
  // A ps_2_0 or later shader that samples another kind of texture than the one bound reads the bound one, by as many
  // coordinates as it takes (test_mismatched_sample_types: Windows' drivers but some)
  function kindsVariant(o) {
    let dims = null;
    for (const sm of o.samplers) { const t = textures[sm.index] ? objects.get(textures[sm.index]) : null; if (t && t.dim !== sm.dim) (dims ??= {})[sm.index] = t.dim; }
    if (!dims) return o;
    const key = JSON.stringify(dims);
    let x = o.variants.get(key);
    if (!x) {
      const t = translateBytecode(o.tokens, { samplerDims: dims });
      o.variants.set(key, x = { kind: 'pixel', sh: compile(g.FRAGMENT_SHADER, t.glsl, `${t.profile} with samplers ${key}`), ...t });
    }
    return x;
  }
  /*
   * The D3DCOLOR elements' attributes: their B,G,R,A bytes go to GL as they are, and the vertex shader reads them
   * .zyxw (bgraRead), so no vertex is copied for its colours.
   */
  const colourNames = (E) => E.filter((e) => e.color).map((e) => `prism_a_${e.usage}${e.index}`);
  const bgraRead = (src, names) => (names.length ? src.replace(/^(?!in vec4 ).*prism_a_.*$/gm, (line) => line.replace(/\bprism_a_[a-z]+\d+\b/g, (n) => (names.includes(n) ? `${n}.zyxw` : n))) : src);
  // An FVF as vertex elements { off, size, color, usage, index } (usage as the HLSL semantic's name,
  // lower case) and its stride. D3DCOLOR elements are B,G,R,A bytes.
  const fvfLayouts = new Map();
  function fvfLayout(f) {
    let L = fvfLayouts.get(f);
    if (L) return L;
    const E = [];
    let off = 0;
    const el = (size, usage, index = 0, color = false) => { E.push({ off, size, color, usage, index }); off += color ? 4 : 4 * size; };
    const pos = f & 0x400e;
    if (pos === 0x4) el(4, 'positiont');                     // XYZRHW
    else if (pos === 0x2) el(3, 'position');                 // XYZ
    else if (pos === 0x4002) el(4, 'position');              // XYZW
    else if (pos >= 0x6 && pos <= 0xe) {                     // XYZB1..5: XYZ, then 1..5 blend weights
      if (f & 0x9000) fail(`FVF 0x${f.toString(16)}: LASTBETA (indexed vertex blending) is not supported yet`);
      el(3, 'position'); el((pos - 4) / 2, 'blendweight');
    } else fail(`FVF 0x${f.toString(16)}: position type 0x${pos.toString(16)} is not supported`);
    if (f & 0x10) el(3, 'normal');
    if (f & 0x20) el(1, 'psize');
    if (f & 0x40) el(4, 'color', 0, true);
    if (f & 0x80) el(4, 'color', 1, true);
    for (let k = 0, n = (f >> 8) & 15; k < n; k++) el([2, 3, 4, 1][(f >> (16 + 2 * k)) & 3], 'texcoord', k);
    L = { E, stride: off, colours: colourNames(E) };
    fvfLayouts.set(f, L);
    return L;
  }
  // A vertex declaration's elements in the same form, each with its GL type: D3DDECLTYPE -> [components, GL type,
  // normalised]. D3DCOLOR is B,G,R,A bytes (swapped by the shader, as an FVF's); a missing component reads as GL's
  // (0, 0, 0, 1), which is D3D9's default too. The stride is the stream's, set by SetStreamSource.
  const DECLTYPE = { 0: [1, 'FLOAT'], 1: [2, 'FLOAT'], 2: [3, 'FLOAT'], 3: [4, 'FLOAT'], 4: [4, 'UNSIGNED_BYTE', true], 5: [4, 'UNSIGNED_BYTE'],
    6: [2, 'SHORT'], 7: [4, 'SHORT'], 8: [4, 'UNSIGNED_BYTE', true], 9: [2, 'SHORT', true], 10: [4, 'SHORT', true], 11: [2, 'UNSIGNED_SHORT', true],
    12: [4, 'UNSIGNED_SHORT', true], 15: [2, 'HALF_FLOAT'], 16: [4, 'HALF_FLOAT'] };
  const DECLUSAGE = ['position', 'blendweight', 'blendindices', 'normal', 'psize', 'texcoord', 'tangent', 'binormal', 'tessfactor', 'positiont',
    'color', 'fog', 'depth', 'sample'];
  function declLayout(els) {
    const E = els.map((e) => {
      if (e.method) fail(`vertex declaration: method ${e.method} (tessellation) is not supported`);
      const t = DECLTYPE[e.type] ?? fail(`vertex declaration: D3DDECLTYPE ${e.type} is not supported yet`);
      const usage = DECLUSAGE[e.usage] ?? fail(`vertex declaration: usage ${e.usage}`);
      return { off: e.offset, size: t[0], glType: t[1], norm: !!t[2], color: e.type === 4, usage, index: e.usageIndex, stream: e.stream };
    });
    return { E, stride: null, colours: colourNames(E) };
  }
  const layout = () => (decl ? get(decl, 'decl').L : fvfLayout(fvf));
  // What a sampler read must be made into, beyond GL's own read, per draw:
  // - D3DTADDRESS_BORDER, which WebGL lacks: the border colour outside [0, 1] on that axis (the GL sampler
  //   clamps). Exact with point filtering; with linear, D3D also blends the border into the outermost half texel.
  // - D3DTADDRESS_MIRRORONCE, which WebGL lacks too: the coordinate's absolute value on that axis, the GL sampler
  //   clamping to the edge -- mirrored once about 0, then clamped (GL's MIRROR_CLAMP_TO_EDGE).
  // A cube or volume texture keeps GL's clamp for both: a cube's face lookup leaves addressing nothing to do.
  // - the channels a format does not store, which D3D9 fills where GL gives 0: R16F/R32F read (r, 1, 1, 1),
  //   G16R16F/G32R32F and V8U8 (r, g, 1, 1), L8 (l, l, l, 1), A8 (0, 0, 0, a), X8R8G8B8 (r, g, b, 1). WebGL has no
  //   texture swizzle, so the shader does it.
  // - D3DSAMP_SRGBTEXTURE: the texel made linear, after the filter (Direct3D 9 leaves the order to the driver; WebGL's
  //   own sRGB formats belong to the texture, not to the sampler). Its lowest bit counts, as on AMD (srgbtexture_test).
  // The reads of such a sampler go through a function; the program is built per combination.
  const BORDER = 4, MIRRORONCE = 5;
  const FILL = { 111: 'vec4(c.r, 1.0, 1.0, 1.0)', 114: 'vec4(c.r, 1.0, 1.0, 1.0)', 112: 'vec4(c.rg, 1.0, 1.0)', 115: 'vec4(c.rg, 1.0, 1.0)',
    60: 'vec4(c.rg, 1.0, 1.0)', 50: 'vec4(c.rrr, 1.0)', 28: 'vec4(0.0, 0.0, 0.0, c.r)', 22: 'vec4(c.rgb, 1.0)' };
  function adaptations(samplers, base) {
    const out = [];
    for (const sm of samplers) {
      const sl = base + sm.index, st = samp[sl], t = textures[sl] ? objects.get(textures[sl]) : null;
      const flat = sm.dim === '2D', u = flat && st[1] === BORDER, v = flat && st[2] === BORDER, fill = flat && t ? FILL[t.format] : undefined;
      const mu = flat && st[1] === MIRRORONCE, mv = flat && st[2] === MIRRORONCE;
      const srgb = !!(st[11] & 1) && !!t && SRGB.has(t.format);
      if (u || v || mu || mv || fill || srgb) out.push({ index: sm.index, slot: sl, dim: sm.dim, u, v, mu, mv, fill, srgb });
    }
    return out;
  }
  function adapt(glsl, prefix, list) {
    if (list.some((x) => x.srgb)) glsl = glsl.replace(/^(uniform highp sampler)/m, `${GLSL_SRGB.read}\n$1`);
    for (const { index, dim, u, v, mu, mv, fill, srgb } of list) {
      const out = [u && 'uv.x < 0.0 || uv.x > 1.0', v && 'uv.y < 0.0 || uv.y > 1.0'].filter(Boolean).join(' || ');
      const id = `${prefix}${index}`, s = `prism_${id}`;
      const mirror = mu || mv ? ` uv = vec2(${mu ? 'abs(uv.x)' : 'uv.x'}, ${mv ? 'abs(uv.y)' : 'uv.y'});` : '';
      const fn = (name, args, call) => `vec4 ${name}${id}(${args}) {${mirror} vec4 c = ${call};${srgb ? ' c.rgb = prism_tolin(c.rgb);' : ''}${fill ? ` c = ${fill};` : ''} return ${out ? `(${out}) ? prism_bc${id} : c` : 'c'}; }`;
      // the reads first, then the functions (whose own reads must stay plain) after the sampler's declaration
      for (const [call, name] of [['texture', 'bt'], ['textureLod', 'btl'], ['textureGrad', 'btg'], ['textureProj', 'btp']]) glsl = glsl.replace(new RegExp(`\\b${call}\\(${s}, `, 'g'), `prism_${name}${id}(`);
      const at = dim === '2D' ? 'vec2' : 'vec3';
      glsl = glsl.replace(`uniform highp sampler${dim} ${s};`, (d) => [d, ...(out ? [`uniform vec4 prism_bc${id};`] : []),
        fn('prism_bt', `${at} uv`, `texture(${s}, uv)`), ...(prefix === 's' ? [fn('prism_bt', `${at} uv, float bias`, `texture(${s}, uv, bias)`)] : []),
        fn('prism_btl', `${at} uv, float lod`, `textureLod(${s}, uv, lod)`), fn('prism_btg', `${at} uv, ${at} dx, ${at} dy`, `textureGrad(${s}, uv, dx, dy)`),
        ...(dim === '2D' ? [`vec4 prism_btp${id}(vec3 q) { return prism_bt${id}(q.xy / q.z); }`, `vec4 prism_btp${id}(vec4 q) { return prism_bt${id}(q.xy / q.w); }`]
          : [`vec4 prism_btp${id}(vec4 q) { return prism_bt${id}(q.xyz / q.w); }`])].join('\n'));
    }
    return glsl;
  }
  // D3D9's alpha test as the last thing the pixel shader does: colour 0's alpha against D3DRS_ALPHAREF / 255 by
  // D3DRS_ALPHAFUNC (D3DCMPFUNC), the fragment discarded when the comparison fails. Every generator here (hlsl.js,
  // sm9.js, the fixed function) writes prism_o0 within its one main(), which becomes a function this one calls.
  const ATCMP = { 2: '<', 3: '==', 4: '<=', 5: '>', 6: '!=', 7: '>=' };
  function alphaTested(glsl, func) {
    if (!func || func === 8) return glsl;
    const test = func === 1 ? 'true' : `!(prism_o0.a ${ATCMP[func] ?? fail(`D3DRS_ALPHAFUNC ${func}`)} prism_aref)`;
    if (glsl.split('void main() {').length !== 2) fail('the alpha test: a pixel shader without one main()');
    return `${glsl.replace('void main() {', 'uniform float prism_aref;\nvoid prism_atmain() {')}\nvoid main() { prism_atmain(); if (${test}) discard; }\n`;
  }
  // Level 0 of a texture made with AUTOGENMIPMAP drawn or copied into: its other levels are made when it is next read.
  const drawnInto = (h) => { const x = h ? objects.get(h) : null; if (x?.tex && x.level === 0 && (x.tex.usage & USAGE_AUTOGENMIPMAP) && !blocked(x.tex.f)) x.tex.stale = true; };
  const compile = (type, src, what) => {
    const sh = g.createShader(type); g.shaderSource(sh, src); g.compileShader(sh);
    if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) fail(`${what}: ${g.getShaderInfoLog(sh)}\n${src}`);
    return sh;
  };
  /*
   * Fog after a pixel shader. Below ps_3_0 the fixed function's fog still blends the shader's colour towards
   * FOGCOLOR. Its factor, as fog_with_shader_test measures it: table fog from the pixel's depth whatever the shaders;
   * else, under a vertex shader, the shader's oFog (0 -- fully fogged -- when it writes none); else the fixed-function
   * vertex stage's own factor. Returns what the pixel stage computes, and whether it reads the prism_fog varying.
   */
  function shaderFog(vsObj, psObj) {
    if (psObj.ffp || /^ps_3/.test(psObj.profile ?? '')) return null;
    const fog = fogInfo(!vsObj);
    if (!fog) return null;
    if (fog.kind === 'table') {
      const w = vsObj?.ffp && fog.w;
      return { expr: fogFormula(fog.mode, w ? 'prism_fog.x' : 'gl_FragCoord.z'), varying: w };
    }
    return { expr: 'clamp(prism_fog.x, 0.0, 1.0)', varying: true };
  }
  function fogged(glsl, sf) {
    if (glsl.split('void main() {').length !== 2) fail('fog after a pixel shader without one main()');
    const decl = ['uniform vec4 prism_fog_p, prism_fog_c;', ...(sf.varying ? ['in vec4 prism_fog;'] : []), 'void prism_fgmain() {'].join('\n');
    return `${glsl.replace('void main() {', decl)}\nvoid main() { prism_fgmain(); float f = ${sf.expr}; prism_o0.rgb = mix(prism_fog_c.rgb, prism_o0.rgb, f); }\n`;
  }
  /*
   * Points. GL draws a point gl_PointSize pixels wide, which no stage wrote: D3D's size is the vertex's (a PSIZE
   * element, a vertex shader's oPts) or else D3DRS_POINTSIZE; under the fixed function with POINTSCALEENABLE it is
   * scaled by the viewport's height / sqrt(A + B d + C d^2), d the camera-space distance; then clamped to
   * [POINTSIZE_MIN, POINTSIZE_MAX] (oPts too). A size of 0 draws nothing. With POINTSPRITEENABLE every texture
   * coordinate the pixel stage reads is the position inside the point, (0, 0) at its top left, z = w = 0.
   */
  function pointSized(src, vsObj, L) {
    const hasPsize = L.E.some((e) => e.usage === 'psize' && e.index === 0);
    let base;
    if (src.includes('  gl_PointSize = prism_psize.x;')) { src = src.replace('  gl_PointSize = prism_psize.x;', '  prism_ptsz = prism_psize.x;'); base = 'prism_ptsz'; }
    else {
      if (hasPsize && !vsObj && !src.includes('in vec4 prism_a_psize0;')) src = src.replace('void main() {', 'in vec4 prism_a_psize0;\nvoid main() {');
      base = hasPsize && (!vsObj || vsObj.ffp) ? 'prism_a_psize0.x' : 'prism_pts.x';
      if (vsObj?.ffp && rs.get(RS.POINTSCALEENABLE)) {
        base = `${base} * prism_pts.w / sqrt(prism_ptsc.x + prism_ptsc.y * d + prism_ptsc.z * d * d)`;
      }
    }
    const dist = vsObj?.ffp && rs.get(RS.POINTSCALEENABLE) ? '  float d = length((prism_ff_view * (prism_ff_world * vec4(prism_a_position0.xyz, 1.0))).xyz);\n' : '';
    return `${src.replace('void main() {', 'uniform vec4 prism_pts, prism_ptsc;\nfloat prism_ptsz = 0.0;\nvoid prism_ptmain() {')}\nvoid main() {\n  prism_ptmain();\n${dist}`
      + `  float s = min(max(${base}, prism_pts.y), prism_pts.z);\n  gl_PointSize = s;\n  if (!(s > 0.0)) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);\n}\n`;
  }
  /*
   * User clip planes (WEBGL_clip_cull_distance): the vertex stage writes six distances and each draw enables those of
   * D3DRS_CLIPPLANEENABLE. A plane is in world space for the fixed function and in clip space for a vertex shader,
   * as SetClipPlane's documentation has it. Without the extension nothing is clipped, as before.
   */
  const clipped = (src, ffp) => {
    const m = src.match(/^ {2}gl_Position = vec4\((\w+)\.xy \* prism_posFix.*$/m);
    if (!m) return src;
    const space = ffp ? '(W * vec4(prism_a_position0.xyz, 1.0))' : m[1];
    return src.replace('#version 300 es', '#version 300 es\n#extension GL_ANGLE_clip_cull_distance : require')
      .replace('void main() {', 'uniform vec4 prism_clip[6];\nvoid main() {')
      .replace(m[0], `${m[0]}\n${[0, 1, 2, 3, 4, 5].map((k) => `  gl_ClipDistance[${k}] = dot(${space}, prism_clip[${k}]);`).join('\n')}`);
  };
  const sprited = (glsl) => glsl.replace(/^in vec4 (prism_t\d+);$/gm, '#define $1 vec4(gl_PointCoord.x, 1.0 - gl_PointCoord.y, 0.0, 0.0)');
  /*
   * D3DSHADE_FLAT: a triangle takes the colours (diffuse and specular, whichever stage made them) of its FIRST
   * vertex, texture coordinates and fog still interpolated. GL's `flat` reads the last one unless the context is
   * told otherwise, once, where it is made (WEBGL_provoking_vertex); without that extension the draw goes through
   * indices that put the first vertex last (firstLast).
   */
  const flatColours = (src, dir, inputs) => inputs.filter((i) => i.semantic === 'COLOR')
    .reduce((x, i) => x.replace(new RegExp(`^${dir} vec4 ${i.name};$`, 'm'), `flat ${dir} vec4 ${i.name};`), src);
  // D3DRS_SRGBWRITEENABLE, the last thing the pixel shader does, for the targets whose format takes it. Blending then
  // works on what is written: D3DPMISCCAPS_POSTBLENDSRGBCONVERT is not claimed.
  const srgbTarget = (k) => !!rs.get(RS.SRGBWRITEENABLE) && !!rt[k] && SRGB.has(objects.get(rt[k]).format);
  const srgbWritten = (glsl, outs) => `${glsl.replace('void main() {', `${GLSL_SRGB.write}\nvoid prism_srgbmain() {`)}\nvoid main() { prism_srgbmain(); ${outs.map((k) => `prism_o${k}.rgb = prism_tosrgb(prism_o${k}.rgb);`).join(' ')} }\n`;
  const programs = new Map();
  function program(vsObj, psObj, L, points = false) {
    const psA = adaptations(psObj.samplers, 0), vsA = vsObj ? adaptations(vsObj.samplers, 16) : [];
    const sig = (l) => l.map((x) => `${x.index}${x.u ? 'u' : ''}${x.v ? 'v' : ''}${x.mu ? 'U' : ''}${x.mv ? 'V' : ''}${x.srgb ? 's' : ''}${x.fill ? textures[x.slot] && objects.get(textures[x.slot]).format : ''}`).join(',');
    // the alpha test, which WebGL lacks: the pixel shader discards what D3DRS_ALPHAFUNC rejects (see alphaTested)
    const at = rs.get(RS.ALPHATESTENABLE) && psObj.outputs.some((o) => o.semantic === 'COLOR' && o.index === 0) ? rs.get(RS.ALPHAFUNC) : 0;
    const sf = shaderFog(vsObj, psObj);
    const sprite = points && !!rs.get(RS.POINTSPRITEENABLE), pt = points ? `p${sprite ? 's' : ''}${rs.get(RS.POINTSCALEENABLE) ? 'c' : ''}` : '';
    const sw = rs.get(RS.SRGBWRITEENABLE) ? psObj.outputs.filter((o) => o.semantic === 'COLOR' && srgbTarget(o.index)).map((o) => o.index) : [];
    const flat = rs.get(RS.SHADEMODE) === 1 && psObj.inputs.some((i) => i.semantic === 'COLOR');
    const key = `${vsObj ? objectsKey(vsObj) : `t${decl ? `d${decl}` : fvf}`}|${objectsKey(psObj)}|${sig(psA)}|${sig(vsA)}|a${at}|f${sf ? sf.expr : ''}|${pt}|${flat ? 'flat' : ''}|${sw.join('')}|${L.colours.join()}`;
    // what the vertex stage must hand over: the pixel shader's inputs, and the fog factor when the fog after it reads one
    const psIn = sf?.varying && !psObj.inputs.some((i) => i.name === 'prism_fog') ? [...psObj.inputs, { semantic: 'FOG', index: 0, name: 'prism_fog' }] : psObj.inputs;
    let p = programs.get(key);
    if (p) return p;
    let vsrc;
    if (vsObj) {
      // the vertex shader's register file apart from the pixel shader's; what the pixel shader reads and it does not write:
      // white for the diffuse colour, zero for the rest (test_uninitialized_varyings)
      const missing = psIn.filter((i) => !vsObj.outputs.some((o) => o.name === i.name));
      vsrc = vsObj.glsl.replace(/\bprism_([cib])\b/g, 'prism_v$1').replace(/\bprism_s(\d+)\b/g, 'prism_vs$1')
        .replace('void main() {', [...missing.map((i) => `out vec4 ${i.name};`), 'void main() {', ...missing.map((i) => `  ${i.name} = vec4(${i.name === 'prism_col0' ? '1.0' : '0.0'});`)].join('\n'));
    } else {
      if (!L.E.some((e) => e.usage === 'positiont')) fail(`FVF 0x${fvf.toString(16)} without a vertex shader: the fixed function's transform is not supported yet`);
      const reads = psIn;
      // a pixel shader's input of another usage reads the element of that usage; fog reads a FOG element when the
      // declaration has one, else the specular colour's alpha
      const fogEl = L.E.some((e) => e.usage === 'fog' && e.index === 0) && psObj.inputs.some((i) => i.name === 'prism_fog');
      const attr = (r) => (r.usage ? `prism_a_${r.usage}${r.index}` : r.semantic === 'FOG' ? (fogEl ? 'prism_a_fog0' : 'prism_a_color1')
        : `prism_a_${r.semantic === 'COLOR' ? 'color' : 'texcoord'}${r.index}`);
      vsrc = ['#version 300 es', 'precision highp float;', 'in vec4 prism_a_positiont0;', ...[...new Set(reads.map(attr))].map((a) => `in vec4 ${a};`),
        'uniform vec4 u_vp;', 'uniform vec2 u_zr;', ...reads.map((r) => `out vec4 ${r.name};`),
        'void main() {',
        // a render-target pixel position (centre at +0.5), into the viewport's normalised coordinates; w = 1/RHW for perspective
        '  vec4 p = prism_a_positiont0;',
        '  float w = p.w == 0.0 ? 1.0 : 1.0 / p.w;',
        '  vec2 ndc = (p.xy + 0.5 - u_vp.xy) / u_vp.zw * 2.0 - 1.0;',
        '  float z = (p.z - u_zr.x) / max(u_zr.y - u_zr.x, 1e-9) * 2.0 - 1.0;',
        '  gl_Position = vec4(ndc * w, z * w, w);',
        // the fog factor of a pretransformed vertex is its specular colour's alpha
        ...reads.map((r) => `  ${r.name} = ${r.semantic === 'FOG' && !fogEl ? `vec4(${attr(r)}.a)` : attr(r)};`),
        '}', ''].join('\n');
    }
    const prog = g.createProgram();
    if (vsA.length) vsrc = adapt(vsrc, 'vs', vsA);
    if (clipExt && vsObj) vsrc = clipped(vsrc, vsObj.ffp);
    if (points) vsrc = pointSized(vsrc, vsObj, L);
    if (flat) vsrc = flatColours(vsrc, 'out', psObj.inputs);
    vsrc = bgraRead(vsrc, L.colours);
    g.attachShader(prog, compile(g.VERTEX_SHADER, vsrc, vsObj ? 'vertex shader' : 'pretransformed vertex stage'));
    let fsrc = psA.length || at || sf || sprite ? alphaTested(((x) => (sf ? fogged(x, sf) : x))(((x) => (sprite ? sprited(x) : x))(psA.length ? adapt(psObj.glsl, 's', psA) : psObj.glsl)), at) : null;
    if (flat) fsrc = flatColours(fsrc ?? psObj.glsl, 'in', psObj.inputs);
    if (sw.length) fsrc = srgbWritten(fsrc ?? psObj.glsl, sw);
    g.attachShader(prog, fsrc ? compile(g.FRAGMENT_SHADER, fsrc, 'pixel shader with its sampler reads adapted, its alpha tested or its colours flat') : psObj.sh);
    // attributes by semantic: prism_a_<usage><index>, matched to the vertex elements at each draw
    const attrs = [...vsrc.matchAll(/^in vec4 prism_a_([a-z]+?)(\d+);$/gm)].map((m, loc) => ({ loc, usage: m[1], index: +m[2] }));
    for (const a of attrs) g.bindAttribLocation(prog, a.loc, `prism_a_${a.usage}${a.index}`);
    g.linkProgram(prog);
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) fail(`link: ${g.getProgramInfoLog(prog)}`);
    const u = (n) => g.getUniformLocation(prog, n);
    p = { prog, attrs, flat, aref: at ? u('prism_aref') : null, clip: u('prism_clip'), tf: psObj.ffp ? u('prism_ff_tfactor') : null, fc: psObj.ffp ? u('prism_ff_const') : null, fb: u('prism_ff_bump'), fl: u('prism_ff_lum'), c: constantsOf(prog, 'prism_c', fsrc ?? psObj.glsl, psF), vc: constantsOf(prog, 'prism_vc', vsrc, vsF), i: u('prism_i'), vi: u('prism_vi'), b: u('prism_b'), vb: u('prism_vb'), posFix: u('prism_posFix'), vp: u('u_vp'), zr: u('u_zr'), fogP: u('prism_fog_p'), pts: u('prism_pts'), ptsc: u('prism_ptsc'), fogC: u('prism_fog_c'),
      ff: vsObj?.ffp ? { world: u('prism_ff_world'), worlds: u('prism_ff_worlds'), view: u('prism_ff_view'), proj: u('prism_ff_proj'), mat: u('prism_ff_mat'), ambient: u('prism_ff_ambient'), light: u('prism_ff_light'), tm: u('prism_ff_tm') } : null,
      s: [...psObj.samplers.map((sm) => [sm.index, u(`prism_s${sm.index}`)]), ...(vsObj ? vsObj.samplers.map((sm) => [16 + sm.index, u(`prism_vs${sm.index}`)]) : [])],
      dims: new Map([...psObj.samplers.map((sm) => [sm.index, sm.dim]), ...(vsObj ? vsObj.samplers.map((sm) => [16 + sm.index, sm.dim]) : [])]), bc: [...psA.map((x) => [x.slot, u(`prism_bcs${x.index}`)]), ...vsA.map((x) => [x.slot, u(`prism_bcvs${x.index}`)])].filter(([, l]) => l) };
    programs.set(key, p);
    return p;
  }
  // ---- the fixed function ----
  // Its vertex stage (D3D9's "Mathematics of Lighting"), generated per combination of what changes the code:
  // the vertex's elements, lighting on or off, which lights of which types, the material's sources. Lighting is
  // done in camera space, as D3D9 does it: D3D's row vectors, so v * World * View * Projection.
  const ffCache = new Map();
  /*
   * Fog, as D3D9's fixed function has it. FOGTABLEMODE (EXP, EXP2, LINEAR) is PIXEL fog, from the pixel's depth: the
   * eye-space w under a perspective projection (_34 non-zero), the device z otherwise and for pretransformed
   * vertices. Else FOGVERTEXMODE is VERTEX fog, its factor made per vertex from the camera-space z -- or the
   * distance, with RANGEFOGENABLE -- and interpolated. Else, and for pretransformed vertices, the factor is the
   * specular colour's alpha the application wrote. The colour then goes towards FOGCOLOR by 1 - factor, after the
   * specular is added. FOGSTART, FOGEND and FOGDENSITY are floats in the DWORD's bits.
   */
  const fbits = (v) => new Float32Array(new Uint32Array([v >>> 0]).buffer)[0];
  function fogInfo(pre) {
    if (!rs.get(RS.FOGENABLE)) return null;
    const table = rs.get(RS.FOGTABLEMODE) ?? 0, vtx = rs.get(RS.FOGVERTEXMODE) ?? 0;
    if (table) return { kind: 'table', mode: table, w: !pre && transform(3)[11] !== 0 };
    if (vtx && !pre) return { kind: 'vertex', mode: vtx, range: !!rs.get(RS.RANGEFOGENABLE) };
    return { kind: 'specular' };
  }
  const fogSig = (fi) => (fi ? `${fi.kind}${fi.mode ?? ''}${fi.w ? 'w' : ''}${fi.range ? 'r' : ''}` : '');
  // the factor for a depth d, by the mode: LINEAR (end - d) / (end - start) --
  // when they are equal, fully fogged per vertex, a step at that depth per pixel (fog_test, fog_special_test) --, EXP e^(-density d), EXP2 e^(-(density d)^2)
  const fogFormula = (mode, d, table = true) => (mode === 3 ? `(prism_fog_p.y == prism_fog_p.x ? ${table ? `(${d} < prism_fog_p.x ? 1.0 : 0.0)` : '0.0'} : clamp((prism_fog_p.y - ${d}) / (prism_fog_p.y - prism_fog_p.x), 0.0, 1.0))`
    : mode === 1 ? `clamp(exp(-prism_fog_p.z * ${d}), 0.0, 1.0)` : mode === 2 ? `clamp(exp(-(prism_fog_p.z * ${d}) * (prism_fog_p.z * ${d})), 0.0, 1.0)`
    : fail(`D3DFOGMODE ${mode}`));
  function texcoordBody(tcs, normal) {
    const out = [];
    if (tcs.some((t) => t.gen)) {
      out.push('  mat4 tcwv = prism_ff_view * prism_ff_world;', '  vec3 tcP = (tcwv * vec4(prism_a_position0.xyz, 1.0)).xyz;',
        `  vec3 tcN = ${normal ? 'prism_normal(tcwv) * prism_a_normal0.xyz' : 'vec3(0.0)'};${normal && rs.get(RS.NORMALIZENORMALS) ? ' tcN = normalize(tcN);' : ''}`);
    }
    const DEF = { 1: (a) => `vec4(${a}.x, 1.0, 0.0, 0.0)`, 2: (a) => `vec4(${a}.xy, 1.0, 0.0)`, 3: (a) => `vec4(${a}.xyz, 1.0)`, 4: (a) => a };
    const GEN = { 1: 'vec4(tcN, 1.0)', 2: 'vec4(tcP, 1.0)', 3: `vec4(reflect(${rs.get(RS.LOCALVIEWER) ? 'normalize(tcP)' : 'vec3(0.0, 0.0, 1.0)'}, tcN), 1.0)` };
    for (const { k, src, gen, flags, n } of tcs) {
      const vin = gen ? GEN[gen] : DEF[n](`prism_a_texcoord${src}`);
      const count = flags & 0xff, proj = !!(flags & TTFF_PROJECTED), xf = flags !== 0 && flags !== 1;
      const eff = count >= 1 && count <= 4 ? count : n;
      const t = xf ? `(prism_ff_tm[${k}] * ${vin})` : vin;
      const w = proj && eff >= 2 ? `${t}.${'xyzw'[eff - 1]}` : '1.0';
      // Untransformed, a set of fewer than three components reaches the pixel stage with z = 0, as wined3d's
      // glTexCoord2f gives it: the (s, t, 1, 0) rule is the matrix's input only (ps_1_4's texcrd reads t0.z, cnd_test).
      const z = xf ? (eff < 3 ? '0.0' : `${t}.z`) : gen || n >= 3 ? `${t}.z` : '0.0';
      out.push(`  prism_t${k} = vec4(${t}.xy, ${z}, ${w});`);
    }
    return out;
  }
  function ffVertex(L) {
    const has = (u, i = 0) => L.E.some((e) => e.usage === u && e.index === i);
    const fog = fogInfo(false);
    const lit = !!rs.get(RS.LIGHTING);
    const on = lit ? [...lightOn].sort((a, b) => a - b).slice(0, 8).map((i) => lights.get(i)) : [];
    const cv = rs.get(RS.COLORVERTEX);
    // a material colour taken from the vertex: D3DMCS_COLOR1 or COLOR2, when the vertex has that colour
    const src = (r, fallback) => { const m = rs.get(r); return cv && m === 1 && has('color', 0) ? 'prism_a_color0' : cv && m === 2 && has('color', 1) ? 'prism_a_color1' : fallback; };
    /*
     * Texture coordinates, per stage k (D3D9's "Texture Coordinate Processing"). The source is the vertex's set
     * TEXCOORDINDEX & 0xffff, or one generated (its high word: the camera-space normal, position or reflection
     * vector); a set of fewer than four components gets 1 in the one after its last and 0 beyond -- (s, 1, 0, 0),
     * (s, t, 1, 0), (s, t, r, 1) -- not GL's (.., 0, 1). TEXTURETRANSFORMFLAGS other than DISABLE and COUNT1 multiply
     * it by D3DTS_TEXTURE0 + k (a row vector); COUNTn keeps n components, and a count outside 1..4 means the
     * source's own. PROJECTED moves the last kept component into w, which the pixel stage divides by. Wine's
     * projected_textures_test and texture_transform_flags_test hold each of these.
     */
    const tcs = [], tcSig = [];
    for (let k = 0; k < 8; k++) {
      const tci = tss[k].get(TSS.TEXCOORDINDEX) ?? k, flags = tss[k].get(TSS.TEXTURETRANSFORMFLAGS) ?? 0, src = tci & 0xffff, gen = tci >>> 16;
      const e = L.E.find((x) => x.usage === 'texcoord' && x.index === src);
      if (!gen && !e) continue;
      if (gen > 3) fail(`texture stage ${k}: D3DTSS_TCI ${gen} (SPHEREMAP) is not supported yet`);
      tcs.push({ k, src, gen, flags, n: gen ? 3 : e.size });
      tcSig.push(`${k}:${src},${gen},${flags},${gen ? 3 : e.size}`);
    }
    /*
     * Vertex blending (D3DRS_VERTEXBLEND): n weights blend n + 1 world matrices, D3DTS_WORLDMATRIX(0..n), the last
     * weighted 1 - the others' sum; 0WEIGHTS (256) is world 0 alone. One blended matrix W stands for the world
     * matrix, positions and normals alike (D3D blends each transformed normal; equal for rigid matrices).
     */
    const vb = rs.get(RS.VERTEXBLEND) ?? 0, nb = vb === 256 ? 0 : vb >= 1 && vb <= 3 ? vb : -1;
    if (vb && nb < 0) fail(`D3DRS_VERTEXBLEND ${vb} (tweening) is not supported yet`);
    if (rs.get(RS.INDEXEDVERTEXBLENDENABLE)) fail('D3DRS_INDEXEDVERTEXBLENDENABLE is not supported yet');
    const bw = nb > 0 && has('blendweight');
    const sig = `vb${vb}|${L.E.map((e) => e.usage + e.index).join(',')}|${lit ? on.map((l) => l.type).join('') : 'unlit'}|${[RS.SPECULARENABLE, RS.LOCALVIEWER, RS.NORMALIZENORMALS].map((r) => rs.get(r) ? 1 : 0).join('')}|${lit ? [RS.DIFFUSEMATERIALSOURCE, RS.SPECULARMATERIALSOURCE, RS.AMBIENTMATERIALSOURCE, RS.EMISSIVEMATERIALSOURCE].map((r) => src(r, '-')).join(',') : ''}|f${fogSig(fog)}|t${tcSig.join(';')}${tcs.some((t) => t.gen) ? `|g${rs.get(RS.NORMALIZENORMALS) ? 1 : 0}${rs.get(RS.LOCALVIEWER) ? 1 : 0}` : ''}`;
    let o = ffCache.get(`v${sig}`);
    if (o) return o;
    const ins = ['position0', ...(bw ? ['blendweight0'] : []), ...(has('normal') ? ['normal0'] : []), ...(has('psize') ? ['psize0'] : []), 'color0', 'color1', ...[...new Set(tcs.filter((t) => !t.gen).map((t) => t.src))].map((i) => `texcoord${i}`)];
    const outs = [{ semantic: 'COLOR', index: 0, name: 'prism_col0' }, { semantic: 'COLOR', index: 1, name: 'prism_col1' }, ...tcs.map(({ k }) => ({ semantic: 'TEXCOORD', index: k, name: `prism_t${k}` })),
      ...(fog && !(fog.kind === 'table' && !fog.w) ? [{ semantic: 'FOG', index: 0, name: 'prism_fog' }] : [])];
    const body = [];
    if (lit) {
      const Md = src(RS.DIFFUSEMATERIALSOURCE, 'prism_ff_mat[0]'), Ma = src(RS.AMBIENTMATERIALSOURCE, 'prism_ff_mat[1]'),
        Ms = src(RS.SPECULARMATERIALSOURCE, 'prism_ff_mat[2]'), Me = src(RS.EMISSIVEMATERIALSOURCE, 'prism_ff_mat[3]');
      body.push('  mat4 wv = prism_ff_view * prism_ff_world;', '  vec3 P = (wv * vec4(prism_a_position0.xyz, 1.0)).xyz;',
        `  vec3 N = ${has('normal') ? 'prism_normal(wv) * prism_a_normal0.xyz' : 'vec3(0.0)'};${rs.get(RS.NORMALIZENORMALS) && has('normal') ? ' N = normalize(N);' : ''}`,
        '  vec3 dif = vec3(0.0), spe = vec3(0.0), amb = prism_ff_ambient.rgb;', '  vec3 L; float att, spot;');
      on.forEach((l, i) => {
        const b = i * 8, at = (k) => `prism_ff_light[${b + k}]`;
        body.push('  {');
        if (l.type === 3) body.push(`    L = normalize(-(mat3(prism_ff_view) * ${at(5)}.xyz)); att = 1.0; spot = 1.0;`);
        else {
          body.push(`    vec3 lv = (prism_ff_view * vec4(${at(4)}.xyz, 1.0)).xyz - P; float d = length(lv); L = lv / d;`,
            `    att = d > ${at(0)}.y ? 0.0 : 1.0 / (${at(6)}.x + ${at(6)}.y * d + ${at(6)}.z * d * d);`);
          // a spot: full inside theta/2, none outside phi/2, and between them ((rho - cos phi/2) / (cos theta/2 - cos phi/2))^falloff
          if (l.type === 2) body.push(`    float rho = dot(normalize(mat3(prism_ff_view) * ${at(5)}.xyz), -L);`,
            `    spot = rho > ${at(7)}.x ? 1.0 : rho <= ${at(7)}.y ? 0.0 : pow((rho - ${at(7)}.y) / (${at(7)}.x - ${at(7)}.y), ${at(0)}.z);`);
          else body.push('    spot = 1.0;');
        }
        // a normal left long by a world that shrinks (D3DRS_NORMALIZENORMALS off) lights no more than a full one
        body.push(`    float nl = dot(N, L);`, `    amb += ${at(3)}.rgb * att * spot;`, `    dif += ${at(1)}.rgb * clamp(nl, 0.0, 1.0) * att * spot;`);
        if (rs.get(RS.SPECULARENABLE)) {
          // the viewer: towards the camera, at the origin, or at infinity behind it (-z: the camera looks down +z), as Wine and DXVK both have it
          body.push(`    vec3 H = normalize(L + ${rs.get(RS.LOCALVIEWER) ? 'normalize(-P)' : 'vec3(0.0, 0.0, -1.0)'});`,
            `    if (nl > 0.0) spe += ${at(2)}.rgb * pow(max(dot(N, H), 0.0), prism_ff_mat[4].x) * att * spot;`);
        }
        body.push('  }');
      });
      body.push(`  prism_col0 = vec4(clamp(${Me}.rgb + ${Ma}.rgb * amb + ${Md}.rgb * dif, 0.0, 1.0), ${Md}.a);`,
        `  prism_col1 = vec4(clamp(${Ms}.rgb * spe, 0.0, 1.0), 0.0);`);
    } else body.push('  prism_col0 = prism_a_color0;', '  prism_col1 = prism_a_color1;');
    if (fog?.kind === 'vertex') {
      body.push('  vec3 E = (prism_ff_view * (prism_ff_world * vec4(prism_a_position0.xyz, 1.0))).xyz;',
        `  prism_fog = vec4(${fogFormula(fog.mode, fog.range ? 'length(E)' : 'abs(E.z)', false)});`);
    } else if (fog?.kind === 'table' && fog.w) body.push('  prism_fog = vec4(p.w);');
    else if (fog?.kind === 'specular') body.push('  prism_fog = vec4(prism_col1.a);');
    const wts = ['x', 'y', 'z'].slice(0, nb).map((c) => (bw ? `prism_a_blendweight0.${c}` : '0.0'));
    const blendW = vb ? [`  mat4 W = ${[...wts.map((w, k) => `${w} * prism_ff_worlds[${k}]`), `${nb ? `(1.0 - (${wts.join(' + ')}))` : '1.0'} * prism_ff_worlds[${nb}]`].join(' + ')};`]
      : ['  mat4 W = prism_ff_world;'];
    const glsl = ['#version 300 es', 'precision highp float;', ...ins.map((n) => `in vec4 prism_a_${n};`),
      'uniform mat4 prism_ff_world, prism_ff_view, prism_ff_proj;', ...(vb ? ['uniform mat4 prism_ff_worlds[4];'] : []), ...(tcs.some((t) => t.flags > 1) ? ['uniform mat4 prism_ff_tm[8];'] : []), 'uniform vec4 prism_posFix;', 'uniform vec4 prism_ff_mat[5];', ...(fog?.kind === 'vertex' ? ['uniform vec4 prism_fog_p;'] : []), 'uniform vec4 prism_ff_ambient;',
      ...(on.length ? [`uniform vec4 prism_ff_light[${on.length * 8}];`] : []), ...outs.map((x) => `out vec4 ${x.name};`),
      // normals go by the inverse transpose of the whole world-view matrix, or by the matrix itself when it has none
      // (lighting_test's non-affine and singular worlds)
      ...(has('normal') ? ['mat3 prism_normal(mat4 m) { return determinant(m) == 0.0 ? mat3(m) : mat3(transpose(inverse(m))); }'] : []),
      'void main() {', ...blendW, '  vec4 p = prism_ff_proj * (prism_ff_view * (W * vec4(prism_a_position0.xyz, 1.0)));',
      '  gl_Position = vec4(p.xy * prism_posFix.xy + prism_posFix.zw * p.w, p.z * 2.0 - p.w, p.w);',
      ...[...body, ...texcoordBody(tcs, has('normal'))].map((line) => line.replace(/prism_ff_world\b/g, 'W')), '}', ''].join('\n');
    o = { kind: 'vertex', ffp: true, glsl, samplers: [], outputs: outs, inputs: [] };
    ffCache.set(`v${sig}`, o);
    return o;
  }
  // Its pixel stage: the texture stages' cascade, stage k combining its two arguments by its colour and alpha
  // operations into CURRENT, up to the first stage whose COLOROP is DISABLE; the specular colour added after, when
  // enabled. CURRENT starts as the diffuse colour. Where no texture is bound, an operation that reads TEXTURE becomes
  // SELECTARG1 CURRENT, as Wine's wined3d does it (is_invalid_op): the default stage 0 then passes the diffuse colour
  // through, and so does GameMaker 8's MODULATE TEXTURE DIFFUSE for its untextured shapes. ALPHAOP DISABLE on an
  // enabled stage keeps CURRENT's alpha. Anything else is refused by name.
  const FF_OP = {
    2: (a) => a, 3: (a, b) => b, 4: (a, b) => `${a} * ${b}`, 5: (a, b) => `min(2.0 * ${a} * ${b}, 1.0)`, 6: (a, b) => `min(4.0 * ${a} * ${b}, 1.0)`,
    7: (a, b) => `min(${a} + ${b}, 1.0)`, 8: (a, b) => `clamp(${a} + ${b} - 0.5, 0.0, 1.0)`, 9: (a, b) => `clamp(2.0 * (${a} + ${b} - 0.5), 0.0, 1.0)`,
    10: (a, b) => `max(${a} - ${b}, 0.0)`, 11: (a, b) => `min(${a} + ${b} - ${a} * ${b}, 1.0)`,
  };
  // BLENDDIFFUSEALPHA, BLENDTEXTUREALPHA, BLENDFACTORALPHA, BLENDCURRENTALPHA: arg1 * alpha + arg2 * (1 - alpha)
  const FF_BLEND = { 12: 'prism_col0.a', 13: 'tex.a', 14: 'prism_ff_tfactor.a', 16: 'cur.a' };
  /*
   * The other operations, as wined3d's fixed-function GLSL writes them (a1, a2, a0: the arguments in the channel's
   * swizzle; a1a: argument 1's alpha; T: the channel's type; v1, v2: the arguments' rgb for DOTPRODUCT3):
   * BLENDTEXTUREALPHAPM a1 + a2 (1 - texture alpha); PREMODULATE a1 (wined3d's FIXME too); MODULATEALPHA_ADDCOLOR
   * a1 + a1a a2; MODULATECOLOR_ADDALPHA a1 a2 + a1a; MODULATEINVALPHA_ADDCOLOR (1 - a1a) a2 + a1; MODULATEINVCOLOR_
   * ADDALPHA (1 - a1) a2 + a1a; DOTPRODUCT3 4 (v1 - 0.5).(v2 - 0.5) in every channel; MULTIPLYADD a0 + a1 a2;
   * LERP a0 a1 + (1 - a0) a2.
   */
  const sat = (x) => `clamp(${x}, 0.0, 1.0)`;
  const FF_OP3 = {
    15: (a1, a2) => sat(`${a1} + ${a2} * (1.0 - tex.a)`), 17: (a1) => a1,
    18: (a1, a2, a0, a1a) => sat(`${a1} + ${a1a} * ${a2}`), 19: (a1, a2, a0, a1a) => sat(`${a1} * ${a2} + ${a1a}`),
    20: (a1, a2, a0, a1a) => sat(`(1.0 - ${a1a}) * ${a2} + ${a1}`), 21: (a1, a2, a0, a1a) => sat(`(1.0 - ${a1}) * ${a2} + ${a1a}`),
    24: (a1, a2, a0, a1a, T, v1, v2) => `${T}(${sat(`4.0 * dot(${v1} - 0.5, ${v2} - 0.5)`)})`,
    25: (a1, a2, a0) => sat(`${a0} + ${a1} * ${a2}`), 26: (a1, a2, a0) => `mix(${a2}, ${a1}, ${a0})`,
  };
  const FF_SAMPLER = { '2D': ['sampler2D', 'xy'], Cube: ['samplerCube', 'xyz'], '3D': ['sampler3D', 'xyz'] };
  function ffPixel(pre) {
    const spec = !!rs.get(RS.SPECULARENABLE), stages = [], fog = fogInfo(pre);
    for (let k = 0; k < 8; k++) {
      const t = tss[k], cop = t.get(TSS.COLOROP);
      if (cop === 1) break;
      const aop = t.get(TSS.ALPHAOP), args = [TSS.COLORARG1, TSS.COLORARG2, TSS.ALPHAARG1, TSS.ALPHAARG2, TSS.COLORARG0, TSS.ALPHAARG0].map((s) => t.get(s) ?? 1);
      const bump = cop === 22 || cop === 23;
      for (const op of bump ? [] : [cop, aop]) if (op !== 1 && !FF_OP[op] && !FF_BLEND[op] && !FF_OP3[op]) fail(`texture stage ${k} without a pixel shader: D3DTOP ${op} is not supported yet`);
      for (const a of args) if ((a & 15) > 6 || (a & ~0x3f)) fail(`texture stage ${k} without a pixel shader: D3DTA ${a} is not supported`);
      const res = t.get(TSS.RESULTARG) ?? 1;
      if (res !== 1 && res !== 5) fail(`texture stage ${k} without a pixel shader: D3DTSS_RESULTARG ${res} is not supported`);
      const h = textures[k], isTex = (a) => (a & 15) === 2;
      const invalid = (op, a1, a2) => !h && op !== 1 && ((isTex(a1) && op !== 3) || (isTex(a2) && op !== 2));
      let [c1, c2, a1, a2, c0, a0] = args, co = cop, ao = aop;
      if (invalid(co, c1, c2)) { co = 2; c1 = 1; }
      if (invalid(ao, a1, a2)) { ao = 2; a1 = 1; }
      const used = [c1, c2, a1, a2, ...(FF_OP3[co] ? [c0] : []), ...(FF_OP3[ao] ? [a0] : [])];
      const reads = bump || [13, 15].includes(co) || [13, 15].includes(ao) || used.some(isTex);
      stages.push({ k, cop: co, aop: ao, args: [c1, c2, a1, a2, c0, a0], res, tex: reads && h ? objects.get(h).dim : null, proj: !!(t.get(TSS.TEXTURETRANSFORMFLAGS) & TTFF_PROJECTED) });
    }
    const sig = `p${spec ? 's' : ''}|f${fogSig(fog)}|${stages.map((s) => `${s.cop},${s.aop},${s.args.join(',')},${s.res},${s.tex ?? '-'}${s.proj ? 'p' : ''}`).join('|')}`;
    let o = ffCache.get(sig);
    if (o) return o;
    const texd = stages.filter((s) => s.tex), col1 = spec || stages.some((s) => s.args.some((a) => (a & 15) === 4));
    const inputs = [{ semantic: 'COLOR', index: 0, name: 'prism_col0' }, ...(col1 ? [{ semantic: 'COLOR', index: 1, name: 'prism_col1' }] : []),
      ...texd.map((s) => ({ semantic: 'TEXCOORD', index: s.k, name: `prism_t${s.k}` })),
      ...(fog && !(fog.kind === 'table' && !fog.w) ? [{ semantic: 'FOG', index: 0, name: 'prism_fog' }] : [])];
    // an argument: its source, then COMPLEMENT (1 - x), then ALPHAREPLICATE (its alpha in every channel)
    // TEMP (5) and CONSTANT (6, the stage's D3DTSS_CONSTANT) as well
    const arg = (a, ch, k) => {
      let x = ['prism_col0', 'cur', 'tex', 'prism_ff_tfactor', 'prism_col1', 'temp', `prism_ff_const[${k}]`][a & 15];
      if (a & 0x10) x = `(1.0 - ${x})`;
      return `${x}.${a & 0x20 ? (ch === 'a' ? 'a' : 'aaa') : ch}`;
    };
    const combine = (op, ch, [r1, r2, r0], k) => {
      const A = (r) => arg(r, ch, k);
      if (FF_BLEND[op]) return `mix(${A(r2)}, ${A(r1)}, ${FF_BLEND[op]})`;
      if (FF_OP3[op]) return FF_OP3[op](A(r1), A(r2), A(r0), arg(r1, 'a', k), ch === 'a' ? 'float' : 'vec3', arg(r1, 'rgb', k), arg(r2, 'rgb', k));
      return FF_OP[op](A(r1), A(r2));
    };
    /*
     * BUMPENVMAP(LUMINANCE), D3D9's bump mapping formulas: the stage's texel (du, dv, L) moves the next stage's
     * coordinates by its matrix -- u + M00 du + M10 dv, v + M01 du + M11 dv -- and, with LUMINANCE, scales the next
     * stage's texel by clamp(L LSCALE + LOFFSET). The bump stage itself writes nothing: its alpha operation and its
     * RESULTARG are ignored, CURRENT and TEMP pass through (Windows in test_texture_blending).
     */
    const body = ['  vec4 cur = prism_col0, tex, temp = vec4(0.0), bump = vec4(0.0);'];
    for (const [i, s] of stages.entries()) {
      const [c1, c2, a1, a2, c0, a0] = s.args, dst = s.res === 5 ? 'temp' : 'cur', prev = stages[i - 1];
      if (s.cop === 22 || s.cop === 23) {
        body.push(`  tex = ${s.tex ? `texture(prism_s${s.k}, prism_t${s.k}.${FF_SAMPLER[s.tex][1]})` : 'vec4(0.0)'};`, '  bump = tex;');
        continue;
      }
      if (prev && (prev.cop === 22 || prev.cop === 23) && s.tex === '2D') {
        const m = `prism_ff_bump[${prev.k}]`;
        body.push(`  tex = texture(prism_s${s.k}, prism_t${s.k}.xy + vec2(${m}.x * bump.x + ${m}.z * bump.y, ${m}.y * bump.x + ${m}.w * bump.y));`,
          ...(prev.cop === 23 ? [`  tex.rgb *= clamp(bump.z * prism_ff_lum[${prev.k}].x + prism_ff_lum[${prev.k}].y, 0.0, 1.0);`] : []),
          `  ${dst} = vec4(${combine(s.cop, 'rgb', [c1, c2, c0], s.k)}, ${s.cop === 24 ? combine(24, 'a', [c1, c2, c0], s.k) : s.aop === 1 ? `${dst}.a` : combine(s.aop, 'a', [a1, a2, a0], s.k)});`);
        continue;
      }
      // DOTPRODUCT3 as the colour operation fills alpha too, whatever the alpha operation
      const alpha = s.cop === 24 ? combine(24, 'a', [c1, c2, c0], s.k) : s.aop === 1 ? `${dst}.a` : combine(s.aop, 'a', [a1, a2, a0], s.k);
      body.push(`  tex = ${s.tex ? `texture(prism_s${s.k}, prism_t${s.k}.${FF_SAMPLER[s.tex][1]}${s.proj ? ` / prism_t${s.k}.w` : ''})` : 'vec4(1.0)'};`,
        `  ${dst} = vec4(${combine(s.cop, 'rgb', [c1, c2, c0], s.k)}, ${alpha});`);
    }
    const glsl = ['#version 300 es', 'precision highp float;', ...inputs.map((i) => `in vec4 ${i.name};`),
      ...texd.map((s) => `uniform highp ${FF_SAMPLER[s.tex][0]} prism_s${s.k};`), 'uniform vec4 prism_ff_tfactor;', 'uniform vec4 prism_ff_const[8], prism_ff_bump[8], prism_ff_lum[8];', ...(fog ? ['uniform vec4 prism_fog_p, prism_fog_c;'] : []),
      'layout(location = 0) out vec4 prism_o0;', 'void main() {', ...body,
      ...(spec ? ['  cur.rgb = min(cur.rgb + prism_col1.rgb, 1.0);'] : []),
      ...(fog ? [`  float f = ${fog.kind === 'table' ? fogFormula(fog.mode, fog.w ? 'prism_fog.x' : 'gl_FragCoord.z') : 'clamp(prism_fog.x, 0.0, 1.0)'};`,
        '  cur.rgb = mix(prism_fog_c.rgb, cur.rgb, f);'] : []),
      '  prism_o0 = cur;', '}', ''].join('\n');
    o = { kind: 'pixel', ffp: true, sh: compile(g.FRAGMENT_SHADER, glsl, 'the fixed function\'s pixel stage'), glsl, inputs,
      samplers: texd.map((s) => ({ name: `texture${s.k}`, index: s.k, dim: s.tex })), outputs: [{ semantic: 'COLOR', index: 0 }] };
    ffCache.set(sig, o);
    return o;
  }
  function ffUniforms(p, vsObj) {
    g.uniformMatrix4fv(p.ff.world, false, transform(256)); g.uniformMatrix4fv(p.ff.view, false, transform(2)); g.uniformMatrix4fv(p.ff.proj, false, transform(3));
    if (p.ff.worlds) { const m = new Float32Array(64); for (let k = 0; k < 4; k++) m.set(transform(256 + k), 16 * k); g.uniformMatrix4fv(p.ff.worlds, false, m); }
    if (p.ff.tm) { const m = new Float32Array(128); for (let k = 0; k < 8; k++) m.set(transform(16 + k), k * 16); g.uniformMatrix4fv(p.ff.tm, false, m); }
    if (p.ff.mat) g.uniform4fv(p.ff.mat, [...material.diffuse, ...material.ambient, ...material.specular, ...material.emissive, material.power, 0, 0, 0]);
    if (p.ff.ambient) { const a = rs.get(RS.AMBIENT) >>> 0; g.uniform4f(p.ff.ambient, ((a >> 16) & 255) / 255, ((a >> 8) & 255) / 255, (a & 255) / 255, (a >>> 24) / 255); }
    // the lights enabled now, in the order the shader was made for: its cache key holds their types, not their
    // values or indices, and SetLight replaces a light's values (test_specular_lighting's ranges)
    const lit = [...lightOn].sort((a, b) => a - b).slice(0, 8).map((i) => lights.get(i));
    if (p.ff.light && lit.length) {
      const v = new Float32Array(lit.length * 32);
      lit.forEach((l, i) => v.set([l.type, l.range ?? 0, l.falloff ?? 0, 0, ...l.diffuse, ...l.specular, ...l.ambient, ...l.position, 1, ...l.direction, 0,
        ...l.attenuation, 0, Math.cos((l.theta ?? 0) / 2), Math.cos((l.phi ?? 0) / 2), 0, 0], i * 32));
      g.uniform4fv(p.ff.light, v);
    }
  }
  const shaderIds = new WeakMap(); let shaderSeq = 0;
  const objectsKey = (o) => { if (!shaderIds.has(o)) shaderIds.set(o, ++shaderSeq); return shaderIds.get(o); };

  // ---- draw state onto GL ----
  const CMP = (v) => 0x200 + (v - 1);
  const BLEND = { 1: 'ZERO', 2: 'ONE', 3: 'SRC_COLOR', 4: 'ONE_MINUS_SRC_COLOR', 5: 'SRC_ALPHA', 6: 'ONE_MINUS_SRC_ALPHA', 7: 'DST_ALPHA', 8: 'ONE_MINUS_DST_ALPHA',
    9: 'DST_COLOR', 10: 'ONE_MINUS_DST_COLOR', 11: 'SRC_ALPHA_SATURATE', 14: 'CONSTANT_COLOR', 15: 'ONE_MINUS_CONSTANT_COLOR' };
  const BLENDOP = { 1: 'FUNC_ADD', 2: 'FUNC_SUBTRACT', 3: 'FUNC_REVERSE_SUBTRACT', 4: 'MIN', 5: 'MAX' };
  // a target without alpha has 1 there, whatever the shaders left in the texture that stands for it (test_blend)
  const blend = (v) => g[(rt[0] && objects.get(rt[0]).format === 22 && NOALPHA[v]) || (BLEND[v] ?? fail(`blend factor ${v}`))];
  const NOALPHA = { 7: 'ONE', 8: 'ZERO', 11: 'ZERO' };
  // D3DSTENCILOP: KEEP ZERO REPLACE INCRSAT DECRSAT INVERT INCR DECR
  const STENCILOP = { 1: 'KEEP', 2: 'ZERO', 3: 'REPLACE', 4: 'INCR', 5: 'DECR', 6: 'INVERT', 7: 'INCR_WRAP', 8: 'DECR_WRAP' };
  const stencilOp = (v) => g[STENCILOP[v] ?? fail(`stencil operation ${v}`)];
  const ADDRESS = { 1: 'REPEAT', 2: 'MIRRORED_REPEAT', 3: 'CLAMP_TO_EDGE', 4: 'CLAMP_TO_EDGE', 5: 'CLAMP_TO_EDGE' };   // BORDER, MIRRORONCE: see adapt
  const samplerObjs = [];
  // The viewport's depth range as D3D9 uses it: an empty or inverted one (MaxZ <= MinZ -- a D3DVIEWPORT9 that leaves
  // both 0) is [MinZ, MinZ + 0.001], which Wine's test_viewport expects of Windows. WebGL refuses near > far besides.
  const unit = (z) => Math.min(1, Math.max(0, z));
  const zRange = () => { const lo = unit(viewport.minZ), hi = unit(viewport.maxZ); return [lo, hi > lo ? hi : lo + 0.001]; };
  function applyState() {
    bindTarget(framebuffer());
    g.viewport(viewport.x, viewport.y, viewport.width, viewport.height);
    g.depthRange(...zRange());
    if (rs.get(RS.SCISSORTESTENABLE)) { g.enable(g.SCISSOR_TEST); g.scissor(scissor[0], scissor[1], scissor[2] - scissor[0], scissor[3] - scissor[1]); } else g.disable(g.SCISSOR_TEST);
    const z = rs.get(RS.ZENABLE) && depthSurface;
    if (z) { g.enable(g.DEPTH_TEST); g.depthFunc(CMP(rs.get(RS.ZFUNC))); } else g.disable(g.DEPTH_TEST);
    g.depthMask(!!(z && rs.get(RS.ZWRITEENABLE)));
    // D3D's front faces are clockwise on screen; with D3D's rows kept, GL sees them counter-clockwise
    const cull = rs.get(RS.CULLMODE);
    if (cull === 1) g.disable(g.CULL_FACE); else { g.enable(g.CULL_FACE); g.frontFace(g.CCW); g.cullFace(cull === 3 ? g.BACK : g.FRONT); }
    if (rs.get(RS.ALPHABLENDENABLE)) {
      g.enable(g.BLEND);
      const sep = rs.get(RS.SEPARATEALPHABLENDENABLE);
      g.blendFuncSeparate(blend(rs.get(RS.SRCBLEND)), blend(rs.get(RS.DESTBLEND)), blend(sep ? rs.get(RS.SRCBLENDALPHA) : rs.get(RS.SRCBLEND)), blend(sep ? rs.get(RS.DESTBLENDALPHA) : rs.get(RS.DESTBLEND)));
      g.blendEquationSeparate(g[BLENDOP[rs.get(RS.BLENDOP)]], g[BLENDOP[sep ? rs.get(RS.BLENDOPALPHA) : rs.get(RS.BLENDOP)]]);
      const bf = rs.get(RS.BLENDFACTOR) >>> 0;
      g.blendColor(((bf >> 16) & 255) / 255, ((bf >> 8) & 255) / 255, (bf & 255) / 255, (bf >>> 24) / 255);
    } else g.disable(g.BLEND);
    const cw = rs.get(RS.COLORWRITEENABLE);
    g.colorMask(!!(cw & 1), !!(cw & 2), !!(cw & 4), !!(cw & 8));
    // The stencil, one-sided or two (D3DRS_TWOSIDEDSTENCILMODE: the CCW_ states for counter-clockwise triangles).
    // D3D's clockwise front faces are GL's front faces here (the rows kept, see the cull above), so D3D's CCW set is
    // GL's BACK. Its buffer is the depth surface's D24S8.
    if (rs.get(RS.STENCILENABLE) && depthSurface) {
      g.enable(g.STENCIL_TEST);
      const ref = rs.get(RS.STENCILREF) & 255, mask = rs.get(RS.STENCILMASK) & 255;
      const two = !!rs.get(RS.TWOSIDEDSTENCILMODE);
      const side = (face, fn, sf, zf, pass) => {
        g.stencilFuncSeparate(face, CMP(rs.get(fn)), ref, mask);
        g.stencilOpSeparate(face, stencilOp(rs.get(sf)), stencilOp(rs.get(zf)), stencilOp(rs.get(pass)));
      };
      side(two ? g.FRONT : g.FRONT_AND_BACK, RS.STENCILFUNC, RS.STENCILFAIL, RS.STENCILZFAIL, RS.STENCILPASS);
      if (two) side(g.BACK, RS.CCW_STENCILFUNC, RS.CCW_STENCILFAIL, RS.CCW_STENCILZFAIL, RS.CCW_STENCILPASS);
      g.stencilMask(rs.get(RS.STENCILWRITEMASK) & 255);
    } else g.disable(g.STENCIL_TEST);
    if (rs.get(RS.FILLMODE) !== 3) fail(`D3DRS_FILLMODE ${rs.get(RS.FILLMODE)}`);
  }
  function bindSamplers(p) {
    for (const [unit, loc] of p.s) {
      g.activeTexture(g.TEXTURE0 + unit);
      const t = textures[unit] ? get(textures[unit], 'texture') : null;
      // the shader's sampler type and the texture's kind must agree, or GL reads black where D3D reads the texture
      const want = p.dims.get(unit) ?? '2D';
      if (t && t.dim !== want) fail(`sampler ${unit}: a ${t.dim} texture bound where the shader samples a ${want} one`);
      for (const k of ['TEXTURE_2D', 'TEXTURE_CUBE_MAP', 'TEXTURE_3D']) g.bindTexture(g[k], t && k === t.target ? t.tex : null);
      if (t?.stale) { t.stale = false; g.texParameteri(g[t.target], g.TEXTURE_BASE_LEVEL, 0); g.generateMipmap(g[t.target]); }
      // the most detailed level sampled -- GL's base level: the texture's LOD (SetLOD) and, with a mip filter,
      // D3DSAMP_MAXMIPLEVEL, the larger of the two (maxmip_test: without one MAXMIPLEVEL is ignored)
      if (t && t.levels > 1) g.texParameteri(g[t.target], g.TEXTURE_BASE_LEVEL, Math.min(samp[unit][7] ? Math.max(samp[unit][9], t.lod ?? 0) : t.lod ?? 0, t.levels - 1));
      g.uniform1i(loc, unit);
      const st = samp[unit];
      let so = samplerObjs[unit];
      if (!so) so = samplerObjs[unit] = g.createSampler();
      const addr = (v) => g[ADDRESS[v] ?? fail(`sampler ${unit}: texture address ${v}`)];
      g.samplerParameteri(so, g.TEXTURE_WRAP_S, addr(st[1])); g.samplerParameteri(so, g.TEXTURE_WRAP_T, addr(st[2])); g.samplerParameteri(so, g.TEXTURE_WRAP_R, addr(st[3]));
      const mag = st[5] >= 2 ? g.LINEAR : g.NEAREST, min = st[6] >= 2, mip = st[7];
      const levels = t ? t.levels : 1;
      g.samplerParameteri(so, g.TEXTURE_MAG_FILTER, mag);
      g.samplerParameteri(so, g.TEXTURE_MIN_FILTER, mip === 0 || levels === 1 ? (min ? g.LINEAR : g.NEAREST)
        : min ? (mip >= 2 ? g.LINEAR_MIPMAP_LINEAR : g.LINEAR_MIPMAP_NEAREST) : (mip >= 2 ? g.NEAREST_MIPMAP_LINEAR : g.NEAREST_MIPMAP_NEAREST));
      g.bindSampler(unit, so);
    }
  }

  // ---- D3DXFillTextureTX ----
  // A texture shader (tx_1_0, hlsl.js) run for every texel of every level, its result written in the
  // texture's format. D3DX runs it on the CPU, texel by texel; here each level is one full-screen draw.
  const txVao = g.createVertexArray();
  function fillTextureTX(h, tokens) {
    const t = get(h, 'texture'), b = blobHLSL(tokens);
    if (!b || b.profile !== 'tx_1_0') fail('fillTextureTX takes the blob of a tx_1_0 shader');
    if (/F$/.test(t.f[0]) && !floatRT) fail('filling a float texture without EXT_color_buffer_float');
    const tr = translateHLSL(b.source, b.entry, 'tx_1_0');
    if (tr.samplers.length) fail(`tx_1_0 ${b.entry}: a texture shader that samples a texture is not supported yet`);
    const prog = g.createProgram();
    g.attachShader(prog, compile(g.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }\n', 'texture shader stage'));
    g.attachShader(prog, compile(g.FRAGMENT_SHADER, tr.glsl, `tx_1_0 ${b.entry}`));
    g.linkProgram(prog);
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) fail(`link: ${g.getProgramInfoLog(prog)}`);
    g.useProgram(prog);
    const size = g.getUniformLocation(prog, 'prism_txSize');
    const fb = g.createFramebuffer();
    g.bindFramebuffer(g.FRAMEBUFFER, fb);
    g.disable(g.SCISSOR_TEST); g.disable(g.DEPTH_TEST); g.disable(g.BLEND); g.disable(g.CULL_FACE); g.colorMask(true, true, true, true);
    g.bindVertexArray(txVao);
    for (const sh of t.surfaces) {
      const sf = get(sh, 'surface');
      g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, t.tex, sf.level);
      g.drawBuffers([g.COLOR_ATTACHMENT0]);
      const st = g.checkFramebufferStatus(g.FRAMEBUFFER);
      if (st !== g.FRAMEBUFFER_COMPLETE) fail(`fillTextureTX: level ${sf.level} cannot be drawn into (0x${st.toString(16)})`);
      g.viewport(0, 0, sf.w, sf.h);
      g.uniform2f(size, 1 / sf.w, 1 / sf.h);
      g.drawArrays(g.TRIANGLES, 0, 3);
    }
    g.bindVertexArray(null);
    g.bindFramebuffer(g.FRAMEBUFFER, null);
    g.deleteFramebuffer(fb); g.deleteProgram(prog);
    return OK;
  }

  // ---- drawing ----
  const vbo = g.createBuffer(), ibo = g.createBuffer(), vao = g.createVertexArray();
  const COUNT = { 1: (n) => n, 2: (n) => 2 * n, 3: (n) => n + 1, 4: (n) => 3 * n, 5: (n) => n + 2, 6: (n) => n + 2 };
  const MODE = { 1: 'POINTS', 2: 'LINES', 3: 'LINE_STRIP', 4: 'TRIANGLES', 5: 'TRIANGLE_STRIP', 6: 'TRIANGLE_FAN' };
  // Vertices that are all zero bytes make triangles of no area: D3D draws nothing, so nothing is uploaded.
  // (Photon Race 2 ends each frame with 8192 such draws.)
  const allZero = (b) => { for (let i = 0; i < b.length; i++) if (b[i]) return false; return true; };
  let maxAttrib = 0;
  /** The primitives of a draw as a list, each with its first vertex last and its winding kept; a fan's first is its second (GL's, and wined3d's). */
  function firstLast(type, primCount, at) {
    const per = type < 4 ? 2 : 3, out = new Uint32Array(primCount * per);
    for (let i = 0; i < primCount; i++) {
      const t = type === 2 ? [2 * i, 2 * i + 1] : type === 3 ? [i, i + 1] : type === 4 ? [3 * i, 3 * i + 1, 3 * i + 2]
        : type === 5 ? (i & 1 ? [i, i + 2, i + 1] : [i, i + 1, i + 2]) : [i + 1, i + 2, 0];
      for (let k = 0; k < per; k++) out[i * per + k] = at(t[(k + 1) % per]);
    }
    return { type: per === 2 ? 2 : 4, idx: { bytes: new Uint8Array(out.buffer), fmt: 102 }, n: out.length };
  }
  // A buffer the program fills once and draws often stays in GL; the CPU copy serves reads through Lock.
  function makeBuffer(kind, length) {
    const buf = g.createBuffer(), target = kind === 'ib' ? g.ELEMENT_ARRAY_BUFFER : g.ARRAY_BUFFER;
    g.bindVertexArray(null);
    g.bindBuffer(target, buf); g.bufferData(target, length, g.DYNAMIC_DRAW);
    return { kind, bytes: new Uint8Array(length), buf, dirty: [], used: false, pieces: new Map(), spare: [] };
  }
  /*
   * A buffer's bytes are written here, and to WebGL when a draw needs them. To write a part of a WebGL buffer that a
   * draw still reads, the browser copies the whole of it first, and programs do just that: a ring of megabytes, a few
   * hundred bytes written and drawn at a time (Debris: 57 times a frame, 34 of its 48 ms). So a small range that was
   * written since the buffer was last sent, of a buffer drawn from, is drawn from a buffer of its own.
   */
  const PIECE = 1 << 16, PIECES = 64;
  function wrote(b, lo, hi) {
    b.dirty = b.dirty.filter(([l, h]) => { if (h < lo || l > hi) return true; lo = Math.min(lo, l); hi = Math.max(hi, h); return false; });
    b.dirty.push([lo, hi]);
    if (b.dirty.length > 32) b.dirty = [[Math.min(...b.dirty.map((d) => d[0])), Math.max(...b.dirty.map((d) => d[1]))]];
  }
  /** The WebGL buffer that holds bytes from..to of `b`, and where in it they are: { buf, at }. */
  function holding(b, from, to) {
    if (b.dirty.some(([l, h]) => l < to && h > from)) {
      const key = from * 0x20000 + (to - from), kept = b.pieces.get(key);
      if (kept) return { buf: kept.buf, at: 0 };
      const target = b.kind === 'ib' ? g.ELEMENT_ARRAY_BUFFER : g.ARRAY_BUFFER;
      if (b.used && to - from <= PIECE) {
        if (b.pieces.size >= PIECES) { const [k, p] = b.pieces.entries().next().value; b.pieces.delete(k); b.spare.push(p.buf); }
        const buf = b.spare.pop() ?? g.createBuffer();
        g.bindBuffer(target, buf); g.bufferData(target, b.bytes.subarray(from, to), g.STREAM_DRAW);
        b.pieces.set(key, { buf, from, to });
        return { buf, at: 0 };
      }
      g.bindBuffer(target, b.buf);
      for (const [l, h] of b.dirty) g.bufferSubData(target, l, b.bytes, l, h - l);
      b.dirty = [];
    }
    b.used = true;
    return { buf: b.buf, at: from };
  }
  /** One more than the greatest of a draw's `n` indices; past 4096 of them, not looked for. */
  function indexEnd(idx, n) {
    if (n > 4096) return Infinity;
    const from = idx.bytes ?? idx.from, o = idx.offset ?? 0, dv = new DataView(from.buffer, from.byteOffset, from.byteLength);
    let top = -1;
    if (idx.fmt === 102) for (let i = 0; i < n; i++) top = Math.max(top, o + 4 * i + 4 <= dv.byteLength ? dv.getUint32(o + 4 * i, true) : 0);
    else for (let i = 0; i < n; i++) top = Math.max(top, o + 2 * i + 2 <= dv.byteLength ? dv.getUint16(o + 2 * i, true) : 0);
    return top + 1;
  }
  // `n` 16-bit indices at byte `o`, in place where they are aligned.
  const indices16 = (from, o, n) => ((from.byteOffset + o) % 2 ? new Uint16Array(from.slice(o, o + 2 * n).buffer) : new Uint16Array(from.buffer, from.byteOffset + o, n));
  /** Whether a range of an index buffer holds 0xffff: looked for once, until the buffer is written (bufferWrite). A scene draws the same ranges every frame. */
  function hasRestart(ib, o, n) {
    const key = o * 0x1000000 + n;
    let has = ib.restarts.get(key);
    if (has === undefined) ib.restarts.set(key, has = indices16(ib.bytes, o, n).includes(0xffff));
    return has;
  }
  // v: { bytes } or { buf, base, first }; idx: null, { bytes, fmt } or { buf, offset, fmt, from, ib }
  function draw(type, primCount, stride, v, idx = null) {
    const indexed = !!idx;
    const L = layout();
    if (L.stride !== null && L.stride !== stride) fail(`stride ${stride} for FVF 0x${fvf.toString(16)} of ${L.stride} bytes`);
    let n = COUNT[type]?.(primCount) ?? fail(`primitive type ${type}`);
    if (v.bytes && type >= 4 && !idx && allZero(v.bytes.subarray(0, n * stride))) return;
    // pretransformed vertices (XYZRHW) skip vertex processing, a vertex shader that is set included (elevated draws
    // its full-screen passes with its terrain's vertex shader still set)
    const pre = L.E.some((e) => e.usage === 'positiont');
    // Fog is the fixed function's (fogInfo): with a pixel shader set it is not applied yet -- that needs the vertex
    // shader's oFog after a ps_1_x/2_x one -- as before, since .kkrieger's fogged materials draw with shaders.
    for (const [hd, kind] of [[ps, 'pixel'], [pre ? 0 : vs, 'vertex']]) if (hd && get(hd, kind).broken) fail(`a draw with a ${kind} shader not made: ${get(hd, kind).broken}`);
    const psObj = ps ? (((o) => (o.ps1 ? ps1Variant(o) : o.tokens ? kindsVariant(o) : o))(get(ps, 'pixel'))) : ffPixel(pre), vsObj = pre ? null : vs ? get(vs, 'vertex') : ffVertex(L);
    applyState();
    rt.forEach(drawnInto);
    // pretransformed vertices with the depth test off are not clipped on z (zenable_test), as wined3d's state_zenable
    // has it: depth clamping, where EXT_depth_clamp is offered
    if (clipExt) {
      const mask = !pre && rs.get(RS.CLIPPING) ? rs.get(RS.CLIPPLANEENABLE) ?? 0 : 0;
      for (let k = 0; k < 6; k++) if ((mask >> k) & 1) g.enable(clipExt.CLIP_DISTANCE0_WEBGL + k); else g.disable(clipExt.CLIP_DISTANCE0_WEBGL + k);
    }
    if (depthClamp) { if (pre && !(rs.get(RS.ZENABLE) && depthSurface)) g.enable(depthClamp.DEPTH_CLAMP_EXT); else g.disable(depthClamp.DEPTH_CLAMP_EXT); }
    // WebGL refuses a draw with a bound target the pixel shader writes nothing to; D3D leaves that target as it was
    g.drawBuffers(fbBufs.get(framebuffer()).map((b, k) => (b !== g.NONE && psObj?.outputs.some((o) => o.semantic === 'COLOR' && o.index === k) ? b : g.NONE)));
    const p = program(vsObj, psObj, L, type === 1);
    if (p.flat && !provoking && type > 1) {
      const from = idx && (idx.bytes ?? idx.from), wide = idx?.fmt === 102, o = idx?.offset ?? 0;
      const dv = from && new DataView(from.buffer, from.byteOffset, from.byteLength), first = v.first ?? 0;
      ({ type, idx, n } = firstLast(type, primCount, !dv ? (i) => first + i : wide ? (i) => dv.getUint32(o + 4 * i, true) : (i) => dv.getUint16(o + 2 * i, true)));
    }
    g.useProgram(p.prog);
    if (p.c) sendConstants(p.c);
    if (p.clip) g.uniform4fv(p.clip, clipPlanes);
    if (p.vc) sendConstants(p.vc);
    if (p.i) g.uniform4iv(p.i, psI);
    if (p.vi) g.uniform4iv(p.vi, vsI);
    if (p.b) g.uniform1iv(p.b, psB);
    if (p.vb) g.uniform1iv(p.vb, vsB);
    // D3D9's clip space to GL's (hlsl.js): the rows kept, so y negated, and pixel centres half a pixel off GL's
    if (p.posFix) g.uniform4f(p.posFix, 1, -1, 1 / viewport.width, 1 / viewport.height);
    if (p.vp) g.uniform4f(p.vp, viewport.x, viewport.y, viewport.width, viewport.height);
    if (p.zr) g.uniform2f(p.zr, ...zRange());
    if (p.aref) g.uniform1f(p.aref, (rs.get(RS.ALPHAREF) & 255) / 255);
    if (p.fc) { const v = new Float32Array(32); for (let k = 0; k < 8; k++) { const c = (tss[k].get(TSS.CONSTANT) ?? 0) >>> 0; v.set([((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255, (c >>> 24) / 255], 4 * k); } g.uniform4fv(p.fc, v); }
    if (p.fb || p.fl) {                                  // BUMPENVMAT00..11, LSCALE, LOFFSET: floats in DWORDs
      const f = (k, t) => { u32b1[0] = (tss[k].get(t) ?? 0) >>> 0; return f32b1[0]; }, m = new Float32Array(32), l = new Float32Array(32);
      for (let k = 0; k < 8; k++) { for (let j = 0; j < 4; j++) m[4 * k + j] = f(k, TSS.BUMPENVMAT00 + j); l[4 * k] = f(k, TSS.BUMPENVLSCALE); l[4 * k + 1] = f(k, TSS.BUMPENVLOFFSET); }
      if (p.fb) g.uniform4fv(p.fb, m); if (p.fl) g.uniform4fv(p.fl, l);
    }
    if (p.tf) { const f = rs.get(RS.TEXTUREFACTOR) >>> 0; g.uniform4f(p.tf, ((f >> 16) & 255) / 255, ((f >> 8) & 255) / 255, (f & 255) / 255, (f >>> 24) / 255); }
    if (p.ff) ffUniforms(p, vsObj);
    if (p.pts) g.uniform4f(p.pts, fbits(rs.get(RS.POINTSIZE) ?? 0x3f800000), fbits(rs.get(RS.POINTSIZE_MIN) ?? 0x3f800000), Math.min(fbits(rs.get(RS.POINTSIZE_MAX) ?? 0x42800000), 64), viewport.height);
    if (p.ptsc) g.uniform4f(p.ptsc, fbits(rs.get(RS.POINTSCALE_A) ?? 0x3f800000), fbits(rs.get(RS.POINTSCALE_B) ?? 0), fbits(rs.get(RS.POINTSCALE_C) ?? 0), 0);
    if (p.fogP) g.uniform4f(p.fogP, fbits(rs.get(RS.FOGSTART) ?? 0), fbits(rs.get(RS.FOGEND)), fbits(rs.get(RS.FOGDENSITY)), 0);
    if (p.fogC) { const c = rs.get(RS.FOGCOLOR) >>> 0; g.uniform4f(p.fogC, ((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255, (c >>> 24) / 255); }
    bindSamplers(p);
    for (const [unit, loc] of p.bc) { const c = samp[unit][4]; g.uniform4f(loc, ((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255, (c >>> 24) / 255); }
    g.bindVertexArray(vao);
    let base = 0;
    if (v.bytes) { g.bindBuffer(g.ARRAY_BUFFER, vbo); g.bufferData(g.ARRAY_BUFFER, v.bytes, g.STREAM_DRAW); }
    else {
      const size = v.vb.bytes.length, alone = v.vb.dirty.length && !L.E.some((e) => e.stream) && v.base >= 0;
      let from = 0, to = size;
      if (alone && idx) { from = v.base; to = Math.min(size, from + indexEnd(idx, n) * stride); }
      else if (alone) { from = v.base + v.first * stride; to = Math.min(size, from + n * stride); }
      const h = to > from ? holding(v.vb, from, to) : { buf: v.vb.buf, at: from };
      base = h.at + v.base - from; v.buf = h.buf;
      if (alone && !idx) { base = h.at; v.first = 0; }                  // counted from the range's own start
      g.bindBuffer(g.ARRAY_BUFFER, v.buf);
    }
    for (let k = p.attrs.length; k < maxAttrib; k++) g.disableVertexAttribArray(k);
    maxAttrib = p.attrs.length;
    const instances = indexed && (freqs[0] & INDEXEDDATA) ? Math.max(1, freqs[0] & 0x3fffffff) : 0;
    const divisor = (stream) => (instances && (freqs[stream] & INSTANCEDATA) ? (freqs[stream] & 0x3fffffff) || 1 : 0);
    for (const a of p.attrs) {
      const e = L.E.find((x) => x.usage === a.usage && x.index === a.index);
      // an input no element feeds: the fixed function's colours are white and black, a vertex shader's zero
      // (test_vshader_input); (0, 0, 0, 1) otherwise
      if (!e) { g.disableVertexAttribArray(a.loc); g.vertexAttrib4f(a.loc, ...(a.usage === 'color' ? (a.index || (vsObj && !vsObj.ffp) ? [0, 0, 0, 0] : [1, 1, 1, 1]) : [0, 0, 0, 1])); continue; }
      g.enableVertexAttribArray(a.loc);
      g.vertexAttribDivisor(a.loc, divisor(e.stream ?? 0));
      if (e.stream) {
        // another stream (a vertex declaration's Stream; Direct3D 11's input slots): its own buffer, offset and
        // stride, from the same first vertex
        const st = streams[e.stream], sb = get(st.vb, 'vb'), first = st.offset + (divisor(e.stream) ? 0 : (v.vbase ?? 0) * st.stride);
        g.bindBuffer(g.ARRAY_BUFFER, holding(sb, 0, sb.bytes.length).buf);
        g.vertexAttribPointer(a.loc, e.size, g[e.glType ?? 'FLOAT'], e.norm ?? false, st.stride, first + e.off);
        g.bindBuffer(g.ARRAY_BUFFER, v.bytes ? vbo : v.buf);
        continue;
      }
      g.vertexAttribPointer(a.loc, e.size, g[e.glType ?? (e.color ? 'UNSIGNED_BYTE' : 'FLOAT')], e.norm ?? e.color, stride, base + e.off);
    }
    // WebGL always takes a 16-bit index 0xffff as a primitive restart, Direct3D 9 never: those go up as 32 bits
    if (idx && idx.fmt !== 102 && (v.bytes?.length ?? get(streams[0].vb, 'vb').bytes.length) >= 0xffff * stride) {
      if (idx.bytes ? indices16(idx.bytes, 0, n).includes(0xffff) : hasRestart(idx.ib, idx.offset, n)) {
        idx = { bytes: new Uint8Array(Uint32Array.from(indices16(idx.bytes ?? idx.from, idx.offset ?? 0, n)).buffer), fmt: 102 };
      }
    }
    if (idx) {
      if (idx.bytes) { g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, ibo); g.bufferData(g.ELEMENT_ARRAY_BUFFER, idx.bytes, g.STREAM_DRAW); }
      else {
        const size = idx.fmt === 102 ? 4 : 2, from = idx.offset, to = Math.min(idx.ib.bytes.length, from + n * size);
        const h = to > from ? holding(idx.ib, from, to) : { buf: idx.ib.buf, at: from };
        g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, h.buf); idx.offset = h.at;
      }
      if (instances) g.drawElementsInstanced(g[MODE[type]], n, idx.fmt === 102 ? g.UNSIGNED_INT : g.UNSIGNED_SHORT, idx.offset ?? 0, instances);
      else g.drawElements(g[MODE[type]], n, idx.fmt === 102 ? g.UNSIGNED_INT : g.UNSIGNED_SHORT, idx.offset ?? 0);
    } else g.drawArrays(g[MODE[type]], v.first ?? 0, n);
    g.bindVertexArray(null);
  }
  /*
   * Instancing (SetStreamSourceFreq), for indexed draws as in D3D9: stream 0's D3DSTREAMSOURCE_INDEXEDDATA | n draws
   * n instances -- whichever stream holds the positions; Wine's stream_test sets it on an unused stream 0 to show
   * that -- and a stream marked D3DSTREAMSOURCE_INSTANCEDATA | m steps once every m instances, from its own offset.
   */
  const freqs = [];
  const INDEXEDDATA = 0x40000000, INSTANCEDATA = 0x80000000;
  // ---- texel uploads: D3D's bytes as GL's ----
  // a region of a block format starts on a block: its bytes are the rows of blocks that cover it
  function texels(f, bytes, w, h, pitch) {
    if (blocked(f)) return decodeBlocks(f[4], bytes, w, h, pitch);
    const bpp = f[3], row = w * bpp;
    const out = f[4] === 'copy' ? (f[2] === 'FLOAT' ? new Float32Array(w * h * bpp / 4) : new Uint16Array(w * h * bpp / 2)) : f[4] === 'snorm' ? new Int8Array(w * h * bpp) : new Uint8Array(w * h * bpp);
    const dst = new Uint8Array(out.buffer);
    for (let y = 0; y < h; y++) {
      const src = bytes.subarray(y * pitch, y * pitch + row);
      if (f[4] === 'copy' || f[4] === 'snorm' || f[4] === 'rgba' || f[4] === 'l8' || f[4] === 'a8') { dst.set(src, y * row); continue; }
      for (let x = 0; x < w; x++) {
        const i = x * 4, o = y * row + i;
        dst[o] = src[i + 2]; dst[o + 1] = src[i + 1]; dst[o + 2] = src[i]; dst[o + 3] = f[4] === 'bgrx' ? 255 : src[i + 3];
      }
    }
    return out;
  }

  const dev = {
    // frame
    beginScene: () => { if (inScene) return D3DERR_INVALIDCALL; inScene = true; return OK; },
    endScene: () => { if (!inScene) return D3DERR_INVALIDCALL; inScene = false; return OK; },
    present: () => {
      const s = get(backBuffer, 'surface');
      const fb = fbos.get(`${backBuffer},0,0,0/0`) ?? (() => { const save = [rt, depthSurface]; rt = [backBuffer, 0, 0, 0]; depthSurface = 0; const f = framebuffer(); [rt, depthSurface] = save; return f; })();
      g.bindFramebuffer(g.READ_FRAMEBUFFER, fb);
      g.bindFramebuffer(g.DRAW_FRAMEBUFFER, null);
      g.disable(g.SCISSOR_TEST);
      g.blitFramebuffer(0, 0, s.w, s.h, 0, g.drawingBufferHeight, g.drawingBufferWidth, 0, g.COLOR_BUFFER_BIT, g.LINEAR);   // D3D's rows to the canvas's
      g.bindFramebuffer(g.FRAMEBUFFER, null);
      if (FMT[s.format]?.[4] === 'bgrx') {
        // X8R8G8B8's X is not alpha: what the shaders left there must not make the canvas translucent
        g.colorMask(false, false, false, true); g.clearColor(0, 0, 0, 1); g.clear(g.COLOR_BUFFER_BIT);
        g.colorMask(true, true, true, true);
      }
      forget(); onPresent(); forget();                       // the host has the context itself meanwhile
      return OK;
    },
    // `raw`: ColorFill's, which D3DRS_SRGBWRITEENABLE does not touch
    clear: (rects, flags, argb, z, stencil, raw = false) => {
      if (flags & 1) rt.forEach(drawnInto);
      const fb = framebuffer();
      bindTarget(fb);
      g.drawBuffers(fbBufs.get(fb));                         // a draw may have narrowed them
      g.enable(g.SCISSOR_TEST);
      g.colorMask(true, true, true, true); g.depthMask(true); g.stencilMask(0xff);
      const enc = !raw && srgbTarget(0) ? toSRGB : (v) => v;
      g.clearColor(enc(((argb >> 16) & 255) / 255), enc(((argb >> 8) & 255) / 255), enc((argb & 255) / 255), (argb >>> 24) / 255);
      g.clearDepth(z); g.clearStencil(stencil);
      const mask = (flags & 1 ? g.COLOR_BUFFER_BIT : 0) | (flags & 2 && depthSurface ? g.DEPTH_BUFFER_BIT : 0) | (flags & 4 && depthSurface ? g.STENCIL_BUFFER_BIT : 0);
      // each rectangle within the viewport, and within the scissor rectangle when its test is on (clear_test)
      const sc = rs.get(RS.SCISSORTESTENABLE) ? scissor : [-Infinity, -Infinity, Infinity, Infinity];
      const v = { x: Math.max(viewport.x, sc[0]), y: Math.max(viewport.y, sc[1]), x1: Math.min(viewport.x + viewport.width, sc[2]), y1: Math.min(viewport.y + viewport.height, sc[3]) };
      v.width = v.x1 - v.x; v.height = v.y1 - v.y;
      for (const r of rects?.length ? rects : [[v.x, v.y, v.x + v.width, v.y + v.height]]) {
        const x0 = Math.max(r[0], v.x), y0 = Math.max(r[1], v.y), x1 = Math.min(r[2], v.x + v.width), y1 = Math.min(r[3], v.y + v.height);
        if (x1 <= x0 || y1 <= y0) continue;
        g.scissor(x0, y0, x1 - x0, y1 - y0);
        g.clear(mask);
      }
      if (flags & 1 && fbApart.get(fb).length) {
        const save = [rt, depthSurface];
        for (const h of fbApart.get(fb)) {
          rt = [h, 0, 0, 0]; depthSurface = 0;
          g.bindFramebuffer(g.FRAMEBUFFER, framebuffer());
          for (const r of rects?.length ? rects : [[v.x, v.y, v.x + v.width, v.y + v.height]]) {
            const x0 = Math.max(r[0], v.x), y0 = Math.max(r[1], v.y), x1 = Math.min(r[2], v.x + v.width), y1 = Math.min(r[3], v.y + v.height);
            if (x1 > x0 && y1 > y0) { g.scissor(x0, y0, x1 - x0, y1 - y0); g.clear(g.COLOR_BUFFER_BIT); }
          }
        }
        [rt, depthSurface] = save;
        g.bindFramebuffer(g.FRAMEBUFFER, fb);
      }
      return OK;
    },
    /*
     * ColorFill of a render target's surface (a back buffer, a texture's level, a surface of its own), or of `rect`
     * of it: a clear of that surface alone, which leaves the device's targets, viewport and scissor as they were.
     */
    colorFill: (h, rect, argb) => {
      const s = get(h, 'surface');
      if (!s.tex) return D3DERR_INVALIDCALL;                 // a depth surface
      const kept = [rt, depthSurface, viewport, scissor];
      rt = [h, 0, 0, 0]; depthSurface = 0;
      viewport = { x: 0, y: 0, width: s.w, height: s.h, minZ: 0, maxZ: 1 }; scissor = [0, 0, s.w, s.h];
      try { return dev.clear(rect ? [rect] : null, 1, argb, 1, 0, true); } finally { [rt, depthSurface, viewport, scissor] = kept; }
    },
    /*
     * Reset, with new presentation parameters: the back buffer and the automatic depth buffer at the new size (the
     * same handles), render target 0, the depth surface, the viewport and the scissor as D3D9 sets them. Unlike D3D9,
     * the other resources are kept (no D3DPOOL_DEFAULT is lost) and so are the other states: DXGI's ResizeBuffers
     * (MIRAGE's d3d11.dll, Deltarune) is this, and a D3D9 program sets its states again after a Reset anyway.
     */
    reset: (p = {}) => {
      const w = p.width || g.drawingBufferWidth, h = p.height || g.drawingBufferHeight;
      resizeTexture(backTex, w, h);
      if (autoDepth) {
        const d = get(autoDepth, 'surface');
        if (depthOut?.d === d) depthOut = null;
        g.deleteRenderbuffer(d.depth); for (const rb of d.sized.values()) g.deleteRenderbuffer(rb);
        objects.set(autoDepth, makeDepth(w, h));
      }
      for (const [k, fb] of fbos) if (k.split(/[,/]/).includes(String(backBuffer)) || (autoDepth && k.endsWith(`/${autoDepth}`))) { g.deleteFramebuffer(fb); fbos.delete(k); }
      rt = [backBuffer, 0, 0, 0]; depthSurface = autoDepth;
      viewport = { x: 0, y: 0, width: w, height: h, minZ: 0, maxZ: 1 }; scissor = [0, 0, w, h];
      return OK;
    },

    // state
    setRenderState: (state, value) => { rs.set(state, value >>> 0); return OK; },
    getRenderState: (state) => rs.get(state) ?? 0,
    setSamplerState: (s, type, value) => { samp[slot(s)][type] = value >>> 0; return OK; },
    getSamplerState: (s, type) => samp[slot(s)][type],
    setTextureStageState: (stage, type, value) => { if (stage < 8) tss[stage].set(type, value >>> 0); return OK; },
    getTextureStageState: (stage, type) => tss[stage]?.get(type) ?? 0,
    // a D3D matrix, row-major as D3DMATRIX lays it out; D3DTS_WORLD is 256
    setClipPlane: (i, f) => { if (i < 6) clipPlanes.set(f, 4 * i); return OK; },
    setTransform: (state, m) => { transforms.set(state, Float32Array.from(m)); return OK; },
    getTransform: (state) => Float32Array.from(transform(state)),
    // D3DLIGHT9 as { type (1 point, 2 spot, 3 directional), diffuse, specular, ambient: [r,g,b,a], position, direction: [x,y,z], range, falloff, attenuation: [3], theta, phi }
    setLight: (i, l) => { lights.set(i, { ...l }); return OK; },
    getLight: (i) => lights.get(i) ?? fail(`light ${i} was never set`),
    lightEnable: (i, on) => {
      if (on && !lights.has(i)) lights.set(i, { type: 3, diffuse: [1, 1, 1, 0], specular: [0, 0, 0, 0], ambient: [0, 0, 0, 0], position: [0, 0, 0], direction: [0, 0, 1], range: 0, falloff: 0, attenuation: [0, 0, 0], theta: 0, phi: 0 });
      if (on) lightOn.add(i); else lightOn.delete(i);
      return OK;
    },
    getLightEnable: (i) => lightOn.has(i),
    // D3DMATERIAL9 as { diffuse, ambient, specular, emissive: [r,g,b,a], power }
    setMaterial: (m) => { material = { ...m }; return OK; },
    getMaterial: () => ({ ...material }),
    setViewport: (v) => { viewport = { ...v }; return OK; },
    getViewport: () => ({ ...viewport }),
    setScissorRect: (x1, y1, x2, y2) => { scissor = [x1, y1, x2, y2]; return OK; },
    getScissorRect: () => scissor.slice(),

    // shaders
    createVertexShader: (tokens) => add(shaderOrBroken(tokens, 'vertex')),
    createPixelShader: (tokens) => add(shaderOrBroken(tokens, 'pixel')),
    setVertexShader: (h) => { vs = h; return OK; },
    setPixelShader: (h) => { if (h) get(h, 'pixel'); ps = h; return OK; },
    getVertexShader: () => vs,
    getPixelShader: () => ps,
    setVertexShaderConstantF: (start, v) => setConstants(vsF, start, v),
    setPixelShaderConstantF: (start, v) => setConstants(psF, start, v),
    setVertexShaderConstantI: (start, v) => { vsI.set(v.subarray(0, Math.min(v.length, vsI.length - 4 * start)), 4 * start); return OK; },
    setPixelShaderConstantI: (start, v) => { psI.set(v.subarray(0, Math.min(v.length, psI.length - 4 * start)), 4 * start); return OK; },
    setVertexShaderConstantB: (start, v) => { vsB.set(v.subarray(0, Math.min(v.length, vsB.length - start)), start); return OK; },
    setPixelShaderConstantB: (start, v) => { psB.set(v.subarray(0, Math.min(v.length, psB.length - start)), start); return OK; },

    // vertex input
    setFVF: (f) => { fvf = f >>> 0; decl = 0; return OK; },
    getFVF: () => fvf,
    // D3DVERTEXELEMENT9s as { stream, offset, type, method, usage, usageIndex }, without the D3DDECL_END marker
    createVertexDeclaration: (els) => add({ kind: 'decl', els: els.map((e) => ({ ...e })), L: declLayout(els) }),
    setVertexDeclaration: (h) => { if (h) get(h, 'decl'); decl = h; fvf = 0; return OK; },
    getVertexDeclaration: () => decl,

    // buffers
    createVertexBuffer: (length) => add(makeBuffer('vb', length)),
    createIndexBuffer: (length, usage, format) => add({ ...makeBuffer('ib', length), format, restarts: new Map() }),
    bufferWrite: (h, offset, bytes) => {
      const b = objects.get(h);
      b.bytes.set(bytes, offset);
      b.restarts?.clear();
      const end = offset + bytes.length;
      for (const [k, p] of b.pieces) if (p.from < end && p.to > offset) { b.pieces.delete(k); b.spare.push(p.buf); }
      wrote(b, offset, end);
      return OK;
    },
    setStreamSource: (stream, h, offset, stride) => { streams[stream] = { vb: h, offset, stride }; return OK; },
    setStreamSourceFreq: (stream, f) => { freqs[stream] = f >>> 0; return OK; },
    setIndices: (h, format = 0) => { indices = h; indexFormat = format; return OK; },

    // draws
    drawPrimitiveUP: (type, primCount, bytes, stride) => { draw(type, primCount, stride, { bytes }); return OK; },
    drawIndexedPrimitiveUP: (type, minIndex, numVertices, primCount, indexBytes, indexFmt, bytes, stride) => {
      draw(type, primCount, stride, { bytes }, { bytes: indexBytes, fmt: indexFmt }); return OK;
    },
    // from the buffers in GL
    drawPrimitive: (type, start, primCount) => {
      const s = streams[0], b = get(s.vb, 'vb');
      draw(type, primCount, s.stride, { vb: b, base: s.offset, first: start, vbase: 0 });
      return OK;
    },
    drawIndexedPrimitive: (type, baseVertex, minIndex, numVertices, startIndex, primCount) => {
      const s = streams[0], b = get(s.vb, 'vb'), ib = get(indices, 'ib');
      const fmt = indexFormat || ib.format, size = fmt === 102 ? 4 : 2;
      draw(type, primCount, s.stride, { vb: b, base: s.offset + baseVertex * s.stride, vbase: baseVertex }, { offset: startIndex * size, fmt, from: ib.bytes, ib });
      return OK;
    },

    // textures and surfaces
    createTexture: (w, h, levels, usage, format) => add(makeTexture(w, h, levels, usage, format)),
    // D3DXFillTextureTX(texture, a tx_1_0 shader): the host's d3dx9 hands over the blob D3DXCompileShader made
    fillTextureTX,
    // a 2D level, or a cube face's (face: D3DCUBEMAP_FACES, +X -X +Y -Y +Z -Z)
    textureWrite: (h, level, rect, bytes, pitch, face = 0) => levelWrite(get(h, 'texture'), face, level, rect, bytes, pitch),
    // a render target's bytes from the application -- StretchRect from a surface in memory, a lockable render target
    // written through LockRect -- into its texture's level, found by handle
    surfaceWrite: (h, rect, bytes, pitch) => {
      const t = get(h, 'surface').tex ?? fail('writing a depth surface is not supported');
      for (let face = 0; face < t.faces.length; face++) {
        const level = t.faces[face].indexOf(h);
        if (level >= 0) return levelWrite(t, face, level, rect, bytes, pitch);
      }
      return fail(`surface ${h} is not a level of its texture`);
    },
    // a volume's level, slice 0 first: LockBox's bytes with its row and slice pitches
    volumeWrite: (h, level, bytes, rowPitch, slicePitch) => {
      const t = get(h, 'texture');
      if (t.dim !== '3D') fail('volumeWrite on a texture that is not a volume');
      const w = Math.max(1, t.w >> level), ht = Math.max(1, t.h >> level), d = Math.max(1, t.d >> level);
      const slices = [];
      for (let z = 0; z < d; z++) slices.push(texels(t.f, bytes.subarray(z * slicePitch), w, ht, rowPitch));
      const one = slices[0], all = new one.constructor(one.length * d);
      slices.forEach((s, z) => all.set(s, z * one.length));
      g.bindTexture(g.TEXTURE_3D, t.tex);
      g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
      g.texSubImage3D(g.TEXTURE_3D, level, 0, 0, 0, w, ht, d, g[t.f[1]], g[t.f[2]], all);
      if (level === 0 && (t.usage & USAGE_AUTOGENMIPMAP)) { g.texParameteri(g.TEXTURE_3D, g.TEXTURE_BASE_LEVEL, 0); g.generateMipmap(g.TEXTURE_3D); }
      return OK;
    },
    createCubeTexture: (edge, levels, usage, format) => add(makeTexture(edge, edge, levels, usage, format, 'Cube')),
    createVolumeTexture: (w, h, d, levels, usage, format) => add(makeTexture(w, h, levels, usage, format, '3D', d)),
    getCubeMapSurface: (h, face, level) => get(h, 'texture').faces[face]?.[level] ?? fail(`face ${face} level ${level}`),
    setTexture: (s, h) => { textures[slot(s)] = h; return OK; },
    getTexture: (s) => textures[slot(s)],
    getSurfaceLevel: (h, level) => get(h, 'texture').surfaces[level] ?? fail(`level ${level}`),
    getLevelCount: (h) => get(h, 'texture').levels,
    getLevelDesc: (h, level) => { const s = get(get(h, 'texture').surfaces[level], 'surface'); return { width: s.w, height: s.h, format: s.format }; },
    getBackBuffer: () => backBuffer,
    getRenderTarget: (i) => rt[i],
    setRenderTarget: (i, h) => {
      if (h) get(h, 'surface');
      rt[i] = h;
      if (i === 0) { const s = get(h, 'surface'); viewport = { x: 0, y: 0, width: s.w, height: s.h, minZ: 0, maxZ: 1 }; scissor = [0, 0, s.w, s.h]; }   // as D3D9 resets them
      return OK;
    },
    getDepthStencilSurface: () => depthSurface,
    setDepthStencilSurface: (h) => { depthSurface = h; return OK; },
    createDepthStencilSurface: (w, h) => add(makeDepth(w, h)),
    createRenderTarget: (w, h, format) => makeTexture(w, h, 1, USAGE_RENDERTARGET, format).surfaces[0],
    getSurfaceDesc: (h) => { const s = get(h, 'surface'); return { width: s.w, height: s.h, format: s.format ?? 75 }; },
    // StretchRect between two depth surfaces of one size, whole (the only one D3D9 allows): depth and stencil copied
    depthBlit: (src, dst) => {
      depthIn();
      const a = get(src, 'surface'), b = get(dst, 'surface'), fa = g.createFramebuffer(), fb = g.createFramebuffer();
      g.bindFramebuffer(g.READ_FRAMEBUFFER, fa); g.framebufferRenderbuffer(g.READ_FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, a.depth);
      g.bindFramebuffer(g.DRAW_FRAMEBUFFER, fb); g.framebufferRenderbuffer(g.DRAW_FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, b.depth);
      g.disable(g.SCISSOR_TEST);
      g.blitFramebuffer(0, 0, a.w, a.h, 0, 0, b.w, b.h, g.DEPTH_BUFFER_BIT | g.STENCIL_BUFFER_BIT, g.NEAREST);
      g.bindFramebuffer(g.FRAMEBUFFER, null); g.deleteFramebuffer(fa); g.deleteFramebuffer(fb);
      return OK;
    },
    setLOD: (h, lod) => { get(h, 'texture').lod = lod; return OK; },
    stretchRect: (src, srcRect, dst, dstRect, filter) => {
      const a = get(src, 'surface'), b = get(dst, 'surface');
      const save = [rt, depthSurface];
      rt = [src, 0, 0, 0]; depthSurface = 0; const fa = framebuffer();
      rt = [dst, 0, 0, 0]; const fb = framebuffer();
      [rt, depthSurface] = save;
      const r = srcRect ?? [0, 0, a.w, a.h], d = dstRect ?? [0, 0, b.w, b.h];
      g.bindFramebuffer(g.READ_FRAMEBUFFER, fa); g.bindFramebuffer(g.DRAW_FRAMEBUFFER, fb);
      g.disable(g.SCISSOR_TEST);
      g.blitFramebuffer(r[0], r[1], r[2], r[3], d[0], d[1], d[2], d[3], g.COLOR_BUFFER_BIT, filter === 2 ? g.LINEAR : g.NEAREST);
      g.bindFramebuffer(g.FRAMEBUFFER, null);
      drawnInto(dst);
      return OK;
    },
    // LockRect of a render target: its texels in D3D's layout for its format, row 0 (the top) first
    surfaceRead: (h) => {
      const sf = get(h, 'surface');
      if (!sf.tex) fail('reading a depth surface back is not supported');
      const f = sf.tex.f, w = sf.w, ht = sf.h;
      const save = [rt, depthSurface]; rt = [h, 0, 0, 0]; depthSurface = 0; const fb = framebuffer(); [rt, depthSurface] = save;
      g.bindFramebuffer(g.READ_FRAMEBUFFER, fb); g.readBuffer(g.COLOR_ATTACHMENT0);
      const isFloat = f[2] === 'FLOAT' || f[2] === 'HALF_FLOAT';
      const px = isFloat ? new Float32Array(w * ht * 4) : new Uint8Array(w * ht * 4);
      g.readPixels(0, 0, w, ht, g.RGBA, isFloat ? g.FLOAT : g.UNSIGNED_BYTE, px);
      g.bindFramebuffer(g.READ_FRAMEBUFFER, null);
      const comps = { RGBA: 4, RG: 2, RED: 1 }[f[1]], pitch = w * f[3], out = new Uint8Array(pitch * ht), dv = new DataView(out.buffer);
      for (let i = 0; i < w * ht; i++) {
        if (!isFloat) {
          if (f[0] === 'RGB565') dv.setUint16(2 * i, ((px[4 * i] >> 3) << 11) | ((px[4 * i + 1] >> 2) << 5) | (px[4 * i + 2] >> 3), true);
          else if (f[4] === 'bgra' || f[4] === 'bgrx') { out[4 * i] = px[4 * i + 2]; out[4 * i + 1] = px[4 * i + 1]; out[4 * i + 2] = px[4 * i]; out[4 * i + 3] = f[4] === 'bgrx' ? 255 : px[4 * i + 3]; }
          else for (let c = 0; c < comps; c++) out[comps * i + c] = px[4 * i + c];
        } else if (f[2] === 'FLOAT') for (let c = 0; c < comps; c++) dv.setFloat32((comps * i + c) * 4, px[4 * i + c], true);
        else for (let c = 0; c < comps; c++) dv.setUint16((comps * i + c) * 2, half(px[4 * i + c]), true);
      }
      return { bytes: out, pitch };
    },
    release: (h) => {
      const o = objects.get(h);
      if (!o) return OK;
      if (o.kind === 'texture') { g.deleteTexture(o.tex); for (const s of o.faces.flat()) objects.delete(s); }
      else if ((o.kind === 'vertex' || o.kind === 'pixel') && o.sh) { g.deleteShader(o.sh); for (const x of o.variants?.values() ?? []) g.deleteShader(x.sh); }
      else if (o.kind === 'surface' && o.depth) { if (depthOut?.d === o) depthOut = null; g.deleteRenderbuffer(o.depth); for (const rb of o.sized.values()) g.deleteRenderbuffer(rb); }
      objects.delete(h);
      for (const [k, fb] of fbos) if (k.split(/[,/]/).includes(String(h))) { g.deleteFramebuffer(fb); fbos.delete(k); }
      return OK;
    },
  };
  return dev;
}
