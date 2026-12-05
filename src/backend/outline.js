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

/**
 * Outline the arms of every switch of at least `minSwitch` nodes in `body`.
 * opts: { minSwitch, minArm, localNames, retType, intType, fnType, name(k) }
 * Returns null when nothing was outlined, else { body, arms: [{ name, decl, refs }], oret }.
 */
export function outlineSwitches(body, opts) {
  const arms = [];
  let oret = false;
  const num = (v) => ({ n: 'num', value: BigInt(v), type: opts.intType });

  const outlineArm = (stmts) => {
    if (stmts.some((s) => s && (s.n === 'vardecl' || s.n === 'decls' || s.n === 'typedef' || s.n === 'tagdecl'))) return null;
    // The labels the arm defines, so a jump to one of them stays inside.
    const inside = new Set();
    let bad = false;
    walk(stmts, (x) => {
      if (FORBIDDEN.has(x.n)) bad = true;
      if (x.n === 'call' && x.fn?.n === 'ident' && UNSAFE_CALL.test(x.fn.name)) bad = true;
      if (x.jsLabel) inside.add(x.jsLabel);
      if (x.n === 'lwrap') inside.add(x.label);      // structure.js's labelled block or once-loop
      if (x.n === 'switch' && x.redispatch) inside.add(x.redispatch.loop);
    });
    if (bad) return null;
    // A case label of THIS switch inside the arm (outside any nested switch): Duff's device.
    const duff = (n, sw) => {
      if (!n || typeof n !== 'object') return false;
      if (Array.isArray(n)) return n.some((x) => duff(x, sw));
      if ((n.n === 'case' || n.n === 'default') && sw === 0) return true;
      return Object.keys(n).some((k) => !SKIP.has(k) && duff(n[k], sw + (n.n === 'switch' && k === 'body' ? 1 : 0)));
    };
    if (duff(stmts, 0)) return null;

    // The ways out, each given a code; the arm's copy returns the code where the exit was.
    const exits = [], codes = new Map();
    const codeOf = (node) => {
      const key = node.n === 'return' ? 'return' : JSON.stringify([node.n, node.kind ?? null, node.label ?? null, node.value ?? null, node.rdVar ?? null]);
      if (!codes.has(key)) { codes.set(key, exits.length + 1); exits.push(node.n === 'return' ? { n: 'return' } : node); }
      return codes.get(key);
    };
    const leave = (node, ctx) => {
      if (node.n === 'return') {
        const code = codeOf(node);
        if (!node.expr || opts.retType.k === 'void') return { n: 'block', items: [...(node.expr ? [{ n: 'exprstmt', expr: node.expr }] : []), { n: 'return', expr: num(code) }] };
        oret = true;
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

    const name = opts.name(arms.length);
    const decl = { n: 'func', name, type: { ...opts.fnType, ret: opts.intType, params: [], variadic: false },
      body: { n: 'block', items: [...copied, { n: 'return', expr: num(0) }] } };
    arms.push({ name, decl, refs });
    return { n: 'outlined', name, decl, exits };
  };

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
  return arms.length ? { body: nb, arms, oret } : null;
}
