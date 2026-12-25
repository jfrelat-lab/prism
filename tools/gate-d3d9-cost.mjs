// gate-d3d9-cost.mjs — what the Direct3D 9 device asks of WebGL to draw: work, counted, not milliseconds.
//
//   node tools/gate-d3d9-cost.mjs [--source=<d3d9.js>]    another copy of the device (the red run of a change)
//
// The device draws on a WebGL that is a recorder: it keeps buffers, vertex arrays and state as WebGL would, and at each
// draw reads the vertices its indices name. So the same run says two things: that every draw gets the vertices,
// constants and state Direct3D's caller set -- held to a model of them in this file, over random writes and draws --
// and what that cost:
//   - bytes rewritten in use: a bufferSubData into a buffer drawn from since its last one makes the browser copy the
//     WHOLE buffer. Debris writes 57 pieces, 60 KB in all, into rings of 12 and 4 MB each frame: 34 of its 48 ms;
//   - constants sent: a draw needs those that changed, not two files of 256 and 224;
//   - WebGL calls for a draw whose state is the last one's.
// RED CONTROLS, on copies of the sources.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync, symlinkSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { recorder } from './gl-recorder.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), ENV = join(ROOT, 'src', 'env');
const given = process.argv.find((a) => a.startsWith('--source='))?.slice(9);
let bad = 0;
const report = (ok, name, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`); };

const tokens = (...t) => Uint32Array.from(t);
// vs_2_0: dcl_position v0; mul r0, v0, c2; add oPos, r0, c7.  ps_2_0: mov oC0, c3
const VS = tokens(0xfffe0200, 0x0200001f, 0x80000000, 0x900f0000, 0x03000005, 0x800f0000, 0x90e40000, 0xa0e40002, 0x03000002, 0xc00f0000, 0x80e40000, 0xa0e40007, 0xffff);
const PS = tokens(0xffff0200, 0x02000001, 0x800f0800, 0xa0e40003, 0xffff);
const SOURCES = readdirSync(ENV).filter((f) => /^(d3d9|gl-state|hlsl|sm9)/.test(f)).map((f) => readFileSync(join(ENV, f), 'utf8'));
const VB = 1 << 20, IB = 1 << 18, STRIDE = 12;

/** The device of `dir` on a recorder, a ring of vertices and one of indices, and a model of both. */
async function device(dir) {
  const { createD3D9 } = await import(pathToFileURL(join(dir, 'd3d9.js')).href);
  const gl = recorder(SOURCES), dev = createD3D9({ gl }).createDevice({ width: 64, height: 64, backBufferFormat: 22, backBufferCount: 1, autoDepthStencilFormat: 75, windowed: 1, presentInterval: 0 });
  const vb = dev.createVertexBuffer(VB, 0, 0, 1), ib = dev.createIndexBuffer(IB, 0, 101, 1), model = { v: new Uint8Array(VB), i: new Uint8Array(IB), c: new Float32Array(1024), p: new Float32Array(896) };
  dev.setFVF(2); dev.setStreamSource(0, vb, 0, STRIDE); dev.setIndices(ib);
  dev.setVertexShader(dev.createVertexShader(VS)); dev.setPixelShader(dev.createPixelShader(PS));
  const wrong = [];
  const t = {
    gl, dev, vb, ib, wrong,
    vertices(at, xs) { const b = new Uint8Array(Float32Array.from(xs.flatMap((x) => [x, x + 0.25, x + 0.5])).buffer); model.v.set(b, at * STRIDE); dev.bufferWrite(vb, at * STRIDE, b); },
    indices(at, list) { const b = new Uint8Array(Uint16Array.from(list).buffer); model.i.set(b, at * 2); dev.bufferWrite(ib, at * 2, b); },
    vc(r, v) { model.c.set(v, 4 * r); dev.setVertexShaderConstantF(r, Float32Array.from(v)); }, pc(r, v) { model.p.set(v, 4 * r); dev.setPixelShaderConstantF(r, Float32Array.from(v)); },
    draw(base, first, prims) {
      const before = gl.draws.length; dev.drawIndexedPrimitive(4, base, 0, 0xffff, first, prims);
      const d = gl.draws[before], dv = new DataView(model.v.buffer), di = new DataView(model.i.buffer);
      const want = `0:${Array.from({ length: 3 * prims }, (_, k) => { const o = (base + di.getUint16(2 * (first + k), true)) * STRIDE; return [0, 4, 8].map((c) => dv.getFloat32(o + c, true)).join(' '); }).join('|')}`;
      if (d?.vertices.join() !== want) wrong.push(`draw ${before}: vertices ${d?.vertices.join().slice(0, 60)}, not ${want.slice(0, 60)}`);
      const has = (name, r, file) => { const f = d?.uni.find((u) => u.startsWith(`${name}=`)) ?? '', w = Array.from(file.slice(4 * r, 4 * r + 4)).join('/'); if (!f.replace('=', ' ').split(' ').includes(`${r},${w}`)) wrong.push(`draw ${before}: ${name}[${r}] is not ${w}`); };
      has('prism_vc', 2, model.c); has('prism_vc', 7, model.c); has('prism_c', 3, model.p);
    },
  };
  return t;
}
const random = (seed) => { let s = seed; return (n) => { s = Math.imul(s ^ s >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; const x = Math.imul(s ^ s >>> 13, 0x297a2d39); return ((x ^ x >>> 16) >>> 0) % n; }; };

/** Random writes, constants, state and draws: what each draw must get. */
async function correct(dir) {
  const t = await device(dir), r = random(7), { dev } = t;
  t.vertices(0, Array.from({ length: 4000 }, (_, i) => i)); t.indices(0, Array.from({ length: 6000 }, () => r(300)));
  for (let step = 0; step < 1500; step++) {
    const what = r(9);
    if (what < 2) { const n = 1 + r(40); t.vertices(r(3900), Array.from({ length: n }, () => r(1000000))); }
    else if (what === 2) { const n = 3 * (1 + r(20)); t.indices(r(5000), Array.from({ length: n }, () => r(300))); }
    else if (what === 3) t.vc(r(9), Array.from({ length: 4 * (1 + r(3)) }, () => r(5)));
    else if (what === 4) t.pc(r(5), Array.from({ length: 4 }, () => r(5)));
    else if (what === 5) { const [s, v] = [[7, r(2)], [14, r(2)], [15, r(2)], [22, 1 + r(3)], [27, r(2)], [19, 1 + r(6)], [20, 1 + r(6)], [23, 1 + r(8)], [168, r(16)], [174, r(2)], [193, r(1 << 24)]][r(11)]; dev.setRenderState(s, v); }
    else if (what === 6 && r(12) === 0) dev.present();
    else {
      const base = r(3600), first = r(5000), prims = 1 + r(12); t.draw(base, first, prims);
      // Drawn again once some of what it reads is written: twice, for what the first write left behind.
      if (r(3) === 0) for (let k = 0; k < 2; k++) { t.vertices(base + r(300), Array.from({ length: 1 + r(60) }, () => r(1000000))); t.draw(base, first, prims); }
    }
  }
  return { wrong: t.wrong, draws: t.gl.draws };
}
/** A frame of Debris' kind: small pieces of two rings written, each drawn at once, over a mesh that stays. */
async function ring(dir, frames = 3) {
  const t = await device(dir); let v = 1000, i = 3000;
  t.vertices(0, Array.from({ length: 900 }, (_, k) => k)); t.indices(0, Array.from({ length: 2700 }, (_, k) => k % 900)); t.vc(0, new Array(1024).fill(1)); t.pc(0, new Array(896).fill(1));
  const cost = [];
  for (let f = 0; f < frames; f++) {
    const c0 = { ...t.gl.cost };
    for (let k = 0; k < 40; k++) {
      t.draw(0, 30 * k, 10);                                                 // the mesh, in between
      t.vertices(v, [k, k + 1, k + 2, k + 3]); t.indices(i, [0, 1, 2, 2, 1, 3]); t.vc(7, [k, f, 0, 1]);
      t.draw(v, i, 2); t.draw(v, i, 2); v += 4; i += 6;                      // twice: a second pass
    }
    t.dev.present(); cost.push(Object.fromEntries(['calls', 'inUse', 'vec4', 'writes'].map((n) => [n, t.gl.cost[n] - c0[n]])));
  }
  return { ...cost.at(-1), wrong: t.wrong };
}
/** WebGL calls for one more draw in the state of the last. */
async function again(dir) {
  const t = await device(dir); t.vertices(0, [1, 2, 3, 4]); t.indices(0, [0, 1, 2]);
  for (let k = 0; k < 5; k++) t.draw(0, 0, 1);
  const c0 = t.gl.cost.calls, by = new Map(t.gl.cost.by); for (let k = 0; k < 100; k++) t.draw(0, 0, 1);
  return { calls: (t.gl.cost.calls - c0) / 100, wrong: t.wrong, by: [...t.gl.cost.by].map(([n, c]) => [n, (c - (by.get(n) ?? 0)) / 100]).filter(([, c]) => c).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n, c]) => `${n} ${c}`).join(', ') };
}

const dirs = [];
/** src/env as it is, but for the files of `changed`. */
function variant(changed) {
  const top = mkdtempSync(join(tmpdir(), 'd3d9-cost-')), dir = join(top, 'src', 'env'); dirs.push(top);
  mkdirSync(dir, { recursive: true }); for (const f of readdirSync(join(ROOT, 'src'))) if (f !== 'env') symlinkSync(join(ROOT, 'src', f), join(top, 'src', f));
  for (const f of readdirSync(ENV)) if (/\.js$/.test(f)) writeFileSync(join(dir, f), changed[f] ?? readFileSync(join(ENV, f)));
  writeFileSync(join(top, 'package.json'), '{"type":"module"}'); return dir;
}

const CONTROLS = [
  ['a changed constant is not sent', 'd3d9.js', 'to[o + 3] = from[i + 3];\n      file.changed[start + r] = file.last = now;', 'to[o + 3] = from[i + 3];\n      if (start + r !== 7) file.changed[start + r] = file.last = now;', 'right'],
  ['constants are sent whole', 'd3d9.js', 'if (sent >= 0) {', 'if (false) {', 'vec4'],
  ['a piece outlives a write', 'd3d9.js', 'if (p.from < end && p.to > offset) {', 'if (false) {', 'right'],
  ['a written range is thought sent', 'd3d9.js', 'l < to && h > from', 'l < to && h > from + 48', 'right'],
  ['pieces are never made', 'd3d9.js', 'b.used && to - from <= PIECE', 'false', 'inUse'],
  ['no call is held back', 'gl-state.js', '  const cache = { g, forget };', '  Object.assign(g, call); const cache = { g, forget };', 'calls'],
  ['a depth function is not set', 'gl-state.js', "if (same(state.get(n), a)) return; state.set(n, a);", "if (n === 'depthFunc' && state.has(n)) return; state.set(n, a);", 'state'],
  ['a capability is not turned off', 'gl-state.js', 'if (caps.get(c) === false) return;', 'if (caps.has(c)) return;', 'state'],
];
const LIMITS = { inUse: 2 * (VB + IB), vec4: 200, calls: 8 };
async function judge(dir) {
  const c = await correct(dir), f = await ring(dir), a = await again(dir), wrong = [...c.wrong, ...f.wrong, ...a.wrong];
  return { c, f, a, wrong, ok: { right: !wrong.length && c.draws.length > 400, inUse: f.inUse <= LIMITS.inUse, vec4: f.vec4 <= LIMITS.vec4, calls: a.calls <= LIMITS.calls } };
}
try {
  const j = await judge(given ? variant({ 'd3d9.js': readFileSync(resolve(given), 'utf8') }) : ENV), mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
  report(j.ok.right, `${j.c.draws.length} draws get the vertices and constants last written`, j.wrong.length ? `${j.wrong.length} wrong; ${j.wrong.slice(0, 3).join('; ')}` : '');
  report(j.ok.inUse, '80 small writes a frame into rings: whole buffers copied', `${mb(j.f.inUse)} (at most ${mb(LIMITS.inUse)})`);
  report(j.ok.vec4, '120 draws a frame, 40 changes of one constant: vectors sent', `${j.f.vec4} (at most ${LIMITS.vec4})`);
  report(j.ok.calls, 'a draw in the state of the last: WebGL calls', `${j.a.calls} (at most ${LIMITS.calls})${j.ok.calls ? '' : `: ${j.a.by}`}`);
  if (!given && !bad) await controls(j);
} finally { for (const d of dirs) rmSync(d, { recursive: true, force: true }); }

async function controls(j) {
  // The state each draw finds is the one it finds when no call is held back.
  const cachedFile = 'gl-state.js', off = await correct(variant({ [cachedFile]: 'export const stateCached = (gl) => ({ g: gl, forget() {} });\n' }));
  const at = off.draws.findIndex((d, i) => d.state !== j.c.draws[i]?.state);
  report(at < 0, 'the state at each draw is what it is with every call made', at < 0 ? '' : `draw ${at}: ${j.c.draws[at]?.state} not ${off.draws[at].state}`);
  for (const [name, file, from, to, turns] of CONTROLS) {
    const s = readFileSync(join(ENV, file), 'utf8');
    if (s.split(from).length !== 2) { report(false, `control: ${name}`, 'could not place the mutation (the source changed?)'); continue; }
    const k = await judge(variant({ [file]: s.replace(from, to) })).catch((e) => ({ ok: { right: false }, wrong: [e.message] }));
    const state = k.c && off.draws.some((d, i) => d.state !== k.c.draws[i]?.state);
    report(turns === 'state' ? state : k.ok[turns] === false, `control: ${name}`, turns === 'state' ? 'another state' : k.wrong[0]?.slice(0, 60) ?? '');
  }
}
console.log(bad ? `\ngate-d3d9-cost: ${bad} FAILED` : '\nA draw costs WebGL what changed, and gets what was set; the controls turn red.');
process.exit(bad ? 1 : 0);
