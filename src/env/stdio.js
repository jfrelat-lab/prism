// stdio.js — files, for every program rather than for one.
//
// PRISM already had `fopen`/`fread` inside MAME's platform shim, which was the wrong home for them
// twice over: they are ISO C, not MAME's, and Quake needs the other two thirds of the interface —
// seeking, character reads, writes that persist, and `fscanf`. So the file layer lives here and every
// program gets it.
//
// Files come from an injected map of name -> bytes, exactly as ROMs do: nothing is fetched, and a
// program sees only what the host was handed. A file opened for writing lives in memory for the rest
// of the session, so a game can save its configuration and read it back without anything reaching a
// real disk.
//
// There is a small descriptor layer too — `open`/`read`/`write`/`close` — but only because Quake's
// Con_DebugLog uses it, and it rides on the same store so a file written one way reads back the
// other. No `mmap`, no `stat`, no directories: the rule stands, implement what the program actually
// references, ranked by frequency, never by anticipation.

import { format, vaReader, bytesOf } from '../runtime/runtime.js';

const SEEK_SET = 0, SEEK_CUR = 1, SEEK_END = 2;
// nl_langinfo in the C locale: glibc 2.36's answers, item by item (the items are <langinfo.h>'s).
const LANGINFO_C = new Map([
  [14, 'ANSI_X3.4-1968'], [0x10000, '.'], [0x10001, ''], [0x4000f, '-'], [0x50000, '^[yY]'], [0x50001, '^[nN]'],
  [0x20026, 'AM'], [0x20027, 'PM'], [0x20028, '%a %b %e %H:%M:%S %Y'], [0x20029, '%m/%d/%y'], [0x2002a, '%H:%M:%S'],
  [0x2002b, '%I:%M:%S %p'],
  ...['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((s, i) => [0x20000 + i, s]),
  ...['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((s, i) => [0x20007 + i, s]),
  ...['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((s, i) => [0x2000e + i, s]),
  ...['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November',
    'December'].map((s, i) => [0x2001a + i, s]),
]);

// Sentinel handles for the three standard streams, and the base for real files. High enough that a
// FILE* can never be confused with a data pointer in the guest's image.
const STD32 = { STDIN: 0x7000_0001, STDOUT: 0x7000_0002, STDERR: 0x7000_0003, FIRST: 0x7100_0000 };
/*
 * UNDER A 16-BIT MODEL a FILE * is two bytes and an `int` handle sixteen bits, so the tokens above
 * would be truncated in the program's hands. There a descriptor is numbered as DOS numbers handles --
 * the lowest free from 5, after stdin/stdout/stderr/stdaux/stdprn -- and the FILE * a program holds is
 * that same small number, non-null and inside the vector table, where no data object can be. The
 * standard streams are FILE * 100h, 102h and 104h. src/env/dos.js serves int 21h on these handles.
 */
const STD16 = { STDIN: 0x100, STDOUT: 0x102, STDERR: 0x104, FIRST: 5 };

// strerror's words, glibc's for the Linux i386 numbers 0-133 (transcribed from the oracle's strerror); past
// them, "Unknown error N" as glibc says it
export const ERRNO_TEXT = [
  'Success', 'Operation not permitted', 'No such file or directory', 'No such process', 'Interrupted system call',
  'Input/output error', 'No such device or address', 'Argument list too long', 'Exec format error',
  'Bad file descriptor', 'No child processes', 'Resource temporarily unavailable', 'Cannot allocate memory',
  'Permission denied', 'Bad address', 'Block device required', 'Device or resource busy', 'File exists',
  'Invalid cross-device link', 'No such device', 'Not a directory', 'Is a directory', 'Invalid argument',
  'Too many open files in system', 'Too many open files', 'Inappropriate ioctl for device', 'Text file busy',
  'File too large', 'No space left on device', 'Illegal seek', 'Read-only file system', 'Too many links',
  'Broken pipe', 'Numerical argument out of domain', 'Numerical result out of range', 'Resource deadlock avoided',
  'File name too long', 'No locks available', 'Function not implemented', 'Directory not empty',
  'Too many levels of symbolic links', 'Unknown error 41', 'No message of desired type', 'Identifier removed',
  'Channel number out of range', 'Level 2 not synchronized', 'Level 3 halted', 'Level 3 reset',
  'Link number out of range', 'Protocol driver not attached', 'No CSI structure available', 'Level 2 halted',
  'Invalid exchange', 'Invalid request descriptor', 'Exchange full', 'No anode', 'Invalid request code',
  'Invalid slot', 'Unknown error 58', 'Bad font file format', 'Device not a stream', 'No data available',
  'Timer expired', 'Out of streams resources', 'Machine is not on the network', 'Package not installed',
  'Object is remote', 'Link has been severed', 'Advertise error', 'Srmount error', 'Communication error on send',
  'Protocol error', 'Multihop attempted', 'RFS specific error', 'Bad message',
  'Value too large for defined data type', 'Name not unique on network', 'File descriptor in bad state',
  'Remote address changed', 'Can not access a needed shared library', 'Accessing a corrupted shared library',
  '.lib section in a.out corrupted', 'Attempting to link in too many shared libraries',
  'Cannot exec a shared library directly', 'Invalid or incomplete multibyte or wide character',
  'Interrupted system call should be restarted', 'Streams pipe error', 'Too many users',
  'Socket operation on non-socket', 'Destination address required', 'Message too long',
  'Protocol wrong type for socket', 'Protocol not available', 'Protocol not supported', 'Socket type not supported',
  'Operation not supported', 'Protocol family not supported', 'Address family not supported by protocol',
  'Address already in use', 'Cannot assign requested address', 'Network is down', 'Network is unreachable',
  'Network dropped connection on reset', 'Software caused connection abort', 'Connection reset by peer',
  'No buffer space available', 'Transport endpoint is already connected', 'Transport endpoint is not connected',
  'Cannot send after transport endpoint shutdown', 'Too many references: cannot splice', 'Connection timed out',
  'Connection refused', 'Host is down', 'No route to host', 'Operation already in progress',
  'Operation now in progress', 'Stale file handle', 'Structure needs cleaning', 'Not a XENIX named type file',
  'No XENIX semaphores available', 'Is a named type file', 'Remote I/O error', 'Disk quota exceeded',
  'No medium found', 'Wrong medium type', 'Operation canceled', 'Required key not available', 'Key has expired',
  'Key has been revoked', 'Key was rejected by service', 'Owner died', 'State not recoverable',
  'Operation not possible due to RF-kill', 'Memory page has hardware error',
];
const SIGNAL_NAMES = { 1: 'Hangup', 2: 'Interrupt', 3: 'Quit', 4: 'Illegal instruction', 5: 'Trace/breakpoint trap', 6: 'Aborted',
  7: 'Bus error', 8: 'Floating point exception', 9: 'Killed', 10: 'User defined signal 1', 11: 'Segmentation fault', 12: 'User defined signal 2',
  13: 'Broken pipe', 14: 'Alarm clock', 15: 'Terminated', 17: 'Child exited', 18: 'Continued', 19: 'Stopped (signal)', 20: 'Stopped',
  21: 'Stopped (tty input)', 22: 'Stopped (tty output)' };

/*
 * scanf's engine over any source of bytes: getc0() a byte or -1, ungetc0(c) one pushed back. Shared by
 * this file's in-memory streams and src/env/kernel.js's descriptor-backed ones, so the two C libraries
 * cannot drift in how they read a number.
 */
export function scanFormat(M, getc0, ungetc0, fmtPtr, args) {
  const u8 = () => M.u8, enc = new TextEncoder();
  const flatShapeOnly = (what) => { const m = M.mod.model ?? 'i386'; if (m !== 'i386') throw new Error(`${what}: its fields are laid out for i386 and this is ${m}`); };
  // What has been consumed so far, for %n: a character read and pushed back does not count.
  let consumed = 0;
  const getc = () => { const c = getc0(); if (c >= 0) consumed++; return c; };
  const ungetc = (c) => { consumed--; ungetc0(c); };
  const fmt = M.mod.cstr(fmtPtr);
  const dv = M.mod.dv;
  let ai = 0, assigned = 0;

  const skipSpace = () => {
    for (;;) {
      const c = getc();
      if (c < 0) return -1;
      if (!/\s/.test(String.fromCharCode(c))) { ungetc(c); return c; }
    }
  };

  for (let i = 0; i < fmt.length; i++) {
    const f = fmt[i];
    // White space in the format matches any amount of it, none included, and running into the end
    // of input while doing so is not a failure: it is the NEXT directive that finds nothing.
    if (/\s/.test(f)) { skipSpace(); continue; }
    if (f !== '%') {
      const c = getc();
      if (c < 0) return assigned || -1;
      if (String.fromCharCode(c) !== f) { ungetc(c); return assigned; }
      continue;
    }
    i++;
    let suppress = false;
    if (fmt[i] === '*') { suppress = true; i++; }
    let width = '';
    while (/[0-9]/.test(fmt[i])) width += fmt[i++];
    /*
     * The length modifier says how wide the object is (C99 7.19.6.2p11), and it was skipped: %lf stored
     * a float into the double (Dear ImGui's InputDouble read 999999.00000001 back as 999999.14346421,
     * its low half a float's bits), %hd four bytes into a short, %lld four into eight.
     */
    let len = '';
    while ('hlLjzt'.includes(fmt[i])) len += fmt[i++];
    const conv = fmt[i];

    /*
     * `%[...]` -- a SCANSET. The delimiters are part of the conversion, so the format cursor has
     * to move past them here rather than in the loop's `i++`.
     *
     * Three rules that are easy to get wrong and all of which real formats use: a leading `^`
     * negates, a `]` in the FIRST position is a literal `]` rather than the end, and `a-z` is a
     * range unless the `-` is first or last. Hexen's SC_MAN.C reads its scripts with these.
     */
    let scanset = null;
    if (conv === '[') {
      let j = i + 1;
      const negate = fmt[j] === '^';
      if (negate) j++;
      let body = '';
      if (fmt[j] === ']') { body += ']'; j++; }        // a leading ] is a literal
      while (j < fmt.length && fmt[j] !== ']') body += fmt[j++];
      i = j;                                          // the loop's i++ steps past the ]
      const set = new Set();
      for (let k = 0; k < body.length; k++) {
        if (body[k] === '-' && k > 0 && k < body.length - 1) {
          for (let c = body.charCodeAt(k - 1) + 1; c <= body.charCodeAt(k + 1); c++) {
            set.add(String.fromCharCode(c));
          }
          k++;
        } else set.add(body[k]);
      }
      scanset = { negate, set };
    }

    /*
     * `%n`: the characters consumed so far, into an int. It reads nothing, skips no white space and
     * is not counted in the return value (C99 7.19.6.2p12). mapc reads its .map lines with it.
     */
    if (conv === 'n') {
      if (!suppress) dv.setInt32(args[ai++] | 0, consumed, true);
      continue;
    }

    const max = width ? +width : (conv === 'c' ? 1 : Infinity);

    /*
     * `%c` and `%[` do NOT skip leading whitespace -- they are the two conversions that can match
     * it. Skipping first made `%c` read the character after a space and `%[^\n]` read an empty
     * string at the start of every line.
     */
    if (conv !== 'c' && conv !== '[') {
      if (skipSpace() < 0) return assigned || -1;
    }
    let tok = '', ended = false;
    if (conv === 'c') {
      for (let k = 0; k < max; k++) {
        const c = getc();
        if (c < 0) break;
        tok += String.fromCharCode(c);
      }
      /*
       * Nothing at all is end of input. A SHORT read is not a failure: C99 calls it a matching
       * failure, but glibc assigns what it got and glibc is the reference here -- `sscanf("abc",
       * "%2s%2c", a, c)` returns 2 with one character in c, and PRISM returned 1 until this was
       * checked against gcc rather than against the standard.
       */
      if (!tok.length) return assigned || -1;
    } else if (scanset) {
      for (;;) {
        const c = getc();
        if (c < 0) { ended = true; break; }
        const ch = String.fromCharCode(c);
        if (scanset.set.has(ch) === scanset.negate) { ungetc(c); break; }
        tok += ch;
        if (tok.length >= max) break;
      }
    } else if (conv === 's') {
      for (;;) {
        const c = getc();
        if (c < 0) { ended = true; break; }
        if (/\s/.test(String.fromCharCode(c))) { ungetc(c); break; }
        tok += String.fromCharCode(c);
        if (tok.length >= max) break;
      }
    } else if ('diouxX'.includes(conv) || 'efgEG'.includes(conv)) {
      /*
       * The characters each conversion may consume, per conversion rather than one set for all.
       * A single permissive set let `%d` swallow hex digits, so `sscanf("abc123def", "%[^0-9]%d%[a-z]")`
       * read "123def" as its integer and the third conversion found nothing left to match.
       */
      const numeric =
        'efgEG'.includes(conv) ? /[-+0-9.eE]/ :
        'xX'.includes(conv) ? /[-+0-9a-fA-FxX]/ :
        conv === 'o' ? /[-+0-7]/ :
        conv === 'i' ? /[-+0-9a-fA-FxX]/ :          // %i takes a 0x prefix, so it needs the hex set
        /[-+0-9]/;
      for (;;) {
        const c = getc();
        if (c < 0) { ended = true; break; }
        const ch = String.fromCharCode(c);
        if (!numeric.test(ch)) { ungetc(c); break; }
        tok += ch;
        if (tok.length >= max) break;
      }
    } else {
      throw new Error(`scanf: %${conv} is not supported`);
    }
    // Nothing matched. If that is because the input ENDED, it is an input failure, which is EOF
    // when nothing has been assigned yet; a character that did not match is only a mismatch.
    if (!tok.length) return ended ? assigned || -1 : assigned;
    if (suppress) continue;

    const dst = args[ai++] | 0;
    if (conv === 'c') {
      // Exactly the bytes read, and NO terminator: %c fills a char array, not a string.
      u8().set(enc.encode(tok), dst);
    } else if (conv === 's' || scanset) {
      const bytes = enc.encode(tok);
      u8().set(bytes, dst); u8()[dst + bytes.length] = 0;
    } else if ('efgEaAG'.includes(conv)) {
      if (len === 'L') throw new Error('scanf: %L' + conv + ' (long double) is not supported');
      if (len === 'l') dv.setFloat64(dst, parseFloat(tok), true);
      else dv.setFloat32(dst, Math.fround(parseFloat(tok)), true);
    } else if (len === 'hh' || len === 'h' || len === 'll' || len === 'j') {
      const radix = 'xX'.includes(conv) ? 16 : conv === 'o' ? 8 : conv === 'i' ? 0 : 10;
      const neg = tok.startsWith('-'), body = tok.replace(/^[-+]/, '');
      const big = BigInt.asIntN(64, (neg ? -1n : 1n) * (radix === 0 ? BigInt(/^0[xX]/.test(body) ? body : /^0[0-7]/.test(body) ? '0o' + body.slice(1) : body) : radix === 10 ? BigInt(body) : BigInt((radix === 16 ? '0x' : '0o') + body.replace(/^0[xX]/, ''))));
      if (len === 'hh') dv.setInt8(dst, Number(BigInt.asIntN(8, big)));
      else if (len === 'h') dv.setInt16(dst, Number(BigInt.asIntN(16, big)), true);
      else dv.setBigInt64(dst, big, true);
    } else {
      const radix = 'xX'.includes(conv) ? 16 : conv === 'o' ? 8 : conv === 'i' ? 0 : 10;
      flatShapeOnly('scanf into an int');            // %d is an int, and an int is not always four
      dv.setInt32(dst, (radix === 0 ? Number(tok) : parseInt(tok, radix)) | 0, true);
    }
    assigned++;
  }
  return assigned;
}

/*
 * inet_aton as glibc parses it: one to four parts, each a C integer (0x hex, 0 octal, decimal), the
 * last filling the bytes the others leave (a.b.c.d, a.b.c with c 16 bits, a.b with b 24 bits, a alone
 * 32 bits); trailing white space ends it, anything else refuses it. The address in network order, as
 * the word in memory: the value a little-endian load of struct in_addr gives.
 */
function inetAton(str) {
  const m = /^([^\s]*)(?:\s.*)?$/s.exec(str);
  if (!m || !m[1]) return null;
  const parts = m[1].split('.');
  if (parts.length > 4) return null;
  const vals = [];
  for (const p of parts) {
    if (!/^(?:0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/.test(p)) return null;   // "0x" alone is refused
    vals.push(/^0[xX]/.test(p) ? parseInt(p.slice(2), 16) : p.length > 1 && p[0] === '0' ? parseInt(p, 8) : Number(p));
  }
  const last = vals.pop(), n = vals.length;
  if (vals.some((v) => v > 255) || last > [0xffffffff, 0xffffff, 0xffff, 0xff][n]) return null;
  let host = last;
  vals.forEach((v, i) => { host += v * 2 ** (24 - 8 * i); });
  host >>>= 0;
  return (((host & 0xff) << 24) | ((host & 0xff00) << 8) | ((host >>> 8) & 0xff00) | (host >>> 24)) >>> 0;
}

export function installStdio(M, {
  files = {}, readChar = () => -1, env = {},
  /*
   * The files are a real filesystem's tree -- an installation laid out where its program looks, as
   * Chromium B.S.U.'s /usr/local/share/chromium-bsu -- so a path is exactly itself: no basename
   * guess. With the guess, stat() of a path that does not exist answered for a file of the same
   * name elsewhere, and the program then failed to open what stat had promised.
   */
  exactPaths = false,
  /*
   * Whether a byte is waiting on stdin, for `select`. A program that POLLS its input needs to ask
   * that question without consuming an answer -- Doom's sound server does exactly this, a
   * zero-timeout select on fd 0, and it is what makes its loop cooperative instead of blocking.
   * Unanswerable by default: with no way to peek, "nothing is waiting" is the truthful reply.
   */
  stdinPending = () => false,
  /* The directory the program starts in, as a wrapper script's `cd` leaves it (Debian's Abuse). */
  cwd: startDir = '',
  /*
   * Descriptors numbered as DOS numbers handles, the lowest free from 5 (buildEnv says so for a Watcom program).
   * Rise of the Triad's checksum of its data covers the table its lumps' handles are written in.
   */
  dosHandles = false,
} = {}) {
  const u8 = () => M.u8;
  const enc = new TextEncoder();
  // gettext's domain state. Its answers are interned once per distinct string: the static area is small.
  const intlStrings = new Map();
  const intl = {
    domain: 'messages', dirs: new Map(), codesets: new Map(),
    str: (t) => { let p = intlStrings.get(t); if (p === undefined) intlStrings.set(t, p = M.mod.intern([...enc.encode(t), 0])); return p; },
  };
  /*
   * THE CURRENT DIRECTORY, as a key prefix of the store ('' is its root). chdir was a no-op and getcwd
   * said "/", so a relative name was looked up from the root -- and found by the "ends with" match
   * below in whichever directory came first. Tux Racer chdir()s into a course and opens elev.rgb and
   * terrain.rgb: every course has both, the store's order is the order its files ARRIVED in, and the
   * game read two different courses' bitmaps ("terrain bitmap must have same dimensions as
   * elevation bitmap") or, worse, a wrong course whole. Its course list (Tcl's `cd courses; glob *`)
   * listed the root, so no preview was ever bound.
   */
  let cwd = String(startDir).replace(/\\/g, '/').toLowerCase().replace(/^\/+|\/+$/g, '');
  // errno is the program's own global (a tentative definition in errno.h): set it where it lives.
  const setErrno = (v) => { const e = M.mod.symbols.get('errno'); if (e) M.mod.dv.setInt32(e.addr, v, true); };

  // name (lower-cased, forward slashes) -> Uint8Array. The store outlives any open handle, which is
  // what makes "write a file, close it, open it again" work.
  /*
   * A file may be handed over as a FUNCTION that returns its bytes: a file known to exist whose
   * contents are fetched the first time something reads or stats it. MAME 0.34 is why -- a ROM
   * collection is thousands of zips and a run opens one or two of them, named by the program at
   * run time (a clone opens its parent's), so neither loading them all nor guessing which is right.
   * A function that returns null leaves an empty file.
   */
  const store = new (class extends Map {
    get(k) {
      let v = super.get(k);
      if (typeof v === 'function') { v = v() ?? new Uint8Array(0); super.set(k, v); }
      return v;
    }
  })();
  for (const [name, bytes] of Object.entries(files)) {
    store.set(norm(name), bytes instanceof Uint8Array || typeof bytes === 'function' ? bytes : new Uint8Array(bytes));
  }

  /*
   * A path's identity, not its spelling. Backslashes become slashes, case is dropped -- and a
   * leading `./` is removed, because it is not part of the name: Quake II opens `./baseq2/pak0.pak`
   * and a store keyed `baseq2/pak0.pak` must recognise it, or the exact match is missed and the
   * basename fallback below answers with whatever else is called pak0.pak.
   */
  function norm(name) {
    let p = String(name).replace(/\\/g, '/').toLowerCase();
    /*
     * A drive's ROOT is the store's: there is one drive, C:, and `c:\\lcache00.tmp` (Abuse's DOS
     * build puts its Lisp cache there) is the file `lcache00.tmp` at the top -- kept as `c:/...` it
     * named a directory `c:` that never exists, and every file created there failed.
     */
    p = p.replace(/^[a-z]:\//, '/');
    // Relative to the current directory, unless absolute or a DOS drive path.
    if (cwd && !p.startsWith('/') && !/^[a-z]:/.test(p)) p = `${cwd}/${p}`;
    while (p.startsWith('./')) p = p.slice(2);
    /*
     * ...and a leading SLASH, for the same reason. This store is one flat relative namespace -- the
     * host hands over files keyed by their path under the directory they came from -- so a program
     * that names its file from an empty base directory asks for `/id1/pak0.pak`, which is the same
     * file as `id1/pak0.pak` and nothing else.
     *
     * Quake's DOS build is the one that does it: it derives basedir from argv[0], gets "", and every
     * path it builds starts with a slash. With one game's data loaded nothing showed, because the
     * basename fallback answered; with the whole shelf loaded the fallback found TWO files called
     * pak0.pak, correctly refused to guess, and the game reported that it could not load gfx.wad --
     * a file that was right there inside a pak it had failed to open.
     */
    while (p.startsWith('/')) p = p.slice(1);
    // `.` alone is the directory every key is relative to: opendir(".") lists the whole store.
    if (p === '.') return '';
    // `.` and `..` components resolved, for a name built from the current directory ("courses/..").
    if (/(^|\/)\.\.?(\/|$)/.test(p)) {
      const out = [];
      for (const part of p.split('/')) {
        if (part === '.' || part === '') continue;
        if (part === '..') out.pop(); else out.push(part);
      }
      return out.join('/');
    }
    /*
     * Consecutive slashes are one, as POSIX resolves them: `lib/python2.5//os.py` is `lib/python2.5/
     * os.py`. A program joining a component onto a directory that already ends in a slash (CPython's
     * sys.path entries can) asks for the doubled form; only the basename guess ever answered it, so
     * with exact paths it named no file.
     */
    return p.replace(/\/\.\//g, '/').replace(/\/{2,}/g, '/');
  }

  // Open directories. The base keeps a DIR handle clear of a file descriptor's range.
  // Installed signal actions, remembered because a caller reads back what it stored.
  const signals = new Map();

  const dirs = [];
  const DIR_BASE = 0x7000;

  /**
   * DOS matched file names case-insensitively and both games rely on it: MAME's ladybug driver asks
   * for `lb1.cpu` while its own readme says `LB1.CPU`, and Quake's pak files mix cases freely. An
   * exact match wins; a basename match is the fallback, so `pacman/pacman.6e` finds a file supplied
   * as `pacman.6e`.
   */
  function find(name, { guess = !exactPaths } = {}) {
    const want = norm(name);
    if (store.has(want)) return want;
    // A key that ends with the whole requested path: a store keyed one directory deeper still
    // identifies the file, and the directory is what tells two files of the same name apart.
    for (const k of store.keys()) if (k.endsWith(`/${want}`)) return k;
    if (!guess) return null;
    const base = want.replace(/^.*\//, '');
    /*
     * The BASENAME fallback, and only when it is UNAMBIGUOUS. `pacman/pacman.6e` finding a file
     * supplied as `pacman.6e` is what a person who unzipped one ROM set expects; `./baseq2/pak0.pak`
     * finding Quake ONE's `ID1/PAK0.PAK` because both end in pak0.pak is not, and that is what
     * happened the moment the page was given several games' data at once -- Quake II loaded a pack
     * of 339 files instead of 1106 and died on a texture.
     */
    let hit = null;
    for (const k of store.keys()) {
      if (k !== base && k.replace(/^.*\//, '') !== base) continue;
      if (hit) return null;                     // two files answer to this name; neither is meant
      hit = k;
    }
    return hit;
  }

  // PATH is here because Lua's files.lua opens with `assert(type(os.getenv"PATH") == "string")`:
  // a POSIX program may reasonably assume it exists, and an absent one is a stranger answer than a
  // short one.
  M.envTZ = () => environment.TZ ?? null;
  const environment = { HOME: '/', USER: 'prism', TMPDIR: '/', PATH: '/bin:/usr/bin', ...env };
  /*
   * The one user's ids. Not 0: an ordinary user, as $USER names one -- FreeCiv's client and server
   * both refuse to run as root ("you're trying to run me as superuser!") and say so before anything.
   */
  const ids = () => M.ids ?? { uid: 1000, gid: 1000 };   // the 'kernel' environment has its kernel's
  let passwdEntry = 0;
  const passwd = () => {
    if (passwdEntry) return passwdEntry;
    const str = (t) => M.mod.intern([...enc.encode(t), 0]);
    const p = M.rt.malloc(28);
    const dv = M.mod.dv;
    dv.setUint32(p, str(environment.USER), true);        // pw_name
    dv.setUint32(p + 4, str('x'), true);                  // pw_passwd
    dv.setUint32(p + 8, ids().uid, true);                       // pw_uid
    dv.setUint32(p + 12, ids().gid, true);                      // pw_gid
    dv.setUint32(p + 16, str(environment.USER), true);   // pw_gecos
    dv.setUint32(p + 20, str(environment.HOME), true);   // pw_dir
    dv.setUint32(p + 24, str('/bin/sh'), true);           // pw_shell
    return (passwdEntry = p);
  };
  const interned = new Map();

  const small = (M.abi?.ptr ?? 4) === 2;
  let { STDIN, STDOUT, STDERR, FIRST } = small ? STD16 : STD32;
  /*
   * Under i386 the three standard streams point at FILE objects in the program's memory, as glibc's
   * do, with their descriptor where glibc keeps it (_fileno, offset 56 of the 148 bytes): STLport's
   * iostreams open wcin, wcout and wcerr on _fileno(stdin) and the others at start-up. The tokens
   * stay tokens to the rest of this file -- every comparison is with these three names.
   */
  if (!small && M.rt?.malloc) {
    const fileAt = (fd) => { const p = M.rt.malloc(148); if (!p) return 0; M.mod.u8.fill(0, p, p + 148); M.mod.dv.setInt32(p + 56, fd, true); return p; };
    const [i, o, e] = [fileAt(0), fileAt(1), fileAt(2)];
    if (i && o && e) { STDIN = i; STDOUT = o; STDERR = e; }
  }
  const handles = new Map();
  const dos = small || dosHandles;
  if (dos) FIRST = STD16.FIRST;
  let next = FIRST;
  // The next descriptor: DOS hands out the lowest free one; i386 keeps counting up, as before.
  const take = () => {
    if (!dos) return next++;
    let h = FIRST;
    while (handles.has(h)) h++;
    if (h > 0xffff) throw new Error('stdio: out of 16-bit handles');
    return h;
  };

  const fileOf = (fp) => handles.get(fp | 0) ?? null;
  let tmpSeq = 0;

  /*
   * DIRECTORIES EXIST, even in a flat store.
   *
   * `fopen(name, "w")` used to succeed for any name at all, which is not what a filesystem does:
   * `io.open('/a/b/c/d', 'w')` must fail, and Lua's files.lua asserts exactly that on line 46. A
   * store with no notion of directories cannot answer, so it gets one -- the set of directories that
   * hold a file, plus the ones a program made.
   *
   * Reading is unaffected: a read of a missing file already failed, whatever its path.
   */
  const dirsOf = (key) => {
    const out = [];
    const parts = key.split('/');
    for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('/') || '/');
    return out;
  };
  // Seeded in the store's own namespace: norm() strips a leading slash, so tmpnam's `/tmp/prismN`
  // is looked up as `tmp/...` and its directory as `tmp`. Seeded as '/tmp', every temporary file
  // was refused, and files.lua skipped all of its i/o tests saying only "cannot be open".
  const directories = new Set(['', '/', '.', norm('/tmp')]);
  /*
   * An open file's bytes are the STORE'S, read through on every access -- not a copy taken at open.
   * Two handles on one file are two descriptors on one inode: what one writes, the other reads, and
   * `fopen(name, "w")` truncates for every reader. A snapshot made a reader opened before the write
   * see the file as it was when it opened, forever; files.lua:678 is exactly that test. A file
   * removed while open keeps the last bytes its handle saw, as an unlinked file does on POSIX.
   */
  const openFile = (key, fields) => {
    let last = store.get(key) ?? new Uint8Array(0);
    return Object.assign({
      key,
      // A buffered writer's unflushed bytes live in its OWN shadow until a flush publishes them.
      buf: 'none', bufSize: 0, pending: 0, shadow: null,
      get bytes() {
        if (this.shadow) return this.shadow;
        const cur = store.get(key); if (cur) last = cur; return last;
      },
      set bytes(v) {
        if (this.shadow) { this.shadow = v; return; }
        last = v; store.set(key, v);
      },
    }, fields);
  };
  /*
   * BUFFERING, only where the program asks for it. setvbuf/setbuf choose full, line or none; the
   * bytes a buffered stream writes stay in its shadow copy, invisible to every other handle on the
   * file, until C says they leave: the buffer fills, a newline in line mode, fflush, fclose, a seek,
   * or the program ending. files.lua:675-692 tests exactly those four observations.
   *
   * The DEFAULT stays unbuffered. C99 7.19.3p7 makes a file fully buffered unless it is interactive,
   * and adopting that everywhere would change when every target's files become visible; it is a
   * decision of its own (ROADMAP), not a side effect of passing one test.
   */
  const beforeWrite = (h) => {
    if (h.buf !== 'none' && !h.shadow) h.shadow = Uint8Array.from(store.get(h.key) ?? []);
  };
  const flush = (h) => {
    if (!h?.shadow) return;
    const out = h.shadow;
    h.shadow = null; h.pending = 0;
    h.bytes = out;
  };
  const afterWrite = (h, n, newline) => {
    if (!h.shadow) return;
    h.pending += n;
    if ((h.buf === 'line' && newline) || h.pending >= h.bufSize) flush(h);
  };
  for (const k of store.keys()) for (const d of dirsOf(k)) directories.add(d);
  const dirExists = (key) => {
    const i = key.lastIndexOf('/');
    if (i < 0) return true;                          // no directory component at all
    return directories.has(key.slice(0, i) || '/');
  };
  /*
   * freopen's whole point: a standard stream that now goes somewhere else. Keyed by the SENTINEL,
   * because `stdout` is not a handle in the store -- it is a token every writer checks for.
   */
  const redirected = new Map();
  // Counts up rather than randomises: two temporaries must differ, and a run must repeat itself.
  let mkstempCounter = 1;

  /*
   * A SHAPE written at i386 offsets is not a smaller thing under a 16-bit model, it is a wrong one.
   *
   * `struct stat` is the clearest case, and the comment beside its offsets already says why: they
   * and PRISM's own sys/stat.h "are one thing in two places". Under dos16 that header's ints become
   * two bytes and every offset below ST_MODE moves, while these constants do not -- so writing
   * anyway puts real bytes in the wrong fields, which is a wrong answer and a silent one. The same
   * holds for struct tm (nine ints, strided by four here) and for fd_set.
   *
   * Refused by name until a program needs one of them badly enough to earn a model-aware layout.
   * `time` is deliberately NOT guarded: it writes a time_t, which is a long, which is four bytes in
   * both models. Keen Dreams calls time and none of the others -- measured, one of nine.
   */
  const flatShapeOnly = (what) => {
    const m = M.mod.model ?? 'i386';
    if (m !== 'i386') {
      throw new Error(`${what}: its fields are laid out for i386 and this is ${m}`);
    }
  };
  // The calendar of `secs` (already shifted to local time when it is local) into ONE static struct tm.
  const TM_BYTES = 44;   // glibc i386: nine ints, tm_gmtoff, tm_zone
  const tmOf = (secs, isdst, gmtoff = 0, zone = 'GMT') => {
    flatShapeOnly('struct tm');
    if (!M.__tm) M.__tm = M.rt.malloc(TM_BYTES);
    const d = new Date(secs * 1000);
    const f = [d.getUTCSeconds(), d.getUTCMinutes(), d.getUTCHours(), d.getUTCDate(),
               d.getUTCMonth(), d.getUTCFullYear() - 1900, d.getUTCDay(),
               Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400000) - 1, isdst ? 1 : 0];
    for (let i = 0; i < 9; i++) M.mod.dv.setInt32(M.__tm + i * 4, f[i] | 0, true);
    // tm_gmtoff and tm_zone: east of UTC in seconds, and a name (gmtime's is GMT, as glibc)
    M.mod.dv.setInt32(M.__tm + 36, gmtoff | 0, true);
    M.mod.dv.setUint32(M.__tm + 40, staticString(zone), true);
    return M.__tm;
  };

  let hostAt = 0;
  // gethostbyname's one static struct hostent, with its name, an empty list of aliases and one address after it.
  const hostent = (name, a) => {
    if (hostAt) M.rt.free(hostAt);
    const p = hostAt = M.rt.malloc(36 + name.length + 1), dv = M.mod.dv;
    [p + 36, p + 20, 2, 4, p + 24, 0, p + 32, 0, a].forEach((v, i) => dv.setUint32(p + 4 * i, v >>> 0, true));
    for (let i = 0; i < name.length; i++) M.u8[p + 36 + i] = name.charCodeAt(i);
    M.u8[p + 36 + name.length] = 0;
    return p;
  };
  let hErrnoAt = 0, groupRead = false;
  // A string the library returns and keeps (nl_langinfo, ctermid(NULL)): made once, never freed.
  const kept = new Map();
  let tempnamCount = 0;
  // pathconf's answers: _PC_LINK_MAX .. _PC_VDISABLE, as glibc gives them for its root directory
  const PATHCONF = { 0: 127, 1: 255, 2: 255, 3: 255, 4: 4096, 5: 4096, 6: 1, 7: 1, 8: 0 };
  const staticString = (s) => {
    if (!kept.has(s)) { const p = M.rt.malloc(s.length + 1); for (let i = 0; i < s.length; i++) M.u8[p + i] = s.charCodeAt(i); M.u8[p + s.length] = 0; kept.set(s, p); }
    return kept.get(s);
  };

  const pages = pageArenas(M);
  const strerrorText = new Map();
  let ntoaBuf = null;            // inet_ntoa's static buffer, made at its first call
  const api = {
    /*
     * The four modes, each doing what it says. The comment here used to describe them correctly and
     * the code did not: "r+" took the create-and-truncate path, so opening a file for UPDATE emptied
     * it. Lua's files.lua:628 reads back what it wrote through an "r+" handle.
     *
     *   r   must exist. read only.  position 0, content kept.
     *   r+  must exist. read+write. position 0, content kept.
     *   w   created.    write only. truncated.
     *   w+  created.    read+write. truncated.
     *   a   created.    write only. content kept, writes go to the end.
     *   a+  created.    read+write. content kept, writes go to the end.
     */
    fopen: (namePtr, modePtr) => openNamed(M.mod.cstr(namePtr), M.mod.cstr(modePtr)),
    openNamed: (name, mode) => {
      const key = find(name);
      const update = mode.includes('+');
      const kind = mode[0];
      const readable = kind === 'r' || update;
      const writable = kind !== 'r' || update;

      if (kind === 'r') {
        if (key === null) return 0;                     // NULL: not found, which programs check
        const h = take();
        handles.set(h, openFile(key, { pos: 0, read: true, write: update, eof: false }));
        return h;
      }
      // A new file can only be created in a directory that exists.
      if (key === null && !dirExists(norm(name))) return 0;
      const existing = key !== null ? store.get(key) : null;
      const start = kind === 'a' && existing ? existing : new Uint8Array(0);
      const k = key ?? norm(name);
      store.set(k, start);
      const h = take();
      handles.set(h, openFile(k, { pos: kind === 'a' ? start.length : 0,
                                   read: readable, write: writable, append: kind === 'a', eof: false }));
      return h;
    },

    fclose: (fp) => {
      const f = fp | 0;
      /* Closing a redirected standard stream puts it back where it belongs. */
      if (redirected.has(f)) { flush(handles.get(redirected.get(f))); handles.delete(redirected.get(f)); redirected.delete(f); return 0; }
      const h = handles.get(f);
      flush(h);
      if (h?.temporary) store.delete(h.key);
      handles.delete(f);
      return 0;
    },

    /*
     * freopen: reopen a STREAM on a new file. For an ordinary FILE* that is a close followed by an
     * open reusing the same token; for stdout or stderr it is the only way a program can send its
     * printf output to a file, which is what gcc's printf-2.c and user-printf.c do to check that
     * printf was not optimised away.
     */
    freopen: (namePtr, modePtr, fp) => {
      const f = fp | 0;
      const fresh = api.fopen(namePtr, modePtr);
      if (!fresh) return 0;
      if (f === STDOUT || f === STDERR || f === STDIN) {
        if (redirected.has(f)) handles.delete(redirected.get(f));
        redirected.set(f, fresh);
        return f;                          /* the STREAM comes back, not a new one */
      }
      handles.delete(f);
      handles.set(f, handles.get(fresh));
      handles.delete(fresh);
      return f;
    },

    fread: (dst, size, count, fp) => {
      const h = fileOf(fp);
      if (!h) return 0;
      if (!h.read) { h.err = true; return 0; }
      const want = (size | 0) * (count | 0);
      const got = Math.max(0, Math.min(want, h.bytes.length - h.pos));
      u8().set(h.bytes.subarray(h.pos, h.pos + got), dst);
      h.pos += got;
      if (got < want) h.eof = true;
      return size ? Math.floor(got / size) : 0;
    },

    fwrite: (src, size, count, fp) => {
      const h = fileOf(fp);
      const n = (size | 0) * (count | 0);
      if (!h) {                                  // stdout/stderr, or a stream we never opened
        // One byte, one character, as putBytes and cstr have it: decoding as UTF-8 turned a binary
        // write (a PBM bitmap through cout) into U+FFFDs and pairs folded into one character.
        if ((fp | 0) === STDOUT || (fp | 0) === STDERR) {
          if (M.write.bytes) { M.write.bytes(src, n, false); return count | 0; }
          const bytes = u8();
          let s = '';
          for (let i = src; i < src + n; i += 4096) s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + 4096, src + n)));
          M.write(s);
        }
        return count | 0;
      }
      /*
       * A STREAM OPENED FOR READING REFUSES TO BE WRITTEN. Obvious, and it was not checked anywhere:
       * a write to an "r" handle simply appended. Lua's files.lua:299 does `io.input():write("xuxu")`
       * and asserts it fails with a message and an errno, which is the whole point of the test.
       */
      if (!h.write) { h.err = true; return 0; }
      beforeWrite(h);
      grow(h, h.pos + n);
      const data = u8().slice(src, src + n);
      h.bytes.set(data, h.pos);
      h.pos += n;
      afterWrite(h, n, data.includes(10));
      return count | 0;
    },

    fseek: (fp, off, whence) => {
      const h = fileOf(fp);
      if (!h) return -1;
      if (whence !== SEEK_CUR && whence !== SEEK_END && whence !== 0) { setErrno(22); return -1; }   // EINVAL
      const base = whence === SEEK_CUR ? h.pos : whence === SEEK_END ? h.bytes.length : 0;
      const p = base + (off | 0);
      if (p < 0) return -1;
      flush(h);
      h.pos = p; h.eof = false;
      return 0;
    },
    ftell: (fp) => { const h = fileOf(fp); return h ? h.pos : -1; },
    // off_t is long here, so these are fseek and ftell under their POSIX names
    fseeko: (fp, off, whence) => api.fseek(fp, off, whence),
    ftello: (fp) => api.ftell(fp),
    // fpos_t is a long here (stdio.h): the position, as ftell and fseek keep it.
    fgetpos: (fp, pos) => { const h = fileOf(fp); if (!h) return -1; M.mod.dv.setInt32(pos, h.pos, true); return 0; },
    fsetpos: (fp, pos) => api.fseek(fp, M.mod.dv.getInt32(pos, true), 0),
    rewind: (fp) => { const h = fileOf(fp); if (h) { flush(h); h.pos = 0; h.eof = false; } },

    fgetc: (fp) => readByte(fp),
    getc: (fp) => readByte(fp),
    getchar: () => readByte(STDIN),
    /*
     * C 7.19.7.11: pushing back EOF FAILS, and the stream is unchanged -- the end-of-file indicator
     * included. Accepting it stepped the position back a byte and cleared the flag, so a program
     * that reads to the end, gets EOF and dutifully pushes it back re-read the last character. Lua's
     * files.lua does exactly that (test_eof does getc then ungetc unconditionally) and its
     * `f:read(0)` at end of file then answered "not at the end".
     */
    ungetc: (c, fp) => {
      if ((c | 0) === -1) return -1;
      if ((fp | 0) === STDIN) {
        stdinBack.push(c & 0xff);
        stdinEof = false;   // pushed back
        return c & 0xff;
      }
      const h = fileOf(fp);
      if (!h || h.pos <= 0) return -1;
      h.pos--;
      h.eof = false;                 // a SUCCESSFUL push-back clears it, and only that
      return c & 0xff;
    },

    fgets: (dst, n, fp) => {
      let i = 0;
      const limit = (n | 0) - 1;
      for (; i < limit; ) {
        const c = readByte(fp);
        if (c < 0) break;
        u8()[dst + i++] = c;
        if (c === 10) break;
      }
      if (i === 0) return 0;
      u8()[dst + i] = 0;
      return dst;
    },

    /*
     * fprintf and vfprintf BELONG here, not in the runtime: they take a FILE*, and this is the layer
     * that knows what one is. The runtime's pair discarded the stream and wrote to the console, so
     * `fprintf(fp, ...)` never reached a file and `fprintf(pipe, ...)` never reached a pipe -- which
     * is how Doom's sound commands ended up printed on stdout while the sound server, correctly
     * mixing whatever it was sent, produced silence.
     *
     * Byte at a time, through writeByte, so the sink lookup and the STDOUT/STDERR cases stay in one
     * place rather than being re-decided here.
     */
    fprintf: (fp, fmtPtr, args) => putBytes(fp, format(M, fmtPtr, args ?? [])),
    vfprintf: (fp, fmtPtr, ap) => putBytes(fp, format(M, fmtPtr, vaReader(M, ap))),

    fputc: (c, fp) => { writeByte(fp, c & 0xff); return c & 0xff; },
    putc: (c, fp) => { writeByte(fp, c & 0xff); return c & 0xff; },
    /*
     * printf, puts and putchar write to the STREAM stdout, not to the host's console.
     *
     * runtime.js sends all three straight to M.write, which is right until something redirects
     * stdout -- and freopen is exactly that. It is the same shape as the fprintf that ignored its
     * stream: a writer that knows where the bytes go instead of asking. Routing them through
     * writeByte costs nothing and means one place decides.
     */
    printf: (fmtPtr, args) => putBytes(STDOUT, format(M, fmtPtr, args ?? [])),
    vprintf: (fmtPtr, ap) => putBytes(STDOUT, format(M, fmtPtr, vaReader(M, ap))),
    puts: (sPtr) => { if (!memoryOut(STDOUT, sPtr, -1, true)) putBytes(STDOUT, M.mod.cstr(sPtr) + '\n'); return 1; },
    putchar: (c) => { writeByte(STDOUT, c & 0xff); return c & 0xff; },

    // One byte, one character, as cstr reads it: encoding it as UTF-8 doubled every byte above 0x7F.
    fputs: (sPtr, fp) => { const n = memoryOut(fp, sPtr, -1, false); return n ? n - 1 : putBytes(fp, M.mod.cstr(sPtr)); },

    feof: (fp) => { if ((fp | 0) === STDIN) return stdinEof ? 1 : 0; const h = fileOf(fp); return h && h.eof ? 1 : 0; },
    ferror: (fp) => { const h = fileOf(fp); return h && h.err ? 1 : 0; },
    clearerr: (fp) => { if ((fp | 0) === STDIN) stdinEof = false; const h = fileOf(fp); if (h) { h.eof = false; h.err = false; } },
    // fflush(NULL) flushes every stream; an unbuffered one has nothing waiting.
    fflush: (fp) => {
      if ((fp | 0) === 0) { for (const h of handles.values()) flush(h); return 0; }
      flush(fileOf(fp));
      return 0;
    },
    // _IOFBF 0, _IOLBF 1, _IONBF 2 (headers.js). A size of 0 means BUFSIZ; the caller's buffer, if
    // any, is not used -- the shadow is where the bytes wait, and nothing reads the caller's array.
    setvbuf: (fp, bufPtr, mode, size) => {
      const h = fileOf(fp);
      if (!h) return 0;
      const m = ['full', 'line', 'none'][mode | 0];
      if (!m) return -1;
      flush(h);
      h.buf = m; h.bufSize = (size >>> 0) || 8192;
      return 0;
    },
    setlinebuf: (fp) => { api.setvbuf(fp, 0, 1, 8192); },
    setbuf: (fp, bufPtr) => { api.setvbuf(fp, bufPtr, bufPtr ? 0 : 2, 8192); },

    unlink: (namePtr) => { const k = find(M.mod.cstr(namePtr)); if (k) store.delete(k); return k ? 0 : -1; },
    remove: (namePtr) => api.unlink(namePtr),
    rename: (aPtr, bPtr) => {
      const k = find(M.mod.cstr(aPtr));
      if (!k) return -1;
      store.set(norm(M.mod.cstr(bPtr)), store.get(k));
      store.delete(k);
      return 0;
    },

    // Interned once per number: interning takes from a gap that is finite, and a program may ask often.
    strerror: (e) => {
      const n = e | 0;
      let p = strerrorText.get(n);
      if (p === undefined) strerrorText.set(n, p = M.mod.intern([...enc.encode(ERRNO_TEXT[n] ?? `Unknown error ${n}`), 0]));
      return p;
    },
    // "s: message" from errno, as glibc writes it; no prefix for a null or empty s
    perror: (p) => {
      const sym = M.mod.symbols.get('errno'), e = sym ? M.mod.dv.getInt32(sym.addr, true) : 0;
      const s = p ? M.mod.cstr(p) : '';
      M.write(`${s ? `${s}: ` : ''}${ERRNO_TEXT[e] ?? `Unknown error ${e}`}\n`);
    },
    // a signal's description, glibc's words for the Linux i386 numbers <signal.h> defines
    strsignal: (sig) => M.mod.intern([...enc.encode(SIGNAL_NAMES[sig] ?? `Unknown signal ${sig}`), 0]),

    /*
     * A small `fscanf`, covering what Quake asks of it: whitespace, `%d`, `%f`, `%s` and literal
     * characters. Quake reads its save games and its `.pts` point files with it. Anything else is
     * refused loudly rather than silently returning garbage — a scanf that quietly matches nothing
     * looks exactly like a corrupt file.
     */
    fscanf: (fp, fmtPtr, args) => scanFormat(M, () => readByte(fp), (c) => api.ungetc(c, fp), fmtPtr, args ?? []),
    sscanf: (sPtr, fmtPtr, args) => {
      let p = sPtr | 0;
      return scanFormat(M, () => { const c = u8()[p]; if (!c) return -1; p++; return c; }, () => { p--; }, fmtPtr, args ?? []);
    },
    scanf: (fmtPtr, args) => api.fscanf(STDIN, fmtPtr, args),
    // scanFormat indexes its pointers: they are read off the va_list as far as an index asks
    vsscanf: (sPtr, fmtPtr, ap) => {
      const va = vaReader(M, ap), got = [];
      const args = new Proxy(got, { get: (t, k) => { if (typeof k === 'string' && /^\d+$/.test(k)) while (t.length <= +k) t.push(va.ptr()); return t[k]; } });
      return api.sscanf(sPtr, fmtPtr, args);
    },
  };

  /*
   * A file's bytes are a view of the file's length over a buffer that may be larger. The spare room
   * is used before a new buffer is made: the view used to be cut to the exact length, so the next
   * write found no room, and writing a file four bytes at a time copied it whole each time --
   * two thirds of Neverball's mapc went there. Only a buffer grown HERE is extended in place: a
   * file's first bytes may be a view into memory shared with something else.
   */
  const grown = new WeakSet();
  function grow(h, need) {
    const b = h.bytes;
    if (b.length >= need) return;
    // The store must see the same object the handle grows into, or a re-open reads the old bytes.
    const len = Math.max(need, h.pos);
    if (grown.has(b.buffer) && b.byteOffset === 0 && b.buffer.byteLength >= len) { h.bytes = new Uint8Array(b.buffer, 0, len); return; }
    const bigger = new Uint8Array(Math.max(len, b.length * 2, 64));
    bigger.set(b);
    grown.add(bigger.buffer);
    h.bytes = bigger.subarray(0, len);
  }

  // Standard input has no handle -- its bytes come from the host's readChar -- so its end-of-file
  // indicator lives here: feof(stdin) after the host ran out is how a program tells EOF from error.
  let stdinEof = false;
  const stdinBack = [];                          // what ungetc gave back: the host cannot be handed a byte
  function readByte(fp) {
    const f = fp | 0;
    if (f === STDIN) { const c = stdinBack.length ? stdinBack.pop() : readChar(); if (c < 0) stdinEof = true; return c; }
    const h = fileOf(fp);
    if (!h) return -1;
    if (!h.read) { h.err = true; return -1; }      // a write-only stream is not readable
    if (h.pos >= h.bytes.length) { h.eof = true; return -1; }
    return h.bytes[h.pos++];
  }

  /** A formatted string to a stream, as bytes -- a C string is bytes, so the count is of those. */
  function putBytes(fp, str) {
    /*
     * A whole string to the console in ONE M.write: byte at a time, every byte became a one-character
     * string pushed onto M.stdout, and a program that writes 25 MB (the Benchmarks Game's fasta) spent
     * most of its run there. Only when writeByte would send every byte to M.write anyway; a character
     * above 0xFF is masked exactly as bytesOf masks it.
     */
    if (toConsole(fp)) {
      M.write(str.replace(/[^\x00-\xff]/g, (c) => String.fromCharCode(c.charCodeAt(0) & 0xff)));
      return str.length;
    }
    const bytes = bytesOf(str);
    for (const b of bytes) writeByte(fp, b);
    return bytes.length;
  }

  /** The bytes at `p` to the console as they are, up to their end when `n` is -1: their number and one, 0 when they go elsewhere. */
  function memoryOut(fp, p, n, line) {
    const out = M.write.bytes;
    if (!out || !toConsole(fp)) return 0;
    if (n < 0) n = M.rt.strlen(p);
    out(p, n, line);
    return n + 1;
  }

  /** writeByte's first case, decided once for a run of bytes: this stream's bytes all go to M.write. */
  function toConsole(fp) {
    const f = fp | 0;
    return !M.streamSinks?.get(f) && !redirected.has(f) && (f === STDOUT || f === STDERR || !fileOf(fp));
  }

  function writeByte(fp, b) {
    const f = fp | 0;
    /*
     * A SINK is a FILE* that is not a file: today that means the write end of a pipe to another
     * PRISM program (src/env/popen.js). It is checked first because a sink's token is deliberately
     * outside the file store, so `fileOf` would miss it and the bytes would go to stdout -- which is
     * precisely what Doom's sound commands did before this existed.
     */
    const sink = M.streamSinks?.get(f);
    if (sink) { sink(b); return; }
    const via = redirected.get(f);         // freopen sent this stream somewhere else
    if (via === undefined && (f === STDOUT || f === STDERR || !fileOf(fp))) {
      M.write(String.fromCharCode(b));
      return;
    }
    const h = fileOf(via ?? fp);
    if (!h) { M.write(String.fromCharCode(b)); return; }
    if (!h.write) { h.err = true; return; }        // see fwrite: an "r" stream is not writable
    beforeWrite(h);
    grow(h, h.pos + 1);
    h.bytes[h.pos++] = b;
    afterWrite(h, 1, b === 10);
  }

  /*
   * A descriptor layer over the same store, because Quake's Con_DebugLog opens a log file with
   * POSIX `open`/`write`/`close` while everything else in the program uses stdio. Sharing the store
   * is the point: a file written one way is readable the other way.
   */
  /*
   * getdelim/getline (POSIX 2008): the buffer is grown through realloc, so a caller may free it or
   * pass it back, and the size it reports is part of what a program can observe. glibc starts a
   * NULL buffer at 120 bytes and takes a line in the pieces its stdio buffer holds -- 4096-byte
   * blocks of the file, cut at the delimiter -- growing to fit each piece and its NUL, or to double
   * if that is more: a 301-byte line in a fresh buffer makes it 302, not 240 or 480. A stream with
   * no bytes in hand (standard input here) grows a byte at a time, by the same rule.
   * EOF before any byte is -1 with errno untouched.
   */
  function getdelim(linePP, nP, delim, fp) {
    if (!linePP || !nP || !fp) return (setErrno(22), -1);                         // EINVAL
    const dv = M.mod.dv;
    let buf = dv.getUint32(linePP, true), cap = dv.getUint32(nP, true);
    const grow = (want) => {
      const nb = M.rt.realloc(buf, want);
      if (!nb) return false;
      buf = nb; cap = want;
      dv.setUint32(linePP, buf, true); dv.setUint32(nP, cap, true);
      return true;
    };
    if ((!buf || cap === 0) && !grow(120)) return (setErrno(12), -1);
    const h = (fp | 0) === STDIN ? null : fileOf(fp);
    const d8 = delim & 0xff;
    let i = 0, piece = 0;                     // bytes left of the piece glibc would have in hand
    for (;;) {
      if (piece === 0 && h?.read && h.pos < h.bytes.length) {
        const blockEnd = Math.min(h.bytes.length, (Math.floor(h.pos / 4096) + 1) * 4096);
        const at = h.bytes.subarray(h.pos, blockEnd).indexOf(d8);
        piece = at >= 0 ? at + 1 : blockEnd - h.pos;
        const need = i + piece + 1;
        if (need > cap && !grow(Math.max(need, cap * 2))) return (setErrno(12), -1);
      }
      const c = readByte(fp);
      if (c < 0) break;
      if (piece > 0) piece--;
      else if (i + 2 > cap && !grow(Math.max(i + 2, cap * 2))) return (setErrno(12), -1);
      u8()[buf + i++] = c;
      if (c === d8) break;
    }
    if (i === 0) return -1;
    u8()[buf + i] = 0;
    return i;
  }

  /*
   * getaddrinfo on a host that resolves no NAMES: a numeric IPv4 address, or no node at all (the
   * wildcard with AI_PASSIVE, loopback without), answers as glibc does -- one entry per socket type
   * (stream/TCP, datagram/UDP, raw) unless hints name one -- and any other name is EAI_NONAME, as
   * gethostbyname finds nothing. IPv6 is not offered (AF_INET6 is EAI_FAMILY). Each entry is one
   * block: the addrinfo then its sockaddr_in, as glibc allocates them, so freeaddrinfo frees each.
   */
  const AI_PASSIVE = 1, AI_CANONNAME = 2, AI_NUMERICSERV = 0x400;
  const GAI_TEXT = {
    [-1]: 'Bad value for ai_flags', [-2]: 'Name or service not known',
    [-3]: 'Temporary failure in name resolution', [-4]: 'Non-recoverable failure in name resolution',
    [-5]: 'No address associated with hostname', [-6]: 'ai_family not supported',
    [-7]: 'ai_socktype not supported', [-8]: 'Servname not supported for ai_socktype',
    [-9]: 'Address family for hostname not supported', [-10]: 'Memory allocation failure',
    [-11]: 'System error',              // and -12, EAI_OVERFLOW, has no text of its own: 'Unknown error'
  };
  function getaddrinfo(node, service, hints, resP) {
    const dv = M.mod.dv;
    let flags = 0, family = 0, socktype = 0, protocol = 0;
    if (hints) {
      flags = dv.getInt32(hints, true); family = dv.getInt32(hints + 4, true);
      socktype = dv.getInt32(hints + 8, true); protocol = dv.getInt32(hints + 12, true);
    }
    if (flags & ~0x4ff) return -1;                                                // EAI_BADFLAGS
    if ((flags & AI_CANONNAME) && !node) return -1;
    if (!node && !service) return -2;                                             // EAI_NONAME
    if (family !== 0 && family !== 2) return -6;                                  // EAI_FAMILY
    // glibc's table: a raw socket ASKED FOR takes no service; asked for nothing, raw is still listed.
    if (socktype && ![1, 2, 3].includes(socktype)) return -7;                     // EAI_SOCKTYPE
    const types = [[1, 6], [2, 17], [3, 0]].filter(([t, p]) =>
      (!socktype || socktype === t) && (!protocol || protocol === p || t === 3) && !(service && socktype === 3));
    if (!types.length) return -8;                                                 // EAI_SERVICE
    let port = 0;
    if (service) {
      const s = M.mod.cstr(service);
      if (/^\d+$/.test(s)) port = (+s) & 0xffff;
      else if (flags & AI_NUMERICSERV) return -2;
      else return -8;                                                             // no services database
    }
    let addr;
    const name = node ? M.mod.cstr(node) : null;
    if (name === null) addr = flags & AI_PASSIVE ? [0, 0, 0, 0] : [127, 0, 0, 1];
    else {
      const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(!(flags & 4) && name === 'localhost' ? '127.0.0.1' : name);      // /etc/hosts' one line
      if (!m || m.slice(1).some((x) => +x > 255)) return -2;                      // a name: not resolved here
      addr = m.slice(1).map(Number);
    }
    let head = 0, prev = 0;
    for (const [t, p] of types) {
      const e = M.rt.malloc(32 + 16);
      if (!e) { if (head) freeaddrinfo(head); return -10; }
      M.u8.fill(0, e, e + 48);
      dv.setInt32(e, flags, true); dv.setInt32(e + 4, 2, true);
      dv.setInt32(e + 8, t, true); dv.setInt32(e + 12, p, true);
      dv.setUint32(e + 16, 16, true); dv.setUint32(e + 20, e + 32, true);
      dv.setUint16(e + 32, 2, true);
      M.u8[e + 34] = port >>> 8; M.u8[e + 35] = port & 0xff;
      M.u8.set(addr, e + 36);
      if (!head && (flags & AI_CANONNAME)) {
        const c = M.rt.malloc(name.length + 1);
        for (let k = 0; k < name.length; k++) M.u8[c + k] = name.charCodeAt(k);
        M.u8[c + name.length] = 0;
        dv.setUint32(e + 24, c, true);
      }
      if (prev) dv.setUint32(prev + 28, e, true); else head = e;
      prev = e;
    }
    dv.setUint32(resP, head, true);
    return 0;
  }
  function freeaddrinfo(p) {
    const dv = M.mod.dv;
    while (p) {
      const next = dv.getUint32(p + 28, true), canon = dv.getUint32(p + 24, true);
      if (canon) M.rt.free(canon);
      M.rt.free(p);
      p = next;
    }
  }
  api.getdelim = getdelim;
  api.getline = (linePP, nP, fp) => getdelim(linePP, nP, 10, fp);
  api.getaddrinfo = getaddrinfo;
  api.freeaddrinfo = freeaddrinfo;
  api.gai_strerror = (code) => staticString(GAI_TEXT[code | 0] ?? 'Unknown error');

  /*
   * The flags as POSIX means them, onto the fopen modes that do the same: the access mode is the low
   * two bits (O_RDWR reads too -- Python's tempfile opens O_RDWR|O_CREAT|O_EXCL, writes, seeks back
   * and reads); only O_TRUNC truncates, so O_WRONLY|O_CREAT keeps an existing file's bytes; O_EXCL
   * refuses a file that exists; and without O_CREAT a missing file is ENOENT.
   */
  const O_ACCMODE = 3, O_WRONLY = 1, O_CREAT = 0x40, O_EXCL = 0x80, O_TRUNC = 0x200, O_APPEND = 0x400;
  api.open = (namePtr, flags) => {
    const f = flags | 0, acc = f & O_ACCMODE;
    const exists = find(M.mod.cstr(namePtr)) !== null;
    if (exists && (f & O_CREAT) && (f & O_EXCL)) { setErrno(17); return -1; }       // EEXIST
    if (!exists && !(f & O_CREAT)) { setErrno(2); return -1; }                       // ENOENT
    let mode;
    if (acc === 0) {
      // created empty when asked to be, then opened for reading
      if (!exists) { const fp = api.fopen(namePtr, M.mod.intern([...enc.encode('wb'), 0])); if (!fp) return -1; api.fclose(fp); }
      mode = 'rb';
    } else if (f & O_APPEND) mode = 'a+b';
    else if ((f & O_TRUNC) || !exists) mode = 'w+b';
    else mode = 'r+b';
    const fp = api.fopen(namePtr, M.mod.intern([...enc.encode(mode), 0]));
    if (!fp) return -1;
    if (acc === O_WRONLY) fileOf(fp).read = false;   // the + above was for the mode, not for reading
    return fp;                                         // a descriptor IS a FILE* here; nothing else looks
  };
  // getche is getchar that echoes; getwd is getcwd without the size that made it safe.
  api.getche = () => { const c = readChar(); if (c >= 0) M.write(String.fromCharCode(c)); return c; };
  api.getwd = (buf) => api.getcwd(buf, 4096);

  api.close = (fd) => api.fclose(fd);
  // Descriptors 1 and 2 are stdout and stderr, under every model. On i386 they used to pass through
  // as the numbers 1 and 2, which name no stream, and fwrite dropped the bytes without a word: Tcl
  // writes its standard channels with write(2), and `puts` printed nothing.
  const stdFd = (fd) => ((fd | 0) === 1 ? STDOUT : (fd | 0) === 2 ? STDERR : fd);
  api.write = (fd, src, n) => { api.fwrite(src, 1, n, stdFd(fd)); return n | 0; };
  // fd 0 is stdin. It is a distinct number from the FILE* stdin above, and a program that mixes the
  // two -- soundsrv.c reads fd 0 while printing through stderr -- must find both working.
  api.read = (fd, dst, n) => {
    if ((fd | 0) === 0) {
      let i = 0;
      for (; i < (n | 0); i++) {
        const c = readChar();
        if (c < 0) break;
        M.u8[dst + i] = c & 0xff;
      }
      return i;
    }
    // A descriptor that is not open, or not open for reading, is EBADF -- not the 0 of end of file.
    const h = fileOf(fd);
    if (!h || !h.read) { setErrno(9); return -1; }
    return api.fread(dst, 1, n, fd);
  };

  /*
   * select(), for fd 0 only, and never blocking on it.
   *
   * A timeout with descriptors is ignored rather than honoured: in a program of one thread a wait
   * for input here would be a deadlock, not a wait, and every caller so far passes a ZERO timeout --
   * a poll, and a poll is answerable.
   *
   * With NO descriptors it is the classic portable sleep, and that is a sleep: CPython's time.sleep
   * is select(0, NULL, NULL, NULL, &tv). It goes through usleep, so it is whatever usleep is in this
   * program -- the clock moving on alone, or with the pthread environment a wait the scheduler gives
   * to other threads (a Python thread sleeping in a no-op loop starves the one it waits for).
   */
  /*
   * ...except on a PIPE (below), which another thread can make ready while this one waits: a set
   * holding one is waited on for real, to the timeout or for ever (NULL), in sleeps the scheduler
   * gives to the other threads -- QuickJS's event loop waits so on the pipe its os.Worker posts to.
   * The answer itself is POSIX's: a pipe's read end is ready with bytes in it or no writer left,
   * its write end with room in it or no reader left; a regular file is always ready; fd 0 when
   * stdinPending says so. A set with no pipe in it is answered at once, as before.
   */
  const selectNow = (n, rd, wr, ex) => {
    flatShapeOnly('select');
    const dv = M.mod.dv, words = Math.min((n + 31) >>> 5, 32);
    let count = 0, waitable = false;
    const scan = (set, ready) => {
      if (!set) return [];
      const out = [];
      for (let w = 0; w < words; w++) {
        const bits = dv.getUint32(set + w * 4, true);
        let o = 0;
        for (let b = 0; b < 32 && bits; b++) {
          const fd = w * 32 + b;
          if (!(bits & (1 << b)) || fd >= n) continue;
          if (fileOf(fd)?.pipe) waitable = true;
          if (ready(fd)) { o |= 1 << b; count++; }
        }
        out.push(o >>> 0);
      }
      return out;
    };
    const r = scan(rd, (fd) => {
      if (fd === 0) return !!stdinPending();
      const h = fileOf(fd);
      return h?.pipe ? h.end === 'r' && (h.pipe.len > 0 || h.pipe.writers === 0) : !!(h && h.read && !h.socket);
    });
    const w = scan(wr, (fd) => {
      if (fd === 1 || fd === 2) return true;
      const h = fileOf(fd);
      return h?.pipe ? h.end === 'w' && (h.pipe.len < PIPE_BUF_BYTES || h.pipe.readers === 0) : !!(h && h.write && !h.socket);
    });
    const e = scan(ex, () => false);
    return { count, waitable, write: () => {
      for (const [set, bits] of [[rd, r], [wr, w], [ex, e]]) if (set) bits.forEach((v, k) => dv.setUint32(set + k * 4, v, true));
    } };
  };
  // A zero-timeout select, for a thread's own waiting loop (threads.js): fills the sets only when
  // something is ready, so the caller can ask again with the same ones. -1 when nothing in the sets
  // could become ready by waiting (no pipe): the caller answers 0 at once.
  api.__prism_select_poll = (n, rd, wr, ex) => {
    const s = selectNow(n | 0, rd, wr, ex);
    if (s.count || !s.waitable) { s.write(); return s.count || -1; }
    return 0;
  };
  api.select = (n, rd, wr, ex, tv) => {
    const dv = M.mod.dv;
    const us = tv ? dv.getInt32(tv, true) * 1e6 + dv.getInt32(tv + 4, true) : Infinity;
    if (!rd && !wr && !ex) {
      if (tv && us > 0) M.rt.usleep(Math.min(us, 0xffffffff) >>> 0);
      return 0;
    }
    for (let waited = 0; ;) {
      const r = api.__prism_select_poll(n, rd, wr, ex);
      if (r !== 0) return Math.max(r, 0);
      if (waited >= us) { selectNow(n | 0, rd, wr, ex).write(); return 0; }
      const step = Math.min(PIPE_WAIT_US, us - waited);
      M.rt.usleep(step);
      waited += step;
    }
  };

  /*
   * pipe(): a byte channel between two descriptors of this process -- between its threads, since
   * there is no fork. Its two ends are descriptors below FD_SETSIZE, the lowest free from 3, so
   * FD_SET can name them (the i386 tokens of files are far above it). PIPE_BUF_BYTES is Linux's
   * capacity (pipe(7): 65536). A read of an empty pipe with a writer left WAITS, as does a write to
   * a full one with a reader left; O_NONBLOCK (fcntl F_SETFL) makes them EAGAIN instead. A read with
   * no writer left is end of file; a write with no reader left is EPIPE (SIGPIPE is not raised).
   *
   * Waiting is a sleep the scheduler gives to other threads (M.rt.usleep). A forwarded call cannot
   * sleep in the home thread, so a thread asks __prism_read_nb / __prism_write_nb, which answer
   * PIPE_WOULD_BLOCK instead, and does its sleeping itself (threads.js).
   */
  const PIPE_BUF_BYTES = 65536, PIPE_WAIT_US = 1000, PIPE_WOULD_BLOCK = -0x40000000;
  const smallFd = () => { if (small) return take(); let fd = 3; while (handles.has(fd)) fd++; return fd; };
  api.pipe = (fds) => {
    const p = { ring: new Uint8Array(PIPE_BUF_BYTES), head: 0, len: 0, readers: 1, writers: 1 };
    const end = (e) => ({ pipe: p, end: e, nonblock: false, read: e === 'r', write: e === 'w', key: null, bytes: new Uint8Array(0), pos: 0, eof: false });
    const r = smallFd(); handles.set(r, end('r'));
    const w = smallFd(); handles.set(w, end('w'));
    if (small) { M.mod.dv.setInt16(fds, r, true); M.mod.dv.setInt16(fds + 2, w, true); }
    else { M.mod.dv.setInt32(fds, r, true); M.mod.dv.setInt32(fds + 4, w, true); }
    return 0;
  };
  const pipeRead = (h, dst, n) => {
    const p = h.pipe;
    if (h.end !== 'r') { setErrno(9); return -1; }
    if ((n | 0) <= 0) return 0;
    if (!p.len) {
      if (!p.writers) return 0;
      if (h.nonblock) { setErrno(11); return -1; }
      return PIPE_WOULD_BLOCK;
    }
    const got = Math.min(n | 0, p.len), mem = u8();
    for (let i = 0; i < got; i++) mem[dst + i] = p.ring[(p.head + i) & (PIPE_BUF_BYTES - 1)];
    p.head = (p.head + got) & (PIPE_BUF_BYTES - 1); p.len -= got;
    return got;
  };
  // A write of at most PIPE_BUF_BYTES is atomic (all of it or, without room, none of it); a larger
  // one goes in pieces. Here a write takes what fits and the caller comes back for the rest.
  const pipeWrite = (h, src, n) => {
    const p = h.pipe;
    if (h.end !== 'w') { setErrno(9); return -1; }
    if (!p.readers) { setErrno(32); return -1; }
    if ((n | 0) <= 0) return 0;
    const room = PIPE_BUF_BYTES - p.len;
    if (!room || ((n | 0) <= PIPE_BUF_BYTES && room < (n | 0))) {
      if (h.nonblock) { setErrno(11); return -1; }
      return PIPE_WOULD_BLOCK;
    }
    const put = Math.min(n | 0, room), mem = u8();
    for (let i = 0; i < put; i++) p.ring[(p.head + p.len + i) & (PIPE_BUF_BYTES - 1)] = mem[src + i];
    p.len += put;
    return put;
  };
  const blockingly = (op) => (h, buf, n) => {
    for (;;) {
      const r = op(h, buf, n);
      if (r !== PIPE_WOULD_BLOCK) return r;
      M.rt.usleep(PIPE_WAIT_US);
    }
  };
  const readAll = blockingly(pipeRead), writeSome = blockingly(pipeWrite);
  const writeAll = (h, src, n) => {
    let done = 0;
    while (done < (n | 0)) {
      const r = writeSome(h, src + done, (n | 0) - done);
      if (r < 0) return done || r;
      done += r;
    }
    return done;
  };

  /*
   * The POSIX layer, taken from SQLite's own syscall table rather than from imagination — its unix
   * VFS lists every call it makes so it can swap them out under test, which makes it the best
   * possible specification of what a host must provide. Doom's i_system.c wants a subset of the same.
   *
   * Everything rides on the one store, so a file written through stdio is visible through a
   * descriptor and back.
   */
  const O_CREAT_F = 0x40, O_TRUNC_F = 0x200, O_APPEND_F = 0x400, O_WRONLY_F = 1, O_RDWR_F = 2;

  // struct stat, as declared in PRISM's own sys/stat.h: thirteen 4-byte fields, 52 bytes. These
  // offsets and that header are one thing in two places; changing either without the other is a
  // silent bug -- and was one: the size said 56 from the start, so every stat() wrote four bytes past
  // the caller's struct. Chromium B.S.U.'s TextFTGL::findFont has its struct at the top of its frame,
  // and those four bytes were where its caller kept `this`.
  const ST_MODE = 8, ST_SIZE = 28, ST_BLKSIZE = 32, ST_BLOCKS = 36, ST_SIZE_BYTES = 64;   // then st_atim, st_mtim, st_ctim: timespecs, left zero
  const S_IFREG = 0o100000, S_IFDIR = 0o040000;

  /*
   * A DIRECTORY, in a store that has none: the store is one flat table of files keyed by path, so a
   * directory exists exactly when some file's path runs through it. SDLPoP asks stat() whether
   * data/KID is a folder before reading the sprites inside it.
   */
  const isDirectory = (name) => isDirKey(norm(name));
  // The same question for a path already normalised (a store key), which must not meet norm() again.
  const isDirKey = (key) => {
    const prefix = key.replace(/\/+$/, '');
    if (!prefix || prefix === '.') return store.size > 0;
    if (directories.has(prefix)) return true;
    for (const k of store.keys()) if (k.startsWith(`${prefix}/`)) return true;
    return false;
  };

  function fillStat(st, bytes, directory = false) {
    flatShapeOnly('struct stat');
    M.u8.fill(0, st, st + ST_SIZE_BYTES);
    const dv = M.mod.dv;
    if (directory) { dv.setUint32(st + ST_MODE, S_IFDIR | 0o755, true); dv.setInt32(st + ST_BLKSIZE, 4096, true); return 0; }
    dv.setUint32(st + ST_MODE, S_IFREG | 0o644, true);
    dv.setInt32(st + ST_SIZE, bytes ? bytes.length : 0, true);
    dv.setInt32(st + ST_BLKSIZE, 4096, true);
    dv.setInt32(st + ST_BLOCKS, bytes ? Math.ceil(bytes.length / 512) : 0, true);
    return 0;
  }

  Object.assign(api, {
    /*
     * access() answers for THIS path, so it takes no basename guess. A program probing candidates uses
     * the answer to choose: ET's Sys_LoadDll asks fs_homepath before fs_basepath, and a guess that
     * found ~/.etwolf/etmain/ui.mp.i386.so in etmain/ made it delete that file as an outdated copy.
     */
    access: (namePtr) => {
      const name = M.mod.cstr(namePtr);
      // ENOENT on a miss, as stat below: callers tell "absent" from "unreadable" by errno.
      return find(name, { guess: false }) === null && !isDirectory(name) ? (setErrno(2), -1) : 0;
    },
    getcwd: (buf, size) => {
      const bytes = enc.encode(`/${cwd}`);
      if ((size | 0) < bytes.length + 1) return 0;
      M.u8.set(bytes, buf);
      M.u8[buf + bytes.length] = 0;
      return buf;
    },
    stat: (namePtr, st) => {
      const name = M.mod.cstr(namePtr);
      // This path as a file, then as a directory, and only then the basename guess.
      const exact = find(name, { guess: false });
      if (exact !== null) return fillStat(st, store.get(exact));
      if (isDirectory(name)) return fillStat(st, null, true);
      const k = find(name);
      /*
       * ENOENT, not whatever errno held: Tux Racer's file_exists() takes any other errno for a real
       * failure, and reported its first-run "no ~/.tuxracer/options yet" as "couldn't stat".
       */
      return k === null ? (setErrno(2), -1) : fillStat(st, store.get(k));
    },
    lstat: (namePtr, st) => api.stat(namePtr, st),
    fstat: (fd, st) => { const h = fileOf(fd); return h ? fillStat(st, h.bytes) : -1; },
    /*
     * A FILE * already IS its descriptor here -- the handle table is keyed by the same number -- so
     * fileno is the identity for anything open and -1 for anything else. Quake's SUN build needs it
     * to try mmap on its pak files; that mapping is refused, and sys_sun.c's own Sys_FileRead falls
     * back to fread when the map is null, which is the program handling its own answer.
     */
    fileno: (fp) => (fileOf(fp) ? (fp | 0) : -1),

    /*
     * mkstemp, and it is simple here for a reason worth stating rather than relying on: `fileno` is
     * the IDENTITY above, so a descriptor and a FILE* are the same number in this runtime. Opening
     * the file and handing back the stream therefore satisfies both the `int` mkstemp promises and
     * the fdopen that follows it.
     *
     * The template's trailing XXXXXX is replaced in the guest's own buffer, because the caller owns
     * that string and reads the name back -- Jump 'n Bump's SDL 2 port strdups "/tmp/jumpnbump.mod.
     * XXXXXX", writes its music there and then hands the PATH to the mixer. POSIX requires exactly
     * six X's at the end and nothing else; anything else is EINVAL, which is -1 here.
     */
    mkstemp: (tmplPtr) => {
      if (!tmplPtr) return -1;
      const name = M.cstr(tmplPtr);
      if (!/XXXXXX$/.test(name)) return -1;
      const suffix = (mkstempCounter++).toString(36).padStart(6, '0').slice(-6);
      for (let i = 0; i < 6; i++) M.u8[tmplPtr + name.length - 6 + i] = suffix.charCodeAt(i);
      // Reuse fopen rather than a second way of making a file, so a temporary behaves in every
      // other respect exactly like any other. Read AND write: POSIX opens it O_RDWR, and Python's
      // tempfile.TemporaryFile writes, seeks back and reads.
      return api.fopen(tmplPtr, M.mod.intern([0x77, 0x2b, 0x62, 0]));   // "w+b"
    },

    /*
     * fdopen has nothing to convert, for the same reason: the descriptor IS the stream here. It
     * still checks, so a bad descriptor comes back as NULL rather than as a handle that fails later
     * somewhere less obvious.
     */
    fdopen: (fd) => (fileOf(fd) ? (fd | 0) : 0),

    truncate: (namePtr, len) => {
      const h = api.fopen(namePtr, M.mod.intern([0x72, 0x2b, 0x62, 0]));   // "r+b"
      if (!h) return -1;
      const r = api.ftruncate(h, len);
      api.fclose(h);
      return r;
    },
    ftruncate: (fd, len) => {
      const h = fileOf(fd);
      if (!h) return -1;
      const n = Math.max(0, len | 0);
      const out = new Uint8Array(n);
      out.set(h.bytes.subarray(0, Math.min(n, h.bytes.length)));
      h.bytes = out;
      store.set(h.key, out);
      if (h.pos > n) h.pos = n;
      return 0;
    },

    /*
     * Locking is a no-op and says so. There is exactly one process inside the guest, so every lock
     * succeeds — which is the truth here, not a shortcut: SQLite's locking exists to keep processes
     * apart, and there are none to keep apart.
     */
    /*
     * ...and F_GETFL (3) says how a descriptor was opened: STLport's filebuf asks it of fd 1 before it
     * will write cout there (sync_with_stdio(false)); 0 -- O_RDONLY -- left cout writing nothing.
     */
    fcntl: (fd, cmd) => {
      if ((cmd | 0) !== 3) return 0;
      fd |= 0;
      if (fd === 0) return 0;
      if (fd === 1 || fd === 2) return 1;
      const h = fileOf(fd);
      if (!h) { setErrno(9); return -1; }
      return h.read && h.write ? 2 : h.write ? 1 : 0;
    },
    fchmod: () => 0,
    fchown: () => 0,
    fallocate: () => 0,
    mkdir: (p) => { directories.add(norm(M.mod.cstr(p))); return 0; },
    // Watcom and MSVC spell it with the underscore, and OpenDUNE's File_MakeDirectory calls that
    // name under __WATCOMC__. Both succeed: directories here are derived from paths, so there is
    // nothing to create and nothing that can fail.
    _mkdir: (p) => { directories.add(norm(M.mod.cstr(p))); return 0; },
    _rmdir: () => 0,
    rmdir: () => 0,
    /*
     * Into a directory the store has, which then resolves relative names. A directory it does not
     * have keeps the earlier answer -- success, nothing changed -- because programs here chdir to
     * install paths of their own machine (a DOS game to the C:\ it was installed in) and carry on;
     * refusing would be truer and would stop them.
     */
    chdir: (pathPtr) => {
      const key = norm(M.mod.cstr(pathPtr)).replace(/\/+$/, '');
      if (!key || isDirKey(key)) cwd = key;
      return 0;
    },
    readlink: () => -1,
    /*
     * The interfaces of a machine with no network: loopback alone, `lo` at 127.0.0.1/8, which is what
     * a Linux box answers with every cable out. Doom 3's posix_net.cpp lists them at startup with
     * SIOCGIFCONF, SIOCGIFADDR and SIOCGIFNETMASK and stops the game if the first fails; a socket's
     * FIONBIO is granted. Everything else is refused as before.
     */
    ioctl: (fd, req, rest) => {
      if (!handles.get(fd | 0)?.socket) return (setErrno(25), -1);                 // ENOTTY
      // variadic: the tail arrives as an array (or a va reader, through a pointer), as dsp.js reads it
      const arg = Array.isArray(rest) ? (rest[0] | 0) : typeof rest === 'object' && rest ? rest.ptr() : (rest | 0);
      const dv = M.mod.dv, IFREQ = 32;
      const loopback = (at, ip) => {                                               // a sockaddr_in at ifr_addr
        M.u8.fill(0, at + 16, at + 32);
        dv.setUint16(at + 16, 2, true);                                            // AF_INET
        dv.setUint32(at + 20, ip, false);
      };
      switch (req >>> 0) {
        case 0x5421: return 0;                                                     // FIONBIO
        case 0x8912: {                                                             // SIOCGIFCONF
          const len = dv.getInt32(arg, true), buf = dv.getUint32(arg + 4, true);
          if (len < IFREQ) { dv.setInt32(arg, 0, true); return 0; }
          M.u8.fill(0, buf, buf + IFREQ);
          M.u8.set([0x6c, 0x6f], buf);                                             // "lo"
          loopback(buf, 0x7f000001);
          dv.setInt32(arg, IFREQ, true);
          return 0;
        }
        case 0x8915: case 0x891b: {                                                // SIOCGIFADDR, SIOCGIFNETMASK
          if (M.mod.cstr(arg) !== 'lo') return (setErrno(19), -1);                 // ENODEV
          loopback(arg, (req >>> 0) === 0x8915 ? 0x7f000001 : 0xff000000);
          return 0;
        }
      }
      return (setErrno(22), -1);                                                   // EINVAL
    },
    /*
     * SysV shared memory and UDP both FAIL, and say so through their ordinary error returns. Doom
     * falls back to a plain XImage when shmget fails, and single-player never opens a socket. A
     * refusal a program already knows how to handle beats a fake that works differently.
     */
    shmget: () => -1,
    shmat: () => -1,
    shmdt: () => -1,
    shmctl: () => -1,
    /*
     * An INTERNET socket can be made, on that loopback-only machine, so its interfaces can be asked
     * about (ioctl above); binding one fails with EADDRNOTAVAIL, which is the same refusal the
     * programs here already took from socket() itself. Other families are still refused.
     */
    socket: (domain) => {
      if ((domain | 0) !== 2) return (setErrno(97), -1);                          // EAFNOSUPPORT
      const h = take();
      handles.set(h, { socket: true, key: null, bytes: new Uint8Array(0), pos: 0, read: false, write: false, eof: true });
      return h;
    },
    bind: () => (setErrno(99), -1),                                                // EADDRNOTAVAIL
    sendto: () => -1,
    recvfrom: () => -1,
    sendmsg: () => -1,
    recvmsg: () => -1,
    setsockopt: () => 0,
    // Nothing was ever connected, so there is nothing to shut down: a socket says so (ENOTCONN), anything else is not one (ENOTSOCK).
    shutdown: (fd) => (setErrno(handles.get(fd)?.socket ? 107 : 88), -1),
    gethostbyname: (namePtr) => {
      const name = M.mod.cstr(namePtr), a = name === 'localhost' ? 0x0100007f : inetAton(name);
      if (a === null) { M.mod.dv.setInt32(api.__h_errno_location(), 1, true); return 0; }        // HOST_NOT_FOUND
      return hostent(name, a);
    },
    gethostbyaddr: (addr, len, type) => {
      if ((type | 0) === 2 && (len | 0) === 4 && M.u8[addr] === 127 && M.mod.dv.getUint32(addr, true) === 0x0100007f) return hostent('localhost', 0x0100007f);
      M.mod.dv.setInt32(api.__h_errno_location(), 1, true);
      return 0;
    },
    /** Names when there is one to give (localhost), numbers otherwise, as glibc with no resolver and no services file. */
    getnameinfo: (sa, salen, host, hostlen, serv, servlen, flags) => {
      if (M.mod.dv.getUint16(sa, true) !== 2 || (salen >>> 0) < 16) return -6;                  // EAI_FAMILY
      const put = (s, to, room) => { if (s.length + 1 > (room >>> 0)) return false; for (let i = 0; i < s.length; i++) M.u8[to + i] = s.charCodeAt(i); M.u8[to + s.length] = 0; return true; };
      const ip = [...M.u8.subarray(sa + 4, sa + 8)].join('.'), port = (M.u8[sa + 2] << 8) | M.u8[sa + 3];
      if (!(host && hostlen) && !(serv && servlen)) return -2;                                  // EAI_NONAME
      const name = !(flags & 1) && ip === '127.0.0.1' ? 'localhost' : null;
      if (host && hostlen) { if (name === null && (flags & 8)) return -2; if (!put(name ?? ip, host, hostlen)) return -12; }
      return serv && servlen && !put(String(port), serv, servlen) ? -12 : 0;                    // EAI_OVERFLOW
    },
    __h_errno_location: () => (hErrnoAt ||= (() => { const p = M.rt.malloc(4); M.mod.dv.setInt32(p, 0, true); return p; })()),
    // The reentrant lookups find nothing either: no result, HOST_NOT_FOUND.
    gethostbyname_r: (_n, _r, _b, _l, result, herr) => { if (result) M.mod.dv.setUint32(result, 0, true); if (herr) M.mod.dv.setInt32(herr, 1, true); return 0; },
    gethostbyaddr_r: (_a, _len, _t, _r, _b, _l, result, herr) => { if (result) M.mod.dv.setUint32(result, 0, true); if (herr) M.mod.dv.setInt32(herr, 1, true); return 0; },
    poll: () => -1,
    htons: (v) => ((v & 0xff) << 8 | (v >>> 8) & 0xff) & 0xffff,
    ntohs: (v) => ((v & 0xff) << 8 | (v >>> 8) & 0xff) & 0xffff,
    htonl: (v) => (((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | ((v >>> 24) & 0xff)) | 0,
    ntohl: (v) => (((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | ((v >>> 24) & 0xff)) | 0,
    inet_addr: (s) => { const v = inetAton(M.mod.cstr(s)); return v === null ? 0xffffffff : v; },
    inet_aton: (s, addr) => {
      const v = inetAton(M.mod.cstr(s));
      if (v === null) return 0;
      if (addr) M.mod.dv.setUint32(addr, v, true);
      return 1;
    },
    // glibc's: one static buffer, overwritten by the next call. The struct in_addr comes by address,
    // as PRISM passes every aggregate.
    inet_ntoa: (inp) => {
      const v = M.mod.dv.getUint32(inp, true);
      ntoaBuf ??= M.rt.malloc(16);
      const b = Uint8Array.from(`${v & 255}.${(v >>> 8) & 255}.${(v >>> 16) & 255}.${v >>> 24}\0`, (c) => c.charCodeAt(0));
      M.u8.set(b, ntoaBuf);
      return ntoaBuf;
    },
    signal: () => 0,
    raise: () => 0,
    setitimer: () => 0,
    getitimer: () => 0,
    getpagesize: () => 4096,
    isatty: () => 0,
    getpid: () => 1,
    mprotect: () => 0,

    /*
     * /etc/mtab, which Quake II walks looking for a mounted CD-ROM. There are no mounts here, so the
     * table opens as empty and the search finds nothing -- the same outcome as a machine with no CD
     * in the drive, which the program already handles.
     */
    /*
     * A temporary file is a unique name opened "w+" and removed when it is closed (C99 7.19.4.3).
     * This answered NULL, as something "this host genuinely cannot provide" -- which stopped being
     * true once tmpnam's names could be opened at all; files.lua:772 asserts io.tmpfile() is a file.
     */
    tmpfile: () => {
      const fp = openNamed(`/tmp/prism${String(++tmpSeq).padStart(6, '0')}`, 'w+b');
      if (fp) fileOf(fp).temporary = true;
      return fp;
    },
    /*
     * A NAME, not NULL. C says tmpnam returns null only when it cannot make a unique name, and a
     * caller is entitled to use the result immediately -- gcc's gcc_tmpnam.h reads ret[0] on the
     * next line, so NULL was a crash rather than a graceful refusal. The file system these names
     * land in is the in-memory one above, which is exactly what a temporary file is for.
     */
    tmpnam: (buf) => {
      const name = `/tmp/prism${String(++tmpSeq).padStart(6, '0')}`;
      const bytes = [...name].map(c => c.charCodeAt(0));
      if (buf) {
        for (let i = 0; i < bytes.length; i++) u8()[buf + i] = bytes[i];
        u8()[buf + bytes.length] = 0;
        return buf;
      }
      return M.mod.intern([...bytes, 0]);
    },
    tmpnam_r: (buf) => (buf ? api.tmpnam(buf) : 0),
    system: () => -1,          // no shell; -1 is "the command could not be executed"

    setmntent: () => 0,
    getmntent: () => 0,
    endmntent: () => 0,
    msync: () => 0,
    chmod: () => 0,
    umask: () => 0,
    /*
     * On the deterministic clock neither waits; each counts the time it stands for, which only the
     * time-stamp counter sees (runtime.js __prism_rdtsc). On the page's real clock they WAIT
     * (M.realSleep, web/worker.js): Abuse's frame limiter is a usleep, and returning at once ran
     * its 15-frame game as fast as the host could go.
     */
    usleep: (us) => { if (M.realSleep) { M.realSleep(us >>> 0); return 0; } M.sleptMicros = (M.sleptMicros ?? 0) + (us >>> 0); return 0; },
    sleep: (s) => { if (M.realSleep) { M.realSleep((s >>> 0) * 1e6); return 0; } M.sleptMicros = (M.sleptMicros ?? 0) + (s >>> 0) * 1e6; return 0; },

    pread: (fd, dst, n, off) => {
      const h = fileOf(fd);
      if (!h) return -1;
      const start = Math.max(0, off | 0);
      const got = Math.max(0, Math.min(n | 0, h.bytes.length - start));
      M.u8.set(h.bytes.subarray(start, start + got), dst);
      return got;
    },
    pwrite: (fd, src, n, off) => {
      const h = fileOf(fd);
      if (!h) return -1;
      const start = Math.max(0, off | 0);
      grow(h, start + (n | 0));
      h.bytes.set(M.u8.slice(src, src + (n | 0)), start);
      return n | 0;
    },

    /*
     * mmap FAILS, deliberately. SQLite treats memory-mapped I/O as an optimisation and falls back to
     * read/write when the mapping is refused — which is a supported configuration, and far safer than
     * pretending a mapping is coherent with writes that go through a different path.
     */
    lseek: (fd, off, whence) => {
      const h = fileOf(fd);
      // Why it failed is part of the answer: the three standard streams exist and cannot seek (ESPIPE),
      // anything else unknown is not a descriptor (EBADF). Tcl tells them apart to decide whether
      // stdout is there at all -- with errno left stale it concluded there was none, and `puts` was mute.
      if (!h) { setErrno(fd >= 0 && fd <= 2 ? 29 : 9); return -1; }
      if (whence !== SEEK_CUR && whence !== SEEK_END && whence !== 0) { setErrno(22); return -1; }
      const base = whence === SEEK_CUR ? h.pos : whence === SEEK_END ? h.bytes.length : 0;
      const p = base + (off | 0);
      if (p < 0) { setErrno(22); return -1; }
      h.pos = p; h.eof = false;
      return p;
    },
    // io.h's filelength (DOS compilers): the size of an open descriptor's file, or -1 and EBADF.
    filelength: (fd) => { const h = fileOf(fd); if (!h) { setErrno(9); return -1; } return h.bytes.length; },
    fsync: () => 0,
    fdatasync: () => 0,
    // Answered by name: the page, one processor, and EINVAL for a name this host has no answer to.
    // glibc's answers; _SC_GETPW_R_SIZE_MAX (70) is its NSS buffer, 1024
    sysconf: (name) => (name === 30 ? 4096 : name === 2 ? 100 : name === 83 || name === 84 ? 1 : name === 85 || name === 86 ? Math.floor(M.u8.length / 4096) : name === 70 ? 1024 : (setErrno(22), -1)),
    // No terminal: isatty() says 0, and these fail the way they do on a descriptor that is not one.
    tcgetattr: () => (setErrno(25), -1),
    tcsetattr: () => (setErrno(25), -1),
    /*
     * ONE USER, the one the environment already names: $USER with $HOME as its home, uid and gid
     * 1000 as getuid says. "No user database" answered NULL, and a program that finds its home this way
     * rather than through $HOME -- Tux Racer's game_config.c, for ~/.tuxracer -- printed
     * "getpwuid: No such file or directory" and went without its configuration.
     * struct passwd is glibc's i386 layout, 7 fields of 4 bytes (see pwd.h in headers.js).
     */
    getpwuid: (uid) => ((uid | 0) === (ids().uid | 0) ? passwd() : 0),
    // The one user's name, the passwd entry's pw_name ($USER): Abuse's username.c keys its saves on it.
    getlogin: () => M.mod.dv.getUint32(passwd(), true),
    getpwnam: (namePtr) => (namePtr && M.mod.cstr(namePtr) === environment.USER ? passwd() : 0),
    // ctime is asctime of localtime (C 7.23.3.2).
    ctime: (tp) => M.rt.asctime(api.localtime(tp)),
    /*
     * A small environment. Not every program handles a NULL from getenv: Doom calls
     * `I_Error("Please set $HOME to your home directory")` and stops. HOME is the one variable a
     * UNIX program of this era assumes exists.
     */
    getenv: (namePtr) => {
      const name = M.mod.cstr(namePtr);
      const v = Object.prototype.hasOwnProperty.call(environment, name) ? environment[name] : null;
      if (v === null) return 0;
      if (!interned.has(name)) {
        interned.set(name, M.mod.intern([...enc.encode(v), 0]));
      }
      return interned.get(name);
    },
    // POSIX: a name already set is left alone unless `overwrite` is non-zero.
    setenv: (namePtr, valPtr, overwrite) => {
      const name = M.mod.cstr(namePtr);
      if (Object.prototype.hasOwnProperty.call(environment, name) && !overwrite) return 0;
      environment[name] = M.mod.cstr(valPtr); interned.delete(name); return 0;
    },
    clearenv: () => { for (const k of Object.keys(environment)) delete environment[k]; interned.clear(); return 0; },
    unsetenv: (namePtr) => { const name = M.mod.cstr(namePtr); delete environment[name]; interned.delete(name); return 0; },
    /*
     * putenv takes ONE string, "NAME=value", and the POSIX version keeps the caller's storage rather
     * than copying it. Nothing here depends on that aliasing -- Quake II calls it once, on a buffer
     * it never touches again -- so this copies, and says so instead of implying otherwise.
     */
    putenv: (strPtr) => {
      const kv = M.mod.cstr(strPtr);
      const eq = kv.indexOf('=');
      if (eq < 0) { delete environment[kv]; interned.delete(kv); return 0; }
      const name = kv.slice(0, eq);
      environment[name] = kv.slice(eq + 1);
      interned.delete(name);
      return 0;
    },
    /*
     * A real calendar, filled into ONE static struct tm -- which is what localtime returns and why a
     * caller must copy before calling again.
     *
     * It used to return NULL, on the grounds that a caller must handle it and SQLite does. Then
     * OpenTyrian's xmas_time() wrote `localtime(&now)->tm_mon == 11` and dereferenced it, which is
     * ordinary C: localtime only returns NULL when the time cannot be represented. Local time is UTC
     * plus M.utcOffset, the runtime's (0 unless the host gives one: the page gives the browser's
     * time zone, so a game's clock reads what the visitor's does; Node's gates stay on UTC).
     */
    localtime: (tp) => {
      const secs = tp ? M.mod.dv.getInt32(tp, true) : Math.floor(M.rt.time(0));
      const z = M.zoneAt(secs);
      return tmOf(secs + z.off, z.dst, z.off, z.name);
    },
    gmtime: (tp) => tmOf(tp ? M.mod.dv.getInt32(tp, true) : Math.floor(M.rt.time(0)), 0),
    // The caller's struct tm instead of the shared one.
    localtime_r: (tp, res) => { const t = api.localtime(tp); if (!t) return 0; M.u8.copyWithin(res, t, t + TM_BYTES); return res; },
    gmtime_r: (tp, res) => { const t = api.gmtime(tp); if (!t) return 0; M.u8.copyWithin(res, t, t + TM_BYTES); return res; },
    tzset: () => {},
    // The path made absolute and tidy, when it names something that exists (there are no links to follow).
    realpath: (pathPtr, out) => {
      const hit = find(M.mod.cstr(pathPtr), { guess: false });
      if (hit === null) { setErrno(2); return 0; }
      const text = `/${hit}`;
      const at = out || M.rt.malloc(text.length + 1);
      for (let k = 0; k <= text.length; k++) M.u8[at + k] = k < text.length ? text.charCodeAt(k) : 0;
      return at;
    },
    mknod: () => (setErrno(38), -1), mkfifo: () => (setErrno(38), -1), endgrent: () => { groupRead = false; }, setgrent: () => { groupRead = false; }, getgrent: () => { if (groupRead) return 0; groupRead = true; return api.getgrgid(ids().gid); },
    recv: () => (setErrno(88), -1), send: () => (setErrno(88), -1), accept: () => (setErrno(88), -1),
    /*
     * What a page has no kernel for. Each fails the way the call fails where the facility is absent,
     * so that a program which checks its result -- Tcl's pipe and exec code, its socket options --
     * takes its own error path: ENOSYS for processes and links, ECHILD for a wait with no children.
     */
    fork: () => (setErrno(38), -1), execvp: () => (setErrno(38), -1), execv: () => (setErrno(38), -1),
    execve: () => (setErrno(38), -1),
    // The one process is this one (getpid answers 1): a signal to it is raise's, to any other ESRCH.
    kill: (pid, sig) => ((pid | 0) === 1 || (pid | 0) === 0 ? api.raise(sig) : (setErrno(3), -1)),
    execl: () => (setErrno(38), -1), execlp: () => (setErrno(38), -1),
    dup: () => (setErrno(38), -1), dup2: () => (setErrno(38), -1),
    symlink: () => (setErrno(38), -1), link: () => (setErrno(38), -1), chown: () => 0,
    wait: () => (setErrno(10), -1), waitpid: () => (setErrno(10), -1),
    utime: (path) => (find(M.mod.cstr(path)) === null ? (setErrno(2), -1) : 0),
    uname: (u) => {
      ['PRISM', 'prism', '1.0', '1', 'i386', ''].forEach((s, i) => { for (let k = 0; k <= s.length; k++) M.u8[u + i * 65 + k] = k < s.length ? s.charCodeAt(k) : 0; });
      return 0;
    },
    getgrnam: () => 0, getgrgid: () => 0, getpwent: () => 0, setpwent: () => {}, endpwent: () => {},
    getsockopt: () => (setErrno(88), -1), getpeername: () => (setErrno(88), -1), getsockname: () => (setErrno(88), -1),
    listen: () => (setErrno(88), -1), connect: () => (setErrno(88), -1),
    getservbyname: () => 0,
    cfgetispeed: () => 0, cfgetospeed: () => 0, cfsetispeed: () => 0, cfsetospeed: () => 0,
    tcflush: () => (setErrno(25), -1), tcdrain: () => (setErrno(25), -1),

    /*
     * User and group ids. There is one user here and it owns everything, so 0 is not a stand-in for
     * root -- it is the only id that exists. Quake II calls setreuid/setegid before dlopening its
     * game library, which on a real system drops the privileges of a setuid binary; there are none
     * to drop.
     */
    /*
     * sigaction. Nothing here raises a signal (src/env/signals.js does, in a process), so a handler is REMEMBERED and never called -- and
     * remembering it is what the caller checks: rw_x11.c fetches the current action, edits it and
     * installs it back, so a fetch that returned garbage would install garbage.
     */
    sigaction: (sig, act, old) => {
      const SIZE = 4 + 128 + 4 + 4;
      if (old) {
        const prev = signals.get(sig | 0);
        if (prev) M.u8.set(prev, old); else M.u8.fill(0, old, old + SIZE);
      }
      if (act) signals.set(sig | 0, M.u8.slice(act, act + SIZE));
      return 0;
    },
    sigemptyset: (set) => { M.u8.fill(0, set, set + 128); return 0; },
    sigfillset: (set) => { M.u8.fill(0xff, set, set + 128); return 0; },
    sigaddset: (set, sig) => { if (sig < 1 || sig > 64) { setErrno(22); return -1; } M.u8[set + ((sig - 1) >> 3)] |= 1 << ((sig - 1) & 7); return 0; },
    sigdelset: (set, sig) => { if (sig < 1 || sig > 64) { setErrno(22); return -1; } M.u8[set + ((sig - 1) >> 3)] &= ~(1 << ((sig - 1) & 7)); return 0; },
    sigpending: (set) => { M.u8.fill(0, set, set + 128); return 0; },
    sigsuspend: () => { setErrno(38 /* ENOSYS, as pause */); return -1; },
    // An alarm is accepted and never rings: nothing is delivered asynchronously. No earlier one is pending.
    alarm: () => 0,
    flock: () => 0,
    ftime: (tp) => {
      const tv = M.rt.malloc(8);
      M.rt.gettimeofday(tv, 0);
      const d = M.mod.dv, sec = d.getInt32(tv, true), usec = d.getInt32(tv + 4, true);
      M.rt.free(tv);
      d.setInt32(tp, sec, true); d.setUint16(tp + 4, Math.floor(usec / 1000), true); d.setInt16(tp + 6, 0, true); d.setInt16(tp + 8, 0, true);
      return 0;
    },
    pause: () => { setErrno(38 /* ENOSYS */); return -1; },
    // One thread: a stream's lock keeps nobody out, and the unlocked forms are the plain ones.
    flockfile: () => {}, funlockfile: () => {}, ftrylockfile: () => 0,
    getc_unlocked: (fp) => api.getc(fp),
    putc_unlocked: (c, fp) => api.putc(c, fp),
    // tmpnam's names, in the directory asked for (or /tmp) with the prefix asked for; malloc'd, as tempnam's are
    tempnam: (dir, pfx) => {
      const name = `${dir ? M.mod.cstr(dir) : '/tmp'}/${pfx ? M.mod.cstr(pfx).slice(0, 5) : ''}${(tempnamCount++).toString(36)}`;
      const p = M.rt.malloc(name.length + 1);
      for (let i = 0; i < name.length; i++) M.u8[p + i] = name.charCodeAt(i) & 0xff;
      M.u8[p + name.length] = 0;
      return p;
    },
    // the one process, pid 1 (see <unistd.h>): parent 0, its own group and session, root in group 0
    getppid: () => 0, getpgrp: () => 1, getpgid: (pid) => ((pid | 0) === 0 || (pid | 0) === 1 ? 1 : (setErrno(3), -1)),
    getsid: (pid) => ((pid | 0) === 0 || (pid | 0) === 1 ? 1 : (setErrno(3), -1)),
    /*
     * GNU gettext as glibc answers it in the only locale here, "C": every message is its own msgid
     * (glibc never opens a catalogue for C), and the domain calls keep and return what they were given.
     */
    gettext: (id) => id, dgettext: (_d, id) => id, dcgettext: (_d, id) => id,
    ngettext: (one, many, n) => ((n >>> 0) === 1 ? one : many), dngettext: (_d, one, many, n) => ((n >>> 0) === 1 ? one : many),
    dcngettext: (_d, one, many, n) => ((n >>> 0) === 1 ? one : many),
    textdomain: (dom) => {
      if (dom && M.u8[dom]) intl.domain = M.cstr(dom);
      return intl.str(intl.domain);
    },
    bindtextdomain: (dom, dir) => {
      const d = M.cstr(dom);
      if (dir) intl.dirs.set(d, M.cstr(dir));
      return intl.str(intl.dirs.get(d) ?? '/usr/share/locale');
    },
    bind_textdomain_codeset: (dom, cs) => {
      const d = M.cstr(dom);
      if (cs) intl.codesets.set(d, M.cstr(cs));
      return intl.codesets.has(d) ? intl.str(intl.codesets.get(d)) : 0;
    },
    // Port I/O (sys/io.h): granted to root, and no card answers on the bus.
    ioperm: () => 0, iopl: () => 0,
    inb: () => 0xff, inw: () => 0xffff, inl: () => 0xffffffff,
    outb: () => {}, outw: () => {}, outl: () => {},
    setpgid: () => 0, setpgrp: () => 0, setsid: () => (setErrno(1 /* EPERM: already a group leader */), -1),
    getgroups: (n, list) => { if ((n | 0) === 0) return 1; if ((n | 0) < 1) return (setErrno(22), -1); M.mod.dv.setUint32(list, 0, true); return 1; },
    setgroups: () => 0,
    killpg: (pgrp, sig) => ((pgrp | 0) === 0 || (pgrp | 0) === 1 ? api.raise(sig) : (setErrno(3), -1)),
    // no terminal (isatty says no)
    ttyname: () => { setErrno(25 /* ENOTTY */); return 0; },
    tcgetpgrp: () => (setErrno(25), -1), tcsetpgrp: () => (setErrno(25), -1),
    fchdir: () => (setErrno(38), -1), chroot: () => (setErrno(38), -1),
    utimensat: (dirfd, p) => api.utime(p), futimens: (fd) => (fileOf(fd) ? 0 : (setErrno(9), -1)), futimes: (fd) => (fileOf(fd) ? 0 : (setErrno(9), -1)),
    tcflow: () => (setErrno(25), -1), tcsendbreak: () => (setErrno(25), -1),
    lchown: () => 0,                           // as chown: there is one owner
    nice: () => 0,
    // glibc's answers for its root directory; -1 with errno untouched is "no limit" for the rest
    pathconf: (_p, name) => PATHCONF[name] ?? -1,
    fpathconf: (_fd, name) => PATHCONF[name] ?? -1,
    confstr: (name, buf, len) => {
      if ((name | 0) !== 0) { setErrno(22); return 0; }
      const v = '/bin:/usr/bin';
      if (buf && len) { const n = Math.min(v.length, (len >>> 0) - 1); for (let i = 0; i < n; i++) M.u8[buf + i] = v.charCodeAt(i); M.u8[buf + n] = 0; }
      return v.length + 1;
    },
    getloadavg: () => -1,
    // the time this process has run, all of it user time; nothing else is counted
    getrusage: (who, usage) => {
      if ((who | 0) !== 0 && (who | 0) !== -1) { setErrno(22); return -1; }
      M.u8.fill(0, usage, usage + 72);
      if ((who | 0) === 0) { const us = M.rt.clock(); M.mod.dv.setInt32(usage, Math.floor(us / 1e6), true); M.mod.dv.setInt32(usage + 4, us % 1e6, true); }
      return 0;
    },
    wait3: () => (setErrno(10), -1), wait4: () => (setErrno(10), -1),
    statvfs: () => { setErrno(38 /* ENOSYS */); return -1; },
    fstatvfs: () => { setErrno(38 /* ENOSYS */); return -1; },
    openpty: () => { setErrno(38 /* ENOSYS */); return -1; },
    forkpty: () => { setErrno(38 /* ENOSYS */); return -1; },
    // the C locale, as glibc answers for it; an item it does not name is empty
    nl_langinfo: (item) => staticString(LANGINFO_C.get(item) ?? ''),
    // glibc's answer: the controlling terminal is /dev/tty, into s or a buffer of its own
    ctermid: (s) => { const t = s || staticString('/dev/tty'); if (s) M.u8.set([...'/dev/tty\0'].map((c) => c.charCodeAt(0)), s); return t; },
    // No disk behind the files, so no capacity to report (<sys/vfs.h>).
    statfs: () => { setErrno(38 /* ENOSYS */); return -1; },
    fstatfs: () => { setErrno(38 /* ENOSYS */); return -1; },
    sigismember: (set, sig) => (sig < 1 || sig > 64 ? (setErrno(22), -1) : (M.u8[set + ((sig - 1) >> 3)] >> ((sig - 1) & 7)) & 1),
    // Nothing is ever delivered asynchronously, so there is nothing to hold back: the old mask is empty.
    sigprocmask: (_how, _set, old) => { if (old) M.u8.fill(0, old, old + 128); return 0; },
    swab: (from, to, n) => {
      const b = M.u8.slice(from, from + (n & ~1));
      for (let i = 0; i + 1 < b.length; i += 2) { M.u8[to + i] = b[i + 1]; M.u8[to + i + 1] = b[i]; }
    },
    // Elapsed time in clock ticks (100 a second), all of it charged to the user: there is one process.
    times: (buf) => {
      const t = Math.floor(M.rt.clock() / 10000) >>> 0;
      if (buf) { M.mod.dv.setInt32(buf, t, true); M.u8.fill(0, buf + 4, buf + 16); }
      return t;
    },

    getuid: () => ids().uid, geteuid: () => ids().uid, getgid: () => ids().gid, getegid: () => ids().gid,
    setuid: () => 0, seteuid: () => 0, setgid: () => 0, setegid: () => 0,
    setreuid: () => 0, setregid: () => 0,

    /*
     * ANONYMOUS mmap is memory, and a program of this era asks for memory that way when it wants a
     * lot of it at once. Quake II's Hunk_Begin (linux/q_shlinux.c:20) reserves 16 MB with
     * MAP_PRIVATE|MAP_ANONYMOUS and calls Sys_Error if it comes back -1, which is where a build with
     * this stubbed out stopped: 'unable to virtual allocate 16777216 bytes'.
     *
     * A PRIVATE file mapping (MAP_PRIVATE, 2) is a copy: the program's writes never reach the file, and
     * whether the file's later writes show through is unspecified. A SHARED one still fails: a file's
     * contents have no address here, and SQLite, which asks for one, falls back to read().
     */
    mmap: (addr, length, _prot, flags, fd, off) => {
      const h = (fd | 0) === -1 ? null : fileOf(fd);
      if ((fd | 0) !== -1 && (!h?.key || !(flags & 2))) return -1;
      const p = pages.take(addr >>> 0, length >>> 0);
      if (!p) { setErrno(12); return -1; }
      M.u8.fill(0, p, p + (length >>> 0));            // an anonymous mapping, and what is past a file's end, read as zeroes
      if (h) M.u8.set(h.bytes.subarray(off >>> 0, (off >>> 0) + (length >>> 0)), p);
      return p;
    },
    /*
     * In place: shrinking gives the tail back (Quake II's Hunk_End requires the base unchanged), growing takes the
     * pages after it when they are free. Otherwise it moves with MREMAP_MAYMOVE and fails without, which PHP's
     * zend_mm_chunk_extend expects: told yes, it would write over whatever lies there.
     */
    mremap: (addr, oldSize, newSize, flags) => {
      addr >>>= 0;
      const from = pages.up(oldSize >>> 0), to = pages.up(newSize >>> 0);
      if (to <= from) { pages.give(addr + to, from - to); return addr; }
      if (pages.takeAt(addr + from, to - from)) { M.u8.fill(0, addr + from, addr + to); return addr; }
      const p = (flags & 1) ? pages.take(0, to) : 0;
      if (!p) { setErrno(12); return -1; }
      M.u8.copyWithin(p, addr, addr + from);
      M.u8.fill(0, p + from, p + to);
      pages.give(addr, from);
      return p;
    },
    munmap: (addr, length) => { pages.give(addr >>> 0, length >>> 0); return 0; },
    mprotect: () => 0,

    /*
     * Directories, derived rather than stored: the file table is a flat map of paths, so the entries
     * of a directory are the distinct first path components under its prefix. A name with more
     * separators after it contributes its SUBDIRECTORY name once, which is what a reader expects to
     * see and what Quake II's Sys_FindFirst walks to enumerate mods and save games.
     *
     * `struct dirent` here is d_name at offset 0 and d_type (DT_UNKNOWN) at 256 -- see the dirent.h
     * in src/env/headers.js.
     * The DIR handle is an index into a table on this side; the guest only ever passes it back.
     */
    opendir: (pathPtr) => {
      const want = norm(M.mod.cstr(pathPtr)).replace(/\/+$/, '');
      const prefix = want ? want + '/' : '';
      const names = new Set();
      for (const key of store.keys()) {
        if (prefix && !key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        if (!rest) continue;
        names.add(rest.split('/')[0]);
      }
      /*
       * A directory with no entries is still a directory when the program made it (mkdir), and
       * opens empty. A path that matches nothing is not one, and says so with ENOENT: Tux Racer's
       * dir_exists() reads errno after a NULL, and the stale value it found made it skip the mkdir
       * of ~/.tuxracer -- then every write into it failed ("couldn't open ... for writing").
       */
      if (!names.size && !directories.has(want)) { setErrno(2); return 0; }
      const h = dirs.length;
      dirs.push({ names: [...names].sort(), i: 0, prefix });
      return DIR_BASE + h;
    },
    readdir: (handle) => {
      const d = dirs[(handle | 0) - DIR_BASE];
      if (!d || d.i >= d.names.length) return 0;
      const name = d.names[d.i++];
      // One reusable buffer per DIR, as a real readdir returns storage it owns.
      if (!d.buf) d.buf = M.rt.malloc(264);   // d_ino at 260 stays 0: the store has no inodes
      const bytes = enc.encode(name.slice(0, 255));
      M.u8.set(bytes, d.buf);
      M.u8[d.buf + bytes.length] = 0;
      M.u8[d.buf + 256] = 0;              // d_type: DT_UNKNOWN
      // Watcom's d_attr (headers-watcom.js direct.h): a directory is _A_SUBDIR, a file _A_ARCH.
      M.u8[d.buf + 257] = isDirKey(`${d.prefix ?? ''}${name}`) ? 0x10 : 0x20;
      M.u8.fill(0, d.buf + 260, d.buf + 264);
      return d.buf;
    },
    telldir: (handle) => dirs[(handle | 0) - DIR_BASE]?.i ?? -1,
    seekdir: (handle, pos) => { const d = dirs[(handle | 0) - DIR_BASE]; if (d) d.i = Math.max(0, pos | 0); },
    dirfd: () => (setErrno(95), -1),                     // no descriptor stands for a directory of the store
    rewinddir: (handle) => { const d = dirs[(handle | 0) - DIR_BASE]; if (d) d.i = 0; },
    closedir: (handle) => {
      const d = dirs[(handle | 0) - DIR_BASE];
      if (d) { if (d.buf) M.rt.free(d.buf); dirs[(handle | 0) - DIR_BASE] = null; }
      return 0;
    },
  });
  // The descriptor calls a pipe answers itself, wrapped round the ones above (its blocking: see pipe()).
  {
    const read0 = api.read, write0 = api.write, close0 = api.close, fcntl0 = api.fcntl;
    api.read = (fd, dst, n) => { const h = fileOf(fd); return h?.pipe ? readAll(h, dst, n) : read0(fd, dst, n); };
    api.write = (fd, src, n) => { const h = fileOf(fd); return h?.pipe ? writeAll(h, src, n) : write0(fd, src, n); };
    api.__prism_read_nb = (fd, dst, n) => { const h = fileOf(fd); return h?.pipe ? pipeRead(h, dst, n) : api.read(fd, dst, n); };
    api.__prism_write_nb = (fd, src, n) => { const h = fileOf(fd); return h?.pipe ? pipeWrite(h, src, n) : api.write(fd, src, n); };
    api.close = (fd) => {
      const h = fileOf(fd);
      if (!h?.pipe) return close0(fd);
      if (h.end === 'r') h.pipe.readers--; else h.pipe.writers--;
      handles.delete(fd | 0);
      return 0;
    };
    // F_GETFL / F_SETFL (3 / 4) on a pipe: its access mode and O_NONBLOCK (0x800).
    api.fcntl = (fd, cmd, arg) => {
      const h = fileOf(fd);
      if (!h?.pipe) return fcntl0(fd, cmd, arg);
      if ((cmd | 0) === 3) return (h.end === 'w' ? 1 : 0) | (h.nonblock ? 0x800 : 0);
      if ((cmd | 0) === 4) { h.nonblock = !!((arg | 0) & 0x800); return 0; }
      return 0;
    };
  }

  // An internal helper, not a C name: taken out before the api becomes builtins.
  const openNamed = api.openNamed;
  delete api.openNamed;
  Object.assign(M.rt, api);
  // Leaving the program flushes every stream, as exit() and a return from main do in C.
  M.flushAll = () => { for (const h of handles.values()) flush(h); };
  M.files = { store, find, norm, isOpen: (h) => handles.has(h | 0), anyOpen: () => handles.size > 0 };

  // The three standard streams are ordinary globals a program can take the address of -- each a
  // FILE *, so two bytes under a 16-bit model: a four-byte store put stderr's high half over the
  // first bytes of whatever the linker placed next.
  for (const [name, value] of [['stdin', STDIN], ['stdout', STDOUT], ['stderr', STDERR]]) {
    const sym = M.mod.symbols.get(name);
    if (sym) M.storePtr(sym.addr, value);
  }

  return M.files;
}

export const STREAMS = STD32;

/*
 * The pages anonymous mmap gives and munmap takes back, any part of a mapping at a time: an allocator that wants
 * an aligned chunk maps more than it needs and unmaps what sticks out on both sides (PHP's zend_mm_chunk_alloc,
 * 2 MB on a 2 MB boundary). As on Linux they come down from the top of the heap's room while malloc comes up, so
 * neighbours join again whatever the order they are unmapped in, and the lowest go back to the room. `addr` is the
 * place asked for, given when it is free. With threads truly at once the room belongs to the shared heap: each
 * growth is a block of it.
 */
export function pageArenas(M) {
  const PAGE = 4096, up = (n) => Math.ceil(n / PAGE) * PAGE;
  const free = [];                                     // [start, end), sorted, never touching
  let low = 0;                                         // the lowest page ever given
  const cut = (i, start, end) => {
    const [s, e] = free[i];
    free.splice(i, 1, ...[[s, start], [end, e]].filter(([a, b]) => a < b));
    return start;
  };
  const add = (start, end) => {
    let i = free.findIndex(([s]) => s > start);
    if (i < 0) i = free.length;
    free.splice(i, 0, [start, end]);
    if (i + 1 < free.length && free[i + 1][0] <= end) { free[i][1] = Math.max(end, free[i + 1][1]); free.splice(i + 1, 1); }
    if (i > 0 && free[i - 1][1] >= start) { free[i - 1][1] = Math.max(free[i - 1][1], free[i][1]); free.splice(i, 1); }
  };
  const grow = (len) => {
    if (M.sharedHeap) {
      const p = M.rt.malloc(len + PAGE);
      if (p) add(up(p), up(p) + len);
      return p !== 0;
    }
    const top = low || Math.floor(M.heapTop / PAGE) * PAGE, start = top - len + (free[0]?.[0] === top ? free[0][1] - top : 0);
    if (start < M.heapEnd) return false;
    add(start, top);
    M.heapTop = low = start;
    return true;
  };
  const takeAt = (addr, len) => {
    const i = free.findIndex(([s, e]) => s <= addr && addr + len <= e);
    return i >= 0 ? cut(i, addr, addr + len) : 0;
  };
  return {
    up,
    takeAt,
    take(addr, length) {
      const len = up(length);
      if (!len) return 0;
      const there = addr && addr % PAGE === 0 ? takeAt(addr, len) : 0;
      if (there) return there;
      for (;;) {
        const i = free.findIndex(([s, e]) => e - s >= len);
        if (i >= 0) return cut(i, free[i][1] - len, free[i][1]);
        if (!grow(len)) return 0;
      }
    },
    give(addr, length) {
      if (!addr || !length) return;
      add(addr, addr + up(length));
      if (M.sharedHeap || free[0][0] !== low) return;
      M.heapTop = low = free[0][1];
      free.shift();
    },
  };
}
