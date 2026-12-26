/*
 * Drop the internal-linkage functions a translation unit defines and never references.
 *
 * A header's `static inline` helpers are defined in EVERY unit that includes it: FreeCiv's
 * speclist.h gives each of ~190 units its own copy of a dozen list functions, PRISM's stdlib.h
 * gives each unit div and ldiv. gcc emits none of the copies a unit does not use, and without the
 * same rule freeciv-server came out at 281,552 functions for 9,882 names -- 157 MB of JavaScript.
 *
 * Only internal linkage can be decided per unit: an external name may be called from anywhere.
 * The roots are therefore every external definition and every file-scope object's initialiser
 * (a static table of function pointers keeps its targets), and reachability runs from them through
 * the bodies of the internal functions they reach.
 *
 * A reference is ANY identifier node, found by walking the whole node rather than by knowing which
 * node kinds can hold a call: a shadowing local or a label of the same name keeps a function it
 * did not need, which costs a body and nothing else, while a missed reference would let the call
 * fall through to a runtime builtin of the same name (emit.js). Inline assembly is text, so every
 * word in it counts as a reference.
 */

// Keys that lead away from the expression tree: into types (cyclic for a self-referential struct)
// and the symbol table. An identifier node's own name is read before they are skipped.
const SKIP = new Set(['type', 'sym', 'loc', 'scope']);
// An array type of variable length holds its size as an expression: `char names[LEN * count(list)]`
// calls count. A tag's members cannot, and are where a type's cycles are.
function typeRefs(t, out, seen) {
  for (; t && typeof t === 'object' && !seen.has(t); t = t.to ?? t.of ?? t.ret) {
    seen.add(t);
    if (t.vla) collectRefs(t.vla, out, seen);
    if (Array.isArray(t.params)) for (const p of t.params) typeRefs(p?.type ?? p, out, seen);
  }
}
const WORD = /[A-Za-z_$][\w$]*/g;

function collectRefs(node, out, seen = new Set()) {
  if (node === null || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node)) { for (const x of node) collectRefs(x, out, seen); return; }
  if (node.n === 'ident' && typeof node.name === 'string') out.add(node.name);
  if (node.n === 'asm' || node.n === 'asmmsvc' || node.n === 'asmborland') {
    for (const s of JSON.stringify([node.template, node.lines, node.text, node.inputs, node.outputs], (_k, v) => (typeof v === 'bigint' ? Number(v) : v)).match(WORD) ?? []) out.add(s);
  }
  if (node.type) typeRefs(node.type, out, seen);
  for (const k in node) if (!SKIP.has(k)) collectRefs(node[k], out, seen);
}

/**
 * The unit's decls without its unreferenced internal function definitions (nor their prototypes),
 * and the names dropped. The decls array is not mutated.
 */
export function pruneStatics(decls) {
  // Internal linkage: a `static` declaration anywhere in the unit makes the name internal, and a
  // later definition without a storage class keeps it (C99 6.2.2p4, see compile.js).
  const internal = new Set();
  for (const d of decls) {
    if ((d.n === 'func' || (d.n === 'vardecl' && d.type?.k === 'func')) && d.storage === 'static') internal.add(d.name);
  }
  if (!internal.size) return { decls, pruned: new Set() };
  const bodies = new Map();            // internal name -> its definitions (normally one)
  const roots = new Set();
  for (const d of decls) {
    if (d.n === 'func' && internal.has(d.name) && d.storage !== 'extern') {
      (bodies.get(d.name) ?? bodies.set(d.name, []).get(d.name)).push(d);
    } else if (d.n === 'func') {
      collectRefs(d.body, roots);
    } else if (d.n === 'vardecl' && d.type?.k !== 'func') {
      collectRefs(d.init, roots);
      if (d.alias) roots.add(d.alias);
    } else if (d.alias) {
      roots.add(d.alias);
    } else if (d.n !== 'vardecl') {
      collectRefs(d, roots);           // anything else at file scope is kept whole, and so are its references
    }
  }
  const live = new Set();
  const work = [...roots];
  while (work.length) {
    const name = work.pop();
    if (live.has(name)) continue;
    live.add(name);
    for (const d of bodies.get(name) ?? []) {
      const refs = new Set();
      collectRefs(d.body, refs);
      for (const r of refs) if (!live.has(r)) work.push(r);
    }
  }
  const pruned = new Set([...bodies.keys()].filter(n => !live.has(n)));
  if (!pruned.size) return { decls, pruned };
  return {
    decls: decls.filter(d => !((d.n === 'func' || (d.n === 'vardecl' && d.type?.k === 'func')) && pruned.has(d.name))),
    pruned,
  };
}
