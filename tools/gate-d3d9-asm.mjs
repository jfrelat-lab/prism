// gate-d3d9-asm.mjs — Direct3D 9 shader BYTECODE through src/env/sm9.js and src/env/d3d9.js, held
// pixel for pixel to two Direct3D 9 implementations running the same bytecode: Wine's own (wined3d, on
// Mesa's llvmpipe through OpenGL) and DXVK's (on Mesa's lavapipe through Vulkan), two separate lineages.
//
// Each case is a shader in D3D9 assembly. `--capture-wine` has tools/oracle/d3d9ref.c assemble it with
// Wine's D3DXAssembleShader in the oracle container, draw it (a full-screen quad on an 8x8 X8R8G8B8
// back buffer, as gate-hlsl), and keep both the bytecode and the pixels in goldens/d3d9-asm.json. A
// normal run hands PRISM that same bytecode, as a program would hand it to CreatePixelShader, draws,
// and compares (within one step of 255) with each. They are the semantics here: the cases need no expected values
// of their own, only inputs that vary across the 64 pixels (from vPos) so that signs, zeros and ranges
// are all met, and results mapped into [0, 1] so the back buffer keeps them. Alpha is not stored, so
// each case shows three results. Where Wine 8.0's d3d9 is itself wrong, a case says why (`notWine`) and is
// held to values worked out here (`want`) and to DXVK, Wine serving only as the assembler; where DXVK
// 1.10.3 is (`notDxvk`), it is left out. Constants read through a0 or aL come from SetVertexShaderConstantF
// (`consts` sets both stages), not from def: whether def reaches a relative read is where the two differ.
// DXVK 1.10.3 (x32/d3d9.dll from its release, unpacked at /opt/dxvk in the container) is loaded by name
// (d3d9ref -dll) in a Wine prefix of its own.
// In a headless Chrome (WebGL2 on SwiftShader), as gate-hlsl.
//
//   node tools/gate-d3d9-asm.mjs                 SKIP when no Chrome is found (PRISM_CHROME=<path> names one)
//   node tools/gate-d3d9-asm.mjs --capture-wine  assembles and draws the reference again in the oracle container first
//   node tools/gate-d3d9-asm.mjs --verbose       prints both images of a case that fails
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GOLDEN = join(ROOT, 'goldens', 'd3d9-asm.json');
let bad = 0;
const check = (ok, what, detail = '') => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}${ok ? '' : `\n        ${detail}`}`); if (!ok) bad++; };
const N = 8;
const ps3 = (...l) => ['ps_3_0', ...l, ''].join('\n');

// ps_1_1 (.kkrieger's material11): no vPos, so a vs_1_1 feeds coordinates that vary across the 64 pixels -- t0 in
// [0, 1], t1 in [-1.75, 1.25] (out of range on both sides, for texcoord's clamp and texkill), and a colour.
function ps11Cases() {
  const vs = ['vs_1_1', 'dcl_position v0', 'def c0, 0.5, 0.5, 1.5, -0.25', 'mov oPos, v0', 'mad oT0, v0.xyxy, c0.x, c0.y',
    'mad oT1, v0.yxyx, c0.z, c0.w', 'mad oD0, v0.yxxy, c0.x, c0.y', ''].join('\n');
  const ps1 = (...l) => ['ps_1_1', ...l, ''].join('\n');
  return [
    { name: 'ps_1_1: texcoord (clamped, w of one), the _bx2 and _bias source modifiers', vs,
      ps: ps1('def c0, 0.5, 0.5, 0.5, 0.5', 'texcoord t0', 'texcoord t1', 'mul r1, t0_bx2, t1_bias', 'mad r0, r1, c0, c0') },
    { name: 'ps_1_1: 1-x and negation, _x2 and _d2 results, _sat after the scale', vs,
      ps: ps1('def c0, 0.5, 0.5, 0.5, 0.5', 'def c1, 0.3, 0.6, 0.9, 1', 'texcoord t0', 'texcoord t1', 'add_x2 r1, 1-t0, -c1',
        'mul_d2 r1, r1, t1', 'mad_sat r0, r1, c0, c0') },
    { name: 'ps_1_1: the range of a register -- _x4 past one, then scaled back down', vs,
      ps: ps1('def c0, 0.25, 0.25, 0.25, 0.25', 'def c1, 0.9, 0.6, 0.3, 1', 'texcoord t0', 'mul_x4 r1, t0, c1', 'mul r0, r1, c0') },
    { name: 'ps_1_1: a negative intermediate below minus one, then brought back into range', vs,
      ps: ps1('def c0, 0.25, 0.25, 0.25, 0.25', 'def c1, 0.9, 0.6, 0.3, 1', 'texcoord t0', 'mul_x4 r1, t0, -c1', 'mad r0, r1, c0, c1') },
    { name: 'ps_1_1: dp3 of _bx2 sources, lrp with the diffuse colour v0', vs,
      ps: ps1('def c1, 0.2, 0.4, 0.9, 0.7', 'def c2, 0.5, 0, 0, 0', 'def c3, 0, 1, 1, 1', 'texcoord t0', 'dp3 r1, t0_bx2, c1_bx2',
        'lrp r0, v0, t0, c1', 'mul r0, r0, c3', 'mad r0, r1, c2, r0', 'add r0, r0, c2') },
    // r0.a = x / 8 + 1/16, never the threshold 0.5 itself (where interpolation decides)
    { name: 'ps_1_1: cnd on r0.a, plain and co-issued, blue replicated into alpha', vs,
      notDxvk: 'compares in a co-issued cnd, where wined3d takes src1 whatever r0.a holds (followed here)',
      ps: ps1('def c0, 0.25, 0.25, 0.25, 0.25', 'def c1, 0.75, 0.75, 0.75, 0.75', 'def c2, 1, 0, 0, 0', 'def c3, 0, 1, 0, 0', 'def c4, 0.0625, 0.0625, 0.0625, 0.0625',
        'texcoord t0', 'texcoord t1', 'add r0.a, t0.b, c4', 'cnd t1.rgb, r0.a, c1, c0', '+mov t1.a, c0', 'mul t1, t1, c2', 'mov r1.a, c0', '+cnd r1.rgb, r0.a, c1, c0',
        'mad r0.rgb, r1, c3, t1') },
    // its own t0 (0.15 to 0.85): pixel centres sample at whole clip coordinates (the half-pixel offset), and the
    // shared t0 puts row 0 on v = 1.0 exactly, a texel edge where Wine and DXVK wrap differently
    { name: 'ps_1_1: tex on the 2x2 texture times v0, texkill on coordinate set 1, a t register overwritten', texture: true,
      vs: vs.replace('mad oT0, v0.xyxy, c0.x, c0.y', 'mad oT0, v0.xyxy, c1.x, c1.y').replace('mov oPos', 'def c1, 0.4, 0.55, 0, 0\nmov oPos'),
      ps: ps1('def c0, 0.5, 0.5, 0.5, 0.5', 'tex t0', 'texkill t1', 'mul t0, t0, v0', 'add r0, t0, c0') },
    // texbem t1, t0: t0 is the 2x2 texture's texel, (r, g) moving set 1 through stage 1's matrix (-bem). Pixel centres
    // are whole clip coordinates, so sets 0 and 1 are 0.13 + k / 10, and no moved coordinate lands on a texel edge
    // (0.55 put one on v = 0.5, where Wine and DXVK round apart)
    { name: 'ps_1_1: texbem -- stage 1 sampled at coordinate set 1 moved by the bump matrix times t0', bem: true,
      vs: vs.replace('mad oT0, v0.xyxy, c0.x, c0.y', 'mad oT0, v0.xyxy, c1.x, c1.y\nmad oT1, v0.xyxy, c1.x, c1.y').replace('mad oT1, v0.yxyx, c0.z, c0.w', '')
        .replace('mov oPos', 'def c1, 0.4, 0.53, 0, 0\nmov oPos'),
      ps: ps1('def c0, 0.5, 0.5, 0.5, 0.5', 'tex t0', 'texbem t1, t0', 'mad r0, t1, c0, c0') },
    { name: 'ps_1_1: a def above one', vs,
      ps: ps1('def c0, 0.25, 0.25, 0.25, 0.25', 'def c2, 2, 2, 2, 2', 'texcoord t0', 'mul r1, t0, c2', 'mul r0, r1, c0') },
    { name: 'ps_1_1: constants above one and below minus one set through SetPixelShaderConstantF', vs,
      consts: [0.25, 0.25, 0.25, 0.25, 0, 0, 0, 0, 2, -2, 0.5, 2],
      ps: ps1('texcoord t0', 'mul r1, t0, c2', 'mad r0, r1, c0, c0') },
  ];
}

// ps_1_4: t<n> read only through texld and texcrd, `phase` between dependent reads, cnd comparing each component.
function ps14Cases() {
  const vs = ['vs_1_1', 'dcl_position v0', 'def c0, 0.5, 0.5, 1.5, -0.25', 'def c1, 0.4, 0.55, 0, 0', 'mov oPos, v0', 'mad oT0, v0.xyxy, c1.x, c1.y',
    'mad oT1, v0.yxyx, c0.x, c0.y', 'mad oD0, v0.yxxy, c0.x, c0.y', ''].join('\n');
  const ps = (...l) => ['ps_1_4', ...l, ''].join('\n');
  return [
    { name: 'ps_1_4: texld from t0 and texcrd of t1 in phase 1, arithmetic with v0', vs, texture: true,
      ps: ps('def c0, 0.5, 0.5, 0.5, 0.5', 'texld r0, t0', 'texcrd r1.rgb, t1', 'mul r0, r0, v0', 'mad r0.rgb, r1, c0, r0') },
    { name: 'ps_1_4: a dependent read -- texcrd, then texld from r1 in phase 2', vs, texture: true,
      ps: ps('def c0, 0.4, 0.55, 0, 0', 'texcrd r1.rgb, t1', 'mad r1.rgb, r1, c0.x, c0.y', 'phase', 'texld r0, r1', 'mul r0, r0, v0') },
    // t1 is k / 8 at the pixel centres (whole clip coordinates), so 0.03 is added: the threshold 0.5 itself is where
    // implementations part
    { name: 'ps_1_4: cnd compares each component against 0.5', vs,
      ps: ps('def c0, 0, 0, 0, 1', 'def c1, 1, 0.75, 0.25, 1', 'def c2, 0.03, 0.03, 0.03, 0', 'texcrd r0.rgb, t1', 'add r0.rgb, r0, c2', 'mov r0.a, c0.a',
        'cnd r0, r0, c1, c0') },
  ];
}

const cases = [
  { name: 'ps_3_0 arithmetic and source modifiers: mad, max with a negated source, min with _abs, frc of negatives',
    ps: ps3('def c0, 0.125, -0.5, 0.5, 0.25', 'mul r0.xy, vPos.xy, c0.x', 'add r1, r0.xyxy, c0.y', 'mad r2.x, r1.x, r1.y, c0.z',
      'max r2.y, r1.x, -r1.y', 'min r2.z, r1_abs.x, r1.y', 'mad r3, r2, c0.z, c0.z', 'mov oC0, r3') },
  { name: 'saturate, frc, sub, a write mask with a swizzled source',
    ps: ps3('def c0, 0.25, -0.9, 0.5, 4', 'mad r0.xy, vPos.xy, c0.x, c0.y', 'mul_sat r1.xyz, r0.yxyx, c0.w', 'frc r2.x, r0.x',
      'sub r2.yz, r1.yyzz, r1.xxxx', 'mad r2.yz, r2, c0.z, c0.z', 'mov r2.w, c0.z', 'mov oC0, r2') },
  { name: 'scalar ops: rcp, rsq, exp of a negative, log (results scaled into range)',
    ps: ps3('def c0, 0.125, 0.1, 1, 0', 'def c1, 0.1, 0.3, 1, -0.3', 'mad r0.xy, vPos.xy, c0.x, c0.y', 'rcp r1.x, r0.x', 'rsq r1.y, r0.y',
      'exp r1.z, -r0.x', 'mul r2.xyz, r1, c1', 'mov oC0, r2') },
  { name: 'log of a value below one, pow with a fractional exponent, dp2add',
    ps: ps3('def c0, 0.125, 0.1, 0.7, -0.3', 'def c1, 0.2, 0.7, -0.3, 0.5', 'mad r0, vPos.xyxy, c0.x, c0.y', 'log r1.x, r0.x', 'mul r1.x, r1.x, c0.w',
      'pow r1.y, r0.y, c0.z', 'dp2add r1.z, r0, c1, c1.w', 'mov oC0, r1') },
  { name: 'dp3, dp4, lrp on signed inputs',
    ps: ps3('def c0, 0.125, -0.4375, 0.5, 0.3', 'def c1, 0.2, 0.7, -0.3, 0.6', 'mad r0, vPos.xyxy, c0.x, c0.y', 'dp3 r1.x, r0, c1', 'dp4 r1.y, r0, c1',
      'lrp r1.z, c0.w, r0.x, r0.y', 'mad oC0, r1, c0.z, c0.z') },
  { name: 'cmp on signs (zero included), sincos, nrm',
    ps: ps3('def c0, 0.125, -0.5, 0.5, 2', 'mad r0, vPos.xyxy, c0.x, c0.y', 'cmp r1.x, r0.x, c0.z, -c0.z', 'sincos r3.xy, r0.y',
      'mov r1.y, r3.y', 'nrm r4.xyz, r0', 'mov r1.z, r4.x', 'mad oC0, r1, c0.z, c0.z') },
  { name: 'texld, texldp, texldb and texldl on a 2x2 texture (point filtering), texkill on a sign',
    texture: true,
    ps: ps3('def c0, 0.5, 0.125, 2, 0', 'def c1, 0.5, 0.5, 0, 1', 'dcl_2d s0', 'add r0.xy, vPos, c0.x', 'mul r0.xy, r0, c0.y', 'mov r0.zw, c0.zw',
      'texld r1, r0, s0', 'mul r2.xy, r0, c0.z', 'mov r2.w, c0.z', 'texldp r3, r2, s0', 'texldb r4, r0, s0', 'texldl r5, r0, s0',
      'add r6, r0.x, -c1.x', 'texkill r6', 'add r1.x, r1.x, r3.y', 'add r1.y, r4.z, r5.x', 'mul r1, r1, c1.x', 'mov oC0, r1') },
  { name: 'flow: loop aL over defi with a break_gt, rep, if_lt / else',
    ps: ps3('def c0, 0.125, 0.1, 0, 1', 'defi i0, 5, 2, 3, 0', 'mul r0.xy, vPos, c0.x', 'mov r1, c0.z',
      'loop aL, i0', 'add r1.x, r1.x, c0.y', 'break_gt r1.x, r0.x', 'endloop',
      'rep i0', 'add r1.y, r1.y, c0.y', 'endrep',
      'if_lt r0.x, r0.y', 'mov r1.z, c0.w', 'else', 'mov r1.z, c0.y', 'endif', 'mov oC0, r1') },
  { name: 'subroutines: call, callnz on a defb, ret, labels after the main body',
    // Wine 8.0 writes the pixel shader's colour at the end of the LAST subroutine instead of main, and reads defb from an unset uniform
    notWine: 'its GLSL writes the colour out at the end of the last subroutine', notDxvk: 'has no call, callnz, label or ret ("unhandled opcode")', want: (x, y) => [x / 8 + 0.25, y / 8, 0.25],
    ps: ps3('def c0, 0.125, 0.25, 0.5, 0', 'defb b0, true', 'defb b1, false', 'mul r0.xy, vPos, c0.x', 'mov r1, c0.w',
      'call l1', 'callnz l2, b0', 'callnz l2, b1', 'mov oC0, r1', 'ret',
      'label l1', 'add r1.x, r0.x, c0.y', 'ret', 'label l2', 'add r1.y, r1.y, r0.y', 'add r1.z, r1.z, c0.y', 'ret') },
  { name: 'predication: setp, a predicated mov, a negated predicate, if on a predicate, breakp',
    // the loop stops at the first multiple of 0.11 at or above x / 8 (none falls within 0.005 of one)
    notWine: 'its GLSL backend has no setp ("Backend can\'t handle opcode setp")', notDxvk: 'has no breakp ("unhandled opcode: BreakP") and gets the predicated writes wrong',
    want: (x, y) => [x > 4 ? 1 : 0, y > 4 ? 0 : 0.25, (y > 4 ? 0.75 : 0) + 0.11 * (x + 1)],
    ps: ps3('def c0, 0.125, 0.5, 1, 0', 'def c1, 0.25, 0.75, 0.11, 0', 'defi i0, 8, 0, 0, 0', 'mul r0.xy, vPos, c0.x', 'mov r1, c0.w', 'setp_gt p0.xy, r0, c0.y',
      '(p0.x) mov r1.x, c0.z', '(!p0.y) mov r1.y, c1.x', 'if p0.y', 'mov r1.z, c1.y', 'endif',
      'mov r2.x, c0.w', 'rep i0', 'add r2.x, r2.x, c1.z', 'setp_ge p0.z, r2.x, r0.x', 'breakp p0.z', 'endrep', 'add r1.z, r1.z, r2.x', 'mov oC0, r1') },
  { name: 'ps_2_0: texture coordinates in t registers, the diffuse colour in v0 from a vs_2_0, dcl_2d, texld',
    texture: true,
    vs: ['vs_2_0', 'dcl_position v0', 'def c0, 0.5, 0.53, 0.25, 1', 'mov oPos, v0', 'mad oT0, v0, c0.x, c0.y', 'mad oD0, v0.yxzw, c0.z, c0.x', ''].join('\n'),
    ps: ['ps_2_0', 'dcl t0.xy', 'dcl v0', 'dcl_2d s0', 'texld r0, t0, s0', 'add r0, r0, v0', 'mul r0, r0, c0', 'mov oC0, r0', ''].join('\n'),
    consts: [0.5, 0.5, 0.5, 1] },
  { name: 'vs_3_0: m4x4, m3x3, lit, dst, sgn, mova rounding a fraction and a constant read through a0',
    vs: ['vs_3_0', 'dcl_position v0', 'dcl_position o0', 'dcl_texcoord o1', 'dcl_texcoord1 o2',
      'def c0, 0.5, 0.25, 1, 0', 'def c1, 0.1, 0.2, 0.3, 0.4', 'def c2, 0.5, 0.6, -0.7, 0.8', 'def c3, -0.2, 0.3, 0.9, 0.1', 'def c4, 0.3, 0.1, -0.5, 0.2',
      'mov o0, v0', 'm4x4 r0, v0, c1', 'm3x3 r1.xyz, v0, c2', 'add r0.w, r1.x, r1.y',
      'lit r2, r0.yxzw', 'dst r3, r0, r1', 'sgn r4, v0, r5, r6',
      'def c5, 0.3, 1.6, 0, 0', 'mad r5.x, v0.x, c5.x, c5.y', 'mova a0.x, r5.x', 'mov r6, c10[a0.x]',
      'mad o1, r0, c0.y, c0.x', 'mad o2.xy, r2.yz, c0.y, c0.y', 'mad o2.z, r4.x, c0.y, c0.x', 'mad o2.w, r6.y, c0.x, r3.y', ''].join('\n'),
    ps: ps3('dcl_texcoord v0', 'dcl_texcoord1 v1', 'def c0, 0.5, 0, 0, 0', 'add r0.xy, v0.xy, v1.zw', 'mul r0.xy, r0, c0.x', 'mov r0.z, v1.x', 'mov oC0, r0'),
    consts: [...Array(40).fill(0), 0.9, 0.1, 0.1, 0, 0.1, 0.9, 0.1, 0, 0.1, 0.1, 0.9, 0] },
  { name: 'vs_3_0: a loop of step 2 reading constants through aL, if on a defb, expp, logp',
    vs: ['vs_3_0', 'dcl_position v0', 'dcl_position o0', 'dcl_texcoord o1',
      'def c0, 0.5, 0.25, 0.75, 0',
      'defi i0, 3, 4, 2, 0', 'defb b0, true', 'mov o0, v0', 'mov r0, c0.w',
      'loop aL, i0', 'add r0, r0, c0[aL]', 'endloop', 'if b0', 'add r0.xyz, r0, v0.x', 'endif',
      'expp r1.x, c0.y', 'logp r1.y, c0.z', 'mad o1.xyz, r0, c0.x, c0.y', 'mov o1.w, r1.x', ''].join('\n'),
    ps: ps3('dcl_texcoord v0', 'def c0, 0.5, 0, 0, 0', 'mov oC0, v0'),
    consts: [...Array(16).fill(0), 0.1, 0, 0, 0, 0, 0.2, 0, 0, 0, 0, 0.3, 0, 0, 0, 0, 0, 0, 0.15, 0, 0] },
  ...ps11Cases(),
  ...ps14Cases(),
  { notDxvk: 'reads x for rcp\'s unswizzled source, where wined3d and the vs_1_x documentation read w',
    name: 'vs_1_1: oPos, oT0, oT1 and a diffuse colour above one (clamped before the pixel shader), m4x3, expp and logp as vectors, an unswizzled rcp',
    vs: ['vs_1_1', 'dcl_position v0', 'def c0, 0.5, 0.25, 2, 1', 'def c1, 0.3, 0.1, 0.2, 0.1', 'def c2, 0.1, 0.4, 0.1, 0.2', 'def c3, 0.2, 0.1, 0.3, 0.3',
      'mov oPos, v0', 'mul oD0, v0.xxyy, c0.z', 'm4x3 r0.xyz, v0, c1', 'expp r1, c0.y', 'logp r2, c0.z', 'rcp r3, c3',
      'mad oT0.xyz, r0, c0.x, c0.x', 'mul oT0.w, r1.y, r2.y', 'mul oT1, r3, c1.y', ''].join('\n'),
    ps: ['ps_2_0', 'dcl t0', 'dcl t1', 'dcl v0', 'def c0, 0.5, 0, 0, 0', 'mad r0.xy, v0, c0.x, t0', 'mul r0.xy, r0, c0.x', 'add r0.z, t0.w, t1.x', 'mov r0.w, c0.x', 'mov oC0, r0', ''].join('\n') },
];

// ---- the reference: Wine assembles and draws ----
const rgbOff = (got, want) => { let worst = 0, at = 0; for (let i = 0; i < want.length; i++) { const d = Math.abs(got[i] - want[i]); if (d > worst) { worst = d; at = i; } } return { worst, at }; };
if (process.argv.includes('--capture-wine')) {
  const { sh, SCRATCH } = await import('./oracle.mjs');
  const dir = join(SCRATCH, 'wine');
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(ROOT, 'tools', 'oracle', 'd3d9ref.c'), join(dir, 'd3d9ref.c'));
  const b = sh('cd /work/wine && /usr/lib/wine/winegcc -m32 -O1 -o d3d9ref.exe d3d9ref.c -ld3d9 -ld3dx9 2>&1 | grep -v warning', { timeout: 600000 });
  if (!existsSync(join(dir, 'd3d9ref.exe.so'))) { console.log(`d3d9ref did not build:\n${b.stdout}${b.stderr}`); process.exit(1); }
  sh('[ -e /tmp/.X7-lock ] || { Xvfb :7 -screen 0 640x480x24 >/dev/null 2>&1 & sleep 2; }');
  const dxvk = sh('[ -f /opt/dxvk/x32/d3d9.dll ] && cp /opt/dxvk/x32/d3d9.dll /work/wine/dxvk_d3d9.dll && echo yes').stdout.includes('yes');
  if (!dxvk) console.log('  no DXVK in the container (/opt/dxvk): Wine\'s d3d9 alone');
  const golden = { _doc: ['Wine 8.0 d3d9 (wined3d on Mesa llvmpipe) assembling and drawing the gate-d3d9-asm cases through',
    'tools/oracle/d3d9ref.c, and DXVK 1.10.3 (on Mesa lavapipe) drawing them again. Each case: the bytecode D3DXAssembleShader',
    'produced (DWORDs) and each 8x8 back buffer (pixels: Wine, dxvk: DXVK), row 0 (the top) first, R, G, B bytes.',
    'Written by node tools/gate-d3d9-asm.mjs --capture-wine.'], cases: {} };
  const words = (f) => { const b = readFileSync(f); return Array.from(new Uint32Array(b.buffer, b.byteOffset, b.length >> 2)); };
  for (const [i, k] of cases.entries()) {
    const ps = `a${i}.asm`, vs = `a${i}-vs.asm`;
    writeFileSync(join(dir, ps), k.ps);
    if (k.vs) writeFileSync(join(dir, vs), k.vs);
    const flags = `-dump ${k.bem ? '-bem ' : k.texture ? '-tex ' : ''}${k.vs ? `-vs ${vs} ` : ''}`;
    // through `| cat`: with its output straight on docker exec's pipe, wine returns 0 and the program writes nothing (measured)
    const run = (prefix, dll, out) => sh(`cd /work/wine && rm -f ${out} && WINEPREFIX=${prefix} DISPLAY=:7 WINEDEBUG=-all WINEDLLOVERRIDES=mscoree,mshtml= wine ./d3d9ref.exe ${dll}${flags}${ps} ${out} ${N} ${N} ${(k.consts ?? []).join(' ')} 2>&1 | cat`, { timeout: 600000 });
    const r = run('/root/.wine', '', `a${i}.rgb`);
    if (!existsSync(join(dir, `a${i}.rgb`))) { check(false, `Wine drew: ${k.name}`, r.stdout.slice(-600)); continue; }
    const rd = dxvk ? run('/root/.wine-dxvk', '-dll dxvk_d3d9.dll ', `a${i}-dxvk.rgb`) : null;
    if (dxvk && !existsSync(join(dir, `a${i}-dxvk.rgb`))) check(false, `DXVK drew: ${k.name}`, rd.stdout.slice(-600));
    golden.cases[k.name] = { ps: words(join(dir, `${ps}.bin`)), ...(k.vs ? { vs: words(join(dir, `${vs}.bin`)) } : {}),
      ...(k.notWine ? {} : { pixels: Array.from(readFileSync(join(dir, `a${i}.rgb`))) }),
      ...(dxvk && existsSync(join(dir, `a${i}-dxvk.rgb`)) ? { dxvk: Array.from(readFileSync(join(dir, `a${i}-dxvk.rgb`))) } : {}) };
    console.log(`  captured  ${k.name}`);
  }
  writeFileSync(GOLDEN, JSON.stringify(golden) + '\n');
  console.log(`wrote ${GOLDEN}\n`);
}

const CHROME = process.env.PRISM_CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!CHROME) skip('no Chrome for the WebGL2 part', 'install Google Chrome, or PRISM_CHROME=<path to a Chrome or Chromium>');
if (!existsSync(GOLDEN)) { console.log('no capture: node tools/gate-d3d9-asm.mjs --capture-wine'); process.exit(1); }
const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')).cases;

const page = `<!doctype html><canvas id="c" width="${N}" height="${N}"></canvas><pre id="o"></pre>
<script type="module">
import { createD3D9 } from '/src/env/d3d9.js';
const cases = ${JSON.stringify(cases.map((k) => ({ name: k.name, texture: !!k.texture || !!k.bem, bem: !!k.bem, consts: k.consts, ps: golden[k.name]?.ps, vs: golden[k.name]?.vs })))};
const out = {};
const gl = document.getElementById('c').getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
const d3d = createD3D9({ gl });
const dev = d3d.createDevice({ width: ${N}, height: ${N}, backBufferFormat: 22, backBufferCount: 1, autoDepthStencilFormat: 0, windowed: 1, presentInterval: 0 });
// a full-screen quad: pretransformed, pixel centres at integer coordinates; or in clip space for a vertex shader, clockwise
const quad = new Uint8Array(new Float32Array([-.5, -.5, 0, 1, 0, 0, ${N - 0.5}, -.5, 0, 1, 1, 0, -.5, ${N - 0.5}, 0, 1, 0, 1, ${N - 0.5}, ${N - 0.5}, 0, 1, 1, 1]).buffer);
const clip = new Uint8Array(new Float32Array([-1, 1, .5, 1, 1, .5, -1, -1, .5, 1, -1, .5]).buffer);
const tex = [0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255];
for (const k of cases) {
  try {
    if (!k.ps) throw new Error('not captured');
    dev.beginScene();
    dev.clear(null, 1, 0xffff00ff, 1, 0);
    if (k.consts) { dev.setPixelShaderConstantF(0, new Float32Array(k.consts)); dev.setVertexShaderConstantF(0, new Float32Array(k.consts)); }
    if (k.texture) { const t = dev.createTexture(2, 2, 1, 0, 21); dev.textureWrite(t, 0, null, new Uint8Array(tex), 8); dev.setTexture(0, t);
      // -bem: the texture on stage 1 too, and stage 1's bump matrix, as d3d9ref sets them
      if (k.bem) { dev.setTexture(1, t); new Float32Array([0.25, -0.125, 0.125, 0.25]).forEach((v, j) => dev.setTextureStageState(1, 7 + j, new Uint32Array(new Float32Array([v]).buffer)[0])); } }
    dev.setPixelShader(dev.createPixelShader(new Uint32Array(k.ps)));
    if (k.vs) { dev.setVertexShader(dev.createVertexShader(new Uint32Array(k.vs))); dev.setFVF(2); dev.drawPrimitiveUP(5, 2, clip, 12); dev.setVertexShader(0); }
    else { dev.setFVF(0x104); dev.drawPrimitiveUP(5, 2, quad, 24); }
    dev.endScene();
    dev.present();
    const px = new Uint8Array(${N * N * 4});
    gl.readPixels(0, 0, ${N}, ${N}, gl.RGBA, gl.UNSIGNED_BYTE, px);
    out[k.name] = { pixels: Array.from(px) };
  } catch (e) { out[k.name] = { error: String(e.message || e).slice(0, 3000) }; }
}
document.getElementById('o').textContent = JSON.stringify(out);
</script>`;
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); return; }
  const file = join(ROOT, path);
  if (!file.startsWith(join(ROOT, 'src')) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const dom = await new Promise((resolve, reject) => {
  const p = spawn(CHROME, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--virtual-time-budget=20000', '--dump-dom', `http://127.0.0.1:${server.address().port}/`], { stdio: ['ignore', 'pipe', 'ignore'] });
  let s = ''; p.stdout.on('data', (d) => { s += d; }); p.on('close', () => resolve(s)); p.on('error', reject);
});
server.close();
const m = dom.match(/<pre id="o">([\s\S]*?)<\/pre>/);
let res = null;
try { res = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')); } catch { /* reported below */ }
if (!res) { check(false, 'the WebGL2 page ran', m ? m[1].slice(0, 200) : 'no output from Chrome'); process.exit(1); }
const rgbOf = (r) => { const got = []; for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const o = ((N - 1 - y) * N + x) * 4; got.push(r.pixels[o], r.pixels[o + 1], r.pixels[o + 2]); } return got; };
for (const k of cases) {
  const r = res[k.name], g = golden[k.name];
  if (!g) { check(false, k.name, 'no capture: node tools/gate-d3d9-asm.mjs --capture-wine'); continue; }
  if (!r || r.error) { check(false, k.name, r ? r.error : 'not run'); continue; }
  const got = rgbOf(r);   // the canvas read back bottom row first; the captures are top row first
  const refs = k.notWine
    ? [['worked-out values', Array.from({ length: N * N }, (_, i) => k.want(i % N, (i / N) | 0)).flat().map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255))], ['DXVK', g.dxvk]]
    : [['Wine', g.pixels], ['DXVK', g.dxvk]];
  if (k.notDxvk) { refs.pop(); console.log(`  --   ${k.name} -- not against DXVK: DXVK 1.10.3 ${k.notDxvk}`); }
  for (const [who, ref] of refs) {
    if (!ref) { if (who !== 'DXVK') check(false, `${k.name} -- ${who}`, 'not captured'); continue; }
    const { worst, at } = rgbOff(got, ref), p0 = at - (at % 3);
    if (worst > 1 && process.argv.includes('--verbose')) for (const [what, img] of [['PRISM', got], [who.slice(0, 5).padEnd(5), ref]]) for (let y = 0; y < N; y++) console.log(`        ${y ? '     ' : what} ${Array.from({ length: N }, (_, x) => img.slice((y * N + x) * 3, (y * N + x) * 3 + 3).map((v) => v.toString(16).padStart(2, '0')).join('')).join(' ')}`);
    check(worst <= 1, `${k.name} -- against ${who}${who === 'worked-out values' ? ` (Wine 8.0 ${k.notWine})` : ''}`, `off by ${worst} at (${(at / 3 | 0) % N},${(at / 3 / N) | 0}) got ${got.slice(p0, p0 + 3)} ${who} ${ref.slice(p0, p0 + 3)}`);
  }
}
console.log(bad ? `\n${bad} check(s) failed.` : '\nShader bytecode draws on the Direct3D 9 device what Wine and DXVK draw with it.');
process.exit(bad ? 1 : 0);
