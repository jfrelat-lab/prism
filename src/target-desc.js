// target-desc.js — a target file read into the units to compile, with no Node: the same code for
// src/target.js (Node, files off the disk) and for a page (files over fetch). BROWSER-SAFE.
//
// The reading is written once as a generator that YIELDS what it needs ({ read: path } for a file's
// text, { list: dir } for a directory's names) and gets the answer back. A synchronous driver
// (describeTargetSync) serves Node's existing callers; an asynchronous one (describeTarget) serves a
// page, whose fetch cannot be synchronous. One reading, so the two cannot drift.
//
// Paths are ROOT-RELATIVE and posix ('corpus/freeciv-2.6.11/server/srv_main.c'); the caller maps them
// to its own files. `reads` lists every path it read or listed, in order: what a cache key over the
// DESCRIPTION must cover (the headers a unit includes are read by the compiler, not here).
import { envVars } from './env/registry.js';
import { yieldedBy } from './env/win32-names.js';
import { tasm32ToC } from './asm/tasm32.js';

/** Posix normalisation of a root-relative path: '.' and '..' folded, no leading slash kept. */
export function normPath(p) {
  const out = [];
  for (const s of p.split('/')) {
    if (!s || s === '.') continue;
    if (s === '..' && out.length && out[out.length - 1] !== '..') out.pop(); else out.push(s);
  }
  return out.join('/');
}
const joinPath = (...ps) => normPath(ps.filter((p) => p !== '').join('/'));

/** A path as an 8.3 file system keeps it: `_rt_build.h` is _RT_BUIL.H. */
export const dos83 = (path) => path.split(/[\\/]/)
  .map((s) => (/^\.*$/.test(s) ? s : s.replace(/^([^.]{0,8})[^.]*/, '$1').replace(/^([^.]*\.[^.]{0,3}).*$/, '$1'))).join('/');

/**
 * `headerValues`: { "DEVELOP.H": { "SHAREWARE": 1 } } -- a switch the authors set by editing a header before each
 * build, stated in the target instead. Only the value of a `#define` the header has is taken; the file is not
 * changed, and a name it does not define is refused.
 */
export function withHeaderValues(hit, headerValues) {
  if (!headerValues || !hit) return hit;
  const file = hit.path.replace(/^.*[\\/]/, '').toLowerCase();
  const values = Object.entries(headerValues).find(([f]) => f.toLowerCase() === file)?.[1];
  if (!values) return hit;
  let text = hit.text;
  for (const [name, v] of Object.entries(values)) {
    const re = new RegExp(`^([ \\t]*#[ \\t]*define[ \\t]+${name}[ \\t]+)\\S+`, 'm');
    if (!re.test(text)) throw new Error(`headerValues: ${file} does not define ${name}`);
    text = text.replace(re, `$1${v}`);
  }
  return { ...hit, text };
}

/** A target object with one of its named variants folded in (`text` is the .json's text, or a parsed object). */
export function foldVariant(text, variant = null) {
  const target = typeof text === 'string' ? JSON.parse(text) : text;
  if (!variant) return target;
  const v = target.variants?.[variant];
  if (!v) {
    const have = Object.keys(target.variants ?? {}).join(' ') || 'none';
    throw new Error(`target '${target.name}': no variant '${variant}' (have: ${have})`);
  }
  return {
    ...target, ...v,
    name: `${target.name}/${variant}`,
    // A variant usually ADDS to the base set rather than restating it: Quake's two platforms differ
    // by a dozen files out of seventy.
    units: v.units ?? (v.addUnits
      ? { ...target.units, list: [...(target.units?.list ?? []), ...v.addUnits] }
      : target.units),
    defines: { ...(target.defines ?? {}), ...(v.defines ?? {}) },
    unitDefines: { ...(target.unitDefines ?? {}), ...(v.unitDefines ?? {}) },
    compile: { ...(target.compile ?? {}), ...(v.compile ?? {}) },
    generated: [...(target.generated ?? []), ...(v.generated ?? [])],
    env: v.env ?? target.env,
  };
}

/**
 * The translation units, by one of three rules:
 *  - `{ list: [...] }`      an explicit, ordered set.
 *  - `{ glob: "*.c" }`      everything matching in the tree's top directory, sorted.
 *  - `{ fromMakefile: "MAKEFILE" }`  the program's OWN object list, read from the WHOLE makefile
 *    (Heretic's link rule names i_ibm.obj nowhere else); `.c.obj :` suffix rules are patterns, skipped.
 */
function* unitNames(target, dir) {
  const u = target.units ?? {};
  if (u.list) return { names: u.list, asm: [] };
  if (u.glob) {
    const re = new RegExp('^' + u.glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
    const files = yield { list: dir };
    return { names: (files ?? []).filter((f) => re.test(f)).sort(), asm: [] };
  }
  if (u.fromMakefile) {
    const mk = yield { read: joinPath(dir, u.fromMakefile) };
    if (mk == null) throw new Error(`target '${target.name}': makefile missing: ${joinPath(dir, u.fromMakefile)}`);
    const lines = mk.split('\n').filter((l) => !/^\.[A-Za-z]+\.[A-Za-z]+\s*:/.test(l));
    const objs = [...new Set(lines.join('\n').match(/[a-z0-9_]+\.obj/gi) ?? [])];
    const files = (yield { list: dir }) ?? [];
    const names = [], asm = [];
    for (const o of objs) {
      const stem = o.replace(/\.obj$/i, '');
      const hit = files.find((f) => f.toLowerCase() === `${stem}.c`);
      if (hit) names.push(hit); else asm.push(stem);
    }
    return { names, asm };
  }
  throw new Error(`target '${target.name}': units needs one of list, glob, fromMakefile`);
}

/**
 * The reading itself. Units are { file, source, defines?, module?, made? }: `file` root-relative for a
 * file of the tree or of the repository; `made: true` and a bare name (prism-*-vars.c, an `inline`
 * unit) for one the description makes up, which no one fetches. `generated` paths are repository-relative, as the target writes them.
 */
function* describe(target) {
  const dir = normPath(target.dir ?? '.');
  // code PRISM_MISSING: the corpus is fetched, not shipped, so a gate reports this as SKIP.
  if ((yield { list: dir }) == null) {
    throw Object.assign(new Error(`target '${target.name}': source tree missing: ${dir} (see the target's "fetch" line)`), { code: 'PRISM_MISSING' });
  }
  const { names, asm } = yield* unitNames(target, dir);
  // Zero units is a target-file mistake -- a glob pointing at the wrong directory, almost always.
  if (!names.length) throw new Error(`target '${target.name}': no translation units under ${dir} (units: ${JSON.stringify(target.units)})`);
  const perUnit = target.unitDefines ?? {};
  const units = [];
  // gcc's -include: `preinclude` { header: path prefix } includes the header first in each unit under that prefix (the
  // build that passes the flag may build other units without it: Tux Rider's Tcl is its own library). The #line keeps
  // the unit's own line numbers.
  const forced = (t, f, text) => {
    const heads = Object.entries(t.preinclude ?? {}).filter(([h, under]) => !h.startsWith('_') && f.startsWith(under)).map(([h]) => h);
    return heads.length ? `${heads.map((h) => `#include "${h}"\n`).join('')}#line 1\n${text}` : text;
  };
  for (const f of names) {
    const file = joinPath(dir, f), source = yield { read: file };
    if (source == null) throw new Error(`target '${target.name}': missing unit ${f}`);
    // A key that ends in '/' is a directory: its defines hold for every unit under it, a unit's own after them.
    const lower = f.toLowerCase(), dirs = Object.keys(perUnit).filter((k) => k.endsWith('/') && lower.startsWith(k)).sort((a, b) => a.length - b.length);
    const over = dirs.length ? Object.assign({}, ...dirs.map((k) => perUnit[k]), perUnit[lower] ?? {}) : perUnit[lower];
    units.push({ file, source: forced(target, f, source), ...(over ? { defines: over } : {}) });
  }
  // Extra MODULES: a program that is several shared objects in a real build stays several here.
  for (const [name, m] of Object.entries(target.modules ?? {})) {
    if (name.startsWith('_')) continue;
    for (const f of m.units ?? []) {
      const file = joinPath(dir, f), source = yield { read: file };
      if (source == null) throw new Error(`target '${target.name}': module ${name} missing unit ${f}`);
      const over = perUnit[f.toLowerCase()];
      const defines = m.defines || over ? { ...(m.defines ?? {}), ...(over ?? {}) } : null;
      units.push({ file, source, module: name, ...(defines ? { defines } : {}) });
    }
  }
  const own = [...units];
  for (const { name, file, source, when } of envVars(target.env)) {
    if (when && !when(own)) continue;
    units.push({ file: file ? `prism-${name}-${file}` : `prism-${name}-vars.c`, source, made: true });
  }
  // 32-bit Turbo Assembler modules the program links, as C (src/asm/tasm32.js); `aux` names the headers whose
  // #pragma aux lines say which registers their arguments travel in.
  if (target.tasm32) {
    const headers = [];
    for (const f of target.tasm32.aux ?? []) {
      const text = yield { read: joinPath(dir, f) };
      if (text == null) throw new Error(`target '${target.name}': missing header ${f}`);
      headers.push(text);
    }
    for (const f of target.tasm32.modules) {
      const text = yield { read: joinPath(dir, f) };
      if (text == null) throw new Error(`target '${target.name}': missing assembly module ${f}`);
      units.push({ file: `prism-${f.toLowerCase()}.c`, source: tasm32ToC(text, { file: f, headers }).source, made: true });
    }
  }
  // `inline`: a declaration short enough that a separate file would hide it rather than explain it.
  for (const [file, source] of Object.entries(target.inline ?? {})) units.push({ file, source, made: true });
  for (const g of target.generated ?? []) {
    const file = normPath(g), source = yield { read: file };
    if (source == null) throw new Error(`target '${target.name}': generated unit missing: ${file}`);
    const over = perUnit[g.toLowerCase()];
    const yields = yieldedBy(file, target.env);
    units.push({ file, source, ...(over ? { defines: over } : {}), ...(yields ? { yields } : {}) });
  }
  return {
    units, dir, asm,
    defines: target.defines ?? {},
    include: (target.include ?? []).map((d) => joinPath(dir, d)),
    caseInsensitive: !!target.caseInsensitive,
    compile: target.compile ?? {},
    env: target.env ?? ['stdio'],
  };
}

/**
 * A target's units through SYNCHRONOUS file access: `read(path)` a file's text (latin1) or null,
 * `list(dir)` a directory's names or null. What src/target.js uses in Node.
 */
export function describeTargetSync(target, { read, list }) {
  const gen = describe(target), reads = [];
  let next = gen.next();
  while (!next.done) {
    const q = next.value;
    reads.push(q.read ?? `${q.list}/`);
    next = gen.next(q.read !== undefined ? read(q.read) : list(q.list));
  }
  return { ...next.value, reads };
}

/**
 * The same, through ASYNCHRONOUS access (a page's fetch): `read` and `list` may return promises.
 * A page without directory listings can still describe every target whose units are a `list`.
 *
 *   const target = foldVariant(await (await fetch('targets/freeciv-server.json')).text());
 *   const { units, defines, include, env, reads } = await describeTarget(target, { read, list });
 */
export async function describeTarget(target, { read, list = async () => [] }) {
  const gen = describe(target), reads = [];
  let next = gen.next();
  while (!next.done) {
    const q = next.value;
    reads.push(q.read ?? `${q.list}/`);
    next = gen.next(await (q.read !== undefined ? read(q.read) : list(q.list)));
  }
  return { ...next.value, reads };
}
