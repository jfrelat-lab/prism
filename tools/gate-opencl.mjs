// gate-opencl.mjs — src/env/opencl.js answers what Apple's OpenCL answers, and SmallptGPU draws on it.
//
//   node tools/gate-opencl.mjs [--bless]
//
// 1. tests/opencl/api.c: errors, work-item functions, integer and float built-ins, structs, local memory.
//    Apple's answers are in goldens/opencl-api.txt (--bless, on a Mac), so this half runs anywhere. Lines
//    of floats ("~") may differ by FLOAT_TOL; the rest is the same text.
// 2. SmallptGPU (corpus/smallptgpu-1.6, unmodified) with PRISM's device: its first passes, replayed from the
//    same buffers by tools/oracle/opencl-replay.c on this Mac's GPU. A path tracer amplifies a last bit
//    into another path, so a few pixels differ widely: at most MAX_OFF of them by more than 1%.
//
// The controls break one thing each and must turn their half red.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { loadTarget, buildTarget } from '../src/target.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), WORK = join(ROOT, '.oracle/opencl'), GOLDEN = join(ROOT, 'goldens/opencl-api.txt');
const SMALLPT = join(ROOT, 'corpus/smallptgpu-1.6'), FLOAT_TOL = 1e-6, MAX_OFF = 0.01, W = 160, H = 120, PASSES = 3;
if (!existsSync(join(SMALLPT, 'CL/cl.h'))) { console.error(`no ${SMALLPT}: see targets/smallptgpu.json's fetch`); process.exit(77); }
mkdirSync(WORK, { recursive: true });
const APPLE = process.platform === 'darwin';
let bad = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? '  ok ' : ' FAIL'}  ${name}${detail && `: ${detail}`}`); if (!ok) bad++; };
const native = (source, exe) => {
  const r = spawnSync('clang', ['-O1', '-w', '-o', join(WORK, exe), join(ROOT, source), '-framework', 'OpenCL'], { encoding: 'utf8' });
  if (r.status) throw new Error(r.stderr);
  return join(WORK, exe);
};

// ---- 1
if (process.argv.includes('--bless')) {
  if (!APPLE) throw new Error('--bless needs a Mac: the golden is Apple\'s OpenCL');
  const r = spawnSync(native('tests/opencl/api.c', 'api'), { encoding: 'utf8' });
  if (r.status) throw new Error(r.stderr);
  writeFileSync(GOLDEN, r.stdout);
}
const golden = readFileSync(GOLDEN, 'utf8').trimEnd().split('\n');
function api(kernelText = (s) => s) {
  const { program } = buildTarget({ name: 'opencl-api', dir: 'tests/opencl', units: { list: ['api.c'] }, include: ['../../corpus/smallptgpu-1.6'],
    defines: { __linux__: '1' }, compile: { memory: 16, collect: true }, env: ['stdio', 'opencl'] }, { root: ROOT, envExtra: { opencl: { kernelText } } });
  return String(program.run(['api']).stdout).trimEnd().split('\n');
}
function differences(lines) {
  const out = lines.length === golden.length ? [] : [`${lines.length} lines, not ${golden.length}`];
  golden.forEach((g, i) => {
    const l = lines[i] ?? '';
    const near = g.startsWith('~') && l.startsWith('~') && g.split(' ').every((v, k) => k === 0 || Math.abs(v - l.split(' ')[k]) <= FLOAT_TOL * Math.max(1, Math.abs(v)));
    if (l !== g && !near) out.push(`line ${i + 1}: ${l} | ${g}`);
  });
  return out;
}
const d = differences(api());
check(`the interface and the built-ins: ${golden.length} lines as Apple's OpenCL prints them`, !d.length, d.slice(0, 3).join('; '));
for (const [what, from, to] of [['get_local_id answering the group', 'return d < 3 ? __cl_item[d] : 0;', 'return d < 3 ? __cl_group[d] : 0;'],
  ['fmod of another divisor', '#define fmod(x, y) fmodf(x, y)', '#define fmod(x, y) fmodf(x, 1.f)']]) {
  const n = differences(api((s) => { if (s.split(from).length !== 2) throw new Error(`control: ${from} is not there once`); return s.replace(from, () => to); })).length;
  check(`control: ${what}`, n > 0, `${n} lines differ`);
}

// ---- 2
function smallpt(kernelText = (s) => s) {
  const records = [];
  const { program } = buildTarget(loadTarget(join(ROOT, 'targets/smallptgpu.json')), { root: ROOT, envExtra: { opencl: { kernelText, onKernel: (r) => records.push(r) }, glut: { frames: [PASSES], onFrame() {} } } });
  for (const f of ['rendering_kernel.cl', 'camera.h', 'geomfunc.h', 'geom.h', 'vec.h', 'simplernd.h', 'scenes/cornell.scn']) program.M.files.store.set(f, new Uint8Array(readFileSync(join(SMALLPT, f))));
  program.run(['smallptGPU', '0', '0', 'rendering_kernel.cl', String(W), String(H), 'scenes/cornell.scn']);
  return records;
}
function replay(exe, r) {
  const parts = [], u32 = (...v) => parts.push(Buffer.from(Uint32Array.from(v).buffer)), file = join(WORK, 'kernel.bin');
  u32(r.dim, ...r.global, ...r.local, r.args.length);
  for (const a of r.args) { const b = Buffer.from(a.before ?? a.bytes); u32(a.before ? 1 : 0, b.length); parts.push(b); if (a.after) parts.push(Buffer.from(a.after)); }
  writeFileSync(file, Buffer.concat(parts));
  const o = spawnSync(exe, [file], { cwd: SMALLPT, encoding: 'utf8' }).stdout, m = o.match(/>1% (\d+)/);
  if (!m) throw new Error(`the replay said: ${o}`);
  return +m[1] / (W * H);
}
if (!APPLE) console.log(' skip  SmallptGPU against a native OpenCL: this machine has not Apple\'s');
else {
  const exe = native('tools/oracle/opencl-replay.c', 'replay'), records = smallpt(), pc = (v) => `${(100 * v).toFixed(2)}% of the pixels off by more than 1%`;
  check(`SmallptGPU executes its kernel`, records.length >= PASSES, `${records.length} passes`);
  for (let i = 0; i < Math.min(PASSES, records.length); i++) { const off = replay(exe, records[i]); check(`SmallptGPU, pass ${i + 1}, ${W}x${H}`, off <= MAX_OFF, pc(off)); }
  const from = 'x > 0.f ? 1.f : x < 0.f ? -1.f', off = replay(exe, smallpt((s) => { if (s.split(from).length !== 2) throw new Error('control: sign is not there once'); return s.replace(from, 'x > 0.f ? 1.f : x < 0.f ? 1.f'); })[0]);
  check('control: sign() never negative', off > 5 * MAX_OFF, pc(off));
}
console.log(bad ? `\n${bad} WRONG` : '\nPRISM\'s OpenCL answers what Apple\'s answers.');
process.exit(bad ? 1 : 0);
