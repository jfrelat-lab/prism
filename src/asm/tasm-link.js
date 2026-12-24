// tasm-link.js — give a 16-bit program the Turbo Assembler modules its build links, as C functions.
//
// Two halves, because a linker's work happens at two times here. BEFORE the C is emitted,
// tasmExternData says where each module's _DATA and code segment go -- DGROUP for the data, a far
// block for the code -- and names the module's data publics at their offsets, so `extern int px;` in
// the C resolves to the assembly's px (compile.js externData). AFTER, installTasm loads the images
// (src/asm/tasm16.js loadTasm, every address resolved) and binds each public procedure.
//
// THE BINDING IS BORLAND'S CALLING CONVENTION, and nothing else: `MODEL MEDIUM,C` procedures take
// their arguments right to left on SS:SP, a far return address under them, and return in AX or
// DX:AX; the caller pops the arguments. The C side here is PRISM's, where a far pointer is a linear
// address and a `_seg` pointer a paragraph, so each argument is laid down as the 8086 would see it:
// a word, two words for a long, OFFSET then SEGMENT for a far pointer. The machine runs on PRISM's
// own stack (DGROUP at paragraph 0, so SS = DS = 0 and M.sp is an offset in it), below the C frame
// that made the call.
import { assembleTasm } from './tasm.js';
import { layoutTasm, translateTasm, loadTasm } from './tasm16.js';
import { readOmf } from './omf.js';
import { installFarCall, FROM_C } from './farcall.js';


/**
 * Assemble each file and lay it out. `read(name)` returns a source file's text, or null. `options` is the
 * target's `tasmOptions`: `defines`, TASM's /d for every module, and `cpu`, the machine they run on (tasm16.js).
 */
export function tasmModules(files, read, { defines = [], cpu = 286 } = {}) {
  return files.map((file) => {
    const mod = assembleTasm(file, { read, defines });
    return { file, mod, lay: layoutTasm(mod), cpu };
  });
}

/*
 * BORLAND'S LONG DIVISION, as an object to write to and never to run. On a 386 id Software's JABHACK.ASM puts
 * two NOPs over its first instructions; PRISM's C divides by itself, so the four bytes are all there is of it.
 */
const LDIV = 'LDIV@';

/**
 * The name C knows a module's symbol by. Under `MODEL MEDIUM,C` TASM adds the underscore Borland's C
 * puts on every name, so the source's name is C's; without the language (JABHACK.ASM's `MODEL MEDIUM`)
 * the source spells the underscore itself, and a name without one is not C's at all.
 */
function cName(mod, name) {
  if (mod.model?.includes('c')) return name;
  return name.startsWith('_') ? name.slice(1) : null;
}

/** The blocks compile.js must place before the C resolves its externs. */
export function tasmExternData(modules) {
  const out = [];
  if (modules.some(({ mod, cpu }) => cpu >= 386 && mod.externs.has(LDIV))) out.push({ name: LDIV, size: 4, far: true, align: 16, publics: [] });
  for (const { file, mod, lay } of modules) {
    const publics = [];
    for (const name of mod.publics) {
      const l = mod.data.labels.get(name);
      if (l && cName(mod, name)) publics.push({ name: cName(mod, name), offset: l.offset });
    }
    out.push({ name: `${file}:_DATA`, size: Math.max(mod.data.bytes.length, 2), far: false, align: 16, publics });
    out.push({ name: `${file}:_TEXT`, size: Math.max(lay.size, 2), far: true, align: 16, publics: [] });
    // FARDATA is a segment of its own (Catacomb's rndtable), reached by SEG: a far block. Its publics
    // are C's too: WOLFHACK.C declares `extern char far planepics[8192]`, which WHACK_A.ASM defines there.
    const farPublics = [];
    for (const name of mod.publics) {
      const l = mod.fardata.labels.get(name);
      if (l && cName(mod, name)) farPublics.push({ name: cName(mod, name), offset: l.offset });
    }
    if (mod.fardata.bytes.length) out.push({ name: `${file}:FAR_DATA`, size: mod.fardata.bytes.length, far: true, align: 16, publics: farPublics });
  }
  return out;
}

/**
 * The other object files a project links, as blocks compile.js places before the C resolves its
 * externs (`dataObjects` in a target). `bytesOf(entry)` supplies the file: Node reads it off disk,
 * the browser has fetched it, and both get the same blocks from here.
 *
 *   - `{ file, symbol, far }`: a raw file's bytes as ONE object with a public at its start -- what
 *     Keen Dreams' static/makeobj.c writes, near in DGROUP or in a far segment of its own.
 *   - `{ object }`: an OMF object as it stands (Catacomb 3-D's C3DEHEAD.OBJ): each segment a block,
 *     near when the object puts it in DGROUP, its publics its names. Only pure data is taken -- an
 *     object with fixups or externals is code, or data holding addresses, and would need a linker.
 */
export function dataObjectBlocks(entries, bytesOf) {
  return entries.flatMap((o) => {
    if (o.object) {
      const obj = readOmf(bytesOf(o), o.object);
      if (obj.fixups.length || obj.externs.length) throw new Error(`${o.object}: an object with fixups or externals, which is more than data`);
      const near = new Set(obj.groups.filter((g) => g.name === 'DGROUP').flatMap((g) => g.members));
      return obj.segments.map((s) => {
        const far = !near.has(s.name);
        const publics = obj.publics.filter((p) => p.seg === s.name).map((p) => ({ name: p.name.replace(/^_/, ''), offset: p.offset }));
        return { name: `${o.object}:${s.name}`, bytes: s.bytes, size: s.size, far, align: far ? 16 : 2, publics };
      });
    }
    const bytes = bytesOf(o);
    return [{ name: o.file, bytes, size: bytes.length, far: !!o.far, align: o.far ? 16 : 2, publics: [{ name: o.symbol, offset: 0 }] }];
  });
}

/** The words an argument of type t occupies on the 8086 stack, from PRISM's JS value. */
function argWords(t, v, name) {
  if (!t) throw new Error(`tasm-link: ${name} takes an argument with no prototype in scope`);
  const n = Number(v);
  // A segment:offset far pointer (src/sema/types.js segoff) is already the two words the assembly
  // reads, OFFSET then SEGMENT; a linear one (dos16l) is decomposed normalised.
  if (t.k === 'ptr' && t.size === 4 && !(t.segoff && t.to?.k !== 'func') && !t.to?.k?.startsWith?.('func')) {
    return [n & 15, (n >>> 4) & 0xffff];
  }
  if (t.size === 4) return [n & 0xffff, (n >>> 16) & 0xffff];
  if (t.size <= 2) return [n & 0xffff];
  throw new Error(`tasm-link: ${name} takes a ${t.size}-byte argument`);
}

/** The C value of AX / DX:AX for a return type. */
function result(t, R) {
  if (!t || t.k === 'void' || t.name === 'void') return undefined;
  if (t.k === 'ptr' && t.size === 4) return t.segoff && t.to?.k !== 'func' ? ((R.dx << 16) | R.ax) >>> 0 : ((R.dx << 4) + R.ax) >>> 0;
  if (t.size === 4) return t.signed === false ? (((R.dx << 16) | R.ax) >>> 0) : ((R.dx << 16) | R.ax);
  if (t.size === 1) return t.signed ? ((R.ax << 24) >> 24) : (R.ax & 0xff);
  return t.signed === false || t.k === 'ptr' ? R.ax & 0xffff : ((R.ax << 16) >> 16);
}

/**
 * Load, translate and bind. Returns what was bound. `program` is a compileProgram result built with
 * tasmExternData(modules) in its externData.
 */
export function installTasm(program, modules) {
  const M = program.M;
  const D = M.mod.dv;
  if (M.abi.ptr !== 2 || (M.mod.model !== 'dos16m' && M.mod.model !== 'dos16')) {
    throw new Error(`tasm-link: the modules are bound for DGROUP at 0 with near data; this is ${M.mod.model}`);
  }
  const machine = M.machine;
  const io = {
    // The machine's clock, when interrupts are delivered (src/env/pcirq.js): TASM loops spend it too.
    clock: M.vclock ? M : undefined,
    // ...and its video window (src/env/ega.js), which the modules' drawing goes through.
    win: M.win ?? undefined,
    in: (port, w) => (machine ? machine.read(port, w) : 0xff),
    out: (port, w, v) => { if (machine) machine.write(port, w, v); },
    // The machine's stack at a safepoint, which is where an interrupt is delivered: C's stack pointer
    // follows it down (SS is DGROUP's, 0), so an ISR's frame lands below what the assembly pushed.
    atTick: (sp, ss) => { if (!ss) M.sp = sp & ~1; },
    // M.interrupt speaks Borland's register file (cf/zf/sf flags); the machine a flags word.
    interrupt: (n, R) => {
      if (!M.interrupt) throw new Error(`int ${n.toString(16)}h from assembly, and no interrupt dispatcher is installed`);
      const f = R.flags;
      Object.assign(R, { cf: f & 1, zf: (f >> 6) & 1, sf: (f >> 7) & 1, if: (f >> 9) & 1, df: (f >> 10) & 1 });
      M.interrupt(n, R);
      R.flags = (f & ~0x6c1) | (R.cf & 1) | ((R.zf & 1) << 6) | ((R.sf & 1) << 7) | ((R.if & 1) << 9) | ((R.df & 1) << 10);
    },
  };
  const bound = [];
  // The instructions translated to a refusal (tasm16.js): named here, thrown only if one runs.
  bound.refused = [];

  // Far calls, jumps and returns between modules, C and run-time code: src/asm/farcall.js.
  installFarCall(M, { funcType: (name) => program.funcTypes.get(name) ?? null });
  const runFar = M.farRoute;
  const entries = new Map();             // C name -> far address of a module's public procedure
  const prepared = modules.map(({ file, mod, lay, cpu }) => {
    const text = program.externPlaced.get(`${file}:_TEXT`), data = program.externPlaced.get(`${file}:_DATA`);
    if (text === undefined || data === undefined) throw new Error(`tasm-link: ${file} was not placed at compile time`);
    if (text & 15) throw new Error(`tasm-link: ${file}'s code is not paragraph-aligned`);
    for (const p of mod.procs) {
      const c = cName(mod, p.name);
      if (mod.publics.has(p.name) && c !== null) entries.set(c, (((text >>> 4) << 16) | lay.labels.get(p.name).addr) >>> 0);
    }
    return { file, mod, lay, cpu, text, data };
  });
  for (const { file, mod, lay, cpu, text, data } of prepared) {
    const symbol = (name) => { if (name === LDIV) return program.externPlaced.get(LDIV); const n = cName(mod, name); return n === null ? undefined : M.mod.symbols.get(n)?.addr; };
    // An external procedure's far address: another module's entry, else C's code pointer.
    const func = (name) => { const n = cName(mod, name); return n === null ? undefined : entries.get(n) ?? M.mod.funcs.get(n)?.addr; };
    const far = program.externPlaced.get(`${file}:FAR_DATA`);
    if (far !== undefined && (far & 15)) throw new Error(`tasm-link: ${file}'s FARDATA is not paragraph-aligned`);
    const place = { cs: text >>> 4, dgroup: 0, dataBase: data, fardata: far === undefined ? undefined : far >>> 4, symbol, func, cpu };
    loadTasm(mod, lay, D, place);
    const machineOf = (0, eval)(translateTasm(mod, lay, place))(D, io);
    M.farOwn(text >>> 4, (R) => machineOf.run(R));
    bound.refused.push(...machineOf.refused);
    for (const p of mod.procs) {
      if (!mod.publics.has(p.name)) continue;
      const c = cName(mod, p.name);
      // A public no C declares is still bound, for a C89 implicit call (`int name()`), which passes what the
      // call's own arguments promote to (compile.js implicitTypes). Two calls passing different types leave
      // none to go by: called with any argument, it is refused by name.
      const ft = c === null ? null : program.funcTypes.get(c) ?? { params: null, ret: null, implicit: true };
      if (c === null) continue;
      const entry = lay.labels.get(p.name).addr;
      const params = ft.params ?? [];
      const implicit = !!ft.implicit;
      // An interrupt service routine returns with IRET, so it is entered as INT enters it: FLAGS,
      // then CS:IP. Told apart by its own code -- an IRET and no RET of its own.
      const ownIns = lay.ins.filter((y) => y.item.proc === p.name);
      const isr = ownIns.some((y) => y.op === 'iret') && !ownIns.some((y) => /^ret[nf]?$/.test(y.op));
      if (isr && params.length) throw new Error(`tasm-link: ${p.name} returns with IRET and C gives it parameters`);
      const fn = (...args) => {
        if (implicit && args.length) throw new Error(`tasm-link: ${p.name} called with arguments, no prototype in scope, and calls that disagree on them`);
        const words = [];
        params.forEach((q, i) => words.push(...argWords(q.type, args[i], p.name)));
        const flags = 0x2 | (M.cpu.if << 9);
        const sp = (M.sp & ~1) - 2 * words.length - (isr ? 6 : 4);
        D.setUint16(sp, 0, true);                          // IP
        D.setUint16(sp + 2, FROM_C, true);                 // CS
        if (isr) D.setUint16(sp + 4, flags, true);         // FLAGS, as INT pushes them
        words.forEach((w, k) => D.setUint16(sp + 4 + 2 * k, w, true));
        const R = { ax: 0, bx: 0, cx: 0, dx: 0, si: 0, di: 0, bp: 0, sp, ds: 0, es: 0, ss: 0, cs: text >>> 4, ip: entry, flags };
        // The assembly's stack is below C's: M.sp comes down to it while it runs, or an interrupt
        // delivered meanwhile (pcirq) builds its frame from M.sp, over this one's return address.
        const outerSp = M.sp;
        M.sp = sp;
        try { runFar(R); } finally { M.sp = outerSp; }
        const was = M.cpu.if;
        M.cpu.if = (R.flags >>> 9) & 1;          // a routine may leave interrupts as it found them, or not
        if (!was && M.cpu.if) M.irqPoll?.();
        return result(ft.ret, R);
      };
      program.F[c] = fn;
      program.mod.bindFunc(c, fn);
      bound.push({ name: c, from: file });
    }
  }
  return bound;
}
