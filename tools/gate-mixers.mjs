// gate-mixers.mjs — Apogee's sound mixers and reverbs as C (src/asm/tasm32.js), against the object code Turbo
// Assembler made of them: MV_MIX, MV_MIX16 and MVREVERB of the 2002 release against the .OBJ files shipped beside
// them, and MV_MIX5, which targets/rott.json builds, against Apogee's library 1.04 (AUDIO_WF.LIB).
//
// These routines rewrite their own constants before each loop: table addresses and the right
// channel's offset in displacements, the rate and the sample size in additions, a count in a shift. The
// object code runs under Unicorn on a copy of PRISM's memory; the whole arena and the mixer's variables
// must agree after each call.
//
//   node tools/gate-mixers.mjs --capture [--python=python3]     needs unicorn; writes goldens/mixers.json
//   node tools/gate-mixers.mjs                                  the replay: hashes, neither needed
//
// RED CONTROLS: patched constants left as assembled, position and rate
// exchanged.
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
const GOLDEN = join(ROOT, 'goldens', 'mixers.json');
const PY = process.argv.find((a) => a.startsWith('--python='))?.slice(9) ?? process.env.PRISM_PYTHON ?? 'python3';
const LIB = join(ROOT, 'corpus', 'rott', 'audiolib');
if (!existsSync(LIB)) { console.log('SKIP gate-mixers: corpus/rott missing (see targets/rott.json)'); process.exit(0); }
const LIB104 = join(ROOT, 'corpus', 'gamesrc-ver', 'audiolib');
if (!existsSync(LIB104)) { console.log('SKIP gate-mixers: corpus/gamesrc-ver/audiolib missing (see targets/rott.json)'); process.exit(0); }
const PER_PROC = 24, ARENA = 0x80000, SRC = 0x40000;
const VARS = ['MV_HarshClipTable', 'MV_MixDestination', 'MV_MixPosition', 'MV_LeftVolume', 'MV_RightVolume', 'MV_SampleSize', 'MV_RightChannelOffset'];
const read = (f, dir) => ({ file: f, ...tasm32ToC(readFileSync(join(dir, 'SOURCE', `${f}.ASM`), 'latin1'), { file: f, headers: [readFileSync(join(dir, 'SOURCE', '_MULTIVC.H'), 'latin1')] }) });
const modules = [...['MV_MIX', 'MV_MIX16', 'MVREVERB'].map((f) => read(f, LIB)), read('MV_MIX5', LIB104)];
const PROCS = modules.flatMap((m) => m.procs);

/** The .OBJ file of a module: a file of the release's, or a member of the library, on a page of its own; the file was mv_mix.asm then. */
function objectOf(file) {
  if (file !== 'MV_MIX5') return new Uint8Array(readFileSync(join(LIB, 'OBJ', `${file}.OBJ`)));
  const lib = readFileSync(join(LIB104, 'origlibs', '104', 'AUDIO_WF.LIB')), page = lib.readUInt16LE(1) + 3;
  for (let at = page; at < lib.length; at += page) {
    if (lib[at] !== 0x80 || !/mv_mix.asm$/i.test(lib.toString('latin1', at + 4, at + 4 + lib[at + 3]))) continue;
    let end = at;
    while ((lib[end] & 0xfe) !== 0x8a) end += lib.readUInt16LE(end + 1) + 3;
    return new Uint8Array(lib.subarray(at, end + lib.readUInt16LE(end + 1) + 3));
  }
  throw new Error('AUDIO_WF.LIB has no mv_mix');
}

function build(mutate = (s) => s) {
  const data = `${VARS.map((v) => `unsigned ${v};`).join('\n')}\nunsigned char arena[${ARENA}];\n`;
  const p = compileProgram([{ file: 'data.c', source: data }, ...modules.map((m) => ({ file: `${m.file}.c`, source: mutate(m.source) }))],
    { resolve: builtinHeaderResolver({}), collect: true, memory: 16 << 20, defines: { __WATCOMC__: '1050' } });
  if (p.failures?.length) throw new Error(p.failures.map((f) => `${f.fn}: ${f.message}`).join('; '));
  return p;
}

const cases = PROCS.flatMap((proc, n) => Array.from({ length: PER_PROC }, (_, k) => {
  let s = (n * 7919 + k * 104729 + 1) >>> 0;
  const r = (m) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 8) % m; };
  return { proc, k, seed: r(1 << 24), n: k < 4 ? k + 1 : 1 + r(512), pos: r(1 << 24), rate: 1 + r(0x20000), dest: 0x1000 + 2 * r(256),
    size: [1, 2, 4][r(3)], right: [1, 2, 0x100, 0x1234][r(4)], left: 0x10000 + 512 * r(63), rightVol: 0x18000 + 512 * r(63), shift: r(8) };
}));

/** The case in PRISM's memory, and its registers. */
function setup(p, c) {
  const A = p.globalAddrs.arena, { u8, dv } = p.mod;
  let s = c.seed;
  for (let i = 0; i < ARENA; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; u8[A + i] = s >>> 24; }
  const values = [A + 0x20000, A + c.dest, 0, A + c.left, A + c.rightVol, c.size, c.right];
  VARS.forEach((v, i) => dv.setUint32(p.globalAddrs[v], values[i], true));
  return /Reverb/.test(c.proc)
    ? { eax: A + SRC, edx: A + c.dest, ebx: /Fast/.test(c.proc) ? c.n : A + c.left, ecx: /Fast/.test(c.proc) ? c.shift : c.n }
    : { eax: c.pos, edx: c.rate, ebx: A + SRC, ecx: c.n };
}
const regions = (p) => [[p.globalAddrs.arena, ARENA], ...VARS.map((v) => [p.globalAddrs[v], 4])];
const hash = (parts) => { const h = createHash('sha256'); for (const b of parts) h.update(b); return h.digest('hex').slice(0, 16); };
function runCase(p, c) {
  const r = setup(p, c);
  try { p.F[c.proc](r.eax, r.edx, r.ebx, r.ecx); } catch (e) { return e.message; }
  return hash(regions(p).map(([a, n]) => p.mod.u8.subarray(a, a + n)));
}

const PYTHON = `
import sys, json, struct, hashlib
from unicorn import *
from unicorn.x86_const import *
job = json.load(open(sys.argv[1]))
R = dict(eax=UC_X86_REG_EAX, ebx=UC_X86_REG_EBX, ecx=UC_X86_REG_ECX, edx=UC_X86_REG_EDX)
STACK, STOP = 0x20000000, 0x30000000
res = []
for c in job['cases']:
    uc = Uc(UC_ARCH_X86, UC_MODE_32)
    uc.mem_map(0, job['size']); uc.mem_map(0x10000000, 0x100000); uc.mem_map(STACK, 0x10000); uc.mem_map(STOP, 0x1000)
    uc.mem_write(0, open(c['image'], 'rb').read())
    for s in job['placed']: uc.mem_write(s['at'], bytes.fromhex(s['hex']))
    for r, v in c['regs'].items(): uc.reg_write(R[r], v)
    uc.reg_write(UC_X86_REG_ESP, STACK + 0x8000); uc.mem_write(STACK + 0x8000, struct.pack('<I', STOP))
    try: uc.emu_start(c['entry'], STOP)
    except UcError as e:
        res.append(dict(fail=str(e) + ' at %x' % uc.reg_read(UC_X86_REG_EIP))); continue
    h = hashlib.sha256()
    for a, n in job['regions']: h.update(bytes(uc.mem_read(a, n)))
    res.append(dict(mem=h.hexdigest()[:16]))
json.dump(res, open(sys.argv[2], 'w'))
`;

let bad = 0;
const say = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(62)} ${detail}`); };
const base = build();

if (process.argv.includes('--capture')) {
  let at = 0x10000000;
  const placed = [], entry = {}, objs = [];
  for (const m of modules) {
    const o = readOmf(objectOf(m.file), m.file), seg = {};
    for (const s of o.segments) { seg[s.name] = at; at += (s.size + 0xfff) & ~0xfff; }
    for (const q of o.publics) entry[q.name.replace(/_$/, '')] = seg[q.seg] + q.offset;
    objs.push({ o, seg });
  }
  for (const { o, seg } of objs) {
    for (const f of o.fixups) {
      const s = o.segments.find((x) => x.name === f.seg), dv = new DataView(s.bytes.buffer, s.bytes.byteOffset, s.bytes.length);
      const t = f.target.extern ? base.globalAddrs[f.target.extern.replace(/^_/, '')] : seg[f.target.seg];
      if (t === undefined || f.loc !== 9 || !f.segRel) throw new Error(`a fixup this linker does not make: ${JSON.stringify(f)}`);
      dv.setUint32(f.at, dv.getUint32(f.at, true) + t + f.disp, true);
    }
    for (const s of o.segments) if (s.size) placed.push({ at: seg[s.name], hex: Buffer.from(s.bytes).toString('hex') });
  }
  const dir = mkdtempSync(join(tmpdir(), 'mixers-'));
  const top = Math.max(...Object.values(base.globalAddrs)) + ARENA + 0x1000;
  const jobs = cases.map((c, i) => {
    const regs = setup(base, c), image = join(dir, `${i}.bin`);
    writeFileSync(image, base.mod.u8.subarray(0, top));
    return { image, regs, entry: entry[c.proc] };
  });
  writeFileSync(join(dir, 'run.py'), PYTHON);
  writeFileSync(join(dir, 'job.json'), JSON.stringify({ size: base.mod.u8.length, placed, regions: regions(base), cases: jobs }));
  const r = spawnSync(PY, [join(dir, 'run.py'), join(dir, 'job.json'), join(dir, 'out.json')], { encoding: 'utf8' });
  if (r.status !== 0) { console.log(r.stderr.slice(-2000)); process.exit(1); }
  const out = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
  out.forEach((x, i) => { if (x.fail) say(false, `Unicorn: ${cases[i].proc} #${cases[i].k}`, x.fail); });
  if (bad) process.exit(1);
  writeFileSync(GOLDEN, `${JSON.stringify({ from: 'audiolib/OBJ/MV_MIX.OBJ, MV_MIX16.OBJ and MVREVERB.OBJ, and mv_mix5 of the 1.04 library, under Unicorn', arena: base.globalAddrs.arena, golden: out.map((x) => x.mem) })}\n`);
  console.log(`captured ${out.length} calls of ${PROCS.length} routines`);
}

const G = JSON.parse(readFileSync(GOLDEN, 'utf8'));
const replay = (p) => { const w = new Map(); cases.forEach((c, i) => { const x = runCase(p, c); if (x !== G.golden[i]) w.set(c.proc, [...(w.get(c.proc) ?? []), `#${c.k} ${x}`]); }); return w; };
if (base.globalAddrs.arena !== G.arena) say(false, 'the arena is where the capture had it', `${base.globalAddrs.arena} against ${G.arena}: capture again`);
const wrong = replay(base);
for (const proc of PROCS) say(!wrong.has(proc), `${proc}: ${PER_PROC} calls, as Turbo Assembler's object code`, wrong.get(proc)?.slice(0, 2).join(', ') ?? '');

// Each control names the routines it must turn red.
for (const [what, only, f] of [
  ['patched constants left as assembled', PROCS.filter((x) => !/Reverb$/.test(x)), (s) => s.replace(/^(mov (?:byte ptr |dword ptr )?\[eax\]\s*,\s*(?:e[bd]x|[bc]l))$/gm, 'nop')],
  ['position and rate exchanged', PROCS.filter((x) => /^MV_Mix/.test(x)), (s) => s.replace('mov eax, _arg0\nmov edx, _arg1', 'mov eax, _arg1\nmov edx, _arg0').replace(/mov eax, _arg0\nmov edx, _arg1/g, 'mov eax, _arg1\nmov edx, _arg0')],
]) {
  let red;
  try { const w = replay(build(f)); red = only.filter((x) => !w.has(x)); } catch (e) { red = [e.message]; }
  say(!red.length, `RED: ${what}`, red.join(' '));
}
console.log(bad ? `FAIL gate-mixers: ${bad}` : `gate-mixers: OK (${cases.length} calls of ${PROCS.length} routines)`);
process.exit(bad ? 1 : 0);
