// index.js — the IR as a stage of the compiler, on unless `compile.ir` is false (or PRISM_IR=0).
//
// AST -> lower.js -> IR -> print-js.js, one function at a time, called by FunctionEmitter.emit() once the
// AST passes have run and the parameters are placed. A function the IR does not represent yet goes on
// through emit.js: counted, by reason, never silently.

import { Lower, NotInIr, valTy } from './lower.js';
import { JsPrinter } from './print-js.js';
import { verify } from './verify.js';
import { conversions } from './conversions.js';
import { reuse } from './reuse.js';
import { stores } from './stores.js';
import { unroll } from './unroll.js';
import { inline, template } from './inline.js';
import { scalars } from './scalars.js';
import { sse } from './sse.js';
import { registers } from './registers.js';
import { halves, linkHalves } from './halves.js';
import { blocks, linkBlocks } from './blocks.js';
import { ranges } from './ranges.js';
import { tables, linkTables } from './tables.js';
import { EmitError } from '../backend/emit.js';

/**
 * `ir`: true, 'shadow' (or PRISM_IR=shadow) -- emit.js writes the output and the IR's text is held against it,
 * function by function, a difference being an error -- or { check, onFunction, print }. `check` verifies each function's types and prints it from a
 * JSON copy, which proves the IR holds everything the text needs. `onFunction(ir, text)` sees each one;
 * `print(printer)` may alter the printer (tools/gate-ir.mjs's red controls).
 * `passes`: the names of those to run, DEFAULT unless said (PRISM_IR_PASSES=conversions,... or empty for none).
 */
export const PASSES = { unroll, inline, blocks, scalars, 'scalars-check': (f, o) => scalars(f, o, true), conversions: (f) => conversions(f), 'conversions-check': (f) => conversions(f, true), reuse: (f, o) => reuse(f, o), 'reuse-check': (f, o) => reuse(f, o, true), stores: (f, o) => stores(f, o), 'stores-check': (f, o) => stores(f, o, true), ranges, tables, sse: (f, o) => sse(f, o), 'sse-check': (f, o) => sse(f, o, true), registers: (f, o) => registers(f, o), 'registers-check': (f, o) => registers(f, o, true), halves: (f, o) => halves(f, o) };
export const DEFAULT = ['unroll', 'inline', 'blocks', 'scalars', 'conversions', 'reuse', 'ranges', 'tables', 'sse', 'registers', 'halves'];
export function irPipeline(ir, { paged = false, window = false, keep = [] } = {}) {
  const env = globalThis.process?.env?.PRISM_IR;
  ir = ir ?? (env === 'shadow' ? env : env !== '0');
  if (!ir) return null;
  const o = ir === true ? {} : ir === 'shadow' ? { check: true, shadow: true } : ir, { shadow = false } = o;
  const listed = globalThis.process?.env?.PRISM_IR_PASSES;
  const passes = shadow ? [] : (o.passes ?? listed?.split(',').filter(Boolean) ?? DEFAULT).map((p) => PASSES[p] ?? (() => { throw new Error(`compile.ir: no pass '${p}'`); })());
  const printer = new JsPrinter({ paged, window });
  o.print?.(printer);
  const stats = { functions: 0, viaIr: 0, withAsm: 0, fallback: new Map(), refused: [], broken: [], msLower: 0, msPrint: 0 };
  if (shadow) shadowed.push(stats);
  const taken = new Set(), templates = new Map();   // the declaration a call names -> its template, null while it is being made
  /**
   * The template of the function `name` of the unit `fe` is in. The function is lowered on its own, as if for output,
   * and given up at the point where its text would be printed.
   */
  const templateFor = (fe) => (name) => {
    const unit = fe.ctx.unitCtx ?? fe.ctx, d = unit.inlinable?.get(name);
    if (!d || keep.includes(name)) return null;
    if (templates.has(d)) return templates.get(d);
    templates.set(d, null);
    const enough = {};
    try {
      new fe.constructor(fe.mod, { ...d, name }, { ...unit, unitCtx: unit, ir: (own, svc, parts) => {
        if (own.nested.size) throw enough;
        const f = new Lower(own, svc, parts).function_();
        if (passes.includes(unroll)) unroll(f);
        inline(f, { templateOf: templateFor(own), taken });
        templates.set(d, template(f, d.type.params.map((p) => valTy(p.type))));
        throw enough;
      } }).emit();
    } catch (e) { if (e !== enough && !(e instanceof NotInIr || e instanceof EmitError)) throw e; }
    return templates.get(d);
  };
  const run = (fe, svc, parts) => {
    stats.functions++;
    const undo = saveState(fe);
    try {
      const t0 = performance.now();
      const f = new Lower(fe, svc, parts).function_();
      for (const pass of passes) pass(f, { paged, window, nested: !!fe.parent, dos16: (fe.ctx.model ?? 'i386').startsWith('dos16'), image: () => fe.mod.u8, volatileRecord: fe.ctx.volatileRecord, objectFrom: (fe.ctx.model ?? 'i386').startsWith('dos16') ? null : (a) => fe.mod.objectFrom(a), templateOf: fe.parent ? null : templateFor(fe), taken });
      const t1 = performance.now();
      let node = f;
      if (o.check) { verify(f); node = JSON.parse(JSON.stringify(f)); }
      const t2 = performance.now();
      const text = printer.function_(node, { pool: fe.ctx.poolTemps !== false && !globalThis.process?.env?.PRISM_NO_POOL_TEMPS });
      stats.msLower += t1 - t0; stats.msPrint += performance.now() - t2;
      stats.viaIr++;
      if (f.regs) stats.withAsm++;
      o.onFunction?.(node, text, parts.decl);
      if (shadow) {
        undo();
        fe.irShadow = (self) => {
          stats.compared = (stats.compared ?? 0) + 1;
          if (self === text) return;
          const a = self.split('\n'), b = text.split('\n'), i = a.findIndex((l, k) => l !== b[k]);
          differs(`${parts.decl.name}, line ${i + 1}\n  emit.js: ${a[i]}\n  the IR:  ${b[i]}`);
        };
        return null;
      }
      return text;
    } catch (e) {
      undo();
      // Under a gate that expects refusals a throw would pass for one: said on stderr too.
      if (shadow && !(e instanceof NotInIr || e instanceof EmitError)) differs(`${parts.decl.name}: ${e.message}`);
      // Refused by both paths: emit.js raises it again, in its own words.
      if (e instanceof EmitError) { stats.refused.push([parts.decl.name, e.message]); return null; }
      // A defect of the IR itself. `collect` would turn it into a stub: kept here so that it is seen.
      if (!(e instanceof NotInIr)) { stats.broken.push(`${parts.decl.name}: ${e.message}`); throw e; }
      stats.fallback.set(e.message, [...(stats.fallback.get(e.message) ?? []), parts.decl.name]);
      return null;
    }
  };
  return { run, stats, taken, link: () => { const l = linkHalves(printer.entries); return { ...l, text: linkBlocks(printer.blocks) + linkTables(printer.tables) + l.text }; } };
}

// What a gate run under PRISM_IR=shadow held against the IR, said once at the end: a gate that compiled nothing says 0.
const shadowed = [];
if (globalThis.process?.env?.PRISM_IR === 'shadow') process.on('exit', () => {
  const sum = (f) => shadowed.reduce((n, s) => n + f(s), 0);
  console.error(`PRISM_IR shadow: ${sum((s) => s.compared ?? 0)} functions compared equal or reported, ${sum((s) => [...s.fallback.values()].flat().length)} not in the IR, ${sum((s) => s.refused.length)} refused`);
});
const differs = (what) => { console.error(`PRISM_IR=shadow: ${what}`); globalThis.process.exitCode = 97; throw new Error(`PRISM_IR=shadow: ${what}`); };

/*
 * What lowering changed in the emitter, for a fallback to start from. The module's own tables need no undo:
 * a string literal, a static local, a function's slot are each entered once by name, and emit.js asks for
 * the same ones in the same order. Safepoints are numbered by position, so they are cut back.
 */
function saveState(fe) {
  const { tmp, marks, frameSize, frameAlign, locals, labels, hasSetjmp, hasFork, tryIds, loopDepth, curSegment } = fe;
  const seq = new Map(fe.nameSeq), nested = new Map(fe.nested), points = fe.mod.safepoints.length, was = fe.xferCells, cells = was && { map: new Map(was.map), n: { ...was.n } };
  const kept = new Map(locals);
  return () => {
    Object.assign(fe, { tmp, marks, frameSize, frameAlign, locals: kept, labels, hasSetjmp, hasFork, tryIds, loopDepth, curSegment });
    fe.nameSeq = seq; fe.nested = nested; fe.xferCells = cells; fe.irRd = undefined;
    fe.mod.safepoints.length = points;
  };
}
