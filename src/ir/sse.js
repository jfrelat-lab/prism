// sse.js — a pass: SSE instructions of Visual C++ assembly work on variables, not on the register file.
//
// On its own an instruction reads four lanes of M.x86.s (src/asm/sse-rt.js) and writes four. In a run -- the
// instructions with nothing but assembler between them -- a lane is a value: it has a variable, a copy or a shuffle
// is only another name for it, and the register file is read when the run starts and written when it ends.
//
// A value has up to three forms, and only those something asks for are worked out:
//   $f  the number, a float's;
//   $n  its bits WHEN IT IS A NaN: a JavaScript number does not keep which one;
//   $i  its bits, always, for the moves and the bitwise operations.
// A run is written from its last instruction to its first, so that what is asked of a value is known where it is made.

const F32 = 8 * 4;   // the scratch register: where a number is turned into bits and back
const BITOP = { and: (a, b) => `${a}&${b}`, andn: (a, b) => `~${a}&${b}`, or: (a, b) => `${a}|${b}`, xor: (a, b) => `${a}^${b}` };
const ORDER = {
  eq: (a, b) => `${a}===${b}`, lt: (a, b) => `${a}<${b}`, le: (a, b) => `${a}<=${b}`, unord: (a, b) => `${a}!==${a}||${b}!==${b}`,
  neq: (a, b) => `${a}!==${b}`, nlt: (a, b) => `!(${a}<${b})`, nle: (a, b) => `!(${a}<=${b})`, ord: (a, b) => `${a}===${a}&&${b}===${b}`,
};
const SIGN = { add: '+', sub: '-', mul: '*', div: '/' };

/** One run of `asm` nodes as one; `check` runs each instruction on the register file too, and compares. */
function run(nodes, check) {
  const todo = [], lanes = new Map(), home = new Map();
  let ids = 0;
  const value = (def) => ({ id: ids++, f: false, n: false, i: false, ...def });
  const F = (v) => { v.f = true; return `$f${v.id}`; }, N = (v) => { v.n = true; return `$n${v.id}`; }, I = (v) => { v.i = true; return `$i${v.id}`; };
  /** The text that makes `v`, once every use of it has been written. */
  const make = (v) => {
    const { id } = v, asked = v.f || v.n || v.i;
    if (!asked) return '';
    if (v.bits) {                                          // made as bits
      const x = v.bits();
      return `var $i${id}=${x};${v.f ? `$xu[${F32}]=$i${id};var $f${id}=$xf[${F32}];` : ''}${v.n ? `var $n${id}=$i${id};` : ''}`;
    }
    if (v.at) {                                            // read from memory or from the register file
      const [num, bits] = v.at;
      if (v.i) return `var $i${id}=${bits};${v.f ? `var $f${id}=${num};` : ''}${v.n ? `var $n${id}=$i${id};` : ''}`;
      return `var $f${id}=${num};${v.n ? `if($f${id}!==$f${id})var $n${id}=${bits};` : ''}`;
    }
    const x = v.num(), nan = v.n || v.i ? `if($f${id}!==$f${id})var $n${id}=${v.nan()};` : '';
    return `var $f${id}=${x};${nan}${v.i ? `$xf[${F32}]=$f${id};var $i${id}=$f${id}===$f${id}?$xu[${F32}]|0:$n${id};` : ''}`;
  };
  const say = (v) => { todo.push(() => make(v)); return v; };
  const get = (r, l) => {
    const k = 4 * r + l;
    if (!lanes.has(k)) { const v = value({ at: [`$xf[${k}]`, `$xu[${k}]|0`] }); home.set(k, v); lanes.set(k, v); }
    return lanes.get(k);
  };
  const cell = (k) => (k ? `($t+${4 * k}|0)` : '$t');
  /** Lanes 0..n-1 of a source. */
  const source = (p) => {
    if (p.m === undefined) return Array.from({ length: p.n }, (_, k) => get(p.s, k));
    todo.push(() => `$t=${p.m};`);
    return Array.from({ length: p.n }, (_, k) => say(value({ at: [`D.getFloat32(${cell(k)},1)`, `D.getInt32(${cell(k)},1)`] })));
  };
  /** What puts `v` in `num` cell or `bits` cell; a value that was made as a number is written as one. */
  const put = (v, num, bits) => (v.num ? `if(${F(v)}===${F(v)})${num(F(v))};else ${bits(N(v))};` : `${bits(I(v))};`);

  const one = (p, js) => {
    const same = [];
    switch (p.k) {
      case 'lanes': {
        const from = p.m === undefined ? null : source({ m: p.m, n: p.n });
        const next = p.from.map((x, l) => (x === null ? get(p.d, l) : x === 0 ? say(value({ bits: () => '0' })) : typeof x === 'number' ? from[x - 1] : get(...x)));
        next.forEach((v, l) => { get(p.d, l); lanes.set(4 * p.d + l, v); });
        break;
      }
      case 'store': {
        const vs = p.from.map(([r, l]) => get(r, l));
        todo.push(() => `$t=${p.m};${vs.map((v, k) => put(v, (x) => `D.setFloat32(${cell(k)},${x},1)`, (x) => `D.setInt32(${cell(k)},${x},1)`)).join('')}`);
        if (check) todo.push(() => p.from.map(([r, l], k) => `$xs.must(D.getInt32(${cell(k)},1),$xu[${4 * r + l}]);`).join(''));
        return;
      }
      case 'op': {
        const b = source(p), a = b.map((_, l) => get(p.d, l));
        a.forEach((x, l) => {
          const y = b[l], { f } = p;
          lanes.set(4 * p.d + l, say(value(BITOP[f] ? { bits: () => BITOP[f](I(x), I(y)) }
            : ORDER[f] ? { bits: () => `${ORDER[f](F(x), F(y))}?-1:0` }
            // The source, for a NaN on either side and for two zeros.
            : f === 'min' || f === 'max' ? { num: () => `${F(x)}${f === 'min' ? '<' : '>'}${F(y)}?${F(x)}:${F(y)}`, nan: () => N(y) }
            : f === 'sqrt' ? { num: () => `Math.fround(Math.sqrt(${F(y)}))`, nan: () => `$xs.nan(${F(y)},${N(y)},0,0)` }
            : { num: () => `Math.fround(${F(x)}${SIGN[f]}${F(y)})`, nan: () => `$xs.nan(${F(x)},${N(x)},${F(y)},${N(y)})` })));
        });
        break;
      }
      case 'int': get(p.d, 0); lanes.set(4 * p.d, say(value({ num: () => `Math.fround(${p.v}|0)`, nan: () => '0' }))); break;
      case 'toint': {
        const [v] = source({ ...p, n: 1 });
        todo.push(() => `$w=$xs.int(${F(v)},${p.trunc});${check ? `${js}$xs.must($w,${p.rd});` : p.wr}`);
        return;
      }
      case 'mask': {
        const vs = [0, 1, 2, 3].map((l) => get(p.s, l));
        todo.push(() => `$w=${vs.map((v, l) => `${I(v)}>>>31<<${l}`).join('|')};${check ? `${js}$xs.must($w,${p.rd});` : p.wr}`);
        return;
      }
      case 'com': {
        const [y] = source({ ...p, n: 1 }), x = get(p.d, 0), flags = '$e.cf|$e.zf<<1|$e.pf<<2|$e.sf<<3|$e.of<<4';
        todo.push(() => {
          const a = F(x), b = F(y), un = `${a}!==${a}||${b}!==${b}`;
          return `${check ? `$l=${flags};` : ''}$e.pf=${un}?1:0;$e.cf=$e.pf|(${a}<${b}?1:0);$e.zf=$e.pf|(${a}===${b}?1:0);$e.sf=0;$e.of=0;${check ? `$xs.must($l,${flags});` : ''}`;
        });
        return;
      }
      default: throw new Error(`sse: ${p.k}`);
    }
    if (check) for (let l = 0; l < 4; l++) { const v = lanes.get(4 * p.d + l); if (v) same.push([4 * p.d + l, v]); }
    if (same.length) todo.push(() => same.map(([k, v]) => `$xs.must($xu[${k}],${I(v)});`).join(''));
  };
  for (const { js, sse } of nodes) {
    if (!sse) { todo.push(() => js); continue; }
    const note = /^\/\*.*?\*\//.exec(js)?.[0] ?? '';
    // The two that give a general register run the register file's form themselves, once their address has been read.
    todo.push(() => (check && sse.k !== 'toint' && sse.k !== 'mask' ? js : note));
    one(sse, js);
  }
  const left = [...lanes].filter(([k, v]) => home.get(k) !== v);
  todo.push(() => left.map(([k, v]) => put(v, (x) => `$xf[${k}]=${x}`, (x) => `$xu[${k}]=${x}`)).join(''));
  const text = [];
  while (todo.length) text.push(todo.pop()());
  for (const v of home.values()) text.push(make(v));
  return { k: 'asm', isa: '386', src: 'sse', js: text.reverse().filter(Boolean).join('') };
}

/** Returns how many runs were rewritten. */
export function sse(f, { paged, window }, check = false) {
  if (!f.regs || paged || window) return 0;
  let runs = 0;
  const walk = (n) => {
    if (n === null || typeof n !== 'object') return;
    if (!Array.isArray(n)) { for (const k in n) if (k !== 'sse') walk(n[k]); return; }
    for (let i = 0; i < n.length; i++) {
      // A call ends a run: the function called may read the registers, and write them.
      const plain = (x) => x?.k === 'asm' && !x.calls;
      if (!plain(n[i])) { walk(n[i]); continue; }
      let to = i;
      while (plain(n[to])) to++;
      if (!n.slice(i, to).some((x) => x.sse)) { i = to - 1; continue; }
      n.splice(i, to - i, run(n.slice(i, to), check));
      runs++;
    }
  };
  walk(f.body);
  if (runs) f.regs.decls.push('var $xs=$x.s,$xf=$xs.f,$xu=$xs.u;');
  return runs;
}
