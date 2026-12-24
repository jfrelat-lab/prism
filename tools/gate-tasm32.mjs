// gate-tasm32.mjs — Rise of the Triad's assembly as C (src/asm/tasm32.js), against the machine code
// Turbo Assembler made of the same files.
//
// The source release ships its .OBJ files beside its .ASM files. So the reference is not a second
// reading of the source: each routine's own bytes, relocated as a linker would, run under Unicorn on
// a copy of PRISM's memory with every external at PRISM's address, and the two memories must agree
// after it -- the arena the routine draws into, the VGA window, every external variable -- with
// the same port writes in the same order. Arguments go in the registers the object code reads.
//
//   node tools/gate-tasm32.mjs --capture [--python=python3]     needs unicorn; writes goldens/tasm32.json
//   node tools/gate-tasm32.mjs                                  the replay: hashes, neither needed
//
// RED CONTROLS: patched immediates left as assembled, two argument registers exchanged, a
// signed comparison turned round, SETFLAG doing nothing. Each must turn the replay red.
import { readFileSync, writeFileSync, existsSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { tasm32ToC } from '../src/asm/tasm32.js';
import { readOmf } from '../src/asm/omf.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GOLDEN = join(ROOT, 'goldens', 'tasm32.json');
const CAPTURE = process.argv.includes('--capture');
const PY = process.argv.find((a) => a.startsWith('--python='))?.slice(9) ?? process.env.PRISM_PYTHON ?? 'python3';
const DIR = join(ROOT, 'corpus', 'rott', 'rott');
if (!existsSync(DIR)) { console.log('SKIP gate-tasm32: corpus/rott missing (see targets/rott.json)'); process.exit(0); }
const target = JSON.parse(readFileSync(join(ROOT, 'targets', 'rott.json'), 'utf8'));
const PER_PROC = 24;

// The externals, as the game's C declares them, the arena the pointers point into, and the VGA window, which lies below
// a compiled program's own data.
const ARENA = 0x200000, WINDOW = 0xa0000, WINDOW_SIZE = 0x20000;
const EXTERNS = {
  spotvis: 0x4000, viewwidth: 4, viewheight: 4, bufferofs: 4, fandc: 4, ylookup: 512 * 4, centery: 4, centeryclipped: 4,
  shadingtable: 4, hp_startfrac: 4, hp_srcstep: 4, mr_rowofs: 4, mr_count: 4, mr_xstep: 4, mr_ystep: 4, mr_xfrac: 4,
  mr_yfrac: 4, mr_dest: 4, displayofs: 4, linewidth: 4, blockstarts: 260 * 4, Joy_xb: 1, Joy_yb: 1, Joy_xs: 1, Joy_ys: 1,
  Joy_x: 2, Joy_y: 2, update: 264, dc_yl: 4, dc_yh: 4, dc_iscale: 4, dc_texturemid: 4, dc_source: 4,
};
const CIN = ['cin_yl', 'cin_yh', 'cin_ycenter', 'cin_iscale', 'cin_texturemid', 'cin_source'];
const DATA_C = Object.entries(EXTERNS).map(([n, s]) => (s === 1 ? `unsigned char ${n};` : s === 2 ? `unsigned short ${n};`
  : s === 4 ? `unsigned ${n};` : /^(spotvis|update)$/.test(n) ? `unsigned char ${n}[${s}];` : `unsigned ${n}[${s / 4}];`)).join('\n')
  + `\nunsigned char arena[${ARENA}];\n`;

// The game's own five; its sound library's three are tools/gate-mixers.mjs's.
const own = (f) => !f.startsWith('../');
const headers = target.tasm32.aux.filter(own).map((f) => readFileSync(join(DIR, f), 'latin1'));
const modules = target.tasm32.modules.filter(own).map((f) => ({ file: f, ...tasm32ToC(readFileSync(join(DIR, f), 'latin1'), { file: f, headers }) }));

function build(mutate = (s) => s) {
  const units = [{ file: 'data.c', source: DATA_C }, ...modules.map((m) => ({ file: `${m.file}.c`, source: mutate(m.source) }))];
  const p = compileProgram(units, { resolve: builtinHeaderResolver({}), collect: true, memory: 16 << 20, defines: { __WATCOMC__: '1050' } });
  if (p.failures?.length) throw new Error(p.failures.map((f) => `${f.fn}: ${f.message}`).join('; '));
  return p;
}

function rng(seed) {
  let s = seed >>> 0;
  const next = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s >>> 8; };
  return { int: (n) => next() % n, u32: () => ((next() << 9) ^ next()) >>> 0 };
}

/**
 * One case: what to put in the externals, and the registers. Pointers are arena offsets marked { at }.
 * Arena: the shading table, then the destination (96 bytes a row), then a texture.
 */
const DEST = 0x140000, SHADE = 0x130000, TEX = 0x1c0000;
function makeCase(proc, k) {
  const r = rng(k * 7919 + [...proc].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7));
  const at = (o) => ({ at: o });
  const n = k < 4 ? k : r.int(200), yl = r.int(100), yh = yl + n - 1;
  const v = {
    shadingtable: at(SHADE + 256 * r.int(32)), centery: r.int(200), centeryclipped: r.int(200),
    dc_yl: yl, dc_yh: yh, dc_source: at(TEX), dc_iscale: r.int(1 << 18), dc_texturemid: r.int(1 << 22),
    hp_startfrac: r.int(1 << 20), hp_srcstep: r.int(1 << 16) + (r.int(4) ? 0 : 0x10000),
    mr_xstep: r.int(1 << 17), mr_ystep: r.int(1 << 17), mr_xfrac: r.int(1 << 24), mr_yfrac: r.int(1 << 25),
    viewwidth: 4 * r.int(81), viewheight: r.int(201), bufferofs: at(DEST), displayofs: at(DEST + 0x8000), linewidth: 96, fandc: r.int(2),
    Joy_xb: 1 << r.int(4), Joy_yb: 1 << r.int(4), Joy_xs: r.int(5), Joy_ys: r.int(5),
    cin_yl: yl, cin_yh: yh, cin_ycenter: r.int(200), cin_iscale: r.int(1 << 18), cin_texturemid: r.int(1 << 22), cin_source: at(TEX),
  };
  if (proc === 'JoyStick_Vals' && k % 6 === 5) v.Joy_xb = 0x80;        // a stick that never answers, by seed below
  // The texture coordinates a column computes may be negative; the arena is around the texture either way.
  if (/Column/.test(proc)) { v.dc_texturemid += v.dc_iscale * 200; v.cin_texturemid += v.cin_iscale * 200; v.dc_iscale %= 1 << 13; v.cin_iscale %= 1 << 13; v.dc_texturemid %= 1 << 24; v.cin_texturemid %= 1 << 24; }
  const dest = at(DEST + r.int(96)), src = at(TEX + r.int(4096));
  const args = {
    DrawPost: { ecx: k === 0 ? 0 : 1 + r.int(200), esi: src, edi: dest }, DrawHeightPost: { ecx: n, esi: src, edi: dest },
    DrawMenuPost: { ecx: n, esi: src, edi: dest }, DrawMapPost: { ecx: n, esi: src, edi: dest },
    DrawRow: { ecx: n, edi: dest, esi: src }, DrawRotRow: { ecx: n, edi: dest, esi: src }, DrawMaskedRotRow: { ecx: n, edi: dest, esi: src },
    // Each of these two tests for the last post after a loop of pairs: one alone is the least they draw.
    DrawSkyPost: { edi: dest, esi: src, ecx: 1 + n }, DrawFilmPost: { edi: dest, esi: src, ecx: 1 + n },
    R_DrawColumn: { edi: dest }, R_DrawWallColumn: { edi: dest }, R_TransColumn: { edi: dest }, R_DrawClippedColumn: { edi: dest },
    R_DrawFilmColumn: { edi: dest }, R_DrawSolidColumn: { ebx: r.int(256), edi: dest },
  }[proc] ?? {};
  return { proc, k, v, args, seed: r.u32() };
}

/** PRISM's side of the machine: ports that answer from the case's seed, and record what is written. */
function setup(p, c) {
  const sym = (n) => p.globalAddrs[n], A = sym('arena'), u8 = p.mod.u8, dv = p.mod.dv;
  if (A < WINDOW + WINDOW_SIZE) throw new Error(`the arena at ${A.toString(16)} lies in the VGA window`);
  u8.fill(0xaa, WINDOW, WINDOW + WINDOW_SIZE);
  let s = c.seed;
  for (let i = 0; i < ARENA; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; u8[A + i] = s >>> 24; }
  const value = (x) => (typeof x === 'object' ? A + x.at : x) >>> 0;
  const r = rng(c.seed);
  for (const [n, size] of Object.entries(EXTERNS)) u8.fill(0, sym(n), sym(n) + size);
  for (let i = 0; i < 512; i++) dv.setUint32(sym('ylookup') + 4 * i, 96 * i, true);
  for (let i = 0; i < 260; i++) { dv.setUint32(sym('blockstarts') + 4 * i, 96 * 16 * (i / 20 | 0) + 4 * (i % 20), true); u8[sym('update') + i] = r.int(3) ? 0 : 1 + 2 * r.int(4); }
  u8.fill(7, sym('spotvis'), sym('spotvis') + 0x4000);
  for (const [n, x] of Object.entries(c.v)) {
    const a = sym(n), size = EXTERNS[n] ?? 4;
    if (size === 1) u8[a] = value(x); else if (size === 2) dv.setUint16(a, value(x), true); else dv.setUint32(a, value(x), true);
  }
  return Object.fromEntries(Object.entries(c.args).map(([reg, x]) => [reg, value(x)]));
}
const portByte = (seed, i, idle) => { let s = (seed + Math.imul(i + 1, 0x9e3779b1)) >>> 0; s = Math.imul(s ^ (s >>> 15), 0x85ebca6b) >>> 0; return idle ? 0xff : ((s >>> 24) | (i < 40 ? 0x0f : 0)) & 0xff; };
const idleCase = (c) => c.proc === 'JoyStick_Vals' && c.k % 6 === 5;

function regions(p) {
  const A = p.globalAddrs.arena;
  return [[A, ARENA], [WINDOW, WINDOW_SIZE],
    ...Object.entries(EXTERNS).filter(([n]) => /^(spotvis|update|Joy_)/.test(n)).map(([n, s]) => [p.globalAddrs[n], s])];
}
/** The argument registers, in order, as the headers' pragmas list them. */
const conv = Object.fromEntries(headers.flatMap((h) => [...h.replace(/\r/g, '').matchAll(/#pragma aux (\w+)\s+parm\s+([^m\n]*)modify/g)])
  .map((m) => [m[1], [...m[2].matchAll(/\[(\w+)\]/g)].map((x) => x[1].toLowerCase())]));

function runCase(p, c) {
  const regs = setup(p, c), out = [];
  let reads = 0;
  p.M.machine = {
    read: (port, size) => { out.push(`r${port.toString(16)}`); return portByte(c.seed, reads++, idleCase(c)) & (size === 1 ? 255 : 65535); },
    write: (port, size, v) => out.push(`w${port.toString(16)}:${size}:${v >>> 0}`),
  };
  try { p.F[c.proc](...(conv[c.proc] ?? []).map((r) => regs[r])); } catch (e) { return { fail: e.message }; }
  return digest(p.mod.u8, regions(p), out);
}
function digest(u8, regs, ports) {
  const h = (b) => createHash('sha256').update(b).digest('hex').slice(0, 16);
  return { mem: regs.map(([a, n]) => h(u8.subarray(a, a + n))).join('.'), ports: h(ports.join(' ')), n: ports.length };
}

const PROCS = modules.flatMap((m) => m.procs);
const cases = PROCS.flatMap((proc) => Array.from({ length: PER_PROC }, (_, k) => makeCase(proc, k)));

/** The object files, linked: code and data high above PRISM's memory, externals where PRISM has them. */
function link(p) {
  let base = 0x10000000;
  const placed = [], entry = {}, objs = [], pub = {};
  for (const m of modules) {
    const o = readOmf(new Uint8Array(readFileSync(join(DIR, m.file.replace('.ASM', '.OBJ')))), m.file), at = {};
    for (const s of o.segments) { at[s.name] = base; base += (s.size + 0xfff) & ~0xfff; }
    for (const q of o.publics) { if (q.name.endsWith('_')) entry[q.name.slice(0, -1)] = at[q.seg] + q.offset; else pub[q.name.slice(1)] = { obj: true, at: at[q.seg] + q.offset }; }
    objs.push({ o, at });
  }
  for (const { o, at } of objs) {
    for (const f of o.fixups) {
      const s = o.segments.find((x) => x.name === f.seg), dv = new DataView(s.bytes.buffer, s.bytes.byteOffset, s.bytes.length);
      const t = f.target.extern ? p.globalAddrs[f.target.extern.replace(/^_/, '')] : at[f.target.seg];
      if (t === undefined || f.loc !== 9 || !f.segRel) throw new Error(`a fixup this linker does not make: ${JSON.stringify(f)}`);
      dv.setUint32(f.at, dv.getUint32(f.at, true) + t + f.disp, true);
    }
    for (const s of o.segments) if (s.size) placed.push({ at: at[s.name], hex: Buffer.from(s.bytes).toString('hex') });
  }
  return { placed, entry, pub, end: base };
}

const PYTHON = `
import sys, json, struct, hashlib
from unicorn import *
from unicorn.x86_const import *
job = json.load(open(sys.argv[1]))
R = dict(eax=UC_X86_REG_EAX, ebx=UC_X86_REG_EBX, ecx=UC_X86_REG_ECX, edx=UC_X86_REG_EDX, esi=UC_X86_REG_ESI, edi=UC_X86_REG_EDI, ebp=UC_X86_REG_EBP)
STACK, STOP = 0x20000000, 0x30000000
def port_byte(seed, i, idle):
    s = (seed + (i + 1) * 0x9e3779b1) & 0xffffffff
    s = ((s ^ (s >> 15)) * 0x85ebca6b) & 0xffffffff
    return 0xff if idle else ((s >> 24) | (0x0f if i < 40 else 0)) & 0xff
res = []
for c in job['cases']:
    uc = Uc(UC_ARCH_X86, UC_MODE_32)
    uc.mem_map(0, job['size']); uc.mem_map(0x10000000, 0x100000); uc.mem_map(STACK, 0x10000); uc.mem_map(STOP, 0x1000)
    uc.mem_write(0, open(c['image'], 'rb').read())
    for s in job['placed']: uc.mem_write(s['at'], bytes.fromhex(s['hex']))
    for a, v in c['cin']: uc.mem_write(a, struct.pack('<I', v))
    for r in R.values(): uc.reg_write(r, 0)
    for r, v in c['regs'].items(): uc.reg_write(R[r], v)
    uc.reg_write(UC_X86_REG_ESP, STACK + 0x8000); uc.mem_write(STACK + 0x8000, struct.pack('<I', STOP))
    ports, reads = [], [0]
    def pin(u, port, size, _):
        ports.append('r%x' % port); v = port_byte(c['seed'], reads[0], c['idle']); reads[0] += 1; return v
    def pout(u, port, size, v, _): ports.append('w%x:%d:%d' % (port, size, v & (0xff if size == 1 else 0xffff if size == 2 else 0xffffffff)))
    uc.hook_add(UC_HOOK_INSN, pin, None, 1, 0, UC_X86_INS_IN)
    uc.hook_add(UC_HOOK_INSN, pout, None, 1, 0, UC_X86_INS_OUT)
    try: uc.emu_start(c['entry'], STOP)
    except UcError as e:
        res.append(dict(fail=str(e) + ' at %x' % uc.reg_read(UC_X86_REG_EIP))); continue
    h = lambda b: hashlib.sha256(bytes(b)).hexdigest()[:16]
    res.append(dict(mem='.'.join(h(uc.mem_read(a, n)) for a, n in job['regions']), ports=h(' '.join(ports).encode()), n=len(ports), sp=uc.reg_read(UC_X86_REG_ESP) - STACK - 0x8000))
json.dump(res, open(sys.argv[2], 'w'))
`;

const base = build();
let bad = 0;
const say = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(62)} ${detail}`); };

if (CAPTURE) {
  const dir = mkdtempSync(join(tmpdir(), 'tasm32-')), L = link(base), size = base.mod.u8.length;
  const jobs = cases.map((c, i) => {
    const regs = setup(base, c), image = join(dir, `${i % 48}.${Math.floor(i / 48)}.bin`);
    const top = base.globalAddrs.arena + ARENA + 0x10000;
    writeFileSync(image, base.mod.u8.subarray(0, Math.max(top, ...Object.values(base.globalAddrs).map((a) => a + 0x4000))));
    return { image, regs, seed: c.seed, idle: idleCase(c), entry: L.entry[c.proc],
      cin: CIN.map((n) => [L.pub[n].at, base.mod.dv.getUint32(base.globalAddrs[n], true)]) };
  });
  const golden = [];
  const py = join(dir, 'run.py');
  writeFileSync(py, PYTHON);
  writeFileSync(join(dir, 'job.json'), JSON.stringify({ size, placed: L.placed, regions: regions(base), cases: jobs }));
  const r = spawnSync(PY, [py, join(dir, 'job.json'), join(dir, 'out.json')], { encoding: 'utf8' });
  if (r.status !== 0) { console.log(r.stderr.slice(-2000)); process.exit(1); }
  JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8')).forEach((x, i) => {
    if (x.fail || x.sp !== 4) say(false, `Unicorn: ${cases[i].proc} #${cases[i].k}`, x.fail ?? `the stack moved by ${x.sp}`);
    golden.push({ proc: cases[i].proc, k: cases[i].k, mem: x.mem, ports: x.ports, n: x.n });
  });
  if (bad) process.exit(1);
  writeFileSync(GOLDEN, `${JSON.stringify({ from: 'the .OBJ files of the source release under Unicorn', arena: base.globalAddrs.arena, golden })}\n`);
  console.log(`captured ${golden.length} cases of ${PROCS.length} routines`);
}

const G = JSON.parse(readFileSync(GOLDEN, 'utf8'));
function replay(p, only = null) {
  const wrong = new Map();
  cases.forEach((c, i) => {
    if (only && !only.includes(c.proc)) return;
    const g = G.golden[i], x = runCase(p, c);
    if (g.proc !== c.proc || g.k !== c.k) throw new Error('goldens/tasm32.json is of other cases: capture it again');
    if (x.fail || x.mem !== g.mem || x.ports !== g.ports) wrong.set(c.proc, [...(wrong.get(c.proc) ?? []), x.fail ?? (x.mem !== g.mem ? `#${c.k} memory` : `#${c.k} ports`)]);
  });
  return wrong;
}
if (base.globalAddrs.arena !== G.arena) say(false, 'the arena is where the capture had it', `${base.globalAddrs.arena} against ${G.arena}: capture again`);
const wrong = replay(base);
for (const proc of PROCS) say(!wrong.has(proc), `${proc}: ${PER_PROC} calls, as Turbo Assembler's object code`, wrong.get(proc)?.slice(0, 3).join(', ') ?? '');

const RED = [
  ['patched immediates left as assembled', ['DrawPost', 'R_DrawColumn', 'DrawRotRow'], (s) => s.replace(/(^add \w+\s*,\s*)_valueof_patchd_\d+/gm, "$1305419896")],
  ['two argument registers exchanged', ['DrawRow'], (s) => s.replace(/mov edi, _arg1\nmov esi, _arg2/g, 'mov edi, _arg2\nmov esi, _arg1')],
  ['ja taken as jb', ['DrawRotRow'], (s) => s.replace(/^ja /gm, 'jb ')],
  ['SETFLAG that sets nothing', ['DrawPost'], (s) => s.replace(/^or ecx,ecx$/gm, 'cld')],
];
for (const [what, only, f] of RED) {
  let red = false;
  try { red = replay(build(f), only).size === only.length; } catch (e) { red = e.message; }
  say(red === true, `RED: ${what}`, red === true ? '' : String(red));
}
console.log(bad ? `FAIL gate-tasm32: ${bad}` : `gate-tasm32: OK (${cases.length} calls of ${PROCS.length} routines)`);
process.exit(bad ? 1 : 0);
