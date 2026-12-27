// registers.js — a pass: the registers of Visual C++ assembly are JavaScript variables.
//
// On its own an instruction works on `$e`, an object with the general registers and the flags in it, on `$q`, the
// machine's MMX registers, and on `$f`, its x87 stack (src/asm/msvc.js, msvc-rt.js), and sets every flag the
// processor would. Here, on the text the translator wrote:
//
//   * a flag nothing reads is not worked out;
//   * the general registers and the flags are the function's variables;
//   * so are the MMX registers, read from the file when the function starts and written when it returns -- in a
//     function that calls nothing, since any other may use them;
//   * what a run of instructions pushes on the x87 stack stays in variables until the run ends.
//
// It relies on how the translator writes: a statement ends in `;` and holds no other, a flag is written `$e.cf=...;`,
// after `if(...)` at most, and an instruction starts with its source in a comment.

const FLAG = '\\$e\\.[czsop]f';
const FLAG_WRITE = new RegExp(`(else )?(if\\([^;{}]*?\\))?((?:${FLAG}=(?!=))+)([^;]*);`, 'g');
const readsOf = (js) => [...js.matchAll(/\$e\.([czsop]f)\b/g)].map((m) => m[1]);

/** The flags `js` reads before it sets them, given those read after it; `drop` is told each write no one reads. */
function liveFlags(js, live, drop) {
  const writes = [...js.matchAll(FLAG_WRITE)];
  let depth = 0, at = 0, end = js.length;
  for (const w of writes) { for (; at < w.index; at++) depth += js[at] === '{' ? 1 : js[at] === '}' ? -1 : 0; w.depth = depth; }
  live = new Set(live);
  for (const w of writes.reverse()) {
    for (const f of readsOf(js.slice(w.index + w[0].length, end))) live.add(f);
    end = w.index;
    const set = readsOf(w[3]);
    if (!set.some((f) => live.has(f))) { drop?.(w); continue; }
    if (!w.depth && !w[1] && !w[2]) for (const f of set) live.delete(f);
    for (const f of readsOf(`${w[2] ?? ''}${w[4]}`)) live.add(f);
  }
  for (const f of readsOf(js.slice(0, end))) live.add(f);
  return live;
}

/** The argument list that opens at `from`: its text, and where what follows it starts. */
function args(js, from) {
  let depth = 0, i = from;
  do depth += js[i] === '(' ? 1 : js[i] === ')' ? -1 : 0; while (i++ < js.length && depth);
  return [js.slice(from + 1, i - 1), i];
}
const instructions = (js) => js.split(/(?=\/\* )/);

/** What the x87 does without moving its stack. */
const STILL = new Set(['get', 'set', 'push', 'pop', 'xch', 'g', 'r', 'dv', 'com', 'ist', 'ist64', 'rint', 'cw',
  'fromF32', 'fromF64', 'fromF80', 'toF32', 'toF64lo', 'toF64hi', 'toF80']);
/** One run: a value pushed has a variable, `$s1`, and is put on the stack where the run ends or something else looks at it. */
function x87(js, name, check) {
  if (!js.includes('$f.push(')) return js;
  const held = [];                                         // the variables on top of the stack, the top last
  const put = () => (check ? held.splice(0) && '' : held.splice(0).map((v) => `$f.push(${v});`).join(''));
  const walk = (js) => {
    let out = '', from = 0;
    for (const at = /\$f\.(get|set|push|pop|xch)\(/g; ;) {
      at.lastIndex = from;
      const m = at.exec(js);
      if (!m) return out + js.slice(from);
      out += js.slice(from, m.index);
      const [a, end] = args(js, m.index + m[0].length - 1), k = parseInt(a, 10), n = held.length;
      from = end;
      switch (m[1]) {
        case 'get': out += k >= n ? `$f.get(${check ? k : k - n})` : check ? `$x.must(${held.at(-1 - k)},$f.get(${k}))` : held.at(-1 - k); break;
        case 'set': {
          const v = walk(a.slice(a.indexOf(',') + 1));
          out += k >= n ? `$f.set(${check ? k : k - n},${v})` : check ? `$f.set(${k},${held.at(-1 - k)}=${v})` : `${held.at(-1 - k)}=${v}`;
          break;
        }
        case 'push': {
          const v = walk(a), s = name();
          if (n === 8) out += put();                       // a ninth goes over the first
          const slot = `$f.top-${held.length + 1}&7`;
          // Onto a register in use: the indefinite, and the status word says so.
          out += check ? `$f.push(${v});var ${s}=$f.get(0)` : `var ${s}=${v};if(!$f.empty[${slot}])${s}=$f.full(${slot})`;
          held.push(s);
          break;
        }
        case 'pop': if (n) held.pop(); if (!n || check) out += '$f.pop()'; else if (js[from] === ';') from++; break;
        case 'xch': {
          const a = n - 1, b = n - 1 - k;
          [held[a], held[b]] = [held[b], held[a]];
          if (check) out += `$f.xch(${k})`; else if (js[from] === ';') from++;
        }
      }
    }
  };
  const parts = instructions(js).map((i) => {
    const far = /\$f\.xch\((\d)\)/.exec(i);
    const moves = [...i.matchAll(/\$f\.(\w+)/g)].some((m) => !STILL.has(m[1])) || (far && Number(far[1]) >= held.length);
    return moves ? put() + i : walk(i);
  });
  return parts.join('') + put();
}

/** The instructions that are calls on the register file: which registers one reads, whether it writes the first. */
const ON_FILE = /\$x\.(ps[lr][la][wdq]|psadbw|pinsrw|pextrw|pmovmskb)\((\d+)(?:,(\d+)\))?/;
const OFF_FILE = new Set(['par', 'sb', 'ub', 'sw', 'uw', 's', 'f', 'i32', 'ld', 'cpuid', 'rdtsc', 'mul', 'mulu', 'div', 'divu', 'must']);
const cells = (r) => [2 * r, 2 * r + 1];
function mmx(js, used, written, check) {
  return instructions(js).map((i) => {
    const on = ON_FILE.exec(i);
    // A write first, marked so that it is not then taken for a read.
    const out = i.replace(/\$q\[(\d+)\]=(?!=)([^;]*);/g, (_, k, v) => { used.add(+k); written.add(+k); return `${check ? `$q\u0001[${k}]=` : ''}$q${k}=(${v})|0;`; })
      .replace(/\$q\[(\d+)\]/g, (m, k) => { if (+k > 15) return m; used.add(+k); return check ? `$x.must($q${k},${m})` : `$q${k}`; })
      .replace(/\u0001/g, '');
    if (!on) return out;
    const [, op, d, s] = on, reads = [d, ...(s !== undefined && /^p?s/.test(op) ? [s] : [])].filter((r) => r < 8).flatMap(cells);
    for (const k of reads) used.add(k);
    const before = check ? '' : reads.map((k) => `$q[${k}]=$q${k};`).join('');
    if (op === 'pextrw' || op === 'pmovmskb') return before + out;
    for (const k of cells(+d)) written.add(k);
    return `${before}${out}${cells(+d).map((k) => `$q${k}=$q[${k}];`).join('')}`;
  }).join('');
}

/** The calls that run no code of the program's. */
const HOST = new Set(['math', 'mathf', 'mathe', 'pcsqrt']);

/** Returns how many registers and flags became variables. */
export function registers(f, { paged, window }, check = false) {
  if (f.regs?.isa !== '386' || f.region || f.shared || paged || window) return 0;
  const runs = [], conds = [], returns = [];
  let calls = false, bare = false;
  const isBare = (js) => /\$e(?![.\w])/.test(js);
  const walk = (n) => {
    if (n === null || typeof n !== 'object') return;
    if (!Array.isArray(n)) {
      if (n.op === 'asmflag' || n.op === 'asmreg') conds.push(n);
      if ((n.op === 'call' && !HOST.has(n.k)) || n.k === 'outcall' || n.k === 'try' || n.setjmp) calls = true;
      for (const k in n) walk(n[k]);
      return;
    }
    for (let i = 0; i < n.length; i++) {
      if (n[i]?.k === 'ret') returns.push([n, n[i]]);
      if (n[i]?.k !== 'asm') { walk(n[i]); continue; }
      let to = i;
      while (n[to]?.k === 'asm') { if (n[to].calls || n[to].isa === 'gnu') calls = true; to++; }
      const run = { k: 'asm', isa: 'msvc', src: 'registers', js: n.slice(i, to).map((x) => x.js).join('') };
      bare ||= isBare(run.js);
      n.splice(i, to - i, run);
      runs.push(run);
    }
  };
  walk(f.body);
  // A call in the assembly is given the registers' object.
  if (bare || !runs.length) return 0;

  // ---- the flags
  const live = new Set(conds.flatMap((c) => readsOf(c.js)));
  for (const r of runs) for (const x of liveFlags(r.js, [])) live.add(x);
  for (const r of runs) {
    let js = r.js;
    // From the last to the first, so that the places of the others stay right.
    liveFlags(js, live, (w) => {
      const dead = check ? `${w[1] ?? ''}${w[2] ?? ''}${w[3]}NaN;` : w[1] ? 'else;' : '';
      js = js.slice(0, w.index) + dead + js.slice(w.index + w[0].length);
    });
    r.js = js;
  }

  // ---- the x87 stack
  let ids = 0;
  for (const r of runs) r.js = x87(r.js, () => `$s${ids++}`, check);

  // ---- the MMX registers
  const used = new Set(), written = new Set();
  const known = runs.every((r) => [...r.js.matchAll(/\$x\.(\w+)/g)].every((m) => OFF_FILE.has(m[1]) || ON_FILE.test(`${m[0]}(0`)));
  if (!calls && known && runs.some((r) => /\$q\[/.test(r.js))) {
    for (const r of runs) r.js = mmx(r.js, used, written, check);
    const back = { k: 'asm', isa: 'msvc', src: 'registers', js: [...written].map((k) => (check ? `$x.must($q[${k}],$q${k});` : `$q[${k}]=$q${k};`)).join('') };
    if (written.size) { for (const [list, ret] of returns) list.splice(list.indexOf(ret), 0, { ...back }); f.body.push(back); }
  }

  // ---- the general registers
  const names = new Set();
  const plain = (js) => js.replace(/\$e\.(\w+)(?!\w)(=(?!=)|\^=)?/g, (_, r, to) => {
    names.add(r);
    return check && !to && r.length === 2 ? `$x.flag($${r})` : `$${r}${to ?? ''}`;
  });
  for (const r of runs) r.js = plain(r.js);
  for (const c of conds) c.js = plain(c.js);
  if (f.regs.ret) f.regs.ret = plain(f.regs.ret);
  f.regs.decls = f.regs.decls.map((d) => d.replace(/\$e=\{(.*?)\},/, (_, list) => {
    const start = new Map(list.split(/,(?=\w+:)/).map((x) => { const at = x.indexOf(':'); return [x.slice(0, at), x.slice(at + 1)]; }));
    return [...names].map((r) => `$${r}=${start.get(r)},`).join('');
  }));
  if (used.size) f.regs.decls.push(`var ${[...used].map((k) => `$q${k}=$q[${k}]`).join()};`);
  return names.size + used.size;
}
