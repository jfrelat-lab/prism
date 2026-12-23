// opencl.js — OpenCL's host library for a compiled program: platform, device, buffers, kernels.
//
// clBuildProgram gets OpenCL C as text while the program runs, so this environment carries the
// compiler: the kernel is preprocessed, opencl-c.js supplies the language's built-ins, and PRISM's own
// C front and back ends make JavaScript of it, in a memory of its own. clEnqueueNDRangeKernel runs its
// work-items one after the other before it returns, so a queue is always finished, an event is always
// complete, and a "blocking" transfer is the only kind there is.
//
// THE DEVICE IS A CPU, and says so (CL_DEVICE_TYPE_CPU): a program that asks for a GPU finds none.
//
// A buffer's bytes are outside the program's memory. They live either in the buffer (`bytes`) or in the
// memory of the last program whose kernel used them (`home`), and move only when someone else asks.
//
// `onKernel(record)`, when given, is told each kernel execution: its source, options, arguments and the
// buffers before and after, so that a tool can replay it on another OpenCL. `kernelText(text)` may change
// the built-ins' text: a gate's controls.

import { compile } from '../compile.js';
import { Preprocessor } from '../cpp/cpp.js';
import { OPENCL_C, REFUSED, ARG_SLOT, itemLoop } from './opencl-c.js';

const CL = {
  DEVICE_NOT_FOUND: -1, MEM_OBJECT_ALLOCATION_FAILURE: -4, PROFILING_INFO_NOT_AVAILABLE: -7, MEM_COPY_OVERLAP: -8,
  BUILD_PROGRAM_FAILURE: -11, INVALID_VALUE: -30, INVALID_PLATFORM: -32, INVALID_DEVICE: -33, INVALID_CONTEXT: -34,
  INVALID_COMMAND_QUEUE: -36, INVALID_HOST_PTR: -37, INVALID_MEM_OBJECT: -38, INVALID_BUILD_OPTIONS: -43, INVALID_PROGRAM: -44,
  INVALID_PROGRAM_EXECUTABLE: -45, INVALID_KERNEL_NAME: -46, INVALID_KERNEL: -48, INVALID_ARG_INDEX: -49, INVALID_ARG_VALUE: -50,
  INVALID_ARG_SIZE: -51, INVALID_KERNEL_ARGS: -52, INVALID_WORK_DIMENSION: -53, INVALID_WORK_GROUP_SIZE: -54,
  INVALID_EVENT: -58, INVALID_BUFFER_SIZE: -61, INVALID_GLOBAL_WORK_SIZE: -63,
  DEVICE_TYPE_DEFAULT: 1, DEVICE_TYPE_CPU: 2, MEM_READ_WRITE: 1, MEM_USE_HOST_PTR: 8, MEM_COPY_HOST_PTR: 32,
};
const PLATFORM = 0x0c100001, DEVICE = 0x0c100002;
const MAX_GROUP = 256, KERNEL_MEMORY = 256;            // MB a program's kernels may address, their buffers included

/** OpenCL C to a program: `{ log }` when it does not build, else its kernels and how to run them. */
export function buildKernels(source, options, readHeader, kernelText = (s) => s) {
  const defines = {}, dirs = [];
  const words = options.match(/"[^"]*"|\S+/g) ?? [];
  for (let i = 0; i < words.length; i++) {
    const at = words[i].slice(0, 2), rest = () => (words[i].length > 2 ? words[i].slice(2) : words[++i] ?? '').replace(/^"|"$/g, '');
    if (at === '-D') { const [, name, value] = rest().match(/^([^=]*)=?(.*)$/s); defines[name] = value || '1'; }
    else if (at === '-I') dirs.push(rest());
    else if (!/^-(cl-|w$|Werror$)/.test(words[i])) return { invalid: true, log: `unknown option ${words[i]}` };
  }
  try {
    const pp = new Preprocessor({
      defines,
      resolve: (name, _angled, from) => {
        const here = from?.includes('/') ? [from.replace(/\/[^/]*$/, '')] : [];
        for (const d of [...here, '.', ...dirs]) { const path = `${d}/${name}`, text = readHeader(path); if (text !== null) return { path, text }; }
        return null;
      },
    });
    const all = pp.run(`${kernelText(OPENCL_C)}\n__cl_program\n#line 1\n${source}\n`, 'program.cl').filter((t) => t.k !== 'eof');
    const start = all.findIndex((t) => t.v === '__cl_program');
    const tokens = all.slice(start + 1);
    for (const t of tokens) {
      const no = t.k === 'id' && REFUSED.find(([word]) => word.test(t.v));
      if (no) return { log: `program.cl:${t.loc?.line ?? '?'}: ${t.v}: PRISM's OpenCL device has no ${no[1]}` };
    }
    const kernels = [];
    for (let i = 0; i < tokens.length; i++) if (tokens[i].v === '__kernel') kernels.push(kernelAt(tokens, i));
    const space = new Set(['__kernel', '__global', '__local', '__private']);
    const text = (list) => list.map((t) => (space.has(t.v) ? '' : t.v === '__constant' ? 'const' : t.v)).join(' ');
    for (const k of kernels) {
      k.params = k.params.map((p, i) => ({
        name: p.name, local: p.tokens.some((t) => t.v === '__local'), pointer: p.pointer, text: text(p.tokens),
        typedef: text(p.tokens.map((t) => (t === p.at ? { ...t, v: `__cl_t_${k.name}_${i}` } : t))),
      }));
    }
    const lines = [text(all.slice(0, start)), text(tokens), ...kernels.map(itemLoop)];
    const program = compile(lines.join('\n'), { file: 'program.cl', memory: KERNEL_MEMORY * 1048576 });
    const M = program.M, args = M.rt.malloc(ARG_SLOT * 64), range = M.rt.malloc(40);
    for (const k of kernels) k.sizes = k.params.map((_, i) => program.F[`__cl_size_${k.name}`](i) >>> 0);
    return { log: '', kernels: new Map(kernels.map((k) => [k.name, k])), M, F: program.F, args, range };
  } catch (e) {
    return { log: String(e.message ?? e) };
  }
}

/** The kernel declared at `tokens[i]` (`__kernel`): its name, and its parameters split at their commas. */
function kernelAt(tokens, i) {
  let open = i + 1;
  while (tokens[open].v === '__attribute__') { let d = 0; open++; do { if (tokens[open].v === '(') d++; if (tokens[open].v === ')') d--; open++; } while (d); }
  while (tokens[open].v !== '(') open++;
  const list = [[]];
  for (let j = open + 1, d = 0; d || tokens[j].v !== ')'; j++) {
    if (/^[([]$/.test(tokens[j].v)) d++; else if (/^[)\]]$/.test(tokens[j].v)) d--;
    if (tokens[j].v === ',' && !d) list.push([]); else list.at(-1).push(tokens[j]);
  }
  const params = list.filter((p) => p.length && !(p.length === 1 && p[0].v === 'void')).map((p) => {
    const cut = p.findIndex((t) => t.v === '[');       // `T a[]` is `T *a`
    const at = (cut < 0 ? p : p.slice(0, cut)).findLast((t) => t.k === 'id');
    const kept = cut < 0 ? p : [...p.slice(0, cut - 1), { ...at, k: 'punct', v: '*' }, at];
    return { name: at.v, at, tokens: kept, pointer: kept.some((t) => t.v === '*') };
  });
  return { name: tokens[open - 1].v, params };
}

export function installOpenCL(M, { onKernel = null, kernelText } = {}) {
  const objects = new Map();
  let next = 0x0c200000;
  const make = (kind, o) => { const id = next; next += 16; objects.set(id, { kind, id, refs: 1, ...o }); return id; };
  const get = (kind, id) => { const o = objects.get(id >>> 0); return o?.kind === kind ? o : null; };
  const dv = () => M.mod.dv, u32 = (p) => dv().getUint32(p >>> 0, true), set32 = (p, v) => { if (p) dv().setUint32(p >>> 0, v >>> 0, true); };
  const cstr = (p) => { let e = p >>> 0; while (M.u8[e]) e++; return new TextDecoder().decode(M.u8.slice(p >>> 0, e)); };

  /** An info query's answer: a string, 32-bit words, or `wide` (64-bit) values. */
  const wide = (...v) => ({ wide: v });
  const answer = (value, size, out, sizeRet) => {
    if (value === undefined) return CL.INVALID_VALUE;
    let b;
    if (typeof value === 'string') b = new TextEncoder().encode(`${value}\0`);
    else if (value.wide) b = new Uint8Array(BigUint64Array.from(value.wide.map(BigInt)).buffer);
    else b = new Uint8Array(Uint32Array.from([value].flat()).buffer);
    if (out) { if ((size >>> 0) < b.length) return CL.INVALID_VALUE; M.u8.set(b, out >>> 0); }
    set32(sizeRet, b.length);
    return 0;
  };
  const created = (errp, id) => { set32(errp, 0); return id; };
  const failed = (errp, code) => { set32(errp, code); return 0; };
  const event = (p, command) => { if (p) set32(p, make('event', { command })); return 0; };

  // ---- a buffer's bytes: in the buffer, or in the memory of the kernels that used it last
  const comeBack = (b) => { if (b.home) { const p = b.at.get(b.home); b.bytes.set(b.home.M.u8.subarray(p, p + b.size)); b.home = null; } };
  const moveTo = (b, build) => {
    if (b.home === build) return b.at.get(build);
    comeBack(b);
    let p = b.at.get(build);
    if (p === undefined) { p = build.M.rt.malloc(b.size) >>> 0; if (!p) return 0; b.at.set(build, p); }
    build.M.u8.set(b.bytes, p);
    b.home = build;
    return p;
  };
  const span = (b, at, n) => { const from = (b.home ? b.at.get(b.home) : 0) + at; return (b.home ? b.home.M.u8 : b.bytes).subarray(from, from + n); };
  const dropBuffer = (b) => { for (const [build, p] of b.at) build.M.rt.free(p); };

  const retain = (kind, invalid) => (id) => { const o = get(kind, id); if (!o) return invalid; o.refs++; return 0; };
  const release = (kind, invalid, drop) => (id) => {
    const o = get(kind, id);
    if (!o) return invalid;
    if (!--o.refs) { objects.delete(o.id); drop?.(o); }
    return 0;
  };
  /** The buffer an offset and a size fall inside, for a queue; or the error. */
  const inside = (q, m, at, n) => {
    if (!get('queue', q)) return CL.INVALID_COMMAND_QUEUE;
    const b = get('mem', m);
    if (!b) return CL.INVALID_MEM_OBJECT;
    return (n >>> 0) === 0 || (at >>> 0) + (n >>> 0) > b.size ? CL.INVALID_VALUE : b;
  };

  const DEVICE_INFO = {
    0x1000: wide(CL.DEVICE_TYPE_CPU), 0x1001: 0, 0x1002: 1, 0x1003: 3, 0x1004: MAX_GROUP, 0x1005: [MAX_GROUP, MAX_GROUP, MAX_GROUP],
    0x1006: 1, 0x1007: 1, 0x1008: 1, 0x1009: 1, 0x100a: 1, 0x100b: 0, 0x100c: 1000, 0x100d: 32, 0x100e: 0, 0x100f: 0,
    0x1010: wide(KERNEL_MEMORY * 262144), 0x1011: 0, 0x1012: 0, 0x1013: 0, 0x1014: 0, 0x1015: 0, 0x1016: 0, 0x1017: 256, 0x1018: 0,
    0x1019: 1024, 0x101a: 128, 0x101b: wide(6), 0x101c: 0, 0x101d: 0, 0x101e: wide(0), 0x101f: wide(KERNEL_MEMORY * 1048576),
    0x1020: wide(65536), 0x1021: 8, 0x1022: 2, 0x1023: wide(32768), 0x1024: 0, 0x1025: 1000, 0x1026: 1, 0x1027: 1, 0x1028: 1,
    0x1029: wide(1), 0x102a: wide(0), 0x102b: 'PRISM JavaScript', 0x102c: 'PRISM', 0x102d: '1.1', 0x102e: 'FULL_PROFILE',
    0x102f: 'OpenCL 1.1 PRISM', 0x1030: 'cl_khr_byte_addressable_store', 0x1031: PLATFORM, 0x1032: wide(0), 0x1034: 0, 0x1035: 0,
    0x1036: 1, 0x1037: 1, 0x1038: 1, 0x1039: 1, 0x103a: 1, 0x103b: 0, 0x103c: 0, 0x103d: 'OpenCL C 1.1 PRISM', 0x1047: 1,
  };
  const PLATFORM_INFO = { 0x0900: 'FULL_PROFILE', 0x0901: 'OpenCL 1.1 PRISM', 0x0902: 'PRISM', 0x0903: 'PRISM', 0x0904: 'cl_khr_byte_addressable_store' };

  const enqueueKernel = (q, k, dim, offset, global, local, _n, _w, ev) => {
    if (!get('queue', q)) return CL.INVALID_COMMAND_QUEUE;
    const kernel = get('kernel', k);
    if (!kernel) return CL.INVALID_KERNEL;
    if (dim < 1 || dim > 3) return CL.INVALID_WORK_DIMENSION;
    if (!global) return CL.INVALID_GLOBAL_WORK_SIZE;
    const { build, def, args } = kernel, at3 = (p, other) => [0, 1, 2].map((i) => (p && i < dim ? u32(p + 4 * i) : other));
    if (def.params.some((_, i) => !args[i])) return CL.INVALID_KERNEL_ARGS;
    const g = at3(global, 1), o = at3(offset, 0), l = at3(local, 1);
    if (g.some((n) => !n)) return CL.INVALID_GLOBAL_WORK_SIZE;
    if (!local) for (let n = MAX_GROUP; n; n--) if (g[0] % n === 0) { l[0] = n; break; }
    if (l.some((n, i) => !n || g[i] % n) || l[0] * l[1] * l[2] > MAX_GROUP) return CL.INVALID_WORK_GROUP_SIZE;

    const K = build.M, temporary = [];
    const buffers = args.map((a) => (a.mem ? get('mem', a.mem) : null));
    if (args.some((a, i) => a.mem && !buffers[i])) return CL.INVALID_KERNEL_ARGS;
    const before = onKernel && buffers.map((b) => (b ? span(b, 0, b.size).slice() : null));
    for (let i = 0; i < args.length; i++) {
      const slot = build.args + i * ARG_SLOT;
      if (args[i].local) { const p = K.rt.malloc(args[i].local); temporary.push(p); K.mod.dv.setUint32(slot, p, true); }
      else if (def.params[i].pointer) {
        const p = buffers[i] ? moveTo(buffers[i], build) : 0;
        if (buffers[i] && !p) return CL.MEM_OBJECT_ALLOCATION_FAILURE;
        K.mod.dv.setUint32(slot, p, true);
      } else K.u8.set(args[i].bytes, slot);
    }
    [dim, ...g, ...l, ...o].forEach((v, i) => K.mod.dv.setUint32(build.range + 4 * i, v, true));
    build.F[`__cl_run_${def.name}`](build.args, build.range);
    for (const p of temporary) K.rt.free(p);
    onKernel?.({ source: kernel.program.source, options: kernel.program.options, name: def.name, dim, global: g, local: l, offset: o,
      args: args.map((a, i) => (buffers[i] ? { before: before[i], after: span(buffers[i], 0, buffers[i].size).slice() } : { ...a })) });
    return event(ev, 0x11f0);
  };

  Object.assign(M.rt, {
    clGetPlatformIDs: (n, out, count) => {
      if ((!n && out) || (!out && !count)) return CL.INVALID_VALUE;
      set32(out, PLATFORM); set32(count, 1);
      return 0;
    },
    clGetPlatformInfo: (p, what, size, out, ret) => (p && (p >>> 0) !== PLATFORM ? CL.INVALID_PLATFORM : answer(PLATFORM_INFO[what], size, out, ret)),
    clGetDeviceIDs: (p, type, n, out, count) => {
      if (p && (p >>> 0) !== PLATFORM) return CL.INVALID_PLATFORM;
      if ((!n && out) || (!out && !count)) return CL.INVALID_VALUE;
      if (!(BigInt(type) & BigInt(CL.DEVICE_TYPE_CPU | CL.DEVICE_TYPE_DEFAULT))) { set32(count, 0); return CL.DEVICE_NOT_FOUND; }
      set32(out, DEVICE); set32(count, 1);
      return 0;
    },
    clGetDeviceInfo: (d, what, size, out, ret) => ((d >>> 0) !== DEVICE ? CL.INVALID_DEVICE : answer(DEVICE_INFO[what], size, out, ret)),
    clRetainDevice: () => 0, clReleaseDevice: () => 0,

    clCreateContext: (props, n, devices, _fn, _user, err) => {
      if (!n || !devices) return failed(err, CL.INVALID_VALUE);
      if (u32(devices) !== DEVICE) return failed(err, CL.INVALID_DEVICE);
      const list = [];
      for (let p = props >>> 0; p && u32(p); p += 8) list.push(u32(p), u32(p + 4));
      if (list.length) list.push(0);
      return created(err, make('context', { props: list }));
    },
    clCreateContextFromType: (_props, type, _fn, _user, err) =>
      (BigInt(type) & 3n ? created(err, make('context', { props: [] })) : failed(err, CL.DEVICE_NOT_FOUND)),
    clRetainContext: retain('context', CL.INVALID_CONTEXT), clReleaseContext: release('context', CL.INVALID_CONTEXT),
    clGetContextInfo: (c, what, size, out, ret) => {
      const o = get('context', c);
      return o ? answer({ 0x1080: o.refs, 0x1081: DEVICE, 0x1082: o.props, 0x1083: 1 }[what], size, out, ret) : CL.INVALID_CONTEXT;
    },

    clCreateCommandQueue: (c, d, _props, err) => {
      if (!get('context', c)) return failed(err, CL.INVALID_CONTEXT);
      return (d >>> 0) === DEVICE ? created(err, make('queue', { context: c >>> 0 })) : failed(err, CL.INVALID_DEVICE);
    },
    clRetainCommandQueue: retain('queue', CL.INVALID_COMMAND_QUEUE), clReleaseCommandQueue: release('queue', CL.INVALID_COMMAND_QUEUE),
    clGetCommandQueueInfo: (q, what, size, out, ret) => {
      const o = get('queue', q);
      return o ? answer({ 0x1090: o.context, 0x1091: DEVICE, 0x1092: o.refs, 0x1093: wide(0) }[what], size, out, ret) : CL.INVALID_COMMAND_QUEUE;
    },
    clFinish: (q) => (get('queue', q) ? 0 : CL.INVALID_COMMAND_QUEUE), clFlush: (q) => (get('queue', q) ? 0 : CL.INVALID_COMMAND_QUEUE),

    clCreateBuffer: (c, flags, size, host, err) => {
      if (!get('context', c)) return failed(err, CL.INVALID_CONTEXT);
      size >>>= 0; flags = Number(flags);
      if (!size || size > KERNEL_MEMORY * 262144) return failed(err, CL.INVALID_BUFFER_SIZE);
      if (!!host !== !!(flags & (CL.MEM_USE_HOST_PTR | CL.MEM_COPY_HOST_PTR))) return failed(err, CL.INVALID_HOST_PTR);
      const bytes = new Uint8Array(size);
      if (host) bytes.set(M.u8.subarray(host >>> 0, (host >>> 0) + size));
      return created(err, make('mem', { context: c >>> 0, flags: flags || CL.MEM_READ_WRITE, size, bytes, home: null, at: new Map(), host: flags & CL.MEM_USE_HOST_PTR ? host >>> 0 : 0 }));
    },
    clRetainMemObject: retain('mem', CL.INVALID_MEM_OBJECT), clReleaseMemObject: release('mem', CL.INVALID_MEM_OBJECT, dropBuffer),
    clGetMemObjectInfo: (m, what, size, out, ret) => {
      const o = get('mem', m);
      return o ? answer({ 0x1100: 0x10f0, 0x1101: wide(o.flags), 0x1102: o.size, 0x1103: o.host, 0x1104: 0, 0x1105: o.refs, 0x1106: o.context, 0x1107: 0, 0x1108: 0 }[what], size, out, ret) : CL.INVALID_MEM_OBJECT;
    },
    clEnqueueReadBuffer: (q, m, _block, at, n, p, _n, _w, ev) => {
      const b = inside(q, m, at, n);
      if (typeof b === 'number') return b;
      if (!p) return CL.INVALID_VALUE;
      M.u8.set(span(b, at >>> 0, n >>> 0), p >>> 0);
      return event(ev, 0x11f3);
    },
    clEnqueueWriteBuffer: (q, m, _block, at, n, p, _n, _w, ev) => {
      const b = inside(q, m, at, n);
      if (typeof b === 'number') return b;
      if (!p) return CL.INVALID_VALUE;
      span(b, at >>> 0, n >>> 0).set(M.u8.subarray(p >>> 0, (p >>> 0) + (n >>> 0)));
      return event(ev, 0x11f4);
    },
    clEnqueueCopyBuffer: (q, from, to, at, dst, n, _n, _w, ev) => {
      const a = inside(q, from, at, n), b = inside(q, to, dst, n);
      if (typeof a === 'number') return a;
      if (typeof b === 'number') return b;
      if (a === b && Math.abs((at >>> 0) - (dst >>> 0)) < (n >>> 0)) return CL.MEM_COPY_OVERLAP;
      span(b, dst >>> 0, n >>> 0).set(span(a, at >>> 0, n >>> 0));
      return event(ev, 0x11f5);
    },

    clCreateProgramWithSource: (c, n, strings, lengths, err) => {
      if (!get('context', c)) return failed(err, CL.INVALID_CONTEXT);
      if (!n || !strings) return failed(err, CL.INVALID_VALUE);
      let source = '';
      for (let i = 0; i < n; i++) {
        const p = u32(strings + 4 * i), len = lengths ? u32(lengths + 4 * i) : 0;
        if (!p) return failed(err, CL.INVALID_VALUE);
        source += len ? new TextDecoder().decode(M.u8.slice(p, p + len)) : cstr(p);
      }
      return created(err, make('program', { context: c >>> 0, source, options: '', build: null }));
    },
    clRetainProgram: retain('program', CL.INVALID_PROGRAM), clReleaseProgram: release('program', CL.INVALID_PROGRAM),
    clBuildProgram: (p, _n, _devices, options, fn, user) => {
      const o = get('program', p);
      if (!o) return CL.INVALID_PROGRAM;
      o.options = options ? cstr(options) : '';
      o.build = buildKernels(o.source, o.options, (path) => {
        const k = M.files?.find(path, { guess: false });
        return k ? new TextDecoder().decode(M.files.store.get(k)) : null;
      }, kernelText);
      if (fn) M.icall(fn, [p, user]);
      return o.build.invalid ? CL.INVALID_BUILD_OPTIONS : o.build.kernels ? 0 : CL.BUILD_PROGRAM_FAILURE;
    },
    clGetProgramBuildInfo: (p, d, what, size, out, ret) => {
      const o = get('program', p);
      if (!o) return CL.INVALID_PROGRAM;
      if ((d >>> 0) !== DEVICE) return CL.INVALID_DEVICE;
      return answer({ 0x1181: o.build ? (o.build.kernels ? 0 : -2) : -1, 0x1182: o.options, 0x1183: o.build?.log ?? '' }[what], size, out, ret);
    },
    clGetProgramInfo: (p, what, size, out, ret) => {
      const o = get('program', p);
      return o ? answer({ 0x1160: o.refs, 0x1161: o.context, 0x1162: 1, 0x1163: DEVICE, 0x1164: o.source, 0x1167: o.build?.kernels?.size, 0x1168: o.build?.kernels && [...o.build.kernels.keys()].join(';') }[what], size, out, ret) : CL.INVALID_PROGRAM;
    },

    clCreateKernel: (p, name, err) => {
      const program = get('program', p);
      if (!program) return failed(err, CL.INVALID_PROGRAM);
      if (!program.build?.kernels) return failed(err, CL.INVALID_PROGRAM_EXECUTABLE);
      const def = program.build.kernels.get(cstr(name));
      return def ? created(err, make('kernel', { program, build: program.build, def, args: [] })) : failed(err, CL.INVALID_KERNEL_NAME);
    },
    clRetainKernel: retain('kernel', CL.INVALID_KERNEL), clReleaseKernel: release('kernel', CL.INVALID_KERNEL),
    clSetKernelArg: (k, i, size, value) => {
      const o = get('kernel', k), param = o?.def.params[i >>> 0];
      if (!o) return CL.INVALID_KERNEL;
      if (!param) return CL.INVALID_ARG_INDEX;
      size >>>= 0;
      if (param.local) { if (value) return CL.INVALID_ARG_VALUE; if (!size) return CL.INVALID_ARG_SIZE; o.args[i] = { local: size }; return 0; }
      if (size !== o.def.sizes[i]) return CL.INVALID_ARG_SIZE;
      if (param.pointer) {
        const mem = value ? u32(value) : 0;
        if (mem && !get('mem', mem)) return CL.INVALID_MEM_OBJECT;
        o.args[i] = { mem };
      } else { if (!value) return CL.INVALID_ARG_VALUE; o.args[i] = { bytes: M.u8.slice(value >>> 0, (value >>> 0) + size) }; }
      return 0;
    },
    clGetKernelInfo: (k, what, size, out, ret) => {
      const o = get('kernel', k);
      return o ? answer({ 0x1190: o.def.name, 0x1191: o.def.params.length, 0x1192: o.refs, 0x1193: o.program.context, 0x1194: o.program.id }[what], size, out, ret) : CL.INVALID_KERNEL;
    },
    clGetKernelWorkGroupInfo: (k, _d, what, size, out, ret) =>
      (get('kernel', k) ? answer({ 0x11b0: MAX_GROUP, 0x11b1: [0, 0, 0], 0x11b2: wide(0), 0x11b3: 1, 0x11b4: wide(0) }[what], size, out, ret) : CL.INVALID_KERNEL),
    clEnqueueNDRangeKernel: enqueueKernel,
    clEnqueueTask: (q, k, n, w, ev) => {
      const one = M.rt.malloc(4);
      set32(one, 1);
      const r = enqueueKernel(q, k, 1, 0, one, one, n, w, ev);
      M.rt.free(one);
      return r;
    },

    clWaitForEvents: (n, list) => { for (let i = 0; i < n; i++) if (!get('event', u32(list + 4 * i))) return CL.INVALID_EVENT; return n ? 0 : CL.INVALID_VALUE; },
    clRetainEvent: retain('event', CL.INVALID_EVENT), clReleaseEvent: release('event', CL.INVALID_EVENT),
    clGetEventInfo: (e, what, size, out, ret) => { const o = get('event', e); return o ? answer({ 0x11d1: o.command, 0x11d2: o.refs, 0x11d3: 0 }[what], size, out, ret) : CL.INVALID_EVENT; },
    clGetEventProfilingInfo: (e) => (get('event', e) ? CL.PROFILING_INFO_NOT_AVAILABLE : CL.INVALID_EVENT),
  });
  return { objects };
}

export function openclBuiltins(T) {
  const P = T.ptr(T.CHAR), I = T.INT, U = T.UINT, L = T.ULLONG;
  const f = (ret, ...params) => ({ ret, params });
  const info = f(I, P, U, U, P, P), one = f(I, P);
  const out = {
    clGetPlatformIDs: f(I, U, P, P), clGetPlatformInfo: info, clGetDeviceIDs: f(I, P, L, U, P, P), clGetDeviceInfo: info,
    clCreateContext: f(P, P, U, P, P, P, P), clCreateContextFromType: f(P, P, L, P, P, P), clGetContextInfo: info,
    clCreateCommandQueue: f(P, P, P, L, P), clGetCommandQueueInfo: info, clFinish: one, clFlush: one,
    clCreateBuffer: f(P, P, L, U, P, P), clGetMemObjectInfo: info,
    clEnqueueReadBuffer: f(I, P, P, U, U, U, P, U, P, P), clEnqueueWriteBuffer: f(I, P, P, U, U, U, P, U, P, P),
    clEnqueueCopyBuffer: f(I, P, P, P, U, U, U, U, P, P),
    clCreateProgramWithSource: f(P, P, U, P, P, P), clBuildProgram: f(I, P, U, P, P, P, P),
    clGetProgramBuildInfo: f(I, P, P, U, U, P, P), clGetProgramInfo: info,
    clCreateKernel: f(P, P, P, P), clSetKernelArg: f(I, P, U, U, P), clGetKernelInfo: info, clGetKernelWorkGroupInfo: f(I, P, P, U, U, P, P),
    clEnqueueNDRangeKernel: f(I, P, P, U, P, P, P, U, P, P), clEnqueueTask: f(I, P, P, U, P, P),
    clWaitForEvents: f(I, U, P), clGetEventInfo: info, clGetEventProfilingInfo: info,
  };
  for (const n of ['Device', 'Context', 'CommandQueue', 'MemObject', 'Program', 'Kernel', 'Event']) { out[`clRetain${n}`] = one; out[`clRelease${n}`] = one; }
  return out;
}
