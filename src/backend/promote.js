// promote.js — a unit's file-scope statics that can live in JavaScript variables instead of memory.
//
// A static with internal linkage whose address is never taken can only be reached by its own name, in
// its own unit: no pointer, no other unit, no host code can see its bytes. Such an object can be a
// module-scope `var` -- what V8 keeps in a register across a loop -- instead of a DataView access at a
// constant address on every read. A struct reached only as `s.field`, each field a scalar, is the same
// object cut into one variable per field.
//
// Not when the unit has inline assembly (its operands name objects by their address), nor when the
// program's memory is shared with threads, paged or windowed (memory is then the only copy every
// party agrees on). The variable starts from the memory image when the module is instantiated, so a
// snapshot taken before the run holds its initial value as before.

import * as T from '../sema/types.js';
import { findField } from '../parse/parser.js';

/** A type a variable holds exactly as memory would: integers and floats up to 32 bits, and doubles. */
function promotable(t) {
  if (!t || t.cv?.volatile) return false;
  if (T.isInteger(t)) return t.k === 'enum' || t.size <= 4;
  return T.isFloat(t) && (t.size === 4 || t.size === 8);
}

/** The scalar field `e` names on a struct candidate, or null. */
function scalarField(rec, name) {
  const f = findField(rec, name);
  return f && f.bits === undefined && promotable(f.type) ? f : null;
}

/** Is there a node of one of these kinds under `root`? */
function hasKind(root, kinds) {
  const walk = (x) => {
    if (!x || typeof x !== 'object') return false;
    if (Array.isArray(x)) return x.some(walk);
    if (kinds.has(x.n)) return true;
    for (const k of Object.keys(x)) if (k !== 'type' && k !== 'sym' && k !== 'loc' && walk(x[k])) return true;
    return false;
  };
  return walk(root);
}
const ASM = new Set(['asm', 'asmborland', 'asmmsvc']);

/**
 * `decls`: the unit's top-level declarations; `globals`: its name -> { addr, type } table;
 * `addressTaken(node, set)`: emit.js collectAddressTaken. Returns addr -> { js, type } for every
 * promoted scalar, and for every field of a promoted struct at the field's own address.
 */
export function promoteStatics(decls, globals, addressTaken) {
  const out = new Map();
  if (hasKind(decls, ASM)) return out;
  const scalars = new Map(), structs = new Map(), consts = new Map();
  for (const d of decls) {
    if (d.n !== 'vardecl' || d.alias || d.type?.k === 'func') continue;
    const g = globals.get(d.name);
    if (!g || typeof g.addr !== 'number') continue;
    /*
     * A const object defined here with its initialiser never changes -- writing it is undefined -- so
     * every read here may be the variable, whatever its linkage and even with its address taken:
     * memory keeps the same value for a pointer, another unit or the host. gcc folds these reads too.
     */
    if (d.init && d.storage !== 'extern' && d.type.cv?.const && promotable(d.type)) { consts.set(d.name, g); continue; }
    if (d.storage !== 'static') continue;
    if (promotable(g.type)) scalars.set(d.name, g);
    else if (g.type.k === 'struct' && g.type.complete !== false && !g.type.cv?.volatile) structs.set(d.name, g);
  }
  for (const g of consts.values()) out.set(g.addr, { js: `$s_${g.addr}`, type: g.type });
  if (!scalars.size && !structs.size) return out;
  // A name is looked at, not a binding: a local of the same name that is addressed rules the static
  // out too, which costs a variable and never an answer.
  const taken = new Set();
  addressTaken(decls, taken);
  // `__attribute__((alias("x")))`: a second name, whose address may be taken or which another unit may use.
  for (const d of decls) if (d.alias) taken.add(d.alias);
  for (const n of taken) { scalars.delete(n); structs.delete(n); }
  // A struct used other than as `s.field` on a scalar field -- copied whole, passed, its array field
  // indexed, sizeof'd -- stays in memory, all of it.
  const walk = (x) => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) { for (const y of x) walk(y); return; }
    // `(T)s.f = x` reinterprets the field's bytes: the field needs bytes.
    const target = x.n === 'assign' ? x.lhs : (x.n === 'preinc' || x.n === 'postinc') ? x.expr : null;
    if (target?.n === 'cast') {
      let e = target;
      while (e?.n === 'cast') e = e.expr;
      if (e?.n === 'member' && !e.arrow && e.base?.n === 'ident') structs.delete(e.base.name);
    }
    if (x.n === 'member' && !x.arrow && x.base?.n === 'ident' && structs.has(x.base.name)) {
      if (!scalarField(structs.get(x.base.name).type, x.field)) structs.delete(x.base.name);
      return;
    }
    if (x.n === 'ident' && structs.has(x.name)) structs.delete(x.name);
    for (const k of Object.keys(x)) if (k !== 'type' && k !== 'sym' && k !== 'loc') walk(x[k]);
  };
  walk(decls);
  for (const g of scalars.values()) out.set(g.addr, { js: `$s_${g.addr}`, type: g.type });
  for (const g of structs.values()) {
    for (const f of g.type.fields ?? []) {
      const ff = f.name ? scalarField(g.type, f.name) : null;
      if (ff) out.set(g.addr + ff.offset, { js: `$s_${g.addr + ff.offset}`, type: ff.type });
    }
  }
  return out;
}
