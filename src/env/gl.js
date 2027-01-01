// gl.js — OpenGL 1.1's fixed-function pipeline, answered in JavaScript: state, and a rasteriser.
//
// A library boundary, like SDL or Allegro here: the program's GL calls arrive at this file, and the
// PICTURE they describe comes out of it. Two rasterisers share one state machine. Headless, this
// file rasterises the triangles itself into an RGBA framebuffer, so a gate can hold the result to
// Mesa (tools/gate-gears.mjs, gate-glquake.mjs); in the page, WebGL2 rasterises the same triangles
// (makeWebGL below). Everything before rasterisation -- transformation, lighting, clipping, culling,
// the provoking vertex -- is this file's in both cases, so the part the gates hold is the part both
// paths share.
//
// What is implemented is what the specification says for the parts a program has called, and no
// more (headers-gl.js declares exactly this set):
//   - matrices: MODELVIEW and PROJECTION stacks; Translate, Rotate, Scale, Frustum, Ortho,
//     LoadMatrixf, GetFloatv of either matrix.
//   - immediate mode: Begin/End with Vertex, Normal, Color, TexCoord; every GL 1.1 polygon
//     primitive assembled into triangles (quads and polygons as fans from their first vertex), and
//     the three line primitives.
//   - display lists: GL_COMPILE records the commands (array arguments COPIED, as the spec requires).
//   - lighting: per vertex, in eye space; directional lights and an infinite viewer.
//   - clipping: against the NEAR plane of the view volume, in clip space (Sutherland-Hodgman), with
//     every attribute interpolated linearly there; x, y and far are left to the viewport and depth.
//   - textures: objects, levels, RGB/RGBA/LUMINANCE/ALPHA/INTENSITY, NEAREST/LINEAR and the four
//     mipmap filters with the specification's level selection, REPEAT/CLAMP/MIRRORED_REPEAT, MODULATE/REPLACE/DECAL.
//   - per fragment, in the specification's order: texturing, fog (LINEAR/EXP/EXP2 on eye distance),
//     alpha test, depth test (every function, DepthMask, DepthRange), blending (every factor, every equation).
//   - rasterisation: pixel centres and the top-left fill rule, CULL_FACE by window-space winding,
//     perspective-correct colour, texture coordinates and fog distance.
// NOT implemented, and refused rather than approximated: colour-index textures.

import { guestOf, perSpace } from '../runtime/guest.js';
import { GL_H } from './headers-gl.js';
import { makeGLSL, makeGLSLWebGL, gpuSlot, WIDE_B } from './glsl.js';
import { makeArbPrograms } from './glarb.js';
import { ETC_FORMATS, decodeEtc, etcSize } from './etc.js';
import { PVRTC_FORMATS, decodePvrtc, pvrtcSize } from './pvrtc.js';

const MODELVIEW = 0x1700, PROJECTION = 0x1701, TEXTURE_MATRIX = 0x1702;
const CAP = {
  CULL_FACE: 0x0b44, LIGHTING: 0x0b50, DEPTH_TEST: 0x0b71, NORMALIZE: 0x0ba1, LIGHT0: 0x4000,
  TEXTURE_2D: 0x0de1, BLEND: 0x0be2, ALPHA_TEST: 0x0bc0, FOG: 0x0b60, SCISSOR_TEST: 0x0c11,
  POLYGON_OFFSET_FILL: 0x8037, CLIP_PLANE0: 0x3000, STENCIL_TEST: 0x0b90,
};
/** glLogicOp's sixteen operations (GL 1.1 table 4.5) on a source and a destination value. */
/** The draw buffers that include the front one: FRONT_LEFT, FRONT_RIGHT, FRONT, LEFT, RIGHT, FRONT_AND_BACK. */
const FRONT_BUFFERS = new Set([0x0400, 0x0401, 0x0404, 0x0406, 0x0407, 0x0408]);
const LOGIC_OP = (op, s, d) => [0, s & d, s & ~d, s, ~s & d, d, s ^ d, s | d, ~(s | d), ~(s ^ d), ~d, s | ~d, ~s, ~s | d, ~(s & d), 0xff][op - 0x1500];
/*
 * The evaluators' maps (GL 1.1 5.1): MAP1_* are 0x0d90.., MAP2_* 0x0db0.., in the same order; each
 * target's components. AUTO_NORMAL is 0x0d80.
 */
const MAP_SIZE = [4, 1, 3, 1, 2, 3, 4, 3, 4];    // COLOR_4, INDEX, NORMAL, TEXTURE_COORD_1..4, VERTEX_3, VERTEX_4
const MAP_CAPS = [...MAP_SIZE.map((_, k) => 0x0d90 + k), ...MAP_SIZE.map((_, k) => 0x0db0 + k), 0x0d80];
// A map before glMap defines it (GL 1.1, 5.1): order 1, domain [0, 1], one control point, the current value's initial one.
const MAP_DEFAULT = [[1, 1, 1, 1], [1], [0, 0, 1], [0], [0, 0], [0, 0, 0], [0, 0, 0, 1], [0, 0, 0], [0, 0, 0, 1]];
// GL_MAX_PIXEL_MAP_TABLE, Mesa's.
const MAX_PIXEL_MAP = 256;
// A colour component given as a signed integer, as a float (GL 1.1 table 2.6), and back (6.1.2), as Mesa's macros do.
const intToFloat = (i) => Math.fround((2 * i + 1) / 4294967295);
const floatToInt = (f) => Math.trunc(2147483647 * f) | 0;
const LIGHT_COLOUR = new Set([0x1200, 0x1201, 0x1202]);
// CURRENT_COLOR, CURRENT_RASTER_COLOR, LIGHT_MODEL_AMBIENT, FOG_COLOR: the glGet names whose value is a colour.
const COLOUR_STATE = new Set([0x8005, 0x0b00, 0x0b04, 0x0b53, 0x0b66, 0x0c22, 0x0b70, 0x0b73, 0x0bc2]);
// What glEnable acts on (the rest are named in CAP): texture generation, colour material.
const KNOWN_CAPS = new Set([...MAP_CAPS, 0x0b24, 0x0b42, 0x0de0, 0x0b90, 0x0b44, 0x0b50, 0x0b71, 0x0ba1, 0x0de1, 0x0be2, 0x0bc0, 0x0b60, 0x0c11, 0x8037, 0x0c60, 0x0c61, 0x0b57, 0x8861, 0x8513, 0x8620, 0x8804, 0x0bf2]);
/*
 * Every capability glEnable takes: Mesa 22's compatibility context (GL 4.5 and its extensions), asked number by
 * number from 0 to 0xffff (tools/oracle/gl-caps.c). Another is GL_INVALID_ENUM and changes nothing; one of these gl.js does not implement
 * is only said once (glEnable).
 */
const VALID_CAPS = new Set([...KNOWN_CAPS, 0x0b10, 0x0b20, 0x0b41, 0x0bd0, 0x0bf1, 0x0c62, 0x0c63, 0x2a01, 0x2a02,
  ...Array.from({ length: 8 }, (_, k) => 0x3000 + k), ...Array.from({ length: 8 }, (_, k) => 0x4000 + k), 0x803a, 0x806f, 0x8074, 0x8075, 0x8076, 0x8077,
  0x8078, 0x8079, 0x809d, 0x809e, 0x809f, 0x80a0, 0x80ab, 0x8242, 0x8457, 0x8458, 0x845e, 0x84f5, 0x8642, 0x8643, 0x864f, 0x884f, 0x8910,
  0x8920, 0x8c36, 0x8c89, 0x8d69, 0x8db9, 0x8e51, 0x8f9d, 0x9285, 0x92e0]);
/*
 * glPushAttrib's groups: the fields of the state each saves, and its enables. Texture units 1 and 2,
 * and the ENABLE group's every capability, are glPushAttrib's own (they are not plain fields).
 */
const TEXTURE_CAPS = [0x0de0, 0x0de1, 0x806f, 0x0c60, 0x0c61, 0x0c62, 0x0c63];
const ATTRIB_GROUPS = [
  [0x1, { fields: ['colour', 'normal', 'tex', 'raster'], caps: [] }],                                       // CURRENT
  [0x2, { fields: ['pointSize', 'pointMin', 'pointMax', 'pointAtten', 'coordReplace'], caps: [0x0b10, 0x8861] }],   // POINT
  [0x4, { fields: ['lineWidth', 'lineStipple'], caps: [0x0b20, 0x0b24] }],                                       // LINE
  [0x8, { fields: ['cullFace', 'frontFace', 'polyMode', 'polygonOffset'], caps: [0x0b44, 0x0b41, 0x0b42, 0x8037, 0x2a01, 0x2a02] }],  // POLYGON
  [0x10, { fields: ['polyStipple'], caps: [] }],                                                  // POLYGON_STIPPLE
  [0x20, { fields: ['pixelZoom', 'pixelTransfer'], caps: [] }],                                                    // PIXEL_MODE
  [0x40, { fields: ['shade', 'material', 'backMaterial', 'sceneAmbient', 'twoSide', 'localViewer', 'lights', 'colourMaterial', 'colourControl'],
    caps: [0x0b50, 0x0b57, 0x4000, 0x4001, 0x4002, 0x4003, 0x4004, 0x4005, 0x4006, 0x4007] }],      // LIGHTING
  [0x80, { fields: ['fog'], caps: [0x0b60] }],                                                    // FOG
  [0x100, { fields: ['depthFunc', 'depthMask', 'clearDepth'], caps: [0x0b71] }],                  // DEPTH_BUFFER
  [0x200, { fields: ['clearAccum'], caps: [] }],                                                  // ACCUM_BUFFER
  [0x400, { fields: ['stencilFunc', 'stencilOp', 'stencilWriteMask', 'clearStencil', 'stencilFuncBack', 'stencilOpBack', 'stencilWriteMaskBack'], caps: [0x0b90] }],   // STENCIL_BUFFER
  [0x800, { fields: ['viewport', 'depthRange'], caps: [] }],                                      // VIEWPORT
  [0x1000, { fields: ['mode', 'clipPlanes'], caps: [0x0ba1, 0x803a, 0x3000, 0x3001, 0x3002, 0x3003, 0x3004, 0x3005] }],   // TRANSFORM
  [0x4000, { fields: ['alphaFunc', 'alphaRef', 'blend', 'colorMask', 'clear', 'logicOp', 'drawBuffer'], caps: [0x0bc0, 0x0be2, 0x0bd0, 0x0bf2] }],   // COLOR_BUFFER
  [0x40000, { fields: ['bound', 'bound3D', 'envMode', 'combine', 'texGen', 'activeUnit', 'bound1D'], caps: TEXTURE_CAPS }],   // TEXTURE (units 1, 2: glPushAttrib)
  [0x80000, { fields: ['scissor'], caps: [0x0c11] }],                                             // SCISSOR
  [0x10000, { fields: ['grid1', 'grid2'], caps: MAP_CAPS }],
  [0x20000, { fields: ['listBase'], caps: [] }],                                                  // LIST                                      // EVAL
];
/*
 * The immediate-mode spellings (GL 1.1 2.7, GL 1.3 2.7's glMultiTexCoord): each family's component
 * counts and types, with and without v. A type: its C scalar (T's name), its size, the DataView getter
 * a v form reads it with, and how a COLOUR or a NORMAL of it becomes a float (GL 1.1 Table 2.6, as
 * Mesa's BYTE_TO_FLOAT and the rest have it: a signed c maps to (2c + 1) / (2^n - 1)). The integer is narrowed to its type first: an unsigned int arrives as a
 * negative JS number. A position or a
 * texture coordinate is the number itself, made a float as Mesa's entry points make it.
 */
// The guest interface's reader for each component type.
const READER = { getInt8: 'gets8', getUint8: 'get8', getInt16: 'gets16', getUint16: 'get16', getInt32: 'gets32', getUint32: 'get32', getFloat32: 'getf32', getFloat64: 'getf64' };
const IMM_TYPES = {
  b: ['SCHAR', 1, 'getInt8', (c) => (2 * (c << 24 >> 24) + 1) / 255], s: ['SHORT', 2, 'getInt16', (c) => (2 * (c << 16 >> 16) + 1) / 65535],
  i: ['INT', 4, 'getInt32', (c) => (2 * (c | 0) + 1) / 4294967295], f: ['FLOAT', 4, 'getFloat32', (c) => c],
  d: ['DOUBLE', 8, 'getFloat64', Math.fround], ub: ['UCHAR', 1, 'getUint8', (c) => (c & 0xff) / 255],
  us: ['USHORT', 2, 'getUint16', (c) => (c & 0xffff) / 65535], ui: ['UINT', 4, 'getUint32', (c) => (c >>> 0) / 4294967295],
};
const IMM_FAMILIES = [
  ['glVertex', [2, 3, 4], 'sifd'], ['glColor', [3, 4], ['b', 's', 'i', 'f', 'd', 'ub', 'us', 'ui']], ['glTexCoord', [1, 2, 3, 4], 'sifd'],
  ['glNormal', [3], 'bsifd'], ['glMultiTexCoord', [1, 2, 3, 4], 'sifd'], ['glMultiTexCoordARB', [1, 2, 3, 4], 'sifd'],
  ['glRasterPos', [2, 3, 4], 'sifd'], ['glWindowPos', [2, 3], 'sifd'],
];
/** Every spelling: { name, family, n, t, v }. glMultiTexCoordARB's names end in ARB (glMultiTexCoord2fARB). */
const immediateForms = () => IMM_FAMILIES.flatMap(([family, counts, types]) => counts.flatMap((n) => [...types].flatMap((t) => [false, true].map((v) => {
  const base = family.replace(/ARB$/, '');
  return { name: `${base}${n}${t}${v ? 'v' : ''}${family.endsWith('ARB') ? 'ARB' : ''}`, family: base, n, t, v };
}))));
/*
 * GL_TEXTURE_1D: a 1D texture is kept as a 2D one a texel high, its t wrap REPEAT whatever is asked, so
 * that any t samples its one row. Its default object (texture name 0 of that target) is this key.
 */
const D1 = -2, TEX1D = 0x0de0;
const ARRAY = { 0x8074: 'vertex', 0x8075: 'normal', 0x8076: 'color', 0x8078: 'tex' };
// The size of one component of an array, by its type (GL_BYTE .. GL_FLOAT, GL_DOUBLE).
const TYPE_BYTES = { 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x140a: 8 };
/*
 * glInterleavedArrays' formats, GL_V2F (0x2a20) to GL_T4F_C4F_N3F_V4F (0x2a2d): the components of the texture
 * coordinate, colour, normal and vertex, which lie in that order in an element; 'ub' is a colour of four bytes.
 */
const INTERLEAVED = [[0, 0, 0, 2], [0, 0, 0, 3], [0, 'ub', 0, 2], [0, 'ub', 0, 3], [0, 3, 0, 3], [0, 0, 3, 3], [0, 4, 3, 3],
  [2, 0, 0, 3], [4, 0, 0, 4], [2, 'ub', 0, 3], [2, 3, 0, 3], [2, 0, 3, 3], [2, 4, 3, 3], [4, 4, 3, 4]];
/*
 * What glGetString(GL_EXTENSIONS) names: GL_EXT_compiled_vertex_array always, and those a TARGET asks
 * for (its env's gl.extensions) from the ones implemented here, entry points under their ARB names.
 * Not advertised by default: a program that sees GL_ARB_multitexture may want what is not here --
 * Quake II and III take glMultiTexCoord2fARB and two units from it -- and would change its path.
 */
const EXTENSIONS = 'GL_EXT_compiled_vertex_array';
export const OPTIONAL_EXTENSIONS = new Set(['GL_ARB_texture_env_add', 'GL_EXT_texture_env_add', 'GL_ARB_multitexture', 'GL_ARB_vertex_buffer_object', 'GL_ARB_point_parameters', 'GL_ARB_point_sprite',
  // GL 1.3's combiner under its ARB names, with DOT3; cube maps; and the two program extensions (glarb.js), which
  // draw on the WebGL rasteriser only
  'GL_ARB_texture_env_combine', 'GL_ARB_texture_env_dot3', 'GL_ARB_texture_cube_map', 'GL_ARB_vertex_program', 'GL_ARB_fragment_program']);
// Capabilities that belong to a texture unit (2D texturing, coordinate generation).
const UNIT_CAPS = new Set([0x0de1, 0x0c60, 0x0c61, 0x0c62, 0x0c63, 0x8513]);
const FLAT = 0x1d00, CCW = 0x0901, BACK = 0x0405, FRONT = 0x0404, FRONT_AND_BACK = 0x0408;
const POINT = 0x1b00, LINE = 0x1b01, FILL = 0x1b02;
const PNAME = { AMBIENT: 0x1200, DIFFUSE: 0x1201, SPECULAR: 0x1202, POSITION: 0x1203, EMISSION: 0x1600, SHININESS: 0x1601, AMBIENT_AND_DIFFUSE: 0x1602 };
const RENDER = 0x1c00, FEEDBACK = 0x1c01, SELECT = 0x1c02;   // glRenderMode
const LIGHT_MODEL = { LOCAL_VIEWER: 0x0b51, TWO_SIDE: 0x0b52, AMBIENT: 0x0b53 };
const COMPILE_AND_EXECUTE = 0x1301;
const TEX = {
  MAG: 0x2800, MIN: 0x2801, WRAP_S: 0x2802, WRAP_T: 0x2803,
  NEAREST: 0x2600, LINEAR: 0x2601, NN: 0x2700, LN: 0x2701, NL: 0x2702, LL: 0x2703,
  REPEAT: 0x2901, CLAMP: 0x2900, CLAMP_TO_EDGE: 0x812f, MIRRORED: 0x8370,
  ENV_MODE: 0x2200, MODULATE: 0x2100, REPLACE: 0x1e01, DECAL: 0x2101, COMBINE: 0x8570, ADD: 0x0104, BLEND: 0x0be2,
};
// What glTexParameter takes for a minifying filter and a wrap (GL_CLAMP_TO_BORDER sampled as CLAMP_TO_EDGE); another is GL_INVALID_ENUM.
const MIN_FILTERS = new Set([TEX.NEAREST, TEX.LINEAR, TEX.NN, TEX.LN, TEX.NL, TEX.LL]);
const WRAPS = new Set([TEX.REPEAT, TEX.CLAMP, TEX.CLAMP_TO_EDGE, TEX.MIRRORED, 0x812d]);
// glBlendEquation's: FUNC_ADD, MIN, MAX, FUNC_SUBTRACT, FUNC_REVERSE_SUBTRACT.
const BLEND_EQ = new Set([0x8006, 0x8007, 0x8008, 0x800a, 0x800b]);
/*
 * ARB_multitexture: FOUR UNITS. Unit 0's state is where it always was (s.bound, s.envMode, s.texGen,
 * s.tex, s.arrays.tex, s.stacks[GL_TEXTURE], its enables in s.caps), so a program that uses one unit
 * runs the code it ran before; units 1 to 3 keep theirs in s.units[k], and every command that acts
 * on "the active unit" goes there when that is not 0. A fragment then goes through each enabled unit
 * in turn, the colour one gives being the PREVIOUS the next one takes (GL 1.3, 3.8.13).
 */
const UNITS = 4;
/*
 * The units a texture can be bound to: UNITS for the fixed function, which samples only those, and the
 * eight an ARB fragment program addresses (glarb.js; Doom 3's interaction program samples seven).
 */
const PROGRAM_UNITS = 8;
// The 16-bit packed texel types: the format each packs, its components' widths from the high bits down.
const PACKED = { 0x8363: { format: 0x1907, bits: [5, 6, 5] }, 0x8033: { format: 0x1908, bits: [4, 4, 4, 4] }, 0x8034: { format: 0x1908, bits: [5, 5, 5, 1] } };
const CUBE_MAP = 0x8513, CUBE_FACE0 = 0x8515;
const isCubeFace = (target) => target >= CUBE_FACE0 && target < CUBE_FACE0 + 6;
/*
 * GL_COMBINE (GL 1.3, ARB_texture_env_combine): each unit's function of up to three arguments, each a
 * source (its texture, the constant colour, the primary colour, the previous unit's) through an operand
 * (the colour, its alpha, or one minus either), separately for RGB and alpha, scaled and clamped.
 * Neverball's ball shadow is two of them. The defaults are the specification's.
 */
const COMBINE_FN = { 0x1e01: 0, 0x2100: 1, 0x0104: 2, 0x8574: 3, 0x8575: 4, 0x84e7: 5, 0x86ae: 6, 0x86af: 7 };   // REPLACE MODULATE ADD ADD_SIGNED INTERPOLATE SUBTRACT DOT3_RGB DOT3_RGBA
const COMBINE_SRC = { 0x1702: 0, 0x8576: 1, 0x8577: 2, 0x8578: 3 };                          // TEXTURE CONSTANT PRIMARY_COLOR PREVIOUS
const COMBINE_OP = { 0x300: 0, 0x301: 1, 0x302: 2, 0x303: 3 };                               // SRC_COLOR, 1 - it, SRC_ALPHA, 1 - it
const newCombine = () => ({
  rgb: 0x2100, alpha: 0x2100, srcRGB: [0x1702, 0x8578, 0x8576], srcA: [0x1702, 0x8578, 0x8576],
  opRGB: [0x300, 0x300, 0x302], opA: [0x302, 0x302, 0x302], scaleRGB: 1, scaleA: 1, colour: [0, 0, 0, 0],
});
const FMT = { ALPHA: 0x1906, RGB: 0x1907, RGBA: 0x1908, LUMINANCE: 0x1909, LUMINANCE_ALPHA: 0x190a, INTENSITY: 0x8049, COLOR_INDEX: 0x1900 };
const FOG = { MODE: 0x0b65, DENSITY: 0x0b62, START: 0x0b63, END: 0x0b64, COLOR: 0x0b66, LINEAR: 0x2601, EXP: 0x0800, EXP2: 0x0801 };

const ident = () => { const m = new Float64Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; };
function mul(a, b) {                        // column-major a * b
  const r = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + row] * b[c * 4 + k];
    r[c * 4 + row] = s;
  }
  return r;
}
const xform = (m, x, y, z, w) => [
  m[0] * x + m[4] * y + m[8] * z + m[12] * w, m[1] * x + m[5] * y + m[9] * z + m[13] * w,
  m[2] * x + m[6] * y + m[10] * z + m[14] * w, m[3] * x + m[7] * y + m[11] * z + m[15] * w];
/** The inverse transpose of m's upper 3x3, as a 9-array (row-major), for normals. */
function normalMatrix(m) {
  const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const D = -(b * i - c * h), E = a * i - c * g, F = -(a * h - b * g);
  const G = b * f - c * e, H = -(a * f - c * d), I = a * e - b * d;
  const det = a * A + b * B + c * C || 1;
  return [A / det, B / det, C / det, D / det, E / det, F / det, G / det, H / det, I / det];
}
function invert4(m) {
  const a = Array.from(m), r = Array.from(ident());
  for (let c = 0; c < 4; c++) {
    let p = c;
    for (let k = c + 1; k < 4; k++) if (Math.abs(a[c * 4 + k]) > Math.abs(a[c * 4 + p])) p = k;
    if (a[c * 4 + p] === 0) return r;               // singular: GL leaves the result undefined
    for (let j = 0; j < 4; j++) { [a[j * 4 + c], a[j * 4 + p]] = [a[j * 4 + p], a[j * 4 + c]]; [r[j * 4 + c], r[j * 4 + p]] = [r[j * 4 + p], r[j * 4 + c]]; }
    const d = a[c * 4 + c];
    for (let j = 0; j < 4; j++) { a[j * 4 + c] /= d; r[j * 4 + c] /= d; }
    for (let k = 0; k < 4; k++) {
      if (k === c) continue;
      const f = a[c * 4 + k];
      for (let j = 0; j < 4; j++) { a[j * 4 + k] -= f * a[j * 4 + c]; r[j * 4 + k] -= f * r[j * 4 + c]; }
    }
  }
  return r;
}
const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
/** The eight comparison functions, shared by the alpha and depth tests (their enums coincide). */
const compare = (fn, a, b) => {
  switch (fn) {
    case 0x200: return false; case 0x201: return a < b; case 0x202: return a === b; case 0x203: return a <= b;
    case 0x204: return a > b; case 0x205: return a !== b; case 0x206: return a >= b; default: return true;
  }
};
/** The base internal format a texture's internalformat names, and so which components the environment uses. */
/*
 * ARB_texture_float's RGBA16F/RGB16F and RGBA32F/RGB32F (kindernoiser, 2007): on the WebGL path real
 * half-float and float textures, which a framebuffer object can render into (EXT_color_buffer_float);
 * the software rasteriser keeps its 8-bit texels, values outside [0, 1] clamped.
 */
const floatFormat = (internal) => (internal === 0x881a || internal === 0x881b ? 'half' : internal === 0x8814 || internal === 0x8815 ? 'float' : null);
/** GL 1.3's generic compressed formats, by the base format a driver that does not compress stores them as. */
const GENERIC_COMPRESSED = { 0x84e9: FMT.ALPHA, 0x84ea: FMT.LUMINANCE, 0x84eb: FMT.LUMINANCE_ALPHA, 0x84ec: FMT.INTENSITY, 0x84ed: FMT.RGB, 0x84ee: FMT.RGBA };
/*
 * ARB_depth_texture: a level of depths is a float level (L.floats, RGBA) with the depth in the components
 * GL_DEPTH_TEXTURE_MODE names, 0 or 1 in the others, so that every sampler reads it as the texture of that
 * base format. L.data stays the nearest bytes, for what reads those.
 */
const isDepthFormat = (internal) => internal === 0x1902 || (internal >= 0x81a5 && internal <= 0x81a7);
const DEPTH_TEXEL = { [FMT.LUMINANCE]: [1, 1, 1, 0], [FMT.INTENSITY]: [1, 1, 1, 1], [FMT.ALPHA]: [0, 0, 0, 1] };   // where the depth goes
function depthLevel(w, h, internal, mode, depths = null) {
  const L = { w, h, data: new Uint8Array(w * h * 4), internal, float: 'float', floats: new Float32Array(w * h * 4), depth: true };
  for (let i = 0; i < w * h; i++) putDepth(L, i, depths ? depths[i] : 0, mode);
  return L;
}
function putDepth(L, i, d, mode) {
  const to = DEPTH_TEXEL[mode];
  for (let k = 0; k < 4; k++) {
    const v = to[k] ? d : k === 3 ? 1 : 0;
    L.floats[4 * i + k] = v; L.data[4 * i + k] = Math.round(v * 255);
  }
}
function baseFormat(internal, depthMode = FMT.LUMINANCE) {
  if (isDepthFormat(internal)) internal = depthMode;
  switch (internal) {
    // GL 1.1's sized formats (table 3.16) by their base: the texels are kept at 8 bits a component here
    case 1: case FMT.LUMINANCE: case 0x803f: case 0x8040: case 0x8041: case 0x8042: return 'L';
    case 2: case FMT.LUMINANCE_ALPHA: case 0x8043: case 0x8044: case 0x8045: case 0x8046: case 0x8047: case 0x8048: return 'LA';
    case 3: case FMT.RGB: case 0x2a10: case 0x804f: case 0x8050: case 0x8051: case 0x8052: case 0x8053: case 0x8054: return 'RGB';
    case 4: case FMT.RGBA: case 0x8055: case 0x8056: case 0x8057: case 0x8058: case 0x8059: case 0x805a: case 0x805b: case 0x881a: case 0x8814: return 'RGBA';
    case 0x881b: case 0x8815: return 'RGB';
    case FMT.ALPHA: case 0x803b: case 0x803c: case 0x803d: case 0x803e: return 'A';
    case FMT.INTENSITY: case 0x804a: case 0x804b: case 0x804c: case 0x804d: return 'I';
    default: throw new Error(`gl: texture internal format 0x${internal.toString(16)}`);
  }
}

/*
 * `version` is what glGetString(GL_VERSION) says. A program may pick its path by it -- Mesa's texobj
 * uses texture objects on "1.1" and display lists otherwise -- so a gate can ask for either, as
 * MESA_GL_VERSION_OVERRIDE does on the reference side.
 * `ptrSize` is the width of a pointer IN THE PROGRAM's memory, 4 (PRISM's ILP32) or 8 (an LP64 guest,
 * MIRAGE's x86-64 Linux): what an entry point that takes an array of pointers -- glShaderSource's
 * strings -- steps by. A pointer passed as an argument arrives as a number either way.
 */
export function installGL(M, { onFrame = null, backend = 'soft', version = '1.1 PRISM', onLost = null, extensions = [], tnl = true, ptrSize = 4 } = {}) {
  if (ptrSize !== 4 && ptrSize !== 8) throw new Error(`gl: ptrSize ${ptrSize}`);
  for (const e of extensions) if (!OPTIONAL_EXTENSIONS.has(e)) throw new Error(`gl: extension ${e} is not implemented`);
  const vertexPrograms = extensions.includes('GL_ARB_vertex_program');   // see vertexWork
  const extensionString = [EXTENSIONS, ...extensions].join(' ');
  // Every GL 1.1 entry point gl.h declares, implemented here or not: what a libGL opened with dlopen
  // exports (src/env/dl.js), as opengl32.dll does for GetProcAddress (src/env/opengl32.c).
  M.glNames = new Set([...GL_H.matchAll(/\b(gl[A-Z]\w*)\s*\(/g)].map((m) => m[1]));
  const drawSeen = [], drawStamp = [];      // glDrawElements' vertex per index (see there)
  let drawGen = 0;
  let gpuCache = null;
  // While a point, a bitmap or pixels are drawn as triangles: the polygon stipple is not theirs.
  let notPolygon = 0;
  const noStipple = (st) => (st.stipple ? { ...st, stipple: '' } : st);
  const polyStipple = () => (!notPolygon && s.caps.has(0x0b42) ? s.polyStipple : null);                      // gpuState until a command that is not a vertex runs (see exec)
  let webgl = null;                         // the WebGL2 rasteriser when backend is 'webgl' (makeWebGL)
  const G = guestOf(M);
  const bytesAt = (p, n) => G.view(p, n) ?? G.copyIn(p, n);      // guest bytes, to read now
  // The texts glGetString has given, one set an address space.
  const strings = perSpace(G, () => new Map());
  /*
   * A BUFFER OBJECT'S STORAGE is not the program's memory: Craft for Windows holds 400 MB of buffers, and WebGL
   * has a copy of its own. It is a Uint8Array here, at an ADDRESS above any pointer -- STORE for the first
   * buffer, STORE more for each -- so that an array's pointer is one number wherever the array is, and what
   * reads arrays (arrayAt, arrayBytes, indexReader) tells the two apart. The address outlives glBufferData, and
   * past the end of the storage is zeros.
   */
  const STORE = 2 ** 32;
  const stores = [null], freeStores = [];
  const newBuffer = () => {
    const slot = freeStores.pop() ?? stores.length;
    return stores[slot] = { slot, at: STORE * slot, usage: 0x88e4, bytes: new Uint8Array(0), view: new DataView(new ArrayBuffer(0)), gen: 0, lo: Infinity, hi: 0 };
  };
  const dropBuffer = (b) => { stores[b.slot] = null; freeStores.push(b.slot); };
  // `n` bytes from p, a copy in an ArrayBuffer of its own.
  const arrayBytes = (p, n) => {
    if (p < STORE) return G.copyIn(p, n);
    const out = new Uint8Array(n), from = p % STORE;
    out.set((stores[Math.floor(p / STORE)]?.bytes ?? out).subarray(from, from + n));
    return out;
  };
  const NO_BYTES = new DataView(new ArrayBuffer(8));
  /*
   * Element i of an index array of `count`: read where it is when the guest has one flat buffer, from one copy
   * of the whole array where it has not.
   */
  const indexReader = (ptr, size, count) => {
    if (G.flat && ptr < STORE) return size === 4 ? (i) => G.get32(ptr + 4 * i) : size === 2 ? (i) => G.get16(ptr + 2 * i) : (i) => G.get8(ptr + i);
    const b = arrayBytes(ptr, count * size), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return size === 4 ? (i) => v.getUint32(4 * i, true) : size === 2 ? (i) => v.getUint16(2 * i, true) : (i) => b[i];
  };
  const f32 = (p, n) => Array.from({ length: n }, (_, k) => G.getf32(p + 4 * k));
  const material = () => ({ ambient: [0.2, 0.2, 0.2, 1], diffuse: [0.8, 0.8, 0.8, 1], specular: [0, 0, 0, 1], emission: [0, 0, 0, 1], shininess: 0 });
  const light = () => ({ ambient: [0, 0, 0, 1], diffuse: [0, 0, 0, 1], specular: [0, 0, 0, 1], position: [0, 0, 1, 0],
    spotDirection: [0, 0, -1], spotExponent: 0, spotCutoff: 180 });
  // A texture unit other than 0: its binding, environment, coordinate generation, matrix stack, enables,
  // current coordinate (s, t, r, q) and coordinate array.
  const newUnit = () => ({
    bound: 0, boundCube: 0, envMode: TEX.MODULATE, combine: newCombine(),
    texGen: [{ mode: 0x2400, object: [1, 0, 0, 0], eye: [1, 0, 0, 0] }, { mode: 0x2400, object: [0, 1, 0, 0], eye: [0, 1, 0, 0] },
      { mode: 0x2400, object: [0, 0, 0, 0], eye: [0, 0, 0, 0] }, { mode: 0x2400, object: [0, 0, 0, 0], eye: [0, 0, 0, 0] }],   // S T R Q
    matrix: [ident()], caps: new Set(), coord: [0, 0, 0, 1], array: { on: false },
  });
  const newTexture = () => ({ levels: [], base: 'RGBA', min: TEX.NL, mag: TEX.LINEAR, wrapS: TEX.REPEAT, wrapT: TEX.REPEAT, wrapR: TEX.REPEAT, gpu: null, dirty: true,
    baseLevel: 0, maxLevel: 1000 });   // GL_TEXTURE_BASE_LEVEL, GL_TEXTURE_MAX_LEVEL (GL 1.2)
  /*
   * GL_TEXTURE_3D (GL 1.2) is a second binding beside GL_TEXTURE_2D, with its own default object. Only
   * a GLSL program samples it (a sampler3D, on the WebGL path): the fixed function's 3D texturing is
   * not implemented, and enabling it says so (glEnable).
   */
  const TEX3D = 0x806f, WRAP_R = 0x8072;
  /*
   * GL_GENERATE_MIPMAP (GL 1.4, SGIS_generate_mipmap): a texture object's flag that makes every write
   * to its level 0 make the levels below again. Each level is the one above halved in every dimension
   * greater than 1, each texel the rounded mean of the 2, 4 or 8 above it -- the box filter Mesa uses.
   * They start below the base level and stop at the maximum one; the levels outside stay as given.
   */
  const GENERATE_MIPMAP = 0x8191;
  function generateMipmaps(t) {
    let A = t.levels[t.baseLevel], lv = t.baseLevel + 1;
    for (; lv <= t.maxLevel && (A.w > 1 || A.h > 1 || (A.d ?? 1) > 1); lv++) {
      const w = Math.max(1, A.w >> 1), h = Math.max(1, A.h >> 1), d = Math.max(1, (A.d ?? 1) >> 1);
      const sx = A.w > 1 ? 2 : 1, sy = A.h > 1 ? 2 : 1, sz = (A.d ?? 1) > 1 ? 2 : 1, n = sx * sy * sz;
      const data = new Uint8Array(w * h * d * 4), S = A.data;
      for (let z = 0; z < d; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        for (let k = 0; k < 4; k++) {
          let sum = 0;
          for (let c = 0; c < sz; c++) for (let b = 0; b < sy; b++) for (let a = 0; a < sx; a++) {
            sum += S[(((z * sz + c) * A.h + y * sy + b) * A.w + x * sx + a) * 4 + k];
          }
          data[((z * h + y) * w + x) * 4 + k] = Math.floor((sum + (n >> 1)) / n);
        }
      }
      A = t.levels[lv] = A.d ? { w, h, d, data } : { w, h, data };
    }
    if (lv <= t.maxLevel) t.levels.length = lv;
    t.dirty = true;
  }
  // After a write to a level: the chain made again when it was the base level of a texture that asks for it.
  const written = (t, level) => { if (level === t.baseLevel && t.generate) generateMipmaps(t); };
  /*
   * A GPU-owned texture's mipmap levels as this side keeps them: their sizes, for complete(), with
   * texels left as they were (stale: the GPU's are the texture's). An array is reused while its size
   * holds, so a texture copied and mipmapped every frame allocates nothing.
   */
  function gpuMipLevels(t) {
    let { w, h } = t.levels[t.baseLevel], lv = t.baseLevel;
    while (lv < t.maxLevel && (w > 1 || h > 1)) {
      w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); lv++;
      const L = t.levels[lv];
      if (!L || L.w !== w || L.h !== h || L.float || L.d) t.levels[lv] = { w, h, data: new Uint8Array(w * h * 4) };
    }
    if (lv < t.maxLevel) t.levels.length = lv + 1;
  }
  const newState = () => ({
    width: 0, height: 0, color: null, depth: null,
    viewport: [0, 0, 0, 0], clear: [0, 0, 0, 0], clearDepth: 1,
    mode: MODELVIEW, stacks: { [MODELVIEW]: [ident()], [PROJECTION]: [ident()], [TEXTURE_MATRIX]: [ident()] },
    caps: new Set(), shade: 0x1d01, frontFace: CCW, cullFace: BACK, polyMode: [FILL, FILL],
    normal: [0, 0, 1], colour: [1, 1, 1, 1], tex: [0, 0],
    material: material(), backMaterial: material(),
    sceneAmbient: [0.2, 0.2, 0.2, 1], twoSide: false, localViewer: false,
    lights: Array.from({ length: 8 }, (_, k) => {
      const l = light();
      if (k === 0) { l.diffuse = [1, 1, 1, 1]; l.specular = [1, 1, 1, 1]; }
      return l;
    }),
    depthFunc: 0x201, depthMask: true, depthRange: [0, 1],
    alphaFunc: 0x207, alphaRef: 0, blend: [1, 0, 1, 0], blendEq: [0x8006, 0x8006],   // src/dst RGB, src/dst alpha; FUNC_ADD
    blendColour: [0, 0, 0, 0], sampleCoverage: [1, 0],
    envMode: TEX.MODULATE, combine: newCombine(),
    fog: { mode: FOG.EXP, density: 1, start: 0, end: 1, colour: [0, 0, 0, 0] },
    textures: new Map([[0, newTexture()], [D1, { ...newTexture(), oneD: true }]]), bound: 0, nextTexture: 1, genTextures: new Set(),
    bound3D: 0, default3D: newTexture(),
    arrays: { vertex: { on: false }, color: { on: false }, tex: { on: false }, normal: { on: false } },
    // glTexGen: per coordinate (s, t) its mode and object plane; the caps TEXTURE_GEN_S/T turn it on.
    texGen: [{ mode: 0x2400, object: [1, 0, 0, 0], eye: [1, 0, 0, 0] }, { mode: 0x2400, object: [0, 1, 0, 0], eye: [0, 1, 0, 0] },
      { mode: 0x2400, object: [0, 0, 0, 0], eye: [0, 0, 0, 0] }, { mode: 0x2400, object: [0, 0, 0, 0], eye: [0, 0, 0, 0] }],   // S T R Q
    unpackAlign: 4, packAlign: 4,
    // glPixelTransfer (GL 1.1 3.6.3): each RGBA component of an unpacked image times its scale plus its bias
    pixelTransfer: { scale: [1, 1, 1, 1], bias: [0, 0, 0, 0], depthScale: 1, depthBias: 0 },
    // glLogicOp's operation, applied in place of blending while GL_COLOR_LOGIC_OP is on (4.1.9)
    logicOp: 0x1503,
    // glDrawBuffer and glReadBuffer, a double-buffered window's initial BACK (see glFlush)
    drawBuffer: 0x0405, readBuffer: 0x0405,
    // GL_UNPACK_ROW_LENGTH, _SKIP_ROWS, _SKIP_PIXELS (GL 1.1 table 3.1): where the client image's rows start.
    unpackRowLength: 0, unpackSkipRows: 0, unpackSkipPixels: 0,
    // The stencil buffer exists only when the window asked for one (glut.js: GLUT_STENCIL); with no
    // stencil bits the test passes and nothing is written (GL 1.1 4.1.4).
    stencilBits: 0, stencil: null,
    // The accumulation buffer, when the window asked for one (glut.js: GLUT_ACCUM): the window's own.
    accumBits: 0, clearAccum: [0, 0, 0, 0],
    // The masks start at Mesa's 0xff: all of the 8 bits there can be (GL 2.0 table 6.21 says all ones).
    stencilFunc: [0x207, 0, 0xff], stencilOp: [0x1e00, 0x1e00, 0x1e00], stencilWriteMask: 0xff, clearStencil: 0,
    // The back faces' (GL 2.0, 4.1.5): the front's but where glStencil*Separate set them apart.
    stencilFuncBack: [0x207, 0, 0xff], stencilOpBack: [0x1e00, 0x1e00, 0x1e00], stencilWriteMaskBack: 0xff,
    colourMaterial: { face: 0x0408, mode: 0x1602 },    // GL_FRONT_AND_BACK, GL_AMBIENT_AND_DIFFUSE
    unknownCaps: new Set(),
    scissor: [0, 0, 0, 0], pointSize: 1, lineWidth: 1,
    // ARB_point_parameters: the size's clamp and its attenuation with eye distance (a + b d + c d^2);
    // ARB_point_sprite's COORD_REPLACE gives each point's fragments texture coordinates across it.
    pointMin: 0, pointMax: 64, pointAtten: [1, 0, 0], coordReplace: false,
    // ARB_multitexture: the selected server and client units; units 1 to 3 (see UNITS).
    activeUnit: 0, clientUnit: 0, units: Array.from({ length: PROGRAM_UNITS }, (_, k) => (k ? newUnit() : null)),
    boundCube: 0,                          // unit 0's GL_TEXTURE_CUBE_MAP (the others': units[k].boundCube)
    vertexProgramLoaded: false,             // an ARB vertex program was ever given (glarb.js; see vertexWork)
    // ARB_vertex_buffer_object: a buffer is a block of the program's own memory, so an array pointer
    // into a bound buffer is an ordinary pointer once its base is added -- the arrays, glDrawArrays
    // and glDrawElements read it unchanged. id -> { ptr, size }; the two bindings by target.
    buffers: new Map(), nextBuffer: 1, arrayBuffer: 0, elementBuffer: 0,
    // Framebuffer objects: id -> its attachments; renderbuffers: id -> their storage. The draw and the
    // read framebuffer, 0 the window's (whose buffers `win` keeps while another is bound).
    fbos: new Map(), nextFbo: 1, rbs: new Map(), nextRb: 1, boundRb: 0, drawFbo: 0, readFbo: 0, win: null,
    // The current raster position (GL 1.1 2.12): its window coordinates and what a vertex there carries.
    raster: { valid: true, x: 0, y: 0, z: 0, colour: [1, 1, 1, 1], tex: [0, 0], tex1: null, tex2: null, tex3: null, eyeZ: 0 },
    // glRenderMode's, and the selection and feedback buffers it writes when it is not GL_RENDER.
    renderMode: RENDER,
    select: { buf: 0, size: 0, count: 0, hits: 0, names: [], hit: false, min: 1, max: 0 },
    feedback: { buf: 0, size: 0, type: 0, count: 0 },
    // The evaluators: target -> { u1, u2, uorder, (v1, v2, vorder), points }; the grids of glMapGrid.
    maps: new Map(), grid1: { n: 1, u1: 0, u2: 1 }, grid2: { nu: 1, u1: 0, u2: 1, nv: 1, v1: 0, v2: 1 },
    // glListBase; glLineStipple's factor and pattern; glPolygonStipple's 32 rows, bit 31 the leftmost
    // pixel; glPixelZoom; the GL_TEXTURE_1D binding (its default object is D1) and GL_PROXY_TEXTURE_2D.
    listBase: 0, lineStipple: { factor: 1, pattern: 0xffff }, polyStipple: new Array(32).fill(0xffffffff), pixelZoom: [1, 1],
    bound1D: D1, proxy2D: [],
    colorMask: [true, true, true, true], polygonOffset: [0, 0], clipPlanes: [null, null, null, null, null, null],
    prim: null, verts: [],
    lists: new Map(), nextList: 1, recording: null, recordMode: 0,
    stats: { triangles: 0, culled: 0, clipped: 0, fragments: 0, gpuDraws: 0 },
    // The colour index state an RGBA window keeps and does not draw with, the edge flag, and the ten pixel maps (GL 1.1 tables 6.5, 6.17).
    index: 1, clearIndex: 0, indexMask: 0xffffffff, edgeFlag: true, pixelMaps: Array.from({ length: 10 }, () => [0]),
  });
  const s = newState();
  const glsl = makeGLSL(M, { ptrSize });
  const arb = makeArbPrograms({
    s, M, gpuState: () => gpuState(), rasterState: () => rasterState(), triangleIndices: (...a) => triangleIndices(...a), elementTriangles: (...a) => elementTriangles(...a), arrayRun: (...a) => arrayRun(...a),
    layout: (...a) => layout(...a), inBuffer: (p) => inBuffer(p), arrayBytes, webgl: () => webgl,
    upload: (id, t) => (t.cube ? webgl.uploadCube(id, t) : webgl.upload(id, t)),
    mul, invert4, MODELVIEW, PROJECTION, TEXTURE_MATRIX, CULL_FACE: CAP.CULL_FACE,
  });                 // shaders and programs (src/env/glsl.js)
  // The stack a matrix command acts on: GL_TEXTURE's is the active unit's.
  const stackOf = (mode) => (mode === TEXTURE_MATRIX && s.activeUnit ? s.units[s.activeUnit].matrix : s.stacks[mode]);
  const top = () => { const st = stackOf(s.mode); return st[st.length - 1]; };
  const setTop = (m) => { const st = stackOf(s.mode); st[st.length - 1] = m; };
  // The 2D texture bound to the ACTIVE unit, which glTexImage2D and glTexParameter act on.
  const texture = () => s.textures.get(s.activeUnit ? s.units[s.activeUnit].bound : s.bound);
  const xunit = () => (s.activeUnit ? s.units[s.activeUnit] : null);
  const clientTex = () => (s.clientUnit ? s.units[s.clientUnit].array : s.arrays.tex);
  const texture3D = () => (s.bound3D ? s.textures.get(s.bound3D) : s.default3D);
  /*
   * A CUBE MAP (ARB_texture_cube_map) is one texture object of six faces, each with its own levels; the
   * object's own `levels` are face 0's, which is what the completeness and size questions read.
   */
  const newCube = () => { const faces = Array.from({ length: 6 }, () => ({ levels: [] })); return { ...newTexture(), cube: true, faces, levels: faces[0].levels }; };
  const cubeTexture = () => s.textures.get(s.activeUnit ? s.units[s.activeUnit].boundCube : s.boundCube);
  const targetTexture = (target) => (target === TEX3D ? texture3D() : target === TEX1D ? s.textures.get(s.bound1D)
    : target === CUBE_MAP || isCubeFace(target) ? cubeTexture() : texture());
  // The texture unit 0's fixed function samples: the 2D one if enabled, else the 1D one, else none.
  const unit0 = () => (s.caps.has(CAP.TEXTURE_2D) ? s.bound : s.caps.has(TEX1D) ? s.bound1D : null);
  /*
   * GL_TEXTURE_CUBE_MAP enabled on unit 0 outranks its 2D and 1D targets (ARB_texture_cube_map), and the
   * fixed function then samples the cube by the coordinate's (s, t, r) after the texture matrix: Doom 3
   * draws its skies so (draw_common.cpp, TG_SKYBOX_CUBE). Only the WebGL path's shader-transformed
   * programs draw it; elsewhere the draw is refused rather than drawn untextured.
   */
  // Under an ARB program the cube is the program's to sample (glarb.js), the normalisation cube map Doom
  // 3 leaves enabled through its light passes among them.
  const cubeUnit0 = () => s.caps.has(CUBE_MAP) && !glsl.current() && !arb.active();
  /*
   * Component k of element i of array a, as glArrayElement reads it -- defined once, not per element.
   * Every type GL 1.1 allows an array (2.8): bytes, shorts and ints, signed or not, floats and
   * doubles. A colour or a normal of an integer type is NORMALIZED (2.13, Table 2.6: the largest
   * value is 1.0, a signed one maps -max-1..max onto -1..1); a position or a texture coordinate
   * is the number itself. Neverball's interface sends GL_SHORT positions, read as floats before.
   */
  function arrayAt(a, i, k, norm) {
    // The component size and the element step are the array's own (layout(), when it was given).
    const p = a.ptr + i * a.step + a.n * k;
    if (p >= STORE) return storedAt(a, p, norm);
    if (a.type === 0x1406) return G.getf32(p);
    switch (a.type) {
      case 0x1401: return norm ? G.get8(p) / 255 : G.get8(p);
      case 0x1400: { const v = G.gets8(p); return norm ? (2 * v + 1) / 255 : v; }
      case 0x1402: { const v = G.gets16(p); return norm ? (2 * v + 1) / 65535 : v; }
      case 0x1403: { const v = G.get16(p); return norm ? v / 65535 : v; }
      case 0x1404: { const v = G.gets32(p); return norm ? (2 * v + 1) / 4294967295 : v; }
      case 0x1405: { const v = G.get32(p); return norm ? v / 4294967295 : v; }
      case 0x140a: return G.getf64(p);
      default: throw new Error(`gl: array type 0x${a.type.toString(16)}`);
    }
  }
  /** Unit 0's coordinate from its array, as s.tex keeps one (IMM_SET.glTexCoord): q divided out, and kept. */
  function unit0At(a, i) {
    const x = arrayAt(a, i, 0, false), y = a.size > 1 ? arrayAt(a, i, 1, false) : 0;
    if (a.size < 3) return [x, y];
    const z = arrayAt(a, i, 2, false);
    if (a.size < 4) return [x, y, z];
    const q = arrayAt(a, i, 3, false);
    return [x / q, y / q, z / q, q];
  }
  // The same component, of an array in a buffer object.
  function storedAt(a, p, norm) {
    let v = stores[Math.floor(p / STORE)]?.view, o = p % STORE;
    if (!v || o + a.n > v.byteLength) { v = NO_BYTES; o = 0; }
    switch (a.type) {
      case 0x1406: return v.getFloat32(o, true);
      case 0x1401: return norm ? v.getUint8(o) / 255 : v.getUint8(o);
      case 0x1400: { const x = v.getInt8(o); return norm ? (2 * x + 1) / 255 : x; }
      case 0x1402: { const x = v.getInt16(o, true); return norm ? (2 * x + 1) / 65535 : x; }
      case 0x1403: { const x = v.getUint16(o, true); return norm ? x / 65535 : x; }
      case 0x1404: { const x = v.getInt32(o, true); return norm ? (2 * x + 1) / 4294967295 : x; }
      case 0x1405: { const x = v.getUint32(o, true); return norm ? x / 4294967295 : x; }
      case 0x140a: return v.getFloat64(o, true);
      default: throw new Error(`gl: array type 0x${a.type.toString(16)}`);
    }
  }
  // An array pointer: into the bound array buffer, or the program's memory as it stands.
  // What an array's elements take: its component size and its step, worked out once per gl*Pointer.
  const layout = (type, size, stride) => ({ n: TYPE_BYTES[type], step: stride || size * TYPE_BYTES[type] });
  const inBuffer = (ptr) => (s.arrayBuffer
    ? { ptr: s.buffers.get(s.arrayBuffer).at + ptr, buffer: s.arrayBuffer, offset: ptr }
    : { ptr, buffer: 0, offset: 0 });

  /*
   * FRAMEBUFFER OBJECTS (GL 3.0, ARB_framebuffer_object; the EXT names too). A framebuffer is a set of
   * attachments -- a texture's level or a renderbuffer as its colour, a renderbuffer as its depth and
   * stencil -- and drawing goes to the one bound: the software rasteriser draws into the arrays the
   * attachments hold (s.color/s.depth/s.stencil and their size are the bound one's, `win` keeps the
   * window's), the WebGL path into a WebGL framebuffer over the same texture. A texture drawn into on
   * the GPU is the GPU's from then on (gpuOwned): its pixels here are not uploaded over it until the
   * program writes it again itself. Without a depth attachment the depth test is off, as GL has it.
   */
  const FB = { FRAMEBUFFER: 0x8d40, READ: 0x8ca8, DRAW: 0x8ca9, RENDERBUFFER: 0x8d41, COLOR0: 0x8ce0, DEPTH: 0x8d00, STENCIL: 0x8d20, DEPTH_STENCIL: 0x821a, COMPLETE: 0x8cd5, INCOMPLETE: 0x8cd6 };
  const DEPTH_FORMATS = new Set([0x1902, 0x81a5, 0x81a6, 0x81a7, 0x88f0, 0x8cac]), STENCIL_FORMATS = new Set([0x88f0, 0x8d48, 0x1901]);
  // RED, GREEN, BLUE, ALPHA, DEPTH and STENCIL sizes of a renderbuffer's internal format, as ES 2.0 names them (Table 4.5).
  const RB_BITS = { 0x8056: [4, 4, 4, 4, 0, 0], 0x8057: [5, 5, 5, 1, 0, 0], 0x8d62: [5, 6, 5, 0, 0, 0], 0x81a5: [0, 0, 0, 0, 16, 0],
    0x8d48: [0, 0, 0, 0, 0, 8], 0x8058: [8, 8, 8, 8, 0, 0], 0x8051: [8, 8, 8, 0, 0, 0], 0x88f0: [0, 0, 0, 0, 24, 8], 0x81a6: [0, 0, 0, 0, 24, 0] };
  const renderbufferBits = (format) => RB_BITS[format] ?? [8, 8, 8, 8, 0, 0];
  const newFbo = () => ({ color: null, depth: null, stencil: null });
  /** A framebuffer's buffers, as the rasteriser draws into them; null while it is incomplete. */
  function fboBuffers(id) {
    const fb = s.fbos.get(id);
    if (!fb?.color) return null;
    let color, width, height;
    if (fb.color.tex) {
      const L = s.textures.get(fb.color.tex)?.levels[fb.color.level];
      if (!L) return null;
      ({ data: color, w: width, h: height } = L);
    } else {
      const rb = s.rbs.get(fb.color.rb);
      if (!rb?.color) return null;
      ({ color, w: width, h: height } = rb);
    }
    const d = fb.depth && s.rbs.get(fb.depth.rb), st = fb.stencil && s.rbs.get(fb.stencil.rb);
    return { color, depth: d?.depth ?? null, stencil: st?.stencil ?? null, width, height };
  }
  // What the WebGL backend needs to build the same framebuffer.
  function fboSpec(id) {
    const fb = s.fbos.get(id), rb = (a) => a && { ...s.rbs.get(a.rb), id: a.rb };
    if (fb.color?.tex) {
      const t = s.textures.get(fb.color.tex);
      if (t.dirty && !t.gpuOwned) webgl.upload(fb.color.tex, t);
      t.dirty = false; t.gpuOwned = true;
    }
    return { id, color: fb.color?.tex ? { tex: fb.color.tex, level: fb.color.level } : fb.color && { rb: rb(fb.color) }, depth: rb(fb.depth), stencil: rb(fb.stencil) };
  }
  /** Point drawing at the bound draw framebuffer. */
  function drawTarget() {
    const b = s.drawFbo ? fboBuffers(s.drawFbo) : s.win;
    if (b) { s.color = b.color; s.depth = b.depth; s.stencil = b.stencil; s.width = b.width; s.height = b.height; }
    if (webgl) webgl.framebuffer(s.drawFbo && b ? fboSpec(s.drawFbo) : null);
    gpuCache = null;
  }
  /** The read framebuffer's colour, bottom row first, with its width and height. */
  /** The pixels the accumulation operations and its clear act on: the window, cut by the scissor box. */
  function accumBox() {
    const W = s.win.width, H = s.win.height, sc = s.caps.has(CAP.SCISSOR_TEST) ? s.scissor : null;
    return sc ? [Math.max(0, sc[0]), Math.max(0, sc[1]), Math.min(W, sc[0] + sc[2]), Math.min(H, sc[1] + sc[3])] : [0, 0, W, H];
  }
  function readBuffer() {
    const b = s.readFbo ? fboBuffers(s.readFbo) : s.win;
    if (!b) throw new Error('gl: reading from an incomplete framebuffer');
    return { data: webgl ? webgl.read(s.readFbo, b.width, b.height) : b.color, width: b.width, height: b.height };
  }
  const fboFor = (target) => { const id = target === FB.READ ? s.readFbo : s.drawFbo; const fb = s.fbos.get(id); if (!fb) throw new Error('gl: no framebuffer object is bound'); return fb; };
  const attach = (target, attachment, value) => {
    const fb = fboFor(target);
    if (attachment === FB.COLOR0) fb.color = value;
    else if (attachment === FB.DEPTH) fb.depth = value;
    else if (attachment === FB.STENCIL) fb.stencil = value;
    else if (attachment === FB.DEPTH_STENCIL) { fb.depth = value; fb.stencil = value; }
    else throw new Error(`gl: framebuffer attachment 0x${attachment.toString(16)}`);
    if (target !== FB.READ) drawTarget();
  };
  const genIds = (n, ids, make) => { for (let k = 0; k < n; k++) G.set32(ids + 4 * k, make()); };
  const eachId = (n, ids, fn) => { for (let k = 0; k < n; k++) { const id = G.get32(ids + 4 * k); if (id) fn(id); } };
  const fboApi = {
    glGenFramebuffers: (n, ids) => genIds(n, ids, () => { const id = s.nextFbo++; s.fbos.set(id, newFbo()); return id; }),
    glDeleteFramebuffers: (n, ids) => eachId(n, ids, (id) => {
      s.fbos.delete(id);
      if (s.readFbo === id) s.readFbo = 0;
      if (s.drawFbo === id) { s.drawFbo = 0; drawTarget(); }
    }),
    glIsFramebuffer: (id) => (s.fbos.has(id) ? 1 : 0),
    glBindFramebuffer: (target, id) => {
      if (id && !s.fbos.has(id)) s.fbos.set(id, newFbo());
      if (target !== FB.DRAW) s.readFbo = id;
      if (target !== FB.READ) { s.drawFbo = id; drawTarget(); }
    },
    glFramebufferTexture2D: (target, attachment, textarget, tex, level) => {
      if (tex && textarget !== CAP.TEXTURE_2D) throw new Error(`gl: a framebuffer attachment of texture target 0x${textarget.toString(16)}`);
      attach(target, attachment, tex ? { tex, level } : null);
    },
    glFramebufferRenderbuffer: (target, attachment, _rbTarget, rb) => attach(target, attachment, rb ? { rb } : null),
    // What is attached where (GL 3.0, 6.1.19; ES 2.0, 6.1.14): its type and name, a texture's level and cube face.
    glGetFramebufferAttachmentParameteriv: (target, attachment, pname, out) => {
      const id = target === FB.READ ? s.readFbo : s.drawFbo, fb = s.fbos.get(id);
      if (!id) { if (pname === 0x8cd0) G.set32(out, 0x8218); else s.error ||= 0x0502; return; }   // FRAMEBUFFER_DEFAULT; its other answers are not kept
      const a = attachment === FB.COLOR0 ? fb.color : attachment === FB.DEPTH || attachment === FB.DEPTH_STENCIL ? fb.depth : attachment === FB.STENCIL ? fb.stencil : undefined;
      if (a === undefined) { s.error ||= 0x0500; return; }
      const v = pname === 0x8cd0 ? (!a ? 0 : a.tex ? 0x1702 : 0x8d41) : !a ? undefined
        : pname === 0x8cd1 ? a.tex ?? a.rb : pname === 0x8cd2 && a.tex ? a.level : pname === 0x8cd3 && a.tex ? 0 : undefined;
      if (v === undefined) { s.error ||= 0x0500; return; }
      G.set32(out, v);
    },
    glCheckFramebufferStatus: (target) => { const id = target === FB.READ ? s.readFbo : s.drawFbo; return !id || fboBuffers(id) ? FB.COMPLETE : FB.INCOMPLETE; },
    glGenRenderbuffers: (n, ids) => genIds(n, ids, () => { const id = s.nextRb++; s.rbs.set(id, { w: 0, h: 0 }); return id; }),
    glDeleteRenderbuffers: (n, ids) => eachId(n, ids, (id) => { s.rbs.delete(id); if (s.boundRb === id) s.boundRb = 0; }),
    glIsRenderbuffer: (id) => (s.rbs.has(id) ? 1 : 0),
    glBindRenderbuffer: (_target, id) => { if (id && !s.rbs.has(id)) s.rbs.set(id, { w: 0, h: 0 }); s.boundRb = id; },
    glRenderbufferStorage: (_target, format, w, h) => {
      const rb = s.rbs.get(s.boundRb);
      if (!rb) throw new Error('gl: glRenderbufferStorage with no renderbuffer bound');
      const depth = DEPTH_FORMATS.has(format), stencil = STENCIL_FORMATS.has(format);
      Object.assign(rb, { format, w, h, color: depth || stencil ? null : new Uint8Array(w * h * 4),
        depth: depth ? new Float32Array(w * h).fill(1) : null, stencil: stencil ? new Uint8Array(w * h) : null });
      if (s.drawFbo) drawTarget();
    },
    // A renderbuffer's size, format and bits (ES 2.0, 6.1.14): one never given storage is 0 x 0 RGBA4 (4.4.3).
    glGetRenderbufferParameteriv: (_target, pname, out) => {
      const rb = s.rbs.get(s.boundRb);
      if (!rb) { s.error ||= 0x0502; return; }
      const v = pname === 0x8d42 ? rb.w : pname === 0x8d43 ? rb.h : pname === 0x8d44 ? rb.format ?? 0x8056
        : pname >= 0x8d50 && pname <= 0x8d55 ? renderbufferBits(rb.format ?? 0x8056)[pname - 0x8d50] : undefined;
      if (v === undefined) { s.error ||= 0x0500; return; }
      G.set32(out, v);
    },
    // The base level made into the levels below: on the GPU when the GPU has the texture's pixels.
    glGenerateMipmap: () => {
      const id = s.activeUnit ? s.units[s.activeUnit].bound : s.bound, t = s.textures.get(id);
      if (!t?.levels[t.baseLevel]) return;
      if (webgl && t.gpuOwned && !t.levels[t.baseLevel].d) { gpuMipLevels(t); t.dirty = false; webgl.generateMipmap(id, t); gpuCache = null; return; }
      generateMipmaps(t);
      if (webgl && t.gpuOwned) { t.dirty = false; webgl.generateMipmap(id, t); }
      gpuCache = null;
    },
    glBlitFramebuffer: (sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, mask, filter) => {
      if (webgl) { webgl.blit(s.readFbo, s.drawFbo, [sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1], mask, filter); return; }
      const src = s.readFbo ? fboBuffers(s.readFbo) : s.win;
      const sc = s.caps.has(CAP.SCISSOR_TEST) ? s.scissor : null;
      const xa = Math.min(dx0, dx1), xb = Math.max(dx0, dx1), ya = Math.min(dy0, dy1), yb = Math.max(dy0, dy1);
      for (let y = Math.max(0, ya); y < Math.min(yb, s.height); y++) for (let x = Math.max(0, xa); x < Math.min(xb, s.width); x++) {
        if (sc && (x < sc[0] || y < sc[1] || x >= sc[0] + sc[2] || y >= sc[1] + sc[3])) continue;
        // Nearest: the source pixel whose centre the destination pixel's centre maps into.
        const u = sx0 + (x + 0.5 - dx0) * (sx1 - sx0) / (dx1 - dx0), v = sy0 + (y + 0.5 - dy0) * (sy1 - sy0) / (dy1 - dy0);
        const px = Math.floor(u), py = Math.floor(v);
        if (px < 0 || py < 0 || px >= src.width || py >= src.height) continue;
        const i = y * s.width + x, j = py * src.width + px;
        if (mask & 0x4000) s.color.set(src.color.subarray(4 * j, 4 * j + 4), 4 * i);
        if ((mask & 0x100) && s.depth && src.depth) s.depth[i] = src.depth[j];
        if ((mask & 0x400) && s.stencil && src.stencil) s.stencil[i] = src.stencil[j];
      }
    },
  };
  // The EXT_framebuffer_object names of the same calls, which the programs of 2005-2010 ask for.
  for (const name of Object.keys(fboApi)) if (name !== 'glBlitFramebuffer') fboApi[`${name}EXT`] = fboApi[name];
  fboApi.glBlitFramebufferEXT = fboApi.glBlitFramebuffer;

  /*
   * DRAWABLES: what a context is made current on, each with its own framebuffer -- colour, depth, stencil,
   * accumulation -- kept while another is bound. A window system names its windows by a key of its own
   * (glx.js: the X window); null is the one window of a system that has one; an off-screen drawable (a
   * pbuffer) is its own key. On the WebGL path each is a framebuffer of the one WebGL context.
   */
  const drawables = new Map();
  let boundDrawable = null;
  const newBuffers = (w, h, stencil, alpha = false) => ({ color: new Uint8Array(w * h * 4), depth: new Float32Array(w * h).fill(1),
    stencil: stencil ? new Uint8Array(w * h) : null, width: w, height: h, accum: s.accumBits ? new Int16Array(w * h * 4) : null, alpha });
  /** Point drawing at drawable `win`, on the GPU too: its WebGL framebuffer is made the first time. */
  function useBuffers(win) {
    s.win = win;
    if (backend === 'webgl') {
      if (webgl && !webgl.lost) webgl.drawable(win);
      else { webgl = makeWebGL(win); forgetGpu(); }
      webgl.viewport(...s.viewport);
    }
    gpuCache = null;
    drawTarget();
  }
  const letGo = (win) => { if (win) webgl?.dropDrawable(win); };
  /** Size the framebuffer; the window system (glut.js, glx.js) calls this. An off-screen drawable that is bound stays so. */
  function resize(w, h) {
    const key = boundDrawable?.offscreen ? null : boundDrawable, old = drawables.get(key), win = newBuffers(w, h, s.stencilBits > 0);
    drawables.set(key, win);
    if (boundDrawable === key) { context.seen = true; s.viewport = [0, 0, w, h]; useBuffers(win); }
    letGo(old);
  }
  /** Bind the drawable `key`, made at w x h the first time and again when its size changed. The context's state is not the drawable's: its viewport stays. */
  function bindDrawable(key, w, h) {
    const had = drawables.get(key), fits = had?.width === w && had.height === h;
    if (boundDrawable === key && fits) return;
    boundDrawable = key;
    if (fits) { useBuffers(had); return; }
    const win = newBuffers(w, h, s.stencilBits > 0);
    drawables.set(key, win);
    if (!context.seen) { context.seen = true; s.viewport = [0, 0, w, h]; }
    useBuffers(win);
    letGo(had);
  }
  /*
   * CONTEXTS. `s` is always the state of the current one: useContext puts its fields away and brings the
   * other's back, so nothing else here knows there are several. Three kinds of field:
   *   - the drawable's (OF_DRAWABLE), which stay;
   *   - the objects' -- textures, display lists, buffers, framebuffer objects and their names -- which belong
   *     to a GROUP, the contexts that share them (glXCreateContext's share list, wglShareLists);
   *   - every other, one context's own.
   * glsl.js and glarb.js divide theirs the same way. The texture objects named 0 are the group's, as Mesa has
   * them. The context there from the start is the only one of a program that makes none.
   */
  const OF_DRAWABLE = new Set(['width', 'height', 'color', 'depth', 'stencil', 'win', 'stencilBits', 'accumBits', 'stats']);
  const OF_GROUP = new Set(['textures', 'nextTexture', 'genTextures', 'default3D', 'lists', 'nextList', 'buffers', 'nextBuffer',
    'fbos', 'nextFbo', 'rbs', 'nextRb', 'vertexProgramLoaded']);
  const parts = () => [glsl, arb];
  let nextGroup = 1;
  const newGroup = (st) => ({ id: nextGroup++, contexts: 0, state: pick(st, (k) => OF_GROUP.has(k)), parts: parts().map((p) => p.newGroup()) });
  const pick = (st, wanted) => Object.fromEntries(Object.keys(st).filter(wanted).map((k) => [k, st[k]]));
  const ofContext = (k) => !OF_DRAWABLE.has(k) && !OF_GROUP.has(k);
  const groups = new Set();
  /** A context in GL's initial state; sharing the objects of `share`, or with none. */
  function createContext(share = null) {
    const st = newState(), group = share ? share.group : newGroup(st);
    group.contexts++; groups.add(group);
    return { group, state: pick(st, ofContext), parts: parts().map((p) => p.newContext()), seen: false };
  }
  const first = { group: { id: 0, contexts: 1, state: null, parts: null }, state: null, parts: null, seen: false };
  groups.add(first.group);
  let context = first;
  function putAway() {
    context.state = pick(s, ofContext); context.group.state = pick(s, (k) => OF_GROUP.has(k));
    context.parts = parts().map((p) => p.context); context.group.parts = parts().map((p) => p.group);
  }
  /** Make `c` current on the drawable that is bound; the first time, its viewport and scissor box are the drawable's (GLX 1.4, 3.3.7). */
  function useContext(c) {
    const hadFbo = s.drawFbo;
    if (c !== context) {
      const was = context.group;
      putAway();
      context = c;
      // A field only another context has set yet is unset in this one.
      for (const k of Object.keys(s)) if (!OF_DRAWABLE.has(k)) s[k] = undefined;
      Object.assign(s, c.group.state, c.state);
      parts().forEach((p, i) => { p.group = c.group.parts[i]; p.context = c.parts[i]; });
      if (was !== c.group) webgl?.useGroup(c.group.id);
      forgetDeleted();
    }
    if (!c.seen && s.win) { c.seen = true; s.viewport = [0, 0, s.win.width, s.win.height]; s.scissor = [0, 0, s.win.width, s.win.height]; }
    if (webgl) webgl.viewport(...s.viewport);
    gpuCache = null;
    if (s.win && (hadFbo || s.drawFbo)) drawTarget();   // from or to a framebuffer object a context has bound
  }
  /*
   * An object another context of the group deleted while this one had it bound is unbound here. (GL keeps
   * it until then, for this context to go on drawing with; no program met here does.)
   */
  function forgetDeleted() {
    const has = (map, id) => (id && !map.has(id) ? 0 : id);
    s.bound = has(s.textures, s.bound); s.bound3D = has(s.textures, s.bound3D); s.boundCube = has(s.textures, s.boundCube);
    if (!s.textures.has(s.bound1D)) s.bound1D = D1;
    for (const u of s.units) if (u) { u.bound = has(s.textures, u.bound); u.boundCube = has(s.textures, u.boundCube); }
    s.arrayBuffer = has(s.buffers, s.arrayBuffer); s.elementBuffer = has(s.buffers, s.elementBuffer);
    s.boundRb = has(s.rbs, s.boundRb); s.drawFbo = has(s.fbos, s.drawFbo); s.readFbo = has(s.fbos, s.readFbo);
  }
  /** A context destroyed; the last of its group takes the group's objects with it. The current one goes when it is no longer current. */
  function deleteContext(c) {
    if (c.deleted) return;
    c.deleted = true;
    if (--c.group.contexts) return;
    groups.delete(c.group);
    if (c !== context) webgl?.dropGroup(c.group.id);
  }
  /** An off-screen drawable (a pbuffer): RGBA with alpha, a depth buffer, a stencil buffer when asked for. */
  const createDrawable = (w, h, { stencil = s.stencilBits > 0 } = {}) => {
    const key = { offscreen: true, width: w, height: h };
    drawables.set(key, newBuffers(w, h, stencil, true));
    return key;
  };
  /** A context made current on an off-screen drawable, or on the window (null). */
  function makeCurrent(c, drawable = null) {
    const win = drawables.get(drawable);
    if (!win) throw new Error(drawable ? 'gl: makeCurrent on a drawable that is gone' : 'gl: makeCurrent on the window before it has a size');
    if (boundDrawable !== drawable) { boundDrawable = drawable; useBuffers(win); }
    useContext(c);
  }
  // Everything the GPU held is gone: each group's textures are sent again from their pixels.
  function forgetGpu() {
    for (const gr of groups) for (const t of (gr === context.group ? s : gr.state).textures.values()) { t.dirty = true; t.gpuOwned = false; }
    webgl.useGroup(context.group.id);
  }
  /*
   * A LOST CONTEXT, rebuilt the way a resize builds one: everything the GPU held is a copy of state
   * kept here (the textures are re-sent from their pixels, marked dirty), so a new context draws the
   * next frame as the old one would have. Without this, the GPU dropping the context left the window
   * black for good while the program -- its sound, its clock -- went on (Tux Racer, mid-race).
   */
  function recoverIfLost() {
    if (!webgl?.lost) return;
    useBuffers(s.win);
    onLost?.();
  }

  // --- per-vertex work
  /*
   * WORK THAT DEPENDS ON STATE, NOT ON THE VERTEX, done once per state: the normal matrix of the
   * current modelview, a directional light's normalized direction and half vector. The matrices and
   * a light's position are always REPLACED, never written in place (setTop, glLightfv), so the object
   * itself says whether the cached value is still the one. Same arithmetic, so the same bits.
   */
  let nmOf = null, nmVal = null;
  const normalMatrixOf = (mv) => (mv === nmOf ? nmVal : (nmOf = mv, nmVal = normalMatrix(mv)));
  const lightDir = new WeakMap();      // light position array -> { dir, hv }
  function litColour(m, eyeNormal, eye) {
    const out = [0, 0, 0, m.diffuse[3]];
    // GL 1.1 2.13.1: the direction to the viewer, (0, 0, 1) unless the viewer is local, at the eye's origin.
    const view = s.localViewer ? norm3([-eye[0] / eye[3], -eye[1] / eye[3], -eye[2] / eye[3]]) : null;
    for (let k = 0; k < 3; k++) out[k] = m.emission[k] + s.sceneAmbient[k] * m.ambient[k];
    for (let li = 0; li < 8; li++) {
      const L = s.lights[li];
      if (!s.caps.has(CAP.LIGHT0 + li)) continue;
      // GL 1.1 2.13.1: a directional light's direction is its position; a positional one's is the
      // vector from the vertex to it, and it falls off as 1 / (kc + kl d + kq d^2) -- all of the
      // light's contribution, ambient included.
      let dir, att = 1;
      let hvFixed = null;
      if (L.position[3] === 0) {
        let c = lightDir.get(L.position);
        if (!c) { const d0 = norm3(L.position); c = { dir: d0, hv: norm3([d0[0], d0[1], d0[2] + 1]) }; lightDir.set(L.position, c); }
        dir = c.dir; hvFixed = view ? null : c.hv;
      }
      else {
        const v = [L.position[0] - eye[0] / eye[3], L.position[1] - eye[1] / eye[3], L.position[2] - eye[2] / eye[3]];
        const d = Math.hypot(v[0], v[1], v[2]), [kc, kl, kq] = L.attenuation ?? [1, 0, 0];
        dir = d ? [v[0] / d, v[1] / d, v[2] / d] : [0, 0, 0];
        att = 1 / (kc + kl * d + kq * d * d);
        // GL 1.1 2.13.1: outside the cone a spotlight gives nothing, ambient included; inside it scales
        // by the cosine to the axis to the spot exponent.
        if (L.spotCutoff !== 180) {
          const sd = norm3(L.spotDirection), c = -(dir[0] * sd[0] + dir[1] * sd[1] + dir[2] * sd[2]);
          if (c < Math.cos(L.spotCutoff * Math.PI / 180)) continue;
          att *= c ** L.spotExponent;
        }
      }
      const ndl = Math.max(0, eyeNormal[0] * dir[0] + eyeNormal[1] * dir[1] + eyeNormal[2] * dir[2]);
      let spec = 0;
      if (ndl > 0 && (m.specular[0] || m.specular[1] || m.specular[2])) {
        const hv = hvFixed ?? (view ? norm3([dir[0] + view[0], dir[1] + view[1], dir[2] + view[2]]) : norm3([dir[0], dir[1], dir[2] + 1]));
        const ndh = Math.max(0, eyeNormal[0] * hv[0] + eyeNormal[1] * hv[1] + eyeNormal[2] * hv[2]);
        spec = m.shininess ? ndh ** m.shininess : (ndh > 0 ? 1 : 0);
      }
      for (let k = 0; k < 3; k++) out[k] += att * (L.ambient[k] * m.ambient[k] + ndl * L.diffuse[k] * m.diffuse[k] + spec * L.specular[k] * m.specular[k]);
    }
    out[0] = clamp01(out[0]); out[1] = clamp01(out[1]); out[2] = clamp01(out[2]); out[3] = clamp01(out[3]);
    return out;
  }
  /** GL_COLOR_MATERIAL: the material property it names becomes the current colour. */
  function trackColour() {
    const { face, mode } = s.colourMaterial;
    for (const m of face === FRONT ? [s.material] : face === BACK ? [s.backMaterial] : [s.material, s.backMaterial]) {
      if (mode === PNAME.AMBIENT_AND_DIFFUSE) { m.ambient = s.colour; m.diffuse = s.colour; }
      else if (mode === PNAME.AMBIENT) m.ambient = s.colour;
      else if (mode === PNAME.DIFFUSE) m.diffuse = s.colour;
      else if (mode === PNAME.SPECULAR) m.specular = s.colour;
      else if (mode === PNAME.EMISSION) m.emission = s.colour;
    }
  }
  function vertex(x, y, z, w = 1) {
    if (s.gpuPrim) { if (s.programPrim) arb.immediateVertex(x, y, z, w); else recordVertex(x, y, z, w); return; }
    if (cubeUnit0()) throw new Error('gl: a cube map in the fixed function is drawn by the WebGL rasteriser\'s shader-transformed path only (this draw took the other)');
    const mv = s.stacks[MODELVIEW].at(-1), pr = s.stacks[PROJECTION].at(-1);
    const eye = xform(mv, x, y, z, w);
    const clip = xform(pr, eye[0], eye[1], eye[2], eye[3]);
    let colour, back = null;
    if (s.caps.has(CAP.LIGHTING)) {
      /*
       * GL_COLOR_MATERIAL: the current colour IS the material property it tracks, alpha included (GL 1.1,
       * 2.13.3). Tux Racer blends its terrain layers -- snow, ice, rock -- by a per-vertex alpha that
       * reaches the lit colour only this way; ignored, every layer came out opaque.
       */
      if (s.caps.has(0x0b57)) trackColour();
      const nm = normalMatrixOf(mv), n = s.normal;
      let en = [nm[0] * n[0] + nm[1] * n[1] + nm[2] * n[2], nm[3] * n[0] + nm[4] * n[1] + nm[5] * n[2], nm[6] * n[0] + nm[7] * n[1] + nm[8] * n[2]];
      if (s.caps.has(CAP.NORMALIZE)) en = norm3(en);
      colour = litColour(s.material, en, eye);
      // Two-sided: the colour a back face shows, lit with the back material and the normal reversed.
      // Which of the two a triangle gets is known only once its window-space winding is (triangle()).
      if (s.twoSide) back = litColour(s.backMaterial, [-en[0], -en[1], -en[2]], eye);
    } else colour = s.colour.map(clamp01);
    // A generated coordinate replaces the current one: the object plane dotted with the vertex as given.
    let tu = s.tex[0], tv = s.tex[1];
    const tr = s.tex.length > 2 ? s.tex[2] : 0;      // not s.tex[2] ?? 0: a read past the end is V8's slow path, once a vertex
    const genS = s.caps.has(0x0c60), genT = s.caps.has(0x0c61);
    if (s.caps.has(0x0c62) || s.caps.has(0x0c63)) throw new Error('gl: generated r and q are drawn by the WebGL path only');
    if ((genS && s.texGen[0].mode === 0x2402) || (genT && s.texGen[1].mode === 0x2402)) {
      const sm = sphereMap(mv, eye);
      if (genS && s.texGen[0].mode === 0x2402) tu = sm[0];
      if (genT && s.texGen[1].mode === 0x2402) tv = sm[1];
    }
    if (genS && s.texGen[0].mode === 0x2401) { const p = s.texGen[0].object; tu = p[0] * x + p[1] * y + p[2] * z + p[3] * w; }
    if (genS && s.texGen[0].mode === 0x2400) { const p = s.texGen[0].eye; tu = p[0] * eye[0] + p[1] * eye[1] + p[2] * eye[2] + p[3] * eye[3]; }
    if (genT && s.texGen[1].mode === 0x2400) { const p = s.texGen[1].eye; tv = p[0] * eye[0] + p[1] * eye[1] + p[2] * eye[2] + p[3] * eye[3]; }
    if (genT && s.texGen[1].mode === 0x2401) { const p = s.texGen[1].object; tv = p[0] * x + p[1] * y + p[2] * z + p[3] * w; }
    // The texture matrix (2.10.2), on (s, t, r, 1) after any generation; q divided out, as a fragment
    // would. Chromium B.S.U.'s title scrolls and turns its background through it. r is 0 unless the
    // coordinate had three components, and then only is its column read.
    const tm = s.stacks[TEXTURE_MATRIX].at(-1);
    if (tm[0] !== 1 || tm[1] || tm[4] || tm[5] !== 1 || tm[12] || tm[13] || tm[3] || tm[7] || tm[15] !== 1 || (tr && (tm[8] || tm[9] || tm[11]))) {
      let q = tm[3] * tu + tm[7] * tv + tm[15];
      let su = tm[0] * tu + tm[4] * tv + tm[12], sv = tm[1] * tu + tm[5] * tv + tm[13];
      if (tr) { su += tm[8] * tr; sv += tm[9] * tr; q += tm[11] * tr; }
      tu = q === 1 ? su : su / q; tv = q === 1 ? sv : sv / q;
    }
    // The other units, each its own coordinate through its own generation and matrix -- only those
    // enabled: a disabled unit's coordinate reaches no fragment.
    let tex1 = null, tex2 = null, tex3 = null;
    if (s.units[1].caps.has(CAP.TEXTURE_2D)) tex1 = unitCoord(s.units[1], x, y, z, w, mv, eye);
    if (s.units[2].caps.has(CAP.TEXTURE_2D)) tex2 = unitCoord(s.units[2], x, y, z, w, mv, eye);
    if (s.units[3].caps.has(CAP.TEXTURE_2D)) tex3 = unitCoord(s.units[3], x, y, z, w, mv, eye);
    // Under a program with a vertex shader, the vertex as given is what the GPU gets (its attributes).
    // Under a vertex shader gl_MultiTexCoord0 carries r too (Paradistance passes its clock in it).
    const vs = glsl.current()?.vertex ? { o: [x, y, z, w], c: s.colour.slice(), t: [s.tex[0], s.tex[1], tr], n: s.normal.slice() } : null;
    s.verts.push({ clip, colour, back, tex: [tu, tv], tex1, tex2, tex3, eyeZ: Math.abs(eye[2] / (eye[3] || 1)), eye, vs });
  }
  // GL_SPHERE_MAP (GL 1.1, 2.10.4): the eye-space reflection of the view direction about the normal.
  function sphereMap(mv, eye) {
    const nm = normalMatrixOf(mv), n = s.normal;
    const en = norm3([nm[0] * n[0] + nm[1] * n[1] + nm[2] * n[2], nm[3] * n[0] + nm[4] * n[1] + nm[5] * n[2], nm[6] * n[0] + nm[7] * n[1] + nm[8] * n[2]]);
    const w = eye[3] || 1, u = norm3([eye[0] / w, eye[1] / w, eye[2] / w]);
    const d = 2 * (en[0] * u[0] + en[1] * u[1] + en[2] * u[2]);
    const r = [u[0] - d * en[0], u[1] - d * en[1], u[2] - d * en[2]];
    const m = 2 * Math.sqrt(r[0] * r[0] + r[1] * r[1] + (r[2] + 1) * (r[2] + 1)) || 1;
    return [r[0] / m + 0.5, r[1] / m + 0.5];
  }
  // A unit's (s, t) for this vertex: its current (s, t, r, q), generation, then its matrix, q divided out.
  // Whether a matrix is the identity, once per matrix: they are replaced, never written in place (setTop).
  const identity = new WeakMap();
  const isIdentity = (m) => {
    let v = identity.get(m);
    if (v === undefined) { v = true; for (let k = 0; k < 16; k++) if (m[k] !== (k % 5 === 0 ? 1 : 0)) { v = false; break; } identity.set(m, v); }
    return v;
  };
  function unitCoord(u, x, y, z, w, mv, eye) {
    const c = u.coord, genS = u.caps.has(0x0c60), genT = u.caps.has(0x0c61), g = u.texGen, tm = u.matrix.at(-1);
    if (u.caps.has(0x0c62) || u.caps.has(0x0c63)) throw new Error('gl: generated r and q are drawn by the WebGL path only');
    // A surface's own coordinate, as given (Neverball's unit 2 for every textured face): q is 1.
    if (!genS && !genT && c[3] === 1 && isIdentity(tm)) return [c[0], c[1]];
    let cs = c[0], ct = c[1];
    const cr = c[2], cq = c[3];
    if ((genS && g[0].mode === 0x2402) || (genT && g[1].mode === 0x2402)) {
      const sm = sphereMap(mv, eye);
      if (genS && g[0].mode === 0x2402) cs = sm[0];
      if (genT && g[1].mode === 0x2402) ct = sm[1];
    }
    if (genS && g[0].mode === 0x2401) { const p = g[0].object; cs = p[0] * x + p[1] * y + p[2] * z + p[3] * w; }
    if (genS && g[0].mode === 0x2400) { const p = g[0].eye; cs = p[0] * eye[0] + p[1] * eye[1] + p[2] * eye[2] + p[3] * eye[3]; }
    if (genT && g[1].mode === 0x2400) { const p = g[1].eye; ct = p[0] * eye[0] + p[1] * eye[1] + p[2] * eye[2] + p[3] * eye[3]; }
    if (genT && g[1].mode === 0x2401) { const p = g[1].object; ct = p[0] * x + p[1] * y + p[2] * z + p[3] * w; }
    const q = tm[3] * cs + tm[7] * ct + tm[11] * cr + tm[15] * cq;
    const su = tm[0] * cs + tm[4] * ct + tm[8] * cr + tm[12] * cq, sv = tm[1] * cs + tm[5] * ct + tm[9] * cr + tm[13] * cq;
    return q === 1 ? [su, sv] : [su / q, sv / q];
  }

  /*
   * TRANSFORMATION AND LIGHTING ON THE GPU, for vertex arrays (P15.15). On the WebGL path a
   * glDrawArrays or glDrawElements whose state the fixed-function vertex shader covers is not taken
   * apart vertex by vertex: the program's arrays go to WebGL as they are (their bytes, types and
   * strides), the primitive becomes an index list, and the shader does what vertex() does -- the two
   * matrices, lighting with colour material and two sides, texture generation and each unit's
   * matrix, fog distance, user clip planes. The GPU clips and culls. What it does not cover falls back
   * to the vertex-by-vertex path, which stays the reference: points and lines, a GLSL program, flat
   * shading of GL_QUADS (no single provoking vertex per triangle), an array of doubles, an array not
   * aligned to its component. The arrays leave the program's current colour, normal and coordinates
   * as they were, as Mesa does; the vertex-by-vertex path sets them to the last element's.
   */
  const ARRAY_TYPES = new Set([0x1400, 0x1401, 0x1402, 0x1403, 0x1404, 0x1405, 0x1406]);
  const CM_MODE = { [PNAME.AMBIENT_AND_DIFFUSE]: 1, [PNAME.AMBIENT]: 2, [PNAME.DIFFUSE]: 3, [PNAME.SPECULAR]: 4, [PNAME.EMISSION]: 5 };
  const genMode = (caps, g, k) => (caps.has(0x0c60 + k) ? (g[k].mode === 0x2401 ? 1 : g[k].mode === 0x2402 ? 2 : 3) : 0);
  // Each primitive's triangles as index triples, the provoking vertex last (WebGL's flat varyings take it).
  // A quad is cut as assemble() cuts it: along 0-2 from arrays, along 1-3 in immediate mode.
  // cut02: a quad cut along its 0-2 diagonal (see assemble).
  function triangleIndices(mode, el, flat, cut02 = true) {
    const n = el.length, out = [];
    const t = (a, b, c) => { out.push(el[a], el[b], el[c]); };
    switch (mode) {
      case 4: for (let i = 0; i + 2 < n; i += 3) t(i, i + 1, i + 2); break;
      case 5: for (let i = 0; i + 2 < n; i++) (i & 1) ? t(i + 1, i, i + 2) : t(i, i + 1, i + 2); break;
      case 6: for (let i = 1; i + 1 < n; i++) t(0, i, i + 1); break;
      case 7:
        if (cut02) for (let i = 0; i + 3 < n; i += 4) { t(i, i + 1, i + 2); t(i, i + 2, i + 3); }
        else for (let i = 0; i + 3 < n; i += 4) { t(i, i + 1, i + 3); t(i + 1, i + 2, i + 3); }
        break;
      case 8: for (let i = 0; i + 3 < n; i += 2) { t(i, i + 1, i + 3); flat ? t(i + 2, i, i + 3) : t(i, i + 3, i + 2); } break;
      case 9: for (let i = 1; i + 1 < n; i++) flat ? t(i, i + 1, 0) : t(0, i, i + 1); break;
      default: return null;
    }
    return out;
  }
  // A draw's triangles; a triangle list's indices read in one copy where glDrawElements says where they are.
  function elementTriangles(mode, count, indexAt, flat) {
    const raw = indexAt.raw;
    if (mode === 4 && raw) {
      const n = count - count % 3, bytes = arrayBytes(raw.ptr, n * raw.size);
      return raw.size === 4 ? new Uint32Array(bytes.buffer) : raw.size === 2 ? new Uint16Array(bytes.buffer) : Uint16Array.from(bytes);
    }
    const el = new Uint32Array(count);
    for (let i = 0; i < count; i++) el[i] = indexAt(i);
    return triangleIndices(mode, el, flat, indexAt.first !== undefined);
  }
  /*
   * glDrawArrays as WebGL's own, for arrays that are already in its buffers: { mode, first, count } where a draw
   * takes `indices`, or null. Only the modes both have, whose triangles are triangleIndices' vertex for vertex;
   * WebGL has no quads, and a polygon is a fan except in which vertex a flat colour comes from. A negative first
   * is left to the index list, as it was.
   */
  function arrayRun(mode, count, indexAt) {
    const first = indexAt.first;
    if (first === undefined || first < 0 || mode < 4 || mode > 6) return null;
    const n = mode === 4 ? count - count % 3 : count;
    return { mode, first, count: n, triangles: mode === 4 ? n / 3 : Math.max(0, n - 2) };
  }
  /*
   * What the fixed-function vertex shader needs of the state, as typed arrays (makeWebGL's drawArrays). A program
   * changes one or two of them between draws (SuperTuxKart a matrix, a material): each is worked out in a scratch
   * array, and the array handed out is the last one while its values are the same, so that tnlBind knows it by
   * identity. One handed out is never written again: a batch still to be drawn may hold it.
   */
  const tnlWork = {
    fl: new Int32Array(8 + 4 * UNITS), lPos: new Float32Array(32), lAmb: new Float32Array(32), lDif: new Float32Array(32), lSpe: new Float32Array(32), lAtt: new Float32Array(32), lSpot: new Float32Array(32),
    clipP: new Float32Array(24), tm: new Float32Array(16 * UNITS), genS: new Float32Array(4 * UNITS), genT: new Float32Array(4 * UNITS), genR: new Float32Array(4 * UNITS), genQ: new Float32Array(4 * UNITS),
    mv: new Float32Array(16), proj: new Float32Array(16), nmat: new Float32Array(9), sceneAmb: new Float32Array(4), mF: new Float32Array(16), mB: new Float32Array(16), sh: new Float32Array(2),
  };
  const tnlKept = {};
  const putN = (a, o, v, n) => { for (let i = 0; i < n; i++) a[o + i] = v[i]; };
  // NaN is unlike itself: such an array is a new one each time, and is sent.
  const keptArray = (name) => {
    const a = tnlWork[name], k = tnlKept[name];
    if (k) { let i = 0; while (i < a.length && a[i] === k[i]) i++; if (i === a.length) return k; }
    return tnlKept[name] = a.slice();
  };
  function putMaterial(a, m) { putN(a, 0, m.ambient, 4); putN(a, 4, m.diffuse, 4); putN(a, 8, m.specular, 4); putN(a, 12, m.emission, 4); }
  const NO_ATTENUATION = [1, 0, 0];
  function tnlUniforms() {
    const w = tnlWork, mv = s.stacks[MODELVIEW].at(-1), lit = s.caps.has(CAP.LIGHTING), fl = w.fl;
    fl.fill(0);
    fl[0] = lit ? 1 : 0; fl[1] = s.caps.has(CAP.NORMALIZE) ? 1 : 0; fl[2] = lit && s.twoSide ? 1 : 0; fl[7] = lit && s.localViewer ? 1 : 0;
    if (lit && s.caps.has(0x0b57)) {
      const { face, mode } = s.colourMaterial;
      fl[3] = CM_MODE[mode] ?? 0; fl[4] = face === FRONT ? 1 : face === BACK ? 2 : 3;
    }
    // A light or a clip plane that is off keeps the values last sent: the shader reads none of them.
    for (let i = 0; i < 8; i++) {
      if (!s.caps.has(CAP.LIGHT0 + i)) continue;
      const L = s.lights[i], o = 4 * i;
      fl[5] |= 1 << i;
      putN(w.lPos, o, L.position, 4); putN(w.lAmb, o, L.ambient, 4); putN(w.lDif, o, L.diffuse, 4); putN(w.lSpe, o, L.specular, 4);
      putN(w.lAtt, o, L.attenuation ?? NO_ATTENUATION, 3); w.lAtt[o + 3] = L.spotExponent;
      // A cone of 180 degrees is no spotlight: a cosine below any the shader computes.
      putN(w.lSpot, o, norm3(L.spotDirection), 3); w.lSpot[o + 3] = L.spotCutoff === 180 ? -2 : Math.cos(L.spotCutoff * Math.PI / 180);
    }
    for (let i = 0; i < 6; i++) if (s.clipPlanes[i] && s.caps.has(CAP.CLIP_PLANE0 + i)) { fl[6] |= 1 << i; putN(w.clipP, 4 * i, s.clipPlanes[i], 4); }
    for (let k = 0; k < UNITS; k++) {
      const u = k ? s.units[k] : s, caps = u.caps, g = u.texGen;
      fl[8 + 4 * k] = genMode(caps, g, 0); fl[9 + 4 * k] = genMode(caps, g, 1);
      fl[10 + 4 * k] = genMode(caps, g, 2); fl[11 + 4 * k] = genMode(caps, g, 3);
      putN(w.genS, 4 * k, g[0].mode === 0x2400 ? g[0].eye : g[0].object, 4);
      putN(w.genT, 4 * k, g[1].mode === 0x2400 ? g[1].eye : g[1].object, 4);
      putN(w.genR, 4 * k, g[2].mode === 0x2400 ? g[2].eye : g[2].object, 4);
      putN(w.genQ, 4 * k, g[3].mode === 0x2400 ? g[3].eye : g[3].object, 4);
      putN(w.tm, 16 * k, k ? u.matrix.at(-1) : s.stacks[TEXTURE_MATRIX].at(-1), 16);
    }
    putN(w.mv, 0, mv, 16); putN(w.proj, 0, s.stacks[PROJECTION].at(-1), 16); putN(w.nmat, 0, normalMatrixOf(mv), 9);
    putN(w.sceneAmb, 0, s.sceneAmbient, 4); putMaterial(w.mF, s.material); putMaterial(w.mB, s.backMaterial);
    w.sh[0] = s.material.shininess; w.sh[1] = s.backMaterial.shininess;
    return {
      mv: keptArray('mv'), proj: keptArray('proj'), nmat: keptArray('nmat'), fl: keptArray('fl'), sceneAmb: keptArray('sceneAmb'), mF: keptArray('mF'), mB: keptArray('mB'), sh: keptArray('sh'),
      lPos: keptArray('lPos'), lAmb: keptArray('lAmb'), lDif: keptArray('lDif'), lSpe: keptArray('lSpe'), lAtt: keptArray('lAtt'), lSpot: keptArray('lSpot'), tm: keptArray('tm'),
      genS: keptArray('genS'), genT: keptArray('genT'), genR: keptArray('genR'), genQ: keptArray('genQ'), clipP: keptArray('clipP'),
    };
  }
  /*
   * The vertex shader's uniforms, once per state: the same cache as gpuState's, which every command
   * that is not a vertex's clears. Immediate mode asks for them at every glEnd.
   */
  let tnlFor = null, tnlVal = null;
  const tnlCached = () => { const st = gpuState(); if (tnlFor !== st) { tnlFor = st; tnlVal = tnlUniforms(); } return tnlVal; };
  /*
   * IMMEDIATE MODE on the GPU: between glBegin and glEnd each vertex's attributes are recorded as
   * given -- its position, the current colour, normal and each unit's coordinate (s, t, r, q), REC
   * floats -- and glEnd hands the primitive to makeWebGL, which batches consecutive primitives drawn
   * with the same state into one draw (Quake begins and ends a polygon per surface). A glMaterial
   * inside the primitive sends what was recorded through vertex() first, under the material it had,
   * and the rest of the primitive goes that way too.
   */
  const REC = 27;
  let rec = new Float32Array(REC * 1024), recN = 0, recFar = false;
  /*
   * A primitive whose coordinates reach past FAR goes through vertex() after all: the GPU clips it
   * itself, and a GPU's clipper has a range (SwiftShader draws nothing of a rectangle 10^6 times the
   * clip volume), where vertex()'s path has the guard band (clipGuard). Coordinates of objects drawn
   * the usual way are far inside it -- Quake's maps are within +-4096.
   */
  const FAR = 1e5;
  /*
   * ONLY WHERE THERE IS VERTEX WORK TO HAND OVER: lighting, texture generation, a user clip plane.
   * Unlit, a vertex is two matrix products in JavaScript, and that path batches across matrix changes
   * -- its triangles are in clip space -- where the shader's batch ends at each one: Tux Racer's
   * menus move the matrix for every widget, and taking them to the GPU made 526 draws a frame and
   * the frame three times slower (gl-bench).
   *
   * And wherever vertex programs are advertised or one has been loaded: ARB_position_invariant
   * promises that a program's position equals the fixed function's to the bit, and Doom 3 relies on
   * it, laying depth with the fixed function and then drawing light with GL_EQUAL. The program's
   * position is the shader's `proj * (mv * pos)`; a vertex transformed here in double precision would
   * differ in its last bits.
   */
  const generates = (caps) => caps.has(0x0c60) || caps.has(0x0c61) || caps.has(0x0c62) || caps.has(0x0c63);
  const vertexWork = () => vertexPrograms || s.vertexProgramLoaded || cubeUnit0() || s.caps.has(CAP.LIGHTING) || anyUserPlane()
    || generates(s.caps) || generates(s.units[1].caps) || generates(s.units[2].caps) || generates(s.units[3].caps);
  const SMALL_DRAW = 128;
  const gpuPrimitive = (mode) => !!webgl && tnl && s.renderMode === RENDER && !glsl.current() && mode >= 4 && mode <= 9 && vertexWork() && s.polyMode[0] === FILL && s.polyMode[1] === FILL;
  function recordVertex(x, y, z, w) {
    if ((recN + 1) * REC > rec.length) { const r = new Float32Array(rec.length * 2); r.set(rec); rec = r; }
    if (x > FAR || x < -FAR || y > FAR || y < -FAR || z > FAR || z < -FAR) recFar = true;
    const o = recN++ * REC, c = s.colour, n = s.normal, t = s.tex, u1 = s.units[1].coord, u2 = s.units[2].coord, u3 = s.units[3].coord;
    rec[o] = x; rec[o + 1] = y; rec[o + 2] = z; rec[o + 3] = w;
    rec[o + 4] = c[0]; rec[o + 5] = c[1]; rec[o + 6] = c[2]; rec[o + 7] = c[3];
    rec[o + 8] = t[0]; rec[o + 9] = t[1]; rec[o + 10] = t.length > 2 ? t[2] : 0; rec[o + 11] = 1;
    rec[o + 12] = n[0]; rec[o + 13] = n[1]; rec[o + 14] = n[2];
    rec[o + 15] = u1[0]; rec[o + 16] = u1[1]; rec[o + 17] = u1[2]; rec[o + 18] = u1[3];
    rec[o + 19] = u2[0]; rec[o + 20] = u2[1]; rec[o + 21] = u2[2]; rec[o + 22] = u2[3];
    rec[o + 23] = u3[0]; rec[o + 24] = u3[1]; rec[o + 25] = u3[2]; rec[o + 26] = u3[3];
  }
  // The recorded vertices through vertex(), each with the current values it was given, which are put back.
  function replayRecorded() {
    const keep = [s.colour, s.normal, s.tex, s.units[1].coord, s.units[2].coord, s.units[3].coord];
    s.gpuPrim = false;
    for (let i = 0; i < recN; i++) {
      const o = i * REC, r = (k, m) => Array.from(rec.subarray(o + k, o + k + m));
      s.colour = r(4, 4); s.tex = r(8, 3); s.normal = r(12, 3); s.units[1].coord = r(15, 4); s.units[2].coord = r(19, 4); s.units[3].coord = r(23, 4);
      vertex(rec[o], rec[o + 1], rec[o + 2], rec[o + 3]);
    }
    recN = 0;
    [s.colour, s.normal, s.tex, s.units[1].coord, s.units[2].coord, s.units[3].coord] = keep;
  }
  function endGpuPrimitive(mode) {
    const flat = s.shade === FLAT, n = recN;
    recN = 0;
    if ((flat && mode === 7 && s.fromArrays) || recFar) { recN = n; recFar = false; replayRecorded(); assemble(mode, s.verts); s.verts = []; return; }
    // A quad's diagonal follows clipping, as assemble's does: the recorded vertices transformed to ask.
    // Flat, both triangles take the fourth vertex's colour whichever the diagonal: cut along 1-3, so
    // that each ends with it.
    let cut02 = !!s.fromArrays && !s.indexed;
    if (mode === 7 && !s.fromArrays && !s.indexed && !flat) {
      const mv = s.stacks[MODELVIEW].at(-1), pr = s.stacks[PROJECTION].at(-1);
      cut02 = true;
      for (let i = 0, o = 0; i < n && cut02; i++, o += REC) {
        const eye = xform(mv, rec[o], rec[o + 1], rec[o + 2], rec[o + 3]);
        if (needsClip({ eye, clip: xform(pr, eye[0], eye[1], eye[2], eye[3]) })) cut02 = false;
      }
    }
    const tri = triangleIndices(mode, Array.from({ length: n }, (_, i) => i), flat, cut02);
    if (!tri || !tri.length) return;
    const st = gpuState();
    webgl.primitive(st, `tnl${st.multi ? '-multi' : ''}${st.cube >= 0 ? '-cube' : ''}${flat ? '-flat' : ''}`, tnlCached(), s.caps.has(CAP.CULL_FACE) ? [s.cullFace, s.frontFace] : null,
      rec.subarray(0, n * REC), n, tri);
    s.stats.triangles += tri.length / 3; s.stats.gpuDraws++;
    materialFollows();
  }
  // GL_COLOR_MATERIAL: the material follows the current colour, as vertex() leaves it.
  function materialFollows() {
    if (s.caps.has(CAP.LIGHTING) && s.caps.has(0x0b57)) {
      const { face, mode: cm } = s.colourMaterial;
      for (const m of face === FRONT ? [s.material] : face === BACK ? [s.backMaterial] : [s.material, s.backMaterial]) {
        if (cm === PNAME.AMBIENT_AND_DIFFUSE) { m.ambient = s.colour; m.diffuse = s.colour; }
        else if (cm === PNAME.AMBIENT) m.ambient = s.colour;
        else if (cm === PNAME.DIFFUSE) m.diffuse = s.colour;
        else if (cm === PNAME.SPECULAR) m.specular = s.colour;
        else if (cm === PNAME.EMISSION) m.emission = s.colour;
      }
    }
  }
  /*
   * A DISPLAY LIST'S GEOMETRY KEPT ON THE GPU. glEndList makes one command, __listMesh, of each recorded
   * Begin, elements, End of the arrays (listMeshes): the elements as recorded, and their vertices in
   * recordVertex's layout. Executed where a primitive would go to the vertex shader, the mesh's vertices
   * are sent once and drawn from there (makeWebGL's mesh()); anywhere else its elements are replayed one
   * by one, and so is its first execution, because a list some programs make again every frame is not
   * worth a place on the GPU. An array that was off when the list was compiled is the CURRENT value
   * when it is executed: the mesh says which it holds (`has`, a bit a location), the draw gives the rest.
   */
  const MESH_MIN_RUNS = 1;
  function listMeshes(cmds) {
    const out = [];
    for (let i = 0; i < cmds.length; i++) {
      const [name, args] = cmds[i];
      if (name !== 'glBegin' || args[0] < 4 || args[0] > 9) { out.push(cmds[i]); continue; }
      let e = i + 1;
      while (e < cmds.length && cmds[e][0] === '__listElement') e++;
      if (e === i + 1 || cmds[e]?.[0] !== '__listEndArrays' || !cmds[i + 1][1][0].v) { out.push(cmds[i]); continue; }
      out.push(['__listMesh', [{ mode: args[0], elements: cmds.slice(i + 1, e).map((c) => c[1][0]), runs: 0, vertices: null, has: 0, far: false, tris: [null, null], place: null }]]);
      i = e;
    }
    return out;
  }
  function meshVertices(mesh) {
    const { elements } = mesh, v = mesh.vertices = new Float32Array(REC * elements.length), e0 = elements[0];
    mesh.has = 1 | (e0.c ? 2 : 0) | (e0.t ? 4 : 0) | (e0.n ? 16 : 0) | (e0.u?.[1] ? 32 : 0) | (e0.u?.[2] ? 64 : 0) | (e0.u?.[3] ? 128 : 0);
    elements.forEach((e, i) => {
      const o = i * REC;
      for (const c of e.v) if (c > FAR || c < -FAR) mesh.far = true;
      putN(v, o, e.v, 3); v[o + 3] = 1;
      if (e.c) putN(v, o + 4, e.c, 4);
      if (e.t) { putN(v, o + 8, e.t, e.t.length); v[o + 11] = 1; }
      if (e.n) putN(v, o + 12, e.n, 3);
      if (e.u?.[1]) putN(v, o + 15, e.u[1], 4);
      if (e.u?.[2]) putN(v, o + 19, e.u[2], 4);
      if (e.u?.[3]) putN(v, o + 23, e.u[3], 4);
    });
  }
  /** Draw a list's mesh from the GPU; false when it has to be replayed. */
  function drawMesh(mesh) {
    const flat = s.shade === FLAT, { mode, elements } = mesh;
    if (!gpuPrimitive(mode) || (flat && mode === 7) || mesh.runs++ < MESH_MIN_RUNS) return false;
    if (!mesh.vertices) meshVertices(mesh);
    if (mesh.far) return false;
    const tri = mesh.tris[flat ? 1 : 0] ??= Uint32Array.from(triangleIndices(mode, elements.map((_, i) => i), flat, false));
    const t0 = s.tex, u = s.units, st = gpuState();
    const consts = { 1: s.colour, 2: [t0[0], t0[1], t0.length > 2 ? t0[2] : 0, 1], 4: [...s.normal, 0], 5: u[1].coord, 6: u[2].coord, 7: u[3].coord };
    if (tri.length && !webgl.mesh(st, `tnl${st.multi ? '-multi' : ''}${st.cube >= 0 ? '-cube' : ''}${flat ? '-flat' : ''}`, tnlCached(), s.caps.has(CAP.CULL_FACE) ? [s.cullFace, s.frontFace] : null, mesh, tri, consts)) return false;
    s.stats.triangles += tri.length / 3; s.stats.gpuDraws++;
    s.stats.meshes = (s.stats.meshes ?? 0) + 1;
    materialFollows();
    return true;
  }
  const forgetList = (n) => { for (const [name, args] of s.lists.get(n) ?? []) if (name === '__listMesh' && args[0].place) webgl?.dropMesh(args[0]); };
  /** Draw `count` elements of the enabled arrays on the GPU; false when the state is not one it covers. */
  function gpuArrays(mode, count, indexAt) {
    if (!webgl || !tnl || s.renderMode !== RENDER || glsl.current() || s.polyMode[0] !== FILL || s.polyMode[1] !== FILL) return false;
    // A small unlit draw is cheaper batched in clip space with its neighbours (see vertexWork): Cube
    // draws its world as some 1,700 strips a frame, and one GPU draw each halved its frame rate.
    if (count < SMALL_DRAW && !vertexWork()) return false;
    const flat = s.shade === FLAT;
    if (mode < 4 || mode > 9 || (flat && mode === 7)) return false;
    const va = s.arrays.vertex;
    if (!va.on || va.size < 2) return false;
    const list = [[0, va, false]];
    if (s.arrays.color.on) list.push([1, s.arrays.color, true]);
    if (s.arrays.tex.on) list.push([2, s.arrays.tex, false]);
    if (s.arrays.normal.on) list.push([4, s.arrays.normal, true]);
    for (let k = 1; k < UNITS; k++) if (s.units[k].array.on) list.push([4 + k, s.units[k].array, false]);
    for (const [, a] of list) if (!ARRAY_TYPES.has(a.type) || a.ptr % a.n || a.step % a.n) return false;
    // Every array in a buffer object WebGL can point at as it is: that buffer's copy on the GPU (see glarb.js's draw).
    const inBuffers = list.every(([, a]) => a.buffer && s.buffers.has(a.buffer) && a.offset % a.n === 0 && a.step <= 255);
    const run = inBuffers ? arrayRun(mode, count, indexAt) : null;
    const tri = run ? null : elementTriangles(mode, count, indexAt, flat);
    if (!run && !tri) return false;
    if (run ? !run.triangles : !tri.length) return true;
    // The lowest and highest index, for what is uploaded and rebased below; indices into buffers go as they are.
    const typed = tri instanceof Uint16Array || tri instanceof Uint32Array;
    let lo = Infinity, hi = -1;
    if (tri && !(inBuffers && typed)) for (let k = 0; k < tri.length; k++) { const i = tri[k]; if (i < lo) lo = i; if (i > hi) hi = i; }
    const t0 = s.tex, u = s.units;
    const consts = { 1: s.colour, 2: [t0[0], t0[1], t0.length > 2 ? t0[2] : 0, 1], 4: [...s.normal, 0], 5: u[1].coord, 6: u[2].coord, 7: u[3].coord };
    const st = gpuState();
    const key = `tnl${st.multi ? '-multi' : ''}${st.cube >= 0 ? '-cube' : ''}${flat ? '-flat' : ''}`;
    const cull = s.caps.has(CAP.CULL_FACE) ? [s.cullFace, s.frontFace] : null;
    if (inBuffers) {
      const attribs = list.map(([loc, a, norm]) => ({ loc, size: a.size, type: a.type, norm, stride: a.step, offset: a.offset, resident: { id: a.buffer, b: s.buffers.get(a.buffer) } }));
      const indices = run ?? (typed ? tri : hi < 65536 ? Uint16Array.from(tri) : Uint32Array.from(tri));
      webgl.drawArrays(st, key, tnlCached(), [], attribs, consts, indices, cull);
      s.stats.triangles += run ? run.triangles : tri.length / 3; s.stats.gpuDraws++;
      return true;
    }
    // The bytes each array spans for those elements, neighbouring spans (interleaved arrays) uploaded once.
    const spans = list.map(([loc, a, norm]) => ({ loc, a, norm, start: a.ptr + lo * a.step, end: a.ptr + hi * a.step + a.size * a.n }))
      .sort((x, y) => x.start - y.start);
    const ranges = [];
    for (const sp of spans) {
      const r = ranges.at(-1);
      if (r && sp.start <= r.end + 256) { r.end = Math.max(r.end, sp.end); r.spans.push(sp); }
      else ranges.push({ start: sp.start, end: sp.end, spans: [sp] });
    }
    const attribs = [], uploads = [];
    ranges.forEach((r, i) => {
      const base = r.start - r.start % 4;
      uploads.push(arrayBytes(base, r.end - base));
      for (const sp of r.spans) attribs.push({ loc: sp.loc, size: sp.a.size, type: sp.a.type, norm: sp.norm, stride: sp.a.step, range: i, offset: sp.start - base });
    });
    const indices = hi - lo < 65536 ? new Uint16Array(tri.length) : new Uint32Array(tri.length);
    for (let i = 0; i < tri.length; i++) indices[i] = tri[i] - lo;
    webgl.drawArrays(st, key, tnlCached(), uploads, attribs, consts, indices, cull);
    s.stats.triangles += tri.length / 3; s.stats.gpuDraws++;
    return true;
  }

  // --- clipping against the near plane (z + w >= 0), every attribute linear in clip space
  const lerpV = (a, b, t) => ({
    clip: a.clip.map((v, k) => v + (b.clip[k] - v) * t),
    colour: a.colour.map((v, k) => v + (b.colour[k] - v) * t),
    back: a.back && a.back.map((v, k) => v + (b.back[k] - v) * t),
    tex: [a.tex[0] + (b.tex[0] - a.tex[0]) * t, a.tex[1] + (b.tex[1] - a.tex[1]) * t],
    tex1: a.tex1 && [a.tex1[0] + (b.tex1[0] - a.tex1[0]) * t, a.tex1[1] + (b.tex1[1] - a.tex1[1]) * t],
    tex2: a.tex2 && [a.tex2[0] + (b.tex2[0] - a.tex2[0]) * t, a.tex2[1] + (b.tex2[1] - a.tex2[1]) * t],
    tex3: a.tex3 && [a.tex3[0] + (b.tex3[0] - a.tex3[0]) * t, a.tex3[1] + (b.tex3[1] - a.tex3[1]) * t],
    eyeZ: a.eyeZ + (b.eyeZ - a.eyeZ) * t,
    eye: a.eye && a.eye.map((v, k) => v + (b.eye[k] - v) * t),
  });
  function clipNear(poly) {
    let inside = true;
    for (let i = 0; i < poly.length; i++) if (poly[i].clip[2] + poly[i].clip[3] < 0) { inside = false; break; }
    if (inside) return poly;
    const d = (v) => v.clip[2] + v.clip[3];
    s.stats.clipped++;
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], da = d(a), db = d(b);
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) out.push(lerpV(a, b, da / (da - db)));
    }
    return out;
  }

  /*
   * The user clip planes (glClipPlane), in EYE space as GL 1.1 2.11 puts them: a point is kept where
   * plane . eye >= 0. After the near plane, so both rasterisers get the same clipped polygons.
   */
  const userPlanes = () => s.clipPlanes.map((p, i) => (p && s.caps.has(CAP.CLIP_PLANE0 + i) ? p : null)).filter(Boolean);
  const dotEye = (p, v) => p[0] * v.eye[0] + p[1] * v.eye[1] + p[2] * v.eye[2] + p[3] * v.eye[3];
  // Whether any user plane is on, without building the list: asked once per triangle.
  const anyUserPlane = () => { for (let i = 0; i < s.clipPlanes.length; i++) if (s.clipPlanes[i] && s.caps.has(CAP.CLIP_PLANE0 + i)) return true; return false; };
  function clipUser(poly) {
    if (!anyUserPlane()) return poly;
    for (const p of userPlanes()) {
      if (poly.length < 3) break;
      if (poly.every((v) => dotEye(p, v) >= 0)) continue;
      const out = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length], da = dotEye(p, a), db = dotEye(p, b);
        if (da >= 0) out.push(a);
        if ((da >= 0) !== (db >= 0)) out.push(lerpV(a, b, da / (da - db)));
      }
      poly = out;
    }
    return poly;
  }
  function clipUserSegment(seg) {
    for (const p of userPlanes()) {
      if (seg.length < 2) break;
      const [a, b] = seg, da = dotEye(p, a), db = dotEye(p, b);
      if (da < 0 && db < 0) return [];
      if (da < 0) seg = [lerpV(a, b, da / (da - db)), b];
      else if (db < 0) seg = [a, lerpV(a, b, da / (da - db))];
    }
    return seg;
  }

  /*
   * THE GUARD BAND. GL clips a primitive to the clip volume whatever its size (2.12); a GPU does not
   * always: SwiftShader draws nothing of a rectangle whose corners are 10^6 times the volume (10^5 it
   * draws), Mesa's llvmpipe loses a corner of one at 10^8, and where a GPU gives up is its own. So a
   * polygon reaching beyond GUARD times the volume in x or y is clipped HERE to those planes,
   * attributes linear in clip space as GL's clipping takes them, and each rasteriser clips what is left
   * to the window. Both rasterisers, so that both are given the same polygons. Anything within the
   * band -- every primitive of an ordinary frame -- is drawn as it is.
   */
  const GUARD = 1e4;
  const guardPlanes = [(v) => GUARD * v.clip[3] - v.clip[0], (v) => GUARD * v.clip[3] + v.clip[0],
    (v) => GUARD * v.clip[3] - v.clip[1], (v) => GUARD * v.clip[3] + v.clip[1]];
  const outsideGuard = (v) => { const g = GUARD * v.clip[3]; return v.clip[0] > g || v.clip[0] < -g || v.clip[1] > g || v.clip[1] < -g; };
  function clipGuard(poly) {
    let out = true;
    for (let i = 0; i < poly.length; i++) if (outsideGuard(poly[i])) { out = false; break; }
    if (out) return poly;
    for (const d of guardPlanes) {
      if (poly.length < 2) break;
      const next = [];
      for (let i = 0; i < poly.length; i++) {
        if (poly.length === 2 && i === 1) break;               // a segment: one edge, not a closed loop
        const a = poly[i], b = poly[(i + 1) % poly.length], da = d(a), db = d(b);
        if (da >= 0) next.push(a);
        if ((da >= 0) !== (db >= 0)) next.push(lerpV(a, b, da / (da - db)));
        if (poly.length === 2 && db >= 0) next.push(b);
      }
      poly = next;
    }
    return poly;
  }

  // --- rasterisation
  /** The pixels a fragment may land on: the viewport the view volume maps to, cut by the scissor box. */
  function drawBox() {
    const [vx, vy, vw, vh] = s.viewport;
    let x0 = Math.max(0, vx), y0 = Math.max(0, vy), x1 = Math.min(s.width, vx + vw) - 1, y1 = Math.min(s.height, vy + vh) - 1;
    if (s.caps.has(CAP.SCISSOR_TEST)) {
      const [sx, sy, sw, sh] = s.scissor;
      x0 = Math.max(x0, sx); y0 = Math.max(y0, sy); x1 = Math.min(x1, sx + sw - 1); y1 = Math.min(y1, sy + sh - 1);
    }
    return [x0, y0, x1, y1];
  }
  function toWindow(v) {
    const [x, y, z, w] = v.clip, [vx, vy, vw, vh] = s.viewport, [n, f] = s.depthRange;
    return { x: (x / w + 1) * vw / 2 + vx, y: (y / w + 1) * vh / 2 + vy, z: n + (f - n) * (z / w + 1) / 2, iw: 1 / w, v };
  }
  /*
   * GL_CLAMP is not CLAMP_TO_EDGE (GL 1.1, 3.8.1): the coordinate is clamped to [0, 1], and a linear
   * filter that reaches past the image there takes the BORDER colour (transparent black unless
   * GL_TEXTURE_BORDER_COLOR says otherwise) -- the darker rim Mesa draws round Cube's HUD icons.
   *
   * The sampling path allocates nothing: a texel is an offset into its level (-1 for the border),
   * and a filter writes its four components into the array it is handed. The arithmetic is the
   * expressions it always was, so a picture is the same to the bit.
   */
  const BORDER = [0, 0, 0, 0];
  /** GL_MIRRORED_REPEAT: every other copy of the image backwards, the period 2n. */
  const mirror = (i, n) => { const m = ((i % (2 * n)) + 2 * n) % (2 * n); return m < n ? m : 2 * n - 1 - m; };
  /** Where texel (i, j) of level L is after wrapping, or -1 for the border (a linear filter past GL_CLAMP's edge). */
  function texelAt(t, L, i, j, border) {
    if (border && ((t.wrapS === TEX.CLAMP && (i < 0 || i >= L.w)) || (t.wrapT === TEX.CLAMP && (j < 0 || j >= L.h)))) return -1;
    // REPEAT on a power-of-two size is a mask: the same residue as ((i % w) + w) % w for any int i.
    if (t.wrapS === TEX.REPEAT) i = (L.w & (L.w - 1)) === 0 ? i & (L.w - 1) : ((i % L.w) + L.w) % L.w;
    else if (t.wrapS === TEX.MIRRORED) i = mirror(i, L.w);
    else i = Math.min(L.w - 1, Math.max(0, i));
    if (t.wrapT === TEX.REPEAT) j = (L.h & (L.h - 1)) === 0 ? j & (L.h - 1) : ((j % L.h) + L.h) % L.h;
    else if (t.wrapT === TEX.MIRRORED) j = mirror(j, L.h);
    else j = Math.min(L.h - 1, Math.max(0, j));
    return (j * L.w + i) * 4;
  }
  function filter(t, lv, u, v, linear, out) {
    if (t.wrapS === TEX.CLAMP) u = clamp01(u);
    if (t.wrapT === TEX.CLAMP) v = clamp01(v);
    const L = t.levels[lv], x = u * L.w, y = v * L.h, D = L.depth ? L.floats : L.data, one = L.depth ? 1 : 255;
    if (!linear) {
      const o = texelAt(t, L, Math.floor(x), Math.floor(y), false);
      out[0] = D[o] / one; out[1] = D[o + 1] / one; out[2] = D[o + 2] / one; out[3] = D[o + 3] / one;
      return out;
    }
    const x0 = Math.floor(x - 0.5), y0 = Math.floor(y - 0.5), a = x - 0.5 - x0, b = y - 0.5 - y0;
    const o00 = texelAt(t, L, x0, y0, true), o10 = texelAt(t, L, x0 + 1, y0, true), o01 = texelAt(t, L, x0, y0 + 1, true), o11 = texelAt(t, L, x0 + 1, y0 + 1, true);
    const Bc = t.border ?? BORDER;
    for (let k = 0; k < 4; k++) {
      const c00 = o00 < 0 ? Bc[k] : D[o00 + k] / one, c10 = o10 < 0 ? Bc[k] : D[o10 + k] / one;
      const c01 = o01 < 0 ? Bc[k] : D[o01 + k] / one, c11 = o11 < 0 ? Bc[k] : D[o11 + k] / one;
      out[k] = (1 - a) * (1 - b) * c00 + a * (1 - b) * c10 + (1 - a) * b * c01 + a * b * c11;
    }
    return out;
  }
  const FILTER_A = [0, 0, 0, 0], FILTER_B = [0, 0, 0, 0];
  const mipmapped = (f) => f === TEX.NN || f === TEX.LN || f === TEX.NL || f === TEX.LL;
  function complete(t) {
    const L0 = t.levels[t.baseLevel];
    if (!L0) return false;
    if (!mipmapped(t.min)) return true;
    if (t.baseLevel > t.maxLevel) return false;
    let w = L0.w, h = L0.h, d = L0.d ?? 1, lv = t.baseLevel;
    for (;;) {
      const L = t.levels[lv];
      if (!L || L.w !== w || L.h !== h || (L.d ?? 1) !== d) return false;
      if ((w === 1 && h === 1 && d === 1) || lv === t.maxLevel) return true;
      w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); d = Math.max(1, d >> 1); lv++;
    }
  }
  /** The texture colour at (u, v) with scale factor rho (texels of the base level per pixel), by the spec's rules -- in an array
   *  that the next call reuses: envApply reads it at once. */
  function sample(t, u, v, rho) {
    const lambda = Math.log2(rho);
    const c = t.mag === TEX.LINEAR && (t.min === TEX.NN || t.min === TEX.NL) ? 0.5 : 0;
    const base = t.baseLevel;
    if (lambda <= c) return filter(t, base, u, v, t.mag === TEX.LINEAR, FILTER_A);
    if (!mipmapped(t.min)) return filter(t, base, u, v, t.min === TEX.LINEAR, FILTER_A);
    const L0 = t.levels[base], q = Math.min(31 - Math.clz32(Math.max(L0.w, L0.h)), t.maxLevel - base), linear = t.min === TEX.LN || t.min === TEX.LL;
    if (t.min === TEX.NN || t.min === TEX.LN) {
      const d = lambda <= 0.5 ? 0 : Math.min(q, Math.ceil(lambda + 0.5) - 1);
      return filter(t, base + d, u, v, linear, FILTER_A);
    }
    if (lambda >= q) return filter(t, base + q, u, v, linear, FILTER_A);
    const d1 = Math.floor(lambda), fr = lambda - d1;
    const a = filter(t, base + d1, u, v, linear, FILTER_A), b = filter(t, base + d1 + 1, u, v, linear, FILTER_B);
    for (let k = 0; k < 4; k++) a[k] = (1 - fr) * a[k] + fr * b[k];
    return a;
  }
  /*
   * The units a fragment goes through, in order: those enabled whose texture is complete (an incomplete
   * one is as if disabled, 3.8.10). ARB_shadow's comparison is refused here, not where it is set: a fragment
   * program without ARB_fragment_program_shadow's option samples as if GL_TEXTURE_COMPARE_MODE were NONE. Unit 0 by itself in a classic environment is the one-unit path.
   */
  function textureStages() {
    const out = [];
    const compareRefused = (t) => {
      if (t.compareMode && t.levels[t.baseLevel]?.depth && !s.caps.has(0x8804)) throw new Error('gl: a depth texture compared with R by the fixed function (ARB_shadow) is not implemented');
    };
    const id0 = unit0();
    if (id0 !== null) { const t = s.textures.get(id0); if (t && complete(t)) { compareRefused(t); out.push({ k: 0, key: 'tex', t, env: s.envMode, combine: s.combine }); } }
    for (let k = 1; k < UNITS; k++) {
      const u = s.units[k];
      if (!u.caps.has(CAP.TEXTURE_2D)) continue;
      const t = s.textures.get(u.bound);
      if (t && complete(t)) compareRefused(t);
      if (t && complete(t)) out.push({ k, key: `tex${k}`, t, env: u.envMode, combine: u.combine });
    }
    return out;
  }
  // The environments the one-unit program has no code for: a batch under one is a multitexture batch, whatever its units.
  const MULTI_ENV = new Set([TEX.COMBINE, TEX.ADD, TEX.BLEND]);
  const oneUnit = (st) => st.length === 1 && st[0].k === 0 && !MULTI_ENV.has(st[0].env);
  // A texel as GL_COMBINE's TEXTURE source has it (table 3.15): what the base format lacks, 0 or 1.
  function texSource(base, ct) {
    if (base === 'RGB') return [ct[0], ct[1], ct[2], 1];
    if (base === 'L') return [ct[0], ct[0], ct[0], 1];
    if (base === 'LA') return [ct[0], ct[0], ct[0], ct[3]];
    if (base === 'I') return [ct[0], ct[0], ct[0], ct[0]];
    if (base === 'A') return [0, 0, 0, ct[3]];
    return [ct[0], ct[1], ct[2], ct[3]];
  }
  function combineApply(c, base, ct, prev, prim) {
    const T = texSource(base, ct);
    const src = (x) => (x === 0x1702 ? T : x === 0x8576 ? c.colour : x === 0x8577 ? prim : prev);
    const fn = (f, a0, a1, a2) => (f === 0x1e01 ? a0 : f === 0x2100 ? a0 * a1 : f === 0x0104 ? a0 + a1 : f === 0x8574 ? a0 + a1 - 0.5
      : f === 0x8575 ? a0 * a2 + a1 * (1 - a2) : a0 - a1);
    const out = [0, 0, 0, 0];
    const argRGB = (i, k) => { const v = src(c.srcRGB[i]), o = c.opRGB[i]; return o === 0x300 ? v[k] : o === 0x301 ? 1 - v[k] : o === 0x302 ? v[3] : 1 - v[3]; };
    if (c.rgb === 0x86ae || c.rgb === 0x86af) {
      let d = 0;
      for (let k = 0; k < 3; k++) d += (argRGB(0, k) - 0.5) * (argRGB(1, k) - 0.5);
      const v = clamp01(4 * d * c.scaleRGB);
      out[0] = out[1] = out[2] = v;
      if (c.rgb === 0x86af) { out[3] = v; return out; }
    } else for (let k = 0; k < 3; k++) out[k] = clamp01(fn(c.rgb, argRGB(0, k), argRGB(1, k), argRGB(2, k)) * c.scaleRGB);
    const argA = (i) => { const a = src(c.srcA[i])[3]; return c.opA[i] === 0x302 ? a : 1 - a; };
    out[3] = clamp01(fn(c.alpha, argA(0), argA(1), argA(2)) * c.scaleA);
    return out;
  }
  function envApply(cf, ct, base, m = s.envMode, cc = s.combine.colour) {
    const rgb = base === 'RGB' || base === 'RGBA', lum = base === 'L' || base === 'LA';
    const hasA = base === 'RGBA' || base === 'A' || base === 'LA';
    const T = base === 'I' ? [ct[0], ct[0], ct[0], ct[0]] : lum ? [ct[0], ct[0], ct[0], ct[3]] : ct;
    if (m === TEX.REPLACE) {
      if (base === 'A') return [cf[0], cf[1], cf[2], T[3]];
      return [T[0], T[1], T[2], hasA || base === 'I' ? T[3] : cf[3]];
    }
    if (m === TEX.DECAL) {
      if (base === 'RGB') return [T[0], T[1], T[2], cf[3]];
      return [0, 1, 2].map((k) => cf[k] * (1 - T[3]) + T[k] * T[3]).concat(cf[3]);
    }
    // ADD (GL 1.3, table 3.23) and BLEND (GL 1.1, table 3.11), the environment's colour the one the texture mixes in
    if (m === TEX.ADD || m === TEX.BLEND) {
      const f = m === TEX.ADD ? (k) => clamp01(cf[k] + T[k]) : (k) => cf[k] * (1 - T[k]) + cc[k] * T[k];
      return [...(base === 'A' ? cf.slice(0, 3) : [f(0), f(1), f(2)]), base === 'I' ? f(3) : hasA ? cf[3] * T[3] : cf[3]];
    }
    // MODULATE
    if (base === 'A') return [cf[0], cf[1], cf[2], cf[3] * T[3]];
    return [cf[0] * T[0], cf[1] * T[1], cf[2] * T[2], hasA || base === 'I' ? cf[3] * T[3] : cf[3]];
  }
  const BLEND = (f, src, dst, sa, da) => {
    switch (f) {
      case 0: return [0, 0, 0, 0]; case 1: return [1, 1, 1, 1];
      case 0x300: return src; case 0x301: return src.map((x) => 1 - x);
      case 0x302: return [sa, sa, sa, sa]; case 0x303: return [1 - sa, 1 - sa, 1 - sa, 1 - sa];
      case 0x304: return [da, da, da, da]; case 0x305: return [1 - da, 1 - da, 1 - da, 1 - da];
      case 0x306: return dst; case 0x307: return dst.map((x) => 1 - x);
      case 0x308: { const k = Math.min(sa, 1 - da); return [k, k, k, 1]; }
      case 0x8001: return s.blendColour; case 0x8002: return s.blendColour.map((x) => 1 - x);
      case 0x8003: { const k = s.blendColour[3]; return [k, k, k, k]; } case 0x8004: { const k = 1 - s.blendColour[3]; return [k, k, k, k]; }
      default: throw new Error(`gl: blend factor 0x${f.toString(16)}`);
    }
  };
  /*
   * One fragment: fog, the alpha and depth tests, blending, the write. Scalars where it was arrays,
   * and the same expressions: the per-pixel arrays were most of the garbage the rasteriser made.
   */
  // Whether the triangle rasterised now faces back: its fragments take the back stencil state. Points, lines and pixels face front (GL 2.0, 4.1.5).
  let facingBack = false;
  function fragment(i, z, col, eyeZ) {
    let c0 = col[0], c1 = col[1], c2 = col[2];
    const c3 = col[3];
    if (s.caps.has(CAP.FOG)) {
      const F = s.fog;
      let f = F.mode === FOG.LINEAR ? (F.end - eyeZ) / (F.end - F.start)
        : F.mode === FOG.EXP ? Math.exp(-F.density * eyeZ) : Math.exp(-((F.density * eyeZ) ** 2));
      f = clamp01(f);
      c0 = f * c0 + (1 - f) * F.colour[0]; c1 = f * c1 + (1 - f) * F.colour[1]; c2 = f * c2 + (1 - f) * F.colour[2];
    }
    if (s.caps.has(CAP.ALPHA_TEST) && !compare(s.alphaFunc, c3, s.alphaRef)) return;
    const stencil = s.stencil && s.caps.has(CAP.STENCIL_TEST), ops = facingBack ? s.stencilOpBack : s.stencilOp;
    if (stencil) {
      const [fn, ref, mask] = facingBack ? s.stencilFuncBack : s.stencilFunc, m = mask & 0xff;
      if (!compare(fn, (ref < 0 ? 0 : ref > 255 ? 255 : ref) & m, s.stencil[i] & m)) { stencilUpdate(i, ops[0]); return; }
    }
    if (s.depth && s.caps.has(CAP.DEPTH_TEST)) {
      if (!compare(s.depthFunc, z, s.depth[i])) { if (stencil) stencilUpdate(i, ops[1]); return; }
      if (s.depthMask) s.depth[i] = z;
    }
    if (stencil) stencilUpdate(i, ops[2]);
    const o = i * 4;
    let o0 = clamp01(c0), o1 = clamp01(c1), o2 = clamp01(c2), o3 = clamp01(c3);
    if (s.caps.has(0x0bf2)) {
      // GL_COLOR_LOGIC_OP: the operation on the 8-bit source and destination, blending not applied (4.1.9)
      const m = s.colorMask, src = [o0, o1, o2, o3];
      for (let k = 0; k < 4; k++) if (m[k]) s.color[o + k] = LOGIC_OP(s.logicOp, Math.round(src[k] * 255), s.color[o + k]) & 0xff;
      s.stats.fragments++;
      return;
    }
    if (s.caps.has(CAP.BLEND)) {
      const out = [o0, o1, o2, o3];
      const dst = [s.color[o] / 255, s.color[o + 1] / 255, s.color[o + 2] / 255, s.color[o + 3] / 255];
      const sf = BLEND(s.blend[0], out, dst, out[3], dst[3]), df = BLEND(s.blend[1], out, dst, out[3], dst[3]);
      // alpha by its own factors (glBlendFuncSeparate), the same ones unless a program set others
      const sa = s.blend[2] === s.blend[0] ? sf[3] : BLEND(s.blend[2], out, dst, out[3], dst[3])[3];
      const da = s.blend[3] === s.blend[1] ? df[3] : BLEND(s.blend[3], out, dst, out[3], dst[3])[3];
      const [eq, eqA] = s.blendEq;
      if (eq === 0x8006 && eqA === 0x8006) {
        o0 = clamp01(out[0] * sf[0] + dst[0] * df[0]); o1 = clamp01(out[1] * sf[1] + dst[1] * df[1]);
        o2 = clamp01(out[2] * sf[2] + dst[2] * df[2]); o3 = clamp01(out[3] * sa + dst[3] * da);
      } else {
        // MIN and MAX take the colours themselves, no factor (GL 1.4, 4.1.8)
        const by = (e, x, f, y, g) => clamp01(e === 0x8006 ? x * f + y * g : e === 0x800a ? x * f - y * g : e === 0x800b ? y * g - x * f : e === 0x8007 ? Math.min(x, y) : Math.max(x, y));
        o0 = by(eq, out[0], sf[0], dst[0], df[0]); o1 = by(eq, out[1], sf[1], dst[1], df[1]);
        o2 = by(eq, out[2], sf[2], dst[2], df[2]); o3 = by(eqA, out[3], sa, dst[3], da);
      }
    }
    const m = s.colorMask;
    if (m[0]) s.color[o] = Math.round(o0 * 255);
    if (m[1]) s.color[o + 1] = Math.round(o1 * 255);
    if (m[2]) s.color[o + 2] = Math.round(o2 * 255);
    if (m[3]) s.color[o + 3] = Math.round(o3 * 255);
    s.stats.fragments++;
  }
  // The reference as asked: clamped to what the bound buffer's bits hold (GL 2.0, 4.1.5), 0 with none, as Mesa answers.
  const stencilRef = (f) => Math.min(Math.max(f[1], 0), s.stencil ? 255 : 0);
  function stencilFaces(face, field, v) {
    if (face !== 0x0404 && face !== 0x0405 && face !== 0x0408) { s.error ||= 0x0500; return; }
    if (face !== 0x0405) s[field] = v;
    if (face !== 0x0404) s[`${field}Back`] = Array.isArray(v) ? [...v] : v;
  }
  /** A stencil operation (GL 1.1 4.1.4) on one pixel, through the write mask (the back faces' for a back-facing triangle's). */
  function stencilUpdate(i, op) {
    const old = s.stencil[i];
    let v;
    switch (op) {
      case 0x1e00: return;                                                     // KEEP
      case 0: v = 0; break;                                                    // ZERO
      case 0x1e01: { const r = (facingBack ? s.stencilFuncBack : s.stencilFunc)[1]; v = r < 0 ? 0 : r > 255 ? 255 : r; break; }   // REPLACE
      case 0x1e02: v = old === 255 ? 255 : old + 1; break;                     // INCR, saturating
      case 0x1e03: v = old === 0 ? 0 : old - 1; break;                         // DECR, saturating
      case 0x150a: v = ~old & 0xff; break;                                     // INVERT
      default: throw new Error(`gl: stencil operation 0x${op.toString(16)}`);
    }
    const wm = (facingBack ? s.stencilWriteMaskBack : s.stencilWriteMask) & 0xff;
    s.stencil[i] = (old & ~wm) | (v & wm);
  }
  /** A perspective-correct attribute from its value at the three vertices: attribute/w over 1/w. */
  const persp = (l0, l1, l2, iw, P, Q, R, aP, aQ, aR) => (l0 * aP * P.iw + l1 * aQ * Q.iw + l2 * aR * R.iw) / iw;
  /*
   * llvmpipe snaps a vertex to 1/256 of a pixel before it rasterises (lp_setup_tri: FIXED_ORDER 8,
   * rounding half away from zero): 12.5000025, which -0.9f takes to on a 250-pixel viewport, is 12.5
   * there, a centre on the edge -- whose pixel the fill rule then gives to the triangle.
   */
  const snap = (V) => { const r = (c) => (c >= 0 ? Math.floor(c * 256 + 0.5) : -Math.floor(-c * 256 + 0.5)) / 256; return { ...V, x: r(V.x), y: r(V.y) }; };
  function rasterTriangle(A, B, C, flatColour) {
    A = snap(A); B = snap(B); C = snap(C);
    const area = (B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y);
    if (area === 0) return;
    const [P, Q, R] = area > 0 ? [A, B, C] : [A, C, B];
    const ar = Math.abs(area);
    const W = s.width;
    // The view volume's x and y planes, clipped here as the viewport rectangle they map to: GLQuake's
    // 3-D view is 432 lines over a 480-line window, and a floor that ran past it painted over the
    // status bar below.
    const [bx0, by0, bx1, by1] = drawBox();
    const x0 = Math.max(bx0, Math.floor(Math.min(P.x, Q.x, R.x))), x1 = Math.min(bx1, Math.ceil(Math.max(P.x, Q.x, R.x)));
    const y0 = Math.max(by0, Math.floor(Math.min(P.y, Q.y, R.y))), y1 = Math.min(by1, Math.ceil(Math.max(P.y, Q.y, R.y)));
    if (x1 < x0 || y1 < y0) return;                     // wholly outside the viewport: no pixel
    // The fill rule, in GL's bottom-up window space: an edge owns its pixels if it goes down (a left
    // edge of a CCW triangle) or is horizontal going right (a BOTTOM edge) -- llvmpipe's top-left rule
    // in a framebuffer object, whose first row is GL's bottom one.
    const owns = (u, v) => { const dy = v.y - u.y, dx = v.x - u.x; return dy < 0 || (dy === 0 && dx > 0); };
    const eQR = owns(Q, R), eRP = owns(R, P), ePQ = owns(P, Q);
    // The edge functions (v.x - u.x) * (py - u.y) - (v.y - u.y) * (px - u.x), their constant
    // differences taken once. An edge two triangles share is walked u->v by one and v->u by the other;
    // evaluated each its own way, the two roundings need not be opposite, and a pixel centre on the edge
    // went to neither (a row of holes along a quad's diagonal). So an edge is always evaluated from its
    // lower endpoint (by y, then x) and negated for the other direction: exactly opposite values, and
    // the top-left rule gives the pixel to one triangle.
    const edgeFn = (u, v) => {
      if (u.y < v.y || (u.y === v.y && u.x < v.x)) { const dx = v.x - u.x, dy = v.y - u.y; return (cx, cy) => dx * (cy - u.y) - dy * (cx - u.x); }
      const dx = u.x - v.x, dy = u.y - v.y;
      return (cx, cy) => -(dx * (cy - v.y) - dy * (cx - v.x));
    };
    const eQ = edgeFn(Q, R), eR = edgeFn(R, P), eP = edgeFn(P, Q);
    const stages = textureStages();
    const t = oneUnit(stages) ? stages[0].t : null;
    const textured = !!t;
    // More than unit 0, or a combiner: each unit in turn, its own coordinate and level of detail.
    const multi = !textured && stages.length ? stages : null;
    const fog = s.caps.has(CAP.FOG);
    let zoff = 0;
    if (s.caps.has(CAP.POLYGON_OFFSET_FILL) && (s.polygonOffset[0] || s.polygonOffset[1])) {
      const dzdx = ((B.z - A.z) * (C.y - A.y) - (C.z - A.z) * (B.y - A.y)) / area;
      const dzdy = ((C.z - A.z) * (B.x - A.x) - (B.z - A.z) * (C.x - A.x)) / area;
      zoff = s.polygonOffset[0] * Math.max(Math.abs(dzdx), Math.abs(dzdy)) + s.polygonOffset[1] / 16777215;
    }
    const Pv = P.v, Qv = Q.v, Rv = R.v;
    /*
     * The level of detail, per 2x2 quad of pixels from its top-left pixel, the way a GPU (and llvmpipe)
     * takes it: all four pixels of a quad share it, so it is computed once a quad and kept by quad
     * column for the row pair.
     */
    const L0 = textured ? t.levels[t.baseLevel] : null, qc0 = x0 >> 1, quads = (x1 >> 1) - qc0 + 1;
    const rhoOf = textured ? new Float64Array(quads) : null, rhoRow = textured ? new Int32Array(quads).fill(-1) : null;
    if (multi) for (const S of multi) { S.L0 = S.t.levels[S.t.baseLevel]; S.rhoOf = new Float64Array(quads); S.rhoRow = new Int32Array(quads).fill(-1); }
    const texAtK = (cx, cy, key, k) => {
      const l0 = eQ(cx, cy) / ar, l1 = eR(cx, cy) / ar, l2 = eP(cx, cy) / ar;
      const iw = l0 * P.iw + l1 * Q.iw + l2 * R.iw;
      return persp(l0, l1, l2, iw, P, Q, R, Pv[key][k], Qv[key][k], Rv[key][k]);
    };
    const quadRhoK = (px, py, key, L) => {
      const qx = (px & ~1) + 0.5, qy = (py & ~1) + 0.5;
      const u0 = texAtK(qx, qy, key, 0), v0 = texAtK(qx, qy, key, 1);
      const dudx = (texAtK(qx + 1, qy, key, 0) - u0) * L.w, dvdx = (texAtK(qx + 1, qy, key, 1) - v0) * L.h;
      const dudy = (texAtK(qx, qy + 1, key, 0) - u0) * L.w, dvdy = (texAtK(qx, qy + 1, key, 1) - v0) * L.h;
      return Math.max(Math.hypot(dudx, dvdx), Math.hypot(dudy, dvdy));
    };
    const texAt = (cx, cy, k) => {
      const l0 = eQ(cx, cy) / ar, l1 = eR(cx, cy) / ar, l2 = eP(cx, cy) / ar;
      const iw = l0 * P.iw + l1 * Q.iw + l2 * R.iw;
      return persp(l0, l1, l2, iw, P, Q, R, Pv.tex[k], Qv.tex[k], Rv.tex[k]);
    };
    const quadRho = (px, py) => {
      const qx = (px & ~1) + 0.5, qy = (py & ~1) + 0.5;
      const u0 = texAt(qx, qy, 0), v0 = texAt(qx, qy, 1);
      const dudx = (texAt(qx + 1, qy, 0) - u0) * L0.w, dvdx = (texAt(qx + 1, qy, 1) - v0) * L0.h;
      const dudy = (texAt(qx, qy + 1, 0) - u0) * L0.w, dvdy = (texAt(qx, qy + 1, 1) - v0) * L0.h;
      return Math.max(Math.hypot(dudx, dvdx), Math.hypot(dudy, dvdy));
    };
    const stip = polyStipple();
    for (let py = y0; py <= y1; py++) {
      const cy = py + 0.5, row = py >> 1;
      for (let px = x0; px <= x1; px++) {
        if (stip && !((stip[py & 31] >>> (31 - (px & 31))) & 1)) continue;
        const cx = px + 0.5;
        const w0 = eQ(cx, cy), w1 = eR(cx, cy), w2 = eP(cx, cy);
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        if ((w0 === 0 && !eQR) || (w1 === 0 && !eRP) || (w2 === 0 && !ePQ)) continue;
        const l0 = w0 / ar, l1 = w1 / ar, l2 = w2 / ar;
        const iw = l0 * P.iw + l1 * Q.iw + l2 * R.iw;
        // Rounded to the depth buffer's own precision BEFORE the test: comparing a double with the
        // float32 an earlier pass stored made LEQUAL fail wherever the rounding went down, and a second
        // pass over the same polygon (Quake's lightmaps) vanished on alternate rows.
        const z = Math.fround(zoff ? clamp01(l0 * P.z + l1 * Q.z + l2 * R.z + zoff) : l0 * P.z + l1 * Q.z + l2 * R.z);
        let col = flatColour ?? [
          persp(l0, l1, l2, iw, P, Q, R, Pv.colour[0], Qv.colour[0], Rv.colour[0]),
          persp(l0, l1, l2, iw, P, Q, R, Pv.colour[1], Qv.colour[1], Rv.colour[1]),
          persp(l0, l1, l2, iw, P, Q, R, Pv.colour[2], Qv.colour[2], Rv.colour[2]),
          persp(l0, l1, l2, iw, P, Q, R, Pv.colour[3], Qv.colour[3], Rv.colour[3]),
        ];
        if (textured) {
          const u = persp(l0, l1, l2, iw, P, Q, R, Pv.tex[0], Qv.tex[0], Rv.tex[0]);
          const v = persp(l0, l1, l2, iw, P, Q, R, Pv.tex[1], Qv.tex[1], Rv.tex[1]);
          const qc = (px >> 1) - qc0;
          if (rhoRow[qc] !== row) { rhoRow[qc] = row; rhoOf[qc] = quadRho(px, py); }
          col = envApply(col, sample(t, u, v, rhoOf[qc]), t.base);
        } else if (multi) {
          const prim = col, qc = (px >> 1) - qc0;
          for (const S of multi) {
            const key = S.key;
            const u = persp(l0, l1, l2, iw, P, Q, R, Pv[key][0], Qv[key][0], Rv[key][0]);
            const v = persp(l0, l1, l2, iw, P, Q, R, Pv[key][1], Qv[key][1], Rv[key][1]);
            if (S.rhoRow[qc] !== row) { S.rhoRow[qc] = row; S.rhoOf[qc] = quadRhoK(px, py, key, S.L0); }
            const ct = sample(S.t, u, v, S.rhoOf[qc]);
            col = S.env === TEX.COMBINE ? combineApply(S.combine, S.t.base, ct, col, prim) : envApply(col, ct, S.t.base, S.env, S.combine.colour);
          }
        }
        fragment(py * W + px, z, col, fog ? persp(l0, l1, l2, iw, P, Q, R, Pv.eyeZ, Qv.eyeZ, Rv.eyeZ) : 0);
      }
    }
  }
  /*
   * SELECTION AND FEEDBACK (GL 1.1 5.2, 5.3), as Mesa's draw module gives them each primitive: clipped
   * to the view volume and the user planes, culled, never rasterised. Selection takes the window depth
   * of every vertex left; feedback writes a token and the vertices -- a polygon as the triangles of a
   * fan, a clipped one fanned as gallium's clipper fans it (the last two vertices, then the first).
   */
  const volumePlanes = [(v) => v.clip[3] + v.clip[0], (v) => v.clip[3] - v.clip[0], (v) => v.clip[3] + v.clip[1],
    (v) => v.clip[3] - v.clip[1], (v) => v.clip[3] + v.clip[2], (v) => v.clip[3] - v.clip[2]];
  function clipVolume(poly) {
    for (const d of volumePlanes) {
      if (poly.length < 2 || poly.every((v) => d(v) >= 0)) continue;
      const out = [];
      if (poly.length === 2) {
        const [a, b] = poly, da = d(a), db = d(b);
        if (da < 0 && db < 0) return [];
        poly = da < 0 ? [lerpV(a, b, da / (da - db)), b] : [a, lerpV(a, b, da / (da - db))];
        continue;
      }
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length], da = d(a), db = d(b);
        if (da >= 0) out.push(a);
        if ((da >= 0) !== (db >= 0)) out.push(lerpV(a, b, da / (da - db)));
      }
      poly = out;
    }
    return poly;
  }
  /** Selection: a hit, at a window depth. */
  function hitAt(z) { const q = s.select; q.hit = true; if (z < q.min) q.min = z; if (z > q.max) q.max = z; }
  /** Feedback: one value, counted whether or not the buffer holds it (glRenderMode answers -1 then). */
  function fbValue(x) { const q = s.feedback; if (q.count < q.size) G.setf32(q.buf + 4 * q.count, x); q.count++; }
  // GL_2D, GL_3D, GL_3D_COLOR, GL_3D_COLOR_TEXTURE, GL_4D_COLOR_TEXTURE: z, w, colour, texture.
  const FB_TYPES = { 0x0600: [0, 0, 0, 0], 0x0601: [1, 0, 0, 0], 0x0602: [1, 0, 1, 0], 0x0603: [1, 0, 1, 1], 0x0604: [1, 1, 1, 1] };
  function fbVertex(x, y, z, w, colour, tex) {
    const [hasZ, hasW, hasC, hasT] = FB_TYPES[s.feedback.type];
    fbValue(x); fbValue(y);
    if (hasZ) fbValue(z);
    if (hasW) fbValue(w);
    if (hasC) for (let k = 0; k < 4; k++) fbValue(colour[k]);
    if (hasT) { fbValue(tex[0]); fbValue(tex[1]); fbValue(tex[2] ?? 0); fbValue(tex[3] ?? 1); }
  }
  const fbPrimVertex = (v, back) => { const W = toWindow(v); fbVertex(W.x, W.y, W.z, v.clip[3], back ? v.back : v.colour, v.tex); };
  function record(kind, verts) {
    if (kind === 'point') {
      const v = verts[0];
      if (volumePlanes.some((d) => d(v) < 0) || userPlanes().some((p) => dotEye(p, v) < 0)) return;
      if (s.renderMode === SELECT) hitAt(toWindow(v).z);
      else { fbValue(0x0701); fbPrimVertex(v, false); }
      return;
    }
    if (kind === 'line') {
      const seg = clipVolume(clipUserSegment(verts));
      if (seg.length < 2) return;
      if (s.renderMode === SELECT) { hitAt(toWindow(seg[0]).z); hitAt(toWindow(seg[1]).z); }
      else { fbValue(0x0702); fbPrimVertex(seg[0], false); fbPrimVertex(seg[1], false); }
      return;
    }
    const poly = clipVolume(clipUser(verts));
    if (poly.length < 3) return;
    const A = toWindow(poly[0]), B = toWindow(poly[1]), C = toWindow(poly[2]);
    const area = (B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y);
    const front = (area > 0) === (s.frontFace === CCW);
    if (s.caps.has(CAP.CULL_FACE) && (s.cullFace === FRONT_AND_BACK || (s.cullFace === BACK) === !front)) return;
    if (s.renderMode === SELECT) { for (const v of poly) hitAt(toWindow(v).z); return; }
    const back = !front && !!verts[0].back;
    const tris = poly.length === 3 && poly.every((v, k) => v === verts[k]) ? [poly] : poly.slice(2).map((v, k) => [poly[k + 1], v, poly[0]]);
    for (const t of tris) { fbValue(0x0703); fbValue(3); for (const v of t) fbPrimVertex(v, back); }
  }
  /** A pixel rectangle's or bitmap's raster position, in feedback (GL_BITMAP_TOKEN, GL_DRAW_PIXEL_TOKEN, GL_COPY_PIXEL_TOKEN). */
  function recordRaster(token) {
    const r = s.raster;
    if (!r.valid || s.renderMode !== FEEDBACK) return;
    fbValue(token); fbVertex(r.x, r.y, r.z, r.w ?? 1, r.colour, r.tex);
  }
  /** A hit record: the names, the least and greatest depth as 32-bit integers, as Mesa writes them. */
  function hitRecord() {
    const q = s.select;
    // Mesa: (GLuint)(4294967296.0f * z), the product a float, converted as i386 gcc converts it --
    // through a 64-bit integer, keeping the low 32 bits (a depth a hair below 0 gives 0xFFFFFFC0).
    const word = (z) => Number(BigInt(Math.trunc(Math.fround(4294967296 * Math.fround(z)))) & 0xffffffffn);
    const put = (x) => { if (q.count < q.size) G.set32(q.buf + 4 * q.count, x); q.count++; };
    put(q.names.length); put(word(q.min)); put(word(q.max));
    for (const n of q.names) put(n);
    q.hits++; q.hit = false; q.min = 1; q.max = -1;
  }
  function triangle(a, b, c, provoking) {
    s.stats.triangles++;
    if (s.renderMode !== RENDER) { record('tri', [a, b, c]); return; }
    // A vertex shader positions the vertices: clipping and culling are the GPU's (the cull state goes
    // with the program, apply()).
    if (webgl && a.vs) { webgl.tri(a, b, c, null, gpuState()); return; }
    let poly = clipUser(clipNear([a, b, c]));
    poly = clipGuard(poly);
    if (poly.length < 3) return;
    const asBack = (v) => ({ ...v, colour: v.back });
    for (let k = 1; k + 1 < poly.length; k++) {
      let p0 = poly[0], p1 = poly[k], p2 = poly[k + 1];
      // The GPU path needs only the winding: toWindow's own arithmetic, without its three objects.
      let A = null, B = null, C = null, area;
      if (webgl) {
        const [vx, vy, vw, vh] = s.viewport;
        const ax = (p0.clip[0] / p0.clip[3] + 1) * vw / 2 + vx, ay = (p0.clip[1] / p0.clip[3] + 1) * vh / 2 + vy;
        const bx = (p1.clip[0] / p1.clip[3] + 1) * vw / 2 + vx, by = (p1.clip[1] / p1.clip[3] + 1) * vh / 2 + vy;
        const cx = (p2.clip[0] / p2.clip[3] + 1) * vw / 2 + vx, cy = (p2.clip[1] / p2.clip[3] + 1) * vh / 2 + vy;
        area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      } else {
        A = toWindow(p0); B = toWindow(p1); C = toWindow(p2);
        area = (B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y);
      }
      if (area === 0) continue;
      const front = (area > 0) === (s.frontFace === CCW);
      if (s.caps.has(CAP.CULL_FACE) && (s.cullFace === FRONT_AND_BACK || (s.cullFace === BACK) === !front)) { s.stats.culled++; continue; }
      const back = !front && p0.back;
      if (back) { p0 = asBack(p0); p1 = asBack(p1); p2 = asBack(p2); if (!webgl) { A = toWindow(p0); B = toWindow(p1); C = toWindow(p2); } }
      const flatColour = provoking ? (back ? provoking.back : provoking.colour) : null;
      if (webgl) webgl.tri(p0, p1, p2, flatColour, notPolygon ? noStipple(gpuState()) : gpuState());
      else if (glsl.current()) throw new Error('gl: GLSL programs are drawn by the WebGL rasteriser only');
      else { facingBack = !front; rasterTriangle(A, B, C, flatColour); facingBack = false; }
    }
  }
  /*
   * A POINT: a square of the point size, in window pixels, centred on the vertex -- as two triangles
   * that the rest of the pipeline treats like any other. ARB_point_parameters scales the size by
   * 1 / sqrt(a + b d + c d^2), then clamps it -- d the eye DEPTH |z|, as Mesa takes it (the extension
   * says the distance to the eye; Mesa's fixed function, the reference here, measures along z); with GL_POINT_SPRITE and
   * COORD_REPLACE its texture coordinates run 0..1 across it, t from the top (ARB_point_sprite).
   */
  function point(v) {
    if (s.renderMode !== RENDER) { record('point', [v]); return; }
    if (v.vs) throw new Error('gl: GLSL: points drawn under a vertex shader are not implemented');
    if (v.clip[3] <= 0 || v.clip[2] < -v.clip[3]) return;      // behind the eye or the near plane
    const [a, b, c] = s.pointAtten;
    let size = s.pointSize;
    if (b || c || a !== 1) {
      const d = v.eyeZ;
      size *= Math.sqrt(1 / (a + b * d + c * d * d));
    }
    size = Math.min(Math.max(size, s.pointMin, 1), s.pointMax);
    const [, , vw, vh] = s.viewport, hx = size / vw * v.clip[3], hy = size / vh * v.clip[3];
    const sprite = s.coordReplace && s.caps.has(0x8861);
    const at = (dx, dy, u, t) => ({ ...v, clip: [v.clip[0] + dx * hx, v.clip[1] + dy * hy, v.clip[2], v.clip[3]], tex: sprite ? [u, t] : v.tex });
    const q = [at(-1, -1, 0, 1), at(1, -1, 1, 1), at(1, 1, 1, 0), at(-1, 1, 0, 0)];
    // Counter-clockwise in the window; reversed under glFrontFace(GL_CW), so culling never takes a point.
    if (s.frontFace !== CCW) q.reverse();
    notPolygon++;
    triangle(q[0], q[1], q[2], null);
    triangle(q[0], q[2], q[3], null);
    notPolygon--;
  }
  /*
   * THE EVALUATORS (GL 1.1 5.1): a map is a Bezier curve or surface of its control points, in the
   * Bernstein basis of its order, over [u1, u2] (and [v1, v2]). glEvalCoord evaluates every enabled map
   * of its dimension and issues the vertex (VERTEX_4 before VERTEX_3; none, no vertex) with the
   * colour, the texture coordinates of the highest enabled dimension and the normal evaluated -- or,
   * under AUTO_NORMAL, the normalised cross product of the surface's two partial derivatives, as Mesa
   * computes it (with w for VERTEX_4). The current values themselves are left as they were.
   */
  const bernstein = (n, t) => {         // the n + 1 Bernstein polynomials of degree n at t, and their derivatives
    const b = new Float64Array(n + 1), d = new Float64Array(n + 1);
    const basis = (m) => { const r = new Float64Array(m + 1); for (let i = 0; i <= m; i++) { let c = 1; for (let k = 0; k < i; k++) c = c * (m - k) / (k + 1); r[i] = c * t ** i * (1 - t) ** (m - i); } return r; };
    b.set(basis(n));
    if (n > 0) { const l = basis(n - 1); for (let i = 0; i <= n; i++) d[i] = n * ((i > 0 ? l[i - 1] : 0) - (i < n ? l[i] : 0)); }
    return [b, d];
  };
  function evalMap(m, u, v) {         // the value, and for a surface its two partial derivatives
    const k = m.size, out = new Array(k).fill(0), du = new Array(k).fill(0), dv = new Array(k).fill(0);
    const [bu, du1] = bernstein(m.uorder - 1, (u - m.u1) / (m.u2 - m.u1));
    if (m.vorder === undefined) { for (let i = 0; i < m.uorder; i++) for (let c = 0; c < k; c++) out[c] += bu[i] * m.points[i][c]; return [out]; }
    const [bv, dv1] = bernstein(m.vorder - 1, (v - m.v1) / (m.v2 - m.v1));
    for (let i = 0; i < m.uorder; i++) for (let j = 0; j < m.vorder; j++) {
      const p = m.points[i * m.vorder + j];
      for (let c = 0; c < k; c++) { out[c] += bu[i] * bv[j] * p[c]; du[c] += du1[i] * bv[j] * p[c]; dv[c] += bu[i] * dv1[j] * p[c]; }
    }
    return [out, du, dv];
  }
  function evalCoord(dim, u, v) {
    const base = dim === 1 ? 0x0d90 : 0x0db0, on = (k) => s.caps.has(base + k) && s.maps.has(base + k);
    // Under COLOR_MATERIAL the material tracks the CURRENT colour, which an evaluated colour is not.
    const keep = [s.colour, s.normal, s.tex], mats = on(0) && s.caps.has(0x0b57) ? [structuredClone(s.material), structuredClone(s.backMaterial)] : null;
    if (on(0)) s.colour = evalMap(s.maps.get(base), u, v)[0];
    const tc = [6, 5, 4, 3].find(on);
    if (tc !== undefined) { const t = evalMap(s.maps.get(base + tc), u, v)[0]; s.tex = tc === 6 ? [t[0] / t[3], t[1] / t[3], t[2] / t[3]] : tc === 5 ? t : [t[0], t[1] ?? 0]; }
    const vk = on(8) ? 8 : on(7) ? 7 : -1;
    if (vk < 0) { [s.colour, s.normal, s.tex] = keep; return; }
    const [p, pu, pv] = evalMap(s.maps.get(base + vk), u, v);
    if (dim === 2 && s.caps.has(0x0d80)) {
      const a = [...pu], b = [...pv];
      if (vk === 8) for (let c = 0; c < 3; c++) { a[c] = pu[c] * p[3] - pu[3] * p[c]; b[c] = pv[c] * p[3] - pv[3] * p[c]; }
      const n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], len = Math.hypot(...n);
      s.normal = len ? n.map((x) => x / len) : n;
    } else if (on(2)) s.normal = evalMap(s.maps.get(base + 2), u, v)[0];
    vertex(p[0], p[1], p[2], vk === 8 ? p[3] : 1);
    [s.colour, s.normal, s.tex] = keep;
    if (mats) [s.material, s.backMaterial] = mats;
  }
  /** A window rectangle (x0, y0)-(x1, y1) of pixels, every vertex `at` (a raster position's values). */
  function windowRect(x0, y0, x1, y1, at) {
    const [vx, vy, vw, vh] = s.viewport, [n, f] = s.depthRange;
    const zc = f === n ? -1 : ((at.z - n) / (f - n)) * 2 - 1;
    const corner = (x, y) => ({ clip: [((x - vx) / vw) * 2 - 1, ((y - vy) / vh) * 2 - 1, zc, 1], colour: at.colour, back: null,
      tex: at.tex, tex1: at.tex1, tex2: at.tex2, tex3: at.tex3, eyeZ: at.eyeZ, eye: null });
    const p = [corner(x0, y0), corner(x1, y0), corner(x1, y1), corner(x0, y1)];
    if (webgl) { const st = noStipple(gpuState()); webgl.tri(p[0], p[1], p[2], null, st); webgl.tri(p[0], p[2], p[3], null, st); return; }
    const q = p.map(toWindow);
    notPolygon++;
    rasterTriangle(q[0], q[1], q[2], null); rasterTriangle(q[0], q[2], q[3], null);
    notPolygon--;
  }
  let stippleAt = 0;                   // glLineStipple's counter, fragment by fragment along a primitive
  function line(a, b) {
    if (s.renderMode !== RENDER) { record('line', [a, b]); return; }
    if (webgl && a.vs) { webgl.line(a, b, noStipple(gpuState())); return; }
    let seg = clipUserSegment(clipNear([a, b]));
    if (seg.length === 2) seg = clipGuard(seg);
    if (seg.length < 2) return;
    const stipple = s.caps.has(0x0b24) ? s.lineStipple : null;
    // A wide line: each fragment a run of the width across the major axis, the pixels whose centres are
    // in [b - w/2, b + w/2) -- Mesa's draw module shifts the line into a quad along the minor axis; for
    // w = 1 that is the thin line's own pixel. WebGL's own lines are one pixel wide.
    const width = Math.max(1, Math.round(s.lineWidth));
    if (webgl && !stipple && width === 1) { webgl.line(seg[0], seg[1], noStipple(gpuState())); return; }
    // Snapped as a triangle is (snap); the stipple, a stage of Mesa's draw module, is cut from the unsnapped ends.
    const A0 = toWindow(seg[0]), B0 = toWindow(seg[1]), A = snap(A0), B = snap(B0), ca = seg[0].colour, cb = seg[1].colour;
    /*
     * GL 1.1 3.4.1's DIAMOND-EXIT rule, as Mesa (llvmpipe) draws it: a pixel is drawn when the segment
     * leaves the diamond |x - xc| + |y - yc| < 1/2 about its centre. Along the major axis that is each
     * column (row) whose centre the segment crosses, in the row (column) it crosses it at -- unless the
     * segment ENDS inside that diamond; and the pixel the segment STARTS inside, whose centre it may
     * not cross. A connected strip so draws each shared vertex's pixel once.
     */
    const xMajor = Math.abs(B.x - A.x) >= Math.abs(B.y - A.y);
    const [a0, a1, b0, b1] = xMajor ? [A.x, B.x, A.y, B.y] : [A.y, B.y, A.x, B.x];
    if (a0 === a1) return;
    const inDiamond = (P, i, j) => Math.abs(P.x - (i + 0.5)) + Math.abs(P.y - (j + 0.5)) < 0.5;
    const [bx0, by0, bx1, by1] = drawBox();
    const lo = Math.floor(Math.min(a0, a1)), hi = Math.floor(Math.max(a0, a1));
    /*
     * The stipple, as Mesa's draw module applies it: the segment cut into ceil(length) steps along its
     * major axis, step i the counter's bit, the counter then moved on by every step -- a fragment takes
     * the bit of the step its centre falls in. (Counting fragments instead shifts the pattern by one where
     * the first pixel's centre lies before the vertex.)
     */
    const [r0, r1] = xMajor ? [A0.x, B0.x] : [A0.y, B0.y], len = Math.abs(r1 - r0), steps = Math.ceil(len), counter0 = stippleAt;
    if (stipple) stippleAt += steps;
    const forward = a1 >= a0;
    for (let q = lo; q <= hi; q++) {
      const m = forward ? q : lo + hi - q;
      // The minor axis: the pixel whose centre is in [b - 1/2, b + 1/2); on a tie, as Mesa, the higher one
      // where the minor coordinate grows with the major one, the lower one where it falls.
      const t = (m + 0.5 - a0) / (a1 - a0), bt = b0 + (b1 - b0) * t, n = (b1 - b0) * (a1 - a0) > 0 ? Math.floor(bt) : Math.ceil(bt) - 1;
      const [x, y] = xMajor ? [m, n] : [n, m];
      if (inDiamond(B, x, y)) continue;                      // it ends inside: never left
      if (!(t >= 0 && t < 1) && !inDiamond(A, x, y)) continue;
      if (stipple && !((stipple.pattern >> (Math.floor((counter0 + Math.min(steps - 1, Math.max(0, Math.floor((m + 0.5 - r0) / (r1 - r0) * len)))) / stipple.factor) & 15)) & 1)) continue;
      const u = Math.min(Math.max(t, 0), 1), colour = ca.map((v, i) => v + (cb[i] - v) * u), z = A.z + (B.z - A.z) * u;
      const low = width === 1 ? n : Math.ceil(bt - width / 2 - 0.5);
      const [rx0, ry0] = xMajor ? [x, low] : [low, y], [rx1, ry1] = xMajor ? [x + 1, low + width] : [low + width, y + 1];
      if (webgl) { windowRect(rx0, ry0, rx1, ry1, { z, colour, tex: [0, 0], tex1: null, tex2: null, tex3: null, eyeZ: 0 }); continue; }
      for (let fy = Math.max(ry0, by0); fy < Math.min(ry1, by1 + 1); fy++) for (let fx = Math.max(rx0, bx0); fx < Math.min(rx1, bx1 + 1); fx++) fragment(fy * s.width + fx, z, colour, 0);
    }
  }
  /*
   * A triangle under glPolygonMode other than GL_FILL: its facing decided first, from the sign of the
   * homogeneous determinant of its clip coordinates -- the winding of whatever part of it lies in front
   * of the eye, so no clipping is needed to know it -- then culled, then drawn as its boundary EDGES
   * (`edges`: bit 0 a-b, bit 1 b-c, bit 2 c-a; the diagonals that cut a quad or a polygon into triangles
   * are not edges) or as the vertices that start them. Each edge is clipped as a line is, so the edges
   * that clipping would add to the polygon are never drawn, as Mesa's draw module leaves them unflagged.
   */
  function unfilled(a, b, c, provoking, edges) {
    if (a.vs) throw new Error('gl: GLSL: glPolygonMode other than GL_FILL under a vertex shader is not implemented');
    const [ax, ay, , aw] = a.clip, [bx, by, , bw] = b.clip, [cx, cy, , cw] = c.clip;
    const det = ax * (by * cw - bw * cy) - ay * (bx * cw - bw * cx) + aw * (bx * cy - by * cx);
    if (det === 0) return;
    const front = (det > 0) === (s.frontFace === CCW);
    if (s.caps.has(CAP.CULL_FACE) && (s.cullFace === FRONT_AND_BACK || (s.cullFace === BACK) === !front)) { s.stats.culled++; return; }
    const mode = s.polyMode[front ? 0 : 1];
    if (mode === FILL) { triangle(a, b, c, provoking); return; }
    const back = !front && a.back;
    const colour = provoking ? (back ? provoking.back : provoking.colour) : null;
    const as = (p) => (back || colour ? { ...p, colour: colour ?? p.back } : p);
    const q = [as(a), as(b), as(c)];
    for (let k = 0; k < 3; k++) if (edges & (1 << k)) { if (mode === LINE) line(q[k], q[(k + 1) % 3]); else point(q[k]); }
  }
  const needsClip = (p) => { const [x, y, z, w] = p.clip; return x < -w || x > w || y < -w || y > w || z < -w || z > w || (anyUserPlane() && userPlanes().some((q) => dotEye(q, p) < 0)); };
  function assemble(mode, v) {
    const flat = s.shade === FLAT;
    const fill = s.polyMode[0] === FILL && s.polyMode[1] === FILL;
    const tri = (a, b, c, provoking, edges = 7) => (fill ? triangle(v[a], v[b], v[c], flat ? v[provoking] : null)
      : unfilled(v[a], v[b], v[c], flat ? v[provoking] : null, edges));
    switch (mode) {
      // The stipple counter restarts with each line of GL_LINES, once for a strip or a loop (3.4.2).
      case 0x0001: for (let i = 0; i + 1 < v.length; i += 2) { stippleAt = 0; line(v[i], v[i + 1]); } break;
      case 0x0003: stippleAt = 0; for (let i = 0; i + 1 < v.length; i++) line(v[i], v[i + 1]); break;
      case 0x0002: stippleAt = 0; for (let i = 0; i < v.length; i++) line(v[i], v[(i + 1) % v.length]); break;
      case 0x0004: for (let i = 0; i + 2 < v.length; i += 3) tri(i, i + 1, i + 2, i + 2); break;
      case 0x0005: for (let i = 0; i + 2 < v.length; i++) (i & 1) ? tri(i + 1, i, i + 2, i + 2) : tri(i, i + 1, i + 2, i + 2); break;
      case 0x0006: for (let i = 1; i + 1 < v.length; i++) tri(0, i, i + 1, i + 1); break;
      /*
       * Which diagonal cuts a quad decides how four colours interpolate, and the spec leaves it to the
       * implementation. Mesa's llvmpipe cuts along 0-2, (0,1,2),(0,2,3), when it draws the quads itself
       * -- from glDrawArrays (gallium's u_indices), and in immediate mode a draw none of whose vertices needs
       * clipping; a draw with one that does (any view-volume plane, llvmpipe has no guard band, or a
       * user plane) goes through its draw module's pipeline, which cuts along 1-3, (0,1,3),(1,2,3) --
       * as every quad in selection and feedback does, those being stages of that pipeline. A quad of
       * glDrawElements is cut along 1-3 as well, and any quad in a display list, which Mesa keeps as an
       * indexed draw (`indexed`).
       */
      case 0x0007:
        if (s.renderMode === RENDER && !s.indexed && (s.fromArrays || !v.some(needsClip))) for (let i = 0; i + 3 < v.length; i += 4) { tri(i, i + 1, i + 2, i + 3, 3); tri(i, i + 2, i + 3, i + 3, 6); }
        else for (let i = 0; i + 3 < v.length; i += 4) { tri(i, i + 1, i + 3, i + 3, 5); tri(i + 1, i + 2, i + 3, i + 3, 3); }
        break;
      case 0x0008: for (let i = 0; i + 3 < v.length; i += 2) { tri(i, i + 1, i + 3, i + 3, 3); tri(i, i + 3, i + 2, i + 3, 6); } break;
      case 0x0009:
        if (s.renderMode !== RENDER && fill) { for (let i = 1; i + 1 < v.length; i++) tri(i, i + 1, 0, 0); break; }
        for (let i = 1; i + 1 < v.length; i++) tri(0, i, i + 1, 0, 2 | (i === 1 ? 1 : 0) | (i + 2 === v.length ? 4 : 0)); break;
      case 0x0000: for (const p of v) point(p); break;
      default: throw new Error(`gl: primitive 0x${mode.toString(16)} is not implemented`);
    }
  }
  /*
   * The raster state alone (blend, depth, stencil, masks, scissor, offset), for an ARB program draw: its
   * textures and colour are the program's, so the fixed function's units -- the dearest part of gpuState,
   * which Doom 3's units invalidate between nearly every draw -- are not worked out for it.
   */
  /** The blend state as one key: the factors, then `|rgb,alpha` when the equation is not FUNC_ADD (sendBlend). */
  const blendKey = () => {
    const f = s.blend[2] === s.blend[0] && s.blend[3] === s.blend[1] ? `${s.blend[0]},${s.blend[1]}` : s.blend.join(',');
    // The constant colour only when a factor reads it (CONSTANT_COLOR .. ONE_MINUS_CONSTANT_ALPHA).
    const c = s.blend.some((x) => x >= 0x8001 && x <= 0x8004) ? `;${s.blendColour.join(',')}` : '';
    return (s.blendEq[0] === 0x8006 && s.blendEq[1] === 0x8006 ? f : `${f}|${s.blendEq.join(',')}`) + c;
  };
  const stencilKey = () => {
    const front = `${s.stencilFunc.join(',')},${s.stencilOp.join(',')},${s.stencilWriteMask}`, back = `${s.stencilFuncBack.join(',')},${s.stencilOpBack.join(',')},${s.stencilWriteMaskBack}`;
    return back === front ? front : `${front},${back}`;
  };
  function rasterState() {
    if (gpuCache) return gpuCache;
    if (s.caps.has(0x0bf2) && s.logicOp !== 0x1503) throw new Error(`gl: glLogicOp 0x${s.logicOp.toString(16)} on the WebGL backend`);
    return {
      blend: s.caps.has(CAP.BLEND) ? blendKey() : '',
      depth: s.caps.has(CAP.DEPTH_TEST) ? `${s.depthFunc},${s.depthMask}` : '',
      range: `${s.depthRange[0]},${s.depthRange[1]}`,
      scissor: s.caps.has(CAP.SCISSOR_TEST) ? s.scissor.join(',') : '',
      mask: s.colorMask.join(','),
      stencil: s.stencil && s.caps.has(CAP.STENCIL_TEST) ? stencilKey() : '',
      offset: s.caps.has(CAP.POLYGON_OFFSET_FILL) ? s.polygonOffset.join(',') : '',
    };
  }
  /** What the GPU path needs of the fragment state, as one comparable value. */
  function gpuState() {
    if (gpuCache) return gpuCache;
    // A GLSL program samples the bound texture whether or not GL_TEXTURE_2D is enabled.
    const cube = cubeUnit0(), tc = cube ? s.textures.get(s.boundCube) : null, cubed = !!(tc && complete(tc));
    if (cube) {
      if (s.units.some((u, k) => k && k < UNITS && u.caps.has(CAP.TEXTURE_2D)) || MULTI_ENV.has(s.envMode)) throw new Error('gl: a fixed-function cube map beside other units, or under GL_COMBINE, GL_ADD or GL_BLEND, is not implemented');
      if (s.caps.has(0x0c60) || s.caps.has(0x0c61)) throw new Error('gl: texture coordinate generation on a fixed-function cube map is not implemented');
      if (cubed && tc.dirty && !tc.gpuOwned) { webgl.uploadCube(s.boundCube, tc); tc.dirty = false; }
    }
    const id0 = glsl.current() ? s.bound : cube ? null : unit0(), t = id0 !== null ? s.textures.get(id0) : null, textured = !!(t && complete(t));
    const stages = glsl.current() || cube ? [] : textureStages(), multi = stages.length && !oneUnit(stages) ? multiKey(stages) : '';
    if (textured && t.dirty && !t.gpuOwned) { webgl.upload(id0, t); t.dirty = false; }
    const t3 = glsl.current() ? texture3D() : null, textured3 = !!(t3 && complete(t3));
    if (textured3 && t3.dirty) { webgl.upload3D(s.bound3D, t3); t3.dirty = false; }
    return gpuCache = {
      tex: textured ? id0 : -1, base: textured ? t.base : cubed ? tc.base : '', env: s.envMode,
      cube: cubed ? s.boundCube : -1, cubeParams: cubed ? `${tc.min},${tc.mag},${tc.wrapS},${tc.wrapT},${tc.wrapR}` : '',
      min: textured ? t.min : 0, mag: textured ? t.mag : 0, wrapS: textured ? t.wrapS : 0, wrapT: textured ? t.wrapT : 0,
      multi,
      tex3: textured3 ? s.bound3D : -1, params3: textured3 ? `${t3.min},${t3.mag},${t3.wrapS},${t3.wrapT},${t3.wrapR}` : '',
      // WebGL has no logical operations: refused by name rather than drawn as a copy -- but GL_INVERT under a GLSL
      // program, which is (1 - destination) blended over a fragment stage that writes 1 (glsl.js use): Craft's crosshair
      logic: !s.caps.has(0x0bf2) || s.logicOp === 0x1503 ? '' : s.logicOp === 0x150a && glsl.current() ? 'invert'
        : (() => { throw new Error(`gl: glLogicOp 0x${s.logicOp.toString(16)} on the WebGL backend`); })(),
      // ...the logical operation replacing blending while it is on (GL 1.1, 4.1.7)
      blend: s.caps.has(0x0bf2) && s.logicOp === 0x150a && glsl.current() ? '775,0,773,0'
        : s.caps.has(CAP.BLEND) ? blendKey() : '',
      alpha: s.caps.has(CAP.ALPHA_TEST) ? `${s.alphaFunc},${s.alphaRef}` : '',
      depth: s.caps.has(CAP.DEPTH_TEST) ? `${s.depthFunc},${s.depthMask}` : '',
      range: `${s.depthRange[0]},${s.depthRange[1]}`,
      scissor: s.caps.has(CAP.SCISSOR_TEST) ? s.scissor.join(',') : '',
      mask: s.colorMask.join(','),
      stencil: s.stencil && s.caps.has(CAP.STENCIL_TEST) ? stencilKey() : '',
      offset: s.caps.has(CAP.POLYGON_OFFSET_FILL) ? s.polygonOffset.join(',') : '',
      stipple: s.caps.has(0x0b42) ? s.polyStipple.join(',') : '',
      fog: s.caps.has(CAP.FOG) ? `${s.fog.mode},${s.fog.density},${s.fog.start},${s.fog.end},${s.fog.colour.join(',')}` : '',
      program: glsl.key(), glsl: glsl.current(),
      cull: glsl.current()?.vertex && s.caps.has(CAP.CULL_FACE) ? `${s.cullFace},${s.frontFace}` : '',
      xf: glsl.current()?.matrices?.length ? builtinMatrices() : null,
    };
  }
  /*
   * The units for the WebGL path's multitexture program, as one string: per unit its number, texture,
   * base format, environment and combiner, and the texture's filters -- what apply() sends. The
   * textures of units 1 and 2 are uploaded here as unit 0's is above.
   */
  const BASE_N = { RGB: 0, RGBA: 1, L: 2, LA: 3, A: 4, I: 5 }, ENV_N = { [TEX.MODULATE]: 0, [TEX.REPLACE]: 1, [TEX.DECAL]: 2, [TEX.COMBINE]: 3, [TEX.ADD]: 4, [TEX.BLEND]: 5 };
  function multiKey(stages) {
    return stages.map(({ k, t, env, combine: c }) => {
      const id = k ? s.units[k].bound : unit0();
      if (k && t.dirty && !t.gpuOwned) { webgl.upload(id, t); t.dirty = false; }
      return [k, id, BASE_N[t.base] ?? 1, ENV_N[env], COMBINE_FN[c.rgb], COMBINE_FN[c.alpha], ...c.srcRGB.map((x) => COMBINE_SRC[x]), ...c.srcA.map((x) => COMBINE_SRC[x]),
        ...c.opRGB.map((x) => COMBINE_OP[x]), ...c.opA.map((x) => COMBINE_OP[x]), c.scaleRGB, c.scaleA, ...c.colour, t.min, t.mag, t.wrapS, t.wrapT].join(',');
    }).join('|');
  }
  /*
   * GLSL's built-in matrices (glsl.js), from the stacks' tops. Those are replaced, never written in
   * place, so the same three tops are the same values: one object for them, which gpuState compares.
   */
  let xfOf = [], xfVal = null, xfId = 0;
  function builtinMatrices() {
    const mv = s.stacks[MODELVIEW].at(-1), pr = s.stacks[PROJECTION].at(-1), tm = s.stacks[TEXTURE_MATRIX].at(-1);
    if (xfOf[0] === mv && xfOf[1] === pr && xfOf[2] === tm) return xfVal;
    xfOf = [mv, pr, tm];
    const t4 = (m) => Float32Array.from({ length: 16 }, (_, k) => m[(k % 4) * 4 + (k >> 2)]);
    const base = { ModelView: mv, Projection: pr, ModelViewProjection: mul(pr, mv), Texture: tm }, v = { id: ++xfId };
    for (const [name, m] of Object.entries(base)) {
      const inv = invert4(m);
      v[`gl_${name}Matrix`] = Float32Array.from(m); v[`gl_${name}MatrixInverse`] = Float32Array.from(inv);
      v[`gl_${name}MatrixTranspose`] = t4(m); v[`gl_${name}MatrixInverseTranspose`] = t4(inv);
    }
    const nm = normalMatrix(mv);                               // row-major; a uniform is column-major
    v.gl_NormalMatrix = Float32Array.of(nm[0], nm[3], nm[6], nm[1], nm[4], nm[7], nm[2], nm[5], nm[8]);
    return xfVal = v;
  }

  // --- textures
  /*
   * Client texels as RGBA bytes. GL_FLOAT ones are stored as every internal format here is, 8 bits a
   * component: clamped to [0, 1] and rounded to the nearest of 255 steps, as Mesa stores floats given
   * to an 8-bit format -- converted first into tightly packed bytes, then read as those. GL_UNSIGNED_SHORT
   * ones likewise, 65535 being 1.
   */
  /*
   * OpenGL 1.2's (and ES 1.1 and 2.0's) 16-bit packed texels, one short a pixel, red in its high bits: 5_6_5 for
   * GL_RGB, 4_4_4_4 and 5_5_5_1 for GL_RGBA (another format is GL_INVALID_OPERATION, set where the call is taken).
   * A component widened to 8 bits as round(x * 255 / max), what Mesa stores (gate-gles1's 16-bit scenes).
   */
  function packedRGBA(type, w, h, ptr) {
    const out = new Uint8Array(w * h * 4), l = s.unpackRowLength > 0 ? s.unpackRowLength : w;
    const row = Math.ceil((2 * l) / s.unpackAlign) * s.unpackAlign, bits = PACKED[type].bits;
    if (w <= 0 || h <= 0) return out;
    ptr += s.unpackSkipRows * row + s.unpackSkipPixels * 2;
    const b = bytesAt(ptr, (h - 1) * row + 2 * w), up = bits.map((n) => 255 / ((1 << n) - 1));
    for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
      let v = b[y * row + 2 * x] | (b[y * row + 2 * x + 1] << 8), shift = 16;
      for (let c = 0; c < bits.length; c++) { shift -= bits[c]; out[o + c] = Math.round(((v >> shift) & ((1 << bits[c]) - 1)) * up[c]); }
      if (bits.length === 3) out[o + 3] = 255;
    }
    return out;
  }
  // A compressed image's texels come decoded (glCompressedTexSubImage2D); anything else is read from the program.
  const rgbaOf = (format, w, h, ptr, type) => (ptr instanceof Uint8Array ? ptr : toRGBA(format, w, h, ptr, type));
  function toRGBA(format, w, h, ptr, type = 0x1401) {
    const out = new Uint8Array(w * h * 4);
    const n = { [FMT.RGBA]: 4, [FMT.RGB]: 3, [FMT.LUMINANCE]: 1, [FMT.ALPHA]: 1, [FMT.LUMINANCE_ALPHA]: 2, [FMT.INTENSITY]: 1 }[format];
    if (!n) throw new Error(`gl: pixel format 0x${format.toString(16)} (colour index needs an extension PRISM does not advertise)`);
    if (PACKED[type]) return packedRGBA(type, w, h, ptr);
    const size = { 0x1401: 1, 0x1403: 2, 0x1406: 4 }[type];
    if (!size) throw new Error(`gl: texel type 0x${type.toString(16)} (GL_UNSIGNED_BYTE, GL_UNSIGNED_SHORT, GL_FLOAT or a 16-bit packed one)`);
    // GL 1.1 3.6.3: a row is ROW_LENGTH pixels when that is set, else the image's width, rounded up to
    // the alignment; SKIP_ROWS rows and SKIP_PIXELS pixels are passed over before the first texel.
    const l = s.unpackRowLength > 0 ? s.unpackRowLength : w;
    const row = Math.ceil(l * n * size / s.unpackAlign) * s.unpackAlign;
    ptr += s.unpackSkipRows * row + s.unpackSkipPixels * n * size;
    // The image's bytes in one piece, from its first texel to its last.
    if (w > 0 && h > 0) {
      const given = bytesAt(ptr, (h - 1) * row + w * n * size);
      let u8 = given, step = row;
      if (size > 1) {
        const v = new DataView(given.buffer, given.byteOffset, given.byteLength);
        u8 = new Uint8Array(w * h * n); step = w * n;
        for (let j = 0, q = 0; j < h; j++) for (let i = 0; i < w * n; i++) {
          const f = size === 2 ? v.getUint16(j * row + 2 * i, true) / 65535 : v.getFloat32(j * row + 4 * i, true);
          u8[q++] = Math.round((f > 1 ? 1 : f > 0 ? f : 0) * 255);
        }
      }
      for (let j = 0, o = 0; j < h; j++) {
        let p = j * step;
        const end = p + w * n;
        if (format === FMT.RGBA) { out.set(u8.subarray(p, end), o); o += 4 * w; }
        else if (format === FMT.RGB) for (; p < end; p += 3, o += 4) { out[o] = u8[p]; out[o + 1] = u8[p + 1]; out[o + 2] = u8[p + 2]; out[o + 3] = 255; }
        else if (format === FMT.LUMINANCE || format === FMT.INTENSITY) for (; p < end; p++, o += 4) { out[o] = out[o + 1] = out[o + 2] = u8[p]; out[o + 3] = format === FMT.INTENSITY ? u8[p] : 255; }
        else if (format === FMT.ALPHA) for (; p < end; p++, o += 4) out[o + 3] = u8[p];
        else for (; p < end; p += 2, o += 4) { out[o] = out[o + 1] = out[o + 2] = u8[p]; out[o + 3] = u8[p + 1]; }
      }
    }
    /*
     * The pixel transfer scale and bias, on the components as floats once the image is RGBA (a luminance
     * image's L is its R, an image with no alpha has alpha 1), clamped and stored rounded to 8 bits as
     * Mesa's CLAMPED_FLOAT_TO_UBYTE does. A display list keeps the image as it was transferred when the
     * list was compiled, where GL transfers it as the list runs: no program here depends on the difference.
     */
    const { scale, bias } = s.pixelTransfer;
    if (scale.some((v) => v !== 1) || bias.some((v) => v !== 0)) {
      for (let i = 0; i < out.length; i++) {
        const k = i & 3, v = Math.fround(Math.fround(out[i] / 255) * scale[k] + bias[k]);
        out[i] = Math.round((v > 1 ? 1 : v > 0 ? v : 0) * 255);
      }
    }
    return out;
  }

  /** Client GL_DEPTH_COMPONENT texels as numbers in [0, 1], rows as toRGBA's; the depth scale and bias are not here. */
  function toDepths(w, h, ptr, type) {
    const size = { 0x1401: 1, 0x1403: 2, 0x1405: 4, 0x1406: 4 }[type];
    if (!size) throw new Error(`gl: depth texel type 0x${type.toString(16)}`);
    const l = s.unpackRowLength > 0 ? s.unpackRowLength : w, row = Math.ceil(l * size / s.unpackAlign) * s.unpackAlign, out = new Float32Array(w * h);
    if (!out.length) return out;
    const b = bytesAt(ptr + s.unpackSkipRows * row + s.unpackSkipPixels * size, (h - 1) * row + w * size), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let j = 0, q = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const at = j * row + i * size;
      out[q++] = size === 1 ? v.getUint8(at) / 255 : size === 2 ? v.getUint16(at, true) / 65535 : type === 0x1405 ? v.getUint32(at, true) / 4294967295 : Math.min(1, Math.max(0, v.getFloat32(at, true)));
    }
    return out;
  }
  // --- the commands. Each runs, or is recorded into the display list being compiled.
  const exec = {
    /*
     * THE ACCUMULATION BUFFER, as Mesa keeps it (main/accum.c): RGBA as signed 16-bit normalised
     * integers, every value made one by multiplying by 32767 and TRUNCATING, as its C casts do --
     * GL_ACCUM and GL_LOAD the read buffer's colour times the value, GL_ADD the value, GL_MULT each
     * entry times it; GL_RETURN the entries times the value over 32767, rounded to the colour buffer
     * through the colour mask. Each over the window, or the scissor box when the test is on. A window
     * with no accumulation buffer, or a framebuffer object bound, changes nothing (INVALID_OPERATION).
     */
    glAccum: (op, value) => {
      const acc = s.win?.accum;
      if (!acc || s.drawFbo) return;
      const [x0, y0, x1, y1] = accumBox(), W = s.win.width, short = (v) => Math.trunc(v);
      if (op === 0x0100 || op === 0x0101) {                                         // GL_ACCUM, GL_LOAD
        const { data } = readBuffer(), scale = Math.fround(value * 32767);
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let k = 0; k < 4; k++) {
          const i = (y * W + x) * 4 + k, c = short(Math.fround(Math.fround(data[i] / 255) * scale));
          acc[i] = op === 0x0100 ? acc[i] + c : c;
        }
      } else if (op === 0x0103 || op === 0x0104) {                                  // GL_MULT, GL_ADD
        const incr = short(Math.fround(value * 32767));
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let k = 0; k < 4; k++) {
          const i = (y * W + x) * 4 + k;
          acc[i] = op === 0x0104 ? acc[i] + incr : short(Math.fround(acc[i] * value));
        }
      } else if (op === 0x0102) {                                                    // GL_RETURN
        const scale = Math.fround(value / 32767), m = s.colorMask;
        const rgba = webgl ? readBuffer().data : s.color;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let k = 0; k < 4; k++) {
          const i = (y * W + x) * 4 + k;
          if (m[k]) rgba[i] = Math.round(clamp01(Math.fround(acc[i] * scale)) * 255);
        }
        if (webgl) webgl.write(rgba, x0, y0, x1 - x0, y1 - y0, W);
      } else throw new Error(`gl: glAccum 0x${op.toString(16)}`);
    },
    glClearAccum: (r, g, b, a) => { s.clearAccum = [r, g, b, a].map((v) => Math.min(Math.max(v, -1), 1)); },
    glClear: (mask) => {
      // The accumulation buffer's clear value made a 16-bit entry as Mesa makes it (truncated).
      if ((mask & 0x200) && s.win?.accum && !s.drawFbo) {
        const [x0, y0, x1, y1] = accumBox(), W = s.win.width, c = s.clearAccum.map((v) => Math.trunc(Math.fround(v * 32767)));
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) for (let k = 0; k < 4; k++) s.win.accum[(y * W + x) * 4 + k] = c[k];
      }
      const sc = s.caps.has(CAP.SCISSOR_TEST) ? s.scissor : null;
      // Nothing left to clear: SuperTuxKart's widgets clear a stencil it was given no bits of.
      if (!(mask & (s.stencil ? 0x4500 : 0x4100))) return;
      if (webgl) { webgl.clear(mask, s.clear, s.clearDepth, sc, s.colorMask, s.depthMask, s.stencil ? [s.clearStencil, s.stencilWriteMask] : null); return; }
      const x0 = sc ? Math.max(0, sc[0]) : 0, y0 = sc ? Math.max(0, sc[1]) : 0;
      const x1 = sc ? Math.min(s.width, sc[0] + sc[2]) : s.width, y1 = sc ? Math.min(s.height, sc[1] + sc[3]) : s.height;
      const c = s.clear.map((x) => Math.round(clamp01(x) * 255));
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = y * s.width + x;
        if (mask & 0x4000) for (let k = 0; k < 4; k++) if (s.colorMask[k]) s.color[i * 4 + k] = c[k];
        if ((mask & 0x100) && s.depthMask && s.depth) s.depth[i] = s.clearDepth;
        if ((mask & 0x400) && s.stencil) { const wm = s.stencilWriteMask & 0xff; s.stencil[i] = (s.stencil[i] & ~wm) | (s.clearStencil & wm); }
      }
    },
    glClearColor: (r, g, b, a) => { s.clear = [r, g, b, a].map(clamp01); },
    glEnable: (cap) => {
      if (!VALID_CAPS.has(cap)) { s.error ||= 0x0500; return; }
      // Enabling GL_COLOR_MATERIAL sets the material from the current colour at once, as Mesa does.
      if (cap === 0x0b57 && !s.caps.has(cap)) { s.caps.add(cap); trackColour(); return; }
      if (s.activeUnit && UNIT_CAPS.has(cap)) { s.units[s.activeUnit].caps.add(cap); return; }
      // A capability this GL does not implement is said once, by number: enabling it changes nothing
      // here, and a picture that is wrong for that reason should be traceable to it.
      if (!KNOWN_CAPS.has(cap) && !(cap >= 0x4000 && cap < 0x4008) && !(cap >= 0x3000 && cap < 0x3006) && !s.unknownCaps.has(cap)) {
        s.unknownCaps.add(cap);
        console.warn(`gl: glEnable(0x${cap.toString(16)}) has no effect in this implementation`);
      }
      s.caps.add(cap);
    },
    glColorMaterial: (face, mode) => { s.colourMaterial = { face, mode }; },
    glDisable: (cap) => { if (!VALID_CAPS.has(cap)) { s.error ||= 0x0500; return; } if (s.activeUnit && UNIT_CAPS.has(cap)) { s.units[s.activeUnit].caps.delete(cap); return; } s.caps.delete(cap); },
    glShadeModel: (m) => { s.shade = m; },
    glCullFace: (m) => { s.cullFace = m; },
    glFrontFace: (m) => { s.frontFace = m; },
    glViewport: (x, y, w, h) => { s.viewport = [x, y, w, h]; if (webgl) webgl.viewport(x, y, w, h); },
    glDepthFunc: (f) => { s.depthFunc = f; },
    glDepthMask: (m) => { s.depthMask = !!m; },
    glDepthRange: (n, f) => { s.depthRange = [clamp01(n), clamp01(f)]; },
    glClearDepth: (d) => { s.clearDepth = clamp01(d); },
    /*
     * OpenGL 4.1's (ARB_ES2_compatibility), OpenGL ES 2.0's core: the float forms of the two; the precision a stage
     * computes in, which glsl.js and WebGL alike give every kind as 32-bit floats and ints (so highp's answer for
     * lowp and mediump too, more than ES asks); no compiler to release; no binary shader format to load one in.
     */
    glClearDepthf: (d) => { s.clearDepth = clamp01(d); },
    glDepthRangef: (n, f) => { s.depthRange = [clamp01(n), clamp01(f)]; },
    glGetShaderPrecisionFormat: (stage, kind, range, bits) => {
      if ((stage !== 0x8b30 && stage !== 0x8b31) || kind < 0x8df0 || kind > 0x8df5) { s.error ||= 0x0500; return; }
      const real = kind < 0x8df3;
      G.set32(range, real ? 127 : 31); G.set32(range + 4, real ? 127 : 30); G.set32(bits, real ? 23 : 0);
    },
    glReleaseShaderCompiler: () => {},
    glShaderBinary: () => { s.error ||= 0x0500; },
    glAlphaFunc: (f, ref) => { s.alphaFunc = f; s.alphaRef = clamp01(ref); },
    glBlendFunc: (sf, df) => { s.blend = [sf, df, sf, df]; },
    glBlendFuncSeparate: (sf, df, sa, da) => { s.blend = [sf, df, sa, da]; },
    glBlendEquationSeparate: (rgb, a) => {
      if (!BLEND_EQ.has(rgb) || !BLEND_EQ.has(a)) { s.error ||= 0x0500; return; }
      s.blendEq = [rgb, a];
    },
    glBlendEquation: (e) => exec.glBlendEquationSeparate(e, e),
    // Kept clamped to [0, 1] (ES 2.0, 4.1.6; GL 1.4's own clamp).
    glBlendColor: (r, g, b, a) => { s.blendColour = [r, g, b, a].map(clamp01); },
    // Kept and answered: no buffer here has more than one sample, so it changes no fragment (ES 2.0, 4.1.3).
    glSampleCoverage: (value, invert) => { s.sampleCoverage = [clamp01(value), invert ? 1 : 0]; },
    glMatrixMode: (m) => { if (!s.stacks[m]) throw new Error(`gl: glMatrixMode 0x${m.toString(16)}`); s.mode = m; },
    glLoadIdentity: () => setTop(ident()),
    glLoadMatrixf: (m) => setTop(Float64Array.from(m)),
    glMultMatrixf: (m) => setTop(mul(top(), Float64Array.from(m))),
    glMultMatrixd: (m) => setTop(mul(top(), Float64Array.from(m))),
    glLoadMatrixd: (m) => setTop(Float64Array.from(m)),
    glPushMatrix: () => { stackOf(s.mode).push(Float64Array.from(top())); },
    /*
     * The attribute stacks (GL 1.1 6.1.14, Table 6.x's "attribute" column): each group the state it
     * names, of what is kept here, with the enables that belong to it. The state of a texture OBJECT
     * is not saved with GL_TEXTURE_BIT (only the bindings), as Mesa does not either since GL 1.1's
     * objects. A group with no state kept here (pixel mode, hints, multisample) saves nothing,
     * which is exact while nothing can change it.
     */
    glPushAttrib: (mask) => {
      const saved = { mask, fields: {}, caps: [], unitCaps: null, units: null };
      for (const [bit, g] of ATTRIB_GROUPS) {
        if (!(mask & bit)) continue;
        for (const k of g.fields) saved.fields[k] = structuredClone(s[k]);
        for (const cap of g.caps) saved.caps.push([cap, s.caps.has(cap)]);
      }
      if (mask & 0x2000) {                                  // GL_ENABLE_BIT: every capability, every unit
        saved.allCaps = new Set(s.caps); saved.unknownCaps = new Set(s.unknownCaps);
        saved.unitCaps = s.units.map((u) => u && new Set(u.caps));
      }
      if (mask & 0x40000) saved.units = s.units.map((u) => u && structuredClone({ bound: u.bound, envMode: u.envMode, combine: u.combine, texGen: u.texGen,
        caps: [...u.caps].filter((c) => TEXTURE_CAPS.includes(c)) }));
      if (mask & 0x1) saved.coords = s.units.map((u) => u && [...u.coord]);
      (s.attribStack ??= []).push(saved);
    },
    glPopAttrib: () => {
      const a = s.attribStack?.pop();
      if (!a) return;                                      // GL_STACK_UNDERFLOW: nothing changes
      if (a.allCaps) {
        s.caps = a.allCaps; s.unknownCaps = a.unknownCaps;
        a.unitCaps.forEach((c, k) => { if (c) s.units[k].caps = c; });
      }
      Object.assign(s, a.fields);
      for (const [cap, on] of a.caps) { if (on) s.caps.add(cap); else s.caps.delete(cap); }
      if (a.units) a.units.forEach((u, k) => {
        if (!u) return;
        const unit = s.units[k];
        unit.bound = u.bound; unit.envMode = u.envMode; unit.combine = u.combine; unit.texGen = u.texGen;
        for (const c of TEXTURE_CAPS) { if (u.caps.includes(c)) unit.caps.add(c); else unit.caps.delete(c); }
      });
      if (a.coords) a.coords.forEach((c, k) => { if (c) s.units[k].coord = c; });
      if (a.mask & 0x800 && webgl) webgl.viewport(...s.viewport);      // the one piece of state the backend holds itself
    },
    // ...and the client's: the pixel store (both alignments) and the vertex arrays.
    glPushClientAttrib: (mask) => {
      // GL_CLIENT_ALL_ATTRIB_BITS is every bit, though two name a group: the others say nothing.
      (s.clientAttribStack ??= []).push({ mask, unpackAlign: s.unpackAlign, packAlign: s.packAlign,
        unpackRowLength: s.unpackRowLength, unpackSkipRows: s.unpackSkipRows, unpackSkipPixels: s.unpackSkipPixels, arrays: mask & 0x2 ? Object.fromEntries(Object.entries(s.arrays).map(([k, x]) => [k, { ...x }])) : null,
        unitArrays: mask & 0x2 ? s.units.map((u) => u && ({ ...u.array })) : null });
    },
    glPopClientAttrib: () => {
      const a = s.clientAttribStack?.pop();
      if (!a) return;
      if (a.mask & 0x1) {
        s.unpackAlign = a.unpackAlign; s.packAlign = a.packAlign;
        s.unpackRowLength = a.unpackRowLength; s.unpackSkipRows = a.unpackSkipRows; s.unpackSkipPixels = a.unpackSkipPixels;
      }
      if (a.arrays) { s.arrays = a.arrays; a.unitArrays.forEach((x, k) => { if (x) s.units[k].array = x; }); }
    },
    glPopMatrix: () => { const st = stackOf(s.mode); if (st.length > 1) st.pop(); else s.error ||= 0x0504; },   // GL_STACK_UNDERFLOW
    glTranslatef: (x, y, z) => { const t = ident(); t[12] = x; t[13] = y; t[14] = z; setTop(mul(top(), t)); },
    glScalef: (x, y, z) => { const t = ident(); t[0] = x; t[5] = y; t[10] = z; setTop(mul(top(), t)); },
    glRotatef: (angle, x, y, z) => {
      const [ux, uy, uz] = norm3([x, y, z]), r = angle * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r), k = 1 - c;
      const t = ident();
      t[0] = ux * ux * k + c; t[4] = ux * uy * k - uz * sn; t[8] = ux * uz * k + uy * sn;
      t[1] = uy * ux * k + uz * sn; t[5] = uy * uy * k + c; t[9] = uy * uz * k - ux * sn;
      t[2] = ux * uz * k - uy * sn; t[6] = uy * uz * k + ux * sn; t[10] = uz * uz * k + c;
      setTop(mul(top(), t));
    },
    glFrustum: (l, r, b, t, n, f) => {
      const m = new Float64Array(16);
      m[0] = 2 * n / (r - l); m[5] = 2 * n / (t - b); m[8] = (r + l) / (r - l); m[9] = (t + b) / (t - b);
      m[10] = -(f + n) / (f - n); m[11] = -1; m[14] = -2 * f * n / (f - n);
      setTop(mul(top(), m));
    },
    glOrtho: (l, r, b, t, n, f) => {
      const m = ident();
      m[0] = 2 / (r - l); m[5] = 2 / (t - b); m[10] = -2 / (f - n);
      m[12] = -(r + l) / (r - l); m[13] = -(t + b) / (t - b); m[14] = -(f + n) / (f - n);
      setTop(mul(top(), m));
    },
    glBegin: (mode) => { s.prim = mode; s.verts = []; recN = 0; recFar = false; s.programPrim = s.renderMode === RENDER && !glsl.current() && arb.active(); s.gpuPrim = s.programPrim || gpuPrimitive(mode); },
    glEnd: () => {
      const m = s.prim; s.prim = null;
      if (m == null) { s.error ||= 0x0502; return; }          // no glBegin: GL_INVALID_OPERATION, and nothing else
      if (s.programPrim) { s.programPrim = s.gpuPrim = false; arb.endImmediate(m); return; }
      if (s.gpuPrim) { s.gpuPrim = false; endGpuPrimitive(m); return; }
      const v = s.verts; s.verts = []; assemble(m, v);
    },
    glVertex3f: (x, y, z) => vertex(x, y, z),
    glVertex3fv: (v) => vertex(v[0], v[1], v[2]),
    glVertex2f: (x, y) => vertex(x, y, 0),
    glNormal3f: (x, y, z) => { s.normal = [x, y, z]; },
    glColor3f: (r, g, b) => { s.colour = [r, g, b, 1]; },
    glColor4f: (r, g, b, a) => { s.colour = [r, g, b, a]; },
    glColor4fv: (v) => { s.colour = [v[0], v[1], v[2], v[3]]; },
    glColor3ubv: (v) => { s.colour = [v[0] / 255, v[1] / 255, v[2] / 255, 1]; },
    glTexCoord2f: (u, v) => { s.tex = [u, v]; },
    glTexCoord2fv: (v) => { s.tex = [v[0], v[1]]; },
    glTexCoord2d: (u, v) => { s.tex = [u, v]; },
    glTexCoord2dv: (v) => { s.tex = [v[0], v[1]]; },
    glColor3dv: (v) => { s.colour = [v[0], v[1], v[2], 1]; },
    // The double and integer spellings, converted to float on the way in as Mesa's entry points do.
    glColor3d: (r, g, b) => { s.colour = [Math.fround(r), Math.fround(g), Math.fround(b), 1]; },
    glColor3ub: (r, g, b) => { s.colour = [(r & 0xff) / 255, (g & 0xff) / 255, (b & 0xff) / 255, 1]; },
    glVertex2i: (x, y) => vertex(x, y, 0),
    glVertex2d: (x, y) => vertex(Math.fround(x), Math.fround(y), 0),
    glVertex3d: (x, y, z) => vertex(Math.fround(x), Math.fround(y), Math.fround(z)),
    glTranslated: (x, y, z) => exec.glTranslatef(Math.fround(x), Math.fround(y), Math.fround(z)),
    glScaled: (x, y, z) => exec.glScalef(Math.fround(x), Math.fround(y), Math.fround(z)),
    glRotated: (a, x, y, z) => exec.glRotatef(Math.fround(a), Math.fround(x), Math.fround(y), Math.fround(z)),
    glColor4dv: (v) => { s.colour = [v[0], v[1], v[2], v[3]]; },
    glVertex2dv: (v) => vertex(v[0], v[1], 0),
    glVertex3dv: (v) => vertex(v[0], v[1], v[2]),
    glNormal3fv: (v) => { s.normal = [v[0], v[1], v[2]]; },
    // glRect: one polygon in the z = 0 plane, counter-clockwise from (x1, y1).
    glRectf: (x1, y1, x2, y2) => { exec.glBegin(0x0009); vertex(x1, y1, 0); vertex(x2, y1, 0); vertex(x2, y2, 0); vertex(x1, y2, 0); exec.glEnd(); },
    glRecti: (x1, y1, x2, y2) => exec.glRectf(x1, y1, x2, y2),
    glRects: (x1, y1, x2, y2) => exec.glRectf(x1, y1, x2, y2),
    glRectd: (x1, y1, x2, y2) => exec.glRectf(Math.fround(x1), Math.fround(y1), Math.fround(x2), Math.fround(y2)),
    // The vector forms: two corners, read at call time (ARRAYS) and converted as their scalar forms are.
    glRectfv: (a, b) => exec.glRectf(a[0], a[1], b[0], b[1]),
    glRectiv: (a, b) => exec.glRectf(a[0], a[1], b[0], b[1]),
    glRectsv: (a, b) => exec.glRectf(a[0], a[1], b[0], b[1]),
    glRectdv: (a, b) => exec.glRectd(a[0], a[1], b[0], b[1]),
    /*
     * glBitmap: the bitmap's set bits drawn at the raster position less the origin (GL 1.1 3.6.4,
     * Mesa's IFLOOR), each fragment the raster position's colour, depth and texture coordinates; then
     * the raster position moves by (xmove, ymove), valid or not -- an invalid one draws nothing. Each
     * row's runs of set bits are rectangles through the triangle rasteriser, so texturing, fog and the
     * per-fragment tests apply as to any fragment. Not drawn: fragments outside the viewport (Mesa
     * draws them anywhere in the window); GLUT's text is drawn inside its viewport.
     */
    glBitmap: (w, h, xorig, yorig, xmove, ymove, rows) => {
      const r = s.raster;
      recordRaster(0x0704);
      if (r.valid && rows && s.renderMode === RENDER) {
        const x0 = Math.floor(r.x - xorig), y0 = Math.floor(r.y - yorig);
        for (let j = 0; j < h; j++) for (let i = 0; i < w;) {
          if (!rows[j][i]) { i++; continue; }
          let e = i; while (e < w && rows[j][e]) e++;
          windowRect(x0 + i, y0 + j, x0 + e, y0 + j + 1, r);
          i = e;
        }
      }
      s.raster = { ...r, x: r.x + xmove, y: r.y + ymove };
    },
    // glMap1/glMap2: the control points already read (ARRAYS), as size-component tuples.
    glMap1f: (target, u1, u2, stride, order, points) => { s.maps.set(target, { size: MAP_SIZE[target - 0x0d90], u1, u2, uorder: order, points }); },
    glMap2f: (target, u1, u2, ustride, uorder, v1, v2, vstride, vorder, points) => {
      s.maps.set(target, { size: MAP_SIZE[target - 0x0db0], u1, u2, uorder, v1, v2, vorder, points });
    },
    glMapGrid1f: (n, u1, u2) => { s.grid1 = { n, u1, u2 }; },
    glMapGrid2f: (nu, u1, u2, nv, v1, v2) => { s.grid2 = { nu, u1, u2, nv, v1, v2 }; },
    glEvalCoord1f: (u) => evalCoord(1, u, 0),
    glEvalCoord2f: (u, v) => evalCoord(2, u, v),
    // glEvalPoint and glEvalMesh, as Mesa issues them: the grid's step added in floats, the last point the end itself.
    glEvalPoint1: (i) => { const g = s.grid1; evalCoord(1, i === g.n ? g.u2 : Math.fround(g.u1 + i * Math.fround((g.u2 - g.u1) / g.n)), 0); },
    glEvalPoint2: (i, j) => {
      const g = s.grid2, du = Math.fround((g.u2 - g.u1) / g.nu), dv = Math.fround((g.v2 - g.v1) / g.nv);
      evalCoord(2, i === g.nu ? g.u2 : Math.fround(g.u1 + i * du), j === g.nv ? g.v2 : Math.fround(g.v1 + j * dv));
    },
    glEvalMesh1: (mode, i1, i2) => {
      const g = s.grid1, du = Math.fround((g.u2 - g.u1) / g.n);
      exec.glBegin(mode === POINT ? 0x0000 : 0x0003);
      for (let i = i1, u = Math.fround(g.u1 + i1 * du); i <= i2; i++, u = Math.fround(u + du)) evalCoord(1, u, 0);
      exec.glEnd();
    },
    glEvalMesh2: (mode, i1, i2, j1, j2) => {
      const g = s.grid2, du = Math.fround((g.u2 - g.u1) / g.nu), dv = Math.fround((g.v2 - g.v1) / g.nv);
      const u1 = Math.fround(g.u1 + i1 * du), v1 = Math.fround(g.v1 + j1 * dv), add = (a, b) => Math.fround(a + b);
      if (mode === FILL) {
        for (let j = j1, v = v1; j < j2; j++, v = add(v, dv)) {
          exec.glBegin(0x0005);
          for (let i = i1, u = u1; i <= i2; i++, u = add(u, du)) { evalCoord(2, u, v); evalCoord(2, u, add(v, dv)); }
          exec.glEnd();
        }
      } else if (mode === LINE) {
        for (let j = j1, v = v1; j <= j2; j++, v = add(v, dv)) { exec.glBegin(0x0003); for (let i = i1, u = u1; i <= i2; i++, u = add(u, du)) evalCoord(2, u, v); exec.glEnd(); }
        for (let i = i1, u = u1; i <= i2; i++, u = add(u, du)) { exec.glBegin(0x0003); for (let j = j1, v = v1; j <= j2; j++, v = add(v, dv)) evalCoord(2, u, v); exec.glEnd(); }
      } else {
        exec.glBegin(0x0000);
        for (let j = j1, v = v1; j <= j2; j++, v = add(v, dv)) for (let i = i1, u = u1; i <= i2; i++, u = add(u, du)) evalCoord(2, u, v);
        exec.glEnd();
      }
    },
    /*
     * glDrawPixels (3.6.4): pixel (i, j) of the image covers the window rectangle from
     * (xr + zx i, yr + zy j) to (xr + zx (i + 1), yr + zy (j + 1)), its fragments those whose centres it
     * holds, each the raster position's depth and texture coordinates with the pixel's colour. A row's
     * runs of one colour are one rectangle. Only GL_COLOR images (the formats toRGBA reads).
     */
    glDrawPixels: (w, h, format, type, rgba) => {
      const r = s.raster, [zx, zy] = s.pixelZoom;
      if (s.renderMode !== RENDER) { recordRaster(0x0705); return; }
      if (!r.valid) return;
      for (let j = 0; j < h; j++) for (let i = 0; i < w;) {
        const o = (j * w + i) * 4;
        let e = i + 1;
        while (e < w && rgba[(j * w + e) * 4] === rgba[o] && rgba[(j * w + e) * 4 + 1] === rgba[o + 1] && rgba[(j * w + e) * 4 + 2] === rgba[o + 2] && rgba[(j * w + e) * 4 + 3] === rgba[o + 3]) e++;
        const colour = [rgba[o] / 255, rgba[o + 1] / 255, rgba[o + 2] / 255, rgba[o + 3] / 255];
        windowRect(r.x + zx * i, r.y + zy * j, r.x + zx * e, r.y + zy * (j + 1), { ...r, colour });
        i = e;
      }
    },
    // glCopyPixels of GL_COLOR: the read buffer's rectangle, read first, drawn as glDrawPixels draws it.
    glCopyPixels: (x, y, w, h, type) => {
      if (type !== 0x1800) throw new Error(`gl: glCopyPixels of 0x${type.toString(16)} (only GL_COLOR)`);
      if (s.renderMode !== RENDER) { recordRaster(0x0706); return; }
      const { data, width: W } = readBuffer(), rgba = new Uint8Array(w * h * 4);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) for (let k = 0; k < 4; k++) rgba[(j * w + i) * 4 + k] = data[((y + j) * W + x + i) * 4 + k];
      exec.glDrawPixels(w, h, 0x1908, 0x1401, rgba);
    },
    glLightf: (li, pname, v) => exec.glLightfv(li, pname, [v]),
    glMaterialf: (face, pname, v) => exec.glMaterialfv(face, pname, [v]),
    // The alignments and the unpack row length and skips are kept; the other modes (swap, LSB first --
    // 0x0cf0-0x0cf1 -- and the pack row length and skips, 0x0d00-0x0d04) are accepted at their defaults
    // only, as GLU restores them, and refused otherwise.
    glPixelTransferf: (p, v) => {
      const T = s.pixelTransfer, at = { 0x0d14: 0, 0x0d18: 1, 0x0d1a: 2, 0x0d1c: 3 }[p], bt = { 0x0d15: 0, 0x0d19: 1, 0x0d1b: 2, 0x0d1d: 3 }[p];
      v = Math.fround(v);
      if (at !== undefined) T.scale = T.scale.map((x, k) => (k === at ? v : x));
      else if (bt !== undefined) T.bias = T.bias.map((x, k) => (k === bt ? v : x));
      else if (p === 0x0d1e) T.depthScale = v;
      else if (p === 0x0d1f) T.depthBias = v;
      // MAP_COLOR, MAP_STENCIL, INDEX_SHIFT and INDEX_OFFSET at their initial values (false, 0) change nothing
      else if (!((p >= 0x0d10 && p <= 0x0d13) && v === 0)) throw new Error(`gl: glPixelTransfer 0x${p.toString(16)} = ${v}`);
    },
    glPixelTransferi: (p, v) => exec.glPixelTransferf(p, v),
    glLogicOp: (op) => {
      if (op < 0x1500 || op > 0x150f) throw new Error(`gl: glLogicOp 0x${op.toString(16)}`);
      s.logicOp = op;
    },
    glPixelStorei: (p, v) => {
      if (p === 0x0cf5) s.unpackAlign = v;
      else if (p === 0x0d05) s.packAlign = v;
      else if (p === 0x0cf2 && v >= 0) s.unpackRowLength = v;
      else if (p === 0x0cf3 && v >= 0) s.unpackSkipRows = v;
      else if (p === 0x0cf4 && v >= 0) s.unpackSkipPixels = v;
      else if (!(((p >= 0x0cf0 && p <= 0x0cf4) || (p >= 0x0d00 && p <= 0x0d04)) && v === 0)) throw new Error(`gl: glPixelStorei 0x${p.toString(16)} = ${v}`);
    },
    // Texture coordinate generation: GL_OBJECT_LINEAR, the mode a terrain textured by position uses.
    glTexGeni: (coord, pname, v) => {
      const g = (xunit()?.texGen ?? s.texGen)[coord - 0x2000];
      if (!g || pname !== 0x2500) throw new Error(`gl: glTexGeni 0x${coord.toString(16)} 0x${pname.toString(16)}`);
      if (v !== 0x2400 && v !== 0x2401 && v !== 0x2402) throw new Error(`gl: texture generation mode 0x${v.toString(16)}`);
      g.mode = v;
    },
    // the scalar float form: a mode (Doom 3's RB_SetDefaultGLState sets GL_OBJECT_LINEAR with it)
    glTexGenf: (coord, pname, v) => exec.glTexGenfv(coord, pname, [v]),
    // a residency hint, which an implementation may ignore (GL 1.1, 3.8.7)
    glPrioritizeTextures: () => {},
    glTexGenfv: (coord, pname, v) => {
      const g = (xunit()?.texGen ?? s.texGen)[coord - 0x2000];
      if (!g) throw new Error(`gl: glTexGenfv coordinate 0x${coord.toString(16)}`);
      if (pname === 0x2501) g.object = v; else if (pname === 0x2500) exec.glTexGeni(coord, pname, v[0]);
      // GL_EYE_PLANE: kept in eye coordinates, through the inverse of the modelview at the call (2.10.4).
      else if (pname === 0x2502) { const inv = invert4(s.stacks[MODELVIEW].at(-1)); g.eye = [0, 1, 2, 3].map((c) => v[0] * inv[c * 4] + v[1] * inv[c * 4 + 1] + v[2] * inv[c * 4 + 2] + v[3] * inv[c * 4 + 3]); }
      else throw new Error(`gl: glTexGenfv 0x${pname.toString(16)}`);
    },
    glLightfv: (li, pname, v) => {
      const L = s.lights[li - CAP.LIGHT0];
      if (!L) throw new Error(`gl: light 0x${li.toString(16)}`);
      if (pname === PNAME.POSITION) {
        const e = xform(s.stacks[MODELVIEW].at(-1), v[0], v[1], v[2], v[3]);
        L.position = e[3] === 0 ? [e[0], e[1], e[2], 0] : [e[0] / e[3], e[1] / e[3], e[2] / e[3], 1];
      } else if (pname === PNAME.AMBIENT) L.ambient = v;
      else if (pname === PNAME.DIFFUSE) L.diffuse = v;
      else if (pname === PNAME.SPECULAR) L.specular = v;
      // A spotlight's cone: its direction through the modelview's upper 3x3 at the call, as the position is.
      else if (pname === 0x1204) { const m = s.stacks[MODELVIEW].at(-1); L.spotDirection = [0, 1, 2].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2]); }
      else if (pname === 0x1205) L.spotExponent = v[0];
      else if (pname === 0x1206) L.spotCutoff = v[0];
      else if (pname === 0x1207 || pname === 0x1208 || pname === 0x1209) (L.attenuation ??= [1, 0, 0])[pname - 0x1207] = v[0];
      else throw new Error(`gl: glLightfv pname 0x${pname.toString(16)}`);
    },
    glMaterialfv: (face, pname, v) => {
      if (s.gpuPrim && !s.programPrim) replayRecorded();          // between glBegin and glEnd: what came before keeps its material
      for (const m of face === FRONT ? [s.material] : face === BACK ? [s.backMaterial] : [s.material, s.backMaterial]) {
        if (pname === PNAME.AMBIENT_AND_DIFFUSE) { m.ambient = v; m.diffuse = v; }
        else if (pname === PNAME.AMBIENT) m.ambient = v;
        else if (pname === PNAME.DIFFUSE) m.diffuse = v;
        else if (pname === PNAME.SPECULAR) m.specular = v;
        else if (pname === PNAME.EMISSION) m.emission = v;
        else if (pname === PNAME.SHININESS) m.shininess = v[0];
        else throw new Error(`gl: glMaterialfv pname 0x${pname.toString(16)}`);
      }
    },
    glLightModelfv: (pname, v) => {
      if (pname === LIGHT_MODEL.AMBIENT) s.sceneAmbient = v;
      else if (pname === LIGHT_MODEL.TWO_SIDE) s.twoSide = v[0] !== 0;
      else if (pname === LIGHT_MODEL.LOCAL_VIEWER) s.localViewer = v[0] !== 0;
      /*
       * GL_SEPARATE_SPECULAR_COLOR (GL 1.2): the specular term added AFTER texturing instead of
       * before. Kept; not yet drawn so -- the specular is in the one colour as with GL_SINGLE_COLOR,
       * which a lit TEXTURED face shows as a highlight modulated by its texel.
       */
      else if (pname === 0x81f8) s.colourControl = v[0];
      else throw new Error(`gl: glLightModel pname 0x${pname.toString(16)}`);
    },
    glLightModelf: (pname, v) => exec.glLightModelfv(pname, [v]),
    glLightModeli: (pname, v) => exec.glLightModelfv(pname, [v]),
    glFogf: (p, v) => { if (p === FOG.MODE) s.fog.mode = v; else if (p === FOG.DENSITY) s.fog.density = v; else if (p === FOG.START) s.fog.start = v; else if (p === FOG.END) s.fog.end = v; },
    glFogi: (p, v) => exec.glFogf(p, v),
    glFogfv: (p, v) => { if (p === FOG.COLOR) s.fog.colour = v.map(clamp01); else exec.glFogf(p, v[0]); },
    glBindTexture: (target, id) => {
      if (target === CUBE_MAP) {
        if (id && !s.textures.has(id)) s.textures.set(id, newCube());
        if (s.activeUnit) s.units[s.activeUnit].boundCube = id; else s.boundCube = id;
        return;
      }
      if (target === TEX1D) {
        if (s.activeUnit) throw new Error('gl: GL_TEXTURE_1D on a texture unit other than 0 is not implemented');
        if (id && !s.textures.has(id)) s.textures.set(id, { ...newTexture(), oneD: true });
        s.bound1D = id || D1; return;
      }
      if (target !== CAP.TEXTURE_2D && target !== TEX3D) throw new Error(`gl: texture target 0x${target.toString(16)}`);
      if (id && !s.textures.has(id)) s.textures.set(id, newTexture());
      if (s.activeUnit) {
        if (target === TEX3D) throw new Error('gl: GL_TEXTURE_3D on a texture unit other than 0 is not implemented');
        s.units[s.activeUnit].bound = id; return;
      }
      if (target === TEX3D) s.bound3D = id; else s.bound = id;
    },
    glTexParameterf: (target, p, v) => {
      const t = targetTexture(target);
      if ((p === TEX.MIN && !MIN_FILTERS.has(v)) || ((p === TEX.WRAP_S || p === TEX.WRAP_T || p === WRAP_R) && !WRAPS.has(v))) { s.error ||= 0x0500; return; }
      if (p === TEX.MIN) t.min = v;
      else if (p === TEX.MAG) { if (v !== 0x2600 && v !== 0x2601) { s.error ||= 0x0500; return; } t.mag = v; }   // NEAREST, LINEAR only: GL refuses a mipmap filter
      else if (p === TEX.WRAP_S) t.wrapS = v; else if (p === TEX.WRAP_T) { if (!t.oneD) t.wrapT = v; }
      else if (p === WRAP_R) t.wrapR = v;
      else if (p === 0x884b) {                               // GL_DEPTH_TEXTURE_MODE
        if (!DEPTH_TEXEL[v]) throw new Error(`gl: GL_DEPTH_TEXTURE_MODE 0x${v.toString(16)}`);
        const was = t.depthMode ?? FMT.LUMINANCE;
        if (v === was) return;
        t.depthMode = v;
        if (!t.levels.some((L) => L?.depth)) return;
        const id = s.activeUnit ? s.units[s.activeUnit].bound : s.bound, there = webgl && t.gpuOwned;   // the depths may be the GPU's
        t.levels = t.levels.map((L, lv) => { if (L?.depth && there) L.floats = webgl.readTexture(id, lv, L.w, L.h, true); return L; });
        t.gpuOwned = false; gpuCache = null;
        t.levels = t.levels.map((L) => (L?.depth ? depthLevel(L.w, L.h, L.internal, v, L.floats.filter((_, i) => (i & 3) === (was === FMT.ALPHA ? 3 : 0))) : L));
        t.base = baseFormat(v);
      } else if (p === 0x884c) t.compareMode = v;            // GL_TEXTURE_COMPARE_MODE (ARB_shadow): see compareRefused
      else if (p === 0x884d) t.compareFunc = v;              // kept: used by the comparison only
      else if (p === GENERATE_MIPMAP) { t.generate = !!v; if (t.generate && t.levels[t.baseLevel]) generateMipmaps(t); }
      else if (p === 0x813c || p === 0x813d) {               // GL_TEXTURE_BASE_LEVEL, GL_TEXTURE_MAX_LEVEL
        if (v < 0) { s.error ||= 0x0501; return; }
        const which = p === 0x813c ? 'baseLevel' : 'maxLevel', n = Math.round(v);
        if (t[which] === n) return;
        t[which] = n;
        // The GPU's own copy is not uploaded again, so it is told here.
        if (webgl && t.gpuOwned && !t.cube) webgl.levelRange(s.activeUnit ? s.units[s.activeUnit].bound : s.bound, t);
      }
      else throw new Error(`gl: glTexParameter 0x${p.toString(16)}`);
      t.dirty = true;
    },
    glScissor: (x, y, w, h) => { s.scissor = [x, y, w, h]; },
    glPointSize: (v) => { s.pointSize = v; },
    glPointParameterfvARB: (p, v) => {
      if (p === 0x8126) s.pointMin = v[0];                    // GL_POINT_SIZE_MIN
      else if (p === 0x8127) s.pointMax = v[0];               // GL_POINT_SIZE_MAX
      else if (p === 0x8128) {}                               // GL_POINT_FADE_THRESHOLD_SIZE: no multisampling to fade into
      else if (p === 0x8129) s.pointAtten = [v[0], v[1], v[2]];   // GL_POINT_DISTANCE_ATTENUATION
      else throw new Error(`gl: glPointParameter 0x${p.toString(16)}`);
    },
    glPointParameterfARB: (p, v) => exec.glPointParameterfvARB(p, [v]),
    glActiveTextureARB: (unit) => { const k = unit - 0x84c0; if (k < 0 || k >= PROGRAM_UNITS) throw new Error(`gl: texture unit 0x${unit.toString(16)}`); s.activeUnit = k; },
    glClientActiveTextureARB: (unit) => { const k = unit - 0x84c0; if (k < 0 || k >= PROGRAM_UNITS) throw new Error(`gl: texture unit 0x${unit.toString(16)}`); s.clientUnit = k; },
    glColor3fv: (v) => { s.colour = [v[0], v[1], v[2], 1]; },
    glColor4ubv: (v) => { s.colour = [v[0] / 255, v[1] / 255, v[2] / 255, v[3] / 255]; },
    glColor4ub: (r, g, b, a) => { s.colour = [(r & 255) / 255, (g & 255) / 255, (b & 255) / 255, (a & 255) / 255]; },
    glEnableClientState: (cap) => { (ARRAY[cap] === 'tex' ? clientTex() : s.arrays[ARRAY[cap]]).on = true; },
    glDisableClientState: (cap) => { (ARRAY[cap] === 'tex' ? clientTex() : s.arrays[ARRAY[cap]]).on = false; },
    glVertexPointer: (size, type, stride, ptr) => { Object.assign(s.arrays.vertex, { size, type, stride, ...layout(type, size, stride), ...inBuffer(ptr) }); },
    glColorPointer: (size, type, stride, ptr) => { Object.assign(s.arrays.color, { size, type, stride, ...layout(type, size, stride), ...inBuffer(ptr) }); },
    glTexCoordPointer: (size, type, stride, ptr) => { Object.assign(clientTex(), { size, type, stride, ...layout(type, size, stride), ...inBuffer(ptr) }); },
    glNormalPointer: (type, stride, ptr) => { Object.assign(s.arrays.normal, { size: 3, type, stride, ...layout(type, 3, stride), ...inBuffer(ptr) }); },
    glInterleavedArrays: (format, stride, ptr) => {
      const parts = INTERLEAVED[format - 0x2a20];
      if (!parts || stride < 0) { s.error ||= parts ? 0x501 : 0x500; return; }
      const bytes = (n) => (n === 'ub' ? 4 : 4 * n), step = stride || parts.reduce((sum, n) => sum + bytes(n), 0);
      let at = ptr;
      [clientTex(), s.arrays.color, s.arrays.normal, s.arrays.vertex].forEach((array, k) => {
        const n = parts[k], size = n === 'ub' ? 4 : n, type = n === 'ub' ? 0x1401 : 0x1406;
        array.on = !!n;
        if (n) Object.assign(array, { size, type, stride: step, ...layout(type, size, step), ...inBuffer(at) });
        at += bytes(n);
      });
    },
    // One element of the enabled arrays, as if its colour, texture coordinate and vertex were given.
    glArrayElement: (i) => {
      const { vertex: va, color: ca, tex: ta, normal: na } = s.arrays;
      if (na.on) s.normal = [arrayAt(na, i, 0, true), arrayAt(na, i, 1, true), arrayAt(na, i, 2, true)];
      if (ca.on) s.colour = [arrayAt(ca, i, 0, true), arrayAt(ca, i, 1, true), arrayAt(ca, i, 2, true), ca.size > 3 ? arrayAt(ca, i, 3, true) : 1];
      // r too when the array has it: Neverball's shadow takes positions as coordinates, through a matrix.
      if (ta.on) s.tex = unit0At(ta, i);
      for (let k = 1; k < UNITS; k++) {
        const a = s.units[k].array;
        // Written in place: vertex() reads it at once (unitCoord) and keeps only what it computes from it.
        if (a.on) { const c = s.units[k].coord; c[0] = arrayAt(a, i, 0, false); c[1] = a.size > 1 ? arrayAt(a, i, 1, false) : 0; c[2] = a.size > 2 ? arrayAt(a, i, 2, false) : 0; c[3] = a.size > 3 ? arrayAt(a, i, 3, false) : 1; }
      }
      if (va.on) vertex(arrayAt(va, i, 0, false), arrayAt(va, i, 1, false), va.size > 2 ? arrayAt(va, i, 2, false) : 0, va.size > 3 ? arrayAt(va, i, 3, false) : 1);
    },
    // GL_EXT_compiled_vertex_array: a lock is a promise the program makes, which nothing here relies on.
    glLockArraysEXT: () => {},
    glUnlockArraysEXT: () => {},
    glTexEnvf: (target, p, v) => {
      if (target === 0x8861 && p === 0x8862) { s.coordReplace = !!v; return; }   // GL_POINT_SPRITE, GL_COORD_REPLACE
      const u = xunit();
      if (p === TEX.ENV_MODE) {
        if (v !== TEX.MODULATE && v !== TEX.REPLACE && v !== TEX.DECAL && !MULTI_ENV.has(v)) throw new Error(`gl: texture environment 0x${v.toString(16)}`);
        if (u) u.envMode = v; else s.envMode = v;
        return;
      }
      const c = u ? u.combine : s.combine;
      const check = (table, x) => { if (table[x] === undefined) throw new Error(`gl: glTexEnv 0x${p.toString(16)} = 0x${x.toString(16)}`); return x; };
      if (p === 0x8571) c.rgb = check(COMBINE_FN, v);
      else if (p === 0x8572) c.alpha = check(COMBINE_FN, v);
      else if (p >= 0x8580 && p <= 0x8582) c.srcRGB[p - 0x8580] = check(COMBINE_SRC, v);
      else if (p >= 0x8588 && p <= 0x858a) c.srcA[p - 0x8588] = check(COMBINE_SRC, v);
      else if (p >= 0x8590 && p <= 0x8592) c.opRGB[p - 0x8590] = check(COMBINE_OP, v);
      else if (p >= 0x8598 && p <= 0x859a) c.opA[p - 0x8598] = check({ 0x302: 2, 0x303: 3 }, v);
      else if (p === 0x8573) c.scaleRGB = v;
      else if (p === 0x0d1c) c.scaleA = v;
      else throw new Error(`gl: glTexEnv 0x${p.toString(16)}`);
    },
    glTexEnvi: (target, p, v) => exec.glTexEnvf(target, p, v),
    // GL_TEXTURE_ENV_COLOR: the active unit's constant colour, GL_COMBINE's CONSTANT source.
    glTexEnvfv: (target, p, v) => {
      if (p !== 0x2201) { exec.glTexEnvf(target, p, v[0]); return; }
      (xunit()?.combine ?? s.combine).colour = v.map(clamp01);
    },
    glTexParameteri: (target, p, v) => exec.glTexParameterf(target, p, v),
    glTexImage1D: (target, level, internal, w, border, format, type, texels) => {
      if (target !== TEX1D) throw new Error(`gl: glTexImage1D target 0x${target.toString(16)}`);
      const t = targetTexture(TEX1D);
      internal = GENERIC_COMPRESSED[internal] ?? internal;
      t.base = baseFormat(internal); t.oneD = true; t.wrapT = TEX.REPEAT;
      t.levels[level] = { w, h: 1, data: texels ?? new Uint8Array(w * 4), internal };
      t.dirty = true; t.gpuOwned = false;
      written(t, level);
    },
    glTexImage2D: (target, level, internal, w, h, border, format, type, texels) => {
      /*
       * GL_PROXY_TEXTURE_2D: only asks whether the image would be taken -- by Mesa's llvmpipe, up to
       * 16384 a side (MAX_TEXTURE_SIZE); refused, the level reads back 0 by 0, GL_RGBA (as Mesa's does).
       */
      if (target === 0x8064) { const ok = w <= 16384 && h <= 16384; s.proxy2D[level] = ok ? { w, h, internal } : { w: 0, h: 0, internal: 0x1908 }; return; }
      if (isCubeFace(target)) {
        const t = cubeTexture();
        if (!t?.cube) throw new Error('gl: glTexImage2D on a cube face with no cube map bound');
        internal = GENERIC_COMPRESSED[internal] ?? internal;
        t.base = baseFormat(internal);
        t.faces[target - CUBE_FACE0].levels[level] = { w, h, data: texels ?? new Uint8Array(w * h * 4), internal, float: false, floats: null };
        t.dirty = true; t.gpuOwned = false;
        return;
      }
      const t = texture();
      if (isDepthFormat(internal)) {
        if (texels && !texels.depths) throw new Error('gl: glTexImage2D of a depth texture from colours');
        t.base = baseFormat(internal, t.depthMode);
        t.levels[level] = depthLevel(w, h, internal, t.depthMode ?? FMT.LUMINANCE, texels?.depths);
        t.dirty = true; t.gpuOwned = false;
        return;
      }
      if (texels?.depths) throw new Error('gl: glTexImage2D of a colour texture from depths');
      internal = GENERIC_COMPRESSED[internal] ?? internal;
      t.base = baseFormat(internal);
      t.levels[level] = { w, h, data: texels ?? new Uint8Array(w * h * 4), internal, float: floatFormat(internal), floats: texels?.floats ?? null };
      t.dirty = true; t.gpuOwned = false;
      written(t, level);
      if (s.drawFbo) drawTarget();               // an attached level redefined: the target follows it
    },
    // Its texels as RGBA bytes, one w x h layer after another (read at call time, see ARRAYS).
    glTexImage3D: (target, level, internal, w, h, d, border, format, type, texels) => {
      if (target !== TEX3D) throw new Error(`gl: glTexImage3D target 0x${target.toString(16)}`);
      const t = texture3D();
      t.base = baseFormat(GENERIC_COMPRESSED[internal] ?? internal);
      t.levels[level] = { w, h, d, data: texels ?? new Uint8Array(w * h * d * 4) };
      t.dirty = true;
      written(t, level);
    },
    glColorMask: (r, g, b, a) => { s.colorMask = [!!r, !!g, !!b, !!a]; },
    glPolygonOffset: (factor, units) => { s.polygonOffset = [factor, units]; },
    // The plane is given in object space and kept in eye space, by the modelview current NOW (2.11).
    glClipPlane: (plane, eq) => {
      const i = plane - CAP.CLIP_PLANE0;
      if (i < 0 || i > 5) throw new Error(`gl: clip plane 0x${plane.toString(16)}`);
      const inv = invert4(s.stacks[MODELVIEW].at(-1));
      s.clipPlanes[i] = [0, 1, 2, 3].map((c) => eq[0] * inv[c * 4] + eq[1] * inv[c * 4 + 1] + eq[2] * inv[c * 4 + 2] + eq[3] * inv[c * 4 + 3]);
    },
    glLineWidth: (w) => { if (!(w > 0)) { s.error ||= 0x0501; return; } s.lineWidth = w; },
    glLineStipple: (factor, pattern) => { s.lineStipple = { factor: Math.min(Math.max(factor, 1), 256), pattern: pattern & 0xffff }; },
    glPolygonStipple: (rows) => { s.polyStipple = rows; },
    glPixelZoom: (x, y) => { s.pixelZoom = [x, y]; },
    // The stencil state is kept whether or not there are stencil bits; without them it changes no pixel.
    glStencilFunc: (fn, ref, mask) => exec.glStencilFuncSeparate(0x0408, fn, ref, mask),
    glStencilOp: (fail, zfail, zpass) => exec.glStencilOpSeparate(0x0408, fail, zfail, zpass),
    glStencilMask: (m) => exec.glStencilMaskSeparate(0x0408, m),
    // GL_FRONT, GL_BACK or GL_FRONT_AND_BACK; another face is GL_INVALID_ENUM and changes nothing.
    glStencilFuncSeparate: (face, fn, ref, mask) => stencilFaces(face, 'stencilFunc', [fn, ref, mask >>> 0]),
    glStencilOpSeparate: (face, fail, zfail, zpass) => stencilFaces(face, 'stencilOp', [fail, zfail, zpass]),
    glStencilMaskSeparate: (face, m) => stencilFaces(face, 'stencilWriteMask', m >>> 0),
    glClearStencil: (v) => { s.clearStencil = v; },
    glTexParameterfv: (target, p, v) => {
      if (p === 0x1004) { targetTexture(target).border = v; return; }   // GL_TEXTURE_BORDER_COLOR, kept with the texture
      exec.glTexParameterf(target, p, v[0]);
    },
    /*
     * THE NAME STACK, in selection only (elsewhere these do nothing). Each change first writes the
     * hit record of the names it replaces, if anything was hit under them.
     */
    glInitNames: () => { const q = s.select; if (s.renderMode !== SELECT) return; if (q.hit) hitRecord(); q.names = []; q.hit = false; q.min = 1; q.max = 0; },
    glLoadName: (n) => { const q = s.select; if (s.renderMode !== SELECT || !q.names.length) return; if (q.hit) hitRecord(); q.names = [...q.names.slice(0, -1), n >>> 0]; },
    glPushName: (n) => { const q = s.select; if (s.renderMode !== SELECT) return; if (q.hit) hitRecord(); if (q.names.length < 64) q.names = [...q.names, n >>> 0]; },
    glPopName: () => { const q = s.select; if (s.renderMode !== SELECT) return; if (q.hit) hitRecord(); if (q.names.length) q.names = q.names.slice(0, -1); },
    glPassThrough: (token) => { if (s.renderMode === FEEDBACK) { fbValue(0x0700); fbValue(token); } },
    glCallList: (n) => { const outer = s.indexed; s.indexed = true; for (const [name, args] of s.lists.get(n) ?? []) exec[name](...args); s.indexed = outer; },
    // glCallLists: each name offset by glListBase at EXECUTION (its names read at the call, see ARRAYS).
    glListBase: (base) => { s.listBase = base; },
    glCallLists: (n, type, names) => { for (const id of names) exec.glCallList(s.listBase + id); },
  };
  /*
   * The immediate-mode spellings not written above, from IMM_FAMILIES: each converts its components
   * (IMM_TYPES) and sets what its family sets. glTexCoord4 with q other than 1 divides it out at the
   * vertex, as the texture matrix's q is (vertex()). Unit 0's glMultiTexCoord is glTexCoord.
   */
  const IMM_SET = {
    /*
     * glRasterPos: the point goes through the vertex pipeline as a vertex would (lit, its texture
     * coordinates generated), and the raster position is valid when the view volume and the user
     * clip planes keep it. glWindowPos (GL 1.4): window coordinates as given, z through the depth
     * range, the current colour and coordinates unlit.
     */
    glRasterPos: (c) => {
      const keep = s.verts; s.verts = [];
      vertex(c[0], c[1], c.length > 2 ? c[2] : 0, c.length > 3 ? c[3] : 1);
      const v = s.verts[0]; s.verts = keep;
      const [x, y, z, w] = v.clip;
      const inside = w > 0 && Math.abs(x) <= w && Math.abs(y) <= w && Math.abs(z) <= w
        && s.clipPlanes.every((p, i) => !p || !s.caps.has(CAP.CLIP_PLANE0 + i) || dotEye(p, v) >= 0);
      const W = toWindow(v);
      s.raster = { valid: inside, x: W.x, y: W.y, z: W.z, w, colour: v.colour, tex: v.tex, tex1: v.tex1, tex2: v.tex2, tex3: v.tex3, eyeZ: v.eyeZ };
      if (inside && s.renderMode === SELECT) hitAt(W.z);
    },
    glWindowPos: (c) => {
      const [n, f] = s.depthRange, z = c.length > 2 ? Math.min(Math.max(c[2], 0), 1) : 0;
      s.raster = { valid: true, x: c[0], y: c[1], z: n + (f - n) * z, colour: s.colour.map(clamp01), tex: [s.tex[0], s.tex[1]], tex1: null, tex2: null, tex3: null, eyeZ: 0 };
    },
    glVertex: (c) => vertex(c[0], c[1], c.length > 2 ? c[2] : 0, c.length > 3 ? c[3] : 1),
    glColor: (c) => { s.colour = [c[0], c[1], c[2], c.length > 3 ? c[3] : 1]; },
    glNormal: (c) => { s.normal = [c[0], c[1], c[2]]; },
    glTexCoord: (c) => {
      const q = c.length > 3 ? c[3] : 1;
      s.tex = c.length > 2 ? [c[0] / q, c[1] / q, c[2] / q, q] : [c[0], c.length > 1 ? c[1] : 0];     // q kept for a program's TXP
    },
    glMultiTexCoord: (c, unit) => {
      const k = unit - 0x84c0;
      if (k < 0 || k >= UNITS) throw new Error(`gl: texture unit 0x${unit.toString(16)}`);
      if (k === 0) IMM_SET.glTexCoord(c);
      else s.units[k].coord = [c[0], c.length > 1 ? c[1] : 0, c.length > 2 ? c[2] : 0, c.length > 3 ? c[3] : 1];
    },
  };
  const immediate = immediateForms().filter((m) => !exec[m.name]);
  for (const { name, family, n, t, v } of immediate) {
    const conv = family === 'glColor' || family === 'glNormal' ? IMM_TYPES[t][3] : t === 'f' ? (c) => c : Math.fround;
    const set = IMM_SET[family], multi = family === 'glMultiTexCoord';
    exec[name] = v ? (multi ? (unit, a) => set(a.map(conv), unit) : (a) => set(a.map(conv)))
      : multi ? (unit, ...c) => set(c.map(conv), unit) : (...c) => set(c.map(conv));
  }
  exec.glActiveTexture = exec.glActiveTextureARB;
  // The double spellings of the evaluators: their values made floats, as Mesa's entry points make them.
  exec.glMap1d = exec.glMap1f; exec.glMap2d = exec.glMap2f;
  /*
   * GL 1.1's remaining setters. The colour index ones keep their state, which an RGBA window reads
   * back and never draws with (GL 1.1, 2.7 and 4.2.2: in RGBA mode the current index does nothing);
   * the edge flag is kept, and polygons drawn as lines or points do not consult it yet. Integer forms
   * convert as table 2.6 says: a colour component c to (2c + 1) / (2^32 - 1), anything else as is.
   */
  Object.assign(exec, {
    glIndexf: (c) => { s.index = Math.fround(c); },
    // kept as the unsigned integer it is (Mesa's ClearIndex), so 7.25 reads back 7
    glClearIndex: (c) => { s.clearIndex = Math.trunc(c) >>> 0; },
    glIndexMask: (m) => { s.indexMask = m >>> 0; },
    glEdgeFlag: (f) => { s.edgeFlag = (f & 255) !== 0; },
    /*
     * The pixel maps (3.6.3): kept, sized, and read back. They are applied only under GL_MAP_COLOR,
     * which glPixelTransfer still refuses to turn on, so keeping them changes no pixel. As Mesa stores
     * them: a colour map's values clamped to [0, 1], S_TO_S's rounded, I_TO_I's as given; a size not a
     * power of two for the maps indexed by an index, or outside 1..MAX_PIXEL_MAP_TABLE, is
     * GL_INVALID_VALUE and the call is ignored.
     */
    glPixelMapfv: (map, size, values) => {
      const k = map - 0x0c70;
      if (k < 0 || k > 9) throw new Error(`gl: glPixelMap 0x${map.toString(16)}`);
      if (size < 1 || size > MAX_PIXEL_MAP || (k <= 5 && (size & (size - 1)))) { s.error ||= 0x0501; return; }
      s.pixelMaps[k] = values.slice(0, size).map((v) => (k === 0 ? Math.fround(v) : k === 1 ? Math.round(v) : Math.fround(Math.min(Math.max(v, 0), 1))));
    },
    glTexGend: (coord, pname, v) => exec.glTexGenfv(coord, pname, [Math.fround(v)]),
    glTexGendv: (coord, pname, v) => exec.glTexGenfv(coord, pname, v.map(Math.fround)),
    glTexGeniv: (coord, pname, v) => exec.glTexGenfv(coord, pname, v.map(Math.fround)),
    glLighti: (li, pname, v) => exec.glLightfv(li, pname, [Math.fround(v)]),
    glLightiv: (li, pname, v) => exec.glLightfv(li, pname, LIGHT_COLOUR.has(pname) ? v.map(intToFloat) : v.map(Math.fround)),
    glMateriali: (face, pname, v) => exec.glMaterialfv(face, pname, [Math.fround(v)]),
    glMaterialiv: (face, pname, v) => exec.glMaterialfv(face, pname, pname === PNAME.SHININESS ? [Math.fround(v[0])] : v.map(intToFloat)),
    glLightModeliv: (pname, v) => exec.glLightModelfv(pname, pname === LIGHT_MODEL.AMBIENT ? v.map(intToFloat) : v.map(Math.fround)),
    glFogiv: (p, v) => exec.glFogfv(p, p === FOG.COLOR ? v.map(intToFloat) : v.map(Math.fround)),
    glTexEnviv: (target, p, v) => exec.glTexEnvfv(target, p, p === 0x2201 ? v.map(intToFloat) : v),
    glTexParameteriv: (target, p, v) => exec.glTexParameterfv(target, p, p === 0x1004 ? v.map(intToFloat) : v),
  });
  // The other spellings of the index and the edge flag: each value made the float GL keeps.
  for (const [t, conv] of [['d', Math.fround], ['i', Math.fround], ['s', Math.fround], ['ub', (c) => c & 255]]) {
    exec[`glIndex${t}`] = (c) => exec.glIndexf(conv(c));
    exec[`glIndex${t}v`] = (a) => exec.glIndexf(conv(a[0]));
  }
  exec.glIndexfv = (a) => exec.glIndexf(a[0]);
  exec.glEdgeFlagv = (a) => exec.glEdgeFlag(a[0]);
  // The integer forms of a pixel map: an index map's values as integers, a colour map's scaled to [0, 1].
  exec.glPixelMapuiv = (map, size, values) => exec.glPixelMapfv(map, size, map <= 0x0c71 ? values : values.map((v) => Math.fround(v / 4294967295)));
  exec.glPixelMapusv = (map, size, values) => exec.glPixelMapfv(map, size, map <= 0x0c71 ? values : values.map((v) => Math.fround(v / 65535)));
  exec.glMapGrid1d = (n, u1, u2) => exec.glMapGrid1f(n, Math.fround(u1), Math.fround(u2));
  exec.glMapGrid2d = (nu, u1, u2, nv, v1, v2) => exec.glMapGrid2f(nu, Math.fround(u1), Math.fround(u2), nv, Math.fround(v1), Math.fround(v2));
  exec.glEvalCoord1d = (u) => exec.glEvalCoord1f(Math.fround(u));
  exec.glEvalCoord2d = (u, v) => exec.glEvalCoord2f(Math.fround(u), Math.fround(v));
  exec.glEvalCoord1fv = exec.glEvalCoord1dv = (a) => exec.glEvalCoord1f(a[0]);
  exec.glEvalCoord2fv = exec.glEvalCoord2dv = (a) => exec.glEvalCoord2f(a[0], a[1]);
  exec.glClientActiveTexture = exec.glClientActiveTextureARB;
  // A map's control points: [i][j] at i * ustride + j * vstride components, each made a float.
  const mapPoints = (a, dbl, dim) => {
    const target = a[0], size = MAP_SIZE[target - (dim === 1 ? 0x0d90 : 0x0db0)], ptr = a.at(-1), n = dbl ? 8 : 4;
    const at = (o) => Array.from({ length: size }, (_, c) => Math.fround(dbl ? G.getf64(ptr + n * (o + c)) : G.getf32(ptr + n * (o + c))));
    if (size === undefined) throw new Error(`gl: map target 0x${target.toString(16)}`);
    if (dim === 1) { const [, u1, u2, stride, order] = a; return [target, Math.fround(u1), Math.fround(u2), stride, order, Array.from({ length: order }, (_, i) => at(i * stride))]; }
    const [, u1, u2, us, uo, v1, v2, vs, vo] = a;
    const pts = [];
    for (let i = 0; i < uo; i++) for (let j = 0; j < vo; j++) pts.push(at(i * us + j * vs));
    return [target, Math.fround(u1), Math.fround(u2), us, uo, Math.fround(v1), Math.fround(v2), vs, vo, pts];
  };
  // Array arguments are read at CALL time, so a display list keeps the values (the spec's copy rule).
  const read = (p, n, size, get) => Array.from({ length: n }, (_, k) => G[READER[get]](p + size * k));
  /** The texels of a compressed image of `size` bytes at `p`, or the GL error that refuses it. */
  const compressed = (format, w, h, size, p) => {
    if (PVRTC_FORMATS[format]) return size !== pvrtcSize(format, w, h) || w < 0 || h < 0 ? 0x0501 : decodePvrtc(format, w, h, bytesAt(p, size));
    return !ETC_FORMATS[format] ? 0x0500 : size !== etcSize(format, w, h) || w < 0 || h < 0 ? 0x0501 : decodeEtc(format, w, h, bytesAt(p, size));
  };
  const ARRAYS = {
    glLightfv: (a) => [a[0], a[1], f32(a[2], a[1] === PNAME.SHININESS ? 1 : 4)],
    glMaterialfv: (a) => [a[0], a[1], f32(a[2], a[1] === PNAME.SHININESS ? 1 : 4)],
    glFogfv: (a) => [a[0], f32(a[1], a[0] === FOG.COLOR ? 4 : 1)],
    glLightModelfv: (a) => [a[0], f32(a[1], a[0] === LIGHT_MODEL.AMBIENT ? 4 : 1)],
    glVertex3fv: (a) => [f32(a[0], 3)], glTexCoord2fv: (a) => [f32(a[0], 2)], glColor4fv: (a) => [f32(a[0], 4)],
    glColor3ubv: (a) => [[G.get8(a[0]), G.get8(a[0] + 1), G.get8(a[0] + 2)]],
    glColor4ubv: (a) => [[G.get8(a[0]), G.get8(a[0] + 1), G.get8(a[0] + 2), G.get8(a[0] + 3)]],
    glColor3fv: (a) => [f32(a[0], 3)],
    glLoadMatrixf: (a) => [f32(a[0], 16)],
    glMultMatrixf: (a) => [f32(a[0], 16)],
    glRectfv: (a) => [f32(a[0], 2), f32(a[1], 2)],
    glRectiv: (a) => [0, 1].map((k) => [G.gets32(a[k]), G.gets32(a[k] + 4)]),
    glRectsv: (a) => [0, 1].map((k) => [G.gets16(a[k]), G.gets16(a[k] + 2)]),
    glRectdv: (a) => [0, 1].map((k) => [G.getf64(a[k]), G.getf64(a[k] + 8)]),
    glMultMatrixd: (a) => [Array.from({ length: 16 }, (_, k) => G.getf64(a[0] + 8 * k))],
    glLoadMatrixd: (a) => [Array.from({ length: 16 }, (_, k) => G.getf64(a[0] + 8 * k))],
    glTexCoord2dv: (a) => [Array.from({ length: 2 }, (_, k) => G.getf64(a[0] + 8 * k))], glColor3dv: (a) => [Array.from({ length: 3 }, (_, k) => G.getf64(a[0] + 8 * k))], glColor4dv: (a) => [Array.from({ length: 4 }, (_, k) => G.getf64(a[0] + 8 * k))],
    glVertex2dv: (a) => [Array.from({ length: 2 }, (_, k) => G.getf64(a[0] + 8 * k))], glVertex3dv: (a) => [Array.from({ length: 3 }, (_, k) => G.getf64(a[0] + 8 * k))], glNormal3fv: (a) => [f32(a[0], 3)],
    glTexGenfv: (a) => [a[0], a[1], f32(a[2], a[1] === 0x2500 ? 1 : 4)],
    glClipPlane: (a) => [a[0], Array.from({ length: 4 }, (_, k) => G.getf64(a[1] + 8 * k))],
    glTexParameterfv: (a) => [a[0], a[1], f32(a[2], a[1] === 0x1004 ? 4 : 1)],
    glTexEnvfv: (a) => [a[0], a[1], f32(a[2], a[1] === 0x2201 ? 4 : 1)],
    glPointParameterfvARB: (a) => [a[0], f32(a[1], a[0] === 0x8129 ? 3 : 1)],
    glTexImage2D: (a) => {
      if (a[8] && a[6] === 0x1902 && a[0] !== 0x8064) return [...a.slice(0, 8), { depths: toDepths(a[3], a[4], a[8], a[7]) }];
      const texels = a[8] && a[0] !== 0x8064 ? toRGBA(a[6], a[3], a[4], a[8], a[7]) : null;
      // A float texture given floats keeps them for the GPU (RGBA or RGB, GL_FLOAT): the bytes are the software path's.
      if (texels && floatFormat(a[2]) && a[7] === 0x1406 && (a[6] === FMT.RGBA || a[6] === FMT.RGB)) {
        const n = a[6] === FMT.RGBA ? 4 : 3, f = new Float32Array(a[3] * a[4] * 4);
        const b = bytesAt(a[8], 4 * n * a[3] * a[4]), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
        for (let i = 0; i < a[3] * a[4]; i++) for (let k = 0; k < 4; k++) f[i * 4 + k] = k < n ? v.getFloat32(4 * (i * n + k), true) : 1;
        texels.floats = f;
      }
      return [...a.slice(0, 8), texels];
    },
    glTexImage1D: (a) => [...a.slice(0, 7), a[7] ? toRGBA(a[5], a[3], 1, a[7], a[6]) : null],
    glBitmap: (a) => {
      const [w, h, , , , , ptr] = a, l = s.unpackRowLength > 0 ? s.unpackRowLength : w;
      const stride = Math.ceil(Math.ceil(l / 8) / s.unpackAlign) * s.unpackAlign, base = ptr + s.unpackSkipRows * stride, k0 = s.unpackSkipPixels;
      const bits = ptr && w > 0 && h > 0 ? bytesAt(base, (h - 1) * stride + ((k0 + w - 1) >> 3) + 1) : null;
      const rows = bits ? Array.from({ length: h }, (_, j) => Array.from({ length: w }, (_, i) => (bits[j * stride + ((k0 + i) >> 3)] >> (7 - ((k0 + i) & 7))) & 1)) : null;
      return [...a.slice(0, 6), rows];
    },
    glMap1f: (a) => mapPoints(a, false, 1), glMap1d: (a) => mapPoints(a, true, 1),
    glMap2f: (a) => mapPoints(a, false, 2), glMap2d: (a) => mapPoints(a, true, 2),
    glEvalCoord1fv: (a) => [f32(a[0], 1)], glEvalCoord2fv: (a) => [f32(a[0], 2)],
    glEvalCoord1dv: (a) => [[G.getf64(a[0])]], glEvalCoord2dv: (a) => [[G.getf64(a[0]), G.getf64(a[0] + 8)]],
    glCallLists: (a) => {
      const [n, type, p] = a, at = (k, size, get) => G[READER[get]](p + k * size);
      const names = Array.from({ length: n }, (_, k) => {
        switch (type) {
          case 0x1400: return at(k, 1, 'getInt8'); case 0x1401: return at(k, 1, 'getUint8');
          case 0x1402: return at(k, 2, 'getInt16'); case 0x1403: return at(k, 2, 'getUint16');
          case 0x1404: return at(k, 4, 'getInt32'); case 0x1405: return at(k, 4, 'getUint32'); case 0x1406: return at(k, 4, 'getFloat32');
          case 0x1407: return G.get8(p + 2 * k) * 256 + G.get8(p + 2 * k + 1);                         // GL_2_BYTES: big-endian
          case 0x1408: return (G.get8(p + 3 * k) << 16) + G.get8(p + 3 * k + 1) * 256 + G.get8(p + 3 * k + 2);
          case 0x1409: return ((G.get8(p + 4 * k) << 24) >>> 0) + (G.get8(p + 4 * k + 1) << 16) + G.get8(p + 4 * k + 2) * 256 + G.get8(p + 4 * k + 3);
          default: throw new Error(`gl: glCallLists type 0x${type.toString(16)}`);
        }
      });
      return [n, type, names];
    },
    glPolygonStipple: (a) => [Array.from({ length: 32 }, (_, j) => ((G.get8(a[0] + 4 * j) << 24) | (G.get8(a[0] + 4 * j + 1) << 16) | (G.get8(a[0] + 4 * j + 2) << 8) | G.get8(a[0] + 4 * j + 3)) >>> 0)],
    glDrawPixels: (a) => [...a.slice(0, 4), toRGBA(a[2], a[0], a[1], a[4], a[3])],
    glTexImage3D: (a) => {
      return [...a.slice(0, 9), a[9] ? toRGBA(a[7], a[3], a[4] * a[5], a[9], a[8]) : null];
    },
    glIndexfv: (a) => [f32(a[0], 1)], glIndexdv: (a) => [read(a[0], 1, 8, 'getFloat64')], glIndexiv: (a) => [read(a[0], 1, 4, 'getInt32')],
    glIndexsv: (a) => [read(a[0], 1, 2, 'getInt16')], glIndexubv: (a) => [[G.get8(a[0])]], glEdgeFlagv: (a) => [[G.get8(a[0])]],
    glPixelMapfv: (a) => [a[0], a[1], f32(a[2], Math.max(0, Math.min(a[1], MAX_PIXEL_MAP)))],
    glPixelMapuiv: (a) => [a[0], a[1], read(a[2], Math.max(0, Math.min(a[1], MAX_PIXEL_MAP)), 4, 'getUint32')],
    glPixelMapusv: (a) => [a[0], a[1], read(a[2], Math.max(0, Math.min(a[1], MAX_PIXEL_MAP)), 2, 'getUint16')],
    glTexGendv: (a) => [a[0], a[1], read(a[2], a[1] === 0x2500 ? 1 : 4, 8, 'getFloat64')],
    glTexGeniv: (a) => [a[0], a[1], read(a[2], a[1] === 0x2500 ? 1 : 4, 4, 'getInt32')],
    glLightiv: (a) => [a[0], a[1], read(a[2], a[1] === 0x1204 ? 3 : a[1] <= 0x1203 ? 4 : 1, 4, 'getInt32')],
    glMaterialiv: (a) => [a[0], a[1], read(a[2], a[1] === PNAME.SHININESS ? 1 : 4, 4, 'getInt32')],
    glLightModeliv: (a) => [a[0], read(a[1], a[0] === LIGHT_MODEL.AMBIENT ? 4 : 1, 4, 'getInt32')],
    glFogiv: (a) => [a[0], read(a[1], a[0] === FOG.COLOR ? 4 : 1, 4, 'getInt32')],
    glTexEnviv: (a) => [a[0], a[1], read(a[2], a[1] === 0x2201 ? 4 : 1, 4, 'getInt32')],
    glTexParameteriv: (a) => [a[0], a[1], read(a[2], a[1] === 0x1004 ? 4 : 1, 4, 'getInt32')],
  };
  for (const { name, family, n, t, v } of immediate) {
    if (!v) continue;
    const [, size, get] = IMM_TYPES[t], rd = READER[get], at = family === 'glMultiTexCoord' ? 1 : 0;
    ARRAYS[name] = (a) => { const r = Array.from({ length: n }, (_, k) => G[rd](a[at] + size * k)); return at ? [a[0], r] : [r]; };
  }
  // Only these leave the fragment state alone; every other command may change it.
  const VERTEX_ONLY = new Set(['glBegin', 'glEnd', 'glVertex2f', 'glVertex3f', 'glVertex3fv', 'glNormal3f',
    'glColor3f', 'glColor4f', 'glColor3fv', 'glColor4fv', 'glColor3ubv', 'glColor4ubv', 'glTexCoord2f', 'glTexCoord2fv',
    'glArrayElement', 'glLockArraysEXT', 'glUnlockArraysEXT', 'glTexCoord2d', 'glTexCoord2dv', 'glColor3dv', 'glColor4dv',
    'glVertex2dv', 'glVertex3dv', 'glNormal3fv', ...immediate.map((m) => m.name),
    ...['f', 'd', 'i', 's', 'ub'].flatMap((t) => [`glIndex${t}`, `glIndex${t}v`]), 'glEdgeFlag', 'glEdgeFlagv',
    // ...a list's commands each say for themselves
    'glCallList', 'glCallLists']);
  for (const name of Object.keys(exec)) {
    if (VERTEX_ONLY.has(name)) continue;
    const run = exec[name];
    exec[name] = (...a) => { gpuCache = null; return run(...a); };
  }
  /*
   * A display list keeps the ARRAYS' CONTENTS, not their pointers (GL 1.1, 5.4: glArrayElement,
   * glDrawArrays and glDrawElements are dereferenced when the list is compiled). So a draw recorded
   * into a list is recorded as what it draws: a Begin, each element as it reads now -- normal, colour,
   * every unit's coordinates, the vertex -- and an End. SuperTuxKart's PLIB compiles its models so.
   */
  const snapElement = (i) => {
    const { vertex: va, color: ca, tex: ta, normal: na } = s.arrays;
    const e = {};
    if (na.on) e.n = [arrayAt(na, i, 0, true), arrayAt(na, i, 1, true), arrayAt(na, i, 2, true)];
    if (ca.on) e.c = [arrayAt(ca, i, 0, true), arrayAt(ca, i, 1, true), arrayAt(ca, i, 2, true), ca.size > 3 ? arrayAt(ca, i, 3, true) : 1];
    if (ta.on) e.t = unit0At(ta, i);
    for (let k = 1; k < UNITS; k++) {
      const a = s.units[k].array;
      if (a.on) (e.u ??= [])[k] = [arrayAt(a, i, 0, false), a.size > 1 ? arrayAt(a, i, 1, false) : 0, a.size > 2 ? arrayAt(a, i, 2, false) : 0, a.size > 3 ? arrayAt(a, i, 3, false) : 1];
    }
    if (va.on) e.v = [arrayAt(va, i, 0, false), arrayAt(va, i, 1, false), va.size > 2 ? arrayAt(va, i, 2, false) : 0, va.size > 3 ? arrayAt(va, i, 3, false) : 1];
    return ['__listElement', [e]];
  };
  // ...replayed as glArrayElement would have done it then.
  exec.__listElement = (e) => {
    if (e.n) s.normal = e.n;
    if (e.c) s.colour = e.c;
    if (e.t) s.tex = e.t;
    if (e.u) e.u.forEach((c, k) => { if (c) { const d = s.units[k].coord; d[0] = c[0]; d[1] = c[1]; d[2] = c[2]; d[3] = c[3]; } });
    if (e.v) vertex(e.v[0], e.v[1], e.v[2], e.v[3]);
  };
  // The End of a recorded glDrawArrays or glDrawElements is one from arrays, as the draw's own is.
  exec.__listEndArrays = () => { s.fromArrays = true; exec.glEnd(); s.fromArrays = false; };
  // The three as one, from the GPU when they can be (drawMesh). The current colour, normal and texture
  // coordinates, which GL 1.1 (2.8) leaves indeterminate after such a draw, are what they were, as Mesa has it.
  exec.__listMesh = (mesh) => {
    if (drawMesh(mesh)) return;
    const { colour, normal, tex } = s, coords = s.units.map((u) => u && [...u.coord]);
    exec.glBegin(mesh.mode);
    for (const e of mesh.elements) exec.__listElement(e);
    exec.__listEndArrays();
    Object.assign(s, { colour, normal, tex });
    coords.forEach((c, k) => { if (c) c.forEach((x, i) => { s.units[k].coord[i] = x; }); });
    if (s.renderMode === RENDER) materialFollows();
  };
  const indicesOf = (count, type, ptr) => {
    if (s.elementBuffer) ptr += s.buffers.get(s.elementBuffer).at;
    const size = type === 0x1405 ? 4 : type === 0x1403 ? 2 : type === 0x1401 ? 1 : 0;
    if (!size) throw new Error(`gl: glDrawElements index type 0x${type.toString(16)}`);
    const at = indexReader(ptr, size, count);
    return Array.from({ length: count }, (_, i) => at(i));
  };
  const LIST_DEREF = {
    glArrayElement: ([i]) => [snapElement(i)],
    glDrawArrays: ([mode, first, count]) => [['glBegin', [mode]], ...Array.from({ length: count }, (_, i) => snapElement(first + i)), ['__listEndArrays', []]],
    glDrawElements: ([mode, count, type, ptr]) => [['glBegin', [mode]], ...indicesOf(count, type, ptr).map(snapElement), ['__listEndArrays', []]],
  };
  /*
   * What is never compiled into a list (GL 1.1, 5.4, and the extensions' own lists): it runs at once,
   * inside glNewList(GL_COMPILE) too -- the client's array state and pointers, the client attribute
   * stack, pixel storage, reading back (Get, Is, ReadPixels), names (GenLists, GenTextures), feedback
   * and selection, Flush and Finish, buffer objects. Recorded instead, a model PLIB compiles into a
   * list after setting its pointers there was read from the previous ones (SuperTuxKart's white
   * world), and a glGenTextures or glGetFloatv inside a list answered nothing.
   */
  const NOT_COMPILED = /^gl(\w*Pointer(ARB|EXT)?|EnableClientState|DisableClientState|PushClientAttrib|PopClientAttrib|ClientActiveTexture(ARB)?|PixelStore[if]|ReadPixels|Get\w*|Is\w*|GenLists|DeleteLists|FeedbackBuffer|SelectBuffer|RenderMode|GenTextures|DeleteTextures|AreTexturesResident|Flush|Finish|(Bind|Gen|Delete)Buffers?(ARB)?|Buffer(Sub)?Data(ARB)?|(Map|Unmap)Buffer(ARB)?|LockArraysEXT|UnlockArraysEXT|InterleavedArrays)$/;
  const api = {};
  for (const name of Object.keys(exec)) {
    const compiled = !NOT_COMPILED.test(name);
    api[name] = (...a) => {
      if (ARRAYS[name]) a = ARRAYS[name](a);
      if (s.recording && compiled) {
        const deref = LIST_DEREF[name];
        if (deref) s.recording.push(...deref(a)); else s.recording.push([name, a]);
        if (s.recordMode !== COMPILE_AND_EXECUTE) return;
      }
      exec[name](...a);
    };
  }
  // GLSL's entry points: what they change is part of the state a draw is made with.
  for (const [name, fn] of Object.entries(glsl.api)) api[name] = (...a) => { gpuCache = null; return fn(...a); };
  // ...and the ARB programs' (glarb.js)
  for (const [name, fn] of Object.entries(arb.api)) api[name] = (...a) => { gpuCache = null; return fn(...a); };
  function copyFramebuffer(L, xo, yo, x, y, w, h) {
    const { data: fb, width: W, height: H } = readBuffer();
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const sx = x + i, sy = y + j, tx = xo + i, ty = yo + j;
      if (sx < 0 || sy < 0 || sx >= W || sy >= H || tx >= L.w || ty >= L.h) continue;
      L.data.set(fb.subarray((sy * W + sx) * 4, (sy * W + sx) * 4 + 4), (ty * L.w + tx) * 4);
    }
  }
  /** The window's depth buffer into a depth texture's level: on the WebGL path on the GPU, the texture its from then on. */
  function copyDepth(t, level, xo, yo, x, y, w, h) {
    if (s.readFbo) throw new Error("gl: a depth copy out of a framebuffer object");
    const L = t.levels[level], mode = t.depthMode ?? FMT.LUMINANCE;
    // what both buffers have: a source pixel outside the framebuffer is undefined, and is left as it was
    const cx = Math.max(0, -x, -xo), cy = Math.max(0, -y, -yo);
    xo += cx; yo += cy; x += cx; y += cy;
    w = Math.min(w - cx, s.width - x, L.w - xo); h = Math.min(h - cy, s.height - y, L.h - yo);
    if (w <= 0 || h <= 0) return;
    if (webgl) {
      const id = s.activeUnit ? s.units[s.activeUnit].bound : s.bound;
      if (!t.gpuOwned) { webgl.upload(id, t); t.dirty = false; t.gpuOwned = true; }
      webgl.copyDepth(id, level, xo, yo, x, y, w, h, DEPTH_TEXEL[mode]);
    } else {
      readBuffer();                                          // whatever is pending is drawn first
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) putDepth(L, (yo + j) * L.w + xo + i, s.depth[(y + j) * s.width + x + i], mode);
      t.dirty = true;
    }
    gpuCache = null;
  }
  /*
   * The state glGetIntegerv answers, as a list of integers, or null for a name it does not know. glGetFloatv,
   * glGetDoublev and glGetBooleanv answer from it too, for what they do not keep apart (GL 1.1, 6.1.2:
   * one state, read through any of the four).
   */
  function intState(p) {
    // The pixel store: the two alignments and the unpack row length and skips kept, the other modes 0.
    const store = p === 0x0cf5 ? [s.unpackAlign] : p === 0x0d05 ? [s.packAlign] : p === 0x0cf2 ? [s.unpackRowLength]
      : p === 0x0cf3 ? [s.unpackSkipRows] : p === 0x0cf4 ? [s.unpackSkipPixels] : (p >= 0x0cf0 && p <= 0x0cf4) || (p >= 0x0d00 && p <= 0x0d04) ? [0] : null;
    return store ? store : p === 0x80ab ? [s.sampleCoverage[1]] : p >= 0x0d58 && p <= 0x0d5b ? [s.win?.accum ? 16 : 0] : p === 0x0d57 ? [s.win?.alpha ? (s.win.stencil ? 8 : 0) : s.stencilBits] : p === 0x0d33 ? [16384] : p === 0x0ba2 ? s.viewport : p === 0x0d32 ? [6] : p === 0x84e2 ? [UNITS]
      : p === 0x84e0 ? [0x84c0 + s.activeUnit] : p === 0x84e1 ? [0x84c0 + s.clientUnit]
      // MAX_TEXTURE_COORDS and MAX_TEXTURE_IMAGE_UNITS (the program units), PROGRAM_ERROR_POSITION, MAX_CUBE_MAP_TEXTURE_SIZE
      : p === 0x8871 ? [PROGRAM_UNITS] : p === 0x8872 ? [PROGRAM_UNITS] : p === 0x864b ? [arb.errorPosition()] : p === 0x851c ? [16384]
      : p === 0x0b07 ? [s.raster.x, s.raster.y, s.raster.z * 2147483647, 1].map(Math.round) : p === 0x0b08 ? [s.raster.valid ? 1 : 0]
      // What Dear ImGui's OpenGL 2 backend saves before drawing and puts back after: TEXTURE_BINDING_2D (the
      // active unit's), POLYGON_MODE (front, back), SCISSOR_BOX, SHADE_MODEL.
      : p === 0x8069 ? [xunit() ? xunit().bound : s.bound] : p === 0x0b40 ? [...s.polyMode] : p === 0x0c10 ? [...s.scissor] : p === 0x0b54 ? [s.shade]
      // ...and what its OpenGL 3 backend saves: the blend factors and equations, the program, the buffer
      // and vertex array bindings (glarb.js), and the version it chooses its GLSL by.
      : p === 0x0be1 || p === 0x80c9 ? [s.blend[0]] : p === 0x0be0 || p === 0x80c8 ? [s.blend[1]] : p === 0x80cb ? [s.blend[2]] : p === 0x80ca ? [s.blend[3]]
      : p === 0x8009 ? [s.blendEq[0]] : p === 0x883d ? [s.blendEq[1]] : p === 0x8b8d ? [glsl.currentId()]
      // RED/GREEN/BLUE/ALPHA_BITS and DEPTH_BITS: the window glXChooseVisual answers -- 8-bit TrueColor with no
      // alpha (the WebGL canvas is opaque; an off-screen drawable has some), and the 24-bit depth a WebGL context has
      : p >= 0x0d52 && p <= 0x0d54 ? [8] : p === 0x0d55 ? [s.win?.alpha ? 8 : 0] : p === 0x0d56 ? [24]
      // The stencil state (GL 2.0, table 6.21): FUNC, VALUE_MASK, CLEAR_VALUE, FAIL, PASS_DEPTH_FAIL and _PASS, REF, WRITEMASK; then the back faces'
      : p === 0x0b92 ? [s.stencilFunc[0]] : p === 0x0b93 ? [s.stencilFunc[2] | 0] : p === 0x0b91 ? [s.clearStencil] : p >= 0x0b94 && p <= 0x0b96 ? [s.stencilOp[p - 0x0b94]]
      : p === 0x0b97 ? [stencilRef(s.stencilFunc)] : p === 0x0b98 ? [s.stencilWriteMask | 0]
      : p === 0x8800 ? [s.stencilFuncBack[0]] : p >= 0x8801 && p <= 0x8803 ? [s.stencilOpBack[p - 0x8801]] : p === 0x8ca3 ? [stencilRef(s.stencilFuncBack)]
      : p === 0x8ca4 ? [s.stencilFuncBack[2] | 0] : p === 0x8ca5 ? [s.stencilWriteMaskBack | 0]
      // MATRIX_MODE, LOGIC_OP_MODE, DEPTH_FUNC, ALPHA_TEST_FUNC, CULL_FACE_MODE and FRONT_FACE
      : p === 0x0b74 ? [s.depthFunc] : p === 0x0bc1 ? [s.alphaFunc] : p === 0x0b45 ? [s.cullFace] : p === 0x0b46 ? [s.frontFace]
      // LIST_INDEX and LIST_MODE: the list being compiled, 0 outside glNewList
      : p === 0x0b33 ? [s.recording ? s.recordingId : 0] : p === 0x0b30 ? [s.recording ? s.recordMode : 0]
      : p === 0x0ba0 ? [s.mode] : p === 0x0bf0 ? [s.logicOp] : p === 0x0c01 ? [s.drawBuffer] : p === 0x0c02 ? [s.readBuffer]
      // AUX_BUFFERS: the window has none; and a capability, asked as an integer, is whether it is on
      : p === 0x0c00 ? [0] : KNOWN_CAPS.has(p) || (p >= 0x4000 && p < 0x4008) || (p >= 0x3000 && p < 0x3006) ? [s.caps.has(p) ? 1 : 0]
      : p === 0x8894 ? [s.arrayBuffer] : p === 0x8895 ? [s.elementBuffer] : p === 0x88ef || p === 0x88ed ? [0] : p === 0x85b5 ? [arb.vertexArray()]
      // An RGBA window: no index bits, RGBA_MODE; the index state it keeps (CURRENT_INDEX, INDEX_CLEAR_VALUE
      // rounded), INDEX_WRITEMASK, EDGE_FLAG, each pixel map's size and MAX_PIXEL_MAP_TABLE
      : p === 0x0d51 || p === 0x0c30 ? [0] : p === 0x0c31 ? [1] : p === 0x0b01 ? [Math.round(s.index)] : p === 0x0c20 ? [Math.round(s.clearIndex)]
      // FOG_MODE, LIGHT_MODEL_TWO_SIDE and LOCAL_VIEWER
      : p === 0x0b65 ? [s.fog.mode] : p === 0x0b52 ? [s.twoSide ? 1 : 0] : p === 0x0b51 ? [s.localViewer ? 1 : 0]
      : p === 0x0c21 ? [s.indexMask | 0] : p === 0x0b43 ? [s.edgeFlag ? 1 : 0] : p >= 0x0cb0 && p <= 0x0cb9 ? [s.pixelMaps[p - 0x0cb0].length] : p === 0x0d34 ? [MAX_PIXEL_MAP]
      // ARB_ES2_compatibility's (OpenGL ES 2.0's) limits in vec4s: the browser's under WebGL, which compiles the
      // shaders; else Mesa 22's llvmpipe's (glsl.js has none). SHADER_COMPILER; no shader or program binary format.
      : p === 0x8dfb || p === 0x8dfd ? [webgl?.parameter(p) ?? 4096] : p === 0x8dfc ? [webgl?.parameter(p) ?? 32]
      : p === 0x8dfa ? [1] : p === 0x8df9 || p === 0x87fe ? [0] : p === 0x8df8 || p === 0x87ff ? []
      // OpenGL 2.0's: glarb.js's 16 generic attributes; the program units, one set both stages sample through
      // (glsl.js binds a vertex shader's samplers as a fragment shader's); a renderbuffer as large as a texture.
      : p === 0x8869 ? [16] : p === 0x8b4c || p === 0x8b4d ? [PROGRAM_UNITS] : p === 0x84e8 ? [16384]
      : null;
  }
  /*
   * The state that is a float, as glGetFloatv answers it (and glGetDoublev, widened): the widths and sizes
   * -- what Mesa 22's llvmpipe answers, asked in the oracle -- and the current ones, CURRENT_COLOR, CURRENT_NORMAL, CURRENT_TEXTURE_COORDS, SCISSOR_BOX,
   * ZOOM_X/Y, the pixel transfer scales and biases, the colour index state, the matrices (the active unit's for GL_TEXTURE).
   */
  const currentCoord = () => {
    if (s.activeUnit) return s.units[s.activeUnit].coord;
    const [x, y, z = 0, q = 1] = s.tex;                      // kept with q divided out
    return [x * q, y * q, z * q, q];
  };
  function floatState(p) {
    const T = s.pixelTransfer;
    const v = { 0x0b22: [1, 255], 0x0b23: [0.1], 0x846e: [1, 255], 0x0b12: [1, 255], 0x0b13: [0.1], 0x846d: [1, 255], 0x0b21: [s.lineWidth], 0x0b11: [s.pointSize],
      0x0b00: s.colour, 0x0b02: s.normal, 0x0c10: s.scissor, 0x0d16: [s.pixelZoom[0]], 0x0d17: [s.pixelZoom[1]],
      0x0d14: [T.scale[0]], 0x0d15: [T.bias[0]], 0x0d18: [T.scale[1]], 0x0d19: [T.bias[1]], 0x0d1a: [T.scale[2]], 0x0d1b: [T.bias[2]],
      0x0d1c: [T.scale[3]], 0x0d1d: [T.bias[3]], 0x0d1e: [T.depthScale], 0x0d1f: [T.depthBias], 0x0b01: [s.index], 0x0c20: [s.clearIndex],
      0x0c22: s.clear, 0x0b70: s.depthRange, 0x0b73: [s.clearDepth], 0x0bc2: [s.alphaRef],
      0x0b53: s.sceneAmbient, 0x8005: s.blendColour, 0x80aa: [s.sampleCoverage[0]], 0x0b66: s.fog.colour, 0x0b62: [s.fog.density], 0x0b63: [s.fog.start], 0x0b64: [s.fog.end] }[p];
    return v ?? (p === 0x0ba6 ? s.stacks[MODELVIEW].at(-1) : p === 0x0ba7 ? s.stacks[PROJECTION].at(-1) : p === 0x0ba8 ? stackOf(TEXTURE_MATRIX).at(-1) : p === 0x0b03 ? currentCoord() : null);
  }
  Object.assign(api, {
    /** The mode left answers what it wrote: the hits, the feedback values, -1 when the buffer overflowed. */
    glRenderMode: (mode) => {
      let result = 0;
      if (s.renderMode === SELECT) {
        const q = s.select;
        if (q.hit) hitRecord();
        result = q.count > q.size ? -1 : q.hits;
        q.count = 0; q.hits = 0; q.names = [];
      } else if (s.renderMode === FEEDBACK) {
        const q = s.feedback;
        result = q.count > q.size ? -1 : q.count;
        q.count = 0;
      }
      if (mode !== RENDER && mode !== SELECT && mode !== FEEDBACK) throw new Error(`gl: glRenderMode 0x${mode.toString(16)}`);
      s.renderMode = mode; gpuCache = null;
      return result;
    },
    glSelectBuffer: (size, buf) => { Object.assign(s.select, { buf, size, count: 0 }); },
    glFeedbackBuffer: (size, type, buf) => {
      if (!FB_TYPES[type]) throw new Error(`gl: glFeedbackBuffer type 0x${type.toString(16)}`);
      Object.assign(s.feedback, { buf, size, type, count: 0 });
    },
    glGenLists: (range) => { const first = s.nextList; s.nextList += range; return first; },
    glNewList: (n, mode) => { s.recording = []; s.recordMode = mode; s.recordingId = n; },
    glEndList: () => { forgetList(s.recordingId); s.lists.set(s.recordingId, listMeshes(s.recording)); s.recording = null; },
    glDeleteLists: (n, range) => { for (let k = 0; k < range; k++) { forgetList(n + k); s.lists.delete(n + k); } },
    // A name is a list once glEndList has stored it (GL 1.1: a name glGenLists returned is not yet one).
    glIsList: (n) => (s.lists.has(n >>> 0) ? 1 : 0),
    glGetString: (name) => {
      // GL_PROGRAM_ERROR_STRING_ARB changes with every program loaded: interned anew
      if (name === 0x8874) return G.string(arb.errorString());
      const text = { 0x1f00: 'PRISM', 0x1f01: 'PRISM software rasteriser', 0x1f02: version, 0x1f03: extensionString }[name];
      if (text === undefined) return 0;
      if (!strings().has(name)) strings().set(name, G.string(text));
      return strings().get(name);
    },
    glGetFloatv: (p, out) => {
      if (p === 0x0b07 || p === 0x0b04) { const r = s.raster; (p === 0x0b07 ? [r.x, r.y, r.z, 1] : r.colour).forEach((v, k) => G.setf32(out + 4 * k, v)); return; }
      if (p === 0x0b08) { G.setf32(out, s.raster.valid ? 1 : 0); return; }
      const v = floatState(p) ?? intState(p);
      if (!v) throw new Error(`gl: glGetFloatv 0x${p.toString(16)}`);
      v.forEach((x, k) => G.setf32(out + 4 * k, x));
    },
    // The same state as doubles: Mesa keeps it as floats and widens it.
    glGetDoublev: (p, out) => {
      if (p === 0x0b70) { s.depthRange.forEach((v, k) => G.setf64(out + 8 * k, v)); return; }   // DEPTH_RANGE
      const f = floatState(p), v = f ? f.map(Math.fround) : intState(p);
      if (!v) throw new Error(`gl: glGetDoublev 0x${p.toString(16)}`);
      v.forEach((x, k) => G.setf64(out + 8 * k, x));
    },
    // A 1D image's texels are a row of its one level: written as glTexSubImage2D writes a 2D one's.
    glTexSubImage1D: (target, level, x, w, format, type, ptr) => {
      if (target !== TEX1D) throw new Error(`gl: glTexSubImage1D target 0x${target.toString(16)}`);
      const t = targetTexture(TEX1D), L = t.levels[level];
      if (!L) throw new Error(`gl: glTexSubImage1D into level ${level}, which has no image`);
      L.data.set(toRGBA(format, w, 1, ptr, type), x * 4);
      written(t, level);
      t.dirty = true; t.gpuOwned = false; gpuCache = null;
    },
    glTexSubImage2D: (target, level, x, y, w, h, format, type, ptr) => {
      if (isCubeFace(target)) {
        const t = cubeTexture(), L = t.faces[target - CUBE_FACE0].levels[level], src = rgbaOf(format, w, h, ptr, type);
        for (let j = 0; j < h; j++) L.data.set(src.subarray(j * w * 4, (j + 1) * w * 4), ((y + j) * L.w + x) * 4);
        t.dirty = true; t.gpuOwned = false;
        return;
      }
      const t = texture(), L = t.levels[level];
      if (format === 0x1902 || L?.depth) throw new Error('gl: glTexSubImage2D of a depth texture');
      const src = rgbaOf(format, w, h, ptr, type);
      for (let j = 0; j < h; j++) L.data.set(src.subarray(j * w * 4, (j + 1) * w * 4), ((y + j) * L.w + x) * 4);
      if (webgl && t.gpuOwned) { webgl.texSubImage(s.activeUnit ? s.units[s.activeUnit].bound : s.bound, level, x, y, w, h, t.levels[level]?.float ? Float32Array.from(src, (b) => b / 255) : src); gpuCache = null; return; }
      // A dirty texture is uploaded where the draw state is worked out: so that state is worked out again.
      written(t, level);
      t.dirty = true; gpuCache = null;
    },
    /*
     * An ETC1, ETC2, EAC (etc.js) or PVRTC1 (pvrtc.js) image, its texels worked out from the blocks the program
     * gave and stored as GL_RGB8 or GL_RGBA8. Another compressed format is GL_INVALID_ENUM, a size that is not the
     * image's GL_INVALID_VALUE, as GL answers them.
     */
    glCompressedTexImage2D: (target, level, internal, w, h, border, size, ptr) => {
      const texels = compressed(internal, w, h, size, ptr);
      if (!(texels instanceof Uint8Array)) { s.error ||= texels; return; }
      const f = ETC_FORMATS[internal] ?? PVRTC_FORMATS[internal];
      exec.glTexImage2D(target, level, f.stored, w, h, border, f.alpha ? FMT.RGBA : FMT.RGB, 0x1401, texels);
    },
    glCompressedTexSubImage2D: (target, level, x, y, w, h, format, size, ptr) => {
      // A PVRTC texel depends on its neighbouring words: IMG_texture_compression_pvrtc takes only a whole level.
      if (PVRTC_FORMATS[format] && (x || y || w !== texture().levels[level]?.w || h !== texture().levels[level]?.h)) { s.error ||= 0x0502; return; }
      const texels = compressed(format, w, h, size, ptr);
      if (!(texels instanceof Uint8Array)) { s.error ||= texels; return; }
      api.glTexSubImage2D(target, level, x, y, w, h, FMT.RGBA, 0x1401, texels);
    },
    glTexSubImage3D: (target, level, x, y, z, w, h, d, format, type, ptr) => {
      const t = texture3D(), L = t.levels[level], src = toRGBA(format, w, h * d, ptr, type);
      if (!L) throw new Error(`gl: glTexSubImage3D into level ${level}, which has no image`);
      for (let k = 0; k < d; k++) for (let j = 0; j < h; j++) {
        L.data.set(src.subarray(((k * h + j) * w) * 4, ((k * h + j) * w + w) * 4), (((z + k) * L.h + y + j) * L.w + x) * 4);
      }
      written(t, level);
      t.dirty = true; gpuCache = null;
    },
    // The framebuffer copied into a texture, through the texture's own copy of its texels (what both
    // rasterisers upload from): read back after whatever is pending is drawn. A source pixel outside the
    // framebuffer is undefined (GL 1.1, 3.8.2); it is left as it was.
    glCopyTexSubImage2D: (target, level, xo, yo, x, y, w, h) => {
      const t = texture(), L = t.levels[level];
      if (!L) throw new Error(`gl: glCopyTexSubImage2D into level ${level}, which has no image`);
      /*
       * On the WebGL path the copy stays on the GPU even into a texture the program specified itself: Doom 3
       * makes its _currentRender a power-of-two glTexImage2D of zeros and copies the frame into it every frame
       * (idImage::CopyFramebuffer), and the read-back of the whole frame was a quarter of its time. Its own
       * texels go up first; from then on the texture is the GPU's, as glCopyTexImage2D leaves it.
       */
      if (L.depth) { copyDepth(t, level, xo, yo, x, y, w, h); return; }
      if (webgl && !L.float && !L.d) {
        const id = s.activeUnit ? s.units[s.activeUnit].bound : s.bound;
        if (!t.gpuOwned) { webgl.upload(id, t); t.dirty = false; t.gpuOwned = true; }
        webgl.copyTexSubImage(id, level, xo, yo, x, y, w, h, s.readFbo); gpuCache = null; return;
      }
      copyFramebuffer(L, xo, yo, x, y, w, h);
      written(t, level);
      t.dirty = true; gpuCache = null;
    },
    glCopyTexImage2D: (target, level, internal, x, y, w, h, border) => {
      const t = texture(), id = s.activeUnit ? s.units[s.activeUnit].bound : s.bound;
      if (isDepthFormat(internal)) {
        const old = t.levels[level];
        t.base = baseFormat(internal, t.depthMode);
        if (!old?.depth || old.w !== w || old.h !== h) { t.levels[level] = depthLevel(w, h, internal, t.depthMode ?? FMT.LUMINANCE); t.dirty = true; t.gpuOwned = false; }
        copyDepth(t, level, 0, 0, x, y, w, h);
        return;
      }
      internal = GENERIC_COMPRESSED[internal] ?? internal;
      /*
       * On the WebGL path the copy stays on the GPU, the texture GPU-owned from then on: Waillee (2017)
       * copies its 1280x720 frame and mipmaps it every frame, and reading each back to rebuild it here
       * stalled the page. This side keeps the level's size (its array reused), not its texels.
       */
      if (webgl && !floatFormat(internal)) {
        t.base = baseFormat(internal);
        const old = t.levels[level];
        if (t.dirty && !t.gpuOwned) webgl.upload(id, t);                     // the other levels first
        t.levels[level] = old && old.w === w && old.h === h && !old.float && !old.d ? old : { w, h, data: new Uint8Array(w * h * 4) };
        webgl.copyTexImage(id, level, x, y, w, h, s.readFbo);
        t.dirty = false; t.gpuOwned = true;
        if (level === t.baseLevel && t.generate) { gpuMipLevels(t); webgl.generateMipmap(id, t); }
        gpuCache = null;
        return;
      }
      const L = { w, h, data: new Uint8Array(w * h * 4) };
      t.base = baseFormat(internal);
      t.levels[level] = L;
      t.gpuOwned = false;
      copyFramebuffer(L, 0, 0, x, y, w, h);
      written(t, level);
      t.dirty = true; gpuCache = null;
    },
    glReadPixels: (x, y, w, h, format, type, out) => {
      // The depth buffer, as floats in [0, 1]: Cube reads the one under its crosshair every frame.
      if (format === 0x1902 && type === 0x1406) {
        readBuffer();                                        // whatever is pending is drawn first
        const d = webgl ? webgl.readDepth(x, y, w, h) : null;
        const line = new Uint8Array(4 * w), v = new DataView(line.buffer);
        for (let j = 0; j < h; j++) {
          for (let i = 0; i < w; i++) v.setFloat32(4 * i, d ? d[j * w + i] : s.depth[(y + j) * s.width + x + i], true);
          G.copyOut(out + 4 * j * w, line);
        }
        return;
      }
      const { data: fb, width: W } = readBuffer(), n = format === FMT.RGBA ? 4 : format === FMT.RGB ? 3 : 0;
      if (!n || type !== 0x1401) throw new Error('gl: glReadPixels wants GL_RGB or GL_RGBA, GL_UNSIGNED_BYTE');
      const line = new Uint8Array(w * n);
      for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) for (let o = ((y + j) * W + x + i) * 4, d = i * n, k = 0; k < n; k++) line[d + k] = fb[o + k];
        G.copyOut(out + j * w * n, line);
      }
    },
    glDeleteTextures: (n, ids) => { for (let k = 0; k < n; k++) { const id = G.get32(ids + 4 * k); if (id) { s.textures.delete(id); s.genTextures.delete(id); if (s.bound === id) s.bound = 0; if (s.bound3D === id) s.bound3D = 0; for (const u of s.units) if (u?.bound === id) u.bound = 0; } } },
    // The one error kept is the one a refused call reports and GL ignores (a pixel map's size); anything else is thrown.
    glGetError: () => { const e = s.error ?? 0; s.error = 0; return e; },
    glGetBooleanv: (p, out) => {
      const v = p === 0x0c32 ? [1] : p === 0x0b72 ? [+s.depthMask] : s.caps.has(p) ? [1] : intState(p) ?? floatState(p);   // DOUBLEBUFFER, DEPTH_WRITEMASK, a capability
      if (v === null) throw new Error(`gl: glGetBooleanv 0x${p.toString(16)}`);
      v.forEach((x, k) => { G.set8(out + k, x ? 1 : 0); });
    },
    glGetTexLevelParameteriv: (target, level, p, out) => {
      const L = target === 0x8064 ? s.proxy2D[level] : targetTexture(target)?.levels[level];
      // GL_TEXTURE_INTERNAL_FORMAT (GL_TEXTURE_COMPONENTS) as the program gave it, as Mesa answers.
      const v = p === 0x1000 ? (L?.w ?? 0) : p === 0x1001 ? (L?.h ?? 0) : p === 0x1003 ? (L?.internal ?? 1) : p === 0x86a1 ? 0 : p === 0x884a ? (L?.depth ? 24 : 0) : null;   // TEXTURE_COMPRESSED: nothing is; TEXTURE_DEPTH_SIZE
      if (v === null) throw new Error(`gl: glGetTexLevelParameteriv 0x${p.toString(16)}`);
      G.set32(out, v);
    },
    // the same answers, as floats (GL 1.1 has both)
    glGetTexLevelParameterfv: (target, level, p, out) => {
      exec.glGetTexLevelParameteriv(target, level, p, out);
      G.setf32(out, G.gets32(out));
    },
    /*
     * The integer state Quake III asks for. MAX_TEXTURE_SIZE: this layer has no limit of its own and
     * answers what Mesa 22's llvmpipe answers, 16384, so the program and its reference size images
     * alike. Any other name is refused, naming itself.
     */
    glGetIntegerv: (p, out) => {
      // A float state as integers (6.1.2): a colour by FLOAT_TO_INT, any other rounded.
      const vals = intState(p) ?? floatState(p)?.map(COLOUR_STATE.has(p) ? floatToInt : Math.round);
      /*
       * GL_MAJOR_VERSION, GL_MINOR_VERSION and GL_NUM_EXTENSIONS are OpenGL 3.0's: answered when the
       * version this layer reports is 3.0 or later; before, a GL 2 driver's GL_INVALID_ENUM, the value
       * left as it was (Dear ImGui's loader then reads glGetString(GL_VERSION)).
       */
      if (p === 0x821b || p === 0x821c || p === 0x821d) {
        const [major, minor] = (/^(\d+)\.(\d+)/.exec(version) ?? [0, '1', '1']).slice(1).map(Number);
        if (major >= 3) G.set32(out, p === 0x821b ? major : p === 0x821c ? minor : 0);
        return;
      }
      if (!vals) throw new Error(`gl: glGetIntegerv 0x${p.toString(16)}`);
      vals.forEach((v, k) => G.set32(out + 4 * k, v));
    },
    // glDrawElements: the enabled arrays, element by element, as if each index were glArrayElement.
    // The arrays' elements first..first+count-1, between a Begin and an End of the mode.
    // Inside a list being compiled, recorded as what they draw (LIST_DEREF): these two are api's own,
    // outside the wrapper that records exec's calls.
    glDrawArrays: (mode, first, count) => {
      if (count < 0) { s.error ||= 0x0501; return; }
      if (mode > 0xe) { s.error ||= 0x0500; return; }           // past GL_PATCHES: no primitive            // GL_INVALID_VALUE, nothing drawn
      if (s.recording) { s.recording.push(...LIST_DEREF.glDrawArrays([mode, first, count])); if (s.recordMode !== COMPILE_AND_EXECUTE) return; }
      const indexAt = (i) => first + i;
      indexAt.first = first;
      if (glsl.current()?.generic) { arb.drawGeneric(glsl.current(), mode, count, indexAt); return; }
      if (arb.active()) { arb.draw(mode, count, indexAt); return; }
      if (gpuArrays(mode, count, indexAt)) return;
      exec.glBegin(mode);
      for (let i = 0; i < count; i++) exec.glArrayElement(first + i);
      s.fromArrays = true; exec.glEnd(); s.fromArrays = false;
    },
    glDrawElements: (mode, count, type, ptr) => {
      if (count < 0) { s.error ||= 0x0501; return; }
      if (mode > 0xe) { s.error ||= 0x0500; return; }
      if (s.recording) { s.recording.push(...LIST_DEREF.glDrawElements([mode, count, type, ptr])); if (s.recordMode !== COMPILE_AND_EXECUTE) return; }
      if (s.elementBuffer) ptr += s.buffers.get(s.elementBuffer).at;
      const size = type === 0x1405 ? 4 : type === 0x1403 ? 2 : type === 0x1401 ? 1 : 0;
      if (!size) throw new Error(`gl: glDrawElements index type 0x${type.toString(16)}`);
      const indexAt = indexReader(ptr, size, count);
      indexAt.raw = { ptr, size };
      if (glsl.current()?.generic) { arb.drawGeneric(glsl.current(), mode, count, indexAt); return; }
      if (arb.active()) { arb.draw(mode, count, indexAt); return; }
      if (gpuArrays(mode, count, indexAt)) return;
      exec.glBegin(mode);
      /*
       * One index is one vertex: within a call the arrays cannot change, so an index met again reuses
       * the vertex already transformed and lit (the front end never alters a vertex once made). Quake
       * III's triangle lists name most vertices several times.
       */
      // Reused across calls and stamped with a generation, so a call allocates nothing.
      const gen = ++drawGen;
      for (let i = 0; i < count; i++) {
        const ix = indexAt(i);
        if (drawStamp[ix] === gen) { s.verts.push(drawSeen[ix]); continue; }
        const before = s.verts.length;
        exec.glArrayElement(ix);
        if (s.verts.length > before) { drawStamp[ix] = gen; drawSeen[ix] = s.verts.at(-1); }   // no vertex array, no vertex
      }
      const outer = s.indexed; s.fromArrays = s.indexed = true; exec.glEnd(); s.fromArrays = false; s.indexed = outer;
    },
    glIsTexture: (id) => (id && s.textures.has(id) ? 1 : 0),
    // A client array is a client state, not a capability: GL_TEXTURE_COORD_ARRAY answers for the client unit.
    glIsEnabled: (cap) => (ARRAY[cap] ? ((ARRAY[cap] === 'tex' ? clientTex() : s.arrays[ARRAY[cap]]).on ? 1 : 0) : (s.activeUnit && UNIT_CAPS.has(cap) ? s.units[s.activeUnit].caps : s.caps).has(cap) ? 1 : 0),
    glGenBuffersARB: (n, out) => {
      for (let k = 0; k < n; k++) {
        while (s.buffers.has(s.nextBuffer)) s.nextBuffer++;
        s.buffers.set(s.nextBuffer, newBuffer());
        G.set32(out + 4 * k, s.nextBuffer++);
      }
    },
    glBindBufferARB: (target, id) => {
      if (id && !s.buffers.has(id)) s.buffers.set(id, newBuffer());
      if (target === 0x8892) s.arrayBuffer = id; else if (target === 0x8893) s.elementBuffer = id;
      else if ((target === 0x88eb || target === 0x88ec) && !id) return;   // PIXEL_PACK/UNPACK_BUFFER: none, as here
      else throw new Error(`gl: buffer target 0x${target.toString(16)}`);
    },
    // New storage, filled from `data` or left zero.
    glBufferDataARB: (target, size, data, usage) => {
      const id = target === 0x8892 ? s.arrayBuffer : s.elementBuffer, b = s.buffers.get(id);
      if (!b) throw new Error('gl: glBufferData with no buffer bound');
      b.usage = usage;
      b.bytes = data && size ? G.copyIn(data, size) : new Uint8Array(size);
      b.view = new DataView(b.bytes.buffer, b.bytes.byteOffset, size);
      b.gen++;
    },
    // BUFFER_SIZE and BUFFER_USAGE (ES 2.0, 6.1.8): with no buffer bound, INVALID_OPERATION.
    glGetBufferParameterivARB: (target, pname, out) => {
      const b = s.buffers.get(target === 0x8892 ? s.arrayBuffer : target === 0x8893 ? s.elementBuffer : 0);
      if (target !== 0x8892 && target !== 0x8893) { s.error ||= 0x0500; return; }
      if (!b) { s.error ||= 0x0502; return; }
      if (pname === 0x8764) G.set32(out, b.bytes.length); else if (pname === 0x8765) G.set32(out, b.usage); else s.error ||= 0x0500;
    },
    glBufferSubDataARB: (target, offset, size, data) => {
      const b = s.buffers.get(target === 0x8892 ? s.arrayBuffer : s.elementBuffer);
      if (!b || offset + size > b.bytes.length) throw new Error('gl: glBufferSubData outside the buffer');
      if (size) b.bytes.set(G.view(data, size) ?? G.copyIn(data, size), offset);
      if (offset < b.lo) b.lo = offset;
      if (offset + size > b.hi) b.hi = offset + size;
    },
    glDeleteBuffersARB: (n, ids) => {
      for (let k = 0; k < n; k++) {
        const id = G.get32(ids + 4 * k), b = s.buffers.get(id);
        if (!b) continue;
        dropBuffer(b);
        s.buffers.delete(id);
        webgl?.dropBuffer(id);
        if (s.arrayBuffer === id) s.arrayBuffer = 0;
        if (s.elementBuffer === id) s.elementBuffer = 0;
      }
    },
    glIsBufferARB: (id) => (id && s.buffers.has(id) ? 1 : 0),
    // Names no texture uses and none handed out before; they become textures when first bound (GL 1.1, 3.8.8).
    glGenTextures: (n, out) => {
      for (let k = 0; k < n; k++) {
        while (s.textures.has(s.nextTexture) || s.genTextures.has(s.nextTexture)) s.nextTexture++;
        s.genTextures.add(s.nextTexture);
        G.set32(out + 4 * k, s.nextTexture);
      }
    },
    glPolygonMode: (face, mode) => {
      if (face !== BACK) s.polyMode[0] = mode;
      if (face !== FRONT) s.polyMode[1] = mode;
    },
    /*
     * ONE colour buffer stands for both: the back buffer a double-buffered window draws, and the front one
     * it shows. What a draw buffer changes is WHEN the picture is seen: drawn to the front, it is seen at
     * glFlush/glFinish rather than at the next swap -- Blender 2.49 draws its menus and button highlights
     * there, and with no swap to follow, nothing it drew showed (onFrontFlush, the window system's).
     */
    glHint: () => {},
    glDrawBuffer: (m) => { s.drawBuffer = m; },
    glReadBuffer: (m) => { s.readBuffer = m; },
    ...fboApi,
    glFinish: () => { if (FRONT_BUFFERS.has(s.drawBuffer)) gl.onFrontFlush?.(); },
    glFlush: () => { if (FRONT_BUFFERS.has(s.drawBuffer)) gl.onFrontFlush?.(); },
  });
  // OpenGL 1.5's names for ARB_vertex_buffer_object's entry points, as a 1.5 driver exports both
  for (const n of ['GenBuffers', 'BindBuffer', 'BufferData', 'BufferSubData', 'DeleteBuffers', 'IsBuffer', 'GetBufferParameteriv']) api[`gl${n}`] ??= api[`gl${n}ARB`];
  /*
   * libGL's own: the context current on this thread, whichever window system made it (glXMakeCurrent,
   * or SDL_SetVideoMode with SDL_OPENGL) -- both size the framebuffer through resize(). PLIB's ssg asks
   * before it touches GL (glIsValidContext).
   */
  api.glXGetCurrentContext = () => (s.win ? 1 : 0);
  /*
   * GL 1.1's remaining queries (6.1.3-6.1.12), each over the state as this file keeps it. A float state read
   * as integers converts as 6.1.2 and Mesa's macros say: a colour component by FLOAT_TO_INT (2^31 - 1 times
   * it, truncated), anything else truncated -- glGetMaterialiv's shininess and the maps' values rounded.
   * Every *fv/*iv/*dv form is one answer written three ways.
   */
  const writeAs = (kind, out, vals) => vals.forEach((v, k) => (kind === 'f' ? G.setf32(out + 4 * k, v)
    : kind === 'd' ? G.setf64(out + 8 * k, Math.fround(v)) : G.set32(out + 4 * k, v | 0)));
  const colourOrNot = (kind, out, vals, colour, round = Math.trunc) => writeAs(kind, out, kind !== 'i' ? vals : vals.map(colour ? floatToInt : round));
  const lightState = (li, p) => {
    const L = s.lights[li - CAP.LIGHT0];
    if (!L) throw new Error(`gl: light 0x${li.toString(16)}`);
    return { 0x1200: L.ambient, 0x1201: L.diffuse, 0x1202: L.specular, 0x1203: L.position, 0x1204: L.spotDirection, 0x1205: [L.spotExponent],
      0x1206: [L.spotCutoff], 0x1207: [L.attenuation?.[0] ?? 1], 0x1208: [L.attenuation?.[1] ?? 0], 0x1209: [L.attenuation?.[2] ?? 0] }[p];
  };
  const materialState = (face, p) => {
    const m = face === BACK ? s.backMaterial : s.material;
    // COLOR_INDEXES (0x1603): an RGBA window never sets them; their initial (0, 1, 1)
    return { 0x1200: m.ambient, 0x1201: m.diffuse, 0x1202: m.specular, 0x1600: m.emission, 0x1601: [m.shininess], 0x1603: [0, 1, 1] }[p];
  };
  const texGenState = (coord, p) => {
    const g = (xunit()?.texGen ?? s.texGen)[coord - 0x2000];
    if (!g) throw new Error(`gl: glGetTexGen coordinate 0x${coord.toString(16)}`);
    return { 0x2500: [g.mode], 0x2501: g.object, 0x2502: g.eye }[p];
  };
  const texParamState = (target, p) => {
    const t = targetTexture(target);
    if (!t) throw new Error(`gl: glGetTexParameter target 0x${target.toString(16)}`);
    // PRIORITY and RESIDENT: every texture is as resident as another; the LODs and levels at their GL 1.2 defaults
    return { [TEX.MIN]: [t.min], [TEX.MAG]: [t.mag], [TEX.WRAP_S]: [t.wrapS], [TEX.WRAP_T]: [t.wrapT], [WRAP_R]: [t.wrapR], 0x1004: t.border ?? [0, 0, 0, 0],
      0x8066: [1], 0x8067: [1], [GENERATE_MIPMAP]: [t.generate ? 1 : 0], 0x813a: [-1000], 0x813b: [1000], 0x813c: [t.baseLevel], 0x813d: [t.maxLevel],
      0x884b: [t.depthMode ?? FMT.LUMINANCE], 0x884c: [t.compareMode ?? 0], 0x884d: [t.compareFunc ?? 0x0203] }[p];
  };
  const texEnvState = (target, p) => {
    if (target === 0x8861 && p === 0x8862) return [s.coordReplace ? 1 : 0];
    if (target !== 0x2300) throw new Error(`gl: glGetTexEnv target 0x${target.toString(16)}`);
    const u = xunit(), c = u ? u.combine : s.combine;
    if (p === TEX.ENV_MODE) return [(u ? u.envMode : s.envMode) ?? TEX.MODULATE];
    return { 0x2201: c.colour, 0x8571: [c.rgb], 0x8572: [c.alpha], 0x8573: [c.scaleRGB], 0x0d1c: [c.scaleA],
      0x8580: [c.srcRGB[0]], 0x8581: [c.srcRGB[1]], 0x8582: [c.srcRGB[2]], 0x8588: [c.srcA[0]], 0x8589: [c.srcA[1]], 0x858a: [c.srcA[2]],
      0x8590: [c.opRGB[0]], 0x8591: [c.opRGB[1]], 0x8592: [c.opRGB[2]], 0x8598: [c.opA[0]], 0x8599: [c.opA[1]], 0x859a: [c.opA[2]] }[p];
  };
  // A map's ORDER, DOMAIN or COEFF (5.1, 6.1.8); an undefined map answers its initial one.
  const mapState = (target, q) => {
    const two = target >= 0x0db0, k = target - (two ? 0x0db0 : 0x0d90);
    if (k < 0 || k > 8) throw new Error(`gl: glGetMap target 0x${target.toString(16)}`);
    const m = s.maps.get(target) ?? { u1: 0, u2: 1, uorder: 1, v1: 0, v2: 1, vorder: 1, points: [MAP_DEFAULT[k]] };
    return { 0x0a00: m.points.flat(), 0x0a01: two ? [m.uorder, m.vorder] : [m.uorder], 0x0a02: two ? [m.u1, m.u2, m.v1, m.v2] : [m.u1, m.u2] }[q];
  };
  const refuse = (fn, ...a) => { throw new Error(`gl: ${fn} ${a.map((x) => `0x${(x >>> 0).toString(16)}`).join(' ')}`); };
  const get = (fn, state, write) => (...a) => {
    const out = a.pop(), v = state(...a);
    if (!v) refuse(fn, ...a);
    write(out, v, ...a);
  };
  for (const kind of ['f', 'i', 'd']) {
    if (kind !== 'd') {
      api[`glGetLight${kind}v`] = get(`glGetLight${kind}v`, lightState, (out, v, _l, p) => colourOrNot(kind, out, v, LIGHT_COLOUR.has(p)));
      api[`glGetMaterial${kind}v`] = get(`glGetMaterial${kind}v`, materialState, (out, v, _f, p) => colourOrNot(kind, out, v, p !== 0x1601 && p !== 0x1603, Math.round));
      api[`glGetTexParameter${kind}v`] = get(`glGetTexParameter${kind}v`, texParamState, (out, v, _t, p) => colourOrNot(kind, out, p === 0x8066 && kind === 'i' ? [1] : v, p === 0x1004 || p === 0x8066));
      api[`glGetTexEnv${kind}v`] = get(`glGetTexEnv${kind}v`, texEnvState, (out, v, _t, p) => colourOrNot(kind, out, v, p === 0x2201));
    }
    api[`glGetTexGen${kind}v`] = get(`glGetTexGen${kind}v`, texGenState, (out, v) => colourOrNot(kind, out, v, false));
    api[`glGetMap${kind}v`] = get(`glGetMap${kind}v`, mapState, (out, v, _t, q) => colourOrNot(kind, out, v, false, q === 0x0a01 ? Math.trunc : Math.round));
  }
  Object.assign(api, {
    // The plane in eye coordinates, as glClipPlane keeps it (6.1.3); one never set is (0, 0, 0, 0).
    glGetClipPlane: (plane, out) => {
      const i = plane - CAP.CLIP_PLANE0;
      if (i < 0 || i > 5) refuse('glGetClipPlane', plane);
      (s.clipPlanes[i] ?? [0, 0, 0, 0]).forEach((v, k) => G.setf64(out + 8 * k, Math.fround(v)));
    },
    // The 32 rows of the stipple, packed as glReadPixels packs a bitmap: a row of 4 bytes, padded to GL_PACK_ALIGNMENT.
    glGetPolygonStipple: (out) => {
      const row = Math.ceil(4 / s.packAlign) * s.packAlign;
      s.polyStipple.forEach((r, j) => { for (let b = 0; b < 4; b++) G.set8(out + j * row + b, (r >>> (24 - 8 * b)) & 255); });
    },
    glGetPixelMapfv: (map, out) => {
      const v = s.pixelMaps[map - 0x0c70];
      if (!v) refuse('glGetPixelMapfv', map);
      v.forEach((x, k) => G.setf32(out + 4 * k, x));
    },
    // An index map's values as integers; a colour map's scaled from [0, 1] as Mesa answers: to 32 bits truncated, to 16 rounded.
    glGetPixelMapuiv: (map, out) => {
      const v = s.pixelMaps[map - 0x0c70];
      if (!v) refuse('glGetPixelMapuiv', map);
      v.forEach((x, k) => G.set32(out + 4 * k, map <= 0x0c71 ? x >>> 0 : Math.trunc(x * 4294967295) >>> 0));
    },
    glGetPixelMapusv: (map, out) => {
      const v = s.pixelMaps[map - 0x0c70];
      if (!v) refuse('glGetPixelMapusv', map);
      v.forEach((x, k) => G.set16(out + 2 * k, map <= 0x0c71 ? x & 0xffff : Math.round(x * 65535)));
    },
    /*
     * A level's image (6.1.4): the texture's components put into R, G, B and A by its base format as table
     * 6.1 says (luminance and intensity into R; what the format lacks 0, alpha 1), then packed as
     * glReadPixels packs them -- LUMINANCE the clamped sum of R, G and B -- rows padded to GL_PACK_ALIGNMENT.
     */
    glGetTexImage: (target, level, format, type, out) => {
      const t = isCubeFace(target) ? cubeTexture()?.faces[target - CUBE_FACE0] : targetTexture(target), L = t?.levels[level];
      if (!L) return;
      const tex = isCubeFace(target) ? cubeTexture() : t;
      // A texture the GPU owns (glCopyTexImage2D, a framebuffer object's): its texels are there, not in L.data.
      const there = webgl && tex.gpuOwned;
      if (there && (isCubeFace(target) || L.d || L.float)) throw new Error('gl: glGetTexImage of a cube map, 3D or float texture whose texels are on the GPU');
      const data = there ? webgl.readTexture(s.activeUnit ? s.units[s.activeUnit].bound : s.bound, level, L.w, L.h ?? 1) : L.data;
      const order = { [FMT.RGBA]: [0, 1, 2, 3], [FMT.RGB]: [0, 1, 2], 0x80e1: [2, 1, 0, 3], 0x80e0: [2, 1, 0], 0x1903: [0], 0x1904: [1], 0x1905: [2],
        [FMT.ALPHA]: [3], [FMT.LUMINANCE]: ['L'], [FMT.LUMINANCE_ALPHA]: ['L', 3] }[format];
      if (!order) refuse('glGetTexImage format', format);
      if (type !== 0x1401 && type !== 0x1406) refuse('glGetTexImage type', type);
      const base = tex.base, size = type === 0x1406 ? 4 : 1, w = L.w, h = (L.h ?? 1) * (L.d ?? 1);
      const has = { L: [1, 0, 0, 0], LA: [1, 0, 0, 1], I: [1, 0, 0, 0], A: [0, 0, 0, 1], RGB: [1, 1, 1, 0], RGBA: [1, 1, 1, 1] }[base];
      const row = Math.ceil(w * order.length * size / s.packAlign) * s.packAlign;
      const line = new Uint8Array(w * order.length * size), lv = new DataView(line.buffer);
      for (let j = 0; j < h; j++) { for (let i = 0; i < w; i++) {
        const o = (j * w + i) * 4, c = [0, 1, 2, 3].map((k) => (has[k] ? data[o + k] : k === 3 ? 255 : 0));
        order.forEach((k, n) => {
          const v = k === 'L' ? Math.min(255, c[0] + c[1] + c[2]) : c[k], at = (i * order.length + n) * size;
          if (size === 4) lv.setFloat32(at, v / 255, true); else line[at] = v;
        });
      } G.copyOut(out + j * row, line); }
    },
    // Every texture is resident (3.8.7): GL_TRUE, and the residences left as they were.
    glAreTexturesResident: () => 1,
    glPixelStoref: (p, v) => api.glPixelStorei(p, Math.round(v)),
  });
  // A packed texel type with a format it does not pack (OpenGL 1.2, ES 2.0: GL_INVALID_OPERATION), and nothing done.
  for (const n of ['glTexImage2D', 'glTexSubImage2D']) {
    const f = api[n];
    api[n] = (...a) => { const p = PACKED[a[7]]; if (p && a[6] !== p.format) { s.error ||= 0x0502; return undefined; } return f(...a); };
  }
  Object.assign(M.rt, api);

  const gl = {
    state: s, resize, bindDrawable, createDrawable, createContext, useContext, makeCurrent, deleteContext,
    /** The current context. */
    get context() { return context; },
    /** A drawable gone (its window destroyed): its framebuffer is let go; the bound one stays until another is bound. */
    dropDrawable(key) {
      const win = drawables.get(key);
      drawables.delete(key);
      if (win !== s.win) letGo(win);
    },
    /** The drawable bound now (bindDrawable's key), or null. */
    get drawable() { return boundDrawable; },
    /** The picture, top row first, RGBA -- GL's framebuffer is bottom row first. */
    readPixels() {
      const { width: W, height: H } = s.win, src = webgl ? webgl.read(0, W, H) : s.win.color, out = new Uint8Array(W * H * 4);
      for (let y = 0; y < H; y++) out.set(src.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
      return out;
    },
    onFrame,
    /** The window system's: called when the program flushes what it drew to the FRONT buffer (glFlush, glFinish). */
    onFrontFlush: null,
    get backend() { return webgl ? 'webgl' : 'soft'; },
    /** The WebGL frame as an ImageBitmap (makeWebGL's present); null on the software rasteriser. */
    present() { recoverIfLost(); return webgl ? webgl.present() : null; },
    /** For a test of the recovery: lose the context now (the next frame rebuilds it). */
    loseContext() { webgl?.lose(); },
    /** Stencil bits for the next resize: the window system's visual (glut.js on GLUT_STENCIL). */
    set stencilBits(n) { s.stencilBits = n; },
    set accumBits(n) { s.accumBits = n; },
    /** What glGetError answers next, unless an error is already waiting: for a layer over this GL (gles.js) that refuses more. */
    setError(e) { s.error ||= e; },
    /** What glGetString(GL_EXTENSIONS) answers (glutExtensionSupported reads it). */
    get extensions() { return extensionString; },
  };
  M.gl = gl;
  return gl;
}

/*
 * THE GPU PATH. Everything up to rasterisation stays in JavaScript -- transformation, lighting,
 * clipping, culling, the provoking vertex -- because that is the part the gates hold to Mesa;
 * WebGL2 is handed the result as triangles and lines in CLIP space with their colours, texture
 * coordinates and eye distance (a flat triangle carries its provoking colour on all three vertices),
 * and does what a GPU is for: rasterise, sample, test, blend. One shader pair implements the fixed
 * fragment pipeline in the specification's order; the state it needs travels with each batch, and a
 * batch is flushed whenever that state changes, on a clear or viewport change, and on read-back.
 */
function makeWebGL(win) {
  let w = win.width, h = win.height;            // the bound drawable's
  const canvas = new OffscreenCanvas(w, h);
  // No alpha: the canvas is what present() hands the page, and a GL window is opaque -- with one, the
  // alpha the program's fragments left (gears' lit faces are below 1) showed the page through them.
  const g = canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, alpha: false, preserveDrawingBuffer: true });
  if (!g) throw new Error('gl: this browser has no WebGL2 for an OffscreenCanvas');
  // Float textures as render targets, and linear filtering of 32-bit ones (see floatFormat).
  g.getExtension('EXT_color_buffer_float'); g.getExtension('OES_texture_float_linear');
  // The GPU can take the context away (a driver reset, memory pressure): noticed here, rebuilt by
  // installGL at the next frame. preventDefault is what lets a context be restored at all.
  let lost = false;
  canvas.addEventListener?.('webglcontextlost', (e) => { e.preventDefault(); lost = true; });   // ?. for gate-webgl-stream's stand-in
  /*
   * The program draws into a framebuffer of its own, not the canvas's: WebGL2 cannot read a depth
   * buffer back, and Cube reads the one under its crosshair every frame. So the depth (and stencil)
   * is a texture, which readDepth() samples. Nothing shows the canvas itself -- every host takes the
   * frame through read() -- so this costs the picture nothing.
   */
  const makeTarget = (win) => {
    const { width, height } = win, fb = g.createFramebuffer();
    g.bindFramebuffer(g.FRAMEBUFFER, fb);
    const colour = g.createRenderbuffer();
    g.bindRenderbuffer(g.RENDERBUFFER, colour);
    g.renderbufferStorage(g.RENDERBUFFER, g.RGBA8, width, height);
    g.framebufferRenderbuffer(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.RENDERBUFFER, colour);
    const depth = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, depth);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
    if (win.stencil) {
      g.texImage2D(g.TEXTURE_2D, 0, g.DEPTH24_STENCIL8, width, height, 0, g.DEPTH_STENCIL, g.UNSIGNED_INT_24_8, null);
      g.framebufferTexture2D(g.FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.TEXTURE_2D, depth, 0);
    } else {
      g.texImage2D(g.TEXTURE_2D, 0, g.DEPTH_COMPONENT24, width, height, 0, g.DEPTH_COMPONENT, g.UNSIGNED_INT, null);
      g.framebufferTexture2D(g.FRAMEBUFFER, g.DEPTH_ATTACHMENT, g.TEXTURE_2D, depth, 0);
    }
    g.bindTexture(g.TEXTURE_2D, null);
    return { fb, colour, depth };
  };
  const targets = new Map([[win, makeTarget(win)]]);   // drawable (installGL's newBuffers) -> its framebuffer here
  let { fb: target, depth: depthTex } = targets.get(win);
  const shader = (type, src) => {
    const sh = g.createShader(type);
    g.shaderSource(sh, src); g.compileShader(sh);
    if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) throw new Error(`gl: shader: ${g.getShaderInfoLog(sh)}`);
    return sh;
  };
  let FS_FIXED = '', FS_MULTI = '';
  const prog = g.createProgram();
  g.attachShader(prog, shader(g.VERTEX_SHADER, `#version 300 es
in vec4 pos; in vec4 col; in vec2 tc; in float ez;
out vec4 v; out vec2 uv; out float eyeZ;
uniform int zFlip;     // 1 while glDepthRange is reversed (near > far); see apply()
void main() { gl_Position = vec4(pos.xy, zFlip == 1 ? -pos.z : pos.z, pos.w); v = col; uv = tc; eyeZ = ez; }`));
  g.attachShader(prog, shader(g.FRAGMENT_SHADER, FS_FIXED = `#version 300 es
precision highp float;
in vec4 v; in vec2 uv; in float eyeZ; out vec4 o;
uniform int stipOn; uniform highp uint stip[32];
uniform sampler2D tex;
uniform int textured, base, env, alphaFn, fogMode;   // base: 0 RGB 1 RGBA 2 L 3 LA 4 A 5 I; env: 0 MODULATE 1 REPLACE 2 DECAL
uniform float alphaRef, fogDensity, fogStart, fogEnd;
uniform vec4 fogColour;
bool cmp(int f, float a, float b) {
  if (f == 0) return false; if (f == 1) return a < b; if (f == 2) return a == b; if (f == 3) return a <= b;
  if (f == 4) return a > b; if (f == 5) return a != b; if (f == 6) return a >= b; return true;
}
void main() {
  if (stipOn == 1 && ((stip[int(gl_FragCoord.y) & 31] >> uint(31 - (int(gl_FragCoord.x) & 31))) & 1u) == 0u) discard;
  vec4 c = v;
  if (textured == 1) {
    vec4 t = texture(tex, uv);
    if (base == 5) t = vec4(t.r); else if (base == 2) t = vec4(t.rrr, 1.0); else if (base == 3) t = vec4(t.rrr, t.a);
    bool hasA = base == 1 || base == 3 || base == 4 || base == 5;
    if (env == 1) { c = base == 4 ? vec4(c.rgb, t.a) : vec4(t.rgb, hasA ? t.a : c.a); }
    else if (env == 2) { c = base == 0 ? vec4(t.rgb, c.a) : vec4(mix(c.rgb, t.rgb, t.a), c.a); }
    else { c = base == 4 ? vec4(c.rgb, c.a * t.a) : vec4(c.rgb * t.rgb, hasA ? c.a * t.a : c.a); }
  }
  if (fogMode != 0) {
    float f = fogMode == 1 ? (fogEnd - eyeZ) / (fogEnd - fogStart) : fogMode == 2 ? exp(-fogDensity * eyeZ) : exp(-pow(fogDensity * eyeZ, 2.0));
    f = clamp(f, 0.0, 1.0);
    c = vec4(mix(fogColour.rgb, c.rgb, f), c.a);
  }
  if (alphaFn >= 0 && !cmp(alphaFn, c.a, alphaRef)) discard;
  o = c;
}`));
  ['pos', 'col', 'tc', 'ez'].forEach((n, i) => g.bindAttribLocation(prog, i, n));
  g.linkProgram(prog);
  if (!g.getProgramParameter(prog, g.LINK_STATUS)) throw new Error(`gl: link: ${g.getProgramInfoLog(prog)}`);
  /*
   * The depth probe: a triangle over the probed rectangle that fetches each texel of the depth
   * texture and writes its 24 bits as three bytes of an RGBA8 target -- the integer GL keeps, which
   * GL_FLOAT then reads as k / (2^24 - 1), as Mesa does.
   */
  const probe = g.createProgram();
  g.attachShader(probe, shader(g.VERTEX_SHADER, `#version 300 es
void main() { vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); gl_Position = vec4(p, 0.0, 1.0); }`));
  g.attachShader(probe, shader(g.FRAGMENT_SHADER, `#version 300 es
precision highp float; precision highp int;
uniform highp sampler2D depth; uniform ivec2 origin; out vec4 o;
void main() {
  uint k = uint(round(texelFetch(depth, origin + ivec2(gl_FragCoord.xy), 0).r * 16777215.0));
  o = vec4(float(k & 255u), float((k >> 8) & 255u), float((k >> 16) & 255u), 0.0) / 255.0;
}`));
  g.linkProgram(probe);
  if (!g.getProgramParameter(probe, g.LINK_STATUS)) throw new Error(`gl: link: ${g.getProgramInfoLog(probe)}`);
  const probeDepth = g.getUniformLocation(probe, 'depth'), probeOrigin = g.getUniformLocation(probe, 'origin');
  let depthCopy = null;                       // made at the first copyDepth
  let probeTarget = null, probeColour = null, probeVao = null, probeSize = '';
  g.useProgram(prog);
  const programs = makeGLSLWebGL(g, ['pos', 'col', 'tc', 'ez'], shader);   // GLSL programs (src/env/glsl.js)
  const U0 = Object.fromEntries(['stipOn', 'stip', 'tex', 'textured', 'base', 'env', 'alphaFn', 'fogMode', 'alphaRef', 'fogDensity', 'fogStart', 'fogEnd', 'fogColour', 'zFlip']
    .map((n) => [n, g.getUniformLocation(prog, n)]));
  let U = U0;                                 // the current fixed program's uniforms: prog's, or multi's
  /*
   * THE MULTITEXTURE PROGRAM, for a batch that uses a unit other than 0 or a combiner: the same
   * pipeline with four samplers (WebGL units 0, 2, 3 and 4 -- 1 is readDepth's) applied in turn, each
   * unit in its classic environment or GL_COMBINE, and three more coordinates a vertex. Made the first
   * time it is wanted and used only then, so a one-unit program sends WebGL what it always did.
   */
  let multi = null;
  const multiProgram = () => {
    if (multi) return multi;
    const p = g.createProgram();
    g.attachShader(p, shader(g.VERTEX_SHADER, `#version 300 es
in vec4 pos; in vec4 col; in vec2 tc; in float ez; in vec2 tc1; in vec2 tc2; in vec2 tc3;
out vec4 v; out vec2 uv; out float eyeZ; out vec2 uv1; out vec2 uv2; out vec2 uv3;
uniform int zFlip;
void main() { gl_Position = vec4(pos.xy, zFlip == 1 ? -pos.z : pos.z, pos.w); v = col; uv = tc; eyeZ = ez; uv1 = tc1; uv2 = tc2; uv3 = tc3; }`));
    g.attachShader(p, shader(g.FRAGMENT_SHADER, FS_MULTI = `#version 300 es
precision highp float;
in vec4 v; in vec2 uv; in float eyeZ; in vec2 uv1; in vec2 uv2; in vec2 uv3; out vec4 o;
uniform int stipOn; uniform highp uint stip[32];
uniform sampler2D tex0, tex1, tex2, tex3;
// Per unit: on, base (0 RGB 1 RGBA 2 L 3 LA 4 A 5 I), environment (0 MODULATE 1 REPLACE 2 DECAL 3 COMBINE 4 ADD 5 BLEND);
// the combiner as cA (functions RGB, alpha; RGB sources 0, 1), cB (RGB source 2; alpha sources 0-2),
// cC (RGB operands 0-2; alpha operands packed 2 bits each), its constant colour and its two scales.
uniform int on[4], base[4], env[4];
uniform ivec4 cA[4], cB[4], cC[4];
uniform vec4 kc[4]; uniform vec2 sc[4];
uniform int alphaFn, fogMode;
uniform float alphaRef, fogDensity, fogStart, fogEnd;
uniform vec4 fogColour;
bool cmp(int f, float a, float b) {
  if (f == 0) return false; if (f == 1) return a < b; if (f == 2) return a == b; if (f == 3) return a <= b;
  if (f == 4) return a > b; if (f == 5) return a != b; if (f == 6) return a >= b; return true;
}
vec4 source(int b, vec4 t) {
  if (b == 0) return vec4(t.rgb, 1.0); if (b == 2) return vec4(t.rrr, 1.0); if (b == 3) return vec4(t.rrr, t.a);
  if (b == 4) return vec4(0.0, 0.0, 0.0, t.a); if (b == 5) return vec4(t.r); return t;
}
vec4 pick(int s, vec4 T, vec4 k, vec4 prim, vec4 prev) { return s == 0 ? T : s == 1 ? k : s == 2 ? prim : prev; }
vec3 opc(int o, vec4 c) { return o == 0 ? c.rgb : o == 1 ? 1.0 - c.rgb : o == 2 ? vec3(c.a) : vec3(1.0 - c.a); }
float opa(int o, vec4 c) { return o == 2 ? c.a : 1.0 - c.a; }
vec3 fnc(int f, vec3 a0, vec3 a1, vec3 a2) {
  if (f == 0) return a0; if (f == 1) return a0 * a1; if (f == 2) return a0 + a1; if (f == 3) return a0 + a1 - 0.5;
  if (f == 4) return a0 * a2 + a1 * (1.0 - a2); return a0 - a1;
}
float fna(int f, float a0, float a1, float a2) {
  if (f == 0) return a0; if (f == 1) return a0 * a1; if (f == 2) return a0 + a1; if (f == 3) return a0 + a1 - 0.5;
  if (f == 4) return a0 * a2 + a1 * (1.0 - a2); return a0 - a1;
}
vec4 unit(int i, vec4 t, vec4 c, vec4 prim) {
  int b = base[i];
  if (env[i] == 3) {
    vec4 T = source(b, t), k = kc[i];
    ivec4 A = cA[i], B = cB[i], C = cC[i];
    vec3 a0 = opc(C.x, pick(A.z, T, k, prim, c)), a1 = opc(C.y, pick(A.w, T, k, prim, c));
    vec3 rgb = A.x >= 6 ? vec3(4.0 * dot(a0 - 0.5, a1 - 0.5)) : fnc(A.x, a0, a1, opc(C.z, pick(B.x, T, k, prim, c)));
    float a = A.x == 7 ? rgb.r : fna(A.y, opa(C.w & 3, pick(B.y, T, k, prim, c)), opa((C.w >> 2) & 3, pick(B.z, T, k, prim, c)), opa((C.w >> 4) & 3, pick(B.w, T, k, prim, c)));
    return clamp(vec4(rgb * sc[i].x, a * (A.x == 7 ? sc[i].x : sc[i].y)), 0.0, 1.0);
  }
  if (b == 5) t = vec4(t.r); else if (b == 2) t = vec4(t.rrr, 1.0); else if (b == 3) t = vec4(t.rrr, t.a);
  bool hasA = b == 1 || b == 3 || b == 4 || b == 5;
  if (env[i] == 1) return b == 4 ? vec4(c.rgb, t.a) : vec4(t.rgb, hasA ? t.a : c.a);
  if (env[i] == 2) return b == 0 ? vec4(t.rgb, c.a) : vec4(mix(c.rgb, t.rgb, t.a), c.a);
  if (env[i] >= 4) {
    vec4 r = env[i] == 4 ? min(c + t, 1.0) : mix(c, kc[i], t);
    return vec4(b == 4 ? c.rgb : r.rgb, b == 5 ? r.a : hasA ? c.a * t.a : c.a);
  }
  return b == 4 ? vec4(c.rgb, c.a * t.a) : vec4(c.rgb * t.rgb, hasA ? c.a * t.a : c.a);
}
void main() {
  if (stipOn == 1 && ((stip[int(gl_FragCoord.y) & 31] >> uint(31 - (int(gl_FragCoord.x) & 31))) & 1u) == 0u) discard;
  vec4 c = v;
  if (on[0] == 1) c = unit(0, texture(tex0, uv), c, v);
  if (on[1] == 1) c = unit(1, texture(tex1, uv1), c, v);
  if (on[2] == 1) c = unit(2, texture(tex2, uv2), c, v);
  if (on[3] == 1) c = unit(3, texture(tex3, uv3), c, v);
  if (fogMode != 0) {
    float f = fogMode == 1 ? (fogEnd - eyeZ) / (fogEnd - fogStart) : fogMode == 2 ? exp(-fogDensity * eyeZ) : exp(-pow(fogDensity * eyeZ, 2.0));
    f = clamp(f, 0.0, 1.0);
    c = vec4(mix(fogColour.rgb, c.rgb, f), c.a);
  }
  if (alphaFn >= 0 && !cmp(alphaFn, c.a, alphaRef)) discard;
  o = c;
}`));
    ['pos', 'col', 'tc', 'ez'].forEach((n, i) => g.bindAttribLocation(p, i, n));
    g.bindAttribLocation(p, 5, 'tc1'); g.bindAttribLocation(p, 6, 'tc2'); g.bindAttribLocation(p, 7, 'tc3');
    g.linkProgram(p);
    if (!g.getProgramParameter(p, g.LINK_STATUS)) throw new Error(`gl: link: ${g.getProgramInfoLog(p)}`);
    const loc = (n) => g.getUniformLocation(p, n);
    multi = { p, U: Object.fromEntries(['stipOn', 'stip', 'alphaFn', 'fogMode', 'alphaRef', 'fogDensity', 'fogStart', 'fogEnd', 'fogColour', 'zFlip'].map((n) => [n, loc(n)]).concat([['textured', null], ['base', null], ['env', null]])),
      on: loc('on'), base: loc('base'), env: loc('env'), cA: loc('cA'), cB: loc('cB'), cC: loc('cC'), kc: loc('kc'), sc: loc('sc') };
    g.useProgram(p);
    g.uniform1i(loc('tex0'), 0); g.uniform1i(loc('tex1'), 2); g.uniform1i(loc('tex2'), 3); g.uniform1i(loc('tex3'), 4);
    return multi;
  };
  /*
   * THE FIXED-FUNCTION VERTEX SHADER (P15.15): what the front end's vertex() computes, from the
   * program's own arrays -- see gpuArrays. Its lighting is litColour's: emission and scene ambient,
   * then each enabled light, directional or positional with 1 / (kc + kl d + kq d^2), the half vector
   * towards +z or, for a local viewer, towards the eye's origin; specular only where the diffuse term lights. Paired with either
   * fragment shader, which takes the face's colour (two-sided lighting) and discards what a user clip
   * plane removes; with `flat` varyings for flat shading, the provoking vertex last.
   */
  const tnlVS = (q) => `#version 300 es
in vec4 pos; in vec4 col; in vec4 tc0; in vec3 nrm; in vec4 tc1; in vec4 tc2; in vec4 tc3;
uniform mat4 mv, proj; uniform mat3 nmat;
// fl: lighting, normalize, two sides, colour material (1 ambient and diffuse, 2 ambient, 3 diffuse, 4 specular,
// 5 emission), its faces (1 front, 2 back, 3 both), the lights on (bits), the clip planes on (bits), a local
// viewer, then each unit's generation of s, t, r and q (1 object linear, 2 sphere map, 3 eye linear).
uniform int fl[24];
uniform vec4 sceneAmb, mF[4], mB[4]; uniform vec2 sh;
uniform vec4 lPos[8], lAmb[8], lDif[8], lSpe[8], lAtt[8], lSpot[8];
uniform mat4 tm[4]; uniform vec4 genS[4], genT[4], genR[4], genQ[4], clipP[6];
uniform int zFlip;
// invariant here and in an ARB_position_invariant program (arbprog.js), which computes it alike
invariant gl_Position;
${q}out vec4 vF; ${q}out vec4 vB; out vec3 uvp; out float eyeZ; out vec3 uvp1; out vec3 uvp2; out vec3 uvp3; out float clipD[6];
vec4 lit(vec4 a, vec4 d, vec4 sp, vec4 e, float shin, vec3 n, vec3 p) {
  vec3 c = e.rgb + sceneAmb.rgb * a.rgb, view = fl[7] == 1 ? normalize(-p) : vec3(0.0, 0.0, 1.0);
  for (int i = 0; i < 8; i++) {
    if ((fl[5] & (1 << i)) == 0) continue;
    vec3 dir; float att = 1.0;
    if (lPos[i].w == 0.0) dir = normalize(lPos[i].xyz);
    else { vec3 v = lPos[i].xyz - p; float dd = length(v); dir = dd > 0.0 ? v / dd : vec3(0.0); att = 1.0 / (lAtt[i].x + lAtt[i].y * dd + lAtt[i].z * dd * dd);
      if (lSpot[i].w > -2.0) { float c = -dot(dir, lSpot[i].xyz); if (c < lSpot[i].w) continue; att *= pow(c, lAtt[i].w); } }
    float ndl = max(0.0, dot(n, dir)), spec = 0.0;
    if (ndl > 0.0 && (sp.r != 0.0 || sp.g != 0.0 || sp.b != 0.0)) {
      float ndh = max(0.0, dot(n, normalize(dir + view)));
      spec = shin > 0.0 ? pow(ndh, shin) : (ndh > 0.0 ? 1.0 : 0.0);
    }
    c += att * (lAmb[i].rgb * a.rgb + ndl * lDif[i].rgb * d.rgb + spec * lSpe[i].rgb * sp.rgb);
  }
  return clamp(vec4(c, d.a), 0.0, 1.0);
}
// (s, t, q) after generation and the texture matrix: q is divided out by the fragment, as a projection needs.
vec3 coord(int k, vec4 c, vec2 sm, vec4 eye) {
  int gs = fl[8 + 4 * k], gt = fl[9 + 4 * k], gr = fl[10 + 4 * k], gq = fl[11 + 4 * k];
  if (gs == 1) c.x = dot(genS[k], vec4(pos.xyz, 1.0)); else if (gs == 2) c.x = sm.x; else if (gs == 3) c.x = dot(genS[k], eye);
  if (gt == 1) c.y = dot(genT[k], vec4(pos.xyz, 1.0)); else if (gt == 2) c.y = sm.y; else if (gt == 3) c.y = dot(genT[k], eye);
  if (gr == 1) c.z = dot(genR[k], vec4(pos.xyz, 1.0)); else if (gr == 3) c.z = dot(genR[k], eye);
  if (gq == 1) c.w = dot(genQ[k], vec4(pos.xyz, 1.0)); else if (gq == 3) c.w = dot(genQ[k], eye);
  vec4 t = tm[k] * c;
  return t.xyw;
}
void main() {
  vec4 eye = mv * pos, cp = proj * eye;
  gl_Position = vec4(cp.xy, zFlip == 1 ? -cp.z : cp.z, cp.w);
  eyeZ = abs(eye.z / eye.w);
  vec3 p = eye.xyz / eye.w, en = nrm * nmat, n = fl[1] == 1 ? normalize(en) : en;
  vec2 sm = vec2(0.5);
  if (fl[8] == 2 || fl[9] == 2 || fl[12] == 2 || fl[13] == 2 || fl[16] == 2 || fl[17] == 2 || fl[20] == 2 || fl[21] == 2) {
    vec3 un = normalize(en), u = normalize(p), r = u - 2.0 * dot(un, u) * un;
    float m = 2.0 * sqrt(r.x * r.x + r.y * r.y + (r.z + 1.0) * (r.z + 1.0));
    if (m == 0.0) m = 1.0;
    sm = vec2(r.x / m + 0.5, r.y / m + 0.5);
  }
  if (fl[0] == 1) {
    vec4 aF = mF[0], dF = mF[1], sF = mF[2], eF = mF[3], aB = mB[0], dB = mB[1], sB = mB[2], eB = mB[3];
    int cm = fl[3];
    if (cm != 0 && (fl[4] & 1) != 0) { if (cm == 1 || cm == 2) aF = col; if (cm == 1 || cm == 3) dF = col; if (cm == 4) sF = col; if (cm == 5) eF = col; }
    if (cm != 0 && (fl[4] & 2) != 0) { if (cm == 1 || cm == 2) aB = col; if (cm == 1 || cm == 3) dB = col; if (cm == 4) sB = col; if (cm == 5) eB = col; }
    vF = lit(aF, dF, sF, eF, sh.x, n, p);
    vB = fl[2] == 1 ? lit(aB, dB, sB, eB, sh.y, -n, p) : vF;
  } else { vF = clamp(col, 0.0, 1.0); vB = vF; }
  uvp = coord(0, tc0, sm, eye); uvp1 = coord(1, tc1, sm, eye); uvp2 = coord(2, tc2, sm, eye); uvp3 = coord(3, tc3, sm, eye);
  for (int i = 0; i < 6; i++) clipD[i] = dot(clipP[i], eye);
}`;
  // The coordinates come as (s, t, q) and are divided here, per fragment: per vertex, a projected
  // texture (Doom 3's blend lights, GL_Q generated) would slide across the triangle.
  const tnlFS = (src, q) => {
    const multi = src.includes('in vec2 uv1;');
    return src.replace('in vec4 v; ', `${q}in vec4 vF; ${q}in vec4 vB; in float clipD[6]; `)
      .replace('in vec2 uv;', 'in vec3 uvp;').replace('in vec2 uv1; in vec2 uv2; in vec2 uv3;', 'in vec3 uvp1; in vec3 uvp2; in vec3 uvp3;')
      .replace('void main() {\n', 'uniform int twoSided, clipMask;\nvoid main() {\n  for (int i = 0; i < 6; i++) if ((clipMask & (1 << i)) != 0 && clipD[i] < 0.0) discard;\n  vec4 v = twoSided == 1 && !gl_FrontFacing ? vB : vF;\n'
        + `  vec2 uv = uvp.xy / uvp.z;${multi ? ' vec2 uv1 = uvp1.xy / uvp1.z, uv2 = uvp2.xy / uvp2.z, uv3 = uvp3.xy / uvp3.z;' : ''}\n`);
  };
  const TNL_UNIFORMS = ['mv', 'proj', 'nmat', 'fl', 'sceneAmb', 'mF', 'mB', 'sh', 'lPos', 'lAmb', 'lDif', 'lSpe', 'lAtt', 'lSpot', 'tm', 'genS', 'genT', 'genR', 'genQ', 'clipP'];
  const tnlPrograms = new Map();
  const tnlProgram = (key) => {
    let rec = tnlPrograms.get(key);
    if (rec) return rec;
    const isMulti = key.includes('multi'), isCube = key.includes('cube'), q = key.includes('flat') ? 'flat ' : '';
    if (isMulti) multiProgram();                       // FS_MULTI is written when that program is made
    const p = g.createProgram();
    let vs = tnlVS(q), fs = tnlFS(isMulti ? FS_MULTI : FS_FIXED, q);
    // A cube map on unit 0 (cubeUnit0): unit 0's (s, t, r) through its texture matrix, as a direction.
    if (isCube) {
      vs = vs.replace('out vec3 uvp;', 'out vec3 uvp; out vec3 uvc;').replace('  uvp = coord(0, tc0, sm, eye);', '  uvc = (tm[0] * tc0).xyz; uvp = coord(0, tc0, sm, eye);');
      fs = fs.replace('uniform sampler2D tex;', 'uniform samplerCube tex;').replace('in vec3 uvp;', 'in vec3 uvp; in vec3 uvc;').replace('texture(tex, uv)', 'texture(tex, uvc)');
    }
    g.attachShader(p, shader(g.VERTEX_SHADER, vs));
    g.attachShader(p, shader(g.FRAGMENT_SHADER, fs));
    [['pos', 0], ['col', 1], ['tc0', 2], ['nrm', 4], ['tc1', 5], ['tc2', 6], ['tc3', 7]].forEach(([nm, i]) => g.bindAttribLocation(p, i, nm));
    g.linkProgram(p);
    if (!g.getProgramParameter(p, g.LINK_STATUS)) throw new Error(`gl: link: ${g.getProgramInfoLog(p)}`);
    const loc = (nm) => g.getUniformLocation(p, nm);
    const common = ['stipOn', 'stip', 'alphaFn', 'fogMode', 'alphaRef', 'fogDensity', 'fogStart', 'fogEnd', 'fogColour', 'zFlip', 'twoSided', 'clipMask'];
    rec = isMulti
      ? { p, U: Object.fromEntries(common.map((nm) => [nm, loc(nm)]).concat([['textured', null], ['base', null], ['env', null]])),
        on: loc('on'), base: loc('base'), env: loc('env'), cA: loc('cA'), cB: loc('cB'), cC: loc('cC'), kc: loc('kc'), sc: loc('sc') }
      : { p, U: Object.fromEntries(['tex', 'textured', 'base', 'env', ...common].map((nm) => [nm, loc(nm)])) };
    rec.vs = Object.fromEntries(TNL_UNIFORMS.map((nm) => [nm, loc(nm)]));
    rec.last = {};
    g.useProgram(p);
    if (isMulti) { g.uniform1i(loc('tex0'), 0); g.uniform1i(loc('tex1'), 2); g.uniform1i(loc('tex2'), 3); g.uniform1i(loc('tex3'), 4); } else g.uniform1i(loc('tex'), 0);
    tnlPrograms.set(key, rec);
    return rec;
  };
  const fixedRec = { p: prog, U: U0 };
  let curRec = fixedRec;
  const recFor = (key) => (key === 'fixed' ? fixedRec : key === 'fixed-multi' ? multiProgram() : tnlProgram(key));
  // The uniforms the two fixed programs share by name: switching between them, each is sent again.
  const FIXED_UNIFORMS = ['textured', 'base', 'env', 'alpha', 'fog', 'multi'];
  g.uniform1i(U.tex, 0);
  const vertexBuffer = g.createBuffer();
  g.bindBuffer(g.ARRAY_BUFFER, vertexBuffer);
  const STRIDE = 11 * 4;
  g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 4, g.FLOAT, false, STRIDE, 0);
  g.enableVertexAttribArray(1); g.vertexAttribPointer(1, 4, g.FLOAT, false, STRIDE, 16);
  // Three components: the fixed function reads two (its vec2 tc); a vertex shader's gl_MultiTexCoord0 the r beside them.
  g.enableVertexAttribArray(2); g.vertexAttribPointer(2, 3, g.FLOAT, false, STRIDE, 32);
  g.enableVertexAttribArray(3); g.vertexAttribPointer(3, 1, g.FLOAT, false, STRIDE, 40);
  g.disable(g.CULL_FACE);
  let gpuTex = new Map();
  const MAXV = 3 * 65536, data = new Float32Array(MAXV * 11);
  let dataM_ = null;
  const dataMOf = () => (dataM_ ??= new Float32Array(MAXV * 17));   // a multitexture batch's vertices, made when first wanted
  // The normals, for a vertex shader's gl_Normal: their own buffer and attribute 4, bound only for a
  // batch drawn with one, so a program without one sends WebGL what it always did.
  let normalBuffer = null, normals = null;
  let n = 0, mode = g.TRIANGLES, key = null, pending = null;
  let tnlVao = null, tnlIndexBuffer = null, writeTex = null, writeFb = null;   // write(): its texture and framebuffer
  // The framebuffer drawn into: the window's (target) or a framebuffer object's (framebuffer()).
  let cur = target;
  let fbos = new Map(), renderbuffers = new Map();
  const renderbuffer = (rb, format) => {
    const k = `${rb.id}`, want = `${rb.w}x${rb.h}:${format}`;
    let r = renderbuffers.get(k);
    if (!r) { r = { rb: g.createRenderbuffer(), as: '' }; renderbuffers.set(k, r); }
    if (r.as !== want) { r.as = want; g.bindRenderbuffer(g.RENDERBUFFER, r.rb); g.renderbufferStorage(g.RENDERBUFFER, format, rb.w, rb.h); }
    return r.rb;
  };
  const tnlBuffers = [];
  const BASES = { RGB: 0, RGBA: 1, L: 2, LA: 3, A: 4, I: 5 };
  const ENVS = { 0x2100: 0, 0x1e01: 1, 0x2101: 2 };
  const FILT = { 0x2600: g.NEAREST, 0x2601: g.LINEAR, 0x2700: g.NEAREST_MIPMAP_NEAREST, 0x2701: g.LINEAR_MIPMAP_NEAREST, 0x2702: g.NEAREST_MIPMAP_LINEAR, 0x2703: g.LINEAR_MIPMAP_LINEAR };
  const WRAP = { 0x2901: g.REPEAT, 0x2900: g.CLAMP_TO_EDGE, 0x812f: g.CLAMP_TO_EDGE, 0x812d: g.CLAMP_TO_EDGE, 0x8370: g.MIRRORED_REPEAT };
  let zFlip = 0, view = [0, 0, w, h];
  /*
   * What WebGL was last told, piece by piece, so that a batch sends only what differs from the one
   * before: Cube flushes some 900 batches a frame of 15 vertices each -- every change of texture
   * ends one -- and sending all of the state with each was a fifth of its frame. Whatever else
   * touches the same WebGL state (clear, upload, readDepth) forgets the pieces it changed.
   */
  let applied = { program: 'fixed', blendEq: '' }, culling = false;   // WebGL starts with FUNC_ADD
  let texParams = new Map();                // texture id -> its min, mag and wraps as last set
  let gpuTex3 = new Map(), texParams3 = new Map();   // the same for GL_TEXTURE_3D (its default object is id 0)
  // ARB programs (drawProgram): cube textures, the linked programs by their pair, and their buffers
  let gpuTexCube = new Map();
  const arbProgs = new Map(), arbBuffers = [];
  let cubeParams = new Map();                // cube texture id -> its filters and wraps as the fixed function last set them
  let arbVao = null, arbOn = 0, arbIndexBuffer = null, genVao = null;   // arbOn: the attribute arrays on in arbVao, a bit each
  let wideVao = null; const wideBuffers = [];   // a wide line's (drawWide)
  /*
   * The program's buffer objects as WebGL buffers, for the draws that point at them as they are (glarb.js):
   * the whole storage again when glBufferData gave it new storage (`gen`), else the bytes glBufferSubData
   * wrote since the last draw (`lo`..`hi`). A context made again starts with none and uploads each whole.
   */
  let progBuffers = new Map();
  /*
   * The maps above are by the program's names, and two contexts that share nothing use the same names for
   * different objects: each group of contexts (installGL's) has maps of its own, the current group's in use.
   */
  let group = 0;
  const groupMaps = new Map();
  const useMaps = (m) => { ({ gpuTex, texParams, gpuTex3, texParams3, gpuTexCube, cubeParams, progBuffers, fbos, renderbuffers } = m); };
  const newMaps = () => Object.fromEntries(['gpuTex', 'texParams', 'gpuTex3', 'texParams3', 'gpuTexCube', 'cubeParams', 'progBuffers', 'fbos', 'renderbuffers'].map((k) => [k, new Map()]));
  function resident({ id, b }) {
    let r = progBuffers.get(id);
    if (!r) { r = { buf: g.createBuffer(), gen: -1, size: -1 }; progBuffers.set(id, r); }
    if (r.gen !== b.gen || r.size !== b.bytes.length) {
      g.bindBuffer(g.ARRAY_BUFFER, r.buf);
      g.bufferData(g.ARRAY_BUFFER, b.bytes, g.DYNAMIC_DRAW);
      r.gen = b.gen; r.size = b.bytes.length; b.lo = Infinity; b.hi = 0;
    } else if (b.lo < b.hi) {
      g.bindBuffer(g.ARRAY_BUFFER, r.buf);
      g.bufferSubData(g.ARRAY_BUFFER, b.lo, b.bytes.subarray(b.lo, b.hi));
      b.lo = Infinity; b.hi = 0;
    }
    return r.buf;
  }
  // The elements of a draw, its arrays set: a run of them (installGL's arrayRun), or a list of indices.
  const RUN_MODE = { 4: g.TRIANGLES, 5: g.TRIANGLE_STRIP, 6: g.TRIANGLE_FAN };
  const drawRun = ({ mode, first, count }) => g.drawArrays(RUN_MODE[mode], first, count);
  function drawIndexed(prim, buffer, indices) {
    g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, buffer);
    g.bufferData(g.ELEMENT_ARRAY_BUFFER, indices, g.STREAM_DRAW);
    g.drawElements(prim, indices.length, indices instanceof Uint16Array ? g.UNSIGNED_SHORT : g.UNSIGNED_INT, 0);
  }
  const put = (k, v, send) => { if (applied[k] !== v) { applied[k] = v; send(); } };
  // The fixed function's uniforms go only to its own program. Sent while a GLSL program is bound they
  // would be lost yet counted as applied, and the fixed program, bound again, would keep stale values.
  let glslBound = false;
  const putU = (k, v, send) => { if (glslBound) delete applied[k]; else put(k, v, send); };
  function apply(st, tnlKey = null) {
    // The program first: a GLSL program's (its uniforms, and the depth range's flip, which its vertex
    // stage applies too) or the fixed function's, which keeps its own uniforms from before.
    // The fixed path's key never changes ('fixed', as `applied` starts and as readDepth leaves it), so a
    // program that uses no GLSL sends WebGL exactly what it sent before GLSL existed (gate-webgl-stream).
    const key = st.glsl ? `${st.program},${st.range},${st.cull},${st.xf ? st.xf.id : ''}${st.logic ? `,${st.logic}` : ''}${st.wide ? ',wide' : ''}` : tnlKey ?? (st.multi ? 'fixed-multi' : 'fixed');
    put('program', key, () => {
      const flip = st.range.split(',').map(Number).reduce((dn, df) => (dn > df ? 1 : 0));
      glslBound = programs.use(st.glsl, flip, st.xf, st.logic === 'invert', !!st.wide);
      if (!glslBound) {
        const rec = recFor(key);
        if (rec.U !== U) { U = rec.U; for (const k of FIXED_UNIFORMS) delete applied[k]; }
        curRec = rec;
        g.useProgram(rec.p); g.uniform1i(U.zFlip, zFlip);
      }
      // Culling is WebGL's only under a vertex shader (gl.js culls the rest itself), so only then is it on.
      if (st.cull) { const [cf, ff] = st.cull.split(',').map(Number); g.enable(g.CULL_FACE); g.cullFace(cf); g.frontFace(ff); culling = true; }
      else if (culling) { g.disable(g.CULL_FACE); culling = false; }
    });
    if (st.tex >= 0) {
      put('tex', st.tex, () => g.bindTexture(g.TEXTURE_2D, gpuTex.get(st.tex)));
      const p = `${st.min},${st.mag},${st.wrapS},${st.wrapT}`;
      if (texParams.get(st.tex) !== p) {
        texParams.set(st.tex, p);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, FILT[st.min]); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, FILT[st.mag]);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, WRAP[st.wrapS]); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, WRAP[st.wrapT]);
      }
    }
    if (st.cube >= 0) {
      put('texCube', st.cube, () => g.bindTexture(g.TEXTURE_CUBE_MAP, gpuTexCube.get(st.cube)));
      if (cubeParams.get(st.cube) !== st.cubeParams) {
        cubeParams.set(st.cube, st.cubeParams);
        const [mn, mg, ws, wt, wr] = st.cubeParams.split(',').map(Number), C = g.TEXTURE_CUBE_MAP;
        g.texParameteri(C, g.TEXTURE_MIN_FILTER, FILT[mn]); g.texParameteri(C, g.TEXTURE_MAG_FILTER, FILT[mg]);
        g.texParameteri(C, g.TEXTURE_WRAP_S, WRAP[ws]); g.texParameteri(C, g.TEXTURE_WRAP_T, WRAP[wt]); g.texParameteri(C, g.TEXTURE_WRAP_R, WRAP[wr]);
      }
    }
    if (st.tex3 >= 0) {
      put('tex3D', st.tex3, () => g.bindTexture(g.TEXTURE_3D, gpuTex3.get(st.tex3)));
      if (texParams3.get(st.tex3) !== st.params3) {
        texParams3.set(st.tex3, st.params3);
        const [mn, mg, ws, wt, wr] = st.params3.split(',').map(Number);
        g.texParameteri(g.TEXTURE_3D, g.TEXTURE_MIN_FILTER, FILT[mn]); g.texParameteri(g.TEXTURE_3D, g.TEXTURE_MAG_FILTER, FILT[mg]);
        g.texParameteri(g.TEXTURE_3D, g.TEXTURE_WRAP_S, WRAP[ws]); g.texParameteri(g.TEXTURE_3D, g.TEXTURE_WRAP_T, WRAP[wt]);
        g.texParameteri(g.TEXTURE_3D, g.TEXTURE_WRAP_R, WRAP[wr]);
      }
    }
    if (st.multi) applyUnits(st.multi);
    putU('textured', st.tex >= 0 || st.cube >= 0, () => g.uniform1i(U.textured, st.tex >= 0 || st.cube >= 0 ? 1 : 0));
    putU('base', st.base, () => g.uniform1i(U.base, BASES[st.base] ?? 0));
    putU('env', st.env, () => g.uniform1i(U.env, ENVS[st.env] ?? 0));
    sendBlend(st);
    putU('stipple', st.stipple, () => {
      g.uniform1i(U.stipOn, st.stipple ? 1 : 0);
      if (st.stipple) g.uniform1uiv(U.stip, Uint32Array.from(st.stipple.split(','), Number));
    });
    putU('alpha', st.alpha, () => { if (st.alpha) { const [f, r] = st.alpha.split(','); g.uniform1i(U.alphaFn, f - 0x200); g.uniform1f(U.alphaRef, +r); } else g.uniform1i(U.alphaFn, -1); });
    sendDepth(st); sendRange(st); sendScissor(st);
    putU('fog', st.fog, () => {
      if (st.fog) {
        const [m, d, s0, e0, r, gg, b, a] = st.fog.split(',').map(Number);
        g.uniform1i(U.fogMode, m === 0x2601 ? 1 : m === 0x0800 ? 2 : 3); g.uniform1f(U.fogDensity, d); g.uniform1f(U.fogStart, s0); g.uniform1f(U.fogEnd, e0); g.uniform4f(U.fogColour, r, gg, b, a);
      } else g.uniform1i(U.fogMode, 0);
    });
    sendMask(st); sendStencil(st); sendOffset(st);
  }
  // The raster state's parts, each sent when it is not what WebGL already has (apply, applyRaster).
  const sendBlend = (st) => put('blend', st.blend, () => {
    if (!st.blend) { g.disable(g.BLEND); return; }
    const [key, colour] = st.blend.split(';'), [factors, eq] = key.split('|'), f = factors.split(',').map(Number);
    g.enable(g.BLEND);
    if (colour) {
      // WebGL refuses CONSTANT_COLOR beside CONSTANT_ALPHA (WebGL 1.0, 6.13) and would draw unblended: refused by name.
      const kind = (x) => (x === 0x8001 || x === 0x8002 ? 'c' : x === 0x8003 || x === 0x8004 ? 'a' : '');
      if (kind(f[0]) && kind(f[1]) && kind(f[0]) !== kind(f[1])) throw new Error(`gl: blend factors 0x${f[0].toString(16)}, 0x${f[1].toString(16)} (a constant colour beside a constant alpha) on the WebGL backend`);
      const [r, gg, b, a] = colour.split(',').map(Number); g.blendColor(r, gg, b, a);
    }
    if (f.length === 4) { g.blendFuncSeparate(f[0], f[1], f[2], f[3]); }
    else g.blendFunc(f[0], f[1]);
    // The equation apart, sent when it changes: almost every program blends with FUNC_ADD alone.
    put('blendEq', eq ?? '', () => { if (eq) { const [e, a] = eq.split(',').map(Number); g.blendEquationSeparate(e, a); } else g.blendEquation(g.FUNC_ADD); });
  });
  const sendDepth = (st) => put('depth', st.depth, () => { if (st.depth) { const [f, m] = st.depth.split(','); g.enable(g.DEPTH_TEST); g.depthFunc(+f); g.depthMask(m === 'true'); } else g.disable(g.DEPTH_TEST); });
  /*
   * A REVERSED depth range. GL 1.1 lets near exceed far, and GLQuake's family lives on it: with
   * gl_ztrick (the default) it never clears the depth buffer, and instead draws even frames into
   * [0, 0.5] with GL_LEQUAL and odd ones into [1, 0.5] with GL_GEQUAL. WebGL refuses such a range
   * outright (INVALID_OPERATION), so every other frame kept the previous one's range and failed
   * its depth test: Hexen II flickered. Window z is linear in clip z, so the reversed range is the
   * ordinary one with z negated -- which the vertex shader does.
   */
  const sendRange = (st, fixedBound = true) => put('range', st.range, () => {
    const [dn, df] = st.range.split(',').map(Number), flip = dn > df ? 1 : 0;
    g.depthRange(flip ? df : dn, flip ? dn : df);
    if (flip !== zFlip) { zFlip = flip; if (!st.glsl && fixedBound) g.uniform1i(U.zFlip, flip); }
  });
  const sendScissor = (st) => put('scissor', st.scissor, () => { if (st.scissor) { const [x, y, sw, sh] = st.scissor.split(',').map(Number); g.enable(g.SCISSOR_TEST); g.scissor(x, y, sw, sh); } else g.disable(g.SCISSOR_TEST); });
  const sendMask = (st) => put('mask', st.mask, () => { const cm = st.mask.split(',').map((v) => v === 'true'); g.colorMask(cm[0], cm[1], cm[2], cm[3]); });
  // Only a program that uses the stencil test sends WebGL stencil calls (WebGL's initial state is off).
  function sendStencil(st) {
    if (st.stencil === (applied.stencil ?? '')) return;
    applied.stencil = st.stencil;
    if (st.stencil) {
      const [fn, ref, mask, f0, f1, f2, wm, ...back] = st.stencil.split(',').map(Number);
      g.enable(g.STENCIL_TEST); g.stencilFunc(fn, ref, mask); g.stencilOp(f0, f1, f2); g.stencilMask(wm);
      if (back.length) { g.stencilFuncSeparate(g.BACK, back[0], back[1], back[2]); g.stencilOpSeparate(g.BACK, back[3], back[4], back[5]); g.stencilMaskSeparate(g.BACK, back[6]); }
    } else g.disable(g.STENCIL_TEST);
  }
  const sendOffset = (st) => put('offset', st.offset, () => { if (st.offset) { const [f, u] = st.offset.split(',').map(Number); g.enable(g.POLYGON_OFFSET_FILL); g.polygonOffset(f, u); } else g.disable(g.POLYGON_OFFSET_FILL); });
  // An ARB program draw's state (drawProgram): the raster state alone, its program and textures being its own.
  // The fixed program's zFlip is left for its next binding, which sends it (drawProgram unbinds it).
  function applyRaster(st) { sendBlend(st); sendDepth(st); sendRange(st, false); sendScissor(st); sendMask(st); sendStencil(st); sendOffset(st); }
  /*
   * The units of a multitexture batch (gpuState's multiKey): units 1 to 3 bound on WebGL units 2 to 4
   * with their filters, then every unit's uniforms. Unit 0's texture is bound above, as always.
   */
  const texParamsOn = (target, id, min, mag, ws, wt) => {
    const p = `${min},${mag},${ws},${wt}`;
    if (texParams.get(id) === p) return;
    texParams.set(id, p);
    g.texParameteri(target, g.TEXTURE_MIN_FILTER, FILT[min]); g.texParameteri(target, g.TEXTURE_MAG_FILTER, FILT[mag]);
    g.texParameteri(target, g.TEXTURE_WRAP_S, WRAP[ws]); g.texParameteri(target, g.TEXTURE_WRAP_T, WRAP[wt]);
  };
  // The bound texture's levels: the program's range, within the levels there are.
  // Sent when it is not what the WebGL texture has, a new one's being 0 to 1000: a program that uploads a texture again
  // for each draw (texobj's display lists) sent both each time.
  const levelRanges = new WeakMap();
  const setLevels = (target, tx, base, max) => {
    const had = levelRanges.get(tx) ?? [0, 1000];
    if (had[0] !== base) g.texParameteri(target, g.TEXTURE_BASE_LEVEL, base);
    if (had[1] !== max) g.texParameteri(target, g.TEXTURE_MAX_LEVEL, max);
    levelRanges.set(tx, [base, max]);
  };
  const levelsTo = (target, tx, t) => setLevels(target, tx, t.baseLevel, Math.max(0, Math.min(t.maxLevel, t.levels.length - 1)));
  function applyUnits(key) {
    const units = key.split('|').map((x) => x.split(',').map(Number));
    for (const u of units) {
      const [k, id] = u, [min, mag, ws, wt] = u.slice(-4);
      if (!k) continue;
      put(`tex${k}`, id, () => { g.activeTexture(g.TEXTURE0 + k + 1); g.bindTexture(g.TEXTURE_2D, gpuTex.get(id)); g.activeTexture(g.TEXTURE0); });
      if (texParams.get(id) !== `${min},${mag},${ws},${wt}`) { g.activeTexture(g.TEXTURE0 + k + 1); texParamsOn(g.TEXTURE_2D, id, min, mag, ws, wt); g.activeTexture(g.TEXTURE0); }
    }
    put('multi', key, () => {
      const on = [0, 0, 0, 0], base = [0, 0, 0, 0], env = [0, 0, 0, 0], cA = new Int32Array(16), cB = new Int32Array(16), cC = new Int32Array(16);
      const kc = new Float32Array(16), sc = new Float32Array(8);
      for (const u of units) {
        const [k, , b, e, fr, fa, s0, s1, s2, a0, a1, a2, o0, o1, o2, p0, p1, p2, scR, scA, r, gg, bb, aa] = u;
        on[k] = 1; base[k] = b; env[k] = e;
        cA.set([fr, fa, s0, s1], 4 * k); cB.set([s2, a0, a1, a2], 4 * k); cC.set([o0, o1, o2, p0 + 4 * p1 + 16 * p2], 4 * k);
        kc.set([r, gg, bb, aa], 4 * k); sc.set([scR, scA], 2 * k);
      }
      const r = curRec;
      g.uniform1iv(r.on, on); g.uniform1iv(r.base, base); g.uniform1iv(r.env, env);
      g.uniform4iv(r.cA, cA); g.uniform4iv(r.cB, cB); g.uniform4iv(r.cC, cC);
      g.uniform4fv(r.kc, kc); g.uniform2fv(r.sc, sc);
    });
  }
  const sameValues = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
  /*
   * The program, its vertex-shader uniforms and the culling, for a draw with the fixed-function
   * vertex shader. The uniforms are sent when the state object is not the one last sent (the front end
   * keeps one per state), and then only those that differ.
   */
  function tnlBind(st, progKey, vu, cull) {
    apply(st, progKey);
    const rec = curRec, last = rec.last;
    if (rec.lastVu !== vu) {
      rec.lastVu = vu;
      for (const nm of TNL_UNIFORMS) {
        const v = vu[nm], was = last[nm];
        if (was === v || was && sameValues(was, v)) continue;
        last[nm] = v;
        const l = rec.vs[nm];
        if (nm === 'mv' || nm === 'proj' || nm === 'tm') g.uniformMatrix4fv(l, false, v);
        else if (nm === 'nmat') g.uniformMatrix3fv(l, false, v);
        else if (nm === 'fl') { g.uniform1iv(l, v); g.uniform1i(rec.U.twoSided, v[2]); g.uniform1i(rec.U.clipMask, v[6]); }
        else if (nm === 'sh') g.uniform2fv(l, v);
        else g.uniform4fv(l, v);
      }
    }
    if (cull) { g.enable(g.CULL_FACE); g.cullFace(cull[0]); g.frontFace(cull[1]); culling = true; }
    else if (culling) { g.disable(g.CULL_FACE); culling = false; }
  }
  // The batch of immediate-mode primitives (primitive()), drawn from its own buffers and vertex array object.
  const IMM = 27, IMMV = 65536, IMMI = 3 * 65536;
  let imm = null, immVao = null, immBuffer = null, immIndexBuffer = null, immData_ = null, immIdx_ = null;
  const immArrays = () => { immData_ ??= new Float32Array(IMMV * IMM); immIdx_ ??= new Uint32Array(IMMI); };
  /*
   * A primitive with more vertices or indices than a batch holds: its triangles in several, in order, each
   * with the vertices it names. One glBegin(GL_TRIANGLES) of a whole scene (Chaos Theory's) is this.
   */
  function largePrimitive(st, progKey, vu, cull, verts, nv, tri) {
    let from = 0, used = [];
    const part = [], local = new Int32Array(nv).fill(-1);
    const send = () => {
      const own = new Float32Array(used.length * IMM);
      used.forEach((v, i) => { own.set(verts.subarray(v * IMM, (v + 1) * IMM), i * IMM); local[v] = -1; });
      const q = batch(st, progKey, vu, cull, used.length, part.length, null, 0, null);
      immData_.set(own, q.n * IMM);
      for (let i = 0; i < part.length; i++) immIdx_[q.ni + i] = q.n + part[i];
      q.n += used.length; q.ni += part.length;
      used = []; part.length = 0;
    };
    for (; from < tri.length; from += 3) {
      if (used.length + 3 > IMMV || part.length + 3 > IMMI) send();
      for (let k = 0; k < 3; k++) { const v = tri[from + k]; if (local[v] < 0) { local[v] = used.length; used.push(v); } part.push(local[v]); }
    }
    if (part.length) send();
  }
  /*
   * The vertices of display lists (installGL's drawMesh), in pages of PAGEV: meshes that follow one another
   * in a frame are mostly a few triangles each, so what counts is that they can be ONE draw, and that
   * takes one buffer. A batch of them (`imm` with a page) is indices into its page. A page's room is
   * taken again once nothing in it is in use.
   */
  const PAGEV = 65536, pages = [];
  const ATTRIBS = [[0, 4, 0], [1, 4, 16], [2, 4, 32], [4, 3, 48], [5, 4, 60], [6, 4, 76], [7, 4, 92]];
  function placeMesh(mesh) {
    const nv = mesh.elements.length;
    let pg = pages.find((x) => x.used + nv <= PAGEV);
    if (!pg) {
      pages.push(pg = { owner: pages, buf: g.createBuffer(), used: 0, live: 0, vaos: new Map() });
      g.bindBuffer(g.ARRAY_BUFFER, pg.buf); g.bufferData(g.ARRAY_BUFFER, PAGEV * IMM * 4, g.STATIC_DRAW);
    } else g.bindBuffer(g.ARRAY_BUFFER, pg.buf);
    g.bufferSubData(g.ARRAY_BUFFER, pg.used * IMM * 4, mesh.vertices);
    g.bindBuffer(g.ARRAY_BUFFER, vertexBuffer);
    mesh.place = { page: pg, at: pg.used };
    pg.used += nv; pg.live++;
  }
  function drawPage(p) {
    const { page, has, consts } = p;
    let vao = page.vaos.get(has);
    immIndexBuffer ??= g.createBuffer();
    if (!vao) {
      page.vaos.set(has, vao = g.createVertexArray());
      g.bindVertexArray(vao);
      g.bindBuffer(g.ARRAY_BUFFER, page.buf);
      for (const [loc, size, off] of ATTRIBS) if (has & (1 << loc)) { g.enableVertexAttribArray(loc); g.vertexAttribPointer(loc, size, g.FLOAT, false, IMM * 4, off); }
      g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, immIndexBuffer);
      g.bindBuffer(g.ARRAY_BUFFER, vertexBuffer);
    } else g.bindVertexArray(vao);
    for (const [loc] of ATTRIBS) if (!(has & (1 << loc)) && (loc < 5 || p.st.multi)) { const c = consts[loc]; g.vertexAttrib4f(loc, c[0], c[1], c[2] ?? 0, c[3] ?? 1); }
    g.bufferData(g.ELEMENT_ARRAY_BUFFER, immIdx_.subarray(0, p.ni), g.STREAM_DRAW);
    g.drawElements(g.TRIANGLES, p.ni, g.UNSIGNED_INT, 0);
    g.bindVertexArray(null);
  }
  function drawImmediate(p) {
    tnlBind(p.st, p.progKey, p.vu, p.cull);
    if (p.page) { drawPage(p); return; }
    if (!immVao) {
      immVao = g.createVertexArray(); immBuffer = g.createBuffer(); immIndexBuffer ??= g.createBuffer();
      g.bindVertexArray(immVao);
      g.bindBuffer(g.ARRAY_BUFFER, immBuffer);
      const S = IMM * 4;
      for (const [loc, size, off] of ATTRIBS) {
        g.enableVertexAttribArray(loc); g.vertexAttribPointer(loc, size, g.FLOAT, false, S, off);
      }
      g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, immIndexBuffer);
    } else g.bindVertexArray(immVao);
    g.bindBuffer(g.ARRAY_BUFFER, immBuffer);
    g.bufferData(g.ARRAY_BUFFER, immData_.subarray(0, p.n * IMM), g.STREAM_DRAW);
    g.bufferData(g.ELEMENT_ARRAY_BUFFER, immIdx_.subarray(0, p.ni), g.STREAM_DRAW);
    g.drawElements(g.TRIANGLES, p.ni, g.UNSIGNED_INT, 0);
    g.bindVertexArray(null);
    g.bindBuffer(g.ARRAY_BUFFER, vertexBuffer);
  }
  const flush = () => {
    if (imm) { const p = imm; imm = null; if (p.ni) drawImmediate(p); }
    if (!n) return;
    apply(pending);
    if (pending.multi) {
      g.bufferData(g.ARRAY_BUFFER, dataMOf().subarray(0, n * 17), g.STREAM_DRAW);
      g.vertexAttribPointer(0, 4, g.FLOAT, false, 68, 0); g.vertexAttribPointer(1, 4, g.FLOAT, false, 68, 16);
      g.vertexAttribPointer(2, 2, g.FLOAT, false, 68, 32); g.vertexAttribPointer(3, 1, g.FLOAT, false, 68, 40);
      g.enableVertexAttribArray(5); g.vertexAttribPointer(5, 2, g.FLOAT, false, 68, 44);
      g.enableVertexAttribArray(6); g.vertexAttribPointer(6, 2, g.FLOAT, false, 68, 52);
      g.enableVertexAttribArray(7); g.vertexAttribPointer(7, 2, g.FLOAT, false, 68, 60);
      g.drawArrays(mode, 0, n);
      g.disableVertexAttribArray(5); g.disableVertexAttribArray(6); g.disableVertexAttribArray(7);
      g.vertexAttribPointer(0, 4, g.FLOAT, false, STRIDE, 0); g.vertexAttribPointer(1, 4, g.FLOAT, false, STRIDE, 16);
      g.vertexAttribPointer(2, 3, g.FLOAT, false, STRIDE, 32); g.vertexAttribPointer(3, 1, g.FLOAT, false, STRIDE, 40);
      n = 0;
      return;
    }
    g.bufferData(g.ARRAY_BUFFER, data.subarray(0, n * 11), g.STREAM_DRAW);
    const vs = pending.glsl?.vertex;
    if (vs) {
      g.bindBuffer(g.ARRAY_BUFFER, normalBuffer ??= g.createBuffer());
      g.bufferData(g.ARRAY_BUFFER, normals.subarray(0, n * 3), g.STREAM_DRAW);
      g.enableVertexAttribArray(4); g.vertexAttribPointer(4, 3, g.FLOAT, false, 0, 0);
      g.bindBuffer(g.ARRAY_BUFFER, vertexBuffer);
    }
    g.drawArrays(mode, 0, n);
    if (vs) g.disableVertexAttribArray(4);
    n = 0;
  };
  const push = (v, colour) => {
    if (v.vs) {                                // under a vertex shader: the attributes as given
      const o = n * 11; data.set(v.vs.o, o); data.set(v.vs.c, o + 4); data[o + 8] = v.vs.t[0]; data[o + 9] = v.vs.t[1]; data[o + 10] = v.vs.t[2];
      (normals ??= new Float32Array(MAXV * 3)).set(v.vs.n, n * 3); n++; return;
    }
    if (pending.multi) {
      const dataM = dataMOf(), o = n * 17, t1 = v.tex1, t2 = v.tex2, t3 = v.tex3;
      dataM.set(v.clip, o); dataM.set(colour ?? v.colour, o + 4); dataM[o + 8] = v.tex[0]; dataM[o + 9] = v.tex[1]; dataM[o + 10] = v.eyeZ;
      dataM[o + 11] = t1 ? t1[0] : 0; dataM[o + 12] = t1 ? t1[1] : 0; dataM[o + 13] = t2 ? t2[0] : 0; dataM[o + 14] = t2 ? t2[1] : 0; dataM[o + 15] = t3 ? t3[0] : 0; dataM[o + 16] = t3 ? t3[1] : 0;
      n++; return;
    }
    const o = n * 11; data.set(v.clip, o); data.set(colour ?? v.colour, o + 4); data[o + 8] = v.tex[0]; data[o + 9] = v.tex[1]; data[o + 10] = v.eyeZ; n++; };
  // gpuState builds every field from primitives in a fixed order, so field-wise equality is identity.
  const same = (a, b) => { if (!a || !b) return false; for (const f in a) if (a[f] !== b[f]) return false; return true; };
  // A state object is made again after every command that could have changed it, and most of the time
  // nothing has: of the 1,649 lists SuperTuxKart draws a frame, 68 change something.
  const sameState = (a, b) => a === b || same(a, b);
  const sameCull = (a, b) => (a === null ? b === null : b !== null && a[0] === b[0] && a[1] === b[1]);
  const sameConsts = (has, a, b) => ATTRIBS.every(([loc]) => has & (1 << loc) || sameValues(a[loc], b[loc]));
  /** The batch of primitives these join: the one pending while nothing differs and there is room, or a new one. */
  function batch(st, progKey, vu, cull, nv, ni, page, has, consts) {
    immArrays();
    const p = imm;
    if (!p || p.page !== page || !sameState(p.st, st) || p.progKey !== progKey || !sameState(p.vu, vu) || !sameCull(p.cull, cull)
      || p.n + nv > IMMV || p.ni + ni > IMMI || (page && (p.has !== has || !sameConsts(has, p.consts, consts)))) {
      flush();
      // a copy of the current values: the units' are written in place
      imm = { st, progKey, vu, cull, n: 0, ni: 0, page, has, consts: consts && Object.fromEntries(Object.entries(consts).map(([k, v]) => [k, [...v]])) };
      key = null;                                     // the next batch of transformed triangles flushes this one
    }
    return imm;
  }
  const begin = (st, m, count) => {
    if (!key || !same(st, pending) || m !== mode || n + count > MAXV) { flush(); key = true; pending = st; mode = m; }
  };
  return {
    /** What the browser answers for an implementation limit. */
    parameter: (p) => g.getParameter(p),
    /** Draw into, and read, the drawable `win` from now on; made here the first time. */
    drawable(win) {
      flush();
      if (!targets.has(win)) { targets.set(win, makeTarget(win)); delete applied.tex; }
      ({ fb: target, depth: depthTex } = targets.get(win));
      w = win.width; h = win.height;
      cur = target;
      g.bindFramebuffer(g.FRAMEBUFFER, cur);
      key = null;
    },
    dropDrawable(win) {
      const t = targets.get(win);
      if (!t) return;
      flush();
      targets.delete(win);
      g.deleteFramebuffer(t.fb); g.deleteRenderbuffer(t.colour); g.deleteTexture(t.depth);
    },
    /** The objects of another group of contexts, by the names it gave them. */
    useGroup(id) {
      if (id === group) return;
      flush();
      groupMaps.set(group, { gpuTex, texParams, gpuTex3, texParams3, gpuTexCube, cubeParams, progBuffers, fbos, renderbuffers });
      group = id;
      if (!groupMaps.has(id)) groupMaps.set(id, newMaps());
      useMaps(groupMaps.get(id));
      for (const k of ['tex', 'tex1', 'tex2', 'tex3', 'tex3D', 'texCube']) delete applied[k];
      key = null;
    },
    dropGroup(id) {
      const m = groupMaps.get(id);
      if (!m || id === group) return;
      groupMaps.delete(id);
      for (const t of [m.gpuTex, m.gpuTex3, m.gpuTexCube]) for (const tx of t.values()) g.deleteTexture(tx);
      for (const r of m.progBuffers.values()) g.deleteBuffer(r.buf);
      for (const f of m.fbos.values()) g.deleteFramebuffer(f.fb);
    },
    upload(id, t) {
      flush();
      let tx = gpuTex.get(id);
      if (!tx) { tx = g.createTexture(); gpuTex.set(id, tx); }
      g.bindTexture(g.TEXTURE_2D, tx);
      delete applied.tex;
      g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
      t.levels.forEach((L, lv) => {
        if (!L) return;
        if (!L.float) { g.texImage2D(g.TEXTURE_2D, lv, g.RGBA, L.w, L.h, 0, g.RGBA, g.UNSIGNED_BYTE, L.data); return; }
        const f = L.floats ?? Float32Array.from(L.data, (b) => b / 255);
        g.texImage2D(g.TEXTURE_2D, lv, L.float === 'half' ? g.RGBA16F : g.RGBA32F, L.w, L.h, 0, g.RGBA, g.FLOAT, f);
      });
      levelsTo(g.TEXTURE_2D, tx, t);
      key = null;
    },
    /* A cube map's six faces, every level, as one WebGL cube texture. */
    uploadCube(id, t) {
      flush();
      let tx = gpuTexCube.get(id);
      if (!tx) { tx = g.createTexture(); gpuTexCube.set(id, tx); }
      g.bindTexture(g.TEXTURE_CUBE_MAP, tx);
      g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
      t.faces.forEach((face, f) => face.levels.forEach((L, lv) => {
        if (L) g.texImage2D(g.TEXTURE_CUBE_MAP_POSITIVE_X + f, lv, g.RGBA, L.w, L.h, 0, g.RGBA, g.UNSIGNED_BYTE, L.data);
      }));
      levelsTo(g.TEXTURE_CUBE_MAP, tx, t);
      g.bindTexture(g.TEXTURE_CUBE_MAP, null);
      delete applied.texCube;
      key = null;
    },
    /*
     * A draw under ARB programs (glarb.js): gl.js's raster state applied as for any draw, then the pair's
     * GLSL program, its uniforms, its textures on WebGL units 8 and up (the fixed function's own bindings
     * stay as they are), the arrays' bytes in a vertex array object of its own, and the triangles. The fixed
     * program is bound again by the next draw that applies one.
     */
    drawProgram(st, link, uploads, attribs, consts, indices, uniforms, textures, cull) {
      flush();
      applyRaster(st);
      let p = arbProgs.get(link.key);
      if (!p) {
        const prog = g.createProgram();
        g.attachShader(prog, shader(g.VERTEX_SHADER, link.vs));
        g.attachShader(prog, shader(g.FRAGMENT_SHADER, link.fs));
        link.inputs.forEach((n, i) => g.bindAttribLocation(prog, i, `a_${n}`));
        g.linkProgram(prog);
        if (!g.getProgramParameter(prog, g.LINK_STATUS)) throw new Error(`gl: ARB program: link: ${g.getProgramInfoLog(prog)}`);
        const loc = (n) => g.getUniformLocation(prog, n);
        p = { prog, envV: loc('prism_envV'), envF: loc('prism_envF'), localV: loc('prism_localV'), localF: loc('prism_localF'),
          mats: link.matrices.map((m) => [m, loc(`prism_m_${m}`)]), tex: new Map([...link.samplers.keys()].map((u) => [u, loc(`prism_tex${u}`)])) };
        arbProgs.set(link.key, p);
      }
      g.useProgram(p.prog);
      delete applied.program;                       // the next fixed-function draw binds its program again
      if (p.envV) g.uniform4fv(p.envV, uniforms.envV);
      if (p.envF) g.uniform4fv(p.envF, uniforms.envF);
      if (p.localV && uniforms.localV) g.uniform4fv(p.localV, uniforms.localV);
      if (p.localF && uniforms.localF) g.uniform4fv(p.localF, uniforms.localF);
      for (const [m, l] of p.mats) if (l) g.uniformMatrix4fv(l, false, uniforms.matrices[m]);
      for (const t of textures) {
        const unit = 8 + t.unit, target = t.cube ? g.TEXTURE_CUBE_MAP : g.TEXTURE_2D;
        g.activeTexture(g.TEXTURE0 + unit);
        const tx = t.id ? (t.cube ? gpuTexCube : gpuTex).get(t.id) : null;
        g.bindTexture(target, tx ?? null);
        // A texture object's filters and wraps are its own, whoever sets them: the fixed function's cache of them too.
        if (tx && t.params) {
          const [mn, mg, ws, wt] = t.params, sent = t.cube ? cubeParams : texParams;
          const pk = t.cube ? `${mn},${mg},${ws},${wt},${ws}` : `${mn},${mg},${ws},${wt}`;
          if (sent.get(t.id) !== pk) {
            sent.set(t.id, pk);
            g.texParameteri(target, g.TEXTURE_MIN_FILTER, FILT[mn]); g.texParameteri(target, g.TEXTURE_MAG_FILTER, FILT[mg]);
            g.texParameteri(target, g.TEXTURE_WRAP_S, WRAP[ws]); g.texParameteri(target, g.TEXTURE_WRAP_T, WRAP[wt]);
            if (t.cube) g.texParameteri(target, g.TEXTURE_WRAP_R, WRAP[ws]);
          }
        }
        const l = p.tex.get(t.unit);
        if (l) g.uniform1i(l, unit);
      }
      g.activeTexture(g.TEXTURE0);
      if (cull) { g.enable(g.CULL_FACE); g.cullFace(cull[0]); g.frontFace(cull[1]); culling = true; }
      else if (culling) { g.disable(g.CULL_FACE); culling = false; }
      if (!arbVao) { arbVao = g.createVertexArray(); arbOn = 0; }
      g.bindVertexArray(arbVao);
      uploads.forEach((bytes, i) => { g.bindBuffer(g.ARRAY_BUFFER, arbBuffers[i] ??= g.createBuffer()); g.bufferData(g.ARRAY_BUFFER, bytes, g.STREAM_DRAW); });
      // Only the arrays the last draw left on and this one does not use are turned off (the VAO keeps them).
      let on = 0;
      for (const a of attribs) {
        g.bindBuffer(g.ARRAY_BUFFER, a.resident ? resident(a.resident) : arbBuffers[a.range]);
        if (!(arbOn & 1 << a.loc)) g.enableVertexAttribArray(a.loc);
        g.vertexAttribPointer(a.loc, a.size, a.type, a.norm, a.stride, a.offset);
        on |= 1 << a.loc;
      }
      for (let i = 0, off = arbOn & ~on; off; i++, off >>= 1) if (off & 1) g.disableVertexAttribArray(i);
      arbOn = on;
      for (const c of consts) g.vertexAttrib4fv(c.loc, c.value);
      if (indices.first !== undefined) drawRun(indices);
      else drawIndexed(g.TRIANGLES, arbIndexBuffer ??= g.createBuffer(), indices);
      g.bindVertexArray(null);
      g.bindBuffer(g.ARRAY_BUFFER, vertexBuffer);
      key = null;
    },
    /** A program buffer object's copy here gone with it. */
    dropBuffer(id) { const r = progBuffers.get(id); if (r) { g.deleteBuffer(r.buf); progBuffers.delete(id); } },
    /*
     * A draw under a GLSL program with its own attributes (glarb.js drawGeneric): the raster state and the
     * program as apply() sets them for any GLSL draw -- its uniforms, the bound texture on unit 0 -- then
     * the arrays' bytes in a vertex array object of its own, as drawProgram does.
     */
    /*
     * A wide line under a GLSL program (glarb.js drawGeneric): `segs` segments, each an instance of a
     * 4-vertex strip that the program's wide variant (glsl.js wideLineVertex) widens to `width` pixels;
     * each attribute's bytes are its near then its far endpoint's, `vb` apart, segment after segment.
     * The quads are still lines: never culled, and neither the fill's polygon offset nor its stipple.
     */
    drawWide(st0, attribs, consts, segs, textures, width) {
      const st = { ...st0, wide: true, cull: '', offset: '', stipple: '' };
      this.drawGeneric(st, [], [], [], null, textures, 'wide');
      const gp = st.glsl[gpuSlot(st.logic === 'invert', true)];
      if (!gp.loc.has('prism_lw')) gp.loc.set('prism_lw', g.getUniformLocation(gp.p, 'prism_lw'));
      const vp = g.getParameter(g.VIEWPORT);
      g.uniform3f(gp.loc.get('prism_lw'), width, vp[2], vp[3]);
      wideVao ??= g.createVertexArray();
      g.bindVertexArray(wideVao);
      for (let i = 0; i < 16; i++) g.disableVertexAttribArray(i);
      attribs.forEach((a, i) => {
        g.bindBuffer(g.ARRAY_BUFFER, wideBuffers[i] ??= g.createBuffer());
        g.bufferData(g.ARRAY_BUFFER, a.bytes, g.STREAM_DRAW);
        for (const [loc, off] of [[a.loc, 0], [a.loc + WIDE_B, a.vb]]) {
          g.enableVertexAttribArray(loc); g.vertexAttribPointer(loc, a.size, a.type, a.norm, 2 * a.vb, off); g.vertexAttribDivisor(loc, 1);
        }
      });
      for (const c of consts) { g.vertexAttrib4fv(c.loc, c.value); g.vertexAttrib4fv(c.loc + WIDE_B, c.value); }
      g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, segs);
      g.bindVertexArray(null);
      g.bindBuffer(g.ARRAY_BUFFER, vertexBuffer);
      key = null;
    },
    drawGeneric(st, uploads, attribs, consts, indices, textures = [], prim = 'triangles') {
      flush();
      apply(st);
      // Each sampler's texture at WebGL unit 8 + its GL unit (glarb.js drawGeneric), the sampler pointed there.
      const gp = st.glsl?.[gpuSlot(st.logic === 'invert', !!st.wide)];
      for (const t of gp ? textures : []) {
        const unit = 8 + t.unit, tx = t.id ? gpuTex.get(t.id) : null;
        g.activeTexture(g.TEXTURE0 + unit);
        g.bindTexture(g.TEXTURE_2D, tx ?? null);
        if (tx && t.params) {
          const [mn, mg, ws, wt] = t.params, pk = `${mn},${mg},${ws},${wt}`;
          if (texParams.get(t.id) !== pk) {
            texParams.set(t.id, pk);
            g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, FILT[mn]); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, FILT[mg]);
            g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, WRAP[ws]); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, WRAP[wt]);
          }
        }
        if (!gp.loc.has(t.name)) gp.loc.set(t.name, g.getUniformLocation(gp.p, t.name));
        const l = gp.loc.get(t.name);
        if (l) g.uniform1i(l, unit);
      }
      if (gp && textures.length) { g.activeTexture(g.TEXTURE0); delete applied.program; }
      if (prim === 'wide') return;
      genVao ??= g.createVertexArray();
      g.bindVertexArray(genVao);
      for (let i = 0; i < 16; i++) g.disableVertexAttribArray(i);
      uploads.forEach((bytes, i) => { g.bindBuffer(g.ARRAY_BUFFER, arbBuffers[i] ??= g.createBuffer()); g.bufferData(g.ARRAY_BUFFER, bytes, g.STREAM_DRAW); });
      for (const a of attribs) {
        g.bindBuffer(g.ARRAY_BUFFER, a.resident ? resident(a.resident) : arbBuffers[a.range]);
        g.enableVertexAttribArray(a.loc); g.vertexAttribPointer(a.loc, a.size, a.type, a.norm, a.stride, a.offset);
      }
      for (const c of consts) g.vertexAttrib4fv(c.loc, c.value);
      if (indices.first !== undefined) drawRun(indices);
      else drawIndexed(prim === 'lines' ? g.LINES : prim === 'points' ? g.POINTS : g.TRIANGLES, arbIndexBuffer ??= g.createBuffer(), indices);
      g.bindVertexArray(null);
      g.bindBuffer(g.ARRAY_BUFFER, vertexBuffer);
      key = null;
    },
    upload3D(id, t) {
      flush();
      let tx = gpuTex3.get(id);
      if (!tx) { tx = g.createTexture(); gpuTex3.set(id, tx); }
      g.bindTexture(g.TEXTURE_3D, tx);
      delete applied.tex3D;
      g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
      t.levels.forEach((L, lv) => { if (L) g.texImage3D(g.TEXTURE_3D, lv, g.RGBA, L.w, L.h, L.d, 0, g.RGBA, g.UNSIGNED_BYTE, L.data); });
      levelsTo(g.TEXTURE_3D, tx, t);
      key = null;
    },
    tri(a, b, c, flat, st) { begin(st, g.TRIANGLES, 3); push(a, flat); push(b, flat); push(c, flat); },
    /*
     * A primitive of the program's own arrays, transformed and lit by the fixed-function vertex shader
     * (installGL's gpuArrays): `uploads` the bytes the arrays span, `attribs` where each array is in
     * them, `consts` the current values of the arrays that are off, `indices` the triangles. Its own
     * vertex array object, so the batches' attribute setup is untouched.
     */
    drawArrays(st, progKey, vu, uploads, attribs, consts, indices, cull) {
      flush();
      tnlBind(st, progKey, vu, cull);
      tnlVao ??= g.createVertexArray();
      g.bindVertexArray(tnlVao);
      uploads.forEach((bytes, i) => { g.bindBuffer(g.ARRAY_BUFFER, tnlBuffers[i] ??= g.createBuffer()); g.bufferData(g.ARRAY_BUFFER, bytes, g.STREAM_DRAW); });
      const on = new Set();
      for (const a of attribs) {
        g.bindBuffer(g.ARRAY_BUFFER, a.resident ? resident(a.resident) : tnlBuffers[a.range]);
        g.enableVertexAttribArray(a.loc); g.vertexAttribPointer(a.loc, a.size, a.type, a.norm, a.stride, a.offset);
        on.add(a.loc);
      }
      for (const l of [1, 2, 4, 5, 6, 7]) {
        if (on.has(l)) continue;
        g.disableVertexAttribArray(l);
        if (l > 4 && !st.multi) continue;             // units 1 to 3, whose coordinates the one-unit fragment shader never reads
        const c = consts[l]; g.vertexAttrib4f(l, c[0], c[1], c[2] ?? 0, c[3] ?? 1);
      }
      if (indices.first !== undefined) drawRun(indices);
      else drawIndexed(g.TRIANGLES, tnlIndexBuffer ??= g.createBuffer(), indices);
      g.bindVertexArray(null);
      g.bindBuffer(g.ARRAY_BUFFER, vertexBuffer);
      key = null;
    },
    /*
     * One immediate-mode primitive, its vertices as recorded (installGL's recordVertex, IMM floats
     * each) and its triangles: appended to the batch while the state is the same, drawn by
     * flush() like the batches of transformed triangles.
     */
    primitive(st, progKey, vu, cull, verts, nv, tri) {
      if (nv > IMMV || tri.length > IMMI) { largePrimitive(st, progKey, vu, cull, verts, nv, tri); return; }
      const q = batch(st, progKey, vu, cull, nv, tri.length, null, 0, null);
      immData_.set(verts, q.n * IMM);
      for (let i = 0; i < tri.length; i++) immIdx_[q.ni + i] = q.n + tri[i];
      q.n += nv; q.ni += tri.length;
    },
    /** A display list's mesh (installGL's drawMesh), from its page: false when it is larger than one. */
    mesh(st, progKey, vu, cull, mesh, tri, consts) {
      if (mesh.elements.length > PAGEV || tri.length > IMMI) return false;
      if (mesh.place?.page.owner !== pages) placeMesh(mesh);     // never sent, or to a context since lost
      const { page, at } = mesh.place, q = batch(st, progKey, vu, cull, 0, tri.length, page, mesh.has, consts), ni = q.ni;
      for (let i = 0; i < tri.length; i++) immIdx_[ni + i] = at + tri[i];
      q.ni += tri.length;
      return true;
    },
    dropMesh(mesh) {
      const pg = mesh.place.page;
      mesh.place = null;
      if (pg.owner !== pages || --pg.live) return;
      if (imm?.page === pg) flush();                  // drawn before its room is written again
      pg.used = 0;
    },
    line(a, b, st) { begin(st, g.LINES, 2); push(a); push(b); },
    viewport(x, y, vw, vh) { flush(); g.viewport(x, y, vw, vh); view = [x, y, vw, vh]; },
    clear(mask, colour, depth, scissor, colorMask = [true, true, true, true], depthMask = true, stencil = null) {
      flush();
      if (scissor) { g.enable(g.SCISSOR_TEST); g.scissor(...scissor); } else g.disable(g.SCISSOR_TEST);
      g.clearColor(colour[0], colour[1], colour[2], colour[3]); g.clearDepth(depth);
      g.colorMask(colorMask[0], colorMask[1], colorMask[2], colorMask[3]); g.depthMask(depthMask);
      delete applied.scissor; delete applied.mask; delete applied.depth;
      if (stencil && (mask & 0x400)) { g.clearStencil(stencil[0]); g.stencilMask(stencil[1]); applied.stencil = 'unknown'; }
      g.clear(((mask & 0x4000) ? g.COLOR_BUFFER_BIT : 0) | ((mask & 0x100) ? g.DEPTH_BUFFER_BIT : 0) | (stencil && (mask & 0x400) ? g.STENCIL_BUFFER_BIT : 0));
      key = null;
    },
    /** The depth of a rectangle, bottom row first, as GL_FLOAT values in [0, 1]. */
    readDepth(x, y, rw, rh) {
      flush();
      if (probeSize !== `${rw}x${rh}`) {
        probeSize = `${rw}x${rh}`;
        probeTarget ??= g.createFramebuffer(); probeColour ??= g.createRenderbuffer(); probeVao ??= g.createVertexArray();
        g.bindRenderbuffer(g.RENDERBUFFER, probeColour);
        g.renderbufferStorage(g.RENDERBUFFER, g.RGBA8, rw, rh);
        g.bindFramebuffer(g.FRAMEBUFFER, probeTarget);
        g.framebufferRenderbuffer(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.RENDERBUFFER, probeColour);
      }
      g.bindFramebuffer(g.FRAMEBUFFER, probeTarget);
      g.disable(g.DEPTH_TEST); g.disable(g.BLEND); g.disable(g.SCISSOR_TEST); g.disable(g.STENCIL_TEST); g.disable(g.POLYGON_OFFSET_FILL);
      if (culling) { g.disable(g.CULL_FACE); culling = false; }   // a vertex shader's; the next batch sets it again
      g.colorMask(true, true, true, true);
      g.viewport(0, 0, rw, rh);
      g.useProgram(probe);
      g.activeTexture(g.TEXTURE1); g.bindTexture(g.TEXTURE_2D, depthTex);
      g.uniform1i(probeDepth, 1); g.uniform2i(probeOrigin, x, y);
      g.bindVertexArray(probeVao);
      g.drawArrays(g.TRIANGLES, 0, 3);
      const px = new Uint8Array(rw * rh * 4);
      g.readPixels(0, 0, rw, rh, g.RGBA, g.UNSIGNED_BYTE, px);
      // Back to the program's framebuffer and state: the next batch sets all of it again.
      g.bindVertexArray(null);
      g.bindTexture(g.TEXTURE_2D, null); g.activeTexture(g.TEXTURE0);
      g.useProgram(prog);
      g.bindFramebuffer(g.FRAMEBUFFER, cur);
      g.viewport(...view);
      key = null; applied = { program: 'fixed' }; U = U0; curRec = fixedRec; U = U0;
      const out = new Float32Array(rw * rh);
      for (let i = 0; i < rw * rh; i++) out[i] = (px[4 * i] | (px[4 * i + 1] << 8) | (px[4 * i + 2] << 16)) / 16777215;
      return out;
    },
    /**
     * The frame as an ImageBitmap, for a page to draw: the program's framebuffer blitted to the
     * canvas's own and taken from it, with nothing read back. The scissor would clip the blit, so it
     * is off for it and forgotten.
     */
    present() {
      flush();
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      g.disable(g.SCISSOR_TEST); delete applied.scissor;
      g.bindFramebuffer(g.READ_FRAMEBUFFER, target);
      g.bindFramebuffer(g.DRAW_FRAMEBUFFER, null);
      g.blitFramebuffer(0, 0, w, h, 0, 0, w, h, g.COLOR_BUFFER_BIT, g.NEAREST);
      g.bindFramebuffer(g.FRAMEBUFFER, cur);
      key = null;
      return canvas.transferToImageBitmap();
    },
    /** Bytes into the current framebuffer's rectangle (x, y, rw, rh), from rows `stride` pixels wide. */
    write(rgba, x, y, rw, rh, stride) {
      flush();
      const sub = new Uint8Array(rw * rh * 4);
      for (let j = 0; j < rh; j++) sub.set(rgba.subarray(((y + j) * stride + x) * 4, ((y + j) * stride + x + rw) * 4), j * rw * 4);
      writeTex ??= g.createTexture(); writeFb ??= g.createFramebuffer();
      g.bindTexture(g.TEXTURE_2D, writeTex);
      g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, rw, rh, 0, g.RGBA, g.UNSIGNED_BYTE, sub);
      g.bindFramebuffer(g.READ_FRAMEBUFFER, writeFb);
      g.framebufferTexture2D(g.READ_FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, writeTex, 0);
      g.bindFramebuffer(g.DRAW_FRAMEBUFFER, cur);
      g.disable(g.SCISSOR_TEST); delete applied.scissor;
      g.colorMask(true, true, true, true); delete applied.mask;
      g.blitFramebuffer(0, 0, rw, rh, x, y, x + rw, y + rh, g.COLOR_BUFFER_BIT, g.NEAREST);
      g.bindFramebuffer(g.FRAMEBUFFER, cur);
      delete applied.tex;
      key = null;
    },
    /** A framebuffer's colour (0 the window's), bottom row first, as GL's own is. */
    read(id = 0, rw = w, rh = h) {
      flush();
      const px = new Uint8Array(rw * rh * 4);
      g.bindFramebuffer(g.READ_FRAMEBUFFER, id ? fbos.get(id).fb : target);
      g.readPixels(0, 0, rw, rh, g.RGBA, g.UNSIGNED_BYTE, px);
      g.bindFramebuffer(g.READ_FRAMEBUFFER, cur);
      return px;
    },
    /*
     * Draw into a framebuffer object (installGL's fboSpec) or, with null, into the window's: its
     * colour a texture's level (the WebGL texture of the same id) or a renderbuffer, its depth and
     * stencil renderbuffers, each made here at the size and format the program gave.
     */
    framebuffer(spec) {
      flush();
      if (!spec) cur = target;
      else {
        let fo = fbos.get(spec.id);
        if (!fo) { fo = { fb: g.createFramebuffer() }; fbos.set(spec.id, fo); }
        g.bindFramebuffer(g.FRAMEBUFFER, fo.fb);
        if (spec.color?.tex) g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, gpuTex.get(spec.color.tex), spec.color.level);
        else g.framebufferRenderbuffer(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.RENDERBUFFER, spec.color ? renderbuffer(spec.color.rb, g.RGBA8) : null);
        const ds = spec.depth && spec.stencil && spec.depth.id === spec.stencil.id;
        if (ds) g.framebufferRenderbuffer(g.FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, renderbuffer(spec.depth, g.DEPTH24_STENCIL8));
        else {
          g.framebufferRenderbuffer(g.FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, null);
          g.framebufferRenderbuffer(g.FRAMEBUFFER, g.DEPTH_ATTACHMENT, g.RENDERBUFFER, spec.depth ? renderbuffer(spec.depth, g.DEPTH_COMPONENT24) : null);
          g.framebufferRenderbuffer(g.FRAMEBUFFER, g.STENCIL_ATTACHMENT, g.RENDERBUFFER, spec.stencil ? renderbuffer(spec.stencil, g.STENCIL_INDEX8) : null);
        }
        cur = fo.fb;
        // A texture left bound to a unit the program samples is a FEEDBACK LOOP to WebGL when it is also
        // the attachment, and every draw fails -- even one that does not texture (the sampler is there).
        // So the units are emptied; the next textured batch binds what it samples.
        for (const u of [0, 2, 3, 4]) { g.activeTexture(g.TEXTURE0 + u); g.bindTexture(g.TEXTURE_2D, null); }
        g.activeTexture(g.TEXTURE0);
        delete applied.tex; delete applied.tex1; delete applied.tex2; delete applied.tex3;
      }
      g.bindFramebuffer(g.FRAMEBUFFER, cur);
      key = null;
    },
    blit(readId, drawId, c, mask, filter) {
      flush();
      g.bindFramebuffer(g.READ_FRAMEBUFFER, readId ? fbos.get(readId).fb : target);
      g.bindFramebuffer(g.DRAW_FRAMEBUFFER, drawId ? fbos.get(drawId).fb : target);
      g.blitFramebuffer(c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7], mask, filter);
      g.bindFramebuffer(g.FRAMEBUFFER, cur);
      key = null;
    },
    /** A GPU-owned 2D texture's level range, changed with no upload to carry it. */
    levelRange(id, t) {
      flush();
      g.bindTexture(g.TEXTURE_2D, gpuTex.get(id));
      levelsTo(g.TEXTURE_2D, gpuTex.get(id), t);
      delete applied.tex;
      key = null;
    },
    generateMipmap(id, t) {
      flush();
      g.bindTexture(g.TEXTURE_2D, gpuTex.get(id));
      setLevels(g.TEXTURE_2D, gpuTex.get(id), t.baseLevel, t.maxLevel);
      g.generateMipmap(g.TEXTURE_2D);
      delete applied.tex;
      key = null;
    },
    texSubImage(id, level, x, y, sw, sh, rgba) {
      flush();
      g.bindTexture(g.TEXTURE_2D, gpuTex.get(id));
      g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
      g.texSubImage2D(g.TEXTURE_2D, level, x, y, sw, sh, g.RGBA, rgba instanceof Float32Array ? g.FLOAT : g.UNSIGNED_BYTE, rgba);   // a float texture takes floats
      delete applied.tex;
      key = null;
    },
    /** A framebuffer's rectangle as a texture's level, made (or remade) on the GPU. */
    copyTexImage(id, level, x, y, cw, ch, readId) {
      flush();
      let tx = gpuTex.get(id);
      if (!tx) { tx = g.createTexture(); gpuTex.set(id, tx); }
      g.bindFramebuffer(g.READ_FRAMEBUFFER, readId ? fbos.get(readId).fb : target);
      g.bindTexture(g.TEXTURE_2D, tx);
      g.copyTexImage2D(g.TEXTURE_2D, level, g.RGBA, x, y, cw, ch, 0);
      g.bindFramebuffer(g.READ_FRAMEBUFFER, cur);
      delete applied.tex;
      key = null;
    },
    /** The window's depths into a float texture's level, in the components `to` marks, 0 in the other colours and 1 in alpha. */
    copyDepth(id, level, xo, yo, x, y, cw, ch, to) {
      flush();
      if (!depthCopy) {
        depthCopy = { prog: g.createProgram(), fb: g.createFramebuffer(), vao: g.createVertexArray() };
        g.attachShader(depthCopy.prog, shader(g.VERTEX_SHADER, `#version 300 es
void main() { vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); gl_Position = vec4(p, 0.0, 1.0); }`));
        g.attachShader(depthCopy.prog, shader(g.FRAGMENT_SHADER, `#version 300 es
precision highp float; precision highp int;
uniform highp sampler2D depth; uniform ivec2 origin; uniform vec4 to; out vec4 o;
void main() { o = mix(vec4(0.0, 0.0, 0.0, 1.0), vec4(texelFetch(depth, origin + ivec2(gl_FragCoord.xy), 0).r), to); }`));
        g.linkProgram(depthCopy.prog);
        if (!g.getProgramParameter(depthCopy.prog, g.LINK_STATUS)) throw new Error(`gl: link: ${g.getProgramInfoLog(depthCopy.prog)}`);
        for (const n of ['depth', 'origin', 'to']) depthCopy[n] = g.getUniformLocation(depthCopy.prog, n);
      }
      g.bindFramebuffer(g.FRAMEBUFFER, depthCopy.fb);
      g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, gpuTex.get(id), level);
      if (g.checkFramebufferStatus(g.FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) throw new Error('gl: this browser cannot draw into a float texture (EXT_color_buffer_float)');
      g.disable(g.DEPTH_TEST); g.disable(g.BLEND); g.disable(g.SCISSOR_TEST); g.disable(g.STENCIL_TEST); g.disable(g.POLYGON_OFFSET_FILL);
      if (culling) { g.disable(g.CULL_FACE); culling = false; }
      g.colorMask(true, true, true, true);
      g.viewport(xo, yo, cw, ch);
      g.useProgram(depthCopy.prog);
      g.activeTexture(g.TEXTURE1); g.bindTexture(g.TEXTURE_2D, depthTex);
      g.uniform1i(depthCopy.depth, 1); g.uniform2i(depthCopy.origin, x - xo, y - yo); g.uniform4f(depthCopy.to, ...to);
      g.bindVertexArray(depthCopy.vao);
      g.drawArrays(g.TRIANGLES, 0, 3);
      // Back to the program's framebuffer and state, as readDepth leaves them.
      g.bindVertexArray(null);
      g.bindTexture(g.TEXTURE_2D, null); g.activeTexture(g.TEXTURE0);
      g.useProgram(prog);
      g.bindFramebuffer(g.FRAMEBUFFER, cur);
      g.viewport(...view);
      key = null; applied = { program: 'fixed' }; U = U0; curRec = fixedRec;
    },
    copyTexSubImage(id, level, xo, yo, x, y, cw, ch, readId) {
      flush();
      g.bindFramebuffer(g.READ_FRAMEBUFFER, readId ? fbos.get(readId).fb : target);
      g.bindTexture(g.TEXTURE_2D, gpuTex.get(id));
      g.copyTexSubImage2D(g.TEXTURE_2D, level, xo, yo, x, y, cw, ch);
      g.bindFramebuffer(g.READ_FRAMEBUFFER, cur);
      delete applied.tex;
      key = null;
    },
    /** A texture's level read back, RGBA bytes (or floats), its first row first. */
    readTexture(id, level, tw, th, floats = false) {
      flush();
      const px = new (floats ? Float32Array : Uint8Array)(tw * th * 4), fb = g.createFramebuffer();
      g.bindFramebuffer(g.READ_FRAMEBUFFER, fb);
      g.framebufferTexture2D(g.READ_FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, gpuTex.get(id), level);
      g.pixelStorei(g.PACK_ALIGNMENT, 1);
      g.readPixels(0, 0, tw, th, g.RGBA, floats ? g.FLOAT : g.UNSIGNED_BYTE, px);
      g.bindFramebuffer(g.READ_FRAMEBUFFER, cur);
      g.deleteFramebuffer(fb);
      return px;
    },
    get lost() { return lost || !!g.isContextLost?.(); },
    /** For a test: take the context away, as the GPU would (WEBGL_lose_context). */
    lose() { g.getExtension('WEBGL_lose_context')?.loseContext(); lost = true; },
  };
}

/** The builtin signatures, from headers-gl.js. */
export function glBuiltins(T) {
  const I = T.INT, U = T.UINT, V = T.VOID, F = T.FLOAT, D = T.DOUBLE, P = T.ptr(T.CHAR);
  const f = (ret, ...params) => ({ ret, params });
  const immediate = {};
  for (const { name, family, n, t, v } of immediateForms()) {
    const multi = family === 'glMultiTexCoord' ? [U] : [];
    immediate[name] = f(V, ...multi, ...(v ? [P] : Array(n).fill(T[IMM_TYPES[t][0]])));
  }
  return {
    ...immediate,
    glActiveTexture: f(V, U), glClientActiveTexture: f(V, U),
    glClear: f(V, U), glClearColor: f(V, F, F, F, F), glEnable: f(V, U), glDisable: f(V, U),
    glShadeModel: f(V, U), glCullFace: f(V, U), glFrontFace: f(V, U), glViewport: f(V, I, I, I, I),
    glDepthFunc: f(V, U), glDepthMask: f(V, U), glDepthRange: f(V, D, D), glClearDepth: f(V, D), glDepthRangef: f(V, F, F), glClearDepthf: f(V, F),
    glGetShaderPrecisionFormat: f(V, U, U, P, P), glReleaseShaderCompiler: f(V), glShaderBinary: f(V, I, P, U, P, I), glAlphaFunc: f(V, U, F), glBlendFunc: f(V, U, U), glBlendFuncSeparate: f(V, U, U, U, U), glBlendEquation: f(V, U), glBlendEquationSeparate: f(V, U, U),
    glMatrixMode: f(V, U), glLoadIdentity: f(V), glLoadMatrixf: f(V, P), glPushMatrix: f(V), glPopMatrix: f(V), glPushAttrib: f(V, U), glPopAttrib: f(V), glPushClientAttrib: f(V, U), glPopClientAttrib: f(V),
    glTranslatef: f(V, F, F, F), glRotatef: f(V, F, F, F, F), glScalef: f(V, F, F, F),
    glFrustum: f(V, D, D, D, D, D, D), glOrtho: f(V, D, D, D, D, D, D), glGetFloatv: f(V, U, P),
    glColorMask: f(V, U, U, U, U), glPolygonOffset: f(V, F, F), glClipPlane: f(V, U, P), glLineWidth: f(V, F),
    glStencilFunc: f(V, U, I, U), glStencilOp: f(V, U, U, U), glStencilMask: f(V, U), glClearStencil: f(V, I),
    glStencilFuncSeparate: f(V, U, U, I, U), glStencilOpSeparate: f(V, U, U, U, U), glStencilMaskSeparate: f(V, U, U),
    glGetUniformfv: f(V, U, I, P), glGetUniformiv: f(V, U, I, P),
    glGetVertexAttribfv: f(V, U, U, P), glGetVertexAttribiv: f(V, U, U, P), glGetVertexAttribPointerv: f(V, U, U, P),
    glTexParameterfv: f(V, U, U, P), glGetIntegerv: f(V, U, P), glDrawElements: f(V, U, I, U, P),
    glBegin: f(V, U), glEnd: f(V), glVertex3f: f(V, F, F, F), glVertex3fv: f(V, P), glVertex2f: f(V, F, F),
    glNormal3f: f(V, F, F, F), glColor3f: f(V, F, F, F), glColor4f: f(V, F, F, F, F), glColor4fv: f(V, P), glColor3ubv: f(V, P),
    glTexCoord2f: f(V, F, F), glTexCoord2fv: f(V, P),
    glMultMatrixf: f(V, P), glMultMatrixd: f(V, P), glLoadMatrixd: f(V, P), glTexCoord2d: f(V, D, D), glTexCoord2dv: f(V, P),
    glColor3dv: f(V, P), glColor4dv: f(V, P), glVertex2dv: f(V, P), glVertex3dv: f(V, P), glNormal3fv: f(V, P),
    glColor3d: f(V, D, D, D), glColor3ub: f(V, T.UCHAR, T.UCHAR, T.UCHAR), glVertex2i: f(V, I, I), glVertex2d: f(V, D, D), glVertex3d: f(V, D, D, D),
    glTranslated: f(V, D, D, D), glScaled: f(V, D, D, D), glRotated: f(V, D, D, D, D), glGetDoublev: f(V, U, P), glDrawArrays: f(V, U, I, I),
    glBitmap: f(V, I, I, F, F, F, F, P), glRectf: f(V, F, F, F, F),
    glAccum: f(V, U, F), glClearAccum: f(V, F, F, F, F), glListBase: f(V, U), glCallLists: f(V, I, U, P), glLineStipple: f(V, I, T.USHORT), glPolygonStipple: f(V, P),
    glDrawPixels: f(V, I, I, U, U, P), glCopyPixels: f(V, I, I, I, I, U), glPixelZoom: f(V, F, F), glTexImage1D: f(V, U, I, I, I, I, U, U, P),
    glMap1f: f(V, U, F, F, I, I, P), glMap1d: f(V, U, D, D, I, I, P), glMap2f: f(V, U, F, F, I, I, F, F, I, I, P), glMap2d: f(V, U, D, D, I, I, D, D, I, I, P),
    glMapGrid1f: f(V, I, F, F), glMapGrid1d: f(V, I, D, D), glMapGrid2f: f(V, I, F, F, I, F, F), glMapGrid2d: f(V, I, D, D, I, D, D),
    glEvalCoord1f: f(V, F), glEvalCoord1d: f(V, D), glEvalCoord2f: f(V, F, F), glEvalCoord2d: f(V, D, D),
    glEvalCoord1fv: f(V, P), glEvalCoord1dv: f(V, P), glEvalCoord2fv: f(V, P), glEvalCoord2dv: f(V, P),
    glEvalPoint1: f(V, I), glEvalPoint2: f(V, I, I), glEvalMesh1: f(V, U, I, I), glEvalMesh2: f(V, U, I, I, I, I), glRecti: f(V, I, I, I, I), glRects: f(V, T.SHORT, T.SHORT, T.SHORT, T.SHORT), glRectd: f(V, D, D, D, D),
    glRectfv: f(V, P, P), glRectiv: f(V, P, P), glRectsv: f(V, P, P), glRectdv: f(V, P, P), glLightf: f(V, U, U, F), glMaterialf: f(V, U, U, F),
    glColorMaterial: f(V, U, U), glPixelStorei: f(V, U, I), glPixelTransferf: f(V, U, F), glPixelTransferi: f(V, U, I), glLogicOp: f(V, U), glTexSubImage1D: f(V, U, I, I, I, U, U, P), glTexGeni: f(V, U, U, I), glTexGenf: f(V, U, U, F), glPrioritizeTextures: f(V, I, P, P), glTexGenfv: f(V, U, U, P), glNormalPointer: f(V, U, I, P),
    glGetBooleanv: f(V, U, P), glGetTexLevelParameteriv: f(V, U, I, U, P), glGetTexLevelParameterfv: f(V, U, I, U, P),
    glLightfv: f(V, U, U, P), glMaterialfv: f(V, U, U, P),
    glLightModelfv: f(V, U, P), glLightModelf: f(V, U, F), glLightModeli: f(V, U, I), glIsTexture: f(U, U),
    glFogf: f(V, U, F), glFogi: f(V, U, I), glFogfv: f(V, U, P),
    glBindTexture: f(V, U, U), glTexParameterf: f(V, U, U, F), glTexEnvf: f(V, U, U, F), glTexEnvfv: f(V, U, U, P), glTexParameteri: f(V, U, U, I), glTexEnvi: f(V, U, U, I), glGetTexEnviv: f(V, U, U, P),
    glTexImage2D: f(V, U, I, I, I, I, I, U, U, P), glTexSubImage2D: f(V, U, I, I, I, I, I, U, U, P),
    glCompressedTexImage2D: f(V, U, I, U, I, I, I, I, P), glCompressedTexSubImage2D: f(V, U, I, I, I, I, I, U, I, P),
    glTexImage3D: f(V, U, I, I, I, I, I, I, U, U, P), glTexSubImage3D: f(V, U, I, I, I, I, I, I, I, U, U, P),
    glCopyTexSubImage2D: f(V, U, I, I, I, I, I, I, I), glCopyTexImage2D: f(V, U, I, U, I, I, I, I, I),
    glReadPixels: f(V, I, I, I, I, U, U, P), glPolygonMode: f(V, U, U), glHint: f(V, U, U),
    glDrawBuffer: f(V, U), glReadBuffer: f(V, U),
    ...Object.fromEntries(['', 'EXT'].flatMap((x) => [
      [`glGenFramebuffers${x}`, f(V, I, P)], [`glDeleteFramebuffers${x}`, f(V, I, P)], [`glIsFramebuffer${x}`, f(U, U)], [`glBindFramebuffer${x}`, f(V, U, U)],
      [`glFramebufferTexture2D${x}`, f(V, U, U, U, U, I)], [`glFramebufferRenderbuffer${x}`, f(V, U, U, U, U)], [`glCheckFramebufferStatus${x}`, f(U, U)], [`glGetFramebufferAttachmentParameteriv${x}`, f(V, U, U, U, P)],
      [`glGenRenderbuffers${x}`, f(V, I, P)], [`glDeleteRenderbuffers${x}`, f(V, I, P)], [`glIsRenderbuffer${x}`, f(U, U)], [`glBindRenderbuffer${x}`, f(V, U, U)],
      [`glRenderbufferStorage${x}`, f(V, U, U, I, I)], [`glGenerateMipmap${x}`, f(V, U)], [`glBlitFramebuffer${x}`, f(V, I, I, I, I, I, I, I, I, U, U)],
    ])),
    glScissor: f(V, I, I, I, I), glPointSize: f(V, F), glColor3fv: f(V, P), glColor4ubv: f(V, P),
    glEnableClientState: f(V, U), glDisableClientState: f(V, U), glVertexPointer: f(V, I, U, I, P), glInterleavedArrays: f(V, U, I, P),
    glColorPointer: f(V, I, U, I, P), glTexCoordPointer: f(V, I, U, I, P), glArrayElement: f(V, I), glLockArraysEXT: f(V, I, I), glUnlockArraysEXT: f(V),
    // ARB_vertex_buffer_object, ARB_multitexture, ARB_point_parameters: by their ARB names, as GetProcAddress hands them out.
    glColor4ub: f(V, U, U, U, U), glIsEnabled: f(U, U), glGetMaterialfv: f(V, U, U, P),
    // ARB_vertex_program / ARB_fragment_program (glarb.js)
    glProgramStringARB: f(V, U, U, I, P), glBindProgramARB: f(V, U, U), glGenProgramsARB: f(V, I, P), glDeleteProgramsARB: f(V, I, P),
    glIsProgramARB: f(U, U), glGetProgramivARB: f(V, U, U, P),
    glProgramEnvParameter4fARB: f(V, U, U, F, F, F, F), glProgramEnvParameter4fvARB: f(V, U, U, P),
    glProgramEnvParameter4dARB: f(V, U, U, D, D, D, D), glProgramEnvParameter4dvARB: f(V, U, U, P),
    glProgramLocalParameter4fARB: f(V, U, U, F, F, F, F), glProgramLocalParameter4fvARB: f(V, U, U, P),
    glProgramLocalParameter4dARB: f(V, U, U, D, D, D, D), glProgramLocalParameter4dvARB: f(V, U, U, P),
    glGetProgramEnvParameterfvARB: f(V, U, U, P), glGetProgramLocalParameterfvARB: f(V, U, U, P),
    glVertexAttribPointerARB: f(V, U, I, U, U, I, P), glEnableVertexAttribArrayARB: f(V, U), glDisableVertexAttribArrayARB: f(V, U),
    glVertexAttrib4fARB: f(V, U, F, F, F, F), glVertexAttrib4fvARB: f(V, U, P),
    glVertexAttrib1fARB: f(V, U, F), glVertexAttrib2fARB: f(V, U, F, F), glVertexAttrib3fARB: f(V, U, F, F, F),
    glVertexAttrib1fvARB: f(V, U, P), glVertexAttrib2fvARB: f(V, U, P), glVertexAttrib3fvARB: f(V, U, P),
    glVertexAttrib1f: f(V, U, F), glVertexAttrib2f: f(V, U, F, F), glVertexAttrib3f: f(V, U, F, F, F), glVertexAttrib4f: f(V, U, F, F, F, F),
    glVertexAttrib1fv: f(V, U, P), glVertexAttrib2fv: f(V, U, P), glVertexAttrib3fv: f(V, U, P), glVertexAttrib4fv: f(V, U, P),
    glGenBuffersARB: f(V, I, P), glBindBufferARB: f(V, U, U), glBufferDataARB: f(V, U, I, P, U), glBufferSubDataARB: f(V, U, I, I, P),
    glDeleteBuffersARB: f(V, I, P), glIsBufferARB: f(U, U), glActiveTextureARB: f(V, U), glClientActiveTextureARB: f(V, U),
    // GL 1.5's buffers and GL 2.0's shaders by their core names, as glext.h declares them (GLEW's programs call them so).
    glBindBuffer: f(V, U, U), glDeleteBuffers: f(V, I, P), glGenBuffers: f(V, I, P), glIsBuffer: f(T.UCHAR, U),
    glBufferData: f(V, U, I, P, U), glBufferSubData: f(V, U, I, I, P),
    glAttachShader: f(V, U, U), glBindAttribLocation: f(V, U, U, P), glCompileShader: f(V, U), glCreateProgram: f(U), glCreateShader: f(U, U),
    glDeleteProgram: f(V, U), glDeleteShader: f(V, U), glDetachShader: f(V, U, U),
    glGetAttachedShaders: f(V, U, I, P, P), glGetBufferParameteriv: f(V, U, U, P), glGetBufferParameterivARB: f(V, U, U, P),
    glGetRenderbufferParameteriv: f(V, U, U, P), glBlendColor: f(V, F, F, F, F), glSampleCoverage: f(V, F, T.UCHAR),
    glDisableVertexAttribArray: f(V, U), glEnableVertexAttribArray: f(V, U), glGetAttribLocation: f(I, U, P),
    glGetProgramiv: f(V, U, U, P), glGetProgramInfoLog: f(V, U, I, P, P), glGetShaderiv: f(V, U, U, P), glGetShaderInfoLog: f(V, U, I, P, P),
    glGetShaderSource: f(V, U, I, P, P), glGetUniformLocation: f(I, U, P), glIsProgram: f(T.UCHAR, U), glIsShader: f(T.UCHAR, U),
    glLinkProgram: f(V, U), glShaderSource: f(V, U, I, P, P), glUseProgram: f(V, U), glValidateProgram: f(V, U),
    glUniform1f: f(V, I, F), glUniform2f: f(V, I, F, F), glUniform3f: f(V, I, F, F, F), glUniform4f: f(V, I, F, F, F, F),
    glUniform1i: f(V, I, I), glUniform2i: f(V, I, I, I), glUniform3i: f(V, I, I, I, I), glUniform4i: f(V, I, I, I, I, I),
    glUniform1fv: f(V, I, I, P), glUniform2fv: f(V, I, I, P), glUniform3fv: f(V, I, I, P), glUniform4fv: f(V, I, I, P),
    glUniform1iv: f(V, I, I, P), glUniform2iv: f(V, I, I, P), glUniform3iv: f(V, I, I, P), glUniform4iv: f(V, I, I, P),
    glUniformMatrix2fv: f(V, I, I, U, P), glUniformMatrix3fv: f(V, I, I, U, P), glUniformMatrix4fv: f(V, I, I, U, P),
    glVertexAttribPointer: f(V, U, I, U, U, I, P),
    glPointParameterfARB: f(V, U, F), glPointParameterfvARB: f(V, U, P),
    glDeleteTextures: f(V, I, P), glGenTextures: f(V, I, P), glGetError: f(U),
    glRenderMode: f(I, U), glSelectBuffer: f(V, I, P), glFeedbackBuffer: f(V, I, U, P),
    glInitNames: f(V), glLoadName: f(V, U), glPushName: f(V, U), glPopName: f(V), glPassThrough: f(V, F),
    glGenLists: f(U, I), glNewList: f(V, U, U), glEndList: f(V), glCallList: f(V, U), glDeleteLists: f(V, U, I), glIsList: f(T.UCHAR, U),
    glGetString: f(P, U), glFinish: f(V), glFlush: f(V), glXGetCurrentContext: f(P),
    // GL 1.1's colour index and edge flag, pixel maps, integer and double setters, and its queries
    glIndexd: f(V, D), glIndexf: f(V, F), glIndexi: f(V, I), glIndexs: f(V, T.SHORT), glIndexub: f(V, T.UCHAR),
    glIndexdv: f(V, P), glIndexfv: f(V, P), glIndexiv: f(V, P), glIndexsv: f(V, P), glIndexubv: f(V, P),
    glClearIndex: f(V, F), glIndexMask: f(V, U), glEdgeFlag: f(V, T.UCHAR), glEdgeFlagv: f(V, P),
    glPixelMapfv: f(V, U, I, P), glPixelMapuiv: f(V, U, I, P), glPixelMapusv: f(V, U, I, P),
    glGetPixelMapfv: f(V, U, P), glGetPixelMapuiv: f(V, U, P), glGetPixelMapusv: f(V, U, P),
    glTexGend: f(V, U, U, D), glTexGendv: f(V, U, U, P), glTexGeniv: f(V, U, U, P), glLighti: f(V, U, U, I), glLightiv: f(V, U, U, P),
    glMateriali: f(V, U, U, I), glMaterialiv: f(V, U, U, P), glLightModeliv: f(V, U, P), glFogiv: f(V, U, P),
    glTexEnviv: f(V, U, U, P), glTexParameteriv: f(V, U, U, P), glPixelStoref: f(V, U, F),
    glGetLightfv: f(V, U, U, P), glGetLightiv: f(V, U, U, P), glGetMaterialiv: f(V, U, U, P),
    glGetTexParameterfv: f(V, U, U, P), glGetTexParameteriv: f(V, U, U, P), glGetTexEnvfv: f(V, U, U, P),
    glGetTexGenfv: f(V, U, U, P), glGetTexGeniv: f(V, U, U, P), glGetTexGendv: f(V, U, U, P),
    glGetMapfv: f(V, U, U, P), glGetMapiv: f(V, U, U, P), glGetMapdv: f(V, U, U, P),
    glGetClipPlane: f(V, U, P), glGetPolygonStipple: f(V, P), glGetTexImage: f(V, U, I, U, U, P), glAreTexturesResident: f(T.UCHAR, I, P, P),
  };
}
