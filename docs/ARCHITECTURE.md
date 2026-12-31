# PRISM — Architecture

PRISM is a **C→JavaScript compiler written in pure JavaScript, that runs in the page**. It compiles
the *unmodified source* of DOS-era games and emulators and runs them in the browser or headless in Node.

A binary recompiler or emulator runs a program's **x86 binary**; PRISM compiles its **C source**.
The real difference is what each one needs: a binary approach needs a binary and no source, PRISM
needs published source and no binary. Doom qualifies for PRISM because id released the Linux tree;
a program whose source was never published is out of PRISM's reach, and one that ships only source
is PRISM's.

> New here? Read this file, then [TESTING.md](TESTING.md) (the oracles — read before writing any
> code that makes a claim about C), [ROADMAP.md](ROADMAP.md) (the task menu) and
> [COMPAT.md](COMPAT.md) (what runs today). Keep them updated when the design changes.
>
> `COMPILER.md` and `RUNTIME.md` are deliberately absent until the code they would describe exists.
>
> **Where this file stands.** Everything below is either measured or marked as not built. The
> sections that describe a mechanism describe one that exists; the two places where the original
> plan is still a plan — the IR and its optimiser — say so in those words rather than in the present tense.

## The bet

PRISM moves the compatibility boundary from the *game* to the *library*: it supplies libc, the DJGPP
layer, Allegro, Xlib, svgalib, the Win32 SDK and MGL in JavaScript, and the game compiles as it
shipped. Nothing in the game's tree is edited; build-time switches the tree already has (`id386=0`,
Heretic's `#ifndef __WATCOMC__`) are configuration, not modification.

**Do not overstate this against Emscripten.** "You would have to port the game" is the weak form of
the argument and it is partly false: Emscripten ports SDL and X11, and it has two answers to the
synchronous main loop that are not `emscripten_set_main_loop`. An earlier version of this file rested
its whole case on that call, which was a fair description of 2015 and is not one of today.

> ⚠️ **Everything in this comparison is from knowledge, not from measurement.** Emscripten has
> been run here only by `tools/bench-compare.mjs` (since 2026-10-16: emcc 6.0.12 at -O2 on six
> Benchmarks Game programs, Dhrystone, Whetstone and CoreMark, compile time, run time and size, for the comparison page); nothing below
> -- Asyncify, its yield points, its cost -- has been built or measured with it. Every other number
> in these docs has an oracle behind it; this section has none, and a claim about a toolchain feature
> we have not run is exactly the kind of thing that should be labelled rather than asserted. Treat it
> as a statement of what would have to be tested, not as a result.

**Asyncify** instruments the compiled code to unwind and rewind the call stack, saving locals to a
side stack — so the loop keeps its shape and is not turned into a callback. But the *instrumentation*
is what is automatic; the **yield point is not**, and where it lands decides whether the game's source
is touched:

* if the loop already calls something the host implements — a blit, an event read, a clock — that
  import can be declared async and the yield lives in the **shim**, leaving the game's source alone.
  That is the same place PRISM yields;
* if it does not, `emscripten_sleep(0)` goes **into the loop**, and that is a source edit.

It also costs: instrumenting every function on a path that might unwind grows the code and slows it,
which is managed by hand-listing functions (`ASYNCIFY_ONLY`) — i.e. by knowing the call graph.

**And the answer that is closer to ours than Asyncify is:** `-pthread` with `PROXY_TO_PTHREAD` runs
the program on a worker, where its loop may block, leaving the main thread free. No source change at
all, and structurally what PRISM does. Any honest comparison has to start there rather than at
`set_main_loop`.

**The symmetric admission, because it is the same dependency:** PRISM also needs a call to hook. A
loop that never re-enters the runtime is invisible to it — see *Waiting* below, where this is stated
in its own right, and note that MAME needed an explicit `--safepoints` for exactly this reason.

So the honest differences are narrower than "no porting", and they are these:

* **The platform layer itself is compiled, not replaced.** PRISM builds id's own `sys_dos.c` +
  `vid_vga.c`, `vid_x.c`, `vid_svgalib.c`, `vid_sunx.c` and `vid_win.c` + MGL — five platform layers
  of one engine, as shipped, including a SunOS one nobody had ever built. The usual port swaps that
  layer for SDL; here it is the thing under test.
* **And the five are asserted to agree.** `tools/gate-pixels.mjs` renders the same demo frame on DOS,
  X11, Win32 and svgalib and requires the pictures to be **identical** — 64,000 pixels and 768
  palette bytes, modulo one documented palette remap that WinQuake performs on itself. No port
  workflow makes or checks that claim.
* **There is no build step.** The compiler is in the page: the browser fetches 430 `.c` files and
  produces 1,052 functions and 1.85 MB of JavaScript in **666 ms**. No toolchain, no artefact, no
  cache to invalidate.
* **Every layer has an external oracle**, and the invariant is *zero wrong answers*: a construct
  PRISM cannot compile is a named refusal, never a silent miscompile. See [TESTING.md](TESTING.md).

**Emitted output is JavaScript, not WASM** — readable emitted
code plus the browser's own JIT, and readability as the primary debugging lever. The IR is kept
backend-agnostic anyway, so the decision can be revisited on a measured number rather than an
intuition.

**PRISM is not a JIT, and "dynamic" is no longer the word for it.** The original plan was: compile a
function at its first call, re-emit it once hot, specialise on observed facts -- the real target of a
function pointer, the real alignment of a pointer, a global written once. That job is already done,
one level down, by the JavaScript engine PRISM emits for: it compiles lazily, re-optimises what is
hot and speculates on what it observes. A PRISM-level tier would do it again with less knowledge of
the machine. What the engine cannot see is C's memory semantics -- aliasing, alignment, a local that
never escapes -- and that is STATIC knowledge, because PRISM always holds the whole program: it
belongs to an optimiser over an IR (ROADMAP P13.2). What exists and is measured today is one
link-time decision of that kind: **direct calls** (P2.1), worth **2–2.5×**. Profile-guided
re-emission stays possible, to be taken only on a measurement the static pass cannot match. The
short description is "a C compiler that runs in the page, with no build step".

## Target ABI

**Two of them, and the model is a value rather than a module-scope constant.**

**i386 System V, flat 32-bit (DJGPP)**: one address space, 32-bit pointers, no segmentation, no far
pointers. `long` is 4 bytes, `char` is signed.

**16-bit real-mode DOS** (`dos16` small, `dos16m` medium, `dos16l` large): `int` and a near pointer
are 2 bytes, alignment stops at 2, there is no `long long` — Borland C89 had none — and
segmentation is real. The size of an enum is the compiler's rule and not the model's, so it is a
target option: Watcom sizes one by its constants, Borland makes it an `int` by default
(`compile.enums`), and each target states which compiler built it. `far`, `_seg` and `huge` are pointer kinds the parser and the
emitter both carry. DGROUP sits at linear 0 so a near pointer IS its linear address; far objects
live above 0x10000; the low megabyte is reserved, so the interrupt vector table at 0 and the EGA at
0xA0000 are the addresses the program expects.

Guest memory is one `ArrayBuffer` either way. The exact layout rules — including the ones that are
not what the manuals suggest — are in [`src/sema/abi.js`](../src/sema/abi.js) and documented in
[TESTING.md](TESTING.md); the i386 rules are pinned against gcc, the 16-bit ones against Open Watcom
in the same container and against Borland C++ 2.0 itself under DOSBox-X.

Language scope: **C89/C99 + the GNU extensions real code uses**. No C++, which puts modern MAME out
of scope and MAME 0.1 (C89) in it.

## Pipeline

```
cpp/       preprocessor — translation phases 1-4, exact
lex/       pp-tokens -> C tokens
parse/     C89 + C99 + GNU -> AST
sema/      types, scopes, layout per ABI model (abi.js), constant folding
opt/       EMPTY — planned: escape analysis, mem2reg, GVN, alignment inference, inlining, LICM
backend/   emit.js (parameters, frame, and the literal emitter kept as a reference) + flatten.js.
ir/        a function's body: typed AST -> IR -> JavaScript (docs/IR.md), with the optimisation passes.
asm/       the program's OWN assembly, translated from its SOURCE, never emulated:
           borland.js (Borland inline `asm` interleaved with C), tasm.js + tasm16.js + tasm-link.js
           (whole TASM modules), pragma-aux.js (Watcom routine bodies), nasm.js + x86.js, omf.js
           (object files read as data). Anything outside each subset is refused BY NAME.
link/      symbols, static placement of globals, the function-pointer table
runtime/   libc, malloc, setjmp/longjmp, math, printf
env/       djgpp/ (dpmi, pc.h, farptr, movedata) - allegro/ - posix+xlib/
host/      bridge to an x86 emulator's devices (vga, bios, dos, vfs, keyboard)
```

## The six hard parts, and the position taken on each

**1. Memory model — the whole of the performance story.** One `ArrayBuffer` (a
`SharedArrayBuffer` in the page, so it can watch the program's memory), pointers are 32-bit byte
offsets into it, and every load and store goes through one little-endian `DataView`
(`D.getInt32(p, 1)`), with a `Uint8Array` beside it for bulk copies. But **not everything lives in the heap**: a scalar local whose address
is never taken lives in a JS `var` and never touches memory. That single distinction is the
difference between ~3× and ~30× off native. A shadow stack serves only what genuinely needs one:
`alloca`, address-taken locals, varargs, `setjmp`, structs passed by value.

**2. ABI layout — non-negotiable.** Game code `memcpy`s WAD/ROM bytes straight into structs and
reads fields by offset. One wrong pad byte does not produce a clean error; it produces corrupted
sprites. Gated from day one — see [TESTING.md](TESTING.md).

**3. Function pointers.** A table mapping stable integer addresses to JS functions, so comparison,
casting to `int` and storage in a struct all work. Doom's `void (*think)()` and MAME's opcode tables
depend on it. A function's address is a tagged index into that table (`0x7000_0000 | index`), so it
can never be mistaken for a data pointer. A lever for later: an inline cache at a hot indirect call
site — precisely what a recompiler working from x86 cannot do.

**4. Type punning, unaligned access, `volatile`.** Because every access is a `DataView` call at a
byte offset, `*(int*)p` is one `D.getInt32(p, 1)` whatever `p`'s alignment, and reading a `float`'s
bits through a union is the same bytes read with another getter: no special case either way. Not yet
done: proving a pointer aligned (from the IR's optimiser, P13.2, which does not exist yet) so that
the access could become a typed-array index, `HEAP32[p >> 2]`. A platform that maps devices into
memory -- DOS's `0xA0000` window as a planar VGA's four planes, a VESA bank -- compiles with
**paged** memory (src/env/memmap.js): every access then goes through a one-line address translation,
`D.setUint8(xw(a), v)`, and a target that does not ask pays nothing.

**5. Bit-exact `float`.** `Math.fround` on every `float` store and operation — Quake's float bit
tricks depend on it. `double` is native. **`long long` is a `BigInt`, not a pair of i32s** — the plan
called for pairs and tier-0 chose correctness instead: BigInt is right by construction, arbitrary
precision plus an explicit truncation, and lowering it to i32 pairs is P0.5c, deliberately not
started because the cost has never been quantified.

**6. `setjmp`/`longjmp`.** `longjmp` throws a token; `setjmp` turns its caller into a restart loop
with saved state. Applied only to functions that actually call `setjmp` (Quake's `host_error`,
Doom's `I_Error`), never globally.

## One literal emitter, and where optimisation will live

It was **measured** in an x86-to-JS recompiler that compile cost tracks emitted *source volume*, not
function count (Turbo Pascal: 151 blocks were 96.6% of 10 MB of emitted JS; 54% of one block was the inlined memory path).
A C compiler over Quake's 128 `.c` files hits that wall immediately, so the emitter is compact and
LITERAL: memory access through short helper calls, every integer operation in its canonical form,
`long long` a BigInt rather than something clever. It is called tier-0 in the code for history.

Optimisation, when it comes, is a STATIC pass over an IR of the whole program (ROADMAP P13.2) --
unboxed locals, memory access specialised where aliasing and alignment are proven, calls made direct
-- not a runtime re-emission of hot code, for the reason given under *The bet*. The invariant is
borrowed from an x86 recompiler's region fuzzer: optimised and literal output must produce identical state,
every pass gets a `PRISM_NO*` kill-switch, and every gate must pass with each switch on and off.

⚠️ **Status: the literal emitter only**; the IR and the optimiser do not exist. The measured
consequence is in *Numbers* below.

## Determinism

No `Math.random`, no `Date` in the compiler or the runtime's decision-making. The same input must
yield byte-identical emitted code and byte-identical program state — that is what makes fingerprint
gates possible at all. Keep it that way.

## Running in a browser: observing a guest that never yields

A C program's main loop is synchronous. MAME 0.1 spins inside `run_machine` until a key says stop;
Quake spins in `Host_Frame`. There is no moment at which a browser could paint.

Two answers exist and it is worth being precise about both. Emscripten's original one is
`emscripten_set_main_loop` — rewrite the loop, which is the source modification this project exists
to avoid — and its second one, **Asyncify**, does not require rewriting anything: it instruments the
code to unwind and rewind the stack at a yield point. So the problem is solved there too, at the cost
of that instrumentation on every path that might unwind.

PRISM's answer inverts the direction. The guest runs in a **Web Worker** over a
**SharedArrayBuffer**, and the page **observes the guest's memory** while it runs:

```
  page (main thread)                    worker (the guest)
  ─────────────────────                 ──────────────────────────
  rAF: read pixels ──────┐              compileProgram({shared:true})
  keydown: write keys ───┤              installOSD({publish, keys, onPresent})
  timer: bump ACK ───────┤              prog.run()   ← blocks until main() returns
                         │
                    control block (2 KB SAB)
              geometry · palette · frame · keys · ACK/STOP/PAUSE/SPEED
```

- **Display** is a read of guest memory at whatever instant the page paints. Nothing is copied and
  nothing is double-buffered — a double buffer would need the guest to yield, which is the one thing
  it cannot do. A torn frame is possible and accepted: it shows as a tear, never as corruption.
- **Pacing happens inside the guest's own present call** (`osd_update_display`), against the guest's
  **own clock**. Blocking there is indistinguishable, to the program, from running on a slower
  machine, and it is the only place a program tells you it has finished a frame.

  The first design got this wrong in a way worth recording: the guest was allowed to run N frames
  ahead of an acknowledgement the page published once per paint. The game was unplayable, because its
  speed became whatever rate the browser felt like waking a timer at — about 125 fps in a foreground
  tab, 8 fps in a background one, and a hard deadlock at frame 2 when `requestAnimationFrame` stopped
  firing altogether. **A display's refresh rate is not a clock.** The program declares its frame rate
  (MAME's drivers carry `frames_per_second`); the guest sleeps until its next frame is due; the page
  is not involved. Measured after the change: a steady 60.0 of 60 fps, in a hidden tab.

  A guest that falls behind **resyncs instead of catching up**. Repaying a frame debt at full tilt is
  the fast-forward glitch every emulator with a naive frame timer has.
- **Keyboard** is one shared byte per PC set-1 scan code, plus a **latch** so a brief tap survives
  long enough to be sampled. See [TESTING.md](TESTING.md) for what that number was measured against.

### The PC's low megabyte is real

The guest image reserves its first megabyte for the machine, not the program: the BIOS data area at
0x400, the VGA graphics window at 0xA0000, the 80x25 text buffer at 0xB8000. Statics start at 1 MB.

This is how DJGPP itself works — a program reaches video memory at linear 0xA0000/0xB8000 through
`_dos_ds` and `sys/farptr.h` — so those have to *be* those addresses for such code to compile
unmodified. It costs one megabyte of a 256 MB address space.

What it buys is that the host renders by reading guest memory and cannot tell how the bytes got
there. `printf` goes through `src/env/console.js`, which writes characters and attributes into
0xB8000 and keeps the cursor at 0x450/0x451 — the real format, the real place. A program that pokes
video RAM itself lands in the same cells and needs nothing added. Had the console shipped text to the
host as strings instead, those two cases would have been different code paths and only the first
would ever have worked.

Precise about the limit: this is the memory layout and the semantics of writing to it, not an
emulated VGA. There is no CRTC, no attribute controller, no mode setting yet. It is the part programs
actually depend on, and the foundation the rest can be added onto.

### One surface, two modes

A DOS program prints a banner and then goes graphical, on one screen. The shell shows it that way: an
80x25 text mode until the program creates a display, its framebuffer while it has one, and back to
text if it closes it. Text is drawn with the **IBM VGA 8x16 ROM font** (`assets/`, extracted
graphically from DOSBox) — one pixel at a time into an ImageData. Canvas `fillText` was tried first and is not good enough: a proportional
fallback drifts, ASCII drawings stop lining up, and CP437's box-drawing characters — which every DOS
program's UI is made of — do not exist in a web font.

The shell's own reporting — compile timings, stubbed headers, functions it could not emit — stays in a
side pane, because a DOS screen never showed "894 functions in 700 ms".

### Two kinds of keyboard, because programs ask two questions

Which keys are **held** (one byte per scan code, polled every frame by a game) and which characters
were **typed** (an ordered queue, read once each by `getchar`). A PC BIOS draws the same line — a
scancode path for INT 9h, a `(scan, ascii)` queue for INT 16h — and for the same reason: answering the
second question with the first reports Enter as pressed for as long as the finger is down.

Until the queue existed, `getchar` returned EOF, so MAME printed "Press <ENTER> to continue." and
carried straight on. The program asked a question and ignored the answer — which on screen looked
like the prompt appearing for no reason. It now blocks in the worker on `Atomics.wait` until a
character arrives, with a timeout so Stop can still reach it.

### The visitor's language, calendar and keyboard

A program in the page meets the visitor's locale in three places. Each is decided once, in one place,
and the Node gates never see it: they stay on a fixed date, UTC and US key positions, so a run is
reproducible.

| What | Default (gates, Node) | In the page | Where |
|---|---|---|---|
| **Language** of a program that can be told one | its own default | the first of the browser's languages the program knows, passed as its switch, unless the arguments name one | a descriptor's `language` (`flag`, `codes`); `web/app.js` `withLanguage` |
| **Date and time zone** | `time()` is 1997-01-01 plus the program's seconds; local time is UTC | the real date and the browser's zone, summer time included: `localtime`, `mktime`, DOS `INT 21h AH=2Ch`, Win32 `GetLocalTime` | `M.wallClock`, `M.utcOffset`, `M.isDst` (`src/runtime/runtime.js`), set by `web/worker.js` |
| **Keyboard** | a key is its position on a US keyboard | the same, unless the visitor picks *keys: your layout* | `src/env/scancodes.js` `keyNames` |

**Language.** Beneath a Steel Sky's CD holds its text in seven languages, and ScummVM 0.6.1 picks one
with `-q`. `web/programs/scummvm.json` maps the browser's languages to those codes, so a French browser
gets `-q fr`. A language the data lacks falls back to English with a warning; a browser language the
program does not know adds nothing. Other demos are one language each: the language of their text is
the language of the archive.

**Text versus position.** Typed text always follows the visitor's layout, as `KEYB` made DOS do: the
BIOS queue `getchar` and `INT 16h` read, and SDL's `unicode`. What a program names a KEY by -- an X
keysym, an SDL symbol -- is the key's position by default, because game controls are laid out by
position: on AZERTY the Z key is still "w" and the number row still "1". With *your layout*
(`?keys=typed`) it is what the layout typed instead, as a real X server or SDL set to that language
answers: letters right in a Quake console, and the number row "&", "é" as French players knew it. A
release keeps its press's name, so press and release still pair. Games that read scan codes
themselves (an INT 9 handler, Allegro's `key[]`) get positions in both modes, as they did under `KEYB`.

Win32's `TranslateMessage` posts no `WM_CHAR` yet, so a Win32 program reads keys and no text. The C
library keeps the "C" locale on purpose: a French one would make `strtod("1.5")` stop at the comma.

### Genericity that is structural, not asserted

The page knows nothing about any program: it compiles C, paints an 8-bit indexed framebuffer at
whatever size the guest asked for, through whatever palette the guest built, forwards scan codes, and
passes the argument string to `main` as `argv`. Programs are **data** — `web/programs/*.json`,
discovered at start-up, never listed in the page's code — plus a platform layer under `src/env/` if
one is needed.

That claim has since been stress-tested rather than asserted: the shelf now carries MAME 0.4, Quake
on four platform layers, Quake II, Doom, Heretic, Hexen, OpenDUNE, Lua and PuTTY, and the page's code
names none of them. A plain-C89 Mandelbrot with no platform layer and no data files is still there
for the same reason it always was — so that "the shell is generic" is a claim something can falsify.

`src/` contains no Node imports, so the browser loads the same modules the gates do — there is no
build step to drift.

## Waiting: the guest blocks, and that is correct

A DOS program of this era waits by polling. MAME 0.1 alone contains

```c
do { curr = uclock(); } while ((curr - prev) < UCLOCKS_PER_SEC/drv->frames_per_second);
while (osd_key_pressed(OSD_KEY_P));            /* wait for key release — three of these */
do { key = osd_read_key(); } while (...);      /* and Allegro's readkey() blocks */
```

**Blocking the worker is not the problem.** The guest is synchronous C; when it waits it has to be
stopped, and it is not the UI thread. The three real problems are spinning (a core at 100% to wait),
being un-interruptible (Stop must reach a waiting guest), and a frozen screen with no explanation.
The last one is answered by the architecture already: the page reads guest memory, so a blocked guest
still shows its last frame — and MAME calls `osd_update_display()` inside `displaytext()` before it
waits, so "PAUSED" is on screen before it stops.

Everything that waits goes through one primitive, `makeParker` in `src/env/webhost.js`: park on an
atomic, wake on a host notify or a timeout, check STOP every time. The timeout is not a convenience —
a guest parked after the page has gone would otherwise wait for ever.

Two shapes of wait, handled differently:

- **Blocking services** — called once, expected to wait: `getchar`, `osd_read_key`. They park until
  the keystroke queue is non-empty. Note that a stub answering *instantly* is not a neutral stub when
  the caller's loop assumes it waits: `osd_read_key` returning 0 made MAME's pause menu spin for ever.
- **Polled services** — called in a loop: `uclock`, `clock`, `osd_key_pressed`. These cannot block on
  the first call, so `installSpinDamping` counts consecutive calls to one service **with no frame
  presented in between**. In normal play `osd_key_pressed` is asked a dozen times a frame and the
  frame counter moves; inside a release-wait it is asked thousands of times and nothing moves. That
  distinction needs no knowledge of the loop.

### Safepoints: making a loop observable when it calls nothing

Spin damping counts calls, so it only works on a loop that makes them. `while (osd_key_pressed(k));`
makes none: `osd_key_pressed` is the game's own C reading Allegro's `key[]` array straight out of
memory. Nothing crosses a boundary, no profiler can see it, and — the part that matters — **no host
code runs at all while it spins**, so the byte it waits for can never change. The loop is not slow,
it is unreachable.

A safepoint is two operations emitted on a loop's **back edge**
([`emit.js`](../src/backend/emit.js), `#safepoint`):

```js
if(--M.spBudget<0)M.sp_(id);
```

* **A budget, not a call.** The common case is a decrement and a compare that never leaves the loop.
  The default handler only refills — `sp_(_id) { M.spBudget = 1<<30; }` — so a build that instruments
  and installs no handler pays the two operations and nothing else.
* **Every safepoint is named.** `mod.safepoints[id]` is `functionName#n`, so the id that fired says
  which loop fired it.
* **Off by default, and chosen per program.** It is a compile option (`--safepoints` in the tools,
  `"safepoints": true` in a `web/programs/*.json` descriptor, next to a `safepointsNote` saying why
  that program needs it). Six programs ask for it today: MAME 0.1, 0.2 and 0.4, Heretic, Hexen and
  OpenDUNE. Doom and both Quakes do not, and their descriptors say so by omission.

**Two modes: every edge (`true`) and `'lean'`.** With `true` the count of back edges is part of the
program's clock — `src/env/pcirq.js` turns edges into PIT microseconds and `tools/raven.mjs` counts
them for a deterministic tic — so every edge stays instrumented and its emitted code is unchanged.
`'lean'` (`countedFor`/`countedWhile` in emit.js) drops the check from a loop proved to end on its
own: `i < B; i++` (and its mirror, and `<=`/`>=` a constant short of the type's end, and that test
as one conjunct of `&&`, and `while (i < B) { ...; i++; }` with no `continue`), where i and B are
register locals the loop never assigns and i is at least as wide as the comparison. Such a loop
charges its trip count to the budget once, on entry, so a handler that refills N still sees about N
iterations of work per call, and a long loop yields *before* it starts — but not during it.

What lean does *not* do is skip loops that make calls, the old P2b.1 idea: a call is not a yield.
Jump 'n Bump's `while (key_pressed(1) == 1) dj_mix();` calls two functions and still waits for a
byte only a handler writes; spin damping wraps only the services a descriptor names. Measured on
an M1 Pro, best of 3, run time over the same build without safepoints: fannkuch-redux 10 1.47× →
1.13–1.18×, nbody 1.07× either way (its bound is a frame-slot parameter, refused), mandelbrot
1.15× → 1.02×, spectralnorm and an integer kernel 1.0×, the Z80 core 1.06× → 1.01×. A budget held
in a module variable or a typed-array cell instead of `M.spBudget` was measured too and is slower
(spectralnorm 583 → 1009 ms), now that M is a fast object. Held by `tools/gate-safepoint.mjs`.

**What the handler is for — three uses, each one measured before it was written:**

| use | where | what it does |
|---|---|---|
| deliver an asynchronous event | Heretic, Hexen, OpenDUNE | these games take their time from a **timer interrupt** and then wait for it in a loop of their own. `tools/raven.mjs --safepoints` drives the interrupt from the safepoint, because that is the only place an asynchronous event can reach a program sitting inside its own C |
| refresh state the program reads directly | MAME | `key[]` is written here, which is **what a real Allegro does** — from a keyboard interrupt. The faithful answer, not a workaround |
| name the loop that is spinning | `tools/find-loop.mjs` | samples the id and reports the loop. It is what found the MGL stretched-blit freeze, which looked like a hang while the renderer was running |

**The budget is not a sampling rate.** In the page it is 200,000 iterations, and the worker says why
in those terms: it is *how many loop iterations a program may run before the outside world is allowed
to change under it*. A millisecond of iterations is far below any latency a person can feel.
`raven.mjs` uses 20,000 (`--budget`) because it is also counting.

**What it costs, and what is not built.** A decrement and a compare on **every iteration of every
loop** — a cost measured elsewhere as real on emitted-code speed, which is why this is opt-in rather
than always on. And the general form is still only a form: the same mechanism with a different
handler would let Stop interrupt a `while (1);`, and that handler is not written. Today the recourse
for a program with no safepoints is terminating the worker.

> **Against Asyncify, since the comparison is made above.** Asyncify's yield point needs a **call** —
> an import declared async — so it cannot yield on a loop back edge either. A safepoint *manufactures*
> the hook where the program offers none, which is strictly more general. The two honest caveats are
> that it is off by default, and that it is not free.

**The alternatives are a roadmap section of their own** — [P2b](ROADMAP.md), five rows under one
constraint worth restating here: **nothing in JavaScript can preempt.** No signals, no guard page to
unprotect, no way to interrupt a running function; a worker can be killed, not interrupted. So every
answer is cooperative and the only question is where the cooperation is paid. The two most promising
are instrumenting **only the loops that contain no call** — a loop that makes one is already visible
to spin damping, so most of today's per-iteration cost buys nothing — and writing the guest's memory
**from the page**, which is what an interrupt actually does and needs no yield at all, for the cases
where the ISR reduces to writing bytes.

### The clock is real, and the program paces itself

`installRealClock` replaces the deterministic counter in the browser only. The program's own throttle
then runs at the rate the program chose (`drv->frames_per_second`), rather than at a rate declared for
it in a JSON descriptor — and the speed control works by **scaling time**, the way DOSBox does with
cycles, instead of fighting the program's loop from outside.

Proof that it is the program's clock and not the host's: with the host's fallback cap set to 1000 fps,
MAME still ran at ~58. The descriptor's `fps` is now only a bound for a program that does not throttle
itself at all.

This is where reproducibility is traded for faithfulness, so it is the browser only. Every gate keeps
the deterministic clock, and the frame-for-frame differential against a native build stays meaningful
because the clock decides *when*, never *what*.

### Threads: a worker each, one running at a time

A thread cannot be a coroutine here. The emitted code is synchronous JavaScript, so a C function
cannot be suspended in the middle of its loop and resumed later. Doom 3's async thread
(`sys/linux/main.cpp`) is exactly such a loop: it sleeps to the next 16 ms tick, then runs
`common->Async()`. So each thread gets what a suspension needs, its own JavaScript stack: a **Web
Worker** that instantiates the same compiled program a second time over the same SharedArrayBuffer
(`attachThread` in `src/compile.js`). The new instance has the same functions at the same table
indices and the same globals at the same addresses, and its shadow stack is a block of the heap.

What a second instance does NOT share is the JavaScript state of the machine: the heap's free lists,
open files, the GL context, the clock and the keyboard. That state stays in the **home thread** (the
program's main thread). Every library call another thread makes is forwarded there, with numbers as
arguments; a pointer means the same thing on both sides. Calls that only touch memory, such as
`memcpy` and the maths functions, stay local, and so do the ones that *are* the calling thread:
`alloca`, setjmp/longjmp and the C++ exception state.

**One thread runs at a time, and the home thread decides which** (`src/runtime/threads.js`). A thread
hands control back when it blocks: a contended mutex, a condition wait, a sleep, a join, or its end.
The home thread passes control on at its own blocking points, and whenever the program asks the time
(`M.pollThreads`). That second rule is how a sleeping thread wakes at its deadline while the main loop
runs. This is what makes the forwarding safe: while a thread runs, the home thread is waiting in
`threads.js`, free to serve its calls, so no library state is ever touched by two threads at once.

The scheduling also stays reproducible. Threads sleep on the guest clock, and when every thread sleeps,
the deterministic clock jumps to the first wake-up. The interleaving then follows from the program's
own calls, not from the host's scheduler, and the gates stay meaningful. The real clock is waited
for. Two threads never run truly in parallel. What the program gets is threads of control, which is
all a 2004 engine's design asks for.

In the page the **page** starts a thread's worker, not the guest's worker: a worker blocked in guest
code cannot start one of its own (see COMPAT.md, the sound server). `tools/gate-threads.mjs` holds
creation, joins, the three mutex kinds, condition queues, keys, `pthread_once`, cancellation and an
`exit()` from a thread to gcc `-pthread`. Cancellation is the exception: the oracle's qemu-user
crashes in glibc's forced unwind, so that case's expected output is written by hand. `--selftest`
removes the main thread's locking and must turn the gate red.

### Numbers, and what is left

⚠️ **Speed: three numbers, and they measure three different things.** Confusing them is how the
"~26 fps" that sat in COMPAT.md from 24 August until 9 September survived so long — see below.

| | |
|---|---|
| **Quake, in the browser, paced** | **72.0 fps** at 320x200 — and that is Quake's own ceiling (`Host_FilterTime`, 1/72 s), not PRISM's |
| **Quake, in the browser, cap removed** | **1,725 fps** at 320x200 (speed selector set to *unlimited*, after ~19,000 frames of warm-up) |
| **Quake, headless in Node** | **883 rendered frames/s** over 16,000 frames — 204 at 300 frames, 472 at 1,000, 721 at 4,000 |
| **against a native build** | **~9.5x slower than clang -O2** on MAME's Z80 core, ~10x on a synthetic mix (`tools/bench.mjs`) |

Three things that table says out loud:

* **The engine is not the bottleneck in the browser.** At 1,725 fps unthrottled, Quake at 320x200 has
  24x the headroom it needs for its own 72 fps. Whatever "~26 fps" measured in August, it does not
  describe this code.
* **JIT warm-up dominates short runs**, exactly as `bench.mjs` said: 204 → 472 → 721 → 883 rendered
  frames/s as the same run lengthens from 300 to 16,000 frames. Any perf number taken over a few
  hundred frames is measuring V8 warming up, and this project has published one before.
* **The headless and browser figures are NOT comparable and are not presented as one.** Headless
  leaves the runtime's deterministic clock in place — `gettimeofday` advances a fixed 1/35 s per
  call — so the guest's time races the wall and Quake renders every iteration; the browser installs
  the real clock and passes `+host_framerate`. Different work per frame, and the ~2x gap between them
  is **not explained here**, because nothing has measured it.

Measured with `node tools/mame.mjs --probe-polls` and the shell's own diagnostics:

| | |
|---|---|
| longest legitimate run of `osd_key_pressed` in one frame | 21 (400 frames of Pac-Man) |
| thresholds | 256 for the keyboard, 64 for the clock |
| learned wait per frame | 14.6 ms |
| per frame, while running | ~11 parks, ~265 spins |
| resulting rate | 58.8 of 60 fps, stable |

The residual 2% is overshoot at the moment the wait ends. `Atomics.wait` does not honour a
sub-millisecond timeout — asking for 0.25 ms still costs about one — so parking right up to the
deadline overshoots it, and the mechanism instead **learns how long the wait lasted last time** and
spins only the final millisecond. Chasing the last 2% is not worth more machinery than that.

What spin damping deliberately does not catch: a loop that never calls the runtime at all. Nothing
above can see it, because nothing above is called. **That case has its own mechanism — *Safepoints*,
earlier in this section — and it is built and in use**; this paragraph used to say it was waiting for something to
need it, which stopped being true once Heretic did.

Known limitation, stated rather than discovered later: a timing-**calibration** loop — one that counts
iterations per tick to measure the machine — gets cut short by damping and reads the machine as slower
than it is. Nothing in MAME calibrates. If something later does, the fix is a per-program exemption,
not a cleverer heuristic.

## Platform layers, and why they look nothing alike

`src/env/osd.js` implements eighteen functions. `src/env/quake.js` implements none — it looks three
symbols up in the linked image and publishes their addresses.

That is not inconsistency, it is the two programs' boundaries being different in kind. MAME's
`osdepend.h` is a set of CALLBACKS: the host is asked to create a bitmap, obtain a pen, present a
frame. Quake's `vid_null.c` is a BUFFER: it declares `byte vid_buffer[320*200]`, points `vid.buffer`
at it, and the software renderer fills it whether or not anything displays it — and Quake loads its
own palette and counts its own frames besides.

So for Quake the host has nothing to implement. `vid_buffer`, `host_basepal` and `host_framecount`
are ordinary globals with stable addresses, and the page reads pixels, palette and frame number
directly out of guest memory. The control block gained three fields to say where they are
(`PAL_ADDR`, `PAL_INDIRECT` for a palette behind a pointer, `FRAME_ADDR`), which any program that
keeps its own can use.

The general lesson for the next port: look for what the program already writes down before writing a
shim to intercept it.

### Nine of them now, and the shape of the boundary is the whole design

| layer | shim | what the boundary actually is |
|---|---|---|
| MAME 0.1–0.4 | `src/env/osd.js`, Allegro, SEAL | **callbacks**: create a bitmap, obtain a pen, present a frame |
| Quake / DOS | `src/env/go32.js`, `ports.js`, `pit.js`, `kbd8042.js` | **hardware**: the DAC, 0x3DA retrace, the 8042 |
| Quake, Doom, Quake II / X11 | `src/env/x11.js` | **Xlib**, 41 functions, no protocol and no server |
| Quake / SunOS | the same, plus ICCCM and the Sun keyboard's F13–F35 | a workstation client sets properties a Linux one never touches |
| Quake / svgalib | `src/env/svgalib.js` | **the console framebuffer**: 19 calls, raw scan codes, relative mouse |
| WinQuake, PuTTY / Win32 | `src/env/win32.c`, `mgl.c`, `headers-win32.js` | **a message queue and a window**, written in C because the contracts are public structs |
| Keen Dreams, Catacomb 3-D / DOS 16-bit | `src/env/borland.js`, `dos.js`, `pcirq.js`, `ega.js` | **the bare machine**: `int n`, the vector table as memory, the PIT and the 8259, the EGA's planes and latches |
| ScummVM, Tux Racer, Cube, SDLPoP, OpenTyrian, Neverball / SDL | `src/env/sdl12.js`, `sdl2.js`, `sdlmixer.js`, `sdl12-image.js`, `sdl2-image.js`, `headers-sdl12.js`, `headers-sdl2.js` | **a library of surfaces, events and an audio callback**, SDL 1.2 and SDL 2 side by side |
| GLQuake, Quake II, Hexen II, Quake III, Enemy Territory, Tux Racer, Cube, Neverball / OpenGL | `src/env/gl.js` under each window system's seam (`glx.js`, `opengl32.c` + `wgl.js`, `fxmesa.js`, SDL's GL modes in `sdl12.js` and `sdl2gl.js`), `glsl.js`, `glu.js`, `glut.js`; GLUT 3.7's shapes and GLU 9's tessellator compiled beside the program (`glut-c.js`, `glu-c.js`, generated by `tools/gen-glut-c.mjs` and `tools/gen-glu-c.mjs`), `<GL/glew.h>` as inline functions over GL (`glew-h.js`, `tools/gen-glew-h.mjs`) | **a state machine and a picture**: one GL 1.x state, two rasterisers -- gl.js's own headless, held to Mesa's llvmpipe down to its snapping and tie rules, and WebGL2 in the page, with the vertex work in a shader where it pays (P15.15); desktop GLSL rewritten as GLSL ES 3.00 |

The bare machine is the thinnest boundary of them all, and that is the point of it. A 1991 DOS game has
no library underneath it: it installs its own timer interrupt with `setvect`, reads the keyboard from
its own `int 9` handler, and writes the EGA's registers directly. So the shim is not a library, it is
a **machine** — `M.interrupt(n, regs)` answered by the handler the program itself installed, else by
a DOS or BIOS service, else a throw naming the vector and AH, because no BIOS is invented; a virtual
clock advancing one microsecond per backward branch, driving PIT channel 0 and an 8259 with real
IRQ priority; and the EGA behind 0xA0000 with its write modes, read modes and latches. Nothing here
polls in real time: the guest's own clock is what schedules an interrupt, which is why a headless run
is reproducible.

Two structural facts came out of having six rather than two:

* **A shim is sometimes better written in C.** `win32.c` and `mgl.c` are compiled by PRISM like any
  other translation unit, because their contracts are `struct`s the program reads and writes; a
  JavaScript shim would have had to reimplement the layout that `headers-win32.js` already declares.
* **A program of this era can be several shared objects** (P7.3). Quake II defines `Com_Printf` three
  times, once per module, and they do not see each other's globals. A target declares modules; each
  keeps its own external namespace, sees the main module's for what it does not define — ELF's rule
  for a `.so` against the executable — and exposes only what its own `.def` file EXPORTS.
  `src/env/dl.js` answers `dlopen`/`dlsym` out of PRISM's own symbol table, because nothing needs
  loading: it is all already linked.

Direct3D 9 (P18) is not a row yet, because no program compiled here reaches it: `src/env/d3d9.js` is
a device model on WebGL 2 for a COM layer that owns the objects and hands it bytes, and
`src/env/hlsl.js` translates HLSL to GLSL ES 3.00 with HLSL's types, `src/env/sm9.js` shader bytecode;
`gate-hlsl` and `gate-d3d9-asm` hold them to Wine's d3d9 in the oracle container. C and C++ programs written for it are P18.5.

### The four machines

The browser shell is not a program picker. `web/machines.json` names four **machines** — DOS, Linux,
SUN, Windows — because `quake:dos|x11|sun|win` are four platform layers over one engine, and nobody
sitting at the machine could tell you which build they were in. Each machine is a real terminal on
the same canvas the game uses (DOS `C:\>` with `DIR`, a `$` shell with `ls -l`, a Windows desktop
with the programs' own `.ico` files, double-click to launch); a program takes the screen, and when it
ends the shell takes it back.

## The 16-bit axis, and what fidelity means when a program can see its own addresses

Keen Dreams plays. It is compiled from id Software's unmodified 1991 C, linked against its own three
TASM modules and its own resource objects, and it reaches the world map: text screen, title, high
scores, control panel, "Loading The Land of Tuberia". Catacomb 3-D plays the same way. Both are
Borland C++ 2.0, `MODEL MEDIUM`, and neither source file was touched.

This section exists because the 16-bit work forced a sharper answer to a question the 32-bit targets
never asked: **what is it that has to be faithful?**

For a flat DJGPP program the answer is "the values". Doom does not care where its functions live;
nothing in it can observe a code address as a number. Keen Dreams can, and does:

* `id_vw_a.asm` keeps **jump tables of code labels** and dispatches through them
  (`jmp [ss:memtoscreentable+di]`).
* It stores a routine's address in a variable — `mov [routinetouse],OFFSET generalmask` — and calls
  through it later.
* It keeps **data inside the code segment**, between instructions.
* It pushes real return addresses onto a real stack, and C and assembly hand control to each other
  across it.

So an address is not an implementation detail here, it is a **value the program computes with**. If
a code label were at anything but the offset Turbo Assembler gave it, every one of those would hold
a number the real program never held, and the program would still appear to run — for a while.

**Hence the shape of `src/asm/tasm16.js`: layout FIRST, translation second.** Every instruction is
given the offset and the length TASM 2.5 gives it — not merely a valid encoding, but the same
choices:

* a forward `jmp` is three bytes, because TASM sizes it in one pass and reserves the near form;
* under `.386C` a forward conditional jump is four, `74 15 90 90`;
* `mov ax,[x]` uses the accumulator's short form;
* a code-segment variable read under `ASSUME DS:DGROUP` costs a `CS:` prefix TASM adds on its own;
* a FARDATA variable's offset is final in its own segment, so TASM writes it with no relocation and
  a small one becomes a one-byte displacement.

**And the oracle is Turbo Assembler itself.** `tools/gate-tasm-front.mjs` runs the real TASM 2.5,
from the Borland C++ 2.0 floppies, under DOSBox-X, and compares its object files and `/la` listings
byte for byte: the public names, the data segment, every position that holds a relocation, the
instruction stream disassembled by ndisasm, and the offset, length and segment register of every
single instruction. `tools/gate-tasm-run.mjs` then **executes TASM's own object code under Unicorn**
and requires the translation to agree on registers, flags, 1,088 KB of memory page by page, and the
sequence of port writes.

That is the claim worth making about this project, and it is narrower and stronger than "it runs":
**the program's own assembly sees the addresses the real binary saw**, and an external reference
says so rather than the project saying so about itself.

### What it costs, and where it stops

**PRISM reads a source file once and emits JavaScript. It has no way to express code that does not
exist at translation time.** Catacomb 3-D's `C3_SCALE.C` writes x86 instructions into memory at run
time — one compiled scaler per wall height, one compiled drawing routine per shape — and enters them
with a `call far`; the shapes even patch a `retf` into a scaler and take it back out. Wolfenstein 3-D
does the same. No work on the translator reaches that: the bytes are a product of the execution.

It is the line a binary recompiler owns, and that is where those bytes go: `src/asm/farcall.js` routes
a far transfer to a segment nothing translated owns to MIRAGE's CPU, on the same memory
(`src/asm/x86-mirage.js`, a target's `x86`). A caller may be C's inline assembly or a translated
module; Catacomb's `ScaleWalls` is one, and gets its own return address back.

A second cost is that a program's own overruns land where Borland's linker put things. `BuildTables`
writes `sintable[450]` of 450, and the source declares the pointer `*costable` right after it. In
CAT3D.EXE the two are 0xCD00 bytes apart, one in `_DATA` and one in `_BSS`; a real-mode image keeps
that order (`src/compile.js`, `gate-farobj`).

## Control-flow flattening (`src/backend/flatten.js`)

tier-0 emits `goto` as a state machine over a function's TOP-LEVEL statements, which cannot see a
label nested inside a loop — and 1990s C puts them there. Quake's edge sorter is the canonical shape:
labels inside a `do` body with gotos jumping around them.

Rather than teach the state machine about nesting, a pre-pass makes the nesting go away, lowering
`if`/`while`/`do`/`for`/`switch` into the `if`+`goto` forms they are defined as until the body is one
flat list. It runs ONLY on functions that need it, so everything else keeps its structured emission —
a `while` loop stays a `while` loop in the output, which matters for both speed and readability.

Two deliberate refusals rather than guesses: a name declared twice in sibling blocks (hoisting both to
function scope would silently share one slot), and `break`/`continue` with no enclosing construct.

It moved gcc's torture corpus from 1218 to 1243 and c-testsuite from 193 to 196, and it is what let
Quake's renderer run.

## Functions too big for V8 (`src/backend/outline.js`)

V8 never optimises a function above `--max-optimized-bytecode-size` (60 KB of bytecode, about 60 KB
of emitted JavaScript) and says nothing: it runs in Sparkplug, many times slower. A function of at
least 6000 AST nodes is split, in two passes:

* **switch arms** (an interpreter's dispatch) become nested functions returning how the arm ended; the
  locals they name are pinned to the frame, reached through `_up`;
* **regions**, for what is left: runs of statements of at most 3000 nodes, chosen top down so a loop
  that fits stays whole, regions inside regions where one level is not enough. A region's locals are
  NOT pinned (that would slow every access in the function): the call copies the ones it names into
  cells of a module-level typed array, the region loads them into its own variables, and its single
  exit block stores back the ones it may assign, which the caller reloads. A cell lives only from a
  store to the load right after it, so recursion through a region is safe. Not across a C++ try, nor
  with Borland's register file; a structure parameter or a VLA keeps its region in place.

MIRAGE's statically recompiled programs are this shape (guest routines of 100-400 KB of nested ifs):
Lode Runner's demo 2.2x faster, qblove's `rc_main` (run once, never optimised whole) 60x.

`PRISM_BIG_FUNCTIONS=<KB>` prints, at emission, each function or piece of at least that many KB of
JavaScript, with why it is a state machine (structure.js's reason for giving up) or why it was not
split; `mod.bigFunctions` lists the pieces of 60 KB or more. A cached build is not emitted: set
`PRISM_BUILD_CACHE=0`. `PRISM_OUTLINE=fn,sw,arm,rgn,rmin` overrides the thresholds.

## Being a UNIX host: Doom

Doom's only published source is `linuxdoom-1.10`, so compiling it unmodified means being an X client,
not a DOS program. That is why the POSIX host exists and why `src/env/x11.js` shims **Xlib at the
library boundary** — nothing speaks to a server, and Doom's own `i_video.c` is the video driver,
compiled exactly as id wrote it. `XOpenDisplay` returns a real Display (with its Screen, Visuals,
Depths and pixmap formats) at XFree86 3.3's i386 offsets, and an XImage is Xlib's 88 bytes with its
table of routines, because MIRAGE runs 1997 binaries on this same file and those read the structures
through Xlib's macros; `tools/gate-x11-abi.mjs` holds the layout to XFree86 3.3's own headers.
PRISM's `<X11/Xlib.h>` keeps the macros as calls, which answer the same.

The program cannot tell, and that is what makes it honest rather than a trick: it asks Xlib for an
image buffer, draws into it, and hands it back with `XPutImage`. Where the bytes go afterwards is the
host's business. Same principle as Quake's `vid_buffer` — publish what the program already writes.

Three details are worth keeping, because each cost a diagnosis:

* **A client waits for events the server sends.** Doom maps its window and then blocks in
  `while (!oktodraw) XNextEvent(...)` until an Expose arrives. With nothing delivered it spun — 1.98
  million calls before a runtime-call profiler named it. Mapping the window now enqueues the Expose a
  server would have sent.
* **An unset struct field is a silent feature switch.** `XMatchVisualInfo` filled in visual, screen
  and depth but not `class`, and Doom uploads its palette only under
  `if (X_visualinfo.class == PseudoColor && ...)`. The result was a perfectly correct game rendering
  at 213 fps into a canvas with no colours.
* **A refusal must be one the program knows how to handle.** MIT-SHM is refused by default
  (`XShmQueryExtension` answers no; a host running binaries turns it on with `shm`, where a segment
  is only the program's own memory and `XShmPutImage` queues its ShmCompletion), which selects the
  ordinary XImage path; but `XShmDetach` reports
  *success*, because there is nothing attached and failing sent Doom into
  `I_Error -> I_ShutdownGraphics -> I_Error` until the stack ran out.

## Being a process: the kernel interface (frozen)

A PRISM program can run as one process among others: a process of MIRAGE-LINUX (the Linux kernel in
JavaScript in the sibling MIRAGE project, which already runs WASI modules and an HLE `node` this way),
or of `src/host/fs-kernel.js`, a kernel over any object with `node:fs`'s synchronous functions: `node:fs`
itself (`nodefs-kernel.js`, the host's real files) or `mem-fs.js`, a file system in memory. The last is how
a program that needs a process's files runs in the page: a target that names `kernel` in its env list has
its data there, each file fetched when it is opened (Frozen Bubble: Perl indexes a table with its
descriptors, which `stdio`'s store numbers like its `FILE *`). Two pieces make that: the **`kernel` environment** (`src/env/kernel.js`), a C library whose
system-level calls go to a kernel instead of to stdio's in-memory store; and the **PRISM executable**
(`src/hle.js`), one file a kernel can exec. The interface between PRISM and a kernel is written down
here and is **frozen**: MIRAGE implements it from this text, and a change to it is a change to both
repositories, versioned (`format` below), never an edit on one side.

### The kernel object

The environment is installed with `buildEnv(M, ['kernel', ...], { kernel: { kernel: K } })`; `K` is:

| member | type | meaning |
|---|---|---|
| `base` | number | the address, in the kernel's view, of the call window's first byte |
| `size` | number | the window's size in bytes, at least 65,536 (MIRAGE: 1 MiB, its `NODE_BUF_SIZE`) |
| `buf` | Uint8Array of `size` bytes | this side's view of the window (a SharedArrayBuffer view in MIRAGE) |
| `sys(top, n, a, b, c, d, e, f)` | → int32 | i386 system call `n`, arguments as `ebx, ecx, edx, esi, edi, ebp` |
| `exit(status)` | → (may not return) | the process ends with `status & 0xff`; called once, last |
| `argv`, `envp` | arrays of strings | the process's arguments and environment (`NAME=value`) |

This is MIRAGE's HLE bridge (`src/node/worker.js` `bridge`) member for member, so MIRAGE's prism worker
passes its bridge as `K` unchanged.

**A call.** Before `sys`, PRISM has written the call's input buffers into the window and passes their
**window addresses** (`base + offset`) as the pointer arguments; `top` is how many bytes of the window,
from its start, the call uses (inputs and room for outputs). The kernel copies `buf[0, top)` into the
process's address space at `base`, performs system call `n` exactly as for an x86 process, copies
`top` bytes back into `buf`, and `sys` returns its result: a value, or `-errno` with **Linux i386
errno numbers**. `sys` is synchronous: a call that waits (a read of an empty pipe, nanosleep) returns
when it is done. Arguments are 32-bit words; the kernel reads each as the system call does (an
`lseek` offset as signed). Nothing else is shared: the program's memory is its own, and the kernel
never sees a PRISM pointer. Reads and writes larger than the window are split by PRISM into pieces of
at most `size - 4096` bytes, each a complete system call.

**The calls PRISM makes** (`SYS` in src/env/kernel.js; numbers from `arch/x86/entry/syscalls/syscall_32.tbl`):

| n | call | arguments (W = window address) | window bytes |
|---|---|---|---|
| 3 / 4 | read / write | fd, W, count | count |
| 5 | open | W path, flags, mode | path + NUL |
| 6 | close | fd | |
| 10, 12, 33, 39, 40 | unlink, chdir, access, mkdir, rmdir | W path (, mode) | path + NUL |
| 38 | rename | W from, W to | both paths |
| 13 | time | 0 (the result is the time) | |
| 19 | lseek | fd, offset (signed), whence | |
| 20, 64 | getpid, getppid | | |
| 199, 200 | getuid32, getgid32 | | (optional: without them the ids are 1000) |
| 41, 63 | dup, dup2 | fd (, newfd) | |
| 42 | pipe | W int[2] out | 8 |
| 54 | ioctl | fd, request, W | TCGETS/TCSETS* 36 (kernel termios), TIOCGWINSZ/TIOCSWINSZ 8, FIONREAD/FIONBIO 4 |
| 78 | gettimeofday | W timeval out, 0 | 8 |
| 85 | readlink | W path, W out, size | path + size |
| 118 | fsync | fd | |
| 162 | nanosleep | W req, W rem or 0 | 8 + 8 |
| 180 / 181 | pread64 / pwrite64 | fd, W, count, offset low, offset high | count |
| 183 | getcwd | W out, size → length with the NUL | size |
| 194 | ftruncate64 | fd, length low, length high | |
| 195 / 196 / 197 | stat64 / lstat64 / fstat64 | W path or fd, W stat64 out | 96 |
| 220 | getdents64 | fd, W out, 32768 | 32768 |
| 221 | fcntl64 | fd, F_DUPFD/GETFD/SETFD/GETFL/SETFL, int | |
| 265 | clock_gettime | clock id, W timespec out | 8 |

Added since, by the same rules (PRISM 5af7980 and after):

| n | call | arguments (W = window address) | window bytes |
|---|---|---|---|
| 37 | kill | pid, signal | |
| 102 | socketcall | sub-call (1 socket .. 15 getsockopt, linux/net.h), W six argument words | 24 + the call's buffers (a sockaddr, data, an option, a length word in and out) |
| 114 | wait4 | pid, W status out or 0, options, 0 | 4 |
| 142 | _newselect | n, W fd_set or 0 ×3 (128 bytes each), W timeval or 0 | up to 392 |
| 168 | poll | W pollfd[n] (8 bytes each), n, timeout ms | 8n |
| 0x10000 | SPAWN (MIRAGE's own, not Linux's) | W path, W argv[], W envp[] (NULL-ended arrays of window addresses), W cwd or 0, W int map[n], n: the child's descriptor i is the caller's map[i] (-1 closed) | the strings, the arrays, 4n |

**Signals** (optional: a kernel object without `sigwords` has none, and the C library's stubs stay). The kernel
keeps the dispositions, the mask and what is pending, and carries out SIG_DFL and SIG_IGN, on a process that is
computing too. For a caught signal it builds no frame; PRISM runs the handler (src/env/signals.js). Two more members:

| member | type | meaning |
|---|---|---|
| `sigwords` | Int32Array(2), shared | caught signals due: bit s-1 of the 64, set by the kernel at any time |
| `signals()` | → [lo, hi] | those words, cleared in the same step (`Atomics.exchange`) |

| n | call | arguments (W = window address) | window bytes |
|---|---|---|---|
| 27, 29 | alarm, pause | seconds; none | |
| 104 / 105 | setitimer / getitimer | which, W itimerval (, W old or 0) | 16 each |
| 174 | rt_sigaction | signal, W {handler, flags, restorer, mask u64} or 0, W old or 0, 8. A handler is 2: only 0 and 1 mean SIG_DFL and SIG_IGN | 20 each |
| 175 | rt_sigprocmask | SIG_SETMASK, W mask or 0, W old, 8 | 16 |
| 176 / 179 | rt_sigpending / rt_sigsuspend | W mask, 8 | 8 |

A bit is set only for a signal the mask lets through; blocking one takes its bit back inside rt_sigprocmask.
SA_RESETHAND: the kernel resets the disposition as it sets the bit. A call that waits and is interrupted answers
-4 (EINTR), or -512 when the kernel's restart rule says it is to be made again: PRISM runs the handlers and makes
the same call. PRISM sets the mask around a handler, and looks at the words after every call and, in a program
that names signal or sigaction (safepoints 'signals'), at its loops' back edges. rt_sigsuspend restores the mask
before it answers.

SPAWN as MIRAGE answers it (its src/linux.js spawnFor): the path is resolved against the child's
directory when one is given, else the caller's; PATH is not searched (execvp walks it on PRISM's
side); a `#!` script runs its interpreter. The result is the child's pid, or -errno with no child
made: ENOENT (no file, or no such directory), ENOTDIR (the directory), EACCES (the path is a
directory), ENOEXEC (not ELF, a.out, WebAssembly or `\0hle`), EBADF (a map[i] >= 0 that is not open).
The child gets map[0..n-1] and nothing else, close-on-exec cleared; the parent runs again first, and
wait4 sees the child's end.

**fork is vfork over SPAWN, inside PRISM; fork (2), vfork (190) and clone (120) are never sent** -- a
running C function's state lives in JavaScript frames and cannot be duplicated, and the kernel should
still refuse them (ENOSYS). Under env `kernel`, fork and vfork are builtins the emitter makes resume
points (setjmp's machinery, src/backend/emit.js): the first return is 0, the child's way, in the same
process; until an exec, close/fclose/open/dup/dup2/fchmod change only the CHILD's descriptor table
(an open opens in the parent and is closed there after the spawn); execvp/execlp walk PATH, and an
exec SPAWNs the program with that table and resumes the parent at its fork with the pid. A child that
ends without an exec (_exit, exit) resumes the parent with -1 and the last exec's errno: there the
deviation shows -- a real fork would have succeeded and the child exited. As vfork, what the child
writes to memory the parent sees. That is FreeCiv's client starting its server, and posix_spawn's
shape; a child that does anything else before its exec is not modelled. **Not a system call**:
the end of the process is `K.exit(status)`, made by the runner after the C library has flushed its
streams (exit() and a return from main); `_exit` leaves without flushing. Memory (malloc, brk, mmap of
anonymous memory) and threads stay inside PRISM: the kernel never sees the program's heap.

**Layouts PRISM reads** (the kernel writes them as for an x86 process): `struct stat64`, 96 bytes --
st_dev u64 @0, __st_ino u32 @12, st_mode @16, st_nlink @20, st_uid @24, st_gid @28, st_rdev u64 @32,
st_size s64 @44, st_blksize @52, st_blocks u64 @56, atime/mtime/ctime as (sec, nsec) @64/72/80, st_ino
u64 @88; `linux_dirent64` -- d_ino u64 @0, d_off s64 @8, d_reclen u16 @16, d_type u8 @18, d_name @19,
records 8-aligned, `.` and `..` included; `timeval`/`timespec` two int32s. PRISM translates stat64 into
its own `struct stat` (sixty-four bytes, headers.js), refusing with EOVERFLOW a size, inode or block
count that does not fit, as glibc's 32-bit stat does, and a dirent into its `{ d_name[256]; d_type }`.

**What the C library does on its side, as glibc does**: errno set from `-r`; a FILE * is a 148-byte
object in the program's memory with its descriptor at offset 56 (`_fileno`); stdout line-buffered when
`ioctl(1, TCGETS)` succeeds and fully buffered (8 KB) otherwise, stderr unbuffered, any stream on a
terminal line-buffered; before a line-buffered or unbuffered stream reads, line-buffered output is
flushed; end of file is sticky; `isatty` is TCGETS; `remove` is unlink then rmdir on EISDIR; paths are
bytes, exact and case-sensitive; argv and the environment are UTF-8.

### The executable file

```
"\0hle prism\n"   11 bytes -- MIRAGE's `\0hle <kind>\n` magic, kind "prism"
<header>\n        one line of JSON: { format: 1, prism: <sha-256 of PRISM's src/ (src/build-cache.js
                  prismHash)>, commit: <git commit or null>, name, env: [...'kernel'...],
                  display: <does it draw: env names one of src/hle.js DISPLAY_ENVS>,
                  headers?: [[path, sha256], ...] <the files of the disk its #includes opened,
                  relative to the target's directory, sorted; a target build's, by tools/hle.mjs>,
                  envOptions?: { <env>: {...} } <a target's options for an environment, as its env
                  object gives them (Doom 3's GL extensions); only the non-empty ones>,
                  meta: <snapshotProgram's meta>, image: <bytes>, js: <bytes> }
<image>           header.image bytes: the memory image's non-empty 64 KB pages, as meta.pages lists them
<js>              header.js bytes, UTF-8: the emitted module ("use strict"; return function(M,F,D){...})
```

`display` and `headers` are for a runner that does not read PRISM's code: `display` says whether to
give the process a display (below), so the runner keeps no list of environments; `headers` is what a
cache of the build must cover besides PRISM's revision, the target file and its units (MIRAGE's
OASIS keys a `prism` layer on them; src/target-desc.js's `reads` gives the units). Both are additions
a reader of format 1 may ignore.

One file, so it can be copied, renamed and re-executed through argv[0]. It runs only on the PRISM
runtime of the revision that emitted it: the emitted code names that revision's runtime services. A
host that knows its runtime's revision passes it and a mismatch is refused by name.

**As a DOS .EXE** (`tools/hle.mjs build ... --dos`, src/hle.js `dosExe`): the same file after an MZ
program of its own, for a DOS that runs PRISM programs (MIRAGE's). A real DOS loads the MZ image only,
which prints `This program needs MIRAGE (PRISM build).` and ends with status 1; after that image, where
a DOS extender's payload would be:

```
"PRISM-DOS\0"      10 bytes
version           16 bits, 1
length            32 bits: the executable file's
<the executable file, as above>
```

The image ends at 512 x the header's page count, less 512 minus its last page's bytes when that is not
0. `readHle` (and so `runBundle`) takes either form. Such a process asks its kernel for read, write,
open, close, lseek, time, ioctl (TCGETS on descriptor 1, ENOTTY is the answer wanted) and getdents64,
on names relative to its directory (Jump 'n Bump, Keen Dreams and Heretic, measured); its screen and
keys are the display's control block, as any process's.

**The runner** (src/hle.js, browser-safe): `runBundle(bytes, { kernel, argv?, envp?, expectPrism? })`
reads the file, loads the snapshot, installs `header.env` with the kernel, runs `main` with
`kernel.argv`, calls `kernel.exit(status)` and returns the status. An exception that is not the program
leaving (a trap, a defect of PRISM's) propagates to the caller. Built by `tools/hle.mjs build`
(C sources, or a target with its stdio/popen replaced by `kernel`); `tools/hle.mjs run <exe> args...`
runs one against this machine's files and terminal through nodefs-kernel.js. Held by
`tools/gate-kernel-env.mjs` and `tools/gate-hle.mjs` (TESTING.md).

### A display (version 2 of this interface; the file stays format 1)

A process that draws -- an SDL 2 program, FreeCiv's client, an X client such as DOOM (env `x11`: core requests as PIXFMT 32, an 8-bit XImage as PIXFMT 0 with the palette slots; `display.font`, the VGA ROM's 8x16 glyphs, is its core font), an OpenGL program (env `gl` with `sdl2gl`, `glx` or `glut`: src/env/gl.js on WebGL2 in an OffscreenCanvas the worker makes, else its software rasteriser; each swap published by `src/env/gl-publish.js`, the same module web/worker.js uses -- read back into guest memory as PIXFMT 32, or handed as an ImageBitmap to `display.onBitmap` where the host takes one, PIXFMT 2) -- gets the channel PRISM's own page
already reads, `src/env/webhost.js`, unchanged. Its reason is the page's: once `main` runs, the worker
never returns to its event loop, so nothing posted to it arrives; shared memory is the only thing that
reaches a running program. Two SharedArrayBuffers make the channel, and neither side copies a frame:

- **the control block** (`makeControl()`, `CONTROL_BYTES`), viewed through `controlViews(sab)`, which
  the page and the worker both call so their views cannot disagree;
- **the guest's memory**, which the page reads pixels out of directly. Torn reads are accepted: a
  frame half drawn shows as a tear, never as corruption.

The executable does not change: a display is a member the HOST passes, so one file runs headless or
on a screen. **The runner's side.** `runBundle(bytes, { kernel, display })`, `display` being
`{ control?, fps?, log?, font?, win32?, onBitmap?(bitmap), onReady({ control, memory }) }`. With a display the memory is created shared
(headless it stays a plain ArrayBuffer), the control block is `display.control` or a new one, and
`win32`, `{ win32Apis, guestMemory, fonts, desk? }`, is MIRAGE's windows for a program built with the environment
`win32` (`src/env/win32-display.js`): the process has a desktop of its own, kept in its memory and published as
PIXFMT 32, the keys and the pointer taken from the block. The runner imports all of it before it starts the program.
`onReady` is called once, after the environment is installed and before `main`, with both buffers.
The worker posts them to the page from there: it can still SEND while main runs, only not receive.
The program's SDL 2 calls are wired by `src/env/sdl2-display.js` and its SDL 1.2 calls by `src/env/sdl12-display.js`, the same modules web/worker.js uses.
STATE is RUNNING from onReady, EXITED (with EXITCODE) when main returns; `kernel.exit` follows as in
format 1.

**What the program writes** (guest to page; Int32 slots of `SLOT`):

| slot | meaning |
|---|---|
| WIDTH, HEIGHT | the presented frame's size in pixels |
| PIXELS | the guest address of its first pixel, rows of WIDTH*4 bytes, top row first |
| PIXFMT | 32: each pixel B, G, R, A in memory order (0 is 8-bit indexed through PAL, 2 a message: not used by SDL 2) |
| TEXTMODE | 0 once a frame exists |
| ASPECT | the shape the picture is shown in, width << 16 \| height (a DOS mode fills a 4:3 tube whatever its pixels); 0: square pixels |
| FRAME | counts the frames presented |
| MOUSE_MODE | which pointer the program wants: 1 visible, its position reported; 2 captured, its motion reported |
| AUDIO_RATE, AUDIO_CHANNELS, AUDIO_WRITE | the device the program opened, and the frames written so far into the Int16 ring `views.audio` (AUDIO_RING samples, interleaved, index masked) |

PIXELS changes when the program presents a different texture; the page paints whenever it likes.

**A DOS program** (the environments `vgaplanar` and `watcom`, 32-bit, or `ega`, 16-bit) publishes finished pictures too:
PIXFMT 0, one byte a pixel through PAL, the planes, the start address and the panning already applied
(`src/env/dos-display.js`, which web/worker.js shares). A text screen is drawn with `display.font`, the VGA ROM's 8x16,
as 640x400 pixels with TEXTMODE 0; without a font TEXTMODE is 1 and the text is at 0xB8000. Keys come from the block to
port 60h and interrupt 9 (a 0xE0 byte first when the key has one), the pointer to `int 33h`. The program's assembly,
translated when it loads, travels in the file's header (`asm`). A target's `watcom.idle` names
the functions whose own loops wait for the timer, where the process sleeps instead (Heretic's TryRunTics). In a 16-bit
program, and a Watcom one, the environment `kernel` is `src/env/dosdisk.js`: C: is the directory it starts in, names without case, read when first used and written back
when the program closes a file it wrote, or ends. Held by `tools/gate-hle-dos.mjs`.

**What the page writes** (page to guest), through the helpers that do it for PRISM's page:

| helper | what it does |
|---|---|
| `makeKeyboard(views).push(scan, ascii, flags)` | a keystroke: PC set-1 scan code (bit 7 set on release), the character it typed (0 on release), flags bit 0 = `KBD_EXTENDED` (0xE0-prefixed key: arrows, right Ctrl). `scancodeForEvent(e)`, `extendedForEvent(e)` of `src/env/scancodes.js` give them from a KeyboardEvent; web/app.js's keydown/keyup handlers are the reference use |
| `makeMouse(views).at(x, y)` / `.move(dx, dy)` / `.buttons(mask)` | the pointer in the frame's pixels (MOUSE_MODE 1), motion accumulated (MOUSE_MODE 2), buttons bit 0 left, 1 right, 2 middle |
| `Atomics.store(ctrl, SLOT.FOCUS, 1 or 0)` | whether the page has the focus |
| `Atomics.store(ctrl, SLOT.AUDIO_READ, n)` | the frames the page's player has consumed (web/audio-worklet.js reads the ring and writes this) |
| `Atomics.store(ctrl, SLOT.SPEED, 100)` | percent of normal speed, to be set before the program starts: 0, what a new block holds, is UNTHROTTLED. A DOS game paced by its page flips then runs as fast as the host does (Jump 'n Bump, 29 times too fast) and never sleeps. At 100 a program is held to `display.fps` presents a second (60) |
| `Atomics.store(ctrl, SLOT.STOP, 1)` then `wake(ctrl)` | ask the program to stop |

Input is taken where the program asks for it (SDL_PollEvent) and where it presents, so an event the
page queued before a poll is seen by that poll. Held by `tools/gate-hle-display.mjs`.

**The C library.** With `kernel` in the environment list it provides stdio and popen: an environment
that needs stdio (pthread does) does not install stdio's in-memory store over it. getline/getdelim
read the kernel's streams; system and popen/pclose run `/bin/sh -c` through SPAWN (the descriptors
the shell needs, a pipe for popen) and wait4 for its status. An environment written in JavaScript reaches the same files through
`M.hostFiles.read(name)` / `.write(name, bytes)` (sdl2.js's SDL_RWFromFile and IMG_Load do).

### What MIRAGE implements

1. **The exec hook.** Recognise a file beginning `\0hle prism\n` wherever `isHleNode` is tested today
   (`lx.load`, `execve`, `spawnFor` in src/linux.js) -- generalised as the kind after `\0hle ` -- and
   load it as `loadNode` loads a node: the trampoline, the window at `WASM_BUF` of `NODE_BUF_SIZE`
   bytes, the handler, unchanged. The file's bytes go to the worker (a copy).
2. **The worker** (`src/prism/worker.js`): the bridge as in src/node/worker.js, then
   `runBundle(bytes, { kernel: bridge })` from `vendor/prism/src/hle.js`, with `expectPrism` = the
   vendored PRISM's revision (prismHash of vendor/prism/src, stamped when the submodule moves). An
   exception from runBundle is the worker's FAIL. A PRISM program in a page needs what the node needs
   there (SharedArrayBuffer, a cross-origin isolated page).
3. **The system call service**: nothing new -- the handler's `SYS[n]` already serves every call in the
   table above (ftruncate as 194, not 93). It must refuse fork/vfork/clone (2, 190, 120) with ENOSYS
   for an HLE process, and (phase 3) end the Worker after an `execve` it served for one.
4. **Time** (open, MIRAGE's decision): a PRISM process computing between calls does not move the
   guest's clock headless; a program that busy-waits on gettimeofday needs its time charged.

## Environment modules written once: the guest interface (reviewed by MIRAGE, 2026-12-12)

MIRAGE already answers its programs' libX11, libGL, libGLU, SDL2.dll, SDL2_mixer.dll and d3d9.dll with
PRISM's modules (vendor/prism/src/env), each through an adapter of its own; it keeps its own SDL 1.2,
fxmesa, opengl32, DirectSound, DirectInput, ALSA and Direct3D 9 because PRISM's modules read guest memory
as one flat buffer (`M.u8[p]`, `M.mod.dv`) and MIRAGE's is paged. Its adapter for GL proxies `M.u8` over
the page map, a property access per byte. This section is the contract that lets a module be written once
and run on three hosts: PRISM's runtime (flat memory), MIRAGE's x86 machines (paged, i386 and x86-64), and
a PRISM process of MIRAGE-LINUX (flat again, in its worker). Nothing here changes a PRISM build's output.

### The guest object

A module gets `g = M.guest` and touches the program through it alone. Addresses are JavaScript Numbers
up to 2^53 (an x86-64 process's), never assumed to fit an int32; multi-byte values are little-endian.

| member | contract |
|---|---|
| `get8/get16/get32(a)`, `gets8/gets16/gets32(a)`, `getf32/getf64(a)`, `get64(a)` (a BigInt) | read one value. An address the program never touched reads 0: the host commits the page, it never throws for it |
| `set8/set16/set32(a, v)`, `setf32/setf64(a, v)`, `set64(a, v)` | write one value |
| `cstr(a, max = Infinity)` | the NUL-terminated string at `a`, as Latin-1 (a module decodes UTF-8 itself where its API says so) |
| `copyIn(a, n)` | a NEW Uint8Array holding n bytes from `a` (the module may keep it) |
| `copyOut(a, bytes)` | write `bytes` (a Uint8Array) at `a` |
| `fill(a, n, byte)` | memset |
| `move(to, from, n)` | memmove inside guest memory (glBufferSubData, an XImage row copy), so no host copy is needed where the guest is flat |
| `view(a, n)` | a Uint8Array over the guest's own bytes, or `null` when the host cannot give one (MIRAGE: frames not consecutive). READ-ONLY by contract, valid until the module returns to the program OR calls `callThen` (guest code may unmap or remap in between). The fast path for uploads (a texture, an XPutImage, an audio buffer); the module falls back to copyIn when it is null |
| `malloc(n)`, `calloc(n, size)`, `free(a)` | memory for what a library hands back (an XImage, an SDL_Surface, a string). PRISM: the program's malloc; MIRAGE: an arena of its own (calling the program's libc would be a guest call). Memory from `g.malloc` is freed by `g.free` only: the module frees its own objects (XFree, SDL_FreeSurface); a program handing it to libc's free() is undefined |
| `string(text)` | a NUL-terminated copy of `text` in the guest that lives as long as the program (for a library's constant answers: XDisplayName, glGetString). The host may intern it |
| `callThen(fn, args, ret, then)` | call the program's function at `fn` with integer/pointer `args` (`ret`: `'i32'`, `'f64'`, `'void'`), then run `then(result)`; whatever `then` returns becomes the API call's result. The module's entry RETURNS what callThen returns: `return g.callThen(handler, [dpy, ev], 'i32', (r) => r ? 1 : 0)`. PRISM: `then(M.icall(...))`, free. MIRAGE: no nested CPU run exists (the scheduler, preemption and the callee's own system calls go through its outer loop), so the CPU is redirected to `fn` and `then` runs when it returns, as Win32's DispatchMessage already works there. Hence: no JS state kept across the call except what the closure holds; a sequence of calls (qsort-like, XIfEvent's predicate over the queue) is a chain of thens; the callee may run any guest code, including calls back into the same module. An X error handler or a predicate is this; SDL's audio and timer callbacks are the host's (threads, later) |
| `entry(name, impl)` | an address the program can call that runs `impl` (glXGetProcAddress, SDL_GL_GetProcAddress). PRISM: `M.mod.bindFunc`; MIRAGE: a stub `mov eax, HLE_BASE+id ; int 80h ; ret` |
| `now()` | the guest's monotonic clock in milliseconds (SDL_GetTicks, X's CurrentTime) |
| `wait()` | a call with nothing to deliver asks it, as x11.js's `wait` option always has: a number is the host's restart token, which the call returns at once (MIRAGE: lx.BLOCK); `true`, look again; anything else, nothing is coming (see Waiting) |
| `flat` | the whole memory as one Uint8Array where the host has one (PRISM), else null (MIRAGE). Only for an optimisation with a path without it: x11-draw keeps a drawable's pixels in guest memory there, where a page in another thread reads them |
| `layout` | `'i386'`, `'lp64'` or `'llp64'` (Win64: long stays 32-bit, reserved for d3d9/opengl32): which structure offsets the program was compiled with (src/env/x11-layout.js already takes the first two) |

**Waiting.** A call that must wait (XNextEvent on an empty queue, SDL_WaitEvent) returns the host's
WAIT and is made again FROM THE START when input comes (PRISM: the wait hook; MIRAGE: lx.BLOCK restarts
the int 80h). So nothing observable may happen before the decision to wait: no write, no malloc, no
event dequeued. x11.js behaves so today; a migrated module must keep it.

**Why writes never go through `view`.** A page MIRAGE holds translated code for must be invalidated
when it is written; `set*`, `copyOut` and `fill` are the host's calls, so the host does it. A raw write
into a view would skip it. On PRISM a view is a subarray of `M.u8` and the rule costs nothing to keep.

**What stays the host's.** Threads and atomics (a module may not block a guest thread on its own;
SDL's threads come in a later version of this contract, with MIRAGE's threadcalls.js and PRISM's
runtime/threads.js behind one interface), the display and audio rings (the process interface's format 2,
above, already shared: a module publishes through `src/env/webhost.js`'s slots and helpers), files
(`M.hostFiles`).

### How it is implemented

- **PRISM** (`src/runtime/guest.js`): `makeGuest(M)` over the flat memory. `view` is
  `M.u8.subarray(a, a + n)`, never null; `get32` is `M.mod.dv.getUint32(a, true)`. A module takes
  `guestOf(M)`: `M.guest` when the host set one (MIRAGE: before installing), else PRISM's, made once.
- **MIRAGE**: over its page map. `view` returns a subarray when the run's frames are consecutive, else
  null; `copyIn`/`copyOut` go page by page; every write path invalidates.
- **The gate** (`tools/gate-guest.mjs`; today: the lint over the X11 modules, tests/x11/xifevent.c on
  both guests, thirteen red controls -- the restart and the deferred callThen are still to come): each
  migrated module's own gate is run a second time
  on a SCATTERED guest -- a test implementation whose pages are 4 KiB frames placed in random order,
  `view` null whenever a range crosses a page -- and must give the same output. A migrated file that
  still reads `M.u8`, `M.mod.dv` or `M.mod.cstr` fails a lint in the same gate. The scattered guest also
  RESTARTS: it answers WAIT once on the first try of every waiting call, then runs it again, and the
  output must not change (a side effect before the wait decision shows). Its `callThen` defers `then`
  to a later turn, as MIRAGE's does, so a module keeping state across a call shows too. Red controls:
  a module that writes through a view (the scattered guest makes views of copies, so the write is lost
  and the output changes), a direct `M.u8` read put back, a write before a wait decision, and a value
  read after callThen outside its closure.

### Performance: measured on both hosts, or not merged

The interface is worth having only if neither host pays for it.

- **PRISM pays nothing.** `makeGuest` returns one object of closures over `M.u8` and `M.mod.dv`, built
  once, monomorphic, so V8 inlines `g.get32(a)` into the DataView read it is today. `view` never fails,
  so every bulk path stays zero-copy. Nothing allocates per call except `copyIn`, which a module uses
  only when it keeps the bytes.
- **MIRAGE stops paying the Proxy.** Hot paths are written bulk-first: a blit, a texture upload or an
  audio buffer asks `view` once and falls back to one `copyIn` (a memcpy per page), never a loop of
  `get8`. Typed `get*`/`set*` are for structure fields, a handful per call.
- **The rule for module code**: no per-byte or per-pixel `g.get*` loop over a range; bulk ranges go
  through `view`/`copyIn`/`copyOut`. The lint of the gate flags a `get8`/`set8` inside a loop in a
  migrated file.
- **The numbers**, before and after each migration, on each host, in the module's commit: PRISM, the
  module's existing gate timings and its page benchmark (Quake II and DOOM on X11: frames per second;
  a GL program: frames per second); MIRAGE, the same programs as OASIS images (Quake II :prism, DOOM
  :gcc-1997, an X11 intro), frames per second and host time. A slowdown on either side beyond noise
  blocks the migration.

Measured on MIRAGE for X11 (2026-12-12, its own guest against the Proxy, equal instruction counts, the
same frames): no visible gain. DOOM's timedemo spends 57-66 ms of about 5300 inside the library, Quake II's
software renderer 45 of 11800: X11 is about 1 % of such a run. What X11 gained is one implementation.

**A module keeps no address of the program's in a variable of its own** beyond what belongs to one display
or one device: a host runs several processes, and the address is another one's after execve. What it must
keep goes in `perSpace(G, make)` (`src/runtime/guest.js`): one record for each object `G.space()` answers,
a constant on PRISM, the running process's page map on a host with several. The address alone is no key:
two processes can be given the same one.

### The order

The owner's order (2026-12-12): X11, SDL, OpenGL, Windows; whether SDL or OpenGL comes first is to be
checked (an SDL program's OpenGL window is gl.js's framebuffer).

1. This contract, reviewed by MIRAGE.
2. **X11 and its extensions** (`src/env/x11.js`, x11-draw.js, x11-windows.js) on it: one table of
   extensions answering XQueryExtension and each extension's own query; MIRAGE's x11-more.js entry
   points and xinput.js moved in; MIT-SHM as today (`shm`); XFree86-VidMode's gamma ramp kept
   and its modes absent (there is no monitor to switch, and a program told otherwise switches it); **XFree86-DGA's mouse for real**: XF86DGADirectVideo with XF86DGADirectMouse sets
   MOUSE_MODE 2 (captured, motion reported, already in format 2) and MotionNotify then carries relative
   motion as DGA's does; the runner asks the page for Pointer Lock on a click while MOUSE_MODE is 2.
3. **SDL 1.2** (`src/env/sdl12.js`) in place of MIRAGE's src/hle/sdl12.js, its Linux intros the oracle
   frame for frame. Its memory is on the guest (2026-12-12). Who runs the callbacks is the host's: PRISM has no
   threads and calls them at pump points with M.icall; a host with guest threads gives `threads(api,
   state, G)`, which answers the audio device, the timers, the threads, the waits and the clock itself.
   SDL_mixer's hooks stay PRISM's. **SDL 2** and the OpenAL mixer are on the guest too, their callbacks on M.icall.
4. **OpenGL** (`src/env/gl.js`, glu.js, glarb.js, glsl.js), on the guest since 2026-12-12. Measured on MIRAGE
   before it (Quake II's ref_glx, 100 frames, software rasteriser): guest memory was 755 ms of 17292 under the
   GL modules, 697 of them reading texels, so texels are read in one piece; a paged guest's index arrays are
   copied once a draw, its vertex arrays read a component at a time in the software path.
5. **Windows: engines, not APIs** (2026-12-12, agreed with MIRAGE). Shared: the Direct3D 9 device model
   (`src/env/d3d9.js`) with its HLSL compiler, and DirectSound's mixer (`src/env/dsound-mix.js`), which takes and
   returns plain arrays: each host keeps its COM objects and its play cursor, gives a function that reads a
   buffer's bytes, and asks for the frames its clock has covered, at 44100 Hz. Not shared: kernel32 and wgl --
   one side compiles a program's source, the other serves a binary.
   **printf is shared too** (2026-12-29): `src/libc/format.js`, the first piece of a C library written once for
   PRISM and MIRAGE: pure functions over an argument reader (`next(type)`, `str`, `store`), with a dialect per
   library -- GLIBC, APPLE, MSVCRT (Visual C++ 7.1's 17 digits, `1.#INF`, three-digit exponents), UCRT (ucrtbase.dll:
   exact digits, ties away from zero, `-nan(ind)`), WATCOM (Open Watcom's ldcvt.c transcribed: its digits worked
   out in the x87's 80-bit arithmetic, emulated exactly in BigInts, at most 20 and rounded half up; `%F` a far
   modifier in the DOS library, WATCOM_LINUX where it is C99's), BORLAND (Borland C++ 3.1's large-model __VPRINTER,
   __turboCvt and __XCVT disassembled from CL.LIB and MATHL.LIB and transcribed step for step: digits by FRNDINT and
   FBSTP, 18 of them, the rest zeros up to 40; `+` on %u, `0x` eating the precision, an unknown conversion printing
   the rest of the format and ending printf), DJGPP (djlsr205's doprnt.c transcribed: digits by long double
   multiplications, each one x87 rounding; `hh` ignored, `%p` without 0x, `%#.0o` of 0 empty; env go32 sets it)
   -- and its type sizes.
   runtime.js's printf family is it in glibc's dialect at the program's sizes, or in the one an environment names
   (`M.printfDialect`: watcom.js names WATCOM). FILE, the heap, errno and wide strings stay each host's. Held by
   tools/gate-libc-format.mjs against the real libraries.
   **And the way back** (2026-12-30): `src/libc/scan.js`, strtod, strtof and the strtol family over a byte string
   and an index, returning the value, where *endptr goes (null: not written, as for a bad base) and errno: each
   number rounded once from its exact rational value (strtof never through a double), hex floats, `inf`,
   `nan(n-chars)` with glibc's payload (and the ERANGE its strtoull leaves on a payload that overflows), ERANGE on
   overflow and on an inexact tiny result. runtime.js's strto*, atoi,
   atol and atof are it; held by tools/gate-libc-scan.mjs against glibc. Dialects, as format.js has: `glibc-2.24`,
   `apple` (Libc-1698.140.3's stdlib/strtofp.c, which replaced gdtoa: correctly rounded, ERANGE on any decimal
   subnormal; its parseNan transcribed: an octal, hex or decimal payload kept modulo 2^128, anything else up to
   the ')' skipped; strtol is FreeBSD's, EINVAL when nothing converts), `ucrt` (transcribed from the Windows SDK's UCRT sources: 768 significant digits kept, the integer part and the
   fraction converted apart over a fixed 115-element big_integer and rounded once, nan(snan) with mantissa 1,
   nan(ind) the negative quiet NaN; its parser is scanf.js's too), `watcom` (transcribed from Open Watcom 2.0's strtod.c: 19 digits
   exact in the x87's 80 bits, scaled by _LDScale10x, stored once) and `djgpp` (its strtod.c: digit by digit in
   long double, one *10 or *0.1L an exponent unit) and `msvcrt` (Visual C++ 7.1's libc.lib, disassembled: 24
   digits kept, the 24th raised when it is 5 or more, 'd' an exponent letter, scaled in its own 80-bit long
   double by 10^(j 8^k) with truncated partial products, then rounded to 53 bits with an exact half cut; every
   subnormal is 0 with ERANGE, a product underflowing on the way is 0 without it; no strtof) and `borland`
   (Borland C++ 3.1's STRTOD, STRTOL, STRTOUL, disassembled: scanf's own __scantod and __scantol, shared in
   `src/libc/borland-scan.js`, then __LDTRUNC with DBL_MAX as its _huge_dble; strtol calls any result whose
   sign is not the text's ERANGE, so "-0" is LONG_MIN), and `glibc-2.19`, `glibc-2.13`, `glibc-2.7`,
   `glibc-2.1.3` (Debian jessie's glibc, wheezy's eglibc, lenny's and potato's glibc, each with its Debian
   patches: `src/libc/scan-glibc-old.js` transcribes their strtod_l.c / strtod.c on 32-bit limbs -- 2.7 and
   2.13 cut the fraction to (MANT_DIG - bits + 2)/3 + 2 digits, 2.1.3 to one fewer, and round a subnormal
   shifted out whole up; their round_and_return's ERANGE rules differ; 2^MAX_EXP reached by rounding is
   infinity without ERANGE; 2.1.3 also reads at most NDIG digits, tests its exponent limit before each digit,
   places a hex mantissa without its exponent, reads "0x" whole and "infinity" as "inf"); `M.scanDialect`
   names one, set by env watcom and env go32.
   **scanf** (2026-12-30): `src/libc/scanf.js`, `cscanf(source, format, {sizes, strto})`, transcribed from glibc
   2.36's __vfscanf_internal (narrow characters, C locale): it collects each number's characters as glibc does
   (%i's `0x` eaten with no digit after it, `1e+` given to strtod whole, inf/infinity/nan letter by letter) and
   converts them with scan.js; it returns what to store and how wide, and stdio.js's `scanFormat` writes it at the
   program's model's sizes (dos16 included). Held by tools/gate-libc-scanf.mjs, glibc 2.7 to 2.36 alike over their
   own strtod (up to 2.19 the sign is kept out and the result negated: 2.7's unsigned zeros come back -0). Dialects,
   named by the same `M.scanDialect`: `watcom` (Open Watcom 2.0's scnf.c: integers accumulated in a wrapping long,
   no %a, inf or nan, %[ without ranges, an unknown conversion skipped, a float narrowed by the clib's __FDFS:
   halves away from zero, below FLT_MIN +0 and unsigned) and `djgpp` (DJGPP 2.05's doscan.c: one
   number loop for every base, "0x" a 0, %a read in base 16 and given to atof) and `borland` (`M.scanfDialect`,
   env borland; disassembled from CL.LIB's SCANNER and SCANTOL and MATHL.LIB's SCANTOD and LDTRUNC: integers
   saturate at 32 bits, floats are 18 digits in a 64-bit integer times one x87 10^n, a double past DBL_MAX is
   DBL_MAX, only "+INF"/"-NAN"; CM.LIB's starts with near pointers). Under a 16-bit model the variadic tail is a
   reader of what the caller pushed, not an array. And `msvcrt` (Visual C++ 7.1's libc.lib, from input.obj's
   _input: prefixes in a loop so %ll is long twice and %I64 the 64-bit one, the conversion letter lowered, an
   unknown one a literal, %c meeting the end a success, no inf/nan/hex floats, converted by _atodbl / _atoflt --
   __strgtold12 then _ld12cvt, whose subnormal shift takes the rounded exponent to the unrounded mantissa; no environment selects it yet).
   And `ucrt` (ucrtbase 10.0.26624, from the Windows SDK's UCRT sources: a rejected format ends the scan, "%%"
   skips no white space, numbers read through a width-bounded source that cannot step back more than one
   character, so "0x", "1e", "infin" fail; integers saturate in 64 bits, the low bits stored; %c short fails).
   And `apple` (Libc-1698.140.3's FreeBSD vfscanf.c over its string FILE, from source: FreeBSD's integer
   collector, parsefloat committing the longest numeric prefix, "infinit" inf and "1e+x" leaving "e+x").
   And `glibc-2.1.3` (Debian potato's vfscanf.c: glibc's scanf but for its float collector, which does not count
   the first character against the width, keeps the sign out and negates, calls a missing letter of nan/inf an
   input error and wants a hex number's exponent). Not modelled yet:
   %l[cs[] and %L.
   **OpenGL ES 1.1 is shared too** (2026-12-29, on the guest interface): `src/env/gles.js`, moved from MIRAGE's
   src/android/gles1.js (2bf21c1): ES's names, fixed point, paletted textures, glDrawTex, point sizes, over a table
   `{ name: [signature, fn] }` of OpenGL's entries -- PRISM's `installGles` (the `gles1` environment) builds it from
   M.rt, MIRAGE from its own; what only ES refuses (GL_POLYGON) goes through gl.js's `setError`. ETC1 is gl.js's own
   (src/env/etc.js). Held to Mesa's OpenGL ES by tools/gate-gles1.mjs on MIRAGE's own scenes.
   **OpenGL ES 2.0** (`gles2` in the same file, the `gles2` environment, `<GLES2/gl2.h>`) is gl.js's own GL 2.0
   programs, shaders and buffers as they are; gl.js answers OpenGL 4.1's ES 2.0 names (the vec4 limits, the browser's
   under WebGL; glGetShaderPrecisionFormat; glClearDepthf...), gles2 what ES 2.0 says it is, and both ES layers set
   GL_INVALID_ENUM for a name no glGet knows, where desktop gl.js throws. Held by tools/gate-gles2.mjs.
   **EGL 1.4** (2026-12-31, the `egl` environment, `<EGL/egl.h>`): `src/env/egl.js`, written for both hosts on the
   guest interface -- MIRAGE's Android native code calls libEGL.so, PRISM's programs the same header. One display, 12
   configurations (8888, 888 and 565, each with no depth, 16, 24 and 24+8; their native visual Android's pixel format),
   window and pbuffer surfaces, ES 1 and 2 contexts, EGL_KHR_surfaceless_context; every context draws into gl.js's one
   state. The screen is the host's: `window(native)` sizes a window, `current(surface)` sizes the framebuffer,
   `swap(surface)` shows a frame, `proc(name)` answers eglGetProcAddress. Held by tools/gate-egl.mjs.
   **An Android application's native library** (2026-12-31, the `android` environment, `<jni.h>` and `<android/log.h>`):
   `src/env/jni.js` is the JNIEnv and JavaVM it is handed, their tables in the order of AOSP's own jni.h (read from the
   header, `src/env/headers-android.js`), a function's variadic tail decoded by the method's signature. The Java side
   stays outside: an adapter's methods and fields by name, or `vm`, a Java that runs (MIRAGE's java.js interface:
   invoke/get/set), so the same library can sit in MIRAGE-ANDROID in place of the APK's x86 .so. A library has no main:
   `M.jni.load(program)` runs its C++ initialisers and JNI_OnLoad, `M.jni.call(name, self, ...args)` a registered native.
   First: Tux Rider 1.5.0 (targets/tuxrider.json), F-Droid's source, its menus and a race drawn headless.
   **SDL 3** (2026-12-31, the `sdl3` environment): `src/env/sdl3.js`, and NO headers of PRISM's -- a program compiles
   against SDL 3's own (Anarch RE's archive carries 3.4.8's), and the offsets it reads are held to gcc on them
   (`gate-sdl3`). A software renderer into one RGBA frame (nearest sampling, colour modulation, SDL's blend modes,
   rotation), audio streams mixed when the host pulls, user storage over a { path: bytes } object. SDL_MAIN_USE_CALLBACKS
   is the host's loop: SDL_EnterAppMainCallbacks runs SDL_AppInit and returns, `M.sdl3.iterate()` gives queued events to
   SDL_AppEvent then calls SDL_AppIterate, as SDL's own loop orders them. First: Anarch RE 4 (targets/anarch.json), its
   data made by its own asset tools compiled by PRISM (tools/anarch-assets.mjs, gcc's bytes).
   **The Direct3D 9 COM layer is shared too** (2026-12-15, on the guest interface): `src/env/d3d9-com.js`, moved from
   MIRAGE's src/win32/d3d9.js (03fcc5e) with what PRISM's d3d9.c did beside it, holds Direct3D 9's and 8's objects and
   D3DX's (meshes, skin info, matrix stack, constant tables, texture shaders; the math is `src/env/d3dx-math.js`).
   A host gives it `method(iface, name, impl)` -> the address of a vtable entry (PRISM: a function of the program,
   `G.entry`; MIRAGE: its stub), the model, and hooks (present pacing, the window, captures). A resource's bytes are
   the program's memory that its lock handed out, kept once; at an unlock the model gets only what was locked for
   writing (`tools/gate-d3d9-store.mjs`). src/env/d3d9.c is left with Direct3DCreate9 and the DLL's lookup.
   **Windows on the screen are MIRAGE's** (2026-12-13): its user32, gdi32, comctl32 and comdlg32 answer a compiled
   program too, through `src/env/win32-host.js`, which gives each call the x86 frame they read and calls the window
   procedures they enter. MIRAGE's two functions are passed in, not imported. src/env/win32.c and win32-gui.c are
   then compiled with `yields` (compile.js): their user32 and gdi32 become declarations. The Quakes and PuTTY
   still use the C versions.
6. fxmesa, DirectInput, an ALSA environment for both, threads; Direct3D 9 last.
