// outline.js — the arms of a huge switch moved into functions of their own, so V8 will optimise the rest.
//
// V8 compiles nothing above --max-optimized-bytecode-size (60 KB of bytecode) with TurboFan, and says
// nothing when it declines. An interpreter's dispatch switch is exactly that function: DOSBox's
// CPU_Core_Normal_Run is 950 KB of JavaScript and runs in Sparkplug, 12.8x slower on tube.com than the
// same code TurboFan-compiled (tools/opt-census.mjs). The arms are independent of one another -- each
// decodes and executes one opcode -- so each can be a function, and the switch that is left is small.
//
// An arm (its case labels, the statements up to the next label) becomes a GNU-style nested function of
// the one it came from: a sibling in the emitted JavaScript that reaches the enclosing frame through
// `_up` (emit.js 'func'), and returns a CODE saying how the arm ended:
//   0            it ran off its end: fall into the next arm, as C does
//   1, 2, ...    one per distinct way out -- a `break` of this switch, a `continue` of the loop around
//                it, a structured jump (structure.js) to a label outside the arm, a `return` -- which
//                the caller then takes itself, so every exit is the original statement, emitted where
//                it always was.
// A `return` with a value leaves it in __prism_oret, a local of the enclosing function.
//
// What an arm may NOT contain, and keeps it in place: a case label of this switch below its own (Duff's
// device), a goto or a label, a nested function, inline assembly, alloca/setjmp/va_*; and a declaration
// at the arm's top level, which C scopes to the rest of the switch. A local of the enclosing function
// the arm names must live in memory for `_up` to reach it: `refs` lists exactly those (emit.js's
// collectNestedRefs pins every name a nested function mentions, its own locals' names included, which
// for a switch whose arms all declare `rm` would pin every arm's `rm`).

const SKIP = new Set(['type', 'sym', 'loc']);
const FORBIDDEN = new Set(['label', 'goto', 'func', 'asmins', 'asmborland', 'asmmsvc']);
const UNSAFE_CALL = /^(?:__builtin_)?(?:alloca|_?setjmp|sigsetjmp|va_start|va_arg|va_end|va_copy|__builtin_va_\w+)$/;
const LOOPS = new Set(['while', 'do', 'for']);

/** How many AST nodes a subtree holds: the size measure, on the scale of the code it will become. */
export function countNodes(node) {
  if (!node || typeof node !== 'object') return 0;
  if (Array.isArray(node)) { let n = 0; for (const x of node) n += countNodes(x); return n; }
  let n = node.n ? 1 : 0;
  for (const k of Object.keys(node)) if (!SKIP.has(k)) n += countNodes(node[k]);
  return n;
}

function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const x of node) walk(x, fn); return; }
  if (fn(node) === false) return;
  for (const k of Object.keys(node)) if (!SKIP.has(k)) walk(node[k], fn);
}

/** A copy of the tree with `map` applied top-down; type, symbol and location objects are shared. */
function rewrite(node, map, ctx) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((x) => rewrite(x, map, ctx));
  const r = map(node, ctx);
  if (r !== undefined) return r;
  const inner = { loop: ctx.loop + (LOOPS.has(node.n) ? 1 : 0), sw: ctx.sw + (node.n === 'switch' ? 1 : 0) };
  const out = {};
  for (const k of Object.keys(node)) {
    if (SKIP.has(k)) { out[k] = node[k]; continue; }
    // a loop's or switch's own condition is outside its body: only the body is inside it
    const c = (k === 'body' || k === 'step') ? inner : (node.n === 'do' && k === 'cond' ? ctx : ctx);
    out[k] = rewrite(node[k], map, k === 'body' ? inner : c);
  }
  return out;
}

/*
 * One piece moved out: `stmts` (an arm, or a region's statements) as a function returning the code of
 * its way out. `region` is null for a switch arm, whose references the caller pins to memory; for a
 * region it is { noTransfer }, and the result carries `transfer`: the enclosing function's locals the
 * piece names (`refs`, copied into it on the call) and the ones it may assign (`writes`, copied back).
 */
function cut(stmts, opts, st, region) {
  const num = (v) => ({ n: 'num', value: BigInt(v), type: opts.intType });
  // structure.js's lwrap is no scope: what it declares is still named after it.
  const declares = (s) => s && (s.n === 'vardecl' || s.n === 'decls' || s.n === 'typedef' || s.n === 'tagdecl'
    || (s.n === 'lwrap' && s.items.some(declares)));
  if (stmts.some(declares)) return null;
  // The labels the arm defines, so a jump to one of them stays inside.
  const inside = new Set();
  let bad = false;
  walk(stmts, (x) => {
    if (FORBIDDEN.has(x.n)) bad = true;
    // A region holds no switch arm moved out before it: that call names this frame, not the region's.
    // It may hold a region moved out before it, whose body is its own (its exits are this one's).
    if (x.n === 'outlined') { if (!region || !x.transfer) bad = true; return false; }
    if (x.n === 'call' && x.fn?.n === 'ident' && UNSAFE_CALL.test(x.fn.name)) bad = true;
    if (x.jsLabel) inside.add(x.jsLabel);
    if (x.n === 'lwrap') inside.add(x.label);      // structure.js's labelled block or once-loop
    if (x.n === 'switch' && x.redispatch) inside.add(x.redispatch.loop);
  });
  if (bad) return null;
  // A case label of THIS switch inside the arm (outside any nested switch): Duff's device. For a
  // region, any case label not under a switch of its own: it belongs to a switch around the region.
  const duff = (n, sw) => {
    if (!n || typeof n !== 'object') return false;
    if (Array.isArray(n)) return n.some((x) => duff(x, sw));
    if ((n.n === 'case' || n.n === 'default') && sw === 0) return true;
    return Object.keys(n).some((k) => !SKIP.has(k) && duff(n[k], sw + (n.n === 'switch' && k === 'body' ? 1 : 0)));
  };
  if (duff(stmts, 0)) return null;

  // The enclosing function's locals a region names, and which it may write. A name the region also
  // declares is counted too: an extra copy costs a load, a missing one a wrong answer.
  let transfer = null;
  if (region) {
    const named = new Set(), written = new Set();
    walk(stmts, (x) => {
      if (x.n === 'ident' && x.name) named.add(x.name);
      // everything under an assignment's left side or an increment's operand, `(int)x = 1` included
      const target = x.n === 'assign' ? x.lhs : (x.n === 'preinc' || x.n === 'postinc') ? x.expr : null;
      if (target) walk(target, (y) => { if (y.n === 'ident' && y.name) written.add(y.name); });
    });
    const refs = [...named].filter((n) => opts.localNames.has(n));
    if (refs.some((n) => region.noTransfer.has(n))) return null;
    // A local this region declares is not one an inner region could reach: none may name one.
    const own = new Set(), inner = new Set();
    walk(stmts, (x) => {
      if (x.n === 'outlined') { for (const r of x.transfer.refs) inner.add(r); return false; }
      if (x.n === 'vardecl' && x.name) own.add(x.name);
    });
    if ([...own].some((n) => inner.has(n))) return null;
    transfer = { refs, writes: refs.filter((n) => written.has(n)) };
  }

  // The ways out, each given a code; the arm's copy returns the code where the exit was.
  const exits = [], codes = new Map();
  const codeOf = (node) => {
    const key = node.n === 'return' ? 'return' : JSON.stringify([node.n, node.kind ?? null, node.label ?? null, node.value ?? null, node.rdVar ?? null]);
    if (!codes.has(key)) { codes.set(key, exits.length + 1); exits.push(node.n === 'return' ? { n: 'return', fromC: true } : node); }
    return codes.get(key);
  };
  const leave = (node, ctx) => {
    // an inner region's ways out are statements here, where its call is; its body is not
    if (node.n === 'outlined') return { ...node, exits: rewrite(node.exits, leave, ctx) };
    if (node.n === 'return') {
      const code = codeOf(node);
      if (!node.expr || opts.retType.k === 'void') return { n: 'block', items: [...(node.expr ? [{ n: 'exprstmt', expr: node.expr }] : []), { n: 'return', expr: num(code) }] };
      st.oret = true;
      const lhs = { n: 'ident', name: '__prism_oret', type: opts.retType };
      return { n: 'block', items: [{ n: 'exprstmt', expr: { n: 'assign', op: '=', lhs, rhs: node.expr, type: opts.retType } }, { n: 'return', expr: num(code) }] };
    }
    const local = node.label ? inside.has(node.label)
      : node.n === 'break' ? ctx.loop > 0 || ctx.sw > 0
      : node.n === 'continue' ? ctx.loop > 0 : false;
    if ((node.n === 'break' || node.n === 'continue' || node.n === 'jump') && !local) return { n: 'return', expr: num(codeOf(node)) };
    return undefined;
  };
  if (opts.retType.k === 'struct' || opts.retType.k === 'union') {
    let ret = false; walk(stmts, (x) => { if (x.n === 'return') ret = true; });
    if (ret) return null;
  }
  const copied = rewrite(stmts, leave, { loop: 0, sw: 0 });

  // The enclosing function's locals the arm names: they must be in memory.
  const declared = new Set(), named = new Set();
  walk(stmts, (x) => { if (x.n === 'vardecl' && x.name) declared.add(x.name); if (x.n === 'ident' && x.name) named.add(x.name); });
  const refs = new Set([...named].filter((n) => !declared.has(n) && opts.localNames.has(n)));

  const name = opts.name(st.arms.length);
  const decl = { n: 'func', name, type: { ...opts.fnType, ret: opts.intType, params: [], variadic: false },
    body: { n: 'block', items: [...copied, { n: 'return', expr: num(0) }] } };
  st.arms.push({ name, decl, refs });
  return { n: 'outlined', name, decl, exits, ...(transfer ? { transfer } : {}) };
}

/**
 * Outline the arms of every switch of at least `minSwitch` nodes in `body`.
 * opts: { minSwitch, minArm, localNames, retType, intType, fnType, name(k) }
 * Returns null when nothing was outlined, else { body, arms: [{ name, decl, refs }], oret }.
 */
export function outlineSwitches(body, opts) {
  const st = { arms: [], oret: false };
  const arms = st.arms;
  const outlineArm = (stmts) => cut(stmts, opts, st, null);

  const doSwitch = (sw) => {
    if (sw.body?.n !== 'block' || countNodes(sw) < opts.minSwitch) return sw;
    const items = sw.body.items;
    const first = items.findIndex((it) => it.n === 'case' || it.n === 'default');
    if (first < 0) return sw;
    const out = items.slice(0, first);
    let changed = false;
    for (let i = first; i < items.length;) {
      const head = items[i];
      let j = i + 1;
      while (j < items.length && items[j].n !== 'case' && items[j].n !== 'default') j++;
      // the case chain `case 0: case 512: stmt` -- its innermost label holds the arm's first statement
      let inner = head;
      while (inner.body && (inner.body.n === 'case' || inner.body.n === 'default')) inner = inner.body;
      const stmts = [inner.body, ...items.slice(i + 1, j)];
      const call = countNodes(stmts) >= opts.minArm ? outlineArm(stmts) : null;
      if (!call) { out.push(...items.slice(i, j)); i = j; continue; }
      changed = true;
      // the same labels, the call where the arm was
      const relabel = (c) => ({ ...c, body: c === inner ? call : relabel(c.body) });
      out.push(relabel(head));
      i = j;
    }
    return changed ? { ...sw, body: { ...sw.body, items: out } } : sw;
  };

  // Outer switches first; an arm moved out takes its inner switches with it.
  const visit = (node) => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(visit);
    if (node.n === 'outlined') return node;
    let cur = node;
    if (node.n === 'switch') { cur = doSwitch(node); if (cur !== node) return { ...cur, disc: cur.disc }; }
    let changed = false;
    const out = {};
    for (const k of Object.keys(cur)) {
      if (SKIP.has(k)) { out[k] = cur[k]; continue; }
      out[k] = visit(cur[k]);
      if (out[k] !== cur[k]) changed = true;
    }
    return changed ? out : cur;
  };
  const nb = visit(body);
  return arms.length ? { body: nb, arms, oret: st.oret } : null;
}

/**
 * REGIONS: a function still too big for V8 once its switches are done -- a recompiled program's guest
 * routine is tens of thousands of nodes of nested ifs and loops with no switch at all -- has runs of
 * statements moved out, top down, until what is left and every piece moved out are below `target`
 * nodes. A statement that fits is left whole, so a loop that fits stays in one piece and its
 * iterations pay no call; one that does not is opened, and in each list it holds, the consecutive
 * statements that fit are packed into runs of at most `target` nodes, each run of at least `min` moved
 * out (a branch or a loop body that fits, alone). Regions never nest: a run holds nothing moved out.
 *
 * Unlike an arm, a region does not pin the locals it names to memory, which would slow every access in
 * the whole function: emit.js copies them into it on the call and copies back the ones it assigns
 * ('outlined' with `transfer`). A region naming a local that is not a plain value (a structure
 * parameter, a VLA: `noTransfer`) stays in place.
 * opts: { target, min, localNames, noTransfer, retType, intType, fnType, name(k) }
 * Returns null when nothing was moved out, else { body, regions: [{ name, decl }], oret }.
 */
export function outlineRegions(body, opts) {
  const st = { arms: [], oret: false };
  const region = { noTransfer: opts.noTransfer };
  const memo = new WeakMap(), held = new WeakSet();
  // the size left in the function: a piece already moved out counts as its call and its exits
  const size = (n) => {
    if (!n || typeof n !== 'object') return 0;
    if (Array.isArray(n)) { let s = 0; for (const x of n) s += size(x); return s; }
    const m = memo.get(n);
    if (m !== undefined) return m;
    let s, has = n.n === 'outlined' && !n.transfer;
    // the call, its exits, and a copy in and back for each local it names (about a node of JS each)
    if (n.n === 'outlined') s = 4 + size(n.exits) + (n.transfer ? n.transfer.refs.length + n.transfer.writes.length : 0);
    else {
      s = n.n ? 1 : 0;
      for (const k of Object.keys(n)) {
        if (SKIP.has(k)) continue;
        s += size(n[k]);
        const v = n[k];
        if (v && typeof v === 'object' && (Array.isArray(v) ? v.some((x) => x && held.has(x)) : held.has(v))) has = true;
      }
    }
    memo.set(n, s);
    if (has) held.add(n);
    return s;
  };
  // a switch arm's call names this frame, so no region holds one; a region may hold another region
  const holdsArm = (n) => { size(n); return held.has(n); };
  const UNPACKABLE = new Set(['vardecl', 'decls', 'typedef', 'tagdecl', 'case', 'default', 'label']);
  const fits = (it) => !!it && !UNPACKABLE.has(it.n) && size(it) <= opts.target && !holdsArm(it);
  // one statement moved out alone (a branch, a loop's body), unless it already is a call
  const one = (s) => (fits(s) && s.n !== 'outlined' && size(s) >= opts.min ? cut([s], opts, st, region) ?? s : s);

  // A list: its statements made to fit first; then, while it is still too big, its runs of
  // consecutive statements that fit (at most `target` nodes each) moved out, the biggest first.
  const list = (items) => {
    const red = items.map(stmt);
    let total = size(red);
    if (total <= opts.target) return red;
    const runs = [];
    let run = null;
    red.forEach((it, i) => {
      if (!fits(it)) { run = null; return; }
      const n = size(it);
      if (!run || run.size + n > opts.target) runs.push(run = { from: i, to: i, size: 0 });
      run.to = i + 1; run.size += n;
    });
    const call = new Map();
    for (const r of runs.sort((a, b) => b.size - a.size)) {
      if (total <= opts.target) break;
      const stmts = red.slice(r.from, r.to);
      if (r.size < opts.min || (stmts.length === 1 && stmts[0].n === 'outlined')) continue;
      const c = cut(stmts, opts, st, region);
      if (!c) continue;
      call.set(r.from, { c, to: r.to });
      total += size(c) - r.size;
    }
    const out = [];
    for (let i = 0; i < red.length;) {
      const c = call.get(i);
      if (c) { out.push(c.c); i = c.to; } else out.push(red[i++]);
    }
    return out;
  };
  // A statement too big: its lists made to fit, then its branches or body moved out while it is not.
  const stmt = (s) => {
    if (!s || typeof s !== 'object' || size(s) <= opts.target) return s;
    switch (s.n) {
      case 'block': case 'lwrap': return { ...s, items: list(s.items) };
      case 'if': {
        let r = { ...s, then: stmt(s.then), els: stmt(s.els) };
        for (const k of size(r.then) >= size(r.els) ? ['then', 'els'] : ['els', 'then']) {
          if (size(r) > opts.target && r[k]) r = { ...r, [k]: one(r[k]) };
        }
        return r;
      }
      case 'while': case 'do': case 'for': case 'switch': case 'case': case 'default': case 'label': {
        let r = { ...s, body: stmt(s.body) };
        if (size(r) > opts.target) r = { ...r, body: one(r.body) };
        return r;
      }
      default: return s;
    }
  };
  if (size(body) <= opts.target) return null;
  const nb = stmt(body);
  return st.arms.length ? { body: nb, regions: st.arms, oret: st.oret, left: size(nb) } : null;
}
