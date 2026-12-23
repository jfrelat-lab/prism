// forkwrap.js -- a function that only calls fork, called as fork itself.
//
// fork is vfork here (src/env/kernel.js): its second return resumes the frame that called it, so that frame must
// still be there when the child execs. `pid_t my_fork(void) { pid_t pid; pid = fork(); return pid; }` (Perl's, a
// seam for other platforms) has returned by then. Its callers call fork instead: the same two returns.

const SKIP = new Set(['type', 'sym', 'loc']);
const bare = (e) => { while (e?.n === 'cast' || e?.n === 'paren') e = e.expr; return e; };

/** The call to fork that is all a body does, or null. */
function onlyFork(body, isFork) {
  if (body?.n !== 'block') return null;
  const call = (e) => { e = bare(e); return e?.n === 'call' && e.fn?.n === 'ident' && isFork(e.fn.name) ? e : null; };
  let at = null, name = null;
  for (const it of body.items) {
    if (!it || it.n === 'empty') continue;
    if (it.n === 'decls' || it.n === 'vardecl') {
      for (const d of it.n === 'decls' ? it.decls : [it]) {
        if (d.n !== 'vardecl' || d.storage) return null;
        if (!d.init) continue;
        if (at || !(at = call(d.init.expr))) return null;
        name = d.name;
      }
      continue;
    }
    const e = it.n === 'exprstmt' ? bare(it.expr) : null;
    if (e?.n === 'assign' && e.op === '=' && e.lhs?.n === 'ident' && !at) {
      if (!(at = call(e.rhs))) return null;
      name = e.lhs.name;
      continue;
    }
    if (it.n !== 'return') return null;
    const r = bare(it.expr);
    return at ? (r?.n === 'ident' && r.name === name ? at : null) : call(r);
  }
  return null;
}

/** Rewrite, in every unit, the calls to such a function. `units`: arrays of declarations. Returns the names. */
export function unwrapForks(units, isFork) {
  const global = new Map(), own = units.map(() => new Map());
  units.forEach((decls, i) => {
    for (const d of decls) {
      if (d.n !== 'func' || d.type?.params?.length) continue;
      const c = onlyFork(d.body, isFork);
      if (c) (d.storage === 'static' ? own[i] : global).set(d.name, c);
    }
  });
  if (!global.size && !own.some((m) => m.size)) return [];
  units.forEach((decls, i) => {
    const statics = new Set(decls.filter((d) => d.n === 'func' && d.storage === 'static').map((d) => d.name));
    const visit = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(visit); return; }
      if (n.n === 'call' && n.fn?.n === 'ident') {
        const c = own[i].get(n.fn.name) ?? (statics.has(n.fn.name) ? null : global.get(n.fn.name));
        if (c) n.fn = { ...c.fn };
      }
      for (const k of Object.keys(n)) if (!SKIP.has(k)) visit(n[k]);
    };
    for (const d of decls) if (d.n === 'func') visit(d.body);
  });
  return [...global.keys(), ...own.flatMap((m) => [...m.keys()])];
}
