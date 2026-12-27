// halves.js — a pass: a 64-bit parameter or result crosses a direct call as two int32 halves, not as a BigInt.
//
// Between calls a 64-bit value is two halves already (backend/pair64.js). Making a BigInt of them for the call and taking
// it apart again on the other side is 77 ns for a function that adds two of them, and 10 without: QuickJS, whose every value
// is 64 bits, does it in 914 of its 2017 functions.
//
// THE CONVENTION. A function `f` with a 64-bit parameter or result has a second entry, `f$$<signature>`, one letter for each
// parameter and one for the result: `s` or `u`, 64 bits, two JavaScript parameters, the low half first; `_`, anything else. The
// result's low half is what it returns, its high half is in `$h64`, which the caller reads before anything else can run. The body
// is in the second entry; `f` itself makes the BigInts, for what calls it by table or from outside the program.
//
// BY ADDRESS, the function found carries its second entry as a property named `$<signature>`; one that has none of that name (the
// runtime's, one replaced, one cast to another type) is called with BigInts. A call with variable arguments stays as it was.
//
// THE CALLER writes the signature it sees, and nobody has to agree with it: a name used that no body carries (a declaration
// that is not the definition's, a function emit.js wrote, one with assembler) is defined at the end of the module as a call of `f` with
// BigInts (linkHalves). A function replaced from outside (`program.F[name] = …`) gets the same, so its direct calls reach what replaced it.

import { jsIdent } from '../backend/emit.js';

const LETTER = { i64: 's', u64: 'u' };
const letter = (ty) => LETTER[ty] ?? '_';
const wide = (sig) => /[su]/.test(sig);

export function halves(f, { nested = false } = {}) {
  if (!f.pairs) return;
  const walk = (n) => {
    if (n === null || typeof n !== 'object') return;
    if (n.op === 'call' && (n.k === 'direct' ? !n.nest : n.k === 'ptr' && !n.shape)) {
      const sig = n.a.map((a) => letter(a.ty)).join('') + letter(n.ty);
      if (wide(sig)) n.halves = sig;
    }
    for (const k in n) walk(n[k]);
  };
  walk(f.spills); walk(f.body);
  // A function nested in another is called with the frame it is in; an assembler's text names what it likes.
  if (nested || f.region || f.regs) return;
  const sig = f.ptys.map(letter).join('') + letter(f.ret);
  if (wide(sig)) f.halves = sig;
}

export const entry = (name, sig) => `${jsIdent(name)}$$${sig}`;
export const high = (p) => `${p}$h`;
/** The function that finds the second entry of one found by address. */
export const byAddress = (sig) => `$e64${sig}`;
const big = (l, h, c) => `$j64${c}(${l},${h})`;

// `$as64(f, sig)`: `f()`, which takes BigInts, as a second entry.
const HELPERS = `var $h64=0;
function $l64(b){return Number(BigInt.asIntN(32,b));}
function $u64(b){return Number(BigInt.asIntN(32,b>>32n));}
function $j64s(l,h){return BigInt.asIntN(64,(BigInt(h)<<32n)|BigInt(l>>>0));}
function $j64u(l,h){return BigInt.asUintN(64,(BigInt(h)<<32n)|BigInt(l>>>0));}
function $as64(f,sig){return(...a)=>{const b=[];let k=0;for(const c of sig.slice(0,-1)){b.push(c==='_'?a[k]:(c==='s'?$j64s:$j64u)(a[k],a[++k]));k++;}const r=f()(...b);if(sig.endsWith('_'))return r;$h64=$u64(r);return $l64(r);};}
`;

/** The parameters of the second entry. */
export const split = (params, sig) => params.flatMap((p, i) => (sig[i] === '_' ? [p] : [p, high(p)]));

/** `f` for callers that hold BigInts. It keeps the body it was made for, whatever replaces the entry later. */
export function outside(name, params, sig) {
  const body = `${jsIdent(name)}$$`, ret = sig.at(-1);
  const call = `${body}(${params.flatMap((p, i) => (sig[i] === '_' ? [p] : [`$l64(${p})`, `$u64(${p})`])).join(',')})`;
  return `const ${body}=${entry(name, sig)};\nfunction ${jsIdent(name)}(${params.join(',')}){return ${ret === '_' ? call : big(call, '$h64', ret)};}\n${jsIdent(name)}.$${sig}=${body};`;
}

/** The entry `js` nobody defined, as a call of `f`. */
function inside(js, { name, sig }) {
  const params = [...sig.slice(0, -1)].map((_, i) => `a${i}`);
  const call = `${jsIdent(name)}(${params.map((p, i) => (sig[i] === '_' ? p : big(p, high(p), sig[i]))).join(',')})`;
  return `function ${js}(${split(params, sig).join(',')}){${sig.endsWith('_') ? `return ${call};` : `var r=${call};$h64=$u64(r);return $l64(r);`}}`;
}

/** What a module needs besides its functions, from the entries its text defines and uses (JsPrinter.entries). */
export function linkHalves({ defined, used, found }) {
  if (!defined.size && !used.size && !found.size) return { text: '', replaced: () => '' };
  const own = new Map([...defined].map(([js, e]) => [e.name, `${js}=$as64(()=>${jsIdent(e.name)},'${e.sig}');`]));
  return {
    text: `${HELPERS}${[...used].filter(([js]) => !defined.has(js)).map(([js, e]) => `${inside(js, e)}\n`).join('')}${[...found].map((sig) => `function ${byAddress(sig)}(f){return f.$${sig}??$as64(()=>f,'${sig}');}\n`).join('')}`,
    replaced: (name) => own.get(name) ?? '',
  };
}
