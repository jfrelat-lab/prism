// cgoto.js — `goto *table[op]` as a switch, so a threaded interpreter keeps its loop.
//
// GNU C's labels as values give an interpreter one dispatch per opcode (`goto *disptab[op]` at the end of
// every arm: Lua's ljumptab.h, QuickJS's DIRECT_DISPATCH, CPython's computed gotos). Emitted as it stands it is
// flatten.js's state machine: one function holding every arm, which outline.js cannot split, and above V8's
// --max-optimized-bytecode-size it never leaves Sparkplug (Lua 5.4's luaV_execute: 150 KB of bytecode).
//
// When every label whose address is taken is a statement of ONE block, the block is a switch in disguise:
//     goto *e; { A: ...; goto *e2;  B: ... }
//   becomes
//     _cg = e; D: switch (_cg) { case 1: A: ...; { _cg = e2; goto D; }  case 2: B: ... }
// and structure.js makes `goto D` a `continue`. A label's address is then its case number: a number from 1,
// in the order of the block, the same in static tables and in expressions. A value that is no label's
// address is undefined in C.
//
// A `break` in the block that leaves a loop or switch around it would now leave this switch: it is
// given that statement's JavaScript label. (`continue` is not a switch's.)

const SKIP = new Set(['type', 'sym', 'loc']);
const DECL = new Set(['vardecl', 'decls', 'typedef', 'tagdecl']);
const LOOPS = new Set(['while', 'do', 'for']);
let seq = 0;

function walk(n, fn) {
  if (!n || typeof n !== 'object') return;
  if (Array.isArray(n)) { for (const x of n) walk(x, fn); return; }
  fn(n);
  for (const k of Object.keys(n)) if (!SKIP.has(k)) walk(n[k], fn);
}

/** The names of the labels a statement starts with. */
const chain = (it) => { const out = []; for (let x = it; x?.n === 'label'; x = x.body) out.push(x.name); return out; };

/** The body with its computed gotos as a switch, or null when they are not of that shape. */
export function switchComputedGotos(body, { intType }) {
  const taken = new Set(), blocks = [], switchBodies = new Set();
  let jumps = 0, bad = false;
  walk(body, (n) => {
    if (n.n === 'labeladdr') taken.add(n.name);
    else if (n.n === 'gotoexpr') jumps++;
    else if (n.n === 'block') blocks.push(n);
    else if (n.n === 'switch') switchBodies.add(n.body);
    else if (n.n === 'func' || n.n === 'asmins' || n.n === 'asmborland' || n.n === 'asmmsvc') bad = true;
  });
  if (bad || !jumps || !taken.size) return null;
  const home = blocks.find((b) => b.items.some((it) => chain(it).some((x) => taken.has(x))));
  if (!home || switchBodies.has(home)) return null;
  const number = new Map();
  for (const it of home.items) for (const x of chain(it)) if (taken.has(x)) number.set(x, number.size + 1);
  if (number.size !== taken.size) return null;

  const id = seq++;
  const num = (v) => ({ n: 'num', value: BigInt(v), type: intType });
  const cg = { n: 'ident', name: `_cg${id}`, type: intType }, D = `_dispatch${id}`, out = `_cgout${id}`;
  const assign = (e) => ({ n: 'exprstmt', expr: { n: 'assign', op: '=', lhs: cg, rhs: e, type: intType } });
  const target = (e) => ({ n: 'cast', type: intType, expr: e });
  const first = home.items.findIndex((it) => chain(it).some((x) => taken.has(x)));
  const pre = home.items.slice(0, first);
  let left = false;                                      // a break of the block's found one of its own to leave

  // `inside`: in the block, under no loop or switch of its own -- where a break is an outer statement's
  const copy = (n, inside) => {
    if (!n || typeof n !== 'object') return n;
    if (Array.isArray(n)) return n.map((x) => copy(x, inside));
    if (n.n === 'labeladdr') return { ...n, k: number.get(n.name) };
    if (n.n === 'gotoexpr') return { n: 'block', items: [assign(target(copy(n.expr, inside))), { n: 'goto', label: D }] };
    if (n.n === 'break' && inside) { left = true; return { ...n, label: out }; }
    if (n === home) return dispatch(false);
    if (n.n === 'block') {
      const items = [];
      for (let i = 0; i < n.items.length; i++) {
        // the first dispatch, just before the block: it falls into the switch
        if (n.items[i]?.n === 'gotoexpr' && n.items[i + 1] === home && !pre.length) {
          items.push(assign(target(copy(n.items[i].expr, inside))), dispatch(true));
          i++;
        } else items.push(copy(n.items[i], inside));
      }
      return { ...n, items };
    }
    const own = LOOPS.has(n.n) || n.n === 'switch';
    const was = left;
    if (own) left = false;
    const o = {};
    for (const k of Object.keys(n)) o[k] = SKIP.has(k) ? n[k] : copy(n[k], own ? false : inside);
    if (own) { if (left) o.jsLabel = out; left = was; }
    return o;
  };
  const dispatch = (entered) => {
    const arms = [];
    for (const it of home.items.slice(first)) {
      const cases = chain(it).filter((x) => taken.has(x));
      arms.push(cases.reduceRight((b, x) => ({ n: 'case', lo: BigInt(number.get(x)), hi: null, body: b }), copy(it, true)));
    }
    const sw = { n: 'switch', disc: cg, body: { n: 'block', items: arms } };
    return { ...home, items: [...pre.map((x) => copy(x, true)), ...(entered ? [] : [assign(num(1))]), { n: 'label', name: D, body: sw }] };
  };
  const nb = copy(body, false);
  return { ...nb, items: [{ n: 'decls', decls: [{ n: 'vardecl', name: cg.name, type: intType, storage: null, init: { n: 'init', expr: num(0) } }] }, ...nb.items] };
}
