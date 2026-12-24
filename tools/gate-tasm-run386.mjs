// gate-tasm-run386.mjs — 386 code from Turbo Assembler modules, translated (src/asm/tasm16.js, cpu 386) and
// EXECUTED, against TASM 3.1's own object code executed by Unicorn.
//
// gate-tasm-run's method on the instructions it has none of: Blake Stone's column and floor drawers (MARKHACK,
// SCALE and D3_DASM2.ASM: 32-bit registers, FS and GS, SHLD, IDIV, and an ADD whose immediate the routine writes
// over), and one procedure per 32-bit operation, flags and all four halves of its two registers observed. Both
// sides start from the same memory and must end with the same registers, flags and memory.
//
// The flags the 386 leaves undefined are not compared: OF after a shift by more than one, AF after any shift.
//
//   node tools/gate-tasm-run386.mjs --capture [--bc=~/Projects/borland/BC31] [--python=python3]
//   node tools/gate-tasm-run386.mjs [--selftest]     # --selftest: a wrong translation must be seen
import { readFileSync, writeFileSync, existsSync, mkdtempSync, readdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { assembleTasm } from '../src/asm/tasm.js';
import { layoutTasm, translateTasm, loadTasm } from '../src/asm/tasm16.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CORPUS = join(ROOT, 'corpus', 'gamesrc-ver', 'bstone');
const GOLDEN = join(ROOT, 'goldens', 'tasm-run386.json');
const DEFINE = 'GAMEVER_RESTORATION_BS1_300';
const opt = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;

// DGROUP at 1000h, the module's _DATA at 100h in it and its externals from 2000h; the code at 3000h; FARDATA at
// 3800h; textures from 4000h; the light table at 6000h; the video window at A000h.
const G = 0x1000, CSP = 0x3000, FAR = 0x3800, DATA_BASE = 0x100, EXT_BASE = 0x2000, STOP_CS = 0xf000, STOP = STOP_CS << 4;
const MEM = 0x110000, PAGE = 4096;

const FORMS = [
  ...['add', 'adc', 'sub', 'sbb', 'cmp', 'and', 'or', 'xor', 'test'].flatMap((op) => [`${op} eax,ebx`, `${op} eax,12345678h`, `${op} ebx,-5`]),
  'inc eax', 'dec eax', 'neg eax', 'not eax', 'setflag ax,ax', 'setflag eax,eax', 'cdq', 'xchg eax,ebx', 'mov eax,ebx',
  ...['shl', 'shr', 'sar'].flatMap((op) => [`${op} eax,1`, `${op} eax,5`, `${op} eax,31`, `${op} eax,cl`]),
  'shld eax,ebx,1', 'shld eax,ebx,7', 'shld eax,ebx,22', 'shrd eax,ebx,1', 'shrd eax,ebx,9',
  'push eax\r\n\tpop ebx', 'push fs\r\n\tmov fs,ax\r\n\tmov bx,fs\r\n\tmov gs,cx\r\n\tpush gs\r\n\tpop ax\r\n\tpop fs',
  'mov [dvar],eax\r\n\tadd [dvar],ebx\r\n\tmov ebx,[dvar]',
  // The flags are undefined after IDIV. By 32 bits of dividend, then by more than its sign says.
  'or bx,1\r\n\tcdq\r\n\tidiv ebx\r\n\tmov ebx,edx\r\n\tcmp ax,ax',
  'and ebx,3fffffffh\r\n\tor ebx,20000000h\r\n\tmov edx,ecx\r\n\tand edx,3\r\n\tidiv ebx\r\n\tmov ebx,edx\r\n\tcmp ax,ax',
  // A 16-bit write leaves the upper half alone.
  'mov ax,cx\r\n\tmov bh,cl',
];
const shiftOf = (f) => (/^sh[rl]d? |^sar /.test(f) ? (/,(1)$/.test(f) ? 0x10 : 0x810) : 0);
const FLAGS_SOURCE = ['.386C', 'IDEAL', 'MODEL MEDIUM,C', 'DATASEG', 'dvar dd 0', 'CODESEG',
  ...FORMS.flatMap((f, k) => [`PROC F${k}`, `PUBLIC F${k}`,
    // EAX = AX:SI and EBX = BX:DX, the incoming flags kept; the flags word left on the stack is written over.
    '\tpushf', '\tshl eax,16', '\tmov ax,si', '\tshl ebx,16', '\tmov bx,dx', '\tand ecx,0ffffh', '\tpopf', `\t${f}`,
    '\tpushf', '\tpop di', '\tpush ax', '\tpop ax', '\tmov si,ax', '\tshr eax,16', '\tmov dx,bx', '\tshr ebx,16', '\tmov ecx,0', '\tcmp cx,cx', '\tretf', 'ENDP']), 'END', ''].join('\r\n');

const FILES = ['markhack.asm', 'scale.asm', 'd3_dasm2.asm', 'flags386.asm'];
if (!existsSync(CORPUS)) {
  const { skip } = await import('./gate-skip.mjs');
  skip('no corpus/gamesrc-ver/bstone', 'see the "fetch" line of targets/bstone.json');
}
const names = readdirSync(CORPUS);
const read = (name) => {
  if (String(name).toLowerCase() === 'flags386.asm') return FLAGS_SOURCE;
  const f = names.find((x) => x.toLowerCase() === String(name).toLowerCase());
  return f ? readFileSync(join(CORPUS, f), 'latin1') : null;
};
const modules = new Map(FILES.map((f) => {
  const mod = assembleTasm(f, { read, defines: [DEFINE] });
  let at = EXT_BASE;
  const ext = new Map([...mod.externs.keys()].map((e) => { const a = at; at += e === 'ylookup' ? 0x400 : 0x10; return [e, a]; }));
  return [f, { file: f, mod, lay: layoutTasm(mod), ext, place: { cs: CSP, dgroup: G, dataBase: DATA_BASE, fardata: FAR, symbol: (n) => ext.get(n), cpu: 386 } }];
}));

function fillBytes(seed, n) {
  const out = new Uint8Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; out[i] = s >>> 24; }
  return out;
}
const words = (...v) => Uint8Array.from(v.flatMap((x) => [x & 255, (x >>> 8) & 255]));
const rng = (seed) => { let s = seed >>> 0; return (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return (s >>> 8) % n; }; };
const hex = (b) => Buffer.from(b).toString('hex');
const pageHash = (mem, p) => createHash('sha1').update(mem.subarray(p * PAGE, (p + 1) * PAGE)).digest('hex').slice(0, 16);

function cases() {
  const out = [];
  const add = (file, proc, k, vars) => {
    const m = modules.get(file), r = rng(7000 + 31 * out.length), image = [];
    for (const [n, v] of Object.entries(vars(r))) if (m.ext.has(n)) image.push([(G << 4) + m.ext.get(n), words(...[v].flat())]);
    out.push({ m, proc, name: `${proc} #${k}`, image, fill: [[FAR << 4, 0x2000, 90 + k], [0x40000, 0x20000, 40 + k], [0x60000, 0x10000, 50 + k], [0xa0000, 0x10000, 60 + k]], regs: {} });
  };
  const light = (r) => ({ shadingtable: [r(64) * 256, 0x6000] });
  // A post of every kind of height: none, short, the view's own, clipped by it.
  for (const proc of ['DrawPost', 'DrawLSPost']) for (let k = 0; k < 14; k++) {
    add('markhack.asm', proc, k, (r) => ({ viewwidth: 320, viewheight: 152, centery: 76, bufferofs: r(3) * 0x4000, bufx: r(80), ylookup: Array.from({ length: 200 }, (_, y) => y * 80),
      postsource: [r(0x400) * 64, 0x4000], postheight: [0, 1, 2, 31, 32, 33, 75, 76, 77, 200, 511, 700, r(800), r(100)][k], ...light(r) }));
  }
  for (const proc of ['R_DrawColumn', 'R_DrawLSColumn']) for (let k = 0; k < 8; k++) {
    add('scale.asm', proc, k, (r) => ({ dc_length: 1 + r(k ? 150 : 1), dc_iscale: [r(0x10000), r(3)], dc_frac: [r(0x10000), r(64)], dc_source: r(0x8000), dc_dest: r(0x3000), dc_seg: 0x4000, ...light(r) }));
  }
  for (const proc of ['MapLSRow', 'F_MapLSRow', 'C_MapLSRow', 'MapRow', 'F_MapRow', 'C_MapRow']) for (let k = 0; k < 6; k++) {
    add('d3_dasm2.asm', proc, k, (r) => ({ mr_rowofs: r(0x2000), mr_count: 1 + r(k ? 80 : 1), mr_xstep: r(0x10000), mr_ystep: r(0x10000), mr_xfrac: r(0x10000), mr_yfrac: r(0x10000), mr_dest: r(0x4000), jimflags: r(0x10000), ...light(r) }));
  }
  const EDGE = [0, 1, 0x7fff, 0x8000, 0xffff];
  FORMS.forEach((form, f) => {
    const r = rng(9000 + f), pick = () => (r(3) ? EDGE[r(EDGE.length)] : r(0x10000));
    for (let j = 0; j < 16; j++) {
      out.push({ m: modules.get('flags386.asm'), proc: `F${f}`, name: `${form.replace(/\s+/g, ' ')} #${j}`, mask: shiftOf(form), image: [], fill: [],
        regs: { ax: pick(), si: pick(), bx: pick(), dx: pick(), cx: [0, 1, 2, 16, 31, 32, 33, 255][j & 7], flags: 0x202 | (r(0x10000) & 0x8d5) } });
    }
  });
  return out;
}
function setUp(c) {
  const sp = 0xfff0 - 4;
  return { image: [...c.image, [(G << 4) + sp, words(0, STOP_CS)]],
    regs: { ax: 0x1111, bx: 0x2222, cx: 0x3333, dx: 0x4444, si: 0x5555, di: 0x6666, bp: 0x7777, sp, ds: G, es: 0x0bad, ss: G, cs: CSP, ip: c.m.lay.labels.get(c.proc).addr, flags: 0x202, ...c.regs } };
}
function memoryOf(fill, image) {
  const mem = new Uint8Array(MEM);
  for (const [a, n, seed] of fill) mem.set(fillBytes(seed, n), a);
  for (const [a, b] of image) mem.set(b, a);
  mem[STOP] = 0xf4;
  return mem;
}
/** The object's segments as the golden holds them, where each goes. */
const linkedImage = (seg) => [[CSP << 4, Buffer.from(seg.text, 'hex')], [(G << 4) + DATA_BASE, Buffer.from(seg.data, 'hex')]];

async function capture() {
  const { readOmf, linkOmf } = await import('./omf.mjs');
  const bc = opt('bc', join(process.env.HOME ?? '', 'Projects', 'borland', 'BC31')), work = mkdtempSync(join(tmpdir(), 'tasm386-'));
  for (const f of names) if (/\.(asm|equ)$/i.test(f)) copyFileSync(join(CORPUS, f), join(work, f.toUpperCase()));
  writeFileSync(join(work, 'FLAGS386.ASM'), FLAGS_SOURCE, 'latin1');
  writeFileSync(join(work, 'RUN.BAT'), FILES.map((f, k) => `tasm /mx /d${DEFINE}=1 ${f.toUpperCase()},M${k}.OBJ > M${k}.LOG\r\n`).join(''));
  const r = spawnSync('dosbox-x', ['-silent', '-nogui', '-nomenu', '-c', `mount c "${bc}"`, '-c', `mount d "${work}"`, '-c', 'd:', '-c', 'path c:\\bin', '-c', 'RUN.BAT', '-c', 'exit'],
    { encoding: 'utf8', env: { ...process.env, SDL_VIDEODRIVER: 'dummy' } });
  if (r.status !== 0) throw new Error(`dosbox-x: ${r.stderr}`);
  const golden = { _doc: "TASM 3.1 object code (Borland C++ 3.1) for Blake Stone's 386 modules and this gate's own flags386.asm, linked by tools/omf.mjs and executed by Unicorn (tools/gate-tasm-run386.mjs --capture).", modules: {}, cases: {} };
  FILES.forEach((f, k) => {
    const log = readFileSync(join(work, `M${k}.LOG`), 'latin1');
    if (!/Error messages:\s+None/.test(log)) throw new Error(`TASM reported errors on ${f}:\n${log}`);
    const o = readOmf(join(work, `M${k}.OBJ`)), text = o.segments.find((s) => /_TEXT$/.test(s.name)), segs = { _DATA: (G << 4) + DATA_BASE, FAR_DATA: FAR << 4 };
    for (const s of o.segments) segs[s.name] ??= s.name === text.name ? CSP << 4 : G << 4;
    const externs = Object.fromEntries(o.externs.map((e) => [e, (G << 4) + modules.get(f).ext.get(e.replace(/^_/, ''))]));
    const linked = linkOmf(o, { segs, groups: { DGROUP: G << 4 }, externs });
    golden.modules[f] = { text: hex(linked.find((s) => s.name === text.name).bytes), data: hex(linked.find((s) => s.name === '_DATA')?.bytes ?? []) };
  });
  const list = cases(), req = list.map((c) => {
    const { regs, image } = setUp(c);
    return { image: [...linkedImage(golden.modules[c.m.file]), ...image].map(([a, b]) => [a, hex(b)]), fill: c.fill, regs, stop: STOP, in_seed: 7, int_xor: [0, 0], steps: 1_000_000 };
  });
  const u = spawnSync(opt('python', process.env.PRISM_PYTHON ?? 'python3'), [join(ROOT, 'tools/oracle/unicorn-tasm.py')], { input: JSON.stringify({ cases: req }), encoding: 'utf8', maxBuffer: 1 << 28 });
  if (u.status !== 0) throw new Error(`unicorn-tasm.py: ${u.stderr}`);
  JSON.parse(u.stdout).results.forEach((res, k) => {
    if (res.error) throw new Error(`${list[k].name}: Unicorn: ${res.error}`);
    const start = memoryOf(req[k].fill, req[k].image.map(([a, h]) => [a, Buffer.from(h, 'hex')])), changed = {};
    res.pages.forEach((h, p) => { if (pageHash(start, p) !== h) changed[p] = h; });
    golden.cases[list[k].name] = { regs: res.regs, flags: res.flags, changed };
  });
  writeFileSync(GOLDEN, `${JSON.stringify(golden)}\n`);
  console.log(`captured ${list.length} cases`);
}

function replay(mutate = (js) => js) {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')), tallies = new Map(), executed = new Map(FILES.map((f) => [f, new Set()]));
  globalThis.__seen386 = executed;
  const source = new Map([...modules].map(([f, m]) => [f, mutate(translateTasm(m.mod, m.lay, m.place)).replace(/\/\* @(\d+) /g, (all, off) => `__seen386.get("${f}").add(${off});${all}`)]));
  for (const c of cases()) {
    const key = c.m.file === 'flags386.asm' ? c.name.replace(/ #\d+$/, '') : c.proc;
    if (!tallies.has(key)) tallies.set(key, { n: 0, pages: 0, wrong: [] });
    const t = tallies.get(key), want = golden.cases[c.name], seg = golden.modules[c.m.file];
    t.n++;
    if (!want) { t.wrong.push(`${c.name}: not in the golden (recapture)`); continue; }
    const { regs, image } = setUp(c), text = Buffer.from(seg.text, 'hex');
    const mine = memoryOf(c.fill, image), ref = memoryOf(c.fill, [...linkedImage(seg), ...image]), D = new DataView(mine.buffer);
    loadTasm(c.m.mod, c.m.lay, D, c.m.mod.fardata.bytes.length ? c.m.place : { ...c.m.place, fardata: undefined });
    // loadTasm zeroes D3_DASM2's uninitialised FARDATA; the case fills it with texture.
    if (c.m.mod.fardata.bytes.length) mine.set(fillBytes(c.fill[0][2], 0x2000), FAR << 4);
    // The instructions' own bytes, which PRISM does not encode -- but for the immediates it keeps, checked here.
    const keeps = new Set([...c.m.lay.patchedImm.values()].flatMap((a) => [a, a + 1, a + 2, a + 3]));
    for (const x of c.m.lay.ins) for (let a = x.off; a < x.off + x.len; a++) if (!keeps.has(a)) mine[(CSP << 4) + a] = text[a];
    const at = mine.findIndex((v, a) => v !== ref[a]);
    if (at >= 0) { t.wrong.push(`${c.name}: the loaded memory differs at ${at.toString(16)}h`); continue; }
    const R = { ...regs };
    try { (0, eval)(source.get(c.m.file))(D, { in: () => 0xff, out() {}, interrupt() {} }).run(R, 1e7); } catch (e) { t.wrong.push(`${c.name}: ${e.message}`); continue; }
    const diffs = [];
    if (R.cs !== STOP_CS || R.ip !== 0) diffs.push(`returned to ${R.cs?.toString(16)}:${R.ip?.toString(16)}`);
    const skip = (r, v) => (r === 'di' && c.mask !== undefined ? v & ~c.mask & 0xfff : v);
    for (const r of ['ax', 'bx', 'cx', 'dx', 'si', 'di', 'bp', 'sp', 'ds', 'es', 'ss']) if (skip(r, R[r]) !== skip(r, want.regs[r])) diffs.push(`${r} ${R[r].toString(16)} vs ${want.regs[r].toString(16)}`);
    if ((R.flags & 0xad5) !== (want.flags & 0xad5)) diffs.push(`flags ${(R.flags & 0xad5).toString(16)} vs ${(want.flags & 0xad5).toString(16)}`);
    for (let p = 0; p < MEM / PAGE; p++) if (pageHash(mine, p) !== (want.changed[p] ?? pageHash(ref, p))) diffs.push(`memory page ${(p * PAGE).toString(16)}h`);
    t.pages += Object.keys(want.changed).length;
    if (diffs.length) t.wrong.push(`${c.name}: ${diffs.slice(0, 4).join('; ')}`);
  }
  return { tallies, executed };
}

if (process.argv.includes('--capture')) await capture();
if (!existsSync(GOLDEN)) { console.log('no goldens/tasm-run386.json: run with --capture first'); process.exit(1); }
if (process.argv.includes('--selftest')) {
  // Each mutation is one the forms above must see: an upper half dropped, a carry out of 32 bits, a segment.
  const MUTATIONS = [['the upper half of EAX lost', (js) => js.replaceAll('hax=_l>>>16', 'hax=0')], ['ADD carries out of 16 bits', (js) => js.replace('_w===4?(_u>4294967295?1:0):', '')],
    ['the patched immediate read as assembled', (js) => js.replace(/_b=rl\(12288,\d+\)>>>0/g, '_b=305419896')], ['GS read as FS', (js) => js.replace(/rb\(gs,/g, 'rb(fs,')]];
  let blind = 0;
  for (const [what, f] of MUTATIONS) {
    const wrong = [...replay(f).tallies.values()].reduce((n, t) => n + t.wrong.length, 0);
    if (!wrong) blind++;
    console.log(`${wrong ? '  ok ' : ' BAD '} ${what}: ${wrong} cases say so`);
  }
  process.exit(blind ? 1 : 0);
}
let bad = 0;
const { tallies, executed } = replay();
for (const [key, t] of tallies) { if (t.wrong.length) bad++; console.log(`${t.wrong.length ? ' BAD ' : '  ok '} ${`${key}: ${t.n} calls, ${t.pages} pages written`.padEnd(70)} ${t.wrong.length ? `${t.wrong.length} wrong; first ${t.wrong[0]}` : ''}`); }
for (const [f, m] of modules) {
  const missed = m.lay.ins.filter((x) => !executed.get(f).has(x.off));
  console.log(`       ${f}: ${m.lay.ins.length - missed.length} of ${m.lay.ins.length} instructions executed${missed.length ? `; never: ${missed.slice(0, 6).map((x) => x.where).join(', ')}` : ''}`);
}
console.log(bad ? `\n${bad} WRONG` : "\nevery 386 routine does what TASM's object code does.");
process.exit(bad ? 1 : 0);
