// structure.js — gotos as JavaScript's own labelled statements, where their shape allows it.
//
// flatten.js makes any label reachable by turning the whole function into one `for(;;) switch(_pc)`
// state machine. That is exact, and for a big function it is ruinous: DOSBox's CPU core, a loop
// around a 256-way switch with `goto restart_opcode`, `goto illegal_opcode` and `goto decode_end`
// in it, came out as a 1.1 MB function V8 never optimises -- the emulator's interpreter ran inside
// V8's interpreter. Most gotos are not that general. This pass rewrites the three shapes structured
// code is made of, and gives up (the caller then flattens) on anything else:
//
//   forward, to a label later in the same statement list: the statements from the first goto's
//   up to the label are wrapped in a labelled block, and the goto is `break L` --
//       L: { ... goto ... }  label-statement
//   backward, to a label earlier in the same list (or the label's own statement): the statements
//   from the label to the last goto's are wrapped in a loop that runs once, and the goto is
//   `continue L` --
//       L: for (;;) { label-statement ... goto ... ; break; }
//   into a switch, to a label among the switch body's statements (`default: illegal_opcode:`): a
//   case only the jump can select is put there, and the goto re-enters the switch with it --
//       L: for (;;) { switch (_rd !== null ? _rd : disc) { ... case "L": ... } break; }
//
// Every goto must lie inside the list that holds its label: a jump INTO a block is not structured.
// The wrapped ranges of one list must nest. The loops this adds would catch a C `break` or
// `continue` meant for an enclosing loop or switch, so those are labelled with their real target.
//
// The result uses three node kinds the emitter knows: `lwrap` (a labelled block or once-loop),
// `jump` (break/continue to a JS label, `redispatch` to re-enter a switch), and `case` with a
// `sentinel` instead of a value; and `jsLabel` on loops and switches a break/continue names.

let seq = 0;
const fresh = (hint) => `_s${seq++}_${hint.replace(/\W/g, '_')}`;

const STOP = Symbol('not structured');
// Why the last structureGotos call gave up, for the size report (emit.js PRISM_BIG_FUNCTIONS).
let reason = null;
const giveUp = (why) => { reason = why; throw STOP; };

/** The rewritten body, or null when its gotos are not of the shapes above. */
export function structureGotos(body, { intType = null, why = null } = {}) {
  reason = null;
  try {
    let b = liftElseLabels(body);
    if (intType) b = hopForward(enterBlocks(b, intType), intType);
    return structure(b);
  } catch (e) { if (e === STOP) { if (why) why.reason = reason; return null; } throw e; }
}

/*
 * A goto from outside a block to a label inside it, through ifs and loops (ceval.c: `if (throwflag)
 * { ...; goto on_error; }` before `for (;;) { ... on_error: ... }`; LOAD_GLOBAL's inlined lookup
 * `goto load_global_error;` into `if (x == NULL) { x = ...; if (x == NULL) { load_global_error: ...`).
 * When the goto and the statement holding the label are items of one list, the jump becomes a flag
 * and a jump to that statement, and the way down to the label takes the flag:
 *     _f = 1; goto entry;   ...   entry: if (_f || c) { if (!_f) { before... } for (;;) { if (_f) { _f = 0; goto L; } ... L: ...
 * an if's condition is forced (`_f || c` toward its then branch, `!_f && c` toward its else), the
 * statements before the way down are skipped, and the list that holds L jumps to it. A loop is entered
 * only when entering skips nothing: no init, no condition or a constant true one. Not when what must be
 * skipped declares or labels anything. Every goto is then in the list that holds its label. The flag is
 * declared at the function's top.
 */
function enterBlocks(body, intType) {
  const num = (v) => ({ n: 'num', value: BigInt(v), type: intType });
  const SKIP = new Set(['type', 'sym', 'loc']);
  const walk = (n, fn) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const x of n) walk(x, fn); return; }
    fn(n);
    for (const k of Object.keys(n)) if (!SKIP.has(k)) walk(n[k], fn);
  };
  const has = (n, pred) => { let f = false; walk(n, (x) => { if (pred(x)) f = true; }); return f; };
  const holdsLabel = (n, name) => has(n, (x) => x.n === 'label' && x.name === name);
  const gotosIn = (n) => { const s = new Set(); walk(n, (x) => { if (x.n === 'goto') s.add(x.label); }); return s; };
  const enterableLoop = (s) => (s.n === 'for' && !s.init && (!s.cond || (s.cond.n === 'num' && s.cond.value != 0)))
    || (s.n === 'while' && s.cond?.n === 'num' && s.cond.value != 0) || s.n === 'do';
  const labelChainHas = (it, name) => { for (let x = it; x?.n === 'label'; x = x.body) if (x.name === name) return true; return false; };
  const decls = [];
  let changed = false;

  /** The statement `s` (holding label `name`) rewritten to be entered with flag `fid` set, or null. */
  const enterStmt = (s, name, fid) => {
    const set0 = { n: 'exprstmt', expr: { n: 'assign', op: '=', lhs: fid, rhs: num(0), type: intType } };
    const enterList = (items) => {
      const k = items.findIndex((it) => labelChainHas(it, name));
      if (k >= 0) {
        /*
         * From label to label, not straight to L: a jump from the top over a label that backward gotos
         * reach would cross that label's loop (ceval.c's fast_next_opcode lies between the loop's top
         * and on_error). Each hop spans two neighbouring labels, so its range nests in theirs.
         */
        const hops = [];
        items.forEach((it, i) => { if (i < k && it?.n === 'label') hops.push(i); });
        const firstName = (it) => it.name;
        const jumpTo = (target, last) => ({ n: 'if', cond: fid, then: { n: 'block', items: [...(last ? [set0] : []), { n: 'goto', label: target }] }, els: null });
        const out = items.slice();
        const chain = [...hops, k];
        for (let h = 0; h < hops.length; h++) {
          const i = hops[h], next = chain[h + 1];
          const target = next === k ? name : firstName(items[next]);
          let inner = out[i];
          const wrap = (lab) => (lab.body?.n === 'label' ? { ...lab, body: wrap(lab.body) } : { ...lab, body: { n: 'block', items: [jumpTo(target, next === k), lab.body] } });
          out[i] = wrap(inner);
        }
        return [jumpTo(hops.length ? firstName(items[hops[0]]) : name, !hops.length), ...out];
      }
      const m = items.findIndex((it) => holdsLabel(it, name));
      if (m < 0) return null;
      const sub = enterStmt(items[m], name, fid);
      if (!sub) return null;
      const before = items.slice(0, m);
      if (has(before, (x) => x.n === 'label' || x.n === 'case' || x.n === 'default' || x.n === 'vardecl' || x.n === 'decls' || x.n === 'typedef' || x.n === 'tagdecl')) return null;
      const notF = { n: 'unary', op: '!', expr: fid, type: intType };
      return [...(before.length ? [{ n: 'if', cond: notF, then: { n: 'block', items: before }, els: null }] : []), sub, ...items.slice(m + 1)];
    };
    const branch = (x) => (x?.n === 'block' ? enterStmt(x, name, fid) : x ? enterStmt({ n: 'block', items: [x] }, name, fid) : null);
    switch (s.n) {
      case 'label': { const b = enterStmt(s.body, name, fid); return b && { ...s, body: b }; }
      case 'block': { const items = enterList(s.items); return items && { ...s, items }; }
      case 'if':
        if (holdsLabel(s.then, name)) { const t = branch(s.then); return t && { ...s, cond: { n: 'bin', op: '||', a: fid, b: s.cond, type: intType }, then: t }; }
        if (holdsLabel(s.els, name)) { const e = branch(s.els); return e && { ...s, cond: { n: 'bin', op: '&&', a: { n: 'unary', op: '!', expr: fid, type: intType }, b: s.cond, type: intType }, els: e }; }
        return null;
      default:
        if (enterableLoop(s)) { const b = branch(s.body); return b && { ...s, body: b }; }
        return null;
    }
  };

  const visit = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(visit); return; }
    if (n.n === 'block') {
      const items = n.items;
      for (let j = 0; j < items.length; j++) {
        if (!items[j] || items[j].n === 'case' || items[j].n === 'default') continue;
        const outside = new Set();
        items.forEach((it, i) => { if (i !== j) for (const g of gotosIn(it)) if (!labelChainHas(items[j], g) && holdsLabel(items[j], g)) outside.add(g); });
        const entries = [];
        for (const name of outside) {
          const flag = fresh(`enter_${name}`), entry = fresh(`entry_${name}`);
          const fid = { n: 'ident', name: flag, type: intType };
          const entered = enterStmt(items[j], name, fid);
          if (!entered) continue;
          decls.push({ n: 'vardecl', name: flag, type: intType, storage: null, init: { n: 'init', expr: num(0) } });
          const set1 = { n: 'exprstmt', expr: { n: 'assign', op: '=', lhs: fid, rhs: num(1), type: intType } };
          const rw = (x) => {
            if (!x || typeof x !== 'object') return x;
            if (Array.isArray(x)) return x.map(rw);
            if (x.n === 'goto' && x.label === name) return { n: 'block', items: [set1, { n: 'goto', label: entry }] };
            const o = {};
            for (const k of Object.keys(x)) o[k] = SKIP.has(k) ? x[k] : rw(x[k]);
            return o;
          };
          for (let i = 0; i < items.length; i++) if (i !== j) items[i] = rw(items[i]);
          items[j] = entered;
          entries.push(entry);
          changed = true;
        }
        if (entries.length) items[j] = entries.reduce((body, name) => ({ n: 'label', name, body }), items[j]);
      }
    }
    for (const k of Object.keys(n)) if (!SKIP.has(k)) visit(n[k]);
  };
  const copy = structuredCloneAst(body);
  visit(copy);
  if (!changed) return body;
  return { ...copy, items: [{ n: 'decls', decls }, ...copy.items] };
}

/*
 * A forward goto over another label of its list -- ceval.c's `goto on_error` before `fast_next_opcode:`,
 * which backward gotos make a loop head -- would need a block that starts outside that loop and ends
 * inside it. It goes from label to label instead: a flag, a jump to the first label after it, and at
 * the head of each label's statement up to L a jump on to the next while the flag is set:
 *     _f = 1; goto A;  ...  A: { if (_f) goto B; ... }  ...  B: { if (_f) { _f = 0; goto L; } ... }  ...  L:
 * Each hop spans neighbouring labels, so its range nests in theirs. The flags are declared at the top.
 */
function hopForward(body, intType) {
  const num = (v) => ({ n: 'num', value: BigInt(v), type: intType });
  const SKIP = new Set(['type', 'sym', 'loc']);
  const decls = [];
  const chainNames = (it) => { const out = []; for (let x = it; x?.n === 'label'; x = x.body) out.push(x.name); return out; };
  const gotosIn = (n, out = new Set()) => {
    if (!n || typeof n !== 'object') return out;
    if (Array.isArray(n)) { for (const x of n) gotosIn(x, out); return out; }
    if (n.n === 'goto') out.add(n.label);
    for (const k of Object.keys(n)) if (!SKIP.has(k)) gotosIn(n[k], out);
    return out;
  };
  let changed = false;
  const visit = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(visit); return; }
    for (const k of Object.keys(n)) if (!SKIP.has(k)) visit(n[k]);
    if (n.n !== 'block') return;
    const items = n.items;
    const labelAt = [];                                   // indices of label items
    const where = new Map();                              // name -> index
    items.forEach((it, i) => { const ns = chainNames(it); if (ns.length) { labelAt.push(i); for (const nm of ns) where.set(nm, i); } });
    if (labelAt.length < 2) return;
    for (const [name, k] of where) {
      // the items before k with a goto to `name` and a label between them and k
      const from = [];
      for (let i = 0; i < k; i++) if (gotosIn(items[i]).has(name) && labelAt.some((r) => r > i && r < k)) from.push(i);
      if (!from.length) continue;
      const flag = fresh(`hop_${name}`);
      const fid = { n: 'ident', name: flag, type: intType };
      const set = (v) => ({ n: 'exprstmt', expr: { n: 'assign', op: '=', lhs: fid, rhs: num(v), type: intType } });
      decls.push({ n: 'vardecl', name: flag, type: intType, storage: null, init: { n: 'init', expr: num(0) } });
      const nextLabel = (i) => labelAt.find((r) => r > i);
      for (const i of from) {
        const first = chainNames(items[nextLabel(i)])[0];
        const rw = (x) => {
          if (!x || typeof x !== 'object') return x;
          if (Array.isArray(x)) return x.map(rw);
          if (x.n === 'goto' && x.label === name) return { n: 'block', items: [set(1), { n: 'goto', label: first }] };
          const o = {};
          for (const kk of Object.keys(x)) o[kk] = SKIP.has(kk) ? x[kk] : rw(x[kk]);
          return o;
        };
        items[i] = rw(items[i]);
      }
      // the hops: every label item after the first goto and before k
      const lo = Math.min(...from);
      const hopsAt = labelAt.filter((r) => r > lo && r < k);
      hopsAt.forEach((r, h) => {
        const last = h === hopsAt.length - 1;
        const target = last ? name : chainNames(items[hopsAt[h + 1]])[0];
        const check = { n: 'if', cond: fid, then: { n: 'block', items: [...(last ? [set(0)] : []), { n: 'goto', label: target }] }, els: null };
        const wrap = (lab) => (lab.body?.n === 'label' ? { ...lab, body: wrap(lab.body) } : { ...lab, body: { n: 'block', items: [check, lab.body] } });
        items[r] = wrap(items[r]);
      });
      changed = true;
    }
  };
  const copy = structuredCloneAst(body);
  visit(copy);
  if (!changed) return body;
  return { ...copy, items: [{ n: 'decls', decls }, ...copy.items] };
}

/** A deep copy of the statement tree; type, symbol and location objects are shared, not copied. */
function structuredCloneAst(n) {
  if (!n || typeof n !== 'object') return n;
  if (Array.isArray(n)) return n.map(structuredCloneAst);
  const o = {};
  for (const k of Object.keys(n)) o[k] = (k === 'type' || k === 'sym' || k === 'loc') ? n[k] : structuredCloneAst(n[k]);
  return o;
}

/*
 * A label at the start of an if chain's last else, reached from an earlier branch (CPython's ceval.c:
 * BINARY_SUBSCR's `if (...) { ... else goto slow_get; } else slow_get: x = PyObject_GetItem(v, w);`,
 * BINARY_ADD's `if (ints) { ... goto slow_add; } else if (strings) { ... } else { slow_add: ... }`) is
 * a jump into another branch, which no shape above takes. Rewritten, it is forward jumps in one list:
 *     { if (c1) { T1; goto end; } else if (c2) { T2; goto end; }  L: S...;  end: ; }
 * exact for any way into L -- a goto, every condition false -- and out of each Ti (it skips the last
 * else, as before). The last else's items join the new block, which is a scope of its own.
 */
function liftElseLabels(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) { let ch = false; const out = node.map((x) => { const y = liftElseLabels(x); if (y !== x) ch = true; return y; }); return ch ? out : node; }
  if (node.n === 'if') {
    const branches = [];
    let cur = node;
    while (cur?.n === 'if') { branches.push(cur); cur = cur.els; }
    const last = cur;
    const startsWithLabel = last && (last.n === 'label' || (last.n === 'block' && last.items[0]?.n === 'label'));
    if (startsWithLabel) {
      const end = fresh('else_end');
      let chain = null;
      for (let i = branches.length - 1; i >= 0; i--) {
        const br = branches[i];
        chain = { ...br, then: { n: 'block', items: [liftElseLabels(br.then), { n: 'goto', label: end }] }, els: chain };
      }
      const tail = last.n === 'block' ? last.items : [last];
      return { n: 'block', items: [chain, ...liftElseLabels(tail), { n: 'label', name: end, body: { n: 'empty' } }] };
    }
  }
  let changed = false;
  const out = {};
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'sym' || k === 'loc') { out[k] = node[k]; continue; }
    out[k] = liftElseLabels(node[k]);
    if (out[k] !== node[k]) changed = true;
  }
  return changed ? out : node;
}

// Statement fields that hold statements: everything else (conditions, initialisers) is expression.
const isList = (s) => s && (s.n === 'block');
const subStatements = (s) => {
  switch (s.n) {
    case 'block': return s.items;
    case 'if': return [s.then, s.els].filter(Boolean);
    case 'while': case 'do': case 'for': case 'switch': return [s.body];
    case 'label': case 'case': case 'default': return [s.body];
    default: return [];
  }
};

function structure(body) {
  /*
   * 1. Where each label is: the list (a block's items) that holds it and its index there, and
   *    whether that list is a switch's body. A label anywhere else -- `if (c) L: s;` -- gives up.
   */
  const labels = new Map();             // name -> { list, k, sw }
  const switchBodies = new WeakSet();
  const findLabels = (s, list, k, sw) => {
    if (!s || typeof s !== 'object') return;
    if (s.n === 'label') {
      if (!list) giveUp('a label on a statement that is not in a list (`if (c) L: s;`)');
      if (labels.has(s.name)) giveUp(`label '${s.name}' defined twice`);
      labels.set(s.name, { list, k, sw });
      findLabels(s.body, list, k, sw);  // `A: B: stmt` -- both at this place
      return;
    }
    if ((s.n === 'case' || s.n === 'default') && list && sw) { findLabels(s.body, list, k, sw); return; }
    if (isList(s)) {
      const inSwitch = switchBodies.has(s);
      s.items.forEach((it, i) => findLabels(it, s.items, i, inSwitch));
      return;
    }
    if (s.n === 'switch' && s.body?.n === 'block') {
      switchBodies.add(s.body);
      findLabels(s.body, null, 0, false);
      return;
    }
    for (const c of subStatements(s)) findLabels(c, null, 0, false);
  };
  findLabels(body, null, 0, false);
  if (!labels.size) return null;

  /*
   * 2. Each goto, with the chain of lists it sits in: the label's list must be one of them, and
   *    the goto's index there (the item that contains it) says forward or backward.
   */
  const plan = new Map();               // list -> [{ name, k, fwd: [j...], bwd: [j...], sw }]
  const entry = (name) => {
    const l = labels.get(name);
    let arr = plan.get(l.list);
    if (!arr) plan.set(l.list, arr = []);
    let e = arr.find((x) => x.name === name);
    if (!e) arr.push(e = { name, k: l.k, sw: l.sw, fwd: [], bwd: [] });
    return e;
  };
  const findGotos = (s, chain) => {
    if (!s || typeof s !== 'object') return;
    if (s.n === 'gotoexpr' || s.n === 'labeladdr') giveUp('a computed goto');
    if (s.n === 'goto') {
      const l = labels.get(s.label);
      if (!l) giveUp(`goto '${s.label}' with no label of that name`);
      const at = chain.find((c) => c.list === l.list);
      if (!at) giveUp(`goto '${s.label}' into a block`);
      const e = entry(s.label);
      if (!l.sw) (at.i < l.k ? e.fwd : e.bwd).push(at.i);
      return;
    }
    if (isList(s)) { s.items.forEach((it, i) => findGotos(it, [...chain, { list: s.items, i }])); return; }
    for (const c of subStatements(s)) findGotos(c, chain);
  };
  findGotos(body, []);

  /*
   * 3. The ranges each list wraps, which must nest. A label no goto reaches needs none.
   */
  const ranges = new Map();             // list -> [{ s, e, kind, label, name }]
  const jumps = new Map();              // label name -> { kind: 'break'|'continue'|'redispatch', js }
  for (const [list, arr] of plan) {
    const rs = [];
    for (const e of arr) {
      if (e.sw) { jumps.set(e.name, { kind: 'redispatch', js: fresh(e.name) }); continue; }
      if (e.fwd.length && e.bwd.length) {
        // Both: `L: for(;;) {...}` for the backward ones, and the forward ones break to just before it.
        const fl = fresh(`${e.name}_f`), bl = fresh(`${e.name}_b`);
        rs.push({ s: Math.min(...e.fwd), e: e.k, kind: 'block', label: fl });
        rs.push({ s: e.k, e: Math.max(...e.bwd) + 1, kind: 'loop', label: bl });
        jumps.set(e.name, { kind: 'both', fwdJs: fl, bwdJs: bl, k: e.k });
      } else if (e.fwd.length) {
        const fl = fresh(e.name);
        rs.push({ s: Math.min(...e.fwd), e: e.k, kind: 'block', label: fl });
        jumps.set(e.name, { kind: 'break', js: fl });
      } else if (e.bwd.length) {
        const bl = fresh(e.name);
        rs.push({ s: e.k, e: Math.max(...e.bwd) + 1, kind: 'loop', label: bl });
        jumps.set(e.name, { kind: 'continue', js: bl });
      }
    }
    /*
     * Crossing ranges nest when one grows: a forward block may start earlier (it only has to hold
     * its gotos) and a backward once-loop may end later (it breaks after its last item). ceval.c's
     * loop body has `goto on_error` before the switch and `goto fast_block_end` in it, with on_error
     * between them: [0,11) and [10,16) nest once the second starts at 0. Not over a declaration,
     * whose scope the wrapper would close.
     */
    const declares = (from, to) => list.slice(from, to).some((it) => it && (it.n === 'decls' || it.n === 'vardecl' || it.n === 'typedef' || it.n === 'tagdecl'));
    for (let moved = true, guard = 0; moved && guard < 10000; guard++) {
      moved = false;
      for (const a of rs) for (const b of rs) {
        if (a === b || a.e <= b.s || b.e <= a.s) continue;
        if ((a.s >= b.s && a.e <= b.e) || (b.s >= a.s && b.e <= a.e)) continue;
        if (a.kind === 'block' && a.s > b.s && a.e >= b.e && !declares(b.s, a.s)) { a.s = b.s; moved = true; }
        else if (a.kind === 'loop' && a.e < b.e && a.s <= b.s && !declares(a.e, b.e)) { a.e = b.e; moved = true; }
      }
    }
    for (const a of rs) for (const b of rs) {
      if (a === b) continue;
      const disjoint = a.e <= b.s || b.e <= a.s;
      const inside = (a.s >= b.s && a.e <= b.e) || (b.s >= a.s && b.e <= a.e);
      if (!disjoint && !inside) giveUp('wrapped label ranges that cross');
    }
    ranges.set(list, rs);
  }

  /*
   * 4. Rebuild. `targets` is the stack of what a C break/continue can mean (loops and switches)
   *    and of the loops this pass added; a break or continue with an added loop between it and its
   *    target names the target.
   */
  const targets = [];
  const labelFor = (t) => (t.node.jsLabel ??= fresh('loop'));
  const rebuildJumpOut = (s) => {
    const want = s.n === 'continue' ? (t) => t.loop : (t) => t.loop || t.sw;
    let crossed = false;
    for (let i = targets.length - 1; i >= 0; i--) {
      const t = targets[i];
      if (t.added) { crossed = true; continue; }
      if (!want(t)) continue;
      return crossed ? { ...s, label: labelFor(t) } : s;
    }
    return s;
  };
  const redispatchOf = new Map();       // switch node -> { loop, var }
  const switchOfLabel = new Map();      // label name -> its switch's redispatch record

  const rebuild = (s, curSwitch) => {
    if (!s || typeof s !== 'object') return s;
    switch (s.n) {
      case 'goto': {
        const j = jumps.get(s.label);
        if (j.kind === 'redispatch') {
          const r = switchOfLabel.get(s.label);
          if (!r) giveUp(`goto '${s.label}' into a switch from outside it`);
          return { n: 'jump', kind: 'redispatch', label: r.loop, rdVar: r.var, value: j.js, back: true };
        }
        if (j.kind === 'both') {
          // Which one this goto is was decided by its position; recomputing it needs the index, so
          // both kinds carry it: the emitter-facing node is chosen when the list is rebuilt.
          return { n: 'jump', kind: 'pending', name: s.label };
        }
        return { n: 'jump', kind: j.kind, label: j.js, back: j.kind === 'continue' };
      }
      case 'break': case 'continue': return rebuildJumpOut(s);
      case 'label': return rebuild(s.body, curSwitch);
      case 'block': return { ...s, items: rebuildList(s.items, curSwitch) };
      case 'if': return { ...s, then: rebuild(s.then, curSwitch), els: s.els ? rebuild(s.els, curSwitch) : s.els };
      case 'while': case 'do': case 'for': {
        const node = { ...s };
        targets.push({ node, loop: true });
        try { node.body = rebuild(s.body, null); } finally { targets.pop(); }
        return node;
      }
      case 'switch': {
        const node = { ...s };
        // Labels among this switch's statements make it re-enterable.
        const names = [...labels].filter(([, l]) => l.sw && s.body?.n === 'block' && l.list === s.body.items).map(([n]) => n);
        let r = null;
        if (names.some((n) => jumps.has(n))) {
          r = { loop: fresh('redispatch'), var: fresh('rd') };
          node.redispatch = r;
          for (const n of names) switchOfLabel.set(n, r);
          targets.push({ node: { jsLabel: r.loop }, added: true, loop: true });
        }
        targets.push({ node, sw: true });
        try { node.body = rebuild(s.body, node); } finally { targets.pop(); if (r) targets.pop(); }
        for (const n of names) switchOfLabel.delete(n);
        return node;
      }
      case 'case': case 'default': return { ...s, body: rebuild(s.body, curSwitch) };
      default: return s;
    }
  };

  // The goto nodes of a label reached both ways are resolved by their index in the label's list.
  // Statements only: expressions hold no goto (a statement expression with one is refused upstream).
  const anyBoth = [...jumps.values()].some((j) => j.kind === 'both');
  const resolvePending = (node, list, i) => {
    if (!anyBoth) return node;
    const fix = (s) => {
      if (!s || typeof s !== 'object') return s;
      switch (s.n) {
        case 'jump': {
          if (s.kind !== 'pending' || labels.get(s.name).list !== list) return s;
          const j = jumps.get(s.name);
          return i < j.k ? { n: 'jump', kind: 'break', label: j.fwdJs } : { n: 'jump', kind: 'continue', label: j.bwdJs, back: true };
        }
        case 'block': return { ...s, items: s.items.map(fix) };
        case 'lwrap': return { ...s, items: s.items.map(fix) };
        case 'if': return { ...s, then: fix(s.then), els: s.els ? fix(s.els) : s.els };
        case 'while': case 'do': case 'for': case 'switch': case 'case': case 'default': return { ...s, body: fix(s.body) };
        default: return s;
      }
    };
    return fix(node);
  };

  const rebuildList = (items, curSwitch) => {
    const rs = ranges.get(items) ?? [];
    const sentinels = [...labels].filter(([n, l]) => l.list === items && l.sw && jumps.get(n)?.kind === 'redispatch');
    // Each item rebuilt with the added loops that will enclose it on the target stack.
    const built = [];
    for (let i = 0; i < items.length; i++) {
      const around = rs.filter((r) => r.kind === 'loop' && r.s <= i && i < r.e);
      for (const r of around) targets.push({ node: { jsLabel: r.label }, added: true, loop: true });
      let it;
      try { it = rebuild(items[i], curSwitch); } finally { for (let q = 0; q < around.length; q++) targets.pop(); }
      it = resolvePending(it, items, i);
      // A switch label: a case only its gotos select, at the label's place.
      const here = sentinels.filter(([, l]) => l.k === i).map(([n]) => n);
      if (here.length) {
        // A case of its own just before the label's item, with nothing in it: the jump lands there and
        // falls into what follows -- `case "L": default: stmt` for `default: L: stmt`.
        for (const n of here) built.push({ n: 'case', sentinel: jumps.get(n).js, body: { n: 'empty' } });
        built.push(it);
      } else built.push(it);
    }
    if (!rs.length) return built;
    // Nest the ranges: outermost (longest) first among those starting at the same place.
    const wrap = (lo, hi, avail) => {
      const out = [];
      for (let i = lo; i < hi;) {
        const r = avail.filter((x) => x.s === i && x.e <= hi).sort((a, b) => b.e - a.e)[0];
        if (!r) { out.push(built[i]); i++; continue; }
        const rest = avail.filter((x) => x !== r);
        out.push({ n: 'lwrap', kind: r.kind, label: r.label, items: wrap(r.s, r.e, rest) });
        i = r.e;
      }
      return out;
    };
    return wrap(0, built.length, rs);
  };

  return rebuild(body, null);
}
