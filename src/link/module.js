// module.js — the linear memory image and the symbol/function tables.
//
// One ArrayBuffer, i386 flat: a pointer IS a 32-bit offset into it. Four regions, laid out low to
// high, because C code compares and casts pointers and expects a single ordered address space:
//
//   0x0000_0000  a reserved null page — a null dereference must fault, not silently read a global
//   0x0000_0400  the PC's low megabyte: BDA, then the VGA windows at 0xA0000 and 0xB8000
//   0x0010_0000  statics (.data then .bss), address-stable for the life of the module
//   ...          the heap, growing up (malloc)
//   top          the shadow stack, growing DOWN (alloca, address-taken locals, struct returns)
//
// The low megabyte is reserved rather than handed to the program, and that is not decoration. A
// DJGPP program reaches video memory at linear 0xA0000/0xB8000 through `_dos_ds` and `sys/farptr.h`,
// so those have to BE those addresses for such code to compile unmodified. It also means the host can
// render text mode by reading 0xB8000 out of guest memory, with no idea whether the characters got
// there through `printf` or through the program poking video RAM itself — which is the whole point of
// emulating the environment rather than substituting a backend per program.
//
// It costs one megabyte of a 256 MB address space and buys the DJGPP memory model for free.

export const NULL_GUARD = 0x1000;
export const LOW_MEMORY = 0x100000;      // the PC's first megabyte, reserved
export const BDA = 0x400;                // BIOS data area: cursor position lives at 0x450/0x451
export const VRAM_TEXT = 0xb8000;        // 80x25, two bytes per cell: character then attribute
export const VRAM_GFX = 0xa0000;         // mode 13h and the EGA/VGA planar window
export const TEXT_COLS = 80, TEXT_ROWS = 25;

/**
 * Where things sit, per ABI model. Every number below was an i386 constant in this file or in
 * runtime.js; naming them is what lets a second model exist at all.
 *
 * dos16 is the SMALL model: a near pointer is 2 bytes, so the whole address space a program can name
 * is 64K and every region has to fit inside it. That is not a smaller version of the i386 map, it is
 * a different one -- the low megabyte cannot be reserved, because 0xA0000 is not a number a 16-bit
 * pointer can hold. A 16-bit program reaches video memory through a FAR pointer instead, which is
 * refused by name today (gate-borland16), so nothing is lost here that was reachable.
 *
 * `space: null` means "whatever memory the target asked for", which is the i386 behaviour.
 */
export const LAYOUTS = {
  i386: { space: null, staticBase: LOW_MEMORY, stringGap: 64 * 1024, stack: 1024 * 1024 },
  /*
   * 64K in four parts. The string gap is 2K rather than 64K for the obvious reason -- a 64K gap IS
   * the address space -- and the stack is 4K, which is what a DOS program of this era asked its
   * linker for. Exceeding any of it is refused by name: a 2-byte pointer that wrapped would be a
   * wrong answer, and a silent one.
   */
  dos16: { space: 0x10000, staticBase: 0x100, stringGap: 2 * 1024, stack: 4 * 1024, heapMargin: 1024 },
  /*
   * The LARGE model: four-byte pointers, and CONVENTIONAL MEMORY. A far pointer here is the linear
   * address seg*16+off, and a real-mode segment tops out at 0xFFFF, so every byte a program can name
   * through FP_SEG has to sit below the first megabyte -- and in practice below 0xA0000, where video
   * memory begins. An earlier version gave this model the i386 map, statics at 0x100000: every
   * FP_SEG of program data would have come out above 0xFFFF and been truncated into a 16-bit
   * `unsigned`, silently. That is the 640K of DOS, stated as numbers.
   *
   * The image is the whole first megabyte so the device windows keep their real addresses --
   * MK_FP(0xB800, 0) IS 0xB8000 -- and data runs from 64K up to `dataEnd`, with the stack at its top.
   */
  dos16l: { space: 0x100000, staticBase: 0x10000, dataEnd: 0xA0000, stringGap: 16 * 1024, stack: 16 * 1024,
    heapMargin: 1024 },
  /*
   * MEDIUM: near data. A near pointer is an offset in DGROUP, and DGROUP is placed at linear 0, so a
   * near pointer and its linear address are the same number and widening one to far changes nothing
   * -- which is what makes two-byte and four-byte pointers to the same object agree. The price is
   * that everything a near pointer can reach -- statics, the near heap, the stack -- fits below
   * 0x10000, and running over is refused by name rather than truncated. The image is still the first
   * megabyte, so far pointers reach the device windows at their real addresses.
   */
  /*
   * THE BUDGET IS BORLAND'S, less what sharing linear 0 costs. DGROUP here also holds real mode's
   * own low memory -- the vector table (0-3FFh, getvect/setvect) and the BIOS data area (400h-4FFh,
   * which Keen Dreams reads through peek(0x40,...)) -- which a real DGROUP does not, so statics start
   * at 500h and everything above is trimmed to fit what Borland fitted: Keen's DGROUP is 59,770
   * bytes of statics and needs 1K of near heap (SAVENEARHEAP) with its stack. The stack is 2K rather
   * than Borland's 4K because PRISM keeps most locals in JS variables, and a 16-bit frame checks
   * its floor (emit.js), so running out is an error by name; the string gap is 256 bytes and the
   * heap stops 256 below the stack.
   */
  dos16m: { space: 0x100000, staticBase: 0x500, dataEnd: 0x10000, stringGap: 256, stack: 2 * 1024,
    heapMargin: 256,
    // Far data -- objects declared `far` -- from the end of DGROUP up to the video windows.
    farBase: 0x10000, farEnd: 0xA0000 },
};

export class Module {
  /**
   * `shared` backs the image with a SharedArrayBuffer instead. The image is then visible to another
   * thread with no copy, which is what lets a browser display a frame while the guest's own main
   * loop — synchronous C that never yields — keeps running in a worker.
   */
  /* `beyond`: bytes after the image that are the host's, where a real-mode program has no address (dos-display.js). */
  /* `buffer` is an image that already exists -- another thread's view of a running program (threads.js). */
  constructor({ memory = 64 * 1024 * 1024, stack = null, shared = false, model = 'i386', buffer = null, beyond = 0 } = {}) {
    const layout = LAYOUTS[model];
    if (!layout) throw new Error(`module: unknown ABI model '${model}'`);
    this.layout = layout;
    this.model = model;
    if (layout.space !== null) memory = layout.space;      // a model with a bounded space sets it
    stack = stack ?? layout.stack;
    this.buffer = buffer ?? (shared ? new SharedArrayBuffer(memory + beyond) : new ArrayBuffer(memory + beyond));
    if (buffer) memory = buffer.byteLength;
    this.u8 = new Uint8Array(this.buffer);
    this.dv = new DataView(this.buffer);
    this.size = memory;

    this.brk = layout.staticBase;       // next free static address; i386 keeps the low megabyte
    this.farBrk = layout.farBase ?? null; // next free FAR static address, for a model that has them
    // The stack sits at the top of the program's data, which is the top of the image unless the
    // model ends data earlier -- conventional memory stops at 0xA0000, below the video windows.
    const dataEnd = layout.dataEnd ?? memory;
    this.stackTop = dataEnd - 16;       // the shadow stack grows down from here
    this.stackLimit = dataEnd - stack;

    this.symbols = new Map();           // name -> {addr, size, type, kind}
    this.funcs = new Map();             // name -> {addr, fn|null, type}
    this.funcTable = [null];            // index 0 is the null function pointer
    // One entry per emitted loop back edge, when safepoints are on. Names the loop for a report.
    this.safepoints = [];
    this.strings = new Map();           // literal text -> addr, so identical literals share storage
  }

  /** Reserve `size` bytes of static storage, honouring `align`. */
  /**
   * Static storage, from a bump pointer -- and it must never cross the heap's floor.
   *
   * `finalizeHeap` takes the heap base from `brk` ONCE, when every global has been placed, so
   * anything that called `alloc` afterwards handed out addresses the guest heap had already claimed,
   * and the two sides then wrote over each other. It surfaced as two unrelated-looking failures in
   * one Lua run: an error message reading "No such file or director" with a garbage byte where its
   * last character had been, and an out-of-bounds read in the collector at shutdown. The writer was
   * `strerror`, which interns its message the first time it is asked -- long after the base was
   * frozen. Nothing reported a collision because nothing was checking for one.
   *
   * Lazy interning is legitimate: an environment shim cannot know in advance which strings a program
   * will ask for (`getenv`, `strerror`, `setlocale`, `tmpnam` all intern on demand). So the room is
   * RESERVED -- finalizeHeap leaves a gap below the heap base and sets `staticLimit` to it -- and
   * exhausting the gap is now an error that names itself instead of silent corruption.
   */
  alloc(size, align = 4) {
    const a = Math.ceil(this.brk / align) * align;
    this.brk = a + Math.max(size, 0);
    if (this.brk >= (this.staticLimit ?? this.stackLimit)) {
      throw new Error('static storage exhausted' +
        (this.staticLimit ? ' (the reserved gap below the heap is full)' : '') +
        (this.layout.dataEnd ? `; ${this.model} data ends at ${this.layout.dataEnd} bytes`
          : this.layout.space ? `; the ${this.model} address space is ${this.layout.space} bytes` : ''));
    }
    return a;
  }

  /**
   * `size` overrides the type's, for the one case where an object is bigger than its type: a struct
   * whose flexible array member the initialiser fills.
   */
  /**
   * Storage for an object declared `far`: outside the near data, in a model that has a far segment,
   * and simply static storage in one that does not -- i386 has no such thing, and `far` there says
   * nothing.
   */
  allocFar(size, align = 4) {
    if (this.farBrk === null) return this.alloc(size, align);
    // On a paragraph, so the object's segment names it at offset 0: Borland gives a module's far data a
    // segment of its own, and Wolf3D's WL_DR_A.ASM reads finetangent as [es:bx] with ES = SEG
    // finetangent ("far array, starts at offset 0").
    align = Math.max(align, 16);
    const a = Math.ceil(this.farBrk / align) * align;
    this.farBrk = a + Math.max(size, 0);
    if (this.farBrk > this.layout.farEnd) {
      throw new Error(`far storage exhausted; ${this.model} far data ends at ${this.layout.farEnd} bytes`);
    }
    return a;
  }

  defineGlobal(name, type, size = type.size ?? 4, { far = false } = {}) {
    const existing = this.symbols.get(name);
    if (existing) return existing;
    const addr = far ? this.allocFar(size, type.align ?? 4) : this.alloc(size, type.align ?? 4);
    const sym = { name, addr, size, type, kind: 'var' };
    this.symbols.set(name, sym);
    return sym;
  }

  /** The object that starts at `addr`, when a unit of the program defines it: its size is then its own, not a declaration's guess. */
  objectFrom(addr) {
    if (this.starts?.symbols !== this.symbols.size) {
      this.starts = { symbols: this.symbols.size, at: new Map() };
      for (const s of this.symbols.values()) if (s.kind === 'var' && !s.declared && s.size > 0) this.starts.at.set(s.addr, s);
    }
    return this.starts.at.get(addr) ?? null;
  }

  /**
   * A function gets an address before it has a body, because a function pointer may be taken
   * before the definition is seen and the integer value must not change afterwards.
   */
  defineFunc(name, type) {
    let f = this.funcs.get(name);
    if (f) { if (type) f.type = type; return f; }
    const index = this.funcTable.length;
    this.funcTable.push(null);
    // A function "address" is its table index tagged into the high region, so it is never confused
    // with a data pointer and an indirect call can recover the index by masking.
    f = { name, index, addr: FUNC_TAG | index, fn: null, type };
    this.funcs.set(name, f);
    return f;
  }

  bindFunc(name, jsFn) {
    const f = this.funcs.get(name) ?? this.defineFunc(name, null);
    f.fn = jsFn;
    this.funcTable[f.index] = jsFn;
    // And the module-scope binding a direct call names, which no table lookup passes through.
    this.rebindEmitted?.(name, jsFn);
    return f;
  }

  /** A string literal: NUL-terminated bytes in static storage, deduplicated. */
  intern(bytes) {
    const key = String.fromCharCode(...bytes);
    const hit = this.strings.get(key);
    if (hit !== undefined) return hit;
    const addr = this.alloc(bytes.length + 1, 1);
    this.u8.set(bytes, addr);
    this.u8[addr + bytes.length] = 0;
    this.strings.set(key, addr);
    return addr;
  }

  read(addr, n) { return this.u8.subarray(addr, addr + n); }
  cstr(addr) {
    const u8 = this.u8;
    let end = u8.indexOf(0, addr);
    if (end < 0 || end > this.size) end = Math.max(addr, this.size);
    /*
     * ONE BYTE, ONE CHARACTER. A C string is a sequence of bytes and nothing more -- it has no
     * encoding of its own -- so decoding it as UTF-8 here was a guess, and the guess was wrong in
     * both directions: `sprintf("%c", 0xE4)` came back out as the two bytes C3 A4, and Lua's own
     * strings.lua caught it at line 204.
     *
     * Mapping each byte to the character of the same code makes the round trip exact for every
     * byte, including the ones no UTF-8 decoder would accept. What the CONSOLE does with those
     * bytes is a separate question, answered where the console is -- see M.write.
     */
    // `apply`, not a spread: spreading a typed array goes through its iterator, six times slower
    // on the short strings puts and printf hand over by the hundred thousand.
    let out = '';
    for (let i = addr; i < end; i += 4096) {
      out += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + 4096, end)));
    }
    return out;
  }
}

/** Function pointers live above any plausible data address so the two can never alias. */
export const FUNC_TAG = 0x7000_0000;
export const isFuncPtr = (p) => (p & FUNC_TAG) === FUNC_TAG && p > 0;
export const funcIndex = (p) => p & ~FUNC_TAG;
