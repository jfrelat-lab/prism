# PRISM IR: design

A typed, structured, serialisable intermediate representation between the C/C++ AST and JavaScript.
Every function is compiled through it, and the passes of §10 then change it. With no pass it prints **exactly** the JavaScript `src/backend/emit.js` prints,
which `compile.ir: false` (or `PRISM_IR=0`) goes back to: that path is kept as the reference, see §11.

| File | Role |
|---|---|
| `src/ir/lower.js` | typed AST → IR. Every decision about meaning. |
| `src/ir/print-js.js` | IR → JavaScript. Spelling only. |
| `src/ir/verify.js` | the typing rules, checked on a lowered function |
| `src/ir/index.js` | the stage: per-function fallback, statistics, shadow mode |
| `src/ir/unroll.js`, `inline.js`, `scalars.js`, `conversions.js`, `reuse.js`, `sse.js`, `registers.js` | the passes |
| `tools/gate-ir-passes.mjs` | the passes held to gcc, to what they assert as the program runs, and to the work they save |
| `tools/gate-ir.mjs` | the byte comparison, its coverage counts and its red controls |
| `tools/gate-ub-faithful.mjs` | programs C leaves undefined (tests/ub/) held to the i386 with every pass and each alone; C's licences put into a pass turn them red |

## 1. Where it sits

```
C / C++ → parse, sema → AST passes (structure, outline, promote, flatten, asm lowering)
        → placement of parameters and frame → lower.js → IR → print-js.js → function text
```

The AST passes stay where they are and run first; both paths share them. Lowering starts once
`FunctionEmitter.emit()` has placed the parameters, and shares the emitter's state (names, frame slots,
interned strings, safepoint table) through a small service object. That sharing is temporary, see §9.

One IR function is one JavaScript function. It is plain data: `JSON.parse(JSON.stringify(f))` prints the
same text, and `check: true` always prints from such a copy, so nothing can hide in a closure or an AST
reference.

## 2. Types

| Class | Types | Held in JavaScript as |
|---|---|---|
| int | `i8 u8 bool i16 u16 i32 u32`, pointers `p32 p16`, `fn`, `seg`, `far`, `huge`, `agg` | a number |
| 64 | `i64 u64` | two int32 halves (`src/backend/pair64.js`), a BigInt for the runtime's functions; the printer's business, below |
| float | `f32 f64` | a number |
| condition | `i1` | a JavaScript boolean |
| none, host | `void`, `text` | — |

* `agg` is a record's or an array's value: its address.
* Signedness is in the type, because C's operators take it from there.
* `i1` is separate from `i32`. A comparison yields `i1`; C's `int` result is an explicit `b2i`, and a test
  is an explicit `nez`. Conditions therefore need no `?1:0` / `!==0` round trip to be removed later.
* The representation class is what the verifier checks. It is what lets `i64` change from a BigInt to two
  halves without searching the printer for places that assumed one or the other.

## 3. Nodes

**Values** (`op`) return something; **steps** (`s`) only have an effect; **statements** (`k`) hold control
flow. A sequence `{seq, s: [steps], v: value}` runs its steps in order, then gives its value.

* Leaves: `const get gaddr fp up text`. `gaddr` keeps the symbol's name beside its address, for a linker.
* Memory: `load(ty, addr)`, `store(ty, addr, x)`, `copy`, `zero`, `bfload`, `bfstore`. No C lvalue
  survives lowering. An access has a width, a signedness and an address, and volatile, paged and windowed
  memory are the printer's matter.
* Addresses: `off(base, n)`, `index(base, i, scale)`, `farindex`, `faroff`, `ea`, and the conversions between
  pointer kinds (`seg.lin`, `far.lin`, `lin.far`, ...). A stride is a number in the node, not text.
* Arithmetic: `bin` (`+ - * / % & | ^`), `shl shr neg com cmp ptrdiff`, and `conv(from → ty)`.
* Conditions: `cmp eqz nez not and or`. Selection: `cond`.
* Calls: `direct`, `table`, `ptr`, `ptrva`, `rt` (the runtime), `math*`, `int` (a software interrupt).
* Statements: `do let if while dowhile for switch case default break continue labelled jump block ret vla
  try dispatch goto precharge outcall leave asm`.

## 4. Conversions

Every C conversion is a `conv` node, including the integer promotions and those that do nothing. None is
implied by an operator. This is the most verbose part of the IR and the most useful: "remove the redundant
`|0`" becomes "delete a `conv` whose operand already has the range", a local rule.

## 5. Order of evaluation

Operands are evaluated left to right, as JavaScript does. Where C, or the compiler being reproduced, needs
another order (`assignOrder`, `compoundOrder`, `argOrder: rtl`), lowering says it with temporaries and a
`seq`. A pass therefore never needs those options.

A **temporary** (`_tN`) is declared by its scope in `vars`, with its type, and set by `set` or `tee`. Locals
whose address is never taken are JavaScript variables read by `get`; others live in the frame, at
`off(fp, n)`. The IR is not in SSA form. A variable set once is the common case, and passes that want
single assignment can compute it per function.

## 6. Control flow

Structured, not a graph. JavaScript is structured and V8 optimises structured loops; building a CFG
would mean recovering the structure `structure.js` has already produced. Gotos arrive here
as labelled blocks and loops. Where that is impossible the function is one `dispatch`: numbered segments
in a `for(;;) switch(_pc)`, with `goto` as a statement. A pass that needs a graph can derive one; the
exits of each statement are explicit.

## 7. The difficult constructs

| Construct | In the IR |
|---|---|
| Frame | `frame: {size, align, limit}` and `spills`. The prologue and every epilogue are printed from them. |
| 64-bit | typed operators. The printer alone makes halves or a BigInt of them, with the module `emit.js` uses. |
| Bitfields | `bfload`/`bfstore` with `{bit, w, sg, w64}` |
| Varargs | the packing is ordinary stores in a `seq`; the packed block's address is the last argument |
| setjmp, fork | `pre` of a `dispatch` segment: the resume points are segment numbers |
| C++ exceptions, SEH | the `try` statement, with its body, handler and environment. Unwinding is already lowered to C by `src/cxx`. |
| Safepoints | an id on the loop or jump that carries it (`sp`), or a `precharge` before a counted loop |
| Outlined regions | `region` (cells in and out) in the callee, `outcall` in the caller |
| 8086 memory models | pointer types `p16 seg far huge` and their conversions |
| Borland and MSVC `__asm` | **opaque**, below |

**Assembler is opaque.** An instruction is `{k: 'asm', isa, src, js}`: its source line and the JavaScript the
existing translator made of it. The C around it is real IR; the instruction is not. A pass must treat it
as reading and writing all memory, all registers and every frame slot. `gate-ir` counts the functions that
hold one apart from the others. To remove it, `src/asm/borland.js` and `src/asm/msvc.js` must build nodes
instead of strings, with registers as typed variables.

GNU `asm` with a template is held the same way, as the lines `emit.js` writes for the few templates PRISM reads.

**Nothing is left to `emit.js`** in the programs compared: a `_Complex` value is a record of two halves, by address,
and its arithmetic the scalar operators' on them. A construct the lowering does not know still falls back, and is counted.

**64-bit values.** The IR holds `i64` nodes and says nothing of halves; `pairs` on the function says whether the printer
splits them. A temporary of type `i64` is then no variable but the names of its halves, so a `set` costs nothing: a step
that must outlive an assignment to the variable it came from says `keep`.

## 8. How identity is proved

`node tools/gate-ir.mjs [target.json ...] [--base=<commit>]` compiles with a reference compiler and through
the IR, and compares the module text, the memory image, the safepoint table and the reports.

* A function that fell back is equal by construction and proves nothing: it is counted apart, by reason. A
  defect in the IR is reported as such, never taken for a fallback. A run that compared nothing fails.
* Red controls: one token altered in each of six printer methods, one byte of the image, and one for the shadow
  mode. Each must be seen.
* `--census` lists the node kinds no compared function held.
* A gate whose red control changes `emit.js` runs that control with `PRISM_IR=0`, or changes `lower.js` or
  `print-js.js` instead (`tools/mutate.mjs`): a change to code that no longer writes anything is seen by nobody.
* `PRISM_IR=shadow` makes any other gate a test: `emit.js` writes the output, and the IR's text for
  each function is held against it. A gate that swallows its child processes' stderr hides the count,
  though a difference still makes the compile fail.

What it cannot see: whether the JavaScript is **right**. Identity preserves `emit.js`'s defects as faithfully
as its good output. Nor can it see a node that prints correctly and means something else, which matters as
soon as a pass reads nodes. The verifier covers part of that; the first pass has to come with execution tests.

## 9. What byte-identity costs

Each of these exists only to reproduce the present text. Most are marked `iso:` in the source.

| Compromise | Removed by |
|---|---|
| `conv.e` (an enum's spelling), `un paren`, `bin.raw`, `store.chr`, `copy.call`, `tee.bare` | printing one canonical form |
| A float converted to a type below 32 bits is not narrowed | fixing the conversion, with its own test |
| Lowering visits operands in `emit.js`'s order, since that numbers frame slots (temporaries are numbered from the finished text, by both: `numberTemps`) | placing slots after lowering |
| Frame slots are placed during lowering; a pass cannot remove one | symbolic slots, placed last |
| `gaddr` holds a number | keeping only the symbol, when a linker exists |
| The printer tests its own text for `_fp`; `poolTemps` and the 8086 register prelude scan lines | computing them from nodes |
| State shared with `FunctionEmitter` | moving placement into lowering when `emit.js`'s body is deleted |

## 10. Passes

`compile.ir: { passes: [...] }`, or `PRISM_IR_PASSES=a,b` (empty for none), chooses them; `DEFAULT` in `index.js` is what runs
otherwise. A pass is a function of the plain data, in its own file, and may not change what a program computes, its
roundings included.

| Pass | What it does | What it takes for granted |
|---|---|---|
| `unroll` | a `for` that always runs the same few turns (8 at most) is written out, a copy of its body for each | nothing: what it cannot count, or copy, stays a loop |
| `inline` | puts a small function (no loop, no branch statement, no string) in place of its direct calls, across units; its frame becomes part of the caller's | that nobody replaces the function from outside: `program.F[name] = …` on one that was inlined **throws**, and `compile.keep: ['name']` leaves it a function |
| `blocks` | a record assigned, `memcpy`/`memmove` of a constant size, `memset` to zero of a constant size, `strcpy` of a literal: up to 64 bytes, loads and stores instead of a call | that a string literal is no longer than the one the program was compiled with. Off where an address may be a device's, and in real mode |
| `scalars` | a local object whose address is only used to read and write it becomes one variable for each part | that an address made from one object is not used to reach another; a part read as two kinds, a volatile one, one at an index not known here stays in memory |
| `conversions` | drops a conversion of a number that is already what the conversion returns; rounds a float parameter once, on entry, and cuts a char or a short one there | the range of every JavaScript number the printer can write for a node, through shifts, masks, sums and remainders |
| `reuse` | keeps a value just read from memory, or just stored, in a variable instead of reading it back | that no store, call or jump in between may have changed those bytes. Types say nothing about it: programs pun. Nor do objects' bounds: an address belongs to an object only where its distance is known and lands inside it; a global's place and the frame's are apart |
| `stores` (not on by default) | does not make a store that a later store covers, with nothing between that may read its bytes, within statements that run one after another | that a load of an unknown address, a call, an assembler statement or anything not a run of steps reads everything; a place of another base may be any but the frame's and a global's. It removes 5 of Doom's 4,037 stores and 2 of Quake's 5,840 (2026-12-31): after `scalars`, a store that is overwritten unread is rare, and the same count with its barriers lifted (an unsound bound) is 31 and 32 |
| `ranges` | `c >= '0' && c <= '9'`, `c < 'a' \|\| c > 'z'`, or the same with `&` and `\|`: one unsigned comparison of `c - '0'` | nothing: the ends are constants and the value is one variable |
| `tables` | a `switch` whose every arm returns a constant, or gives one to the same variable, is a load from a table; three equalities or more of one value, joined by `\|\|` (or `!=` by `&&`), are a bit of a mask | nothing: a number in the range without a case and without an answer leaves the switch as it was |
| `sse` | the SSE instructions of a Visual C++ `__asm` block work on variables, one for each lane, instead of on the register file; moves and shuffles cost nothing | that no function called from the block reads or writes the registers unseen: a `call` ends the run |
| `registers` | the general registers, the flags, the MMX registers and the x87 stack of a Visual C++ `__asm` block are variables, instead of fields of objects; a flag nothing reads is not worked out | that the MMX registers are read by no one else while a function that calls nothing runs; a function that calls anything leaves them in the machine |
| `halves` | a 64-bit parameter or result crosses a direct call, or one through a pointer, as two int32, not as a BigInt | nothing: whoever calls or is called otherwise goes through an adapter |

They run in that order, each feeding the next: a C++ operator inlined leaves a temporary, the temporary becomes variables.

A subscript is followed through integer arithmetic: `c[i*n + j]` is the same place twice if `i`, `n` and `j` are the same, and a constant's
distance from `c[i*n + j + 1]`; one that cannot be followed (`t[x / 3]`) may be anywhere: `t[i]` past `t`'s end, or `g1 + (g2 - g1)`, is another object on the machine
(tests/ub/provenance.c), so only a place whose distance is known is taken to be in the object it was made from. Where the two ways of an `if` meet with different values known for one
address, one variable set at the end of each way holds it, if it is asked for.

`reuse` also works round an **innermost loop**. A fact that holds on entry and at the end of every turn holds at its head; where the
value moves (`out[i] += x`), a variable carries it. Where the address is itself read in the loop (`v[i] += x` on a C++ vector: the
store might change the vector's own pointer) nothing can be known at the head, so the loop keeps the address it last stored
at with the value, and compares. No assumption about types is made, and none is needed: on spectralnorm, reading the vector's
fields again costs nothing measurable, reading the sum back costs half the time.

`sse` takes the instructions with nothing but assembler between them as one run: the register file is read when it starts and
written when it ends. A lane is a number, plus its bits when it is a NaN (JavaScript does not keep which one), plus its bits
always where a bitwise operation or a move wants them; only what is asked for is worked out. Debris' two skinning loops go from
582 to 45 ns a vertex and from 860 to 105, exact to the bit. Writing the registers back is a sixth to a third of what is left.

`unroll`, `inline` and `scalars` make a small object handed from function to function cost nothing, as `_mm_madd_pi16(a, b)`
does, a union passed twice and returned. Unrolled, its loop over the lanes is a subscript that is a number; inlined, its records
have no address outside; and `scalars` keeps bytes read as integers of two sizes in one variable for each 32-bit word. A blur
written with MMX intrinsics goes from 427 to 28 ns a pixel, which is what the same blur costs written lane by lane, and
.kkrieger makes its textures in 6 s instead of 30. Visual C++'s assembler in a function stops none of the three: what it names,
by its distance in the frame, stays in memory.

`blocks` writes `$c48(d, s)`, a function of one size that V8 puts in place of its call, which it cannot do with a loop whose count it
does not know, nor with `copyWithin`. It reads its whole source first, so an overlap is a memmove's. It runs before `scalars`, for which
`memcpy(&bits, &f, sizeof f)` is then a copy like any other. Dhrystone takes 295 ms instead of 404; Doom 3 keeps 1871 calls of 9572, in
1.9 % less text, CPython 400 of 1360.

`ranges` takes 5 % off CoreMark, whose state machine asks of each character whether it is a digit; QuickJS has 142 such places and Perl
220, with no change measured on QuickJS. **Priced on CoreMark by hand and not written**, each generic and each of no use there: a condition
turned into a mask (slower by 7 %: V8's branches were well predicted), a product taken out of the matrix loop, the counters of the state
machine kept in variables. clang 24 also knows a bit-by-bit CRC and puts a table of 256 in its place, a tenth of Emscripten's
time there; of 35 874 files in the corpus, CoreMark's is the only such loop that is not run once to fill a table.

`tables` keeps its tables in typed arrays of the module, out of the program's reach. On a loop that does nothing else, a switch of 16
constants goes from 8 to 1.2 ns when its values follow no pattern, and from 2.2 to 0.8 when they do; four equalities on ordinary text from 1.1 to
0.8. It finds 126 places in Perl, 40 in CPython, 34 in QuickJS, 2 in Lua, and **no whole program measured has changed speed**: QuickJS's ten
small benchmarks, CoreMark and Dhrystone are where they were.

`registers` works on the text the translator wrote for each instruction, by the rules at the head of the file. Flags go
backwards through each run, the ones read by any run before it sets them, or by a jump, being live at the end of every run. On
the x87 stack, what a run pushes has a variable until the run ends or an instruction looks at the stack itself; the push still
finds a register in use, as the processor does. In Debris: a 16.16 product goes from 48 to 4 ns (half of it from the translator,
which made it of two BigInts), a quotient from 39 to 5, a float to an integer from 27 to 7, the blur's loop from 80 to 46. The
demo loads in 41 s instead of 66 in Chrome.

`halves` gives a function with a 64-bit parameter or result a second entry, named by its signature: `f$$su_s(a, a$h, b, b$h, c)`
returns the low half and leaves the high one in `$h64`. The body is there; `f` makes the BigInts for whoever holds some. A caller writes the
signature it sees, so nothing has to be known of the other unit: a name nobody defined becomes an adapter at the end of the module, and a
function found by address carries its entry as a property. A crossing goes from 77 to 10 ns. QuickJS, whose every value is 64 bits, runs ten
small benchmarks 3.1 times faster (1.8 to 5.9), Lua seven of them 1.2 times (1.0 to 1.7). Calls with variable arguments keep
BigInts for those, in memory; a function with assembler, or nested in another, is called through the adapter.

All but `unroll`, `inline`, `blocks`, `ranges`, `tables` and `halves` have a twin, `scalars-check`, `conversions-check`, `reuse-check`, `sse-check` and `registers-check`, that changes nothing and **asserts** instead (`stores-check` makes the stores it would remove, of other bits, so that a read it missed prints another number): the conversion is
made and compared, the memory is read and compared. Any program is then a test of the pass:
`PRISM_IR_PASSES=unroll,inline,scalars-check,conversions-check,reuse-check,sse-check,registers-check node tools/gates.mjs quake2 lua`. gcc's torture suite and the programs whose
pictures are compared have run that way.

Measured on Debris' synthesiser in Chrome, 10 s of music, the same bytes: 12.6 ms a block without a pass, 7.7 with
`conversions`, 6.7 with both; 6.8, 6.4 and 6.0 under `--no-turbolev`. The JavaScript of Doom 3 and Quake II is 11 % shorter.

Not implemented, in order of expected value:

1. `reuse` round a loop that holds another, and against a store through an unknown pointer when one side is a frame slot whose
   address is not taken; a store that every turn of a loop makes again, made once after it.
2. **Common subexpressions**: an address worked out twice in one statement.
3. **Assembler as nodes**: MSVC MMX, x87 and integer code, and Borland's, join the surrounding C instead of going through `$x`/`$r`.
4. Another printer (WebAssembly) from the same nodes.

## 11. Stages

Sizes are lines of source to write, not durations.

| Stage | Content | Size | Risk |
|---|---|---|---|
| 1. Merge, off | `gate-ir` in the suite; shadow mode on the compiler's gates | done | low. Two paths to keep equal: every change to `emit.js` must be made twice, and the gate says so |
| 2. Last fallbacks | GNU asm templates, `_Complex` | done | low |
| 3. IR on by default | the largest programs compared: Blender, PHP, Doom 3, MAME, ScummVM, SuperTuxKart | done | medium: memory on the largest programs |
| 4. Freeze the string path | `emit.js`'s expression and statement half takes bug fixes and no optimisation: it is the reference the IR is held to with every pass off | since stage 3 | low |
| 5. Assembler as nodes | both translators build IR | 1,000–1,500 | high: the largest and least regular part |
| 6. First passes | unroll, inline, scalars, conversions, reuse, sse, registers: done; the rest of §10 | 150–250 each so far | identity ends here: judged by execution, one pass at a time, each with its option |

Every pass has its own switch: with all of them off the text is `emit.js`'s, so a defect is bisected by switching passes off,
and by nothing else. A function that falls back to `emit.js` is unoptimised, and is counted. Stage 5 does not block 6, because opaque instructions are barriers.

## 12. Defects found while transcribing

A bit-field's address evaluated twice, a float truncated into a `_Bool`, `a ?: b` naming an undeclared temporary: fixed in both paths
(`tools/gate-expr.mjs`). Still there: `structure.js` numbers its labels for the life of the process, so the text of a module
depends on what was compiled before it in the same process.
