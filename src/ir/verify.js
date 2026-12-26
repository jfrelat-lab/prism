// verify.js — the IR's typing rules, checked on a lowered function (compile.ir = { check: true }).
//
// Two things a byte comparison cannot see: a value of one JavaScript representation reaching an operator
// of another (an i64 is a BigInt today and will be two halves later), and a name read that nothing sets.

const INT = new Set(['i8', 'u8', 'bool', 'i16', 'u16', 'i32', 'u32', 'p16', 'p32', 'fn', 'far', 'huge', 'seg', 'agg']);
/** The representation class of a type: i (a number held as an int32), l (64-bit), f, c (i1), v (none), t (host text). */
const cls = (ty) => (INT.has(ty) ? 'i' : ty === 'i64' || ty === 'u64' ? 'l' : ty === 'f32' || ty === 'f64' ? 'f' : ty === 'i1' ? 'c' : ty === 'void' ? 'v' : ty === 'text' ? 't' : '?');

export function verify(f) {
  const vars = new Map();      // temporary -> its class
  const err = (m, n) => { throw new Error(`IR verify: ${f.name}: ${m}: ${JSON.stringify(n).slice(0, 300)}`); };
  const want = (n, c, at) => { if (cls(n.ty) !== c) err(`wants class ${c}, has ${n.ty}`, at); };
  const declare = (list) => { for (const t of list) if (t.v && t.ty) vars.set(t.v, cls(t.ty)); };
  const useVar = (v, ty, at) => {
    if (!/^_t\d+$/.test(v)) return;
    if (!vars.has(v)) err(`${v} is not declared`, at);
    if (vars.get(v) !== cls(ty)) err(`${v} is of class ${vars.get(v)}, used as ${ty}`, at);
  };
  const x = (n) => {
    if (cls(n.ty) === '?') err('no type', n);
    switch (n.op) {
      case 'get': useVar(n.v, n.ty, n); return;
      case 'off': case 'faroff': x(n.base); want(n.base, 'i', n); return;
      case 'index': case 'farindex': x(n.base); want(n.base, 'i', n); x(n.i); want(n.i, n.w ? 'l' : 'i', n); return;
      case 'load': case 'bfload': x(n.addr); want(n.addr, 'i', n); return;
      case 'conv': x(n.x); if (cls(n.from) !== cls(n.x.ty)) err('conv from another class', n); return;
      case 'not': x(n.x); want(n.x, 'c', n); return;
      case 'b2i': x(n.x); want(n.x, 'c', n); return;
      case 'neg': case 'com': x(n.x); want(n.x, cls(n.ty), n); return;
      case 'shl': case 'shr': x(n.a); x(n.b); want(n.a, cls(n.ty), n); want(n.b, 'i', n); return;
      case 'bin': x(n.a); x(n.b); want(n.a, cls(n.ty), n); want(n.b, cls(n.ty), n); return;
      case 'cmp': x(n.a); x(n.b); if (cls(n.a.ty) !== cls(n.b.ty)) err('cmp of two classes', n); return;
      case 'and': case 'or': x(n.a); x(n.b); want(n.a, 'c', n); want(n.b, 'c', n); return;
      case 'cond': x(n.c); want(n.c, 'c', n); x(n.a); x(n.b); if (cls(n.a.ty) !== cls(n.b.ty)) err('cond of two classes', n); return;
      case 'seq': n.s.forEach(step); x(n.v); return;
      case 'tee': x(n.x); want(n.x, cls(n.ty), n); return;
      case 'copyv': x(n.dst); x(n.src); return;
      case 'ptrdiff': x(n.a); x(n.b); return;
      case 'stmtexpr': declare(n.vars); stmts(n.body); if (n.v) x(n.v); return;
      case 'call': if (typeof n.f === 'object') { x(n.f); want(n.f, 'i', n); } n.a.forEach(x); return;
      case 'list': n.a.forEach(x); return;
      default: if (n.x) x(n.x);
    }
  };
  const step = (s) => {
    switch (s.s) {
      case 'set': x(s.x); useVar(s.v, s.x.ty, s); return;
      case 'drop': x(s.x); return;
      case 'store': x(s.addr); want(s.addr, 'i', s); x(s.x); want(s.x, cls(s.ty), s); return;
      case 'copy': x(s.dst); x(s.src); want(s.dst, 'i', s); want(s.src, 'i', s); return;
      case 'zero': x(s.dst); return;
      case 'if': x(s.c); want(s.c, 'c', s); step(s.a); step(s.b); return;
      case 'bfstore': useVar(s.at, 'p32', s); useVar(s.v, s.f.w64 ? 'i64' : 'i32', s); return;
      default: err('no such step', s);
    }
  };
  const stmts = (list) => list.forEach((s) => {
    if (s.s) s.s.forEach(step);
    for (const k of ['c', 'd', 'x', 'step', 'i', 'bound', 'env']) if (s[k] && typeof s[k] === 'object') x(s[k]);
    if (s.c) want(s.c, 'c', s);
    for (const k of ['items', 'then', 'els', 'body', 'handler']) if (s[k]) stmts(s[k]);
    for (const g of s.segs ?? []) { if (g.pre?.env) x(g.pre.env); stmts(g.items); }
    for (const e of s.exits ?? []) stmts(e);
    for (const l of s.levels ?? []) if (l.count) x(l.count);
  });
  declare(f.vars);
  f.spills.forEach(step);
  stmts(f.body);
}
