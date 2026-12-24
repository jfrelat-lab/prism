// tasm32.js — a flat 32-bit Turbo Assembler module, as C.
//
// A DOS4GW program of the mid-nineties keeps its inner loops in a few TASM modules, called with
// arguments in the registers a `#pragma aux` in a C header names. Each PROC becomes a C function:
// the arguments move into those registers and the body is an __asm block, which src/asm/msvc.js
// translates with its flags, its labels and its refusals. EXTRN data are C externs of the size
// the module gives them, the module's own data are statics (globals when PUBLIC).
//
// SELF-MODIFYING CODE, one form of it: a routine writes a step into the 32-bit immediate of an
// `add reg,12345678h` before its loop, to keep a register free. The site is named by `OFFSET label+2`
// or by `patch equ $+2`, and opcode 81 /0 puts the immediate at +2 for every register but EAX. The
// immediate becomes a static dword the instruction adds and the store writes. Any other
// instruction at such a site is refused.
//
// Read: MODEL/SEGMENT/ENDS/ALIGN/IDEAL/MASM/processor lines (which place code and say nothing about
// it), `=` and EQU constants, DD/DW/DB with one number, EXTRN, PUBLIC, PROC/ENDP, REPT, @@ labels,
// SETFLAG and MASKFLAG (TASM's names for OR and AND). Anything else is refused, with its line.
//
// tools/gate-tasm32.mjs runs the same routines out of the .OBJ files Turbo Assembler wrote, under
// Unicorn, and compares memory and ports.

export class Tasm32Error extends Error {}

const IGNORED = /^(\.?(?:386p?|486p?|586p?|model|code|data)|ideal|masm|align|segment|ends|end|codeseg|dataseg)$/i;
const TYPES = { byte: 'unsigned char', word: 'unsigned short', dword: 'unsigned' };
const DATA = { db: 'byte', dw: 'word', dd: 'dword' };
const ID = '[A-Za-z_@$?][A-Za-z0-9_@$?]*';
const SAME_OP = { setflag: 'or', maskflag: 'and', pushf: 'pushfd', popf: 'popfd' };

const number = (t) => {
  const s = t.toLowerCase();
  const m = /^([0-9][0-9a-f]*)h$/.exec(s);
  if (m) return parseInt(m[1], 16);
  if (/^[01]+b$/.test(s)) return parseInt(s, 2);
  return /^[0-9]+d?$/.test(s) ? parseInt(s, 10) : NaN;
};
/** Watcom's names: data `_x` and code `x_` are both C's `x`. */
const dataName = (n) => (n.startsWith('_') ? n.slice(1) : n);
const codeName = (n) => (n.endsWith('_') ? n.slice(0, -1) : n);

/** Every `#pragma aux NAME [parm [r]...] [value [r]]` that names a convention and no body. */
function conventions(headers) {
  const out = new Map();
  for (const text of headers) {
    for (const m of text.replace(/\r/g, '').replace(/\\\n/g, ' ').matchAll(/^[ \t]*#\s*pragma\s+aux\s+(\w+)\s+([^=\n]*)$/gm)) {
      const list = (word) => [...(new RegExp(`\\b${word}\\s*((?:\\[[^\\]]*\\]\\s*)+)`, 'i').exec(m[2])?.[1] ?? '').matchAll(/\[([^\]]*)\]/g)]
        .map((r) => r[1].trim().toLowerCase()).filter(Boolean);
      out.set(m[1], { parm: list('parm'), value: list('value')[0] ?? null });
    }
    // A prototype with (void) needs no pragma: there is nothing to place.
    for (const m of text.matchAll(/\b(\w+)\s*\(\s*void\s*\)\s*;/g)) if (!out.has(m[1])) out.set(m[1], { parm: [], value: null });
  }
  return out;
}

export function tasm32ToC(text, { file = 'module.asm', headers = [] } = {}) {
  const conv = conventions(headers);
  const lines = [];
  {
    // A DOS text file ends at Ctrl-Z.
    const raw = text.replace(/\x1a[^]*$/, '').replace(/\r/g, '').split('\n').map((l, k) => ({ at: k + 1, s: l.replace(/;.*$/, '').trim() })).filter((l) => l.s);
    for (let i = 0; i < raw.length; i++) {
      const r = /^rept\s+(\S+)$/i.exec(raw[i].s);
      if (!r) { lines.push(raw[i]); continue; }
      const end = raw.findIndex((l, k) => k > i && /^endm$/i.test(l.s));
      if (end < 0 || !(number(r[1]) >= 0)) throw new Tasm32Error(`${file}:${raw[i].at}: REPT without a count or an ENDM`);
      for (let k = 0; k < number(r[1]); k++) lines.push(...raw.slice(i + 1, end));
      i = end;
    }
  }
  const consts = new Map(), data = new Map(), publics = new Set(), procs = [];
  let proc = null, last = null;
  const known = (n) => consts.get(n.toLowerCase());
  /** Constants for their numbers, in decimal; everything else as written. */
  const withConstants = (s) => s.replace(/[A-Za-z0-9_@$?]+/g, (w) => {
    if (/^[0-9]/.test(w)) { const v = number(w); return Number.isNaN(v) ? w : String(v); }
    return known(w) !== undefined ? `(${known(w)})` : w;
  });
  for (const line of lines) {
    const refuse = (why) => { throw new Tasm32Error(`${file}:${line.at}: ${why}: ${line.s}`); };
    const words = line.s.split(/\s+/);
    const op = words[0].toLowerCase();
    let m;
    if (op === 'extrn') {
      m = new RegExp(`^extrn\\s+(${ID})\\s*:\\s*(\\w+)$`, 'i').exec(line.s);
      if (!m || !TYPES[m[2].toLowerCase()]) refuse('an EXTRN of a kind that is not read');
      data.set(m[1], { type: m[2].toLowerCase(), extern: true });
    } else if (op === 'public') { for (const n of line.s.slice(6).split(',')) publics.add(n.trim());
    } else if (op === 'proc') {
      if (proc) refuse('a PROC inside another');
      if (words.length !== 2) refuse('a PROC with arguments or a distance');
      procs.push(proc = { name: words[1], body: [], at: line.at, patches: new Map(), labels: new Map() });
    } else if (op === 'endp') proc = null;
    else if ((m = new RegExp(`^(${ID})\\s*(?:=|\\s+equ\\s)\\s*(.+)$`, 'i').exec(line.s))) {
      const here = /^\$\s*\+\s*(\d+)$/.exec(m[2]);
      if (here && proc) { proc.body.push({ ...line, label: m[1], equ: Number(here[1]) }); continue; }
      const v = withConstants(m[2]);
      if (!/^[-+*()\s0-9]+$/.test(v)) refuse('an EQU that is not a constant');
      consts.set(m[1].toLowerCase(), Function(`"use strict";return(${v})`)());
    } else if ((m = new RegExp(`^(${ID})\\s+(d[bwd])\\s+(\\S+)$`, 'i').exec(line.s)) && !proc) {
      const v = m[3] === '?' ? 0 : number(m[3]);
      if (Number.isNaN(v)) refuse('data other than one number');
      data.set(m[1], { type: DATA[m[2].toLowerCase()], init: v });
    } else if (IGNORED.test(op)) continue;
    else if (!proc) refuse('code outside a PROC');
    else {
      // `label: instruction`, or either alone. Labels do not care about case.
      m = new RegExp(`^(${ID})\\s*:\\s*(.*)$`).exec(line.s);
      if (m) { proc.body.push({ ...line, label: m[1] }); if (m[2]) proc.body.push({ ...line, s: m[2] }); }
      else proc.body.push(line);
    }
    last = line;
  }
  if (proc) throw new Tasm32Error(`${file}:${last.at}: PROC ${proc.name} without an ENDP`);

  // Every label is one name for the module: `OFFSET hp1+2` may only reach its own PROC's.
  const slots = [];
  const out = [];
  for (const p of procs) {
    const cname = codeName(p.name), c = conv.get(cname);
    if (!c) throw new Tasm32Error(`${file}:${p.at}: no header says how ${cname} is called (tasm32.aux)`);
    const L = (n) => `_L_${n.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`;
    for (const l of p.body) if (l.label) p.labels.set(l.label.toLowerCase(), l);
    // The patch sites: a label used as data, with the offset of the immediate.
    for (const l of p.body) {
      if (l.label) continue;
      for (const w of l.s.matchAll(new RegExp(`(offset\\s+)?(${ID})(?:\\s*\\+\\s*(\\d+))?`, 'gi'))) {
        const lab = p.labels.get(w[2].toLowerCase());
        if (!lab || (!w[1] && lab.equ === undefined)) continue;
        const at = p.body.indexOf(lab);
        const ins = p.body.slice(at + 1).find((x) => !x.label);
        const add = /^add\s+(ebx|ecx|edx|esi|edi|ebp)\s*,\s*([0-9][0-9a-f]*h?)$/i.exec(ins?.s ?? '');
        const off = (lab.equ ?? 0) + Number(w[3] ?? 0);
        // A small immediate would be the one-byte form (83 /0), with no dword to patch.
        if (!add || off !== 2 || number(add[2]) <= 127) throw new Tasm32Error(`${file}:${l.at}: ${w[2]} is patched and is not the immediate of an add: ${ins?.s ?? 'nothing'}`);
        if (!ins.slot) {
          ins.slot = `_patch_${slots.length}`;
          slots.push({ name: ins.slot, init: number(add[2]) });
          ins.s = `add ${add[1]}, dword ptr [${ins.slot}]`;
        }
        p.patches.set(lab.label.toLowerCase(), ins.slot);
      }
    }
    const params = c.parm.map((r, k) => ({ r, name: `_arg${k}` }));
    for (const { r } of params) if (!/^e(ax|bx|cx|dx|si|di)$/.test(r)) throw new Tasm32Error(`${file}:${p.at}: ${cname}'s argument in [${r}]`);
    out.push(`unsigned ${cname}(${params.map((x) => `unsigned ${x.name}`).join(', ') || 'void'})`, '{', '__asm {');
    for (const x of params) out.push(`mov ${x.r}, ${x.name}`);
    for (const l of p.body) {
      if (l.label) { if (l.equ === undefined) out.push(`${L(l.label)}:`); continue; }
      const [, name, rest] = /^(\S+)\s*(.*)$/.exec(l.s);
      const op = name.toLowerCase();
      if (op === 'ret') { out.push('jmp _L__return'); continue; }
      if (/^j\w+$/.test(op)) {
        if (!p.labels.has(rest.toLowerCase())) throw new Tasm32Error(`${file}:${l.at}: ${op} out of the PROC: ${l.s}`);
        out.push(`${op} ${L(rest)}`);
        continue;
      }
      let s = rest.replace(new RegExp(`(offset\\s+)?(${ID})(\\s*\\+\\s*2\\b)?`, 'gi'), (all, offs, id, plus) => {
        const slot = p.patches.get(id.toLowerCase());
        return slot ? (offs ? `offset ${slot}` : slot) : all;
      });
      s = withConstants(s).replace(new RegExp(ID, 'g'), (id) => (data.has(id) ? dataName(id) : id));
      out.push(`${SAME_OP[op] ?? op} ${s}`.trim());
    }
    out.push('_L__return:', ...(c.value && c.value !== 'eax' ? [`mov eax, ${c.value}`] : []), '}', '}');
  }
  const decls = [];
  for (const [n, d] of data) {
    decls.push(d.extern ? `extern ${TYPES[d.type]} ${dataName(n)};`
      : `${publics.has(n) ? '' : 'static '}${TYPES[d.type]} ${dataName(n)} = ${d.init};`);
  }
  for (const s of slots) decls.push(`static unsigned ${s.name} = ${s.init};`);
  return { source: `${decls.join('\n')}\n${out.join('\n')}\n`, procs: procs.map((p) => codeName(p.name)), slots: slots.length };
}
