// parser.js — C89 + the useful parts of C99 + the GNU extensions real code uses.
//
// Consumes the pp-token stream from src/cpp. Two things make a C parser awkward and both are handled
// with a scope-aware lookahead rather than a hack:
//
//   * `typedef-name` vs `identifier` is not decidable lexically. `(T)(x)` is a cast if T is a
//     typedef and a call if it is a variable. The scope chain is therefore consulted DURING parsing.
//   * a declarator reads inside-out (`int *a[3]` is an array of pointers, `int (*a)[3]` a pointer to
//     array), so declarators are parsed by wrapping the base type as the suffixes unwind.

import { ID, NUM, STR, CHR, PUNCT, EOF, tok } from '../cpp/token.js';
import * as T from '../sema/types.js';
import { charValue } from '../cpp/expr.js';
import { literalUnits, literalPrefix, stringWidth } from '../util/charset.js';
import { tokenize } from '../cpp/lexer.js';
import { compileAux, AuxError } from '../asm/pragma-aux.js';

export class ParseError extends Error {
  constructor(msg, tok) {
    super(tok?.loc ? `${tok.loc.file}:${tok.loc.line}: ${msg}` : msg);
    this.tok = tok;
  }
}

export const KEYWORDS = new Set(['auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do',
  'double', 'else', 'enum', 'extern', 'float', 'for', 'goto', 'if', 'int', 'long', 'register',
  'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef', 'union',
  'unsigned', 'void', 'volatile', 'while',
  // C99 + GNU
  'inline', 'restrict', '_Bool', '__inline', '__inline__', '__const', '__const__', '__volatile',
  '__volatile__', '__restrict', '__restrict__', '__signed', '__signed__', '__attribute__',
  // gcc accepts the un-suffixed spelling too, and torture programs use it.
  '__attribute',
  '__extension__', '__typeof__', 'typeof', '__asm__', '__asm', 'asm', '__alignof__', '__alignof', '_Alignof',
  '__builtin_offsetof', '__label__', '__complex__',
  '__real__', '__real', '__imag__', '__imag',
  // C11
  '_Static_assert',
  /*
   * Watcom's memory-model and calling-convention keywords, which Raven's Heretic and Hexen use.
   *
   * Accepted and IGNORED, and that is correct here specifically because the target is the 32-bit
   * flat model those games were built for (DOS/4GW): with one segment, `__far` and `__near` describe
   * nothing. They are emphatically NOT no-ops in a 16-bit segmented program -- Wolfenstein 3D uses
   * `far` 451 times and means it -- which is why this is a parser allowance and not an ABI claim.
   *
   * `__interrupt` DOES change a calling convention: the compiler saves every register and returns
   * with IRET. Ignoring it is safe only while nothing installs such a function as a real handler,
   * which nothing here can: PRISM has no interrupt to deliver. If that ever changes, this line is
   * where the assumption was made.
   */
  '__far', '_far', '__near', '_near', '__interrupt', '_interrupt',
  '__cdecl', '_cdecl', '__pascal', '_pascal', '__loadds', '_loadds', '__saveregs', '_saveregs',
  '__export', '_export',
  // C11's atomic type qualifier; `_Atomic(T)` is its specifier form (see #declSpecifiers).
  '_Atomic']);

const STORAGE = new Set(['typedef', 'extern', 'static', 'auto', 'register']);
const QUALS = new Set(['const', 'volatile', 'restrict', '__const', '__const__', '__volatile',
  '__volatile__', '__restrict', '__restrict__',
  /*
   * C11's `_Atomic` qualifier asks that every access to the object be indivisible. Under PRISM it
   * already is: one thread runs guest code at a time and control changes hands only at a blocking
   * library call (src/runtime/threads.js), so no access is ever interleaved with another.
   */
  '_Atomic',
  // See the keyword list above: meaningless in a flat model, and only accepted for one.
  '__far', '_far', '__near', '_near', '__interrupt', '_interrupt',
  '__cdecl', '_cdecl', '__pascal', '_pascal', '__loadds', '_loadds', '__saveregs', '_saveregs',
  '__export', '_export']);
const FUNCSPEC = new Set(['inline', '__inline', '__inline__']);
const BARE_MODEL = new Set(['far', 'near']);
/*
 * Borland's segmented pointer kinds. Unlike far and near these are NOT skipped: `void _seg *` is a
 * pointer that holds only a segment and `char huge *` a normalised segment:offset, and treating
 * either as a flat pointer would be a wrong answer waiting to happen. Recognised only immediately
 * before a star -- `huge` is an ordinary identifier anywhere else -- and recorded on the pointer as
 * `model`, which T.segModel() makes every size-dependent path refuse. See types.js segPtr.
 */
/** far/near in every spelling Borland and Watcom accept, to the pointer kind each names. */
const FAR_NEAR = new Map([['far', 'far'], ['_far', 'far'], ['__far', 'far'],
  ['near', 'near'], ['_near', 'near'], ['__near', 'near']]);
const SEG_MODEL = new Map([['_seg', 'seg'], ['__seg', 'seg'],
  ['huge', 'huge'], ['_huge', 'huge'], ['__huge', 'huge']]);
/** The subset of QUALS that Watcom also allows INSIDE a declarator; see #declarator. */
const WATCOM_QUALS = new Set(['__far', '_far', '__near', '_near', '__interrupt', '_interrupt',
  '__cdecl', '_cdecl', '__pascal', '_pascal', '__loadds', '_loadds', '__saveregs', '_saveregs',
  '__export', '_export']);

export class Parser {
  /** @param tokens pp-token stream (EOF-terminated) @param scope a T.Scope for the file scope */
  constructor(tokens, { scope = new T.Scope(), file = '<input>', pack = null, c89 = false,
    model = 'i386', signedChar, enums, longDouble, machineAsm = false } = {}) {
    /*
     * The ABI this translation unit is compiled for. i386 unless a target says otherwise, and the
     * only thing that reads it here is the type system: sizes, the integer promotions and the
     * literal types all follow from the table, not from constants baked into this file.
     */
    this.ty = T.makeTypes(model, { signedChar, enums, longDouble });
    this.ts = tokens.filter(t => t.k !== 'pm');
    this.i = 0;
    this.scope = scope;
    this.file = file;
    /*
     * C89, as the target declares it. Keen Dreams was compiled by Borland C++ 2.0, where `inline`
     * was not a keyword and a program was free to use the word: kd_act2.c declares
     * `boolean inline = false;`, assigns to it and tests it. Quake ships one too, in the gas2masm
     * tool beside the game -- `int inline, outline;` -- which is why that file is not a unit.
     *
     * ONLY `inline` is given back, and that is the rule this flag follows rather than an oversight:
     * nothing in the corpus uses `restrict` or `_Bool` as an identifier, and taking a keyword out
     * on the chance that something might is how a mode grows into a second language. The GNU
     * spellings `__inline` and `__inline__` stay keywords in either mode -- the underscores exist
     * exactly so they cannot collide with a program's own names.
     */
    this.c89 = c89;
    /*
     * #pragma pack state: the current maximum member alignment, and the stack push/pop use.
     *
     * `pack` seeds it for a whole build, which is a compiler OPTION and not a source change --
     * Watcom's /zp1, and Raven's makefiles pass it for Heretic and Hexen. Getting it wrong is not
     * subtle: every struct in the program changes size, so nothing read out of a WAD lands in the
     * right field.
     */
    this.pack = this.buildPack = pack;
    this.aux = new Map();
    this.packStack = [];
    // Definitions a `#pragma aux` stands for (#auxFunction), handed to the translation unit after it.
    this.pendingDecls = [];
    // Every __asm block of a Watcom program may do port I/O and touch the interrupt flag: it is DOS code.
    this.machineAsm = machineAsm;
    this.subOpts = { file, model, signedChar, enums, longDouble, c89 };
  }

  // ---------------------------------------------------------------- token helpers

  peek(k = 0) { return this.ts[this.i + k] ?? this.ts[this.ts.length - 1]; }
  get done() { return this.peek().k === EOF; }
  next() { return this.ts[this.i++]; }
  isP(v, k = 0) { const t = this.peek(k); return t.k === PUNCT && t.v === v; }
  isKw(v, k = 0) { const t = this.peek(k); return t.k === ID && t.v === v; }
  eatP(v) { if (this.isP(v)) { this.i++; return true; } return false; }
  eatKw(v) { if (this.isKw(v)) { this.i++; return true; } return false; }

  /*
   * Is this word a keyword HERE? Every test goes through these two, so that the C89 mode above has
   * one place to take `inline` out of: as a specifier, and as the thing that stops an identifier
   * from being a name -- a declaration, a label, a struct tag, a parameter, `&&label`.
   */
  #kw(v) { return KEYWORDS.has(v) && !(this.c89 && v === 'inline'); }
  #funcspec(v) { return FUNCSPEC.has(v) && !(this.c89 && v === 'inline'); }
  expectP(v) {
    if (!this.eatP(v)) throw new ParseError(`expected '${v}' but found '${this.peek().v || 'end of file'}'`, this.peek());
  }
  expectId() {
    const t = this.peek();
    if (t.k !== ID || this.#kw(t.v)) throw new ParseError(`expected an identifier, found '${t.v}'`, t);
    this.i++;
    return t.v;
  }

  // ---------------------------------------------------------------- translation unit

  parseTranslationUnit() {
    const decls = [];
    while (!this.done) {
      if (this.eatP(';')) continue;                       // stray semicolon, GNU-tolerated
      if (this.eatKw('__extension__')) continue;
      if (this.isKw('_Static_assert')) { this.#staticAssert(); continue; }
      if (this.isKw('asm') || this.isKw('__asm__') || this.isKw('__asm')) { decls.push(this.#topLevelAsm()); continue; }
      if (this.isP('#')) { this.#pragma(); decls.push(...this.pendingDecls.splice(0)); continue; }
      decls.push(...this.#declarationOrFunction());
    }
    return { n: 'unit', decls, aux: [...this.aux.values()] };
  }

  /**
   * `#pragma ...`, which reaches the parser because the preprocessor passes pragmas through — as
   * gcc -E does, and for the same reason: a pragma is a message to the COMPILER, not to the
   * preprocessor.
   *
   * Only `pack` is acted on, and it has to be: it changes struct layout, which is the ABI, which is
   * the one thing that must match gcc exactly or a program reading its own data by offset gets
   * garbage. Everything else is skipped to the end of the line, which is what a compiler does with a
   * pragma it does not recognise.
   *
   *   #pragma pack(n)         members align to min(natural, n)
   *   #pragma pack()          back to the build's own (`pack`), as gcc's -fpack-struct and Watcom's /zp
   *   #pragma pack(0)         natural alignment
   *   #pragma pack(push)      save the current value
   *   #pragma pack(push, n)   save it and set n
   *   #pragma pack(pop)       restore
   */
  #pragma() {
    this.next();                                        // '#'
    /*
     * To the end of the LINE, and `bol` is the only reliable way to find it: the '#' the
     * preprocessor synthesises carries no source location at all, so comparing line numbers made
     * every token compare equal to `undefined` and the skip swallowed the next 64 tokens --
     * declarations included. The failure looked like a parse error three declarations later.
     */
    const words = [];
    while (!this.done && !this.peek().bol) words.push(this.next());
    /*
     * `#pragma aux NAME = "insn", "insn" ... parm [eax] [ebx] value [eax] modify exact [eax edx]`
     *
     * Two different things share this syntax. With an `=` and string literals it is the WHOLE
     * ROUTINE, written in assembly, and ignoring it leaves a declaration nothing defines. Without
     * one -- `#pragma aux mouse_handler parm [EAX] [EBX]` -- it only decorates a C function's
     * calling convention, and ignoring it is right.
     */
    if (words[0]?.v === 'pragma' && words[1]?.v === 'aux' && words[2]?.k === ID) {
      const aux = this.#auxPragma(words);
      if (!aux) return;
      const prior = this.scope.lookup(aux.name);
      /*
       * C++ lowered to C declares the function under its MANGLED name (Abuse's `void cli();` is
       * _Z3cliv here): src/compile.js finds it by that, so nothing is declared or synthesised.
       */
      const mangled = `_Z${aux.name.length}${aux.name}`;
      if (!prior) {
        for (let s = this.scope; s; s = s.parent) {
          for (const k of s.ordinary.keys()) if (k.startsWith(mangled) && /^[A-Za-z]/.test(k.slice(mangled.length))) { this.aux.set(aux.name, aux); return; }
        }
      }
      /*
       * Two translators. src/asm/pragma-aux.js turns a routine it covers into plain JS over locals --
       * FixedMul is Heretic's hottest call, and stays that -- and is resolved at link time
       * (src/compile.js). What it refuses becomes a C function over src/asm/msvc.js (#auxFunction):
       * every instruction with its flags, at the cost of a register file per call.
       */
      let simple = true;
      try { compileAux(aux, '_probe'); } catch (e) { if (!(e instanceof AuxError)) throw e; simple = false; }
      if (simple) {
        if (!prior) {
          // Undeclared, as Build's PRAGMAS.H leaves them: Watcom's implicit declaration, unprototyped.
          const type = { k: 'func', ret: this.ty.LONG, params: [], variadic: false, oldStyle: true, size: 1, align: 1 };
          this.scope.declare(aux.name, { kind: 'func', type });
          this.pendingDecls.push({ n: 'vardecl', name: aux.name, type, storage: null, init: null, alias: null });
        }
        this.aux.set(aux.name, aux);
        return;
      }
      const decls = !prior ? this.#auxFunction(aux, null)
        : prior.kind === 'func' && prior.type?.k === 'func' && !prior.type.oldStyle && prior.type.params.length === aux.parm.length
          ? this.#auxFunction(aux, prior.type) : null;
      if (decls) { this.pendingDecls.push(...decls); return; }
      this.aux.set(aux.name, aux);
      return;
    }
    const text = words.map(t => t.v).join('');
    const m = /^pragma\s*pack\((.*)\)$/.exec(text.replace(/\s+/g, ''));
    if (!m) return;
    const arg = m[1];
    if (arg === '') { this.pack = this.buildPack; return; }
    if (arg === 'pop') { if (this.packStack.length) this.pack = this.packStack.pop(); return; }
    if (arg === 'push') { this.packStack.push(this.pack); return; }
    const push = /^push,(.+)$/.exec(arg);
    if (push) { this.packStack.push(this.pack); this.pack = +push[1] || null; return; }
    if (/^\d+$/.test(arg)) this.pack = +arg || null;
  }

  /** Pull the routine out of an aux pragma's tokens, or null when it decorates rather than defines. */
  #auxPragma(words) {
    const name = words[2].v;
    let i = 3;
    if (words[i]?.v !== '=') return null;              // a convention, not a body
    i++;
    const insns = [];
    while (i < words.length && words[i].k === STR) {
      // A string token keeps its quotes; the instruction is what is between them.
      insns.push(String(words[i].v).replace(/^L?"|"$/g, ''));
      i++;
      if (words[i]?.v === ',') i++;
    }
    if (!insns.length) return null;
    const section = (kw) => {
      const at = words.findIndex((t, k) => k >= i && t.v === kw);
      if (at < 0) return null;
      const regs = [];
      for (let k = at + 1; k < words.length; k++) {
        const v = String(words[k].v).toLowerCase();
        // Attributes of the section, not registers: `parm nomemory [eax]`, `modify exact [eax]` (Build's PRAGMAS.H).
        if (v === 'exact' || v === 'nomemory' || v === '[' || v === ']') continue;
        if (/^e?(ax|bx|cx|dx|si|di|bp)$/.test(v)) { regs.push(v.length === 2 ? 'e' + v : v); continue; }
        if (['parm', 'value', 'modify'].includes(v)) break;
      }
      return regs;
    };
    return { name, insns, parm: section('parm') ?? [], value: (section('value') ?? [])[0] ?? null };
  }

  /**
   * An aux pragma for a name NOTHING has declared, as Watcom reads it: the pragma is the function.
   * The Build engine's PRAGMAS.H defines 184 routines this way (mulscale, divscale, clearbuf, ...)
   * and Duke Nukem 3D calls them with no prototype in sight.
   *
   * It becomes a C function whose body is the pragma's instructions as a Visual C++ `__asm` block --
   * the same Intel syntax, flat 32-bit -- so src/asm/msvc.js translates it, with its flags, its
   * labels as gotos and its refusals. The arguments are loaded into the `parm` registers first, and
   * the result is EAX when the asm runs off the end, which `value [reg]` moves there.
   *
   *   - STATIC, because the header defines it in every unit that includes it, as Watcom inlines it
   *     into every unit.
   *   - UNPROTOTYPED (old-style parameters), because Watcom checks no argument against a register:
   *     clearbuf's first is a pointer and the routine reads it as EDI.
   */
  #auxFunction(aux, declared) {
    const params = aux.parm.map((_, k) => `_aux${k}`);
    const lines = [
      // A prototype's narrow parameter is widened into its register as the caller's conversion would.
      ...aux.parm.map((r, k) => {
        const t = declared?.params[k]?.type;
        return !t || t.size === 4 || !t.size ? `mov ${r}, ${params[k]}` : `${t.signed ? 'movsx' : 'movzx'} ${r}, ${params[k]}`;
      }),
      ...aux.insns,
      ...(aux.value && aux.value !== 'eax' ? [`mov eax, ${aux.value}`] : []),
    ];
    const src = `static long ${aux.name}(${params.join(', ')})\n` +
      params.map((p) => `long ${p};\n`).join('') +
      `{\n__asm {\n${lines.join('\n')}\n}\n}\n`;
    const { tokens, errors } = tokenize(src, { file: `<#pragma aux ${aux.name}>` });
    if (errors.length) throw new ParseError(`#pragma aux ${aux.name}: ${errors[0]}`, this.peek());
    // The block may reach the machine -- ports, interrupts, the interrupt flag -- as a DOS routine does.
    const machine = (decls) => {
      for (const d of decls) if (d.n === 'func') for (const s of d.body.items) if (s.n === 'asmmsvc') s.machine = true;
      return decls;
    };
    if (!declared) return machine(new Parser(tokens, { ...this.subOpts, scope: this.scope }).parseTranslationUnit().decls);
    /*
     * DECLARED FIRST -- the Apogee Sound System's DPMI.H prototypes DPMI_GetDOSMemory and then gives
     * its pragma; Heretic's DOOMDEF.H does the same for FixedMul. The definition then takes the
     * prototype's own type, parsed under an inner scope so the K&R stand-in never replaces the
     * prototype the rest of the unit calls through. It is WEAK, being in a header every unit
     * includes: the copies are one routine, and a C body the program ships for the name wins.
     */
    const decls = machine(new Parser(tokens, { ...this.subOpts, scope: new T.Scope(this.scope) }).parseTranslationUnit().decls);
    const fn = decls.find((x) => x.n === 'func');
    fn.type = { ...declared, params: declared.params.map((p, k) => ({ ...p, name: params[k] })) };
    fn.storage = null;
    return [{ n: 'vardecl', name: aux.name, type: declared, storage: null, init: null, alias: null, weak: true }, fn];
  }

  /**
   * `asm [volatile|inline|goto] ( template [: outputs [: inputs [: clobbers]]] ) ;`
   *
   * The qualifiers are the reason 39 torture programs failed to PARSE: `asm volatile ("")` puts
   * `volatile` between the keyword and the paren. The operands are captured rather than skipped
   * because an asm with an EMPTY template does nothing at all — it is only a barrier — so one with
   * no outputs is faithfully a no-op that still evaluates its inputs.
   */
  #topLevelAsm() {
    const kw = this.next();
    if (kw.v === 'asm' && !this.isP('(') && !/^_*(volatile|inline|goto|const)_*$/.test(this.peek().v)) {
      return this.#borlandAsm(kw);
    }
    if (kw.v === '__asm' && !this.isP('(') && !/^_*(volatile|inline|goto|const)_*$/.test(this.peek().v)) {
      return this.#msvcAsm(kw);
    }
    while (this.peek().k === ID &&
           /^_*(volatile|inline|goto|const)_*$/.test(this.peek().v)) this.i++;
    this.#skipAttributeLike();
    this.expectP('(');

    const template = [];
    while (this.peek().k === STR) template.push(this.next().v);

    const outputs = [], inputs = [], clobbers = [];
    let section = 0;                                  // 0 outputs, 1 inputs, 2 clobbers
    while (this.eatP(':')) {
      const isClobber = section >= 2;
      const into = section === 0 ? outputs : section === 1 ? inputs : clobbers;
      section++;
      if (this.isP(':') || this.isP(')')) continue;
      for (;;) {
        // A clobber is a bare string with no `( expr )` after it. Testing the section counter AFTER
        // incrementing it made `asm ("" : : : "memory")` look for an operand and fail on the `)`.
        if (isClobber || (this.peek().k === STR && !this.isP('(', 1))) {
          // a clobber list entry: just a string
          into.push({ clobber: this.next().v });
        } else {
          if (this.eatP('[')) { this.expectId(); this.expectP(']'); }
          const constraint = this.peek().k === STR ? this.next().v : '';
          this.expectP('(');
          const expr = this.expression();
          this.expectP(')');
          into.push({ constraint, expr });
        }
        if (this.eatP(',')) continue;
        break;
      }
    }
    this.expectP(')');
    this.eatP(';');
    return { n: 'asm', template, outputs, inputs, clobbers };
  }

  /**
   * Borland's inline assembly: `asm mov es,[WORD PTR mapsegs+4]` -- one instruction running to the
   * end of its SOURCE LINE or to a `;` -- or `asm { ... }` around several. Keen Dreams has 640 of
   * them in 11 of its 20 C files.
   *
   * Kept as TOKENS, one list per instruction, for src/asm/borland.js to translate. An instruction
   * ends at a `;` or at the end of a source line -- inside a block too, which is why each token's
   * line is looked at: `asm { mov ax,1 <newline> mov bx,2 }` is two instructions with nothing
   * between them. `text` is the same thing as one string, for diagnostics.
   *
   * An identifier naming an ENUM constant becomes its value here, because this is the last place its
   * scope exists: the emitter resolves names to storage, and an enum constant has none.
   */
  /**
   * Visual C++'s `__asm { ... }`, or `__asm instruction` to the end of the line (src/asm/msvc.js).
   * Captured as token lines, one per source line. A `;` begins a COMMENT, as in MASM, not a
   * separator: `mov eax, [c0];` is one instruction.
   *
   * Two things are resolved here because this is the last place their scope exists: an enum
   * constant becomes its value, and `Type.field` -- MASM's `[esi]BilinearContext.Src` -- becomes the
   * field's offset, from the same layout `__builtin_offsetof` reads.
   */
  #msvcAsm(kw) {
    const lines = [];
    let lastLine = null, comment = false;
    const recordOf = (name) => {
      const sym = this.scope.lookup(name);
      const t = sym?.kind === 'typedef' ? sym.type : !sym ? this.scope.lookupTag(name) : null;
      return t && T.isRecord(t) ? t : null;
    };
    const take = (toks, at) => {
      const t = toks[at];
      const line = t.loc ? `${t.loc.file}:${t.loc.line}` : null;
      if (line !== lastLine) { comment = false; lines.push([]); lastLine = line; }
      if (comment) return at + 1;
      if (t.k === PUNCT && t.v === ';') { comment = true; return at + 1; }
      if (t.k === ID) {
        const rec = recordOf(t.v);
        if (rec && toks[at + 1]?.k === PUNCT && toks[at + 1].v === '.') {
          const path = [];
          let j = at + 1;
          while (toks[j]?.k === PUNCT && toks[j].v === '.' && toks[j + 1]?.k === ID) { path.push({ field: toks[j + 1].v }); j += 2; }
          let off;
          try { off = constEval({ n: 'offsetof', target: rec, path }); } catch (e) {
            throw new ParseError(`__asm: ${t.v}.${path.map((p) => p.field).join('.')}: ${e.message}`, t);
          }
          lines.at(-1).push({ k: NUM, v: String(off), fieldOf: t.v });
          return j;
        }
        const sym = this.scope.lookup(t.v);
        if (sym?.kind === 'enumconst') { lines.at(-1).push({ k: NUM, v: String(sym.value), enumOf: t.v }); return at + 1; }
      }
      lines.at(-1).push({ k: t.k, v: t.v });
      return at + 1;
    };
    const toks = [];
    if (this.isP('{')) {
      this.i++;
      for (let depth = 1; ;) {
        const t = this.next();
        if (t.k === EOF) throw new ParseError('unterminated __asm { block', kw);
        if (t.k === PUNCT && t.v === '{') depth++;
        if (t.k === PUNCT && t.v === '}' && --depth === 0) break;
        toks.push(t);
      }
    } else {
      // To the end of the keyword's line, or to the next `__asm` on it, or to a closing brace.
      const line = kw.loc?.line, file = kw.loc?.file;
      while (this.peek().k !== EOF) {
        const t = this.peek();
        if (t.loc?.line !== line || t.loc?.file !== file) break;
        if (t.k === PUNCT && t.v === '}') break;
        if (t.k === ID && t.v === '__asm') break;
        this.i++;
        toks.push(t);
      }
    }
    for (let at = 0; at < toks.length;) at = take(toks, at);
    return { n: 'asmmsvc', lines: lines.filter((l) => l.length), loc: kw.loc, ...(this.machineAsm ? { machine: true } : {}) };
  }

  #borlandAsm(kw) {
    const text = [];
    const lines = [[]];
    let lastLine = null;
    const take = (t) => {
      text.push(t.v);
      const line = t.loc ? `${t.loc.file}:${t.loc.line}` : null;
      if (t.k === PUNCT && t.v === ';') { if (lines.at(-1).length) lines.push([]); lastLine = line; return; }
      if (lastLine !== null && line !== null && line !== lastLine && lines.at(-1).length) lines.push([]);
      lastLine = line;
      let tk = { k: t.k, v: t.v };
      if (t.k === ID) {
        const sym = this.scope.lookup(t.v);
        if (sym?.kind === 'enumconst') tk = { k: NUM, v: String(sym.value), enumOf: t.v };
      }
      lines.at(-1).push(tk);
    };
    if (this.isP('{')) {
      this.i++;
      for (let depth = 1; ;) {
        const t = this.next();
        if (t.k === EOF) throw new ParseError('unterminated asm { block', kw);
        if (t.k === PUNCT && t.v === '{') depth++;
        if (t.k === PUNCT && t.v === '}' && --depth === 0) break;
        take(t);
      }
    } else {
      // The statement ends at the end of the LINE the keyword is on, because that is the only
      // terminator Borland requires; `;` and a closing brace on the same line end it too.
      const line = kw.loc?.line, file = kw.loc?.file;
      while (this.peek().k !== EOF) {
        const t = this.peek();
        if (t.loc?.line !== line || t.loc?.file !== file) break;
        if (t.k === PUNCT && t.v === '}') break;
        this.i++;
        if (t.k === PUNCT && t.v === ';') break;
        take(t);
      }
    }
    return { n: 'asmborland', text: text.join(' '), lines: lines.filter((l) => l.length), loc: kw.loc };
  }

  /** A declaration, or a function definition if a `{` follows the first declarator. */
  #declarationOrFunction() {
    const specs = this.#declSpecifiers();
    const out = [];

    if (this.eatP(';')) {
      // A bare `struct S { ... };` or `enum E { ... };` declares only the tag.
      return [{ n: 'tagdecl', type: specs.type }];
    }

    for (;;) {
      this.lastAlias = null;
      this.lastWeak = false;
      const d = this.#declarator(specs.type);
      const datt = this.#skipAttributeLike();
      if (!datt.alias && this.lastAlias) datt.alias = this.lastAlias;
      if (this.lastWeak) datt.weak = true;
      if (datt.mode) d.type = applyMode(this.ty, d.type, datt.mode, this.peek());
      if (datt.aligned) d.type = T.withAlign(d.type, datt.aligned);

      // K&R parameter declarations sit between the declarator and the body.
      const isKR = d.type.k === 'func' && d.type.oldStyle && !this.isP('{') && !this.isP(',')
        && !this.isP(';') && !this.isP('=');
      if (isKR || (d.type.k === 'func' && this.isP('{'))) {
        const fn = this.#functionBody(specs, d, isKR);
        out.push(fn);
        return out;
      }

      if (specs.storage === 'typedef' && hasVla(d.type)) {
        /*
         * `typedef int c[i+2];` -- a variably-modified typedef. Its sizeof is a RUN-TIME value, and
         * the constant folder answers with whatever the extent folded to, which is a wrong number
         * rather than a refusal (20040411-1.c, 20040423-1.c).
         */
        throw new ParseError('a variably-modified typedef', this.peek());
      }
      if (specs.storage === 'typedef') {
        this.scope.declare(d.name, { kind: 'typedef', type: d.type });
        out.push({ n: 'typedef', name: d.name, type: d.type });
      } else {
        let init = null;
        /*
         * The name is in scope from the end of its declarator, so its own initialiser sees it (C11
         * 6.2.1p7): `filt_t *f = calloc(2, sizeof(*f));` is the everyday case. Declared only after
         * the initialiser, `*f` there had no type: refused as "sizeof an expression of unknown
         * type" in a constant, and in a call compiled to something that lost f[1] of Rosetta Code's
         * Ludic numbers (1 0 3 4 5 ... instead of 1 2 3 5 7 ...). Re-declared below with the type
         * the initialiser completes (`int a[] = {...}`).
         */
        if (this.isP('=')) this.scope.declare(d.name, { kind: d.type.k === 'func' ? 'func' : 'var', type: d.type });
        if (this.eatP('=')) init = this.#initializer(d.type);
        // `int a[] = {…};` completes the array from its initialiser. Two traps: a designated
        // initialiser can reach past the item count (`{5, [2]=2, 3}` has 3 items and 4 elements),
        // and a string literal sizes the array by its bytes plus the NUL.
        let type = d.type;
        if (type.k === 'array' && type.n === null && init) {
          // `char c[] = {"long"}` is sized by its string, as `char c[] = "long"` is (C11 6.7.9p14).
          const braced = init.n === 'initlist' && init.items.length === 1 && !init.items[0].designators
            && init.items[0].value?.expr?.n === 'str' && type.of.k === 'scalar' && (type.of.size === 1 || type.of.size === 4);
          if (braced) init = init.items[0].value;
          if (init.n === 'initlist') type = T.array(type.of, initListExtent(init, type.of));
          else if (init.expr?.n === 'str') {
            // Sized in ELEMENTS, so a wide literal in a wchar_t[] gets the same count as its
            // characters rather than four times as many.
            let len = 0;
            for (const part of init.expr.parts) len += stringLiteralLength(part.v);
            type = T.array(type.of, len + 1);
          }
        }
        // ...and `T a[];` with no initialiser, from an earlier declaration of `a` in this scope that
        // gave the length: C's composite type. The later order is completeArray's, in compile.js.
        const prior = type.k === 'array' && type.n === null && !init ? this.scope.ordinary.get(d.name) : null;
        if (prior?.kind === 'var' && prior.type.k === 'array' && prior.type.n !== null) type = T.array(type.of, prior.type.n);
        this.scope.declare(d.name, { kind: type.k === 'func' ? 'func' : 'var', type });
        out.push({ n: 'vardecl', name: d.name, type, storage: specs.storage, init, alias: datt.alias, ...(datt.weak ? { weak: true } : {}),
          ...(d.far ? { far: true } : {}) });
      }
      if (this.eatP(',')) continue;
      this.expectP(';');
      return out;
    }
  }

  #functionBody(specs, d, isKR) {
    // K&R: `int f(a, b) int a; char b; { ... }` — the parameter types follow the declarator.
    if (isKR) {
      const byName = new Map();
      while (!this.isP('{') && !this.done) {
        const s = this.#declSpecifiers();
        for (;;) {
          const p = this.#declarator(s.type);
          // Decayed as a prototype's parameter is: Tcl 8.4 is K&R throughout, `Tcl_Obj *CONST objv[];`.
          byName.set(p.name, this.ty.decay(p.type));
          if (this.eatP(',')) continue;
          this.expectP(';');
          break;
        }
      }
      d.type = T.func(d.type.ret,
        d.type.params.map(p => ({ name: p.name, type: byName.get(p.name) ?? this.ty.INT })),
        { variadic: false, oldStyle: true });
    }

    this.scope.declare(d.name, { kind: 'func', type: d.type });
    const inner = new T.Scope(this.scope);
    for (const p of d.type.params) if (p.name) inner.declare(p.name, { kind: 'var', type: p.type });
    const saved = this.scope;
    this.scope = inner;
    let body;
    try { body = this.#compound(); } finally { this.scope = saved; }
    return { n: 'func', name: d.name, type: d.type, storage: specs.storage, body };
  }

  // ---------------------------------------------------------------- declaration specifiers

  /**
   * Collect specifiers in any order — `unsigned long int`, `long unsigned`, `static const int` are
   * all legal and mean the same thing. Counting rather than pattern-matching is what makes that work.
   */
  #declSpecifiers({ allowNone = false } = {}) {
    let storage = null, type = null, sawTypeSpec = false;
    let signed = 0, unsigned = 0, longs = 0, shorts = 0;
    let base = null;                                  // 'int' | 'char' | 'double' | 'float' | 'void' | '_Bool'
    const cv = {};
    let inlineFn = false;
    let alignAttr = 0;
    let isComplex = false;
    let modeAttr = null;

    for (;;) {
      const t = this.peek();
      if (t.k !== ID) break;
      const v = t.v;

      if (STORAGE.has(v)) { this.i++; storage = v === 'typedef' ? 'typedef' : v; continue; }
      // `_Atomic(T)` names the type T, atomic; bare `_Atomic` is the qualifier, in QUALS.
      if (v === '_Atomic' && this.isP('(', 1)) { type = this.#typeofSpecifier(); sawTypeSpec = true; continue; }
      if (QUALS.has(v)) { this.i++; cv[v.replace(/^__|__$/g, '')] = true; continue; }
      /*
       * Borland's BARE `interrupt`: `static void interrupt INL_KeyService(void)`. Watcom's spellings
       * are in QUALS above and reduce to this same name once the underscores come off, so the two
       * end up identical -- what differs is that this one is also an ordinary identifier. Taken as a
       * qualifier only where nothing else can be meant: a type specifier already seen, and a
       * declarator following. `int interrupt;` and `void interrupt(void);` still declare something
       * called interrupt.
       *
       * A parenthesised declarator follows too: `static void interrupt (*OldKeyVect)(void);` is a
       * pointer to an interrupt function (id_in.c:145). A parameter list cannot open with `*` or
       * with `far *`, so `interrupt (*` and `interrupt (far *` are the qualifier; read as a function
       * named interrupt, the pointer silently never got declared.
       */
      const parenDecl = this.isP('(', 1) && (this.isP('*', 2)
        || (this.peek(2).k === ID && FAR_NEAR.has(this.peek(2).v) && this.isP('*', 3)));
      if (v === 'interrupt' && sawTypeSpec && (this.peek(1).k === ID || this.isP('*', 1) || parenDecl)) {
        this.i++; cv.interrupt = true; continue;
      }
      /*
       * And with no type at all, the int left implicit: `interrupt stereohandler1()` (Ken Silverman's
       * ENGINE.C). An identifier then `(` after it can only be a function declarator, since a
       * declaration named interrupt would need an operator or a `;` there instead.
       */
      if (v === 'interrupt' && !sawTypeSpec && this.peek(1).k === ID && this.isP('(', 2)) {
        this.i++; cv.interrupt = true; continue;
      }
      if (this.#funcspec(v)) { this.i++; inlineFn = true; continue; }
      if (v === '__extension__') { this.i++; continue; }
      /*
       * GCC's thread-local storage class. PRISM's target has exactly one thread, and the meaning of
       * `__thread` on a single-threaded program is "an ordinary static object" -- so accepting and
       * ignoring it is the correct translation here, not a workaround. PuTTY's shinydialogbox.c
       * declares its one piece of dialogue state this way.
       */
      if (v === '__thread' || v === '_Thread_local') { this.i++; continue; }
      /*
       * C11's `_Alignas(type)` and `_Alignas(constant)`: the alignment of that type, or that number, as
       * __attribute__((aligned)) gives one -- several take the greatest. CPython's _Py_ALIGNED_DEF writes
       * `_Alignas(N) _Alignas(T) T` when __STDC_VERSION__ says C11 (compile.std).
       */
      if (v === '_Alignas' && this.isP('(', 1)) {
        this.i++;
        let n;
        if (this.#isTypeNameAhead()) { this.i++; n = this.#typeName().align ?? 1; }
        else { this.i++; n = Number(this.#constExpr()); }
        this.expectP(')');
        alignAttr = Math.max(alignAttr, n);
        continue;
      }
      if (v === '__attribute__' || v === '__attribute') { const a = this.#skipAttributeLike(); if (a.aligned) alignAttr = Math.max(alignAttr, a.aligned); if (a.mode) modeAttr = a.mode; continue; }

      if (v === 'signed' || v === '__signed' || v === '__signed__') { this.i++; signed++; sawTypeSpec = true; continue; }
      if (v === 'unsigned') { this.i++; unsigned++; sawTypeSpec = true; continue; }
      if (v === 'long') { this.i++; longs++; sawTypeSpec = true; continue; }
      if (v === 'short') { this.i++; shorts++; sawTypeSpec = true; continue; }
      // `_Complex` is a specifier that MODIFIES the arithmetic type beside it, in any order:
      // `float _Complex`, `_Complex double`, and bare `_Complex` (which gcc reads as double).
      if (isComplexSpelling(v)) { this.i++; isComplex = true; sawTypeSpec = true; continue; }
      if (v === 'int' || v === 'char' || v === 'double' || v === 'float' || v === 'void' || v === '_Bool') {
        this.i++; base = v; sawTypeSpec = true; continue;
      }
      if (v === 'struct' || v === 'union') { type = this.#recordSpecifier(v); sawTypeSpec = true; continue; }
      if (v === 'enum') { type = this.#enumSpecifier(); sawTypeSpec = true; continue; }
      if (v === 'typeof' || v === '__typeof__') { type = this.#typeofSpecifier(); sawTypeSpec = true; continue; }

      // A typedef name is a type specifier only if no other type specifier has been seen —
      // otherwise `typedef int T; ... unsigned T;` would misparse, and more importantly
      // `T x;` vs `int T;` are told apart by exactly this test.
      if (!sawTypeSpec && this.scope.isTypedef(v)) {
        this.i++;
        type = this.scope.lookup(v).type;
        sawTypeSpec = true;
        continue;
      }
      break;
    }

    if (!type) {
      // `_Complex` alone is a complex double; `_Complex short` names its type.
      const alone = isComplex && !signed && !unsigned && !longs && !shorts;
      type = this.#buildArithmetic({ base: base ?? (alone ? 'double' : base), signed, unsigned, longs, shorts },
        sawTypeSpec, allowNone);
    }
    if (modeAttr) type = applyMode(type ?? this.ty.INT, modeAttr, this.peek());
    if (isComplex) {
      if (!type || !T.isArith(type)) throw new ParseError('_Complex needs an arithmetic type', this.peek());
      type = T.complex(type);
    }
    if (alignAttr) type = T.withAlign(type, alignAttr);
    if (cv.volatile && T.isRecord(type)) this.volatileRecord = true;
    this.recordCv = T.isRecord(type) && (cv.const || cv.volatile) ? { type, cv } : null;
    return { storage, type: T.qualify(type, Object.keys(cv).length ? cv : null), inline: inlineFn, sawTypeSpec };
  }

  #buildArithmetic({ base, signed, unsigned, longs, shorts }, sawTypeSpec, allowNone) {
    if (!sawTypeSpec) {
      // Implicit int — legal C89 (`static x;`, `f() { }`), and real DOS-era code uses it.
      if (allowNone) return null;
      return this.ty.INT;
    }
    if (base === 'void') return T.VOID;
    if (base === '_Bool') return this.ty.scalar('_Bool');
    if (base === 'float') return this.ty.scalar('float');
    if (base === 'double') return this.ty.scalar(longs ? 'long double' : 'double');
    if (base === 'char') return this.ty.scalar(unsigned ? 'unsigned char' : signed ? 'signed char' : 'char');
    if (shorts) return this.ty.scalar(unsigned ? 'unsigned short' : 'short');
    if (longs >= 2) return this.ty.scalar(unsigned ? 'unsigned long long' : 'long long');
    if (longs === 1) return this.ty.scalar(unsigned ? 'unsigned long' : 'long');
    return this.ty.scalar(unsigned ? 'unsigned int' : 'int');
  }

  #typeofSpecifier() {
    this.next();
    this.expectP('(');
    if (this.#looksLikeTypeName()) {
      const t = this.#typeName();
      this.expectP(')');
      return t;
    }
    const e = this.expression();
    this.expectP(')');
    return e.type ?? this.ty.INT;
  }

  #recordSpecifier(kind) {
    this.next();
    this.#skipAttributeLike();
    let tag = null;
    if (this.peek().k === ID && !this.#kw(this.peek().v)) tag = this.expectId();

    if (!this.isP('{')) {
      // A reference. An existing tag anywhere up the chain wins; otherwise it is incomplete.
      if (!tag) throw new ParseError(`${kind} with neither tag nor body`, this.peek());
      const found = this.scope.lookupTag(tag);
      if (found) return found;
      return this.scope.declareTag(tag, T.incompleteRecord(kind, tag));
    }

    // A definition. Declare the (incomplete) tag FIRST so a member can point at it:
    //   struct node { struct node *next; };
    //
    // And if the tag is ALREADY present in this scope as an incomplete record, complete THAT object
    // instead of making a new one. Making a new one is how `struct MachineDriver` stayed incomplete
    // in MAME: driver.h includes machine.h, machine.h declares `struct MachineDriver *drv` — taking
    // a reference to the placeholder — and driver.h then defines the body further down. Replacing
    // the tag left every earlier reference pointing at an object that was never filled in. Any pair
    // of mutually-referential headers hits this.
    const existing = tag ? this.scope.localTag(tag) : null;
    const placeholder = (existing && existing.k === kind && !existing.complete)
      ? existing
      : T.incompleteRecord(kind, tag);
    if (tag) this.scope.declareTag(tag, placeholder);

    this.expectP('{');
    const members = [];
    while (!this.isP('}') && !this.done) {
      if (this.eatP(';')) continue;
      if (this.isKw('_Static_assert')) { this.#staticAssert(); continue; }
      const s = this.#declSpecifiers();
      // `struct { struct S; };` — an anonymous member (GNU) or just a tag declaration.
      if (this.eatP(';')) {
        if (T.isRecord(s.type) && !s.type.tag) members.push({ name: null, type: s.type, anon: true });
        continue;
      }
      for (;;) {
        let name = null, mtype = s.type, bits;
        if (this.isP(':')) {
          this.i++;
          bits = Number(this.#constExpr());
        } else {
          const d = this.#declarator(s.type);
          name = d.name; mtype = d.type;
          /*
           * A VARIABLY-MODIFIED member -- `struct { char x[size]; }` -- makes the whole struct's
           * size a run-time value, and every sizeof, every assignment and every va_arg of it with
           * it. Refused, loudly: accepting the declarator and laying the struct out with a null
           * extent produced five plausible WRONG ANSWERS in gcc's suite where there had been five
           * refusals, which is the wrong direction to move.
           */
          if (hasVla(mtype)) {
            throw new ParseError('a variably-modified type as a struct member', this.peek());
          }
          if (this.eatP(':')) bits = Number(this.#constExpr());
        }
        const matt = this.#skipAttributeLike();
        if (matt.mode) mtype = applyMode(this.ty, mtype, matt.mode, this.peek());
        // Order matters and is observable: `packed` drops the member's alignment to 1, and a
        // following `aligned(N)` raises it to N. Applying only `aligned` put
        // `double d __attribute__((aligned(2),packed))` at offset 4 instead of 2.
        if (matt.packed) mtype = T.withExactAlign(mtype, 1);
        if (matt.aligned) mtype = T.withExactAlign(mtype, matt.aligned);
        members.push(bits === undefined ? { name, type: mtype } : { name, type: mtype, bits });
        if (this.eatP(',')) continue;
        this.expectP(';');
        break;
      }
    }
    this.expectP('}');
    const tail = this.#skipAttributeLike();

    // `#pragma pack(n)` in force clamps every member to n; pack(1) is then exactly __packed__.
    let built = T.record(kind, tag, members,
      { packed: tail.packed, maxAlign: this.pack ?? null });
    if (tail.aligned) built = T.withAlign(built, tail.aligned);
    if (tag) {
      // Mutate the placeholder in place: anything that already captured it (a self-referential
      // member) must see the completed type, and re-declaring the tag would not reach those.
      Object.assign(placeholder, built);
      return placeholder;
    }
    return built;
  }

  #enumSpecifier() {
    this.next();
    this.#skipAttributeLike();
    let tag = null;
    if (this.peek().k === ID && !this.#kw(this.peek().v)) tag = this.expectId();
    if (!this.isP('{')) {
      if (!tag) throw new ParseError('enum with neither tag nor body', this.peek());
      const found = this.scope.lookupTag(tag);
      if (found) return found;
      return this.scope.declareTag(tag, this.ty.enumType(tag, []));
    }
    this.expectP('{');
    const consts = [];
    let nextVal = 0n;
    while (!this.isP('}') && !this.done) {
      const name = this.expectId();
      this.#skipAttributeLike();
      if (this.eatP('=')) nextVal = this.#constExpr();
      consts.push({ name, value: nextVal });
      // An enum constant is an ordinary identifier, visible immediately — the next initializer
      // may refer to it (`enum { A = 1, B = A + 1 }`).
      this.scope.declare(name, { kind: 'enumconst', type: this.ty.INT, value: nextVal });
      nextVal = nextVal + 1n;
      if (!this.eatP(',')) break;
    }
    this.expectP('}');
    this.#skipAttributeLike();
    const t = this.ty.enumType(tag, consts);
    if (tag) this.scope.declareTag(tag, t);
    return t;
  }

  /** `__attribute__((...))` and `__asm__("...")` in a declaration; returns what we care about. */
  #skipAttributeLike() {
    const found = { packed: false, aligned: null, alias: null, mode: null, weak: false };
    for (;;) {
      if (this.isKw('__attribute__') || this.isKw('__attribute')) {
        this.i++;
        this.expectP('('); this.expectP('(');
        let depth = 2;
        const inner = [];
        while (depth > 0 && !this.done) {
          if (this.isP('(')) depth++;
          else if (this.isP(')')) { depth--; if (!depth) { this.i++; break; } }
          inner.push(this.next());
        }
        for (let k = 0; k < inner.length; k++) {
          const t = inner[k];
          if (t.k === ID && /^_*packed_*$/.test(t.v)) { found.packed = true; continue; }
          // A WEAK definition gives way to another of the same name: the linker keeps one (compile.js).
          if (t.k === ID && /^_*weak_*$/.test(t.v)) { found.weak = true; continue; }
          // Most attributes are safe to ignore (noinline, unused, format…). These are NOT: they
          // change the TYPE, so ignoring them produces a wrong program instead of a refusal —
          // gcc's simd-*.c miscompiled silently until this list existed.
          /*
           * `__attribute__((mode(SI)))` names a machine MODE, which selects the width: the type it
           * is written on contributes only its signedness. `typedef unsigned int u8
           * __attribute__((mode(QI)))` is an unsigned 8-bit integer, not an int.
           */
          if (t.k === ID && /^_*mode_*$/.test(t.v) && inner[k + 1]?.v === '(' && inner[k + 2]?.k === ID) {
            found.mode = inner[k + 2].v.replace(/^__|__$/g, '');
            k += 3;
            continue;
          }
          if (t.k === ID && /^_*(vector_size|transparent_union|vector)_*$/.test(t.v)) {
            throw new ParseError(`__attribute__((${t.v})) changes the type and is not supported`, t);
          }
          /*
           * `__attribute__((alias("a")))` makes this name a SECOND name for an existing object --
           * one address, two spellings. It is a linker fact, so only the name is kept here.
           */
          if (t.k === ID && /^_*alias_*$/.test(t.v) && inner[k + 1]?.v === '(' && inner[k + 2]?.k === STR) {
            found.alias = String.fromCharCode(...literalUnits(inner[k + 2].v));
            k += 3;
            continue;
          }
          if (t.k === ID && /^_*aligned_*$/.test(t.v)) {
            // `aligned` with no argument means "the target's maximum"; with one it is a constant
            // EXPRESSION, and the torture suite writes `aligned(alignment)` behind a macro.
            if (inner[k + 1]?.k === PUNCT && inner[k + 1].v === '(') {
              let depth = 1, j = k + 2;
              const arg = [];
              while (j < inner.length && depth > 0) {
                if (inner[j].k === PUNCT && inner[j].v === '(') depth++;
                else if (inner[j].k === PUNCT && inner[j].v === ')') { depth--; if (!depth) break; }
                arg.push(inner[j]); j++;
              }
              try {
                const sub = new Parser([...arg, tok(EOF, '')], { scope: this.scope });
                found.aligned = Number(sub.constExpr());
              } catch { /* an alignment we cannot fold is better ignored than guessed */ }
              k = j;
            } else {
              found.aligned = 16;
            }
            continue;
          }
        }
        continue;
      }
      if ((this.isKw('__asm__') || this.isKw('__asm') || this.isKw('asm')) && this.isP('(', 1)) {
        this.i++;
        let depth = 0;
        do {
          if (this.isP('(')) depth++;
          else if (this.isP(')')) depth--;
          this.i++;
        } while (depth > 0 && !this.done);
        continue;
      }
      return found;
    }
  }

  // ---------------------------------------------------------------- declarators

  /** Parse a declarator, wrapping `base` as the suffixes unwind. Abstract declarators allowed. */
  #declarator(base, { abstract = false } = {}) {
    // Borland takes a pragma between two declarators of one list: WL_MENU.C ends `MainMenu[]={...},`
    // ... `SndMenu[]={...},` and has `#pragma warn +sus` before the next one, `far NewEmenu[]=`.
    while (this.isP('#') && this.peek().bol && this.peek(1)?.v === 'pragma') this.#pragma();
    /*
     * Watcom puts its memory-model and convention keywords BEFORE the star, inside the declarator:
     *
     *     void (__interrupt __far *oldkeyboardisr)();      // Heretic, I_IBM.C:1282
     *
     * Standard C has no place for a qualifier there -- `const` after the star qualifies the pointer,
     * and nothing goes in front of it. Skipped rather than modelled, for the reason the keyword list
     * gives: in the flat model these games target, they describe nothing.
     */
    let segModel = null;
    /*
     * `far` and `near` before a star. Skipped under i386, where they describe nothing -- that is still
     * true, and Heretic and Hexen compile unchanged. Under a 16-bit model they ARE the pointer's size:
     * `char far *` is four bytes and `char near *` two whatever the default, and ignoring them would
     * lay out every struct holding one wrongly. Keen Dreams writes `far` 214 times.
     */
    const sized = this.ty.model !== 'i386';
    let ptrQual = null;
    /*
     * `far` before a NAME rather than a star is about the object, not a pointer: `mmblocktype far
     * mmblocks[MAXBLOCKS]` puts the array in a far data segment, outside DGROUP, and every access to it
     * goes through a far address. Under a 16-bit model that is where it has to be PLACED -- Keen
     * Dreams' twelve far objects are its biggest buffers, and inside DGROUP they overflow it.
     */
    let objFar = false;
    while (this.peek().k === ID) {
      const v = this.peek().v;
      if (SEG_MODEL.has(v) && this.isP('*', 1)) { segModel = SEG_MODEL.get(v); this.i++; continue; }
      if (sized && this.isP('*', 1) && FAR_NEAR.has(v)) { ptrQual = FAR_NEAR.get(v); this.i++; continue; }
      if (sized && FAR_NEAR.get(v) === 'far' && this.peek(1).k === ID) { objFar = true; this.i++; continue; }
      if (WATCOM_QUALS.has(v) || this.#bareModelKeyword() || this.#bareInterruptPtr(0)) { this.i++; continue; }
      break;
    }

    // Pointers bind tightest to the left, so they wrap the base first.
    while (this.isP('*')) {
      this.i++;
      const cv = {};
      while (this.peek().k === ID && QUALS.has(this.peek().v)) {
        cv[this.next().v.replace(/^__|__$/g, '')] = true;
      }
      this.#skipAttributeLike();
      let p = segModel ? this.ty.segPtr(base, segModel) : this.ty.ptr(base, ptrQual ?? undefined);
      // `const struct s *`: a record does not carry its qualifiers (types.js qualify), so its pointer does, for _Generic.
      if (this.recordCv?.type === base) p = { ...p, toCv: this.recordCv.cv };
      this.recordCv = null;
      segModel = null;                 // the keyword qualified the star it stood before, no other
      ptrQual = null;
      base = T.qualify(p, Object.keys(cv).length ? cv : null);
      // The keyword before the next star, `char far * far *`, or before the object's name, `char far * far table[]`.
      if (sized && this.peek().k === ID && FAR_NEAR.has(this.peek().v)) {
        if (this.isP('*', 1)) ptrQual = FAR_NEAR.get(this.next().v);
        else if (this.peek(1).k === ID) objFar ||= FAR_NEAR.get(this.next().v) === 'far';
      }
    }

    // `int (*fp)(void)` — a parenthesized declarator is parsed against a placeholder and the real
    // base is threaded in afterwards, which is what makes inside-out reading work.
    if (this.isP('(') && !this.#parenIsParamList()) {
      this.i++;
      this.#skipAttributeLike();                          // `(__attribute__((fastcall)) *fp)(int)`
      const hole = { k: 'hole' };
      const innerD = this.#declarator(hole, { abstract });
      this.expectP(')');
      const outer = this.#declaratorSuffix(base);
      substHole(this.ty, innerD.type, hole, outer);
      return { name: innerD.name, type: innerD.type === hole ? outer : innerD.type, far: objFar || innerD.far };
    }

    let name = null;
    if (!abstract || (this.peek().k === ID && !this.#kw(this.peek().v))) {
      if (this.peek().k === ID && !this.#kw(this.peek().v)) name = this.expectId();
      else if (!abstract) throw new ParseError(`expected a declarator, found '${this.peek().v}'`, this.peek());
    }
    return { name, type: this.#declaratorSuffix(base), far: objFar };
  }

  /** `[...]` and `(...)` suffixes. Applied left to right but wrap outside-in. */
  #declaratorSuffix(base) {
    const suffixes = [];
    for (;;) {
      if (this.isP('[')) {
        this.i++;
        // GNU/C99 allow qualifiers and `static` inside an array parameter's brackets.
        while (this.peek().k === ID && (QUALS.has(this.peek().v) || this.peek().v === 'static')) this.i++;
        /*
         * A VARIABLE-LENGTH ARRAY is an array whose extent is an expression: `double x[n]`. The
         * constant folder is asked first because almost every array is constant and the constant is
         * what the type system wants; only when it refuses is the same text re-read as an ordinary
         * expression, which is why the cursor is saved rather than the folder made lenient.
         */
        let n = null, vla = null;
        if (!this.isP(']')) {
          const save = this.i;
          try { n = Number(this.#constExpr()); }
          catch {
            this.i = save;
            const at = this.peek();
            vla = this.assignment();
            /*
             * "Not a constant" is not the same as "a variable extent". `char path[MAXDIR]` with
             * MAXDIR defined nowhere fell through to here, became a variable-length array of an
             * unknown name, and -- having an initialiser -- quietly took the initialiser's size:
             * one byte, where the program believed in 256. MAME's m68kmake overran it into the
             * next buffer. gcc says "undeclared" and stops; so does this.
             */
            const unknown = undeclaredIn(vla);
            if (unknown) throw new ParseError(`'${unknown}' undeclared, in the size of an array`, at);
          }
        }
        this.expectP(']');
        suffixes.push({ kind: 'array', n, vla });
        continue;
      }
      if (this.isP('(')) {
        this.i++;
        suffixes.push(this.#paramList());
        this.expectP(')');
        // An attribute right after the parameter list belongs to the DECLARATION, and `alias` is
        // the one that must survive: `int f(int) __attribute__((alias("g")));` puts it here, where
        // it was being skipped along with the noinlines and the unuseds.
        const post = this.#skipAttributeLike();
        if (post.alias) this.lastAlias = post.alias;
        if (post.weak) this.lastWeak = true;
        continue;
      }
      break;
    }
    // Wrap from the innermost suffix outward: `int a[2][3]` is array-2 of array-3 of int.
    let t = base;
    for (let k = suffixes.length - 1; k >= 0; k--) {
      const s = suffixes[k];
      if (s.kind === 'array') {
        // As gcc: an array of a struct not yet defined has no element size, and taking it as 0 put
        // every row of `struct Area (*p)[11]` at one address.
        if (t.complete === false) throw new ParseError(`array type has incomplete element type '${t.k} ${t.tag}'`, this.peek());
        t = T.array(t, s.n);
        if (s.vla) t = { ...t, vla: s.vla };
      } else {
        t = T.func(t, s.params, { variadic: s.variadic, oldStyle: s.oldStyle });
      }
    }
    return t;
  }

  #paramList() {
    if (this.isP(')')) return { kind: 'func', params: [], variadic: false, oldStyle: true };
    if (this.isKw('void') && this.isP(')', 1)) { this.i++; return { kind: 'func', params: [], variadic: false, oldStyle: false }; }

    // An identifier list with no types is a K&R declarator: `int f(a, b)`.
    if (this.peek().k === ID && !this.#kw(this.peek().v) && !this.scope.isTypedef(this.peek().v)
        && (this.isP(',', 1) || this.isP(')', 1))) {
      const params = [];
      for (;;) {
        params.push({ name: this.expectId(), type: this.ty.INT });
        if (this.eatP(',')) continue;
        break;
      }
      return { kind: 'func', params, variadic: false, oldStyle: true };
    }

    const params = [];
    let variadic = false;
    for (;;) {
      if (this.isP('...')) { this.i++; variadic = true; break; }
      const s = this.#declSpecifiers();
      const d = this.#declarator(s.type, { abstract: true });
      /*
       * A VLA PARAMETER decays to a pointer, so its type carries nothing -- but its extent is still
       * an expression that gcc evaluates: `void foo(int a, int b[a++])` leaves a at 2. Dropping it
       * silently turned pr77767.c from a refusal into a wrong answer, so it is refused until the
       * evaluation is real.
       */
      if (hasVla(d.type)) {
        throw new ParseError('a variable-length array parameter', this.peek());
      }
      /*
       * `int main(int argc __attribute__((unused)), char **argv __attribute__((unused)))`. An
       * attribute may follow a PARAMETER's declarator as well as a declaration's, and nothing here
       * looked for one -- so a perfectly ordinary main() stopped the parse at the attribute.
       */
      while (this.isKw('__attribute__') || this.isKw('__attribute')) this.#skipAttributeLike();
      // A parameter of array or function type decays immediately, and that is observable through
      // sizeof inside the function body.
      params.push({ name: d.name, type: this.ty.decay(d.type) });
      if (this.eatP(',')) continue;
      break;
    }
    return { kind: 'func', params, variadic, oldStyle: false };
  }

  /** Does the `(` at the cursor open a parameter list rather than a nested declarator? */
  /*
   * Bare `far` / `near`, which Watcom also accepts and Heretic writes once: `int (far *function)();`
   *
   * NOT added to the keyword list, and the restraint is the point: `far` and `near` are perfectly
   * ordinary identifiers, and making them keywords everywhere would break any program with a
   * variable of that name -- for a construct that appears once in 47,000 lines. Recognised only
   * where nothing else can be meant: inside a declarator, immediately before a star.
   */
  #bareModelKeyword() {
    if (!BARE_MODEL.has(this.peek().v)) return false;
    if (this.isP('*', 1)) return true;                       // `int (far *function)();`
    /*
     * `void _loadds far mouse_handler(...)` -- OpenDUNE's DOS mouse callback. Same restraint: a
     * declarator is being parsed, so a bare `far` followed by a plain identifier can only be the
     * memory model. An identifier that IS a typedef is left alone, because `far x;` would then be a
     * declaration of x with type far.
     */
    const next = this.peek(1);
    return next.k === ID && !this.#kw(next.v) && !this.scope.isTypedef(next.v);
  }

  /*
   * Watcom's bare `interrupt` inside a declarator, before the pointer it describes: AudioLib's PAS16.C
   * declares `static void ( interrupt far *PAS_OldInt )( void );`. Only before `*` or `far *`, where
   * an identifier named interrupt could not stand.
   */
  #bareInterruptPtr(at) {
    if (this.peek(at).k !== ID || this.peek(at).v !== 'interrupt') return false;
    return this.isP('*', at + 1) || (this.peek(at + 1).k === ID && FAR_NEAR.has(this.peek(at + 1).v) && this.isP('*', at + 2));
  }

  /** Where the tokens go on after any `__attribute__((...))` at `at`, counted from the current one. */
  #pastAttributes(at) {
    while (this.peek(at).k === ID && /^__attribute(__)?$/.test(this.peek(at).v) && this.isP('(', at + 1)) {
      let depth = 0;
      at++;
      do { if (this.isP('(', at)) depth++; else if (this.isP(')', at)) depth--; at++; } while (depth > 0 && this.peek(at).k !== EOF);
    }
    return at;
  }

  #parenIsParamList() {
    if (this.isP(')', 1)) return true;                       // `f()`
    if (this.isP('...', 1)) return true;
    // Attributes decide nothing themselves: `(__attribute__((fastcall)) *fp)` is a declarator (PHP's
    // ZEND_FASTCALL), `(__attribute__((unused)) int n)` a parameter list.
    const at = this.#pastAttributes(1), t = this.peek(at);
    if (t.k !== ID) return false;
    /*
     * A Watcom convention keyword after '(' does NOT start a parameter list -- it decorates the
     * declarator inside it, as in `void (__interrupt __far *isr)()`. Without this the paren was read
     * as a parameter list because these are keywords now, and the declaration failed to parse at the
     * '(' rather than at anything meaningful.
     */
    if (WATCOM_QUALS.has(t.v)) return false;
    if (BARE_MODEL.has(t.v) && this.isP('*', at + 1)) return false;   // `(far *fp)()`
    if (this.#bareInterruptPtr(at)) return false;                   // `( interrupt far *PAS_OldInt )( void )`
    if (this.#kw(t.v)) return true;                      // a type specifier starts a param list
    return this.scope.isTypedef(t.v);
  }

  /** A type-name: specifiers plus an abstract declarator. Used by casts, sizeof, offsetof. */
  #typeName() {
    const s = this.#declSpecifiers();
    const d = this.#declarator(s.type, { abstract: true });
    return d.type;
  }

  #looksLikeTypeName() {
    const t = this.peek();
    if (t.k !== ID) return false;
    if (STORAGE.has(t.v) || QUALS.has(t.v) || this.#funcspec(t.v) || t.v === '_Alignas') return true;
    if (TYPE_STARTERS.includes(t.v) || isComplexSpelling(t.v)) return true;
    return this.scope.isTypedef(t.v);
  }

  // ---------------------------------------------------------------- initializers

  #initializer(type) {
    if (!this.isP('{')) return { n: 'init', expr: this.assignment() };
    this.i++;
    const items = [];
    while (!this.isP('}') && !this.done) {
      /*
       * The pre-C99 GNU spelling: `{ b: 0, a: 0 }` instead of `{ .b = 0, .a = 0 }`. gcc still
       * accepts it and its own compndlit-1.c and struct-ini-4.c are written that way. Recognised by
       * lookahead so an ordinary identifier expression is untouched: only `name :` at the start of
       * an initialiser item can be one, and a `?:` cannot appear there without parentheses.
       */
      let designators = null;
      if (this.peek().k === ID && this.isP(':', 1) && !this.scope.isTypedef(this.peek().v)) {
        designators = [{ field: this.next().v }];
        this.expectP(':');
        items.push({ designators, value: this.#initializer(type) });
        if (this.eatP(',')) continue;
        break;
      }
      // C99 designated initializers, plus the obsolete GNU `field:` form.
      while (this.isP('.') || this.isP('[')) {
        designators ??= [];
        if (this.eatP('.')) designators.push({ field: this.expectId() });
        else {
          this.expectP('[');
          const lo = Number(this.#constExpr());
          // A GNU array RANGE designator: `[1 ... 5] = 9` fills every element between.
          const hi = this.eatP('...') ? Number(this.#constExpr()) : null;
          designators.push(hi === null ? { index: lo } : { index: lo, indexHi: hi });
          this.expectP(']');
        }
      }
      if (designators) this.expectP('=');
      items.push({ designators, value: this.#initializer(type) });
      if (!this.eatP(',')) break;
    }
    this.expectP('}');
    return { n: 'initlist', items };
  }

  // ---------------------------------------------------------------- statements

  #compound() {
    this.expectP('{');
    const saved = this.scope;
    this.scope = new T.Scope(saved);
    const items = [];
    try {
      while (!this.isP('}') && !this.done) {
        if (this.eatKw('__label__')) { while (!this.eatP(';') && !this.done) this.i++; continue; }
        /*
         * A pragma inside a body. It reaches the parser because the preprocessor passes pragmas
         * through, and until now only file scope knew to skip one -- so OpenDUNE's DOS mouse
         * callback, which opens with `#pragma aux mouse_handler parm [EAX] [EBX] ...` as its FIRST
         * statement, stopped the parse on a '#' in an expression.
         *
         * Ignoring that particular pragma is honest rather than convenient: it names a register
         * calling convention for a routine only the real-mode mouse driver ever calls, through a
         * callback this host does not make.
         */
        if (this.isP('#')) { this.#pragma(); continue; }
        if (this.isKw('_Static_assert')) { this.#staticAssert(); continue; }
        if (this.#startsDeclaration()) items.push(...this.#declarationOrFunction());
        else items.push(this.statement());
      }
    } finally { this.scope = saved; }
    this.expectP('}');
    return { n: 'block', items };
  }

  /** A statement starting with an identifier is a declaration only if that identifier is a type. */
  #startsDeclaration() {
    // `__attribute__((aligned(32))) unsigned char state[200];`: what follows the attribute decides.
    const at = this.#pastAttributes(0), t = this.peek(at);
    if (t.k !== ID) return false;
    // `__extension__ ({ ... });` is an expression statement -- glibc's macros write it -- and a
    // declaration cannot continue with a parenthesis.
    if (t.v === '__extension__') return !this.isP('(', at + 1);
    if (STORAGE.has(t.v) || QUALS.has(t.v) || this.#funcspec(t.v) || t.v === '_Alignas') return true;
    if (TYPE_STARTERS.includes(t.v) || isComplexSpelling(t.v)) return true;
    // `T x;` is a declaration; `T;` and `T:` are not, and neither is `T = 1` (T as a variable).
    return this.scope.isTypedef(t.v) && !this.isP(':', at + 1);
  }

  statement() {
    /*
     * A directive may sit between ANY two tokens, needing only a line of its own -- including
     * between `else` and the statement it governs, which is where Keen Dreams puts one:
     *
     *     else
     *     #pragma warn -pro
     *         state->think(ob);
     *
     * The preprocessor passes pragmas through to be read here, the file-scope loop skips them and
     * so does the one between a block's items; this is the third place a statement can begin, and
     * the only one that was missing. Not a Borland matter -- the same C allows it anywhere.
     */
    while (this.isP('#')) this.#pragma();
    const t = this.peek();
    if (t.k === PUNCT && t.v === '{') return this.#compound();
    if (this.eatP(';')) return { n: 'empty' };

    if (t.k === ID) {
      switch (t.v) {
        case 'if': {
          this.i++; this.expectP('('); const cond = this.expression(); this.expectP(')');
          const then = this.statement();
          const els = this.eatKw('else') ? this.statement() : null;
          return { n: 'if', cond, then, els };
        }
        case 'while': {
          this.i++; this.expectP('('); const cond = this.expression(); this.expectP(')');
          return { n: 'while', cond, body: this.statement() };
        }
        case 'do': {
          this.i++; const body = this.statement();
          if (!this.eatKw('while')) throw new ParseError("expected 'while' after do-body", this.peek());
          this.expectP('('); const cond = this.expression(); this.expectP(')'); this.expectP(';');
          return { n: 'do', body, cond };
        }
        case 'for': {
          this.i++; this.expectP('(');
          const saved = this.scope;
          this.scope = new T.Scope(saved);
          try {
            let init = null;
            if (this.isP(';')) this.i++;
            else if (this.#startsDeclaration()) init = { n: 'decls', decls: this.#declarationOrFunction() };
            else { init = { n: 'exprstmt', expr: this.expression() }; this.expectP(';'); }
            const cond = this.isP(';') ? null : this.expression();
            this.expectP(';');
            const step = this.isP(')') ? null : this.expression();
            this.expectP(')');
            return { n: 'for', init, cond, step, body: this.statement() };
          } finally { this.scope = saved; }
        }
        case 'switch': {
          this.i++; this.expectP('('); const disc = this.expression(); this.expectP(')');
          return { n: 'switch', disc, body: this.statement() };
        }
        case 'case': {
          this.i++;
          const lo = this.#constExpr();
          // GNU case ranges: `case 1 ... 5:`
          const hi = this.eatP('...') ? this.#constExpr() : null;
          this.expectP(':');
          return { n: 'case', lo, hi, body: this.statement() };
        }
        case 'default': this.i++; this.expectP(':'); return { n: 'default', body: this.statement() };
        case 'break': this.i++; this.expectP(';'); return { n: 'break' };
        case 'continue': this.i++; this.expectP(';'); return { n: 'continue' };
        case 'return': {
          this.i++;
          const e = this.isP(';') ? null : this.expression();
          this.expectP(';');
          return { n: 'return', expr: e };
        }
        case 'goto': {
          this.i++;
          if (this.isP('*')) { this.i++; const e = this.expression(); this.expectP(';'); return { n: 'gotoexpr', expr: e }; }
          const label = this.expectId(); this.expectP(';');
          return { n: 'goto', label };
        }
        case 'asm': case '__asm__': case '__asm': return this.#topLevelAsm();
      }
      // A label: an identifier followed by ':'.
      if (!this.#kw(t.v) && this.isP(':', 1)) {
        this.i += 2;
        this.i += this.#pastAttributes(0);                // `success: __attribute__((unused));`
        // Borland's C lets a goto's label stand before the closing brace; a `case` or `default` there it refuses.
        return { n: 'label', name: t.v, body: this.ty.model !== 'i386' && this.isP('}') ? { n: 'empty' } : this.statement() };
      }
    }

    const expr = this.expression();
    this.expectP(';');
    /*
     * A GNU statement expression whose value is not used is its block: emitted as one, a `return`, `break` or `goto`
     * in it leaves as it should (perl's XSRETURN, `(void)({ ...; return; })`), and no closure is made for it.
     * `asExpr` is for the enclosing statement expression whose last statement this turns out to be, `asBlock` for when
     * that one's value is not used either.
     */
    let bare = expr;
    while (bare?.n === 'cast' && bare.type?.k === 'void') bare = bare.expr ?? bare.e;
    if (bare?.n === 'stmtexpr') return { ...bare.body, items: bare.body.items.map((it) => it.asBlock ?? it), asExpr: expr };
    return { n: 'exprstmt', expr };
  }

  // ---------------------------------------------------------------- expressions

  expression() {
    let e = this.assignment();
    // A comma expression has its right operand's type, decayed: `__typeof__((t = f(), t))`, which the
    // C++ lowering writes, was an int while this was left null.
    while (this.isP(',')) {
      this.i++;
      const b = this.assignment();
      const t = b.type?.k === 'array' ? T.ptr(b.type.of) : b.type?.k === 'func' ? T.ptr(b.type) : b.type ?? null;
      e = { n: 'comma', a: e, b, type: t };
    }
    return e;
  }

  assignment() {
    const lhs = this.conditional();
    const t = this.peek();
    const OPS = ['=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '^=', '|='];
    if (t.k === PUNCT && OPS.includes(t.v)) {
      this.i++;
      return { n: 'assign', op: t.v, lhs, rhs: this.assignment(), type: lhs.type };
    }
    return lhs;
  }

  conditional() {
    const c = this.#binary(0);
    if (!this.isP('?')) return c;
    this.i++;
    // GNU elvis: `a ?: b`
    const then = this.isP(':') ? null : this.expression();
    this.expectP(':');
    const els = this.conditional();
    const a = (then ?? c).type, b = els.type, arith = (t) => t && (T.isInteger(t) || T.isFloat(t)) && !T.isComplex(t);
    return { n: 'cond', cond: c, then, els, type: arith(a) && arith(b) ? this.ty.usualArith(a, b) : a ?? b };
  }

  #binary(minPrec) {
    let lhs = this.unary();
    for (;;) {
      const t = this.peek();
      if (t.k !== PUNCT) break;
      const prec = BINPREC[t.v];
      if (prec === undefined || prec < minPrec) break;
      this.i++;
      const rhs = this.#binary(prec + 1);
      lhs = { n: 'bin', op: t.v, a: lhs, b: rhs, type: binType(this.ty, t.v, lhs, rhs) };
      // A comparison's own type is int; the one its operands are brought to is what decides it (constEval).
      if (CMP.has(t.v) && lhs.a.type && rhs.type && T.isInteger(lhs.a.type) && T.isInteger(rhs.type)) lhs.common = this.ty.usualArith(lhs.a.type, rhs.type);
    }
    return lhs;
  }

  unary() {
    const t = this.peek();
    if (t.k === PUNCT) {
      // GNU label address. The lexer produces `&&` as one punctuator, so this must be checked
      // before the unary operators.
      if (t.v === '&&' && this.peek(1).k === ID && !this.#kw(this.peek(1).v)) {
        this.i++;
        const name = this.expectId();
        return { n: 'labeladdr', name, type: this.ty.ptr(T.VOID) };
      }
      const U = ['&', '*', '+', '-', '~', '!'];
      if (U.includes(t.v)) {
        this.i++;
        const e = this.unary();
        let type = e.type;
        if (t.v === '&') type = this.ty.ptr(e.type ?? this.ty.INT);
        else if (t.v === '*') type = e.type?.k === 'ptr' ? e.type.to : (e.type?.k === 'array' ? e.type.of : this.ty.INT);
        else if (t.v === '!') type = this.ty.INT;
        else if (e.type) type = this.ty.promote(this.ty.decay(e.type));
        return { n: 'unary', op: t.v, expr: e, type };
      }
      if (t.v === '++' || t.v === '--') {
        this.i++;
        const e = this.unary();
        return { n: 'preinc', op: t.v, expr: e, type: e.type };
      }
      if (t.v === '(' && this.#isCastAhead()) {
        this.i++;
        const type = this.#typeName();
        this.expectP(')');
        /*
         * A compound literal is `(T){...}`, not a cast -- and the grammar makes it a POSTFIX
         * expression, so `(int []){0,1,2}[i]` and `(struct s){...}.f` are ordinary C (gcc's
         * pr22098-1.c). Its own suffixes are parsed here rather than left to the caller, which
         * would have gone on to read the `[` as the start of a new statement.
         */
        if (this.isP('{')) {
          const init = this.#initializer(type);
          // `(int []){0,1,2}` states its extent by listing it, the same completion a declaration
          // gets from its initialiser.
          const complete = type.k === 'array' && type.n === null && init.n === 'initlist'
            ? T.array(type.of, initListExtent(init, type.of)) : type;
          return this.#postfix({ n: 'compound', type: complete, init });
        }
        return { n: 'cast', type, expr: this.unary() };
      }
    }
    if (t.k === ID) {
      if (t.v === 'sizeof') {
        this.i++;
        if (this.isP('(') && this.#isTypeNameAhead()) {
          this.i++;
          const type = this.#typeName();
          this.expectP(')');
          if (this.isP('{')) {
            const lit = { n: 'compound', type, init: this.#initializer(type) };
            return { n: 'sizeofexpr', expr: lit, type: this.ty.UINT };
          }
          // `sizeof(char[n])`: no declaration has computed this type's size, so the node carries it.
          let size = null;
          if (type.k === 'array' && type.size == null && hasVla(type)) {
            let elem = type;
            while (elem.k === 'array') elem = elem.of;
            size = { n: 'num', value: BigInt(elem.size), type: this.ty.UINT };
            for (let x = type; x.k === 'array'; x = x.of) {
              const count = x.vla ?? { n: 'num', value: BigInt(x.n), type: this.ty.UINT };
              size = { n: 'bin', op: '*', a: { n: 'cast', type: this.ty.UINT, expr: count }, b: size, type: this.ty.UINT };
            }
          }
          return { n: 'sizeoftype', target: type, ...(size ? { size } : {}), type: this.ty.UINT };
        }
        return { n: 'sizeofexpr', expr: this.unary(), type: this.ty.UINT };
      }
      /*
       * `__real__ z` and `__imag__ z` are unary OPERATORS, and they are lvalues: `__real__ x = 5;`
       * is how a program writes one half. On a real operand gcc lets them through -- __real__ is the
       * value itself and __imag__ is a zero of the same type.
       */
      if (t.v === '__real__' || t.v === '__real' || t.v === '__imag__' || t.v === '__imag') {
        this.i++;
        const e = this.unary();
        const part = /imag/.test(t.v) ? 1 : 0;
        return { n: 'cxpart', part, expr: e, type: e.type?.complexOf ?? e.type ?? this.ty.DOUBLE };
      }
      if (t.v === '__alignof__' || t.v === '__alignof' || t.v === '_Alignof') {
        this.i++;
        if (this.isP('(') && this.#isTypeNameAhead()) {
          this.i++; const type = this.#typeName(); this.expectP(')');
          return { n: 'alignoftype', target: type, type: this.ty.UINT };
        }
        return { n: 'alignofexpr', expr: this.unary(), type: this.ty.UINT };
      }
      if (t.v === '__builtin_offsetof') {
        this.i++;
        this.expectP('(');
        const type = this.#typeName();
        this.expectP(',');
        const path = this.#offsetofPath();
        this.expectP(')');
        return { n: 'offsetof', target: type, path, type: this.ty.UINT };
      }
      // gcc's: 1 when the two type names are compatible, their top-level qualifiers ignored; an integer constant.
      if (t.v === '__builtin_types_compatible_p') {
        this.i++;
        this.expectP('(');
        const a = this.#typeName();
        this.expectP(',');
        const b = this.#typeName();
        this.expectP(')');
        return { n: 'num', value: compatible(T.unqual(a), T.unqual(b)) ? 1n : 0n, type: this.ty.INT };
      }
      if (t.v === '__extension__') { this.i++; return this.unary(); }
    }
    return this.#postfix();
  }

  #offsetofPath() {
    const path = [{ field: this.expectId() }];
    for (;;) {
      if (this.eatP('.')) { path.push({ field: this.expectId() }); continue; }
      if (this.eatP('[')) { path.push({ index: Number(this.#constExpr()) }); this.expectP(']'); continue; }
      return path;
    }
  }

  /** `(` at the cursor: a cast, or a parenthesized expression? Decided by the scope, not by luck. */
  #isCastAhead() {
    if (!this.isP('(')) return false;
    const t = this.peek(1);
    if (t.k !== ID) return false;
    if (QUALS.has(t.v)) return true;
    // A type name may START with an attribute: `(__attribute__((stdcall)) int (*)(void)) p` is a
    // cast, and without this the `(` read as an ordinary parenthesised expression.
    if (t.v === '__attribute__' || t.v === '__attribute') return true;
    if (TYPE_STARTERS.includes(t.v) || isComplexSpelling(t.v)) return true;
    if (!this.scope.isTypedef(t.v)) return false;
    // `(T)` or `(T*)` or `(T[...])` is a cast; `(T + 1)` would be an expression using T as a value,
    // which cannot happen for a typedef name, so a typedef here is always a cast.
    return true;
  }

  #isTypeNameAhead() { return this.#isCastAhead(); }

  #postfix(start = null) {
    let e = start ?? this.#primary();
    for (;;) {
      if (this.isP('[')) {
        this.i++;
        const idx = this.expression();
        this.expectP(']');
        const base = e.type ? this.ty.decay(e.type) : null;
        e = { n: 'index', base: e, index: idx, type: base?.k === 'ptr' ? base.to : this.ty.INT };
        continue;
      }
      if (this.isP('(')) {
        this.i++;
        const args = [];
        if (!this.isP(')')) for (;;) { args.push(this.assignment()); if (!this.eatP(',')) break; }
        this.expectP(')');
        let ft = e.type ? this.ty.decay(e.type) : null;
        if (ft?.k === 'ptr' && ft.to.k === 'func') ft = ft.to;
        e = { n: 'call', fn: e, args, type: ft?.k === 'func' ? ft.ret : this.ty.INT };
        continue;
      }
      if (this.isP('.') || this.isP('->')) {
        const arrow = this.isP('->');
        this.i++;
        const field = this.expectId();
        let rec = e.type;
        /*
         * `->` decays its operand first: an ARRAY of structs is a valid left side, because it decays
         * to a pointer. Without the decay the field was never found and the member's type silently
         * became `int` -- so `sizeof(cases->c)` answered 4 instead of 32, and c-testsuite's 00205
         * (a snippet of the J interpreter) printed one array element instead of four.
         */
        if (arrow && rec) rec = this.ty.decay(rec);
        if (arrow && rec?.k === 'ptr') rec = rec.to;
        const f = rec && T.isRecord(rec) ? findField(rec, field) : null;
        /*
         * A BITFIELD's expression type is its PROMOTED type, not its declared one (C 6.3.1.1): int
         * if int can hold every value the field can have, else unsigned int, else the field's own
         * type. The emitter has always known this -- it is why `unsigned f:3` minus 1 is -1 and not
         * a huge unsigned -- but the parser did not, and the parser is what answers `sizeof`. It
         * never showed for an ordinary bitfield, whose declared type is already 4 bytes; a
         * `long long a:8` made `sizeof(a + 0)` eight where gcc says four.
         */
        let mtype = f?.type ?? this.ty.INT;
        if (f && f.bits !== undefined && mtype.k === 'scalar' && T.isInteger(mtype)) {
          if (f.width < 32) mtype = this.ty.INT;
          else if (f.width === 32) mtype = mtype.signed ? this.ty.INT : this.ty.UINT;
        }
        e = { n: 'member', base: e, field, arrow, type: mtype, offset: f?.offset ?? null };
        continue;
      }
      if (this.isP('++') || this.isP('--')) {
        const op = this.next().v;
        e = { n: 'postinc', op, expr: e, type: e.type };
        continue;
      }
      return e;
    }
  }

  #primary() {
    const t = this.next();
    if (t.k === NUM) return numberLiteral(this.ty, t);
    if (t.k === STR) {
      const parts = [t];
      while (this.peek().k === STR) parts.push(this.next());       // adjacent literals concatenate
      // `L"…"` is an array of wchar_t, which is `int` on i386 — the element type, not just the
      // bytes, has to be right or `sizeof(L"ab")` and pointer arithmetic on it are both wrong.
      // C11's u"…" is char16_t (unsigned short here) and U"…" char32_t (unsigned int); u8"…" is plain char.
      const width = stringWidth(parts), wide = width > 1;
      const unsigned32 = parts.some((p) => literalPrefix(p.v) === 'U');
      const elem = width === 2 ? this.ty.USHORT : width === 4 ? (unsigned32 ? this.ty.UINT : this.ty.INT) : this.ty.CHAR;
      // A string literal's type is a COMPLETE array — `sizeof("ab")` is 3 — so it must carry its
      // length here rather than being left incomplete.
      let n = 0;
      for (const p of parts) n += literalUnits(p.v, width).length;
      return { n: 'str', parts, wide, type: T.array(elem, n + 1) };
    }
    if (t.k === CHR) return { n: 'char', value: charValue(t.v), type: this.ty.INT };
    if (t.k === PUNCT && t.v === '(') {
      // GNU statement expression: `({ ... })`
      if (this.isP('{')) {
        const body = this.#compound();
        this.expectP(')');
        // The value of a statement expression is its LAST statement, so that is where its type
        // comes from; anything else -- a declaration, a loop -- makes it void, as gcc does.
        const last = body.items.length - 1;
        if (body.items[last]?.asExpr) body.items[last] = { n: 'exprstmt', expr: body.items[last].asExpr, asBlock: body.items[last] };
        const tail = body.items[last];
        const type = tail?.n === 'exprstmt' ? (tail.expr.type ?? this.ty.INT) : T.VOID;
        return { n: 'stmtexpr', body, type };
      }
      const e = this.expression();
      this.expectP(')');
      return e;
    }
    if (t.k === ID && t.v === '_Generic' && this.isP('(')) return this.#generic(t);
    if (t.k === ID && !this.#kw(t.v)) {
      const sym = this.scope.lookup(t.v);
      if (sym?.kind === 'enumconst') return { n: 'num', value: sym.value, type: this.ty.INT };
      return { n: 'ident', name: t.v, type: sym?.type ?? null, sym };
    }
    throw new ParseError(`unexpected '${t.v || 'end of file'}' in expression`, t);
  }

  /**
   * C11's `_Generic(expression, type: expression, ..., default: expression)` (6.5.1.1): the one whose type is
   * compatible with the controlling expression's, after lvalue conversion (no qualifiers, an array or a function as
   * its pointer, as gcc does). Chosen here, where types are known; the others are parsed and never evaluated.
   */
  #generic(at) {
    this.expectP('(');
    const on = this.assignment(), type = T.unqual(this.ty.decay(on.type ?? this.ty.INT));
    let chosen = null, fallback = null;
    while (this.eatP(',')) {
      let target = null;
      if (this.isKw('default')) this.i++; else target = this.#typeName();
      this.expectP(':');
      const e = this.assignment();
      if (!target) fallback = e;
      else if (compatible(type, target)) {
        if (chosen) throw new ParseError(`_Generic: two associations are compatible with '${T.typeName(type)}'`, at);
        chosen = e;
      }
    }
    this.expectP(')');
    if (!chosen && !fallback) throw new ParseError(`_Generic: no association for '${T.typeName(type)}'`, at);
    return chosen ?? fallback;
  }

  /** An integer constant expression, evaluated now. Used by array sizes, bitfields, enums, cases. */
  /**
   * C11's `_Static_assert(constant-expression, string-literal);` (6.7.10), at file scope, in a block or
   * among a struct's members: it declares nothing, and a false condition stops the compile with its
   * message, as gcc does. FreeCiv writes one wherever its configure found the compiler takes them.
   */
  #staticAssert() {
    const at = this.next();
    this.expectP('(');
    const v = this.#constExpr();
    this.expectP(',');
    const msg = this.#primary();
    if (msg.n !== 'str') throw new ParseError('_Static_assert needs a string literal', at);
    this.expectP(')');
    this.expectP(';');
    if (v === 0n) throw new ParseError(`static assertion failed: ${msg.parts.map((p) => p.v).join(" ")}`, at);
  }

  #constExpr() {
    const e = this.conditional();
    return constEval(e);
  }
  constExpr() { return this.#constExpr(); }
}

// ---------------------------------------------------------------- helpers

const BINPREC = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5,
  '==': 6, '!=': 6,
  '<': 7, '>': 7, '<=': 7, '>=': 7,
  '<<': 8, '>>': 8,
  '+': 9, '-': 9,
  '*': 10, '/': 10, '%': 10,
};

const CMP = new Set(['==', '!=', '<', '>', '<=', '>=', '&&', '||']);

function binType(ty, op, a, b) {
  if (CMP.has(op)) return ty.INT;
  const at = a.type ? ty.decay(a.type) : null;
  const bt = b.type ? ty.decay(b.type) : null;
  if (!at || !bt) return at ?? bt ?? ty.INT;
  // Pointer arithmetic: p+n and p-n keep the pointer type; p-q is an integer. A real _seg pointer
  // is the exception: seg+n is a FAR pointer, seg:n*sizeof (emit.js #binary does the same).
  const segPlus = (p) => (p.model === 'seg' && p.real ? ty.ptr(p.to, 'far') : p);
  if (at.k === 'ptr' && T.isInteger(bt)) return segPlus(at);
  if (bt.k === 'ptr' && T.isInteger(at)) return segPlus(bt);
  // ptrdiff_t: long between huge pointers, int otherwise (emit.js #binary does the same).
  if (at.k === 'ptr' && bt.k === 'ptr') return (at.qual === 'huge' || bt.qual === 'huge') ? ty.LONG : ty.INT;
  if (op === '<<' || op === '>>') return ty.promote(at);
  /*
   * COMPLEX wins: `z * 2.0` is complex, and its parts are computed in the common type of the two
   * bases. Without this the expression was typed `double`, and the emitter -- which decides by TYPE
   * -- refused it as "not an lvalue" the moment it was returned or passed.
   */
  if (T.isComplex(at) || T.isComplex(bt)) {
    return T.complex(ty.usualArith(T.isComplex(at) ? at.complexOf : at, T.isComplex(bt) ? bt.complexOf : bt));
  }
  return ty.usualArith(at, bt);
}

/** Replace the placeholder left by a parenthesized declarator with the real outer type. */
function substHole(ty, type, hole, real) {
  if (!type || typeof type !== 'object') return;
  for (const key of ['to', 'of', 'ret']) {
    if (type[key] === hole) { type[key] = real; recomputeSize(ty, type); return; }
    if (type[key]) { substHole(ty, type[key], hole, real); recomputeSize(ty, type); }
  }
}

function recomputeSize(ty, t) {
  if (t.k === 'array' && t.of && t.n !== null && t.of.size != null) {
    t.size = t.of.size * t.n;
    t.align = t.of.align;
  }
  /*
   * A pointer's size can depend on what it points to: under medium a pointer to data is two bytes
   * and a pointer to code four. `void (*f)(void)` builds its pointer against the placeholder, before
   * anyone knows the target is a function, so the size is settled HERE, once it is. An explicit
   * far/near has already decided it, and a _seg/huge pointer is refused anyway; both are left alone.
   */
  if (t.k === 'ptr' && !t.qual && !t.model) {
    const fresh = ty.ptr(t.to);
    t.size = fresh.size;
    t.align = fresh.align;
  }
}

/** Find a member, descending into anonymous struct/union members as C11/GNU require. */
export function findField(rec, name) {
  const direct = rec.byName?.[name];
  if (direct) return direct;
  for (const f of rec.fields ?? []) {
    if (f.name || !T.isRecord(f.type)) continue;
    const inner = findField(f.type, name);
    if (inner) return { ...inner, offset: f.offset + inner.offset };
  }
  return null;
}

/**
 * A C99 hexadecimal floating constant: 0x1.8p3 is 1.5 x 2^3.
 *
 * Worth its own function because JS has no syntax for one and `parseFloat` silently returns 0 for
 * the whole thing — so a missing case here does not fail, it produces a wrong number. csmith's
 * safe_math.h is full of them (`0x1.0p-100f`, `0x1.0p-924`) as exact powers of two chosen to test
 * float overflow without rounding, which is precisely what a decimal literal cannot express.
 *
 * The exponent is mandatory in C, which is what makes 0x1p3 unambiguous against a suffix.
 */
function hexFloat(text) {
  const m = text.match(/^0[xX]([0-9a-fA-F]*)(?:\.([0-9a-fA-F]*))?[pP]([-+]?[0-9]+)$/);
  if (!m) return null;
  const [, intPart = '', fracPart = '', expPart] = m;
  if (!intPart && !fracPart) return null;
  // Scale by whole powers of two, so a value that IS a power of two comes out exact.
  const mantissa = Number(BigInt('0x' + (intPart + fracPart || '0')));
  return mantissa * Math.pow(2, parseInt(expPart, 10) - 4 * fracPart.length);
}

function numberLiteral(ty, t) {
  let text = t.v;
  /*
   * An IMAGINARY constant: `2.0i`, `1.0fi`, `3j`. gcc's own extension, and its complex tests are
   * written with it. The value is the imaginary PART, so the constant's type is complex and its
   * real part is zero.
   */
  const im = /^(.*?)([ij])([fFlL]?)$/.exec(text);
  if (im && /[0-9.]/.test(im[1])) {
    const inner = numberLiteral(ty, { ...t, v: im[1] + im[3] });
    const of = T.isFloat(inner.type) ? inner.type : ty.DOUBLE;
    return { n: 'imaginary', value: Number(inner.value), type: T.complex(of) };
  }
  const hf = hexFloat(text.replace(/[fFlL]+$/, ''));
  if (hf !== null) {
    return { n: 'float', value: hf, type: /[fF]$/.test(text) ? ty.scalar('float') : ty.DOUBLE };
  }
  if (/^[0-9]*\.|[0-9][0-9a-fA-F]*[pP][-+]|^\.[0-9]/.test(text) || /^[0-9.]+[eE][-+]?[0-9]/.test(text)
      || (/^[0-9]/.test(text) && /[fF]$/.test(text) && !/^0[xX]/.test(text))) {
    const v = parseFloat(text.replace(/[fFlL]+$/, ''));
    return { n: 'float', value: v, type: /[fF]$/.test(text) ? ty.scalar('float') : ty.DOUBLE };
  }
  const m = text.match(/^(.*?)([uUlL]*)$/);
  const body = m[1], suffix = m[2];
  let v;
  if (/^0[xX]/.test(body)) v = BigInt(body);
  else if (/^0[bB][01]+$/.test(body)) v = BigInt(body);
  else if (/^0[0-7]+$/.test(body)) { v = 0n; for (const c of body.slice(1)) v = v * 8n + BigInt(c); }
  else v = BigInt(body);
  const uns = /[uU]/.test(suffix);
  const longs = (suffix.match(/[lL]/g) ?? []).length;

  /*
   * C99 6.4.4.1: an integer constant takes the FIRST type in a list that can represent it, and the
   * list depends on the suffix AND on whether the constant was written in decimal.
   *
   * The base matters, and that is the part that was missing. A hexadecimal or octal constant may
   * become unsigned; a decimal one may not. So `0xAD2A1758533D8CC8LL` -- larger than LLONG_MAX --
   * is an UNSIGNED long long and therefore positive, where PRISM read it as a negative long long.
   * csmith found it in the third program it generated: the comparison `1UL < 0xAD2A1758533D8CC8LL`
   * went the other way, a branch was not taken, and one global ended the run holding 1 instead of 0.
   *
   * On i386 `long` and `int` are both 32 bits, so the long entries change the type's NAME without
   * changing its width -- but they still have to be in the list, because the next candidate after
   * `long` is `long long` and skipping it is how a 33-bit decimal constant wrongly became unsigned.
   */
  const decimal = !/^0[xXbB]/.test(body) && !/^0[0-7]/.test(body);
  const fits = (t) => (t.signed ? v <= (1n << BigInt(t.size * 8 - 1)) - 1n : v <= (1n << BigInt(t.size * 8)) - 1n);
  /*
   * Written in NAMES and filtered, because a model need not have them all: dos16 has no
   * `long long`, Borland's C89 having had none, so under it the list is SHORTER rather than holed
   * with undefined -- and `fits` would read undefined.size as NaN and silently accept nothing.
   */
  let names;
  if (uns && longs >= 2) names = ['ULLONG'];
  else if (uns && longs === 1) names = ['ULONG', 'ULLONG'];
  else if (uns) names = ['UINT', 'ULONG', 'ULLONG'];
  else if (longs >= 2) names = decimal ? ['LLONG'] : ['LLONG', 'ULLONG'];
  else if (longs === 1) names = decimal ? ['LONG', 'LLONG'] : ['LONG', 'ULONG', 'LLONG', 'ULLONG'];
  else if (decimal) names = ['INT', 'LONG', 'LLONG'];
  else names = ['INT', 'UINT', 'LONG', 'ULONG', 'LLONG', 'ULLONG'];
  const candidates = names.map((n) => ty[n]).filter(Boolean);
  // Nothing fits only for a decimal constant too large for long long; gcc takes unsigned long long
  // there too, with a warning nobody reads.
  // Nothing fitting means a constant too wide for the widest type this model has.
  const type = candidates.find(fits) ?? candidates[candidates.length - 1] ?? ty.UINT;
  return { n: 'num', value: v, type };
}

/**
 * How many elements a brace initialiser actually reaches, designators and BRACE ELISION included.
 *
 * Counting top-level items is right only when each element takes one. With elision an aggregate
 * element swallows several, and getting this wrong is not a layout detail -- it is the array's
 * length, so `sizeof(a)/sizeof(a[0])` comes out wrong and every loop over the table runs too long.
 * c-testsuite's 00205 (a snippet of the J interpreter) writes ten seven-field structs as seventy
 * bare scalars; counted item by item it became a 63-element array and printed 505 lines to gcc's 72.
 *
 * The decisions here are syntactic only -- is the item a braced list, is it a string literal -- and
 * they MUST match `#elidable` in src/backend/emit.js, which makes the same calls when it writes the
 * bytes. Two walkers, one rule; if they disagree the length and the contents disagree.
 */
export function initListExtent(init, elemType = null) {
  let idx = 0, max = 0;
  for (let i = 0; i < init.items.length;) {
    const it = init.items[i];
    if (it.designators?.[0]?.index !== undefined) idx = it.designators[0].indexHi ?? it.designators[0].index;
    if (elemType && !it.designators && it.value.n !== 'initlist' && elidesInto(elemType, it)) {
      const next = consumeElided(elemType, init.items, i);
      i = next > i ? next : i + 1;
    } else {
      i++;
    }
    idx++;
    if (idx > max) max = idx;
  }
  return max;
}

/** Does this item begin an ELIDED initialiser for `type` — an aggregate given a bare expression? */
function elidesInto(type, it) {
  if (type.k !== 'array' && type.k !== 'struct' && type.k !== 'union') return false;
  let e = it.value.expr;
  while (e && e.n === 'cast') e = e.expr;
  if (!e) return false;
  // A string literal is a complete initialiser for a character array, not one of its elements.
  if (e.n === 'str' && type.k === 'array' && type.of.k === 'scalar'
      && (type.of.size === 1 || type.of.size === 4)) return false;
  /*
   * A value that is already a whole aggregate initialises the element, it is not spread over its
   * members -- the emitter's #elidable rule, which this counting must agree with. Rosetta Code's
   * Nested templated data sizes `(struct ntd[]){ (struct ntd){...}, (struct ntd){...} }` with sizeof:
   * counted two items per element (struct ntd has two members), it came out 1 instead of 2.
   */
  if (e.n === 'compound' && e.type && (e.type.k === 'struct' || e.type.k === 'union' || e.type.k === 'array')) return false;
  if (e.n !== 'str' && e.type && (e.type.k === 'struct' || e.type.k === 'union')) return false;
  return true;
}

/** The index of the first item an elided `type` does NOT take, starting at `i`. */
function consumeElided(type, items, i) {
  if (type.k === 'array') {
    const n = type.n ?? 0;
    for (let k = 0; k < n && i < items.length; k++) {
      if (items[i].designators) return i;
      if (items[i].value.n === 'initlist') i++;
      else if (elidesInto(type.of, items[i])) i = consumeElided(type.of, items, i);
      else i++;
    }
    return i;
  }
  const named = (type.fields ?? []).filter(f => f.name && f.width !== 0);
  const upto = type.k === 'union' ? Math.min(1, named.length) : named.length;
  for (let k = 0; k < upto && i < items.length; k++) {
    if (items[i].designators) return i;
    if (items[i].value.n === 'initlist') i++;
    else if (named[k].bits !== undefined) i++;
    else if (elidesInto(named[k].type, items[i])) i = consumeElided(named[k].type, items, i);
    else i++;
  }
  return i;
}

/** The length of a string literal in ELEMENTS — wide units for `L"…"`, bytes otherwise.
 *  Counting source BYTES here made `sizeof(L"Ä")` 12 instead of 8. */
/**
 * `__attribute__((mode(M)))`: the machine mode decides the WIDTH, the written type decides only the
 * signedness. The i386 modes a program can name, and what they are here.
 *
 * A mode this does not know is refused rather than guessed: getting a width wrong is a wrong
 * answer, and these types are used precisely where the width is the whole point.
 */
function applyMode(ty, type, mode, at) {
  const uns = T.isInteger(type) && T.isUnsigned(type);
  const INT_MODES = {
    QI: ['signed char', 'unsigned char'],
    HI: ['short', 'unsigned short'],
    SI: ['int', 'unsigned int'],
    DI: ['long long', 'unsigned long long'],
    byte: ['signed char', 'unsigned char'],
    // On i386 a machine word and a pointer are both 32 bits.
    word: ['int', 'unsigned int'],
    pointer: ['int', 'unsigned int'],
  };
  if (INT_MODES[mode]) return ty.scalar(INT_MODES[mode][uns ? 1 : 0]);
  if (mode === 'SF') return ty.scalar('float');
  if (mode === 'DF') return ty.scalar('double');
  throw new ParseError(`__attribute__((mode(${mode}))) is not a mode tier-0 knows`, at);
}

/** The keywords a type name may START with -- shared by the three lookaheads, which disagreed. */
/**
 * Are two types compatible (C11 6.2.7), their qualifiers included? A struct, union or enum is itself only. A
 * struct's qualifiers are seen only where a pointer was written to one, `const struct s *` (toCv).
 */
const cvOf = (t) => `${t.cv?.const ? 'c' : ''}${t.cv?.volatile ? 'v' : ''}`;
function compatible(a, b) {
  if (a === b) return true;
  if (a.k !== b.k || cvOf(a) !== cvOf(b)) return false;
  if (a.k === 'scalar') return a.name === b.name && a.complexOf === b.complexOf;
  if (a.k === 'ptr') return a.size === b.size && cvOf({ cv: a.toCv }) === cvOf({ cv: b.toCv }) && compatible(a.to, b.to);
  if (a.k === 'array') return (a.n == null || b.n == null || a.n === b.n) && compatible(a.of, b.of);
  if (a.k === 'func') {
    if (!compatible(a.ret, b.ret)) return false;
    if (a.oldStyle || b.oldStyle) return true;
    const p = a.params ?? [], q = b.params ?? [];
    return !!a.variadic === !!b.variadic && p.length === q.length && p.every((x, i) => compatible(T.unqual(x.type ?? x), T.unqual(q[i].type ?? q[i])));
  }
  return a.k === 'void' || (a.tag != null && a.tag === b.tag && a.members === b.members);
}

const TYPE_STARTERS = ['void', 'char', 'short', 'int', 'long', 'float', 'double', 'signed',
  'unsigned', '_Bool', 'struct', 'union', 'enum', 'typeof', '__typeof__'];
/** `_Complex`, `__complex__`, `__complex`, `_Complex_` -- gcc accepts them all. */
const isComplexSpelling = (v) => v === '_Complex' || v === '__complex' || v === '__complex__';

export const stringLiteralLength = (text) => literalUnits(text).length;

export class ConstError extends Error {}

/**
 * A size, alignment or offset that depends on a 16-bit segmented pointer has no answer here: the
 * pointer carries the flat placeholder size of 4 (types.js segPtr), and folding that into a
 * constant would bake a wrong number into the program where nothing could see it later.
 */
function refuseSegModel(t, what) {
  const m = T.segModel(t);
  if (m) throw new ConstError(`${what} of a type holding a 16-bit ${m} pointer (no segmented model)`);
}

/**
 * Wrap a folded value to its expression's type. A constant expression is evaluated IN its type:
 * `(0x1234567876543210LL << 32) >> 32` must lose the shifted-out bits, and without this the static
 * initialiser kept them and disagreed with the same expression evaluated at run time
 * (gcc's 20060110-1.c).
 */
function narrow(v, t) {
  if (typeof v !== 'bigint' || !t || t.k !== 'scalar') return v;
  const bits = (t.size ?? 4) * 8;
  if (t.name === 'float' || t.name === 'double' || t.name === 'long double') return v;
  return t.signed ? BigInt.asIntN(bits, v) : BigInt.asUintN(bits, v);
}

function binConst(op, a, b) {
  switch (op) {
    case '+': return a + b; case '-': return a - b; case '*': return a * b;
    case '/': if (b === 0n) throw new ConstError('division by zero'); return a / b;
    case '%': if (b === 0n) throw new ConstError('division by zero'); return a % b;
    case '<<': return a << b; case '>>': return a >> b;
    case '&': return a & b; case '|': return a | b; case '^': return a ^ b;
    case '==': return a === b ? 1n : 0n; case '!=': return a !== b ? 1n : 0n;
    case '<': return a < b ? 1n : 0n; case '>': return a > b ? 1n : 0n;
    case '<=': return a <= b ? 1n : 0n; case '>=': return a >= b ? 1n : 0n;
    case '&&': return (a !== 0n && b !== 0n) ? 1n : 0n;
    case '||': return (a !== 0n || b !== 0n) ? 1n : 0n;
  }
  throw new ConstError(`operator '${op}' is not constant`);
}

/** Evaluate an integer constant expression. Throws if the expression is not constant. */
export function constEval(e) {
  const r = ce(e);
  if (typeof r !== 'bigint') throw new ConstError('not an integer constant expression');
  return r;
}

/**
 * The address of an lvalue, as an integer, when arithmetic on a constant pointer gets us there.
 *
 * `p->m` adds the member's offset to the POINTER's value; `b.m` adds it to the address of `b`, which
 * has to be constant in turn; `a[i]` adds `i` elements, taking its base the same way round. Anything
 * else falls through to `ce`, which either evaluates it -- a cast of 0 to a pointer is exactly that
 * -- or refuses it by name.
 */
function addrConst(e) {
  switch (e.n) {
    case 'member': {
      if (e.offset === null || e.offset === undefined) {
        throw new ConstError(`no constant offset for member '${e.field}'`);
      }
      const base = e.arrow ? ce(e.base) : addrConst(e.base);
      return base + BigInt(e.offset);
    }
    case 'index': {
      const elem = e.type;
      if (!elem || elem.size == null) throw new ConstError('subscript of an incomplete type');
      // An array decays to its own address; a pointer is already one.
      const bt = e.base.type;
      const base = bt && bt.k === 'array' ? addrConst(e.base) : ce(e.base);
      return base + ce(e.index) * BigInt(elem.size);
    }
    case 'unary':
      if (e.op === '*') return ce(e.expr);
      break;
    default: break;
  }
  return ce(e);
}

function ce(e) {
  switch (e.n) {
    case 'num': return e.value;
    case 'char': return e.value;
    case 'float': return e.value;                              // callers that need an integer cast
    case 'bin': {
      let a = ce(e.a), b = ce(e.b);
      // Operands are converted before the operation: -1 / 2u and ~0u > 5 are unsigned. A shift's count is its own.
      const ct = e.common ?? (e.type && T.isInteger(e.type) && e.op !== '&&' && e.op !== '||' && !CMP.has(e.op) ? e.type : null);
      if (ct) { a = narrow(a, ct); if (e.op !== '<<' && e.op !== '>>') b = narrow(b, ct); }
      return narrow(binConst(e.op, a, b), e.type);
    }
    case 'unary':
      switch (e.op) {
        case '-': return narrow(-ce(e.expr), e.type);         // PHP: an array of -(unsigned)-2 elements has 2
        case '+': return narrow(ce(e.expr), e.type);
        case '~': return narrow(~ce(e.expr), e.type);
        case '!': return ce(e.expr) === 0n ? 1n : 0n;
        /*
         * `&lvalue`, when the lvalue's address is arithmetic on a constant pointer. That is how C
         * spelled offsetof before it had one, and a great deal of pre-standard code still does:
         *
         *     #define FIELD_OFFSET(t, f)  ((LONG)&(((t *)0)->f))        // the Windows SDK
         *     #define offset(c, m)        (((size_t)&((c *)8)->m) - 8)  // OpenDUNE, saveload.h:29
         *
         * The emitter has folded this shape for a while (`#lvalAddrConst`), but a STATIC INITIALISER
         * is evaluated here, before the emitter sees it -- so WinQuake's DirectInput data-format
         * table, thirteen rows of FIELD_OFFSET, was refused with "unary '&' is not constant" and the
         * emitter's version never got the chance.
         */
        case '&': return addrConst(e.expr);
      }
      throw new ConstError(`unary '${e.op}' is not constant`);
    case 'cond': {
      const c = ce(e.cond);
      return narrow(c !== 0n ? (e.then ? ce(e.then) : c) : ce(e.els), e.type);
    }
    case 'cast': {
      const v = ce(e.expr);
      const t = e.type ?? e.target;
      if (T.isInteger(t) && typeof v === 'bigint') {
        return t.signed ? BigInt.asIntN(t.size * 8, v) : BigInt.asUintN(t.size * 8, v);
      }
      return v;
    }
    case 'sizeoftype': {
      if (e.target.size == null) throw new ConstError('sizeof an incomplete type');
      refuseSegModel(e.target, 'sizeof');
      return BigInt(e.target.size);
    }
    case 'sizeofexpr': {
      const t = e.expr.type;
      if (!t || t.size == null) throw new ConstError('sizeof an expression of unknown type');
      refuseSegModel(t, 'sizeof');
      return BigInt(t.size);
    }
    case 'alignoftype': refuseSegModel(e.target, '_Alignof'); return BigInt(e.target.align ?? 1);
    case 'offsetof': {
      refuseSegModel(e.target, 'offsetof');
      let t = e.target, off = 0;
      for (const step of e.path) {
        if (step.field !== undefined) {
          const f = findField(t, step.field);
          if (!f) throw new ConstError(`no member '${step.field}'`);
          off += f.offset; t = f.type;
        } else {
          if (t.k !== 'array') throw new ConstError('subscript of a non-array in offsetof');
          off += step.index * t.of.size; t = t.of;
        }
      }
      return BigInt(off);
    }
    case 'comma': throw new ConstError('comma is not allowed in a constant expression');
  }
  // Name the thing, not just its node kind. "'ident' is not a constant expression" gave nothing to
  // search for in a 270,000-line amalgamation; the identifier's own name points straight at it.
  const what = e.n === 'ident' ? `identifier '${e.name}'`
    : e.n === 'call' ? `a call to '${e.fn?.name ?? '?'}'`
    : e.n === 'bin' ? `the operator '${e.op}'`
    : e.n === 'unary' ? `the operator '${e.op}'`
    : `'${e.n}'`;
  throw new ConstError(`${what} is not a constant expression`);
}

/** Parse a whole translation unit from preprocessed tokens. */
/**
 * The first name in an expression that nothing declares, or null. A name that is CALLED is not
 * one: C89 lets a function be used before it is declared, and the expression parser has already
 * given it the implicit `int f()`.
 */
function undeclaredIn(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) { for (const x of node) { const u = undeclaredIn(x); if (u) return u; } return null; }
  if (node.n === 'ident') return node.sym ? null : node.name;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'type' || k === 'sym' || k === 'loc' || !v || typeof v !== 'object') continue;
    if (node.n === 'call' && k === 'fn' && v.n === 'ident') continue;
    const u = undeclaredIn(v);
    if (u) return u;
  }
  return null;
}

/** Does this type contain a variable extent anywhere? A VLA of, or a pointer to, still counts. */
function hasVla(t) {
  for (let x = t; x; x = x.k === 'array' ? x.of : x.k === 'ptr' ? x.to : null) {
    if (x.k === 'array' && x.vla) return true;
  }
  return false;
}

export function parse(tokens, opts = {}) {
  const p = new Parser(tokens, opts);
  const unit = p.parseTranslationUnit();
  unit.volatileRecord = !!p.volatileRecord;
  return { unit, scope: p.scope };
}
