// d3dx-math.js — D3DX's math (d3dx9math.h, Wine's d3dx9_36/math.c the oracle), written once for every host of
// Direct3D 9: PRISM's d3d9 environment and MIRAGE-WIN32's d3dx9_NN.dll and dx8vb.dll (src/win32/d3d9.js there), on
// the guest interface (src/runtime/guest.js) and nothing else.
//
// Each function is `name: [sig, impl, opts?]`: `sig` its arguments as MIRAGE's stubs decode them ('p' a pointer, 'u'
// an integer, 'f' a float by value); `impl(...args)` does the work, its first pointer the output where D3DX has one,
// and returns what the C function returns; `opts.float` marks a float result (on the x87 stack on Windows). A matrix
// or vector maker's `pure(...args)` is the value without writing it, for ID3DXMatrixStack.
//
// Moved from MIRAGE's src/win32/d3d9.js at 03fcc5e, where Atrium (2008) measured it: matrices and vector arrays are
// read and written in one block, never a float at a time.

export function d3dxMath(G) {
  // A matrix read and written in one block (not a float at a time through the page map): Atrium makes thousands of
  // matrix-stack and transform calls a frame.
  const rd = (p) => { const b = G.copyIn(p, 64), dv = new DataView(b.buffer, b.byteOffset, 64), m = new Array(16); for (let i = 0; i < 16; i++) m[i] = dv.getFloat32(4 * i, true); return m; };
  const wf = (p, vals) => { G.copyOut(p, new Uint8Array(new Float32Array(vals).buffer)); return p; };
  const vec = (p, n) => { const b = G.copyIn(p, 4 * n), dv = new DataView(b.buffer, b.byteOffset, 4 * n), v = new Array(n); for (let i = 0; i < n; i++) v[i] = dv.getFloat32(4 * i, true); return v; };
  const mul = (a, b) => { const r = new Array(16).fill(0); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) r[i * 4 + j] += a[i * 4 + k] * b[k * 4 + j]; return r; };
  const norm = (v) => { const l = Math.hypot(...v); return l ? v.map((c) => c / l) : v.map(() => 0); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a.reduce((s, c, i) => s + c * b[i], 0);
  const lookAt = (eye, z, up) => { const xa = norm(cross(up, z)), ya = cross(z, xa);
    return [xa[0], ya[0], z[0], 0, xa[1], ya[1], z[1], 0, xa[2], ya[2], z[2], 0, -dot(xa, eye), -dot(ya, eye), -dot(z, eye), 1]; };
  const rotX = (a) => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; };
  const rotY = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; };
  const rotZ = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; };
  const inverse = (m) => {
    const a = [...m], inv = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    let det = 1;
    for (let c = 0; c < 4; c++) {
      let p = c; for (let r = c + 1; r < 4; r++) if (Math.abs(a[r * 4 + c]) > Math.abs(a[p * 4 + c])) p = r;
      if (!a[p * 4 + c]) return [null, 0];
      if (p !== c) { for (let k = 0; k < 4; k++) { [a[c * 4 + k], a[p * 4 + k]] = [a[p * 4 + k], a[c * 4 + k]]; [inv[c * 4 + k], inv[p * 4 + k]] = [inv[p * 4 + k], inv[c * 4 + k]]; } det = -det; }
      const d = a[c * 4 + c]; det *= d;
      for (let k = 0; k < 4; k++) { a[c * 4 + k] /= d; inv[c * 4 + k] /= d; }
      for (let r = 0; r < 4; r++) if (r !== c) { const f = a[r * 4 + c]; for (let k = 0; k < 4; k++) { a[r * 4 + k] -= f * a[c * 4 + k]; inv[r * 4 + k] -= f * inv[c * 4 + k]; } }
    }
    return [inv, det];
  };
  // A matrix maker; its `pure` the matrix itself, for ID3DXMatrixStack's operations.
  const M = (sig, f) => Object.assign([sig, (out, ...a) => wf(out, f(...a))], { pure: f });
  // D3DXVec3TransformCoordArray(out, outStride, in, inStride, matrix, n) and its kin: each vector as the
  // single function transforms it, strided both ways.
  // The vectors are read in one block and written in one, each through a kernel that writes its `k` components
  // into `o` with the single function's arithmetic (Atrium transforms its scene's every vertex so, each frame: a
  // float at a time through the page map, with arrays made for each, it drew at 5 frames a second).
  const ARR = (n, k, f) => ['pupupu', (out, os, pin, is, pm, count) => {
    if (!count) return out;
    const m = rd(pm), src = G.copyIn(pin, is * (count - 1) + 4 * n), sv = new DataView(src.buffer, src.byteOffset, src.byteLength);
    const span = os * (count - 1) + 4 * k;
    const dst = os === 4 * k ? new Uint8Array(span) : G.copyIn(out, span), dv = new DataView(dst.buffer);   // a stride's gaps kept
    const q = [0, 0, 0, 0], o = [0, 0, 0, 0];
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < n; c++) q[c] = sv.getFloat32(is * i + 4 * c, true);
      f(q, m, o);
      for (let c = 0; c < k; c++) dv.setFloat32(os * i + 4 * c, o[c], true);
    }
    G.copyOut(out, dst);
    return out;
  }];
  const T3 = (q, m, j) => q[0] * m[j] + q[1] * m[4 + j] + q[2] * m[8 + j] + m[12 + j];
  const fns = {
    D3DXVec3TransformCoordArray: ARR(3, 3, (q, m, o) => { const w = T3(q, m, 3); o[0] = T3(q, m, 0) / w; o[1] = T3(q, m, 1) / w; o[2] = T3(q, m, 2) / w; }),
    D3DXVec3TransformNormalArray: ARR(3, 3, (q, m, o) => { for (let j = 0; j < 3; j++) o[j] = q[0] * m[j] + q[1] * m[4 + j] + q[2] * m[8 + j]; }),
    D3DXVec3TransformArray: ARR(3, 4, (q, m, o) => { for (let j = 0; j < 4; j++) o[j] = T3(q, m, j); }),
    D3DXVec4TransformArray: ARR(4, 4, (q, m, o) => { for (let j = 0; j < 4; j++) o[j] = 0 + q[0] * m[j] + q[1] * m[4 + j] + q[2] * m[8 + j] + q[3] * m[12 + j]; }),
    D3DXMatrixIdentity: M('p', () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    D3DXMatrixMultiply: M('ppp', (a, b) => mul(rd(a), rd(b))),
    D3DXMatrixMultiplyTranspose: M('ppp', (a, b) => { const m = mul(rd(a), rd(b)); return m.map((_, i) => m[(i % 4) * 4 + (i >> 2)]); }),
    D3DXMatrixTranspose: M('pp', (a) => { const m = rd(a); return m.map((_, i) => m[(i % 4) * 4 + (i >> 2)]); }),
    D3DXMatrixInverse: ['ppp', (out, pDet, a) => { const [inv, det] = inverse(rd(a)); if (pDet) wf(pDet, [det]); return inv ? wf(out, inv) : 0; }],
    D3DXMatrixTranslation: M('pfff', (tx, ty, tz) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, ty, tz, 1]),
    D3DXMatrixScaling: M('pfff', (sx, sy, sz) => [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1]),
    D3DXMatrixRotationX: M('pf', (a) => rotX(a)), D3DXMatrixRotationY: M('pf', (a) => rotY(a)), D3DXMatrixRotationZ: M('pf', (a) => rotZ(a)),
    D3DXMatrixRotationYawPitchRoll: M('pfff', (yaw, pitch, roll) => mul(mul(rotZ(roll), rotX(pitch)), rotY(yaw))),
    D3DXMatrixRotationAxis: M('ppf', (pv, a) => {
      const [u, v, w] = norm(vec(pv, 3)), c = Math.cos(a), s = Math.sin(a), t = 1 - c;
      return [t * u * u + c, t * u * v + s * w, t * u * w - s * v, 0, t * u * v - s * w, t * v * v + c, t * v * w + s * u, 0,
        t * u * w + s * v, t * v * w - s * u, t * w * w + c, 0, 0, 0, 0, 1];
    }),
    D3DXMatrixLookAtLH: M('pppp', (e, at, up) => { const eye = vec(e, 3); return lookAt(eye, norm(vec(at, 3).map((c, i) => c - eye[i])), vec(up, 3)); }),
    D3DXMatrixLookAtRH: M('pppp', (e, at, up) => { const eye = vec(e, 3); return lookAt(eye, norm(eye.map((c, i) => c - vec(at, 3)[i])), vec(up, 3)); }),
    D3DXMatrixPerspectiveFovLH: M('pffff', (fovy, asp, zn, zf) => { const ys = 1 / Math.tan(fovy / 2); return [ys / asp, 0, 0, 0, 0, ys, 0, 0, 0, 0, zf / (zf - zn), 1, 0, 0, -zn * zf / (zf - zn), 0]; }),
    D3DXMatrixPerspectiveFovRH: M('pffff', (fovy, asp, zn, zf) => { const ys = 1 / Math.tan(fovy / 2); return [ys / asp, 0, 0, 0, 0, ys, 0, 0, 0, 0, zf / (zn - zf), -1, 0, 0, zn * zf / (zn - zf), 0]; }),
    D3DXMatrixPerspectiveLH: M('pffff', (w, hh, zn, zf) => [2 * zn / w, 0, 0, 0, 0, 2 * zn / hh, 0, 0, 0, 0, zf / (zf - zn), 1, 0, 0, zn * zf / (zn - zf), 0]),
    D3DXMatrixOrthoLH: M('pffff', (w, hh, zn, zf) => [2 / w, 0, 0, 0, 0, 2 / hh, 0, 0, 0, 0, 1 / (zf - zn), 0, 0, 0, zn / (zn - zf), 1]),
    D3DXMatrixOrthoOffCenterLH: M('pffffff', (l, r, b, t, zn, zf) => [2 / (r - l), 0, 0, 0, 0, 2 / (t - b), 0, 0, 0, 0, 1 / (zf - zn), 0,
      (l + r) / (l - r), (t + b) / (b - t), zn / (zn - zf), 1]),
    D3DXVec3Normalize: M('pp', (v) => norm(vec(v, 3))),
    D3DXVec3TransformCoord: M('ppp', (v, pm) => { const [a, b, c] = vec(v, 3), m = rd(pm), r = [0, 1, 2, 3].map((j) => a * m[j] + b * m[4 + j] + c * m[8 + j] + m[12 + j]); return r.slice(0, 3).map((q) => q / r[3]); }),
    D3DXVec3TransformNormal: M('ppp', (v, pm) => { const [a, b, c] = vec(v, 3), m = rd(pm); return [0, 1, 2].map((j) => a * m[j] + b * m[4 + j] + c * m[8 + j]); }),
    D3DXVec3Transform: M('ppp', (v, pm) => { const [a, b, c] = vec(v, 3), m = rd(pm); return [0, 1, 2, 3].map((j) => a * m[j] + b * m[4 + j] + c * m[8 + j] + m[12 + j]); }),
    D3DXVec4Transform: M('ppp', (v, pm) => { const q = vec(v, 4), m = rd(pm); return [0, 1, 2, 3].map((j) => q.reduce((s, c, k) => s + c * m[k * 4 + j], 0)); }),
  };
  // its helpers for ID3DXMatrixStack, out of the exports' sight
  return Object.defineProperties(fns, { read: { value: rd }, write: { value: wf }, mul: { value: mul } });
}

/**
 * The rest of D3DX's math, as d3dx9math.inl and d3dx9_36/math.c compute it: what d3dx9 has inline in its
 * header and so does not export, but dx8vb.dll does (VB_D3DX...). Vectors of 2, 3 or 4 floats,
 * quaternions (y, z, w), planes (a, b, c, d), colours (r, g, b, a); a float result on the x87 stack.
 */
export function d3dxVectorMath(G) {
  const vec = (p, n) => { const b = G.copyIn(p, 4 * n), dv = new DataView(b.buffer, b.byteOffset, 4 * n), v = new Array(n); for (let i = 0; i < n; i++) v[i] = dv.getFloat32(4 * i, true); return v; };
  const wf = (p, vals) => { G.copyOut(p, new Uint8Array(new Float32Array(vals).buffer)); return p; };
  // A matrix maker; its `pure` the matrix itself, for ID3DXMatrixStack's operations.
  const M = (sig, f) => Object.assign([sig, (out, ...a) => wf(out, f(...a))], { pure: f });
  const F = (sig, f) => [sig, (...a) => Math.fround(f(...a)), { float: true }];
  const dot = (a, b) => a.reduce((s, c, i) => s + c * b[i], 0);
  const out = {};
  for (const n of [2, 3, 4]) {
    const V = `D3DXVec${n}`, v = (p) => vec(p, n);
    out[`${V}Length`] = F('p', (a) => Math.hypot(...v(a)));
    out[`${V}LengthSq`] = F('p', (a) => dot(v(a), v(a)));
    out[`${V}Dot`] = F('pp', (a, b) => dot(v(a), v(b)));
    out[`${V}Add`] = M('ppp', (a, b) => { const q = v(b); return v(a).map((c, i) => c + q[i]); });
    out[`${V}Subtract`] = M('ppp', (a, b) => { const q = v(b); return v(a).map((c, i) => c - q[i]); });
    out[`${V}Minimize`] = M('ppp', (a, b) => { const q = v(b); return v(a).map((c, i) => Math.min(c, q[i])); });
    out[`${V}Maximize`] = M('ppp', (a, b) => { const q = v(b); return v(a).map((c, i) => Math.max(c, q[i])); });
    out[`${V}Scale`] = M('ppf', (a, s) => v(a).map((c) => c * s));
    out[`${V}Lerp`] = M('pppf', (a, b, s) => { const q = v(b); return v(a).map((c, i) => c + s * (q[i] - c)); });
    out[`${V}Normalize`] = M('pp', (a) => { const q = v(a), l = Math.hypot(...q); return l ? q.map((c) => c / l) : q.map(() => 0); });
    out[`${V}Hermite`] = M('pppppf', (p1, t1, p2, t2, s) => {
      const s2 = s * s, s3 = s2 * s, h1 = 2 * s3 - 3 * s2 + 1, h2 = s3 - 2 * s2 + s, h3 = -2 * s3 + 3 * s2, h4 = s3 - s2;
      const [a, b, c, d] = [p1, t1, p2, t2].map((p) => v(p));
      return a.map((_, i) => h1 * a[i] + h2 * b[i] + h3 * c[i] + h4 * d[i]);
    });
    out[`${V}CatmullRom`] = M('pppppf', (p0, p1, p2, p3, s) => {
      const [a, b, c, d] = [p0, p1, p2, p3].map((p) => v(p)), s2 = s * s, s3 = s2 * s;
      return a.map((_, i) => 0.5 * (2 * b[i] + (c[i] - a[i]) * s + (2 * a[i] - 5 * b[i] + 4 * c[i] - d[i]) * s2 + (d[i] - a[i] + 3 * b[i] - 3 * c[i]) * s3));
    });
    out[`${V}BaryCentric`] = M('ppppff', (p1, p2, p3, f, g) => { const [a, b, c] = [p1, p2, p3].map((p) => v(p)); return a.map((_, i) => a[i] + f * (b[i] - a[i]) + g * (c[i] - a[i])); });
  }
  out.D3DXVec2CCW = F('pp', (a, b) => { const [p, q] = [vec(a, 2), vec(b, 2)]; return p[0] * q[1] - p[1] * q[0]; });
  out.D3DXVec3Cross = M('ppp', (a, b) => { const [p, q] = [vec(a, 3), vec(b, 3)]; return [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]; });
  out.D3DXQuaternionLength = out.D3DXVec4Length; out.D3DXQuaternionLengthSq = out.D3DXVec4LengthSq; out.D3DXQuaternionDot = out.D3DXVec4Dot;
  out.D3DXQuaternionNormalize = out.D3DXVec4Normalize;
  out.D3DXQuaternionIdentity = M('p', () => [0, 0, 0, 1]);
  out.D3DXQuaternionConjugate = M('pp', (q) => { const [a, b, c, d] = vec(q, 4); return [-a, -b, -c, d]; });
  out.D3DXQuaternionRotationAxis = M('ppf', (pv, ang) => { const a = vec(pv, 3), l = Math.hypot(...a) || 1, s = Math.sin(ang / 2); return [...a.map((c) => c / l * s), Math.cos(ang / 2)]; });
  // D3DXQuaternionMultiply(out, q1, q2) is the rotation q1 then q2: q2 * q1 in Hamilton's product.
  out.D3DXQuaternionMultiply = M('ppp', (p1, p2) => {
    const [ax, ay, az, aw] = vec(p2, 4), [bx, by, bz, bw] = vec(p1, 4);
    return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
  });
  out.D3DXQuaternionSlerp = M('pppf', (p1, p2, t) => {
    const a = vec(p1, 4); let b = vec(p2, 4), d = dot(a, b);
    if (d < 0) { b = b.map((c) => -c); d = -d; }
    if (1 - d < 1e-3) return a.map((c, i) => c + t * (b[i] - c));
    const th = Math.acos(d), s = Math.sin(th), k0 = Math.sin((1 - t) * th) / s, k1 = Math.sin(t * th) / s;
    return a.map((c, i) => k0 * c + k1 * b[i]);
  });
  out.D3DXMatrixRotationQuaternion = M('pp', (pq) => {
    const [a, b, c, d] = vec(pq, 4);
    return [1 - 2 * (b * b + c * c), 2 * (a * b + c * d), 2 * (a * c - b * d), 0, 2 * (a * b - c * d), 1 - 2 * (a * a + c * c), 2 * (b * c + a * d), 0,
      2 * (a * c + b * d), 2 * (b * c - a * d), 1 - 2 * (a * a + b * b), 0, 0, 0, 0, 1];
  });
  out.D3DXPlaneDot = F('pp', (p, v) => dot(vec(p, 4), vec(v, 4)));
  out.D3DXPlaneDotCoord = F('pp', (p, v) => dot(vec(p, 4), [...vec(v, 3), 1]));
  out.D3DXPlaneDotNormal = F('pp', (p, v) => dot(vec(p, 3), vec(v, 3)));
  out.D3DXPlaneNormalize = M('pp', (p) => { const q = vec(p, 4), l = Math.hypot(q[0], q[1], q[2]); return l ? q.map((c) => c / l) : [0, 0, 0, 0]; });
  out.D3DXColorNegative = M('pp', (c) => { const q = vec(c, 4); return [1 - q[0], 1 - q[1], 1 - q[2], q[3]]; });
  out.D3DXColorAdd = out.D3DXVec4Add; out.D3DXColorSubtract = out.D3DXVec4Subtract; out.D3DXColorScale = out.D3DXVec4Scale; out.D3DXColorLerp = out.D3DXVec4Lerp;
  out.D3DXColorModulate = M('ppp', (a, b) => { const q = vec(b, 4); return vec(a, 4).map((c, i) => c * q[i]); });
  return out;
}
