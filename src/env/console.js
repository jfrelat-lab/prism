// console.js — a DOS text console, in the guest's own memory.
//
// The point is WHERE this writes. `printf` output goes into the guest's text video RAM at 0xB8000, in
// the real format — two bytes per cell, character then attribute — with the cursor in the BIOS data
// area at 0x450/0x451, exactly where a DOS program looks for it.
//
// That is not decoration. It means the host renders the console by reading guest memory and has no
// idea whether the characters arrived through libc or because the program poked video RAM itself, and
// it means a program that DOES poke video RAM (every DJGPP program that cares about speed, through
// `sys/farptr.h` and `_dos_ds`) needs nothing added to work. The alternative — shipping text to the
// host as strings — would have made those two cases different, and only the first would ever work.
//
// It is still not an emulated VGA: there is no CRTC, no attribute controller, no mode setting. It is
// the memory layout and the semantics of writing to it, which is the part programs actually depend on.

import { VRAM_TEXT, BDA, TEXT_COLS, TEXT_ROWS } from '../link/module.js';

const RUN = 1 << 20;              // no run of stdout grows past this but for one write
/** Bytes in a list of strings: the string of the characters of those codes when it is joined. */
class Bytes {
  constructor(n) { this.b = new Uint8Array(Math.max(n, 256)); this.n = 0; }
  toString() {
    let s = '';
    for (let i = 0; i < this.n; i += 8192) s += String.fromCharCode.apply(null, this.b.subarray(i, Math.min(i + 8192, this.n)));
    return s;
  }
}
const DEFAULT_ATTR = 0x07;        // light grey on black, which is what DOS booted into

/**
 * `readChar` is how the console gets input, injected because blocking is the host's business: in a
 * worker it parks on an atomic, in a headless run it returns -1 immediately. Returning -1 means EOF,
 * which is a real answer — a program reading a closed stdin must not hang.
 */
export function installConsole(M, { readChar = () => -1, echo = true } = {}) {
  const mod = M.mod;
  const u8 = M.u8;

  const cell = (row, col) => VRAM_TEXT + (row * TEXT_COLS + col) * 2;
  const getCol = () => u8[BDA + 0x50];
  const getRow = () => u8[BDA + 0x51];
  const setPos = (col, row) => { u8[BDA + 0x50] = col; u8[BDA + 0x51] = row; };

  function clear() {
    for (let i = 0; i < TEXT_COLS * TEXT_ROWS; i++) {
      u8[VRAM_TEXT + i * 2] = 32;
      u8[VRAM_TEXT + i * 2 + 1] = DEFAULT_ATTR;
    }
    setPos(0, 0);
  }

  // The cells as 16-bit words, character low, attribute high: one store a character. An image of 64 KB has no video
  // memory: what is written there is lost.
  const CELLS = TEXT_COLS * TEXT_ROWS, ATTR = DEFAULT_ATTR << 8;
  const cells = u8.length >= VRAM_TEXT + 2 * CELLS ? new Uint16Array(u8.buffer, u8.byteOffset + VRAM_TEXT, CELLS) : new Uint16Array(CELLS);
  function scroll() {
    cells.copyWithin(0, TEXT_COLS);
    cells.fill(32 | ATTR, TEXT_COLS * (TEXT_ROWS - 1));
  }

  function newline() {
    let row = getRow();
    if (++row >= TEXT_ROWS) { scroll(); row = TEXT_ROWS - 1; }
    setPos(0, row);
  }

  function putc(code) {
    let col = getCol(), row = getRow();
    switch (code) {
      case 10: newline(); return;                                   // \n
      case 13: setPos(0, row); return;                              // \r
      case 8:  if (col > 0) setPos(col - 1, row); return;            // \b
      case 9: {                                                     // \t — DOS tabs are 8 wide
        const next = Math.min(TEXT_COLS - 1, (col + 8) & ~7);
        for (let c = col; c < next; c++) { u8[cell(row, c)] = 32; u8[cell(row, c) + 1] = DEFAULT_ATTR; }
        setPos(next, row);
        return;
      }
      case 7: return;                                               // bell: nothing to ring
      default: break;
    }
    if (col >= TEXT_COLS) { newline(); col = getCol(); row = getRow(); }
    u8[cell(row, col)] = code & 0xff;
    u8[cell(row, col) + 1] = DEFAULT_ATTR;
    setPos(col + 1, row);
  }

  clear();

  /*
   * stdout is collected as well as shown: the headless gates compare it with a native build's byte for byte. It is a list of
   * strings, and of runs of bytes that become one when the list is joined: a string for each line made a program that
   * writes megabytes (the Benchmarks Game's fasta) spend a third of its time making and collecting them.
   */
  let run = null;
  /** Room for `n` bytes in the run at the end of stdout, a new one if something else was put there since. */
  const room = (n) => {
    if (run === null || M.stdout.at(-1) !== run || (run.n + n > run.b.length && run.b.length >= RUN)) M.stdout.push(run = new Bytes(n));
    else if (run.n + n > run.b.length) { const b = new Uint8Array(Math.max(2 * run.b.length, run.n + n)); b.set(run.b); run.b = b; }
    return run;
  };
  /*
   * putc's own default case, with the cursor kept in locals: reading and writing the BDA for each character took a quarter
   * of fasta's run. The control characters putc treats specially still go through putc.
   */
  let col = 0, row = 0;
  const show = (code) => {
    if (code === 10) {
      if (++row >= TEXT_ROWS) { scroll(); row = TEXT_ROWS - 1; }
      col = 0;
    } else if (code === 13 || code === 8 || code === 9 || code === 7) {
      setPos(col, row); putc(code); col = getCol(); row = getRow();
    } else {
      if (col >= TEXT_COLS) { col = 0; if (++row >= TEXT_ROWS) { scroll(); row = TEXT_ROWS - 1; } }
      cells[row * TEXT_COLS + col++] = code | ATTR;
    }
  };
  M.write = (s) => {
    const n = s.length, r = room(n), b = r.b, at = r.n;
    let wide = 0;
    col = getCol(); row = getRow();
    for (let i = 0; i < n; i++) { const c = s.charCodeAt(i); wide |= c; b[at + i] = c; show(c > 255 ? c & 0xff | 0x100 : c); }
    setPos(col, row);
    // A character that is no byte is kept as it came.
    if (wide > 255) M.stdout.push(s); else r.n = at + n;
  };
  /**
   * The same for `n` bytes of memory, and a new line when `line`. Whoever puts another function in M.write's place, to see
   * what is written, takes this one away with it: ask for it at each call.
   */
  M.write.bytes = (p, n, line) => {
    const r = room(n + 1), b = r.b, at = r.n;
    col = getCol(); row = getRow();
    b.set(u8.subarray(p, p + n), at);
    // A run of characters that are not control ones goes into the row's cells in one loop.
    for (let i = 0; i < n;) {
      const c = u8[p + i];
      if (c < 32 && (c === 10 || c === 13 || c === 8 || c === 9 || c === 7)) { show(c); i++; continue; }
      if (col >= TEXT_COLS) { col = 0; if (++row >= TEXT_ROWS) { scroll(); row = TEXT_ROWS - 1; } }
      const base = row * TEXT_COLS + col - i, end = Math.min(n, i + TEXT_COLS - col);
      let j = i;
      for (; j < end; j++) { const d = u8[p + j]; if (d < 32 && (d === 10 || d === 13 || d === 8 || d === 9 || d === 7)) break; cells[base + j] = d | ATTR; }
      col += j - i; i = j;
    }
    if (line) { b[at + n] = 10; show(10); }
    setPos(col, row);
    r.n = at + n + (line ? 1 : 0);
  };

  M.console = { clear, putc, cursor: () => ({ col: getCol(), row: getRow() }) };

  /**
   * Line-buffered input, the way DOS's own buffered read works: characters accumulate until Enter,
   * backspace erases, and the terminal echoes. `getchar` hands them out one at a time afterwards.
   *
   * Without this, a program that prints "Press ENTER to continue." and calls getchar() carried on
   * immediately — it asked a question and ignored the answer, which is not the program's behaviour and
   * looked, on screen, like the prompt appearing for no reason.
   */
  let pending = [];
  function getchar() {
    if (pending.length) return pending.shift();
    for (;;) {
      const c = readChar();
      if (c < 0) return -1;                                  // EOF, or the host asked us to stop
      if (c === 13 || c === 10) {                            // Enter ends the line
        if (echo) putc(10);
        pending.push(10);
        return pending.shift();
      }
      if (c === 8 || c === 127) {                            // backspace edits the line
        if (pending.length) {
          pending.pop();
          if (echo) { putc(8); putc(32); putc(8); }
        }
        continue;
      }
      pending.push(c & 0xff);
      if (echo) putc(c & 0xff);
    }
  }

  Object.assign(M.rt, {
    getchar,
    putchar: (c) => { M.write(String.fromCharCode(c & 0xff)); return c & 0xff; },
    /** `gets` is unsafe by design and still in 1990s code; the caller's buffer is its own problem. */
    gets: (buf) => {
      let n = 0;
      for (;;) {
        const c = getchar();
        if (c < 0) return n ? buf : 0;
        if (c === 10) break;
        M.u8[buf + n++] = c;
      }
      M.u8[buf + n] = 0;
      return buf;
    },
  });

  return M.console;
}
