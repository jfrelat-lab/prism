// compile.js — the driver: preprocess, parse, place, emit, link, run.
//
// This is the whole pipeline in one file so the seams are visible. Everything it does is tier-0.

import { pruneStatics } from './link/prune.js';
import { Preprocessor } from './cpp/cpp.js';
import { cxxToC, cxxDefines, cxxStd11, MSVC_DEFINES, cxxCompiler, unitLanguage, checkCxxOption } from './cxx/index.js';
import { parse } from './parse/parser.js';
import * as T from './sema/types.js';
import { C99_MATH_FORMS } from './libc/math-forms.js';
import { Module, FUNC_TAG } from './link/module.js';
import { makeMachine, finalizeHeap, fastRuntime, rtNamesOf, ExitCalled, Trap, vaReader } from './runtime/runtime.js';
import { irPipeline } from './ir/index.js';
import { candidate } from './ir/inline.js';
import { FunctionEmitter, EmitError , jsIdent, flexibleExtra, setPaged, setWindow, MATH_HEAD, collectAddressTaken, hardErrHandlers, loadExpr } from './backend/emit.js';
import { promoteStatics } from './backend/promote.js';
import { unwrapForks } from './backend/forkwrap.js';
import { compileAux, AuxError } from './asm/pragma-aux.js';
import { registerClass } from './asm/borland.js';
import { HEADERS } from './env/headers.js';
import { allegroBuiltins } from './env/allegro.js';
import { djBuiltins } from './env/dj.js';
import { installMemMap } from './env/memmap.js';
import { wsockBuiltins } from './env/wsock.js';
import { watcomBuiltins } from './env/watcom.js';
import { go32Builtins } from './env/go32.js';
import { dlBuiltins } from './env/dl.js';
import { svgalibBuiltins } from './env/svgalib.js';
import { installStdio } from './env/stdio.js';
import { installQuake } from './env/quake.js';
import { installPorts } from './env/ports.js';
import { installPIT } from './env/pit.js';
import { installConsole } from './env/console.js';

/**
 * Target macros a DJGPP-targeted source expects to find.
 *
 * The TYPE macros are not decoration: gcc's own torture suite opens with
 * `typedef __SIZE_TYPE__ size_t;` rather than including a header, and without the macro that reads
 * as `typedef ;`. Measured: 60 of 1575 torture programs failed on exactly that, making it the
 * largest single parse-error cluster — and it is a table, not a feature.
 */
/**
 * Merge the caller's defines over the target's, where a value of `null` means UNDEFINE.
 *
 * A build sometimes has to switch off a macro the target legitimately sets. Quake is the case that
 * forced this: `__i386__` is defined because the target IS i386, and real code tests it for
 * alignment and byte order — but Quake reads it as "the 21 hand-written .s files are available",
 * which for PRISM they are not. Quake's own answer on a non-x86 machine is that `__i386__` is absent
 * and `id386` becomes 0, selecting the portable C equivalent of every assembly routine. Expressing
 * that needs a way to say "not defined", which no amount of `{ __i386__: '0' }` can express: the
 * test is `#if defined __i386__`.
 */
export function mergeDefines(target, extra) {
  const out = { ...target };
  for (const [k, v] of Object.entries(extra)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

export const TARGET_DEFINES = {
  __i386__: '1', i386: '1', __GNUC__: '4', __GNUC_MINOR__: '9',
  // gcc's version string, as __GNUC__ above has it -- and saying which compiler this really is
  // (CPython puts it in sys.version: "[GCC 4.9.0 (PRISM)]").
  __VERSION__: '"4.9.0 (PRISM)"',
  __STDC__: '1', __STDC_HOSTED__: '1', __CHAR_BIT__: '8', __ILP32__: '1',
  __SIZEOF_SHORT__: '2', __SIZEOF_INT__: '4', __SIZEOF_LONG__: '4', __SIZEOF_LONG_LONG__: '8',
  __SIZEOF_FLOAT__: '4', __SIZEOF_DOUBLE__: '8', __SIZEOF_LONG_DOUBLE__: '12',
  __SIZEOF_POINTER__: '4', __SIZEOF_SIZE_T__: '4', __SIZEOF_PTRDIFF_T__: '4',
  __SIZEOF_WCHAR_T__: '4',

  /*
   * gcc's own name for the variadic type, which programs typedef rather than including stdarg.h:
   * `typedef __builtin_va_list va_list;`. On i386 System V the variadic arguments sit contiguously
   * and a va_list is a pointer, which is what src/env/headers.js already says -- so this is that
   * same statement, spelled the way the compiler is expected to spell it.
   */
  __builtin_va_list: '__typeof__(char *)',
  // ...and its operations, which a header may spell without <stdarg.h> (libstdc++'s c++locale.h,
  // __convert_from_v): <stdarg.h>'s definitions of va_start and the others, under gcc's names.
  '__builtin_va_start(ap, last)': '((ap) = __prism_va_start())',
  '__builtin_va_end(ap)': '((void)(ap))',
  '__builtin_va_copy(dst, src)': '((dst) = (src))',
  '__builtin_va_arg(ap, type)': '(*(type *)__prism_va_next(&(ap), sizeof(type)))',

  __SIZE_TYPE__: 'unsigned int',
  __PTRDIFF_TYPE__: 'int',
  __WCHAR_TYPE__: 'int',
  __WINT_TYPE__: 'unsigned int',
  __INTPTR_TYPE__: 'int',
  __UINTPTR_TYPE__: 'unsigned int',
  __INT8_TYPE__: 'signed char', __UINT8_TYPE__: 'unsigned char',
  __INT16_TYPE__: 'short', __UINT16_TYPE__: 'unsigned short',
  __INT32_TYPE__: 'int', __UINT32_TYPE__: 'unsigned int',
  __INT64_TYPE__: 'long long', __UINT64_TYPE__: 'unsigned long long',
  __INTMAX_TYPE__: 'long long', __UINTMAX_TYPE__: 'unsigned long long',

  __SCHAR_MAX__: '127', __SHRT_MAX__: '32767', __INT_MAX__: '2147483647',
  __LONG_MAX__: '2147483647L', __LONG_LONG_MAX__: '9223372036854775807LL',
  __INTMAX_MAX__: '9223372036854775807LL', __SIZE_MAX__: '4294967295U',
  __WCHAR_MAX__: '2147483647', __WCHAR_MIN__: '(-2147483647 - 1)',
  __FLT_MANT_DIG__: '24', __DBL_MANT_DIG__: '53',
  // The rest of gcc 4.9 i386's float and double ones, which <limits> and <cfloat> read (its C++ mode spells the
  // double ones double(...L): the same values). long double's follow compile.longDouble (longDoubleDefines).
  __FLT_RADIX__: '2', __FLT_DIG__: '6', __FLT_DECIMAL_DIG__: '9', __FLT_MIN_EXP__: '(-125)', __FLT_MAX_EXP__: '128',
  __FLT_MIN_10_EXP__: '(-37)', __FLT_MAX_10_EXP__: '38', __FLT_MAX__: '3.40282346638528859812e+38F',
  __FLT_MIN__: '1.17549435082228750797e-38F', __FLT_EPSILON__: '1.19209289550781250000e-7F',
  __FLT_DENORM_MIN__: '1.40129846432481707092e-45F', __FLT_HAS_DENORM__: '1', __FLT_HAS_INFINITY__: '1', __FLT_HAS_QUIET_NAN__: '1',
  __DBL_DIG__: '15', __DBL_DECIMAL_DIG__: '17', __DBL_MIN_EXP__: '(-1021)', __DBL_MAX_EXP__: '1024',
  __DBL_MIN_10_EXP__: '(-307)', __DBL_MAX_10_EXP__: '308', __DBL_MAX__: '1.79769313486231570815e+308',
  __DBL_MIN__: '2.22507385850720138309e-308', __DBL_EPSILON__: '2.22044604925031308085e-16',
  __DBL_DENORM_MIN__: '4.94065645841246544177e-324', __DBL_HAS_DENORM__: '1', __DBL_HAS_INFINITY__: '1', __DBL_HAS_QUIET_NAN__: '1',
  // gcc's infinities and NaNs, as <math.h>'s INFINITY and NAN are made. A signalling NaN is a quiet one here: a JS
  // number keeps no signalling bit.
  '__builtin_huge_val()': '(1.0e308 * 10.0)', '__builtin_huge_valf()': '((float)(1.0e308 * 10.0))',
  '__builtin_huge_vall()': '((long double)(1.0e308 * 10.0))',
  '__builtin_inf()': '(1.0e308 * 10.0)', '__builtin_inff()': '((float)(1.0e308 * 10.0))', '__builtin_infl()': '((long double)(1.0e308 * 10.0))',
  '__builtin_nan(s)': '((1.0e308 * 10.0) - (1.0e308 * 10.0))', '__builtin_nanf(s)': '((float)((1.0e308 * 10.0) - (1.0e308 * 10.0)))',
  '__builtin_nanl(s)': '((long double)((1.0e308 * 10.0) - (1.0e308 * 10.0)))',
  '__builtin_nans(s)': '((1.0e308 * 10.0) - (1.0e308 * 10.0))', '__builtin_nansf(s)': '((float)((1.0e308 * 10.0) - (1.0e308 * 10.0)))',
  '__builtin_nansl(s)': '((long double)((1.0e308 * 10.0) - (1.0e308 * 10.0)))',

  // Endianness. Leaving these out is not neutral: `#if __BYTE_ORDER__ == __ORDER_BIG_ENDIAN__`
  // with both macros undefined compares 0 == 0 and takes the BIG-endian branch (widechar-3.c).
  __ORDER_LITTLE_ENDIAN__: '1234', __ORDER_BIG_ENDIAN__: '4321', __ORDER_PDP_ENDIAN__: '3412',
  __BYTE_ORDER__: '1234',

  /*
   * __DATE__ and __TIME__ are FIXED, not the wall clock. A compiler that stamps the real time makes
   * every build different, and this project's whole test strategy rests on the same input producing
   * the same output. gcc has -Wdate-time and SOURCE_DATE_EPOCH for the same reason. Quake prints
   * these in its banner, so the value is visible but constant.
   */
  __DATE__: '"Jan  1 1996"',
  __TIME__: '"00:00:00"',

  // gcc predefines the memory-order constants alongside the __atomic builtins.
  __ATOMIC_RELAXED: '0', __ATOMIC_CONSUME: '1', __ATOMIC_ACQUIRE: '2',
  __ATOMIC_RELEASE: '3', __ATOMIC_ACQ_REL: '4', __ATOMIC_SEQ_CST: '5',
  // Its generic ones take their width from the pointer's type: the plain accesses the _n forms are here (runtime.js).
  '__atomic_load(p,r,o)': '({ *(r) = *(p); (void)0; })',
  '__atomic_store(p,v,o)': '({ *(p) = *(v); (void)0; })',
  '__atomic_exchange(p,v,r,o)': '({ __typeof__(*(p)) *__ap = (p), __av = *(v); *(r) = *__ap; *__ap = __av; (void)0; })',
  '__atomic_compare_exchange(p,e,d,w,s,f)': '({ __typeof__(*(p)) *__ap = (p), *__ae = (e); int __ok = *__ap == *__ae; if (__ok) *__ap = *(d); else *__ae = *__ap; __ok; })',
  '__atomic_thread_fence(o)': '((void)0)', '__atomic_signal_fence(o)': '((void)0)',
  // The _n forms too: their width is the pointed-to type's (CPython's pyatomic_gcc.h uses them on 8, 16, 32 and
  // 64 bits and on pointers), not the 32 bits of the functions in runtime.js these macros now stand in front of.
  '__atomic_load_n(p,o)': '(*(p))',
  '__atomic_store_n(p,v,o)': '((void)(*(p) = (v)))',
  '__atomic_exchange_n(p,v,o)': '({ __typeof__(*(p)) *__ap = (p), __av = (v), __ao = *__ap; *__ap = __av; __ao; })',
  '__atomic_compare_exchange_n(p,e,d,w,s,f)': '({ __typeof__(*(p)) *__ap = (p), *__ae = (e), __ad = (d); int __ok = *__ap == *__ae; if (__ok) *__ap = __ad; else *__ae = *__ap; __ok; })',
  '__atomic_fetch_add(p,v,o)': '({ __typeof__(*(p)) *__ap = (p), __ao = *__ap; *__ap = __ao + (v); __ao; })',
  '__atomic_fetch_sub(p,v,o)': '({ __typeof__(*(p)) *__ap = (p), __ao = *__ap; *__ap = __ao - (v); __ao; })',
  '__atomic_fetch_and(p,v,o)': '({ __typeof__(*(p)) *__ap = (p), __ao = *__ap; *__ap = __ao & (v); __ao; })',
  '__atomic_fetch_or(p,v,o)': '({ __typeof__(*(p)) *__ap = (p), __ao = *__ap; *__ap = __ao | (v); __ao; })',
  '__atomic_fetch_xor(p,v,o)': '({ __typeof__(*(p)) *__ap = (p), __ao = *__ap; *__ap = __ao ^ (v); __ao; })',
  '__atomic_add_fetch(p,v,o)': '({ __typeof__(*(p)) *__ap = (p); *__ap = *__ap + (v); })',
  '__atomic_sub_fetch(p,v,o)': '({ __typeof__(*(p)) *__ap = (p); *__ap = *__ap - (v); })',

  __PRISM__: '1',
};

/**
 * The libc surface the emitter may call directly. `params` are the FIXED parameter types; a
 * variadic entry takes its extras as one JS array. Nothing is listed here speculatively — every
 * entry exists because a gate case referenced it.
 */
const P = T.ptr(T.CHAR), I = T.INT, U = T.UINT, D = T.DOUBLE, V = T.VOID;
const FLT = T.scalar('float'), USHRT = T.scalar('unsigned short');
export const BUILTINS = new Map(Object.entries({
  printf: { ret: I, params: [P], variadic: true },
  fprintf: { ret: I, params: [P, P], variadic: true },
  sprintf: { ret: I, params: [P, P], variadic: true },
  snprintf: { ret: I, params: [P, U, P], variadic: true },
  vprintf: { ret: I, params: [P, P] },
  vfprintf: { ret: I, params: [P, P, P] },
  vsprintf: { ret: I, params: [P, P, P] },
  vsscanf: { ret: I, params: [P, P, P] }, vfscanf: { ret: I, params: [P, P, P] }, vscanf: { ret: I, params: [P, P] },
  vsnprintf: { ret: I, params: [P, U, P, P] },

  // Files. ISO C, so every program gets them — they used to live inside MAME's platform shim, which
  // was the wrong home twice over. See src/env/stdio.js.
  fopen: { ret: P, params: [P, P] },
  fclose: { ret: I, params: [P] },
  fread: { ret: U, params: [P, U, U, P] },
  fwrite: { ret: U, params: [P, U, U, P] },
  fseek: { ret: I, params: [P, I, I] },
  ftell: { ret: I, params: [P] },
  fseeko: { ret: I, params: [P, I, I] }, ftello: { ret: I, params: [P] }, ctermid: { ret: P, params: [P] },
  flock: { ret: I, params: [I, I] }, ftime: { ret: I, params: [P] },
  alarm: { ret: U, params: [U] }, nl_langinfo: { ret: P, params: [I] }, pause: { ret: I, params: [] },
  flockfile: { ret: V, params: [P] }, funlockfile: { ret: V, params: [P] }, ftrylockfile: { ret: I, params: [P] },
  getc_unlocked: { ret: I, params: [P] }, putc_unlocked: { ret: I, params: [I, P] }, tempnam: { ret: P, params: [P, P] },
  getppid: { ret: I, params: [] }, getpgrp: { ret: I, params: [] }, getpgid: { ret: I, params: [I] },
  gettext: { ret: P, params: [P] }, dgettext: { ret: P, params: [P, P] }, dcgettext: { ret: P, params: [P, P, I] },
  ngettext: { ret: P, params: [P, P, T.ULONG] }, dngettext: { ret: P, params: [P, P, P, T.ULONG] }, dcngettext: { ret: P, params: [P, P, P, T.ULONG, I] },
  textdomain: { ret: P, params: [P] }, bindtextdomain: { ret: P, params: [P, P] }, bind_textdomain_codeset: { ret: P, params: [P, P] },
  ioperm: { ret: I, params: [U, U, I] }, iopl: { ret: I, params: [I] },
  inb: { ret: T.UCHAR, params: [T.USHORT] }, inw: { ret: T.USHORT, params: [T.USHORT] }, inl: { ret: U, params: [T.USHORT] },
  outb: { ret: V, params: [T.UCHAR, T.USHORT] }, outw: { ret: V, params: [T.USHORT, T.USHORT] }, outl: { ret: V, params: [U, T.USHORT] },
  setpgid: { ret: I, params: [I, I] }, setpgrp: { ret: I, params: [] }, getsid: { ret: I, params: [I] }, setsid: { ret: I, params: [] },
  getgroups: { ret: I, params: [I, P] }, setgroups: { ret: I, params: [U, P] }, ttyname: { ret: P, params: [I] },
  tcgetpgrp: { ret: I, params: [I] }, tcsetpgrp: { ret: I, params: [I, I] }, fchdir: { ret: I, params: [I] },
  chroot: { ret: I, params: [P] }, lchown: { ret: I, params: [P, I, I] }, nice: { ret: I, params: [I] },
  pathconf: { ret: I, params: [P, I] }, fpathconf: { ret: I, params: [I, I] }, confstr: { ret: U, params: [I, P, U] },
  killpg: { ret: I, params: [I, I] }, getloadavg: { ret: I, params: [P, I] }, getrusage: { ret: I, params: [I, P] },
  wait3: { ret: I, params: [P, I, P] }, wait4: { ret: I, params: [I, P, I, P] },
  statvfs: { ret: I, params: [P, P] }, fstatvfs: { ret: I, params: [I, P] },
  openpty: { ret: I, params: [P, P, P, P, P] }, forkpty: { ret: I, params: [P, P, P, P] },
  fgetpos: { ret: I, params: [P, P] }, fsetpos: { ret: I, params: [P, P] },
  // <sys/resource.h> (runtime.js): one process, so a priority is granted and a limit is none
  getpriority: { ret: I, params: [I, U] }, setpriority: { ret: I, params: [I, U, I] },
  getrlimit: { ret: I, params: [I, P] }, setrlimit: { ret: I, params: [I, P] },
  rewind: { ret: V, params: [P] },
  fgetc: { ret: I, params: [P] },
  getc: { ret: I, params: [P] },
  ungetc: { ret: I, params: [I, P] },
  fgets: { ret: P, params: [P, I, P] },
  getdelim: { ret: I, params: [P, P, I, P] }, getline: { ret: I, params: [P, P, P] },
  getaddrinfo: { ret: I, params: [P, P, P, P] }, freeaddrinfo: { ret: V, params: [P] }, gai_strerror: { ret: P, params: [I] },
  getifaddrs: { ret: I, params: [P] }, freeifaddrs: { ret: V, params: [P] },
  putc: { ret: I, params: [I, P] },
  feof: { ret: I, params: [P] },
  ferror: { ret: I, params: [P] },
  clearerr: { ret: V, params: [P] },
  fflush: { ret: I, params: [P] },
  unlink: { ret: I, params: [P] },
  remove: { ret: I, params: [P] },
  rename: { ret: I, params: [P, P] },
  strerror: { ret: P, params: [I] },
  strsignal: { ret: P, params: [I] },
  select: { ret: I, params: [I, P, P, P, P] },
  fscanf: { ret: I, params: [P, P], variadic: true },
  sscanf: { ret: I, params: [P, P], variadic: true },
  scanf: { ret: I, params: [P], variadic: true },
  /*
   * Xlib. Doom's only published source is its Linux/X11 tree, so being a UNIX host means being an X
   * client — see src/env/x11.js, which shims the LIBRARY and not the protocol.
   */
  XOpenDisplay: { ret: P, params: [P] },
  XCloseDisplay: { ret: I, params: [P] },
  XSync: { ret: I, params: [P, I] },
  XFlush: { ret: I, params: [P] },
  XSynchronize: { ret: I, params: [P, I] },
  XDefaultScreen: { ret: I, params: [P] },
  XRootWindow: { ret: U, params: [P, I] },
  XCreateColormap: { ret: U, params: [P, U, P, I] },
  XCreateGC: { ret: P, params: [P, U, U, P] },
  XFreeGC: { ret: I, params: [P, P] },
  XCreatePixmap: { ret: U, params: [P, U, U, U, U] },
  XFreePixmap: { ret: I, params: [P, U] },
  XCreatePixmapCursor: { ret: U, params: [P, U, U, P, P, U, U] },
  XDefineCursor: { ret: I, params: [P, U, U] },
  XFillRectangle: { ret: I, params: [P, U, P, I, I, U, U] },
  XGrabPointer: { ret: I, params: [P, U, I, U, I, I, U, U, U] },
  XUngrabPointer: { ret: I, params: [P, U] },
  /* What GLQuake's GLX layer adds (gl_vidlinuxglx.c); see src/env/x11.js. */
  XGrabKeyboard: { ret: I, params: [P, U, I, I, I, U] },
  XUngrabKeyboard: { ret: I, params: [P, U] },
  XMoveWindow: { ret: I, params: [P, U, I, I] },
  XRaiseWindow: { ret: I, params: [P, U] },
  XLookupKeysym: { ret: U, params: [P, I] },
  XWarpPointer: { ret: I, params: [P, U, U, I, I, U, U, I, I] },
  XSelectInput: { ret: I, params: [P, U, I] },
  XStoreName: { ret: I, params: [P, U, P] },
  /* ICCCM, which Quake's SUN driver uses and its Linux one does not; see src/env/x11.js. */
  XInternAtom: { ret: U, params: [P, P, I] },
  XChangeProperty: { ret: I, params: [P, U, U, U, I, I, P, I] },
  XSetWMProperties: { ret: V, params: [P, U, P, P, P, I, P, P, P] },
  XSetWMProtocols: { ret: I, params: [P, U, P, I] },
  XConfigureWindow: { ret: I, params: [P, U, U, P] },
  XUndefineCursor: { ret: I, params: [P, U] },
  XAllocWMHints: { ret: P, params: [] },
  XAllocSizeHints: { ret: P, params: [] },
  XPeekEvent: { ret: I, params: [P, P] }, XEventsQueued: { ret: I, params: [P, I] },
  XSetErrorHandler: { ret: P, params: [P] }, XGetErrorText: { ret: I, params: [P, I, P, I] },
  XGetPointerControl: { ret: I, params: [P, P, P, P] }, XChangePointerControl: { ret: I, params: [P, I, I, I, I, I] },
  XInitThreads: { ret: I, params: [] }, XConnectionNumber: { ret: I, params: [P] },
  XBlackPixel: { ret: U, params: [P, I] }, XWhitePixel: { ret: U, params: [P, I] },
  tcgetattr: { ret: I, params: [I, P] }, tcsetattr: { ret: I, params: [I, I, P] },
  getpwuid: { ret: P, params: [U] }, getpwnam: { ret: P, params: [P] }, ctime: { ret: P, params: [P] }, XSetWMNormalHints: { ret: V, params: [P, U, P] },
  XAllocClassHint: { ret: P, params: [] },
  XFree: { ret: I, params: [P] },
  XFetchBytes: { ret: P, params: [P, P] },
  XLoadQueryFont: { ret: P, params: [P, P] },
  XFreeFont: { ret: I, params: [P, P] },
  ScreenOfDisplay: { ret: P, params: [P, I] },
  WidthOfScreen: { ret: I, params: [P] },
  XDisplayWidth: { ret: I, params: [P, I] },
  XDisplayHeight: { ret: I, params: [P, I] },
  HeightOfScreen: { ret: I, params: [P] },
  XSetWindowColormap: { ret: I, params: [P, U, U] },
  XAutoRepeatOn: { ret: I, params: [P] },
  XAutoRepeatOff: { ret: I, params: [P] },
  XMapWindow: { ret: I, params: [P, U] },
  XGetWindowAttributes: { ret: I, params: [P, U, P] },
  XPutBackEvent: { ret: I, params: [P, P] },
  XDestroyImage: { ret: I, params: [P] },
  XResizeWindow: { ret: I, params: [P, U, U, U] },
  XQueryExtension: { ret: I, params: [P, P, P, P, P] },
  XCreateBitmapFromData: { ret: U, params: [P, U, P, U, U] },
  XTranslateCoordinates: { ret: I, params: [P, U, U, I, I, P, P, P] },
  XQueryTree: { ret: I, params: [P, U, P, P, P, P] },
  XQLength: { ret: I, params: [P] }, XAllowEvents: { ret: I, params: [P, I, U] }, XMoveResizeWindow: { ret: I, params: [P, U, I, I, U, U] },
  XSetWindowBorderWidth: { ret: I, params: [P, U, U] }, XMapRaised: { ret: I, params: [P, U] },
  XMapSubwindows: { ret: I, params: [P, U] }, XUnmapWindow: { ret: I, params: [P, U] },
  XUnmapSubwindows: { ret: I, params: [P, U] }, XReparentWindow: { ret: I, params: [P, U, U, I, I] },
  XDestroySubwindows: { ret: I, params: [P, U] }, XChangeWindowAttributes: { ret: I, params: [P, U, U, P] },
  XCheckTypedWindowEvent: { ret: I, params: [P, U, I, P] }, XCheckWindowEvent: { ret: I, params: [P, U, I, P] },
  XCheckMaskEvent: { ret: I, params: [P, I, P] }, XWindowEvent: { ret: I, params: [P, U, I, P] },
  XMaskEvent: { ret: I, params: [P, I, P] }, XIfEvent: { ret: I, params: [P, P, P, P] },
  XCheckIfEvent: { ret: I, params: [P, P, P, P] }, XPeekIfEvent: { ret: I, params: [P, P, P, P] },
  XDisplayKeycodes: { ret: I, params: [P, P, P] }, XGetKeyboardMapping: { ret: P, params: [P, I, I, P] },
  XGetModifierMapping: { ret: P, params: [P] }, XFreeModifiermap: { ret: I, params: [P] },
  XGetPointerMapping: { ret: I, params: [P, P, I] }, XRefreshKeyboardMapping: { ret: I, params: [P] },
  XKeysymToString: { ret: P, params: [U] }, XStringToKeysym: { ret: U, params: [P] },
  XTestQueryExtension: { ret: I, params: [P, P, P, P, P] }, XTestFakeKeyEvent: { ret: I, params: [P, U, I, U] },
  XTestFakeButtonEvent: { ret: I, params: [P, U, I, U] }, XTestFakeMotionEvent: { ret: I, params: [P, I, I, I, U] },
  XTestFakeRelativeMotionEvent: { ret: I, params: [P, I, I, U] },
  XCheckTypedEvent: { ret: I, params: [P, I, P] },
  XDefaultColormap: { ret: U, params: [P, I] },
  XQueryColor: { ret: I, params: [P, U, P] },
  XQueryColors: { ret: I, params: [P, U, P, I] },
  XStringListToTextProperty: { ret: I, params: [P, I, P] },
  XUnloadFont: { ret: I, params: [P, U] },
  XGetGeometry: { ret: I, params: [P, U, P, P, P, P, P, P, P] },
  XQueryPointer: { ret: I, params: [P, U, P, P, P, P, P, P, P] },
  XVisualIDFromVisual: { ret: U, params: [P] },
  XMatchVisualInfo: { ret: I, params: [P, I, I, I, P] },
  XGetVisualInfo: { ret: P, params: [P, T.LONG, P, P] },
  XDefaultVisual: { ret: P, params: [P, I] },
  XDestroyWindow: { ret: I, params: [P, P] },
  XFreeColormap: { ret: I, params: [P, P] },
  XCreateWindow: { ret: U, params: [P, U, I, I, U, U, U, I, U, P, U, P] },
  XCreateSimpleWindow: { ret: U, params: [P, U, I, I, U, U, U, U, U] },
  /* Core drawing, rasterised by src/env/x11-draw.js: what a textbook X client asks the server for. */
  XDefaultGC: { ret: P, params: [P, I] },
  XChangeGC: { ret: I, params: [P, P, U, P] },
  XSetForeground: { ret: I, params: [P, P, U] },
  XSetBackground: { ret: I, params: [P, P, U] },
  XSetFunction: { ret: I, params: [P, P, I] },
  XSetLineAttributes: { ret: I, params: [P, P, U, I, I, I] },
  XSetFont: { ret: I, params: [P, P, U] },
  XDrawPoint: { ret: I, params: [P, U, P, I, I] },
  XDrawPoints: { ret: I, params: [P, U, P, P, I, I] },
  XDrawLine: { ret: I, params: [P, U, P, I, I, I, I] },
  XDrawLines: { ret: I, params: [P, U, P, P, I, I] },
  XDrawSegments: { ret: I, params: [P, U, P, P, I] },
  XDrawRectangle: { ret: I, params: [P, U, P, I, I, U, U] },
  XDrawRectangles: { ret: I, params: [P, U, P, P, I] },
  XFillRectangles: { ret: I, params: [P, U, P, P, I] },
  XFillPolygon: { ret: I, params: [P, U, P, P, I, I, I] },
  XDrawArc: { ret: I, params: [P, U, P, I, I, U, U, I, I] },
  XFillArc: { ret: I, params: [P, U, P, I, I, U, U, I, I] },
  XDrawString: { ret: I, params: [P, U, P, I, I, P, I] },
  XDrawImageString: { ret: I, params: [P, U, P, I, I, P, I] },
  XClearWindow: { ret: I, params: [P, U] },
  XClearArea: { ret: I, params: [P, U, I, I, U, U, I] },
  XSetWindowBackground: { ret: I, params: [P, U, U] },
  XCopyArea: { ret: I, params: [P, U, U, P, I, I, U, U, I, I] },
  XAllocColor: { ret: I, params: [P, U, P] },
  XParseColor: { ret: I, params: [P, U, P, P] },
  XLookupColor: { ret: I, params: [P, U, P, P, P] },
  XAllocNamedColor: { ret: I, params: [P, U, P, P, P] },
  XQueryFont: { ret: P, params: [P, U] },
  XLoadFont: { ret: U, params: [P, P] },
  XTextWidth: { ret: I, params: [P, P, I] },
  XGetGCValues: { ret: I, params: [P, P, U, P] }, XCopyGC: { ret: I, params: [P, P, U, P] }, XGContextFromGC: { ret: U, params: [P] },
  XSetPlaneMask: { ret: I, params: [P, P, U] }, XSetState: { ret: I, params: [P, P, U, U, I, U] },
  XSetDashes: { ret: I, params: [P, P, I, P, I] }, XSetFillStyle: { ret: I, params: [P, P, I] }, XSetFillRule: { ret: I, params: [P, P, I] },
  XSetArcMode: { ret: I, params: [P, P, I] }, XSetTile: { ret: I, params: [P, P, U] }, XSetStipple: { ret: I, params: [P, P, U] },
  XSetTSOrigin: { ret: I, params: [P, P, I, I] }, XSetClipOrigin: { ret: I, params: [P, P, I, I] }, XSetClipMask: { ret: I, params: [P, P, U] },
  XSetClipRectangles: { ret: I, params: [P, P, I, I, P, I, I] }, XSetGraphicsExposures: { ret: I, params: [P, P, I] },
  XSetSubwindowMode: { ret: I, params: [P, P, I] },
  XCreatePixmapFromBitmapData: { ret: U, params: [P, U, P, U, U, U, U, U] },
  XDrawArcs: { ret: I, params: [P, U, P, P, I] }, XFillArcs: { ret: I, params: [P, U, P, P, I] },
  XDrawString16: { ret: I, params: [P, U, P, I, I, P, I] }, XDrawImageString16: { ret: I, params: [P, U, P, I, I, P, I] },
  XDrawText: { ret: I, params: [P, U, P, I, I, P, I] },
  XCopyPlane: { ret: I, params: [P, U, U, P, I, I, U, U, I, I, U] },
  XGetImage: { ret: P, params: [P, U, I, I, U, U, U, I] },
  XGetFontProperty: { ret: I, params: [P, U, P] }, XTextWidth16: { ret: I, params: [P, P, I] },
  XTextExtents: { ret: I, params: [P, P, I, P, P, P, P] }, XTextExtents16: { ret: I, params: [P, P, I, P, P, P, P] },
  XQueryTextExtents: { ret: I, params: [P, U, P, I, P, P, P, P] },
  XListFonts: { ret: P, params: [P, P, I, P] }, XFreeFontNames: { ret: I, params: [P] },
  XCreateImage: { ret: P, params: [P, P, U, I, I, P, U, U, I, I] },
  XPutImage: { ret: I, params: [P, U, P, P, I, I, I, I, U, U] },
  XStoreColors: { ret: I, params: [P, U, P, I] },
  XPending: { ret: I, params: [P] },
  XNextEvent: { ret: I, params: [P, P] },
  XKeycodeToKeysym: { ret: U, params: [P, U, I] },
  XInitExtension: { ret: P, params: [P, P] }, XextCreateExtension: { ret: P, params: [] }, XextDestroyExtension: { ret: V, params: [P] },
  XextFindDisplay: { ret: P, params: [P, P] }, XextAddDisplay: { ret: P, params: [P, P, P, P, I, P] }, XextRemoveDisplay: { ret: I, params: [P, P] },
  XMissingExtension: { ret: I, params: [P, P] }, XGetErrorDatabaseText: { ret: I, params: [P, P, P, P, P, I] },
  _XGetRequest: { ret: P, params: [P, U, U] }, _XReply: { ret: I, params: [P, P, I, I] }, _XRead: { ret: V, params: [P, P, I] },
  _XEatData: { ret: V, params: [P, U] }, _XSetLastRequestRead: { ret: U, params: [P, P] },
  XkbLibraryVersion: { ret: I, params: [P, P] }, XkbQueryExtension: { ret: I, params: [P, P, P, P, P, P] },
  XkbGetState: { ret: I, params: [P, U, P] }, XkbSetDetectableAutoRepeat: { ret: I, params: [P, I, P] }, XkbKeycodeToKeysym: { ret: U, params: [P, U, I, I] },
  XLookupString: { ret: I, params: [P, P, I, P, P] },
  XShmQueryExtension: { ret: I, params: [P] },
  XSetClassHint: { ret: I, params: [P, U, P] }, XSetWMHints: { ret: I, params: [P, U, P] },
  XConvertSelection: { ret: I, params: [P, U, U, U, U, U] }, XSetSelectionOwner: { ret: I, params: [P, U, U, U] },
  XGetSelectionOwner: { ret: U, params: [P, U] },
  XGetWindowProperty: { ret: I, params: [P, U, U, I, I, I, U, P, P, P, P, P] },
  XDeleteProperty: { ret: I, params: [P, U, U] }, XSendEvent: { ret: I, params: [P, U, I, I, P] },
  XFetchName: { ret: I, params: [P, U, P] }, XGetInputFocus: { ret: I, params: [P, P, P] },
  XSetInputFocus: { ret: I, params: [P, U, I, U] }, XLowerWindow: { ret: I, params: [P, U] },
  XQueryKeymap: { ret: I, params: [P, P] }, XCreateFontCursor: { ret: U, params: [P, U] },
  XFreeCursor: { ret: I, params: [P, U] }, XPutPixel: { ret: I, params: [P, I, I, U] },
  XKeysymToKeycode: { ret: U, params: [P, U] },
  XGetExtensionVersion: { ret: P, params: [P, P] }, XListInputDevices: { ret: P, params: [P, P] },
  XFreeDeviceList: { ret: V, params: [P] }, XOpenDevice: { ret: P, params: [P, U] },
  XCloseDevice: { ret: I, params: [P, P] }, XSelectExtensionEvent: { ret: I, params: [P, U, P, I] },
  XGetSelectedExtensionEvents: { ret: I, params: [P, U, P, P, P, P] }, XQueryDeviceState: { ret: P, params: [P, P] }, XFreeDeviceState: { ret: V, params: [P] },
  XShmGetEventBase: { ret: I, params: [P] },
  XShmCreateImage: { ret: P, params: [P, P, U, I, P, P, U, U] },
  XShmAttach: { ret: I, params: [P, P] },
  XShmDetach: { ret: I, params: [P, P] },
  XShmPutImage: { ret: I, params: [P, U, P, P, I, I, I, I, U, U, I] },
  XShmQueryVersion: { ret: I, params: [P, P, P, P] }, XShmPixmapFormat: { ret: I, params: [P] },
  // XFree86-DGA (<X11/extensions/xf86dga.h>): the X server's DGA mouse (src/env/x11.js).
  XF86DGAQueryVersion: { ret: I, params: [P, P, P] }, XF86DGAQueryExtension: { ret: I, params: [P, P, P] },
  XF86DGAGetVideoLL: { ret: I, params: [P, I, P, P, P, P] }, XF86DGAGetVideo: { ret: I, params: [P, I, P, P, P, P] },
  XF86DGADirectVideo: { ret: I, params: [P, I, I] }, XF86DGADirectVideoLL: { ret: I, params: [P, I, I] },
  XF86DGAGetViewPortSize: { ret: I, params: [P, I, P, P] }, XF86DGASetViewPort: { ret: I, params: [P, I, I, I] },
  XF86DGAGetVidPage: { ret: I, params: [P, I, P] }, XF86DGASetVidPage: { ret: I, params: [P, I, I] },
  XF86DGAInstallColormap: { ret: I, params: [P, I, U] }, XF86DGAForkApp: { ret: I, params: [I] },
  XF86DGAQueryDirectVideo: { ret: I, params: [P, I, P] }, XF86DGAViewPortChanged: { ret: I, params: [P, I, I] },
  // XFree86-VidModeExtension (<X11/extensions/xf86vmode.h>): the gamma ramp, no modes (src/env/x11.js).
  XF86VidModeQueryVersion: { ret: I, params: [P, P, P] }, XF86VidModeGetAllModeLines: { ret: I, params: [P, I, P, P] },
  XF86VidModeSwitchToMode: { ret: I, params: [P, I, P] }, XF86VidModeSetViewPort: { ret: I, params: [P, I, I, I] },
  XF86VidModeGetGamma: { ret: I, params: [P, I, P] }, XF86VidModeSetGamma: { ret: I, params: [P, I, P] },
  XF86VidModeGetGammaRampSize: { ret: I, params: [P, I, P] }, XF86VidModeGetGammaRamp: { ret: I, params: [P, I, I, P, P, P] },
  XF86VidModeSetGammaRamp: { ret: I, params: [P, I, I, P, P, P] },
  XGetPixel: { ret: U, params: [P, I, I] }, XSubImage: { ret: P, params: [P, I, I, U, U] }, XAddPixel: { ret: I, params: [P, I] },
  shmget: { ret: I, params: [I, U, I] },
  shmat: { ret: P, params: [I, P, I] },
  shmdt: { ret: I, params: [P] },
  shmctl: { ret: I, params: [I, I, P] },
  socket: { ret: I, params: [I, I, I] },
  bind: { ret: I, params: [I, P, U] },
  sendto: { ret: I, params: [I, P, U, I, P, U] },
  recvfrom: { ret: I, params: [I, P, U, I, P, P] },
  sendmsg: { ret: I, params: [I, P, I] },
  recvmsg: { ret: I, params: [I, P, I] },
  setsockopt: { ret: I, params: [I, I, I, P, U] },
  shutdown: { ret: I, params: [I, I] },
  socketpair: { ret: I, params: [I, I, I, P] },
  htons: { ret: U, params: [U] },
  ntohs: { ret: U, params: [U] },
  htonl: { ret: U, params: [U] },
  ntohl: { ret: U, params: [U] },
  inet_addr: { ret: U, params: [P] },
  inet_aton: { ret: I, params: [P, P] },
  inet_ntoa: { ret: P, params: [U] },
  gethostbyname: { ret: P, params: [P] },
  gethostbyname_r: { ret: I, params: [P, P, P, U, P, P] },
  gethostbyaddr_r: { ret: I, params: [P, U, I, P, P, U, P, P] },
  poll: { ret: I, params: [P, U, I] },
  signal: { ret: P, params: [I, P] },
  raise: { ret: I, params: [I] },
  setitimer: { ret: I, params: [I, P, P] },
  getitimer: { ret: I, params: [I, P] },
  alloca: { ret: P, params: [U] },

  // I/O ports — see src/env/ports.js, the seam an emulator's devices plug into.
  inportb: { ret: I, params: [I] },
  inportw: { ret: I, params: [I] },
  outportb: { ret: V, params: [I, I] },
  outportw: { ret: V, params: [I, I] },
  inportl: { ret: T.ULONG, params: [I] },
  outportl: { ret: V, params: [I, T.ULONG] },
  ScreenClear: { ret: V, params: [] },
  ScreenSetCursor: { ret: V, params: [I, I] },
  inp: { ret: I, params: [I] },
  outp: { ret: I, params: [I, I] },

  rand: { ret: I, params: [] },
  srand: { ret: V, params: [U] },
  isalnum: { ret: I, params: [I] },
  isalpha: { ret: I, params: [I] },
  iscntrl: { ret: I, params: [I] },
  isdigit: { ret: I, params: [I] },
  isgraph: { ret: I, params: [I] },
  islower: { ret: I, params: [I] },
  isprint: { ret: I, params: [I] },
  ispunct: { ret: I, params: [I] },
  isspace: { ret: I, params: [I] },
  isupper: { ret: I, params: [I] },
  isxdigit: { ret: I, params: [I] },
  isblank: { ret: I, params: [I] },
  tolower: { ret: I, params: [I] },
  toupper: { ret: I, params: [I] },
  // POSIX, taken from SQLite's own syscall table (its unix VFS lists every call it makes) and from
  // Doom's i_system.c. See src/env/stdio.js — they all ride on the one file store.
  access: { ret: I, params: [P, I] },
  getcwd: { ret: P, params: [P, U] },
  stat: { ret: I, params: [P, P] },
  lstat: { ret: I, params: [P, P] },
  fstat: { ret: I, params: [I, P] },
  fileno: { ret: I, params: [P] },
  /*
   * mkstemp and fdopen, which go together: the first makes a temporary and the second reopens its
   * descriptor as a stream. They are one pair because `fileno` above is the identity in this
   * runtime -- a descriptor and a FILE* are the same number -- so fdopen has nothing to convert.
   * Jump 'n Bump's SDL 2 port is what asked: it writes its music to a temporary and hands the path
   * to the mixer.
   */
  mkstemp: { ret: I, params: [P] },
  fdopen: { ret: P, params: [I, P] },
  ftruncate: { ret: I, params: [I, I] },
  fcntl: { ret: I, params: [I, I], variadic: true },
  syscall: { ret: I, params: [I], variadic: true },
  pread: { ret: I, params: [I, P, U, I] },
  pwrite: { ret: I, params: [I, P, U, I] },
  fchmod: { ret: I, params: [I, U] },
  fchown: { ret: I, params: [I, U, U] },
  fallocate: { ret: I, params: [I, I, I, I] },
  mkdir: { ret: I, params: [P, U] },
  _mkdir: { ret: I, params: [P] },
  _rmdir: { ret: I, params: [P] },
  rmdir: { ret: I, params: [P] },
  chdir: { ret: I, params: [P] },
  rmdir: { ret: I, params: [P] },
  geteuid: { ret: I, params: [] },
  getuid: { ret: I, params: [] },
  getlogin: { ret: P, params: [] },
  getgid: { ret: I, params: [] },
  getpid: { ret: I, params: [] },
  getpagesize: { ret: I, params: [] },
  readlink: { ret: I, params: [P, P, U] },
  ioctl: { ret: I, params: [I, U], variadic: true },
  usleep: { ret: I, params: [U] },
  sleep: { ret: U, params: [U] },
  isatty: { ret: I, params: [I] },
  mmap: { ret: P, params: [P, U, I, I, I, I] },
  mremap: { ret: P, params: [P, U, U, I] },
  munmap: { ret: I, params: [P, U] },
  mprotect: { ret: I, params: [P, U, I] },
  setmntent: { ret: P, params: [P, P] },
  getmntent: { ret: P, params: [P] },
  endmntent: { ret: I, params: [P] },
  msync: { ret: I, params: [P, U, I] },
  chmod: { ret: I, params: [P, U] },
  umask: { ret: U, params: [U] },
  fsync: { ret: I, params: [I] },
  fdatasync: { ret: I, params: [I] },
  sysconf: { ret: I, params: [I] },
  getenv: { ret: P, params: [P] },
  opendir: { ret: P, params: [P] },
  readdir: { ret: P, params: [P] },
  closedir: { ret: I, params: [P] },
  putenv: { ret: I, params: [P] },
  sigaction: { ret: I, params: [I, P, P] },
  sigemptyset: { ret: I, params: [P] }, sigfillset: { ret: I, params: [P] },
  sigaddset: { ret: I, params: [P, I] },
  sigdelset: { ret: I, params: [P, I] }, sigismember: { ret: I, params: [P, I] },
  sigprocmask: { ret: I, params: [I, P, P] }, sigpending: { ret: I, params: [P] }, sigsuspend: { ret: I, params: [P] },
  __prism_sigsave: { ret: P, params: [P, I] }, __prism_sigrestore: { ret: P, params: [P] },
  swab: { ret: V, params: [P, P, I] },
  statfs: { ret: I, params: [P, P] }, fstatfs: { ret: I, params: [I, P] },
  times: { ret: T.LONG, params: [P] },
  getuid: { ret: I, params: [] }, geteuid: { ret: I, params: [] },
  getgid: { ret: I, params: [] }, getegid: { ret: I, params: [] },
  setuid: { ret: I, params: [I] }, seteuid: { ret: I, params: [I] },
  setgid: { ret: I, params: [I] }, setegid: { ret: I, params: [I] },
  setreuid: { ret: I, params: [I, I] }, setregid: { ret: I, params: [I, I] },
  setenv: { ret: I, params: [P, P, I] },
  unsetenv: { ret: I, params: [P] },
  __builtin_clzll: { ret: I, params: [T.LLONG ?? U] },
  __builtin_clz: { ret: I, params: [U] },
  __builtin_ctz: { ret: I, params: [U] },
  __builtin_ctzll: { ret: I, params: [T.LLONG ?? U] },
  malloc_usable_size: { ret: U, params: [P] },
  clock_gettime: { ret: I, params: [I, P] },
  clock_getres: { ret: I, params: [I, P] },
  execve: { ret: I, params: [P, P, P] },
  kill: { ret: I, params: [I, I] },
  utimes: { ret: I, params: [P, P] }, futimes: { ret: I, params: [I, P] }, futimens: { ret: I, params: [I, P] }, utimensat: { ret: I, params: [I, P, P, I] },
  __h_errno_location: { ret: P, params: [] }, tcflow: { ret: I, params: [I, I] }, tcsendbreak: { ret: I, params: [I, I] },
  gmtime: { ret: P, params: [P] },
  nanosleep: { ret: I, params: [P, P] },
  __builtin_bswap16: { ret: U, params: [U] },
  __builtin_bswap32: { ret: U, params: [U] },
  __atomic_load_n: { ret: I, params: [P, I] },
  __atomic_store_n: { ret: V, params: [P, I, I] },
  __atomic_fetch_add: { ret: I, params: [P, I, I] },
  strcasecmp: { ret: I, params: [P, P] },
  strcasestr: { ret: P, params: [P, P] },
  at_quick_exit: { ret: I, params: [P] },
  quick_exit: { ret: V, params: [I] },
  getentropy: { ret: I, params: [P, U] },
  getrandom: { ret: I, params: [P, U, U] },
  iconv_open: { ret: P, params: [P, P] },
  iconv: { ret: U, params: [P, P, P, P, P] },
  iconv_close: { ret: I, params: [P] },
  strncasecmp: { ret: I, params: [P, P, U] },
  /*
   * MSVC's spellings. A runtime function needs THREE things to exist for a program: a declaration in
   * a header, an implementation in the runtime, and an entry here. This session managed to get each
   * of the three wrong in turn on the same two names before getting all three right, which is worth
   * one line of comment so the next one costs nobody a diagnosis.
   */
  _stricmp: { ret: I, params: [P, P] },
  _strnicmp: { ret: I, params: [P, P, U] },
  perror: { ret: V, params: [P] },
  setbuf: { ret: V, params: [P, P] },
  setvbuf: { ret: I, params: [P, P, I, U] },
  popen: { ret: P, params: [P, P] },
  pclose: { ret: I, params: [P] },
  gethostname: { ret: I, params: [P, U] },
  strspn: { ret: U, params: [P, P] },
  strcspn: { ret: U, params: [P, P] },
  lseek: { ret: I, params: [I, I, I] },
  localtime: { ret: P, params: [P] },
  gettimeofday: { ret: I, params: [P, P] },
  atof: { ret: D, params: [P] },
  // glibc's reentrant float-to-digits conversions (runtime.js): STLport's num_put_float.cpp
  ecvt_r: { ret: I, params: [D, I, P, P, P, U] }, fcvt_r: { ret: I, params: [D, I, P, P, P, U] },
  qecvt_r: { ret: I, params: [D, I, P, P, P, U] }, qfcvt_r: { ret: I, params: [D, I, P, P, P, U] },
  atol: { ret: I, params: [P] },
  open: { ret: I, params: [P, I], variadic: true },
  close: { ret: I, params: [I] },
  write: { ret: I, params: [I, P, U] },
  read: { ret: I, params: [I, P, U] },
  puts: { ret: I, params: [P] },
  putchar: { ret: I, params: [I] },
  gets: { ret: P, params: [P] },
  getchar: { ret: I, params: [] },
  fputs: { ret: I, params: [P, P] },
  fputc: { ret: I, params: [I, P] },
  malloc: { ret: P, params: [U] },
  calloc: { ret: P, params: [U, U] },
  realloc: { ret: P, params: [P, U] },
  free: { ret: V, params: [P] },
  exit: { ret: V, params: [I] },
  _exit: { ret: V, params: [I] }, _Exit: { ret: V, params: [I] },
  abort: { ret: V, params: [] },
  atoi: { ret: I, params: [P] },
  // Not ISO C, but DJGPP and MSVC both offer it and a DOS program formats numbers with it.
  itoa: { ret: P, params: [I, P, I] },
  atol: { ret: T.LONG, params: [P] },
  // Watcom #pragma aux intrinsics; see src/runtime/runtime.js. A program's own definition wins.
  FixedMul: { ret: I, params: [I, I] },
  FixedDiv2: { ret: I, params: [I, I] },
  stricmp: { ret: I, params: [P, P] },
  strcmpi: { ret: I, params: [P, P], impl: 'stricmp' },
  strnicmp: { ret: I, params: [P, P, U] },
  strupr: { ret: P, params: [P] },
  strlwr: { ret: P, params: [P] },
  getche: { ret: I, params: [] },
  getwd: { ret: P, params: [P] },
  atexit: { ret: I, params: [P] },
  sbrk: { ret: P, params: [I] },
  strtol: { ret: T.LONG, params: [P, P, I] },
  strtoll: { ret: T.LLONG, params: [P, P, I] }, atoll: { ret: T.LLONG, params: [P] }, modf: { ret: D, params: [D, P] }, finite: { ret: I, params: [D] }, isnan: { ret: I, params: [D] }, isinf: { ret: I, params: [D] }, realpath: { ret: P, params: [P, P] }, rewinddir: { ret: V, params: [P] },
  mknod: { ret: I, params: [P, U, I] }, mkfifo: { ret: I, params: [P, U] }, endgrent: { ret: V, params: [] }, setgrent: { ret: V, params: [] }, getgrent: { ret: P, params: [] },
  getnameinfo: { ret: I, params: [P, U, P, U, P, U, I] },
  recv: { ret: I, params: [I, P, U, I] }, send: { ret: I, params: [I, P, U, I] }, accept: { ret: I, params: [I, P, P] },
  strtoull: { ret: T.ULLONG, params: [P, P, I] },
  strtoimax: { ret: T.LLONG, params: [P, P, I] }, strtoumax: { ret: T.ULLONG, params: [P, P, I] },
  cosh: { ret: D, params: [D] }, sinh: { ret: D, params: [D] }, tanh: { ret: D, params: [D] }, hypot: { ret: D, params: [D, D] },
  gmtime_r: { ret: P, params: [P, P] }, localtime_r: { ret: P, params: [P, P] }, tzset: { ret: V, params: [] },
  pipe: { ret: I, params: [P] }, fork: { ret: I, params: [] }, dup: { ret: I, params: [I] }, dup2: { ret: I, params: [I, I] },
  symlink: { ret: I, params: [P, P] }, link: { ret: I, params: [P, P] }, chown: { ret: I, params: [P, I, I] }, execvp: { ret: I, params: [P, P] },
  execv: { ret: I, params: [P, P] }, execl: { ret: I, params: [P, P], variadic: true }, execlp: { ret: I, params: [P, P], variadic: true },
  wait: { ret: I, params: [P] }, waitpid: { ret: I, params: [I, P, I] }, utime: { ret: I, params: [P, P] }, uname: { ret: I, params: [P] },
  getgrnam: { ret: P, params: [P] }, getgrgid: { ret: P, params: [U] }, getpwent: { ret: P, params: [] }, setpwent: { ret: V, params: [] }, endpwent: { ret: V, params: [] },
  getsockopt: { ret: I, params: [I, I, I, P, P] }, getpeername: { ret: I, params: [I, P, P] }, getsockname: { ret: I, params: [I, P, P] },
  listen: { ret: I, params: [I, I] }, connect: { ret: I, params: [I, P, U] },
  gethostbyaddr: { ret: P, params: [P, U, I] }, getservbyname: { ret: P, params: [P, P] },
  cfgetispeed: { ret: U, params: [P] }, cfgetospeed: { ret: U, params: [P] }, cfsetispeed: { ret: I, params: [P, U] }, cfsetospeed: { ret: I, params: [P, U] },
  memrchr: { ret: P, params: [P, I, U] }, memmem: { ret: P, params: [P, U, P, U] }, clearenv: { ret: I, params: [] },
  setlinebuf: { ret: V, params: [P] }, truncate: { ret: I, params: [P, I] },
  telldir: { ret: T.LONG, params: [P] }, seekdir: { ret: V, params: [P, T.LONG] }, dirfd: { ret: I, params: [P] },
  towupper: { ret: U, params: [U] }, towlower: { ret: U, params: [U] },
  scalbn: { ret: D, params: [D, I] }, scalbln: { ret: D, params: [D, T.LONG] }, logb: { ret: D, params: [D] }, ilogb: { ret: I, params: [D] },
  remquo: { ret: D, params: [D, D, P] }, nexttoward: { ret: D, params: [D, D] }, llrint: { ret: T.LLONG, params: [D] }, llround: { ret: T.LLONG, params: [D] },
  __fpclassify: { ret: I, params: [D] }, __fpclassifyf: { ret: I, params: [FLT] }, __signbit: { ret: I, params: [D] },
  fegetround: { ret: I, params: [] }, fesetround: { ret: I, params: [I] },
  tcflush: { ret: I, params: [I, I] }, tcdrain: { ret: I, params: [I] },
  strtod: { ret: D, params: [P, P] }, strtof: { ret: FLT, params: [P, P] }, strtold: { ret: D, params: [P, P] },
  localeconv: { ret: P, params: [] }, setlocale: { ret: P, params: [I, P] },
  newlocale: { ret: P, params: [I, P, P] }, duplocale: { ret: P, params: [P] }, freelocale: { ret: T.VOID, params: [P] }, uselocale: { ret: P, params: [P] },
  mktime: { ret: T.LONG, params: [P] }, difftime: { ret: D, params: [T.LONG, T.LONG] },
  strftime: { ret: U, params: [P, U, P, P] },
  asctime: { ret: P, params: [P] },
  freopen: { ret: P, params: [P, P, P] }, tmpfile: { ret: P, params: [] },
  tmpnam: { ret: P, params: [P] }, tmpnam_r: { ret: P, params: [P] }, system: { ret: I, params: [P] },
  strtoul: { ret: T.ULONG, params: [P, P, I] },
  abs: { ret: I, params: [I] },
  random: { ret: T.LONG, params: [] },
  srandom: { ret: V, params: [U] },
  drand48: { ret: D, params: [] }, lrand48: { ret: T.LONG, params: [] }, mrand48: { ret: T.LONG, params: [] },
  srand48: { ret: V, params: [T.LONG] },
  labs: { ret: T.LONG, params: [T.LONG] },
  strlen: { ret: U, params: [P] }, strnlen: { ret: U, params: [P, U] },
  // A program with no threads (no pthread environment, src/runtime/threads.js) still locks: STLport
  // does on Linux unless told _NOTHREADS. glibc's libc answers with stubs then, and so does the runtime.
  pthread_mutex_init: { ret: I, params: [P, P] }, pthread_mutex_destroy: { ret: I, params: [P] },
  pthread_mutex_lock: { ret: I, params: [P] }, pthread_mutex_trylock: { ret: I, params: [P] },
  pthread_mutex_unlock: { ret: I, params: [P] },
  // <wchar.h>, over 4-byte wide units as the C front end types L"..." (runtime.js, glibc's C locale)
  wcslen: { ret: U, params: [P] }, wcscmp: { ret: I, params: [P, P] }, wcsncmp: { ret: I, params: [P, P, U] },
  wcscpy: { ret: P, params: [P, P] }, wcsncpy: { ret: P, params: [P, P, U] }, wcsxfrm: { ret: U, params: [P, P, U] },
  wmemcpy: { ret: P, params: [P, P, U] }, wmemmove: { ret: P, params: [P, P, U] }, wmemset: { ret: P, params: [P, I, U] },
  wmemcmp: { ret: I, params: [P, P, U] }, wmemchr: { ret: P, params: [P, I, U] }, wcschr: { ret: P, params: [P, I] },
  btowc: { ret: U, params: [I] }, wctob: { ret: I, params: [U] }, mbsinit: { ret: I, params: [P] },
  mbrtowc: { ret: U, params: [P, P, U, P] }, mbrlen: { ret: U, params: [P, U, P] }, wcrtomb: { ret: U, params: [P, I, P] },
  strcpy: { ret: P, params: [P, P] },
  strncpy: { ret: P, params: [P, P, U] },
  strcat: { ret: P, params: [P, P] },
  strcmp: { ret: I, params: [P, P] },
  strncmp: { ret: I, params: [P, P, U] },
  strchr: { ret: P, params: [P, I] },
  strncat: { ret: P, params: [P, P, U] },
  strcoll: { ret: I, params: [P, P] }, strxfrm: { ret: U, params: [P, P, U] },
  strdup: { ret: P, params: [P] },
  strndup: { ret: P, params: [P, U] },
  basename: { ret: P, params: [P] },
  dirname: { ret: P, params: [P] },
  strpbrk: { ret: P, params: [P, P] },
  strtok: { ret: P, params: [P, P] },
  strtok_r: { ret: P, params: [P, P, P] },
  explicit_bzero: { ret: V, params: [P, U] }, bzero: { ret: V, params: [P, U] }, bcopy: { ret: V, params: [P, P, U] }, bcmp: { ret: I, params: [P, P, U] }, gettid: { ret: I, params: [] }, reallocarray: { ret: P, params: [P, U, U] },
  getpwuid_r: { ret: I, params: [U, P, P, U, P] }, getpwnam_r: { ret: I, params: [P, P, P, U, P] }, initgroups: { ret: I, params: [P, U] },
  llabs: { ret: T.LLONG, params: [T.LLONG] }, nextafter: { ret: D, params: [D, D] }, getdtablesize: { ret: I, params: [] },
  asctime_r: { ret: P, params: [P, P] }, ctime_r: { ret: P, params: [P, P] }, eaccess: { ret: I, params: [P, I] }, strerror_r: { ret: P, params: [I, P, U] }, isascii: { ret: I, params: [I] },
  vasprintf: { ret: I, params: [P, P, P] }, asprintf: { ret: I, params: [P, P], variadic: true }, creat: { ret: I, params: [P, U] },
  scandir: { ret: I, params: [P, P, P, P] }, alphasort: { ret: I, params: [P, P] },
  writev: { ret: I, params: [I, P, I] }, readv: { ret: I, params: [I, P, I] }, execle: { ret: I, params: [P, P], variadic: true },
  mblen: { ret: I, params: [P, U] },
  openlog: { ret: V, params: [P, I, I] }, closelog: { ret: V, params: [] }, setlogmask: { ret: I, params: [I] },
  syslog: { ret: V, params: [I, P], variadic: true },
  inet_ntop: { ret: P, params: [I, P, P, U] }, inet_pton: { ret: I, params: [I, P, P] },
  qsort: { ret: T.VOID, params: [P, U, U, P] },
  bsearch: { ret: P, params: [P, P, U, U, P] },
  memcpy: { ret: P, params: [P, P, U] },
  memmove: { ret: P, params: [P, P, U] },
  memset: { ret: P, params: [P, I, U] },
  memcmp: { ret: I, params: [P, P, U] },
  sqrt: { ret: D, params: [D] }, sin: { ret: D, params: [D] }, cos: { ret: D, params: [D] },
  tan: { ret: D, params: [D] }, atan: { ret: D, params: [D] }, atan2: { ret: D, params: [D, D] },
  asin: { ret: D, params: [D] }, acos: { ret: D, params: [D] },
  round: { ret: D, params: [D] }, trunc: { ret: D, params: [D] },
  lround: { ret: T.LONG, params: [D] },

  exp: { ret: D, params: [D] }, log: { ret: D, params: [D] }, log10: { ret: D, params: [D] },
  pow: { ret: D, params: [D, D] }, floor: { ret: D, params: [D] }, ceil: { ret: D, params: [D] },
  fabs: { ret: D, params: [D] }, fmod: { ret: D, params: [D, D] },
  /*
   * The float family, declared as taking and returning FLOAT. That is not cosmetic: PRISM rounds a
   * float store with Math.fround, and a builtin declared in double would keep the extra precision
   * through the call -- which is exactly the kind of divergence csmith exists to find.
   */
  sqrtf: { ret: FLT, params: [FLT] }, sinf: { ret: FLT, params: [FLT] },
  log2f: { ret: FLT, params: [FLT] }, log2: { ret: D, params: [D] },
  cosf: { ret: FLT, params: [FLT] }, tanf: { ret: FLT, params: [FLT] },
  atanf: { ret: FLT, params: [FLT] }, atan2f: { ret: FLT, params: [FLT, FLT] },
  acosf: { ret: FLT, params: [FLT] }, asinf: { ret: FLT, params: [FLT] },   // Doom 3's idMath
  sinhf: { ret: FLT, params: [FLT] }, coshf: { ret: FLT, params: [FLT] }, tanhf: { ret: FLT, params: [FLT] },
  roundf: { ret: FLT, params: [FLT] }, truncf: { ret: FLT, params: [FLT] },
  expf: { ret: FLT, params: [FLT] }, logf: { ret: FLT, params: [FLT] },
  log10f: { ret: FLT, params: [FLT] }, powf: { ret: FLT, params: [FLT, FLT] },
  floorf: { ret: FLT, params: [FLT] }, ceilf: { ret: FLT, params: [FLT] },
  lrintf: { ret: I, params: [FLT] }, lrint: { ret: I, params: [D] },
  fabsf: { ret: FLT, params: [FLT] }, fmodf: { ret: FLT, params: [FLT, FLT] }, modff: { ret: FLT, params: [FLT, P] },
  ldexp: { ret: D, params: [D, I] }, ldexpf: { ret: FLT, params: [FLT, I] },
  erf: { ret: D, params: [D] }, erfc: { ret: D, params: [D] }, erff: { ret: FLT, params: [FLT] }, erfcf: { ret: FLT, params: [FLT] },
  cbrt: { ret: D, params: [D] }, cbrtf: { ret: FLT, params: [FLT] },
  fmin: { ret: D, params: [D, D] }, fmax: { ret: D, params: [D, D] },
  fminf: { ret: FLT, params: [FLT, FLT] }, fmaxf: { ret: FLT, params: [FLT, FLT] },
  fdim: { ret: D, params: [D, D] }, nan: { ret: D, params: [P] }, nanf: { ret: FLT, params: [P] },
  exp2: { ret: D, params: [D] }, log1p: { ret: D, params: [D] }, expm1: { ret: D, params: [D] },
  asinh: { ret: D, params: [D] }, acosh: { ret: D, params: [D] }, atanh: { ret: D, params: [D] },
  rint: { ret: D, params: [D] }, nearbyint: { ret: D, params: [D] },
  remainder: { ret: D, params: [D, D] }, fma: { ret: D, params: [D, D, D] },
  frexp: { ret: D, params: [D, P] },

  // gcc's torture suite calls the __builtin_ spelling rather than the library name — 124 programs
  // use __builtin_abort alone, which made it the single largest gap in the corpus. These are
  // aliases, not new behaviour.
  __builtin_abort: { ret: V, params: [], impl: 'abort' },
  __builtin_exit: { ret: V, params: [I], impl: 'exit' },
  __builtin_memcpy: { ret: P, params: [P, P, U], impl: 'memcpy' },
  __builtin_memmove: { ret: P, params: [P, P, U], impl: 'memmove' },
  __builtin_memset: { ret: P, params: [P, I, U], impl: 'memset' },
  __builtin_memcmp: { ret: I, params: [P, P, U], impl: 'memcmp' },
  __builtin_strlen: { ret: U, params: [P], impl: 'strlen' },
  __builtin_strcpy: { ret: P, params: [P, P], impl: 'strcpy' },
  __builtin_strcmp: { ret: I, params: [P, P], impl: 'strcmp' },
  __builtin_malloc: { ret: P, params: [U], impl: 'malloc' },
  __builtin_free: { ret: V, params: [P], impl: 'free' },
  __builtin_printf: { ret: I, params: [P], variadic: true, impl: 'printf' },
  __builtin_puts: { ret: I, params: [P], impl: 'puts' },
  __builtin_putchar: { ret: I, params: [I], impl: 'putchar' },
  __builtin_abs: { ret: I, params: [I], impl: 'abs' },
  __builtin_expect: { ret: T.LONG, params: [T.LONG, T.LONG], impl: '__builtin_expect' },
  __builtin_prefetch: { ret: V, params: [P], variadic: true, impl: '__builtin_prefetch' },
  __builtin_return_address: { ret: P, params: [U], impl: '__builtin_return_address' },
  __builtin_frame_address: { ret: P, params: [U], impl: '__builtin_frame_address' },
  __builtin_constant_p: { ret: I, params: [I], impl: '__builtin_constant_p' },
  __builtin_unreachable: { ret: V, params: [], impl: 'abort' },
  alloca: { ret: P, params: [U], impl: 'alloca' },
  __builtin_alloca: { ret: P, params: [U], impl: 'alloca' },
  _alloca: { ret: P, params: [U], impl: 'alloca' },   // MSVC's name (malloc.h): Doom 3's idlib
  // The variadic pair. __prism_va_start is intercepted by the emitter (it must resolve to the
  // current function's hidden buffer parameter); __prism_va_next is an ordinary runtime call.
  // setjmp is intercepted by the emitter: it must become a resume point in the function's state
  // machine, which a plain call cannot express. longjmp is an ordinary runtime call that throws.
  setjmp: { ret: I, params: [P], setjmp: true },
  longjmp: { ret: V, params: [P, I] },
  // gcc's own pair. Same contract, and the same buffer: a program that uses them never includes
  // <setjmp.h> and declares the buffer itself, usually as `void *buf[5]`.
  __builtin_setjmp: { ret: I, params: [P], setjmp: true },
  __builtin_longjmp: { ret: V, params: [P, I], impl: 'longjmp' },
  __prism_setjmp: { ret: I, params: [P, P, I] },
  // A C++ try's setjmp (src/cxx/sema-stmt.js), only ever as `if (__prism_try_setjmp(b) == 0) A else B`:
  // the emitter makes that a JS try/catch, which keeps the function's loops (no state machine).
  __prism_try_setjmp: { ret: I, params: [P] },
  // C++ exceptions (src/cxx/sema-stmt.js 'try', sema-expr.js 'throw'), in the runtime.
  __prism_eh_push: { ret: V, params: [P] },
  __prism_eh_pop: { ret: V, params: [P] },
  __prism_eh_is: { ret: I, params: [P, P] },
  __prism_eh_obj: { ret: P, params: [P] },
  __prism_cxx_throw: { ret: V, params: [P, P, P, U] },
  __prism_cxx_throw_obj: { ret: V, params: [P, P, P] },
  __prism_cxx_rethrow: { ret: V, params: [] },
  __prism_cxx_rethrow_from: { ret: V, params: [P] },
  // Visual C++'s __try (sema-stmt.js sehTry): __prism_try_setjmp whose catch also takes JavaScript's faults.
  __prism_seh_setjmp: { ret: I, params: [P] },
  __prism_seh_code: { ret: U, params: [P] },
  __prism_seh_raise: { ret: V, params: [U] },
  __prism_seh_continue: { ret: V, params: [] },
  __prism_va_start: { ret: P, params: [], vaStart: true },
  __prism_va_next: { ret: P, params: [P, U] },
  clock: { ret: T.ULONG, params: [] },
  uclock: { ret: T.ULLONG, params: [] },
  time: { ret: T.LONG, params: [P] },
  strrchr: { ret: P, params: [P, I] },
  strstr: { ret: P, params: [P, P] },
  memchr: { ret: P, params: [P, I, U] },

  /*
   * The rest of the __builtin_ aliases the torture suite reaches for, plus the handful that are
   * FUNCTIONS rather than aliases. Ranked by how many programs each unblocks, which is the only
   * reason to add any of them -- the surface is unbounded and the corpus is not.
   */
  __builtin_strncpy: { ret: P, params: [P, P, U], impl: 'strncpy' },
  __builtin_strncmp: { ret: I, params: [P, P, U], impl: 'strncmp' },
  __builtin_strcat: { ret: P, params: [P, P], impl: 'strcat' },
  __builtin_strncat: { ret: P, params: [P, P, U], impl: 'strncat' },
  __builtin_strchr: { ret: P, params: [P, I], impl: 'strchr' },
  __builtin_strrchr: { ret: P, params: [P, I], impl: 'strrchr' },
  __builtin_strstr: { ret: P, params: [P, P], impl: 'strstr' },
  __builtin_strdup: { ret: P, params: [P], impl: 'strdup' },
  __builtin_memchr: { ret: P, params: [P, I, U], impl: 'memchr' },
  __builtin_sprintf: { ret: I, params: [P, P], variadic: true, impl: 'sprintf' },
  __builtin_snprintf: { ret: I, params: [P, U, P], variadic: true, impl: 'snprintf' },
  __builtin_vsprintf: { ret: I, params: [P, P, P], impl: 'vsprintf' },
  __builtin_vsnprintf: { ret: I, params: [P, U, P, P], impl: 'vsnprintf' },
  _snprintf: { ret: I, params: [P, U, P], variadic: true, impl: 'snprintf' },   // MSVC's names
  _vsnprintf: { ret: I, params: [P, U, P, P], impl: 'vsnprintf' },
  __builtin_fprintf: { ret: I, params: [P, P], variadic: true, impl: 'fprintf' },
  __builtin_calloc: { ret: P, params: [U, U], impl: 'calloc' },
  __builtin_realloc: { ret: P, params: [P, U], impl: 'realloc' },
  __builtin_labs: { ret: T.LONG, params: [T.LONG], impl: 'labs' },
  __builtin_llabs: { ret: T.LLONG, params: [T.LLONG], impl: 'llabs' },
  __builtin_trap: { ret: V, params: [], impl: 'abort' },
  /* mempcpy is memcpy that returns the END of the copy -- a GNU extension, not an alias. */
  mempcpy: { ret: P, params: [P, P, U], impl: 'mempcpy' },
  __builtin_mempcpy: { ret: P, params: [P, P, U], impl: 'mempcpy' },
  __builtin_stpcpy: { ret: P, params: [P, P], impl: 'stpcpy' },
  stpcpy: { ret: P, params: [P, P], impl: 'stpcpy' },

  /* The bit-counting family. Every one of these is defined only for a NON-ZERO argument except
   * popcount and parity, and gcc's own tests never pass zero -- so the runtime answers 0 there
   * rather than inventing a value. */
  __builtin_ffs: { ret: I, params: [I], impl: '__builtin_ffs' },
  __builtin_ffsl: { ret: I, params: [T.LONG], impl: '__builtin_ffs' },
  __builtin_clz: { ret: I, params: [U], impl: '__builtin_clz' },
  __builtin_clzl: { ret: I, params: [T.ULONG], impl: '__builtin_clz' },
  __builtin_ctz: { ret: I, params: [U], impl: '__builtin_ctz' },
  __builtin_ctzl: { ret: I, params: [T.ULONG], impl: '__builtin_ctz' },
  __builtin_popcount: { ret: I, params: [U], impl: '__builtin_popcount' },
  __builtin_popcountl: { ret: I, params: [T.ULONG], impl: '__builtin_popcount' },
  __builtin_parity: { ret: I, params: [U], impl: '__builtin_parity' },
  __builtin_bswap16: { ret: USHRT, params: [USHRT], impl: '__builtin_bswap16' },
  __builtin_bswap32: { ret: U, params: [U], impl: '__builtin_bswap32' },
  __builtin_bswap64: { ret: T.ULLONG, params: [T.ULLONG], impl: '__builtin_bswap64' },

  /* Floating-point classification, which is arithmetic rather than a library call. */
  __builtin_signbit: { ret: I, params: [D], impl: '__builtin_signbit' },
  __builtin_signbitf: { ret: I, params: [FLT], impl: '__builtin_signbit' },
  __builtin_isinf: { ret: I, params: [D], impl: '__builtin_isinf' },
  __builtin_isinff: { ret: I, params: [FLT], impl: '__builtin_isinf' },
  __builtin_isnan: { ret: I, params: [D], impl: '__builtin_isnan' },
  __builtin_isnanf: { ret: I, params: [FLT], impl: '__builtin_isnan' },
  __builtin_copysign: { ret: D, params: [D, D], impl: 'copysign' },
  __builtin_copysignf: { ret: FLT, params: [FLT, FLT], impl: 'copysignf' },
  __builtin_fabs: { ret: D, params: [D], impl: 'fabs' },
  __builtin_fabsf: { ret: FLT, params: [FLT], impl: 'fabsf' },
  __builtin_sqrt: { ret: D, params: [D], impl: 'sqrt' },
  __builtin_sqrtf: { ret: FLT, params: [FLT], impl: 'sqrtf' },
  // libstdc++'s hashtable_c++0x.cc sizes its buckets with __builtin_ceil.
  __builtin_ceil: { ret: D, params: [D], impl: 'ceil' },
  __builtin_ceilf: { ret: FLT, params: [FLT], impl: 'ceilf' },
  __builtin_floor: { ret: D, params: [D], impl: 'floor' },
  __builtin_floorf: { ret: FLT, params: [FLT], impl: 'floorf' },
  copysign: { ret: D, params: [D, D] },
  copysignf: { ret: FLT, params: [FLT, FLT] },
  signbit: { ret: I, params: [D], impl: '__builtin_signbit' },
  /* The host's millisecond clock; see src/runtime/runtime.js. */
  prism_now_ms: { ret: D, params: [] },

  /* The complex family: the emitter builds these, because their argument and result are complex
     and only it knows how a complex value travels. */
  __builtin_conj: { ret: I, cx: 'conj' }, __builtin_conjf: { ret: I, cx: 'conj' },
  __builtin_conjl: { ret: I, cx: 'conj' },
  __builtin_creal: { ret: D, cx: 'real' }, __builtin_crealf: { ret: FLT, cx: 'real' },
  __builtin_cimag: { ret: D, cx: 'imag' }, __builtin_cimagf: { ret: FLT, cx: 'imag' },

  /* Answered entirely from the argument's TYPE, and its value is never computed -- gcc does not
     evaluate it either. */
  __builtin_classify_type: { ret: I, classify: true },

  /* Type-generic, so the emitter builds the call. Named rather than numbered: `overflow: 0`
     for add is FALSY, and `rt?.overflow` then skipped the whole path. */
  __builtin_add_overflow: { ret: I, overflow: 'add' },
  __builtin_sub_overflow: { ret: I, overflow: 'sub' },
  __builtin_mul_overflow: { ret: I, overflow: 'mul' },
  __builtin_sadd_overflow: { ret: I, overflow: 'add' },
  __builtin_ssub_overflow: { ret: I, overflow: 'sub' },
  __builtin_smul_overflow: { ret: I, overflow: 'mul' },
  __builtin_saddl_overflow: { ret: I, overflow: 'add' },
  __builtin_ssubl_overflow: { ret: I, overflow: 'sub' },
  __builtin_smull_overflow: { ret: I, overflow: 'mul' },
  __builtin_saddll_overflow: { ret: I, overflow: 'add' },
  __builtin_ssubll_overflow: { ret: I, overflow: 'sub' },
  __builtin_smulll_overflow: { ret: I, overflow: 'mul' },
  __builtin_uadd_overflow: { ret: I, overflow: 'add' },
  __builtin_usub_overflow: { ret: I, overflow: 'sub' },
  __builtin_umul_overflow: { ret: I, overflow: 'mul' },
  __builtin_uaddl_overflow: { ret: I, overflow: 'add' },
  __builtin_usubl_overflow: { ret: I, overflow: 'sub' },
  __builtin_umull_overflow: { ret: I, overflow: 'mul' },
  __builtin_uaddll_overflow: { ret: I, overflow: 'add' },
  __builtin_usubll_overflow: { ret: I, overflow: 'sub' },
  __builtin_umulll_overflow: { ret: I, overflow: 'mul' },
}));

// C99's float and long double forms and gcc's __builtin_ spellings, from the double entry (src/libc/math-forms.js).
for (const name of C99_MATH_FORMS) {
  const d = BUILTINS.get(name);
  if (!d) throw new Error(`C99_MATH_FORMS: no double entry for ${name}`);
  const toFloat = (t) => (t === D ? FLT : t);
  if (!BUILTINS.has(`${name}f`)) BUILTINS.set(`${name}f`, { ret: toFloat(d.ret), params: d.params.map(toFloat) });
  if (!BUILTINS.has(`${name}l`)) BUILTINS.set(`${name}l`, { ret: d.ret, params: d.params, impl: name });
  for (const form of [name, `${name}f`, `${name}l`]) {
    const e = BUILTINS.get(form);
    if (!BUILTINS.has(`__builtin_${form}`)) BUILTINS.set(`__builtin_${form}`, { ret: e.ret, params: e.params, impl: e.impl ?? form });
  }
}

/*
 * Allegro, SEAL and the DJGPP memory helpers: the libraries MAME 0.1's OWN src/msdos/msdos.c links
 * against. Kept next to their implementation in src/env/allegro.js.
 */
/*
 * REGISTERED THROUGH ONE DOOR, so an entry cannot arrive incomplete without saying so.
 *
 * A builtin's `ret` is what the emitter gives a call's result (see #call), and an entry that omits
 * it hands back a value with NO TYPE. Nothing notices while the result is ignored; the moment a
 * program puts it in an expression, decay() is asked for the kind of `undefined` and the CALLER
 * becomes unemittable -- pointing at the caller, which is innocent.
 *
 * That is not hypothetical. src/sema/types.js exported no SHORT, USHORT or UCHAR, while sdl2.js and
 * allegro.js were already writing T.SHORT and T.USHORT in their tables: a missing export reads as
 * `undefined`, so nine entries recorded no return type at all and stayed that way until
 * `SDL_JoystickGetAxis(joys[3], 0) < -3200` in corpus/jumpnbump-sdl12 tripped over one. Refusing
 * here turns a silent wrong answer into a loud one at startup, which is the whole trade.
 */
function registerBuiltins(env, table) {
  for (const [name, entry] of Object.entries(table)) {
    if (!entry || entry.ret === undefined) {
      // A plain Error, not CompileError: this runs at module scope, above that class's declaration,
      // and a guard that throws a ReferenceError on the one day it fires is worse than none.
      throw new Error(`builtin '${name}' from ${env} has no return type. A call to it would ` +
        `produce a value with no type, and the first expression that used the result would make ` +
        `its CALLER unemittable. Give the entry a ret — a missing T.<NAME> reads as undefined.`);
    }
    BUILTINS.set(name, entry);
  }
}

/*
 * Allegro, SEAL and the DJGPP memory helpers: the libraries MAME 0.1's OWN src/msdos/msdos.c links
 * against. Kept next to their implementation in src/env/allegro.js.
 */
registerBuiltins('allegro', allegroBuiltins(T));
// dj, Jump n Bump's DOS sound library; see src/env/dj.js.
registerBuiltins('dj', djBuiltins(T));
// The Watcom/DOS4GW runtime Heretic and Hexen call; see src/env/watcom.js.
registerBuiltins('watcom', watcomBuiltins(T));
/* The socket thread's six primitives; see src/env/wsock.js. */
registerBuiltins('wsock', wsockBuiltins(T));
// DJGPP's DPMI floor, which Quake's dos_v2.c builds all of dosisms.h on; see src/env/go32.js.
registerBuiltins('go32', go32Builtins(T));
registerBuiltins('dl', dlBuiltins(T));
registerBuiltins('svgalib', svgalibBuiltins(T));
/*
 * SDL2's builtins are NOT registered here. They travel on the `sdl2` environment instead
 * (src/env/registry.js), for the reason its headers do: two versions of one library cannot share a
 * table. Registered globally, they answered for an SDL 1.2 program too -- corpus/jumpnbump-sdl12
 * resolved SDL_Init, SDL_PollEvent, SDL_CreateRGBSurface, SDL_MapRGB and SDL_JoystickGetAxis
 * against SDL2's implementations without naming that environment at all. SDL_PollEvent is the one
 * that would have hurt: it fills an SDL2 event into a buffer the guest reads with 1.2 offsets,
 * where `type` is a Uint8 rather than a Uint32 and the keysym sits elsewhere. That does not crash,
 * it invents keystrokes.
 */

/**
 * The builtin table an environment's own entries see, layered over the global one.
 *
 * Returns BUILTINS itself when nothing is added, so every build that names no such environment
 * pays nothing and behaves exactly as before.
 */
function withEnvBuiltins(extra) {
  if (!extra || (extra instanceof Map ? extra.size === 0 : Object.keys(extra).length === 0)) {
    return BUILTINS;
  }
  const out = new Map(BUILTINS);
  for (const [k, v] of (extra instanceof Map ? extra : Object.entries(extra))) out.set(k, v);
  return out;
}

export class CompileError extends Error {}

/**
 * Fill the function-table slot of a library function whose ADDRESS a program took, so a call through
 * the pointer lands where a direct call would.
 *
 * A VARIADIC builtin needs an adapter. The runtime takes its extras as one array -- `printf(fmt,
 * [args])` -- because that is the convention the emitter uses at a direct call, and an indirect call
 * site has no idea it is calling a variadic function, so it passes them flat. The adapter puts them
 * back together. c-testsuite's 00189 exists for exactly this: it calls fprintf ONLY through a
 * pointer, so nothing else would notice.
 */
/**
 * Bind the function-table slots of library functions whose address was taken but whose
 * implementation did not exist yet at link time. An ENVIRONMENT's functions are installed after the
 * program is compiled (src/target.js buildEnv, web/worker.js), so a slot for one of them stays empty
 * -- and Quake II's qgl_linux.c takes the address of all 336 GL 1.1 entry points before calling any.
 * Call once the environments are in place; a slot already bound, or a name nothing implements, is
 * left alone (an unimplemented one still throws when called through).
 */
export function bindLateBuiltins(program) {
  let n = 0;
  /*
   * An environment that REPLACES a library function another installed first (src/env/kernel.js over
   * stdio's file layer) names it in M.rtOverrides: a slot bound at load to the first one is bound again,
   * or a pointer to fprintf would still reach stdio's store. The program's own functions are never touched.
   */
  const overrides = program.M.rtOverrides ?? null;
  const emitted = overrides ? new Set(program.link?.emitted ?? program.threadLink?.emitted ?? []) : null;
  for (const [name, f] of program.mod.funcs) {
    // Inside a module an external name carries the module's prefix (`ref_gl$glGetString`); the
    // library function is the unprefixed one.
    const base = name.slice(name.lastIndexOf('$') + 1);
    const impl = program.M.rt[base];
    const rebind = overrides?.has(base) && !emitted.has(name);
    if ((f.fn && !rebind) || typeof impl !== 'function') continue;
    const b = BUILTINS.get(base);
    if (b?.variadic) {
      const fixed = b.params?.length ?? 0;
      program.mod.bindFunc(name, (...args) => impl(...args.slice(0, fixed), vaReader(program.M, args[fixed])));
    } else program.mod.bindFunc(name, impl);
    n++;
  }
  return n;
}

function bindBuiltinAddr(mod, M, name) {
  const b = BUILTINS.get(name);
  const impl = M.rt[b?.impl ?? name];
  if (typeof impl !== 'function') return;
  if (!b?.variadic) { mod.bindFunc(name, impl); return; }
  /*
   * Through a POINTER the tail does not arrive flat: an indirect call packs it into the caller-owned
   * va buffer and passes its address, because that is what every variadic callee here expects. So
   * the adapter reads the buffer -- `vaReader` is the same thing vfprintf uses -- and hands the
   * runtime the list it wants.
   */
  const fixed = b.params?.length ?? 0;
  mod.bindFunc(name, (...args) => impl(...args.slice(0, fixed), vaReader(M, args[fixed])));
}

/**
 * Compile one translation unit.
 * @returns {{M, F, src, run: (argv?: string[]) => {code: number, stdout: string}}}
 */
/*
 * The module epilogue: every emitted function handed out, plus a rebinder.
 *
 * `F` is how every harness in tools/ instruments a program -- replace `prog.F["R_DrawColumn"]` and
 * the next call goes to the wrapper. A DIRECT call cannot see that: it names the emitted function's
 * own binding, which is exactly why it is 2-2.5x faster than a property load off a thousand-property
 * object V8 keeps in dictionary mode. So the module hands back a function that assigns to that
 * binding, and `F`'s properties become accessors that drive it. Instrumentation keeps working,
 * unchanged, and the calls stay direct.
 *
 * The module returns `[functions, set]`, both in `emitted`'s order, and names nothing: the caller
 * holds `emitted` and fills `F` itself, so a C++ mangled name is not written twice more per function.
 * A function DECLARATION creates a MUTABLE binding, in strict mode too, so `foo = wrapper` is legal
 * and no `let` is needed. A switch rather than an array of setters: the latter would allocate one
 * closure per function at start-up, a cost every program pays to serve the few that instrument.
 */
const moduleEpilogue = (emitted, halves) =>
  `${halves?.text ?? ''}return[[${emitted.map(jsIdent).join(',')}],function(i,fn){switch(i){\n` +
  emitted.map((n, i) => `case ${i}:${jsIdent(n)}=fn;${halves?.replaced(n) ?? ''}return;`).join('\n') +
  '\n}}];\n';

/**
 * Publish what the module returned on `F`, bind it, and make `prog.F[name] = fn` reach the
 * module-scope binding a direct call resolves to. `out` is `[functions, set]`; a bundle built before
 * 2026-12-07 filled `F` itself and returned the rebinder alone, keyed by name.
 */
function wireRebind(F, mod, emitted, out, inlined = []) {
  let rebind = out;
  const gone = new Set(inlined);
  if (Array.isArray(out)) {
    const [fns, set] = out;
    for (let i = 0; i < emitted.length; i++) F[emitted[i]] = fns[i];
    let index = null;   // built on the first rebind: most programs never instrument
    rebind = (name, fn) => {
      index ??= new Map(emitted.map((n, i) => [n, i]));
      const i = index.get(name);
      if (i === undefined) return false;
      set(i, fn);
      return true;
    };
  }
  for (const name of emitted) mod.bindFunc(name, F[name]);
  if (typeof rebind !== 'function') return;
  const bind = rebind;
  rebind = (name, fn) => {
    if (gone.has(name)) throw new Error(`${name} was put in place of its calls (src/ir/inline.js), which would not reach what replaces it: name it in compile.keep`);
    return bind(name, fn);
  };
  mod.rebindEmitted = rebind;
  for (const name of emitted) {
    let cur = F[name];
    Object.defineProperty(F, name, {
      configurable: true, enumerable: true,
      get: () => cur,
      set: (fn) => { rebind(name, fn); cur = fn; mod.bindFunc(name, fn); },
    });
  }
}

/**
 * The tokens the C parser reads for one unit. A C++ unit (by its file name as gcc decides, or as
 * the `cxx` option says -- see src/cxx/index.js) is preprocessed with __cplusplus defined, lowered
 * to C by src/cxx, and that C is tokenised.
 */
function unitTokens(pp, source, file, cxx) {
  if (unitLanguage(file, cxx) !== 'c++') return pp.run(source, file);
  const compiler = cxxCompiler(cxx);
  for (const [k, v] of Object.entries({ ...cxxDefines(cxx), ...(compiler === 'msvc' ? MSVC_DEFINES : {}) })) pp.defineText(k, v);
  // The C library this compiler knows without a header (BUILTINS) is the C++ unit's to call too.
  // The unit's tag names its static constructors and anonymous namespace (__prism_cxx_init_<tag>): the path
  // as __FILE__ gives it (relative to the target's directory), never the builder's absolute one.
  const tag = pp.fileLabel && typeof file === 'string' && file.startsWith('/') ? pp.fileLabel(file) : file;
  const c = cxxToC(pp.run(source, file), { file: tag, builtins: BUILTINS, compiler, std11: cxxStd11(cxx) });
  return new Preprocessor({}).run(c, file);
}

export function compile(source, { file = 'main.c', defines = {}, resolve = null, memory, shared = false, safepoints = false, directCalls = true, pack = null, c89 = false, std, hasAttribute = null, model = 'i386', signedChar, enums, longDouble, floatToInt, x87Precision, ppSizeof = null, extraBuiltins = null, cxx, ir = null } = {}) {
  checkCxxOption(cxx);
  checkFloatToInt(floatToInt);
  const pp = new Preprocessor({
    ppSizeof,
    enumsInIf: model.startsWith('dos16'),
    hasAttribute,
    defines: mergeDefines(mergeDefines(TARGET_DEFINES, { ...modelDefines(model, signedChar), ...longDoubleDefines(longDouble), ...(unitLanguage(file, cxx) === 'c++' ? {} : stdDefines(std)) }), defines),
    resolve: resolve ?? builtinHeaderResolver(),
  });
  const tokens = unitTokens(pp, source, file, cxx);
  // `enums` shapes types, and types are the parser's: the emitter never builds an enum of its own.
  const { unit, scope } = parse(tokens, { file, pack, c89, model, signedChar, enums, longDouble });

  const mod = new Module({ ...(memory ? { memory } : {}), shared, model });
  const M = makeMachine(mod);
  // A text console in guest memory from the start, so stdout has somewhere real to land. The host
  // replaces `readChar` with a blocking one; headless, stdin is simply at EOF.
  installConsole(M);

  // Pass 1: give every file-scope name an address BEFORE any body is emitted, because a body may
  // reference a global or take a function's address before its definition appears.
  const globals = new Map();
  const funcs = new Map();
  // `__attribute__((alias("a")))` names an object that already exists, and the object it names may
  // be declared further down the file -- so the aliases are resolved once every name has an address.
  const aliases = [];
  for (const d of unit.decls) {
    if (d.n === 'vardecl') {
      if (d.alias) { aliases.push(d); continue; }
      if (d.type.k === 'func') { funcs.set(d.name, mod.defineFunc(d.name, d.type)); continue; }
      if (d.storage === 'extern' && !d.init) continue;
      // A definition that fills a flexible array member is LARGER than its type says; the extra
      // storage has to be reserved here, before the next global takes the address after it.
      // `T a[];` takes its length from another declaration of `a` -- see completeArray.
      const type = d.type.k === 'array' && d.type.n === null && !d.init ? completeArray(unit.decls, d) : d.type;
      const sym = mod.defineGlobal(d.name, type, type.size + flexibleExtra(type, d.init), { far: !!d.far });
      globals.set(d.name, { addr: sym.addr, type });
    } else if (d.n === 'func') {
      const f0 = mod.defineFunc(d.name, d.type);
      f0.defined = true;                      // a body, not just a prototype
      funcs.set(d.name, f0);
    }
  }

  for (const d of aliases) {
    if (d.type.k === 'func') {
      const target = funcs.get(d.alias);
      if (!target) throw new CompileError(`__attribute__((alias("${d.alias}"))) names no function`);
      funcs.set(d.name, target);
    } else {
      const target = globals.get(d.alias);
      if (!target) throw new CompileError(`__attribute__((alias("${d.alias}"))) names no object`);
      globals.set(d.name, { addr: target.addr, type: d.type });
    }
  }

  // Pass 2: emit. Static initialisers are written straight into the image where they are constant.
  const irp = irPipeline(ir, {});
  const ctx = { ir: irp?.run ?? null, volatileRecord: unit.volatileRecord, globals, funcs, builtins: withEnvBuiltins(extraBuiltins), safepoints, directCalls, model, signedChar, floatToInt, x87Precision };
  // backend/promote.js; the image is written by the loop below, before the module runs and reads it
  ctx.promoted = shared ? new Map() : promoteStatics(unit.decls, globals, collectAddressTaken);
  const pieces = ctx.promoted.size ? [`var ${[...ctx.promoted].map(([addr, v]) => `${v.js}=${loadExpr(String(addr), v.type)}`).join(',')};`] : [];
  const emitted = [];
  for (const d of unit.decls) {
    if (d.n === 'vardecl' && globals.has(d.name) && d.init) {
      staticInit(mod, globals.get(d.name).addr, d.type, d.init, ctx);
      continue;
    }
    if (d.n !== 'func') continue;
    const fe = new FunctionEmitter(mod, d, ctx);
    pieces.push(fe.emit());
    emitted.push(d.name);
  }

  finalizeHeap(M);

  const src = `"use strict";\nreturn function(M,F,D){\n${registerClass(pieces)}${MATH_HEAD}${pieces.join('\n')}\n` +
    // `emitted` holds the C names; the module writes the JavaScript identifiers, which differ
    // whenever the C name is a JS reserved word (`in`, `new`, `class`…).
    `${moduleEpilogue(emitted, irp?.link())}};`;

  let factory;
  try {
    factory = new Function(src)();
  } catch (e) {
    throw new CompileError(`emitted JavaScript did not compile: ${e.message}\n${numbered(src)}`);
  }
  const F = Object.create(null);
  const rebind = factory(M, F, mod.dv);
  wireRebind(F, mod, emitted, rebind);
  // A builtin whose ADDRESS was taken needs its table slot filled with the runtime's own function,
  // so a call through the pointer lands where a direct call would.
  for (const name of ctx.builtinRefs ?? []) bindBuiltinAddr(mod, M, name);

  installStdio(M);
  installPIT(installPorts(M), M);

  return { M, F, src, mod, irStats: irp?.stats ?? null, run: makeRunner(M, F, mod, model, src) };
}


export { installConsole };
export { installStdio };
export { installQuake };
export { installPorts, installPIT };

/**
 * Compile and link SEVERAL translation units into one module.
 *
 * The only real subtlety is C's internal linkage: a file-scope `static` is private to its unit, so
 * two files may each have their own `static int errorlog`, and MAME's Z80.c alone has hundreds of
 * statics. Those names are mangled per unit; everything with external linkage is shared, which is
 * what lets a game driver call into the CPU core across a file boundary.
 *
 * @param units [{file, source}]
 */
// Reported in diagnostics only. Spelled out rather than imported from node:path, because src/
// must stay loadable in a browser: the web shell imports these modules directly, unbundled.
const basename = (p) => String(p).replace(/\\/g, '/').replace(/^.*\//, '');

/** The function declarations inside a body, at any depth. Types are not walked: they are not statements. */
function blockFuncDecls(node, out = [], seen = new Set()) {
  if (!node || typeof node !== 'object' || seen.has(node)) return out;
  seen.add(node);
  if (Array.isArray(node)) { for (const x of node) blockFuncDecls(x, out, seen); return out; }
  if (node.n === 'vardecl' && node.type?.k === 'func') out.push(node);
  for (const [k, v] of Object.entries(node)) if (k !== 'type' && v && typeof v === 'object') blockFuncDecls(v, out, seen);
  return out;
}

/**
 * Leaving the program, as exit() and a return from main do (C99 7.20.4.3 and 5.1.2.2.3): the atexit
 * handlers in the REVERSE order they were registered, each once, then every stream flushed. It used
 * to do neither -- atexit recorded its handlers and the comment beside it said "rt.exit runs the
 * list", which nothing did. A handler that calls exit itself ends the list with that status; the
 * standard leaves it undefined, and stopping is the answer that cannot loop.
 */
function leave(M, status) {
  const list = M.atexitList ?? [];
  while (list.length) {
    const fn = list.pop();
    try { M.icall(fn, []); } catch (e) {
      if (e instanceof ExitCalled) { status = e.code; if (e.quick) return status; list.length = 0; break; }
      throw e;
    }
  }
  M.flushAll?.();
  return status;
}

/** Every block-scope `extern` object declaration in a function body, appended to `out`. */
function collectBlockExterns(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const x of node) collectBlockExterns(x, out); return; }
  if (node.n === 'vardecl') {
    if (node.storage === 'extern' && !node.init && node.type?.k !== 'func') out.push(node);
    return;
  }
  for (const k in node) if (k !== 'type') collectBlockExterns(node[k], out);
}

/**
 * The composite type of an incomplete array definition: the first declaration of the same name in
 * the unit that gives a length, or the definition as it stands (a zero-length object, which is what
 * C calls a tentative definition of `T a[]` that nothing completes -- one element, by 6.9.2p5, but
 * gcc warns and so does nobody rely on it).
 */
function completeArray(decls, d) {
  for (const o of decls) {
    if (o.n === 'vardecl' && o.name === d.name && o.type?.k === 'array' && o.type.n !== null) return T.array(d.type.of, o.type.n);
  }
  return d.type;
}

/**
 * `paged` is a PLATFORM property, not a per-game favour: on DOS the low megabyte has devices in it.
 * It is a module-level flag inside the emitter (26 call sites would otherwise each need an extra
 * argument), so it is set here and cleared in a finally -- a compilation that throws must not leave
 * it on for the next one, and a gate compiles hundreds in a row.
 */
export function compileProgram(units, opts = {}) {
  setPaged(!!opts.paged);
  setWindow(!!opts.window);
  try { return compileProgramInner(units, opts); }
  finally { setPaged(false); setWindow(false); }
}

function compileProgramInner(units, { defines = {}, resolve = null, memory, includes = {}, collect = false, shared = false, safepoints = false, directCalls = true, pack = null, c89 = false, std, hasAttribute = null, model = 'i386', signedChar, argOrder, assignOrder, compoundOrder, negativeShift, enums, longDouble, floatToInt, x87Precision, ppSizeof = null, asmEntry = null, asmKeeps = null, codeWriters = null, lenientPaste = false, paged = false, window = false, exports: moduleExports = {}, extraBuiltins = null, externData = [], cxx, stack = null, prune, fileLabel = null, ir = null, keep = [] } = {}) {
  checkCxxOption(cxx);
  checkFloatToInt(floatToInt);
  // 'signals', a process's build (tools/hle.mjs): safepoints for a program that installs a handler, so that
  // it is interrupted in a loop that calls nothing (src/env/signals.js); none, and no cost, for the others.
  if (safepoints === 'signals') safepoints = units.some((u) => typeof u.source === 'string' && /\b(signal|sigaction)\s*\(/.test(u.source)) ? 'lean' : false;
  // moduleExports: module name -> the names it makes visible to the main module. See `visible` below.
  const exportsOf = new Map(Object.entries(moduleExports).map(([k, v]) => [k, new Set(v)]));
  // The builtins this build sees: the global table, plus whatever its environments add. Computed
  // once, because it is read per unit.
  const envTable = withEnvBuiltins(extraBuiltins);
  const failures = [];
  // `stack`: the shadow stack's size in bytes, when the program's own platform gave it more than the
  // model's default -- Linux's 8 MB (ulimit -s) for a program that alloca's large buffers, as Doom 3 does.
  const mod = new Module({ ...(memory ? { memory } : {}), ...(stack ? { stack } : {}), shared, model });
  const M = makeMachine(mod);
  // A text console in guest memory from the start, so stdout has somewhere real to land. The host
  // replaces `readChar` with a blocking one; headless, stdin is simply at EOF.
  installConsole(M);
  const resolver = resolve ?? builtinHeaderResolver(includes);

  // Parse every unit first: pass 1 must see all declarations before any body is emitted.
  const parsed = [];
  /*
   * A static's tag never holds an ABSOLUTE path: the build machine's directory would otherwise land
   * in every mangled static name of the emitted program -- the builder's home directory, shipped in
   * each public bundle. Absolute paths are taken relative to the directory they all share (the
   * environment's own units come relative already); a tag that would then collide keeps more path.
   */
  const absRoot = commonDir(units.map(u => u.file).filter(p => typeof p === 'string' && p.startsWith('/')));
  const tagPath = (file) => (typeof file === 'string' && file.startsWith('/') ? file.slice(absRoot.length) : file);
  {
    const seen = new Map();
    for (const u of units) {
      const t = `${u.module ?? ''}|${tagOf(tagPath(u.file))}`;
      if (seen.has(t) && seen.get(t) !== u.file) throw new CompileError(`two units would share the static tag of '${tagPath(u.file)}'`);
      seen.set(t, u.file);
    }
  }
  const tokenCache = new Map();   // a header's tokens, shared by the units that include it (cpp.js)
  for (const u of units) {
    /*
     * Per-unit defines, layered over the program's -- and a per-unit `signedChar` and `longDouble`,
     * as gcc's -funsigned-char is a per-file flag: Blender builds its own units with it, and links a
     * libpython and a libpng built without. A char is a char in size either way, so the units still
     * agree; a long double is the C++ side's alone (STLport's, as targets/dosbox.json has it).
     *
     * A makefile compiles some files differently -- Heretic's own compiles `i_ibm.c` with a
     * different option line from every other file -- so one `defines` for a whole program is not
     * how these builds actually work. `null` UNDEFINES, which is what selects a source's C fallback
     * where the compiler's own identity macro selects assembly.
     */
    const pp = new Preprocessor({
      ppSizeof,
      enumsInIf: model.startsWith('dos16'),
      hasAttribute,
      lenientPaste,
      fileLabel,
      defines: mergeDefines(mergeDefines(mergeDefines(TARGET_DEFINES, { ...modelDefines(model, u.signedChar ?? signedChar), ...longDoubleDefines(u.longDouble ?? longDouble), ...(unitLanguage(u.file, cxx) === 'c++' ? {} : stdDefines(std)) }),
        defines), u.defines ?? {}),
      resolve: resolver,
      tokenCache,
    });
    const tokens = unitTokens(pp, u.source, u.file, cxx);
    const { unit, scope } = parse(tokens, { file: u.file, machineAsm: (defines.__WATCOMC__ ?? null) !== null, pack, c89, model, signedChar: u.signedChar ?? signedChar, enums, longDouble: u.longDouble ?? longDouble });
    // A header's static inline helpers, in every unit that includes it: src/link/prune.js.
    const { decls, pruned } = prune === false ? { decls: unit.decls, pruned: new Set() } : pruneStatics(unit.decls);
    unit.decls = decls;
    // The module is part of a static's identity: ET builds game/bg_sscript.c into cgame AND qagame,
    // and one tag per path let cgame's calls reach qagame's copy (and its syscall table).
    parsed.push({ ...u, unit, scope, pruned, tag: u.module ? `${u.module}_${tagOf(tagPath(u.file))}` : tagOf(tagPath(u.file)) });
  }

  /*
   * Pass 1: place every name.
   *
   * A static gets a private linkage name. The rest are shared -- but shared WITHIN A MODULE, not
   * across the program, because a program of this era is often several shared objects and they do
   * not see each other's globals.
   *
   * Quake II is the case that forced this. qcommon/common.c, game/g_main.c and ref_soft/r_main.c
   * each define Com_Printf, routed through their own import struct, because in a real build they
   * are three .so files that never meet. Flattened into one namespace they collide and the last one
   * silently wins -- the engine ends up printing through a refimport_t full of zeros.
   *
   * The visibility rule below is ELF's, not an invention: a shared object sees its own symbols and
   * the executable's globals, and everything else it needs arrives through the struct of function
   * pointers the program hands it. A module's EXPORTS -- read from the program's own .def file --
   * are the only names that travel the other way.
   */
  const moduleNames = [...new Set(parsed.map(p => p.module ?? 'main'))];
  const MAIN = moduleNames[0];
  const perModule = new Map(moduleNames.map(m => [m, { globals: new Map(), funcs: new Map() }]));
  const sharedGlobals = perModule.get(MAIN).globals, sharedFuncs = perModule.get(MAIN).funcs;

  /*
   * The objects LIBC provides, defined whether or not any translation unit declares them.
   *
   * `errno` is the whole list, and it earns its place: it is an object in libc, not in a header, and
   * C89 programs are entitled to declare it themselves. Doom's sound server does exactly that --
   * `extern int errno;` inside myioctl, with no #include <errno.h> anywhere -- which resolved to
   * nothing and killed the one function every ioctl goes through. PRISM's errno.h carries a
   * tentative definition, so a program that DOES include it merges with this one under the same
   * common-symbol rule that already merges tentative definitions between units.
   */
  sharedGlobals.set('errno', { addr: mod.defineGlobal('errno', T.INT).addr, type: T.INT });
  const duplicates = [];
  // Names some unit declared __attribute__((weak)), program-wide and per unit: see below.
  const weakNames = new Set();
  for (const p of parsed) {
    p.weak = new Set();
    for (const d of p.unit.decls) if (d.n === 'vardecl' && d.weak && d.type?.k === 'func' && d.storage !== 'static') { weakNames.add(d.name); p.weak.add(d.name); }
  }
  /*
   * A REAL-MODE IMAGE KEEPS _DATA BEFORE _BSS, as Borland's DGROUP does: every initialised near object of the
   * program first, then the others in the order below. A program that runs one past an array depends on it:
   * Catacomb 3-D's BuildTables writes sintable[450] of 450, and its neighbour in the source is the initialised
   * `*costable`, which CAT3D.EXE has in the other segment, 0xCD00 bytes away.
   */
  if (model.startsWith('dos16')) {
    for (const p of parsed) for (const d of p.unit.decls) {
      if (d.n !== 'vardecl' || !d.init || d.alias || d.far || d.type.k === 'func') continue;
      const name = (p.module ?? 'main') === MAIN ? d.name : `${p.module}$${d.name}`;
      mod.defineGlobal(d.storage === 'static' ? `${p.tag}$${d.name}` : name, d.type, d.type.size + flexibleExtra(d.type, d.init));
    }
  }
  for (const p of parsed) {
    p.globals = new Map();
    p.funcs = new Map();
    const home = perModule.get(p.module ?? 'main');
    // A non-main module's external names are qualified, so two modules may each define Com_Printf
    // and each get its own body -- which is what the separate .so files of a real build give them.
    const qualify = (n) => ((p.module ?? 'main') === MAIN ? n : `${p.module}\u0024${n}`);
    for (const d of p.unit.decls) {
      const internal = d.storage === 'static';
      if (d.n === 'vardecl') {
        if (d.alias) { (p.aliasDecls ??= []).push(d); continue; }
        const link = internal ? `${p.tag}$${d.name}` : qualify(d.name);
        if (d.type.k === 'func') {
          (internal ? p.funcs : home.funcs).set(d.name, mod.defineFunc(link, d.type));
          continue;
        }
        /*
         * `extern int x;` with no initialiser declares; it does not define. But it does state the
         * TYPE this unit will use, which is not always the type the defining unit used.
         *
         * OpenDUNE is the case. src/script/script.c defines `struct Team *g_scriptCurrentTeam;`
         * without ever including team.h, so its struct Team is incomplete; src/script/team.c
         * declares the same object with team.h in scope and writes `g_scriptCurrentTeam->members`.
         * Both are legal C -- a linker matches NAMES, and each translation unit compiles against the
         * declaration in front of it. Making every unit inherit the definer's type made the member
         * access fail in the unit that could see the members.
         */
        if (d.storage === 'extern' && !d.init) { (p.externDecls ??= []).push(d); continue; }
        /*
         * `T a[];` with no initialiser takes its length from another declaration of `a` in the unit
         * -- C's composite type (6.2.7). MAME 0.37b5's generated 68000 core declares
         * `extern void (*m68ki_instruction_jump_table[0x10000])(void);` and then defines it as
         * `void (*m68ki_instruction_jump_table[])(void);`: the definition alone has no size, and
         * the table of 65,536 handlers was written over whatever followed it.
         */
        const type = d.type.k === 'array' && d.type.n === null && !d.init ? completeArray(p.unit.decls, d) : d.type;
        const sym = mod.defineGlobal(link, type, type.size + flexibleExtra(type, d.init), { far: !!d.far });
        (internal ? p.globals : home.globals).set(d.name, { addr: sym.addr, type });
      } else if (d.n === 'func') {
        /*
         * A definition with NO storage class keeps the INTERNAL linkage of a prior static
         * declaration in the same unit -- C99 6.2.2p4. Heretic writes exactly that:
         *
         *     static void DrawMainBar(void);      // SB_BAR.C:39
         *     void DrawMainBar(void)              // SB_BAR.C:909
         *
         * Treating the definition as external gave the name TWO objects, `SB_BAR$DrawMainBar` and
         * `DrawMainBar`, and every call in the file resolved to the static one -- which nothing
         * defined. It compiled and then threw when called. Quake II's qmenu.c does the same for
         * eight of its own drawing routines.
         */
        const priorStatic = d.storage !== 'extern' && p.funcs.has(d.name);
        const isInternal = internal || priorStatic;
        const link = isInternal ? `${p.tag}$${d.name}` : qualify(d.name);
        const fn = mod.defineFunc(link, d.type);
        /*
         * A unit that YIELDS names (`yields`, a Set) gives their definitions up to the host: what is left is a
         * declaration, bound to M.rt as any function defined nowhere is. src/env/win32.c and win32-gui.c yield
         * user32 and gdi32 when src/env/win32-host.js supplies them; a program's own function of such a name stands.
         */
        if (!isInternal && p.yields?.has(d.name)) {
          d.weakDuplicate = true;
          if (!home.funcs.has(d.name)) home.funcs.set(d.name, fn);
          continue;
        }
        /*
         * A SECOND definition of an external name, which a real linker refuses and this silently
         * took the last of. Worth catching rather than tolerating: emitted functions all share one
         * JavaScript scope, so a duplicate `function foo(){}` shadows the earlier one and every call
         * in the program -- including calls emitted before it -- goes to the wrong body.
         *
         * Quake II is what found this. qcommon/common.c, game/g_main.c and ref_soft/r_main.c each
         * define Com_Printf, routed to their own import struct, because in a real build they are
         * three separate shared objects that never meet. Flattened into one program, the renderer's
         * won, so the engine printed through a refimport_t that was still zero.
         */
        /*
         * ...unless the name is WEAK, declared so by a prototype: then the first definition stands and
         * this one is not emitted, which is what a linker does with g++'s COMDAT copies. The C a C++
         * unit is lowered to marks a class template's members so (src/cxx), because two units that
         * both see such a member's body both define it -- and a unit that does not see it calls it.
         */
        /*
         * ...and a weak definition gives way to a STRONG one whichever comes first, as an ELF linker
         * has it: a unit that defines a name without declaring it weak replaces a weak definition
         * already placed. Two weak ones are the COMDAT case above. Before this the first definition
         * stood whatever it was, so a default meant to be overridden won when its unit came first --
         * src/env/win32.c's no-op erase hook against win32-gui.c's real one.
         */
        const weakHere = p.weak.has(d.name);
        if (!isInternal && fn.defined && fn.weakDef && !weakHere) {
          fn.weakDef.weakDuplicate = true;
        // weakNames holds the names as written; in a module `link` is qualified (game$...), so the name is asked
        } else if (!isInternal && fn.defined && weakNames.has(d.name)) {
          d.weakDuplicate = true;
          if (weakHere) d.comdat = fn;   // a copy of the definition that stands, as long as that one is weak
          continue;
        }
        else if (!isInternal && fn.defined) {
          duplicates.push({ name: d.name, unit: basename(p.file), module: p.module ?? MAIN });
        }
        if (!isInternal) fn.weakDef = weakHere ? d : null;
        // A DEFINITION, not just a prototype: the distinction decides whether a call reaches the
        // program's own code or a runtime builtin of the same name.
        fn.defined = true;
        (isInternal ? p.funcs : home.funcs).set(d.name, fn);
      }
    }
    /*
     * A function DECLARED ONLY INSIDE A BLOCK still names the external function (C89 3.1.2.2): its
     * linkage is the file's even though its scope is not. Catacomb 3-D's jabhack declares
     * `extern int far CheckIs386(void);` in its body and nowhere else -- the definition is in
     * JABHACK.ASM -- so the name reached no function table and the call was refused as undeclared.
     */
    for (const d of p.unit.decls) {
      if (d.n !== 'func') continue;
      for (const b of blockFuncDecls(d.body)) {
        if (b.storage === 'static' || p.funcs.has(b.name) || home.funcs.has(b.name)) continue;
        home.funcs.set(b.name, mod.defineFunc(qualify(b.name), b.type));
      }
    }
  }

  // Pass 2: emit, with each unit's statics shadowing the shared names.
  // Shared across units: a builtin whose address is taken in ONE unit still needs binding once.
  const builtinRefs = new Set();
  // name -> the units that CALL it, for every name declared here and defined nowhere.
  const undefinedCalls = new Map();
  const implicitTypes = new Map();       // C89 calls with no declaration: name -> what they pass

  /*
   * `#pragma aux` routines: an assembly body for a name the C declares and never defines.
   *
   * Collected across every unit, because the pragma lives in a header (Heretic's DOOMDEF.H) and is
   * therefore parsed once per unit that includes it. Resolved BEFORE pass 2 so that a call reaches
   * the compiled routine directly, exactly as a call to any other defined function does.
   */
  const pieces = [], emitted = [];
  const pieceFiles = [];           // the unit each of `pieces` came from, for srcUnits below
  const auxPieces = [], auxFiles = [];
  const auxSeen = new Set();
  for (const p of parsed) {
    for (const aux of p.unit.aux ?? []) {
      if (auxSeen.has(aux.name)) continue;
      const home = perModule.get(p.module ?? MAIN);
      /*
       * By its name, or -- from a C++ unit -- by the ONE free function of that name, which C++ has
       * mangled: Watcom applied an aux pragma to `void cli();` declared in C++ (Abuse's timing.c),
       * and here that function is _Z3cliv. Two overloads of the name would be a choice; none is made.
       */
      const byName = (m) => {
        if (m.funcs.has(aux.name)) return m.funcs.get(aux.name);
        const prefix = `_Z${aux.name.length}${aux.name}`;
        const hits = [...m.funcs.keys()].filter((k) => k.startsWith(prefix) && /^[A-Za-z]/.test(k.slice(prefix.length)));
        return hits.length === 1 ? m.funcs.get(hits[0]) : undefined;
      };
      const f = byName(home) ?? byName(perModule.get(MAIN));
      // Only where the C defines nothing. A program that ships both a pragma and a C body has
      // chosen the C body, and this must not overrule it.
      if (!f || f.defined) continue;
      try {
        auxPieces.push(compileAux(aux, jsIdent(f.name)));
        auxFiles.push(p.file);
        f.defined = true;
        auxSeen.add(aux.name);
        emitted.push(f.name);
      } catch (e) {
        if (!(e instanceof AuxError)) throw e;
        // Refused by name, never guessed at: a wrong instruction here is a wrong number in a
        // renderer. It stays undefined, and the undefined-symbol report says so.
        failures.push({ unit: basename(p.file), fn: aux.name, message: String(e.message) });
      }
    }
  }

  /*
   * What each module can SEE, built once.
   *
   * A module sees its own externals, then the main module's -- ELF's rule, where a shared object
   * resolves against the executable's globals for anything it does not define itself. The main
   * module sees, in addition, the names other modules EXPORT: `EXPORTS GetRefAPI` in
   * ref_soft/ref_soft.def and `EXPORTS GetGameAPI` in game/game.def, one symbol each. That export
   * list is the program's own file, not a list written here.
   */
  const visible = new Map();
  /*
   * A DECLARATION must not shadow a DEFINITION from further out.
   *
   * ref_soft includes q_shared.h, which prototypes Swap_Init, so pass 1 gave ref_soft a
   * module-qualified name for a function whose only body is in the main module. Overlaying blindly
   * made every ref_soft call reach `ref_soft$Swap_Init`, which nothing defines. A prototype claims
   * nothing; only a body does.
   */
  const preferDefined = (outer, inner) => {
    const m = new Map(outer);
    for (const [k, v] of inner) {
      if (v?.defined || !(outer.get(k)?.defined)) m.set(k, v);
    }
    return m;
  };
  for (const m of moduleNames) {
    const own = perModule.get(m), main = perModule.get(MAIN);
    if (m !== MAIN) {
      visible.set(m, {
        globals: overlay(main.globals, own.globals),
        funcs: preferDefined(main.funcs, own.funcs),
      });
      continue;
    }
    // The main module additionally sees what the others EXPORT -- unless it defines the name itself.
    const globals = new Map(own.globals), exported = new Map();
    for (const other of moduleNames) {
      if (other === MAIN) continue;
      for (const name of exportsOf.get(other) ?? []) {
        const f = perModule.get(other).funcs.get(name);
        if (f) exported.set(name, f);
        const g = perModule.get(other).globals.get(name);
        if (g && !globals.has(name)) globals.set(name, g);
      }
    }
    visible.set(m, { globals, funcs: preferDefined(own.funcs, exported) });
  }

  /*
   * Each unit's own declarations of objects it does not define: same address, its own type. Done
   * after `visible`, because that is when every definition has an address to point at.
   */
  /*
   * DATA OTHER OBJECT FILES DEFINE: an assembly module's _DATA, a MakeOBJ'd resource, an assembly
   * module's code segment. Each is ONE block, placed near (DGROUP) or far like the object it stands
   * for, with its public names at their offsets -- one block and not one allocation per name,
   * because the assembly walks its own tables across its labels. Placed before the C's extern
   * declarations are resolved, so `extern int px;` finds the assembly's px rather than getting
   * zeroed storage of its own.
   */
  const externPlaced = new Map();       // block name -> linear base
  const externNames = new Set();
  for (const b of externData) {
    const base = b.far ? mod.allocFar(b.size, b.align ?? 16) : mod.alloc(b.size, b.align ?? 2);
    if (b.bytes) mod.u8.set(b.bytes, base);
    externPlaced.set(b.name, base);
    for (const pub of b.publics ?? []) {
      if (mod.symbols.has(pub.name)) throw new CompileError(`${b.name}: '${pub.name}' is also defined in C`);
      mod.symbols.set(pub.name, { name: pub.name, addr: base + pub.offset, size: 0, type: null, kind: 'var' });
      externNames.add(pub.name);
    }
  }
  const undefinedData = new Map();      // extern variables nobody defines
  for (const p of parsed) {
    const seen = visible.get(p.module ?? MAIN);
    /*
     * An ALIAS is a second name for an object or function that already exists -- one address, two
     * spellings. Resolved here, with everything else that borrows an address, and against the unit's
     * own names first: `static int a; extern int b __attribute__((alias("a")));` aliases the static.
     */
    for (const d of p.aliasDecls ?? []) {
      if (d.type?.k === 'func') {
        const target = p.funcs.get(d.alias) ?? seen.funcs.get(d.alias);
        if (target) p.funcs.set(d.name, target);
        continue;
      }
      const target = p.globals.get(d.alias) ?? seen.globals.get(d.alias);
      if (target) p.globals.set(d.name, { addr: target.addr, type: d.type });
    }
    /*
     * An `extern` declared INSIDE a function names the same object a file-scope one would, and it is
     * just as often all the unit has: Blender 2.49b's gpu_draw.c writes `extern Material defmaterial;`
     * in the body that reads it, and the object lives in material.c. Bound only to what the unit or
     * the module already held, the name was undeclared whenever the definer was another unit.
     */
    for (const d of p.unit.decls) if (d.n === 'func' && d.body) collectBlockExterns(d.body, (p.externDecls ??= []));
    for (const d of p.externDecls ?? []) {
      if (d.type?.k === 'func' || p.globals.has(d.name)) continue;
      const shared = seen.globals.get(d.name);
      if (shared) { p.globals.set(d.name, { addr: shared.addr, type: d.type }); continue; }
      /*
       * Declared and never defined -- and it STILL has an address.
       *
       * That is not a courtesy, it is what the name means: `extern const GUID GUID_XAxis;` is a
       * promise that some other object file holds it, and a program may legally take its address in
       * a static initialiser without ever reading it. WinQuake does exactly that -- its DirectInput
       * data-format table is thirteen rows of `{ &GUID_XAxis, FIELD_OFFSET(...), ... }` -- and the
       * definitions live in dxguid.lib, which is a binary and is not here.
       *
       * So it gets zeroed storage, which is what an unresolved data symbol reads as, and its name
       * goes into the report beside the undefined FUNCTIONS, which have worked this way all along.
       * Refusing instead would be stricter than a linker on a program that never dereferences it.
       */
      // The BARE name, deliberately: two units declaring the same missing symbol must get
      // the same object, which is what a linker gives them. defineGlobal returns the
      // existing entry when the name is already taken, so the sharing is free.
      const known = mod.symbols.has(d.name), sym = mod.defineGlobal(d.name, d.type, undefined, { far: !!d.far });
      if (!known) sym.declared = true;                    // only declared: how large it is, whoever provides it knows
      p.globals.set(d.name, { addr: sym.addr, type: d.type });
      if (externNames.has(d.name)) continue;
      if (!undefinedData.has(d.name)) undefinedData.set(d.name, new Set());
      undefinedData.get(d.name).add(basename(p.file));
    }
  }

  if ([...envTable.values()].some((b) => b.fork)) unwrapForks(parsed.map((p) => p.unit.decls), (name) => !!envTable.get(name)?.fork);
  // The program's critical-error handlers: Blake Stone installs in JM_FREE.C the one ID_US_1.C defines.
  const critical = String(model).startsWith('dos16') ? hardErrHandlers(parsed.flatMap((p) => p.unit.decls)) : null;
  const irp = irPipeline(ir, { paged, window, keep });
  for (const p of parsed) {
    const seen = visible.get(p.module ?? MAIN);
    const ctx = {
      ir: irp?.run ?? null,
      volatileRecord: p.unit.volatileRecord,
      safepoints,
      directCalls,
      model,              // this ctx carried neither, so every target's emitter typed for i386
      signedChar: p.signedChar ?? signedChar,
      floatToInt,
      x87Precision,
      argOrder,
      assignOrder,
      compoundOrder,
      negativeShift,
      asmEntry,
      hardErrHandlers: critical,
      asmKeeps,
      codeWriters,
      c89,
      builtinRefs,
      undefinedCalls,
      implicitTypes,
      unit: basename(p.file),
      globals: overlay(seen.globals, p.globals),
      funcs: overlay(seen.funcs, p.funcs),
      builtins: envTable,
      pruned: p.pruned,
      /*
       * The unit's statics that live in JS variables (backend/promote.js): none when the memory is
       * shared with threads, paged or windowed, or when #pragma aux routines (which read objects by
       * address) are linked in -- memory is then the copy everyone must see.
       */
      promoted: shared || paged || window || auxPieces.length ? new Map() : promoteStatics(p.unit.decls, p.globals, collectAddressTaken),
    };
    if (ctx.promoted.size) {
      pieces.push(`var ${[...ctx.promoted].map(([addr, v]) => `${v.js}=${loadExpr(String(addr), v.type)}`).join(',')};`);
      pieceFiles.push(p.file);
    }
    /*
     * A unit's own declaration of a name wins over ANOTHER KIND of thing by that name elsewhere.
     * Keen Dreams' lzhuf.c has `static void update(int c)` and id_rf.c a global
     * `byte update[2][UPDATESIZE]` that lzhuf.c never declares; the program-wide globals map made
     * `update(c)` in DecodeChar a call through the array.
     */
    for (const name of p.funcs.keys()) if (!p.globals.has(name)) ctx.globals.delete(name);
    for (const name of p.globals.keys()) if (!p.funcs.has(name)) ctx.funcs.delete(name);
    /*
     * A FUNCTION is typed, in each unit, by THAT unit's declaration of it -- as an extern object
     * already is (see externDecls above). The function's record is one for the whole program and
     * carried the type of whichever unit declared it last: Tcl's tclUtf.c sees
     * `struct tm *TclpGetDate()` through tclInt.h without ever including <time.h>, so its struct tm
     * is incomplete, and that type reached tclDate.c, which writes `TclpGetDate(...)->tm_isdst` with
     * the members in plain sight. A view of the record with this unit's type, sharing everything else.
     */
    for (const d of p.unit.decls) {
      if (!(d.n === 'func' || (d.n === 'vardecl' && d.type.k === 'func'))) continue;
      const f = ctx.funcs.get(d.name);
      if (!f || f.type === d.type) continue;
      const base = Object.getPrototypeOf(f) === Object.prototype ? f : Object.getPrototypeOf(f);
      ctx.funcs.set(d.name, Object.assign(Object.create(base), { type: d.type }));
    }
    ctx.inlinable = new Map(irp ? p.unit.decls.filter(candidate).map((d) => [ctx.funcs.get(d.name)?.name ?? d.name, d]) : []);
    for (const d of p.unit.decls) {
      if (d.n === 'vardecl') {
        if (!d.init) continue;
        const g = ctx.globals.get(d.name);
        /*
         * Name the object and the unit. A refusal here used to say only what SHAPE it could not
         * emit -- "a static union <anon>" -- which is the one thing you cannot grep for, and finding
         * the declaration meant bisecting a 135-unit build by hand.
         */
        if (g) {
          try { staticInit(mod, g.addr, d.type, d.init, ctx); }
          catch (err) {
            if (!(err instanceof EmitError)) throw err;
            throw new EmitError(`${basename(p.file)}: initialising '${d.name}': ${err.message}`);
          }
        }
        continue;
      }
      if (d.n !== 'func' || d.weakDuplicate) continue;
      const link = ctx.funcs.get(d.name)?.name ?? d.name;
      try {
        pieces.push(new FunctionEmitter(mod, { ...d, name: link }, ctx).emit());
      } catch (err) {
        // With `collect`, a function that cannot be emitted becomes a stub that throws IF CALLED, so
        // one build reports every gap instead of dying on the first. Porting a 45 000-line program
        // one error per rebuild is not a workflow. Never silent: the list is returned.
        if (!collect) throw err;
        failures.push({ unit: basename(p.file), fn: d.name, message: String(err.message) });
        pieces.push(`function ${jsIdent(link)}(){ throw new Error(${JSON.stringify('unimplemented: ' + d.name)}); }`);
      }
      emitted.push(link);
      pieceFiles.push(p.file);
    }
  }

  pieces.push(...auxPieces);
  pieceFiles.push(...auxFiles);

  finalizeHeap(M);
  /*
   * The module takes two extra names ONLY when the platform is paged, so a target that is not pays
   * nothing and -- more usefully -- emits a byte-for-byte identical program. That is checked rather
   * than trusted: MAME, Quake II/win32 and Jump 'n Bump all hash the same with this code present.
   */
  // The device window's accessors (emit.js setWindow): plain DataView calls outside A0000h-AFFFFh,
  // M.win inside it -- looked up at each access, since the device is installed after this runs.
  const WIN = window ? [
    'const _iw=(a)=>a>=655360&&a<720896&&M.win;',
    'const _r8u=(a)=>_iw(a)?M.win.r8(a):D.getUint8(a);',
    'const _r8s=(a)=>_iw(a)?(M.win.r8(a)<<24>>24):D.getInt8(a);',
    'const _r16u=(a)=>_iw(a)?(M.win.r8(a)|(M.win.r8(a+1)<<8)):D.getUint16(a,1);',
    'const _r16s=(a)=>_iw(a)?((M.win.r8(a)|(M.win.r8(a+1)<<8))<<16>>16):D.getInt16(a,1);',
    'const _r32=(a)=>_iw(a)?(M.win.r8(a)|(M.win.r8(a+1)<<8)|(M.win.r8(a+2)<<16)|(M.win.r8(a+3)<<24)):D.getInt32(a,1);',
    'const _w8=(a,v)=>{if(_iw(a))M.win.w8(a,v&255);else D.setInt8(a,v);};',
    'const _w16=(a,v)=>{if(_iw(a)){M.win.w8(a,v&255);M.win.w8(a+1,(v>>>8)&255);}else D.setUint16(a,v&65535,1);};',
    'const _w32=(a,v)=>{if(_iw(a)){for(let k=0;k<4;k++)M.win.w8(a+k,(v>>>(8*k))&255);}else D.setInt32(a,v,1);};',
  ].join('\n') + '\n' : '';
  const head = `"use strict";\nreturn function(M,F,D${paged ? ',xr,xw' : ''}){\n` + WIN + registerClass(pieces) + MATH_HEAD;
  const src = head + pieces.join('\n') + '\n' + moduleEpilogue(emitted, irp?.link()) + '};';
  /*
   * Which stretch of `src` each unit's functions occupy: [file, start, end] runs, in order. Units are
   * emitted one after another, so a unit is one run (its #pragma aux routines, emitted last, are a
   * second). Live C uses it to show a program's own functions apart from a C shim compiled with it.
   */
  const srcUnits = [];
  for (let i = 0, at = head.length; i < pieces.length; at += pieces[i].length + 1, i++) {
    const last = srcUnits[srcUnits.length - 1];
    if (last?.[0] === pieceFiles[i]) last[2] = at + pieces[i].length;
    else srcUnits.push([pieceFiles[i], at, at + pieces[i].length]);
  }

  let factory;
  try {
    factory = new Function(src)();
  } catch (e) {
    /*
     * Attach the source, as the single-unit path already does. A whole-program build that emits
     * JavaScript the engine will not parse is a defect in the EMITTER, and "Unexpected token 'case'"
     * with nothing to look at is a guessing game -- it cost several wrong minimal repros before I
     * added this line.
     */
    const err = new CompileError(`emitted JavaScript did not compile: ${e.message}`);
    err.src = src;
    throw err;
  }
  const F = Object.create(null);
  /*
   * THE MAP BELONGS TO THE IMAGE, which is why it is built here rather than by the environment: the
   * environment is installed after this returns, and the emitted code needs its two translations at
   * the moment the module is instantiated. Every page starts as itself, so a paged program with no
   * device claiming anything behaves exactly like an unpaged one -- it merely pays for the lookup.
   * Devices claim their ranges later, through M.memmap.
   */
  const memmap = paged ? installMemMap(M) : null;
  const rebind = paged ? factory(M, F, mod.dv, memmap.xr, memmap.xw) : factory(M, F, mod.dv);
  wireRebind(F, mod, emitted, rebind, irp?.taken);
  // A builtin whose ADDRESS was taken needs its table slot filled with the runtime's own function,
  // so a call through the pointer lands where a direct call would.
  for (const name of builtinRefs) bindBuiltinAddr(mod, M, name);

  // After emission, because it fills in the program's own `stdin`/`stdout`/`stderr` globals and those
  // addresses do not exist until the units have been linked.
  installStdio(M);
  installPIT(installPorts(M), M);

  /*
   * Sorted by name so a rebuild produces the same list, and carrying the units that call each one --
   * which is what says whether a gap is one file's problem or the program's.
   */
  const undefined_ = [...undefinedCalls].map(([name, units]) => ({ name, units: [...units].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name));
  /* Undefined DATA, reported the same way and separately: a missing variable and a missing
     function fail differently -- one reads as zero, the other throws when called. */
  const undefinedVars = [...undefinedData].map(([name, units]) => ({ name, units: [...units].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name));
  // The declared type of every function the main module knows, defined or not: what a binding for
  // a function another object file defines needs, to lay its arguments out as the C pushes them.
  const funcTypes = new Map([...[...implicitTypes].filter(([, t]) => t), ...[...perModule.get(MAIN).funcs].map(([n, f]) => [n, f.type])]);
  // Where each of the main module's globals lives: what an assembly file's `extern` names resolve to.
  const globalAddrs = Object.fromEntries([...perModule.get(MAIN).globals].map(([n, g]) => [n, g.addr]));
  return { M, F, src, srcUnits, mod, irStats: irp?.stats ?? null, failures, duplicates, undefined: undefined_, undefinedVars,
           externPlaced, funcTypes, globalAddrs, run: makeRunner(M, F, mod, model, src),
           // What a static bundle needs beyond the above to be loaded again (snapshotProgram).
           link: { emitted, inlined: [...(irp?.taken ?? [])], builtinRefs: [...builtinRefs], model, shared, paged: !!paged, window: !!window, safepoints: safepoints === 'lean' ? 'lean' : !!safepoints } };
}

/*
 * ---- A STATIC BUNDLE: a compiled program, loadable again without compiling it (P13.1).
 *
 * What the compiler leaves behind is three things: the emitted JavaScript (`src`, already a
 * complete module), the linked memory image (every static object at its final address), and the
 * tables that tie the two together -- which name is at which address, which function is at which
 * table index. `snapshotProgram` takes those; `loadSnapshot` rebuilds a program from them, in the
 * order compileProgramInner itself finishes in. The environments are installed afterwards by the
 * caller, exactly as after a compile: a bundle is the program, not the machine it runs on.
 *
 * It must be taken BEFORE the program runs and before any environment is installed -- the image is
 * the linker's, not a core dump.
 */

/** A function type, as far as the runtime reads one (icall's variadic repacking): or null. */
// A function's type as the runtime reads it: its parameters, for call-through-pointer and `call reg` to lay
// out the arguments, and its return, for `call reg` (runtime asmCall) to put the result in EAX, EDX:EAX or ST(0).
const typeForRuntime = (t) => (t && t.k === 'func' ? {
  k: 'func', variadic: !!t.variadic,
  // signed: what runtime.js fpa reads an integer argument back as
  params: (t.params ?? []).map((p) => ({ type: { k: p.type?.k, name: p.type?.name, size: p.type?.size, signed: p.type?.signed } })),
  ret: t.ret ? { k: t.ret.k, name: t.ret.name, size: t.ret.size } : null,
} : null);

/** A C type, as far as tasm-link reads one to move it through AX, DX:AX or the stack. */
const typeForAsm = (t) => (t ? { k: t.k, name: t.name, size: t.size, signed: t.signed, to: t.to ? { k: t.to.k } : undefined } : null);

/** { meta: a JSON-able object, image: Uint8Array, src: the emitted JavaScript }. */
export function snapshotProgram(program) {
  const { mod, src, link } = program;
  if (!link) throw new CompileError('snapshot: only a whole-program build (compileProgram) can be bundled');
  /*
   * A PAGED build records only that it is one. Its memory map is not state to save: every page starts
   * as itself and the devices claim theirs when the environment installs, after the image loads, so
   * loadSnapshot builds the same map compileProgram did and hands its two translations to the code.
   */
  /*
   * The image, as the 64 KB pages that hold anything. A program's statics are a few megabytes at
   * the bottom of an address space of hundreds, and what the linker did not write is zero.
   */
  const PAGE = 65536, u8 = mod.u8, pages = [];
  // Read as 32-bit words where the view allows: `some` with a callback per byte over a 512 MB space
  // was 2.6 s of Blender's bundle build.
  const words = u8.byteOffset % 4 === 0 ? new Uint32Array(u8.buffer, u8.byteOffset, u8.length >>> 2) : null;
  const holds = (at, end) => {
    let i = at;
    if (words) for (const last = end & ~3; i < last; i += 4) if (words[i >>> 2] !== 0) return true;
    for (; i < end; i++) if (u8[i] !== 0) return true;
    return false;
  };
  for (let at = 0; at < u8.length; at += PAGE) if (holds(at, Math.min(at + PAGE, u8.length))) pages.push(at / PAGE);
  const image = new Uint8Array(pages.length * PAGE);
  pages.forEach((p, i) => image.set(u8.subarray(p * PAGE, Math.min((p + 1) * PAGE, u8.length)), i * PAGE));
  const meta = {
    format: 1,
    model: link.model, memory: mod.size, stack: mod.stackTop + 16 - mod.stackLimit, safepoints: link.safepoints, window: link.window, paged: !!link.paged,
    brk: mod.brk, farBrk: mod.farBrk, pages,
    symbols: [...mod.symbols].map(([name, s]) => [name, s.addr, s.size ?? 0, s.kind ?? null]),
    // In table order: a function's address IS its index, and the emitted code has them as constants.
    funcs: [...mod.funcs].sort((a, b) => a[1].index - b[1].index).map(([name, f]) => [name, f.index, typeForRuntime(f.type)]),
    funcTable: mod.funcTable.length,
    emitted: link.emitted, builtinRefs: link.builtinRefs, ...(link.inlined.length ? { inlined: link.inlined } : {}),
    // the runtime services the code names, for fastRuntime: a bundle is loaded with no source to read them from
    rtNames: rtNamesOf(src),
    safepointNames: mod.safepoints,
    // Where each assembly module's segments were placed, and the C prototypes of what the C declares
    // and does not define -- its PROCs: tasm-link binds them at load and lays their arguments by type.
    externPlaced: [...(program.externPlaced ?? [])],
    externFuncTypes: [...(program.funcTypes ?? [])].filter(([n, t]) => t && !link.emitted.includes(n))
      .map(([n, t]) => [n, { ret: typeForAsm(t.ret), params: (t.params ?? []).map((p) => ({ type: typeForAsm(p.type) })) }]),
  };
  return { meta, image, src };
}

/**
 * A program from a snapshot. `factory` is the emitted module already evaluated -- a static bundle
 * ships it as JavaScript the engine parses on import -- or omitted, and then `src` is evaluated here.
 */
export function loadSnapshot({ meta, image, src = null, factory = null }, { shared = false, beyond = 0 } = {}) {
  if (meta.format !== 1) throw new CompileError(`snapshot: format ${meta.format} is not one this build reads`);
  const mod = new Module({ memory: meta.memory, ...(meta.stack ? { stack: meta.stack } : {}), shared, model: meta.model, beyond });
  const M = makeMachine(mod);
  installConsole(M);
  const PAGE = 65536;
  meta.pages.forEach((p, i) => mod.u8.set(image.subarray(i * PAGE, Math.min((i + 1) * PAGE, image.length)).subarray(0, mod.size - p * PAGE), p * PAGE));
  mod.brk = meta.brk;
  mod.farBrk = meta.farBrk;
  mod.safepoints = meta.safepointNames ?? [];
  for (const [name, addr, size, kind] of meta.symbols) mod.symbols.set(name, { addr, size, kind, type: null });
  // In place: the machine made above already holds this very array as its call table.
  mod.funcTable.length = 0;
  for (let i = 0; i < meta.funcTable; i++) mod.funcTable.push(null);
  for (const [name, index, type] of meta.funcs) mod.funcs.set(name, { name, index, addr: FUNC_TAG | index, fn: null, type });
  finalizeHeap(M);
  const F = Object.create(null);
  const make = factory ?? new Function(src)();
  // As compileProgram does: the emitted code of a paged build takes the map's two translations.
  const memmap = meta.paged ? installMemMap(M) : null;
  const rebind = meta.paged ? make(M, F, mod.dv, memmap.xr, memmap.xw) : make(M, F, mod.dv);
  wireRebind(F, mod, meta.emitted, rebind, meta.inlined);
  for (const name of meta.builtinRefs) bindBuiltinAddr(mod, M, name);
  installStdio(M);
  installPIT(installPorts(M), M);
  return { M, F, src, mod, failures: [], duplicates: [], undefined: [], undefinedVars: [],
           externPlaced: new Map(meta.externPlaced ?? []), funcTypes: new Map(meta.externFuncTypes ?? []),
           safepoints: meta.safepoints, run: makeRunner(M, F, mod, meta.model, src ?? meta.rtNames ?? factory?.toString()), bundled: true,
           threadLink: { emitted: meta.emitted, builtinRefs: meta.builtinRefs, paged: !!meta.paged } };
}

/*
 * ---- ANOTHER THREAD OF A RUNNING PROGRAM (src/runtime/threads.js).
 *
 * `threadImage` is what a thread's worker needs to instantiate the program a second time: the emitted
 * JavaScript and the function table's shape -- not the memory image, which it shares. Which functions
 * the home thread has bound beyond the emitted ones (an environment's, bound by address after
 * loading) travels too, so the thread binds the same slots.
 */
export function threadImage(program, { module = null } = {}) {
  const { mod } = program;
  const link = program.link ?? program.threadLink;
  // a static bundle ships its code as a module the thread imports (`module`, its URL) rather than as source
  if (!link || !(program.src || module)) throw new CompileError('threads: only a whole-program build, with its source or its bundle, can start a thread');
  if (link.paged) throw new CompileError('threads: a paged build cannot start a thread');
  return {
    src: module ? null : program.src, module,
    meta: {
      model: mod.model, emitted: link.emitted, builtinRefs: link.builtinRefs, funcTable: mod.funcTable.length,
      funcs: [...mod.funcs].map(([name, f]) => [name, f.index, typeForRuntime(f.type), !!f.fn]),
    },
  };
}

/**
 * The program, instantiated over `init.buffer` -- the running program's own memory -- in a thread's
 * worker. Nothing is initialised: the image is live. `prepare(M)` runs before any function is bound,
 * so the library the bindings take is the thread's (threads.js runThread).
 */
export function attachThread(init, prepare) {
  const { meta, src, buffer } = init;
  const mod = new Module({ buffer, model: meta.model });
  const M = makeMachine(mod);
  mod.funcTable.length = 0;
  for (let i = 0; i < meta.funcTable; i++) mod.funcTable.push(null);
  for (const [name, index, type] of meta.funcs) mod.funcs.set(name, { name, index, addr: FUNC_TAG | index, fn: null, type });
  prepare(M);
  const F = Object.create(null);
  const rebind = (init.factory ?? new Function(src)())(M, F, mod.dv);
  wireRebind(F, mod, meta.emitted, rebind, meta.inlined);
  for (const name of meta.builtinRefs) bindBuiltinAddr(mod, M, name);
  const emitted = new Set(meta.emitted);
  for (const [name, , , bound] of meta.funcs) {
    if (!bound || emitted.has(name) || mod.funcs.get(name).fn) continue;
    const base = name.slice(name.lastIndexOf('$') + 1), impl = M.rt[base], b = BUILTINS.get(base);
    if (b?.variadic) { const fixed = b.params?.length ?? 0; mod.bindFunc(name, (...a) => impl(...a.slice(0, fixed), vaReader(M, a[fixed]))); }
    else mod.bindFunc(name, impl);
  }
  return { M, F, mod };
}

/**
 * A per-unit view: the unit's own statics shadow the shared names. A VIEW, not a copy: copying the
 * program's whole name table for each unit was 2.4% of Blender's build and more of its garbage,
 * 903 copies of tens of thousands of entries. The view answers what the emitter asks -- get, has,
 * set, delete -- and a write or a delete stays in the unit, as it did in the copy; `shared` does not
 * change while a unit is emitted.
 */
class Overlay {
  constructor(shared, own) { this.shared = shared; this.own = new Map(own); this.gone = null; }
  get(k) { return this.own.has(k) ? this.own.get(k) : this.gone?.has(k) ? undefined : this.shared.get(k); }
  has(k) { return this.own.has(k) || (!this.gone?.has(k) && this.shared.has(k)); }
  set(k, v) { this.own.set(k, v); this.gone?.delete(k); return this; }
  delete(k) {
    const was = this.has(k);
    this.own.delete(k);
    if (this.shared.has(k)) (this.gone ??= new Set()).add(k);
    return was;
  }
}
const overlay = (shared, own) => new Overlay(shared, own);

/** The longest directory prefix (with its slash) of every path, or '' when they share none. */
function commonDir(files) {
  if (!files.length || files.some(f => typeof f !== 'string')) return '';
  let p = files[0].slice(0, files[0].lastIndexOf('/') + 1);
  // p.length - 2 skips p's own trailing slash; a lone '/' has no parent, so it ends at ''.
  for (const f of files) while (p && !f.startsWith(p)) p = p.length < 2 ? '' : p.slice(0, p.lastIndexOf('/', p.length - 2) + 1);
  return p;
}

/** A JS-identifier-safe tag, so src/pacman/driver.c and src/pengo/driver.c do not collide. */
// A tag starts the JS names of a unit's statics, so a file named like 256bytef.c needs a leading _.
const tagOf = (file) => file.replace(/\.[cC]$/, '').replace(/[^A-Za-z0-9_]/g, '_').replace(/^(?=[0-9])/, '_');

/** The entry point, shared by compile() and compileProgram(). */
function makeRunner(M, F, mod, model = 'i386', src = '') {
  // `entry` names the function the platform starts (Android's SDL calls SDL_main, which SDL_main.h renames main to).
  return function run(argv = ['prog'], { entry = 'main' } = {}) {
    /*
     * A 16-BIT MODEL RUNS, since the pieces that execute a whole program are sized by it: argv here,
     * the variadic buffer in emit.js (int-sized slots, and the printf family reading each conversion
     * at its own width), and the runtime's stores of pointers and ints through M.loadPtr/storePtr and
     * loadInt/storeInt. What still assumes i386 refuses by name where it lives -- struct stat, tm and
     * fd_set in stdio, mktime/strftime, printf's %p -- and tools/gate-dos16-run.mjs holds whole
     * programs to Borland C++ 2.0 running the same source.
     */
    if (!['i386', 'dos16', 'dos16m', 'dos16l'].includes(model)) {
      throw new CompileError(`compiled for '${model}', which run() does not know`);
    }
    M.stdout.length = 0;
    const main = F[entry];
    if (!main) throw new CompileError(`no ${entry}()`);
    // C++ units: the dynamic initialisation of their globals, unit by unit, before main (src/cxx).
    for (const name of Object.keys(F)) if (/(^|\$)__prism_cxx_init_/.test(name)) F[name]();
    // argv lives in the image, because main may keep the pointers -- each one the model's data pointer.
    const ptrs = argv.map(a => mod.intern([...new TextEncoder().encode(a)]));
    const w = M.abi.ptr;
    const vec = mod.alloc(w * (ptrs.length + 1), w);
    ptrs.forEach((p, i) => M.storePtr(vec + i * w, p));
    M.storePtr(vec + ptrs.length * w, 0);
    // The same two as globals, which DOS compilers' startup code also sets (the borland and watcom environments' data).
    const [argcVar, argvVar] = [mod.symbols.get('_argc'), mod.symbols.get('_argv')];
    if (argcVar && argvVar) { M.storeInt(argcVar.addr, ptrs.length); M.storePtr(argvVar.addr, vec); }
    finalizeHeap(M);
    fastRuntime(M, src);
    try {
      const code = main.length === 0 ? main() : main(ptrs.length, vec);
      const status = leave(M, code | 0);
      return { code: status & 0xff, stdout: M.output() };
    } catch (e) {
      if (e instanceof ExitCalled) {
        const status = e.quick ? e.code : leave(M, e.code);
        return { code: status & 0xff, stdout: M.output() };
      }
      throw e;
    }
  };
}


/**
 * Write a constant static initialiser directly into the image.
 * The REAL ctx must be threaded in: an address constant (`int *p = &x;`) can only be folded if the
 * emitter can see the symbol table. Passing empty maps here silently disabled the whole path.
 */
function staticInit(mod, addr, type, init, ctx) {
  const fe = new FunctionEmitter(mod, { name: '__static', type: T.func(T.VOID, []), body: { n: 'block', items: [] } }, ctx);
  fe.initStatic(addr, type, init);
}

/**
 * What a compiler predefines about its own char, which is how <limits.h> knows. gcc defines
 * __CHAR_UNSIGNED__ when char is unsigned and nothing when it is signed; PRISM's limits.h reads it,
 * so CHAR_MIN and CHAR_MAX follow compile.signedChar instead of being a second copy of the answer.
 */
/** What gcc's -mlong-double-64 changes in the predefined macros PRISM sets: the size, nothing else. */
/**
 * compile.std: the C standard the program was compiled for, as gcc's -std names it -- a target's own
 * -std, or the default of its gcc (src/toolchain.js). Absent is gnu89, the default of gcc up to 4.9,
 * whose version PRISM's __GNUC__ gives: no __STDC_VERSION__. A strict standard (c89, c99...) also
 * defines __STRICT_ANSI__ and drops the `i386` macro, as gcc does. Measured by tools/oracle/stdc.sh in
 * every prism-gcc image (goldens/stdc-gcc.json) and held to gcc by tools/gate-stdc.mjs.
 */
const STDC_VERSIONS = { 89: null, 90: null, 99: '199901L', 11: '201112L', 17: '201710L', 18: '201710L' };
export function stdDefines(std) {
  if (std === undefined || std === null) return {};
  const m = /^(c|gnu|iso9899:)(89|90|99|11|17|18)$/.exec(String(std));
  if (!m) throw new Error(`compile.std ${JSON.stringify(std)} is not a C standard PRISM knows (c89, gnu89, c99, gnu99, c11, gnu11, c17, gnu17)`);
  const out = {};
  if (STDC_VERSIONS[m[2]]) out.__STDC_VERSION__ = STDC_VERSIONS[m[2]];
  if (m[1] !== 'gnu') { out.__STRICT_ANSI__ = '1'; out.i386 = null; }
  return out;
}

export function longDoubleDefines(longDouble) {
  // gcc's __LDBL_*__: -mlong-double-64's doubles, or i386's x87 extended type.
  return longDouble === 64 ? {
    __SIZEOF_LONG_DOUBLE__: '8', __LDBL_MANT_DIG__: '53', __LDBL_DIG__: '15', __LDBL_MIN_EXP__: '(-1021)', __LDBL_MAX_EXP__: '1024',
    __LDBL_MIN_10_EXP__: '(-307)', __LDBL_MAX_10_EXP__: '308', __LDBL_MAX__: '1.79769313486231570815e+308L',
    __LDBL_MIN__: '2.22507385850720138309e-308L', __LDBL_EPSILON__: '2.22044604925031308085e-16L',
    __LDBL_DENORM_MIN__: '4.94065645841246544177e-324L', __LDBL_HAS_DENORM__: '1', __LDBL_HAS_INFINITY__: '1', __LDBL_HAS_QUIET_NAN__: '1',
  } : {
    __LDBL_MANT_DIG__: '64', __LDBL_DIG__: '18', __LDBL_MIN_EXP__: '(-16381)', __LDBL_MAX_EXP__: '16384',
    __LDBL_MIN_10_EXP__: '(-4931)', __LDBL_MAX_10_EXP__: '4932', __LDBL_MAX__: '1.18973149535723176502e+4932L',
    __LDBL_MIN__: '3.36210314311209350626e-4932L', __LDBL_EPSILON__: '1.08420217248550443401e-19L',
    __LDBL_DENORM_MIN__: '3.64519953188247460253e-4951L', __LDBL_HAS_DENORM__: '1', __LDBL_HAS_INFINITY__: '1', __LDBL_HAS_QUIET_NAN__: '1',
  };
}

/**
 * How a floating value becomes an integer. 'trunc' is C's rule. 'fist' is Visual C++'s /QIfist: no
 * call to _ftol, a bare fistp of eight bytes instead, so the x87 control word's rounding decides
 * (nearest by default, whatever the program's fldcw set) and the low dword is kept.
 */
function checkFloatToInt(v) {
  if (v !== undefined && v !== 'trunc' && v !== 'fist') throw new Error(`compile: floatToInt must be 'trunc' or 'fist', not ${JSON.stringify(v)}`);
}

/*
 * compile.x87Precision: double arithmetic as Visual C++'s x86 code does it, on the x87 -- every +, -,
 * *, / and sqrt result rounded by the control word's precision field, so to 24 bits after a program's
 * fldcw selects single precision (.kkrieger's sFloatFix does, before every texture). At the default
 * precision nothing changes. A float is already rounded at every operation, which IS single
 * precision; what stays open is a float temporary at 53 or 64 bits, kept wider by the x87 and
 * rounded at every step here.
 */

export function charDefines(model = 'i386', signedChar) {
  return T.makeTypes(model, { signedChar }).CHAR.signed ? {} : { __CHAR_UNSIGNED__: '1' };
}

/**
 * Everything a compiler predefines about the ABI it targets: its char, and whether a far pointer is
 * a real-mode seg*16+off. dos.h reads __PRISM_REALMODE__ to choose between the flat DJGPP meaning of
 * FP_SEG/FP_OFF/MK_FP, which Heretic's DPMI calls rely on, and the real-mode one a 16-bit program
 * computes paragraphs with.
 */
export function modelDefines(model = 'i386', signedChar) {
  const realMode = model === 'dos16' || model === 'dos16m' || model === 'dos16l';
  return {
    ...charDefines(model, signedChar),
    ...(realMode ? { __PRISM_REALMODE__: '1' } : {}),
    // Data pointers are four bytes: the large model. A header that declares a width by model reads it
    // (Borland's coreleft returns an unsigned long there, an unsigned in small and medium).
    ...(model === 'dos16l' ? { __PRISM_FARDATA__: '1' } : {}),
    // Far data pointers are segment:offset (src/sema/types.js segoff): the models with near data.
    ...(model === 'dos16' || model === 'dos16m' ? { __PRISM_FARSEGOFF__: '1' } : {}),
  };
}

export function builtinHeaderResolver(extra = {}) {
  const table = { ...HEADERS, ...extra };
  return (name) => {
    const text = table[name] ?? table[name.replace(/^.*\//, '')];
    return text === undefined ? null : { path: `<${name}>`, text };
  };
}

const numbered = (s) => s.split('\n').map((l, i) => `${String(i + 1).padStart(4)} ${l}`).join('\n');
export { EmitError, Trap };
